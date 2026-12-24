/** The part of the browser's `history` used here. */
export type BrowserHistory = Pick<History, "state" | "pushState" | "back" | "scrollRestoration">;

const OPEN = { sheet: true };
const isOpen = (state: unknown) => (state as typeof OPEN | null)?.sheet === true;

/**
 * Lets the phone's back button close the open sheet instead of leaving the
 * calendar. While a sheet is open there is one entry more in the browser's
 * history, and it goes away again however the sheet is closed, so that Back
 * never takes an extra press afterwards.
 */
export class BackButton {
  readonly #history: BrowserHistory;
  /** Closes the sheet; false when it stays open, to ask about what is typed. */
  readonly #leave: () => boolean;
  /** The entry for the open sheet is there. */
  #added = false;
  /** On the way back from the entry; the browser takes a moment. */
  #removing = false;
  /** A sheet was opened in that moment. */
  #addNext = false;

  constructor(history: BrowserHistory, leave: () => boolean) {
    this.#history = history;
    this.#leave = leave;
  }

  /** The page was loaded. It may be on the entry of a sheet that was open before. */
  start(): void {
    if (isOpen(this.#history.state)) this.#remove();
  }

  opened(): void {
    if (this.#added) return;
    if (this.#removing) {
      this.#addNext = true;
      return;
    }
    // Going back would otherwise scroll to where the page was, also when
    // closing the sheet is meant to show another place.
    this.#history.scrollRestoration = "manual";
    this.#history.pushState(OPEN, "");
    this.#added = true;
  }

  closed(): void {
    this.#addNext = false;
    if (this.#added) this.#remove();
  }

  /** The browser went to another entry of this page, which has `state`. */
  moved(state: unknown): void {
    if (this.#removing) {
      this.#removing = false;
      this.#history.scrollRestoration = "auto";
      if (this.#addNext) {
        this.#addNext = false;
        this.opened();
      }
    } else if (isOpen(state)) {
      // Forward, to a sheet that is closed.
      if (!this.#added) this.#remove();
    } else if (this.#added) {
      this.#added = false;
      this.#history.scrollRestoration = "auto";
      if (!this.#leave()) this.opened();
    }
  }

  #remove(): void {
    this.#added = false;
    this.#removing = true;
    this.#history.back();
  }
}
