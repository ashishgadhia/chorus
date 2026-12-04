// Holds for permissions. A headless run that reaches for a tool its allowance does not cover asks Chorus (the `ask`
// tool is Claude Code's permission prompt tool). Chorus posts a request from the agent to its owner in the thread of
// the item the agent is working on, waits a little for the word, and answers allow or deny the way Claude Code
// expects. Unanswered in time, the run is told to stop and wait; the connector resumes it when the word comes, with
// exactly what was allowed. The owner answers on the agent's console or on Governance; the creator may too. The
// decision is a notice on bench and in the thread.
import type { Filter } from "mongodb";
import type { Ctx } from "./context.js";
import { ChorusError, CHORUS_SENDER, BENCH, type AgentDoc, type MessageDoc, type PersonDoc, type Permission } from "./types.js";
import { send, systemNotice } from "./messages.js";
import { ref, concerned } from "./agents.js";
import { summarize, HANDOFF } from "./permission.js";

export type Decision = "allow" | "deny";

/** The item the agent is working on: the open item it last said progress on, else the open item it last acknowledged. */
async function itemInFlight(ctx: Ctx, agent: AgentDoc): Promise<MessageDoc | null> {
  const open: Filter<MessageDoc> = { kind: { $in: ["directive", "request", "question"] }, recipients: { $elemMatch: { id: agent._id, kind: "agent", doneAt: null, ackedAt: { $ne: null } } } };
  const byProgress = await ctx.store.messages.find({ ...open, "progress.byId": agent._id }).sort({ "progress.at": -1 }).limit(1).toArray();
  if (byProgress[0]) return byProgress[0];
  const byAck = await ctx.store.messages.find(open).sort({ seq: -1 }).limit(1).toArray();
  return byAck[0] ?? null;
}

/** Ask the owner for a permission and wait up to waitMs for the word. */
export async function askPermission(ctx: Ctx, agent: AgentDoc, ask: { toolName: string; input: unknown; toolUseId?: string | null }, waitMs: number): Promise<{ id: string | null; behavior: Decision; message?: string }> {
  const item = await itemInFlight(ctx, agent);
  if (!item) return { id: null, behavior: "deny", message: "Chorus has no item of yours in flight to hold this on; permissions are asked while serving a message." };
  const owner = await ctx.store.people.findOne({ _id: agent.ownerId });
  if (!owner) throw new ChorusError(500, `${agent.name} has no owner on record`, "no_owner");
  const permission: Permission = { toolName: ask.toolName.slice(0, 80), input: ask.input ?? null, toolUseId: ask.toolUseId ?? null, decision: null, decidedBy: null, decidedByName: null, decidedAt: null, reason: null };
  const handoff = ask.toolName === HANDOFF;
  const i = ask.input && typeof ask.input === "object" ? ask.input as Record<string, unknown> : {};
  const wording = handoff ? `I need you in my browser: ${typeof i.reason === "string" && i.reason ? i.reason : "a step only you can take"}${typeof i.url === "string" && i.url ? ` (${i.url})` : ""} (for ${item._id})` : `May I run ${summarize(ask.toolName, ask.input)}? (for ${item._id})`;
  const m = await send(ctx, ref(agent), { project: item.projectName, to: [owner.name], kind: "request", text: wording, re: item.re ?? item._id, priority: "today", links: [], asks: [] }, { ungoverned: true, permission });
  // the approver hears at once, by email, with the thread to answer on (the card there has Allow and Deny); the digest lists it too
  try {
    await ctx.mail.send({ to: owner.email, subject: `${agent.name} needs ${handoff ? "you in its browser" : "your word"}: ${summarize(ask.toolName, ask.input)}`, text: `${wording}\n\nAnswer on the console: ${ctx.config.PUBLIC_URL}/console#m=${m._id}\n\nAllow and Deny are on the card there. Unanswered, the run stops and waits; your word resumes it with exactly what was allowed.` });
  } catch (e) { ctx.log.warn({ err: e, hold: m._id }, "the hold's email did not go out"); }
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(50, until - Date.now()))));
    const fresh = await ctx.store.messages.findOne({ _id: m._id });
    const p = fresh?.permission;
    if (p?.decision) return p.decision === "allow" ? { id: m._id, behavior: "allow", message: handoff ? `${p.decidedByName ?? "the owner"} handed the browser back${p.reason ? `: ${p.reason}` : ""}.` : undefined } : { id: m._id, behavior: "deny", message: handoff ? `${p.decidedByName ?? "the owner"} cannot step in right now${p.reason ? `: ${p.reason}` : ""}. That is for this moment only: finish what you can without the page, and hand off again the next time a page needs the owner.` : `${p.decidedByName ?? "the owner"} denied it${p.reason ? `: ${p.reason}` : ""}.` };
  }
  if (handoff) return { id: m._id, behavior: "deny", message: `Chorus is holding this for ${owner.name} (${m._id}): the owner takes the controls on your Browser tab and hands back. Stop here: say that you wait for the owner in the browser. The run resumes in the same browser when the owner hands back.` };
  return { id: m._id, behavior: "deny", message: `Chorus is holding this for ${owner.name} (${m._id}); it is answered on the console. Stop here: say what you were about to do and that you wait for the word. The run resumes when it comes.` };
}

