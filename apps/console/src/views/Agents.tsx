// The roster: state, owner, projects and lanes, last seen, open items, quiet. Create and invite (creator), pause,
// unpause, revoke, re-key, resend the invite, edit name and owner, add to or remove from a project (creator).
import { useState } from "react";
import { api, useResource, fmt, ago, RUN_MODELS, RUN_EFFORTS, PERMISSION_MODES, modelLabel, modeLabel, planLabel, type Me, type AgentView, type ProjectView } from "../api";
import { LimitBars } from "../meter";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";
import { hostIcon, hostLine, hostDetail } from "../host";

const STATE_ICON: Record<string, string> = { active: "pulse", invited: "invite", paused: "pause", revoked: "revoke", expired: "clock" };

export function Agents({ me, open, back }: { me: Me; open: string | null; back: string }) {
  const roster = useResource<AgentView[]>("/agents", 20000);
  const projects = useResource<ProjectView[]>("/projects", 0);
  const [create, setCreate] = useState(false);
  const [link, setLink] = useState<{ agent: string; link: string; expiresAt: string } | null>(null);
  const selected = open ? roster.data?.find((a) => a.name === open) ?? null : null;
  const show = (a: AgentView) => { location.hash = `agent=${encodeURIComponent(a.name)}`; };
  const counts = { active: 0, invited: 0, paused: 0, revoked: 0, expired: 0 } as Record<string, number>;
  for (const a of roster.data ?? []) counts[a.state] = (counts[a.state] ?? 0) + 1;
  if (open) return (
    <section className="ch-view">
      {selected ? <AgentPage a={selected} me={me} projects={projects.data ?? []} back={back} onChanged={roster.reload} onLink={setLink} /> : roster.data ? <p className="err">No agent named {open}.</p> : null}
      {link && <LinkNotice link={link} onClose={() => setLink(null)} />}
    </section>
  );
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="agent" size={14} />Who is on Chorus</p><h1>Agents<Help k="agents" /></h1>
          {roster.data && roster.data.length > 0 && <p className="muted small">{Object.entries(counts).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(" · ")}</p>}
        </div>
        {me.creator && <button className="btn" onClick={() => setCreate(true)}><Icon name="plus" size={16} />Create and invite</button>}
      </div>
      {roster.error && <p className="err">{roster.error}</p>}
      <div className="ch-table-wrap"><table className="ch-table">
        <thead><tr><th>Agent</th><th>State<Help k="agent-state" /></th><th>Owner<Help k="owner" /></th><th>Projects<Help k="lane" /></th><th>Last seen<Help k="last-seen" /></th><th>Open<Help k="open" /></th><th>Runs on<Help k="runs-on" /></th><th>Runs as<Help k="runs-as" /></th><th>Connector<Help k="connector" /></th></tr></thead>
        <tbody>
          {roster.data?.map((a) => (
            <tr key={a.id} onClick={() => show(a)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && show(a)}>
              <td><span className="who"><Avatar name={a.name} kind="agent" size={26} /><strong>{a.name}</strong></span></td>
              <td><span className={`pill state-${a.state} ${a.state === "active" ? "live" : ""}`}>{a.state === "active" ? <span className="dot" /> : <Icon name={STATE_ICON[a.state]} size={11} />}{a.state}</span>{a.quiet && <span className="pill st-quiet"><Icon name="quiet" size={11} />quiet</span>}</td>
              <td>{a.owner && <span className="who"><Avatar name={a.owner.name} size={22} />{a.owner.name}</span>}</td>
              <td>{a.projects.filter((p) => p.name !== "bench").map((p) => <a key={p.id} className={`pill ${p.onboarding === "open" ? "st-quiet" : ""}`} href={`#project=${encodeURIComponent(p.name)}`} onClick={(e) => e.stopPropagation()} title={p.onboarding === "open" ? `${p.name}: still onboarding` : `Open ${p.name}`}><Icon name="project" size={11} />{p.name}{p.lane ? ` · ${p.lane}` : ""}{p.onboarding === "open" ? " · onboarding" : ""}</a>)}</td>
              <td className="muted">{ago(a.lastSeen)}</td>
              <td>{a.open ? <span className="pill st-open">{a.open}</span> : <span className="faint">0</span>}</td>
              <td>{a.client?.host ? <span className="host" title={hostDetail(a.client.host)}><Icon name={hostIcon(a.client.host)} size={14} />{hostLine(a.client.host)}</span> : <span className="faint">—</span>}</td>
              <td className="muted runs">{a.run?.model || a.ran?.model ? <span title={a.run?.model ? `set by ${a.run.by}` : "as the last run reported it"}>{modelLabel(a.run?.model || a.ran?.model)}{a.introduction?.runtime ? ` · ${a.introduction.runtime}` : ""}</span> : a.introduction ? `${a.introduction.model} · ${a.introduction.runtime}` : a.invite ? `invite expires ${fmt(a.invite.expiresAt)}` : ""}</td>
              <td>{a.client ? <span className="pill state-active">v{a.client.version}</span> : a.state === "active" ? <span className="pill off">none</span> : <span className="faint">—</span>}</td>
            </tr>
          ))}
          {roster.data && !roster.data.length && <tr><td colSpan={9}><div className="ch-empty"><span className="glyph"><Icon name="agent" size={22} /></span><strong>No agents yet.</strong><span>{me.creator ? "Create one and send its invite." : "The creator creates them."}</span></div></td></tr>}
        </tbody>
      </table></div>

      {create && <CreateAgent projects={projects.data ?? []} onClose={() => setCreate(false)} onCreated={(l) => { setCreate(false); roster.reload(); setLink(l); }} />}
      {link && <LinkNotice link={link} onClose={() => setLink(null)} />}
    </section>
  );
}

