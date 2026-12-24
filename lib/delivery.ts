/**
 * Sending one mail to one member without ever sending it twice, for the
 * newsletter and the birthday reminders. Each keeps a `Delivery` per mail,
 * claims it before the mail goes out and records what came of it.
 *
 * A mail that got no answer may have gone out. It is repeated only while the
 * provider still remembers its idempotency key, and exactly as it was: the
 * provider rejects a known key with different content. After that it is left as
 * "unclear" rather than sent twice.
 */

import { EmailRefusedError, IDEMPOTENCY_WINDOW_MS } from "./email.ts";
import type { Delivery } from "./model.ts";

/** After this long without an outcome, the run that claimed a mail is dead. */
export const RUN_LEASE_MS = 5 * 60 * 1000;

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** Whether this mail may go out now without risking a second copy. */
export function canTry(delivery: Delivery, now: Date): boolean {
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

/** Whether another run is sending this mail right now. */
export function inProgress(delivery: Delivery, now: Date): boolean {
  return delivery.status === "sending" &&
    now.getTime() - Date.parse(delivery.triedAt ?? "") <= RUN_LEASE_MS;
}

/**
 * The same key for every try at the same mail until the provider refuses it,
 * and nothing readable in it. `canTry` relies on this.
 */
export function deliveryKey(mail: string, delivery: Delivery): string {
  return `${mail}/${delivery.refusals ?? 0}`;
}

export interface Attempt<D extends Delivery> {
  /** Changes the stored record in one atomic step; null when `change` declined. */
  update: (change: (delivery: D) => D | null) => Promise<D | null>;
  /**
   * What to do now that it can be tried. It may run more than once.
   * - "send", or fields to record together with the claim
   * - "skip": they should not have it after all, for good
   * - "leave": not now, and nothing is recorded
   *
   * `inDoubt` says that an earlier try may have gone out. Then sending is right
   * only for exactly the same mail.
   */
  decide: (delivery: D, inDoubt: boolean) => "send" | Partial<D> | "skip" | "leave";
  /** Hands the mail to the provider with `deliveryKey` of the claimed delivery. */
  send: (claimed: D) => Promise<void>;
  clock: Clock;
}

/** Claim a mail, send it and record the outcome. Null when it was not tried. */
export async function tryDelivery<D extends Delivery>(
  { update, decide, send, clock }: Attempt<D>,
): Promise<D | null> {
  let inDoubt = false;
  const claimed = await update((delivery) => {
    if (!canTry(delivery, clock())) return null;
    inDoubt = delivery.status === "unclear" || delivery.status === "sending";
    const decision = decide(delivery, inDoubt);
    if (decision === "leave") return null;
    if (decision === "skip") return { ...delivery, status: "skipped", error: undefined };
    const now = clock().toISOString();
    return {
      ...delivery,
      ...(decision === "send" ? {} : decision),
      status: "sending",
      firstTriedAt: delivery.firstTriedAt ?? now,
      triedAt: now,
      error: undefined,
    };
  });
  if (claimed?.status !== "sending") return null;

  let outcome: Partial<Delivery>;
  try {
    await send(claimed);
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
  }
  return await update((delivery) => ({ ...delivery, ...outcome }));
}
