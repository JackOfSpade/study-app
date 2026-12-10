import assert from "node:assert/strict";
import test from "node:test";
import { fitGlyph, traceGlyph } from "../src/hand/trace";
import type { TraceBitmap, TraceMetrics } from "../src/hand/trace";
import type { Point } from "../src/hand/stroke";

const W = 80;
const H = 80;

/** A bitmap with ink wherever `inked(x, y)` holds. */
function bitmap(inked: (x: number, y: number) => boolean): TraceBitmap {
  const data = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (inked(x + 0.5, y + 0.5)) data[y * W + x] = 255;
  return { width: W, height: H, data };
}

/** One pixel is one font unit; the baseline is row 60; the advance is the
 * whole width, so x = column - 40. */
const METRICS: TraceMetrics = {
  unitsPerPx: 1,
  baseline: 60,
  left: 0,
  advance: W,
};

const bar =
  (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1;
const or =
  (...fs: ((x: number, y: number) => boolean)[]) =>
  (x: number, y: number) =>
    fs.some((f) => f(x, y));

const first = (s: Point[]) => s[0];
const last = (s: Point[]) => s[s.length - 1];
const span = (s: Point[], k: "x" | "y") =>
  Math.max(...s.map((p) => p[k])) - Math.min(...s.map((p) => p[k]));

test("a blank picture traces to no strokes, just the room of its advance", () => {
  const glyph = traceGlyph(
    bitmap(() => false),
    METRICS,
  );
  assert.deepEqual(glyph.strokes, []);
  assert.equal(glyph.left, -40);
  assert.equal(glyph.right, 40);
});

test("the baseline row maps to y = 9 and the advance's middle to x = 0", () => {
  // A horizontal bar on the baseline row, across the middle.
  const glyph = traceGlyph(bitmap(bar(20, 58, 60, 62)), METRICS);
  assert.equal(glyph.strokes.length, 1);
  for (const p of glyph.strokes[0])
    assert.ok(Math.abs(p.y - 9) < 1, `y ${p.y}`);
  const xs = glyph.strokes[0].map((p) => p.x);
  assert.ok(Math.abs(Math.min(...xs) + Math.max(...xs)) < 2, "centred");
  // Scaled: two units a pixel doubles everything.
  const big = traceGlyph(bitmap(bar(20, 58, 60, 62)), {
    ...METRICS,
    unitsPerPx: 2,
  });
  assert.equal(big.right - big.left, 160);
  assert.ok(span(big.strokes[0], "x") > 70);
});

test("a ring is one closed stroke, from its top, counter-clockwise", () => {
  const glyph = traceGlyph(
    bitmap((x, y) => {
      const r = Math.hypot(x - 40, y - 40);
      return r >= 18 && r <= 24;
    }),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 1);
  const s = glyph.strokes[0];
  assert.ok(s.length >= 8, `points ${s.length}`);
  // Starts at the top (y = 9 + (40 - 21 - 60) = -32), near the middle.
  const top = Math.min(...s.map((p) => p.y));
  assert.ok(
    first(s).y - top < 1.5,
    `starts at the top: ${first(s).y} vs ${top}`,
  );
  assert.ok(Math.abs(first(s).x) < 4);
  // Closed: ends where it started.
  assert.ok(Math.hypot(first(s).x - last(s).x, first(s).y - last(s).y) < 0.5);
  // Counter-clockwise on screen: from the top it heads left.
  assert.ok(s[1].x < first(s).x, "heads left from the top");
});

test("a plus is two strokes: the horizontal first, left to right, then the vertical, top to bottom", () => {
  const glyph = traceGlyph(
    bitmap(or(bar(10, 37, 70, 43), bar(37, 10, 43, 70))),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  const [h, v] = glyph.strokes;
  assert.ok(span(h, "x") > 50 && span(h, "y") < 3, "first is horizontal");
  assert.ok(first(h).x < last(h).x, "left to right");
  assert.ok(span(v, "y") > 50 && span(v, "x") < 3, "then the vertical");
  assert.ok(first(v).y < last(v).y, "top to bottom");
  // The ends reach the ink's ends (thinning shortens them; the trace does not).
  assert.ok(first(h).x < -26 && last(h).x > 26, `${first(h).x} ${last(h).x}`);
});

test("an L is written from its top, down then right", () => {
  const glyph = traceGlyph(
    bitmap(or(bar(20, 10, 26, 70), bar(20, 64, 65, 70))),
    METRICS,
  );
  assert.ok(glyph.strokes.length >= 1 && glyph.strokes.length <= 2);
  const all = glyph.strokes.flat();
  const start = first(glyph.strokes[0]);
  // The first point is the top of the upright.
  assert.ok(start.y <= Math.min(...all.map((p) => p.y)) + 1.5);
  assert.ok(start.x < -10);
  const end = last(glyph.strokes[glyph.strokes.length - 1]);
  assert.ok(end.x > 15, "ends at the foot's right end");
});

test("a T is two strokes: the bar left to right, then the stem down", () => {
  const glyph = traceGlyph(
    bitmap(or(bar(10, 10, 70, 16), bar(37, 10, 43, 70))),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  const [h, v] = glyph.strokes;
  assert.ok(span(h, "x") > 50, "the bar first");
  assert.ok(first(h).x < last(h).x);
  assert.ok(span(v, "y") > 40, "then the stem");
  assert.ok(first(v).y < last(v).y, "down");
});

test("a small dot is a dab, a stroke of one point", () => {
  const glyph = traceGlyph(
    bitmap((x, y) => Math.hypot(x - 40, y - 30) <= 3.5),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 1);
  assert.equal(glyph.strokes[0].length, 1);
  const [p] = glyph.strokes[0];
  assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y - (9 - 30)) < 1);
});

test("an i: the dot is a dab, written after the stem only if lower; here the dot comes first", () => {
  const glyph = traceGlyph(
    bitmap(
      or((x, y) => Math.hypot(x - 40, y - 15) <= 3.5, bar(37, 25, 43, 70)),
    ),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  assert.equal(glyph.strokes[0].length, 1, "the dot, above, first");
  assert.ok(glyph.strokes[1].length >= 2);
});

test("three horizontals (三) are written top to bottom, each left to right", () => {
  const glyph = traceGlyph(
    bitmap(or(bar(15, 15, 65, 20), bar(20, 38, 60, 43), bar(10, 62, 70, 67))),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 3);
  const ys = glyph.strokes.map((s) => first(s).y);
  assert.deepEqual(
    [...ys].sort((a, b) => a - b),
    ys,
  );
  for (const s of glyph.strokes) assert.ok(first(s).x < last(s).x);
});

test("three verticals (川) are written left to right", () => {
  const glyph = traceGlyph(
    bitmap(or(bar(15, 15, 20, 65), bar(37, 10, 42, 70), bar(60, 15, 65, 65))),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 3);
  const xs = glyph.strokes.map((s) => first(s).x);
  assert.deepEqual(
    [...xs].sort((a, b) => a - b),
    xs,
  );
});

test("a dense picture is capped in strokes and points", () => {
  // A fine checker of short bars: far more pieces than the cap.
  const glyph = traceGlyph(
    bitmap((x, y) => Math.floor(y) % 4 < 2 && Math.floor(x / 6) % 2 === 0),
    METRICS,
  );
  assert.ok(glyph.strokes.length <= 36, `${glyph.strokes.length}`);
  assert.ok(glyph.strokes.flat().length <= 480);
});

test("sketch mode traces a filled shape's outline, not its skeleton", () => {
  const disc = bitmap((x, y) => Math.hypot(x - 40, y - 40) <= 25);
  const sketch = traceGlyph(disc, METRICS, "sketch");
  assert.ok(sketch.strokes.length >= 1);
  const ring = sketch.strokes[0];
  assert.ok(span(ring, "x") > 40 && span(ring, "y") > 40, "goes round");
});

test("sketch mode also draws a strong colour edge inside the shape", () => {
  // A disc, red on the left half and blue on the right.
  const data = new Uint8Array(W * H);
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (Math.hypot(x + 0.5 - 40, y + 0.5 - 40) > 25) continue;
      data[y * W + x] = 255;
      const i = (y * W + x) * 4;
      rgba.set(x < 40 ? [220, 30, 30, 255] : [30, 30, 220, 255], i);
    }
  const glyph = traceGlyph(
    { width: W, height: H, data, rgba },
    METRICS,
    "sketch",
  );
  const inner = glyph.strokes.filter(
    (s) => s.every((p) => Math.abs(p.x) < 3) && span(s, "y") > 30,
  );
  assert.equal(inner.length, 1, "a stroke runs down the colour edge");
});

test("tracing is deterministic", () => {
  const pic = bitmap(or(bar(10, 37, 70, 43), bar(37, 10, 43, 70)));
  assert.deepEqual(traceGlyph(pic, METRICS), traceGlyph(pic, METRICS));
});

test("a small long blob (an accent) is a short tick, not a dab", () => {
  // A slanted bar 14 px long, 4 wide, like an acute accent.
  const glyph = traceGlyph(
    bitmap((x, y) => {
      const u = (x - 40 - (y - 30)) / Math.SQRT2;
      const v = (x - 40 + (y - 30)) / Math.SQRT2;
      return Math.abs(v) <= 7 && Math.abs(u) <= 2;
    }),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 1);
  const s = glyph.strokes[0];
  assert.ok(s.length >= 2, "a stroke, not a dab");
  assert.ok(Math.hypot(last(s).x - first(s).x, last(s).y - first(s).y) > 5);
  assert.ok(first(s).y < last(s).y, "from its top");
});

test("a thick diagonal cross (an X) keeps all four arms as two strokes", () => {
  const glyph = traceGlyph(
    bitmap((x, y) => {
      const u = (x - 40 - (y - 40)) / Math.SQRT2;
      const v = (x - 40 + (y - 40)) / Math.SQRT2;
      return (
        (Math.abs(u) <= 5 && Math.abs(v) <= 28) ||
        (Math.abs(v) <= 5 && Math.abs(u) <= 28)
      );
    }),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  for (const s of glyph.strokes) {
    assert.ok(
      span(s, "x") > 30 && span(s, "y") > 30,
      "each runs corner to corner",
    );
    assert.ok(first(s).y < last(s).y, "from the top");
  }
});

test("a short, round-ended dash no longer than a pen is wide is a tick along its length", () => {
  // 13 by 7: too small to thin into a stroke, but clearly long.
  const glyph = traceGlyph(
    bitmap(or(bar(34, 20, 46, 26), bar(10, 50, 70, 60))),
    METRICS,
  );
  const dash = glyph.strokes[0];
  assert.equal(dash.length, 2);
  assert.ok(span(dash, "x") > 4 && span(dash, "y") < 1);
  assert.ok(first(dash).x < last(dash).x, "left to right");
});

test("a box (口) is written as a hand writes it: the left side down, the top and right side in one, then the bottom", () => {
  const glyph = traceGlyph(
    bitmap(
      or(
        bar(15, 15, 21, 65),
        bar(59, 15, 65, 65),
        bar(15, 15, 65, 21),
        bar(15, 59, 65, 65),
      ),
    ),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 3);
  const [left, topRight, bottom] = glyph.strokes;
  assert.ok(span(left, "y") > 35 && span(left, "x") < 4, "the left side");
  assert.ok(first(left).y < last(left).y, "down");
  assert.ok(
    span(topRight, "x") > 35 && span(topRight, "y") > 35,
    "across then down",
  );
  assert.ok(first(topRight).x < -15 && last(topRight).y > 5);
  assert.ok(span(bottom, "x") > 35 && span(bottom, "y") < 4, "the bottom");
  assert.ok(first(bottom).x < last(bottom).x, "left to right");
});

test("a round loop and a star stay one closed stroke", () => {
  const star = traceGlyph(
    bitmap((x, y) => {
      // The outline of a five-pointed star, 4 px wide.
      const pts = Array.from({ length: 10 }, (_, k) => {
        const r = k % 2 ? 12 : 30;
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        return { x: 40 + r * Math.cos(a), y: 42 + r * Math.sin(a) };
      });
      return pts.some((p, k) => {
        const q = pts[(k + 1) % 10];
        const t = Math.max(
          0,
          Math.min(
            1,
            ((x - p.x) * (q.x - p.x) + (y - p.y) * (q.y - p.y)) /
              ((q.x - p.x) ** 2 + (q.y - p.y) ** 2),
          ),
        );
        return (
          Math.hypot(x - p.x - t * (q.x - p.x), y - p.y - t * (q.y - p.y)) <= 2
        );
      });
    }),
    METRICS,
  );
  assert.equal(star.strokes.length, 1);
  const s = star.strokes[0];
  assert.ok(
    Math.hypot(first(s).x - last(s).x, first(s).y - last(s).y) < 0.5,
    "closed",
  );
});

/** A font's scale: a capital 70 pixels tall (21 units), as the page's font is
 * traced. The middle of the picture is x = 0, row 60 the baseline. */
const FONT_METRICS: TraceMetrics = { ...METRICS, unitsPerPx: 0.3 };

/** Whether a stroke ends where it started. */
const closes = (s: Point[]) =>
  Math.hypot(first(s).x - last(s).x, first(s).y - last(s).y) < 0.5;

/** The strokes after a solid shape's outline: its shading, back and forth
 * in rows inside the outline. */
function assertShaded(glyph: { strokes: Point[][] }, outline: Point[]) {
  const shading = glyph.strokes.slice(1);
  assert.ok(shading.length >= 1 && shading.length <= 3, `${shading.length}`);
  const box = (s: Point[], k: "x" | "y") => [
    Math.min(...s.map((p) => p[k])),
    Math.max(...s.map((p) => p[k])),
  ];
  for (const s of shading) {
    assert.ok(!closes(s), "an open stroke");
    for (const k of ["x", "y"] as const) {
      const [lo, hi] = box(outline, k);
      for (const p of s) assert.ok(p[k] > lo && p[k] < hi, `inside: ${p[k]}`);
    }
  }
  // Rows across most of the shape, several of them.
  const rows = shading.flat().filter((p, i, a) => i > 0 && p.y === a[i - 1].y);
  assert.ok(rows.length >= 3, `rows: ${rows.length}`);
}

test("a filled square is drawn round its outline, one closed stroke, then shaded in", () => {
  const glyph = traceGlyph(bitmap(bar(15, 15, 65, 65)), FONT_METRICS);
  const s = glyph.strokes[0];
  assertShaded(glyph, s);
  // The rows reach most of the way across (15 units wide).
  assert.ok(span(glyph.strokes[1], "x") > 9, `${span(glyph.strokes[1], "x")}`);
  assert.ok(closes(s), "closed");
  // Round the edge (50 px = 15 units), not a dab or a cross at the centre.
  assert.ok(span(s, "x") > 13 && span(s, "y") > 13, `${span(s, "x")}`);
  // Its corners are kept: some point near each.
  for (const [cx, cy] of [
    [-7.5, -4.5],
    [7.5, -4.5],
    [-7.5, 10.5],
    [7.5, 10.5],
  ])
    assert.ok(
      s.some((p) => Math.hypot(p.x - cx, p.y - cy) < 2),
      `a corner near ${cx}, ${cy}`,
    );
});

test("a hollow square (□) is only its outline, not shaded", () => {
  const glyph = traceGlyph(
    bitmap((x, y) => bar(15, 15, 65, 65)(x, y) && !bar(21, 21, 59, 59)(x, y)),
    FONT_METRICS,
  );
  // Every stroke runs along the ring (its middle 3 px in from the edge).
  for (const s of glyph.strokes)
    for (const p of s) {
      const x = p.x / 0.3 + 40;
      const y = (p.y - 9) / 0.3 + 60;
      const edge = Math.min(
        Math.abs(x - 18),
        Math.abs(x - 62),
        Math.abs(y - 18),
        Math.abs(y - 62),
      );
      assert.ok(edge < 3, `on the ring: ${x}, ${y}`);
    }
});

test("a filled disc is one closed stroke round it, from its top, then shaded", () => {
  const glyph = traceGlyph(
    bitmap((x, y) => Math.hypot(x - 40, y - 40) <= 25),
    FONT_METRICS,
  );
  const s = glyph.strokes[0];
  assertShaded(glyph, s);
  assert.ok(closes(s));
  assert.ok(span(s, "x") > 13 && span(s, "y") > 13);
  assert.ok(first(s).y - Math.min(...s.map((p) => p.y)) < 0.5, "from the top");
  // Every point is near the rim (radius 25 px = 7.5 units).
  for (const p of s) {
    const r = Math.hypot(p.x, p.y - (9 + (40 - 60) * 0.3));
    assert.ok(Math.abs(r - 7.5) < 1, `on the rim: ${r}`);
  }
});

test("a filled disc with small holes (☻) is drawn round, its holes round, and shaded, leaving the holes open", () => {
  // A disc 50 px across with two eyes and a mouth cut out of it.
  const eyes = (x: number, y: number) =>
    Math.hypot(x - 31, y - 32) <= 4 || Math.hypot(x - 49, y - 32) <= 4;
  const mouth = bar(29, 45, 51, 50);
  const disc = (x: number, y: number) => Math.hypot(x - 40, y - 40) <= 25;
  const glyph = traceGlyph(
    bitmap((x, y) => disc(x, y) && !eyes(x, y) && !mouth(x, y)),
    FONT_METRICS,
  );
  const toPx = (p: Point) => ({ x: p.x / 0.3 + 40, y: (p.y - 9) / 0.3 + 60 });
  const px = glyph.strokes.map((s) => s.map(toPx));
  const [outer, ...rest] = px;
  // The face's outline first, round the rim, not a skeleton through it.
  assert.ok(closes(glyph.strokes[0]), "the outline is closed");
  for (const p of outer)
    assert.ok(
      Math.abs(Math.hypot(p.x - 40, p.y - 40) - 25) < 3.5,
      `on the rim: ${p.x}, ${p.y}`,
    );
  // Then a closed outline round each hole (two eyes, the mouth).
  const rings = rest.slice(0, 3);
  for (const s of glyph.strokes.slice(1, 4))
    assert.ok(closes(s), "a hole's outline is closed");
  const middle = (s: { x: number; y: number }[], k: "x" | "y") =>
    (Math.min(...s.map((p) => p[k])) + Math.max(...s.map((p) => p[k]))) / 2;
  for (const [cx, cy] of [
    [31, 32],
    [49, 32],
    [40, 47.5],
  ])
    assert.ok(
      rings.some(
        (s) => Math.hypot(middle(s, "x") - cx, middle(s, "y") - cy) < 2,
      ),
      `a hole's outline round ${cx}, ${cy}`,
    );
  // Shading after them, open strokes, if any room is left.
  for (const s of glyph.strokes.slice(4)) assert.ok(!closes(s), "open");
  // Written with the hand's pen (0.11 of the font's size: 3.3 units across),
  // the ink covers the face and leaves each hole mostly open: a ☻, not a ☺
  // or a blot.
  const radius = 3.3 / 0.3 / 2;
  const inked = (x: number, y: number) =>
    px.some((s) =>
      s.some((a, i) => {
        const b = s[Math.min(i + 1, s.length - 1)];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const l2 = vx * vx + vy * vy;
        const t = l2
          ? Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2))
          : 0;
        return Math.hypot(x - a.x - t * vx, y - a.y - t * vy) <= radius;
      }),
    );
  let face = 0;
  let faceInked = 0;
  const open = { left: [0, 0], right: [0, 0], mouth: [0, 0] };
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const X = x + 0.5;
      const Y = y + 0.5;
      if (!disc(X, Y)) continue;
      const on = inked(X, Y);
      if (mouth(X, Y) || eyes(X, Y)) {
        const k = mouth(X, Y) ? "mouth" : X < 40 ? "left" : "right";
        open[k][0]++;
        if (!on) open[k][1]++;
      } else {
        face++;
        if (on) faceInked++;
      }
    }
  assert.ok(faceInked / face > 0.95, `face inked: ${faceInked / face}`);
  for (const [k, [all, left]] of Object.entries(open))
    assert.ok(left / all >= 0.4, `${k} open: ${left / all}`);
});

