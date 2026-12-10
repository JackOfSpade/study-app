/** From the shape a mark should have to the path a hand would actually draw: the
 * ideal outline is bent a little (slowly, never point by point), then walked by a
 * pen whose speed follows how people move.
 *
 * Why it is built this way, from the research the model was agreed from:
 * - Real pen tremor is far below a pixel at this size, and visible fast wobble
 *   reads as machine-made or laboured. So every deviation here is a few smooth
 *   components along the whole stroke; no point is ever nudged on its own.
 * - People miss more when they move further and faster, so every deviation is a
 *   share of the stroke's length, multiplied up for fast strokes.
 * - A straight stroke starts and stops at rest with a bell-shaped speed (minimum
 *   jerk); along a curve the pen slows where the curve is tight (the one-third
 *   power law). The speed profile is the strongest tell of a generated stroke,
 *   so the timing is part of the shape, not decoration.
 *
 * Pure functions of their inputs: the same ideal, hand, seed and options give the
 * same plan, so a mark redraws identically on resize and replay. */
import {
  HAND,
  bell,
  between,
  markSeed,
  subRng,
  type Hand,
  type Rng,
} from "./hand";

export interface Point {
  x: number;
  y: number;
}

/** The marks the hand can draw. A label's text is not drawn here; `label-leader`
 * is the short line from a label to what it names. */
export type MarkKind =
  | "circle"
  | "box"
  | "underline"
  | "highlight"
  | "strike"
  | "bracket"
  | "arrow"
  | "label-leader";

/** One ideal shape, told apart by its fields so the measuring code's own objects
 * (`Rect`, `Segment`, `EllipseShape`, `BoxShape`, `Outline`) can be passed as they
 * are, extra fields and all, without this module importing them:
 * - a list of points: an open path;
 * - `{ points, closed }`: a path, closed back to its first point when `closed`;
 * - `{ x1, y1, x2, y2 }`: a straight segment;
 * - `{ cx, cy, rx, ry }`: an ellipse;
 * - `{ x, y, w, h }`: a rectangle by its top-left corner. */
export type IdealShape =
  | ReadonlyArray<Point>
  | { readonly points: ReadonlyArray<Point>; readonly closed?: boolean }
  | {
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }
  | {
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
    }
  | {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
    };

/** One shape, or several drawn one after another with the pen lifted between
 * them (an underline or highlight that wraps over lines of text). A list of
 * points is always one open path, never several shapes. */
export type Ideal =
  IdealShape | ReadonlyArray<Exclude<IdealShape, ReadonlyArray<Point>>>;

export interface StrokeOptions {
  /** Line width in pixels; for a highlight, the height of the band. Defaults to
   * the hand table's pen or marker width, times `scale`. For a highlight given
   * as a rectangle the band is as tall as the rectangle unless this is set. */
  strokeWidth?: number;
  /** How large a pixel-valued constant should be drawn (1 at normal size). */
  scale?: number;
  /** For a bracket given as a rectangle: which side of it the bracket stands on. */
  side?: "left" | "right" | "top" | "bottom";
}

/** One moment of the pen on the page. */
export interface PenPoint {
  x: number;
  y: number;
  /** Milliseconds since the mark began. */
  t: number;
  /** 0 to 1: higher where the pen is slow, which draws thicker. */
  pressure: number;
}

/** One stretch of ink drawn without lifting the pen. */
export interface HandStroke {
  points: PenPoint[];
  /** Line width in pixels (for a marker, the width of the band). */
  width: number;
  /** A pen line of varying width, or a highlighter's flat band. */
  style: "pen" | "marker";
  /** "round" for a pen held to write words: an even width and round, barely
   * tapered ends (`HAND.write`), so small letters stay legible. Left out for
   * a drawn mark, which tapers as `HAND.pen` says. */
  tip?: "round";
}

export interface StrokePlan {
  strokes: HandStroke[];
  /** Milliseconds from the first pen-down to the last pen-up. */
  duration: number;
}

// ---------------------------------------------------------------------------
// Small vector helpers
// ---------------------------------------------------------------------------

const finite = (...values: number[]) => values.every(Number.isFinite);
const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const mix = (a: Point, b: Point, f: number): Point => ({
  x: a.x + (b.x - a.x) * f,
  y: a.y + (b.y - a.y) * f,
});
/** Turn `p` about `centre`; a positive angle is counter-clockwise on screen
 * (where y grows downward). */
const rotate = (p: Point, centre: Point, angle: number): Point => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = p.x - centre.x;
  const dy = p.y - centre.y;
  return { x: centre.x + dx * c + dy * s, y: centre.y - dx * s + dy * c };
};

/** Position fraction of a minimum-jerk movement at time fraction `tau` (Flash
 * and Hogan 1985): starts and stops at rest, bell-shaped speed peaking at 1.875
 * times the average. */
export function minimumJerk(tau: number): number {
  const t = clamp(tau, 0, 1);
  return t * t * t * (10 - 15 * t + 6 * t * t);
}

function pathLength(points: ReadonlyArray<Point>): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distance(points[i - 1], points[i]);
  }
  return total;
}

/** Running length at each point of a path. */
function runningLengths(points: ReadonlyArray<Point>): number[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]));
  }
  return lengths;
}

/** The point a given length along a path. `from` is where the previous lookup
 * ended, so walking a path forwards costs one pass. */
function pointAtLength(
  points: ReadonlyArray<Point>,
  lengths: ReadonlyArray<number>,
  length: number,
  cursor: { i: number },
): Point {
  const last = points.length - 1;
  if (length <= 0) return points[0];
  if (length >= lengths[last]) return points[last];
  let i = Math.min(cursor.i, last - 1);
  while (i > 0 && lengths[i] > length) i--;
  while (i < last - 1 && lengths[i + 1] < length) i++;
  cursor.i = i;
  const span = lengths[i + 1] - lengths[i];
  return span > 0
    ? mix(points[i], points[i + 1], (length - lengths[i]) / span)
    : points[i];
}

/** The same path as evenly spaced points about `step` apart, ends included. */
function resample(points: ReadonlyArray<Point>, step: number): Point[] {
  const lengths = runningLengths(points);
  const total = lengths[lengths.length - 1];
  if (!(total > 0)) return [points[0], points[points.length - 1]];
  const pieces = Math.max(1, Math.ceil(total / step));
  const cursor = { i: 0 };
  const out: Point[] = [];
  for (let k = 0; k <= pieces; k++) {
    out.push(pointAtLength(points, lengths, (total * k) / pieces, cursor));
  }
  return out;
}

/** Spacing of the working path: fine enough for a rounded corner to have several
 * points, coarse enough that a long stroke stays a few hundred points. */
const stepFor = (length: number) => clamp(length / 240, 0.75, 3);

// ---------------------------------------------------------------------------
// Reading the ideal shape
// ---------------------------------------------------------------------------

