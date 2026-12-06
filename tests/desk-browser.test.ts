// The desk and the browser through the relay: a container's daemon offers both in its hello; the agent's owner (or
// the creator) lists, reads, puts, makes and removes on the desk, each file served as what it is where that is safe;
// watches the container's browser as frames, takes the controls, drives it, hands back, stops it; anyone else is
// refused, an older daemon is told it has neither, and every change and every control is a notice on bench.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import WebSocket from "ws";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let admin2: string; let agentId: string; let token: string;
const wsBase = () => h.base.replace(/^http/, "ws");
const T = "2026-12-03T12:00:00.000Z";
const FRAME = Buffer.from("not really a jpeg").toString("base64");
const typeOf = (p: string) => ({ pdf: "application/pdf", md: "text/markdown", png: "image/png", html: "text/html", txt: "text/plain" } as Record<string, string>)[p.split(".").pop() ?? ""] ?? "application/octet-stream";
/** Every message a socket receives, in order; `wait` answers the first unconsumed one that matches, now or when it arrives. */
function tap(ws: WebSocket) {
  const seen: any[] = []; const waiters: Array<{ pred: (m: any) => boolean; resolve: (m: any) => void }> = [];
  ws.on("message", (raw) => { const m = JSON.parse(raw.toString()); if (process.env.DEBUG_WS) console.log("viewer got", JSON.stringify(m).slice(0, 140)); const w = waiters.find((x) => x.pred(m)); if (w) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } else seen.push(m); });   // what no wait asked for yet is kept: a frame may precede the status that announces it
  return { wait: (pred: (m: any) => boolean, ms = 5000) => new Promise<any>((resolve, reject) => {
    const i = seen.findIndex(pred); if (i >= 0) { const m = seen[i]; seen.splice(i, 1); resolve(m); return; }
    const t = setTimeout(() => { waiters.splice(waiters.findIndex((x) => x.resolve === done), 1); reject(new Error(`timed out waiting for a frame; seen: ${seen.map((x) => x.t + (x.state ? ":" + x.state : "")).join(" ")}`)); }, ms);
    const done = (m: any) => { clearTimeout(t); resolve(m); };
    waiters.push({ pred, resolve: done });
  }) };
}
const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("unexpected-response", (_r, res) => reject(new Error(`http ${res.statusCode}`))); ws.once("error", reject); });
const refused = (ws: WebSocket) => new Promise<number>((resolve) => { ws.once("unexpected-response", (_r, res) => resolve(res.statusCode ?? 0)); ws.once("error", () => resolve(0)); ws.once("open", () => resolve(200)); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bench = async () => ((await h.api(creator, "GET", "/messages?project=bench&limit=80")).body as Array<{ text: string; from: string }>).filter((m) => m.from === "Chorus").map((m) => m.text);
const raw = (cookie: string, method: string, path: string, body?: string) => fetch(`${h.base}/api/console${path}`, { method, headers: { cookie, ...(body !== undefined ? { "content-type": "application/octet-stream" } : {}) }, body });

/** A stand-in for the container's daemon with a desk of four files and a browser that streams one frame. */
function fakeDaemon(tok: string, features: { desk: boolean; browser: boolean } = { desk: true, browser: true }) {
  const files = new Map<string, Buffer>([["desk/report.pdf", Buffer.from("%PDF-1.4 stand-in")], ["desk/notes/plan.md", Buffer.from("# plan\n\n- read first\n")], ["work/shot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])], ["desk/page.html", Buffer.from("<h1>hi</h1><script>alert(1)</script>")]]);
  const dirs = new Set(["work", "desk", "desk/notes"]);
  const writes = new Map<string, { path: string; parts: Buffer[] }>();
  const events: any[] = []; const watchers = new Set<string>(); let running = false; let profile = false; let url = "about:blank";
  const ws = new WebSocket(`${wsBase()}/terminal/agent`, { headers: { authorization: `Bearer ${tok}` } });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  ws.on("open", () => send({ t: "hello", agent: "Canary", tmux: true, signin: true, ...features }));
  ws.on("message", (rawMsg) => {
    const m = JSON.parse(rawMsg.toString());
    if (m.t === "desk") {
      const reply = (r: object) => send({ t: "desk", id: m.id, ...r });
      if (m.chunk !== undefined) { const w = writes.get(m.id); if (!w) return; w.parts.push(Buffer.from(m.chunk, "base64")); if (m.last) { const data = Buffer.concat(w.parts); files.set(w.path, data); writes.delete(m.id); reply({ ok: true, path: w.path, size: data.length, type: typeOf(w.path) }); } return; }
      const p = String(m.path ?? "");
      const child = (x: string) => x.startsWith(p + "/") && !x.slice(p.length + 1).includes("/");
      if (m.op === "list") { if (p === "") return reply({ ok: true, path: "", entries: [{ name: "work", kind: "dir", size: 0, mtime: T }, { name: "desk", kind: "dir", size: 0, mtime: T }] }); if (!dirs.has(p)) return reply({ error: `${p} is not there`, status: 404 }); const entries = [...[...dirs].filter(child).map((d) => ({ name: d.slice(p.length + 1), kind: "dir", size: 0, mtime: T })), ...[...files].filter(([f]) => child(f)).map(([f, b]) => ({ name: f.slice(p.length + 1), kind: "file", size: b.length, mtime: T, type: typeOf(f) }))]; return reply({ ok: true, path: p, entries }); }
      if (m.op === "stat") { if (dirs.has(p)) return reply({ ok: true, name: p.split("/").pop(), kind: "dir", size: 0, mtime: T, path: p }); const b = files.get(p); return b ? reply({ ok: true, name: p.split("/").pop(), kind: "file", size: b.length, mtime: T, type: typeOf(p), path: p }) : reply({ error: `${p} is not there`, status: 404 }); }
      if (m.op === "read") { const b = files.get(p); if (!b) return reply({ error: `${p} is not there`, status: 404 }); const half = Math.ceil(b.length / 2); send({ t: "desk", id: m.id, chunk: b.subarray(0, half).toString("base64"), seq: 0, last: false, size: b.length, type: typeOf(p) }); send({ t: "desk", id: m.id, chunk: b.subarray(half).toString("base64"), seq: 1, last: true, size: b.length, type: typeOf(p) }); return; }
      if (m.op === "write") { if (/\/\./.test(p)) return reply({ error: "hidden entries are not on the desk", status: 403 }); if (Number(m.size) === 0) { files.set(p, Buffer.alloc(0)); return reply({ ok: true, path: p, size: 0, type: typeOf(p) }); } writes.set(m.id, { path: p, parts: [] }); return reply({ ready: true }); }
      if (m.op === "mkdir") { dirs.add(p); return reply({ ok: true, path: p }); }
      if (m.op === "remove") { if (files.delete(p) || dirs.delete(p)) return reply({ ok: true, path: p, removed: true }); return reply({ error: `${p} is not there`, status: 404 }); }
    }
    if (m.t === "browser") {
      const reply = (r: object) => { if (m.id) send({ t: "browser", id: m.id, ...r }); };
      const st = () => ({ running, ours: running, url: running ? url : null, title: running ? "Example" : null, watchers: watchers.size, chrome: running ? "Chromium/130" : null, profile });
      if (m.op === "status") return reply({ ok: true, ...st() });
      if (m.op === "start") { running = true; profile = true; url = m.url || "about:blank"; return reply({ ok: true, ...st() }); }
      if (m.op === "stop") { running = false; watchers.clear(); return reply({ ok: true, ...st(), cleared: false }); }   // the profile and its sign-ins stay
      if (m.op === "forget") { running = false; profile = false; watchers.clear(); return reply({ ok: true, ...st(), cleared: true }); }
      if (m.op === "watch") { if (!running) return reply({ error: "the browser is not running: start it first", status: 500 }); watchers.add(m.s); reply({ ok: true, ...st() }); send({ t: "browser", s: m.s, ev: "info", url, title: "Example" }); send({ t: "browser", s: m.s, ev: "frame", data: FRAME, w: 1280, h: 800 }); return; }
      if (m.op === "unwatch") { watchers.delete(m.s); return reply({ ok: true }); }
      if (m.op === "input") { events.push(m.ev); return; }
      if (m.op === "navigate") { url = m.url; for (const s of watchers) send({ t: "browser", s, ev: "info", url, title: "Navigated" }); return reply({ ok: true, ...st() }); }
    }
  });
  return { ws, events, files, dirs };
}
let daemon: ReturnType<typeof fakeDaemon>;

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR); admin2 = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  const reg = await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "tester" }] });
  agentId = reg.id; token = reg.packet.token;
});
afterAll(async () => { daemon?.ws.close(); await h.stop(); });

