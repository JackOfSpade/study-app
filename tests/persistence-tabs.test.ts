import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import type { Roadmap, StudyRecord } from "../src/model";
import * as tabA from "../src/persistence";
import { fakeIndexedDB, fakeLocalStorage } from "./helpers/fake-indexeddb";
import { createRecord } from "./helpers/record";

// A second copy of the module is a second tab: its own serial and baseline
// over the same stored copies.
const tabB: typeof tabA = await import("../src/persistence?tab=b" as string);
assert.notEqual(tabA.save, tabB.save);

const KEY = "study-save-v1",
  DB = "study-durable-state",
  MARKER = tabA.SAVE_SERIAL_KEY;
const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
const idb = fakeIndexedDB(),
  local = fakeLocalStorage();
idb.install();
local.install();
beforeEach(() => {
  idb.reset();
  idb.install();
  local.reset();
});

const question = (g: StudyRecord) => Object.values(g.encounters)[0];
const storedWork = (raw: unknown) => {
  const g = tabA.decode(JSON.parse(String(raw)).data);
  return question(g).workspace;
};
async function saved(
  tab: typeof tabA,
  g: StudyRecord,
  options?: { background?: boolean; replace?: boolean },
) {
  await tab.save(g, options);
  await tab.flushSaves();
  await tab.legacyCleanupSettled();
}
/** Both tabs open the same saved record; returns each tab's own copy. */
async function twoTabs() {
  const first = createRecord(roadmap);
  question(first).workspace = "09:00 draft";
  await saved(tabA, first);
  const a = (await tabA.load())!,
    b = (await tabB.load())!;
  return { a, b };
}

test("a tab left open cannot replace what another tab saved since; reloading it continues from the newer record", async () => {
  const { a, b } = await twoTabs();
  question(b).workspace = "11:00 answer";
  await saved(tabB, b);
  assert.equal(tabA.savedElsewhere(), true);
  assert.equal(tabB.savedElsewhere(), false);
  // Blur, hide and close in the old tab all save; each is refused.
  for (const options of [undefined, { background: true }])
    await assert.rejects(tabA.save(a, options), /saved more recently/);
  await tabA.flushSaves();
  assert.equal(storedWork(local.items.get(KEY)), "11:00 answer");
  assert.equal(storedWork(idb.get(DB, KEY)), "11:00 answer");
  // The reload reads the newer record, and that tab saves again.
  const reloaded = (await tabA.load())!;
  assert.equal(question(reloaded).workspace, "11:00 answer");
  question(reloaded).workspace = "11:05 answer";
  await saved(tabA, reloaded);
  assert.equal(storedWork(idb.get(DB, KEY)), "11:05 answer");
  // Now the other tab is the older one.
  await assert.rejects(tabB.save(b), /saved more recently/);
});

test("a background save in the live tab is seen by the older one", async () => {
  const { a, b } = await twoTabs();
  question(b).workspace = "autosaved";
  await saved(tabB, b, { background: true });
  await assert.rejects(tabA.save(a), /saved more recently/);
  assert.equal(storedWork(idb.get(DB, KEY)), "autosaved");
});

test("the only open tab is never refused, whatever the marker holds", async () => {
  const g = createRecord(roadmap);
  // No load yet (a first visit before anything is stored).
  await saved(tabA, g);
  for (const left of ["9007199254740991", "not a serial", "-4", ""]) {
    // A marker left ahead of every readable copy: a save that never reached
    // storage, or bytes this build did not write.
    local.items.set(MARKER, left);
    const loaded = (await tabA.load())!;
    assert.equal(tabA.savedElsewhere(), false, left);
    await saved(tabA, loaded);
    await saved(tabA, loaded, { background: true });
    await saved(tabA, loaded);
  }
  // Nothing stored at all, with a marker left behind.
  idb.reset();
  idb.install();
  local.reset();
  local.items.set(MARKER, "9007199254740991");
  assert.equal(await tabA.load(), null);
  await saved(tabA, g);
  assert.equal(storedWork(idb.get(DB, KEY)), question(g).workspace);
});

