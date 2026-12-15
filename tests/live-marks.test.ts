// The marks of a live class as data, and the strokes each one becomes
// (src/live-marks.ts). Pure: rectangles in, pen strokes out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { MarkSpec } from "../scripts/lib/live-tutor.mjs";
import {
  bracketPath,
  rectContains,
  rectsIntersect,
  verdict,
} from "../src/hand/geometry";
import type { PrintedRect, Rect } from "../src/hand/geometry";
import { createHand } from "../src/hand/hand";
import { writeText, writingSize } from "../src/hand/write";
import {
  MARKS_ON_SCREEN_MAX,
  addMark,
  buildMark as buildMarkTimed,
  clearMarks,
  crowds,
  dropExhibitMarks,
  dropMark,
  emptyMarks,
  LABEL_REACH,
  bracketMeant,
  estimateLabelSize,
  markExhibits,
  markTargets,
  otherMark,
  stepsInRect,
  stepsWithin,
} from "../src/live-marks";
import type { LiveMark, MarkDrawing, MeasuredMark } from "../src/live-marks";

/** `buildMark` with its place search on a stopped clock, so where a label
 * goes never depends on how busy the machine is (the search has a deadline,
 * `PLACE_DEADLINE_MS`). Tests of that deadline pass their own clock. */
const buildMark = (
  ...[mark, measured, hand, options]: Parameters<typeof buildMarkTimed>
) => buildMarkTimed(mark, measured, hand, { clock: () => 0, ...options });

const spec = (extra: Partial<MarkSpec> = {}): MarkSpec => ({
  kind: "circle",
  targets: [{ exhibit: "x1", part: "L1" }],
  color: "accent",
  ...extra,
});

test("marks are numbered in the order they were made, and a reused id takes the old mark's place", () => {
  let book = emptyMarks();
  const first = addMark(book, spec({ id: "m1" }));
  book = first.book;
  assert.equal(first.mark.key, "k1");
  book = addMark(book, spec()).book;
  const again = addMark(book, spec({ id: "m1", kind: "box" }));
  assert.deepEqual(
    again.book.list.map((m) => [m.key, m.id, m.kind]),
    [
      ["k2", undefined, "circle"],
      ["k3", "m1", "box"],
    ],
  );
  assert.equal(again.book.made, 3);
  // The book handed in is never changed.
  assert.equal(book.list.length, 2);
});

test("clearing takes one mark by the tutor's id, or all of them, and keeps the count", () => {
  let book = emptyMarks();
  book = addMark(book, spec({ id: "m1" })).book;
  book = addMark(book, spec({ id: "m2" })).book;
  book = addMark(book, spec()).book;
  assert.deepEqual(
    clearMarks(book, "m1").list.map((m) => m.key),
    ["k2", "k3"],
  );
  assert.deepEqual(clearMarks(book, "all"), { list: [], made: 3 });
  assert.equal(addMark(clearMarks(book, "all"), spec()).mark.key, "k4");
  assert.deepEqual(
    dropMark(book, "k2").list.map((m) => m.key),
    ["k1", "k3"],
  );
});

test("marks go with the exhibit they are on, an arrow with either of its ends", () => {
  let book = emptyMarks();
  book = addMark(book, spec()).book;
  book = addMark(
    book,
    spec({
      kind: "arrow",
      targets: [],
      from: { exhibit: "x1", part: "L1" },
      to: { exhibit: "x2", quote: "cost" },
    }),
  ).book;
  book = addMark(book, spec({ targets: [{ exhibit: "x3" }] })).book;
  assert.deepEqual(markExhibits(book.list[1]), ["x1", "x2"]);
  assert.equal(markTargets(book.list[1]).length, 2);
  assert.deepEqual(
    dropExhibitMarks(book, "x2").list.map((m) => m.key),
    ["k1", "k3"],
  );
  assert.deepEqual(
    dropExhibitMarks(book, "x1").list.map((m) => m.key),
    ["k3"],
  );
});

test("only so many marks stay up: the oldest go first", () => {
  let book = emptyMarks();
  for (let i = 0; i < MARKS_ON_SCREEN_MAX + 3; i++)
    book = addMark(book, spec()).book;
  assert.equal(book.list.length, MARKS_ON_SCREEN_MAX);
  assert.equal(book.list[0].key, "k4");
  assert.equal(book.made, MARKS_ON_SCREEN_MAX + 3);
});

// --- the shape of a mark ---------------------------------------------------

const HAND = createHand("voice-one");
const BOUNDS: Rect = { x: 0, y: 0, w: 900, h: 600 };
const WORD: Rect = { x: 200, y: 200, w: 90, h: 20 };
const one = (box: Rect = WORD, lines: Rect[] = [box]): MeasuredMark => ({
  targets: [{ box, lines }],
});
const mark = (extra: Partial<LiveMark> = {}): LiveMark => ({
  key: "k1",
  kind: "circle",
  targets: [{ exhibit: "x1", part: "L1" }],
  color: "accent",
  ...extra,
});
const build = (m: LiveMark, measured: MeasuredMark, hand = HAND) =>
  buildMark(m, measured, hand, { bounds: BOUNDS });

test("every kind draws something on its target, and the ink is where it was meant to be", () => {
  for (const kind of [
    "circle",
    "box",
    "underline",
    "highlight",
    "strike",
    "bracket",
  ] as const) {
    const drawing = build(mark({ kind }), one());
    assert.ok(drawing, kind);
    assert.ok(drawing.plan.strokes.length >= 1, kind);
    assert.ok(drawing.plan.duration > 0, kind);
    assert.equal(drawing.verdict.verdict, "on_target", kind);
    assert.deepEqual(drawing.target, WORD);
    for (const stroke of drawing.plan.strokes)
      for (const p of stroke.points)
        assert.ok(Number.isFinite(p.x + p.y + p.t), kind);
  }
});

test("a loop and a box go round the target; a highlight lies on it; an underline under it", () => {
  const circle = build(mark(), one())!;
  assert.ok(rectContains(circle.bounds, WORD), "the loop holds the word");
  const box = build(mark({ kind: "box" }), one())!;
  assert.ok(rectContains(box.bounds, WORD));
  const highlight = build(mark({ kind: "highlight" }), one())!;
  assert.ok(highlight.plan.strokes.every((s) => s.style === "marker"));
  assert.ok(rectsIntersect(highlight.bounds, WORD));
  const under = build(mark({ kind: "underline" }), one())!;
  const midY = under.bounds.y + under.bounds.h / 2;
  assert.ok(midY > WORD.y + WORD.h - 4, "under the text");
  assert.ok(midY < WORD.y + WORD.h + 12);
  const strike = build(mark({ kind: "strike" }), one())!;
  const strikeY = strike.bounds.y + strike.bounds.h / 2;
  assert.ok(strikeY > WORD.y && strikeY < WORD.y + WORD.h, "through the text");
});

test("the same mark, hand and rectangles give the same strokes; another key or hand does not", () => {
  const a = build(mark(), one());
  const b = build(mark(), one());
  assert.deepEqual(a, b);
  assert.notDeepEqual(build(mark({ key: "k2" }), one())?.plan, a?.plan);
  assert.notDeepEqual(
    build(mark(), one(), createHand("voice-two"))?.plan,
    a?.plan,
  );
  // Moved, it is the same mark at the new place.
  const moved = build(mark(), one({ ...WORD, x: WORD.x + 100 }))!;
  assert.equal(moved.plan.strokes.length, a!.plan.strokes.length);
  assert.ok(Math.abs(moved.bounds.x - a!.bounds.x - 100) < 0.01);
  assert.ok(Math.abs(moved.bounds.w - a!.bounds.w) < 0.01);
});

test("text that wraps is underlined and highlighted line by line", () => {
  const lines: Rect[] = [
    { x: 300, y: 100, w: 200, h: 20 },
    { x: 100, y: 124, w: 400, h: 20 },
    { x: 100, y: 148, w: 120, h: 20 },
  ];
  const box: Rect = { x: 100, y: 100, w: 400, h: 68 };
  const under = build(mark({ kind: "underline" }), one(box, lines))!;
  assert.equal(under.plan.strokes.length, 3);
  const high = build(mark({ kind: "highlight" }), one(box, lines))!;
  assert.equal(high.plan.strokes.length, 3);
  // One after another, with the pen lifted between.
  const starts = under.plan.strokes.map((s) => s.points[0].t);
  assert.deepEqual(
    starts,
    [...starts].sort((p, q) => p - q),
  );
  assert.ok(starts[1] > under.plan.strokes[0].points.at(-1)!.t);
});

test("parts next to each other get one loop; parts far apart get one each", () => {
  const near: MeasuredMark = {
    targets: [
      { box: { x: 100, y: 100, w: 120, h: 20 }, lines: [] },
      { box: { x: 100, y: 124, w: 140, h: 20 }, lines: [] },
    ],
  };
  const far: MeasuredMark = {
    targets: [
      { box: { x: 100, y: 100, w: 60, h: 20 }, lines: [] },
      { box: { x: 500, y: 400, w: 60, h: 20 }, lines: [] },
    ],
  };
  const two = mark({
    kind: "box",
    targets: [
      { exhibit: "x1", part: "L1" },
      { exhibit: "x1", part: "L2" },
    ],
  });
  const strokesOf = (m: MeasuredMark) => {
    // A hand that draws a box in one stroke, so strokes count boxes.
    for (let i = 0; i < 50; i++) {
      const hand = createHand(`h${i}`);
      if (hand.boxStrokes === 1)
        return build(two, m, hand)!.plan.strokes.length;
    }
    throw new Error("no one-stroke hand found");
  };
  assert.equal(strokesOf(near), 1);
  assert.equal(strokesOf(far), 2);
});

test("an arrow runs from one target toward the other and ends with a head", () => {
  const from: Rect = { x: 100, y: 100, w: 80, h: 30 };
  const to: Rect = { x: 500, y: 300, w: 80, h: 30 };
  const arrow = mark({
    kind: "arrow",
    targets: [],
    from: { exhibit: "x1", part: "a" },
    to: { exhibit: "x1", part: "b" },
  });
  const drawing = build(arrow, {
    targets: [],
    from: { box: from, lines: [] },
    to: { box: to, lines: [] },
  })!;
  assert.ok(drawing.plan.strokes.length >= 2, "a shaft and a head");
  const shaft = drawing.plan.strokes[0].points;
  const near = (p: { x: number; y: number }, r: Rect) =>
    Math.hypot(p.x - (r.x + r.w / 2), p.y - (r.y + r.h / 2));
  assert.ok(near(shaft[0], from) < near(shaft[0], to));
  assert.ok(near(shaft.at(-1)!, to) < near(shaft.at(-1)!, from));
  assert.deepEqual(drawing.target, { x: 100, y: 100, w: 480, h: 230 });
  // The two ends in the same place leave nothing to draw.
  assert.equal(
    build(arrow, {
      targets: [],
      from: { box: from, lines: [] },
      to: { box: from, lines: [] },
    }),
    undefined,
  );
  assert.equal(build(arrow, { targets: [] }), undefined);
});

