/**
 * Outbound email seam. The login flow depends only on `EmailSender`, so the
 * concrete provider — Resend, Postmark, SES, ... — stays swappable, mirroring
 * the `Store` seam. With no provider configured — and always in DEV —
 * `getEmailSender()` logs to the console instead of sending, so magic-link
 * login is fully exercisable in local dev without mailing the family.
 */

import { isDev } from "@/lib/env.ts";
import { ValidationError } from "@/lib/people.ts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed and lower-cased. Throws `ValidationError` when it isn't an address. */
export function normalizeEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!EMAIL.test(email)) {
    throw new ValidationError(`invalid email "${String(value)}"`, { key: "validation.email" });
  }
  return email;
}

export interface EmailMessage {
  to: string;
  subject: string;
  /** Plain-text body. Always provided; `html` is optional enrichment. */
  text: string;
  html?: string;
  /** Extra MIME headers, e.g. `List-Unsubscribe`. */
  headers?: Record<string, string>;
  /**
   * Two sends with the same key within `IDEMPOTENCY_WINDOW_MS` deliver one
   * mail, so a send with an unknown outcome can be repeated safely.
   */
  idempotencyKey?: string;
}

/** How long the provider remembers a key. Resend says 24 hours; stay well inside it. */
export const IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;

/** How long a send can take before it is given up. */
export const SEND_TIMEOUT_MS = 30_000;

/** The provider refused the mail, so it certainly did not go out. Any other error leaves it open. */
export class EmailRefusedError extends Error {}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
}

/** Dev/default sender: prints the message so links can be copied from the log. */
export class ConsoleEmailSender implements EmailSender {
  #reason: string;

  constructor(reason = "no provider configured") {
    this.#reason = reason;
  }

  // deno-lint-ignore require-await
  async send(message: EmailMessage): Promise<void> {
    console.info(
      [
        "",
        `📧 [email] (console sender — ${this.#reason})`,
        `   to:      ${message.to}`,
        `   subject: ${message.subject}`,
        ...message.text.split("\n").map((line) => `   ${line}`),
        "",
      ].join("\n"),
    );
  }
}

export interface ResendConfig {
  apiKey: string;
  from: string;
  /** API base; override for testing. Defaults to https://api.resend.com. */
  baseUrl?: string;
}

const RESEND_DEFAULT_BASE_URL = "https://api.resend.com";

/** Resend allows a few mails per second; a family-sized run has to wait its turn. */
const RATE_LIMIT_TRIES = 6;

/** Sends through the Resend HTTP API (`POST /emails`). */
export class ResendEmailSender implements EmailSender {
  #config: ResendConfig;

  constructor(config: ResendConfig) {
    this.#config = config;
  }

  async send(message: EmailMessage): Promise<void> {
    for (let tries = 1;; tries++) {
      const res = await this.#post(message);
      if (res.ok) {
        await res.body?.cancel();
        return;
      }
      const reason = `Resend send failed (${res.status}): ${await res.text()}`;
      if (res.status === 429 && tries < RATE_LIMIT_TRIES) {
        const seconds = Number(res.headers.get("retry-after") ?? 1);
        const wait = Number.isFinite(seconds) ? Math.min(Math.max(seconds, 0), 5) : 1;
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        continue;
      }
      // 409 is about an earlier request with the same key, which may well have
      // been accepted. 408 and 5xx say nothing about what happened to the mail.
      const refused = res.status >= 400 && res.status < 500 && ![408, 409].includes(res.status);
      throw refused ? new EmailRefusedError(reason) : new Error(reason);
    }
  }

  #post(message: EmailMessage): Promise<Response> {
    const baseUrl = (this.#config.baseUrl ?? RESEND_DEFAULT_BASE_URL).replace(/\/+$/, "");
    return fetch(`${baseUrl}/emails`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#config.apiKey}`,
        "content-type": "application/json",
        ...(message.idempotencyKey ? { "idempotency-key": message.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: this.#config.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        // Resend requires at least one of html/text; we always send text.
        ...(message.html ? { html: message.html } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  }
}

/** Why no mail reaches anybody, for an admin to read; null when it can. */
export function mailProblem(): string | null {
  return Deno.env.get("RESEND_API_KEY") && Deno.env.get("RESEND_FROM")
    ? null
    : "RESEND_API_KEY and RESEND_FROM are not both set, so no mail can be sent.";
}

/** Resend when fully configured by env, else the console fallback. */
export function getEmailSender(): EmailSender {
  // DEV never sends real mail, no matter what is configured: the dev database
  // is a copy of production, so viewer emails are the family's real addresses
  // (and Resend has no Mailgun-style test mode that intercepts them).
  if (isDev()) return new ConsoleEmailSender("ENVIRONMENT=DEV never sends");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("RESEND_FROM");
  if (apiKey && from) {
    return new ResendEmailSender({ apiKey, from, baseUrl: Deno.env.get("RESEND_BASE_URL") });
  }
  return new ConsoleEmailSender();
}
