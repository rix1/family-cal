/** Reads a calendar feed as a calendar app would, and refuses what one might. */

export interface FeedEntry {
  uid: string;
  summary: string;
  start: string;
}

export function parseCalendar(ics: string): FeedEntry[] {
  if (!ics.endsWith("\r\n")) throw new Error("The feed doesn't end with a line break");
  const written = ics.slice(0, -2).split("\r\n");
  for (const line of written) {
    if (/[\r\n]/.test(line)) throw new Error(`A line break of the wrong kind in "${line}"`);
    if (new TextEncoder().encode(line).length > 75) throw new Error(`Too long: "${line}"`);
  }
  // A line that starts with a space goes on from the one before.
  const lines = written.join("\r\n").replaceAll("\r\n ", "").split("\r\n");
  const entries: FeedEntry[] = [];
  const open: string[] = [];
  let fields = new Map<string, string>();
  for (const line of lines) {
    const match = line.match(/^([A-Z-]+)(?:;[^:]*)?:(.*)$/);
    if (!match) throw new Error(`Not a calendar line: "${line}"`);
    const [, name, value] = match;
    if (name === "BEGIN") {
      open.push(value);
      if (value === "VEVENT") fields = new Map();
    } else if (name === "END") {
      if (open.pop() !== value) throw new Error(`END:${value} in the wrong place`);
      if (value === "VEVENT") entries.push(entry(fields));
    } else if (open.at(-1) === "VEVENT") {
      fields.set(name, value);
    }
  }
  if (open.length || lines[0] !== "BEGIN:VCALENDAR") throw new Error("Not one whole calendar");
  if (new Set(entries.map(({ uid }) => uid)).size < entries.length) {
    throw new Error("Two entries in the feed have the same id");
  }
  return entries;
}

function entry(fields: Map<string, string>): FeedEntry {
  const need = (name: string) => {
    const value = fields.get(name);
    if (!value) throw new Error(`An entry without ${name}: ${JSON.stringify([...fields])}`);
    return value;
  };
  need("DTSTAMP");
  const start = need("DTSTART");
  if (!/^\d{8}$/.test(start)) throw new Error(`Not a date: ${start}`);
  const summary = need("SUMMARY").replace(/\\([\\;,])/g, "$1");
  return { uid: need("UID"), summary, start };
}
