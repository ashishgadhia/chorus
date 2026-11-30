// The dashboard: what is up, what moved, what waits. Status tiles, the topology of projects and the agents under
// them with a light per agent (green: alive, yellow: quiet, red: paused or revoked, grey: not yet registered),
// throughput over the last hours, and the busiest senders. Every node drills into Messages.
import { useEffect, useState } from "react";
import { useResource, fmt, ago, type Me } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";
import { fmtTokens, fmtUsd } from "./Usage";

interface AgentStat { id: string; name: string; state: string; light: "green" | "yellow" | "red" | "grey"; lastSeen: string | null; owner: string; open: number; model: string | null; client: number | null; projects: Array<{ id: string; name: string; lane: string; onboarding?: "done" | "open" | null }> }
interface ProjectStat { id: string; name: string; builtIn: boolean; disabled: boolean; owner: string; preset: string; agents: string[]; people: string[]; counts: { messages: number; open: number; held: number; refused: number } }
interface Series { t: string; total: number; system: number; byKind: Record<string, number>; held: number; refused: number }
interface Stats { now: string; hours: number; bucketMs: number; agents: AgentStat[]; projects: ProjectStat[]; series: Series[]; busiest: Array<{ name: string; kind: string; count: number }>; totals: { agents: number; green: number; yellow: number; red: number; grey: number; people: number; messages: number; conversation: number; held: number; deadLetters: number; refused: number; benchPaused: boolean; usage: { tokens: number; usd: number; agents: number; missing: number; reports: number }; connector: { version: number; floor: number } } }

const KIND_COLOR: Record<string, string> = { directive: "var(--spot)", request: "var(--violet)", question: "var(--violet)", answer: "var(--signal)", notice: "var(--faint)" };
const LIGHT_WORD: Record<string, string> = { green: "alive", yellow: "quiet", red: "stopped", grey: "not registered" };

