import { type Locale, translate } from "./i18n.ts";

export interface ValidationErrorOptions extends ErrorOptions {
  /** Translation key for what a member should read. The message itself is for logs and admins. */
  key?: string;
  params?: Record<string, string | number>;
}

/** Input the user can correct. Member-facing routes show `validationMessage(error, locale)`. */
export class ValidationError extends Error {
  readonly key?: string;
  readonly params?: Record<string, string | number>;

  constructor(message: string, { key, params, ...options }: ValidationErrorOptions = {}) {
    super(message, options);
    this.key = key;
    this.params = params;
  }
}

/** The error in the reader's language; a general sentence when it has no wording of its own. */
export function validationMessage(error: ValidationError, locale: Locale): string {
  return translate(locale, error.key ?? "validation.generic", error.params);
}
