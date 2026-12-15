import assert from "node:assert/strict";
import test from "node:test";
import { CLASSROOM_DB, createClassroomStore } from "../src/classroom-store";
import type { LiveClassRecord, LivePlan } from "../src/live-types";
import { fakeLessonIdb } from "./helpers/fake-lesson-idb";

const PLAN = {
  v: 1,
  title: "Sliding windows",
  summary: "One idea.",
  minutes: 8,
  methods: ["worked-example"],
  points: [
    {
      id: "p1",
      goal: "Say what a window is",
      facts: ["A window is a contiguous run."],
      exhibits: ["x1"],
      check: "c1",
    },
    {
      id: "p2",
      goal: "Slide it",
      facts: ["Sliding drops one item and adds one."],
      exhibits: ["x1"],
    },
  ],
  exhibits: [
    { id: "x1", block: { kind: "code", language: "python", code: "x = 1" } },
  ],
  checks: [{ id: "c1", kind: "short", prompt: "What is a window?" }],
} as unknown as LivePlan;

const PY = {
  track: "PY",
  id: "windows",
  name: "Sliding windows",
  depth: 2,
  objectives: [{ id: "o1", description: "Explain a window" }],
};
const QUICK = {
  track: "OO",
  id: "q1abcdefg",
  name: "How spring water companies work",
  depth: 1,
  objectives: [],
};

const live = (over: Record<string, unknown> = {}): LiveClassRecord =>
  ({
    v: 1,
    key: "PY:windows",
    topic: PY,
    title: "Sliding windows",
    state: "ready",
    requestId: "class-plan-1",
    plan: structuredClone(PLAN),
    createdAt: "2026-12-09T10:00:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
    ...over,
  }) as LiveClassRecord;

function setup() {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({ factory: () => fake.factory });
  return { store, sessions: () => fake.rows(CLASSROOM_DB, "sessions")! };
}

test("a quick lesson and a curriculum class are told apart and mapped", async () => {
  const h = setup();
  await h.store.saveLiveClass(live());
  await h.store.saveLiveClass(
    live({
      key: "OO:q1abcdefg",
      topic: QUICK,
      title: "Spring water",
      quick: { request: "spring water", known: "Nothing yet" },
    }),
  );
  const cards = await h.store.listLessonCards();
  const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
  assert.deepEqual(byKey["PY:windows"], {
    key: "PY:windows",
    topicKey: "PY:windows",
    kind: "curriculum",
    title: "Sliding windows",
    trackName: "Python",
    status: "ready",
    covered: 0,
    points: 2,
    at: "2026-12-09T10:00:00.000Z",
  });
  assert.deepEqual(byKey["OO:q1abcdefg"], {
    key: "OO:q1abcdefg",
    topicKey: "OO:q1abcdefg",
    kind: "quick",
    title: "Spring water",
    status: "ready",
    covered: 0,
    points: 2,
    at: "2026-12-09T10:00:00.000Z",
  });
});

test("the quick field survives a round trip and a record without it is unchanged", async () => {
  const h = setup();
  const asked = { request: "spring water", known: "Nothing yet" };
  await h.store.saveLiveClass(
    live({ key: "OO:q1abcdefg", topic: QUICK, quick: asked }),
  );
  await h.store.saveLiveClass(live());
  assert.deepEqual((await h.store.loadLiveClass("OO:q1abcdefg"))?.quick, asked);
  const plain = await h.store.loadLiveClass("PY:windows");
  assert.equal(plain && "quick" in plain, false);
  // A malformed quick field makes the row unsound, so it is left out.
  h.sessions().set("OO:bad", { ...live(), key: "OO:bad", quick: 3 });
  assert.equal(await h.store.loadLiveClass("OO:bad"), undefined);
});

