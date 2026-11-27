// Messages: send, inbox, ack, done, thread, directory. Every message lives in one project; the sender must be a
// member; a directive is accepted only from a person; text is screened for secret shapes.
import { z } from "zod";
import type { Ctx } from "./context.js";
import { nextMessageId } from "../db.js";
import { findSecretShape } from "./secrets-screen.js";
import { BENCH, ChorusError, KINDS, PRIORITIES, type Kind, type MemberRef, type MessageDoc, type Priority, type Recipient, type ProjectDoc } from "./types.js";
import { activeMembers, projectByName, projectsOf, isMember } from "./projects.js";
import { getSettings } from "./settings.js";

export const SendSchema = z.object({
  project: z.string().min(1).max(60),
  to: z.array(z.string().min(1).max(80)).min(1).max(20),
  kind: z.enum(KINDS),
  text: z.string().min(1).max(20000),
  re: z.string().regex(/^m-\d{6}$/).optional(),
  priority: z.enum(PRIORITIES).default("whenever"),
  links: z.array(z.string().url().max(500)).max(20).default([]),
});
export type SendInput = z.infer<typeof SendSchema>;

/** An admin may address any project; everyone else must be a member. */
async function isAdmin(ctx: Ctx, who: MemberRef): Promise<boolean> {
  if (who.kind !== "person") return false;
  const p = await ctx.store.people.findOne({ _id: who.id });
  return !!p?.admin;
}

const needsAck = (kind: Kind) => kind === "directive" || kind === "request" || kind === "question";

/** Resolve recipient names inside a project to member refs; "everyone" means every member except the sender. */
async function resolveRecipients(ctx: Ctx, project: ProjectDoc, from: MemberRef, to: string[]): Promise<{ toEveryone: boolean; refs: MemberRef[] }> {
  const members = await activeMembers(ctx, project._id);
  if (to.some((t) => t.toLowerCase() === "everyone")) {
    return { toEveryone: true, refs: members.filter((m) => !(m.kind === from.kind && m.id === from.id)) };
  }
  const refs: MemberRef[] = [];
  for (const name of to) {
    const m = members.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    if (!m) throw new ChorusError(400, `${name} is not a member of ${project.name}`, "not_a_member");
    if (!(m.kind === from.kind && m.id === from.id) && !refs.some((r) => r.id === m.id)) refs.push(m);
  }
  if (!refs.length) throw new ChorusError(400, "a message needs a recipient other than its sender", "no_recipient");
  return { toEveryone: false, refs };
}

export async function send(ctx: Ctx, from: MemberRef, input: SendInput, opts: { system?: boolean } = {}): Promise<MessageDoc> {
  const project = await projectByName(ctx, input.project);
  if (!project) throw new ChorusError(404, `no project named ${input.project}`, "no_project");
  if (!opts.system && !(await isMember(ctx, project._id, from)) && !(await isAdmin(ctx, from))) throw new ChorusError(403, `${from.name} is not a member of ${project.name}`, "not_a_member");
  if (input.kind === "directive" && from.kind !== "person") throw new ChorusError(403, "a directive is accepted only from a person; send a request", "directive_from_agent");
  const secret = findSecretShape(input.text);
  if (secret) throw new ChorusError(422, `the text looks like it contains ${secret}; the bus carries names, never values`, "secret_shape");
  if (input.re) {
    const parent = await ctx.store.messages.findOne({ _id: input.re });
    if (!parent) throw new ChorusError(404, `no message ${input.re}`, "no_message");
    if (parent.projectId !== project._id) throw new ChorusError(400, `${input.re} is in another project`, "re_other_project");
  }
  const { toEveryone, refs } = await resolveRecipients(ctx, project, from, input.to);
  const { id, seq } = await nextMessageId(ctx.store);
  const now = ctx.now();
  const recipients: Recipient[] = refs.map((r) => ({ ...r, deliveredAt: null, ackedAt: needsAck(input.kind) ? null : now, doneAt: null, resolution: null, nudges: 0, lastNudgeAt: null, escalatedAt: null, emailedAt: null }));
  const doc: MessageDoc = { _id: id, seq, projectId: project._id, projectName: project.name, from, toEveryone, recipients, kind: input.kind, re: input.re ?? null, priority: input.priority, text: input.text, links: input.links, createdAt: now, system: !!opts.system };
  await ctx.store.messages.insertOne(doc);
  return doc;
}

