// The quick reference: the console in seven screens, as a phone shows them, with what each one is and what to tap.
// The same console on a laptop has the views in a rail on the left instead of behind the menu button; everything else
// is the same shape. The screens are the real ones, taken on a phone the day the shell went live.
import { Icon } from "../icons";
import { Help } from "../help";
import menu from "../guide/01-menu.jpg";
import dashboard from "../guide/02-dashboard.jpg";
import topology from "../guide/03-topology.jpg";
import chat from "../guide/04-chat.jpg";
import files from "../guide/05-files.jpg";
import browser from "../guide/06-browser.jpg";
import terminal from "../guide/07-terminal.jpg";

const STEPS: Array<{ src: string; title: string; icon: string; body: string[]; tap: string[] }> = [
  { src: menu, title: "The menu", icon: "menu", body: ["The button at the top left opens the views: Dashboard, Messages, Governance, Usage, Agents, Projects, Invites, Dead letters, Settings, and this page. Your name, the theme and Sign out sit at the bottom.", "On a laptop the same list is a rail on the left; the arrow at its foot folds it to icons."], tap: ["Tap a view to open it; the menu closes by itself.", "A number on Governance is how many approvals wait on you."] },
  { src: dashboard, title: "The dashboard, at a glance", icon: "pulse", body: ["Agents by light (alive, quiet, stopped), messages in the window, what awaits your approval, usage, dead letters. The window buttons choose how far back the tiles look.", "Every title, tile and column on the console carries an \"i\" that explains it in plain words."], tap: ["Tap a tile's number to open the messages behind it.", "Tap an agent's name anywhere to open its console."] },
  { src: topology, title: "Topology, and where things run", icon: "project", body: ["The map of the record: Chorus, its projects, and the agents under each, with a light per agent. Expand a project for its agents and an agent for its card. By box shows the same map by machine.", "Where things run lists Chorus's own box, the agents box with its containers, and the laptops."], tap: ["Tap a project's name for its definition, its counts for its messages.", "Pinch or use the buttons to zoom; Fit brings the map back."] },
  { src: chat, title: "An agent's console: Chat", icon: "thread", body: ["Back returns you to the list you came from. The pills say whether the agent is alive, its connector version, where it runs and, for a container, that it is signed in and until when.", "Chat is a conversation on the record: pick the project, choose Ask (a question) or Direct (an instruction that carries weight from you), write, send. The answer lands in the same thread; New conversation starts another."], tap: ["The + attaches a screenshot or a file; the microphone dictates; the speaker reads answers aloud.", "When the agent needs a permission, the ask appears here with Allow and Deny. Nothing runs on silence."] },
  { src: files, title: "Files", icon: "project", body: ["The agent's desk: two folders of its home. work is where it works and where your attachments land; desk is what it and you put down for each other.", "Images, PDFs and text preview in place; an HTML page shows in a sandbox; anything else downloads."], tap: ["Tap a folder to open it, a file to preview it.", "Put a file adds one to the open folder; New folder makes one; the x removes a file or an empty folder."] },
  { src: browser, title: "Browser", icon: "cloud", body: ["The agent's own browser, running inside its container. You see what it sees. When the agent needs you to sign in somewhere, this is where you do it, and it continues in the same browser afterwards.", "Stop clears the browser and every sign-in made in it."], tap: ["Type an address and Go. Take the controls to click and type (a tap on the page takes them too); Hand back when you are done.", "The Type box sends a whole line, for a password or a code."] },
  { src: terminal, title: "Terminal", icon: "plug", body: ["The raw terminal of the agent's container, with Claude Code running in it as the agent. For the rare time the chat is not enough: a prompt to answer by hand, a session to resume, /login when the Sign in card is not."], tap: ["Everything you type goes to the container; nothing is recorded but that you opened and closed it.", "Opening and closing are notices on bench, like every action on the console."] },
];

export function Guide() {
  return (
    <section className="ch-view ch-guide">
      <div className="ch-head">
        <div className="title"><p className="kicker"><Icon name="guide" size={14} />How to use the console</p><h1>Quick reference<Help k="guide" /></h1><p className="muted">The console in seven screens, as a phone shows them. On a laptop the views sit in a rail on the left instead of behind the menu button; everything else is the same.</p></div>
      </div>
      <ol className="ch-guide-steps">
        {STEPS.map((s, i) => (
          <li key={s.title} className="ch-guide-step">
            <figure><img src={s.src} alt={s.title} /></figure>
            <div className="text">
              <h2><span className="num">{i + 1}</span><Icon name={s.icon} size={16} />{s.title}</h2>
              {s.body.map((p, j) => <p key={j}>{p}</p>)}
              <ul>{s.tap.map((t, j) => <li key={j}>{t}</li>)}</ul>
            </div>
          </li>
        ))}
      </ol>
      <p className="muted small">A hold is how an agent asks before it acts: on Governance, in its chat, and in your email, with Allow and Deny. Every action anyone takes on the console is a notice on bench, so the audit record and the message record are one record.</p>
    </section>
  );
}
