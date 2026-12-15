import assert from "node:assert/strict";
import { test } from "node:test";
import { createVerdictJudge } from "../src/live-judge-host";
import { judgeCheck } from "../src/live-verdict";
import type { VerdictRequest } from "../src/live-verdict";

const request: VerdictRequest = {
  check: {
    id: "c1",
    prompt: "Why?",
    type: "short",
    requiredElements: [{ id: "e1", text: "Because." }],
    answerTokens: [],
    rubric: { right: "r", partly: "p", wrong: "w" },
  },
  answer: "because",
} as VerdictRequest;

test("the judge passes the request to the transport and returns its reply", async () => {
  const seen: unknown[] = [];
  const judge = createVerdictJudge(async (payload) => {
    seen.push(payload);
    return { ok: 1 };
  });
  assert.deepEqual(await judge(request), { ok: 1 });
  assert.deepEqual(seen, [request]);
});

test("a bridge failure never throws and yields the controller's fallback", async () => {
  let calls = 0;
  const judge = createVerdictJudge(async () => {
    calls++;
    throw new Error("bridge unavailable");
  });
  assert.equal(await judge(request), null);
  const result = await judgeCheck(request, judge);
  assert.equal(result.fallback, true);
  assert.equal(result.verdict, null);
  assert.ok(calls >= 2);
});

test("a synchronous throw from the transport is also contained", async () => {
  const judge = createVerdictJudge(() => {
    throw new Error("boom");
  });
  assert.equal(await judge(request), null);
});
