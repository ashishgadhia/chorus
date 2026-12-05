// The record shapes Chorus stores. One database, seven collections (docs/specs/chorus.md §11).
import { z } from "zod";
import type { Binary } from "mongodb";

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
  client?: ClientInfo | null;     // the connector version the agent declared, and how
  note?: { text: string; at: Date } | null;   // the connector's last word on its own state, from a heartbeat: waiting for sign-in, signed in until, …
  auth?: AuthInfo | null;         // the sign-in its runs draw on, as the connector last reported it or as the console set it
  connectorNoticedDay?: string | null;
  usageNudgedDay?: string | null;
  stateHistory: Array<{ state: AgentState; at: Date; by: string; note?: string }>;
  run?: RunSettings | null;       // how its runs are to go, set on the console by its owner; the connector reads it in every heartbeat
  ran?: RanInfo | null;           // the model its last run used, as the connector reported it from the run itself
  limits?: LimitsInfo | null;     // the sign-in's usage limits, as the connector last reported them in a heartbeat
}

/** How an agent's runs go, set by its owner on the console: the model, the effort and the turn limit. A null field falls
 *  back to the connector's own flag, then to Claude Code's default for the sign-in. */
export interface RunSettings { model: string | null; effort: RunEffort | null; maxTurns: number | null; permissionMode: PermissionMode | null; at: Date; by: string }
export type RunEffort = (typeof RUN_EFFORTS)[number];
export const RUN_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** Claude Code's permission modes, as its --permission-mode takes them. manual asks (a hold through Chorus) for anything
 *  outside the allowance; acceptEdits lets file edits through; auto lets Claude Code's classifier judge each action;
 *  plan is read-only; dontAsk denies whatever would need a word; bypassPermissions asks nothing (the creator only). */
export const PERMISSION_MODES = ["manual", "acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
export const RunPatchSchema = z.object({
  model: z.string().regex(/^[a-z0-9][a-z0-9.\-]{2,79}$/, "a model id, like claude-fable-5-1").nullable().optional(),
  effort: z.enum(RUN_EFFORTS).nullable().optional(),
  maxTurns: z.number().int().min(1).max(400).nullable().optional(),
  permissionMode: z.enum(PERMISSION_MODES).nullable().optional(),
});
/** The sign-in's usage limits, as the connector last saw them: the windows (5-hour, weekly, per model) with their
 *  utilization in percent and reset time, and the usage credits when the plan has them. From the claude.ai usage
 *  endpoint (source endpoint, the full picture) or from the rate-limit lines of a run (source run, the window the API
 *  spoke of). */
export interface LimitWindow { key: string; label: string; utilization: number; resetsAt: Date | null; status: string | null }
export interface LimitsInfo { source: "endpoint" | "run"; plan: string | null; windows: LimitWindow[]; credits: { used: number; limit: number | null; currency: string; enabled: boolean } | null; at: Date }
const IsoOrNull = z.string().max(40).nullable().optional();
export const LimitsReportSchema = z.object({
  source: z.enum(["endpoint", "run"]),
  plan: z.string().max(40).nullable().optional(),
  windows: z.array(z.object({ key: z.string().max(60), label: z.string().max(60), utilization: z.number().min(0).max(10000), resetsAt: IsoOrNull, status: z.string().max(30).nullable().optional() })).max(16),
  credits: z.object({ used: z.number().min(0), limit: z.number().min(0).nullable(), currency: z.string().max(8), enabled: z.boolean() }).nullable().optional(),
});
export type LimitsReport = z.infer<typeof LimitsReportSchema>;
export type RunPatch = z.infer<typeof RunPatchSchema>;
/** The model an agent's last run used, from the run's own stream, and when. */
export interface RanInfo { model: string; at: Date }

export interface ClientInfo { version: number; runtime?: string; via: "heartbeat" | "introduce" | "header"; seenAt: Date; host?: HostInfo | null }
/** The sign-in an agent's runs draw on: ok or waiting, how (claude.ai, a claude.ai token, an api key, none), its end date if it has one, and when this was last said. */
export interface AuthInfo { ok: boolean; method: string; expiresAt: Date | null; at: Date; plan?: string | null }
/** What a connector says about its sign-in in a heartbeat, and what the console's sign-in learns from Claude Code. plan is the
 *  claude.ai subscription the sign-in is on (enterprise, team, max, pro), when Claude Code says. */
export interface AuthReport { ok: boolean; method: string; expiresAt?: string | null; plan?: string | null }
/** Where an agent runs, declared by its connector: a laptop or a container, on which machine or box. */
export interface HostInfo { kind: "laptop" | "container" | "vm" | "managed"; name: string; provider?: string; zone?: string; box?: string; container?: string; image?: string; inferred?: boolean }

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
/** The Artifacts ledger: one record per thing an agent made for people. Publishing is silent; promotion to Onboarding (the
 *  shelf) is explicit and a notice. A page lives in the agent's out tray (path); everything else has an address (url). */
export type ArtifactKind = "doc" | "page" | "file" | "commit" | "link";
export const ARTIFACT_KINDS: ArtifactKind[] = ["doc", "page", "file", "commit", "link"];
export interface ArtifactDoc { _id: string; projectId: string; projectName: string; by: MemberRef; title: string; kind: ArtifactKind; url: string | null; path: string | null; purpose: string; access: string; re: string | null; version: number; supersedes: string | null; supersededBy: string | null; onboardingId: string | null; createdAt: Date }

export interface MembershipDoc {
  _id: string;
  projectId: string;
  memberKind: MemberKind;
  memberId: string;
  lane: string;                 // a short role line; "" for people
  addedAt: Date;
  addedBy: string;
  removedAt: Date | null;
  onboarding?: { requestId: string; requestedAt: Date; doneAt: Date | null; first: boolean } | null; // the welcome request and whether it was marked done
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
  progress?: Progress | null;   // a recipient's work in flight: the answer as it grows and the step it is on; cleared when the item is done
  attachments?: AttachmentRef[]; // files the sender uploaded and named on this message; the bytes are in the files collection
  permission?: Permission | null; // a request that holds a permission a run asked for, and the word on it
}
/** A permission a run asked for, on the request that holds it: the tool and its input, and the word on it. */
export interface Permission { toolName: string; input: unknown; toolUseId: string | null; decision: "allow" | "deny" | null; decidedBy: string | null; decidedByName: string | null; decidedAt: Date | null; reason: string | null }
/** A file on a message: what the record carries; the bytes live in the files collection. */
export interface AttachmentRef { id: string; name: string; type: string; size: number }
/** A file a member uploaded into a project: bound to the message that names it, dropped by the sweep if none does within a day. */
export interface FileDoc { _id: string; projectId: string; name: string; type: string; size: number; sha256: string; data: Binary; by: MemberRef; messageId: string | null; createdAt: Date }
/** What an agent says while it works on an item: the text so far and the tool it reaches for. Not part of the record; the answer is. */
export interface Progress { by: string; byId: string; text: string; step: string | null; at: Date }

export interface Intervals { nudgeMinutes: number; escalateMinutes: number }
/** USD per million tokens. List prices from Anthropic's model documentation at the time of the build; editable on Settings. */
export interface Price { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }
export const DEFAULT_PRICING: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, cacheWrite1h: 16 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 },
  "claude-mythos-5-1": { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, cacheWrite1h: 20 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, cacheWrite1h: 20 },
  "claude-mythos-5": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, cacheWrite1h: 20 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
  "claude-sonnet-4-6": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 },
};

