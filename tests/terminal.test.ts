// The terminal relay: a container's daemon connects outward as the agent; the agent's owner (or the creator) opens
// the Terminal on the console and bytes flow both ways through Chorus; anyone else is refused; opening and closing
// are notices on bench; a daemon that is not there is reported, and the session opens by itself when it arrives.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import WebSocket from "ws";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let admin2: string; let agentId: string; let token: string;
const wsBase = () => h.base.replace(/^http/, "ws");
const next = (ws: WebSocket, pred: (m: any) => boolean, ms = 5000) => new Promise<any>((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("timed out waiting for a frame")), ms);
  const on = (raw: WebSocket.RawData) => { const m = JSON.parse(raw.toString()); if (pred(m)) { clearTimeout(t); ws.off("message", on); resolve(m); } };
  ws.on("message", on);
});
const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("unexpected-response", (_r, res) => reject(new Error(`http ${res.statusCode}`))); ws.once("error", reject); });
const refused = (ws: WebSocket) => new Promise<number>((resolve) => { ws.once("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0)); ws.once("error", () => resolve(0)); ws.once("open", () => resolve(200)); });
/** A stand-in for the container's daemon: answers open with a banner and echoes keystrokes back in upper case; and plays
 *  Claude Code's part in the sign-in: names a page, accepts one code and refuses any other, signs out. */
function fakeDaemon(tok: string) {
  const ws = new WebSocket(`${wsBase()}/terminal/agent`, { headers: { authorization: `Bearer ${tok}` } });
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === "open") ws.send(JSON.stringify({ t: "out", s: m.s, d: `banner ${m.cols}x${m.rows}\r\n` }));
    else if (m.t === "data") ws.send(JSON.stringify({ t: "out", s: m.s, d: String(m.d).toUpperCase() }));
    else if (m.t === "close") ws.send(JSON.stringify({ t: "exit", s: m.s, code: 0 }));
    else if (m.t === "signin") {
      const answer = (x: object) => ws.send(JSON.stringify({ t: "signin", id: m.id, ...x }));
      if (m.op === "start") answer({ state: "url", url: "https://claude.ai/oauth/authorize?stand-in" });
      else if (m.op === "code") answer(m.code === "good#state" ? { state: "done", auth: { ok: true, method: "claude.ai", expiresAt: "2026-12-06T18:00:00.000Z" } } : { state: "error", text: `the code was not accepted (${m.code})` });
      else if (m.op === "logout") answer({ state: "done", auth: { ok: false, method: "none", expiresAt: null } });
      else if (m.op === "cancel") answer({ state: "cancelled" });
    }
  });
  return ws;
}
const bench = async () => (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body as Array<{ text: string; from: string }>;

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR); admin2 = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  const reg = await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "tester" }] });
  agentId = reg.id; token = reg.packet.token;
});
afterAll(async () => { await h.stop(); });

describe("the terminal relay", () => {
  it("refuses a daemon without a valid token and a viewer without a session", async () => {
    expect(await refused(new WebSocket(`${wsBase()}/terminal/agent`, { headers: { authorization: "Bearer ch_nope" } }))).toBe(401);
    expect(await refused(new WebSocket(`${wsBase()}/api/console/terminal?agent=${agentId}`))).toBe(401);
    expect(await refused(new WebSocket(`${wsBase()}/somewhere-else`))).toBe(404);
  });

  it("lets only the agent's owner or the creator open its terminal", async () => {
    expect(await refused(new WebSocket(`${wsBase()}/api/console/terminal?agent=${agentId}`, { headers: { cookie: admin2 } }))).toBe(403);
    expect(await refused(new WebSocket(`${wsBase()}/api/console/terminal?agent=a_nobody`, { headers: { cookie: creator } }))).toBe(404);
  });

  it("reports a terminal that is not connected, opens it when the daemon arrives, relays both ways, and records open and close on bench", async () => {
    const viewer = new WebSocket(`${wsBase()}/api/console/terminal?agent=${agentId}`, { headers: { cookie: creator } });
    await opened(viewer);
    viewer.send(JSON.stringify({ t: "open", cols: 100, rows: 30 }));
    const off = await next(viewer, (m) => m.t === "status" && m.state === "offline");
    expect(off.text).toMatch(/not connected/);
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId).terminal).toBe(false);

    const daemon = fakeDaemon(token); await opened(daemon);
    const banner = await next(viewer, (m) => m.t === "out");
    expect(banner.d).toBe("banner 100x30\r\n");
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId).terminal).toBe(true);

    viewer.send(JSON.stringify({ t: "data", d: "ls\r" }));
    expect((await next(viewer, (m) => m.t === "out" && m.d !== "banner 100x30\r\n")).d).toBe("LS\r");
    viewer.send(JSON.stringify({ t: "close" }));
    await next(viewer, (m) => m.t === "status" && m.state === "closed");
    await new Promise((r) => setTimeout(r, 150));
    const notes = (await bench()).filter((m) => m.from === "Chorus" && /terminal/.test(m.text)).map((m) => m.text);
    expect(notes.some((t) => /opened Canary's terminal/.test(t))).toBe(true);
    expect(notes.some((t) => /closed Canary's terminal after \d+ min/.test(t))).toBe(true);

    viewer.close(); daemon.close();
    await new Promise((r) => setTimeout(r, 150));
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId).terminal).toBe(false);
  });

  it("signs the container in from the console: the owner starts it, pastes the code (or the page's address), the record and bench say so; and signs it out", async () => {
    expect((await h.api(admin2, "POST", `/agents/${agentId}/signin`)).status).toBe(403);
    expect((await h.api(creator, "POST", `/agents/${agentId}/signin`)).status).toBe(409);   // no daemon connected
    const daemon = fakeDaemon(token); await opened(daemon);
    const started = await h.api(creator, "POST", `/agents/${agentId}/signin`);
    expect(started.status).toBe(200); expect(started.body.url).toBe("https://claude.ai/oauth/authorize?stand-in");
    const bad = await h.api(creator, "POST", `/agents/${agentId}/signin/code`, { code: "nope" });
    expect(bad.status).toBe(502); expect(bad.body.message).toMatch(/not accepted \(nope\)/);
    const good = await h.api(creator, "POST", `/agents/${agentId}/signin/code`, { code: "http://localhost:54545/callback?code=good&state=state" });
    expect(good.status).toBe(200); expect(good.body.auth).toEqual({ ok: true, method: "claude.ai", expiresAt: "2026-12-06T18:00:00.000Z" });
    let row = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId);
    expect(row.auth.ok).toBe(true); expect(row.auth.method).toBe("claude.ai"); expect(row.note.text).toBe("signed in (claude.ai), expires 2026-12-06");
    const out = await h.api(creator, "POST", `/agents/${agentId}/signout`);
    expect(out.status).toBe(200); expect(out.body.auth.ok).toBe(false);
    row = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId);
    expect(row.auth).toMatchObject({ ok: false, method: "none", expiresAt: null }); expect(row.note.text).toBe("waiting for sign-in: open the agent on the console");
    const notes = (await bench()).filter((m) => m.from === "Chorus").map((m) => m.text);
    expect(notes.some((t) => /signed Canary in to claude\.ai until 2026-12-06\./.test(t))).toBe(true);
    expect(notes.some((t) => /signed Canary out of claude\.ai\./.test(t))).toBe(true);
    expect((await h.api(creator, "POST", `/agents/${agentId}/signin/cancel`)).status).toBe(200);
    daemon.close();
    await new Promise((r) => setTimeout(r, 150));
  });
});
