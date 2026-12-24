/**
 * Sending the newsletter, so that nobody gets it twice and nobody is lost track
 * of. An issue is claimed before the first mail goes out, each recipient has a
 * finished mail and a stored outcome, and a new try only reaches those who did
 * not get it.
 *
 * A mail that got no answer may have gone out. It is repeated only while the
 * provider still remembers its idempotency key, and exactly as it was: the
 * provider rejects a known key with different content. After that it is left as
 * "unclear" rather than sent twice.
 */

import { EmailRefusedError, type EmailSender, IDEMPOTENCY_WINDOW_MS } from "./email.ts";
import { accessibleKeys } from "./access.ts";
import { featureEnabled, flagStage, type Stage, stageCovers } from "./flags.ts";
import type { IntroWriter } from "./intro_writer.ts";
import { mailAddress } from "./members.ts";
import type { NewsletterDelivery, NewsletterIssue, NewsletterMail, Viewer } from "./model.ts";
import { viewerIsActive } from "./model.ts";
import {
  activeSubscribers,
  addMonths,
  countDates,
  createIssue,
  editableIssue,
  type Family,
  issueMonth,
  issueReaders,
  loadFamily,
  mailBaseUrl,
  monthKey,
  osloToday,
  profileUrl,
  readerDates,
  readerLocale,
  renderIssue,
} from "./newsletter.ts";
import { unsubscribeLinkProblem, unsubscribeUrl } from "./newsletter_unsubscribe.ts";
import { ValidationError } from "./people.ts";
import type { Store } from "./store.ts";

/** After this long without an outcome, the run that claimed a recipient is dead. */
export const RUN_LEASE_MS = 5 * 60 * 1000;

/** A stored record holds 64 KiB, and a character can take two bytes. */
const MAX_MAIL_LENGTH = 30_000;

const SWITCHED_OFF = "the newsletter is switched off, so nothing can be sent";

type Clock = () => Date;
const systemClock: Clock = () => new Date();

/** Throws, before anything is claimed, when mail can't go out at all. */
async function requireSending(store: Store): Promise<Stage> {
  const stage = await flagStage(store, "newsletter");
  if (stage === "off") throw new ValidationError(SWITCHED_OFF);
  const problem = unsubscribeLinkProblem();
  if (problem) throw new ValidationError(problem);
  return stage;
}

/** Send an issue to everyone who has something on their list. Can be started only once. */
export async function sendIssue(
  store: Store,
  id: string,
  actor: string,
  sender: EmailSender,
  clock: Clock = systemClock,
): Promise<NewsletterIssue> {
  const issue = await editableIssue(store, id);
  const stage = await requireSending(store);
  const family = await loadFamily(store);
  const readers = issueReaders(await store.listViewers(), family, issueMonth(issue), stage);
  if (!readers.length) throw new ValidationError("nobody would receive this newsletter");
  // Found out now, while the text can still be edited.
  for (const reader of readers) {
    if (JSON.stringify(await composeMail(issue, reader, family)).length > MAX_MAIL_LENGTH) {
      throw new ValidationError("the newsletter is too long to send, so shorten the text");
    }
  }

  const claimed = await store.updateNewsletterIssue(id, (current) =>
    current.status === "draft"
      ? {
        ...current,
        status: "sending",
        sentBy: actor,
        deliveries: readers.map((reader) => ({
          viewerId: reader.id,
          name: reader.name,
          email: mailAddress(reader)!,
          status: "pending",
        })),
        updatedAt: clock().toISOString(),
      }
      : null);
  if (!claimed) throw new ValidationError("this newsletter is already being sent");
  // Every mail is finished before the first one leaves. A run that dies here is
  // picked up by `resumeSend`, which makes the ones that are missing.
  for (const reader of readers) await finishedMail(store, claimed, reader, family);
  return await deliver(store, claimed, actor, sender, clock);
}

/** Continue an issue that was interrupted or where some mails failed. */
export async function resumeSend(
  store: Store,
  id: string,
  actor: string,
  sender: EmailSender,
  clock: Clock = systemClock,
): Promise<NewsletterIssue> {
  const issue = await store.getNewsletterIssue(id);
  if (issue?.status !== "sending") {
    throw new ValidationError("this newsletter has nothing left to send");
  }
  await requireSending(store);
  return await deliver(store, issue, actor, sender, clock);
}

