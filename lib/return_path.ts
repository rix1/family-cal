/**
 * Where to go after signing in. A signed-out visitor is sent to the sign-in
 * page with the address they wanted in `next`, and it follows them through
 * every way of signing in. It comes from the visitor, so `returnPath` checks it
 * at each step where it is used. Runs in the browser too.
 */

export const HOME = "/calendar/";

const MAX_LENGTH = 500;

/**
 * `value` as a path on this site, or null. `site` is our own origin. Anything
 * a browser could read as another site, or that isn't plainly a path, is null.
 */
export function returnPath(value: unknown, site: string): string | null {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > MAX_LENGTH) return null;
  const { origin } = new URL(site);
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.username || url.password) return null;
  // Tidying the path ("/./", "/../") can bring slashes together, and none of our
  // pages has an encoded one, so neither gets a second reading further on.
  if (url.pathname.startsWith("//") || /%2f|%5c/i.test(url.pathname)) return null;
  return url.pathname + url.search;
}

/** The sign-in page, remembering where to go afterwards. */
export function signInUrl(next?: string | null): string {
  return withNext("/login", next);
}

/** `path` on this site with `next` along, unless that is where people end up anyway. */
export function withNext(path: string, next?: string | null): string {
  return next && next !== HOME ? `${path}?next=${encodeURIComponent(next)}` : path;
}