type Shape =
  | { type: "path"; points: Point[]; closed: boolean }
  | { type: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { type: "rect"; x: number; y: number; w: number; h: number };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Points with real coordinates, with repeats of the previous point dropped (a
 * repeated point has no direction, which would poison every angle after it). */
function cleanPoints(value: unknown): Point[] {
  if (!Array.isArray(value)) return [];
  const out: Point[] = [];
  for (const p of value as unknown[]) {
    if (!isRecord(p)) continue;
    const { x, y } = p;
    if (typeof x !== "number" || typeof y !== "number" || !finite(x, y)) {
      continue;
    }
    const previous = out[out.length - 1];
    if (previous && previous.x === x && previous.y === y) continue;
    out.push({ x, y });
  }
  return out;
}

function readShape(value: unknown): Shape | undefined {
  if (Array.isArray(value)) {
    const points = cleanPoints(value);
    return points.length ? { type: "path", points, closed: false } : undefined;
  }
  if (!isRecord(value)) return undefined;
  const n = (key: string) => {
    const v = value[key];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  if ("points" in value) {
    const points = cleanPoints(value.points);
    if (!points.length) return undefined;
    const closed = value.closed === true && points.length >= 3;
    // A closed path that repeats its first point at the end says the same thing twice.
    if (closed && distance(points[0], points[points.length - 1]) < 1e-9) {
      points.pop();
    }
    return { type: "path", points, closed };
  }
  const [x1, y1, x2, y2] = [n("x1"), n("y1"), n("x2"), n("y2")];
  if (
    x1 !== undefined &&
    y1 !== undefined &&
    x2 !== undefined &&
    y2 !== undefined
  ) {
    const points =
      x1 === x2 && y1 === y2
        ? [{ x: x1, y: y1 }]
        : [
            { x: x1, y: y1 },
            { x: x2, y: y2 },
          ];
    return { type: "path", points, closed: false };
  }
  const [cx, cy, rx, ry] = [n("cx"), n("cy"), n("rx"), n("ry")];
  if (
    cx !== undefined &&
    cy !== undefined &&
    rx !== undefined &&
    ry !== undefined
  ) {
    return { type: "ellipse", cx, cy, rx: Math.abs(rx), ry: Math.abs(ry) };
  }
  const [x, y, w, h] = [n("x"), n("y"), n("w"), n("h")];
  if (
    x !== undefined &&
    y !== undefined &&
    w !== undefined &&
    h !== undefined
  ) {
    // A rectangle given backwards is still that rectangle.
    return {
      type: "rect",
      x: Math.min(x, x + w),
      y: Math.min(y, y + h),
      w: Math.abs(w),
      h: Math.abs(h),
    };
  }
  return undefined;
}

/** The shapes of an ideal, in drawing order. A list whose first entry is a point
 * is one open path; any other list is several shapes. */
function readIdeal(ideal: unknown): Shape[] {
  if (Array.isArray(ideal)) {
    const first: unknown = ideal[0];
    const isPointList =
      isRecord(first) &&
      "x" in first &&
      "y" in first &&
      !("w" in first) &&
      !("points" in first);
    if (!isPointList) {
      return (ideal as unknown[]).flatMap((entry) => readShape(entry) ?? []);
    }
  }
  const shape = readShape(ideal);
  return shape ? [shape] : [];
}

function boundsOf(shape: Shape): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  if (shape.type === "rect") return shape;
  if (shape.type === "ellipse") {
    return {
      x: shape.cx - shape.rx,
      y: shape.cy - shape.ry,
      w: 2 * shape.rx,
      h: 2 * shape.ry,
    };
  }
  const xs = shape.points.map((p) => p.x);
  const ys = shape.points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Keep only the points where a path really turns, so a side sampled as many
 * points is one side again. */
function cornersOnly(points: ReadonlyArray<Point>, closed: boolean): Point[] {
  const n = points.length;
  if (n < 3) return [...points];
  const sharp = Math.cos((25 * Math.PI) / 180);
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(points[i]);
      continue;
    }
    const before = points[(i - 1 + n) % n];
    const after = points[(i + 1) % n];
    const a = distance(before, points[i]);
    const b = distance(points[i], after);
    const along =
      ((points[i].x - before.x) * (after.x - points[i].x) +
        (points[i].y - before.y) * (after.y - points[i].y)) /
      (a * b);
    if (along < sharp) out.push(points[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building one mark
// ---------------------------------------------------------------------------

interface Builder {
  readonly hand: Hand;
  readonly seed: number;
  readonly scale: number;
  readonly width: number;
  readonly style: "pen" | "marker";
  readonly tip?: "round";
  readonly strokes: HandStroke[];
  /** Milliseconds since the mark began: where the next stroke may start. */
  clock: number;
  /** Counts strokes, so each draws from its own random streams. */
  count: number;
}

/** A generator for one purpose of the stroke being built. */
const streamFor = (b: Builder, purpose: string): Rng =>
  subRng(b.seed, `${b.count}:${purpose}`);

/** How much rougher than the bare table a stroke of this length and duration is:
 * the hand's own steadiness, times more for a fast stroke and less for a slow one. */
function roughnessFor(b: Builder, length: number, duration: number): number {
  const speed = length / b.scale / Math.max(duration, 1);
  const [low, high] = HAND.time.speedRoughness;
  return (
    b.hand.roughness *
    clamp(Math.sqrt(speed / HAND.time.referenceSpeed), low, high)
  );
}

/** Duration of a stroke: the base for its kind at the reference length, scaled
 * by size to the power 0.25 (large marks are drawn faster, so they take only a
 * little longer), by the hand's tempo, and by a small per-mark variation. */
function durationFor(
  b: Builder,
  length: number,
  baseMs: number,
  corners = 0,
): number {
  const t = HAND.time;
  const size = length / (t.referenceLength * b.scale);
  const spread = between(
    streamFor(b, "duration"),
    1 - t.durationSpread,
    1 + t.durationSpread,
  );
  const slow = b.style === "marker" ? t.markerSlowdown : 1;
  return Math.max(
    t.minStrokeMs,
    (baseMs * Math.pow(size, t.sizeExponent) + t.cornerMs * corners) *
      b.hand.tempo *
      spread *
      slow,
  );
}

/** Push a path sideways by a slow wander: a sum of a few sine components along
 * its length, zero at both ends so the ends stay where they were put. `gain` at
 * each point is in pixels. Never per-point noise. */
function wander(path: Point[], offsetAt: (u: number) => number): Point[] {
  const n = path.length;
  if (n < 3) return path;
  const lengths = runningLengths(path);
  const total = lengths[n - 1];
  if (!(total > 0)) return path;
  // Direction from a few points either side, so a rounded corner's normal turns
  // smoothly and the offset cannot kink the path there.
  const reach = Math.max(1, Math.round(n / 120));
  return path.map((p, i) => {
    const a = path[Math.max(0, i - reach)];
    const c = path[Math.min(n - 1, i + reach)];
    const d = distance(a, c);
    if (!(d > 0)) return p;
    const offset = offsetAt(lengths[i] / total);
    // The normal on the left of travel, as seen on screen.
    return {
      x: p.x + ((c.y - a.y) / d) * offset,
      y: p.y - ((c.x - a.x) / d) * offset,
    };
  });
}

/** The wander for a single straight stroke: one bow, plus one to three slower
 * components on longer strokes, all capped together, as a share of the length
 * and in pixels (`capPx`, before scale). Returns pixels at `u`. */
function lineWander(
  b: Builder,
  length: number,
  roughness: number,
  capPx: number = HAND.line.bowCapFreePx,
): (u: number) => number {
  const l = HAND.line;
  const rng = streamFor(b, "wander");
  const gain = b.style === "marker" ? HAND.marker.bowGain : 1;
  // The research figure is the most a line bows, so the bell is clamped inside
  // it (as the end misses are) and not used as its spread.
  const bow = clamp(bell(rng) * 0.5 * roughness, -1, 1) * l.bowFraction * gain;
  // Where along the stroke the bow is deepest: rarely the exact middle.
  const skew = between(rng, 0.8, 1.3);
  const reference = length / b.scale;
  const extra =
    1 + l.wanderLengths.filter((threshold) => reference > threshold).length;
  const parts = Array.from({ length: extra }, () => ({
    size: bell(rng) * l.wanderFraction * roughness * gain,
    cycles: between(rng, 0.8, 2.5),
    phase: between(rng, 0, 2 * Math.PI),
  }));
  const raw = (u: number) =>
    bow * Math.sin(Math.PI * Math.pow(u, skew)) +
    Math.sin(Math.PI * u) *
      parts.reduce(
        (sum, part) =>
          sum +
          part.size * Math.sin(2 * Math.PI * part.cycles * u + part.phase),
        0,
      );
  // Scale the whole curve down if its deepest point passes the cap, which keeps
  // its shape (clipping would flatten it into something no hand draws).
  let deepest = 0;
  for (let k = 1; k < 64; k++)
    deepest = Math.max(deepest, Math.abs(raw(k / 64)));
  // The cap is the smaller of a share of the length and a few pixels: a share
  // alone lets a long underline rise into the words it sits under.
  const most = Math.min(
    l.bowCap * 0.98,
    length > 0 ? (capPx * b.scale * 0.98) / length : Infinity,
  );
  const fit = deepest > most ? most / deepest : 1;
  return (u) => raw(u) * fit * length;
}

/** The wander for a stroke with corners: each side gets about one slow swing,
 * fading out at the two ends of the stroke. Returns pixels at `u`. */
function sidesWander(
  b: Builder,
  length: number,
  sides: number,
  roughness: number,
): (u: number) => number {
  const l = HAND.line;
  const rng = streamFor(b, "wander");
  const sideLength = length / Math.max(1, sides);
  const parts = Array.from({ length: 2 }, (_, k) => ({
    size:
      k === 0
        ? clamp(bell(rng) * 0.5 * roughness, -1, 1) * l.bowFraction
        : bell(rng) * l.wanderFraction * roughness,
    cycles: sides * between(rng, 0.35, 0.6) * (k + 1),
    phase: between(rng, 0, 2 * Math.PI),
  }));
  const cap = Math.min(
    l.bowCap * 0.98,
    sideLength > 0 ? (l.bowCapFreePx * b.scale * 0.98) / sideLength : Infinity,
  );
  return (u) => {
    const fade = Math.min(1, u / 0.08, (1 - u) / 0.08);
    const raw = parts.reduce(
      (sum, part) =>
        sum + part.size * Math.sin(2 * Math.PI * part.cycles * u + part.phase),
      0,
    );
    return clamp(raw, -cap, cap) * fade * sideLength;
  };
}

/** Time fraction at each point of a path whose speed follows the one-third power
 * law: slow where the curve is tight, with the pen getting up to speed at the
 * start and coming to rest at the end.
 *
 * `corners` are the places (as shares of the length) where a stroke with
 * corners turns. Curvature alone would run every straight side at one flat top
 * speed, long or short, which is the look of a dash animation. So each side
 * between two corners is one movement of its own: a bell-shaped speed, with a
 * top speed that grows with the side's length the way duration does (a short
 * side never gets up to the speed of a long one). */
function powerLawTimes(
  path: ReadonlyArray<Point>,
  corners: ReadonlyArray<number> = [],
): number[] {
  const n = path.length;
  const lengths = runningLengths(path);
  const total = lengths[n - 1];
  const t = HAND.time;
  // Curvature from the turn across a few points, then averaged over its
  // neighbours: on a sampled path a single-point estimate is mostly noise.
  const reach = Math.max(1, Math.round(n / 160));
  const turn = path.map((p, i) => {
    const a = path[Math.max(0, i - reach)];
    const c = path[Math.min(n - 1, i + reach)];
    const ab = distance(a, p);
    const bc = distance(p, c);
    if (!(ab > 0) || !(bc > 0)) return 0;
    const cross = (p.x - a.x) * (c.y - p.y) - (p.y - a.y) * (c.x - p.x);
    const dot = (p.x - a.x) * (c.x - p.x) + (p.y - a.y) * (c.y - p.y);
    return Math.abs(Math.atan2(cross, dot)) / ((ab + bc) / 2);
  });
  const straight =
    1 /
    ((corners.length ? t.corneredStraightRadius : t.straightRadius) * total);
  // The sides of a cornered stroke: from the start, corner to corner, to the end.
  const stops = corners.length
    ? [0, ...corners.filter((c) => c > 0 && c < 1).sort((a, z) => a - z), 1]
    : [];
  const longest = stops.reduce(
    (most, stop, k) => (k ? Math.max(most, stop - stops[k - 1]) : most),
    0,
  );
  let side = 1;
  const sideSpeed = (u: number): number => {
    if (!(longest > 0)) return 1;
    while (side < stops.length - 1 && u > stops[side]) side++;
    const span = stops[side] - stops[side - 1];
    if (!(span > 0)) return 1;
    const f = clamp((u - stops[side - 1]) / span, 0, 1);
    // Minimum-jerk speed, 30 f^2 (1 - f)^2, scaled to peak at 1.
    const swell = 16 * f * f * (1 - f) * (1 - f);
    return (
      Math.pow(span / longest, 1 - t.sizeExponent) *
      (t.sideEntrySpeed + (1 - t.sideEntrySpeed) * swell)
    );
  };
  const speed = turn.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(n - 1, i + reach); k++) {
      sum += turn[k];
      count++;
    }
    const u = lengths[i] / total;
    // The ramp grows as length to the two-thirds power, which is how a movement
    // from rest covers ground under minimum jerk, and it keeps the time finite.
    const ramp = Math.min(
      1,
      Math.pow(u / t.rampShare, 2 / 3),
      Math.pow((1 - u) / t.rampShare, 2 / 3),
    );
    // The floor only where it is needed: curvature above it follows the law
    // exactly (adding the floor to every curvature flattens the law).
    return (
      Math.pow(Math.max(sum / count, straight), -t.powerLawExponent) *
      Math.max(t.rampFloor, ramp) *
      sideSpeed(u)
    );
  });
  const times = [0];
  for (let i = 1; i < n; i++) {
    const step = lengths[i] - lengths[i - 1];
    times.push(times[i - 1] + step / ((speed[i] + speed[i - 1]) / 2));
  }
  const whole = times[n - 1];
  return times.map((time) => time / whole);
}

/** Walk a finished path with the pen and add it to the mark as one stroke:
 * points at even time steps, each with the pressure its speed gives it. */
function addStroke(
  b: Builder,
  path: ReadonlyArray<Point>,
  timing: "minimum-jerk" | "power-law",
  duration: number,
  options: {
    /** Where a stroke with corners turns, as shares of its length. */
    corners?: ReadonlyArray<number>;
    /** The pen-up time before this stroke, when the caller has timed it. */
    penUp?: number;
  } = {},
): void {
  if (b.strokes.length) {
    const [low, high] = HAND.time.penUpMs;
    b.clock += options.penUp ?? between(streamFor(b, "pen-up"), low, high);
  }
  const start = b.clock;
  const lengths = runningLengths(path);
  const total = lengths[lengths.length - 1];
  const steps = Math.max(2, Math.ceil(duration / HAND.time.sampleMs));

  // Length reached at each time step.
  const reached: number[] = [];
  if (!(total > 0)) {
    for (let k = 0; k <= steps; k++) reached.push(0);
  } else if (timing === "minimum-jerk") {
    for (let k = 0; k <= steps; k++)
      reached.push(total * minimumJerk(k / steps));
  } else {
    const times = powerLawTimes(path, options.corners);
    let i = 0;
    for (let k = 0; k <= steps; k++) {
      const tau = k / steps;
      while (i < times.length - 2 && times[i + 1] < tau) i++;
      const span = times[i + 1] - times[i];
      const f = span > 0 ? clamp((tau - times[i]) / span, 0, 1) : 0;
      reached.push(lengths[i] + (lengths[i + 1] - lengths[i]) * f);
    }
    reached[steps] = total;
  }

  // Speed at each step relative to the stroke's fastest, smoothed over its
  // neighbours so the width changes as slowly as the speed really does.
  const speeds = reached.map((_, k) => {
    const a = reached[Math.max(0, k - 1)];
    const c = reached[Math.min(steps, k + 1)];
    return c - a;
  });
  const fastest = Math.max(...speeds, 1e-9);
  const [lowest, highest] = HAND.pen.pressureRange;
  const { base, speedGain, lean } = b.hand.pressure;
  // The hand's own slow pressure pattern, which does not follow speed: the
  // same swings on every stroke of this hand, a little different on each mark,
  // and smaller on a short stroke (short strokes keep an even width).
  const own = streamFor(b, "pressure");
  const h = HAND.habit;
  const reach = Math.min(1, total / b.scale / h.pressureSwingLength);
  const swings = (b.hand.pressure.swings ?? []).map((swing) => ({
    size:
      swing.size *
      reach *
      between(own, 1 - h.pressureSwingPerMark, 1 + h.pressureSwingPerMark),
    cycles: swing.cycles,
    phase:
      swing.phase +
      between(own, -h.pressurePhasePerMark, h.pressurePhasePerMark),
  }));
  const pattern = (u: number) =>
    swings.reduce(
      (sum, swing) =>
        sum +
        swing.size * Math.sin(2 * Math.PI * swing.cycles * u + swing.phase),
      0,
    );
  const cursor = { i: 0 };
  const points: PenPoint[] = reached.map((length, k) => {
    const p = pointAtLength(path, lengths, length, cursor);
    const near =
      (speeds[Math.max(0, k - 1)] +
        2 * speeds[k] +
        speeds[Math.min(steps, k + 1)]) /
      4 /
      fastest;
    return {
      x: p.x,
      y: p.y,
      t: start + (duration * k) / steps,
      pressure: clamp(
        base +
          speedGain * (0.5 - near) +
          lean * (k / steps - 0.5) +
          pattern(k / steps),
        lowest,
        highest,
      ),
    };
  });
  b.strokes.push({
    points,
    width: b.width,
    style: b.style,
    ...(b.tip ? { tip: b.tip } : {}),
  });
  b.clock = start + duration;
  b.count++;
}

interface LineOptions {
  /** Turn the stroke about its middle by this angle (positive rises to the right). */
  slant?: number;
  /** Run this many pixels past the ideal start and end (negative stops short). */
  extend?: number;
  /** The most the stroke may stray sideways, pixels before scale. */
  capPx?: number;
  /** The stroke's time and the pen-up before it, when the caller times several
   * strokes as one movement. */
  duration?: number;
  penUp?: number;
}

/** One straight stroke from `from` to `to`: ends that miss a little, a slow bow,
 * minimum-jerk timing. Returns the path drawn, for strokes that attach to it. */
function drawLine(
  b: Builder,
  from: Point,
  to: Point,
  options: LineOptions = {},
): Point[] {
  const ideal = distance(from, to);
  if (!(ideal > 1e-6)) {
    // Nothing to travel: a dot, held for the shortest stroke time.
    const dot = [from, from];
    addStroke(b, dot, "minimum-jerk", HAND.time.minStrokeMs);
    return dot;
  }
  const l = HAND.line;
  const along = { x: (to.x - from.x) / ideal, y: (to.y - from.y) / ideal };
  const across = { x: along.y, y: -along.x };
  const rng = streamFor(b, "ends");
  const duration = options.duration ?? durationFor(b, ideal, HAND.time.lineMs);
  const roughness = roughnessFor(b, ideal, duration);
  const missAlong = Math.min(
    ideal * l.endAlongFraction,
    l.endAlongCap * b.scale,
  );
  const missAcross = Math.min(
    ideal * l.endAcrossFraction,
    l.endAcrossCap * b.scale,
  );
  const extend = options.extend ?? 0;
  const miss = (direction: 1 | -1, base: Point): Point => {
    // Clamp the bell so a miss never exceeds its stated size.
    const a =
      clamp(bell(rng) * 0.5 * roughness, -1, 1) * missAlong +
      direction * extend;
    const c = clamp(bell(rng) * 0.5 * roughness, -1, 1) * missAcross;
    return {
      x: base.x + along.x * a + across.x * c,
      y: base.y + along.y * a + across.y * c,
    };
  };
  let start = miss(-1, from);
  let end = miss(1, to);
  if (options.slant) {
    // Cap the slant by how far it moves an end, so a long stroke keeps its place.
    const most = Math.atan2(l.slantRiseCap * b.scale, ideal / 2);
    const angle = clamp(options.slant, -most, most);
    const middle = mix(start, end, 0.5);
    start = rotate(start, middle, angle);
    end = rotate(end, middle, angle);
  }
  const length = distance(start, end);
  const path = wander(
    resample([start, end], stepFor(length)),
    lineWander(b, length, roughness, options.capPx),
  );
  addStroke(
    b,
    path,
    "minimum-jerk",
    duration,
    options.penUp !== undefined ? { penUp: options.penUp } : {},
  );
  return path;
}

/** A path through `vertices` with each inner corner rounded: a short curve
 * whose middle is pulled inside the corner for a hand that rounds, or pushed
 * past it for a hand that overshoots. */
function roundCorners(b: Builder, vertices: ReadonlyArray<Point>): Point[] {
  const c = HAND.corner;
  const out: Point[] = [vertices[0]];
  for (let i = 1; i < vertices.length - 1; i++) {
    const p = vertices[i];
    const before = distance(vertices[i - 1], p);
    const after = distance(p, vertices[i + 1]);
    const incoming = {
      x: (p.x - vertices[i - 1].x) / before,
      y: (p.y - vertices[i - 1].y) / before,
    };
    const outgoing = {
      x: (vertices[i + 1].x - p.x) / after,
      y: (vertices[i + 1].y - p.y) / after,
    };
    const habit = b.hand.overshoot;
    const radius = Math.min(
      clamp(
        Math.min(before, after) * c.radiusFraction,
        c.radiusRange[0] * b.scale,
        c.radiusRange[1] * b.scale,
      ) * (habit < 0 ? 1 - habit : 1 - 0.4 * habit),
      before * 0.4,
      after * 0.4,
    );
    const a = { x: p.x - incoming.x * radius, y: p.y - incoming.y * radius };
    const z = { x: p.x + outgoing.x * radius, y: p.y + outgoing.y * radius };
    const push = Math.max(0, habit) * 0.6 * radius;
    const control = {
      x: p.x + (incoming.x - outgoing.x) * push,
      y: p.y + (incoming.y - outgoing.y) * push,
    };
    for (let k = 0; k <= 8; k++) {
      const f = k / 8;
      out.push(mix(mix(a, control, f), mix(control, z, f), f));
    }
  }
  out.push(vertices[vertices.length - 1]);
  return out;
}

/** One stroke through several points without lifting the pen: rounded corners,
 * a slow swing along each side, and power-law timing so the pen slows briefly
 * at each corner. */
function drawCornered(b: Builder, given: ReadonlyArray<Point>): void {
  // Two vertices in the same place have no direction between them.
  const vertices = given.filter(
    (p, i) => i === 0 || distance(given[i - 1], p) > 1e-6,
  );
  if (vertices.length < 3) {
    drawLine(b, vertices[0], vertices[vertices.length - 1]);
    return;
  }
  const rounded = roundCorners(b, vertices);
  const along = runningLengths(rounded);
  const length = along[along.length - 1];
  const corners = vertices.length - 2;
  const duration = durationFor(b, length, HAND.time.lineMs, corners);
  const path = wander(
    resample(rounded, stepFor(length)),
    sidesWander(b, length, corners + 1, roughnessFor(b, length, duration)),
  );
  // Where each corner is along the stroke: the middle of its rounding, which
  // roundCorners writes as nine points after the first vertex.
  const turns = Array.from({ length: corners }, (_, k) =>
    length > 0 ? along[1 + 9 * k + 4] / length : 0,
  );
  addStroke(b, path, "power-law", duration, { corners: turns });
}

/** A smooth curve through several points (a bent arrow shaft), by Catmull-Rom. */
function curveThrough(points: ReadonlyArray<Point>): Point[] {
  const out: Point[] = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let k = 1; k <= 16; k++) {
      const f = k / 16;
      const f2 = f * f;
      const f3 = f2 * f;
      out.push({
        x:
          0.5 *
          (2 * p1.x +
            (p2.x - p0.x) * f +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * f2 +
            (3 * p1.x - p0.x - 3 * p2.x + p3.x) * f3),
        y:
          0.5 *
          (2 * p1.y +
            (p2.y - p0.y) * f +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * f2 +
            (3 * p1.y - p0.y - 3 * p2.y + p3.y) * f3),
      });
    }
  }
  return out;
}

