/**
 * Tiny in-memory fixed-window rate limiter. Pragmatic for a single-family,
 * single-instance deployment: it bounds abuse of unauthenticated endpoints
 * (e.g. invite redemption) without a datastore. Counters reset on restart and
 * are per-instance, which is fine at this scale.
 */

export interface RateLimitRule {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Max allowed hits per key within a window. */
  max: number;
}

interface Window {
  count: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Milliseconds until the window resets (0 when allowed with room to spare). */
  retryAfterMs: number;
}

export class RateLimiter {
  #rule: RateLimitRule;
  #windows = new Map<string, Window>();

  constructor(rule: RateLimitRule) {
    this.#rule = rule;
  }

  /** Record a hit for `key` and report whether it is within the limit. */
  check(key: string, now: number = Date.now()): RateLimitResult {
    this.#prune(now);
    const win = this.#windows.get(key);
    if (!win || now >= win.resetAt) {
      this.#windows.set(key, { count: 1, resetAt: now + this.#rule.windowMs });
      return { allowed: true, retryAfterMs: 0 };
    }
    if (win.count >= this.#rule.max) {
      return { allowed: false, retryAfterMs: win.resetAt - now };
    }
    win.count += 1;
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Drop expired windows so the map can't grow without bound. */
  #prune(now: number): void {
    if (this.#windows.size < 1024) return;
    for (const [key, win] of this.#windows) {
      if (now >= win.resetAt) this.#windows.delete(key);
    }
  }
}

/**
 * The client's address, for limiting by. Behind a proxy every connection comes
 * from the proxy, so TRUSTED_IP_HEADER names the header in which it reports the
 * real address (`cf-connecting-ip` behind Cloudflare). Name only a header the
 * proxy always sets itself: clients can send any other header with any content.
 * Unset, or missing from a request, the connection's own address counts, which
 * at worst makes everyone behind the proxy share one limit.
 */
export function clientKey(req: Request, info?: { remoteAddr?: Deno.Addr }): string {
  const header = Deno.env.get("TRUSTED_IP_HEADER");
  const reported = header && req.headers.get(header)?.trim();
  if (reported) return reported;
  const addr = info?.remoteAddr;
  if (addr && (addr.transport === "tcp" || addr.transport === "udp")) {
    return addr.hostname;
  }
  return "unknown";
}
