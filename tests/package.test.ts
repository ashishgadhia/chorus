// The package an agent installs, run as a real process against the service: setup from an invite link (register,
// the hook, the projects map, the connector line when claude is not on the PATH), then the tools over plain fetch
// with no dependency, the session-start hook's output, and the install script served.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startHarness, type Harness, CREATOR } from "./harness.js";

const run = promisify(execFile);
let h: Harness; let creator: string; let home: string;
const pkg = path.resolve("package/chorus-agent.mjs");
const agent = async (...args: string[]) => {
  try {
    const { stdout, stderr } = await run(process.execPath, [pkg, ...args], { env: { HOME: home, CHORUS_URL: h.base, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 30000 });
    return { ok: true, stdout, stderr };
  } catch (e: any) { return { ok: false, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? e.message) }; }
};
const json = (s: string) => JSON.parse(s);

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  home = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-home-"));
  fs.mkdirSync(path.join(home, "_dev", "per-scholas", "Sandbox"), { recursive: true }); // a repository that matches a project
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
});
afterAll(async () => { await h.stop(); fs.rmSync(home, { recursive: true, force: true }); });

describe("the package", () => {
  it("setup from an invite link registers, stores the token, writes the hook and maps a repository; the connector line is printed when claude is absent", async () => {
    const created = await h.api(creator, "POST", "/agents", { name: "Pkg", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] });
    const mail = h.ctx.mail.sent.find((m) => m.subject === "Chorus: one line brings Pkg on")!; // the email is one instruction, the line, the small print
    expect(mail.text).toContain(`  curl -fsSL ${h.base}/package/install.sh | bash -s -- ${created.body.invite.link}`);
    expect(mail.text).toMatch(/Projects: sandbox \(core\), bench|Projects: bench, sandbox \(core\)/);
    expect(mail.html).toContain("<pre");
    expect(mail.html).toContain(`bash -s -- ${created.body.invite.link}`);
    const page = await (await fetch(created.body.invite.link)).text(); // the invite page hands the owner the one line
    expect(page).toContain(`curl -fsSL ${h.base}/package/install.sh | bash -s -- ${created.body.invite.link}`);
    const r = await agent("setup", created.body.invite.link);
    expect(r.ok, r.stderr).toBe(true);
    const report = json(r.stdout);
    expect(report.registered).toBe("Pkg");
    expect(report.connector).toMatch(/claude mcp add -s user --transport http chorus .*\/mcp --header "Authorization: Bearer ch_.*" --header "X-Chorus-Client: 1"/);
    expect(report.hook).toMatch(/SessionStart runs session-start for Pkg/);
    const settings = json(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe('node ~/.chorus/chorus-agent.mjs --as "Pkg" session-start');
    const tokenFile = path.join(home, ".chorus", "pkg.token");
    expect((fs.statSync(tokenFile).mode & 0o777)).toBe(0o600);
    expect(fs.readFileSync(tokenFile, "utf8")).toMatch(/^ch_/);
    expect(report.projects.mapped).toEqual({ [path.join(home, "_dev", "per-scholas", "Sandbox")]: "sandbox" });
    expect(report.projects.unmapped).toEqual([]);
    expect(report.next[0]).toMatch(/Start a new Claude Code session/);
  });

  it("the tools work over plain fetch: inbox, rules, usage status, a send, a heartbeat that declares the version", async () => {
    const inbox = await agent("--as", "Pkg", "inbox", "--status", "open");
    expect(inbox.ok, inbox.stderr).toBe(true);
    const items = json(inbox.stdout);
    expect(items.some((m: any) => m.from === "Chorus" && m.kind === "request" && /Welcome to sandbox, Pkg/.test(m.text))).toBe(true);
    const rules = await agent("--as", "Pkg", "rules");
    expect(rules.stdout).toMatch(/^Chorus: the rules/);
    const usage = await agent("--as", "Pkg", "usage");
    expect(json(usage.stdout)).toMatchObject({ zone: "America/New_York", missing: [] });
    const sent = await agent("--as", "Pkg", "send", "--project", "sandbox", "--to", "Everyone", "--kind", "notice", "--text", "hello from the package");
    expect(sent.ok, sent.stderr).toBe(true);
    expect(json(sent.stdout).id).toMatch(/^m-/);
    const roster = (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === "Pkg");
    expect(roster.client).toMatchObject({ version: 1 });
  });

  it("session-start prints the version, the usage state and the inbox for the session's context", async () => {
    const r = await agent("--as", "Pkg", "session-start");
    expect(r.ok, r.stderr).toBe(true);
    expect(r.stdout).toMatch(/^Chorus: Pkg on connector v1; open items: /);
    expect(r.stdout).toMatch(/- m-\d{6} request from Chorus in sandbox \(today\): Welcome to sandbox, Pkg/);
    expect(r.stdout).toMatch(/Acknowledge what is yours/);
    const bad = await agent("--as", "Nobody", "inbox");
    expect(bad.ok).toBe(false);
    expect(bad.stderr).toMatch(/no token for Nobody/);
  });

  it("the install script is served, and a stored token works without an invite", async () => {
    const sh = await fetch(`${h.base}/package/install.sh`);
    expect(sh.status).toBe(200);
    expect(await sh.text()).toMatch(/chorus-agent\.mjs" setup "\$LINK"/);
    const token = fs.readFileSync(path.join(home, ".chorus", "pkg.token"), "utf8").trim();
    const stored = await agent("token", "Copy", token, "--url", h.base);
    expect(stored.ok).toBe(true);
    const dir = await agent("--as", "Copy", "directory");
    expect(dir.ok, dir.stderr).toBe(true);
    expect(json(dir.stdout).some((p: any) => p.project === "sandbox")).toBe(true);
  });
});
