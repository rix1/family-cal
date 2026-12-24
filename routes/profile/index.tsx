import { AppHeader } from "@/components/AppHeader.tsx";
import { GroupPicker } from "@/components/GroupPicker.tsx";
import { CopyButton } from "@/islands/CopyButton.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { UnsavedChoices } from "@/islands/UnsavedChoices.tsx";
import { accessibleKeys, visibleGroups } from "@/lib/access.ts";
import { relativeTime } from "@/lib/dates.ts";
import { getStore } from "@/lib/db.ts";
import { feedEtag, feedOptionsForViewer } from "@/lib/feed.ts";
import { type FeedSyncState, feedSyncState } from "@/lib/feed_activity.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { ownPersonalGroup } from "@/lib/groups.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import { mailOptions, requestEmailVerification, signOutEverywhere } from "@/lib/login.ts";
import {
  feedUrl,
  followFromForm,
  mailAddress,
  replaceFeedToken,
  setFollow,
} from "@/lib/members.ts";
import { clearNewsletterPreference, setNewsletterPreference } from "@/lib/newsletter.ts";
import { MAX_PASSKEYS, passkeysFor, removePasskey } from "@/lib/passkeys.ts";
import { memberNamesByGroup, ValidationError, validationMessage } from "@/lib/people.ts";
import { publicOrigin } from "@/lib/env.ts";
import { setReminders } from "@/lib/reminders.ts";
import { sessionsOf, sessionViewer, signedOutCookies, signInFirst } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const groups = await store.listGroups();
    const [people, feedActivity, currentEtag, passkeys, sessions] = await Promise.all([
      store.listPeople(),
      store.getFeedActivity(viewer.feedToken),
      feedEtag(store, feedOptionsForViewer(viewer, groups)),
      passkeysFor(store, viewer),
      sessionsOf(store, viewer),
    ]);
    const newsletter = await featureEnabled(store, "newsletter", viewer);
    const reminders = await featureEnabled(store, "reminders", viewer);
    const ownList = ownPersonalGroup(groups, viewer);
    // Your own list isn't something you choose to follow; you always have it.
    const followable = visibleGroups(groups, viewer).filter((group) => group !== ownList);
    const followableKeys = new Set(followable.map((group) => group.key));
    return page({
      viewerName: viewer.name,
      email: viewer.email ?? "",
      emailVerified: mailAddress(viewer) !== null,
      adminUrl: viewer.isAdmin ? "/admin/" : undefined,
      groups: followable,
      ownList: ownList
        ? { key: ownList.key, label: ownList.label, listed: Boolean(ownList.listed) }
        : null,
      members: memberNamesByGroup(
        people.filter((person) => followableKeys.has(person.affiliation)),
      ),
      followsAll: viewer.follow === "all",
      followedGroups: [...accessibleKeys(viewer, groups)],
      // Undefined where the newsletter is not launched for this member.
      subscribed: newsletter ? Boolean(viewer.newsletter) : undefined,
      // Undefined where the reminders are not launched for this member.
      reminders: reminders ? Boolean(viewer.remindersSince) : undefined,
      feedUrl: feedUrl(viewer, publicOrigin(ctx.url)),
      sync: feedSyncState(feedActivity, currentEtag),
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
  async POST(ctx) {
    const store = await getStore();
    const viewer = await sessionViewer(ctx.req, store);
    if (!viewer) return signInFirst(ctx);
    const form = await ctx.req.formData();
    const action = form.get("action");
    try {
      if (action === "groups") {
        const { follow, followLists } = followFromForm(form);
        await setFollow(store, viewer, follow, followLists);
        return redirect("groups");
      }
      const newsletter = await featureEnabled(store, "newsletter", viewer);
      if (newsletter && action === "unsubscribe") {
        await clearNewsletterPreference(store, viewer);
        return redirect("unsubscribed");
      }
      if (newsletter && action === "subscribe") {
        await setNewsletterPreference(store, viewer);
        return redirect("subscribed");
      }
      if (
        (action === "reminders-on" || action === "reminders-off") &&
        await featureEnabled(store, "reminders", viewer)
      ) {
        await setReminders(store, viewer, action === "reminders-on");
        return redirect(action);
      }
      if (action === "verify-email") {
        if (viewer.emailVerifiedAt) return redirect("verify-done");
        const sent = await requestEmailVerification(store, viewer, mailOptions(ctx));
        return redirect(sent ? "verify-sent" : "verify-failed");
      }
      if (action === "replace-calendar-link") {
        await replaceFeedToken(store, viewer);
        return redirect("calendar-link");
      }
      if (action === "share-list" || action === "unshare-list") {
        const ownList = ownPersonalGroup(await store.listGroups(), viewer);
        if (!ownList) throw new HttpError(400, t("profile.error.unknownAction"));
        const listed = action === "share-list";
        await store.updateGroups((groups) =>
          groups.map((group) => group.key === ownList.key ? { ...group, listed } : group)
        );
        await store.appendAudit({
          at: new Date().toISOString(),
          actor: viewer.name,
          action: listed ? "share_list" : "unshare_list",
          detail: `${listed ? "Shared" : "Unshared"} personal list "${ownList.label}"`,
          groups: [ownList.key],
        });
        return redirect(listed ? "shared" : "unshared");
      }
      if (action === "remove-passkey") {
        await removePasskey(store, viewer, String(form.get("id") ?? ""));
        return redirect("passkey-removed");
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
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpError(400, validationMessage(error, ctx.state.locale));
      }
      throw error;
    }
    throw new HttpError(400, t("profile.error.unknownAction"));
  },
});

