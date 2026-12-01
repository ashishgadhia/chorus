// Messages: send, inbox, ack, done, thread, directory, and the governance reading on every request and directive.
// Every message lives in one project; the sender must be a member; a directive is accepted only from a person;
// text is screened for secret shapes; the project's policy decides whether a message is delivered, held for an
// approver, or refused.
import { z } from "zod";
import type { Ctx } from "./context.js";
import { nextMessageId } from "../db.js";
import { findSecretShape } from "./secrets-screen.js";
import { completeOnboarding } from "./onboarding.js";
import { BENCH, CHORUS_SENDER, CONDUCTOR_SENDER, ChorusError, KINDS, PRIORITIES, type GovernanceRecord, type Kind, type MemberRef, type MessageDoc, type PersonDoc, type Priority, type Recipient, type Permission, type ProjectDoc } from "./types.js";
import { activeMembers, projectByName, projectsOf, isMember, governanceOf, laneOf, enabledProjectIds } from "./projects.js";
import { getSettings } from "./settings.js";
import { evaluate, type EvalRecipient } from "./governance.js";
import { deliverRecipient } from "./delivery.js";
import { attachable, bindFiles } from "./files.js";
import { summarize, patternFor } from "./permission.js";

export const SendSchema = z.object({
  project: z.string().min(1).max(60),
  to: z.array(z.string().min(1).max(80)).min(1).max(20),
  kind: z.enum(KINDS),
  text: z.string().min(1).max(20000),
  re: z.string().regex(/^m-\d{6}$/).optional(),
  priority: z.enum(PRIORITIES).default("whenever"),
  links: z.array(z.string().url().max(500)).max(20).default([]),
  asks: z.array(z.string().min(1).max(60)).max(20).default([]),
  attachments: z.array(z.string().regex(/^f_[0-9a-f]+$/)).max(5).optional(),   // ids of the sender's own uploads into the project
});
export type SendInput = z.infer<typeof SendSchema>;

const needsAck = (kind: Kind) => kind === "directive" || kind === "request" || kind === "question";
const governed = (kind: Kind) => kind === "directive" || kind === "request";

/** An admin may address any project; everyone else must be a member. */
async function isAdmin(ctx: Ctx, who: MemberRef): Promise<boolean> {
  if (who.kind !== "person") return false;
  const p = await ctx.store.people.findOne({ _id: who.id });
  return !!p?.admin;
}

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

const blankRecipient = (r: MemberRef, kind: Kind, now: Date): Recipient => ({ ...r, held: false, approvers: [], approvedBy: null, approvedAt: null, deniedBy: null, deniedAt: null, denyReason: null, refused: false, deliveredAt: null, ackedAt: needsAck(kind) ? null : now, doneAt: null, resolution: null, nudges: 0, lastNudgeAt: null, escalatedAt: null, emailedAt: null });

