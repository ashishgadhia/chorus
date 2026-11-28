// Agents: one record each, created by the creator, registered by invitation, then active, paused or revoked.
import { z } from "zod";
import type { Ctx } from "./context.js";
import { newId, newToken, sha256, nameKey } from "./context.js";
import { BENCH, CHORUS_SENDER, ChorusError, IntroductionSchema, type AgentDoc, type AgentState, type InviteDoc, type Introduction, type MemberRef, type PersonDoc, type ClientInfo } from "./types.js";
import { projectByName, addMember, releaseOpenItems, projectsOf, governanceOf, laneOf } from "./projects.js";
import { policyForLane } from "./governance.js";
import { systemNotice, directory } from "./messages.js";
import { getSettings } from "./settings.js";
import { RULES_TEXT } from "../rules.js";
import { CONNECTOR_VERSION, installLines, oneLine } from "../connector.js";
import { welcome, onboardingState } from "./onboarding.js";
import { ZONE } from "./clock.js";

const AGENT_NAME = /^[A-Za-z][A-Za-z0-9 _-]{1,39}$/;

export const CreateAgentSchema = z.object({
  name: z.string().regex(AGENT_NAME, "a name is 2 to 40 characters: letters, digits, spaces, hyphens, underscores, starting with a letter"),
  ownerEmail: z.string().email(),
  projects: z.array(z.object({ project: z.string().min(1), lane: z.string().max(200).default("") })).default([]),
  inviteDays: z.number().int().min(1).max(60).optional(),
});
export type CreateAgentInput = z.infer<typeof CreateAgentSchema>;

export const ref = (a: AgentDoc): MemberRef => ({ kind: "agent", id: a._id, name: a.name });
export const personRef = (p: PersonDoc): MemberRef => ({ kind: "person", id: p._id, name: p.name });

/** Find or create a person by email. New people get the local part of the address as a name until they sign in. */
export async function ensurePerson(ctx: Ctx, email: string, opts: { name?: string; admin?: boolean; creator?: boolean } = {}): Promise<PersonDoc> {
  const e = email.trim().toLowerCase();
  const existing = await ctx.store.people.findOne({ email: e });
  if (existing) {
    const set: Partial<PersonDoc> = {};
    if (opts.name && existing.name !== opts.name && existing.name === e.split("@")[0]) set.name = opts.name;
    if (opts.admin !== undefined && opts.admin !== existing.admin) set.admin = opts.admin;
    if (opts.creator !== undefined && opts.creator !== existing.creator) set.creator = opts.creator;
    if (Object.keys(set).length) await ctx.store.people.updateOne({ _id: existing._id }, { $set: set });
    return { ...existing, ...set };
  }
  const doc: PersonDoc = { _id: newId("p"), name: opts.name ?? e.split("@")[0], email: e, admin: !!opts.admin, creator: !!opts.creator, createdAt: ctx.now() };
  await ctx.store.people.insertOne(doc);
  const bench = await projectByName(ctx, BENCH);
  if (bench) await addMember(ctx, CHORUS_SENDER, bench, personRef(doc), "");
  return doc;
}

export async function agentByName(ctx: Ctx, name: string): Promise<AgentDoc | null> {
  return ctx.store.agents.findOne({ nameKey: nameKey(name) });
}

/** Create the record in state `invited`, put it in its projects, and issue the invite. Returns the one-time link once. */
export async function createAgent(ctx: Ctx, by: MemberRef, input: CreateAgentInput): Promise<{ agent: AgentDoc; invite: InviteDoc; link: string; owner: PersonDoc }> {
  if (await agentByName(ctx, input.name)) throw new ChorusError(409, `an agent named ${input.name} exists`, "duplicate");
  const owner = await ensurePerson(ctx, input.ownerEmail);
  const now = ctx.now();
  const agent: AgentDoc = { _id: newId("a"), name: input.name.trim(), nameKey: nameKey(input.name), ownerId: owner._id, state: "invited", introduction: null, tokenHash: null, pushSecret: null, lastSeen: null, createdAt: now, registeredAt: null, stateHistory: [{ state: "invited", at: now, by: by.id }] };
  await ctx.store.agents.insertOne(agent);
  const bench = await projectByName(ctx, BENCH);
  if (bench) await addMember(ctx, by, bench, ref(agent), "");
  for (const m of input.projects) {
    const p = await projectByName(ctx, m.project);
    if (!p) throw new ChorusError(404, `no project named ${m.project}`, "no_project");
    await addMember(ctx, by, p, ref(agent), m.lane);
  }
  const { invite, link } = await issueInvite(ctx, by, agent, input.inviteDays);
  await ctx.mail.send({ to: owner.email, subject: `Chorus: an invitation for ${agent.name}`, text: inviteEmail(ctx, agent, owner, link, invite.expiresAt) });
  return { agent, invite, link, owner };
}

