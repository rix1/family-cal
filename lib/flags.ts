/**
 * Features that are launched in steps. Each has a stage, stored in KV and
 * switched at /admin/features/ without a deploy:
 *
 *   off       nobody has it, admins included
 *   admins    admins have it; everyone else sees no trace of it
 *   everyone  every member has it
 *
 * "No trace" covers copy, links, pages, APIs and mail. Anything that mentions
 * a flagged feature asks `featureEnabled` first, and anything that sends mail
 * asks again right before each mail goes out.
 */

import type { Viewer } from "./model.ts";
import type { Store } from "./store.ts";

export const FLAGS = ["newsletter", "reminders"] as const;
export type Flag = typeof FLAGS[number];

export const STAGES = ["off", "admins", "everyone"] as const;
export type Stage = typeof STAGES[number];

/** What is in KV: only the flags somebody has switched. */
export type StoredStages = Partial<Record<Flag, Stage>>;

const INITIAL: Record<Flag, Stage> = { newsletter: "admins", reminders: "admins" };

export function isFlag(value: unknown): value is Flag {
  return FLAGS.includes(value as Flag);
}

export function isStage(value: unknown): value is Stage {
  return STAGES.includes(value as Stage);
}

/** Whether `stage` covers `viewer`. Null is a signed-out visitor, covered only by "everyone". */
export function stageCovers(stage: Stage, viewer: Pick<Viewer, "isAdmin"> | null): boolean {
  if (stage === "everyone") return true;
  return stage === "admins" && viewer !== null && viewer.isAdmin;
}

export async function flagStage(store: Store, flag: Flag): Promise<Stage> {
  const stage = (await store.getStages())[flag] ?? INITIAL[flag];
  // A stage this version does not know must not show a feature to anyone.
  return isStage(stage) ? stage : "off";
}

export async function featureEnabled(
  store: Store,
  flag: Flag,
  viewer: Pick<Viewer, "isAdmin"> | null,
): Promise<boolean> {
  return stageCovers(await flagStage(store, flag), viewer);
}

/** Switches a flag and records who did it. Does nothing when it is already at `stage`. */
export async function setFlagStage(
  store: Store,
  flag: Flag,
  stage: Stage,
  actor: string,
): Promise<void> {
  let before: Stage = INITIAL[flag];
  const changed = await store.updateStages((current) => {
    before = current[flag] ?? INITIAL[flag];
    return before === stage ? null : { ...current, [flag]: stage };
  });
  if (!changed) return;
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "feature_stage",
    targetId: flag,
    detail: `Switched ${flag} from ${before} to ${stage}`,
  });
}
