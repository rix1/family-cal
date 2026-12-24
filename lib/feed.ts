import type { Store } from "./store.ts";
import type { CalEvent, GroupInfo, Viewer } from "./model.ts";
import { accessibleKeys } from "./access.ts";
import { osloToday } from "./dates.ts";
import { DEFAULT_LOCALE, type Locale, translate } from "./i18n.ts";
import { toICalendar } from "./ical.ts";
import { readableNotes } from "./mentions.ts";
import {
  birthdayEvents,
  holidayEvents,
  leapDayWindow,
  memorialEvents,
  occasionEvents,
} from "./events.ts";

export interface FeedOptions {
  calName?: string;
  /**
   * Followed groups to include. Undefined = no subsetting (full feed); an empty
   * array = follows nothing (empty feed). The feed endpoint passes the viewer's
   * groups, so an empty follow-list yields an empty calendar.
   */
  groups?: string[];
  /** Language of the entries. Norwegian unless the member is known to read English. */
  locale?: Locale;
  /** Holiday window, in years relative to `now`. */
  pastYears?: number;
  futureYears?: number;
  /** Injectable clock for deterministic tests. */
  now?: Date;
  dtstamp?: Date;
}

/** The feed a viewer gets: the groups they have access to, under their personal name. */
export function feedOptionsForViewer(viewer: Viewer, allGroups: GroupInfo[]): FeedOptions {
  const locale = viewer.locale ?? DEFAULT_LOCALE;
  const appName = translate(locale, "app.name");
  return {
    groups: [...accessibleKeys(viewer, allGroups)],
    calName: `${appName} — ${viewer.name}`,
    locale,
  };
}

async function assembleFeed(
  store: Store,
  opts: FeedOptions,
): Promise<{ calName: string; events: CalEvent[] }> {
  const now = opts.now ?? new Date();
  const locale = opts.locale ?? DEFAULT_LOCALE;
  const { year } = osloToday(now);
  const leapDays = leapDayWindow(now);
  const startYear = year - (opts.pastYears ?? 1);
  const endYear = year + (opts.futureYears ?? 3);

  // Followed groups are an explicit list: an undefined `groups` means "no
  // subsetting" (full feed, e.g. internal callers), but an empty array means the
  // viewer follows nothing and the feed is empty.
  let people = await store.listPeople();
  let occasions = await store.listEvents();
  if (opts.groups) {
    const want = new Set(opts.groups);
    people = people.filter((p) => want.has(p.affiliation));
    occasions = occasions.filter((event) => event.groups.some((g) => want.has(g)));
  }

  const names = new Map(people.map((person) => [person.id.toLowerCase(), person.name]));
  const readable = <T extends { notes: string }>(record: T): T => ({
    ...record,
    notes: readableNotes(
      record.notes,
      (id) => names.get(id),
      translate(locale, "common.unknown"),
    ),
  });
  people = people.map(readable);
  occasions = occasions.map(readable);

  const events = [
    ...birthdayEvents(people, leapDays, locale),
    ...memorialEvents(people, leapDays, locale),
    ...occasionEvents(occasions, leapDays, locale),
    ...holidayEvents(startYear, endYear, undefined, locale),
  ];

  return { calName: opts.calName ?? translate(locale, "app.name"), events };
}

/** Build a complete iCalendar feed from the store. */
export async function buildFeed(store: Store, opts: FeedOptions = {}): Promise<string> {
  const { calName, events } = await assembleFeed(store, opts);
  return toICalendar(events, { calName, dtstamp: opts.dtstamp });
}

/**
 * Strong ETag for the feed `opts` would produce, quoted for HTTP headers.
 * Hashes the assembled events rather than the serialized calendar, so the
 * volatile DTSTAMP never leaks in: the tag changes only when the content a
 * client would see changes (including the holiday window shifting at new year).
 */
export async function feedEtag(store: Store, opts: FeedOptions = {}): Promise<string> {
  const assembled = await assembleFeed(store, opts);
  const bytes = new TextEncoder().encode(JSON.stringify(assembled));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const byte of digest.subarray(0, 16)) hex += byte.toString(16).padStart(2, "0");
  return `"${hex}"`;
}
