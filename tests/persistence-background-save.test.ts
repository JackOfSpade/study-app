import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as settle } from "node:timers/promises";
import test from "node:test";
import type { Roadmap } from "../src/model";
import { decode, save } from "../src/persistence";
import { createRecord } from "./helpers/record";

const r: Roadmap = JSON.parse(readFileSync("public/curriculum.json", "utf8"));
test("a background checkpoint skips the local mirror, reaches IndexedDB and falls back if that fails", async () => {
  const puts: string[] = [],
    writes: IDBTransaction[] = [],
    values = new Map<string, string>();
  let setItemCalls = 0;
  const db = {
    transaction() {
      const tx = {} as IDBTransaction;
      Object.assign(tx, {
        objectStore() {
          return {
            put(value: string) {
              puts.push(value);
              writes.push(tx);
            },
          };
        },
      });
      return tx;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open() {
        const req = { result: db } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => req.onsuccess?.call(req, new Event("success")));
        return req;
      },
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        // The few-byte save-serial marker is not the megabyte mirror.
        if (key === "study-save-v1") setItemCalls++;
        values.set(key, value);
      },
    },
  });
  const g = createRecord(r);
  const durable = save(g, { background: true });
  await settle();
  assert.equal(setItemCalls, 0, "an autosave must not block on localStorage");
  assert.equal(writes.length, 1);
  assert.equal(decode(JSON.parse(puts[0]).data).id, g.id);
  writes[0].oncomplete?.call(writes[0], new Event("complete"));
  await durable;
  assert.equal(setItemCalls, 0);

  // An unchanged record is not written again; the next autosave has a change.
  await save(g, { background: true });
  assert.equal(writes.length, 1);
  Object.values(g.encounters)[0].workspace = "typed since";
  const failing = save(g, { background: true });
  await settle();
  writes[1].onabort?.call(writes[1], new Event("abort"));
  await failing;
  assert.equal(setItemCalls, 1, "a failed durable write still lands locally");

  const explicit = save(g);
  assert.equal(setItemCalls, 2, "explicit saves keep their synchronous mirror");
  await settle();
  writes[2].oncomplete?.call(writes[2], new Event("complete"));
  await explicit;
});
