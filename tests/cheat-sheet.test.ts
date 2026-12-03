import assert from "node:assert/strict";
import test from "node:test";
import { cheatSheetHtml } from "../src/cheat-sheet-view";
import {
  cheatSheetPayload,
  createCheatSheets,
  sheetKey,
} from "../src/cheat-sheet";
import { createClassroomStore } from "../src/classroom-store";
import type { ClassroomTopic, SheetRecord } from "../src/classroom-types";
import { fakeLessonIdb } from "./helpers/fake-lesson-idb";

const topic: ClassroomTopic = {
  track: "PY",
  id: "T05",
  name: "Lists",
  depth: 1,
  objectives: [{ id: "PY:T05.1", description: "Loop a list" }],
};
const sheet = {
  title: "Lists",
  keyIdeas: ["Index from zero"],
  patterns: [],
  mistakes: [],
};

function setup(reply?: (payload: any) => unknown) {
  const rows = new Map<string, SheetRecord>();
  const sent: any[] = [];
  const sheets = createCheatSheets({
    request: (async (_op: string, payload: any) => {
      sent.push(payload);
      return reply ? reply(payload) : { requestId: payload.requestId, sheet };
    }) as any,
    store: {
      sheet: async (key) => rows.get(key),
      putSheet: async (record) => void rows.set(record.key, record),
    },
    capabilities: () => ["cheat-sheet"],
    curriculum: () => "CURRICULUM",
    log: () => {},
  });
  return { sheets, sent, rows };
}

test("ensure requests once per key, stores the sheet and then reads it back", async () => {
  const { sheets, sent, rows } = setup();
  const [a, b] = await Promise.all([
    sheets.ensure(topic),
    sheets.ensure(topic),
  ]);
  assert.deepEqual(a, sheet);
  assert.deepEqual(b, sheet);
  assert.equal(sent.length, 1);
  assert.deepEqual(rows.get("PY:T05")?.sheet, sheet);
  assert.deepEqual(await sheets.ensure(topic), sheet);
  assert.equal(sent.length, 1);
  assert.deepEqual(await sheets.get("PY:T05"), sheet);
  await sheets.refresh(topic);
  assert.equal(sent.length, 2);
});

test("a reply for another request or a bad sheet is not stored", async () => {
  const wrong = setup(() => ({ requestId: "nope", sheet }));
  assert.equal(await wrong.sheets.ensure(topic), undefined);
  assert.equal(wrong.rows.size, 0);
  const bad = setup((p) => ({ requestId: p.requestId, sheet: { title: "" } }));
  assert.equal(await bad.sheets.ensure(topic), undefined);
  assert.equal(bad.rows.size, 0);
});

test("milestone sheets have their own key and send the milestone topics", async () => {
  const milestone = { topics: [topic] };
  assert.notEqual(sheetKey(topic, milestone), sheetKey(topic));
  const { sheets, sent } = setup();
  await sheets.ensure(topic, undefined, milestone);
  assert.deepEqual(sent[0].milestone.topics[0].id, "T05");
  assert.equal("attemptRecord" in sent[0], false);
});

test("the payload caps each attempt-record list at 8 points", () => {
  const point = (i: number) => ({
    objectiveId: "PY:T05.1",
    depth: 1,
    facet: `f${i}`,
    text: "t",
    seen: 1,
  });
  const many = Array.from({ length: 12 }, (_, i) => point(i));
  const payload = cheatSheetPayload("r", topic, "c", {
    topic: "PY:T05",
    updatedAt: "x",
    solid: many,
    improving: many,
    stuck: many,
  });
  assert.equal(payload.attemptRecord?.stuck.length, 8);
  assert.equal(payload.attemptRecord?.solid.length, 8);
});

test("cheatSheetHtml escapes every string, code included", () => {
  const evil = `<img src=x onerror=alert(1)>`;
  const html = cheatSheetHtml({
    title: evil,
    keyIdeas: [evil],
    patterns: [{ name: evil, whenToUse: evil, sketch: `</code>${evil}` }],
    mistakes: [{ was: evil, rule: evil }],
    compare: [{ a: evil, b: evil, howToTell: evil }],
  });
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("</code><img"), false);
  assert.match(html, /<pre><code>&lt;\/code&gt;&lt;img src=x/);
  assert.equal((html.match(/&lt;img/g) ?? []).length, 10);
});

test("a 49-topic milestone key fits the store key limit and round-trips", async () => {
  const topics: ClassroomTopic[] = Array.from({ length: 49 }, (_, i) => ({
    ...topic,
    id: `T${String(i + 1).padStart(2, "0")}`,
  }));
  const milestone = { topics };
  const key = sheetKey(topics[0], milestone);
  assert.ok(key.length <= 120, `key is ${key.length} characters`);
  assert.equal(key, "milestone:PY:T01:49");
  assert.notEqual(key, sheetKey(topics[0], { topics: topics.slice(0, 3) }));

  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    now: () => "2026-12-01T10:00:00.000Z",
  });
  const sent: any[] = [];
  const sheets = createCheatSheets({
    request: (async (_op: string, payload: any) => {
      sent.push(payload);
      return { requestId: payload.requestId, sheet };
    }) as any,
    store,
    capabilities: () => ["cheat-sheet"],
    curriculum: () => "CURRICULUM",
    log: () => {},
  });
  assert.deepEqual(await sheets.ensure(topics[0], undefined, milestone), sheet);
  const stored = await store.sheet(key);
  assert.deepEqual(stored?.sheet, sheet);
  assert.deepEqual(await sheets.ensure(topics[0], undefined, milestone), sheet);
  assert.equal(sent.length, 1);
});

test("a sheet with one mistake per attempt point is stored, and a stray compare is dropped", async () => {
  const record = {
    topic: "PY:T05",
    updatedAt: "2026-12-02T00:00:00.000Z",
    solid: [],
    improving: [],
    stuck: [
      {
        objectiveId: "PY:T05.1",
        depth: 1,
        facet: "core",
        text: "Loop",
        seen: 2,
      },
    ],
  };
  const withMistake = {
    ...sheet,
    mistakes: [{ was: "you used to index", rule: "the rule is iterate" }],
    compare: [],
  };
  const { sheets, rows } = setup((p) => ({
    requestId: p.requestId,
    sheet: withMistake,
  }));
  const got = await sheets.ensure(topic, record);
  assert.equal(got?.mistakes.length, 1);
  assert.equal("compare" in (got ?? {}), false);
  assert.equal(rows.get("PY:T05")?.sheet.mistakes.length, 1);
});