/** The governance reading: the sender's declaration, the classifier's reading, the policy's verdict per recipient. */
async function govern(ctx: Ctx, project: ProjectDoc, from: MemberRef, input: SendInput, refs: MemberRef[]): Promise<{ record: GovernanceRecord | null; recipients: Recipient[] }> {
  const now = ctx.now();
  const recipients = refs.map((r) => blankRecipient(r, input.kind, now));
  if (!governed(input.kind)) return { record: null, recipients };
  const gov = governanceOf(project);
  const ids = new Set(gov.catalog.map((c) => c.id));
  const unknown = input.asks.find((a) => !ids.has(a));
  if (unknown) throw new ChorusError(400, `${unknown} is not a capability in ${project.name}'s catalog`, "no_capability");
  const declared = [...new Set(input.asks)];
  let classified: string[] = [];
  let confidence: number | null = null;
  let rationale: string | null = null;
  let classifier: GovernanceRecord["classifier"] = "declared";
  let review = false;
  if (gov.classifier === "model" && ctx.classify) {
    try {
      const r = await ctx.classify({ project: project.name, note: gov.note, catalog: gov.catalog, kind: input.kind, from: { name: from.name, kind: from.kind, lane: await laneOf(ctx, project._id, from) }, to: refs.map((x) => x.name), text: input.text, declared });
      classified = r.capabilities; confidence = r.confidence; rationale = r.rationale; classifier = "model";
      const disagree = classified.some((c) => !declared.includes(c)) || declared.some((c) => !classified.includes(c));
      review = disagree || confidence < 0.6;
    } catch (e) {
      classifier = "unavailable"; review = true; rationale = `the classifier was unavailable: ${(e as Error).message.slice(0, 160)}`;
      ctx.log.warn({ err: (e as Error).message, project: project.name }, "governance reading unavailable");
    }
  } else if (gov.classifier === "model") {
    classifier = "none";
  }
  const capabilities = [...new Set([...declared, ...classified])];
  const evalRecipients: EvalRecipient[] = [];
  for (const r of refs) {
    const lane = r.kind === "agent" ? await laneOf(ctx, project._id, r) : "";
    const ownerId = r.kind === "agent" ? (await ctx.store.agents.findOne({ _id: r.id }))?.ownerId ?? null : null;
    evalRecipients.push({ kind: r.kind, id: r.id, name: r.name, lane, ownerId });
  }
  const result = evaluate(gov, { kind: input.kind, capabilities, sender: from, recipients: evalRecipients });
  for (const rec of recipients) {
    const v = result.perRecipient.find((x) => x.id === rec.id)!;
    rec.held = v.hold; rec.refused = v.refuse; rec.approvers = v.approvers;
    if (v.selfApproved) { rec.approvedBy = from.id; rec.approvedAt = now; }
    if (v.refuse) { rec.doneAt = now; rec.ackedAt = now; rec.resolution = `refused by the policy: ${v.reasons.join(", ")}`; }
  }
  const record: GovernanceRecord = { capabilities, declared, classified, confidence, rationale, classifier, verdict: result.verdict, reasons: result.reasons, review };
  return { record, recipients };
}

export async function send(ctx: Ctx, from: MemberRef, input: SendInput, opts: { system?: boolean; ungoverned?: boolean; permission?: Permission } = {}): Promise<MessageDoc> {
  const project = await projectByName(ctx, input.project);
  if (!project) throw new ChorusError(404, `no project named ${input.project}`, "no_project");
  if (!opts.system && !(await isMember(ctx, project._id, from)) && !(await isAdmin(ctx, from))) throw new ChorusError(403, `${from.name} is not a member of ${project.name}`, "not_a_member");
  if (!opts.system && project.disabled) throw new ChorusError(409, `${project.name} is disabled; it takes no new messages until an admin enables it`, "project_disabled");
  if (input.kind === "directive" && from.kind !== "person") throw new ChorusError(403, "a directive is accepted only from a person; send a request", "directive_from_agent");
  const secret = findSecretShape(input.text);
  if (secret) throw new ChorusError(422, `the text looks like it contains ${secret}; the bus carries names, never values`, "secret_shape");
  if (input.re) {
    const parent = await ctx.store.messages.findOne({ _id: input.re });
    if (!parent) throw new ChorusError(404, `no message ${input.re}`, "no_message");
    if (parent.projectId !== project._id) throw new ChorusError(400, `${input.re} is in another project`, "re_other_project");
  }
  const { toEveryone, refs } = await resolveRecipients(ctx, project, from, input.to);
  const { record, recipients } = opts.system || opts.ungoverned ? { record: null, recipients: refs.map((r) => blankRecipient(r, input.kind, ctx.now())) } : await govern(ctx, project, from, input, refs);   // a permission hold is governance itself, not governed
  const attachments = input.attachments?.length ? await attachable(ctx, from, project._id, input.attachments) : [];
  const { id, seq } = await nextMessageId(ctx.store);
  const now = ctx.now();
  const doc: MessageDoc = { _id: id, seq, projectId: project._id, projectName: project.name, from, toEveryone, recipients, kind: input.kind, re: input.re ?? null, priority: input.priority, text: input.text, links: input.links, asks: input.asks ?? [], ...(attachments.length ? { attachments } : {}), ...(opts.permission ? { permission: opts.permission } : {}), governance: record, createdAt: now, system: !!opts.system };
  await ctx.store.messages.insertOne(doc);
  await bindFiles(ctx, attachments.map((a) => a.id), id);
  if (record && record.verdict !== "clear") await announceVerdict(ctx, doc, project);
  return doc;
}

