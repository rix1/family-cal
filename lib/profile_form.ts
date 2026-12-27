import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import type { Viewer } from "@/lib/model.ts";
import { ValidationError, validationMessage } from "@/lib/people.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer, signInFirst } from "@/lib/viewer_auth.ts";
import type { State } from "@/utils.ts";
import { type FreshContext, HttpError } from "fresh";

export type ProfilePath =
  | "/profile/"
  | "/profile/family"
  | "/profile/calendar"
  | "/profile/mail"
  | "/profile/sign-in";

/**
 * Runs what a button on one of the profile pages asks for. `act` returns what to
 * confirm, as in `?saved=`, or an answer of its own, or nothing for an action
 * that isn't on that page.
 */
export async function answerProfileForm(
  ctx: FreshContext<State>,
  path: ProfilePath,
  act: (
    action: string,
    wants: { store: Store; viewer: Viewer; form: FormData },
  ) => Promise<string | Response | undefined>,
): Promise<Response> {
  const store = await getStore();
  const viewer = await sessionViewer(ctx.req, store);
  if (!viewer) return signInFirst(ctx);
  const form = await ctx.req.formData();
  try {
    const done = await act(String(form.get("action") ?? ""), { store, viewer, form });
    if (done instanceof Response) return done;
    if (done) {
      return new Response(null, { status: 303, headers: { location: `${path}?saved=${done}` } });
    }
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new HttpError(400, validationMessage(error, ctx.state.locale));
    }
    throw error;
  }
  throw new HttpError(400, t("profile.error.unknownAction"));
}
