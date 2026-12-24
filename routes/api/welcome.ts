import { getStore } from "@/lib/db.ts";
import { json, signedOutJson } from "@/lib/http.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/** The member has closed the welcome screen: don't show it again, on any device. */
export const handler = define.handlers({
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signedOutJson();
    await store.updateViewer(
      viewer.id,
      (current) => current.welcomedAt ? null : { ...current, welcomedAt: new Date().toISOString() },
    );
    return json({ done: true });
  },
});
