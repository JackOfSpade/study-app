import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import { contractTopicKey, nextLessonDecision } from "../src/learning-flow";
import type { LearnerLedger, LearningAttempt } from "../src/learning-model";
import type { Contract, Roadmap } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const load = async () => parseRoadmapDocument(tsRoadmapText());
const contract = (id: string, review = false, depth = 1) =>
  ({ track: id.split(":")[0], objectiveIds: [id], depth, review }) as Contract;
const failedAttempt = (c: Contract, endedAt: string) =>
  ({
    id: `a-${endedAt}`,
    session: "s",
    encounter: "e",
    contract: c,
    status: "served",
    startedAt: endedAt,
    endedAt,
  }) as LearningAttempt;
const setup = async () => {
  const r: Roadmap = await load();
  const l: LearnerLedger = initialLearner(r);
  const id = Object.keys(l.cells).find((k) => k.startsWith("PY:T05."))!;
  return { r, l, id, c: contract(id) };
};

test("contractTopicKey names the first objective's topic", () => {
  assert.equal(contractTopicKey(contract("PY:T05.2")), "PY:T05");
  assert.equal(contractTopicKey(contract("TS:T12.1", false, 3)), "TS:T12");
});

test("no intake note asks for intake; reviews never do", async () => {
  const { r, l, c } = await setup();
  assert.equal(
    nextLessonDecision(r, l, c, undefined, undefined, false),
    "intake",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      { ...c, review: true },
      undefined,
      undefined,
      false,
    ),
    "test",
  );
});

test("a noted topic is taught, and tested out at level 3", async () => {
  const { r, l, c } = await setup();
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(r, l, c, undefined, undefined, true),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 3 }, true),
    "test",
  );
});

test("a finished class leads to the test", async () => {
  const { r, l, c } = await setup();
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-22T10:00:00Z" },
      { level: 1 },
      true,
    ),
    "test",
  );
  assert.equal(nextLessonDecision(r, l, c, {}, { level: 1 }, true), "lesson");
});

test("a failed attempt reteaches, until the class is finished after it", async () => {
  const { r, l, id, c } = await setup();
  l.attempts.push(failedAttempt(c, "2026-10-22T12:00:00Z"));
  assert.notEqual(l.cells[id].states[0], "P");
  // Test-out is gone once an attempt failed, and an earlier class does not count.
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 3 }, true),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-22T09:00:00Z" },
      { level: 1 },
      true,
    ),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-22T13:00:00Z" },
      { level: 1 },
      true,
    ),
    "test",
  );
  // A passed cell is no longer a failure.
  l.cells[id].states[0] = "P";
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 3 }, true),
    "test",
  );
});

test("a milestone problem is never an intake and starts as a test", async () => {
  const { r, l, id } = await setup();
  for (const depth of [3, 4]) {
    const c = contract(id, false, depth);
    assert.equal(
      nextLessonDecision(r, l, c, undefined, undefined, false),
      "test",
      `D${depth} without a note`,
    );
    assert.equal(
      nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
      "test",
      `D${depth} with a note`,
    );
  }
  // The same ledger still asks for intake at depth 2.
  assert.equal(
    nextLessonDecision(
      r,
      l,
      contract(id, false, 2),
      undefined,
      undefined,
      false,
    ),
    "intake",
  );
});

test("a milestone problem reteaches after a newer failure only", async () => {
  const { r, l, id } = await setup();
  const c = contract(id, false, 3);
  l.attempts.push(failedAttempt(c, "2026-10-22T12:00:00Z"));
  assert.notEqual(l.cells[id].states[2], "P");
  assert.equal(
    nextLessonDecision(r, l, c, undefined, undefined, false),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-22T09:00:00Z" },
      { level: 1 },
      true,
    ),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-22T13:00:00Z" },
      { level: 1 },
      true,
    ),
    "test",
  );
});

test("with a planned route a topic still starts with its note, and test-first topics then go straight to the test", async () => {
  const { r, l, c, id } = await setup();
  const key = contractTopicKey(c);
  l.learningPath = {
    startedAt: "2026-12-01T00:00:00Z",
    completed: {},
    route: { order: [key], testFirst: [key], at: "2026-12-01T00:00:00Z" },
  };
  assert.equal(
    nextLessonDecision(r, l, c, undefined, undefined, false),
    "intake",
  );
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
    "test",
  );
  l.learningPath.route!.testFirst = [];
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
    "lesson",
  );
  // A failed test since then means a lesson, even though the route says test.
  l.learningPath.route!.testFirst = [key];
  l.attempts.push(failedAttempt(contract(id), "2026-12-02T00:00:00Z"));
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
    "lesson",
  );
});
