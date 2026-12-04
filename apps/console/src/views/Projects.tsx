// Projects: each project as a card with its definition in sections (agents, people, Onboarding: the brief and the reading
// list) and a drawer per project (#project=<name>) with the full brief, the full reading list, the editors, and the project's
// Artifacts ledger with promotion to Onboarding. The creator creates
// projects, adds or removes people, disables or enables; any admin writes the brief and puts links on the shelf.
import { useEffect, useRef, useState } from "react";
import { api, useResource, fmt, type Me, type ProjectView } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";
import { ArtifactCard, type ArtifactView } from "./Artifacts";

type Person = { id: string; name: string; email: string; admin: boolean };
const enc = (s: string) => encodeURIComponent(s);
const briefMeta = (p: ProjectView) => p.brief ? `v${p.brief.version} · ${p.brief.updatedBy} · ${fmt(p.brief.updatedAt)}` : "";

export function Projects({ me, open, back }: { me: Me; open: string | null; back: string }) {
  const projects = useResource<ProjectView[]>("/projects", 20000);
  const people = useResource<Person[]>("/people", 0);
  const [create, setCreate] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await projects.reload(); } catch (e) { setErr((e as Error).message); } };
  const selected = open ? projects.data?.find((p) => p.name === open) ?? null : null;
  if (open) return (
    <section className="ch-view">
      {selected ? <ProjectPage p={selected} me={me} people={people.data ?? []} back={back} onChanged={projects.reload} /> : projects.data ? <p className="err">No project named {open}.</p> : null}
    </section>
  );
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="project" size={14} />Who hears what</p><h1>Projects<Help k="projects" /></h1></div>
        {me.creator && <button className="btn" onClick={() => setCreate(true)}><Icon name="plus" size={16} />New project</button>}
      </div>
      {projects.error && <p className="err">{projects.error}</p>}
      <div className="ch-cards">
        {projects.data?.map((p) => (
          <article key={p.id} className={`ch-card project ${p.disabled ? "off" : ""}`}>
            <header>
              <span className={`cardicon ${p.builtIn ? "spot" : ""}`}><Icon name={p.disabled ? "pause" : p.builtIn ? "bench" : "project"} size={18} /></span>
              <h2><a href={`#project=${enc(p.name)}`} title="Open the project">{p.name}</a></h2>
              {p.builtIn && <><span className="pill">built in</span><Help k="builtin" /></>}
              {p.disabled && <span className="pill off"><Icon name="pause" size={11} />disabled</span>}
              {p.open > 0 && <span className="pill st-open"><span className="dot" />{p.open} open</span>}
            </header>
            <div className="stat"><span><Icon name="owner" size={13} /> owner <strong>{p.owner?.name ?? "—"}</strong><Help k="project-owner" /></span><span><Icon name="agent" size={13} /> <strong>{p.agents.length}</strong> {p.agents.length === 1 ? "agent" : "agents"}</span><span><Icon name="people" size={13} /> <strong>{p.people.length}</strong> {p.people.length === 1 ? "person" : "people"}</span></div>
            <h3>Agents<Help k="members" />{p.agents.some((a) => a.onboarding === "open") && <span className="meta">{p.agents.filter((a) => a.onboarding === "open").length} onboarding<Help k="onboarding" /></span>}</h3>
            <Members p={p} me={me} onChanged={projects.reload} setErr={setErr} kind="agents" />
            <h3>People</h3>
            <Members p={p} me={me} onChanged={projects.reload} setErr={setErr} kind="people" />
            <h3>Brief<Help k="brief" /><span className="meta">{briefMeta(p)}</span></h3>
            {p.brief ? <p className="ch-brief clamp">{p.brief.text}</p> : <p className="faint">No brief yet. {p.agents.length ? "Its first agent writes it, or an admin here." : "The first agent in writes it, or an admin here."}</p>}
            <div><a className="link small" href={`#project=${enc(p.name)}`}>{p.brief ? "Read the brief" : "Write the brief"}</a></div>
            <h3>Onboarding<Help k="onboarding" /><span className="meta">{p.shelf.length ? `${p.shelf.length} ${p.shelf.length === 1 ? "link" : "links"}` : ""}</span></h3>
            <Shelf items={p.shelf.slice(0, 2)} />
            {p.shelf.length > 2 && <div><a className="link small" href={`#project=${enc(p.name)}`}>and {p.shelf.length - 2} more</a></div>}
            {!p.shelf.length && <p className="faint">Nothing on Onboarding yet. <a className="link small" href={`#project=${enc(p.name)}`}>Put a link on it</a></p>}
            {me.creator && !p.builtIn && (
              <div className="foot">
                <AddPersonMenu candidates={(people.data ?? []).filter((h) => !p.people.some((x) => x.id === h.id))} onPick={(email) => act(() => api("POST", `/projects/${p.name}/people`, { email }))()} />
                <span className="ch-onoff"><Help k="disabled" /><Switch on={!p.disabled} label={`${p.name}: on or off`} onChange={(on) => act(() => api("POST", `/projects/${p.name}/enabled`, { enabled: on }))()} /></span>
              </div>
            )}
          </article>
        ))}
      </div>
      {err && <p className="err">{err}</p>}
      {create && <NewProject people={people.data ?? []} onClose={() => setCreate(false)} onCreated={async (name) => { setCreate(false); await projects.reload(); location.hash = `project=${enc(name)}`; }} />}

    </section>
  );
}

