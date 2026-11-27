// Boot: configuration, store, mailer, the built-in bench project, the admins, the app and Conductor. Shared by
// src/index.ts and the tests, which pass their own URI and skip the listener.
import pino from "pino";
import { loadConfig, type Config } from "./config.js";
import { openStore, type Store } from "./db.js";
import { logMailer, sendgridMailer, type Mailer } from "./mail/mailer.js";
import type { Ctx } from "./domain/context.js";
import { seedPeople } from "./http/auth.js";
import { projectByName, createProject } from "./domain/projects.js";
import { getSettings } from "./domain/settings.js";
import { BENCH, CHORUS_SENDER } from "./domain/types.js";
import { buildApp } from "./http/app.js";
import { Conductor } from "./conductor/conductor.js";
import { anthropicClassifier, type Classifier } from "./classifier.js";
import { defaultGovernance } from "./domain/governance.js";

export interface Booted { ctx: Ctx; app: ReturnType<typeof buildApp>; conductor: Conductor; close: () => Promise<void> }

export async function boot(overrides: Partial<Config> & { env?: NodeJS.ProcessEnv; conductor?: { tickMs?: number; changeStream?: boolean; start?: boolean } } = {}): Promise<Booted> {
  const config: Config = { ...(await loadConfig(overrides.env ?? process.env)), ...overrides };
  const log = pino({ level: config.LOG_LEVEL, ...(config.DEPLOY_ENV === "test" ? { enabled: false } : {}) });
  if (!config.MONGODB_URI) throw new Error("MONGODB_URI (or MONGODB_URI_SECRET_NAME) is required");
  const store: Store = await openStore(config.MONGODB_URI, config.MONGODB_DB);
  const mail: Mailer = config.MAIL_PROVIDER === "sendgrid" && config.SENDGRID_API_KEY ? sendgridMailer(log, config.SENDGRID_API_KEY, config.MAIL_FROM) : logMailer(log);
  let classify: Classifier | null = null;
  if (config.CLASSIFIER === "model") {
    if (config.ANTHROPIC_API_KEY) classify = anthropicClassifier({ apiKey: config.ANTHROPIC_API_KEY, model: config.CLASSIFIER_MODEL });
    else log.warn("CLASSIFIER is model but no ANTHROPIC_API_KEY (or _SECRET_NAME) is set; requests are read from their declared asks only");
  }
  const ctx: Ctx = { store, config, mail, log, now: () => new Date(), classify };

  await getSettings(ctx);
  await seedPeople(ctx);
  for (const p of await store.projects.find({ governance: { $exists: false } }).toArray()) await store.projects.updateOne({ _id: p._id }, { $set: { governance: defaultGovernance(new Date(), "chorus") } });
  if (!(await projectByName(ctx, BENCH))) await createProject(ctx, CHORUS_SENDER, { name: BENCH, ownerEmail: config.CREATOR_EMAIL, builtIn: true });
  // every person is in bench
  const bench = (await projectByName(ctx, BENCH))!;
  for (const p of await store.people.find({}).toArray()) {
    const { addMember } = await import("./domain/projects.js");
    await addMember(ctx, CHORUS_SENDER, bench, { kind: "person", id: p._id, name: p.name }, "");
  }

  const app = buildApp(ctx);
  const conductor = new Conductor(ctx, overrides.conductor);
  if (overrides.conductor?.start !== false) await conductor.start();
  return { ctx, app, conductor, close: async () => { await conductor.stop(); await store.client.close(); } };
}