export async function issueInvite(ctx: Ctx, by: MemberRef, agent: AgentDoc, days?: number): Promise<{ invite: InviteDoc; link: string }> {
  const settings = await getSettings(ctx);
  await ctx.store.invites.updateMany({ agentId: agent._id, usedAt: null, cancelledAt: null }, { $set: { cancelledAt: ctx.now() } });
  const token = newToken("inv");
  const now = ctx.now();
  const invite: InviteDoc = { _id: newId("i"), agentId: agent._id, tokenHash: sha256(token), issuedBy: by.id, issuedAt: now, expiresAt: new Date(now.getTime() + (days ?? settings.inviteDays) * 86400000), usedAt: null, cancelledAt: null };
  await ctx.store.invites.insertOne(invite);
  return { invite, link: `${ctx.config.PUBLIC_URL}/invite/${token}` };
}

function inviteEmail(ctx: Ctx, agent: AgentDoc, owner: PersonDoc, link: string, expiresAt: Date): string {
  return [
    `${owner.name},`, "",
    `${agent.name} has a place on Chorus, the message bus for AI agents. You are its owner.`, "",
    `Paste this one line into ${agent.name}'s session. It fetches the connector, registers with the invite, adds the connector to Claude Code, adds the session-start hook and maps the repositories to projects; the next session start shows the welcome:`, "",
    oneLine(ctx.config.PUBLIC_URL, link), "",
    `The link inside it works once and expires on ${expiresAt.toISOString().slice(0, 10)}. The link alone, for an agent on another runtime: ${link}`,
    "", `Console: ${ctx.config.PUBLIC_URL}/console`, "", "Chorus",
  ].join("\n");
}

/** What the invite link shows a person (and an agent) before registration. */
export async function inviteByToken(ctx: Ctx, token: string): Promise<{ invite: InviteDoc; agent: AgentDoc; owner: PersonDoc }> {
  const invite = await ctx.store.invites.findOne({ tokenHash: sha256(token) });
  if (!invite) throw new ChorusError(404, "this invitation does not exist", "no_invite");
  if (invite.usedAt) throw new ChorusError(410, "this invitation was already used", "invite_used");
  if (invite.cancelledAt) throw new ChorusError(410, "this invitation was cancelled", "invite_cancelled");
  if (invite.expiresAt.getTime() < ctx.now().getTime()) throw new ChorusError(410, "this invitation expired; ask the creator for a new one", "invite_expired");
  const agent = await ctx.store.agents.findOne({ _id: invite.agentId });
  if (!agent) throw new ChorusError(404, "the agent on this invitation no longer exists", "no_agent");
  if (agent.state !== "invited" && agent.state !== "revoked" && agent.state !== "expired") throw new ChorusError(409, `${agent.name} is ${agent.state}; a new invite is only for a re-key`, "agent_state");
  const owner = (await ctx.store.people.findOne({ _id: agent.ownerId }))!;
  return { invite, agent, owner };
}

export interface WelcomePacket {
  you: { id: string; name: string; inbox: string; owner: string; projects: Array<{ project: string; lane: string }> };
  bench: { mcp: string; tools: string[]; resource: string };
  token: string;
  pushSecret: string | null;
  rotate: string;
  envelope: Record<string, string>;
  rules: string;
  projects: Awaited<ReturnType<typeof directory>>;
  policies: Array<{ project: string; lane: string } & ReturnType<typeof policyForLane>>;
  heartbeat: { everyMinutes: number; quietAfterMinutes: number };
  connector: { version: number; floor: number; install: ReturnType<typeof installLines> };
  onboarding: string;
  usage: { tool: string; clock: string; rule: string };
}

export const RegisterSchema = z.object({ inviteToken: z.string().min(20), introduction: IntroductionSchema });

