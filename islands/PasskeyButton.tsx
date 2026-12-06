import { t } from "@/lib/i18n.ts";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { useEffect, useState } from "preact/hooks";

interface Props {
  /** "login" signs in from the login page; "register" adds a passkey on the profile. */
  mode: "login" | "register";
  /** Button classes (match the surrounding btn styles). */
  class?: string;
  /** Register mode: where to go once the passkey is saved. Defaults to the profile. */
  next?: string;
  /** Register mode: called once the passkey is saved, instead of going to `next`. */
  onDone?: () => void;
  /** Leave for `next` at once in a browser without passkeys, rather than offer a dead end. */
  skipUnsupported?: boolean;
}

/** A failure the server explained; its message is already localized. */
class ServerError extends Error {}

async function post(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ServerError(data.error || t("passkey.error.generic"));
  return data;
}

/** Ask the browser for a passkey and trade the signed result for a session. */
async function signIn(): Promise<string> {
  const optionsJSON = await post("/auth/passkey", { action: "options" });
  const response = await startAuthentication({ optionsJSON });
  const result = await post("/auth/passkey", { action: "verify", response });
  return result.redirect;
}

/** Create a passkey on this device and store its public half on the profile. */
async function register(next: string): Promise<string> {
  const optionsJSON = await post("/api/passkeys", { action: "options" });
  const response = await startRegistration({ optionsJSON });
  await post("/api/passkeys", { action: "register", response });
  return next;
}

/**
 * Runs a WebAuthn ceremony on click and navigates on success. Dismissing the
 * browser's passkey sheet is not an error: the button just returns to rest.
 */
export function PasskeyButton({
  mode,
  class: cls = "btn btn-ghost",
  next = "/profile/?saved=passkey-added",
  onDone,
  skipUnsupported = false,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (skipUnsupported && !browserSupportsWebAuthn()) location.replace(next);
  }, []);

  async function run() {
    setError("");
    if (!browserSupportsWebAuthn()) {
      setError(t("passkey.error.unsupported"));
      return;
    }
    setBusy(true);
    try {
      const destination = await (mode === "login" ? signIn() : register(next));
      if (mode === "register" && onDone) {
        setBusy(false);
        onDone();
        return;
      }
      // Stay busy through the navigation, like PendingSubmit.
      location.assign(destination);
    } catch (err) {
      setBusy(false);
      // SimpleWebAuthn's errors keep the name of the DOMException they wrap.
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") return; // dismissed or timed out
      if (name === "InvalidStateError") setError(t("passkey.error.exists"));
      else setError(err instanceof ServerError ? err.message : t("passkey.error.generic"));
    }
  }

  return (
    <div class="grid gap-2">
      <button
        type="button"
        class={cls}
        disabled={busy}
        aria-busy={busy ? "true" : undefined}
        onClick={run}
      >
        {busy
          ? (
            <span class="inline-flex items-center gap-2">
              <span
                class="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
                aria-hidden="true"
              />
              {t("passkey.waiting")}
            </span>
          )
          : t(mode === "login" ? "login.passkey.button" : "profile.passkeys.add")}
      </button>
      {error && <p class="text-sm text-danger" role="alert">{error}</p>}
    </div>
  );
}
