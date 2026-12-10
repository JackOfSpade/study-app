// How main.ts wires a topic taught in lectures (src/live-series.ts): the
// route is planned only after a topic's last lecture, a topic with a lecture
// still to come keeps the learner in class, and the route planner reads every
// lecture through the classroom store.
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import { liveClassResultOf } from "../src/classroom-intake";
import type { ClassResult } from "../src/classroom-intake";
import { createClassroomStore } from "../src/classroom-store";
import type { ClassroomTopic } from "../src/classroom-types";
import {
  createTopicClasses,
  homeClassDue,
  homeLectureDue,
  laterClassDue,
  latestClass,
  readTopicClass,
  startNextStep,
  startNextUnread,
} from "../src/learning-flow";
import type { TopicClass } from "../src/learning-flow";
import { liveClassStatus } from "../src/live-class";
import { validateStoredPlan } from "../src/live-prepare";
import type { LiveClassRecord } from "../src/live-types";
import { createClassPlanGate, recentClasses } from "../src/path-planner";
import { lecturePlan } from "./class-plan-fixture";
import { fakeLessonIdb } from "./helpers/fake-lesson-idb";

const KEY = "PY:T05";
const TOPIC = {
  track: "PY",
  id: "T05",
  name: "Queues",
  depth: 1,
  objectives: [],
} as unknown as ClassroomTopic;

function lecture(n: number, last: boolean): LiveClassRecord {
  const plan = normalizeClassPlan(lecturePlan(n, last)).plan;
  return {
    v: 1,
    key: n === 1 ? KEY : `${KEY}#L${n}`,
    topic: TOPIC,
    title: plan.title,
    state: "finished",
    requestId: `r${n}`,
    plan,
    createdAt: `2026-12-0${n}T09:00:00.000Z`,
    startedAt: `2026-12-0${n}T10:00:00.000Z`,
    finishedAt: `2026-12-0${n}T10:30:00.000Z`,
    covered: ["p1"],
    checks: { c1: { verdict: "wrong", answer: "7", at: 3 } },
    shown: [],
    log: [],
  };
}

/** The class-plan gate as main.ts builds it, with the intake's profile
 * update standing in. */
function gate() {
  const planned: string[] = [];
  const profiles = new Map<string, string>();
  let quietSeen: boolean | undefined;
  const classPlan = createClassPlanGate({
    afterClass: async (
      key: string,
      _topic: ClassroomTopic,
      _result: ClassResult,
    ) => {
      // The profile is written while the update runs (main.ts's
      // replanAfterNote reads `quiet` then).
      profiles.set(key, `${profiles.size}`);
      quietSeen = classPlan.quiet(key);
    },
    profileAt: (key) => profiles.get(key),
    lastLecture: (_key, _topic, result) => result.lastPart !== false,
    plan: () => void planned.push("class"),
  });
  return { classPlan, planned, quiet: () => quietSeen };
}

test("a lecture with more to follow refreshes the profile and plans nothing; the last one plans", async () => {
  const g = gate();
  const first = lecture(1, false);
  const result = liveClassResultOf(first.plan as never, first.checks, [], {
    n: 1,
    covered: first.covered,
  });
  assert.equal(result.lastPart, false);
  // As live-class.ts's finish calls them: the update starts, then the host
  // is told (main.ts's onFinished: classPlan.finished(key, lecture.last)).
  const updating = g.classPlan.afterClass(KEY, TOPIC, result);
  g.classPlan.finished(KEY, false);
  await updating;
  assert.equal(g.quiet(), true, "the profile it wrote plans no route");
  assert.deepEqual(g.planned, []);

  const second = lecture(2, true);
  const last = liveClassResultOf(second.plan as never, second.checks, [], {
    n: 2,
    covered: second.covered,
  });
  const updatingLast = g.classPlan.afterClass(KEY, TOPIC, last);
  g.classPlan.finished(KEY, true);
  await updatingLast;
  assert.equal(g.quiet(), false);
  // Planned once: by the profile it wrote (the note plan), not twice.
  assert.deepEqual(g.planned, []);
  // A last lecture whose profile update wrote nothing plans the route.
  const h = gate();
  await createClassPlanGate({
    afterClass: async (_k: string, _t: ClassroomTopic, _r: ClassResult) =>
      undefined,
    profileAt: () => undefined,
    lastLecture: (_k: string, _t: ClassroomTopic, r: ClassResult) =>
      r.lastPart !== false,
    plan: () => void h.planned.push("class"),
  }).afterClass(KEY, TOPIC, last);
  assert.deepEqual(h.planned, ["class"]);
});

test("the stored lectures decide whether the topic is still being taught", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    validatePlan: validateStoredPlan,
  });
  assert.equal(liveClassStatus(KEY, await store.loadLectures(KEY)), undefined);
  await store.saveLiveClass(lecture(1, false));
  const mid: TopicClass | undefined = latestClass(
    undefined,
    liveClassStatus(KEY, await store.loadLectures(KEY)),
  );
  assert.equal(mid?.lectureDue, 2);
  assert.equal(mid?.finishedAt, undefined);
  await store.saveLiveClass(lecture(2, true));
  const done: TopicClass | undefined = latestClass(
    undefined,
    liveClassStatus(KEY, await store.loadLectures(KEY)),
  );
  assert.equal(done?.lectureDue, undefined);
  assert.equal(done?.finishedAt, lecture(2, true).finishedAt);
});

