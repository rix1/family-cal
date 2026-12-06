import { isDev } from "@/lib/env.ts";

export const VIEWER_COOKIE = "family_viewer";
export const ADMIN_COOKIE = "family_admin";

export function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

/**
 * `; Secure` so the capability token is never sent over plaintext HTTP. Only
 * ENVIRONMENT=DEV drops it, because local dev runs over plain http.
 */
function secureAttr(): string {
  return isDev() ? "" : "; Secure";
}

/** A device is signed out after this long without a visit. */
const SESSION_MAX_AGE_S = 60 * 60 * 24 * 90;

export function sessionCookie(name: string, token: string): string {
  return `${name}=${
    encodeURIComponent(token)
  }; Path=/; HttpOnly; SameSite=Lax${secureAttr()}; Max-Age=${SESSION_MAX_AGE_S}`;
}

/**
 * Slide the session: when a request with session cookies gets a page back,
 * re-issue those cookies so their lifetime counts from this visit, not from
 * the sign-in. Only the lifetime changes; a cookie the response sets itself
 * (signing in or out) is left alone, and whether the token is still valid is
 * for the routes to decide, as before.
 */
export function slideSessionCookies(request: Request, response: Response): void {
  const isPage = response.status === 200 &&
    (response.headers.get("content-type") ?? "").startsWith("text/html");
  if (!isPage) return;
  const alreadySet = response.headers.getSetCookie().map((cookie) => cookie.split("=")[0]);
  for (const name of [VIEWER_COOKIE, ADMIN_COOKIE]) {
    const token = cookieValue(request, name);
    if (token && !alreadySet.includes(name)) {
      response.headers.append("set-cookie", sessionCookie(name, token));
    }
  }
}

export function clearCookie(name: string): string {
  return `${name}=; Path=/; HttpOnly; SameSite=Lax${secureAttr()}; Max-Age=0`;
}
