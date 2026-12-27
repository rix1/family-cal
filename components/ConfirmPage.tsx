import { CardPage } from "@/components/CardPage.tsx";
import { PendingSubmit } from "@/islands/PendingSubmit.tsx";
import { SubmitAtOnce } from "@/islands/SubmitAtOnce.tsx";
import { t } from "@/lib/i18n.ts";

/**
 * One question with one large button that posts back to the same address. Links
 * that do something open here first, because mail scanners and chat previews
 * open links too.
 */
export function ConfirmPage(
  { title, body, notice, footnote, button, href, action, atOnce, fields = {} }: {
    title: string;
    body: string;
    /** Something to know before pressing the button, set apart from the rest. */
    notice?: string;
    footnote?: string;
    button: string;
    /** Make the button a plain link instead, once there is nothing left to confirm. */
    href?: string;
    /** Post somewhere else, with these fields. */
    action?: string;
    /** Opening the page is answer enough: the button presses itself. */
    atOnce?: boolean;
    fields?: Record<string, string>;
  },
) {
  return (
    <CardPage title={title}>
      <p class="mt-3 leading-relaxed text-ink-2">{body}</p>
      {notice && (
        <p class="mt-4 rounded-lg bg-gold-soft px-4 py-3 leading-relaxed text-gold">{notice}</p>
      )}
      {href
        ? <a href={href} class="btn btn-primary btn-lg mt-6 w-full">{button}</a>
        : (
          <form method="post" action={action} class="mt-6">
            {Object.entries(fields).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            {atOnce && <SubmitAtOnce />}
            <PendingSubmit
              label={button}
              pendingLabel={t("common.wait")}
              class="btn btn-primary btn-lg w-full"
            />
          </form>
        )}
      {footnote && <p class="mt-4 text-sm leading-relaxed text-ink-3">{footnote}</p>}
    </CardPage>
  );
}
