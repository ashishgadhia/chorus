#!/usr/bin/env node
// Browser tools for the agent: an MCP server over stdio that drives the Chromium beside the daemon, the same browser
// the owner watches and can take over on the Browser tab of the agent's console. The agent sees a page as a snapshot
// (title, address, the interactive elements with refs, the text) or as a screenshot, and acts by ref: click, type,
// fill, select, press. A sign-in the page needs from a person is not the agent's to make: it calls the chorus
// `handoff` tool and stops; the owner takes the controls, hands back, and the run resumes in the same browser.
// With no daemon (a laptop), the tools launch a browser of their own at CHROME_PATH.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const PORT = Number(process.env.CHORUS_BROWSER_PORT) || 9222;
const CTL = Number(process.env.CHORUS_DAEMON_PORT) || 9333;
const INTERACTIVE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=textbox], [role=checkbox], [role=radio], [role=menuitem], [role=tab], [role=combobox], [role=option], [contenteditable=true]';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let puppeteer = null, browser = null, page = null, local = null;

const up = () => fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false);
async function ensure() {
  if (browser?.connected) { if (!page || page.isClosed()) page = (await pages()).at(-1) ?? await browser.newPage(); return page; }
  if (!(await up())) {
    const r = await fetch(`http://127.0.0.1:${CTL}/browser/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(40000) }).catch(() => null);
    if (!r || !r.ok) {   // no daemon: a browser of this process's own
      const { makeBrowser } = await import("./browser.mjs");
      local ??= makeBrowser({ home: process.env.CHORUS_BROWSER_HOME || os.homedir(), port: PORT, name: process.env.AGENT_NAME || "the agent", log: () => {} });
      await local.start();
    }
  }
  puppeteer ??= (await import("puppeteer-core")).default;
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null });
  browser.on("disconnected", () => { browser = null; page = null; });
  page = (await pages()).at(-1) ?? await browser.newPage();
  return page;
}
const pages = async () => (await browser.pages()).filter((p) => !p.url().startsWith("devtools://"));

/** The page as words: title, address, the interactive elements with refs (marked on the elements for the next action), the text. */
async function snapshot(p, { max = 60, textMax = 6000 } = {}) {
  const data = await p.evaluate((sel, max) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const clean = (s) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
    const label = (el) => clean(el.getAttribute("aria-label") || el.getAttribute("placeholder") || (el.labels && el.labels[0] && el.labels[0].innerText) || el.innerText || el.value || el.getAttribute("name") || el.getAttribute("title") || el.getAttribute("alt") || "");
    const role = (el) => el.getAttribute("role") || ({ A: "link", BUTTON: "button", INPUT: el.type === "checkbox" ? "checkbox" : el.type === "radio" ? "radio" : el.type === "submit" || el.type === "button" ? "button" : "textbox", SELECT: "combobox", TEXTAREA: "textbox", SUMMARY: "button" })[el.tagName] || el.tagName.toLowerCase();
    document.querySelectorAll("[data-chorus-ref]").forEach((e) => e.removeAttribute("data-chorus-ref"));
    const out = []; let n = 0; const all = document.querySelectorAll(sel);
    for (const el of all) {
      if (!vis(el)) continue; if (n >= max) break;
      n++; const ref = `e${n}`; el.setAttribute("data-chorus-ref", ref);
      const extra = el.tagName === "A" ? ` → ${String(el.getAttribute("href") ?? "").slice(0, 100)}` : (el.tagName === "INPUT" || el.tagName === "TEXTAREA") ? (el.value ? ` (value: ${String(el.value).slice(0, 40)})` : el.type && el.type !== "text" ? ` (${el.type})` : "") : el.tagName === "SELECT" ? ` (${el.selectedOptions[0]?.text ?? ""})` : "";
      out.push(`[${ref}] ${role(el)} "${label(el)}"${extra}`);
    }
    return { title: document.title, url: location.href, text: (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim(), elements: out, total: all.length };
  }, INTERACTIVE, max);
  const text = data.text.length > textMax ? data.text.slice(0, textMax) + `\n…(${data.text.length - textMax} more characters)` : data.text;
  return `${data.title || "(no title)"}\n${data.url}\n\nInteractive (${data.elements.length}${data.total > data.elements.length ? ` of ${data.total}` : ""}; refs are for click, type, fill, select):\n${data.elements.join("\n") || "(none)"}\n\nText:\n${text || "(none)"}`;
}
const byRef = async (p, ref) => { const el = await p.$(`[data-chorus-ref="${String(ref).replace(/[^\w-]/g, "")}"]`); if (!el) throw new Error(`${ref} is not on the page any more; take a snapshot and use a fresh ref`); return el; };
const settle = async (p) => { await Promise.race([p.waitForNavigation({ timeout: 4000, waitUntil: "domcontentloaded" }).catch(() => null), sleep(700)]); await sleep(150); };
const after = async (p) => snapshot(p, { max: 40, textMax: 2500 });
const text = (t) => ({ content: [{ type: "text", text: String(t) }] });
const fail = (e) => ({ content: [{ type: "text", text: `error: ${String(e?.message ?? e)}` }], isError: true });
const run = (fn) => async (args) => { try { return await fn(await ensure(), args ?? {}); } catch (e) { return fail(e); } };

const server = new McpServer({ name: "browser", version: "0.1.0" }, { instructions: "The browser beside you in the container, the one your owner watches and can take over on the Browser tab of your console. Take a snapshot to see a page and its refs; act by ref. When a page needs your owner (a sign-in, a code, a captcha), call the chorus handoff tool and stop; the run resumes when the owner hands back, in this same browser." });
server.registerTool("navigate", { title: "Navigate", description: "Open an address in the browser and return the page as a snapshot.", inputSchema: { url: z.string().max(2000) } },
  run(async (p, { url }) => { const u = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`; await p.goto(u, { waitUntil: "domcontentloaded", timeout: 45000 }); await sleep(300); return text(await snapshot(p)); }));
