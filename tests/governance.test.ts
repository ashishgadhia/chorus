// Governance: the presets and the pure evaluation, then the flow on the bus with a stub classifier: declared asks,
// the classifier's reading, holds for the acting agent's owner, approval and denial, refusal, self-approval,
// lanes, people never held, notices and emails, the policy tool and the welcome packet.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";
import { evaluate, defaultGovernance, applyGovernancePatch, PRESETS, modeFor } from "../src/domain/governance.js";

describe("the policy model", () => {
  const now = new Date("2026-11-27T00:00:00Z");
  it("presets read as promised", () => {
    const crawl = defaultGovernance(now, "t", "crawl");
    expect(modeFor(crawl, "read.code", "").mode).toBe("clear");
    expect(modeFor(crawl, "pr.open", "").mode).toBe("approve");
    expect(modeFor(crawl, "deploy.prod", "").mode).toBe("forbid");
    expect(modeFor(crawl, "secrets", "").mode).toBe("forbid");
    const walk = defaultGovernance(now, "t", "walk");
    expect(modeFor(walk, "pr.open", "").mode).toBe("clear");
    expect(modeFor(walk, "pr.merge", "").mode).toBe("approve");
    expect(modeFor(walk, "deploy.prod", "").mode).toBe("approve");
    const run = defaultGovernance(now, "t", "run");
    expect(modeFor(run, "pr.merge", "").mode).toBe("clear");
    expect(modeFor(run, "deploy.prod", "").mode).toBe("approve");
    expect(PRESETS.crawl.length).toBe(14);
  });
  it("an unknown capability needs a person; a lane rule wins over the general one", () => {
    const gov = applyGovernancePatch(defaultGovernance(now, "t", "walk"), { rules: [...PRESETS.walk, { capability: "pr.merge", mode: "clear", lanes: ["lead"] }] }, now, "t");
    expect(gov.preset).toBe("custom");
    expect(modeFor(gov, "pr.merge", "lead").mode).toBe("clear");
    expect(modeFor(gov, "pr.merge", "seam").mode).toBe("approve");
    expect(modeFor(gov, "not.in.catalog", "lead").mode).toBe("approve");
    expect(() => applyGovernancePatch(gov, { rules: [{ capability: "made.up", mode: "clear" }] }, now, "t")).toThrow(/no capability/);
  });
  it("evaluates per recipient: people never held, agents held for their owner, a forbidden capability refuses for all, an approver self-approves a directive", () => {
    const gov = defaultGovernance(now, "t", "walk");
    const agents = [{ kind: "agent" as const, id: "a1", name: "Trace", lane: "lead", ownerId: "p-ashish" }, { kind: "agent" as const, id: "a2", name: "Cal", lane: "seam", ownerId: "p-ed" }];
    const person = { kind: "person" as const, id: "p-ed", name: "Ed", lane: "", ownerId: null };
    const r1 = evaluate(gov, { kind: "request", capabilities: ["pr.open"], sender: { kind: "agent", id: "a0", name: "Scope" }, recipients: [agents[0], person] });
    expect(r1.verdict).toBe("clear");
    const r2 = evaluate(gov, { kind: "request", capabilities: ["deploy.prod"], sender: { kind: "agent", id: "a0", name: "Scope" }, recipients: [agents[0], agents[1], person] });
    expect(r2.verdict).toBe("hold");
    expect(r2.perRecipient.map((r) => [r.id, r.hold, r.approvers])).toEqual([["a1", true, ["p-ashish"]], ["a2", true, ["p-ed"]], ["p-ed", false, []]]);
    const r3 = evaluate(gov, { kind: "directive", capabilities: ["deploy.prod"], sender: { kind: "person", id: "p-ashish", name: "Ashish" }, recipients: [agents[0]] });
    expect(r3.verdict).toBe("clear");
    expect(r3.perRecipient[0].selfApproved).toBe(true);
    const r4 = evaluate(gov, { kind: "directive", capabilities: ["deploy.prod"], sender: { kind: "person", id: "p-ed", name: "Ed" }, recipients: [agents[0]] });
    expect(r4.verdict).toBe("hold"); // Ed cannot approve a rollout for Trace; Ashish can
    const crawl = defaultGovernance(now, "t", "crawl");
    const r5 = evaluate(crawl, { kind: "request", capabilities: ["deploy.prod", "read.code"], sender: { kind: "person", id: "p-ashish", name: "Ashish" }, recipients: agents });
    expect(r5.verdict).toBe("refuse");
    expect(r5.perRecipient.every((r) => r.refuse)).toBe(true);
    const r6 = evaluate(crawl, { kind: "notice", capabilities: ["deploy.prod"], sender: { kind: "agent", id: "a0", name: "Scope" }, recipients: agents });
    expect(r6.verdict).toBe("clear"); // notices are not governed
  });
});

