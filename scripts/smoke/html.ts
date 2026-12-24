/** Reading the app's pages. Only as much HTML as the app itself writes. */

export interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: (Element | string)[];
}

const VOID = new Set(["br", "col", "hr", "img", "input", "link", "meta", "source", "wbr"]);
/** What is inside these is text, whatever it looks like. */
const RAW = new Set(["script", "style", "textarea", "title"]);
const NOT_READ = new Set(["script", "style", "template"]);

const TAG = /<!--[\s\S]*?-->|<![^>]*>|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
const ATTRIBUTE = /([^\s=/]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescape(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
    if (decimal || hex) return String.fromCodePoint(parseInt(decimal ?? hex, decimal ? 10 : 16));
    return ENTITIES[name] ?? whole;
  });
}

export function parseHtml(html: string): Element {
  const root: Element = { tag: "", attrs: {}, children: [] };
  const open = [root];
  let at = 0;
  TAG.lastIndex = 0;
  for (let match = TAG.exec(html); match; match = TAG.exec(html)) {
    const [whole, closing, name, attributes] = match;
    const parent = open.at(-1)!;
    if (match.index > at) parent.children.push(unescape(html.slice(at, match.index)));
    at = TAG.lastIndex;
    if (!name) continue;
    const tag = name.toLowerCase();
    if (closing) {
      if (parent.tag !== tag) throw new Error(`</${tag}> closes <${parent.tag}>`);
      open.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, key, double, single, bare] of attributes.matchAll(ATTRIBUTE)) {
      attrs[key.toLowerCase()] = unescape(double ?? single ?? bare ?? "");
    }
    const element: Element = { tag, attrs, children: [] };
    parent.children.push(element);
    if (VOID.has(tag) || whole.endsWith("/>")) continue;
    if (RAW.has(tag)) {
      const end = html.indexOf(`</${tag}>`, at);
      if (end < 0) throw new Error(`<${tag}> is never closed`);
      const inside = html.slice(at, end);
      const code = tag === "script" || tag === "style";
      if (inside) element.children.push(code ? inside : unescape(inside));
      at = TAG.lastIndex = end + tag.length + 3;
      continue;
    }
    open.push(element);
  }
  if (open.length > 1) throw new Error(`<${open.at(-1)!.tag}> is never closed`);
  if (at < html.length) root.children.push(unescape(html.slice(at)));
  return root;
}

/** Every element inside `root`, in the order they are written, with some of these tags if given. */
export function elements(root: Element, ...tags: string[]): Element[] {
  return root.children.flatMap((child) =>
    typeof child === "string" ? [] : [
      ...(!tags.length || tags.includes(child.tag) ? [child] : []),
      ...elements(child, ...tags),
    ]
  );
}

/** The text someone reads, with a space between elements. */
export function textOf(node: Element | string): string {
  if (typeof node === "string") return node;
  if (NOT_READ.has(node.tag)) return "";
  return node.children.map(textOf).join(" ").replace(/\s+/g, " ").trim();
}

/** What is said to someone who doesn't see the page, or shown before they type. */
export function spokenTexts(root: Element): string[] {
  return elements(root).flatMap(({ tag, attrs }) => [
    ...["alt", "aria-label", "placeholder", "title"].map((name) => attrs[name]),
    ...(tag === "meta" ? [attrs.content] : []),
  ]).filter(Boolean);
}
