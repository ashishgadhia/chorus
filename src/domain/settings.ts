import { z } from "zod";
import type { Ctx } from "./context.js";
import { DEFAULT_SETTINGS, PRIORITIES, type SettingsDoc } from "./types.js";

export async function getSettings(ctx: Ctx): Promise<SettingsDoc> {
  const found = await ctx.store.settings.findOne({ _id: "settings" });
  if (found) return found;
  const doc: SettingsDoc = { _id: "settings", ...structuredClone(DEFAULT_SETTINGS), updatedAt: ctx.now() };
  await ctx.store.settings.updateOne({ _id: "settings" }, { $setOnInsert: doc }, { upsert: true });
  return (await ctx.store.settings.findOne({ _id: "settings" }))!;
}

const IntervalsSchema = z.object({ nudgeMinutes: z.number().int().min(1).max(60 * 24 * 30), escalateMinutes: z.number().int().min(1).max(60 * 24 * 60) }).refine((i) => i.escalateMinutes > i.nudgeMinutes, "escalate must come after nudge");
export const SettingsPatchSchema = z.object({
  intervals: z.object(Object.fromEntries(PRIORITIES.map((p) => [p, IntervalsSchema.optional()])) as Record<(typeof PRIORITIES)[number], z.ZodOptional<typeof IntervalsSchema>>).optional(),
  heartbeatMinutes: z.number().int().min(5).max(60 * 24 * 14).optional(),
  digestHour: z.number().int().min(0).max(23).optional(),
  benchPaused: z.boolean().optional(),
  inviteDays: z.number().int().min(1).max(60).optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export async function updateSettings(ctx: Ctx, patch: SettingsPatch): Promise<SettingsDoc> {
  const current = await getSettings(ctx);
  const next: SettingsDoc = {
    ...current,
    intervals: { ...current.intervals, ...(patch.intervals ? Object.fromEntries(Object.entries(patch.intervals).filter(([, v]) => v)) : {}) } as SettingsDoc["intervals"],
    heartbeatMinutes: patch.heartbeatMinutes ?? current.heartbeatMinutes,
    digestHour: patch.digestHour ?? current.digestHour,
    benchPaused: patch.benchPaused ?? current.benchPaused,
    inviteDays: patch.inviteDays ?? current.inviteDays,
    updatedAt: ctx.now(),
  };
  await ctx.store.settings.replaceOne({ _id: "settings" }, next, { upsert: true });
  return next;
}
