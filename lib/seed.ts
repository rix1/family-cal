import { DEFAULT_GROUP_COLOR } from "./group_colors.ts";
import type { GroupInfo, Person, SignInLink, Viewer } from "./model.ts";
import { hashToken, randomToken } from "./tokens.ts";

/** CSV seed-file parser used only by the explicit seed command and tests. */

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }

  const [header, ...body] = rows.filter((r) => r.some((v) => v !== ""));
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

function readSeedCsv(root: string, name: string): Record<string, string>[] {
  return parseCsv(Deno.readTextFileSync(`${root}${name}`));
}

/**
 * Read the seed files in `root`. The `token` column of viewers.csv becomes that
 * member's personal link, `/view/<token>`; an empty `groups` follows everyone.
 */
export async function loadSeedData(root: string): Promise<{
  groups: GroupInfo[];
  people: Person[];
  viewers: Viewer[];
  links: SignInLink[];
}> {
  const normalizedRoot = root.endsWith("/") ? root : `${root}/`;
  const groups: GroupInfo[] = readSeedCsv(normalizedRoot, "groups.csv").map((row) => ({
    key: row.key,
    label: row.label,
    color: row.color || DEFAULT_GROUP_COLOR,
  }));
  const people: Person[] = readSeedCsv(normalizedRoot, "people.csv").map((row) => ({
    id: row.id,
    name: row.name,
    born: row.born || null,
    died: row.died || null,
    affiliation: row.affiliation || row.groups || "",
    notes: row.notes || "",
  }));
  const viewers: Viewer[] = [];
  const links: SignInLink[] = [];
  for (const row of readSeedCsv(normalizedRoot, "viewers.csv")) {
    const id = randomToken().slice(0, 24);
    viewers.push({
      id,
      name: row.name,
      email: row.email?.trim().toLowerCase() || undefined,
      follow: row.groups ? row.groups.split("|").filter(Boolean) : "all",
      isAdmin: row.isAdmin === "true",
      feedToken: randomToken(),
    });
    links.push({
      id: await hashToken(row.token),
      viewerId: id,
      kind: "personal",
      epoch: 0,
      createdAt: new Date().toISOString(),
    });
  }
  return { groups, people, viewers, links };
}
