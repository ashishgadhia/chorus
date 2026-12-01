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
/** A stand-in for the container's daemon: answers open with a banner and echoes keystrokes back in upper case. */
function fakeDaemon(tok: string) {
  const ws = new WebSocket(`${wsBase()}/terminal/agent`, { headers: { authorization: `Bearer ${tok}` } });
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === "open") ws.send(JSON.stringify({ t: "out", s: m.s, d: `banner ${m.cols}x${m.rows}\r\n` }));
    else if (m.t === "data") ws.send(JSON.stringify({ t: "out", s: m.s, d: String(m.d).toUpperCase() }));
    else if (m.t === "close") ws.send(JSON.stringify({ t: "exit", s: m.s, code: 0 }));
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
});
