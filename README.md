# Family Calendar

A private calendar for birthdays and other important dates across the family.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/calendar-dark.png">
  <img alt="The calendar dashboard, showing the demo family's upcoming birthdays" src="docs/calendar-light.png">
</picture>

## Why?

With 50+ close-ish family members spanning 3–4 generations, keeping an overview
becomes genuinely hard. Birthdays live in someone's head, a paper list, or a
group chat scroll-back — and every year someone is surprised by a milestone
birthday or forgets which cousin's kid just turned five.

This app is that overview. In various shapes — a calendar dashboard, iCal
subscription feeds, a monthly email newsletter, and person pages — it answers
questions like:

- **Whose birthday is it today, and who is next?** The front page starts with
  today, then what is coming up, and the last ones in case you missed any.
- **When was that birthday again?** Round birthdays
  are called out so nobody misses a 50th or a 90th, and search and filters find
  any date without scrolling twelve months. A birthday without a year works too.
- **When was grandpa born, and when did he pass away?** Deceased relatives
  keep their dates, with "would have turned" wording and a yearly remembrance.
- **What's happening in *my* branch of the family?** Members follow the whole
  family unless they pick branches, and can keep a private list of their own.
- **Can I get this in the calendar I already use?** Every member gets a
  personal iCal feed, in Norwegian or English, for Google, Apple, or Outlook Calendar.
- **Can I have it on the fridge?** The whole year can be printed on
  paper, month by month.
- **Can someone remind me?** A mail the day before a birthday, and one newsletter a
  month with each reader's own list. Both are optional, with one click to unsubscribe.
- **How do I congratulate them?** A person can have a photo and a phone number, with
  buttons to call or send a message.
- **Do I actually know these dates by now?** A low-stakes recall quiz —
  questions drawn from the family's real birthdays — helps them stick.
- **Who is this person, again?** Parents and partners are linked, so once you have
  said who you are, the calendar can tell how you are related. Notes with `@mentions`
  hold the rest.
- **What if I get it wrong?** Every change to people and events is kept in a history
  and can be undone.

The app is a **Fresh 2 / Vite** app on Deno, backed by Deno KV. Fresh serves the
web pages, admin pages, JSON API, and per-viewer iCal subscription feeds.

## Files

| File / directory | Purpose |
| --- | --- |
| `routes/` | Fresh file routes for pages, JSON API, health check, and iCal feeds. |
| `lib/` | Domain logic: store, KV adapter, seed loading, iCal, holidays, validation. |
| `seed/*.csv` | Optional CSV data loaded by the explicit seed command. |
| `test/` | Deno tests for domain logic and Fresh route handlers. |
| `main.ts` | Fresh `App` entry point. |
| `vite.config.ts` | Fresh 2 Vite plugin config. |
| `docs/architecture.md` | Architecture notes. |
| `docs/design.md` | Visual/product design notes. |
| `docs/self-hosting.md` | Running it for real: service, HTTPS origin, email, backups. |

## Configuration

