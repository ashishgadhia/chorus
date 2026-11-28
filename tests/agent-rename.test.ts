// Renaming an agent: a new name, a change of case only (the same record, a new spelling), and a name another agent holds.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR } from "./harness.js";

let h: Harness; let creator: string; let id: string;
beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR);
  id = (await registerAgent(h, creator, { name: "trace", ownerEmail: CREATOR })).id;
  await registerAgent(h, creator, { name: "Cal", ownerEmail: CREATOR });
});
afterAll(async () => { await h.stop(); });

describe("renaming an agent", () => {
  it("a change of case only is a rename of the same record, announced on bench", async () => {
    const r = await h.api(creator, "PATCH", `/agents/${id}`, { name: "Trace" });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe("Trace");
    expect((await h.api(creator, "GET", "/agents")).body.find((a: any) => a.id === id).name).toBe("Trace");
    const bench = (await h.api(creator, "GET", "/messages?project=bench&limit=20")).body;
    expect(bench.some((m: any) => /trace is now named Trace/.test(m.text))).toBe(true);
  });
  it("a name another agent holds, in any case, is refused; the same name again changes nothing", async () => {
    expect((await h.api(creator, "PATCH", `/agents/${id}`, { name: "cal" })).status).toBe(409);
    expect((await h.api(creator, "PATCH", `/agents/${id}`, { name: "Trace" })).body.name).toBe("Trace");
    expect((await h.api(creator, "PATCH", `/agents/${id}`, { name: "Tracer" })).body.name).toBe("Tracer");
  });
});
