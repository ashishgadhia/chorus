// The Artifacts ledger: one record per thing an agent (or a person) made for people, in a project: a Claude Doc, a page in
// the agent's out tray, a Drive file, a commit, a link. Publishing is silent: the record is on the artifact and in the thread
// it came from, never a notice, so a hundred artifacts do not bury the log. The same address published again in the same
// project is a new version of the same artifact (the earlier one marked superseded), unless it is the same thread saying the
// same thing again. Promotion is the one bridge to Onboarding (the shelf): explicit, by a person's word, and a notice.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "./context.js";
import { ChorusError, ARTIFACT_KINDS, type ArtifactDoc, type ArtifactKind, type MemberRef, type ProjectDoc } from "./types.js";
import { findSecretShape } from "./secrets-screen.js";
import { addShelfItem } from "./projects.js";

export const ArtifactSchema = z.object({
  title: z.string().trim().min(1).max(120),
  kind: z.enum(ARTIFACT_KINDS as [ArtifactKind, ...ArtifactKind[]]),
  url: z.string().trim().url().max(2000).refine((u) => /^https?:\/\//i.test(u), "http or https").optional(),
  path: z.string().trim().max(400).regex(/^out\/[^\0]+$/, "a path in the out tray, out/…").refine((p) => !p.split("/").some((seg) => seg === ".." || seg.startsWith(".")), "no hidden entries, no climbing out").optional(),
  purpose: z.string().trim().max(300).optional(),
  access: z.string().trim().max(120).optional(),
  re: z.string().trim().max(40).optional(),
  supersedes: z.string().trim().max(40).optional(),
}).refine((a) => !!a.url || !!a.path, { message: "an artifact has an address (url) or a place in the out tray (path)" })
  .refine((a) => a.kind !== "page" || !!a.path || !!a.url, { message: "a page names its path in the out tray" });
export type ArtifactInput = z.infer<typeof ArtifactSchema>;

const who = (by: MemberRef): MemberRef => ({ kind: by.kind, id: by.id, name: by.name });
function screened(label: string, s: string | undefined) { if (!s) return; const shape = findSecretShape(s); if (shape) throw new ChorusError(400, `${label} looks like it carries a ${shape}; name the thing, never the value`, "secret_shape"); }

export function artifactView(a: ArtifactDoc) {
  return { id: a._id, project: a.projectName, title: a.title, kind: a.kind, url: a.url, path: a.path, purpose: a.purpose, access: a.access, re: a.re, version: a.version, supersedes: a.supersedes, superseded: !!a.supersededBy, onboarding: !!a.onboardingId, by: a.by.name, byId: a.by.id, createdAt: a.createdAt.toISOString() };
}

/** Record an artifact, silently. The same address (or the same path by the same maker) in the project again is a new version,
 *  except when the same thread names it again: then the record stands. */
export async function publishArtifact(ctx: Ctx, by: MemberRef, project: ProjectDoc, input: unknown): Promise<ArtifactDoc> {
  const a = ArtifactSchema.parse(input);
  screened("the title", a.title); screened("the purpose", a.purpose); screened("the access line", a.access);
  const same = a.url ? { projectId: project._id, url: a.url } : { projectId: project._id, "by.id": by.id, path: a.path! };
  const latest = await ctx.store.artifacts.find({ ...same, supersededBy: null }).sort({ createdAt: -1 }).limit(1).next();
  if (latest && (a.re ?? null) === latest.re && !a.supersedes) return latest;   // the same thread naming it again: one record
  let supersedes: ArtifactDoc | null = latest;
  if (a.supersedes) { supersedes = await ctx.store.artifacts.findOne({ _id: a.supersedes, projectId: project._id }); if (!supersedes) throw new ChorusError(404, "nothing to supersede with that id in this project", "no_artifact"); }
  const doc: ArtifactDoc = {
    _id: `ar_${randomBytes(5).toString("hex")}`, projectId: project._id, projectName: project.name, by: who(by),
    title: a.title, kind: a.kind, url: a.url ?? null, path: a.path ?? null, purpose: a.purpose ?? "", access: a.access ?? "",
    re: a.re ?? null, version: (supersedes?.version ?? 0) + 1, supersedes: supersedes?._id ?? null, supersededBy: null, onboardingId: supersedes?.onboardingId ?? null, createdAt: ctx.now(),
  };
  await ctx.store.artifacts.insertOne(doc);
  if (supersedes) await ctx.store.artifacts.updateOne({ _id: supersedes._id }, { $set: { supersededBy: doc._id } });
  return doc;
}

/** The ledger, newest first: an agent's own across its projects, or a project's; superseded versions only on request. */
export async function listArtifacts(ctx: Ctx, q: { byId?: string; projectId?: string; kind?: ArtifactKind; limit?: number; all?: boolean }): Promise<ArtifactDoc[]> {
  const filter: Record<string, unknown> = {};
  if (q.byId) filter["by.id"] = q.byId;
  if (q.projectId) filter.projectId = q.projectId;
  if (q.kind) filter.kind = q.kind;
  if (!q.all) filter.supersededBy = null;
  return ctx.store.artifacts.find(filter).sort({ createdAt: -1 }).limit(Math.min(500, Math.max(1, q.limit ?? 100))).toArray();
}

export async function artifactById(ctx: Ctx, id: string): Promise<ArtifactDoc | null> { return ctx.store.artifacts.findOne({ _id: id }); }

/** Promotion: the artifact goes on Onboarding (the shelf) with a purpose line, which is a notice, because the reading list
 *  changed. A page has no public address: its onboarding link is its place on the agent's desk, which the console opens. */
export async function promoteArtifact(ctx: Ctx, by: MemberRef, project: ProjectDoc, id: string, purpose?: string): Promise<ArtifactDoc> {
  const a = await ctx.store.artifacts.findOne({ _id: id, projectId: project._id });
  if (!a) throw new ChorusError(404, "no artifact with that id in this project", "no_artifact");
  if (a.onboardingId && (project.shelf ?? []).some((s) => s.id === a.onboardingId)) throw new ChorusError(409, `"${a.title}" is already on Onboarding of ${project.name}`, "shelf_duplicate");
  const url = a.url ?? `${ctx.config.PUBLIC_URL}/api/console/agents/${encodeURIComponent(a.by.id)}/desk/raw/${a.path!.split("/").map(encodeURIComponent).join("/")}`;
  const item = await addShelfItem(ctx, by, project, { title: a.title, url, purpose: purpose?.trim() || a.purpose || undefined, access: a.access || (a.path ? "on the console: the agent's desk" : undefined) });
  await ctx.store.artifacts.updateOne({ _id: a._id }, { $set: { onboardingId: item.id } });
  return { ...a, onboardingId: item.id };
}
