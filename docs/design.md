# Family Calendar Design Spec

## Product Feel

Professional, warm, and calm. The page should feel like a lightweight family operating system: useful at a glance, personal in the details, and polished enough to share with relatives without explanation.

## Visual Direction

One token-based design system lives in `styles.css` (Tailwind v4 `@theme`); every page —
calendar, admin, invite, about, errors — reads the same semantic tokens, and dark mode only swaps
token values (no per-component overrides anywhere).

Deliberate rules, in priority order:

- **Color is meaning.** Teal accent marks "now and next" only (today, next-up, active states,
  primary actions). Gold is reserved for milestone birthdays. Norway blue / Denmark red appear
  only as holiday country badges. Everything else is the warm neutral ramp
  (`page → inset → surface`, `ink/ink-2/ink-3`).
- **Surfaces, not decoration.** Three background levels: `page` (warm porcelain canvas),
  `surface` (cards), `inset` (quiet rows, fact boxes, hover states). 1px `line` borders and a
  whisper of shadow; real shadows only on popovers and the person sheet.
- **Typography carries hierarchy.** System sans; semibold headings with slightly tight tracking;
  14px semibold "kicker" labels in sentence case for section headings; tabular numerals on every
  date and count.
- **No emoji in the UI.** All iconography — event-type glyphs (cake, candle, rings), milestone
  spark, search, chevrons, close, brand — is stroke SVG. The one exception is iCal feed/export
  titles (e.g. `🎂 Name`), which are content delivered into external calendars, not app chrome.
- **Outlines you can see.** Form fields, chips and switches are drawn with `--field` (3:1 or more).
  `line` and `line-2` are for decoration only.
- **One shape scale.** Controls 8px, cards 12px, sheet 16px; pills only for toggles (chips),
  badges, and the account chip.
- Shared component classes: `.btn` (+`-primary/-ghost/-danger/-sm`), `.input`, `.card`, `.chip`,
  `.badge`, `.switch`, `.kicker`, `.menu`, `.data-table`, `.sheet`, `.toast` — calendar and admin draw from
  the same set so the app reads as one product.
- Brand mark: an eight-point "celebration spark" in an accent rounded square, used in the header
  and on access/invite/error pages.

## Readability

Readers range from a child to an 85-year-old on a phone. These are requirements, not taste:

- **Two sizes for text.** Running text, form fields and buttons are 16px (the default, no class).
  Secondary text is 14px (`text-sm`). Nothing is smaller: `text-xs` is removed from the theme.
- **Contrast.** Every text color reaches 4.5:1 on every surface, in both themes. Never fade text
  with an alpha (`text-ink/60`); pick `ink-2` or `ink-3`.
- **Targets.** Everything you tap is at least 44px high (`min-h-11`, built into `.btn`, `.input`,
  `.chip`, `.menu` and `.switch`), except links inside a sentence.
- **Text size follows the reader.** Sizes and heights are rem, and boxes with text use min-heights.
- **Long names wrap.** Names are not cut off; a page never scrolls sideways at 320px.
- **Keyboard and screen readers.** One focus ring for everything, focus stays inside an open sheet
  (`useFocusTrap`) and returns to where it came from, icon-only controls have an `aria-label`, and
  nothing is told only on hover (no `title` attributes).
  Write `aria-checked`, `aria-pressed` and friends as `"true"`/`"false"` strings: a boolean loses its
  value in server-rendered HTML.

`test/readability_test.ts` computes the contrast of the token pairs and fails on smaller or faded
text.

## Interaction

The front page answers "is it anyone's birthday, and who is next?" before anything else. On a phone it
is one column, in this order:

1. **Today**: the date, then a teal card per birthday. People who have passed get a quiet card.
2. **Coming up**: the next six birthdays, each with a date tile, the name, and one plain sentence
   ("Fyller 43 år på lørdag"). Teal marks the very next one, gold a milestone. On a phone a small,
   quiet button beside the heading swaps the list for the ones recently celebrated, and back.
3. **Find someone**: a labelled search field with a square button beside it that goes to one of the
   coming twelve months, then "Kalender | Personer" and the filter.
4. **Timeline**: from today, four months at a time, with buttons for later and earlier months. It
   does not load endlessly, so what comes after it can be reached.