async function deliver(
  store: Store,
  issue: NewsletterIssue,
  actor: string,
  sender: EmailSender,
  clock: Clock,
): Promise<NewsletterIssue> {
  for (const { viewerId } of issue.deliveries ?? []) {
    // Asked again for every mail: a stage switched back, somebody unsubscribing
    // or a list no longer shared takes effect in the middle of a run.
    const [current, viewer, stage, family] = await Promise.all([
      store.getNewsletterIssue(issue.id),
      store.getViewer(viewerId),
      flagStage(store, "newsletter"),
      loadFamily(store),
    ]);
    const entry = current?.deliveries?.find((delivery) => delivery.viewerId === viewerId);
    if (!entry || !canTry(entry, clock())) continue;
    const reader = viewer && activeSubscribers([viewer], "everyone").at(0);
    // Outside the stage for now, so they wait: the issue can be continued later.
    if (reader && !stageCovers(stage, reader)) continue;

    const mail = reader && await finishedMail(store, issue, reader, family);
    const access = reader ? accessibleKeys(reader, family.groups) : new Set<string>();
    // Made for another address, or from groups they have lost access to since.
    const outdated = Boolean(
      mail && (mail.message.to !== mailAddress(reader!) ||
        mail.groups.some((group) => !access.has(group))),
    );
    const remade = outdated ? await composeMail(issue, reader!, family) : null;
    const nothingLeft = outdated && !countDates(readerDates(reader!, family, issueMonth(issue)));

    let inDoubt = false;
    const claimed = await updateDelivery(store, issue.id, viewerId, clock, (delivery) => {
      if (!canTry(delivery, clock())) return null;
      if (!reader) return { ...delivery, status: "skipped", error: undefined };
      inDoubt = delivery.status === "unclear" || delivery.status === "sending";
      // It can only be repeated as it was, and it should not go out like that any more.
      if (inDoubt && outdated) return null;
      if (nothingLeft) return { ...delivery, status: "skipped", error: undefined };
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
      if (remade) await store.replaceNewsletterMail(issue.id, viewerId, remade);
      await sender.send({
        ...(remade ?? mail!).message,
        idempotencyKey: deliveryKey(issue.id, claimed),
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
    await updateDelivery(store, issue.id, viewerId, clock, (delivery) => ({
      ...delivery,
      ...outcome,
    }));
  }
  return await finish(store, issue.id, actor, clock);
}

/** What this reader gets right now: the shared text and their own list. */
async function composeMail(
  issue: NewsletterIssue,
  reader: Viewer,
  family: Family,
): Promise<NewsletterMail> {
  const unsubscribe = await unsubscribeUrl(reader);
  const { subject, text, html } = renderIssue(
    issue,
    readerDates(reader, family, issueMonth(issue)),
    reader.name,
    readerLocale(reader),
    { profile: profileUrl(), unsubscribe },
  );
  return {
    groups: [...accessibleKeys(reader, family.groups)],
    message: {
      to: mailAddress(reader)!,
      subject,
      text,
      html,
      headers: {
        "List-Unsubscribe": `<${unsubscribe}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    },
  };
}

/** The reader's stored mail, made now if there is none. */
async function finishedMail(
  store: Store,
  issue: NewsletterIssue,
  reader: Viewer,
  family: Family,
): Promise<NewsletterMail> {
  const stored = await store.getNewsletterMail(issue.id, reader.id);
  if (stored) return stored;
  const mail = await composeMail(issue, reader, family);
  if (await store.createNewsletterMail(issue.id, reader.id, mail)) return mail;
  return (await store.getNewsletterMail(issue.id, reader.id)) ?? mail;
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
export function sendInProgress(issue: NewsletterIssue, now = new Date()): boolean {
  if (issue.status !== "sending") return false;
  const recent = now.getTime() - Date.parse(issue.updatedAt) <= RUN_LEASE_MS;
  return (issue.deliveries ?? []).some((delivery) =>
    inProgress(delivery, now) || (recent && delivery.status === "pending")
  );
}

async function updateDelivery(
  store: Store,
  id: string,
  viewerId: string,
  clock: Clock,
  change: (delivery: NewsletterDelivery) => NewsletterDelivery | null,
): Promise<NewsletterDelivery | null> {
  let changed: NewsletterDelivery | null = null;
  const issue = await store.updateNewsletterIssue(id, (current) => {
    const delivery = current.deliveries?.find((entry) => entry.viewerId === viewerId);
    changed = delivery ? change(delivery) : null;
    if (!changed) return null;
    const next = changed;
    return {
      ...current,
      deliveries: current.deliveries!.map((entry) => entry.viewerId === viewerId ? next : entry),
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
): Promise<NewsletterIssue> {
  const now = clock();
  const done = await store.updateNewsletterIssue(id, (current) => {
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
  // Nobody needs another try, so nobody's list has to be kept.
  if (done) await store.deleteNewsletterMails(id);
  const issue = done ?? await store.getNewsletterIssue(id);
  if (!issue) throw new ValidationError("the newsletter was deleted while it was being sent");
  const count = (status: NewsletterDelivery["status"]) =>
    (issue.deliveries ?? []).filter((entry) => entry.status === status).length;
  const total = issue.deliveries?.length ?? 0;
  await store.appendAudit({
    at: now.toISOString(),
    actor,
    action: "newsletter_sent",
    targetId: id,
    detail: `Sent ${issue.month} to ${count("sent")} of ${total} recipients` +
      (done ? "" : ", not finished"),
  });
  return issue;
}

/**
 * Mail the issue as it is now to the admin who asked, with their own list. Only
 * ever to their own address, so a test can't reach anyone the launch stage keeps
 * out. Does not touch the issue or its recipients.
 */
export async function sendTestIssue(
  store: Store,
  id: string,
  admin: Viewer,
  sender: EmailSender,
): Promise<string> {
  await requireSending(store);
  if (!await featureEnabled(store, "newsletter", admin)) throw new ValidationError(SWITCHED_OFF);
  const issue = await editableIssue(store, id);
  const to = mailAddress(admin);
  if (!to) throw new ValidationError("confirm your own email address on your profile first");
  const { message } = await composeMail(issue, admin, await loadFamily(store));
  await sender.send({ ...message, subject: `[Test] ${message.subject}` });
  await store.appendAudit({
    at: new Date().toISOString(),
    actor: admin.name,
    action: "newsletter_test_send",
    targetId: id,
    detail: `Sent a test of ${issue.month} to themselves`,
  });
  return to;
}

/**
 * Delete an issue nobody has been mailed. Once sending has started the record
 * stays for good: it is what keeps anyone from getting a second copy.
 */
export async function deleteIssue(store: Store, id: string, actor: string): Promise<void> {
  const isDraft = ({ status }: { status: string }) => status === "draft";
  const deleted = await store.deleteNewsletterIssue(id, isDraft) ??
    await store.deleteOldNewsletterDraft(id, isDraft);
  if (!deleted) {
    const exists = await store.getNewsletterIssue(id) ?? await store.getOldNewsletterDraft(id);
    throw new ValidationError(
      exists ? "a newsletter that was sent can't be deleted" : "newsletter not found",
    );
  }
  await store.appendAudit({
    at: new Date().toISOString(),
    actor,
    action: "newsletter_delete",
    targetId: id,
    detail: `Deleted the draft for ${deleted.month}`,
  });
}

/**
 * The same key for every try at the same mail until the provider refuses it,
 * and nothing readable in it. `canTry` relies on this.
 */
function deliveryKey(id: string, delivery: NewsletterDelivery): string {
  return `newsletter/${id}/${delivery.viewerId}/${delivery.refusals ?? 0}`;
}

/**
 * The monthly job: make next month's issue if somebody would get it, and mail
 * the admins a link to review it. It never mails the newsletter itself. Safe to
 * run again: an issue that is there already is left alone, and nobody is told
 * twice.
 */
export async function prepareNextIssue(
  store: Store,
  sender: EmailSender,
  introWriter: IntroWriter | null,
  now = new Date(),
): Promise<{ month: string; stage: Stage; created: boolean; notified: number }> {
  const today = osloToday(now);
  const target = addMonths({ year: today.year, month: today.month }, 1);
  const month = monthKey(target);
  const stage = await flagStage(store, "newsletter");
  const nothing = { month, stage, created: false, notified: 0 };
  if (stage === "off") return nothing;
  const viewers = await store.listViewers();
  if (!issueReaders(viewers, await loadFamily(store), target, stage).length) return nothing;
  const { created } = await createIssue(store, target, "Scheduler", introWriter);
  if (!created) return nothing;

  let notified = 0;
  for (const admin of viewers) {
    const to = mailAddress(admin);
    if (!admin.isAdmin || !to || !viewerIsActive(admin)) continue;
    try {
      await sender.send({
        to,
        subject: `Nyhetsbrev klart til gjennomgang (${month})`,
        text: [
          `Hei ${admin.name.split(" ")[0] || admin.name},`,
          "",
          `Nyhetsbrevet for ${month} er klart.`,
          "Se gjennom, rediger om nødvendig, og send det herfra:",
          `${mailBaseUrl()}/admin/newsletters/${month}`,
        ].join("\n"),
      });
      notified++;
    } catch (error) {
      // The issue is there either way; one bad address must not hide it from the rest.
      console.error("[newsletter] could not notify an admin:", error);
    }
  }
  return { month, stage, created, notified };
}