test("strokes round a small closed counter (女's loop) are strokes, not a solid shape", () => {
  // A ring 6 px wide round a hole 16 px across, with four spokes out from
  // it: filled in, it would be a round blot with a small hole, but the ink
  // itself is strokes.
  const ring = (x: number, y: number) => {
    const r = Math.hypot(x - 40, y - 40);
    return r <= 14 && r > 8;
  };
  const spokes = or(
    bar(37, 15, 43, 30),
    bar(37, 50, 43, 65),
    bar(15, 37, 30, 43),
    bar(50, 37, 65, 43),
  );
  const glyph = traceGlyph(bitmap(or(ring, spokes)), FONT_METRICS);
  // Every point on the ink's middle: the ring's (11 px out) or a spoke's.
  for (const s of glyph.strokes)
    for (const p of s) {
      const x = p.x / 0.3 + 40;
      const y = (p.y - 9) / 0.3 + 60;
      const fromRing = Math.abs(Math.hypot(x - 40, y - 40) - 11);
      const fromSpoke = Math.min(Math.abs(x - 40), Math.abs(y - 40));
      assert.ok(
        Math.min(fromRing, fromSpoke) < 2.5,
        `on the ink's middle: ${x}, ${y}`,
      );
    }
});

test("a filled triangle is a closed triangle", () => {
  // Apex at the top middle, base along the bottom.
  const glyph = traceGlyph(
    bitmap((x, y) => y >= 15 && y <= 65 && Math.abs(x - 40) <= (y - 15) / 2),
    FONT_METRICS,
  );
  const s = glyph.strokes[0];
  assertShaded(glyph, s);
  assert.ok(closes(s));
  assert.ok(span(s, "x") > 12 && span(s, "y") > 12);
  // A triangle, not a bent line: points reach the apex and both base corners.
  const top = 9 + (15 - 60) * 0.3;
  const foot = 9 + (65 - 60) * 0.3;
  assert.ok(
    s.some((p) => Math.abs(p.x) < 1.5 && p.y < top + 2),
    "apex",
  );
  assert.ok(
    s.some((p) => p.x < -5.5 && p.y > foot - 2),
    "left corner",
  );
  assert.ok(
    s.some((p) => p.x > 5.5 && p.y > foot - 2),
    "right corner",
  );
});

