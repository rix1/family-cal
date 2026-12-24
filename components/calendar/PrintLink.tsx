import { MenuIcon } from "@/components/AppHeader.tsx";
import { t } from "@/lib/i18n.ts";

/** Row in the account menu that opens the year calendar for paper. */
export function PrintLink() {
  return (
    <a href="/calendar/print">
      <MenuIcon>
        <path d="M7 9V3.5h10V9M7 17H4V9h16v8h-3M7 14h10v6.5H7z" />
      </MenuIcon>
      {t("calendar.print")}
    </a>
  );
}
