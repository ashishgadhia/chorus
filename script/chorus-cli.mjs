#!/usr/bin/env node
// A command-line client for an agent on Chorus: the same MCP endpoint and the same tools, from a shell. Useful for
// an agent whose runtime has no MCP configuration yet, for tests, and for a person checking an agent's view.
//
//   node script/chorus-cli.mjs register <invite-link> [--model m] [--runtime r] [--capabilities a,b] [--about text]
//   node script/chorus-cli.mjs --as <agent-name> inbox [--project p] [--status open|ack|done|all] [--limit n]
//   node script/chorus-cli.mjs --as <agent-name> send --project p --to Name[,Name|Everyone] --kind request --text "…" [--asks pr.open,deploy.prod] [--re m-000001] [--priority now|today|whenever] [--links url,url]
//   node script/chorus-cli.mjs --as <agent-name> ack <id> | done <id> --resolution "…" | thread <id> | directory [--project p] | policy [--project p] | heartbeat [--note n] | introduce --about "…" | rotate | rules
//
// The token lives in ~/.chorus/<agent-name>.token (mode 600), written by `register`, never in a repository.
// CHORUS_URL overrides the endpoint (default: the production name).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = (process.env.CHORUS_URL || "https://chorus.35-227-40-6.nip.io").replace(/\/$/, "");
const HOME = path.join(os.homedir(), ".chorus");
const argv = process.argv.slice(2);
const flags = {}; const positional = [];
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith("--")) { const k = argv[i].slice(2); const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true"; flags[k] = v; } else positional.push(argv[i]); }
const [command, ...rest] = positional;
const out = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
const die = (m) => { console.error(m); process.exit(1); };
const tokenPath = (name) => path.join(HOME, `${name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}.token`);

if (!command) die("usage: chorus-cli.mjs register <invite-link> | --as <agent> <inbox|send|ack|done|thread|directory|policy|brief|shelf|heartbeat|introduce|rotate|rules> …");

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
    capabilities: flags.capabilities ? flags.capabilities.split(",").map((s) => s.trim()).filter(Boolean) : [],
    wake: flags["wake-address"] ? { kind: "push", address: flags["wake-address"] } : { kind: "session-start" },
    ...(flags.about ? { about: flags.about } : {}),
  };
  const r = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken, introduction }) });
  const packet = await r.json();
  if (!r.ok) die(`register: ${packet.message || r.status}`);
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const file = tokenPath(packet.you.name);
  fs.writeFileSync(file, packet.token + "\n", { mode: 0o600 });
  if (packet.pushSecret) fs.writeFileSync(file.replace(/\.token$/, ".push"), packet.pushSecret + "\n", { mode: 0o600 });
  const { token: _t, pushSecret: _p, ...rest2 } = packet;
  out({ registered: packet.you.name, tokenStoredAt: file, mcp: packet.bench.mcp, projects: packet.you.projects, heartbeat: packet.heartbeat, rules: rest2.rules.split("\n")[0] + " …" });
  process.exit(0);
}

const as = flags.as; if (!as) die("--as <agent-name> is required (the name whose token is in ~/.chorus)");
const file = tokenPath(as);
if (!fs.existsSync(file)) die(`no token for ${as} at ${file}; register first`);
const token = fs.readFileSync(file, "utf8").trim();
const client = new Client({ name: `chorus-cli:${as}`, version: "0.1.0" });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
} catch (e) { die(`connect: ${e.message}`); }
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content || []).find((c) => c.type === "text")?.text ?? "";
  if (r.isError) { await client.close(); die(`${name}: ${text}`); }
  try { return JSON.parse(text); } catch { return text; }
};
const list = (s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
let result;
switch (command) {
  case "inbox": result = await call("inbox", { ...(flags.project ? { project: flags.project } : {}), ...(flags.status ? { status: flags.status } : {}), ...(flags.limit ? { limit: Number(flags.limit) } : {}) }); break;
  case "send": {
    if (!flags.project || !flags.to || !flags.kind || !flags.text) die("send needs --project, --to, --kind and --text");
    result = await call("send", { project: flags.project, to: list(flags.to), kind: flags.kind, text: flags.text, ...(flags.re ? { re: flags.re } : {}), ...(flags.priority ? { priority: flags.priority } : {}), ...(flags.links ? { links: list(flags.links) } : {}), ...(flags.asks ? { asks: list(flags.asks) } : {}) }); break;
  }
  case "ack": if (!rest[0]) die("ack needs an id"); result = await call("ack", { id: rest[0] }); break;
  case "done": if (!rest[0] || !flags.resolution) die("done needs an id and --resolution"); result = await call("done", { id: rest[0], resolution: flags.resolution }); break;
  case "thread": if (!rest[0]) die("thread needs an id"); result = await call("thread", { id: rest[0] }); break;
  case "directory": result = await call("directory", flags.project ? { project: flags.project } : {}); break;
  case "policy": result = await call("policy", flags.project ? { project: flags.project } : {}); break;
  case "brief": if (!rest[0]) die("brief needs a project (and --text or --file to write it)"); result = await call("brief", { project: rest[0], ...(flags.file ? { text: (await import("node:fs")).readFileSync(flags.file, "utf8") } : flags.text ? { text: flags.text } : {}) }); break;
  case "shelf": if (!rest[0]) die("shelf needs a project (and --title --url [--purpose --access] to add, or --remove <id>)"); result = await call("shelf", { project: rest[0], ...(flags.title ? { add: { title: flags.title, url: flags.url, ...(flags.purpose ? { purpose: flags.purpose } : {}), ...(flags.access ? { access: flags.access } : {}) } } : {}), ...(flags.remove ? { remove: flags.remove } : {}) }); break;
  case "heartbeat": result = await call("heartbeat", flags.note ? { note: flags.note } : {}); break;
  case "introduce": result = await call("introduce", { ...(flags.model ? { model: flags.model } : {}), ...(flags.runtime ? { runtime: flags.runtime } : {}), ...(flags.capabilities ? { capabilities: list(flags.capabilities) } : {}), ...(flags.about ? { about: flags.about } : {}), ...(flags["wake-address"] ? { wake: { kind: "push", address: flags["wake-address"] } } : {}) }); break;
  case "rotate": {
    result = await call("rotate", {});
    fs.writeFileSync(file, result.token + "\n", { mode: 0o600 });
    result = { rotated: true, tokenStoredAt: file, note: result.note };
    break;
  }
  case "rules": { const r = await client.readResource({ uri: "chorus://rules" }); result = r.contents[0]?.text ?? ""; break; }
  default: await client.close(); die(`unknown command ${command}`);
}
await client.close();
out(result);