export function Dashboard({ me }: { me: Me }) {
  const [hours, setHours] = useState(24);
  const [hideDisabled, setHideDisabled] = useState<boolean>(() => { try { return localStorage.getItem("chorus-hide-disabled") !== "0"; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem("chorus-hide-disabled", hideDisabled ? "1" : "0"); } catch { /* fine without */ } }, [hideDisabled]);
  const s = useResource<Stats>(`/stats?hours=${hours}`, 20000);
  if (!s.data) return <section className="ch-view"><div className="ch-head"><div className="title"><p className="kicker"><Icon name="pulse" size={14} />At a glance</p><h1>Dashboard<Help k="dashboard" /></h1></div></div><p className="muted">{s.error ?? "Reading the bench…"}</p></section>;
  const d = s.data;
  const live = d.projects.filter((p) => !p.builtIn && !p.disabled).length, off = d.projects.filter((p) => !p.builtIn && p.disabled).length;
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="pulse" size={14} />At a glance</p><h1>Dashboard<Help k="dashboard" /></h1><p className="muted small">{me.name}, the bench as of {fmt(d.now)}.{d.totals.benchPaused ? " The bench is paused." : ""}</p></div>
        <div className="ch-tabs-row"><div className="ch-tabs" role="tablist">{[6, 24, 72, 168].map((h) => <button key={h} role="tab" aria-selected={hours === h} className={hours === h ? "on" : ""} onClick={() => setHours(h)}>{h < 48 ? `${h} h` : `${h / 24} d`}</button>)}</div><Help k="window" /></div>
      </div>

      <div className="ch-tiles">
        <a className="ch-tile" href="#agents"><span className="label"><Icon name="agent" size={14} /> Agents<Help k="tile-agents" /></span><span className="value">{d.totals.agents}</span><span className="sub lights"><span className="light green" />{d.totals.green} alive <span className="light yellow" />{d.totals.yellow} quiet <span className="light red" />{d.totals.red} stopped {d.totals.grey > 0 && <><span className="light grey" />{d.totals.grey} invited</>}</span></a>
        <a className="ch-tile" href="#messages"><span className="label"><Icon name="inbox" size={14} /> Messages, last {hours < 48 ? `${hours} h` : `${hours / 24} d`}<Help k="tile-messages" /></span><span className="value">{d.totals.messages}</span><span className="sub">{d.totals.conversation} between members · {d.totals.messages - d.totals.conversation} from Chorus and Conductor</span><Spark series={d.series} /></a>
        <a className={`ch-tile ${d.totals.held ? "attention" : ""}`} href="#governance"><span className="label"><Icon name="shield" size={14} /> Awaiting approval<Help k="tile-held" /></span><span className="value">{d.totals.held}</span><span className="sub">{d.totals.refused} refused by policy in the window</span></a>
        <a className={`ch-tile ${d.totals.usage.missing ? "attention" : ""}`} href="#usage"><span className="label"><Icon name="usage" size={14} /> Usage, last 7 d<Help k="usage" /></span><span className="value">{fmtTokens(d.totals.usage.tokens)}</span><span className="sub">{fmtUsd(d.totals.usage.usd)} at list price · {d.totals.usage.agents} reporting{d.totals.usage.missing ? ` · ${d.totals.usage.missing} days missing` : ""}</span></a>
        <a className={`ch-tile ${d.totals.deadLetters ? "danger" : ""}`} href="#dead-letters"><span className="label"><Icon name="dead" size={14} /> Dead letters<Help k="dead-letters" /></span><span className="value">{d.totals.deadLetters}</span><span className="sub">escalated, not yet acknowledged</span></a>
      </div>

      <div className="ch-panel">
        <header><h2><Icon name="project" size={16} /> Topology<Help k="topology" /></h2><span className="muted small">Chorus conducts {live} {live === 1 ? "project" : "projects"}{off ? ` (${off} disabled)` : ""} with {d.totals.agents} agents and {d.totals.people} people. A project's name opens its definition, its counts open its messages; an agent opens its console, where you talk to it.</span>{off > 0 && <label className="check tools"><input type="checkbox" checked={hideDisabled} onChange={(e) => setHideDisabled(e.target.checked)} /> Hide disabled projects<Help k="hide-disabled" /></label>}</header>
        <Topology d={d} hideDisabled={hideDisabled} />
      </div>

      <div className="ch-two">
        <div className="ch-panel">
          <header><h2><Icon name="pulse" size={16} /> Throughput<Help k="throughput" /></h2><span className="muted small">messages per {d.bucketMs >= 86400000 ? "day" : "hour"}, by kind</span></header>
          <Throughput series={d.series} bucketMs={d.bucketMs} />
          <div className="legend">{Object.entries(KIND_COLOR).map(([k, c]) => <span key={k}><i style={{ background: c }} />{k}</span>)}<span><i style={{ background: "var(--danger)" }} />refused</span></div>
        </div>
        <div className="ch-panel">
          <header><h2><Icon name="people" size={16} /> Busiest<Help k="busiest" /></h2><span className="muted small">senders in the window, Chorus and Conductor aside</span></header>
          <ul className="ch-members">{d.busiest.map((b) => <li key={b.kind + b.name}><Avatar name={b.name} kind={b.kind as "agent" | "person"} size={22} /><a href={`#messages=member:${encodeURIComponent(b.name)}`}>{b.name}</a><span className="muted">{b.count}</span><span className="bar"><i style={{ width: `${Math.round((b.count / Math.max(1, d.busiest[0]?.count ?? 1)) * 100)}%` }} /></span></li>)}{!d.busiest.length && <li className="faint">nothing yet in this window</li>}</ul>
          <h3>Agents</h3>
          <ul className="ch-members">{d.agents.map((a) => <li key={a.id}><span className={`light ${a.light}`} title={LIGHT_WORD[a.light]} /><Avatar name={a.name} kind="agent" size={22} /><a href={`#talk=${encodeURIComponent(a.name)}`} title={`Talk to ${a.name}`}>{a.name}</a><span className="muted small">{a.state} · {a.lastSeen ? `seen ${ago(a.lastSeen)}` : "never seen"}{a.open ? ` · ${a.open} open` : ""}</span><a className="link small" href={`#messages=member:${encodeURIComponent(a.name)}`} title="Its messages">record</a></li>)}</ul>
        </div>
      </div>
    </section>
  );
}

