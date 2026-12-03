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
  fs.mkdirSync(path.join(home, "in"), { recursive: true });
  fs.mkdirSync(path.join(home, "out/notes"), { recursive: true });
  fs.mkdirSync(path.join(home, "outside"), { recursive: true });
  fs.writeFileSync(path.join(home, "out/report.pdf"), "%PDF-1.4 stand-in");
  fs.writeFileSync(path.join(home, "out/notes/plan.md"), "# plan\n\n- read first\n");
  fs.writeFileSync(path.join(home, "out/.hidden"), "not shown");
  fs.writeFileSync(path.join(home, "work/.chorus/canary.token"), "ch_not_a_real_token_value_000000000000");
  fs.writeFileSync(path.join(home, "outside/secret.txt"), "outside");
  fs.symlinkSync(path.join(home, "outside"), path.join(home, "out/out"));
  fs.symlinkSync(path.join(home, "outside/secret.txt"), path.join(home, "out/link.txt"));
  fs.symlinkSync(path.join(home, "out/notes/plan.md"), path.join(home, "out/plan-link.md"));
  desk = makeDesk({ in: path.join(home, "in"), out: path.join(home, "out"), work: path.join(home, "work") });
});
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe("the desk", () => {
  it("lists the roots, then a folder with folders first and nothing hidden or leading out", async () => {
    expect((await desk.list("")).entries.map((e: any) => e.name)).toEqual(["in", "out", "work"]);
    const d = await desk.list("out");
    expect(d.path).toBe("out");
    expect(d.entries.map((e: any) => `${e.kind}:${e.name}`)).toEqual(["dir:notes", "file:plan-link.md", "file:report.pdf"]);   // .hidden, out (a link out) and link.txt (a link out) are not shown
    expect(d.entries.find((e: any) => e.name === "report.pdf")).toMatchObject({ type: "application/pdf", size: 17 });
    expect((await desk.list("work")).entries).toEqual([]);   // .chorus is hidden
    expect(await fails(() => desk.list("out/report.pdf"))).toBe(400);
  });

  it("stats and reads a file, by its real content type", async () => {
    expect(await desk.stat("out/notes/plan.md")).toMatchObject({ name: "plan.md", kind: "file", type: "text/markdown", path: "out/notes/plan.md" });
    const f = await read("out/notes/plan.md");
    expect(f.text).toBe("# plan\n\n- read first\n"); expect(f.size).toBe(21); expect(f.type).toBe("text/markdown");
    expect((await read("out/plan-link.md")).text).toBe("# plan\n\n- read first\n");   // a link inside the root is fine
    expect(await fails(() => desk.open("out/notes"))).toBe(400);
    expect(typeOf("Deck.PPTX")).toMatch(/presentationml/); expect(typeOf("x.unknown")).toBe("application/octet-stream");
  });

  it("writes a file in chunks into a folder it makes, then makes and removes folders", async () => {
    const w = await desk.writer("out/new/hello.txt", 11);
    await w.chunk(Buffer.from("hello ")); await w.chunk(Buffer.from("desk\n"));
    expect(await w.end()).toEqual({ path: "out/new/hello.txt", size: 11, type: "text/plain" });
    expect((await read("out/new/hello.txt")).text).toBe("hello desk\n");
    expect(fs.readdirSync(path.join(home, "out/new")).filter((n) => n.endsWith(".part"))).toEqual([]);
    const a = await desk.writer("out/new/dropped.txt", 3); await a.chunk(Buffer.from("abc")); await a.abort();
    expect(fs.existsSync(path.join(home, "out/new/dropped.txt"))).toBe(false);
    expect(await desk.mkdir("work/out")).toEqual({ path: "work/out" });
    expect(fs.statSync(path.join(home, "work/out")).isDirectory()).toBe(true);
    expect(await desk.remove("work/out")).toEqual({ path: "work/out", removed: true });
    expect(await fails(() => desk.remove("out/notes"))).toBe(409);
    expect(await fails(() => desk.remove("out"))).toBe(400);
    expect(await desk.remove("out/new/hello.txt")).toMatchObject({ removed: true });
  });

  it("refuses what is not on the desk", async () => {
    expect(await fails(() => desk.list("../"))).toBe(400);
    expect(await fails(() => desk.list("/etc"))).toBe(400);
    expect(await fails(() => desk.list("home/x"))).toBe(400);
    expect(await fails(() => desk.stat("out/./report.pdf"))).toBe(400);
    expect(await fails(() => desk.open("out/.hidden"))).toBe(403);
    expect(await fails(() => desk.open("work/.chorus/canary.token"))).toBe(403);
    expect(await fails(() => desk.open("out/link.txt"))).toBe(403);
    expect(await fails(() => desk.list("out/out"))).toBe(403);
    expect(await fails(() => desk.open("out/nope.txt"))).toBe(404);
    expect(await fails(() => desk.writer("out/x.bin", DESK_MAX + 1))).toBe(413);
    expect(await fails(() => desk.writer("out/.secret", 1))).toBe(403);
  });
});
