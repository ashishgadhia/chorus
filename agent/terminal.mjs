#!/usr/bin/env node
// The terminal daemon: the raw terminal of this container, on the console. It connects OUTWARD to Chorus (the box has
// no inbound port) as the agent, with the agent's token, and waits. When the agent's owner opens the Terminal on the
// agent's console, Chorus asks for a session: the daemon attaches the tmux session named "claude" (created on first
// use with an interactive Claude Code in the work folder and a shell underneath) and relays bytes both ways. Several
// viewers may attach the same session. Nothing is written to a log but connection events.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function connect() {
  let token;
  try { token = fs.readFileSync(tokenFile, "utf8").trim(); } catch { console.error(`terminal: no token at ${tokenFile} yet; retrying`); setTimeout(connect, 10000); return; }
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}`, "x-chorus-client": "1" } });
  const send = (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
  ws.on("open", () => { backoff = 2000; console.error(`terminal: connected to ${base}`); send({ t: "hello", agent: name, tmux: true }); });
  ws.on("message", (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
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
    console.error(`terminal: disconnected (${code}); reconnecting in ${backoff / 1000}s`);
    setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 60000);
  });
  ws.on("error", (e) => { console.error(`terminal: ${e.message}`); });
}
connect();