/** A closed shape drawn as one loop, the way a hand closes one: started where
 * this hand starts, in this hand's direction, not round (stretched along the
 * hand's own axis, tilted, its radius drifting slowly), ending past or short of
 * its start with the last arc flattening into a short tail. `ring` is the ideal
 * outline, any number of points in any order. */
function drawLoop(b: Builder, ring: ReadonlyArray<Point>): void {
  const l = HAND.loop;
  const { hand } = b;
  const box = boundsOf({ type: "path", points: [...ring], closed: true });
  const centre = { x: box.x + box.w / 2, y: box.y + box.h / 2 };

  // Screen y grows downward, so a positive shoelace sum is clockwise on screen.
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    area += p.x * q.y - q.x * p.y;
  }
  const ordered =
    area > 0 === (hand.circleDirection === "clockwise")
      ? [...ring]
      : [...ring].reverse();

  // Start at the point nearest this mark's clock position.
  const rng = streamFor(b, "loop");
  const clock =
    hand.circleStartClock + between(rng, -1, 1) * HAND.habit.startClockPerMark;
  const angle = Math.PI / 2 - (clock * Math.PI) / 6;
  const toward = { x: Math.cos(angle), y: -Math.sin(angle) };
  // Compare directions on the shape squashed to a circle, so "11 o'clock" on a
  // wide ellipse is still its upper left and not a point near the top middle.
  const sx = box.w > 0 ? 2 / box.w : 1;
  const sy = box.h > 0 ? 2 / box.h : 1;
  let first = 0;
  let best = -Infinity;
  ordered.forEach((p, i) => {
    const dx = (p.x - centre.x) * sx;
    const dy = (p.y - centre.y) * sy;
    const size = Math.hypot(dx, dy);
    const score = size > 0 ? (dx * toward.x + dy * toward.y) / size : -1;
    if (score > best) {
      best = score;
      first = i;
    }
  });
  const closedRing = [...ordered.slice(first), ...ordered.slice(0, first)];
  closedRing.push(closedRing[0]);
  const lengths = runningLengths(closedRing);
  const perimeter = lengths[lengths.length - 1];
  if (!(perimeter > 1e-6)) {
    drawLine(b, centre, centre);
    return;
  }

  // How far round the stroke goes: usually a little past its start. Two draws
  // folded about the hand's usual value make that value the most likely one.
  const [gap, overlap] = l.closure;
  const mode = l.closureMode + hand.overshoot * l.closureHabitShift;
  const r1 = rng();
  const r2 = rng();
  const fold = (r1 + r2) / 2;
  const closure =
    fold < 0.5
      ? gap + (mode - gap) * (fold * 2)
      : mode + (overlap - mode) * ((fold - 0.5) * 2);
  const sweep = 1 + clamp(closure, gap, overlap);

  const drawnLength = perimeter * sweep;
  const duration = durationFor(b, drawnLength, HAND.time.curveMs);
  const roughness = roughnessFor(b, drawnLength, duration);

  // Slow radius drift: never a whole number of swings, so the radius at the end
  // differs from the radius at the start and the stroke misses itself.
  const parts = Array.from({ length: 2 }, () => ({
    size: bell(rng) * l.radiusWander * roughness,
    cycles: between(rng, l.wanderCycles[0], l.wanderCycles[1]),
    phase: between(rng, 0, 2 * Math.PI),
  }));
  const reach =
    between(rng, l.tailReach[0], l.tailReach[1]) *
    // Most hands leave the shape outward; a hand that rounds everything curls in.
    (hand.overshoot < -0.6 ? -0.6 : 1);
  const tailStart = sweep - l.tailSpan;

  // A tilt moves the far end of a wide shape a long way; cap it by that shift.
  const mostTilt = Math.atan2(
    l.tiltShiftCap * b.scale,
    Math.max(box.w, box.h, 1) / 2,
  );
  const tilt = clamp(hand.tilt, -mostTilt, mostTilt) * between(rng, 0.6, 1.2);
  const stretch = 1 + hand.axisScale * Math.min(1.5, roughness);
  const axis = { x: Math.cos(hand.axisAngle), y: -Math.sin(hand.axisAngle) };

  const step = stepFor(drawnLength);
  const pieces = Math.max(8, Math.ceil(drawnLength / step));
  const cursor = { i: 0 };
  const path: Point[] = [];
  for (let k = 0; k <= pieces; k++) {
    const u = (sweep * k) / pieces;
    const round = u - Math.floor(u);
    const p = pointAtLength(closedRing, lengths, round * perimeter, cursor);
    const drift = clamp(
      parts.reduce(
        (sum, part) =>
          sum +
          part.size * Math.sin(2 * Math.PI * part.cycles * u + part.phase),
        0,
      ),
      -l.radiusWanderCap,
      l.radiusWanderCap,
    );
    const late = Math.max(0, (u - tailStart) / l.tailSpan);
    const radius = 1 + drift + reach * late * late;
    const dx = (p.x - centre.x) * radius;
    const dy = (p.y - centre.y) * radius;
    // Stretch along the hand's axis only (never shrink across it), so the loop
    // still goes round whatever the ideal went round.
    const onAxis = (dx * axis.x + dy * axis.y) * (stretch - 1);
    path.push(
      rotate(
        {
          x: centre.x + dx + axis.x * onAxis,
          y: centre.y + dy + axis.y * onAxis,
        },
        centre,
        tilt,
      ),
    );
  }
  addStroke(b, path, "power-law", duration);
}

