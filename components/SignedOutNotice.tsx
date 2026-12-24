import { t } from "@/lib/i18n.ts";
import { signInUrl } from "@/lib/return_path.ts";

/**
 * For a script that got a 401: signing in happens in a tab of its own, so what
 * was typed on this page is still here to save afterwards.
 */
export function SignedOutNotice() {
  return (
    <>
      {t("signedOut.notice")}{" "}
      <a
        href={signInUrl(location.pathname)}
        target="_blank"
        rel="noopener"
        class="font-semibold underline underline-offset-2"
      >
        {t("signedOut.link")}
      </a>
    </>
  );
}
