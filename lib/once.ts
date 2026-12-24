/**
 * Runs what a form asks for once, however many times it is sent. On a slow
 * connection people press again, and the browser drops the first answer; the
 * second one then gets the same result. In memory, like `RateLimiter`.
 */
export class Once<T> {
  readonly #keepMs: number;
  readonly #results = new Map<string, { result: Promise<T | null>; until: number }>();

  constructor({ keepMs }: { keepMs: number }) {
    this.#keepMs = keepMs;
  }

  /** What an earlier `run` with this key gives, if it is recent and didn't fail. */
  earlier(key: string, now = Date.now()): Promise<T | null> | undefined {
    for (const [other, { until }] of this.#results) {
      if (until <= now) this.#results.delete(other);
    }
    return this.#results.get(key)?.result;
  }

  /** A null result or an error is forgotten, so it can be tried again. */
  run(key: string, action: () => Promise<T | null>, now = Date.now()): Promise<T | null> {
    const earlier = this.earlier(key, now);
    if (earlier) return earlier;
    const result = action();
    this.#results.set(key, { result, until: now + this.#keepMs });
    const forget = () => this.#results.delete(key);
    result.then((value) => value === null && forget(), forget);
    return result;
  }
}
