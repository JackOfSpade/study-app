/**
 * Disk copies of the databases that live beside the saved record: classes
 * and lectures (`study-classroom`), lessons (`study-lessons`) and drawing
 * pictures (`study-drawings`). Each is snapshotted whole, through the same
 * vault as the record (src/save-vault.ts), and restored only into a browser
 * whose copy is missing or empty, before the app opens it. A database with
 * anything in it is never overwritten from disk.
 */
import type { VaultTransport } from "./save-vault";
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

/**
 * Put back, from disk, any of the databases this browser lacks or holds
 * empty. Run before the app opens them. Returns the names restored.
 */
export async function restoreDatabases(
  vault: VaultTransport,
  idb: IDBFactory = indexedDB,
  names: readonly string[] = VAULTED_DATABASES,
) {
  const restored: string[] = [];
  await Promise.all(
    names.map(async (name) => {
      try {
        const local = await snapshotDatabase(name, idb);
        if (!isEmpty(local)) return;
        const stored = await vault.get(vaultName(name));
        if (!stored) return;
        const snapshot: unknown = JSON.parse(stored.data);
        if (!validSnapshot(snapshot, name) || isEmpty(snapshot)) return;
        // An empty database at a newer version came from a newer build; the
        // app upgrades an older snapshot itself once it is put back.
        if (local && local.version > snapshot.version) return;
        if (local) await deleteDatabase(idb, name);
        await writeSnapshot(idb, snapshot);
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
  }: { idb?: IDBFactory; names?: readonly string[]; everyMs?: number } = {},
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
        await vault.put(vaultName(name), {
          serial: Date.now() * 1000,
          data,
          force: true,
        });
        sent.set(name, data);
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
