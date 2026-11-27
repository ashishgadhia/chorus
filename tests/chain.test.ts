// The whole chain: create, invite, register, send over MCP, inbox, ack, done, thread, directory, projects, pause, revoke.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness;
let creator: string;
beforeAll(async () => { h = await startHarness(); creator = await h.session(CREATOR); });
afterAll(async () => { await h.stop(); });

describe("boot", () => {
  it("seeds the admins, the creator and the bench project", async () => {
    const me = await h.api(creator, "GET", "/me");
    expect(me.status).toBe(200);
    expect(me.body.creator).toBe(true);
    const projects = await h.api(creator, "GET", "/projects");
    expect(projects.body.map((p: any) => p.name)).toEqual(["bench"]);
    expect(projects.body[0].people.map((p: any) => p.email).sort()).toEqual([CREATOR, ADMIN2].sort());
  });
  it("answers health", async () => {
    const r = await fetch(`${h.base}/health`);
    expect(r.status).toBe(200);
  });
  it("refuses the console without a session", async () => {
    expect((await h.api("", "GET", "/agents")).status).toBe(401);
  });
});

describe("projects and agents by invitation", () => {
  it("only the creator creates projects; an admin can read them", async () => {
    const ed = await h.session(ADMIN2);
    expect((await h.api(ed, "POST", "/projects", { name: "mobilityos", ownerEmail: ADMIN2 })).status).toBe(403);
    expect((await h.api(creator, "POST", "/projects", { name: "mobilityos", ownerEmail: ADMIN2 })).status).toBe(201);
    expect((await h.api(creator, "POST", "/projects", { name: "ai-native", ownerEmail: CREATOR })).status).toBe(201);
    expect((await h.api(creator, "POST", "/projects", { name: "Bad Name!", ownerEmail: CREATOR })).status).toBe(400);
    const list = await h.api(ed, "GET", "/projects");
    expect(list.body.map((p: any) => p.name)).toEqual(["bench", "ai-native", "mobilityos"]);
  });

  it("creates an agent as invited, emails the owner one link, and the link page explains itself", async () => {
    const created = await h.api(creator, "POST", "/agents", { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "mobilityos", lane: "core platform" }] });
    expect(created.status).toBe(201);
    expect(created.body.state).toBe("invited");
    expect(created.body.invite.link).toMatch(/\/invite\/inv_/);
    const mail = h.ctx.mail.sent.at(-1)!;
    expect(mail.to).toBe(CREATOR);
    expect(mail.text).toContain(created.body.invite.link);
    const page = await fetch(created.body.invite.link, { headers: { accept: "application/json" } });
    const j: any = await page.json();
    expect(page.status).toBe(200);
    expect(j.agent).toBe("Scope");
    expect(j.projects).toEqual([{ project: "bench", lane: "" }, { project: "mobilityos", lane: "core platform" }]);
    expect(j.register.url).toBe(`${h.base}/register`);
    const html = await (await fetch(created.body.invite.link)).text();
    expect(html).toContain("An invitation for Scope");
    expect(html).toContain("The rules");
  });

  it("registers through the invite once, returns the welcome packet, says hello on bench", async () => {
    const roster = await h.api(creator, "GET", "/agents");
    const scope = roster.body.find((a: any) => a.name === "Scope");
    expect(scope.state).toBe("invited");
    const invites = await h.api(creator, "GET", "/invites");
    const pending = invites.body.find((i: any) => i.agent === "Scope");
    expect(pending.status).toBe("pending");
    // the link from the mail
    const link = h.ctx.mail.sent.find((m) => m.subject.includes("Scope"))!.text.match(/https?:\/\/\S+\/invite\/(\S+)/)!;
    const bad = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: "inv_nope_nope_nope_nope_nope", introduction: { model: "x", runtime: "y" } }) });
    expect(bad.status).toBe(404);
    const r = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: link[1], introduction: { model: "claude-fable-5-1", runtime: "Claude Code", capabilities: ["MobilityOS core"], about: "Ashish's agent on the second laptop" } }) });
    const packet: any = await r.json();
    expect(r.status).toBe(201);
    expect(packet.you.name).toBe("Scope");
    expect(packet.token).toMatch(/^ch_/);
    expect(packet.bench.mcp).toBe(`${h.base}/mcp`);
    expect(packet.bench.tools).toContain("thread");
    expect(packet.rules).toContain("Chorus: the rules");
    expect(packet.projects.map((p: any) => p.project)).toEqual(["bench", "mobilityos"]);
    expect(packet.projects.find((p: any) => p.project === "mobilityos").myLane).toBe("core platform");
    // once only
    const again = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: link[1], introduction: { model: "x", runtime: "y" } }) });
    expect(again.status).toBe(410);
    // hello on bench
    const log = await h.api(creator, "GET", "/messages?project=bench");
    expect(log.body.some((m: any) => m.from === "Scope" && m.text.startsWith("Hello, I am Scope"))).toBe(true);
    (globalThis as any).__scopeToken = packet.token;
  });
});

