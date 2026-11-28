// Projects: members and lanes, open counts; a drawer per project (#project=<name>) with its definition. Create a
// project, add or remove a person, disable or enable it (creator).
import { useState } from "react";
import { api, useResource, fmt, type Me, type ProjectView } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";

type Person = { id: string; name: string; email: string; admin: boolean };

export function Projects({ me, open }: { me: Me; open: string | null }) {
  const projects = useResource<ProjectView[]>("/projects", 20000);
  const people = useResource<Person[]>("/people", 0);
  const [n, setN] = useState({ name: "", ownerEmail: "" });
  const [addPerson, setAddPerson] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await projects.reload(); } catch (e) { setErr((e as Error).message); } };
  const selected = open ? projects.data?.find((p) => p.name === open) ?? null : null;
  return (
    <section className="ch-view">
      <div className="ch-head"><div className="title"><p className="kicker"><Icon name="project" size={14} />Who hears what</p><h1>Projects<Help k="projects" /></h1></div></div>
      {projects.error && <p className="err">{projects.error}</p>}
      <div className="ch-cards">
        {projects.data?.map((p) => (
          <article key={p.id} className={`ch-card ${p.disabled ? "off" : ""}`}>
            <header>
              <span className={`cardicon ${p.builtIn ? "spot" : ""}`}><Icon name={p.disabled ? "pause" : p.builtIn ? "bench" : "project"} size={18} /></span>
              <h2><a href={`#project=${encodeURIComponent(p.name)}`} title="Open the project">{p.name}</a></h2>
              {p.builtIn && <><span className="pill">built in</span><Help k="builtin" /></>}
              {p.disabled && <span className="pill off"><Icon name="pause" size={11} />disabled</span>}
              {p.open > 0 && <span className="pill st-open"><span className="dot" />{p.open} open</span>}
            </header>
            <div className="stat"><span><Icon name="owner" size={13} /> owner <strong>{p.owner?.name ?? "—"}</strong><Help k="project-owner" /></span><span><Icon name="agent" size={13} /> <strong>{p.agents.length}</strong> {p.agents.length === 1 ? "agent" : "agents"}</span><span><Icon name="people" size={13} /> <strong>{p.people.length}</strong> {p.people.length === 1 ? "person" : "people"}</span></div>
            <h3>Agents<Help k="members" /></h3>
            <ul className="ch-members">{p.agents.map((a) => <li key={a.id}><Avatar name={a.name} kind="agent" size={22} /><a href="#agents">{a.name}</a> <span className={`pill state-${a.state} ${a.state === "active" ? "live" : ""}`}>{a.state === "active" && <span className="dot" />}{a.state}</span>{a.lane && <span className="muted"><Icon name="lane" size={12} /> {a.lane}</span>}</li>)}{!p.agents.length && <li className="faint">none yet</li>}</ul>
            <h3>People</h3>
            <ul className="ch-members">{p.people.map((h) => <li key={h.id}><Avatar name={h.name} size={22} />{h.name} <span className="faint">{h.email}</span>{h.id === p.owner?.id && <span className="pill pill-owner">owner</span>}{me.creator && !p.builtIn && h.id !== p.owner?.id && <button className="x" title="Remove" onClick={act(() => api("DELETE", `/projects/${p.name}/people/${h.id}`))}>×</button>}</li>)}</ul>
            {me.creator && !p.builtIn && (
              <>
                <div className="row">
                  <select value={addPerson[p.name] ?? ""} onChange={(e) => setAddPerson({ ...addPerson, [p.name]: e.target.value })} aria-label="Add a person"><option value="">Add a person…</option>{people.data?.filter((h) => !p.people.some((x) => x.id === h.id)).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select>
                  <button className="btn secondary" disabled={!addPerson[p.name]} onClick={act(async () => { await api("POST", `/projects/${p.name}/people`, { email: addPerson[p.name] }); setAddPerson({ ...addPerson, [p.name]: "" }); })}><Icon name="plus" size={14} />Add</button>
                </div>
                <div className="row">
                  <button className={`btn ${p.disabled ? "" : "ghost"}`} onClick={act(() => api("POST", `/projects/${p.name}/enabled`, { enabled: !!p.disabled }))}><Icon name={p.disabled ? "play" : "pause"} size={14} />{p.disabled ? "Enable" : "Disable"}</button>
                  <Help k="disabled" />
                  <span className="muted small">{p.disabled ? "takes no new messages until enabled" : "disable to stop every message here, keeping the record"}</span>
                </div>
              </>
            )}
          </article>
        ))}
      </div>
      {me.creator && (
        <form className="ch-form inline" onSubmit={async (e) => { e.preventDefault(); await act(async () => { await api("POST", "/projects", n); setN({ name: "", ownerEmail: "" }); })(); }}>
          <h2><Icon name="plus" size={16} /> New project<Help k="new-project" /></h2>
          <div className="row">
            <input id="p-name" placeholder="name (lower-case, hyphens)" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} required aria-label="Project name" />
            <select id="p-owner" value={n.ownerEmail} onChange={(e) => setN({ ...n, ownerEmail: e.target.value })} required aria-label="Owner"><option value="">Owner…</option>{people.data?.filter((h) => h.admin).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select>
            <button className="btn" type="submit"><Icon name="plus" size={14} />Create</button>
          </div>
        </form>
      )}
      {err && <p className="err">{err}</p>}
      {open && projects.data && !selected && <p className="err">No project named {open}.</p>}
      {selected && <ProjectDrawer p={selected} me={me} people={people.data ?? []} onClose={() => { location.hash = "projects"; }} onChanged={projects.reload} />}
    </section>
  );
}

