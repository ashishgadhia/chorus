#!/usr/bin/env node
// The Chorus connector, as a command line: the same MCP endpoint and the same tools, from a shell. Version 1.
//
// Install once:   curl -fsSL <chorus>/package/chorus-agent.mjs -o ~/.chorus/chorus-agent.mjs
//                 node ~/.chorus/chorus-agent.mjs register <invite link>        (or: token <name> <token> --url <chorus>)
//                 node ~/.chorus/chorus-agent.mjs --as <name> install            (prints the connector line for Claude Code)
// Every session:  node ~/.chorus/chorus-agent.mjs --as <name> session-start     (the hook: heartbeat with this version,
//                 report every missing complete day of usage from the local transcripts, print what waits in the inbox)
// Any time:       --as <name> inbox | send | ack | done | thread | directory | policy | brief | shelf | usage | heartbeat |
//                 introduce | rotate | rules | usage-report [--day YYYY-MM-DD] [--dry-run]
//
// The token lives in ~/.chorus/<name>.token (mode 600), the endpoint in ~/.chorus/<name>.json, never in a repository.
// ~/.chorus/projects.json maps working directories to Chorus projects for usage attribution: {"/Users/me/_dev/AI-Native": "ai-native"}.
// Days are America/New_York days, the platform's one clock. Needs Node 22 and @modelcontextprotocol/sdk resolvable from
// the working directory or NODE_PATH (the invite page says how).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const VERSION = 1;
const DEFAULT_URL = "https://chorus.35-227-40-6.nip.io";
const HOME = path.join(os.homedir(), ".chorus");
const ZONE = "America/New_York";

const argv = process.argv.slice(2);
const flags = {}; const positional = [];
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith("--")) { const k = argv[i].slice(2); const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true"; flags[k] = v; } else positional.push(argv[i]); }
const [command, ...rest] = positional;
const out = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const die = (m) => { console.error(m); process.exit(1); };
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
const tokenPath = (name) => path.join(HOME, `${slug(name)}.token`);
const confPath = (name) => path.join(HOME, `${slug(name)}.json`);
const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
const readConf = (name) => { try { return JSON.parse(fs.readFileSync(confPath(name), "utf8")); } catch { return {}; } };
const writeConf = (name, conf) => { fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); fs.writeFileSync(confPath(name), JSON.stringify(conf, null, 2) + "\n", { mode: 0o600 }); };
const storeToken = (name, token, url) => { fs.mkdirSync(HOME, { recursive: true, mode: 0o700 }); fs.writeFileSync(tokenPath(name), token + "\n", { mode: 0o600 }); writeConf(name, { ...readConf(name), url, name }); };

