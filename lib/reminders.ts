/**
 * "Bursdag i morgen": a mail the day before a birthday, for members who switch
 * it on. One a day at most, with everyone they can see who has a birthday
 * tomorrow. This file holds the choice and the content; `reminder_send.ts`
 * sends it.
 */

import { accessibleKeys } from "./access.ts";
import { dateKey } from "./dates.ts";
import { type RenderedEmail, renderTransactionalEmail } from "./email_template.ts";
import { type Locale, localeTag, translate } from "./i18n.ts";
import { mailAddress } from "./members.ts";
import { type CalDate, type Viewer, viewerIsActive } from "./model.ts";
import {
  birthdaysForMonth,
  type Family,
  mailBaseUrl,
  type MonthBirthday,
  readerLocale,
} from "./newsletter.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

/** Whether this member wants the mail and can be sent it. The launch stage is asked separately. */
export function wantsReminders(viewer: Viewer): boolean {
  return viewerIsActive(viewer) && Boolean(viewer.remindersSince) && mailAddress(viewer) !== null;
}

/** Switch the mail on or off. Does nothing when it is that way already. */
export async function setReminders(store: Store, viewer: Viewer, on: boolean): Promise<void> {
  if (on && !mailAddress(viewer)) {
    throw new ValidationError("confirm the email address first", {
      key: "validation.emailUnconfirmed",
    });
  }
  const at = new Date().toISOString();
  const changed = await store.updateViewer(viewer.id, (current) => {
    if (Boolean(current.remindersSince) === on) return null;
    const { remindersSince: _, ...rest } = current;
    return on ? { ...rest, remindersSince: at } : rest;
  });
  if (!changed) return;
  await store.appendAudit({
    at,
    actor: viewer.name,
    action: on ? "reminders_subscribe" : "reminders_unsubscribe",
    targetId: viewer.id,
  });
}

/** The living whom `viewer` can see and who have a birthday on `day`. */
export function birthdaysOn(day: CalDate, viewer: Viewer, family: Family): MonthBirthday[] {
  const groups = [...accessibleKeys(viewer, family.groups)];
  return birthdaysForMonth(family.people, day, groups)
    .filter((birthday) => birthday.day === day.day && !birthday.deceased);
}

/** The mail about birthdays on `day`, which is tomorrow for whoever reads it. */
export function renderReminder(
  viewer: Viewer,
  day: CalDate,
  birthdays: MonthBirthday[],
  unsubscribe: string,
): RenderedEmail {
  const locale: Locale = readerLocale(viewer);
  const say = (key: string, params?: Record<string, string | number>) =>
    translate(locale, `reminders.mail.${key}`, params);
  const tag = localeTag(locale);
  const date = new Intl.DateTimeFormat(tag, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${dateKey(day)}T00:00:00Z`));
  const names = new Intl.ListFormat(tag).format(birthdays.map(({ name }) => name));
  return renderTransactionalEmail({
    subject: say("subject", { names }),
    greeting: translate(locale, "email.greeting", { name: viewer.name.trim().split(/\s+/)[0] }),
    paragraphs: [
      say("intro", { date }),
      ...birthdays.map(({ name, age }) =>
        age === null ? say("hasBirthday", { name }) : say("turns", { name, age })
      ),
    ],
    actions: [{ label: say("open"), url: `${mailBaseUrl()}/calendar/` }],
    footnote: say("why"),
    footnoteLink: { label: say("unsubscribe"), url: unsubscribe },
  }, locale);
}
