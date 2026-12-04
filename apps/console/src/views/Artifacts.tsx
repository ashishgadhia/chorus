// The Artifacts tab: the agent's ledger of what it made for people, newest first: a Claude Doc, a page in its out tray (opened
// through the desk), a Drive file, a commit, a link; each with its kind, version, purpose, who can open it, and whether a person
// put it on Onboarding. Publishing is silent, so this list is the record of it. The files it made are on Files; this is what it
// made into something for people.
import { useResource, fmt } from "../api";
import { Icon } from "../icons";
import { Help } from "../help";

export interface ArtifactView { id: string; project: string; title: string; kind: "doc" | "page" | "file" | "commit" | "link"; url: string | null; path: string | null; purpose: string; access: string; re: string | null; version: number; superseded: boolean; onboarding: boolean; by: string; byId: string; createdAt: string; open: string | null }
export const KIND_WORDS: Record<ArtifactView["kind"], string> = { doc: "doc", page: "page", file: "file", commit: "commit", link: "link" };

export function ArtifactCard({ a, onPromote }: { a: ArtifactView; onPromote?: (a: ArtifactView) => void }) {
  return (
    <article className="ch-artifact">
      <h3>{a.open ? <a href={a.open} target="_blank" rel="noreferrer" title={a.url ?? a.path ?? ""}>{a.title}</a> : a.title}{a.version > 1 && <span className="faint small"> v{a.version}</span>}</h3>
      {a.purpose && <p>{a.purpose}</p>}
      <p className="meta"><span className="pill">{KIND_WORDS[a.kind]}</span><span className="pill">{a.project}</span>{a.onboarding && <span className="pill on">on Onboarding</span>}{a.access && <span className="muted">{a.access}</span>}<span className="faint">{a.by} · {fmt(a.createdAt)}</span>{onPromote && !a.onboarding && <button className="link small" onClick={() => onPromote(a)}>Put on Onboarding</button>}</p>
    </article>
  );
}

export function ArtifactsPane({ agentId, agentName }: { agentId: string; agentName: string }) {
  const items = useResource<ArtifactView[]>(`/agents/${encodeURIComponent(agentId)}/artifacts`, 20000);
  return (
    <div className="ch-artifacts" id="artifacts-pane">
      <div className="ch-desk-bar"><span className="small muted">{agentName}'s artifacts<Help k="artifacts" /></span>{items.data && <span className="faint small">{items.data.length} {items.data.length === 1 ? "artifact" : "artifacts"}</span>}</div>
      {items.error && <p className="err">{items.error}</p>}
      {items.data && items.data.length === 0 && <div className="ch-empty"><span className="glyph"><Icon name="write" size={22} /></span><strong>Nothing published yet.</strong><span>When {agentName} makes a document, a page or a file for people and records it with publish, it is listed here, newest first.</span></div>}
      <div className="ch-artifact-list">
        {items.data?.map((a) => <ArtifactCard key={a.id} a={a} />)}
      </div>
    </div>
  );
}
