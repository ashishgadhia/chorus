// Attachments for agents: an agent uploads a capture into a project (PUT /files?project=&name=&type=, the bytes as the
// body) and names it on the message it sends next; it fetches a person's attachment by id (GET /files/:id) into its
// work folder. The bearer token is the agent, as on /mcp. The console's own routes for people are on /api/console/files.
import express, { type Router, type Request, type Response, type NextFunction } from "express";
import type { Ctx } from "../domain/context.js";
import { agentByToken, ref } from "../domain/agents.js";
import { putFile, getFile, FILE_MAX, typeFor } from "../domain/files.js";
import { ChorusError, type FileDoc } from "../domain/types.js";

/** The raw body up to the file limit; over it is a 413 in the bus's own words. */
export function rawFileBody() {
  const raw = express.raw({ type: () => true, limit: FILE_MAX + 1024 });
  return (req: Request, res: Response, next: NextFunction) => raw(req, res, (err?: unknown) => err ? next(new ChorusError(413, `the file is larger than ${FILE_MAX / 1024 / 1024} MB`, "file_too_large")) : next());
}
/** The upload's name and type: the query says, the name's extension says, the content type says, in that order. */
export function uploadMeta(req: Request): { project: string; name: string; type: string } {
  const name = String(req.query.name ?? "file");
  const ct = (req.header("content-type") ?? "").split(";")[0]!.trim();
  const type = String(req.query.type ?? typeFor(name) ?? (ct && ct !== "application/octet-stream" ? ct : ""));
  return { project: String(req.query.project ?? ""), name, type };
}
export function sendFile(res: Response, f: FileDoc): void {
  res.setHeader("content-type", f.type);
  res.setHeader("content-length", String(f.size));
  res.setHeader("content-disposition", `${f.type.startsWith("image/") || f.type === "application/pdf" ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader("cache-control", "private, max-age=3600");
  res.end(Buffer.from(f.data.buffer));
}

export function filesRouter(ctx: Ctx): Router {
  const r = express.Router();
  const agentOf = async (req: Request) => {
    const auth = req.header("authorization") ?? "";
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    const agent = token ? await agentByToken(ctx, token) : null;
    if (!agent || agent.state !== "active") throw new ChorusError(401, "a Chorus agent token is required (Authorization: Bearer ch_…)", "unauthorized");
    return agent;
  };
  r.put("/files", rawFileBody(), async (req, res, next) => {
    try { const agent = await agentOf(req); const { project, name, type } = uploadMeta(req); res.status(201).json(await putFile(ctx, ref(agent), project, { name, type, data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0) })); }
    catch (e) { next(e); }
  });
  r.get("/files/:id", async (req, res, next) => {
    try { const agent = await agentOf(req); sendFile(res, await getFile(ctx, ref(agent), req.params.id)); }
    catch (e) { next(e); }
  });
  return r;
}
