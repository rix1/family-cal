import { t } from "@/lib/i18n.ts";
import { readableNotes, splitMentions } from "@/lib/mentions.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import type { ComponentChildren } from "preact";
import { formatPersonDate } from "@/lib/calendar/dates.ts";

/**
 * Human-readable date in a semantic <time>, keeping the machine value
 * in the datetime attribute.
 * `children` lets callers supply their own inner markup (e.g. the timeline's
 * stacked day number + weekday).
 */
export function PersonDate({ value, class: cls, children }: {
  value: string | null | undefined;
  class?: string;
  children?: ComponentChildren;
}) {
  if (!value || value === "Unknown") return <>{children ?? t("common.unknown")}</>;
  return (
    <time dateTime={value} class={cls}>
      {children ?? formatPersonDate(value)}
    </time>
  );
}

/** Notes flattened to one plain-text line: @-mentions become bare names. */
export function plainNotes(text: string, personLookup: Map<string, ViewPerson>): string {
  return readableNotes(text, (id) => personLookup.get(id)?.name, t("common.unknown"))
    .replace(/\s+/g, " ")
    .trim();
}

/** Notes text with @-mentions of known people turned into open-person links. */
export function LinkedNotes({ text, personLookup, onOpenPerson }: {
  text: string;
  /** Roster keyed by lowercased person id, for resolving @-mentions. */
  personLookup: Map<string, ViewPerson>;
  onOpenPerson: (person: ViewPerson) => void;
}) {
  return (
    <>
      {splitMentions(text).map((part) => {
        const person = part.id && personLookup.get(part.id);
        if (!person) return readableNotes(part.text, () => undefined, t("common.unknown"));
        return (
          <button
            type="button"
            class="font-medium text-accent-2 underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
            onClick={() => onOpenPerson(person)}
          >
            @{person.name}
          </button>
        );
      })}
    </>
  );
}
