import assert from "node:assert/strict";
import test from "node:test";
import {
  blockGeometry,
  blockSpans,
  clampBubble,
  REVEAL_DONE,
  newLineIndexes,
  currentBlock,
  keySeekTime,
  lightShare,
  locateTime,
  nearestTick,
  pointerTime,
  stageOf,
  timeOf,
  timelineTicks,
  revealedLineCount,
  timelineTotal,
} from "../src/classroom-typing";

test("revealedLineCount shows nothing before the span and every line by REVEAL_DONE", () => {
  assert.equal(revealedLineCount(10, 20, 9.99, 4), 0);
  assert.equal(revealedLineCount(10, 20, 10, 4), 1);
  assert.equal(revealedLineCount(10, 20, 10 + 10 * REVEAL_DONE, 4), 4);
  assert.equal(revealedLineCount(10, 20, 500, 4), 4);
  assert.equal(
    revealedLineCount(5, 5, 5, 3),
    3,
    "a zero-length span shows all",
  );
  assert.equal(revealedLineCount(10, 20, 15, 0), 0);
  let last = 0;
  for (let t = 9; t <= 21; t += 0.05) {
    const n = revealedLineCount(10, 20, t, 7);
    assert.ok(n >= last && n <= 7);
    last = n;
  }
});

test("newLineIndexes marks only the lines a build adds", () => {
  assert.deepEqual(newLineIndexes(undefined, ["a", "b"]), [0, 1]);
  assert.deepEqual(newLineIndexes([], ["a"]), [0]);
  assert.deepEqual(newLineIndexes(["a", "c"], ["a", "b", "c"]), [1]);
  assert.deepEqual(
    newLineIndexes(
      ["def f():", "  return 1"],
      ["def f():", "  x = 1", "  return x"],
    ),
    [1, 2],
  );
  // A line between two identical lines is matched once, not twice.
  assert.deepEqual(newLineIndexes(["}", "}"], ["}", "x", "}"]), [1]);
  assert.deepEqual(newLineIndexes(["a"], ["a"]), []);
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
