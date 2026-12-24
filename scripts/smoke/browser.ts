/**
 * A browser without a screen: it keeps cookies, follows redirects, and fills in
 * the forms it finds on a page. Every page it opens is loaded in both languages
 * and checked, and everything the page needs is fetched.
 */

import { LANG_COOKIE, type Locale } from "@/lib/i18n.ts";
import nb from "@/translations/nb.json" with { type: "json" };
import { blockedByPolicy } from "./csp.ts";
import { type Element, elements, parseHtml, spokenTexts, textOf } from "./html.ts";
import { type Server, SITE } from "./server.ts";

const REQUEST_MS = 15_000;
/** Pages like the year calendar link to the next one, and so on without end. */
const MAX_QUERIES = 6;

const SECTIONS = [...new Set(Object.keys(nb).map((key) => key.split(".")[0]))].join("|");
/** A text that wasn't found is shown as its key, and a value left out as its name. */
const MISSING_TEXT = new RegExp(`(?<![\\w./@-])(?:${SECTIONS})\\.[A-Za-z][\\w.]*|\\{\\w+\\}`, "g");

/** What all the browsers of one run have found, together. */
export class Findings {
  readonly faults = new Set<string>();
  /** Paths of the pages that were opened. */
  readonly opened = new Set<string>();
  /** Files that are the same for everyone, so once is enough. */
  readonly files = new Set<string>();
}

type Fields = Record<string, string | string[]>;

export class Browser {
  /** Texts this person has no access to, and the pages that may show them all the same. */
  readonly hidden = new Map<string, string[]>();
  #cookies = new Map<string, string>();
  #links = new Set<string>();

  constructor(
    readonly name: string,
    readonly server: Server,
    readonly findings: Findings,
  ) {}

  /** Open a page in both languages. The Norwegian one is the one to go on from. */
  async open(address: string, status = 200): Promise<Page> {
    await this.load(address, "en", status);
    return await this.load(address, "nb", status);
  }

  async load(address: string, locale: Locale, status = 200): Promise<Page> {
    this.#cookies.set(LANG_COOKIE, locale);
    return await this.#read(await this.#follow(address), locale, status);
  }

  /** Press the button of a form, with the fields as the page filled them in, apart from `typed`. */
  async submit(form: Form, typed: Fields = {}): Promise<Page> {
    const body = new URLSearchParams(form.fields(typed));
    const response = await this.#follow(form.address, { method: "POST", body });
    return await this.#read(response, "nb", 200);
  }