test("a bracket stands on the side asked for", () => {
  const left = build(mark({ kind: "bracket", side: "left" }), one())!;
  const right = build(mark({ kind: "bracket", side: "right" }), one())!;
  const top = build(mark({ kind: "bracket", side: "top" }), one())!;
  assert.ok(left.bounds.x + left.bounds.w / 2 < WORD.x);
  assert.ok(right.bounds.x + right.bounds.w / 2 > WORD.x + WORD.w);
  assert.ok(top.bounds.y + top.bounds.h / 2 < WORD.y);
  // Left when no side is given.
  const plain = build(mark({ kind: "bracket" }), one())!;
  assert.ok(plain.bounds.x + plain.bounds.w / 2 < WORD.x);
});

test("a label is placed beside its target, clear of it and inside the layer", () => {
  const label = mark({ kind: "label", text: "the pivot", side: "right" });
  const drawing = build(label, one())!;
  assert.ok(drawing.label);
  const box = drawing.label!;
  assert.equal(box.text, "the pivot");
  assert.equal(box.side, "right");
  assert.ok(!rectsIntersect(box, WORD));
  assert.ok(rectContains(BOUNDS, box));
  assert.ok(Math.abs(box.rotate) <= 2.5);
  // A label is its words and nothing else: right beside its target it needs
  // no leader; one is drawn only when the label had to be put further off.
  assert.equal(box.strokes[0], 0, "no shape of its own before the words");
  assert.ok(box.strokes[1] > box.strokes[0], "the words are written");
  assert.ok(drawing.plan.strokes.length - box.strokes[1] <= 1);
  // The same key leans the same way every time.
  assert.equal(build(label, one())!.label!.rotate, box.rotate);
  // At the layer's right edge it goes to another side instead of off the page.
  const edge = build(label, one({ x: 820, y: 200, w: 70, h: 20 }))!;
  assert.ok(rectContains(BOUNDS, edge.label!));
  assert.notEqual(edge.label!.side, "right");
});

test("any mark can carry text, placed clear of its own ink and of other labels", () => {
  const circle = build(mark({ text: "here" }), one())!;
  assert.ok(circle.label);
  const ink = build(mark(), one())!.bounds;
  assert.ok(!rectsIntersect(circle.label!, ink));
  const taken = { x: circle.label!.x, y: circle.label!.y, w: 80, h: 30 };
  const second = buildMark(mark({ text: "here" }), one(), HAND, {
    bounds: BOUNDS,
    obstacles: [taken],
  })!;
  assert.ok(!rectsIntersect(second.label!, taken));
  // The label is placed by the size its own handwriting takes.
  const size = estimateLabelSize("here");
  assert.equal(circle.label!.w, size.w);
  assert.equal(circle.label!.h, size.h);
});

test("a target with no size, or a label with nowhere to go, draws nothing", () => {
  assert.equal(build(mark(), { targets: [] }), undefined);
  assert.equal(
    build(mark(), one({ x: Number.NaN, y: 0, w: 10, h: 10 })),
    undefined,
  );
  assert.equal(
    buildMark(
      mark({ kind: "label", text: "too wide for the page" }),
      one(),
      HAND,
      {
        bounds: { x: 0, y: 0, w: 60, h: 40 },
      },
    ),
    undefined,
  );
});

// --- handwritten labels ------------------------------------------------------

/** Every point of the plan's strokes in `[from, to)`. */
const pointsOf = (drawing: MarkDrawing, [from, to]: readonly number[]) =>
  drawing.plan.strokes.slice(from, to).flatMap((stroke) => stroke.points);

test("a label is the size of its handwriting at 15 px, whatever hand writes it", () => {
  for (const text of ["the pivot", "x", "a -> b", "O(n log n)"]) {
    assert.deepEqual(estimateLabelSize(text), writingSize(text, 15));
    assert.deepEqual(estimateLabelSize(text, 2), writingSize(text, 30));
  }
  // Longer words take more room.
  assert.ok(estimateLabelSize("the pivot").w > estimateLabelSize("x").w);
  // And the label is placed by exactly that box.
  for (const hand of [HAND, createHand("voice-two")]) {
    const drawing = buildMark(
      mark({ kind: "label", text: "the pivot", side: "right" }),
      one(),
      hand,
      { bounds: BOUNDS },
    )!;
    assert.equal(drawing.label!.w, estimateLabelSize("the pivot").w);
    assert.equal(drawing.label!.h, estimateLabelSize("the pivot").h);
  }
});

test("a mark's words are strokes of its plan, written after the mark's own strokes", () => {
  const plain = build(mark(), one())!;
  const drawing = build(mark({ text: "here" }), one())!;
  const label = drawing.label!;
  const [from, to] = label.strokes;
  // The loop comes first, unchanged; the words follow it.
  assert.equal(from, plain.plan.strokes.length);
  assert.deepEqual(drawing.plan.strokes.slice(0, from), plain.plan.strokes);
  assert.equal(to, drawing.plan.strokes.length, "nothing after the words");
  assert.ok(to - from >= 4, "a word is many strokes");
  // In time too: the first word stroke starts after the loop is done.
  const loopEnd = Math.max(
    ...plain.plan.strokes.flatMap((s) => s.points.map((p) => p.t)),
  );
  const words = pointsOf(drawing, label.strokes);
  assert.ok(Math.min(...words.map((p) => p.t)) > loopEnd);
  assert.ok(drawing.plan.duration >= Math.max(...words.map((p) => p.t)));
  // The words are ordinary pen ink, not marker.
  for (const stroke of drawing.plan.strokes.slice(from, to))
    assert.notEqual(stroke.style, "marker");
  // The bounds hold the label.
  assert.ok(rectContains(drawing.bounds, label));
});

test("a label's strokes stay inside its box, but for the small lean", () => {
  for (const key of ["k1", "k2", "k3", "k4", "k5"]) {
    for (const kind of ["label", "circle", "underline"] as const) {
      const drawing = build(
        mark({ key, kind, text: "the pivot", side: "right" }),
        one(),
      )!;
      const label = drawing.label!;
      // Turned at most 2.5 degrees about the middle: a corner moves by at
      // most half the width times sin(2.5°), plus a little for the height.
      const lean =
        (label.w / 2) * Math.sin((2.5 * Math.PI) / 180) +
        (label.h / 2) * (1 - Math.cos((2.5 * Math.PI) / 180)) +
        1;
      for (const p of pointsOf(drawing, label.strokes)) {
        assert.ok(p.x >= label.x - lean && p.x <= label.x + label.w + lean);
        assert.ok(p.y >= label.y - lean && p.y <= label.y + label.h + lean);
      }
    }
  }
});

test("a label set further off draws its leader after the words, toward the target", () => {
  // Room only in a gap well below the target: the label has to stand off.
  const taken: Rect[] = [
    { x: 0, y: 0, w: 900, h: 260 },
    { x: 0, y: 260, w: 120, h: 40 },
    { x: 370, y: 260, w: 530, h: 40 },
  ];
  const drawing = buildMark(
    mark({ kind: "label", text: "pivot", side: "bottom" }),
    one(),
    HAND,
    { bounds: BOUNDS, obstacles: taken },
  )!;
  const label = drawing.label!;
  assert.equal(label.strokes[0], 0);
  const leaders = drawing.plan.strokes.slice(label.strokes[1]);
  assert.equal(leaders.length, 1, "one leader");
  const words = pointsOf(drawing, label.strokes);
  const leader = leaders[0].points;
  // Drawn after the last word stroke ends.
  assert.ok(leader[0].t > Math.max(...words.map((p) => p.t)));
  // From the label toward the word it names.
  const start = leader[0];
  const end = leader[leader.length - 1];
  const centre = { x: WORD.x + WORD.w / 2, y: WORD.y + WORD.h / 2 };
  assert.ok(
    Math.hypot(end.x - centre.x, end.y - centre.y) <
      Math.hypot(start.x - centre.x, start.y - centre.y),
  );
});

test("a label keeps clear of its target and of other labels, by its written size", () => {
  const text = "a fairly long label";
  const size = estimateLabelSize(text);
  const first = build(
    mark({ kind: "label", text, side: "right" }),
    one(),
  )!.label!;
  assert.ok(!rectsIntersect(first, WORD));
  // A second label on the same target with the first as an obstacle goes
  // somewhere else, clear of both.
  const second = buildMark(
    mark({ key: "k2", kind: "label", text, side: "right" }),
    one(),
    HAND,
    { bounds: BOUNDS, obstacles: [first] },
  )!.label!;
  assert.ok(!rectsIntersect(second, first));
  assert.ok(!rectsIntersect(second, WORD));
  assert.equal(second.w, size.w);
  assert.equal(second.h, size.h);
  // A circle's words keep clear of the loop and the word inside it.
  const circle = build(mark({ text }), one())!;
  assert.ok(!rectsIntersect(circle.label!, build(mark(), one())!.bounds));
});

test("characters with no letter are wiped in, in layer pixels and on the plan's clock", () => {
  const text = "a 🙂 b";
  const m = mark({ text });
  const drawing = build(m, one())!;
  const label = drawing.label!;
  const writing = writeText(text, HAND, m.key, { px: 15 });
  assert.equal(writing.wipes.length, 1);
  assert.equal(label.wipes.length, 1);
  const [wipe] = label.wipes;
  const [own] = writing.wipes;
  assert.equal(wipe.text, "🙂");
  // Moved to where the label stands.
  assert.ok(Math.abs(wipe.x - (own.x + label.x)) < 1e-9);
  assert.ok(Math.abs(wipe.y - (own.y + label.y)) < 1e-9);
  assert.equal(wipe.w, own.w);
  assert.equal(wipe.size, own.size);
  // Inside the label's box.
  assert.ok(rectContains(label, wipe));
  // Timed after the loop, by the same amount the words' strokes moved.
  const offset =
    drawing.plan.strokes[label.strokes[0]].points[0].t -
    writing.plan.strokes[0].points[0].t;
  assert.ok(offset > 0);
  assert.ok(Math.abs(wipe.from - (own.from + offset)) < 1e-6);
  assert.ok(Math.abs(wipe.to - (own.to + offset)) < 1e-6);
  assert.ok(wipe.to > wipe.from);
  assert.ok(wipe.to <= drawing.plan.duration + 1e-6);
  // A label of plain letters wipes nothing.
  assert.deepEqual(build(mark({ text: "a - b" }), one())!.label!.wipes, []);
});

