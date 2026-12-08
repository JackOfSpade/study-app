import assert from "node:assert/strict";
import test from "node:test";
import {
  blockGeometry,
  blockSpans,
  clampBubble,
  TYPING_DONE,
  codeEdit,
  keyDelayMs,
  naturalTypingMs,
  snapToWordEnd,
  currentBlock,
  keySeekTime,
  lightShare,
  locateTime,
  nearestTick,
  pointerTime,
  stageOf,
  timeOf,
  timelineTicks,
  timelineTotal,
  typedCount,
  typingMask,
} from "../src/classroom-typing";

test("codeEdit keeps the common start and end and retypes the middle", () => {
  assert.deepEqual(codeEdit("abcXYZdef", "abc12def"), {
    at: 3,
    remove: 3,
    insert: "12",
  });
  assert.deepEqual(codeEdit("same", "same"), { at: 4, remove: 0, insert: "" });
  assert.deepEqual(codeEdit("", "new"), { at: 0, remove: 0, insert: "new" });
  assert.deepEqual(codeEdit("old", ""), { at: 0, remove: 3, insert: "" });
  // Applying the edit always gives the target text.
  for (const [a, b] of [
    ["aaa", "aa"],
    ["aa", "aaa"],
    ["x = 1\nprint(x)", "x = 1\ny = 2\nprint(x)"],
    ["abab", "ab"],
  ]) {
    const e = codeEdit(a, b);
    assert.equal(a.slice(0, e.at) + e.insert + a.slice(e.at + e.remove), b);
  }
});

test("typedCount is 0 before the span starts", () => {
  assert.equal(typedCount(10, 20, 9.99, 50), 0);
  assert.equal(typedCount(10, 20, 0, 50), 0);
  assert.equal(typedCount(10, 20, 10, 50), 0);
});

test("typedCount is the whole text at 90% of the span and after", () => {
  assert.equal(typedCount(10, 20, 19, 50), 50);
  assert.equal(typedCount(10, 20, 19.5, 50), 50);
  assert.equal(typedCount(10, 20, 500, 50), 50);
  assert.ok(typedCount(10, 20, 18.9, 50) < 50);
});

test("typedCount never goes backwards and stays within the length", () => {
  let last = 0;
  for (let t = 9; t <= 22; t += 0.05) {
    const n = typedCount(10, 20, t, 37);
    assert.ok(n >= last, `t=${t}: ${n} < ${last}`);
    assert.ok(n >= 0 && n <= 37);
    last = n;
  }
  assert.equal(last, 37);
  assert.ok(typedCount(10, 20, 14.5, 100) > 0, "typing is under way midway");
});

test("typedCount with a zero-length span shows everything from the start", () => {
  assert.equal(typedCount(5, 5, 4.9, 12), 0);
  assert.equal(typedCount(5, 5, 5, 12), 12);
  assert.equal(typedCount(5, 5, 9, 12), 12);
  assert.equal(typedCount(5, 5, 5, 0), 0);
});

test("typingMask types only the changed middle of a build", () => {
  const from = "a = 1\nprint(a)";
  const to = "a = 1\nb = 2\nprint(a)";
  const span = { start: 10, end: 20 };
  const early = typingMask(from, to, span, 10);
  // A person adds the line after the end of "a = 1": "\nb = 2" is 6
  // characters starting at 5; none typed yet.
  assert.deepEqual(early, { hideFrom: 5, hideTo: 11, caret: 5 });
  const done = typingMask(from, to, span, 19);
  assert.equal(done.hideFrom, done.hideTo);
  assert.equal(done.caret, null);
  const before = typingMask(from, to, span, 9);
  assert.equal(before.caret, null);
  const whole = typingMask(undefined, "abc", span, 10);
  assert.deepEqual(whole, { hideFrom: 0, hideTo: 3, caret: 0 });
});