/** Points round an ellipse, for `drawLoop` to start and orient as the hand does. */
function ellipseRing(cx: number, cy: number, rx: number, ry: number): Point[] {
  const n = 180;
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
  });
}

/** A closed outline with its corners cut off twice (Chaikin), so a loop drawn
 * round a polygon is a loop and not a polygon. */
function softened(points: ReadonlyArray<Point>): Point[] {
  let ring = [...points];
  for (let pass = 0; pass < 3; pass++) {
    const next: Point[] = [];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      next.push(mix(p, q, 0.25), mix(p, q, 0.75));
    }
    ring = next;
  }
  return ring;
}

function drawCircle(b: Builder, shape: Shape): void {
  if (shape.type === "ellipse") {
    drawLoop(b, ellipseRing(shape.cx, shape.cy, shape.rx, shape.ry));
    return;
  }
  if (shape.type === "path" && shape.closed) {
    // An outline sampled finely is already smooth; one with few points has
    // corners to cut.
    drawLoop(
      b,
      shape.points.length >= 24 ? shape.points : softened(shape.points),
    );
    return;
  }
  // Anything else: the ellipse through the corners of its bounds, which is the
  // smallest of that proportion that holds all of it.
  const box = boundsOf(shape);
  drawLoop(
    b,
    ellipseRing(
      box.x + box.w / 2,
      box.y + box.h / 2,
      (box.w / 2) * Math.SQRT2,
      (box.h / 2) * Math.SQRT2,
    ),
  );
}

