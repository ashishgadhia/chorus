// The connector: its version in the welcome packet, declared by an agent in heartbeat or by the header on every
// request, shown on the roster; the floor refuses writes and leaves reads open; Conductor tells an agent on an
// old connector, and its owner, once a day.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let scopeTok: string; let traceTok: string;
let clock = new Date("2026-11-27T15:00:00.000Z");
beforeAll(async () => {
  h = await startHarness();
  h.ctx.now = () => clock;
  creator = await h.session(CREATOR);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  scopeTok = (await registerAgent(h, creator, { name: "Scope", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "core" }] })).packet.token;
  traceTok = (await registerAgent(h, creator, { name: "Trace", ownerEmail: ADMIN2, projects: [{ project: "sandbox", lane: "review" }] })).packet.token;
});
afterAll(async () => { await h.stop(); });
const roster = async (name: string) => (await h.api(creator, "GET", "/agents")).body.find((a: any) => a.name === name);
const bench = async () => (await h.api(creator, "GET", "/messages?project=bench&limit=50")).body as Array<{ text: string; to: string[] }>;

describe("the connector", () => {
  it("the welcome packet carries its version, the floor and the install line with the token", async () => {
    const { packet } = await registerAgent(h, creator, { name: "Third", ownerEmail: CREATOR });
    expect(packet.connector).toMatchObject({ version: 1, floor: 0 });
    expect(packet.connector.install.claudeCode).toContain(`Bearer ${packet.token}`);
    expect(packet.connector.install.claudeCode).toContain("X-Chorus-Client: 1");
    expect(packet.connector.install.package).toMatch(/\/package\/chorus-agent\.mjs$/);
    expect(packet.bench.tools).toEqual(expect.arrayContaining(["usage", "brief", "onboarding", "shelf", "publish", "artifacts"]));
    expect(packet.usage.clock).toBe("America/New_York");
    expect(packet.rules).toMatch(/Report your usage/);
  });

  it("an agent declares its version and where it runs in heartbeat, or its version by the header on every request; the roster shows it", async () => {
    const c = await h.agentClient(scopeTok);
    const host = { kind: "container", name: "chorus-agents", provider: "gcp", zone: "us-east1-b", box: "chorus-agents", container: "agent-scope", image: "chorus-agent:abc1234" };
    const hb = await h.call(c, "heartbeat", { client: { version: 1, runtime: "Claude Code on a test", host } });
    expect(hb.connector).toMatchObject({ version: 1, floor: 0, yours: 1 });
    await c.close();
    expect((await roster("Scope")).client).toMatchObject({ version: 1, runtime: "Claude Code on a test", via: "heartbeat", host });
    // the stats carry it for the topology, and say where the service itself runs
    const stats = (await h.api(creator, "GET", "/stats?hours=24")).body;
    expect(stats.agents.find((a: any) => a.name === "Scope")).toMatchObject({ host: { kind: "container", box: "chorus-agents", zone: "us-east1-b" }, runtime: "Claude Code on a test" });
    expect(stats.service).toMatchObject({ env: expect.any(String), host: { kind: expect.stringMatching(/^(laptop|vm)$/), name: expect.any(String) } });
    // a later declaration without a host keeps the place
    const again = await h.agentClient(scopeTok); await h.call(again, "heartbeat", { client: { version: 1 } }); await again.close();
    expect((await roster("Scope")).client.host).toMatchObject({ kind: "container", container: "agent-scope" });
    const t = new Client({ name: "t", version: "0" });
    await t.connect(new StreamableHTTPClientTransport(new URL(`${h.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${traceTok}`, "x-chorus-client": "1" } } }));
    await h.call(t, "directory", {});
    await t.close();
    expect((await roster("Trace")).client).toMatchObject({ version: 1, via: "header", host: null });
    // an older connector heartbeats without a host: it can only be on a machine someone runs, named by its runtime line
    const old = await h.agentClient(traceTok); await h.call(old, "heartbeat", { client: { version: 1, runtime: "Claude Code on the first laptop" } }); await old.close();
    expect((await roster("Trace")).client).toMatchObject({ via: "heartbeat", host: { kind: "laptop", name: "the first laptop", provider: "local", inferred: true } });
  });

  it("below the floor, writes are refused with the install line and reads stay open; a newer declaration lifts it", async () => {
    const r = await h.api(creator, "PATCH", "/settings", { connectorFloor: 2 });
    expect(r.body.connectorFloor).toBe(2);
    expect((await bench()).some((m) => /set the connector floor to v2 \(current v1\)/.test(m.text))).toBe(true);
    const c = await h.agentClient(scopeTok);
    await expect(h.call(c, "send", { project: "sandbox", to: ["Trace"], kind: "request", text: "hello" })).rejects.toThrow(/connector_outdated: connector v1 is below the floor v2 \(current v1\).*claude mcp add/);
    expect(Array.isArray(await h.call(c, "inbox", { status: "all" }))).toBe(true);
    expect((await h.call(c, "brief", { project: "sandbox" })).project).toBe("sandbox");
    await h.call(c, "heartbeat", { client: { version: 2 } });
    const m = await h.call(c, "send", { project: "sandbox", to: ["Trace"], kind: "request", text: "hello again" });
    expect(m.id).toMatch(/^m-/);
    await c.close();
    const t = await h.agentClient(traceTok);
    await expect(h.call(t, "ack", { id: m.id })).rejects.toThrow(/connector_outdated/);
    await t.close();
    expect((await h.api(creator, "PATCH", "/settings", { connectorFloor: 0 })).status).toBe(200);
  });

  it("Conductor tells an agent on an old connector, and its owner, once a day", async () => {
    const t = await h.agentClient(traceTok); await h.call(t, "heartbeat", { client: { version: 0 } }); await t.close();
    const t1 = await h.conductor.tick(); expect(t1!.connectors).toBeGreaterThanOrEqual(1);
    const t2 = await h.conductor.tick(); expect(t2!.connectors).toBe(0);
    const owner = (await h.api(creator, "GET", "/people")).body.find((p: any) => p.email === ADMIN2).name;
    const notice = (await bench()).find((m) => /Trace runs connector v0; v1 is current/.test(m.text));
    expect(notice).toBeTruthy();
    expect(notice!.to).toEqual(expect.arrayContaining(["Trace", owner]));
    expect(notice!.text).toMatch(/claude mcp add/);
    clock = new Date(clock.getTime() + 86400000);
    expect((await h.conductor.tick())!.connectors).toBeGreaterThanOrEqual(1);
  });
});
