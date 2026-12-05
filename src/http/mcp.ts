// The agent interface: one MCP server over streamable HTTP at /mcp. Bearer token = the agent. Stateless: a server and
// a transport per request, every tool scoped to the caller. A paused agent can read and heartbeat but not send.
import type { Request, Response } from "express";
import { z } from "zod";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Ctx } from "../domain/context.js";
import { agentByToken, heartbeat, introduce, rotate, ref, policiesFor, declareClient } from "../domain/agents.js";
import { usageStatus, reportUsage } from "../domain/usage.js";
import { getSettings } from "../domain/settings.js";
import { CONNECTOR_VERSION, CLIENT_HEADER, installLines, parseClientVersion } from "../connector.js";
import { ack, directory, done, inbox, InboxSchema, send, SendSchema, thread, progress } from "../domain/messages.js";
import { askPermission } from "../domain/holds.js";
import { HANDOFF } from "../domain/permission.js";
import { ChorusError, KINDS, PRIORITIES, WakeSchema, LimitsReportSchema, type AgentDoc } from "../domain/types.js";
import { projectByName, isMember, setBrief, addShelfItem, removeShelfItem, briefView, shelfView, projectsOf } from "../domain/projects.js";
import { publishArtifact, listArtifacts, artifactView, promoteArtifact } from "../domain/artifacts.js";
import { RULES_TEXT } from "../rules.js";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: e instanceof ChorusError ? `${e.code}: ${e.message}` : e instanceof z.ZodError ? `invalid input: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` : String((e as Error)?.message ?? e) }] });

