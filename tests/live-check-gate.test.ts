import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyCheckPrompt,
  marksToClear,
  readPauseMs,
} from "../src/live-check-gate";
import type { GateMark } from "../src/live-check-gate";

test("readPauseMs is 3s plus 1.5s a line, capped at 20s", () => {
  assert.equal(readPauseMs(0), 3000);
  assert.equal(readPauseMs(1), 4500);
  assert.equal(readPauseMs(4), 9000);
  assert.equal(readPauseMs(11), 19500);
  assert.equal(readPauseMs(12), 20000);
  assert.equal(readPauseMs(500), 20000);
});

const LOCATE = [
  "Which line is wrong?",
  "Where is the bug?",
  "Where is the slow part of this loop?",
  "Find the bottleneck.",
  "Spot the mistake in this function.",
  "What is wrong with this code?",
  "What's wrong here?",
  "Which step causes the error?",
  "Which row is incorrect?",
  "Point to the line that is buggy.",
  "WHERE IS THE ERROR?",
  "Identify the off-by-one.",
  "Which part is slow?",
];
const PREDICT = [
  "What does it print?",
  "What will this function return?",
  "What value does x have at the end?",
  "Trace the loop for n = 3.",
  "How many times does the body run?",
  "What is the time complexity?",
  "What's the big O of this?",
  "What does the call output?",
  "What is the result after the loop?",
  "what will it log",
  "What is the space complexity here?",
  "What does this cost for n items?",
];
const COMPARE = [
  "Compare the two versions.",
  "List versus deque: which fits here?",
  "Which of A or B is faster?",
  "Compare their cost.",
  "A vs. B, which would you pick?",
  "What is the difference between the two?",
  "Which of these two approaches is simpler, the loop or the recursion?",
  "Compare the lookups.",
  "Which of the options is better or worse?",
  "Versus a set, what changes?",
  "which of the two or three do you prefer",
  "Compare and contrast them.",
];
const OTHER = [
  "Why do we need a queue here?",
  "Say in your own words what a deque is.",
  "When would you use this?",
  "Which data structure would you reach for?",
  "Why is the front removed first?",
  "Explain the idea back to me.",
  "What is a queue?",
  "Name one place a stack is used.",
  "Where is this pattern used in real systems?",
  "Describe what this function is for.",
  "What does FIFO mean?",
  "Find the sum of the first three numbers.",
];

for (const [kind, list] of Object.entries({
  locate: LOCATE,
  predict: PREDICT,
  compare: COMPARE,
  other: OTHER,
})) {
  test(`classifyCheckPrompt: ${kind}`, () => {
    for (const prompt of list)
      assert.equal(classifyCheckPrompt(prompt), kind, prompt);
  });
}

const mark = (
  id: string,
  kind: string,
  color = "accent",
  part?: string,
): GateMark => ({
  id,
  kind,
  color,
  targets: [{ exhibit: "x1", ...(part ? { part } : {}) }],
});

test("marksToClear: V1 verdict colours go for every kind", () => {
  for (const kind of ["other", "predict", "locate", "compare"] as const) {
    const out = marksToClear([mark("a", "box", "good", "l1")], kind);
    assert.equal(out.length, 1);
    assert.match(out[0].reason, /^V1/);
  }
  assert.match(
    marksToClear([mark("a", "underline", "bad")], "other")[0].reason,
    /^V1/,
  );
});

test("marksToClear: V2 strike and V3 arrow/label go for every kind", () => {
  assert.match(marksToClear([mark("s", "strike")], "other")[0].reason, /^V2/);
  assert.match(marksToClear([mark("r", "arrow")], "compare")[0].reason, /^V3/);
  assert.match(marksToClear([mark("t", "label")], "other")[0].reason, /^V3/);
});

test("marksToClear: V8 path marks go for predict only", () => {
  const marks = [mark("c", "circle", "accent", "l1"), mark("h", "highlight")];
  const predict = marksToClear(marks, "predict");
  assert.deepEqual(
    predict.map((c) => c.id),
    ["c", "h"],
  );
  assert.ok(predict.every((c) => c.reason.startsWith("V8")));
  assert.deepEqual(marksToClear(marks, "other"), []);
  assert.deepEqual(marksToClear(marks, "compare"), []);
});

test("marksToClear: V10 locate clears all but one whole-exhibit box", () => {
  const marks = [
    mark("whole", "box"),
    mark("whole2", "box"),
    mark("part", "box", "accent", "l2"),
    mark("u", "underline", "accent", "l2"),
    mark("b", "bracket", "accent", "l3"),
    mark("c", "circle"),
  ];
  const out = marksToClear(marks, "locate");
  assert.deepEqual(
    out.map((c) => c.id),
    ["whole2", "part", "u", "b", "c"],
  );
  assert.ok(out.every((c) => c.reason.startsWith("V10")));
});

test("marksToClear: locator accent marks stay for other/predict/compare", () => {
  const marks = [
    mark("b", "box", "accent", "l1"),
    mark("u", "underline", "accent", "l2"),
    mark("k", "bracket", "accent", "l3"),
  ];
  for (const kind of ["other", "predict", "compare"] as const)
    assert.deepEqual(marksToClear(marks, kind), []);
});

test("marksToClear: falls back to the mark key when it has no id", () => {
  const out = marksToClear(
    [{ key: "k7", kind: "strike", color: "accent", targets: [] }],
    "other",
  );
  assert.equal(out[0].id, "k7");
});

test("the enforced read pause is whole milliseconds, never over 20 s, and grows with the lines", () => {
  let last = 0;
  for (let lines = 0; lines <= 30; lines++) {
    const ms = readPauseMs(lines);
    assert.ok(Number.isInteger(ms) && ms >= 3000 && ms <= 20000, `${lines}`);
    assert.ok(ms >= last, `${lines}`);
    last = ms;
  }
  assert.equal(readPauseMs(Number.NaN), 3000);
  assert.equal(readPauseMs(-4), 3000);
  assert.equal(readPauseMs(Infinity), 3000);
  assert.equal(readPauseMs(2.9), 6000);
});