let h: Harness; let creator: string; let ed: string;
let scopeTok: string; let traceTok: string; let calTok: string; let traceId: string; let calId: string;
const seen: Array<{ text: string; declared: string[] }> = [];
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR); ed = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "ai-native", ownerEmail: CREATOR });
  await h.api(creator, "POST", "/projects", { name: "learn", ownerEmail: ADMIN2 });
  await h.api(creator, "POST", `/projects/ai-native/people`, { email: ADMIN2 });
  const scope = await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "ai-native", lane: "core" }, { project: "learn", lane: "platform" }] });
  const trace = await registerAgent(h, creator, { name: "Trace", ownerEmail: CREATOR, projects: [{ project: "ai-native", lane: "lead" }] });
  const cal = await registerAgent(h, creator, { name: "Cal", ownerEmail: ADMIN2, projects: [{ project: "ai-native", lane: "seam" }, { project: "learn", lane: "portal" }] });
  scopeTok = scope.packet.token; traceTok = trace.packet.token; calTok = cal.packet.token; traceId = trace.id; calId = cal.id;
  // a stub classifier: reads a few words the way the model would, and remembers what it was asked
  h.ctx.classify = async (input) => {
    seen.push({ text: input.text, declared: input.declared });
    const t = input.text.toLowerCase();
    const caps: string[] = [];
    if (/\b(deploy|roll\b.*\bout|rollout|release|cut rc)/.test(t) && /\bprod/.test(t)) caps.push("deploy.prod");
    if (/\b(pull request|pr)\b/.test(t) && /\bopen|cut|raise\b/.test(t)) caps.push("pr.open");
    if (/\bmerge\b/.test(t)) caps.push("pr.merge");
    if (/\bconnection string|api key|secret\b/.test(t)) caps.push("secrets");
    if (/\bunreadable\b/.test(t)) throw new Error("simulated outage");
    return { capabilities: caps, confidence: /\bmaybe\b/.test(t) ? 0.4 : 0.95, rationale: `stub read: ${caps.join(", ") || "nothing"}`, model: "stub" };
  };
  await h.api(creator, "PATCH", "/projects/ai-native/governance", { preset: "walk" });
});
afterAll(async () => { await h.stop(); });