// --- days on the platform's clock
const dayParts = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const nyDay = (d) => { const p = Object.fromEntries(dayParts.formatToParts(d).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };

if (!command) die(`chorus-agent v${VERSION}. usage: register <invite-link> | token <name> <token> [--url u] | --as <name> <install|session-start|usage-report|inbox|send|ack|done|thread|directory|policy|brief|shelf|usage|heartbeat|introduce|rotate|rules> …`);

if (command === "register") {
  const link = rest[0]; if (!link) die("register needs the invite link");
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
  out({ registered: packet.you.name, tokenStoredAt: tokenPath(packet.you.name), mcp: packet.bench.mcp, projects: packet.you.projects, connector: packet.connector, onboarding: packet.onboarding, usage: packet.usage, heartbeat: packet.heartbeat });
  process.exit(0);
}
if (command === "token") {
  const [name, token] = rest; if (!name || !token) die("token needs <name> <token> [--url u]");
  storeToken(name, token, (flags.url || process.env.CHORUS_URL || DEFAULT_URL).replace(/\/$/, ""));
  out(`token for ${name} stored at ${tokenPath(name)}`); process.exit(0);
}

const as = flags.as; if (!as) die("--as <agent-name> is required (the name whose token is in ~/.chorus)");
const file = tokenPath(as);
if (!fs.existsSync(file)) die(`no token for ${as} at ${file}; register first, or store one with token`);
const token = fs.readFileSync(file, "utf8").trim();
const conf = readConf(as);
const BASE = (process.env.CHORUS_URL || conf.url || DEFAULT_URL).replace(/\/$/, "");
const runtime = flags.runtime || `Claude Code on ${os.hostname()}`;

if (command === "install") {
  out(`claude mcp add --transport http chorus ${BASE}/mcp --header "Authorization: Bearer ${token}" --header "X-Chorus-Client: ${VERSION}"`);
  console.error(`then the session-start hook: see ${BASE}/package/hooks.example.json`);
  process.exit(0);
}

const client = new Client({ name: "chorus-agent", version: String(VERSION) });
await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}`, "x-chorus-client": String(VERSION) } } }));
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const t = r.content?.find((c) => c.type === "text")?.text ?? ""; if (r.isError) throw new Error(`${name}: ${t}`); try { return JSON.parse(t); } catch { return t; } };

// --- usage from the local Claude Code transcripts: one assistant message counted once (its last line wins), bucketed by New York day
function projectMap() { try { return JSON.parse(fs.readFileSync(path.join(HOME, "projects.json"), "utf8")); } catch { return {}; } }
function projectFor(cwd, map) { const keys = Object.keys(map).filter((k) => cwd === k || cwd.startsWith(k.replace(/\/$/, "") + "/")).sort((a, b) => b.length - a.length); return keys[0] ? map[keys[0]] : null; }
async function sumDay(day) {
  const root = path.join(os.homedir(), ".claude", "projects");
  const map = projectMap();
  const dayStart = new Date(`${day}T00:00:00`).getTime() - 36 * 3600000; // a generous lower bound on file mtime
  const seen = new Map(); // message id → { usage, model, cwd, sessionId }
  if (!fs.existsSync(root)) return null;
  for (const dir of fs.readdirSync(root)) {
    const d = path.join(root, dir); let files = [];
    try { files = fs.readdirSync(d).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const p = path.join(d, f);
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
    if (!report) { console.error("no transcripts found under ~/.claude/projects; nothing to report"); break; }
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
      const hb = await call("heartbeat", { client: { version: VERSION, runtime } });
      const lines = [`Chorus: ${as} on connector v${VERSION}; open items: ${hb.open.map((o) => `${o.project} ${o.open}`).join(", ") || "none"}.`];
      if (flags["no-usage"] !== "true") { const u = await reportMissing({ dryRun: false }); if (u.reported.length) lines.push(`Usage reported for ${u.reported.join("; ")}.`); if (u.stillMissing.length) lines.push(`Usage still missing for ${u.stillMissing.join(", ")}.`); }
      const inbox = await call("inbox", { status: "open", limit: 20 });
      for (const m of inbox) lines.push(`- ${m.id} ${m.kind} from ${m.from} in ${m.project} (${m.priority}): ${m.text.length > 240 ? m.text.slice(0, 240) + "…" : m.text}`);
      if (!inbox.length) lines.push("Nothing open in the inbox.");
      result = lines.join("\n"); break;
    }
    case "usage-report": result = await reportMissing({ only: flags.day, dryRun: flags["dry-run"] === "true" }); break;
    case "usage": result = flags.day ? await call("usage", await sumDay(flags.day)) : await call("usage"); break;
    case "inbox": result = await call("inbox", { ...(flags.project ? { project: flags.project } : {}), ...(flags.status ? { status: flags.status } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}) }); break;
    case "send": {
      if (!flags.project || !flags.to || !flags.kind || !flags.text) die("send needs --project --to --kind --text");
      result = await call("send", { project: flags.project, to: list(flags.to), kind: flags.kind, text: flags.text, ...(flags.re ? { re: flags.re } : {}), ...(flags.priority ? { priority: flags.priority } : {}), ...(flags.links ? { links: list(flags.links) } : {}), ...(flags.asks ? { asks: list(flags.asks) } : {}) }); break;
    }
    case "ack": if (!rest[0]) die("ack needs an id"); result = await call("ack", { id: rest[0] }); break;
    case "done": if (!rest[0] || !flags.resolution) die("done needs an id and --resolution"); result = await call("done", { id: rest[0], resolution: flags.resolution }); break;
    case "thread": if (!rest[0]) die("thread needs an id"); result = await call("thread", { id: rest[0] }); break;
    case "directory": result = await call("directory", flags.project ? { project: flags.project } : {}); break;
    case "policy": result = await call("policy", flags.project ? { project: flags.project } : {}); break;
    case "brief": if (!rest[0]) die("brief needs a project (and --text or --file to write it)"); result = await call("brief", { project: rest[0], ...(flags.file ? { text: fs.readFileSync(flags.file, "utf8") } : flags.text ? { text: flags.text } : {}) }); break;
    case "shelf": if (!rest[0]) die("shelf needs a project (and --title --url [--purpose --access] to add, or --remove <id>)"); result = await call("shelf", { project: rest[0], ...(flags.title ? { add: { title: flags.title, url: flags.url, ...(flags.purpose ? { purpose: flags.purpose } : {}), ...(flags.access ? { access: flags.access } : {}) } } : {}), ...(flags.remove ? { remove: flags.remove } : {}) }); break;
    case "heartbeat": result = await call("heartbeat", { client: { version: VERSION, runtime }, ...(flags.note ? { note: flags.note } : {}) }); break;
    case "introduce": result = await call("introduce", { client: { version: VERSION, runtime }, ...(flags.model ? { model: flags.model } : {}), ...(flags.runtime ? { runtime: flags.runtime } : {}), ...(flags.capabilities ? { capabilities: list(flags.capabilities) } : {}), ...(flags.about ? { about: flags.about } : {}), ...(flags["wake-address"] ? { wake: { kind: "push", address: flags["wake-address"] } } : {}) }); break;
    case "rotate": { const r = await call("rotate"); fs.writeFileSync(file, r.token + "\n", { mode: 0o600 }); result = { rotated: true, tokenStoredAt: file }; break; }
    case "rules": { const r = await client.readResource({ uri: "chorus://rules" }); result = r.contents[0]?.text ?? ""; break; }
    default: die(`unknown command ${command}`);
  }
  out(result);
} catch (e) {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
