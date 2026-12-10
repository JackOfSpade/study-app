import assert from "node:assert/strict";
import test from "node:test";
import { applyChange } from "../scripts/lib/board-schema.mjs";
import { boardSvg, layoutBoard } from "../src/board-figure";
import type { ItemLayout } from "../src/board-figure";
import {
  BOARD_INK,
  createBoardInk,
  elementInk,
  pathPoints,
  touchedInOrder,
} from "../src/board-ink";
import type { ElementInk, InkPiece } from "../src/board-ink";
import { createHand } from "../src/hand/hand";
import { writingPenWidth } from "../src/hand/write";
import type { LessonNode } from "../src/lesson-figures";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const hand = createHand("board-ink-under-test");
const otherHand = createHand("another-voice");

const scene = (...elements: J[]): J[] =>
  applyChange([], { ops: [{ op: "add", elements }] }, "tutor");
const rect = (id: string, extra: J = {}): J => ({
  id,
  type: "rect",
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  ...extra,
});

function walk(node: LessonNode, visit: (n: LessonNode) => void) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
const all = (nodes: LessonNode[]) => {
  const out: LessonNode[] = [];
  for (const node of nodes) walk(node, (n) => out.push(n));
  return out;
};

/** The pieces' roles: the middle of the key. */
const roles = (pieces: InkPiece[]) => pieces.map((p) => p.key.split("|")[1]);

/** Every element of a board through `elementInk`, with its layout. */
function inked(board: J[], h = hand) {
  return layoutBoard(board).items.map((item) => ({
    item,
    made: elementInk(item, h)!,
  }));
}
const only = (el: J, h = hand) => {
  const out = inked(scene(el), h);
  return out[out.length - 1];
};

/** The region an element's ink belongs in: its box, its label's and its
 * callout's, a connector's route, padded by `pad`. */
function region(item: ItemLayout, pad: number) {
  const xs: number[] = [];
  const ys: number[] = [];
  const add = (b?: { x: number; y: number; w: number; h: number }) => {
    if (!b) return;
    xs.push(b.x, b.x + b.w);
    ys.push(b.y, b.y + b.h);
  };
  add(item.box);
  add(item.label?.box);
  add(item.callout?.box);
  if (item.callout) {
    const l = item.callout.leader;
    xs.push(l.x1, l.x2);
    ys.push(l.y1, l.y2);
  }
  if (item.connector?.d)
    for (const p of pathPoints(item.connector.d)[0] ?? []) {
      xs.push(p.x);
      ys.push(p.y);
    }
  return {
    x0: Math.min(...xs) - pad,
    x1: Math.max(...xs) + pad,
    y0: Math.min(...ys) - pad,
    y1: Math.max(...ys) + pad,
  };
}

/** Every stroke is finite, timed inside its piece and near the element; the
 * nodes carry the piece numbers the pieces say. */
function assertWellFormed(
  item: ItemLayout,
  made: NonNullable<ReturnType<typeof elementInk>>,
  pad = 24,
) {
  const r = region(item, pad);
  const name = item.element.id;
  assert.ok(made.pieces.length > 0, `${name}: no pieces`);
  made.pieces.forEach((piece, k) => {
    assert.ok(Number.isFinite(piece.duration) && piece.duration > 0);
    for (const stroke of piece.strokes) {
      assert.ok(stroke.points.length > 0);
      assert.ok(Number.isFinite(stroke.width) && stroke.width > 0);
      for (const p of stroke.points) {
        assert.ok(
          Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t),
          `${name} piece ${k}: non-finite point`,
        );
        assert.ok(
          p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1,
          `${name} piece ${k} (${piece.key.split("|")[1]}): (${p.x}, ${p.y}) outside ${JSON.stringify(r)}`,
        );
        assert.ok(p.t >= -1e-6 && p.t <= piece.duration + 1e-6);
      }
    }
    for (const wipe of piece.wipes) {
      assert.ok(wipe.from >= 0 && wipe.to > wipe.from);
      assert.ok(wipe.to <= piece.duration + 1e-6);
    }
  });
  // Nodes: one path per stroke and one wiped node per wipe, by piece number.
  const nodes = all([...made.nodes.shapes, ...made.nodes.texts]);
  made.pieces.forEach((piece, k) => {
    const mine = nodes.filter((n) => n.attrs?.["data-ink"] === String(k));
    const paths = mine.filter((n) => n.attrs?.["data-wipe"] === undefined);
    const wipes = mine.filter((n) => n.attrs?.["data-wipe"] !== undefined);
    assert.equal(paths.length, piece.strokes.length, `${name} piece ${k}`);
    assert.deepEqual(
      wipes.map((n) => n.attrs!["data-wipe"]).sort(),
      piece.wipes.map((_, w) => String(w)).sort(),
    );
    for (const path of paths) {
      assert.equal(path.tag, "path");
      assert.match(path.attrs!.d, /^M/);
    }
  });
  for (const n of nodes) {
    const ink = n.attrs?.["data-ink"];
    if (ink !== undefined)
      assert.ok(Number(ink) < made.pieces.length, `${name}: stray data-ink`);
  }
  // The extent rect holds the element's whole extent.
  const extent = nodes.find((n) => n.attrs?.class === "board-ink-extent");
  assert.ok(extent, `${name}: no extent`);
}

// ---------------------------------------------------------------------------
// pathPoints
// ---------------------------------------------------------------------------

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const near = (
  p: { x: number; y: number },
  q: { x: number; y: number },
  eps = 1e-6,
) => close(p.x, q.x, eps) && close(p.y, q.y, eps);

test("pathPoints: lines, H and V, absolute and relative", () => {
  assert.deepEqual(pathPoints("M 0 0 L 10 0 H 20 V 10"), [
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
    ],
  ]);
  assert.deepEqual(pathPoints("m 5 5 l 10 0 h 5 v -5"), [
    [
      { x: 5, y: 5 },
      { x: 15, y: 5 },
      { x: 20, y: 5 },
      { x: 20, y: 0 },
    ],
  ]);
  // Pairs after a move are lines (relative after a relative move).
  assert.deepEqual(pathPoints("M 0 0 10 0 10 10"), [
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ],
  ]);
  assert.deepEqual(pathPoints("m 5 5 5 0 0 5"), [
    [
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 10 },
    ],
  ]);
  // Commas and no spaces.
  assert.deepEqual(pathPoints("M0,0L10,0"), [
    [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ],
  ]);
});

test("pathPoints: Z closes back to the start; a move begins a new subpath", () => {
  const out = pathPoints("M 10 10 l 10 0 l 0 10 z m 5 5 l 1 0 M 40 40 L 50 40");
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], [
    { x: 10, y: 10 },
    { x: 20, y: 10 },
    { x: 20, y: 20 },
    { x: 10, y: 10 },
  ]);
  // A relative move after Z is from the subpath's start.
  assert.deepEqual(out[1], [
    { x: 15, y: 15 },
    { x: 16, y: 15 },
  ]);
  assert.deepEqual(out[2], [
    { x: 40, y: 40 },
    { x: 50, y: 40 },
  ]);
  // A lone move draws nothing.
  assert.deepEqual(pathPoints("M 0 0 M 10 10 L 20 20"), [
    [
      { x: 10, y: 10 },
      { x: 20, y: 20 },
    ],
  ]);
});

