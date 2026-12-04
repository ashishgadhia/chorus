// The agent's browser, on the console. Chromium runs inside the container on a virtual display (an X server drawing
// into memory: a desktop browser with no screen anyone looks at, so sites see an ordinary Chrome; where there is no
// Xvfb, on a laptop, it runs headless instead); the daemon starts it on a local debugging port, and when the owner opens the Browser tab the daemon streams the page as
// frames and injects the owner's clicks and keys, through Chrome's own DevTools protocol. The agent's scripts use
// the same browser by connecting to the port (puppeteer.connect({ browserURL: "http://127.0.0.1:9222" })), so a page
// the owner signed in to is the page the agent continues on. The profile lives in a hidden folder of the home and is
// kept across starts and stops, so a sign-in the owner makes here outlives the task and the next run, until the owner
// forgets it (Forget sign-ins stops the browser and clears the profile): starting, stopping, forgetting and taking the
// controls are notices on bench, posted by Chorus.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

export const DEFAULT_PORT = 9222;
export const VIEW = { w: 1280, h: 800 };
export const SCREEN = { w: 1920, h: 1400 };   // the virtual display: room for any watcher's viewport (watch clamps to 1920×1400)
const XVFB = process.env.XVFB_PATH || "/usr/bin/Xvfb";
/** The display number for the browser on a port: one per browser, so the daemon's and a tool's own never share. */
export const displayFor = (port) => 90 + (Number(port) % 100);
/** Chromium's arguments. On a display it is a desktop browser and says so to every site; with none it runs headless. */
export function launchArgs({ display, port, profile, url, w, h }) {
  const size = display ? { w: w || SCREEN.w, h: h || SCREEN.h } : { w: w || VIEW.w, h: h || VIEW.h };
  return [
    ...(display ? ["--window-position=0,0", "--hide-crash-restore-bubble"] : ["--headless=new"]),
    "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", "--disable-extensions", "--disable-features=TranslateUI", "--password-store=basic", "--use-mock-keychain",
    `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", `--user-data-dir=${profile}`, `--window-size=${size.w},${size.h}`, "--lang=en-US", url,
  ];
}
/** Chromium's singleton files in a profile no browser holds (one the box lost) are cleared; the profile, with its sign-ins, stays. */
export function clearStaleProfileLocks(profile) {
  for (const f of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) { try { fs.rmSync(path.join(profile, f), { force: true }); } catch { /* fine */ } }
}
/** A display's lock and socket left by an X server that is gone (a box lost mid-run) are cleared; a live one is left alone. */
export function clearStaleDisplay(num, tmp = "/tmp") {
  const lock = path.join(tmp, `.X${num}-lock`), sock = path.join(tmp, ".X11-unix", `X${num}`);
  if (!fs.existsSync(lock) && !fs.existsSync(sock)) return "free";
  let pid = 0; try { pid = parseInt(fs.readFileSync(lock, "utf8").trim(), 10) || 0; } catch { /* no lock, a socket alone */ }
  if (pid) { try { process.kill(pid, 0); return "live"; } catch { /* no such process */ } }
  for (const f of [lock, sock]) { try { fs.rmSync(f, { force: true }); } catch { /* fine */ } }
  return "cleared";
}
const BUTTONS = { 0: "left", 1: "middle", 2: "right", left: "left", middle: "middle", right: "right" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One input event from the console applied to a page: mouse moves, presses and wheels, keys down and up, or a run of text. */
export async function applyInput(page, ev) {
  const x = Number(ev.x) || 0, y = Number(ev.y) || 0;
  switch (ev.type) {
    case "move": return page.mouse.move(x, y);
    case "down": await page.mouse.move(x, y); return page.mouse.down({ button: BUTTONS[ev.button] ?? "left", clickCount: Number(ev.clicks) || 1 });
    case "up": return page.mouse.up({ button: BUTTONS[ev.button] ?? "left", clickCount: Number(ev.clicks) || 1 });
    case "wheel": await page.mouse.move(x, y); return page.mouse.wheel({ deltaX: Number(ev.dx) || 0, deltaY: Number(ev.dy) || 0 });
    case "keydown": case "keyup": {
      const key = String(ev.key ?? "");
      if (!key || key === "Unidentified" || key === "Dead" || key === "Process") return;
      try { return ev.type === "keydown" ? await page.keyboard.down(key) : await page.keyboard.up(key); }
      catch (e) { if (ev.type === "keydown" && key.length === 1) return page.keyboard.sendCharacter(key); throw e; }   // a character outside the US layout is inserted as text
    }
    case "text": return page.keyboard.type(String(ev.text ?? "").slice(0, 4000));
    default: return;
  }
}

/** The browser of one container: its lifecycle, one screencast fanned out to the watchers, the owner's input. */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/** The page a browser opens on when nobody named one: who it belongs to and what to do, drawn by the browser itself. */
export const startPage = (name) => "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>${esc(name)}'s browser</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f12;color:#e8e6e1;font:17px/1.55 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif}main{max-width:34rem;padding:2rem;text-align:center}h1{font-weight:600;font-size:1.5rem;margin:0 0 .5rem}p{color:#a9a69f;margin:.35rem 0}em{color:#f0b429;font-style:normal}</style><main><h1>${esc(name)}'s browser</h1><p>Running inside the container, with no screen of its own.</p><p>Type an address above and press <em>Go</em>, or click here to take the controls. ${esc(name)} drives this same browser for its work.</p></main>`);

export function makeBrowser({ home = os.homedir(), port = DEFAULT_PORT, chrome = process.env.CHROME_PATH || "/usr/bin/chromium", name = "the agent", log = () => {} } = {}) {
  const profile = path.join(home, ".browser", "profile");
  let child = null;      // the Chromium this daemon launched
  let xvfb = null;       // the virtual display this daemon started (Linux with Xvfb; null = headless)
  const displayNum = displayFor(port);
  /** The virtual display, started once and kept across browser restarts; null where there is none. */
  async function startDisplay() {
    if (xvfb && xvfb.exitCode === null) return `:${displayNum}`;
    if (process.platform !== "linux" || !fs.existsSync(XVFB)) return null;
    if (clearStaleDisplay(displayNum) === "live") { log(`display :${displayNum} is another's; the browser runs headless`); return null; }
    const x = spawn(XVFB, [`:${displayNum}`, "-screen", "0", `${SCREEN.w}x${SCREEN.h}x24`, "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "pipe"], env: process.env });
    let err = ""; x.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    x.on("exit", (code) => { if (xvfb === x) { xvfb = null; log(`display :${displayNum} exited (${code})`); } });
    const sock = `/tmp/.X11-unix/X${displayNum}`;
    for (let i = 0; i < 50; i++) { if (fs.existsSync(sock)) { xvfb = x; log(`display :${displayNum} up (${SCREEN.w}×${SCREEN.h})`); return `:${displayNum}`; } if (x.exitCode !== null) break; await sleep(100); }
    try { x.kill("SIGKILL"); } catch { /* gone */ }
    log(`the virtual display did not start${err ? `: ${err.trim().split("\n").pop()}` : ""}; the browser runs headless`);
    return null;
  }
  function stopDisplay() { const x = xvfb; if (!x) return; xvfb = null; try { x.kill("SIGTERM"); } catch { /* gone */ } }
  let conn = null;       // { browser, page, cdp, watchers: Map<sid, send>, w, h }
  let puppeteer = null;
  const pptr = async () => { if (!puppeteer) puppeteer = (await import("puppeteer-core")).default; return puppeteer; };
  const get = async (p) => { try { const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; } };
  const version = () => get("/json/version");
  const pages = async () => ((await get("/json/list")) ?? []).filter((t) => t.type === "page" && !String(t.url).startsWith("devtools://"));

  async function status() {
    const v = await version();
    let url = null, title = null;
    if (conn?.page) { try { url = conn.page.url(); title = await conn.page.title(); } catch { /* gone */ } }
    else if (v) { const p = (await pages()).at(-1); if (p) { url = p.url; title = p.title; } }
    return { running: !!v, ours: !!child, url, title, watchers: conn ? conn.watchers.size : 0, chrome: v?.Browser ?? null, display: xvfb ? `:${displayNum}` : null, profile: fs.existsSync(path.join(profile, "Default")) };
  }

  async function start({ url } = {}) {
    if (await version()) { if (url) await navigate(url); return status(); }
    if (!fs.existsSync(chrome)) throw new Error(`no browser at ${chrome}: the image needs Chromium`);
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    clearStaleProfileLocks(profile);   // nothing answers on the port, so a lock left by a browser the box lost is stale; the sign-ins stay
    const display = await startDisplay();
    const args = launchArgs({ display, port, profile, url: url || startPage(name) });
    const c = spawn(chrome, args, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, HOME: home, ...(display ? { DISPLAY: display } : {}) } });
    child = c;
    let err = "";
    c.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    c.on("exit", (code) => { log(`browser exited (${code})`); if (child === c) child = null; void drop(); });
    for (let i = 0; i < 60; i++) {
      if (await version()) { log(`browser started on ${port}${display ? ` (display ${display})` : " (headless)"}`); return status(); }
      if (child !== c) throw new Error(`the browser did not start: ${err.trim().split("\n").filter((l) => !/zygote|Broken pipe/.test(l)).pop() || err.trim().split("\n").pop() || "no output"}`);
      await sleep(250);
    }
    try { c.kill("SIGKILL"); } catch { /* gone */ }
    throw new Error("the browser did not answer on its port in 15 s");
  }

  async function stop() {
    await drop();
    const c = child;
    if (c) { child = null; try { c.kill("SIGTERM"); } catch { /* gone */ } await new Promise((r) => { const t = setTimeout(() => { try { c.kill("SIGKILL"); } catch { /* gone */ } r(); }, 5000); c.once("exit", () => { clearTimeout(t); r(); }); }); }
    else if (await version()) { await new Promise((r) => execFile("pkill", ["-f", `--remote-debugging-port=${port}`], () => r())); await sleep(800); }   // one the agent started itself
    stopDisplay();
    log("browser stopped; the profile and its sign-ins are kept");
    return { ...(await status()), cleared: false };
  }
  /** Stop, then clear the profile and with it every sign-in made in this browser; Chromium may still be writing as it dies, so the wipe is retried. */
  async function forget() {
    await stop();
    let cleared = false;
    for (let i = 0; i < 12 && !cleared; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); cleared = !fs.existsSync(profile); } catch { /* still being written */ } if (!cleared) await sleep(300); }
    log(cleared ? "profile cleared: every sign-in forgotten" : "the profile could not be cleared yet; forget again in a moment");
    return { ...(await status()), cleared };
  }

  /** Attach to the running browser (connecting if needed) and to its newest page. */
  async function connect() {
    if (conn) return conn;
    if (!(await version())) throw new Error("the browser is not running: start it first");
    const p = await pptr();
    const browser = await p.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
    const c = { browser, page: null, cdp: null, watchers: new Map(), w: VIEW.w, h: VIEW.h };
    conn = c;
    browser.on("disconnected", () => { if (conn === c) { conn = null; for (const send of c.watchers.values()) send({ ev: "info", state: "gone", text: "the browser went away" }); } });
    browser.on("targetcreated", (t) => { if (conn === c && t.type() === "page") t.page().then((pg) => pg && attach(pg)).catch(() => { /* gone already */ }); });   // a popup (a sign-in window) becomes the page shown
    browser.on("targetdestroyed", () => { if (conn === c && c.page && c.page.isClosed()) browser.pages().then((ps) => { const next = ps.filter((x) => !x.url().startsWith("devtools://")).at(-1); return next ? attach(next) : null; }).catch(() => { /* none left */ }); });
    const ps = (await browser.pages()).filter((x) => !x.url().startsWith("devtools://"));
    await attach(ps.at(-1) ?? await browser.newPage());
    return c;
  }
  async function attach(page) {
    const c = conn; if (!c || c.page === page) return;
    if (c.cdp) { const old = c.cdp; c.cdp = null; try { await old.send("Page.stopScreencast"); await old.detach(); } catch { /* fine */ } }
    c.page = page;
    try { await page.setViewport({ width: c.w, height: c.h, deviceScaleFactor: 1 }); } catch { /* a closing page */ }
    page.on("framenavigated", (f) => { if (c.page === page && f === page.mainFrame()) void info(); });
    page.on("load", () => { if (c.page === page) void info(); });
    if (c.watchers.size) await screencast();
    void info();
  }
  async function info() {
    const c = conn; if (!c?.page) return;
    let title = ""; try { title = await c.page.title(); } catch { /* navigating */ }
    broadcast({ ev: "info", url: c.page.url(), title });
  }
  const broadcast = (m) => { const c = conn; if (c) for (const send of c.watchers.values()) send(m); };
  async function screencast() {
    const c = conn; if (!c?.page || c.cdp) return;
    const cdp = await c.page.createCDPSession();
    c.cdp = cdp;
    cdp.on("Page.screencastFrame", (f) => {
      broadcast({ ev: "frame", data: f.data, w: f.metadata.deviceWidth, h: f.metadata.deviceHeight });
      cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => { /* detached */ });
    });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: c.w, maxHeight: c.h, everyNthFrame: 1 });
  }
  async function stopcast() { const c = conn; if (!c?.cdp) return; const cdp = c.cdp; c.cdp = null; try { await cdp.send("Page.stopScreencast"); await cdp.detach(); } catch { /* fine */ } }
  async function drop() { const c = conn; if (!c) return; conn = null; await stopcast().catch(() => {}); try { await c.browser.disconnect(); } catch { /* gone */ } }

  /** A viewer on the console: frames go to `send` until unwatch; the first frame is a screenshot so the tab is not blank. */
  const clamp = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, n)) : 0; };
  async function watch(sid, send, size = {}) {
    const c = await connect();
    const w = clamp(size.w, 320, 1920) || c.w, h = clamp(size.h, 320, 1400) || c.h;
    if ((w !== c.w || h !== c.h) && c.page) {   // the newest watcher's size is the page's size: a phone gets a phone-sized page
      c.w = w; c.h = h;
      try { await c.page.setViewport({ width: w, height: h, deviceScaleFactor: 1 }); } catch { /* a closing page */ }
      await stopcast();
    }
    c.watchers.set(sid, send);
    if (!c.cdp) await screencast();
    void info();
    try { const shot = await c.page.screenshot({ type: "jpeg", quality: 60, encoding: "base64" }); send({ ev: "frame", data: shot, w: c.w, h: c.h }); } catch { /* the screencast's first frame follows */ }
    return status();
  }
  async function unwatch(sid) { const c = conn; if (!c) return; c.watchers.delete(sid); if (!c.watchers.size) await stopcast(); }
  async function input(ev) { const c = conn; if (!c?.page) throw new Error("no page to send that to"); return applyInput(c.page, ev); }
  async function navigate(url) {
    const c = await connect();
    const u = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    try { await c.page.goto(u, { waitUntil: "domcontentloaded", timeout: 30000 }); } catch (e) { broadcast({ ev: "info", url: c.page.url(), title: "", text: String(e?.message ?? e).split("\n")[0] }); }
    return status();
  }
  async function close() { await drop(); }

  return { profile, status, start, stop, forget, watch, unwatch, input, navigate, close };
}
