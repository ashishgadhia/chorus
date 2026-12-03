// The log: filters by project, member, kind, status, priority, date and text; a thread drawer; a composer for
// a person's message (a directive, a request, a notice, an answer).
import { useMemo, useState } from "react";
import { api, useResource, fmt, type Me, type MessageView, type ProjectView } from "../api";
import { Icon, Avatar } from "../icons";
import { Attachments } from "../attachments";
import { Help } from "../help";

const KINDS = ["directive", "notice", "request", "question", "answer"];
const PRIORITIES = ["now", "today", "whenever"];
const KIND_ICON: Record<string, string> = { directive: "owner", notice: "mail", request: "send", question: "thread", answer: "check" };

export function Messages({ me, thread, initial, back }: { me: Me; thread: string | null; initial?: { project?: string; member?: string }; back: string }) {
  const [f, setF] = useState(() => { let hide = true; try { hide = localStorage.getItem("chorus-hide-system") !== "0"; } catch { /* the default */ } return { project: initial?.project ?? "", member: initial?.member ?? "", kind: "", status: "all", priority: "", from: "", to: "", q: "", system: hide ? "exclude" : "include" }; });   // Chorus's and Conductor's notices are hidden by default; the choice is remembered per browser
  const qs = useMemo(() => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(f)) if (v) p.set(k, k === "from" || k === "to" ? new Date(v).toISOString() : v); p.set("limit", "200"); return p.toString(); }, [f]);
  const log = useResource<MessageView[]>(`/messages?${qs}`, 20000);
  const projects = useResource<ProjectView[]>("/projects", 0);
  const [compose, setCompose] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const show = (id: string) => { location.hash = `m=${id}`; };

  if (thread) return (
    <section className="ch-view">
      <Thread id={thread} me={me} back={back} onChanged={log.reload} />
    </section>
  );
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="inbox" size={14} />The record</p><h1>Messages<Help k="messages" /></h1></div>
        <button className="btn" onClick={() => setCompose(true)}><Icon name="write" size={16} />Write</button>
      </div>
      <div className="ch-filters">
        <select id="f-project" value={f.project} onChange={set("project")} aria-label="Project"><option value="">Every project</option>{projects.data?.map((p) => <option key={p.id} value={p.name}>{p.name}{p.disabled ? " (disabled)" : ""}</option>)}</select>
        <input id="f-member" placeholder="Agent or person" value={f.member} onChange={set("member")} aria-label="Agent or person" />
        <select id="f-kind" value={f.kind} onChange={set("kind")} aria-label="Kind"><option value="">Any kind</option>{KINDS.map((k) => <option key={k}>{k}</option>)}</select>
        <select id="f-status" value={f.status} onChange={set("status")} aria-label="Status"><option value="all">Any status</option><option value="open">Open</option><option value="ack">Acknowledged</option><option value="done">Done</option></select>
        <select id="f-priority" value={f.priority} onChange={set("priority")} aria-label="Priority"><option value="">Any priority</option>{PRIORITIES.map((k) => <option key={k}>{k}</option>)}</select>
        <input id="f-from" type="date" value={f.from} onChange={set("from")} aria-label="From date" />
        <input id="f-to" type="date" value={f.to} onChange={set("to")} aria-label="To date" />
        <input id="f-q" type="search" placeholder="Text contains" value={f.q} onChange={set("q")} aria-label="Text contains" />
        <label className="check"><input id="f-system" type="checkbox" checked={f.system === "exclude"} onChange={(e) => { setF({ ...f, system: e.target.checked ? "exclude" : "include" }); try { localStorage.setItem("chorus-hide-system", e.target.checked ? "1" : "0"); } catch { /* fine */ } }} /> Hide Chorus and Conductor notices<Help k="hide-system" /></label>
      </div>
      {log.error && <p className="err">{log.error}</p>}
      <div className="ch-table-wrap"><table className="ch-table messages">
        <thead><tr><th>When</th><th>Project</th><th>From</th><th>To</th><th>Kind<Help k="kind" /></th><th>Priority<Help k="priority" /></th><th>Text</th><th>Status<Help k="status" /></th></tr></thead>
        <tbody>
          {log.data?.map((m) => (
            <tr key={m.id} className={m.system ? "system" : ""} onClick={() => show(m.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && show(m.id)}>
              <td className="k"><strong>{fmt(m.createdAt)}</strong><br />{m.id}</td>
              <td><a href={`#project=${encodeURIComponent(m.project)}`} onClick={(e) => e.stopPropagation()} title={`Open ${m.project}`}>{m.project}</a></td>
              <td><span className="who"><Avatar name={m.from} kind={m.fromKind} size={22} />{m.from}</span></td>
              <td>{m.to.join(", ")}</td>
              <td><span className={`pill kind-${m.kind}`}><Icon name={KIND_ICON[m.kind] ?? "mail"} size={12} />{m.kind}</span></td>
              <td><span className={`pill pri-${m.priority}`}>{m.priority}</span></td>
              <td className="text">{m.re && <span className="muted">↳ {m.re} · </span>}{m.text.length > 160 ? m.text.slice(0, 160) + "…" : m.text}</td>
              <td>{statusOf(m)}</td>
            </tr>
          ))}
          {log.data && !log.data.length && <tr><td colSpan={8}><div className="ch-empty"><span className="glyph"><Icon name="inbox" size={22} /></span><strong>Nothing matches.</strong><span>Loosen a filter, or write the first message.</span></div></td></tr>}
        </tbody>
      </table></div>
      {compose && <Composer me={me} projects={projects.data ?? []} onClose={() => setCompose(false)} onSent={() => { setCompose(false); log.reload(); }} />}
    </section>
  );
}

