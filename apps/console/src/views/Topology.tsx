// The topology: a derived map of the record, collapsed by default. Two projections of the same graph, by project
// (Chorus, then projects, then the agents under each) and by box (Chorus, then every box and laptop, then the agents
// on it, once each). Expand a project to fan out its agents; expand an agent for its card (where it runs and with
// whom, its connector, model, open items, who it talks to) and its flow lines; show every flow at once; find a node;
// zoom and pan; a group past a dozen agents summarizes. Nothing here is kept by hand: membership is the structure,
// the connectors' declarations are the placement, the window's messages are the flow.
import { useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ago, type HostInfo } from "../api";
import { Icon, PATHS } from "../icons";
import { Help } from "../help";
import { hostIcon, hostDetail, isCloud, boxOf } from "../host";
import type { Stats, AgentStat, ProjectStat } from "../stats";

type Mode = "project" | "box";
interface Group { key: string; kind: "project" | "cloud" | "laptop" | "undeclared"; name: string; project: ProjectStat | null; sub: string; tag: string; tagClass: string; agents: AgentStat[]; disabled: boolean; open: number; defaultOpen: boolean }
interface Placed { g: Group; y: number; expanded: boolean; shown: Array<{ a: AgentStat; y: number; open: boolean }>; hidden: number; moreY: number | null }
interface Pair { ka: string; kb: string; a: string; b: string; ya: number; yb: number; ab: number; ba: number }

const LIGHT_WORD: Record<string, string> = { green: "alive", yellow: "quiet", red: "stopped", grey: "not registered" };
const MAX_SHOWN = 12;
const load = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
const save = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fine without */ } };
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const boxKey = (h: HostInfo) => `${h.provider ?? "local"}/${boxOf(h)}`;

