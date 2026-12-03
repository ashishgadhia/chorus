// The Browser tab: the Chromium inside the agent's container, shown as the frames its daemon streams and driven from
// here once the person takes the controls. Pointer and keys on the stage go to the page scaled to its size; a Type
// box sends a whole line (a password, a code) without the keystroke dance; the address bar navigates. Start and Stop
// own the browser's life; Stop clears its profile. Everything a person does here is a notice on bench, by Chorus.
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";

interface BStatus { running: boolean; ours?: boolean; url: string | null; title: string | null; watchers?: number; chrome?: string | null }
const shown = (u: string | null | undefined) => !u || u === "about:blank" || u.startsWith("data:") ? "" : u;   // the start page and a blank page show as an empty address bar
type State = "connecting" | "open" | "idle" | "starting" | "stopped" | "offline" | "closed";

export function BrowserPane({ agentId, agentName, online }: { agentId: string; agentName: string; online: boolean }) {
  const img = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const sendRef = useRef<(m: unknown) => void>(() => {});
  const moveAt = useRef(0);
  const [state, setState] = useState<State>("connecting");
  const [text, setText] = useState("Connecting…");
  const [status, setStatus] = useState<BStatus | null>(null);
  const [controls, setControls] = useState(false);
  const [url, setUrl] = useState("");
  const [typed, setTyped] = useState("");
  const [frame, setFrame] = useState<{ w: number; h: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [gen, setGen] = useState(0);

  useEffect(() => {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/console/browser?agent=${encodeURIComponent(agentId)}`);
    const send = (m: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
    sendRef.current = send;
    ws.onopen = () => send({ t: "watch" });
    ws.onmessage = (e) => {
      let m: any; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === "frame") { if (img.current) img.current.src = `data:image/jpeg;base64,${m.data}`; setFrame((f) => f && f.w === m.w && f.h === m.h ? f : { w: m.w, h: m.h }); setState((s) => s === "open" ? s : "open"); }
      else if (m.t === "status") { setState(m.state); setText(m.text); if (m.browser) { setStatus(m.browser); if (document.activeElement?.id !== "browser-url") setUrl(shown(m.browser.url)); } if (typeof m.controls === "boolean") setControls(m.controls); if (m.state === "stopped" || m.state === "offline") setFrame(null); }
      else if (m.t === "info") { if (typeof m.url === "string") { setStatus((s) => ({ ...(s ?? { running: true, url: null, title: null }), url: m.url, title: m.title ?? "" })); if (document.activeElement?.id !== "browser-url") setUrl(shown(m.url)); } if (m.text) setNote(m.text); }
      else if (m.t === "controls") { setControls(!!m.controls); if (m.text) setNote(m.text); }
    };
    ws.onclose = (e) => { setState((s) => s === "offline" || s === "closed" ? s : "closed"); setText(e.reason || "Disconnected."); setControls(false); };
    return () => { sendRef.current = () => {}; ws.close(); };
  }, [agentId, gen]);

  // the stage's wheel must be able to stop the page from scrolling, which React's passive listener cannot
  useEffect(() => {
    const el = stage.current; if (!el) return;
    const onWheel = (e: WheelEvent) => { if (!controls) return; e.preventDefault(); const p = at(e.clientX, e.clientY); if (p) input({ type: "wheel", ...p, dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) }); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });   // every render: `controls` and `frame` are read live

  const at = (cx: number, cy: number) => { const el = img.current; if (!el || !frame) return null; const r = el.getBoundingClientRect(); if (!r.width || !r.height) return null; return { x: Math.round((cx - r.left) * frame.w / r.width), y: Math.round((cy - r.top) * frame.h / r.height) }; };
  const input = (ev: Record<string, unknown>) => { if (!controls) return; sendRef.current({ t: "input", ev }); };
  const running = !!status?.running && state !== "stopped" && state !== "offline";
  const take = () => { if (!controls) { sendRef.current({ t: "take" }); setControls(true); } };   // the relay confirms; saying so at once keeps the next event from being dropped here
  const go = (e: React.FormEvent) => { e.preventDefault(); const u = url.trim(); if (!u) return; if (!running) { setState("starting"); setText("Starting…"); sendRef.current({ t: "start", url: u }); return; } take(); sendRef.current({ t: "navigate", url: u }); stage.current?.focus(); };
  const type = (e: React.FormEvent) => { e.preventDefault(); if (!typed) return; input({ type: "text", text: typed }); setTyped(""); stage.current?.focus(); };

  return (
    <div className="ch-browser" id="browser-pane">
      <div className="ch-browser-bar">
        <span className={`dot ${state === "open" ? "open" : state === "starting" || state === "connecting" ? "connecting" : "offline"}`} />
        <span>{text}</span>
        {status?.title && <span className="faint" title={status.url ?? ""}>· {status.title}</span>}
        {controls && <span className="pill controls" id="browser-controls">you have the controls</span>}
        {(state === "closed") && <button className="link small" onClick={() => setGen((g) => g + 1)}>Reconnect</button>}
      </div>
      <div className="ch-browser-bar">
        <form onSubmit={go}><input id="browser-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={running ? "address, then Go" : "address to open, then Start"} aria-label="Address" disabled={!online} spellCheck={false} /><button className="btn small" type="submit" disabled={!online || !url.trim()}>{running ? "Go" : "Start"}</button></form>
        {running
          ? <button className="btn small" id="browser-stop" onClick={() => sendRef.current({ t: "stop" })} disabled={!online} title="Stop the browser and clear its profile, with every sign-in made in it"><Icon name="pause" size={12} />Stop</button>
          : <button className="btn small" id="browser-start" onClick={() => { setState("starting"); setText("Starting…"); sendRef.current({ t: "start", ...(url.trim() ? { url: url.trim() } : {}) }); }} disabled={!online || state === "starting"} title="Start Chromium in the container"><Icon name="play" size={12} />Start</button>}
        {running && (controls
          ? <button className="btn small" id="browser-give" onClick={() => sendRef.current({ t: "give" })}><Icon name="check" size={12} />Hand back</button>
          : <button className="btn small" id="browser-take" onClick={() => { take(); setTimeout(() => stage.current?.focus(), 50); }} title="Your clicks and keys go to the page until you hand back; a click on the page takes them too"><Icon name="key" size={12} />Take the controls</button>)}
        {running && controls && <form onSubmit={type} title="Send a whole line to the page, for a password or a code; Enter sends it"><input id="browser-type" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="type a line…" aria-label="Type a line" /><button className="btn small" type="submit" disabled={!typed}>Type</button><button className="btn small" type="button" onClick={() => { input({ type: "keydown", key: "Enter" }); input({ type: "keyup", key: "Enter" }); }}>Enter</button></form>}
        {note && <span className="faint small">{note}</span>}
      </div>
      <div ref={stage} className={`ch-browser-stage ${controls ? "controls" : ""}`} tabIndex={0} aria-label={`${agentName}'s browser${controls ? ", under your control" : ""}`}
        onMouseMove={(e) => { if (!controls || Date.now() - moveAt.current < 40) return; moveAt.current = Date.now(); const p = at(e.clientX, e.clientY); if (p) input({ type: "move", ...p }); }}
        onMouseDown={(e) => { if (!running || !frame) return; e.preventDefault(); stage.current?.focus(); take(); const p = at(e.clientX, e.clientY); if (p) sendRef.current({ t: "input", ev: { type: "down", ...p, button: e.button, clicks: e.detail || 1 } }); }}
        onMouseUp={(e) => { if (!running || !frame) return; e.preventDefault(); const p = at(e.clientX, e.clientY); if (p) sendRef.current({ t: "input", ev: { type: "up", ...p, button: e.button, clicks: e.detail || 1 } }); }}
        onContextMenu={(e) => { if (controls) e.preventDefault(); }}
        onKeyDown={(e) => { if (!controls) return; e.preventDefault(); input({ type: "keydown", key: e.key, code: e.code }); }}
        onKeyUp={(e) => { if (!controls) return; e.preventDefault(); input({ type: "keyup", key: e.key, code: e.code }); }}>
        <img ref={img} alt="" draggable={false} style={{ display: frame ? "block" : "none" }} />
        {!frame && <div className="placeholder">{!online ? `${agentName}'s container is not connected.` : running ? "Waiting for the first frame…" : state === "starting" ? "Starting the browser…" : <>
          <span>{agentName}'s browser is not running. The agent starts it when its work needs one, or you can.</span>
          <button className="btn" id="browser-start-stage" onClick={() => { setState("starting"); setText("Starting…"); sendRef.current({ t: "start", ...(url.trim() ? { url: url.trim() } : {}) }); }} disabled={!online}><Icon name="play" size={13} />Start the browser</button>
        </>}</div>}
      </div>
    </div>
  );
}
