import { t } from "./i18n.ts";

/** What the error page says. Only when the fault is ours does it say so. */
export function errorText(status: number, error: unknown): { title: string; message: string } {
  if (status >= 500) {
    return { title: t("error.generic.title"), message: t("error.generic.message") };
  }
  const reason = error instanceof Error ? error.message : "";
  if (status === 404) {
    return { title: t("error.notFound.title"), message: reason || t("error.notFound.message") };
  }
  return {
    title: t(status === 410 ? "error.expired.title" : "error.generic.title"),
    message: reason || t("validation.generic"),
  };
}
