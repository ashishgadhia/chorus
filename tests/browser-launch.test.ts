import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error the daemon's module is plain JavaScript
import { launchArgs, displayFor, clearStaleDisplay, SCREEN, VIEW } from "../agent/browser.mjs";

// Chromium on a virtual display is a desktop browser, so sites (Google's sign-in first of all) see an ordinary Chrome;
// with no display it runs headless, as on a laptop with no Xvfb.
describe("the browser's launch", () => {
  it("on a display: a desktop browser the size of the screen, never headless", () => {
    const args = launchArgs({ display: ":112", port: 9222, profile: "/home/node/.browser/profile", url: "about:blank" });
    expect(args).not.toContain("--headless=new");
    expect(args).toContain("--window-position=0,0");
    expect(args).toContain(`--window-size=${SCREEN.w},${SCREEN.h}`);
    expect(args).toContain("--remote-debugging-port=9222");
    expect(args).toContain("--user-data-dir=/home/node/.browser/profile");
    expect(args.at(-1)).toBe("about:blank");
  });
  it("with no display: headless at the viewer's size", () => {
    const args = launchArgs({ display: null, port: 9333, profile: "/tmp/p", url: "about:blank" });
    expect(args).toContain("--headless=new");
    expect(args).toContain(`--window-size=${VIEW.w},${VIEW.h}`);
    expect(args).not.toContain("--window-position=0,0");
  });
  it("one display per port", () => {
    expect(displayFor(9222)).toBe(112);
    expect(displayFor(9333)).toBe(123);
    expect(displayFor(9222)).not.toBe(displayFor(9333));
  });
  it("a stale display lock (a dead server) is cleared; a live one is left alone; none is free", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-x-"));
    fs.mkdirSync(path.join(tmp, ".X11-unix"), { recursive: true });
    expect(clearStaleDisplay(7, tmp)).toBe("free");
    fs.writeFileSync(path.join(tmp, ".X7-lock"), "  999999999\n");   // no such process
    fs.writeFileSync(path.join(tmp, ".X11-unix", "X7"), "");
    expect(clearStaleDisplay(7, tmp)).toBe("cleared");
    expect(fs.existsSync(path.join(tmp, ".X7-lock"))).toBe(false);
    expect(fs.existsSync(path.join(tmp, ".X11-unix", "X7"))).toBe(false);
    fs.writeFileSync(path.join(tmp, ".X8-lock"), `${process.pid}\n`);   // this very process: alive
    expect(clearStaleDisplay(8, tmp)).toBe("live");
    expect(fs.existsSync(path.join(tmp, ".X8-lock"))).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
