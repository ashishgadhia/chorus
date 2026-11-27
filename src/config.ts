// Configuration: environment first, Secret Manager second. A variable named X_SECRET_NAME is resolved at boot
// from Google Secret Manager (the instance's service account) into X, so nothing secret sits in a file.
import { z } from "zod";

const Env = z.object({
  DEPLOY_ENV: z.enum(["local", "test", "production"]).default("local"),
  PORT: z.coerce.number().int().positive().default(3200),
  PUBLIC_URL: z.string().url().default("http://127.0.0.1:3200"),
  MONGODB_URI: z.string().min(1).optional(),
  MONGODB_DB: z.string().min(1).default("chorus"),
  MAIL_PROVIDER: z.enum(["log", "sendgrid"]).default("log"),
  MAIL_FROM: z.string().default("Chorus <chorus@example.org>"),
  SENDGRID_API_KEY: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  SESSION_SECRET: z.string().min(16).optional(),
  DEV_MINT_SECRET: z.string().optional(),
  ALLOWED_DOMAIN: z.string().optional(),            // defaults to the creator's domain
  CREATOR_EMAIL: z.string().email(),                // the one person who creates agents and issues invites
  ADMIN_EMAILS: z.string().default(""),             // the admins beside the creator, comma-separated
  ANTHROPIC_API_KEY: z.string().optional(),
  CLASSIFIER: z.enum(["model", "declared", "off"]).default("model"),   // off: no governance reading (tests)
  CLASSIFIER_MODEL: z.string().default("claude-opus-5-5"),
  LOG_LEVEL: z.string().default("info"),
  GCP_PROJECT: z.string().optional(),
});
export type Config = Omit<z.infer<typeof Env>, "ALLOWED_DOMAIN"> & { admins: string[]; ALLOWED_DOMAIN: string };

const SECRET_SUFFIX = "_SECRET_NAME";

async function metadataToken(): Promise<string> {
  const r = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", { headers: { "Metadata-Flavor": "Google" } });
  if (!r.ok) throw new Error(`metadata token: ${r.status}`);
  return ((await r.json()) as { access_token: string }).access_token;
}

async function readSecret(project: string, name: string, token: string): Promise<string> {
  const r = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${name}/versions/latest:access`, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`secret ${name}: ${r.status}`);
  const j = (await r.json()) as { payload: { data: string } };
  return Buffer.from(j.payload.data, "base64").toString("utf8");
}

/** Resolve every *_SECRET_NAME variable into its base variable, then parse. Secret values never reach a log. */
export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<Config> {
  const names = Object.keys(env).filter((k) => k.endsWith(SECRET_SUFFIX) && env[k]);
  const merged: Record<string, string | undefined> = { ...env };
  if (names.length) {
    const project = env.GCP_PROJECT;
    if (!project) throw new Error("GCP_PROJECT is required when *_SECRET_NAME variables are set");
    const token = await metadataToken();
    for (const k of names) merged[k.slice(0, -SECRET_SUFFIX.length)] = await readSecret(project, env[k]!, token);
  }
  const parsed = Env.parse(merged);
  const creator = parsed.CREATOR_EMAIL.toLowerCase();
  const admins = Array.from(new Set([creator, ...parsed.ADMIN_EMAILS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)]));
  const ALLOWED_DOMAIN = (parsed.ALLOWED_DOMAIN ?? creator.split("@")[1]).toLowerCase();
  if (parsed.DEPLOY_ENV === "production") {
    for (const k of ["MONGODB_URI", "SESSION_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const) if (!parsed[k]) throw new Error(`${k} is required in production`);
    if (parsed.DEV_MINT_SECRET) throw new Error("DEV_MINT_SECRET must not be set in production");
  }
  return { ...parsed, CREATOR_EMAIL: creator, ALLOWED_DOMAIN, admins };
}
