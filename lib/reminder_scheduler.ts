/**
 * Runs the birthday reminders inside the server, so there is no job to set up.
 * It looks every few minutes instead of waiting for 08:00: a machine that slept
 * or restarted then catches up by itself. Claims in the database keep two
 * processes from sending the same mail (`reminder_send.ts`).
 */

import { getStore } from "./db.ts";
import { type Clock, systemClock } from "./delivery.ts";
import { type EmailSender, getEmailSender } from "./email.ts";
import { environment } from "./env.ts";
import { reminderProblem, sendReminders } from "./reminder_send.ts";
import type { Store } from "./store.ts";

const CHECK_EVERY_MS = 5 * 60 * 1000;

/**
 * Whether this process is the live server. Vite sets `import.meta.env.PROD` in
 * a built bundle only, so tests and scripts, which run the source, don't
 * qualify, and nor does the dev server. KV_PATH means that somebody is looking
 * at a copy of the database, which must not mail the family.
 */
export function isLiveServer(built = Boolean(import.meta.env?.PROD)): boolean {
  return built && environment() === "PROD" && !Deno.env.get("KV_PATH");
}

/** One look at whether anything should be sent. Never throws. */
export async function checkReminders(
  open: () => Promise<Store>,
  sender: () => EmailSender,
  clock: Clock = systemClock,
): Promise<void> {
  try {
    const store = await open();
    let problem = reminderProblem();
    if (!problem) {
      try {
        await sendReminders(store, sender(), clock);
      } catch (error) {
        console.error("[reminders] the check failed:", error);
        problem = "The last check failed. The server log says why.";
      }
    }
    await store.setReminderCheck({ at: clock().toISOString(), problem: problem ?? undefined });
  } catch (error) {
    console.error("[reminders] the check failed:", error);
  }
}

/** Start looking, now and every few minutes. Does nothing outside the live server. */
export function startReminders(): void {
  if (!isLiveServer()) return;
  let checking = false;
  const check = async () => {
    // A slow provider can make a check outlast the interval.
    if (checking) return;
    checking = true;
    await checkReminders(getStore, getEmailSender);
    checking = false;
  };
  setInterval(check, CHECK_EVERY_MS);
  check();
}