test("blockSpans runs from each mark to the next mark or the end", () => {
  assert.deepEqual(blockSpans([2, 5, null], 9), [
    { start: 2, end: 5 },
    { start: 5, end: 9 },
    null,
  ]);
  assert.deepEqual(blockSpans([5, 2], 9), [
    { start: 5, end: 9 },
    { start: 2, end: 5 },
  ]);
});

test("currentBlock is the block whose span holds the time", () => {
  const spans = blockSpans([2, 5], 9);
  assert.equal(currentBlock(spans, 1, 9), -1);
  assert.equal(currentBlock(spans, 2, 9), 0);
  assert.equal(currentBlock(spans, 4.9, 9), 0);
  assert.equal(currentBlock(spans, 5, 9), 1);
  assert.equal(currentBlock(spans, 9, 9), 1);
});

const D = [10, 20, 30];

test("timeline total and time <-> (slide, offset) conversion", () => {
  assert.equal(timelineTotal(D), 60);
  assert.deepEqual(locateTime(D, 0), { slide: 0, offset: 0 });
  assert.deepEqual(locateTime(D, 9.5), { slide: 0, offset: 9.5 });
  assert.deepEqual(locateTime(D, 10), { slide: 1, offset: 0 });
  assert.deepEqual(locateTime(D, 35), { slide: 2, offset: 5 });
  assert.deepEqual(locateTime(D, 60), { slide: 2, offset: 30 });
  assert.deepEqual(locateTime(D, 999), { slide: 2, offset: 30 });
  assert.deepEqual(locateTime(D, -4), { slide: 0, offset: 0 });
  assert.equal(timeOf(D, 2, 5), 35);
  assert.equal(timeOf(D, 1, 99), 30);
});

test("a slide of no length keeps the moment at its start", () => {
  assert.deepEqual(locateTime([0, 5], 0), { slide: 0, offset: 0 });
  assert.deepEqual(locateTime([0, 5], 3), { slide: 1, offset: 3 });
  assert.deepEqual(locateTime([0, 0, 0], 0), { slide: 0, offset: 0 });
  assert.deepEqual(locateTime([4, 0, 6], 4), { slide: 1, offset: 0 });
});

test("blockGeometry gives each slide its share of the width", () => {
  const first = blockGeometry(D, 0);
  assert.equal(first.left, 0);
  assert.ok(Math.abs(first.width - 100 / 6) < 1e-9);
  const second = blockGeometry(D, 1);
  assert.ok(Math.abs(second.left - 100 / 6) < 1e-9);
  assert.ok(Math.abs(second.width - 100 / 3) < 1e-9);
  assert.deepEqual(blockGeometry(D, 2), { left: 50, width: 50 });
  assert.deepEqual(blockGeometry([0, 0], 1), { left: 50, width: 50 });
});

test("pointerTime maps x to seconds and clamps", () => {
  assert.equal(pointerTime(100, 200, D), 30);
  assert.equal(pointerTime(-5, 200, D), 0);
  assert.equal(pointerTime(500, 200, D), 60);
  assert.equal(pointerTime(10, 0, D), 0);
});

test("ticks sit at the end of checked slides and the start of detours", () => {
  const ticks = timelineTicks(D, [
    { check: false },
    { check: true, detour: "loops" },
    { check: false },
  ]);
  assert.deepEqual(
    ticks.map((t) => [t.kind, t.slide, t.at, t.label]),
    [
      ["detour", 1, 10, "Detour: loops"],
      ["check", 1, 30, "Check"],
    ],
  );
});

test("nearestTick finds a tick within 6px, the closest one", () => {
  const ticks = timelineTicks(D, [
    { check: true },
    { check: true },
    { check: false },
  ]);
  // 600px wide over 60s: 10 px a second; ticks at x=100 and x=300.
  assert.equal(nearestTick(ticks, 104, 600, 60)?.slide, 0);
  assert.equal(nearestTick(ticks, 294, 600, 60)?.slide, 1);
  assert.equal(nearestTick(ticks, 107, 600, 60), undefined);
  assert.equal(nearestTick(ticks, 200, 600, 60), undefined);
  assert.equal(nearestTick([], 200, 600, 60), undefined);
});