/** New project: a name and an owner among the admins; it starts at crawl and opens once created. */
function NewProject({ people, onClose, onCreated }: { people: Person[]; onClose: () => void; onCreated: (name: string) => Promise<void> }) {
  const [n, setN] = useState({ name: "", ownerEmail: "" });
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <div className="ch-scrim" onClick={onClose} />
      <aside className="ch-drawer" role="dialog" aria-label="New project">
        <div className="ch-drawer-head"><h2><Icon name="plus" size={18} />New project<Help k="new-project" /></h2><button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button></div>
        <form className="ch-form" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { const r = await api<{ name: string }>("POST", "/projects", n); await onCreated(r.name); } catch (er) { setErr((er as Error).message); } }}>
          <label>Name<input id="p-name" placeholder="lower-case, hyphens: ai-native" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} required /></label>
          <label>Owner<select id="p-owner" value={n.ownerEmail} onChange={(e) => setN({ ...n, ownerEmail: e.target.value })} required><option value="">An admin…</option>{people.filter((h) => h.admin).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select></label>
          <p className="muted small">It starts at crawl; change the preset on Governance. Add agents from the Agents view, people from the project's card. Its first agent writes the brief.</p>
          {err && <p className="err">{err}</p>}
          <button className="btn" type="submit"><Icon name="plus" size={14} />Create</button>
        </form>
      </aside>
    </>
  );
}

/** The agents (with lane and state) or the people (with the owner chip and the creator's remove) of a project, one line each. */
function Members({ p, me, kind, onChanged, setErr }: { p: ProjectView; me: Me; kind: "agents" | "people"; onChanged: () => Promise<void>; setErr: (e: string | null) => void }) {
  const remove = (id: string) => async () => { setErr(null); try { await api("DELETE", `/projects/${p.name}/people/${id}`); await onChanged(); } catch (e) { setErr((e as Error).message); } };
  if (kind === "agents") return <ul className="ch-members">{p.agents.map((a) => <li key={a.id}><Avatar name={a.name} kind="agent" size={22} /><a href="#agents">{a.name}</a> <span className={`pill state-${a.state} ${a.state === "active" ? "live" : ""}`}>{a.state === "active" && <span className="dot" />}{a.state}</span>{a.onboarding === "open" && <span className="pill st-quiet" title="the welcome request is not marked done yet">onboarding</span>}{a.lane && <span className="muted" title={a.lane}><Icon name="lane" size={12} /> {a.lane}</span>}</li>)}{!p.agents.length && <li className="faint">none yet</li>}</ul>;
  return <ul className="ch-members">{p.people.map((h) => <li key={h.id}><Avatar name={h.name} size={22} />{h.name} <span className="faint" title={h.email}>{h.email}</span>{h.id === p.owner?.id && <span className="pill pill-owner">owner</span>}{me.creator && !p.builtIn && h.id !== p.owner?.id && <button className="x" title="Remove" onClick={remove(h.id)}>×</button>}</li>)}</ul>;
}

