import { assertEquals } from "./asserts.ts";

const css = await Deno.readTextFile(new URL("../styles.css", import.meta.url));

/** The hex tokens declared in one top-level block of styles.css. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const block = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
  );
}

/** WCAG 2 relative luminance and contrast ratio. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const BASE = ["page", "surface", "inset", "accent-soft"];
const GROUPS = ["slate", "teal", "green", "blue", "indigo", "pink", "rose", "amber"];

/** Every text color with the backgrounds it is set on. */
const TEXT_PAIRS: [string, string[]][] = [
  ["ink", BASE],
  ["ink-2", BASE],
  ["ink-3", [...BASE, "danger-soft"]],
  ["accent-2", BASE],
  ["gold", [...BASE, "gold-soft"]],
  ["danger", [...BASE, "danger-soft"]],
  ["norway", ["norway-soft"]],
  ["denmark", ["denmark-soft"]],
  ["on-accent", ["accent", "accent-2"]],
  ["page", ["ink"]],
  ...GROUPS.map((g): [string, string[]] => [`gc-${g}`, [`gc-${g}-soft`]]),
];

/** Outlines, fills and focus rings that carry meaning need 3:1 (WCAG 1.4.11). */
const SHAPE_PAIRS: [string, string[]][] = [
  ["field", ["page", "surface", "inset"]],
  ["accent", BASE],
];

for (const [theme, selector] of [["light", ":root"], ["dark", 'html[data-theme="dark"]']]) {
  Deno.test(`contrast: ${theme} theme tokens are readable`, () => {
    const token = tokens(selector);
    const failures: string[] = [];
    const check = (pairs: [string, string[]][], minimum: number) => {
      for (const [fg, backgrounds] of pairs) {
        for (const bg of backgrounds) {
          if (!token[fg] || !token[bg]) throw new Error(`Missing token: ${fg} or ${bg}`);
          const ratio = contrast(token[fg], token[bg]);
          if (ratio < minimum) failures.push(`${fg} on ${bg}: ${ratio.toFixed(2)} < ${minimum}`);
        }
      }
    };
    check(TEXT_PAIRS, 4.5);
    check(SHAPE_PAIRS, 3);
    assertEquals(failures, []);
  });
}

async function* sources(dir: URL): AsyncGenerator<[string, string]> {
  for await (const entry of Deno.readDir(dir)) {
    const url = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) yield* sources(url);
    else if (entry.name.endsWith(".tsx")) yield [url.pathname, await Deno.readTextFile(url)];
  }
}

Deno.test("type: nothing in the UI is smaller than 14px or fades its text color", async () => {
  // `text-xs` no longer exists in the theme, sizes in brackets dodge the scale,
  // and an alpha on a text color dodges the contrast test above.
  const banned = /\btext-xs\b|\btext-\[[\d.]+(?:px|rem|em)\]|\btext-(?!\[)[a-z0-9-]+\/\d+/g;
  const found: string[] = [];
  for (const dir of ["components/", "islands/", "routes/"]) {
    for await (const [path, source] of sources(new URL(`../${dir}`, import.meta.url))) {
      for (const match of source.matchAll(banned)) {
        found.push(`${path.split(`/${dir}`).at(-1)}: ${match[0]}`);
      }
    }
  }
  const sizes = [...css.matchAll(/font-size:\s*([\d.]+)rem/g)].map((m) => Number(m[1]));
  assertEquals(found, []);
  assertEquals(sizes.filter((size) => size < 0.875), []);
});