/** Sides drawn one stroke each, running a little past their corners or stopping
 * a little short, by the hand's habit. */
function drawSides(
  b: Builder,
  sides: ReadonlyArray<readonly [Point, Point]>,
): void {
  const t = HAND.time;
  const reach = HAND.corner.overshoot * b.scale;
  const habit = b.hand.overshoot;
  const extend = habit >= 0 ? habit * reach : (habit * reach) / 3;
  // The sides are one movement, not as many separate lines: timed apart, a
  // four-stroke box took more than twice as long as the same box in one
  // stroke and trailed the words it belongs to. So the whole shape gets the
  // time its full length earns (with a ceiling), the pen-ups between its
  // sides are short hops taken out of that, and the rest is shared between
  // the sides by the same size law a single stroke follows.
  const lengths = sides.map(([from, to]) => distance(from, to));
  const whole = Math.min(
    durationFor(
      b,
      lengths.reduce((sum, length) => sum + length, 0),
      t.lineMs,
      sides.length - 1,
    ),
    t.shapeMaxMs * b.hand.tempo,
  );
  const hops = streamFor(b, "side-pen-up");
  const penUps = sides.map((_, k) =>
    k ? between(hops, t.sidePenUpMs[0], t.sidePenUpMs[1]) : 0,
  );
  const weights = lengths.map((length) =>
    Math.pow(Math.max(length, 1), t.sizeExponent),
  );
  const weight = weights.reduce((sum, w) => sum + w, 0);
  const drawing = whole - penUps.reduce((sum, ms) => sum + ms, 0);
  sides.forEach(([from, to], k) =>
    drawLine(b, from, to, {
      extend,
      duration: Math.max(t.minStrokeMs, (drawing * weights[k]) / weight),
      // The first side follows whatever came before it at the usual pause.
      ...(k ? { penUp: penUps[k] } : {}),
    }),
  );
}

