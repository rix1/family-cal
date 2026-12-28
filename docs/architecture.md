# Architecture

> **Status:** Implemented baseline. The repo now runs as a Fresh 2 / Vite app:
> structured store (Deno KV) → Fresh routes/generator/API → per-viewer iCal
> feeds, web app, and admin. New KV stores are empty; CSV files in `seed/` are
> loaded only by the explicit `deno task seed` command.

## Decision

The locked architecture is:

**Structured store → serverless generator → per-viewer iCal feeds.**

Calendar apps (Google, Apple, Outlook) are **subscribers**, not the source of
truth. Each person subscribes to a personal feed URL that returns exactly the
events relevant to them, with reminders applied to their taste.

## Principles

1. **One structured source of truth.** Facts (people, events, relationships)
   live in a structured store, never in a calendar app or a prose document.
2. **Calendars are render targets.** We emit standard iCal; Google/Apple/Outlook
   just display it. We never depend on a calendar app's data model.
3. **Members have a stable id.** Everything a person owns refers to it. Names
   and email addresses can change or be shared, so nothing is matched on them.
4. **Vendor-neutral.** The design depends only on (a) a structured store, (b) a
   function that emits iCal, (c) a small edit API. Any of D1 / Turso / Postgres /
   SQLite satisfies (a); any serverless runtime satisfies (b)/(c).
5. **Computed, not hand-maintained.** Holidays, ages, "would have turned", and
   milestone flair are derived at generation time, not stored.
6. **Language-agnostic, but TypeScript → Deno preferred.** No part of the design
   requires a specific language. If we go TypeScript (likely, given it's a
   web/iCal/text-emitting workload), the preferred runtime is **Deno / Deno
   Deploy**: native TS with no build step, web-standard `Request`/`Response` for
   the feed and edit endpoints, and an optional built-in store (Deno KV) if we
   want to stay in one ecosystem. This is a preference, not a lock-in — the seams
   below keep other runtimes viable.

## Overview

```mermaid
graph TD
    subgraph Source of truth
      DB[Structured store<br/>people · events · groups · members]:::accent0
    end
    subgraph Serverless
      GEN[Generator<br/>holidays Computus · ages ·<br/>would-have-turned · reminders]:::accent1
      API[Edit API<br/>writes · audit log]:::accent2
    end
    F1[cal/&lt;token-a&gt;.ics<br/>viewer A's subset]:::accent3
    F2[cal/&lt;token-b&gt;.ics<br/>viewer B's subset]:::accent3
    APP[Google / Apple / Outlook<br/>native UI + reminders]:::accent4
    EDIT[Editor UI]:::accent5

    DB --> GEN
    GEN --> F1
    GEN --> F2
    F1 --> APP
    F2 --> APP
    EDIT --> API
    API --> DB
```

## Components

### 1. Structured store

Holds the canonical data. See the data model below. One class, `Store`
(`lib/store.ts`), wraps Deno KV; tests open it on `":memory:"`. Anything that
reads a record, changes it and writes it back goes through an `update…` method,
which commits only if the record is unchanged since it was read and otherwise
applies the change again to the newer one.

### 2. Generator (serverless function)

Turns stored facts into a per-viewer iCal document on request:

- **Holidays are computed, not stored.** Every NO/DK public holiday is either
  fixed-date or Easter-relative; Easter is deterministic (Computus). A small pure
  function produces correct holidays for any year — no external API, no yearly
  maintenance, no stale table. Holiday sets (NO, DK) are opt-in per viewer.
- **Derived fields** are applied here: current age, milestone flair, and the
  deceased rephrasing (`turned 94` → `would have turned 94`).
- **Recurring vs one-time** events are both emitted, but only recurring ones get
  an `RRULE:FREQ=YEARLY`. One-time future events (e.g. an upcoming confirmation)
  appear once.
- **Reminders** (`VALARM`) are applied per the viewer's saved preference and the
  per-kind default policy (birthdays on, others off by default). All-day-safe
  triggers (land at ~9am, never midnight). Note: Apple/Outlook honor embedded
  alarms; Google applies its own per-calendar default.

### 3. Per-viewer iCal feeds

- URL shape: `…/cal/<feed token>.ics`. The feed token gives read-only access to
  one member's calendar and nothing else. The member can replace it.
- **Subsetting** uses the groups the member has access to (see Access below), so
  each feed contains only what that person opted into.
- Subscribers add the URL once ("Subscribe from URL"). Updates propagate on the
  app's refresh schedule.
