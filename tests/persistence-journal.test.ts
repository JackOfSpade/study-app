/**
 * A save too large for localStorage is protected at page close by a journal
 * (src/save-journal.ts). Each `open()` is a fresh page over the same stores; a
 * page is "killed" by holding its IndexedDB write and never releasing it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Roadmap, StudyRecord } from "../src/model";
import { readJournal, writeJournal } from "../src/save-journal";
import type { VaultTransport } from "../src/save-vault";
import { watchStudyEvents } from "../src/study-events";
import { fakeIndexedDB, fakeLocalStorage } from "./helpers/fake-indexeddb";
import { createRecord } from "./helpers/record";

type Page = typeof import("../src/persistence");
const KEY = "study-save-v1",
  JOURNAL = "study-save-journal",
  MARKER = "study-save-serial",
  LEGACY_KEY = "dead-air-save-v1",
  DB = "study-durable-state",
  KEPT = "study-unapplied-journals",
  DISPLACED = "study-displaced-save";
/** Room for journals and the marker, never for the whole record. */
const QUOTA = 100_000;
const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
const idb = fakeIndexedDB(),
  local = fakeLocalStorage();
idb.install();
local.install();
const events: string[] = [];
watchStudyEvents((type) => events.push(type));
beforeEach(() => {
  idb.reset();
  idb.install();
  local.reset();
  local.failures.quota = QUOTA;
  events.length = 0;
});

let pages = 0;
const open = () =>
  import(
    `../src/persistence?journal-page=${++pages}` as string
  ) as Promise<Page>;
/** A record too large for the quota above, with a draft to type in. */
function large() {
  const g = createRecord(roadmap);
  g.encounters["question-0"].workspace = "Synthetic history. ".repeat(10_000);
  return g;
}
const type = (g: StudyRecord, words: string) =>
  (g.encounters["question-0"].chatDraft = words);
const draft = (g: StudyRecord | null) => g?.encounters["question-0"].chatDraft;
/** A page holding a record that IndexedDB has. */
async function started() {
  const page = await open();
  await page.load();
  const g = large();
  await page.save(g);
  return { page, g };
}
/** Save with the IndexedDB write held: the page is about to close. */
function closing(page: Page, g: StudyRecord, words: string) {
  type(g, words);
  void page.save(g).catch(() => {});
}
const settle = () => delay(10);
/** The save the last `save()` made, as IndexedDB would store it. */
const stored = (page: Page, g: StudyRecord, serial?: number) =>
  JSON.stringify({
    format: 2,
    serial: serial ?? Number(local.items.get(MARKER)),
    data: page.encode(g),
  });
const journalBases = () =>
  readJournal(local.items.get(JOURNAL)!)!.variants.map((v) => v.base);

test("an over-quota save closed before IndexedDB committed is recovered", async () => {
  const { page, g } = await started();
  assert.deepEqual(
    events,
    ["save-fallback-copy-failed"],
    "nothing to journal against before the first commit",
  );
  type(g, "committed");
  await page.save(g);
  assert.equal(local.items.has(JOURNAL), false, "removed once committed");
  assert.equal(events.at(-1), "save-fallback-copy-restored");
  events.length = 0;
  idb.hold();
  closing(page, g, "typed just before closing 🙂");
  assert.equal(local.items.has(KEY), false);
  assert.ok(local.items.get(JOURNAL)!.length < 5000);
  assert.equal(events.length, 0, "switching to a journal is not a failure");

  const next = await open();
  const loaded = (await next.load())!;
  assert.equal(draft(loaded), "typed just before closing 🙂");
  assert.ok(events.includes("save-journal-recovered"));
  assert.equal(next.rejectedCopy(), undefined);
});

for (const committed of [false, true])
  test(`closing with a write in flight and a newer save waiting, ${committed ? "after" : "before"} the write commits`, async () => {
    const { page, g } = await started();
    idb.hold();
    closing(page, g, "first, in flight");
    const inFlight = stored(page, g);
    await settle();
    closing(page, g, "second, waiting");
    assert.equal(journalBases().length, 2);
    if (committed) idb.set(DB, KEY, inFlight);
    const next = await open();
    assert.equal(draft(await next.load()), "second, waiting");
  });

/** S1 is in flight, S2 journalled after it; S1 commits, S2's write is held. */
async function secondOutlivesFirst(oneVariantFits: boolean) {
  const { page, g } = await started();
  const others = () =>
    [...local.items].reduce(
      (sum, [k, v]) => (k === JOURNAL ? sum : sum + k.length + v.length),
      0,
    );
  idb.hold();
  closing(page, g, "a".repeat(600));
  await settle();
  const one = local.items.get(JOURNAL)!.length;
  if (oneVariantFits)
    // Room for one variant of S2's journal, not for two.
    local.failures.quota = others() + JOURNAL.length + one + 300;
  closing(page, g, "b".repeat(600));
  const variants = journalBases();
  assert.equal(variants.length, oneVariantFits ? 1 : 2);
  // S1 commits; S2's write then waits for a page that closes first.
  idb.release();
  idb.hold();
  await settle();
  assert.deepEqual(
    journalBases().length,
    1,
    "written again against the save IndexedDB now holds",
  );
  const next = await open();
  assert.equal(draft(await next.load()), "b".repeat(600));
  assert.ok(events.includes("save-journal-recovered"));
  assert.equal(next.rejectedCopy(), undefined);
}
test("S2 journalled while S1 is in flight survives S1 committing and the page closing", () =>
  secondOutlivesFirst(false));
