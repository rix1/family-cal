import { getStore } from "@/lib/db.ts";
import { featureEnabled, type Flag } from "@/lib/flags.ts";
import { translate } from "@/lib/i18n.ts";
import type { Store } from "@/lib/store.ts";
import { memberIdFromLink, unsubscribeMember } from "@/lib/unsubscribe.ts";
import { define, type State } from "@/utils.ts";
import { HttpError, page } from "fresh";

/**
 * Checks the link and shows the page in the reader's language. It works at every
 * launch stage: whoever holds a signed link has had the mail. Anyone else hears
 * about the feature only once it is open to all.
 */
async function memberIdFor(
  from: Flag,
  ctx: { url: URL; state: State },
  store: Store,
): Promise<string> {
  const id = await memberIdFromLink(from, ctx.url);
  if (!id) {
    const known = await featureEnabled(store, from, null);
    const key = known ? `${from}.unsubscribe.invalid` : "error.notFound.message";
    throw new HttpError(404, translate(ctx.state.locale, key));
  }
  ctx.state.locale = (await store.getViewer(id))?.locale ?? ctx.state.locale;
  return id;
}

/** The handlers behind the unsubscribe link of one kind of mail. */
export function unsubscribeHandlers(from: Flag) {
  return define.handlers({
    /** Changes nothing: mail scanners and link previews open every link they see. */
    async GET(ctx) {
      await memberIdFor(from, ctx, await getStore());
      return page({ done: false });
    },
    /** The button on the page, or a mail program's own. Those want an answer, not a redirect. */
    async POST(ctx) {
      const store = await getStore();
      await unsubscribeMember(from, store, await memberIdFor(from, ctx, store));
      return page({ done: true });
    },
  });
}
