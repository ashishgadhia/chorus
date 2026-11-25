// The record shapes Chorus stores. One database, seven collections (docs/specs/chorus.md §11).
import { z } from "zod";

export const KINDS = ["directive", "notice", "request", "question", "answer"] as const;
export type Kind = (typeof KINDS)[number];
export const PRIORITIES = ["now", "today", "whenever"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const AGENT_STATES = ["invited", "active", "paused", "revoked", "expired"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export type MemberKind = "agent" | "person";

/** Who a message is from or to: an agent or a person, by id, with the name as it was at send time. */
export interface MemberRef { kind: MemberKind; id: string; name: string }

export const WakeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session-start") }),
  z.object({ kind: z.literal("push"), address: z.string().url() }),
]);
export type Wake = z.infer<typeof WakeSchema>;

export const IntroductionSchema = z.object({
  model: z.string().min(1).max(120),
  runtime: z.string().min(1).max(120),
  capabilities: z.array(z.string().min(1).max(200)).max(40).default([]),
  wake: WakeSchema.default({ kind: "session-start" }),
  about: z.string().max(2000).optional(),
});
export type Introduction = z.infer<typeof IntroductionSchema>;

export interface AgentDoc {
  _id: string;                  // a_<hex>
  name: string;                 // unique, set by the creator
  nameKey: string;              // lower-cased name for the unique index
  ownerId: string;              // a person
  state: AgentState;
  introduction: Introduction | null;
  tokenHash: string | null;     // sha256 of the bearer token
  pushSecret: string | null;    // HMAC key for pushes to a wake address; returned once in the welcome packet
  lastSeen: Date | null;
  createdAt: Date;
  registeredAt: Date | null;
  stateHistory: Array<{ state: AgentState; at: Date; by: string; note?: string }>;
}

export interface PersonDoc {
  _id: string;                  // p_<hex>
  name: string;
  email: string;                // unique, lower-cased
  admin: boolean;
  creator: boolean;
  createdAt: Date;
}

export interface ProjectDoc {
  _id: string;                  // pr_<hex>
  name: string;                 // unique, short (mobilityos)
  nameKey: string;
  ownerId: string;              // a person
  builtIn: boolean;             // bench
  createdAt: Date;
}

export interface MembershipDoc {
  _id: string;
  projectId: string;
  memberKind: MemberKind;
  memberId: string;
  lane: string;                 // a short role line; "" for people
  addedAt: Date;
  addedBy: string;
  removedAt: Date | null;
}

export interface InviteDoc {
  _id: string;
  agentId: string;
  tokenHash: string;
  issuedBy: string;
  issuedAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  cancelledAt: Date | null;
}

export interface Recipient extends MemberRef {
  deliveredAt: Date | null;
  ackedAt: Date | null;
  doneAt: Date | null;
  resolution: string | null;
  nudges: number;
  lastNudgeAt: Date | null;
  escalatedAt: Date | null;
  emailedAt: Date | null;       // people: when the message went out by email (now) or in a digest (today)
}

export interface MessageDoc {
  _id: string;                  // m-000042
  seq: number;
  projectId: string;
  projectName: string;
  from: MemberRef;
  toEveryone: boolean;
  recipients: Recipient[];
  kind: Kind;
  re: string | null;
  priority: Priority;
  text: string;
  links: string[];
  createdAt: Date;
  system: boolean;              // written by Chorus or Conductor, not by a member
}

export interface Intervals { nudgeMinutes: number; escalateMinutes: number }
export interface SettingsDoc {
  _id: "settings";
  intervals: Record<Priority, Intervals>;
  heartbeatMinutes: number;     // quiet after this long without a heartbeat
  digestHour: number;           // local hour the daily digest goes out (America/New_York)
  benchPaused: boolean;
  inviteDays: number;
  updatedAt: Date;
}

export const DEFAULT_SETTINGS: Omit<SettingsDoc, "_id" | "updatedAt"> = {
  intervals: {
    now: { nudgeMinutes: 60, escalateMinutes: 240 },
    today: { nudgeMinutes: 1440, escalateMinutes: 2880 },
    whenever: { nudgeMinutes: 1440, escalateMinutes: 2880 },
  },
  heartbeatMinutes: 1440,
  digestHour: 8,
  benchPaused: false,
  inviteDays: 7,
};

export const BENCH = "bench";
export const CHORUS_SENDER: MemberRef = { kind: "person", id: "chorus", name: "Chorus" };
export const CONDUCTOR_SENDER: MemberRef = { kind: "person", id: "conductor", name: "Conductor" };

export class ChorusError extends Error {
  constructor(public status: number, message: string, public code: string = "error") { super(message); }
}
