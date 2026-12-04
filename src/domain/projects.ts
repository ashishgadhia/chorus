import { z } from "zod";
// Projects and membership: who hears what, and the policy that governs what the bus will carry for each project.
// Only the creator creates projects, adds or removes members, and changes a policy.
import type { Ctx } from "./context.js";
import { newId, nameKey } from "./context.js";
import { BENCH, CHORUS_SENDER, ChorusError, type Governance, type MemberKind, type MemberRef, type ProjectDoc, type Brief, type ShelfItem } from "./types.js";
import { systemNotice } from "./messages.js";
import { findSecretShape } from "./secrets-screen.js";
import { welcome, onboardingState } from "./onboarding.js";
import { randomBytes } from "node:crypto";
import { defaultGovernance, applyGovernancePatch, type GovernancePatch } from "./governance.js";

const PROJECT_NAME = /^[a-z][a-z0-9-]{1,39}$/;

export async function projectByName(ctx: Ctx, name: string): Promise<ProjectDoc | null> {
  return ctx.store.projects.findOne({ nameKey: nameKey(name) });
}

/** A project's policy; a project created before governance existed reads as crawl until its policy is set. */
export function governanceOf(p: ProjectDoc): Governance {
  return p.governance ?? defaultGovernance(p.createdAt, "chorus");
}

export async function laneOf(ctx: Ctx, projectId: string, who: MemberRef): Promise<string> {
  const m = await ctx.store.memberships.findOne({ projectId, memberId: who.id, memberKind: who.kind, removedAt: null });
  return m?.lane ?? "";
}

export async function createProject(ctx: Ctx, by: MemberRef, input: { name: string; ownerEmail: string; builtIn?: boolean }): Promise<ProjectDoc> {
  const name = input.name.trim().toLowerCase();
  if (!PROJECT_NAME.test(name)) throw new ChorusError(400, "a project name is 2 to 40 characters: lower-case letters, digits and hyphens, starting with a letter", "bad_name");
  if (await projectByName(ctx, name)) throw new ChorusError(409, `a project named ${name} exists`, "duplicate");
  const owner = await ctx.store.people.findOne({ email: input.ownerEmail.toLowerCase() });
  if (!owner) throw new ChorusError(404, `no person with email ${input.ownerEmail}`, "no_person");
  const now = ctx.now();
  const doc: ProjectDoc = { _id: newId("pr"), name, nameKey: name, ownerId: owner._id, builtIn: !!input.builtIn, governance: defaultGovernance(now, by.id), createdAt: now };
  await ctx.store.projects.insertOne(doc);
  await addMember(ctx, by, doc, { kind: "person", id: owner._id, name: owner.name }, "");
  if (!doc.builtIn) await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `Project ${name} was created by ${by.name}; its owner is ${owner.name}; its policy starts at crawl.`);
  return doc;
}

/** Change a project's policy. A preset replaces the rules; explicit rules make it custom. Every change is a notice. */
export async function updateGovernance(ctx: Ctx, by: MemberRef, project: ProjectDoc, patch: GovernancePatch): Promise<Governance> {
  let next: Governance;
  try { next = applyGovernancePatch(governanceOf(project), patch, ctx.now(), by.id); } catch (e) { throw new ChorusError(400, (e as Error).message, "bad_policy"); }
  await ctx.store.projects.updateOne({ _id: project._id }, { $set: { governance: next } });
  const what = [patch.preset ? `preset ${patch.preset}` : null, patch.rules ? "rules" : null, patch.catalog ? "catalog" : null, patch.note !== undefined ? "classifier note" : null, patch.classifier ? `classifier ${patch.classifier}` : null].filter(Boolean).join(", ");
  await systemNotice(ctx, CHORUS_SENDER, project.name, ["Everyone"], `${by.name} changed ${project.name}'s policy: ${what || "no change"}. It now reads ${next.preset}.`, { priority: "today" });
  return next;
}

