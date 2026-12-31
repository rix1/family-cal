import type { RelativeInput } from "@/lib/people.ts";
import { formatPersonDate } from "@/lib/calendar/dates.ts";
import { searchPeople } from "@/lib/calendar/search.ts";
import { t } from "@/lib/i18n.ts";
import type { ViewPerson } from "@/lib/view_data.ts";
import { useRef } from "preact/hooks";

const SUGGESTIONS = 5;

/**
 * Pick relatives by name: type, then tap the right person, or add the name as
 * someone new. New people are only created when the form around it is saved.
 * The suggestions are ordinary buttons in the page, not a floating list.
 */
export function RelativesField(
  { id, legend, hint, label, value, max, people, query, onQuery, onChange, error }: {
    id: string;
    legend: string;
    hint?: string;
    /** What the search field asks for. */
    label: string;
    value: RelativeInput[];
    max: number;
    /** Whom to choose among. */
    people: ViewPerson[];
    query: string;
    onQuery: (query: string) => void;
    onChange: (value: RelativeInput[]) => void;
    error?: string | null;
  },
) {
  const box = useRef<HTMLFieldSetElement | null>(null);
  const name = query.trim();
  const matches = name
    ? searchPeople(people.map((person) => ({ ...person, notes: "" })), name)
      .filter((person) => !value.includes(person.id))
      .slice(0, SUGGESTIONS)
    : [];

  function change(next: RelativeInput[]) {
    onChange(next);
    onQuery("");
    // The button that was used is gone; keep the reader's place in the form.
    requestAnimationFrame(() => box.current?.focus({ preventScroll: true }));
  }
  const add = (relative: RelativeInput) => change([...value, relative]);

  return (
    <fieldset ref={box} tabIndex={-1} class="grid gap-2 outline-none">
      <legend class="mb-1.5 font-medium">{legend}</legend>
      {value.length > 0 && (
        <ul class="grid gap-2">
          {value.map((relative, index) => {
            const chosen = typeof relative === "string"
              ? people.find((person) => person.id === relative)?.name ?? ""
              : relative.name;
            return (
              <li
                key={typeof relative === "string" ? relative : `new-${index}`}
                class="flex items-center justify-between gap-3 rounded-lg bg-inset py-1.5 pl-3 pr-1.5"
              >
                <span class="min-w-0">
                  <span class="block font-medium">{chosen}</span>
                  {typeof relative !== "string" && (
                    <span class="block text-sm text-ink-2">{t("relatives.isNew")}</span>
                  )}
                </span>
                <button
                  type="button"
                  class="btn btn-ghost shrink-0"
                  aria-label={t("relatives.removeName", { name: chosen })}
                  onClick={() => change(value.filter((_, other) => other !== index))}
                >
                  {t("relatives.remove")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {value.length < max && (
        <>
          <label for={id} class="sr-only">{label}</label>
          <input
            id={id}
            value={query}
            placeholder={label}
            autocomplete="off"
            class="input"
            aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
            aria-invalid={error ? "true" : undefined}
            onInput={(event) => onQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !name) return;
              // Don't save the whole form halfway through a name.
              event.preventDefault();
              if (matches.length === 1) add(matches[0].id);
            }}
          />
          {name && (
            <ul class="grid gap-1 rounded-lg border border-line-2 p-1">
              {matches.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    class="block min-h-12 w-full rounded-md px-3 py-2 text-left hover:bg-inset"
                    onClick={() => add(person.id)}
                  >
                    <span class="block font-medium">{person.name}</span>
                    {person.date && (
                      <span class="block text-sm text-ink-2">
                        {t("relatives.born", { date: formatPersonDate(person.date) })}
                      </span>
                    )}
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  class="block min-h-12 w-full rounded-md px-3 py-2 text-left font-medium text-accent-2 hover:bg-inset"
                  onClick={() => add({ name })}
                >
                  {t("relatives.addNew", { name })}
                </button>
              </li>
            </ul>
          )}
          {error
            ? <p id={`${id}-error`} class="font-medium text-danger">{error}</p>
            : hint && <p id={`${id}-hint`} class="text-sm text-ink-2">{hint}</p>}
        </>
      )}
    </fieldset>
  );
}
