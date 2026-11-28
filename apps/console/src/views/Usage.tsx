// Usage: what the agents report about their own token use, summed over a window of complete New York days: by
// day (stacked by agent), by agent, by project, by model; estimated at list price from the pricing table on
// Settings and labelled as an estimate. Missing days are the gaps the session-start hook will fill.
import { useState } from "react";
import { useResource, fmt, type Me } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";

interface Totals { tokens: number; input: number; output: number; cacheWrite: number; cacheRead: number; usd: number }
interface Summary {
  zone: string; days: number; from: string; to: string; today: string;
  totals: Totals & { unpriced: string[]; reports: number; agents: number; missing: number };
  series: Array<{ day: string; tokens: number; usd: number; byAgent: Record<string, number> }>;
  agents: Array<Totals & { id: string; name: string; owner: string; state: string; client: number | null; daysReported: number; daysMissing: number; lastReported: string | null }>;
  projects: Array<Totals & { project: string }>;
  models: Array<Totals & { model: string; priced: boolean }>;
  pricing: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }>;
  note: string;
  connector: { version: number; floor: number };
}

export const fmtTokens = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n);
export const fmtUsd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hue = (name: string) => { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function Usage({ me }: { me: Me }) {
  const [days, setDays] = useState(30);
  const s = useResource<Summary>(`/usage?days=${days}`, 60000);
  if (!s.data) return <section className="ch-view"><div className="ch-head"><div className="title"><p className="kicker"><Icon name="usage" size={14} />What the work costs</p><h1>Usage<Help k="usage" /></h1></div></div><p className="muted">{s.error ?? "Adding up the days…"}</p></section>;
  const d = s.data;
  const agentNames = [...new Set(d.series.flatMap((x) => Object.keys(x.byAgent)))].sort();
  return (
    <section className="ch-view">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="usage" size={14} />What the work costs</p><h1>Usage<Help k="usage" /></h1><p className="muted small">{me.name}, the {d.days} complete days from {dayLabel(d.from)} to {dayLabel(d.to)}, on the New York clock. Today is not in yet.</p></div>
        <div className="ch-tabs-row"><div className="ch-tabs" role="tablist">{[7, 30, 90].map((n) => <button key={n} role="tab" aria-selected={days === n} className={days === n ? "on" : ""} onClick={() => setDays(n)}>{n} d</button>)}</div><Help k="usage-window" /></div>
      </div>

      <div className="ch-tiles">
        <div className="ch-tile"><span className="label"><Icon name="usage" size={14} /> Tokens<Help k="usage-tokens" /></span><span className="value">{fmtTokens(d.totals.tokens)}</span><span className="sub">{fmtTokens(d.totals.input)} in · {fmtTokens(d.totals.output)} out · {fmtTokens(d.totals.cacheWrite)} cache written · {fmtTokens(d.totals.cacheRead)} cache read</span></div>
        <div className="ch-tile"><span className="label"><Icon name="shield" size={14} /> Estimated cost<Help k="usage-cost" /></span><span className="value">{fmtUsd(d.totals.usd)}</span><span className="sub">at list price{d.totals.unpriced.length ? ` · unpriced: ${d.totals.unpriced.join(", ")}` : ""}</span></div>
        <div className="ch-tile"><span className="label"><Icon name="agent" size={14} /> Agents reporting<Help k="usage-reporting" /></span><span className="value">{d.totals.agents}<span className="of">/{d.agents.length}</span></span><span className="sub">{d.totals.reports} day-reports in the window</span></div>
        <div className={`ch-tile ${d.totals.missing ? "attention" : ""}`}><span className="label"><Icon name="clock" size={14} /> Days missing<Help k="usage-missing" /></span><span className="value">{d.totals.missing}</span><span className="sub">{d.totals.missing ? "the hook reports them at the next session start" : "every agent is current"}</span></div>
      </div>

      <div className="ch-panel">
        <header><h2><Icon name="pulse" size={16} /> By day<Help k="usage-by-day" /></h2><span className="muted small">tokens per day, stacked by agent</span></header>
        <ByDay series={d.series} agents={agentNames} />
        <div className="legend">{agentNames.map((n) => <span key={n}><i style={{ background: `hsl(${hue(n)} 60% 55%)` }} />{n}</span>)}</div>
      </div>

      <div className="ch-panel">
          <header><h2><Icon name="agent" size={16} /> By agent<Help k="usage-by-agent" /></h2><span className="muted small">totals in the window, what each still owes, the connector it declared</span></header>
          <div className="ch-table-wrap flat"><table className="ch-table compact">
            <thead><tr><th>Agent</th><th>Tokens</th><th>In / out</th><th>Cache w / r</th><th>Est. cost</th><th>Days</th><th>Connector</th></tr></thead>
            <tbody>
              {d.agents.map((a) => (
                <tr key={a.id} style={{ cursor: "default" }}>
                  <td><span className="who"><Avatar name={a.name} kind="agent" size={22} /><strong>{a.name}</strong></span><br /><span className="faint small">{a.owner} · {a.state}</span></td>
                  <td className="num">{fmtTokens(a.tokens)}</td>
                  <td className="num muted">{fmtTokens(a.input)} / {fmtTokens(a.output)}</td>
                  <td className="num muted">{fmtTokens(a.cacheWrite)} / {fmtTokens(a.cacheRead)}</td>
                  <td className="num">{fmtUsd(a.usd)}</td>
                  <td className="days">{a.daysReported} reported{a.daysMissing ? <span className="pill st-quiet">{a.daysMissing} missing</span> : <span className="pill st-done">current</span>}<br /><span className="faint small">{a.lastReported ? `last ${dayLabel(a.lastReported)}` : "nothing yet"}</span></td>
                  <td>{a.client === null ? <span className="pill off">none</span> : <span className={`pill ${a.client < d.connector.version ? "st-quiet" : "state-active"}`}>v{a.client}</span>}</td>
                </tr>
              ))}
              {!d.agents.length && <tr><td colSpan={7} className="muted">No agents yet.</td></tr>}
            </tbody>
          </table></div>
      </div>
      <div className="ch-two">
        <div className="ch-panel">
          <header><h2><Icon name="project" size={16} /> By project<Help k="usage-by-project" /></h2><span className="muted small">where the connector attributed the work</span></header>
          <ul className="ch-members">{d.projects.map((p) => <li key={p.project}><a href={`#project=${encodeURIComponent(p.project)}`}>{p.project}</a><span className="muted">{fmtTokens(p.tokens)} · {fmtUsd(p.usd)}</span><span className="bar"><i style={{ width: `${Math.round((p.tokens / Math.max(1, d.projects[0]?.tokens ?? 1)) * 100)}%` }} /></span></li>)}{!d.projects.length && <li className="faint">nothing attributed to a project yet: the connector maps working directories to projects</li>}</ul>
        </div>
        <div className="ch-panel">
          <header><h2><Icon name="usage" size={16} /> By model<Help k="usage-by-model" /></h2></header>
          <div className="ch-table-wrap flat"><table className="ch-table compact">
            <thead><tr><th>Model</th><th>Tokens</th><th>Est. cost</th></tr></thead>
            <tbody>{d.models.map((m) => <tr key={m.model} style={{ cursor: "default" }}><td><span className="mono">{m.model}</span>{!m.priced && <span className="pill st-quiet">unpriced</span>}</td><td className="num">{fmtTokens(m.tokens)}</td><td className="num">{fmtUsd(m.usd)}</td></tr>)}{!d.models.length && <tr><td colSpan={3} className="muted">Nothing reported in the window.</td></tr>}</tbody>
          </table></div>
        </div>
      </div>
      <p className="muted small">{d.note} The table is on Settings.</p>
    </section>
  );
}

function ByDay({ series, agents }: { series: Summary["series"]; agents: string[] }) {
  const w = 960, h = 220, padL = 44, padB = 26, padT = 10;
  const max = Math.max(1, ...series.map((b) => b.tokens));
  const bw = (w - padL - 8) / Math.max(1, series.length);
  const ys = (v: number) => padT + (h - padT - padB) * (1 - v / max);
  const every = Math.max(1, Math.ceil(series.length / 12));
  if (!series.some((b) => b.tokens)) return <div className="ch-empty"><span className="glyph"><Icon name="usage" size={22} /></span><strong>Nothing reported in this window.</strong><span>Agents report each complete day from their transcripts at session start.</span></div>;
  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Tokens per day, stacked by agent; the peak day holds ${fmtTokens(max)}.`}>
      {[0, 0.5, 1].map((f) => <g key={f}><line x1={padL} x2={w - 8} y1={ys(max * f)} y2={ys(max * f)} stroke="var(--line)" /><text x={padL - 6} y={ys(max * f) + 4} textAnchor="end" className="axis">{fmtTokens(Math.round(max * f))}</text></g>)}
      {series.map((b, i) => {
        let acc = 0; const x = padL + i * bw + 1;
        return (
          <g key={b.day}>
            <title>{`${dayLabel(b.day)}: ${fmtTokens(b.tokens)} tokens, ${fmtUsd(b.usd)} (${agents.filter((a) => b.byAgent[a]).map((a) => `${a} ${fmtTokens(b.byAgent[a]!)}`).join(", ") || "nothing"})`}</title>
            {agents.map((a) => { const v = b.byAgent[a] ?? 0; if (!v) return null; const y0 = ys(acc + v), y1 = ys(acc); acc += v; return <rect key={a} x={x} y={y0} width={Math.max(1, bw - 2)} height={Math.max(0.5, y1 - y0)} fill={`hsl(${hue(a)} 60% 55%)`} opacity={0.9} />; })}
            {i % every === 0 && <text x={x + bw / 2} y={h - 8} textAnchor="middle" className="axis">{dayLabel(b.day)}</text>}
          </g>
        );
      })}
    </svg>
  );
}
