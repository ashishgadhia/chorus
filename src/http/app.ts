// The one Express app: health, the invite page and registration, the MCP server, sign-in, the console API, the console.
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import path from "node:path";
import fs from "node:fs";
import type { Ctx } from "../domain/context.js";
import { authRouter, sessionMiddleware } from "./auth.js";
import { registerRouter } from "./register.js";
import { mcpHandler } from "./mcp.js";
import { filesRouter } from "./files.js";
import { consoleApi } from "./console-api.js";
import { ChorusError } from "../domain/types.js";

export function buildApp(ctx: Ctx, opts: { consoleDir?: string } = {}): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: false }));

  app.get("/health", async (_req, res) => {
    try { await ctx.store.db.command({ ping: 1 }); res.json({ ok: true, service: "chorus", env: ctx.config.DEPLOY_ENV }); }
    catch { res.status(503).json({ ok: false }); }
  });

  app.use(registerRouter(ctx));
  app.all("/mcp", express.json({ limit: "1mb" }), (req, res, next) => mcpHandler(ctx)(req, res).catch(next));
  app.use(filesRouter(ctx));   // attachments for agents: PUT /files, GET /files/:id, the bearer token as on /mcp
  app.use(sessionMiddleware(ctx));
  app.use(authRouter(ctx));
  app.use("/api/console", consoleApi(ctx));

  const consoleDir = opts.consoleDir ?? path.resolve(process.cwd(), "apps/console/dist");
  if (fs.existsSync(consoleDir)) {
    app.use("/console", express.static(consoleDir, { index: "index.html" }));
    app.get("/console/*", (_req, res) => res.sendFile(path.join(consoleDir, "index.html")));
  } else {
    app.get("/console", (_req, res) => res.type("html").send("<!doctype html><title>Chorus</title><p style='font-family:sans-serif;margin:3rem'>The console is not built here. The API is at /api/console.</p>"));
  }
  const packageDir = path.resolve(process.cwd(), "package"); // the connector an agent installs: the command line, the hooks, the readme
  if (fs.existsSync(packageDir)) app.use("/package", express.static(packageDir, { index: ["README.md"], setHeaders: (res, p) => { if (p.endsWith(".mjs")) res.type("text/javascript"); else if (p.endsWith(".md")) res.type("text/markdown"); } }));
  app.get("/", (_req, res) => res.redirect("/console"));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ChorusError) { res.status(err.status).json({ error: err.code, message: err.message }); return; }
    ctx.log.error({ err: (err as Error)?.message, stack: (err as Error)?.stack }, "unhandled");
    res.status(500).json({ error: "error", message: "something went wrong" });
  });
  return app;
}
