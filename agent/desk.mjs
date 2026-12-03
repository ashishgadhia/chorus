// The desk: the agent's files, on the console. Three folders of the agent's home are visible to its owner and the
// creator through the daemon: `in` (the in tray: what the owner hands the agent, every attachment pasted in Chat
// included), `out` (the out tray: what the agent made for the owner) and `work` (the workbench: where it runs, its
// repositories and scratch). Nothing else of the home is reachable here: not the sign-in, not the token, not the
// memory, and no hidden entry anywhere under the roots. Paths are relative, root first ("out/report.pdf");
// every one is checked against the real path of its root, so a link that points out of the folder is refused.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export const DESK_MAX = 64 * 1024 * 1024;   // one file, read or written, at most
export const CHUNK = 128 * 1024;            // bytes per frame on the wire (base64 keeps a frame under the relay's limit)

const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", html: "text/html", htm: "text/html", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
  js: "text/javascript", mjs: "text/javascript", ts: "text/plain", tsx: "text/plain", css: "text/css", yaml: "text/plain", yml: "text/plain", xml: "text/xml", log: "text/plain", sh: "text/plain",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip", mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav",
};
/** The content type a name suggests, by its extension; unknown is application/octet-stream. */
export const typeOf = (name) => TYPES[String(name).toLowerCase().split(".").pop() ?? ""] ?? "application/octet-stream";

export class DeskError extends Error { constructor(status, message) { super(message); this.status = status; } }