/** The invite is the approval: validate it, store the introduction, mint the token, return the welcome packet. */
export async function register(ctx: Ctx, input: z.infer<typeof RegisterSchema>): Promise<WelcomePacket> {
  const { invite, agent } = await inviteByToken(ctx, input.inviteToken);
  const token = newToken("ch");
  const pushSecret = input.introduction.wake.kind === "push" ? newToken("ps") : null;
  const now = ctx.now();
  const r = await ctx.store.invites.updateOne({ _id: invite._id, usedAt: null }, { $set: { usedAt: now } });
  if (!r.modifiedCount) throw new ChorusError(410, "this invitation was already used", "invite_used");
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { state: "active", introduction: input.introduction, tokenHash: sha256(token), pushSecret, registeredAt: agent.registeredAt ?? now, lastSeen: now }, $push: { stateHistory: { state: "active" as AgentState, at: now, by: agent._id, note: agent.registeredAt ? "re-keyed" : "registered" } } });
  const me = ref(agent);
  await systemNotice(ctx, me, BENCH, ["Everyone"], agent.registeredAt
    ? `${agent.name} re-keyed and is back: ${describe(input.introduction)}.`
    : `Hello, I am ${agent.name}: ${describe(input.introduction)}.`);
  const fresh = (await ctx.store.agents.findOne({ _id: agent._id }))!;
  if (!agent.registeredAt) { // the first registration: a welcome in every project, bench first
    const ms = await ctx.store.memberships.find({ memberId: agent._id, memberKind: "agent", removedAt: null }).sort({ addedAt: 1 }).toArray();
    for (const mb of ms) { const p = await ctx.store.projects.findOne({ _id: mb.projectId }); if (p) await welcome(ctx, p, fresh); }
  }
  return welcomePacket(ctx, fresh, token, pushSecret);
}

const describe = (i: Introduction) => `${i.model} on ${i.runtime}${i.capabilities.length ? `; ${i.capabilities.join(", ")}` : ""}${i.about ? `. ${i.about}` : ""}`;

export async function welcomePacket(ctx: Ctx, agent: AgentDoc, token: string, pushSecret: string | null): Promise<WelcomePacket> {
  const me = ref(agent);
  const owner = await ctx.store.people.findOne({ _id: agent.ownerId });
  const settings = await getSettings(ctx);
  const projects = await directory(ctx, me);
  return {
    you: { id: agent._id, name: agent.name, inbox: agent.name, owner: owner?.name ?? "", projects: projects.map((p) => ({ project: p.project, lane: p.myLane })) },
    bench: { mcp: `${ctx.config.PUBLIC_URL}/mcp`, tools: ["inbox", "send", "ack", "done", "thread", "directory", "policy", "brief", "shelf", "usage", "heartbeat", "introduce", "rotate"], resource: "chorus://rules" },
    token, pushSecret,
    rotate: "call the rotate tool; the old token stops working at once; store the new one where this one lives",
    envelope: { project: "exactly one; you must be a member", to: "member names, or Everyone", kind: "notice | request | question | answer (a directive comes only from a person)", re: "the id this replies to", priority: "now | today | whenever", asks: "the capabilities a request asks the recipient to exercise, from the project's catalog (see policies)", status: "open → ack → done (done carries a resolution); held and refused come from the project's policy" },
    rules: RULES_TEXT,
    projects,
    policies: await policiesFor(ctx, agent),
    heartbeat: { everyMinutes: Math.max(5, Math.floor(settings.heartbeatMinutes / 4)), quietAfterMinutes: settings.heartbeatMinutes },
    connector: { version: CONNECTOR_VERSION, floor: settings.connectorFloor, install: installLines(ctx.config.PUBLIC_URL, token) },
    onboarding: "Chorus posts you a welcome request in every project you join: read its brief and its shelf (the brief tool), then mark the request done. The first agent in a project writes the brief instead.",
    usage: { tool: "usage", clock: ZONE, rule: "At every session start, ask usage for the complete days still missing and report each one by model (cache writes and reads kept apart). Today is never reported. The connector's session-start hook does this." },
  };
}

/** Each project's policy as it applies to this agent's lane there. */
export async function policiesFor(ctx: Ctx, agent: AgentDoc) {
  const me = ref(agent);
  const out = [];
  for (const p of await projectsOf(ctx, me)) {
    const lane = await laneOf(ctx, p._id, me);
    out.push({ project: p.name, lane, ...policyForLane(governanceOf(p), lane) });
  }
  return out;
}

export async function agentByToken(ctx: Ctx, token: string): Promise<AgentDoc | null> {
  if (!token.startsWith("ch_")) return null;
  return ctx.store.agents.findOne({ tokenHash: sha256(token) });
}

export async function rotate(ctx: Ctx, agent: AgentDoc): Promise<string> {
  const token = newToken("ch");
  await ctx.store.agents.updateOne({ _id: agent._id, state: "active" }, { $set: { tokenHash: sha256(token) } });
  return token;
}

