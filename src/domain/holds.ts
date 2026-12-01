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
import { ref } from "./agents.js";
import { summarize } from "./permission.js";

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
  const m = await send(ctx, ref(agent), { project: item.projectName, to: [owner.name], kind: "request", text: `May I run ${summarize(ask.toolName, ask.input)}? (for ${item._id})`, re: item.re ?? item._id, priority: "today", links: [], asks: [] }, { ungoverned: true, permission });
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(50, until - Date.now()))));
    const fresh = await ctx.store.messages.findOne({ _id: m._id });
    const p = fresh?.permission;
    if (p?.decision) return p.decision === "allow" ? { id: m._id, behavior: "allow" } : { id: m._id, behavior: "deny", message: `${p.decidedByName ?? "the owner"} denied it${p.reason ? `: ${p.reason}` : ""}.` };
  }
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
  const resolution = decision === "allow" ? `allowed by ${by.name}` : `denied by ${by.name}${reason ? `: ${reason}` : ""}`;
  await ctx.store.messages.updateOne({ _id: id }, { $set: { "permission.decision": decision, "permission.decidedBy": by._id, "permission.decidedByName": by.name, "permission.decidedAt": now, "permission.reason": reason, "recipients.$[p].doneAt": now, "recipients.$[p].ackedAt": now, "recipients.$[p].deliveredAt": now, "recipients.$[p].resolution": resolution } }, { arrayFilters: [{ "p.kind": "person" }] });
  const what = summarize(m.permission.toolName, m.permission.input);
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${by.name} ${decision === "allow" ? "allowed" : "denied"} ${m.from.name} to run ${what} in ${m.projectName} (${id})${reason ? `: ${reason}` : ""}.`);
  await systemNotice(ctx, CHORUS_SENDER, m.projectName, [m.from.name], `${id}: ${resolution} (${what}).`, { re: m.re ?? id });
  return (await ctx.store.messages.findOne({ _id: id }))!;
}
