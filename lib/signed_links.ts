/**
 * Links that work without signing in, such as the one at the end of the monthly
 * email. The link names who it is for and carries an HMAC only this server can
 * make, so nobody can write one for somebody else.
 *
 * The key is `LINK_SECRET`. It is read when a link is made or checked, so a
 * server without one still starts and does everything else.
 */

/** Part of what is signed, so a link made for one thing never works for another. */
export type LinkPurpose = "newsletter-unsubscribe" | "reminders-unsubscribe";

const MIN_SECRET_LENGTH = 32;

/** Why links can't be signed right now, for an admin to read; null when they can. */
export function linkSecretProblem(): string | null {
  const secret = Deno.env.get("LINK_SECRET")?.trim() ?? "";
  if (secret.length >= MIN_SECRET_LENGTH) return null;
  return secret
    ? `LINK_SECRET is shorter than ${MIN_SECRET_LENGTH} characters. Make a longer one with "openssl rand -base64 32".`
    : 'LINK_SECRET is not set. Make one with "openssl rand -base64 32", add it to .env and restart.';
}

async function signingKey(): Promise<CryptoKey> {
  const problem = linkSecretProblem();
  if (problem) throw new Error(problem);
  return await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(Deno.env.get("LINK_SECRET")!.trim()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** A purpose never holds a line break, so no two pairs sign the same bytes. */
function signedBytes(purpose: LinkPurpose, subject: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${purpose}\n${subject}`);
}

/** The signature for `subject`, safe to put in a URL. Throws without a usable secret. */
export async function signLink(purpose: LinkPurpose, subject: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(),
    signedBytes(purpose, subject),
  );
  return new Uint8Array(signature).toBase64({ alphabet: "base64url", omitPadding: true });
}

/** Whether this server signed `subject` for `purpose`. */
export async function linkIsValid(
  purpose: LinkPurpose,
  subject: string,
  signature: string,
): Promise<boolean> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.fromBase64(signature, { alphabet: "base64url" });
  } catch {
    return false;
  }
  return await crypto.subtle.verify(
    "HMAC",
    await signingKey(),
    bytes,
    signedBytes(purpose, subject),
  );
}
