/**
 * Monthly "prepare + notify" job (run by a scheduled job — see docs/self-hosting.md).
 *
 * Makes next month's newsletter unless it is there already, with the greeting
 * drafted by the local model, then emails every admin a link to review and send
 * it. It never sends to the family; a human clicks Send in /admin/newsletters.
 * It follows the newsletter's launch stage (/admin/features/): nothing is made
 * when nobody it covers would get it.
 *
 * Follows ENVIRONMENT, unlike the other scripts (see `target.ts`).
 */

import { getStore } from "@/lib/db.ts";
import { getEmailSender } from "@/lib/email.ts";
import { getIntroWriter } from "@/lib/intro_writer.ts";
import { prepareNextIssue } from "@/lib/newsletter_send.ts";

const store = await getStore();
const result = await prepareNextIssue(store, getEmailSender(), getIntroWriter())
  .finally(() => store.close());
if (result.stage === "off") {
  console.log("The newsletter is switched off, so nothing was prepared.");
} else if (result.created) {
  console.log(`Prepared the newsletter for ${result.month} (stage: ${result.stage}).`);
  console.log(`Notified ${result.notified} admin(s).`);
} else {
  console.log(`Nothing to prepare for ${result.month}: it exists, or nobody would get it.`);
}
