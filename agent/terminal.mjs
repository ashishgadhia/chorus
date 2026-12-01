#!/usr/bin/env node
// The terminal daemon: the raw terminal of this container, on the console. It connects OUTWARD to Chorus (the box has
// no inbound port) as the agent, with the agent's token, and waits. When the agent's owner opens the Terminal on the
// agent's console, Chorus asks for a session: the daemon attaches the tmux session named "claude" (created on first
// use with an interactive Claude Code in the work folder and a shell underneath) and relays bytes both ways. Several
// viewers may attach the same session. Nothing is written to a log but connection events.
// The same connection carries the sign-in from the console: Chorus asks for one step at a time, the daemon runs
// Claude Code's own `claude auth login` in a pty of its own, hands back the page to open, types the code the person
// pasted, and answers with what `claude auth status` then says. The credential lands in this home; nothing but that
// one-time code passes through Chorus.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const pty = require("node-pty");
const WebSocket = require("ws");

const name = process.env.AGENT_NAME, base = process.env.CHORUS_URL;
if (!name || !base) { console.error("terminal: AGENT_NAME and CHORUS_URL are required"); process.exit(1); }
const slug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
const tokenFile = path.join(os.homedir(), ".chorus", `${slug}.token`);
const work = process.env.CHORUS_WORKDIR || path.join(os.homedir(), "work");
const url = base.replace(/^http/, "ws") + "/terminal/agent";
const sessions = new Map();
let backoff = 2000;

// --- the sign-in: one in progress at a time
const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "");
const tail = (s) => strip(s).split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ").slice(0, 300);
let login = null;   // { p, out, urlSent, exited, timer, waiter }
function endLogin() { if (!login) return; const l = login; login = null; clearTimeout(l.timer); try { l.p.kill(); } catch { /* gone */ } }
function authStatus() {
  let text = null;
  try { text = execFileSync("claude", ["auth", "status", "--json"], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }); }
  catch (e) { text = e && e.stdout ? String(e.stdout) : null; }
  try { const j = JSON.parse(text || ""); return { ok: !!j.loggedIn, method: j.authMethod || "unknown", expiresAt: j.loginExpiresAt || null }; }
  catch { return { ok: false, method: "unknown", expiresAt: null }; }
}
// the interactive Claude Code in tmux reads the sign-in when it starts: end the session so the next Terminal open starts it fresh
const restartClaude = () => { try { execFileSync("tmux", ["kill-session", "-t", "claude"], { stdio: "ignore", timeout: 5000 }); } catch { /* none running */ } };
function signin(m, send) {
  const reply = (r) => send({ t: "signin", id: m.id, ...r });
  if (m.op === "status") { reply({ state: "status", auth: authStatus() }); return; }
  if (m.op === "cancel") { endLogin(); reply({ state: "cancelled" }); return; }
  if (m.op === "logout") {
    endLogin();
    try { execFileSync("claude", ["auth", "logout"], { stdio: "ignore", timeout: 20000 }); } catch (e) { reply({ state: "error", text: `sign-out failed: ${e.message}` }); return; }
    restartClaude();
    reply({ state: "done", auth: authStatus() });
    return;
  }
  if (m.op === "start") {
    endLogin();
    let p;
    try { p = pty.spawn("claude", ["auth", "login", "--claudeai"], { name: "xterm-256color", cols: 400, rows: 40, cwd: work, env: { ...process.env, TERM: "xterm-256color" } }); }
    catch (e) { reply({ state: "error", text: String(e?.message ?? e) }); return; }
    const l = { p, out: "", urlSent: false, exited: null, waiter: null, timer: setTimeout(() => { if (login === l) endLogin(); }, 10 * 60000) };   // ten minutes to finish the page
    login = l;
    p.onData((d) => {
      l.out = (l.out + d).slice(-20000);
      if (!l.urlSent) { const u = strip(l.out).match(/https:\/\/\S+(?=\s)/); if (u) { l.urlSent = true; reply({ state: "url", url: u[0] }); } }
      l.waiter?.check();
    });
    p.onExit(({ exitCode }) => { l.exited = exitCode; if (login === l && !l.urlSent) { reply({ state: "error", text: tail(l.out) || `the sign-in ended (${exitCode})` }); endLogin(); } l.waiter?.check(); });
    setTimeout(() => { if (login === l && !l.urlSent) { reply({ state: "error", text: `no sign-in page in 20 s: ${tail(l.out) || "no output"}` }); endLogin(); } }, 20000);
    return;
  }
  if (m.op === "code") {
    const l = login;
    if (!l || !l.urlSent || l.exited !== null) { reply({ state: "error", text: "no sign-in in progress: start again" }); return; }
    const mark = l.out.length;
    let settled = false;
    const finish = () => {
      if (settled) return; settled = true; l.waiter = null;
      const auth = authStatus();
      if (auth.ok) { restartClaude(); reply({ state: "done", auth }); }
      else reply({ state: "error", text: tail(l.out.slice(mark)) || "the code was not accepted" });
      if (login === l) endLogin();
    };
    const t = setTimeout(finish, 90000);
    l.waiter = { check: () => { const since = strip(l.out.slice(mark)); if (l.exited !== null || /success|logged in|invalid|expired|error|failed|denied/i.test(since)) { clearTimeout(t); setTimeout(finish, l.exited !== null ? 0 : 1500); } } };
    l.p.write(String(m.code ?? "").trim() + "\r");
  }
}

function connect() {
  let token;
  try { token = fs.readFileSync(tokenFile, "utf8").trim(); } catch { console.error(`terminal: no token at ${tokenFile} yet; retrying`); setTimeout(connect, 10000); return; }
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}`, "x-chorus-client": "1" } });
  const send = (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  ws.on("open", () => { backoff = 2000; console.error(`terminal: connected to ${base}`); send({ t: "hello", agent: name, tmux: true, signin: true }); });
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.t === "signin" && typeof m.id === "string") { try { signin(m, send); } catch (e) { send({ t: "signin", id: m.id, state: "error", text: String(e?.message ?? e) }); } return; }
    if (m.t === "open" && typeof m.s === "string") {
      if (sessions.has(m.s)) return;
      let p;
      try {
        p = pty.spawn("tmux", ["new-session", "-A", "-s", "claude", "-c", work, "bash -lc 'claude; exec bash'"], { name: "xterm-256color", cols: Number(m.cols) || 120, rows: Number(m.rows) || 36, cwd: work, env: { ...process.env, TERM: "xterm-256color" } });
      } catch (e) { send({ t: "exit", s: m.s, code: -1, error: String(e?.message ?? e) }); return; }
      sessions.set(m.s, p);
      p.onData((d) => send({ t: "out", s: m.s, d }));
      p.onExit(({ exitCode }) => { sessions.delete(m.s); send({ t: "exit", s: m.s, code: exitCode }); });
    } else if (m.t === "data") { sessions.get(m.s)?.write(String(m.d ?? "")); }
    else if (m.t === "resize") { const p = sessions.get(m.s); if (p && Number(m.cols) > 0 && Number(m.rows) > 0) p.resize(Number(m.cols), Number(m.rows)); }
    else if (m.t === "close") { const p = sessions.get(m.s); if (p) { sessions.delete(m.s); p.kill(); } }
  });
  ws.once("close", (code) => {
    for (const p of sessions.values()) p.kill();
    sessions.clear();
    endLogin();
    console.error(`terminal: disconnected (${code}); reconnecting in ${backoff / 1000}s`);
    setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 60000);
  });
  ws.on("error", (e) => { console.error(`terminal: ${e.message}`); });
}
connect();
