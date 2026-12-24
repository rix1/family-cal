import { getStore } from "@/lib/db.ts";
import { json, signedOutJson } from "@/lib/http.ts";
import { setOwnPerson } from "@/lib/members.ts";
import { ValidationError, validationMessage } from "@/lib/validation.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/** "Dette er meg": which person in the calendar the signed-in member is, or null. */
export const handler = define.handlers({
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();

    let payload: { personId?: unknown } | null;
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const personId = payload?.personId ?? null;
    if (personId !== null && typeof personId !== "string") {
      return json({ error: "person id must be text" }, 400);
    }
    try {
      await setOwnPerson(store, viewer, personId);
    } catch (err) {
      if (err instanceof ValidationError) {
        return json({ error: validationMessage(err, ctx.state.locale) }, 400);
      }
      throw err;
    }
    return json({ personId });
  },
});
