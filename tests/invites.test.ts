// Two agents can wait on their invites at the same time (the token index covers only real tokens), and an older
// sparse index on a live database is replaced at boot.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness, CREATOR } from "./harness.js";

let h: Harness; let creator: string;
beforeAll(async () => { h = await startHarness(); creator = await h.session(CREATOR); });
afterAll(async () => { await h.stop(); });

describe("invited agents", () => {
  it("lets several agents wait on their invites at once", async () => {
    for (const name of ["chorus-test-agent-1", "chorus-test-agent-2", "chorus-test-agent-3"]) {
      const r = await h.api(creator, "POST", "/agents", { name, ownerEmail: CREATOR });
      expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(201);
    }
    const roster = await h.api(creator, "GET", "/agents");
    expect(roster.body.filter((a: any) => a.state === "invited").length).toBe(3);
  });
  it("replaces an older sparse token index at boot", async () => {
    // a database as the first deploy left it: the sparse unique index, one invited agent
    const { MongoClient } = await import("mongodb");
    const { openStore } = await import("../src/db.js");
    const dbName = `${h.dbName}_old`;
    const raw = new MongoClient(h.replset.getUri());
    await raw.connect();
    await raw.db(dbName).collection("agents").createIndex({ tokenHash: 1 }, { unique: true, sparse: true });
    await raw.db(dbName).collection("agents").insertOne({ _id: "a_one", nameKey: "one", tokenHash: null } as never);
    await expect(raw.db(dbName).collection("agents").insertOne({ _id: "a_two", nameKey: "two", tokenHash: null } as never)).rejects.toThrow(/E11000/);
    await raw.close();
    const again = await openStore(h.replset.getUri(), dbName);
    const idx = (await again.agents.indexes()).find((i) => i.name === "tokenHash_1");
    expect(idx?.partialFilterExpression).toEqual({ tokenHash: { $type: "string" } });
    expect(idx?.sparse).toBeUndefined();
    await again.agents.insertOne({ _id: "a_two", nameKey: "two", tokenHash: null } as never); // now allowed
    await expect(again.agents.insertOne({ _id: "a_three", nameKey: "three", tokenHash: "same" } as never)).resolves.toBeTruthy();
    await expect(again.agents.insertOne({ _id: "a_four", nameKey: "four", tokenHash: "same" } as never)).rejects.toThrow(/E11000/); // real tokens stay unique
    await again.client.close();
  });
});
