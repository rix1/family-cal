import { SignedOutNotice } from "@/components/SignedOutNotice.tsx";
import { t } from "@/lib/i18n.ts";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";

interface Props {
  /** "login" signs in from the login page; "register" adds a passkey on the profile. */
  mode: "login" | "register";
  /** Said above the button, and gone with it in a browser that can't. */
  lead?: string;
  /** Button classes (match the surrounding btn styles). */
  class?: string;
  /** Where to go afterwards. Defaults to the calendar for login, the profile for register. */
  next?: string;
  /** In a browser that can't: leave for `next` at once, or hide. Default: explain on click. */
  whenUnsupported?: "leave" | "hide";
}

/** A failure the server explained; its message is already localized. */
class ServerError extends Error {}
/** The device was signed out while the page was open. */
class SignedOutError extends Error {}

async function post(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new SignedOutError();
  if (!res.ok) throw new ServerError(data.error || t("passkey.error.generic"));
  return data;
}

/** Ask the browser for a passkey and trade the signed result for a session. The server checks `next`. */
async function signIn(next?: string): Promise<string> {
  const optionsJSON = await post("/auth/passkey", { action: "options" });
  const response = await startAuthentication({ optionsJSON });
  const result = await post("/auth/passkey", { action: "verify", response, next });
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
  lead,
  class: cls = "btn btn-ghost",
  next,
  whenUnsupported,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ComponentChildren>("");
  const [hidden, setHidden] = useState(false);
  const afterRegister = next ?? "/profile/sign-in?saved=passkey-added";

  useEffect(() => {
    if (!whenUnsupported || browserSupportsWebAuthn()) return;
    if (whenUnsupported === "leave") location.replace(afterRegister);
    else setHidden(true);
  }, []);

  async function run() {
    setError("");
    if (!browserSupportsWebAuthn()) {
      setError(
        t(mode === "login" ? "passkey.error.unsupported" : "passkey.error.unsupportedHere"),
      );
      return;
    }
    setBusy(true);
    try {
      const destination = await (mode === "login" ? signIn(next) : register(afterRegister));
      // Stay busy through the navigation, like PendingSubmit.
      location.assign(destination);
    } catch (err) {
      setBusy(false);
      // SimpleWebAuthn's errors keep the name of the DOMException they wrap.
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") return; // dismissed or timed out
      if (err instanceof SignedOutError) setError(<SignedOutNotice />);
      else if (name === "InvalidStateError") setError(t("passkey.error.exists"));
      else setError(err instanceof ServerError ? err.message : t("passkey.error.generic"));
    }
  }

  if (hidden) return null;
  return (
    <div class="grid gap-2">
      {lead && <p class="mb-1 leading-relaxed text-ink-2">{lead}</p>}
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
      {error && <p class="text-danger" role="alert">{error}</p>}
    </div>
  );
}
