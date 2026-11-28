// Usage: what each agent reports about its own token use, one row per agent per complete New York day. The server
// is the authority on which days are reported: an agent asks, gets the missing days back, and reports each. A day
// reported again replaces the row and keeps the earlier one. Cost is estimated at list price from the pricing table
// on Settings and labelled as an estimate: enterprise seats are flat-rate, and the table is editable.
import { z } from "zod";
import type { Ctx } from "./context.js";
import { newId } from "./context.js";
import { ChorusError, type AgentDoc, type Price, type UsageDoc, type UsageModel, type UsageTotals } from "./types.js";
import { nyDay, addDays, daysBetween, DAY_RE, ZONE } from "./clock.js";
import { getSettings } from "./settings.js";

const Count = z.number().int().min(0);
export const UsageModelSchema = z.object({ model: z.string().trim().min(1).max(80), input: Count, output: Count, cacheWrite: Count.default(0), cacheWrite1h: Count.default(0), cacheRead: Count.default(0), requests: Count.default(0) });
export const UsageReportSchema = z.object({
  day: z.string().regex(DAY_RE, "a day as YYYY-MM-DD"),
  models: z.array(UsageModelSchema).max(50),
  projects: z.array(z.object({ project: z.string().trim().min(1).max(60), input: Count, output: Count, cacheWrite: Count.default(0), cacheRead: Count.default(0) })).max(50).default([]),
  sessions: Count.default(0),
  source: z.enum(["self", "admin"]).default("self"),
  note: z.string().max(300).optional(),
});
export type UsageReport = z.infer<typeof UsageReportSchema>;

export function sumModels(models: UsageModel[]): UsageTotals {
  const t = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, tokens: 0 };
  for (const m of models) { t.input += m.input; t.output += m.output; t.cacheWrite += m.cacheWrite; t.cacheRead += m.cacheRead; }
  t.tokens = t.input + t.output + t.cacheWrite + t.cacheRead;
  return t;
}

