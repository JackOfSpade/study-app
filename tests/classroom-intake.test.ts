import assert from "node:assert/strict";
import test from "node:test";
import {
  INTAKE_LIMITS,
  acceptProfile,
  classResultOf,
  intakePayload,
  learnerWords,
  liveClassResultOf,
} from "../src/classroom-intake";
import { validNoteRecord } from "../src/classroom-store";
import { classroomPayload } from "../src/classroom";
import { needsClassFirst } from "../src/classroom-triage";
import type {
  ClassroomTopic,
  NoteRecord,
  TopicProfile,
} from "../src/classroom-types";

const topic: ClassroomTopic = {
  track: "PY",
  id: "t1",
  name: "Trees",
  depth: 1,
  objectives: [{ id: "o1", description: "Know trees" }],
};
const profile: TopicProfile = {
  summary: "Knows trees.",
  level: 1,
  knows: ["trees"],
  gaps: ["sorting"],
  misconceptions: [],
  focus: "Sorting",
};
const reply = { requestId: "r1", profile };

test("acceptProfile accepts a valid reply", () => {
  assert.deepEqual(acceptProfile(reply, "r1"), profile);
});

test("acceptProfile rejects another request id", () => {
  assert.throws(() => acceptProfile(reply, "r2"));
});

for (const [field, bad] of Object.entries({
  summary: 5,
  level: 4,
  knows: "x",
  gaps: [1],
  misconceptions: ["a", "b", "c", "d", "e"],
  focus: null,
  followUp: "",
})) {
  test(`acceptProfile rejects a malformed ${field}`, () => {
    assert.throws(
      () =>
        acceptProfile(
          { requestId: "r1", profile: { ...profile, [field]: bad } },
          "r1",
        ),
      new RegExp(field),
    );
  });
}

test("acceptProfile rejects a missing profile", () => {
  assert.throws(() => acceptProfile({ requestId: "r1" }, "r1"));
});

test("needsClassFirst prefers the profile, then the legacy rating", () => {
  const rating = (n: 0 | 1 | 2 | 3) => ({ key: "PY:t1", rating: n, at: "x" });
  assert.equal(
    needsClassFirst(undefined, undefined, { ...profile, level: 1 }),
    true,
  );
  assert.equal(
    needsClassFirst(undefined, undefined, { ...profile, level: 2 }),
    false,
  );
  assert.equal(
    needsClassFirst(rating(0), undefined, { ...profile, level: 3 }),
    false,
  );
  assert.equal(needsClassFirst(rating(1), undefined), true);
  assert.equal(needsClassFirst(rating(2), undefined), false);
  assert.equal(needsClassFirst(undefined, undefined), false);
});

test("classroomPayload carries the learner's words and profile, not the rating", () => {
  const p = classroomPayload(topic, 1, "r", "cur", undefined, {
    words: "I know trees",
    profile,
  });
  assert.equal(p.learnerWords, "I know trees");
  assert.deepEqual(p.learnerProfile, profile);
  assert.equal("rating" in p, false);
  const legacy = classroomPayload(topic, 1, "r", "cur");
  assert.equal(legacy.rating, 1);
  assert.equal("learnerWords" in legacy, false);
});

const turn = (role: "learner" | "tutor", text: string) => ({
  role,
  text,
  at: "t",
});

test("intakePayload keeps order, caps and ends on the learner", () => {
  const convo = [
    turn("learner", "a".repeat(3000)),
    turn("tutor", "q?"),
    turn("learner", "answer"),
    turn("tutor", "dangling"),
  ];
  const p = intakePayload(topic, convo, "r1", { previous: profile });
  assert.deepEqual(
    p.conversation.map((c) => c.role),
    ["learner", "tutor", "learner"],
  );
  assert.equal(p.conversation[0].text.length, 2000);
  assert.deepEqual(p.previous, profile);
  assert.equal("classResult" in p, false);
  assert.equal(p.requestId, "r1");
});

test("intakePayload drops the answered follow-up from previous", () => {
  const p = intakePayload(topic, [turn("learner", "a")], "r1", {
    previous: { ...profile, followUp: "Which part?" },
  });
  assert.deepEqual(p.previous, profile);
});

test("acceptProfile reads a null followUp as no question", () => {
  const got = acceptProfile(
    { requestId: "r1", profile: { ...profile, followUp: null } },
    "r1",
  );
  assert.deepEqual(got, profile);
});

test("intakePayload carries a clipped classResult", () => {
  const result = {
    title: "T",
    checks: [{ prompt: "p", verdict: "right" as const }],
    questions: Array.from({ length: 9 }, () => "q".repeat(600)),
  };
  const p = intakePayload(topic, [turn("learner", "hi")], "r1", {
    classResult: result,
  });
  assert.equal(p.classResult?.questions.length, 6);
  assert.equal(p.classResult?.questions[0].length, 500);
  assert.deepEqual(p.classResult?.checks, [{ prompt: "p", verdict: "right" }]);
});

