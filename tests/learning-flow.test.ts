import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import { buildAttemptRecord } from "../src/attempt-record";
import {
  contractTopicKey,
  createTopicClasses,
  failedAfterClass,
  homeClassDue,
  homeLectureDue,
  laterClassDue,
  latestClass,
  latestFailureAt,
  liveSeriesStatus,
  nextLessonDecision,
  readFailureCode,
  readTopicClass,
  startNextStep,
  startNextUnread,
  type LiveSeriesStatus,
  type TopicClass,
} from "../src/learning-flow";
import { lectureKey, seriesState } from "../src/live-series";
import type { LiveClassRecord } from "../src/live-types";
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

test("the failure that sends the learner to a lesson also marks the class before it as not having worked", async () => {
  const { r, l, id, c } = await setup();
  const key = contractTopicKey(c);
  assert.equal(latestFailureAt(l, key), undefined);
  assert.equal(failedAfterClass(undefined, { createdAt: "x" }), false);
  // An attempt that did not pass, with no assisted or contradicted evidence
  // (only unknown points, or only some facets shown independently).
  l.attempts.push(failedAttempt(c, "2026-10-22T12:00:00Z"));
  assert.notEqual(l.cells[id].states[0], "P");
  const finished = {
    createdAt: "2026-10-21T09:00:00Z",
    finishedAt: "2026-10-22T09:00:00Z",
  };
  assert.equal(
    nextLessonDecision(r, l, c, finished, { level: 1 }, true),
    "lesson",
  );
  // The attempt record alone names no failure for it...
  assert.equal(buildAttemptRecord(r, l, key)?.lastFailureAt, undefined);
  // ...so the classroom is given the flow's own failure time.
  const failure = latestFailureAt(l, key);
  assert.equal(failure, Date.parse("2026-10-22T12:00:00Z"));
  assert.equal(failedAfterClass(failure, finished), true);
  // A class written after the failure and not finished yet is kept...
  assert.equal(
    failedAfterClass(failure, { createdAt: "2026-10-22T12:30:00Z" }),
    false,
  );
  // ...and one finished after it leads to the question, as the flow says.
  const later = { ...finished, finishedAt: "2026-10-22T13:00:00Z" };
  assert.equal(failedAfterClass(failure, later), false);
  assert.equal(nextLessonDecision(r, l, c, later, { level: 1 }, true), "test");
  // A passed cell is no failure for either.
  l.cells[id].states[0] = "P";
  assert.equal(latestFailureAt(l, key), undefined);
});

const lecture = (
  n: number,
  state: LiveClassRecord["state"],
  finishedAt?: string,
  lastPart?: boolean,
) =>
  ({
    key: lectureKey("PY:T05", n),
    state,
    ...(finishedAt ? { finishedAt } : {}),
    plan: {
      v: 1,
      title: `Class ${n}`,
      points: [],
      exhibits: [],
      checks: [],
      ...(lastPart === undefined ? {} : { lastPart }),
    },
  }) as unknown as LiveClassRecord;

test("a live class's lectures read as one status: taught only after the last lecture", () => {
  const status = (rows: LiveClassRecord[]) =>
    liveSeriesStatus(seriesState("PY:T05", rows));
  // Nothing stored: not taught, nothing due.
  assert.deepEqual(status([]), { done: false });
  // Lecture 1 being prepared or under way.
  assert.deepEqual(status([lecture(1, "ready")]), {
    done: false,
    nextLecture: 1,
  });
  // Lecture 1 finished with more to follow: lecture 2 is due.
  assert.deepEqual(
    status([lecture(1, "finished", "2026-12-01T10:00:00Z", false)]),
    { done: false, nextLecture: 2, lastFinishedAt: "2026-12-01T10:00:00Z" },
  );
  // Lecture 2 open.
  assert.deepEqual(
    status([
      lecture(1, "finished", "2026-12-01T10:00:00Z", false),
      lecture(2, "preparing"),
    ]),
    { done: false, nextLecture: 2, lastFinishedAt: "2026-12-01T10:00:00Z" },
  );
  // The last lecture finished; a class stored before lectures existed (no
  // lastPart) is its topic's only lecture.
  assert.deepEqual(
    status([
      lecture(1, "finished", "2026-12-01T10:00:00Z", false),
      lecture(2, "finished", "2026-12-02T10:00:00Z", true),
    ]),
    { done: true, lastFinishedAt: "2026-12-02T10:00:00Z" },
  );
  assert.deepEqual(status([lecture(1, "finished", "2026-12-01T10:00:00Z")]), {
    done: true,
    lastFinishedAt: "2026-12-01T10:00:00Z",
  });
});