test("a note (♪): its solid head drawn round first, then its stem, then its flag", () => {
  const glyph = traceGlyph(
    bitmap(
      or(
        (x, y) => ((x - 32) / 12) ** 2 + ((y - 62) / 8) ** 2 <= 1,
        bar(41, 10, 44, 60),
        // The flag, from the stem's top down to the right.
        (x, y) => {
          const t = Math.max(
            0,
            Math.min(1, ((x - 43) * 14 + (y - 11) * 20) / (14 * 14 + 20 * 20)),
          );
          return Math.hypot(x - 43 - 14 * t, y - 11 - 20 * t) <= 1.6;
        },
      ),
    ),
    FONT_METRICS,
  );
  const loops = glyph.strokes.filter((s) => s.length > 2 && closes(s));
  const isStem = (s: Point[]) =>
    !closes(s) && span(s, "y") > 10 && span(s, "x") < 2;
  const stems = glyph.strokes.filter(isStem);
  assert.equal(loops.length, 1, "the head, round");
  assert.ok(span(loops[0], "x") > 5, "as wide as the head");
  assert.equal(stems.length, 1, "the stem");
  const head = glyph.strokes.indexOf(loops[0]);
  const stem = glyph.strokes.indexOf(stems[0]);
  // The flag: right of the stem, near its top.
  const flag = glyph.strokes.findIndex(
    (s) => s.some((p) => p.x > 4) && Math.min(...s.map((p) => p.y)) < -3,
  );
  assert.equal(head, 0, "the head first");
  assert.ok(flag > stem && stem > head, `order ${head} ${stem} ${flag}`);
});