test("pathPoints: a cubic is followed along the curve, its ends exact", () => {
  const [points] = pathPoints("M 0 0 C 0 10 10 10 10 0");
  assert.ok(points.length >= 4, `only ${points.length} points`);
  assert.deepEqual(points[0], { x: 0, y: 0 });
  assert.ok(near(points[points.length - 1], { x: 10, y: 0 }));
  // B(t) = (30t² - 20t³, 30t(1 - t)), sampled at even t.
  const steps = points.length - 1;
  points.forEach((p, i) => {
    const t = i / steps;
    assert.ok(near(p, { x: 30 * t * t - 20 * t ** 3, y: 30 * t * (1 - t) }));
  });
  // Relative: the same curve moved.
  const [moved] = pathPoints("M 100 50 c 0 10 10 10 10 0");
  assert.equal(moved.length, points.length);
  moved.forEach((p, i) =>
    assert.ok(near(p, { x: points[i].x + 100, y: points[i].y + 50 })),
  );
});

test("pathPoints: S reflects the last control point, T the last quadratic one", () => {
  const [s] = pathPoints("M 0 0 C 0 10 10 10 10 0 S 20 -10 20 0");
  assert.ok(near(s[s.length - 1], { x: 20, y: 0 }));
  // The second half is the mirror image of the first through (10, 0).
  const second = s.filter((p) => p.x > 10 + 1e-9);
  assert.ok(second.length >= 3);
  for (const p of second) {
    const twin = s.find((q) => near(q, { x: 20 - p.x, y: -p.y }, 1e-6));
    assert.ok(twin, `no mirror for (${p.x}, ${p.y})`);
  }
  assert.ok(second.every((p) => p.y <= 1e-9));
  // S with no curve before: its first control point is the current point.
  const [lone] = pathPoints("M 0 0 S 10 10 10 0");
  const steps = lone.length - 1;
  lone.forEach((p, i) => {
    const t = i / steps;
    // c1 = (0,0), c2 = (10,10), end = (10,0).
    const x = 3 * (1 - t) * t * t * 10 + t ** 3 * 10;
    const y = 3 * (1 - t) * t * t * 10;
    assert.ok(near(p, { x, y }));
  });
  const [q] = pathPoints("M 0 0 Q 10 20 20 0 T 40 0");
  assert.ok(near(q[q.length - 1], { x: 40, y: 0 }));
  const firstHalf = q.filter((p) => p.x < 20 - 1e-9 && p.x > 1e-9);
  // B(t) = (20t, 40t(1 - t)) on the first half.
  for (const p of firstHalf) {
    const t = p.x / 20;
    assert.ok(close(p.y, 40 * t * (1 - t)));
  }
  // The T half dips below: its control point is (30, -20).
  const secondHalf = q.filter((p) => p.x > 20 + 1e-9 && p.x < 40 - 1e-9);
  assert.ok(secondHalf.length >= 2);
  for (const p of secondHalf) {
    const t = (p.x - 20) / 20;
    assert.ok(close(p.y, -40 * t * (1 - t)), `(${p.x}, ${p.y})`);
  }
  const [rel] = pathPoints("M 0 0 q 10 20 20 0 t 20 0");
  assert.deepEqual(rel.length, q.length);
  rel.forEach((p, i) => assert.ok(near(p, q[i])));
});

test("pathPoints: an arc stays on its circle and ends exactly", () => {
  const [up] = pathPoints("M 0 0 A 10 10 0 0 1 20 0");
  const [down] = pathPoints("M 0 0 A 10 10 0 0 0 20 0");
  for (const arc of [up, down]) {
    assert.ok(arc.length >= 5);
    assert.deepEqual(arc[0], { x: 0, y: 0 });
    assert.deepEqual(arc[arc.length - 1], { x: 20, y: 0 });
    for (const p of arc) assert.ok(close(Math.hypot(p.x - 10, p.y), 10, 1e-6));
  }
  // The sweep flag picks the side.
  const mid = (arc: { y: number }[]) => arc[Math.floor(arc.length / 2)].y;
  assert.ok(Math.sign(mid(up)) === -Math.sign(mid(down)));
  assert.ok(Math.abs(mid(up)) > 5);
  // A radius too small for the ends grows to fit; relative arcs move.
  const [grown] = pathPoints("M 0 0 a 1 1 0 0 1 20 0");
  assert.deepEqual(grown[grown.length - 1], { x: 20, y: 0 });
  for (const p of grown) assert.ok(close(Math.hypot(p.x - 10, p.y), 10, 1e-6));
  // A zero radius is a straight line to the end.
  assert.deepEqual(pathPoints("M 0 0 A 0 5 0 0 1 20 0"), [
    [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
    ],
  ]);
});

test("pathPoints refuses what the board's parser refuses", () => {
  assert.deepEqual(pathPoints("M 0 0 <script>"), []);
  assert.deepEqual(pathPoints("M 0 0 X 10 10"), []);
  assert.deepEqual(pathPoints(""), []);
});

// ---------------------------------------------------------------------------
// Element pieces
// ---------------------------------------------------------------------------

test("rect: outline, then its fill wiped in, then the words in it", () => {
  const { item, made } = only(rect("a", { label: "Client", fill: "teal" }));
  assert.deepEqual(roles(made.pieces), ["outline", "fill", "label0"]);
  assertWellFormed(item, made);
  const [outline, fill, words] = made.pieces;
  assert.ok(outline.strokes.length > 0);
  assert.deepEqual(fill.strokes, []);
  assert.deepEqual(fill.wipes, [{ from: 0, to: BOARD_INK.fillMs }]);
  assert.equal(fill.duration, BOARD_INK.fillMs);
  assert.ok(words.strokes.length > 3, "the label is written");
  // Words inside a shape are with its shapes, not its texts.
  assert.equal(made.nodes.texts.length, 0);
  // A fill of none has no fill piece.
  const bare = only(rect("b", { fill: "none" }));
  assert.deepEqual(roles(bare.made.pieces), ["outline"]);
  // No fill given: the default fill is still wiped in.
  assert.deepEqual(roles(only(rect("c")).made.pieces), ["outline", "fill"]);
});

test("ellipse and closed polygon: outline, fill, words", () => {
  const e = only({
    id: "e",
    type: "ellipse",
    cx: 300,
    cy: 200,
    rx: 80,
    ry: 40,
    label: "Cache",
  });
  assert.deepEqual(roles(e.made.pieces), ["outline", "fill", "label0"]);
  assertWellFormed(e.item, e.made);
  const g = only({
    id: "g",
    type: "polygon",
    points: [
      [100, 100],
      [300, 100],
      [200, 250],
    ],
    label: "Tri",
    fill: "#ffeecc",
  });
  assert.deepEqual(roles(g.made.pieces), ["outline", "fill", "label0"]);
  assertWellFormed(g.item, g.made);
  const fillNode = all(g.made.nodes.shapes).find(
    (n) => n.attrs?.["data-wipe"] !== undefined && n.tag === "polygon",
  );
  assert.equal(fillNode?.attrs?.fill, "#ffeecc");
  // A light fill gets the dark writing.
  const words = all(g.made.nodes.shapes).find((n) =>
    n.attrs?.class?.startsWith("board-ink-words"),
  );
  assert.match(words!.attrs!.class, /is-on-light/);
});

test("open polygon: one line, no fill", () => {
  const { item, made } = only({
    id: "o",
    type: "polygon",
    closed: false,
    points: [
      [100, 100],
      [200, 150],
      [300, 100],
    ],
  });
  assert.deepEqual(roles(made.pieces), ["outline"]);
  assertWellFormed(item, made);
  assert.ok(
    !all(made.nodes.shapes).some((n) => n.attrs?.["data-wipe"] !== undefined),
  );
});