test("the route planner reads every lecture through the store main.ts hands it", async () => {
  const fake = fakeLessonIdb();
  const classroomStore = createClassroomStore({
    factory: () => fake.factory,
    validatePlan: validateStoredPlan,
  });
  await classroomStore.saveLiveClass(lecture(1, false));
  await classroomStore.saveLiveClass(lecture(2, false));
  // As main.ts builds the planner's store: the classroom store, plus
  // `liveLectures`.
  const plannerStore = Object.assign(
    Object.create(classroomStore) as typeof classroomStore,
    { liveLectures: (key: string) => classroomStore.loadLectures(key) },
  );
  // The store's own methods still work through it.
  assert.equal((await plannerStore.loadLectures(KEY)).length, 2);
  const recent = await recentClasses(plannerStore, [KEY], () => "Queues");
  assert.equal(recent.length, 1);
  assert.equal(recent[0].title, "Queues, class 2");
  assert.equal(recent[0].lecturesTaken, 2);
  assert.equal(recent[0].lastLectureDone, false);
  // No lecture key ever reaches the planner's topic keys.
  assert.equal(recent[0].key, KEY);
});

test("main.ts reads the home's class due, the question gate and the no-Claude card from the stored lectures", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    validatePlan: validateStoredPlan,
  });
  const read = async () => liveClassStatus(KEY, await store.loadLectures(KEY));
  // No class yet: nothing on the home, and without Claude Start next opens
  // the question as it always has (a first class needs Claude anyway).
  assert.equal(homeLectureDue(KEY, await read()), undefined);
  assert.equal(startNextStep("lesson", undefined, false), "question");
  // Class 1 of several taken: the home says class 2, the question is held,
  // and without Claude the classroom's "connect Claude" card shows instead.
  await store.saveLiveClass(lecture(1, false));
  const mid = await read();
  assert.deepEqual(homeLectureDue(KEY, mid), { key: KEY, n: 2 });
  const deck = latestClass(undefined, mid);
  assert.equal(laterClassDue(deck), true);
  assert.equal(startNextStep("lesson", deck, false), "unavailable");
  assert.equal(startNextStep("lesson", deck, true), "class");
  // The last class taken: nothing due, and the questions follow.
  await store.saveLiveClass(lecture(2, true));
  const done = await read();
  assert.equal(homeLectureDue(KEY, done), undefined);
  assert.equal(laterClassDue(latestClass(undefined, done)), false);
  assert.equal(
    startNextStep("test", latestClass(undefined, done), false),
    "question",
  );
});

test("main.ts reads a topic's class through the store as Start next, the home and the hand-off all do", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    validatePlan: validateStoredPlan,
  });
  const classes = createTopicClasses();
  // As main.ts's readClassOf: the lecture status and the scripted class,
  // kept only when the read succeeded.
  const readClassOf = async (
    lectures: typeof store.loadLectures,
    deck: () => Promise<{ finishedAt?: string } | undefined>,
  ) => {
    const record = classes.begin(KEY);
    const read = await readTopicClass(
      async () => liveClassStatus(KEY, await lectures(KEY)),
      deck,
    );
    if (read.ok) record(read.cls);
    return read;
  };
  await store.saveLiveClass(lecture(1, false));
  const mid = await readClassOf(store.loadLectures, async () => undefined);
  assert.ok(mid.ok);
  assert.equal(laterClassDue(classes.get(KEY)), true);
  assert.deepEqual(homeClassDue(KEY, mid.ok ? mid.cls : undefined), {
    key: KEY,
    n: 2,
  });
  // A slide class finished after lecture 1 (lecture 2 could not be
  // written): the hand-off and the home read it too.
  const slides = await readClassOf(store.loadLectures, async () => ({
    finishedAt: "2026-12-05T10:00:00.000Z",
  }));
  assert.ok(slides.ok);
  assert.equal(laterClassDue(classes.get(KEY)), false);
  assert.equal(
    homeClassDue(KEY, slides.ok ? slides.cls : undefined),
    undefined,
  );
  // A store that cannot be read: reported, the kept class left as it was,
  // and Start next for a test-out learner opens nothing.
  const failed = await readClassOf(
    async () => {
      throw new DOMException("blocked", "InvalidStateError");
    },
    async () => undefined,
  );
  assert.deepEqual(failed, { ok: false, code: "InvalidStateError" });
  assert.equal(laterClassDue(classes.get(KEY)), false);
  assert.equal(
    startNextUnread((deck: TopicClass | undefined) =>
      startNextStep(laterClassDue(deck) ? "lesson" : "test", deck, true),
    ),
    "unread",
  );
});
