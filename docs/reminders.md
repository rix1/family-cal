# Birthday reminders

"Bursdag i morgen": a mail the day before a birthday, for members who switch it on
in their profile. It is behind the `reminders` flag, which an admin switches at
`/admin/features/` and which starts at `admins`. Members outside the stage see
nothing about it.

## What is sent

One mail per member per day, with everyone who has a birthday tomorrow among those
the member can see (`accessibleKeys` in `lib/access.ts`).

- Name, and the age when the birth year is known.
- A birthday on 29 February counts as the 28th in ordinary years.
- The living only.
- No mail when there is nobody.
- In the member's language, with an unsubscribe link of their own.

Two members who share an address each get their own mail.

## When

The server looks every five minutes (`lib/reminder_scheduler.ts`) and sends what is
missing between 08:00 and 20:00, Oslo time. There is no job to set up. A machine
that slept or restarted catches up the same day. If the whole day is missed,
nothing is said about it afterwards.

It runs only in a built server with `ENVIRONMENT=PROD`. It does not run in the dev
server, tests, builds or scripts, nor when `KV_PATH` is set, since that means
somebody is looking at a copy of the database.

## Never twice

`lib/reminder_send.ts` keeps one record per member and day (`ReminderDelivery`) and
claims it in one atomic step before the mail goes out. Two processes can therefore
check at the same time. The rules for a single mail are shared with the
newsletter, in `lib/delivery.ts`:

- **Refused** by the provider: it did not go out, so it is tried again after an
  hour, with whatever is right by then.
- **No answer**: it may have gone out. It is repeated under the same idempotency
  key, and only if it would be exactly the same mail. Otherwise it is left alone.

The stage, the switch, the address and the access are read again before each mail. An
error with one member doesn't stop the others, and no error reaches the server.

The record holds the member's id, the outcome and a hash of the mail, never who it
was about. It is deleted after eight days.

## What it needs

| Variable | Why |
| --- | --- |
| `ENVIRONMENT=PROD` | It never runs otherwise. |
| `RESEND_API_KEY`, `RESEND_FROM` | To send mail. |
| `BASE_URL` | Links in the mail. |
| `LINK_SECRET` | Signs the unsubscribe link: at least 32 characters, for example from `openssl rand -base64 32`. |

If one is missing, nothing is sent and `/admin/features/` says which. The same page
shows when the check last ran and how many mails went out, in counts only.
