// People: a name set on the console sticks, the creator allows and removes admins, nobody demotes the creator,
// configuration seeds admins once and the console owns them afterwards.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let ed: string;
beforeAll(async () => { h = await startHarness(); creator = await h.session(CREATOR); ed = await h.session(ADMIN2); });
afterAll(async () => { await h.stop(); });

describe("people", () => {
  it("lists everyone with roles and what they own", async () => {
    const r = await h.api(creator, "GET", "/people");
    expect(r.status).toBe(200);
    expect(r.body.map((p: any) => [p.email, p.admin, p.creator]).sort()).toEqual([[CREATOR, true, true], [ADMIN2, true, false]].sort());
  });
  it("the creator renames anyone; an admin renames only themselves; the name sticks", async () => {
    const edId = (await h.api(creator, "GET", "/people")).body.find((p: any) => p.email === ADMIN2).id;
    const meId = (await h.api(creator, "GET", "/me")).body.id;
    expect((await h.api(ed, "PATCH", `/people/${meId}`, { name: "Nope" })).status).toBe(403);
    expect((await h.api(ed, "PATCH", `/people/${edId}`, { name: "Eduardo Hernandez" })).status).toBe(200);
    expect((await h.api(creator, "PATCH", `/people/${meId}`, { name: "Ashish Gadhia" })).status).toBe(200);
    const people = await h.api(creator, "GET", "/people");
    expect(people.body.find((p: any) => p.id === edId)).toMatchObject({ name: "Eduardo Hernandez", nameSet: true });
    expect((await h.api(ed, "GET", "/me")).body.name).toBe("Eduardo Hernandez");
    const bench = await h.api(creator, "GET", "/messages?project=bench");
    expect(bench.body.some((m: any) => m.text.includes("is now shown as Eduardo Hernandez"))).toBe(true);
  });
  it("the creator allows a new admin and can take admin away, but never from the creator", async () => {
    expect((await h.api(ed, "POST", "/people", { email: "third@example.org", name: "Third Person" })).status).toBe(403);
    const added = await h.api(creator, "POST", "/people", { email: "third@example.org", name: "Third Person" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ name: "Third Person", admin: true });
    const third = await h.session("third@example.org");
    expect((await h.api(third, "GET", "/me")).body.name).toBe("Third Person");
    expect((await h.api(creator, "POST", `/people/${added.body.id}/admin`, { admin: false })).status).toBe(200);
    expect((await h.api(third, "GET", "/agents")).status).toBe(401); // no longer an admin: the console is closed to them
    const meId = (await h.api(creator, "GET", "/me")).body.id;
    expect((await h.api(creator, "POST", `/people/${meId}/admin`, { admin: false })).status).toBe(400);
  });
  it("a boot does not re-admin someone the console removed, and always keeps the creator", async () => {
    const { seedPeople } = await import("../src/http/auth.js");
    const meId = (await h.api(creator, "GET", "/me")).body.id;
    await h.ctx.store.people.updateOne({ _id: meId }, { $set: { admin: false, creator: false } });
    await seedPeople(h.ctx);
    const people = await h.ctx.store.people.find({}).toArray();
    expect(people.find((p) => p.email === CREATOR)).toMatchObject({ admin: true, creator: true });
    expect(people.find((p) => p.email === "third@example.org")?.admin).toBe(false);
  });
});
