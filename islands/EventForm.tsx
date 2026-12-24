import { activeMention, insertMention, type MentionMatch } from "@/lib/mentions.ts";
import { DeleteButton } from "@/components/calendar/DeleteButton.tsx";
import { DateField } from "@/components/DateField.tsx";
import { sendJson } from "@/components/send_json.tsx";
import { type DateEntry, osloTodayKey, readDateEntry, toDateEntry } from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import { EVENT_KINDS, type FamilyEvent } from "@/lib/model.ts";
import { eventToView, type ViewEvent, type ViewGroup, type ViewPerson } from "@/lib/view_data.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

interface EventDraft {
  kind: string;
  title: string;
  date: DateEntry;
  groups: string[];
  notes: string;
}

interface MentionMenu {
  match: MentionMatch;
  activeIndex: number;
}

interface Props {
  /** The event being edited, or null to add a new one. */
  event: ViewEvent | null;
  groups: Record<string, ViewGroup>;
  /** The branches the viewer follows, which are the ones they can take an event out of. */
  followed: string[];
  /** People list, for @-mention suggestions. */
  people: ViewPerson[];
  /** Editor API endpoint (`/api/events`). */
  saveUrl: string;
  onSaved: (saved: EventSaved) => void;
  onDeleted: (deleted: EventSaved) => void;
  onCancel: () => void;
  /** Something was filled in or changed, which closing the form would lose. */
  onEdited: () => void;
}

/** What a save or a deletion resulted in. `change` undoes it; null when nothing was different. */
export interface EventSaved {
  event: ViewEvent;
  change: number | null;
}

/**
 * Add or edit a family event (wedding, baptism, ...) from the calendar. Shell-less, so
 * the calendar swaps it into its detail slide-over in place — the same pattern
 * as `PersonForm`. `event === null` adds via PUT; otherwise it edits via PATCH.
 */
