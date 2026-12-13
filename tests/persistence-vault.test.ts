import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { initialStudy } from "../src/curriculum";
import type { Roadmap, StudyRecord } from "../src/model";
import { emptyRecord } from "../src/record";
import {
  decode,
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

beforeEach(async () => {
  // A copy to the disk still under way belongs to the test before.
  await vaultSettled();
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
  // The first save writes it into this browser. It is the disk's own record:
  // it keeps that serial and is not sent back.
  await save(loaded!);
  await flushSaves();
  await vaultSettled();
  assert.equal(JSON.parse(String(idb.get(DB, KEY))).serial, 50);
  assert.ok(local.items.get(KEY));
  assert.equal(vault.state.writes.length, 0);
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

// ---- Reloading after the disk has moved on ----------------------------------

const SYNC = "study-vault-sync";
const settle = async () => {
  await flushSaves();
  await vaultSettled();
};
const scaleOf = (data: string) =>
  decode((JSON.parse(data) as { data: string }).data).settings.displayScale;
/** Change the record and save it, all the way to the disk. */
async function study(g: StudyRecord, scale: number) {
  g.settings.displayScale = scale;
  await save(g);
  await settle();
}
/** A browser that has the record and has put it on disk. */
async function synced() {
  await load();
  const g = createRecord(roadmap);
  await study(g, 1);
  return (await load())!;
}
/** Another browser continues from the disk copy and saves it there. */
async function elsewhere(scale: number) {
  await new Promise((resolve) => setTimeout(resolve, 2));
  const theirs = decode(JSON.parse(vault.state.stored!.data).data);
  theirs.settings.displayScale = scale;
  const at = Date.now() * 1000 + 1;
  const answer = await vault.transport.put("record", {
    serial: at,
    data: stored(theirs, at),
    base: vault.state.stored!.serial,
  });
  assert.equal(answer, "ok");
  await new Promise((resolve) => setTimeout(resolve, 2));
}

for (const [name, quota] of [
  ["", false],
  [", with the fallback copy over quota", true],
] as const)
  test(`reloading after a refused save loads the newer record and never replaces it${name}`, async () => {
    if (quota) local.failures.write.add(KEY);
    const mine = await synced();
    await elsewhere(1.75);
    await study(mine, 1.1);
    await assert.rejects(save(mine), /another browser or window/);
    const reloaded = (await load())!;
    await vaultSettled();
    assert.equal(reloaded.settings.displayScale, 1.75);
    assert.equal(scaleOf(vault.state.stored!.data), 1.75);
    const filed = vault.state.writes.at(-1)!;
    assert.equal(filed.base, 0, "filed as a conflict, never made current");
    assert.equal(scaleOf(filed.data), 1.1);
    // Closed again before anything was saved: still the newer record.
    assert.equal((await load())!.settings.displayScale, 1.75);
    // And studying on from it reaches the disk.
    await study(reloaded, 1.5);
    assert.equal(scaleOf(vault.state.stored!.data), 1.5);
    assert.equal((await load())!.settings.displayScale, 1.5);
  });

test("saves made while the disk was unreachable do not replace another browser's later ones", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  vault.state.down = true;
  await study(mine, 1.1);
  // Reloaded while still unreachable: the browser's own copy, as before, and
  // once the disk answers again it refuses to be replaced.
  const offline = (await load())!;
  assert.equal(offline.settings.displayScale, 1.1);
  vault.state.down = false;
  await study(offline, 1.2);
  assert.equal(scaleOf(vault.state.stored!.data), 1.75);
  assert.equal((await load())!.settings.displayScale, 1.75);
});

test("saves made while the disk was unreachable are kept when no one else saved", async () => {
  const mine = await synced();
  vault.state.down = true;
  await study(mine, 1.3);
  vault.state.down = false;
  const reloaded = (await load())!;
  await vaultSettled();
  assert.equal(reloaded.settings.displayScale, 1.3);
  assert.equal(scaleOf(vault.state.stored!.data), 1.3);
});

test("a write whose answer was lost is not taken for another browser's", async () => {
  const mine = await synced();
  const put = vault.transport.put;
  vault.transport.put = async (name, entry) => {
    await put(name, entry);
    throw Error("Synthetic lost answer");
  };
  await study(mine, 1.1);
  vault.transport.put = put;
  await study(mine, 1.2);
  assert.ok(!events.includes("save-vault-conflict"));
  assert.equal(scaleOf(vault.state.stored!.data), 1.2);
  // Lost again, and reloaded before the disk heard anything newer.
  vault.transport.put = async (name, entry) => {
    await put(name, entry);
    throw Error("Synthetic lost answer");
  };
  await study(mine, 1.3);
  vault.transport.put = put;
  vault.state.down = true;
  await study(mine, 1.4);
  vault.state.down = false;
  assert.equal((await load())!.settings.displayScale, 1.4);
});

test("an existing install with no bookkeeping keeps its newer local record", async () => {
  const g = createRecord(roadmap);
  g.settings.displayScale = 1.3;
  const onDisk = createRecord(roadmap);
  idb.seed(DB, { [KEY]: stored(g, 40) });
  vault.state.stored = { serial: 20, data: stored(onDisk, 20) };
  assert.equal((await load())!.settings.displayScale, 1.3);
  await vaultSettled();
  assert.equal(vault.state.stored.serial, 40);
  assert.equal(JSON.parse(String(idb.get(DB, SYNC))).seen, 40);
});

test("a backup imported after a refusal reaches the disk and survives a reload", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  await study(mine, 1.1);
  mine.settings.displayScale = 1.4;
  await save(mine, { replace: true });
  await settle();
  assert.equal(scaleOf(vault.state.stored!.data), 1.4);
  assert.equal((await load())!.settings.displayScale, 1.4);
});

test("a backup imported while the disk is unreachable is not undone by the next load", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  vault.state.down = true;
  mine.settings.displayScale = 1.4;
  await save(mine, { replace: true });
  await settle();
  vault.state.down = false;
  assert.equal((await load())!.settings.displayScale, 1.4);
  await vaultSettled();
  assert.equal(scaleOf(vault.state.stored!.data), 1.4);
});