function drawBox(b: Builder, shape: Shape): void {
  const c = HAND.corner;
  let corners =
    shape.type === "path" && shape.closed
      ? cornersOnly(shape.points, true)
      : [];
  const isRect = corners.length < 3;
  if (isRect) {
    const box = boundsOf(shape);
    corners = [
      { x: box.x, y: box.y },
      { x: box.x + box.w, y: box.y },
      { x: box.x + box.w, y: box.y + box.h },
      { x: box.x, y: box.y + box.h },
    ];
  }
  const box = boundsOf({ type: "path", points: corners, closed: true });
  const centre = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const rng = streamFor(b, "box");
  const mostTilt = Math.atan2(
    HAND.loop.tiltShiftCap * b.scale,
    Math.max(box.w, box.h, 1) / 2,
  );
  const tilt = clamp(b.hand.tilt, -mostTilt, mostTilt) * between(rng, 0.6, 1.2);
  const longest = Math.max(
    ...corners.map((p, i) => distance(p, corners[(i + 1) % corners.length])),
  );
  // In pixels with a floor, by the longer side: a share of the short side of
  // a box round one line of text is a quarter of a pixel, and the box came
  // out a perfect rectangle that was merely turned.
  const scatter = clamp(
    longest * c.scatterFraction,
    c.scatterRange[0] * b.scale,
    c.scatterRange[1] * b.scale,
  );
  // Each corner sits a little off, so no two sides are quite parallel.
  corners = corners.map((p) => {
    const turned = rotate(p, centre, tilt);
    return {
      x: turned.x + between(rng, -1, 1) * scatter,
      y: turned.y + between(rng, -1, 1) * scatter,
    };
  });

  if (b.hand.boxStrokes === 1) {
    // One stroke from the first corner all the way round, in the hand's own
    // direction, ending a little short of where it began or a little past it.
    const round =
      b.hand.circleDirection === "clockwise"
        ? corners
        : [corners[0], ...corners.slice(1).reverse()];
    const last = round[round.length - 1];
    const home = round[0];
    const side = distance(last, home);
    const [short, past] = c.closure;
    const closure =
      (between(rng, short, past) + Math.max(0, b.hand.overshoot)) * b.scale;
    const stop =
      side > 0 ? mix(last, home, clamp(1 + closure / side, 0.5, 1.5)) : home;
    drawCornered(b, [...round, stop]);
    return;
  }
  if (isRect) {
    // Four strokes in the directions a right hand prefers: across from the
    // left, down from the top. (No measured stroke order for boxes was found.)
    const [tl, tr, br, bl] = corners;
    drawSides(b, [
      [tl, tr],
      [tl, bl],
      [bl, br],
      [tr, br],
    ]);
    return;
  }
  drawSides(
    b,
    corners.map((p, i) => [p, corners[(i + 1) % corners.length]] as const),
  );
}

