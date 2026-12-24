import { AdminNotice } from "@/components/AdminNotice.tsx";
import { AdminShell } from "@/components/AdminShell.tsx";
import { ConfirmPopover } from "@/components/ConfirmPopover.tsx";
import { MemberFields, type MemberMistakes, memberMistakes } from "@/components/MemberFields.tsx";
import { CopyButton } from "@/islands/CopyButton.tsx";
import { accessibleGroups, visibleGroups } from "@/lib/access.ts";
import { adminDenied, adminViewer } from "@/lib/admin_auth.ts";
import { getStore } from "@/lib/db.ts";
import { publicOrigin } from "@/lib/env.ts";
import {
  createPersonalLink,
  mailOptions,
  requestEmailVerification,
  signOutEverywhere,
} from "@/lib/login.ts";
import {
  removeAccess,
  replaceFeedToken,
  restoreAccess,
  setAdminRole,
  updateMember,
} from "@/lib/members.ts";
import { isPersonalGroup, type Viewer, viewerIsActive } from "@/lib/model.ts";
import type { Store } from "@/lib/store.ts";
import { ValidationError } from "@/lib/validation.ts";
import { define } from "@/utils.ts";
import type { ComponentChildren } from "preact";
import { HttpError, page } from "fresh";

/** What the page says after an action, by the `done` in its address. */
const DONE: Record<string, string> = {
  created: "Added. Make them a personal link below, and send it to them privately.",
  saved: "Saved.",
  mailed: "Saved. The new address has been sent a mail to confirm it.",
  unmailed: "Saved, but the mail to confirm the new address could not be sent. They can ask for " +
    "a new one on their profile.",
  admin: "They are now an administrator.",
  member: "They are no longer an administrator.",
  calendar: "The calendar address is replaced. They find the new one on their profile.",
  "signed-out": "They are signed out everywhere.",
  removed: "Their access is removed.",
  restored: "They have access again. Make them a personal link if they need one to sign in.",
};

interface Answer {
  /** Shown once, in the answer to the request that made it. */
  link?: string;
  typed?: { name: string; email: string };
  mistakes?: MemberMistakes;
  /** Why an action was refused, shown where its button is. */
  refused?: { action: string; reason: string };
}

async function memberPage(
  store: Store,
  viewer: Viewer,
  id: string,
  { link, typed, mistakes = {}, refused }: Answer = {},
  done = "",
) {
  const member = await store.getViewer(id);
  if (!member) throw new HttpError(404, "Member was not found.");
  const [groups, passkeys] = await Promise.all([
    store.listGroups(),
    store.listPasskeys(),
  ]);
  // Lists they have kept to themselves are not an admin's to know about.
  const shown = new Set(visibleGroups(groups, viewer).map((group) => group.key));
  return page({
    viewer,
    member: {
      id: member.id,
      name: member.name,
      email: member.email ?? "",
      emailVerified: Boolean(member.emailVerifiedAt),
      isAdmin: member.isAdmin,
      isActive: viewerIsActive(member),
      isSelf: member.id === viewer.id,
      follows: [
        ...(member.follow === "all" ? ["The whole family"] : []),
        ...accessibleGroups(member, groups)
          .filter((group) =>
            shown.has(group.key) && (member.follow !== "all" || isPersonalGroup(group))
          )
          .map((group) => group.label),
      ],
      hasPasskey: passkeys.some((passkey) => passkey.viewerId === member.id),
    },
    typed: typed ?? { name: member.name, email: member.email ?? "" },
    mistakes,
    link: link ?? null,
    refused: refused ?? null,
    done: DONE[done] ?? null,
  }, { status: refused || Object.keys(mistakes).length ? 400 : 200 });
}