test("the same key writes the same words the same way; another key or hand varies", () => {
  const text = "the pivot";
  const a = build(mark({ kind: "label", text }), one())!;
  const b = build(mark({ kind: "label", text }), one())!;
  assert.deepEqual(a.plan, b.plan);
  assert.deepEqual(a.label, b.label);
  const words = (d: MarkDrawing) =>
    d.plan.strokes.slice(d.label!.strokes[0], d.label!.strokes[1]);
  assert.notDeepEqual(
    words(build(mark({ key: "k2", kind: "label", text }), one())!),
    words(a),
  );
  assert.notDeepEqual(
    words(
      build(mark({ kind: "label", text }), one(), createHand("voice-two"))!,
    ),
    words(a),
  );
  // Moved, the same words at the new place.
  const moved = build(
    mark({ kind: "label", text }),
    one({ ...WORD, y: WORD.y + 50 }),
  )!;
  assert.equal(words(moved).length, words(a).length);
});

// --- words written where the page is empty --------------------------------------

/** A paragraph round WORD: the line it is on, the lines above and below,
 * and a short last line. */
const PARAGRAPH: Rect[] = [
  { x: 40, y: 176, w: 600, h: 20 },
  { x: 40, y: 200, w: 600, h: 20 },
  { x: 40, y: 224, w: 600, h: 20 },
  { x: 40, y: 248, w: 260, h: 20 },
];

/** The strokes drawn after a mark's words: its leader, if it has one. */
const afterWords = (drawing: MarkDrawing) =>
  drawing.plan.strokes.slice(drawing.label!.strokes[1]);

test("a mark's words in a paragraph go to empty space nearby, not over the next line", () => {
  for (const kind of ["underline", "circle", "highlight", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "starts empty" }),
      one(),
      HAND,
      { bounds: BOUNDS, content: PARAGRAPH },
    )!;
    const label = drawing.label!;
    for (const line of PARAGRAPH)
      assert.ok(!rectsIntersect(label, line), `${kind}: clear of the text`);
    assert.ok(!rectsIntersect(label, WORD), `${kind}: clear of its target`);
    assert.ok(rectContains(BOUNDS, label), `${kind}: inside the layer`);
    // Near: beside a line end or the paragraph, not across the page.
    const dx = Math.max(
      0,
      label.x - (WORD.x + WORD.w),
      WORD.x - (label.x + label.w),
    );
    const dy = Math.max(
      0,
      label.y - (WORD.y + WORD.h),
      WORD.y - (label.y + label.h),
    );
    assert.ok(Math.hypot(dx, dy) < 400, `${kind}: near its target`);
    // A loop round a word in a paragraph reaches into the lines above and
    // below: the words sit right against it and need no leader.
    if (kind === "circle") {
      assert.equal(afterWords(drawing).length, 0);
      continue;
    }
    // Written a line off, they are joined to what they name by one line.
    const leaders = afterWords(drawing);
    assert.equal(leaders.length, 1, `${kind}: a leader`);
    const start = leaders[0].points[0];
    const end = leaders[0].points[leaders[0].points.length - 1];
    const centre = { x: WORD.x + WORD.w / 2, y: WORD.y + WORD.h / 2 };
    assert.ok(
      Math.hypot(end.x - centre.x, end.y - centre.y) <
        Math.hypot(start.x - centre.x, start.y - centre.y),
      `${kind}: the leader runs toward the target`,
    );
  }
});

test("words written right beside a mark's ink need no leader", () => {
  const drawing = buildMark(
    mark({ kind: "underline", text: "here" }),
    one(),
    HAND,
    {
      bounds: BOUNDS,
      content: [],
    },
  )!;
  assert.equal(afterWords(drawing).length, 0);
  // The same with a page that leaves the place beside it free.
  const roomy = buildMark(
    mark({ kind: "underline", text: "here" }),
    one(),
    HAND,
    {
      bounds: BOUNDS,
      content: [{ x: 600, y: 400, w: 200, h: 20 }],
    },
  )!;
  assert.deepEqual(roomy.label, drawing.label);
  assert.equal(afterWords(roomy).length, 0);
});

test("with no empty space anywhere, the words go over the text but still clear of other labels", () => {
  // Everything but the target is printed.
  const full: Rect[] = [
    { x: 0, y: 0, w: 900, h: 200 },
    { x: 0, y: 220, w: 900, h: 380 },
    { x: 0, y: 200, w: 200, h: 20 },
    { x: 290, y: 200, w: 610, h: 20 },
  ];
  const taken: Rect = { x: 150, y: 226, w: 200, h: 30 };
  const drawing = buildMark(
    mark({ kind: "label", text: "pivot", side: "bottom" }),
    one(),
    HAND,
    { bounds: BOUNDS, obstacles: [taken], content: full },
  )!;
  const label = drawing.label!;
  assert.ok(!rectsIntersect(label, taken), "not over another label");
  assert.ok(!rectsIntersect(label, WORD), "not over its target");
  assert.ok(rectContains(BOUNDS, label));
  // Below is taken: it is over what it names, right by it, most of its
  // width over the named words themselves, and off their letters.
  assert.equal(label.side, "above");
  assert.ok(label.y + label.h <= WORD.y + 0.01);
  assert.ok(WORD.y - (label.y + label.h) <= 9);
  const shared =
    Math.min(label.x + label.w, WORD.x + WORD.w) - Math.max(label.x, WORD.x);
  assert.ok(shared >= Math.min(label.w, WORD.w) / 2);
});

test("the same page gives the same place, whatever order it was read in", () => {
  const options = (content: Rect[]) => ({ bounds: BOUNDS, content });
  const a = buildMark(
    mark({ text: "starts empty" }),
    one(),
    HAND,
    options(PARAGRAPH),
  )!;
  const b = buildMark(
    mark({ text: "starts empty" }),
    one(),
    HAND,
    options([...PARAGRAPH].reverse()),
  )!;
  assert.deepEqual(a.label, b.label);
  assert.deepEqual(a.plan, b.plan);
});

/** How far apart two rectangles are: 0 when they touch or overlap. */
const gapOf = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w)),
    Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h)),
  );
/** How far a point is from a rectangle: 0 on or inside it. */
const offBox = (p: { x: number; y: number }, r: Rect) =>
  Math.hypot(
    Math.max(0, r.x - p.x, p.x - (r.x + r.w)),
    Math.max(0, r.y - p.y, p.y - (r.y + r.h)),
  );

/** A long block of printed boxes round WORD (pictures, figure ink: no word
 * spaces known): one every 24 px, the whole page down; the only empty space
 * is far off at the right. */
const CODE: Rect[] = Array.from({ length: 25 }, (_, at) =>
  at === 8
    ? [
        { x: 20, y: 8 + at * 24, w: 180 - 2 - 20, h: 20 },
        { x: 292, y: 8 + at * 24, w: 500 - 292, h: 20 },
      ]
    : [{ x: 20, y: 8 + at * 24, w: 480 + (at % 3) * 20, h: 20 }],
).flat();
const CODE_WORD: Rect = { x: 180, y: 8 + 8 * 24, w: 110, h: 20 };

test("on a page crowded with pictures the words stay near what they name, over them if need be", () => {
  for (const kind of ["underline", "circle", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "thirty" }),
      one(CODE_WORD),
      HAND,
      { bounds: BOUNDS, content: CODE },
    )!;
    const label = drawing.label!;
    // The empty space at the right is far off, and no line reaches it
    // without slashing across the block: the words do not go there.
    assert.ok(
      gapOf(label, CODE_WORD) <= LABEL_REACH,
      `${kind}: near its target (${gapOf(label, CODE_WORD)})`,
    );
    assert.ok(
      !rectsIntersect(label, CODE_WORD),
      `${kind}: clear of its target`,
    );
    assert.ok(rectContains(BOUNDS, label), `${kind}: inside the layer`);
  }
});

/** Lines of body text round CODE_WORD, as runs of words with their word
 * spaces: a line every 30 px, and before row `paragraph` (when given) a
 * paragraph's gap of `gap` px between the lines. */
function bodyText(paragraph?: number, gap = 0) {
  const rows: Rect[] = Array.from({ length: 19 }, (_, at) => {
    const y =
      CODE_WORD.y +
      (at - 6) * 30 +
      (paragraph !== undefined && at >= paragraph ? gap - 10 : 0);
    const w = 480 + (at % 3) * 20;
    return at === 6
      ? [
          { x: 20, y, w: CODE_WORD.x - 2 - 20, h: 20 },
          { x: 292, y, w: 500 - 292, h: 20 },
        ]
      : [{ x: 20, y, w, h: 20 }];
  }).flat();
  return rows.map((line, at) => {
    const gaps: { x: number; w: number }[] = [];
    for (
      let x = line.x + 30 + ((at * 17) % 40);
      x + 7 < line.x + line.w;
      x += 44
    )
      if (!(
        line.y === CODE_WORD.y &&
        x + 7 > CODE_WORD.x &&
        x < CODE_WORD.x + CODE_WORD.w
      ))
        gaps.push({ x, w: 7 });
    return { ...line, gaps };
  });
}

/** Where a leader runs flat (flatter than about 35 degrees) beside a line of
 * print, within underlining distance of its letters (the middle 64% of the
 * line's box), for longer than a word space: there it reads as underlining
 * (or overlining) those words. */
