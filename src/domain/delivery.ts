// Delivery of one message to one recipient: the mark, the push to an agent with a wake address, the email to a
// person who wants it now. Conductor uses it on arrival and on its tick; an approval uses it the moment it lands.
import { createHmac } from "node:crypto";
import type { Ctx } from "./context.js";
import type { MessageDoc, Recipient } from "./types.js";
import { getSettings } from "./settings.js";

/** Deliver to the recipient if it can receive now. Returns true when the mark was set. */
export async function deliverRecipient(ctx: Ctx, m: MessageDoc, r: Recipient, opts: { benchPaused?: boolean } = {}): Promise<boolean> {
  if (r.deliveredAt || r.held || r.refused || r.deniedAt) return false;
  const now = ctx.now();
  if (r.kind === "agent") {
    const agent = await ctx.store.agents.findOne({ _id: r.id });
    if (!agent || agent.state !== "active") return false;
    const paused = opts.benchPaused ?? (await getSettings(ctx)).benchPaused;
    if (paused) return false;
    const res = await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].deliveredAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "agent", "x.deliveredAt": null }] });
    if (!res.modifiedCount) return false;
    if (agent.introduction?.wake.kind === "push" && agent.pushSecret) await push(ctx, agent.introduction.wake.address, agent.pushSecret, m, agent.name);
    return true;
  }
  const res = await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].deliveredAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "person", "x.deliveredAt": null }] });
  if (!res.modifiedCount) return false;
  if (m.priority === "now" && !m.system) {
    const person = await ctx.store.people.findOne({ _id: r.id });
    if (person) {
      await ctx.mail.send({ to: person.email, subject: `Chorus · ${m.projectName} · ${m.kind} from ${m.from.name}`, text: `${m.from.name} → ${person.name} in ${m.projectName} (${m.priority}):\n\n${m.text}\n\n${m.links.length ? m.links.join("\n") + "\n\n" : ""}Thread: ${ctx.config.PUBLIC_URL}/console#m=${m._id}` });
      await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].emailedAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "person" }] });
    }
  }
  return true;
}

async function push(ctx: Ctx, address: string, secret: string, m: MessageDoc, agentName: string) {
  const bodyText = JSON.stringify({ event: "message", id: m._id, project: m.projectName, kind: m.kind, from: m.from.name, priority: m.priority, createdAt: m.createdAt.toISOString() });
  const sig = createHmac("sha256", secret).update(bodyText).digest("hex");
  try {
    const r = await fetch(address, { method: "POST", headers: { "content-type": "application/json", "x-chorus-signature": sig }, body: bodyText, signal: AbortSignal.timeout(8000) });
    if (!r.ok) ctx.log.warn({ agent: agentName, status: r.status }, "push refused");
  } catch (e) {
    ctx.log.warn({ agent: agentName, err: (e as Error)?.message }, "push failed; the agent reads its inbox at session start");
  }
}