export const handlers = define.handlers({
  async GET(ctx) {
    const store = await getStore();
    const viewer = await adminViewer(ctx.req, store);
    if (!viewer) return adminDenied();
    const done = ctx.url.searchParams.get("done") ?? "";
    return await memberPage(store, viewer, ctx.params.id, {}, done);
  },
  async POST(ctx) {
    const store = await getStore();
    const admin = await adminViewer(ctx.req, store);
    if (!admin) return adminDenied();
    const { id } = ctx.params;
    const member = await store.getViewer(id);
    if (!member) throw new HttpError(404, "Member was not found.");
    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "");
    const done = (what: string) =>
      new Response(null, {
        status: 303,
        headers: { location: `/admin/viewers/${encodeURIComponent(id)}?done=${what}` },
      });
    /** Mail to the member is in their language, not the admin's. */
    const confirmAddress = (changed: Viewer) =>
      requestEmailVerification(
        store,
        changed,
        { ...mailOptions(ctx), locale: changed.locale },
        admin.name,
      );

    if (action === "save") {
      const typed = {
        name: String(form.get("name") ?? ""),
        email: String(form.get("email") ?? ""),
      };
      try {
        const saved = await updateMember(store, id, typed, admin.name);
        if (!saved.emailChanged || !saved.member.email || !viewerIsActive(saved.member)) {
          return done("saved");
        }
        return done(await confirmAddress(saved.member) ? "mailed" : "unmailed");
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        return await memberPage(store, admin, id, { typed, mistakes: memberMistakes(error) });
      }
    }

    try {
      if (action === "admin" || action === "member") {
        await setAdminRole(store, id, action === "admin", admin);
        return done(action);
      }
      if (action === "remove") {
        await removeAccess(store, id, admin);
        return done("removed");
      }
      if (action === "restore") {
        // Their address may have been changed meanwhile, when no mail was sent.
        const restored = await restoreAccess(store, id, admin);
        const now = await store.getViewer(id);
        if (restored && now) await confirmAddress(now);
        return done("restored");
      }
      if (!viewerIsActive(member)) {
        throw new ValidationError("They have no access now. Give it back first.");
      }
      if (action === "link") {
        // Answer with the page itself: the link is shown once and never in an address.
        const link = await createPersonalLink(store, member, publicOrigin(ctx.url), admin.name);
        return await memberPage(store, admin, id, { link });
      }
      if (action === "calendar") {
        await replaceFeedToken(store, member, admin.name);
        return done("calendar");
      }
      if (action === "sign-out") {
        if (member.id === admin.id) {
          throw new ValidationError("Sign yourself out everywhere from your own profile.");
        }
        const removePasskeys = form.get("passkeys") === "on";
        await signOutEverywhere(store, member, { admin, removePasskeys });
        return done("signed-out");
      }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
      const refused = { action, reason: error.message };
      return await memberPage(store, admin, id, { refused });
    }
    throw new HttpError(400, "Unknown action.");
  },
});

/** One thing an admin can do for a member: what it means, then the button. */
function Action(
  { title, refused, children, text }: {
    title: string;
    text: ComponentChildren;
    refused?: string | false | null;
    children: ComponentChildren;
  },
) {
  return (
    <section class="px-4 py-5 sm:px-6">
      <h3 class="font-semibold">{title}</h3>
      <p class="mt-1 text-ink-2">{text}</p>
      {refused && <p role="alert" class="mt-2 text-danger">{refused}</p>}
      <div class="mt-3">{children}</div>
    </section>
  );
}