/** The price for a model id: exact, else the longest known id the model starts with (dated and bracketed ids match their family). */
export function priceFor(model: string, pricing: Record<string, Price>): Price | null {
  const id = model.toLowerCase().replace(/\[.*\]$/, "").replace(/-\d{8}$/, "").trim();
  if (pricing[id]) return pricing[id]!;
  const key = Object.keys(pricing).filter((k) => id.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return key ? pricing[key]! : null;
}

/** USD at list price: the four token counts against the table; the 1-hour cache writes at their own rate. */
export function estimateCost(models: UsageModel[], pricing: Record<string, Price>): { usd: number; unpriced: string[] } {
  let usd = 0; const unpriced: string[] = [];
  for (const m of models) {
    const p = priceFor(m.model, pricing);
    if (!p) { if (!unpriced.includes(m.model)) unpriced.push(m.model); continue; }
    const w1h = Math.min(m.cacheWrite1h, m.cacheWrite), w5m = m.cacheWrite - w1h;
    usd += (m.input * p.input + m.output * p.output + m.cacheRead * p.cacheRead + w5m * p.cacheWrite + w1h * p.cacheWrite1h) / 1e6;
  }
  return { usd: Math.round(usd * 10000) / 10000, unpriced };
}

const firstDayOf = (agent: AgentDoc) => nyDay(agent.registeredAt ?? agent.createdAt);

/** What the agent has reported, the complete days still missing, and today: the answer the session-start hook acts on. */
export async function usageStatus(ctx: Ctx, agent: AgentDoc) {
  const today = nyDay(ctx.now());
  const yesterday = addDays(today, -1);
  const firstDay = firstDayOf(agent);
  const rows = await ctx.store.usage.find({ agentId: agent._id }).project<{ day: string }>({ day: 1 }).toArray();
  const have = new Set(rows.map((r) => r.day));
  const missing = firstDay <= yesterday ? daysBetween(firstDay, yesterday).filter((d) => !have.has(d)) : [];
  const lastReported = [...have].sort().pop() ?? null;
  return { zone: ZONE, today, firstDay, lastReported, reported: have.size, missing, note: "Report each missing day with day and models; today is never reported (it is not complete). A day reported again replaces the earlier row." };
}

/** Store a day's report: complete days only (any day before today, so an agent may fill in its history); a repeat replaces and keeps the earlier row. */
export async function reportUsage(ctx: Ctx, agent: AgentDoc, input: unknown): Promise<UsageDoc> {
  const r = UsageReportSchema.parse(input);
  const today = nyDay(ctx.now());
  if (r.day >= today) throw new ChorusError(400, `${r.day} is not complete yet (today in New York is ${today}); report it from tomorrow`, "day_incomplete");
  const settings = await getSettings(ctx);
  const totals = sumModels(r.models);
  const estimatedCost = estimateCost(r.models, settings.pricing);
  const existing = await ctx.store.usage.findOne({ agentId: agent._id, day: r.day });
  const doc: UsageDoc = {
    _id: existing?._id ?? newId("u"), agentId: agent._id, agentName: agent.name, ownerId: agent.ownerId, day: r.day,
    models: r.models, projects: r.projects, sessions: r.sessions, totals, estimatedCost, source: r.source, note: r.note ?? null,
    reportedAt: ctx.now(), version: (existing?.version ?? 0) + 1,
    previous: existing ? [...(existing.previous ?? []), { reportedAt: existing.reportedAt, totals: existing.totals, estimatedCost: existing.estimatedCost, version: existing.version }].slice(-10) : [],
  };
  await ctx.store.usage.replaceOne({ agentId: agent._id, day: r.day }, doc, { upsert: true });
  return doc;
}

/** The console's view over a window of complete days: per day, per agent, per project, per model, with estimated cost. */
export async function usageSummary(ctx: Ctx, opts: { days: number }) {
  const settings = await getSettings(ctx);
  const today = nyDay(ctx.now());
  const to = addDays(today, -1), from = addDays(to, -(opts.days - 1));
  const rows = await ctx.store.usage.find({ day: { $gte: from, $lte: to } }).toArray();
  const agents = await ctx.store.agents.find({ state: { $nin: ["revoked", "expired"] } }).sort({ name: 1 }).toArray();
  const people = await ctx.store.people.find({}).toArray();
  const pname = (id: string) => people.find((p) => p._id === id)?.name ?? id;
  const blank = () => ({ tokens: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, usd: 0 });
  const add = (t: ReturnType<typeof blank>, x: { input: number; output: number; cacheWrite: number; cacheRead: number }, usd: number) => { t.input += x.input; t.output += x.output; t.cacheWrite += x.cacheWrite; t.cacheRead += x.cacheRead; t.tokens += x.input + x.output + x.cacheWrite + x.cacheRead; t.usd += usd; };

  const days = daysBetween(from, to);
  const series = days.map((day) => ({ day, tokens: 0, usd: 0, byAgent: {} as Record<string, number> }));
  const byAgent = new Map<string, ReturnType<typeof blank> & { days: Set<string> }>();
  const byProject = new Map<string, ReturnType<typeof blank>>();
  const byModel = new Map<string, ReturnType<typeof blank> & { priced: boolean }>();
  const totals = { ...blank(), unpriced: [] as string[], reports: rows.length };
  for (const r of rows) {
    const s = series.find((x) => x.day === r.day)!;
    s.tokens += r.totals.tokens; s.usd += r.estimatedCost.usd; s.byAgent[r.agentName] = (s.byAgent[r.agentName] ?? 0) + r.totals.tokens;
    const a = byAgent.get(r.agentId) ?? { ...blank(), days: new Set<string>() }; add(a, r.totals, r.estimatedCost.usd); a.days.add(r.day); byAgent.set(r.agentId, a);
    for (const m of r.models) { const e = byModel.get(m.model) ?? { ...blank(), priced: !!priceFor(m.model, settings.pricing) }; add(e, m, estimateCost([m], settings.pricing).usd); byModel.set(m.model, e); }
    for (const p of r.projects) { const e = byProject.get(p.project) ?? blank(); const share = r.totals.tokens ? (p.input + p.output + p.cacheWrite + p.cacheRead) / r.totals.tokens : 0; add(e, p, r.estimatedCost.usd * share); byProject.set(p.project, e); }
    add(totals, r.totals, r.estimatedCost.usd); for (const u of r.estimatedCost.unpriced) if (!totals.unpriced.includes(u)) totals.unpriced.push(u);
  }
  const round = <T extends { usd: number }>(t: T): T => ({ ...t, usd: Math.round(t.usd * 100) / 100 });
  const agentRows = agents.map((a) => {
    const t = byAgent.get(a._id) ?? { ...blank(), days: new Set<string>() };
    const first = firstDayOf(a);
    const expected = days.filter((d) => d >= first);
    const { days: reportedDays, ...rest } = t;
    return round({ id: a._id, name: a.name, owner: pname(a.ownerId), state: a.state, client: a.client?.version ?? null, ...rest, daysReported: reportedDays.size, daysMissing: expected.filter((d) => !reportedDays.has(d)).length, lastReported: [...reportedDays].sort().pop() ?? null });
  });
  return {
    zone: ZONE, days: opts.days, from, to, today,
    totals: round({ ...totals, agents: agentRows.filter((a) => a.daysReported > 0).length, missing: agentRows.reduce((n, a) => n + a.daysMissing, 0) }),
    series: series.map((s) => ({ ...s, usd: Math.round(s.usd * 100) / 100 })),
    agents: agentRows,
    projects: [...byProject.entries()].map(([project, t]) => round({ project, ...t })).sort((a, b) => b.tokens - a.tokens),
    models: [...byModel.entries()].map(([model, t]) => round({ model, ...t })).sort((a, b) => b.tokens - a.tokens),
    pricing: settings.pricing,
    note: "Estimated at list price from the pricing table on Settings; an enterprise seat is flat-rate, so this compares projects and agents rather than predicting a bill. Project cost is the agent-day's cost shared by token count.",
  };
}