- **Refresh caveat:** Google polls external feeds slowly (often 12–24h+, not
  controllable). Irrelevant for birthdays (known far ahead); acceptable for this
  domain. We do **not** push into Google-owned calendars via their API, because
  that re-couples us to Google and forces N calendars for relevance.

### 4. Edit API + identity + audit

- Writes go through a small authenticated endpoint (replacing today's
  download-and-commit flow).
- The member comes from the session cookie. No API path or page carries a token.
- People and events are saved one at a time, with their history (see below).
- The audit log records who did what, for admins.

## Data model (sketch, not final)

```
Person {
  id
  name
  born:  "YYYY-MM-DD" | "MM-DD" | null   // partial/unknown allowed
  died:  "YYYY-MM-DD" | null             // drives "would have turned" + remembrance
  affiliation: "no"                      // the one group they are filed under
  notes: string                          // free text for informal color
  phone?: "+4791234567"                  // see Photo and phone
  photo?: photo id
  parents?: [person ids]                 // see Relations
  partners?: [person ids]                // stored on both
}

Event {
  id
  kind:   "wedding" | "baptism" | "confirmation" | "other"
  title:  string                          // "Bryllupsdag"
  date:   "YYYY-MM-DD" | "MM-DD"          // every event recurs yearly by nature
  groups: ["no", "dk", ...]               // the groups that see it (1+)
  notes:  string                          // free text; @id mentions link people
  // reminders are NOT stored per-event; see reminder policy
}

Viewer {                                  // a member
  id                                      // random, never changes
  name
  email?, emailVerifiedAt?                // optional; a couple may share one
  follow: "all" | ["no", "dk", ...]       // see Access
  isAdmin: bool
  signInEpoch?                            // raised to end every session and link
  feedToken                               // the secret in the calendar address
  personId?                               // "Dette er meg"
  locale?, newsletter?, remindersSince?, expiredAt?
}

Session {                                 // one per device
  id                                      // SHA-256 of the cookie's token
  viewerId, epoch, method, device, createdAt, lastSeenAt, expiresAt
}

SignInLink {
  id                                      // SHA-256 of the link's token
  viewerId, epoch, createdAt
  kind: "email" | "verify" | "personal"   // the first two work once
  email?, expiresAt?, usedAt?
}
}
```

Notes:

- `birthday` events are **derived** from `Person.born` rather than stored
  separately; explicit `Event`s are for things like weddings/baptisms. Events
  reference people informally via `@id` mentions in `notes`; visibility comes
  from the event's own `groups`, which may overlap with or be distinct from
  any person's groups.
- A database from an older version is brought up to date by the server, once, at
  start (`lib/upgrade.ts`). Each step is one atomic commit together with the new
  format number, so an interrupted upgrade is simply run again. Scripts never
  upgrade: they stop with a message when the format is not the current one.
- Scripts may write while the server runs. SQLite lets one process write at a time
  and Deno KV answers the other with an error, so every write in `lib/store.ts`
  goes through `#commit`, `#set` or `#delete`, which wait for their turn for up to
  three seconds.
  `deno task rehearse-upgrade` tries it on a copy first
  (`scripts/rehearse_upgrade.ts`). A new step needs a reader there, so that the
  rehearsal can compare what every member reaches before and after.

## Members, sign-in and access

**One session per device.** The browser holds a random token in one HttpOnly
cookie; the database holds its hash. A session lasts a year from the last visit.
Admins have no separate sign-in: `viewer.isAdmin` decides.

**Ways in.** All of them end in `startSession`:

- An invite, which creates the member.
- A link mailed on request. It works once, for 30 minutes. When several members
  share the address, the mail has one button for each.
- A personal link from an admin (`/view/…`), for someone who doesn't use email.
  It works until a new one is made or the member signs out everywhere.
- A passkey, handled by SimpleWebAuthn and bound to the hostname of `BASE_URL`.

Opening a link only shows a page with a button. The button uses the link up, so
mail scanners and chat previews can't. The page says who they will be signed in
as, and whether that replaces someone else on the device. A link that no longer
works shows the sign-in form in its place. The link that confirms an address signs
nobody in, so there the button presses itself once the page is looked at
(`SubmitAtOnce`).