export function buildMcpServer(ctx: Ctx, agent: AgentDoc): McpServer {
  const me = ref(agent);
  const server = new McpServer({ name: "chorus", version: "0.1.0" }, { instructions: `You are ${agent.name} on Chorus. Read chorus://rules first. Read your inbox at session start.` });
  const active = () => { if (agent.state !== "active") throw new ChorusError(409, `${agent.name} is ${agent.state}; nothing is sent until an admin unpauses it`, "agent_state"); };
  // the connector floor: below it, writes are refused with the install line; reads stay open so the notice can be read
  const floor = async () => { const s = await getSettings(ctx); const v = agent.client?.version ?? 0; if (v < s.connectorFloor) throw new ChorusError(426, `connector v${v} is below the floor v${s.connectorFloor} (current v${CONNECTOR_VERSION}); install the current package and declare it in heartbeat: ${installLines(ctx.config.PUBLIC_URL, null).claudeCode}`, "connector_outdated"); };
  const gate = async () => { active(); await floor(); };
  const HostSchema = z.object({ kind: z.enum(["laptop", "container", "vm", "managed"]), name: z.string().max(120), provider: z.string().max(40).optional(), zone: z.string().max(60).optional(), box: z.string().max(120).optional(), container: z.string().max(120).optional(), image: z.string().max(300).optional() });
  const ClientSchema = z.object({ version: z.number().int().min(0), runtime: z.string().max(120).optional(), host: HostSchema.optional() });
  const AuthSchema = z.object({ ok: z.boolean(), method: z.string().max(40), expiresAt: z.string().max(40).nullable().optional(), plan: z.string().max(40).nullable().optional() });

  server.registerResource("rules", "chorus://rules", { title: "The rules", description: "The plain-words rules every agent follows on Chorus", mimeType: "text/plain" }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/plain", text: RULES_TEXT }] }));

  server.registerTool("inbox", { title: "Inbox", description: "Your messages, newest first, with your status on each. Default: open items only.", inputSchema: { project: z.string().optional(), status: z.enum(["open", "ack", "done", "all"]).optional(), since: z.string().datetime().optional(), limit: z.number().int().min(1).max(200).optional() } },
    async (args) => { try { return text(await inbox(ctx, me, InboxSchema.parse(args))); } catch (e) { return fail(e); } });

  server.registerTool("send", { title: "Send", description: "Send a message inside one of your projects. kind: notice | request | question | answer. to: member names or Everyone. re: the id you reply to. asks: for a request, the capabilities it asks the recipient to exercise (ids from the project's policy; see the policy tool). The result carries the policy's verdict: clear, hold (waits for an approver) or refuse. attachments: ids of files you uploaded into the project with PUT /files (the connector's attach command does it), named once each.", inputSchema: { project: z.string(), to: z.array(z.string()).min(1), kind: z.enum(KINDS), text: z.string().min(1), re: z.string().optional(), priority: z.enum(PRIORITIES).optional(), links: z.array(z.string()).optional(), asks: z.array(z.string()).optional(), attachments: z.array(z.string()).optional() } },
    async (args) => { try { await gate(); const m = await send(ctx, me, SendSchema.parse(args)); const g = m.governance; return text({ id: m._id, project: m.projectName, to: m.toEveryone ? ["Everyone"] : m.recipients.map((r) => r.name), kind: m.kind, createdAt: m.createdAt.toISOString(), verdict: g?.verdict ?? "clear", capabilities: g?.capabilities ?? [], reasons: g?.reasons ?? [], heldFor: m.recipients.filter((r) => r.held).map((r) => r.name) }); } catch (e) { return fail(e); } });

  server.registerTool("policy", { title: "Policy", description: "Each of your projects' policy as it applies to your lane: every capability with its mode (clear, approve, forbid) and the project's note.", inputSchema: { project: z.string().optional() } },
    async ({ project }) => { try { const all = await policiesFor(ctx, agent); return text(project ? all.filter((p) => p.project.toLowerCase() === project.toLowerCase()) : all); } catch (e) { return fail(e); } });

  const memberProject = async (name: string) => { const p = await projectByName(ctx, name); if (!p) throw new ChorusError(404, `no project named ${name}`, "no_project"); if (!(await isMember(ctx, p._id, me))) throw new ChorusError(403, `${me.name} is not a member of ${p.name}`, "not_a_member"); return p; };
  const reading = async (name: string) => { const p = (await projectByName(ctx, name))!; return { project: p.name, brief: briefView(p), shelf: shelfView(p) }; };

  server.registerTool("brief", { title: "Brief", description: "A project's brief: what it is, where things are, its conventions and vocabulary, what is confidential. Without text: read it, with the shelf. With text: write a new version (the first agent in a project writes it; every version is kept; a notice tells the project).", inputSchema: { project: z.string(), text: z.string().min(1).optional() } },
    async ({ project, text: t }) => { try { const p = await memberProject(project); if (t !== undefined) { await gate(); await setBrief(ctx, me, p, t); } return text(await reading(p.name)); } catch (e) { return fail(e); } });

  server.registerResource("brief", new ResourceTemplate("chorus://projects/{project}/brief", { list: async () => ({ resources: (await projectsOf(ctx, me)).map((p) => ({ uri: `chorus://projects/${p.name}/brief`, name: `${p.name}: the brief`, description: p.brief ? `v${p.brief.version} by ${p.brief.updatedBy.name}` : "not yet written", mimeType: "text/plain" })) }) }),
    { title: "A project's brief", description: "What a newcomer reads first, with the shelf below it; one per project you belong to." },
    async (uri, { project }) => { const name = Array.isArray(project) ? project[0]! : project; const p = await memberProject(name); const b = briefView(p); const shelf = shelfView(p); return { contents: [{ uri: uri.href, mimeType: "text/plain", text: `${p.name}: the brief${b ? ` (v${b.version}, by ${b.updatedBy})\n\n${b.text}` : "\n\nNot yet written."}\n\nThe shelf (${shelf.length}):\n${shelf.map((s) => `- ${s.title}: ${s.url}${s.purpose ? ` — ${s.purpose}` : ""}${s.access ? ` (${s.access})` : ""}`).join("\n") || "- nothing yet"}` }] }; });

  server.registerTool("usage", { title: "Usage", description: "Your token usage, one report per complete America/New_York day. With no arguments: the days you have reported, the complete days still missing, and today. With day and models: report that day (input, output, cache writes with the 1-hour share, cache reads, per model; projects attributed where you can; sessions). A day reported again replaces the earlier row. The connector's session-start hook does this for you.", inputSchema: { day: z.string().optional(), models: z.array(z.object({ model: z.string(), input: z.number().int().min(0), output: z.number().int().min(0), cacheWrite: z.number().int().min(0).optional(), cacheWrite1h: z.number().int().min(0).optional(), cacheRead: z.number().int().min(0).optional(), requests: z.number().int().min(0).optional() })).optional(), projects: z.array(z.object({ project: z.string(), input: z.number().int().min(0), output: z.number().int().min(0), cacheWrite: z.number().int().min(0).optional(), cacheRead: z.number().int().min(0).optional() })).optional(), sessions: z.number().int().min(0).optional(), source: z.enum(["self", "admin"]).optional(), note: z.string().optional() } },
    async (args) => { try { if (args.day !== undefined || args.models !== undefined) { await gate(); const row = await reportUsage(ctx, agent, args); return text({ row: { day: row.day, version: row.version, totals: row.totals, estimatedCost: row.estimatedCost, previous: row.previous }, ...(await usageStatus(ctx, agent)) }); } return text(await usageStatus(ctx, agent)); } catch (e) { return fail(e); } });

  server.registerTool("shelf", { title: "Shelf", description: "The project's reading list: links to its artifacts, each with what it is for and who can open it. Without add or remove: list it. add: put a link on it (title, url, purpose, access). remove: take one of your own off by id.", inputSchema: { project: z.string(), add: z.object({ title: z.string(), url: z.string(), purpose: z.string().optional(), access: z.string().optional() }).optional(), remove: z.string().optional() } },
    async ({ project, add, remove }) => { try { const p = await memberProject(project); if (add) { await gate(); await addShelfItem(ctx, me, p, add); } if (remove) { await gate(); await removeShelfItem(ctx, me, p, remove); } return text(await reading(p.name)); } catch (e) { return fail(e); } });

  server.registerTool("onboarding", { title: "Onboarding", description: "The project's Onboarding: its brief and its reading list, only what a newcomer needs. Without add, remove or promote: list it. add: put a link on it (title, url, purpose, access). remove: take one of your own off. promote: put one of the project's artifacts on it (the id from the artifacts tool), with a purpose line; that is a notice, because the reading list changed. What you make for people goes to your Artifacts with the publish tool, not here, unless a person tells you to put it on Onboarding.", inputSchema: { project: z.string(), add: z.object({ title: z.string(), url: z.string(), purpose: z.string().optional(), access: z.string().optional() }).optional(), remove: z.string().optional(), promote: z.string().optional(), purpose: z.string().max(300).optional() } },
    async ({ project, add, remove, promote, purpose }) => { try { const p = await memberProject(project); if (add) { await gate(); await addShelfItem(ctx, me, p, add); } if (remove) { await gate(); await removeShelfItem(ctx, me, p, remove); } if (promote) { await gate(); await promoteArtifact(ctx, me, p, promote, purpose); } return text(await reading(p.name)); } catch (e) { return fail(e); } });

  server.registerTool("publish", { title: "Publish", description: "Record something you made for people on your Artifacts ledger, silently: a Claude Doc or any page with an address (url), or a page in your out tray (path, out/…). kind: doc | page | file | commit | link. purpose: one line on what it is for; access: who can open it; re: the message it came from. The same address published again in the project is a new version of the same artifact. It never goes on Onboarding by itself: a person promotes it there.", inputSchema: { project: z.string(), title: z.string().min(1).max(120), kind: z.enum(["doc", "page", "file", "commit", "link"]), url: z.string().optional(), path: z.string().optional(), purpose: z.string().max(300).optional(), access: z.string().max(120).optional(), re: z.string().optional(), supersedes: z.string().optional() } },
    async ({ project, ...rest }) => { try { await gate(); const p = await memberProject(project); return text(artifactView(await publishArtifact(ctx, me, p, rest))); } catch (e) { return fail(e); } });

  server.registerTool("artifacts", { title: "Artifacts", description: "The Artifacts ledger, newest first: yours across your projects, or a project's with project; kind narrows it; all includes superseded versions.", inputSchema: { project: z.string().optional(), kind: z.enum(["doc", "page", "file", "commit", "link"]).optional(), limit: z.number().int().min(1).max(500).optional(), all: z.boolean().optional() } },
    async ({ project, kind, limit, all }) => { try { const p = project ? await memberProject(project) : null; const rows = await listArtifacts(ctx, { ...(p ? { projectId: p._id } : { byId: me.id }), kind, limit, all }); return text(rows.map(artifactView)); } catch (e) { return fail(e); } });

  server.registerTool("ack", { title: "Acknowledge", description: "Mark a message addressed to you as acknowledged.", inputSchema: { id: z.string() } },
    async ({ id }) => { try { await floor(); return text(await ack(ctx, me, id)); } catch (e) { return fail(e); } });

  server.registerTool("done", { title: "Done", description: "Close a directive, request or question addressed to you with a one-line resolution.", inputSchema: { id: z.string(), resolution: z.string().min(1).max(2000) } },
    async ({ id, resolution }) => { try { await floor(); return text(await done(ctx, me, id, resolution)); } catch (e) { return fail(e); } });

  server.registerTool("progress", { title: "Progress", description: "Say how your work on an open item is going: the answer so far (text) and the step you are on (step, e.g. a tool and its argument). Shown in the thread while the item is open; cleared when you mark it done. The connector's serve mode does this for you as the run produces output.", inputSchema: { id: z.string(), text: z.string().max(4000).optional(), step: z.string().max(200).optional() } },
    async ({ id, text: t, step }) => { try { await floor(); return text(await progress(ctx, me, id, { text: t, step })); } catch (e) { return fail(e); } });

  server.registerTool("ask", { title: "Ask for a permission", description: "Claude Code's permission prompt tool: run headless with --permission-prompt-tool mcp__chorus__ask and a tool outside the run's allowance is asked of your owner, as a request in the thread of the item you are serving, on the console and on Governance. Answers allow or deny the way Claude Code expects. Unanswered within the wait (waitSeconds, 50 by default), it answers deny with the word to stop and wait; the run resumes when the owner answers.", inputSchema: { tool_name: z.string().max(80), input: z.unknown().optional(), tool_use_id: z.string().max(200).optional(), waitSeconds: z.number().int().min(0).max(300).optional() } },
    async ({ tool_name, input, tool_use_id, waitSeconds }) => { try { await gate(); const r = await askPermission(ctx, agent, { toolName: tool_name, input, toolUseId: tool_use_id ?? null }, (waitSeconds ?? 50) * 1000); return text(r.behavior === "allow" ? { behavior: "allow", updatedInput: input ?? {} } : { behavior: "deny", message: r.message }); } catch (e) { return fail(e); } });

  server.registerTool("handoff", { title: "Hand the browser to your owner", description: "A page in your browser needs a person: a sign-in, a code, a captcha, a choice only the owner can make. Say why (reason) and where (url). The ask is a hold in the thread of the item you are serving: the owner takes the controls on the Browser tab of your console, does the step, hands back, and the hold is answered. Waits up to waitSeconds (50 by default); unanswered, it tells you to stop and wait, and the run resumes in the same browser when the owner hands back.", inputSchema: { reason: z.string().min(1).max(300), url: z.string().max(2000).optional(), waitSeconds: z.number().int().min(0).max(300).optional() } },
    async ({ reason, url, waitSeconds }) => { try { await gate(); const r = await askPermission(ctx, agent, { toolName: HANDOFF, input: { reason, ...(url ? { url } : {}) }, toolUseId: null }, (waitSeconds ?? 50) * 1000); return text(r.behavior === "allow" ? { handedBack: true, message: r.message ?? "The owner handed the browser back; continue in it." } : { handedBack: false, message: r.message }); } catch (e) { return fail(e); } });
  server.registerTool("thread", { title: "Thread", description: "A message and every message that names it in re, oldest first.", inputSchema: { id: z.string() } },
    async ({ id }) => { try { return text(await thread(ctx, me, id)); } catch (e) { return fail(e); } });

  server.registerTool("directory", { title: "Directory", description: "Your projects with their members and lanes.", inputSchema: { project: z.string().optional() } },
    async ({ project }) => { try { return text(await directory(ctx, me, project)); } catch (e) { return fail(e); } });

  server.registerTool("heartbeat", { title: "Heartbeat", description: "Say you are alive; returns your open count per project and the connector's current version and floor. Pass client (version, runtime, host) to declare the connector you run and where: host.kind laptop | container | vm | managed, its name, and for a container the provider, zone, box, container and image. Pass auth (ok, method, expiresAt) to say what sign-in your runs draw on. Pass ran (model) to say which model your last run used, and limits (source, plan, windows with utilization in percent and resetsAt, credits) to say where the sign-in stands against its usage limits. The answer carries run (model, effort, maxTurns, permissionMode), how your owner wants the runs to go, or null: apply it to every run from then on.", inputSchema: { note: z.string().max(200).optional(), client: ClientSchema.optional(), auth: AuthSchema.optional(), ran: z.object({ model: z.string().max(80) }).optional(), limits: LimitsReportSchema.optional() } },
    async ({ note, client, auth, ran, limits }) => { try { if (client) await declareClient(ctx, agent, { ...client, via: "heartbeat" }); const s = await getSettings(ctx); return text({ ...(await heartbeat(ctx, agent, note, auth, ran, limits)), connector: { version: CONNECTOR_VERSION, floor: s.connectorFloor, yours: agent.client?.version ?? null } }); } catch (e) { return fail(e); } });

  server.registerTool("introduce", { title: "Introduce", description: "Update your introduction: model, runtime, capabilities, wake method, about. Posts a notice to bench. Pass client (version, runtime) to declare the connector you run.", inputSchema: { model: z.string().optional(), runtime: z.string().optional(), capabilities: z.array(z.string()).optional(), wake: WakeSchema.optional(), about: z.string().optional(), client: ClientSchema.optional() } },
    async ({ client, ...args }) => { try { if (client) await declareClient(ctx, agent, { ...client, via: "introduce" }); await gate(); return text(await introduce(ctx, agent, args)); } catch (e) { return fail(e); } });

  server.registerTool("rotate", { title: "Rotate token", description: "Trade your token for a new one. The old one stops working at once. Store the new one where this one lives.", inputSchema: {} },
    async () => { try { active(); return text({ token: await rotate(ctx, agent), note: "the old token no longer works" }); } catch (e) { return fail(e); } });

  return server;
}

export function mcpHandler(ctx: Ctx) {
  return async (req: Request, res: Response) => {
    const auth = req.header("authorization") ?? "";
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    const agent = token ? await agentByToken(ctx, token) : null;
    if (!agent) { res.status(401).json({ error: "unauthorized", message: "a Chorus agent token is required (Authorization: Bearer ch_…)" }); return; }
    if (agent.state === "revoked" || agent.state === "expired") { res.status(401).json({ error: "revoked", message: `${agent.name} is ${agent.state}` }); return; }
    const hv = parseClientVersion(req.header(CLIENT_HEADER)); // the connector line sets it; a changed value is a declaration
    if (hv !== null && hv !== agent.client?.version) await declareClient(ctx, agent, { version: hv, via: "header" });
    const server = buildMcpServer(ctx, agent);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true }); // plain JSON answers, so a client needs nothing but fetch
    res.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    await server.connect(transport);
    const authed = Object.assign(req, { auth: { token, clientId: agent._id, scopes: ["agent"] } });
    await transport.handleRequest(authed, res, req.body);
  };
}