describe("the desk", () => {
  it("is refused to anyone but the owner or the creator, and reported when the container is not connected or runs an older daemon", async () => {
    expect((await h.api(admin2, "GET", `/agents/${agentId}/desk`)).status).toBe(403);
    const off = await h.api(creator, "GET", `/agents/${agentId}/desk`);
    expect(off.status).toBe(409); expect(off.body.error).toBe("no_daemon");
    const old = fakeDaemon(token, { desk: false, browser: false }); await opened(old.ws); await sleep(100);
    const older = await h.api(creator, "GET", `/agents/${agentId}/desk`);
    expect(older.status).toBe(409); expect(older.body.message).toMatch(/older daemon with no desk/);
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId).daemon).toEqual({ tmux: true, signin: true, desk: false, browser: false });
    old.ws.close(); await sleep(100);
  });

  it("lists, stats and reads, serving each file as what it is where that is safe", async () => {
    daemon = fakeDaemon(token); await opened(daemon.ws); await sleep(100);
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === agentId)).toMatchObject({ terminal: true, daemon: { desk: true, browser: true } });
    expect((await h.api(creator, "GET", `/agents/${agentId}/desk?path=`)).body.entries.map((e: any) => e.name)).toEqual(["work", "desk"]);
    const d = await h.api(creator, "GET", `/agents/${agentId}/desk?path=desk`);
    expect(d.body.entries.map((e: any) => `${e.kind}:${e.name}`)).toEqual(["dir:notes", "file:report.pdf", "file:page.html"]);
    expect((await h.api(creator, "GET", `/agents/${agentId}/desk?stat=1&path=desk/notes/plan.md`)).body).toMatchObject({ kind: "file", type: "text/markdown", size: 21, path: "desk/notes/plan.md" });
    const pdf = await raw(creator, "GET", `/agents/${agentId}/desk/file?path=desk/report.pdf`);
    expect(pdf.status).toBe(200); expect(pdf.headers.get("content-type")).toBe("application/pdf"); expect(pdf.headers.get("content-disposition")).toMatch(/^inline/); expect(pdf.headers.get("content-length")).toBe("17");
    expect(await pdf.text()).toBe("%PDF-1.4 stand-in");   // the two chunks, in order
    const html = await raw(creator, "GET", `/agents/${agentId}/desk/file?path=desk/page.html`);
    expect(html.headers.get("content-type")).toMatch(/^text\/html/); expect(html.headers.get("content-security-policy")).toMatch(/^sandbox; default-src 'none'/); expect(html.headers.get("x-content-type-options")).toBe("nosniff");
    // the same page at its path-style address, where its relative links resolve to the desk; images from the desk are allowed in the sandbox
    const byPath = await raw(creator, "GET", `/agents/${agentId}/desk/raw/desk/page.html`);
    expect(byPath.status).toBe(200); expect(byPath.headers.get("content-type")).toMatch(/^text\/html/); expect(byPath.headers.get("content-security-policy")).toMatch(/img-src 'self' data: blob:/);
    expect(await byPath.text()).toBe(await (await raw(creator, "GET", `/agents/${agentId}/desk/file?path=desk/page.html`)).text());
    expect((await raw(creator, "GET", `/agents/${agentId}/desk/raw/desk/notes/plan.md`)).headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const md = await raw(creator, "GET", `/agents/${agentId}/desk/file?path=desk/notes/plan.md`);
    expect(md.headers.get("content-type")).toBe("text/plain; charset=utf-8"); expect(await md.text()).toBe("# plan\n\n- read first\n");
    const png = await raw(creator, "GET", `/agents/${agentId}/desk/file?path=work/shot.png&download=1`);
    expect(png.headers.get("content-type")).toBe("application/octet-stream"); expect(png.headers.get("content-disposition")).toMatch(/^attachment; filename\*=UTF-8''shot\.png/);
    const gone = await raw(creator, "GET", `/agents/${agentId}/desk/file?path=desk/nope.txt`);
    expect(gone.status).toBe(404); expect(((await gone.json()) as { message: string }).message).toBe("desk/nope.txt is not there");
    expect((await raw(admin2, "GET", `/agents/${agentId}/desk/file?path=desk/report.pdf`)).status).toBe(403);
  });

  it("puts a file, makes a folder and removes, each a notice on bench; a hidden name is refused", async () => {
    const put = await raw(creator, "PUT", `/agents/${agentId}/desk/file?path=desk/new.txt`, "hello desk");
    expect(put.status).toBe(201); expect(await put.json()).toEqual({ path: "desk/new.txt", size: 10, type: "text/plain" });
    expect(daemon.files.get("desk/new.txt")?.toString()).toBe("hello desk");
    const big = Buffer.alloc(300 * 1024, 65).toString();   // three chunks
    expect((await raw(creator, "PUT", `/agents/${agentId}/desk/file?path=work/big.txt`, big)).status).toBe(201);
    expect(daemon.files.get("work/big.txt")?.length).toBe(300 * 1024);
    expect((await raw(creator, "PUT", `/agents/${agentId}/desk/file?path=desk/.secret`, "x")).status).toBe(403);
    expect((await h.api(creator, "POST", `/agents/${agentId}/desk/mkdir`, { path: "desk/out" })).status).toBe(201);
    expect(daemon.dirs.has("desk/out")).toBe(true);
    expect((await h.api(creator, "DELETE", `/agents/${agentId}/desk?path=desk/new.txt`)).body).toEqual({ path: "desk/new.txt", removed: true });
    expect(daemon.files.has("desk/new.txt")).toBe(false);
    await sleep(150);
    const notes = await bench();
    expect(notes.some((t) => /put desk\/new\.txt on Canary's desk \(10 B\)\./.test(t))).toBe(true);
    expect(notes.some((t) => /put work\/big\.txt on Canary's desk \(300 KB\)\./.test(t))).toBe(true);
    expect(notes.some((t) => /made the folder desk\/out on Canary's desk\./.test(t))).toBe(true);
    expect(notes.some((t) => /removed desk\/new\.txt from Canary's desk\./.test(t))).toBe(true);
  });
});

describe("the artifacts", () => {
  it("lists the agent's ledger, newest first; an onboarding link is not an artifact and a page opens through the desk", async () => {
    expect((await h.api(creator, "GET", `/agents/${agentId}/artifacts`)).body).toEqual([]);
    const c = await h.agentClient(token);
    await h.call(c, "publish", { project: "sandbox", title: "The sandbox map", kind: "doc", url: "https://claude.ai/artifact/sandbox-map", purpose: "Where things are.", access: "shared with the admins" });
    await new Promise((r) => setTimeout(r, 20));
    await h.call(c, "publish", { project: "sandbox", title: "What's new, week 49", kind: "page", path: "out/pages/whats-new-49.html", purpose: "The week's changes." });
    await h.call(c, "onboarding", { project: "sandbox", add: { title: "Not an artifact", url: "https://example.org/reading", purpose: "a reading-list link" } });
    await c.close();
    const list = (await h.api(creator, "GET", `/agents/${agentId}/artifacts`)).body as any[];
    expect(list.map((a) => a.title)).toEqual(["What's new, week 49", "The sandbox map"]);
    expect(list[0]).toMatchObject({ kind: "page", path: "out/pages/whats-new-49.html", open: `/api/console/agents/${encodeURIComponent(agentId)}/desk/raw/out/pages/whats-new-49.html`, version: 1, onboarding: false });
    expect(list[1]).toMatchObject({ project: "sandbox", kind: "doc", url: "https://claude.ai/artifact/sandbox-map", open: "https://claude.ai/artifact/sandbox-map", purpose: "Where things are.", access: "shared with the admins" });
  });
});

describe("the browser", () => {
  it("is watched, started, taken, driven, handed back and stopped by the owner, each control a notice; others are refused", async () => {
    expect(await refused(new WebSocket(`${wsBase()}/api/console/browser?agent=${agentId}`, { headers: { cookie: admin2 } }))).toBe(403);
    expect(await refused(new WebSocket(`${wsBase()}/api/console/browser?agent=${agentId}`))).toBe(401);
    const v = new WebSocket(`${wsBase()}/api/console/browser?agent=${agentId}`, { headers: { cookie: creator } });
    const got = tap(v);
    try {
    await opened(v);
    expect((await got.wait((m) => m.t === "status")).state).toBe("connecting");
    v.send(JSON.stringify({ t: "watch" }));
    const stopped = await got.wait((m) => m.t === "status" && m.state === "stopped");
    expect(stopped.text).toMatch(/not running/);
    v.send(JSON.stringify({ t: "input", ev: { type: "move", x: 1, y: 1 } }));   // no controls: dropped
    v.send(JSON.stringify({ t: "start", url: "https://example.com" }));
    const started = await got.wait((m) => m.t === "status" && m.state === "starting");
    expect(started.browser).toMatchObject({ running: true, url: "https://example.com" });
    const open = await got.wait((m) => m.t === "status" && m.state === "open");
    expect(open.controls).toBe(false);
    const frame = await got.wait((m) => m.t === "frame");
    expect(frame).toMatchObject({ data: FRAME, w: 1280, h: 800 });
    v.send(JSON.stringify({ t: "navigate", url: "https://example.org" }));
    expect((await got.wait((m) => m.t === "info" && m.text)).text).toMatch(/Take the controls/);
    v.send(JSON.stringify({ t: "take" }));
    expect((await got.wait((m) => m.t === "controls")).controls).toBe(true);
    v.send(JSON.stringify({ t: "input", ev: { type: "down", x: 10, y: 20, button: 0, clicks: 1 } }));
    v.send(JSON.stringify({ t: "input", ev: { type: "text", text: "hello" } }));
    await sleep(120);
    expect(daemon.events).toEqual([{ type: "down", x: 10, y: 20, button: 0, clicks: 1 }, { type: "text", text: "hello" }]);
    v.send(JSON.stringify({ t: "navigate", url: "https://example.org" }));
    expect((await got.wait((m) => m.t === "info" && m.url === "https://example.org")).title).toBe("Navigated");
    expect((await got.wait((m) => m.t === "status" && m.browser?.url === "https://example.org")).controls).toBe(true);
    v.send(JSON.stringify({ t: "give" }));
    expect((await got.wait((m) => m.t === "controls")).controls).toBe(false);
    v.send(JSON.stringify({ t: "stop" }));
    const off = await got.wait((m) => m.t === "status" && m.state === "stopped");
    expect(off.browser.cleared).toBe(false); expect(off.browser.profile).toBe(true); expect(off.text).toMatch(/sign-ins are kept/);   // a stop keeps the sign-ins for the next start
    v.send(JSON.stringify({ t: "forget" }));
    const gone = await got.wait((m) => m.t === "status" && m.state === "stopped" && m.browser?.cleared === true);
    expect(gone.browser.profile).toBe(false); expect(gone.text).toMatch(/profile cleared: every sign-in forgotten/);
    await sleep(150);
    const notes = await bench();
    expect(notes.some((t) => /started Canary's browser\./.test(t))).toBe(true);
    expect(notes.some((t) => /took the controls of Canary's browser\./.test(t))).toBe(true);
    expect(notes.some((t) => /handed Canary's browser back after \d+ min\./.test(t))).toBe(true);
    expect(notes.some((t) => /stopped Canary's browser; its sign-ins are kept\./.test(t))).toBe(true);
    expect(notes.some((t) => /forgot Canary's browser sign-ins; its profile was cleared\./.test(t))).toBe(true);
    } finally { v.close(); await sleep(100); }
  });

  it("handing the browser back from the tab answers the agent's open handoff", async () => {
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "directive", text: "Sign in to site B and count the rows.", priority: "now" });
    const c = await h.agentClient(token);
    await h.call(c, "ack", { id: asked.body.id });
    const r = await h.call(c, "handoff", { reason: "site B wants a sign-in", waitSeconds: 0 }) as any;
    expect(r.handedBack).toBe(false);
    const v = new WebSocket(`${wsBase()}/api/console/browser?agent=${agentId}`, { headers: { cookie: creator } });
    const got = tap(v);
    try {
      await opened(v);
      v.send(JSON.stringify({ t: "start" })); await got.wait((m) => m.t === "status" && m.state === "open");
      v.send(JSON.stringify({ t: "take" })); await got.wait((m) => m.t === "controls" && m.controls);
      v.send(JSON.stringify({ t: "give" })); await got.wait((m) => m.t === "controls" && !m.controls);
      expect((await got.wait((m) => m.t === "info" && /handoff/.test(m.text ?? ""))).text).toMatch(/handoff is answered; its run resumes/);
      const thread = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
      const hold = thread.find((m) => m.permission);
      expect(hold.permission).toMatchObject({ toolName: "browser.handoff", decision: "allow" });
      expect(hold.resolution).toMatch(/^handed back by /);
      v.send(JSON.stringify({ t: "stop" })); await got.wait((m) => m.t === "status" && m.state === "stopped");
      await h.call(c, "done", { id: asked.body.id, resolution: "counted" });
    } finally { v.close(); await c.close(); await sleep(100); }
  });

  it("tells the viewer when the container goes away and, having the controls, hands them back on the record", async () => {
    const v = new WebSocket(`${wsBase()}/api/console/browser?agent=${agentId}`, { headers: { cookie: creator } });
    const got = tap(v);
    try {
    await opened(v);
    v.send(JSON.stringify({ t: "start" })); await got.wait((m) => m.t === "status" && m.state === "open");
    v.send(JSON.stringify({ t: "take" })); await got.wait((m) => m.t === "controls" && m.controls);
    daemon.ws.close();
    const gone = await got.wait((m) => m.t === "status" && m.state === "offline");
    expect(gone.controls).toBe(false);
    await sleep(150);
    expect((await bench()).some((t) => /handed Canary's browser back after \d+ min \(the container disconnected\)\./.test(t))).toBe(true);
    } finally { v.close(); }
  });
});