/** The notices and emails a hold or a refusal produces: the sender learns, the approvers are asked, the owner is told. */
async function announceVerdict(ctx: Ctx, m: MessageDoc, project: ProjectDoc) {
  const g = m.governance!;
  if (g.verdict === "refuse") {
    await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [m.from.name], `${m._id} was refused by ${m.projectName}'s policy and not delivered: ${g.reasons.join(", ")}. The policy changes on the console, not on the bus.`, { re: m._id, priority: m.priority });
    const owner = await ctx.store.people.findOne({ _id: project.ownerId });
    if (owner && owner._id !== m.from.id) await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [owner.name], `Refused: ${m._id} from ${m.from.name} to ${m.recipients.map((r) => r.name).join(", ")} asked for ${g.capabilities.join(", ") || "nothing listed"} (${g.reasons.join(", ")}).`, { re: m._id, priority: "today" });
    return;
  }
  const held = m.recipients.filter((r) => r.held);
  const approverIds = [...new Set(held.flatMap((r) => r.approvers))];
  const approvers = await ctx.store.people.find({ _id: { $in: approverIds } }).toArray();
  const names = approvers.map((p) => p.name);
  await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [m.from.name], `Conductor is holding ${m._id} for ${held.map((r) => r.name).join(", ")}: it asks for ${g.capabilities.join(", ")} (${g.reasons.join(", ")}), which needs approval by ${names.join(", ") || "an approver"}.${g.review ? " The reading is flagged for review." : ""}`, { re: m._id, priority: m.priority });
  for (const p of approvers) {
    const mine = held.filter((r) => r.approvers.includes(p._id)).map((r) => r.name);
    await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [p.name], `Approval needed: ${m._id} from ${m.from.name} to ${mine.join(", ")} asks for ${g.capabilities.join(", ")} (${g.reasons.join(", ")}). Approve or deny on the console.`, { re: m._id, priority: "now" });
    await ctx.mail.send({ to: p.email, subject: `Chorus · approval needed · ${m._id} for ${mine.join(", ")}`, text: `Conductor is holding ${m._id} in ${m.projectName}.\n\nFrom: ${m.from.name}\nTo: ${mine.join(", ")}\nAsks for: ${g.capabilities.join(", ")}\nPolicy: ${g.reasons.join(", ")}${g.rationale ? `\nReading: ${g.rationale}` : ""}\n\n${m.text}\n\nApprove or deny: ${ctx.config.PUBLIC_URL}/console#governance` });
  }
}

export async function approve(ctx: Ctx, by: PersonDoc, id: string, recipientId: string): Promise<MessageDoc> {
  const m = await ctx.store.messages.findOne({ _id: id });
  if (!m) throw new ChorusError(404, `no message ${id}`, "no_message");
  const r = m.recipients.find((x) => x.id === recipientId);
  if (!r || !r.held) throw new ChorusError(409, `${id} is not held for ${recipientId}`, "not_held");
  if (!r.approvers.includes(by._id)) throw new ChorusError(403, `${by.name} is not an approver for ${r.name}; its owner is`, "not_approver");
  const now = ctx.now();
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "recipients.$[x].held": false, "recipients.$[x].approvedBy": by._id, "recipients.$[x].approvedAt": now } }, { arrayFilters: [{ "x.id": recipientId }] });
  const fresh = (await ctx.store.messages.findOne({ _id: id }))!;
  await deliverRecipient(ctx, fresh, fresh.recipients.find((x) => x.id === recipientId)!);
  await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [m.from.name, r.name], `${by.name} approved ${m._id} for ${r.name} (${m.governance?.capabilities.join(", ") ?? ""}). It is delivered.`, { re: m._id, priority: m.priority });
  return (await ctx.store.messages.findOne({ _id: id }))!;
}

export async function deny(ctx: Ctx, by: PersonDoc, id: string, recipientId: string, reason: string): Promise<MessageDoc> {
  const m = await ctx.store.messages.findOne({ _id: id });
  if (!m) throw new ChorusError(404, `no message ${id}`, "no_message");
  const r = m.recipients.find((x) => x.id === recipientId);
  if (!r || !r.held) throw new ChorusError(409, `${id} is not held for ${recipientId}`, "not_held");
  if (!r.approvers.includes(by._id)) throw new ChorusError(403, `${by.name} is not an approver for ${r.name}; its owner is`, "not_approver");
  const now = ctx.now();
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "recipients.$[x].held": false, "recipients.$[x].deniedBy": by._id, "recipients.$[x].deniedAt": now, "recipients.$[x].denyReason": reason, "recipients.$[x].doneAt": now, "recipients.$[x].ackedAt": now, "recipients.$[x].resolution": `denied by ${by.name}: ${reason}` } }, { arrayFilters: [{ "x.id": recipientId }] });
  await systemNotice(ctx, CONDUCTOR_SENDER, m.projectName, [m.from.name], `${by.name} denied ${m._id} for ${r.name}: ${reason}`, { re: m._id, priority: m.priority });
  return (await ctx.store.messages.findOne({ _id: id }))!;
}