test("clampBubble keeps the bubble inside the slider", () => {
  assert.equal(clampBubble(5, 80, 400), 0);
  assert.equal(clampBubble(200, 80, 400), 160);
  assert.equal(clampBubble(399, 80, 400), 320);
  assert.equal(clampBubble(10, 500, 400), 0);
});

test("keySeekTime covers arrows, page keys, home and end", () => {
  assert.equal(keySeekTime("ArrowLeft", D, 1, 12), 7);
  assert.equal(keySeekTime("ArrowLeft", D, 0, 2), 0);
  assert.equal(keySeekTime("ArrowRight", D, 1, 12), 17);
  assert.equal(keySeekTime("ArrowRight", D, 2, 58), 60);
  assert.equal(keySeekTime("Home", D, 1, 12), 0);
  assert.equal(keySeekTime("End", D, 1, 12), 60);
  assert.equal(keySeekTime("PageDown", D, 0, 3), 10);
  assert.equal(keySeekTime("PageDown", D, 2, 3), 60);
  assert.equal(keySeekTime("PageUp", D, 1, 15), 10);
  assert.equal(keySeekTime("PageUp", D, 1, 10), 0);
  assert.equal(keySeekTime("Tab", D, 1, 12), undefined);
});

test("stageOf maps methods to stage colours", () => {
  assert.equal(stageOf(undefined).color, "#64748b");
  assert.equal(stageOf("worked-example").color, stageOf("analogy").color);
  assert.equal(stageOf("predict-trace").color, stageOf("trace-table").color);
  assert.equal(stageOf("parsons").color, stageOf("smaller-steps").color);
  assert.notEqual(stageOf("write-it").color, stageOf("contrast-case").color);
  const colours = new Set(
    [
      undefined,
      "worked-example",
      "predict-trace",
      "faded-example",
      "write-it",
      "contrast-case",
    ].map((m) => stageOf(m).color),
  );
  assert.equal(colours.size, 6);
});

test("lightShare is the narration before the first reveal", () => {
  assert.equal(lightShare([null, 4, 2], 10), 0.2);
  assert.equal(lightShare([null], 10), 0);
  assert.equal(lightShare([20], 10), 1);
  assert.equal(lightShare([1], 0), 0);
});

// --- human typing pace ------------------------------------------------------

const CODE = "def total(items):\n    return sum(items)\n";

test("keyDelayMs: a new line is slower than a word, indentation is quick, brackets are slower than letters", () => {
  assert.ok(keyDelayMs("r", "\n") > keyDelayMs("o", "r") * 2);
  assert.ok(keyDelayMs(" ", " ") < 50);
  assert.ok(keyDelayMs("(", "l") > keyDelayMs("o", "r"));
  assert.ok(keyDelayMs("\n", "x") > keyDelayMs("x", "y"));
});

test("typing has an uneven rhythm, not a constant rate", () => {
  const span = { start: 0, end: 1000 };
  const gaps: number[] = [];
  let last = 0;
  let lastT = 0;
  for (let t = 0; t <= 900; t += 0.05) {
    const n = typedCount(span.start, span.end, t, CODE.length, CODE);
    if (n !== last) {
      gaps.push(t - lastT);
      lastT = t;
      last = n;
    }
  }
  assert.ok(Math.max(...gaps) > 2.5 * Math.min(...gaps.slice(1)));
});

