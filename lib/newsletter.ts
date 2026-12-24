/**
 * The monthly newsletter. One issue per month: a text an admin edits, the same
 * for everyone, and below it a list of dates made for each reader from the
 * groups they have access to. This file holds the content and the editing;
 * `newsletter_send.ts` sends it.
 *
 * The text reaches every reader, so nothing here gives its writer a name, a date
 * or a group. Whatever depends on who is reading belongs in the list.
 */

import { render } from "@deno/gfm";
import { accessibleKeys, visibleGroups } from "./access.ts";
import { observedDay, occurrenceInYear, pad2, splitDate } from "./dates.ts";
import { normalizeEmail } from "./email.ts";
import { type Stage, stageCovers } from "./flags.ts";
import { DEFAULT_LOCALE, type Locale, localeTag, translate } from "./i18n.ts";
import { mailAddress } from "./members.ts";
import { fillNewsletterEmail } from "./newsletter_email.ts";
import type { IntroWriter, WriteEvent } from "./intro_writer.ts";
import { stripReasoning } from "./intro_writer.ts";
import {
  type EventKind,
  type FamilyEvent,
  type GroupInfo,
  type NewsletterIssue,
  type Person,
  type Viewer,
  viewerIsActive,
} from "./model.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

export { osloToday } from "./dates.ts";

// --- Months ---

export interface MonthRef {
  year: number;
  /** 1–12. */
  month: number;
}

export function monthKey(ref: MonthRef): string {
  return `${ref.year}-${pad2(ref.month)}`;
}