function underlining(
  points: readonly { x: number; y: number }[],
  text: readonly (Rect & { gaps: readonly { x: number; w: number }[] })[],
  width: number,
): string | undefined {
  const near = 2 * 4 + width;
  for (const line of text) {
    const top = line.y + 0.15 * line.h - near;
    const foot = line.y + 0.82 * line.h + near;
    let run = 0;
    for (let at = 1; at < points.length; at += 1) {
      const a = points[at - 1];
      const b = points[at];
      const dx = Math.abs(b.x - a.x);
      const dy = Math.abs(b.y - a.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const beside =
        dy < dx * 0.7 &&
        mid.x > line.x &&
        mid.x < line.x + line.w &&
        mid.y > top &&
        mid.y < foot;
      run = beside ? run + Math.hypot(b.x - a.x, b.y - a.y) : 0;
      if (run > 10)
        return `runs ${Math.round(run)} px along the line at ${line.y} (near ${Math.round(mid.x)}, ${Math.round(mid.y)})`;
    }
  }
  return undefined;
}

test("on a page crowded with text the words go to empty room further off, joined by a line through no letters", () => {
  // A block like it, as lines of words set apart as body text is, with a
  // paragraph's gap a little under the target: too low for the words, but
  // room for a line to run out to the empty space at the right, well off
  // the letters above and below it.
  const text = bodyText(8, 21);
  for (const kind of ["underline", "circle", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "thirty" }),
      one(CODE_WORD),
      HAND,
      { bounds: BOUNDS, content: text },
    )!;
    const label = drawing.label!;
    for (const line of text)
      assert.ok(!rectsIntersect(label, line), `${kind}: not over the print`);
    assert.ok(rectContains(BOUNDS, label), `${kind}: inside the layer`);
    // Written beyond the reach, so joined to what it names by a line that
    // passes through no printed letters and ends on the target or its ink.
    assert.ok(gapOf(label, CODE_WORD) > LABEL_REACH, `${kind}: further off`);
    const leaders = afterWords(drawing);
    assert.equal(leaders.length, 1, `${kind}: one leader`);
    const ink = drawing.plan.strokes
      .slice(0, label.strokes[0])
      .flatMap((stroke) => stroke.points);
    const xs = [CODE_WORD.x, CODE_WORD.x + CODE_WORD.w, ...ink.map((p) => p.x)];
    const ys = [CODE_WORD.y, CODE_WORD.y + CODE_WORD.h, ...ink.map((p) => p.y)];
    const inked: Rect = {
      x: Math.min(...xs),
      y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs),
      h: Math.max(...ys) - Math.min(...ys),
    };
    for (const point of leaders[0].points)
      for (const line of text) {
        const inside =
          point.x > line.x + 1 &&
          point.x < line.x + line.w - 1 &&
          point.y > line.y + 3 &&
          point.y < line.y + line.h - 3;
        const inSpace = line.gaps.some(
          (gap) => point.x >= gap.x && point.x <= gap.x + gap.w,
        );
        // Where it arrives: on the target, or on the mark's own ink (a
        // loop runs over the words beside its target anyway).
        const onTarget = offBox(point, inked) <= 3;
        assert.ok(
          !inside || inSpace || onTarget,
          `${kind}: no letters struck at ${point.x}, ${point.y}`,
        );
      }
    const along = underlining(leaders[0].points, text, leaders[0].width);
    assert.ok(!along, `${kind}: the leader underlines no print: ${along}`);
  }
});

test("a leader never runs along the few pixels between two lines of print, where it reads as underlining them", () => {
  // A wall of body text with no paragraph gap: the only way out to the empty
  // space at the right is along the room between two lines. Rather than
  // that, the words go somewhere a plain line reaches, or (the last resort)
  // over the print beside their target.
  const text = bodyText();
  for (const kind of ["underline", "circle", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(CODE_WORD),
      HAND,
      { bounds: BOUNDS, content: text },
    )!;
    assert.ok(drawing.label, `${kind}: written`);
    for (const leader of afterWords(drawing)) {
      const along = underlining(leader.points, text, leader.width);
      assert.ok(!along, `${kind}: the leader underlines no print: ${along}`);
    }
  }
});

test("a leader ends at what it names, not in the line beside it", () => {
  for (const kind of ["underline", "highlight", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "starts empty" }),
      one(),
      HAND,
      { bounds: BOUNDS, content: PARAGRAPH },
    )!;
    const leaders = afterWords(drawing);
    if (!leaders.length) continue;
    const points = leaders[0].points;
    const end = points[points.length - 1];
    // The target, or the mark's own ink round it (an underline sits a few
    // pixels below the words).
    const named: Rect =
      kind === "label"
        ? WORD
        : { x: WORD.x - 6, y: WORD.y - 6, w: WORD.w + 12, h: WORD.h + 12 };
    assert.ok(
      offBox(end, named) <= 3,
      `${kind}: the leader reaches its target (${offBox(end, named)} px off)`,
    );
    // And it stops short of the next line of the paragraph it came from.
    const neighbours = PARAGRAPH.filter((line) => line.y !== WORD.y);
    for (const line of neighbours)
      assert.ok(
        offBox(end, line) > 0 || offBox(end, named) === 0,
        `${kind}: the leader does not end inside another line`,
      );
  }
});

test("words already written are kept where they were while that place is free", () => {
  const first = buildMark(
    mark({ kind: "underline", text: "starts empty" }),
    one(),
    HAND,
    { bounds: BOUNDS, content: PARAGRAPH },
  )!.label!;
  const keep = { x: first.x, y: first.y, side: first.side };
  // A taller layer and more printed elsewhere: the same place.
  const grown = buildMark(
    mark({ kind: "underline", text: "starts empty" }),
    one(),
    HAND,
    {
      bounds: { ...BOUNDS, h: 1200 },
      content: [...PARAGRAPH, { x: 0, y: 700, w: 900, h: 400 }],
      keep,
    },
  )!.label!;
  assert.deepEqual([grown.x, grown.y], [first.x, first.y]);
  // Something printed where they were: written afresh, clear of it.
  const under: Rect = { x: first.x, y: first.y, w: first.w, h: first.h };
  const moved = buildMark(
    mark({ kind: "underline", text: "starts empty" }),
    one(),
    HAND,
    { bounds: BOUNDS, content: [...PARAGRAPH, under], keep },
  )!.label!;
  assert.ok(!rectsIntersect(moved, under));
});

/** The points of a drawing's leader that lie in printed text other than
 * what it names (the target, with a few pixels round it where it arrives):
 * on the letters of a run, not in one of its word spaces. */
const leaderThroughText = (
  drawing: MarkDrawing,
  content: readonly PrintedRect[],
): number => {
  const arrival: Rect = {
    x: WORD.x - 3,
    y: WORD.y - 3,
    w: WORD.w + 6,
    h: WORD.h + 9,
  };
  let through = 0;
  for (const stroke of afterWords(drawing))
    for (const point of stroke.points)
      if (
        offBox(point, arrival) > 0 &&
        content.some(
          (rect) =>
            offBox(point, rect) === 0 &&
            !(rect.gaps ?? []).some(
              (gap) => point.x >= gap.x && point.x <= gap.x + gap.w,
            ),
        )
      )
        through += 1;
  return through;
};

/** A line of printed words: its run with a word space every `every` pixels
 * (6 wide), none inside WORD itself. */
const wordy = (line: Rect, every = 50, offset = 0): PrintedRect => {
  const gaps: { x: number; w: number }[] = [];
  for (let x = 40 + offset; x + 6 < line.x + line.w; x += every) {
    const inWord =
      line.y < WORD.y + WORD.h &&
      line.y + line.h > WORD.y &&
      x + 6 > WORD.x &&
      x < WORD.x + WORD.w;
    if (x > line.x && !inWord) gaps.push({ x, w: 6 });
  }
  return { ...line, gaps };
};

test("words at the end of the target's own short line need no leader through the words between", () => {
  // WORD, then one more word, ends its paragraph's last line; the next
  // paragraph starts too close below for words to fit between.
  const page: PrintedRect[] = [
    { x: 40, y: 152, w: 600, h: 20 },
    { x: 40, y: 176, w: 600, h: 20 },
    { x: 40, y: 200, w: 300, h: 20 },
    { x: 40, y: 236, w: 600, h: 20 },
    { x: 40, y: 260, w: 600, h: 20 },
    { x: 40, y: 284, w: 600, h: 20 },
  ].map((line) => wordy(line));
  for (const kind of ["underline", "circle", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(),
      HAND,
      { bounds: BOUNDS, content: page },
    )!;
    const label = drawing.label!;
    for (const line of page)
      assert.ok(!rectsIntersect(label, line), `${kind}: clear of the text`);
    // Wherever the words went, no line runs through printed words to them.
    assert.equal(leaderThroughText(drawing, page), 0, `${kind}: no strike`);
    const sameLine = label.y < WORD.y + WORD.h && label.y + label.h > WORD.y;
    if (!sameLine) continue;
    assert.ok(label.x >= 340, `${kind}: after the line's last word`);
    // Written on the same line, after the last word: a mark's own ink says
    // what they belong to, so no leader at all. Words alone, with a word
    // between them and what they name, would not say which word they are
    // about: they are joined to it, by a line bent round that word.
    assert.equal(
      afterWords(drawing).length,
      kind === "label" ? 1 : 0,
      `${kind}: a leader only for words alone`,
    );
  }
  // An underline's words go there: the nearest empty place that needs no
  // line through the text.
  const underline = buildMark(
    mark({ kind: "underline", text: "an important note" }),
    one(),
    HAND,
    { bounds: BOUNDS, content: page },
  )!;
  const label = underline.label!;
  assert.ok(label.y < WORD.y + WORD.h && label.y + label.h > WORD.y);
  assert.equal(afterWords(underline).length, 0);
});

test("words alone right after their target on its line need no leader", () => {
  // WORD ends its line: words written just after it sit beside it.
  const page: PrintedRect[] = [
    { x: 40, y: 152, w: 600, h: 20 },
    { x: 40, y: 176, w: 600, h: 20 },
    { x: 40, y: 200, w: 250, h: 20 },
    { x: 40, y: 236, w: 600, h: 20 },
  ].map((line) => wordy(line));
  const drawing = buildMark(
    mark({ kind: "label", text: "an important note" }),
    one(),
    HAND,
    { bounds: BOUNDS, content: page },
  )!;
  const label = drawing.label!;
  assert.ok(label.y < WORD.y + WORD.h && label.y + label.h > WORD.y);
  assert.ok(label.x - (WORD.x + WORD.w) <= 20, `beside it (${label.x})`);
  assert.equal(afterWords(drawing).length, 0);
});

test("a leader that must cross lines passes between their words, never through the letters", () => {
  // A dense paragraph round WORD; the only empty room is past its end,
  // three lines below, so the leader has to cross the lines between.
  const lines: Rect[] = [];
  for (let y = 104; y <= 296; y += 24) lines.push({ x: 40, y, w: 600, h: 20 });
  lines.push({ x: 40, y: 320, w: 120, h: 20 });
  // Word spaces that line up somewhere under WORD: the leader finds them.
  const page = lines.map((line) => wordy(line, 50));
  for (const kind of ["underline", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(),
      HAND,
      { bounds: { x: 0, y: 0, w: 680, h: 400 }, content: page },
    )!;
    assert.equal(leaderThroughText(drawing, page), 0, `${kind}: no strike`);
    const leaders = afterWords(drawing);
    if (leaders.length) {
      const points = leaders[0].points;
      const xs = points.map((p) => p.x);
      // Straight down (or up) through one column of spaces.
      assert.ok(Math.max(...xs) - Math.min(...xs) < 4, `${kind}: one column`);
    }
  }
  // Spaces that never line up (each line's set off from the last): no
  // column is clear, and no leader is drawn through the letters instead.
  const ragged = lines.map((line, at) => wordy(line, 50, (at * 17) % 50));
  for (const kind of ["underline", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(),
      HAND,
      { bounds: { x: 0, y: 0, w: 680, h: 400 }, content: ragged },
    )!;
    const label = drawing.label!;
    const crossesLines = afterWords(drawing).some((stroke) =>
      stroke.points.some((p) => p.y > WORD.y + WORD.h + 6 || p.y < WORD.y - 6),
    );
    if (crossesLines)
      assert.equal(leaderThroughText(drawing, ragged), 0, `${kind}: no strike`);
    assert.ok(label, `${kind}: still written`);
  }
});

