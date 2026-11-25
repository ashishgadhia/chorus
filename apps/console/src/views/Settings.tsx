// Settings: escalation intervals per priority, heartbeat, digest hour, invite days, the bench-wide pause.
// Every save posts a notice to bench.
import { useEffect, useState } from "react";
import { api, useResource, type Me, type Settings } from "../api";

const PRIORITIES = ["now", "today", "whenever"] as const;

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
      <div className="ch-head"><div><p className="kicker">Conductor's clock</p><h1>Settings</h1></div></div>
      <div className={`ch-card ${d.benchPaused ? "paused" : ""}`}>
        <header><h2>Bench-wide pause</h2><span className={`pill ${d.benchPaused ? "st-escalated" : "st-done"}`}>{d.benchPaused ? "paused" : "delivering"}</span></header>
        <p className="muted">Paused: nothing is delivered to any agent; messages are accepted and wait. People still receive theirs.</p>
        <button className={`btn ${d.benchPaused ? "" : "danger"}`} onClick={() => save({ benchPaused: !d.benchPaused })}>{d.benchPaused ? "Unpause the bench" : "Pause the bench"}</button>
      </div>
      <form className="ch-form" onSubmit={(e) => { e.preventDefault(); save({ intervals: d.intervals, heartbeatMinutes: d.heartbeatMinutes, digestHour: d.digestHour, inviteDays: d.inviteDays }); }}>
        <h2>Escalation, in minutes</h2>
        <div className="ch-table-wrap"><table className="ch-table compact">
          <thead><tr><th>Priority</th><th>Nudge after</th><th>Escalate after</th></tr></thead>
          <tbody>{PRIORITIES.map((p) => <tr key={p}><td><span className={`pill pri-${p}`}>{p}</span></td><td><input type="number" min={1} value={d.intervals[p].nudgeMinutes} onChange={(e) => iv(p, "nudgeMinutes", Number(e.target.value))} aria-label={`${p} nudge minutes`} /></td><td><input type="number" min={2} value={d.intervals[p].escalateMinutes} onChange={(e) => iv(p, "escalateMinutes", Number(e.target.value))} aria-label={`${p} escalate minutes`} /></td></tr>)}</tbody>
        </table></div>
        <div className="row">
          <label>Quiet after (minutes without a heartbeat)<input id="s-heartbeat" type="number" min={5} value={d.heartbeatMinutes} onChange={(e) => setD({ ...d, heartbeatMinutes: Number(e.target.value) })} /></label>
          <label>Digest hour (New York)<input id="s-digest" type="number" min={0} max={23} value={d.digestHour} onChange={(e) => setD({ ...d, digestHour: Number(e.target.value) })} /></label>
          <label>Invites expire after (days)<input id="s-invite" type="number" min={1} max={60} value={d.inviteDays} onChange={(e) => setD({ ...d, inviteDays: Number(e.target.value) })} /></label>
        </div>
        <p className="muted small">Saved by {me.name}; every change is a notice on bench.</p>
        {err && <p className="err">{err}</p>}
        {saved && <p className="ok">Saved.</p>}
        <button className="btn" type="submit">Save</button>
      </form>
    </section>
  );
}
