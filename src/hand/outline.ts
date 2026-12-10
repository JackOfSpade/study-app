/** From a timed pen path to the ink on the page: a filled outline whose width
 * follows the pen (thicker where it was slow, tapering at the ends), and the
 * part of it that exists by a given moment, so a mark can be drawn in step with
 * the tutor's voice.
 *
 * The outline is a filled shape, not a stroked line, because a stroked SVG path
 * has one width; that also rules out the dash-offset trick for drawing it on, so
 * the caller asks for `outlineAt(stroke, t)` each frame instead (a mark is a
 * few dozen points, which is cheap). Fill it with the default non-zero rule: a
 * loop that overlaps itself must stay filled where it crosses.
 *
 * Reduced motion is the caller's: it draws `fullOutline` at once. */
import { getStroke } from "perfect-freehand";
import { HAND } from "./hand";
import type { HandStroke, PenPoint, StrokePlan } from "./stroke";

type Pair = [number, number];

/** The stroke's points that can be drawn, with gaps in the data filled: a point
 * without real coordinates is dropped, a missing time takes the previous one
 * (time never runs backward), a missing pressure is the resting middle. */
function usable(stroke: HandStroke): PenPoint[] {
  const out: PenPoint[] = [];
  const points = Array.isArray(stroke?.points) ? stroke.points : [];
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const before = out.length ? out[out.length - 1].t : 0;
    out.push({
      x: p.x,
      y: p.y,
      t: Number.isFinite(p.t) ? Math.max(p.t, before) : before,
      pressure: Number.isFinite(p.pressure)
        ? Math.min(1, Math.max(0, p.pressure))
        : 0.5,
    });
  }
  return out;
}

function lengthOf(points: ReadonlyArray<PenPoint>): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
    );
  }
  return total;
}

/** The points drawn by `tMs`, ending exactly where the pen is at that moment
 * (between two samples, part of the way from one to the next). */
function drawnBy(points: PenPoint[], tMs: number): PenPoint[] {
  if (!(tMs < points[points.length - 1].t)) return points;
  const out: PenPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.t <= tMs) {
      out.push(p);
      continue;
    }
    const a = points[i - 1];
    const span = p.t - a.t;
    const f = span > 0 ? (tMs - a.t) / span : 0;
    if (f > 0) {
      out.push({
        x: a.x + (p.x - a.x) * f,
        y: a.y + (p.y - a.y) * f,
        t: tMs,
        pressure: a.pressure + (p.pressure - a.pressure) * f,
      });
    }
    break;
  }
  return out;
}

const widthOf = (stroke: HandStroke) =>
  Number.isFinite(stroke.width) && stroke.width > 0
    ? stroke.width
    : stroke.style === "marker"
      ? HAND.marker.width
      : HAND.pen.width;

/** A round dot, for a pen that touched down and has not moved. */
function dot(at: PenPoint, radius: number): Pair[] {
  return Array.from({ length: 12 }, (_, i): Pair => {
    const a = (2 * Math.PI * i) / 12;
    return [at.x + radius * Math.cos(a), at.y + radius * Math.sin(a)];
  });
}

/** A highlighter's band: the path swept by a chisel tip held at one angle. The
 * tip keeps the direction it has across the whole stroke (square to the line
 * from the stroke's first point to its last, leaning by the nib's skew), so the
 * band has a steady width and flat, slightly slanted ends, and whatever part is
 * drawn never changes when more is added. */
function markerPolygon(
  all: PenPoint[],
  drawn: PenPoint[],
  width: number,
): Pair[] {
  const first = all[0];
  const last = all[all.length - 1];
  let dx = last.x - first.x;
  let dy = last.y - first.y;
  const chord = Math.hypot(dx, dy);
  // A swipe that goes nowhere is treated as a level one.
  if (chord > 1e-6) {
    dx /= chord;
    dy /= chord;
  } else {
    dx = 1;
    dy = 0;
  }
  const skew = (HAND.marker.nibSkewDegrees * Math.PI) / 180;
  const nib = {
    x: -dy * Math.cos(skew) + dx * Math.sin(skew),
    y: dx * Math.cos(skew) + dy * Math.sin(skew),
  };
  let path = drawn;
  if (lengthOf(drawn) < 0.5) {
    // Touched down, not yet moving: the mark of the tip itself, a sliver that
    // the band then grows out of (it lies ahead of the start, never behind it).
    const p = drawn[0];
    path = [p, { ...p, x: p.x + dx * 0.5, y: p.y + dy * 0.5 }];
  }
  const half = (p: PenPoint) =>
    (width / 2) * (1 + HAND.marker.widthSwing * (p.pressure - 0.5));
  const upper = path.map((p): Pair => [
    p.x + nib.x * half(p),
    p.y + nib.y * half(p),
  ]);
  const lower = path.map((p): Pair => [
    p.x - nib.x * half(p),
    p.y - nib.y * half(p),
  ]);
  return [...upper, ...lower.reverse()];
}

/** How near its end perfect-freehand stops taking a stroke's points, units. */
const SKIPPED_END = 3;
/** The least a writing pen's stroke is scaled up to be outlined. */
const ROUND_TIP_SCALE = 8;

/** A pen line's outline from perfect-freehand, fed the pressure the hand model
 * derived from speed (its own pressure simulation is off: it would guess from
 * point spacing what the model already knows). */