test("a save queued behind an imported backup does not lose the replacement", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  await study(mine, 1.1);
  // A write still under way, so the next two wait behind it.
  const put = vault.transport.put;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  vault.transport.put = async (name, entry) => {
    await held;
    return put(name, entry);
  };
  mine.settings.displayScale = 1.4;
  await save(mine, { replace: true });
  mine.settings.displayScale = 1.45;
  await save(mine, { replace: true });
  mine.settings.displayScale = 1.5;
  await save(mine);
  await flushSaves();
  release();
  await vaultSettled();
  assert.equal(scaleOf(vault.state.stored!.data), 1.5);
});

test("a displaced record that cannot be filed is kept in the browser", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  await study(mine, 1.1);
  vault.transport.put = async () => {
    throw Error("Synthetic outage");
  };
  assert.equal((await load())!.settings.displayScale, 1.75);
  assert.equal(scaleOf(String(idb.get(DB, "study-displaced-save"))), 1.1);
  assert.ok(events.includes("save-vault-displaced-not-filed"));
});

// ---- A browser that only opens the app --------------------------------------

/** This browser's stores, to leave it and come back to it later. */
const leave = () => ({
  durable: [KEY, SYNC].map((key) => [key, idb.get(DB, key)] as const),
  local: [...local.items],
});
/** Become the browser left earlier, or a new one. */
async function become(left?: ReturnType<typeof leave>) {
  await settle();
  idb.reset();
  idb.install();
  local.reset();
  local.install();
  const kept = left?.durable.filter(([, value]) => value !== undefined) ?? [];
  if (kept.length) idb.seed(DB, Object.fromEntries(kept));
  for (const [key, value] of left?.local ?? []) local.items.set(key, value);
  useSaveVault(vault.transport);
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 2));
/** A new browser loads the app and, as it does on every blur, saves. */
async function visit() {
  await become();
  const g = (await load())!;
  await save(g);
  await settle();
  return g;
}

test("another browser that only opens the app does not outrank the first one's later work", async () => {
  await synced();
  const a = leave();
  const onDisk = vault.state.stored!;
  await pause();
  await visit();
  assert.deepEqual(vault.state.stored, onDisk, "nothing is written back");
  // The first browser works on while the disk is unreachable.
  await become(a);
  vault.state.down = true;
  let mine = (await load())!;
  for (const scale of [1.1, 1.2, 1.3]) await study(mine, scale);
  vault.state.down = false;
  mine = (await load())!;
  await vaultSettled();
  assert.equal(mine.settings.displayScale, 1.3);
  assert.equal(scaleOf(vault.state.stored!.data), 1.3);
});

