import { getStore } from "@/lib/db.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { json } from "@/lib/http.ts";
import { setNewsletterPreference } from "@/lib/newsletter.ts";
import { ValidationError, validationMessage } from "@/lib/people.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * Backs the onboarding UI: `subscribe` opts into the monthly email without
 * leaving the welcome tour, `done` records that the tour was finished (or
 * skipped), and `dismiss-checklist` hides the getting-started card. All three
 * stamp the viewer record, so they stick across devices.
 */
export const handler = define.handlers({
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return json({ error: "sign in with a family access link" }, 404);

    let payload: { action?: string };
    try {
      payload = await ctx.req.json();
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }

    if (payload.action === "subscribe" && await featureEnabled(store, "newsletter", viewer)) {
      try {
        await setNewsletterPreference(store, viewer);
      } catch (err) {
        if (err instanceof ValidationError) {
          return json({ error: validationMessage(err, ctx.state.locale) }, 400);
        }
        throw err;
      }
      return json({ subscribed: true });
    }
    if (payload.action === "done") {
      await store.updateViewer(
        viewer.token,
        (current) =>
          current.welcomedAt ? null : { ...current, welcomedAt: new Date().toISOString() },
      );
      return json({ done: true });
    }
    if (payload.action === "dismiss-checklist") {
      await store.updateViewer(
        viewer.token,
        (current) =>
          current.checklistDismissedAt
            ? null
            : { ...current, checklistDismissedAt: new Date().toISOString() },
      );
      return json({ dismissed: true });
    }
    return json({ error: "unknown action" }, 400);
  },
});