**Signed out on the way to a page.** Member and admin pages answer with
`signInFirst(ctx)`, which sends the visitor to `/login?next=…`. `next` follows
them through every way of signing in, and is stored with a mailed link, which may
be opened on another device. It comes from the visitor, so `returnPath` in
`lib/return_path.ts` checks at every use that it is a path on this site. APIs
answer 401. A form that gets one shows `SignedOutNotice`, which opens sign-in in
a new tab so that nothing typed is lost.

**Without an email.** An email is optional, so someone who joins without one is
told right away how to get back in: with a passkey, or by asking for a new link.
Member-facing text says "passnøkkel", as phones do, and that it means face,
fingerprint or screen lock.

**Email addresses.** An address counts as confirmed once a link mailed to it has
been used. Until then it gets only sign-in and confirmation mail: use
`mailAddress(viewer)` for everything else.

**Signing out everywhere** ends every session and link of the member in one
write. The calendar subscription keeps working; its address is replaced
separately. Passkeys stay, since they open only with the owner's face, finger or
screen lock and are the easiest way back in. A checkbox removes them too, for
someone who has lost a device that others can unlock.

**Access.** `accessibleGroups(viewer, groups)` in `lib/access.ts` is the one
rule, used by every read and every write:

| Group                  | The member has access when                    |
| ---------------------- | --------------------------------------------- |
| Branch                 | they follow it, or follow `"all"`             |
| Their own list         | always                                        |
| Someone else's list    | it is shared and they chose to follow it      |

`follow` is `"all"`, which is every branch, including ones added later, or a list
of keys. `"all"` never includes someone's list; those a member follows besides the
whole family are in `followLists`. The forms ask which of the two it is, and don't
guess it from every branch being ticked (`followFromForm`).
New members start with `"all"`. Any member may choose to follow any branch, so this is
about relevance for branches and about privacy for lists. Admins get no extra
access to private lists.

**Limits.** Requests that need no session are limited per client address. Behind
a proxy, `TRUSTED_IP_HEADER` names the header the proxy puts it in.

**Administrators.** There is always one. An admin can't change their own role or
access, and changes of either go through `store.updateMembership`, one at a time,
which also checks that the one who acts is still an admin. Removing access keeps
the record: giving it back brings back the calendar address, passkeys, mail and
role, but no earlier device or link. What an admin does is logged in their name.

### Branches

Admins change one branch at a time (`lib/branches.ts`). The key is made by the
server, never changes, is never used again and is never shown.

- **Nothing is filed where nobody can see it.** Every save of a person or an
  event checks, in the same commit, that a group it is moved to is there and
  isn't closing.
- **Merging** marks the branch as `closing`, then moves its people and events with
  their whole history, then its followers, and removes the branch last. If it
  stops halfway, the branch is still in the list and its page offers to finish.
  A save into the branch meanwhile is either moved along or refused, and whoever
  chooses to follow it follows the other one.
- **What members follow** is stored with `store.updateFollow` or `createViewer`,
  which check in the same commit that the groups are still as they were.
- **Deleting** is only for a branch that nothing is in, and that no history names.
  Otherwise something deleted from it could not be brought back. Merge it instead.
- The last branch can't be merged or deleted.
- An admin sees lists that members share, never the ones they keep to themselves:
  not the name, the owner or how many there are.

### Relations

A person has up to two parents and one partner, by person id. Siblings, children
and "how are we related" are worked out from those (`lib/calendar/family.ts`).

- A relation is shown only to those with access to **both** people. Send people to
  a page or an API answer through `visiblePeople` (or `calendarViewData` and
  `viewPeople`, which use it), never straight from the store.
- What an editor can't see is kept when they save, beside what they chose. That
  is why a record may hold a third parent or a second partner. Someone who can
  see them all can remove one.
- A partner is stored on both people. Everything that changes `parents` or
  `partners`, including bringing back an older version of a person, goes through
  `savePeople`, and writes what `partnerWrites(people, before, after)` returns in
  the same commit.
- Deleting a person leaves their id with their relatives, where it is ignored. If
  the person is restored, the relations are back.

### Photo and phone

- Both follow the access to the person, and are only for the pages: never in the
  calendar feed, on the printed calendar or in mail.
- A photo is shrunk and drawn anew in the browser, which leaves out where it was
  taken. The server takes JPEG and WebP up to 60 KB and checks the bytes
  (`readPhoto`). It is stored under its own key, `photos / person id / photo id`,
  and the person holds only the id.
- Each upload gets a new id. Photos that were replaced or removed are no longer
  served, but stay stored so that an undo can point back to them.
  They are deleted when the person is erased.
