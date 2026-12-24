import { t } from "@/lib/i18n.ts";
import { useEffect, useRef } from "preact/hooks";

/** Asked when a form with something in it is about to be closed. */
export function UnsavedQuestion({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const stay = useRef<HTMLButtonElement | null>(null);
  useEffect(() => stay.current?.focus(), []);
  return (
    <div
      role="alertdialog"
      aria-labelledby="unsaved-question"
      class="sticky top-0 z-30 mt-4 rounded-lg border border-line-2 bg-surface p-4 shadow-pop"
    >
      <p id="unsaved-question" class="font-medium">{t("unsaved.question")}</p>
      <div class="mt-3 flex flex-wrap gap-2">
        <button ref={stay} type="button" class="btn btn-primary flex-1" onClick={onStay}>
          {t("unsaved.stay")}
        </button>
        <button type="button" class="btn btn-ghost flex-1" onClick={onLeave}>
          {t("unsaved.leave")}
        </button>
      </div>
    </div>
  );
}
