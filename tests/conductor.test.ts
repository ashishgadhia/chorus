// Conductor: delivery on arrival, nudges, escalation to the owner, dead letters and their three actions, the digest,
// the push to a wake address, and expiring invites. The clock is driven by hand.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { createHmac } from "node:crypto";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness;
let creator: string;
let clock = new Date("2026-11-25T15:00:00.000Z"); // 10:00 New York
const advance = (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60000); };
let scopeTok: string; let traceTok: string; let traceId: string;

beforeAll(async () => {
  h = await startHarness();
  h.ctx.now = () => clock;
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "mobilityos", ownerEmail: ADMIN2 });
  const scope = await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "mobilityos", lane: "core" }] });
  const trace = await registerAgent(h, creator, { name: "Trace", ownerEmail: ADMIN2, projects: [{ project: "mobilityos", lane: "review" }] });
  scopeTok = scope.packet.token; traceTok = trace.packet.token; traceId = trace.id;
});
afterAll(async () => { await h.stop(); });

describe("nudge and escalate", () => {
  let reqId: string;
  it("delivers on arrival through the change stream", async () => {
    const scope = await h.agentClient(scopeTok);
    const m = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "request", text: "Please look at the queue.", priority: "today" });
    reqId = m.id;
    await scope.close();
    await new Promise((r) => setTimeout(r, 400));
    const doc = (await h.api(creator, "GET", "/messages?project=mobilityos")).body.find((x: any) => x.id === reqId);
    expect(doc.recipients[0].deliveredAt).toBeTruthy();
  });

  it("nudges after the nudge interval, once, then escalates after the escalation interval", async () => {
    advance(60 * 23);
    let t = await h.conductor.tick();
    expect(t!.nudged).toBe(0);
    advance(61 + 60);
    t = await h.conductor.tick();
    expect(t!.nudged).toBe(1);
    const trace = await h.agentClient(traceTok);
    const inbox = await h.call(trace, "inbox", { status: "all" });
    const nudge = inbox.find((m: any) => m.from === "Conductor" && m.re === reqId);
    expect(nudge).toBeTruthy();
    expect(nudge.text).toMatch(/^Nudge: m-/);
    await trace.close();
    t = await h.conductor.tick();
    expect(t!.nudged).toBe(0); // not again until the interval passes again
    advance(60 * 24);
    t = await h.conductor.tick();
    expect(t!.escalated).toBe(1);
    const mail = h.ctx.mail.sent.filter((m) => m.subject.includes("has not acknowledged"));
    expect(mail.length).toBe(1);
    expect(mail[0].to).toBe(ADMIN2); // Trace's owner
    const ownerNotice = (await h.api(creator, "GET", "/messages?project=mobilityos")).body.find((m: any) => m.from === "Conductor" && m.text.startsWith("Escalation:"));
    expect(ownerNotice).toBeTruthy();
    const dead = await h.api(creator, "GET", "/dead-letters");
    expect(dead.body.map((d: any) => d.id)).toEqual([reqId]);
    expect(dead.body[0].waiting[0].name).toBe("Trace");
  });

  it("an ack clears the dead letter", async () => {
    const trace = await h.agentClient(traceTok);
    await h.call(trace, "ack", { id: reqId });
    await trace.close();
    expect((await h.api(creator, "GET", "/dead-letters")).body).toEqual([]);
  });

  it("dead-letter actions: re-deliver, reassign, close", async () => {
    const scope = await h.agentClient(scopeTok);
    const a = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "question", text: "A?", priority: "now" });
    const b = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "question", text: "B?", priority: "now" });
    const c = await h.call(scope, "send", { project: "mobilityos", to: ["Trace"], kind: "question", text: "C?", priority: "now" });
    await scope.close();
    await h.conductor.tick();
    advance(60 * 5);
    const t = await h.conductor.tick();
    expect(t!.escalated).toBe(3);
    expect((await h.api(creator, "GET", "/dead-letters")).body.map((d: any) => d.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect((await h.api(creator, "POST", `/dead-letters/${a.id}/redeliver`)).status).toBe(200);
    const re = await h.api(creator, "POST", `/dead-letters/${b.id}/reassign`, { to: "Scope" });
    expect(re.status).toBe(200);
    expect(re.body.re).toBe(b.id);
    expect((await h.api(creator, "POST", `/dead-letters/${c.id}/close`, { resolution: "answered in person" })).status).toBe(200);
    const left = (await h.api(creator, "GET", "/dead-letters")).body.map((d: any) => d.id);
    expect(left).toEqual([]); // a was re-delivered (escalation cleared), b reassigned, c closed
    const trace = await h.agentClient(traceTok);
    const inbox = await h.call(trace, "inbox");
    expect(inbox.some((m: any) => m.id === a.id)).toBe(true);
    expect(inbox.some((m: any) => m.id === b.id)).toBe(false);
    await trace.close();
    const scope2 = await h.agentClient(scopeTok);
    expect((await h.call(scope2, "inbox")).some((m: any) => m.id === re.body.id)).toBe(true);
    await scope2.close();
  });
});

