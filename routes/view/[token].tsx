import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { findSignInLink, redeemSignInLink } from "@/lib/login.ts";
import { ValidationError } from "@/lib/people.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/** A personal link: signs its owner in on as many devices as they like. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const found = await findSignInLink(store, ctx.params.token);
    if (found?.link.kind !== "personal") throw new HttpError(410, t("error.linkExpired"));
    // Kept as a bookmark, the link leads straight in while the device is signed in.
    if ((await sessionViewer(ctx.req, store))?.id === found.viewer.id) {
      return new Response(null, { status: 303, headers: { location: "/calendar/" } });
    }
    return page({ name: found.viewer.name });
  },
  async POST(ctx) {
    try {
      const { cookie } = await redeemSignInLink(await getStore(), ctx.params.token, ctx.req);
      return new Response(null, {
        status: 303,
        headers: { location: "/calendar/", "set-cookie": cookie },
      });
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(410, t("error.linkExpired"));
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