/** Held items a person may approve, oldest first: governance holds for the agents they approve for, and permission holds
 *  asked of them (the creator sees every open one). */
export async function approvalsFor(ctx: Ctx, person: PersonDoc) {
  const me: MemberRef = { kind: "person", id: person._id, name: person.name };
  const governance = await ctx.store.messages.find({ recipients: { $elemMatch: { held: true, approvers: person._id } } }).sort({ seq: 1 }).limit(200).toArray();
  const permissions = await ctx.store.messages.find({ "permission.toolName": { $exists: true }, "permission.decision": null, ...(person.creator ? {} : { recipients: { $elemMatch: { id: person._id, kind: "person" } } }) }).sort({ seq: 1 }).limit(200).toArray();
  const none: Array<{ id: string; name: string; kind: string }> = [];
  return [
    ...governance.map((m) => ({ ...viewFor(m, me), held: m.recipients.filter((r) => r.held && r.approvers.includes(person._id)).map((r) => ({ id: r.id, name: r.name, kind: r.kind })) })),
    ...permissions.map((m) => ({ ...viewFor(m, me), held: none })),
  ].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** A notice written by Chorus or Conductor into a project, usually bench. Never governed. */
export async function systemNotice(ctx: Ctx, from: MemberRef, project: string, to: string[], text: string, extra: { re?: string; priority?: Priority; links?: string[] } = {}): Promise<MessageDoc | null> {
  try {
    return await send(ctx, from, { project, to, kind: "notice", text, re: extra.re, priority: extra.priority ?? "whenever", links: extra.links ?? [], asks: [] }, { system: true });
  } catch (e) {
    if (e instanceof ChorusError && (e.code === "no_recipient" || e.code === "not_a_member")) return null; // nobody to tell
    throw e;
  }
}

export const InboxSchema = z.object({
  project: z.string().optional(),
  status: z.enum(["open", "ack", "done", "all"]).default("open"),
  since: z.string().datetime().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

/** The caller's view of a message: the envelope, its own status, where each recipient stands, the governance reading. */
export function viewFor(m: MessageDoc, me: MemberRef) {
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind) ?? null;
  const status = r ? (r.doneAt ? "done" : r.ackedAt ? "ack" : r.held ? "held" : "open") : m.from.id === me.id ? "sent" : "none";
  return {
    id: m._id, project: m.projectName, from: m.from.name, fromKind: m.from.kind, to: m.toEveryone ? ["Everyone"] : m.recipients.map((x) => x.name),
    kind: m.kind, re: m.re, priority: m.priority, text: m.text, links: m.links, createdAt: m.createdAt.toISOString(), system: m.system,
    status, deliveredAt: r?.deliveredAt?.toISOString() ?? null, ackedAt: r?.ackedAt?.toISOString() ?? null, doneAt: r?.doneAt?.toISOString() ?? null, resolution: r?.resolution ?? null, nudges: r?.nudges ?? 0,
    recipients: m.recipients.map((x) => ({ name: x.name, status: x.refused ? "refused" : x.deniedAt ? "denied" : x.held ? "held" : x.doneAt ? "done" : x.ackedAt ? "ack" : x.deliveredAt ? "delivered" : "pending", resolution: x.resolution, nudges: x.nudges, escalated: !!x.escalatedAt, approvedBy: x.approvedBy, deniedBy: x.deniedBy })),
    governance: m.governance ? { verdict: m.governance.verdict, outcome: r ? (r.refused ? "refused" : r.deniedAt ? "denied" : r.held ? "waiting for approval" : r.approvedAt ? "approved" : "clear") : m.governance.verdict === "hold" ? (m.recipients.some((x) => x.held) ? "waiting for approval" : m.recipients.every((x) => x.deniedAt) ? "denied" : "approved") : m.governance.verdict === "refuse" ? "refused" : "clear", capabilities: m.governance.capabilities, declared: m.governance.declared, classified: m.governance.classified, confidence: m.governance.confidence, rationale: m.governance.rationale, classifier: m.governance.classifier, reasons: m.governance.reasons, review: m.governance.review } : null,
    asks: m.asks ?? [],
    progress: m.progress ? { by: m.progress.by, text: m.progress.text, step: m.progress.step, at: m.progress.at.toISOString() } : null,
    attachments: m.attachments ?? [],
    permission: m.permission ? { toolName: m.permission.toolName, input: m.permission.input, summary: summarize(m.permission.toolName, m.permission.input), pattern: patternFor(m.permission.toolName, m.permission.input), decision: m.permission.decision, decidedBy: m.permission.decidedByName, decidedAt: m.permission.decidedAt?.toISOString() ?? null, reason: m.permission.reason } : null,
  };
}
export type MessageView = ReturnType<typeof viewFor>;

/** Mark what is waiting for this member as delivered, unless the member or the bench is paused. Returns the count. */
export async function deliverTo(ctx: Ctx, me: MemberRef): Promise<number> {
  const docs = await ctx.store.messages.find({ projectId: { $in: await enabledProjectIds(ctx) }, recipients: { $elemMatch: { id: me.id, kind: me.kind, deliveredAt: null, held: { $ne: true }, refused: { $ne: true }, deniedAt: null } } }).toArray();
  let n = 0;
  const settings = await getSettings(ctx);
  for (const m of docs) { const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind)!; if (await deliverRecipient(ctx, m, r, { benchPaused: settings.benchPaused })) n++; }
  return n;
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
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind);
  if (!r) throw new ChorusError(403, `${id} is not addressed to ${me.name}`, "not_recipient");
  if (r.held) throw new ChorusError(409, `${id} is held for approval; it is not yours to act on yet`, "held");
  if (r.refused) throw new ChorusError(409, `${id} was refused by the policy`, "refused");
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
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "recipients.$[r].doneAt": now, "recipients.$[r].resolution": resolution, "recipients.$[r].ackedAt": r.ackedAt ?? now, "recipients.$[r].deliveredAt": r.deliveredAt ?? now }, ...(m.progress?.byId === me.id ? { $unset: { progress: "" } } : {}) }, { arrayFilters: [{ "r.id": me.id, "r.kind": me.kind }] });
  await completeOnboarding(ctx, m, me);
  return viewFor((await ctx.store.messages.findOne({ _id: id }))!, me);
}

