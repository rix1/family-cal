/**
 * Sending newsletter issues, so that a crash, a double click or a failing mail
 * provider can neither lose a mail unnoticed nor deliver one twice.
 *
 * 1. The issue is claimed in one atomic step: "draft" becomes "sending", which
 *    freezes the content and the list of recipients.
 * 2. Each recipient is claimed right before their mail goes out, and the outcome
 *    is recorded right after. Two runs at once share the list between them.
 * 3. When nobody is left to try, the issue becomes "sent". Until then it can be
 *    continued with `resumeSend`, which only touches those who did not get it.
 *
 * A mail with an unknown outcome is repeated with the same idempotency key, and
 * only for as long as the provider remembers that key.
 */

import {
  type EmailMessage,
  EmailRefusedError,
  type EmailSender,
  IDEMPOTENCY_WINDOW_MS,
} from "./email.ts";
import { featureEnabled, flagStage, type Stage, stageCovers } from "./flags.ts";
import type { IntroWriter } from "./intro_writer.ts";
import { mailAddress } from "./members.ts";
import type { GroupInfo, NewsletterDelivery, NewsletterDraft, Viewer } from "./model.ts";
import { viewerIsActive } from "./model.ts";
import {
  addMonths,
  draftRecipients,
  editableDraft,
  generateMissingDrafts,
  monthKey,
  newsletterProfileUrl,
  osloToday,
  renderNewsletterEmail,
  viewerSegment,
} from "./newsletter.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

/** After this long without an outcome, the run that claimed a recipient is dead. */
export const RUN_LEASE_MS = 5 * 60 * 1000;

const SWITCHED_OFF = "the newsletter is switched off, so nothing can be sent";

type Clock = () => Date;
const systemClock: Clock = () => new Date();

/** Send a draft to its current recipients. An issue can be started only once. */
export async function sendDraft(
  store: Store,
  id: string,
  actor: string,
  sender: EmailSender,
  clock: Clock = systemClock,
): Promise<NewsletterDraft> {
  const draft = await editableDraft(store, id);
  const stage = await flagStage(store, "newsletter");
  if (stage === "off") throw new ValidationError(SWITCHED_OFF);
  const recipients = draftRecipients(
    await store.listViewers(),
    draft,
    stage,
    await store.listGroups(),
  );
  if (!recipients.length) throw new ValidationError("nobody would receive this newsletter");

  // One entry per address: two people who share one get one copy.
  const deliveries = new Map<string, NewsletterDelivery>();
  for (const recipient of recipients) {
    const email = mailAddress(recipient)!;
    if (deliveries.has(email)) continue;
    deliveries.set(email, { name: recipient.name, email, status: "pending" });
  }
  const claimed = await store.updateNewsletterDraft(id, (current) =>
    current.status === "draft"
      ? {
        ...current,
        status: "sending",
        sentBy: actor,
        deliveries: [...deliveries.values()],
        updatedAt: clock().toISOString(),
      }
      : null);
  if (!claimed) throw new ValidationError("this newsletter is already being sent");
  return await deliver(store, claimed, actor, sender, clock);
}

/** Continue an issue that was interrupted or where some mails failed. */
export async function resumeSend(
  store: Store,
  id: string,
  actor: string,
  sender: EmailSender,
  clock: Clock = systemClock,
): Promise<NewsletterDraft> {
  const issue = await store.getNewsletterDraft(id);
  if (issue?.status !== "sending") {
    throw new ValidationError("this newsletter has nothing left to send");
  }
  if (await flagStage(store, "newsletter") === "off") throw new ValidationError(SWITCHED_OFF);
  return await deliver(store, issue, actor, sender, clock);
}

