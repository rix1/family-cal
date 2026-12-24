import { type EmailMessage, EmailRefusedError, type EmailSender } from "../lib/email.ts";

/**
 * Behaves like the mail provider: one mail per idempotency key, whatever number
 * of times it is asked. `answer` decides what the caller hears.
 */
export class Provider implements EmailSender {
  delivered: EmailMessage[] = [];
  requests: EmailMessage[] = [];
  #keys = new Set<string>();
  answer: (message: EmailMessage) => "ok" | "refused" | "lost request" | "lost answer" = () => "ok";
  /** Runs while a mail is on its way. */
  during: () => Promise<unknown> | void = () => {};

  async send(message: EmailMessage): Promise<void> {
    this.requests.push(message);
    const answer = this.answer(message);
    await this.during();
    if (answer === "refused") throw new EmailRefusedError("refused");
    if (answer === "lost request") throw new Error("connection reset");
    if (!message.idempotencyKey || !this.#keys.has(message.idempotencyKey)) {
      this.delivered.push(message);
      if (message.idempotencyKey) this.#keys.add(message.idempotencyKey);
    }
    if (answer === "lost answer") throw new Error("timed out");
  }

  get to(): string[] {
    return this.delivered.map((message) => message.to).sort();
  }
}
