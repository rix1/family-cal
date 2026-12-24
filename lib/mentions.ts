export interface MentionMatch {
  query: string;
  start: number;
  end: number;
}

export function activeMention(text: string, cursor: number): MentionMatch | null {
  const beforeCursor = text.slice(0, cursor);
  const match = beforeCursor.match(/(?:^|\s)@([a-z0-9-]*)$/i);
  if (!match) return null;
  const start = cursor - match[1].length - 1;
  return { query: match[1].toLowerCase(), start, end: cursor };
}

export function insertMention(
  text: string,
  match: MentionMatch,
  personId: string,
): { text: string; cursor: number } {
  const handle = `@${personId}`;
  const suffix = text.slice(match.end);
  const separator = suffix === "" || /^\s/.test(suffix) ? "" : " ";
  return {
    text: text.slice(0, match.start) + handle + separator + suffix,
    cursor: match.start + handle.length + (suffix.startsWith(" ") ? 1 : separator.length),
  };
}

/** Ids made for people end like this. Imported ones may not. */
const MADE_ID = /-[0-9a-f]{8}$/;

/**
 * Notes cut up at their mentions. An @ inside a word, as in an email address,
 * is no mention. `id` is in lower case; `text` is what the notes say.
 */
export function splitMentions(notes: string): { text: string; id?: string }[] {
  const parts: { text: string; id?: string }[] = [];
  let end = 0;
  for (const match of notes.matchAll(/@([a-z0-9-]+)/gi)) {
    // Checked by hand, since older iPhones can't read a pattern that looks behind.
    if (/[\p{L}\p{N}._%+-]/u.test(notes[match.index - 1] ?? "")) continue;
    if (match.index > end) parts.push({ text: notes.slice(end, match.index) });
    parts.push({ text: match[0], id: match[1].toLowerCase() });
    end = match.index + match[0].length;
  }
  if (end < notes.length) parts.push({ text: notes.slice(end) });
  return parts;
}

/**
 * Notes to read, with names for ids. `nameOf` knows only people the reader can
 * see; for anyone else it says `unknown`, since an id holds a name.
 */
export function readableNotes(
  notes: string,
  nameOf: (id: string) => string | undefined,
  unknown: string,
): string {
  return splitMentions(notes)
    .map(({ text, id }) =>
      id === undefined ? text : nameOf(id) ?? (MADE_ID.test(id) ? unknown : text)
    )
    .join("");
}
