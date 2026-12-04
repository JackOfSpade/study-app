import assert from "node:assert/strict";
import test from "node:test";
import {
  PLAN_POLICY,
  checkRouteOrder,
  normalizePlanAnswer,
} from "../scripts/lib/path-plan.mjs";
import {
  AI_OPERATIONS,
  taskInstructions,
  validateAnswer,
  // @ts-expect-error Direct .mjs contract test.
} from "../scripts/lib/ai-contracts.mjs";
// @ts-expect-error Direct .mjs gateway test.
import { taskProfile } from "../scripts/claude-gateway.mjs";

const payload = {
  requestId: "plan-1",
  topics: [
    { key: "PY:T01", done: true, needs: [] },
    { key: "PY:T02", done: false, needs: ["PY:T01"] },
    { key: "TS:T01", done: false, needs: [] },
    { key: "PY:T03", done: false, needs: ["PY:T01", "PY:T02"] },
    { key: "PY:T16", done: false, needs: ["PY:T01"] },
  ],
  last: "PY:T16",
};
const answer = (order: string[], extra: Record<string, unknown> = {}) => ({
  requestId: "plan-1",
  order,
  testFirst: [],
  learner: { summary: "New to Python.", works: [], struggles: [] },
  change: "",
  rationale: "Start with arrays.",
  ...extra,
});

test("a route holds every unfinished topic once, prerequisites first, the last topic last", () => {
  const good = ["TS:T01", "PY:T02", "PY:T03", "PY:T16"];
  assert.deepEqual(checkRouteOrder(good, payload), good);
  assert.throws(
    () => checkRouteOrder(["PY:T02", "PY:T03", "PY:T16"], payload),
    /missing TS:T01/,
  );
  assert.throws(
    () => checkRouteOrder(["PY:T01", ...good], payload),
    /already done/,
  );
  assert.throws(
    () => checkRouteOrder(["TS:T01", "PY:T03", "PY:T02", "PY:T16"], payload),
    /PY:T02 must come before PY:T03/,
  );
  assert.throws(
    () => checkRouteOrder(["TS:T01", "PY:T02", "PY:T16", "PY:T03"], payload),
    /PY:T16 must be the last topic/,
  );
  assert.throws(() => checkRouteOrder([...good, "TS:T01"], payload), /twice/);
  assert.throws(
    () => checkRouteOrder([...good, "PE:T99"], payload),
    /not an unfinished topic/,
  );
  assert.throws(
    () => checkRouteOrder(good, { ...payload, pinned: "PY:T02" }),
    /in progress and must stay first/,
  );
});

test("a plan answer is rebuilt field by field against its request", () => {
  const order = ["PY:T02", "TS:T01", "PY:T03", "PY:T16"];
  const plan = normalizePlanAnswer(
    answer(order, {
      testFirst: ["TS:T01", "TS:T01"],
      change: "  Moved TypeScript later.  ",
    }),
    payload,
  );
  assert.deepEqual(plan.order, order);
  assert.deepEqual(plan.testFirst, ["TS:T01"]);
  assert.equal(plan.change, "Moved TypeScript later.");
  assert.throws(
    () => normalizePlanAnswer({ ...answer(order), requestId: "x" }, payload),
    /requestId/,
  );
  assert.throws(
    () =>
      normalizePlanAnswer(answer(order, { testFirst: ["PY:T01"] }), payload),
    /testFirst may name only unfinished topics/,
  );
  assert.throws(
    () => normalizePlanAnswer(answer(order, { notes: "x" }), payload),
    /Unknown key "notes"/,
  );
  assert.throws(
    () =>
      normalizePlanAnswer(
        answer(order, { learner: { summary: "", works: [], struggles: [] } }),
        payload,
      ),
    /learner.summary/,
  );
  assert.throws(
    () =>
      normalizePlanAnswer(answer(order, { change: "x".repeat(241) }), payload),
    /change must be 0-240/,
  );
});

test("plan-path is a registered operation with its own profile, opening and validator", () => {
  assert.ok(AI_OPERATIONS.includes("plan-path"));
  const profile = taskProfile("plan-path");
  assert.equal(`${profile.model}/${profile.effort}`, "opus/high");
  assert.deepEqual(profile.stableKeys, ["planPolicy"]);
  const text: string = taskInstructions("plan-path", {});
  assert.ok(text.includes("Plan one learner's route"));
  assert.ok(text.includes("payload.planPolicy"));
  assert.ok(PLAN_POLICY.includes("Self-report"));
  const job = { operation: "plan-path", payload };
  assert.doesNotThrow(() =>
    validateAnswer(job, answer(["TS:T01", "PY:T02", "PY:T03", "PY:T16"])),
  );
  assert.throws(
    () => validateAnswer(job, answer(["PY:T03", "PY:T02", "TS:T01", "PY:T16"])),
    /The route cannot be used: PY:T02 must come before PY:T03/,
  );
});
