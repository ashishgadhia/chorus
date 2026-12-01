// The terminal relay: the raw terminal of an agent's container, on the console. The container's daemon connects
// outward to /terminal/agent as the agent (its bearer token) and waits; a person opens the Terminal on the agent's
// console at /api/console/terminal?agent=<id> (the admin session cookie), the relay asks the daemon for a session
// and carries bytes both ways. Only the agent's owner and the creator may open it. Opening and closing are notices
// on bench, so the record says who sat at which terminal and when; the bytes themselves are not recorded. A session
// idle for thirty minutes, or open for eight hours, is closed.
// The same daemon connection carries the sign-in from the console: the relay asks the daemon for one step at a time
// (start, the code, cancel, logout, status) and the console's routes wait for the daemon's answer.
import type { Server, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Ctx } from "../domain/context.js";
import { agentByToken } from "../domain/agents.js";
import { sessionFromCookie } from "./auth.js";
import { systemNotice } from "../domain/messages.js";
import { CHORUS_SENDER, BENCH, ChorusError, type AgentDoc, type PersonDoc, type AuthReport } from "../domain/types.js";

export const IDLE_MS = 30 * 60000;
export const MAX_MS = 8 * 3600000;
const FRAME_MAX = 256 * 1024;

interface Daemon { ws: WebSocket; agent: AgentDoc }
interface Viewer { ws: WebSocket; agent: AgentDoc; person: PersonDoc; sid: string | null; openedAt: number; lastInput: number; cols: number; rows: number }
interface Pending { agentId: string; resolve: (m: SigninAnswer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
/** What the daemon answers a sign-in step with: the page to open, done (with what Claude Code reports), an error with the words to show, cancelled, or a status. */
export interface SigninAnswer { state: "url" | "done" | "error" | "cancelled" | "status"; url?: string; text?: string; auth?: AuthReport }
export type SigninOp = "start" | "code" | "cancel" | "logout" | "status";
const ASK_MS: Record<SigninOp, number> = { start: 30000, code: 120000, cancel: 10000, logout: 30000, status: 30000 };

const daemons = new Map<string, Daemon>();        // by agent id: the one daemon per container
const viewers = new Map<string, Viewer>();        // by session id: a person with the Terminal open
const wanting = new Map<string, Set<Viewer>>();   // by agent id: viewers waiting for the daemon to arrive
const pending = new Map<string, Pending>();       // by request id: a sign-in step asked of a daemon, waiting for its answer

/** The agents whose terminal daemon is connected right now. */
export function terminalsOnline(): Set<string> { return new Set(daemons.keys()); }

const send = (ws: WebSocket, m: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

/** Ask an agent's daemon for one step of the sign-in and wait for its answer. No daemon is a 409; no answer in time is a 504. */
export function askDaemon(agentId: string, op: SigninOp, extra: Record<string, unknown> = {}): Promise<SigninAnswer> {
  const d = daemons.get(agentId);
  if (!d) return Promise.reject(new ChorusError(409, "the container is not connected: it is down, or its daemon has not reached Chorus yet", "no_daemon"));
  const id = randomBytes(8).toString("hex");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new ChorusError(504, `${d.agent.name}'s container did not answer in time`, "daemon_timeout")); }, ASK_MS[op]);
    pending.set(id, { agentId, resolve, reject, timer });
    send(d.ws, { t: "signin", id, op, ...extra });
  });
}
const reject = (socket: Duplex, status: number, text: string) => { socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); socket.destroy(); };
const parse = (raw: RawData): any => { try { const s = raw.toString(); return s.length > FRAME_MAX ? null : JSON.parse(s); } catch { return null; } };
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60000));
const want = (v: Viewer) => { let set = wanting.get(v.agent._id); if (!set) { set = new Set(); wanting.set(v.agent._id, set); } set.add(v); };

