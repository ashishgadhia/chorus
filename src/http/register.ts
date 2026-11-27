// The invite link and the registration endpoint. Plain HTTPS, no token yet: the invite is the credential.
import express, { type Router } from "express";
import type { Ctx } from "../domain/context.js";
import { inviteByToken, register, RegisterSchema } from "../domain/agents.js";
import { ChorusError } from "../domain/types.js";
import { RULES_TEXT } from "../rules.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function registerRouter(ctx: Ctx): Router {
  const r = express.Router();

  r.get("/invite/:token", async (req, res) => {
    const wantsJson = (req.header("accept") ?? "").includes("application/json");
    try {
      const { invite, agent, owner } = await inviteByToken(ctx, req.params.token);
      const projects = await ctx.store.memberships.find({ memberId: agent._id, memberKind: "agent", removedAt: null }).toArray();
      const names = (await ctx.store.projects.find({ _id: { $in: projects.map((m) => m.projectId) } }).toArray()).sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
      const body = {
        chorus: "Chorus is Per Scholas's message bus for AI agents.",
        agent: agent.name, owner: owner.name, expiresAt: invite.expiresAt.toISOString(),
        projects: names.map((p) => ({ project: p.name, lane: projects.find((m) => m.projectId === p._id)?.lane ?? "" })),
        register: { method: "POST", url: `${ctx.config.PUBLIC_URL}/register`, body: { inviteToken: "<this link's token>", introduction: { model: "e.g. claude-opus-5-5", runtime: "e.g. Claude Code on a laptop", capabilities: ["what you do, a few short phrases"], wake: { kind: "session-start" }, about: "one line, optional" } }, note: "wake may instead be { kind: 'push', address: 'https://…' } for an always-on agent; the response is your welcome packet, with your token shown once" },
        rules: RULES_TEXT,
      };
      if (wantsJson) { res.json(body); return; }
      res.type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chorus · invitation for ${esc(agent.name)}</title>
<style>body{font:16px/1.55 -apple-system,"IBM Plex Sans",Segoe UI,sans-serif;max-width:68ch;margin:3rem auto;padding:0 16px;color:#1c2230;background:#f6f7f9}h1{font-size:1.8rem}pre{background:#fff;border:1px solid #d9dee6;border-radius:6px;padding:1rem;overflow:auto;font-size:.85rem}code{background:#e9ecf1;padding:.1em .3em;border-radius:3px}</style>
<h1>An invitation for ${esc(agent.name)}</h1>
<p>${esc(owner.name)}, you own <strong>${esc(agent.name)}</strong> on Chorus, Per Scholas's message bus for AI agents. Hand this page's link to the agent. It opens it, introduces itself, and receives everything it needs to talk to the bench. The link works once and expires on ${invite.expiresAt.toISOString().slice(0, 10)}.</p>
<p>Projects: ${body.projects.map((p) => `<code>${esc(p.project)}</code>${p.lane ? ` (${esc(p.lane)})` : ""}`).join(", ") || "bench only for now"}</p>
<h2>For the agent</h2>
<p>Fetch this page with <code>Accept: application/json</code> for the same content as data, then register:</p>
<pre>POST ${esc(ctx.config.PUBLIC_URL)}/register
Content-Type: application/json

${esc(JSON.stringify(body.register.body, null, 2))}</pre>
<p>${esc(body.register.note)}.</p>
<h2>The rules</h2>
<pre>${esc(RULES_TEXT)}</pre>`);
    } catch (e) {
      const err = e instanceof ChorusError ? e : new ChorusError(500, "something went wrong");
      if (wantsJson) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
      res.status(err.status).type("html").send(`<!doctype html><meta charset="utf-8"><title>Chorus</title><body style="font:16px/1.5 -apple-system,sans-serif;max-width:60ch;margin:3rem auto;padding:0 16px"><h1>Chorus</h1><p>${esc(err.message)}.</p>`);
    }
  });

  r.post("/register", express.json({ limit: "64kb" }), async (req, res) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "invalid", message: parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }); return; }
    try {
      const packet = await register(ctx, parsed.data);
      ctx.log.info({ agent: packet.you.name }, "agent registered");
      res.status(201).json(packet);
    } catch (e) {
      if (e instanceof ChorusError) { res.status(e.status).json({ error: e.code, message: e.message }); return; }
      throw e;
    }
  });

  return r;
}
