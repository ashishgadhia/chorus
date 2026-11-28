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
  nameSet?: boolean;            // the name was set on the console; sign-in no longer overwrites it
  createdAt: Date;
}

/** Governance: what the bus will carry for a project. The policy supersedes any agent; an agent can only be narrower. */
export type RuleMode = "clear" | "approve" | "forbid";
export interface CapabilityDef { id: string; name: string; description: string }
export interface Rule { capability: string; mode: RuleMode; lanes?: string[]; approvers?: string[] }
export type Preset = "crawl" | "walk" | "run" | "custom";
export interface Governance {
  preset: Preset;
  catalog: CapabilityDef[];
  rules: Rule[];
  note: string;                 // plain words for the classifier ("cutting an RC here means a production deploy")
  classifier: "model" | "declared";
  updatedAt: Date;
  updatedBy: string;
}
export type Verdict = "clear" | "hold" | "refuse";
export interface GovernanceRecord {
  capabilities: string[];       // the union the verdict was computed on
  declared: string[];           // what the sender said it asks for
  classified: string[];         // what the classifier read
  confidence: number | null;
  rationale: string | null;
  classifier: "model" | "declared" | "none" | "unavailable";
  verdict: Verdict;
  reasons: string[];            // "deploy.prod: approve (Trace's owner)"
  review: boolean;              // the two readings disagreed, or the classifier was unsure or unavailable
}

export interface ProjectDoc {
  _id: string;                  // pr_<hex>
  name: string;                 // unique, short (mobilityos)
  nameKey: string;
  ownerId: string;              // a person
  builtIn: boolean;             // bench
  governance: Governance;
  disabled?: boolean;           // off: no new messages, Conductor leaves it alone, hidden from the dashboard by default
  disabledAt?: Date | null;
  disabledBy?: string | null;
  brief?: Brief | null;         // what a newcomer reads first; every version kept
  briefHistory?: Brief[];
  shelf?: ShelfItem[];          // the project's reading list: links to its artifacts
  createdAt: Date;
}

export interface Brief { text: string; version: number; updatedAt: Date; updatedBy: MemberRef }
export interface ShelfItem { id: string; title: string; url: string; purpose: string; access: string; addedAt: Date; addedBy: MemberRef }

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
  held: boolean;                // waiting for an approver; never delivered while true
  approvers: string[];          // person ids who may approve this recipient's hold
  approvedBy: string | null;
  approvedAt: Date | null;
  deniedBy: string | null;
  deniedAt: Date | null;
  denyReason: string | null;
  refused: boolean;             // the policy forbids it; never delivered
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
  asks: string[];               // capabilities the sender declared
  governance: GovernanceRecord | null;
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
