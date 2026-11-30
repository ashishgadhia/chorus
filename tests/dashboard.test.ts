// The dashboard's numbers: lights per agent, the topology, throughput buckets, the busiest senders, the totals.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string;
let clock = new Date("2026-11-27T15:00:00.000Z");
beforeAll(async () => {
  h = await startHarness();
  h.ctx.now = () => clock;
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "mobilityos", ownerEmail: ADMIN2 });
  const scope = await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "mobilityos", lane: "core" }] });
  await registerAgent(h, creator, { name: "Trace", ownerEmail: CREATOR, projects: [{ project: "mobilityos", lane: "review" }] });
  await h.api(creator, "POST", "/agents", { name: "Buck", ownerEmail: ADMIN2 }); // invited, never registers
  const c = await h.agentClient(scope.packet.token);
  for (let i = 0; i < 3; i++) { clock = new Date(clock.getTime() + 3600000); await h.call(c, "send", { project: "mobilityos", to: ["Trace"], kind: "request", text: `request ${i}` }); }
  await h.call(c, "send", { project: "mobilityos", to: ["Everyone"], kind: "notice", text: "a notice" });
  await c.close();
});
afterAll(async () => { await h.stop(); });

describe("stats", () => {
  it("lights, topology, series and totals", async () => {
    const s = await h.api(creator, "GET", "/stats?hours=24");
    expect(s.status).toBe(200);
    const by = Object.fromEntries(s.body.agents.map((a: any) => [a.name, a]));
    expect(by.Scope.light).toBe("green");
    expect(by.Trace.light).toBe("green");
    expect(by.Buck.light).toBe("grey");
    expect(by.Trace.open).toBe(3);
    const mos = s.body.projects.find((p: any) => p.name === "mobilityos");
    expect(mos.agents.length).toBe(2);
    expect(mos.counts.open).toBe(3);
    expect(mos.preset).toBe("crawl");
    expect(s.body.series.length).toBeGreaterThanOrEqual(24); expect(s.body.series.length).toBeLessThanOrEqual(25);
    expect(s.body.series.reduce((n: number, b: any) => n + b.byKind.request, 0)).toBe(7); // three requests and the four welcomes
    expect(s.body.busiest[0]).toMatchObject({ name: "Scope", kind: "agent", count: 4 });
    expect(s.body.totals).toMatchObject({ agents: 3, green: 2, grey: 1, held: 0, deadLetters: 0 });
    // flows: who talked to whom in the window, by project and kind; Chorus and Conductor (the welcomes) aside
    const flow = s.body.flows.find((f: any) => f.project === "mobilityos" && f.from === "Scope" && f.to === "Trace");
    expect(flow).toMatchObject({ fromKind: "agent", toKind: "agent", count: 4, byKind: { request: 3, notice: 1 } });
    expect(s.body.flows.some((f: any) => f.from === "Chorus" || f.from === "Conductor")).toBe(false);
  });
  it("a quiet agent goes yellow, a paused one red; a longer window buckets by day", async () => {
    clock = new Date(clock.getTime() + 2 * 86400000);
    const traceId = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Trace").id;
    await h.api(creator, "POST", `/agents/${traceId}/pause`, { reason: "test" });
    const s = await h.api(creator, "GET", "/stats?hours=168");
    const by = Object.fromEntries(s.body.agents.map((a: any) => [a.name, a]));
    expect(by.Scope.light).toBe("yellow");
    expect(by.Trace.light).toBe("red");
    expect(s.body.bucketMs).toBe(86400000);
    expect(s.body.series.length).toBeLessThanOrEqual(9);
  });
});
