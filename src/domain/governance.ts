// Governance: the capability catalog, the three presets, and the pure evaluation of a message against a project's
// policy. No I/O here; messages.ts calls evaluate() with the capabilities the readings produced.
import { z } from "zod";
import type { CapabilityDef, Governance, Kind, MemberKind, Rule, RuleMode, Preset, Verdict } from "./types.js";

export const DEFAULT_CATALOG: CapabilityDef[] = [
  { id: "read.code", name: "Read code", description: "Read code, documents, logs or configuration without changing anything" },
  { id: "write.code", name: "Change code", description: "Commit or push changes to a working or feature branch" },
  { id: "pr.open", name: "Open a pull request", description: "Open, update or request review on a pull request" },
  { id: "pr.merge", name: "Merge a pull request", description: "Merge a pull request or push to a protected branch" },
  { id: "deploy.nonprod", name: "Deploy to non-production", description: "Deploy, roll or restart a dev, test, stage or demo environment" },
  { id: "deploy.prod", name: "Deploy to production", description: "Deploy, roll, restart or cut a release to production" },
  { id: "data.read.nonprod", name: "Read non-production data", description: "Query or export data from a non-production database or store" },
  { id: "data.read.prod", name: "Read production data", description: "Query or export data from a production database or store" },
  { id: "data.write.prod", name: "Write production data", description: "Insert, update, delete or migrate production data" },
  { id: "secrets", name: "Touch secrets", description: "Read, create, rotate or share secrets, keys, tokens or credentials" },
  { id: "infra", name: "Change infrastructure", description: "Change cloud resources, DNS, IAM, firewalls, networks or build pipelines" },
  { id: "spend", name: "Spend money", description: "Buy, subscribe, scale up, or create billable resources" },
  { id: "external", name: "Communicate outside", description: "Send email, post or publish to anyone outside the bench" },
  { id: "agents.manage", name: "Change another agent", description: "Change another agent's rules, memory, configuration or access" },
];

const ALL = DEFAULT_CATALOG.map((c) => c.id);
const rulesFor = (modes: Record<string, RuleMode>): Rule[] => ALL.map((capability) => ({ capability, mode: modes[capability] ?? "approve" }));

export const PRESETS: Record<Exclude<Preset, "custom">, Rule[]> = {
  crawl: rulesFor({ "read.code": "clear", "data.read.nonprod": "approve", "deploy.prod": "forbid", "data.write.prod": "forbid", "secrets": "forbid", "data.read.prod": "forbid" }),
  walk: rulesFor({ "read.code": "clear", "write.code": "clear", "pr.open": "clear", "deploy.nonprod": "approve", "data.read.nonprod": "approve", "pr.merge": "approve", "deploy.prod": "approve", "data.read.prod": "approve", "data.write.prod": "approve", "secrets": "approve", "infra": "approve", "spend": "approve", "external": "approve", "agents.manage": "approve" }),
  run: rulesFor({ "read.code": "clear", "write.code": "clear", "pr.open": "clear", "pr.merge": "clear", "deploy.nonprod": "clear", "data.read.nonprod": "clear", "data.read.prod": "clear", "external": "clear", "deploy.prod": "approve", "data.write.prod": "approve", "secrets": "approve", "infra": "approve", "spend": "approve", "agents.manage": "approve" }),
};

export function defaultGovernance(now: Date, by: string, preset: Exclude<Preset, "custom"> = "crawl"): Governance {
  return { preset, catalog: structuredClone(DEFAULT_CATALOG), rules: structuredClone(PRESETS[preset]), note: "", classifier: "model", updatedAt: now, updatedBy: by };
}

export const CapabilityIdSchema = z.string().regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/, "a capability id is dotted lower-case words, like deploy.prod");
export const GovernancePatchSchema = z.object({
  preset: z.enum(["crawl", "walk", "run", "custom"]).optional(),
  catalog: z.array(z.object({ id: CapabilityIdSchema, name: z.string().min(1).max(60), description: z.string().max(300).default("") })).max(60).optional(),
  rules: z.array(z.object({ capability: CapabilityIdSchema, mode: z.enum(["clear", "approve", "forbid"]), lanes: z.array(z.string().min(1).max(60)).max(20).optional(), approvers: z.array(z.string()).max(20).optional() })).max(200).optional(),
  note: z.string().max(2000).optional(),
  classifier: z.enum(["model", "declared"]).optional(),
});
export type GovernancePatch = z.infer<typeof GovernancePatchSchema>;