export interface UsageModel { model: string; input: number; output: number; cacheWrite: number; cacheWrite1h: number; cacheRead: number; requests: number }
export interface UsageTotals { input: number; output: number; cacheWrite: number; cacheRead: number; tokens: number }
export interface UsageDoc {
  _id: string;                  // u_<hex>
  agentId: string; agentName: string; ownerId: string;
  day: string;                  // YYYY-MM-DD, America/New_York; complete days only
  models: UsageModel[];
  projects: Array<{ project: string; input: number; output: number; cacheWrite: number; cacheRead: number }>;
  sessions: number;
  totals: UsageTotals;
  estimatedCost: { usd: number; unpriced: string[] };
  source: "self" | "admin";
  note: string | null;
  reportedAt: Date;
  version: number;              // a repeat replaces the row and keeps the earlier one below
  previous: Array<{ reportedAt: Date; totals: UsageTotals; estimatedCost: { usd: number; unpriced: string[] }; version: number }>;
}

export interface SettingsDoc {
  _id: "settings";
  intervals: Record<Priority, Intervals>;
  heartbeatMinutes: number;     // quiet after this long without a heartbeat
  digestHour: number;           // local hour the daily digest goes out (America/New_York)
  benchPaused: boolean;
  inviteDays: number;
  connectorFloor: number;       // below it an agent can read but not write until it installs the current connector
  pricing: Record<string, Price>;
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
  connectorFloor: 0,
  pricing: DEFAULT_PRICING,
  inviteDays: 7,
};

export const BENCH = "bench";
export const CHORUS_SENDER: MemberRef = { kind: "person", id: "chorus", name: "Chorus" };
export const CONDUCTOR_SENDER: MemberRef = { kind: "person", id: "conductor", name: "Conductor" };

export class ChorusError extends Error {
  constructor(public status: number, message: string, public code: string = "error") { super(message); }
}
