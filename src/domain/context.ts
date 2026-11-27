// What every domain function receives: the store, the configuration, the mailer, a logger and a clock.
import type { Logger } from "pino";
import type { Store } from "../db.js";
import type { Config } from "../config.js";
import type { Mailer } from "../mail/mailer.js";
import type { Classifier } from "../classifier.js";
import { randomBytes, createHash } from "node:crypto";

export interface Ctx {
  store: Store;
  config: Config;
  mail: Mailer;
  log: Logger;
  now: () => Date;
  classify: Classifier | null;   // null: declared capabilities only
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
export const nameKey = (name: string) => name.trim().toLowerCase();
