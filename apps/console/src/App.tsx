// The console: sign-in, a band with the mark and the views, hash routing (#messages, #agents, #projects, #invites,
// #dead-letters, #settings, #m=<id> to open a thread, #project=<name> to open a project), a theme toggle. Every view reads the same API the agents'
// actions write to.
import { useEffect, useState } from "react";
import { api, useResource, type Me, type MessageView } from "./api";
import { Icon, Mark } from "./icons";
import { Messages } from "./views/Messages";
import { Agents } from "./views/Agents";
import { Projects } from "./views/Projects";
import { Invites } from "./views/Invites";
import { DeadLetters } from "./views/DeadLetters";
import { SettingsView } from "./views/Settings";
import { Governance } from "./views/Governance";
import { Dashboard } from "./views/Dashboard";
import { Usage } from "./views/Usage";
import { AgentConsole } from "./views/AgentConsole";

const VIEWS = [["dashboard", "Dashboard", "pulse"], ["messages", "Messages", "inbox"], ["governance", "Governance", "shield"], ["usage", "Usage", "usage"], ["agents", "Agents", "agent"], ["projects", "Projects", "project"], ["invites", "Invites", "invite"], ["dead-letters", "Dead letters", "dead"], ["settings", "Settings", "settings"]] as const;
type View = (typeof VIEWS)[number][0];