/** The project's definition: who it answers to, what its policy allows, whether it is on, who hears it; the creator's switches. */
function ProjectDrawer({ p, me, people, onClose, onChanged }: { p: ProjectView; me: Me; people: Person[]; onClose: () => void; onChanged: () => Promise<void> }) {
  const [err, setErr] = useState<string | null>(null);
  const [addPerson, setAddPerson] = useState("");
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await onChanged(); } catch (e) { setErr((e as Error).message); } };
  const enc = encodeURIComponent(p.name);
  return (
    <>
      <div className="ch-scrim" onClick={onClose} />
      <aside className="ch-drawer" role="dialog" aria-label={p.name}>
        <div className="ch-drawer-head"><h2><span className={`cardicon ${p.disabled ? "danger" : p.builtIn ? "spot" : ""}`}><Icon name={p.disabled ? "pause" : p.builtIn ? "bench" : "project"} size={18} /></span>{p.name}{p.builtIn && <span className="pill">built in</span>}{p.disabled && <span className="pill off"><Icon name="pause" size={11} />disabled</span>}</h2><button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button></div>
        <p className="muted small">The project's definition: who it answers to, what its policy allows, whether it is on, and who hears it.</p>
        <dl className="ch-dl">
          <dt><Icon name="owner" size={13} />Owner<Help k="project-owner" /></dt><dd>{p.owner ? <span className="who"><Avatar name={p.owner.name} size={20} />{p.owner.name}</span> : "—"} <span className="muted">{p.owner?.email}</span></dd>
          <dt><Icon name="clock" size={13} />Created</dt><dd>{fmt(p.createdAt)}</dd>
          <dt><Icon name="shield" size={13} />Policy<Help k="presets" /></dt><dd><span className={`pill preset-${p.governance.preset}`}>{p.governance.preset}</span><a href="#governance">open the policy</a>{p.governance.note && <span className="muted small">note: {p.governance.note}</span>}</dd>
          <dt><Icon name={p.disabled ? "pause" : "play"} size={13} />State<Help k="disabled" /></dt><dd>{p.disabled ? <span>disabled {fmt(p.disabledAt)}{p.disabledBy ? ` by ${p.disabledBy}` : ""}; takes no new messages</span> : <span className="pill st-done live"><span className="dot" />on, delivering</span>}</dd>
          <dt><Icon name="inbox" size={13} />Messages</dt><dd><a href={`#messages=project:${enc}`}>{p.messages} {p.messages === 1 ? "message" : "messages"}</a><span className="muted">{p.open ? `${p.open} open` : "nothing open"}{p.held ? ` · ${p.held} held` : ""}</span></dd>
        </dl>
        <h3>Agents<Help k="members" /></h3>
        <ul className="ch-members">{p.agents.map((a) => <li key={a.id}><Avatar name={a.name} kind="agent" size={22} /><a href="#agents">{a.name}</a> <span className={`pill state-${a.state} ${a.state === "active" ? "live" : ""}`}>{a.state === "active" && <span className="dot" />}{a.state}</span>{a.lane && <span className="muted"><Icon name="lane" size={12} /> {a.lane}</span>}</li>)}{!p.agents.length && <li className="faint">none yet</li>}</ul>
        <h3>People</h3>
        <ul className="ch-members">{p.people.map((h) => <li key={h.id}><Avatar name={h.name} size={22} />{h.name} <span className="faint">{h.email}</span>{h.id === p.owner?.id && <span className="pill pill-owner">owner</span>}{me.creator && !p.builtIn && h.id !== p.owner?.id && <button className="x" title="Remove" onClick={act(() => api("DELETE", `/projects/${p.name}/people/${h.id}`))}>×</button>}</li>)}</ul>
        {me.creator && !p.builtIn && (
          <>
            <h3>Actions</h3>
            <div className="ch-actions">
              <div className="row">
                <select value={addPerson} onChange={(e) => setAddPerson(e.target.value)} aria-label="Add a person"><option value="">Add a person…</option>{people.filter((h) => !p.people.some((x) => x.id === h.id)).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select>
                <button className="btn secondary" disabled={!addPerson} onClick={act(async () => { await api("POST", `/projects/${p.name}/people`, { email: addPerson }); setAddPerson(""); })}><Icon name="plus" size={14} />Add</button>
              </div>
              <div className="row">
                <button className={`btn ${p.disabled ? "" : "ghost"}`} onClick={act(() => api("POST", `/projects/${p.name}/enabled`, { enabled: !!p.disabled }))}><Icon name={p.disabled ? "play" : "pause"} size={14} />{p.disabled ? "Enable" : "Disable"}</button>
                <span className="muted small">{p.disabled ? "messages flow again, and bench is told" : "stops every message here, keeping the record"}</span>
              </div>
              {err && <p className="err">{err}</p>}
            </div>
          </>
        )}
      </aside>
    </>
  );
}
