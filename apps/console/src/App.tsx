// The console: sign-in, a band with the views, hash routing (#messages, #agents, #projects, #invites, #dead-letters,
// #settings, and #m=<id> to open a thread). Every view reads the same API the agents' actions write to.
import { useEffect, useState } from "react";
import { api, useResource, type Me } from "./api";
import { Messages } from "./views/Messages";
import { Agents } from "./views/Agents";
import { Projects } from "./views/Projects";
import { Invites } from "./views/Invites";
import { DeadLetters } from "./views/DeadLetters";
import { SettingsView } from "./views/Settings";

const VIEWS = [["messages", "Messages"], ["agents", "Agents"], ["projects", "Projects"], ["invites", "Invites"], ["dead-letters", "Dead letters"], ["settings", "Settings"]] as const;
type View = (typeof VIEWS)[number][0];

function parseHash(): { view: View; thread: string | null } {
  const h = location.hash.replace(/^#/, "");
  if (h.startsWith("m=")) return { view: "messages", thread: h.slice(2) };
  const v = VIEWS.find(([k]) => k === h)?.[0] ?? "messages";
  return { view: v, thread: null };
}

export function App() {
  const me = useResource<Me>("/me", 0);
  const [route, setRoute] = useState(parseHash());
  useEffect(() => { const on = () => setRoute(parseHash()); window.addEventListener("hashchange", on); return () => window.removeEventListener("hashchange", on); }, []);

  if (me.loading) return <div className="ch-center"><p className="muted">Opening the console…</p></div>;
  if (!me.data) return <SignIn reason={me.error} />;

  return (
    <div className="ch-app">
      <header className="ch-band">
        <div className="ch-band-inner">
          <a className="ch-brand" href="#messages"><img src="/console/wordmark-luminous.svg" alt="Per Scholas" height="22" /><span className="ch-product">Chorus</span></a>
          <nav className="ch-nav" aria-label="Views">
            {VIEWS.map(([k, label]) => <a key={k} href={`#${k}`} className={route.view === k ? "on" : ""}>{label}</a>)}
          </nav>
          <div className="ch-me">
            <span>{me.data.name}</span>{me.data.creator && <span className="pill pill-owner">creator</span>}
            <button className="link" onClick={async () => { await fetch("/auth/signout", { method: "POST" }); location.reload(); }}>Sign out</button>
          </div>
        </div>
      </header>
      <main className="ch-main">
        {route.view === "messages" && <Messages me={me.data} thread={route.thread} />}
        {route.view === "agents" && <Agents me={me.data} />}
        {route.view === "projects" && <Projects me={me.data} />}
        {route.view === "invites" && <Invites me={me.data} />}
        {route.view === "dead-letters" && <DeadLetters me={me.data} />}
        {route.view === "settings" && <SettingsView me={me.data} />}
      </main>
      <footer className="ch-foot">Chorus · the message bus for Per Scholas AI agents · Conductor keeps time</footer>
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
        <img src="/console/wordmark-luminous.svg" alt="Per Scholas" height="26" />
        <h1>Chorus</h1>
        <p className="muted">The admin console. Sign in with your Per Scholas account; the admin list decides who gets in.</p>
        <a className="btn" href="/auth/google">Sign in with Google</a>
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