test("typedCount with text is monotonic, bounded and done by TYPING_DONE", () => {
  for (const end of [3, 10, 40, 400]) {
    let last = 0;
    for (let t = -1; t <= end + 5; t += end / 500) {
      const n = typedCount(0, end, t, CODE.length, CODE);
      assert.ok(n >= last && n <= CODE.length, `end=${end} t=${t}`);
      last = n;
    }
    assert.equal(
      typedCount(0, end, end * TYPING_DONE, CODE.length, CODE),
      CODE.length,
    );
    assert.ok(
      typedCount(0, end, end * TYPING_DONE - 0.01, CODE.length, CODE) <=
        CODE.length,
    );
  }
});

test("a long span is typed at natural speed then held, finishing early", () => {
  const natural = naturalTypingMs(CODE) / 1000;
  const end = 600;
  const done = natural * 1.8;
  assert.ok(done < end * TYPING_DONE * 0.5);
  assert.equal(typedCount(0, end, done + 0.01, CODE.length, CODE), CODE.length);
  assert.ok(typedCount(0, end, done * 0.5, CODE.length, CODE) < CODE.length);
  // Not typed at a crawl across the whole span.
  assert.ok(typedCount(0, end, end * 0.2, CODE.length, CODE) === CODE.length);
});

test("a short span still finishes by TYPING_DONE, hurried", () => {
  const end = 2;
  assert.ok(naturalTypingMs(CODE) / 1000 > end);
  assert.equal(
    typedCount(0, end, end * TYPING_DONE, CODE.length, CODE),
    CODE.length,
  );
  assert.ok(typedCount(0, end, end * 0.85, CODE.length, CODE) < CODE.length);
});

test("codeEdit puts a line between two identical lines where a person types it", () => {
  const e = codeEdit("foo\nend", "foo\nbar\nend");
  assert.deepEqual(e, { at: 3, remove: 0, insert: "\nbar" });
  const f = codeEdit("a\nb\nb\nc", "a\nb\nX\nb\nc");
  assert.equal(
    "a\nb\nb\nc".slice(0, f.at) + f.insert + "a\nb\nb\nc".slice(f.at),
    "a\nb\nX\nb\nc",
  );
  assert.equal(
    f.insert[0],
    "\n",
    "typed after the end of a line, not mid-line",
  );
  assert.deepEqual(codeEdit("one two", "one three two"), {
    at: 4,
    remove: 0,
    insert: "three ",
  });
  assert.deepEqual(codeEdit("abc", "abcd"), { at: 3, remove: 0, insert: "d" });
  assert.deepEqual(codeEdit("abcXYZdef", "abc12def"), {
    at: 3,
    remove: 3,
    insert: "12",
  });
  // An added line above a line that starts the same way is not typed inside it.
  const g = codeEdit("x\nend", "x\nensure\nend");
  assert.ok(g.at <= 1 + 0 || g.insert[0] === "\n" || g.insert.endsWith("\n"));
  assert.equal(
    "x\nend".slice(0, g.at) + g.insert + "x\nend".slice(g.at),
    "x\nensure\nend",
  );
});

test("snapToWordEnd finishes the word being typed", () => {
  assert.equal(snapToWordEnd("return total", 3), 6);
  assert.equal(snapToWordEnd("return total", 6), 6);
  assert.equal(snapToWordEnd("return total", 8), 12);
  assert.equal(snapToWordEnd("a(b)", 2), 2);
  assert.equal(snapToWordEnd("abc", 0), 0);
  assert.equal(snapToWordEnd("abc", 99), 3);
});

test("typingMask with wordStop never rests mid-word", () => {
  const to = "alpha beta gamma";
  const span = { start: 0, end: 600 };
  for (let t = 0; t < 40; t += 0.25) {
    const plain = typingMask(undefined, to, span, t);
    const stop = typingMask(undefined, to, span, t, true);
    assert.ok(stop.hideFrom >= plain.hideFrom);
    const n = stop.hideFrom;
    assert.ok(
      !(n > 0 && n < to.length && /\w/.test(to[n - 1]) && /\w/.test(to[n])),
      `t=${t} n=${n}`,
    );
  }
});
