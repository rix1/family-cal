import { SignedOutNotice } from "@/components/SignedOutNotice.tsx";
import { type Notice, noticeMs, NoticeToast } from "@/components/NoticeToast.tsx";
import type { GroupInfo, Person } from "@/lib/model.ts";
import { type DateKind, dateProblem, osloTodayKey } from "@/lib/dates.ts";
import { activeMention, insertMention, type MentionMatch } from "@/lib/mentions.ts";
import { useEffect, useRef, useState } from "preact/hooks";

interface Row {
  /** Stays the same while the row is on the page, also when it gets an id. */
  key: string;
  id?: string;
  name: string;
  born: string;
  died: string;
  affiliation: string;
  notes: string;
}

/** What a row holds that can be edited and saved. */
const FIELDS = ["name", "born", "died", "affiliation", "notes"] as const;

interface Props {
  groups: GroupInfo[];
  people: Person[];
  /** Ids of those this admin added, and may move to a list of their own. */
  addedByMe: string[];
  /** The admin's own list, if there is one. */
  ownListKey?: string;
  calendarUrl: string;
  saveUrl: string;
  changesUrl: string;
  focusPersonId?: string;
  embedded?: boolean;
}

interface MentionMenu {
  rowIndex: number;
  match: MentionMatch;
  activeIndex: number;
}

const dateValid = (v: string, kind: DateKind) => !v || !dateProblem(v, kind, osloTodayKey());
const birthDateValid = (v: string) => dateValid(v, "birth");
const deathDateValid = (v: string) => dateValid(v, "death");

function toRow(p: Person, fallbackGroup = ""): Row {
  return {
    key: p.id,
    id: p.id,
    name: p.name,
    born: p.born || "",
    died: p.died || "",
    affiliation: p.affiliation || fallbackGroup,
    notes: p.notes || "",
  };
}