5. **Quieter things**: the invitation to fill in missing birthdays, and the quiz, which is in the
   menu too. On wide screens these sit in a column on the right, under recently celebrated.

- Today and coming up always cover everyone you follow. The filter narrows only what is below it.
- Search looks through everyone, whatever the filter says and however far away the birthday is, and
  shows people as rows you can tap. It forgives case, accents and "aa" for "å". Results replace the
  list while there is text in the field.
- "Personer" lists everyone by name, by day of the year or by age. The chosen order says which way it
  runs ("Alder yngst først"), and pressing it again turns it around. Unknown dates come last.
- "Legg til" is always visible: in a bar along the bottom edge on phones, in the header on larger
  screens. The page reserves the height of the bar. "I dag" joins it once you have scrolled away.
- The add sheet asks what to add and goes straight to that form.
- The person form starts with what everyone knows: name, birthday and branch. The date of death is behind
  "Personen har gått bort", parents and partner are together under "Relasjoner", and the rest comes last.
- Coming back to a page left open on an earlier day moves "today" along.

## The first visit

Joining asks for a name and an email, and nothing else. Everyone starts with the whole family; choosing
branches is for the profile. Then comes the calendar itself, with a small card at the top: hello, everyone
can add and correct, and one button, for subscribing to the calendar. The card is in nobody's way and stays
until they close it. `welcomedAt` on the member remembers that across devices.

What can wait, waits. A passkey is offered once they have confirmed
their address and when they sign in again with a mailed link, or right away to those without an email, who need it to get back in. "Dette
er meg" is on every person, for those who want to see how they are related.

Everything else a newcomer may wonder about is in "Hjelp" (`/about`), which quotes buttons by the name
they have in the translations. It takes nothing from the calendar, so visitors can read it too.

## The profile

An overview first: who you are, then one row for each thing you can choose, saying how it is now ("Hele
familien", "Ikke i bruk ennå"). Each row opens a page of its own, so a choice is made without the others
around it, and other pages can link straight to it. "E-poster" is only there when some kind of mail is
launched for the member.

"Kalenderabonnement" leads with the button that works on the device in hand: Apple's on an iPhone,
instructions on Android, both on a computer. The raw address and replacing it are under "Flere valg".

## Voice

Plain, warm and short, the way you would explain it to a relative. "Du", one thought per sentence, and
what to do rather than how it works.

- One word for each thing: "gren" for a branch of the family, "Mine folk" for your own list,
  "kalenderabonnement" for the birthdays in another calendar app, "den som inviterte deg" for whom to ask.
- Never "gruppe", "feed", "sync", "token" or "økt".
- Security keeps to what people know from elsewhere: "passnøkkel" ("passkey" in English), as Apple and
  Google call it, with its usual symbol, and a line saying it means face, fingerprint or screen lock.
- No exclamation marks, no dashes for effect, and no selling.
- `translations/en.json` says the same in the same tone. `test/i18n_test.ts` looks for the words above.

## Content Rules

- Birthdays lead with the person, then the age they turn and when.
- Say when in words ("i morgen", "på lørdag", "om 3 uker"), next to the exact date.
- Milestone birthdays get the gold spark.
- Public holidays stay quieter than birthdays, with clear NO/DK country chips.
- Missing birthdays are an invitation ("Vet du når de har bursdag?"), never a to-do list or a count.
- No statistics on the front page.

## Architecture

- Runtime source of truth is Deno KV, accessed through Fresh routes/API.
- New KV stores are empty. `deno task seed` explicitly loads optional CSV files from `seed/`.
- Everyone signs in the same way and gets one session per device; admins use the
  same session for `/admin/*`. See "Members, sign-in and access" in
  `docs/architecture.md`.
- The people admin can export `people.csv` as a backup/seed artifact.
- Reusable `/invite/<token>` links expire at a configured time. Each signup creates
  a separate member with the person's name and selected groups.
- Each member's iCal feed is served from `/cal/<feed token>.ics` and holds the
  groups they have access to.
- Current person schema: `{ id, name, born, died, affiliation, notes, parents?, partners? }`, where `born` is `YYYY-MM-DD`, `MM-DD`, or `null`, and `died` is a full `YYYY-MM-DD` or `null`.
