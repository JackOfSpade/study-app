import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_OPERATIONS,
  CHECK_VERDICT_POLICY,
  taskInstructions,
  validateAnswer,
} from "../scripts/lib/ai-contracts.mjs";

const payload = {
  check: {
    id: "c1",
    prompt: "p",
    type: "recall_definition",
    requiredElements: [
      { id: "e1", text: "one" },
      { id: "e2", text: "two" },
    ],
    answerTokens: [],
    rubric: { right: "r", partly: "p", wrong: "w" },
  },
  answer: "one",
};

test("check-verdict is a registered operation once, with its own opening and policy", () => {
  assert.equal(AI_OPERATIONS.filter((op) => op === "check-verdict").length, 1);
  const text = taskInstructions("check-verdict", {});
  assert.match(text, /^Judge one learner's spoken or written answer/);
  assert.ok(text.includes(CHECK_VERDICT_POLICY));
  assert.ok(
    text.includes("never reveal the key") ||
      text.includes("Never reveal the key"),
  );
  assert.ok(text.includes("cash for cache"));
});

test("check-verdict answers are validated by the verdict normalizer", () => {
  const job = { operation: "check-verdict", payload };
  const ok = {
    verdict: "partly",
    elements: [
      { id: "e1", met: true, evidence: "one" },
      { id: "e2", met: false, evidence: "" },
    ],
    reasonForTutor: "Missed two.",
  };
  assert.doesNotThrow(() => validateAnswer(job, ok));
  assert.throws(
    () =>
      validateAnswer(job, {
        ...ok,
        elements: [{ id: "zz", met: true, evidence: "" }, ok.elements[1]],
      }),
    /The verdict cannot be used: .*zz/,
  );
});
