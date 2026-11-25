// Projects: members and lanes, open counts. Create a project, add or remove a person (creator).
import { useState } from "react";
import { api, useResource, type Me, type ProjectView } from "../api";

export function Projects({ me }: { me: Me }) {
  const projects = useResource<ProjectView[]>("/projects", 20000);
  const people = useResource<Array<{ id: string; name: string; email: string; admin: boolean }>>("/people", 0);
  const [n, setN] = useState({ name: "", ownerEmail: "" });
  const [addPerson, setAddPerson] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await projects.reload(); } catch (e) { setErr((e as Error).message); } };
  return (
    <section className="ch-view">
      <div className="ch-head"><div><p className="kicker">Who hears what</p><h1>Projects</h1></div></div>
      {projects.error && <p className="err">{projects.error}</p>}
      <div className="ch-cards">
        {projects.data?.map((p) => (
          <article key={p.id} className="ch-card">
            <header><h2>{p.name}</h2>{p.builtIn && <span className="pill">built in</span>}{p.open > 0 && <span className="pill st-open">{p.open} open</span>}</header>
            <p className="muted">Owner: {p.owner?.name ?? "—"}</p>
            <h3>Agents</h3>
            <ul className="ch-members">{p.agents.map((a) => <li key={a.id}><a href="#agents">{a.name}</a> <span className={`pill state-${a.state}`}>{a.state}</span>{a.lane && <span className="muted"> · {a.lane}</span>}</li>)}{!p.agents.length && <li className="muted">none</li>}</ul>
            <h3>People</h3>
            <ul className="ch-members">{p.people.map((h) => <li key={h.id}>{h.name} <span className="muted">{h.email}</span>{me.creator && !p.builtIn && h.id !== p.owner?.id && <button className="x" title="Remove" onClick={act(() => api("DELETE", `/projects/${p.name}/people/${h.id}`))}>×</button>}</li>)}</ul>
            {me.creator && !p.builtIn && (
              <div className="row">
                <select value={addPerson[p.name] ?? ""} onChange={(e) => setAddPerson({ ...addPerson, [p.name]: e.target.value })} aria-label="Add a person"><option value="">Add a person…</option>{people.data?.filter((h) => !p.people.some((x) => x.id === h.id)).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select>
                <button className="btn secondary" disabled={!addPerson[p.name]} onClick={act(async () => { await api("POST", `/projects/${p.name}/people`, { email: addPerson[p.name] }); setAddPerson({ ...addPerson, [p.name]: "" }); })}>Add</button>
              </div>
            )}
          </article>
        ))}
      </div>
      {me.creator && (
        <form className="ch-form inline" onSubmit={async (e) => { e.preventDefault(); await act(async () => { await api("POST", "/projects", n); setN({ name: "", ownerEmail: "" }); })(); }}>
          <h2>New project</h2>
          <div className="row">
            <input id="p-name" placeholder="name (lower-case, hyphens)" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} required aria-label="Project name" />
            <select id="p-owner" value={n.ownerEmail} onChange={(e) => setN({ ...n, ownerEmail: e.target.value })} required aria-label="Owner"><option value="">Owner…</option>{people.data?.filter((h) => h.admin).map((h) => <option key={h.id} value={h.email}>{h.name}</option>)}</select>
            <button className="btn" type="submit">Create</button>
          </div>
        </form>
      )}
      {err && <p className="err">{err}</p>}
    </section>
  );
}