test("latestClass keeps the learner in class while a later lecture is due", () => {
  const deck = { finishedAt: "2026-12-01T09:00:00Z", title: "slides" };
  // Neither: nothing. Only a deck: the deck.
  assert.equal(latestClass(undefined, undefined), undefined);
  assert.equal(latestClass(deck, undefined), deck);
  // A live class with lecture 2 due, newer than the deck.
  const due: LiveSeriesStatus = {
    done: false,
    nextLecture: 2,
    lastFinishedAt: "2026-12-01T10:00:00Z",
  };
  assert.deepEqual(latestClass(deck, due), {
    lectureDue: 2,
    lastLectureAt: "2026-12-01T10:00:00Z",
  });
  assert.deepEqual(latestClass(undefined, due), {
    lectureDue: 2,
    lastLectureAt: "2026-12-01T10:00:00Z",
  });
  // A slide class finished after the lecture (the live class could not go
  // on): the slide class counts, as before.
  const later = { finishedAt: "2026-12-01T11:00:00Z" };
  assert.equal(latestClass(later, due), later);
  // The last lecture finished: it counts as a finished class.
  assert.deepEqual(
    latestClass(deck, { done: true, lastFinishedAt: "2026-12-02T10:00:00Z" }),
    { finishedAt: "2026-12-02T10:00:00Z" },
  );
  // Lecture 1 under way and a finished deck: the deck (as before).
  assert.equal(latestClass(deck, { done: false, nextLecture: 1 }), deck);
  // One stored class, as callers passed it before lectures: lecture 1 with
  // more to follow is not a finished class; one without lastPart is.
  const first: (TopicClass & { key?: string }) | undefined = latestClass(
    undefined,
    lecture(1, "finished", "2026-12-01T10:00:00Z", false),
  );
  assert.equal(first?.lectureDue, 2);
  assert.equal(first?.lastLectureAt, "2026-12-01T10:00:00Z");
  assert.equal(first?.finishedAt, undefined);
  assert.equal(first?.key, "PY:T05");
  const second: TopicClass | undefined = latestClass(
    undefined,
    lecture(2, "finished", "2026-12-02T10:00:00Z", false),
  );
  assert.equal(second?.lectureDue, 3);
  const only = lecture(1, "finished", "2026-12-01T10:00:00Z");
  assert.equal(latestClass(undefined, only), only);
  const open = lecture(1, "ready");
  assert.equal(latestClass(undefined, open), open);
  assert.equal(latestClass(deck, open), deck);
});

test("a topic taught in lectures is tested only after its last lecture", async () => {
  const { r, l, c } = await setup();
  const decide = (live: LiveSeriesStatus) =>
    nextLessonDecision(
      r,
      l,
      c,
      latestClass(undefined, live),
      { level: 1 },
      true,
    );
  assert.equal(decide({ done: false, nextLecture: 1 }), "lesson");
  assert.equal(
    decide({
      done: false,
      nextLecture: 2,
      lastFinishedAt: "2026-10-22T10:00:00Z",
    }),
    "lesson",
  );
  assert.equal(
    decide({ done: true, lastFinishedAt: "2026-10-22T10:00:00Z" }),
    "test",
  );
  // The intake gate and reviews are unchanged.
  assert.equal(
    nextLessonDecision(r, l, c, { lectureDue: 2 }, undefined, false),
    "intake",
  );
  assert.equal(
    nextLessonDecision(
      r,
      l,
      { ...c, review: true },
      { lectureDue: 2 },
      undefined,
      true,
    ),
    "test",
  );
});

