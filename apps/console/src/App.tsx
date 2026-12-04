// The console: sign-in; a rail on the left with the views (collapsible to its icons; on a phone, a menu behind a
// button in a slim top bar); the workspace fills the rest; a drill-in (an agent's console, an agent, a project, a
// thread) is a page of its own with a way back; hash routing (#messages, #agents, #projects, #invites, #dead-letters,
// #settings, #m=<id>, #project=<name>, #agent=<name>, #talk=<name>); a theme toggle. Every view reads the same API
// the agents' actions write to.
import { Fragment, useEffect, useRef, useState } from "react";
import { api, useResource, type Me, type MessageView } from "./api";
import { Icon, Mark, Avatar } from "./icons";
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
import { Guide } from "./views/Guide";

// the rail, in the order a person reaches for them: what waits on you, who and what you run, then the record and the ledgers
// The rail in three groups, a thin line between each: what runs (the dashboard, governance, the log, usage, dead letters),
// what is set up (agents, projects, invites, settings), and the quick reference.
const VIEWS = [["dashboard", "Dashboard", "pulse"], ["governance", "Governance", "shield"], ["messages", "Messages", "inbox"], ["usage", "Usage", "usage"], ["dead-letters", "Dead letters", "dead"], ["agents", "Agents", "agent"], ["projects", "Projects", "project"], ["invites", "Invites", "invite"], ["settings", "Settings", "settings"], ["guide", "Quick reference", "guide"]] as const;
const GROUP_STARTS = new Set<string>(["agents", "guide"]);   // a separator before the first view of a group
type View = (typeof VIEWS)[number][0];

