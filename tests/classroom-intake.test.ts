import assert from "node:assert/strict";
import test from "node:test";
import {
  INTAKE_LIMITS,
  acceptProfile,
  classResultOf,
  createIntake,
  intakePayload,
  type IntakeHost,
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
  demonstrated: [],
  gaps: ["sorting"],
  misconceptions: [],
  focus: "Sorting",
};
const reply = { requestId: "r1", profile };

test("acceptProfile accepts a valid reply", () => {
  assert.deepEqual(acceptProfile(reply, "r1"), profile);
});

test("acceptProfile drops a second follow-up after the learner answered one", () => {
  const withQuestion = {
    requestId: "r1",
    profile: { ...profile, followUp: "One more thing?" },
  };
  assert.equal(
    "followUp" in
      acceptProfile(withQuestion, "r1", [
        { role: "learner", text: "I kind of know it", at: "t" },
        { role: "tutor", text: "Which part?", at: "t" },
        { role: "learner", text: "The basics", at: "t" },
      ]),
    false,
  );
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

test("intakePayload sends the first turn and the newest turns, at most 40", () => {
  assert.equal(INTAKE_LIMITS.turns, 40);
  const convo = Array.from({ length: 50 }, (_, i) =>
    turn(i % 2 === 0 ? "learner" : "tutor", `turn ${i}`),
  );
  convo.push(turn("learner", "turn 50"));
  const p = intakePayload(topic, convo, "r1");
  assert.equal(p.conversation.length, 40);
  assert.equal(p.conversation[0].text, "turn 0");
  assert.deepEqual(
    p.conversation.slice(1).map((c) => c.text),
    Array.from({ length: 39 }, (_, i) => `turn ${12 + i}`),
  );
  assert.equal(p.conversation[39].role, "learner");
  // Within the limit, every turn is sent.
  const few = intakePayload(topic, convo.slice(0, 3), "r1");
  assert.deepEqual(
    few.conversation.map((c) => c.text),
    ["turn 0", "turn 1", "turn 2"],
  );
});

function controller(
  replies: (TopicProfile | Error)[],
  capabilities = ["topic-intake"],
) {
  const requests: { operation: string; payload: unknown }[] = [];
  const saved: NoteRecord[] = [];
  const host = {
    request: async (operation: string, payload: unknown) => {
      requests.push({ operation, payload });
      const next = replies.shift();
      if (!next || next instanceof Error)
        throw next ?? new Error("no reply queued");
      return {
        requestId: (payload as { requestId: string }).requestId,
        profile: next,
      };
    },
    capabilities: () => capabilities,
    store: {
      notes: async () => ({}),
      putNote: async (record: NoteRecord) => {
        saved.push(record);
      },
    },
    log: () => undefined,
    onChange: () => undefined,
  } as unknown as IntakeHost;
  return { intake: createIntake(host), requests, saved };
}

const KEY = "PY:t1";

test("answer takes one follow-up response and proceeds without another question", async () => {
  const { intake, requests } = controller([
    { ...profile, followUp: "First question?" },
    { ...profile, followUp: "Second question?" },
  ]);
  await intake.submit(topic, "I kind of know it");
  assert.equal(intake.note(KEY)?.profile?.followUp, "First question?");
  const after = await intake.answer(topic, "Mostly the basics");
  assert.equal(requests.length, 2);
  assert.deepEqual(
    after?.conversation.map((t) => t.role),
    ["learner", "tutor", "learner"],
  );
  assert.equal("followUp" in (after?.profile ?? {}), false);
  assert.equal("followUp" in (intake.note(KEY)?.profile ?? {}), false);
});

test("skipping records the question and a skip turn and asks nothing more", async () => {
  const { intake, requests } = controller([
    { ...profile, followUp: "First question?" },
  ]);
  await intake.submit(topic, "I kind of know it");
  const after = await intake.answer(topic, "   ");
  assert.equal(requests.length, 1);
  assert.deepEqual(
    after?.conversation.map((t) => [t.role, t.text]),
    [
      ["learner", "I kind of know it"],
      ["tutor", "First question?"],
      ["learner", "I'd rather skip this question."],
    ],
  );
  assert.equal(after?.state, "ready");
  assert.equal("followUp" in (after?.profile ?? {}), false);
  assert.equal(after?.profile?.summary, profile.summary);
});

test("afterClass still drops a followUp", async () => {
  const { intake } = controller([
    profile,
    { ...profile, followUp: "Ask after class?" },
  ]);
  await intake.submit(topic, "I know trees");
  await intake.afterClass(topic, {
    title: "T",
    checks: [{ prompt: "p", verdict: "right" }],
    questions: [],
  });
  const got = intake.note(KEY)?.profile;
  assert.equal(got?.summary, profile.summary);
  assert.equal("followUp" in (got ?? {}), false);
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
      { id: "p1", goal: "Negative indexes count from the end", check: "c1" },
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
      {
        prompt: "What does a[-1] return?",
        verdict: "not-yet",
        goal: "Negative indexes count from the end",
      },
      { prompt: "What does a[1:] return?", verdict: "skipped" },
    ],
    points: [
      {
        goal: "Negative indexes count from the end",
        result: "not-demonstrated",
      },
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

test("class results retain point evidence without treating a skipped check as correct", () => {
  const plan = {
    title: "Lists",
    checks: [{ id: "c1", prompt: "What does the slice return?" }],
    points: [
      {
        id: "p1",
        goal: "Explain how a slice creates a new list.",
        check: "c1",
      },
      { id: "p2", goal: "Recognise a negative index." },
    ],
  };
  const result = liveClassResultOf(
    plan,
    {
      c1: {
        verdict: "skipped",
      },
    },
    [],
    {
      covered: ["p1", "p2"],
      log: [
        {
          role: "learner",
          text: "A slice returns a new list containing the selected elements.",
        },
        {
          role: "tutor",
          text: "That explanation covers the key idea.",
          tags: [
            {
              name: "covered",
              attrs: { id: "p1", reason: "demonstrated" },
              at: 36,
            },
            { name: "covered", attrs: { id: "p2" }, at: 36 },
          ],
        },
      ],
    },
  );
  assert.deepEqual(result.points, [
    {
      goal: "Explain how a slice creates a new list.",
      result: "demonstrated",
      response: "A slice returns a new list containing the selected elements.",
    },
    { goal: "Recognise a negative index.", result: "taught" },
  ]);
  assert.equal(result.checks[0].verdict, "skipped");
  assert.doesNotMatch(JSON.stringify(result), /right/);
});

test("live class results retain unscored dialogue and exclude all check answers", () => {
  const longPrompt = `${"x".repeat(450)} What would you try first?`;
  const plan = {
    title: "Trees",
    checks: [{ id: "c1", prompt: "What is the traversal order?" }],
    points: [{ id: "p1", goal: "Explain an in-order traversal.", check: "c1" }],
  };
  const result = liveClassResultOf(
    plan,
    { c1: { verdict: "partly", answer: "Left, then right." } },
    [],
    {
      covered: ["p1"],
      log: [
        { role: "tutor", text: longPrompt },
        {
          role: "learner",
          text: "I would visit the left child, then the node.",
        },
        { role: "tutor", text: "Good. What would come after that?" },
        { role: "learner", text: "Then I would visit the right child." },
        {
          role: "tutor",
          text: "What is the traversal order?",
          tags: [{ name: "check", attrs: { id: "c1" }, at: 0 }],
        },
        { role: "learner", text: "Left, then right." },
        {
          role: "tutor",
          text: "Correct.",
          tags: [
            {
              name: "verdict",
              attrs: { check: "c1", value: "right" },
              at: 0,
            },
            { name: "exchange", attrs: { id: "p1" }, at: 0 },
          ],
        },
      ],
    },
  );
  assert.deepEqual(result.dialogue, [
    {
      prompt: longPrompt.slice(-INTAKE_LIMITS.dialoguePrompt),
      response: "I would visit the left child, then the node.",
      feedback: "Good. What would come after that?",
    },
    {
      prompt: "Good. What would come after that?",
      response: "Then I would visit the right child.",
      feedback: "What is the traversal order?",
    },
  ]);
  assert.equal(result.checks[0].answer, "Left, then right.");
  assert.equal(result.observations, undefined);
});

test("live class results pair a targeted practice prompt with its response and feedback", () => {
  const prompt = "Try this fresh case. What would you keep in the window?";
  const result = liveClassResultOf(
    {
      title: "Sliding windows",
      checks: [],
      points: [{ id: "p1", goal: "Maintain the window's invariant." }],
    },
    {},
    [],
    {
      covered: ["p1"],
      log: [
        {
          role: "tutor",
          text: prompt,
          tags: [{ name: "practice", attrs: { id: "p1" }, at: prompt.length }],
        },
        { role: "learner", text: "I would remove the left item." },
        { role: "tutor", text: "Good, now the condition holds again." },
      ],
    },
  );
  assert.deepEqual(result.practices, [
    {
      goal: "Maintain the window's invariant.",
      prompt,
      response: "I would remove the left item.",
      feedback: "Good, now the condition holds again.",
    },
  ]);
});

test("live class results carry tagged learner exchanges as unscored point evidence", () => {
  const result = liveClassResultOf(
    {
      title: "Trees",
      checks: [],
      points: [{ id: "p1", goal: "Explain why traversal visits each node." }],
    },
    {},
    [],
    {
      log: [
        { role: "tutor", text: "Why might this node be visited twice?" },
        {
          role: "learner",
          text: "I thought both branches restart at the root.",
        },
        {
          role: "tutor",
          text: "That is the distinction to repair.",
          tags: [{ name: "exchange", attrs: { id: "p1" }, at: 33 }],
        },
      ],
    },
  );
  assert.deepEqual(result.observations, [
    {
      goal: "Explain why traversal visits each node.",
      prompt: "Why might this node be visited twice?",
      response: "I thought both branches restart at the root.",
      feedback: "That is the distinction to repair.",
    },
  ]);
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

test("intakePayload forwards bounded check and point evidence", () => {
  const result = {
    title: "Trees",
    checks: [
      {
        prompt: "Explain the traversal.",
        verdict: "partly" as const,
        goal: "g".repeat(INTAKE_LIMITS.evidenceGoal + 20),
        answer: "a".repeat(INTAKE_LIMITS.evidenceResponse + 20),
      },
    ],
    questions: [],
    points: Array.from({ length: INTAKE_LIMITS.points + 1 }, (_, index) => ({
      goal: `${index}:${"g".repeat(INTAKE_LIMITS.evidenceGoal + 20)}`,
      result: "demonstrated" as const,
      response: "r".repeat(INTAKE_LIMITS.evidenceResponse + 20),
    })),
    dialogue: Array.from({ length: INTAKE_LIMITS.dialogue + 1 }, () => ({
      prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt + 20),
      response: "r".repeat(INTAKE_LIMITS.dialogueResponse + 20),
      feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback + 20),
    })),
    practices: Array.from({ length: INTAKE_LIMITS.practices + 1 }, () => ({
      goal: "g".repeat(INTAKE_LIMITS.evidenceGoal + 20),
      prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt + 20),
      response: "r".repeat(INTAKE_LIMITS.dialogueResponse + 20),
      feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback + 20),
    })),
    observations: Array.from(
      { length: INTAKE_LIMITS.observations + 1 },
      () => ({
        goal: "g".repeat(INTAKE_LIMITS.evidenceGoal + 20),
        prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt + 20),
        response: "r".repeat(INTAKE_LIMITS.dialogueResponse + 20),
        feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback + 20),
      }),
    ),
  };
  const sent = intakePayload(topic, [turn("learner", "I know trees.")], "r1", {
    classResult: result,
  }).classResult;

  assert.deepEqual(sent?.checks, [
    {
      prompt: "Explain the traversal.",
      verdict: "partly",
      goal: "g".repeat(INTAKE_LIMITS.evidenceGoal),
      answer: "a".repeat(INTAKE_LIMITS.evidenceResponse),
    },
  ]);
  assert.equal(sent?.points?.length, INTAKE_LIMITS.points);
  assert.deepEqual(sent?.points?.[0], {
    goal: `0:${"g".repeat(INTAKE_LIMITS.evidenceGoal - 2)}`,
    result: "demonstrated",
    response: "r".repeat(INTAKE_LIMITS.evidenceResponse),
  });
  assert.equal(sent?.dialogue?.length, INTAKE_LIMITS.dialogue);
  assert.deepEqual(sent?.dialogue?.[0], {
    prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt),
    response: "r".repeat(INTAKE_LIMITS.dialogueResponse),
    feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback),
  });
  assert.equal(sent?.practices?.length, INTAKE_LIMITS.practices);
  assert.deepEqual(sent?.practices?.[0], {
    goal: "g".repeat(INTAKE_LIMITS.evidenceGoal),
    prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt),
    response: "r".repeat(INTAKE_LIMITS.dialogueResponse),
    feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback),
  });
  assert.equal(sent?.observations?.length, INTAKE_LIMITS.observations);
  assert.deepEqual(sent?.observations?.[0], {
    goal: "g".repeat(INTAKE_LIMITS.evidenceGoal),
    prompt: "p".repeat(INTAKE_LIMITS.dialoguePrompt),
    response: "r".repeat(INTAKE_LIMITS.dialogueResponse),
    feedback: "f".repeat(INTAKE_LIMITS.dialogueFeedback),
  });
});