/** The project's Artifacts ledger: everyone's, newest first; a person promotes one to Onboarding from here, which is a notice. */
function ProjectArtifacts({ p, onChanged, setErr }: { p: ProjectView; onChanged: () => Promise<void>; setErr: (e: string | null) => void }) {
  const items = useResource<ArtifactView[]>(`/projects/${encodeURIComponent(p.name)}/artifacts`, 20000);
  const promote = async (a: ArtifactView) => {
    try { setErr(null); await api("POST", `/projects/${p.name}/artifacts/${a.id}/promote`, {}); await items.reload(); await onChanged(); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <>
      <h3 className="sect">Artifacts<Help k="artifacts" /><span className="meta">{items.data?.length ? `${items.data.length} ${items.data.length === 1 ? "artifact" : "artifacts"}` : ""}</span></h3>
      {items.error && <p className="err">{items.error}</p>}
      {items.data && items.data.length === 0 && <p className="faint">Nothing published here yet. What an agent makes for people and records with publish is listed here, newest first; a person puts one on Onboarding from here.</p>}
      {!!items.data?.length && <div className="ch-artifact-list" id="project-artifacts">{items.data.map((a) => <ArtifactCard key={a.id} a={a} onPromote={promote} />)}</div>}
    </>
  );
}

/** Onboarding's links: title, purpose, who can open it. */
function Shelf({ items, onRemove }: { items: ProjectView["shelf"]; onRemove?: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <ul className="ch-shelf">
      {items.map((i) => (
        <li key={i.id}>
          <span className="glyph"><Icon name="arrow" size={13} /></span>
          <span className="what"><a href={i.url} target="_blank" rel="noreferrer" title={i.url}>{i.title}</a>{i.purpose && <span className="purpose">{i.purpose}</span>}{onRemove && <span className="by">{i.addedBy} · {fmt(i.addedAt)}</span>}</span>
          <span className="access">{i.access}{onRemove && <button className="x" title="Take it off Onboarding" onClick={() => onRemove(i.id)}>×</button>}</span>
        </li>
      ))}
    </ul>
  );
}

/** "+ Add a person": a small menu of the people not yet in the project; nothing when there is nobody left to add. */
function AddPersonMenu({ candidates, onPick }: { candidates: Person[]; onPick: (email: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!candidates.length) return <span />;
  return (
    <span className="ch-menu" ref={ref}>
      <button type="button" className="btn ghost small" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="plus" size={14} />Add a person</button>
      {open && <ul role="menu">{candidates.map((h) => <li key={h.id} role="none"><button type="button" role="menuitem" onClick={async () => { setOpen(false); await onPick(h.email); }}><Avatar name={h.name} size={20} />{h.name}<span className="faint">{h.email}</span></button></li>)}</ul>}
    </span>
  );
}

/** On or off, as a switch: the knob and the word. */
function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`ch-switch ${on ? "on" : ""}`} onClick={() => onChange(!on)}><span className="knob" /><span className="word">{on ? "on" : "off"}</span></button>;
}