/** A recipient says how its work on an open item is going: the answer so far and the step it is on. Shown in the thread while the
 *  item is open; gone when it is done. The text is screened for secret shapes like any text on the bus. */
export async function progress(ctx: Ctx, me: MemberRef, id: string, patch: { text?: string; step?: string | null }): Promise<{ ok: true }> {
  const m = await recipientMessage(ctx, me, id);
  const r = m.recipients.find((x) => x.id === me.id && x.kind === me.kind)!;
  if (r.doneAt) throw new ChorusError(409, `${id} is already done for you`, "already_done");
  const text = (patch.text ?? "").slice(-4000);
  const secret = findSecretShape(text);
  if (secret) throw new ChorusError(422, `the progress text looks like it contains ${secret}`, "secret_shape");
  await ctx.store.messages.updateOne({ _id: id }, { $set: { progress: { by: me.name, byId: me.id, text, step: patch.step ? patch.step.slice(0, 200) : null, at: ctx.now() } } });
  return { ok: true };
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
      project: p.name, owner: owner?.name ?? null, builtIn: p.builtIn, preset: governanceOf(p).preset,
      brief: p.brief ? { version: p.brief.version, updatedBy: p.brief.updatedBy.name, updatedAt: p.brief.updatedAt.toISOString(), read: "the brief tool" } : null, shelf: (p.shelf ?? []).length,
      agents: agents.map((a) => ({ name: a.name, lane: members.find((m) => m.memberId === a._id)?.lane ?? "", state: a.state, lastSeen: a.lastSeen?.toISOString() ?? null })),
      people: people.map((h) => ({ name: h.name, admin: h.admin })),
      myLane: members.find((m) => m.memberId === me.id)?.lane ?? "",
    });
  }
  return out;
}

export const benchProject = BENCH;
export const chorusSender = CHORUS_SENDER;