/** Turn a project off or on. Off: no new messages, Conductor skips it, the dashboard hides it by default. History stays. */
export async function setProjectEnabled(ctx: Ctx, by: MemberRef, project: ProjectDoc, enabled: boolean): Promise<ProjectDoc> {
  if (project.builtIn) throw new ChorusError(400, "bench stays on", "bench_state");
  if (enabled === !project.disabled) return project;
  await ctx.store.projects.updateOne({ _id: project._id }, { $set: { disabled: !enabled, disabledAt: enabled ? null : ctx.now(), disabledBy: enabled ? null : by.id } });
  await systemNotice(ctx, CHORUS_SENDER, BENCH, ["Everyone"], `${project.name} was ${enabled ? "enabled" : "disabled"} by ${by.name}.${enabled ? " Messages flow again." : " It takes no new messages until it is enabled again."}`, { priority: "today" });
  return (await ctx.store.projects.findOne({ _id: project._id }))!;
}

/** The ids of projects that are on; Conductor and the inbox read only these. */
export async function enabledProjectIds(ctx: Ctx): Promise<string[]> {
  return (await ctx.store.projects.find({ disabled: { $ne: true } }).project<{ _id: string }>({ _id: 1 }).toArray()).map((p) => p._id);
}

export async function activeMembers(ctx: Ctx, projectId: string): Promise<MemberRef[]> {
  const ms = await ctx.store.memberships.find({ projectId, removedAt: null }).toArray();
  const agents = await ctx.store.agents.find({ _id: { $in: ms.filter((m) => m.memberKind === "agent").map((m) => m.memberId) } }).toArray();
  const people = await ctx.store.people.find({ _id: { $in: ms.filter((m) => m.memberKind === "person").map((m) => m.memberId) } }).toArray();
  return [
    ...agents.map((a): MemberRef => ({ kind: "agent", id: a._id, name: a.name })),
    ...people.map((p): MemberRef => ({ kind: "person", id: p._id, name: p.name })),
  ];
}

export async function isMember(ctx: Ctx, projectId: string, who: MemberRef): Promise<boolean> {
  if (who.id === CHORUS_SENDER.id || who.id === "conductor") return true;
  return !!(await ctx.store.memberships.findOne({ projectId, memberId: who.id, memberKind: who.kind, removedAt: null }));
}

export async function projectsOf(ctx: Ctx, who: MemberRef): Promise<ProjectDoc[]> {
  const ms = await ctx.store.memberships.find({ memberId: who.id, memberKind: who.kind, removedAt: null }).toArray();
  return ctx.store.projects.find({ _id: { $in: ms.map((m) => m.projectId) } }).sort({ builtIn: -1, name: 1 }).toArray();
}

export async function addMember(ctx: Ctx, by: MemberRef, project: ProjectDoc, member: MemberRef, lane: string): Promise<void> {
  const existing = await ctx.store.memberships.findOne({ projectId: project._id, memberId: member.id, removedAt: null });
  if (existing) {
    if (existing.lane !== lane) await ctx.store.memberships.updateOne({ _id: existing._id }, { $set: { lane } });
    return;
  }
  await ctx.store.memberships.insertOne({ _id: newId("mb"), projectId: project._id, memberKind: member.kind, memberId: member.id, lane, addedAt: ctx.now(), addedBy: by.id, removedAt: null });
  if (!project.builtIn && member.kind === "agent") await systemNotice(ctx, CHORUS_SENDER, project.name, ["Everyone"], `${member.name} joined ${project.name}${lane ? ` as ${lane}` : ""} (added by ${by.name}).`);
  if (member.kind === "agent") { const agent = await ctx.store.agents.findOne({ _id: member.id }); if (agent) await welcome(ctx, project, agent); } // an active agent is welcomed now; an invited one when it registers
}

/** Remove a member. Open items addressed to it in this project return to open and the project owner is told what came loose. */
export async function removeMember(ctx: Ctx, by: MemberRef, project: ProjectDoc, member: MemberRef): Promise<{ reopened: string[] }> {
  if (project.builtIn) throw new ChorusError(400, "everyone stays in bench", "bench_membership");
  if (member.kind === "person" && member.id === project.ownerId) throw new ChorusError(400, "the project owner stays a member; change the owner first", "owner_membership");
  const r = await ctx.store.memberships.updateOne({ projectId: project._id, memberId: member.id, memberKind: member.kind, removedAt: null }, { $set: { removedAt: ctx.now() } });
  if (!r.matchedCount) throw new ChorusError(404, `${member.name} is not a member of ${project.name}`, "not_a_member");
  const reopened = await releaseOpenItems(ctx, member, project._id);
  const owner = await ctx.store.people.findOne({ _id: project.ownerId });
  const text = `${member.name} was removed from ${project.name} by ${by.name}.` + (reopened.length ? ` Open items that returned to open: ${reopened.join(", ")}.` : " Nothing was open.");
  if (owner) await systemNotice(ctx, CHORUS_SENDER, project.name, [owner.name], text, { priority: reopened.length ? "today" : "whenever" });
  return { reopened };
}

