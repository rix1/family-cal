import { featureEnabled, FLAGS, flagStage, setFlagStage, type Stage } from "../lib/flags.ts";
import { assertEquals } from "./asserts.ts";
import { memoryStore } from "./fixtures.ts";

const ADMIN = { isAdmin: true };
const MEMBER = { isAdmin: false };

Deno.test("every feature starts with admins only", async () => {
  const store = await memoryStore();
  for (const flag of FLAGS) {
    assertEquals(await flagStage(store, flag), "admins");
    assertEquals(await featureEnabled(store, flag, ADMIN), true);
    assertEquals(await featureEnabled(store, flag, MEMBER), false);
  }
});

Deno.test("a stage decides who has a feature, and flags do not affect each other", async () => {
  const store = await memoryStore();
  const expected: [Stage, boolean, boolean, boolean][] = [
    // stage, admin, member, signed out
    ["off", false, false, false],
    ["admins", true, false, false],
    ["everyone", true, true, true],
  ];
  for (const [stage, admin, member, visitor] of expected) {
    await setFlagStage(store, "newsletter", stage, "Kari");
    assertEquals(
      [
        await featureEnabled(store, "newsletter", ADMIN),
        await featureEnabled(store, "newsletter", MEMBER),
        await featureEnabled(store, "newsletter", null),
      ],
      [admin, member, visitor],
    );
    assertEquals(await flagStage(store, "reminders"), "admins");
  }
});

Deno.test("a stage this version does not know shows the feature to nobody", async () => {
  const store = await memoryStore();
  await store.updateStages(() => ({ newsletter: "pilot" as Stage }));
  assertEquals(await featureEnabled(store, "newsletter", ADMIN), false);
});

Deno.test("switching is audited, and only when something changed", async () => {
  const store = await memoryStore();
  await setFlagStage(store, "newsletter", "admins", "Kari"); // already there
  await setFlagStage(store, "newsletter", "everyone", "Kari");
  await setFlagStage(store, "newsletter", "off", "Odd");
  assertEquals(
    (await store.listAudit()).map(({ actor, action, detail }) => [actor, action, detail]),
    [
      ["Odd", "feature_stage", "Switched newsletter from everyone to off"],
      ["Kari", "feature_stage", "Switched newsletter from admins to everyone"],
    ],
  );
});
