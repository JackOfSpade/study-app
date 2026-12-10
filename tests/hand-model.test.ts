import assert from "node:assert/strict";
import test from "node:test";
import { HAND, createHand, markSeed, mulberry32 } from "../src/hand/hand";
import {
  fullOutline,
  outlineAt,
  outlinePolygonAt,
  planOutlinesAt,
} from "../src/hand/outline";
import {
  minimumJerk,
  penPlan,
  strokePlan,
  type HandStroke,
  type MarkKind,
  type PenPoint,
  type StrokePlan,
} from "../src/hand/stroke";

const hand = createHand("voice-under-test");
const SEEDS = Array.from({ length: 500 }, (_, i) => `mark-${i}`);

const underline = (length: number, seed: string | number, h = hand) =>
  strokePlan("underline", { x1: 0, y1: 0, x2: length, y2: 0 }, h, seed);
const circle = (radius: number, seed: string | number, h = hand) =>
  strokePlan("circle", { cx: 0, cy: 0, rx: radius, ry: radius }, h, seed);

/** A hand with some habits pinned, so a test can ask for the case it is about. */
const withHabits = (changes: Partial<ReturnType<typeof createHand>>) => ({
  ...hand,
  ...changes,
});

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Signed sideways distance of each point from the line through the stroke's
 * own first and last points. */
function sideways(points: PenPoint[]): number[] {
  const a = points[0];
  const z = points[points.length - 1];
  const length = Math.hypot(z.x - a.x, z.y - a.y);
  return points.map(
    (p) => ((p.x - a.x) * (z.y - a.y) - (p.y - a.y) * (z.x - a.x)) / length,
  );
}

/** How often a signal turns round. Smooth wander turns a handful of times;
 * point-to-point jitter turns at about half its points. */
function turns(signal: number[]): number {
  let count = 0;
  let direction = 0;
  for (let i = 1; i < signal.length; i++) {
    const step = signal[i] - signal[i - 1];
    if (Math.abs(step) < 1e-9) continue;
    const now = Math.sign(step);
    if (direction && now !== direction) count++;
    direction = now;
  }
  return count;
}

const speedsOf = (points: PenPoint[]) =>
  points
    .slice(1)
    .map(
      (p, i) =>
        Math.hypot(p.x - points[i].x, p.y - points[i].y) / (p.t - points[i].t),
    );

/** How far round its centre a loop goes, in whole turns. */
function turnsRound(points: PenPoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = Math.atan2(points[i - 1].y, points[i - 1].x);
    const b = Math.atan2(points[i].y, points[i].x);
    let step = b - a;
    if (step > Math.PI) step -= 2 * Math.PI;
    if (step < -Math.PI) step += 2 * Math.PI;
    total += step;
  }
  return total / (2 * Math.PI);
}

function area(polygon: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[(i + 1) % polygon.length];
    sum += ax * by - bx * ay;
  }
  return Math.abs(sum) / 2;
}

const numbersIn = (path: string) =>
  (path.match(/-?\d+(\.\d+)?(e-?\d+)?/gi) ?? []).map(Number);

function assertDrawable(path: string, what: string) {
  assert.ok(path.length > 0, `${what}: empty path`);
  assert.ok(!/NaN|Infinity|undefined/.test(path), `${what}: ${path}`);
  assert.match(path, /^M[^M]*Z$/, `${what}: not one closed shape`);
  assert.ok(numbersIn(path).length >= 6, `${what}: too few points`);
}

const EVERY_KIND: [MarkKind, unknown][] = [
  ["circle", { cx: 100, cy: 80, rx: 70, ry: 24 }],
  ["box", { x: 20, y: 20, w: 150, h: 60 }],
  ["underline", { x1: 10, y1: 50, x2: 240, y2: 50 }],
  ["highlight", { x: 10, y: 30, w: 160, h: 22 }],
  ["strike", { x1: 10, y1: 40, x2: 110, y2: 40 }],
  ["bracket", { x: 10, y: 10, w: 60, h: 90 }],
  [
    "arrow",
    [
      { x: 10, y: 120 },
      { x: 150, y: 60 },
    ],
  ],
  [
    "label-leader",
    [
      { x: 10, y: 10 },
      { x: 70, y: 40 },
    ],
  ],
];
const plan = (
  kind: MarkKind,
  ideal: unknown,
  seed: string | number,
  h = hand,
) => strokePlan(kind, ideal as Parameters<typeof strokePlan>[1], h, seed);

// ---------------------------------------------------------------------------
// The hand
// ---------------------------------------------------------------------------

test("a hand is fixed by its seed text and differs between tutors", () => {
  assert.deepEqual(createHand("voice-a"), createHand("voice-a"));
  assert.notDeepEqual(createHand("voice-a"), createHand("voice-b"));
  assert.equal(markSeed(hand, "m1"), markSeed(hand, "m1"));
  assert.notEqual(markSeed(hand, "m1"), markSeed(hand, "m2"));
  assert.notEqual(markSeed(hand, "m1"), markSeed(createHand("other"), "m1"));
});

test("hand habits stay inside the agreed ranges", () => {
  const hands = Array.from({ length: 400 }, (_, i) => createHand(`voice-${i}`));
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  for (const h of hands) {
    const tilt = Math.abs(degrees(h.tilt));
    assert.ok(tilt >= 1 && tilt <= 3, `tilt ${tilt}`);
    assert.ok(h.axisScale >= 0.03 && h.axisScale <= 0.05);
    assert.ok(h.tempo >= 0.85 && h.tempo <= 1.2);
    const slant = Math.abs(degrees(h.underlineSlant));
    assert.ok(slant >= 0.4 && slant <= 1.4, `slant ${slant}`);
    assert.ok(h.overshoot >= -1 && h.overshoot <= 1);
    assert.ok(h.boxStrokes === 1 || h.boxStrokes === 4);
    if (h.circleDirection === "counter-clockwise") {
      assert.ok(h.circleStartClock >= 10.9 && h.circleStartClock <= 12.1);
    } else {
      assert.ok(h.circleStartClock >= 5.9 && h.circleStartClock <= 7.1);
    }
  }
  const share = (count: number) => count / hands.length;
  const counterClockwise = share(
    hands.filter((h) => h.circleDirection === "counter-clockwise").length,
  );
  assert.ok(counterClockwise > 0.78 && counterClockwise < 0.93);
  // Both habits of each two-way trait turn up.
  assert.ok(hands.some((h) => h.underlineSlant > 0));
  assert.ok(hands.some((h) => h.underlineSlant < 0));
  assert.ok(hands.some((h) => h.boxStrokes === 1));
  assert.ok(hands.some((h) => h.boxStrokes === 4));
});

test("the seeded generator replays and spreads over 0 to 1", () => {
  const a = mulberry32(7);
  const b = mulberry32(7);
  const draws = Array.from({ length: 2000 }, () => a());
  assert.deepEqual(
    draws.slice(0, 50),
    Array.from({ length: 50 }, () => b()),
  );
  assert.ok(draws.every((v) => v >= 0 && v < 1));
  const mean = draws.reduce((s, v) => s + v, 0) / draws.length;
  assert.ok(Math.abs(mean - 0.5) < 0.03);
});

// ---------------------------------------------------------------------------
// Determinism and difference
// ---------------------------------------------------------------------------

test("the same inputs give the identical plan, for every kind", () => {
  for (const [kind, ideal] of EVERY_KIND) {
    const first = plan(kind, ideal, "m1");
    const again = plan(kind, ideal, "m1");
    assert.deepEqual(first, again, kind);
    assert.ok(first.strokes.length >= 1, kind);
    assert.deepEqual(
      first.strokes.map(fullOutline),
      again.strokes.map(fullOutline),
      kind,
    );
  }
  // A numeric seed is as stable as a text one.
  assert.deepEqual(underline(200, 42), underline(200, 42));
});