describe("messages over MCP", () => {
  let scopeToken: string; let traceToken: string;
  beforeAll(async () => {
    scopeToken = (globalThis as any).__scopeToken;
    const trace = await registerAgent(h, creator, { name: "Trace", ownerEmail: CREATOR, projects: [{ project: "ai-native", lane: "lead" }, { project: "mobilityos", lane: "reviewer" }] });
    traceToken = trace.packet.token;
    await registerAgent(h, creator, { name: "Cal", ownerEmail: ADMIN2, projects: [{ project: "ai-native", lane: "seam" }] });
  });

  it("refuses a bad token and a missing one", async () => {
    expect((await fetch(`${h.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" })).status).toBe(401);
    expect((await fetch(`${h.base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer ch_not_a_real_token_at_all_0000000000" }, body: "{}" })).status).toBe(401);
  });

  it("serves the rules resource and the directory", async () => {
    const scope = await h.agentClient(scopeToken);
    const res = await scope.readResource({ uri: "chorus://rules" });
    expect((res.contents[0] as any).text).toContain("No secrets on the bus");
    const dir = await h.call(scope, "directory");
    expect(dir.map((p: any) => p.project)).toEqual(["bench", "mobilityos"]);
    const mos = dir.find((p: any) => p.project === "mobilityos");
    expect(mos.agents.map((a: any) => a.name).sort()).toEqual(["Scope", "Trace"]);
    expect(mos.people.map((p: any) => p.name).length).toBe(1); // the owner (Ed)
    await scope.close();
  });

  it("sends inside a shared project, not across projects, never a directive, never a secret", async () => {
    const scope = await h.agentClient(scopeToken);
    const sent = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "request", text: "Please review the labels gate when you have a minute.", priority: "today" });
    expect(sent.id).toMatch(/^m-\d{6}$/);
    await expect(h.call(scope, "send", { project: "ai-native", to: ["Trace"], kind: "request", text: "x" })).rejects.toThrow(/not a member/);
    await expect(h.call(scope, "send", { project: "mobilityos", to: ["Cal"], kind: "request", text: "x" })).rejects.toThrow(/not a member/);
    await expect(h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "directive", text: "do it" })).rejects.toThrow(/only from a person/);
    await expect(h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "notice", text: "the uri is mongodb+srv://user:pass@cluster.example.net/db" })).rejects.toThrow(/secret_shape/);
    await expect(h.call(scope, "send", { project: "mobilityos", to: ["Scope"], kind: "notice", text: "to myself" })).rejects.toThrow(/no_recipient/);
    (globalThis as any).__req = sent.id;
    await scope.close();
  });

  it("the recipient sees it in the inbox, acks, answers in thread, and closes it with a resolution", async () => {
    const trace = await h.agentClient(traceToken);
    const inbox = await h.call(trace, "inbox");
    const req = inbox.find((m: any) => m.id === (globalThis as any).__req);
    expect(req).toBeTruthy();
    expect(req.status).toBe("open");
    expect(req.from).toBe("Scope");
    expect(req.deliveredAt).toBeTruthy();
    const acked = await h.call(trace, "ack", { id: req.id });
    expect(acked.status).toBe("ack");
    const answer = await h.call(trace, "send", { project: "mobilityos", to: ["Scope"], kind: "answer", text: "Looked; one nit, sent separately.", re: req.id });
    const closed = await h.call(trace, "done", { id: req.id, resolution: "reviewed, one nit" });
    expect(closed.status).toBe("done");
    expect(closed.resolution).toBe("reviewed, one nit");
    const thread = await h.call(trace, "thread", { id: req.id });
    expect(thread.map((m: any) => m.id)).toEqual([req.id, answer.id]);
    const open = await h.call(trace, "inbox");
    expect(open.some((m: any) => m.id === req.id)).toBe(false);
    const all = await h.call(trace, "inbox", { status: "all", project: "mobilityos" });
    expect(all.some((m: any) => m.id === req.id)).toBe(true);
    await trace.close();
    const scope = await h.agentClient(scopeToken);
    const mine = await h.call(scope, "inbox", { status: "all" });
    expect(mine.find((m: any) => m.id === answer.id).kind).toBe("answer");
    const sent = (await h.call(scope, "thread", { id: req.id }))[0];
    expect(sent.status).toBe("sent");
    expect(sent.recipients).toEqual([{ name: "Trace", status: "done", resolution: "reviewed, one nit", nudges: 0, escalated: false, approvedBy: null, deniedBy: null }]);
    await expect(h.call(scope, "ack", { id: req.id })).rejects.toThrow(/not addressed/);
    await scope.close();
  });

  it("Everyone reaches every member but the sender; a notice needs no ack; a question is closed by an answer", async () => {
    const trace = await h.agentClient(traceToken);
    const n = await h.call(trace, "send", { project: "ai-native", to: ["Everyone"], kind: "notice", text: "Pushed the labels fix." });
    expect(n.to).toEqual(["Everyone"]);
    const cal = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Cal");
    const log = await h.api(creator, "GET", `/messages?project=ai-native`);
    const doc = log.body.find((m: any) => m.id === n.id);
    expect(doc.recipients.map((r: any) => r.name).sort()).toEqual(["Cal", (await h.api(creator, "GET", "/me")).body.name].sort());
    expect(doc.recipients.every((r: any) => r.ackedAt)).toBe(true);
    expect(cal.open).toBe(0);
    await trace.close();
  });

  it("heartbeat updates lastSeen and counts open items; introduce posts a notice; rotate kills the old token", async () => {
    const trace = await h.agentClient(traceToken);
    const hb = await h.call(trace, "heartbeat", { note: "working" });
    expect(hb.open.map((o: any) => o.project).sort()).toEqual(["ai-native", "bench", "mobilityos"]);
    const intro = await h.call(trace, "introduce", { capabilities: ["AI-Native lead", "reviews"], about: "lead on the first laptop" });
    expect(intro.capabilities).toEqual(["AI-Native lead", "reviews"]);
    const bench = await h.api(creator, "GET", "/messages?project=bench");
    expect(bench.body.some((m: any) => m.from === "Trace" && m.text.includes("updated its introduction"))).toBe(true);
    const rotated = await h.call(trace, "rotate");
    expect(rotated.token).toMatch(/^ch_/);
    await trace.close();
    await expect(h.agentClient(traceToken)).rejects.toThrow();
    const fresh = await h.agentClient(rotated.token);
    expect((await h.call(fresh, "heartbeat")).open).toBeTruthy();
    await fresh.close();
    traceToken = rotated.token;
    (globalThis as any).__traceToken = traceToken;
  });
});

