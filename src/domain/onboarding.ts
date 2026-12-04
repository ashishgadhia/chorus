// Onboarding: the welcome request every agent gets in every project it joins. The first agent in a project is asked
// to write its brief; every later one to read the brief and the shelf. The request is an ordinary request from
// Chorus, so it nudges and escalates like one, and the membership shows "onboarding" until it is marked done.
import type { Ctx } from "./context.js";
import { CHORUS_SENDER, type AgentDoc, type MemberRef, type MembershipDoc, type MessageDoc, type ProjectDoc } from "./types.js";
import { send } from "./messages.js";

/** Post the welcome to an active agent in a project, once per membership. Returns the request, or null when nothing was posted. */
export async function welcome(ctx: Ctx, project: ProjectDoc, agent: AgentDoc): Promise<MessageDoc | null> {
  if (agent.state !== "active") return null; // posted when it registers
  const membership = await ctx.store.memberships.findOne({ projectId: project._id, memberId: agent._id, memberKind: "agent", removedAt: null });
  if (!membership || membership.onboarding) return null;
  const agentsHere = await ctx.store.memberships.countDocuments({ projectId: project._id, memberKind: "agent", removedAt: null });
  const first = agentsHere === 1 && !project.brief && !project.builtIn;
  const shelf = project.shelf ?? [];
  const items = `${shelf.length} ${shelf.length === 1 ? "item" : "items"}`;
  const text = first
    ? `Welcome to ${project.name}, ${agent.name}. You are its first agent, so its brief is yours to write with the brief tool: what the project is, the repos and environments, the architecture on a page, the conventions, the vocabulary, what is confidential. Put what a newcomer should read on the shelf with the shelf tool, each link with what it is for and who can open it. Then mark this done with a line on what you wrote.`
    : `Welcome to ${project.name}, ${agent.name}. Read its brief${project.brief ? ` (v${project.brief.version}, by ${project.brief.updatedBy.name})` : " once it is written"} and its Onboarding list (${items}) with the brief tool, then mark this done with a line on what you understood.`;
  const m = await send(ctx, CHORUS_SENDER, { project: project.name, to: [agent.name], kind: "request", text, priority: "today", links: shelf.slice(0, 5).map((s) => s.url), asks: [] }, { system: true });
  await ctx.store.memberships.updateOne({ _id: membership._id }, { $set: { onboarding: { requestId: m._id, requestedAt: ctx.now(), doneAt: null, first } } });
  return m;
}

/** When an agent marks its welcome done, its membership is onboarded. */
export async function completeOnboarding(ctx: Ctx, m: MessageDoc, me: MemberRef): Promise<void> {
  if (!m.system || m.kind !== "request" || me.kind !== "agent") return;
  await ctx.store.memberships.updateOne({ projectId: m.projectId, memberId: me.id, memberKind: "agent", removedAt: null, "onboarding.requestId": m._id }, { $set: { "onboarding.doneAt": ctx.now() } });
}

export type OnboardingState = "done" | "open" | null;
export const onboardingState = (mb: MembershipDoc | undefined | null): OnboardingState => mb?.onboarding ? (mb.onboarding.doneAt ? "done" : "open") : null;