test("line: each arrow gives the pieces a hand would draw", () => {
  const line = (arrow?: string, extra: J = {}) =>
    only({
      id: "l",
      type: "line",
      x1: 100,
      y1: 100,
      x2: 400,
      y2: 100,
      ...(arrow ? { arrow } : {}),
      ...extra,
    });
  for (const arrow of [undefined, "none", "end", "start"]) {
    const { item, made } = line(arrow);
    assert.deepEqual(roles(made.pieces), ["line"], `arrow ${arrow}`);
    assertWellFormed(item, made);
  }
  // "start" is drawn from the far end towards the head.
  const first = (arrow: string) => line(arrow).made.pieces[0].strokes[0].points;
  assert.ok(Math.abs(first("end")[0].x - 100) < 20);
  assert.ok(Math.abs(first("start")[0].x - 400) < 20);
  const both = line("both");
  assert.deepEqual(roles(both.made.pieces), ["line", "line:start-head"]);
  assertWellFormed(both.item, both.made);
  // The start head is a short stroke ending at the start.
  const head = both.made.pieces[1].strokes.flatMap((s) => s.points);
  assert.ok(head.every((p) => p.x <= 100 + 16 + 10));
});

test("dashed line: many short strokes, heads drawn after the dashes", () => {
  const dashed = (arrow?: string) =>
    only({
      id: "d",
      type: "line",
      x1: 100,
      y1: 100,
      x2: 380,
      y2: 100,
      dash: true,
      ...(arrow ? { arrow } : {}),
    });
  const plain = dashed();
  assert.deepEqual(roles(plain.made.pieces), ["line"]);
  assertWellFormed(plain.item, plain.made);
  const dashes = plain.made.pieces[0].strokes;
  const expected = Math.ceil(280 / (BOARD_INK.dashOn + BOARD_INK.dashOff));
  assert.equal(dashes.length, expected);
  // One after another, left to right, with gaps between them.
  for (let k = 1; k < dashes.length; k++) {
    const before = dashes[k - 1].points;
    const after = dashes[k].points;
    assert.ok(after[0].t >= before[before.length - 1].t);
    assert.ok(after[0].x > before[0].x);
  }
  assert.deepEqual(roles(dashed("end").made.pieces), ["line", "line:end-head"]);
  assert.deepEqual(roles(dashed("start").made.pieces), [
    "line",
    "line:start-head",
  ]);
  const both = dashed("both");
  assert.deepEqual(roles(both.made.pieces), [
    "line",
    "line:end-head",
    "line:start-head",
  ]);
  assertWellFormed(both.item, both.made);
});

test("dashed bent path: a short last leg's head follows the bend, nothing past the corner", () => {
  // The distance from a point to the nearest part of a route.
  const offRoute = (q: { x: number; y: number }, route: number[][]) =>
    Math.min(
      ...route.slice(1).map(([bx, by], k) => {
        const [ax, ay] = route[k];
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(
          0,
          Math.min(
            1,
            ((q.x - ax) * dx + (q.y - ay) * dy) / (dx * dx + dy * dy),
          ),
        );
        return Math.hypot(q.x - (ax + dx * t), q.y - (ay + dy * t));
      }),
    );
  for (const strokeWidth of [undefined, 8])
    for (const [d, arrow, route] of [
      [
        "M 340 40 L 600 40 L 600 60",
        "end",
        [
          [340, 40],
          [600, 40],
          [600, 60],
        ],
      ],
      [
        "M 340 60 L 340 40 L 600 40",
        "start",
        [
          [340, 60],
          [340, 40],
          [600, 40],
        ],
      ],
    ] as const) {
      const { item, made } = only({
        id: "p",
        type: "path",
        d,
        dash: true,
        arrow,
        ...(strokeWidth ? { strokeWidth } : {}),
      });
      assertWellFormed(item, made);
      const head = made.pieces.find((p) => p.key.includes(`:${arrow}-head`));
      assert.ok(head, `${d}: a head`);
      const width = JSON.parse(head.key.split("|")[2]).width;
      // The head's shaft goes round the corner, so it inks the corner too.
      const corner = { x: route[1][0], y: route[1][1] };
      assert.ok(inkNear(head.strokes, corner, width + 4), `${d}: corner inked`);
      // Its shaft keeps to the route, never past the corner into empty
      // board, and its barbs are a short way back from the tip.
      const [shaft, ...barbs] = head.strokes;
      for (const q of shaft.points)
        assert.ok(
          offRoute(q, route as unknown as number[][]) <= width + 1,
          `${d} w${strokeWidth}: shaft ink at ${q.x},${q.y} is off the route`,
        );
      const tip = arrow === "end" ? route[2] : route[0];
      assert.equal(barbs.length, 2);
      for (const q of barbs.flatMap((b) => b.points))
        assert.ok(Math.hypot(q.x - tip[0], q.y - tip[1]) <= 20 + width);
    }
});

test("path: one piece per subpath, every command followed, fill after", () => {
  const d =
    "M 100 100 C 120 80 140 80 160 100 S 200 120 220 100 Q 240 80 260 100 T 300 100 A 20 20 0 0 1 340 100 H 360 V 140 l -20 0 h -10 v 10 c 0 5 -5 5 -5 0 s -5 -5 -5 0 q -2 4 -4 0 t -4 0 a 5 5 0 0 0 -10 0 Z M 400 200 L 450 220";
  const { item, made } = only({ id: "p", type: "path", d, fill: "teal" });
  assert.deepEqual(roles(made.pieces), ["path0", "path1", "fill"]);
  assertWellFormed(item, made);
  // The start head is at the path's first point, the end head at its last,
  // as the plain board's markers are.
  const arrowed = only({
    id: "p",
    type: "path",
    d: "M 100 100 L 200 100 M 100 200 L 200 200",
    arrow: "both",
  });
  assert.deepEqual(roles(arrowed.made.pieces), ["path0", "path1"]);
  const started = only({
    id: "p",
    type: "path",
    d: "M 0 0 L 100 0 M 200 200 L 300 200",
    arrow: "start",
  });
  // Subpath 0 is drawn towards its head at (0, 0); subpath 1 is plain.
  const first = started.made.pieces[0].strokes[0].points;
  const lastPoint = first[first.length - 1];
  assert.ok(Math.hypot(lastPoint.x, lastPoint.y) < 4);
  assert.equal(started.made.pieces[1].strokes.length, 1);
  const second = started.made.pieces[1].strokes[0].points;
  assert.ok(second[0].x < second[second.length - 1].x);
  // No fill given: a path is not filled.
  assert.ok(!roles(arrowed.made.pieces).includes("fill"));
});