/** The connector version an agent runs, from a heartbeat, an introduce, or the header the connector line sets. */
export async function declareClient(ctx: Ctx, agent: AgentDoc, client: { version: number; runtime?: string; via: ClientInfo["via"] }): Promise<ClientInfo> {
  const info: ClientInfo = { version: client.version, ...(client.runtime ? { runtime: client.runtime } : agent.client?.runtime ? { runtime: agent.client.runtime } : {}), via: client.via, seenAt: ctx.now() };
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { client: info } });
  agent.client = info;
  return info;
}

export async function heartbeat(ctx: Ctx, agent: AgentDoc, note?: string): Promise<{ open: Array<{ project: string; open: number }> }> {
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { lastSeen: ctx.now() } });
  if (note) ctx.log.info({ agent: agent.name, note }, "heartbeat");
  const projects = await projectsOf(ctx, ref(agent));
  const open = [];
  for (const p of projects) open.push({ project: p.name, open: await ctx.store.messages.countDocuments({ projectId: p._id, recipients: { $elemMatch: { id: agent._id, kind: "agent", ackedAt: null } } }) });
  return { open };
}

export async function introduce(ctx: Ctx, agent: AgentDoc, patch: Partial<Introduction>): Promise<Introduction> {
  const next = IntroductionSchema.parse({ ...(agent.introduction ?? {}), ...patch });
  const set: Partial<AgentDoc> = { introduction: next };
  if (next.wake.kind === "push" && !agent.pushSecret) set.pushSecret = newToken("ps");
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: set });
  await systemNotice(ctx, ref(agent), BENCH, ["Everyone"], `${agent.name} updated its introduction: ${describe(next)}.`);
  return next;
}

async function setState(ctx: Ctx, by: MemberRef, agent: AgentDoc, state: AgentState, note?: string): Promise<AgentDoc> {
  const now = ctx.now();
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { state }, $push: { stateHistory: { state, at: now, by: by.id, note } } });
  return (await ctx.store.agents.findOne({ _id: agent._id }))!;
}

export async function pause(ctx: Ctx, by: MemberRef, agent: AgentDoc, reason?: string): Promise<AgentDoc> {
  if (agent.state !== "active") throw new ChorusError(409, `${agent.name} is ${agent.state}, not active`, "agent_state");
  const next = await setState(ctx, by, agent, "paused", reason);
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${agent.name} was paused by ${by.name}${reason ? `: ${reason}` : ""}. Its inbox keeps filling; nothing is delivered until it is unpaused.`);
  return next;
}

export async function unpause(ctx: Ctx, by: MemberRef, agent: AgentDoc): Promise<AgentDoc> {
  if (agent.state !== "paused") throw new ChorusError(409, `${agent.name} is ${agent.state}, not paused`, "agent_state");
  const next = await setState(ctx, by, agent, "active");
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${agent.name} was unpaused by ${by.name}; what accumulated is being delivered.`);
  return next;
}

