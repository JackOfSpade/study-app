import assert from "node:assert/strict";
import test from "node:test";
import {
  GEOMETRY,
  arrowRoute,
  boxAround,
  bracketPath,
  clippedAtEdge,
  curvePoints,
  enclosingEllipse,
  enclosingShape,
  freeSpots,
  highlightBands,
  inscribedEllipse,
  lineGroups,
  lineRuns,
  nearestFreeSpot,
  outlinePoints,
  paintedBounds,
  placeLabel,
  rectContains,
  rectsIntersect,
  rectsUnion,
  resolvePlacement,
  ringAround,
  ringRadius,
  shapeBounds,
  strikeSegment,
  strikeSegments,
  underlineSegments,
  verdict,
} from "../src/hand/geometry";
import type { OutlineShape, Point, Rect, Verdict } from "../src/hand/geometry";

const rect = (x: number, y: number, w: number, h: number): Rect => ({
  x,
  y,
  w,
  h,
});
const near = (actual: number, expected: number, accuracy = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= accuracy,
    `${actual} is not ${expected} (within ${accuracy})`,
  );
/** The box of an outline's sample points: what the Swift tests read back from the parsed SVG path. */
const boxOf = (shape: OutlineShape, n = 48): Rect => {
  const box = paintedBounds(outlinePoints(shape, n).points, 0);
  assert.ok(box);
  return box;
};
const inside = (p: Point, r: Rect) =>
  p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

// ---------------------------------------------------------------------------------------------------------------
// Ported from AI-Chalkboard tests/AIChalkboardCoreTests/MCPShapeGeometryTests.swift (8 cases): the two-arc ellipse
// and the three highlight outlines. The Swift tests parse the emitted SVG path and read its bounding box; here the
// box is read from the sample points, which hit the four extremes exactly when n is a multiple of four.
// ---------------------------------------------------------------------------------------------------------------

test("ported: a round ellipse outline is centred with a diameter of twice the radius", () => {
  const box = boxOf({ kind: "ring", cx: 100, cy: 50, rx: 26, ry: 26 });
  near(box.x, 74, 1e-6);
  near(box.x + box.w, 126, 1e-6);
  near(box.y, 24, 1e-6);
  near(box.y + box.h, 76, 1e-6);
  near(box.w, 52, 1e-6);
  near(box.h, 52, 1e-6);
});

test("ported: a true ellipse outline uses each radius on its own axis", () => {
  const box = boxOf({ kind: "ellipse", cx: 200, cy: 80, rx: 60, ry: 15 });
  near(box.x, 140, 1e-6);
  near(box.x + box.w, 260, 1e-6);
  near(box.y, 65, 1e-6);
  near(box.y + box.h, 95, 1e-6);
  near(box.w, 120, 1e-6);
  near(box.h, 30, 1e-6);
});

test("ported: a far-from-origin ring matches the case verified in the native app", () => {
  const box = boxOf({ kind: "ring", cx: 2722, cy: 284, rx: 26, ry: 26 });
  near(box.x, 2696, 1e-6);
  near(box.x + box.w, 2748, 1e-6);
  near(box.y, 258, 1e-6);
  near(box.y + box.h, 310, 1e-6);
});

test("ported: a far-from-origin ellipse stays centred", () => {
  const box = boxOf({ kind: "ellipse", cx: 2722, cy: 284, rx: 40, ry: 12 });
  near(box.x + box.w / 2, 2722, 1e-6);
  near(box.y + box.h / 2, 284, 1e-6);
  near(box.w, 80, 1e-6);
  near(box.h, 24, 1e-6);
});

test("ported: the box outline traces the padded bounds (M 92 192 H 408 V 288 H 92 Z)", () => {
  const box = boxAround(rect(100, 200, 300, 80), 8, 0);
  assert.deepEqual(box, {
    kind: "box",
    x: 92,
    y: 192,
    w: 316,
    h: 96,
    radius: 0,
  });
  // The same corners in the same order as the native path: top-left, then clockwise.
  const { points } = outlinePoints(box!, 8);
  assert.deepEqual(points[0], { x: 92, y: 192 });
  assert.deepEqual(boxOf(box!, 824), rect(92, 192, 316, 96));
});

test("ported: the inscribed ellipse fits inside the padded bounds", () => {
  assert.deepEqual(inscribedEllipse(rect(100, 200, 300, 80), 8), {
    kind: "ellipse",
    cx: 250,
    cy: 240,
    rx: 158,
    ry: 48,
  });
});

test("ported: the ring radius is half the target's diagonal plus the padding", () => {
  const radius = Math.sqrt(44 * 44 + 44 * 44) / 2 + 8;
  near(radius, 39.11269837220809);
  near(ringRadius(44, 44, 8), radius);
  const ring = ringAround(rect(500, 300, 44, 44), 8);
  assert.ok(ring);
  const box = boxOf(ring);
  near(box.w, 2 * radius);
  near(box.h, 2 * radius, 1e-4);
  near(box.x + box.w / 2, 522);
  near(box.y + box.h / 2, 322);
});