function redirect(saved: string): Response {
  return new Response(null, { status: 303, headers: { location: `/profile/?saved=${saved}` } });
}

// Translation keys, resolved with t() at render time (module consts are shared
// across requests with different locales).
const FLASH: Record<string, string> = {
  groups: "profile.flash.groups",
  subscribed: "profile.flash.subscribed",
  unsubscribed: "profile.flash.unsubscribed",
  "reminders-on": "profile.flash.remindersOn",
  "reminders-off": "profile.flash.remindersOff",
  shared: "profile.flash.shared",
  unshared: "profile.flash.unshared",
  "verify-sent": "profile.flash.verifySent",
  "verify-done": "profile.flash.verifyDone",
  "verify-failed": "profile.flash.verifyFailed",
  "calendar-link": "profile.flash.feedReplaced",
  "passkey-added": "profile.flash.passkeyAdded",
  "passkey-removed": "profile.flash.passkeyRemoved",
};

/** Status-line copy + dot color for a sync state, resolved at render time. */
function syncStatus(sync: FeedSyncState): { dot: string; label: string; body: string } {
  const agentName = (agent: string) =>
    t(`profile.sync.agent.${agent === "browser" ? "other" : agent}`);
  const fetched = (agent: string, lastFetchAt: string) => ({
    agent: agentName(agent),
    time: relativeTime(lastFetchAt, new Date(), dateLocale()),
  });
  switch (sync.state) {
    case "active":
      return {
        dot: "bg-accent",
        label: t("profile.sync.active.label"),
        body: t("profile.sync.active.body", fetched(sync.agent, sync.lastFetchAt)),
      };
    case "stopped":
      return {
        dot: "bg-gold",
        label: t("profile.sync.stopped.label"),
        body: t("profile.sync.stopped.body", fetched(sync.agent, sync.lastFetchAt)),
      };
    case "downloaded":
      return sync.changed
        ? {
          dot: "bg-gold",
          label: t("profile.sync.outofsync.label"),
          body: t("profile.sync.outofsync.body"),
        }
        : {
          dot: "bg-line-2",
          label: t("profile.sync.downloaded.label"),
          body: t("profile.sync.downloaded.body"),
        };
    case "never":
      return {
        dot: "bg-line-2",
        label: t("profile.sync.never.label"),
        body: t("profile.sync.never.body"),
      };
  }
}