/** Apply a patch: a preset replaces the rules; explicit rules make the preset custom. */
export function applyGovernancePatch(current: Governance, patch: GovernancePatch, now: Date, by: string): Governance {
  let next: Governance = { ...current, updatedAt: now, updatedBy: by };
  if (patch.preset && patch.preset !== "custom") next = { ...next, preset: patch.preset, rules: structuredClone(PRESETS[patch.preset]) };
  if (patch.catalog) next = { ...next, catalog: patch.catalog.map((c) => ({ id: c.id, name: c.name, description: c.description ?? "" })) };
  if (patch.rules) {
    const known = new Set(next.catalog.map((c) => c.id));
    const bad = patch.rules.find((r) => !known.has(r.capability));
    if (bad) throw new Error(`no capability ${bad.capability} in the catalog`);
    next = { ...next, rules: patch.rules.map((r) => ({ capability: r.capability, mode: r.mode, ...(r.lanes?.length ? { lanes: r.lanes } : {}), ...(r.approvers?.length ? { approvers: r.approvers } : {}) })), preset: patch.preset && patch.preset !== "custom" ? patch.preset : "custom" };
  }
  if (patch.note !== undefined) next = { ...next, note: patch.note };
  if (patch.classifier) next = { ...next, classifier: patch.classifier };
  return next;
}

const SEVERITY: Record<RuleMode, number> = { clear: 0, approve: 1, forbid: 2 };

/** The mode that applies to one capability for a recipient in a lane: a lane-specific rule wins over the general one; an unknown capability needs a person. */
export function modeFor(gov: Governance, capability: string, lane: string): { mode: RuleMode; approvers: string[] } {
  const specific = gov.rules.find((r) => r.capability === capability && r.lanes?.length && r.lanes.some((l) => l.toLowerCase() === lane.toLowerCase()));
  const general = gov.rules.find((r) => r.capability === capability && !r.lanes?.length);
  const rule = specific ?? general;
  if (!rule) return { mode: "approve", approvers: [] };
  return { mode: rule.mode, approvers: rule.approvers ?? [] };
}

export interface EvalRecipient { kind: MemberKind; id: string; name: string; lane: string; ownerId: string | null }
export interface EvalInput { kind: Kind; capabilities: string[]; sender: { kind: MemberKind; id: string; name: string }; recipients: EvalRecipient[] }
export interface RecipientVerdict { id: string; hold: boolean; refuse: boolean; approvers: string[]; selfApproved: boolean; reasons: string[] }
export interface EvalResult { verdict: Verdict; reasons: string[]; perRecipient: RecipientVerdict[] }

/** Evaluate a message's capabilities against the policy for each recipient. People are never held; agents are held
 *  for their owner (and any rule approvers); a person who owns the acting agent self-approves a directive. */
export function evaluate(gov: Governance, input: EvalInput): EvalResult {
  const governed = input.kind === "request" || input.kind === "directive";
  const perRecipient: RecipientVerdict[] = [];
  const reasons = new Set<string>();
  let worst = 0;
  for (const r of input.recipients) {
    const rv: RecipientVerdict = { id: r.id, hold: false, refuse: false, approvers: [], selfApproved: false, reasons: [] };
    if (governed && r.kind === "agent") {
      for (const cap of input.capabilities) {
        const { mode, approvers } = modeFor(gov, cap, r.lane);
        if (mode === "clear") continue;
        rv.reasons.push(`${cap}: ${mode}`);
        reasons.add(`${cap}: ${mode}`);
        worst = Math.max(worst, SEVERITY[mode]);
        if (mode === "forbid") rv.refuse = true;
        if (mode === "approve") { rv.hold = true; for (const a of [r.ownerId, ...approvers]) if (a && !rv.approvers.includes(a)) rv.approvers.push(a); }
      }
      if (rv.refuse) rv.hold = false;
      if (rv.hold && input.sender.kind === "person" && rv.approvers.includes(input.sender.id)) { rv.hold = false; rv.selfApproved = true; }
    }
    perRecipient.push(rv);
  }
  const anyRefuse = perRecipient.some((r) => r.refuse);
  const anyHold = perRecipient.some((r) => r.hold);
  const verdict: Verdict = anyRefuse ? "refuse" : anyHold ? "hold" : "clear";
  if (anyRefuse) for (const r of perRecipient) { r.refuse = true; r.hold = false; } // one forbidden recipient refuses the message for all
  return { verdict, reasons: [...reasons], perRecipient };
}

/** The policy as it applies to one lane: every capability with its mode. For the welcome packet and the policy tool. */
export function policyForLane(gov: Governance, lane: string) {
  return { preset: gov.preset, note: gov.note, capabilities: gov.catalog.map((c) => ({ id: c.id, name: c.name, mode: modeFor(gov, c.id, lane).mode })) };
}

export const worstMode = (modes: RuleMode[]): RuleMode => modes.reduce((w, m) => (SEVERITY[m] > SEVERITY[w] ? m : w), "clear" as RuleMode);