export function Topology({ d, hideDisabled, setHideDisabled }: { d: Stats; hideDisabled: boolean; setHideDisabled: (v: boolean) => void }) {
  const [mode, setModeState] = useState<Mode>(() => load<Mode>("chorus-topology-mode", "project"));
  const setMode = (m: Mode) => { setModeState(m); save("chorus-topology-mode", m); };
  const [opened, setOpened] = useState<string[]>(() => load<string[]>("chorus-topology-open", []));
  const [closed, setClosed] = useState<string[]>(() => load<string[]>("chorus-topology-closed", []));
  const [showFlows, setShowFlowsState] = useState<boolean>(() => load<boolean>("chorus-topology-flows", false));
  const setShowFlows = (v: boolean) => { setShowFlowsState(v); save("chorus-topology-flows", v); };
  const [q, setQ] = useState("");
  const [more, setMore] = useState<string[]>([]);
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const query = q.trim().toLowerCase();

  const isOpen = (key: string, defaultOpen: boolean) => (defaultOpen ? !closed.includes(key) : opened.includes(key));
  const toggle = (key: string, defaultOpen: boolean) => {
    if (defaultOpen) { const next = closed.includes(key) ? closed.filter((k) => k !== key) : [...closed, key]; setClosed(next); save("chorus-topology-closed", next); }
    else { const next = opened.includes(key) ? opened.filter((k) => k !== key) : [...opened, key]; setOpened(next); save("chorus-topology-open", next); }
  };

  const off = d.projects.filter((p) => !p.builtIn && p.disabled).length;
  const groups = useMemo<Group[]>(() => {
    if (mode === "project") {
      return d.projects.filter((p) => !p.builtIn && !(hideDisabled && p.disabled)).map((p) => ({
        key: `project:${p.name}`, kind: "project" as const, name: p.name, project: p, sub: `owner ${p.owner}`, tag: p.disabled ? "disabled" : p.preset, tagClass: p.disabled ? "off" : p.preset,
        agents: p.agents.map((id) => d.agents.find((a) => a.id === id)).filter(Boolean) as AgentStat[], disabled: p.disabled, open: p.counts.open, defaultOpen: false,
      }));
    }
    const boxes = new Map<string, Group>(); const undeclared: AgentStat[] = [];
    for (const a of d.agents) {
      if (a.state === "revoked" || a.state === "expired") continue;
      const h = a.host;
      if (!h) { undeclared.push(a); continue; }
      const cloud = isCloud(h), key = `box:${boxKey(h)}`;
      const g = boxes.get(key) ?? { key, kind: cloud ? "cloud" as const : "laptop" as const, name: boxOf(h), project: null, sub: cloud ? [h.provider ? h.provider.toUpperCase() : null, h.zone].filter(Boolean).join(" · ") : (h.inferred ? "a laptop · inferred" : "a laptop"), tag: "", tagClass: cloud ? "cloud" : "laptop", agents: [], disabled: false, open: 0, defaultOpen: true };
      g.agents.push(a); g.open += a.open; boxes.set(key, g);
    }
    const out = [...boxes.values()].sort((x, y) => Number(y.kind === "cloud") - Number(x.kind === "cloud") || x.name.localeCompare(y.name));
    for (const g of out) {
      g.tag = g.kind === "cloud" ? (g.agents.length > 1 ? `shared by ${g.agents.length}` : "dedicated") : `${g.agents.length} ${g.agents.length === 1 ? "agent" : "agents"}`;
    }
    if (undeclared.length) out.push({ key: "box:undeclared", kind: "undeclared", name: "Not declared", project: null, sub: "no host from the connector yet", tag: `${undeclared.length} ${undeclared.length === 1 ? "agent" : "agents"}`, tagClass: "off", agents: undeclared, disabled: false, open: undeclared.reduce((n, a) => n + a.open, 0), defaultOpen: true });
    return out;
  }, [d, mode, hideDisabled]);

  // the layout: groups as a column, each expanded group's agents fanned to the right, an open agent's card under it
  const left = 40, rootW = 130, gx = 300, groupW = 280, ax = 620, agentW = 340, w = 990, rowH = 44, cardH = 124, groupH = 44, gap = 18;
  const matches = (s: string) => s.toLowerCase().includes(query);
  const placed: Placed[] = []; let y = 30;
  for (const g of groups) {
    const gm = query ? matches(g.name) : true;
    const candidates = query && !gm ? g.agents.filter((a) => matches(a.name)) : g.agents;
    if (query && !gm && !candidates.length) continue;
    const expanded = query ? true : isOpen(g.key, g.defaultOpen);
    const all = expanded ? candidates : [];
    const limit = more.includes(g.key) ? all : all.slice(0, MAX_SHOWN);
    const shown: Placed["shown"] = []; let yy = y;
    for (const a of limit) { const open = isOpen(`agent:${g.key}:${a.name}`, false); shown.push({ a, y: yy + rowH / 2, open }); yy += rowH + (open ? cardH : 0); }
    const hidden = all.length - limit.length; let moreY: number | null = null;
    if (hidden) { moreY = yy + rowH / 2; yy += rowH; }
    const height = Math.max(groupH, yy - y);
    placed.push({ g, y: y + height / 2, expanded, shown, hidden, moreY });
    y += height + gap;
  }
  const h = Math.max(140, y + 10), rootY = h / 2;

  // flow lines between visible agent nodes: by project inside each project, by box across the whole graph
  const nodeY = new Map<string, number>();
  for (const p of placed) for (const s of p.shown) nodeY.set(`${p.g.key}|${s.a.name}`, s.y);
  const openAgents = new Set(placed.flatMap((p) => p.shown.filter((s) => s.open).map((s) => `${p.g.key}|${s.a.name}`)));
  const pairs = new Map<string, Pair>();
  for (const f of d.flows) {
    if (f.fromKind !== "agent" || f.toKind !== "agent" || f.from === f.to) continue;
    const keys = mode === "project" ? [`project:${f.project}`] : placed.map((p) => p.g.key);
    let ka: string | null = null, kb: string | null = null;
    for (const gk of keys) { if (nodeY.has(`${gk}|${f.from}`)) ka = `${gk}|${f.from}`; if (nodeY.has(`${gk}|${f.to}`)) kb = `${gk}|${f.to}`; }
    if (!ka || !kb) continue;
    const [k1, k2] = ka < kb ? [ka, kb] : [kb, ka];
    const pair = pairs.get(`${k1}~${k2}`) ?? { ka: k1, kb: k2, a: k1.split("|")[1]!, b: k2.split("|")[1]!, ya: nodeY.get(k1)!, yb: nodeY.get(k2)!, ab: 0, ba: 0 };
    if (ka === k1) pair.ab += f.count; else pair.ba += f.count;
    pairs.set(`${k1}~${k2}`, pair);
  }
  const lines = [...pairs.values()].filter((p) => showFlows || openAgents.has(p.ka) || openAgents.has(p.kb));

  const talksTo = (a: AgentStat, g: Group) => {
    const m = new Map<string, number>();
    for (const f of d.flows) {
      if (mode === "project" && f.project !== g.name) continue;
      if (f.fromKind === "agent" && f.from === a.name) m.set(f.to, (m.get(f.to) ?? 0) + f.count);
      else if (f.toKind === "agent" && f.to === a.name) m.set(f.from, (m.get(f.from) ?? 0) + f.count);
    }
    const parts = [...m.entries()].sort((x, y) => y[1] - x[1]).map(([n, c]) => `${n} ${c}`);
    return parts.length ? parts.join(" · ") : "nobody in this window";
  };
  const hostLead = (hst: HostInfo) => hst.kind === "container" ? `runs in container ${hst.container ? `${hst.container} ` : ""}on ${boxOf(hst)}` : hst.kind === "laptop" ? `runs on laptop ${hst.name}` : `runs on ${hst.kind} ${hst.name}`;
  const hostWhere = (hst: HostInfo) => isCloud(hst) ? [hst.provider ? hst.provider.toUpperCase() : null, hst.zone, hst.image ? `image ${hst.image}` : null].filter(Boolean).join(" · ") : hst.inferred ? "local machine · inferred from the connector's runtime line" : "local machine";
  const mates = (a: AgentStat) => {
    const hst = a.host; if (!hst) return "";
    const k = boxKey(hst), where = hst.kind === "laptop" ? "this laptop" : "this box";
    const others = d.agents.filter((o) => o.id !== a.id && o.host && boxKey(o.host) === k && o.state !== "revoked" && o.state !== "expired").map((o) => o.name);
    return others.length ? `with ${others.join(", ")} on ${where}` : `the only agent on ${where}`;
  };

  // zoom and pan: the viewBox is the camera; a drag past a few pixels pans and swallows the click it would have made
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const swallow = useRef(false);
  const [panning, setPanning] = useState(false);
  const onDown = (e: ReactPointerEvent<SVGSVGElement>) => { if (e.button !== 0) return; drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; };
  const onMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const s = drag.current; if (!s) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y; if (!s.moved && Math.hypot(dx, dy) < 4) return;
    if (!s.moved) { s.moved = true; setPanning(true); }
    const scale = (w / view.k) / (svgRef.current?.clientWidth || w);
    setView({ k: view.k, x: s.vx - dx * scale, y: s.vy - dy * scale });
  };
  const onUp = () => { const s = drag.current; drag.current = null; setPanning(false); if (s?.moved) swallow.current = true; };
  const onClickCapture = (e: ReactMouseEvent) => { if (swallow.current) { swallow.current = false; e.preventDefault(); e.stopPropagation(); } };
  const zoom = (f: number) => setView((v) => { const k = Math.min(3, Math.max(0.5, Math.round(v.k * f * 100) / 100)); const cx = v.x + w / (2 * v.k), cy = v.y + h / (2 * v.k); return { k, x: cx - w / (2 * k), y: cy - h / (2 * k) }; });
  const fitted = view.k === 1 && view.x === 0 && view.y === 0;

  const svc = d.service, svcCloud = isCloud(svc.host);
  const svcTitle = `Chorus runs on ${svc.host.kind} ${svc.host.name}${svcCloud ? ` (${svc.host.provider.toUpperCase()}${svc.host.zone ? `, ${svc.host.zone}` : ""})` : ""}${svc.image ? ` · image ${svc.image}` : ""} · ${svc.env}`;
  const svcLine = clip(svc.host.name, 14);
  const expandAll = () => { if (mode === "project") { const next = groups.map((g) => g.key); setOpened([...new Set([...opened, ...next])]); save("chorus-topology-open", [...new Set([...opened, ...next])]); } else { setClosed([]); save("chorus-topology-closed", []); } };
  const collapseAll = () => { if (mode === "project") { const next = opened.filter((k) => !k.startsWith("project:") && !k.startsWith("agent:project:")); setOpened(next); save("chorus-topology-open", next); } else { const next = [...new Set([...closed, ...groups.map((g) => g.key)])]; setClosed(next); save("chorus-topology-closed", next); } };

  const bar = (
    <div className="ch-topology-bar">
      <div className="ch-tabs" role="tablist" aria-label="Projection"><button role="tab" aria-selected={mode === "project"} className={mode === "project" ? "on" : ""} data-mode="project" onClick={() => setMode("project")}><Icon name="project" size={13} />By project</button><button role="tab" aria-selected={mode === "box"} className={mode === "box" ? "on" : ""} data-mode="box" onClick={() => setMode("box")}><Icon name="cloud" size={13} />By box</button></div><Help k="projection" />
      <label className="check"><input id="topology-flows" type="checkbox" checked={showFlows} onChange={(e) => setShowFlows(e.target.checked)} /> Show flows</label><Help k="flows" />
      {mode === "project" && off > 0 && <><label className="check"><input id="topology-hide-disabled" type="checkbox" checked={hideDisabled} onChange={(e) => setHideDisabled(e.target.checked)} /> Hide disabled</label><Help k="hide-disabled" /></>}
      <span className="row-inline small"><button className="link small" onClick={expandAll}>Expand all</button><span className="faint">·</span><button className="link small" onClick={collapseAll}>Collapse all</button><Help k="expand" /></span>
      <input id="topology-find" className="find" type="search" placeholder="Find a project, agent or box" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a project, agent or box" />
      <span className="zoom"><button className="iconbtn" data-zoom="out" onClick={() => zoom(1 / 1.25)} title="Zoom out" aria-label="Zoom out"><Icon name="minus" size={14} /></button><button className="iconbtn" data-zoom="in" onClick={() => zoom(1.25)} title="Zoom in" aria-label="Zoom in"><Icon name="plus" size={14} /></button><button className="link small" data-zoom="reset" onClick={() => setView({ k: 1, x: 0, y: 0 })} disabled={fitted}>Fit</button><Help k="zoom" /></span>
    </div>
  );

  if (!placed.length) {
    const empty = query
      ? <div className="ch-empty"><span className="glyph"><Icon name="search" size={22} /></span><strong>Nothing matches "{q.trim()}".</strong><span>Projects, agents and boxes are found by name.</span></div>
      : mode === "project" && off && !groups.length
        ? <div className="ch-empty"><span className="glyph"><Icon name="pause" size={22} /></span><strong>Every project is disabled.</strong><span>Untick "Hide disabled" to see {off === 1 ? "it" : "them"}, dimmed.</span></div>
        : mode === "box"
          ? <div className="ch-empty"><span className="glyph"><Icon name="cloud" size={22} /></span><strong>No agent has declared where it runs.</strong><span>An agent says so when it heartbeats with the connector.</span></div>
          : <div className="ch-empty"><span className="glyph"><Icon name="project" size={22} /></span><strong>No projects yet.</strong><span>Create one and add agents to see the topology.</span></div>;
    return <>{bar}{empty}</>;
  }

  return (
    <>
      {bar}
      <div className="ch-topology">
        <svg ref={svgRef} viewBox={`${view.x} ${view.y} ${w / view.k} ${h / view.k}`} className={panning ? "panning" : ""} role="img" aria-label={`Topology by ${mode}: Chorus conducts each group, and each expanded group's agents hang under it with a status light and a glyph for where it runs. Expand a group for its agents and an agent for its card and its flows.`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} onClickCapture={onClickCapture}>
          {placed.map((r) => <path key={r.g.key} className={r.g.disabled ? "off" : ""} d={`M ${left + rootW} ${rootY} C ${left + rootW + 90} ${rootY}, ${gx - 90} ${r.y}, ${gx} ${r.y}`} fill="none" stroke="var(--line-strong)" strokeWidth="1.5" />)}
          {placed.flatMap((r) => r.shown.map((e) => <path key={r.g.key + e.a.id} className={r.g.disabled ? "off" : ""} d={`M ${gx + groupW} ${r.y} C ${gx + groupW + 60} ${r.y}, ${ax - 60} ${e.y}, ${ax} ${e.y}`} fill="none" stroke="var(--line)" strokeWidth="1.5" />))}
          {placed.filter((r) => r.moreY !== null).map((r) => <path key={r.g.key + "-more"} d={`M ${gx + groupW} ${r.y} C ${gx + groupW + 60} ${r.y}, ${ax - 60} ${r.moreY!}, ${ax} ${r.moreY!}`} fill="none" stroke="var(--line)" strokeWidth="1.5" strokeDasharray="4 3" />)}
          {lines.map((p, i) => {
            const b = 40 + 16 * (i % 4), total = p.ab + p.ba, mx = ax - b * 0.75, my = (p.ya + p.yb) / 2, label = String(total), lw = label.length * 6.5 + 10;
            return (
              <g key={p.ka + p.kb} className="flow" data-flow={`${p.a}~${p.b}`}>
                <title>{`${p.a} → ${p.b}: ${p.ab} · ${p.b} → ${p.a}: ${p.ba}`}</title>
                <path d={`M ${ax} ${p.ya} C ${ax - b} ${p.ya}, ${ax - b} ${p.yb}, ${ax} ${p.yb}`} strokeWidth={1 + Math.min(4, Math.log2(total + 1))} />
                <rect x={mx - lw / 2} y={my - 8} width={lw} height="16" rx="8" /><text x={mx} y={my + 3.5} textAnchor="middle">{label}</text>
              </g>
            );
          })}
          <g className="node root"><title>{svcTitle}</title><rect x={left} y={rootY - 22} width={rootW} height="44" rx="12" /><text x={left + 12} y={rootY - 2} className="title">Chorus</text><Glyph name={svcCloud ? "cloud" : "laptop"} x={left + 12} y={rootY + 4} size={12} /><text x={left + 28} y={rootY + 14} className="sub">{svcLine}</text></g>
          {placed.map((r) => {
            const g = r.g, enc = encodeURIComponent(g.name), split = gx + 190, tagW = g.tag.length * 6 + 14, tagX = split - 8 - tagW, subLine = clip(g.sub, 27), count = g.project ? `${g.project.counts.messages} msgs` : g.tag;
            const titleMax = Math.max(6, Math.floor(((g.project ? tagX : split) - (gx + 32) - 8) / 7.2));
            const sub2 = g.project ? `${g.project.counts.open ? `${g.project.counts.open} open` : "none open"}${g.project.counts.held ? ` · ${g.project.counts.held} held` : ""}` : `${g.open ? `${g.open} open` : "none open"}`;
            const summary = !r.expanded ? `${g.agents.length} ${g.agents.length === 1 ? "agent" : "agents"}${g.project ? ` · ${g.project.people.length} ${g.project.people.length === 1 ? "person" : "people"}` : ""}` : null;
            return (
              <g key={g.key} className={`node group ${g.kind === "project" ? "project" : "box"} ${g.disabled ? "off" : ""}`}>
                <clipPath id={`clip-${g.key.replace(/[^a-z0-9]/gi, "-")}`}><rect x={gx} y={r.y - 22} width={groupW} height="44" rx="12" /></clipPath>
                <rect x={gx} y={r.y - 22} width={groupW} height="44" rx="12" />
                <g clipPath={`url(#clip-${g.key.replace(/[^a-z0-9]/gi, "-")})`}>
                  {g.project ? (
                    <a href={`#project=${enc}`}><title>{`Open ${g.name}`}</title><g className="hit">
                      <rect x={gx + 26} y={r.y - 22} width={split - gx - 26} height="44" />
                      <text x={gx + 32} y={r.y - 3} className="title">{clip(g.name, titleMax)}</text>
                      <g className={`tag ${g.tagClass}`}><rect x={tagX} y={r.y - 16} width={tagW} height="16" rx="8" /><text x={tagX + tagW / 2} y={r.y - 4.5} textAnchor="middle">{g.tag}</text></g>
                      <text x={gx + 32} y={r.y + 14} className="sub"><title>{summary ? `${summary} · ${g.sub}` : g.sub}</title>{summary ?? subLine}</text>
                    </g></a>
                  ) : (
                    <g>
                      <title>{g.kind === "undeclared" ? "Agents whose connector has not said where it runs" : `${g.name}: ${g.sub}`}</title>
                      <text x={gx + 32} y={r.y - 3} className="title">{clip(g.name, titleMax)}</text>
                      <text x={gx + 32} y={r.y + 14} className="sub">{subLine}</text>
                    </g>
                  )}
                  {g.project ? (
                    <a href={`#messages=project:${enc}`}><title>{`Open the messages of ${g.name}`}</title><g className="hit">
                      <rect x={split} y={r.y - 22} width={gx + groupW - split} height="44" />
                      <text x={gx + groupW - 14} y={r.y - 3} textAnchor="end" className="count">{count}</text>
                      <text x={gx + groupW - 14} y={r.y + 14} textAnchor="end" className="sub">{sub2}</text>
                    </g></a>
                  ) : (
                    <g className={`side ${g.tagClass}`}>
                      <text x={gx + groupW - 14} y={r.y - 3} textAnchor="end" className="count">{count}</text>
                      <text x={gx + groupW - 14} y={r.y + 14} textAnchor="end" className="sub">{sub2}</text>
                    </g>
                  )}
                </g>
                <line x1={split} x2={split} y1={r.y - 13} y2={r.y + 13} className="divider" />
                {g.project && g.project.counts.held > 0 && !g.disabled && <circle cx={gx + groupW - 6} cy={r.y - 16} r="5" fill="var(--spot)" />}
                <Expander x={gx + 14} y={r.y} open={r.expanded} label={`${r.expanded ? "Collapse" : "Expand"} ${g.name}`} dataKey={g.key} onToggle={() => toggle(g.key, g.defaultOpen)} />
              </g>
            );
          })}
          {placed.flatMap((r) => r.shown.map((e) => {
            const a = e.a, key = `agent:${r.g.key}:${a.name}`, member = a.projects.find((p) => p.id === r.g.project?.id);
            const sub = mode === "project" ? `${member?.onboarding === "open" ? "onboarding · " : ""}${member?.lane || a.state}${a.lastSeen ? ` · ${ago(a.lastSeen)}` : ""}` : `${clip(a.projects.filter((p) => p.name !== "bench").map((p) => p.name).join(", ") || a.state, 22)}${a.lastSeen ? ` · ${ago(a.lastSeen)}` : ""}`;
            return (
              <g key={r.g.key + a.id} className={`node agent ${r.g.disabled ? "off" : ""} ${e.open ? "open" : ""}`}>
                <rect x={ax} y={e.y - 17} width={agentW} height="34" rx="10" />
                <a href={`#talk=${encodeURIComponent(a.name)}`}><title>{`Talk to ${a.name}`}</title><g className="hit">
                  <rect x={ax} y={e.y - 17} width={agentW - 56} height="34" rx="10" />
                  <circle cx={ax + 16} cy={e.y} r="5" className={`light ${a.light}`}><title>{LIGHT_WORD[a.light]}</title></circle>
                  <text x={ax + 30} y={e.y + 4} className="title">{a.name}</text>
                </g></a>
                <text x={ax + agentW - 58} y={e.y + 4} textAnchor="end" className="sub">{sub}</text>
                {a.host && <Glyph name={hostIcon(a.host)} x={ax + agentW - 50} y={e.y - 7} size={14} title={hostDetail(a.host)} />}
                <Expander x={ax + agentW - 16} y={e.y} open={e.open} label={`${e.open ? "Close" : "Open"} the card of ${a.name}`} dataKey={key} onToggle={() => toggle(key, false)} />
                {e.open && (
                  <g className="card">
                    <rect x={ax} y={e.y + 21} width={agentW} height={cardH - 8} rx="10" />
                    <text x={ax + 14} y={e.y + 40} className="lead"><title>{a.host ? hostDetail(a.host) : "not declared"}</title>{clip(a.host ? hostLead(a.host) : "where it runs is not declared yet", 48)}</text>
                    <text x={ax + 14} y={e.y + 56}>{clip(a.host ? hostWhere(a.host) : "it says so when it heartbeats with the connector", 54)}</text>
                    <text x={ax + 14} y={e.y + 72}>{clip(a.host ? mates(a) : `${a.state}${a.lastSeen ? "" : " · never seen"}`, 54)}</text>
                    <text x={ax + 14} y={e.y + 88}>{clip(`${a.client ? `connector v${a.client}` : "no connector"} · ${a.model ?? "no model"}${a.runtime ? ` · ${a.runtime}` : ""}`, 54)}</text>
                    <text x={ax + 14} y={e.y + 104}>{clip(`${a.open} open · ${a.lastSeen ? `seen ${ago(a.lastSeen)}` : "never seen"} · ${a.projects.length} ${a.projects.length === 1 ? "project" : "projects"}: ${a.projects.map((p) => p.name).join(", ")}`, 54)}</text>
                    <text x={ax + 14} y={e.y + 120}><title>{`Who ${a.name} exchanged messages with in the window${mode === "project" ? ` in ${r.g.name}` : ""}`}</title>{clip(`talks to ${talksTo(a, r.g)}`, 54)}</text>
                  </g>
                )}
              </g>
            );
          }))}
          {placed.filter((r) => r.moreY !== null).map((r) => (
            <g key={r.g.key + "-more-node"} className="node more" role="button" tabIndex={0} data-more={r.g.key} onClick={() => setMore([...more, r.g.key])} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setMore([...more, r.g.key]); } }}>
              <title>{`Show the other ${r.hidden} ${r.hidden === 1 ? "agent" : "agents"} of ${r.g.name}`}</title>
              <rect x={ax} y={r.moreY! - 17} width={agentW} height="34" rx="10" /><text x={ax + 16} y={r.moreY! + 4} className="title">+{r.hidden} more</text><text x={ax + agentW - 14} y={r.moreY! + 4} textAnchor="end" className="sub">show all {r.g.agents.length}</text>
            </g>
          ))}
          {placed.filter((r) => r.expanded && !r.shown.length).map((r) => <text key={r.g.key + "-none"} x={ax} y={r.y + 4} className="sub muted">no agents yet</text>)}
        </svg>
      </div>
    </>
  );
}

/** The expand and collapse control on a node: a small circle with a plus or a minus. */
function Expander({ x, y, open, label, dataKey, onToggle }: { x: number; y: number; open: boolean; label: string; dataKey: string; onToggle: () => void }) {
  return (
    <g className="expander" role="button" tabIndex={0} aria-expanded={open} aria-label={label} data-expand={dataKey} transform={`translate(${x} ${y})`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onToggle(); } }}>
      <title>{label}</title><circle r="8" /><path d={open ? "M-4 0h8" : "M-4 0h8 M0 -4v8"} />
    </g>
  );
}

/** One of the console's glyphs drawn inside the topology's SVG, at a size, with its tooltip. */
export function Glyph({ name, x, y, size = 12, title }: { name: string; x: number; y: number; size?: number; title?: string }) {
  return <g className="glyph" transform={`translate(${x} ${y}) scale(${size / 24})`}>{title && <title>{title}</title>}<path d={PATHS[name] ?? PATHS.project} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" /></g>;
}
