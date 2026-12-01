// Governance: the approvals queue (what waits for me), the policy per project (preset, rules by capability with
// lane exceptions, the classifier note; the creator edits), and the verdict log.
import { useEffect, useState } from "react";
import { api, useResource, fmt, type Me, type MessageView } from "../api";
import { Icon, Avatar } from "../icons";
import { Help, type HelpKey } from "../help";
import { PermissionAsk } from "./Permission";

type RuleMode = "clear" | "approve" | "forbid";
interface Rule { capability: string; mode: RuleMode; lanes?: string[]; approvers?: string[]; approverNames?: string[] }
interface Cap { id: string; name: string; description: string }
interface Policy { id: string; name: string; builtIn: boolean; disabled: boolean; owner: string; preset: string; catalog: Cap[]; rules: Rule[]; note: string; classifier: "model" | "declared"; updatedAt: string; updatedBy: string; held: number; refused: number }
interface GovernanceView { projects: Policy[]; defaults: { catalog: Cap[]; presets: Record<string, Rule[]> }; classifierModel: string; classifierOn: boolean; me: { id: string } }
type Approval = MessageView & { held: Array<{ id: string; name: string; kind: string }> };

const MODES: RuleMode[] = ["clear", "approve", "forbid"];
const PRESET_WORDS: Record<string, string> = { crawl: "Reads clear. Everything else needs a person. Production and secrets forbidden.", walk: "Working-branch changes and PR opens clear. Deploys, merges, data and production need a person.", run: "Most things clear. Production deploys and writes, secrets, infrastructure and spend need a person.", custom: "Edited by hand." };

export function Governance({ me }: { me: Me }) {
  const gov = useResource<GovernanceView>("/governance", 30000);
  const approvals = useResource<Approval[]>("/approvals", 15000);
  const [tab, setTab] = useState<"approvals" | "policies" | "verdicts">("approvals");
  useEffect(() => { if (approvals.data && !approvals.data.length && tab === "approvals" && gov.data) setTab((t) => t); }, [approvals.data, gov.data, tab]);
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="shield" size={14} />The policy supersedes any agent</p><h1>Governance<Help k="governance" /></h1>
          <p className="muted small">Every request and directive is read for the capabilities it asks for and measured against its project's policy before anyone acts. {gov.data ? (gov.data.classifierOn ? `Reader: ${gov.data.classifierModel}.` : "Reader: declared capabilities only.") : ""}{gov.data && <Help k="reader" />}</p>
        </div>
        <div className="ch-tabs-row"><div className="ch-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "approvals"} className={tab === "approvals" ? "on" : ""} onClick={() => setTab("approvals")}><Icon name="check" size={14} />Approvals{approvals.data && approvals.data.length > 0 && <span className="badge">{approvals.data.length}</span>}</button>
          <button role="tab" aria-selected={tab === "policies"} className={tab === "policies" ? "on" : ""} onClick={() => setTab("policies")}><Icon name="shield" size={14} />Policies</button>
          <button role="tab" aria-selected={tab === "verdicts"} className={tab === "verdicts" ? "on" : ""} onClick={() => setTab("verdicts")}><Icon name="thread" size={14} />Verdicts</button>
        </div><Help k={tab as HelpKey} /></div>
      </div>
      {gov.error && <p className="err">{gov.error}</p>}
      {tab === "approvals" && <Approvals me={me} approvals={approvals.data} reload={approvals.reload} />}
      {tab === "policies" && gov.data && <Policies me={me} view={gov.data} reload={gov.reload} />}
      {tab === "verdicts" && <Verdicts projects={gov.data?.projects.map((p) => p.name) ?? []} />}
    </section>
  );
}