export function attachTerminal(server: Server, ctx: Ctx): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: FRAME_MAX });
  const notice = (text: string) => systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], text).catch((e) => ctx.log.warn({ err: (e as Error).message }, "terminal notice failed"));

  function openFor(v: Viewer) {
    const d = daemons.get(v.agent._id);
    if (!d) { send(v.ws, { t: "status", state: "offline", text: `${v.agent.name}'s terminal is not connected: the container is down, or its daemon has not reached Chorus yet. It opens by itself when it does.` }); want(v); return; }
    v.sid = randomBytes(8).toString("hex"); v.openedAt = Date.now(); v.lastInput = Date.now();
    viewers.set(v.sid, v);
    send(d.ws, { t: "open", s: v.sid, cols: v.cols, rows: v.rows });
    send(v.ws, { t: "status", state: "open", text: `${v.agent.name}'s terminal` });
    void notice(`${v.person.name} opened ${v.agent.name}'s terminal.`);
  }
  function closeFor(v: Viewer, why: string, tell = true) {
    wanting.get(v.agent._id)?.delete(v);
    if (v.sid) {
      const d = daemons.get(v.agent._id); if (d) send(d.ws, { t: "close", s: v.sid });
      viewers.delete(v.sid); v.sid = null;
      void notice(`${v.person.name} closed ${v.agent.name}'s terminal after ${minutes(Date.now() - v.openedAt)} min${why ? ` (${why})` : ""}.`);
    }
    if (tell) send(v.ws, { t: "status", state: "closed", text: why ? `Closed: ${why}.` : "Closed." });
  }

  async function daemonUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const agent = token ? await agentByToken(ctx, token) : null;
    if (!agent || agent.state !== "active") { reject(socket, 401, "Unauthorized"); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const old = daemons.get(agent._id); if (old) old.ws.close(4000, "replaced by a newer connection");
      daemons.set(agent._id, { ws, agent });
      ctx.log.info({ agent: agent.name }, "terminal daemon connected");
      ws.on("message", (raw) => {
        const m = parse(raw); if (!m) return;
        if (m.t === "signin" && typeof m.id === "string") { const p = pending.get(m.id); if (p && p.agentId === agent._id) { pending.delete(m.id); clearTimeout(p.timer); p.resolve({ state: m.state, url: m.url ? String(m.url) : undefined, text: m.text ? String(m.text).slice(0, 400) : undefined, auth: m.auth }); } return; }
        if (typeof m.s !== "string") return;
        const v = viewers.get(m.s); if (!v || v.agent._id !== agent._id) return;
        if (m.t === "out") send(v.ws, { t: "out", d: String(m.d ?? "") });
        else if (m.t === "exit") { viewers.delete(m.s); v.sid = null; send(v.ws, { t: "exit", code: m.code ?? null }); void notice(`${v.person.name}'s session at ${v.agent.name}'s terminal ended after ${minutes(Date.now() - v.openedAt)} min.`); }
      });
      ws.on("close", () => {
        if (daemons.get(agent._id)?.ws === ws) daemons.delete(agent._id);
        ctx.log.info({ agent: agent.name }, "terminal daemon disconnected");
        for (const [id, p] of pending) if (p.agentId === agent._id) { pending.delete(id); clearTimeout(p.timer); p.reject(new ChorusError(409, `${agent.name}'s container disconnected`, "no_daemon")); }
        for (const v of [...viewers.values()]) if (v.agent._id === agent._id) { viewers.delete(v.sid!); v.sid = null; send(v.ws, { t: "status", state: "offline", text: `${agent.name}'s terminal disconnected. It reopens by itself when the container is back.` }); want(v); }
      });
      ws.on("error", () => { /* close follows */ });
      const set = wanting.get(agent._id); if (set) { wanting.delete(agent._id); for (const v of set) openFor(v); }
    });
  }

  async function consoleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) {
    const session = await sessionFromCookie(ctx, req.headers.cookie);
    if (!session) { reject(socket, 401, "Unauthorized"); return; }
    const agentId = url.searchParams.get("agent") ?? "";
    const agent = agentId ? await ctx.store.agents.findOne({ _id: agentId }) : null;
    if (!agent) { reject(socket, 404, "Not Found"); return; }
    if (!session.person.creator && agent.ownerId !== session.person._id) { reject(socket, 403, "Forbidden"); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const v: Viewer = { ws, agent, person: session.person, sid: null, openedAt: Date.now(), lastInput: Date.now(), cols: 120, rows: 36 };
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

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://chorus");
    const run = url.pathname === "/terminal/agent" ? daemonUpgrade(req, socket, head)
      : url.pathname === "/api/console/terminal" ? consoleUpgrade(req, socket, head, url)
      : Promise.resolve(reject(socket, 404, "Not Found"));
    run.catch((e) => { ctx.log.warn({ err: (e as Error).message }, "terminal upgrade failed"); try { socket.destroy(); } catch { /* gone */ } });
  });
  const ping = setInterval(() => { for (const d of daemons.values()) if (d.ws.readyState === WebSocket.OPEN) d.ws.ping(); }, 30000);   // keep the daemons' connections alive through the proxy
  ping.unref();
  server.on("close", () => clearInterval(ping));
}
