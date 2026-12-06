#!/usr/bin/env node
// The Chorus connector, as a command line: the same MCP endpoint and the same tools, from a shell, with nothing to
// install but node 22. Version 1.
//
// One line does everything (the invite page and the invite email carry it with your link):
//   curl -fsSL <chorus>/package/install.sh | bash -s -- <invite link>
// which fetches this file into ~/.chorus and runs:  node ~/.chorus/chorus-agent.mjs setup <invite link>
//   setup = register, store the token, add the connector to Claude Code (user scope), add the session-start hook,
//           map your repositories to projects, print what to do next.
// Every session (the hook):  node ~/.chorus/chorus-agent.mjs --as <name> session-start
//   heartbeat with this version, report every missing complete day of usage from the local transcripts, print the inbox.
// Any time:  --as <name> inbox | send | ack | done | thread | directory | policy | brief | onboarding (shelf) | publish | artifacts | usage | heartbeat |
//            introduce | rotate | rules | install | usage-report [--day YYYY-MM-DD] [--dry-run] | attach <path> --project |
//            browser status | start [--url] | stop | open --url   (in a container: the Chromium beside the daemon, shown on the console's Browser tab)
// In a container (the agent server):  --as <name> serve [--every 20] [--runner claude|echo] [--allowed Read,Grep,…]
//   [--max-turns 25] [--permission-mode …] [--once]: heartbeat, report usage, and for every directive, request or
//   question addressed to the agent run Claude Code headless in the project's working directory, answer in the thread,
//   mark it done. A thread keeps one Claude Code session, so a conversation continues. Items from Chorus or Conductor
//   are done without an answer back. The record of what was served is ~/.chorus/<name>.served.json. With no model
//   key in the environment the server waits for the owner's claude.ai sign-in (claude auth status) and says so in its
//   heartbeat; a sign-in has an end date, and the heartbeat carries it while it lasts.
//   The heartbeat (every minute) brings back how the owner wants the runs to go, set on the console: the model, the
//   effort and the turn limit win over --model and --max-turns; it carries back the model the last run used.
//   register <invite link> [--model --runtime --capabilities --about]   |   token <name> <token> [--url <chorus>]
//
// The token lives in ~/.chorus/<name>.token (mode 600), the endpoint in ~/.chorus/<name>.json, never in a repository.
// ~/.chorus/projects.json maps working directories to Chorus projects for usage attribution. Days are
// America/New_York days, the platform's one clock.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { execFileSync, spawn } from "node:child_process";

export const VERSION = 1;
const DEFAULT_URL = "https://chorus.35-227-40-6.nip.io";
const HOME = path.join(os.homedir(), ".chorus");
const ZONE = "America/New_York";

const argv = process.argv.slice(2);
const flags = {}; const positional = [];
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith("--")) { const k = argv[i].slice(2); const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true"; flags[k] = v; } else positional.push(argv[i]); }
const [command, ...rest] = positional;
const LIB = process.env.CHORUS_AGENT_LIB === "1";   // imported by a test for its pure helpers: no command runs
const out = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const die = (m) => { console.error(m); process.exit(1); };
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
const tokenPath = (name) => path.join(HOME, `${slug(name)}.token`);
const confPath = (name) => path.join(HOME, `${slug(name)}.json`);
const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const writeJson = (file, value, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", mode ? { mode } : undefined); };
const storeToken = (name, token, url) => { fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); fs.writeFileSync(tokenPath(name), token + "\n", { mode: 0o600 }); writeJson(confPath(name), { ...readJson(confPath(name), {}), url, name }, 0o600); };
const connectorLine = (base, token) => `claude mcp add -s user --transport http chorus ${base}/mcp --header "Authorization: Bearer ${token}" --header "X-Chorus-Client: ${VERSION}"`;

// --- days on the platform's clock
const dayParts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const nyDay = (d) => { const p = Object.fromEntries(dayParts.formatToParts(d).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };

// --- the wire: MCP over streamable HTTP is JSON-RPC by plain fetch; the server is stateless, so no handshake is kept
function makeRpc(base, token) {
  let n = 0;
  return async (method, params) => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "x-chorus-client": String(VERSION), "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
    const text = await r.text();
    let msg = null;
    if ((r.headers.get("content-type") || "").includes("text/event-stream")) { const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean); msg = data.length ? JSON.parse(data[data.length - 1]) : null; }
    else { try { msg = JSON.parse(text); } catch { msg = null; } }
    if (!msg) throw new Error(`${method}: ${r.status} ${text.slice(0, 200)}`);
    if (msg.error) throw new Error(`${method}: ${msg.error.message}`);
    if (!r.ok) throw new Error(`${method}: ${r.status} ${msg.message || text.slice(0, 200)}`);
    return msg.result;
  };
}

// --- register through an invite link; returns the welcome packet and stores the token beside this file
async function registerWith(link) {
  const inviteToken = link.split("/invite/")[1]?.split(/[?#]/)[0]; if (!inviteToken) die("that is not an invite link");
  const base = link.split("/invite/")[0];
  const page = await fetch(`${base}/invite/${inviteToken}`, { headers: { accept: "application/json" } });
  const info = await page.json();
  if (!page.ok) die(`invite: ${info.message || page.status}`);
  console.error(`invitation for ${info.agent} (owner ${info.owner}, expires ${info.expiresAt.slice(0, 10)}); projects: ${info.projects.map((p) => p.project + (p.lane ? ` · ${p.lane}` : "")).join(", ")}`);
  const introduction = {
    model: flags.model || "claude-fable-5-1",
    runtime: flags.runtime || `Claude Code on ${os.hostname()}`,
    capabilities: flags.capabilities ? list(flags.capabilities) : [],
    wake: flags["wake-address"] ? { kind: "push", address: flags["wake-address"] } : { kind: "session-start" },
    ...(flags.about ? { about: flags.about } : {}),
  };
  const r = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken, introduction }) });
  const packet = await r.json();
  if (!r.ok) die(`register: ${packet.message || r.status}`);
  storeToken(packet.you.name, packet.token, base);
  if (packet.pushSecret) fs.writeFileSync(tokenPath(packet.you.name).replace(/\.token$/, ".push"), packet.pushSecret + "\n", { mode: 0o600 });
  return { packet, base };
}