export default define.page<typeof handlers>(({ data }) => {
  const { member, link } = data;
  const refused = (...actions: string[]) =>
    data.refused && actions.includes(data.refused.action) && data.refused.reason;
  return (
    <>
      <title>{`${member.name} | Family Calendar Admin`}</title>
      <AdminShell current="viewers" viewerName={data.viewer.name} calendarUrl="/calendar/">
        <a
          href="/admin/viewers/"
          class="inline-flex min-h-11 items-center font-medium text-accent-2 underline underline-offset-2"
        >
          All members
        </a>
        <h1 class="mt-2 text-2xl font-semibold tracking-tight">{member.name}</h1>
        <p class="mt-2 flex flex-wrap gap-2">
          {member.isAdmin && <span class="badge bg-gold-soft text-gold">Administrator</span>}
          {member.isActive
            ? <span class="badge bg-accent-soft text-accent-2">Has access</span>
            : <span class="badge bg-inset text-ink-2">No access</span>}
        </p>
        <p class="mt-3 text-ink-2">Follows: {member.follows.join(", ") || "nothing"}</p>

        {data.done && <AdminNotice>{data.done}</AdminNotice>}

        {link && (
          <section class="mt-6 max-w-2xl rounded-xl border border-accent/40 bg-accent-soft p-5">
            <h2 class="text-lg font-semibold">Personal link for {member.name}</h2>
            <p class="mt-1 text-ink-2">
              Copy it now: it is only shown here once. It works on all their devices until you make
              a new one or they are signed out everywhere. Whoever has it can sign in as them.
            </p>
            <div class="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
              <code class="min-w-0 truncate font-mono sm:flex-1">{link}</code>
              <CopyButton value={link} label="Copy personal link" />
            </div>
          </section>
        )}

        <form method="post" class="card mt-6 grid max-w-2xl gap-5 p-4 sm:p-6">
          <input type="hidden" name="action" value="save" />
          <MemberFields
            typed={data.typed}
            mistakes={data.mistakes}
            emailHint={!member.email
              ? "With an email address they can sign in without help from you."
              : `${
                member.emailVerified ? "Confirmed." : "Not confirmed yet."
              } A new address has to be confirmed again, and sign-in links already mailed to the old one stop working.`}
          />
          <button type="submit" class="btn btn-primary justify-self-start">Save</button>
        </form>

        <div class="card mt-6 max-w-2xl divide-y divide-line">
          {member.isActive && (
            <>
              <Action
                title="Personal link"
                text="For signing in without email. A new link replaces the earlier one. Devices already signed in stay signed in."
                refused={refused("link")}
              >
                <form method="post">
                  <input type="hidden" name="action" value="link" />
                  <button type="submit" class="btn btn-ghost">Make a new personal link</button>
                </form>
              </Action>

              <Action
                title="Calendar address"
                text="Replace it if someone else has got hold of it. Their calendar app stops getting updates until they set it up again with the new address from their profile. They stay signed in here."
                refused={refused("calendar")}
              >
                <ConfirmPopover
                  id="confirm-calendar"
                  triggerClass="btn btn-ghost"
                  trigger="Replace the calendar address"
                  message={`The birthdays stop updating in ${member.name}'s calendar app, on every device, until it is set up again with the new address. Help them with that afterwards.`}
                  confirmLabel="Replace it"
                >
                  <input type="hidden" name="action" value="calendar" />
                </ConfirmPopover>
              </Action>
            </>
          )}

          {member.isSelf && (
            <Action
              title="Your own access"
              text="You can't remove your own access or administrator role. Another administrator can."
              refused={refused("admin", "member", "remove", "restore", "sign-out")}
            >
              <a href="/profile/" class="btn btn-ghost">Go to your profile</a>
            </Action>
          )}

          {!member.isSelf && member.isActive && (
            <Action
              title="Sign out everywhere"
              text="If a device is lost, or someone else has their link. It ends every sign-in and every link they have been given. The calendar app keeps working."
              refused={refused("sign-out")}
            >
              <ConfirmPopover
                id="confirm-sign-out"
                triggerClass="btn btn-ghost"
                trigger="Sign them out everywhere"
                message={member.email
                  ? `${member.name} has to sign in again on every device. They can have a link mailed to ${member.email}, or get a new personal link from you.`
                  : `${member.name} has to sign in again on every device. They have no email address here, so make them a new personal link afterwards.`}
                confirmLabel="Sign them out"
              >
                <input type="hidden" name="action" value="sign-out" />
                {member.hasPasskey && (
                  <label class="flex min-h-11 w-full items-center gap-2">
                    <input
                      type="checkbox"
                      name="passkeys"
                      class="size-5 shrink-0 accent-accent"
                    />
                    <span>
                      Also remove sign-in with face, finger or screen lock, if others can unlock the
                      lost device
                    </span>
                  </label>
                )}
              </ConfirmPopover>
            </Action>
          )}

          {!member.isSelf && (member.isActive || member.isAdmin) && (
            <Action
              title="Administrator"
              text={member.isAdmin
                ? "They manage members, branches, invites and the newsletter. Without the role they keep their access as a member."
                : "Lets them manage members, branches, invites and the newsletter. It doesn't open anyone's private list."}
              refused={refused("admin", "member")}
            >
              <ConfirmPopover
                id="confirm-role"
                triggerClass="btn btn-ghost"
                trigger={member.isAdmin ? "Remove the role" : "Make administrator"}
                message={member.isAdmin
                  ? `${member.name} can no longer open these pages. Nothing else changes for them.`
                  : `${member.name} will be able to do everything you can here, including removing your role.`}
                confirmLabel={member.isAdmin ? "Remove the role" : "Make administrator"}
              >
                <input
                  type="hidden"
                  name="action"
                  value={member.isAdmin ? "member" : "admin"}
                />
              </ConfirmPopover>
            </Action>
          )}

          {!member.isSelf && (member.isActive
            ? (
              <Action
                title="Remove access"
                text="Signs them out everywhere, and stops their links, calendar address and mail. People and events they have added stay. You can give access back later."
                refused={refused("remove")}
              >
                <ConfirmPopover
                  id="confirm-remove"
                  triggerClass="btn btn-danger"
                  trigger="Remove access"
                  message={`${member.name} can no longer open the family calendar, and the calendar app stops getting birthdays.`}
                  confirmLabel="Remove access"
                >
                  <input type="hidden" name="action" value="remove" />
                </ConfirmPopover>
              </Action>
            )
            : (
              <Action
                title="Give access back"
                text={`Their calendar app, their mail and sign-in with face or finger work again as before${
                  member.isAdmin ? ", and they are an administrator again" : ""
                }. Old links and devices don't: they sign in again.`}
                refused={refused(
                  "restore",
                  "link",
                  "calendar",
                  "sign-out",
                )}
              >
                <form method="post">
                  <input type="hidden" name="action" value="restore" />
                  <button type="submit" class="btn btn-primary">Give access back</button>
                </form>
              </Action>
            ))}
        </div>
      </AdminShell>
    </>
  );
});
