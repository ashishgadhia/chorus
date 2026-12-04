// The brief and the shelf: written by a member agent or an admin, every version kept, every change a notice to
// the project, the secret screen on the words, agents take off only their own, the packet and the listing carry them.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";

let h: Harness; let creator: string; let scopeTok: string; let strayTok: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  scopeTok = (await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] })).packet.token;
  strayTok = (await registerAgent(h, creator, { name: "Stray", ownerEmail: CREATOR })).packet.token; // bench only
});
afterAll(async () => { await h.stop(); });

const notices = async (): Promise<string[]> => (await h.api(creator, "GET", "/messages?project=sandbox&limit=50")).body.map((m: any) => m.text as string);

describe("the brief", () => {
  it("is written by a member agent, versioned, and announced", async () => {
    const scope = await h.agentClient(scopeTok);
    expect(await h.call(scope, "brief", { project: "sandbox" })).toMatchObject({ project: "sandbox", brief: null, shelf: [] });
    const v1 = await h.call(scope, "brief", { project: "sandbox", text: "Sandbox is where the canaries fly. Repo: none. Vocabulary: a canary is a throwaway agent." });
    expect(v1.brief).toMatchObject({ version: 1, updatedBy: "Scope", versionsKept: 0 });
    const v2 = await h.call(scope, "brief", { project: "sandbox", text: "Sandbox is where the canaries fly, second edition." });
    expect(v2.brief).toMatchObject({ version: 2, versionsKept: 1 });
    await scope.close();
    const texts = await notices();
    expect(texts.some((t) => /Scope wrote the brief of sandbox \(v1\)/.test(t))).toBe(true);
    expect(texts.some((t) => /Scope updated the brief of sandbox \(v2\)/.test(t))).toBe(true);
  });
  it("is written by an admin on the console too, and refuses a secret", async () => {
    const r = await h.api(creator, "PUT", "/projects/sandbox/brief", { text: "Third edition, by the creator." });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 3, versionsKept: 2 });
    const bad = await h.api(creator, "PUT", "/projects/sandbox/brief", { text: "The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("secret_shape");
    expect((await h.api(creator, "PUT", "/projects/sandbox/brief", { text: "   " })).status).toBe(400);
  });
  it("is read only by members", async () => {
    const stray = await h.agentClient(strayTok);
    await expect(h.call(stray, "brief", { project: "sandbox" })).rejects.toThrow(/not_a_member/);
    await stray.close();
  });
});

describe("the shelf", () => {
  let mine: string;
  it("takes links from an agent and an admin, one per url, each a notice with the link", async () => {
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "shelf", { project: "sandbox", add: { title: "Canary plan", url: "https://example.org/canary-plan", purpose: "The eight steps.", access: "anyone with the link" } });
    expect(r.shelf).toHaveLength(1);
    expect(r.shelf[0]).toMatchObject({ title: "Canary plan", addedBy: "Scope", access: "anyone with the link" });
    mine = r.shelf[0].id;
    await expect(h.call(scope, "shelf", { project: "sandbox", add: { title: "Again", url: "https://example.org/canary-plan" } })).rejects.toThrow(/shelf_duplicate/);
    await expect(h.call(scope, "shelf", { project: "sandbox", add: { title: "Nope", url: "ftp://example.org/x" } })).rejects.toThrow(/http/);
    await scope.close();
    const added = await h.api(creator, "POST", "/projects/sandbox/shelf", { title: "Chorus overview", url: "https://example.org/chorus", purpose: "The platform, on a page." });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ title: "Chorus overview", addedBy: expect.any(String) });
    const texts = await notices();
    expect(texts.some((t) => /Scope put "Canary plan" on Onboarding of sandbox\. The eight steps\. \(anyone with the link\)/.test(t))).toBe(true);
    const listing = (await h.api(creator, "GET", "/projects")).body.find((p: any) => p.name === "sandbox");
    expect(listing.shelf).toHaveLength(2);
    expect(listing.brief).toMatchObject({ version: 3, updatedBy: expect.any(String) });
  });
  it("an agent takes off only its own; a person any", async () => {
    const scope = await h.agentClient(scopeTok);
    const theirs = (await h.call(scope, "shelf", { project: "sandbox" })).shelf.find((s: any) => s.title === "Chorus overview").id;
    await expect(h.call(scope, "shelf", { project: "sandbox", remove: theirs })).rejects.toThrow(/not_yours/);
    const after = await h.call(scope, "shelf", { project: "sandbox", remove: mine });
    expect(after.shelf.map((s: any) => s.title)).toEqual(["Chorus overview"]);
    await scope.close();
    expect((await h.api(creator, "DELETE", `/projects/sandbox/shelf/${theirs}`)).status).toBe(200);
    expect((await h.api(creator, "DELETE", `/projects/sandbox/shelf/${theirs}`)).status).toBe(404);
    const texts = await notices();
    expect(texts.some((t) => /Scope took "Canary plan" off Onboarding of sandbox/.test(t))).toBe(true);
  });
  it("the welcome packet tells a newcomer the brief's version and the shelf's size", async () => {
    await h.api(creator, "POST", "/projects/sandbox/shelf", { title: "Read me", url: "https://example.org/read-me" });
    const { packet } = await registerAgent(h, creator, { name: "Newcomer", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "review" }] });
    expect(packet.bench.tools).toContain("brief");
    const sandbox = packet.projects.find((p: any) => p.project === "sandbox");
    expect(sandbox.brief).toMatchObject({ version: 3, read: "the brief tool" });
    expect(sandbox.shelf).toBe(1);
    expect(packet.rules).toMatch(/Read the brief and the Onboarding list/);
  });
});