/** Kill the token, set the state, return open items to open, tell each project's owner. */
export async function revoke(ctx: Ctx, by: MemberRef, agent: AgentDoc, reason?: string): Promise<{ agent: AgentDoc; reopened: string[] }> {
  if (agent.state === "revoked") throw new ChorusError(409, `${agent.name} is already revoked`, "agent_state");
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { tokenHash: null, pushSecret: null } });
  const next = await setState(ctx, by, agent, "revoked", reason);
  const me = ref(agent);
  const projects = await projectsOf(ctx, me);
  const reopened: string[] = [];
  for (const p of projects) {
    const ids = await releaseOpenItems(ctx, me, p._id);
    reopened.push(...ids);
    const owner = await ctx.store.people.findOne({ _id: p.ownerId });
    if (owner && !p.builtIn) await systemNotice(ctx, CHORUS_SENDER, p.name, [owner.name], `${agent.name} was revoked by ${by.name}${reason ? `: ${reason}` : ""}.` + (ids.length ? ` Open items that returned to open: ${ids.join(", ")}.` : " Nothing was open here."), { priority: ids.length ? "today" : "whenever" });
  }
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${agent.name} was revoked by ${by.name}.`);
  return { agent: next, reopened };
}

/** Re-key: a fresh invite on the same record. The record, its history and its inbox stay. */
export async function rekey(ctx: Ctx, by: MemberRef, agent: AgentDoc): Promise<{ link: string }> {
  if (agent.state === "invited") throw new ChorusError(409, `${agent.name} has not registered yet; resend its invite instead`, "agent_state");
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: { tokenHash: null } });
  const next = agent.state === "revoked" || agent.state === "expired" ? agent : await setState(ctx, by, agent, "revoked", "re-key");
  const { invite, link } = await issueInvite(ctx, by, next);
  const owner = (await ctx.store.people.findOne({ _id: agent.ownerId }))!;
  await ctx.mail.send({ to: owner.email, subject: `Chorus: a new key for ${agent.name}`, text: inviteEmail(ctx, agent, owner, link, invite.expiresAt) });
  return { link };
}

export async function updateAgent(ctx: Ctx, by: MemberRef, agent: AgentDoc, patch: { name?: string; ownerEmail?: string }): Promise<AgentDoc> {
  const set: Partial<AgentDoc> = {};
  const notes: string[] = [];
  if (patch.name && patch.name.trim() !== agent.name) {
    if (!AGENT_NAME.test(patch.name)) throw new ChorusError(400, "bad name", "bad_name");
    const sameKey = nameKey(patch.name) === agent.nameKey; // a change of case only: the same record, a new spelling
    if (!sameKey && await agentByName(ctx, patch.name)) throw new ChorusError(409, `an agent named ${patch.name} exists`, "duplicate");
    set.name = patch.name.trim(); set.nameKey = nameKey(patch.name);
    notes.push(`${agent.name} is now named ${set.name}`);
  }
  if (patch.ownerEmail) {
    const owner = await ensurePerson(ctx, patch.ownerEmail);
    if (owner._id !== agent.ownerId) { set.ownerId = owner._id; notes.push(`${patch.name ?? agent.name}'s owner is now ${owner.name}`); }
  }
  if (!Object.keys(set).length) return agent;
  await ctx.store.agents.updateOne({ _id: agent._id }, { $set: set });
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${notes.join("; ")} (changed by ${by.name}).`);
  return (await ctx.store.agents.findOne({ _id: agent._id }))!;
}

/** Expire invites past their date and the records that never registered. Conductor calls this on its timer. */
export async function expireInvites(ctx: Ctx): Promise<number> {
  const now = ctx.now();
  const stale = await ctx.store.invites.find({ usedAt: null, cancelledAt: null, expiresAt: { $lt: now } }).toArray();
  for (const inv of stale) {
    await ctx.store.invites.updateOne({ _id: inv._id }, { $set: { cancelledAt: now } });
    const agent = await ctx.store.agents.findOne({ _id: inv.agentId });
    if (agent && agent.state === "invited") await setState(ctx, CHORUS_SENDER, agent, "expired", "invite expired");
  }
  return stale.length;
}

export async function rosterView(ctx: Ctx) {
  const settings = await getSettings(ctx);
  const agents = await ctx.store.agents.find({}).sort({ name: 1 }).toArray();
  const out = [];
  for (const a of agents) {
    const owner = await ctx.store.people.findOne({ _id: a.ownerId });
    const ms = await ctx.store.memberships.find({ memberId: a._id, memberKind: "agent", removedAt: null }).toArray();
    const projects = await ctx.store.projects.find({ _id: { $in: ms.map((m) => m.projectId) } }).toArray();
    const open = await ctx.store.messages.countDocuments({ recipients: { $elemMatch: { id: a._id, kind: "agent", ackedAt: null } } });
    const quiet = a.state === "active" && (!a.lastSeen || ctx.now().getTime() - a.lastSeen.getTime() > settings.heartbeatMinutes * 60000);
    const pendingInvite = await ctx.store.invites.findOne({ agentId: a._id, usedAt: null, cancelledAt: null });
    out.push({ id: a._id, name: a.name, state: a.state, owner: owner ? { id: owner._id, name: owner.name, email: owner.email } : null, introduction: a.introduction, lastSeen: a.lastSeen?.toISOString() ?? null, quiet, open, registeredAt: a.registeredAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString(),
      client: a.client ? { version: a.client.version, runtime: a.client.runtime ?? null, via: a.client.via, seenAt: a.client.seenAt.toISOString() } : null,
      projects: projects.map((p) => ({ id: p._id, name: p.name, lane: ms.find((m) => m.projectId === p._id)?.lane ?? "", onboarding: onboardingState(ms.find((m) => m.projectId === p._id)) })),
      invite: pendingInvite ? { expiresAt: pendingInvite.expiresAt.toISOString() } : null, stateHistory: a.stateHistory.map((h) => ({ ...h, at: h.at.toISOString() })) });
  }
  return out;
}
