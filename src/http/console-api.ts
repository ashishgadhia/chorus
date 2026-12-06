// The admin console's API. Every route needs an admin session; creator routes need the creator.
// Every action that changes a record posts a notice to bench inside the domain function, so the audit record is the log.
import express, { type Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import type { Ctx } from "../domain/context.js";
import { requireAdmin, requireCreator } from "./auth.js";
import { daemonsOnline, askDaemon, browserStatus } from "./terminal.js";
import { mountDesk } from "./desk.js";
import { rawFileBody, uploadMeta, sendFile } from "./files.js";
import { putFile, getFile, dropFile } from "../domain/files.js";
import { decidePermission } from "../domain/holds.js";
import { createAgent, CreateAgentSchema, pause, unpause, revoke, rekey, updateAgent, rosterView, issueInvite, ref, effectiveHost, signedIn, setRun } from "../domain/agents.js";
import { createProject, listProjects, projectByName, addMember, removeMember, updateGovernance, governanceOf, setProjectEnabled, setBrief, addShelfItem, removeShelfItem, briefView, ShelfItemSchema } from "../domain/projects.js";
import { listArtifacts, artifactView, promoteArtifact } from "../domain/artifacts.js";
import { summarize, HANDOFF } from "../domain/permission.js";
import { GovernancePatchSchema, DEFAULT_CATALOG, PRESETS } from "../domain/governance.js";
import { ack, done, send, SendSchema, thread, viewFor, approve, deny, approvalsFor } from "../domain/messages.js";
import { getSettings, updateSettings, SettingsPatchSchema } from "../domain/settings.js";
import { usageSummary } from "../domain/usage.js";
import { onboardingState } from "../domain/onboarding.js";
import { CONNECTOR_VERSION } from "../connector.js";
import { CHORUS_SENDER, ChorusError, KINDS, PRIORITIES, BENCH, RunPatchSchema, type MemberRef, type AgentDoc } from "../domain/types.js";
import { systemNotice } from "../domain/messages.js";

const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
/** The code pasted back from the claude.ai sign-in page, as Claude Code expects it: the code itself, or, when the page sent the
 *  browser to an address instead of showing a code, the code and state from that address joined with #. */
export function signinCode(pasted: string): string {
  const s = pasted.trim();
  if (!/^https?:\/\//i.test(s)) return s;
  try { const u = new URL(s); const code = u.searchParams.get("code"); const state = u.searchParams.get("state"); return code ? (state ? `${code}#${state}` : code) : s; } catch { return s; }
}
const body = <S extends z.ZodTypeAny>(schema: S, v: unknown): z.output<S> => { const p = schema.safeParse(v); if (!p.success) throw new ChorusError(400, p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; "), "invalid"); return p.data; };

const MessagesQuery = z.object({
  project: z.string().optional(), member: z.string().optional(), kind: z.enum(KINDS).optional(), priority: z.enum(PRIORITIES).optional(),
  status: z.enum(["open", "ack", "done", "all"]).default("all"), from: z.string().datetime().optional(), to: z.string().datetime().optional(),
  q: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.number().int().optional(), system: z.enum(["include", "exclude"]).default("include"),
});

/** Where the service itself runs: the cloud box and image from the metadata server when there is one, else this machine. Read once. */
let serviceHostCache: Promise<{ env: string; host: { kind: string; name: string; provider: string; zone?: string }; image: string | null }> | null = null;
function serviceHost(ctx: Ctx) {
  serviceHostCache ??= (async () => {
    const md = async (p: string) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 400); try { const r = await fetch(`http://metadata.google.internal/computeMetadata/v1/${p}`, { headers: { "Metadata-Flavor": "Google" }, signal: c.signal }); return r.ok ? (await r.text()).trim() : null; } catch { return null; } finally { clearTimeout(t); } };
    const name = await md("instance/name");
    if (!name) return { env: ctx.config.DEPLOY_ENV, host: { kind: "laptop", name: (await import("node:os")).hostname(), provider: "local" }, image: null };
    const zone = (await md("instance/zone"))?.split("/").pop();
    const image = await md("instance/attributes/chorus-image");
    return { env: ctx.config.DEPLOY_ENV, host: { kind: "vm", name, provider: "gcp", ...(zone ? { zone } : {}) }, image: image ? image.split(":").pop() ?? image : null };
  })();
  return serviceHostCache;
}

export function consoleApi(ctx: Ctx): Router {
  const r = express.Router();
  r.use(express.json({ limit: "256kb" }));
  r.use(requireAdmin);

  r.get("/me", (req, res) => { const p = req.session!.person; res.json({ id: p._id, name: p.name, email: p.email, admin: p.admin, creator: p.creator }); });

  r.get("/messages", wrap(async (req, res) => {
    const q = body(MessagesQuery, req.query);
    const filter: Record<string, unknown> = {};
    if (q.project) { const p = await projectByName(ctx, q.project); if (!p) throw new ChorusError(404, `no project ${q.project}`, "no_project"); filter.projectId = p._id; }
    if (q.member) filter.$or = [{ "from.name": new RegExp(`^${q.member.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }, { "recipients.name": new RegExp(`^${q.member.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }];
    if (q.kind) filter.kind = q.kind;
    if (q.priority) filter.priority = q.priority;
    if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lte: new Date(q.to) } : {}) };
    if (q.q) filter.text = { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    if (q.before) filter.seq = { $lt: q.before };
    if (q.system === "exclude") filter.system = false;
    if (q.status === "open") filter.recipients = { $elemMatch: { ackedAt: null } };
    if (q.status === "ack") filter.recipients = { $elemMatch: { ackedAt: { $ne: null }, doneAt: null } };
    if (q.status === "done") filter.recipients = { $not: { $elemMatch: { doneAt: null } } };
    const docs = await ctx.store.messages.find(filter).sort({ seq: -1 }).limit(q.limit).toArray();
    res.json(docs.map((m) => ({ ...viewFor(m, req.session!.me), seq: m.seq, recipients: m.recipients.map((x) => ({ name: x.name, kind: x.kind, deliveredAt: x.deliveredAt, ackedAt: x.ackedAt, doneAt: x.doneAt, resolution: x.resolution, nudges: x.nudges, escalatedAt: x.escalatedAt })) })));
  }));

  r.get("/messages/:id/thread", wrap(async (req, res) => { res.json(await thread(ctx, req.session!.me, req.params.id, { admin: true })); }));
  r.post("/messages", wrap(async (req, res) => { const m = await send(ctx, req.session!.me, body(SendSchema, req.body)); res.status(201).json(viewFor(m, req.session!.me)); }));
  // attachments: a person's upload into a project (pasted or dropped on the agent console), named on the message sent next; read by any admin
  r.put("/files", rawFileBody(), wrap(async (req, res) => { const { project, name, type } = uploadMeta(req); res.status(201).json(await putFile(ctx, req.session!.me, project, { name, type, data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) })); }));
  r.get("/files/:id", wrap(async (req, res) => { sendFile(res, await getFile(ctx, req.session!.me, req.params.id, { admin: true })); }));
  r.delete("/files/:id", wrap(async (req, res) => { await dropFile(ctx, req.session!.me, req.params.id); res.json({ ok: true }); }));
  r.post("/messages/:id/ack", wrap(async (req, res) => { res.json(await ack(ctx, req.session!.me, req.params.id)); }));
  r.post("/messages/:id/done", wrap(async (req, res) => { res.json(await done(ctx, req.session!.me, req.params.id, body(z.object({ resolution: z.string().min(1).max(2000) }), req.body).resolution)); }));
  // the word on a permission hold: the agent's owner (the request's recipient) or the creator, allow or deny with a reason
  r.post("/messages/:id/permission", wrap(async (req, res) => { const { decision, reason } = body(z.object({ decision: z.enum(["allow", "deny"]), reason: z.string().max(1000).optional() }), req.body); res.json(viewFor(await decidePermission(ctx, req.session!.person, req.params.id, decision, reason?.trim() || null), req.session!.me)); }));

  r.get("/agents", wrap(async (_req, res) => { const online = daemonsOnline(); res.json((await rosterView(ctx)).map((a) => ({ ...a, terminal: online.has(a.id), daemon: online.get(a.id) ?? null }))); }));
  r.post("/agents", requireCreator, wrap(async (req, res) => {
    const { agent, link, owner, invite } = await createAgent(ctx, req.session!.me, body(CreateAgentSchema, req.body));
    res.status(201).json({ id: agent._id, name: agent.name, state: agent.state, owner: { name: owner.name, email: owner.email }, invite: { link, expiresAt: invite.expiresAt.toISOString() } });
  }));
  const agentOr404 = async (id: string) => { const a = await ctx.store.agents.findOne({ _id: id }); if (!a) throw new ChorusError(404, `no agent ${id}`, "no_agent"); return a; };
  r.patch("/agents/:id", requireCreator, wrap(async (req, res) => { const a = await updateAgent(ctx, req.session!.me, await agentOr404(req.params.id), body(z.object({ name: z.string().optional(), ownerEmail: z.string().email().optional() }), req.body)); res.json({ id: a._id, name: a.name, ownerId: a.ownerId }); }));
  r.patch("/agents/:id/run", wrap(async (req, res) => {
    const a = mine(req, await agentOr404(req.params.id)); const patch = body(RunPatchSchema, req.body);
    if (patch.permissionMode === "bypassPermissions" && !req.session!.person.creator) throw new ChorusError(403, "only the creator may set an agent to bypass permissions", "creator_only");
    const out = await setRun(ctx, req.session!.me, a, patch);
    res.json({ id: out._id, run: out.run ? { model: out.run.model, effort: out.run.effort, maxTurns: out.run.maxTurns, permissionMode: out.run.permissionMode ?? null, at: out.run.at.toISOString(), by: out.run.by } : null });
  }));
  r.post("/agents/:id/pause", wrap(async (req, res) => { const a = await pause(ctx, req.session!.me, await agentOr404(req.params.id), req.body?.reason); res.json({ id: a._id, state: a.state }); }));
  r.post("/agents/:id/unpause", wrap(async (req, res) => { const a = await unpause(ctx, req.session!.me, await agentOr404(req.params.id)); res.json({ id: a._id, state: a.state }); }));
  r.post("/agents/:id/revoke", wrap(async (req, res) => { const { agent, reopened } = await revoke(ctx, req.session!.me, await agentOr404(req.params.id), req.body?.reason); res.json({ id: agent._id, state: agent.state, reopened }); }));
  // the sign-in of an agent's container, from its console: its owner or the creator starts it (the container names the
  // claude.ai page to open), pastes the code the page shows back (or the page's address), and the container holds the
  // credential; or signs it out. Nothing but that one-time code passes through here, and it is not kept.
  const mine = (req: Request, a: AgentDoc) => { if (!req.session!.person.creator && a.ownerId !== req.session!.person._id) throw new ChorusError(403, "only the agent's owner or the creator may do that", "owner_only"); return a; };
  mountDesk(r, ctx, async (req) => mine(req, await agentOr404(req.params.id)));   // the desk: list, read, put, make, remove
  // what the agent is doing right now, for the line in its console's header on every tab: the item it is working on (the
  // progress its run streams), a hold waiting for a person (a handoff first of all), its latest answer, and, for the owner
  // or the creator, the page its browser is on. Polled every few seconds while the console is open.
  r.get("/agents/:id/activity", wrap(async (req, res) => {
    const a = await agentOr404(req.params.id);
    const now = ctx.now().getTime();
    const open = await ctx.store.messages.find({ system: { $ne: true }, kind: { $in: ["directive", "request", "question"] }, recipients: { $elemMatch: { id: a._id, doneAt: null } } }).sort({ createdAt: -1 }).limit(10).toArray();
    const w = open.find((m) => m.progress && m.progress.byId === a._id && now - new Date(m.progress.at).getTime() < 10 * 60 * 1000);
    const working = w ? { id: w._id, root: w.re ?? w._id, project: w.projectName, from: w.from.name, text: (w.progress!.text || "").slice(-200), step: w.progress!.step, at: new Date(w.progress!.at).toISOString() } : null;
    const h = await ctx.store.messages.find({ "from.id": a._id, kind: "request", permission: { $ne: null }, "permission.decision": null }).sort({ createdAt: -1 }).limit(1).next();
    const hold = h ? { id: h._id, root: h.re ?? h._id, project: h.projectName, summary: summarize(h.permission!.toolName, h.permission!.input), handoff: h.permission!.toolName === HANDOFF, at: h.createdAt.toISOString() } : null;
    const last = await ctx.store.messages.find({ "from.id": a._id, kind: "answer" }).sort({ createdAt: -1 }).limit(1).next();
    const lastAnswer = last ? { id: last._id, root: last.re ?? last._id, project: last.projectName, to: last.recipients.map((x) => x.name), at: last.createdAt.toISOString() } : null;
    let browser: { url: string | null; title: string | null } | null = null;
    if (req.session!.person.creator || a.ownerId === req.session!.person._id) {
      try { const st = await Promise.race([browserStatus(a._id), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("slow")), 3000))]); browser = st.running ? { url: st.url, title: st.title } : null; } catch { browser = null; }
    }
    res.json({ working, hold, lastAnswer, browser, at: new Date(now).toISOString() });
  }));
  // the agent's artifacts: its ledger, newest first; a page in its out tray opens through the desk (the owner or the creator)
  const opens = (a: ReturnType<typeof artifactView>) => ({ ...a, open: a.url ?? (a.path ? `/api/console/agents/${encodeURIComponent(a.byId)}/desk/raw/${a.path.split("/").map(encodeURIComponent).join("/")}` : null) });
  r.get("/agents/:id/artifacts", wrap(async (req, res) => {
    const a = await agentOr404(req.params.id);
    const q = req.query as Record<string, string | undefined>;
    res.json((await listArtifacts(ctx, { byId: a._id, kind: q.kind as never, limit: q.limit ? Number(q.limit) : undefined, all: q.all === "1" })).map((x) => opens(artifactView(x))));
  }));
  const authView = (a: { ok: boolean; method: string; expiresAt: Date | null }) => ({ ok: a.ok, method: a.method, expiresAt: a.expiresAt?.toISOString() ?? null });
  r.post("/agents/:id/signin", wrap(async (req, res) => { const a = mine(req, await agentOr404(req.params.id)); const m = await askDaemon(a._id, "start"); if (m.state !== "url" || !m.url) throw new ChorusError(502, m.text || "the container could not start the sign-in", "signin_failed"); res.json({ url: m.url }); }));
  r.post("/agents/:id/signin/code", wrap(async (req, res) => {
    const a = mine(req, await agentOr404(req.params.id));
    const { code } = body(z.object({ code: z.string().trim().min(1).max(4000) }), req.body);
    const m = await askDaemon(a._id, "code", { code: signinCode(code) });
    if (m.state !== "done" || !m.auth?.ok) throw new ChorusError(502, m.text || "the sign-in did not complete", "signin_failed");
    res.json({ ok: true, auth: authView(await signedIn(ctx, req.session!.me, a, m.auth)) });
  }));
  r.post("/agents/:id/signin/cancel", wrap(async (req, res) => { const a = mine(req, await agentOr404(req.params.id)); await askDaemon(a._id, "cancel").catch(() => null); res.json({ ok: true }); }));
  r.post("/agents/:id/signout", wrap(async (req, res) => {
    const a = mine(req, await agentOr404(req.params.id));
    const m = await askDaemon(a._id, "logout");
    if (m.state !== "done") throw new ChorusError(502, m.text || "the container could not sign out", "signout_failed");
    res.json({ ok: true, auth: authView(await signedIn(ctx, req.session!.me, a, { ok: false, method: "none", expiresAt: null })) });
  }));
  r.post("/agents/:id/rekey", requireCreator, wrap(async (req, res) => { res.json(await rekey(ctx, req.session!.me, await agentOr404(req.params.id))); }));
  r.post("/agents/:id/resend-invite", requireCreator, wrap(async (req, res) => {
    const a = await agentOr404(req.params.id);
    if (a.state !== "invited" && a.state !== "expired") throw new ChorusError(409, `${a.name} is ${a.state}; use re-key`, "agent_state");
    if (a.state === "expired") await ctx.store.agents.updateOne({ _id: a._id }, { $set: { state: "invited" }, $push: { stateHistory: { state: "invited", at: ctx.now(), by: req.session!.me.id, note: "invite resent" } } });
    const { invite, link } = await issueInvite(ctx, req.session!.me, a);
    const owner = (await ctx.store.people.findOne({ _id: a.ownerId }))!;
    await ctx.mail.send({ to: owner.email, subject: `Chorus: an invitation for ${a.name}`, text: `${owner.name},\n\nA fresh one-time link for ${a.name}:\n\n${link}\n\nIt works once and expires on ${invite.expiresAt.toISOString().slice(0, 10)}.\n\nChorus` });
    res.json({ link, expiresAt: invite.expiresAt.toISOString() });
  }));
  r.post("/agents/:id/members", requireCreator, wrap(async (req, res) => {
    const a = await agentOr404(req.params.id);
    const { project, lane } = body(z.object({ project: z.string(), lane: z.string().max(200).default("") }), req.body);
    const p = await projectByName(ctx, project); if (!p) throw new ChorusError(404, `no project ${project}`, "no_project");
    await addMember(ctx, req.session!.me, p, ref(a), lane); res.json({ ok: true });
  }));
  r.delete("/agents/:id/members/:project", requireCreator, wrap(async (req, res) => {
    const a = await agentOr404(req.params.id);
    const p = await projectByName(ctx, req.params.project); if (!p) throw new ChorusError(404, `no project ${req.params.project}`, "no_project");
    res.json(await removeMember(ctx, req.session!.me, p, ref(a)));
  }));

  r.get("/projects", wrap(async (_req, res) => { res.json(await listProjects(ctx)); }));
  r.post("/projects", requireCreator, wrap(async (req, res) => { const p = await createProject(ctx, req.session!.me, body(z.object({ name: z.string(), ownerEmail: z.string().email() }), req.body)); res.status(201).json({ id: p._id, name: p.name }); }));
  r.post("/projects/:name/enabled", requireCreator, wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const { enabled } = body(z.object({ enabled: z.boolean() }), req.body);
    const next = await setProjectEnabled(ctx, req.session!.me, p, enabled);
    res.json({ id: next._id, name: next.name, disabled: !!next.disabled });
  }));
  r.put("/projects/:name/brief", wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const { text } = body(z.object({ text: z.string() }), req.body);
    const brief = await setBrief(ctx, req.session!.me, p, text);
    res.json(briefView({ ...p, brief, briefHistory: [...(p.briefHistory ?? []), ...(p.brief ? [p.brief] : [])] }));
  }));
  r.get("/projects/:name/artifacts", wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const q = req.query as Record<string, string | undefined>;
    res.json((await listArtifacts(ctx, { projectId: p._id, kind: q.kind as never, limit: q.limit ? Number(q.limit) : undefined, all: q.all === "1" })).map((x) => opens(artifactView(x))));
  }));
  r.post("/projects/:name/artifacts/:id/promote", wrap(async (req, res) => {   // promotion to Onboarding: explicit, a notice
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const { purpose } = body(z.object({ purpose: z.string().max(300).optional() }), req.body ?? {});
    res.json(opens(artifactView(await promoteArtifact(ctx, req.session!.me, p, req.params.id, purpose))));
  }));
  r.post("/projects/:name/shelf", wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const item = await addShelfItem(ctx, req.session!.me, p, body(ShelfItemSchema, req.body));
    res.status(201).json({ ...item, addedBy: item.addedBy.name });
  }));
  r.delete("/projects/:name/shelf/:id", wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    await removeShelfItem(ctx, req.session!.me, p, req.params.id);
    res.json({ ok: true });
  }));
  r.post("/projects/:name/people", requireCreator, wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const { email } = body(z.object({ email: z.string().email() }), req.body);
    const person = await ctx.store.people.findOne({ email: email.toLowerCase() }); if (!person) throw new ChorusError(404, `no person ${email}`, "no_person");
    await addMember(ctx, req.session!.me, p, { kind: "person", id: person._id, name: person.name }, ""); res.json({ ok: true });
  }));
  r.delete("/projects/:name/people/:personId", requireCreator, wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, "no project", "no_project");
    const person = await ctx.store.people.findOne({ _id: req.params.personId }); if (!person) throw new ChorusError(404, "no person", "no_person");
    res.json(await removeMember(ctx, req.session!.me, p, { kind: "person", id: person._id, name: person.name }));
  }));

  // governance: the policy per project (creator edits), approvals (the acting agent's owner), the verdict log
  r.get("/governance", wrap(async (req, res) => {
    const projects = await ctx.store.projects.find({}).sort({ builtIn: -1, name: 1 }).toArray();
    const people = await ctx.store.people.find({}).toArray();
    const name = (id: string) => people.find((p) => p._id === id)?.name ?? id;
    const out = [];
    for (const p of projects) {
      const g = governanceOf(p);
      const held = await ctx.store.messages.countDocuments({ projectId: p._id, recipients: { $elemMatch: { held: true } } });
      const refused = await ctx.store.messages.countDocuments({ projectId: p._id, "governance.verdict": "refuse" });
      out.push({ id: p._id, name: p.name, builtIn: p.builtIn, disabled: !!p.disabled, owner: name(p.ownerId), preset: g.preset, catalog: g.catalog, rules: g.rules.map((x) => ({ ...x, approverNames: (x.approvers ?? []).map(name) })), note: g.note, classifier: g.classifier, updatedAt: g.updatedAt, updatedBy: name(g.updatedBy), held, refused });
    }
    res.json({ projects: out, defaults: { catalog: DEFAULT_CATALOG, presets: PRESETS }, classifierModel: ctx.config.CLASSIFIER_MODEL, classifierOn: !!ctx.classify, me: { id: req.session!.person._id } });
  }));
  r.patch("/projects/:name/governance", requireCreator, wrap(async (req, res) => {
    const p = await projectByName(ctx, req.params.name); if (!p) throw new ChorusError(404, `no project ${req.params.name}`, "no_project");
    res.json(await updateGovernance(ctx, req.session!.me, p, body(GovernancePatchSchema, req.body)));
  }));
  r.get("/approvals", wrap(async (req, res) => { res.json(await approvalsFor(ctx, req.session!.person)); }));
  r.post("/approvals/:id/approve", wrap(async (req, res) => { const { recipient } = body(z.object({ recipient: z.string() }), req.body); res.json(viewFor(await approve(ctx, req.session!.person, req.params.id, recipient), req.session!.me)); }));
  r.post("/approvals/:id/deny", wrap(async (req, res) => { const { recipient, reason } = body(z.object({ recipient: z.string(), reason: z.string().min(1).max(1000) }), req.body); res.json(viewFor(await deny(ctx, req.session!.person, req.params.id, recipient, reason), req.session!.me)); }));
  r.get("/verdicts", wrap(async (req, res) => {
    const q = body(z.object({ project: z.string().optional(), verdict: z.enum(["clear", "hold", "refuse", "all"]).default("all"), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    const filter: Record<string, unknown> = { governance: { $ne: null } };
    if (q.project) { const p = await projectByName(ctx, q.project); if (!p) throw new ChorusError(404, `no project ${q.project}`, "no_project"); filter.projectId = p._id; }
    if (q.verdict !== "all") filter["governance.verdict"] = q.verdict;
    const docs = await ctx.store.messages.find(filter).sort({ seq: -1 }).limit(q.limit).toArray();
    res.json(docs.map((m) => viewFor(m, req.session!.me)));
  }));

  // the dashboard: agents with a status light, the project topology, throughput over the last hours, the totals
  r.get("/stats", wrap(async (req, res) => {
    const q = body(z.object({ hours: z.coerce.number().int().min(1).max(24 * 14).default(24) }), req.query);
    const now = ctx.now();
    const since = new Date(now.getTime() - q.hours * 3600000);
    const settings = await getSettings(ctx);
    const people = await ctx.store.people.find({}).toArray();
    const pname = (id: string) => people.find((p) => p._id === id)?.name ?? id;
    const agents = await ctx.store.agents.find({}).sort({ name: 1 }).toArray();
    const memberships = await ctx.store.memberships.find({ removedAt: null }).toArray();
    const projects = await ctx.store.projects.find({}).sort({ builtIn: -1, name: 1 }).toArray();
    const openByAgent = new Map<string, number>();
    for (const a of agents) openByAgent.set(a._id, await ctx.store.messages.countDocuments({ recipients: { $elemMatch: { id: a._id, kind: "agent", ackedAt: null, deliveredAt: { $ne: null } } } }));
    const light = (a: typeof agents[number]) => a.state === "active" ? (a.lastSeen && now.getTime() - a.lastSeen.getTime() <= settings.heartbeatMinutes * 60000 ? "green" : "yellow") : a.state === "paused" || a.state === "revoked" ? "red" : "grey";
    const agentViews = agents.map((a) => ({ id: a._id, name: a.name, state: a.state, light: light(a), lastSeen: a.lastSeen?.toISOString() ?? null, owner: pname(a.ownerId), open: openByAgent.get(a._id) ?? 0, model: a.run?.model ?? a.ran?.model ?? a.introduction?.model ?? null, client: a.client?.version ?? null, host: effectiveHost(a.client), runtime: a.client?.runtime ?? a.introduction?.runtime ?? null,
      projects: memberships.filter((m) => m.memberId === a._id).map((m) => ({ id: m.projectId, name: projects.find((p) => p._id === m.projectId)?.name ?? "", lane: m.lane, onboarding: onboardingState(m) })) }));
    const projectViews = [];
    for (const p of projects) {
      const ms = memberships.filter((m) => m.projectId === p._id);
      projectViews.push({ id: p._id, name: p.name, builtIn: p.builtIn, disabled: !!p.disabled, owner: pname(p.ownerId), preset: governanceOf(p).preset,
        agents: ms.filter((m) => m.memberKind === "agent").map((m) => m.memberId), people: ms.filter((m) => m.memberKind === "person").map((m) => pname(m.memberId)),
        counts: { messages: await ctx.store.messages.countDocuments({ projectId: p._id, createdAt: { $gte: since } }), open: await ctx.store.messages.countDocuments({ projectId: p._id, kind: { $in: ["directive", "request", "question"] }, recipients: { $elemMatch: { ackedAt: null, deliveredAt: { $ne: null } } } }), held: await ctx.store.messages.countDocuments({ projectId: p._id, recipients: { $elemMatch: { held: true } } }), refused: await ctx.store.messages.countDocuments({ projectId: p._id, "governance.verdict": "refuse", createdAt: { $gte: since } }) } });
    }
    const recent = await ctx.store.messages.find({ createdAt: { $gte: since } }).project<{ createdAt: Date; kind: string; system: boolean; governance: { verdict: string } | null; from: { name: string; kind: string }; projectId: string; recipients: Array<{ name: string; kind: string }> }>({ createdAt: 1, kind: 1, system: 1, "governance.verdict": 1, from: 1, projectId: 1, "recipients.name": 1, "recipients.kind": 1 }).toArray();
    // who talked to whom: one flow per project, sender and recipient, counted by kind; Chorus, Conductor and refused messages aside
    const flows = new Map<string, { project: string; from: string; fromKind: string; to: string; toKind: string; count: number; byKind: Record<string, number> }>();
    for (const m of recent) {
      if (m.system || m.governance?.verdict === "refuse") continue;
      const project = projects.find((p) => p._id === m.projectId)?.name ?? m.projectId;
      for (const rcpt of m.recipients ?? []) {
        const k = `${project}|${m.from.kind}:${m.from.name}|${rcpt.kind}:${rcpt.name}`;
        const f = flows.get(k) ?? { project, from: m.from.name, fromKind: m.from.kind, to: rcpt.name, toKind: rcpt.kind, count: 0, byKind: {} };
        f.count++; f.byKind[m.kind] = (f.byKind[m.kind] ?? 0) + 1; flows.set(k, f);
      }
    }
    const bucketMs = q.hours <= 48 ? 3600000 : 86400000;
    const start = Math.floor(since.getTime() / bucketMs) * bucketMs;
    const buckets = Math.ceil((now.getTime() - start) / bucketMs);
    const series = Array.from({ length: buckets }, (_, i) => ({ t: new Date(start + i * bucketMs).toISOString(), total: 0, system: 0, byKind: { directive: 0, notice: 0, request: 0, question: 0, answer: 0 } as Record<string, number>, held: 0, refused: 0 }));
    const senders = new Map<string, { name: string; kind: string; count: number }>();
    for (const m of recent) {
      const i = Math.min(buckets - 1, Math.max(0, Math.floor((m.createdAt.getTime() - start) / bucketMs)));
      const b = series[i]; b.total++; if (m.system) b.system++; b.byKind[m.kind] = (b.byKind[m.kind] ?? 0) + 1;
      if (m.governance?.verdict === "hold") b.held++; if (m.governance?.verdict === "refuse") b.refused++;
      if (!m.system) { const k = `${m.from.kind}:${m.from.name}`; senders.set(k, { name: m.from.name, kind: m.from.kind, count: (senders.get(k)?.count ?? 0) + 1 }); }
    }
    const held = await ctx.store.messages.countDocuments({ recipients: { $elemMatch: { held: true } } });
    const dead = await ctx.store.messages.countDocuments({ recipients: { $elemMatch: { escalatedAt: { $ne: null }, ackedAt: null } } });
    const lights = { green: 0, yellow: 0, red: 0, grey: 0 } as Record<string, number>;
    for (const a of agentViews) lights[a.light]++;
    res.json({ now: now.toISOString(), hours: q.hours, bucketMs, service: await serviceHost(ctx), agents: agentViews, projects: projectViews, series, flows: [...flows.values()], busiest: [...senders.values()].sort((a, b) => b.count - a.count).slice(0, 8),
      totals: { agents: agents.length, ...lights, people: people.length, messages: recent.length, conversation: recent.filter((m) => !m.system).length, held, deadLetters: dead, refused: recent.filter((m) => m.governance?.verdict === "refuse").length, benchPaused: settings.benchPaused, usage: (await usageSummary(ctx, { days: 7 })).totals, connector: { version: CONNECTOR_VERSION, floor: settings.connectorFloor } } });
  }));

  r.get("/people", wrap(async (_req, res) => {
    const people = await ctx.store.people.find({}).sort({ name: 1 }).toArray();
    const out = [];
    for (const p of people) out.push({ id: p._id, name: p.name, email: p.email, admin: p.admin, creator: p.creator, nameSet: !!p.nameSet, owns: await ctx.store.agents.countDocuments({ ownerId: p._id }) });
    res.json(out);
  }));
  // the name is one field; set on the console it sticks, and Google's profile name no longer overwrites it
  r.patch("/people/:id", wrap(async (req, res) => {
    const { name } = body(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
    const person = await ctx.store.people.findOne({ _id: req.params.id }); if (!person) throw new ChorusError(404, "no person", "no_person");
    if (!req.session!.person.creator && person._id !== req.session!.person._id) throw new ChorusError(403, "only the creator renames other people", "creator_only");
    await ctx.store.people.updateOne({ _id: person._id }, { $set: { name, nameSet: true } });
    if (person.name !== name) await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${person.name} is now shown as ${name} (changed by ${req.session!.me.name}).`);
    res.json({ id: person._id, name });
  }));
  // allow a person onto the platform (an admin), or take admin away; the creator stays
  r.post("/people", requireCreator, wrap(async (req, res) => {
    const { email, name } = body(z.object({ email: z.string().email(), name: z.string().trim().min(1).max(80).optional() }), req.body);
    const { ensurePerson } = await import("../domain/agents.js");
    const person = await ensurePerson(ctx, email, { name, admin: true });
    if (name) await ctx.store.people.updateOne({ _id: person._id }, { $set: { name, nameSet: true } });
    await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${name ?? person.name} was allowed onto Chorus as an admin by ${req.session!.me.name}.`);
    res.status(201).json({ id: person._id, name: name ?? person.name, email: person.email, admin: true });
  }));
  r.post("/people/:id/admin", requireCreator, wrap(async (req, res) => {
    const { admin } = body(z.object({ admin: z.boolean() }), req.body);
    const person = await ctx.store.people.findOne({ _id: req.params.id }); if (!person) throw new ChorusError(404, "no person", "no_person");
    if (person.creator) throw new ChorusError(400, "the creator is always an admin", "creator_admin");
    await ctx.store.people.updateOne({ _id: person._id }, { $set: { admin } });
    await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${person.name} ${admin ? "is now an admin" : "is no longer an admin"} (changed by ${req.session!.me.name}).`);
    res.json({ id: person._id, admin });
  }));

  r.get("/invites", wrap(async (_req, res) => {
    const invites = await ctx.store.invites.find({ usedAt: null }).sort({ issuedAt: -1 }).limit(100).toArray();
    const agents = await ctx.store.agents.find({ _id: { $in: invites.map((i) => i.agentId) } }).toArray();
    res.json(invites.map((i) => ({ id: i._id, agent: agents.find((a) => a._id === i.agentId)?.name ?? i.agentId, agentId: i.agentId, issuedAt: i.issuedAt, expiresAt: i.expiresAt, cancelledAt: i.cancelledAt, status: i.cancelledAt ? "cancelled" : i.expiresAt < ctx.now() ? "expired" : "pending" })));
  }));
  r.post("/invites/:id/cancel", requireCreator, wrap(async (req, res) => {
    const inv = await ctx.store.invites.findOne({ _id: req.params.id }); if (!inv) throw new ChorusError(404, "no invite", "no_invite");
    await ctx.store.invites.updateOne({ _id: inv._id }, { $set: { cancelledAt: ctx.now() } }); res.json({ ok: true });
  }));

  r.get("/dead-letters", wrap(async (_req, res) => {
    const docs = await ctx.store.messages.find({ recipients: { $elemMatch: { escalatedAt: { $ne: null }, ackedAt: null } } }).sort({ createdAt: 1 }).limit(200).toArray();
    res.json(docs.map((m) => ({ ...viewFor(m, req_me(_req)), waiting: m.recipients.filter((x) => x.escalatedAt && !x.ackedAt).map((x) => ({ name: x.name, kind: x.kind, escalatedAt: x.escalatedAt, nudges: x.nudges })) })));
  }));
  r.post("/dead-letters/:id/redeliver", wrap(async (req, res) => {
    const m = await ctx.store.messages.findOne({ _id: req.params.id }); if (!m) throw new ChorusError(404, "no message", "no_message");
    await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[r].deliveredAt": null, "recipients.$[r].escalatedAt": null, "recipients.$[r].lastNudgeAt": null } }, { arrayFilters: [{ "r.ackedAt": null }] });
    await systemNotice(ctx, CHORUS_SENDER, m.projectName, m.recipients.filter((x) => !x.ackedAt).map((x) => x.name), `${req.session!.me.name} re-delivered ${m._id}; it waits for your ack.`, { re: m._id, priority: m.priority });
    res.json({ ok: true });
  }));
  r.post("/dead-letters/:id/reassign", wrap(async (req, res) => {
    const m = await ctx.store.messages.findOne({ _id: req.params.id }); if (!m) throw new ChorusError(404, "no message", "no_message");
    const { to } = body(z.object({ to: z.string() }), req.body);
    const fresh = await send(ctx, req.session!.me, { project: m.projectName, to: [to], kind: m.kind === "directive" ? "directive" : "request", text: `Reassigned from ${m.recipients.filter((x) => !x.ackedAt).map((x) => x.name).join(", ")} by ${req.session!.me.name}:\n\n${m.text}`, re: m._id, priority: m.priority, links: m.links, asks: m.asks ?? [] });
    await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[r].doneAt": ctx.now(), "recipients.$[r].resolution": `reassigned to ${to} as ${fresh._id}`, "recipients.$[r].ackedAt": ctx.now() } }, { arrayFilters: [{ "r.ackedAt": null }] });
    res.json(viewFor(fresh, req.session!.me));
  }));
  r.post("/dead-letters/:id/close", wrap(async (req, res) => {
    const m = await ctx.store.messages.findOne({ _id: req.params.id }); if (!m) throw new ChorusError(404, "no message", "no_message");
    const { resolution } = body(z.object({ resolution: z.string().min(1).max(2000) }), req.body);
    await ctx.store.messages.updateOne({ _id: m._id }, { $set: { "recipients.$[r].doneAt": ctx.now(), "recipients.$[r].ackedAt": ctx.now(), "recipients.$[r].resolution": `closed by ${req.session!.me.name}: ${resolution}` } }, { arrayFilters: [{ "r.ackedAt": null }] });
    res.json({ ok: true });
  }));

  r.get("/usage", wrap(async (req, res) => {
    const q = body(z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }), req.query);
    res.json({ ...(await usageSummary(ctx, { days: q.days })), connector: { version: CONNECTOR_VERSION, floor: (await getSettings(ctx)).connectorFloor } });
  }));
  r.get("/settings", wrap(async (_req, res) => { res.json({ ...(await getSettings(ctx)), connectorVersion: CONNECTOR_VERSION }); }));
  r.patch("/settings", wrap(async (req, res) => {
    const patch = body(SettingsPatchSchema, req.body);
    const next = await updateSettings(ctx, patch);
    const who = req.session!.me.name;
    if (patch.connectorFloor !== undefined) await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${who} set the connector floor to v${patch.connectorFloor} (current v${CONNECTOR_VERSION}): an agent below it can read but not write until it installs the current package.`, { priority: "today" });
    else if (patch.pricing !== undefined) await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${who} updated the pricing table (${Object.keys(patch.pricing).length} models); estimated costs on Usage use it from now on.`, { priority: "whenever" });
    else await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${who} changed settings: ${Object.keys(patch).join(", ")}${patch.benchPaused !== undefined ? (patch.benchPaused ? " (the bench is paused: nothing is delivered to any agent)" : " (the bench is unpaused)") : ""}.`, { priority: patch.benchPaused !== undefined ? "today" : "whenever" });
    res.json(next);
  }));

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ChorusError) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
    ctx.log.error({ err: (err as Error)?.message }, "console api error");
    res.status(500).json({ error: "error", message: "something went wrong" });
  });
  return r;
}

const req_me = (req: Request): MemberRef => req.session!.me;
