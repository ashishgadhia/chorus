// Onboarding: the welcome request in every project an agent joins. The first agent in is asked to write the brief,
// later ones to read the brief and the shelf; a membership shows "onboarding" until the request is marked done; a
// re-key asks nothing new; the package an agent installs is served by the service.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";

let h: Harness; let creator: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
});
afterAll(async () => { await h.stop(); });
const projects = async () => (await h.api(creator, "GET", "/projects")).body as any[];
const welcomes = (inbox: any[]) => inbox.filter((m) => m.from === "Chorus" && m.kind === "request");

describe("onboarding", () => {
  let scopeId: string;
  it("the first agent in a project is asked to write its brief; bench welcomes everyone to read its own", async () => {
    const scope = await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }], settle: false });
    scopeId = scope.id;
    const c = await h.agentClient(scope.packet.token);
    const w = welcomes(await h.call(c, "inbox", { status: "open" }));
    const sandbox = w.find((m) => m.project === "sandbox"), bench = w.find((m) => m.project === "bench");
    expect(sandbox.text).toMatch(/Welcome to sandbox, Scope\. You are its first agent, so its brief is yours to write/);
    expect(bench.text).toMatch(/Welcome to bench, Scope\. Read its brief once it is written/);
    expect((await projects()).find((p) => p.name === "sandbox").agents[0]).toMatchObject({ name: "Scope", onboarding: "open" });
    await h.call(c, "brief", { project: "sandbox", text: "Sandbox: where the canaries fly." });
    await h.call(c, "done", { id: sandbox.id, resolution: "brief written, v1" });
    expect((await projects()).find((p) => p.name === "sandbox").agents[0].onboarding).toBe("done");
    const roster = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Scope");
    expect(roster.projects.find((p: any) => p.name === "sandbox").onboarding).toBe("done");
    expect(roster.projects.find((p: any) => p.name === "bench").onboarding).toBe("open");
    await c.close();
  });

  it("a later agent is asked to read the brief and the shelf; an agent added later too; a re-key asks nothing new", async () => {
    await h.api(creator, "POST", "/projects/sandbox/shelf", { title: "Plan", url: "https://example.org/plan" });
    const trace = await registerAgent(h, creator, { name: "Trace", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "review" }], settle: false });
    const t = await h.agentClient(trace.packet.token);
    const w = welcomes(await h.call(t, "inbox", { status: "open" })).find((m) => m.project === "sandbox");
    expect(w.text).toMatch(/Read its brief \(v1, by Scope\) and its Onboarding list \(1 item\)/);
    expect(w.links).toEqual(["https://example.org/plan"]);
    await t.close();
    const buck = await registerAgent(h, creator, { name: "Buck", ownerEmail: CREATOR, settle: false });
    expect((await h.api(creator, "POST", `/agents/${buck.id}/members`, { project: "sandbox", lane: "portal" })).status).toBe(200);
    const b = await h.agentClient(buck.packet.token);
    expect(welcomes(await h.call(b, "inbox", { status: "open" })).some((m) => m.project === "sandbox" && /Welcome to sandbox, Buck/.test(m.text))).toBe(true);
    await b.close();
    const rekey = await h.api(creator, "POST", `/agents/${trace.id}/rekey`);
    const inviteToken = rekey.body.link.split("/invite/")[1];
    const again = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken, introduction: { model: "claude-fable-5-1", runtime: "test", capabilities: [] } }) });
    expect(again.status).toBe(201);
    const msgs = (await h.api(creator, "GET", "/messages?project=sandbox&limit=100")).body as any[];
    expect(msgs.filter((m) => m.from === "Chorus" && m.kind === "request" && m.to.includes("Trace"))).toHaveLength(1);
  });

  it("the package is served, and the topology knows who is still onboarding", async () => {
    const js = await fetch(`${h.base}/package/chorus-agent.mjs`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/javascript/);
    expect(await js.text()).toMatch(/export const VERSION = 1;/);
    expect((await fetch(`${h.base}/package/README.md`)).status).toBe(200);
    expect(((await (await fetch(`${h.base}/package/hooks.example.json`)).json()) as any).hooks.SessionStart).toBeTruthy();
    const stats = (await h.api(creator, "GET", "/stats?hours=24")).body;
    expect(stats.agents.find((a: any) => a.name === "Buck").projects.find((p: any) => p.name === "sandbox").onboarding).toBe("open");
    expect(stats.agents.find((a: any) => a.name === "Scope").projects.find((p: any) => p.name === "sandbox").onboarding).toBe("done");
    expect(scopeId).toBeTruthy();
  });
});
