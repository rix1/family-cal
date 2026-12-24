import en from "@/translations/en.json" with { type: "json" };
import nb from "@/translations/nb.json" with { type: "json" };

export type Locale = "nb" | "en";

export const LANG_COOKIE = "family_lang";
export const DEFAULT_LOCALE: Locale = "nb";

const tables: Record<Locale, Record<string, string>> = { en, nb };

// In the browser the language is the page's: the lang attribute the server
// stamped on <html>, read before islands hydrate. On the server every request
// has its own (lib/request_locale.ts).
const shared: { locale: Locale } = { locale: DEFAULT_LOCALE };
if (typeof document !== "undefined") {
  shared.locale = parseLocale(document.documentElement.lang);
}
let requestScope: () => { locale: Locale } | undefined = () => undefined;

/** Lets the server say which request is being answered. */
export function scopeLocale(current: typeof requestScope): void {
  requestScope = current;
}

export function setLocale(locale: Locale): void {
  (requestScope() ?? shared).locale = locale;
}

export function locale(): Locale {
  return (requestScope() ?? shared).locale;
}

/** BCP-47 tag for Intl formatters. */
export function localeTag(locale: Locale): string {
  return locale === "nb" ? "nb-NO" : "en-GB";
}

/** `localeTag` for the language of this page. */
export function dateLocale(): string {
  return localeTag(locale());
}

/** Normalize an untrusted value (cookie, lang attribute). */
export function parseLocale(value: string | null | undefined): Locale {
  return value === "en" ? "en" : DEFAULT_LOCALE;
}

/** Look up a flat key with nb→en→key fallback; `{name}` placeholders interpolate. */
export function t(key: string, params?: Record<string, string | number>): string {
  return translate(locale(), key, params);
}

/**
 * `t` for an explicit locale. For output that isn't tied to the current request
 * — emails above all, which render in the recipient's language regardless of
 * which request (or script) triggered them.
 */
export function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = tables[locale][key] ?? tables.en[key] ?? key;
  if (!params) return template;
  return template.replace(
    /\{(\w+)\}/g,
    (match, name) => name in params ? String(params[name]) : match,
  );
}