/** Pull a member's recipient entries out of every open item (one project, or all when projectId is null). Returns the ids. */
export async function releaseOpenItems(ctx: Ctx, member: MemberRef, projectId: string | null): Promise<string[]> {
  const filter: Record<string, unknown> = { recipients: { $elemMatch: { id: member.id, kind: member.kind, doneAt: null } }, kind: { $in: ["directive", "request", "question"] } };
  if (projectId) filter.projectId = projectId;
  const open = await ctx.store.messages.find(filter).project<{ _id: string }>({ _id: 1 }).toArray();
  if (!open.length) return [];
  await ctx.store.messages.updateMany({ _id: { $in: open.map((m) => m._id) } }, { $pull: { recipients: { id: member.id, kind: member.kind } } } as never);
  return open.map((m) => m._id);
}

export async function listProjects(ctx: Ctx) {
  const projects = await ctx.store.projects.find({}).sort({ builtIn: -1, name: 1 }).toArray();
  const out = [];
  for (const p of projects) {
    const ms = await ctx.store.memberships.find({ projectId: p._id, removedAt: null }).toArray();
    const agents = await ctx.store.agents.find({ _id: { $in: ms.filter((m) => m.memberKind === "agent").map((m) => m.memberId) } }).toArray();
    const people = await ctx.store.people.find({ _id: { $in: ms.filter((m) => m.memberKind === "person").map((m) => m.memberId) } }).toArray();
    const owner = await ctx.store.people.findOne({ _id: p.ownerId });
    const open = await ctx.store.messages.countDocuments({ projectId: p._id, kind: { $in: ["directive", "request", "question"] }, recipients: { $elemMatch: { doneAt: null, held: { $ne: true } } } });
    const held = await ctx.store.messages.countDocuments({ projectId: p._id, recipients: { $elemMatch: { held: true } } });
    const messages = await ctx.store.messages.countDocuments({ projectId: p._id });
    const disabledBy = p.disabledBy ? (await ctx.store.people.findOne({ _id: p.disabledBy }))?.name ?? null : null;
    const g = governanceOf(p);
    out.push({ id: p._id, name: p.name, owner: owner ? { id: owner._id, name: owner.name, email: owner.email } : null, builtIn: p.builtIn, disabled: !!p.disabled, disabledAt: p.disabledAt ?? null, disabledBy, createdAt: p.createdAt, open, held, messages, brief: briefView(p), shelf: shelfView(p),
      governance: { preset: g.preset, catalog: g.catalog, rules: g.rules, note: g.note, classifier: g.classifier, updatedAt: g.updatedAt, updatedBy: g.updatedBy },
      agents: agents.map((a) => ({ id: a._id, name: a.name, state: a.state, lane: ms.find((m) => m.memberId === a._id)?.lane ?? "", onboarding: onboardingState(ms.find((m) => m.memberId === a._id)) })),
      people: people.map((h) => ({ id: h._id, name: h.name, email: h.email, admin: h.admin })) });
  }
  return out;
}

export const memberKinds: MemberKind[] = ["agent", "person"];

// --- the brief and the shelf, together Onboarding: what a newcomer reads first, and the project's reading list. What an
// agent makes for people is not here: it is on the Artifacts ledger (artifacts.ts), and reaches Onboarding only by promotion.

