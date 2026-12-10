import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Roadmap } from "../src/model";
import { encode, load } from "../src/persistence";
import { studyEvent, watchStudyEvents } from "../src/study-events";
import { fakeIndexedDB, fakeLocalStorage } from "./helpers/fake-indexeddb";
import { createRecord } from "./helpers/record";

const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
// One test on purpose: the held events belong to the page's start, before the
// first listener, which a file can exercise only once.
test("what loading the save reports before diagnostics watch reaches the first listener, once", async () => {
  const idb = fakeIndexedDB(),
    local = fakeLocalStorage();
  idb.install();
  local.install();
  const g = createRecord(roadmap),
    stored = (serial: number) =>
      JSON.stringify({ format: 2, serial, data: encode(g) });
  // The earlier build's database cannot be read while a copy exists under the
  // new name: loading goes on and reports it, as the page does at start-up
  // before its diagnostics listener exists.
  idb.seed("dead-air-durable-state", { "dead-air-save-v1": stored(60) });
  idb.seed("study-durable-state", { "study-save-v1": stored(70) });
  idb.failures.open.add("dead-air-durable-state");
  assert.equal((await load())!.id, g.id);
  // More than is ever held; the oldest are kept.
  for (let n = 0; n < 40; n++) studyEvent("synthetic-early", { n });

  const first: [string, Record<string, unknown>][] = [];
  watchStudyEvents((type, data) => first.push([type, data]));
  assert.deepEqual(first[0], [
    "save-legacy-read-failed",
    { store: "legacy-durable", error: first[0][1].error },
  ]);
  assert.equal(first.length, 20);
  assert.deepEqual(first[1], ["synthetic-early", { n: 0 }]);
  studyEvent("synthetic-live", {});
  assert.equal(first.length, 21);

  // Nothing is held or replayed after the first listener.
  watchStudyEvents(undefined);
  studyEvent("synthetic-unwatched", {});
  const second: string[] = [];
  watchStudyEvents((type) => second.push(type));
  assert.deepEqual(second, []);
  studyEvent("synthetic-live", {});
  assert.deepEqual(second, ["synthetic-live"]);
  watchStudyEvents(undefined);
});

test("a listener that throws on a held event does not lose the rest", async () => {
  const { studyEvent: emit, watchStudyEvents: watch } = (await import(
    "../src/study-events?fresh=1" as string
  )) as typeof import("../src/study-events");
  emit("a", {});
  emit("b", {});
  const seen: string[] = [];
  watch((type) => {
    seen.push(type);
    if (type === "a") throw Error("synthetic");
  });
  assert.deepEqual(seen, ["a", "b"]);
  watch(undefined);
});
