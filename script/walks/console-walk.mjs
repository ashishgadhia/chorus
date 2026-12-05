#!/usr/bin/env node
// The console walk: against a running Chorus (dev mint on), seed a small bench through the API as the creator, then
// open every console view in headless Chrome and capture it. Output under <out> (default _scratch/walk), never in git.
//
//   BASE=http://127.0.0.1:3200 DEV_MINT_SECRET=… node script/walks/console-walk.mjs [out-dir]
import fs from "node:fs";
import puppeteer from "puppeteer-core";
import WebSocket from "ws";

const BASE = process.env.BASE || "http://127.0.0.1:3200";
const MINT = process.env.DEV_MINT_SECRET || "mint-for-the-local-check";
const CREATOR = process.env.CREATOR_EMAIL || "creator@example.org";
const SECOND = process.env.SECOND_ADMIN || "second@example.org";
const OUT = process.argv[2] || "_scratch/walk";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
fs.mkdirSync(OUT, { recursive: true });

const mint = await fetch(`${BASE}/auth/dev/session`, { method: "POST", headers: { "content-type": "application/json", "x-dev-mint": MINT }, body: JSON.stringify({ email: CREATOR }) });
if (!mint.ok) throw new Error(`mint: ${mint.status}`);
const cookie = (mint.headers.get("set-cookie") || "").split(";")[0];
const api = async (method, path, body) => { const r = await fetch(`${BASE}/api/console${path}`, { method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; } };

// seed: three projects, two agents registered, one invited, a few messages
const projects = (await api("GET", "/projects")).body.map((p) => p.name);
for (const [name, owner] of [["mobilityos", SECOND], ["ai-native", CREATOR], ["learn", CREATOR], ["chorus-test", CREATOR]]) if (!projects.includes(name)) console.log("project", name, (await api("POST", "/projects", { name, ownerEmail: owner })).status);
const roster = (await api("GET", "/agents")).body.map((a) => a.name);
const register = async (name, ownerEmail, members, intro) => {
  if (roster.includes(name)) return null;
  const c = await api("POST", "/agents", { name, ownerEmail, projects: members });
  if (c.status !== 201) { console.log("create", name, c.status, c.body); return null; }
  const token = c.body.invite.link.split("/invite/")[1];
  const r = await fetch(`${BASE}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inviteToken: token, introduction: intro }) });
  const packet = await r.json();
  console.log("registered", name, r.status);
  return packet.token;
};
const scopeTok = await register("Scope", CREATOR, [{ project: "mobilityos", lane: "core platform" }, { project: "learn", lane: "platform" }, { project: "ai-native", lane: "core" }], { model: "claude-fable-5-1", runtime: "Claude Code on Ashish's second laptop", capabilities: ["core platform", "the learning platform"], about: "Ashish's agent" });
const traceTok = await register("Trace", CREATOR, [{ project: "ai-native", lane: "lead" }], { model: "claude-fable-5-1", runtime: "Claude Code on Ashish's first laptop", capabilities: ["AI-Native lead", "Probe, Relay, Fuse, Lumen as hats"] });
if (!roster.includes("Buck")) console.log("invited Buck", (await api("POST", "/agents", { name: "Buck", ownerEmail: SECOND, projects: [{ project: "learn", lane: "training portal" }] })).status);
if (scopeTok) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "walk", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${scopeTok}` } } }));
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); const t = r.content[0].text; if (r.isError) throw new Error(`${name}: ${t}`); return JSON.parse(t); };
  const ed = (await api("GET", "/people")).body.find((p) => p.email === SECOND)?.name;
  console.log("sent", (await call("send", { project: "mobilityos", to: [ed], kind: "question", text: "Is the demo tenant's narrative ready for the stage walk, or should I hold increment 13?", priority: "today" })).id);
  console.log("sent", (await call("send", { project: "learn", to: ["Everyone"], kind: "notice", text: "The weekly pull ran clean; nothing for the table this week.", links: ["https://example.org/weekly"] })).id);
  // governance: ai-native walks; a production deploy request is held for Trace's owner
  console.log("policy", (await api("PATCH", "/projects/ai-native/governance", { preset: "walk", note: "Cutting an RC means a production deploy." })).status);
  // the brief, written by the lead agent; a link on Onboarding; two artifacts on Trace's ledger (a Claude Doc and a page)
  const traceClient = new Client({ name: "walk-trace", version: "0" });
  await traceClient.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${traceTok}` } } }));
  const tr = await traceClient.callTool({ name: "brief", arguments: { project: "ai-native", text: "AI-Native is the adaptive LMS: learners, instructors and admins on one runtime; content arrives from the Ingestion Engine and is never authored here.\n\nRepos: AI-Native (runtime, this project), ingestion-engine (Ed's; authoring). Environments: dev deploys from the dev branch, main is production, demo is the demo tenant.\n\nConventions: trace the full chain before a fix; schemas mirrored between the two repos; schedules scoped by cohort.\nVocabulary: RC = a release candidate tag; cutting one means a production deploy. IE = the Ingestion Engine.\nConfidential: the SAIL work is internal only." } });
  console.log("brief by Trace:", tr.isError ? tr.content[0].text : "written");
  const shelved = await traceClient.callTool({ name: "onboarding", arguments: { project: "ai-native", add: { title: "What's new on AI-Native, week 49", url: "https://claude.ai/artifact/walk-whats-new", purpose: "The week's changes with screenshots, for the instructors' call.", access: "shared with the admins" } } });
  console.log("on Onboarding by Trace:", shelved.isError ? shelved.content[0].text : "ok");
  const pub1 = await traceClient.callTool({ name: "publish", arguments: { project: "ai-native", title: "Labels gate: the fix, explained", kind: "doc", url: "https://claude.ai/artifact/walk-labels-gate", purpose: "What changed and why, for the instructors.", access: "shared with the admins", re: "m-000002" } });
  const pub2 = await traceClient.callTool({ name: "publish", arguments: { project: "ai-native", title: "What's new, week 49", kind: "page", path: "out/pages/whats-new-49.html", purpose: "The week's changes with screenshots." } });
  console.log("published by Trace:", pub1.isError ? pub1.content[0].text : "doc", "|", pub2.isError ? pub2.content[0].text : "page");
  // usage: a few complete days for Scope and Trace, on the New York clock
  const nyDay = (d) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
  const dayAgo = (n) => nyDay(new Date(Date.now() - n * 86400000));
  const report = async (c, day, k) => { const r = await c.callTool({ name: "usage", arguments: { day, models: [{ model: "claude-fable-5-1", input: 120000 * k, output: 30000 * k, cacheWrite: 400000 * k, cacheWrite1h: 400000 * k, cacheRead: 6000000 * k, requests: 90 * k }, { model: "claude-haiku-5-5", input: 50000 * k, output: 20000 * k, requests: 30 * k }], projects: [{ project: "ai-native", input: 100000 * k, output: 25000 * k, cacheWrite: 300000 * k, cacheRead: 4000000 * k }, { project: "mobilityos", input: 70000 * k, output: 25000 * k, cacheWrite: 100000 * k, cacheRead: 2000000 * k }], sessions: 2 * k } }); return r.isError ? r.content[0].text : "ok"; };
  for (const [n, k] of [[1, 3], [2, 2], [3, 1], [5, 2]]) console.log("usage Scope", dayAgo(n), await report(client, dayAgo(n), k));
  for (const [n, k] of [[1, 1], [2, 2]]) console.log("usage Trace", dayAgo(n), await report(traceClient, dayAgo(n), k));
  console.log("heartbeat Trace v1:", (await traceClient.callTool({ name: "heartbeat", arguments: { client: { version: 1, runtime: "Claude Code in agent-trace", host: { kind: "container", name: "chorus-agents", provider: "gcp", zone: "us-east1-b", box: "chorus-agents", container: "agent-trace", image: "chorus-agent:a6ebcc7" } } } })).isError ? "failed" : "ok");
  console.log("heartbeat Scope v1 (an older connector, no host; the laptop is inferred from its runtime line):", (await client.callTool({ name: "heartbeat", arguments: { client: { version: 1, runtime: "Claude Code on the second laptop" } } })).isError ? "failed" : "ok");
  await traceClient.close();
  for (const item of [{ title: "AI-Native architecture walkthrough", url: "https://example.org/artifacts/ai-native-architecture", purpose: "Start here: the shape of the platform, with screenshots.", access: "shared with the admins" }, { title: "Ingestion contract", url: "https://example.org/artifacts/ingestion-contract", purpose: "How courses arrive from the Ingestion Engine.", access: "anyone with the link" }]) console.log("shelf", item.title, (await api("POST", "/projects/ai-native/shelf", item)).status);
  const held = await call("send", { project: "ai-native", to: ["Trace"], kind: "request", text: "Roll the labels gate fix out to production once the RC is green.", asks: ["deploy.prod"], priority: "today" });
  console.log("held request", held.id, held.verdict, "for", held.heldFor.join(", "));
  await client.close();
}
// chorus-test is the canary pair's project: it stays disabled between tests
console.log("chorus-test disabled", (await api("POST", "/projects/chorus-test/enabled", { enabled: false })).status);
const me = (await api("GET", "/me")).body.name;
if (traceTok) console.log("directive", (await api("POST", "/messages", { project: "ai-native", to: ["Trace"], kind: "directive", text: "Cut RC-22 on Friday after the DAL heal; tag it the usual way.", priority: "now" })).status, "from", me);

// capture every view
// PHONE=1 walks the same console at an iPhone's size, touch and all, and prefixes its captures with phone-
const PHONE = process.env.PHONE === "1";
const P = PHONE ? "phone-" : "";
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--disable-gpu"], defaultViewport: PHONE ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { width: 1400, height: 900 } });
const page = await browser.newPage();
if (PHONE) await page.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1");
await page.setCookie({ name: "chorus_session", value: decodeURIComponent(cookie.split("=").slice(1).join("=")), url: BASE });
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));
// both themes: the dark stage (the default) and light
for (const theme of ["dark", "light"]) {
  await page.evaluateOnNewDocument((t) => { try { localStorage.setItem("chorus-theme", t); } catch {} }, theme);
  const suffix = theme === "dark" ? "" : "-light";
  for (const view of ["dashboard", "messages", "governance", "usage", "agents", "projects", "invites", "dead-letters", "settings", "guide"]) {
    await page.goto(`${BASE}/console#${view}`, { waitUntil: "networkidle0", timeout: 30000 });
    await settle();
    await page.screenshot({ path: `${OUT}/${P}console-${view}${suffix}.png`, fullPage: true });
    if (theme === "dark") console.log(view, "→", await page.evaluate(() => document.querySelector("h1")?.textContent?.trim()), "| rows/cards:", await page.evaluate(() => document.querySelectorAll("tbody tr, .ch-card").length));
  }
}
await page.evaluateOnNewDocument(() => { try { localStorage.setItem("chorus-theme", "dark"); } catch {} });
// the rail: on the desk, collapsed to its icons; on the phone, the menu behind the top bar's button
await page.goto(`${BASE}/console#agents`, { waitUntil: "networkidle0" }); await settle();
if (PHONE) { await page.click("#menu-button"); await settle(400); console.log("phone menu open:", await page.evaluate(() => document.querySelector(".ch-app")?.classList.contains("rail-open")), "| items:", await page.evaluate(() => document.querySelectorAll("#rail .ch-nav a").length)); await page.screenshot({ path: `${OUT}/${P}console-menu.png` }); await page.click(".ch-rail-close"); await settle(300); }
else { await page.click("#rail-toggle"); await settle(300); console.log("rail collapsed:", await page.evaluate(() => document.querySelector(".ch-app")?.classList.contains("rail-collapsed")), "| rail width:", await page.evaluate(() => Math.round(document.querySelector("#rail").getBoundingClientRect().width))); await page.screenshot({ path: `${OUT}/${P}console-rail-collapsed.png` }); await page.click("#rail-toggle"); await settle(300); }
// the topology with disabled projects shown, and a help popover pinned open
await page.goto(`${BASE}/console#dashboard`, { waitUntil: "networkidle0" }); await settle();
await page.evaluate(() => { const box = document.querySelector("#topology-hide-disabled"); if (box && box.checked) box.click(); }); await settle(400);
console.log("topology nodes shown with disabled:", await page.evaluate(() => document.querySelectorAll(".ch-topology .node.project").length), "off:", await page.evaluate(() => document.querySelectorAll(".ch-topology .node.project.off").length));
await page.screenshot({ path: `${OUT}/${P}console-dashboard-all.png`, fullPage: true });
await page.evaluate(() => { const box = document.querySelector("#topology-hide-disabled"); if (box && !box.checked) box.click(); }); await settle(300);
await page.click(".ch-panel header .ch-help"); await settle(400);
console.log("help popover:", await page.evaluate(() => document.querySelector(".ch-help-pop strong")?.textContent), "|", await page.evaluate(() => document.querySelectorAll(".ch-help").length), "help marks on the dashboard");
await page.screenshot({ path: `${OUT}/${P}console-help.png` });
// the topology: collapsed by default; expand ai-native, then Trace (its card and its flow lines); by box; every flow; find; zoom
await page.goto(`${BASE}/console#dashboard`, { waitUntil: "networkidle0" }); await settle();
const topo = async () => ({ groups: await page.evaluate(() => document.querySelectorAll(".ch-topology .node.group").length), agents: await page.evaluate(() => document.querySelectorAll(".ch-topology .node.agent").length), cards: await page.evaluate(() => document.querySelectorAll(".ch-topology .card").length), flows: await page.evaluate(() => document.querySelectorAll(".ch-topology .flow").length) });
const panelShot = async (name) => { const el = await page.$(".ch-topology-panel"); await el.screenshot({ path: `${OUT}/${P}${name}.png` }); };
console.log("topology collapsed:", JSON.stringify(await topo()));
await page.click('[data-expand="project:ai-native"]'); await settle(300);
await page.click('[data-expand="agent:project:ai-native:Trace"]'); await settle(300);
console.log("topology expanded (ai-native, Trace's card):", JSON.stringify(await topo()), "| card:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".ch-topology .card text")].map((t) => t.textContent))));
await panelShot("console-topology-expanded");
await page.click('[data-mode="box"]'); await settle(300);
console.log("topology by box:", JSON.stringify(await topo()), "| groups:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".ch-topology .node.group .title")].map((t) => t.textContent))));
await panelShot("console-topology-by-box");
await page.click("#topology-flows"); await settle(300);
console.log("topology flows shown:", JSON.stringify(await topo()), "| lines:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll(".ch-topology .flow title")].map((t) => t.textContent))));
await panelShot("console-topology-flows");
await page.click("#topology-flows"); await page.click('[data-mode="project"]'); await settle(200);
await page.type("#topology-find", "trace"); await settle(300);
console.log("topology find 'trace':", JSON.stringify(await topo()));
await panelShot("console-topology-find");
await page.click("#topology-find", { clickCount: 3 }); await page.keyboard.press("Backspace"); await settle(200);
await page.click('[data-zoom="in"]'); await page.click('[data-zoom="in"]'); await settle(300);
console.log("topology zoomed viewBox:", await page.evaluate(() => document.querySelector(".ch-topology svg")?.getAttribute("viewBox")));
await panelShot("console-topology-zoom");
await page.click('[data-zoom="reset"]'); await settle(200);
// a project's definition: the drawer the topology's name link lands on
await page.goto(`${BASE}/console#project=ai-native`, { waitUntil: "networkidle0" }); await settle();
console.log("project artifacts:", await page.evaluate(() => [...document.querySelectorAll("#project-artifacts .ch-artifact h3")].map((h) => h.textContent.trim()).join(" ; ")), "| onboarding heading:", await page.evaluate(() => [...document.querySelectorAll(".ch-page h3.sect")].map((h) => h.textContent.trim().split("i")[0].trim()).filter((t) => /Onboarding|Artifacts/.test(t)).join(", ")));
console.log("project page:", await page.evaluate(() => document.querySelector(".ch-page h2")?.textContent?.trim()), "| back:", await page.evaluate(() => document.querySelector(".ch-page .ch-back")?.getAttribute("href")), "|", await page.evaluate(() => [...document.querySelectorAll(".ch-page dt")].map((d) => d.textContent.trim()).join(", ")), "| brief:", await page.evaluate(() => document.querySelector(".ch-page .ch-brief")?.textContent?.slice(0, 40)), "| shelf items:", await page.evaluate(() => document.querySelectorAll(".ch-page .ch-shelf li").length));
await page.screenshot({ path: `${OUT}/${P}console-project-drawer.png` });
// the agent console: the creator asks Trace, Trace answers over MCP, the chat shows both
if (traceTok) {
  // a screenshot pasted into the chat rides on the question; Trace's answer carries a capture of its own (a real PNG each: the dashboard as the page shows it)
  const shot = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 640, height: 400 } });
  const upload = async (headers, q, bytes) => { const r = await fetch(`${BASE}/${q.startsWith("api/") ? q : q}`, { method: "PUT", headers: { ...headers, "content-type": "application/octet-stream" }, body: bytes }); const j = await r.json(); if (!r.ok) throw new Error(`upload: ${r.status} ${JSON.stringify(j)}`); return j; };
  const pasted = await upload({ cookie }, "api/console/files?project=ai-native&name=gate-dashboard.png&type=image/png", shot);
  const asked = await api("POST", "/messages", { project: "ai-native", to: ["Trace"], kind: "question", text: "Trace, what is the state of the RC gate, and what do you need from me? The dashboard as I see it is attached.", priority: "now", attachments: [pasted.id] });
  const capture = await upload({ authorization: `Bearer ${traceTok}` }, "files?project=ai-native&name=gate-run.png&type=image/png", shot);
  const { Client: C2 } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport: T2 } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const tc = new C2({ name: "walk-trace-2", version: "0" });
  await tc.connect(new T2(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${traceTok}` } } }));
  // the run in flight: Trace says how it is going (the connector does this as Claude Code streams); the thread shows the answer growing and the step
  await tc.callTool({ name: "progress", arguments: { id: asked.body.id, text: "Checking the gate on dev first: the suite ran at 06:10 and the labels gate is in it. Now the demo tenant.", step: "Bash npm test" } });
  await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(1200);
  console.log("working bubble:", await page.evaluate(() => document.querySelector("#console-working .body")?.textContent?.slice(0, 40)), "| step:", await page.evaluate(() => document.querySelector("#console-working .step")?.textContent));
  console.log("chat opened at its end:", await page.evaluate(() => { const i = document.querySelector("#console-text")?.getBoundingClientRect(); return !!i && i.bottom <= window.innerHeight + 2; }), "| console sign-out says:", await page.evaluate(() => document.querySelector("#console-signout")?.textContent?.trim()));
  console.log("activity line (working):", await page.evaluate(() => document.querySelector("#console-activity")?.textContent?.trim()));
  await page.screenshot({ path: `${OUT}/${P}console-talk-working.png` });
  // a permission hold: Trace's run asks for a tool outside its allowance; the ask lands in the thread with Allow and Deny; the creator allows, and the run has the word
  await tc.callTool({ name: "ack", arguments: { id: asked.body.id } });
  const thread_refresh = async () => { await settle(3200); };   // the chat refreshes its thread every three seconds
  const asking = tc.callTool({ name: "ask", arguments: { tool_name: "Bash", input: { command: "npm test" }, tool_use_id: "walk-1", waitSeconds: 30 } });
  await settle(1500);
  await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(1200);
  console.log("hold in the thread:", await page.evaluate(() => document.querySelector(".ch-permission .ask")?.textContent?.trim()), "| allow button:", await page.evaluate(() => !!document.querySelector("#hold-allow")));
  console.log("activity line (hold):", await page.evaluate(() => document.querySelector("#console-activity")?.textContent?.trim()));
  await page.screenshot({ path: `${OUT}/${P}console-talk-hold.png` });
  await page.click("#hold-allow"); await settle(1200);
  // a handoff: Trace's run needs the owner in its browser; the card offers the browser and Hand back; handing back answers it
  const handing = tc.callTool({ name: "handoff", arguments: { reason: "the dashboard wants a sign-in", url: "https://learn-dev.perscholas.org/login", waitSeconds: 30 } });
  await settle(1500); await thread_refresh();
  console.log("handoff in the thread:", await page.evaluate(() => document.querySelector(".ch-permission.open .ask")?.textContent?.trim()), "| open browser:", await page.evaluate(() => !!document.querySelector("#hold-open-browser")), "| hand back:", await page.evaluate(() => document.querySelector("#hold-allow")?.textContent?.trim()));
  console.log("activity line (handoff):", await page.evaluate(() => document.querySelector("#console-activity")?.textContent?.trim()));
  await page.screenshot({ path: `${OUT}/${P}console-talk-handoff.png` });
  await page.click("#hold-allow"); await settle(1200);
  const handed = await handing; console.log("handoff answered:", JSON.parse(handed.content[0].text).handedBack, "|", await page.evaluate(() => document.querySelector(".ch-permission.allow .word")?.textContent?.trim()));
  const word = JSON.parse((await asking).content.find((c) => c.type === "text").text);
  console.log("the run got the word:", word.behavior, "| in the thread:", await page.evaluate(() => document.querySelector(".ch-permission .word")?.textContent?.trim()));
  // the person is on the Browser tab when the answer lands: the activity line and a toast say so, and Open the answer goes to Chat
  await page.evaluate(() => [...document.querySelectorAll("#console-mode button")].find((b) => /Browser/.test(b.textContent))?.click()); await settle(600);
  await tc.callTool({ name: "send", arguments: { project: "ai-native", to: [me], kind: "answer", text: "The gate is green on dev as of this morning: 212 tests, the labels gate included. I need the word on cutting RC-22, and whether the demo tenant should be refreshed first. The run as it finished (gate-run.png, attached).\n\n```\nnpm test → 212 passed\n```", re: asked.body.id, attachments: [capture.id] } });
  await tc.callTool({ name: "done", arguments: { id: asked.body.id, resolution: "answered: gate green, waiting on the RC-22 word" } });
  await settle(5200);   // the activity line polls every four seconds
  console.log("activity line (answered, on the Browser tab):", await page.evaluate(() => document.querySelector("#console-activity")?.textContent?.trim()), "| toast:", await page.evaluate(() => document.querySelector("#console-toast")?.textContent?.trim()));
  await page.screenshot({ path: `${OUT}/${P}console-activity-toast.png` });
  await page.evaluate(() => [...document.querySelectorAll("#console-toast button")].find((b) => /Open the answer/.test(b.textContent))?.click()); await settle(800);
  console.log("open the answer → tab:", await page.evaluate(() => document.querySelector("#console-mode [aria-selected=\"true\"]")?.textContent?.trim()), "| toast gone:", await page.evaluate(() => !document.querySelector("#console-toast")));
  await tc.close();
  await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(1200);
  console.log("console turns:", await page.evaluate(() => document.querySelectorAll(".ch-chat .turn").length), "| mic:", await page.evaluate(() => !!document.querySelector(".ch-console-input .iconbtn")), "| attachments shown:", await page.evaluate(() => document.querySelectorAll(".ch-chat .ch-attachments img").length), "| attach button:", await page.evaluate(() => !!document.querySelector("#console-attach")));
  await page.screenshot({ path: `${OUT}/${P}console-talk.png` });
  // the Terminal pane: a stand-in for Trace's container daemon connects as the agent; the creator opens the pane
  const daemon = new WebSocket(`${BASE.replace(/^http/, "ws")}/terminal/agent`, { headers: { authorization: `Bearer ${traceTok}` } });
  const dsend = (m) => daemon.send(JSON.stringify(m));
  const T = new Date().toISOString();
  const dashShot = fs.existsSync(`${OUT}/${P}console-dashboard.png`) ? fs.readFileSync(`${OUT}/${P}console-dashboard.png`) : Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const deskFiles = new Map([
    ["out/whats-new.md", Buffer.from("# What's new on AI-Native this week\n\n- The gradebook exports a cohort as CSV (RC-22).\n- Instructors see the attendance sweep's result on the standing tab.\n- The labs gate reads the schedule's nodeId, so instructor-led blocks open the right content.\n\nScreenshots: work/shots/dashboard.png and work/shots/gradebook.png.\n")],
    ["out/release-checklist.html", Buffer.from("<!doctype html><meta charset=utf-8><title>RC-22 checklist</title><body style='font-family:sans-serif;max-width:40rem;margin:2rem'><h1>RC-22 checklist</h1><ol><li>Tag the RC</li><li>Run the DAL heal</li><li>Walk the gradebook on stage</li><li>Ask Ashish for the push word</li></ol><script>alert('never runs: the desk serves HTML in a sandbox')</script>")],
    ["out/rc-22-notes.pdf", Buffer.from("%PDF-1.4 stand-in for the walk")],
    ["work/shots/dashboard.png", dashShot],
  ]);
  const deskDirs = new Set(["in", "in/m-000030", "out", "work", "work/shots"]);
  deskFiles.set("in/m-000030/gate-run.png", dashShot);
  const typeOf = (p) => ({ md: "text/markdown", html: "text/html", pdf: "application/pdf", png: "image/png", txt: "text/plain" })[p.split(".").pop()] ?? "application/octet-stream";
  let browserRunning = false, browserUrl = "about:blank"; const browserWatchers = new Set();
  const frame = async () => { try { return await page.screenshot({ type: "jpeg", quality: 55, encoding: "base64", clip: { x: 0, y: 0, width: 1280, height: 800 } }); } catch { return Buffer.from("").toString("base64"); } };
  daemon.on("open", () => dsend({ t: "hello", agent: "Trace", tmux: true, signin: true, desk: true, browser: true }));
  daemon.on("message", async (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === "desk") {
      const reply = (r) => dsend({ t: "desk", id: m.id, ...r });
      const p = String(m.path ?? ""); const child = (x) => x.startsWith(p + "/") && !x.slice(p.length + 1).includes("/");
      if (m.chunk !== undefined) { if (m.last) reply({ ok: true, path: "desk/dropped", size: 0, type: "text/plain" }); return; }
      if (m.op === "list") { if (!p) return reply({ ok: true, path: "", entries: [{ name: "in", kind: "dir", size: 0, mtime: T }, { name: "out", kind: "dir", size: 0, mtime: T }, { name: "work", kind: "dir", size: 0, mtime: T }] }); return reply({ ok: true, path: p, entries: [...[...deskDirs].filter(child).map((d) => ({ name: d.slice(p.length + 1), kind: "dir", size: 0, mtime: T })), ...[...deskFiles].filter(([f]) => child(f)).map(([f, b]) => ({ name: f.slice(p.length + 1), kind: "file", size: b.length, mtime: T, type: typeOf(f) }))] }); }
      if (m.op === "stat") { const b = deskFiles.get(p); return b ? reply({ ok: true, name: p.split("/").pop(), kind: "file", size: b.length, mtime: T, type: typeOf(p), path: p }) : reply({ ok: true, name: p.split("/").pop(), kind: "dir", size: 0, mtime: T, path: p }); }
      if (m.op === "read") { const b = deskFiles.get(p); if (!b) return reply({ error: `${p} is not there`, status: 404 }); return dsend({ t: "desk", id: m.id, chunk: b.toString("base64"), seq: 0, last: true, size: b.length, type: typeOf(p) }); }
      if (m.op === "write") return reply({ ready: true });
      if (m.op === "mkdir") { deskDirs.add(p); return reply({ ok: true, path: p }); }
      if (m.op === "remove") { deskFiles.delete(p); return reply({ ok: true, path: p, removed: true }); }
      return;
    }
    if (m.t === "browser") {
      const reply = (r) => { if (m.id) dsend({ t: "browser", id: m.id, ...r }); };
      const st = () => ({ running: browserRunning, ours: browserRunning, url: browserRunning ? browserUrl : null, title: browserRunning ? "Per Scholas Learn · sign in" : null, watchers: browserWatchers.size, chrome: browserRunning ? "Chromium/131" : null });
      if (m.op === "status") return reply({ ok: true, ...st() });
      if (m.op === "start") { browserRunning = true; browserUrl = m.url || "https://learn-dev.perscholas.org/"; return reply({ ok: true, ...st() }); }
      if (m.op === "stop") { browserRunning = false; browserWatchers.clear(); return reply({ ok: true, ...st(), cleared: true }); }
      if (m.op === "watch") { if (!browserRunning) return reply({ error: "the browser is not running: start it first", status: 500 }); browserWatchers.add(m.s); reply({ ok: true, ...st() }); dsend({ t: "browser", s: m.s, ev: "info", url: browserUrl, title: "Per Scholas Learn · sign in" }); dsend({ t: "browser", s: m.s, ev: "frame", data: await frame(), w: 1280, h: 800 }); return; }
      if (m.op === "unwatch") { browserWatchers.delete(m.s); return reply({ ok: true }); }
      if (m.op === "navigate") { browserUrl = m.url; for (const w of browserWatchers) dsend({ t: "browser", s: w, ev: "info", url: browserUrl, title: "Navigated" }); return reply({ ok: true, ...st() }); }
      return;
    }
    if (m.t === "open") daemon.send(JSON.stringify({ t: "out", s: m.s, d: `\x1b[2mtmux: claude · agent-trace · ${m.cols}x${m.rows}\x1b[0m\r\n\r\n\x1b[38;5;214m ▐▛███▜▌\x1b[0m   Claude Code\r\n\x1b[38;5;214m▝▜█████▛▘\x1b[0m  Trace · /home/node/work/ai-native\r\n\x1b[38;5;214m  ▘▘ ▝▝\x1b[0m\r\n\r\n\x1b[2m> /resume m-000312 · the RC gate thread\x1b[0m\r\n\r\n\x1b[1m›\x1b[0m ` }));
    else if (m.t === "data") daemon.send(JSON.stringify({ t: "out", s: m.s, d: String(m.d) }));
    else if (m.t === "signin") {   // the stand-in plays Claude Code's part in the sign-in: a page to open, one code it accepts
      const answer = (x) => daemon.send(JSON.stringify({ t: "signin", id: m.id, ...x }));
      if (m.op === "start") answer({ state: "url", url: "https://claude.ai/oauth/authorize?walk" });
      else if (m.op === "code") answer(m.code === "walk-code#walk-state" ? { state: "done", auth: { ok: true, method: "claude.ai", expiresAt: new Date(Date.now() + 5 * 86400000).toISOString() } } : { state: "error", text: "the code was not accepted" });
      else if (m.op === "logout") answer({ state: "done", auth: { ok: false, method: "none", expiresAt: null } });
      else answer({ state: "cancelled" });
    }
  });
  await new Promise((r) => daemon.once("open", r));
  await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(800);
  await page.evaluate(() => { [...document.querySelectorAll("#console-mode button")].find((b) => b.textContent.includes("Terminal"))?.click(); }); await settle(1500);
  await page.keyboard.type("git status"); await settle(400);
  console.log("terminal status:", await page.evaluate(() => document.querySelector(".ch-terminal-status")?.textContent?.trim()), "| xterm rows:", await page.evaluate(() => document.querySelectorAll(".xterm-rows > div").length));
  await page.screenshot({ path: `${OUT}/${P}console-terminal.png` });
  // the Artifacts tab: what Trace put on its projects' shelves
  await page.evaluate(() => { [...document.querySelectorAll("#console-mode button")].find((b) => b.textContent.includes("Artifacts"))?.click(); }); await settle(900);
  console.log("artifacts:", await page.evaluate(() => [...document.querySelectorAll("#artifacts-pane .ch-artifact h3")].map((h) => h.textContent.trim()).join(" ; ")));
  await page.screenshot({ path: `${OUT}/${P}console-artifacts.png` });
  // the Files tab: the stub's desk; open the out tray, preview the markdown
  await page.evaluate(() => { [...document.querySelectorAll("#console-mode button")].find((b) => b.textContent.includes("Files"))?.click(); }); await settle(800);
  await page.evaluate(() => { [...document.querySelectorAll("#desk-pane .ch-desk-list .name")].find((b) => b.textContent.trim() === "out/")?.click(); }); await settle(800);
  await page.evaluate(() => { [...document.querySelectorAll("#desk-pane .ch-desk-list .name")].find((b) => b.textContent.trim() === "whats-new.md")?.click(); }); await settle(1000);
  console.log("files:", await page.evaluate(() => [...document.querySelectorAll("#desk-pane .ch-desk-list .name")].map((b) => b.textContent.trim()).join(", ")), "| preview:", await page.evaluate(() => document.querySelector("#desk-preview pre")?.textContent?.split("\n")[0]));
  await page.screenshot({ path: `${OUT}/${P}console-files.png` });
  await page.evaluate(() => { [...document.querySelectorAll("#desk-pane .ch-desk-list .name")].find((b) => b.textContent.trim() === "release-checklist.html")?.click(); }); await settle(1200);
  console.log("html preview sandboxed:", await page.evaluate(() => document.querySelector("#desk-preview iframe")?.getAttribute("sandbox") === ""));
  await page.screenshot({ path: `${OUT}/${P}console-files-html.png` });
  // the Browser tab: start the stub's browser, take the controls, capture
  await page.evaluate(() => { [...document.querySelectorAll("#console-mode button")].find((b) => b.textContent.includes("Browser"))?.click(); }); await settle(800);
  await page.click("#browser-start"); await settle(1500);
  await page.click("#browser-take"); await settle(800);
  console.log("browser:", await page.evaluate(() => document.querySelector(".ch-browser-bar")?.textContent?.trim().slice(0, 80)), "| frame shown:", await page.evaluate(() => { const i = document.querySelector(".ch-browser-stage img"); return !!i && i.style.display !== "none" && i.naturalWidth > 0; }), "| controls:", await page.evaluate(() => !!document.querySelector("#browser-controls")));
  console.log("handoff banner:", await page.evaluate(() => document.querySelector("#browser-handoff")?.textContent?.trim().slice(0, 120)), "| framed:", await page.evaluate(() => getComputedStyle(document.querySelector(".ch-browser-stage")).boxShadow !== "none"));
  await page.screenshot({ path: `${OUT}/${P}console-browser.png` });
  await page.click("#browser-give-banner"); await settle(400);
  console.log("after hand back: banner gone:", await page.evaluate(() => !document.querySelector("#browser-handoff")), "| controls pill gone:", await page.evaluate(() => !document.querySelector("#browser-controls")));
  // the sign-in card: Trace's container says it waits for a sign-in (its heartbeat); the creator signs it in from the console, the stand-in daemon playing Claude Code
  const tc3 = new C2({ name: "walk-trace-3", version: "0" });
  await tc3.connect(new T2(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${traceTok}` } } }));
  await tc3.callTool({ name: "heartbeat", arguments: { note: "waiting for sign-in: open the agent on the console", auth: { ok: false, method: "none", expiresAt: null } } });
  await tc3.close();
  await page.goto(`${BASE}/console#agents`, { waitUntil: "networkidle0" });   // a real route change: the same hash twice is a same-document navigation
  await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(800);
  console.log("sign-in card:", await page.evaluate(() => document.querySelector("#agent-signin h3")?.textContent?.trim()), "| input hidden:", await page.evaluate(() => !document.querySelector("#console-text")), "| pill:", await page.evaluate(() => document.querySelector(".pill.note")?.textContent?.trim()), "| page:", await page.evaluate(() => `${location.hash} ${document.readyState} signin-page=${!!document.querySelector(".ch-signin")}`));
  await page.screenshot({ path: `${OUT}/${P}console-agent-signin.png` });   // (console-signin.png is the console's own sign-in page, captured at the end)
  await page.click("#agent-signin .btn"); await settle(1200);
  console.log("sign-in step:", await page.evaluate(() => document.querySelector("#agent-signin")?.getAttribute("data-step")), "| page link:", await page.evaluate(() => document.querySelector("#agent-signin a")?.getAttribute("href")));
  await page.screenshot({ path: `${OUT}/${P}console-agent-signin-code.png` });
  await page.type("#signin-code", "walk-code#walk-state"); await page.keyboard.press("Enter"); await settle(1500);
  console.log("signed in:", await page.evaluate(() => `card gone=${!document.querySelector("#agent-signin")}`), "| note:", await page.evaluate(() => document.querySelector(".pill.note")?.textContent?.trim()), "| sign out offered:", await page.evaluate(() => !!document.querySelector("#agent-signout")));
  await page.screenshot({ path: `${OUT}/${P}console-agent-signin-done.png` });
  daemon.close();
}
// how an agent runs: the owner sets the model, the effort and the turn limit on its page; the next heartbeat brings it back
await page.goto(`${BASE}/console#agent=Trace`, { waitUntil: "networkidle0" }); await settle(800);
console.log("agent page:", await page.evaluate(() => `${document.readyState} h2=${document.querySelector(".ch-page h2, h2")?.textContent?.trim().slice(0, 30)} run=${!!document.querySelector("#run-model")}`));
await page.evaluate(() => { const s = document.querySelector("#run-model"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "claude-fable-5-1"); s.dispatchEvent(new Event("change", { bubbles: true })); }); await settle(300);
await page.evaluate(() => { const s = document.querySelector("#run-effort"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "high"); s.dispatchEvent(new Event("change", { bubbles: true })); }); await settle(300);
await page.evaluate(() => { const s = document.querySelector("#run-mode"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "acceptEdits"); s.dispatchEvent(new Event("change", { bubbles: true })); }); await settle(300);
console.log("picked:", await page.evaluate(() => `${document.querySelector("#run-model")?.value} ${document.querySelector("#run-effort")?.value} ${document.querySelector("#run-mode")?.value}`));
await page.evaluate(() => { const i = document.querySelector("#run-turns"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "40"); i.dispatchEvent(new Event("input", { bubbles: true })); }); await settle(300);
await page.evaluate(() => document.querySelector("#run-save").click()); await settle(1500);   // (a puppeteer click or select on this page hangs its protocol call after the first state change; the page itself is fine)
console.log("runs:", await page.evaluate(() => document.querySelector("#agent-model")?.textContent?.trim()));
{
  const { Client: C4 } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport: T4 } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const tc4 = new C4({ name: "walk-trace-4", version: "0" });
  await tc4.connect(new T4(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${traceTok}` } } }));
  const hb = await tc4.callTool({ name: "heartbeat", arguments: { ran: { model: "claude-fable-5-1" }, auth: { ok: true, method: "claude.ai", expiresAt: new Date(Date.now() + 5 * 86400000).toISOString(), plan: "enterprise" }, limits: { source: "endpoint", plan: "enterprise", windows: [
    { key: "five_hour", label: "5-hour", utilization: 0, resetsAt: new Date(Date.now() + 3 * 3600000).toISOString(), status: "allowed" },
    { key: "seven_day", label: "Weekly · all models", utilization: 52, resetsAt: new Date(Date.now() + 2 * 86400000).toISOString(), status: "allowed" },
    { key: "model:fable", label: "Weekly · Fable", utilization: 100, resetsAt: new Date(Date.now() + 2 * 86400000).toISOString(), status: "rejected" },
  ], credits: { used: 2836.89, limit: 10000, currency: "USD", enabled: true } } } });
  console.log("heartbeat run:", JSON.stringify(JSON.parse(hb.content[0].text).run));
  await tc4.close();
}
await page.goto(`${BASE}/console#agents`, { waitUntil: "networkidle0" }); await page.goto(`${BASE}/console#agent=Trace`, { waitUntil: "networkidle0" }); await settle(800);
console.log("runs after heartbeat:", await page.evaluate(() => document.querySelector("#agent-model")?.textContent?.trim()), "| mode:", await page.evaluate(() => document.querySelector("#agent-mode")?.textContent?.trim().slice(0, 60)));
console.log("limits:", await page.evaluate(() => [...document.querySelectorAll("#agent-limits .row")].map((r) => r.textContent.trim().replace(/\s+/g, " ")).join(" | ")));
await page.screenshot({ path: `${OUT}/${P}console-agent-runs.png` });
// the meter under the console's tabs: the run line and the windows, the credits
await page.goto(`${BASE}/console#talk=Trace`, { waitUntil: "networkidle0" }); await settle(1000);
console.log("meter:", await page.evaluate(() => document.querySelector("#console-meter")?.textContent?.trim().replace(/\s+/g, " ")));
await page.screenshot({ path: `${OUT}/${P}console-meter.png` });
await page.goto(`${BASE}/console#projects`, { waitUntil: "networkidle0" }); await settle();
await page.evaluate(() => { [...document.querySelectorAll(".ch-head .btn")].find((b) => b.textContent.includes("New project"))?.click(); }); await settle(400);
console.log("new project drawer:", await page.evaluate(() => document.querySelector(".ch-drawer h2")?.textContent?.trim()));
await page.screenshot({ path: `${OUT}/${P}console-project-new.png` });
await page.goto(`${BASE}/console#governance`, { waitUntil: "networkidle0" }); await settle();
await page.evaluate(() => { [...document.querySelectorAll(".ch-tabs button")].find((b) => b.textContent.includes("Policies"))?.click(); }); await settle(500);
await page.screenshot({ path: `${OUT}/${P}console-governance-policies.png`, fullPage: true });
await page.evaluate(() => { [...document.querySelectorAll(".ch-tabs button")].find((b) => b.textContent.includes("Verdicts"))?.click(); }); await settle(500);
await page.screenshot({ path: `${OUT}/${P}console-governance-verdicts.png`, fullPage: true });
await page.goto(`${BASE}/console#agents`, { waitUntil: "networkidle0" }); await settle();
await page.evaluate(() => { const row = [...document.querySelectorAll("tbody tr")].find((r) => r.textContent.includes("Scope")); row?.click(); }); await settle(600);
console.log("agent page:", await page.evaluate(() => `${location.hash} ${document.querySelector(".ch-page h2")?.textContent?.trim()} back=${document.querySelector(".ch-page .ch-back")?.getAttribute("href")}`));
await page.screenshot({ path: `${OUT}/${P}console-agent-drawer.png` });
await page.goto(`${BASE}/console#messages`, { waitUntil: "networkidle0" }); await settle();
await page.evaluate(() => { document.querySelector("tbody tr")?.click(); }); await settle(600);
await page.screenshot({ path: `${OUT}/${P}console-thread.png` });
await page.deleteCookie({ name: "chorus_session", url: BASE });
await page.goto(`${BASE}/console`, { waitUntil: "networkidle0" }); await settle(300);
await page.screenshot({ path: `${OUT}/${P}console-signin.png` });
await browser.close();
console.log("OK:", OUT);
