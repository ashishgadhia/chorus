// Who is at the console: Google sign-in limited to the allowed domain and the admin list, carried in a signed
// cookie. A dev mint (never in production) lets tests and local runs sign in as an admin without Google.
import type { Request, Response, NextFunction, Router } from "express";
import express from "express";
import { SignJWT, jwtVerify, createRemoteJWKSet } from "jose";
import { randomBytes } from "node:crypto";
import type { Ctx } from "../domain/context.js";
import { ensurePerson, personRef } from "../domain/agents.js";
import type { PersonDoc, MemberRef } from "../domain/types.js";

const COOKIE = "chorus_session";
const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export interface Session { person: PersonDoc; me: MemberRef }
declare module "express-serve-static-core" { interface Request { session?: Session } }

function secret(ctx: Ctx): Uint8Array {
  const s = ctx.config.SESSION_SECRET ?? (ctx.config.DEPLOY_ENV === "production" ? "" : "local-session-secret-not-for-production");
  if (!s) throw new Error("SESSION_SECRET is required");
  return new TextEncoder().encode(s);
}

async function issueCookie(ctx: Ctx, res: Response, person: PersonDoc) {
  const jwt = await new SignJWT({ pid: person._id }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("12h").sign(secret(ctx));
  res.cookie(COOKIE, jwt, { httpOnly: true, sameSite: "lax", secure: ctx.config.DEPLOY_ENV === "production", maxAge: 12 * 3600 * 1000, path: "/" });
}

/** The session a cookie header names, when it names an admin; null otherwise. Shared by the middleware and the
 *  terminal relay, which authenticates a WebSocket upgrade the same way. */
export async function sessionFromCookie(ctx: Ctx, cookieHeader: string | undefined): Promise<Session | null> {
  try {
    const m = (cookieHeader ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    const jwt = m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : null;
    if (!jwt) return null;
    const { payload } = await jwtVerify(jwt, secret(ctx));
    const person = await ctx.store.people.findOne({ _id: String(payload.pid) });
    return person && person.admin ? { person, me: personRef(person) } : null;
  } catch { return null; }   // an invalid cookie is simply no session
}

/** Attach req.session when a valid cookie names an admin. Never fails the request by itself. */
export function sessionMiddleware(ctx: Ctx) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const s = await sessionFromCookie(ctx, req.header("cookie"));
    if (s) req.session = s;
    next();
  };
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session) { res.status(401).json({ error: "sign in", message: "the console needs an admin sign-in" }); return; }
  next();
}
export function requireCreator(req: Request, res: Response, next: NextFunction) {
  if (!req.session) { res.status(401).json({ error: "sign in" }); return; }
  if (!req.session.person.creator) { res.status(403).json({ error: "creator only", message: "only the creator can do this" }); return; }
  next();
}

/** Admins come from configuration; the creator is one of them. Called at boot so the roster exists before anyone signs in. */
export async function seedPeople(ctx: Ctx) {
  for (const email of ctx.config.admins) {
    const existing = await ctx.store.people.findOne({ email });
    const creator = email === ctx.config.CREATOR_EMAIL.toLowerCase();
    if (existing) { if (creator && (!existing.admin || !existing.creator)) await ctx.store.people.updateOne({ _id: existing._id }, { $set: { admin: true, creator: true } }); continue; }
    await ensurePerson(ctx, email, { admin: true, creator });
  }
}

export function authRouter(ctx: Ctx): Router {
  const r = express.Router();
  const states = new Map<string, number>();
  const cfg = ctx.config;

  r.get("/auth/google", (req, res) => {
    if (!cfg.GOOGLE_CLIENT_ID) { res.status(503).send("Google sign-in is not configured"); return; }
    const state = randomBytes(16).toString("hex");
    states.set(state, Date.now());
    for (const [k, t] of states) if (Date.now() - t > 600000) states.delete(k);
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.searchParams.set("client_id", cfg.GOOGLE_CLIENT_ID);
    u.searchParams.set("redirect_uri", `${cfg.PUBLIC_URL}/auth/google/callback`);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", "openid email profile");
    u.searchParams.set("hd", cfg.ALLOWED_DOMAIN);
    u.searchParams.set("state", state);
    u.searchParams.set("prompt", "select_account");
    res.redirect(u.toString());
  });

  r.get("/auth/google/callback", async (req, res) => {
    try {
      const { code, state } = req.query as Record<string, string>;
      if (!state || !states.delete(state)) { res.status(400).send("sign-in expired; start again"); return; }
      const tr = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: cfg.GOOGLE_CLIENT_ID!, client_secret: cfg.GOOGLE_CLIENT_SECRET!, redirect_uri: `${cfg.PUBLIC_URL}/auth/google/callback`, grant_type: "authorization_code" }) });
      if (!tr.ok) { ctx.log.warn({ status: tr.status }, "google token exchange failed"); res.status(502).send("Google did not complete the sign-in"); return; }
      const { id_token } = (await tr.json()) as { id_token: string };
      const { payload } = await jwtVerify(id_token, GOOGLE_JWKS, { issuer: ["https://accounts.google.com", "accounts.google.com"], audience: cfg.GOOGLE_CLIENT_ID });
      const email = String(payload.email ?? "").toLowerCase();
      const hd = String(payload.hd ?? email.split("@")[1] ?? "");
      if (!payload.email_verified || hd !== cfg.ALLOWED_DOMAIN) { res.status(403).send(`Chorus is for ${cfg.ALLOWED_DOMAIN} accounts`); return; }
      const person = await ctx.store.people.findOne({ email });
      if (!person || !person.admin) { res.status(403).send("this account is not on the admin list"); return; }
      if (payload.name && !person.nameSet && person.name === email.split("@")[0]) await ctx.store.people.updateOne({ _id: person._id }, { $set: { name: String(payload.name) } });
      await issueCookie(ctx, res, person);
      res.redirect("/console");
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, "google sign-in failed");
      res.status(400).send("sign-in failed; start again");
    }
  });

  if (cfg.DEPLOY_ENV !== "production" && cfg.DEV_MINT_SECRET) {
    r.post("/auth/dev/session", express.json(), async (req, res) => {
      if (req.header("x-dev-mint") !== cfg.DEV_MINT_SECRET) { res.status(403).json({ error: "bad mint" }); return; }
      const email = String(req.body?.email ?? "").toLowerCase();
      const person = await ctx.store.people.findOne({ email });
      if (!person || !person.admin) { res.status(404).json({ error: "no such admin" }); return; }
      await issueCookie(ctx, res, person);
      res.json({ ok: true, person: { id: person._id, name: person.name, admin: person.admin, creator: person.creator } });
    });
  }

  r.post("/auth/signout", (_req, res) => { res.clearCookie(COOKIE, { path: "/" }); res.json({ ok: true }); });
  return r;
}
