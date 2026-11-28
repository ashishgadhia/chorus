// Settings: escalation intervals per priority, heartbeat, digest hour, invite days, the bench-wide pause.
// Every save posts a notice to bench.
import { useEffect, useState } from "react";
import { api, useResource, type Me, type Settings } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";

const PRIORITIES = ["now", "today", "whenever"] as const;

interface Person { id: string; name: string; email: string; admin: boolean; creator: boolean; nameSet: boolean; owns: number }

/** Who is allowed on the platform: admins sign in to the console; owners answer for agents. One name field each. */
function People({ me }: { me: Me }) {
  const people = useResource<Person[]>("/people", 30000);
  const [names, setNames] = useState<Record<string, string>>({});
  const [add, setAdd] = useState({ email: "", name: "" });
  const [err, setErr] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await people.reload(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="ch-card">
      <header><span className="cardicon spot"><Icon name="people" size={18} /></span><h2>People<Help k="people" /></h2><span className="muted small">who is allowed on the platform, and the name each is shown as</span></header>
      <div className="ch-table-wrap"><table className="ch-table compact">
        <thead><tr><th>Person</th><th>Name<Help k="name" /></th><th>Role<Help k="people" /></th><th>Owns</th><th></th></tr></thead>
        <tbody>
          {people.data?.map((p) => {
            const draft = names[p.id] ?? p.name;
            const canRename = me.creator || p.id === me.id;
            return (
              <tr key={p.id} style={{ cursor: "default" }}>
                <td><span className="who"><Avatar name={p.name} size={24} /><span className="muted">{p.email}</span></span></td>
                <td><div className="row"><input value={draft} onChange={(e) => setNames({ ...names, [p.id]: e.target.value })} aria-label={`Name for ${p.email}`} disabled={!canRename} style={{ minWidth: "12rem" }} />{canRename && draft.trim() !== p.name && <button className="btn secondary" onClick={act(async () => { await api("PATCH", `/people/${p.id}`, { name: draft.trim() }); setNames({ ...names, [p.id]: draft.trim() }); })}><Icon name="check" size={14} />Save</button>}</div></td>
                <td>{p.creator && <span className="pill pill-owner">creator</span>}{p.admin && !p.creator && <span className="pill state-active">admin</span>}{!p.admin && <span className="pill">owner</span>}</td>
                <td className="muted">{p.owns ? `${p.owns} agent${p.owns === 1 ? "" : "s"}` : "—"}</td>
                <td>{me.creator && !p.creator && (p.admin
                  ? <button className="link" onClick={act(() => api("POST", `/people/${p.id}/admin`, { admin: false }))}>Remove admin</button>
                  : <button className="link" onClick={act(() => api("POST", `/people/${p.id}/admin`, { admin: true }))}>Make admin</button>)}</td>
              </tr>
            );
          })}
          {people.data && !people.data.length && <tr><td colSpan={5} className="muted">Nobody yet.</td></tr>}
        </tbody>
      </table></div>
      {me.creator && (
        <form className="row" onSubmit={async (e) => { e.preventDefault(); await act(async () => { await api("POST", "/people", { email: add.email.trim(), ...(add.name.trim() ? { name: add.name.trim() } : {}) }); setAdd({ email: "", name: "" }); })(); }}>
          <input type="email" placeholder="Email of the person to allow" value={add.email} onChange={(e) => setAdd({ ...add, email: e.target.value })} required aria-label="Email" />
          <input placeholder="Name (as it should show)" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} aria-label="Name" />
          <button className="btn" type="submit"><Icon name="plus" size={14} />Allow as admin</button>
        </form>
      )}
      <p className="muted small">An admin signs in to the console and sees everything; an owner is a person named on an agent's record. A name set here is kept; sign-in does not overwrite it. Only the creator allows people and changes roles.</p>
      {err && <p className="err">{err}</p>}
    </div>
  );
}