test("text: written at its anchor, bold with a heavier pen", () => {
  const text = (extra: J) =>
    only({ id: "t", type: "text", x: 400, y: 200, text: "Hello", ...extra });
  const xs = (made: NonNullable<ReturnType<typeof elementInk>>) => {
    const points = made.pieces[0].strokes.flatMap((s) => s.points);
    return {
      min: Math.min(...points.map((p) => p.x)),
      max: Math.max(...points.map((p) => p.x)),
    };
  };
  const start = text({ anchor: "start" });
  const middle = text({ anchor: "middle" });
  const end = text({ anchor: "end" });
  for (const t of [start, middle, end]) {
    assert.deepEqual(roles(t.made.pieces), ["text"]);
    assertWellFormed(t.item, t.made, 30);
    assert.equal(t.made.nodes.shapes.length, 1, "only the extent");
    assert.ok(t.made.nodes.texts.length > 0);
  }
  assert.ok(xs(start.made).min >= 400 - 4 && xs(start.made).min < 410);
  assert.ok(xs(end.made).max <= 400 + 4 && xs(end.made).max > 390);
  const m = xs(middle.made);
  assert.ok(Math.abs((m.min + m.max) / 2 - 400) < 10);
  // The writing sits around y.
  const ys = start.made.pieces[0].strokes.flatMap((s) =>
    s.points.map((p) => p.y),
  );
  assert.ok(Math.min(...ys) < 200 && Math.max(...ys) > 190);
  const bold = text({ bold: true });
  const width = (made: NonNullable<ReturnType<typeof elementInk>>) =>
    made.pieces[0].strokes[0].width;
  assert.ok(width(bold.made) > width(start.made) * 1.3);
  // Plain words are written with the labels' own pen, round-tipped.
  assert.equal(width(start.made), writingPenWidth(14));
  assert.equal(start.made.pieces[0].strokes[0].tip, "round");
  assert.notEqual(bold.made.pieces[0].key, start.made.pieces[0].key);
  // A colour: a palette name as a class, a hex as a fill.
  const blue = text({ color: "blue" });
  const path = all(blue.made.nodes.texts).find((n) => n.tag === "path");
  assert.match(path!.attrs!.class, /board-ink-blue/);
  const hex = text({ color: "#123456" });
  const hexPath = all(hex.made.nodes.texts).find((n) => n.tag === "path");
  assert.equal(hexPath!.attrs!.fill, "#123456");
});

test("text: characters with no glyph are wiped in as text", () => {
  const { item, made } = only({
    id: "t",
    type: "text",
    x: 100,
    y: 100,
    text: "a漢b",
  });
  assertWellFormed(item, made, 30);
  assert.equal(made.pieces[0].wipes.length, 1);
  const char = all(made.nodes.texts).find(
    (n) => n.tag === "text" && /board-ink-char/.test(n.attrs?.class ?? ""),
  );
  assert.equal(char?.text, "漢");
  assert.equal(char?.attrs?.["data-wipe"], "0");
  // The whole words are there once as unseen text, for a quoting mark.
  const quote = all(made.nodes.texts).find(
    (n) => n.tag === "text" && n.attrs?.class === "board-ink-quote",
  );
  assert.equal(quote?.text, "a漢b");
  assert.equal(quote?.attrs?.["data-ink"], undefined);
});

test("text: an arrow between letters is pen-written like them", () => {
  const { item, made } = only({
    id: "t",
    type: "text",
    x: 100,
    y: 100,
    text: "a→b",
  });
  assertWellFormed(item, made, 30);
  for (const piece of made.pieces) assert.equal(piece.wipes.length, 0);
  assert.ok(made.pieces[0].strokes.length >= 4, "a, the arrow and b in ink");
  const chars = all(made.nodes.texts).filter((n) =>
    /board-ink-char/.test(n.attrs?.class ?? ""),
  );
  assert.deepEqual(chars, []);
  // The arrow's strokes lie between the a's and the b's.
  const xs = made.pieces[0].strokes.map((s) => s.points[0].x);
  assert.ok(Math.max(...xs) - Math.min(...xs) > 10);
});

test("connector: straight and curved, with its label on a backing", () => {
  const a = rect("a", { x: 0, y: 0, w: 100, h: 100 });
  const b = rect("b", { x: 400, y: 0, w: 100, h: 100 });
  for (const extra of [{}, { curve: 1 }, { curve: -0.5 }]) {
    const out = inked(
      scene(a, b, {
        id: "c",
        type: "connector",
        from: "a",
        to: "b",
        label: "calls",
        ...extra,
      }),
    );
    const { item, made } = out[2];
    assert.deepEqual(roles(made.pieces), ["route", "label0"]);
    assertWellFormed(item, made);
    const route = made.pieces[0].strokes.flatMap((s) => s.points);
    // From the right edge of a to the left edge of b.
    assert.ok(Math.min(...route.map((p) => p.x)) < 120);
    assert.ok(Math.max(...route.map((p) => p.x)) > 380);
    if ("curve" in extra) {
      const bulge = Math.max(...route.map((p) => Math.abs(p.y - 50)));
      assert.ok(bulge > 20, `curved connector bulges ${bulge}`);
    }
    // The label on the line is backed: a wipe before the words.
    const label = made.pieces[1];
    assert.equal(label.wipes.length, 1);
    assert.deepEqual(label.wipes[0], { from: 0, to: BOARD_INK.backingMs });
    const bg = all(made.nodes.texts).find(
      (n) => n.attrs?.class === "board-label-bg",
    );
    assert.equal(bg?.attrs?.["data-wipe"], "0");
    assert.equal(bg?.attrs?.["data-ink"], "1");
  }
  // A connector to something not on the board has no ink.
  const lost = layoutBoard(
    scene({ id: "c", type: "connector", from: "x", to: "y" }),
  ).items[0];
  assert.equal(elementInk(lost, hand), undefined);
});

test("line label: on a backing, in the texts layer", () => {
  const { item, made } = only({
    id: "l",
    type: "line",
    x1: 100,
    y1: 300,
    x2: 500,
    y2: 300,
    label: "flow",
  });
  assert.deepEqual(roles(made.pieces), ["line", "label0"]);
  assertWellFormed(item, made);
  assert.ok(
    all(made.nodes.texts).some((n) => n.attrs?.class === "board-label-bg"),
  );
});

test("callout: a muted leader, then its words on a backing", () => {
  const out = inked(
    scene(rect("a", { x: 300, y: 200 }), {
      id: "n",
      type: "callout",
      target: "a",
      text: "the API",
    }),
  );
  const { item, made } = out[1];
  assert.deepEqual(roles(made.pieces), ["leader", "text"]);
  assertWellFormed(item, made);
  assert.match(
    all(made.nodes.texts).find((n) => n.tag === "path")!.attrs!.class,
    /board-ink-muted/,
  );
  assert.equal(made.pieces[1].wipes.length, 1);
});

test("emphasis cross: drawn last, over the box or the middle of a line", () => {
  const boxed = only(rect("a", { label: "Old", emphasis: "cross" }));
  assert.deepEqual(roles(boxed.made.pieces), [
    "outline",
    "fill",
    "label0",
    "cross0",
    "cross1",
  ]);
  assertWellFormed(boxed.item, boxed.made);
  // The cross runs corner to corner.
  const cross = boxed.made.pieces[3].strokes.flatMap((s) => s.points);
  assert.ok(Math.min(...cross.map((p) => p.x)) < 115);
  assert.ok(Math.max(...cross.map((p) => p.x)) > 285);
  const lined = only({
    id: "l",
    type: "line",
    x1: 100,
    y1: 100,
    x2: 300,
    y2: 100,
    emphasis: "cross",
  });
  assert.deepEqual(roles(lined.made.pieces), ["line", "cross0", "cross1"]);
  const small = lined.made.pieces[1].strokes.flatMap((s) => s.points);
  for (const p of small) {
    assert.ok(Math.abs(p.x - 200) <= BOARD_INK.crossHalf + 4);
    assert.ok(Math.abs(p.y - 100) <= BOARD_INK.crossHalf + 4);
  }
  for (const piece of lined.made.pieces.slice(1))
    for (const s of piece.strokes)
      for (const p of s.points) assert.ok(Number.isFinite(p.x));
  // A callout is never crossed.
  const out = inked(
    scene(rect("a"), {
      id: "n",
      type: "callout",
      target: "a",
      text: "note",
      emphasis: "cross",
    }),
  );
  assert.ok(!roles(out[1].made.pieces).some((r) => r.startsWith("cross")));
});

