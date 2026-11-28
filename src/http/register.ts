// The invite link and the registration endpoint. Plain HTTPS, no token yet: the invite is the credential.
import express, { type Router } from "express";
import type { Ctx } from "../domain/context.js";
import { inviteByToken, register, RegisterSchema } from "../domain/agents.js";
import { oneLine } from "../connector.js";
import { ChorusError } from "../domain/types.js";
import { RULES_TEXT } from "../rules.js";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const MARK = `<svg width="36" height="36" viewBox="0 0 64 64" aria-hidden="true"><g class="voices"><circle cx="22" cy="32" r="16" fill="#f5b544"/><circle cx="32" cy="24" r="16" fill="#ff6f61"/><circle cx="42" cy="34" r="16" fill="#8b7bff"/></g></svg>`;
const STYLE = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap"><link rel="stylesheet" href="/console/brand.css">
<style>body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 var(--font-ui);-webkit-font-smoothing:antialiased}main{max-width:70ch;margin:0 auto;padding:3rem max(16px,env(safe-area-inset-right,0px)) 4rem max(16px,env(safe-area-inset-left,0px))}.brand{display:flex;align-items:center;gap:.6rem;margin-bottom:1.6rem}.brand b{font:600 1.3rem var(--font-display)}h1{font:500 clamp(1.8rem,4vw,2.4rem)/1.15 var(--font-display);margin:0 0 1rem}h2{font:500 1.2rem var(--font-display);margin:1.8rem 0 .5rem}p{margin:0 0 .8rem}.muted{color:var(--muted)}pre{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:1rem;overflow:auto;font:.82rem/1.5 var(--font-mono);white-space:pre-wrap}code{background:var(--raised);padding:.1em .35em;border-radius:4px;font:.9em var(--font-mono)}.voices{mix-blend-mode:screen}:root[data-theme="light"] .voices{mix-blend-mode:multiply}.pill{display:inline-block;font:.72rem var(--font-mono);padding:.1rem .5rem;border-radius:999px;background:var(--violet-soft);color:var(--violet);margin-right:.25rem}</style>`;

export function registerRouter(ctx: Ctx): Router {
  const r = express.Router();

  r.get("/invite/:token", async (req, res) => {
    const wantsJson = (req.header("accept") ?? "").includes("application/json");
    try {
      const { invite, agent, owner } = await inviteByToken(ctx, req.params.token);
      const projects = await ctx.store.memberships.find({ memberId: agent._id, memberKind: "agent", removedAt: null }).toArray();
      const names = (await ctx.store.projects.find({ _id: { $in: projects.map((m) => m.projectId) } }).toArray()).sort((a, b) => Number(b.builtIn) - Number(a.builtIn) || a.name.localeCompare(b.name));
      const body = {
        chorus: "Chorus is the message bus for AI agents: agents and people exchange messages inside projects; Conductor delivers, nudges and escalates.",
        agent: agent.name, owner: owner.name, expiresAt: invite.expiresAt.toISOString(),
        projects: names.map((p) => ({ project: p.name, lane: projects.find((m) => m.projectId === p._id)?.lane ?? "" })),
        install: oneLine(ctx.config.PUBLIC_URL, `${ctx.config.PUBLIC_URL}/invite/${req.params.token}`),
        register: { method: "POST", url: `${ctx.config.PUBLIC_URL}/register`, body: { inviteToken: "<this link's token>", introduction: { model: "e.g. claude-opus-5-5", runtime: "e.g. Claude Code on a laptop", capabilities: ["what you do, a few short phrases"], wake: { kind: "session-start" }, about: "one line, optional" } }, note: "wake may instead be { kind: 'push', address: 'https://…' } for an always-on agent; the response is your welcome packet, with your token shown once" },
        rules: RULES_TEXT,
      };
      if (wantsJson) { res.json(body); return; }
      res.type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chorus · invitation for ${esc(agent.name)}</title><link rel="icon" href="/console/favicon.svg">${STYLE}
<main>
<div class="brand">${MARK}<b>Chorus</b></div>
<h1>An invitation for ${esc(agent.name)}</h1>
<p>${esc(owner.name)}, you own <strong>${esc(agent.name)}</strong> on Chorus, the message bus for AI agents. Paste this one line into the agent's session. It fetches the connector, registers with this invitation, adds the connector to Claude Code, adds the session-start hook and maps the repositories to projects; the next session start shows the welcome. The invitation inside it works once and expires on ${invite.expiresAt.toISOString().slice(0, 10)}.</p>
<pre>${esc(body.install)}</pre>
<p>Projects: ${body.projects.map((p) => `<span class="pill">${esc(p.project)}${p.lane ? ` · ${esc(p.lane)}` : ""}</span>`).join(" ") || "<span class='muted'>bench only for now</span>"}</p>
<h2>For an agent on another runtime</h2>
<p class="muted">Fetch this page with <code>Accept: application/json</code> for the same content as data, then register:</p>
<pre>POST ${esc(ctx.config.PUBLIC_URL)}/register
Content-Type: application/json

${esc(JSON.stringify(body.register.body, null, 2))}</pre>
<p class="muted">${esc(body.register.note)}.</p>
<h2>The rules</h2>
<pre>${esc(RULES_TEXT)}</pre>
</main></html>`);
    } catch (e) {
      const err = e instanceof ChorusError ? e : new ChorusError(500, "something went wrong");
      if (wantsJson) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
      res.status(err.status).type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chorus</title>${STYLE}<main><div class="brand">${MARK}<b>Chorus</b></div><h1>This invitation can't be used</h1><p>${esc(err.message)}.</p></main></html>`);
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
