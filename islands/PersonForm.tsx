import { NEW_BRANCH_PREFIX, PERSONAL_AFFILIATION } from "@/lib/groups.ts";
import { activeMention, insertMention, type MentionMatch } from "@/lib/mentions.ts";
import { DeleteButton } from "@/components/calendar/DeleteButton.tsx";
import { DateField } from "@/components/DateField.tsx";
import { PhotoField } from "@/components/PhotoField.tsx";
import { isNorwegian, normalizePhone, readablePhone } from "@/lib/phone.ts";
import { photoUrl } from "@/lib/photos.ts";
import { RelativesField } from "@/components/RelativesField.tsx";
import { toViewPerson } from "@/lib/calendar/people.ts";
import type { RelativeInput } from "@/lib/people.ts";
import { MAX_PARENTS, MAX_PARTNERS } from "@/lib/relations.ts";
import { sendJson } from "@/components/send_json.tsx";
import {
  type DateEntry,
  diedBeforeBorn,
  osloTodayKey,
  readDateEntry,
  toDateEntry,
} from "@/lib/dates.ts";
import { t } from "@/lib/i18n.ts";
import type { Person } from "@/lib/model.ts";
import type { ViewGroup, ViewPerson } from "@/lib/view_data.ts";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

interface PersonDraft {
  name: string;
  born: DateEntry;
  died: DateEntry;
  affiliation: string;
  notes: string;
  phone: string;
  /** A new photo, null to remove it, or undefined to leave it as it is. */
  photo?: string | null;
  parents: RelativeInput[];
  partners: RelativeInput[];
}

interface MentionMenu {
  match: MentionMatch;
  activeIndex: number;
}

/** A group the save created (or resolved to) that the client didn't know. */
export interface SavedGroup extends ViewGroup {
  key: string;
}

interface Props {
  /** The person being edited, or null to add a new one. */
  person: ViewPerson | null;
  groups: Record<string, ViewGroup>;
  /** The viewer's own list key, or null until its first use creates it. */
  personalKey: string | null;
  /** People list, for @-mention suggestions. */
  people: ViewPerson[];
  /** Editor API endpoint (`/api/people`). */
  saveUrl: string;
  onSaved: (saved: PersonSaved) => void;
  onDeleted: (deleted: PersonSaved) => void;
  onCancel: () => void;
  /** Something was filled in or changed, which closing the form would lose. */
  onEdited: () => void;
}

interface AffiliationOption {
  value: string;
  label: string;
  /** "branch" files under a family branch; "personal" under the viewer's own list; "new" creates a branch. */
  kind: "branch" | "personal" | "new";
}

/** What a save or a deletion resulted in. `change` undoes it; null when nothing was different. */
export interface PersonSaved {
  person: ViewPerson;
  /** Everyone the viewer sees afterwards, since relatives may have changed too. */
  people: ViewPerson[];
  change: number | null;
  /** A group the page didn't know. */
  group?: SavedGroup;
}

/**
 * The add/edit person form with the shared `@person` note mentions. No sheet
 * shell of its own, so it can sit inside any container (the calendar reuses its
 * detail slide-over, swapping this in place — no extra slide animation).
 * `person === null` adds via PUT; otherwise it edits via PATCH.
 */