test("the same element and hand give the same ink; another hand differs", () => {
  const el = rect("a", { label: "Same" });
  assert.deepEqual(only(el).made, only(el).made);
  const mine = only(el).made.pieces;
  const theirs = only(el, otherHand).made.pieces;
  // The same keys: the ink is what was drawn, not whose hand.
  assert.deepEqual(
    mine.map((p) => p.key),
    theirs.map((p) => p.key),
  );
  assert.notDeepEqual(mine[0].strokes, theirs[0].strokes);
});

// ---------------------------------------------------------------------------
// Keys across boards
// ---------------------------------------------------------------------------

function draw(board: J[], ink = createBoardInk(hand)): ElementInk[] {
  ink.reset();
  boardSvg(board, { uid: "u", title: "t", ink: ink.ink });
  return ink.elements();
}
const keysOf = (elements: ElementInk[], id: string) =>
  elements.find((e) => e.id === id)!.pieces.map((p) => p.key);

test("createBoardInk keeps each element's ink by index until reset", () => {
  const ink = createBoardInk(hand);
  const board = scene(rect("a"), {
    id: "t",
    type: "text",
    x: 5,
    y: 50,
    text: "hi",
  });
  const svg = boardSvg(board, { uid: "u", title: "t", ink: ink.ink });
  const els = ink.elements();
  assert.deepEqual(
    els.map((e) => [e.index, e.id]),
    [
      [0, "a"],
      [1, "t"],
    ],
  );
  // The nodes in the figure are the ink's, under each element's group.
  const groups: LessonNode[] = [];
  walk(svg, (n) => {
    if (n.attrs?.["data-board-index"] !== undefined) groups.push(n);
  });
  for (const index of ["0", "1"])
    assert.ok(
      groups
        .filter((g) => g.attrs!["data-board-index"] === index)
        .some((g) => all([g]).some((n) => n.attrs?.["data-ink"] === "0")),
      `element ${index} has no ink`,
    );
  ink.reset();
  assert.deepEqual(ink.elements(), []);
});

test("keys: an element left alone keeps its keys when another is added", () => {
  const before = scene(
    rect("a", { label: "Client" }),
    { id: "e", type: "ellipse", cx: 600, cy: 200, rx: 60, ry: 30 },
    { id: "c", type: "connector", from: "a", to: "e", label: "calls" },
  );
  const after = [
    ...before,
    ...scene({ id: "t", type: "text", x: 100, y: 400, text: "new" }),
  ];
  const one = draw(before);
  const two = draw(after);
  for (const id of ["a", "e", "c"]) {
    assert.deepEqual(keysOf(two, id), keysOf(one, id), id);
    assert.deepEqual(
      two.find((e) => e.id === id)!.pieces,
      one.find((e) => e.id === id)!.pieces,
    );
  }
  assert.equal(two.length, 4);
});

test("keys: moving an element changes them, and its connector's", () => {
  const board = (x: number) =>
    scene(rect("a", { x, label: "Client" }), rect("b", { x: 600 }), {
      id: "c",
      type: "connector",
      from: "a",
      to: "b",
    });
  const one = draw(board(100));
  const two = draw(board(140));
  const a1 = keysOf(one, "a");
  const a2 = keysOf(two, "a");
  a1.forEach((key, k) => assert.notEqual(a2[k], key));
  assert.notDeepEqual(keysOf(two, "c"), keysOf(one, "c"));
  assert.deepEqual(keysOf(two, "b"), keysOf(one, "b"));
});

test("keys: a cross keeps the outline's keys and adds its own", () => {
  const one = draw(scene(rect("a", { label: "Old" })));
  const two = draw(scene(rect("a", { label: "Old", emphasis: "cross" })));
  const before = keysOf(one, "a");
  const after = keysOf(two, "a");
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 2);
  for (const key of after.slice(before.length)) {
    assert.ok(!before.includes(key));
    assert.match(key, /^a\|cross/);
  }
});

test("keys: recolouring redraws what changed colour; relabelling only the words", () => {
  const one = draw(scene(rect("a", { label: "Old", fill: "teal" })));
  const two = draw(
    scene(rect("a", { label: "Old", fill: "coral", stroke: "red" })),
  );
  const [o1k, f1k, w1k] = keysOf(one, "a");
  const [o2k, f2k, w2k] = keysOf(two, "a");
  assert.notEqual(o2k, o1k);
  assert.notEqual(f2k, f1k);
  assert.equal(w2k, w1k);
  const three = draw(scene(rect("a", { label: "New", fill: "teal" })));
  const [o1, f1, w1] = keysOf(one, "a");
  const [o3, f3, w3] = keysOf(three, "a");
  assert.equal(o3, o1);
  assert.equal(f3, f1);
  assert.notEqual(w3, w1);
});

// ---------------------------------------------------------------------------
// touchedInOrder
// ---------------------------------------------------------------------------

const add = (...elements: J[]): J => ({ op: "add", elements });
const update = (id: string, set: J): J => ({ op: "update", id, set });

test("touchedInOrder: new and changed ids in first-touch order, others left out", () => {
  const ops: J[] = [
    add(rect("a"), rect("b", { x: 400 })),
    add({ id: "t", type: "text", x: 5, y: 5, text: "hi" }),
    update("b", { x: 420 }),
    update("t", { text: "hello" }),
    add(rect("z", { y: 400 })),
  ];
  assert.deepEqual(touchedInOrder(ops, 1), ["t", "b", "z"]);
  assert.deepEqual(touchedInOrder(ops, 2), ["b", "t", "z"]);
  assert.deepEqual(touchedInOrder(ops, 0), ["a", "b", "t", "z"]);
  assert.deepEqual(touchedInOrder(ops, ops.length), []);
  // An update that changes nothing touches nothing.
  assert.deepEqual(
    touchedInOrder([add(rect("a")), update("a", { x: 100 })], 1),
    [],
  );
  // A removed element is not listed.
  assert.deepEqual(
    touchedInOrder([add(rect("a")), { op: "remove", ids: ["a"] }], 1),
    [],
  );
});

test("touchedInOrder: an element moved by what it hangs on is listed", () => {
  const ops: J[] = [
    add(rect("a"), rect("b", { x: 600 }), {
      id: "c",
      type: "connector",
      from: "a",
      to: "b",
    }),
    update("a", { y: 300 }),
  ];
  assert.deepEqual(touchedInOrder(ops, 1), ["a", "c"]);
});

// ---------------------------------------------------------------------------
// What the plain board honours, the ink honours too
// ---------------------------------------------------------------------------

test("stroke none: no outline or line; an invisible frame is left to the plain board", () => {
  const frame = inked(scene(rect("f", { fill: "none", stroke: "none" })))[0];
  assert.equal(frame.made, undefined);
  const filled = only(rect("a", { fill: "teal", stroke: "none" }));
  assert.deepEqual(roles(filled.made.pieces), ["fill"]);
  const line = only({
    id: "l",
    type: "line",
    x1: 0,
    y1: 0,
    x2: 100,
    y2: 0,
    stroke: "none",
  });
  assert.deepEqual(roles(line.made.pieces), []);
});

