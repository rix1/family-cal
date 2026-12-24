import { localizedMonthNames, splitDate } from "@/lib/dates.ts";
import { groupDotClass } from "@/lib/group_colors.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import type { ViewGroup, ViewPerson } from "@/lib/view_data.ts";
import { relativeLabel } from "@/lib/calendar/dates.ts";
import { ageOn, milestone } from "@/lib/calendar/people.ts";
import { SparkIcon, TypeIcon } from "@/components/calendar/icons.tsx";

/** Day over short month, like a page from a tear-off calendar. */
export function DateTile({ dateKey, class: cls }: { dateKey: string; class: string }) {
  const month = localizedMonthNames(dateLocale(), "short")[Number(dateKey.slice(5, 7)) - 1];
  return (
    <time
      dateTime={dateKey}
      class={`grid min-h-13 w-13 shrink-0 content-center rounded-lg py-1 text-center tabular-nums ${cls}`}
    >
      <span class="block text-lg font-semibold leading-5">{Number(dateKey.slice(8, 10))}</span>{" "}
      <span class="block text-sm font-medium leading-4">{month.replace(".", "")}</span>
    </time>
  );
}

/** "Fyller 43 år på lørdag", or the same without an age when the year is unknown. */
export function birthdayText(person: ViewPerson, dateKey: string, todayKey: string): string {
  const age = ageOn(person, Number(dateKey.slice(0, 4)));
  const past = dateKey < todayKey;
  const params = { when: relativeLabel(dateKey, todayKey) };
  if (!age) return t(past ? "calendar.row.hadBirthday" : "calendar.row.hasBirthday", params);
  return t(past ? "calendar.row.turned" : "calendar.row.turns", { ...params, age });
}

function rowText(person: ViewPerson, dateKey: string | null, todayKey: string): string {
  if (person.died) {
    const born = splitDate(person.date)?.year;
    const year = splitDate(person.died)?.year;
    if (!year) return t("calendar.type.memorial");
    return born ? `${born}–${year}` : t("calendar.row.died", { year });
  }
  return dateKey ? birthdayText(person, dateKey, todayKey) : t("calendar.row.noDate");
}

/**
 * One person with their birthday in plain words; the whole row opens them.
 * `now` marks the very next birthday, and `group` adds the family branch where
 * people from all of them are listed together.
 */
export function PersonRow({ person, dateKey, todayKey, now = false, group, onOpen }: {
  person: ViewPerson;
  /** The birthday the row is about, or null when it is unknown. */
  dateKey: string | null;
  todayKey: string;
  now?: boolean;
  group?: ViewGroup;
  onOpen: (person: ViewPerson) => void;
}) {
  const upcoming = Boolean(dateKey) && dateKey! >= todayKey && !person.died;
  const flare = upcoming && milestone(ageOn(person, Number(dateKey!.slice(0, 4))));
  const tile = flare ? "bg-gold-soft text-gold" : now ? "bg-surface text-accent-2" : "bg-inset";
  return (
    <button
      type="button"
      onClick={() => onOpen(person)}
      class={`flex w-full items-center gap-3.5 rounded-lg px-2.5 py-2 text-left ${
        now ? "bg-accent-soft" : "hover:bg-inset/60"
      }`}
    >
      {dateKey && !person.died ? <DateTile dateKey={dateKey} class={tile} /> : (
        <span
          class="grid min-h-13 w-13 shrink-0 place-items-center rounded-lg bg-inset text-ink-2"
          aria-hidden="true"
        >
          {person.died
            ? <TypeIcon type="memorial" class="size-5" />
            : <span class="text-lg font-semibold">?</span>}
        </span>
      )}
      <span class="min-w-0 flex-1">
        <span class="block font-semibold leading-snug">{person.name}</span>
        <span class={`mt-0.5 block leading-snug ${now ? "text-accent-2" : "text-ink-2"}`}>
          {rowText(person, dateKey, todayKey)}
          {flare && <SparkIcon class="ml-1.5 inline size-4 align-[-0.15em] text-gold" />}
        </span>
        {group && (
          <span class="mt-0.5 flex items-center gap-1.5 text-sm text-ink-3">
            <span
              class={`size-2 shrink-0 rounded-full ${groupDotClass(group.color)}`}
              aria-hidden="true"
            />
            {group.label}
          </span>
        )}
      </span>
    </button>
  );
}
