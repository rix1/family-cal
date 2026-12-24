import { t } from "@/lib/i18n.ts";
import { signInUrl } from "@/lib/return_path.ts";

const LINK = "font-semibold underline underline-offset-2";

/**
 * For a script that got a 401. Signing in happens in a tab of its own, so what
 * was typed on this page is still here to save afterwards. With `nothingTyped`
 * there is nothing to keep, and it happens in this one.
 */
export function SignedOutNotice({ nothingTyped = false }: { nothingTyped?: boolean }) {
  const href = signInUrl(location.pathname);
  return nothingTyped
    ? (
      <>
        {t("signedOut.notSaved")} <a href={href} class={LINK}>{t("signedOut.link")}</a>
      </>
    )
    : (
      <>
        {t("signedOut.notice")}{" "}
        <a href={href} target="_blank" rel="noopener" class={LINK}>{t("signedOut.link")}</a>
      </>
    );
}