- `/photos/<person id>/<photo id>` checks access on every request. The browser may
  keep a copy, but has to ask before using it.
- Phone numbers are stored as `+` and digits (`lib/phone.ts`). Eight digits
  without a country code count as Norwegian, and the form says so while typing.

### History and permanent removal

Everyone may change what they have access to, so every change can be taken back.
People are only written through `savePeople` and events through `saveEvent`
(`lib/records.ts`), which store the change in the same commit: who, when, and the
whole record before and after. New fields need nothing extra, except those that
point to another person: they must follow `parents` and `partners` in
`lib/relations.ts` and `lib/history.ts`. A record has to fit twice in one database
value (64 KB), so keep anything large, such as a photo, in a record of its own.

- **Deleting** removes the record and leaves the history, so undoing the deletion
  brings it back as it was. Nothing that lists people or events has to filter
  out deleted ones.
- **Undoing** applies to the latest change only. When something newer has been
  saved, the answer says so. An undo is a change like any other, and can be
  undone.
- **One save, one undo.** What a save changed shares its `save` number: the person
  who was edited (`part` 0), partners, and relatives added along. An undo takes
  back all of it. Relatives something newer has been saved about are left as they
  are, and the answer has their ids in `missed`.
- **Showing** it: `/calendar/changes`, for everything or one person or event. A
  new field is mentioned as "other details" until it has a `changes.field.…`
  text; then its name and, for plain text, its values are shown.
- **Branches of an event** that the editor doesn't follow keep it, both when the
  event is edited and when a change is undone (`keepBranches`).
- **Editing** sends only the fields that were changed, so two people can work on
  the same person at once.
- **Access** to the history follows the record. A change is shown to someone with
  access to both sides of it, and only while they have access to the record as it
  is now. Moving someone out of a private list reveals nothing from the list.
- **Relations** in the history show only when the relative is within reach now and
  was then. A change that was only about others isn't shown, doesn't count as
  something newer, and stays as it is through an undo.

**Permanent removal.** History is kept until an admin removes a person for good.
The rule: *only someone already deleted can be erased, and erasing removes the
person, their whole history, their photos, every audit entry about them, and
their id from relatives and members.* Whoever stores something new about people
adds it to `removeDataOf` in `lib/history.ts`. The audit log then
says that somebody was erased, by whom and when, but not who. An admin can't
erase someone in another member's private list; the owner has to move them to a
branch first. Erasing doesn't reach what others wrote about the person in their
own notes, newsletters already made, calendars that already fetched the birthday,
or backups.

Erasing begins by marking the last change (`store.beginErasing`). From then on
the person can't be brought back, only erased. If it stops halfway, the page for
admins says so, and doing it again finishes it.

### Functions to build on