test("words go to a short line just above the target, not further up", () => {
  // A paragraph whose line above WORD's is short: its empty end is the
  // nearest empty place.
  const page: Rect[] = [
    { x: 40, y: 104, w: 600, h: 20 },
    { x: 40, y: 128, w: 600, h: 20 },
    { x: 40, y: 152, w: 600, h: 20 },
    { x: 40, y: 176, w: 110, h: 20 },
    { x: 40, y: 200, w: 600, h: 20 },
    { x: 40, y: 224, w: 600, h: 20 },
    { x: 40, y: 248, w: 600, h: 20 },
    { x: 40, y: 272, w: 600, h: 20 },
  ];
  for (const kind of ["underline", "label", "highlight"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(),
      HAND,
      { bounds: BOUNDS, content: page },
    )!;
    const label = drawing.label!;
    for (const line of page)
      assert.ok(!rectsIntersect(label, line), `${kind}: clear of the text`);
    // In line with the short line, one line above the target.
    assert.ok(
      label.y < 196 && label.y + label.h > 176,
      `${kind}: beside the short line (${label.y})`,
    );
    assert.equal(leaderThroughText(drawing, page), 0, `${kind}: no strike`);
  }
});

/** Where the letters of a measured line of text stand: without the empty
 * top and foot of the font's box (about 15% and 18% of it). */
const lettersOf = (line: Rect): Rect => ({
  x: line.x,
  y: line.y + line.h * 0.15,
  w: line.w,
  h: line.h * 0.67,
});

test("a leader runs from the words' own ink to the letters they name, touching both", () => {
  // A dense paragraph round WORD, its spaces lined up: the words go off
  // below and a leader drops to WORD through a column of spaces.
  const lines: Rect[] = [];
  for (let y = 104; y <= 296; y += 24) lines.push({ x: 40, y, w: 600, h: 20 });
  lines.push({ x: 40, y: 320, w: 120, h: 20 });
  const page = lines.map((line) => wordy(line, 50));
  for (const kind of ["label", "underline"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "an important note" }),
      one(),
      HAND,
      { bounds: { x: 0, y: 0, w: 680, h: 400 }, content: page },
    )!;
    const label = drawing.label!;
    const leaders = afterWords(drawing);
    assert.equal(leaders.length, 1, `${kind}: a leader`);
    const points = leaders[0].points;
    const start = points[0];
    const end = points[points.length - 1];
    // Its far end on the letters (for words alone) or on the underline:
    // not left floating in the empty foot of the line's box.
    if (kind === "label")
      assert.ok(
        offBox(end, lettersOf(WORD)) <= 3,
        `${kind}: ends on the letters (${offBox(end, lettersOf(WORD))} px off)`,
      );
    else {
      const underline = drawing.plan.strokes[0].points;
      const near = Math.min(
        ...underline.map((p) => Math.hypot(p.x - end.x, p.y - end.y)),
      );
      assert.ok(near <= 4, `${kind}: ends on the underline (${near} px off)`);
    }
    // Its near end just off the words' own strokes, not on their box's
    // empty margin.
    const words = drawing.plan.strokes
      .slice(label.strokes[0], label.strokes[1])
      .flatMap((stroke) => stroke.points);
    const gap = Math.min(
      ...words.map((p) => Math.hypot(p.x - start.x, p.y - start.y)),
    );
    assert.ok(gap <= 4, `${kind}: starts at the words (${gap} px off)`);
  }
});

test("words alone on a quote that wraps sit beside one of its pieces, or point at one", () => {
  // The quote ends one line and starts the next: its box spans both lines
  // but it is printed only at the right end of one and the left of the
  // other. Below it, the paragraph's last line is short, leaving empty room
  // under the gap between the two pieces.
  const head: Rect = { x: 560, y: 200, w: 80, h: 20 };
  const tail: Rect = { x: 40, y: 224, w: 50, h: 20 };
  const box: Rect = { x: 40, y: 200, w: 600, h: 44 };
  const page = [
    { x: 40, y: 176, w: 600, h: 20 },
    { x: 40, y: 200, w: 600, h: 20 },
    { x: 40, y: 224, w: 600, h: 20 },
    { x: 40, y: 248, w: 120, h: 20 },
  ].map((line) => wordy(line, 50));
  const drawing = buildMark(
    mark({ kind: "label", text: "an important note" }),
    { targets: [{ box, lines: [head, tail] }] },
    HAND,
    { bounds: BOUNDS, content: page },
  )!;
  const label = drawing.label!;
  const gapTo = (line: Rect) =>
    Math.hypot(
      Math.max(0, line.x - (label.x + label.w), label.x - (line.x + line.w)),
      Math.max(0, line.y - (label.y + label.h), label.y - (line.y + line.h)),
    );
  const leaders = afterWords(drawing);
  if (!leaders.length)
    assert.ok(
      Math.min(gapTo(head), gapTo(tail)) <= 20,
      `right beside a piece (${label.x}, ${label.y})`,
    );
  else {
    const points = leaders[0].points;
    const end = points[points.length - 1];
    assert.ok(
      Math.min(offBox(end, head), offBox(end, tail)) <= 3,
      `the leader ends on a piece (${end.x}, ${end.y})`,
    );
  }
});

test("a leader keeps a pen's width off another mark's ink, and never runs through what it names", () => {
  // The paragraph of lines whose word spaces line up under WORD: the
  // leader drops down one column of them.
  const lines: Rect[] = [];
  for (let y = 104; y <= 296; y += 24) lines.push({ x: 40, y, w: 600, h: 20 });
  lines.push({ x: 40, y: 320, w: 120, h: 20 });
  const page = lines.map((line) => wordy(line, 50));
  const options = { bounds: { x: 0, y: 0, w: 680, h: 400 }, content: page };
  const first = buildMark(
    mark({ kind: "label", text: "an important note" }),
    one(),
    HAND,
    options,
  )!;
  const leader = afterWords(first);
  assert.equal(leader.length, 1, "first, a leader down a column of spaces");
  // Another mark underlines the line the leader crosses, right where it
  // crosses it.
  const crossing = leader[0].points.find((p) => p.y > 240 && p.y < 260)!;
  const other = {
    target: { x: crossing.x - 60, y: 224, w: 60, h: 20 },
    strokes: [
      {
        width: 2.5,
        points: [
          { x: crossing.x - 60, y: 246 },
          { x: crossing.x + 2, y: 246 },
        ],
      },
    ],
  };
  assert.ok(crowds(first, other), "that underline lies on the leader");
  const again = buildMark(
    mark({ kind: "label", text: "an important note" }),
    one(),
    HAND,
    { ...options, others: [other] },
  )!;
  assert.ok(!crowds(again, other), "written again clear of it");
  for (const stroke of afterWords(again))
    for (const p of stroke.points) {
      assert.ok(
        Math.hypot(
          p.x - Math.min(Math.max(p.x, crossing.x - 60), crossing.x + 2),
          p.y - 246,
        ) >=
          2.5 + 4 - 0.01,
        "a pen's width and more off the underline",
      );
      assert.ok(offBox(p, other.target) > 0, "not through what it names");
    }
  assert.ok(!rectsIntersect(again.label!, other.target));
});

test("words over the print sit right beside what they name, never on another mark", () => {
  // Print everywhere but the target: no empty room at all.
  const page: PrintedRect[] = [];
  for (let y = 8; y < 600; y += 24)
    if (y !== 200) page.push(wordy({ x: 0, y, w: 900, h: 20 }, 50, y % 50));
  page.push(wordy({ x: 0, y: 200, w: 200, h: 20 }));
  page.push(wordy({ x: 290, y: 200, w: 610, h: 20 }));
  // Another mark circles the words right under the target.
  const other = {
    target: { x: 160, y: 224, w: 170, h: 20 },
    strokes: [
      {
        width: 2.5,
        points: Array.from({ length: 40 }, (_, at) => ({
          x: 245 + 95 * Math.cos((at / 39) * 2 * Math.PI),
          y: 234 + 16 * Math.sin((at / 39) * 2 * Math.PI),
        })),
      },
    ],
  };
  for (const kind of ["label", "underline"] as const) {
    const drawing = buildMark(mark({ kind, text: "the pivot" }), one(), HAND, {
      bounds: BOUNDS,
      content: page,
      others: [other],
    })!;
    const label = drawing.label!;
    // Beside it, or beside the ink drawn under it.
    assert.ok(gapOf(label, drawing.target) <= 12, `${kind}: beside it`);
    assert.ok(!rectsIntersect(label, other.target), `${kind}: not on it`);
    assert.ok(!crowds(drawing, other), `${kind}: off its ink`);
    assert.equal(afterWords(drawing).length, 0, `${kind}: no leader`);
    // Over or under the words it names, not shifted off over their
    // neighbours on the next line; or level with their own line. The other
    // mark's loop leaves no such place here: then, where they cover the
    // fewest letters (the room between two lines), never over the letters
    // of the line beside theirs.
    const level =
      Math.abs(label.y + label.h / 2 - (WORD.y + WORD.h / 2)) <= WORD.h / 4;
    const shared =
      Math.min(label.x + label.w, WORD.x + WORD.w) - Math.max(label.x, WORD.x);
    const neighbour = page
      .filter((line) => line.y !== WORD.y)
      .map((line) => {
        const letters = lettersOf(line);
        const x =
          Math.min(label.x + label.w, letters.x + letters.w) -
          Math.max(label.x, letters.x);
        const y =
          Math.min(label.y + label.h, letters.y + letters.h) -
          Math.max(label.y, letters.y);
        return x > 0 && y > 0 ? y / letters.h : 0;
      });
    assert.ok(
      level ||
        shared >= Math.min(label.w, WORD.w) / 2 ||
        Math.max(...neighbour) <= 0.25,
      `${kind}: over what it names (${JSON.stringify(label)})`,
    );
  }
});

