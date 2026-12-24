import { BackButton, type BrowserHistory } from "../lib/calendar/back_button.ts";
import { assertEquals } from "./asserts.ts";

/** A browser on the calendar, with the page before it at the bottom. */
function browser(asks: () => boolean = () => false) {
  let entries: unknown[] = ["the page before", null];
  let at = 1;
  let sheet = false;
  const history: BrowserHistory = {
    get state() {
      return entries[at];
    },
    pushState(state: unknown) {
      entries = [...entries.slice(0, at + 1), state];
      at++;
    },
    back: () => void waiting.push(-1),
    scrollRestoration: "auto",
  };
  const waiting: number[] = [];
  const button = new BackButton(history, () => {
    if (asks()) return false;
    sheet = false;
    button.closed();
    return true;
  });
  /** What the browser does a moment after it was asked to. */
  const settle = () => {
    for (let step = waiting.shift(); step; step = waiting.shift()) {
      at += step;
      if (at > 0) button.moved(entries[at]);
    }
  };
  const press = (step: number) => {
    waiting.push(step);
    settle();
  };
  return {
    history,
    button,
    settle,
    open() {
      sheet = true;
      button.opened();
    },
    close() {
      sheet = false;
      button.closed();
    },
    back: () => press(-1),
    forward: () => press(1),
    now: () => at === 0 ? "left" : sheet ? "sheet" : `calendar, ${history.scrollRestoration}`,
  };
}

Deno.test("Back closes the sheet, and the next one leaves the calendar", () => {
  const { open, back, now } = browser();
  for (let round = 0; round < 3; round++) {
    open();
    assertEquals(now(), "sheet");
    back();
    assertEquals(now(), "calendar, auto");
  }
  back();
  assertEquals(now(), "left");
});

Deno.test("a sheet closed in another way leaves no extra press of Back", () => {
  const { open, close, settle, back, now } = browser();
  open();
  close();
  settle();
  // Opened again before the browser is done with the first.
  open();
  close();
  open();
  settle();
  assertEquals(now(), "sheet");
  back();
  assertEquals(now(), "calendar, auto");
  open();
  close();
  open();
  close();
  settle();
  back();
  assertEquals(now(), "left");
});

Deno.test("Back asks about what is typed, as often as it is pressed", () => {
  let typed = true;
  const { open, back, now } = browser(() => typed);
  open();
  back();
  back();
  assertEquals(now(), "sheet");
  typed = false;
  back();
  assertEquals(now(), "calendar, auto");
  back();
  assertEquals(now(), "left");
});

Deno.test("Forward to a closed sheet, or loading the page there, goes back to the calendar", () => {
  const { open, back, forward, settle, history, button, now } = browser();
  open();
  back();
  forward();
  assertEquals(now(), "calendar, auto");

  history.pushState({ sheet: true }, "");
  button.start();
  settle();
  back();
  assertEquals(now(), "left");
});