/** A straight mark's ideal line from whatever it was given: a path as it is, a
 * rectangle by the edge the kind calls for. */
function lineOf(kind: MarkKind, shape: Shape): Point[] {
  if (shape.type === "path" && !shape.closed) return shape.points;
  const box = boundsOf(shape);
  const y = kind === "underline" ? box.y + box.h : box.y + box.h / 2;
  return box.w > 0
    ? [
        { x: box.x, y },
        { x: box.x + box.w, y },
      ]
    : [{ x: box.x, y }];
}

/** A two-point stroke in the direction a right hand draws it: from the left,
 * or from the top when it is more upright than flat. */
function handDirection(points: Point[]): Point[] {
  if (points.length !== 2) return points;
  const [a, z] = points;
  const flat = Math.abs(z.x - a.x) >= Math.abs(z.y - a.y);
  return (flat ? z.x < a.x : z.y < a.y) ? [z, a] : points;
}

function drawStraight(b: Builder, kind: MarkKind, shape: Shape): void {
  const l = HAND.line;
  const points = handDirection(lineOf(kind, shape));
  if (points.length > 2) {
    drawCornered(b, cornersOnly(points, false));
    return;
  }
  const slant =
    kind === "underline"
      ? b.hand.underlineSlant
      : kind === "strike"
        ? b.hand.underlineSlant * l.strikeSlant
        : kind === "highlight"
          ? b.hand.underlineSlant * l.highlightSlant
          : 0;
  // A line drawn along words keeps close to them.
  drawLine(b, points[0], points[points.length - 1], {
    slant,
    capPx: l.bowCapTextPx,
  });
}

function drawBracket(
  b: Builder,
  shape: Shape,
  side: StrokeOptions["side"],
): void {
  const c = HAND.corner;
  let points: Point[];
  if (shape.type === "path" && !shape.closed && shape.points.length > 2) {
    points = cornersOnly(shape.points, false);
  } else if (
    shape.type === "path" &&
    !shape.closed &&
    shape.points.length === 2
  ) {
    // A bare spine: arms on the right of its direction of travel as seen on
    // screen (toward the content, for a spine drawn downward on its left).
    const [a, z] = shape.points;
    const length = distance(a, z);
    const arm = clamp(
      length * c.bracketArmFraction,
      c.bracketArmRange[0] * b.scale,
      c.bracketArmRange[1] * b.scale,
    );
    const out = {
      x: (-(z.y - a.y) / length) * arm,
      y: ((z.x - a.x) / length) * arm,
    };
    points = [
      { x: a.x - out.x, y: a.y - out.y },
      a,
      z,
      { x: z.x - out.x, y: z.y - out.y },
    ];
  } else {
    const box = boundsOf(shape);
    const upright = side !== "top" && side !== "bottom";
    const arm = clamp(
      (upright ? box.h : box.w) * c.bracketArmFraction,
      c.bracketArmRange[0] * b.scale,
      c.bracketArmRange[1] * b.scale,
    );
    const right = box.x + box.w;
    const bottom = box.y + box.h;
    points =
      side === "right"
        ? [
            { x: right - arm, y: box.y },
            { x: right, y: box.y },
            { x: right, y: bottom },
            { x: right - arm, y: bottom },
          ]
        : side === "top"
          ? [
              { x: box.x, y: box.y + arm },
              { x: box.x, y: box.y },
              { x: right, y: box.y },
              { x: right, y: box.y + arm },
            ]
          : side === "bottom"
            ? [
                { x: box.x, y: bottom - arm },
                { x: box.x, y: bottom },
                { x: right, y: bottom },
                { x: right, y: bottom - arm },
              ]
            : [
                { x: box.x + arm, y: box.y },
                { x: box.x, y: box.y },
                { x: box.x, y: bottom },
                { x: box.x + arm, y: bottom },
              ];
  }
  if (points.length >= 3) {
    // A bracket is drawn by the same hand as everything else: turned by the
    // hand's tilt, each point a little off its place, the two arms not the
    // same length. Left as measured it came out ruler-straight and the same
    // to a tenth of a pixel every time. The sizes are pixels, not shares: the
    // arms are only a few pixels long.
    const rng = streamFor(b, "bracket");
    const around = boundsOf({ type: "path", points, closed: false });
    const centre = {
      x: around.x + around.w / 2,
      y: around.y + around.h / 2,
    };
    const mostTilt = Math.atan2(
      HAND.loop.tiltShiftCap * b.scale,
      Math.max(around.w, around.h, 1) / 2,
    );
    const tilt =
      clamp(b.hand.tilt, -mostTilt, mostTilt) * between(rng, 0.6, 1.2);
    const last = points.length - 1;
    const arm = (end: Point, corner: Point) =>
      mix(
        corner,
        end,
        between(rng, 1 - c.bracketArmSpread, 1 + c.bracketArmSpread),
      );
    const armed = points.map((p, i) =>
      i === 0 ? arm(p, points[1]) : i === last ? arm(p, points[last - 1]) : p,
    );
    const scatter = c.bracketScatter * b.scale;
    points = armed.map((p) => {
      const turned = rotate(p, centre, tilt);
      return {
        x: turned.x + between(rng, -1, 1) * scatter,
        y: turned.y + between(rng, -1, 1) * scatter,
      };
    });
  }
  if (points.length < 3 || b.hand.boxStrokes === 1) {
    if (points.length < 3) drawLine(b, points[0], points[points.length - 1]);
    else drawCornered(b, points);
    return;
  }
  drawSides(
    b,
    points.slice(1).map((p, i) => [points[i], p] as const),
  );
}