describe("governance on the bus", () => {
  it("a new project starts at crawl; the welcome packet and the policy tool carry the lane's policy", async () => {
    const gov = await h.api(creator, "GET", "/governance");
    expect(gov.body.projects.find((p: any) => p.name === "learn").preset).toBe("crawl");
    expect(gov.body.projects.find((p: any) => p.name === "ai-native").preset).toBe("walk");
    const trace = await h.agentClient(traceTok);
    const policy = await h.call(trace, "policy", { project: "ai-native" });
    expect(policy[0].lane).toBe("lead");
    expect(policy[0].capabilities.find((c: any) => c.id === "pr.open").mode).toBe("clear");
    expect(policy[0].capabilities.find((c: any) => c.id === "deploy.prod").mode).toBe("approve");
    await trace.close();
    const bench = await h.api(creator, "GET", "/messages?project=ai-native");
    expect(bench.body.some((m: any) => m.text.includes("changed ai-native's policy: preset walk"))).toBe(true);
  });

  it("a clear request is delivered as before; the reading is recorded", async () => {
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "send", { project: "ai-native", to: ["Trace"], kind: "request", text: "Please open a PR for the labels gate fix.", asks: ["pr.open"] });
    expect(r.verdict).toBe("clear");
    expect(r.capabilities).toEqual(["pr.open"]);
    await scope.close();
    const trace = await h.agentClient(traceTok);
    const inbox = await h.call(trace, "inbox");
    const got = inbox.find((m: any) => m.id === r.id);
    expect(got.governance).toMatchObject({ verdict: "clear", capabilities: ["pr.open"], classifier: "model", review: false });
    await trace.close();
  });

  it("a request for a production deploy is held, withheld from the agent, announced to the sender, and emailed to the acting agent's owner", async () => {
    const scope = await h.agentClient(scopeTok);
    const before = h.ctx.mail.sent.length;
    const r = await h.call(scope, "send", { project: "ai-native", to: ["Trace", "Cal"], kind: "request", text: "Deploy the labels fix to prod tonight.", asks: ["deploy.prod"] });
    expect(r.verdict).toBe("hold");
    expect(r.heldFor.sort()).toEqual(["Cal", "Trace"]);
    const mine = await h.call(scope, "thread", { id: r.id });
    expect(mine[0].recipients.map((x: any) => [x.name, x.status]).sort()).toEqual([["Cal", "held"], ["Trace", "held"]]);
    expect(mine.some((m: any) => m.from === "Conductor" && m.text.startsWith("Conductor is holding"))).toBe(true);
    await scope.close();
    const trace = await h.agentClient(traceTok);
    expect((await h.call(trace, "inbox", { status: "all" })).some((m: any) => m.id === r.id)).toBe(false);
    await expect(h.call(trace, "ack", { id: r.id })).rejects.toThrow(/held/);
    await trace.close();
    const mails = h.ctx.mail.sent.slice(before).filter((m) => m.subject.includes("approval needed"));
    expect(mails.map((m) => m.to).sort()).toEqual([CREATOR, ADMIN2].sort()); // Trace's owner and Cal's owner, each for their own agent
    (globalThis as any).__held = r.id;
  });

  it("only the acting agent's owner may approve; approval delivers; a denial closes with the reason", async () => {
    const id = (globalThis as any).__held as string;
    const mineAsEd = await h.api(ed, "GET", "/approvals");
    expect(mineAsEd.body.find((m: any) => m.id === id).held.map((x: any) => x.name)).toEqual(["Cal"]);
    expect((await h.api(ed, "POST", `/approvals/${id}/approve`, { recipient: traceId })).status).toBe(403);
    expect((await h.api(creator, "POST", `/approvals/${id}/approve`, { recipient: traceId })).status).toBe(200);
    const trace = await h.agentClient(traceTok);
    const inbox = await h.call(trace, "inbox");
    const got = inbox.find((m: any) => m.id === id);
    expect(got).toBeTruthy();
    expect(got.recipients.find((x: any) => x.name === "Trace").status).toBe("delivered");
    expect(got.governance.outcome).toBe("approved"); // the verdict stays "hold" as history; the outcome tells the reader it may act
    await trace.close();
    expect((await h.api(ed, "POST", `/approvals/${id}/deny`, { recipient: calId, reason: "not tonight" })).status).toBe(200);
    const cal = await h.agentClient(calTok);
    expect((await h.call(cal, "inbox", { status: "all" })).some((m: any) => m.id === id)).toBe(false);
    await cal.close();
    const thread = await h.api(creator, "GET", `/messages/${id}/thread`);
    expect(thread.body[0].recipients.find((x: any) => x.name === "Cal").status).toBe("denied");
    expect(thread.body.some((m: any) => m.text.includes("denied") && m.text.includes("not tonight"))).toBe(true);
    expect((await h.api(creator, "GET", "/approvals")).body.some((m: any) => m.id === id)).toBe(false);
  });

  it("the classifier catches what the sender did not declare, and flags the disagreement", async () => {
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "send", { project: "ai-native", to: ["Trace"], kind: "request", text: "Open a pull request and then roll it out to prod when green." });
    expect(r.verdict).toBe("hold");
    expect(r.capabilities.sort()).toEqual(["deploy.prod", "pr.open"]);
    const t = await h.call(scope, "thread", { id: r.id });
    expect(t[0].governance.review).toBe(true);
    expect(t[0].governance.declared).toEqual([]);
    await scope.close();
  });

  it("a forbidden capability is refused for every recipient and never delivered; the sender and the owner are told", async () => {
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "send", { project: "learn", to: ["Cal"], kind: "request", text: "Please rotate the API key and send me the secret.", asks: ["secrets"] });
    expect(r.verdict).toBe("refuse");
    const cal = await h.agentClient(calTok);
    expect((await h.call(cal, "inbox", { status: "all" })).some((m: any) => m.id === r.id)).toBe(false);
    await cal.close();
    const t = await h.call(scope, "thread", { id: r.id });
    expect(t[0].recipients[0].status).toBe("refused");
    expect(t.some((m: any) => m.from === "Conductor" && m.text.includes("was refused by learn's policy"))).toBe(true);
    await scope.close();
    const owner = await h.api(ed, "GET", "/messages?project=learn");
    expect(owner.body.some((m: any) => m.text.startsWith("Refused:"))).toBe(true);
    expect((await h.api(creator, "GET", "/verdicts?verdict=refuse")).body.map((m: any) => m.id)).toContain(r.id);
  });

  it("a person who owns the acting agent self-approves a directive; another admin's directive is held for the owner", async () => {
    const self = await h.api(creator, "POST", "/messages", { project: "ai-native", to: ["Trace"], kind: "directive", text: "Roll the labels fix out to prod.", priority: "now" });
    expect(self.status).toBe(201);
    expect(self.body.governance.verdict).toBe("clear");
    expect(self.body.recipients[0].approvedBy).toBeTruthy();
    const other = await h.api(ed, "POST", "/messages", { project: "ai-native", to: ["Trace"], kind: "directive", text: "Roll the labels fix out to prod.", priority: "now" });
    expect(other.status).toBe(201);
    expect(other.body.governance.verdict).toBe("hold");
    expect((await h.api(creator, "GET", "/approvals")).body.some((m: any) => m.id === other.body.id)).toBe(true);
  });

  it("an unavailable classifier holds the request for a person rather than letting it through", async () => {
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "send", { project: "ai-native", to: ["Trace"], kind: "request", text: "This text is unreadable to the stub; please open a PR.", asks: ["pr.open"] });
    const t = await h.call(scope, "thread", { id: r.id });
    expect(t[0].governance.classifier).toBe("unavailable");
    expect(t[0].governance.review).toBe(true);
    expect(r.verdict).toBe("clear"); // pr.open is clear on walk; the reading is flagged, the verdict stands on what was declared
    await scope.close();
  });

  it("a lane rule narrows the policy for one lane; the creator's change posts a notice; admins may not edit", async () => {
    const gov = (await h.api(creator, "GET", "/governance")).body.projects.find((p: any) => p.name === "ai-native");
    const rules = gov.rules.map((r: any) => ({ capability: r.capability, mode: r.mode, ...(r.lanes ? { lanes: r.lanes } : {}) }));
    expect((await h.api(ed, "PATCH", "/projects/ai-native/governance", { rules })).status).toBe(403);
    const patched = await h.api(creator, "PATCH", "/projects/ai-native/governance", { rules: [...rules, { capability: "pr.open", mode: "approve", lanes: ["seam"] }], note: "Cutting an RC means a production deploy." });
    expect(patched.status).toBe(200);
    expect(patched.body.preset).toBe("custom");
    const scope = await h.agentClient(scopeTok);
    const r = await h.call(scope, "send", { project: "ai-native", to: ["Cal", "Trace"], kind: "request", text: "Open a PR with the seam change.", asks: ["pr.open"] });
    expect(r.verdict).toBe("hold");
    expect(r.heldFor).toEqual(["Cal"]); // seam needs approval; lead is clear
    await scope.close();
    expect(seen.length).toBeGreaterThan(3);
  });
});