function Approvals({ me, approvals, reload }: { me: Me; approvals: Approval[] | null; reload: () => Promise<void> }) {
  const [reason, setReason] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const act = (fn: () => Promise<unknown>) => async () => { setErr(null); try { await fn(); await reload(); } catch (e) { setErr((e as Error).message); } };
  if (approvals && !approvals.length) return <div className="ch-card"><div className="ch-empty"><span className="glyph" style={{ background: "var(--signal-soft)", color: "var(--signal)" }}><Icon name="check" size={22} /></span><strong>Nothing waits for you.</strong><span>{me.name}, every request to your agents is either clear or already decided.</span></div></div>;
  return (
    <div className="ch-cards">
      {approvals?.map((m) => (
        <article key={m.id} className="ch-card">
          <header><span className="cardicon spot"><Icon name="shield" size={18} /></span><h2><a href={`#m=${m.id}`}>{m.id}</a></h2><span className={`pill kind-${m.kind}`}>{m.kind}</span><span className={`pill pri-${m.priority}`}>{m.priority}</span>{m.governance?.review && <span className="pill st-quiet"><Icon name="quiet" size={11} />review</span>}</header>
          <p className="muted small"><span className="who"><Avatar name={m.from} kind={m.fromKind} size={18} />{m.from}</span> · {m.project} · {fmt(m.createdAt)}</p>
          {m.permission ? <PermissionAsk m={m} me={me} onDone={() => { void reload(); }} /> : <p className="body">{m.text}</p>}
          {!m.permission && <><div className="stat"><span><Icon name="lane" size={13} /> asks for <strong>{m.governance?.capabilities.join(", ") || "nothing listed"}</strong></span><span>policy: {m.governance?.reasons.join(", ")}</span></div>
          {m.governance?.rationale && <p className="muted small">Reading: {m.governance.rationale}{m.governance.confidence != null ? ` (confidence ${Math.round(m.governance.confidence * 100)}%)` : ""}</p>}
          <h3>Held for your agents</h3>
          {m.held.map((h) => (
            <div className="row" key={h.id}>
              <span className="who"><Avatar name={h.name} kind="agent" size={22} /><strong>{h.name}</strong></span>
              <button className="btn" onClick={act(() => api("POST", `/approvals/${m.id}/approve`, { recipient: h.id }))}><Icon name="check" size={14} />Approve for {h.name}</button>
              <input placeholder="Reason to deny" value={reason[m.id + h.id] ?? ""} onChange={(e) => setReason({ ...reason, [m.id + h.id]: e.target.value })} aria-label="Reason" />
              <button className="btn danger" disabled={!reason[m.id + h.id]} onClick={act(() => api("POST", `/approvals/${m.id}/deny`, { recipient: h.id, reason: reason[m.id + h.id] }))}><Icon name="revoke" size={14} />Deny</button>
            </div>
          ))}</>}
        </article>
      ))}
      {err && <p className="err">{err}</p>}
    </div>
  );
}

function Policies({ me, view, reload }: { me: Me; view: GovernanceView; reload: () => Promise<void> }) {
  return <div className="ch-cards wide">{view.projects.map((p) => <PolicyCard key={p.id} me={me} p={p} reload={reload} />)}</div>;
}