export function SettingsView({ me }: { me: Me }) {
  const s = useResource<Settings>("/settings", 0);
  const [d, setD] = useState<Settings | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (s.data) setD(s.data); }, [s.data]);
  if (!d) return <section className="ch-view"><p className="muted">{s.error ?? "Loading…"}</p></section>;
  const save = async (patch: Partial<Settings>) => { setErr(null); setSaved(false); try { const next = await api<Settings>("PATCH", "/settings", patch); setD(next); setSaved(true); } catch (e) { setErr((e as Error).message); } };
  const iv = (p: string, k: "nudgeMinutes" | "escalateMinutes", v: number) => setD({ ...d, intervals: { ...d.intervals, [p]: { ...d.intervals[p], [k]: v } } });
  return (
    <section className="ch-view">
      <div className="ch-head"><div className="title"><p className="kicker"><Icon name="settings" size={14} />Who is allowed, and Conductor's clock</p><h1>Settings<Help k="settings" /></h1></div></div>
      <People me={me} />
      <div className={`ch-card ${d.benchPaused ? "paused" : ""}`}>
        <header><span className={`cardicon ${d.benchPaused ? "danger" : "signal"}`}><Icon name={d.benchPaused ? "pause" : "play"} size={18} /></span><h2>Bench-wide pause<Help k="bench-pause" /></h2><span className={`pill ${d.benchPaused ? "st-escalated" : "st-done live"}`}><span className="dot" />{d.benchPaused ? "paused" : "delivering"}</span></header>
        <p className="muted">Paused: nothing is delivered to any agent; messages are accepted and wait. People still receive theirs.</p>
        <div><button className={`btn ${d.benchPaused ? "" : "danger"}`} onClick={() => save({ benchPaused: !d.benchPaused })}><Icon name={d.benchPaused ? "play" : "pause"} size={14} />{d.benchPaused ? "Unpause the bench" : "Pause the bench"}</button></div>
      </div>
      <form className="ch-form inline" onSubmit={(e) => { e.preventDefault(); save({ intervals: d.intervals, heartbeatMinutes: d.heartbeatMinutes, digestHour: d.digestHour, inviteDays: d.inviteDays }); }}>
        <h2><Icon name="nudge" size={16} /> Escalation, in minutes<Help k="intervals" /></h2>
        <p className="muted small">How long a message of each priority may wait without an acknowledgement before Conductor nudges the recipient, and before it escalates to the owner and lists the item as a dead letter.</p>
        <div className="ch-table-wrap"><table className="ch-table compact">
          <thead><tr><th>Priority</th><th>Nudge after</th><th>Escalate after</th></tr></thead>
          <tbody>{PRIORITIES.map((p) => <tr key={p} style={{ cursor: "default" }}><td><span className={`pill pri-${p}`}>{p}</span></td><td><input type="number" min={1} value={d.intervals[p].nudgeMinutes} onChange={(e) => iv(p, "nudgeMinutes", Number(e.target.value))} aria-label={`${p} nudge minutes`} /></td><td><input type="number" min={2} value={d.intervals[p].escalateMinutes} onChange={(e) => iv(p, "escalateMinutes", Number(e.target.value))} aria-label={`${p} escalate minutes`} /></td></tr>)}</tbody>
        </table></div>
        <div className="row">
          <label><span>Quiet after (minutes without a heartbeat)<Help k="heartbeat" /></span><input id="s-heartbeat" type="number" min={5} value={d.heartbeatMinutes} onChange={(e) => setD({ ...d, heartbeatMinutes: Number(e.target.value) })} /></label>
          <label><span>Digest hour (New York)<Help k="digest" /></span><input id="s-digest" type="number" min={0} max={23} value={d.digestHour} onChange={(e) => setD({ ...d, digestHour: Number(e.target.value) })} /></label>
          <label><span>Invites expire after (days)<Help k="invite-days" /></span><input id="s-invite" type="number" min={1} max={60} value={d.inviteDays} onChange={(e) => setD({ ...d, inviteDays: Number(e.target.value) })} /></label>
        </div>
        <p className="muted small">Saved by {me.name}; every change is a notice on bench.</p>
        {err && <p className="err">{err}</p>}
        {saved && <p className="ok">Saved.</p>}
        <div><button className="btn" type="submit"><Icon name="check" size={14} />Save</button></div>
      </form>
    </section>
  );
}
