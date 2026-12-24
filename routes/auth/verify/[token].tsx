import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { findSignInLink, signInLinkRecord, verifyEmail } from "@/lib/login.ts";
import { ValidationError } from "@/lib/people.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

interface VerifyPageData {
  state: "ask" | "done" | "dead";
  email: string;
  /** When dead: this device can ask for a new link right here. */
  canResend?: boolean;
}

/** Opened again after it did its job, a link says so instead of complaining. */
async function deadLink(store: Store, token: string, request: Request) {
  const link = await signInLinkRecord(store, token);
  const owner = link?.kind === "verify" ? await store.getViewer(link.viewerId) : null;
  if (link?.usedAt && owner?.emailVerifiedAt && owner.email === link.email) {
    return page<VerifyPageData>({ state: "done", email: owner.email ?? "" });
  }
  const viewer = await sessionViewer(request, store);
  const canResend = Boolean(viewer?.email && !viewer.emailVerifiedAt);
  return page<VerifyPageData>({ state: "dead", email: "", canResend }, { status: 410 });
}

/** Confirms that a member's address reaches them. Signs nobody in. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const found = await findSignInLink(store, ctx.params.token);
    if (found?.link.kind !== "verify") return await deadLink(store, ctx.params.token, ctx.req);
    return page<VerifyPageData>({ state: "ask", email: found.link.email ?? "" });
  },
  async POST(ctx) {
    const store = await getStore();
    try {
      const viewer = await verifyEmail(store, ctx.params.token);
      return page<VerifyPageData>({ state: "done", email: viewer.email ?? "" });
    } catch (error) {
      if (error instanceof ValidationError) {
        return await deadLink(store, ctx.params.token, ctx.req);
      }
      throw error;
    }
  },
});

export default define.page<typeof handlers>(({ data }) => {
  if (data.state === "ask") {
    return (
      <ConfirmPage
        title={t("verifyEmail.title")}
        body={t("verifyEmail.body", { email: data.email })}
        button={t("verifyEmail.button")}
      />
    );
  }
  if (data.state === "done") {
    return (
      <ConfirmPage
        title={t("verifyEmail.done.title")}
        body={t("verifyEmail.done.body", { email: data.email })}
        button={t("verifyEmail.done.button")}
        href="/"
      />
    );
  }
  return data.canResend
    ? (
      <ConfirmPage
        title={t("login.dead.title")}
        body={t("verifyEmail.dead.resend")}
        button={t("profile.emailVerify.send")}
        action="/profile/"
        fields={{ action: "verify-email" }}
      />
    )
    : (
      <ConfirmPage
        title={t("login.dead.title")}
        body={t("verifyEmail.dead.profile")}
        button={t("verifyEmail.dead.openProfile")}
        href="/profile/"
      />
    );
});
