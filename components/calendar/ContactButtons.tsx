import { t } from "@/lib/i18n.ts";
import { canText } from "@/lib/phone.ts";

/** "Ring" and "Send melding", handed over to the phone's own apps. */
export function ContactButtons({ name, phone, class: cls = "btn-ghost" }: {
  name: string;
  phone: string;
  class?: string;
}) {
  return (
    <div class="flex flex-wrap gap-2">
      <a
        href={`tel:${phone}`}
        class={`btn flex-1 whitespace-nowrap ${cls}`}
        aria-label={t("contact.callName", { name })}
      >
        {t("contact.call")}
      </a>
      {canText(phone) && (
        <a
          href={`sms:${phone}`}
          class={`btn flex-1 whitespace-nowrap ${cls}`}
          aria-label={t("contact.textName", { name })}
        >
          {t("contact.text")}
        </a>
      )}
    </div>
  );
}
