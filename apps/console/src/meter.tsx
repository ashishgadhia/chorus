// The meter: where an agent's sign-in stands against its usage limits, and how its runs go. The strip sits under the
// console's tabs (model · effort · mode · each window as a small bar · the credits); the bars are the full picture on the
// agent's page, as Claude Code's own usage popover draws it: a window a line, its reset time and percent at the right.
import { type AgentView, type LimitsView, modelLabel, modeLabel, planLabel, ago } from "./api";
import { Icon } from "./icons";

const money = (n: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: n >= 1000 ? 0 : 2 }).format(n);
/** "Resets at 4:50 PM" within the day, "Resets Mon 10:00 AM" beyond it. */
export const resets = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.getTime() - Date.now() < 24 * 3600 * 1000 ? `Resets at ${time}` : `Resets ${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
};
const tone = (w: { utilization: number; status: string | null }) => w.status === "rejected" || w.utilization >= 100 ? "t-full" : w.utilization >= 75 ? "t-near" : "t-ok";
const short = (label: string) => label.replace(/^Weekly · /, "").replace(/^all models$/, "week").replace(/^5-hour$/, "5h");
const pct = (n: number) => `${Math.round(n)}%`;

/** The run line: the model, the effort, the mode, as set or as the last run reported. */
export function RunLine({ a }: { a: AgentView }) {
  const model = a.run?.model || a.ran?.model || a.introduction?.model || null;
  const parts = [model ? modelLabel(model) : null, a.run?.effort ? `${a.run.effort} effort` : null, a.run?.permissionMode ? modeLabel(a.run.permissionMode) : null].filter(Boolean) as string[];
  return parts.length ? <span className="run-line" title={a.run?.model ? `set by ${a.run.by}` : a.ran ? "as the last run reported it" : "as declared at registration"}>{parts.join(" · ")}</span> : null;
}

/** The compact strip for the console header. */
export function Meter({ a, onOpen }: { a: AgentView; onOpen: () => void }) {
  const l = a.limits ?? null;
  return (
    <div className="ch-meter" id="console-meter" role="status" title={l ? `${l.source === "endpoint" ? "From the usage endpoint" : "From the last run"}, ${ago(l.at)}` : "No limits reported yet"}>
      <button className="link small plain" onClick={onOpen} title="How this agent runs: open its page"><Icon name="pulse" size={12} /><RunLine a={a} /></button>
      {l?.windows.map((w) => <span key={w.key} className={`win ${tone(w)}`} title={`${w.label}: ${pct(w.utilization)} used. ${resets(w.resetsAt)}`}><span className="label">{short(w.label)}</span><span className="bar"><i style={{ width: `${Math.min(100, w.utilization)}%` }} /></span><span className="pct">{pct(w.utilization)}</span></span>)}
      {l?.credits && <span className="credits" title={l.credits.enabled ? "Usage credits this month" : "Usage credits (off)"}><Icon name="usage" size={12} />{money(l.credits.used, l.credits.currency)}{l.credits.limit != null ? ` of ${money(l.credits.limit, l.credits.currency)}` : ""}</span>}
      {!l && <span className="faint">limits not reported yet</span>}
    </div>
  );
}

/** The full picture, for the agent's page. */
export function LimitBars({ l, plan }: { l: LimitsView | null; plan?: string | null }) {
  if (!l) return <p className="muted small">Not reported yet. The container says where its sign-in stands at every heartbeat once it is signed in to claude.ai.</p>;
  const who = planLabel(l.plan ?? plan);
  return (
    <div className="ch-limits" id="agent-limits">
      <div className="head"><strong>Usage limits{who ? ` · ${who}` : ""}</strong><span className="faint small">{l.source === "endpoint" ? "from the usage endpoint" : "from the last run"}, {ago(l.at)}</span></div>
      {l.windows.map((w) => <div key={w.key} className={`row ${tone(w)}`}>
        <span className="label">{w.label}</span><span className="right"><span className="when">{resets(w.resetsAt)}</span><span className="pct">{pct(w.utilization)}</span></span>
        <span className="bar"><i style={{ width: `${Math.min(100, w.utilization)}%` }} /></span>
      </div>)}
      {l.credits && <div className={`row ${l.credits.limit != null && l.credits.used >= l.credits.limit ? "t-full" : "t-ok"}`}>
        <span className="label">Usage credits{l.credits.enabled ? "" : " (off)"}</span><span className="right"><span className="pct">{money(l.credits.used, l.credits.currency)}{l.credits.limit != null ? ` of ${money(l.credits.limit, l.credits.currency)}` : ""}</span></span>
        <span className="bar"><i style={{ width: `${l.credits.limit ? Math.min(100, 100 * l.credits.used / l.credits.limit) : 0}%` }} /></span>
      </div>}
      {!l.windows.length && !l.credits && <p className="muted small">The sign-in reported no windows.</p>}
    </div>
  );
}