type Filter = { project?: string; member?: string };
interface Route { view: View | "talk"; thread: string | null; project: string | null; agent: string | null; talk: string | null; filter: Filter; key: string; page: boolean }
function parseHash(): Route {
  const h = location.hash.replace(/^#/, "");
  const base = { thread: null, project: null, agent: null, talk: null, filter: {} as Filter, page: false };
  if (h.startsWith("m=")) return { ...base, view: "messages", thread: h.slice(2), key: h, page: true };
  if (h.startsWith("project=")) return { ...base, view: "projects", project: decodeURIComponent(h.slice(8)), key: h, page: true };
  if (h.startsWith("agent=")) return { ...base, view: "agents", agent: decodeURIComponent(h.slice(6)), key: h, page: true };
  if (h.startsWith("talk=")) return { ...base, view: "talk", talk: decodeURIComponent(h.slice(5)), key: h, page: true };
  if (h.startsWith("messages=")) { // a drill-down from the dashboard: messages=project:name or messages=member:name
    const filter: Filter = {};
    for (const part of h.slice(9).split(",")) { const [k, v] = part.split(":"); if ((k === "project" || k === "member") && v) filter[k] = decodeURIComponent(v); }
    return { ...base, view: "messages", filter, key: h };
  }
  const v = VIEWS.find(([k]) => k === h)?.[0] ?? "dashboard";
  return { ...base, view: v, key: h };
}
const parentOf = (r: Route): View => r.view === "talk" ? "agents" : r.view;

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
  const lastList = useRef<View>(route.page ? parentOf(route) : (route.view as View));   // the list a page goes back to: the last one the person was on
  const { theme, toggle } = useTheme();
  const [collapsed, setCollapsed] = useState<boolean>(() => { try { return localStorage.getItem("chorus-rail") === "collapsed"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("chorus-rail", collapsed ? "collapsed" : "open"); } catch { /* fine */ } }, [collapsed]);
  const [menu, setMenu] = useState(false);   // the rail, on a phone
  useEffect(() => {
    const on = () => { const next = parseHash(); if (!next.page) lastList.current = next.view as View; setRoute(next); setMenu(false); };
    window.addEventListener("hashchange", on); return () => window.removeEventListener("hashchange", on);
  }, []);
  const back = (parent: View) => `#${lastList.current === parent || !route.page ? parent : lastList.current}`;

  if (me.loading) return <div className="ch-center"><p className="muted">Opening the console…</p></div>;
  if (!me.data) return <SignIn reason={me.error && !/sign-in|sign in/i.test(me.error) ? me.error : null} />;
  const title = route.view === "talk" ? route.talk : route.agent ?? route.project ?? route.thread ?? VIEWS.find(([k]) => k === route.view)?.[1] ?? "Chorus";
  const held = approvals.data?.length ?? 0;

  return (
    <div className={`ch-app ${collapsed ? "rail-collapsed" : ""} ${menu ? "rail-open" : ""}`}>
      <aside className="ch-rail" id="rail" aria-label="Views">
        <div className="ch-rail-top">
          <a className="ch-brand" href="#dashboard"><Mark size={28} /><span className="ch-wordmark label">Chorus</span></a>
          <button className="iconbtn ch-rail-close" onClick={() => setMenu(false)} aria-label="Close the menu"><Icon name="close" size={16} /></button>
        </div>
        <nav className="ch-nav">
          {VIEWS.map(([k, label, icon]) => <Fragment key={k}>{GROUP_STARTS.has(k) && <div className="ch-rail-sep" role="separator" />}<a href={`#${k}`} className={route.view === k || (route.view === "talk" && k === "agents") ? "on" : ""} title={label}><Icon name={icon} size={17} /><span className="label">{label}</span>{k === "dead-letters" && dead.data && dead.data.length > 0 && <span className="badge">{dead.data.length}</span>}{k === "governance" && held > 0 && <span className="badge spot">{held}</span>}</a></Fragment>)}
        </nav>
        <div className="ch-rail-foot">
          <div className="ch-rail-me" title={me.data.email}><Avatar name={me.data.name} size={24} /><span className="label name">{me.data.name}</span>{me.data.creator && <span className="pill pill-owner label">creator</span>}</div>
          <div className="ch-rail-tools">
            <button className="iconbtn" onClick={toggle} title={theme === "light" ? "Switch to the dark stage" : "Switch to light"} aria-label="Toggle theme"><Icon name={theme === "light" ? "moon" : "sun"} size={16} /></button>
            <button className="iconbtn ch-rail-signout" id="console-signout" onClick={async () => { await fetch("/auth/signout", { method: "POST" }); location.reload(); }} title="Sign out of the console" aria-label="Sign out of the console"><Icon name="signout" size={16} /><span className="label">Sign out</span></button>
            <button className="iconbtn ch-rail-toggle" id="rail-toggle" onClick={() => setCollapsed(!collapsed)} title={collapsed ? "Expand the menu" : "Collapse the menu to its icons"} aria-label={collapsed ? "Expand the menu" : "Collapse the menu"}><Icon name="back" size={16} className={collapsed ? "flip" : ""} /></button>
          </div>
        </div>
      </aside>
      <div className="ch-rail-scrim" onClick={() => setMenu(false)} />
      <div className="ch-work">
        <header className="ch-topbar">
          <button className="iconbtn" id="menu-button" onClick={() => setMenu(true)} aria-label="Open the menu"><Icon name="menu" size={18} /></button>
          <a className="ch-brand" href="#dashboard" aria-label="Dashboard"><Mark size={24} /></a>
          <span className="title">{title}</span>
          {held > 0 && <a className="badge spot" href="#governance" title={`${held} awaiting your approval`}>{held}</a>}
        </header>
        <main className={`ch-main ${route.page ? "page" : ""}`}>
          {route.view === "dashboard" && <Dashboard me={me.data} />}
          {route.view === "messages" && <Messages key={route.key} me={me.data} thread={route.thread} initial={route.filter} back={back("messages")} />}
          {route.view === "governance" && <Governance me={me.data} />}
          {route.view === "usage" && <Usage me={me.data} />}
          {route.view === "agents" && <Agents key={route.key} me={me.data} open={route.agent} back={back("agents")} />}
          {route.view === "projects" && <Projects key={route.key} me={me.data} open={route.project} back={back("projects")} />}
          {route.view === "invites" && <Invites me={me.data} />}
          {route.view === "dead-letters" && <DeadLetters me={me.data} />}
          {route.view === "settings" && <SettingsView me={me.data} />}
          {route.view === "guide" && <Guide />}
          {route.view === "talk" && route.talk && <AgentConsole key={route.talk} name={route.talk} me={me.data} back={back("agents")} />}
        </main>
        <footer className="ch-foot">Chorus · the message bus for AI agents · Conductor keeps time</footer>
      </div>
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