test("classResultOf maps checks to verdicts, defaulting to skipped", () => {
  const deck = {
    title: "Deck",
    slides: [
      { id: "s1", check: { prompt: "P1" } },
      { id: "s2" },
      { id: "s3", check: { prompt: "P3" } },
    ],
  } as unknown as Parameters<typeof classResultOf>[0];
  const out = classResultOf(deck, { s1: "partly" }, [" why? "]);
  assert.deepEqual(out, {
    title: "Deck",
    checks: [
      { prompt: "P1", verdict: "partly" },
      { prompt: "P3", verdict: "skipped" },
    ],
    questions: ["why?"],
  });
});

test("learnerWords joins learner entries and caps at 4000", () => {
  const note: NoteRecord = {
    key: "PY:t1",
    topic,
    conversation: [
      turn("learner", "one"),
      turn("tutor", "q"),
      turn("learner", "two"),
    ],
    state: "ready",
  };
  assert.equal(learnerWords(note), "one\n\ntwo");
  assert.equal(learnerWords(undefined), undefined);
  const long = { ...note, conversation: [turn("learner", "x".repeat(5000))] };
  assert.equal(learnerWords(long)?.length, 4000);
});

test("validNoteRecord keeps sound rows and drops malformed ones", () => {
  const good: NoteRecord = {
    key: "PY:t1",
    topic,
    conversation: [turn("learner", "hi")],
    profile,
    profileAt: "now",
    state: "ready",
  };
  assert.deepEqual(validNoteRecord(good), good);
  assert.equal(validNoteRecord({ ...good, state: "done" }), undefined);
  assert.equal(
    validNoteRecord({
      ...good,
      conversation: [{ role: "x", text: "a", at: "t" }],
    }),
    undefined,
  );
  assert.equal(
    validNoteRecord({ ...good, profile: { ...profile, level: 9 } }),
    undefined,
  );
  assert.equal(validNoteRecord({ ...good, topic: 3 }), undefined);
  assert.equal(validNoteRecord(null), undefined);
});

test("a lecture's result says which lecture it was, whether more follow, and what it did not reach", () => {
  const plan = {
    title: "Lists, part two",
    part: 2,
    lastPart: false,
    checks: [
      { id: "c1", prompt: "What does a[-1] return?" },
      { id: "c2", prompt: "What does a[1:] return?" },
    ],
    points: [
      { id: "p1", goal: "Negative indexes count from the end" },
      { id: "p2", goal: "Slices copy" },
      { id: "p3", goal: "x".repeat(400) },
    ],
  };
  const out = liveClassResultOf(
    plan,
    { c1: { verdict: "wrong" } },
    [" why? "],
    { covered: ["p1"] },
  );
  assert.deepEqual(out, {
    title: "Lists, part two",
    checks: [
      { prompt: "What does a[-1] return?", verdict: "not-yet" },
      { prompt: "What does a[1:] return?", verdict: "skipped" },
    ],
    questions: ["why?"],
    part: 2,
    lastPart: false,
    notReached: ["Slices copy", "x".repeat(300)],
  });
  // The key's lecture number wins over the plan's; the last lecture says so.
  const last = liveClassResultOf({ ...plan, lastPart: true }, {}, [], {
    n: 3,
    covered: ["p1", "p2", "p3"],
  });
  assert.equal(last.part, 3);
  assert.equal(last.lastPart, true);
  assert.equal("notReached" in last, false);
  // A class taught in one lecture (or stored before lectures) reads as before.
  const single = liveClassResultOf(
    { title: "Lists", checks: plan.checks },
    {},
    [],
  );
  assert.deepEqual(Object.keys(single), ["title", "checks", "questions"]);
  // Lecture 1 of several says more follow.
  const first = liveClassResultOf({ ...plan, part: undefined }, {}, []);
  assert.equal(first.part, 1);
  assert.equal(first.lastPart, false);
  // At most six points not reached.
  const many = liveClassResultOf(
    {
      ...plan,
      points: Array.from({ length: 9 }, (_, i) => ({
        id: `q${i}`,
        goal: `g${i}`,
      })),
    },
    {},
    [],
    { covered: [] },
  );
  assert.equal(many.notReached?.length, INTAKE_LIMITS.notReached);
});

test("intakePayload sends a lecture's number and what it did not reach, within the limits", () => {
  const base = {
    title: "T",
    checks: [{ prompt: "p", verdict: "right" as const }],
    questions: [],
  };
  const sent = (
    classResult: NonNullable<
      Parameters<typeof intakePayload>[3]
    >["classResult"],
  ) =>
    intakePayload(topic, [turn("learner", "hi")], "r1", { classResult })
      .classResult;
  assert.deepEqual(
    sent({
      ...base,
      part: 2,
      lastPart: false,
      notReached: Array.from({ length: 8 }, () => "n".repeat(400)),
    }),
    {
      ...base,
      part: 2,
      lastPart: false,
      notReached: Array.from({ length: 6 }, () => "n".repeat(300)),
    },
  );
  // A one-lecture class: today's shape, byte for byte.
  assert.deepEqual(Object.keys(sent(base)!), ["title", "checks", "questions"]);
  assert.deepEqual(Object.keys(sent({ ...base, part: 0, notReached: [] })!), [
    "title",
    "checks",
    "questions",
  ]);
  // A part with no lastPart is its topic's last.
  assert.equal(sent({ ...base, part: 3 })?.lastPart, true);
});
