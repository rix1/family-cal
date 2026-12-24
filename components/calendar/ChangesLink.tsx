import { MenuIcon } from "@/components/AppHeader.tsx";
import { t } from "@/lib/i18n.ts";

/** Row in the account menu that opens the list of recent changes. */
export function ChangesLink() {
  return (
    <a href="/calendar/changes">
      <MenuIcon>
        <path d="M4 12a8 8 0 1 0 2.5-5.8M5.2 3v5.2H10M12 8v4.5l3 1.8" />
      </MenuIcon>
      {t("changes.title")}
    </a>
  );
}
