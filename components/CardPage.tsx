import { BrandMark } from "@/components/AppHeader.tsx";
import { LanguageToggle } from "@/islands/LanguageToggle.tsx";
import { t } from "@/lib/i18n.ts";
import type { ComponentChildren } from "preact";

/** A page that is one question on one card: joining, signing in, confirming. */
export function CardPage({ title, icon, children }: {
  title: string;
  /** Above the title, for a page that tells how something went. */
  icon?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <>
      <title>{`${title} | ${t("app.name")}`}</title>
      <main class="grid min-h-screen place-items-center px-4 pb-12 pt-20">
        <div class="absolute right-4 top-4">
          <LanguageToggle variant="compact" />
        </div>
        <div class="w-full max-w-md">
          <div class="card p-6 sm:p-8">
            <div class="flex items-center gap-3">
              <BrandMark />
              <p class="font-semibold">{t("app.name")}</p>
            </div>
            {icon && <div class="mt-8">{icon}</div>}
            <h1 class={`${icon ? "mt-4" : "mt-6"} text-2xl font-semibold tracking-tight`}>
              {title}
            </h1>
            {children}
          </div>
        </div>
      </main>
    </>
  );
}
