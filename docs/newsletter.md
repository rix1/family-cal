# Monthly Birthday Newsletter

One issue a month. An admin writes, or lets a local model write, a short text
that is the same for everyone. Below it each reader gets a list of dates from
the branches and lists they have access to. Delivery goes through Resend, one
email per reader.

> **Status:** Implemented, and launched in steps: see "Launch stages".

## Launch stages

The newsletter is behind the `newsletter` flag (`lib/flags.ts`), which an admin
switches at `/admin/features/` without a deploy. It starts at `admins`.

| Stage | Who has it |
| --- | --- |
| `off` | Nobody. Nothing is drafted or sent. |
| `admins` | Admins. Other members see no copy, link, page or mail about it. |
| `everyone` | All members, once they sign up. |

- Pages ask `featureEnabled` before they mention it. Copy that exists in two
  versions has the plain one under `x` and the one that mentions the newsletter
  under `x.newsletter`. `test/newsletter_gate_test.ts` renders the pages at each
  stage and fails when one of them gives it away.
- Every list of recipients starts in `activeSubscribers`, which needs the stage.
  It also needs a confirmed address (`mailAddress`). Sending asks again right
  before each mail, so switching back stops a run.
- Someone who signed up while it was open keeps the sign-up, but gets nothing
  until the stage covers them again.

## Who gets what

| Part | From | Same for everyone |
| --- | --- | --- |
| Subject, title, text | The issue an admin edits | Yes |
| "Hei Astrid," | The reader's first name | No |
| Birthdays, anniversaries, events | `readerDates`: `accessibleKeys` in `lib/access.ts` | No |
| Unsubscribe link | Signed for that reader | No |

- Readers with nothing on their list that month get no mail.
- Two members who share an address each get their own mail.
- Everything except the shared text is in the reader's language. The subject and
  title an admin writes are Norwegian, so other languages get the standard ones.
- Notes and holidays never go in the mail.

### Keeping the shared text neutral

The shared text reaches readers who follow different branches, so it must not name
anybody.

- `buildPrompt` and `buildTitlePrompt` take the month and nothing else. No name,
  date, count or branch can reach the model, and no standard text holds one.
- Before sending, the admin page warns when the text seems to name somebody
  whom a reader can't see (`unseenNames`). It matches first names, so it is a hint.
  It never mentions people on a list that somebody else keeps private.

### What an admin sees

The preview is the admin's own copy. For the other readers the page shows how
many dates they get, never which. The finished mails stored while an issue is
being sent aren't shown anywhere.

## Making an issue

- An admin picks a month at `/admin/newsletters/`, or a scheduled
  `deno task prepare-newsletter` makes next month's and mails the admins a link.
  Nothing is sent automatically.
- The month is the id of the issue, so there is only ever one. Asking for a month
  that has one opens it.
- "Write with the model" replaces the subject, title and text, including edits. Without a
  model, or when it fails, a plain text is used that can be sent as it is.

## Sending

`lib/newsletter_send.ts`, with the rules for a single mail in `lib/delivery.ts`. The
status only moves forward: `draft`, `sending`, `sent`.

1. Pressing Send claims the issue in one atomic step. That freezes the text and
   the list of readers, and a second click finds nothing to claim.
2. Every reader's mail is finished and stored (`NewsletterMail`) before the
   first one leaves. A retry sends the stored mail, so it is byte for byte the
   same under the same idempotency key.
3. Each reader is claimed before their mail goes out, and the outcome is
   stored after: sent, refused, or no answer.
4. When nobody is left to try, the issue is `sent` and the stored mails are
   deleted. Until then the admin page offers "Send to the rest", which never
   mails anyone who has it.

A mail that got no answer may have arrived. It is repeated with the same
idempotency key, which makes Resend deliver it once, and only while Resend
remembers the key. After that it is left as unclear rather than sent twice.

A stored mail can go out of date: the reader lost access to a branch in it, or
changed address. If it certainly never went out it is made again. If it is in
doubt it is not repeated. Someone who unsubscribes or leaves during a run is
skipped.

"Send test" goes to the confirmed address of the admin who presses it, never to
another one.

Only drafts can be deleted. An issue that was sent, wholly or partly, stays as the
record of who got it.

The example members can look at is made up (`lib/newsletter_example.ts`). It
must never read stored issues or people.

## Unsubscribing

Each mail has a link of the reader's own to `/newsletter/unsubscribe`, which works
without signing in. The same link is in the `List-Unsubscribe` header, together
with `List-Unsubscribe-Post`, so mail programs can show their own button
(RFC 8058).

- Opening the link shows a button and changes nothing. Pressing it, or the mail
  program's button, unsubscribes that one member.
- The link works at every launch stage, and again if it is used twice.
- It is signed with HMAC-SHA-256 (`lib/signed_links.ts`) for this purpose only, so
  it can't be used for anything else. The birthday reminders have a link of their
  own (`lib/unsubscribe.ts`).

The key is `LINK_SECRET`, at least 32 characters, for example from
`openssl rand -base64 32`. Without it the app runs as usual, but the newsletter
can't be sent: the admin page says why, and sending stops before anything is
claimed. `BASE_URL` is needed for the same reason. Changing the secret breaks the
links in mails already sent.

## Drafts in the old format

There used to be one draft per combination of branches. Those are still in the
database and show in the admin list as "old format". They can't be edited or
sent, and the ones that were never sent can be deleted.
