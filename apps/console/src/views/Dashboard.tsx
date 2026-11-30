// The dashboard: what is up, what moved, what waits. Status tiles, the topology (its own module: two projections,
// expand and collapse, cards, flows, find, zoom), "Where things run" (every box and laptop with the agents on it),
// throughput over the last hours, and the busiest senders. Every node drills into the record.
import { useEffect, useState } from "react";
import { useResource, fmt, ago, type Me, type HostInfo } from "../api";
import { Icon, Avatar, Mark } from "../icons";
import { hostDetail, isCloud, boxOf } from "../host";
import { Help } from "../help";
import { fmtTokens, fmtUsd } from "./Usage";
import { Topology } from "./Topology";
import type { Stats, AgentStat, Series } from "../stats";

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

      <div className="ch-panel ch-topology-panel">
        <header><h2><Icon name="project" size={16} /> Topology<Help k="topology" /></h2><span className="muted small">Chorus conducts {live} {live === 1 ? "project" : "projects"}{off ? ` (${off} disabled)` : ""} with {d.totals.agents} agents and {d.totals.people} people. Expand a project for its agents and an agent for its card and its flows. A project's name opens its definition, its counts open its messages; an agent's name opens its console.</span></header>
        <Topology d={d} hideDisabled={hideDisabled} setHideDisabled={setHideDisabled} />
      </div>

      <div className="ch-panel">
        <header><h2><Icon name="cloud" size={16} /> Where things run<Help k="where" /></h2><span className="muted small">Chorus's own box, then every box and laptop with the agents on it. A box with more than one agent is shared.</span></header>
        <Where d={d} />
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

/** Every box and laptop with the agents on it, shared or dedicated, with the zone and the image; Chorus's own box first. */
function Where({ d }: { d: Stats }) {
  interface Card { key: string; cloud: boolean; name: string; sub: string; agents: Array<{ a: AgentStat; h: HostInfo }> }
  const cards = new Map<string, Card>(); const undeclared: AgentStat[] = [];
  for (const a of d.agents) {
    if (a.state === "revoked" || a.state === "expired") continue;
    const h = a.host;
    if (!h) { if (a.state !== "invited") undeclared.push(a); continue; }
    const cloud = isCloud(h), name = boxOf(h), key = `${h.provider ?? "local"}/${name}`;
    const card = cards.get(key) ?? { key, cloud, name, sub: cloud ? [h.provider ? h.provider.toUpperCase() : null, h.zone].filter(Boolean).join(" · ") : h.kind === "laptop" ? (h.inferred ? "a laptop · inferred" : "a laptop") : h.kind, agents: [] };
    card.agents.push({ a, h }); cards.set(key, card);
  }
  const svc = d.service, svcCloud = isCloud(svc.host);
  return (
    <div className="ch-where">
      <div className="card service">
        <header><Mark size={20} /><strong>Chorus</strong><span className="pill">{svc.env}</span></header>
        <ul>
          <li><Icon name={svcCloud ? "cloud" : "laptop"} size={14} /><span title={`${svc.host.kind} ${svc.host.name}`}>{svcCloud ? `${svc.host.provider.toUpperCase()} · ${svc.host.name}${svc.host.zone ? ` · ${svc.host.zone}` : ""}` : `this machine · ${svc.host.name}`}</span></li>
          {svc.image && <li><Icon name="box" size={14} /><span className="mono">image {svc.image}</span></li>}
        </ul>
      </div>
      {[...cards.values()].sort((x, y) => Number(y.cloud) - Number(x.cloud) || x.name.localeCompare(y.name)).map((c) => (
        <div className={`card ${c.cloud ? "cloud" : "laptop"}`} key={c.key}>
          <header><Icon name={c.cloud ? "cloud" : "laptop"} size={16} /><strong>{c.name}</strong><span className="muted small">{c.sub}</span><span className="pill">{c.cloud ? c.agents.length > 1 ? `shared by ${c.agents.length}` : "dedicated" : `${c.agents.length} ${c.agents.length === 1 ? "agent" : "agents"}`}</span></header>
          <ul className="ch-members">{c.agents.map(({ a, h }) => <li key={a.id}><span className={`light ${a.light}`} title={LIGHT_WORD[a.light]} /><Avatar name={a.name} kind="agent" size={20} /><a href={`#talk=${encodeURIComponent(a.name)}`} title={`Talk to ${a.name}`}>{a.name}</a><span className="muted small" title={hostDetail(h)}>{h.kind === "container" ? `${h.container ?? "container"}${h.image ? ` · ${h.image}` : ""}` : a.runtime ?? ""}</span></li>)}</ul>
        </div>
      ))}
      {undeclared.length > 0 && <p className="muted small undeclared">Not declared yet: {undeclared.map((a) => a.name).join(", ")}. An agent says where it runs when it heartbeats with the connector.</p>}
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
