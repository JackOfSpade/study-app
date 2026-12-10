import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { initialStudy } from "../src/curriculum";
import type { Roadmap, StudyRecord } from "../src/model";
import { emptyRecord } from "../src/record";
import {
  encode,
  flushSaves,
  load,
  save,
  SAVED_IN_ANOTHER_BROWSER,
  untouched,
  useSaveVault,
  vaultSettled,
} from "../src/persistence";
import type { VaultTransport, VaultWrite } from "../src/save-vault";
import { watchStudyEvents } from "../src/study-events";
import { fakeIndexedDB, fakeLocalStorage } from "./helpers/fake-indexeddb";
import { createRecord } from "./helpers/record";

const KEY = "study-save-v1",
  DB = "study-durable-state";
const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
const idb = fakeIndexedDB(),
  local = fakeLocalStorage();
const events: string[] = [];
watchStudyEvents((type) => events.push(type));

/** An in-memory stand-in for the bridge's vault, with its accept rule. */
function memoryVault() {
  const state = {
    stored: null as { serial: number; data: string } | null,
    writes: [] as VaultWrite[],
    down: false,
  };
  const transport: VaultTransport = {
    async get() {
      if (state.down) throw Error("Synthetic outage");
      return state.stored && { ...state.stored };
    },
    async put(_name, entry) {
      if (state.down) throw Error("Synthetic outage");
      state.writes.push(entry);
      if (
        !entry.force &&
        state.stored &&
        state.stored.serial > (entry.base ?? -1)
      )
        return "conflict";
      state.stored = { serial: entry.serial, data: entry.data };
      return "ok";
    },
  };
  return { state, transport };
}
const stored = (g: StudyRecord, serial: number) =>
  JSON.stringify({ format: 2, serial, data: encode(g) });
let vault = memoryVault();

beforeEach(() => {
  idb.reset();
  idb.install();
  local.reset();
  local.install();
  events.length = 0;
  vault = memoryVault();
  useSaveVault(vault.transport);
});

test("a browser with no save loads the record from disk", async () => {
  const g = createRecord(roadmap);
  vault.state.stored = { serial: 50, data: stored(g, 50) };
  const loaded = await load();
  assert.equal(loaded?.id, g.id);
  assert.ok(events.includes("save-loaded-from-disk"));
  // The first save writes it back into this browser.
  await save(loaded!);
  await flushSaves();
  assert.ok(JSON.parse(String(idb.get(DB, KEY))).serial > 50);
  assert.ok(local.items.get(KEY));
});

test("the newer of the browser and disk copies wins", async () => {
  const older = createRecord(roadmap),
    newer = createRecord(roadmap);
  local.items.set(KEY, stored(older, 10));
  vault.state.stored = { serial: 20, data: stored(newer, 20) };
  assert.equal((await load())?.id, newer.id);
  vault.state.stored = { serial: 5, data: stored(older, 5) };
  local.items.set(KEY, stored(newer, 30));
  assert.equal((await load())?.id, newer.id);
});

test("a disk copy that is missing or older is brought up to date on load", async () => {
  const g = createRecord(roadmap);
  local.items.set(KEY, stored(g, 40));
  idb.seed(DB, { [KEY]: stored(g, 40) });
  await load();
  await vaultSettled();
  assert.equal(vault.state.stored?.serial, 40);
  assert.equal(vault.state.stored?.data, stored(g, 40));
});

test("every save reaches the disk, and an unchanged record is not sent again", async () => {
  const g = (await load()) ?? createRecord(roadmap);
  await save(g);
  await flushSaves();
  await vaultSettled();
  const first = vault.state.stored!;
  assert.equal(first.data, local.items.get(KEY));
  const writes = vault.state.writes.length;
  await save(g);
  await flushSaves();
  await vaultSettled();
  assert.equal(vault.state.writes.length, writes);
  g.settings.displayScale = 1.25;
  await save(g);
  await flushSaves();
  await vaultSettled();
  assert.ok(vault.state.stored!.serial > first.serial);
});