/** A desk over two roots. `roots` maps the visible name to the absolute folder: { work: "/home/node/work", desk: "/home/node/desk" }. */
export function makeDesk(roots) {
  const names = Object.keys(roots);
  for (const n of names) fs.mkdirSync(roots[n], { recursive: true });

  /** Split and check a relative path: root first, no empty, dot or hidden segments. Returns { root, rel, abs } or throws. */
  function resolve(rel, { mustExist = true } = {}) {
    const clean = String(rel ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (clean === "") return { root: null, rel: "", abs: null };
    if (clean.startsWith("/")) throw new DeskError(400, `a desk path is relative: ${names.map((n) => `${n}/…`).join(", ")}`);
    const parts = clean.split("/");
    const root = parts[0];
    if (!names.includes(root)) throw new DeskError(400, `a desk path starts with ${names.join(" or ")}`);
    for (const p of parts.slice(1)) {
      if (p === "" || p === "." || p === "..") throw new DeskError(400, "a desk path has no empty, . or .. parts");
      if (p.startsWith(".")) throw new DeskError(403, "hidden entries are not on the desk");
      if (p.length > 255) throw new DeskError(400, "a name is at most 255 characters");
    }
    const base = fs.realpathSync(roots[root]);
    const abs = path.resolve(base, ...parts.slice(1));
    if (abs !== base && !abs.startsWith(base + path.sep)) throw new DeskError(403, "that path is not on the desk");
    // a link inside the folder that points out of it is refused: the real path of what exists must stay under the root
    let existing = abs;   // for a new path, the nearest ancestor that exists must stay under the root
    if (!mustExist) while (existing !== base && !fs.existsSync(existing)) existing = path.dirname(existing);
    try {
      const real = fs.realpathSync(existing);
      if (real !== base && !real.startsWith(base + path.sep)) throw new DeskError(403, "that path leads out of the desk");
    } catch (e) {
      if (e instanceof DeskError) throw e;
      if (e && e.code === "ENOENT") throw new DeskError(404, `${clean} is not there`);
      throw new DeskError(500, String(e?.message ?? e));
    }
    return { root, rel: clean, abs };
  }

  const entry = async (dir, name, base) => {
    let st; try { st = await fsp.lstat(path.join(dir, name)); } catch { return null; }
    if (st.isSymbolicLink()) {   // a link is shown only when it stays inside its root
      let real; try { real = await fsp.realpath(path.join(dir, name)); st = await fsp.stat(real); } catch { return null; }
      if (base && real !== base && !real.startsWith(base + path.sep)) return null;
    }
    if (!st.isFile() && !st.isDirectory()) return null;
    return { name, kind: st.isDirectory() ? "dir" : "file", size: st.isDirectory() ? 0 : st.size, mtime: st.mtime.toISOString(), ...(st.isFile() ? { type: typeOf(name) } : {}) };
  };

  return {
    roots: names,
    /** The entries of a folder, folders first, by name; "" lists the roots. Hidden entries are left out. */
    async list(rel) {
      const r = resolve(rel);
      if (!r.abs) return { path: "", entries: names.map((n) => ({ name: n, kind: "dir", size: 0, mtime: new Date().toISOString() })) };
      const st = await fsp.stat(r.abs);
      if (!st.isDirectory()) throw new DeskError(400, `${r.rel} is a file; list its folder`);
      const names_ = (await fsp.readdir(r.abs)).filter((n) => !n.startsWith("."));
      const base = fs.realpathSync(roots[r.root]);
      const entries = (await Promise.all(names_.map((n) => entry(r.abs, n, base)))).filter(Boolean);
      entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
      return { path: r.rel, entries };
    },
    async stat(rel) {
      const r = resolve(rel);
      if (!r.abs) return { name: "", kind: "dir", size: 0, mtime: new Date().toISOString() };
      const e = await entry(path.dirname(r.abs), path.basename(r.abs), fs.realpathSync(roots[r.root]));
      if (!e) throw new DeskError(404, `${r.rel} is not there`);
      return { ...e, path: r.rel };
    },
    /** Open a file for reading: its size, its type and a stream of its bytes. */
    async open(rel) {
      const r = resolve(rel);
      if (!r.abs) throw new DeskError(400, "name a file");
      const st = await fsp.stat(r.abs);
      if (!st.isFile()) throw new DeskError(400, `${r.rel} is a folder`);
      if (st.size > DESK_MAX) throw new DeskError(413, `${r.rel} is larger than ${DESK_MAX / 1048576} MB`);
      return { size: st.size, type: typeOf(r.abs), stream: fs.createReadStream(r.abs, { highWaterMark: CHUNK }) };
    },
    /** Start writing a file: the bytes arrive in chunks; `end` moves the finished file into place, `abort` drops it. */
    async writer(rel, size) {
      const r = resolve(rel, { mustExist: false });
      if (!r.abs) throw new DeskError(400, "name a file");
      if (!(Number(size) >= 0) || Number(size) > DESK_MAX) throw new DeskError(413, `a file is at most ${DESK_MAX / 1048576} MB`);
      let st = null; try { st = await fsp.stat(r.abs); } catch { /* new */ }
      if (st && st.isDirectory()) throw new DeskError(400, `${r.rel} is a folder`);
      await fsp.mkdir(path.dirname(r.abs), { recursive: true });
      const tmp = path.join(path.dirname(r.abs), `.${path.basename(r.abs)}.${process.pid}.${Date.now()}.part`);
      const fh = await fsp.open(tmp, "w", 0o644);
      let written = 0;
      return {
        async chunk(buf) { written += buf.length; if (written > DESK_MAX) { await fh.close(); await fsp.rm(tmp, { force: true }); throw new DeskError(413, `a file is at most ${DESK_MAX / 1048576} MB`); } await fh.write(buf); },
        async end() { await fh.close(); await fsp.rename(tmp, r.abs); return { path: r.rel, size: written, type: typeOf(r.abs) }; },
        async abort() { try { await fh.close(); } catch { /* closed */ } await fsp.rm(tmp, { force: true }); },
      };
    },
    async mkdir(rel) {
      const r = resolve(rel, { mustExist: false });
      if (!r.abs) throw new DeskError(400, "name a folder");
      await fsp.mkdir(r.abs, { recursive: true });
      return { path: r.rel };
    },
    /** Remove a file or an empty folder; a root is never removed. */
    async remove(rel) {
      const r = resolve(rel);
      if (!r.abs) throw new DeskError(400, "name a file or a folder");
      if (r.rel === r.root) throw new DeskError(400, `${r.root} itself stays`);
      const st = await fsp.lstat(r.abs);
      if (st.isDirectory()) { const left = (await fsp.readdir(r.abs)).length; if (left) throw new DeskError(409, `${r.rel} is not empty (${left} entries)`); await fsp.rmdir(r.abs); }
      else await fsp.rm(r.abs);
      return { path: r.rel, removed: true };
    },
  };
}