test("opacity: carried by every stroke, the words and the fill", () => {
  const { made } = only(rect("a", { fill: "teal", opacity: 0.4, label: "x" }));
  const nodes = all([...made.nodes.shapes, ...made.nodes.texts]);
  const outline = nodes.filter(
    (n) => n.tag === "path" && /board-ink-shape/.test(n.attrs?.class ?? ""),
  );
  assert.ok(outline.length > 0);
  for (const n of outline) assert.equal(n.attrs?.opacity, "0.4");
  const fill = nodes.find((n) => /board-ink-fill/.test(n.attrs?.class ?? ""));
  assert.equal(fill?.attrs?.opacity, "0.4");
  const words = nodes.find((n) => n.attrs?.class === "board-ink-words");
  assert.equal(words?.attrs?.opacity, "0.4");
  // Inside the group the strokes carry none of their own.
  for (const n of words?.children ?? [])
    assert.equal(n.attrs?.opacity, undefined);
  // Opacity is part of how it looks: a change of it redraws.
  const plain = only(rect("a", { fill: "teal", label: "x" }));
  assert.notEqual(plain.made.pieces[0].key, made.pieces[0].key);
});

test("a fill lies under its outline in the page, though drawn after it", () => {
  const { made } = only(rect("a", { fill: "teal" }));
  assert.deepEqual(roles(made.pieces), ["outline", "fill"]);
  const shapes = made.nodes.shapes.filter(
    (n) => n.attrs?.class !== "board-ink-extent",
  );
  assert.match(shapes[0].attrs?.class ?? "", /board-ink-fill/);
  assert.match(shapes[1].attrs?.class ?? "", /board-ink-shape/);
});

test("a path whose data does not parse is left to the plain board", () => {
  const out = inked(scene({ id: "ok", type: "path", d: "M 0 0 L 10 10" }));
  assert.ok(out[0].made);
  const bad = layoutBoard([
    { id: "p", type: "path", d: "M 0 0 <script>", fill: "teal" } as J,
  ]).items;
  for (const item of bad) assert.equal(elementInk(item, hand), undefined);
});

test("touchedInOrder: a callout comes right after its target, before later adds", () => {
  const ops: J[] = [
    add(rect("a"), { id: "k", type: "callout", target: "a", text: "here" }),
    update("a", { x: 300 }),
    add(rect("z", { y: 400 })),
  ];
  assert.deepEqual(touchedInOrder(ops, 1), ["a", "k", "z"]);
});

// ---------------------------------------------------------------------------
// Dashed closed shapes and rounded boxes, as the plain board draws them
// ---------------------------------------------------------------------------

/** A hand that goes round each way, and one of each box habit. */
const handWhere = (want: (h: ReturnType<typeof createHand>) => boolean) => {
  for (let k = 0; k < 500; k++) {
    const h = createHand(`outline-hand-${k}`);
    if (want(h)) return h;
  }
  throw new Error("no such hand");
};
const outlineHands = [
  handWhere((h) => h.circleDirection === "clockwise"),
  handWhere((h) => h.circleDirection === "counter-clockwise"),
  handWhere((h) => h.boxStrokes === 1),
  handWhere((h) => h.boxStrokes === 4),
];

/** How far a point is from a rect's edge, its corners rounded by `r`. */
function offRoundedEdge(
  p: { x: number; y: number },
  x: number,
  y: number,
  w: number,
  h: number,
  r = 0,
) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const qx = Math.abs(p.x - cx) - (w / 2 - r);
  const qy = Math.abs(p.y - cy) - (h / 2 - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return Math.abs(outside + Math.min(Math.max(qx, qy), 0) - r);
}

const outlinePiece = (made: { pieces: InkPiece[] }) => {
  const piece = made.pieces.find((p) => p.key.split("|")[1] === "outline");
  assert.ok(piece, "an outline piece");
  return piece;
};
/** Whether any stroke's centre line passes within `within` of `q`. */
const inkNear = (
  strokes: InkPiece["strokes"],
  q: { x: number; y: number },
  within: number,
) =>
  strokes.some((s) =>
    s.points.some((a, k) => {
      const z = s.points[k + 1] ?? a;
      const dx = z.x - a.x;
      const dy = z.y - a.y;
      const along = dx * dx + dy * dy;
      const t = along
        ? Math.max(
            0,
            Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / along),
          )
        : 0;
      return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy) <= within;
    }),
  );

test("dashed rect: short dashes walked round the outline, every corner drawn", () => {
  for (const h of outlineHands) {
    const { item, made } = only(rect("r", { dash: true }), h);
    assertWellFormed(item, made);
    assert.deepEqual(roles(made.pieces), ["outline", "fill"]);
    const strokes = outlinePiece(made).strokes;
    const period = BOARD_INK.dashOn + BOARD_INK.dashOff;
    const around = 2 * (200 + 100);
    assert.ok(
      Math.abs(strokes.length - around / period) <= 4,
      `${strokes.length} dashes`,
    );
    for (const s of strokes) {
      for (const p of s.points)
        assert.ok(offRoundedEdge(p, 100, 100, 200, 100) < 0.5, "on the edge");
      // Each dash is short: a dash's length, stretched a little at most.
      const first = s.points[0];
      const last = s.points[s.points.length - 1];
      assert.ok(Math.hypot(last.x - first.x, last.y - first.y) < period);
    }
    for (const corner of [
      { x: 100, y: 100 },
      { x: 300, y: 100 },
      { x: 300, y: 200 },
      { x: 100, y: 200 },
    ])
      assert.ok(
        inkNear(strokes, corner, 0.5),
        `corner ${corner.x},${corner.y}`,
      );
    // One after another in time, with a pen-up between them.
    for (let k = 1; k < strokes.length; k++)
      assert.ok(
        strokes[k].points[0].t >
          strokes[k - 1].points[strokes[k - 1].points.length - 1].t,
      );
    // The first dash goes through the top left, where the hand starts.
    assert.ok(inkNear([strokes[0]], { x: 100, y: 100 }, 0.5));
  }
  // The key tells a dashed rect from a solid one.
  const solid = outlinePiece(only(rect("r")).made).key;
  assert.notEqual(
    outlinePiece(only(rect("r", { dash: true })).made).key,
    solid,
  );
});

test("dashed ellipse: dashes that follow the ellipse all the way round", () => {
  for (const h of outlineHands) {
    const { item, made } = only(
      {
        id: "e",
        type: "ellipse",
        cx: 300,
        cy: 200,
        rx: 100,
        ry: 50,
        dash: true,
      },
      h,
    );
    assertWellFormed(item, made);
    const strokes = outlinePiece(made).strokes;
    assert.ok(strokes.length > 15, `${strokes.length} dashes`);
    for (const s of strokes)
      for (const p of s.points) {
        const e = Math.hypot((p.x - 300) / 100, (p.y - 200) / 50);
        assert.ok(Math.abs(e - 1) < 0.02, "on the ellipse");
      }
    // Every side of it has ink.
    for (const q of [
      { x: 300, y: 150 },
      { x: 400, y: 200 },
      { x: 300, y: 250 },
      { x: 200, y: 200 },
    ])
      assert.ok(inkNear(strokes, q, BOARD_INK.dashOff + 1));
    assert.ok(
      inkNear([strokes[0]], { x: 300, y: 150 }, 1),
      "starts at the top",
    );
  }
});

