import { undoChange } from "@/lib/history.ts";
import { memberApi } from "@/lib/member_api.ts";
import type { RecordKind } from "@/lib/model.ts";
import { ValidationError } from "@/lib/validation.ts";
import { viewPeople } from "@/lib/view_data.ts";
import { define } from "@/utils.ts";

/**
 * Undo a change to a person or an event. Answers with the record as it is
 * after that, null when undoing removed it, the `change` that undoes the undo,
 * and the names of relatives `missed`, who stay as they are because something
 * newer has been saved about them. `people` is everyone the viewer sees now.
 */
export const handler = define.handlers({
  POST: (ctx) =>
    memberApi<{ kind: RecordKind; id: string; change: number }>(
      ctx,
      async ({ store, viewer, body: { kind, id, change }, scope }) => {
        const known = kind === "person" || kind === "event";
        if (!known || typeof id !== "string" || typeof change !== "number") {
          throw new ValidationError("change not found", { key: "changes.error.notFound" });
        }
        const undone = await undoChange(store, { kind, id, number: change }, viewer, scope);
        return kind === "person" ? { ...undone, people: await viewPeople(store, viewer) } : undone;
      },
    ),
});
