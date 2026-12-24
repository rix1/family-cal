import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { findSignInLink, verifyEmail } from "@/lib/login.ts";
import { ValidationError } from "@/lib/people.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

/** Confirms that a member's address reaches them. Signs nobody in. */
export const handlers = define.handlers({
  async GET(ctx) {
    const found = await findSignInLink(await getStore(), ctx.params.token);
    if (found?.link.kind !== "verify") throw new HttpError(410, t("verifyEmail.linkUsed"));
    return page({ email: found.link.email ?? "", done: false });
  },
  async POST(ctx) {
    try {
      const viewer = await verifyEmail(await getStore(), ctx.params.token);
      return page({ email: viewer.email ?? "", done: true });
    } catch (error) {
      if (error instanceof ValidationError) throw new HttpError(410, t("verifyEmail.linkUsed"));
      throw error;
    }
  },
});

export default define.page<typeof handlers>(({ data }) =>
  data.done
    ? (
      <ConfirmPage
        title={t("verifyEmail.done.title")}
        body={t("verifyEmail.done.body", { email: data.email })}
        button={t("verifyEmail.done.button")}
        href="/"
      />
    )
    : (
      <ConfirmPage
        title={t("verifyEmail.title")}
        body={t("verifyEmail.body", { email: data.email })}
        button={t("verifyEmail.button")}
      />
    )
);