test("dashed closed polygon: dashes along its sides, a dash on each corner", () => {
  const corners = [
    { x: 100, y: 300 },
    { x: 200, y: 120 },
    { x: 300, y: 300 },
  ];
  for (const h of outlineHands) {
    const { item, made } = only(
      {
        id: "t",
        type: "polygon",
        points: corners.map((p) => [p.x, p.y]),
        dash: true,
        fill: "teal",
      },
      h,
    );
    assertWellFormed(item, made);
    assert.deepEqual(roles(made.pieces), ["outline", "fill"]);
    const strokes = outlinePiece(made).strokes;
    assert.ok(strokes.length > 20, `${strokes.length} dashes`);
    const offSides = (p: { x: number; y: number }) =>
      Math.min(
        ...corners.map((a, i) => {
          const z = corners[(i + 1) % 3];
          const dx = z.x - a.x;
          const dy = z.y - a.y;
          const t = Math.max(
            0,
            Math.min(
              1,
              ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy),
            ),
          );
          return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
        }),
      );
    for (const s of strokes)
      for (const p of s.points) assert.ok(offSides(p) < 0.5, "on a side");
    for (const corner of corners) assert.ok(inkNear(strokes, corner, 1.5));
  }
});

test("rounded rect: one unbroken loop on the rounded outline, none in the cut corners", () => {
  for (const h of outlineHands) {
    const { item, made } = only(rect("r", { rx: 24, fill: "teal" }), h);
    assertWellFormed(item, made);
    assert.deepEqual(roles(made.pieces), ["outline", "fill"]);
    const strokes = outlinePiece(made).strokes;
    assert.equal(strokes.length, 1, "one stroke");
    const points = strokes[0].points;
    for (const p of points)
      assert.ok(
        offRoundedEdge(p, 100, 100, 200, 100, 24) < 0.5,
        "on the outline",
      );
    // Nothing out where a square corner would be.
    for (const p of points) {
      const inCorner =
        (p.x < 100 + 24 * 0.29 || p.x > 300 - 24 * 0.29) &&
        (p.y < 100 + 24 * 0.29 || p.y > 200 - 24 * 0.29);
      assert.ok(!inCorner, `${p.x},${p.y} in a cut corner`);
    }
    // All the way round: the middle of every side and every curve.
    for (const q of [
      { x: 200, y: 100 },
      { x: 300, y: 150 },
      { x: 200, y: 200 },
      { x: 100, y: 150 },
      { x: 124 - 24 * Math.SQRT1_2, y: 124 - 24 * Math.SQRT1_2 },
      { x: 276 + 24 * Math.SQRT1_2, y: 176 + 24 * Math.SQRT1_2 },
    ])
      assert.ok(inkNear(strokes, q, 3), `${q.x},${q.y}`);
    // It starts at the top left and goes the hand's way: along the top first
    // when it goes clockwise, down the left when it does not.
    const start = points[0];
    assert.ok(start.x < 124 && start.y < 124, "starts at the top left");
    const away = points.find((p) => p.x > 150 || p.y > 150);
    assert.ok(away);
    if (h.circleDirection === "clockwise") assert.ok(away.x > 150, "top first");
    else assert.ok(away.y > 150, "left side first");
  }
  // The fill keeps its rounded corners, under the outline.
  const { made } = only(rect("r", { rx: 24, fill: "teal" }));
  const fill = made.nodes.shapes.find((n) => n.attrs?.["data-wipe"] === "0");
  assert.equal(fill?.attrs?.rx, "24");
  // The key tells a rounded rect from a square one.
  assert.notEqual(
    outlinePiece(made).key,
    outlinePiece(only(rect("r", { fill: "teal" })).made).key,
  );
});

test("rounded rect: corners cut to half the side as the plain board's are", () => {
  // rx bigger than half the height: the ends are half-ellipses, 30 by 25.
  const { made } = only(rect("r", { x: 100, y: 100, w: 200, h: 50, rx: 30 }));
  const points = outlinePiece(made).strokes[0].points;
  for (const p of points) {
    if (p.x < 130) {
      const e = Math.hypot((p.x - 130) / 30, (p.y - 125) / 25);
      assert.ok(Math.abs(e - 1) < 0.03, "on the left end's curve");
    }
  }
});

test("rect with rx 0: the hand's own box, as before", () => {
  for (const h of outlineHands) {
    const square = outlinePiece(only(rect("r", { rx: 0 }), h).made);
    const plain = outlinePiece(only(rect("r"), h).made);
    assert.equal(square.key, plain.key);
    assert.deepEqual(square.strokes, plain.strokes);
    assert.equal(square.strokes.length, h.boxStrokes);
  }
});

test("keys: changing a filled rect's corners redraws its fill too", () => {
  const keyOf = (extra: J, role: string) =>
    only(rect("r", { fill: "teal", ...extra })).made.pieces.find(
      (p) => p.key.split("|")[1] === role,
    )!.key;
  for (const role of ["outline", "fill"]) {
    assert.notEqual(keyOf({ rx: 12 }, role), keyOf({}, role), role);
    assert.notEqual(keyOf({ rx: 12 }, role), keyOf({ rx: 20 }, role), role);
    // Square either way: the same ink.
    assert.equal(keyOf({ rx: 0 }, role), keyOf({}, role), role);
  }
});