const BRIEF_MAX = 32000, SHELF_MAX = 50;
export const ShelfItemSchema = z.object({
  title: z.string().trim().min(1).max(120),
  url: z.string().trim().url().max(2000).refine((u) => /^https?:\/\//i.test(u), "http or https"),
  purpose: z.string().trim().max(300).optional(),
  access: z.string().trim().max(120).optional(),
});
type MemberBy = { kind: MemberRef["kind"]; id: string; name: string };
const who = (by: MemberRef): MemberRef => ({ kind: by.kind, id: by.id, name: by.name });
function screened(label: string, s: string | undefined) { if (!s) return; const shape = findSecretShape(s); if (shape) throw new ChorusError(400, `${label} looks like it carries a ${shape}; name the thing, never the value`, "secret_shape"); }

/** Write the brief: a new version, the previous one kept, a notice to the project. */
export async function setBrief(ctx: Ctx, by: MemberBy, project: ProjectDoc, text: string): Promise<Brief> {
  const t = text.trim();
  if (!t) throw new ChorusError(400, "a brief needs words", "empty_brief");
  if (t.length > BRIEF_MAX) throw new ChorusError(400, `a brief is at most ${BRIEF_MAX} characters`, "brief_too_long");
  screened("the brief", t);
  const prev = project.brief ?? null;
  const brief: Brief = { text: t, version: (prev?.version ?? 0) + 1, updatedAt: ctx.now(), updatedBy: who(by) };
  await ctx.store.projects.updateOne({ _id: project._id }, { $set: { brief }, ...(prev ? { $push: { briefHistory: prev } } : {}) });
  await systemNotice(ctx, CHORUS_SENDER, project.name, ["Everyone"], `${by.name} ${prev ? "updated" : "wrote"} the brief of ${project.name} (v${brief.version}). Read it before you act here.`, { priority: "whenever" });
  return brief;
}

/** Put a link on the shelf: one per url, a notice with the link. */
export async function addShelfItem(ctx: Ctx, by: MemberBy, project: ProjectDoc, input: unknown): Promise<ShelfItem> {
  const item = ShelfItemSchema.parse(input);
  screened("the title", item.title); screened("the purpose", item.purpose); screened("the access note", item.access); screened("the link", item.url);
  const shelf = project.shelf ?? [];
  if (shelf.length >= SHELF_MAX) throw new ChorusError(400, `Onboarding holds at most ${SHELF_MAX} links: it is the newcomer's reading list, not the ledger`, "shelf_full");
  if (shelf.some((s) => s.url === item.url)) throw new ChorusError(409, `that link is already on Onboarding of ${project.name}`, "shelf_duplicate");
  const doc: ShelfItem = { id: `sh_${randomBytes(5).toString("hex")}`, title: item.title, url: item.url, purpose: item.purpose ?? "", access: item.access ?? "", addedAt: ctx.now(), addedBy: who(by) };
  await ctx.store.projects.updateOne({ _id: project._id }, { $push: { shelf: doc } });
  await systemNotice(ctx, CHORUS_SENDER, project.name, ["Everyone"], `${by.name} put "${doc.title}" on Onboarding of ${project.name}.${doc.purpose ? ` ${doc.purpose}` : ""}${doc.access ? ` (${doc.access})` : ""}`, { priority: "whenever", links: [doc.url] });
  return doc;
}

/** Take a link off the shelf. An agent may take off only what it put on; a person any. */
export async function removeShelfItem(ctx: Ctx, by: MemberBy, project: ProjectDoc, id: string): Promise<void> {
  const item = (project.shelf ?? []).find((s) => s.id === id);
  if (!item) throw new ChorusError(404, "nothing on Onboarding with that id", "no_shelf_item");
  if (by.kind === "agent" && item.addedBy.id !== by.id) throw new ChorusError(403, `${item.title} was put there by ${item.addedBy.name}; an agent takes off only its own`, "not_yours");
  await ctx.store.projects.updateOne({ _id: project._id }, { $pull: { shelf: { id } } });
  await systemNotice(ctx, CHORUS_SENDER, project.name, ["Everyone"], `${by.name} took "${item.title}" off Onboarding of ${project.name}.`, { priority: "whenever" });
}

export function briefView(p: ProjectDoc) { return p.brief ? { text: p.brief.text, version: p.brief.version, updatedAt: p.brief.updatedAt, updatedBy: p.brief.updatedBy.name, versionsKept: (p.briefHistory ?? []).length } : null; }
export function shelfView(p: ProjectDoc) { return (p.shelf ?? []).map((s) => ({ id: s.id, title: s.title, url: s.url, purpose: s.purpose, access: s.access, addedAt: s.addedAt, addedBy: s.addedBy.name })); }