test("different seeds and different hands give measurably different shapes", () => {
  const apart = (a: StrokePlan, b: StrokePlan) => {
    const p = a.strokes[0].points;
    const q = b.strokes[0].points;
    const n = Math.min(p.length, q.length);
    let sum = 0;
    for (let k = 0; k < 20; k++) {
      const i = Math.floor((p.length - 1) * (k / 19));
      const j = Math.floor((q.length - 1) * (k / 19));
      sum += Math.hypot(p[i].x - q[j].x, p[i].y - q[j].y);
    }
    assert.ok(n > 0);
    return sum / 20;
  };
  for (const [kind, ideal] of EVERY_KIND) {
    const gaps = Array.from({ length: 20 }, (_, i) =>
      apart(plan(kind, ideal, `a${i}`), plan(kind, ideal, `b${i}`)),
    );
    // Never the same shape twice, and typically apart by an amount that shows
    // (the smallest sample, a 90 px bracket, moves least).
    assert.ok(Math.min(...gaps) > 0.01, `${kind}: ${Math.min(...gaps)}`);
    assert.ok(median(gaps) > 0.2, `${kind}: median ${median(gaps)}`);
  }
  const other = createHand("another-voice");
  assert.ok(apart(circle(60, "m1"), circle(60, "m1", other)) > 0.3);
});

test("the mark's size does not change its character, only its scale", () => {
  // Redrawing after a resize: same seed, twice the size, same shape doubled.
  const small = strokePlan(
    "underline",
    { x1: 0, y1: 0, x2: 100, y2: 0 },
    hand,
    "m",
  );
  const big = strokePlan(
    "underline",
    { x1: 0, y1: 0, x2: 200, y2: 0 },
    hand,
    "m",
    {
      scale: 2,
    },
  );
  const a = sideways(small.strokes[0].points);
  const b = sideways(big.strokes[0].points);
  const deep = (v: number[]) =>
    v.reduce((m, x) => (Math.abs(x) > Math.abs(m) ? x : m), 0);
  assert.equal(Math.sign(deep(a)), Math.sign(deep(b)));
  assert.ok(Math.abs(deep(b)) > Math.abs(deep(a)));
});

// ---------------------------------------------------------------------------
// Deformation
// ---------------------------------------------------------------------------

test("a straight stroke wanders slowly and never jitters point to point", () => {
  const ratios: number[] = [];
  for (const seed of SEEDS.slice(0, 200)) {
    const d = sideways(underline(500, seed).strokes[0].points);
    assert.ok(d.length > 30);
    assert.ok(
      turns(d) <= 8,
      `${seed}: ${turns(d)} turns in ${d.length} points`,
    );
    const depth = Math.max(...d) - Math.min(...d);
    let jolt = 0;
    for (let i = 1; i < d.length - 1; i++) {
      jolt = Math.max(jolt, Math.abs(d[i + 1] - 2 * d[i] + d[i - 1]));
    }
    // Per-point noise would make this ratio 2 or more.
    assert.ok(
      jolt < depth * 0.8,
      `${seed}: jolt ${jolt} against depth ${depth}`,
    );
    ratios.push(jolt / depth);
  }
  assert.ok(median(ratios) < 0.2, `median ${median(ratios)}`);
});

test("a loop's radius drifts slowly and never jitters", () => {
  for (const seed of SEEDS.slice(0, 200)) {
    const points = circle(80, seed).strokes[0].points;
    const radius = points.map((p) => Math.hypot(p.x, p.y));
    assert.ok(points.length > 50);
    // The stretch into an ellipse turns the radius four times a loop and the
    // two drift components a few times each; jitter would turn it 40 times.
    assert.ok(turns(radius) <= 14, `${seed}: ${turns(radius)} turns`);
  }
});

test("straight strokes bow about half a percent of their length, capped", () => {
  const length = 200;
  const bows: number[] = [];
  const misses: number[] = [];
  for (const seed of SEEDS) {
    const points = underline(length, seed, withHabits({ underlineSlant: 0 }))
      .strokes[0].points;
    const a = points[0];
    const z = points[points.length - 1];
    const own = Math.hypot(z.x - a.x, z.y - a.y);
    const bow = Math.max(...sideways(points).map(Math.abs)) / own;
    assert.ok(bow <= HAND.line.bowCap + 1e-6, `${seed}: bow ${bow}`);
    bows.push(bow);
    // Ends miss by a little, more along the stroke than across it.
    assert.ok(Math.abs(a.x) <= HAND.line.endAlongCap + 1e-9);
    assert.ok(Math.abs(z.x - length) <= HAND.line.endAlongCap + 1e-9);
    assert.ok(Math.abs(a.y) <= HAND.line.endAcrossCap + 1e-9);
    assert.ok(Math.abs(z.y) <= HAND.line.endAcrossCap + 1e-9);
    misses.push(Math.hypot(a.x, a.y), Math.hypot(z.x - length, z.y));
  }
  assert.ok(
    median(bows) > 0.002 && median(bows) < 0.009,
    `median ${median(bows)}`,
  );
  assert.ok(
    median(misses) > 0.2 && median(misses) < 3,
    `median ${median(misses)}`,
  );
});

test("a long line along text never strays more than a couple of pixels", () => {
  // A share of the length alone let a 1000 px underline bow 14 px into the
  // words above it. Underlines, strikes and highlights keep the tight cap.
  const hands = Array.from({ length: 25 }, (_, i) => createHand(`bow-${i}`));
  for (const kind of ["underline", "strike", "highlight"] as const) {
    for (const length of [300, 600, 1000]) {
      for (const h of hands) {
        for (const seed of SEEDS.slice(0, 8)) {
          const points = strokePlan(
            kind,
            { x1: 0, y1: 0, x2: length, y2: 0 },
            h,
            seed,
          ).strokes[0].points;
          const bow = Math.max(...sideways(points).map(Math.abs));
          assert.ok(
            bow <= HAND.line.bowCapTextPx + 1e-6,
            `${kind} ${length}: bow ${bow}`,
          );
          // With the slant's own cap, no point of the line leaves a band a
          // few pixels either side of where it was asked for.
          for (const p of points)
            assert.ok(
              Math.abs(p.y) <=
                HAND.line.bowCapTextPx +
                  HAND.line.slantRiseCap +
                  HAND.line.endAcrossCap +
                  1e-6,
              `${kind} ${length}: ${p.y} off its line`,
            );
        }
      }
    }
  }
  // The pixel cap follows the scale.
  const large = strokePlan(
    "underline",
    { x1: 0, y1: 0, x2: 2000, y2: 0 },
    withHabits({ underlineSlant: 0 }),
    "m",
    { scale: 2 },
  ).strokes[0].points;
  assert.ok(
    Math.max(...sideways(large).map(Math.abs)) <=
      2 * HAND.line.bowCapTextPx + 1e-6,
  );
  // The bow itself stays inside the research figure, which is a bound: over
  // many short lines (where no pixel cap bites) most stay under it.
  const shares = SEEDS.map((seed) => {
    const points = underline(120, seed, withHabits({ underlineSlant: 0 }))
      .strokes[0].points;
    const a = points[0];
    const z = points[points.length - 1];
    return (
      Math.max(...sideways(points).map(Math.abs)) /
      Math.hypot(z.x - a.x, z.y - a.y)
    );
  });
  const over = shares.filter((s) => s > HAND.line.bowFraction).length;
  assert.ok(over < shares.length * 0.25, `${over} of ${shares.length} over`);
});

test("longer, faster strokes are rougher than short ones", () => {
  const typical = (length: number) =>
    median(
      SEEDS.slice(0, 200).map(
        (seed) =>
          Math.max(
            ...sideways(underline(length, seed).strokes[0].points).map(
              Math.abs,
            ),
          ) / length,
      ),
    );
  // As a share of length, not just in pixels.
  assert.ok(
    typical(400) > typical(50) * 1.2,
    `${typical(400)} vs ${typical(50)}`,
  );
});

