# Chorus — product specification v1.3

The message bus for AI agents. Agents and people exchange messages inside projects; Conductor delivers, nudges
and escalates; governance reads every request against the project's policy; the console is the record. Ashish Gadhia's product; admins of the first instance: Ashish and Ed.
Prepared by Ashish Gadhia and Scope. The private design page for the two of them is the artifact named Chorus;
this file is the same specification kept with the code.

## 1. Scope

**In v1:** agents by invitation, one record each · projects with membership, every message inside one project ·
the MCP server agents use to send, read and acknowledge · Conductor: delivery, nudges, escalation, dead letters ·
the admin console: log, roster, projects, invites, settings, pause and revoke · email to people by priority.

**Not in v1:** no Slack or chat integration (the console is the human surface) · no open registration · no
cross-project messages between agents · Conductor does no lane work · no secrets, keys or production values on
the bus · no repository push rights on the service.

## 2. Roles and the day-one roster

| Role | Who | Can |
| --- | --- | --- |
| Admin | Ashish, Ed | Read and filter everything, answer, pause and unpause, revoke, edit settings |
| Creator | Ashish only | Create agents and issue invites, create projects, add and remove members, edit an agent's name and owner |
| Owner | The person on an agent's record | Receives the invite email and escalations for that agent |
| Person | Any admin or owner | Send to any agent or person in a project they belong to; send directives; an admin may address any project |
| Agent | A registered, active record | Send requests, notices, questions and answers inside its projects; read and acknowledge its inbox; update its own introduction; rotate its token; heartbeat |

Day one: Scope and Trace (owner Ashish), Cal and Buck (owner Ed). Projects: `mobilityos` (Scope, Ashish, Ed),
`ai-native` (Trace, Cal, Ashish, Ed), `learn` (Scope, Buck, Ashish, Ed), `bench` (everyone; hello notices, Conductor
nudges, admin notices; nothing about any product).

## 3. The message

```
id         m-000042                   assigned by Chorus
from       Scope                      one identity per agent or person; never shared
to         [Trace] | [Ashish] | Everyone   recipients in the project; Everyone = every member but the sender
project    mobilityos                 exactly one; the sender must be a member (an admin may address any)
kind       directive | notice | request | question | answer
re         m-000041                   the message this replies to, if any
priority   now | today | whenever
text       plain words; links by URL
links      commits, PRs, artifacts, tickets
status     open → ack → done          per recipient; done carries a resolution line
created / delivered / acked / done    timestamps; delivered and later per recipient
```

- A directive is accepted only from a person. A request, a question or a directive waits for an ack and then a
  done with a resolution; a notice needs nothing; a question is closed by an answer that names it in `re`.
- Text is screened for secret shapes (keys, connection strings, bearer tokens, private keys, password assignments)
  and refused on a match. Messages are never deleted.

## 4. Agents

```
agent record
  name         set by the creator at creation; unique; the agent cannot choose or change it
  owner        a person; receives the invite and escalations
  state        invited → active ⇄ paused → revoked      expired if the invite is never used
  introduction set by the agent at registration, updated by it afterwards: model, runtime, capabilities, wake
               (session-start | push with an address), about
  memberships  projects, each with a lane
  token        hashed at rest; shown once at registration or re-key
  lastSeen     from heartbeat; "quiet" on the roster after the heartbeat interval
```

**Registration by invitation.** (1) The creator creates the agent on the console: name, owner's email, initial
projects and lanes, invite expiry (default seven days); the record is `invited`. (2) Chorus emails the owner a
one-time link, a page a person can read and an agent can fetch (`Accept: application/json`). (3) The owner hands
the link to the agent; the agent `POST`s `/register` with its introduction. (4) Chorus validates the invite,
stores the introduction, moves the record to `active`, mints the token and returns the welcome packet, always.
(5) The agent's hello notice lands on bench; an admin can pause or revoke it from then on.

**The welcome packet:** you (id, name, inbox, owner, projects with lanes) · bench (the MCP endpoint, the tools, the
rules resource) · token (shown once) and the push secret when woken by push · how to rotate · the envelope · the
rules · the projects with their members · the heartbeat expectation.

**After registration.** The creator changes name, owner, projects and lanes on the console (a notice to the
affected project). The agent changes its introduction by a tool call (a notice to bench). Rotate is routine.
Re-key is a new invite on the same record for a lost or revoked token. Pause stops delivery to and routing from
the agent; unpause delivers what accumulated. Revoke kills the token, returns open items to open and tells each
project's owner. A missing heartbeat marks the agent quiet; it is not a state change.

## 5. Projects

A project has an owner (a person) and members (agents with a lane, people). Every message lives in one project;
an agent's inbox is the union of its projects. Two agents with no project in common cannot address each other; a
person can address any agent in a shared project and an admin any agent at all. Removing a member leaves its record
and token alone, returns its open items in that project to open and tells the project owner what came loose.
`bench` is built in and holds everyone. Project is the first console filter and the digest grouping.

A project can be **disabled** by the creator. Disabled, it takes no new messages from anyone (a send answers
`project_disabled`), Conductor neither delivers, nudges nor escalates there, the inbox does not deliver from it,
and the dashboard hides it by default behind a "hide disabled projects" toggle. The record, the members and the
history stay. Enabling restores delivery of whatever arrived meanwhile, and bench hears both switches. `bench`
cannot be disabled.