test("ported: the ring keeps every corner of the target at least the padding inside", () => {
  const sizes: Array<[number, number]> = [
    [44, 44],
    [120, 32],
    [32, 120],
    [200, 200],
    [5, 300],
  ];
  for (const [w, h] of sizes) {
    for (const padding of [0, 8, 24]) {
      const ring = ringAround(rect(640, 480, w, h), padding);
      assert.ok(ring);
      const box = boxOf(ring);
      const radius = box.w / 2;
      const cornerDistance = Math.sqrt(w * w + h * h) / 2;
      assert.ok(
        cornerDistance <= radius - padding + 1e-9,
        `${w}x${h} at padding ${padding}: the ring comes closer to a corner than the padding`,
      );
      near(box.h, 2 * radius, 1e-4);
      near(box.x + box.w / 2, 640 + w / 2);
      near(box.y + box.h / 2, 480 + h / 2);
    }
  }
  // The formula this replaced in the native app, kept as the reason: it passed through a square target.
  const oldRadius = Math.max(44 + 2 * 8, 44 + 2 * 8) / 2;
  const cornerDistance = Math.sqrt(44 * 44 + 44 * 44) / 2;
  assert.equal(oldRadius, 30);
  near(cornerDistance, 31.11269837220809);
  assert.ok(cornerDistance > oldRadius);
});

// ---------------------------------------------------------------------------------------------------------------
// Ported from tests/AIChalkboardCoreTests/AnnotationCollisionLayoutTests.swift (all 9 cases).
// ---------------------------------------------------------------------------------------------------------------

test("ported: an already clear placement is left alone", () => {
  const proposed = rect(10, 20, 30, 12);
  const resolution = resolvePlacement(proposed, [rect(100, 100, 20, 20)]);
  assert.ok(resolution);
  assert.deepEqual(resolution.placed, proposed);
  assert.deepEqual(resolution.offset, { x: 0, y: 0 });
  assert.equal(resolution.placement, "unchanged");
});

test("ported: an overlapping square label moves below on an equal-distance tie", () => {
  // Every side needs a 28 px move (label 20 + gap 8), so the tie-break picks below.
  const resolution = resolvePlacement(
    rect(10, 10, 20, 20),
    [rect(10, 10, 20, 20)],
    { padding: 8 },
  );
  assert.ok(resolution);
  assert.deepEqual(resolution.placed, rect(10, 38, 20, 20));
  assert.deepEqual(resolution.offset, { x: 0, y: 28 });
  assert.equal(resolution.placement, "below");
});

test("ported: the gap is applied, and touching edges without a gap are not a collision", () => {
  const withoutGap = resolvePlacement(
    rect(0, 10, 10, 10),
    [rect(10, 10, 10, 10)],
    { padding: 0 },
  );
  assert.equal(withoutGap?.placement, "unchanged");
  const withGap = resolvePlacement(
    rect(10, 10, 10, 10),
    [rect(10, 10, 10, 10)],
    { padding: 4 },
  );
  assert.deepEqual(withGap?.placed, rect(10, 24, 10, 10));
});

test("ported: nudging continues until a stack of avoided rectangles is cleared", () => {
  // The label cannot go above the first item, so the search has to carry its below nudge through the second.
  const resolution = resolvePlacement(
    rect(10, 10, 20, 20),
    [rect(10, 10, 20, 20), rect(10, 30, 20, 20)],
    { padding: 2, within: rect(0, 0, 30, 100) },
  );
  assert.deepEqual(resolution?.placed, rect(10, 52, 20, 20));
  assert.equal(resolution?.placement, "below");
});

test("ported: another side is used when below would leave the container", () => {
  const resolution = resolvePlacement(
    rect(40, 70, 20, 20),
    [rect(40, 70, 20, 20)],
    { padding: 5, within: rect(0, 0, 100, 100) },
  );
  assert.deepEqual(resolution?.placed, rect(40, 45, 20, 20));
  assert.equal(resolution?.placement, "above");
});

test("ported: several obstacles give the same result in either order", () => {
  const proposed = rect(10, 10, 20, 20);
  const obstacles = [rect(10, 10, 20, 20), rect(10, 32, 20, 20)];
  const options = { padding: 2, within: rect(0, 0, 30, 100) };
  const forward = resolvePlacement(proposed, obstacles, options);
  const reversed = resolvePlacement(
    proposed,
    [...obstacles].reverse(),
    options,
  );
  assert.ok(forward);
  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward.placed, rect(10, 54, 20, 20));
});

test("ported: very large coordinates stay finite and follow the same policy", () => {
  const proposed = rect(9_000_000, 9_000_000, 1_000, 1_000);
  const resolution = resolvePlacement(proposed, [proposed], {
    padding: 10,
    within: rect(0, 0, 10_000_000, 10_000_000),
  });
  assert.deepEqual(
    resolution?.placed,
    rect(9_000_000, 9_001_010, 1_000, 1_000),
  );
  assert.ok(Number.isFinite(resolution?.placed.x));
  assert.ok(Number.isFinite(resolution?.placed.y));
});

test("ported: no clear placement inside the container gives undefined", () => {
  assert.equal(
    resolvePlacement(rect(0, 0, 20, 20), [rect(0, 0, 100, 100)], {
      within: rect(0, 0, 100, 100),
    }),
    undefined,
  );
});