/** A notice written by Chorus or Conductor into a project, usually bench. */
export async function systemNotice(ctx: Ctx, from: MemberRef, project: string, to: string[], text: string, extra: { re?: string; priority?: Priority; links?: string[] } = {}): Promise<MessageDoc | null> {
  try {
    return await send(ctx, from, { project, to, kind: "notice", text, re: extra.re, priority: extra.priority ?? "whenever", links: extra.links ?? [] }, { system: true });
  } catch (e) {
    if (e instanceof ChorusError && e.code === "no_recipient") return null; // nobody to tell yet (an empty project)
    throw e;
  }
}

export const InboxSchema = z.object({
  project: z.string().optional(),
  status: z.enum(["open", "ack", "done", "all"]).default("open"),
  since: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

/** The caller's view of a message: the envelope plus its own status. */
export function viewFor(m: MessageDoc, me: MemberRef) {
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind) ?? null;
  const status = r ? (r.doneAt ? "done" : r.ackedAt ? "ack" : "open") : m.from.id === me.id ? "sent" : "none";
  return {
    id: m._id, project: m.projectName, from: m.from.name, fromKind: m.from.kind, to: m.toEveryone ? ["Everyone"] : m.recipients.map((x) => x.name),
    kind: m.kind, re: m.re, priority: m.priority, text: m.text, links: m.links, createdAt: m.createdAt.toISOString(), system: m.system,
    status, deliveredAt: r?.deliveredAt?.toISOString() ?? null, ackedAt: r?.ackedAt?.toISOString() ?? null, doneAt: r?.doneAt?.toISOString() ?? null, resolution: r?.resolution ?? null, nudges: r?.nudges ?? 0,
    // every member sees where each recipient stands, so a sender knows its request was acknowledged or closed
    recipients: m.recipients.map((x) => ({ name: x.name, status: x.doneAt ? "done" : x.ackedAt ? "ack" : x.deliveredAt ? "delivered" : "pending", resolution: x.resolution, nudges: x.nudges, escalated: !!x.escalatedAt })),
  };
}
export type MessageView = ReturnType<typeof viewFor>;

/** Mark what is waiting for this member as delivered, unless the member or the bench is paused. Returns the count. */
export async function deliverTo(ctx: Ctx, me: MemberRef): Promise<number> {
  if (me.kind === "agent") {
    const agent = await ctx.store.agents.findOne({ _id: me.id });
    if (!agent || agent.state !== "active") return 0;
    if ((await getSettings(ctx)).benchPaused) return 0;
  }
  const r = await ctx.store.messages.updateMany(
    { recipients: { $elemMatch: { id: me.id, kind: me.kind, deliveredAt: null } } },
    { $set: { "recipients.$[r].deliveredAt": ctx.now() } },
    { arrayFilters: [{ "r.id": me.id, "r.kind": me.kind, "r.deliveredAt": null }] },
  );
  return r.modifiedCount;
}

export async function inbox(ctx: Ctx, me: MemberRef, q: z.infer<typeof InboxSchema>): Promise<MessageView[]> {
  await deliverTo(ctx, me);
  const filter: Record<string, unknown> = { recipients: { $elemMatch: { id: me.id, kind: me.kind, deliveredAt: { $ne: null } } } };
  if (q.project) {
    const p = await projectByName(ctx, q.project);
    if (!p) throw new ChorusError(404, `no project named ${q.project}`, "no_project");
    filter.projectId = p._id;
  }
  if (q.since) filter.createdAt = { $gte: new Date(q.since) };
  const docs = await ctx.store.messages.find(filter).sort({ createdAt: -1 }).limit(q.limit * 3).toArray();
  return docs.map((m) => viewFor(m, me)).filter((v) => q.status === "all" || v.status === q.status).slice(0, q.limit);
}

async function recipientMessage(ctx: Ctx, me: MemberRef, id: string): Promise<MessageDoc> {
  const m = await ctx.store.messages.findOne({ _id: id });
  if (!m) throw new ChorusError(404, `no message ${id}`, "no_message");
  if (!m.recipients.some((r) => r.id === me.id && r.kind === me.kind)) throw new ChorusError(403, `${id} is not addressed to ${me.name}`, "not_recipient");
  return m;
}

export async function ack(ctx: Ctx, me: MemberRef, id: string): Promise<MessageView> {
  const m = await recipientMessage(ctx, me, id);
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind)!;
  if (!r.ackedAt) {
    await ctx.store.messages.updateOne({ _id: id }, { $set: { "recipients.$[r].ackedAt": ctx.now(), "recipients.$[r].deliveredAt": r.deliveredAt ?? ctx.now() } }, { arrayFilters: [{ "r.id": me.id, "r.kind": me.kind }] });
  }
  return viewFor((await ctx.store.messages.findOne({ _id: id }))!, me);
}