test("thin strokes are not mistaken for solid shapes", () => {
  // A plus with strokes as thick as a bold font's: still two strokes.
  const glyph = traceGlyph(
    bitmap(or(bar(10, 35, 70, 45), bar(35, 10, 45, 70))),
    FONT_METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  assert.ok(glyph.strokes.every((s) => !closes(s)));
});

test("a bar's short end beside where another stroke leaves it is kept (₹)", () => {
  // A bar, and a stroke leaving it down and to the right 22 px from its left
  // end: the bar's left end is a stroke's end, not a tip's whisker.
  const glyph = traceGlyph(
    bitmap(
      or(bar(10, 10, 70, 17), (x, y) => {
        // Down-right from (32, 14) to (52, 54), 7 wide.
        const t = Math.max(
          0,
          Math.min(1, ((x - 32) * 20 + (y - 14) * 40) / (20 * 20 + 40 * 40)),
        );
        return Math.hypot(x - 32 - 20 * t, y - 14 - 40 * t) <= 3.5;
      }),
    ),
    METRICS,
  );
  const xs = glyph.strokes.flat().map((p) => p.x);
  assert.ok(
    Math.min(...xs) < -24,
    `reaches the bar's left end: ${Math.min(...xs)}`,
  );
  assert.ok(Math.max(...xs) > 24, "and its right end");
});

/** Ink along the segment from (x0, y0) to (x1, y1), `r` either side. */
const segment =
  (x0: number, y0: number, x1: number, y1: number, r: number) =>
  (x: number, y: number) => {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const t = Math.max(
      0,
      Math.min(1, ((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy)),
    );
    return Math.hypot(x - x0 - vx * t, y - y0 - vy * t) <= r;
  };

test("a bar across a slanting stroke is written first (左, 在, さ)", () => {
  // A stroke from the top right down to the bottom left, a bar across its
  // upper part.
  const glyph = traceGlyph(
    bitmap(or(bar(10, 27, 70, 33), segment(55, 10, 25, 70, 3))),
    METRICS,
  );
  assert.equal(glyph.strokes.length, 2);
  const [a, b] = glyph.strokes;
  assert.ok(span(a, "y") < 4 && span(a, "x") > 40, "the bar first");
  assert.ok(span(b, "y") > 40, "then the slanting stroke");
});

test("a bar across a stroke that turns back far below comes after it (女)", () => {
  // く: from the top down to the left, then far down to the right; a bar
  // across its first leg, above the turn.
  const glyph = traceGlyph(
    bitmap(
      or(
        bar(8, 27, 72, 32),
        segment(46, 8, 24, 48, 3),
        segment(24, 48, 70, 72, 3),
      ),
    ),
    METRICS,
  );
  const bars = glyph.strokes.filter(
    (s) => span(s, "y") < 4 && span(s, "x") > 40,
  );
  assert.equal(bars.length, 1);
  const bent = glyph.strokes.findIndex((s) => span(s, "y") > 40);
  assert.ok(bent >= 0, "く is one stroke");
  assert.ok(bent < glyph.strokes.indexOf(bars[0]), "く first, then the bar");
});

test("fitGlyph shrinks a tall glyph about the baseline, never enlarges", () => {
  const tall = {
    strokes: [
      [
        { x: -4, y: -27 },
        { x: 4, y: 9 },
      ],
      [{ x: 0, y: 13 }],
    ],
    left: -6,
    right: 6,
  };
  const fit = fitGlyph(tall, -16, 16);
  const ys = fit.strokes.flat().map((p) => p.y);
  assert.ok(Math.min(...ys) >= -16.01 && Math.max(...ys) <= 16);
  assert.equal(fit.strokes[0][1].y, 9, "the baseline stays");
  assert.ok(fit.right - fit.left < 12, "its room shrinks with it");
  const small = {
    strokes: [
      [
        { x: 0, y: -5 },
        { x: 0, y: 9 },
      ],
    ],
    left: -3,
    right: 3,
  };
  assert.deepEqual(fitGlyph(small, -16, 16), small);
});

test("fitGlyph sets an emoji where a capital stands", () => {
  const emoji = {
    strokes: [
      [
        { x: -14, y: -17 },
        { x: 14, y: 12.5 },
      ],
    ],
    left: -15,
    right: 15,
  };
  const fit = fitGlyph(emoji, -13.5, 10.5, true);
  const ys = fit.strokes.flat().map((p) => p.y);
  assert.ok(Math.abs(Math.min(...ys) + 13.5) < 0.05, `${Math.min(...ys)}`);
  assert.ok(Math.abs(Math.max(...ys) - 10.5) < 0.05, `${Math.max(...ys)}`);
});

test("nonsense metrics or sizes give an empty glyph, never NaN or a throw", () => {
  const pic = bitmap(or(bar(10, 37, 70, 43), bar(37, 10, 43, 70)));
  const finiteGlyph = (g: ReturnType<typeof traceGlyph>) =>
    Number.isFinite(g.left) &&
    Number.isFinite(g.right) &&
    g.strokes.flat().every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  for (const metrics of [
    { ...METRICS, baseline: NaN },
    { ...METRICS, advance: NaN },
    { ...METRICS, left: Infinity },
    { ...METRICS, unitsPerPx: NaN },
    { ...METRICS, unitsPerPx: -1 },
  ]) {
    const g = traceGlyph(pic, metrics);
    assert.ok(finiteGlyph(g), JSON.stringify(metrics));
    assert.equal(g.strokes.length, 0);
  }
  for (const size of [
    { width: 10.5, height: 80 },
    { width: 80, height: NaN },
    { width: 0, height: 80 },
    { width: 200, height: 200 },
  ]) {
    const g = traceGlyph({ ...pic, ...size }, METRICS);
    assert.ok(finiteGlyph(g), JSON.stringify(size));
    assert.equal(g.strokes.length, 0);
  }
});

test("pretracing a class's text without a canvas (no page) does nothing and throws nothing", async () => {
  const { pretraceGlyphs } = await import("../src/hand/trace-glyphs");
  assert.doesNotThrow(() => pretraceGlyphs("漢字 ☻ → θ and plain words"));
  assert.doesNotThrow(() => pretraceGlyphs(""));
});
