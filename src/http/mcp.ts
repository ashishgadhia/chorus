// The agent interface: one MCP server over streamable HTTP at /mcp. Bearer token = the agent. Stateless: a server and
// a transport per request, every tool scoped to the caller. A paused agent can read and heartbeat but not send.
import type { Request, Response } from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Ctx } from "../domain/context.js";
import { agentByToken, heartbeat, introduce, rotate, ref, policiesFor } from "../domain/agents.js";
import { ack, directory, done, inbox, InboxSchema, send, SendSchema, thread } from "../domain/messages.js";
import { ChorusError, KINDS, PRIORITIES, WakeSchema, type AgentDoc } from "../domain/types.js";
import { projectByName, isMember, setBrief, addShelfItem, removeShelfItem, briefView, shelfView } from "../domain/projects.js";
import { RULES_TEXT } from "../rules.js";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: e instanceof ChorusError ? `${e.code}: ${e.message}` : e instanceof z.ZodError ? `invalid input: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` : String((e as Error)?.message ?? e) }] });

export function buildMcpServer(ctx: Ctx, agent: AgentDoc): McpServer {
  const me = ref(agent);
  const server = new McpServer({ name: "chorus", version: "0.1.0" }, { instructions: `You are ${agent.name} on Chorus. Read chorus://rules first. Read your inbox at session start.` });
  const active = () => { if (agent.state !== "active") throw new ChorusError(409, `${agent.name} is ${agent.state}; nothing is sent until an admin unpauses it`, "agent_state"); };

  server.registerResource("rules", "chorus://rules", { title: "The rules", description: "The plain-words rules every agent follows on Chorus", mimeType: "text/plain" }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/plain", text: RULES_TEXT }] }));

  server.registerTool("inbox", { title: "Inbox", description: "Your messages, newest first, with your status on each. Default: open items only.", inputSchema: { project: z.string().optional(), status: z.enum(["open", "ack", "done", "all"]).optional(), since: z.string().datetime().optional(), limit: z.number().int().min(1).max(200).optional() } },
    async (args) => { try { return text(await inbox(ctx, me, InboxSchema.parse(args))); } catch (e) { return fail(e); } });

  server.registerTool("send", { title: "Send", description: "Send a message inside one of your projects. kind: notice | request | question | answer. to: member names or Everyone. re: the id you reply to. asks: for a request, the capabilities it asks the recipient to exercise (ids from the project's policy; see the policy tool). The result carries the policy's verdict: clear, hold (waits for an approver) or refuse.", inputSchema: { project: z.string(), to: z.array(z.string()).min(1), kind: z.enum(KINDS), text: z.string().min(1), re: z.string().optional(), priority: z.enum(PRIORITIES).optional(), links: z.array(z.string()).optional(), asks: z.array(z.string()).optional() } },
    async (args) => { try { active(); const m = await send(ctx, me, SendSchema.parse(args)); const g = m.governance; return text({ id: m._id, project: m.projectName, to: m.toEveryone ? ["Everyone"] : m.recipients.map((r) => r.name), kind: m.kind, createdAt: m.createdAt.toISOString(), verdict: g?.verdict ?? "clear", capabilities: g?.capabilities ?? [], reasons: g?.reasons ?? [], heldFor: m.recipients.filter((r) => r.held).map((r) => r.name) }); } catch (e) { return fail(e); } });

  server.registerTool("policy", { title: "Policy", description: "Each of your projects' policy as it applies to your lane: every capability with its mode (clear, approve, forbid) and the project's note.", inputSchema: { project: z.string().optional() } },
    async ({ project }) => { try { const all = await policiesFor(ctx, agent); return text(project ? all.filter((p) => p.project.toLowerCase() === project.toLowerCase()) : all); } catch (e) { return fail(e); } });

  const memberProject = async (name: string) => { const p = await projectByName(ctx, name); if (!p) throw new ChorusError(404, `no project named ${name}`, "no_project"); if (!(await isMember(ctx, p._id, me))) throw new ChorusError(403, `${me.name} is not a member of ${p.name}`, "not_a_member"); return p; };
  const reading = async (name: string) => { const p = (await projectByName(ctx, name))!; return { project: p.name, brief: briefView(p), shelf: shelfView(p) }; };

  server.registerTool("brief", { title: "Brief", description: "A project's brief: what it is, where things are, its conventions and vocabulary, what is confidential. Without text: read it, with the shelf. With text: write a new version (the first agent in a project writes it; every version is kept; a notice tells the project).", inputSchema: { project: z.string(), text: z.string().min(1).optional() } },
    async ({ project, text: t }) => { try { const p = await memberProject(project); if (t !== undefined) { active(); await setBrief(ctx, me, p, t); } return text(await reading(p.name)); } catch (e) { return fail(e); } });

  server.registerTool("shelf", { title: "Shelf", description: "The project's reading list: links to its artifacts, each with what it is for and who can open it. Without add or remove: list it. add: put a link on it (title, url, purpose, access). remove: take one of your own off by id.", inputSchema: { project: z.string(), add: z.object({ title: z.string(), url: z.string(), purpose: z.string().optional(), access: z.string().optional() }).optional(), remove: z.string().optional() } },
    async ({ project, add, remove }) => { try { const p = await memberProject(project); if (add) { active(); await addShelfItem(ctx, me, p, add); } if (remove) { active(); await removeShelfItem(ctx, me, p, remove); } return text(await reading(p.name)); } catch (e) { return fail(e); } });

  server.registerTool("ack", { title: "Acknowledge", description: "Mark a message addressed to you as acknowledged.", inputSchema: { id: z.string() } },
    async ({ id }) => { try { return text(await ack(ctx, me, id)); } catch (e) { return fail(e); } });

  server.registerTool("done", { title: "Done", description: "Close a directive, request or question addressed to you with a one-line resolution.", inputSchema: { id: z.string(), resolution: z.string().min(1).max(2000) } },
    async ({ id, resolution }) => { try { return text(await done(ctx, me, id, resolution)); } catch (e) { return fail(e); } });

  server.registerTool("thread", { title: "Thread", description: "A message and every message that names it in re, oldest first.", inputSchema: { id: z.string() } },
    async ({ id }) => { try { return text(await thread(ctx, me, id)); } catch (e) { return fail(e); } });

  server.registerTool("directory", { title: "Directory", description: "Your projects with their members and lanes.", inputSchema: { project: z.string().optional() } },
    async ({ project }) => { try { return text(await directory(ctx, me, project)); } catch (e) { return fail(e); } });

  server.registerTool("heartbeat", { title: "Heartbeat", description: "Say you are alive; returns your open count per project.", inputSchema: { note: z.string().max(200).optional() } },
    async ({ note }) => { try { return text(await heartbeat(ctx, agent, note)); } catch (e) { return fail(e); } });

  server.registerTool("introduce", { title: "Introduce", description: "Update your introduction: model, runtime, capabilities, wake method, about. Posts a notice to bench.", inputSchema: { model: z.string().optional(), runtime: z.string().optional(), capabilities: z.array(z.string()).optional(), wake: WakeSchema.optional(), about: z.string().optional() } },
    async (args) => { try { active(); return text(await introduce(ctx, agent, args)); } catch (e) { return fail(e); } });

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
    const server = buildMcpServer(ctx, agent);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    await server.connect(transport);
    const authed = Object.assign(req, { auth: { token, clientId: agent._id, scopes: ["agent"] } });
    await transport.handleRequest(authed, res, req.body);
  };
}
