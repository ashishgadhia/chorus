// Conductor keeps time. A change stream wakes it on every arrival (deliver); a timer runs the rest (deliver what
// waited, nudge, escalate, digest, expire invites). It writes only notices, never edits a message, and calls a
// model only through the governance reading at send time, never to act.
import type { ChangeStream } from "mongodb";
import type { Ctx } from "../domain/context.js";
import { CONDUCTOR_SENDER, BENCH, type Kind, type MessageDoc, type Priority } from "../domain/types.js";
import { getSettings } from "../domain/settings.js";
import { systemNotice } from "../domain/messages.js";
import { expireInvites } from "../domain/agents.js";
import { sweepFiles } from "../domain/files.js";
import { enabledProjectIds } from "../domain/projects.js";
import { usageStatus } from "../domain/usage.js";
import { nyParts, addDays } from "../domain/clock.js";
import { CONNECTOR_VERSION, installLines } from "../connector.js";
import type { SettingsDoc } from "../domain/types.js";
import { deliverRecipient } from "../domain/delivery.js";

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
        this.stream.on("change", (ev) => { const doc = (ev as { fullDocument?: MessageDoc }).fullDocument; if (doc) this.deliverIfOn(doc).catch((e) => this.ctx.log.error({ err: e?.message, id: doc._id }, "conductor arrival failed")); });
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

  private async deliverIfOn(m: MessageDoc) {
    const p = await this.ctx.store.projects.findOne({ _id: m.projectId });
    if (p?.disabled) return;
    await this.deliver(m);
  }

  /** Deliver to every recipient who can receive now: not held, not refused, not denied, agent active, bench not paused. */
  async deliver(m: MessageDoc, benchPaused?: boolean): Promise<number> {
    const paused = benchPaused ?? (await getSettings(this.ctx)).benchPaused;
    let n = 0;
    for (const r of m.recipients) if (await deliverRecipient(this.ctx, m, r, { benchPaused: paused })) n++;
    return n;
  }

  /** One pass over everything that waits. Also what the timer runs. Returns counts for tests and logs. */
  async tick() {
    if (this.running) return null;
    this.running = true;
    try {
      const settings = await getSettings(this.ctx);
      const now = this.ctx.now();
      let delivered = 0;
      const on = await enabledProjectIds(this.ctx); // a disabled project is left alone: nothing delivered, nudged or escalated there
      const undelivered = await this.ctx.store.messages.find({ projectId: { $in: on }, recipients: { $elemMatch: { deliveredAt: null, held: { $ne: true }, refused: { $ne: true }, deniedAt: null } } }).sort({ seq: 1 }).limit(500).toArray();
      for (const m of undelivered) delivered += await this.deliver(m, settings.benchPaused);
      let nudged = 0, escalated = 0;
      const waiting = await this.ctx.store.messages.find({ projectId: { $in: on }, kind: { $in: NEEDS_ACK }, recipients: { $elemMatch: { ackedAt: null, deliveredAt: { $ne: null } } } }).sort({ seq: 1 }).limit(500).toArray();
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
      const dropped = await sweepFiles(this.ctx).catch(() => 0);   // uploads no message named within a day
      if (dropped) this.ctx.log.info({ dropped }, "unattached files dropped");
      const connectors = await this.sweepConnectors(now, settings);
      const usageNudges = await this.nudgeUsage(now);
      if (delivered || nudged || escalated || digests || expired || connectors || usageNudges) this.ctx.log.info({ delivered, nudged, escalated, digests, expired, connectors, usageNudges }, "conductor tick");
      return { delivered, nudged, escalated, digests, expired, connectors, usageNudges };
    } finally {
      this.running = false;
    }
  }

  /** Once a day: an agent on a connector below the current version, or seen today without declaring one, is told how to upgrade; its owner too. */
  private async sweepConnectors(now: Date, settings: SettingsDoc): Promise<number> {
    const { day } = nyParts(now);
    const install = installLines(this.ctx.config.PUBLIC_URL, null);
    let n = 0;
    for (const a of await this.ctx.store.agents.find({ state: "active" }).toArray()) {
      const declared = a.client?.version ?? null;
      if (declared !== null && declared >= CONNECTOR_VERSION) continue;
      if (declared === null && !(a.lastSeen && nyParts(a.lastSeen).day === day)) continue;
      if (a.connectorNoticedDay === day) continue;
      const owner = await this.ctx.store.people.findOne({ _id: a.ownerId });
      const text = declared === null
        ? `${a.name} has not declared a connector version. The current connector is v${CONNECTOR_VERSION}: install it and heartbeat with client.version. ${install.readme}`
        : `${a.name} runs connector v${declared}; v${CONNECTOR_VERSION} is current. Install it: ${install.claudeCode} (the floor is v${settings.connectorFloor}; below it, writes are refused).`;
      await systemNotice(this.ctx, CONDUCTOR_SENDER, BENCH, [a.name, ...(owner && owner.name !== a.name ? [owner.name] : [])], text, { priority: "today" });
      await this.ctx.store.agents.updateOne({ _id: a._id }, { $set: { connectorNoticedDay: day } });
      n++;
    }
    return n;
  }

  /** After midday New York: an agent seen today with yesterday's usage missing is asked once to report it. */
  private async nudgeUsage(now: Date): Promise<number> {
    const { day, hour } = nyParts(now);
    if (hour < 12) return 0;
    const yesterday = addDays(day, -1);
    let n = 0;
    for (const a of await this.ctx.store.agents.find({ state: "active" }).toArray()) {
      if (!a.lastSeen || nyParts(a.lastSeen).day !== day || a.usageNudgedDay === day) continue;
      const s = await usageStatus(this.ctx, a);
      if (!s.missing.includes(yesterday)) continue;
      await systemNotice(this.ctx, CONDUCTOR_SENDER, BENCH, [a.name], `Report your usage for ${yesterday}${s.missing.length > 1 ? ` and ${s.missing.length - 1} earlier ${s.missing.length === 2 ? "day" : "days"}` : ""}: the usage tool, or the connector's session-start hook.`, { priority: "today" });
      await this.ctx.store.agents.updateOne({ _id: a._id }, { $set: { usageNudgedDay: day } });
      n++;
    }
    return n;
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
