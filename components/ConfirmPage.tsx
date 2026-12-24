import { BrandMark } from "@/components/AppHeader.tsx";
import { t } from "@/lib/i18n.ts";

/**
 * One question with one button that posts back to the same address. Links that
 * do something open here first, because mail scanners and chat previews open
 * links too.
 */
export function ConfirmPage({ title, body, button, href }: {
  title: string;
  body: string;
  button: string;
  /** Make the button a plain link instead, once there is nothing left to confirm. */
  href?: string;
}) {
  return (
    <>
      <title>{`${title} | ${t("app.name")}`}</title>
      <main class="grid min-h-screen place-items-center px-4 py-12">
        <div class="w-full max-w-md">
          <div class="card p-8">
            <BrandMark />
            <h1 class="mt-8 text-2xl font-semibold tracking-tight">{title}</h1>
            <p class="mt-3 leading-relaxed text-ink-2">{body}</p>
            {href
              ? <a href={href} class="btn btn-primary mt-6 w-full">{button}</a>
              : (
                <form method="post" class="mt-6">
                  <button type="submit" class="btn btn-primary w-full">{button}</button>
                </form>
              )}
          </div>
        </div>
      </main>
    </>
  );
}