/** What stands between a member and getting mail, with the way to fix it. */
function NeedsAddress({ email, verified }: { email: string; verified: boolean }) {
  if (verified) return null;
  if (!email) return <p class="mt-2 leading-relaxed">{t("profile.reminders.noEmail")}</p>;
  return (
    <>
      <p class="mt-2 leading-relaxed">{t("profile.reminders.unconfirmed", { email })}</p>
      <form method="post" class="mt-3">
        <input type="hidden" name="action" value="verify-email" />
        <button type="submit" class="btn btn-ghost">{t("profile.emailVerify.send")}</button>
      </form>
    </>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const webcalUrl = data.feedUrl.replace(/^https?:/, "webcal:");
  const googleUrl = `https://calendar.google.com/calendar/r?cid=${
    encodeURIComponent(data.feedUrl)
  }`;
  const newsletter = data.subscribed !== undefined;
  const reminders = data.reminders !== undefined;
  // An address with ?saved= must not tell of a feature this member doesn't have.
  const flashKey = !data.saved || (!newsletter && data.saved.endsWith("subscribed")) ||
      (!reminders && data.saved.startsWith("reminders"))
    ? undefined
    : FLASH[data.saved];
  const flash = flashKey ? t(flashKey) : "";
  return (
    <>
      <title>{`${t("profile.title")} | ${t("app.name")}`}</title>
      <div class="min-h-screen">
        <AppHeader
          title={t("profile.title")}
          viewerName={data.viewerName}
          current="profile"
          adminUrl={data.adminUrl}
          logoutUrl="/logout"
        />
        <main class="mx-auto max-w-2xl px-4 pb-20 pt-8">
          <h1 class="text-2xl font-semibold tracking-tight">{t("profile.title")}</h1>
          <p class="mt-2 leading-relaxed text-ink-2">
            {t("profile.intro")}
          </p>

          {flash && (
            <p class="mt-6 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3 font-medium text-accent-2">
              {flash}
            </p>
          )}

          {/* Profile + group affiliation */}
          <section class="card mt-8 grid gap-6 p-6">
            <div>
              <h2 class="font-semibold">{t("profile.you")}</h2>
              <dl class="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <dt class="text-sm font-medium text-ink-3">
                    {t("profile.name")}
                  </dt>
                  <dd class="mt-0.5">{data.viewerName}</dd>
                </div>
                <div>
                  <dt class="text-sm font-medium text-ink-3">
                    {t("profile.email")}
                  </dt>
                  <dd class="mt-0.5">{data.email || t("profile.email.none")}</dd>
                  {data.email && !data.emailVerified && (
                    <dd class="text-sm text-ink-3">
                      {t("profile.emailVerify.notYet")}
                      <form method="post">
                        <input type="hidden" name="action" value="verify-email" />
                        <button
                          type="submit"
                          class="min-h-11 text-left font-medium text-accent-2 underline underline-offset-2"
                        >
                          {t("profile.emailVerify.send")}
                        </button>
                      </form>
                    </dd>
                  )}
                </div>
              </dl>
              <p class="mt-2 text-sm text-ink-3">
                {t("profile.contactAdmin")}
              </p>
            </div>

            <form method="post" class="grid gap-3 border-t border-line pt-5">
              <input type="hidden" name="action" value="groups" />
              <div>
                <h3 class="font-medium">{t("profile.groups.title")}</h3>
                <p class="mt-1 text-sm text-ink-3">
                  {newsletter ? t("profile.groups.hint.newsletter") : t("profile.groups.hint")}
                </p>
              </div>
              <GroupPicker
                groups={data.groups}
                members={data.members}
                whole={data.followsAll}
                selected={data.followedGroups}
              />
              <button type="submit" class="btn btn-primary justify-self-start">
                {t("profile.groups.save")}
              </button>
              <UnsavedChoices />
            </form>

            {data.ownList && (
              <div class="flex items-center justify-between gap-4 border-t border-line pt-5">
                <div class="min-w-0">
                  <h3 class="font-medium">
                    {t("profile.shareList.title", { label: data.ownList.label })}
                  </h3>
                  <p class="mt-1 text-sm leading-relaxed text-ink-3">
                    {data.ownList.listed
                      ? t("profile.shareList.onHint")
                      : t("profile.shareList.offHint")}
                  </p>
                </div>
                <form method="post" class="shrink-0">
                  <input
                    type="hidden"
                    name="action"
                    value={data.ownList.listed ? "unshare-list" : "share-list"}
                  />
                  <button
                    type="submit"
                    role="switch"
                    aria-checked={data.ownList.listed ? "true" : "false"}
                    aria-label={t("profile.shareList.switchLabel")}
                    class="switch"
                  />
                </form>
              </div>
            )}
          </section>

          {/* Monthly email */}
          {newsletter && (
            <section class="card mt-4 flex items-center justify-between gap-4 p-6">
              <div class="min-w-0">
                <h2 class="font-semibold">{t("profile.newsletter.title")}</h2>
                <p class="mt-1 leading-relaxed text-ink-2">
                  {t("profile.newsletter.body")}{" "}
                  {data.emailVerified && t("profile.newsletter.sentTo", { email: data.email })}
                </p>
                <NeedsAddress email={data.email} verified={data.emailVerified} />
                <p class="mt-2">
                  <a
                    href="/newsletter/example"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="font-medium text-accent-2 underline underline-offset-2"
                  >
                    {t("newsletter.example.link")}
                  </a>
                </p>
              </div>
              {/* Without a confirmed address it can only be switched off. */}
              {(data.emailVerified || data.subscribed) && (
                <form method="post" class="shrink-0">
                  <input
                    type="hidden"
                    name="action"
                    value={data.subscribed ? "unsubscribe" : "subscribe"}
                  />
                  <button
                    type="submit"
                    role="switch"
                    aria-checked={data.subscribed ? "true" : "false"}
                    aria-label={t("profile.newsletter.switchLabel")}
                    class="switch"
                  />
                </form>
              )}
            </section>
          )}

          {/* The day before a birthday */}
          {reminders && (
            <section class="card mt-4 flex items-center justify-between gap-4 p-6">
              <div class="min-w-0">
                <h2 id="reminders-title" class="font-semibold">{t("profile.reminders.title")}</h2>
                <p class="mt-1 leading-relaxed text-ink-2">
                  {t("profile.reminders.body")}
                </p>
                <NeedsAddress email={data.email} verified={data.emailVerified} />
              </div>
              {/* Without a confirmed address it can only be switched off. */}
              {(data.emailVerified || data.reminders) && (
                <form method="post" class="shrink-0">
                  <input
                    type="hidden"
                    name="action"
                    value={data.reminders ? "reminders-off" : "reminders-on"}
                  />
                  <button
                    type="submit"
                    role="switch"
                    aria-checked={data.reminders ? "true" : "false"}
                    aria-labelledby="reminders-title"
                    class="switch"
                  />
                </form>
              )}
            </section>
          )}

          {/* Calendar subscription */}
          <section id="calendar-app" class="scroll-mt-20 card mt-4 grid gap-5 p-6">
            <div>
              <h2 class="font-semibold">{t("profile.feed.title")}</h2>
              <p class="mt-1 leading-relaxed text-ink-2">
                {t("profile.feed.body")}
              </p>
              <a
                href="/about?open=phone#phone"
                class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
              >
                {t("profile.feed.help")}
              </a>
            </div>

            {(() => {
              const status = syncStatus(data.sync);
              return (
                <div class="flex items-start gap-2.5 rounded-lg bg-inset px-3 py-2.5">
                  <span class={`mt-1.5 size-2 shrink-0 rounded-full ${status.dot}`} />
                  <p class="leading-relaxed text-ink-2">
                    <strong class="font-medium">{status.label}.</strong> {status.body}
                  </p>
                </div>
              );
            })()}

            <div class="flex items-center gap-2">
              <input
                readonly
                value={data.feedUrl}
                aria-label={t("profile.feed.urlLabel")}
                class="input font-mono"
              />
              <CopyButton
                value={data.feedUrl}
                label={t("profile.feed.copy")}
                copiedLabel={t("common.copied")}
              />
            </div>

            <div class="flex flex-wrap gap-2">
              <a
                class="btn btn-primary"
                href={googleUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("profile.feed.google")}
              </a>
              <a class="btn btn-ghost" href={webcalUrl}>
                {t("profile.feed.apple")}
              </a>
            </div>

            <p class="text-sm text-ink-3">
              {t("profile.feed.private")}
            </p>

            <div class="grid gap-3 border-t border-line pt-5">
              <p class="text-sm leading-relaxed text-ink-2">
                {t("profile.feed.replace.body")}
              </p>
              <form method="post" class="justify-self-start">
                <input type="hidden" name="action" value="replace-calendar-link" />
                <button type="submit" class="btn btn-ghost btn-sm">
                  {t("profile.feed.replace.button")}
                </button>
              </form>
            </div>
          </section>

          {/* Passkeys */}
          <section id="quick-sign-in" class="scroll-mt-20 card mt-4 grid gap-5 p-6">
            <div>
              <h2 class="font-semibold">{t("profile.passkeys.title")}</h2>
              <p class="mt-1 leading-relaxed text-ink-2">
                {t("profile.passkeys.body")}
              </p>
            </div>

            {data.passkeys.length > 0 && (
              <ul class="grid gap-2">
                {data.passkeys.map((passkey) => {
                  const label = passkey.label || t("profile.passkeys.unknownDevice");
                  return (
                    <li class="flex items-center justify-between gap-3 rounded-lg bg-inset px-3 py-2.5">
                      <div class="min-w-0">
                        <p class="font-medium">{label}</p>
                        <p class="text-sm text-ink-3">
                          {t("profile.passkeys.added", {
                            date: new Date(passkey.createdAt).toLocaleDateString(dateLocale(), {
                              dateStyle: "medium",
                            }),
                          })}
                          {passkey.lastUsedAt &&
                            ` · ${
                              t("profile.passkeys.lastUsed", {
                                time: relativeTime(passkey.lastUsedAt, new Date(), dateLocale()),
                              })
                            }`}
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
                <PasskeyButton mode="register" class="btn btn-primary" />
              </div>
            )}
          </section>

          {/* Recent sign-ins, and the way to end them all */}
          <section class="card mt-4 grid gap-5 p-6">
            <div>
              <h2 class="font-semibold">{t("profile.signIns.title")}</h2>
              <p class="mt-1 leading-relaxed text-ink-2">
                {t("profile.signIns.body")}
              </p>
            </div>

            {data.signIns.length > 0
              ? (
                <ul class="grid gap-2">
                  {data.signIns.map((signIn) => (
                    <li class="flex items-center justify-between gap-3 rounded-lg bg-inset px-3 py-2.5">
                      <div class="min-w-0">
                        <p class="font-medium">
                          {signIn.device || t("profile.passkeys.unknownDevice")}
                        </p>
                        <p class="text-sm text-ink-3">
                          {t(`profile.signIns.method.${signIn.method}`)}
                        </p>
                      </div>
                      <time dateTime={signIn.at} class="shrink-0 text-sm text-ink-3">
                        {relativeTime(signIn.at, new Date(), dateLocale())}
                      </time>
                    </li>
                  ))}
                </ul>
              )
              : <p class="text-sm text-ink-3">{t("profile.signIns.empty")}</p>}

            {/* Needs an email or a passkey, or there'd be no way back in */}
            {!data.email && data.passkeys.length === 0 && (
              <p class="border-t border-line pt-5 leading-relaxed text-ink-2">
                {t("profile.signOutAll.noWayBack")}
              </p>
            )}
            {(data.email || data.passkeys.length > 0) && (
              <div class="grid gap-3 border-t border-line pt-5">
                <p class="leading-relaxed text-ink-2">
                  {t("profile.signOutAll.body")}
                </p>
                <form method="post" class="grid justify-items-start gap-3">
                  <input type="hidden" name="action" value="sign-out-everywhere" />
                  {data.email && data.passkeys.length > 0 && (
                    <label class="flex items-start gap-3 text-sm leading-relaxed text-ink-2">
                      <input type="checkbox" name="removePasskeys" class="mt-1 accent-accent" />
                      {t("profile.signOutAll.removePasskeys")}
                    </label>
                  )}
                  <button type="submit" class="btn btn-ghost btn-sm">
                    {t("profile.signOutAll.button")}
                  </button>
                </form>
              </div>
            )}
          </section>
        </main>
      </div>
    </>
  );
});
