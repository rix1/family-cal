import { type DateEntry, localizedMonthNames } from "@/lib/dates.ts";
import { dateLocale, t } from "@/lib/i18n.ts";
import { useState } from "preact/hooks";

interface Props {
  /** Unique on the page; the day input gets `<id>-day`, which is what to focus on an error. */
  id: string;
  legend: string;
  entry: DateEntry;
  onChange: (entry: DateEntry) => void;
  hint?: string;
  /** What is wrong with the date right now, in words, or null. */
  error: string | null;
  /** Show `error` even before the person has left the field (after a save attempt). */
  showError?: boolean;
}

/**
 * A date as three plain questions: day, month by name, year. No format to know
 * and no picker to scroll back 70 years in. The caller owns the entry and
 * checks it with `readDateEntry`; this decides when to show what's wrong, which
 * is not until someone moves on from all three parts.
 */
export function DateField(
  { id, legend, entry, onChange, hint, error, showError = false }: Props,
) {
  const [left, setLeft] = useState(false);
  const shownError = (left || showError) ? error : null;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const field = {
    // Browsers would offer the signed-in person's own birthday here.
    autocomplete: "off",
    "aria-invalid": shownError ? "true" as const : undefined,
    "aria-describedby": shownError ? errorId : undefined,
    class: `input min-w-0 ${shownError ? "input-invalid" : ""}`,
  };
  const label = "grid content-start gap-1 text-sm font-normal text-ink-2";

  return (
    <fieldset
      class="min-w-0"
      aria-describedby={hint ? hintId : undefined}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setLeft(true);
      }}
    >
      <legend class="font-medium">{legend}</legend>
      <div class="mt-1.5 grid grid-cols-[3.5rem_minmax(0,1fr)_5rem] gap-2">
        <label class={label}>
          {t("dateField.day")}
          <input
            {...field}
            id={`${id}-day`}
            type="text"
            inputMode="numeric"
            maxLength={2}
            value={entry.day}
            onInput={(event) => onChange({ ...entry, day: event.currentTarget.value })}
          />
        </label>
        <label class={label}>
          {t("dateField.month")}
          <select
            {...field}
            value={entry.month}
            onChange={(event) => onChange({ ...entry, month: event.currentTarget.value })}
          >
            <option value="">{t("dateField.monthPlaceholder")}</option>
            {localizedMonthNames(dateLocale()).map((name, index) => (
              <option
                key={name}
                value={String(index + 1)}
                selected={entry.month === String(index + 1)}
              >
                {name}
              </option>
            ))}
          </select>
        </label>
        <label class={label}>
          {t("dateField.year")}
          <input
            {...field}
            type="text"
            inputMode="numeric"
            maxLength={4}
            value={entry.year}
            onInput={(event) => onChange({ ...entry, year: event.currentTarget.value })}
          />
        </label>
      </div>
      {hint && <p id={hintId} class="mt-1.5 text-sm text-ink-3">{hint}</p>}
      {shownError && (
        <p id={errorId} role="alert" class="mt-1.5 font-medium text-danger">
          {shownError}
        </p>
      )}
    </fieldset>
  );
}