test("the guard holds once the save no longer fits localStorage, and a failing marker never blocks a save", async () => {
  const { a, b } = await twoTabs();
  // Past the quota: the mirror is refused, IndexedDB is the only fresh copy.
  local.failures.write.add(KEY);
  question(b).workspace = "past the quota";
  await saved(tabB, b);
  assert.equal(storedWork(idb.get(DB, KEY)), "past the quota");
  await assert.rejects(tabA.save(a), /saved more recently/);
  assert.equal(storedWork(idb.get(DB, KEY)), "past the quota");
  // The marker itself cannot be written or read: saves go on regardless.
  local.failures.write.add(MARKER);
  question(b).workspace = "marker refused";
  await saved(tabB, b);
  assert.equal(storedWork(idb.get(DB, KEY)), "marker refused");
  local.failures.read = true;
  question(b).workspace = "storage unreadable";
  await saved(tabB, b);
  assert.equal(storedWork(idb.get(DB, KEY)), "storage unreadable");
});

test("an explicit replacement is written from an older tab, and a tab whose load failed is not held back", async () => {
  const { a, b } = await twoTabs();
  question(b).workspace = "newer";
  await saved(tabB, b);
  question(a).workspace = "imported backup";
  await saved(tabA, a, { replace: true });
  assert.equal(storedWork(idb.get(DB, KEY)), "imported backup");
  await saved(tabA, a);
  // A load that fails leaves no record in the tab to be older than storage.
  question(b).workspace = "newer again";
  await saved(tabB, (await tabB.load())!);
  local.failures.read = true;
  await assert.rejects(tabA.load(), /could not be read/);
  local.failures.read = false;
  await saved(tabA, a);
  assert.equal(storedWork(idb.get(DB, KEY)), "imported backup");
});

test("a save with nothing changed writes nothing and never locks out the tab holding new work", async () => {
  const { a, b } = await twoTabs();
  const marker = local.items.get(MARKER),
    stored = idb.get(DB, KEY);
  // Tab A loses focus, is hidden, and its load-time save runs: no change.
  await saved(tabA, a);
  await saved(tabA, a, { background: true });
  assert.equal(local.items.get(MARKER), marker);
  assert.equal(idb.get(DB, KEY), stored);
  assert.equal(tabB.savedElsewhere(), false);
  // Tab B holds the only new work and saves it.
  question(b).workspace = "11:00 answer";
  await saved(tabB, b);
  assert.equal(storedWork(idb.get(DB, KEY)), "11:00 answer");
  assert.equal(storedWork(local.items.get(KEY)), "11:00 answer");
  // B's own unchanged saves afterwards stay quiet too.
  const after = local.items.get(MARKER);
  await saved(tabB, b);
  assert.equal(local.items.get(MARKER), after);
  // A is now truly older, and is told so even with nothing changed.
  await assert.rejects(tabA.save(a), /saved more recently/);
});

test("an unchanged record is still written in full after a background-only save, and again after a failed write", async () => {
  const { a } = await twoTabs();
  question(a).workspace = "typed";
  await saved(tabA, a, { background: true });
  assert.equal(storedWork(local.items.get(KEY)), "09:00 draft");
  // Closing the tab: the same record must reach the localStorage copy.
  await saved(tabA, a);
  assert.equal(storedWork(local.items.get(KEY)), "typed");
  // A write that reached neither store is not taken as saved.
  question(a).workspace = "typed more";
  idb.failures.write.add(DB);
  local.failures.write.add(KEY);
  await assert.rejects(tabA.save(a, { background: true }));
  idb.failures.write.delete(DB);
  local.failures.write.delete(KEY);
  await saved(tabA, a, { background: true });
  assert.equal(storedWork(idb.get(DB, KEY)), "typed more");
});

test("the notice for an older tab does not offer a retry that cannot work", () => {
  const older = tabA.saveFailureNotice(Error(tabA.SAVED_ELSEWHERE));
  assert.match(older, /Reload this tab/);
  assert.doesNotMatch(older, /Retry saving/);
  assert.match(
    tabA.saveFailureNotice(Error("QuotaExceededError")),
    /QuotaExceededError.*Retry saving before leaving/,
  );
});
