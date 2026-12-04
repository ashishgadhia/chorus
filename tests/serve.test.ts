// The agent server: the connector's serve mode run as a process against the service with the stand-in runner. A
// question from a person is acknowledged, answered in the thread and marked done; a welcome from Chorus is done
// without an answer back; the served record keeps the thread's session; a second pass serves nothing twice.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHarness, type Harness, CREATOR } from "./harness.js";

const run = promisify(execFile);
let h: Harness; let creator: string; let home: string; let extraEnv: Record<string, string> = {};
const pkg = path.resolve("package/chorus-agent.mjs");
const agent = async (...args: string[]) => {
  try { const { stdout, stderr } = await run(process.execPath, [pkg, ...args], { env: { HOME: home, CHORUS_URL: h.base, PATH: "/usr/bin:/bin", ...extraEnv }, encoding: "utf8", timeout: 60000 }); return { ok: true, stdout, stderr }; }
  catch (e: any) { return { ok: false, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message) }; }
};

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  home = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-serve-"));
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  await h.api(creator, "PUT", "/projects/sandbox/brief", { text: "Sandbox: where the canaries fly." });
  const created = await h.api(creator, "POST", "/agents", { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "tester" }] });
  const r = await agent("setup", created.body.invite.link);
  if (!r.ok) throw new Error(r.stderr);
});
afterAll(async () => { await h.stop(); fs.rmSync(home, { recursive: true, force: true }); });