test("test-out never skips a later class that is due; before the first class it goes to the test as before", async () => {
  const { r, l, c } = await setup();
  const key = contractTopicKey(c);
  const midSeries = { lectureDue: 2, lastLectureAt: "2026-10-22T10:00:00Z" };
  // A learner rated level 3 after class 1: class 2 still comes first.
  assert.equal(
    nextLessonDecision(r, l, c, midSeries, { level: 3 }, true),
    "lesson",
  );
  assert.equal(
    nextLessonDecision(r, l, c, { lectureDue: 7 }, { level: 3 }, true),
    "lesson",
  );
  // A route that marks the topic test-first, mid-series: still the class.
  l.learningPath = {
    startedAt: "2026-12-01T00:00:00Z",
    completed: {},
    route: { order: [key], testFirst: [key], at: "2026-12-01T00:00:00Z" },
  };
  assert.equal(
    nextLessonDecision(r, l, c, midSeries, { level: 1 }, true),
    "lesson",
  );
  // Before class 1 is finished (none yet, or class 1 prepared and not
  // taken), test-out goes to the test as it always has.
  assert.equal(
    nextLessonDecision(r, l, c, undefined, { level: 1 }, true),
    "test",
  );
  assert.equal(
    nextLessonDecision(r, l, c, { lectureDue: 1 }, { level: 1 }, true),
    "test",
  );
  l.learningPath.route!.testFirst = [];
  assert.equal(
    nextLessonDecision(r, l, c, { lectureDue: 1 }, { level: 3 }, true),
    "test",
  );
  assert.equal(
    nextLessonDecision(r, l, c, { lectureDue: 1 }, { level: 1 }, true),
    "lesson",
  );
  // The last class finished: test-out or not, the test.
  assert.equal(
    nextLessonDecision(
      r,
      l,
      c,
      { finishedAt: "2026-10-23T10:00:00Z" },
      { level: 3 },
      true,
    ),
    "test",
  );
});

test("a failure after the last lecture means one more lecture, then the test", async () => {
  const { r, l, id, c } = await setup();
  const key = contractTopicKey(c);
  l.attempts.push(failedAttempt(c, "2026-10-22T12:00:00Z"));
  const failure = latestFailureAt(l, key);
  const rows = [
    lecture(1, "finished", "2026-10-21T10:00:00Z", false),
    lecture(2, "finished", "2026-10-22T10:00:00Z", true),
  ];
  const decide = (stored: LiveClassRecord[]) =>
    nextLessonDecision(
      r,
      l,
      c,
      latestClass(undefined, liveSeriesStatus(seriesState(key, stored))),
      { level: 1 },
      true,
    );
  // The last lecture came before the failure: a lesson, and the newest
  // lecture is the class that did not work (the classroom writes lecture 3).
  assert.equal(decide(rows), "lesson");
  assert.equal(failedAfterClass(failure, rows[1]), true);
  // Lecture 3, the re-teach, written after the failure and not taken yet.
  const reteach = { ...lecture(3, "ready"), createdAt: "2026-10-22T12:30:00Z" };
  assert.equal(decide([...rows, reteach]), "lesson");
  assert.equal(failedAfterClass(failure, reteach), false);
  // Lecture 3 said more follows: lecture 4 is still a lesson.
  const third = lecture(3, "finished", "2026-10-22T13:00:00Z", false);
  assert.equal(decide([...rows, third]), "lesson");
  // Its last lecture finished after the failure: the test.
  assert.equal(
    decide([...rows, lecture(3, "finished", "2026-10-22T13:00:00Z", true)]),
    "test",
  );
  assert.notEqual(l.cells[id].states[0], "P");
  // A milestone re-teach stays a lesson until a lecture closes the topic.
  const milestone = contract(id, false, 3);
  l.attempts.push(failedAttempt(milestone, "2026-10-22T12:00:00Z"));
  assert.equal(
    nextLessonDecision(
      r,
      l,
      milestone,
      latestClass(
        undefined,
        liveSeriesStatus(seriesState(key, [...rows, third])),
      ),
      undefined,
      true,
    ),
    "lesson",
  );
});