export async function done(ctx: Ctx, me: MemberRef, id: string, resolution: string): Promise<MessageView> {
  const m = await recipientMessage(ctx, me, id);
  if (!needsAck(m.kind)) throw new ChorusError(400, `a ${m.kind} is not closed; only a directive, request or question is`, "not_closable");
  const secret = findSecretShape(resolution);
  if (secret) throw new ChorusError(422, `the resolution looks like it contains ${secret}`, "secret_shape");
  const now = ctx.now();
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind)!;
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "recipients.$[r].doneAt": now, "recipients.$[r].resolution": resolution, "recipients.$[r].ackedAt": r.ackedAt ?? now, "recipients.$[r].deliveredAt": r.deliveredAt ?? now } }, { arrayFilters: [{ "r.id": me.id, "r.kind": me.kind }] });
  return viewFor((await ctx.store.messages.findOne({ _id: id }))!, me);
}

/** A message and everything that names it in `re`, oldest first, as the caller sees them. Membership of the project is required. */
export async function thread(ctx: Ctx, me: MemberRef, id: string, opts: { admin?: boolean } = {}): Promise<MessageView[]> {
  const root = await ctx.store.messages.findOne({ _id: id });
  if (!root) throw new ChorusError(404, `no message ${id}`, "no_message");
  if (!opts.admin && !(await isMember(ctx, root.projectId, me))) throw new ChorusError(403, `${me.name} is not a member of ${root.projectName}`, "not_a_member");
  const replies = await ctx.store.messages.find({ re: id }).sort({ createdAt: 1 }).toArray();
  return [root, ...replies].map((m) => viewFor(m, me));
}

/** The caller's projects, each with its members and lanes. */
export async function directory(ctx: Ctx, me: MemberRef, projectName?: string) {
  const projects = await projectsOf(ctx, me);
  const chosen = projectName ? projects.filter((p) => p.name.toLowerCase() === projectName.toLowerCase()) : projects;
  if (projectName && !chosen.length) throw new ChorusError(404, `${me.name} is not a member of ${projectName}`, "no_project");
  const out = [];
  for (const p of chosen) {
    const members = await ctx.store.memberships.find({ projectId: p._id, removedAt: null }).toArray();
    const agents = await ctx.store.agents.find({ _id: { $in: members.filter((m) => m.memberKind === "agent").map((m) => m.memberId) } }).toArray();
    const people = await ctx.store.people.find({ _id: { $in: members.filter((m) => m.memberKind === "person").map((m) => m.memberId) } }).toArray();
    const owner = await ctx.store.people.findOne({ _id: p.ownerId });
    out.push({
      project: p.name, owner: owner?.name ?? null, builtIn: p.builtIn,
      agents: agents.map((a) => ({ name: a.name, lane: members.find((m) => m.memberId === a._id)?.lane ?? "", state: a.state, lastSeen: a.lastSeen?.toISOString() ?? null })),
      people: people.map((h) => ({ name: h.name, admin: h.admin })),
      myLane: members.find((m) => m.memberId === me.id)?.lane ?? "",
    });
  }
  return out;
}

export const benchProject = BENCH;