async function deliver(
  store: Store,
  issue: NewsletterDraft,
  actor: string,
  sender: EmailSender,
  clock: Clock,
): Promise<NewsletterDraft> {
  for (const { email } of issue.deliveries ?? []) {
    // Asked again for every mail: a stage switched back, or somebody
    // unsubscribing, takes effect in the middle of a run.
    const [viewers, groups, stage] = await Promise.all([
      store.listViewers(),
      store.listGroups(),
      flagStage(store, "newsletter"),
    ]);
    const wanting = viewers.filter((viewer) => wants(viewer, groups, issue, email));
    const covered = wanting.some((viewer) => stageCovers(stage, viewer));
    // Outside the stage for now, so they wait: the issue can be continued later.
    if (wanting.length && !covered) continue;

    let inDoubt = false;
    const claimed = await updateDelivery(store, issue.id, email, clock, (delivery) => {
      if (!canTry(delivery, clock())) return null;
      if (!covered) return { ...delivery, status: "skipped", error: undefined };
      inDoubt = delivery.status === "unclear" || delivery.status === "sending";
      const now = clock().toISOString();
      return {
        ...delivery,
        status: "sending",
        firstTriedAt: delivery.firstTriedAt ?? now,
        triedAt: now,
        error: undefined,
      };
    });
    if (claimed?.status !== "sending") continue;

    let outcome: Partial<NewsletterDelivery>;
    try {
      await sender.send({
        ...newsletterMessage(issue, email, issue.subject),
        idempotencyKey: await deliveryKey(issue.id, claimed),
      });
      outcome = { status: "sent" };
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      // A refusal says nothing about an earlier try that never got an answer.
      outcome = error instanceof EmailRefusedError && !inDoubt
        ? {
          status: "failed",
          error: reason,
          refusals: (claimed.refusals ?? 0) + 1,
          firstTriedAt: undefined,
        }
        : { status: "unclear", error: reason };
      console.error(`[newsletter] ${issue.month}: one mail ${outcome.status}: ${reason}`);
    }
    await updateDelivery(store, issue.id, email, clock, (delivery) => ({
      ...delivery,
      ...outcome,
    }));
  }
  return await finish(store, issue.id, actor, clock);
}

/** Still a member, still signed up with this address, still in the issue's audience. */
function wants(
  viewer: Viewer,
  groups: GroupInfo[],
  issue: NewsletterDraft,
  email: string,
): boolean {
  return viewerIsActive(viewer) && Boolean(viewer.newsletter) && mailAddress(viewer) === email &&
    viewerSegment(viewer, groups) === issue.segment;
}

/** Whether a mail to this recipient may go out now without risking a second copy. */
export function canTry(delivery: NewsletterDelivery, now: Date): boolean {
  const since = (at: string | undefined) => at ? now.getTime() - Date.parse(at) : Infinity;
  switch (delivery.status) {
    case "pending":
    case "failed":
      return true;
    case "unclear":
      return since(delivery.firstTriedAt) < IDEMPOTENCY_WINDOW_MS;
    case "sending":
      return since(delivery.triedAt) > RUN_LEASE_MS &&
        since(delivery.firstTriedAt) < IDEMPOTENCY_WINDOW_MS;
    case "sent":
    case "skipped":
      return false;
  }
}

/** Whether another run is mailing this recipient right now. */
function inProgress(delivery: NewsletterDelivery, now: Date): boolean {
  return delivery.status === "sending" &&
    now.getTime() - Date.parse(delivery.triedAt ?? "") <= RUN_LEASE_MS;
}

/** Whether a run is working through the issue, as far as one can tell from outside. */
export function sendInProgress(issue: NewsletterDraft, now = new Date()): boolean {
  if (issue.status !== "sending") return false;
  const recent = now.getTime() - Date.parse(issue.updatedAt) <= RUN_LEASE_MS;
  return (issue.deliveries ?? []).some((delivery) =>
    inProgress(delivery, now) || (recent && delivery.status === "pending")
  );
}

async function updateDelivery(
  store: Store,
  id: string,
  email: string,
  clock: Clock,
  change: (delivery: NewsletterDelivery) => NewsletterDelivery | null,
): Promise<NewsletterDelivery | null> {
  let changed: NewsletterDelivery | null = null;
  const issue = await store.updateNewsletterDraft(id, (current) => {
    const delivery = current.deliveries?.find((entry) => entry.email === email);
    changed = delivery ? change(delivery) : null;
    if (!changed) return null;
    const next = changed;
    return {
      ...current,
      deliveries: current.deliveries!.map((entry) => entry.email === email ? next : entry),
      updatedAt: clock().toISOString(),
    };
  });
  return issue ? changed : null;
}

/** Mark the issue "sent" when there is nobody left to try, and log how it went. */
async function finish(
  store: Store,
  id: string,
  actor: string,
  clock: Clock,
): Promise<NewsletterDraft> {
  const now = clock();
  const done = await store.updateNewsletterDraft(id, (current) => {
    const deliveries = current.deliveries ?? [];
    if (current.status !== "sending") return null;
    if (deliveries.some((entry) => canTry(entry, now) || inProgress(entry, now))) return null;
    return {
      ...current,
      status: "sent",
      sentAt: now.toISOString(),
      recipientCount: deliveries.filter((entry) => entry.status === "sent").length,
      updatedAt: now.toISOString(),
    };
  });
  const issue = done ?? await store.getNewsletterDraft(id);
  if (!issue) throw new ValidationError("the newsletter was deleted while it was being sent");
  const count = (status: NewsletterDelivery["status"]) =>
    (issue.deliveries ?? []).filter((entry) => entry.status === status).length;
  const total = issue.deliveries?.length ?? 0;
  await store.appendAudit({
    at: now.toISOString(),
    actor,
    action: "newsletter_sent",
    targetId: id,
    detail: `Sent ${issue.month} (${issue.segment}) to ${count("sent")} of ${total} recipients` +
      (done ? "" : ", not finished"),
  });
  return issue;
}