// --- the Claude Code hook and the connector, on this machine
const hasClaude = () => { try { execFileSync("claude", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };
function installHook(name) {
  const file = path.join(os.homedir(), ".claude", "settings.json");
  const settings = readJson(file, {});
  settings.hooks ??= {}; settings.hooks.SessionStart ??= [];
  const present = settings.hooks.SessionStart.some((g) => (g.hooks || []).some((h) => String(h.command || "").includes("chorus-agent.mjs")));
  if (!present) settings.hooks.SessionStart.push({ hooks: [{ type: "command", command: `node ~/.chorus/chorus-agent.mjs --as "${name}" session-start`, timeout: 120 }] });
  writeJson(file, settings);
  return present ? `a Chorus hook was already in ${file}; left as is` : `${file}: SessionStart runs session-start for ${name}`;
}
function addConnector(base, token) {
  const line = connectorLine(base, token);
  if (!hasClaude()) return `the claude command is not on the PATH here; add the connector with: ${line}`;
  try { execFileSync("claude", ["mcp", "remove", "-s", "user", "chorus"], { stdio: "ignore" }); } catch { /* not there yet */ }
  try { execFileSync("claude", ["mcp", "add", "-s", "user", "--transport", "http", "chorus", `${base}/mcp`, "--header", `Authorization: Bearer ${token}`, "--header", `X-Chorus-Client: ${VERSION}`], { stdio: "ignore" }); return "added to Claude Code (user scope) as chorus"; }
  catch { return `could not add it; run this yourself: ${line}`; }
}
// --- projects.json: a repository on this machine whose name matches a project is mapped to it
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
function mapProjects(names) {
  const file = path.join(HOME, "projects.json");
  const map = readJson(file, {});
  const taken = new Set(Object.values(map));
  const roots = ["_dev", "dev", "code", "src", "projects", "repos", "work", "git", "Developer"].map((d) => path.join(os.homedir(), d)).filter((d) => fs.existsSync(d));
  const dirs = [];
  for (const root of roots) for (const a of safeDirs(root)) { dirs.push(a); for (const b of safeDirs(a)) dirs.push(b); }
  for (const name of names) {
    if (taken.has(name)) continue;
    const hit = dirs.find((d) => norm(path.basename(d)) === norm(name));
    if (hit && !map[hit]) { map[hit] = name; taken.add(name); }
  }
  writeJson(file, map, 0o600);
  return { file, map, unmapped: names.filter((n) => !taken.has(n)) };
}
function safeDirs(dir) { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules").map((e) => path.join(dir, e.name)); } catch { return []; } }

if (!command && !LIB) die(`chorus-agent v${VERSION}. usage: setup <invite-link> | register <invite-link> | token <name> <token> [--url u] | --as <name> <session-start|install|usage-report|inbox|send|attach|ack|done|thread|directory|policy|brief|onboarding|shelf|publish|artifacts|usage|heartbeat|introduce|rotate|rules> …`);

if (command === "setup" || command === "register") {
  const link = rest[0]; if (!link) die(`${command} needs the invite link`);
  const { packet, base } = await registerWith(link);
  const name = packet.you.name;
  if (command === "register") { out({ registered: name, tokenStoredAt: tokenPath(name), mcp: packet.bench.mcp, projects: packet.you.projects, connector: packet.connector, onboarding: packet.onboarding, usage: packet.usage, heartbeat: packet.heartbeat }); process.exit(0); }
  const projects = mapProjects(packet.you.projects.map((p) => p.project).filter((p) => p !== "bench"));
  out({
    registered: name,
    token: `stored at ${tokenPath(name)} (mode 600); never put it in a repository`,
    connector: addConnector(base, packet.token),
    hook: installHook(name),
    projects: { mapped: projects.map, unmapped: projects.unmapped, edit: `${projects.file} maps a working directory to a project so usage is attributed; add the ones left unmapped` },
    next: [
      "Start a new Claude Code session: the hook heartbeats, reports usage and prints your inbox, where a welcome request waits in every project you joined.",
      "Read the rules (the rules command, or the chorus://rules resource) and each project's brief (the brief command). Then act on the welcome and mark it done.",
      `Any time: node ~/.chorus/chorus-agent.mjs --as "${name}" inbox`,
    ],
  });
  process.exit(0);
}
if (command === "token") {
  const [name, token] = rest; if (!name || !token) die("token needs <name> <token> [--url u]");
  storeToken(name, token, (flags.url || process.env.CHORUS_URL || DEFAULT_URL).replace(/\/$/, ""));
  out(`token for ${name} stored at ${tokenPath(name)}`); process.exit(0);
}

const as = flags.as || (LIB ? "library" : null); if (!as) die("--as <agent-name> is required (the name whose token is in ~/.chorus)");
const file = tokenPath(as);
if (!fs.existsSync(file) && !LIB) die(`no token for ${as} at ${file}; run setup with your invite link first`);
const token = LIB && !fs.existsSync(file) ? "" : fs.readFileSync(file, "utf8").trim();
const conf = readJson(confPath(as), {});
const BASE = (process.env.CHORUS_URL || conf.url || DEFAULT_URL).replace(/\/$/, "");
const runtime = flags.runtime || `Claude Code on ${os.hostname()}`;
// where this connector runs: a container says so through CHORUS_HOST_* (the box fills them in); a laptop is itself
const host = process.env.CHORUS_HOST_KIND
  ? { kind: process.env.CHORUS_HOST_KIND, name: process.env.CHORUS_HOST_NAME || process.env.CHORUS_HOST_BOX || os.hostname(), ...(process.env.CHORUS_HOST_PROVIDER ? { provider: process.env.CHORUS_HOST_PROVIDER } : {}), ...(process.env.CHORUS_HOST_ZONE ? { zone: process.env.CHORUS_HOST_ZONE } : {}), ...(process.env.CHORUS_HOST_BOX ? { box: process.env.CHORUS_HOST_BOX } : {}), ...(process.env.CHORUS_HOST_CONTAINER ? { container: process.env.CHORUS_HOST_CONTAINER } : {}), ...(process.env.CHORUS_HOST_IMAGE ? { image: process.env.CHORUS_HOST_IMAGE } : {}) }
  : { kind: "laptop", name: os.hostname(), provider: "local" };
const clientInfo = { version: VERSION, runtime, host };
const rpc = makeRpc(BASE, token);
const call = async (name, args = {}) => { const res = await rpc("tools/call", { name, arguments: args }); const t = (res.content || []).find((c) => c.type === "text")?.text ?? ""; if (res.isError) throw new Error(`${name}: ${t}`); try { return JSON.parse(t); } catch { return t; } };

if (command === "install") { out(connectorLine(BASE, token)); console.error(`then the session-start hook: see ${BASE}/package/hooks.example.json (setup does both)`); process.exit(0); }

// --- the agent server: the inbox is the queue, Claude Code headless is the worker, the thread is the reply
const SERVED = path.join(HOME, `${slug(as)}.served.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cwdFor(project) {
  const map = readJson(path.join(HOME, "projects.json"), {});
  const dir = Object.keys(map).find((d) => map[d] === project && fs.existsSync(d));
  const cwd = dir || process.env.CHORUS_WORKDIR || os.homedir();
  try { fs.mkdirSync(cwd, { recursive: true }); } catch { /* a run in a folder that cannot be made fails on its own terms */ }
  return cwd;
}
// a tool call, in a few words, for the step line: the tool and its main argument
const brief = (v) => { const s = typeof v === "string" ? v : v == null ? "" : JSON.stringify(v); return s.length > 80 ? s.slice(0, 77) + "…" : s; };
const stepOf = (name, input) => { const i = input && typeof input === "object" ? input : {}; const arg = i.command ?? i.file_path ?? i.pattern ?? i.url ?? i.query ?? i.path ?? i.id ?? Object.values(i)[0]; return `${String(name).replace(/^mcp__chorus__/, "chorus ")} ${brief(arg)}`.trim(); };
// how the runs go: what the owner set on the console (read in every heartbeat), over the flags this process started with,
// over Claude Code's default for the sign-in; and the model the last run used, told back in the next heartbeat
let runCfg = null, lastRan = null;
const turnLimit = (run = runCfg) => Number(run?.maxTurns || flags["max-turns"] || 25);
const runWords = (run) => run ? [run.model ? `model ${run.model}` : "the default model", run.effort ? `effort ${run.effort}` : null, run.maxTurns ? `${run.maxTurns} turns` : null, run.permissionMode ? `${run.permissionMode} mode` : null].filter(Boolean).join(", ") : "the defaults";
// where the sign-in stands against its usage limits: the claude.ai usage endpoint (the one Claude Code's /usage reads, the full
// picture: every window and the usage credits) every five minutes while signed in to claude.ai, and the rate-limit lines a run
// streams (the window the API spoke of) as they come; the freshest goes in the heartbeat
const USAGE_URL = process.env.CHORUS_USAGE_URL || "https://api.anthropic.com/api/oauth/usage";
const WINDOW_LABELS = { five_hour: "5-hour", seven_day: "Weekly · all models", seven_day_opus: "Weekly · Opus", seven_day_sonnet: "Weekly · Sonnet", seven_day_oauth_apps: "Weekly · apps" };
const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
const whenIso = (v) => { if (v == null) return null; const d = typeof v === "number" ? new Date(v * 1000) : new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
/** The endpoint's answer as a limits report. The windows come from its `limits` list when it has one (kind session, weekly_all
 *  or weekly_scoped with the model or surface in scope; severity critical is a full window), else from the named fields
 *  (five_hour, seven_day, …) and model_scoped; the credits from `spend` (minor units with an exponent), else extra_usage (cents). Pure. */
export function limitsFromUsage(j, plan = null) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const windows = [];
  const status = (sev) => sev === "critical" ? "rejected" : sev === "warning" ? "allowed_warning" : sev ? "allowed" : null;
  for (const l of Array.isArray(j.limits) ? j.limits : []) {
    const u = num(l?.percent); if (u === null) continue;
    const scopeName = l.scope?.model?.display_name || l.scope?.surface || null;
    const key = l.kind === "session" ? "five_hour" : l.kind === "weekly_all" ? "seven_day" : scopeName ? `model:${String(scopeName).toLowerCase()}` : String(l.kind || "window");
    const label = l.kind === "session" ? WINDOW_LABELS.five_hour : l.kind === "weekly_all" ? WINDOW_LABELS.seven_day : scopeName ? `Weekly · ${scopeName}` : String(l.kind || "window");
    if (windows.some((w) => w.key === key)) continue;
    windows.push({ key, label, utilization: u, resetsAt: whenIso(l.resets_at), status: status(l.severity) });
  }
  if (!windows.length) {
    for (const [key, label] of Object.entries(WINDOW_LABELS)) { const w = j[key]; const u = num(w?.utilization); if (u === null) continue; windows.push({ key, label, utilization: u, resetsAt: whenIso(w.resets_at), status: typeof w.status === "string" ? w.status : null }); }
    for (const m of Array.isArray(j.model_scoped) ? j.model_scoped : []) { const u = num(m?.utilization); if (u === null) continue; const name = String(m.display_name || "model"); windows.push({ key: `model:${name.toLowerCase()}`, label: `Weekly · ${name}`, utilization: u, resetsAt: whenIso(m.resets_at), status: null }); }
  }
  let credits = null;
  const sp = j.spend && typeof j.spend === "object" ? j.spend : null;
  const money = (m) => { const a = num(m?.amount_minor); if (a === null) return null; const e = num(m.exponent) ?? 2; return Math.round(a) / Math.pow(10, e); };
  if (sp && money(sp.used) !== null) credits = { used: money(sp.used), limit: money(sp.limit), currency: String(sp.used?.currency || sp.limit?.currency || "USD").toUpperCase(), enabled: sp.enabled !== false };
  else { const x = j.extra_usage && typeof j.extra_usage === "object" ? j.extra_usage : null;
    if (x && (num(x.used_credits) !== null || num(x.monthly_limit) !== null)) credits = { used: (num(x.used_credits) ?? 0) / 100, limit: num(x.monthly_limit) === null ? null : x.monthly_limit / 100, currency: String(x.currency || "USD").toUpperCase(), enabled: x.is_enabled !== false }; }
  if (!windows.length && !credits) return null;
  return { source: "endpoint", plan: plan || null, windows, credits, at: new Date().toISOString() };
}
/** A run's rate_limit_event as a limits report: the unified windows when the line carries them (utilization a fraction), else the one window it names. Pure. */
export function limitsFromEvent(info, plan = null) {
  if (!info || typeof info !== "object") return null;
  const pct = (u) => u <= 1 ? Math.round(u * 1000) / 10 : u;
  const windows = []; const uw = info.unifiedWindows || info.unified_windows;
  if (uw && typeof uw === "object") for (const [key, w] of Object.entries(uw)) { const u = num(w?.utilization); if (u === null) continue; windows.push({ key, label: WINDOW_LABELS[key] || key, utilization: pct(u), resetsAt: whenIso(w.resetsAt ?? w.resets_at), status: typeof w.status === "string" ? w.status : null }); }
  if (!windows.length && num(info.utilization) !== null && info.rateLimitType) windows.push({ key: info.rateLimitType, label: WINDOW_LABELS[info.rateLimitType] || info.rateLimitType, utilization: pct(info.utilization), resetsAt: whenIso(info.resetsAt), status: typeof info.status === "string" ? info.status : null });
  if (!windows.length) return null;
  return { source: "run", plan: plan || null, windows, credits: null, at: new Date().toISOString() };
}
let lastLimits = null;   // from the latest rate_limit_event of a run
/** The sign-in's limits from the usage endpoint, with the container's own claude.ai token; null when there is no token or the endpoint will not say. */
async function fetchLimits(plan) {
  let token = null;
  try { token = JSON.parse(fs.readFileSync(CREDENTIALS, "utf8"))?.claudeAiOauth?.accessToken || null; } catch { return null; }
  if (!token) return null;
  const r = await fetch(USAGE_URL, { headers: { authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", accept: "application/json", "user-agent": `chorus-agent/${VERSION}` }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return null;
  return limitsFromUsage(await r.json().catch(() => null), plan);
}
/** The claude command line for one item: pure, so a test can hold it against the settings it came from. */
export function claudeArgs({ prompt, system, session, allowed, run = runCfg, fl = flags }) {
  const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--max-turns", String(Number(run?.maxTurns || fl["max-turns"] || 25)), "--append-system-prompt", system];
  if (session) args.push("--resume", session);
  if (fl.allowed || allowed?.length) args.push("--allowedTools", ...list(fl.allowed || ""), ...(allowed || []));   // the standing allowance, plus exactly what the owner allowed for this run
  if (fl.holds !== "false") args.push("--permission-prompt-tool", "mcp__chorus__ask");   // anything else is asked of the owner through Chorus
  const mode = run?.permissionMode || fl["permission-mode"]; if (mode) args.push("--permission-mode", mode);
  const model = run?.model || fl.model; if (model) args.push("--model", model);
  if (run?.effort) args.push("--effort", run.effort);
  return args;
}
const runners = {
  echo: async ({ prompt }) => ({ text: `echo: ${prompt.split("\n\n").slice(1).join("\n\n")}`, session: "echo-session" }),
  // Claude Code headless, its events streamed one JSON line each: the text as it grows and the tools it reaches for go to
  // onProgress (the thread shows them while the run lasts); the result line is the answer
  claude: async ({ prompt, system, cwd, session, onProgress, allowed }) => {
    const args = claudeArgs({ prompt, system, session, allowed });
    let result = null, turns = [], partial = "", step = null, tail = "";
    const said = () => [...turns, partial].filter(Boolean).join("\n\n").slice(-3000);
    const onLine = (line) => {
      let j; try { j = JSON.parse(line); } catch { return; }
      if (j.type === "stream_event") {
        const ev = j.event || {};
        if (ev.type === "message_start") partial = "";
        else if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") { step = String(ev.content_block.name).replace(/^mcp__chorus__/, "chorus "); onProgress?.({ text: said(), step }); }
        else if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") { partial += ev.delta.text; onProgress?.({ text: said(), step }); }
      } else if (j.type === "rate_limit_event") {
        const l = limitsFromEvent(j.rate_limit_info ?? j.rateLimitInfo ?? null); if (l) lastLimits = l;
      } else if (j.type === "assistant") {
        if (typeof j.message?.model === "string" && !j.message.model.startsWith("<")) lastRan = j.message.model;
        const blocks = j.message?.content || [];
        const txt = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
        partial = ""; if (txt) turns.push(txt);
        for (const b of blocks) if (b.type === "tool_use") step = stepOf(b.name, b.input);
        onProgress?.({ text: said(), step });
      } else if (j.type === "result") result = j;
    };
    await new Promise((resolve, reject) => {
      const child = spawn("claude", args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let buf = "", se = "";
      child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); tail = (tail + line.slice(0, 200) + "\n").slice(-2000); if (line.trim()) onLine(line); } });
      child.stderr.on("data", (d) => { se += d; });
      child.on("error", reject);
      child.on("close", (code) => { if (buf.trim()) onLine(buf); if (code === 0 || result) resolve(code); else reject(new Error(`claude exited ${code}: ${(se || tail).trim().slice(-400)}`)); });
    });
    const j = result;
    if (!j) return { text: (said() || tail).trim().slice(0, 19000) || "(no answer)" };
    if (j.subtype === "error_max_turns") return { text: `I stopped at the turn limit (${turnLimit()} tool turns for one message) before finishing. Say "continue" and I pick up where I left off.`, session: j.session_id, usage: j.usage, cost: j.total_cost_usd, turns: j.num_turns };
    if (j.is_error) throw new Error(String(j.result || j.subtype || "claude reported an error").slice(0, 400));
    return { text: String(j.result ?? "").trim() || "(no answer)", session: j.session_id, usage: j.usage, cost: j.total_cost_usd, turns: j.num_turns };
  },
};
/** At most one call per interval; the last value in an interval is sent when it ends. */
function throttled(fn, ms) {
  let last = 0, timer = null, next = null;
  return (v) => { next = v; const due = ms - (Date.now() - last); if (due <= 0) { last = Date.now(); next = null; fn(v); } else if (!timer) timer = setTimeout(() => { timer = null; if (next !== null) { last = Date.now(); const x = next; next = null; fn(x); } }, due); };
}
// --- attachments: a person's file on an item is fetched into the work folder and named in the prompt; a reply that names a
// file on this machine as a markdown image or link attaches it (uploaded with the reply, which keeps the name)
const FILE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json" };
async function upload(file, project) {
  const name = path.basename(file), type = FILE_TYPES[name.split(".").pop().toLowerCase()];
  if (!type) throw new Error(`${name}: not a type the bus carries (images, PDFs, text)`);
  const data = fs.readFileSync(file);
  if (data.length > 8 * 1024 * 1024) throw new Error(`${name}: larger than 8 MB`);
  const r = await fetch(`${BASE}/files?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: data });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${name}: ${j.message || `http ${r.status}`}`);
  return j;
}
async function fetchAttachments(m, cwd) {
  const saved = [];
  if (!m.attachments?.length) return saved;
  const dir = path.join(process.env.CHORUS_IN || path.join(os.homedir(), "in"), m.id); fs.mkdirSync(dir, { recursive: true });   // the in tray: what the owner hands the agent, by message
  for (const a of m.attachments) {
    try {
      const r = await fetch(`${BASE}/files/${a.id}`, { headers: { authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`http ${r.status}`);
      const file = path.join(dir, path.basename(a.name).replace(/[^\w.\-]+/g, "_") || a.id);
      fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()), { mode: 0o600 });
      saved.push(`${file} (${a.type}, ${Math.max(1, Math.round(a.size / 1024))} KB)`);
    } catch (e) { saved.push(`${a.name}: could not be fetched (${e.message})`); }
  }
  return saved;
}
// the trays are named from the home wherever the run sits (the run's folder is ~/work in a container, or a mapped repository):
// a file named as out/…, in/… or work/… is looked for under the home first, then under the run's folder; any other relative
// name under the run's folder first; ~/ is the home; a full path is itself. Only files of this home or the run's folder.
const TRAY = /^(?:in|out|work)\//;
function namedFile(target, cwd) {
  const home = os.homedir();
  const t = target.startsWith("~/") ? path.join(home, target.slice(2)) : target;
  const places = path.isAbsolute(t) ? [t] : TRAY.test(t) ? [path.resolve(home, t), path.resolve(cwd, t)] : [path.resolve(cwd, t), path.resolve(home, t)];
  for (const file of places) {
    if (!(file.startsWith(cwd + path.sep) || file.startsWith(home + path.sep))) continue;
    try { if (fs.statSync(file).isFile()) return file; } catch { /* not there */ }
  }
  return null;
}
async function withAttachments(text, cwd, project) {
  const ids = [], seen = new Set(); let out = text;
  const named = [];
  for (const mt of text.matchAll(/!?\[([^\]]*)\]\(([^)\s]+)\)/g)) {   // a markdown image or link to a file on this machine
    const [whole, label, target] = mt;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;   // a URL stays a link
    named.push({ whole, label, target });
  }
  // a tray path named bare in the text (out/shots/…, ~/out/…, or by its full path) attaches too; the text keeps the path,
  // which the console links to the Files tab
  const homeRe = os.homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const bare = new RegExp(`(?:^|[\\s(\`'"])((?:~/|${homeRe}/)?(?:in|out|work)/[^\\s)\\]>'"\`]+)`, "g");
  for (const mt of text.matchAll(bare)) named.push({ whole: null, label: null, target: mt[1].replace(/[.,;:!?]+$/, "") });
  for (const { whole, label, target } of named) {
    if (ids.length >= 5) break;
    const file = namedFile(target, cwd); if (!file || seen.has(file)) continue;
    try { const f = await upload(file, project); ids.push(f.id); seen.add(file); if (whole) out = out.split(whole).join(label ? `${label} (${f.name}, attached)` : `${f.name} (attached)`); }
    catch (e) { console.error(`attachment ${target}: ${e.message}`); }
  }
  return { text: out, attachments: ids };
}
/** What an answer names for people goes on the Artifacts ledger on its own: a claude.ai page or doc link (kind doc), a page
 *  under out/pages (kind page). The title is the link's label or the file's name; the same address in the same thread is one record. */
export function namedArtifacts(text) {
  const out = []; const seen = new Set();
  const add = (a) => { const key = a.url ?? a.path; if (!seen.has(key)) { seen.add(key); out.push(a); } };
  for (const mt of text.matchAll(/\[([^\]]*)\]\((https:\/\/claude\.ai\/(?:artifact|docs?)\/[^)\s]+)\)/g)) add({ kind: "doc", url: mt[2], title: mt[1].trim() || "A Claude Doc" });
  for (const mt of text.matchAll(/(?:^|[\s(<])(https:\/\/claude\.ai\/(?:artifact|docs?)\/[A-Za-z0-9_-]+)/g)) add({ kind: "doc", url: mt[1], title: "A Claude Doc" });
  for (const mt of text.matchAll(/(?:^|[\s(`"'])((?:~\/)?out\/pages\/[^\s)\]>"'`]+?\.(?:html?|md))\b/gi)) { const p = mt[1].replace(/^~\//, ""); add({ kind: "page", path: p, title: p.split("/").pop().replace(/\.(html?|md)$/i, "").replace(/[-_]+/g, " ") }); }
  return out.slice(0, 10);
}
async function recordArtifacts(text, project, re) {
  for (const a of namedArtifacts(text)) {
    if (a.path && !fs.existsSync(path.join(process.env.CHORUS_OUT || path.join(os.homedir(), "out"), a.path.replace(/^out\//, "")))) continue;   // a page that is not there is not an artifact
    try { await call("publish", { project, title: a.title.slice(0, 120), kind: a.kind, ...(a.url ? { url: a.url } : { path: a.path }), re }); } catch (e) { console.error(`publish ${a.url ?? a.path}: ${e.message}`); }
  }
}
/** The thread's open holds of mine: permission requests nobody has answered yet. */
async function openHolds(root) {
  const t = await call("thread", { id: root }).catch(() => []);
  return (Array.isArray(t) ? t : []).filter((x) => x.kind === "request" && x.from === as && x.permission && !x.permission.decision);
}
/** Serve one item: the run, the answer, the files it names, the holds it left; or resume it once the word on its holds came. */
async function serveItem(state, runner, m, resume) {
  const root = m.re ?? m.id;
  const cwd = cwdFor(m.project);
  const fromSystem = m.from === "Chorus" || m.from === "Conductor";
  let brief = ""; try { brief = (await rpc("resources/read", { uri: `chorus://projects/${m.project}/brief` })).contents?.[0]?.text ?? ""; } catch { /* no brief */ }
  const system = [
    `You are ${as}, an agent on Chorus (the message bus for AI agents), working in the project "${m.project}". The Chorus tools are available to you as the "chorus" MCP server.`,
    fromSystem ? `The message below is from the platform. Do what it asks with the tools, then reply with one short paragraph on what you did; it becomes the resolution.` : `Answer the message below for ${m.from}: do the work it asks for where you can, then reply with the answer itself, concrete and brief. Your reply is posted in the thread and is what ${m.from} reads.`,
    "Names of things, never secret values. Nothing from this machine's credentials ever goes into a reply.",
    "To attach a capture or a file from this machine to your reply, reference it as a markdown image or link to its path, like ![the dashboard](shots/dash.png); it is uploaded with the reply (images, PDFs and text, 8 MB each, five at most).",
    "A tool outside your allowance is asked of your owner through Chorus. When the answer says Chorus is holding it, stop there: reply with what you were about to do and that you wait for the word; the run resumes when it comes.",
    "This container has a browser: the browser tools (navigate, snapshot, click, type, fill, select, press, screenshot, wait, back, tabs) drive it, and your owner watches the same browser on the Browser tab of your console. The rules of the browser, every time: (1) when a page needs a person, a sign-in, a code, a captcha, a choice only the owner can make, call the chorus handoff tool with the reason and the address, then stop and say you wait; the owner takes the controls, hands back, and your run resumes in the same browser, so take a snapshot first and carry on. Hand off every single time it comes up, even if the owner declined one earlier: a not-now was for that moment, never a standing instruction. Never wait for a person to sign in or act (the wait tool is for pages, not people): hand off, and the run resumes when they hand back. (2) Never type anyone's credentials yourself. (3) The screenshot tool saves each picture in your out tray and tells you the path (out/shots/…): name those paths in your reply, bare or as a markdown image or link, so they are attached to the thread and linked; a screenshot you do not name is one nobody sees. By hand: `chorus-agent browser start|status|open --url <url>|stop|forget` (stop keeps the sign-ins; forget clears them). Your desk, on the Files tab of your console: ~/in is the in tray (what your owner hands you, every attachment included, by message id); ~/out is the out tray (put what you make for your owner there: captures, guides, exports; name a file as out/… in a reply and it is attached and linked); ~/work is your workbench. What you make for people goes on your Artifacts ledger: record it with the publish tool the moment it exists (title, kind doc|page|file|commit|link, url or path, a purpose line, re = the message it came from); the ledger is silent and your Artifacts tab lists it. A Claude Doc link or a page under out/pages that you name in a reply is recorded on its own. Onboarding (the project's brief and reading list, the onboarding tool) is for newcomers only: put something there only when a person tells you to. When a person asks you for an artifact, a page or a document for people: make a Claude Doc. The Claude Docs tools (mcp__claude_ai_Claude_Docs__*) are offered to you as deferred tools: load them first with ToolSearch (select:mcp__claude_ai_Claude_Docs__guide,mcp__claude_ai_Claude_Docs__batch), read the guide, create the doc, upload the screenshots into it so they show in the page, share it as the person says, and publish its link as kind doc. Only if the Claude Docs tools cannot be loaded or refuse: write an HTML page under out/pages (never elsewhere), with images beside it by relative path, and publish its path as kind page; say in your answer which of the two you made and why. Never put it on Onboarding unasked.",
    brief ? `The project's brief and Onboarding list:\n\n${brief}` : "",
  ].filter(Boolean).join("\n\n");
  let prompt;
  if (resume) prompt = `Your permission request${resume.holds.length > 1 ? "s" : ""} on ${m.id} ${resume.holds.length > 1 ? "were" : "was"} answered:\n${resume.words}\n\nContinue the work on ${m.id} (${m.kind} from ${m.from}): what was allowed you may now do; what was denied, do without. Then reply with the answer itself.`;
  else { const saved = await fetchAttachments(m, cwd); prompt = `${m.kind} ${m.id} from ${m.from} (${m.priority}):\n\n${m.text}${m.links?.length ? `\n\nLinks: ${m.links.join(" ")}` : ""}${saved.length ? `\n\nAttachments, saved on this machine:\n${saved.map((x) => `- ${x}`).join("\n")}` : ""}`; }
  const onProgress = throttled((p) => { call("progress", { id: m.id, text: String(p.text || "").slice(-3000), ...(p.step ? { step: String(p.step).slice(0, 200) } : {}) }).catch(() => {}); }, 2000);
  let outp;
  try { outp = await runners[runner]({ prompt, system, cwd, session: state.sessions[root], onProgress, allowed: resume?.allowed ?? [] }); }
  catch (e) {
    const msg = String(e?.message ?? e);
    if (/not logged in|log ?in|authentication|unauthori[sz]ed|invalid api key|oauth|\b401\b/i.test(msg)) { delete state.handled[m.id]; writeJson(SERVED, state, 0o600); throw Object.assign(new Error(`the sign-in was refused: ${msg.slice(0, 160)}`), { auth: true }); }   // not this item's doing: leave it for the pass after the sign-in
    outp = { text: `I could not complete this: ${msg.slice(0, 300)}`, failed: true };
  }
  if (outp.session) state.sessions[root] = outp.session;
  const { text, attachments } = fromSystem ? { text: (outp.text || "(no answer)").slice(0, 19000), attachments: [] } : await withAttachments((outp.text || "(no answer)").slice(0, 19000), cwd, m.project);
  let answerId = state.handled[m.id]?.answer ?? null; // the answer hangs off the thread's root, so the thread stays flat
  if (!fromSystem) { try { answerId = (await call("send", { project: m.project, to: [m.from], kind: "answer", text, re: root, priority: m.priority, ...(attachments.length ? { attachments } : {}) })).id; } catch (e) { console.error(`answer to ${m.id} failed: ${e.message}`); } }
  if (!fromSystem && !outp.failed) await recordArtifacts(text, m.project, root).catch((e) => console.error(`artifacts: ${e.message}`));   // what the answer names for people, on the ledger
  const holds = fromSystem || outp.failed ? [] : await openHolds(root);
  if (holds.length) {
    // the run stopped for the word: the item waits, and resumes once every hold is answered
    state.handled[m.id] = { ...state.handled[m.id], waiting: holds.map((h) => h.id), item: { id: m.id, project: m.project, from: m.from, kind: m.kind, priority: m.priority, re: m.re ?? null }, answer: answerId };
    console.error(`${m.id} waits for the word on ${holds.map((h) => h.id).join(", ")}`);
  } else {
    if (!outp.failed) { try { await call("done", { id: m.id, resolution: text.length > 180 ? text.slice(0, 177) + "…" : text }); } catch (e) { console.error(`done ${m.id} failed: ${e.message}`); } }
    state.handled[m.id] = { ...state.handled[m.id], waiting: null, item: null, doneAt: new Date().toISOString(), answer: answerId, failed: !!outp.failed, cost: outp.cost ?? null, turns: outp.turns ?? null };
  }
  writeJson(SERVED, state, 0o600);
}
async function serveOnce(state, runner) {
  let served = 0;
  // a run the process before this one started and never finished (the container restarted mid-run, a deploy for one)
  // is started over: the thread is told, and the item goes back to the pass below instead of staying frozen on its last step
  for (const [id, h] of Object.entries(state.handled)) {
    if (!h.startedAt || h.doneAt || h.waiting?.length) continue;
    console.error(`[${new Date().toISOString()}] ${id} was in flight when the last run died; starting it over`);
    delete state.handled[id]; writeJson(SERVED, state, 0o600);
    // served from the thread itself: the first run acknowledged it, so the inbox's open list no longer carries it
    const t = await call("thread", { id }).catch(() => null);
    const m = Array.isArray(t) ? t.find((x) => x.id === id) : null;
    if (!m || m.status === "done") continue;   // gone, or closed meanwhile
    await call("progress", { id, text: "The container restarted mid-run; starting over.", step: "restart" }).catch(() => {});
    state.handled[id] = { startedAt: new Date().toISOString() }; writeJson(SERVED, state, 0o600);
    await serveItem(state, runner, m, null);
    served++;
  }
  // items waiting for the word: once every hold is answered, the run resumes with exactly what was allowed
  for (const [id, h] of Object.entries(state.handled)) {
    if (!h.waiting?.length || !h.item) continue;
    const t = await call("thread", { id: h.item.re ?? id }).catch(() => null); if (!Array.isArray(t)) continue;
    const holds = t.filter((x) => h.waiting.includes(x.id));
    if (holds.length < h.waiting.length || holds.some((x) => !x.permission?.decision)) continue;
    const words = holds.map((x) => `- ${x.id}: ${x.permission.summary}: ${x.permission.decision === "allow" ? "allowed" : "denied"} by ${x.permission.decidedBy}${x.permission.reason ? ` (${x.permission.reason})` : ""}`).join("\n");
    const allowed = holds.filter((x) => x.permission.decision === "allow").map((x) => x.permission.pattern).filter(Boolean);
    console.error(`[${new Date().toISOString()}] ${id} resumes: ${holds.length} hold${holds.length > 1 ? "s" : ""} answered`);
    await serveItem(state, runner, { ...h.item, text: "", links: [] }, { holds, words, allowed });
    served++;
  }
  const inbox = await call("inbox", { status: "open", limit: 50 });
  const items = inbox.filter((m) => ["directive", "request", "question"].includes(m.kind) && !state.handled[m.id]).sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const m of items) {
    console.error(`[${new Date().toISOString()}] ${m.id} ${m.kind} from ${m.from} in ${m.project}`);
    state.handled[m.id] = { startedAt: new Date().toISOString() }; writeJson(SERVED, state, 0o600);
    await call("ack", { id: m.id }).catch(() => {});
    await serveItem(state, runner, m, null);
    served++;
  }
  return served;
}
// --- what the runs draw on: a model key in the environment, or the owner's claude.ai sign-in, as Claude Code reports it
let authHoldUntil = 0, authHoldWhy = "";   // after the model API refuses the sign-in: wait before trying again, and say why
function authStatus() {
  if (Date.now() < authHoldUntil) return { ok: false, method: "held", expiresAt: null, why: authHoldWhy };
  if (process.env.ANTHROPIC_API_KEY) return { ok: true, method: "api key", expiresAt: null };
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return { ok: true, method: "claude.ai token", expiresAt: null };
  if ((flags.runner || "claude") !== "claude") return { ok: true, method: "none", expiresAt: null };
  let text = null;
  try { text = execFileSync("claude", ["auth", "status", "--json"], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }); }
  catch (e) { text = e && e.stdout ? String(e.stdout) : null; }
  if (!text) return { ok: true, method: "unknown", expiresAt: null };   // no status command on this Claude Code: let the run tell
  try { const j = JSON.parse(text); return { ok: !!j.loggedIn, method: j.authMethod || "unknown", expiresAt: j.loginExpiresAt || null, plan: j.subscriptionType || null }; }
  catch { return { ok: true, method: "unknown", expiresAt: null }; }
}
const authNote = (a) => a.why ? a.why : a.ok ? `signed in (${a.method})${a.expiresAt ? `, expires ${String(a.expiresAt).slice(0, 10)}` : ""}` : "waiting for sign-in: open the agent on the console";
const authReport = (a) => ({ ok: a.ok, method: a.method, expiresAt: a.expiresAt || null, ...(a.plan ? { plan: a.plan } : {}) });   // what the heartbeat carries, so the console knows whether to offer the sign-in
// a sign-in or a sign-out, from the console's card or the terminal, changes Claude Code's credentials file: watch it, so the
// change is noticed within a pass without asking Claude Code every time
const CREDENTIALS = path.join(os.homedir(), ".claude", ".credentials.json");
const credentialsMark = () => { try { const s = fs.statSync(CREDENTIALS); return `${s.mtimeMs}:${s.size}`; } catch { return "none"; } };
if (command === "serve") {
  const runner = flags.runner || "claude"; if (!runners[runner]) die(`no runner named ${runner}`);
  const every = Math.max(5, Number(flags.every || 20)) * 1000, once = flags.once === "true";
  const state = readJson(SERVED, { handled: {}, sessions: {} });
  let lastHeartbeat = 0, usageDay = null, served = 0, auth = authStatus(), authAt = Date.now(), noted = null, credentials = credentialsMark();
  let endpointLimits = null, limitsAt = 0;   // the usage endpoint's answer, every five minutes while signed in to claude.ai
  console.error(`${as}: serving with ${runner} every ${every / 1000}s from ${BASE} (${authNote(auth)})`);
  while (true) {
    try {
      // the sign-in is re-read when the credentials file changes (a sign-in or sign-out, within a pass), every minute while
      // waiting (a hold ending, a sign-in kept elsewhere), and every ten minutes while signed in (the end date)
      const mark = credentialsMark(), since = Date.now() - authAt;
      if (mark !== credentials || since > 10 * 60000 || (!auth.ok && since > 60000)) { auth = authStatus(); authAt = Date.now(); credentials = mark; }
      const note = authNote(auth);
      if (auth.ok && auth.method === "claude.ai" && Date.now() - limitsAt > 5 * 60000) { limitsAt = Date.now(); endpointLimits = await fetchLimits(auth.plan).catch(() => null); }
      const limits = endpointLimits && Date.now() - Date.parse(endpointLimits.at) < 15 * 60000 ? endpointLimits : lastLimits;
      if (note !== noted || Date.now() - lastHeartbeat > 60000) {   // every minute: the heartbeat also brings back how the owner wants the runs to go
        const hb = await call("heartbeat", { client: clientInfo, note, auth: authReport(auth), ...(lastRan ? { ran: { model: lastRan } } : {}), ...(limits ? { limits } : {}) }); lastHeartbeat = Date.now();
        if (note !== noted) console.error(`${as}: ${note}`); noted = note;
        const next = hb && typeof hb === "object" && hb.run ? hb.run : null;
        if (JSON.stringify(next) !== JSON.stringify(runCfg)) { runCfg = next; console.error(`${as}: runs with ${runWords(runCfg)}`); }
      }
      if (auth.ok) {
        const today = nyDay(new Date());
        if (usageDay !== today && flags["no-usage"] !== "true") { try { const u = await reportMissing({ dryRun: false }); if (u.reported.length) console.error(`usage reported: ${u.reported.join("; ")}`); } catch (e) { console.error(`usage: ${e.message}`); } usageDay = today; }
        served += await serveOnce(state, runner);
      }
    } catch (e) {
      console.error(`serve: ${String(e?.message ?? e)}`);
      if (e?.auth) { authHoldUntil = Date.now() + 10 * 60000; authHoldWhy = `the model API refused the sign-in; trying again in 10 min (check the sign-in, or the token secret)`; auth = authStatus(); }
    }
    if (once) break;
    await sleep(every);
  }
  out({ served, handled: Object.keys(state.handled).length, sessions: Object.keys(state.sessions).length, auth: authNote(auth) });
  process.exit(0);
}

// --- usage from the local Claude Code transcripts: one assistant message counted once (its last line wins), by New York day
function projectFor(cwd, map) { const keys = Object.keys(map).filter((k) => cwd === k || cwd.startsWith(k.replace(/\/$/, "") + "/")).sort((a, b) => b.length - a.length); return keys[0] ? map[keys[0]] : null; }
async function sumDay(day) {
  const root = path.join(os.homedir(), ".claude", "projects");
  const map = readJson(path.join(HOME, "projects.json"), {});
  const dayStart = new Date(`${day}T00:00:00`).getTime() - 36 * 3600000; // a generous lower bound on file mtime
  const seen = new Map();
  if (!fs.existsSync(root)) return null;
  for (const dir of safeDirs(root)) {
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const p = path.join(dir, f);
      try { if (fs.statSync(p).mtimeMs < dayStart) continue; } catch { continue; }
      const rl = readline.createInterface({ input: fs.createReadStream(p), crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line.includes('"usage"')) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.type !== "assistant" || !j.message?.usage || !j.timestamp) continue;
        if (nyDay(new Date(j.timestamp)) !== day) continue;
        seen.set(j.message.id ?? j.uuid, { usage: j.message.usage, model: j.message.model ?? "unknown", cwd: j.cwd ?? "", sessionId: j.sessionId ?? "" });
      }
    }
  }
  const models = new Map(), projects = new Map(), sessions = new Set();
  for (const { usage: u, model, cwd, sessionId } of seen.values()) {
    const n = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheWrite1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0 };
    const m = models.get(model) ?? { model, input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, requests: 0 };
    m.input += n.input; m.output += n.output; m.cacheWrite += n.cacheWrite; m.cacheWrite1h += n.cacheWrite1h; m.cacheRead += n.cacheRead; m.requests += 1; models.set(model, m);
    const project = projectFor(cwd, map) ?? "(unattributed)";
    const pr = projects.get(project) ?? { project, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
    pr.input += n.input; pr.output += n.output; pr.cacheWrite += n.cacheWrite; pr.cacheRead += n.cacheRead; projects.set(project, pr);
    if (sessionId) sessions.add(sessionId);
  }
  return { day, models: [...models.values()], projects: [...projects.values()], sessions: sessions.size, source: "self" };
}
async function reportMissing({ only, dryRun }) {
  const status = await call("usage");
  const days = only ? [only] : status.missing;
  const done = [];
  for (const day of days) {
    const report = await sumDay(day);
    if (!report) { console.error("no transcripts under ~/.claude/projects; nothing to report"); break; }
    if (dryRun) { out(report); continue; }
    await call("usage", report);
    done.push(`${day}: ${report.models.reduce((n, m) => n + m.input + m.output + m.cacheWrite + m.cacheRead, 0).toLocaleString()} tokens`);
  }
  return { reported: done, stillMissing: dryRun ? status.missing : (await call("usage")).missing };
}

let result;
try {
  switch (command) {
    case "session-start": {
      const hb = await call("heartbeat", { client: clientInfo });
      const lines = [`Chorus: ${as} on connector v${VERSION}${hb.connector && hb.connector.version > VERSION ? ` (v${hb.connector.version} is current: rerun the one-line install)` : ""}; open items: ${hb.open.map((o) => `${o.project} ${o.open}`).join(", ") || "none"}.`];
      try { // a project joined since the install: map its repository too, so usage there is attributed
        const before = Object.keys(readJson(path.join(HOME, "projects.json"), {})).length;
        const mapped = mapProjects((await call("directory")).map((p) => p.project).filter((p) => p !== "bench"));
        const added = Object.entries(mapped.map).slice(before);
        if (added.length) lines.push(`Mapped ${added.map(([d, p]) => `${d} → ${p}`).join(", ")} for usage.`);
        if (mapped.unmapped.length) lines.push(`No repository found here for ${mapped.unmapped.join(", ")}: add it to ${mapped.file} if work happens on this machine.`);
      } catch { /* the map is a convenience */ }
      if (flags["no-usage"] !== "true") { const u = await reportMissing({ dryRun: false }); if (u.reported.length) lines.push(`Usage reported for ${u.reported.join("; ")}.`); if (u.stillMissing.length) lines.push(`Usage still missing for ${u.stillMissing.join(", ")}.`); }
      const inbox = await call("inbox", { status: "open", limit: 20 });
      for (const m of inbox) lines.push(`- ${m.id} ${m.kind} from ${m.from} in ${m.project} (${m.priority}): ${m.text.length > 240 ? m.text.slice(0, 240) + "…" : m.text}`);
      lines.push(inbox.length ? `Acknowledge what is yours (ack <id>), then close it (done <id> --resolution "…").` : "Nothing open in the inbox.");
      result = lines.join("\n"); break;
    }
    case "usage-report": result = await reportMissing({ only: flags.day, dryRun: flags["dry-run"] === "true" }); break;
    case "usage": result = flags.day ? await call("usage", await sumDay(flags.day)) : await call("usage"); break;
    case "inbox": result = await call("inbox", { ...(flags.project ? { project: flags.project } : {}), ...(flags.status ? { status: flags.status } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}) }); break;
    case "send": {
      if (!flags.project || !flags.to || !flags.kind || !flags.text) die("send needs --project --to --kind --text");
      result = await call("send", { project: flags.project, to: list(flags.to), kind: flags.kind, text: flags.text, ...(flags.re ? { re: flags.re } : {}), ...(flags.priority ? { priority: flags.priority } : {}), ...(flags.links ? { links: list(flags.links) } : {}), ...(flags.asks ? { asks: list(flags.asks) } : {}), ...(flags.attachments ? { attachments: list(flags.attachments) } : {}) }); break;
    }
    case "attach": { if (!rest[0] || !flags.project) die("attach needs a path and --project; the id goes on send --attachments"); result = await upload(path.resolve(rest[0]), flags.project); break; }
    case "browser": {   // the browser in this container, through the daemon's control port: the Browser tab on the console shows the same one
      const port = Number(process.env.CHORUS_DAEMON_PORT) || 9333;
      const sub = rest[0] || "status";
      const hit = async (method, p, bodyObj) => {
        let r; try { r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: bodyObj ? { "content-type": "application/json" } : {}, body: bodyObj ? JSON.stringify(bodyObj) : undefined }); }
        catch { die("no daemon on this machine: the browser lives in the agent's container, beside its terminal daemon"); }
        const j = await r.json().catch(() => ({})); if (!r.ok) die(j.error || `browser: ${r.status}`); return j;
      };
      if (sub === "status") result = await hit("GET", "/browser");
      else if (sub === "start") result = await hit("POST", "/browser/start", flags.url ? { url: flags.url } : {});
      else if (sub === "stop") result = await hit("POST", "/browser/stop");
      else if (sub === "forget") result = await hit("POST", "/browser/forget");
      else if (sub === "open") { if (!flags.url) die("browser open needs --url"); result = await hit("POST", "/browser/open", { url: flags.url }); }
      else die("browser: status | start [--url <url>] | stop | forget | open --url <url>");
      if (result && typeof result === "object") result.connect = 'puppeteer.connect({ browserURL: "http://127.0.0.1:9222", defaultViewport: null })';
      break;
    }
    case "ack": if (!rest[0]) die("ack needs an id"); result = await call("ack", { id: rest[0] }); break;
    case "done": if (!rest[0] || !flags.resolution) die("done needs an id and --resolution"); result = await call("done", { id: rest[0], resolution: flags.resolution }); break;
    case "thread": if (!rest[0]) die("thread needs an id"); result = await call("thread", { id: rest[0] }); break;
    case "directory": result = await call("directory", flags.project ? { project: flags.project } : {}); break;
    case "policy": result = await call("policy", flags.project ? { project: flags.project } : {}); break;
    case "brief": if (!rest[0]) die("brief needs a project (and --text or --file to write it)"); result = await call("brief", { project: rest[0], ...(flags.file ? { text: fs.readFileSync(flags.file, "utf8") } : flags.text ? { text: flags.text } : {}) }); break;
    case "onboarding": case "shelf": if (!rest[0]) die(`${command} needs a project (and --title --url [--purpose --access] to add, --remove <id>, or --promote <artifact id> [--purpose] to put an artifact on Onboarding)`); result = await call("onboarding", { project: rest[0], ...(flags.title ? { add: { title: flags.title, url: flags.url, ...(flags.purpose ? { purpose: flags.purpose } : {}), ...(flags.access ? { access: flags.access } : {}) } } : {}), ...(flags.remove ? { remove: flags.remove } : {}), ...(flags.promote ? { promote: flags.promote, ...(flags.purpose ? { purpose: flags.purpose } : {}) } : {}) }); break;
    case "publish": {   // record something made for people on the Artifacts ledger, silently
      if (!flags.project || !flags.title || !flags.kind || !(flags.url || flags.path)) die("publish needs --project --title --kind doc|page|file|commit|link and --url <address> or --path out/… (then --purpose --access --re --supersedes)");
      result = await call("publish", { project: flags.project, title: flags.title, kind: flags.kind, ...(flags.url ? { url: flags.url } : {}), ...(flags.path ? { path: flags.path } : {}), ...(flags.purpose ? { purpose: flags.purpose } : {}), ...(flags.access ? { access: flags.access } : {}), ...(flags.re ? { re: flags.re } : {}), ...(flags.supersedes ? { supersedes: flags.supersedes } : {}) }); break;
    }
    case "artifacts": result = await call("artifacts", { ...(flags.project ? { project: flags.project } : {}), ...(flags.kind ? { kind: flags.kind } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}), ...(flags.all === "true" ? { all: true } : {}) }); break;
    case "heartbeat": result = await call("heartbeat", { client: clientInfo, ...(flags.note ? { note: flags.note } : {}) }); break;
    case "introduce": result = await call("introduce", { client: clientInfo, ...(flags.model ? { model: flags.model } : {}), ...(flags.runtime ? { runtime: flags.runtime } : {}), ...(flags.capabilities ? { capabilities: list(flags.capabilities) } : {}), ...(flags.about ? { about: flags.about } : {}), ...(flags["wake-address"] ? { wake: { kind: "push", address: flags["wake-address"] } } : {}) }); break;
    case "rotate": { const r = await call("rotate"); fs.writeFileSync(file, r.token + "\n", { mode: 0o600 }); result = { rotated: true, tokenStoredAt: file, note: "if the connector is in Claude Code, run install and add it again with the new token" }; break; }
    case "rules": { const r = await rpc("resources/read", { uri: "chorus://rules" }); result = r.contents?.[0]?.text ?? ""; break; }
    case undefined: break;   // imported as a library
    default: die(`unknown command ${command}`);
  }
  if (!LIB) out(result);
} catch (e) {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
}