| Need                                   | Function                                                      | In                   |
| -------------------------------------- | ------------------------------------------------------------- | -------------------- |
| Change a person                        | `addPerson`, `updatePerson`, `deletePerson`, returning `change` | `lib/people.ts`  |
| Change an event                        | `addEvent`, `updateEvent`, `deleteEvent`, returning `change`  | `lib/family_events.ts` |
| History and undo                       | `recentChanges(store, viewer)`, `undoChange(store, {kind, id, number}, viewer)` | `lib/history.ts` |
| Erase a deleted person                 | `deletedPeople(store, admin)`, `erasePerson(store, id, admin)` | `lib/history.ts` |
| A JSON route for members               | `memberApi(ctx, run)`                                         | `lib/member_api.ts` |
| Who is asking                          | `sessionViewer(req, store)`, `adminViewer(req, store)`        | `lib/viewer_auth.ts`, `lib/admin_auth.ts` |
| Send them to sign in, and back         | `signInFirst(ctx)`, `nextPath(ctx)`                           | `lib/viewer_auth.ts` |
| Check a return address                 | `returnPath(value, publicOrigin(url))`                        | `lib/return_path.ts` |
| What they have access to               | `accessibleGroups`, `accessibleKeys(viewer, groups)`          | `lib/access.ts`      |
| What they can choose to follow         | `visibleGroups(groups, viewer?)`                              | `lib/access.ts`      |
| People as a viewer may see them        | `visiblePeople(people, sees)`                                 | `lib/relations.ts`   |
| Save a person with relatives           | `addPerson`, `updatePerson`                                   | `lib/people.ts`      |
| Create a member                        | `createMember(store, input, actor)`                           | `lib/members.ts`     |
| Join through an invite                 | `joinThroughInvite(store, inviteToken, input)`                | `lib/members.ts`     |
| Change what they follow                | `setFollow(store, viewer, follow, followLists)`, `followFromForm` | `lib/members.ts`     |
| Change a member's name or address      | `updateMember(store, id, { name, email }, actor)`             | `lib/members.ts`     |
| Take access away, or give it back      | `removeAccess`, `restoreAccess(store, id, admin)`             | `lib/members.ts`     |
| Make or unmake an administrator        | `setAdminRole(store, id, isAdmin, admin)`                     | `lib/members.ts`     |
| Change the branches                    | `createBranch`, `updateBranch`, `mergeBranch`, `deleteBranch` | `lib/branches.ts`    |
| Where to mail them                     | `mailAddress(viewer)`                                         | `lib/members.ts`     |
| Mail someone at most once              | `tryDelivery({ update, decide, send, clock })`                | `lib/delivery.ts`    |
| End a mail with an unsubscribe link    | `unsubscribeUrl(from, viewer)`, `unsubscribeHeaders(url)`     | `lib/unsubscribe.ts` |
| Calendar address                       | `feedUrl(viewer, baseUrl)`, `replaceFeedToken(store, viewer)` | `lib/members.ts`     |
| Sign a device in or out                | `startSession(store, viewer, method, req)`, `signOut`         | `lib/viewer_auth.ts` |
| List a member's devices                | `sessionsOf(store, viewer)`                                   | `lib/viewer_auth.ts` |
| Mail a sign-in link                    | `requestLogin(store, email, mailOptions(ctx), next?)`         | `lib/login.ts`       |
| Mail a confirmation link               | `requestEmailVerification(store, viewer, mailOptions(ctx))`   | `lib/login.ts`       |
| Look at a link without using it        | `findSignInLink(store, token)`                                | `lib/login.ts`       |
| Use a link                             | `redeemSignInLink(store, token, req)`, `verifyEmail`          | `lib/login.ts`       |
| Make a personal link                   | `createPersonalLink(store, viewer, baseUrl, actor)`           | `lib/login.ts`       |
| Sign out everywhere                    | `signOutEverywhere(store, viewer, { removePasskeys })`        | `lib/login.ts`       |

`startSession` and `redeemSignInLink` return `{ viewer, cookie }`; the route sets
`cookie` as `Set-Cookie`. Change a stored member with `store.updateViewer(id, …)`,
never by writing back a copy read earlier.

## Vendor neutrality — the abstract contract

Everything else is an implementation detail behind these three seams:

| Seam            | Contract                                                   | Candidate impls                                  |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------ |
| Store           | CRUD over Person/Event/Viewer + audit append               | Deno KV, D1, Turso, Postgres, SQLite, libSQL     |
| Feed generator  | `(feed token) → text/calendar`                           | **Deno Deploy** (preferred), CF Workers, Netlify |
| Edit API        | authenticated writes + audit                               | same runtime as generator                        |

Preferred default stack: **TypeScript on Deno Deploy**, with the store behind a
thin interface. D1 / Deno KV are both fine starting points but **no code should
depend on a specific store's specifics** — keep store access behind that
interface so the engine stays swappable.

## Migration path from the current prototype

Completed:

1. Deno server serves the web app and JSON API.
2. Deno KV is the runtime source of truth, with optional explicit seeding from
   `seed/*.csv`.
3. Per-member iCal feeds exist at `/cal/<feed token>.ics`.
4. Holidays are computed with Computus instead of stored.
5. Edit API writes to KV and records audit entries.
6. `deno task issue-link` adds a member and makes their personal link; admins do
   the same, and manage people and groups, under `/admin/*`.
7. Admins can create reusable expiring invites. Each person who joins becomes a
   member of their own.
8. Members have stable ids, and sessions are per device and can be ended.

Next:

1. Enrich the model (`Event.kind`, recurring flag).

## Deferred / out of scope (YAGNI for now)

- Connection/relationship **graph view** (novelty for a calendar; revisit only if
  this becomes a family wiki).
- **Per-event/per-person reminder overrides** (per-kind default + per-viewer lead
  time covers real needs).
- **Per-person permissions** on branches (any member may follow any branch).
- Markdown-per-person / wiki-link data model and **Reflect-as-store** (rejected:
  single-admin bottleneck + lock-in).

## Open questions

- Whether one-time life events also warrant a separate **timeline** view, or just
  live on a person profile.
