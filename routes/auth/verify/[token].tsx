import { CardPage } from "@/components/CardPage.tsx";
import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { getStore } from "@/lib/db.ts";
import { t } from "@/lib/i18n.ts";
import { findSignInLink, signInLinkRecord, verifyEmail } from "@/lib/login.ts";
import type { Viewer } from "@/lib/model.ts";
import { passkeyOfferDue } from "@/lib/passkeys.ts";
import { ValidationError } from "@/lib/people.ts";
import { HOME } from "@/lib/return_path.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

interface VerifyPageData {
  state: "ask" | "done" | "dead";
  email: string;
  /** When dead: this device can ask for a new link right here. */
  canResend?: boolean;
  /** When done: they are signed in here, and could sign in quicker next time. */
  offerPasskey?: boolean;
}

/** The link signs nobody in, so only a device that is already theirs gets the offer. */
async function done(store: Store, owner: Viewer, request: Request) {
  const viewer = await sessionViewer(request, store);
  const offerPasskey = viewer?.id === owner.id && await passkeyOfferDue(store, viewer);
  return page<VerifyPageData>({ state: "done", email: owner.email ?? "", offerPasskey });
}

/** Opened again after it did its job, a link says so instead of complaining. */
async function deadLink(store: Store, token: string, request: Request) {
  const link = await signInLinkRecord(store, token);
  const owner = link?.kind === "verify" ? await store.getViewer(link.viewerId) : null;
  if (link?.usedAt && owner?.emailVerifiedAt && owner.email === link.email) {
    return await done(store, owner, request);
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
      return await done(store, viewer, ctx.req);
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
        body={t("verifyEmail.body")}
        button={t("verifyEmail.button")}
        atOnce
      />
    );
  }
  if (data.state === "done" && data.offerPasskey) {
    return (
      <CardPage title={t("verifyEmail.done.title")}>
        <p class="mt-3 leading-relaxed text-ink-2">
          {t("verifyEmail.done.body", { email: data.email })}
        </p>
        <div class="mt-6 grid gap-5">
          <PasskeyButton
            mode="register"
            lead={t("login.passkey.offer.body")}
            class="btn btn-primary btn-lg w-full"
            next={HOME}
            whenUnsupported="hide"
          />
          <a href={HOME} class="btn btn-ghost w-full">{t("verifyEmail.done.button")}</a>
        </div>
      </CardPage>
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
