// Attachments: a member uploads a file into a project and names it on the message it sends next; the record carries the
// name, type and size, the bytes are served to admins on the console and to members of the project; what travels is
// images, PDFs and text, screened like any text; an upload is the sender's own, named once; one removed before sending
// is gone, one on a message stays.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, registerAgent, type Harness, CREATOR, ADMIN2 } from "./harness.js";

let h: Harness; let creator: string; let admin2: string; let canary: string; let stranger: string;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");   // a PNG header; nobody decodes it here
const put = (cookie: string, q: string, body: Buffer | string) => fetch(`${h.base}/api/console/files?${q}`, { method: "PUT", headers: { cookie, "content-type": "application/octet-stream" }, body });
const putAs = (tok: string, q: string, body: Buffer | string) => fetch(`${h.base}/files?${q}`, { method: "PUT", headers: { authorization: `Bearer ${tok}`, "content-type": "application/octet-stream" }, body });
const json = async (r: Response) => { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } };

beforeAll(async () => {
  h = await startHarness();
  creator = await h.session(CREATOR); admin2 = await h.session(ADMIN2);
  await h.api(creator, "POST", "/projects", { name: "sandbox", ownerEmail: CREATOR });
  await h.api(creator, "POST", "/projects", { name: "elsewhere", ownerEmail: CREATOR });
  canary = (await registerAgent(h, creator, { name: "Canary", ownerEmail: CREATOR, projects: [{ project: "sandbox", lane: "tester" }] })).packet.token;
  stranger = (await registerAgent(h, creator, { name: "Stranger", ownerEmail: CREATOR, projects: [{ project: "elsewhere", lane: "tester" }] })).packet.token;
});
afterAll(async () => { await h.stop(); });

describe("attachments", () => {
  it("carries images, PDFs and text; refuses other types, an empty file, an oversize one and secret-shaped text", async () => {
    const ok = await put(creator, "project=sandbox&name=shot.png&type=image/png", PNG);
    expect(ok.status).toBe(201);
    expect(await json(ok)).toMatchObject({ name: "shot.png", type: "image/png", size: PNG.length });
    expect((await put(creator, "project=sandbox&name=tool.exe&type=application/x-msdownload", PNG)).status).toBe(415);
    expect((await put(creator, "project=sandbox&name=page.html", "<script>")).status).toBe(415);
    expect((await put(creator, "project=sandbox&name=empty.txt", "")).status).toBe(400);
    expect((await put(creator, "project=sandbox&name=big.png", Buffer.alloc(8 * 1024 * 1024 + 1024))).status).toBe(413);
    const leak = await put(creator, "project=sandbox&name=notes.txt", "the key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(leak.status).toBe(422); expect((await json(leak)).message).toMatch(/Anthropic key/);
    expect((await put(creator, "project=nowhere&name=shot.png", PNG)).status).toBe(404);
    expect((await put("", "project=sandbox&name=shot.png", PNG)).status).toBe(401);
  });

  it("a message names the sender's own uploads into the same project, once each; the thread and the bytes follow", async () => {
    const a = await json(await put(creator, "project=sandbox&name=shot.png&type=image/png", PNG));
    const elsewhere = await json(await put(creator, "project=elsewhere&name=other.png&type=image/png", PNG));
    expect((await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "What is in this?", priority: "now", attachments: [elsewhere.id] })).status).toBe(400);
    expect((await h.api(admin2, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Mine?", priority: "now", attachments: [a.id] })).status).toBe(403);
    expect((await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "x", priority: "now", attachments: ["f_000000000000"] })).status).toBe(404);
    const sent = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "What is in this?", priority: "now", attachments: [a.id] });
    expect(sent.status).toBe(201);
    expect(sent.body.attachments).toEqual([{ id: a.id, name: "shot.png", type: "image/png", size: PNG.length }]);
    expect((await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Again?", priority: "now", attachments: [a.id] })).status).toBe(409);
    const thread = (await h.api(creator, "GET", `/messages/${sent.body.id}/thread`)).body;
    expect(thread[0].attachments[0].name).toBe("shot.png");
    // the bytes: an admin on the console, a member agent, not a stranger, nobody without a token
    const mine = await fetch(`${h.base}/api/console/files/${a.id}`, { headers: { cookie: creator } });
    expect(mine.status).toBe(200); expect(mine.headers.get("content-type")).toBe("image/png"); expect(Buffer.from(await mine.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await fetch(`${h.base}/api/console/files/${a.id}`, { headers: { cookie: admin2 } })).status).toBe(200);
    const asCanary = await fetch(`${h.base}/files/${a.id}`, { headers: { authorization: `Bearer ${canary}` } });
    expect(asCanary.status).toBe(200); expect(asCanary.headers.get("content-disposition")).toMatch(/^inline/);
    expect((await fetch(`${h.base}/files/${a.id}`, { headers: { authorization: `Bearer ${stranger}` } })).status).toBe(403);
    expect((await fetch(`${h.base}/files/${a.id}`)).status).toBe(401);
    expect((await fetch(`${h.base}/api/console/files/f_000000000000`, { headers: { cookie: creator } })).status).toBe(404);
    // the agent reads its inbox and sees the attachment on the item
    const c = await h.agentClient(canary);
    const inbox = (await h.call(c, "inbox", { status: "open", limit: 10 })) as any[];
    expect(inbox.find((m) => m.id === sent.body.id).attachments).toEqual([{ id: a.id, name: "shot.png", type: "image/png", size: PNG.length }]);
    await c.close();
  });

  it("an agent uploads a capture and names it on its answer", async () => {
    const up = await putAs(canary, "project=sandbox&name=dash.png&type=image/png", PNG);
    expect(up.status).toBe(201);
    const f = await json(up);
    expect((await putAs(canary, "project=elsewhere&name=dash.png&type=image/png", PNG)).status).toBe(403);   // not its project
    const c = await h.agentClient(canary);
    const sent = (await h.call(c, "send", { project: "sandbox", to: [CREATOR.split("@")[0]], kind: "notice", text: "The dashboard as of this morning.", attachments: [f.id] })) as any;
    await c.close();
    const view = (await h.api(creator, "GET", `/messages/${sent.id}/thread`)).body[0];
    expect(view.from).toBe("Canary"); expect(view.attachments).toEqual([{ id: f.id, name: "dash.png", type: "image/png", size: PNG.length }]);
  });

  it("an upload removed before sending is gone; one on a message stays", async () => {
    const a = await json(await put(creator, "project=sandbox&name=draft.txt&type=text/plain", "a note"));
    expect((await h.api(admin2, "DELETE", `/files/${a.id}`)).status).toBe(403);
    expect((await h.api(creator, "DELETE", `/files/${a.id}`)).status).toBe(200);
    expect((await fetch(`${h.base}/api/console/files/${a.id}`, { headers: { cookie: creator } })).status).toBe(404);
    const b = await json(await put(creator, "project=sandbox&name=kept.txt&type=text/plain", "kept"));
    const sent = await h.api(creator, "POST", "/messages", { project: "sandbox", to: ["Canary"], kind: "question", text: "Keep this.", priority: "now", attachments: [b.id] });
    expect(sent.status).toBe(201);
    expect((await h.api(creator, "DELETE", `/files/${b.id}`)).status).toBe(409);
  });
});
