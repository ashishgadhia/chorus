// A disabled project: no new messages (agents and people alike), Conductor leaves what is there alone, the inbox
// does not deliver from it, the console marks it, bench hears the switch; enabling restores every one of those.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";
import { systemNotice } from "../src/domain/messages.js";
import { CONDUCTOR_SENDER } from "../src/domain/types.js";

let h: Harness; let creator: string; let ed: string;
let scopeTok: string; let traceTok: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  ed = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  scopeTok = (await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] })).packet.token;
  traceTok = (await registerAgent(h, creator, { name: "Trace", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "review" }] })).packet.token;
});
afterAll(async () => { await h.stop(); });

const inboxIds = async (token: string, project = "sandbox") => { const c = await h.agentClient(token); const r = await h.call(c, "inbox", { project, status: "all" }); await c.close(); return (r as Array<{ id: string }>).map((m) => m.id); };

describe("a disabled project", () => {
  it("takes no new messages from an agent or a person, and says so", async () => {
    const scope = await h.agentClient(scopeTok);
    const before = await h.call(scope, "send", { project: "sandbox", to: ["Trace"], kind: "request", text: "before the switch" });
    expect(before.id).toMatch(/^m-/);
    expect(await inboxIds(traceTok)).toContain(before.id);

    const off = await h.api(creator, "POST", "/projects/sandbox/enabled", { enabled: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ name: "sandbox", disabled: true });

    await expect(h.call(scope, "send", { project: "sandbox", to: ["Trace"], kind: "request", text: "after the switch" })).rejects.toThrow(/project_disabled.*disabled/);
    const fromPerson = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Trace"], kind: "directive", text: "a directive into a disabled project" });
    expect(fromPerson.status).toBe(409);
    expect(fromPerson.body.error).toBe("project_disabled");
    await scope.close();
  });

  it("is marked on every console listing, and bench heard the switch", async () => {
    const projects = (await h.api(creator, "GET", "/projects")).body;
    const sandbox = projects.find((p: any) => p.name === "sandbox");
    expect(sandbox.disabled).toBe(true);
    expect(typeof sandbox.disabledAt).toBe("string");
    expect(sandbox.disabledBy).toBe((await h.api(creator, "GET", "/me")).body.name);
    expect(sandbox).toMatchObject({ governance: { preset: "crawl" }, messages: 5, open: 1, held: 0 }); // the request, two "joined" notices and two welcomes: the definition the drawer shows
    expect(typeof sandbox.createdAt).toBe("string");
    expect(projects.find((p: any) => p.name === "bench").disabled).toBe(false);
    const stats = (await h.api(creator, "GET", "/stats?hours=24")).body;
    expect(stats.projects.find((p: any) => p.name === "sandbox").disabled).toBe(true);
    const gov = (await h.api(creator, "GET", "/governance")).body;
    expect(gov.projects.find((p: any) => p.name === "sandbox").disabled).toBe(true);
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body;
    expect(bench.some((m: any) => m.from === "Chorus" && /sandbox was disabled by /.test(m.text))).toBe(true);
  });

  it("is left alone by Conductor: nothing arriving there is delivered until it is enabled again", async () => {
    // a system notice is the one thing that can still land in a disabled project (the record is complete); it waits
    const waiting = await systemNotice(h.ctx, CONDUCTOR_SENDER, "sandbox", ["Trace"], "landed while disabled", { priority: "now" });
    expect(waiting).not.toBeNull();
    await h.conductor.tick();
    expect(await inboxIds(traceTok)).not.toContain(waiting!._id);
    const doc = await h.ctx.store.messages.findOne({ _id: waiting!._id });
    expect(doc!.recipients[0]!.deliveredAt).toBeNull();

    const on = await h.api(creator, "POST", "/projects/sandbox/enabled", { enabled: true });
    expect(on.body.disabled).toBe(false);
    await h.conductor.tick();
    expect(await inboxIds(traceTok)).toContain(waiting!._id);
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body;
    expect(bench.some((m: any) => /sandbox was enabled by /.test(m.text))).toBe(true);

    const scope = await h.agentClient(scopeTok);
    const again = await h.call(scope, "send", { project: "sandbox", to: ["Trace"], kind: "request", text: "flowing again" });
    expect(await inboxIds(traceTok)).toContain(again.id);
    await scope.close();
  });

  it("bench stays on; only the creator throws the switch", async () => {
    expect((await h.api(creator, "POST", "/projects/bench/enabled", { enabled: false })).status).toBe(400);
    expect((await h.api(ed, "POST", "/projects/sandbox/enabled", { enabled: false })).status).toBe(403);
    expect((await h.api(creator, "POST", "/projects/nowhere/enabled", { enabled: false })).status).toBe(404);
    expect((await h.api(creator, "GET", "/projects")).body.find((p: any) => p.name === "sandbox").disabled).toBe(false);
  });
});
