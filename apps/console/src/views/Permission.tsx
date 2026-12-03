// A permission hold in a thread: the agent's run asks to run a tool outside its allowance; its owner (or the creator)
// allows or denies, here or on Governance, and the run resumes with the word.
import { useState } from "react";
import { api, fmt, type Me, type MessageView } from "../api";
import { Icon } from "../icons";

export function PermissionAsk({ m, me, onDone, onOpenBrowser }: { m: MessageView; me: Me; onDone: () => void; onOpenBrowser?: () => void }) {
  const p = m.permission!;
  const handoff = p.toolName === "browser.handoff";
  const input = (p.input && typeof p.input === "object" ? p.input : {}) as { reason?: string; url?: string };
  const [reason, setReason] = useState("");
  const [denying, setDenying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = me.creator || m.to.includes(me.name);
  const decide = async (decision: "allow" | "deny") => {
    setBusy(true); setErr(null);
    try { await api("POST", `/messages/${m.id}/permission`, { decision, ...(reason.trim() ? { reason: reason.trim() } : {}) }); onDone(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className={`ch-permission ${p.decision ?? "open"}`} data-hold={m.id}>
      {handoff
        ? <p className="ask"><Icon name="cloud" size={14} /><span>needs you in its browser</span>{input.reason && <code>{input.reason}</code>}{input.url && <a className="small" href={input.url} target="_blank" rel="noreferrer">{input.url}</a>}</p>
        : <p className="ask"><Icon name="shield" size={14} /><span>asks to run</span><code>{p.summary}</code></p>}
      {p.decision
        ? <p className="word">{handoff ? (p.decision === "allow" ? "handed back" : "not now, said") : p.decision === "allow" ? "allowed" : "denied"} by {p.decidedBy}{p.decidedAt ? ` · ${fmt(p.decidedAt)}` : ""}{p.reason ? `: ${p.reason}` : ""}</p>
        : mine
          ? <div className="row-inline">
              {handoff && onOpenBrowser && <button className="btn small" id="hold-open-browser" onClick={onOpenBrowser}><Icon name="cloud" size={13} />Open the browser</button>}
              <button className="btn small" id="hold-allow" onClick={() => decide("allow")} disabled={busy}><Icon name="check" size={13} />{handoff ? "Hand back" : "Allow"}</button>
              {!denying
                ? <button className="btn small ghost" onClick={() => setDenying(true)} disabled={busy}>{handoff ? "Not now…" : "Deny…"}</button>
                : <><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why not (optional)" aria-label="Reason" autoFocus onKeyDown={(e) => { if (e.key === "Enter") decide("deny"); }} /><button className="btn small danger" onClick={() => decide("deny")} disabled={busy}><Icon name="revoke" size={13} />{handoff ? "Not now" : "Deny"}</button></>}
            </div>
          : <p className="word muted">waiting for {m.to.join(", ")}</p>}
      {err && <p className="err">{err}</p>}
    </div>
  );
}
