// Holds for permissions: a run asks for a tool outside its allowance through the ask tool; the owner (or the creator)
// allows or denies in the thread or on Governance; the run gets the word when it comes in time, else the word to wait;
// the decision is on the record, in the thread and on bench.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let admin2: string; let token: string; let myName: string;
const approvals = async (cookie: string) => (await h.api(cookie, "GET", "/approvals")).body as any[];
const until = async <T,>(fn: () => Promise<T | null | undefined | false>, what: string): Promise<T> => { for (let i = 0; i < 40; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`never saw ${what}`); };

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR); admin2 = await h.session(ADMIN2);
  myName = (await h.api(creator, "GET", "/me")).body.name;
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  token = (await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "tester" }] })).packet.token;
});
afterAll(async () => { await h.stop(); });

describe("holds for permissions", () => {
  it("without an item in flight the ask is denied with the reason", async () => {
    const c = await h.agentClient(token);
    const r = await h.call(c, "ask", { tool_name: "Bash", input: { command: "ls" }, waitSeconds: 0 }) as any;
    expect(r.behavior).toBe("deny"); expect(r.message).toMatch(/no item of yours in flight/);
    await c.close();
  });

  it("an ask on the item in flight is a request to the owner in the thread; unanswered in time the run is told to wait; the owner answers on Governance and the record, the thread and bench say so", async () => {
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Run the tests, please.", priority: "now" });
    const c = await h.agentClient(token);
    await h.call(c, "ack", { id: asked.body.id });
    const r = await h.call(c, "ask", { tool_name: "Bash", input: { command: "npm test" }, tool_use_id: "tu_1", waitSeconds: 1 }) as any;
    expect(r.behavior).toBe("deny"); expect(r.message).toMatch(/Chorus is holding this for .*; it is answered on the console/);
    const thread = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
    const hold = thread.find((m) => m.permission);
    expect(hold).toMatchObject({ kind: "request", from: "Canary", to: [myName], re: asked.body.id, text: `May I run Bash npm test? (for ${asked.body.id})` });
    expect(hold.permission).toMatchObject({ toolName: "Bash", summary: "Bash npm test", pattern: "Bash(npm test)", decision: null, decidedBy: null });
    expect(hold.governance).toBeNull();   // a hold is governance itself, not governed
    expect((await approvals(creator)).map((m) => m.id)).toContain(hold.id);
    expect((await approvals(admin2)).map((m) => m.id)).not.toContain(hold.id);
    expect((await h.api(admin2, "POST", `/messages/${hold.id}/permission`, { decision: "allow" })).status).toBe(403);
    const decided = await h.api(creator, "POST", `/messages/${hold.id}/permission`, { decision: "allow" });
    expect(decided.status).toBe(200);
    expect(decided.body.permission).toMatchObject({ decision: "allow", decidedBy: myName, reason: null });
    expect(decided.body.recipients[0]).toMatchObject({ name: myName, status: "done", resolution: `allowed by ${myName}` });
    expect((await h.api(creator, "POST", `/messages/${hold.id}/permission`, { decision: "deny", reason: "changed my mind" })).status).toBe(409);
    expect((await approvals(creator)).map((m) => m.id)).not.toContain(hold.id);
    const after = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
    expect(after.some((m) => m.from === "Chorus" && m.text === `${hold.id}: allowed by ${myName} (Bash npm test).`)).toBe(true);
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body as any[];
    expect(bench.some((m) => m.from === "Chorus" && m.text === `${myName} allowed Canary to run Bash npm test in sandbox (${hold.id}).`)).toBe(true);
    // the agent sees the word in the thread: the summary, the pattern for its next run, who said it
    const mine = (await h.call(c, "thread", { id: asked.body.id })) as any[];
    expect(mine.find((m) => m.id === hold.id).permission).toMatchObject({ decision: "allow", pattern: "Bash(npm test)", decidedBy: myName });
    await c.close();
  });

  it("an ask answered in time gets the word straight back, a denial with its reason", async () => {
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Change the config.", priority: "now" });
    const c = await h.agentClient(token);
    await h.call(c, "ack", { id: asked.body.id });
    const asking = h.call(c, "ask", { tool_name: "Edit", input: { file_path: "/home/node/work/app/config.json", old_string: "a", new_string: "b" }, waitSeconds: 15 });
    const hold = await until(async () => (await approvals(creator)).find((m) => m.permission && m.re === asked.body.id), "the hold on Governance");
    expect(hold.permission).toMatchObject({ summary: "Edit /home/node/work/app/config.json", pattern: "Edit(/home/node/work/app/config.json)" });
    expect((await h.api(creator, "POST", `/messages/${hold.id}/permission`, { decision: "deny", reason: "not on the shared box" })).status).toBe(200);
    const r = await asking as any;
    expect(r.behavior).toBe("deny"); expect(r.message).toBe(`${myName} denied it: not on the shared box.`);
    await c.close();
  });
});
