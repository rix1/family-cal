import { addEvent, deleteEvent, type FamilyEventInput, updateEvent } from "@/lib/family_events.ts";
import { resolveAffiliation } from "@/lib/groups.ts";
import { memberApi } from "@/lib/member_api.ts";
import type { Viewer } from "@/lib/model.ts";
import type { Store } from "@/lib/store.ts";
import { define } from "@/utils.ts";

interface Body {
  id: string;
  event: FamilyEventInput;
}

/** Filing an event under a branch makes its author follow that branch, as for people. */
async function followAll(store: Store, viewer: Viewer, groups: string[]): Promise<Viewer> {
  for (const group of groups) viewer = (await resolveAffiliation(store, viewer, group)).viewer;
  return viewer;
}

/** One event at a time; `change` in the answer undoes it through `/api/changes`. */
export const handler = define.handlers({
  PUT: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { event = {} } }) => {
      const groups = Array.isArray(event.groups) ? event.groups : [];
      const author = await followAll(store, viewer, groups);
      const { record, change } = await addEvent(store, event, author);
      return { event: record, change };
    }),
  PATCH: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "", event = {} } }) => {
      // Only branches being added: the event may be in others the member doesn't follow.
      const before = (await store.getEvent(id))?.groups ?? [];
      const groups = Array.isArray(event.groups) ? event.groups : [];
      const added = groups.filter((group) => !before.includes(group));
      const author = await followAll(store, viewer, added);
      const { record, change } = await updateEvent(store, id, event, author);
      return { event: record, change };
    }),
  DELETE: (ctx) =>
    memberApi<Body>(ctx, async ({ store, viewer, body: { id = "" } }) => {
      const { change } = await deleteEvent(store, id, viewer);
      return { change };
    }),
});