test("words over the print in the room between two lines stand over or under the words they name", () => {
  // Lines of print 24 px apart all down the page, WORD on one of them: no
  // empty room anywhere, and nothing printed at the end of WORD's line
  // only far off.
  const page: PrintedRect[] = [];
  for (let y = 8; y < 600; y += 24)
    if (y !== 200) page.push(wordy({ x: 0, y, w: 900, h: 20 }, 37, y % 30));
  page.push(wordy({ x: 0, y: 200, w: 200, h: 20 }));
  page.push(wordy({ x: 290, y: 200, w: 610, h: 20 }));
  for (const text of ["a much longer note than the word", "pivot"]) {
    const label = buildMark(mark({ kind: "label", text }), one(), HAND, {
      bounds: BOUNDS,
      content: page,
    })!.label!;
    const level =
      Math.abs(label.y + label.h / 2 - (WORD.y + WORD.h / 2)) <= WORD.h / 4;
    const shared =
      Math.min(label.x + label.w, WORD.x + WORD.w) - Math.max(label.x, WORD.x);
    assert.ok(
      level || shared >= Math.min(label.w, WORD.w) / 2,
      `${text}: over or under what it names (${JSON.stringify(label)})`,
    );
    // Right by it, off its letters.
    assert.ok(gapOf(label, WORD) <= 9, `${text}: by it`);
    assert.ok(
      label.y + label.h <= WORD.y + 0.15 * WORD.h + 0.01 ||
        label.y >= WORD.y + 0.82 * WORD.h - 0.01 ||
        level,
      `${text}: off its letters`,
    );
  }
});

test("before writing over the print, words go to empty room however far, joined by a line through the word spaces", () => {
  // A block of print with a column of word spaces through every line under
  // WORD, and empty room only well past the block: the line to it crosses
  // many lines, but only between their words.
  const page: PrintedRect[] = [];
  for (let y = 8; y <= 392; y += 24) {
    const pieces =
      y === 200
        ? [
            { x: 0, y, w: 200, h: 20 },
            { x: 290, y, w: 610, h: 20 },
          ]
        : [{ x: 0, y, w: 900, h: 20 }];
    for (const piece of pieces)
      page.push({
        ...piece,
        gaps: [
          { x: 60, w: 6 },
          { x: 241, w: 7 },
          { x: 520, w: 6 },
        ].filter((gap) => gap.x > piece.x && gap.x + gap.w < piece.x + piece.w),
      });
  }
  const drawing = buildMark(
    mark({ kind: "label", text: "pivot" }),
    one(),
    HAND,
    { bounds: BOUNDS, content: page },
  )!;
  const label = drawing.label!;
  for (const line of page)
    assert.ok(!rectsIntersect(label, line), "not over the print");
  assert.ok(gapOf(label, WORD) > LABEL_REACH, "further off than the reach");
  const leaders = afterWords(drawing);
  assert.equal(leaders.length, 1, "one leader");
  for (const point of leaders[0].points)
    for (const line of page) {
      const inside =
        point.x > line.x + 1 &&
        point.x < line.x + line.w - 1 &&
        point.y > line.y + 3 &&
        point.y < line.y + line.h - 3;
      const inSpace = (line.gaps ?? []).some(
        (gap) => point.x >= gap.x && point.x <= gap.x + gap.w,
      );
      assert.ok(
        !inside || inSpace,
        `no letters struck at ${point.x}, ${point.y}`,
      );
    }
});

test("two notes on one line keep three word spaces apart", () => {
  // Words written just after WORD, at the end of its short line, would sit
  // on one line with another note there.
  const page: PrintedRect[] = [
    { x: 40, y: 176, w: 600, h: 20 },
    { x: 40, y: 200, w: 250, h: 20 },
    { x: 40, y: 224, w: 600, h: 20 },
  ].map((line) => wordy(line));
  const space = writingSize("a a", 15).w - writingSize("aa", 15).w;
  const place = (x: number) => {
    const note: Rect = { x, y: 200, w: 60, h: 19 };
    const label = buildMark(
      mark({ kind: "label", text: "a note" }),
      one(),
      HAND,
      { bounds: BOUNDS, content: page, obstacles: [note] },
    )!.label!;
    const shared =
      Math.min(label.y + label.h, note.y + note.h) - Math.max(label.y, note.y);
    return {
      label,
      onLine: shared > 0,
      apart: Math.max(
        note.x - (label.x + label.w),
        label.x - (note.x + note.w),
      ),
    };
  };
  // Far enough along: the words still go right after WORD.
  const roomy = place(400);
  assert.ok(roomy.onLine && roomy.apart >= 3 * space, JSON.stringify(roomy));
  // Nearer (one gap more than the room a label keeps all round): they go
  // elsewhere rather than run on into the other note.
  const near = place(375);
  assert.ok(
    !near.onLine || near.apart >= 3 * space - 0.01,
    JSON.stringify(near),
  );
  assert.ok(!near.onLine, "not on that line");
});

test("a leader steps across between two lines from one word space to the next when the spaces do not stand in a column", () => {
  // A block of print round WORD whose word spaces shift a little from line
  // to line (no column runs through it), with empty room only below the
  // block: the words go there, not over the print, and their line threads
  // the spaces, stepping across in the room between two lines.
  const page: PrintedRect[] = [];
  for (let y = 104; y <= 296; y += 24) {
    const shift = ((y - 104) / 24) * 8;
    const pieces =
      y === 200
        ? [
            { x: 0, y, w: 200, h: 20 },
            { x: 290, y, w: 610, h: 20 },
          ]
        : [{ x: 0, y, w: 900, h: 20 }];
    for (const piece of pieces)
      page.push({
        ...piece,
        gaps: [60, 230, 520]
          .map((x) => ({ x: x + shift, w: 6 }))
          .filter(
            (gap) => gap.x > piece.x && gap.x + gap.w < piece.x + piece.w,
          ),
      });
  }
  const bounds = { x: 0, y: 0, w: 900, h: 360 };
  // Nothing above the block either: the room above is closed off.
  const content = [...page, { x: 0, y: 0, w: 900, h: 100 }];
  const drawing = buildMark(
    mark({ kind: "label", text: "pivot" }),
    one(),
    HAND,
    { bounds, content },
  )!;
  const label = drawing.label!;
  for (const line of content)
    assert.ok(!rectsIntersect(label, line), "not over the print");
  const leaders = afterWords(drawing);
  assert.equal(leaders.length, 1, "one leader");
  const points = leaders[0].points;
  const end = points[points.length - 1];
  assert.ok(offBox(end, lettersOf(WORD)) <= 3, "it ends on the letters");
  for (const point of points)
    for (const line of page) {
      const inside =
        point.x > line.x + 1 &&
        point.x < line.x + line.w - 1 &&
        point.y > line.y + 3 &&
        point.y < line.y + line.h - 3;
      const inSpace = (line.gaps ?? []).some(
        (gap) => point.x >= gap.x && point.x <= gap.x + gap.w,
      );
      assert.ok(
        !inside || inSpace,
        `no letters struck at ${point.x}, ${point.y}`,
      );
    }
  // It steps across: not one column all the way.
  const below = points.filter((p) => p.y > WORD.y + WORD.h + 4 && p.y < 300);
  const xs = below.map((p) => p.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 6, "it steps across");
});

test("words over the print never lie on the letters of a line beside the one they name", () => {
  // Print everywhere, lines 24 px apart: the room between two lines is too
  // low for the words, so they go level with what they name.
  const page: PrintedRect[] = [];
  for (let y = 8; y < 600; y += 24)
    if (y !== 200) page.push(wordy({ x: 0, y, w: 900, h: 20 }, 37, y % 30));
  page.push(wordy({ x: 0, y: 200, w: 200, h: 20 }));
  page.push(wordy({ x: 290, y: 200, w: 610, h: 20 }));
  for (const text of ["O(1) at each end", "pivot"]) {
    const label = buildMark(mark({ kind: "label", text }), one(), HAND, {
      bounds: BOUNDS,
      content: page,
    })!.label!;
    for (const line of page) {
      if (line.y === 200) continue;
      const letters = lettersOf(line);
      const shared =
        Math.min(label.y + label.h, letters.y + letters.h) -
        Math.max(label.y, letters.y);
      assert.ok(
        shared <= letters.h / 4 + 0.01,
        `${text}: ${shared} px on the line at ${line.y}`,
      );
    }
  }
});

test("a circled word's note in a narrow paragraph on a wide stage goes to empty room, not over the print", () => {
  // A paragraph 440 px wide with its word spaces out of line from one line
  // to the next, a short word in its middle line: the loop round it reaches
  // well over the letters of the lines above and below, and the stage is
  // empty beside and above the paragraph.
  const word: Rect = { x: 200, y: 200, w: 45, h: 18 };
  const page: PrintedRect[] = [];
  for (let y = 152; y <= 296; y += 24) {
    const gaps: { x: number; w: number }[] = [];
    for (let x = 60 + ((y / 24) % 3) * 17; x + 5 < 480; x += 47)
      if (y !== word.y || x + 5 < word.x || x > word.x + word.w)
        gaps.push({ x, w: 5 });
    if (y === word.y) gaps.push({ x: 194, w: 5 }, { x: 246, w: 5 });
    page.push({ x: 40, y, w: 440, h: 18, gaps });
  }
  const bounds = { x: 0, y: 0, w: 760, h: 400 };
  for (const kind of ["circle", "box", "underline", "label"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "from collections" }),
      one(word),
      HAND,
      { bounds, content: page },
    )!;
    const label = drawing.label!;
    for (const line of page)
      assert.ok(
        !rectsIntersect(label, lettersOf(line)),
        `${kind}: not over the print (${JSON.stringify(label)})`,
      );
    assert.ok(rectContains(bounds, label), `${kind}: inside the layer`);
    // Any leader passes between the words of the lines it crosses: only by
    // the mark's own ink, where it arrives, may it be over letters (the
    // loop itself is drawn over them).
    const own = drawing.plan.strokes
      .slice(0, label.strokes[0])
      .flatMap((stroke) => stroke.points);
    for (const stroke of afterWords(drawing))
      for (const point of stroke.points) {
        if (offBox(point, word) <= 3) continue;
        if (own.some((p) => Math.hypot(p.x - point.x, p.y - point.y) <= 5))
          continue;
        for (const line of page) {
          const inSpace = (line.gaps ?? []).some(
            (gap) => point.x >= gap.x - 1 && point.x <= gap.x + gap.w + 1,
          );
          assert.ok(
            offBox(point, lettersOf(line)) > 0 || inSpace,
            `${kind}: no letters struck at ${point.x}, ${point.y}`,
          );
        }
      }
  }
});

