/** Pages as the server sends them, without the middleware and the app shell. */

import { App } from "fresh";
import { type ComponentType, h } from "preact";
import { setLocale } from "../lib/i18n.ts";
import type { State } from "../utils.ts";

export const SITE = "http://localhost";

export interface PageModule {
  handlers: unknown;
  default: unknown;
}

export interface Visit {
  cookie?: string;
  /** Posts these fields, as a browser submits a form. */
  form?: [string, string][];
}

type Handler = (ctx: unknown) => Promise<Response | { data: unknown; status?: number }>;

/** Open a page, or post a form to it, and get what the browser would. */
export async function visit(
  module: PageModule,
  path: string,
  { cookie, form }: Visit = {},
): Promise<Response> {
  const headers = new Headers({ accept: "text/html" });
  if (cookie) headers.set("cookie", cookie);
  // Every page here has at most one parameter, last in its address.
  const last = path.split("?")[0].split("/").at(-1);
  const app = new App<State>().all("/*", async (ctx) => {
    ctx.state.locale = "nb";
    setLocale("nb");
    const handler = (module.handlers as Record<string, Handler>)[ctx.req.method];
    const { req, url, state, info } = ctx;
    const result = await handler({ req, url, state, info, params: { token: last, id: last } });
    if (result instanceof Response) return result;
    const Page = module.default as ComponentType<Record<string, unknown>>;
    return ctx.render(h(Page, { data: result.data, url }), { status: result.status });
  });
  const body = form && new URLSearchParams(form);
  return await app.handler()(
    new Request(`${SITE}${path}`, { method: form ? "POST" : "GET", headers, body }),
  );
}

export const locationOf = (response: Response) => response.headers.get("location");