test("an underline keeps the hand's slant, capped for long ones", () => {
  const rising = withHabits({ underlineSlant: (1 * Math.PI) / 180 });
  const falling = withHabits({ underlineSlant: (-1 * Math.PI) / 180 });
  const rise = (h: typeof hand, length: number, seed: string) => {
    const points = underline(length, seed, h).strokes[0].points;
    // Screen y grows downward, so rising to the right is a negative change.
    return points[0].y - points[points.length - 1].y;
  };
  const up = SEEDS.slice(0, 100).map((s) => rise(rising, 120, s));
  const down = SEEDS.slice(0, 100).map((s) => rise(falling, 120, s));
  assert.ok(median(up) > 1 && median(down) < -1);
  // 1 degree over 900 px would lift an end by 8 px; the cap holds it near 3.
  for (const seed of SEEDS.slice(0, 100)) {
    const lift = Math.abs(rise(rising, 900, seed)) / 2;
    assert.ok(lift <= HAND.line.slantRiseCap + HAND.line.endAcrossCap + 1e-6);
  }
});

test("loops close with a small gap or, usually, an overlap", () => {
  const [gap, overlap] = HAND.loop.closure;
  let overlapping = 0;
  for (const seed of SEEDS) {
    const points = circle(60, seed).strokes[0].points;
    const closure = Math.abs(turnsRound(points)) - 1;
    // The stretch and tilt shift angles a little; 1% of a turn covers it.
    assert.ok(
      closure >= gap - 0.01 && closure <= overlap + 0.01,
      `${seed}: ${closure}`,
    );
    if (closure > 0) overlapping++;
  }
  assert.ok(
    overlapping / SEEDS.length > 0.7,
    `${overlapping} of ${SEEDS.length}`,
  );
  assert.ok(overlapping < SEEDS.length, "some loops should leave a gap");
});

test("loops are not round, start where the hand starts and leave by a tail", () => {
  const ccw = withHabits({
    circleDirection: "counter-clockwise",
    circleStartClock: 11.5,
    overshoot: 0.2,
  });
  const cw = withHabits({
    circleDirection: "clockwise",
    circleStartClock: 6.5,
  });
  let outward = 0;
  for (const seed of SEEDS.slice(0, 200)) {
    const points = circle(60, seed, ccw).strokes[0].points;
    const radius = points.map((p) => Math.hypot(p.x, p.y));
    assert.ok(Math.max(...radius) / Math.min(...radius) > 1.03, seed);
    // 11:30 is up and a little left; allow the per-mark spread and the tilt.
    const start = (Math.atan2(-points[0].y, points[0].x) * 180) / Math.PI;
    assert.ok(start > 85 && start < 125, `${seed}: starts at ${start} degrees`);
    // Counter-clockwise on screen: the angle (y up) grows.
    assert.ok(turnsRound(points.map((p) => ({ ...p, y: -p.y }))) > 0.9, seed);
    assert.ok(
      turnsRound(
        circle(60, seed, cw).strokes[0].points.map((p) => ({ ...p, y: -p.y })),
      ) < -0.9,
    );
    if (radius[radius.length - 1] > radius[0]) outward++;
  }
  assert.ok(outward > 150, `${outward} of 200 tails end outside the start`);
});

test("a closed outline of points is looped like an ellipse is", () => {
  const ring = Array.from({ length: 48 }, (_, i) => {
    const a = (2 * Math.PI * i) / 48;
    return { x: 70 * Math.cos(a), y: 30 * Math.sin(a) };
  });
  const loop = strokePlan("circle", { points: ring, closed: true }, hand, "m");
  assert.equal(loop.strokes.length, 1);
  const turned = Math.abs(turnsRound(loop.strokes[0].points));
  assert.ok(turned > 0.9 && turned < 1.2);
  // A square's corners are cut: the loop stays inside its corners.
  const square = strokePlan(
    "circle",
    {
      points: [
        { x: -50, y: -50 },
        { x: 50, y: -50 },
        { x: 50, y: 50 },
        { x: -50, y: 50 },
      ],
      closed: true,
    },
    hand,
    "m",
  );
  const far = Math.max(
    ...square.strokes[0].points.slice(0, -20).map((p) => Math.hypot(p.x, p.y)),
  );
  assert.ok(far < Math.hypot(50, 50) * 0.97, `reaches ${far}`);
});

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

test("time only moves forward, strokes do not overlap, pressure stays in range", () => {
  for (const [kind, ideal] of EVERY_KIND) {
    for (const seed of SEEDS.slice(0, 40)) {
      const made = plan(kind, ideal, seed, createHand(seed));
      let clock = -1;
      for (const stroke of made.strokes) {
        assert.ok(stroke.points.length >= 2);
        assert.ok(
          stroke.points[0].t > clock,
          `${kind}: a stroke starts late enough`,
        );
        for (let i = 0; i < stroke.points.length; i++) {
          const p = stroke.points[i];
          assert.ok(
            [p.x, p.y, p.t, p.pressure].every(Number.isFinite),
            `${kind} ${seed}`,
          );
          assert.ok(p.pressure >= 0.2 && p.pressure <= 0.9);
          if (i)
            assert.ok(
              p.t > stroke.points[i - 1].t,
              `${kind}: time stands still`,
            );
        }
        clock = stroke.points[stroke.points.length - 1].t;
      }
      assert.equal(made.strokes[0].points[0].t, 0);
      assert.ok(Math.abs(made.duration - clock) < 1e-6);
    }
  }
});

test("a straight stroke follows the minimum-jerk profile", () => {
  assert.equal(minimumJerk(0), 0);
  assert.equal(minimumJerk(1), 1);
  assert.equal(minimumJerk(0.5), 0.5);
  for (const seed of SEEDS.slice(0, 50)) {
    const stroke = underline(300, seed).strokes[0];
    const points = stroke.points;
    const a = points[0];
    const z = points[points.length - 1];
    const own = Math.hypot(z.x - a.x, z.y - a.y);
    const duration = z.t - a.t;
    for (const p of points) {
      const along =
        ((p.x - a.x) * (z.x - a.x) + (p.y - a.y) * (z.y - a.y)) / own / own;
      const tau = (p.t - a.t) / duration;
      assert.ok(
        Math.abs(along - minimumJerk(tau)) < 0.004,
        `${seed} at ${tau}`,
      );
    }
    // Bell-shaped speed: fastest in the middle, about 1.875 times the average.
    const speeds = speedsOf(points);
    const peak = Math.max(...speeds);
    const fastest = speeds.indexOf(peak) / speeds.length;
    assert.ok(fastest > 0.4 && fastest < 0.6);
    assert.ok(Math.abs(peak / (own / duration) - 1.875) < 0.06);
  }
});

test("durations sit in the agreed bands and grow as size to the quarter power", () => {
  const hands = Array.from({ length: 60 }, (_, i) => createHand(`tempo-${i}`));
  for (const h of hands) {
    for (const seed of SEEDS.slice(0, 5)) {
      const short = underline(100, seed, h).duration;
      assert.ok(short >= 190 && short <= 330, `short underline ${short}`);
      const large = circle(80, seed, h).duration;
      assert.ok(large >= 550 && large <= 960, `large circle ${large}`);
    }
  }
  // Same mark, sixteen times the length: twice the time (16 to the 0.25).
  const ratio = underline(1600, "m").duration / underline(100, "m").duration;
  assert.ok(Math.abs(ratio - 2) < 1e-9, `ratio ${ratio}`);
  // A slower hand takes proportionally longer.
  const slow = underline(200, "m", withHabits({ tempo: 1.2 })).duration;
  const fast = underline(200, "m", withHabits({ tempo: 0.85 })).duration;
  assert.ok(Math.abs(slow / fast - 1.2 / 0.85) < 1e-9);
  // A highlighter swipe is slower than a pen line of the same length.
  const swipe = strokePlan(
    "highlight",
    { x1: 0, y1: 0, x2: 200, y2: 0 },
    hand,
    "m",
  );
  assert.ok(swipe.duration > underline(200, "m").duration);
});