export function parseMonthKey(key: string): MonthRef | null {
  if (!/^\d{4}-\d{2}$/.test(key)) return null;
  const [year, month] = key.split("-").map(Number);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

export function addMonths(ref: MonthRef, delta: number): MonthRef {
  const total = ref.year * 12 + (ref.month - 1) + delta;
  return { year: Math.floor(total / 12), month: (total % 12 + 12) % 12 + 1 };
}

// --- Readers ---

/**
 * Active members who signed up, have confirmed the address it goes to, and
 * whom the newsletter's launch stage covers. Every list of recipients starts
 * here, so nobody outside the stage is mailed, even if they signed up while it
 * was open to everyone.
 */
export function activeSubscribers(viewers: Viewer[], stage: Stage): Viewer[] {
  return viewers.filter((viewer) =>
    viewerIsActive(viewer) && viewer.newsletter && mailAddress(viewer) && stageCovers(stage, viewer)
  );
}

/** Everything a reader's list is made from. */
export interface Family {
  groups: GroupInfo[];
  people: Person[];
  events: FamilyEvent[];
}

export async function loadFamily(store: Store): Promise<Family> {
  const [groups, people, events] = await Promise.all([
    store.listGroups(),
    store.listPeople(),
    store.listEvents(),
  ]);
  return { groups, people, events };
}

/** Who an issue goes to: subscribers with something on their list that month. */
export function issueReaders(
  viewers: Viewer[],
  family: Family,
  month: MonthRef,
  stage: Stage,
): Viewer[] {
  return activeSubscribers(viewers, stage)
    .filter((viewer) => countDates(readerDates(viewer, family, month)) > 0)
    .sort((a, b) => a.name.localeCompare(b.name, "nb"));
}

// --- Birthdays for a month ---

export interface MonthBirthday {
  personId: string;
  name: string;
  /** The day it is celebrated this year (`observedDay`). */
  day: number;
  /** The age turned this year; null for a newborn or when the birth year is unknown. */
  age: number | null;
  deceased: boolean;
}

/**
 * Birthdays in `month` of people in `groups`, chronological, then by name.
 * Only `born` matters here: death anniversaries and family events are handled
 * separately by `monthRemembrances`/`monthOccasions`; notes and holidays stay
 * out of the newsletter entirely.
 */
export function birthdaysForMonth(
  people: Person[],
  month: MonthRef,
  groups: string[],
): MonthBirthday[] {
  const followed = new Set(groups);
  const visible = people.filter((person) => followed.has(person.affiliation));
  const out: MonthBirthday[] = [];
  const seen = new Set<string>();
  for (const person of visible) {
    if (seen.has(person.id)) continue;
    seen.add(person.id);
    const parts = splitDate(person.born);
    if (!parts || parts.month !== month.month) continue;
    const age = parts.year !== null ? month.year - parts.year : null;
    if (age !== null && age < 0) continue;
    out.push({
      personId: person.id,
      name: person.name,
      day: observedDay(parts, month.year),
      age: age || null,
      deceased: Boolean(person.died),
    });
  }
  return out.sort((a, b) => a.day - b.day || a.name.localeCompare(b.name, "nb"));
}

// --- Death anniversaries and family events for a month ---

export interface MonthRemembrance {
  personId: string;
  name: string;
  /** With `year`, the date of death itself, so 29 February stays 29 February. */
  day: number;
  year: number;
  yearsSince: number;
}

/**
 * Death anniversaries in `month` visible to `groups`, first anniversary
 * onward (the month someone dies is grief, not yet an anniversary).
 */
export function monthRemembrances(
  people: Person[],
  month: MonthRef,
  groups: string[],
): MonthRemembrance[] {
  const followed = new Set(groups);
  const visible = people.filter((person) => followed.has(person.affiliation));
  const out: MonthRemembrance[] = [];
  for (const person of visible) {
    const parts = splitDate(person.died);
    if (!parts || parts.month !== month.month || parts.year === null) continue;
    const yearsSince = month.year - parts.year;
    if (yearsSince < 1) continue;
    out.push({
      personId: person.id,
      name: person.name,
      day: parts.day,
      year: parts.year,
      yearsSince,
    });
  }
  return out.sort((a, b) => a.day - b.day || a.name.localeCompare(b.name, "nb"));
}

export interface MonthOccasion {
  id: string;
  kind: EventKind;
  title: string;
  day: number;
  year: number | null;
  /** Years since the first occurrence, when the year is known and has passed. */
  yearsSince: number | null;
}

/** Explicit family events (weddings, baptisms, ...) recurring in `month`, visible to `groups`. */
export function monthOccasions(
  events: FamilyEvent[],
  month: MonthRef,
  groups: string[],
): MonthOccasion[] {
  const followed = new Set(groups);
  const visible = events.filter((event) => event.groups.some((group) => followed.has(group)));
  const out: MonthOccasion[] = [];
  for (const event of visible) {
    const parts = splitDate(event.date);
    if (!parts || parts.month !== month.month) continue;
    // An event planned for a later year has nothing to mark yet.
    if (!occurrenceInYear(event.date, month.year)) continue;
    const yearsSince = parts.year !== null ? month.year - parts.year : null;
    out.push({
      id: event.id,
      kind: event.kind,
      title: event.title,
      day: parts.day,
      year: parts.year,
      yearsSince: yearsSince !== null && yearsSince >= 1 ? yearsSince : null,
    });
  }
  return out.sort((a, b) => a.day - b.day || a.title.localeCompare(b.title, "nb"));
}

/** What one reader's list holds. */
export interface MonthDates {
  birthdays: MonthBirthday[];
  remembrances: MonthRemembrance[];
  occasions: MonthOccasion[];
}

export function datesForGroups(family: Family, month: MonthRef, groups: string[]): MonthDates {
  return {
    birthdays: birthdaysForMonth(family.people, month, groups),
    remembrances: monthRemembrances(family.people, month, groups),
    occasions: monthOccasions(family.events, month, groups),
  };
}

export function readerDates(viewer: Viewer, family: Family, month: MonthRef): MonthDates {
  return datesForGroups(family, month, [...accessibleKeys(viewer, family.groups)]);
}

export function countDates(dates: MonthDates): number {
  return dates.birthdays.length + dates.remembrances.length + dates.occasions.length;
}

// --- The list, in the reader's language ---

export function monthName(month: number, locale: Locale): string {
  return new Intl.DateTimeFormat(localeTag(locale), { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, month - 1, 1)));
}