describe("email to people", () => {
  it("a 'now' message to a person is emailed at once; 'today' waits for the digest; 'whenever' is never emailed", async () => {
    const scope = await h.agentClient(scopeTok);
    const ed = (await h.api(await h.session(ADMIN2), "GET", "/me")).body.name;
    const before = h.ctx.mail.sent.length;
    await h.call(scope, "send", { project: "mobilityos", to: [ed], kind: "request", text: "Need a decision on the demo tenant.", priority: "now" });
    await h.call(scope, "send", { project: "mobilityos", to: [ed], kind: "notice", text: "FYI for the digest.", priority: "today" });
    await h.call(scope, "send", { project: "mobilityos", to: [ed], kind: "notice", text: "No rush.", priority: "whenever" });
    await scope.close();
    await h.conductor.tick();
    const since = h.ctx.mail.sent.slice(before);
    expect(since.filter((m) => m.to === ADMIN2 && m.subject.includes("request from Scope")).length).toBe(1);
    expect(since.some((m) => m.subject.includes("digest"))).toBe(false);
    // the digest goes out once a day at the digest hour (8, New York); today's already ran empty, so move to tomorrow
    advance(60 * 24);
    const t = await h.conductor.tick();
    expect(t!.digests).toBe(1);
    const digest = h.ctx.mail.sent.find((m) => m.subject.includes("digest") && m.to === ADMIN2)!;
    expect(digest.text).toContain("FYI for the digest.");
    expect(digest.text).not.toContain("No rush.");
    expect(digest.text).not.toContain("Need a decision");
    expect((await h.conductor.tick())!.digests).toBe(0); // once a day
  });
});

describe("push and expiry", () => {
  it("pushes a signed POST to an agent with a wake address", async () => {
    const got: Array<{ body: string; sig: string }> = [];
    const srv = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { got.push({ body: b, sig: String(req.headers["x-chorus-signature"]) }); res.end("ok"); }); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const address = `http://127.0.0.1:${(srv.address() as any).port}/wake`;
    const buck = await registerAgent(h, creator, { name: "Buck", ownerEmail: ADMIN2, projects: [{ project: "mobilityos", lane: "portal" }] }, { wake: { kind: "push", address } });
    expect(buck.packet.pushSecret).toMatch(/^ps_/);
    for (let i = 0; i < 30 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 100)); // the two welcomes (bench, mobilityos) were pushed at registration
    got.length = 0;
    const scope = await h.agentClient(scopeTok);
    const m = await h.call(scope, "send", { project: "mobilityos", to: ["Buck"], kind: "notice", text: "wake up" });
    await scope.close();
    for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 100)); // the push rides the change stream
    expect(got.length).toBe(1);
    expect(JSON.parse(got[0].body).id).toBe(m.id);
    expect(got[0].sig).toBe(createHmac("sha256", buck.packet.pushSecret).update(got[0].body).digest("hex"));
    srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r()));
  });

  it("expires an unused invite and the record with it; resend brings it back", async () => {
    const created = await h.api(creator, "POST", "/agents", { name: "Lumen", ownerEmail: CREATOR, inviteDays: 1 });
    expect(created.status).toBe(201);
    advance(60 * 25);
    const t = await h.conductor.tick();
    expect(t!.expired).toBe(1);
    const lumen = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Lumen");
    expect(lumen.state).toBe("expired");
    const r = await fetch(created.body.invite.link, { headers: { accept: "application/json" } });
    expect(r.status).toBe(410);
    const resent = await h.api(creator, "POST", `/agents/${lumen.id}/resend-invite`);
    expect(resent.status).toBe(200);
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Lumen").state).toBe("invited");
    expect((await fetch(resent.body.link, { headers: { accept: "application/json" } })).status).toBe(200);
  });

  it("marks an agent quiet when its heartbeat is older than the setting", async () => {
    advance(60 * 24 * 2);
    const roster = await h.api(creator, "GET", "/agents");
    expect(roster.body.find((a: any) => a.name === "Scope").quiet).toBe(true);
    const scope = await h.agentClient(scopeTok);
    await h.call(scope, "heartbeat");
    await scope.close();
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Scope").quiet).toBe(false);
    expect(traceId).toBeTruthy();
  });
});
