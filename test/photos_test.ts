import { yearCalendar } from "../lib/calendar/year.ts";
import { closeStoreForTests, getStore } from "../lib/db.ts";
import { osloToday } from "../lib/dates.ts";
import { buildFeed, feedEtag, feedOptionsForViewer } from "../lib/feed.ts";
import type { GroupInfo, Person } from "../lib/model.ts";
import { loadFamily, readerDates, renderIssue } from "../lib/newsletter.ts";
import { addPerson, applyPeople, updatePerson } from "../lib/people.ts";
import { MAX_PHOTO_BYTES, photoUrl, readPhoto } from "../lib/photos.ts";
import { ValidationError } from "../lib/validation.ts";
import { calendarViewData } from "../lib/view_data.ts";
import { assert, assertEquals, assertRejects } from "./asserts.ts";
import { addMember, member, memoryStore } from "./fixtures.ts";

Deno.env.set("KV_PATH", ":memory:");

const photoRoute = await import("../routes/photos/[person]/[photo].ts");

const GROUPS: GroupInfo[] = [
  { key: "no", label: "Norsk gren", color: "blue" },
  { key: "dk", label: "Dansk gren", color: "rose" },
];
const KARI = member("kari", "Kari");
const ODD = member("odd", "Odd", { follow: ["dk"] });
const ASTRID: Person = {
  id: "astrid",
  name: "Astrid",
  born: "1941-03-02",
  died: null,
  affiliation: "no",
  notes: "",
};

function jpeg(size = 200, fill = 7): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  bytes.set([0xff, 0xd9], size - 2);
  return bytes;
}

function webp(size = 200): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode("RIFF"));
  new DataView(bytes.buffer).setUint32(4, size - 8, true);
  bytes.set(new TextEncoder().encode("WEBPVP8 "), 8);
  return bytes;
}

