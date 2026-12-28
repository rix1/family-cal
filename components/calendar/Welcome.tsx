import { t } from "@/lib/i18n.ts";

/**
 * A short hello at the top of the calendar for someone who just joined: that
 * they can add and correct, and the one thing worth setting up now. It is in
 * nobody's way, so it stays until they close it, also if they follow the link.
 */
export function Welcome({ viewerName, onClose }: { viewerName: string; onClose: () => void }) {
  return (
    <section class="mb-6 rounded-xl bg-accent-soft p-4 sm:p-5" aria-labelledby="welcome-title">
      <p id="welcome-title" class="text-lg font-semibold">
        {t("welcome.title", { name: viewerName.split(" ")[0] || viewerName })}
      </p>
      <p class="mt-1 leading-relaxed text-ink-2">
        {t("welcome.body", { add: t("calendar.add") })}
      </p>
      <p class="mt-2 leading-relaxed text-ink-2">{t("welcome.subscribe.body")}</p>
      <div class="mt-3 flex flex-wrap gap-2">
        <a href="/profile/calendar" class="btn btn-primary">{t("welcome.subscribe")}</a>
        <button type="button" class="btn btn-ghost" onClick={onClose}>{t("common.close")}</button>
      </div>
    </section>
  );
}