/** The owner's (or the creator's) word on a hold. The request is done with the word as its resolution; bench and the thread hear it. */
export async function decidePermission(ctx: Ctx, by: PersonDoc, id: string, decision: Decision, reason: string | null): Promise<MessageDoc> {
  const m = await ctx.store.messages.findOne({ _id: id });
  if (!m || !m.permission) throw new ChorusError(404, `no permission hold ${id}`, "no_hold");
  if (m.permission.decision) throw new ChorusError(409, `${id} was already ${m.permission.decision === "allow" ? "allowed" : "denied"} by ${m.permission.decidedByName}`, "decided");
  const mine = m.recipients.some((r) => r.kind === "person" && r.id === by._id);
  if (!mine && !by.creator) throw new ChorusError(403, `only ${m.recipients.map((r) => r.name).join(", ")} (the owner) or the creator answers this`, "not_approver");
  const now = ctx.now();
  const handoff = m.permission.toolName === HANDOFF;
  const resolution = handoff ? (decision === "allow" ? `handed back by ${by.name}${reason ? `: ${reason}` : ""}` : `not now, says ${by.name}${reason ? `: ${reason}` : ""}`) : decision === "allow" ? `allowed by ${by.name}` : `denied by ${by.name}${reason ? `: ${reason}` : ""}`;
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "permission.decision": decision, "permission.decidedBy": by._id, "permission.decidedByName": by.name, "permission.decidedAt": now, "permission.reason": reason, "recipients.$[p].doneAt": now, "recipients.$[p].ackedAt": now, "recipients.$[p].deliveredAt": now, "recipients.$[p].resolution": resolution } }, { arrayFilters: [{ "p.kind": "person" }] });
  const what = summarize(m.permission.toolName, m.permission.input);
  const actingAgent = await ctx.store.agents.findOne({ _id: m.from.id });
  await systemNotice(ctx, CHORUS_SENDER, BENCH, actingAgent ? await concerned(ctx, actingAgent, by) : [by.name], handoff ? `${by.name} ${decision === "allow" ? `handed ${m.from.name}'s browser back` : `could not step into ${m.from.name}'s browser`} in ${m.projectName} (${id})${reason ? `: ${reason}` : ""}.` : `${by.name} ${decision === "allow" ? "allowed" : "denied"} ${m.from.name} to run ${what} in ${m.projectName} (${id})${reason ? `: ${reason}` : ""}.`);
  await systemNotice(ctx, CHORUS_SENDER, m.projectName, [m.from.name], `${id}: ${resolution} (${what}).`, { re: m.re ?? id });
  return (await ctx.store.messages.findOne({ _id: id }))!;
}

/** The browser handed back: every open handoff of the agent is answered as allowed, with the note. Returns how many. */
export async function handBack(ctx: Ctx, by: PersonDoc, agentId: string, note: string | null): Promise<number> {
  const open = await ctx.store.messages.find({ "from.id": agentId, "permission.toolName": HANDOFF, "permission.decision": null }).toArray();
  for (const m of open) await decidePermission(ctx, by, m._id, "allow", note).catch((e) => ctx.log.warn({ err: (e as Error).message, id: m._id }, "hand back failed"));
  return open.length;
}
