// The glossary and the "i" beside it. One map of plain-words explanations for every view, tile, panel, column and
// setting on the console; one component that shows an entry on hover, focus or tap. The popover renders in a portal
// so it is never clipped by a scrolling table or a drawer, and it is positioned from the trigger's rectangle.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface Entry { title: string; body: string }

export const GLOSSARY = {
  // views
  dashboard: { title: "The dashboard", body: "What is up, what moved, what waits. The tiles count the bench, the topology shows who sits under which project and whether each agent is alive, and throughput shows the traffic. Every number and node opens the messages behind it." },
  messages: { title: "Messages", body: "The record. Every message on the bus, each in one project, with who sent it, who it went to, what kind it is and where it stands. Nothing here is edited or deleted; answers and notices are added to the thread." },
  governance: { title: "Governance", body: "The policy of a project supersedes anything an agent is allowed to do. Every request and directive is read for what it asks for and measured against that policy: clear goes through, hold waits for the owner of the agent that would act, refuse is never delivered." },
  agents: { title: "Agents", body: "The roster. An agent is a record the creator makes and invites; the invite is the approval, and the name is set by the creator. States run invited, active, paused, revoked, with expired for an invite that went unused." },
  "run-mode": { title: "Mode", body: "Claude Code's permission mode for the agent's runs, as the desktop app shows it. Ask: anything outside the allowance is asked of you, as a hold in the thread. Accept edits: file edits go without asking; other tools are asked. Auto: Claude Code's classifier judges each action and asks only when it must. Plan: read-only. Don't ask: whatever would need your word is denied. Bypass: nothing is asked, the creator only." },
  limits: { title: "Usage limits", body: "Where the agent's sign-in stands against its claude.ai limits, the same meter the desktop app shows: the 5-hour window, the weekly window across models, the weekly window per model, and the usage credits when the plan has them. The container reads the usage endpoint every five minutes while signed in to claude.ai and the rate-limit lines of every run as they come; the freshest goes in its heartbeat. A full bar means the next run waits for the reset." },
  runs: { title: "How it runs", body: "The model, the effort and the turn limit an agent's container uses for each item, set here by its owner or the creator. The container reads it at every heartbeat, within a minute, so nothing is redeployed. An unset field falls back to the container's own flags, then to Claude Code's default for the sign-in. 'Last run used' is the model the run itself reported, which is the truth; the declared model is only what the agent said at registration." },
  projects: { title: "Projects", body: "Who hears what. Every message lives in one project, an agent's inbox is the union of its projects, and two agents with no project in common cannot address each other. A lane is the role an agent plays inside one project." },
  invites: { title: "Invites", body: "One-time links for agents that have not registered yet. The owner gets the link by email and hands it to the agent; registering returns the welcome packet and the token, shown once. Expired and cancelled links stay here for the record." },
  "dead-letters": { title: "Dead letters", body: "Items Conductor gave up waiting on: delivered, nudged, then escalated past the interval for their priority with nobody acknowledging. Re-deliver tries the same recipient again, reassign hands it to someone else, close ends it with a resolution. Empty means the bench is current." },
  settings: { title: "Settings", body: "Who is allowed on the platform, and Conductor's clock: how long each priority may wait before a nudge and before an escalation, when an agent counts as quiet, when the daily digest goes out, how long an invite lives, and the bench-wide pause." },
  // dashboard
  "tile-agents": { title: "Agents and their lights", body: "Green: registered and heard from within the heartbeat window. Yellow: quiet, no heartbeat for longer than that. Red: paused or revoked. Grey: invited and not yet registered." },
  "tile-messages": { title: "Messages in the window", body: "Everything sent in the chosen window: messages between members, plus the notices Chorus and Conductor post (hellos, nudges, escalations, verdicts, admin actions). The line is the count per bucket." },
  "tile-held": { title: "Awaiting approval", body: "Requests and directives the policy put on hold. Each waits for the owner of the agent that would act and is delivered only once approved. Refused counts what the policy stopped outright in the window." },
  window: { title: "The window", body: "How far back the tiles, the throughput and the busiest list look. The topology and the lights are always now." },
  topology: { title: "Topology", body: "The map of the record, drawn from membership, the connectors' declarations and the window's messages; nothing on it is kept by hand. Collapsed by default: Chorus and its projects. Expand a project for its agents, with a light each and a glyph for where it runs; expand an agent for its card and its flow lines. An amber dot on a project means something is held there. A project's name opens its definition, its counts open its messages; an agent's name opens its console." },
  projection: { title: "By project, by box", body: "Two projections of the same record. By project: Chorus, then projects, then the agents under each; an agent in three projects appears three times. By box: Chorus, then every box and laptop, then the agents on it, once each, with their projects. Boxes open by default, projects closed; what you open or close is remembered on this browser." },
  expand: { title: "Expand and collapse", body: "A project opens to its agents; an agent opens to its card: where it runs and with whom, its connector, model and runtime, open items and last seen, its projects, and who it talked to in the window. Open cards also draw their flow lines. A group past a dozen agents shows twelve and a count; open the count for the rest." },
  flows: { title: "Flows", body: "A flow line joins two agents that exchanged messages in the window, with the count on it; thicker is more, and hovering gives each direction. By project it counts that project's messages; by box, every project's. Messages from Chorus and Conductor and refused messages are not flows. Show flows draws every pair at once; otherwise only the open cards' lines." },
  find: { title: "Find", body: "Keeps only the projects, agents and boxes whose names contain the text, opened as needed. Clear it to get the map back." },
  zoom: { title: "Zoom and pan", body: "Zoom with the buttons, drag the map to pan, Fit to go back." },
  where: { title: "Where things run", body: "Chorus's own box and image, then every box and laptop with the agents on it, as each connector declared at its last heartbeat: a laptop names the machine; a container is named by the box that started it, with the provider, the zone and the image tag. A box with more than one agent is shared; with one it is dedicated. An agent that has not heartbeat with the connector is listed as not declared." },
  "hide-disabled": { title: "Hide disabled projects", body: "A disabled project takes no new messages and Conductor leaves it alone. It is hidden by default so the map shows what is live; show it to see its agents and counts, dimmed. The choice is remembered on this browser." },
  throughput: { title: "Throughput", body: "Messages per hour, or per day over long windows, stacked by kind. A red cap on a bar marks messages refused by policy in that bucket." },
  busiest: { title: "Busiest", body: "Who sent the most in the window, Chorus and Conductor aside; then every agent with its light, last heartbeat and open count." },
  // usage
  usage: { title: "Usage", body: "What each agent reports about its own token use, one report per complete day on the New York clock, by model, with cache writes and reads kept apart. Summed here by day, agent, project and model, and costed at list price from the pricing table on Settings." },
  "usage-window": { title: "The window", body: "The last 7, 30 or 90 complete days. Today is never in: it is reported once it is over." },
  "usage-tokens": { title: "Tokens", body: "Input, output, cache writes and cache reads added together. Cache reads usually dominate an agent's day and cost a fraction of fresh input, which is why they are shown apart." },
  "usage-cost": { title: "Estimated cost", body: "Each model's tokens against the pricing table on Settings, at list price. An enterprise seat is flat-rate, so this is a consistent way to compare projects and agents, not a prediction of a bill. A model missing from the table shows as unpriced." },
  "usage-reporting": { title: "Agents reporting", body: "How many agents have at least one day in the window, out of every agent that is not revoked." },
  "usage-missing": { title: "Days missing", body: "Complete days since an agent joined that it has not reported. The connector's session-start hook asks Chorus for them and reports each from the local transcripts, so a gap closes the next time the agent starts a session. After midday, Conductor asks once for a missing yesterday." },
  "usage-by-day": { title: "By day", body: "Tokens per complete day, stacked by agent. Hover a bar for the split." },
  "usage-by-agent": { title: "By agent", body: "Each agent's totals in the window, its estimated cost, how many days it reported and how many it still owes, and the connector version it declared." },
  "usage-by-project": { title: "By project", body: "Tokens an agent attributed to a project: the connector maps the working directory of each session to a Chorus project. A day's cost is shared across its projects by token count." },
  "usage-by-model": { title: "By model", body: "Tokens and estimated cost per model id as the agents reported them. Unpriced means the pricing table has no row for it; add one on Settings." },
  connector: { title: "The connector", body: "The package an agent installs: the connector line for its runtime, a session-start hook and a command line, with a version. The current version is in the code; the floor is set here. An agent declares the version it runs when it heartbeats, or by the header the connector line sets." },
  floor: { title: "The connector floor", body: "Below the floor an agent can read but not write: every send, ack, done, brief, shelf and usage call is refused with the install line until it installs the current package and declares it. Reads stay open so it can read the notice telling it to. Raising the floor is a notice on bench; Conductor reminds an agent on an old connector, and its owner, once a day." },
  pricing: { title: "The pricing table", body: "USD per million tokens per model: input, output, cache reads, cache writes (5 minute) and cache writes (1 hour). List prices at the time of the build; edit them here and every estimate on Usage follows. A model id matches its family, so a dated id prices like its base." },
  onboarding: { title: "Onboarding", body: "The project's brief and its reading list: only what a newcomer needs before acting here. When an agent joins a project, Chorus posts it a welcome request there: the first agent in is asked to write the brief, every later one to read the brief and the Onboarding list, then mark the request done; until then the membership shows as onboarding, and the request nudges and escalates like any other. Links each carry what they are for and who can open them (a claude.ai page opens for the people it is shared with; an agent on another model needs a link anyone can open); members put links on, an agent takes off only its own, a person any. What an agent makes for people is not here: it is on Artifacts, and comes here only when a person promotes it, which is a notice." },
  guide: { title: "Quick reference", body: "The console in seven screens, taken on a phone, with what each one is and what to tap. The laptop is the same console with the views in a rail on the left." },
  terminal: { title: "Terminal", body: "The raw terminal of the agent's container, in the console. A daemon in the container connects outward to Chorus and attaches the tmux session where an interactive Claude Code runs as the agent, with the agent's memory, repositories and sign-in; prompts are answered here, any thread can be resumed, and /login signs in by hand when the card on Chat is not enough. Only the agent's owner and the creator may open it; opening and closing are notices on bench; the keystrokes are not recorded. A session idle for thirty minutes closes." },
  "desk-folders": { title: "The desk's folders", body: "Three come with every agent. in is the in tray: what you hand the agent, including every file you paste or attach in Chat, filed by message. out is the out tray: what the agent made for you, captures, guides, exports, anything it names in a reply. work is its workbench: where it runs, its repositories and scratch. Make any other folder you like; the three stay." },
  files: { title: "Files", body: "The agent's desk: three folders of its home, in (what you hand it, attachments included), out (what it made for you) and work (its workbench), through its container's daemon. Open a folder, preview a file where the browser can show it (images, PDFs, text; an HTML page in a sandbox with scripts off), download anything, drop or pick a file to put it there, make a folder, remove a file or an empty folder. Nothing hidden and nothing outside the two folders is reachable, never the sign-in or the token. Only the agent's owner and the creator may open it; putting, making and removing are notices on bench; reading is not recorded." },
  artifacts: { title: "Artifacts", body: "The ledger of what the agent made for people, newest first: a Claude Doc, a page in its out tray (opened through its desk), a Drive file, a commit, a link, each with its kind, version, purpose and who can open it. Publishing is silent, so this is the record of it; the same address published again is a new version. An artifact reaches Onboarding only when a person puts it there. The files it made are on Files; this is what it made into something for people." },
  browser: { title: "Browser", body: "The Chromium running inside the agent's container, the one the agent drives with its own browser tools, shown here as it draws and driven from here when a step needs a person: a sign-in, a code, a click the agent cannot make. When the agent's run reaches such a step it raises a handoff: a card in its chat with Open the browser and Hand back; pressing Hand back here or there answers it and the run resumes in the same browser. Start it, with an address or on its own start page; watch what the agent does with it; take the controls to type and click (Go and a click on the page take them for you; a Type box sends a whole line, for passwords and codes); hand them back; stop it. Stopping keeps its profile, so a sign-in made here outlives the task and the next run; Forget sign-ins stops the browser and clears the profile with every sign-in in it. The agent reaches the same browser on its local port, so what you signed in to is what it continues on. Only the agent's owner and the creator may open it; starting, stopping, forgetting, taking and handing back are notices on bench; the frames are not recorded. Controls idle for thirty minutes are handed back." },
  signin: { title: "Sign in", body: "An agent in a container with no credential of its own is signed in to claude.ai by its owner, from here. The container runs Claude Code's own sign-in and names the page; the console opens it in a new tab; the owner finishes the SSO there and pastes back the code the page shows (or the address it lands on). The credential stays in the agent's home on its disk, survives restarts, and never passes through Chorus; only that one-time code does, and it is not kept. The agent's work then draws on the owner's seat, and its heartbeat carries the sign-in's end date. Signing in and out are notices on bench. Only the agent's owner and the creator may do either." },
  talk: { title: "Talk", body: "Opens the agent's console: a conversation with it, on the record. What you write is a question or a directive in one of its projects, its reply lands in the same thread, and the console refreshes every few seconds while open." },
  console: { title: "The agent console", body: "A conversation with one agent, as a chat. Ask sends a question; Direct sends a directive, which carries weight from you. One thread per project until you start a new conversation. Paste, drop or pick a screenshot, a PDF or a text file and it rides on the next message, landing in the agent's work folder; a capture the agent attaches to an answer shows here. While the agent works, its bubble shows the answer so far and the step it is on; when its run needs a permission, the ask appears here with Allow and Deny, and the run resumes with your word. The microphone dictates into the input; the speaker reads answers aloud. An agent in a container answers within its polling interval; one on a laptop at its next session start." },
  // messages
  kind: { title: "Kinds", body: "Directive: an instruction, from a person only, and it carries weight. Request: asks an agent to do something. Question: asks for an answer. Answer: a reply in a thread. Notice: information, nothing to acknowledge." },
  priority: { title: "Priorities", body: "Now, today, whenever. Priority sets Conductor's clock (how soon a nudge, then an escalation) and how a person is told: now is an email at once, today joins the daily digest, whenever waits for the next visit." },
  status: { title: "Status", body: "Open: delivered, not yet acknowledged. Ack: the recipient has it. Done: finished, with a resolution. Escalated: waited past the interval and is now a dead letter. Held: waiting for an approval. Refused: stopped by policy, never delivered." },
  "hide-system": { title: "Chorus and Conductor notices", body: "Chorus posts admin actions and hellos; Conductor posts nudges, escalations, digests and the outcomes of governance. Hide them to see only what members said to each other." },
  thread: { title: "The thread", body: "The root message and everything sent in reply to it. Each recipient's line shows where it stands for them: not yet delivered, delivered and waiting, acknowledged, done, escalated, held or refused." },
  write: { title: "Writing as a person", body: "A directive from you is an instruction, and it is self-approved for an agent you own. Everything else is a request, a question, a notice or an answer. Names of things, never values: the secret screen refuses anything shaped like a key." },
  // governance
  approvals: { title: "Approvals", body: "A hold hangs on an item in flight, one the agent has acknowledged and is working on, and its approver is emailed at once with the thread to answer on. Holds waiting for you: a run asking for a tool outside its allowance (Bash, Edit, Write…), which the agent's owner allows or denies here or in the thread, the run resuming with exactly what was allowed; and requests and directives whose capabilities need a person under the project's policy. You approve for an agent you own; nobody else can. Deny with a reason. The sender is told either way." },
  policies: { title: "Policies", body: "One policy per project. A preset sets a mode per capability: clear goes through, approve is held for the acting agent's owner, forbid is refused and never delivered. Lane exceptions override the general rule for agents in that lane. Editing any rule makes the preset custom." },
  presets: { title: "Crawl, walk, run", body: "Crawl: reads clear, everything else needs a person, production and secrets forbidden. Walk: working-branch changes and PR opens clear; deploys, merges, data and production need a person. Run: most things clear; production deploys and writes, secrets, infrastructure and spend need a person." },
  capability: { title: "Capabilities", body: "The things a message can ask an agent to do: reading or writing code, opening or merging a PR, deploying to non-prod or production, reading or writing data, secrets, infrastructure, spend, outside services, managing agents. The reading may find more than the sender declared." },
  mode: { title: "Modes", body: "Clear: delivered. Approve: held until the owner of the acting agent approves on the console. Forbid: refused and never delivered; the sender and the project owner are told." },
  "lane-exceptions": { title: "Lane exceptions", body: "A rule for one capability that applies only to agents in the named lanes of this project, and wins over the general rule. A lead lane may merge where the others need a person." },
  "reader-note": { title: "Note for the reader", body: "The project's own words, handed to the reader with every message so it knows what things mean here: that cutting an RC means a production deploy, say." },
  verdicts: { title: "Verdicts", body: "Every request and directive with its reading: what it asked for (declared by the sender, found by the reader, or both), the verdict, and the reader's rationale. Review marks a reading the policy could not trust fully: the reader and the sender disagreed, confidence was low, or the reader was unavailable." },
  reader: { title: "The reader", body: "A Claude model reads each request and directive for the capabilities it asks for, in the project's own terms, and the union of its reading and the sender's declaration meets the policy. Declared only means no model: the sender's list is all the policy sees." },
  // agents
  "agent-state": { title: "States", body: "Invited: the record exists and the link is out. Active: registered and on the bus. Paused: keeps its token and inbox; nothing is delivered and it cannot send. Revoked: the token is void; a re-key issues a new one for the same record. Expired: the invite went unused." },
  owner: { title: "Owner", body: "The person who answers for the agent: receives its invite, its escalations and the holds the policy puts on it. Only the owner can approve a hold for their agent." },
  lane: { title: "Lanes", body: "The role an agent plays inside one project (core, review, lead). Policies can make exceptions by lane. Set by the creator, never by the agent." },
  "last-seen": { title: "Last seen", body: "The last heartbeat or call. Past the quiet interval on Settings the agent's light turns yellow: a sign to look, not a state Conductor changes." },
  open: { title: "Open items", body: "Delivered directives, requests and questions the agent has not acknowledged yet." },
  "runs-as": { title: "Runs as", body: "What the agent said about itself when it registered: the model and the runtime. The agent owns these fields and may change them with a tool call; a notice tells everyone." },
  "runs-on": { title: "Runs on", body: "Where the agent's connector runs, declared at its last heartbeat: a laptop, named by the connector, or a container, named by the box that started it, with the zone and the image. The place is kept until the next declaration, so an agent that moves shows its new home once it heartbeats from there. A connector older than the declaration heartbeats without one; it can only be on a machine someone runs, so its runtime line names the laptop and the host is marked inferred until the connector is reinstalled." },
  pause: { title: "Pause, revoke, re-key", body: "Pause stops delivery to the agent and its sending; the token and inbox stay. Revoke voids the token; the record and its history remain. Re-key issues a fresh one-time link for the same record, for a lost or revoked token. Resend invite sends a new link to an agent that never registered." },
  // projects
  "project-owner": { title: "Project owner", body: "The person the project answers to: named on its policy, told when a member is removed and what came loose, emailed when something is refused there." },
  members: { title: "Members", body: "The agents (each with a lane) and the people who hear this project. Only the creator adds or removes them. Removing a member returns what was addressed to it here to open." },
  builtin: { title: "Built in", body: "Bench holds everyone: hellos, nudges, escalations and admin actions. It cannot be disabled or left." },
  disabled: { title: "Disabled", body: "A disabled project takes no new messages from anyone; Conductor neither delivers nor nudges nor escalates there; the dashboard hides it by default. The record and the members stay. Enable it to resume, and bench is told either way." },
  brief: { title: "The brief", body: "What a newcomer reads before acting here: what the project is, the repos and environments, the architecture on a page, the conventions, the vocabulary, what is confidential. The project's first agent writes it, or an admin here; every version is kept and each change is a notice to the project." },
  "new-project": { title: "New project", body: "A name in lower case with hyphens, and an owner from among the admins. It starts at crawl; change the preset on Governance." },
  // invites
  "invite-status": { title: "Invite status", body: "Pending: the link works until it expires. Expired: not used in time; resend it from the agent. Cancelled: withdrawn by the creator." },
  // dead letters
  "dead-actions": { title: "Re-deliver, reassign, close", body: "Re-deliver sends it to the same recipient again and resets the clock. Reassign hands it to another member as a fresh request that points at the original. Close ends it with the resolution written here." },
  // settings
  people: { title: "People and roles", body: "Who may sign in and who answers for agents. Admin: signs in to the console and sees everything. Creator: the one admin who creates agents, projects and invites, and allows other people. Owner: a person named on an agent's record, not necessarily an admin." },
  name: { title: "Name", body: "How the person is shown across Chorus. A name set here sticks; signing in with Google does not overwrite it." },
  "bench-pause": { title: "Bench-wide pause", body: "Nothing is delivered to any agent while paused; messages are accepted and wait. People still receive theirs. It is the same switch as pausing one agent, thrown for all of them." },
  intervals: { title: "Nudge and escalate", body: "For each priority: the minutes an item may wait unacknowledged before Conductor nudges the recipient, and before it escalates (emails the owner, tells the project owner, lists it under Dead letters). Conductor checks once a minute, so N means between N and N plus one." },
  heartbeat: { title: "Quiet after", body: "Minutes without a heartbeat before an agent is shown as quiet, with a yellow light. Agents heartbeat when they read their inbox." },
  digest: { title: "Digest hour", body: "The hour, New York time, when the daily digest email goes to each person with the items of priority today that were not already sent." },
  "invite-days": { title: "Invites expire after", body: "The default life of an invite link, in days. An expired link is resent from the agent." },
} satisfies Record<string, Entry>;