function statusOf(m: MessageView) {
  const rs = m.recipients ?? [];
  if (!rs.length) return <span className="muted">—</span>;
  const open = rs.filter((r) => !r.ackedAt).length, done = rs.filter((r) => r.doneAt).length, esc = rs.filter((r) => r.escalatedAt && !r.ackedAt).length;
  if (rs.some((r) => r.status === "held")) return <span className="pill st-held"><Icon name="shield" size={11} />held</span>;
  if (rs.some((r) => r.status === "refused") && rs.every((r) => r.status === "refused")) return <span className="pill st-escalated"><Icon name="shield" size={11} />refused</span>;
  if (esc) return <span className="pill st-escalated"><span className="dot" />escalated</span>;
  if (open) return <span className="pill st-open"><span className="dot" />open{rs.length > 1 ? ` ${open}/${rs.length}` : ""}</span>;
  if (done === rs.length) return <span className="pill st-done"><Icon name="check" size={11} />done</span>;
  return <span className="pill st-ack">ack</span>;
}

export function Thread({ id, me, onClose, back, onChanged, live }: { id: string; me: Me; onClose?: () => void; back?: string; onChanged?: () => void; live?: boolean }) {
  const t = useResource<MessageView[]>(`/messages/${id}/thread`, live ? 4000 : 15000); // live: a conversation with an agent, refreshed every few seconds
  const [reply, setReply] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const root = t.data?.[0];
  const mine = root?.recipients?.some((r) => r.name === me.name && r.kind === "person");
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await t.reload(); onChanged?.(); } catch (e) { setErr((e as Error).message); } };
  return (
    <>
      {onClose && <div className="ch-scrim" onClick={onClose} />}
      <section className={onClose ? "ch-drawer" : "ch-page"} role={onClose ? "dialog" : undefined} aria-label={`Thread ${id}`}>
        <div className={onClose ? "ch-drawer-head" : "ch-page-head"}>{back && <a className="ch-back" href={back}><Icon name="back" size={16} />Back</a>}<h2><Icon name="thread" size={18} />{id}<Help k="thread" /></h2>{onClose && <button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button>}</div>
        {t.error && <p className="err">{t.error}</p>}
        {t.data?.map((m, i) => (
          <article key={m.id} className={`ch-msg ${i === 0 ? "root" : ""}`}>
            <header><Avatar name={m.from} kind={m.fromKind} size={22} /><strong>{m.from}</strong><span>→ {m.to.join(", ")}</span><span className={`pill kind-${m.kind}`}>{m.kind}</span><span className={`pill pri-${m.priority}`}>{m.priority}</span><span>{fmt(m.createdAt)} · {m.project}{i > 0 ? ` · ${m.id}` : ""}</span></header>
            <p className="body">{m.text}</p>
            <Attachments list={m.attachments} />
            {m.links.length > 0 && <p className="links">{m.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer">{l}</a>)}</p>}
            {m.recipients && m.recipients.length > 0 && (
              <ul className="ch-recipients">{m.recipients.map((r) => <li key={r.name}><Icon name={r.doneAt ? "check" : r.ackedAt ? "check" : r.escalatedAt ? "dead" : r.deliveredAt ? "clock" : "mail"} size={13} />{r.name}: {r.doneAt ? `done (${r.resolution})` : r.ackedAt ? "acknowledged" : r.escalatedAt ? `escalated, ${r.nudges} nudges` : r.deliveredAt ? `delivered, waiting${r.nudges ? `, ${r.nudges} nudges` : ""}` : "not yet delivered"}</li>)}</ul>
            )}
          </article>
        ))}
        {root && (
          <div className="ch-actions">
            <div className="row">
              {mine && root.status === "open" && <button className="btn secondary" onClick={() => act(() => api("POST", `/messages/${id}/ack`))}><Icon name="check" size={14} />Acknowledge</button>}
              {mine && root.status !== "done" && ["directive", "request", "question"].includes(root.kind) && <button className="btn secondary" onClick={() => { const resolution = reply.trim() || "done"; act(() => api("POST", `/messages/${id}/done`, { resolution })); }}><Icon name="check" size={14} />Mark done{reply.trim() ? " with the reply" : ""}</button>}
            </div>
            <textarea id="reply" placeholder={`Reply to ${root.from} in this thread`} value={reply} onChange={(e) => setReply(e.target.value)} rows={3} />
            <button className="btn" disabled={!reply.trim()} onClick={() => act(async () => { await api("POST", "/messages", { project: root.project, to: [root.from], kind: "answer", text: reply, re: root.id }); setReply(""); })}><Icon name="send" size={14} />Send answer</button>
            {err && <p className="err">{err}</p>}
          </div>
        )}
      </section>
    </>
  );
}

export function Composer({ me, projects, onClose, onSent, initial, title }: { me: Me; projects: ProjectView[]; onClose: () => void; onSent: (id: string) => void; initial?: { project?: string; to?: string; kind?: string; priority?: string }; title?: string }) {
  const usable = projects.filter((p) => !p.disabled); // a disabled project takes no new messages
  const [m, setM] = useState({ project: initial?.project ?? usable.find((p) => !p.builtIn)?.name ?? usable[0]?.name ?? "", to: initial?.to ?? "", kind: initial?.kind ?? "request", priority: initial?.priority ?? "today", text: "", links: "" });
  const [err, setErr] = useState<string | null>(null);
  const members = usable.find((p) => p.name === m.project);
  const names = ["Everyone", ...(members?.agents.map((a) => a.name) ?? []), ...(members?.people.filter((p) => p.name !== me.name).map((p) => p.name) ?? [])];
  return (
    <>
      <div className="ch-scrim" onClick={onClose} />
      <aside className="ch-drawer" role="dialog" aria-label="Write a message">
        <div className="ch-drawer-head"><h2><Icon name="write" size={18} />{title ?? "Write"}<Help k="write" /></h2><button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button></div>
        <form className="ch-form" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { const sent = await api<{ id: string }>("POST", "/messages", { project: m.project, to: m.to.split(",").map((s) => s.trim()).filter(Boolean), kind: m.kind, priority: m.priority, text: m.text, links: m.links.split(/\s+/).filter(Boolean) }); onSent(sent.id); } catch (er) { setErr((er as Error).message); } }}>
          <label>Project<select id="c-project" value={m.project} onChange={(e) => setM({ ...m, project: e.target.value, to: "" })}>{usable.map((p) => <option key={p.id}>{p.name}</option>)}</select></label>
          <label>To<input id="c-to" list="c-names" placeholder="Names, comma-separated, or Everyone" value={m.to} onChange={(e) => setM({ ...m, to: e.target.value })} required /><datalist id="c-names">{names.map((n) => <option key={n} value={n} />)}</datalist></label>
          <div className="row">
            <label><span>Kind<Help k="kind" /></span><select id="c-kind" value={m.kind} onChange={(e) => setM({ ...m, kind: e.target.value })}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
            <label><span>Priority<Help k="priority" /></span><select id="c-priority" value={m.priority} onChange={(e) => setM({ ...m, priority: e.target.value })}>{PRIORITIES.map((k) => <option key={k}>{k}</option>)}</select></label>
          </div>
          <label>Text<textarea id="c-text" rows={6} value={m.text} onChange={(e) => setM({ ...m, text: e.target.value })} required placeholder="Plain words. Names of things, never values." /></label>
          <label>Links<input id="c-links" placeholder="URLs, space-separated" value={m.links} onChange={(e) => setM({ ...m, links: e.target.value })} /></label>
          <p className="muted small">A directive from you is an instruction. Everything else is a request, a notice, a question or an answer.</p>
          {err && <p className="err">{err}</p>}
          <button className="btn" type="submit"><Icon name="send" size={14} />Send</button>
        </form>
      </aside>
    </>
  );
}
