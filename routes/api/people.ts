import { getStore } from "@/lib/db.ts";
import { resolveAffiliation } from "@/lib/groups.ts";
import { json, signedOutJson } from "@/lib/http.ts";
import { isPersonalGroup } from "@/lib/model.ts";
import {
  addPerson,
  applyPeople,
  type PersonInput,
  updatePerson,
  ValidationError,
  validationMessage,
} from "@/lib/people.ts";
import type { Store } from "@/lib/store.ts";
import { viewPeople } from "@/lib/view_data.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * When the form filed someone under a group the client doesn't follow or has
 * never seen, describe it in the response so the calendar island can extend
 * its group map, follow-list and filter without a reload.
 */
async function groupForResponse(store: Store, key: string | undefined) {
  if (!key) return undefined;
  const group = (await store.listGroups()).find((g) => g.key === key);
  if (!group) return undefined;
  return {
    key: group.key,
    label: group.label,
    color: group.color,
    ...(isPersonalGroup(group) ? { kind: "personal" as const } : {}),
  };
}

export const handler = define.handlers({
  // Bulk replacement (the admin editor): it deletes removed people, so unlike
  // PUT/PATCH below it stays admin-only.
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();
    if (!viewer.isAdmin) return json({ error: "administrators only" }, 403);

    let payload: { people?: PersonInput[] };
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    try {
      const people = await applyPeople(store, payload.people ?? [], viewer);
      return json({ people });
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: validationMessage(err, ctx.state.locale) }, 400);
      }
      throw err;
    }
  },
  async PUT(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();

    let payload: { person?: PersonInput };
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    try {
      const person = payload.person ?? {};
      const target = await resolveAffiliation(store, viewer, person.affiliation);
      const saved = await addPerson(store, { ...person, affiliation: target.key }, target.viewer);
      return json({
        person: saved,
        // A save can change or add relatives too.
        people: await viewPeople(store, target.viewer),
        group: target.isNew ? await groupForResponse(store, target.key) : undefined,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: validationMessage(err, ctx.state.locale) }, 400);
      }
      throw err;
    }
  },
  async PATCH(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();

    let payload: { id?: string; person?: PersonInput };
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    if (!payload.id) return json({ error: "person id is required" }, 400);
    try {
      const person = payload.person ?? {};
      const target = await resolveAffiliation(store, viewer, person.affiliation);
      const saved = await updatePerson(
        store,
        payload.id,
        { ...person, affiliation: target.key },
        target.viewer,
      );
      return json({
        person: saved,
        // A save can change or add relatives too.
        people: await viewPeople(store, target.viewer),
        group: target.isNew ? await groupForResponse(store, target.key) : undefined,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: validationMessage(err, ctx.state.locale) }, 400);
      }
      throw err;
    }
  },
});
