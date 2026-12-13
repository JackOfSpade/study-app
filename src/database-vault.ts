/**
 * Disk copies of the databases that live beside the saved record: classes
 * and lectures (`study-classroom`), lessons (`study-lessons`) and drawing
 * pictures (`study-drawings`). Each is snapshotted whole, through the same
 * vault as the record (src/save-vault.ts), and restored only into a browser
 * whose copy is missing or empty, before the app opens it. A database with
 * anything in it is never overwritten from disk.
 *
 * Nor does a browser with a stale database replace the disk copy. Its
 * snapshot replaces that copy outright only when the copy is the one it last
 * wrote or restored. Any other disk copy is merged with it row by row
 * (`merge`): rows only the disk has stay, and of two versions of a row the one
 * further along is kept. Rows taken from the disk are remembered and carried
 * over on later writes until this browser changes its own version of one, so
 * its changes and deletions still reach the disk and no browser is ever shut
 * out of the backup.
 */
import { fnv1a, openEnvelope } from "./hash";
import {
  DamagedVaultCopy,
  type VaultTransport,
  type VaultWrite,
} from "./save-vault";
import { readCurrentDurable, writeDurable } from "./storage";
import { briefError, studyEvent } from "./study-events";

export const VAULTED_DATABASES = [
  "study-classroom",
  "study-lessons",
  "study-drawings",
] as const;

interface IndexShape {
  name: string;
  keyPath: string | string[];
  unique: boolean;
  multiEntry: boolean;
}
interface StoreSnapshot {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: IndexShape[];
  entries: [unknown, unknown][];
}
export interface DatabaseSnapshot {
  format: "study-database-v1";
  name: string;
  version: number;
  stores: StoreSnapshot[];
}

// ---- Values: structured clones as JSON ---------------------------------------

const TAG = "$vault";
function toBase64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
function fromBase64(text: string) {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
/** Blobs, binary data and dates become tagged objects; an object that
 * happens to use the tag's key is wrapped so it reads back unchanged. */
export async function encodeValue(value: unknown): Promise<unknown> {
  if (value === null || typeof value !== "object") return value;
  if (typeof Blob !== "undefined" && value instanceof Blob)
    return {
      [TAG]: "blob",
      type: value.type,
      base64: toBase64(new Uint8Array(await value.arrayBuffer())),
    };
  if (value instanceof ArrayBuffer)
    return { [TAG]: "buffer", base64: toBase64(new Uint8Array(value)) };
  if (value instanceof Uint8Array)
    return { [TAG]: "bytes", base64: toBase64(value) };
  if (value instanceof Date) return { [TAG]: "date", time: value.getTime() };
  if (Array.isArray(value))
    return Promise.all(value.map((item) => encodeValue(item)));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value))
    out[key] = await encodeValue(item);
  return TAG in out ? { [TAG]: "object", value: out } : out;
}
export function decodeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(decodeValue);
  const record = value as Record<string, unknown>;
  switch (record[TAG]) {
    case "blob":
      return new Blob([fromBase64(String(record.base64))], {
        type: String(record.type ?? ""),
      });
    case "buffer":
      return fromBase64(String(record.base64)).buffer;
    case "bytes":
      return fromBase64(String(record.base64));
    case "date":
      return new Date(Number(record.time));
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(
        record.value as Record<string, unknown>,
      ))
        out[key] = decodeValue(item);
      return out;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record))
    out[key] = decodeValue(item);
  return out;
}

