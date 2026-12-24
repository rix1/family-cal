import { CardPage } from "@/components/CardPage.tsx";
import { TextField } from "@/components/TextField.tsx";
import { PasskeyButton } from "@/islands/PasskeyButton.tsx";
import { PendingSubmit } from "@/islands/PendingSubmit.tsx";
import { t } from "@/lib/i18n.ts";
import { signInUrl } from "@/lib/return_path.ts";

export interface SignInPageProps {
  /** `sent` after asking for a link; `email` and `personal` when a link of that kind is dead. */
  state: "start" | "sent" | "email" | "personal";
  /** Where they were going, already checked. */
  next: string | null;
  email?: string;
  /** What is wrong with the address, or with asking just now. */
  emailError?: string;
  error?: string;
}

/**
 * Every way back in. It never says whether an address is registered: `sent`
 * looks the same for any address that could be one.
 */
export function SignInPage({ state, next, email, emailError, error }: SignInPageProps) {
  if (state === "sent") {
    return (
      <CardPage title={t("login.sent.title")}>
        <p class="mt-3 leading-relaxed text-ink-2">
          {t("login.sent.body", { email: email ?? "" })}
        </p>
        <p class="mt-3 leading-relaxed text-ink-2">{t("login.sent.note")}</p>
        <a href={signInUrl(next)} class="btn btn-ghost mt-6 w-full">{t("login.sent.again")}</a>
        <Help />
      </CardPage>
    );
  }
  return (
    <CardPage title={state === "start" ? t("login.title") : t("login.dead.title")}>
      <p class="mt-3 leading-relaxed text-ink-2">
        {state !== "start"
          ? t(`login.dead.${state}`)
          : next
          ? t("login.bodyNext")
          : t("login.body")}
      </p>
      {/* Checked by the server, so mistakes are explained in our words. */}
      <form method="post" action={signInUrl(next)} noValidate class="mt-6 grid gap-4">
        <TextField
          name="email"
          type="email"
          label={t("login.email")}
          value={email}
          error={emailError}
          focus={Boolean(emailError)}
          autocomplete="email"
          required
        />
        {error && <p role="alert" class="text-danger">{error}</p>}
        <PendingSubmit
          label={t("login.submit")}
          pendingLabel={t("login.sending")}
          class="btn btn-primary btn-lg w-full"
        />
      </form>
      <PasskeyButton
        mode="login"
        class="btn btn-ghost mt-3 w-full"
        next={next ?? undefined}
        whenUnsupported="hide"
      />
      <Help />
    </CardPage>
  );
}

function Help() {
  return (
    <div class="mt-6 border-t border-line pt-2">
      {["noEmail", "noMail", "badLink"].map((topic) => (
        <details key={topic} class="border-b border-line last:border-0">
          <summary class="cursor-pointer py-3 font-medium text-accent-2">
            {t(`login.help.${topic}.q`)}
          </summary>
          <p class="pb-4 leading-relaxed text-ink-2">{t(`login.help.${topic}.a`)}</p>
        </details>
      ))}
      <p class="pt-3 text-sm leading-relaxed text-ink-3">
        {t("login.footer.before")}{" "}
        <a href="/about" class="font-medium text-accent-2 underline underline-offset-2">
          {t("login.footer.link")}
        </a>.
      </p>
    </div>
  );
}
