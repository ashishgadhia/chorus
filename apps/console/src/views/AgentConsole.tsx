// The agent console: a conversation with one agent, as a chat. Every turn is a question or a directive from the
// person and an answer from the agent on the bus, in one thread per person, agent and project, so the record is
// whole and the console is only the natural way to read and write it. Voice in (the browser's speech recognition
// dictates into the input) and voice out (answers read aloud, when switched on). Opened from the dashboard, the
// roster, or #talk=<agent>.
import { useEffect, useMemo, useRef, useState } from "react";
import { api, useResource, fmt, type Me, type MessageView, type ActivityView, type AgentView } from "../api";
import { Meter } from "../meter";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";
import { hostIcon, hostDetail } from "../host";
import { TerminalPane } from "./Terminal";
import { DeskPane } from "./Desk";
import { BrowserPane } from "./Browser";
import { ArtifactsPane } from "./Artifacts";
import { SignInCard, SignOutButton } from "./SignIn";
import { Attachments, AttachChips, upload, ACCEPT, type AttachmentRef } from "../attachments";
import { PermissionAsk } from "./Permission";

type Recognition = { start: () => void; stop: () => void; abort: () => void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null; continuous: boolean; interimResults: boolean; lang: string };
const speechAvailable = () => typeof window !== "undefined" && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
const makeRecognition = (): Recognition | null => { const C = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition; return C ? new C() : null; };
const coarse = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;   // a phone or a tablet: Enter makes a new line, the button sends
const LIGHT_WORD: Record<string, string> = { active: "alive", paused: "paused", revoked: "revoked", invited: "not registered", expired: "expired" };

