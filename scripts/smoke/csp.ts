/** What a browser would refuse to load or run, going by the Content-Security-Policy. */

import { type Element, elements, parseHtml } from "./html.ts";

type Directive = "script-src" | "style-src" | "img-src" | "frame-src" | "form-action" | "base-uri";

export function blockedByPolicy(root: Element, policy: string, pageUrl: string): string[] {
  const directives = new Map(
    policy.split(";").map((part) => part.trim().split(/\s+/)).map((
      [name, ...from],
    ) => [name, from]),
  );
  const sources = (name: string) => directives.get(name) ?? directives.get("default-src");
  const inline = (name: Directive, nonce?: string) => {
    const allowed = sources(name);
    if (!allowed) return true;
    // A nonce in the policy turns 'unsafe-inline' off.
    return allowed.some((source) => source.startsWith("'nonce-"))
      ? nonce !== undefined && allowed.includes(`'nonce-${nonce}'`)
      : allowed.includes("'unsafe-inline'");
  };
  const from = (name: Directive, address: string) => {
    // Only fetching falls back to default-src.
    const allowed = /-src$/.test(name) ? sources(name) : directives.get(name);
    const url = new URL(address, pageUrl);
    if (!allowed) return true;
    return allowed.includes(url.protocol) || allowed.includes(url.origin) ||
      (allowed.includes("'self'") && url.origin === new URL(pageUrl).origin);
  };

  const blocked: string[] = [];
  const check = (allowed: boolean, what: string) => allowed || blocked.push(what.slice(0, 120));

  for (const { tag, attrs, children } of elements(root)) {
    const code = children.join("");
    for (const name of Object.keys(attrs)) {
      if (/^on[a-z]+$/.test(name)) check(inline("script-src"), `<${tag} ${name}>`);
    }
    if (attrs.style !== undefined) check(inline("style-src"), `<${tag} style="${attrs.style}">`);
    if (/^\s*javascript:/i.test(attrs.href ?? "")) check(inline("script-src"), attrs.href);

    if (tag === "script" && attrs.src) {
      const known = attrs.nonce !== undefined && inline("script-src", attrs.nonce);
      check(known || from("script-src", attrs.src), `<script src="${attrs.src}">`);
    } else if (tag === "script" && !/json/.test(attrs.type ?? "")) {
      check(inline("script-src", attrs.nonce), `<script>${code}`);
    }
    if (tag === "style") check(inline("style-src", attrs.nonce), `<style>${code}`);
    if (tag === "link") {
      const kind = attrs.rel === "stylesheet"
        ? "style-src"
        : attrs.rel === "modulepreload"
        ? "script-src"
        : /icon/.test(attrs.rel)
        ? "img-src"
        : null;
      if (kind) check(from(kind, attrs.href), `<link rel="${attrs.rel}" href="${attrs.href}">`);
    }
    if (tag === "img") check(from("img-src", attrs.src), `<img src="${attrs.src}">`);
    if (tag === "form") {
      check(from("form-action", attrs.action ?? pageUrl), `<form action="${attrs.action}">`);
    }
    if (tag === "base") check(from("base-uri", attrs.href), `<base href="${attrs.href}">`);
    if (tag === "object" || tag === "embed") check(false, `<${tag}>`);
    if (tag === "iframe" && attrs.src) {
      check(from("frame-src", attrs.src), `<iframe src="${attrs.src}">`);
    }
    // Such a frame has the policy of the page around it.
    if (tag === "iframe" && attrs.srcdoc) {
      blocked.push(...blockedByPolicy(parseHtml(attrs.srcdoc), policy, pageUrl));
    }
  }
  return blocked;
}