Configuration comes from environment variables. Copy the template and edit as
needed — every `deno task` loads `.env` automatically (via Deno's `--env-file`):

```sh
cp .env.template .env
```

`.env` is gitignored; keep real secrets out of the repo. `ENVIRONMENT` is
required; everything else is optional (without the email keys, mail logs to the
console instead of sending). See `.env.template` for the full annotated list;
the ones you'll most likely set:

| Variable | Purpose |
| --- | --- |
| `ENVIRONMENT` | `DEV` or `PROD`. Picks the database (`.data/dev.sqlite3` vs `.data/kv.sqlite3`) and the cookie policy (DEV allows non-Secure cookies for http). |
| `BASE_URL` | Public origin for emailed links, iCal feed URLs and passkeys. |
| `KV_PATH` | Maintenance-only override of the DB path (e.g. booting a backup copy). |
| `RESEND_API_KEY`, `RESEND_FROM` | Send real email via Resend (PROD only — DEV always logs to the console). |
| `TRUSTED_IP_HEADER` | The header your proxy puts the visitor's address in, so sign-in attempts are limited per visitor. `cf-connecting-ip` behind Cloudflare; leave it out without a proxy. |
| `LINK_SECRET` | Signs the unsubscribe link in the newsletter and the birthday reminders. Needed to send them, and for nothing else. At least 32 characters: `openssl rand -base64 32`. |
| `OLLAMA_HOST`, `INTRO_MODEL`, `OLLAMA_KEEP_ALIVE` | Local newsletter-prose model (built-in defaults work as-is). |
| `INTRO_DISABLED`, `INTRO_CMD` | Turn prose off, or shell out to a different local model command. |

Values already present in the real environment take precedence over `.env`, so
deploys can inject secrets without a file. See `docs/self-hosting.md` for a
production/self-hosting guide.

## Running

```sh
deno task dev
```

The dev server always runs on the local dev database `.data/dev.sqlite3` and
refuses to start if it doesn't exist. Two ways to create one:

1. `deno task subset` — copy the production database (`.data/kv.sqlite3`).
2. `deno task seed` — a fresh database from `seed/*.csv`; then
   issue an admin link and enter your own groups and people.

The seed command refuses to modify a non-empty database. Use `--force` to clear
people, viewers, and invites and replace groups before loading. It takes a
backup into `.data/backups/` first:

```sh
deno task seed --force
```

The dev server answers on this machine only. To try the app on a phone on the
same network, run `deno task dev:lan` instead and open the network address it
prints. Everyone on that network can reach it while it runs.

## Try it with demo data

A fictional two-branch family ships in `seed/demo/` so you can explore the app
without any real data:

```sh
cp .env.template .env
deno task seed seed/demo
deno task dev
```

Then open <http://localhost:3000/view/demo-admin> and press the button to sign in
as the demo admin, so the calendar, profile, and every `/admin/` page are live. The
data covers the interesting cases: a milestone birthday, an unknown birth
year, a remembered relative, and notes with `@mention` references.
`/view/demo-viewer` signs in a second member, who is no admin and follows only one
branch.

## Maintenance scripts and production

`seed`, `issue-link` and `set-permission` write to the **dev** database whatever
`.env` says. To change production, pass `--prod` and type `production` when
asked. A job that runs with nobody there passes `--prod --confirm=production`.
Anything that deletes or replaces records takes a backup first.

`prepare-newsletter` is the exception: a scheduled job runs it, so it follows
`ENVIRONMENT`. It only ever adds drafts and tells admins about them, and does
nothing while the newsletter is switched off.

`deno task backup` saves a verified copy of the production database to
`.data/backups/` while the calendar keeps running.

`deno task rehearse-upgrade --prod` tries a new version's database upgrade on a
temporary copy and says whether it is ready to deploy. `deno task deploy` then puts
it into production. See "Upgrading" and "Going back" in `docs/self-hosting.md`.

## Members and personal links

Add a member and print a link that signs them in:

```sh
deno task issue-link \
  --name "Solveig" \
  --email solveig@example.com \
  --prod
```

- `--email` is optional, and a couple may share one. It lets the member sign in
  on a new device themselves.
- `--groups no,dk` limits what they follow. Without it they follow the whole
  family, including branches added later.
- `--admin` makes them an administrator. Use it for the first member of an empty
  database.
- `--member ID` makes a new link for someone who is already a member, and
  `--list` shows every ID.

With `--prod`, links use `BASE_URL`; without it, `http://localhost:3000`. The link
replaces the member's previous one, so send it privately. The command also
prints their calendar subscription address.

There are no passwords. Each device stays signed in until a year after its last
visit. **Log out** ends the session on that device. **Sign out everywhere**, on
the profile page, ends every session and link of that member.

## Family invites

Administrators can create reusable, expiring signup links at `/admin/invites/`. Choose a
30-minute, 4-hour, 1-day, 7-day, or 90-day expiry, optionally cap how many people may join
(a signup limit), decide whether signups receive administrator access
(**view-only by default** — only grant admin deliberately), and share the
generated URL privately. The invite stops working once it expires or its signup
limit is reached. Until then, each person who opens it:

1. Enters their name, and an email address if they have one.
2. Follows the whole family, or picks branches.
3. Is signed in on that device. Without an email, they are first shown how to get
   back in on another one.

Everyone who joins through an invite can add and edit people and events. Invites
only grant administrator access when an admin explicitly checks that option while
creating them. Each person becomes a member of their own, while the invite itself
can be used by several family members until it expires.

## Administration

Sign in as an administrator and open `/admin/`.

- `/admin/people/` edits people in a table, one row at a time, exports `people.csv`,
  and brings back deleted people or removes them permanently.
- `/admin/groups/` edits the branches of the family, one at a time, and merges two
  into one.
- `/admin/viewers/` lists the members. Each has a page for their name, address and
  role, personal link and calendar address, and for removing access or giving it back.
- `/admin/invites/` creates and lists expiring family signup links.
- `/admin/features/` switches new features between off, admins only and everyone.
  The newsletter and birthday reminders start with admins only.
- `/admin/audit/` shows changes attributed to the member who made them, and can
  narrow to sign-ins, sign-outs, passkeys and access links.

Any member can add people and events, and edit person details, directly from the
calendar flyout. Every change is kept with who made it, and can be undone
from the message that follows it or from **Recent changes** in the account menu.

Death dates use full `YYYY-MM-DD` values. Deceased relatives keep their birthday with
“would have turned” wording and also receive a yearly remembrance event on the anniversary of
their death.

## Permissions

Every active viewer can add, edit and delete people and events. The stored property is
`Viewer.isAdmin`, which defaults to `false`: admins can additionally manage
viewers and invites, remove people for good, send the newsletter, and read the audit log.
Family invites only grant admin access when explicitly selected at creation.

Create an admin at issuance time (in the dev database unless `--prod`):

```sh
deno task issue-link \
  --name "Family admin" \
  --email admin@example.com \
  --admin \
  --prod
```

Grant or remove admin access for an existing member (`deno task issue-link --list`
shows the IDs):

```sh
deno task set-permission \
  --member ID \
  --admin true \
  --prod

deno task set-permission \
  --member ID \
  --admin false \
  --prod
```

Every member can open their own calendar and iCal feed, and add or edit people and
events in the groups they have access to.

## Subscribing

In Google, Apple, or Outlook Calendar, choose "Subscribe from URL" and paste the
calendar address from your profile page.

## Testing / build

```sh
deno task check
deno fmt --check
deno lint
deno task build
deno task smoke
```

The last one starts what was just built, with made-up people in a temporary
database, and uses it as a family would: joining, adding, undoing, signing in
again. It also opens every page in both languages. GitHub Actions runs the same
five on every pull request.

Generated Fresh output lives in `_fresh/` (scratch builds) and `_prod/` (what
production serves; written only by `deno task deploy`, which keeps the build before
it in `_prod_previous/`). All are git-ignored.