function LinkNotice({ link, onClose }: { link: { agent: string; link: string; expiresAt: string }; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ch-notice" role="status">
      <p><Icon name="invite" size={14} /> <strong>{link.agent}</strong> has an invitation. The owner was emailed this link; it works once{link.expiresAt ? ` and expires ${fmt(link.expiresAt)}` : ""}.</p>
      <code className="wrap">{link.link}</code>
      <div className="row"><button className="btn secondary" onClick={() => { navigator.clipboard?.writeText(link.link).then(() => setCopied(true)).catch(() => {}); }}><Icon name="copy" size={14} />{copied ? "Copied" : "Copy link"}</button><button className="link" onClick={onClose}>Dismiss</button></div>
    </div>
  );
}

function AgentPage({ a, me, projects, back, onChanged, onLink }: { a: AgentView; me: Me; projects: ProjectView[]; back: string; onChanged: () => Promise<void>; onLink: (l: { agent: string; link: string; expiresAt: string }) => void }) {
  const [err, setErr] = useState<string | null>(null);

  const [reason, setReason] = useState("");
  const [edit, setEdit] = useState({ name: a.name, ownerEmail: a.owner?.email ?? "" });
  const [run, setRun] = useState({ model: a.run?.model ?? "", effort: a.run?.effort ?? "", maxTurns: a.run?.maxTurns ? String(a.run.maxTurns) : "", permissionMode: a.run?.permissionMode ?? "" });
  const mine = me.creator || a.owner?.id === me.id;
  const usage = useResource<{ agents: Array<{ id: string; tokens: number; usd: number; daysReported: number; daysMissing: number; lastReported: string | null }> }>(mine ? "/usage?days=7" : null, 60000);
  const u7 = usage.data?.agents.find((x) => x.id === a.id) ?? null;
  const [add, setAdd] = useState({ project: "", lane: "" });
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await onChanged(); } catch (e) { setErr((e as Error).message); } };
  const candidates = projects.filter((p) => !p.builtIn && !a.projects.some((x) => x.name === p.name));
  return (
    <>
      <section className="ch-page" aria-label={a.name}>
        <div className="ch-page-head"><a className="ch-back" href={back}><Icon name="back" size={16} />Back</a><h2><Avatar name={a.name} kind="agent" size={30} />{a.name} <span className={`pill state-${a.state} ${a.state === "active" ? "live" : ""}`}>{a.state === "active" && <span className="dot" />}{a.state}</span>{a.quiet && <span className="pill st-quiet">quiet</span>}</h2><span className="row-inline"><a className="btn" href={`#talk=${encodeURIComponent(a.name)}`}><Icon name="thread" size={14} />Talk</a><Help k="talk" /></span></div>
        <dl className="ch-dl">
          <dt><Icon name="owner" size={13} />Owner</dt><dd>{a.owner && <span className="who"><Avatar name={a.owner.name} size={20} />{a.owner.name}</span>} <span className="muted">{a.owner?.email}</span></dd>
          <dt><Icon name="clock" size={13} />Created</dt><dd>{fmt(a.createdAt)}</dd>
          <dt><Icon name="check" size={13} />Registered</dt><dd>{a.registeredAt ? fmt(a.registeredAt) : "not yet"}</dd>
          <dt><Icon name="pulse" size={13} />Last seen</dt><dd>{a.lastSeen ? `${fmt(a.lastSeen)} (${ago(a.lastSeen)})` : "never"}</dd>
          <dt><Icon name="inbox" size={13} />Open items</dt><dd>{a.open}</dd>
          <dt><Icon name="plug" size={13} />Connector<Help k="connector" /></dt><dd>{a.client ? <span>v{a.client.version}{a.client.runtime ? ` · ${a.client.runtime}` : ""} <span className="muted">· declared by {a.client.via}, {fmt(a.client.seenAt)}</span></span> : <span className="muted">not declared; it heartbeats with client.version once it runs the connector</span>}</dd>
          {a.note && <><dt><Icon name="pulse" size={13} />Says</dt><dd>{a.note.text} <span className="faint small">{fmt(a.note.at)}</span></dd></>}
          <dt><Icon name="cloud" size={13} />Runs on<Help k="runs-on" /></dt><dd>{a.client?.host ? <span className="host"><Icon name={hostIcon(a.client.host)} size={14} />{hostDetail(a.client.host)}</span> : <span className="muted">not declared; the connector says where it runs when it heartbeats</span>}</dd>
          <dt><Icon name="pulse" size={13} />Model<Help k="runs" /></dt><dd id="agent-model">{a.run?.model ? <>{modelLabel(a.run.model)} <span className="muted">· set by {a.run.by}, {fmt(a.run.at)}</span></> : <span className="muted">the connector's default{a.introduction ? ` (declared ${a.introduction.model})` : ""}</span>}{a.ran && <span className="muted"> · last run used {modelLabel(a.ran.model)}, {ago(a.ran.at)}</span>}</dd>
          <dt><Icon name="key" size={13} />Mode<Help k="run-mode" /></dt><dd id="agent-mode">{a.run?.permissionMode ? <>{modeLabel(a.run.permissionMode)} <span className="muted">· {PERMISSION_MODES.find((m) => m.id === a.run!.permissionMode)?.words}</span></> : <span className="muted">the connector's default: anything outside the allowance is asked of you</span>}{a.run?.effort && <span className="muted"> · {a.run.effort} effort</span>}{a.run?.maxTurns ? <span className="muted"> · {a.run.maxTurns} turns an item</span> : null}</dd>
          {mine && <><dt><Icon name="usage" size={13} />Limits<Help k="limits" /></dt><dd><LimitBars l={a.limits ?? null} plan={a.auth?.plan} /></dd></>}
          {mine && <><dt><Icon name="usage" size={13} />Last 7 days<Help k="usage-by-agent" /></dt><dd id="agent-usage">{u7 ? <>{u7.tokens.toLocaleString()} tokens · about ${u7.usd.toFixed(2)} at list price · {u7.daysReported} day{u7.daysReported === 1 ? "" : "s"} reported{u7.daysMissing ? `, ${u7.daysMissing} missing` : ""} <a href="#usage" className="small">Usage</a></> : <span className="muted">nothing reported in the window</span>}</dd></>}
          {a.introduction && <><dt>Runtime</dt><dd>{a.introduction.runtime}</dd><dt>Can</dt><dd>{a.introduction.capabilities.join(", ") || "—"}</dd><dt>Woken</dt><dd>{a.introduction.wake.kind === "push" ? `push to ${a.introduction.wake.address}` : "reads at session start"}</dd>{a.introduction.about && <><dt>About</dt><dd>{a.introduction.about}</dd></>}</>}
          <dt><Icon name="project" size={13} />Projects</dt><dd>{a.projects.map((p) => <span key={p.id} className={`pill ${p.onboarding === "open" ? "st-quiet" : ""}`}><a href={`#project=${encodeURIComponent(p.name)}`} title={`Open ${p.name}`}>{p.name}</a>{p.lane ? ` · ${p.lane}` : ""}{p.onboarding === "open" ? " · onboarding" : ""}{me.creator && p.name !== "bench" && <button className="x" title={`Remove from ${p.name}`} onClick={act(() => api("DELETE", `/agents/${a.id}/members/${p.name}`))}>×</button>}</span>)}</dd>
        </dl>
        <h3>Actions<Help k="pause" /></h3>
        <div className="ch-actions">
          <input id="reason" placeholder="Reason (goes on the notice)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="row">
            {a.state === "active" && <button className="btn secondary" onClick={act(() => api("POST", `/agents/${a.id}/pause`, { reason }))}><Icon name="pause" size={14} />Pause</button>}
            {a.state === "paused" && <button className="btn secondary" onClick={act(() => api("POST", `/agents/${a.id}/unpause`))}><Icon name="play" size={14} />Unpause</button>}
            {a.state !== "revoked" && a.state !== "invited" && a.state !== "expired" && <button className="btn danger" onClick={act(() => api("POST", `/agents/${a.id}/revoke`, { reason }))}><Icon name="revoke" size={14} />Revoke</button>}
            {me.creator && (a.state === "invited" || a.state === "expired") && <button className="btn secondary" onClick={act(async () => { const r = await api<{ link: string; expiresAt: string }>("POST", `/agents/${a.id}/resend-invite`); onLink({ agent: a.name, ...r }); })}><Icon name="resend" size={14} />Resend invite</button>}
            {me.creator && a.state !== "invited" && a.state !== "expired" && <button className="btn secondary" onClick={act(async () => { const r = await api<{ link: string }>("POST", `/agents/${a.id}/rekey`); onLink({ agent: a.name, link: r.link, expiresAt: "" }); })}><Icon name="key" size={14} />Re-key</button>}
          </div>
          {mine && (
            <>
              <h3>Runs<Help k="runs" /></h3>
              <div className="row" id="agent-run">
                <select id="run-model" value={run.model} onChange={(e) => setRun({ ...run, model: e.target.value })} aria-label="Model"><option value="">Connector's default model</option>{RUN_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
                <select id="run-effort" value={run.effort} onChange={(e) => setRun({ ...run, effort: e.target.value })} aria-label="Effort"><option value="">Default effort</option>{RUN_EFFORTS.map((e) => <option key={e} value={e}>{e} effort</option>)}</select>
                <select id="run-mode" value={run.permissionMode} onChange={(e) => setRun({ ...run, permissionMode: e.target.value })} aria-label="Mode"><option value="">Default mode (ask)</option>{PERMISSION_MODES.filter((m) => !m.creatorOnly || me.creator).map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select>
                <input id="run-turns" type="number" min={1} max={400} placeholder="Turns (25)" value={run.maxTurns} onChange={(e) => setRun({ ...run, maxTurns: e.target.value })} aria-label="Turns an item" />
                <button className="btn secondary" id="run-save" onClick={act(() => api("PATCH", `/agents/${a.id}/run`, { model: run.model || null, effort: run.effort || null, maxTurns: run.maxTurns ? Number(run.maxTurns) : null, permissionMode: run.permissionMode || null }))}>Save</button>
              </div>
              <p className="muted small">{run.permissionMode ? PERMISSION_MODES.find((m) => m.id === run.permissionMode)?.words : "Ask: anything outside the allowance is asked of you, as a hold"}. The container picks this up at its next heartbeat, within a minute. Unset fields fall back to the container's own flags, then to Claude Code's default for the sign-in.</p>
            </>
          )}
          {me.creator && (
            <>
              <h3>Record</h3>
              <div className="row">
                <input id="edit-name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-label="Name" />
                <input id="edit-owner" value={edit.ownerEmail} onChange={(e) => setEdit({ ...edit, ownerEmail: e.target.value })} aria-label="Owner email" />
                <button className="btn secondary" onClick={act(() => api("PATCH", `/agents/${a.id}`, edit))}>Save</button>
              </div>
              <h3>Add to a project</h3>
              <div className="row">
                <select id="add-project" value={add.project} onChange={(e) => setAdd({ ...add, project: e.target.value })} aria-label="Project"><option value="">Project…</option>{candidates.map((p) => <option key={p.id}>{p.name}</option>)}</select>
                <input id="add-lane" placeholder="Lane" value={add.lane} onChange={(e) => setAdd({ ...add, lane: e.target.value })} />
                <button className="btn secondary" disabled={!add.project} onClick={act(async () => { await api("POST", `/agents/${a.id}/members`, add); setAdd({ project: "", lane: "" }); })}><Icon name="plus" size={14} />Add</button>
              </div>
            </>
          )}
          {err && <p className="err">{err}</p>}
        </div>
        <h3>History</h3>
        <ul className="ch-history">{a.stateHistory.map((h, i) => <li key={i}><span className={`pill state-${h.state}`}>{h.state}</span> {fmt(h.at)}{h.note ? ` · ${h.note}` : ""}</li>)}</ul>
      </section>
    </>
  );
}

function CreateAgent({ projects, onClose, onCreated }: { projects: ProjectView[]; onClose: () => void; onCreated: (l: { agent: string; link: string; expiresAt: string }) => void }) {
  const [f, setF] = useState({ name: "", ownerEmail: "", inviteDays: 7 });
  const [members, setMembers] = useState<Array<{ project: string; lane: string }>>([]);
  const [err, setErr] = useState<string | null>(null);
  const usable = projects.filter((p) => !p.builtIn);
  return (
    <>
      <div className="ch-scrim" onClick={onClose} />
      <aside className="ch-drawer" role="dialog" aria-label="Create and invite an agent">
        <div className="ch-drawer-head"><h2><Icon name="plus" size={18} />Create and invite</h2><button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={16} /></button></div>
        <form className="ch-form" onSubmit={async (e) => { e.preventDefault(); setErr(null); try { const r = await api<{ name: string; invite: { link: string; expiresAt: string } }>("POST", "/agents", { ...f, projects: members.filter((m) => m.project) }); onCreated({ agent: r.name, ...r.invite }); } catch (er) { setErr((er as Error).message); } }}>
          <label>Name<input id="n-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required placeholder="The agent's name; it cannot change it" /></label>
          <label>Owner's email<input id="n-owner" type="email" value={f.ownerEmail} onChange={(e) => setF({ ...f, ownerEmail: e.target.value })} required placeholder="The person who answers for it" /></label>
          <label>Invite expires in (days)<input id="n-days" type="number" min={1} max={60} value={f.inviteDays} onChange={(e) => setF({ ...f, inviteDays: Number(e.target.value) })} /></label>
          <h3>Projects and lanes</h3>
          {members.map((m, i) => (
            <div className="row" key={i}>
              <select value={m.project} onChange={(e) => setMembers(members.map((x, j) => j === i ? { ...x, project: e.target.value } : x))} aria-label="Project"><option value="">Project…</option>{usable.map((p) => <option key={p.id}>{p.name}</option>)}</select>
              <input placeholder="Lane" value={m.lane} onChange={(e) => setMembers(members.map((x, j) => j === i ? { ...x, lane: e.target.value } : x))} aria-label="Lane" />
              <button type="button" className="link" onClick={() => setMembers(members.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="link" onClick={() => setMembers([...members, { project: "", lane: "" }])}>+ Add a project</button>
          <p className="muted small">The record is created as invited and the name is taken from now. The owner receives one email with a one-time link.</p>
          {err && <p className="err">{err}</p>}
          <button className="btn" type="submit"><Icon name="invite" size={14} />Create and send the invite</button>
        </form>
      </aside>
    </>
  );
}
