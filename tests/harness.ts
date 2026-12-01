// Boots Chorus against an in-memory replica set (change streams need one), on a real port so the MCP client can
// connect over HTTP, with a dev mint for admin sessions and the log mailer so emails can be read back.
import { MongoMemoryReplSet } from "mongodb-memory-server";
import type { AddressInfo } from "node:net";
import { boot, type Booted } from "../src/boot.js";
import { attachTerminal } from "../src/http/terminal.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const MINT = "mint-for-tests";
export const CREATOR = "agadhia@perscholas.org";
export const ADMIN2 = "ed@perscholas.org";

export interface Harness extends Booted {
  base: string;
  replset: MongoMemoryReplSet;
  stop: () => Promise<void>;
  /** A cookie header for an admin session. */
  session: (email?: string) => Promise<string>;
  /** Console API as that admin. */
  api: (cookie: string, method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
  /** An MCP client connected as the agent with this token. */
  agentClient: (token: string) => Promise<Client>;
  /** Call one tool and return its text parsed as JSON (or the raw text). */
  call: (client: Client, name: string, args?: Record<string, unknown>) => Promise<any>;
  dbName: string;
}

export async function startHarness(opts: { tickMs?: number } = {}): Promise<Harness> {
  const replset = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const uri = replset.getUri();
  const dbName = `chorus_test_${Math.random().toString(36).slice(2, 8)}`;
  const booted = await boot({
    env: { DEPLOY_ENV: "test", MONGODB_URI: uri, MONGODB_DB: dbName, DEV_MINT_SECRET: MINT, CREATOR_EMAIL: CREATOR, ADMIN_EMAILS: `${CREATOR},${ADMIN2}`, SESSION_SECRET: "test-session-secret-0123456789", PUBLIC_URL: "http://127.0.0.1:0", MAIL_PROVIDER: "log", CLASSIFIER: "declared" },
    conductor: { tickMs: opts.tickMs ?? 3600000, changeStream: true },
  });
  const server = await new Promise<import("node:http").Server>((resolve) => { const s = booted.app.listen(0, "127.0.0.1", () => resolve(s)); });
  attachTerminal(server, booted.ctx);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  booted.ctx.config.PUBLIC_URL = base;

  const session = async (email = CREATOR) => {
    const r = await fetch(`${base}/auth/dev/session`, { method: "POST", headers: { "content-type": "application/json", "x-dev-mint": MINT }, body: JSON.stringify({ email }) });
    if (!r.ok) throw new Error(`mint failed: ${r.status} ${await r.text()}`);
    return (r.headers.get("set-cookie") ?? "").split(";")[0];
  };
  const api = async (cookie: string, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}/api/console${path}`, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let parsed: any = text; try { parsed = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, body: parsed };
  };
  const agentClient = async (token: string) => {
    const client = new Client({ name: "test-agent", version: "0.0.1" });
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
    await client.connect(transport);
    return client;
  };
  const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ?? "";
    if (r.isError) throw new Error(text);
    try { return JSON.parse(text); } catch { return text; }
  };
  return {
    ...booted, base, replset, dbName, session, api, agentClient, call,
    stop: async () => { await booted.close(); server.closeAllConnections(); await new Promise<void>((res) => server.close(() => res())); await replset.stop(); },
  };
}

/** Create an agent as the creator and register it through its invite; returns the welcome packet and the agent id.
 *  Every project welcomes a new agent with a request (read the brief, or write it); unless `settle: false`, the agent
 *  marks those done here so a test about something else starts from a quiet inbox. */
export async function registerAgent(h: Harness, cookie: string, input: { name: string; ownerEmail: string; projects?: Array<{ project: string; lane?: string }>; settle?: boolean }, intro: Record<string, unknown> = {}) {
  const created = await h.api(cookie, "POST", "/agents", input);
  if (created.status !== 201) throw new Error(`create agent: ${created.status} ${JSON.stringify(created.body)}`);
  const token = created.body.invite.link.split("/invite/")[1];
  const r = await fetch(`${h.base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: token, introduction: { model: "claude-fable-5-1", runtime: "Claude Code on a laptop", capabilities: ["builds things"], ...intro } }) });
  const packet: any = await r.json();
  if (r.status !== 201) throw new Error(`register: ${r.status} ${JSON.stringify(packet)}`);
  if (input.settle !== false) {
    const c = await h.agentClient(packet.token);
    for (const m of (await h.call(c, "inbox", { status: "open", limit: 50 })) as Array<{ id: string; from: string; kind: string }>) if (m.from === "Chorus" && m.kind === "request") await h.call(c, "done", { id: m.id, resolution: "onboarded (test)" });
    await c.close();
  }
  return { id: created.body.id as string, packet, inviteLink: created.body.invite.link as string };
}