export function defaultSubject(month: MonthRef, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, "newsletter.mail.subject", {
    month: monthName(month.month, locale),
    year: month.year,
  });
}

/** The heading in the email when the issue has no title of its own. */
export function defaultTitle(month: MonthRef, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, "newsletter.mail.title", { month: monthName(month.month, locale) });
}

/** What the text says until someone, or the local model, writes a better one. */
export function defaultIntro(month: MonthRef): string {
  return translate(DEFAULT_LOCALE, "newsletter.mail.intro", {
    month: monthName(month.month, DEFAULT_LOCALE),
  });
}

/** The dated list as Markdown, or "" when there is nothing to list. */
export function renderDates(month: MonthRef, dates: MonthDates, locale: Locale): string {
  const say = (key: string, params: Record<string, string | number>) =>
    translate(locale, `newsletter.mail.${key}`, params);
  const name = monthName(month.month, locale);
  const date = (day: number, year?: number | null) =>
    say("date", { day, month: name }) + (year ? ` ${year}` : "");
  const yearsSince = (years: number) => say(years === 1 ? "yearSince" : "yearsSince", { years });

  const lines = dates.birthdays.map(({ day, name, age, deceased }) => {
    const key = deceased
      ? age !== null ? "wouldHaveTurned" : "inMemory"
      : age !== null
      ? "turns"
      : "hasBirthday";
    return `- **${date(day)}** – ${say(key, { name, age: age ?? "" })}`;
  });
  // One sentence rather than a second list: there are only ever a few of these.
  const others = [
    ...dates.remembrances.map((remembrance) =>
      `${yearsSince(remembrance.yearsSince)} ${say("passedAway", { name: remembrance.name })} ` +
      `(${date(remembrance.day, remembrance.year)})`
    ),
    ...dates.occasions.map(({ kind, title, day, year, yearsSince: years }) => {
      const label = kind === "other"
        ? title
        : `${title} (${translate(locale, `eventKind.${kind}`).toLowerCase()})`;
      return `${years ? `${yearsSince(years)} ` : ""}${label} (${date(day, year)})`;
    }),
  ];
  const sentence = others.length
    ? say(lines.length ? "alsoThisMonth" : "thisMonth", {
      items: new Intl.ListFormat(localeTag(locale)).format(others),
    })
    : "";
  return [
    lines.length ? `## ${say("heading", { month: name, year: month.year })}` : "",
    lines.join("\n"),
    sentence,
  ].filter(Boolean).join("\n\n");
}

// --- The shared text ---

/**
 * Prompt for the LOCAL model to draft the shared text. The month is all it is given,
 * and all this function can be given: it goes to everyone, so its writer
 * must not know who is in the family. It also keeps a small model from making up
 * names and dates, which it does about half the time when given any specifics.
 */