export function AgentConsole({ name, me, back }: { name: string; me: Me; back: string }) {
  const roster = useResource<AgentView[]>("/agents", 30000);
  const agent = roster.data?.find((a) => a.name === name) ?? null;
  const projects = useMemo(() => agent ? [...agent.projects.filter((p) => p.name !== "bench"), ...agent.projects.filter((p) => p.name === "bench")] : [], [agent]);
  const [project, setProject] = useState<string>("");
  useEffect(() => { if (!project && projects.length) setProject(projects[0]!.name); }, [projects, project]);
  const [kind, setKind] = useState<"question" | "directive">("question");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [root, setRoot] = useState<string | null>(null);
  const [fresh, setFresh] = useState(false); // "New conversation": the next send starts a new thread
  const [mode, setMode] = useState<"chat" | "desk" | "artifacts" | "browser" | "terminal">("chat");   // Chat is the record; Artifacts is what the agent published; Files, Browser and Terminal are the container's, for its owner and the creator
  const [openPath, setOpenPath] = useState<string | null>(null);   // a desk path named in the chat, opened on Files
  const mayTerminal = !!agent && (me.creator || agent.owner?.id === me.id);
  const showFile = (p: string) => { setOpenPath(p); setMode("desk"); };
  const signedOut = !!agent?.auth && !agent.auth.ok && agent.auth.method === "none";   // its container has no credential: the sign-in comes first, from here
  const signedInHere = !!agent?.auth?.ok && agent.auth.method === "claude.ai";          // a sign-in made from the console or the terminal, which can be ended from here
  const [speak, setSpeak] = useState<boolean>(() => { try { return localStorage.getItem("chorus-speak") === "1"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("chorus-speak", speak ? "1" : "0"); } catch { /* fine */ } }, [speak]);

  // what the agent is doing right now, on every tab: the item its run is on, a hold waiting for a person, its latest answer;
  // when an answer lands while the person is on another tab, a toast says so and opens it
  const activity = useResource<ActivityView>(agent ? `/agents/${encodeURIComponent(agent.id)}/activity` : null, 4000);
  const act = activity.data;
  const seenAnswer = useRef<string | null | undefined>(undefined);
  const [toast, setToast] = useState<{ id: string; root: string; project: string } | null>(null);
  useEffect(() => {
    if (!act) return;
    const id = act.lastAnswer?.id ?? null;
    if (seenAnswer.current === undefined) { seenAnswer.current = id; return; }   // the first look sets the mark; only a new answer from then on
    if (id && id !== seenAnswer.current) { seenAnswer.current = id; if (mode !== "chat" || root !== act.lastAnswer!.root) setToast({ id, root: act.lastAnswer!.root, project: act.lastAnswer!.project }); }
  }, [act, mode, root]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 15000); return () => clearTimeout(t); }, [toast]);
  const openAnswer = (to: { root: string; project: string }) => { setProject(to.project); setRoot(to.root); setFresh(false); setMode("chat"); setToast(null); };
  const ago = (iso: string) => { const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000)); return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`; };
  const pageWords = act?.browser ? (act.browser.title || act.browser.url || "").slice(0, 60) : "";

  // the latest thread the person started with this agent in this project
  const recent = useResource<MessageView[]>(agent && project ? `/messages?project=${encodeURIComponent(project)}&member=${encodeURIComponent(name)}&limit=100` : null, 0);
  useEffect(() => {
    if (fresh || root || !recent.data) return;
    const mine = recent.data.filter((m) => !m.re && m.from === me.name && m.to.includes(name) && (m.kind === "question" || m.kind === "directive"));
    if (mine.length) setRoot(mine[0]!.id);
  }, [recent.data, root, fresh, me.name, name]);
  const thread = useResource<MessageView[]>(root ? `/messages/${root}/thread` : null, 3000);
  const turns = thread.data ?? [];
  const waiting = turns.length > 0 && turns[turns.length - 1]!.from === me.name && !["answer"].includes(turns[turns.length - 1]!.kind);

  // the chat opens at its newest turn: on the way in (the tab, a thread), and as the thread grows; a second pass after
  // the late layout of images and cards, so the end is the end
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode !== "chat") return;
    const toEnd = () => endRef.current?.scrollIntoView({ block: "end" });
    const raf = requestAnimationFrame(toEnd); const late = setTimeout(toEnd, 350);
    return () => { cancelAnimationFrame(raf); clearTimeout(late); };
  }, [mode, root, turns.length, waiting]);

  // read the newest answer aloud when switched on
  const spoken = useRef<string | null>(null);
  useEffect(() => {
    const last = [...turns].reverse().find((m) => m.kind === "answer" && m.from === name);
    if (!speak || !last || spoken.current === last.id || !("speechSynthesis" in window)) return;
    spoken.current = last.id;
    const u = new SpeechSynthesisUtterance(last.text.slice(0, 1200));
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
  }, [turns, speak, name]);

  // voice in
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const toggleMic = () => {
    if (listening) { rec.current?.stop(); setListening(false); return; }
    const r = makeRecognition(); if (!r) return;
    r.lang = "en-US"; r.continuous = true; r.interimResults = true;
    let finalText = text;
    r.onresult = (e: any) => { let interim = ""; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) finalText = `${finalText}${finalText && !finalText.endsWith(" ") ? " " : ""}${t.trim()}`; else interim += t; } setText(interim ? `${finalText}${finalText ? " " : ""}${interim}` : finalText); };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r; r.start(); setListening(true);
  };
  useEffect(() => () => { rec.current?.abort(); if ("speechSynthesis" in window) window.speechSynthesis.cancel(); }, []);

  // attachments: pasted, dropped or picked files go up at once and ride on the next message as chips until it is sent
  const [files, setFiles] = useState<AttachmentRef[]>([]);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const addFiles = async (list: ArrayLike<File>) => {
    if (!project) return;
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try { const a = await upload(project, f); setFiles((xs) => xs.length < 5 ? [...xs, a] : xs); setErr(null); }
      catch (e) { setErr((e as Error).message); }
      finally { setUploading((n) => n - 1); }
    }
  };
  const removeFile = (a: AttachmentRef) => { setFiles((xs) => xs.filter((x) => x.id !== a.id)); api("DELETE", `/files/${a.id}`).catch(() => null); };

  const send = async () => {
    const t = text.trim(); if ((!t && !files.length) || !project || sending || uploading > 0) return;
    setSending(true); setErr(null);
    try {
      const m = await api<{ id: string }>("POST", "/messages", { project, to: [name], kind, text: t || files.map((f) => f.name).join(", "), priority: "now", ...(root && !fresh ? { re: root } : {}), ...(files.length ? { attachments: files.map((f) => f.id) } : {}) });
      if (!root || fresh) { setRoot(m.id); setFresh(false); }
      setText(""); setFiles([]);
      await thread.reload();
    } catch (e) { setErr((e as Error).message); } finally { setSending(false); }
  };

  return (
    <>
      <section className={`ch-page ch-console ${mode !== "chat" ? "pane-mode" : ""}`} id="agent-console" aria-label={`Talk to ${name}`}>
        <div className="ch-page-head">
          <a className="ch-back" href={back}><Icon name="back" size={16} />Back</a>
          <h2><Avatar name={name} kind="agent" size={30} />{name}{agent && <span className={`pill state-${agent.state} ${agent.state === "active" ? "live" : ""}`}>{agent.state === "active" && <span className="dot" />}{LIGHT_WORD[agent.state] ?? agent.state}</span>}{agent?.client && <span className="pill">v{agent.client.version}</span>}{agent?.client?.host && <span className="pill host" title={hostDetail(agent.client.host)}><Icon name={hostIcon(agent.client.host)} size={11} />{agent.client.host.kind}</span>}{agent?.note && <span className={`pill note ${/waiting/i.test(agent.note.text) ? "spot" : ""}`} title={`as of ${fmt(agent.note.at)}`}>{agent.note.text}</span>}<Help k="console" /></h2>
          <span className="row-inline">
            {agent && mayTerminal && signedInHere && agent.terminal && <SignOutButton agent={agent} onChanged={() => roster.reload()} />}
            <button className={`iconbtn ${speak ? "on" : ""}`} onClick={() => setSpeak(!speak)} title={speak ? "Stop reading answers aloud" : "Read answers aloud"} aria-pressed={speak}><Icon name="speaker" size={16} /></button>
          </span>
        </div>
        <div className="ch-console-bar">
          <div className="ch-tabs" role="tablist" id="console-mode">
            <button role="tab" aria-selected={mode === "chat"} className={mode === "chat" ? "on" : ""} onClick={() => setMode("chat")}><Icon name="thread" size={13} />Chat</button>
            {mayTerminal && <button role="tab" aria-selected={mode === "desk"} className={mode === "desk" ? "on" : ""} onClick={() => setMode("desk")} title={agent?.daemon?.desk ? "The agent's desk: its in and out trays and its workbench" : "The container is not connected, or its daemon has no desk yet"}><span className={`dot ${agent?.daemon?.desk ? "online" : "offline"}`} />Files<Help k="files" /></button>}
            <button role="tab" aria-selected={mode === "artifacts"} className={mode === "artifacts" ? "on" : ""} onClick={() => setMode("artifacts")} title="What the agent published: the links it put on its projects' shelves"><Icon name="write" size={13} />Artifacts<Help k="artifacts" /></button>
            {mayTerminal && <button role="tab" aria-selected={mode === "browser"} className={mode === "browser" ? "on" : ""} onClick={() => setMode("browser")} title={agent?.daemon?.browser ? "The Chromium in the container, live" : "The container is not connected, or its daemon has no browser yet"}><span className={`dot ${agent?.daemon?.browser ? "online" : "offline"}`} />Browser<Help k="browser" /></button>}
            {mayTerminal && <button role="tab" aria-selected={mode === "terminal"} className={mode === "terminal" ? "on" : ""} onClick={() => setMode("terminal")} title={agent?.terminal ? "The raw terminal of the container" : "The container's terminal daemon is not connected"}><span className={`dot ${agent?.terminal ? "online" : "offline"}`} />Terminal<Help k="terminal" /></button>}
          </div>
          {mode === "chat" && <>
            <label className="small muted">in<select value={project} onChange={(e) => { setProject(e.target.value); setRoot(null); setFresh(false); }} aria-label="Project">{projects.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}</select></label>
            <div className="ch-tabs" role="tablist"><button role="tab" aria-selected={kind === "question"} className={kind === "question" ? "on" : ""} onClick={() => setKind("question")}>Ask</button><button role="tab" aria-selected={kind === "directive"} className={kind === "directive" ? "on" : ""} onClick={() => setKind("directive")} title="A directive is an instruction; it carries weight from you">Direct</button></div>
            <button className="link small" onClick={() => { setRoot(null); setFresh(true); }} disabled={!root}>New conversation</button>
          </>}
          {act?.hold ? <span className="ch-activity hold" id="console-activity"><Icon name="key" size={12} />{act.hold.handoff ? "needs you in its browser" : "waits for your word"}{act.hold.handoff && mayTerminal && agent?.daemon?.browser ? <button className="link small" onClick={() => setMode("browser")}>Open the browser</button> : <button className="link small" onClick={() => openAnswer({ root: act.hold!.root, project: act.hold!.project })}>Open the thread</button>}</span>
          : act?.working ? <span className="ch-activity working" id="console-activity"><span className="dots"><i /><i /><i /></span>working on <span className="mono">{act.working.id}</span>{pageWords ? <> · in the browser: <span className="page">{pageWords}</span></> : act.working.step ? <> · <span className="mono step">{act.working.step}</span></> : null} · {ago(act.working.at)}</span>
          : act?.lastAnswer && Date.now() - new Date(act.lastAnswer.at).getTime() < 10 * 60 * 1000 ? <span className="ch-activity done" id="console-activity"><Icon name="check" size={12} />answered <span className="mono">{act.lastAnswer.id}</span> · {ago(act.lastAnswer.at)}{(mode !== "chat" || root !== act.lastAnswer.root) && <button className="link small" onClick={() => openAnswer(act.lastAnswer!)}>Open the answer</button>}</span>
          : agent?.lastSeen ? <span className="faint small" id="console-activity">seen {fmt(agent.lastSeen)}</span> : null}
          {agent && mayTerminal && <Meter a={agent} onOpen={() => { location.hash = `agent=${encodeURIComponent(agent.name)}`; }} />}
        </div>
        {toast && <div className="ch-toast" role="status" id="console-toast"><Icon name="check" size={14} /><span>{name} answered</span><button className="btn small" onClick={() => openAnswer(toast)}>Open the answer</button><button className="iconbtn" aria-label="Dismiss" onClick={() => setToast(null)}><Icon name="close" size={12} /></button></div>}
        {mode === "chat" && <>
        <div className="ch-chat">
          {!root && !turns.length && <div className="ch-empty"><span className="glyph"><Icon name="thread" size={22} /></span><strong>{agent ? `Talk to ${name}.` : "Loading…"}</strong><span>{agent?.state === "active" ? `What you write is a question or a directive on the bus; the answer lands here. ${agent.client?.host?.kind === "container" ? `${name} runs in a container and answers within its polling interval.` : agent.client?.host?.kind === "laptop" ? `${name} runs on a laptop and answers at its next session start.` : "An agent in a container answers within its polling interval; one on a laptop at its next session start."}` : "This agent is not active; it will read your message when it is."}</span></div>}
          {turns.map((m) => {
            const mine = m.from === me.name;
            const system = m.system;
            return (
              <div key={m.id} className={`turn ${mine ? "mine" : system ? "system" : "theirs"}`}>
                {!mine && !system && <Avatar name={m.from} kind={m.fromKind} size={24} />}
                <div className="bubble">
                  <div className="meta"><strong>{mine ? "You" : m.from}</strong> · {m.kind} · {fmt(m.createdAt)} · <span className="mono">{m.id}</span></div>
                  {m.permission ? <PermissionAsk m={m} me={me} onDone={() => thread.reload()} onOpenBrowser={mayTerminal && agent?.daemon?.browser ? () => setMode("browser") : undefined} /> : <Body text={m.text} onPath={mayTerminal ? showFile : undefined} />}
                  <Attachments list={m.attachments} />
                  {m.links.length > 0 && <p className="links">{m.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer">{l}</a>)}</p>}
                </div>
              </div>
            );
          })}
          {waiting && (() => { const p = turns[turns.length - 1]!.progress; return (
            <div className="turn theirs working" id="console-working"><Avatar name={name} kind="agent" size={24} /><div className="bubble">
              {p?.text && <Body text={p.text} />}
              <span className="line"><span className="dots"><i /><i /><i /></span> {p?.step ? <span className="mono step">{p.step}</span> : <span>{name} is working on it</span>}{pageWords && <span className="faint"> · in the browser: {pageWords}</span>}</span>
            </div></div>); })()}
          <div ref={endRef} />
        </div>
        {agent && mayTerminal && signedOut ? <SignInCard agent={agent} onChanged={() => roster.reload()} /> : <div className={`ch-console-input ${dragging ? "dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
          <AttachChips list={files} onRemove={removeFile} />
          <textarea id="console-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={coarse() ? (kind === "question" ? `Ask ${name}…` : `Tell ${name} what to do…`) : kind === "question" ? `Ask ${name}… (Enter sends, Shift+Enter for a new line; paste or drop a screenshot)` : `Tell ${name} what to do… (Enter sends)`} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !coarse()) { e.preventDefault(); send(); } }} onPaste={(e) => { const fs = e.clipboardData?.files; if (fs && fs.length) { e.preventDefault(); addFiles(fs); } }} />
          <div className="row-inline">
            <input ref={picker} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
            <button className="iconbtn" id="console-attach" onClick={() => picker.current?.click()} title="Attach a file: an image, a PDF or text (or paste or drop one)" disabled={!project}><Icon name="plus" size={16} /></button>
            {speechAvailable() && <button className={`iconbtn ${listening ? "listening" : ""}`} onClick={toggleMic} title={listening ? "Stop listening" : "Dictate"} aria-pressed={listening}><Icon name="mic" size={16} /></button>}
            <button className="btn" onClick={send} disabled={(!text.trim() && !files.length) || !project || sending || uploading > 0}><Icon name="send" size={14} />{uploading > 0 ? "Uploading…" : kind === "question" ? "Ask" : "Direct"}</button>
          </div>
        </div>}
        </>}
        {mode === "desk" && agent && <DeskPane agentId={agent.id} agentName={name} online={!!agent.daemon?.desk} openPath={openPath} onOpened={() => setOpenPath(null)} />}
        {mode === "artifacts" && agent && <ArtifactsPane agentId={agent.id} agentName={name} />}
        {mode === "browser" && agent && <BrowserPane agentId={agent.id} agentName={name} online={!!agent.daemon?.browser} />}
        {mode === "terminal" && agent && <TerminalPane agentId={agent.id} agentName={name} auth={agent.auth} />}
        {err && <p className="err">{err}</p>}
      </section>
    </>
  );
}

/** An answer's text: paragraphs kept, fenced code shown as code; a desk path (in/…, out/… or work/…) opens on Files when the person may see it. */
function Body({ text, onPath }: { text: string; onPath?: (p: string) => void }) {
  const parts = text.split(/```[a-z]*\n?/);
  return <div className="body">{parts.map((p, i) => i % 2 === 1 ? <pre key={i}>{p.replace(/\n$/, "")}</pre> : <span key={i}>{onPath ? linkPaths(p, onPath) : p}</span>)}</div>;
}
const PATH_RE = /(?<![\w/])((?:in|out|work|desk)\/[\w][\w./-]*)/g;
function linkPaths(text: string, onPath: (p: string) => void) {
  const out: React.ReactNode[] = []; let last = 0; let m: RegExpExecArray | null;
  const re = new RegExp(PATH_RE.source, "g");
  while ((m = re.exec(text))) {
    const p = m[1]!.replace(/[.,:;)]+$/, "");
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<button key={m.index} className="link path" onClick={() => onPath(p)} title="Open on Files">{p}</button>);
    last = m.index + p.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