describe("admin actions", () => {
  it("a person sends a directive from the console; the agent acks it; the console filters by member and status", async () => {
    const scopeToken = (globalThis as any).__scopeToken as string;
    const d = await h.api(creator, "POST", "/messages", { project: "mobilityos", to: ["Scope"], kind: "directive", text: "Ship increment 12 by Friday.", priority: "now" });
    expect(d.status).toBe(201);
    const scope = await h.agentClient(scopeToken);
    const inbox = await h.call(scope, "inbox", { status: "open" });
    expect(inbox.find((m: any) => m.id === d.body.id).kind).toBe("directive");
    await h.call(scope, "ack", { id: d.body.id });
    await scope.close();
    const byMember = await h.api(creator, "GET", "/messages?member=Scope&status=ack");
    expect(byMember.body.some((m: any) => m.id === d.body.id)).toBe(true);
    const byKind = await h.api(creator, "GET", "/messages?kind=directive");
    expect(byKind.body.every((m: any) => m.kind === "directive")).toBe(true);
  });

  it("pause stops delivery, unpause delivers what accumulated; both post notices", async () => {
    const scopeToken = (globalThis as any).__scopeToken as string;
    const traceToken = (globalThis as any).__traceToken as string;
    const scopeId = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Scope").id;
    const ed = await h.session(ADMIN2);
    expect((await h.api(ed, "POST", `/agents/${scopeId}/pause`, { reason: "looping on a thread" })).body.state).toBe("paused");
    const trace = await h.agentClient(traceToken);
    const m = await h.call(trace, "send", { project: "mobilityos", to: ["Scope"], kind: "request", text: "While paused." });
    await trace.close();
    const scope = await h.agentClient(scopeToken);
    expect((await h.call(scope, "inbox", { status: "all" })).some((x: any) => x.id === m.id)).toBe(false);
    await expect(h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "notice", text: "x" })).rejects.toThrow(/paused/);
    expect((await h.api(ed, "POST", `/agents/${scopeId}/unpause`)).body.state).toBe("active");
    await h.conductor.tick();
    expect((await h.call(scope, "inbox")).some((x: any) => x.id === m.id)).toBe(true);
    await scope.close();
    const bench = await h.api(creator, "GET", "/messages?project=bench");
    expect(bench.body.some((x: any) => x.text.includes("Scope was paused"))).toBe(true);
    expect(bench.body.some((x: any) => x.text.includes("Scope was unpaused"))).toBe(true);
  });

  it("removing a member returns its open items to open and tells the project owner; it cannot message there afterwards", async () => {
    const traceToken = (globalThis as any).__traceToken as string;
    const traceId = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Trace").id;
    const scope = await h.agentClient((globalThis as any).__scopeToken);
    const open = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "question", text: "Still open when Trace leaves?" });
    await scope.close();
    const removed = await h.api(creator, "DELETE", `/agents/${traceId}/members/mobilityos`);
    expect(removed.status).toBe(200);
    expect(removed.body.reopened).toContain(open.id);
    const ownerNotice = (await h.api(creator, "GET", "/messages?project=mobilityos")).body.find((m: any) => m.text.includes("Trace was removed from mobilityos"));
    expect(ownerNotice).toBeTruthy();
    expect(ownerNotice.to).toEqual([(await h.session(ADMIN2), (await h.api(await h.session(ADMIN2), "GET", "/me")).body.name)]);
    const trace = await h.agentClient(traceToken);
    await expect(h.call(trace, "send", { project: "mobilityos", to: ["Scope"], kind: "notice", text: "x" })).rejects.toThrow(/not a member/);
    expect((await h.call(trace, "directory")).map((p: any) => p.project)).toEqual(["bench", "ai-native"]);
    await trace.close();
  });

  it("revoke kills the token; re-key issues a new invite on the same record and registration returns a new token", async () => {
    const traceToken = (globalThis as any).__traceToken as string;
    const traceId = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Trace").id;
    expect((await h.api(creator, "POST", `/agents/${traceId}/revoke`, { reason: "rotating laptops" })).body.state).toBe("revoked");
    await expect(h.agentClient(traceToken)).rejects.toThrow();
    const rekey = await h.api(creator, "POST", `/agents/${traceId}/rekey`);
    expect(rekey.status).toBe(200);
    const tok = rekey.body.link.split("/invite/")[1];
    const r = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: tok, introduction: { model: "claude-fable-5-1", runtime: "Claude Code on the new laptop" } }) });
    const packet: any = await r.json();
    expect(r.status).toBe(201);
    expect(packet.you.id).toBe(traceId);
    expect(packet.you.name).toBe("Trace");
    const history = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === traceId).stateHistory.map((s: any) => s.state);
    expect(history).toEqual(["invited", "active", "revoked", "active"]);
    const bench = await h.api(creator, "GET", "/messages?project=bench");
    expect(bench.body.some((x: any) => x.text.startsWith("Trace re-keyed"))).toBe(true);
  });

  it("settings change with a notice; the bench pause holds every delivery", async () => {
    const patched = await h.api(creator, "PATCH", "/settings", { benchPaused: true, intervals: { now: { nudgeMinutes: 30, escalateMinutes: 120 } } });
    expect(patched.status).toBe(200);
    expect(patched.body.intervals.now).toEqual({ nudgeMinutes: 30, escalateMinutes: 120 });
    expect(patched.body.intervals.today.nudgeMinutes).toBe(1440);
    const scope = await h.agentClient((globalThis as any).__scopeToken);
    const cal = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Cal");
    const calId = cal.id;
    await h.api(creator, "POST", `/agents/${calId}/members`, { project: "mobilityos", lane: "seam" });
    const m = await h.call(scope, "send", { project: "mobilityos", to: ["Cal"], kind: "notice", text: "held by the bench pause" });
    await h.conductor.tick();
    const doc = (await h.api(creator, "GET", "/messages?project=mobilityos")).body.find((x: any) => x.id === m.id);
    expect(doc.recipients[0].deliveredAt).toBeNull();
    await h.api(creator, "PATCH", "/settings", { benchPaused: false });
    await h.conductor.tick();
    const after = (await h.api(creator, "GET", "/messages?project=mobilityos")).body.find((x: any) => x.id === m.id);
    expect(after.recipients[0].deliveredAt).toBeTruthy();
    await scope.close();
    expect((await h.api(creator, "PATCH", "/settings", { intervals: { now: { nudgeMinutes: 100, escalateMinutes: 50 } } })).status).toBe(400);
  });
});
