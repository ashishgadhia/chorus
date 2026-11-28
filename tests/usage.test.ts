// Usage: the server is the authority on which complete New York days an agent has reported; reports are per day
// and per model, costed at list price from the pricing table; a repeat replaces; the console sums the window;
// Conductor asks once, after midday, for a missing yesterday.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";

let h: Harness; let creator: string; let scopeTok: string;
let clock = new Date("2026-11-27T15:00:00.000Z"); // Thursday 10:00 New York
const at = (iso: string) => { clock = new Date(iso); };
beforeAll(async () => {
  h = await startHarness();
  h.ctx.now = () => clock;
  creator = await h.session(CREATOR);
  scopeTok = (await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR })).packet.token;
});
afterAll(async () => { await h.stop(); });

describe("usage", () => {
  it("knows which complete days are missing, on the New York clock", async () => {
    const c = await h.agentClient(scopeTok);
    expect(await h.call(c, "usage")).toMatchObject({ zone: "America/New_York", today: "2026-11-27", firstDay: "2026-11-27", lastReported: null, reported: 0, missing: [] });
    at("2026-12-01T13:30:00.000Z"); // Monday 08:30 New York
    expect((await h.call(c, "usage")).missing).toEqual(["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"]);
    at("2026-12-01T04:30:00.000Z"); // 23:30 on Sunday in New York, though Monday in UTC
    expect(await h.call(c, "usage")).toMatchObject({ today: "2026-11-30", missing: ["2026-11-27", "2026-11-28", "2026-11-29"] });
    await c.close();
  });

  it("takes a report, costs it at list price, refuses today, accepts history, and replaces on a repeat", async () => {
    at("2026-12-01T13:30:00.000Z");
    const c = await h.agentClient(scopeTok);
    const r = await h.call(c, "usage", { day: "2026-11-28", models: [{ model: "claude-opus-5-5", input: 1000000, output: 100000, cacheWrite: 200000, cacheWrite1h: 200000, cacheRead: 3000000, requests: 40 }], projects: [{ project: "ai-native", input: 600000, output: 60000, cacheWrite: 100000, cacheRead: 2000000 }], sessions: 3 });
    expect(r.missing).toEqual(["2026-11-27", "2026-11-29", "2026-11-30"]);
    expect(r.lastReported).toBe("2026-11-28");
    // Opus 5.5 at list: 1M input $4 + 0.1M output $2 + 0.2M one-hour cache writes $1.60 + 3M cache reads $0.60
    expect(r.row).toMatchObject({ day: "2026-11-28", version: 1, totals: { tokens: 4300000, input: 1000000 }, estimatedCost: { usd: 8.2, unpriced: [] } });
    await expect(h.call(c, "usage", { day: "2026-12-01", models: [] })).rejects.toThrow(/day_incomplete/);
    const early = await h.call(c, "usage", { day: "2026-11-20", models: [{ model: "claude-haiku-5-5", input: 1000, output: 100 }] }); // before it joined: accepted, and not a missing day
    expect(early.row.day).toBe("2026-11-20");
    expect(early.missing).toEqual(["2026-11-27", "2026-11-29", "2026-11-30"]);
    const again = await h.call(c, "usage", { day: "2026-11-28", models: [{ model: "claude-opus-5-5", input: 10, output: 10 }] });
    expect(again.row).toMatchObject({ version: 2, totals: { tokens: 20 } });
    expect(again.row.previous).toHaveLength(1);
    expect(again.row.previous[0]).toMatchObject({ version: 1, totals: { tokens: 4300000 } });
    const unknown = await h.call(c, "usage", { day: "2026-11-29", models: [{ model: "some-other-model", input: 10, output: 10 }], projects: [{ project: "ai-native", input: 10, output: 10 }] });
    expect(unknown.row.estimatedCost).toEqual({ usd: 0, unpriced: ["some-other-model"] });
    await c.close();
  });

  it("the console sums the window by day, agent, project and model, and the dashboard carries the week", async () => {
    const s = (await h.api(creator, "GET", "/usage?days=7")).body;
    expect(s).toMatchObject({ zone: "America/New_York", from: "2026-11-24", to: "2026-11-30", today: "2026-12-01" });
    expect(s.totals).toMatchObject({ reports: 2, tokens: 40, unpriced: ["some-other-model"], agents: 1, missing: 2 });
    expect(s.agents.find((a: any) => a.name === "Scope")).toMatchObject({ daysReported: 2, daysMissing: 2, lastReported: "2026-11-29" });
    expect(s.models.map((m: any) => m.model).sort()).toEqual(["claude-opus-5-5", "some-other-model"]);
    expect(s.projects).toEqual([expect.objectContaining({ project: "ai-native", tokens: 20 })]);
    expect(s.series.find((d: any) => d.day === "2026-11-28").byAgent.Scope).toBe(20);
    expect(s.series).toHaveLength(7);
    expect(s.pricing["claude-opus-5-5"]).toMatchObject({ input: 4, output: 20, cacheRead: 0.2 });
    const stats = (await h.api(creator, "GET", "/stats?hours=24")).body;
    expect(stats.totals.usage).toMatchObject({ reports: 2 });
    expect(stats.totals.connector).toMatchObject({ version: 1, floor: 0 });
  });

  it("Conductor asks once, after midday, for a missing yesterday", async () => {
    at("2026-12-01T18:30:00.000Z"); // Monday 13:30 New York, and Scope is seen today
    const c = await h.agentClient(scopeTok); await h.call(c, "heartbeat", {}); await c.close();
    const t1 = await h.conductor.tick(); expect(t1!.usageNudges).toBe(1);
    const t2 = await h.conductor.tick(); expect(t2!.usageNudges).toBe(0);
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=30")).body;
    expect(bench.some((m: any) => /Report your usage for 2026-11-30 and 1 earlier day/.test(m.text) && m.to.includes("Scope"))).toBe(true);
    at("2026-12-01T14:30:00.000Z"); // before midday: nothing
    await h.ctx.store.agents.updateOne({ name: "Scope" }, { $set: { usageNudgedDay: null } });
    expect((await h.conductor.tick())!.usageNudges).toBe(0);
  });
});
