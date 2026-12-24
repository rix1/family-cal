import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { findSignInLink, redeemSignInLink } from "@/lib/login.ts";
import { passkeyOfferDue } from "@/lib/passkeys.ts";
import { ValidationError } from "@/lib/people.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/** A mailed sign-in link: opening it asks, pressing the button uses it up. */
export const handlers = define.handlers({
  async GET(ctx) {
    const found = await findSignInLink(await getStore(), ctx.params.token);
    if (found?.link.kind !== "email") throw new HttpError(410, t("login.error.linkUsed"));
    return page({ name: found.viewer.name });
  },
  async POST(ctx) {
    const store = await getStore();
    try {
      const { viewer, cookie } = await redeemSignInLink(store, ctx.params.token, ctx.req);
      // The email round-trip just happened: the moment a passkey is easiest to sell.
      const location = await passkeyOfferDue(store, viewer) ? "/login/passkey" : "/calendar/";
      return new Response(null, { status: 303, headers: { location, "set-cookie": cookie } });
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(410, t("login.error.linkUsed"));
      throw error;
    }
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <ConfirmPage
    title={t("signIn.confirm.title")}
    body={t("signIn.confirm.body", { name: data.name })}
    button={t("signIn.confirm.button")}
  />
));
