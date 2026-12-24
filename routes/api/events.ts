import { addEvent, deleteEvent, type FamilyEventInput, updateEvent } from "@/lib/family_events.ts";
import { saveAndFollow } from "@/lib/groups.ts";
import { memberApi } from "@/lib/member_api.ts";
import { define } from "@/utils.ts";

interface Body {
  id: string;
  event: FamilyEventInput;
}

/** One event at a time; `change` in the answer undoes it through `/api/changes`. */
export const handler = define.handlers({
  PUT: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { event = {} } }) => {
      const groups = Array.isArray(event.groups) ? event.groups : [];
      const { record, change } = await saveAndFollow(
        store,
        viewer,
        groups,
        (author) => addEvent(store, event, author),
      );
      return { event: record, change };
    }),
  PATCH: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "", event = {} } }) => {
      // Only branches being added: the event may be in others the member doesn't follow.
      const before = (await store.getEvent(id))?.groups ?? [];
      const groups = Array.isArray(event.groups) ? event.groups : [];
      const added = groups.filter((group) => !before.includes(group));
      const { record, change } = await saveAndFollow(
        store,
        viewer,
        added,
        (author) => updateEvent(store, id, event, author),
      );
      return { event: record, change };
    }),
  DELETE: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "" } }) => {
      const { change } = await deleteEvent(store, id, viewer);
      return { change };
    }),
});
