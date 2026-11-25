// Dead letters: escalated items nobody acknowledged, oldest first. Re-deliver, reassign, or close with a resolution.
import { useState } from "react";
import { api, useResource, fmt, type Me, type MessageView } from "../api";

export function DeadLetters({ me }: { me: Me }) {
  const dead = useResource<MessageView[]>("/dead-letters", 20000);
  const [err, setErr] = useState<string | null>(null);
  const [to, setTo] = useState<Record<string, string>>({});
  const [res, setRes] = useState<Record<string, string>>({});
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await dead.reload(); } catch (e) { setErr((e as Error).message); } };
  return (
    <section className="ch-view">
      <div className="ch-head"><div><p className="kicker">Nobody answered</p><h1>Dead letters</h1></div></div>
      {dead.error && <p className="err">{dead.error}</p>}
      {dead.data && !dead.data.length && <p className="muted">Nothing is stuck. {me.name}, the bench is current.</p>}
      <div className="ch-cards">
        {dead.data?.map((m) => (
          <article key={m.id} className="ch-card">
            <header><h2><a href={`#m=${m.id}`}>{m.id}</a></h2><span className={`pill kind-${m.kind}`}>{m.kind}</span><span className={`pill pri-${m.priority}`}>{m.priority}</span></header>
            <p className="muted">{m.project} · from {m.from} · {fmt(m.createdAt)}</p>
            <p className="body">{m.text}</p>
            <p>Waiting on: {m.waiting?.map((w) => `${w.name} (escalated ${fmt(w.escalatedAt)}, ${w.nudges} nudges)`).join("; ")}</p>
            <div className="ch-actions">
              <div className="row">
                <button className="btn secondary" onClick={act(() => api("POST", `/dead-letters/${m.id}/redeliver`))}>Re-deliver</button>
                <input placeholder="Reassign to (a member's name)" value={to[m.id] ?? ""} onChange={(e) => setTo({ ...to, [m.id]: e.target.value })} aria-label="Reassign to" />
                <button className="btn secondary" disabled={!to[m.id]} onClick={act(() => api("POST", `/dead-letters/${m.id}/reassign`, { to: to[m.id] }))}>Reassign</button>
              </div>
              <div className="row">
                <input placeholder="Resolution" value={res[m.id] ?? ""} onChange={(e) => setRes({ ...res, [m.id]: e.target.value })} aria-label="Resolution" />
                <button className="btn secondary" disabled={!res[m.id]} onClick={act(() => api("POST", `/dead-letters/${m.id}/close`, { resolution: res[m.id] }))}>Close</button>
              </div>
            </div>
          </article>
        ))}
      </div>
      {err && <p className="err">{err}</p>}
    </section>
  );
}
