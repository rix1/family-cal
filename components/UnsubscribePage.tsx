import { CardPage } from "@/components/CardPage.tsx";
import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import type { Flag } from "@/lib/flags.ts";
import { t } from "@/lib/i18n.ts";

/** Where the link at the end of a mail leads. Nothing happens until the button is pressed. */
export function UnsubscribePage({ from, done }: { from: Flag; done: boolean }) {
  const title = t(`${from}.unsubscribe.title`);
  if (!done) {
    // It posts back to this address, signature included.
    const ask = t(`${from}.unsubscribe.ask`);
    return <ConfirmPage title={title} body={ask} button={t("unsubscribe.button")} />;
  }
  return (
    <CardPage title={title}>
      <p role="status" class="mt-3 leading-relaxed">{t(`${from}.unsubscribe.done`)}</p>
      <p class="mt-3 leading-relaxed text-ink-2">
        {t("unsubscribe.again")}{" "}
        <a href="/profile/" class="font-medium text-accent-2 underline underline-offset-2">
          {t("unsubscribe.profile")}
        </a>.
      </p>
    </CardPage>
  );
}