export function PersonForm(
  { person, groups, personalKey, people, saveUrl, onSaved, onDeleted, onCancel, onEdited }: Props,
) {
  const editing = Boolean(person);
  const branchKeys = Object.entries(groups)
    .filter(([, group]) => group.kind !== "personal")
    .map(([key]) => key);
  // Their relatives as they are now; someone else's save may have changed them.
  const before = people.find((other) => other.id === person?.id);
  const [draft, setDraft] = useState<PersonDraft>(() => ({
    name: person?.name ?? "",
    born: toDateEntry(person?.date),
    died: toDateEntry(person?.died),
    affiliation: person?.affiliation ?? branchKeys[0] ?? "",
    notes: person?.notes ?? "",
    phone: person?.phone ? readablePhone(person.phone) : "",
    parents: before?.parents ?? [],
    partners: before?.partners ?? [],
  }));
  // Names typed but not chosen yet.
  const [parentQuery, setParentQuery] = useState("");
  const [partnerQuery, setPartnerQuery] = useState("");
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  // Most people added are alive, so the date of death waits until it is asked for.
  const [showDied, setShowDied] = useState(Boolean(person?.died));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ComponentChildren>("");
  const [triedSaving, setTriedSaving] = useState(false);
  const [changedParents, setChangedParents] = useState(false);
  const [changedPartners, setChangedPartners] = useState(false);
  const others = people.filter((other) => other.id !== person?.id);
  const unchosen = (query: string) =>
    triedSaving && query.trim() ? t("relatives.unchosen", { name: query.trim() }) : null;
  const nameInput = useRef<HTMLInputElement | null>(null);
  const notesInput = useRef<HTMLTextAreaElement | null>(null);

  // --- Affiliation combobox -------------------------------------------------
  // One typeahead over everything a person can be filed under: the family
  // branches, "Mine folk" (the viewer's own list, created server-side on first
  // use), and — when the typed name matches nothing — a create-branch option.
  // `affQuery === null` means closed; the trigger shows the selected label.
  const [affQuery, setAffQuery] = useState<string | null>(null);
  const [affIndex, setAffIndex] = useState(0);
  const affInput = useRef<HTMLInputElement | null>(null);

  const personalValue = personalKey ?? PERSONAL_AFFILIATION;
  const personalLabel = personalKey
    ? groups[personalKey]?.label ?? t("personForm.affiliation.myPeople")
    : t("personForm.affiliation.myPeople");

  // Moving someone out of the family's sight is for whoever added them; the
  // server says so too.
  const mayBePrivate = !person || person.affiliation === personalKey || before?.addedByMe === true;
  const affOptions = useMemo<AffiliationOption[]>(() => {
    const all: AffiliationOption[] = [
      ...branchKeys.map((key) => ({
        value: key,
        label: groups[key].label,
        kind: "branch" as const,
      })),
      ...(mayBePrivate
        ? [{ value: personalValue, label: personalLabel, kind: "personal" as const }]
        : []),
    ];
    // Editing someone filed under a shared list keeps that choice available.
    if (
      person?.affiliation && groups[person.affiliation] &&
      !all.some((option) => option.value === person.affiliation)
    ) {
      all.push({
        value: person.affiliation,
        label: groups[person.affiliation].label,
        kind: "personal",
      });
    }
    const query = (affQuery ?? "").trim();
    const lower = query.toLocaleLowerCase("nb");
    const shown = lower
      ? all.filter((option) => option.label.toLocaleLowerCase("nb").includes(lower))
      : all;
    const exact = all.some((option) => option.label.toLocaleLowerCase("nb") === lower);
    if (query && !exact) {
      shown.push({ value: `${NEW_BRANCH_PREFIX}${query}`, label: query, kind: "new" });
    }
    return shown;
  }, [affQuery, groups, personalKey, person?.affiliation, mayBePrivate]);

  const selectedOption = ((): AffiliationOption => {
    if (draft.affiliation.startsWith(NEW_BRANCH_PREFIX)) {
      return {
        value: draft.affiliation,
        label: draft.affiliation.slice(NEW_BRANCH_PREFIX.length),
        kind: "new",
      };
    }
    if (draft.affiliation === personalValue) {
      return { value: personalValue, label: personalLabel, kind: "personal" };
    }
    const group = groups[draft.affiliation];
    return {
      value: draft.affiliation,
      label: group?.label ?? draft.affiliation,
      kind: group?.kind === "personal" ? "personal" : "branch",
    };
  })();

  /** With everything to choose from, starting at what is chosen, so Enter alone changes nothing. */
  function openAffiliations() {
    if (affQuery !== null) return;
    setAffQuery("");
    setAffIndex(affOptions.findIndex(({ value }) => value === draft.affiliation));
  }

  function chooseAffiliation(option: AffiliationOption) {
    setDraft((current) => ({ ...current, affiliation: option.value }));
    setAffQuery(null);
  }

  useEffect(() => {
    nameInput.current?.focus();
  }, []);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) onEdited();
    opened.current = true;
  }, [draft, parentQuery, partnerQuery]);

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

  // The server checks the same rules again (`normalizePerson`).
  const today = osloTodayKey();
  const born = readDateEntry(draft.born, "birth", today);
  const died = readDateEntry(draft.died, "death", today);
  const bornError = born.problem ? t(`validation.date.${born.problem}`) : null;
  const diedError = died.problem
    ? t(`validation.date.${died.problem}`)
    : !born.problem && diedBeforeBorn(born.value, died.value)
    ? t("validation.date.beforeBirth")
    : null;

  const phone = normalizePhone(draft.phone);

  async function save() {
    setTriedSaving(true);
    setError("");
    if (!draft.name.trim()) return setError(t("validation.nameRequired"));
    if (bornError || diedError) {
      document.getElementById(`person-form-${bornError ? "born" : "died"}-day`)?.focus();
      return;
    }
    if (!draft.affiliation) return setError(t("validation.branchRequired"));
    if (phone === undefined) {
      document.getElementById("person-form-phone")?.focus();
      return;
    }
    if (parentQuery.trim() || partnerQuery.trim()) {
      document.getElementById(`person-form-${parentQuery.trim() ? "parents" : "partners"}`)
        ?.focus();
      return;
    }

    const entered = {
      name: draft.name,
      born: born.value || null,
      died: died.value || null,
      affiliation: draft.affiliation,
      notes: draft.notes,
      phone,
      photo: draft.photo,
      // Left out when untouched, so a form opened a while ago undoes nothing.
      parents: changedParents ? draft.parents : undefined,
      partners: changedPartners ? draft.partners : undefined,
    };
    if (!person) return await submit("PUT", { person: entered });
    // Only what was changed here, so what others changed meanwhile stays.
    const was: Record<string, unknown> = {
      ...person,
      born: person.date || null,
      died: person.died || null,
      phone: person.phone ?? null,
      photo: undefined,
      parents: undefined,
      partners: undefined,
    };
    const changed = Object.fromEntries(
      Object.entries(entered).filter(([field, value]) => value !== was[field]),
    );
    await submit("PATCH", { id: person.id, person: changed });
  }

  async function submit(method: "PUT" | "PATCH", body: unknown) {
    setSaving(true);
    const sent = await sendJson<Omit<PersonSaved, "person"> & { person: Person }>(
      saveUrl,
      method,
      body,
    );
    setSaving(false);
    if (!sent.answer) return setError(sent.error);
    onSaved({ ...sent.answer, person: toViewPerson(sent.answer.person) });
  }

  async function remove() {
    setError("");
    setSaving(true);
    const sent = await sendJson<Omit<PersonSaved, "person">>(
      saveUrl,
      "DELETE",
      { id: person!.id },
      {
        nothingTyped: true,
      },
    );
    setSaving(false);
    if (!sent.answer) return setError(sent.error);
    onDeleted({ ...sent.answer, person: person! });
  }

  const photoField = (
    <PhotoField
      name={draft.name}
      src={draft.photo === undefined ? person && photoUrl(person) : draft.photo}
      onChange={(photo) => setDraft((current) => ({ ...current, photo }))}
    />
  );

  return (
    <form
      class="mt-6 grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {editing && photoField}
      <label class="grid gap-1.5 font-medium">
        {t("personForm.name")}
        <input
          ref={nameInput}
          value={draft.name}
          onInput={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
          class="input"
        />
      </label>
      <DateField
        id="person-form-born"
        legend={t("personForm.born")}
        entry={draft.born}
        onChange={(entry) => setDraft({ ...draft, born: entry })}
        hint={t("personForm.bornHint")}
        error={bornError}
        showError={triedSaving}
      />
      {showDied
        ? (
          <DateField
            id="person-form-died"
            legend={t("personForm.died")}
            entry={draft.died}
            onChange={(entry) => setDraft({ ...draft, died: entry })}
            hint={died.value || person?.died ? undefined : t("personForm.diedHint")}
            error={diedError}
            showError={triedSaving}
          />
        )
        : (
          <button
            type="button"
            class="min-h-11 justify-self-start font-medium text-accent-2 underline underline-offset-2"
            onClick={() => {
              setShowDied(true);
              requestAnimationFrame(() => document.getElementById("person-form-died-day")?.focus());
            }}
          >
            {t("personForm.hasDied")}
          </button>
        )}
      <div class="relative grid gap-1.5 font-medium">
        <label for="person-form-affiliation">{t("personForm.group")}</label>
        <input
          id="person-form-affiliation"
          ref={affInput}
          value={affQuery ?? selectedOption.label}
          placeholder={t("personForm.affiliation.placeholder")}
          role="combobox"
          aria-expanded={affQuery !== null}
          aria-autocomplete="list"
          aria-controls="person-form-affiliation-list"
          aria-activedescendant={affQuery !== null && affOptions[affIndex]
            ? `person-form-affiliation-${affIndex}`
            : undefined}
          autocomplete="off"
          class="input"
          onFocus={openAffiliations}
          onClick={openAffiliations}
          onInput={(event) => {
            setAffQuery(event.currentTarget.value);
            setAffIndex(0);
          }}
          onKeyDown={(event) => {
            if (affQuery === null) {
              if (event.key === "ArrowDown") openAffiliations();
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const direction = event.key === "ArrowDown" ? 1 : -1;
              if (affOptions.length) {
                setAffIndex(
                  (affIndex + direction + affOptions.length) % affOptions.length,
                );
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (affOptions[affIndex]) chooseAffiliation(affOptions[affIndex]);
              else setAffQuery(null);
              // Its name is back in the field; typing starts a new search.
              requestAnimationFrame(() => affInput.current?.select());
            } else if (event.key === "Escape") {
              event.stopPropagation(); // the sheet around the form listens too
              setAffQuery(null);
            }
          }}
          onBlur={() => setTimeout(() => setAffQuery(null), 120)}
        />
        {affQuery !== null && affOptions.length > 0 && (
          <div
            id="person-form-affiliation-list"
            role="listbox"
            aria-label={t("personForm.group")}
            class="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-line bg-surface shadow-pop"
          >
            {affOptions.map((option, index) => (
              <button
                key={option.value}
                id={`person-form-affiliation-${index}`}
                type="button"
                role="option"
                aria-selected={index === affIndex}
                // The list goes away when Tab leaves the field, and must not take focus along.
                tabIndex={-1}
                class={`flex w-full items-center justify-between gap-3 min-h-11 px-3 py-2 text-left ${
                  index === affIndex ? "bg-accent-soft text-accent-2" : "hover:bg-inset"
                }`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  chooseAffiliation(option);
                  affInput.current?.blur();
                }}
              >
                <span class="font-medium">
                  {option.kind === "new"
                    ? t("personForm.affiliation.create", { label: option.label })
                    : option.label}
                </span>
                {option.kind !== "branch" && (
                  <span class="shrink-0 text-sm text-ink-3">
                    {option.kind === "personal"
                      ? t("personForm.affiliation.tagPersonal")
                      : t("personForm.affiliation.tagNew")}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        <p class="text-sm font-normal leading-relaxed text-ink-3">
          {selectedOption.kind === "personal"
            ? person && draft.affiliation !== person.affiliation
              ? t(
                groups[draft.affiliation]?.shared
                  ? "personForm.affiliation.hintLeavesShared"
                  : "personForm.affiliation.hintLeaves",
                { name: person.name },
              )
              : groups[draft.affiliation]?.shared
              ? t("personForm.affiliation.hintShared")
              : t("personForm.affiliation.hintPersonal")
            : selectedOption.kind === "new"
            ? t("personForm.affiliation.hintNew")
            : t("personForm.affiliation.hintBranch")}
        </p>
      </div>
      <section class="grid gap-4 border-t border-line pt-5" aria-labelledby="person-form-relations">
        <h3 id="person-form-relations" class="font-semibold">{t("personForm.relations")}</h3>
        <RelativesField
          id="person-form-parents"
          legend={t("family.parents")}
          label={t("relatives.findParent")}
          hint={t("relatives.parentsHint")}
          value={draft.parents}
          max={MAX_PARENTS}
          people={others}
          query={parentQuery}
          onQuery={setParentQuery}
          onChange={(parents) => {
            setChangedParents(true);
            setDraft((current) => ({ ...current, parents }));
          }}
          error={unchosen(parentQuery)}
        />
        <RelativesField
          id="person-form-partners"
          legend={t("family.partners")}
          label={t("relatives.findPartner")}
          value={draft.partners}
          max={MAX_PARTNERS}
          people={others}
          query={partnerQuery}
          onQuery={setPartnerQuery}
          onChange={(partners) => {
            setChangedPartners(true);
            setDraft((current) => ({ ...current, partners }));
          }}
          error={unchosen(partnerQuery)}
        />
      </section>
      <div class="border-t border-line" />
      {!editing && photoField}
      <div class="grid gap-1.5">
        <label for="person-form-phone" class="font-medium">{t("personForm.phone")}</label>
        <input
          id="person-form-phone"
          type="tel"
          autocomplete="off"
          value={draft.phone}
          onInput={(event) => setDraft({ ...draft, phone: event.currentTarget.value })}
          aria-describedby="person-form-phone-hint"
          aria-invalid={triedSaving && phone === undefined ? "true" : undefined}
          class="input"
        />
        {triedSaving && phone === undefined
          ? (
            <p id="person-form-phone-hint" class="font-medium text-danger">
              {t("validation.phone")}
            </p>
          )
          : (
            // Says how the number was understood, since eight digits could be Danish.
            <p id="person-form-phone-hint" class="text-sm text-ink-2">
              {phone
                ? t(isNorwegian(phone) ? "personForm.phoneNorwegian" : "personForm.phoneForeign", {
                  phone: readablePhone(phone),
                })
                : t("personForm.phoneHint")}
            </p>
          )}
      </div>
      <div class="relative grid gap-1.5 font-medium">
        <label for="person-form-notes">{t("common.notes")}</label>
        <textarea
          id="person-form-notes"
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
            : editing
            ? t("personForm.saveChanges")
            : t("personForm.add")}
        </button>
      </div>
      {editing && (
        <DeleteButton
          label={t("personForm.delete")}
          name={person!.name}
          disabled={saving}
          onDelete={remove}
        />
      )}
    </form>
  );
}
