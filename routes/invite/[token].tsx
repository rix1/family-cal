import { BrandMark } from "@/components/AppHeader.tsx";
import { GroupPicker } from "@/components/GroupPicker.tsx";
import { visibleGroups } from "@/lib/access.ts";
import { getStore } from "@/lib/db.ts";
import { normalizeEmail } from "@/lib/email.ts";
import { t } from "@/lib/i18n.ts";
import { mailOptions, requestEmailVerification } from "@/lib/login.ts";
import { followFromKeys, joinThroughInvite } from "@/lib/members.ts";
import { inviteIsActive, isPersonalGroup } from "@/lib/model.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { memberNamesByGroup, ValidationError } from "@/lib/people.ts";
import { clientKey, RateLimiter } from "@/lib/rate_limit.ts";
import { startSession } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { HttpError, page } from "fresh";

// Bound abuse of this unauthenticated endpoint: at most 50 signups per client
// per 10 minutes (comfortably above a real family). The per-invite signup limit
// caps the total separately.
const signupLimiter = new RateLimiter({ windowMs: 10 * 60_000, max: 50 });

async function inviteData(token: string) {
  const store = await getStore();
  const invite = await store.getInvite(token);
  if (!invite) throw new HttpError(404, t("invite.error.notFound"));
  if (!inviteIsActive(invite)) {
    throw new HttpError(410, t("invite.error.expired"));
  }
  return { store, invite };
}

export const handlers = define.handlers({
  async GET(ctx) {
    const { store } = await inviteData(ctx.params.token);
    const [groups, people] = await Promise.all([store.listGroups(), store.listPeople()]);
    // Newcomers can follow branches and shared lists; unlisted lists stay private.
    const offered = visibleGroups(groups);
    const keys = new Set(offered.map((group) => group.key));
    return page({
      groups: offered,
      members: memberNamesByGroup(people.filter((person) => keys.has(person.affiliation))),
      newsletter: await featureEnabled(store, "newsletter", null),
    });
  },
  async POST(ctx) {
    if (!signupLimiter.check(clientKey(ctx.req, ctx.info)).allowed) {
      throw new HttpError(429, t("invite.error.rateLimited"));
    }
    const { store } = await inviteData(ctx.params.token);
    const form = await ctx.req.formData();
    const name = String(form.get("name") ?? "").trim();
    if (!name) throw new HttpError(400, t("invite.error.nameRequired"));

    // Optional, and a couple may share one.
    const email = String(form.get("email") ?? "").trim();
    try {
      if (email) normalizeEmail(email);
    } catch (error) {
      if (error instanceof ValidationError) {
        throw new HttpError(400, t("invite.error.invalidEmail"));
      }
      throw error;
    }

    // Same set the GET offered — an unlisted personal key is invalid here.
    const offered = visibleGroups(await store.listGroups());
    const knownGroups = new Set(offered.map((group) => group.key));
    const groups = form.getAll("groups").map(String);
    if (groups.some((group) => !knownGroups.has(group))) {
      throw new HttpError(400, t("invite.error.invalidGroups"));
    }

    const viewer = await joinThroughInvite(store, ctx.params.token, {
      name,
      email,
      follow: followFromKeys(groups, offered),
    });
    if (!viewer) throw new HttpError(410, t("invite.error.expired"));
    // They shouldn't have to wait for the mail server to get in.
    requestEmailVerification(store, viewer, mailOptions(ctx))
      .catch((error) => console.error("Confirmation mail failed:", error));

    // welcome=1 triggers the one-time welcome tour.
    const { cookie } = await startSession(store, viewer, "invite", ctx.req);
    return new Response(null, {
      status: 303,
      headers: { location: "/calendar/?welcome=1", "set-cookie": cookie },
    });
  },
});

export default define.page<typeof handlers>(({ data }) => (
  <>
    <title>{t("invite.pageTitle")}</title>
    <main class="grid min-h-screen place-items-center px-4 py-12">
      <section class="card w-full max-w-lg p-6 sm:p-8">
        <BrandMark />
        <p class="kicker mt-8">{t("invite.kicker")}</p>
        <h1 class="mt-2 text-2xl font-semibold tracking-tight">{t("invite.title")}</h1>
        <p class="mt-3 leading-relaxed text-ink-2">
          {data.newsletter ? t("invite.intro.newsletter") : t("invite.intro")}
        </p>
        <p class="mt-2 text-sm leading-relaxed text-ink-3">
          {t("invite.noPasswords")}
        </p>

        <form method="post" class="mt-8 grid gap-6">
          <label class="grid gap-2 font-medium">
            {t("invite.name")}
            <input
              name="name"
              required
              autofocus
              autocomplete="name"
              class="input"
              placeholder={t("invite.namePlaceholder")}
            />
          </label>

          <label class="grid gap-2 font-medium">
            {t("invite.email")}
            <input
              type="email"
              name="email"
              required
              autocomplete="email"
              class="input"
              placeholder={t("login.emailPlaceholder")}
            />
            <span class="text-sm font-normal text-ink-3">
              {data.newsletter ? t("invite.emailHint.newsletter") : t("invite.emailHint")}
            </span>
          </label>

          <fieldset>
            <legend class="font-medium">{t("invite.groups")}</legend>
            <p class="mt-1 text-sm leading-relaxed text-ink-3">
              {t("invite.groupsHint")}
            </p>
            <div class="mt-3">
              <GroupPicker
                groups={data.groups}
                members={data.members}
                // The whole family, unless they choose otherwise.
                selected={data.groups
                  .filter((group) => !isPersonalGroup(group))
                  .map((group) => group.key)}
              />
            </div>
          </fieldset>

          <button type="submit" class="btn btn-primary w-full">
            {t("invite.submit")}
          </button>
        </form>

        <p class="mt-6 text-center text-sm text-ink-3">
          {t("invite.footer.before")}{" "}
          <a href="/about" class="font-medium text-accent-2 underline underline-offset-2">
            {t("invite.footer.link")}
          </a>{" "}
          {t("invite.footer.after")}
        </p>
      </section>
    </main>
  </>
));
