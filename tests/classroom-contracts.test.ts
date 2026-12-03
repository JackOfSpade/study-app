import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_OPERATIONS,
  taskInstructions,
  validateAnswer,
  // @ts-expect-error Direct .mjs contract test.
} from "../scripts/lib/ai-contracts.mjs";
// @ts-expect-error Direct .mjs gateway test.
import { taskProfile } from "../scripts/claude-gateway.mjs";
import {
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
  INTAKE_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import { CLASSROOM_FORMAT } from "../scripts/lib/classroom-schema.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const narration = (n: string) =>
  `This is the narration for ${n}, spoken in plain words.`;
const deck = (): J => ({
  v: 1,
  title: "How a queue works",
  summary: "",
  minutes: 5,
  slides: [
    { id: "intro", title: "Intro", blocks: [], script: narration("intro") },
    {
      id: "idea",
      title: "The idea",
      blocks: [{ kind: "prose", text: "Oldest leaves first." }],
      script: `[[show 0]] ${narration("the idea")}`,
      check: { kind: "short", prompt: "Who leaves first?", answer: "Oldest." },
    },
    {
      id: "example",
      title: "Example",
      blocks: [],
      script: narration("the example"),
      check: { kind: "short", prompt: "Why?", answer: "It waited longest." },
    },
  ],
});
const classroomJob = (payload: J = {}) => ({
  operation: "classroom",
  payload: { requestId: "r1", ...payload },
});
const classroomAnswer = (over: J = {}): J => ({
  requestId: "r1",
  deck: deck(),
  ...over,
});
const turnJob = (kind: string, payload: J = {}) => ({
  operation: "classroom-turn",
  payload: { requestId: "t1", kind, ...payload },
});

test("both classroom operations are served and have their own profile", () => {
  assert.ok(AI_OPERATIONS.includes("classroom"));
  assert.ok(AI_OPERATIONS.includes("classroom-turn"));
  assert.equal(AI_OPERATIONS.length, new Set(AI_OPERATIONS).size);
  assert.equal(taskProfile("classroom").model, "opus");
  assert.equal(taskProfile("classroom").effort, "high");
  assert.equal(taskProfile("classroom-turn").model, "opus");
  assert.equal(taskProfile("classroom-turn").effort, "low");
});

test("classroom instructions carry their policy and the format", () => {
  const text: string = taskInstructions("classroom", {});
  assert.ok(text.endsWith(CLASSROOM_POLICY));
  assert.ok(CLASSROOM_POLICY.endsWith(CLASSROOM_FORMAT));
  assert.ok(CLASSROOM_POLICY.includes("Return {requestId, deck}"));
  const turn: string = taskInstructions("classroom-turn", {});
  assert.ok(turn.endsWith(CLASSROOM_TURN_POLICY));
  assert.ok(CLASSROOM_TURN_POLICY.includes("Return {text, resume, verdict?}"));
  assert.ok(!text.includes("undefined"));
  assert.ok(!turn.includes("undefined"));
});

test("a classroom answer is accepted when it keeps the id and the deck is usable", () => {
  assert.doesNotThrow(() => validateAnswer(classroomJob(), classroomAnswer()));
  // A dropped optional block is not a failure.
  const withPredict = classroomAnswer();
  withPredict.deck.slides[0].blocks = [{ kind: "recall" }];
  withPredict.deck.slides[0].script = `[[show 0]] ${narration("intro")}`;
  assert.doesNotThrow(() => validateAnswer(classroomJob(), withPredict));
});

test("a classroom answer is refused with a reason the model can act on", () => {
  const refuse = (answer: unknown, pattern: RegExp) =>
    assert.throws(() => validateAnswer(classroomJob(), answer), pattern);
  refuse(classroomAnswer({ requestId: "other" }), /Copy requestId exactly/);
  refuse(classroomAnswer({ knowledge: {} }), /remove "knowledge"/);
  refuse(classroomAnswer({ extra: 1 }), /remove "extra"/);
  const noDeck = classroomAnswer();
  delete noDeck.deck;
  refuse(noDeck, /Return requestId and deck/);
  refuse(classroomAnswer({ deck: "text" }), /The class cannot be used: .*JSON/);
  refuse(
    classroomAnswer({ deck: { ...deck(), complete: true } }),
    /must not contain "complete"/,
  );
  const unmarked = classroomAnswer();
  unmarked.deck.slides[1].script = narration("the idea");
  refuse(unmarked, /no \[\[show 0\]\] mark/);
  const oneCheck = classroomAnswer();
  delete oneCheck.deck.slides[2].check;
  refuse(oneCheck, /needs 2-5 checks/);
  refuse([], /bounded JSON object/);
  // A request without the id cannot be satisfied.
  assert.throws(() =>
    validateAnswer({ operation: "classroom", payload: {} }, classroomAnswer()),
  );
});

test("a classroom-turn reply is judged by the kind of the request", () => {
  const reply = { text: "Good.", resume: "continue" };
  assert.doesNotThrow(() => validateAnswer(turnJob("question"), reply));
  assert.doesNotThrow(() =>
    validateAnswer(turnJob("check"), { ...reply, verdict: "right" }),
  );
  assert.doesNotThrow(() =>
    validateAnswer(turnJob("question"), { ...reply, requestId: "t1" }),
  );
  const refuse = (job: J, answer: unknown, pattern: RegExp) =>
    assert.throws(() => validateAnswer(job, answer), pattern);
  refuse(turnJob("check"), reply, /needs a verdict/);
  refuse(
    turnJob("question"),
    { ...reply, verdict: "right" },
    /question reply has no verdict/,
  );
  refuse(turnJob("check"), { ...reply, verdict: "great" }, /needs a verdict/);
  refuse(
    turnJob("question"),
    { ...reply, requestId: "other" },
    /Copy requestId exactly/,
  );
  for (const key of ["knowledge", "complete", "outcome", "help"])
    refuse(
      turnJob("question"),
      { ...reply, [key]: true },
      /a classroom reply records nothing/,
    );
  refuse(turnJob("question"), { resume: "continue" }, /text/);
  refuse(turnJob("question"), { ...reply, resume: "skip" }, /resume/);
  refuse(turnJob("hint"), reply, /payload\.kind/);
  refuse(
    { operation: "classroom-turn", payload: { requestId: "t1" } },
    reply,
    /payload\.kind/,
  );
});

const intakeJob = (payload: J = {}) => ({
  operation: "topic-intake",
  payload: {
    requestId: "i1",
    conversation: [{ role: "learner", text: "I know what a queue is." }],
    ...payload,
  },
});
const intakeProfile = (over: J = {}): J => ({
  summary: "You know what a queue is; we'll focus on how it is used.",
  level: 1,
  knows: ["what a queue is"],
  gaps: ["using one in a breadth-first search"],
  misconceptions: [],
  focus: "Bridge the definition and spend the slides on breadth-first search.",
  ...over,
});

test("topic-intake is a registered operation with its own profile, opening and contract", () => {
  assert.ok(AI_OPERATIONS.includes("topic-intake"));
  assert.equal(AI_OPERATIONS.length, new Set(AI_OPERATIONS).size);
  const profile = taskProfile("topic-intake");
  assert.equal(profile.model, "opus");
  assert.equal(profile.effort, "medium");
  assert.equal(profile.timeoutMs, 120_000);
  const text: string = taskInstructions("topic-intake", {});
  assert.ok(text.length > 500);
  assert.ok(!text.includes("undefined"));
  assert.ok(text.includes("Return {requestId,profile}"));
  assert.ok(text.includes("payload.intakePolicy"));
  assert.ok(
    INTAKE_POLICY.includes("Never credit knowledge they did not state"),
  );
  assert.ok(INTAKE_POLICY.includes("never ask a follow-up"));
});

test("a topic-intake answer is judged against its request", () => {
  assert.doesNotThrow(() =>
    validateAnswer(intakeJob(), { requestId: "i1", profile: intakeProfile() }),
  );
  assert.doesNotThrow(() =>
    validateAnswer(intakeJob(), {
      requestId: "i1",
      profile: intakeProfile({
        followUp: "Which queue operations do you know?",
      }),
    }),
  );
  const refuse = (answer: unknown, pattern: RegExp, payload: J = {}) =>
    assert.throws(() => validateAnswer(intakeJob(payload), answer), pattern);
  refuse(
    { requestId: "other", profile: intakeProfile() },
    /The profile cannot be used: Copy requestId exactly/,
  );
  refuse(
    { requestId: "i1", profile: intakeProfile({ level: 4 }) },
    /level must be one of/,
  );
  refuse(
    { requestId: "i1", profile: intakeProfile({ followUp: "More?" }) },
    /Remove followUp/,
    {
      conversation: [
        { role: "learner", text: "Kind of." },
        { role: "tutor", text: "Which part?" },
        { role: "learner", text: "Not sure." },
      ],
    },
  );
  refuse({ profile: intakeProfile() }, /Return requestId and profile/);
});

test("the classroom prompts use the learner's profile when it is present", () => {
  assert.ok(CLASSROOM_POLICY.includes("payload.learnerWords"));
  assert.ok(CLASSROOM_POLICY.includes("supersedes payload.rating"));
  assert.ok(CLASSROOM_TURN_POLICY.includes("payload.learnerProfile"));
  assert.deepEqual(taskProfile("classroom-turn").stableKeys.slice(-1), [
    "learnerProfile",
  ]);
});
