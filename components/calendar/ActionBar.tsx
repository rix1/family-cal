import { t } from "@/lib/i18n.ts";
import { ArrowUpIcon, PlusIcon } from "@/components/calendar/icons.tsx";
import { useEffect, useState } from "preact/hooks";

/**
 * Phones: a bar along the bottom edge, in thumb reach, with "Legg til" and the
 * way back up to today. It has a background of its own, and the page reserves
 * its height, so it never hides the end of the list. From `sm` up "Legg til"
 * lives in the header, and only "I dag" floats here once you have scrolled away.
 */
export function ActionBar({ onAdd, onToday }: { onAdd?: () => void; onToday: () => void }) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const onScroll = () => setAway(globalThis.scrollY > globalThis.innerHeight);
    globalThis.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => globalThis.removeEventListener("scroll", onScroll);
  }, []);
  if (!away && !onAdd) return null;
  return (
    <div class="action-bar">
      {away && (
        <button type="button" onClick={onToday} class="btn btn-ghost min-h-12 sm:shadow-pop">
          <ArrowUpIcon /> {t("calendar.today")}
        </button>
      )}
      {onAdd && (
        <button type="button" onClick={onAdd} class="btn btn-primary min-h-12 flex-1 sm:hidden">
          <PlusIcon class="size-5" /> {t("calendar.add")}
        </button>
      )}
    </div>
  );
}