test("the same when only one variant of S2's journal fits", () =>
  secondOutlivesFirst(true));

test("a record recovered from a journal survives another close before its first write", async () => {
  const { page, g } = await started();
  idb.hold();
  closing(page, g, "before the first crash");
  const second = await open();
  const recovered = (await second.load())!;
  assert.equal(draft(recovered), "before the first crash");
  // Unchanged since loading, it is still written: IndexedDB does not have it.
  closing(second, recovered, "before the first crash");
  const third = await open();
  const again = (await third.load())!;
  assert.equal(draft(again), "before the first crash");
  idb.hold();
  closing(third, again, "before the third crash");
  const fourth = await open();
  assert.equal(draft(await fourth.load()), "before the third crash");
});

test("with IndexedDB failing, a journalled save is reported failed and reload recovers it", async () => {
  const { page, g } = await started();
  local.failures.quota = Infinity;
  local.items.set(LEGACY_KEY, stored(page, g, 1));
  // Room for journals beside the legacy copy, not for the whole record.
  local.failures.quota =
    QUOTA + LEGACY_KEY.length + local.items.get(LEGACY_KEY)!.length;
  idb.failures.write.add(DB);
  type(g, "only in the journal");
  await assert.rejects(page.save(g), /Synthetic disk error/);
  assert.ok(local.items.has(JOURNAL));
  assert.ok(local.items.has(LEGACY_KEY), "a journal retires nothing");
  local.items.delete(LEGACY_KEY);
  const next = await open();
  assert.equal(draft(await next.load()), "only in the journal");
});

test("a background save writes no journal", async () => {
  const { page, g } = await started();
  idb.hold();
  type(g, "autosaved");
  void page.save(g, { background: true });
  assert.equal(local.items.has(JOURNAL), false);
  idb.release();
  await page.flushSaves();
});

test("a stale full copy that takes the quota is removed, a newer one is kept and built on", async () => {
  local.failures.quota = Infinity;
  const { page, g } = await started();
  assert.ok(local.items.has(KEY));
  // The full copy now takes nearly all the room there is.
  local.failures.quota = local.items.get(KEY)!.length + 500;
  g.encounters["question-0"].workspace += "x".repeat(2000);
  idb.hold();
  closing(page, g, "after it stopped fitting");
  assert.equal(local.items.has(KEY), false);
  assert.ok(local.items.has(JOURNAL));

  // Newer than IndexedDB, whose writes fail, it is the only copy of its work:
  // it stays, and the journal builds on it too.
  idb.reset();
  idb.install();
  local.reset();
  const second = await started();
  idb.failures.write.add(DB);
  type(second.g, "in the full copy");
  await second.page.save(second.g);
  local.failures.quota = local.items.get(KEY)!.length + 3000;
  second.g.encounters["question-0"].workspace += "Synthetic history. ".repeat(
    2000,
  );
  type(second.g, "too large for it");
  await assert.rejects(second.page.save(second.g), /Synthetic disk error/);
  assert.ok(local.items.has(KEY));
  assert.equal(journalBases().length, 2);
  idb.failures.write.clear();
  const next = await open();
  assert.equal(draft(await next.load()), "too large for it");
});

test("a damaged full copy taking the quota goes once its bytes were offered", async () => {
  const { g } = await started();
  local.items.delete(JOURNAL);
  local.items.set(KEY, "damaged".repeat(13_000));
  const next = await open();
  await next.load();
  assert.equal(next.rejectedCopy()?.store, "local");
  type(g, "typed since");
  g.encounters["question-0"].workspace += "z".repeat(20_000);
  idb.hold();
  closing(next, g, "typed since");
  assert.equal(local.items.has(KEY), false);
  assert.ok(local.items.has(JOURNAL));
});

/** A journal whose base no store holds: it can never be applied. */
function orphan(serial: number) {
  const base = "no stored record ".repeat(10);
  assert.ok(
    writeJournal(local.storage, JOURNAL, serial, `${base}but newer`, [
      { serial: 3, inner: base },
    ]),
  );
  return local.items.get(JOURNAL)!;
}

