import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { beforeEach, test } from "node:test";
// @ts-expect-error: the bridge's vault is plain JavaScript without declarations.
import { createSaveVault } from "../scripts/save-vault.mjs";
import {
  backUpDatabases,
  type DatabaseMemory,
  type DatabaseSync,
  restoreDatabases,
} from "../src/database-vault";
import { httpVault, type VaultTransport } from "../src/save-vault";
import { fakeIndexedDB } from "./helpers/fake-indexeddb";
import { openEnvelope, sealEnvelope } from "../src/hash";

Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  },
});

const NAME = "study-classroom";

/** One browser's classroom database: the calls snapshots and restores make,
 * over one store of rows keyed by `key`. */
function browser(...initial: Record<string, unknown>[]) {
  let rows: Map<string, unknown> | undefined;
  /** `key` is for a value that does not carry its own, as a sealed lesson. */
  const put = (row: unknown, key = (row as { key: string }).key) =>
    (rows ??= new Map()).set(key, row);
  for (const row of initial) put(row);
  const ok = (result: unknown) => {
    const request: any = { result };
    setTimeout(() => request.onsuccess?.());
    return request;
  };
  const db = {
    version: 7,
    objectStoreNames: ["sessions"],
    close() {},
    createObjectStore: () => ({ createIndex() {} }),
    transaction: () => {
      const tx: any = {
        objectStore: () => ({
          keyPath: "key",
          autoIncrement: false,
          indexNames: [],
          getAllKeys: () => ok([...rows!.keys()].sort()),
          getAll: () =>
            ok([...rows!.keys()].sort().map((key) => rows!.get(key))),
          put,
        }),
      };
      setTimeout(() => tx.oncomplete?.());
      return tx;
    },
  };
  const idb = {
    databases: async () => (rows ? [{ name: NAME }] : []),
    open() {
      const request: any = { result: db };
      setTimeout(() => {
        if (!rows) {
          rows = new Map();
          request.onupgradeneeded?.({ oldVersion: 0 });
        }
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase: () => {
      rows = undefined;
      return ok(undefined);
    },
  } as unknown as IDBFactory;
  const synced = new Map<string, DatabaseSync>();
  const memory: DatabaseMemory = {
    read: async (name) => synced.get(name),
    write: async (name, value) =>
      void (value ? synced.set(name, value) : synced.delete(name)),
  };
  return {
    idb,
    memory,
    synced,
    put,
    remove: (key: string) => rows!.delete(key),
    clear: () => (rows = undefined),
    keys: () => [...(rows?.keys() ?? [])].sort(),
  };
}
type Browser = ReturnType<typeof browser>;

/** The bridge's real vault, without the server. */
function diskVault() {
  const disk = createSaveVault({
    directory: join(mkdtempSync(join(tmpdir(), "study-db-vault-")), "saves"),
  });
  async function call(method: string, name: string, body?: unknown) {
    const req: any = Readable.from(
      body ? [Buffer.from(JSON.stringify(body))] : [],
    );
    req.method = method;
    req.url = `/api/vault/${name}`;
    req.headers = { "content-type": "application/json" };
    let status = 0,
      text = "";
    await disk.route(req, {
      writeHead: (s: number) => (status = s),
      end: (t: string) => (text = t),
    } as any);
    return { status, json: JSON.parse(text) };
  }
  const faults = { loseAnswer: false };
  const writes: { force?: boolean; base?: number }[] = [];
  /** The app's own client, answered by the bridge's route in place of fetch. */
  const http = httpVault("/api/vault", 4000, async (url, init) => {
    const answer = await call(
      init?.method ?? "GET",
      String(url).split("/").pop()!,
      init?.body ? JSON.parse(String(init.body)) : undefined,
    );
    return new Response(JSON.stringify(answer.json), { status: answer.status });
  });
  const transport: VaultTransport = {
    get: (name) => http.get(name),
    async put(name, entry) {
      writes.push(entry);
      const answer = await http.put(name, entry);
      if (faults.loseAnswer) throw Error("Synthetic lost answer");
      return answer;
    },
  };
  const rows = () =>
    JSON.parse(disk.read(`db-${NAME}`)!.data).stores[0].entries as [
      string,
      any,
    ][];
  return {
    disk,
    transport,
    writes,
    faults,
    keys: () =>
      rows()
        .map(([key]) => key)
        .sort(),
    row: (key: string) => rows().find(([k]) => k === key)?.[1],
    kinds: () =>
      disk
        .history(`db-${NAME}`)
        .map((h: { file: string }) => h.file.split("-").pop()),
  };
}
let vault = diskVault();
beforeEach(() => {
  vault = diskVault();
});

/** One page load: what main.ts does, then one backup. */
async function open(at: Browser) {
  const options = { idb: at.idb, names: [NAME] };
  const restored = await restoreDatabases(
    vault.transport,
    at.idb,
    [NAME],
    at.memory,
  );
  const backup = backUpDatabases(vault.transport, {
    ...options,
    memory: at.memory,
  });
  await backup.run();
  backup.stop();
  return restored;
}
const lesson = (key: string, ...log: string[]) => ({
  key,
  createdAt: "2026-12-10T10:00:00.000Z",
  log,
});
const old = lesson("PY:T01-old", "hello");
const today = {
  ...lesson("PY:T01-today", "new"),
  createdAt: "2026-12-13T10:00:00.000Z",
};

test("a stale browser never replaces the newer disk copy by opening the page", async () => {
  const newer = browser(old, today),
    stale = browser(old);
  await open(newer);
  const writes = vault.writes.length;
  assert.deepEqual(await open(stale), []);
  assert.equal(vault.writes.length, writes, "it has nothing to add");
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
  // What it does by itself afterwards is added; nothing is taken away.
  stale.put({
    ...lesson("PY:T02", "stale work"),
    createdAt: "2026-12-14T09:00:00.000Z",
  });
  await open(stale);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today", "PY:T02"]);
});

test("after another browser saved, both browsers' rows stay on disk", async () => {
  const a = browser(old),
    b = browser();
  await open(a);
  assert.deepEqual(await open(b), [NAME]);
  b.put(today);
  await open(b);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
  // A is unchanged since its sync: nothing is sent at all.
  const writes = vault.writes.length;
  await open(a);
  assert.equal(vault.writes.length, writes);
  // A's later work reaches the disk, again and again, beside B's.
  a.put(lesson("PY:T03", "mine"));
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today", "PY:T03"]);
  a.put(lesson("PY:T04", "more"));
  a.remove("PY:T03");
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today", "PY:T04"]);
});

test("changes and deletions from the browser that synced last reach the disk", async () => {
  const a = browser(old, today);
  await open(a);
  a.remove("PY:T01-old");
  a.put({ ...today, log: ["rewritten"] });
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-today"]);
  assert.deepEqual(vault.row("PY:T01-today").log, ["rewritten"]);
  assert.ok(vault.writes.every((write) => !write.force));
});

test("with nothing remembered, a browser holding all of the disk copy takes it over", async () => {
  // The disk copy as an earlier build left it: force-written, nothing noted.
  const before = browser(old, today);
  await open(before);
  const main = browser(
    { ...old, log: ["hello", "continued"] },
    today,
    lesson("PY:T02", "newest"),
  );
  await open(main);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today", "PY:T02"]);
  assert.ok(vault.kinds().includes("replaced.json"), "the earlier copy stays");
  // From then on it syncs like any other, deletions included.
  main.remove("PY:T02");
  await open(main);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
});

test("with nothing remembered, an older version of a row does not replace it", async () => {
  const newer = browser({ ...old, log: ["hello", "continued"] });
  await open(newer);
  await open(browser(old, today));
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
  assert.deepEqual(vault.row("PY:T01-old").log, ["hello", "continued"]);
  assert.ok(vault.kinds().includes("conflict.json"), "the older one is filed");
  // A later date on the row is what says a changed one is newer.
  await open(
    browser({
      ...old,
      log: ["shorter"],
      finishedAt: "2026-12-12T10:00:00.000Z",
    }),
  );
  assert.deepEqual(vault.row("PY:T01-old").log, ["shorter"]);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
});

/** A live class row as the classroom database holds one: its log lines carry
 * no date, and `state`, `shown` and `elapsedMs` change in place. */
const liveClass = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  state: "ready",
  createdAt: "2026-12-13T09:00:00.000Z",
  shown: ["e1"],
  log: [{ t: 1, text: "a" }],
  ...extra,
});

for (const [name, before, after] of [
  [
    "a line added and the figure swapped",
    liveClass("PY:T01"),
    liveClass("PY:T01", {
      shown: ["e2"],
      log: [
        { t: 1, text: "a" },
        { t: 2, text: "b" },
      ],
    }),
  ],
  [
    "a preparation that became ready",
    liveClass("PY:T01", { state: "preparing" }),
    liveClass("PY:T01"),
  ],
  [
    "a figure swapped and the class time moved on",
    liveClass("PY:T01", { elapsedMs: 1000, shown: ["a longer exhibit id"] }),
    liveClass("PY:T01", { elapsedMs: 2000 }),
  ],
] as const)
  test(`a disk copy from before anything was remembered does not end the backup: ${name}`, async () => {
    // As the earlier build left it, then changed here before the first sync.
    await open(browser(before));
    const main = browser(after);
    await open(main);
    assert.deepEqual(vault.row("PY:T01"), after);
    main.put(liveClass("PY:T02"));
    await open(main);
    main.put(liveClass("PY:T03"));
    await open(main);
    assert.deepEqual(vault.keys(), ["PY:T01", "PY:T02", "PY:T03"]);
    main.clear();
    assert.deepEqual(await open(main), [NAME]);
    assert.deepEqual(main.keys(), ["PY:T01", "PY:T02", "PY:T03"]);
  });

test("a row deleted before anything was remembered does not end the backup", async () => {
  await open(browser(liveClass("PY:T01"), liveClass("picture")));
  const main = browser(liveClass("PY:T01"));
  await open(main);
  main.put(liveClass("PY:T02"));
  await open(main);
  // The row only the disk had stays; this browser's own deletions go through.
  assert.deepEqual(vault.keys(), ["PY:T01", "PY:T02", "picture"]);
  main.remove("PY:T01");
  await open(main);
  assert.deepEqual(vault.keys(), ["PY:T02", "picture"]);
});

test("a row kept from the disk gives way once this browser changes its own version", async () => {
  const further = liveClass("PY:T01", { elapsedMs: 5000 });
  await open(browser(further));
  const main = browser(liveClass("PY:T01", { elapsedMs: 1000 }));
  await open(main);
  assert.equal(vault.row("PY:T01").elapsedMs, 5000);
  // Unrelated work here carries it over.
  main.put(liveClass("PY:T02"));
  await open(main);
  assert.equal(vault.row("PY:T01").elapsedMs, 5000);
  main.put(liveClass("PY:T01", { elapsedMs: 9000 }));
  await open(main);
  assert.equal(vault.row("PY:T01").elapsedMs, 9000);
  // And from then it is this browser's own row, to delete too.
  main.remove("PY:T01");
  await open(main);
  assert.deepEqual(vault.keys(), ["PY:T02"]);
});

test("work done on a row after it gave way to the disk's still reaches the disk", async () => {
  const theirs = liveClass("PY:T01", {
    createdAt: "2026-12-13T10:00:00.000Z",
    log: [],
  });
  await open(browser(theirs));
  const main = browser(liveClass("PY:T01"));
  await open(main);
  assert.deepEqual(vault.row("PY:T01"), theirs);
  // The class is taken further: still dated earlier than the disk's row.
  const taught = liveClass("PY:T01", {
    elapsedMs: 3_600_000,
    log: [
      { t: 1, text: "a" },
      { t: 2, text: "b" },
    ],
  });
  main.put(taught);
  await open(main);
  assert.deepEqual(vault.row("PY:T01"), taught);
  const filed = vault.disk
    .history(`db-${NAME}`)
    .filter((h: { file: string }) => h.file.endsWith("replaced.json"))
    .map((h: { file: string }) => readFileSync(h.file, "utf8"));
  assert.ok(
    filed.some((text: string) => text.includes("2026-12-13T10:00:00.000Z")),
    "the other browser's row is kept in history",
  );
  main.clear();
  await open(main);
  assert.deepEqual(main.keys(), ["PY:T01"]);
  assert.deepEqual(vault.row("PY:T01"), taught);
});

test("a retried lesson replaces the longer record of the attempt before", async () => {
  const sealed = (extra: Record<string, unknown>) =>
    sealEnvelope(
      JSON.stringify({
        key: "PY:T01/k",
        createdAt: "2026-12-10T09:00:00.000Z",
        ...extra,
      }),
    );
  const onDisk = () => JSON.parse(openEnvelope(vault.row("PY:T01/k"))!);
  const failed = browser();
  failed.put(
    sealed({ attempt: 1, state: "failed", error: "x".repeat(200) }),
    "PY:T01/k",
  );
  await open(failed);
  const main = browser();
  main.put(sealed({ attempt: 2, state: "pending" }), "PY:T01/k");
  await open(main);
  assert.equal(onDisk().attempt, 2);
  // And the older one, offered again, does not take its place.
  await open(failed);
  failed.put(lesson("PY:T02"));
  await open(failed);
  assert.equal(onDisk().attempt, 2);
});

test("a damaged file in the vault is replaced, and kept in history", async () => {
  const a = browser(old);
  await open(a);
  writeFileSync(
    join(vault.disk.directory, `db-${NAME}.json`),
    '{"serial":1,"data":"trunc',
  );
  a.put(today);
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today"]);
  assert.ok(vault.kinds().includes("damaged.json"));
});

test("a backup whose answer was lost does not lock this browser out", async () => {
  const a = browser(old);
  await open(a);
  a.put(today);
  vault.faults.loseAnswer = true;
  await open(a);
  vault.faults.loseAnswer = false;
  a.remove("PY:T01-old");
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-today"]);
});

test("a database that was cleared and not put back cannot drop rows from the disk copy", async () => {
  const a = browser(old, today);
  await open(a);
  a.clear();
  const unreachable: VaultTransport = {
    get: async () => {
      throw Error("Synthetic outage");
    },
    put: async () => "ok",
  };
  await restoreDatabases(unreachable, a.idb, [NAME], a.memory);
  a.put(lesson("PY:T09", "after the clear"));
  await open(a);
  assert.deepEqual(vault.keys(), ["PY:T01-old", "PY:T01-today", "PY:T09"]);
});

test("what was synced is remembered in the save database", async () => {
  const idb = fakeIndexedDB();
  idb.install();
  const a = browser(old);
  const backup = backUpDatabases(vault.transport, {
    idb: a.idb,
    names: [NAME],
  });
  await backup.run();
  backup.stop();
  const noted = JSON.parse(
    String(idb.get("study-durable-state", `study-vault-db-${NAME}`)),
  );
  assert.equal(noted.serial, vault.disk.read(`db-${NAME}`)!.serial);
});
