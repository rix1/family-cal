import { CardPage } from "@/components/CardPage.tsx";
import { TextField } from "@/components/TextField.tsx";
import { PendingSubmit } from "@/islands/PendingSubmit.tsx";
import { getStore } from "@/lib/db.ts";
import { normalizeEmail } from "@/lib/email.ts";
import { featureEnabled } from "@/lib/flags.ts";
import { t } from "@/lib/i18n.ts";
import { mailOptions, requestEmailVerification } from "@/lib/login.ts";
import { joinThroughInvite } from "@/lib/members.ts";
import { type Invite, inviteIsActive, type Viewer } from "@/lib/model.ts";
import { Once } from "@/lib/once.ts";
import { ValidationError } from "@/lib/people.ts";
import { clientKey, RateLimiter } from "@/lib/rate_limit.ts";
import { HOME } from "@/lib/return_path.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer, startSession } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

// Bound abuse of this unauthenticated endpoint: at most 50 signups per client
// per 10 minutes (comfortably above a real family). The per-invite signup limit
// caps the total separately.
const signupLimiter = new RateLimiter({ windowMs: 10 * 60_000, max: 50 });

// The same form sent twice is one person joining, not two.
const joined = new Once<Viewer>({ keepMs: 10 * 60_000 });

/** What someone typed, kept when there is something to correct. */
interface Typed {
  name: string;
  email: string;
}

/** What to correct, in words, by where it is shown. */
interface Mistakes {
  name?: string;
  email?: string;
  /** Not about any one field. */
  form?: string;
}

/** The page for an invitation nobody can join through: what is wrong, and whom to ask. */
function closedInvite(invite: Invite | null) {
  return invite
    ? page({ closed: t("invite.error.expired") }, { status: 410 })
    : page({ closed: t("invite.error.notFound") }, { status: 404 });
}

/** Everything the form shows, with what was typed and what is wrong with it. */
async function formData(
  req: Request,
  store: Store,
  { formId = crypto.randomUUID(), typed, mistakes = {} }: {
    formId?: string;
    typed?: Typed;
    mistakes?: Mistakes;
  } = {},
) {
  return {
    formId,
    newsletter: await featureEnabled(store, "newsletter", null),
    signedInAs: (await sessionViewer(req, store))?.name ?? null,
    typed: typed ?? { name: "", email: "" },
    mistakes,
  };
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const invite = await store.getInvite(ctx.params.token);
    if (!invite || !inviteIsActive(invite)) return closedInvite(invite);
    return page(await formData(ctx.req, store));
  },
  async POST(ctx) {
    const allowed = signupLimiter.check(clientKey(ctx.req, ctx.info)).allowed;
    const store = await getStore();
    const invite = await store.getInvite(ctx.params.token);
    const form = await ctx.req.formData();
    const formId = String(form.get("form") ?? "") || crypto.randomUUID();
    // Everything in it, so that a changed answer is a new answer and not a repeat.
    const sent = JSON.stringify([ctx.params.token, formId, ...[...form].map(String)]);
    // Before anything else: the invitation may have been good for one person only.
    const already = await joined.earlier(sent)?.catch(() => null);
    if (already) return await welcomeIn(store, already, ctx.req);
    if (!invite || !inviteIsActive(invite)) return closedInvite(invite);
    const typed: Typed = {
      name: String(form.get("name") ?? "").trim(),
      email: String(form.get("email") ?? "").trim(),
    };

    const mistakes: Mistakes = {};
    if (!allowed) mistakes.form = t("invite.error.rateLimited");
    if (!typed.name) mistakes.name = t("invite.error.nameRequired");
    // Optional, and a couple may share one.
    if (typed.email) {
      try {
        normalizeEmail(typed.email);
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        mistakes.email = t("invite.error.invalidEmail");
      }
    }
    if (Object.keys(mistakes).length) {
      return page(await formData(ctx.req, store, { formId, typed, mistakes }), {
        status: allowed ? 400 : 429,
      });
    }

    const viewer = await joined.run(sent, async () => {
      const viewer = await joinThroughInvite(store, ctx.params.token, {
        name: typed.name,
        email: typed.email,
        // The whole family. The profile is where to choose otherwise.
        follow: "all",
      });
      if (!viewer) return null;
      // They shouldn't have to wait for the mail server to get in.
      requestEmailVerification(store, viewer, mailOptions(ctx))
        .catch((error) => console.error("Confirmation mail failed:", error));
      return viewer;
    });
    return viewer ? await welcomeIn(store, viewer, ctx.req) : closedInvite(invite);
  },
});

/** Sign in someone who just joined, and send them on. */
async function welcomeIn(store: Store, viewer: Viewer, req: Request): Promise<Response> {
  const { cookie } = await startSession(store, viewer, "invite", req);
  // Without an email there is no obvious way back in, so that comes first.
  const location = viewer.email ? HOME : "/login/passkey";
  return new Response(null, { status: 303, headers: { location, "set-cookie": cookie } });
}

export default define.page<typeof handlers>(({ data }) => {
  if ("closed" in data) {
    return (
      <CardPage title={t("invite.closed.title")}>
        <p class="mt-3 leading-relaxed text-ink-2">{data.closed}</p>
        <a href="/login" class="btn btn-ghost mt-6 w-full">{t("invite.signIn")}</a>
      </CardPage>
    );
  }
  const { typed, mistakes } = data;
  return (
    <CardPage title={t("invite.title")}>
      {data.signedInAs && (
        <div class="mt-4 grid gap-3 rounded-lg bg-accent-soft px-4 py-3 text-accent-2">
          <p class="leading-relaxed">{t("invite.alreadyIn", { name: data.signedInAs })}</p>
          <a href="/calendar/" class="btn btn-primary justify-self-start">
            {t("invite.openCalendar")}
          </a>
        </div>
      )}
      <p class="mt-3 leading-relaxed text-ink-2">
        {data.newsletter ? t("invite.intro.newsletter") : t("invite.intro")}
      </p>

      {/* Checked by the server, so mistakes are explained in our words. */}
      <form method="post" noValidate class="mt-6 grid gap-6">
        <input type="hidden" name="form" value={data.formId} />
        <TextField
          name="name"
          label={t("invite.name")}
          hint={t("invite.nameHint")}
          value={typed.name}
          error={mistakes.name}
          focus={Boolean(mistakes.name)}
          autocomplete="name"
          required
        />
        <TextField
          name="email"
          type="email"
          label={t("invite.email")}
          hint={data.newsletter ? t("invite.emailHint.newsletter") : t("invite.emailHint")}
          value={typed.email}
          error={mistakes.email}
          focus={Boolean(mistakes.email) && !mistakes.name}
          autocomplete="email"
        />

        {mistakes.form && <p role="alert" class="text-danger">{mistakes.form}</p>}
        <PendingSubmit
          label={t("invite.submit")}
          pendingLabel={t("common.wait")}
          class="btn btn-primary btn-lg w-full"
        />
      </form>

      <p class="mt-5 text-sm leading-relaxed text-ink-3">{t("invite.noPasswords")}</p>
      <div class="mt-3 flex flex-wrap gap-x-6 border-t border-line pt-2 text-sm font-medium text-accent-2">
        <a href="/login" class="flex min-h-11 items-center underline underline-offset-2">
          {t("invite.signIn")}
        </a>
        <a href="/about" class="flex min-h-11 items-center underline underline-offset-2">
          {t("invite.readMore")}
        </a>
      </div>
    </CardPage>
  );
});
