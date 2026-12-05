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

  it("the owner picks a permission mode; the heartbeat carries it; only the creator may pick bypass", async () => {
    const r = await h.api(creator, "PATCH", `/agents/${agentId}/run`, { permissionMode: "acceptEdits" });
    expect(r.status).toBe(200); expect(r.body.run.permissionMode).toBe("acceptEdits");
    const c = await h.agentClient(tok);
    expect(await h.call(c, "heartbeat", {})).toMatchObject({ run: { model: "claude-fable-5-1", permissionMode: "acceptEdits" } });
    await c.close();
    expect((await h.api(creator, "PATCH", `/agents/${agentId}/run`, { permissionMode: "hybrid" })).status).toBe(400);
    // an owner who is not the creator: every mode but bypass
    const reg = await registerAgent(h, creator, { name: "Pigeon", ownerEmail: ADMIN2, projects: [{ project: "sandbox", lane: "scout" }] });
    expect((await h.api(other, "PATCH", `/agents/${reg.packet.you.id}/run`, { permissionMode: "auto" })).status).toBe(200);
    expect((await h.api(other, "PATCH", `/agents/${reg.packet.you.id}/run`, { permissionMode: "bypassPermissions" })).status).toBe(403);
    expect((await h.api(creator, "PATCH", `/agents/${reg.packet.you.id}/run`, { permissionMode: "bypassPermissions" })).status).toBe(200);
  });

  it("the heartbeat carries where the sign-in stands against its limits, and the plan; the roster shows them", async () => {
    const c = await h.agentClient(tok);
    await h.call(c, "heartbeat", { auth: { ok: true, method: "claude.ai", expiresAt: null, plan: "enterprise" }, limits: { source: "endpoint", plan: "enterprise", windows: [
      { key: "five_hour", label: "5-hour", utilization: 0, resetsAt: "2026-12-05T21:50:00.000Z", status: "allowed" },
      { key: "seven_day", label: "Weekly · all models", utilization: 52.04, resetsAt: "2026-12-07T15:00:00.000Z", status: null },
      { key: "model:fable", label: "Weekly · Fable", utilization: 100, resetsAt: "2026-12-07T15:00:00.000Z", status: null },
    ], credits: { used: 2836.89, limit: 10000, currency: "USD", enabled: true } } });
    await c.close();
    const a = await roster();
    expect(a.auth).toMatchObject({ ok: true, method: "claude.ai", plan: "enterprise" });
    expect(a.limits).toMatchObject({ source: "endpoint", plan: "enterprise", credits: { used: 2836.89, limit: 10000, currency: "USD", enabled: true } });
    expect(a.limits.windows).toHaveLength(3);
    expect(a.limits.windows[1]).toMatchObject({ key: "seven_day", utilization: 52, resetsAt: "2026-12-07T15:00:00.000Z" });
    expect(a.limits.windows[2]).toMatchObject({ key: "model:fable", utilization: 100 });
    // a run's own rate-limit line, with no credits, is a report too
    const c2 = await h.agentClient(tok);
    await h.call(c2, "heartbeat", { limits: { source: "run", windows: [{ key: "five_hour", label: "5-hour", utilization: 12.5, resetsAt: null, status: "allowed" }] } });
    await c2.close();
    expect((await roster()).limits).toMatchObject({ source: "run", credits: null, windows: [{ key: "five_hour", utilization: 12.5, resetsAt: null }] });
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
    // the permission mode: the setting over the flag, the flag over nothing; the ask tool stays beside it so a prompt still reaches the owner
    expect(plain).not.toContain("--permission-mode"); expect(plain[plain.indexOf("--permission-prompt-tool") + 1]).toBe("mcp__chorus__ask");
    const modeFlag = claudeArgs({ ...base, run: null, fl: { "permission-mode": "plan" } }); expect(modeFlag[modeFlag.indexOf("--permission-mode") + 1]).toBe("plan");
    const modeSet = claudeArgs({ ...base, run: { model: null, effort: null, maxTurns: null, permissionMode: "acceptEdits" }, fl: { "permission-mode": "plan" } }); expect(modeSet[modeSet.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
  });

  it("reads the usage endpoint's answer and a run's rate-limit line into one report", async () => {
    process.env.CHORUS_AGENT_LIB = "1";
    const { limitsFromUsage, limitsFromEvent } = await import(path.resolve("package/chorus-agent.mjs"));
    // the endpoint, as Claude Code's own /usage reads it: utilization in percent, resets_at a date, credits in cents
    const l = limitsFromUsage({ five_hour: { utilization: 0, resets_at: "2026-12-05T21:50:00Z" }, seven_day: { utilization: 52, resets_at: "2026-12-07T15:00:00Z" }, seven_day_opus: null, seven_day_sonnet: { utilization: null, resets_at: null },
      model_scoped: [{ display_name: "Fable", utilization: 100, utilization_precise: 100, resets_at: "2026-12-07T15:00:00Z" }], extra_usage: { is_enabled: true, monthly_limit: 1000000, used_credits: 283689, utilization: 28.4, currency: "USD" } }, "enterprise");
    expect(l).toMatchObject({ source: "endpoint", plan: "enterprise", credits: { used: 2836.89, limit: 10000, currency: "USD", enabled: true } });
    expect(l.windows.map((w: { key: string; label: string; utilization: number }) => [w.key, w.label, w.utilization])).toEqual([["five_hour", "5-hour", 0], ["seven_day", "Weekly · all models", 52], ["model:fable", "Weekly · Fable", 100]]);
    expect(l.windows[0].resetsAt).toBe("2026-12-05T21:50:00.000Z");
    expect(limitsFromUsage({ error: "no" })).toBeNull(); expect(limitsFromUsage(null)).toBeNull(); expect(limitsFromUsage([1])).toBeNull();
    // the endpoint as it answered a container on Dec 5: the windows in its limits list (the per-model one in scope, critical when full), the credits in spend with an exponent
    const live = limitsFromUsage({ five_hour: { utilization: 2, utilization_precise: 1.1, resets_at: "2026-12-06T03:00:00.294445+00:00" }, seven_day: { utilization: 51, resets_at: "2026-12-07T09:00:00.294465+00:00" }, seven_day_opus: null, model_scoped: undefined,
      limits: [{ kind: "session", group: "session", percent: 2, severity: "normal", resets_at: "2026-12-06T03:00:00.294445+00:00", scope: null, is_active: false }, { kind: "weekly_all", group: "weekly", percent: 51, severity: "normal", resets_at: "2026-12-07T09:00:00.294465+00:00", scope: null }, { kind: "weekly_scoped", group: "weekly", percent: 100, severity: "critical", resets_at: "2026-12-07T09:00:00.294702+00:00", scope: { model: { id: null, display_name: "Fable" }, surface: null }, is_active: true }],
      extra_usage: { is_enabled: true, monthly_limit: 800000, used_credits: 53383, utilization: 6.67, currency: "USD" }, spend: { used: { amount_minor: 53383, currency: "USD", exponent: 2 }, limit: { amount_minor: 800000, currency: "USD", exponent: 2 }, percent: 7, severity: "normal", enabled: true } }, "enterprise");
    expect(live.windows.map((w: { key: string; label: string; utilization: number; status: string }) => [w.key, w.label, w.utilization, w.status])).toEqual([["five_hour", "5-hour", 2, "allowed"], ["seven_day", "Weekly · all models", 51, "allowed"], ["model:fable", "Weekly · Fable", 100, "rejected"]]);
    expect(live.windows[2].resetsAt).toBe("2026-12-07T09:00:00.294Z");
    expect(live.credits).toEqual({ used: 533.83, limit: 8000, currency: "USD", enabled: true });
    // a run's line: the unified windows carry a fraction and an epoch; one named window otherwise; nothing without either
    const epoch = (iso: string) => Math.floor(Date.parse(iso) / 1000);
    const e = limitsFromEvent({ status: "allowed_warning", rateLimitType: "seven_day", resetsAt: epoch("2026-12-07T15:00:00Z"), utilization: 0.83, unifiedWindows: { five_hour: { utilization: 0.125, resetsAt: epoch("2026-12-06T21:30:00Z"), status: "allowed" }, seven_day: { utilization: 0.83, resetsAt: epoch("2026-12-07T15:00:00Z"), status: "allowed_warning" } } });
    expect(e).toMatchObject({ source: "run", credits: null, windows: [{ key: "five_hour", label: "5-hour", utilization: 12.5, resetsAt: "2026-12-06T21:30:00.000Z", status: "allowed" }, { key: "seven_day", utilization: 83, status: "allowed_warning" }] });
    expect(limitsFromEvent({ status: "rejected", rateLimitType: "five_hour", resetsAt: epoch("2026-12-06T21:30:00Z"), utilization: 1 })).toMatchObject({ windows: [{ key: "five_hour", utilization: 100, status: "rejected", resetsAt: "2026-12-06T21:30:00.000Z" }] });
    expect(limitsFromEvent({ status: "allowed" })).toBeNull(); expect(limitsFromEvent(null)).toBeNull();
  });
});
