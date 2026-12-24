/**
 * The example issue members can look at before they sign up. Everything in it is
 * made up: it must never read stored drafts, people or events, since those
 * belong to somebody's branch or list.
 */

import type { FamilyEvent, NewsletterDraft, Person } from "./model.ts";
import {
  BIRTHDAY_LIST_TOKEN,
  birthdaysForMonth,
  buildBody,
  defaultSubject,
  monthKey,
  monthOccasions,
  monthRemembrances,
} from "./newsletter.ts";

const MONTH = { year: 2026, month: 6 };
const BRANCH = "eksempel";

function person(id: string, name: string, born: string, died: string | null = null): Person {
  return { id, name, born, died, affiliation: BRANCH, notes: "" };
}

const PEOPLE: Person[] = [
  person("emil", "Emil", "2018-06-04"),
  person("kari", "Kari", "1986-06-11"),
  person("astrid", "Astrid", "1946-06-19"),
  person("halvor", "Halvor", "06-27"),
  person("odd", "Odd", "1938-02-08", "2016-06-14"),
];

const EVENTS: FamilyEvent[] = [
  {
    id: "bryllup",
    title: "Kari og Halvor",
    kind: "wedding",
    date: "2011-06-25",
    groups: [BRANCH],
    notes: "",
  },
];

const PROSE = `Hei, kjære familie!

Snart er det juni, med lyse kvelder og de første jordbærene. Vi håper dere får tid til å være ute, gjerne sammen.

Her er dagene det er verdt å huske i måneden som kommer.

${BIRTHDAY_LIST_TOKEN}

Ta gjerne en telefon til den som har bursdag. Det gleder mer enn man tror.`;

export const EXAMPLE_ISSUE: Pick<NewsletterDraft, "month" | "subject" | "title" | "body"> = {
  month: monthKey(MONTH),
  subject: defaultSubject(MONTH),
  title: "Jordbær og lyse kvelder",
  body: buildBody(
    MONTH,
    birthdaysForMonth(PEOPLE, MONTH, [BRANCH]),
    monthRemembrances(PEOPLE, MONTH, [BRANCH]),
    monthOccasions(EVENTS, MONTH, [BRANCH]),
    PROSE,
  ),
};
