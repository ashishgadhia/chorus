// The Artifacts ledger: what an agent made for people, recorded with publish, silently; versions by address; the agent's
// own and a project's, newest first; promotion to Onboarding (the shelf) explicit and a notice; members only; the screen.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";
let h: Harness; let creator: string; let scopeTok: string; let strayTok: string; let scopeId: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  const scope = await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] });
  scopeTok = scope.packet.token; scopeId = scope.packet.you.id;
  strayTok = (await registerAgent(h, creator, { name: "Stray", ownerEmail: CREATOR })).packet.token; // bench only
});
afterAll(async () => { await h.stop(); });
const notices = async (): Promise<string[]> => (await h.api(creator, "GET", "/messages?project=sandbox&limit=50")).body.map((m: any) => m.text as string);

describe("publishing", () => {
  it("records a doc and a page silently; the agent and the project list them newest first", async () => {
    const before = (await notices()).length;
    const scope = await h.agentClient(scopeTok);
    const doc = await h.call(scope, "publish", { project: "sandbox", title: "Canary report", kind: "doc", url: "https://claude.ai/artifact/canary-report", purpose: "What the canaries did this week.", access: "shared with the admins", re: "m-000001" });
    expect(doc).toMatchObject({ project: "sandbox", kind: "doc", version: 1, superseded: false, onboarding: false, by: "Scope" });
    await new Promise((r) => setTimeout(r, 20));
    const page = await h.call(scope, "publish", { project: "sandbox", title: "What's new", kind: "page", path: "out/pages/whats-new.html", purpose: "The week's changes." });
    expect(page).toMatchObject({ kind: "page", path: "out/pages/whats-new.html", url: null, version: 1 });
    const mine = await h.call(scope, "artifacts", {});
    expect(mine.map((a: any) => a.title)).toEqual(["What's new", "Canary report"]);
    const theirs = await h.call(scope, "artifacts", { project: "sandbox", kind: "doc" });
    expect(theirs.map((a: any) => a.title)).toEqual(["Canary report"]);
    await scope.close();
    expect((await notices()).length).toBe(before);   // silent: not a notice
    const console_ = (await h.api(creator, "GET", "/projects/sandbox/artifacts")).body as any[];
    expect(console_.map((a) => a.title)).toEqual(["What's new", "Canary report"]);
    expect(console_[0].open).toBe(`/api/console/agents/${encodeURIComponent(scopeId)}/desk/file?path=out%2Fpages%2Fwhats-new.html`);
    expect(console_[1].open).toBe("https://claude.ai/artifact/canary-report");
  });

  it("the same address again is a new version, the earlier one superseded; the same thread naming it again is one record", async () => {
    const scope = await h.agentClient(scopeTok);
    const again = await h.call(scope, "publish", { project: "sandbox", title: "Canary report", kind: "doc", url: "https://claude.ai/artifact/canary-report", re: "m-000001" });
    expect(again.version).toBe(1);   // the thread that made it names it again
    const v2 = await h.call(scope, "publish", { project: "sandbox", title: "Canary report, revised", kind: "doc", url: "https://claude.ai/artifact/canary-report", re: "m-000002" });
    expect(v2).toMatchObject({ version: 2, supersedes: again.id });
    const current = await h.call(scope, "artifacts", { project: "sandbox", kind: "doc" });
    expect(current.map((a: any) => [a.title, a.version])).toEqual([["Canary report, revised", 2]]);
    const all = await h.call(scope, "artifacts", { project: "sandbox", kind: "doc", all: true });
    expect(all.map((a: any) => [a.version, a.superseded])).toEqual([[2, false], [1, true]]);
    await scope.close();
  });

  it("is for members, with the screen on the words", async () => {
    const stray = await h.agentClient(strayTok);
    await expect(h.call(stray, "publish", { project: "sandbox", title: "Nope", kind: "link", url: "https://example.org/x" })).rejects.toThrow(/not_member|member/);
    await stray.close();
    const scope = await h.agentClient(scopeTok);
    await expect(h.call(scope, "publish", { project: "sandbox", title: "Keys", kind: "link", url: "https://example.org/k", purpose: "token = sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ" })).rejects.toThrow(/secret_shape/);
    await expect(h.call(scope, "publish", { project: "sandbox", title: "Climb", kind: "page", path: "out/../in/x.html" })).rejects.toThrow(/climbing|invalid/);
    await expect(h.call(scope, "publish", { project: "sandbox", title: "Nowhere", kind: "link" })).rejects.toThrow(/address|invalid/);
    await scope.close();
  });
});

describe("promotion to Onboarding", () => {
  it("is explicit, by the console or the agent on a person's word, and a notice; the artifact says so; twice is refused", async () => {
    const list = (await h.api(creator, "GET", "/projects/sandbox/artifacts")).body as any[];
    const page = list.find((a) => a.kind === "page");
    const promoted = await h.api(creator, "POST", `/projects/sandbox/artifacts/${page.id}/promote`, { purpose: "Read this first: the week's changes." });
    expect(promoted.status).toBe(200); expect(promoted.body.onboarding).toBe(true);
    const p = (await h.api(creator, "GET", "/projects")).body.find((x: any) => x.name === "sandbox");
    expect(p.shelf.map((s: any) => s.title)).toEqual(["What's new"]);
    expect(p.shelf[0]).toMatchObject({ purpose: "Read this first: the week's changes.", access: "on the console: the agent's desk" });
    expect(p.shelf[0].url).toContain(`/api/console/agents/${encodeURIComponent(scopeId)}/desk/file?path=out%2Fpages%2Fwhats-new.html`);
    const texts = await notices();
    expect(texts.some((t) => /put "What's new" on Onboarding of sandbox\. Read this first/.test(t))).toBe(true);
    expect((await h.api(creator, "POST", `/projects/sandbox/artifacts/${page.id}/promote`, {})).status).toBe(409);
    const scope = await h.agentClient(scopeTok);
    const doc = (await h.call(scope, "artifacts", { project: "sandbox", kind: "doc" }))[0];
    const r = await h.call(scope, "onboarding", { project: "sandbox", promote: doc.id, purpose: "The weekly report, for context." });
    expect(r.shelf.map((s: any) => s.title)).toEqual(["What's new", "Canary report, revised"]);
    expect((await h.call(scope, "artifacts", { project: "sandbox", kind: "doc" }))[0].onboarding).toBe(true);
    expect((await h.call(scope, "shelf", { project: "sandbox" })).shelf.length).toBe(2);   // shelf stays as the alias
    await scope.close();
  });
});
