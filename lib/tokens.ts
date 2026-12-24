/** Random secrets for sessions, links and calendar addresses, and the form they are stored in. */

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(24)));
}

/**
 * What the database keeps instead of a secret: enough to recognize it, useless
 * for signing in. A plain SHA-256 will do, since the secrets are random and long.
 */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base64Url(new Uint8Array(digest));
}