/**
 * Mail the draft's current content to the admin who asked, as a preview. Only
 * ever to their own address, so a test cannot reach anyone the launch stage
 * keeps out. Does not touch the draft or its recipients.
 */
export async function sendTestDraft(
  store: Store,
  id: string,
  admin: Viewer,
  sender: EmailSender,
): Promise<string> {
  if (!await featureEnabled(store, "newsletter", admin)) throw new ValidationError(SWITCHED_OFF);
  const draft = await editableDraft(store, id);
  const email = mailAddress(admin);
  if (!email) throw new ValidationError("confirm your own email address on your profile first");
  await sender.send(newsletterMessage(draft, email, `[Test] ${draft.subject}`));
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: admin.name,
    action: "newsletter_test_send",
    targetId: id,
    detail: `Sent a test of ${draft.month} (${draft.segment}) to themselves`,
  });
  return email;
}

/**
 * Delete a draft or the record of a sent issue. Refused while a run is mailing
 * it: the record is what keeps anyone from getting two copies.
 */
export async function deleteDraft(store: Store, id: string, actor: string): Promise<void> {
  const deleted = await store.deleteNewsletterDraft(id, (draft) => !sendInProgress(draft));
  if (!deleted) {
    throw new ValidationError(
      await store.getNewsletterDraft(id)
        ? "this newsletter is being sent; wait until it is done"
        : "newsletter draft not found",
    );
  }
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "newsletter_delete",
    targetId: id,
    detail: `Deleted ${deleted.status} for ${deleted.month} (${deleted.segment})`,
  });
}

/**
 * The same key for every try at the same mail until the provider refuses it,
 * and nothing readable in it. `canTry` relies on this.
 */
async function deliveryKey(id: string, delivery: NewsletterDelivery): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(delivery.email));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
  return `newsletter/${id}/${hex.join("")}/${delivery.refusals ?? 0}`;
}

/**
 * The email for an issue: the HTML template, plus a plain-text version with the
 * same way out. It must come out identical for every try at the same mail, or
 * the provider rejects the repeated idempotency key.
 */
function newsletterMessage(issue: NewsletterDraft, to: string, subject: string): EmailMessage {
  const profileUrl = newsletterProfileUrl();
  return {
    to,
    subject,
    text: `${issue.body}\n\n—\nAdministrer eller meld deg av: ${profileUrl}`,
    html: renderNewsletterEmail(issue, profileUrl),
    headers: { "List-Unsubscribe": `<${profileUrl}>` },
  };
}

/**
 * The monthly job: draft next month's issue for everyone the launch stage
 * covers, and mail those admins a link to review it. It never mails the
 * newsletter itself. Safe to run again: only missing drafts are made, and the
 * mail goes out only when there are new ones.
 */
export async function prepareNextIssue(
  store: Store,
  sender: EmailSender,
  introWriter: IntroWriter | null,
  now = new Date(),
): Promise<{ month: string; stage: Stage; drafts: number; notified: number }> {
  const today = osloToday(now);
  const target = addMonths({ year: today.year, month: today.month }, 1);
  const month = monthKey(target);
  const stage = await flagStage(store, "newsletter");
  if (stage === "off") return { month, stage, drafts: 0, notified: 0 };

  const drafts = (await generateMissingDrafts(store, target, "Scheduler", introWriter)).length;
  if (!drafts) return { month, stage, drafts, notified: 0 };

  const baseUrl = (Deno.env.get("BASE_URL") ?? "").replace(/\/+$/, "");
  const admins = (await store.listViewers())
    .filter((viewer) => viewer.isAdmin && mailAddress(viewer) && viewerIsActive(viewer));
  let notified = 0;
  for (const admin of admins) {
    try {
      await sender.send({
        to: mailAddress(admin)!,
        subject: `Nyhetsbrev klart til gjennomgang (${month})`,
        text: [
          `Hei ${admin.name.split(" ")[0] || admin.name},`,
          "",
          `Nyhetsbrevet for ${month} er klart med ${drafts} utkast.`,
          "Se gjennom, rediger om nødvendig, og send det herfra:",
          `${baseUrl}/admin/newsletters/`,
        ].join("\n"),
      });
      notified++;
    } catch (error) {
      // The drafts are there either way; one bad address must not hide them from the rest.
      console.error("[newsletter] could not notify an admin:", error);
    }
  }
  return { month, stage, drafts, notified };
}