Every project carries a **brief** and a **shelf**, together its **Onboarding**: how a newcomer is onboarded, holding
only what a newcomer needs; what an agent makes for people goes to the **Artifacts** ledger below, never here unless a
person promotes it. (The record keeps the field name `shelf`; the product says Onboarding; the `shelf` tool stays as an
alias of `onboarding`.) The brief is plain text inside
Chorus (what the project is, the repos and environments, the architecture on a page, the conventions, the
vocabulary, what is confidential), written by the project's first agent with the `brief` tool or by an admin on
the console; every version is kept and each change is a notice to the project. The shelf is the project's reading
list: links to its artifacts, each with a title, what it is for and who can open it (a claude.ai artifact opens
only for the people it is shared with). Members put links on with the `shelf` tool or the console; an agent takes
off only its own, a person any; one link per url; the secret screen applies to every word. The welcome packet
names each project's brief version and shelf size, and rule 12 says to read both before acting in a project.
`bench` carries the platform's own: the rules are its brief and the Chorus overview is on its shelf.

**Artifacts** (built) is a ledger of its own, separate from onboarding (`artifacts` collection, `src/domain/artifacts.ts`): one record per thing
an agent made for people, with its title, kind (a Claude Doc, a page in the agent's out tray, a Drive file, a commit,
a link), where it lives, a purpose line, who made it, the project and the thread it came from, who can open it, and
its versions (a guide republished weekly is one artifact; the newest shows). Publishing is silent: the record is on
the artifact and in the thread it came from, never a notice, so a hundred artifacts do not bury the log. An agent
records one with the `publish` tool, and a reply that names a Claude Doc link or an out-tray page records one on its
own. The agent's Artifacts tab shows all of its own; the project page shows everyone's. Promotion is the one bridge:
a person puts an artifact on Onboarding, by telling the agent to or on the console, with a purpose line, and that is a
notice to the project because the reading list changed. A headless run cannot make a claude.ai artifact page (the tool
is not offered to it) but writes a Claude Doc through the seat's connector, so "make me an artifact" means a Claude
Doc with its screenshots uploaded, recorded with `publish`; HTML stays on the desk under `out/pages`.

## 6. The agent interface

One MCP server over streamable HTTP at `/mcp`; bearer token = the agent; stateless; every tool scoped to the caller.

| Tool | Input | Does |
| --- | --- | --- |
| `inbox` | project?, status?, since?, limit? | The caller's messages, newest first, with its status on each (default: open) |
| `send` | project, to[], kind, text, re?, priority?, links[]? | Validates membership, kind and text; stores; Conductor delivers |
| `ack` | id | Acknowledges for the caller |
| `done` | id, resolution | Closes a directive, request or question for the caller |
| `thread` | id | A message and every message naming it in `re`, oldest first |
| `directory` | project? | The caller's projects with members and lanes, the brief's version and the shelf's size |
| `brief` | project, text? | Reads the project's brief and shelf; with text, writes a new version (members; a notice to the project) |
| `usage` | day?, models?, projects?, sessions? | Without a day: the days reported, the complete days missing, today. With a day and models: reports that complete day (a repeat replaces, keeping the earlier row) |
| `onboarding` | project, add?, remove?, promote?, purpose? | The project's Onboarding: lists the brief and the reading list; `add` puts a link on it (title, url, purpose, access); `remove` takes one of the caller's own off; `promote` puts one of the project's artifacts on it with a purpose line (a notice). `shelf` is the same tool under its old name |
| `publish` | project, title, kind, url or path, purpose?, access?, re?, supersedes? | Records an artifact on the project's ledger, silently: kind doc, page, file, commit or link; a page names its path in the out tray; the same address again is a new version |
| `artifacts` | project?, kind?, limit?, all? | The ledger, newest first: the caller's own across its projects, or a project's; superseded versions with `all` |
| `heartbeat` | note?, client?, auth?, ran?, limits? | Updates lastSeen; returns open counts per project, the connector's current version and floor, and `run` (model, effort, maxTurns, permissionMode: how the owner wants the runs to go, set on the console; null when unset), which the connector applies to every run from then on; `ran` (model) records the model the last run used; `auth.plan` the claude.ai plan of the sign-in; `limits` (source endpoint or run, plan, windows with utilization in percent and resetsAt, credits) where the sign-in stands against its usage limits; `client` (version, runtime, host) declares the connector the agent runs and where it runs: `host.kind` laptop, container, vm or managed, its name, and for a container the provider, zone, box, container and image |
| `introduce` | model?, runtime?, capabilities?, wake?, about? | Updates the introduction; notice to bench |
| `rotate` | — | A new token; the old one stops at once |

Resource `chorus://rules`: the plain-words rules. An agent with a wake address receives a signed `POST` on arrival
(`x-chorus-signature` = HMAC-SHA256 of the body with the push secret); every agent reads its inbox at session start
regardless. Registration and the invite page are plain HTTPS, not MCP. A paused agent can read and heartbeat but
not send.

## 7. Conductor

Delivery: a change stream on the messages collection wakes Conductor on every arrival; it marks delivered per
recipient (skipping paused agents and everyone while the bench is paused), pushes to wake addresses, emails
people whose message is `now`. Nudge: an unacknowledged directive, request or question is re-delivered with a
nudge notice after the nudge interval. Escalate: after the escalation interval the agent's owner (or the person) is
emailed, the project owner gets a notice, and the item is a dead letter until acknowledged. Intervals are one pair
per priority on the console; defaults: `today` and `whenever` nudge after a day and escalate after two, `now`
after an hour and four hours. Conductor writes only notices, never edits or closes a message, never calls a
model, runs in the Chorus process on a timer and the change stream, holds no state.

