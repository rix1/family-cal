import { getStore } from "@/lib/db.ts";
import { addEvent, type FamilyEventInput } from "@/lib/family_events.ts";
import { resolveAffiliation } from "@/lib/groups.ts";
import { json, signedOutJson } from "@/lib/http.ts";
import { ValidationError, validationMessage } from "@/lib/people.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

export const handler = define.handlers({
  async PUT(ctx) {
    const store = await getStore();
    let viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();

    let payload: { event?: FamilyEventInput };
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    try {
      const event = payload.event ?? {};
      for (const group of Array.isArray(event.groups) ? event.groups : []) {
        viewer = (await resolveAffiliation(store, viewer, group)).viewer;
      }
      return json({ event: await addEvent(store, event, viewer) });
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: validationMessage(err, ctx.state.locale) }, 400);
      }
      throw err;
    }
  },
});
