// How an agent runs: its owner (or the creator) sets the model, the effort and the turn limit on the console; the
// connector gets it back in every heartbeat and tells the model its last run used; the roster shows both. Nobody
// else may set it. The claude command line the connector builds follows the setting over its own flags.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";
let h: Harness; let creator: string; let other: string; let tok: string; let agentId: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  other = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  const reg = await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] });
  tok = reg.packet.token; agentId = reg.packet.you.id;
});
afterAll(async () => { await h.stop(); });
const roster = async () => (await h.api(creator, "GET", "/agents")).body.find((a: { name: string }) => a.name === "Canary");

describe("how an agent runs", () => {
  it("is unset until the owner sets it: the heartbeat says run null", async () => {
    const c = await h.agentClient(tok);
    expect(await h.call(c, "heartbeat", {})).toMatchObject({ run: null });
    await c.close();
    expect((await roster()).run).toBeNull();
  });

  it("the owner sets model, effort and turns; the next heartbeat carries them; bench hears it", async () => {
    const r = await h.api(creator, "PATCH", `/agents/${agentId}/run`, { model: "claude-fable-5-1", effort: "high", maxTurns: 40 });
    expect(r.status).toBe(200);
    expect(r.body.run).toMatchObject({ model: "claude-fable-5-1", effort: "high", maxTurns: 40, by: expect.any(String) });
    const c = await h.agentClient(tok);
    expect(await h.call(c, "heartbeat", {})).toMatchObject({ run: { model: "claude-fable-5-1", effort: "high", maxTurns: 40 } });
    await c.close();
    const bench = await h.api(creator, "GET", "/messages?project=bench&limit=5");
    expect(bench.body.some((m: { text: string }) => /set how Canary runs: model claude-fable-5-1, effort high, 40 turns an item/.test(m.text))).toBe(true);
  });

  it("a field left out stays; null clears it; a bad model id or effort is refused", async () => {
    await h.api(creator, "PATCH", `/agents/${agentId}/run`, { effort: null });
    expect((await roster()).run).toMatchObject({ model: "claude-fable-5-1", effort: null, maxTurns: 40 });
    expect((await h.api(creator, "PATCH", `/agents/${agentId}/run`, { model: "not a model!" })).status).toBe(400);
    expect((await h.api(creator, "PATCH", `/agents/${agentId}/run`, { effort: "extreme" })).status).toBe(400);
    expect((await h.api(creator, "PATCH", `/agents/${agentId}/run`, { maxTurns: 0 })).status).toBe(400);
  });

  it("someone who is neither the owner nor the creator may not set it", async () => {
    expect((await h.api(other, "PATCH", `/agents/${agentId}/run`, { model: "claude-haiku-5-5" })).status).toBe(403);
    expect((await roster()).run.model).toBe("claude-fable-5-1");
  });

  it("the heartbeat tells the model the last run used, and the roster shows it as the truth", async () => {
    const c = await h.agentClient(tok);
    await h.call(c, "heartbeat", { ran: { model: "claude-sonnet-5-5" } });
    await c.close();
    const a = await roster();
    expect(a.ran).toMatchObject({ model: "claude-sonnet-5-5", at: expect.any(String) });
    expect(a.run.model).toBe("claude-fable-5-1");
  });
});

describe("the connector's claude command line", () => {
  it("takes the owner's setting over its own flags, and the flags over nothing", async () => {
    process.env.CHORUS_AGENT_LIB = "1";
    const { claudeArgs } = await import(path.resolve("package/chorus-agent.mjs"));
    const base = { prompt: "p", system: "s", session: null, allowed: [] };
    const plain = claudeArgs({ ...base, run: null, fl: {} });
    expect(plain).not.toContain("--model"); expect(plain).not.toContain("--effort");
    expect(plain[plain.indexOf("--max-turns") + 1]).toBe("25");
    const flagged = claudeArgs({ ...base, run: null, fl: { model: "claude-opus-5-5", "max-turns": "30" } });
    expect(flagged[flagged.indexOf("--model") + 1]).toBe("claude-opus-5-5"); expect(flagged[flagged.indexOf("--max-turns") + 1]).toBe("30");
    const set = claudeArgs({ ...base, run: { model: "claude-fable-5-1", effort: "high", maxTurns: 40 }, fl: { model: "claude-opus-5-5", "max-turns": "30" } });
    expect(set[set.indexOf("--model") + 1]).toBe("claude-fable-5-1"); expect(set[set.indexOf("--effort") + 1]).toBe("high"); expect(set[set.indexOf("--max-turns") + 1]).toBe("40");
    const partial = claudeArgs({ ...base, session: "sess-1", run: { model: null, effort: null, maxTurns: 12 }, fl: { model: "claude-opus-5-5" } });
    expect(partial[partial.indexOf("--model") + 1]).toBe("claude-opus-5-5"); expect(partial).not.toContain("--effort"); expect(partial[partial.indexOf("--max-turns") + 1]).toBe("12"); expect(partial[partial.indexOf("--resume") + 1]).toBe("sess-1");
  });
});