test("a note on a word in a long block of code goes level beside its line, joined to the line's end", () => {
  // Sixty short lines of code, 18 px apart, their letters filling the room
  // between: WORD starts line 12, and the only empty room is past the
  // lines' ends.
  const pitch = 18;
  const target: Rect = { x: 40, y: 8 + 12 * pitch, w: 70, h: 16 };
  const page: PrintedRect[] = Array.from({ length: 60 }, (_, at) => ({
    x: 40,
    y: 8 + at * pitch,
    w: 430 + (at % 2) * 8,
    h: 16,
    gaps: [
      { x: 112, w: 8 },
      { x: 130, w: 8 },
      { x: 330, w: 8 },
      { x: 400, w: 8 },
    ],
  }));
  const bounds = { x: 0, y: 0, w: 900, h: 8 + 60 * pitch + 8 };
  const line = page[12];
  for (const kind of ["label", "underline"] as const) {
    const drawing = buildMark(
      mark({ kind, text: "a running sum" }),
      one(target),
      HAND,
      { bounds, content: page },
    )!;
    const label = drawing.label!;
    for (const one of page)
      assert.ok(
        !rectsIntersect(label, lettersOf(one)),
        `${kind}: not over the print`,
      );
    // Level with its line, a short way past its end.
    assert.ok(
      Math.abs(label.y + label.h / 2 - (line.y + line.h / 2)) <= line.h / 2,
      `${kind}: level with its line (${JSON.stringify(label)})`,
    );
    assert.ok(label.x >= line.x + line.w, `${kind}: past the line's end`);
    assert.ok(
      label.x - (line.x + line.w) <= 60,
      `${kind}: close by the line's end (${label.x - (line.x + line.w)})`,
    );
    // Joined by a short level line from the line's end, through no letters.
    const leaders = afterWords(drawing);
    assert.equal(leaders.length, 1, `${kind}: a leader`);
    for (const point of leaders[0].points) {
      assert.ok(point.x > line.x + line.w, `${kind}: past the line's end`);
      for (const one of page)
        assert.ok(
          offBox(point, lettersOf(one)) > 0,
          `${kind}: no letters struck at ${point.x}, ${point.y}`,
        );
    }
  }
});

/** Sixty lines of code 18 px apart from `top` down, starting `indent` in
 * from the stage's left edge, `width` long, with three word spaces (the
 * first, after the line's first word, a space further on every other
 * line). */
const codeBlock = (indent: number, width: number, top = 8): PrintedRect[] =>
  Array.from({ length: 60 }, (_, at) => ({
    x: indent,
    y: top + at * 18,
    w: width,
    h: 16,
    gaps: [
      { x: indent + 72 + (at % 2) * 8, w: 8 },
      { x: indent + 150, w: 8 },
      { x: indent + 330, w: 8 },
    ],
  }));

test("notes on neighbouring lines of code are each level with their own line, and placing one is quick", () => {
  const page = codeBlock(58, 430);
  const bounds = { x: 0, y: 0, w: 900, h: 8 + 60 * 18 + 8 };
  const lineAt = (at: number) => page[at];
  const notes: [Rect, string][] = [
    [{ x: 58, y: lineAt(12).y, w: 70, h: 16 }, "a running sum"],
    [{ x: 58, y: lineAt(13).y, w: 70, h: 16 }, "next"],
    [{ x: 58, y: lineAt(14).y, w: 70, h: 16 }, "and another"],
    [{ x: 150, y: lineAt(12).y, w: 120, h: 16 }, "call"],
  ];
  const drawn: MarkDrawing[] = [];
  for (const [at, [target, text]] of notes.entries()) {
    const began = performance.now();
    const drawing = buildMark(
      mark({ key: `n${at}`, kind: "label", text }),
      one(target),
      HAND,
      {
        bounds,
        content: page,
        obstacles: drawn.map((one) => one.label!),
        others: drawn.map(otherMark),
      },
    )!;
    const took = performance.now() - began;
    // Generous: it takes a small share of this.
    assert.ok(took < 400, `${text}: placed in ${Math.round(took)} ms`);
    drawn.push(drawing);
    const label = drawing.label!;
    for (const line of page)
      assert.ok(
        !rectsIntersect(label, lettersOf(line)),
        `${text}: off the print`,
      );
    const middle = label.y + label.h / 2;
    const level = middle >= target.y && middle <= target.y + target.h;
    // Not level with its line: the leader plainly arrives on it, from at
    // least a line away.
    const leader = afterWords(drawing).flatMap((stroke) => stroke.points);
    const arrives =
      leader.some(
        (p) =>
          p.y >= target.y &&
          p.y <= target.y + target.h &&
          offBox(p, target) < 4,
      ) &&
      Math.max(...leader.map((p) => p.y)) -
        Math.min(...leader.map((p) => p.y)) >=
        16;
    assert.ok(
      level || arrives,
      `${text}: by its own line (${JSON.stringify(label)})`,
    );
  }
});

test("beside code as wide as the stage, a note is written by its own line rather than at the end of a line down the block's side", () => {
  // Code as wide as the stage: the only room is above the block and in the
  // indent; no word spaces stand in a column the whole way up. A line down
  // the side of the block would read as a bracket round all its lines.
  const page = codeBlock(58, 842, 32);
  const bounds = { x: 0, y: 0, w: 900, h: 32 + 60 * 18 + 8 };
  const target = { x: 58, y: page[12].y, w: 70, h: 16 };
  const drawing = buildMark(
    mark({ kind: "label", text: "a running sum" }),
    one(target),
    HAND,
    { bounds, content: page },
  )!;
  const label = drawing.label!;
  const leader = afterWords(drawing).flatMap((stroke) => stroke.points);
  if (leader.length) {
    const span =
      Math.max(...leader.map((p) => p.y)) - Math.min(...leader.map((p) => p.y));
    assert.ok(span <= 4 * 18, `no line down the block's side (${span} px)`);
    for (const point of leader)
      for (const line of page)
        if (line !== page[12])
          assert.ok(
            offBox(point, lettersOf(line)) > 0,
            `no letters struck at ${point.x}, ${point.y}`,
          );
  }
  // Over the print only by its own line: never on a neighbouring line's
  // letters by more than a quarter of their height.
  for (const [index, line] of page.entries()) {
    if (index === 12) continue;
    const letters = lettersOf(line);
    const overlap =
      Math.min(label.y + label.h, letters.y + letters.h) -
      Math.max(label.y, letters.y);
    const across =
      Math.min(label.x + label.w, letters.x + letters.w) -
      Math.max(label.x, letters.x);
    if (across > 0)
      assert.ok(overlap <= letters.h / 4, `not on line ${index}'s letters`);
  }
});

test("a bracket drawn as the hand means it is judged on target, whatever its seed", () => {
  // The hand lab's table cell (a cell round "0", measured in the browser),
  // and a few other shapes, each side, two pen sizes and every lab hand:
  // a new key every round, as the lab gives. Judged against its whole ideal
  // box, a bracket whose two arms both came out a little short (as the hand
  // draws them on purpose) covered too little of that thin box and read as
  // off its target: about one in two hundred, among them these.
  const cell: MeasuredMark = {
    targets: [
      {
        box: { x: 84, y: 60.5, w: 37.515625, h: 26 },
        lines: [{ x: 96.5, y: 65, w: 8.671875, h: 17 }],
      },
    ],
  };
  const once = ["r337-174", "r359-174", "r368-174", "r399-174", "r684-174"];
  for (const key of once) {
    const drawing = buildMark(
      mark({ key, kind: "bracket", side: "left" }),
      cell,
      createHand("lab-hand-1"),
      { bounds: { x: 0, y: 0, w: 207, h: 147 } },
    )!;
    assert.equal(drawing.verdict.verdict, "on_target", key);
  }
  const shapes: MeasuredMark[] = [
    cell,
    one({ x: 40, y: 40, w: 8, h: 17 }),
    one({ x: 40, y: 40, w: 300, h: 17 }),
    one({ x: 40, y: 40, w: 60, h: 400 }),
  ];
  let drawn = 0;
  for (let hand = 1; hand <= 6; hand += 1) {
    const writer = createHand(`lab-hand-${hand}`);
    for (const side of ["left", "right", "top", "bottom"] as const)
      for (const scale of [1, 1.5])
        for (const [at, measured] of shapes.entries())
          for (let round = 1; round <= 12; round += 1) {
            const key = `r${round}-${at * 6 + hand}`;
            const drawing = buildMark(
              mark({ key, kind: "bracket", side }),
              measured,
              writer,
              { bounds: { x: -50, y: -50, w: 1000, h: 1000 }, scale },
            )!;
            drawn += 1;
            assert.equal(
              drawing.verdict.verdict,
              "on_target",
              `hand ${hand}, ${side}, ${scale}, ${key}`,
            );
          }
  }
  assert.equal(drawn, 6 * 4 * 2 * shapes.length * 12);
});

test("a bracket is still judged by where it stands: one moved off its place is not on target", () => {
  const box = { x: 84, y: 60.5, w: 37.5, h: 26 };
  for (const side of ["left", "right", "top", "bottom"] as const) {
    const points = bracketPath(box, side)!.points;
    const ideal = {
      x: Math.min(...points.map((p) => p.x)) - 1.25,
      y: Math.min(...points.map((p) => p.y)) - 1.25,
      w: 0,
      h: 0,
    };
    ideal.w = Math.max(...points.map((p) => p.x)) + 1.25 - ideal.x;
    ideal.h = Math.max(...points.map((p) => p.y)) + 1.25 - ideal.y;
    const meant = bracketMeant(points, side, 2.5)!;
    // Inside its ideal box, and less than it only by a few pixels.
    assert.ok(rectContains(ideal, meant), side);
    assert.ok(ideal.w - meant.w <= 3.5 && ideal.h - meant.h <= 3.5, side);
    // The ideal shape where it was meant to be is on target; moved its own
    // depth away from the target, it is not.
    assert.equal(verdict(ideal, meant).verdict, "on_target", side);
    const across = side === "left" || side === "right";
    const away = side === "left" || side === "top" ? -7 : 7;
    const moved = across
      ? { ...ideal, x: ideal.x + away }
      : { ...ideal, y: ideal.y + away };
    assert.notEqual(verdict(moved, meant).verdict, "on_target", side);
  }
});

