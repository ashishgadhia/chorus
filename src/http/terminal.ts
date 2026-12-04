// The daemon relay: a container's daemon connects outward to /terminal/agent as the agent (its bearer token) and
// waits; one connection carries four things for the agent's owner and the creator. The Terminal: a person opens it at
// /api/console/terminal?agent=<id> (the admin session cookie), the relay asks the daemon for a session and carries
// bytes both ways; opening and closing are notices on bench, the bytes are not recorded; idle thirty minutes or open
// eight hours closes it. The sign-in from the console: one step at a time, answered by id. The desk: the agent's work
// and desk folders listed, read (streamed in chunks), written, made and tidied by the console's routes. The browser:
// a person watches the container's Chromium at /api/console/browser?agent=<id> as frames the daemon streams, and,
// having taken the controls, drives it; starting, stopping, taking and handing back are notices on bench.
import type { Server, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Ctx } from "../domain/context.js";
import { agentByToken, concerned } from "../domain/agents.js";
import { sessionFromCookie } from "./auth.js";
import { systemNotice } from "../domain/messages.js";
import { handBack } from "../domain/holds.js";
import { CHORUS_SENDER, BENCH, ChorusError, type AgentDoc, type PersonDoc, type AuthReport } from "../domain/types.js";

export const IDLE_MS = 30 * 60000;
export const MAX_MS = 8 * 3600000;
const FRAME_MAX = 1024 * 1024;   // a desk chunk or a browser frame, base64, with room
const DESK_CHUNK = 128 * 1024;

export interface DaemonFeatures { tmux: boolean; signin: boolean; desk: boolean; browser: boolean }
interface Daemon { ws: WebSocket; agent: AgentDoc; features: DaemonFeatures }
interface Viewer { ws: WebSocket; agent: AgentDoc; person: PersonDoc; sid: string | null; openedAt: number; lastInput: number; cols: number; rows: number }
interface BrowserViewer { ws: WebSocket; agent: AgentDoc; person: PersonDoc; sid: string; watching: boolean; controls: boolean; tookAt: number; openedAt: number; lastInput: number; w: number; h: number }
interface Pending { agentId: string; resolve: (m: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
interface Stream { agentId: string; onChunk: (m: any) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }
/** What the daemon answers a sign-in step with: the page to open, done (with what Claude Code reports), an error with the words to show, cancelled, or a status. */
export interface SigninAnswer { state: "url" | "done" | "error" | "cancelled" | "status"; url?: string; text?: string; auth?: AuthReport }
export type SigninOp = "start" | "code" | "cancel" | "logout" | "status";
const ASK_MS: Record<SigninOp, number> = { start: 30000, code: 120000, cancel: 10000, logout: 30000, status: 30000 };
/** What the daemon says about the container's browser. */
export interface BrowserStatus { running: boolean; ours: boolean; url: string | null; title: string | null; watchers: number; chrome: string | null; cleared?: boolean; profile?: boolean; display?: string | null }
export interface DeskEntry { name: string; kind: "file" | "dir"; size: number; mtime: string; type?: string }

const daemons = new Map<string, Daemon>();          // by agent id: the one daemon per container
const viewers = new Map<string, Viewer>();          // by session id: a person with the Terminal open
const wanting = new Map<string, Set<Viewer>>();     // by agent id: terminal viewers waiting for the daemon to arrive
const bviewers = new Map<string, BrowserViewer>();  // by watch id: a person with the Browser open
const pending = new Map<string, Pending>();         // by request id: a question asked of a daemon, waiting for its answer
const streams = new Map<string, Stream>();          // by request id: a desk read in flight

/** The agents whose daemon is connected right now. */
export function terminalsOnline(): Set<string> { return new Set(daemons.keys()); }
/** The agents whose daemon is connected, with what each daemon offers. */
export function daemonsOnline(): Map<string, DaemonFeatures> { return new Map([...daemons].map(([id, d]) => [id, d.features])); }

const send = (ws: WebSocket, m: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const noDaemon = (name?: string) => new ChorusError(409, `${name ? `${name}'s container` : "the container"} is not connected: it is down, or its daemon has not reached Chorus yet`, "no_daemon");

/** Ask an agent's daemon one thing and wait for its answer. No daemon is a 409; no answer in time is a 504; an error from the daemon keeps its status. */
function ask(agentId: string, t: "signin" | "desk" | "browser", op: string, extra: Record<string, unknown>, ms: number, id = randomBytes(8).toString("hex")): Promise<any> {
  const d = daemons.get(agentId);
  if (!d) return Promise.reject(noDaemon());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new ChorusError(504, `${d.agent.name}'s container did not answer in time`, "daemon_timeout")); }, ms);
    pending.set(id, { agentId, resolve, reject, timer });
    send(d.ws, { t, id, op, ...extra });
  });
}
const answer = (m: any) => { if (m && typeof m.error === "string") throw new ChorusError(Number(m.status) || 500, m.error, "daemon_error"); const { t: _t, id: _id, ok: _ok, ...rest } = m ?? {}; return rest; };