function PolicyCard({ me, p, reload }: { me: Me; p: Policy; reload: () => Promise<void> }) {
  const [rules, setRules] = useState<Rule[]>(p.rules);
  const [note, setNote] = useState(p.note);
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (!dirty) { setRules(p.rules); setNote(p.note); } }, [p, dirty]);
  const general = (cap: string) => rules.find((r) => r.capability === cap && !r.lanes?.length);
  const laneRules = (cap: string) => rules.filter((r) => r.capability === cap && r.lanes?.length);
  const setMode = (cap: string, mode: RuleMode) => { setDirty(true); setRules(general(cap) ? rules.map((r) => (r.capability === cap && !r.lanes?.length ? { ...r, mode } : r)) : [...rules, { capability: cap, mode }]); };
  const addLaneRule = (cap: string) => { setDirty(true); setRules([...rules, { capability: cap, mode: "clear", lanes: ["lane"] }]); };
  const setLaneRule = (idx: number, patch: Partial<Rule>) => { setDirty(true); setRules(rules.map((r, i) => (i === idx ? { ...r, ...patch } : r))); };
  const dropRule = (idx: number) => { setDirty(true); setRules(rules.filter((_, i) => i !== idx)); };
  const save = async (patch: Record<string, unknown>) => { setErr(null); setSaved(false); try { await api("PATCH", `/projects/${p.name}/governance`, patch); setDirty(false); setSaved(true); await reload(); } catch (e) { setErr((e as Error).message); } };
  const counts = { clear: 0, approve: 0, forbid: 0 } as Record<RuleMode, number>;
  for (const c of p.catalog) counts[general(c.id)?.mode ?? "approve"]++;
  return (
    <article className={`ch-card policy ${p.preset}`}>
      <header>
        <span className={`cardicon ${p.preset === "crawl" ? "danger" : p.preset === "walk" ? "spot" : p.preset === "run" ? "signal" : ""}`}><Icon name={p.builtIn ? "bench" : "shield"} size={18} /></span>
        <h2>{p.name}</h2>
        <span className={`pill preset-${p.preset}`}>{p.preset}</span><Help k="presets" />
        {p.disabled && <span className="pill off"><Icon name="pause" size={11} />disabled</span>}
        {p.held > 0 && <span className="pill st-open"><span className="dot" />{p.held} held</span>}
        {p.refused > 0 && <span className="pill st-escalated">{p.refused} refused</span>}
      </header>
      <p className="muted small">{PRESET_WORDS[p.preset] ?? ""} Owner {p.owner}. Last changed by {p.updatedBy}, {fmt(p.updatedAt)}.</p>
      <div className="stat"><span><strong>{counts.clear}</strong> clear</span><span><strong>{counts.approve}</strong> need a person</span><span><strong>{counts.forbid}</strong> forbidden</span></div>
      {me.creator && (
        <div className="row">
          {["crawl", "walk", "run"].map((pr) => <button key={pr} className={`btn ${p.preset === pr ? "" : "secondary"}`} onClick={() => save({ preset: pr })}><Icon name={pr === "crawl" ? "pause" : pr === "walk" ? "play" : "pulse"} size={14} />{pr}</button>)}
        </div>
      )}
      <details className="ch-details" open={p.preset === "custom" || dirty}>
      <summary><Icon name="lane" size={13} /> Rules by capability<span className="muted small"> · {p.catalog.length} capabilities</span></summary>
      <div className="ch-table-wrap"><table className="ch-table compact">
        <thead><tr><th>Capability<Help k="capability" /></th><th>Mode<Help k="mode" /></th><th>Lane exceptions<Help k="lane-exceptions" /></th></tr></thead>
        <tbody>
          {p.catalog.map((c) => (
            <tr key={c.id} style={{ cursor: "default" }}>
              <td><strong>{c.name}</strong><br /><span className="muted small">{c.description}</span><br /><span className="mono muted">{c.id}</span></td>
              <td>{me.creator ? <select value={general(c.id)?.mode ?? "approve"} onChange={(e) => setMode(c.id, e.target.value as RuleMode)} aria-label={`${c.id} mode`}>{MODES.map((m) => <option key={m}>{m}</option>)}</select> : <span className={`pill mode-${general(c.id)?.mode ?? "approve"}`}>{general(c.id)?.mode ?? "approve"}</span>}</td>
              <td>
                {laneRules(c.id).map((r) => { const idx = rules.indexOf(r); return (
                  <div className="row" key={idx}>
                    <input value={r.lanes?.join(", ") ?? ""} onChange={(e) => setLaneRule(idx, { lanes: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} aria-label="Lanes" disabled={!me.creator} />
                    <select value={r.mode} onChange={(e) => setLaneRule(idx, { mode: e.target.value as RuleMode })} aria-label="Lane mode" disabled={!me.creator}>{MODES.map((m) => <option key={m}>{m}</option>)}</select>
                    {me.creator && <button className="x" title="Remove" onClick={() => dropRule(idx)}>×</button>}
                  </div>
                ); })}
                {me.creator && <button className="link small" onClick={() => addLaneRule(c.id)}>+ lane exception</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table></div>
      </details>
      <label className="small muted"><span>Note for the reader (the project's own words)<Help k="reader-note" /></span><textarea value={note} onChange={(e) => { setNote(e.target.value); setDirty(true); }} rows={2} disabled={!me.creator} placeholder="Cutting an RC here means a production deploy." style={{ width: "100%", font: "inherit", padding: "0.5rem 0.7rem", border: "1px solid var(--line-strong)", borderRadius: "var(--radius-sm)", background: "var(--bg)", color: "var(--fg)" }} /></label>
      {me.creator && dirty && <div className="row"><button className="btn" onClick={() => save({ rules: rules.map((r) => ({ capability: r.capability, mode: r.mode, ...(r.lanes?.length ? { lanes: r.lanes } : {}) })), note })}><Icon name="check" size={14} />Save policy</button><button className="link" onClick={() => { setDirty(false); setRules(p.rules); setNote(p.note); }}>Discard</button></div>}
      {err && <p className="err">{err}</p>}
      {saved && !dirty && <p className="ok">Saved; a notice went to {p.name}.</p>}
    </article>
  );
}

function Verdicts({ projects }: { projects: string[] }) {
  const [f, setF] = useState({ project: "", verdict: "all" });
  const log = useResource<MessageView[]>(`/verdicts?${new URLSearchParams({ ...(f.project ? { project: f.project } : {}), verdict: f.verdict, limit: "200" }).toString()}`, 20000);
  return (
    <div className="ch-view">
      <div className="ch-filters">
        <select value={f.project} onChange={(e) => setF({ ...f, project: e.target.value })} aria-label="Project"><option value="">Every project</option>{projects.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={f.verdict} onChange={(e) => setF({ ...f, verdict: e.target.value })} aria-label="Verdict"><option value="all">Any verdict</option><option value="clear">Clear</option><option value="hold">Held</option><option value="refuse">Refused</option></select>
      </div>
      <div className="ch-table-wrap"><table className="ch-table">
        <thead><tr><th>When</th><th>Project</th><th>From</th><th>To</th><th>Asks for<Help k="capability" /></th><th>Verdict<Help k="mode" /></th><th>Reading<Help k="reader" /></th></tr></thead>
        <tbody>
          {log.data?.map((m) => (
            <tr key={m.id} onClick={() => { location.hash = `m=${m.id}`; }} tabIndex={0}>
              <td className="k"><strong>{fmt(m.createdAt)}</strong><br />{m.id}</td>
              <td>{m.project}</td>
              <td><span className="who"><Avatar name={m.from} kind={m.fromKind} size={22} />{m.from}</span></td>
              <td>{m.to.join(", ")}</td>
              <td>{m.governance?.capabilities.map((c) => <span key={c} className="pill">{c}</span>)}{!m.governance?.capabilities.length && <span className="faint">none</span>}</td>
              <td><span className={`pill verdict-${m.governance?.verdict}`}>{m.governance?.verdict}</span>{m.governance?.review && <span className="pill st-quiet">review</span>}</td>
              <td className="text muted small">{m.governance?.rationale ?? ""}{m.governance?.classifier === "declared" ? " (declared only)" : ""}</td>
            </tr>
          ))}
          {log.data && !log.data.length && <tr><td colSpan={7}><div className="ch-empty"><span className="glyph"><Icon name="shield" size={22} /></span><strong>No verdicts yet.</strong><span>Every request and directive will show here with its reading.</span></div></td></tr>}
        </tbody>
      </table></div>
    </div>
  );
}