test("only a later class holds the questions back; Start next's step follows the decision", () => {
  assert.equal(laterClassDue(undefined), false);
  assert.equal(laterClassDue({ lectureDue: 1 }), false);
  assert.equal(laterClassDue({ finishedAt: "2026-10-22T10:00:00Z" }), false);
  assert.equal(laterClassDue({ lectureDue: 2 }), true);
  // With the classroom: the decision as it is.
  assert.equal(startNextStep("test", { lectureDue: 2 }, true), "question");
  assert.equal(startNextStep("intake", undefined, true), "intake");
  assert.equal(startNextStep("lesson", { lectureDue: 2 }, true), "class");
  assert.equal(startNextStep("lesson", undefined, true), "class");
  // Without it (Claude not connected): a first class falls back to the
  // question as before, a later one shows the "connect Claude" card.
  assert.equal(startNextStep("lesson", undefined, false), "question");
  assert.equal(startNextStep("lesson", { lectureDue: 1 }, false), "question");
  assert.equal(
    startNextStep("lesson", { lectureDue: 3, lastLectureAt: "x" }, false),
    "unavailable",
  );
  assert.equal(startNextStep("intake", { lectureDue: 2 }, false), "intake");
});

test("the home's class due comes from a topic's lecture status", () => {
  assert.equal(homeLectureDue("PY:T05", undefined), undefined);
  assert.equal(homeLectureDue("PY:T05", { done: false }), undefined);
  assert.equal(
    homeLectureDue("PY:T05", { done: true, lastFinishedAt: "x" }),
    undefined,
  );
  assert.deepEqual(
    homeLectureDue("PY:T05", {
      done: false,
      nextLecture: 3,
      lastFinishedAt: "x",
    }),
    { key: "PY:T05", n: 3 },
  );
});

// A slide class taken in place of a failed lecture 2 (the live class's
// "slide class" choice), finished after lecture 1.
const slideAfterFailedSecond = () => {
  const series = liveSeriesStatus(
    seriesState("PY:T05", [
      lecture(1, "finished", "2026-12-01T10:00:00Z", false),
      lecture(2, "failed"),
    ]),
  );
  const deck = { finishedAt: "2026-12-02T10:00:00Z" };
  return { series, deck };
};

test("a slide class finished after a failed lecture 2 gives Start next, the home and the hand-off one answer", async () => {
  const { r, l, c } = await setup();
  const { series, deck } = slideAfterFailedSecond();
  const read = await readTopicClass(
    async () => series,
    async () => deck,
  );
  assert.equal(read.ok, true);
  if (!read.ok) return;
  // Start next: the question.
  const decision = nextLessonDecision(r, l, c, read.cls, { level: 1 }, true);
  assert.equal(decision, "test");
  assert.equal(startNextStep(decision, read.cls, true), "question");
  // The scripted class's "Take the question now" reads the same class.
  const classes = createTopicClasses();
  classes.begin("PY:T05")(read.cls);
  assert.equal(laterClassDue(classes.get("PY:T05")), false);
  // The home no longer says "class 2".
  assert.equal(homeClassDue("PY:T05", read.cls), undefined);
  // Without the slide class, lecture 2 is still due everywhere.
  const bare = await readTopicClass(
    async () => series,
    async () => undefined,
  );
  assert.ok(bare.ok);
  if (!bare.ok) return;
  assert.equal(laterClassDue(bare.cls), true);
  assert.deepEqual(homeClassDue("PY:T05", bare.cls), { key: "PY:T05", n: 2 });
  assert.equal(
    nextLessonDecision(r, l, c, bare.cls, { level: 3 }, true),
    "lesson",
  );
});