function penPolygon(
  all: PenPoint[],
  drawn: PenPoint[],
  width: number,
  round = false,
): Pair[] {
  // A pen held to write words keeps an even width and round ends
  // (`HAND.write`); a drawn mark tapers as `HAND.pen` says.
  const pen = round
    ? {
        ...HAND.pen,
        thinning: HAND.write.thinning,
        startTaperWidths: HAND.write.startTaperWidths,
        endTaperWidths: HAND.write.endTaperWidths,
      }
    : HAND.pen;
  // Tapers are sized from the whole stroke, not the part drawn so far: a taper
  // that grew as the stroke grew would thin ink already on the page.
  const whole = lengthOf(all);
  // A stroke that goes nowhere is a full dot. A stroke that has only just
  // touched down is the point of its tapered start, so it must be small: a full
  // dot there would shrink again as the line grew out of it.
  // So is one shorter than about half the pen's own width.
  if (whole < Math.max(0.5, width * 0.4)) return dot(drawn[0], width / 2);
  if (lengthOf(drawn) < 0.5) return dot(drawn[0], Math.min(0.25, width / 2));
  // The library skips the points within 3 units of a stroke's end and those
  // before it has run one pen size, so a stroke not much longer than that (an
  // accent, a dash, a tick) would come out with no width at all. Such a
  // stroke is outlined larger and scaled back: the same shape, its tapers in
  // proportion. Longer strokes are outlined as they are, except a writing
  // pen's: a letter's strokes are a few pixels long, and the 3 units skipped
  // would cut the curl at the end of an e or a c into a chord with a round
  // blob on it, so they are always outlined at least `ROUND_TIP_SCALE` times
  // larger.
  const k = Math.max(
    whole < 2 * (width + SKIPPED_END) ? (4 * (width + SKIPPED_END)) / whole : 1,
    round ? ROUND_TIP_SCALE : 1,
  );
  const origin = drawn[0];
  const polygon = getStroke(
    drawn.map((p) => [(p.x - origin.x) * k, (p.y - origin.y) * k, p.pressure]),
    {
      size: width * k,
      thinning: pen.thinning,
      smoothing: pen.smoothing,
      // The path is already smooth, and streamlining would drag the tip behind
      // the moment being drawn.
      streamline: 0,
      simulatePressure: false,
      start: {
        cap: true,
        taper:
          k *
          Math.min(width * pen.startTaperWidths, whole * pen.startTaperShare),
      },
      end: {
        cap: true,
        // The library's own end easing keeps nearly full width until the very
        // tip; this one thins over the whole taper, as the start does.
        easing: (t) => t * (2 - t),
        taper:
          k * Math.min(width * pen.endTaperWidths, whole * pen.endTaperShare),
      },
      last: true,
    },
  ).map(([x, y]: number[]): Pair => [origin.x + x / k, origin.y + y / k]);
  const sound =
    polygon.length >= 3 &&
    polygon.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  return sound ? polygon : dot(drawn[drawn.length - 1], width / 2);
}

/** The outline of the part of a stroke drawn by `tMs` (milliseconds since the
 * mark began, the clock `PenPoint.t` uses), as a closed polygon. Empty before
 * the stroke's first moment and for a stroke with no drawable point; never
 * empty and never with a non-number once the pen is down, even for a stroke
 * that goes nowhere. */
export function outlinePolygonAt(stroke: HandStroke, tMs: number): Pair[] {
  const all = usable(stroke);
  if (!all.length) return [];
  // A time that is not a number means "all of it", the safe reading.
  const time = Number.isNaN(tMs) ? Infinity : tMs;
  if (time < all[0].t) return [];
  const drawn = drawnBy(all, time);
  const width = widthOf(stroke);
  return stroke.style === "marker"
    ? markerPolygon(all, drawn, width)
    : penPolygon(all, drawn, width, stroke.tip === "round");
}

const round = (value: number) => Math.round(value * 100) / 100;

/** SVG path data for a closed polygon. A pen outline is smoothed through the
 * middles of its edges, which rounds what perfect-freehand left faceted; a
 * marker band keeps straight edges, so its ends stay square. */
function pathData(polygon: Pair[], smooth: boolean): string {
  if (polygon.length < 3) return "";
  if (!smooth) {
    return `M${polygon.map(([x, y]) => `${round(x)} ${round(y)}`).join("L")}Z`;
  }
  const n = polygon.length;
  const middle = (i: number): Pair => {
    const [ax, ay] = polygon[i % n];
    const [bx, by] = polygon[(i + 1) % n];
    return [(ax + bx) / 2, (ay + by) / 2];
  };
  const [sx, sy] = middle(n - 1);
  let d = `M${round(sx)} ${round(sy)}`;
  for (let i = 0; i < n; i++) {
    const [cx, cy] = polygon[i];
    const [ex, ey] = middle(i);
    d += `Q${round(cx)} ${round(cy)} ${round(ex)} ${round(ey)}`;
  }
  return `${d}Z`;
}

/** SVG path data (for a filled `<path>`) of the part of a stroke drawn by `tMs`,
 * milliseconds since the mark began. Empty until the stroke starts; from then
 * on more time only ever adds ink. */
export function outlineAt(stroke: HandStroke, tMs: number): string {
  return pathData(outlinePolygonAt(stroke, tMs), stroke?.style !== "marker");
}

/** SVG path data of a whole stroke: what reduced motion, a finished mark and a
 * redraw after resize show. */
export function fullOutline(stroke: HandStroke): string {
  return outlineAt(stroke, Infinity);
}

/** One path per stroke of a mark at `tMs`, in stroke order; a stroke not yet
 * begun is an empty string, so indexes stay matched to `plan.strokes`. */
export function planOutlinesAt(plan: StrokePlan, tMs: number): string[] {
  return plan.strokes.map((stroke) => outlineAt(stroke, tMs));
}