for (const [name, damage] of [
  ["cannot be applied", (text: string) => text],
  ["is damaged", (text: string) => text.slice(0, -10)],
] as const)
  test(`a journal that ${name} is reported and kept before a save replaces it`, async () => {
    const { page, g } = await started();
    const text = damage(orphan(Date.now() * 1000 + 10_000_000));
    local.items.set(JOURNAL, text);
    events.length = 0;
    const next = await open();
    const loaded = (await next.load())!;
    assert.equal(loaded.id, g.id);
    assert.ok(events.includes("save-journal-unapplied"));
    assert.deepEqual(
      [next.rejectedCopy()?.store, next.rejectedCopy()?.raw],
      ["journal", text],
    );
    assert.deepEqual(JSON.parse(String(idb.get(DB, KEPT))), [text]);
    type(loaded, "carried on");
    await next.save(loaded);
    assert.equal(local.items.has(JOURNAL), false, "replaced, then committed");
    idb.hold();
    closing(next, loaded, "carried on further");
    const backup = JSON.parse(await page.exportRecoveryBackup());
    assert.deepEqual(JSON.parse(backup.unappliedJournals), [text]);
    assert.equal(backup.journal, local.items.get(JOURNAL));
  });

test("a journal that cannot be kept is never written over or removed", async () => {
  await started();
  const text = orphan(Date.now() * 1000 + 10_000_000);
  idb.failures.write.add(DB);
  const next = await open();
  const loaded = (await next.load())!;
  idb.failures.write.clear();
  type(loaded, "carried on");
  await next.save(loaded);
  idb.hold();
  closing(next, loaded, "carried on further");
  assert.equal(local.items.get(JOURNAL), text);
});

test("a journal with nothing stored under it stops the load instead of starting over", async () => {
  const text = orphan(50);
  const page = await open();
  await assert.rejects(page.load(), /integrity checks/);
  assert.equal(local.items.get(JOURNAL), text);
  assert.deepEqual(JSON.parse(String(idb.get(DB, KEPT))), [text]);
});

test("a journal IndexedDB has caught up with is ignored and removed", async () => {
  const { page, g } = await started();
  idb.hold();
  closing(page, g, "journalled, then committed");
  idb.set(DB, KEY, stored(page, g));
  const next = await open();
  assert.equal(draft(await next.load()), "journalled, then committed");
  assert.equal(local.items.has(JOURNAL), false);
  assert.ok(!events.includes("save-journal-recovered"));
});

test("when another browser's disk copy wins, the journal's work is filed before the journal goes", async () => {
  for (const filing of ["vault", "browser", "nowhere"] as const) {
    idb.reset();
    idb.install();
    local.reset();
    local.failures.quota = QUOTA;
    const disk = { serial: 0, data: "" },
      filed: string[] = [];
    let down = false;
    const vault: VaultTransport = {
      async get() {
        return disk.data ? { ...disk } : null;
      },
      async put(_name, entry) {
        if (down) throw Error("Synthetic outage");
        if (disk.serial > (entry.base ?? -1)) {
          filed.push(entry.data);
          return "conflict";
        }
        Object.assign(disk, { serial: entry.serial, data: entry.data });
        return "ok";
      },
    };
    const page = await open();
    page.useSaveVault(vault);
    await page.load();
    const g = large();
    await page.save(g);
    await page.vaultSettled();
    idb.hold();
    closing(page, g, "typed here before closing");
    const journalled = local.items.get(JOURNAL)!;
    // Another browser had saved its own work to disk before that: the journal
    // is newer by serial, and still never replaces the disk copy.
    const theirs = large();
    type(theirs, "typed elsewhere");
    disk.serial = Number(local.items.get(MARKER)) - 1;
    disk.data = stored(page, theirs, disk.serial);
    // The closing page's write never lands.
    await settle();
    idb.release(true);
    await settle();
    assert.equal(local.items.get(JOURNAL), journalled);
    down = filing !== "vault";
    if (filing === "nowhere") idb.failures.write.add(DB);
    const next = await open();
    next.useSaveVault(vault);
    const loaded = (await next.load())!;
    assert.equal(draft(loaded), "typed elsewhere", filing);
    const kept =
      filing === "vault" ? filed.at(-1) : String(idb.get(DB, DISPLACED));
    if (filing !== "nowhere")
      assert.equal(
        draft(next.decode(JSON.parse(kept!).data)),
        "typed here before closing",
        filing,
      );
    idb.failures.write.clear();
    down = false;
    type(loaded, "carried on");
    await next.save(loaded);
    await next.vaultSettled();
    assert.equal(local.items.get(JOURNAL) === journalled, filing === "nowhere");
  }
});

test("every copy with the journal's base serial is tried, not only the first", async () => {
  const page = await open();
  const BASE = 5_000_000_000_000_000;
  const record = (words: string) => {
    const g = large();
    type(g, words);
    return g;
  };
  const wrong = record("aaaaaaaa"),
    right = record("bbbbbbbb"),
    wanted = record("cccccccc");
  local.failures.quota = Infinity;
  // IndexedDB (read first) holds a different record under the same serial.
  idb.set(DB, KEY, stored(page, wrong, BASE));
  local.items.set(KEY, stored(page, right, BASE));
  assert.ok(
    writeJournal(local.storage, JOURNAL, BASE + 1, JSON.stringify(wanted), [
      { serial: BASE, inner: JSON.stringify(right) },
    ]),
  );
  const next = await open();
  assert.equal(draft(await next.load()), "cccccccc");
  assert.ok(events.includes("save-journal-recovered"));
  assert.equal(next.rejectedCopy(), undefined);
});