test("a failed read of a topic's classes is reported with a code, never as no class", async () => {
  const failing = await readTopicClass(
    async () => {
      throw new TypeError("secret learner words");
    },
    async () => undefined,
  );
  assert.deepEqual(failing, { ok: false, code: "TypeError" });
  const deckFails = await readTopicClass(
    async () => undefined,
    async () => {
      throw new Error("x");
    },
  );
  assert.deepEqual(deckFails, { ok: false, code: "Error" });
  // The code is the error's name only when it is a plain word.
  assert.equal(readFailureCode("words"), "unknown");
  const odd = new Error("m");
  odd.name = "has spaces: and text";
  assert.equal(readFailureCode(odd), "unknown");
  assert.equal(readFailureCode(new RangeError("m")), "RangeError");
});

test("a test-out learner whose classes cannot be read is not sent to the question", async () => {
  const { r, l, c } = await setup();
  const decide =
    (level: number, note = true, contract = c, classroom = true) =>
    (deck: TopicClass | undefined) =>
      startNextStep(
        nextLessonDecision(r, l, contract, deck, { level }, note),
        deck,
        classroom,
      );
  // Level 3: the question could skip a later class, so nothing opens.
  assert.equal(startNextUnread(decide(3)), "unread");
  // Without the classroom: the question or the "connect" card, so nothing.
  assert.equal(startNextUnread(decide(1, true, c, false)), "unread");
  // Steps that hold whatever the classes are go on: the class (which reads
  // them again itself), the note, a review's question.
  assert.equal(startNextUnread(decide(1)), "class");
  assert.equal(startNextUnread(decide(3, false)), "intake");
  assert.equal(
    startNextUnread(decide(3, true, { ...c, review: true })),
    "question",
  );
  // A test-first route is test-out too.
  const key = contractTopicKey(c);
  l.learningPath = {
    startedAt: "2026-12-01T00:00:00Z",
    completed: {},
    route: { order: [key], testFirst: [key], at: "2026-12-01T00:00:00Z" },
  };
  assert.equal(startNextUnread(decide(1)), "unread");
});

test("a finish is known at once and an older read does not overwrite it", () => {
  const classes = createTopicClasses();
  const at = "2026-12-03T10:00:00Z";
  // Read before the last lecture: lecture 2 due.
  classes.begin("PY:T05")({ lectureDue: 2, lastLectureAt: "x" });
  assert.equal(laterClassDue(classes.get("PY:T05")), true);
  // A read starts, then the last lecture finishes before it returns.
  const stale = classes.begin("PY:T05");
  classes.finished("PY:T05", { n: 2, last: true }, at);
  assert.deepEqual(classes.get("PY:T05"), { finishedAt: at });
  assert.equal(stale({ lectureDue: 2, lastLectureAt: "x" }), false);
  assert.equal(laterClassDue(classes.get("PY:T05")), false);
  // A scripted class's finish teaches the topic in full.
  classes.finished("PY:T06", undefined, at);
  assert.deepEqual(classes.get("PY:T06"), { finishedAt: at });
  // An earlier lecture leaves the next one due.
  classes.finished("PY:T07", { n: 1, last: false }, at);
  assert.deepEqual(classes.get("PY:T07"), {
    lectureDue: 2,
    lastLectureAt: at,
  });
  assert.equal(laterClassDue(classes.get("PY:T07")), true);
  // A read started after the finish is kept.
  assert.equal(classes.begin("PY:T07")({ finishedAt: at }), true);
  assert.deepEqual(classes.get("PY:T07"), { finishedAt: at });
  assert.equal(classes.get("PY:T99"), undefined);
});

test("the home's class due follows the class the decision reads", () => {
  assert.equal(homeClassDue("PY:T05", undefined), undefined);
  assert.equal(homeClassDue("PY:T05", { finishedAt: "x" }), undefined);
  assert.deepEqual(homeClassDue("PY:T05", { lectureDue: 3 }), {
    key: "PY:T05",
    n: 3,
  });
});