server.registerTool("snapshot", { title: "Snapshot", description: "The current page as words: title, address, the interactive elements with refs, the text. Refs (e1, e2, …) are what click, type, fill and select take; they are renewed by every snapshot.", inputSchema: { max: z.number().int().min(5).max(200).optional() } },
  run(async (p, { max }) => text(await snapshot(p, { max: max ?? 60 }))));
server.registerTool("click", { title: "Click", description: "Click an element by its ref from the last snapshot; returns the page after.", inputSchema: { ref: z.string().max(10) } },
  run(async (p, { ref }) => { const el = await byRef(p, ref); await el.click(); await settle(p); return text(await after(p)); }));
server.registerTool("type", { title: "Type", description: "Type into a field by ref, replacing what is there; submit presses Enter after.", inputSchema: { ref: z.string().max(10), text: z.string().max(4000), submit: z.boolean().optional() } },
  run(async (p, { ref, text: t, submit }) => { const el = await byRef(p, ref); await el.click({ clickCount: 3 }); await p.keyboard.press("Backspace"); await el.type(t, { delay: 10 }); if (submit) { await p.keyboard.press("Enter"); await settle(p); } return text(await after(p)); }));
server.registerTool("fill", { title: "Fill", description: "Fill several fields by ref at once, then optionally submit (Enter in the last).", inputSchema: { fields: z.array(z.object({ ref: z.string().max(10), text: z.string().max(4000) })).min(1).max(20), submit: z.boolean().optional() } },
  run(async (p, { fields, submit }) => { for (const f of fields) { const el = await byRef(p, f.ref); await el.click({ clickCount: 3 }); await p.keyboard.press("Backspace"); await el.type(f.text, { delay: 10 }); } if (submit) { await p.keyboard.press("Enter"); await settle(p); } return text(await after(p)); }));
server.registerTool("select", { title: "Select", description: "Choose an option in a select by ref: the option's value or its visible text.", inputSchema: { ref: z.string().max(10), value: z.string().max(200) } },
  run(async (p, { ref, value }) => { const el = await byRef(p, ref); const picked = await el.select(value); if (!picked.length) { const byText = await el.evaluate((s, v) => { const o = [...s.options].find((x) => x.text.trim() === v); if (!o) return null; s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); return o.value; }, value); if (!byText) throw new Error(`no option ${JSON.stringify(value)}`); } await settle(p); return text(await after(p)); }));
server.registerTool("press", { title: "Press a key", description: "Press a key on the page: Enter, Tab, Escape, ArrowDown, a letter…", inputSchema: { key: z.string().max(30) } },
  run(async (p, { key }) => { await p.keyboard.press(key); await settle(p); return text(await after(p)); }));
const OUT = process.env.CHORUS_OUT || path.join(os.homedir(), "out");
const slug = (s) => String(s || "page").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "page";
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
server.registerTool("screenshot", { title: "Screenshot", description: "The page as a picture, saved in your out tray (out/shots/…) and shown to you; the answer names the file. Name it in your reply (as out/shots/…) to attach it and link to it. name: a word or two for the file.", inputSchema: { fullPage: z.boolean().optional(), name: z.string().max(60).optional() } },
  run(async (p, { fullPage, name }) => {
    const data = await p.screenshot({ type: "jpeg", quality: 70, fullPage: !!fullPage, encoding: "base64" });
    const title = await p.title();
    const file = `${stamp()}-${slug(name || title || p.url())}.jpg`;
    fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });
    fs.writeFileSync(path.join(OUT, "shots", file), Buffer.from(data, "base64"));
    return { content: [{ type: "image", data, mimeType: "image/jpeg" }, { type: "text", text: `${title}\n${p.url()}\nsaved as out/shots/${file} (name it in your reply to attach it)` }] };
  }));
server.registerTool("wait", { title: "Wait", description: "Wait for text to appear on the page, or for a number of milliseconds (at most 30000). For pages, never for people: when a sign-in, a code or a choice needs the owner, call the chorus handoff tool instead of waiting.", inputSchema: { text: z.string().max(200).optional(), ms: z.number().int().min(0).max(30000).optional() } },
  run(async (p, { text: t, ms }) => { if (t) await p.waitForFunction((s) => (document.body?.innerText || "").includes(s), { timeout: ms ?? 15000 }, t); else await sleep(ms ?? 1000); return text(await after(p)); }));
server.registerTool("back", { title: "Back", description: "Go back one page.", inputSchema: {} },
  run(async (p) => { await p.goBack({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null); return text(await after(p)); }));
server.registerTool("tabs", { title: "Tabs", description: "List the browser's tabs, or switch to one by index.", inputSchema: { index: z.number().int().min(0).optional() } },
  run(async (_p, { index }) => { const ps = await pages(); if (index !== undefined) { if (!ps[index]) throw new Error(`no tab ${index}`); page = ps[index]; await page.bringToFront(); return text(await after(page)); } const lines = []; for (let i = 0; i < ps.length; i++) lines.push(`${i}${ps[i] === page ? " *" : ""}: ${await ps[i].title()} ${ps[i].url()}`); return text(lines.join("\n") || "(no tabs)"); }));

await server.connect(new StdioServerTransport());