/** The narrower side of the box round each painted path of a piece. */
const paintedWidths = (
  made: NonNullable<ReturnType<typeof elementInk>>,
  piece: number,
) =>
  all(made.nodes.shapes)
    .filter(
      (n) =>
        n.tag === "path" &&
        n.attrs?.["data-ink"] === String(piece) &&
        n.attrs?.["data-wipe"] === undefined,
    )
    .map((n) => {
      const nums = (n.attrs!.d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
      const xs = nums.filter((_, i) => i % 2 === 0);
      const ys = nums.filter((_, i) => i % 2 === 1);
      return Math.min(
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      );
    });

test("thick dashes: every dash keeps its width, longer than it is wide, with open gaps", () => {
  for (const strokeWidth of [6, 12])
    for (const h of outlineHands) {
      for (const el of [
        rect("r", { dash: true, strokeWidth }),
        {
          id: "l",
          type: "line",
          x1: 100,
          y1: 100,
          x2: 400,
          y2: 100,
          dash: true,
          strokeWidth,
        },
      ]) {
        const { item, made } = only(el, h);
        assertWellFormed(item, made, 24 + strokeWidth);
        const k = made.pieces.findIndex((p) =>
          ["outline", "line"].includes(p.key.split("|")[1]),
        );
        const strokes = made.pieces[k].strokes;
        const ink = strokes[0].width;
        const widths = paintedWidths(made, k);
        assert.equal(widths.length, strokes.length);
        for (const w of widths)
          assert.ok(w > 0.7 * ink, `${el.id} ${strokeWidth}: ${w} vs ${ink}`);
        // Each whole dash is clearly longer than the pen is wide.
        const lengths = strokes.map((s) => {
          const a = s.points[0];
          const b = s.points[s.points.length - 1];
          return Math.hypot(b.x - a.x, b.y - a.y);
        });
        const longest = Math.max(...lengths);
        assert.ok(longest > 2 * ink, `${el.id} ${strokeWidth}: ${longest}`);
        // A line's gaps stay open: the next dash starts past the last one's
        // painted end.
        if (el.type === "line")
          for (let j = 1; j < strokes.length; j++) {
            const before = strokes[j - 1].points;
            const gap = strokes[j].points[0].x - before[before.length - 1].x;
            assert.ok(gap > ink, `${strokeWidth}: gap ${gap}`);
          }
      }
    }
});

test("small thick dashed shapes: dashes on every side, still read as dashed", () => {
  for (const h of outlineHands) {
    // A 40x30 box at width 10: a corner dash and one between on every side.
    const box = only(
      rect("r", { w: 40, h: 30, dash: true, strokeWidth: 10 }),
      h,
    );
    const k = box.made.pieces.findIndex(
      (p) => p.key.split("|")[1] === "outline",
    );
    const strokes = box.made.pieces[k].strokes;
    assert.ok(strokes.length >= 8, `box: ${strokes.length} dashes`);
    const mids = strokes.map((s) => s.points[Math.floor(s.points.length / 2)]);
    const sides = [
      (p: { x: number; y: number }) =>
        Math.abs(p.y - 100) < 4 && p.x > 110 && p.x < 130,
      (p: { x: number; y: number }) =>
        Math.abs(p.y - 130) < 4 && p.x > 110 && p.x < 130,
      (p: { x: number; y: number }) =>
        Math.abs(p.x - 100) < 4 && p.y > 107 && p.y < 123,
      (p: { x: number; y: number }) =>
        Math.abs(p.x - 140) < 4 && p.y > 107 && p.y < 123,
    ];
    for (const [i, side] of sides.entries())
      assert.ok(mids.some(side), `box side ${i} has no dash of its own`);
    // A 50x40 ellipse at width 12: six or so dashes round it, not two bars.
    const ring = only(
      {
        id: "e",
        type: "ellipse",
        cx: 200,
        cy: 200,
        rx: 25,
        ry: 20,
        dash: true,
        strokeWidth: 12,
      },
      h,
    );
    const r = ring.made.pieces.findIndex(
      (p) => p.key.split("|")[1] === "outline",
    );
    const dots = ring.made.pieces[r].strokes;
    assert.ok(dots.length >= 5, `ellipse: ${dots.length} dashes`);
    // Every quarter of the ring has ink of its own.
    const angles = new Set(
      dots.map((s) => {
        const p = s.points[Math.floor(s.points.length / 2)];
        return Math.floor(
          ((Math.atan2(p.y - 200, p.x - 200) + 2 * Math.PI) % (2 * Math.PI)) /
            (Math.PI / 2),
        );
      }),
    );
    assert.equal(angles.size, 4, `ellipse quarters ${[...angles]}`);
  }
  // A big thick dashed box keeps its long dashes.
  const big = only(rect("r", { dash: true, strokeWidth: 10 }));
  const k = big.made.pieces.findIndex((p) => p.key.split("|")[1] === "outline");
  assert.ok(big.made.pieces[k].strokes.length < 20);
});

test("thick dashed line: dashes spread end to end, no stub left at the end", () => {
  for (const [x2, y2, strokeWidth] of [
    [140, 140, 8],
    [157, 100, 8],
    [230, 100, 12],
    [400, 100, 6],
  ]) {
    const { made } = only({
      id: "l",
      type: "line",
      x1: 100,
      y1: 100,
      x2,
      y2,
      dash: true,
      strokeWidth,
    });
    const strokes = made.pieces[0].strokes;
    const lengths = strokes.map((s) => {
      const a = s.points[0];
      const b = s.points[s.points.length - 1];
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    const longest = Math.max(...lengths);
    for (const length of lengths)
      assert.ok(length > 0.8 * longest, `${x2},${y2}: ${lengths}`);
    // The last dash ends at the line's end.
    const last = strokes[strokes.length - 1].points;
    const tip = last[last.length - 1];
    assert.ok(Math.hypot(tip.x - x2, tip.y - y2) < 3, `${x2},${y2} ends short`);
  }
});

test("short thick dashed arrow: a head that reads as one, or drawn solid", () => {
  const arrow = (x2: number) =>
    only({
      id: "a",
      type: "line",
      x1: 100,
      y1: 100,
      x2,
      y2: 100,
      dash: true,
      strokeWidth: 12,
      arrow: "end",
    }).made;
  // Too short for dashes and a head: one solid arrow.
  const short = arrow(170);
  assert.deepEqual(roles(short.pieces), ["line"]);
  const xs = short.pieces[0].strokes.flatMap((s) => s.points.map((p) => p.x));
  assert.ok(Math.min(...xs) < 103 && Math.max(...xs) > 167);
  // Long enough: dashes, then a head reaching back three pen widths or more.
  const longer = arrow(220);
  assert.deepEqual(roles(longer.pieces), ["line", "line:end-head"]);
  const ink = longer.pieces[0].strokes[0].width;
  const head = longer.pieces[1].strokes.flatMap((s) =>
    s.points.map((p) => p.x),
  );
  assert.ok(220 - Math.min(...head) >= 3 * ink - 1, `${Math.min(...head)}`);
});

test("dashed arrow heads: no head paints over a gap, every dash stands apart", () => {
  for (const [n, h] of outlineHands.entries())
    for (const [x2, strokeWidth, arrow] of [
      [240, 8, "both"],
      [840, 12, "both"],
      [500, 6, "end"],
      [220, 12, "start"],
      [380, undefined, "both"],
    ] as const) {
      const { made } = only(
        {
          id: "a",
          type: "line",
          x1: 100,
          y1: 100,
          x2,
          y2: 100,
          dash: true,
          ...(strokeWidth ? { strokeWidth } : {}),
          arrow,
        },
        h,
      );
      const label = `hand ${n} ${x2} ${strokeWidth} ${arrow}`;
      const heads = arrow === "both" ? 2 : 1;
      assert.equal(made.pieces.length, 1 + heads, label);
      const ink = made.pieces[0].strokes[0].width;
      // Each dash, and each head with its shaft, as the stretch of the line
      // it covers.
      const spans = [
        ...made.pieces[0].strokes.map((s) => s.points),
        ...made.pieces.slice(1).map((p) => p.strokes.flatMap((s) => s.points)),
      ]
        .map((ps) => {
          const xs = ps.map((p) => p.x);
          return [Math.min(...xs), Math.max(...xs)];
        })
        .sort((a, b) => a[0] - b[0]);
      assert.ok(made.pieces[0].strokes.length >= 1, label);
      // Every one is apart from the next, by a gap wider than half the pen.
      for (let k = 1; k < spans.length; k++)
        assert.ok(
          spans[k][0] - spans[k - 1][1] > ink / 2,
          `${label}: ${JSON.stringify(spans)}`,
        );
    }
});

test("dashes: the pen moves at one speed, small shape or large", () => {
  const msPerUnit = (el: J) => {
    const { made } = only(el);
    const k = made.pieces.findIndex((p) =>
      ["outline", "line"].includes(p.key.split("|")[1]),
    );
    const strokes = made.pieces[k].strokes;
    const ink = strokes.reduce(
      (sum, s) =>
        sum +
        s.points
          .slice(1)
          .reduce(
            (a, p, j) =>
              a + Math.hypot(p.x - s.points[j].x, p.y - s.points[j].y),
            0,
          ),
      0,
    );
    const drawing = strokes.reduce(
      (sum, s) => sum + s.points[s.points.length - 1].t - s.points[0].t,
      0,
    );
    return drawing / ink;
  };
  const big = msPerUnit(rect("r", { dash: true, strokeWidth: 10 }));
  for (const el of [
    rect("r", { w: 40, h: 30, dash: true, strokeWidth: 10 }),
    {
      id: "e",
      type: "ellipse",
      cx: 200,
      cy: 200,
      rx: 25,
      ry: 20,
      dash: true,
      strokeWidth: 12,
    },
    {
      id: "l",
      type: "line",
      x1: 100,
      y1: 100,
      x2: 157,
      y2: 140,
      dash: true,
      strokeWidth: 8,
    },
  ] as J[]) {
    const small = msPerUnit(el);
    assert.ok(
      small < 1.35 * big && small > 0.65 * big,
      `${el.id}: ${small} ms a unit against ${big}`,
    );
  }
});
