// The desk: two folders of an agent's home (work and desk), listed, read, written, made and removed by relative path;
// nothing hidden, nothing outside, no link that leads out, no root removed, no file past the limit.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error the daemon's module is plain JavaScript
import { makeDesk, DESK_MAX, typeOf } from "../agent/desk.mjs";

let home: string; let desk: any;
const read = async (rel: string) => { const f = await desk.open(rel); const chunks: Buffer[] = []; for await (const c of f.stream) chunks.push(c as Buffer); return { ...f, text: Buffer.concat(chunks).toString("utf8") }; };
const fails = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e: any) { return e.status as number; } return 0; };

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "desk-"));
  fs.mkdirSync(path.join(home, "work/.chorus"), { recursive: true });
  fs.mkdirSync(path.join(home, "desk/notes"), { recursive: true });
  fs.mkdirSync(path.join(home, "outside"), { recursive: true });
  fs.writeFileSync(path.join(home, "desk/report.pdf"), "%PDF-1.4 stand-in");
  fs.writeFileSync(path.join(home, "desk/notes/plan.md"), "# plan\n\n- read first\n");
  fs.writeFileSync(path.join(home, "desk/.hidden"), "not shown");
  fs.writeFileSync(path.join(home, "work/.chorus/canary.token"), "ch_not_a_real_token_value_000000000000");
  fs.writeFileSync(path.join(home, "outside/secret.txt"), "outside");
  fs.symlinkSync(path.join(home, "outside"), path.join(home, "desk/out"));
  fs.symlinkSync(path.join(home, "outside/secret.txt"), path.join(home, "desk/link.txt"));
  fs.symlinkSync(path.join(home, "desk/notes/plan.md"), path.join(home, "desk/plan-link.md"));
  desk = makeDesk({ work: path.join(home, "work"), desk: path.join(home, "desk") });
});
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe("the desk", () => {
  it("lists the roots, then a folder with folders first and nothing hidden or leading out", async () => {
    expect((await desk.list("")).entries.map((e: any) => e.name)).toEqual(["work", "desk"]);
    const d = await desk.list("desk");
    expect(d.path).toBe("desk");
    expect(d.entries.map((e: any) => `${e.kind}:${e.name}`)).toEqual(["dir:notes", "file:plan-link.md", "file:report.pdf"]);   // .hidden, out (a link out) and link.txt (a link out) are not shown
    expect(d.entries.find((e: any) => e.name === "report.pdf")).toMatchObject({ type: "application/pdf", size: 17 });
    expect((await desk.list("work")).entries).toEqual([]);   // .chorus is hidden
    expect(await fails(() => desk.list("desk/report.pdf"))).toBe(400);
  });

  it("stats and reads a file, by its real content type", async () => {
    expect(await desk.stat("desk/notes/plan.md")).toMatchObject({ name: "plan.md", kind: "file", type: "text/markdown", path: "desk/notes/plan.md" });
    const f = await read("desk/notes/plan.md");
    expect(f.text).toBe("# plan\n\n- read first\n"); expect(f.size).toBe(21); expect(f.type).toBe("text/markdown");
    expect((await read("desk/plan-link.md")).text).toBe("# plan\n\n- read first\n");   // a link inside the root is fine
    expect(await fails(() => desk.open("desk/notes"))).toBe(400);
    expect(typeOf("Deck.PPTX")).toMatch(/presentationml/); expect(typeOf("x.unknown")).toBe("application/octet-stream");
  });

  it("writes a file in chunks into a folder it makes, then makes and removes folders", async () => {
    const w = await desk.writer("desk/new/hello.txt", 11);
    await w.chunk(Buffer.from("hello ")); await w.chunk(Buffer.from("desk\n"));
    expect(await w.end()).toEqual({ path: "desk/new/hello.txt", size: 11, type: "text/plain" });
    expect((await read("desk/new/hello.txt")).text).toBe("hello desk\n");
    expect(fs.readdirSync(path.join(home, "desk/new")).filter((n) => n.endsWith(".part"))).toEqual([]);
    const a = await desk.writer("desk/new/dropped.txt", 3); await a.chunk(Buffer.from("abc")); await a.abort();
    expect(fs.existsSync(path.join(home, "desk/new/dropped.txt"))).toBe(false);
    expect(await desk.mkdir("work/out")).toEqual({ path: "work/out" });
    expect(fs.statSync(path.join(home, "work/out")).isDirectory()).toBe(true);
    expect(await desk.remove("work/out")).toEqual({ path: "work/out", removed: true });
    expect(await fails(() => desk.remove("desk/notes"))).toBe(409);
    expect(await fails(() => desk.remove("desk"))).toBe(400);
    expect(await desk.remove("desk/new/hello.txt")).toMatchObject({ removed: true });
  });

  it("refuses what is not on the desk", async () => {
    expect(await fails(() => desk.list("../"))).toBe(400);
    expect(await fails(() => desk.list("/etc"))).toBe(400);
    expect(await fails(() => desk.list("home/x"))).toBe(400);
    expect(await fails(() => desk.stat("desk/./report.pdf"))).toBe(400);
    expect(await fails(() => desk.open("desk/.hidden"))).toBe(403);
    expect(await fails(() => desk.open("work/.chorus/canary.token"))).toBe(403);
    expect(await fails(() => desk.open("desk/link.txt"))).toBe(403);
    expect(await fails(() => desk.list("desk/out"))).toBe(403);
    expect(await fails(() => desk.open("desk/nope.txt"))).toBe(404);
    expect(await fails(() => desk.writer("desk/x.bin", DESK_MAX + 1))).toBe(413);
    expect(await fails(() => desk.writer("desk/.secret", 1))).toBe(403);
  });
});