test("ported: a rectangle or padding that cannot be used is rejected", () => {
  assert.equal(resolvePlacement(rect(0, 0, 0, 10), []), undefined);
  assert.equal(
    resolvePlacement(rect(0, 0, 10, 10), [], { padding: -Number.MIN_VALUE }),
    undefined,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Ported from tests/AIChalkboardCoreTests/AnnotationGeometryVerdictTests.swift (16 of 17 cases; the payload test
// pins the native tool's JSON field names, which have no counterpart here).
// ---------------------------------------------------------------------------------------------------------------

const assertFinite = (v: Verdict) => {
  for (const value of [
    v.coverageOfTarget,
    v.intersectionOverUnion,
    v.centerDeltaX,
    v.centerDeltaY,
  ]) {
    assert.ok(Number.isFinite(value));
  }
};

test("ported: identical rectangles are on target with full coverage", () => {
  const r = rect(10, 10, 100, 100);
  const v = verdict(r, r);
  assert.equal(v.containsTarget, true);
  near(v.coverageOfTarget, 1);
  near(v.intersectionOverUnion, 1);
  near(v.centerDeltaX, 0);
  near(v.centerDeltaY, 0);
  assert.equal(v.verdict, "on_target");
  assert.equal(v.correction, undefined);
  assertFinite(v);
});

test("ported: a mark just inside its target is on target by coverage, not containment", () => {
  const v = verdict(rect(2, 2, 96, 96), rect(0, 0, 100, 100));
  assert.equal(v.containsTarget, false);
  near(v.coverageOfTarget, 0.9216);
  assert.equal(v.verdict, "on_target");
  assertFinite(v);
});

test("ported: half overlap is partial", () => {
  const v = verdict(rect(50, 0, 100, 100), rect(0, 0, 100, 100));
  assert.equal(v.containsTarget, false);
  near(v.coverageOfTarget, 0.5);
  assert.equal(v.verdict, "partial");
  assertFinite(v);
});

test("ported: rectangles apart are off target with no shared area", () => {
  const v = verdict(rect(100, 100, 10, 10), rect(0, 0, 10, 10));
  assert.equal(v.containsTarget, false);
  near(v.coverageOfTarget, 0);
  near(v.intersectionOverUnion, 0);
  assert.equal(v.verdict, "off_target");
  assertFinite(v);
});

test("ported: a target with no area has coverage 0, not NaN", () => {
  const v = verdict(rect(0, 0, 50, 50), rect(10, 10, 0, 5));
  assert.equal(v.coverageOfTarget, 0);
  near(v.intersectionOverUnion, 0);
  assert.equal(v.containsTarget, false);
  assert.equal(v.verdict, "off_target");
  assertFinite(v);
});

test("ported: a mark with no area has coverage 0, not NaN", () => {
  const v = verdict(rect(10, 10, 0, 5), rect(0, 0, 50, 50));
  near(v.coverageOfTarget, 0);
  near(v.intersectionOverUnion, 0);
  assert.equal(v.containsTarget, false);
  assert.equal(v.verdict, "off_target");
  assertFinite(v);
});

test("ported: two rectangles with no area share nothing, not NaN", () => {
  const v = verdict(rect(5, 5, 0, 0), rect(5, 5, 0, 0));
  near(v.coverageOfTarget, 0);
  near(v.intersectionOverUnion, 0);
  assert.equal(v.verdict, "off_target");
  assertFinite(v);
});

test("ported: a mark that cannot be measured is rejected without NaN", () => {
  const v = verdict(rect(Number.NaN, 0, 50, 50), rect(0, 0, 100, 100));
  assert.equal(v.coverageOfTarget, 0);
  assert.equal(v.intersectionOverUnion, 0);
  assert.equal(v.containsTarget, false);
  assert.equal(v.verdict, "off_target");
  assert.equal(v.correction, undefined);
  assertFinite(v);
});

test("ported: a target of infinite size is rejected without NaN", () => {
  const v = verdict(rect(0, 0, 50, 50), rect(0, 0, Infinity, 100));
  assert.equal(v.coverageOfTarget, 0);
  assert.equal(v.intersectionOverUnion, 0);
  assert.equal(v.containsTarget, false);
  assert.equal(v.verdict, "off_target");
  assertFinite(v);
});

test("ported: coverage of exactly 90% is on target", () => {
  const v = verdict(rect(0, 0, 10, 9), rect(0, 0, 10, 10));
  assert.equal(v.containsTarget, false);
  near(v.coverageOfTarget, 0.9);
  assert.equal(v.verdict, "on_target");
  assertFinite(v);
});

test("ported: coverage just under 90% is partial", () => {
  const v = verdict(rect(0, 0, 10, 8.9), rect(0, 0, 10, 10));
  assert.equal(v.containsTarget, false);
  near(v.coverageOfTarget, 0.89);
  assert.equal(v.verdict, "partial");
  assertFinite(v);
});

const screen = rect(0, 0, 1920, 1080);

test("ported: a mark comfortably inside is not clipped", () => {
  assert.equal(clippedAtEdge(rect(100, 100, 50, 50), screen), false);
});

test("ported: a mark touching the left edge is clipped", () => {
  assert.equal(clippedAtEdge(rect(0, 100, 50, 50), screen), true);
});

test("ported: a mark touching the top edge is clipped", () => {
  assert.equal(clippedAtEdge(rect(100, 0, 50, 50), screen), true);
});

test("ported: a mark touching the right edge is clipped", () => {
  assert.equal(clippedAtEdge(rect(1870, 100, 50, 50), screen), true);
});

test("ported: a mark touching the bottom edge is clipped", () => {
  assert.equal(clippedAtEdge(rect(100, 1030, 50, 50), screen), true);
});

// ---------------------------------------------------------------------------------------------------------------
// Ported from tests/AIChalkboardCoreTests/PaintedBoundsTests.swift (8 of 11 cases; the image and text cases
// measure kinds of drawing this app does not have). The Swift tests give an SVG path and a coordinate scale; here
// the points are that path's corners already scaled, since the stroke is added after scaling.
// ---------------------------------------------------------------------------------------------------------------

test("ported: scaled path bounds are inflated by half the stroke", () => {
  // "M 10 10 H 110 V 60 H 10 Z" scaled by (2, 3): (20, 30) to (220, 180). Stroke 2 adds 1 on every side.
  const points = [
    { x: 20, y: 30 },
    { x: 220, y: 30 },
    { x: 220, y: 180 },
    { x: 20, y: 180 },
  ];
  assert.deepEqual(paintedBounds(points, 2), rect(19, 29, 202, 152));
});

test("ported: an unstroked path keeps its own bounds exactly", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 40, y: 0 },
    { x: 40, y: 20 },
    { x: 0, y: 20 },
  ];
  assert.deepEqual(paintedBounds(points, 0), rect(0, 0, 40, 20));
});

test("ported: a flat stroke gets bounds with area", () => {
  // "M 100 500 L 400 500" with stroke 6.
  const bounds = paintedBounds(
    [
      { x: 100, y: 500 },
      { x: 400, y: 500 },
    ],
    6,
  );
  assert.deepEqual(bounds, rect(97, 497, 306, 6));
  assert.ok(bounds!.w * bounds!.h > 0);
});

test("ported: a path that cannot be read has no bounds", () => {
  assert.equal(paintedBounds([], 1), undefined);
  assert.equal(paintedBounds([{ x: Number.NaN, y: 0 }], 1), undefined);
});

test("ported: the bounds of a group are the union of its items", () => {
  assert.deepEqual(
    rectsUnion([rect(0, 0, 100, 100), rect(300, 400, 50, 25)]),
    rect(0, 0, 350, 425),
  );
});

test("ported: a group skips items with no bounds", () => {
  assert.deepEqual(
    rectsUnion([paintedBounds([], 1), rect(10, 20, 30, 40)]),
    rect(10, 20, 30, 40),
  );
});

test("ported: a group with nothing measurable has no bounds", () => {
  assert.equal(rectsUnion([paintedBounds([], 1)]), undefined);
  assert.equal(rectsUnion([]), undefined);
});

test("ported: nested groups union all the way down", () => {
  const inner = rectsUnion([rect(0, 0, 10, 10)]);
  assert.deepEqual(
    rectsUnion([inner, rect(90, 90, 10, 10)]),
    rect(0, 0, 100, 100),
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Added here: shapes round several targets, and the proportions rule.
// ---------------------------------------------------------------------------------------------------------------

test("one ring goes round several near-square targets taken together", () => {
  // Union (100, 100, 70, 40) is 1.75 times as wide as tall: past the ring limit, so an ellipse.
  const wide = enclosingShape([rect(100, 100, 30, 30), rect(140, 110, 30, 30)]);
  assert.equal(wide?.kind, "ellipse");
  // Union (100, 100, 50, 50).
  const squarer = enclosingShape([
    rect(100, 100, 30, 30),
    rect(120, 130, 30, 20),
  ]);
  assert.deepEqual(squarer, {
    kind: "ring",
    cx: 125,
    cy: 125,
    rx: Math.hypot(50, 50) / 2 + 8,
    ry: Math.hypot(50, 50) / 2 + 8,
  });
});

test("a wide target such as a line of code gets an ellipse, never a ring over its neighbours", () => {
  const line = rect(40, 200, 300, 20);
  for (const prefer of ["auto", "ring", "ellipse"] as const) {
    const shape = enclosingShape(line, { prefer });
    assert.ok(shape);
    assert.equal(shape.kind, "ellipse", prefer);
    const box = shapeBounds(shape);
    // A ring here would be 317 px tall; the ellipse stays within a line or so either side.
    assert.ok(box.h < 60, `${prefer}: ${box.h}`);
    assert.ok(rectContains(box, line));
  }
});

test("the enclosing ellipse passes through the padded corners and keeps the padding everywhere", () => {
  const target = rect(40, 200, 300, 20);
  const padding = 8;
  const ellipse = enclosingEllipse(target, padding);
  assert.ok(ellipse);
  near(ellipse.rx, 158 * Math.SQRT2);
  near(ellipse.ry, 18 * Math.SQRT2);
  const cornerValue =
    (158 / ellipse.rx) ** 2 + ((200 - padding - ellipse.cy) / ellipse.ry) ** 2;
  near(cornerValue, 1);
  // Every sample of the line is at least the padding from the target.
  for (const p of outlinePoints(ellipse, 360).points) {
    const dx = Math.max(target.x - p.x, 0, p.x - (target.x + target.w));
    const dy = Math.max(target.y - p.y, 0, p.y - (target.y + target.h));
    assert.ok(Math.hypot(dx, dy) >= padding - 1e-9);
  }
});

test("a very long thin target gets a rounded box, and a box is kept when asked for", () => {
  const long = enclosingShape(rect(0, 0, 800, 20));
  assert.deepEqual(long, {
    kind: "box",
    x: -8,
    y: -8,
    w: 816,
    h: 36,
    radius: GEOMETRY.boxCornerRadius,
  });
  assert.equal(
    enclosingShape(rect(0, 0, 40, 40), { prefer: "box" })?.kind,
    "box",
  );
  // A small box cannot have a corner radius larger than half its side.
  assert.equal(boxAround(rect(0, 0, 4, 4), 1, 20)?.radius, 3);
});

test("nothing measurable to enclose gives undefined", () => {
  assert.equal(enclosingShape([]), undefined);
  assert.equal(enclosingShape(rect(Number.NaN, 0, 10, 10)), undefined);
  assert.equal(ringAround(rect(0, 0, 10, 10), -1), undefined);
  assert.equal(ringAround(rect(0, 0, 0, 0), 0), undefined);
  assert.equal(boxAround(rect(0, 0, 2e7, 10)), undefined);
  // A point target is still ringable once padding gives it extent, as in the native app.
  assert.equal(ringAround(rect(5, 5, 0, 0), 8)?.rx, 8);
});

test("an ellipse outline runs left, bottom, right, top, as the native two half-arcs do", () => {
  const { points, corners, closed, length, center } = outlinePoints(
    { kind: "ellipse", cx: 100, cy: 50, rx: 40, ry: 10 },
    8,
  );
  assert.equal(points.length, 8);
  assert.equal(closed, true);
  assert.deepEqual(corners, []);
  assert.deepEqual(center, { x: 100, y: 50 });
  near(points[0].x, 60);
  near(points[0].y, 50);
  near(points[2].x, 100);
  near(points[2].y, 60);
  near(points[4].x, 140);
  near(points[4].y, 50);
  near(points[6].x, 100);
  near(points[6].y, 40);
  // Ramanujan's approximation, checked against the length of a many-sided polygon through the same ellipse.
  const fine = outlinePoints(
    { kind: "ellipse", cx: 100, cy: 50, rx: 40, ry: 10 },
    720,
  ).points;
  const walked = fine.reduce((total, p, i) => {
    const q = fine[(i + 1) % fine.length];
    return total + Math.hypot(q.x - p.x, q.y - p.y);
  }, 0);
  near(length, walked, 0.05);
  near(
    outlinePoints({ kind: "ring", cx: 0, cy: 0, rx: 10, ry: 10 }).length,
    20 * Math.PI,
    1e-9,
  );
});

test("a rounded box outline is evenly spaced, clockwise, with its four corners marked", () => {
  const box = boxAround(rect(10, 10, 100, 40), 0, 10);
  assert.ok(box);
  const outline = outlinePoints(box, 64);
  near(outline.length, 2 * 80 + 2 * 20 + 2 * Math.PI * 10);
  assert.deepEqual(outline.points[0], { x: 20, y: 10 });
  assert.equal(outline.corners.length, 4);
  assert.ok(
    outline.corners.every(
      (c, i, all) => c > 0 && c < 1 && (i === 0 || c > all[i - 1]),
    ),
  );
  // Clockwise on screen: positive signed area with y pointing down.
  let area = 0;
  outline.points.forEach((p, i) => {
    const q = outline.points[(i + 1) % outline.points.length];
    area += p.x * q.y - q.x * p.y;
  });
  assert.ok(area > 0);
  for (const p of outline.points) {
    assert.ok(
      p.x >= 10 - 1e-9 &&
        p.x <= 110 + 1e-9 &&
        p.y >= 10 - 1e-9 &&
        p.y <= 50 + 1e-9,
    );
  }
  const step = outline.length / 64;
  outline.points.forEach((p, i) => {
    const q = outline.points[(i + 1) % outline.points.length];
    assert.ok(Math.hypot(q.x - p.x, q.y - p.y) <= step + 1e-9);
  });
});

test("the number of outline points is kept within sensible limits", () => {
  const ring: OutlineShape = { kind: "ring", cx: 0, cy: 0, rx: 5, ry: 5 };
  assert.equal(outlinePoints(ring, 1).points.length, GEOMETRY.outlinePointsMin);
  assert.equal(
    outlinePoints(ring, 1e9).points.length,
    GEOMETRY.outlinePointsMax,
  );
  assert.equal(
    outlinePoints(ring, Number.NaN).points.length,
    GEOMETRY.outlinePointsDefault,
  );
  assert.equal(
    outlinePoints(ring).points.length,
    GEOMETRY.outlinePointsDefault,
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Added here: labels.
// ---------------------------------------------------------------------------------------------------------------

const stage = rect(0, 0, 400, 300);
const label = { w: 60, h: 18 };

test("a label goes below its target by default and on the preferred side when asked", () => {
  const target = rect(150, 100, 100, 40);
  assert.deepEqual(placeLabel(target, label, [], stage), {
    x: 170,
    y: 148,
    w: 60,
    h: 18,
    side: "below",
  });
  assert.deepEqual(placeLabel(target, label, [], stage, "right"), {
    x: 258,
    y: 111,
    w: 60,
    h: 18,
    side: "right",
  });
});

test("a label for a target at the stage edge stays inside the stage", () => {
  // Bottom edge: no room below, so above.
  const atBottom = placeLabel(rect(150, 270, 100, 30), label, [], stage);
  assert.deepEqual(atBottom, { x: 170, y: 244, w: 60, h: 18, side: "above" });
  // Bottom-right corner, preferring the right: slides nowhere useful, so it ends above, pulled in from the edge.
  const corner = placeLabel(rect(380, 280, 20, 20), label, [], stage, "right");
  assert.ok(corner);
  assert.ok(rectContains(stage, corner));
  assert.ok(!rectsIntersect(corner, rect(380, 280, 20, 20)));
  assert.deepEqual(corner, { x: 340, y: 254, w: 60, h: 18, side: "above" });
});

test("a label steps round an obstacle on its preferred side", () => {
  const target = rect(150, 100, 100, 40);
  const below = rect(140, 144, 120, 30);
  const placed = placeLabel(target, label, [below], stage);
  assert.deepEqual(placed, { x: 170, y: 74, w: 60, h: 18, side: "above" });
});

test("a crowded label is searched for and never overlaps", () => {
  const target = rect(150, 100, 100, 40);
  // All four sides beside the target are taken; there is room further out.
  const obstacles = [
    rect(100, 144, 200, 30),
    rect(100, 60, 200, 36),
    rect(254, 60, 80, 114),
    rect(60, 60, 86, 114),
  ];
  const placed = placeLabel(target, label, obstacles, stage);
  assert.ok(placed);
  assert.ok(rectContains(stage, placed));
  for (const obstacle of [target, ...obstacles]) {
    assert.ok(!rectsIntersect(placed, obstacle));
  }
  assert.deepEqual(placed, { x: 170, y: 182, w: 60, h: 18, side: "below" });
});

test("a label finds the one free place on a page too crowded for the bounded search", () => {
  // A long page of full-width lines with gaps too thin for a label: the only
  // room is below the last line. Walking line by line from the target runs
  // out of search budget long before it gets there.
  const page = rect(0, 0, 400, 2000);
  const target = rect(150, 300, 40, 10);
  const lines = Array.from({ length: 150 }, (_, i) => rect(0, i * 12, 400, 10));
  const placed = placeLabel(
    target,
    label,
    lines.filter((line) => line.y !== 300),
    page,
  );
  assert.deepEqual(placed, { x: 140, y: 1806, w: 60, h: 18, side: "below" });
  for (const line of lines) assert.ok(!rectsIntersect(placed!, line));
  // The same page, read in another order, gives the same place.
  assert.deepEqual(
    placeLabel(
      target,
      label,
      lines.filter((line) => line.y !== 300).reverse(),
      page,
    ),
    placed,
  );
});

test("a label with no free spot is undefined, never an overlap", () => {
  // The target fills the stage.
  assert.equal(placeLabel(stage, label, [], stage), undefined);
  // The target leaves room, but obstacles fill every strip round it.
  const target = rect(100, 100, 200, 100);
  const walls = [
    rect(0, 0, 400, 100),
    rect(0, 200, 400, 100),
    rect(0, 100, 100, 100),
    rect(300, 100, 100, 100),
  ];
  assert.equal(placeLabel(target, label, walls, stage), undefined);
  // A label larger than the stage, or of no size, has nowhere to go either.
  assert.equal(
    placeLabel(rect(10, 10, 10, 10), { w: 500, h: 18 }, [], stage),
    undefined,
  );
  assert.equal(
    placeLabel(rect(10, 10, 10, 10), { w: 0, h: 18 }, [], stage),
    undefined,
  );
});

test("the label search is bounded: a wall of obstacles gives undefined, not a long search", () => {
  const target = rect(195, 145, 10, 10);
  const obstacles: Rect[] = [];
  // A dense grid of small obstacles with gaps too narrow for the label.
  for (let x = 0; x < 400; x += 20) {
    for (let y = 0; y < 300; y += 20) obstacles.push(rect(x, y, 12, 12));
  }
  const started = Date.now();
  assert.equal(placeLabel(target, label, obstacles, stage), undefined);
  assert.ok(Date.now() - started < 2000);
});

// ---------------------------------------------------------------------------------------------------------------
// Added here: the verdict's correction.
// ---------------------------------------------------------------------------------------------------------------

test("an off-target mark is told how far to move", () => {
  const v = verdict(rect(100, 100, 20, 10), rect(40, 60, 20, 10));
  assert.equal(v.verdict, "off_target");
  assert.deepEqual(v.correction, { dx: -60, dy: -40 });
  const moved = rect(100 + v.correction!.dx, 100 + v.correction!.dy, 20, 10);
  assert.equal(verdict(moved, rect(40, 60, 20, 10)).verdict, "on_target");
});

test("a ring drawn round its target passes the verdict, and one at the stage edge is reported clipped", () => {
  const target = rect(2, 120, 40, 40);
  const ring = ringAround(target);
  assert.ok(ring);
  const bounds = paintedBounds(outlinePoints(ring).points, 3);
  assert.ok(bounds);
  assert.equal(verdict(bounds, target).verdict, "on_target");
  assert.equal(clippedAtEdge(bounds, stage), true);
  assert.equal(clippedAtEdge(rect(Number.NaN, 0, 1, 1), stage), true);
});

// ---------------------------------------------------------------------------------------------------------------
// Added here: text lines.
// ---------------------------------------------------------------------------------------------------------------

/** A phrase wrapped over three lines, as a DOM range reports it: several boxes per line, in no promised order. */
const wrapped: Rect[] = [
  rect(220, 100, 80, 20), // line 1, from mid-line to the right edge
  rect(20, 124, 120, 20), // line 2, first box
  rect(140, 124, 160, 20), // line 2, second box, touching the first
  rect(20, 148, 60, 20), // line 3
  rect(84, 152, 20, 14), // line 3, a smaller inline code chip after a space
  rect(20, 148, 0, 20), // an empty box, as ranges report at a line start
];

test("range rectangles group into text lines, top to bottom and left to right", () => {
  const shuffled = [
    wrapped[4],
    wrapped[2],
    wrapped[5],
    wrapped[0],
    wrapped[3],
    wrapped[1],
  ];
  assert.deepEqual(lineGroups(shuffled), [
    [wrapped[0]],
    [wrapped[1], wrapped[2]],
    [wrapped[3], wrapped[4]],
  ]);
  assert.deepEqual(lineGroups([]), []);
});

test("a box several lines tall is not taken for part of one line", () => {
  const groups = lineGroups([rect(20, 100, 280, 68), ...wrapped]);
  assert.equal(groups.length, 4);
  assert.ok(groups.every((line) => line.length <= 2));
});

test("wrapped text over three lines gets one underline per line, just below the text", () => {
  assert.deepEqual(underlineSegments(wrapped), [
    { x1: 220, y1: 122, x2: 300, y2: 122 },
    { x1: 20, y1: 146, x2: 300, y2: 146 },
    { x1: 20, y1: 170, x2: 104, y2: 170 },
  ]);
  assert.equal(GEOMETRY.underlineOffset, 2);
});

test("wrapped text gets one highlight band per line, with neighbouring boxes merged", () => {
  assert.deepEqual(highlightBands(wrapped), [
    rect(218, 100, 84, 20),
    rect(18, 124, 284, 20),
    rect(18, 148, 88, 20),
  ]);
});

test("two separate words on one line stay two marks", () => {
  const apart = [rect(20, 100, 40, 20), rect(260, 100, 40, 20)];
  assert.deepEqual(lineRuns(apart), apart);
  assert.equal(highlightBands(apart).length, 2);
  assert.equal(underlineSegments(apart).length, 2);
});

test("a strike runs through the lower-case letters of every line", () => {
  assert.equal(strikeSegment, strikeSegments);
  const strikes = strikeSegments(wrapped);
  assert.equal(strikes.length, 3);
  near(strikes[0].y1, 100 + 20 * GEOMETRY.strikeHeightRatio);
  assert.deepEqual(
    strikes.map((s) => [s.x1, s.x2]),
    [
      [220, 300],
      [20, 300],
      [20, 104],
    ],
  );
  assert.ok(strikes.every((s) => s.y1 === s.y2));
  assert.deepEqual(strikeSegments([]), []);
});

test("a bracket stands off each side of a box with its hooks pointing in", () => {
  const box = rectsUnion(wrapped)!;
  assert.deepEqual(box, rect(20, 100, 280, 68));
  const far = GEOMETRY.bracketGap + GEOMETRY.bracketDepth;
  const near_ = GEOMETRY.bracketGap;
  assert.deepEqual(bracketPath(box, "left"), {
    side: "left",
    points: [
      { x: 20 - near_, y: 100 },
      { x: 20 - far, y: 100 },
      { x: 20 - far, y: 168 },
      { x: 20 - near_, y: 168 },
    ],
    mid: { x: 20 - far, y: 134 },
  });
  assert.deepEqual(bracketPath(box, "right")?.mid, { x: 300 + far, y: 134 });
  assert.deepEqual(bracketPath(box, "top")?.points, [
    { x: 20, y: 100 - near_ },
    { x: 20, y: 100 - far },
    { x: 300, y: 100 - far },
    { x: 300, y: 100 - near_ },
  ]);
  assert.deepEqual(bracketPath(box, "bottom")?.mid, { x: 160, y: 168 + far });
  assert.equal(bracketPath(rect(Number.NaN, 0, 1, 1), "left"), undefined);
});

// ---------------------------------------------------------------------------------------------------------------
// Added here: arrows.
// ---------------------------------------------------------------------------------------------------------------

test("an arrow joins the facing edges with a gap and bows gently upward", () => {
  const from = rect(20, 100, 60, 20);
  const to = rect(220, 100, 60, 20);
  const route = arrowRoute(from, to);
  assert.ok(route);
  assert.deepEqual(route.start, { x: 80 + GEOMETRY.arrowGap, y: 110 });
  assert.deepEqual(route.end, { x: 220 - GEOMETRY.arrowGap, y: 110 });
  assert.equal(route.around, false);
  assert.equal(route.side, 1);
  const bow = 128 * GEOMETRY.arrowBowRatio;
  near(route.control.x, 150);
  near(route.control.y, 110 - bow);
  // Arriving, the arrow is heading right and down.
  assert.ok(route.headAngle > 0 && route.headAngle < Math.PI / 2);
  const points = curvePoints(route, 32);
  assert.equal(points.length, 33);
  assert.deepEqual(points[0], route.start);
  assert.deepEqual(points[32], route.end);
  assert.ok(points.every((p) => !inside(p, from) && !inside(p, to)));
});

test("the same arrow backwards bows the same way on screen", () => {
  const back = arrowRoute(rect(220, 100, 60, 20), rect(20, 100, 60, 20));
  assert.ok(back);
  assert.equal(back.side, -1);
  assert.ok(back.control.y < 110);
});

test("an arrow bows away from an obstacle in its way", () => {
  const from = rect(20, 100, 60, 20);
  const to = rect(220, 100, 60, 20);
  const above = rect(120, 80, 60, 28);
  const route = arrowRoute(from, to, [above]);
  assert.ok(route);
  assert.equal(route.side, -1);
  assert.ok(route.control.y > 110);
  assert.ok(curvePoints(route, 32).every((p) => !inside(p, above)));
});

test("a diagonal arrow never crosses the two things it joins", () => {
  const from = rect(20, 20, 120, 24);
  const to = rect(160, 60, 120, 24);
  const route = arrowRoute(from, to);
  assert.ok(route);
  assert.equal(route.around, false);
  assert.ok(
    curvePoints(route, 64)
      .slice(1, -1)
      .every((p) => !inside(p, from) && !inside(p, to)),
  );
});

test("an arrow between overlapping targets arcs round the outside", () => {
  const from = rect(0, 100, 100, 40);
  const to = rect(60, 120, 100, 40);
  const route = arrowRoute(from, to);
  assert.ok(route);
  assert.equal(route.around, true);
  assert.deepEqual(route.start, { x: 50, y: 100 - GEOMETRY.arrowGap });
  assert.deepEqual(route.end, { x: 110, y: 120 - GEOMETRY.arrowGap });
  // The control point stands above both ends, so the curve leaves upward.
  assert.ok(route.control.y < Math.min(route.start.y, route.end.y));
  assert.equal(route.side, 1);
  assert.ok(
    curvePoints(route, 64).every((p) => !inside(p, from) && !inside(p, to)),
  );
});

test("an arrow between touching cells arcs over them instead of vanishing into the gap", () => {
  const route = arrowRoute(rect(0, 0, 80, 30), rect(80, 0, 80, 30));
  assert.ok(route);
  assert.equal(route.around, true);
  assert.deepEqual(route.start, { x: 40, y: -GEOMETRY.arrowGap });
  assert.deepEqual(route.end, { x: 120, y: -GEOMETRY.arrowGap });
});

test("a nested target is reached from a side where the two ends are apart", () => {
  // Same centre line and same top edge distance would give no arrow from above; the ends differ on every side here.
  const outer = rect(0, 0, 200, 100);
  const inner = rect(120, 40, 40, 20);
  const route = arrowRoute(outer, inner);
  assert.ok(route);
  assert.equal(route.around, true);
  assert.ok(
    Math.hypot(route.end.x - route.start.x, route.end.y - route.start.y) >=
      GEOMETRY.arrowMinLength,
  );
});

test("there is no arrow from a thing to itself, or to something unmeasurable", () => {
  const r = rect(10, 10, 50, 20);
  assert.equal(arrowRoute(r, r), undefined);
  assert.equal(arrowRoute(r, rect(Number.NaN, 0, 1, 1)), undefined);
});

test("every constant is a finite number in the one table", () => {
  for (const [name, value] of Object.entries(GEOMETRY)) {
    assert.ok(Number.isFinite(value), name);
  }
  assert.equal(GEOMETRY.labelMaxCandidates, 512);
  assert.equal(GEOMETRY.labelGap, 8);
  assert.equal(GEOMETRY.onTargetCoverage, 0.9);
});

test("freeSpots lists every free place within reach, nearest first, including a short line's empty end", () => {
  const stage = rect(0, 0, 600, 400);
  const target = rect(200, 200, 90, 20);
  // Lines of text one every 24 px, the line above the target short.
  const lines = [
    rect(40, 152, 500, 24),
    rect(40, 176, 100, 24),
    rect(40, 200, 500, 24),
    rect(40, 224, 500, 24),
  ];
  const label = { w: 120, h: 19 };
  const spots = freeSpots(target, label, lines, stage, {
    reach: 60,
    clearance: 0,
  });
  assert.ok(spots.length > 0);
  const gapTo = (r: Rect) =>
    Math.hypot(
      Math.max(0, target.x - (r.x + r.w), r.x - (target.x + target.w)),
      Math.max(0, target.y - (r.y + r.h), r.y - (target.y + target.h)),
    );
  for (const [at, spot] of spots.entries()) {
    assert.ok(rectContains(stage, spot));
    assert.ok(!rectsIntersect(spot, target));
    for (const line of lines) assert.ok(!rectsIntersect(spot, line));
    assert.ok(gapTo(spot) <= 60 && gapTo(spot) >= GEOMETRY.labelGap - 1e-6);
    if (at) assert.ok(gapTo(spot) >= gapTo(spots[at - 1]));
  }
  // In line with the short line, past its end: the nearest place there is.
  assert.ok(
    spots.some(
      (spot) => spot.y >= 176 && spot.y + spot.h <= 200 && spot.x >= 140,
    ),
  );
  assert.ok(gapTo(spots[0]) < 10);
  // Nothing within reach: none.
  assert.deepEqual(
    freeSpots(target, label, [rect(0, 0, 600, 400)], stage, { reach: 60 }),
    [],
  );
  // The nearest of them is nearestFreeSpot's answer when nothing is grown.
  const nearest = nearestFreeSpot(target, label, [target, ...lines], stage, 0);
  assert.ok(nearest && !lines.some((line) => rectsIntersect(nearest, line)));
});
