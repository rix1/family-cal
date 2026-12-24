import { ConfirmPage } from "@/components/ConfirmPage.tsx";
import { SignInPage } from "@/components/SignInPage.tsx";
import { t } from "@/lib/i18n.ts";
import type { SignInLinkPageData } from "@/lib/sign_in_link.ts";

/** What a sign-in link opens: who you are about to be, or a way to get a new link. */
export function SignInLinkPage({ data }: { data: SignInLinkPageData }) {
  const { kind, next, confirm } = data;
  if (!confirm) return <SignInPage state={kind} next={next} />;
  const { name, current, formId } = confirm;
  return (
    <ConfirmPage
      title={t("signIn.confirm.title", { name })}
      body={t("signIn.confirm.body")}
      notice={current ? t("signIn.confirm.switch", { current, name }) : undefined}
      footnote={t("signIn.confirm.notYou")}
      button={t("signIn.confirm.button")}
      fields={{ form: formId }}
    />
  );
}