test("on an ellipse the pen is slower at the tight ends (one-third power law)", () => {
  const ideal = { cx: 0, cy: 0, rx: 120, ry: 40 };
  for (const seed of SEEDS.slice(0, 60)) {
    const stroke = strokePlan("circle", ideal, hand, seed).strokes[0];
    const points = stroke.points;
    const speeds = speedsOf(points);
    const total = points[points.length - 1].t;
    const tight: number[] = [];
    const flat: number[] = [];
    speeds.forEach((speed, i) => {
      const p = points[i];
      // Leave out the pen getting up to speed and coming to rest.
      if (p.t < total * 0.2 || p.t > total * 0.8) return;
      if (Math.abs(p.x) > 108) tight.push(speed);
      if (Math.abs(p.x) < 40) flat.push(speed);
    });
    assert.ok(tight.length > 0 && flat.length > 0, seed);
    const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    // Radii of curvature differ 27-fold, so the law gives 3 times; the sampled
    // bands blur that, and 1.5 is far beyond anything a constant speed gives.
    assert.ok(
      mean(flat) > mean(tight) * 1.5,
      `${seed}: ${mean(flat)} vs ${mean(tight)}`,
    );
  }
});

test("along a loop the speed follows curvature to the minus one third", () => {
  // Fitted over the middle of the stroke. With the straightness floor added
  // to every curvature the fit came out near -0.23 and the flat sides of a
  // wide loop ran at one speed.
  for (const [rx, ry] of [
    [30, 20],
    [60, 20],
    [100, 15],
  ]) {
    const fits: number[] = [];
    for (const seed of SEEDS.slice(0, 30)) {
      const p = strokePlan("circle", { cx: 0, cy: 0, rx, ry }, hand, seed)
        .strokes[0].points;
      const xs: number[] = [];
      const ys: number[] = [];
      for (
        let k = Math.floor(p.length * 0.2);
        k < Math.floor(p.length * 0.8);
        k++
      ) {
        const [a, b, c] = [p[k - 3], p[k], p[k + 3]];
        const ab = Math.hypot(b.x - a.x, b.y - a.y);
        const bc = Math.hypot(c.x - b.x, c.y - b.y);
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
        const curvature = Math.abs(Math.atan2(cross, dot)) / ((ab + bc) / 2);
        if (!(curvature > 0)) continue;
        xs.push(Math.log(curvature));
        ys.push(Math.log((ab + bc) / (c.t - a.t)));
      }
      const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
      const mx = mean(xs);
      const my = mean(ys);
      fits.push(
        xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) /
          xs.reduce((s, x) => s + (x - mx) ** 2, 0),
      );
    }
    assert.ok(
      Math.abs(median(fits) + HAND.time.powerLawExponent) < 0.04,
      `${2 * rx}x${2 * ry}: exponent ${median(fits)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Marks made of several strokes, and corners
// ---------------------------------------------------------------------------

test("a box is four strokes with pen-up gaps, or one stroke that slows at corners", () => {
  const ideal = { x: 0, y: 0, w: 200, h: 100 };
  // Between the sides of one shape the pen only hops to the next corner.
  const [low, high] = HAND.time.sidePenUpMs;
  const four = strokePlan("box", ideal, withHabits({ boxStrokes: 4 }), "m");
  assert.equal(four.strokes.length, 4);
  for (let i = 1; i < 4; i++) {
    const before = four.strokes[i - 1].points;
    const gap = four.strokes[i].points[0].t - before[before.length - 1].t;
    assert.ok(gap >= low && gap <= high, `gap ${gap}`);
  }
  // Every side is near its edge of the box.
  for (const stroke of four.strokes) {
    for (const p of stroke.points) {
      const off = Math.min(
        Math.abs(p.x),
        Math.abs(p.x - 200),
        Math.abs(p.y),
        Math.abs(p.y - 100),
      );
      assert.ok(off < 6, `a side strays ${off}`);
    }
  }
  // A hand that overshoots crosses its corners; one that rounds stops short.
  const lengthOf = (h: typeof hand) => {
    const top = strokePlan("box", ideal, h, "m").strokes[0].points;
    return Math.abs(top[top.length - 1].x - top[0].x);
  };
  assert.ok(
    lengthOf(withHabits({ boxStrokes: 4, overshoot: 1 })) >
      lengthOf(withHabits({ boxStrokes: 4, overshoot: -1 })) + 3,
  );

  for (const direction of ["clockwise", "counter-clockwise"] as const) {
    const one = strokePlan(
      "box",
      ideal,
      withHabits({ boxStrokes: 1, circleDirection: direction }),
      "m",
    );
    assert.equal(one.strokes.length, 1);
    const points = one.strokes[0].points;
    const speeds = speedsOf(points);
    const corner = (x: number, y: number) =>
      speeds.filter((_, i) => Math.hypot(points[i].x - x, points[i].y - y) < 6);
    const cruising = median(
      speeds.filter((_, i) => Math.abs(points[i].x - 100) < 40),
    );
    // The first corner is the start; the other three are turned at speed.
    for (const [x, y] of [
      [200, 0],
      [200, 100],
      [0, 100],
    ]) {
      const near = corner(x, y);
      assert.ok(near.length > 0, `no sample near corner ${x},${y}`);
      assert.ok(
        Math.min(...near) < cruising * 0.6,
        `no slow-down at ${x},${y}`,
      );
    }
    // It ends near where it began.
    const end = points[points.length - 1];
    assert.ok(Math.hypot(end.x - points[0].x, end.y - points[0].y) < 12);
  }
});

test("a shape drawn side by side is timed as one movement", () => {
  const hands = Array.from({ length: 40 }, (_, i) => createHand(`sides-${i}`));
  for (const h of hands) {
    for (const [w, height] of [
      [40, 38],
      [420, 38],
      [600, 300],
      [900, 500],
      [1200, 40],
    ]) {
      const ideal = { x: 0, y: 0, w, h: height };
      const four = strokePlan("box", ideal, { ...h, boxStrokes: 4 }, "m");
      const one = strokePlan("box", ideal, { ...h, boxStrokes: 1 }, "m");
      // Inside the agreed 250 to 900 ms for a hand of tempo 1 (it was up to
      // 1950 ms when each side was timed as a line of its own).
      assert.ok(
        four.duration >= 250 &&
          four.duration <= HAND.time.shapeMaxMs * h.tempo + 1e-6,
        `${w}x${height}: ${four.duration} ms`,
      );
      // About what the same box takes in one stroke.
      assert.ok(
        four.duration < one.duration * 1.25 &&
          four.duration > one.duration * 0.75,
        `${w}x${height}: ${four.duration} against ${one.duration}`,
      );
      // A long side takes longer than a short one, but far less than in
      // proportion.
      const time = (k: number) => {
        const points = four.strokes[k].points;
        return points[points.length - 1].t - points[0].t;
      };
      if (w > height * 2) {
        assert.ok(time(0) > time(1));
        assert.ok(time(0) < time(1) * (w / height) * 0.8);
      }
      const bracket = strokePlan(
        "bracket",
        ideal,
        { ...h, boxStrokes: 4 },
        "m",
      );
      assert.equal(bracket.strokes.length, 3);
      assert.ok(bracket.duration <= HAND.time.shapeMaxMs * h.tempo + 1e-6);
    }
  }
});

test("a box round a line of text is not a turned rectangle", () => {
  const between: number[] = [];
  const square: number[] = [];
  const heading = (stroke: HandStroke) => {
    const a = stroke.points[0];
    const z = stroke.points[stroke.points.length - 1];
    return (Math.atan2(z.y - a.y, z.x - a.x) * 180) / Math.PI;
  };
  for (const seed of SEEDS.slice(0, 120)) {
    for (const w of [60, 150, 300]) {
      const made = strokePlan(
        "box",
        { x: 0, y: 0, w, h: 38 },
        withHabits({ boxStrokes: 4 }),
        seed,
      );
      // Drawn top, left, bottom, right.
      const [top, left, bottom] = made.strokes.map(heading);
      between.push(Math.abs(top - bottom));
      square.push(Math.abs(Math.abs(left - top) - 90));
      // Still a box round its target: every corner within a few pixels.
      for (const stroke of made.strokes)
        for (const p of stroke.points)
          assert.ok(
            p.x > -8 && p.x < w + 8 && p.y > -8 && p.y < 46,
            `${seed}: ${p.x},${p.y}`,
          );
    }
  }
  // Opposite sides are visibly not parallel and corners not square (they
  // were 0.2 degrees apart when the scatter was a share of the short side).
  assert.ok(median(between) > 0.25, `sides ${median(between)} degrees`);
  assert.ok(median(square) > 0.6, `corners ${median(square)} degrees`);
});

test("a stroke with corners is a bell-shaped movement along every side", () => {
  const hands = Array.from({ length: 20 }, (_, i) => createHand(`side-${i}`));
  for (const h of hands) {
    const points = strokePlan(
      "box",
      { x: 0, y: 0, w: 300, h: 38 },
      { ...h, boxStrokes: 1, circleDirection: "clockwise" },
      "m",
    ).strokes[0].points;
    const speeds = speedsOf(points);
    const top = Math.max(...speeds);
    const middle = speeds.slice(
      Math.floor(speeds.length * 0.1),
      Math.floor(speeds.length * 0.9),
    );
    // No flat stretch at top speed (it was 43% of the stroke).
    const flat = middle.filter((v) => v > top * 0.97).length / middle.length;
    assert.ok(flat < 0.15, `${flat} of the stroke at top speed`);
    // The short side never gets up to the speed of the long ones.
    const short = speeds.filter(
      (_, i) => points[i].x > 285 && points[i].y > 8 && points[i].y < 30,
    );
    assert.ok(short.length > 0);
    assert.ok(Math.max(...short) < top * 0.5, `${Math.max(...short) / top}`);
    // Along the long top side the pen speeds up and then slows down.
    const along = speeds.filter(
      (_, i) => points[i].y < 6 && points[i].x > 20 && points[i].x < 280,
    );
    const peak = along.indexOf(Math.max(...along));
    assert.ok(peak > along.length * 0.2 && peak < along.length * 0.8);
    assert.ok(along[0] < along[peak] * 0.8);
    assert.ok(along[along.length - 1] < along[peak] * 0.8);
  }
});

test("a bracket is drawn by the hand: tilted, uneven, never twice the same", () => {
  const ideal = [
    { x: 10, y: 0 },
    { x: 3, y: 0 },
    { x: 3, y: 66 },
    { x: 10, y: 66 },
  ];
  const upright: number[] = [];
  const level: number[] = [];
  const apart: number[] = [];
  const ends = (stroke: HandStroke) =>
    [stroke.points[0], stroke.points[stroke.points.length - 1]] as const;
  for (let i = 0; i < 30; i++) {
    const h = { ...createHand(`bracket-${i}`), boxStrokes: 4 as const };
    const plans = SEEDS.slice(0, 6).map((seed) =>
      strokePlan("bracket", ideal, h, seed),
    );
    for (const made of plans) {
      assert.equal(made.strokes.length, 3);
      const [a, z] = ends(made.strokes[1]);
      upright.push(
        (Math.abs(Math.atan2(z.x - a.x, z.y - a.y)) * 180) / Math.PI,
      );
      const [b, y] = ends(made.strokes[0]);
      const lean = (Math.abs(Math.atan2(y.y - b.y, y.x - b.x)) * 180) / Math.PI;
      level.push(Math.min(lean, 180 - lean));
      // It stays the bracket it was asked for, within a few pixels.
      for (const stroke of made.strokes)
        for (const p of stroke.points)
          assert.ok(p.x > -6 && p.x < 18 && p.y > -6 && p.y < 72);
    }
    for (let m = 0; m < plans.length; m++)
      for (let n = m + 1; n < plans.length; n++) {
        const [a1, z1] = ends(plans[m].strokes[1]);
        const [a2, z2] = ends(plans[n].strokes[1]);
        apart.push(
          Math.max(
            Math.hypot(a1.x - a2.x, a1.y - a2.y),
            Math.hypot(z1.x - z2.x, z1.y - z2.y),
          ),
        );
      }
  }
  // It was 0.13 degrees off upright and the same to 0.1 px every time.
  assert.ok(median(upright) > 0.5, `spine ${median(upright)} degrees`);
  assert.ok(median(level) > 1, `arms ${median(level)} degrees`);
  assert.ok(median(apart) > 0.5, `repeats ${median(apart)} px apart`);
  // In one stroke it is the same deformed bracket.
  const one = strokePlan(
    "bracket",
    ideal,
    withHabits({ boxStrokes: 1 }),
    "m",
  ).strokes;
  assert.equal(one.length, 1);
  // Seeded: the same mark draws the same bracket.
  assert.deepEqual(
    strokePlan("bracket", ideal, hand, "m"),
    strokePlan("bracket", ideal, hand, "m"),
  );
});

test("a box drawn from a sampled outline finds its four corners", () => {
  const points: { x: number; y: number }[] = [];
  const corners = [
    [0, 0],
    [120, 0],
    [120, 60],
    [0, 60],
  ];
  corners.forEach(([x, y], i) => {
    const [nx, ny] = corners[(i + 1) % 4];
    for (let k = 0; k < 10; k++) {
      points.push({ x: x + ((nx - x) * k) / 10, y: y + ((ny - y) * k) / 10 });
    }
  });
  const made = strokePlan(
    "box",
    { points, closed: true },
    withHabits({ boxStrokes: 4 }),
    "m",
  );
  assert.equal(made.strokes.length, 4);
});

test("an arrow is a shaft and two short quick strokes that do not mirror", () => {
  const [low, high] = HAND.time.penUpMs;
  const lengthOf = (stroke: HandStroke) => {
    const a = stroke.points[0];
    const z = stroke.points[stroke.points.length - 1];
    return Math.hypot(z.x - a.x, z.y - a.y);
  };
  for (const seed of SEEDS.slice(0, 100)) {
    const h = createHand(seed);
    const made = strokePlan(
      "arrow",
      [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
      ],
      h,
      seed,
    );
    assert.equal(made.strokes.length, 3);
    const [shaft, one, two] = made.strokes;
    const tip = shaft.points[shaft.points.length - 1];
    assert.ok(Math.abs(tip.x - 200) < 5 && Math.abs(tip.y) < 5);
    const angles: number[] = [];
    for (const barb of [one, two]) {
      assert.ok(
        lengthOf(barb) >= 6 && lengthOf(barb) <= 20,
        `barb ${lengthOf(barb)}`,
      );
      const duration = barb.points[barb.points.length - 1].t - barb.points[0].t;
      assert.ok(duration < 220, `barb takes ${duration}`);
      // One end at the tip (which end depends on the hand), the other behind it.
      const ends = [barb.points[0], barb.points[barb.points.length - 1]];
      const atTip = h.arrowHeadFromTip ? ends[0] : ends[1];
      const away = h.arrowHeadFromTip ? ends[1] : ends[0];
      assert.ok(Math.hypot(atTip.x - tip.x, atTip.y - tip.y) < 3.5);
      assert.ok(away.x < tip.x - 3);
      angles.push(Math.atan2(away.y - atTip.y, tip.x - away.x));
    }
    // One barb each side of the shaft, at different angles.
    assert.ok(Math.sign(angles[0]) !== Math.sign(angles[1]), seed);
    assert.ok(Math.abs(Math.abs(angles[0]) - Math.abs(angles[1])) > 1e-4, seed);
    for (const [before, after] of [
      [shaft, one],
      [one, two],
    ]) {
      const gap = after.points[0].t - before.points[before.points.length - 1].t;
      assert.ok(gap >= low && gap <= high);
    }
  }
  // A leader is the line alone.
  const leader = strokePlan(
    "label-leader",
    { x1: 0, y1: 0, x2: 80, y2: 30 },
    hand,
    "m",
  );
  assert.equal(leader.strokes.length, 1);
});

test("a bent arrow's head follows the end of its shaft", () => {
  const made = strokePlan(
    "arrow",
    [
      { x: 0, y: 100 },
      { x: 20, y: 30 },
      { x: 100, y: 0 },
    ],
    withHabits({ arrowHeadFromTip: true }),
    "m",
  );
  assert.equal(made.strokes.length, 3);
  // The shaft arrives heading right and a little up, so both barbs trail left.
  for (const barb of made.strokes.slice(1)) {
    const end = barb.points[barb.points.length - 1];
    assert.ok(end.x < barb.points[0].x - 3);
  }
});

test("a wrapped underline is one stroke per line with the pen lifted between", () => {
  const made = strokePlan(
    "underline",
    [
      { x1: 100, y1: 20, x2: 300, y2: 20 },
      { x1: 0, y1: 44, x2: 180, y2: 44 },
    ],
    hand,
    "m",
  );
  assert.equal(made.strokes.length, 2);
  const [first, second] = made.strokes;
  const gap = second.points[0].t - first.points[first.points.length - 1].t;
  assert.ok(gap >= HAND.time.penUpMs[0] && gap <= HAND.time.penUpMs[1]);
  assert.ok(Math.abs(second.points[0].y - 44) < 5);
  // The two lines do not bow the same way by construction: own random streams.
  assert.notDeepEqual(
    sideways(first.points).slice(0, 10),
    sideways(second.points).slice(0, 10),
  );
});

test("lines are drawn from the left whichever way they were given", () => {
  const made = strokePlan(
    "underline",
    { x1: 200, y1: 0, x2: 0, y2: 0 },
    hand,
    "m",
  );
  const points = made.strokes[0].points;
  assert.ok(points[0].x < points[points.length - 1].x);
  // An arrow keeps its direction: tail to tip.
  const arrow = strokePlan(
    "arrow",
    { x1: 200, y1: 0, x2: 0, y2: 0 },
    hand,
    "m",
  );
  const shaft = arrow.strokes[0].points;
  assert.ok(shaft[0].x > shaft[shaft.length - 1].x);
});

test("an underline from a box runs along its bottom, a strike through its middle", () => {
  const box = { x: 10, y: 20, w: 100, h: 20 };
  const y = (kind: MarkKind) =>
    median(strokePlan(kind, box, hand, "m").strokes[0].points.map((p) => p.y));
  assert.ok(Math.abs(y("underline") - 40) < 4);
  assert.ok(Math.abs(y("strike") - 30) < 4);
  assert.ok(Math.abs(y("highlight") - 30) < 4);
});

test("a bracket stands on the asked side of its box", () => {
  const box = { x: 100, y: 0, w: 50, h: 80 };
  for (const strokes of [1, 4] as const) {
    const h = withHabits({ boxStrokes: strokes });
    const xs = (side: "left" | "right") =>
      strokePlan("bracket", box, h, "m", { side }).strokes.flatMap((s) =>
        s.points.map((p) => p.x),
      );
    assert.ok(Math.max(...xs("left")) < 125 && Math.min(...xs("left")) < 104);
    assert.ok(Math.min(...xs("right")) > 125 && Math.max(...xs("right")) > 146);
    assert.equal(
      strokePlan("bracket", box, h, "m").strokes.length,
      strokes === 1 ? 1 : 3,
    );
  }
});

// ---------------------------------------------------------------------------
// Ink
// ---------------------------------------------------------------------------

test("the pen presses harder where it is slow", () => {
  // The hand's own pressure pattern is taken out, to see the speed's share.
  const stroke = strokePlan(
    "circle",
    { cx: 0, cy: 0, rx: 120, ry: 40 },
    withHabits({ pressure: { ...hand.pressure, swings: [] } }),
    "m",
  ).strokes[0];
  const speeds = speedsOf(stroke.points);
  const fast = Math.max(...speeds);
  const pressed = stroke.points.slice(1);
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const slowPressure = mean(
    pressed.filter((_, i) => speeds[i] < fast * 0.4).map((p) => p.pressure),
  );
  const fastPressure = mean(
    pressed.filter((_, i) => speeds[i] > fast * 0.8).map((p) => p.pressure),
  );
  assert.ok(
    slowPressure > fastPressure + 0.03,
    `${slowPressure} vs ${fastPressure}`,
  );
});

test("pressure follows the hand's own slow pattern more than the pen's speed", () => {
  const hands = Array.from({ length: 60 }, (_, i) => createHand(`press-${i}`));
  const correlations: number[] = [];
  const swings: number[] = [];
  for (const h of hands) {
    const points = underline(300, "m", h).strokes[0].points;
    const speeds = speedsOf(points);
    const pressures = points.slice(1).map((p) => p.pressure);
    const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
    const ms = mean(speeds);
    const mp = mean(pressures);
    const cov = speeds.reduce(
      (sum, v, i) => sum + (v - ms) * (pressures[i] - mp),
      0,
    );
    const spread = Math.sqrt(
      speeds.reduce((sum, v) => sum + (v - ms) ** 2, 0) *
        pressures.reduce((sum, v) => sum + (v - mp) ** 2, 0),
    );
    correlations.push(cov / spread);
    // The middle of the stroke, where the speed is nearly flat: the width
    // still changes there, by the hand's pattern.
    const middle = pressures.slice(
      Math.floor(pressures.length * 0.3),
      Math.floor(pressures.length * 0.7),
    );
    swings.push(Math.max(...middle) - Math.min(...middle));
  }
  // Speed explains a minority of the variance (it was -0.98 when pressure was
  // a function of speed alone; measured hands show about -0.2).
  const strength = median(correlations.map((c) => c * c));
  assert.ok(strength < 0.5, `median r squared ${strength}`);
  assert.ok(median(swings) > 0.05, `median swing ${median(swings)}`);
  // The pattern belongs to the hand: two marks of one hand are far more
  // alike than the marks of two hands.
  const profile = (h: typeof hand, seed: string) =>
    strokePlan(
      "underline",
      { x1: 0, y1: 0, x2: 300, y2: 0 },
      { ...h, tempo: 1 },
      seed,
    ).strokes[0].points.map((p) => p.pressure);
  const apart = (a: number[], b: number[]) => {
    const n = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
    return sum / n;
  };
  const own = median(
    hands.map((h) => apart(profile(h, "one"), profile(h, "two"))),
  );
  const others = median(
    hands
      .slice(1)
      .map((h, i) => apart(profile(h, "one"), profile(hands[i], "one"))),
  );
  assert.ok(own < others * 0.7, `${own} within a hand, ${others} between`);
  // A short stroke keeps a far more even pressure than a long one. (The
  // pattern alone: no lean, nothing from the speed.)
  const patternOnly = withHabits({
    pressure: { ...hand.pressure, lean: 0, speedGain: 0 },
  });
  const swing = (length: number) => {
    const all = underline(length, "m", patternOnly).strokes[0].points.map(
      (p) => p.pressure,
    );
    return Math.max(...all) - Math.min(...all);
  };
  assert.ok(swing(30) < swing(300) * 0.4, `${swing(30)} vs ${swing(300)}`);
});

test("a pen line has its width in the middle and tapers to a point at both ends", () => {
  const stroke = underline(300, "m").strokes[0];
  const polygon = outlinePolygonAt(stroke, Infinity);
  // Thickness across the stroke near a given x: spread of outline points there.
  const thickness = (x: number, reach: number) => {
    const ys = polygon
      .filter(([px]) => Math.abs(px - x) < reach)
      .map(([, py]) => py);
    assert.ok(ys.length > 0, `no outline near ${x}`);
    return Math.max(...ys) - Math.min(...ys);
  };
  const start = stroke.points[0].x;
  const end = stroke.points[stroke.points.length - 1].x;
  const middle = thickness((start + end) / 2, 8);
  assert.ok(
    middle > stroke.width * 0.6 && middle < stroke.width * 1.6,
    `middle ${middle}`,
  );
  assert.ok(thickness(start, 1.5) < stroke.width * 0.4, "the start tapers");
  assert.ok(thickness(end, 1.5) < stroke.width * 0.4, "the end tapers");
});

test("a highlight is a wide, steady band with flat ends", () => {
  const made = strokePlan(
    "highlight",
    { x: 0, y: 0, w: 200, h: 24 },
    hand,
    "m",
  );
  assert.equal(made.strokes.length, 1);
  const stroke = made.strokes[0];
  assert.equal(stroke.style, "marker");
  assert.equal(stroke.width, 24);
  assert.equal(
    strokePlan("highlight", { x: 0, y: 0, w: 200, h: 24 }, hand, "m", {
      strokeWidth: 30,
    }).strokes[0].width,
    30,
  );
  const polygon = outlinePolygonAt(stroke, Infinity);
  const n = stroke.points.length;
  assert.equal(polygon.length, 2 * n);
  // Width across the band at each pen point: far steadier than a pen line.
  const widths = stroke.points.map((_, i) => {
    const [ax, ay] = polygon[i];
    const [bx, by] = polygon[2 * n - 1 - i];
    return Math.hypot(ax - bx, ay - by);
  });
  assert.ok(Math.max(...widths) / Math.min(...widths) < 1.1);
  assert.ok(Math.abs(median(widths) - 24) < 1.5);
  // Flat ends: the path is straight edges only.
  const path = fullOutline(stroke);
  assertDrawable(path, "highlight");
  assert.ok(!path.includes("Q"));
  assert.ok(HAND.marker.opacity > 0 && HAND.marker.opacity < 1);
});

// ---------------------------------------------------------------------------
// Progressive reveal
// ---------------------------------------------------------------------------

test("more time never removes ink", () => {
  for (const [kind, ideal] of EVERY_KIND) {
    const made = plan(kind, ideal, "m");
    for (const stroke of made.strokes) {
      const first = stroke.points[0].t;
      const last = stroke.points[stroke.points.length - 1].t;
      assert.equal(
        outlineAt(stroke, first - 1),
        "",
        `${kind}: ink before the pen is down`,
      );
      let before = 0;
      const steps = 60;
      for (let k = 0; k <= steps; k++) {
        const t = first + ((last - first) * k) / steps;
        const polygon = outlinePolygonAt(stroke, t);
        assertDrawable(outlineAt(stroke, t), `${kind} at ${t}`);
        // The inked area grows (a hair of slack for the outline's own smoothing).
        const now = area(polygon);
        assert.ok(
          now >= before * 0.985 - 0.5,
          `${kind}: area ${before} then ${now} at step ${k}`,
        );
        before = Math.max(before, now);
        // Everything the pen has passed is still under ink.
        for (const p of stroke.points) {
          if (p.t > t) break;
          const reach = Math.min(
            ...polygon.map(([x, y]) => Math.hypot(x - p.x, y - p.y)),
          );
          assert.ok(
            reach <= stroke.width * 1.5 + 1,
            `${kind}: bare path at ${p.t} by ${t}`,
          );
        }
      }
      assert.equal(outlineAt(stroke, last), fullOutline(stroke));
      assert.equal(outlineAt(stroke, last + 5000), fullOutline(stroke));
    }
  }
});

test("a mark's outlines line up with its strokes at any moment", () => {
  const made = plan("arrow", EVERY_KIND[6][1], "m");
  assert.deepEqual(planOutlinesAt(made, -1), ["", "", ""]);
  const during = planOutlinesAt(made, made.strokes[1].points[0].t + 1);
  assert.ok(during[0] && during[1] && during[2] === "");
  assert.deepEqual(
    planOutlinesAt(made, made.duration),
    made.strokes.map(fullOutline),
  );
});

// ---------------------------------------------------------------------------
// Degenerate inputs
// ---------------------------------------------------------------------------

test("degenerate ideals still give drawable strokes", () => {
  const point = { x: 30, y: 40 };
  const cases: [MarkKind, unknown][] = [
    ["underline", { x1: 30, y1: 40, x2: 30, y2: 40 }],
    ["underline", [point]],
    ["underline", [point, point]],
    ["underline", [point, { x: 31, y: 40 }]],
    ["strike", { x: 30, y: 40, w: 0, h: 0 }],
    ["highlight", { x1: 30, y1: 40, x2: 30, y2: 40 }],
    ["highlight", { x: 30, y: 40, w: 0, h: 10 }],
    ["circle", { cx: 30, cy: 40, rx: 0, ry: 0 }],
    ["circle", { cx: 30, cy: 40, rx: 20, ry: 0 }],
    ["circle", [point]],
    ["box", { x: 30, y: 40, w: 0, h: 0 }],
    ["box", { x: 30, y: 40, w: 50, h: 0 }],
    ["bracket", { x: 30, y: 40, w: 0, h: 0 }],
    ["bracket", [point, { x: 30, y: 90 }]],
    ["arrow", [point, point]],
    ["arrow", [point, { x: 32, y: 40 }]],
    ["label-leader", [point]],
  ];
  for (const strokes of [1, 4] as const) {
    for (const [kind, ideal] of cases) {
      const made = plan(kind, ideal, "m", withHabits({ boxStrokes: strokes }));
      const what = `${kind} ${JSON.stringify(ideal)}`;
      assert.ok(made.strokes.length >= 1, what);
      assert.ok(Number.isFinite(made.duration) && made.duration > 0, what);
      for (const stroke of made.strokes) {
        for (const p of stroke.points) {
          assert.ok([p.x, p.y, p.t, p.pressure].every(Number.isFinite), what);
        }
        assertDrawable(fullOutline(stroke), what);
        assertDrawable(outlineAt(stroke, stroke.points[0].t), what);
        assertDrawable(
          outlineAt(stroke, (stroke.points[0].t + stroke.points[1].t) / 2),
          what,
        );
      }
    }
  }
});

test("nothing drawable gives an empty plan, not a broken one", () => {
  for (const ideal of [
    [],
    [{ x: NaN, y: 1 }],
    { cx: NaN, cy: 0, rx: 1, ry: 1 },
    null,
    "x",
    {},
  ]) {
    for (const [kind] of EVERY_KIND) {
      assert.deepEqual(plan(kind, ideal, "m"), { strokes: [], duration: 0 });
    }
  }
  // Bad points inside a good path are skipped.
  const made = plan(
    "underline",
    [
      { x: 0, y: 0 },
      { x: NaN, y: 3 },
      { x: 100, y: 0 },
    ],
    "m",
  );
  assert.equal(made.strokes.length, 1);
  // Bad options fall back to the defaults.
  const odd = strokePlan(
    "underline",
    { x1: 0, y1: 0, x2: 100, y2: 0 },
    hand,
    "m",
    {
      scale: NaN,
      strokeWidth: -2,
    },
  );
  assert.equal(odd.strokes[0].width, HAND.pen.width);
});

test("hand-built strokes outline without NaN: two points, one point, bad data", () => {
  const at = (x: number, y: number, t: number): PenPoint => ({
    x,
    y,
    t,
    pressure: 0.5,
  });
  for (const style of ["pen", "marker"] as const) {
    const stroke = (points: PenPoint[], width = 3): HandStroke => ({
      points,
      width,
      style,
    });
    assertDrawable(
      fullOutline(stroke([at(0, 0, 0), at(40, 5, 100)])),
      `${style} two points`,
    );
    assertDrawable(
      outlineAt(stroke([at(0, 0, 0), at(40, 5, 100)]), 50),
      `${style} halfway`,
    );
    assertDrawable(
      fullOutline(stroke([at(5, 5, 0), at(5, 5, 100)])),
      `${style} zero length`,
    );
    assertDrawable(fullOutline(stroke([at(5, 5, 0)])), `${style} one point`);
    assertDrawable(
      fullOutline(stroke([at(0, 0, 0), at(40, 5, 100)], NaN)),
      `${style} no width`,
    );
    assertDrawable(
      outlineAt(stroke([at(0, 0, 0), at(40, 5, 100)]), NaN),
      `${style} no time`,
    );
    assertDrawable(
      fullOutline(
        stroke([
          at(0, 0, 0),
          { x: NaN, y: 2, t: 10, pressure: 0.5 },
          { x: 20, y: 2, t: NaN, pressure: NaN },
          at(40, 5, 100),
        ]),
      ),
      `${style} bad points`,
    );
    assert.equal(fullOutline(stroke([])), "");
    assert.equal(
      fullOutline(stroke([{ x: NaN, y: NaN, t: 0, pressure: 0 }])),
      "",
    );
  }
});

// ---------------------------------------------------------------------------
// penPlan: strokes the caller has shaped (handwriting)
// ---------------------------------------------------------------------------

test("penPlan walks each given stroke over its own duration, in order", async () => {
  const { penPlan } = await import("../src/hand/stroke");
  const plan = penPlan(
    [
      {
        points: [
          { x: 0, y: 0 },
          { x: 30, y: 0 },
        ],
        duration: 200,
      },
      {
        points: [
          { x: 0, y: 10 },
          { x: 15, y: 20 },
          { x: 30, y: 10 },
        ],
        duration: 300,
        penUp: 70,
      },
      {
        points: [
          { x: 40, y: 0 },
          { x: 40, y: 30 },
        ],
        duration: 150,
        penUp: 40,
      },
    ],
    hand,
    "pen-plan-order",
  );
  assert.equal(plan.strokes.length, 3);
  const first = (s: HandStroke) => s.points[0].t;
  const last = (s: HandStroke) => s.points[s.points.length - 1].t;
  for (const stroke of plan.strokes) {
    for (let k = 1; k < stroke.points.length; k++)
      assert.ok(
        stroke.points[k].t >= stroke.points[k - 1].t,
        "time runs forward",
      );
    assert.ok(last(stroke) > first(stroke));
    for (const p of stroke.points)
      assert.ok(p.pressure >= 0 && p.pressure <= 1);
  }
  assert.equal(first(plan.strokes[0]), 0, "no wait asked: ink from the start");
  assert.ok(Math.abs(last(plan.strokes[0]) - 200) < 1e-6);
  assert.ok(
    Math.abs(first(plan.strokes[1]) - (200 + 70)) < 1e-6,
    "the given pen-up",
  );
  assert.ok(Math.abs(last(plan.strokes[1]) - (200 + 70 + 300)) < 1e-6);
  assert.ok(Math.abs(first(plan.strokes[2]) - (570 + 40)) < 1e-6);
  assert.ok(Math.abs(plan.duration - (570 + 40 + 150)) < 1e-6);
  // The caller's shape is the shape: the ends are where they were given.
  const end = plan.strokes[2].points[plan.strokes[2].points.length - 1];
  assert.ok(Math.hypot(end.x - 40, end.y - 30) < 1e-6);
  assert.ok(
    Math.hypot(plan.strokes[2].points[0].x - 40, plan.strokes[2].points[0].y) <
      1e-6,
  );
});

test("penPlan treats a pen-up before the first stroke as a wait", async () => {
  const { penPlan } = await import("../src/hand/stroke");
  const plan = penPlan(
    [
      {
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
        ],
        duration: 100,
        penUp: 250,
      },
      {
        points: [
          { x: 0, y: 5 },
          { x: 20, y: 5 },
        ],
        duration: 100,
        penUp: 30,
      },
    ],
    hand,
    "pen-plan-wait",
  );
  assert.ok(Math.abs(plan.strokes[0].points[0].t - 250) < 1e-6);
  assert.ok(Math.abs(plan.strokes[1].points[0].t - 380) < 1e-6);
  assert.ok(Math.abs(plan.duration - 480) < 1e-6);
});

test("penPlan draws a one-point path as a dot with real ink", async () => {
  const { penPlan } = await import("../src/hand/stroke");
  for (const points of [
    [{ x: 5, y: 7 }],
    [
      { x: 5, y: 7 },
      { x: 5, y: 7 },
    ],
  ]) {
    const plan = penPlan([{ points, duration: 80 }], hand, "pen-plan-dot", {
      strokeWidth: 2,
    });
    assert.equal(plan.strokes.length, 1);
    const [dot] = plan.strokes;
    assert.ok(dot.points.length >= 2);
    for (const p of dot.points) {
      assert.equal(p.x, 5);
      assert.equal(p.y, 7);
    }
    assert.ok(Math.abs(plan.duration - 80) < 1e-6);
    const polygon = outlinePolygonAt(dot, Infinity);
    assert.ok(polygon.length >= 3);
    const xs = polygon.map(([x]) => x);
    assert.ok(Math.max(...xs) - Math.min(...xs) > 0.5, "the dot has width");
    assert.ok(fullOutline(dot).length > 0);
  }
});

test("penPlan skips non-finite points and leaves out paths with none", async () => {
  const { penPlan } = await import("../src/hand/stroke");
  const plan = penPlan(
    [
      {
        points: [
          { x: Number.NaN, y: 0 },
          { x: Infinity, y: 2 },
        ],
        duration: 100,
      },
      {
        points: [
          { x: 0, y: 0 },
          { x: Number.NaN, y: 3 },
          { x: 10, y: -Infinity },
          { x: 20, y: 0 },
        ],
        duration: 120,
      },
    ],
    hand,
    "pen-plan-finite",
  );
  assert.equal(plan.strokes.length, 1, "the all-bad path is left out");
  for (const p of plan.strokes[0].points) {
    assert.ok(
      Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t),
    );
    assert.ok(Math.abs(p.y) < 1e-6, "only the good points shape it");
  }
  assert.ok(Math.abs(plan.strokes[0].points[0].t) < 1e-6);
  assert.ok(Math.abs(plan.duration - 120) < 1e-6);
  assert.deepEqual(penPlan([], hand, "none"), { strokes: [], duration: 0 });
});

test("penPlan is deterministic for a seed, uses the given width, and a bad duration still takes time", async () => {
  const { penPlan } = await import("../src/hand/stroke");
  const paths = [
    {
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
        { x: 20, y: 0 },
      ],
      duration: 200,
    },
    {
      points: [
        { x: 0, y: 20 },
        { x: 20, y: 20 },
      ],
      duration: Number.NaN,
      penUp: 30,
    },
  ];
  const a = penPlan(paths, hand, "same", { strokeWidth: 1.7 });
  assert.deepEqual(a, penPlan(paths, hand, "same", { strokeWidth: 1.7 }));
  assert.ok(a.strokes.every((s) => s.width === 1.7 && s.style === "pen"));
  const second = a.strokes[1];
  assert.ok(
    second.points[second.points.length - 1].t - second.points[0].t >=
      HAND.time.minStrokeMs - 1e-6,
  );
});

test("a short stroke (an accent, a dash) keeps its width", () => {
  const h = createHand("short-strokes");
  const area = (p: [number, number][]) => {
    let a = 0;
    for (let i = 0; i < p.length; i++) {
      const [x1, y1] = p[i];
      const [x2, y2] = p[(i + 1) % p.length];
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a / 2);
  };
  for (const [len, w] of [
    [2, 1],
    [3, 1.65],
    [4, 3.3],
    [6, 7.8],
    [2, 7.8],
  ] as const) {
    const plan = penPlan(
      [
        {
          points: [
            { x: 10, y: 10 },
            { x: 10 + len, y: 10 },
          ],
          duration: 60,
        },
      ],
      h,
      "short",
      { strokeWidth: w },
    );
    const polygon = outlinePolygonAt(plan.strokes[0], Infinity);
    assert.ok(
      area(polygon) > 0.3 * len * w,
      `${len} long, ${w} wide: area ${area(polygon)}`,
    );
    // It stays where it was drawn.
    for (const [x, y] of polygon) {
      assert.ok(x > 10 - w && x < 10 + len + w);
      assert.ok(Math.abs(y - 10) < w);
    }
  }
});