test("an older record than the one on disk is refused instead of replacing it", async () => {
  const g = createRecord(roadmap);
  local.items.set(KEY, stored(g, 10));
  vault.state.down = true;
  // Disk unreachable at load: the browser's copy loads as before.
  const loaded = (await load())!;
  assert.ok(events.includes("save-vault-unreadable"));
  // Meanwhile another browser saved a newer record to disk.
  vault.state.down = false;
  vault.state.stored = { serial: Date.now() * 1000 + 10_000_000, data: "x" };
  loaded.settings.displayScale = 1.5;
  await save(loaded);
  await flushSaves();
  await vaultSettled();
  assert.equal(vault.state.stored.data, "x", "the newer disk copy stays");
  assert.ok(events.includes("save-vault-conflict"));
  await assert.rejects(save(loaded), (error: Error) =>
    error.message.includes(SAVED_IN_ANOTHER_BROWSER),
  );
  // An imported backup is a deliberate replacement and still goes through.
  await save(loaded, { replace: true });
});

test("a disk outage never fails a save, and is reported once", async () => {
  const g = (await load()) ?? createRecord(roadmap);
  vault.state.down = true;
  for (const scale of [1.1, 1.2, 1.3]) {
    g.settings.displayScale = scale;
    await save(g);
    await flushSaves();
    await vaultSettled();
  }
  assert.equal(events.filter((e) => e === "save-vault-failed").length, 1);
  vault.state.down = false;
  g.settings.displayScale = 1.4;
  await save(g);
  await flushSaves();
  await vaultSettled();
  assert.equal(vault.state.stored?.data, local.items.get(KEY));
  assert.ok(events.includes("save-vault-restored"));
});

test("without a vault, loading and saving work as before", async () => {
  useSaveVault(undefined);
  const g = createRecord(roadmap);
  local.items.set(KEY, stored(g, 10));
  assert.equal((await load())?.id, g.id);
  await save(g);
  await flushSaves();
  assert.equal(vault.state.writes.length, 0);
});

const blank = () => emptyRecord(initialStudy(roadmap, "live"));

test("an untouched record never replaces real work, however new it is", async () => {
  const real = createRecord(roadmap),
    fresh = blank();
  assert.equal(untouched(fresh), true);
  assert.equal(untouched(real), false);
  // Another browser opened the app and saved its empty record to disk later.
  local.items.set(KEY, stored(real, 10));
  vault.state.stored = { serial: 99, data: stored(fresh, 99) };
  assert.equal((await load())?.id, real.id);
  // Its saves go through: the empty disk copy is superseded, not a conflict.
  real.settings.displayScale = 1.2;
  await save(real);
  await flushSaves();
  await vaultSettled();
  assert.ok(!events.includes("save-vault-conflict"));
  assert.equal(JSON.parse(vault.state.stored!.data).data, encode(real));
  // And the other way round: real work on disk beats an empty browser record.
  local.items.set(KEY, stored(fresh, 500));
  assert.equal((await load())?.id, real.id);
});

test("an untouched record is never sent to disk", async () => {
  const fresh = blank();
  local.items.set(KEY, stored(fresh, 10));
  await load();
  fresh.settings.displayScale = 1.1;
  await save(fresh);
  await flushSaves();
  await vaultSettled();
  assert.equal(vault.state.writes.length, 0);
  assert.equal(vault.state.stored, null);
});

test("a browser record displaced by a newer disk copy is kept on disk first", async () => {
  const mine = createRecord(roadmap),
    theirs = createRecord(roadmap);
  local.items.set(KEY, stored(mine, 10));
  vault.state.stored = { serial: 20, data: stored(theirs, 20) };
  assert.equal((await load())?.id, theirs.id);
  await vaultSettled();
  await new Promise((resolve) => setImmediate(resolve));
  const kept = vault.state.writes.find((w) => w.serial === 10);
  assert.equal(kept?.data, stored(mine, 10));
  assert.equal(kept?.base, 0, "filed as a conflict, never made current");
  assert.equal(vault.state.stored?.serial, 20);
});