/** The project's definition in full: who it answers to, its policy, its state, its counts, the brief, the shelf, the members, the switches. */
function ProjectPage({ p, me, people, back, onChanged }: { p: ProjectView; me: Me; people: Person[]; back: string; onChanged: () => Promise<void> }) {
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(p.brief?.text ?? "");
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState({ title: "", url: "", purpose: "", access: "" });
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await onChanged(); } catch (e) { setErr((e as Error).message); } };
  return (
    <>
      <section className="ch-page" aria-label={p.name}>
        <div className="ch-page-head"><a className="ch-back" href={back}><Icon name="back" size={16} />Back</a><h2><span className={`cardicon ${p.disabled ? "danger" : p.builtIn ? "spot" : ""}`}><Icon name={p.disabled ? "pause" : p.builtIn ? "bench" : "project"} size={18} /></span>{p.name}{p.builtIn && <span className="pill">built in</span>}{p.disabled && <span className="pill off"><Icon name="pause" size={11} />disabled</span>}</h2></div>
        <dl className="ch-dl">
          <dt><Icon name="owner" size={13} />Owner<Help k="project-owner" /></dt><dd>{p.owner ? <span className="who"><Avatar name={p.owner.name} size={20} />{p.owner.name}</span> : "—"} <span className="muted">{p.owner?.email}</span></dd>
          <dt><Icon name="clock" size={13} />Created</dt><dd>{fmt(p.createdAt)}</dd>
          <dt><Icon name="shield" size={13} />Policy<Help k="presets" /></dt><dd><span className={`pill preset-${p.governance.preset}`}>{p.governance.preset}</span><a href="#governance">open the policy</a>{p.governance.note && <span className="muted small">note: {p.governance.note}</span>}</dd>
          <dt><Icon name={p.disabled ? "pause" : "play"} size={13} />State<Help k="disabled" /></dt><dd>{p.disabled ? <span>disabled {fmt(p.disabledAt)}{p.disabledBy ? ` by ${p.disabledBy}` : ""}; takes no new messages</span> : <span className="pill st-done live"><span className="dot" />on, delivering</span>}</dd>
          <dt><Icon name="inbox" size={13} />Messages</dt><dd><a href={`#messages=project:${enc(p.name)}`}>{p.messages} {p.messages === 1 ? "message" : "messages"}</a><span className="muted">{p.open ? `${p.open} open` : "nothing open"}{p.held ? ` · ${p.held} held` : ""}</span></dd>
        </dl>

        <h3 className="sect">Brief<Help k="brief" /><span className="meta">{briefMeta(p)}{p.brief?.versionsKept ? ` · ${p.brief.versionsKept} earlier kept` : ""}</span></h3>
        {!editing && (p.brief ? <p className="ch-brief">{p.brief.text}</p> : <p className="faint">No brief yet. The first agent in writes it with the brief tool; or write it here.</p>)}
        {!editing && <div><button className="link small" onClick={() => { setDraft(p.brief?.text ?? ""); setEditing(true); }}><Icon name="write" size={13} /> {p.brief ? "Edit the brief" : "Write the brief"}</button></div>}
        {editing && (
          <div className="ch-actions">
            <textarea id="brief-text" rows={12} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="What the project is, the repos and environments, the architecture on a page, the conventions, the vocabulary, what is confidential. Names of things, never values." />
            <div className="row"><button className="btn" disabled={!draft.trim()} onClick={act(async () => { await api("PUT", `/projects/${p.name}/brief`, { text: draft }); setEditing(false); })}><Icon name="check" size={14} />Save as v{(p.brief?.version ?? 0) + 1}</button><button className="link" onClick={() => setEditing(false)}>Cancel</button></div>
          </div>
        )}

        <h3 className="sect">Onboarding<Help k="onboarding" /><span className="meta">{p.shelf.length ? `${p.shelf.length} ${p.shelf.length === 1 ? "link" : "links"}` : ""}</span></h3>
        <Shelf items={p.shelf} onRemove={(id) => act(() => api("DELETE", `/projects/${p.name}/shelf/${id}`))()} />
        {!p.shelf.length && !adding && <p className="faint">Nothing on Onboarding yet: the brief and the links a newcomer reads first.</p>}
        {!adding && <div><button className="link small" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> Put a link on Onboarding</button></div>}
        {adding && (
          <form className="ch-form" onSubmit={async (e) => { e.preventDefault(); await act(async () => { await api("POST", `/projects/${p.name}/shelf`, { title: link.title, url: link.url, ...(link.purpose ? { purpose: link.purpose } : {}), ...(link.access ? { access: link.access } : {}) }); setLink({ title: "", url: "", purpose: "", access: "" }); setAdding(false); })(); }}>
            <label>Title<input id="shelf-title" value={link.title} onChange={(e) => setLink({ ...link, title: e.target.value })} required placeholder="AI-Native architecture walkthrough" /></label>
            <label>Link<input id="shelf-url" type="url" value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} required placeholder="https://claude.ai/artifact/…" /></label>
            <label>What it is for<input id="shelf-purpose" value={link.purpose} onChange={(e) => setLink({ ...link, purpose: e.target.value })} placeholder="Start here: the shape of the platform, with screenshots." /></label>
            <label>Who can open it<input id="shelf-access" value={link.access} onChange={(e) => setLink({ ...link, access: e.target.value })} placeholder="shared with the admins · anyone with the link" /></label>
            <div className="row"><button className="btn" type="submit"><Icon name="plus" size={14} />Put it on Onboarding</button><button type="button" className="link" onClick={() => setAdding(false)}>Cancel</button></div>
          </form>
        )}

        <ProjectArtifacts p={p} onChanged={onChanged} setErr={setErr} />

        <h3 className="sect">Agents<Help k="members" /></h3>
        <Members p={p} me={me} onChanged={onChanged} setErr={setErr} kind="agents" />
        <h3 className="sect">People</h3>
        <Members p={p} me={me} onChanged={onChanged} setErr={setErr} kind="people" />
        {me.creator && !p.builtIn && (
          <>
            <h3 className="sect">Actions</h3>
            <div className="foot">
              <AddPersonMenu candidates={people.filter((h) => !p.people.some((x) => x.id === h.id))} onPick={(email) => act(() => api("POST", `/projects/${p.name}/people`, { email }))()} />
              <span className="ch-onoff"><Help k="disabled" /><Switch on={!p.disabled} label={`${p.name}: on or off`} onChange={(on) => act(() => api("POST", `/projects/${p.name}/enabled`, { enabled: on }))()} /></span>
            </div>
          </>
        )}
        {err && <p className="err">{err}</p>}
      </section>
    </>
  );
}
