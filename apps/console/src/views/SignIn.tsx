// The sign-in card on an agent's console: a container with no credential of its own signs in to claude.ai as its
// owner, from here. The container starts Claude Code's own sign-in and names the page; the console opens it in a new
// tab; the person finishes the SSO there and pastes the code the page shows back into the card. The credential lands
// in the agent's home on its disk; nothing but that one-time code passes through Chorus. Signing out is a small
// button beside the card's place, for the owner and the creator only.
import { useEffect, useRef, useState } from "react";
import { api, fmt, type AgentView } from "../api";
import { Icon } from "../icons";
import { Help } from "../help";

type Step = { s: "idle" } | { s: "starting" } | { s: "url"; url: string; opened: boolean } | { s: "finishing"; url: string } | { s: "done" } | { s: "error"; text: string };

export function SignInCard({ agent, onChanged }: { agent: AgentView; onChanged: () => void }) {
  const [step, setStep] = useState<Step>({ s: "idle" });
  const [code, setCode] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const online = !!agent.terminal;
  const start = async () => {
    const tab = window.open("", "_blank");   // opened inside the click so the browser allows it; pointed at the page once the container names it
    setStep({ s: "starting" });
    try {
      const { url } = await api<{ url: string }>("POST", `/agents/${agent.id}/signin`);
      started.current = true;
      if (tab) tab.location.href = url;
      setStep({ s: "url", url, opened: !!tab });
      setTimeout(() => input.current?.focus(), 50);
    } catch (e) { try { tab?.close(); } catch { /* fine */ } setStep({ s: "error", text: (e as Error).message }); }
  };
  const finish = async () => {
    const c = code.trim(); if (step.s !== "url" || !c) return;
    setStep({ s: "finishing", url: step.url });
    try { await api("POST", `/agents/${agent.id}/signin/code`, { code: c }); started.current = false; setCode(""); setStep({ s: "done" }); onChanged(); }
    catch (e) { setStep({ s: "error", text: (e as Error).message }); }
  };
  useEffect(() => () => { if (started.current) api("POST", `/agents/${agent.id}/signin/cancel`).catch(() => null); }, [agent.id]);
  const inFlight = step.s === "url" || step.s === "finishing";
  return (
    <div className="ch-agent-signin" id="agent-signin" data-step={step.s}>
      <h3><span className="glyph"><Icon name="key" size={16} /></span>{agent.name} isn't signed in yet.<Help k="signin" /></h3>
      {step.s === "idle" && <>
        <p className="muted small">It runs in a container with no credential of its own. Sign it in with your claude.ai account: the sign-in stays in its home, and its work draws on your seat.</p>
        <div className="row-inline">
          <button className="btn" onClick={start} disabled={!online}><Icon name="arrow" size={14} />Sign in with claude.ai</button>
          {!online && <span className="faint small">its container is not connected; the button wakes when it is</span>}
        </div>
      </>}
      {step.s === "starting" && <p className="muted small"><span className="dots"><i /><i /><i /></span> Asking the container to start the sign-in…</p>}
      {inFlight && <ol className="steps">
        <li><strong>{step.s === "url" && step.opened ? "A claude.ai tab opened." : "Open the sign-in page."}</strong> Finish the sign-in there. <a href={step.url} target="_blank" rel="noreferrer">{step.s === "url" && step.opened ? "Open it again" : "Open claude.ai"}</a></li>
        <li><strong>Paste the code the page shows</strong> (or the address it sent you to) and press Enter.
          <div className="row-inline">
            <input ref={input} id="signin-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="the code from claude.ai" disabled={step.s === "finishing"} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); finish(); } }} autoComplete="off" spellCheck={false} aria-label="The code from claude.ai" />
            <button className="btn" onClick={finish} disabled={!code.trim() || step.s === "finishing"}>{step.s === "finishing" ? "Signing in…" : "Finish"}</button>
          </div>
        </li>
      </ol>}
      {step.s === "done" && <p className="muted small"><Icon name="check" size={14} /> Signed in. {agent.name} answers what is waiting within a minute.</p>}
      {step.s === "error" && <><p className="err">{step.text}</p><div className="row-inline"><button className="btn secondary" onClick={() => { setCode(""); setStep({ s: "idle" }); }}>Start again</button></div></>}
    </div>
  );
}

/** Sign out: the owner (or the creator) ends the container's claude.ai sign-in, and the card comes back. Asks once. */
export function SignOutButton({ agent, onChanged }: { agent: AgentView; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => { setBusy(true); setErr(null); try { await api("POST", `/agents/${agent.id}/signout`); setAsking(false); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  if (!asking) return <button className="link small" id="agent-signout" onClick={() => setAsking(true)} title={`End ${agent.name}'s claude.ai sign-in in its container${agent.auth?.expiresAt ? ` (it expires ${fmt(agent.auth.expiresAt)})` : ""}. Your own console sign-out is at the bottom of the menu.`}>Sign {agent.name} out of Claude</button>;
  return <span className="row-inline small"><span className="muted">Sign {agent.name} out of claude.ai?</span><button className="btn small danger" onClick={go} disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button><button className="link small" onClick={() => setAsking(false)} disabled={busy}>Keep</button>{err && <span className="err">{err}</span>}</span>;
}
