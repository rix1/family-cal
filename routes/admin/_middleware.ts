import { getStore } from "@/lib/db.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";

/**
 * Signed-out visitors sign in first. Whether a member is an administrator is
 * each page's own check (`adminViewer`).
 */
export default define.middleware(async (ctx) =>
  await sessionViewer(ctx.req, await getStore()) ? await ctx.next() : signInFirst(ctx)
);