function dataUrl(bytes: Uint8Array, type = "image/jpeg"): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${type};base64,${btoa(binary)}`;
}

function refusal(photo: unknown): string | undefined {
  try {
    readPhoto(photo);
  } catch (error) {
    if (error instanceof ValidationError) return error.key;
    throw error;
  }
}

Deno.test("readPhoto: JPEG and WebP by their bytes, up to the limit", () => {
  assertEquals(readPhoto(dataUrl(jpeg())).type, "image/jpeg");
  assertEquals(readPhoto(dataUrl(webp(), "image/webp")).type, "image/webp");
  assertEquals(readPhoto(dataUrl(webp(), "image/jpeg")).type, "image/webp", "the bytes decide");
  assertEquals(readPhoto(dataUrl(jpeg(MAX_PHOTO_BYTES))).bytes.length, MAX_PHOTO_BYTES);

  assertEquals(refusal(dataUrl(jpeg(MAX_PHOTO_BYTES + 1))), "validation.photo.size");
  const text = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>");
  for (
    const wrong of [
      dataUrl(text),
      dataUrl(text, "image/svg+xml"),
      dataUrl(jpeg(), "image/png"),
      dataUrl(jpeg(), "text/html"),
      dataUrl(jpeg().subarray(0, 100)),
      dataUrl(new Uint8Array()),
      "data:image/jpeg;base64,%%%",
      "https://example.com/astrid.jpg",
      { photo: 1 },
    ]
  ) assertEquals(refusal(wrong), "validation.photo.type", String(wrong).slice(0, 60));
});

Deno.test("a photo is stored beside the person, and earlier ones stay until erased", async () => {
  const store = await memoryStore([ASTRID], GROUPS, [KARI]);
  const first = (await updatePerson(store, "astrid", { photo: dataUrl(jpeg()) }, KARI)).photo!;
  assertEquals((await store.getPhoto("astrid", first))?.bytes, jpeg());
  assert(JSON.stringify(await store.getPerson("astrid")).length < 300, "only the id");

  const largest = dataUrl(jpeg(MAX_PHOTO_BYTES));
  const second = (await updatePerson(store, "astrid", { photo: largest }, KARI)).photo!;
  assert(second !== first);
  assertEquals((await updatePerson(store, "astrid", { notes: "a" }, KARI)).photo, second);
  await applyPeople(store, [{ id: "astrid", name: "Astrid", affiliation: "no" }], KARI);
  assertEquals((await store.getPerson("astrid"))?.photo, second);

  assertEquals("photo" in await updatePerson(store, "astrid", { photo: null }, KARI), false);
  assert(await store.getPhoto("astrid", first), "an undo can still find it");
  await store.deletePhotosOf("astrid");
  assertEquals(await store.getPhoto("astrid", first), null);
  assertEquals(await store.getPhoto("astrid", second), null);

  const emil = await addPerson(store, {
    name: "Emil",
    affiliation: "no",
    photo: dataUrl(webp(), "image/webp"),
    parents: [{ name: "Halvor" }],
  }, KARI);
  assert(await store.getPhoto(emil.id, emil.photo!));
  // An id that exists is not a photo of your own.
  await assertRejects(() => updatePerson(store, "astrid", { photo: emil.photo }, KARI));
});

Deno.test("phone: checked and tidied when saved, kept when left out", async () => {
  const store = await memoryStore([ASTRID], GROUPS, [KARI]);
  assertEquals(
    (await updatePerson(store, "astrid", { phone: "912 34 567" }, KARI)).phone,
    "+4791234567",
  );
  assertEquals((await updatePerson(store, "astrid", { name: "Åse" }, KARI)).phone, "+4791234567");
  await assertRejects(() => updatePerson(store, "astrid", { phone: "123" }, KARI));
  assertEquals("phone" in await updatePerson(store, "astrid", { phone: "" }, KARI), false);
});

Deno.test("GET /photos: the person's current photo, for those with access", async () => {
  try {
    const store = await getStore();
    await store.setGroups(GROUPS);
    await store.upsertPerson(ASTRID);
    for (const viewer of [KARI, ODD]) await addMember(store, viewer);
    const old = (await updatePerson(store, "astrid", { photo: dataUrl(jpeg()) }, KARI)).photo!;
    const photo = (await updatePerson(store, "astrid", { photo: dataUrl(jpeg(300)) }, KARI)).photo!;

    const get = (viewer: string, person: string, id: string, headers = {}) => {
      const req = new Request(`http://localhost/photos/${person}/${id}`, {
        headers: { cookie: `family_viewer=${viewer}`, ...headers },
      });
      const params = { person, photo: id };
      return photoRoute.handler.GET(
        { req, url: new URL(req.url), params, state: { locale: "nb" } } as never,
      );
    };
    const shown = await get("kari", "astrid", photo);
    assertEquals(shown.status, 200);
    assertEquals(shown.headers.get("content-type"), "image/jpeg");
    assertEquals(shown.headers.get("x-content-type-options"), "nosniff");
    assertEquals(shown.headers.get("cache-control"), "private, no-cache");
    assertEquals(new Uint8Array(await shown.arrayBuffer()), jpeg(300));
    const etag = { "if-none-match": shown.headers.get("etag")! };
    assertEquals((await get("kari", "astrid", photo, etag)).status, 304);

    for (
      const refused of [
        await get("nobody", "astrid", photo),
        await get("odd", "astrid", photo),
        await get("odd", "astrid", photo, etag),
        await get("kari", "astrid", old),
        await get("kari", "nobody", photo),
      ]
    ) {
      assertEquals(refused.status, 404);
      assertEquals(await refused.text(), "");
    }
    assertEquals(photoUrl({ id: "astrid", photo }), `/photos/astrid/${photo}`);
  } finally {
    await closeStoreForTests();
  }
});

Deno.test("phone and photo stay on the pages: not in the feed, the printout or mail", async () => {
  const store = await memoryStore([ASTRID], GROUPS, [KARI, ODD]);
  const options = feedOptionsForViewer(KARI, GROUPS);
  const etag = await feedEtag(store, options);
  const { photo } = await updatePerson(
    store,
    "astrid",
    { phone: "91234567", photo: dataUrl(jpeg()) },
    KARI,
  );
  assertEquals(await feedEtag(store, options), etag, "calendar apps have nothing new to fetch");

  const seen = await calendarViewData(store, KARI);
  const month = { year: osloToday().year, month: 3 };
  const issue = { month: `${month.year}-03`, subject: "Mars", intro: "Hei" };
  const mail = renderIssue(
    issue,
    readerDates(KARI, await loadFamily(store), month),
    "Kari",
    "nb",
    { profile: "p", unsubscribe: "u" },
  );
  for (
    const text of [
      await buildFeed(store, options),
      JSON.stringify(yearCalendar(seen, month.year, true)),
      JSON.stringify(mail),
    ]
  ) {
    assert(text.includes("Astrid"));
    assert(!text.includes("91234567") && !text.includes("912 34 567") && !text.includes(photo!));
  }
  // And nothing at all for someone without access to her.
  assertEquals((await calendarViewData(store, ODD)).people, []);
});
