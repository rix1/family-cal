import type { EditScope } from "./access.ts";
import { getStore } from "./db.ts";
import { json, signedOutJson } from "./http.ts";
import type { Locale } from "./i18n.ts";
import type { Viewer } from "./model.ts";
import { ValidationError, validationMessage } from "./validation.ts";
import type { Store } from "./store.ts";
import { sessionViewer } from "./viewer_auth.ts";

/**
 * Answer a JSON request from a signed-in member with what `run` returns. Input
 * they can correct (`ValidationError`) becomes a 400 in their own language.
 * The admin area adds `?any-branch` to its requests; it counts only for admins.
 */
export async function memberApi<Body>(
  ctx: { req: Request; url: URL; state: { locale: Locale } },
  run: (request: {
    store: Store;
    viewer: Viewer;
    body: Partial<Body>;
    scope: EditScope;
  }) => Promise<unknown>,
): Promise<Response> {
  const store = await getStore();
  const viewer = await sessionViewer(ctx.req, store);
  if (!viewer) return signedOutJson();
  let body: Partial<Body> | null;
  try {
    body = await ctx.req.json();
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  try {
    const scope = { anyBranch: viewer.isAdmin && ctx.url.searchParams.has("any-branch") };
    return json(await run({ store, viewer, body: body ?? {}, scope }));
  } catch (error) {
    if (error instanceof ValidationError) {
      return json({ error: validationMessage(error, ctx.state.locale) }, 400);
    }
    throw error;
  }
}