type Filter = { project?: string; member?: string };
function parseHash(): { view: View; thread: string | null; project: string | null; talk: string | null; filter: Filter; key: string } {
  const h = location.hash.replace(/^#/, "");
  if (h.startsWith("m=")) return { view: "messages", thread: h.slice(2), project: null, talk: null, filter: {}, key: h };
  if (h.startsWith("project=")) return { view: "projects", thread: null, project: decodeURIComponent(h.slice(8)), talk: null, filter: {}, key: h };
  if (h.startsWith("talk=")) return { view: "dashboard", thread: null, project: null, talk: decodeURIComponent(h.slice(5)), filter: {}, key: "dashboard" }; // the agent console over the dashboard
  if (h.startsWith("messages=")) { // a drill-down from the dashboard: messages=project:name or messages=member:name
    const filter: Filter = {};
    for (const part of h.slice(9).split(",")) { const [k, v] = part.split(":"); if ((k === "project" || k === "member") && v) filter[k] = decodeURIComponent(v); }
    return { view: "messages", thread: null, project: null, talk: null, filter, key: h };
  }
  const v = VIEWS.find(([k]) => k === h)?.[0] ?? "dashboard";
  return { view: v, thread: null, project: null, talk: null, filter: {}, key: h };
}

function useTheme() {
  const [theme, setTheme] = useState<"dark" | "light">(() => (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"));
  useEffect(() => {
    if (theme === "light") document.documentElement.setAttribute("data-theme", "light"); else document.documentElement.removeAttribute("data-theme");
    try { localStorage.setItem("chorus-theme", theme); } catch { /* fine without */ }
  }, [theme]);
  return { theme, toggle: () => setTheme(theme === "light" ? "dark" : "light") };
}

export function App() {
  const me = useResource<Me>("/me", 0);
  const dead = useResource<MessageView[]>(me.data ? "/dead-letters" : null, 60000);
  const approvals = useResource<MessageView[]>(me.data ? "/approvals" : null, 30000);
  const [route, setRoute] = useState(parseHash());
  const { theme, toggle } = useTheme();
  useEffect(() => { const on = () => setRoute(parseHash()); window.addEventListener("hashchange", on); return () => window.removeEventListener("hashchange", on); }, []);

  if (me.loading) return <div className="ch-center"><p className="muted">Opening the console…</p></div>;
  if (!me.data) return <SignIn reason={me.error && !/sign-in|sign in/i.test(me.error) ? me.error : null} />;

  return (
    <div className="ch-app">
      <header className="ch-band">
        <div className="ch-band-inner">
          <a className="ch-brand" href="#dashboard"><Mark size={30} /><span className="ch-wordmark">Chorus</span></a>
          <nav className="ch-nav" aria-label="Views">
            {VIEWS.map(([k, label, icon]) => <a key={k} href={`#${k}`} className={route.view === k ? "on" : ""} title={label}><Icon name={icon} size={16} /><span className="label">{label}</span>{k === "dead-letters" && dead.data && dead.data.length > 0 && <span className="badge">{dead.data.length}</span>}{k === "governance" && approvals.data && approvals.data.length > 0 && <span className="badge spot">{approvals.data.length}</span>}</a>)}
          </nav>
          <div className="ch-me">
            <span className="name">{me.data.name}</span>{me.data.creator && <span className="pill pill-owner">creator</span>}
            <button className="iconbtn" onClick={toggle} title={theme === "light" ? "Switch to the dark stage" : "Switch to light"} aria-label="Toggle theme"><Icon name={theme === "light" ? "moon" : "sun"} size={16} /></button>
            <button className="iconbtn" onClick={async () => { await fetch("/auth/signout", { method: "POST" }); location.reload(); }} title="Sign out" aria-label="Sign out"><Icon name="signout" size={16} /></button>
          </div>
        </div>
      </header>
      <main className="ch-main">
        {route.view === "dashboard" && <Dashboard me={me.data} />}
        {route.view === "messages" && <Messages key={route.key} me={me.data} thread={route.thread} initial={route.filter} />}
        {route.view === "governance" && <Governance me={me.data} />}
        {route.view === "usage" && <Usage me={me.data} />}
        {route.view === "agents" && <Agents me={me.data} />}
        {route.view === "projects" && <Projects key={route.key} me={me.data} open={route.project} />}
        {route.view === "invites" && <Invites me={me.data} />}
        {route.view === "dead-letters" && <DeadLetters me={me.data} />}
        {route.view === "settings" && <SettingsView me={me.data} />}
        {route.talk && <AgentConsole key={route.talk} name={route.talk} me={me.data} onClose={() => { location.hash = "dashboard"; }} />}
      </main>
      <footer className="ch-foot">Chorus · the message bus for AI agents · Conductor keeps time</footer>
    </div>
  );
}

function SignIn({ reason }: { reason: string | null }) {
  const [dev, setDev] = useState<{ email: string; mint: string }>({ email: "", mint: "" });
  const [err, setErr] = useState<string | null>(null);
  const isLocal = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  return (
    <div className="ch-center">
      <div className="ch-signin">
        <div className="brandrow"><Mark size={44} /><span className="ch-wordmark" style={{ fontSize: "1.6rem" }}>Chorus</span></div>
        <h1>The bench is listening.</h1>
        <p className="muted">The admin console. Sign in with Google; the admin list decides who gets in.</p>
        <a className="btn" href="/auth/google"><Icon name="arrow" size={16} />Sign in with Google</a>
        {reason && reason !== "Unauthorized" && <p className="err">{reason}</p>}
        {isLocal && (
          <form className="ch-dev" onSubmit={async (e) => { e.preventDefault(); setErr(null); const r = await fetch("/auth/dev/session", { method: "POST", headers: { "content-type": "application/json", "x-dev-mint": dev.mint }, body: JSON.stringify({ email: dev.email }) }); if (r.ok) location.reload(); else setErr(`mint refused (${r.status})`); }}>
            <p className="muted small">Local only: mint an admin session.</p>
            <input id="dev-email" placeholder="admin email" value={dev.email} onChange={(e) => setDev({ ...dev, email: e.target.value })} />
            <input id="dev-mint" placeholder="DEV_MINT_SECRET" type="password" value={dev.mint} onChange={(e) => setDev({ ...dev, mint: e.target.value })} />
            <button className="btn secondary" type="submit">Mint</button>
            {err && <p className="err">{err}</p>}
          </form>
        )}
      </div>
    </div>
  );
}

export { api };