export function buildPrompt(month: MonthRef): string {
  const when = `${monthName(month.month, "nb")} ${month.year}`;
  return [
    `Du skriver innledningen til et privat månedlig nyhetsbrev som sendes til 20–30 ` +
    `familiemedlemmer noen få dager FØR ${when} begynner. Skriv i forventning om måneden ` +
    `som kommer – ikke som om den allerede er i gang.`,
    "",
    `Tone: leken, lett og varm, på norsk (bokmål). Skriv på vegne av hele familien ` +
    `(«vi»/«oss»), ikke som én enkelt person, og ikke finn på en avsender, et navn eller et sted.`,
    "",
    `Format: to korte avsnitt i vanlig tekst – ingen overskrifter, kulepunkter, lister, ` +
    `hilsen, signatur eller P.S. Vi setter inn «Hei» og navnet til leseren over teksten selv.`,
    "",
    `VIKTIG: Du har ingen informasjon om hvem som har bursdag eller når. Ikke nevn navn, ` +
    `datoer, alder, årstall eller antall, og ikke gjett eller dikt opp slikt – en datert ` +
    `liste rett under teksten har alt det konkrete. Hold deg til en generell, varm ` +
    `årstidsstemning som passer måneden.`,
    "",
    `Eksempel (for en annen måned – følg formen og tonen, ikke det konkrete innholdet):`,
    "---",
    `Snart er det februar, og selv om vinteren fortsatt holder et godt grep, er det noe ` +
    `fint med de lange, rolige kveldene. Vi håper dere får kost dere med varm drikke og ` +
    `godt selskap i tiden som kommer.`,
    "",
    `Som alltid er det noen datoer verdt å merke seg i måneden som kommer – ta en titt nedenfor.`,
    "---",
    "",
    `Nå skriver du en tilsvarende tekst for ${when}. Svar kun med selve teksten.`,
  ].join("\n");
}

/**
 * Prompt for the local model to suggest the email's heading: short, slightly
 * abstract and seasonal, never factual. Like `buildPrompt` it passes no event
 * data at all, so the model cannot leak or confabulate names and dates.
 */
export function buildTitlePrompt(month: MonthRef): string {
  const when = `${monthName(month.month, "nb")} ${month.year}`;
  return [
    `Foreslå en tittel til et privat månedlig familienyhetsbrev som sendes rett før ` +
    `${when} begynner. Nyhetsbrevet handler om månedens bursdager og merkedager i familien.`,
    "",
    `Tittelen skal være på norsk (bokmål), kort (3–6 ord), leken og litt abstrakt – ` +
    `gjerne med et bilde fra årstiden eller månedens stemning. Ikke bruk navn, datoer, ` +
    `tall eller årstall, og ikke ordet «nyhetsbrev».`,
    "",
    `Eksempler på formen (for andre måneder – ikke gjenbruk dem):`,
    `- Lysere kvelder i vente`,
    `- Kakelys og vårtegn`,
    `- Måneden som samler oss`,
    "",
    `Svar med kun selve tittelen, på én linje, uten anførselstegn eller punktum.`,
  ].join("\n");
}

/**
 * A model-suggested title for the month, or null (no writer / failure / junk
 * output) — callers fall back to `defaultTitle`. Output is squeezed to the first
 * line and rejected when it doesn't look like a title.
 */