function drawArrow(b: Builder, shape: Shape, withHead: boolean): void {
  const a = HAND.arrow;
  let ideal: Point[];
  if (shape.type === "path") {
    ideal = shape.points;
  } else {
    const box = boundsOf(shape);
    const y = box.y + box.h / 2;
    ideal = [
      { x: box.x, y },
      { x: box.x + box.w, y },
    ];
  }
  let shaft: Point[];
  if (ideal.length > 2) {
    // A bent shaft: one smooth curve through the points, slow where it bends.
    const curve = curveThrough(ideal);
    const length = pathLength(curve);
    const duration = durationFor(b, length, HAND.time.lineMs);
    shaft = wander(
      resample(curve, stepFor(length)),
      lineWander(b, length, roughnessFor(b, length, duration)),
    );
    addStroke(b, shaft, "power-law", duration);
  } else {
    shaft = drawLine(b, ideal[0], ideal[ideal.length - 1]);
  }
  const length = pathLength(shaft);
  if (!withHead || !(length > 1e-6)) return;

  // The head follows the shaft as it was actually drawn: its real end, and the
  // direction it was travelling over its last stretch.
  const tip = shaft[shaft.length - 1];
  const lengths = runningLengths(shaft);
  const barb = Math.min(
    Math.max(
      clamp(
        length * a.headFraction,
        a.headRange[0] * b.scale,
        a.headRange[1] * b.scale,
      ),
      a.headMinWidths * b.width,
    ),
    length * 0.6,
  );
  const back = pointAtLength(shaft, lengths, Math.max(0, length - barb), {
    i: 0,
  });
  const span = distance(back, tip);
  const heading = { x: (tip.x - back.x) / span, y: (tip.y - back.y) / span };
  const rng = streamFor(b, "head");
  const spread = (a.barbSpreadDegrees * Math.PI) / 180;
  for (const side of [1, -1] as const) {
    // Each barb gets its own angle and length: two quick strokes that do not
    // mirror each other and do not quite meet, never a neat triangle.
    const angle =
      side * ((a.barbDegrees * Math.PI) / 180 + between(rng, -spread, spread));
    const size =
      barb * between(rng, 1 - a.barbLengthSpread, 1 + a.barbLengthSpread);
    const from = {
      x: tip.x + between(rng, -1, 1) * a.tipMiss * b.scale,
      y: tip.y + between(rng, -1, 1) * a.tipMiss * b.scale,
    };
    const end = rotate(
      { x: from.x - heading.x * size, y: from.y - heading.y * size },
      from,
      angle,
    );
    if (b.hand.arrowHeadFromTip) drawLine(b, from, end);
    else drawLine(b, end, from);
  }
}

/** The pen path for one mark.
 *
 * `ideal` is where the mark should be: the measuring code's shape, or any open
 * path or closed outline. `seed` is the mark's own seed: its id (text), or a
 * number already made by `markSeed`; either is mixed with the hand, so the same
 * id under another tutor draws differently.
 *
 * (Handwriting is shaped by src/hand/write.ts and walked by `penPlan` below.)
 *
 * What each kind makes of its ideal:
 * - `circle`: an ellipse or closed outline is drawn as one loop; anything else is
 *   looped by the ellipse through the corners of its bounds.
 * - `box`: a rectangle or a closed outline's corners, in four strokes or one by
 *   the hand's habit.
 * - `underline`, `strike`, `highlight`, `label-leader`: a segment or two points
 *   as given; a rectangle by its bottom edge (underline) or its middle line.
 * - `bracket`: three or more points as given; two points as a spine that gets
 *   arms; a rectangle by `options.side`.
 * - `arrow`: tail to tip, then a head of two short strokes at the tip.
 *
 * Nothing drawable (no finite point) gives a plan with no strokes. */
export function strokePlan(
  kind: MarkKind,
  ideal: Ideal,
  hand: Hand,
  seed: string | number,
  options: StrokeOptions = {},
): StrokePlan {
  const scale =
    typeof options.scale === "number" &&
    options.scale > 0 &&
    finite(options.scale)
      ? options.scale
      : 1;
  const shapes = readIdeal(ideal);
  const style = kind === "highlight" ? "marker" : "pen";
  const given =
    typeof options.strokeWidth === "number" &&
    options.strokeWidth > 0 &&
    finite(options.strokeWidth)
      ? options.strokeWidth
      : undefined;
  const widthFor = (shape: Shape) => {
    if (given !== undefined) return given;
    if (style === "pen") return HAND.pen.width * scale;
    // A highlight given as the box of a line of text is as tall as that box.
    const tall = shape.type === "rect" ? shape.h : 0;
    return tall > 0 ? tall : HAND.marker.width * scale;
  };
  const strokes: HandStroke[] = [];
  let clock = 0;
  let count = 0;
  for (const shape of shapes) {
    const b: Builder = {
      hand,
      seed: markSeed(hand, seed),
      scale,
      width: widthFor(shape),
      style,
      strokes,
      clock,
      count,
    };
    if (kind === "circle") drawCircle(b, shape);
    else if (kind === "box") drawBox(b, shape);
    else if (kind === "bracket") drawBracket(b, shape, options.side);
    else if (kind === "arrow") drawArrow(b, shape, true);
    else if (kind === "label-leader") drawArrow(b, shape, false);
    else drawStraight(b, kind, shape);
    clock = b.clock;
    count = b.count;
  }
  return { strokes, duration: clock };
}

/** One stroke the caller has already shaped (a stroke of a handwritten
 * letter), with its own timing. */
export interface PenPath {
  /** The path, in order; one point (or several in one place) is a dot. */
  points: ReadonlyArray<Point>;
  /** Milliseconds from pen-down to pen-up. */
  duration: number;
  /** Milliseconds the pen is up before this stroke. Before the first stroke
   * it is a wait: the plan's first ink comes that much after its start. */
  penUp?: number;
}

/**
 * Strokes shaped by the caller (the letters of handwriting, src/hand/write.ts),
 * walked by the same pen as every mark: speed along each stroke by the
 * one-third power law with a ramp from and to rest, the hand's pressure
 * pattern and the pen's width. Nothing is bent here: the caller's shape is
 * the shape. A path with no finite point is left out.
 */
export function penPlan(
  paths: ReadonlyArray<PenPath>,
  hand: Hand,
  seed: string | number,
  options: Pick<StrokeOptions, "strokeWidth" | "scale"> & {
    /** The pen's tip for every stroke (`HandStroke.tip`). */
    tip?: "round";
  } = {},
): StrokePlan {
  const scale =
    typeof options.scale === "number" &&
    options.scale > 0 &&
    finite(options.scale)
      ? options.scale
      : 1;
  const width =
    typeof options.strokeWidth === "number" &&
    options.strokeWidth > 0 &&
    finite(options.strokeWidth)
      ? options.strokeWidth
      : HAND.pen.width * scale;
  const b: Builder = {
    hand,
    seed: markSeed(hand, seed),
    scale,
    width,
    style: "pen",
    ...(options.tip === "round" ? { tip: "round" as const } : {}),
    strokes: [],
    clock: 0,
    count: 0,
  };
  for (const given of paths) {
    const points = cleanPoints(given?.points);
    if (!points.length) continue;
    const duration =
      Number.isFinite(given.duration) && given.duration > 0
        ? given.duration
        : HAND.time.minStrokeMs;
    const length = pathLength(points);
    const path =
      length > 1e-6
        ? resample(points, Math.min(stepFor(length), length / 4))
        : [points[0], points[0]];
    const penUp =
      Number.isFinite(given.penUp) && (given.penUp as number) >= 0
        ? (given.penUp as number)
        : undefined;
    if (!b.strokes.length && penUp) b.clock += penUp;
    addStroke(
      b,
      path,
      "power-law",
      duration,
      penUp !== undefined ? { penUp } : {},
    );
  }
  return { strokes: b.strokes, duration: b.clock };
}