test("status: paused, ready, finished and preparing", async () => {
  const h = setup();
  await h.store.saveLiveClass(live({ key: "PY:a" }));
  await h.store.saveLiveClass(
    live({
      key: "PY:b",
      startedAt: "2026-12-09T11:00:00.000Z",
      covered: ["p1"],
      elapsedMs: 5 * 60_000 + 20_000,
    }),
  );
  await h.store.saveLiveClass(
    live({
      key: "PY:c",
      state: "finished",
      startedAt: "2026-12-09T11:00:00.000Z",
      finishedAt: "2026-12-09T12:00:00.000Z",
      covered: ["p1", "p2"],
      elapsedMs: 600_000,
    }),
  );
  await h.store.saveLiveClass(
    live({ key: "PY:d", state: "preparing", plan: undefined }),
  );
  await h.store.saveLiveClass(
    live({
      key: "PY:e",
      state: "preparing",
      plan: undefined,
      replaces: live({
        key: "PY:e",
        startedAt: "2026-12-09T09:00:00.000Z",
        elapsedMs: 120_000,
      }),
    }),
  );
  await h.store.saveLiveClass(
    live({ key: "PY:f", state: "failed", plan: undefined, error: "No." }),
  );
  const cards = await h.store.listLessonCards();
  const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
  assert.equal(byKey["PY:f"], undefined);
  assert.equal(byKey["PY:a"].status, "ready");
  assert.equal(byKey["PY:a"].minutesIn, undefined);
  assert.equal(byKey["PY:b"].status, "paused");
  assert.equal(byKey["PY:b"].covered, 1);
  assert.equal(byKey["PY:b"].minutesIn, 5);
  assert.equal(byKey["PY:c"].status, "finished");
  assert.equal(byKey["PY:c"].at, "2026-12-09T12:00:00.000Z");
  assert.equal(byKey["PY:c"].minutesIn, 10);
  assert.equal(byKey["PY:d"].status, "preparing");
  assert.equal(byKey["PY:d"].points, 0);
  // A preparation that replaces a class shows as that class.
  assert.equal(byKey["PY:e"].status, "paused");
  assert.equal(byKey["PY:e"].minutesIn, 2);
});

test("a row without elapsedMs goes by its last log line", async () => {
  const h = setup();
  await h.store.saveLiveClass(
    live({
      startedAt: "2026-12-09T11:00:00.000Z",
      log: [
        { t: 0, role: "tutor", text: "Hello." },
        { t: 3 * 60_000, role: "learner", text: "ok" },
      ],
    }),
  );
  const [card] = await h.store.listLessonCards();
  assert.equal(card.status, "paused");
  assert.equal(card.minutesIn, 3);
});

test("lecture numbers show only on a topic with more than one class", async () => {
  const h = setup();
  await h.store.saveLiveClass(live({ key: "PY:one" }));
  await h.store.saveLiveClass(live({ key: "PY:two" }));
  await h.store.saveLiveClass(
    live({ key: "PY:two#L2", createdAt: "2026-12-10T10:00:00.000Z" }),
  );
  const cards = await h.store.listLessonCards();
  const byKey = Object.fromEntries(cards.map((c) => [c.key, c]));
  assert.equal("lecture" in byKey["PY:one"], false);
  assert.equal(byKey["PY:two"].lecture, 1);
  assert.equal(byKey["PY:two#L2"].lecture, 2);
});

test("cards come newest activity first and unsound rows are skipped", async () => {
  const h = setup();
  await h.store.saveLiveClass(
    live({ key: "PY:old", createdAt: "2026-12-01T10:00:00.000Z" }),
  );
  await h.store.saveLiveClass(
    live({
      key: "PY:mid",
      state: "finished",
      startedAt: "2026-12-05T10:00:00.000Z",
      finishedAt: "2026-12-06T10:00:00.000Z",
    }),
  );
  await h.store.saveLiveClass(
    live({ key: "PY:new", createdAt: "2026-12-09T10:00:00.000Z" }),
  );
  h.sessions().set("PY:junk", { v: 1, key: "PY:junk" });
  const cards = await h.store.listLessonCards();
  assert.deepEqual(
    cards.map((c) => c.key),
    ["PY:new", "PY:mid", "PY:old"],
  );
});