function csvEscape(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function buildPeopleCsv(rows: Row[]): string {
  const headers = ["id", "name", "born", "died", "affiliation", "notes"];
  const lines = [headers.join(",")];
  for (const row of rows.filter((r) => r.name || r.born || r.died || r.notes)) {
    lines.push(
      [
        row.id || "",
        row.name,
        row.born || "",
        row.died || "",
        row.affiliation || "",
        row.notes || "",
      ]
        .map(csvEscape)
        .join(","),
    );
  }
  return lines.join("\n") + "\n";
}

export function Editor({
  groups,
  people,
  addedByMe,
  ownListKey,
  calendarUrl,
  saveUrl,
  changesUrl,
  focusPersonId = "",
  embedded = false,
}: Props) {
  const fallbackGroup = groups[0]?.key || "";
  const [rows, setRows] = useState<Row[]>(() => people.map((p) => toRow(p, fallbackGroup)));
  // The rows as the server has them, to tell what is changed and to go back to.
  const [saved, setSaved] = useState<Row[]>(rows);
  const [added, setAdded] = useState(addedByMe);
  const [saving, setSaving] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [focusedPersonId, setFocusedPersonId] = useState(focusPersonId);
  const [mentionMenu, setMentionMenu] = useState<MentionMenu | null>(null);
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("all");
  const noteInputs = useRef(new Map<number, HTMLTextAreaElement>());
  // Outside-click / Escape close is handled globally by PopoverBehavior via the
  // `data-popover` attribute on the <details>. We keep a ref only to close it
  // programmatically after picking an action.
  const moreMenu = useRef<HTMLDetailsElement | null>(null);

  function closeMoreMenu() {
    moreMenu.current?.removeAttribute("open");
  }

  useEffect(() => {
    if (!focusedPersonId) return;
    const row = document.getElementById(`person-row-${focusedPersonId}`);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    requestAnimationFrame(() => row.querySelector<HTMLInputElement>('input[name="name"]')?.focus());
    const timer = setTimeout(() => setFocusedPersonId(""), 2400);
    return () => clearTimeout(timer);
  }, [focusedPersonId, rows]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), noticeMs(notice));
    return () => clearTimeout(timer);
  }, [notice]);

  const savedByKey = new Map(saved.map((row) => [row.key, row]));
  /** The fields of `row` that differ from what is saved; all of them for a new row. */
  function changedFields(row: Row): Partial<Row> {
    const before = savedByKey.get(row.key);
    return Object.fromEntries(
      FIELDS.filter((field) => row[field] !== before?.[field]).map((field) => [field, row[field]]),
    );
  }
  /** Whether the row is being moved to a private list from where others see it. */
  function leavesFamily(row: Row, affiliation = row.affiliation): boolean {
    const from = row.id && savedByKey.get(row.key)?.affiliation;
    const to = groups.find(({ key }) => key === affiliation);
    return Boolean(from) && from !== affiliation && from !== ownListKey && to?.kind === "personal";
  }
  const mayLeaveFamily = (row: Row) => added.includes(row.id ?? "");
  const isEmpty = (row: Row) => !row.name && !row.born && !row.died && !row.notes;
  const isChanged = (row: Row) =>
    row.id ? Object.keys(changedFields(row)).length > 0 : !isEmpty(row);
  const unsavedCount = rows.filter(isChanged).length;

  useEffect(() => {
    if (!unsavedCount) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    globalThis.addEventListener("beforeunload", warn);
    return () => globalThis.removeEventListener("beforeunload", warn);
  }, [unsavedCount > 0]);

  const invalidCount =
    rows.filter((row) =>
      (!birthDateValid(row.born) || !deathDateValid(row.died)) &&
      (row.name || row.born || row.died)
    ).length;
  const nonEmptyRows = rows.filter((row) => row.name || row.born || row.died || row.notes);
  const datedCount = nonEmptyRows.filter((row) => row.born).length;

  const searchQuery = search.trim().toLowerCase();
  const filtersActive = Boolean(searchQuery) || groupFilter !== "all" || dateFilter !== "all";
  // Freshly added (still empty) rows always stay visible while being authored.
  const visibleRows = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      if (!row.name && !row.born && !row.died && !row.notes) return true;
      if (
        searchQuery &&
        !`${row.name} ${row.id ?? ""} ${row.notes}`.toLowerCase().includes(searchQuery)
      ) {
        return false;
      }
      if (groupFilter !== "all" && row.affiliation !== groupFilter) return false;
      if (dateFilter === "dated" && !row.born) return false;
      if (dateFilter === "missing" && row.born) return false;
      return true;
    });
  const visibleCount =
    visibleRows.filter(({ row }) => row.name || row.born || row.died || row.notes).length;

  function updateRow(index: number, patch: Partial<Row>) {
    setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function updateMentionMenu(index: number, input: HTMLTextAreaElement) {
    const match = activeMention(input.value, input.selectionStart ?? input.value.length);
    setMentionMenu(match ? { rowIndex: index, match, activeIndex: 0 } : null);
  }

  function mentionSuggestions(menu: MentionMenu) {
    return people
      .filter((person) => {
        const query = menu.match.query;
        return person.id.toLowerCase().includes(query) || person.name.toLowerCase().includes(query);
      })
      .slice(0, 6);
  }

  function chooseMention(person: Person) {
    if (!mentionMenu) return;
    const row = rows[mentionMenu.rowIndex];
    const result = insertMention(row.notes, mentionMenu.match, person.id);
    updateRow(mentionMenu.rowIndex, { notes: result.text });
    setMentionMenu(null);
    requestAnimationFrame(() => {
      const input = noteInputs.current.get(mentionMenu.rowIndex);
      input?.focus();
      input?.setSelectionRange(result.cursor, result.cursor);
    });
  }

  function addRow() {
    const row = {
      key: crypto.randomUUID(),
      name: "",
      born: "",
      died: "",
      affiliation: fallbackGroup,
      notes: "",
    };
    // First, where the new row is in view.
    setRows([row, ...rows]);
  }

  /**
   * Put a person as the server has them into the list, under the same row.
   * What was typed after `sent` went off stays in the row, unsaved.
   */
  function keep(person: Person, key: string, sent?: Row) {
    const next = { ...toRow(person, fallbackGroup), key };
    const put = (list: Row[], merge: (row: Row) => Row) =>
      list.some((row) => row.key === key)
        ? list.map((row) => row.key === key ? merge(row) : row)
        : [next, ...list];
    setSaved((list) => put(list, () => next));
    setRows((list) =>
      put(list, (row) => {
        const typed = sent ? FIELDS.filter((field) => row[field] !== sent[field]) : [];
        return { ...next, ...Object.fromEntries(typed.map((field) => [field, row[field]])) };
      })
    );
  }

  function drop(key: string) {
    setRows((list) => list.filter((row) => row.key !== key));
    setSaved((list) => list.filter((row) => row.key !== key));
  }

  /** Call the server; shows what went wrong and returns null when it did. */
  async function send(url: string, method: string, body: unknown) {
    try {
      const response = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setSignedOut(response.status === 401);
      if (response.status === 401) return null;
      const answer = await response.json();
      if (response.ok) return answer;
      setNotice({ message: `Couldn't save: ${answer.error || response.status}` });
    } catch {
      setNotice({ message: "Couldn't reach the server. Nothing was saved." });
    }
    return null;
  }

  async function undo(id: string, change: number, key: string) {
    const answer = await send(`${changesUrl}?any-branch`, "POST", { kind: "person", id, change });
    if (!answer) return;
    if (answer.record) keep(answer.record, key);
    else drop(key);
    setNotice({ message: "Undone." });
  }

  function announce(message: string, id: string, change: number | null, key: string) {
    setNotice({
      message,
      undo: change === null ? undefined : { label: "Undo", run: () => undo(id, change, key) },
    });
  }

  /** Save one row: only what was changed in it, so other people's edits stay. */
  async function saveRow(row: Row) {
    setSaving((keys) => [...keys, row.key]);
    const answer = await send(
      `${saveUrl}?any-branch`,
      row.id ? "PATCH" : "PUT",
      { id: row.id, person: changedFields(row) },
    );
    setSaving((keys) => keys.filter((key) => key !== row.key));
    if (!answer) return;
    if (!row.id) setAdded((ids) => [...ids, answer.person.id]);
    keep(answer.person, row.key, row);
    announce(`Saved ${answer.person.name}.`, answer.person.id, answer.change, row.key);
  }

  async function removeRow(row: Row) {
    const { id } = row;
    if (!id) return drop(row.key);
    const answer = await send(`${saveUrl}?any-branch`, "DELETE", { id });
    if (!answer) return;
    drop(row.key);
    announce(`Deleted ${savedByKey.get(row.key)?.name}.`, id, answer.change, row.key);
  }

  function revertRow(row: Row) {
    const before = savedByKey.get(row.key);
    if (before) setRows(rows.map((other) => other.key === row.key ? before : other));
    else drop(row.key);
  }

  function downloadCsv() {
    if (invalidCount) return setNotice({ message: "Fix the highlighted dates first." });
    const blob = new Blob([buildPeopleCsv(rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "people.csv";
    link.click();
    URL.revokeObjectURL(url);
    setNotice({ message: "Downloaded people.csv backup." });
  }

  async function copyCsv() {
    if (invalidCount) return setNotice({ message: "Fix the highlighted dates first." });
    try {
      await navigator.clipboard.writeText(buildPeopleCsv(rows));
      setNotice({ message: "Copied CSV to clipboard." });
    } catch {
      setNotice({ message: "Couldn't access clipboard — use Download CSV instead." });
    }
  }

  return (
    <main class={embedded ? "" : "mx-auto max-w-6xl px-4 py-8"}>
      {signedOut && (
        <p role="alert" class="mb-4 rounded-lg bg-danger-soft px-3 py-2 font-medium text-danger">
          <SignedOutNotice />
        </p>
      )}
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">People</h1>
          <p class="mt-1 max-w-2xl text-sm text-ink-2">
            Each row is saved on its own, and can be undone. Download CSV is a backup.
          </p>
        </div>
        <div class="flex items-center gap-2">
          <details ref={moreMenu} data-popover class="relative">
            <summary class="btn btn-ghost cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              More
              <svg
                class="size-3 text-ink-3"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M2.5 4.5L6 8l3.5-3.5" />
              </svg>
            </summary>
            <div class="menu">
              <a href={calendarUrl}>View calendar</a>
              <button
                type="button"
                onClick={() => {
                  closeMoreMenu();
                  copyCsv();
                }}
              >
                Copy CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  closeMoreMenu();
                  downloadCsv();
                }}
              >
                Download CSV
              </button>
            </div>
          </details>
          <button type="button" onClick={addRow} class="btn btn-primary">
            Add person
          </button>
        </div>
      </div>

      {unsavedCount > 0 && (
        <div class="mb-4 rounded-lg bg-gold-soft px-4 py-2.5 text-sm font-medium text-gold">
          {unsavedCount === 1 ? "One row has" : `${unsavedCount} rows have`}{" "}
          changes that aren't saved.
        </div>
      )}

      <div class="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onInput={(e) => setSearch((e.currentTarget as HTMLInputElement).value)}
            placeholder="Search people…"
            class="input w-56"
          />
          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.currentTarget.value)}
            class="input w-auto"
          >
            <option value="all">All branches</option>
            {groups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
          </select>
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.currentTarget.value)}
            class="input w-auto"
          >
            <option value="all">All dates</option>
            <option value="dated">With date</option>
            <option value="missing">Missing date</option>
          </select>
        </div>
        <p class="text-sm tabular-nums text-ink-2">
          {filtersActive && (
            <span>
              <strong>{visibleCount}</strong> shown ·{" "}
            </span>
          )}
          <strong>{nonEmptyRows.length}</strong> people · <strong>{datedCount}</strong> with dates ·
          {" "}
          <strong>{nonEmptyRows.length - datedCount}</strong> missing {invalidCount
            ? (
              <span class="font-semibold text-danger">
                · {invalidCount} invalid date{invalidCount === 1 ? "" : "s"}
              </span>
            )
            : null}
        </p>
      </div>

      <section class="card overflow-x-auto">
        <table class="data-table min-w-[1120px]">
          <thead>
            <tr>
              <th class="w-[18%]">Name</th>
              <th class="w-[17%]">Branch</th>
              <th class="w-[15%]">Born</th>
              <th class="w-[15%]">Died</th>
              <th>Notes</th>
              <th class="w-28"></th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(({ row, index }) => {
              const bornValid = birthDateValid(row.born);
              const diedValid = deathDateValid(row.died);
              const suggestions = mentionMenu?.rowIndex === index
                ? mentionSuggestions(mentionMenu)
                : [];
              return (
                <tr
                  key={row.key}
                  id={row.id ? `person-row-${row.id}` : undefined}
                  class={focusedPersonId === row.id ? "bg-accent-soft" : ""}
                >
                  <td>
                    <input
                      name="name"
                      value={row.name}
                      onInput={(e) =>
                        updateRow(index, { name: (e.currentTarget as HTMLInputElement).value })}
                      class="input"
                      placeholder="Name"
                    />
                    {row.id && (
                      <span class="mt-1 block truncate font-mono text-sm text-ink-3">
                        {row.id}
                      </span>
                    )}
                  </td>
                  <td>
                    <select
                      value={row.affiliation}
                      onChange={(e) => updateRow(index, { affiliation: e.currentTarget.value })}
                      class={`input w-auto ${row.affiliation ? "" : "input-invalid"}`}
                    >
                      <option value="">—</option>
                      {groups
                        .filter((g) => mayLeaveFamily(row) || !leavesFamily(row, g.key))
                        .map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
                    </select>
                    {leavesFamily(row) && (
                      <p class="mt-1 text-sm text-danger">
                        Only those who follow this list will see{" "}
                        {row.name}, not the rest of the family.
                      </p>
                    )}
                  </td>
                  <td>
                    <input
                      value={row.born}
                      onInput={(e) =>
                        updateRow(index, { born: (e.currentTarget as HTMLInputElement).value })}
                      class={`input tabular-nums ${bornValid ? "" : "input-invalid"}`}
                      placeholder="1990-05-17 / 05-17"
                    />
                  </td>
                  <td>
                    <input
                      value={row.died}
                      onInput={(e) =>
                        updateRow(index, { died: (e.currentTarget as HTMLInputElement).value })}
                      class={`input tabular-nums ${diedValid ? "" : "input-invalid"}`}
                      placeholder="2020-02-01"
                    />
                  </td>
                  <td class="relative">
                    <textarea
                      ref={(input) => {
                        if (input) noteInputs.current.set(index, input);
                        else noteInputs.current.delete(index);
                      }}
                      value={row.notes}
                      onInput={(e) => {
                        const input = e.currentTarget as HTMLTextAreaElement;
                        updateRow(index, { notes: input.value });
                        updateMentionMenu(index, input);
                      }}
                      onClick={(e) => updateMentionMenu(index, e.currentTarget)}
                      onKeyDown={(event) => {
                        if (!mentionMenu || mentionMenu.rowIndex !== index || !suggestions.length) {
                          return;
                        }
                        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                          event.preventDefault();
                          const direction = event.key === "ArrowDown" ? 1 : -1;
                          setMentionMenu({
                            ...mentionMenu,
                            activeIndex:
                              (mentionMenu.activeIndex + direction + suggestions.length) %
                              suggestions.length,
                          });
                        } else if (event.key === "Enter") {
                          event.preventDefault();
                          chooseMention(suggestions[mentionMenu.activeIndex]);
                        } else if (event.key === "Escape") {
                          setMentionMenu(null);
                        }
                      }}
                      onBlur={() => setTimeout(() => setMentionMenu(null), 120)}
                      class="input min-h-16 resize-y"
                      placeholder="Optional; type @ to link a person"
                    />
                    {mentionMenu?.rowIndex === index && suggestions.length > 0 && (
                      <div class="absolute left-3 right-3 top-[calc(100%-0.5rem)] z-20 overflow-hidden rounded-lg border border-line bg-surface shadow-pop">
                        {suggestions.map((person, suggestionIndex) => (
                          <button
                            key={person.id}
                            type="button"
                            class={`flex w-full items-center justify-between gap-3 min-h-11 px-3 py-2 text-left text-sm ${
                              suggestionIndex === mentionMenu.activeIndex
                                ? "bg-accent-soft text-accent-2"
                                : "hover:bg-inset"
                            }`}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => chooseMention(person)}
                          >
                            <span class="font-medium">{person.name}</span>
                            <span class="font-mono text-sm text-ink-3">@{person.id}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </td>
                  <td class="text-right">
                    <div class="grid gap-2">
                      {isChanged(row) && (
                        <button
                          type="button"
                          onClick={() => saveRow(row)}
                          disabled={!bornValid || !diedValid || saving.includes(row.key)}
                          class="btn btn-primary btn-sm"
                        >
                          Save
                        </button>
                      )}
                      {isChanged(row) || !row.id
                        ? (
                          <button
                            type="button"
                            onClick={() => revertRow(row)}
                            class="btn btn-ghost btn-sm text-ink-2"
                          >
                            Cancel
                          </button>
                        )
                        : (
                          <button
                            type="button"
                            onClick={() => removeRow(row)}
                            class="btn btn-ghost btn-sm text-ink-2"
                          >
                            Delete
                          </button>
                        )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!visibleRows.length && (
          <p class="px-4 py-8 text-center text-sm text-ink-3">
            No people match these filters.
          </p>
        )}
      </section>

      <p class="mt-3 text-sm text-ink-3">
        Born takes <code>YYYY-MM-DD</code>, or <code>MM-DD</code>{" "}
        when the year is unknown. Died takes a full date. Both may be blank. Type <code>@</code>
        {" "}
        in notes to link another person.
      </p>

      <NoticeToast notice={notice} />
    </main>
  );
}
