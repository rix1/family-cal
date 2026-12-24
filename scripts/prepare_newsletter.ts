/**
 * Monthly "prepare + notify" job (run by a scheduled job — see docs/self-hosting.md).
 *
 * Idempotently generates next month's newsletter draft(s), with the intro
 * drafted by the local model, then emails every admin a link to review and
 * send. It never sends to the family; a human clicks Send in /admin/newsletters.
 * Who gets a draft follows the newsletter's launch stage (/admin/features/), and
 * while that is "off" this does nothing.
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
} else {
  console.log(`Prepared ${result.drafts} draft(s) for ${result.month} (stage: ${result.stage}).`);
  if (result.notified) console.log(`Notified ${result.notified} admin(s).`);
}
