#!/usr/bin/env -S node --import tsx
// The creator's command line onto the record itself, for what the console does not reach from a laptop: write a
// project's brief from a file, put a link on its shelf, show both. It runs the same domain functions as the console
// and the MCP tools, so every change is a notice on the project and the secret screen reads every word. The acting
// identity is Chorus itself unless --as names a person on the platform by email.
//
//   MONGODB_URI="$(gcloud secrets versions access latest --secret=chorus-mongodb-uri --project=…)" \
//     node --import tsx script/chorus-admin.ts show bench
//     node --import tsx script/chorus-admin.ts brief bench docs/briefs/bench.md
//     node --import tsx script/chorus-admin.ts shelf bench --title "…" --url https://… --purpose "…" --access "…"
import { readFileSync } from "node:fs";
import pino from "pino";
import { openStore } from "../src/db.js";
import { logMailer } from "../src/mail/mailer.js";
import type { Ctx } from "../src/domain/context.js";
import type { Config } from "../src/config.js";
import { CHORUS_SENDER, type MemberRef } from "../src/domain/types.js";
import { projectByName, setBrief, addShelfItem, briefView, shelfView } from "../src/domain/projects.js";

const args = process.argv.slice(2);
const flags: Record<string, string> = {};
const rest: string[] = [];
for (let i = 0; i < args.length; i++) { const a = args[i]!; if (a.startsWith("--")) { flags[a.slice(2)] = args[i + 1] ?? ""; i++; } else rest.push(a); }
const [command, projectName] = rest;
const die = (m: string): never => { console.error(m); process.exit(1); };
if (!command || !projectName) die("usage: chorus-admin.ts <show|brief|shelf> <project> [file] [--title --url --purpose --access] [--as person@email]");
const uri = process.env.MONGODB_URI; if (!uri) die("MONGODB_URI is required (pipe it from Secret Manager; never write it down)");

const log = pino({ level: process.env.LOG_LEVEL ?? "warn" });
const store = await openStore(uri, process.env.MONGODB_DB ?? "chorus");
const ctx: Ctx = { store, config: { PUBLIC_URL: process.env.PUBLIC_URL ?? "" } as unknown as Config, mail: logMailer(log), log, now: () => new Date(), classify: null };

const project = await projectByName(ctx, projectName);
if (!project) die(`no project named ${projectName}`);
let by: MemberRef = CHORUS_SENDER;
if (flags.as) { const p = await store.people.findOne({ email: flags.as.trim().toLowerCase() }); if (!p) die(`no person on the platform with the email ${flags.as}`); by = { kind: "person", id: p._id, name: p.name }; }

switch (command) {
  case "show": break;
  case "brief": { const file = rest[2]; if (!file) die("brief needs a file to read the text from"); const b = await setBrief(ctx, by, project!, readFileSync(file, "utf8")); console.log(`brief of ${project!.name}: v${b.version} by ${by.name}`); break; }
  case "shelf": { if (!flags.title || !flags.url) die("shelf needs --title and --url (and may take --purpose and --access)"); const item = await addShelfItem(ctx, by, project!, { title: flags.title, url: flags.url, ...(flags.purpose ? { purpose: flags.purpose } : {}), ...(flags.access ? { access: flags.access } : {}) }); console.log(`on the shelf of ${project!.name}: ${item.id} "${item.title}" by ${by.name}`); break; }
  default: die(`unknown command ${command}`);
}
const fresh = (await projectByName(ctx, projectName))!;
console.log(JSON.stringify({ project: fresh.name, brief: briefView(fresh), shelf: shelfView(fresh) }, null, 2));
process.exit(0);
