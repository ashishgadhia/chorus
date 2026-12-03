// The Artifacts tab: what the agent has published for people to open, as the links it put on its projects' shelves (a page, a
// guide, a document), newest first, each with its purpose and who can open it. The files it made are on Files; this is what it made
// into something with an address.
import { useResource, fmt } from "../api";
import { Icon } from "../icons";
import { Help } from "../help";

interface ArtifactView { id: string; project: string; title: string; url: string; purpose: string; access: string; addedAt: string }

export function ArtifactsPane({ agentId, agentName }: { agentId: string; agentName: string }) {
  const items = useResource<ArtifactView[]>(`/agents/${encodeURIComponent(agentId)}/artifacts`, 20000);
  return (
    <div className="ch-artifacts" id="artifacts-pane">
      <div className="ch-desk-bar"><span className="small muted">{agentName}'s artifacts<Help k="artifacts" /></span>{items.data && <span className="faint small">{items.data.length} on the shelves</span>}</div>
      {items.error && <p className="err">{items.error}</p>}
      {items.data && items.data.length === 0 && <div className="ch-empty"><span className="glyph"><Icon name="write" size={22} /></span><strong>Nothing published yet.</strong><span>When {agentName} publishes a page, a guide or a document and puts its link on a project's shelf, it shows here.</span></div>}
      <div className="ch-artifact-list">
        {items.data?.map((a) => (
          <article key={a.id} className="ch-artifact">
            <h3><a href={a.url} target="_blank" rel="noreferrer">{a.title}</a></h3>
            {a.purpose && <p>{a.purpose}</p>}
            <p className="meta"><span className="pill">{a.project}</span>{a.access && <span className="muted">{a.access}</span>}<span className="faint">{fmt(a.addedAt)}</span></p>
          </article>
        ))}
      </div>
    </div>
  );
}