export function EventForm(
  { event, groups, followed, people, saveUrl, onSaved, onDeleted, onCancel, onEdited }: Props,
) {
  const [draft, setDraft] = useState<EventDraft>(() => ({
    kind: event?.kind ?? EVENT_KINDS[0],
    title: event?.title ?? "",
    date: toDateEntry(event?.date),
    groups: event?.groups ?? [],
    notes: event?.notes ?? "",
  }));
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ComponentChildren>("");
  const [triedSaving, setTriedSaving] = useState(false);
  const titleInput = useRef<HTMLInputElement | null>(null);
  const notesInput = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    titleInput.current?.focus();
  }, []);

  /** A branch the event is in already, and the viewer has no say over. */
  const isFixed = (key: string) =>
    event !== null && event.groups.includes(key) && !followed.includes(key);

  function toggleGroup(group: string) {
    setDraft((current) => ({
      ...current,
      groups: current.groups.includes(group)
        ? current.groups.filter((key) => key !== group)
        : [...current.groups, group],
    }));
  }

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) onEdited();
    opened.current = true;
  }, [draft]);

  function updateMenu(input: HTMLTextAreaElement) {
    const match = activeMention(input.value, input.selectionStart ?? input.value.length);
    setMenu(match ? { match, activeIndex: 0 } : null);
  }

  function suggestions(current: MentionMenu) {
    const query = current.match.query;
    return people
      .filter((p) => p.id.toLowerCase().includes(query) || p.name.toLowerCase().includes(query))
      .slice(0, 6);
  }

  function choose(p: ViewPerson) {
    if (!menu) return;
    const result = insertMention(draft.notes, menu.match, p.id);
    setDraft((current) => ({ ...current, notes: result.text }));
    setMenu(null);
    requestAnimationFrame(() => {
      notesInput.current?.focus();
      notesInput.current?.setSelectionRange(result.cursor, result.cursor);
    });
  }

  // The server checks the same rules again (`normalizeEvent`).
  const date = readDateEntry(draft.date, "event", osloTodayKey());
  const dateProblem = date.problem ?? (date.value ? null : "required");
  const dateError = dateProblem ? t(`validation.date.${dateProblem}`) : null;

  async function save() {
    setTriedSaving(true);
    setError("");
    if (!draft.title.trim()) return setError(t("validation.titleRequired"));
    if (dateError) {
      document.getElementById("event-form-date-day")?.focus();
      return;
    }
    if (!draft.groups.length) return setError(t("validation.branchRequired"));

    const entered = {
      kind: draft.kind,
      title: draft.title,
      date: date.value,
      groups: draft.groups,
      notes: draft.notes,
    };
    if (!event) return await submit("PUT", { event: entered });
    // Only what was changed here, so what others changed meanwhile stays.
    const changed = Object.fromEntries(
      Object.entries(entered).filter(([field, value]) =>
        String(value) !== String(event[field as keyof typeof entered])
      ),
    );
    await submit("PATCH", { id: event.id, event: changed });
  }

  async function submit(method: "PUT" | "PATCH", body: unknown) {
    setSaving(true);
    const sent = await sendJson<{ event: FamilyEvent; change: number | null }>(
      saveUrl,
      method,
      body,
    );
    setSaving(false);
    if (!sent.answer) return setError(sent.error);
    onSaved({ event: eventToView(sent.answer.event), change: sent.answer.change });
  }

  async function remove() {
    setError("");
    setSaving(true);
    const sent = await sendJson<{ change: number }>(saveUrl, "DELETE", { id: event!.id }, {
      nothingTyped: true,
    });
    setSaving(false);
    if (!sent.answer) return setError(sent.error);
    onDeleted({ event: event!, change: sent.answer.change });
  }

  return (
    <form
      class="mt-6 grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <label class="grid gap-1.5 font-medium">
        {t("eventForm.kind")}
        <select
          value={draft.kind}
          onChange={(event) => setDraft({ ...draft, kind: event.currentTarget.value })}
          class="input"
        >
          {EVENT_KINDS.map((kind) => (
            <option key={kind} value={kind}>{t(`eventKind.${kind}`)}</option>
          ))}
        </select>
      </label>
      <label class="grid gap-1.5 font-medium">
        {t("eventForm.title")}
        <input
          ref={titleInput}
          value={draft.title}
          onInput={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
          class="input"
          placeholder="Bryllupsdag"
        />
      </label>
      <DateField
        id="event-form-date"
        legend={t("eventForm.date")}
        entry={draft.date}
        onChange={(entry) => setDraft({ ...draft, date: entry })}
        hint={t("eventForm.dateHint")}
        error={dateError}
        showError={triedSaving}
      />
      <fieldset>
        <legend class="font-medium">{t("eventForm.groups")}</legend>
        <p class="mt-1 text-sm text-ink-3">{t("eventForm.groupsHint")}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          {
            /* Branches only: events are shared family milestones; personal
              lists are people-only (docs/personal-groups.md). */
          }
          {Object.entries(groups)
            .filter(([, group]) => group.kind !== "personal")
            .map(([key, group]) => (
              <button
                key={key}
                type="button"
                class="chip"
                aria-pressed={draft.groups.includes(key)}
                disabled={isFixed(key)}
                onClick={() => toggleGroup(key)}
              >
                {group.label}
              </button>
            ))}
        </div>
        {event?.groups.some(isFixed) && (
          <p class="mt-2 text-sm text-ink-2">{t("eventForm.groupsFixed")}</p>
        )}
      </fieldset>
      <div class="relative grid gap-1.5 font-medium">
        <label for="event-form-notes">{t("common.notes")}</label>
        <textarea
          id="event-form-notes"
          ref={notesInput}
          value={draft.notes}
          onInput={(event) => {
            setDraft({ ...draft, notes: event.currentTarget.value });
            updateMenu(event.currentTarget);
          }}
          onClick={(event) => updateMenu(event.currentTarget)}
          onKeyDown={(event) => {
            if (!menu) return;
            const options = suggestions(menu);
            if (!options.length) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const direction = event.key === "ArrowDown" ? 1 : -1;
              setMenu({
                ...menu,
                activeIndex: (menu.activeIndex + direction + options.length) % options.length,
              });
            } else if (event.key === "Enter") {
              event.preventDefault();
              choose(options[menu.activeIndex]);
            } else if (event.key === "Escape") {
              event.stopPropagation(); // the sheet around the form listens too
              setMenu(null);
            }
          }}
          onBlur={() => setTimeout(() => setMenu(null), 120)}
          rows={3}
          class="input resize-y leading-6"
          placeholder={t("common.notesPlaceholder")}
        />
        {menu && suggestions(menu).length > 0 && (
          <div class="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-line bg-surface shadow-pop">
            {suggestions(menu).map((p, index) => (
              <button
                key={p.id}
                type="button"
                tabIndex={-1} // the list goes away when Tab leaves the field
                class={`flex w-full items-center justify-between gap-3 min-h-11 px-3 py-2 text-left ${
                  index === menu.activeIndex ? "bg-accent-soft text-accent-2" : "hover:bg-inset"
                }`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(p)}
              >
                <span class="font-medium">{p.name}</span>
                <span class="font-mono text-sm text-ink-3">@{p.id}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" class="rounded-lg bg-danger-soft px-3 py-2 font-medium text-danger">
          {error}
        </p>
      )}
      <div class="grid grid-cols-2 gap-2">
        <button type="button" class="btn btn-ghost" onClick={onCancel}>
          {t("common.cancel")}
        </button>
        <button type="submit" class="btn btn-primary" disabled={saving}>
          {saving
            ? t("common.saving")
            : event
            ? t("personForm.saveChanges")
            : t("eventForm.submit")}
        </button>
      </div>
      {event && (
        <DeleteButton
          label={t("eventForm.delete")}
          name={event.title}
          disabled={saving}
          onDelete={remove}
        />
      )}
    </form>
  );
}