test("the steps of a line found from where it crosses a box are those found by looking at every point", () => {
  // A small, fixed pseudo-random sequence: lines at every slant, some flat,
  // some upright, some ending on a box's edge.
  let state = 7;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  for (let trial = 0; trial < 3000; trial += 1) {
    const a = { x: next() * 200, y: next() * 200 };
    const kind = trial % 4;
    const dx = kind === 1 ? 0 : (next() - 0.5) * 300;
    const dy = kind === 2 ? 0 : (next() - 0.5) * 300;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 2));
    const rect =
      kind === 3
        ? // A box whose edge the line ends on.
          { x: a.x + dx, y: a.y + dy - 5, w: 10 + next() * 40, h: 10 }
        : {
            x: next() * 200,
            y: next() * 200,
            w: next() * 60,
            h: next() * 60,
          };
    let first = 1;
    let last = 0;
    for (let at = 0; at <= steps; at += 1) {
      const x = a.x + (dx * at) / steps;
      const y = a.y + (dy * at) / steps;
      if (
        x >= rect.x &&
        x <= rect.x + rect.w &&
        y >= rect.y &&
        y <= rect.y + rect.h
      ) {
        if (first > last) first = at;
        last = at;
      }
    }
    const found = stepsInRect(a, dx, dy, steps, rect);
    if (first > last) assert.ok(found[0] > found[1], `trial ${trial}`);
    else assert.deepEqual(found, [first, last], `trial ${trial}`);
    // One axis on its own.
    const [lo, hi] = stepsWithin(a.x, dx, steps, rect.x, rect.x + rect.w);
    for (let at = 0; at <= steps; at += 1) {
      const x = a.x + (dx * at) / steps;
      assert.equal(
        at >= lo && at <= hi,
        x >= rect.x && x <= rect.x + rect.w,
        `trial ${trial}, step ${at}`,
      );
    }
  }
});

test("placing a note in the slowest scenes stays quick", () => {
  // The scenes that took longest: code as wide as a narrow stage (the only
  // room above the block), four notes on neighbouring lines of a dense
  // block, and a wall of prose. Generous: each takes a small share of this
  // here; the browser spec holds the page's own budget.
  const narrow = codeBlock(58, 400, 32);
  const wide = codeBlock(58, 430);
  const prose = bodyText();
  const scenes: {
    name: string;
    page: PrintedRect[];
    bounds: Rect;
    notes: [Rect, string][];
  }[] = [
    {
      name: "code as wide as the stage",
      page: narrow,
      bounds: { x: 0, y: 0, w: 468, h: 32 + 60 * 18 + 8 },
      notes: [[{ x: 58, y: narrow[12].y, w: 70, h: 16 }, "a running sum"]],
    },
    {
      name: "four notes on neighbouring lines",
      page: wide,
      bounds: { x: 0, y: 0, w: 900, h: 8 + 60 * 18 + 8 },
      notes: [
        [{ x: 58, y: wide[12].y, w: 70, h: 16 }, "a running sum"],
        [{ x: 58, y: wide[13].y, w: 70, h: 16 }, "next"],
        [{ x: 58, y: wide[14].y, w: 70, h: 16 }, "and another"],
        [{ x: 150, y: wide[12].y, w: 120, h: 16 }, "call"],
      ],
    },
    {
      name: "dense prose",
      page: prose,
      bounds: BOUNDS,
      notes: [[CODE_WORD, "a running sum"]],
    },
  ];
  for (const scene of scenes) {
    const drawn: MarkDrawing[] = [];
    for (const [at, [target, text]] of scene.notes.entries()) {
      const began = performance.now();
      const drawing = buildMark(
        mark({ key: `t${at}`, kind: "label", text }),
        one(target),
        HAND,
        {
          bounds: scene.bounds,
          content: scene.page,
          obstacles: drawn.map((one) => one.label!),
          others: drawn.map(otherMark),
          // Timed for real: the search's deadline is what keeps it quick.
          clock: () => performance.now(),
        },
      );
      const took = performance.now() - began;
      assert.ok(drawing?.label, `${scene.name}: ${text} placed`);
      assert.ok(
        took < 150,
        `${scene.name}: ${text} placed in ${Math.round(took)} ms`,
      );
      drawn.push(drawing!);
    }
  }
});

/** Made-up pages (from random pages, not anyone's lesson) on which finding
 * a place for a note took 100 to 450 ms before the search had a deadline:
 * tall, with pictures, a note or mark already placed on most. */
type SlowScene = {
  name: string;
  hand: string;
  mark: LiveMark;
  measured: MeasuredMark;
  options: Parameters<typeof buildMark>[3];
};
const slowScenes = (): SlowScene[] =>
  JSON.parse(
    readFileSync("tests/fixtures/live-marks-slow-scenes.json", "utf8"),
  ) as SlowScene[];

test("on the slowest made-up pages, the deadline places a note in a fraction of an unlimited search's time", () => {
  const scenes = slowScenes();
  assert.equal(scenes.length, 5);
  for (const scene of scenes) {
    const hand = createHand(scene.hand);
    /** The middle of five timed builds, after one to warm up. */
    const median = (clock: () => number) => {
      const build = () =>
        buildMark(scene.mark, scene.measured, hand, {
          ...scene.options,
          clock,
        });
      build();
      const took: number[] = [];
      for (let run = 0; run < 5; run += 1) {
        const began = performance.now();
        const drawing = build();
        took.push(performance.now() - began);
        assert.ok(drawing?.label, `${scene.name}: placed`);
      }
      return took.sort((a, b) => a - b)[2];
    };
    const timed = median(() => performance.now());
    // A clock that never moves: the search runs to its end, as it did
    // before the deadline existed. Measured on the same machine, so a slow
    // runner slows both alike (locally 15-31 ms against 58-447 ms).
    const unlimited = median(() => 0);
    assert.ok(
      timed < unlimited / 1.5,
      `${scene.name}: placed in ${Math.round(timed)} ms, unlimited ${Math.round(unlimited)} ms`,
    );
    // The search stops at 30 ms; a ceiling with room for a slow runner
    // (85 ms seen on CI).
    assert.ok(timed < 200, `${scene.name}: placed in ${Math.round(timed)} ms`);
  }
});

test("out of time from the start, a note is still placed, and level with its own line where it can be", () => {
  // A clock past the deadline as soon as the search begins.
  const lateClock = () => {
    let calls = 0;
    return () => (calls++ === 0 ? 0 : 1e9);
  };
  for (const scene of slowScenes()) {
    const began = performance.now();
    const drawing = buildMark(
      scene.mark,
      scene.measured,
      createHand(scene.hand),
      { ...scene.options, clock: lateClock() },
    );
    assert.ok(drawing?.label, `${scene.name}: placed`);
    assert.ok(performance.now() - began < 400, `${scene.name}: quick`);
  }
  // On a long block of code the places level with the line, past its end,
  // are still looked at: the note goes there, joined to the line's end.
  const page = codeBlock(58, 430);
  const target = { x: 58, y: page[12].y, w: 70, h: 16 };
  const drawing = buildMark(
    mark({ key: "late", kind: "label", text: "a running sum" }),
    one(target),
    HAND,
    {
      bounds: { x: 0, y: 0, w: 900, h: 8 + 60 * 18 + 8 },
      content: page,
      clock: lateClock(),
    },
  )!;
  const label = drawing.label!;
  const middle = label.y + label.h / 2;
  assert.ok(
    middle >= target.y && middle <= target.y + target.h,
    `level with its line: ${JSON.stringify(label)}`,
  );
  for (const line of page)
    assert.ok(!rectsIntersect(label, lettersOf(line)), "off the print");
});

test("a note placed well within the time is placed the same however the clock runs", () => {
  // A clock that never moves: the search is never cut short.
  const stopped = () => 0;
  const page = codeBlock(58, 430);
  const scenes: [Rect, PrintedRect[], Rect, string][] = [
    [CODE_WORD, bodyText(), BOUNDS, "a running sum"],
    [
      { x: 58, y: page[12].y, w: 70, h: 16 },
      page,
      { x: 0, y: 0, w: 900, h: 8 + 60 * 18 + 8 },
      "next",
    ],
  ];
  for (const [target, content, bounds, text] of scenes) {
    const build = (clock?: () => number) =>
      buildMark(mark({ key: "same", kind: "label", text }), one(target), HAND, {
        bounds,
        content,
        ...(clock ? { clock } : {}),
      });
    assert.deepEqual(build(stopped), build(), text);
  }
});

// ---- word-timed marks -----------------------------------------------------

import {
  MARK_LEAD_MS,
  MARK_MAX_EARLY_MS,
  markStartTime,
} from "../src/live-marks";

test("a mark's stroke starts 150-400 ms before its word, 250 ms by default", () => {
  const log: string[] = [];
  const note = (m: string) => log.push(m);
  assert.deepEqual(markStartTime({ wordStartMs: 5_000 }, note), {
    startMs: 5_000 - MARK_LEAD_MS.default,
  });
  assert.equal(
    markStartTime({ wordStartMs: 5_000, leadMs: 150 }, note).startMs,
    4_850,
  );
  assert.equal(
    markStartTime({ wordStartMs: 5_000, leadMs: 400 }, note).startMs,
    4_600,
  );
  assert.deepEqual(log, [], "nothing clamped, nothing logged");
});

test("a lead outside 150-400 ms is clamped and logged", () => {
  const log: string[] = [];
  const note = (m: string) => log.push(m);
  const early = markStartTime({ wordStartMs: 5_000, leadMs: 900 }, note);
  assert.deepEqual(early, { startMs: 4_600, clamped: "lead" });
  const late = markStartTime({ wordStartMs: 5_000, leadMs: 0 }, note);
  assert.deepEqual(late, { startMs: 4_850, clamped: "lead" });
  assert.equal(log.length, 2);
  assert.match(log[0], /900 ms became 400 ms/);
});

test("a requested start is never over 1 s early and never after the word", () => {
  const log: string[] = [];
  const note = (m: string) => log.push(m);
  assert.equal(MARK_MAX_EARLY_MS, 1_000);
  assert.deepEqual(
    markStartTime({ wordStartMs: 5_000, requestedStartMs: 3_000 }, note),
    { startMs: 4_000, clamped: "early" },
  );
  assert.deepEqual(
    markStartTime({ wordStartMs: 5_000, requestedStartMs: 5_300 }, note),
    { startMs: 5_000, clamped: "late" },
  );
  assert.equal(log.length, 2);
  assert.match(log[0], /over 1000 ms before/);
  assert.match(log[1], /after its word/);
  // Within the limits a request is kept as asked, with no log.
  assert.deepEqual(
    markStartTime({ wordStartMs: 5_000, requestedStartMs: 4_100 }, note),
    { startMs: 4_100 },
  );
  assert.equal(log.length, 2);
});
