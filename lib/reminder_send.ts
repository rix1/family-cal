/**
 * Sends the "Bursdag i morgen" mails, called every few minutes by
 * `reminder_scheduler.ts`. A call sends what is missing and nothing else, so a
 * server that slept or restarted simply catches up. What has been sent is
 * recorded per member and day (`ReminderDelivery`), with the same rules as the
 * newsletter (`delivery.ts`).
 */

import { addDays, dateKey, osloHour, osloToday, osloTodayKey } from "./dates.ts";
import { canTry, type Clock, deliveryKey, systemClock, tryDelivery } from "./delivery.ts";
import { type EmailSender, mailProblem } from "./email.ts";
import { flagStage, stageCovers } from "./flags.ts";
import { mailAddress } from "./members.ts";
import type { CalDate, ReminderDelivery } from "./model.ts";
import { loadFamily } from "./newsletter.ts";
import { birthdaysOn, renderReminder, wantsReminders } from "./reminders.ts";
import type { Store } from "./store.ts";
import { hashToken } from "./tokens.ts";
import { unsubscribeHeaders, unsubscribeLinkProblem, unsubscribeUrl } from "./unsubscribe.ts";

/** The hours, Oslo time, in which mail about tomorrow may go out. */
const FROM_HOUR = 8;
const TO_HOUR = 20;

/** A refused mail is worth another try the same day, but not at every check. */
export const RETRY_REFUSED_MS = 60 * 60 * 1000;

/** Whether mail that says "tomorrow" on `today` may go out now. */
function mayGoOut(today: CalDate, now: Date): boolean {
  const hour = osloHour(now);
  return hour >= FROM_HOUR && hour < TO_HOUR && osloTodayKey(now) === dateKey(today);
}

/** Why no reminder can be sent, for an admin to read; null when they can. */
export function reminderProblem(): string | null {
  return mailProblem() ?? unsubscribeLinkProblem();
}

/**
 * Mail every member who should have today's reminder and hasn't got it. Safe to
 * call at any time, and from several processes at once.
 */
export async function sendReminders(
  store: Store,
  sender: EmailSender,
  clock: Clock = systemClock,
): Promise<void> {
  const today = osloToday(clock());
  if (!mayGoOut(today, clock()) || await flagStage(store, "reminders") === "off") return;
  for (const viewer of await store.listViewers()) {
    if (!wantsReminders(viewer)) continue;
    try {
      await remind(store, viewer.id, today, sender, clock);
    } catch (error) {
      console.error("[reminders] one member was passed over:", error);
    }
  }
}

async function remind(
  store: Store,
  viewerId: string,
  today: CalDate,
  sender: EmailSender,
  clock: Clock,
): Promise<void> {
  const day = dateKey(today);
  const earlier = await store.getReminder(day, viewerId);
  if (earlier && !canTry(earlier, clock())) return;
  // Read again for every mail: a stage switched back, the switch turned off or a
  // list no longer shared takes effect in the middle of a run.
  const [viewer, stage, family] = await Promise.all([
    store.getViewer(viewerId),
    flagStage(store, "reminders"),
    loadFamily(store),
  ]);
  if (!viewer || !wantsReminders(viewer) || !stageCovers(stage, viewer)) return;
  const tomorrow = addDays(today, 1);
  const birthdays = birthdaysOn(tomorrow, viewer, family);
  if (!birthdays.length) return;

  const unsubscribe = await unsubscribeUrl("reminders", viewer);
  const message = {
    to: mailAddress(viewer)!,
    ...renderReminder(viewer, tomorrow, birthdays, unsubscribe),
    headers: unsubscribeHeaders(unsubscribe),
  };
  // Enough to tell whether a mail in doubt would be repeated exactly, without
  // storing who is on somebody's list.
  const contentHash = await hashToken(JSON.stringify(message));

  const outcome = await tryDelivery<ReminderDelivery>({
    update: (change) =>
      store.updateReminder(
        day,
        viewerId,
        (current) => change(current ?? { viewerId, day, status: "pending", contentHash }),
      ),
    decide: (delivery, inDoubt) => {
      // The machine may have slept in the middle of a run.
      if (!mayGoOut(today, clock())) return "leave";
      if (inDoubt) return delivery.contentHash === contentHash ? "send" : "leave";
      const wait = delivery.status === "failed" &&
        clock().getTime() - Date.parse(delivery.triedAt ?? "") < RETRY_REFUSED_MS;
      return wait ? "leave" : { contentHash };
    },
    send: (claimed) =>
      sender.send({
        ...message,
        idempotencyKey: deliveryKey(`reminder/${day}/${viewerId}`, claimed),
      }),
    clock,
  });
  if (outcome && outcome.status !== "sent") {
    console.error(`[reminders] ${day}: one mail ${outcome.status}: ${outcome.error}`);
  }
}