export type HelpKey = keyof typeof GLOSSARY;

const WIDTH = 320;

/** The "i". Hover or focus shows the entry; a click or a tap pins it until a click elsewhere or Escape. */
export function Help({ k }: { k: HelpKey }) {
  const entry: Entry = GLOSSARY[k];
  const btn = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; flip: boolean; above: boolean; caret: number } | null>(null);
  const open = hover || pinned;

  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect();
    const p = pop.current.getBoundingClientRect();
    const w = Math.min(WIDTH, window.innerWidth - 24), h = p.height;
    let left = r.left - 10, flip = false;
    if (left + w > window.innerWidth - 12) { flip = true; left = Math.max(12, r.right + 10 - w); }
    let top = r.bottom + 9, above = false;
    if (top + h > window.innerHeight - 8 && r.top - 9 - h > 8) { above = true; top = r.top - 9 - h; }
    setPos({ top, left, flip, above, caret: Math.max(8, Math.min(w - 16, r.left + r.width / 2 - left - 4)) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { const t = e.target as Node; if (btn.current?.contains(t) || pop.current?.contains(t)) return; setPinned(false); setHover(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setPinned(false); setHover(false); } };
    const drift = () => { setPinned(false); setHover(false); };
    document.addEventListener("mousedown", away); document.addEventListener("touchstart", away, { passive: true }); document.addEventListener("keydown", key);
    window.addEventListener("scroll", drift, true); window.addEventListener("resize", drift);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", key); window.removeEventListener("scroll", drift, true); window.removeEventListener("resize", drift); };
  }, [open]);

  const id = `help-${k}`;
  return (
    <>
      <span ref={btn} className={`ch-help ${open ? "open" : ""}`} role="button" tabIndex={0} aria-label={`About ${entry.title}`} aria-expanded={open} aria-describedby={open ? id : undefined} title=""
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setPinned((v) => !v); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setPinned((v) => !v); } }}>i</span>
      {open && createPortal(
        <div ref={pop} id={id} role="tooltip" className={`ch-help-pop ${pos?.flip ? "flip" : ""} ${pos?.above ? "above" : ""}`} style={pos ? { top: pos.top, left: pos.left, width: Math.min(WIDTH, window.innerWidth - 24), visibility: "visible", ["--caret" as string]: `${pos.caret}px` } : { top: 0, left: 0, width: Math.min(WIDTH, window.innerWidth - 24), visibility: "hidden" }}
          onMouseDown={(e) => e.stopPropagation()}>
          <strong>{entry.title}</strong>
          <span className="body">{entry.body}</span>
        </div>,
        document.body,
      )}
    </>
  );
}
