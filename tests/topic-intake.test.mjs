import assert from "node:assert/strict";
import test from "node:test";
import {
  INTAKE_LIMITS,
  normalizeIntakeAnswer,
  normalizeTopicProfile,
} from "../scripts/lib/topic-intake.mjs";
import { INTAKE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import { validateAnswer } from "../scripts/lib/ai-contracts.mjs";

const topic = {
  track: "PY",
  id: "T01",
  name: "Binary trees",
  depth: "D1",
  objectives: [{ id: "o1", description: "Traverse a tree" }],
};
const first = (over = {}) => ({
  requestId: "r1",
  topic,
  conversation: [{ role: "learner", text: "I know what a binary tree is." }],
  intakePolicy: "policy",
  ...over,
});
const profile = (over = {}) => ({
  summary: "You know what a binary tree is; we'll focus on traversal.",
  level: 1,
  knows: ["what a binary tree is"],
  demonstrated: [],
  gaps: ["in-order traversal"],
  misconceptions: [],
  focus: "Bridge the definition and spend the slides on traversal.",
  ...over,
});
const refuse = (value, payload, pattern) =>
  assert.throws(() => normalizeTopicProfile(value, payload), pattern);

test("a valid profile passes and is rebuilt without unknown keys", () => {
  const out = normalizeTopicProfile(profile(), first());
  assert.deepEqual(out, profile());
  assert.throws(
    () => normalizeTopicProfile({ ...profile(), mastery: true }, first()),
    /unknown key "mastery"/,
  );
  const answer = normalizeIntakeAnswer(
    { requestId: "r1", profile: profile() },
    first(),
  );
  assert.deepEqual(Object.keys(answer), ["requestId", "profile"]);
  assert.throws(
    () =>
      normalizeIntakeAnswer(
        { requestId: "r1", profile: profile(), extra: 1 },
        first(),
      ),
    /remove "extra"/,
  );
  // Values are trimmed and the result is a fresh object.
  const input = profile({ summary: "  You know it.  " });
  const rebuilt = normalizeTopicProfile(input, first());
  assert.equal(rebuilt.summary, "You know it.");
  assert.notEqual(rebuilt, input);
  assert.notEqual(rebuilt.knows, input.knows);
});

test("each field limit is enforced", () => {
  const long = (n) => "x".repeat(n);
  assert.equal(INTAKE_LIMITS.summary[1], 400);
  assert.doesNotThrow(() =>
    normalizeTopicProfile(profile({ summary: long(400) }), first()),
  );
  refuse(profile({ summary: long(401) }), first(), /summary must be 1-400/);
  refuse(profile({ summary: "  " }), first(), /summary must be 1-400/);
  refuse(profile({ summary: 5 }), first(), /summary must be a string/);
  for (const level of [-1, 4, 1.5, "2", undefined])
    refuse(profile({ level }), first(), /level must be one of 0, 1, 2, 3/);
  assert.doesNotThrow(() =>
    normalizeTopicProfile(profile({ level: 0 }), first()),
  );
  assert.doesNotThrow(() =>
    normalizeTopicProfile(profile({ level: 3 }), first()),
  );
  const many = (n) => Array.from({ length: n }, (_, i) => `item ${i}`);
  assert.doesNotThrow(() =>
    normalizeTopicProfile(profile({ gaps: many(6), knows: many(6) }), first()),
  );
  refuse(profile({ gaps: many(7) }), first(), /gaps may hold at most 6/);
  refuse(profile({ knows: many(7) }), first(), /knows may hold at most 6/);
  refuse(
    profile({ misconceptions: many(5) }),
    first(),
    /misconceptions may hold at most 4/,
  );
  refuse(profile({ gaps: [long(201)] }), first(), /gaps\[0\] must be 1-200/);
  refuse(profile({ knows: [""] }), first(), /knows\[0\] must be 1-200/);
  assert.doesNotThrow(() =>
    normalizeTopicProfile(
      profile({ demonstrated: many(6).map((item) => item.repeat(20)) }),
      first(),
    ),
  );
  refuse(
    profile({ demonstrated: many(7) }),
    first(),
    /demonstrated may hold at most 6/,
  );
  refuse(
    profile({ demonstrated: [""] }),
    first(),
    /demonstrated\[0\] must be 1-300/,
  );
  refuse(profile({ misconceptions: [7] }), first(), /must be a string/);
  refuse(profile({ gaps: "none" }), first(), /gaps must be an array/);
  refuse(profile({ focus: long(601) }), first(), /focus must be 1-600/);
  refuse(profile({ focus: "" }), first(), /focus must be 1-600/);
  refuse(profile({ summary: "a\u0000b" }), first(), /control characters/);
  refuse("text", first(), /JSON object/);
  refuse([], first(), /JSON object/);
});

test("the answer must carry the request's requestId", () => {
  assert.throws(
    () =>
      normalizeIntakeAnswer(
        { requestId: "other", profile: profile() },
        first(),
      ),
    /Copy requestId exactly/,
  );
  assert.throws(
    () => normalizeIntakeAnswer({ profile: profile() }, first()),
    /Return requestId and profile/,
  );
  const job = { operation: "topic-intake", payload: first() };
  assert.doesNotThrow(() =>
    validateAnswer(job, { requestId: "r1", profile: profile() }),
  );
  assert.throws(
    () => validateAnswer(job, { requestId: "x", profile: profile() }),
    /The profile cannot be used: Copy requestId exactly/,
  );
});

test("followUp is allowed once before teaching, then dropped", () => {
  const ask = profile({ followUp: "Which part of a tree do you know?" });
  assert.equal(
    normalizeTopicProfile(ask, first()).followUp,
    "Which part of a tree do you know?",
  );
  // Once the first question was answered, move on with the conservative profile.
  assert.equal(
    "followUp" in
      normalizeTopicProfile(
        ask,
        first({
          conversation: [
            { role: "learner", text: "I kind of know it." },
            { role: "tutor", text: "What do you know about it?" },
            { role: "learner", text: "Not much." },
          ],
        }),
      ),
    false,
  );
  assert.deepEqual(INTAKE_LIMITS.conversation, [1, 40]);
  refuse(
    ask,
    first({
      classResult: {
        title: "Trees",
        checks: [{ prompt: "Why?", verdict: "right" }],
        questions: [],
      },
    }),
    /class result is present/,
  );
  refuse(
    profile({ followUp: "x".repeat(301) }),
    first(),
    /followUp must be 1-300/,
  );
  refuse(profile({ followUp: "" }), first(), /followUp must be 1-300/);
  // null means no question, wherever it appears.
  const none = profile({ followUp: null });
  assert.equal("followUp" in normalizeTopicProfile(none, first()), false);
  assert.doesNotThrow(() =>
    normalizeTopicProfile(
      none,
      first({ conversation: [{ role: "tutor", text: "Q?" }] }),
    ),
  );
  // Without a followUp, a later turn is unaffected.
  assert.doesNotThrow(() =>
    normalizeTopicProfile(
      profile(),
      first({ conversation: [{ role: "tutor", text: "Q?" }] }),
    ),
  );
});

test("the intake policy starts teaching after at most one clarification", () => {
  assert.match(INTAKE_POLICY, /Ask at most one followUp before teaching/);
  assert.match(INTAKE_POLICY, /do not ask another pre-class question/);
  assert.match(
    INTAKE_POLICY,
    /demonstrated list only from that class evidence/,
  );
  assert.match(INTAKE_POLICY, /demonstrated, gaps, misconceptions/);
});