function Spark({ series }: { series: Series[] }) {
  const max = Math.max(1, ...series.map((b) => b.total));
  const w = 240, h = 34;
  const x = (i: number) => (i / Math.max(1, series.length - 1)) * w;
  const y = (v: number) => h - 3 - (v / max) * (h - 8);
  const line = series.map((b, i) => `${x(i).toFixed(1)},${y(b.total).toFixed(1)}`).join(" ");
  const area = `M0,${h} L${line.replace(/ /g, " L")} L${w},${h} Z`;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={area} fill="var(--spot-soft)" />
      <polyline points={line} fill="none" stroke="var(--spot)" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Projects as a column, agents fanned to the right of each; the root on the left. Positions computed, drawn as SVG. */
function Topology({ d, hideDisabled }: { d: Stats; hideDisabled: boolean }) {
  const projects = d.projects.filter((p) => !p.builtIn && !(hideDisabled && p.disabled));
  const hidden = d.projects.filter((p) => !p.builtIn && p.disabled).length;
  const agentsOf = (p: ProjectStat) => p.agents.map((id) => d.agents.find((a) => a.id === id)).filter(Boolean) as AgentStat[];
  const rowH = 44, projGap = 18, left = 40, px = 300, ax = 620, w = 960;
  const rows: Array<{ p: ProjectStat; y: number; agents: Array<{ a: AgentStat; y: number }> }> = [];
  let y = 30;
  for (const p of projects) {
    const as = agentsOf(p);
    const height = Math.max(1, as.length) * rowH;
    const py = y + height / 2;
    rows.push({ p, y: py, agents: as.map((a, i) => ({ a, y: y + i * rowH + rowH / 2 })) });
    y += height + projGap;
  }
  const h = Math.max(140, y + 10);
  const rootY = h / 2;
  if (!projects.length) return hidden
    ? <div className="ch-empty"><span className="glyph"><Icon name="pause" size={22} /></span><strong>Every project is disabled.</strong><span>Untick "Hide disabled projects" to see {hidden === 1 ? "it" : "them"}, dimmed.</span></div>
    : <div className="ch-empty"><span className="glyph"><Icon name="project" size={22} /></span><strong>No projects yet.</strong><span>Create one and add agents to see the topology.</span></div>;
  return (
    <div className="ch-topology">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Topology: Chorus conducts each project, and each project's agents hang under it with a status light. A project's name opens its definition, its counts open its messages, an agent opens its console.">
        {rows.map((r) => <path key={r.p.id} className={r.p.disabled ? "off" : ""} d={`M ${left + 110} ${rootY} C ${left + 200} ${rootY}, ${px - 90} ${r.y}, ${px} ${r.y}`} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" />)}
        {rows.flatMap((r) => r.agents.map((e) => <path key={r.p.id + e.a.id} className={r.p.disabled ? "off" : ""} d={`M ${px + 280} ${r.y} C ${px + 340} ${r.y}, ${ax - 60} ${e.y}, ${ax} ${e.y}`} fill="none" stroke="var(--line)" strokeWidth="1.5" />))}
        <g className="node root"><rect x={left} y={rootY - 22} width="110" height="44" rx="12" /><text x={left + 55} y={rootY + 5} textAnchor="middle" className="title">Chorus</text></g>
        {rows.map((r) => {
          // two links on one node: the name opens the project's definition, the counts open its messages; the preset
          // (or "disabled") is a small pill on the name line, and the owner has the second line to itself
          const enc = encodeURIComponent(r.p.name), nodeW = 280, split = px + 190;
          const tag = r.p.disabled ? "disabled" : r.p.preset, tagW = tag.length * 6 + 14, tagX = split - 8 - tagW;
          const owner = `owner ${r.p.owner}`, ownerLine = owner.length > 27 ? owner.slice(0, 26) + "…" : owner;
          return (
          <g key={r.p.id} className={`node project ${r.p.disabled ? "off" : ""}`}>
            <clipPath id={`clip-${r.p.id}`}><rect x={px} y={r.y - 22} width={nodeW} height="44" rx="12" /></clipPath>
            <rect x={px} y={r.y - 22} width={nodeW} height="44" rx="12" />
            <g clipPath={`url(#clip-${r.p.id})`}>
              <a href={`#project=${enc}`}><title>{`Open ${r.p.name}`}</title><g className="hit">
                <rect x={px} y={r.y - 22} width={split - px} height="44" />
                <text x={px + 14} y={r.y - 3} className="title">{r.p.name}</text>
                <g className={`tag ${r.p.disabled ? "off" : r.p.preset}`}><rect x={tagX} y={r.y - 16} width={tagW} height="16" rx="8" /><text x={tagX + tagW / 2} y={r.y - 4.5} textAnchor="middle">{tag}</text></g>
                <text x={px + 14} y={r.y + 14} className="sub"><title>{owner}</title>{ownerLine}</text>
              </g></a>
              <a href={`#messages=project:${enc}`}><title>{`Open the messages of ${r.p.name}`}</title><g className="hit">
                <rect x={split} y={r.y - 22} width={px + nodeW - split} height="44" />
                <text x={px + nodeW - 14} y={r.y - 3} textAnchor="end" className="count">{r.p.counts.messages} msgs</text>
                <text x={px + nodeW - 14} y={r.y + 14} textAnchor="end" className="sub">{r.p.counts.open ? `${r.p.counts.open} open` : "none open"}{r.p.counts.held ? ` · ${r.p.counts.held} held` : ""}</text>
              </g></a>
            </g>
            <line x1={split} x2={split} y1={r.y - 13} y2={r.y + 13} className="divider" />
            {r.p.counts.held > 0 && !r.p.disabled && <circle cx={px + nodeW - 6} cy={r.y - 16} r="5" fill="var(--spot)" />}
          </g>
        ); })}
        {rows.flatMap((r) => r.agents.map((e) => (
          <a key={r.p.id + e.a.id} href={`#talk=${encodeURIComponent(e.a.name)}`}><title>{`Talk to ${e.a.name}`}</title>
            <g className={`node agent ${r.p.disabled ? "off" : ""}`}>
              <rect x={ax} y={e.y - 17} width="300" height="34" rx="10" />
              <circle cx={ax + 16} cy={e.y} r="5" className={`light ${e.a.light}`} />
              <text x={ax + 30} y={e.y + 4} className="title">{e.a.name}</text>
              <text x={ax + 290} y={e.y + 4} textAnchor="end" className="sub">{e.a.projects.find((p) => p.id === r.p.id)?.onboarding === "open" ? "onboarding · " : ""}{e.a.projects.find((p) => p.id === r.p.id)?.lane || e.a.state}{e.a.lastSeen ? ` · ${ago(e.a.lastSeen)}` : ""}</text>
            </g>
          </a>
        )))}
        {rows.filter((r) => !r.agents.length).map((r) => <text key={r.p.id + "-none"} x={ax} y={r.y + 4} className="sub muted">no agents yet</text>)}
      </svg>
    </div>
  );
}

function Throughput({ series, bucketMs }: { series: Series[]; bucketMs: number }) {
  const w = 640, h = 180, padL = 30, padB = 26, padT = 10;
  const kinds = ["notice", "answer", "question", "request", "directive"];
  const max = Math.max(1, ...series.map((b) => b.total));
  const bw = (w - padL - 8) / Math.max(1, series.length);
  const ys = (v: number) => padT + (h - padT - padB) * (1 - v / max);
  const label = (t: string) => { const d = new Date(t); return bucketMs >= 86400000 ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : d.toLocaleTimeString("en-US", { hour: "numeric" }); };
  const every = Math.max(1, Math.ceil(series.length / 8));
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Messages per ${bucketMs >= 86400000 ? "day" : "hour"}, stacked by kind; the peak bucket holds ${max}.`}>
      {[0, 0.5, 1].map((f) => <g key={f}><line x1={padL} x2={w - 8} y1={ys(max * f)} y2={ys(max * f)} stroke="var(--line)" /><text x={padL - 6} y={ys(max * f) + 4} textAnchor="end" className="axis">{Math.round(max * f)}</text></g>)}
      {series.map((b, i) => {
        let acc = 0; const x = padL + i * bw + 1;
        return (
          <g key={b.t}>
            <title>{`${label(b.t)}: ${b.total} (${kinds.map((k) => `${k} ${b.byKind[k] ?? 0}`).join(", ")}${b.refused ? `, refused ${b.refused}` : ""})`}</title>
            {kinds.map((k) => { const v = b.byKind[k] ?? 0; if (!v) return null; const y0 = ys(acc + v), y1 = ys(acc); acc += v; return <rect key={k} x={x} y={y0} width={Math.max(1, bw - 2)} height={Math.max(0.5, y1 - y0)} fill={KIND_COLOR[k]} opacity={k === "notice" ? 0.55 : 0.9} />; })}
            {b.refused > 0 && <rect x={x} y={ys(b.total) - 3} width={Math.max(1, bw - 2)} height="2" fill="var(--danger)" />}
            {i % every === 0 && <text x={x + bw / 2} y={h - 8} textAnchor="middle" className="axis">{label(b.t)}</text>}
          </g>
        );
      })}
    </svg>
  );
}
