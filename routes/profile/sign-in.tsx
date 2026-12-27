import { ProfilePage } from "@/components/ProfilePage.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { relativeTime } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import { signOutEverywhere } from "@/lib/login.ts";
import { MAX_PASSKEYS, passkeysFor, removePasskey } from "@/lib/passkeys.ts";
import { answerProfileForm } from "@/lib/profile_form.ts";
import { sessionsOf, sessionViewer, signedOutCookies, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

/** How you sign in, where you are signed in, and the way to end it everywhere. */
export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const [passkeys, sessions] = await Promise.all([
      passkeysFor(store, viewer),
      sessionsOf(store, viewer),
    ]);
    return page({
      viewerName: viewer.name,
      isAdmin: viewer.isAdmin,
      hasEmail: Boolean(viewer.email),
      passkeys: passkeys.map(({ id, label, createdAt, lastUsedAt }) => ({
        id,
        label,
        createdAt,
        lastUsedAt,
      })),
      signIns: sessions.map(({ createdAt, method, device }) => ({ at: createdAt, method, device })),
      saved: ctx.url.searchParams.get("saved"),
    });
  },
  POST: (ctx) =>
    answerProfileForm(ctx, "/profile/sign-in", async (action, { store, viewer, form }) => {
      if (action === "remove-passkey") {
        await removePasskey(store, viewer, String(form.get("id") ?? ""));
        return "passkey-removed";
      }
      if (action === "sign-out-everywhere") {
        await signOutEverywhere(store, viewer, {
          removePasskeys: form.get("removePasskeys") === "on",
          userAgent: ctx.req.headers.get("user-agent"),
        });
        // This device goes too.
        const headers = new Headers({ location: "/" });
        for (const cookie of signedOutCookies()) headers.append("set-cookie", cookie);
        return new Response(null, { status: 303, headers });
      }
    }),
});

function flash(saved: string | null): string | undefined {
  if (saved === "passkey-added") return t("profile.flash.passkeyAdded");
  if (saved === "passkey-removed") return t("profile.flash.passkeyRemoved");
}

export default define.page<typeof handlers>(({ data }) => {
  const now = new Date();
  const ago = (at: string) => relativeTime(at, now, dateLocale());
  const hasPasskey = data.passkeys.length > 0;
  return (
    <ProfilePage
      title={t("profile.page.signIn")}
      viewerName={data.viewerName}
      isAdmin={data.isAdmin}
      flash={flash(data.saved)}
    >
      <section class="card mt-6 grid gap-4 p-5 sm:p-6">
        <div>
          <h2 class="font-semibold">{t("profile.passkeys.title")}</h2>
          <p class="mt-1 leading-relaxed text-ink-2">{t("profile.passkeys.body")}</p>
        </div>
        {hasPasskey && (
          <ul class="grid gap-2">
            {data.passkeys.map((passkey) => {
              const label = passkey.label || t("profile.passkeys.unknownDevice");
              const added = new Date(passkey.createdAt).toLocaleDateString(dateLocale(), {
                dateStyle: "medium",
              });
              return (
                <li class="flex items-center justify-between gap-3 rounded-lg bg-inset px-3 py-2.5">
                  <div class="min-w-0">
                    <p class="font-medium">{label}</p>
                    <p class="text-sm text-ink-3">
                      {t("profile.passkeys.added", { date: added })}
                      {passkey.lastUsedAt &&
                        ` · ${t("profile.passkeys.lastUsed", { time: ago(passkey.lastUsedAt) })}`}
                    </p>
                  </div>
                  <form method="post" class="shrink-0">
                    <input type="hidden" name="action" value="remove-passkey" />
                    <input type="hidden" name="id" value={passkey.id} />
                    <button
                      type="submit"
                      class="btn btn-ghost"
                      aria-label={t("profile.passkeys.removeLabel", { label })}
                    >
                      {t("profile.passkeys.remove")}
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
        {data.passkeys.length < MAX_PASSKEYS && (
          <div class="justify-self-start">
            <PasskeyButton
              mode="register"
              class={hasPasskey ? "btn btn-ghost" : "btn btn-primary"}
            />
          </div>
        )}
      </section>

      <section class="card mt-4 px-5 pt-5 sm:px-6 sm:pt-6">
        <h2 class="font-semibold">{t("profile.signIns.title")}</h2>
        {data.signIns.length > 0
          ? (
            <ul class="mt-2">
              {data.signIns.map((signIn) => (
                <li class="flex items-center justify-between gap-3 border-t border-line py-3 first:border-t-0">
                  <div class="min-w-0">
                    <p class="font-medium">
                      {signIn.device || t("profile.passkeys.unknownDevice")}
                    </p>
                    <p class="text-sm text-ink-3">{t(`profile.signIns.method.${signIn.method}`)}</p>
                  </div>
                  <time dateTime={signIn.at} class="shrink-0 text-sm text-ink-3">
                    {ago(signIn.at)}
                  </time>
                </li>
              ))}
            </ul>
          )
          : <p class="mt-2 pb-3 text-ink-2">{t("profile.signIns.empty")}</p>}

        <details class="border-t border-line">
          <summary class="flex min-h-14 cursor-pointer items-center font-medium text-accent-2">
            {t("profile.signOutAll.button")}
          </summary>
          <div class="pb-6">
            {/* Needs an email or a passkey, or there'd be no way back in */}
            {data.hasEmail || hasPasskey
              ? (
                <form method="post" class="grid justify-items-start gap-3">
                  <input type="hidden" name="action" value="sign-out-everywhere" />
                  <p class="leading-relaxed text-ink-2">{t("profile.signOutAll.body")}</p>
                  {data.hasEmail && hasPasskey && (
                    <label class="flex items-start gap-3 leading-relaxed text-ink-2">
                      <input
                        type="checkbox"
                        name="removePasskeys"
                        class="mt-1 size-5 shrink-0 accent-accent"
                      />
                      {t("profile.signOutAll.removePasskeys")}
                    </label>
                  )}
                  <button type="submit" class="btn btn-ghost">
                    {t("profile.signOutAll.button")}
                  </button>
                </form>
              )
              : <p class="leading-relaxed text-ink-2">{t("profile.signOutAll.noWayBack")}</p>}
          </div>
        </details>
      </section>
    </ProfilePage>
  );
});