// ---- Reading and writing whole databases ------------------------------------

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** Opens an existing database without creating it; null when absent. */
async function openExisting(idb: IDBFactory, name: string) {
  const listed = await idb.databases?.().catch(() => undefined);
  if (listed && !listed.some((info) => info.name === name)) return null;
  return new Promise<IDBDatabase | null>((resolve, reject) => {
    const request = idb.open(name);
    let absent = false;
    request.onupgradeneeded = (event) => {
      if (event.oldVersion !== 0) return;
      absent = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => (absent ? resolve(null) : reject(request.error));
  });
}

export async function snapshotDatabase(
  name: string,
  idb: IDBFactory = indexedDB,
): Promise<DatabaseSnapshot | null> {
  const db = await openExisting(idb, name);
  if (!db) return null;
  try {
    const stores: StoreSnapshot[] = [];
    for (const storeName of Array.from(db.objectStoreNames)) {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const [keys, values] = await Promise.all([
        done(store.getAllKeys()),
        done(store.getAll()),
      ]);
      const indexes = Array.from(store.indexNames).map((indexName) => {
        const index = store.index(indexName);
        return {
          name: index.name,
          keyPath: index.keyPath,
          unique: index.unique,
          multiEntry: index.multiEntry,
        };
      });
      stores.push({
        name: storeName,
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
        indexes,
        entries: await Promise.all(
          keys.map(async (key, i) => [key, await encodeValue(values[i])]),
        ),
      });
    }
    return { format: "study-database-v1", name, version: db.version, stores };
  } finally {
    db.close();
  }
}

const isEmpty = (snapshot: DatabaseSnapshot | null) =>
  !snapshot || snapshot.stores.every((store) => !store.entries.length);

function validSnapshot(
  value: unknown,
  name: string,
): value is DatabaseSnapshot {
  const s = value as DatabaseSnapshot;
  return (
    !!s &&
    s.format === "study-database-v1" &&
    s.name === name &&
    Number.isSafeInteger(s.version) &&
    s.version > 0 &&
    Array.isArray(s.stores) &&
    s.stores.every(
      (store) =>
        typeof store?.name === "string" &&
        Array.isArray(store.entries) &&
        Array.isArray(store.indexes),
    )
  );
}

function deleteDatabase(idb: IDBFactory, name: string) {
  return new Promise<void>((resolve, reject) => {
    const request = idb.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // Another tab holds it open: leave it as it is.
    request.onblocked = () => reject(Error(`${name} is open in another tab`));
  });
}

/** Rebuilds a database exactly as snapshotted: same version, stores, key
 * paths and indexes, so the app opens it without an upgrade. */
async function writeSnapshot(idb: IDBFactory, snapshot: DatabaseSnapshot) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = idb.open(snapshot.name, snapshot.version);
    request.onupgradeneeded = () => {
      const created = request.result;
      for (const store of snapshot.stores) {
        const objectStore = created.createObjectStore(store.name, {
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
        });
        for (const index of store.indexes)
          objectStore.createIndex(index.name, index.keyPath, {
            unique: index.unique,
            multiEntry: index.multiEntry,
          });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    for (const store of snapshot.stores) {
      if (!store.entries.length) continue;
      const tx = db.transaction(store.name, "readwrite");
      const objectStore = tx.objectStore(store.name);
      for (const [key, value] of store.entries) {
        const decoded = decodeValue(value);
        if (store.keyPath === null)
          objectStore.put(decoded, decodeValue(key) as IDBValidKey);
        else objectStore.put(decoded);
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    }
  } finally {
    db.close();
  }
}

const vaultName = (name: string) => `db-${name}`;

// ---- What this browser last synced -------------------------------------------

export interface DatabaseSync {
  /** The disk copy last written from here or restored here. */
  serial: number;
  /** The database as it was then. */
  hash: string;
  /** A write whose answer has not arrived; it may be on disk. */
  sent?: number;
  /** Rows of that disk copy which did not come from this browser, by `rowId`,
   * each with the digest of this browser's version that gave way to it ("" if
   * it had none): the row stays on disk until this browser's version differs. */
  kept?: Record<string, string>;
}
export interface DatabaseMemory {
  read(name: string): Promise<DatabaseSync | undefined>;
  write(name: string, value: DatabaseSync | undefined): Promise<void>;
}
const memoryKey = (name: string) => `study-vault-${vaultName(name)}`;
/** Beside the save in IndexedDB, which a full localStorage cannot refuse.
 * Best effort: with nothing remembered, the two copies are merged. */
const durableMemory: DatabaseMemory = {
  async read(name) {
    try {
      const value = JSON.parse(
        (await readCurrentDurable(memoryKey(name))) ?? "null",
      ) as DatabaseSync | null;
      return Number.isSafeInteger(value?.serial) ? value! : undefined;
    } catch {
      return undefined;
    }
  },
  async write(name, value) {
    try {
      await writeDurable(memoryKey(name), JSON.stringify(value ?? null));
    } catch (error) {
      studyEvent("database-sync-note-failed", {
        name,
        error: briefError(error),
      });
    }
  },
};
const digest = (data: string) => `${data.length}:${fnv1a(data)}`;

// ---- Merging with a disk copy this browser did not write ---------------------

/** Whether `mine` holds all of `theirs`: the same, or only added to (new
 * fields, lists appended to). */
function holds(mine: unknown, theirs: unknown): boolean {
  if (mine === theirs) return true;
  if (
    !mine ||
    !theirs ||
    typeof mine !== "object" ||
    typeof theirs !== "object" ||
    Array.isArray(mine) !== Array.isArray(theirs)
  )
    return false;
  return Object.entries(theirs).every(([key, value]) =>
    holds((mine as Record<string, unknown>)[key], value),
  );
}

const WRITTEN_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
/** The latest date written anywhere in a row; 0 when it has none. */
function latestTime(value: unknown, key = ""): number {
  if (typeof value === "string")
    return WRITTEN_AT.test(value) ? Date.parse(value) || 0 : 0;
  if (typeof value === "number")
    return /(^at|At|^time)$/.test(key) && value > 1e12 ? value : 0;
  if (!value || typeof value !== "object") return 0;
  let latest = 0;
  for (const [name, item] of Object.entries(value))
    latest = Math.max(latest, latestTime(item, name));
  return latest;
}

/** How far a class or deck row has got, by its `state` and class time. */
const STATE_RANK: Record<string, number> = {
  failed: 1,
  ready: 2,
  finished: 3,
};
function progress(row: unknown): [number, number, number] {
  const { state, elapsedMs } = (row ?? {}) as Record<string, unknown>;
  return [
    STATE_RANK[String(state)] ?? 0,
    Number(elapsedMs) || 0,
    // A class being replaced rides along (`replaces`); it is not progress.
    JSON.stringify(row, (key, value) =>
      key === "replaces" ? undefined : value,
    )?.length ?? 0,
  ];
}

/** What a row holds: lessons are stored sealed (lesson-store.ts). */
function opened(row: unknown): unknown {
  if (typeof row !== "string") return row;
  try {
    const payload = openEnvelope(row);
    return payload === undefined ? row : JSON.parse(payload);
  } catch {
    return row;
  }
}
const attempts = (row: unknown) =>
  Number((row as { attempt?: unknown } | null)?.attempt) || 0;

/** Whether this browser's version of a row is the one to keep over the disk's:
 * it is a later attempt, holds all of it, is dated later, or has got further. A
 * full tie goes to this browser, the one in use. */
function furtherAlong(ownRow: unknown, diskRow: unknown) {
  const mine = opened(ownRow),
    theirs = opened(diskRow);
  const retried = attempts(mine) - attempts(theirs);
  if (retried) return retried > 0;
  if (holds(mine, theirs)) return true;
  if (holds(theirs, mine)) return false;
  const dated = latestTime(mine) - latestTime(theirs);
  if (dated) return dated > 0;
  const a = progress(mine),
    b = progress(theirs);
  const differs = a.findIndex((value, i) => value !== b[i]);
  return differs < 0 || a[differs] > b[differs];
}

const rowId = (store: string, key: unknown) => JSON.stringify([store, key]);

/**
 * `local`, with the rows of `disk` it must not drop. With nothing noted about
 * that disk copy, those are the rows this browser lacks or holds a version of
 * not as far along. With the rows noted in `only`, they are the ones among them
 * this browser has not changed since. `kept` notes the rows taken from the
 * disk, `adds` says the disk copy lacks something this browser has, `passed`
 * that a row of this browser's gave way to the disk's, and `supersedes` that a
 * changed row replaces a noted one.
 */
function merge(
  local: DatabaseSnapshot,
  disk: DatabaseSnapshot,
  only?: Readonly<Record<string, string>>,
) {
  const kept: Record<string, string> = {};
  let adds = local.version > disk.version,
    passed = false,
    supersedes = false;
  const stores = new Map(local.stores.map((store) => [store.name, store]));
  for (const store of disk.stores) {
    const mine = stores.get(store.name);
    const entries = new Map(
      mine?.entries.map((entry) => [JSON.stringify(entry[0]), entry]),
    );
    const onDisk = new Set<string>();
    for (const [key, theirs] of store.entries) {
      const id = JSON.stringify(key);
      onDisk.add(id);
      const own = entries.get(id);
      const text = own && JSON.stringify(own[1]);
      if (text === JSON.stringify(theirs)) continue;
      const row = rowId(store.name, key);
      // A row not noted is this browser's own, to change or delete.
      if (only && only[row] === undefined) continue;
      if (
        own &&
        (only ? digest(text!) !== only[row] : furtherAlong(own[1], theirs))
      ) {
        adds = true;
        supersedes ||= !!only;
        continue;
      }
      if (own) passed = true;
      entries.set(id, [key, theirs]);
      kept[row] = text ? digest(text) : (only?.[row] ?? "");
    }
    adds ||= !!mine?.entries.some(([key]) => !onDisk.has(JSON.stringify(key)));
    if (mine || entries.size)
      stores.set(store.name, {
        ...(mine ?? store),
        entries: [...entries.values()],
      });
  }
  return {
    snapshot: { ...local, stores: [...stores.values()] },
    kept,
    adds,
    passed,
    supersedes,
  };
}

/**
 * Sends one database to disk without replacing work this browser never had.
 * False when the write should be tried again.
 */
async function syncDatabase(
  vault: VaultTransport,
  memory: DatabaseMemory,
  name: string,
  data: string,
) {
  const known = await memory.read(name);
  const hash = digest(data);
  const serial = Date.now() * 1000;
  const write = async (
    how: Pick<VaultWrite, "base" | "force">,
    body = data,
    kept: Record<string, string> = {},
  ) => {
    const noted = (rows: Record<string, string>) =>
      Object.keys(rows).length ? { kept: rows } : {};
    // Noted first: the answer may be lost. Either copy may then be on disk.
    const either = { ...known?.kept, ...kept };
    await memory.write(name, {
      // A base is the disk copy this one was found to follow.
      serial: how.base || known?.serial || 0,
      hash: known?.hash ?? "",
      sent: serial,
      ...noted(either),
    });
    const result = await vault.put(vaultName(name), {
      serial,
      data: body,
      ...how,
    });
    if (result === "ok")
      await memory.write(name, { serial, hash, ...noted(kept) });
    return result === "ok";
  };
  let stored;
  try {
    stored = await vault.get(vaultName(name));
  } catch (error) {
    // Forced, so the vault files the damaged file before replacing it.
    if (error instanceof DamagedVaultCopy) return write({ force: true });
    throw error;
  }
  if (!stored) return write({ base: 0 });
  if (stored.data === data) {
    await memory.write(name, { serial: stored.serial, hash });
    return true;
  }
  const mine =
    !!known && (stored.serial === known.serial || stored.serial === known.sent);
  // Unchanged here since it was last synced, with no write left unanswered.
  if (known?.hash === hash && (!mine || known.sent === undefined)) return true;
  let disk: unknown;
  try {
    disk = JSON.parse(stored.data);
  } catch {}
  // Forced, so the vault keeps the copy it replaces.
  if (!validSnapshot(disk, name)) return write({ force: true });
  const local = JSON.parse(data) as DatabaseSnapshot;
  // Opened before the app upgraded it: filed in history (an older base than any
  // stored copy is never made current) until it has been.
  if (!mine && local.version < disk.version) {
    await vault.put(vaultName(name), { serial, data, base: 0 });
    studyEvent("database-backup-conflict", { name });
    return true;
  }
  const merged = merge(local, disk, mine ? (known.kept ?? {}) : undefined);
  const body = JSON.stringify(merged.snapshot);
  // Forced when another browser's row is replaced, so the vault keeps the copy.
  if (mine)
    return write(
      { base: stored.serial, force: merged.supersedes },
      body,
      merged.kept,
    );
  // A row here gave way to the disk's: this browser's copy is filed first.
  if (merged.passed) {
    await vault.put(vaultName(name), { serial: serial - 1, data, base: 0 });
    studyEvent("database-backup-conflict", { name });
  }
  if (merged.adds) return write({ force: true }, body, merged.kept);
  // Nothing to add: from here on this browser follows that disk copy.
  await memory.write(name, {
    serial: stored.serial,
    hash,
    ...(Object.keys(merged.kept).length ? { kept: merged.kept } : {}),
  });
  return true;
}

/**
 * Put back, from disk, any of the databases this browser lacks or holds
 * empty. Run before the app opens them. Returns the names restored.
 */
export async function restoreDatabases(
  vault: VaultTransport,
  idb: IDBFactory = indexedDB,
  names: readonly string[] = VAULTED_DATABASES,
  memory: DatabaseMemory = durableMemory,
) {
  const restored: string[] = [];
  await Promise.all(
    names.map(async (name) => {
      try {
        const local = await snapshotDatabase(name, idb);
        if (!isEmpty(local)) return;
        // Whatever was synced is no longer in this browser.
        await memory.write(name, undefined);
        const stored = await vault.get(vaultName(name));
        if (!stored) return;
        const snapshot: unknown = JSON.parse(stored.data);
        if (!validSnapshot(snapshot, name) || isEmpty(snapshot)) return;
        // An empty database at a newer version came from a newer build; the
        // app upgrades an older snapshot itself once it is put back.
        if (local && local.version > snapshot.version) return;
        if (local) await deleteDatabase(idb, name);
        await writeSnapshot(idb, snapshot);
        await memory.write(name, {
          serial: stored.serial,
          hash: digest(stored.data),
        });
        restored.push(name);
        studyEvent("database-restored-from-disk", { name });
      } catch (error) {
        studyEvent("database-restore-failed", {
          name,
          error: briefError(error),
        });
      }
    }),
  );
  return restored;
}

/**
 * Copy the databases to disk now and then: once at start, every
 * `everyMs` while the page is open, and when it is hidden. An unchanged or
 * empty database is not sent again.
 */
export function backUpDatabases(
  vault: VaultTransport,
  {
    idb = indexedDB,
    names = VAULTED_DATABASES,
    everyMs = 3 * 60_000,
    memory = durableMemory,
  }: {
    idb?: IDBFactory;
    names?: readonly string[];
    everyMs?: number;
    memory?: DatabaseMemory;
  } = {},
) {
  const sent = new Map<string, string>();
  let running: Promise<void> | undefined;
  let failing = false;
  async function once() {
    for (const name of names) {
      try {
        const snapshot = await snapshotDatabase(name, idb);
        // An empty database is never sent: it would replace a full copy
        // on disk with nothing.
        if (isEmpty(snapshot)) continue;
        const data = JSON.stringify(snapshot);
        if (sent.get(name) === data) continue;
        if (await syncDatabase(vault, memory, name, data)) sent.set(name, data);
        if (failing) studyEvent("database-backup-restored", {});
        failing = false;
      } catch (error) {
        if (!failing)
          studyEvent("database-backup-failed", {
            name,
            error: briefError(error),
          });
        failing = true;
      }
    }
  }
  const run = () => {
    running ??= once().finally(() => (running = undefined));
    return running;
  };
  void run();
  const timer = setInterval(() => void run(), everyMs);
  const onHide = () => {
    if (document.visibilityState === "hidden") void run();
  };
  document.addEventListener("visibilitychange", onHide);
  return {
    run,
    stop() {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
    },
  };
}