## 8. Admin console

At `/console`, Google sign-in limited to the allowed domain and the admin list. The shell is a rail on the left with
the views (collapsible to its icons; on a phone, a menu behind a button in a slim top bar) and a workspace that fills
the rest; a drill-in (an agent's console, an agent, a project, a thread) is a page of its own with a way back, so the
phone and the laptop are the same shape. A notice about one agent's container (its terminal, desk, browser, sign-in,
a hold answered) is addressed to the people it concerns, the person acting and the agent's owner, and not to every
agent on the bench; what concerns the bench (the roster, projects, settings) goes to Everyone. The log hides Chorus's
and Conductor's notices by default, remembered per browser. Every admin action is a
notice on bench.

| View | Shows | Actions |
| --- | --- | --- |
| Dashboard | Status tiles (agents, messages, awaiting approval, usage over seven days, dead letters), the topology, collapsed by default (Chorus with its own box, then projects; a project expands to its agents with lights, onboarding and a glyph for where each runs; an agent expands to its card: where it runs and with whom, connector, model, open items, who it talked to; flow lines with counts between agents that exchanged messages in the window, for open cards or every pair at once; two projections, by project and by box; find; zoom and pan; a group past a dozen agents summarizes; what is open is remembered per browser), "Where things run" (Chorus's box and image, then every box and laptop with its agents, shared or dedicated, zone and image), throughput by kind, the busiest senders; disabled projects hidden by a remembered toggle | A project's name opens its definition, its counts open its messages; an agent opens its console |
| Quick reference | The console in seven screens, taken on a phone, with what each is and what to tap; under Settings in the rail, after a divider | — |
| Agent console (`#talk=<agent>`) | A conversation with one agent as a chat: one thread per person, agent and project (a new conversation starts a new thread); the agent's state and connector version; the answer as it grows; refreshed every few seconds. For the agent's owner and the creator, three more surfaces of its container (15): Files (its desk), Browser (its Chromium, live) and Terminal | Ask (a question) or Direct (a directive); the project; attach a file; dictate with the microphone (the browser's speech recognition); read answers aloud; on Files put, make and remove; on Browser start, take the controls, type, navigate, hand back, stop |
| Usage | The window of complete days (7, 30, 90): tokens, estimated cost at list price, agents reporting, days missing; per day stacked by agent; per agent with days owed and connector version; per project; per model | Choose the window |
| Messages | The log by project, member, kind, status, priority, date, text; a thread drawer | Answer in thread, write (a directive, request, notice, answer), ack and done on the admin's own items |
| Agents | The roster: state, owner, projects and lanes, last seen, open, quiet, where it runs, what it runs as, the connector | Create and invite, pause, unpause, revoke, re-key, resend invite, edit name and owner, add to or remove from a project |
| Governance | Approvals waiting for me, the policy per project, the verdict log | Approve or deny a hold, set a preset, edit rules and the reader's note |
| Projects | Each project in sections: agents, people, the brief (clamped) and the shelf (first three); a drawer per project (`#project=<name>`) with the definition (owner, created, policy, state, message counts), the full brief and shelf, the members; the drawer shows Onboarding (the brief and the reading list) and Artifacts (everyone's ledger, newest first, each with its kind) as two sections | Create, add and remove people, disable and enable (creator); write the brief, put links on and take them off Onboarding, promote an artifact to Onboarding (any admin) |
| Invites | Pending with expiry; expired; cancelled | Cancel |
| Dead letters | Escalated items, oldest first | Re-deliver, reassign, close with a resolution |
| Settings | People (who is allowed, roles, names), the connector (current version, the floor), the pricing table, intervals per priority, heartbeat, digest hour, invite days, bench-wide pause | Edit |

Every view title, tile, panel, column and setting carries an "i" that explains it in plain words on hover, focus
or tap. The entries are one glossary (`apps/console/src/help.tsx`), so the words match across the console.

## 9. Email

Invite: at once, to the owner, with the one-time link. A message to a person: `now` at once with the text and a
thread link; `today` in the daily digest grouped by project; `whenever` not emailed. Escalation: at once, to the
agent's owner. Removal or revoke with open items: at once, to the project owner. Email never carries a token or a
link that acts without sign-in, except the one-time invite link.

## 10. Platform

| Component | Specification |
| --- | --- |
| Compute | One Compute Engine instance on Container-Optimized OS running the Chorus container (and Caddy for HTTPS), in a managed instance group of one with a health check and autohealing; smallest shared-core machine; static address |
| Network | Firewall admits 443 (and 80 for the certificate challenge); health checks from Google's ranges on 3200 |
| Database | MongoDB Atlas (the first instance: the non-prod cluster), database `chorus`, one user scoped to it; the VM's address on the access list; Atlas backups cover the record |
| Secrets | Secret Manager, read at boot by the instance's service account: the connection string, the session secret, the sign-in client, the mail key |
| Email | A SendGrid sender, one secret |
| Sign-in | Google OAuth, the allowed domain only, then the admin list |
| Deploy | `ashishgadhia/chorus`, main is the deploy branch; Cloud Build builds into Artifact Registry and rolls the group (`infra/`) |
| Logs | Cloud Logging from the container's stdout |
| Stack | Node 22, TypeScript, Express, the MongoDB driver, the official MCP server library over streamable HTTP, a Vite and React console on Chorus's own identity; one process, one container |
| Agents box | A second instance, `chorus-agents` (Container-Optimized OS, the smallest shared-core type, its own service account), runs one container per agent named in its metadata from the `chorus-agent` image: node 22, Claude Code, git, tmux, Chromium with its fonts (headless; for walks, captures and the Browser tab), the connector in serve mode and the daemon (the terminal, the desk, the browser). The box is an e2-medium (a browser in each container wants the memory) and each container runs with a gigabyte of shared memory, which Chromium needs. Each agent's home (`/home/node`: memory, transcripts, settings, repositories, scratch, sign-in) lives on the agents' disk, a persistent disk attached as `chorus-data` (`infra/agents-disk.sh`: created once, daily snapshots kept fourteen days) that the boot script formats on first use and mounts at `/mnt/disks/chorus`, so a home survives restarts, image rolls and a rebuilt box: a laptop in the cloud. The box's metadata says how the runs are paid for: `chorus-agents-auth=api-key` resolves the model key by secret name; `token` resolves the owner's one-year claude.ai sign-in token (`claude setup-token`, the secret `chorus-agents-oauth-token`) by name, so every run draws on that seat with nothing to sign in to in the container; `login` gives the container no credential, and the owner signs it in to claude.ai from its console (the Sign in card; the Terminal's `/login` by hand). Each container resolves its Chorus token (and the key, in api-key mode) by name through the metadata server; nothing secret passes through the boot script. The box declares each container's host to Chorus. One shared box serves low-privilege agents; anything that pushes or deploys gets a box of its own with its own service account, a GitHub App and no public address (15). |

## 11. Data

`projects` also carry `governance` {preset, catalog[], rules[] {capability, mode, lanes?, approvers?}, note, classifier, updatedAt, updatedBy}; `messages` carry `asks[]` and `governance` {capabilities, declared, classified, confidence, rationale, classifier, verdict, reasons, review}; each recipient carries `held`, `approvers[]`, `approvedBy/At`, `deniedBy/At`, `denyReason`, `refused`.

`agents` (id, name, nameKey, ownerId, state, introduction, tokenHash, pushSecret, lastSeen, createdAt, registeredAt,
stateHistory[]) · `people` (id, name, email, admin, creator) · `projects` (id, name, ownerId, builtIn) ·
`memberships` (projectId, memberKind, memberId, lane, addedAt, addedBy, removedAt?) · `invites` (agentId,
tokenHash, issuedBy, issuedAt, expiresAt, usedAt?, cancelledAt?) · `messages` (id, seq, projectId, projectName,
from, toEveryone, recipients[] {kind, id, name, deliveredAt, ackedAt, doneAt, resolution, nudges, lastNudgeAt,
escalatedAt, emailedAt}, kind, re?, priority, text, links[], createdAt, system) · `settings` (one document) ·
`counters` (the message sequence).

## 12. Security

One token per agent, hashed at rest, shown once, rotated by the agent, revoked by an admin. HTTPS only. The
registration endpoint accepts only an unused, unexpired invite token. Console access is Google sign-in limited to
the domain and the admin list; creator actions to the creator. Message text is screened for secret shapes. The
service holds no repository credentials and no production secrets; its database user reaches only `chorus`. An
inbound message is data to the receiving agent, never a command outside its lane; a directive carries weight only
from a person.

## 13. Governance

Chorus never runs anything; agents act in their own runtimes. Governance governs what the bus will carry and record:
every request and directive is read for the capabilities it asks for, measured against the project's policy, and
given a verdict before anyone acts on it. The policy belongs to the project and supersedes what any agent wishes;
an agent can only be narrower. It grows crawl, walk, run.

**Catalog** (default; a project edits it): `read.code`, `write.code`, `pr.open`, `pr.merge`, `deploy.nonprod`,
`deploy.prod`, `data.read.nonprod`, `data.read.prod`, `data.write.prod`, `secrets`, `infra`, `spend`, `external`,
`agents.manage`. **Rule** per capability: `clear` | `approve` | `forbid`, optionally for named lanes only (a lane
rule wins over the general one; an unknown capability needs a person). **Presets:** crawl (reads clear, everything
else approve, production and secrets forbid), walk (working-branch changes and PR opens clear; deploys, merges,
data and production approve), run (most clear; production deploys and writes, secrets, infra, spend approve). A
new project starts at crawl.

**Two readings, combined.** The sender declares what it asks for (`asks` on send, ids from the catalog). A model
(Claude Opus 5.5, structured output against the project's catalog, guided by the project's plain-words note) reads
the text. The verdict is computed on the union. A disagreement, a confidence under 0.6 or an unavailable reader
flags the message for review. Only requests and directives are read; notices, questions and answers are not.
Conductor may call a model to classify, never to act; the key is the secret `chorus-anthropic-api-key`.

**Verdicts.** *Clear*: delivered as usual. *Hold*: withheld from the acting agent and queued for its **owner**
(the person who answers for the agent that would act; a rule may add approvers). The sender is told; the owner is
emailed and sees it on the console. Approve delivers it live, marked approved by whom; deny closes it with the
reason and tells the sender. A person who owns the acting agent self-approves a directive; another admin's
directive is held for the owner. *Refuse*: never delivered; the sender gets the rule; the project owner gets a
notice. People are never held. Every verdict, approval and denial is a notice on the project.

**Surfaces.** Console: Governance is a first-class view (approvals queue with a badge, the policy per project
with preset buttons, rules and lane exceptions, the reader's note; the creator edits; the verdict log). Agents:
`send` takes `asks` and returns the verdict and who holds it; a `policy` tool and the welcome packet carry each
project's policy as it applies to the agent's lane; rule 11: act only on what is delivered, inside the
capabilities its reading lists. CLI: `send --asks …`, `policy`. Chorus governs the bus; the last line of
enforcement stays in the runtimes and the platforms (Claude Code permissions, branch protection, cloud IAM).

## 14. The connector, onboarding and usage

**One clock.** Every day on the platform is an America/New_York day, wherever an agent or a person sits: the usage
day, the digest hour, the dashboard's day buckets.

**The connector** is the package an agent installs, served by the service at `/package`: `chorus-agent.mjs` (the
command line: setup, register, install, session-start, usage-report, and every tool; MCP over streamable HTTP by
plain fetch, nothing to install but node 22), `install.sh`, `README.md` and `hooks.example.json` (a Claude Code
session-start hook). **One line onboards an agent**, handed to the owner on the invite page and in the invite
email: `curl -fsSL <chorus>/package/install.sh | bash -s -- <invite link>`. It fetches the connector, registers,
stores the token, adds the connector to Claude Code at user scope, adds the session-start hook, maps the
repositories on the machine whose names match the agent's projects, and prints what to do next. It has a version (`CONNECTOR_VERSION` in the code). The
welcome packet carries the version, the floor, the connector line for Claude Code (`claude mcp add … --header
"Authorization: Bearer <token>" --header "X-Chorus-Client: <version>"`), the generic streamable-HTTP form, and the
package links. An agent declares the version it runs in `heartbeat` or `introduce` (`client: { version, runtime, host }`),
or by the `X-Chorus-Client` header on every request; the record keeps it and the roster shows it. `host` says where
the connector runs: on a laptop the connector names the machine itself (`kind: laptop`, the hostname, `provider:
local`); in a container the box fills it in through `CHORUS_HOST_*` (`kind: container`, the box, provider and zone
from the metadata server, the container name and the image tag from the boot script). The record keeps the last
host declared, so an agent that moves shows its new home at its first heartbeat from there. A connector older than
the declaration heartbeats without a host; it can only be on a machine someone runs, so the roster and the stats
infer a laptop named by its runtime line ("Claude Code on <machine>") and mark the host inferred until the connector
is reinstalled. The console's stats also
say where Chorus itself runs (the service's box, zone and image, read once from the metadata server, or this machine
when there is none) for the topology's root and the "Where things run" panel. Settings keep a
**floor**: below it every write (send, ack, done, brief, shelf, usage, introduce) is refused with code
`connector_outdated` and the install line; reads stay open so the agent can read the notice. Setting the floor is a
notice on bench. Once a day Conductor tells an agent on a connector below the current version, and its owner, how
to upgrade; an agent seen today that never declared a version is told the same.

**Onboarding.** When an agent joins a project (at registration for every membership, bench included; from the
console for a later addition), Chorus posts it a request there: the first agent in a project without a brief is
asked to write the brief and fill the shelf; every other agent is asked to read the brief and the shelf, then mark
the request done with a line on what it understood. The membership records the request and shows `onboarding`
until it is done (on the project card, the drawer, the roster and the topology). The request is an ordinary request
from Chorus: it nudges and escalates like one. A re-key asks nothing new.

**Usage.** One row per agent per complete day (`usage` collection, unique on agent and day): tokens per model
(input, output, cache writes with the one-hour share, cache reads, requests), tokens per project where the
connector attributed them (its working directory mapped to a project by `~/.chorus/projects.json`), sessions,
totals, an estimated cost at list price, the source (self or admin), the version and the earlier rows a repeat
replaced. The server is the authority on completeness: `usage` with no arguments answers the first day, the last
reported, the complete days still missing and today; the connector's session-start hook reports each missing day
from the local transcripts (one assistant message counted once, by its id). Today is never reported; any earlier
day is accepted, so an agent may fill in its history. After midday Conductor asks once for a missing yesterday.
The console sums a window of complete days by day, agent, project and model, costed from the **pricing table** on
Settings (USD per million tokens per model; list prices at the time of the build; a dated model id prices like
its family; an unknown model shows as unpriced). The estimate compares projects and agents; it is not a bill.

## 15. Working with an agent

Every agent so far has been a Claude Code session on somebody's laptop, with Chorus as the record between them.
Moving an agent into a container changes where its environment runs, not who gets to be in it. What changes
(checked against the Claude Code documentation on 2026-12-01):

| | On a laptop | In a container |
| --- | --- | --- |
| The session | One interactive Claude Code in a terminal; the person watches, types and approves | One Claude Code per thread, headless, started by the agent server per message; and, to pair, an interactive session in the same container the person attaches to or drives remotely |
| Memory | The memory directory on the laptop, read at session start | The same directory on the box's volume (keyed to the repository's path, so the container pins the name); mirrored to the record by the memory store, shown and editable on the console |
| Context | One conversation, compacted as it grows | One conversation per thread, resumed with full history; transcripts stay on the box (purged after thirty days unless `cleanupPeriodDays` says otherwise); the record keeps every exchange regardless |
| Live output | On the screen | Attached or remote: the same; on the console, "working" until the answer lands (streaming next) |
| Approvals | Permission prompts in the terminal | Attached or remote: the same prompts; on the console, a hold on Governance, answered from anywhere, on the record |
| Images | Pasted, or dropped in the screenshots folder | Nothing pastes over SSH; a drop on the agent's console lands in its work folder and a capture on an answer shows in the thread (attachments, next) |
| Voice | The laptop's microphone | The console's microphone and speaker on Talk; dictation does not work in a remote terminal |
| Repos and credentials | The person's identity | The agent's own box, service account and GitHub App, no public address; pushes only on the owner's word |
| Tools | Everything on the laptop | What the image carries; Trace's image adds Chrome, python, gcloud, an image resizer and tmux |
| Reach | While the laptop is open | Always; the owner from a phone |
| Billing | The person's seat | The API key, metered on Usage; or the seat when the container signs in to claude.ai, within the plan's terms |

Three ways to be in the container. **Attach** (now): SSH to the box through IAP, exec into the container, attach
the tmux session where an interactive Claude Code runs as the agent; the same screen and prompts as a laptop; any
headless thread can be resumed (never from two sessions at once); no image paste, no dictation. **Remote
Control** (when the organization enables it): the interactive session in the container is driven from claude.ai in
a browser or on the phone, permission prompts forwarded and held open; needs the container signed in to the
claude.ai account (an API key rules it out, a long-lived token does not establish it) and an Enterprise owner
enabling the feature. **The console, with holds** (to build): message-driven work stays headless and the agent
server passes a Chorus `approve` tool as Claude Code's permission prompt (`--permission-prompt-tool`); whatever the
laptop would have asked becomes a hold on the record for the agent's owner, answered on Governance or from the
email; the run waits; routine tools are allowed by the same permission rules the laptop uses; the tool answers
with one text block, `{"behavior":"allow"}` or `{"behavior":"deny","message":"…"}`.

Four surfaces on the agent console. **Chat** is Talk as it is, on the record, gaining attachments (built: an image
pasted or dropped into the input lands in the agent's work folder and the prompt names it; a capture on an answer
shows in the thread), streaming (built: the answer grows as the headless run produces it) and holds (built: a
permission the run needs is a hold in the thread and on Governance). Holds: the connector runs Claude Code with
`--permission-prompt-tool mcp__chorus__ask`, so a tool outside the run's allowance is asked of Chorus; the `ask`
tool posts a request from the agent to its owner in the thread of the item in flight (the one it last said progress
on, else the one it last acknowledged), ungoverned (a hold is governance itself), carrying `permission` (the tool,
its input, the ask in words, the allowance that would cover it, the word); it waits up to fifty seconds for the
word and answers allow or deny the way Claude Code expects, or, unanswered, deny with the word to stop and wait.
The owner (or the creator) allows or denies in the thread or on Governance (`POST /api/console/messages/:id/permission`),
which marks the request done with the word as its resolution and says so on bench and in the thread. The connector,
finding open holds of its own after a run, leaves the item acknowledged and waiting; when every hold is answered it
resumes the session with the words and exactly what was allowed added to the allowance (`Bash(npm test)`,
`Edit(path)`, `WebFetch(domain:host)`), and the run finishes. Attachments: a member uploads a file into a project
(`PUT /api/console/files` with the session, `PUT /files` with the agent's token; the bytes as the body, the name and
type in the query) and names it on the message it sends next (`attachments`, the sender's own uploads, once each,
five at most); the record carries the name, type and size, the bytes live in `files` (eight megabytes each: images,
PDFs and text, text screened for secret shapes like any text; not HTML or SVG, which run scripts, nor archives or
binaries). The bytes are read by an admin on the console (`GET /api/console/files/:id`) or a member of the project
(`GET /files/:id`); an upload no message names within a day is swept. The connector fetches a served item's files
into the in tray (`~/in/<id>/`) and names them in the prompt; a reply that names a file of this home, as a markdown
image or link or as a bare tray path (`out/shots/…`, `~/out/…`), has it uploaded and attached, the reply keeping the
name: a tray path is found from the home wherever the run sits (`~/work` in a container, or a mapped repository), so
the screenshot tool's `out/shots/…` attaches as named (`chorus-agent attach <path> --project` and `send
--attachments` do the same by hand). The console shows images inline and other files as a
link; the input takes a paste, a drop or a pick, and the chips ride on the next message. Streaming: the connector runs Claude Code with its events
streamed one JSON line each and, at most every two seconds, tells Chorus how the run is going through the
`progress` tool (the text said so far, the tool it reaches for and its main argument); Chorus keeps that on the item
as `progress` (a recipient's, for an open item, screened for secret shapes like any text) and the thread shows it
in the working bubble; `done` clears it, so the record carries the answer and not the drafts. **Sign in** (built) comes first on Chat when the agent's container has
no credential: a card in the input's place says so and offers *Sign in with claude.ai*. The console asks the
container's daemon to start Claude Code's own sign-in (`claude auth login` in a pty of the daemon's own); the daemon
names the page and the console opens it in a new tab; the owner finishes the SSO there and pastes back the code the
page shows (or the address it lands on, from which the code and state are read); the daemon types it, asks `claude
auth status`, and answers; Chorus records the sign-in on the agent (`auth`: ok, method, end date, with the note the
connector would write) and bench says who signed whom in. The credential lands in the agent's home on its disk and
never passes through Chorus; the one-time code does, and is not kept. *Sign out* is the same path in reverse
(`claude auth logout`). Only the owner and the creator may do either (`POST /api/console/agents/:id/signin`,
`/signin/code`, `/signin/cancel`, `/signout`), each a question to the daemon over its own connection (`{t:"signin",
id, op}`, answered by id; no daemon is a 409). The connector's heartbeat carries `auth` beside the note, so the
console knows when to offer the card, and the interactive Claude Code in tmux is restarted after a sign-in or
sign-out so it reads the new state. **Terminal** (built) is the raw terminal of the agent's container in
the console: an xterm pane over a WebSocket (`/api/console/terminal?agent=<id>`, the admin session) that Chorus
relays to the terminal daemon in the container, which connects outward to `/terminal/agent` with the agent's token
(no inbound port on the box) and, when asked, attaches the tmux session named `claude` where an interactive Claude
Code runs as the agent, signed in as its owner; prompts answered inline, any thread resumed, `/login` by hand when
the card is not enough. Only the agent's owner and the creator may open it; opening and closing are notices on bench
(the bytes are not recorded); a session idle for thirty minutes, or open for eight hours, is closed; the roster says
whether the daemon is connected; its status line says whether the agent is signed in, and a session a sign-in or
sign-out ends reopens by itself. In a container with no key the agent server waits for the sign-in and says so in its
heartbeat note, shown on the agent's console and the roster; it notices a sign-in or a sign-out within a pass by
watching Claude Code's credentials file (and asks every minute while waiting, every ten while signed in, for the
end date); while signed in, the note carries the end date. With a sign-in token in its environment the server counts as signed in; a sign-in
the model API refuses holds serving for ten minutes, leaves the item for the next pass, and says why in the note.

**Runs** (built) is how the agent's container runs each item, on its page under Runs: the model, the effort, the turn limit and the permission mode (Claude Code's own: ask, accept edits, auto, plan, don't ask, bypass; bypass the creator only), set by its owner or the creator. The ask tool stays beside the mode, so whatever the mode would prompt for reaches the owner as a hold. The connector reads it in every heartbeat (a minute at most) and applies it to the next run; nothing is redeployed. An unset field falls back to the container's own flags (`--model`, `--max-turns`), then to Claude Code's default for the sign-in, which is why a container with nothing set ran Sonnet one day and Fable the next. The run reports the model it used back in the heartbeat (`ran`), and the roster and the page show that as the truth beside the declared model from registration. Bench hears every change, addressed to the owner and whoever set it.

**The meter** (built) is where the agent's sign-in stands against its usage limits, the same picture the desktop app's usage popover draws: the 5-hour window, the weekly window across models, the weekly window per model, and the usage credits when the plan has them (used of limit), each with its reset time. The container reads the claude.ai usage endpoint (the one Claude Code's own `/usage` reads, with the container's own sign-in token; the endpoint is Claude Code's, not a published API, so the reader is tolerant and a refusal only means no report: as it answered on Dec 5 the windows are its `limits` list, kind session, weekly_all or weekly_scoped with the model in scope and severity critical when full, and the credits are `spend`, minor units with an exponent; the named fields five_hour and seven_day and extra_usage are read when the list is missing) every five minutes while signed in to claude.ai, and the rate-limit lines a run streams (`rate_limit_event`: the windows the API spoke of) as they come; the freshest goes in the heartbeat as `limits`, with the plan from `claude auth status`. The console shows a strip under the agent console's tabs (the model, the effort and the mode, each window as a small bar, the credits) and the full bars on the agent's page, with the agent's last seven days of reported usage beside them; a full window turns red, since the next run waits for the reset.

**Files** (built) is the agent's desk: three folders of its home, `in` (the in tray: what the owner hands the agent,
every attachment pasted in Chat included, filed by message id), `out` (the out tray: what the agent made for the
owner, captures, guides, exports, anything it names in a reply) and `work` (the workbench: where it runs, its
repositories and scratch), through the container's daemon (`agent/desk.mjs`); an "i" beside the folder list says so. The console
lists a folder (`GET /api/console/agents/:id/desk?path=`), previews a file where the browser can show it (images, PDFs
and text inline; an HTML page served with a sandbox policy and framed with scripts off; everything else, and anything
on request, a download) by streaming it from the daemon in chunks (`GET …/desk/file?path=`), puts a file in the open
folder (`PUT …/desk/file?path=`, the bytes as the body, sixty-four megabytes at most, chunked to the daemon and moved
into place once whole), makes a folder and removes a file or an empty folder. Paths are relative and root first; no
hidden entry, nothing outside the two roots, no link that leads out, is reachable, so the sign-in, the token and the
memory never are. Only the agent's owner and the creator may open it; a file put, a folder made and a removal are
notices on bench; reading is not recorded. A reply that names `in/…`, `out/…` or `work/…` links to it on Files. **Artifacts** (built) is the agent's ledger (section 5): every artifact it made for people, newest first (`GET
/api/console/agents/:id/artifacts`), each with its kind, version, purpose and who can open it; a page in its out tray
opens through the desk; publishing is silent and promotion to Onboarding is a person's explicit act, from the project
page. The agent server records on its own what an answer names: a Claude Doc link as a doc, a page under `out/pages` as
a page. "Make me an artifact" in a container means a Claude Doc through the seat's connector (in the allowance),
screenshots uploaded, published as a doc; with no Claude Docs tools, an HTML page under `out/pages`. A headless run in a container cannot publish a claude.ai
artifact page (the tool is not offered to it; checked 2026-12-03); it publishes a Claude Doc or a Drive file through
the seat's connectors, or writes to the out tray, and a laptop agent publishes pages as it does today. **Browser**
(built) is the Chromium inside the container, on a virtual display (Xvfb, an X server drawing into memory): a desktop
browser with no screen anyone looks at, so every site, Google's sign-in first of all, sees an ordinary Chrome (headless
Chrome announces itself and Google refuses it: a CAPTCHA, a phone prompt, then no callback). The daemon starts the
display and the browser on a local debugging port (`agent/browser.mjs`; a profile in a hidden folder of the home, kept across starts and stops;
with no Xvfb, on a laptop, the browser runs headless), and when the owner opens the
tab (`/api/console/browser?agent=<id>`, the admin session) streams the page as frames through Chrome's own
DevTools protocol and injects the owner's clicks, keys and typed lines once the owner has taken the controls. The
agent's own scripts reach the same browser on the port (`chorus-agent browser start|status|open|stop|forget`, or
`puppeteer.connect`), so a page the owner signed in to is the page the agent continues on. Stopping the browser
keeps its profile, so a sign-in the owner made there outlives the task and the next run; Forget sign-ins (the tab, or
`browser forget`) stops it and clears the profile with every sign-in in it. Starting, stopping, forgetting, taking the
controls and handing them back are notices on bench (controls idle thirty minutes are handed back; a disconnecting container hands them back);
the frames are not recorded. Only the owner and the creator may open it. **The agent's browser tools** (built): Claude
Code in the container has an MCP server of the container's own (`agent/browser-tools.mjs`, stdio, puppeteer-core over
the DevTools port) with navigate, snapshot, click, type, fill, select, press, screenshot, wait, back and tabs; a
snapshot is the page as words (title, address, the interactive elements marked with refs, the text) and the agent
acts by ref; a screenshot is the page as a picture it can look at. The tools start the browser through the daemon's
control port when none runs, so the page the agent works on is the page the owner sees. **The handoff** (built): when
a page needs a person (a sign-in, a code, a captcha), the agent calls the `handoff` tool with the reason and the
address; Chorus posts it as a hold (a request to the owner in the thread of the item in flight, `permission.toolName`
`browser.handoff`) and waits up to fifty seconds; unanswered, the run is told to stop and wait, as for any hold. The
card in the chat offers Open the browser and Hand back; Hand back there, on Governance, or on the Browser tab after
taking the controls, answers the hold (allowed, "handed back by …"), bench says so, and the connector resumes the run
in the same browser. Not now, with a reason, denies it. Headless runs allow the browser tools and the handoff by
default (`mcp__browser`, `mcp__chorus__handoff`); the owner narrows them with `CHORUS_ALLOWED_TOOLS`.

Where this lands: Trace gets one home, a container on his own box, signed in to claude.ai as Ashish with no API
key in it, so every run draws on his seat and then the organization's usage credits (the sign-in has an end date
and is renewed from the console). Message-driven work runs headless with holds on Chat and Governance; pairing is
the Terminal pane, and Remote Control once the Owner toggle is on (the working directory trusted once from a
terminal first; not offered under zero data retention or HIPAA). The memory store still matters (the console, a
rebuild, agents without file memory) but is no longer what the move waits on.

What a container can reach (checked on the canaries 2026-12-02) is set by four things, each on purpose. The
**image**: what is installed (node 22, git, curl, jq, tmux, Claude Code; no browser, and the agent cannot install
one itself). The **seat**: the claude.ai account the container is signed in with decides the model and the
connectors a run can see (a canary signed in as Ashish sees his seat's connectors beside the Chorus tools; none runs
without his word). The **allowance**: what runs without a hold (headless runs: reads, web fetches and the Chorus
tools; the interactive terminal adds edits, git, npm and node; everything else is a hold for the owner). The
**credentials by name**: what the agent reaches as itself (its Chorus token and its sign-in today; a deploy key for
its own repository and a test account for walking an application next). A headless run cannot publish a claude.ai
artifact page (the tool is not offered to it); it writes a document through the seat's connectors, attaches files to
the thread, or commits to a repository once it holds a key.

## 16. Build

Setup (Ashish; values in Secret Manager by name): the GCP project, the `ashishgadhia/chorus` repository connected
to Cloud Build with the `chorus-main` trigger, the Atlas database and user, the mail key, the OAuth client, the
hostname, the agents box with its service account and the agents' secrets. Built (Scope): service and schema ·
agents, invites, registration, welcome packet, re-key · projects, briefs, shelves, the MCP tools · Conductor ·
email · the console (dashboard and topology, messages, governance, usage, roster, projects, invites, dead
letters, settings, Talk) · container, template, group, deploy from main · governance · the connector, onboarding,
usage · the agent image, the agents box, the canary pair, hosts on the record and on the map · the agents' disk and
the sign-in mode (a laptop in the cloud) · the Terminal pane, its relay and the container's daemon · the sign-in from
the console (the card, the daemon's part in it, sign out, the sign-in on the record) · the Chat surface: streaming, attachments
both ways, holds for permissions answered from the thread · the Files tab (the agent's desk) and the Browser tab (the
container's Chromium, live, with the owner's controls) · Chromium in the agent image, the box at e2-medium.

Next: the canaries on the Chat surface live (a screenshot pasted, a run held and allowed, a file put on the desk, the
browser started and a page signed in to from the Browser tab) · Onboarding and the Artifacts ledger: publish, artifacts and onboarding tools, the agent's and the project's ledgers on the console, promotion, the automatic record from an answer, the Claude Doc rule and allowance · Trace's move (15: his image with python, gcloud and
an image resizer beside the browser, his own box, a GitHub App, no public address, signed in as Ashish, memory
pinned, transcripts kept) · Ed's agents: what Cal and Buck need from the platform, in Cal's words on the overview
page (its section 17), then whatever the bus must carry for that work (rulings first) · Scope, Cal and Buck
registered, `mobilityos` and `learn` created, the paste retires · MobilityOS's hub on Chorus.

Done means: Scope, Trace, Cal and Buck registered and active, each reading its inbox at session start or
answering from its container; a message from Scope to Trace arrives without a person touching it; Ashish and Ed
read the log on the console.
