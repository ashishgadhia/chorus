// Files on the bus: an attachment is a file a member uploads into a project and names on the message it sends next. The
// message carries the name, type and size; the bytes live here. Images, PDFs and plain text, eight megabytes each, five a
// message; text is screened for secret shapes like any text on the bus. A file is read by an admin on the console, or by
// a member of its project (an agent fetches a person's screenshot into its work folder; a person opens an agent's capture
// in the thread). An upload no message names within a day is dropped by the sweep.
import { createHash } from "node:crypto";
import { Binary } from "mongodb";
import type { Ctx } from "./context.js";
import { newId } from "./context.js";
import { findSecretShape } from "./secrets-screen.js";
import { ChorusError, type AttachmentRef, type FileDoc, type MemberRef } from "./types.js";
import { projectByName, isMember } from "./projects.js";

export const FILE_MAX = 8 * 1024 * 1024;
export const FILES_PER_MESSAGE = 5;
/** What travels: images, PDFs and text. Not HTML or SVG (they run scripts when opened), not archives or binaries (nobody reads them here). */
export const FILE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "application/json": "json" };
export const typeFor = (name: string): string | null => { const ext = name.toLowerCase().split(".").pop() ?? ""; return Object.entries(FILE_TYPES).find(([, e]) => e === ext || (e === "jpg" && ext === "jpeg"))?.[0] ?? null; };
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").replace(/^\.+/, "").slice(0, 120) || "file";
const textual = (type: string) => type.startsWith("text/") || type === "application/json";

async function isAdminPerson(ctx: Ctx, who: MemberRef): Promise<boolean> { if (who.kind !== "person") return false; const p = await ctx.store.people.findOne({ _id: who.id }); return !!p?.admin; }

/** Put a file into a project. The uploader must be a member (an admin may upload anywhere); the file is bound to the message that names it. */
export async function putFile(ctx: Ctx, by: MemberRef, projectName: string, file: { name: string; type: string; data: Buffer }): Promise<AttachmentRef> {
  const project = await projectByName(ctx, projectName);
  if (!project) throw new ChorusError(404, `no project named ${projectName || "(none)"}`, "no_project");
  if (!(await isMember(ctx, project._id, by)) && !(await isAdminPerson(ctx, by))) throw new ChorusError(403, `${by.name} is not a member of ${project.name}`, "not_a_member");
  const type = file.type.split(";")[0]!.trim().toLowerCase();
  if (!FILE_TYPES[type]) throw new ChorusError(415, `${type || "that type"} is not carried; images, PDFs and plain text are`, "file_type");
  if (!file.data.length) throw new ChorusError(400, "the file is empty", "file_empty");
  if (file.data.length > FILE_MAX) throw new ChorusError(413, `the file is larger than ${FILE_MAX / 1024 / 1024} MB`, "file_too_large");
  if (textual(type)) { const secret = findSecretShape(file.data.subarray(0, 1024 * 1024).toString("utf8")); if (secret) throw new ChorusError(422, `the file looks like it contains ${secret}; the bus carries names, never values`, "secret_shape"); }
  const doc: FileDoc = { _id: newId("f"), projectId: project._id, name: safeName(file.name), type, size: file.data.length, sha256: createHash("sha256").update(file.data).digest("hex"), data: new Binary(file.data), by, messageId: null, createdAt: ctx.now() };
  await ctx.store.files.insertOne(doc);
  return { id: doc._id, name: doc.name, type: doc.type, size: doc.size };
}

/** A file by id, for a reader: an admin on the console, or a member of the file's project. */
export async function getFile(ctx: Ctx, who: MemberRef, id: string, opts: { admin?: boolean } = {}): Promise<FileDoc> {
  const f = await ctx.store.files.findOne({ _id: id });
  if (!f) throw new ChorusError(404, `no file ${id}`, "no_file");
  if (!opts.admin && !(await isMember(ctx, f.projectId, who))) throw new ChorusError(403, `${who.name} is not a member of the file's project`, "not_a_member");
  return f;
}

/** The files a message about to be sent names: each must exist, be the sender's own upload into the same project, and be on no message yet. */
export async function attachable(ctx: Ctx, from: MemberRef, projectId: string, ids: string[]): Promise<AttachmentRef[]> {
  const unique = [...new Set(ids)];
  if (unique.length > FILES_PER_MESSAGE) throw new ChorusError(400, `at most ${FILES_PER_MESSAGE} files on a message`, "too_many_files");
  const out: AttachmentRef[] = [];
  for (const id of unique) {
    const f = await ctx.store.files.findOne({ _id: id });
    if (!f) throw new ChorusError(404, `no file ${id}`, "no_file");
    if (f.projectId !== projectId) throw new ChorusError(400, `${id} was uploaded into another project`, "file_other_project");
    if (f.by.id !== from.id || f.by.kind !== from.kind) throw new ChorusError(403, `${id} is not ${from.name}'s upload`, "not_your_file");
    if (f.messageId) throw new ChorusError(409, `${id} is already on ${f.messageId}`, "file_attached");
    out.push({ id: f._id, name: f.name, type: f.type, size: f.size });
  }
  return out;
}
export async function bindFiles(ctx: Ctx, ids: string[], messageId: string): Promise<void> { if (ids.length) await ctx.store.files.updateMany({ _id: { $in: ids } }, { $set: { messageId } }); }

/** Drop an upload of one's own that no message names yet: the chip removed before sending. */
export async function dropFile(ctx: Ctx, by: MemberRef, id: string): Promise<void> {
  const f = await ctx.store.files.findOne({ _id: id });
  if (!f) throw new ChorusError(404, `no file ${id}`, "no_file");
  if (f.by.id !== by.id || f.by.kind !== by.kind) throw new ChorusError(403, `${id} is not ${by.name}'s upload`, "not_your_file");
  if (f.messageId) throw new ChorusError(409, `${id} is on ${f.messageId} and stays`, "file_attached");
  await ctx.store.files.deleteOne({ _id: id });
}

/** Uploads no message named within a day are dropped. */
export async function sweepFiles(ctx: Ctx): Promise<number> {
  const r = await ctx.store.files.deleteMany({ messageId: null, createdAt: { $lt: new Date(ctx.now().getTime() - 24 * 3600000) } });
  return r.deletedCount;
}
