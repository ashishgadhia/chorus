// The activity line: what an agent is doing right now, for the header of its console on every tab: the item its run is on
// (the progress it streams), a hold waiting for a person (a handoff above all), its latest answer; the browser's page for
// the owner or the creator only, and null when there is no browser.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";
let h: Harness; let creator: string; let tok: string; let agentId: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  const reg = await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] });
  tok = reg.packet.token; agentId = reg.packet.you.id;
});
afterAll(async () => { await h.stop(); });
const activity = async () => (await h.api(creator, "GET", `/agents/${agentId}/activity`)).body;

describe("the activity line", () => {
  it("is quiet when nothing is on", async () => {
    expect(await activity()).toMatchObject({ working: null, hold: null, lastAnswer: null, browser: null });
  });

  it("shows the item the run is on, with its step, while the progress is fresh", async () => {
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "directive", text: "Open the dashboard and take a screenshot.", priority: "now" });
    const c = await h.agentClient(tok);
    await h.call(c, "progress", { id: asked.body.id, text: "Opening the dashboard.", step: "navigate https://example.org/dashboard" });
    const a = await activity();
    expect(a.working).toMatchObject({ id: asked.body.id, root: asked.body.id, project: "sandbox", step: "navigate https://example.org/dashboard", text: "Opening the dashboard." });
    expect(a.hold).toBeNull();
    await c.close();
  });

  it("shows a hold waiting for a person, a handoff marked as one; the answer ends it", async () => {
    const c = await h.agentClient(tok);
    const asked = (await h.api(creator, "GET", "/messages?project=sandbox&limit=5")).body.find((m: any) => m.kind === "directive");
    await h.call(c, "ack", { id: asked.id });   // a hold hangs on an item in flight: acknowledged, being worked on
    const handing = h.call(c, "handoff", { reason: "the dashboard wants a sign-in", url: "https://example.org/login", waitSeconds: 3 });
    await new Promise((r) => setTimeout(r, 400));
    const during = await activity();
    expect(during.hold).toMatchObject({ handoff: true, project: "sandbox" });
    expect(during.hold.summary).toMatch(/your browser: the dashboard wants a sign-in/);
    await handing.catch(() => null);   // unanswered in time: the run stops and waits; the hold stays open on the record
    expect((await activity()).hold).toMatchObject({ id: during.hold.id });
    await h.call(c, "send", { project: "sandbox", to: ["Everyone"], kind: "answer", text: "Done: the dashboard, captured.", re: asked.id });
    const after = await activity();
    expect(after.lastAnswer).toMatchObject({ root: asked.id, project: "sandbox" });
    expect(after.browser).toBeNull();   // no daemon, no browser
    await c.close();
  });
});