  /** What the page's own script does to save something. */
  // deno-lint-ignore no-explicit-any
  async send(method: string, address: string, body: unknown): Promise<any> {
    const response = await this.request(address, { method, body: JSON.stringify(body) });
    const answer = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${address} answered ${response.status}: ${answer}`);
    }
    this.#checkHidden(`${method} ${address}`, answer);
    return JSON.parse(answer);
  }

  /** Go through every page that can be reached by links from this one. */
  async explore(start: string): Promise<void> {
    this.#links.clear();
    await this.open(start);
    const seen = new Set<string>();
    const queries = new Map<string, number>();
    for (const link of this.#links) { // grows while it runs
      const { pathname, search, hash } = new URL(link);
      const page = pathname + search;
      if (seen.has(page + hash)) continue;
      seen.add(page + hash);
      const count = queries.get(pathname) ?? 0;
      if (count >= MAX_QUERIES) continue;
      queries.set(pathname, count + 1);
      try {
        const { root, url } = await this.open(page);
        const target = decodeURIComponent(hash.slice(1));
        const led = url.pathname === pathname; // and not to the sign-in page
        if (target && led && !elements(root).some(({ attrs }) => attrs.id === target)) {
          this.#fault(page, `has nothing called #${target}, which a link leads to`);
        }
      } catch (error) {
        this.#fault(
          page,
          `a link leads here, but: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  /** One request, no redirects followed. Only ever to the server under test. */
  async request(address: string, init: RequestInit = {}): Promise<Response> {
    const url = new URL(address, SITE);
    if (url.origin !== SITE) throw new Error(`${address} is outside the calendar`);
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; "));
    headers.set("user-agent", "Mozilla/5.0 (iPhone)");
    if (init.method && init.method !== "GET") {
      headers.set("origin", SITE);
      headers.set("sec-fetch-site", "same-origin");
    }
    const response = await fetch(this.server.address + url.pathname + url.search, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    for (const cookie of response.headers.getSetCookie()) this.#keepCookie(cookie);
    return response;
  }

  #fault(where: string, what: string): void {
    this.findings.faults.add(`${this.name}, ${where}: ${what}`);
  }

  #keepCookie(cookie: string): void {
    const [pair, ...rules] = cookie.split(";").map((part) => part.trim());
    const [name, value] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    for (const rule of ["HttpOnly", "Secure", "SameSite=Lax"]) {
      if (!rules.includes(rule)) this.#fault("cookies", `${name} is not ${rule}`);
    }
    if (rules.includes("Max-Age=0")) this.#cookies.delete(name);
    else this.#cookies.set(name, value);
  }

  async #follow(address: string, init?: RequestInit): Promise<{ url: URL; response: Response }> {
    let url = new URL(address, SITE);
    let response = await this.request(url.href, init);
    for (let steps = 0; response.status >= 300 && response.status < 400; steps++) {
      if (steps === 5) throw new Error(`${address} only leads on to other pages`);
      await response.body?.cancel();
      this.findings.opened.add(url.pathname);
      url = new URL(response.headers.get("location") ?? "", url);
      response = await this.request(url.href);
    }
    return { url, response };
  }

  async #read(
    { url, response }: { url: URL; response: Response },
    locale: Locale,
    status: number,
  ): Promise<Page> {
    const html = await response.text();
    const where = `${url.pathname}${url.search} (${locale})`;
    if (response.status !== status) {
      throw new Error(
        `${this.name}, ${where}: answered ${response.status} instead of ${status}: ` +
          textOf(parseHtml(html)).slice(0, 300),
      );
    }
    const page = new Page(url, html);
    this.findings.opened.add(url.pathname);
    this.#checkHidden(where, html);

    const language = elements(page.root, "html")[0]?.attrs.lang;
    if (language !== locale) this.#fault(where, `says it is in "${language}"`);
    for (const text of [page.text, ...spokenTexts(page.root)]) {
      for (const [missing] of text.matchAll(MISSING_TEXT)) {
        this.#fault(where, `shows "${missing}" instead of a text`);
      }
    }
    const policy = response.headers.get("content-security-policy");
    if (!policy) this.#fault(where, "has no Content-Security-Policy");
    for (const blocked of blockedByPolicy(page.root, policy ?? "", url.href)) {
      this.#fault(where, `the Content-Security-Policy blocks ${blocked}`);
    }

    for (const { attrs } of elements(page.root, "a")) this.#noteLink(attrs.href, url);
    for (const file of filesOf(page.root)) await this.#checkFile(file, url, where);
    return page;
  }

  #checkHidden(where: string, content: string): void {
    for (const [text, exceptions] of this.hidden) {
      if (content.includes(text) && !exceptions.some((path) => where.startsWith(path))) {
        this.#fault(where, `shows "${text}", which is not theirs to see`);
      }
    }
  }

  #noteLink(href: string | undefined, page: URL): void {
    if (!href) return this.#fault(page.pathname, "has a link to nowhere");
    const url = new URL(href, page);
    if (url.origin === SITE && !url.pathname.endsWith(".ics")) this.#links.add(url.href);
  }

  /** Fetch a script, style or picture, and what those load in turn. */
  async #checkFile(address: string, base: URL, where: string): Promise<void> {
    const url = new URL(address, base);
    if (url.protocol === "data:") return;
    if (url.origin !== SITE) return this.#fault(where, `loads ${url.href} from another site`);
    // A photo may be for some only, so each has to try.
    const key = url.pathname.startsWith("/photos/") ? this.name + url.href : url.href;
    if (this.findings.files.has(key)) return;
    this.findings.files.add(key);

    const response = await this.request(url.href);
    const type = response.headers.get("content-type") ?? "";
    const content = await response.text();
    if (response.status !== 200) {
      return this.#fault(where, `needs ${url.pathname}, which answers ${response.status}`);
    }
    const expected = /\.js$/.test(url.pathname)
      ? "javascript"
      : /\.css$/.test(url.pathname)
      ? "text/css"
      : "image/";
    if (!type.includes(expected)) this.#fault(where, `${url.pathname} is sent as "${type}"`);
    const more = expected === "javascript"
      ? importsOf(content)
      : expected === "text/css"
      ? [...content.matchAll(/url\(["']?([^"')]+)/g)].map(([, found]) => found)
      : [];
    for (const file of more) await this.#checkFile(file, url, url.pathname);
  }
}

/** Addresses of the scripts a script loads, now or later. */
function importsOf(script: string): string[] {
  return [...script.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([./][^"']*\.js)["']/g)]
    .map(([, address]) => address);
}

function filesOf(root: Element): string[] {
  return elements(root, "link", "script", "img", "meta").flatMap((element) => {
    const { tag, attrs } = element;
    if (tag === "link") return [attrs.href];
    if (tag === "script") return attrs.src ? [attrs.src] : importsOf(element.children.join(""));
    if (tag === "img") return [attrs.src];
    return attrs.property === "og:image" ? [attrs.content] : [];
  });
}

export class Page {
  readonly root: Element;
  readonly text: string;

  constructor(readonly url: URL, readonly html: string) {
    this.root = parseHtml(html);
    this.text = textOf(this.root);
  }

  /** The form with a button that says `button`, and these hidden fields if given. */
  form(button: string, holding: Record<string, string> = {}): Form {
    for (const element of elements(this.root, "form")) {
      const form = new Form(element, this);
      if (form.press(button) && form.holds(holding)) return form;
    }
    throw new Error(`${this.url.pathname} has no form with the button "${button}"`);
  }

  /** Where the link that says `text` leads. */
  link(text: string): string {
    const link = elements(this.root, "a").find((element) => textOf(element).includes(text));
    if (!link) throw new Error(`${this.url.pathname} has no link that says "${text}"`);
    return new URL(link.attrs.href, this.url).href;
  }

  /** What the server handed the interactive part of the page called `name`. */
  // deno-lint-ignore no-explicit-any
  island(name: string): any {
    const place = this.html.match(new RegExp(`<!--frsh:island:${name}:(\\d+):`))?.[1];
    const written = this.html.match(/\bboot\(\{[^}]*\},("(?:[^"\\]|\\.)*")\)/)?.[1];
    if (!place || !written) throw new Error(`${this.url.pathname} has no interactive ${name}`);
    return readIslands(JSON.parse(JSON.parse(written)))[Number(place)].props;
  }
}

/**
 * Fresh writes what the islands are given as one flat list, where values refer
 * to each other by position, and -1 and -2 are undefined and null. It starts
 * with the list of islands, in the order of the numbers in the page.
 */
function readIslands(list: unknown[]): { props: unknown }[] {
  const read = (at: number): unknown => {
    if (at < 0) return at === -2 ? null : undefined;
    const value = list[at];
    if (value === null || typeof value !== "object") return value;
    if (!Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, to]) => [key, read(to)]));
    }
    return typeof value[0] === "string" ? undefined : value.map(read);
  };
  return read(0) as { props: unknown }[];
}

export class Form {
  readonly address: string;
  #pressed: Element | undefined;

  constructor(readonly element: Element, readonly page: Page) {
    this.address = new URL(element.attrs.action ?? "", page.url).href;
  }

  /** Choose which button to press; false when there is no such button. */
  press(label: string): boolean {
    const all = elements(this.page.root);
    const says = (button: Element) => [
      textOf(button),
      button.attrs["aria-label"],
      textOf(
        all.find(({ attrs }) => attrs.id && attrs.id === button.attrs["aria-labelledby"]) ?? "",
      ),
    ];
    this.#pressed = elements(this.element, "button")
      .find((button) => button.attrs.type !== "button" && says(button).includes(label));
    return this.#pressed !== undefined;
  }

  holds(wanted: Record<string, string>): boolean {
    const inputs = elements(this.element, "input");
    return Object.entries(wanted).every(([name, value]) =>
      inputs.some(({ attrs }) => attrs.name === name && attrs.value === value)
    );
  }

  /** What is sent. `typed` can only fill in what the form asks for. */
  fields(typed: Fields): [string, string][] {
    const sent: [string, string][] = [];
    const asked = new Map<string, string[] | null>();
    const ask = (name: string, choice: string | null) =>
      asked.set(name, choice === null ? null : [...asked.get(name) ?? [], choice]);

    for (const field of elements(this.element, "input", "select", "textarea")) {
      const { name, type = "text", value } = field.attrs;
      if (!name) continue;
      if (type === "checkbox" || type === "radio") {
        ask(name, value ?? "on");
        if ("checked" in field.attrs && !(name in typed)) sent.push([name, value ?? "on"]);
      } else if (field.tag === "select") {
        const options = elements(field, "option").map((option) => ({
          value: option.attrs.value ?? textOf(option),
          selected: "selected" in option.attrs,
        }));
        for (const option of options) ask(name, option.value);
        const chosen = options.find((option) => option.selected) ?? options[0];
        if (chosen && !(name in typed)) sent.push([name, chosen.value]);
      } else {
        if (type !== "hidden") ask(name, null);
        if (!(name in typed)) sent.push([name, value ?? textOf(field)]);
      }
    }
    for (const [name, values] of Object.entries(typed)) {
      const choices = asked.get(name);
      for (const value of [values].flat()) {
        if (choices === undefined || (choices && !choices.includes(value))) {
          throw new Error(`The form doesn't let anyone answer ${name}: ${value}`);
        }
        sent.push([name, value]);
      }
    }
    const { name, value } = this.#pressed?.attrs ?? {};
    if (name) sent.push([name, value ?? ""]);
    return sent;
  }
}