describe("serve", () => {
  it("answers a person's question in the thread, closes the welcomes, and keeps the session per thread", async () => {
    const q = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "What is two plus two?", priority: "now" });
    expect(q.status).toBe(201);
    const r = await agent("--as", "Canary", "serve", "--once", "--runner", "echo", "--no-usage");
    expect(r.ok, r.stderr).toBe(true);
    const report = JSON.parse(r.stdout);
    expect(report.served).toBe(3); // the question and the two welcomes (bench, sandbox)
    const thread = (await h.api(creator, "GET", `/messages/${q.body.id}/thread`)).body as any[];
    expect(thread).toHaveLength(2);
    expect(thread[1]).toMatchObject({ from: "Canary", kind: "answer", re: q.body.id });
    expect(thread[1].text).toBe("echo: What is two plus two?");
    expect(thread[0].recipients[0]).toMatchObject({ name: "Canary", status: "done" });
    expect(thread[0].recipients[0].resolution).toBe("echo: What is two plus two?");
    const projects = (await h.api(creator, "GET", "/projects")).body as any[];
    expect(projects.find((p) => p.name === "sandbox").agents[0].onboarding).toBe("done");
    const served = JSON.parse(fs.readFileSync(path.join(home, ".chorus", "canary.served.json"), "utf8"));
    expect(served.sessions[q.body.id]).toBe("echo-session");
    expect(Object.keys(served.handled)).toHaveLength(3);
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body as any[];
    expect(bench.some((m) => m.from === "Canary" && m.kind === "answer")).toBe(false); // nothing is sent back to Chorus itself
  });

  it("serves nothing twice, and a follow-up in the thread continues it", async () => {
    const again = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "echo", "--no-usage")).stdout);
    expect(again.served).toBe(0);
    const root = (await h.api(creator, "GET", "/messages?project=sandbox&kind=question&limit=5")).body[0];
    const follow = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "And three plus three?", re: root.id, priority: "now" });
    const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "echo", "--no-usage")).stdout);
    expect(r.served).toBe(1);
    const thread = (await h.api(creator, "GET", `/messages/${root.id}/thread`)).body as any[];
    expect(thread.map((m: any) => m.kind)).toEqual(["question", "answer", "question", "answer"]);
    expect(thread[3].text).toBe("echo: And three plus three?");
    expect(follow.status).toBe(201);
  });

  it("a claude.ai sign-in token in the environment counts as signed in, and the report and the heartbeat note say so", async () => {
    extraEnv = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-a-token-for-the-test" };
    try {
      const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "echo", "--no-usage")).stdout);
      expect(r.auth).toBe("signed in (claude.ai token)");
      const roster = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Canary");
      expect(roster.note.text).toBe("signed in (claude.ai token)");
      expect(roster.auth).toMatchObject({ ok: true, method: "claude.ai token", expiresAt: null });
    } finally { extraEnv = {}; }
  });

  it("notices a sign-in and a sign-out within a pass, by Claude Code's credentials file, and the heartbeat says so", async () => {
    // a stand-in Claude Code on the path: signed in exactly when the credentials file exists
    const bin = path.join(home, "bin"); fs.mkdirSync(bin, { recursive: true });
    const creds = path.join(home, ".claude", ".credentials.json"); fs.mkdirSync(path.dirname(creds), { recursive: true }); fs.rmSync(creds, { force: true });
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then\n  if [ -f "$HOME/.claude/.credentials.json" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"2026-12-29T00:00:00.000Z"}'; else echo '{"loggedIn":false,"authMethod":"none"}'; fi\n  exit 0\nfi\necho "unexpected: $*" >&2; exit 1\n`, { mode: 0o755 });
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [pkg, "--as", "Canary", "serve", "--runner", "claude", "--every", "1", "--no-usage"], { env: { HOME: home, CHORUS_URL: h.base, PATH: `${bin}:/usr/bin:/bin` }, stdio: ["ignore", "ignore", "pipe"] });
    let log = ""; child.stderr.on("data", (d) => { log += d; });
    const until = async (pred: (row: any) => boolean, what: string) => {
      for (let i = 0; i < 40; i++) { const row = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Canary"); if (pred(row)) return row; await new Promise((r) => setTimeout(r, 250)); }
      throw new Error(`never saw ${what}; connector said: ${log.slice(-400)}`);
    };
    try {
      const waiting = await until((r) => r.auth && !r.auth.ok && r.auth.method === "none", "waiting for sign-in");
      expect(waiting.note.text).toBe("waiting for sign-in: open the agent on the console");
      fs.writeFileSync(creds, JSON.stringify({ claudeAiOauth: { accessToken: "not-a-real-token" } }), { mode: 0o600 });
      const signedIn = await until((r) => r.auth?.ok === true, "signed in");
      expect(signedIn.auth).toMatchObject({ ok: true, method: "claude.ai", expiresAt: "2026-12-29T00:00:00.000Z" });
      expect(signedIn.note.text).toBe("signed in (claude.ai), expires 2026-12-29");
      fs.rmSync(creds);
      const signedOut = await until((r) => r.auth?.ok === false, "signed out");
      expect(signedOut.note.text).toBe("waiting for sign-in: open the agent on the console");
    } finally { child.kill(); fs.rmSync(creds, { force: true }); }
  });

  it("streams: the answer as it grows and the step the run is on show in the thread while the item is open, and are gone once it is done", async () => {
    // a stand-in Claude Code that streams a run slowly: a first turn with a tool use, a second turn, the result
    const bin = path.join(home, "bin-stream"); fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `echo '{"type":"system","subtype":"init","session_id":"s-stream"}'`,
      `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Looking at the sandbox first."},{"type":"tool_use","name":"Read","input":{"file_path":"/tmp/notes.md"}}]},"session_id":"s-stream"}'`,
      "sleep 3",
      `echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Three plus three is six."}]},"session_id":"s-stream"}'`,
      "sleep 3",
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":2,"result":"Three plus three is six.","session_id":"s-stream","total_cost_usd":0.01,"usage":{"input_tokens":10,"output_tokens":5}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "What is three plus three, slowly?", priority: "now" });
    expect(asked.status).toBe(201);
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [pkg, "--as", "Canary", "serve", "--runner", "claude", "--every", "1", "--no-usage"], { env: { HOME: home, CHORUS_URL: h.base, PATH: `${bin}:/usr/bin:/bin` }, stdio: ["ignore", "ignore", "pipe"] });
    let log = ""; child.stderr.on("data", (d) => { log += d; });
    const threadOf = async () => (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
    const until = async (pred: (t: any[]) => boolean, what: string) => { for (let i = 0; i < 60; i++) { const t = await threadOf(); if (pred(t)) return t; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`never saw ${what}; connector said: ${log.slice(-400)}`); };
    try {
      const inFlight = await until((t) => !!t[0].progress?.text, "progress");
      expect(inFlight[0].progress).toMatchObject({ by: "Canary", text: "Looking at the sandbox first.", step: "Read /tmp/notes.md" });
      const grown = await until((t) => /six/.test(t[0].progress?.text ?? ""), "the answer growing");
      expect(grown[0].progress.text).toBe("Looking at the sandbox first.\n\nThree plus three is six.");
      const answered = await until((t) => t.some((m) => m.kind === "answer"), "the answer");
      expect(answered.find((m) => m.kind === "answer").text).toBe("Three plus three is six.");
      expect(answered[0].progress).toBeNull();
      expect(answered[0].recipients.find((r: any) => r.name === "Canary").status).toBe("done");
    } finally { child.kill(); }
  });

  it("an attachment on a question lands in the in tray and the prompt names it", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const up = await fetch(`${h.base}/api/console/files?project=sandbox&name=shot.png&type=image/png`, { method: "PUT", headers: { cookie: creator, "content-type": "application/octet-stream" }, body: png });
    const f = await up.json() as { id: string };
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "What is in this screenshot?", priority: "now", attachments: [f.id] });
    expect(asked.status).toBe(201);
    const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "echo", "--no-usage")).stdout);
    expect(r.served).toBe(1);
    const saved = path.join(home, "in", asked.body.id, "shot.png");   // the in tray: what the owner hands the agent, by message
    expect(fs.existsSync(saved)).toBe(true); expect(fs.readFileSync(saved).equals(png)).toBe(true);
    const answer = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body.find((m: any) => m.kind === "answer");
    expect(answer.text).toBe(`echo: What is in this screenshot?\n\nAttachments, saved on this machine:\n- ${saved} (image/png, 1 KB)`);
  });

  it("a reply that names a file on this machine as a markdown image attaches it; the reply keeps the name", async () => {
    const bin = path.join(home, "bin-attach"); fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(home, "shots"), { recursive: true });
    fs.writeFileSync(path.join(home, "shots", "dash.png"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Here is the capture: ![the dashboard](shots/dash.png) and the docs: [the spec](https://example.org/spec)","session_id":"s-attach","total_cost_usd":0.01,"usage":{}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Show me the dashboard.", priority: "now" });
    const prev = extraEnv; extraEnv = { PATH: `${bin}:/usr/bin:/bin` };
    try {
      const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "claude", "--no-usage")).stdout);
      expect(r.served).toBe(1);
    } finally { extraEnv = prev; }
    const answer = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body.find((m: any) => m.kind === "answer");
    expect(answer.text).toBe("Here is the capture: the dashboard (dash.png, attached) and the docs: [the spec](https://example.org/spec)");
    expect(answer.attachments).toHaveLength(1); expect(answer.attachments[0]).toMatchObject({ name: "dash.png", type: "image/png", size: 16 });
    expect((await fetch(`${h.base}/api/console/files/${answer.attachments[0].id}`, { headers: { cookie: creator } })).status).toBe(200);
  });

  it("the trays are named from the home wherever the run sits: out/… attaches from a run in the work folder, bare, as ~/out/… or as a link", async () => {
    const bin = path.join(home, "bin-trays"); fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(home, "work"), { recursive: true }); fs.mkdirSync(path.join(home, "out", "shots"), { recursive: true });
    const jpg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");
    for (const f of ["shots/a.jpg", "shots/b.jpg", "c.jpg"]) fs.writeFileSync(path.join(home, "out", f), jpg);
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `pwd > "${path.join(home, "ran-in")}"`,
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Three shots: ![the first](out/shots/a.jpg), then out/shots/b.jpg and ~/out/c.jpg. Nothing at out/shots/none.jpg.","session_id":"s-trays","total_cost_usd":0.01,"usage":{}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Three screenshots, please.", priority: "now" });
    const prev = extraEnv; extraEnv = { PATH: `${bin}:/usr/bin:/bin`, CHORUS_WORKDIR: path.join(home, "work"), CHORUS_OUT: path.join(home, "out") };
    try {
      const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "claude", "--no-usage")).stdout);
      expect(r.served).toBeGreaterThanOrEqual(1);   // alone, the run also serves what earlier tests would have
    } finally { extraEnv = prev; }
    expect(fs.realpathSync(fs.readFileSync(path.join(home, "ran-in"), "utf8").trim())).toBe(fs.realpathSync(path.join(home, "work")));   // the run sat in the work folder
    const answer = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body.find((m: any) => m.kind === "answer");
    expect(answer.text).toBe("Three shots: the first (a.jpg, attached), then out/shots/b.jpg and ~/out/c.jpg. Nothing at out/shots/none.jpg.");
    expect(answer.attachments.map((a: any) => a.name)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(answer.attachments.every((a: any) => a.type === "image/jpeg" && a.size === jpg.length)).toBe(true);
  });

  it("what an answer names for people goes on the Artifacts ledger on its own: a Claude Doc link and a page under out/pages", async () => {
    const bin = path.join(home, "bin-artifacts"); fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(home, "out", "pages"), { recursive: true });
    fs.writeFileSync(path.join(home, "out", "pages", "whats-new.html"), "<!doctype html><title>What's new</title><p>This week.</p>");
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Done: the guide is a Claude Doc, [What is new this week](https://claude.ai/artifact/Guide1abc), and the same as a page at out/pages/whats-new.html. A missing one, out/pages/not-there.html, is not recorded.","session_id":"s-artifacts","total_cost_usd":0.01,"usage":{}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Where is the guide?", priority: "now" });
    const prev = extraEnv; extraEnv = { PATH: `${bin}:/usr/bin:/bin`, CHORUS_WORKDIR: path.join(home, "work"), CHORUS_OUT: path.join(home, "out") };
    try {
      const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "claude", "--no-usage")).stdout);
      expect(r.served).toBeGreaterThanOrEqual(1);
    } finally { extraEnv = prev; }
    const ledger = (await h.api(creator, "GET", "/projects/sandbox/artifacts")).body as any[];
    const titles = ledger.map((a) => [a.kind, a.title, a.url ?? a.path, a.re]);
    expect(titles).toContainEqual(["doc", "What is new this week", "https://claude.ai/artifact/Guide1abc", asked.body.id]);
    expect(titles).toContainEqual(["page", "whats new", "out/pages/whats-new.html", asked.body.id]);
    expect(ledger.some((a) => String(a.path).includes("not-there"))).toBe(false);
    const texts = (await h.api(creator, "GET", "/messages?project=sandbox&limit=50")).body.map((m: any) => m.text as string);
    expect(texts.some((t: string) => /on Onboarding of/.test(t))).toBe(false);   // publishing is silent
  });

  it("a run the last process left in flight (a restart mid-run) is started over, the thread told, instead of staying frozen", async () => {
    const bin = path.join(home, "bin-orphan"); fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Second time around: done.","session_id":"s-orphan","total_cost_usd":0.01,"usage":{}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Start, then survive a restart.", priority: "now" });
    await agent("--as", "Canary", "ack", asked.body.id);   // as the first run did: acknowledged, so the inbox's open list no longer carries it
    // the state the dead process left behind: the item started, never finished, no hold waiting
    const served = path.join(home, ".chorus", "Canary.served.json");
    const state = fs.existsSync(served) ? JSON.parse(fs.readFileSync(served, "utf8")) : { handled: {}, sessions: {} };
    state.handled[asked.body.id] = { startedAt: new Date(Date.now() - 60000).toISOString() };
    fs.mkdirSync(path.dirname(served), { recursive: true }); fs.writeFileSync(served, JSON.stringify(state));
    const prev = extraEnv; extraEnv = { PATH: `${bin}:/usr/bin:/bin`, CHORUS_WORKDIR: path.join(home, "work") };
    try {
      const r = JSON.parse((await agent("--as", "Canary", "serve", "--once", "--runner", "claude", "--no-usage")).stdout);
      expect(r.served).toBeGreaterThanOrEqual(1);
    } finally { extraEnv = prev; }
    const thread = (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
    expect(thread.find((m) => m.kind === "answer")?.text).toBe("Second time around: done.");
    const after = JSON.parse(fs.readFileSync(served, "utf8"));
    expect(after.handled[asked.body.id].doneAt).toBeTruthy();
  });

  it("a run that asks for a permission stops for the word; the item waits; the owner's word resumes it with exactly what was allowed", async () => {
    // a stand-in Claude Code: on its first run it asks Chorus for Bash (as the permission prompt tool would, by plain HTTP) and
    // stops; resumed, it reports the result
    const bin = path.join(home, "bin-hold"); fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/bin/sh",
      `if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi`,
      `printf '%s\\n' "$*" >> "$HOME/claude-args.log"`,
      `case "$*" in *--resume*) echo '{"type":"result","subtype":"success","is_error":false,"num_turns":2,"result":"The tests pass: 212.","session_id":"s-hold","total_cost_usd":0.01,"usage":{}}'; exit 0;; esac`,
      `TOKEN=$(cat "$HOME/.chorus/canary.token")`,
      `curl -s -o /dev/null -X POST "$CHORUS_URL/mcp" -H "content-type: application/json" -H "accept: application/json, text/event-stream" -H "authorization: Bearer $TOKEN" -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask","arguments":{"tool_name":"Bash","input":{"command":"npm test"},"tool_use_id":"tu_1","waitSeconds":1}}}'`,
      `echo '{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"I need to run npm test; I asked for the word and wait for it.","session_id":"s-hold","total_cost_usd":0.01,"usage":{}}'`,
      "",
    ].join("\n"), { mode: 0o755 });
    const asked = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Do the tests pass?", priority: "now" });
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [pkg, "--as", "Canary", "serve", "--runner", "claude", "--every", "1", "--no-usage"], { env: { HOME: home, CHORUS_URL: h.base, PATH: `${bin}:/usr/bin:/bin` }, stdio: ["ignore", "ignore", "pipe"] });
    let log = ""; child.stderr.on("data", (d) => { log += d; });
    const threadOf = async () => (await h.api(creator, "GET", `/messages/${asked.body.id}/thread`)).body as any[];
    const until = async <T,>(fn: () => Promise<T | undefined | null | false>, what: string): Promise<T> => { for (let i = 0; i < 80; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`never saw ${what}; connector said: ${log.slice(-600)}`); };
    try {
      const hold = await until(async () => (await threadOf()).find((m) => m.permission && !m.permission.decision), "the hold");
      expect(hold.permission.summary).toBe("Bash npm test");
      const interim = await until(async () => (await threadOf()).find((m) => m.kind === "answer"), "the interim answer");
      expect(interim.text).toBe("I need to run npm test; I asked for the word and wait for it.");
      expect((await threadOf())[0].recipients.find((r: any) => r.name === "Canary").status).toBe("ack");   // the item waits, not done
      expect((await h.api(creator, "POST", `/messages/${hold.id}/permission`, { decision: "allow" })).status).toBe(200);
      const final = await until(async () => (await threadOf()).find((m) => m.kind === "answer" && /212/.test(m.text)), "the final answer");
      expect(final.text).toBe("The tests pass: 212.");
      await until(async () => (await threadOf())[0].recipients.find((r: any) => r.name === "Canary").status === "done", "the item done");
      const args = fs.readFileSync(path.join(home, "claude-args.log"), "utf8");
      expect(args).toMatch(/--permission-prompt-tool mcp__chorus__ask/);
      expect(args).toMatch(/--resume s-hold/);
      expect(args).toMatch(/--allowedTools Bash\(npm test\)/);
    } finally { child.kill(); fs.rmSync(path.join(home, "claude-args.log"), { force: true }); }
  });
});