async function writeTitle(
  introWriter: IntroWriter | null | undefined,
  month: MonthRef,
): Promise<string | null> {
  if (!introWriter) return null;
  const key = monthKey(month);
  try {
    const out = stripReasoning(await introWriter.write(buildTitlePrompt(month)));
    const title = out
      .split("\n").map((line) => line.trim()).find(Boolean)
      ?.replace(/^[-–•#*\s]+/, "")
      .replace(/^[«"'‘“]+|[»"'’”]+$/g, "")
      .replace(/[.!]+$/, "")
      .trim() ?? "";
    if (!title || title.length > 60) {
      console.warn(`[newsletter] ${key}: unusable title suggestion → default.`);
      return null;
    }
    console.info(`[newsletter] ${key}: title suggestion "${title}".`);
    return title;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[newsletter] ${key}: title suggestion failed → default: ${reason}`);
    return null;
  }
}

/** The model's text without its reasoning, or null when there is none to use. */
async function writeIntro(
  introWriter: IntroWriter | null | undefined,
  month: MonthRef,
  onModelEvent?: (event: WriteEvent) => void,
): Promise<string | null> {
  if (!introWriter) return null;
  const key = monthKey(month);
  const started = Date.now();
  const seconds = () => ((Date.now() - started) / 1000).toFixed(1);
  console.info(`[newsletter] ${key}: writing with the local model…`);
  try {
    const out = stripReasoning(await introWriter.write(buildPrompt(month), onModelEvent));
    if (out && out.length <= MAX_INTRO) {
      console.info(`[newsletter] ${key}: text ready in ${seconds()}s.`);
      return out;
    }
    console.warn(`[newsletter] ${key}: no usable text after ${seconds()}s → default.`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`[newsletter] ${key}: model failed after ${seconds()}s → default: ${reason}`);
  }
  return null;
}

export interface UnseenName {
  name: string;
  /** How many of the readers can't see this person. */
  readers: number;
}

/**
 * People the shared text seems to name although some reader can't see them, for
 * an admin to check before sending. First names count, so it can be wrong. It
 * leaves out lists other people keep to themselves: the answer would tell the
 * admin who is on them.
 */
export function unseenNames(
  issue: Pick<NewsletterIssue, "subject" | "title" | "intro">,
  family: Family,
  readers: Viewer[],
  admin: Viewer,
): UnseenName[] {
  const words = new Set(
    `${issue.subject} ${issue.title ?? ""} ${issue.intro}`.split(/[^\p{L}\p{M}-]+/u)
      // "Karis bursdag" names Kari too.
      .flatMap((word) => [word, word.replace(/s$/, "")]),
  );
  const known = new Set(visibleGroups(family.groups, admin).map((group) => group.key));
  const seenBy = readers.map((reader) => accessibleKeys(reader, family.groups));
  return family.people
    .filter((person) => known.has(person.affiliation) && words.has(person.name.split(/\s+/)[0]))
    .map((person) => ({
      name: person.name,
      readers: seenBy.filter((groups) => !groups.has(person.affiliation)).length,
    }))
    .filter((entry) => entry.readers > 0);
}

// --- Issues ---

/** Long enough for any introduction, and small enough that a whole mail fits in one record. */
const MAX_INTRO = 6000;
const MAX_LINE = 200;

const FROZEN = "this newsletter has been sent and can no longer change";

/**
 * The issue for `month`, made unless there already is one: `created` says which.
 * The month is its id, so two requests at once still leave one issue.
 */
export async function createIssue(
  store: Store,
  month: MonthRef,
  actor: string,
  introWriter?: IntroWriter | null,
): Promise<{ issue: NewsletterIssue; created: boolean }> {
  const id = monthKey(month);
  const existing = await store.getNewsletterIssue(id);
  if (existing) return { issue: existing, created: false };
  const intro = await writeIntro(introWriter, month);
  const title = await writeTitle(introWriter, month);
  const now = new Date().toISOString();
  const issue: NewsletterIssue = {
    id,
    month: id,
    subject: defaultSubject(month),
    title: title ?? undefined,
    intro: intro ?? defaultIntro(month),
    createdAt: now,
    updatedAt: now,
    status: "draft",
  };
  if (!await store.createNewsletterIssue(issue)) {
    return { issue: (await store.getNewsletterIssue(id)) ?? issue, created: false };
  }
  await store.appendAudit({
    at: now,
    actor,
    action: "newsletter_generate",
    targetId: id,
    detail: `Made the newsletter for ${id}`,
  });
  return { issue, created: true };
}

export async function editableIssue(store: Store, id: string): Promise<NewsletterIssue> {
  const issue = await store.getNewsletterIssue(id);
  if (!issue) throw new ValidationError("newsletter not found");
  if (issue.status !== "draft") throw new ValidationError(FROZEN);
  return issue;
}

export function issueMonth(issue: Pick<NewsletterIssue, "month">): MonthRef {
  const month = parseMonthKey(issue.month);
  if (!month) throw new ValidationError(`the newsletter has an invalid month "${issue.month}"`);
  return month;
}

/**
 * Change an issue that is still a draft when the write lands, however long the
 * caller took to work out the change. One that somebody sent meanwhile stays
 * exactly as it was sent.
 */
async function changeIssue(
  store: Store,
  id: string,
  change: Pick<NewsletterIssue, "subject" | "title" | "intro">,
): Promise<NewsletterIssue> {
  const next = await store.updateNewsletterIssue(
    id,
    (current) =>
      current.status === "draft"
        ? { ...current, ...change, updatedAt: new Date().toISOString() }
        : null,
  );
  if (!next) throw new ValidationError(FROZEN);
  return next;
}

/** Save an admin's edits to the text everyone gets. */
export async function updateIssue(
  store: Store,
  id: string,
  input: { subject: string; title?: string; intro: string },
  actor: string,
): Promise<NewsletterIssue> {
  await editableIssue(store, id);
  const subject = input.subject.trim();
  const title = input.title?.trim();
  const intro = input.intro.trim();
  if (!subject) throw new ValidationError("subject is required");
  if (subject.length > MAX_LINE || (title?.length ?? 0) > MAX_LINE) {
    throw new ValidationError(`subject and title can be at most ${MAX_LINE} characters`);
  }
  if (intro.length > MAX_INTRO) {
    throw new ValidationError(`the text can be at most ${MAX_INTRO} characters`);
  }
  const next = await changeIssue(store, id, { subject, title: title || undefined, intro });
  await store.appendAudit({
    at: next.updatedAt,
    actor,
    action: "newsletter_edit",
    targetId: id,
    detail: `Edited the newsletter for ${next.month}`,
  });
  return next;
}

/** Milestones reported by `rewriteIssue`, in order, to drive a progress UI. */
export type RewriteStep = "written" | "titled" | "saved";

/**
 * Replace subject, title and text with new ones from `introWriter` (local
 * model), discarding manual edits. `onProgress` fires as each milestone
 * completes; `onModelEvent` forwards the raw model request and streamed tokens,
 * so the UI can show a live log.
 */
export async function rewriteIssue(
  store: Store,
  id: string,
  actor: string,
  introWriter?: IntroWriter | null,
  onProgress?: (step: RewriteStep) => void,
  onModelEvent?: (event: WriteEvent) => void,
): Promise<NewsletterIssue> {
  const month = issueMonth(await editableIssue(store, id));
  const intro = await writeIntro(introWriter, month, onModelEvent);
  onProgress?.("written");
  // The title call is short and not streamed to the log drawer: its tokens would
  // interleave with the text's thinking/answer split.
  const title = await writeTitle(introWriter, month);
  onProgress?.("titled");
  // The model takes a while, so somebody may have sent the issue since we read it.
  const next = await changeIssue(store, id, {
    subject: defaultSubject(month),
    title: title ?? undefined,
    intro: intro ?? defaultIntro(month),
  });
  await store.appendAudit({
    at: next.updatedAt,
    actor,
    action: "newsletter_regenerate",
    targetId: id,
    detail: `Rewrote the newsletter for ${next.month}`,
  });
  onProgress?.("saved");
  return next;
}

// --- The email ---

/**
 * Render Markdown to HTML for email or preview. Same as gfm's `render`, but
 * strips the clickable heading anchors it injects (an octicon
 * `<a class="anchor" href="#…">`): a docs affordance that's just a broken
 * in-email fragment link in a newsletter.
 */
export function renderNewsletterHtml(markdown: string): string {
  return render(markdown).replaceAll(/<a class="anchor"[\s\S]*?<\/a>/g, "");
}

/** The part of an issue that everyone gets. */
export type IssueText = Pick<NewsletterIssue, "month" | "subject" | "title" | "intro">;

export interface MailLinks {
  profile: string;
  unsubscribe: string;
}

/**
 * One reader's copy: a hello by name, the text everyone gets, and their own
 * list, all but the text in their language. The subject and title an admin wrote
 * are Norwegian, so readers of another language get the standard ones.
 */
export function renderIssue(
  issue: IssueText,
  dates: MonthDates,
  readerName: string,
  locale: Locale,
  links: MailLinks,
): { subject: string; text: string; html: string } {
  const month = issueMonth(issue);
  const own = locale === DEFAULT_LOCALE;
  const say = (key: string, params?: Record<string, string | number>) =>
    translate(locale, `newsletter.mail.${key}`, params);
  const hello = translate(locale, "email.greeting", { name: readerName.trim().split(/\s+/)[0] });
  const body = [hello, issue.intro.trim(), renderDates(month, dates, locale), say("signOff")]
    .filter(Boolean).join("\n\n");
  return {
    subject: own ? issue.subject : defaultSubject(month, locale),
    text: [
      body,
      "—",
      say("why"),
      `${say("unsubscribe")}: ${links.unsubscribe}`,
      `${say("profile")}: ${links.profile}`,
    ].join("\n\n"),
    html: fillNewsletterEmail({
      locale,
      kicker: translate(locale, "app.name").toUpperCase(),
      preview: say("preview"),
      title: (own && issue.title) || defaultTitle(month, locale),
      issue: say("issue", {
        number: month.month,
        month: monthName(month.month, locale),
        year: month.year,
      }),
      content: renderNewsletterHtml(body),
      why: say("why"),
      unsubscribe: say("unsubscribe"),
      unsubscribe_url: links.unsubscribe,
      profile: say("profile"),
      profile_url: links.profile,
    }),
  };
}

export function readerLocale(viewer: Viewer): Locale {
  return viewer.locale ?? DEFAULT_LOCALE;
}

/** Where links in mail point, without a trailing slash. "" when it isn't set. */
export function mailBaseUrl(): string {
  return (Deno.env.get("BASE_URL") ?? "").replace(/\/+$/, "");
}

export function profileUrl(): string {
  return `${mailBaseUrl()}/profile`;
}

/** Links for a copy that is only looked at, where nobody should be unsubscribed. */
export function previewLinks(): MailLinks {
  return { profile: profileUrl(), unsubscribe: profileUrl() };
}

/**
 * The email as an admin sees it before sending: their own copy, in Norwegian
 * since that is what they edit. Never render another reader's for them, since a
 * list can hold people only that reader knows of.
 */
export function renderPreview(issue: IssueText, admin: Viewer, family: Family): string {
  const dates = readerDates(admin, family, issueMonth(issue));
  return renderIssue(issue, dates, admin.name, DEFAULT_LOCALE, previewLinks()).html;
}

// --- Subscription preferences ---

/**
 * Subscribe the viewer to the monthly email. It goes to their own address, once
 * confirmed, and covers the groups they have access to, so there is nothing to
 * choose here. Subscribing again just refreshes `updatedAt`.
 */
export async function setNewsletterPreference(store: Store, viewer: Viewer): Promise<Viewer> {
  const email = normalizeEmail(viewer.email);
  const now = new Date().toISOString();
  const next = await store.updateViewer(viewer.id, (current) => ({
    ...current,
    newsletter: {
      subscribedAt: current.newsletter?.subscribedAt ?? now,
      updatedAt: now,
    },
  }));
  if (!next) throw new ValidationError("viewer not found");
  await store.appendAudit({
    at: now,
    actor: viewer.name,
    action: viewer.newsletter ? "newsletter_update" : "newsletter_subscribe",
    detail: `Monthly email to ${email}`,
  });
  return next;
}

/**
 * Unsubscribe immediately. No-op when not subscribed. `actor` defaults to the
 * viewer themselves (self-service unsubscribe); pass the admin's name when
 * removing another viewer's subscription instead.
 */
export async function clearNewsletterPreference(
  store: Store,
  viewer: Viewer,
  actor = viewer.name,
): Promise<Viewer> {
  if (!viewer.newsletter) return viewer;
  const next = await store.updateViewer(viewer.id, ({ newsletter: _, ...rest }) => rest);
  if (!next) throw new ValidationError("viewer not found");
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "newsletter_unsubscribe",
    detail: actor === viewer.name ? undefined : `Removed ${viewer.name}'s subscription`,
  });
  return next;
}
