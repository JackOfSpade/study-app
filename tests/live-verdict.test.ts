import assert from "node:assert/strict";
import test from "node:test";
import type { PlanCheck } from "../scripts/lib/class-plan-schema.mjs";
import {
  buildVerdictRequest,
  challengeRegrade,
  judgeCheck,
} from "../src/live-verdict";

const short: PlanCheck = {
  id: "c2",
  kind: "short",
  prompt: "Why is lookup fast?",
  answer: "The key is hashed to a bucket. No scan is needed.",
  answerTokens: ["bucket"],
};
const choice: PlanCheck = {
  id: "c3",
  kind: "choice",
  prompt: "Which is FIFO?",
  options: [
    { id: "a", text: "Stack" },
    { id: "b", text: "Queue" },
  ],
  correctId: "b",
  answer: "A queue.",
};

const good = (verdict: string, e1: boolean, e2: boolean, more = {}) => ({
  verdict,
  elements: [
    { id: "e1", met: e1, evidence: "a" },
    { id: "e2", met: e2, evidence: "b" },
  ],
  reasonForTutor: "because",
  ...more,
});

test("the request derives required elements from the key's answer line", () => {
  const req = buildVerdictRequest(short, "hashing", {
    hintLevel: 1,
    actualOutput: "3",
  });
  assert.deepEqual(req.check.requiredElements, [
    { id: "e1", text: "The key is hashed to a bucket." },
    { id: "e2", text: "No scan is needed." },
  ]);
  assert.equal(req.check.type, "short");
  assert.deepEqual(req.check.answerTokens, ["bucket"]);
  assert.equal(req.hintLevel, 1);
  assert.equal(req.actualOutput, "3");
  const c = buildVerdictRequest(choice, "b");
  assert.deepEqual(c.check.requiredElements, [
    { id: "e1", text: "Chooses option b: Queue" },
  ]);
  assert.equal(c.check.choiceOptions?.length, 2);
  assert.equal("actualOutput" in c, false);
});

test("judgeCheck returns the normalized verdict, correcting an inconsistent one", async () => {
  const req = buildVerdictRequest(short, "x");
  const out = await judgeCheck(req, async () => good("right", true, false));
  assert.equal(out.verdict, "partly");
});

test("judgeCheck retries once on an invalid reply, then falls back without throwing", async () => {
  const req = buildVerdictRequest(short, "x");
  let calls = 0;
  const second = await judgeCheck(req, async () =>
    ++calls === 1 ? { verdict: "nonsense" } : good("wrong", false, false),
  );
  assert.equal(calls, 2);
  assert.equal(second.verdict, "wrong");
  calls = 0;
  const failed = await judgeCheck(req, async () => {
    calls++;
    throw Error("offline");
  });
  assert.equal(calls, 2);
  assert.equal(failed.verdict, null);
  assert.equal(failed.fallback, true);
  assert.equal("reason" in failed && failed.reason, "offline");
});

test("a challenge re-grade changes the verdict only when a misjudged element is named", async () => {
  const req = buildVerdictRequest(short, "x");
  const previous = {
    verdict: "partly",
    elements: [
      { id: "e1", met: true, evidence: "a" },
      { id: "e2", met: false, evidence: "b" },
    ],
  };
  const sent: unknown[] = [];
  const named = await challengeRegrade(
    req,
    previous,
    "I said no scan",
    async (p) => {
      sent.push(p.challenge);
      return good("right", true, true, {
        changed: true,
        misjudgedElement: "e2",
      });
    },
  );
  assert.equal(named.verdict, "right");
  assert.equal(sent.length, 1);
  const pushback = await challengeRegrade(
    req,
    previous,
    "you are wrong",
    async () => good("right", true, true, { changed: true }),
  );
  assert.equal(pushback.verdict, "partly");
});
