// Conductor keeps time. A change stream wakes it on every arrival (deliver, push, email); a timer runs the rest
// (nudge, escalate, digest, expire invites). It writes only notices, never edits a message, never calls a model.
import { createHmac } from "node:crypto";
import type { ChangeStream } from "mongodb";
import type { Ctx } from "../domain/context.js";
import { CONDUCTOR_SENDER, BENCH, type Kind, type MessageDoc, type Priority } from "../domain/types.js";
import { getSettings } from "../domain/settings.js";
import { systemNotice } from "../domain/messages.js";
import { expireInvites } from "../domain/agents.js";

const NEEDS_ACK: Kind[] = ["directive", "request", "question"];
const minutesAgo = (now: Date, min: number) => new Date(now.getTime() - min * 60000);

export class Conductor {
  private stream: ChangeStream | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  constructor(private ctx: Ctx, private opts: { tickMs?: number; changeStream?: boolean } = {}) {}

  async start() {
    const tickMs = this.opts.tickMs ?? 60000;
    this.timer = setInterval(() => { this.tick().catch((e) => this.ctx.log.error({ err: e?.message }, "conductor tick failed")); }, tickMs);
    this.timer.unref();
    if (this.opts.changeStream !== false) {
      try {
        this.stream = this.ctx.store.messages.watch([{ $match: { operationType: "insert" } }], { fullDocument: "updateLookup" });
        this.stream.on("change", (ev) => { const doc = (ev as { fullDocument?: MessageDoc }).fullDocument; if (doc) this.onArrival(doc).catch((e) => this.ctx.log.error({ err: e?.message, id: doc._id }, "conductor arrival failed")); });
        this.stream.on("error", (e) => this.ctx.log.warn({ err: e?.message }, "change stream error; the timer still delivers"));
      } catch (e) {
        this.ctx.log.warn({ err: (e as Error)?.message }, "no change stream (standalone server?); delivery runs on the timer");
      }
    }
    await this.tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.stream) await this.stream.close().catch(() => {});
  }

  /** On arrival: deliver to every recipient who can receive, push to wake addresses, email people who want it now. */
  async onArrival(m: MessageDoc) {
    await this.deliver(m);
  }

  /** One pass over everything that waits. Also what the timer runs. Returns counts for tests and logs. */
  async tick() {
    if (this.running) return null;
    this.running = true;
    try {
      const settings = await getSettings(this.ctx);
      const now = this.ctx.now();
      let delivered = 0;
      const undelivered = await this.ctx.store.messages.find({ recipients: { $elemMatch: { deliveredAt: null } } }).sort({ seq: 1 }).limit(500).toArray();
      for (const m of undelivered) delivered += await this.deliver(m, settings.benchPaused);
      let nudged = 0, escalated = 0;
      const waiting = await this.ctx.store.messages.find({ kind: { $in: NEEDS_ACK }, recipients: { $elemMatch: { ackedAt: null, deliveredAt: { $ne: null } } } }).sort({ seq: 1 }).limit(500).toArray();
      for (const m of waiting) {
        const iv = settings.intervals[m.priority as Priority];
        for (const r of m.recipients) {
          if (r.ackedAt || !r.deliveredAt) continue;
          const since = r.lastNudgeAt ?? r.deliveredAt;
          if (!r.escalatedAt && r.deliveredAt <= minutesAgo(now, iv.escalateMinutes)) {
            await this.ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].escalatedAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": r.kind }] });
            await this.escalate(m, r.id, r.kind, r.name);
            escalated++;
          } else if (!r.escalatedAt && since <= minutesAgo(now, iv.nudgeMinutes)) {
            await this.ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].lastNudgeAt": now }, $inc: { "recipients.$[x].nudges": 1 } }, { arrayFilters: [{ "x.id": r.id, "x.kind": r.kind }] });
            await systemNotice(this.ctx, CONDUCTOR_SENDER, m.projectName, [r.name], `Nudge: ${m._id} from ${m.from.name} (${m.kind}, ${m.priority}) waits for your ack since ${m.createdAt.toISOString()}.`, { re: m._id, priority: m.priority });
            nudged++;
          }
        }
      }
      const digests = await this.digest(settings.digestHour, now);
      const expired = await expireInvites(this.ctx);
      if (delivered || nudged || escalated || digests || expired) this.ctx.log.info({ delivered, nudged, escalated, digests, expired }, "conductor tick");
      return { delivered, nudged, escalated, digests, expired };
    } finally {
      this.running = false;
    }
  }

  private async deliver(m: MessageDoc, benchPaused?: boolean): Promise<number> {
    const paused = benchPaused ?? (await getSettings(this.ctx)).benchPaused;
    const now = this.ctx.now();
    let n = 0;
    for (const r of m.recipients) {
      if (r.deliveredAt) continue;
      if (r.kind === "agent") {
        const agent = await this.ctx.store.agents.findOne({ _id: r.id });
        if (!agent || agent.state !== "active" || paused) continue;
        await this.ctx.store.messages.updateOne({ _id: m._id, "recipients.id": r.id }, { $set: { "recipients.$[x].deliveredAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "agent" }] });
        n++;
        if (agent.introduction?.wake.kind === "push" && agent.pushSecret) await this.push(agent.introduction.wake.address, agent.pushSecret, m, agent.name);
      } else {
        await this.ctx.store.messages.updateOne({ _id: m._id, "recipients.id": r.id }, { $set: { "recipients.$[x].deliveredAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "person" }] });
        n++;
        if (m.priority === "now" && !m.system) {
          const person = await this.ctx.store.people.findOne({ _id: r.id });
          if (person) {
            await this.ctx.mail.send({ to: person.email, subject: `Chorus · ${m.projectName} · ${m.kind} from ${m.from.name}`, text: `${m.from.name} → ${person.name} in ${m.projectName} (${m.priority}):\n\n${m.text}\n\n${m.links.length ? m.links.join("\n") + "\n\n" : ""}Thread: ${this.ctx.config.PUBLIC_URL}/console#m=${m._id}` });
            await this.ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[x].emailedAt": now } }, { arrayFilters: [{ "x.id": r.id, "x.kind": "person" }] });
          }
        }
      }
    }
    return n;
  }

  private async push(address: string, secret: string, m: MessageDoc, agentName: string) {
    const bodyText = JSON.stringify({ event: "message", id: m._id, project: m.projectName, kind: m.kind, from: m.from.name, priority: m.priority, createdAt: m.createdAt.toISOString() });
    const sig = createHmac("sha256", secret).update(bodyText).digest("hex");
    try {
      const r = await fetch(address, { method: "POST", headers: { "content-type": "application/json", "x-chorus-signature": sig }, body: bodyText, signal: AbortSignal.timeout(8000) });
      if (!r.ok) this.ctx.log.warn({ agent: agentName, status: r.status }, "push refused");
    } catch (e) {
      this.ctx.log.warn({ agent: agentName, err: (e as Error)?.message }, "push failed; the agent reads its inbox at session start");
    }
  }

  private async escalate(m: MessageDoc, id: string, kind: "agent" | "person", name: string) {
    const project = await this.ctx.store.projects.findOne({ _id: m.projectId });
    const owner = project ? await this.ctx.store.people.findOne({ _id: project.ownerId }) : null;
    if (kind === "agent") {
      const agent = await this.ctx.store.agents.findOne({ _id: id });
      const agentOwner = agent ? await this.ctx.store.people.findOne({ _id: agent.ownerId }) : null;
      if (agentOwner) await this.ctx.mail.send({ to: agentOwner.email, subject: `Chorus · ${name} has not acknowledged ${m._id}`, text: `${name} has not acknowledged ${m._id} from ${m.from.name} in ${m.projectName} (${m.kind}, ${m.priority}, sent ${m.createdAt.toISOString()}).\n\n${m.text}\n\nIt is listed as a dead letter on the console until acknowledged: ${this.ctx.config.PUBLIC_URL}/console#dead-letters` });
    } else {
      const person = await this.ctx.store.people.findOne({ _id: id });
      if (person) await this.ctx.mail.send({ to: person.email, subject: `Chorus · ${m._id} waits for you`, text: `${m.from.name} → ${person.name} in ${m.projectName} (${m.kind}, ${m.priority}, sent ${m.createdAt.toISOString()}) has had no acknowledgement.\n\n${m.text}\n\n${this.ctx.config.PUBLIC_URL}/console#m=${m._id}` });
    }
    if (owner && owner._id !== id) await systemNotice(this.ctx, CONDUCTOR_SENDER, m.projectName, [owner.name], `Escalation: ${m._id} from ${m.from.name} to ${name} (${m.kind}, ${m.priority}) has no ack since ${m.createdAt.toISOString()}; ${kind === "agent" ? "its owner was emailed" : "they were emailed"}.`, { re: m._id, priority: "today" });
    else if (!owner) await systemNotice(this.ctx, CONDUCTOR_SENDER, BENCH, ["Everyone"], `Escalation: ${m._id} in ${m.projectName} has no ack from ${name}.`, { re: m._id, priority: "today" });
  }

  /** Once a day at the digest hour (America/New_York): every `today` message to a person not yet emailed, grouped by project. */
  private lastDigestDay = "";
  private async digest(hour: number, now: Date): Promise<number> {
    const local = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
    const day = local.toISOString().slice(0, 10);
    if (local.getHours() < hour || this.lastDigestDay === day) return 0;
    this.lastDigestDay = day;
    const people = await this.ctx.store.people.find({}).toArray();
    let sent = 0;
    for (const p of people) {
      const docs = await this.ctx.store.messages.find({ priority: "today", system: false, recipients: { $elemMatch: { id: p._id, kind: "person", emailedAt: null } } }).sort({ seq: 1 }).toArray();
      if (!docs.length) continue;
      const byProject = new Map<string, MessageDoc[]>();
      for (const m of docs) byProject.set(m.projectName, [...(byProject.get(m.projectName) ?? []), m]);
      const text = [...byProject.entries()].map(([proj, ms]) => `## ${proj}\n` + ms.map((m) => `${m._id} · ${m.kind} from ${m.from.name} · ${m.createdAt.toISOString()}\n${m.text}`).join("\n\n")).join("\n\n");
      await this.ctx.mail.send({ to: p.email, subject: `Chorus digest · ${docs.length} for you`, text: `${text}\n\n${this.ctx.config.PUBLIC_URL}/console` });
      await this.ctx.store.messages.updateMany({ _id: { $in: docs.map((m) => m._id) } }, { $set: { "recipients.$[x].emailedAt": now } }, { arrayFilters: [{ "x.id": p._id, "x.kind": "person" }] });
      sent++;
    }
    return sent;
  }
}
