import assert from "node:assert/strict";
import test from "node:test";
import {
  applyClassPlanCheck,
  classPlanCheckPrompt,
} from "../scripts/lib/class-plan-check.mjs";

const plan = {
  v: 1,
  title: "Queues",
  points: [
    { id: "p1", facts: ["A false fact."], exhibits: ["x1"], check: "c1" },
    { id: "p2", facts: ["A true fact."], exhibits: [] },
  ],
  exhibits: [{ id: "x1", block: { kind: "code", code: "q = []" } }],
  checks: [
    {
      id: "c1",
      kind: "choice",
      prompt: "Which?",
      options: [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ],
      correctId: "a",
      answer: "A.",
    },
  ],
};
const answer = { requestId: "r", text: "Queues", plan };
const fix = (item) => ({ problem: `about ${item.id}`, item });
const any = () => true;

test("the check sends the plan alone, under a system text that never varies", () => {
  const first = classPlanCheckPrompt(answer);
  assert.equal(first.user, JSON.stringify(plan));
  assert.equal(classPlanCheckPrompt({ plan: { v: 1 } }).system, first.system);
});

test("a correction replaces the one item it names and leaves the writer's answer alone", () => {
  const point = { ...plan.points[0], facts: ["A true statement."] };
  const key = { ...plan.checks[0], correctId: "b", answer: "B." };
  const done = applyClassPlanCheck(
    answer,
    { fixes: [fix(point), fix(key)] },
    any,
  );
  assert.deepEqual(done.answer.plan.points, [point, plan.points[1]]);
  assert.deepEqual(done.answer.plan.checks, [key]);
  assert.deepEqual(done.changes, ["p1: about p1", "c1: about c1"]);
  assert.deepEqual(done.skipped, []);
  assert.deepEqual(plan.points[0].facts, ["A false fact."]);
});

test("no fixes, or a fix that changes nothing, keeps the writer's answer itself", () => {
  for (const fixes of [[], [fix(structuredClone(plan.points[0]))]]) {
    const done = applyClassPlanCheck(answer, { fixes }, any);
    assert.equal(done.answer, answer);
    assert.deepEqual(done.changes, []);
  }
});

test("a correction may not reshape the class, and a bad one never loses the good ones", () => {
  const [point] = plan.points,
    [exhibit] = plan.exhibits,
    [check] = plan.checks;
  const good = { ...plan.points[1], facts: ["Still true, and clearer."] };
  const done = applyClassPlanCheck(
    answer,
    {
      fixes: [
        fix({ ...point, exhibits: [] }),
        fix({ ...point, check: "c2" }),
        fix({ ...exhibit, block: { kind: "table" } }),
        fix({ ...check, kind: "short" }),
        fix({ ...check, options: [check.options[0]] }),
        fix({ id: "p9", facts: [] }),
        fix({ id: "title", facts: [] }),
        { problem: "no item" },
        null,
        fix(good),
      ],
    },
    any,
  );
  assert.deepEqual(done.answer.plan.points, [point, good]);
  assert.deepEqual(done.answer.plan.exhibits, plan.exhibits);
  assert.deepEqual(done.answer.plan.checks, plan.checks);
  assert.equal(done.changes.length, 1);
  assert.equal(done.skipped.length, 9);
});

test("a correction the plan's validator refuses is left out", () => {
  const long = { ...plan.points[0], facts: ["x".repeat(50)] };
  const fine = { ...plan.points[1], facts: ["Short."] };
  const done = applyClassPlanCheck(
    answer,
    { fixes: [fix(long), fix(fine)] },
    (next) => next.points.every((p) => p.facts[0].length < 40),
  );
  assert.deepEqual(done.answer.plan.points, [plan.points[0], fine]);
  assert.equal(done.skipped.length, 1);
});

test("a reply that is not a list of fixes is refused, so the caller keeps the writer's plan", () => {
  for (const reply of [null, [], { verdict: "ok" }, { fixes: "none" }])
    assert.throws(() => applyClassPlanCheck(answer, reply, any), /fixes/);
});

test("a correction that leaves out the writer's walkthrough or check authoring keeps them", () => {
  const walk = { orient: "Walks the list.", executionOrder: ["L1"], beats: [] };
  const authored = {
    ...plan,
    exhibits: [{ ...plan.exhibits[0], walkthrough: walk }],
    checks: [
      {
        ...plan.checks[0],
        questionType: "predict_output",
        answerParts: ["x1.L1"],
      },
    ],
  };
  const ans = { requestId: "r", text: "Queues", plan: authored };
  const { walkthrough: _w, ...bareExhibit } = authored.exhibits[0];
  const {
    questionType: _q,
    answerParts: _a,
    ...bareCheck
  } = authored.checks[0];
  const done = applyClassPlanCheck(
    ans,
    {
      fixes: [
        fix({ ...bareExhibit, block: { kind: "code", code: "q = deque()" } }),
        fix({ ...bareCheck, answer: "B." }),
      ],
    },
    any,
  );
  assert.deepEqual(done.answer.plan.exhibits[0].walkthrough, walk);
  assert.equal(done.answer.plan.exhibits[0].block.code, "q = deque()");
  assert.equal(done.answer.plan.checks[0].questionType, "predict_output");
  assert.deepEqual(done.answer.plan.checks[0].answerParts, ["x1.L1"]);
  assert.equal(done.answer.plan.checks[0].answer, "B.");
});
