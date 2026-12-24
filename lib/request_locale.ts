/**
 * Keeps the language of each request apart. Many are answered at the same time,
 * also while a page is being rendered, so one shared "current language" would
 * mix them up. Server only: a browser tab has one language.
 */

import { type Locale, scopeLocale } from "./i18n.ts";

/** The little we use of Node's class, whose types are in a package we don't have. */
interface RequestStorage<T> {
  run<R>(value: T, answer: () => R): R;
  getStore(): T | undefined;
}

const BUILT_IN = "node:async_hooks";
const { AsyncLocalStorage } = await import(/* @vite-ignore */ BUILT_IN) as {
  AsyncLocalStorage: new <T>() => RequestStorage<T>;
};

const requests = new AsyncLocalStorage<{ locale: Locale }>();
scopeLocale(() => requests.getStore());

/** Run `answer` with `locale` as the language for `t`, whatever else goes on meanwhile. */
export function withLocale<T>(locale: Locale, answer: () => T): T {
  return requests.run({ locale }, answer);
}