test("another browser's visit leaves an open tab free to save", async () => {
  const mine = await synced();
  const a = leave();
  await pause();
  await visit();
  await become(a);
  const again = (await load())!;
  await visit();
  await become(a);
  await study(again, 1.2);
  await study(mine, 1.25);
  assert.ok(!events.includes("save-vault-conflict"));
  assert.equal(scaleOf(vault.state.stored!.data), 1.25);
});

test("a browser that only visited, then works, follows the copy it read", async () => {
  await synced();
  const a = leave();
  await pause();
  await visit();
  let b = leave();
  // The first browser saves meanwhile.
  await become(a);
  await study((await load())!, 1.6);
  // Reloading the second one loads that, not its own unchanged copy.
  await become(b);
  const theirs = (await load())!;
  await vaultSettled();
  assert.equal(theirs.settings.displayScale, 1.6);
  assert.equal(scaleOf(vault.state.stored!.data), 1.6);
  // And what it does from there reaches the disk.
  await study(theirs, 1.7);
  assert.equal(scaleOf(vault.state.stored!.data), 1.7);
});

test("a visitor's own change is refused once the first browser has saved since", async () => {
  await synced();
  const a = leave();
  await pause();
  await become();
  const theirs = (await load())!;
  await save(theirs);
  await settle();
  const b = leave();
  await become(a);
  await study((await load())!, 1.6);
  await become(b);
  useSaveVault(vault.transport);
  vault.state.down = true;
  const offline = (await load())!;
  vault.state.down = false;
  await study(offline, 1.1);
  assert.equal(scaleOf(vault.state.stored!.data), 1.6);
});

test("a browser that picked up another's record keeps what it then does offline", async () => {
  await synced();
  let a = leave();
  await pause();
  await become();
  await study((await load())!, 1.1);
  // The first browser loads that, changes nothing and closes.
  await become(a);
  const adopted = (await load())!;
  assert.equal(adopted.settings.displayScale, 1.1);
  await save(adopted);
  await settle();
  a = leave();
  // A whole session with the disk unreachable.
  vault.state.down = true;
  await become(a);
  const offline = (await load())!;
  for (const scale of [1.2, 1.3, 1.4]) await study(offline, scale);
  a = leave();
  vault.state.down = false;
  await become(a);
  assert.equal((await load())!.settings.displayScale, 1.4);
  await vaultSettled();
  assert.equal(scaleOf(vault.state.stored!.data), 1.4);
});

// ---- Outages ----------------------------------------------------------------

test("a backup imported during an outage still replaces the disk copy once it is reachable", async () => {
  const mine = await synced();
  await elsewhere(1.75);
  vault.state.down = true;
  mine.settings.displayScale = 1.4;
  await save(mine, { replace: true });
  await settle();
  vault.state.down = false;
  await study(mine, 1.5);
  await study(mine, 1.6);
  assert.ok(!events.includes("save-vault-conflict"));
  assert.equal(scaleOf(vault.state.stored!.data), 1.6);
  assert.equal((await load())!.settings.displayScale, 1.6);
});

test("an imported backup not yet on disk does not replace what was saved after it", async () => {
  const mine = await synced();
  vault.state.down = true;
  mine.settings.displayScale = 1.4;
  await save(mine, { replace: true });
  await settle();
  vault.state.down = false;
  await elsewhere(1.75);
  await study(mine, 1.5);
  assert.ok(events.includes("save-vault-conflict"));
  assert.equal(scaleOf(vault.state.stored!.data), 1.75);
});

test("a long outage after a lost answer does not forget the write that landed", async () => {
  const mine = await synced();
  const put = vault.transport.put;
  vault.transport.put = async (name, entry) => {
    await put(name, entry);
    throw Error("Synthetic lost answer");
  };
  await study(mine, 1.1);
  vault.transport.put = put;
  vault.state.down = true;
  for (let i = 0; i < 520; i++) await study(mine, i % 2 ? 1.2 : 1.3);
  vault.state.down = false;
  await study(mine, 1.8);
  await study(mine, 1.85);
  assert.ok(!events.includes("save-vault-conflict"));
  assert.equal(scaleOf(vault.state.stored!.data), 1.85);
  assert.equal((await load())!.settings.displayScale, 1.85);
});
