import { isDev } from "@/lib/env.ts";

/**
 * The one sign-in cookie. The name is from before sessions existed, and stays
 * so that devices already signed in still are.
 */
export const SESSION_COOKIE = "family_viewer";
/** Admins once had a second cookie. Nothing reads it; devices are told to drop it. */
export const OLD_ADMIN_COOKIE = "family_admin";

/**
 * A device is signed out after this long without a visit. A year, since many
 * relatives look in only a few times a year.
 */
export const SESSION_MAX_AGE_S = 60 * 60 * 24 * 365;

/** A cookie's value. Null when it is missing, or malformed: anyone can send anything. */
export function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * `; Secure` so the session token is never sent over plaintext HTTP. Only
 * ENVIRONMENT=DEV drops it, because local dev runs over plain http.
 */
function secureAttr(): string {
  return isDev() ? "" : "; Secure";
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${
    encodeURIComponent(token)
  }; Path=/; HttpOnly; SameSite=Lax${secureAttr()}; Max-Age=${SESSION_MAX_AGE_S}`;
}

export function clearCookie(name: string): string {
  return `${name}=; Path=/; HttpOnly; SameSite=Lax${secureAttr()}; Max-Age=0`;
}
