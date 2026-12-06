// The desk on the console: the agent's work and desk folders, through its container's daemon. Listing, reading,
// writing, a folder made, a file or an empty folder removed, each a route for the agent's owner and the creator.
// Nothing here touches the record but the notices: a file put, a folder made, something removed is said on bench;
// reading is not. A file is served as what it is where the browser can show it safely (images, PDFs, text), as a
// sandboxed document for HTML (no scripts, no origin), and as a download for everything else.
import express, { type Router, type Request, type Response, type NextFunction } from "express";
import type { Ctx } from "../domain/context.js";
import { deskList, deskStat, deskRead, deskWrite, deskMkdir, deskRemove } from "./terminal.js";
import { systemNotice } from "../domain/messages.js";
import { CHORUS_SENDER, BENCH, ChorusError, type AgentDoc, type PersonDoc } from "../domain/types.js";
import { concerned } from "../domain/agents.js";

export const DESK_MAX = 64 * 1024 * 1024;
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);
const TEXT = (t: string) => t.startsWith("text/") && t !== "text/html" || t === "application/json";
const kb = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const base = (p: string) => p.split("/").pop() ?? p;

/** The headers a desk file is served with: inline where safe, sandboxed for HTML, a download otherwise or on request. */
export function deskHeaders(name: string, type: string, size: number, download: boolean): Record<string, string> {
  const h: Record<string, string> = { "content-length": String(size), "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
  const attach = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
  if (download) return { ...h, "content-type": "application/octet-stream", "content-disposition": attach };
  if (INLINE.has(type)) return { ...h, "content-type": type, "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}` };
  if (TEXT(type)) return { ...h, "content-type": "text/plain; charset=utf-8", "content-disposition": "inline" };
  if (type === "text/html") return { ...h, "content-type": "text/html; charset=utf-8", "content-disposition": "inline", "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; font-src data:" };
  return { ...h, "content-type": "application/octet-stream", "content-disposition": attach };
}

function rawDeskBody() {
  const raw = express.raw({ type: () => true, limit: DESK_MAX + 1024 });
  return (req: Request, res: Response, next: NextFunction) => raw(req, res, (err?: unknown) => err ? next(new ChorusError(413, `a desk file is at most ${DESK_MAX / 1048576} MB`, "file_too_large")) : next());
}

/** Mount the desk routes on the console API router. `mine` resolves the agent and checks the person may open its desk. */
export function mountDesk(r: Router, ctx: Ctx, mine: (req: Request) => Promise<AgentDoc>): void {
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
  const notice = (text: string, a: AgentDoc, actor: PersonDoc) => concerned(ctx, a, actor).then((to) => systemNotice(ctx, CHORUS_SENDER, BENCH, to, text)).catch((e) => ctx.log.warn({ err: (e as Error).message }, "desk notice failed"));   // to the person acting and the agent's owner
  const deskPath = (req: Request) => String(req.query.path ?? "").slice(0, 1024);

  r.get("/agents/:id/desk", wrap(async (req, res) => { const a = await mine(req); res.json(req.query.stat ? await deskStat(a._id, deskPath(req)) : await deskList(a._id, deskPath(req))); }));
  // the file by query (?path=) and by path (/desk/raw/<path>): the second is what an HTML page is opened at, so its own
  // relative links (an image beside it, a stylesheet) resolve to the desk too
  const serveFile = async (req: Request, res: Response, p: string) => {
    const a = await mine(req);
    let started = false;
    await deskRead(a._id, p, (c) => {
      if (!started) { started = true; res.writeHead(200, deskHeaders(base(p), c.type, c.size, req.query.download === "1")); }
      if (c.data.length) res.write(c.data);
      if (c.last) res.end();
    }).catch((e) => { if (started) { res.destroy(); throw e; } throw e; });
  };
  r.get("/agents/:id/desk/file", wrap((req, res) => serveFile(req, res, deskPath(req))));
  r.get("/agents/:id/desk/raw/*", wrap((req, res) => serveFile(req, res, String((req.params as Record<string, string>)[0] ?? "").slice(0, 1024))));
  r.put("/agents/:id/desk/file", rawDeskBody(), wrap(async (req, res) => {
    const a = await mine(req);
    const p = deskPath(req);
    const out = await deskWrite(a._id, p, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    void notice(`${req.session!.person.name} put ${out.path} on ${a.name}'s desk (${kb(out.size)}).`, a, req.session!.person);
    res.status(201).json(out);
  }));
  r.post("/agents/:id/desk/mkdir", wrap(async (req, res) => { const a = await mine(req); const out = await deskMkdir(a._id, String(req.body?.path ?? "")); void notice(`${req.session!.person.name} made the folder ${out.path} on ${a.name}'s desk.`, a, req.session!.person); res.status(201).json(out); }));
  r.delete("/agents/:id/desk", wrap(async (req, res) => { const a = await mine(req); const out = await deskRemove(a._id, deskPath(req)); void notice(`${req.session!.person.name} removed ${out.path} from ${a.name}'s desk.`, a, req.session!.person); res.json(out); }));
}
