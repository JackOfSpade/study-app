import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import {
  acceptDeck,
  acceptTeacherReply,
  checkTally,
  classroomPayload,
  classroomTurnPayload,
  validateDeck,
} from "../src/classroom";
import type { TurnRequest } from "../src/classroom-player";
import type { ClassroomTopic } from "../src/classroom-types";

const topic = {
  track: "dsa",
  id: "queues",
  name: "Queues",
  depth: 2,
  objectives: [
    { id: "q1", description: "Explain FIFO." },
    { id: "q2", description: "Use a queue in a BFS." },
  ],
  // Fields the request must not carry.
  extra: "ignored",
} as unknown as ClassroomTopic;

const words = (n: string) =>
  `This is the narration for ${n}, spoken in plain words.`;
const prose = (text: string) => ({ kind: "prose", text });
const deck = () => ({
  v: 1,
  title: "How a queue works",
  summary: "First in, first out.",
  minutes: 8,
  slides: [
    {
      id: "intro",
      title: "Why queues",
      blocks: [],
      script: words("the intro"),
    },
    {
      id: "idea",
      title: "The idea",
      blocks: [prose("Oldest leaves first.")],
      script: `Look at the rule. [[show 0]] The oldest item leaves first and that is all.`,
      check: {
        kind: "short",
        prompt: "Which item leaves first?",
        answer: "The oldest one.",
      },
    },
    {
      id: "example",
      title: "An example",
      blocks: [prose("Three people line up.")],
      script: `[[show 0]] ${words("the example")}`,
      check: {
        kind: "choice",
        prompt: "Who is served first?",
        options: [
          { id: "first", text: "The first to arrive" },
          { id: "last", text: "The last to arrive" },
        ],
        correctId: "first",
        answer: "The first to arrive is served first.",
      },
    },
    { id: "recap", title: "Recap", blocks: [], script: words("the recap") },
  ],
});

test("the classroom payload carries exactly what docs/CLASSROOM.md lists", () => {
  const docs = readFileSync("docs/CLASSROOM.md", "utf8").replace(/\s+/g, " ");
  assert.ok(
    docs.includes(
      "`classroom` payload: `{ requestId, topic: { track, id, name, depth, objectives: [{ id, description }] }, rating?, learnerWords?, learnerProfile?, previousTitle?, classroomPolicy, curriculum }`",
    ),
  );
  const full = classroomPayload(topic, 1, "req-1", "CURRICULUM", "Old title");
  assert.deepEqual(full, {
    requestId: "req-1",
    topic: {
      track: "dsa",
      id: "queues",
      name: "Queues",
      depth: 2,
      objectives: [
        { id: "q1", description: "Explain FIFO." },
        { id: "q2", description: "Use a queue in a BFS." },
      ],
    },
    rating: 1,
    previousTitle: "Old title",
    classroomPolicy: CLASSROOM_POLICY,
    curriculum: "CURRICULUM",
  });
  assert.deepEqual(Object.keys(full).sort(), [
    "classroomPolicy",
    "curriculum",
    "previousTitle",
    "rating",
    "requestId",
    "topic",
  ]);
});

test("rating and previousTitle are left out when not given, and a rating of 0 is kept", () => {
  const bare = classroomPayload(topic, undefined, "req-2", "C");
  assert.deepEqual(Object.keys(bare).sort(), [
    "classroomPolicy",
    "curriculum",
    "requestId",
    "topic",
  ]);
  assert.equal(classroomPayload(topic, 0, "req-3", "C").rating, 0);
});

test("the turn payload adds the request id and the turn policy", () => {
  const request: TurnRequest = {
    kind: "question",
    deck: { title: "How a queue works" },
    slide: {
      id: "idea",
      title: "The idea",
      spoken: "Spoken.",
      shown: "Shown.",
    },
    learner: "Why?",
    heard: "Look at",
    unheard: "the rule.",
    history: [{ role: "learner", text: "Hi" }],
  };
  const payload = classroomTurnPayload(request, "req-4");
  assert.deepEqual(payload, {
    ...request,
    requestId: "req-4",
    classroomPolicy: CLASSROOM_TURN_POLICY,
  });
  assert.notEqual(CLASSROOM_TURN_POLICY, CLASSROOM_POLICY);
});

test("a deck reply is accepted only for its own request and when valid", () => {
  const good = acceptDeck({ requestId: "r1", deck: deck() }, "r1");
  assert.equal(good.title, "How a queue works");
  assert.equal(good.slides.length, 4);
  assert.throws(
    () => acceptDeck({ requestId: "other", deck: deck() }, "r1"),
    /not for this class/,
  );
  assert.throws(() => acceptDeck({ deck: deck() }, "r1"), /not for this class/);
  assert.throws(() => acceptDeck("nope", "r1"), /not for this class/);
  const broken = deck();
  broken.slides[1].script = "No marks at all in this narration of the slide.";
  assert.throws(
    () => acceptDeck({ requestId: "r1", deck: broken }, "r1"),
    /not usable/,
  );
  assert.throws(
    () => acceptDeck({ requestId: "r1", deck: { v: 1 } }, "r1"),
    /not usable/,
  );
});

test("the store's deck validator keeps valid decks and drops the rest", () => {
  assert.equal(validateDeck(deck())?.title, "How a queue works");
  assert.equal(validateDeck({ v: 1 }), undefined);
  assert.equal(validateDeck(undefined), undefined);
});

test("a teacher reply is checked for the kind of turn", () => {
  assert.deepEqual(
    acceptTeacherReply(
      { text: "Yes.", resume: "continue", requestId: "x" },
      "question",
    ),
    { text: "Yes.", resume: "continue" },
  );
  assert.equal(
    acceptTeacherReply(
      { text: "Close.", resume: "continue", verdict: "partly" },
      "check",
    ).verdict,
    "partly",
  );
  assert.throws(() => acceptTeacherReply({ text: "Close." }, "question"));
  assert.throws(() =>
    acceptTeacherReply({ text: "Hm.", resume: "continue" }, "check"),
  );
  assert.throws(() => acceptTeacherReply(undefined, "question"));
});

test("the tally counts verdicts of the slides that have checks", () => {
  const input = validateDeck(deck());
  assert.ok(input);
  assert.deepEqual(
    checkTally(input, { idea: "right", example: "skipped", intro: "right" }),
    { total: 2, right: 1, partly: 0, "not-yet": 0, skipped: 1 },
  );
  assert.deepEqual(checkTally(input, {}), {
    total: 2,
    right: 0,
    partly: 0,
    "not-yet": 0,
    skipped: 0,
  });
});
