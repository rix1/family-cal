import { BrandMark } from "@/components/AppHeader.tsx";
import { t } from "@/lib/i18n.ts";

interface Props {
  status: number;
  title: string;
  message: string;
}

export function ErrorPage({ status, title, message }: Props) {
  return (
    <>
      <title>{`${title} | ${t("app.name")}`}</title>
      <main class="mx-auto max-w-xl px-6 py-[16vh]">
        <BrandMark />
        <p class="kicker mt-8">{t("error.label", { status })}</p>
        <h1 class="mt-2 text-3xl font-semibold tracking-tight">{title}</h1>
        <p class="mt-3 max-w-md text-base leading-relaxed text-ink-2">{message}</p>
        <a
          href="/calendar/"
          class="btn btn-primary mt-6"
        >
          {t("error.goToCalendar")}
        </a>
      </main>
    </>
  );
}
