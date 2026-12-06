// The Files tab: the agent's desk, two folders of its home (work and desk) through its container's daemon. A folder
// opens to its entries; a file previews where the browser can show it (images, PDFs, text, an HTML page in a sandbox
// with scripts off) and downloads otherwise; a file dropped or picked is put in the open folder; a folder can be
// made; a file or an empty folder removed after a confirmation inline. A path named in the chat opens here.
import { useEffect, useRef, useState } from "react";
import { api, deskUrl, deskRawUrl, fmt, type DeskEntry } from "../api";
import { Icon } from "../icons";
import { Help } from "../help";
import { kb } from "../attachments";

type Preview = { path: string; entry: DeskEntry } | null;
const isText = (t: string) => (t.startsWith("text/") && t !== "text/html") || t === "application/json";
const kindOf = (t: string | undefined) => !t ? "other" : t.startsWith("image/") && t !== "image/svg+xml" ? "image" : t === "application/pdf" ? "pdf" : t === "text/html" ? "html" : isText(t) ? "text" : "other";

export function DeskPane({ agentId, agentName, online, openPath, onOpened }: { agentId: string; agentName: string; online: boolean; openPath?: string | null; onOpened?: () => void }) {
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<DeskEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview>(null);
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const load = async (d: string) => {
    setErr(null);
    try { const r = await api<{ path: string; entries: DeskEntry[] }>("GET", `/agents/${encodeURIComponent(agentId)}/desk?path=${encodeURIComponent(d)}`); setEntries(r.entries); setDir(r.path); }
    catch (e) { setErr((e as Error).message); setEntries([]); }
  };
  useEffect(() => { if (online) void load(dir); else setEntries(null); }, [agentId, online]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {   // a path handed in from the chat: its folder opens and the file previews
    if (!openPath || !online) return;
    (async () => {
      try {
        const st = await api<DeskEntry & { path: string }>("GET", `/agents/${encodeURIComponent(agentId)}/desk?stat=1&path=${encodeURIComponent(openPath)}`);
        if (st.kind === "dir") { await load(openPath); setPreview(null); }
        else { await load(openPath.split("/").slice(0, -1).join("/")); setPreview({ path: openPath, entry: st }); }
      } catch (e) { setErr((e as Error).message); }
      onOpened?.();
    })();
  }, [openPath, online]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {   // the preview: text is fetched and shown; images, PDFs and HTML are framed; the rest is a download
    setText(null);
    if (!preview || kindOf(preview.entry.type) !== "text") return;
    if (preview.entry.size > 512 * 1024) { setText("Too large to show here; download it."); return; }
    fetch(deskUrl(agentId, preview.path), { credentials: "same-origin" }).then((r) => r.ok ? r.text() : Promise.reject(new Error(r.statusText))).then(setText).catch((e) => setText(`Could not read it: ${e.message}`));
  }, [preview, agentId]);

  const open = (e: DeskEntry) => { const p = dir ? `${dir}/${e.name}` : e.name; setConfirm(null); if (e.kind === "dir") { setPreview(null); void load(p); } else setPreview({ path: p, entry: e }); };
  const crumbs = dir ? dir.split("/") : [];
  const put = async (list: ArrayLike<File>) => {
    if (!dir) { setErr("Open work or desk first, then put the file there."); return; }
    setBusy(true); setErr(null);
    try {
      for (const f of Array.from(list)) {
        const r = await fetch(`/api/console/agents/${encodeURIComponent(agentId)}/desk/file?path=${encodeURIComponent(`${dir}/${f.name}`)}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: f, credentials: "same-origin" });
        if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(j?.message ?? r.statusText); }
      }
      await load(dir);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const mkdir = async () => {
    const name = (newFolder ?? "").trim(); if (!name || !dir) return;
    setBusy(true); setErr(null);
    try { await api("POST", `/agents/${encodeURIComponent(agentId)}/desk/mkdir`, { path: `${dir}/${name}` }); setNewFolder(null); await load(dir); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (p: string) => {
    setBusy(true); setErr(null);
    try { await api("DELETE", `/agents/${encodeURIComponent(agentId)}/desk?path=${encodeURIComponent(p)}`); setConfirm(null); if (preview?.path === p) setPreview(null); await load(dir); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const pk = preview ? kindOf(preview.entry.type) : "other";

  return (
    <div className={`ch-desk ${dragging ? "dragging" : ""}`} id="desk-pane" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) void put(e.dataTransfer.files); }}>
      <div className="ch-desk-bar">
        <nav className="crumbs" aria-label="Folder"><button className="link" onClick={() => { setPreview(null); void load(""); }}>{agentName}'s desk</button><Help k="desk-folders" />{crumbs.map((c, i) => <span key={i}> / <button className="link" onClick={() => { setPreview(null); void load(crumbs.slice(0, i + 1).join("/")); }}>{c}</button></span>)}</nav>
        <span className="row-inline">
          <input ref={picker} type="file" multiple hidden onChange={(e) => { if (e.target.files) void put(e.target.files); e.target.value = ""; }} />
          <button className="btn small" id="desk-put" onClick={() => picker.current?.click()} disabled={!online || !dir || busy} title={dir ? `Put a file in ${dir} (or drop one anywhere here)` : "Open work or desk first"}><Icon name="plus" size={13} />Put a file</button>
          {newFolder === null
            ? <button className="link small" id="desk-mkdir" onClick={() => setNewFolder("")} disabled={!online || !dir || busy}>New folder</button>
            : <form className="row-inline" onSubmit={(e) => { e.preventDefault(); void mkdir(); }}><input autoFocus value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="folder name" aria-label="Folder name" /><button className="btn small" type="submit" disabled={!newFolder.trim() || busy}>Make</button><button className="link small" type="button" onClick={() => setNewFolder(null)}>Cancel</button></form>}
          <button className="iconbtn" onClick={() => void load(dir)} title="Refresh" disabled={!online} aria-label="Refresh"><Icon name="resend" size={14} /></button>
        </span>
      </div>
      {!online && <p className="muted small">{agentName}'s container is not connected; its files show when it is.</p>}
      <div className="ch-desk-body">
        <div className="ch-desk-list">
          <table>
            <thead><tr><th>Name</th><th className="num">Size</th><th /></tr></thead>
            <tbody>
              {dir && <tr><td colSpan={3}><button className="link name" onClick={() => { setPreview(null); void load(crumbs.slice(0, -1).join("/")); }}><Icon name="arrow" size={13} />up</button></td></tr>}
              {entries?.map((e) => { const p = dir ? `${dir}/${e.name}` : e.name; return (
                <tr key={e.name} className={preview?.path === p ? "on" : ""} title={dir ? `changed ${fmt(e.mtime)}` : undefined}>
                  <td><button className="link name" onClick={() => open(e)}><Icon name={e.kind === "dir" ? "project" : "write"} size={13} />{e.name}{e.kind === "dir" && "/"}</button></td>
                  <td className="num">{e.kind === "file" ? kb(e.size) : ""}</td>
                  <td className="num">{dir && (confirm === p
                    ? <span className="row-inline"><span className="small">Remove?</span><button className="btn small danger" onClick={() => void remove(p)} disabled={busy}>Remove</button><button className="link small" onClick={() => setConfirm(null)}>Keep</button></span>
                    : <span className="row-inline">{e.kind === "file" && <a className="iconbtn" href={deskUrl(agentId, p, true)} download={e.name} title="Download" aria-label={`Download ${e.name}`}><Icon name="arrow" size={13} style={{ transform: "rotate(90deg)" }} /></a>}<button className="iconbtn" onClick={() => setConfirm(p)} title={e.kind === "dir" ? "Remove this folder (when empty)" : "Remove this file"} aria-label={`Remove ${e.name}`}><Icon name="close" size={12} /></button></span>)}</td>
                </tr>); })}
              {entries && entries.length === 0 && <tr><td colSpan={3} className="muted small">{dir ? "Nothing here yet. Drop a file, or the agent puts one." : "Not connected."}</td></tr>}
              {!dir && entries && entries.length > 0 && <tr><td colSpan={3} className="muted small">in: what you hand the agent · out: what it made for you · work: its workbench</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="ch-desk-preview" id="desk-preview">
          {!preview && <div className="empty">{entries ? "Open a file to preview it here. Images, PDFs and text show; an HTML page shows in a sandbox; anything else downloads. The in tray holds what you hand the agent, attachments from Chat included; the out tray holds what it made for you; work is its workbench." : ""}</div>}
          {preview && <>
            <div className="head"><strong>{preview.entry.name}</strong><span className="muted">{kb(preview.entry.size)} · {fmt(preview.entry.mtime)}</span><span className="row-inline"><a className="link small" href={deskUrl(agentId, preview.path)} target="_blank" rel="noreferrer">Open in a tab</a><a className="link small" href={deskUrl(agentId, preview.path, true)} download={preview.entry.name}>Download</a></span></div>
            <div className="view">
              {pk === "image" && <img src={deskUrl(agentId, preview.path)} alt={preview.entry.name} />}
              {pk === "pdf" && <iframe src={deskUrl(agentId, preview.path)} title={preview.entry.name} />}
              {pk === "html" && <iframe sandbox="" src={deskRawUrl(agentId, preview.path)} title={preview.entry.name} />}
              {pk === "text" && (text === null ? <div className="empty">Reading…</div> : <pre>{text}</pre>)}
              {pk === "other" && <div className="empty">No preview for {preview.entry.type ?? "this type"}. Download it, or open it in a tab.</div>}
            </div>
          </>}
        </div>
      </div>
      {err && <p className="err">{err}</p>}
    </div>
  );
}
