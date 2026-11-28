// Dead letters: escalated items nobody acknowledged, oldest first. Re-deliver, reassign, or close with a resolution.
import { useState } from "react";
import { api, useResource, fmt, type Me, type MessageView } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";

export function DeadLetters({ me }: { me: Me }) {
  const dead = useResource<MessageView[]>("/dead-letters", 20000);
  const [err, setErr] = useState<string | null>(null);
  const [to, setTo] = useState<Record<string, string>>({});
  const [res, setRes] = useState<Record<string, string>>({});
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await dead.reload(); } catch (e) { setErr((e as Error).message); } };
  return (
    <section className="ch-view">
      <div className="ch-head"><div className="title"><p className="kicker"><Icon name="dead" size={14} />Nobody answered</p><h1>Dead letters<Help k="dead-letters" /></h1></div></div>
      {dead.error && <p className="err">{dead.error}</p>}
      {dead.data && !dead.data.length && <div className="ch-card"><div className="ch-empty"><span className="glyph" style={{ background: "var(--signal-soft)", color: "var(--signal)" }}><Icon name="check" size={22} /></span><strong>Nothing is stuck.</strong><span>{me.name}, the bench is current.</span></div></div>}
      <div className="ch-cards">
        {dead.data?.map((m) => (
          <article key={m.id} className="ch-card">
            <header><span className="cardicon danger"><Icon name="dead" size={18} /></span><h2><a href={`#m=${m.id}`}>{m.id}</a></h2><span className={`pill kind-${m.kind}`}>{m.kind}</span><span className={`pill pri-${m.priority}`}>{m.priority}</span></header>
            <p className="muted small"><span className="who"><Avatar name={m.from} kind={m.fromKind} size={18} />{m.from}</span> · {m.project} · {fmt(m.createdAt)}</p>
            <p className="body">{m.text}</p>
            <p className="small">Waiting on: {m.waiting?.map((w) => `${w.name} (escalated ${fmt(w.escalatedAt)}, ${w.nudges} nudges)`).join("; ")}</p>
            <div className="ch-actions">
              <div className="row">
                <button className="btn secondary" onClick={act(() => api("POST", `/dead-letters/${m.id}/redeliver`))}><Icon name="resend" size={14} />Re-deliver</button>
                <input placeholder="Reassign to (a member's name)" value={to[m.id] ?? ""} onChange={(e) => setTo({ ...to, [m.id]: e.target.value })} aria-label="Reassign to" />
                <button className="btn secondary" disabled={!to[m.id]} onClick={act(() => api("POST", `/dead-letters/${m.id}/reassign`, { to: to[m.id] }))}><Icon name="arrow" size={14} />Reassign</button>
                <Help k="dead-actions" />
              </div>
              <div className="row">
                <input placeholder="Resolution" value={res[m.id] ?? ""} onChange={(e) => setRes({ ...res, [m.id]: e.target.value })} aria-label="Resolution" />
                <button className="btn secondary" disabled={!res[m.id]} onClick={act(() => api("POST", `/dead-letters/${m.id}/close`, { resolution: res[m.id] }))}><Icon name="check" size={14} />Close</button>
              </div>
            </div>
          </article>
        ))}
      </div>
      {err && <p className="err">{err}</p>}
    </section>
  );
}