/** One step of the sign-in. */
export function askDaemon(agentId: string, op: SigninOp, extra: Record<string, unknown> = {}): Promise<SigninAnswer> {
  return ask(agentId, "signin", op, extra, ASK_MS[op]).then((m) => ({ state: m.state, url: m.url ? String(m.url) : undefined, text: m.text ? String(m.text).slice(0, 400) : undefined, auth: m.auth }));
}

// --- the desk
const needsDesk = (agentId: string) => { const d = daemons.get(agentId); if (!d) throw noDaemon(); if (!d.features.desk) throw new ChorusError(409, `${d.agent.name}'s container runs an older daemon with no desk; it gains one at the next deploy`, "no_desk"); return d; };
export async function deskList(agentId: string, path: string): Promise<{ path: string; entries: DeskEntry[] }> { needsDesk(agentId); return answer(await ask(agentId, "desk", "list", { path }, 15000)); }
export async function deskStat(agentId: string, path: string): Promise<DeskEntry & { path: string }> { needsDesk(agentId); return answer(await ask(agentId, "desk", "stat", { path }, 15000)); }
export async function deskMkdir(agentId: string, path: string): Promise<{ path: string }> { needsDesk(agentId); return answer(await ask(agentId, "desk", "mkdir", { path }, 15000)); }
export async function deskRemove(agentId: string, path: string): Promise<{ path: string; removed: boolean }> { needsDesk(agentId); return answer(await ask(agentId, "desk", "remove", { path }, 15000)); }
/** Read a file from the desk: the chunks arrive in order through `onChunk` (bytes decoded, with the size and type on each); resolves after the last. */
export function deskRead(agentId: string, path: string, onChunk: (c: { data: Buffer; size: number; type: string; last: boolean }) => void): Promise<void> {
  const d = needsDesk(agentId);
  const id = randomBytes(8).toString("hex");
  return new Promise<void>((resolve, reject) => {
    let timer: NodeJS.Timeout;
    const fail = (e: Error) => { clearTimeout(timer); streams.delete(id); pending.delete(id); reject(e); };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => fail(new ChorusError(504, `${d.agent.name}'s container stopped sending`, "daemon_timeout")), 30000); };
    arm();
    streams.set(id, { agentId, fail, timer: timer!, onChunk: (m) => { arm(); try { onChunk({ data: Buffer.from(String(m.chunk ?? ""), "base64"), size: Number(m.size) || 0, type: String(m.type || "application/octet-stream"), last: !!m.last }); } catch (e) { fail(e as Error); return; } if (m.last) { clearTimeout(timer); streams.delete(id); pending.delete(id); resolve(); } } });
    pending.set(id, { agentId, resolve: (m) => { try { answer(m); } catch (e) { fail(e as Error); } }, reject: fail, timer: timer! });   // an error from the daemon arrives as an answer, not a chunk
    send(d.ws, { t: "desk", id, op: "read", path });
  });
}
/** Write a file to the desk: the daemon opens it, the bytes go over in chunks, the daemon moves it into place. */
export async function deskWrite(agentId: string, path: string, data: Buffer): Promise<{ path: string; size: number; type: string }> {
  const d = needsDesk(agentId);
  const id = randomBytes(8).toString("hex");
  const opened = answer(await ask(agentId, "desk", "write", { path, size: data.length }, 15000, id));
  if (!opened.ready) return opened;   // an empty file is done at once
  const finished = new Promise<any>((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new ChorusError(504, `${d.agent.name}'s container did not finish the write`, "daemon_timeout")); }, 120000); pending.set(id, { agentId, resolve, reject, timer }); });
  for (let off = 0, seq = 0; off < data.length; off += DESK_CHUNK, seq++) {
    const end = Math.min(off + DESK_CHUNK, data.length);
    while (d.ws.bufferedAmount > 4 * 1024 * 1024) await new Promise((r) => setTimeout(r, 20));
    send(d.ws, { t: "desk", id, chunk: data.subarray(off, end).toString("base64"), seq, last: end >= data.length });
  }
  return answer(await finished);
}

