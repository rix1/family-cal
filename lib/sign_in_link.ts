import { getStore } from "@/lib/db.ts";
import { publicOrigin } from "@/lib/env.ts";
import { findSignInLink, redeemSignInLink, signInLinkRecord } from "@/lib/login.ts";
import { Once } from "@/lib/once.ts";
import { passkeyOfferDue } from "@/lib/passkeys.ts";
import { ValidationError } from "@/lib/people.ts";
import { HOME, returnPath, withNext } from "@/lib/return_path.ts";
import type { Store } from "@/lib/store.ts";
import { sessionViewer } from "@/lib/viewer_auth.ts";
import { define } from "@/utils.ts";
import { page } from "fresh";

export interface SignInLinkPageData {
  kind: "email" | "personal";
  /** Where they were going when they asked for the link, checked. */
  next: string | null;
  /** Null when the link no longer works. */
  confirm: {
    name: string;
    /** Who this device is signed in as now, if that is someone else. */
    current: string | null;
    /** Tells this opening of the page from any other. */
    formId: string;
  } | null;
}

// A mailed link works once. Pressing the button twice on a slow connection is
// still once, and must not end on the page for a dead link.
const signedIn = new Once<{ location: string; cookie: string }>({ keepMs: 60_000 });

type LinkContext = { req: Request; url: URL; params: Record<string, string> };

function goTo(location: string, cookie?: string): Response {
  const headers = new Headers({ location });
  if (cookie) headers.set("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/**
 * The page behind a sign-in link. Opening it asks, pressing the button signs in.
 * A mailed link works once; a personal one as often as its owner likes.
 */
export function signInLinkHandlers(kind: SignInLinkPageData["kind"]) {
  async function opened(ctx: LinkContext, store: Store) {
    const link = await signInLinkRecord(store, ctx.params.token);
    const viewer = await sessionViewer(ctx.req, store);
    return {
      viewer,
      next: returnPath(link?.next, publicOrigin(ctx.url)),
      isOwner: viewer !== null && viewer.id === link?.viewerId,
    };
  }

  /** Kept as a bookmark, a used link still leads its owner in while they are signed in. */
  async function deadLink(ctx: LinkContext, store: Store) {
    const { next, isOwner } = await opened(ctx, store);
    if (isOwner) return goTo(next ?? HOME);
    return page<SignInLinkPageData>({ kind, next, confirm: null }, { status: 410 });
  }

  return define.handlers({
    async GET(ctx) {
      const store = await getStore();
      const found = await findSignInLink(store, ctx.params.token);
      if (found?.link.kind !== kind) return await deadLink(ctx, store);
      const { viewer, next, isOwner } = await opened(ctx, store);
      // A mailed link has one more job, confirming the address, so it still asks.
      if (isOwner && kind === "personal") return goTo(HOME);
      const current = viewer && !isOwner ? viewer.name : null;
      return page<SignInLinkPageData>({
        kind,
        next,
        confirm: { name: found.viewer.name, current, formId: crypto.randomUUID() },
      });
    },
    async POST(ctx) {
      const store = await getStore();
      const form = await ctx.req.formData().catch(() => null); // nothing in it is required
      const formId = String(form?.get("form") ?? "") || crypto.randomUUID();
      const sent = JSON.stringify([kind, ctx.params.token, formId]);
      const already = await signedIn.earlier(sent)?.catch(() => null);
      if (already) return goTo(already.location, already.cookie);
      const found = await findSignInLink(store, ctx.params.token);
      if (found?.link.kind !== kind) return await deadLink(ctx, store);
      try {
        const answer = await signedIn.run(sent, async () => {
          const { viewer, cookie } = await redeemSignInLink(store, ctx.params.token, ctx.req);
          const next = returnPath(found.link.next, publicOrigin(ctx.url));
          // The email round-trip just happened: the moment a quicker way in is easiest to sell.
          const offer = kind === "email" && await passkeyOfferDue(store, viewer);
          return { location: offer ? withNext("/login/passkey", next) : next ?? HOME, cookie };
        });
        return goTo(answer!.location, answer!.cookie);
      } catch (error) {
        if (error instanceof ValidationError) return await deadLink(ctx, store);
        throw error;
      }
    },
  });
}
