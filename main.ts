import "@/lib/otel.ts";
import { ErrorPage } from "@/components/ErrorPage.tsx";
import { cookieValue } from "@/lib/auth_cookies.ts";
import { getStore, openServerStore } from "@/lib/db.ts";
import { isDev } from "@/lib/env.ts";
import { LANG_COOKIE, parseLocale, setLocale, t } from "@/lib/i18n.ts";
import { startReminders } from "@/lib/reminder_scheduler.ts";
import { keepSession } from "@/lib/viewer_auth.ts";
import type { State } from "@/utils.ts";
import { App, HttpError, page, staticFiles } from "fresh";
import { h } from "preact";

/** Where Fresh leaves the nonce it put on a page's inline scripts. */
const NONCE = Symbol.for("__freshNonce");

/**
 * Scripts run only from our own files, plus the inline ones Fresh rendered
 * itself, which carry a nonce that is new for every page. The dev server is
 * looser because Vite's hot reload needs eval, inline scripts and a websocket.
 * Styles stay 'unsafe-inline': style attributes, and the inline styles of an
 * email shown in a preview frame, cannot carry a nonce.
 */
function contentSecurityPolicy(nonce: string | undefined): string {
  const dev = isDev();
  const scripts = dev ? " 'unsafe-inline' 'unsafe-eval'" : nonce ? ` 'nonce-${nonce}'` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join("; ");
}

function secured(res: Response): Response {
  const nonce = (res as unknown as Record<symbol, string | undefined>)[NONCE];
  res.headers.set("Referrer-Policy", "no-referrer");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  res.headers.set("Content-Security-Policy", contentSecurityPolicy(nonce));
  return res;
}

// Before the first request: brings an older database up to date (lib/upgrade.ts).
// If that fails the server must not start, and nothing has been lost: a step is
// stored whole or not at all.
try {
  await openServerStore();
} catch (error) {
  console.error(
    "The calendar did not start, because its database could not be opened or upgraded.\n" +
      "People, events and members are as they were. The reason is below, and how to go back\n" +
      'to the version before is in docs/self-hosting.md, under "Going back".',
  );
  throw error;
}
startReminders();

export const app = new App<State>()
  .use(async (ctx) => secured(await ctx.next()))
  .use(staticFiles())
  .use((ctx) => {
    ctx.state.locale = parseLocale(cookieValue(ctx.req, LANG_COOKIE));
    setLocale(ctx.state.locale); // covers handler-time strings; _app.tsx re-asserts at render time
    return ctx.next();
  })
  // After staticFiles, so only pages count as a visit, never an asset request.
  .use(async (ctx) => {
    const res = await ctx.next();
    await keepSession(ctx.req, res, await getStore());
    return res;
  })
  // Fresh skips the middleware above for unknown addresses, so this does its work.
  .notFound(async (ctx) => {
    ctx.state.locale = parseLocale(cookieValue(ctx.req, LANG_COOKIE));
    setLocale(ctx.state.locale);
    return secured(
      await ctx.render(
        h(ErrorPage, {
          status: 404,
          title: t("error.notFound.title"),
          message: t("error.notFound.message"),
        }),
        { status: 404 },
      ),
    );
  })
  .onError("*", {
    handler: (ctx) => {
      const status = ctx.error instanceof HttpError ? ctx.error.status : 500;
      return page(null, { status });
    },
    component: ({ error }) => {
      const status = error instanceof HttpError ? error.status : 500;
      const expired = status === 410;
      return h(ErrorPage, {
        status,
        title: expired
          ? t("error.expired.title")
          : status === 404
          ? t("error.notFound.title")
          : t("error.generic.title"),
        message: expired && error instanceof Error
          ? error.message
          : status === 404 && error instanceof Error && error.message
          ? error.message
          : status === 404
          ? t("error.notFound.message")
          : t("error.generic.message"),
      });
    },
  })
  .fsRoutes();

if (import.meta.main) {
  app.listen();
}
