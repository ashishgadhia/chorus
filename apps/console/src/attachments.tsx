// Attachments on a message: images inline, the rest as a link with its size; the chips of files about to be sent; the
// upload itself (the bytes go up as they are, the type and name in the query, so the server's JSON parser leaves them be).
import { Icon } from "./icons";

export interface AttachmentRef { id: string; name: string; type: string; size: number }
export const kb = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
export const fileUrl = (id: string) => `/api/console/files/${encodeURIComponent(id)}`;
export const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,application/pdf,text/plain,text/markdown,text/csv,application/json,.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.md,.csv,.json";

/** Upload one file into a project; the id goes on the message sent next. */
export async function upload(project: string, file: File): Promise<AttachmentRef> {
  const name = file.name || (file.type.startsWith("image/") ? `pasted.${file.type.split("/")[1] === "jpeg" ? "jpg" : file.type.split("/")[1]}` : "pasted.txt");
  const r = await fetch(`/api/console/files?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}&type=${encodeURIComponent(file.type || "")}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: file, credentials: "same-origin" });
  const text = await r.text(); let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!r.ok) throw new Error(data?.message ?? r.statusText);
  return data as AttachmentRef;
}

export function Attachments({ list }: { list?: AttachmentRef[] | null }) {
  if (!list?.length) return null;
  return <div className="ch-attachments">{list.map((a) => a.type.startsWith("image/")
    ? <a key={a.id} href={fileUrl(a.id)} target="_blank" rel="noreferrer" title={`${a.name} · ${kb(a.size)}`}><img src={fileUrl(a.id)} alt={a.name} loading="lazy" /></a>
    : <a key={a.id} className="file" href={fileUrl(a.id)} target="_blank" rel="noreferrer"><Icon name="write" size={13} />{a.name}<span className="faint">{kb(a.size)}</span></a>)}</div>;
}

export function AttachChips({ list, onRemove }: { list: AttachmentRef[]; onRemove: (a: AttachmentRef) => void }) {
  if (!list.length) return null;
  return <div className="ch-attach-chips">{list.map((a) => <span key={a.id} className="chip">{a.type.startsWith("image/") ? <img src={fileUrl(a.id)} alt="" /> : <Icon name="write" size={13} />}<span className="name">{a.name}</span><span className="faint">{kb(a.size)}</span><button className="iconbtn tiny" onClick={() => onRemove(a)} aria-label={`Remove ${a.name}`} title="Remove"><Icon name="close" size={11} /></button></span>)}</div>;
}