// --- the browser
const needsBrowser = (agentId: string) => { const d = daemons.get(agentId); if (!d) throw noDaemon(); if (!d.features.browser) throw new ChorusError(409, `${d.agent.name}'s container runs an older daemon with no browser; it gains one at the next deploy`, "no_browser"); return d; };
export async function browserStatus(agentId: string): Promise<BrowserStatus> { needsBrowser(agentId); return answer(await ask(agentId, "browser", "status", {}, 15000)); }

const reject = (socket: Duplex, status: number, text: string) => { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
const parse = (raw: RawData): any => { try { const s = raw.toString(); return s.length > FRAME_MAX ? null : JSON.parse(s); } catch { return null; } };
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60000));
const want = (v: Viewer) => { let set = wanting.get(v.agent._id); if (!set) { set = new Set(); wanting.set(v.agent._id, set); } set.add(v); };

export function attachTerminal(server: Server, ctx: Ctx): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: FRAME_MAX });
  // a notice about one agent's container goes to the people it concerns, the person acting and the agent's owner, not to every agent on the bench
  const notice = (text: string, agent: AgentDoc, actor: PersonDoc) => concerned(ctx, agent, actor).then((to) => systemNotice(ctx, CHORUS_SENDER, BENCH, to, text)).catch((e) => ctx.log.warn({ err: (e as Error).message }, "daemon notice failed"));

  function openFor(v: Viewer) {
    const d = daemons.get(v.agent._id);
    if (!d) { send(v.ws, { t: "status", state: "offline", text: `${v.agent.name}'s terminal is not connected: the container is down, or its daemon has not reached Chorus yet. It opens by itself when it does.` }); want(v); return; }
    v.sid = randomBytes(8).toString("hex"); v.openedAt = Date.now(); v.lastInput = Date.now();
    viewers.set(v.sid, v);
    send(d.ws, { t: "open", s: v.sid, cols: v.cols, rows: v.rows });
    send(v.ws, { t: "status", state: "open", text: `${v.agent.name}'s terminal` });
    void notice(`${v.person.name} opened ${v.agent.name}'s terminal.`, v.agent, v.person);
  }
  function closeFor(v: Viewer, why: string, tell = true) {
    wanting.get(v.agent._id)?.delete(v);
    if (v.sid) {
      const d = daemons.get(v.agent._id); if (d) send(d.ws, { t: "close", s: v.sid });
      viewers.delete(v.sid); v.sid = null;
      void notice(`${v.person.name} closed ${v.agent.name}'s terminal after ${minutes(Date.now() - v.openedAt)} min${why ? ` (${why})` : ""}.`, v.agent, v.person);
    }
    if (tell) send(v.ws, { t: "status", state: "closed", text: why ? `Closed: ${why}.` : "Closed." });
  }

  // the browser: a watch is asked of the daemon and its frames are forwarded; the controls are a state of the viewer, on the record
  async function watchFor(b: BrowserViewer) {
    const d = daemons.get(b.agent._id);
    if (!d) { send(b.ws, { t: "status", state: "offline", text: `${b.agent.name}'s container is not connected. It reconnects by itself when the container is back.` }); return; }
    if (!d.features.browser) { send(b.ws, { t: "status", state: "offline", text: `${b.agent.name}'s container runs an older daemon with no browser; it gains one at the next deploy.` }); return; }
    try {
      const st: BrowserStatus = answer(await ask(b.agent._id, "browser", "watch", { s: b.sid, ...(b.w ? { w: b.w, h: b.h } : {}) }, 30000));
      b.watching = st.running;
      send(b.ws, { t: "status", state: st.running ? "open" : "stopped", text: st.running ? `${b.agent.name}'s browser` : `${b.agent.name}'s browser is not running.`, browser: st, controls: b.controls });
    } catch (e) { send(b.ws, { t: "status", state: "stopped", text: (e as Error).message, controls: b.controls }); }
  }
  function give(b: BrowserViewer, why: string, answerHolds = true) {
    if (!b.controls) return;
    b.controls = false;
    void notice(`${b.person.name} handed ${b.agent.name}'s browser back after ${minutes(Date.now() - b.tookAt)} min${why ? ` (${why})` : ""}.`, b.agent, b.person);
    send(b.ws, { t: "controls", controls: false, text: why ? `Controls released: ${why}.` : "Controls handed back." });
    if (answerHolds) handBack(ctx, b.person, b.agent._id, null).then((n) => { if (n) send(b.ws, { t: "info", text: `${n === 1 ? "The agent's handoff is" : `${n} handoffs are`} answered; its run resumes.` }); }).catch((e) => ctx.log.warn({ err: (e as Error).message }, "hand back failed"));   // a handoff the agent raised is answered by the hand-back
  }
  async function browserCommand(b: BrowserViewer, m: any) {
    const d = daemons.get(b.agent._id);
    if (m.t === "watch") { const w = Math.round(Number(m.w)), h = Math.round(Number(m.h)); if (w > 0 && h > 0) { b.w = Math.min(1920, Math.max(320, w)); b.h = Math.min(1400, Math.max(320, h)); } await watchFor(b); return; }
    if (!d) { send(b.ws, { t: "status", state: "offline", text: `${b.agent.name}'s container is not connected.` }); return; }
    if (m.t === "take") { if (!b.controls) { b.controls = true; b.tookAt = Date.now(); b.lastInput = Date.now(); void notice(`${b.person.name} took the controls of ${b.agent.name}'s browser.`, b.agent, b.person); } send(b.ws, { t: "controls", controls: true, text: "You have the controls." }); return; }
    if (m.t === "give") { give(b, ""); return; }
    if (m.t === "input") { if (!b.controls) return; b.lastInput = Date.now(); send(d.ws, { t: "browser", op: "input", ev: m.ev ?? {} }); return; }
    if (m.t === "navigate") { if (!b.controls) { send(b.ws, { t: "info", text: "Take the controls to navigate." }); return; } b.lastInput = Date.now(); const st = answer(await ask(b.agent._id, "browser", "navigate", { url: String(m.url ?? "").slice(0, 2000) }, 45000)); send(b.ws, { t: "status", state: "open", text: `${b.agent.name}'s browser`, browser: st, controls: b.controls }); return; }
    if (m.t === "start") {
      let st: BrowserStatus;
      try { st = answer(await ask(b.agent._id, "browser", "start", { ...(m.url ? { url: String(m.url).slice(0, 2000) } : {}) }, 45000)); }
      catch (e) { send(b.ws, { t: "status", state: "stopped", text: (e as Error).message, controls: b.controls }); return; }
      void notice(`${b.person.name} started ${b.agent.name}'s browser.`, b.agent, b.person); send(b.ws, { t: "status", state: st.running ? "starting" : "stopped", text: st.running ? "Started; opening the view…" : "It did not start.", browser: st, controls: b.controls }); if (st.running) await watchFor(b); return; }
    if (m.t === "stop") { give(b, "the browser was stopped"); const st: BrowserStatus = answer(await ask(b.agent._id, "browser", "stop", {}, 30000)); b.watching = false; void notice(`${b.person.name} stopped ${b.agent.name}'s browser; its sign-ins are kept.`, b.agent, b.person); send(b.ws, { t: "status", state: "stopped", text: `${b.agent.name}'s browser is stopped; its sign-ins are kept until you forget them.`, browser: st, controls: false }); return; }
    if (m.t === "forget") { give(b, "the browser was stopped"); const st: BrowserStatus = answer(await ask(b.agent._id, "browser", "forget", {}, 45000)); b.watching = false; void notice(`${b.person.name} forgot ${b.agent.name}'s browser sign-ins; its profile was cleared.`, b.agent, b.person); send(b.ws, { t: "status", state: "stopped", text: st.cleared ? `${b.agent.name}'s browser is stopped and its profile cleared: every sign-in forgotten.` : `${b.agent.name}'s browser is stopped; the profile could not be cleared yet. Forget again in a moment.`, browser: st, controls: false }); return; }
    if (m.t === "status") { const st = answer(await ask(b.agent._id, "browser", "status", {}, 15000)); send(b.ws, { t: "status", state: st.running ? (b.watching ? "open" : "idle") : "stopped", text: st.running ? `${b.agent.name}'s browser` : `${b.agent.name}'s browser is not running.`, browser: st, controls: b.controls }); }
  }
  function closeBrowserViewer(b: BrowserViewer, why: string) {
    give(b, why);
    bviewers.delete(b.sid);
    const d = daemons.get(b.agent._id); if (d && b.watching) send(d.ws, { t: "browser", op: "unwatch", s: b.sid });
    b.watching = false;
  }

  async function daemonUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const agent = token ? await agentByToken(ctx, token) : null;
    if (!agent || agent.state !== "active") { reject(socket, 401, "Unauthorized"); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const old = daemons.get(agent._id); if (old) old.ws.close(4000, "replaced by a newer connection");
      const d: Daemon = { ws, agent, features: { tmux: true, signin: false, desk: false, browser: false } };
      daemons.set(agent._id, d);
      ctx.log.info({ agent: agent.name }, "daemon connected");
      ws.on("message", (raw) => {
        const m = parse(raw); if (!m) return;
        if (m.t === "hello") { d.features = { tmux: m.tmux !== false, signin: !!m.signin, desk: !!m.desk, browser: !!m.browser }; for (const b of bviewers.values()) if (b.agent._id === agent._id) void watchFor(b); return; }
        if ((m.t === "signin" || m.t === "desk" || m.t === "browser") && typeof m.id === "string") {
          if (m.t === "desk" && m.chunk !== undefined) { const s = streams.get(m.id); if (s && s.agentId === agent._id) s.onChunk(m); return; }
          const p = pending.get(m.id); if (p && p.agentId === agent._id) { pending.delete(m.id); clearTimeout(p.timer); p.resolve(m); }
          return;
        }
        if (m.t === "browser" && typeof m.s === "string") {   // a frame or a word for one watcher
          const b = bviewers.get(m.s); if (!b || b.agent._id !== agent._id) return;
          if (m.ev === "frame") send(b.ws, { t: "frame", data: String(m.data ?? ""), w: Number(m.w) || 0, h: Number(m.h) || 0 });
          else if (m.ev === "info") { if (m.state === "gone") { b.watching = false; send(b.ws, { t: "status", state: "stopped", text: `${agent.name}'s browser went away.`, controls: b.controls }); } else send(b.ws, { t: "info", url: String(m.url ?? ""), title: String(m.title ?? ""), ...(m.text ? { text: String(m.text).slice(0, 300) } : {}) }); }
          return;
        }
        if (typeof m.s !== "string") return;
        const v = viewers.get(m.s); if (!v || v.agent._id !== agent._id) return;
        if (m.t === "out") send(v.ws, { t: "out", d: String(m.d ?? "") });
        else if (m.t === "exit") { viewers.delete(m.s); v.sid = null; send(v.ws, { t: "exit", code: m.code ?? null }); void notice(`${v.person.name}'s session at ${v.agent.name}'s terminal ended after ${minutes(Date.now() - v.openedAt)} min.`, v.agent, v.person); }
      });
      ws.on("close", () => {
        if (daemons.get(agent._id)?.ws === ws) daemons.delete(agent._id);
        ctx.log.info({ agent: agent.name }, "daemon disconnected");
        for (const [id, p] of pending) if (p.agentId === agent._id) { pending.delete(id); clearTimeout(p.timer); p.reject(new ChorusError(409, `${agent.name}'s container disconnected`, "no_daemon")); }
        for (const [id, s] of streams) if (s.agentId === agent._id) { streams.delete(id); s.fail(new ChorusError(409, `${agent.name}'s container disconnected`, "no_daemon")); }
        for (const v of [...viewers.values()]) if (v.agent._id === agent._id) { viewers.delete(v.sid!); v.sid = null; send(v.ws, { t: "status", state: "offline", text: `${agent.name}'s terminal disconnected. It reopens by itself when the container is back.` }); want(v); }
        for (const b of bviewers.values()) if (b.agent._id === agent._id) { b.watching = false; give(b, "the container disconnected", false); send(b.ws, { t: "status", state: "offline", text: `${agent.name}'s container disconnected. The view reconnects by itself when it is back.`, controls: false }); }
      });
      ws.on("error", () => { /* close follows */ });
      const set = wanting.get(agent._id); if (set) { wanting.delete(agent._id); for (const v of set) openFor(v); }
    });
  }

  async function consoleSession(req: IncomingMessage, socket: Duplex, url: URL): Promise<{ agent: AgentDoc; person: PersonDoc } | null> {
    const session = await sessionFromCookie(ctx, req.headers.cookie);
    if (!session) { reject(socket, 401, "Unauthorized"); return null; }
    const agentId = url.searchParams.get("agent") ?? "";
    const agent = agentId ? await ctx.store.agents.findOne({ _id: agentId }) : null;
    if (!agent) { reject(socket, 404, "Not Found"); return null; }
    if (!session.person.creator && agent.ownerId !== session.person._id) { reject(socket, 403, "Forbidden"); return null; }
    return { agent, person: session.person };
  }

  async function consoleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
    const who = await consoleSession(req, socket, url); if (!who) return;
    const { agent } = who;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const v: Viewer = { ws, agent, person: who.person, sid: null, openedAt: Date.now(), lastInput: Date.now(), cols: 120, rows: 36 };
      send(ws, { t: "status", state: "connecting", text: daemons.has(agent._id) ? "Opening…" : `${agent.name}'s terminal is not connected yet.` });
      const timer = setInterval(() => {
        if (!v.sid) return;
        if (Date.now() - v.lastInput > IDLE_MS) closeFor(v, "idle for 30 minutes");
        else if (Date.now() - v.openedAt > MAX_MS) closeFor(v, "open for 8 hours");
      }, 60000);
      ws.on("message", (raw) => {
        const m = parse(raw); if (!m) return;
        if (m.t === "open") { v.cols = Number(m.cols) || 120; v.rows = Number(m.rows) || 36; if (!v.sid) openFor(v); }
        else if (m.t === "data" && v.sid) { v.lastInput = Date.now(); const d = daemons.get(agent._id); if (d) send(d.ws, { t: "data", s: v.sid, d: String(m.d ?? "") }); }
        else if (m.t === "resize" && v.sid) { v.cols = Number(m.cols) || v.cols; v.rows = Number(m.rows) || v.rows; const d = daemons.get(agent._id); if (d) send(d.ws, { t: "resize", s: v.sid, cols: v.cols, rows: v.rows }); }
        else if (m.t === "close") closeFor(v, "");
      });
      ws.on("close", () => { clearInterval(timer); closeFor(v, "", false); });
      ws.on("error", () => { /* close follows */ });
    });
  }

  async function browserUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
    const who = await consoleSession(req, socket, url); if (!who) return;
    const { agent } = who;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const b: BrowserViewer = { ws, agent, person: who.person, sid: randomBytes(8).toString("hex"), watching: false, controls: false, tookAt: 0, openedAt: Date.now(), lastInput: Date.now(), w: 0, h: 0 };
      bviewers.set(b.sid, b);
      send(ws, { t: "status", state: "connecting", text: daemons.has(agent._id) ? "Connecting to the browser…" : `${agent.name}'s container is not connected yet.`, controls: false });
      const timer = setInterval(() => {
        if (b.controls && Date.now() - b.lastInput > IDLE_MS) give(b, "idle for 30 minutes");
        if (Date.now() - b.openedAt > MAX_MS) { closeBrowserViewer(b, "open for 8 hours"); send(ws, { t: "status", state: "closed", text: "Closed: open for 8 hours.", controls: false }); ws.close(); }
      }, 60000);
      ws.on("message", (raw) => { const m = parse(raw); if (!m) return; browserCommand(b, m).catch((e) => send(ws, { t: "info", text: (e as Error).message })); });
      ws.on("close", () => { clearInterval(timer); closeBrowserViewer(b, ""); });
      ws.on("error", () => { /* close follows */ });
    });
  }

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://chorus");
    const run = url.pathname === "/terminal/agent" ? daemonUpgrade(req, socket, head)
      : url.pathname === "/api/console/terminal" ? consoleUpgrade(req, socket, head, url)
      : url.pathname === "/api/console/browser" ? browserUpgrade(req, socket, head, url)
      : Promise.resolve(reject(socket, 404, "Not Found"));
    run.catch((e) => { ctx.log.warn({ err: (e as Error).message }, "upgrade failed"); try { socket.destroy(); } catch { /* gone */ } });
  });
  const ping = setInterval(() => { for (const d of daemons.values()) if (d.ws.readyState === WebSocket.OPEN) d.ws.ping(); }, 30000);   // keep the daemons' connections alive through the proxy
  ping.unref();
  server.on("close", () => clearInterval(ping));
}
