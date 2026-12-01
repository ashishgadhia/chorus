// The Terminal pane: the raw terminal of an agent's container, in the console. An xterm over a WebSocket that Chorus
// relays to the daemon in the container; the daemon attaches the tmux session where an interactive Claude Code runs
// as the agent. Keystrokes go in, bytes come out; the pane fits its box and tells the daemon its size. The status line
// says what the agent's sign-in is, since Claude Code's own header does not make it obvious; when the session ends
// (a sign-in or sign-out restarts it), the pane reopens by itself.
import { useEffect, useRef, useState } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

interface Status { state: "connecting" | "open" | "offline" | "closed"; text: string }
interface Auth { ok: boolean; method: string }

export function TerminalPane({ agentId, agentName, auth }: { agentId: string; agentName: string; auth?: Auth | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>({ state: "connecting", text: "Connecting…" });
  const [gen, setGen] = useState(0);   // bumped to reconnect
  const openedAt = useRef(0);

  useEffect(() => {
    const el = box.current; if (!el) return;
    const term = new XTerm({ cursorBlink: true, fontFamily: "'JetBrains Mono', Menlo, Consolas, monospace", fontSize: 13, lineHeight: 1.2, scrollback: 5000, theme: { background: "#0e0f12", foreground: "#e8e6e1", cursor: "#f0b429", selectionBackground: "#3a3f4b", black: "#0e0f12", brightBlack: "#5c6370" } });
    const fit = new FitAddon(); term.loadAddon(fit); term.open(el);
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/console/terminal?agent=${encodeURIComponent(agentId)}`);
    const send = (m: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
    const fitNow = () => { try { fit.fit(); } catch { /* not laid out yet */ } };
    let reopen: ReturnType<typeof setTimeout> | null = null;
    ws.onopen = () => { fitNow(); send({ t: "open", cols: term.cols, rows: term.rows }); };
    ws.onmessage = (e) => {
      let m: any; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === "out") term.write(String(m.d ?? ""));
      else if (m.t === "status") { setStatus({ state: m.state, text: m.text }); if (m.state === "open") { openedAt.current = Date.now(); fitNow(); send({ t: "resize", cols: term.cols, rows: term.rows }); term.focus(); } }
      else if (m.t === "exit") {
        // a session that lasted reopens by itself (a sign-in or sign-out ends it so Claude Code restarts with the new state); one that died at once waits for a click
        if (Date.now() - openedAt.current > 5000) { setStatus({ state: "closed", text: "The session ended; reopening…" }); reopen = setTimeout(() => setGen((g) => g + 1), 1500); }
        else setStatus({ state: "closed", text: "The session ended." });
      }
    };
    ws.onclose = (e) => setStatus((s) => s.state === "closed" || s.state === "offline" ? s : { state: "closed", text: e.reason || "Disconnected." });
    const sub = term.onData((d) => send({ t: "data", d }));
    const ro = new ResizeObserver(() => { fitNow(); send({ t: "resize", cols: term.cols, rows: term.rows }); });
    ro.observe(el);
    setTimeout(fitNow, 50);
    return () => { if (reopen) clearTimeout(reopen); ro.disconnect(); sub.dispose(); send({ t: "close" }); ws.close(); term.dispose(); };
  }, [agentId, gen]);

  return (
    <div className="ch-terminal" id="terminal-pane">
      <div className={`ch-terminal-status ${status.state}`}><span className={`dot ${status.state}`} />{status.text}{status.state !== "open" && status.state !== "connecting" && <button className="link small" onClick={() => setGen((g) => g + 1)}>Reconnect</button>}<span className="faint small">{agentName}'s container · the same session as its tmux</span>{auth && <span className={`pill ${auth.ok ? "" : "spot"}`} id="terminal-auth">{auth.ok ? `signed in (${auth.method})` : "not signed in"}</span>}</div>
      <div ref={box} className="ch-terminal-box" />
    </div>
  );
}
