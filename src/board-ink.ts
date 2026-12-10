/**
 * A board drawn by the tutor's hand: the live class's scratch board
 * (docs/CLASSROOM.md, "Drawing on the slides"). Pure: no page, no clock.
 *
 * `boardSvg` (src/board-figure.ts) lays the board out as always; this module
 * is handed to it as its `ink` option and makes each element's nodes instead
 * of the plain SVG: outlines, lines, connectors and their heads as pen
 * strokes of the class's hand (src/hand/stroke.ts), text, labels and callouts
 * handwritten (src/hand/write.ts), fills and the knock-outs behind words as
 * shapes that are wiped in. The scripted class never passes it, so its
 * boards are drawn exactly as before.
 *
 * Every element's ink comes in pieces, in the order a hand would draw them
 * (an outline, then its fill, then the words in it; a cross last). Each piece
 * has a key made of the element's id, its role and what it was drawn from,
 * so a later change that leaves a piece as it was gives the same key and the
 * page leaves that ink still, while a piece that is new or altered is drawn
 * in (src/scratch-ink.ts). The tree holds every stroke whole: a board shown
 * without moving (a class picked up again, reduced motion) is simply shown.
 *
 * Attributes carry numbers, class names, validated colours and path data only:
 * never an element's id (`data-ink` and `data-wipe` are piece and wipe
 * numbers within one element's group).
 */
import {
  isInvisible,
  parsePath,
  textSize,
} from "../scripts/lib/board-schema.mjs";
import type { BoardElement, BoardOp } from "../scripts/lib/board-schema.mjs";
import { applyChange } from "../scripts/lib/board-schema.mjs";
import { BOARD_PALETTE } from "./board-figure";
import type { ElementNodes, ItemLayout } from "./board-figure";
import { paintedBounds, rectsUnion } from "./hand/geometry";
import type { Rect } from "./hand/geometry";
import { HAND, between, markSeed, subRng } from "./hand/hand";
import type { Hand } from "./hand/hand";
import { fullOutline } from "./hand/outline";
import { penPlan, strokePlan } from "./hand/stroke";
import type { HandStroke, Point, StrokePlan } from "./hand/stroke";
import { writeText, writingPenWidth } from "./hand/write";
import { s } from "./lesson-figures";
import type { LessonNode } from "./lesson-figures";

/** Every number the board's hand uses beyond the hand model's own (HAND). */
export const BOARD_INK = {
  /** GUESS: a pen line's width against the board line's stroke width. */
  widthGain: 1.3,
  /** GUESS: the thinnest pen line, board units. */
  widthMin: 1.2,
  /** The board's own: the stroke width an element without one is drawn at. */
  defaultWidth: 1.5,
  /** GUESS: how long a fill takes to be wiped in after its outline. */
  fillMs: 260,
  /** GUESS: how long the knock-out behind words takes, as they begin. */
  backingMs: 90,
  /** GUESS: pen-up between two pieces of one element, and between elements. */
  piecePenUpMs: [90, 150],
  elementPenUpMs: [160, 260],
  /** GUESS: a dashed line's dash and gap, board units, and the time of one
   * dash and of the pen-up after it. A thick pen's dash and gap grow with its
   * width (dashOnPerWidth and dashOffPerWidth times the ink width, when that
   * is more), so a dash stays a dash, not a blob, and the gaps stay open. */
  dashOn: 8,
  dashOff: 6,
  dashOnPerWidth: 2.5,
  dashOffPerWidth: 1.5,
  /** GUESS: how far back a dashed arrow's head reaches, in ink widths, when
   * that is more than its usual 16. */
  dashHeadPerWidth: 4,
  /** GUESS: on a small shape a thick pen's dashes shrink, so each side
   * between two corners still holds a dash on the corner and one between,
   * and a loop with no corners at least dashLoopMin; but a dash and its gap
   * never get shorter than the board's own, nor than dashFloorPerWidth ink
   * widths, so the gaps stay open and the shape reads as dotted. */
  dashSideMin: 2,
  dashLoopMin: 6,
  dashFloorPerWidth: 1.4,
  /** GUESS: a dashed arrow's head must reach back at least this many ink
   * widths to read as a head; a line too short for that is drawn solid. */
  dashHeadMinPerWidth: 3,
  /** GUESS: how far a headed or thick dashed line's dashes and gaps may be
   * squeezed to fit between its ends; squeezed more, it is drawn solid. */
  dashFitMin: 0.6,
  dashMs: 45,
  dashPenUpMs: 30,
  /** The board's own: half the size of the cross on a line, connector or
   * path, and the line height of a label's lines. */
  crossHalf: 7,
  lineHeight: 16,
  /** The board's own: the size of label and callout text. */
  labelPx: 14,
  /** Tuned by eye (2026-12-09): a bold text's pen against its plain one
   * (1.6 on the heavier writing pen closed up a bold title's counters). */
  boldGain: 1.45,
  /** GUESS: where the middle of a line of writing sits above its baseline,
   * as a share of the font size ("middle" for typed text). */
  middleAbove: 0.3,
} as const;

/** One piece of an element's ink. */
export interface InkPiece {
  /** The element's id, the piece's role and what it was drawn from: the
   * same key is the same ink. */
  key: string;
  /** The pen strokes, timed from the piece's start (none for a wipe). */
  strokes: HandStroke[];
  /** The nodes wiped in, left to right, each from `from` to `to`
   * milliseconds after the piece's start. */
  wipes: { from: number; to: number }[];
  /** Milliseconds from its start to its last ink. */
  duration: number;
}

/** The ink of one element, in the board's order. */
export interface ElementInk {
  index: number;
  id: string;
  pieces: InkPiece[];
}

export interface BoardInk {
  /** The `ink` option for `boardSvg`. */
  ink(item: ItemLayout): ElementNodes | undefined;
  /** The ink of every element drawn since the last `reset`, by index. */
  elements(): ElementInk[];
  reset(): void;
}

const num = (value: number) =>
  String(Math.round((Number.isFinite(value) ? value : 0) * 100) / 100);
const HEX = /^#[0-9a-f]{6}$/;

/** The ink's colour: a palette name as a class, a hex colour as a fill. */
function inkPaint(value: unknown): { cls?: string; fill?: string } {
  if (typeof value !== "string") return {};
  if (Object.hasOwn(BOARD_PALETTE, value)) return { cls: `board-ink-${value}` };
  if (HEX.test(value)) return { fill: value };
  return {};
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** How finely a curve of a path is followed, board units. */
const CURVE_STEP = 4;

const ARITY: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};

function arcPoints(
  from: Point,
  rxIn: number,
  ryIn: number,
  angle: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): Point[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (!(rx > 0) || !(ry > 0) || (from.x === to.x && from.y === to.y))
    return [to];
  const phi = (angle * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const grow = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (grow > 1) {
    rx *= Math.sqrt(grow);
    ry *= Math.sqrt(grow);
  }
  const top = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const bottom = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, top / bottom));
  if (large === sweep) k = -k;
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (from.x + to.x) / 2;
  const cy = sin * cx1 + cos * cy1 + (from.y + to.y) / 2;
  const angleOf = (ux: number, uy: number) => Math.atan2(uy, ux);
  const t1 = angleOf((x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = angleOf((-x1 - cx1) / rx, (-y1 - cy1) / ry) - t1;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  const steps = Math.max(
    2,
    Math.ceil((Math.abs(dt) * Math.max(rx, ry)) / CURVE_STEP),
  );
  const out: Point[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = t1 + (dt * i) / steps;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    out.push({ x: cos * ex - sin * ey + cx, y: sin * ex + cos * ey + cy });
  }
  out[out.length - 1] = to;
  return out;
}

/**
 * The subpaths of SVG path data as lists of points, curves followed closely
 * enough to draw. The data has already been checked by the board's own
 * parser; anything it would refuse gives no subpaths.
 */
export function pathPoints(d: string): Point[][] {
  if (!parsePath(d).ok) return [];
  const tokens = [
    ...d.matchAll(
      /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g,
    ),
  ].map((m) => (m[1] ? { cmd: m[1] } : { n: Number(m[2]) }));
  const subpaths: Point[][] = [];
  let current: Point[] = [];
  let at = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let lastControl: Point | undefined;
  let lastCmd = "";
  const sample = (fn: (t: number) => Point, length: number) => {
    const steps = Math.max(2, Math.ceil(length / CURVE_STEP));
    for (let i = 1; i <= steps; i++) current.push(fn(i / steps));
  };
  const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
  let i = 0;
  let cmd = "";
  while (i < tokens.length) {
    const token = tokens[i];
    if ("cmd" in token) {
      cmd = token.cmd as string;
      i++;
      if (cmd === "Z" || cmd === "z") {
        if (current.length) {
          current.push({ ...start });
          subpaths.push(current);
        }
        current = [];
        at = { ...start };
        lastControl = undefined;
        lastCmd = "Z";
        continue;
      }
    }
    const up = cmd.toUpperCase();
    const arity = ARITY[up];
    if (!arity) break;
    const args = tokens
      .slice(i, i + arity)
      .map((t) => ("n" in t ? (t.n as number) : NaN));
    if (args.length < arity || args.some((v) => !Number.isFinite(v))) break;
    i += arity;
    const rel = cmd !== up;
    const ox = rel ? at.x : 0;
    const oy = rel ? at.y : 0;
    const p = (k: number): Point => ({ x: args[k] + ox, y: args[k + 1] + oy });
    let control: Point | undefined;
    if (up === "M") {
      if (current.length > 1) subpaths.push(current);
      at = p(0);
      start = { ...at };
      current = [{ ...at }];
      // Pairs after a move are lines.
      cmd = rel ? "l" : "L";
    } else if (up === "L" || up === "H" || up === "V") {
      const next =
        up === "L"
          ? p(0)
          : up === "H"
            ? { x: args[0] + ox, y: at.y }
            : { x: at.x, y: args[0] + oy };
      if (!current.length) current.push({ ...at });
      current.push(next);
      at = next;
    } else if (up === "C" || up === "S") {
      const c1 =
        up === "C"
          ? p(0)
          : lastControl && (lastCmd === "C" || lastCmd === "S")
            ? { x: 2 * at.x - lastControl.x, y: 2 * at.y - lastControl.y }
            : { ...at };
      const c2 = up === "C" ? p(2) : p(0);
      const end = up === "C" ? p(4) : p(2);
      const a = { ...at };
      if (!current.length) current.push(a);
      sample(
        (t) => ({
          x:
            (1 - t) ** 3 * a.x +
            3 * (1 - t) ** 2 * t * c1.x +
            3 * (1 - t) * t * t * c2.x +
            t ** 3 * end.x,
          y:
            (1 - t) ** 3 * a.y +
            3 * (1 - t) ** 2 * t * c1.y +
            3 * (1 - t) * t * t * c2.y +
            t ** 3 * end.y,
        }),
        dist(a, c1) + dist(c1, c2) + dist(c2, end),
      );
      control = c2;
      at = end;
    } else if (up === "Q" || up === "T") {
      const k =
        up === "Q"
          ? p(0)
          : lastControl && (lastCmd === "Q" || lastCmd === "T")
            ? { x: 2 * at.x - lastControl.x, y: 2 * at.y - lastControl.y }
            : { ...at };
      const end = up === "Q" ? p(2) : p(0);
      const a = { ...at };
      if (!current.length) current.push(a);
      sample(
        (t) => ({
          x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * k.x + t * t * end.x,
          y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * k.y + t * t * end.y,
        }),
        dist(a, k) + dist(k, end),
      );
      control = k;
      at = end;
    } else if (up === "A") {
      const end = { x: args[5] + ox, y: args[6] + oy };
      if (!current.length) current.push({ ...at });
      current.push(
        ...arcPoints(
          at,
          args[0],
          args[1],
          args[2],
          args[3] !== 0,
          args[4] !== 0,
          end,
        ),
      );
      at = end;
    }
    lastControl = control;
    lastCmd = up;
  }
  if (current.length > 1) subpaths.push(current);
  return subpaths.filter((path) => path.length > 1);
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

const lengthOf = (points: readonly Point[]) => {
  let total = 0;
  for (let k = 1; k < points.length; k++)
    total += Math.hypot(
      points[k].x - points[k - 1].x,
      points[k].y - points[k - 1].y,
    );
  return total;
};

/** The point a given length along a path. */
function at(points: readonly Point[], length: number): Point {
  let walked = 0;
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1];
    const b = points[k];
    const step = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + step >= length && step > 0) {
      const f = (length - walked) / step;
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
    }
    walked += step;
  }
  return points[points.length - 1];
}

/** The part of a path between two lengths along it. */
function slice(points: readonly Point[], from: number, to: number): Point[] {
  const out: Point[] = [at(points, from)];
  let walked = 0;
  for (let k = 1; k < points.length; k++) {
    walked += Math.hypot(
      points[k].x - points[k - 1].x,
      points[k].y - points[k - 1].y,
    );
    if (walked > from && walked < to) out.push(points[k]);
  }
  out.push(at(points, to));
  return out;
}

/** A closed outline as the pen goes round it once: `points` start and end at
 * the same place, and `anchors` are the lengths along it a dash is centred on
 * so the shape's corners stay drawn (the start, at 0, is always one). */
interface Loop {
  points: Point[];
  anchors: number[];
}

/** The same loop gone the other way round from the same start. */
function reversed(loop: Loop): Loop {
  const total = lengthOf(loop.points);
  return {
    points: [...loop.points].reverse(),
    anchors: [
      0,
      ...loop.anchors
        .filter((a) => a > 0)
        .map((a) => total - a)
        .sort((p, q) => p - q),
    ],
  };
}

/** Points along a quarter of an ellipse's edge, from angle `t0` to `t1`
 * (radians, y down), including both ends; one point when it has no size. */
function arc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  t0: number,
  t1: number,
): Point[] {
  if (!(rx > 0) || !(ry > 0))
    return [{ x: cx + rx * Math.cos(t0), y: cy + ry * Math.sin(t0) }];
  const n = Math.max(
    3,
    Math.ceil((Math.abs(t1 - t0) * Math.max(rx, ry)) / CURVE_STEP),
  );
  const out: Point[] = [];
  for (let k = 0; k <= n; k++) {
    const t = t0 + ((t1 - t0) * k) / n;
    out.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
  }
  return out;
}

/** A rect's corner radii as the plain board's SVG rect draws them: `rx` and
 * `ry` both the element's rx, each cut to half the side it lies along; square
 * when either comes to nothing. */
function cornerRadii(el: { w: number; h: number; rx?: number }) {
  const r = typeof el.rx === "number" && el.rx > 0 ? el.rx : 0;
  const rx = Math.min(r, Math.abs(el.w) / 2);
  const ry = Math.min(r, Math.abs(el.h) / 2);
  return rx > 0 && ry > 0 ? { rx, ry } : { rx: 0, ry: 0 };
}

/** A rect's outline, from its top-left corner (the middle of that corner's
 * curve when it is rounded), in the hand's direction, its corners anchored. */
function rectLoop(
  el: { x: number; y: number; w: number; h: number; rx?: number },
  clockwise: boolean,
): Loop {
  const x = Math.min(el.x, el.x + el.w);
  const y = Math.min(el.y, el.y + el.h);
  const w = Math.abs(el.w);
  const h = Math.abs(el.h);
  const { rx, ry } = cornerRadii(el);
  const q = Math.PI / 2;
  // Clockwise on the page (y down) is the angle growing.
  const corners: [number, number, number][] = [
    [x + rx, y + ry, 2 * q], // top left, from its left side to its top
    [x + w - rx, y + ry, 3 * q],
    [x + w - rx, y + h - ry, 0],
    [x + rx, y + h - ry, q],
  ];
  const points: Point[] = [];
  const middles: number[] = [];
  const [cx0, cy0, t0] = corners[0];
  points.push(...arc(cx0, cy0, rx, ry, t0 + q / 2, t0 + q));
  for (const [cx, cy, t] of corners.slice(1)) {
    const first = arc(cx, cy, rx, ry, t, t + q / 2);
    const second = arc(cx, cy, rx, ry, t + q / 2, t + q);
    points.push(...first);
    middles.push(lengthOf(points));
    points.push(...second.slice(1));
  }
  points.push(...arc(cx0, cy0, rx, ry, t0, t0 + q / 2));
  const loop = { points, anchors: [0, ...middles] };
  return clockwise ? loop : reversed(loop);
}

/** An ellipse's outline from its top, in the hand's direction. */
function ellipseLoop(
  el: { cx: number; cy: number; rx: number; ry: number },
  clockwise: boolean,
): Loop {
  const top = (3 * Math.PI) / 2;
  const turn = clockwise ? 2 * Math.PI : -2 * Math.PI;
  return {
    points: arc(
      el.cx,
      el.cy,
      Math.abs(el.rx),
      Math.abs(el.ry),
      top,
      top + turn,
    ),
    anchors: [0],
  };
}

/** GUESS: a polygon's point is a corner (a dash kept on it) when the outline
 * turns there by more than this, radians; a gentler bend is part of a curve. */
const CORNER_TURN = 0.5;

/** A closed polygon's outline from its point nearest the top left, in the
 * hand's direction, its corners anchored. */
function polygonLoop(given: readonly Point[], clockwise: boolean): Loop {
  const ring = given.filter(
    (p, i) =>
      i === 0 || Math.hypot(p.x - given[i - 1].x, p.y - given[i - 1].y) > 1e-6,
  );
  if (
    ring.length > 1 &&
    Math.hypot(
      ring[0].x - ring[ring.length - 1].x,
      ring[0].y - ring[ring.length - 1].y,
    ) <= 1e-6
  )
    ring.pop();
  let area = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    area += p.x * q.y - q.x * p.y;
  });
  // A positive area goes clockwise on the page (y down).
  const ordered = area >= 0 === clockwise ? ring : [...ring].reverse();
  let start = 0;
  ordered.forEach((p, i) => {
    if (p.x + p.y < ordered[start].x + ordered[start].y) start = i;
  });
  const round = [...ordered.slice(start), ...ordered.slice(0, start)];
  const n = round.length;
  const corner = (i: number) => {
    const a = round[(i - 1 + n) % n];
    const p = round[i];
    const z = round[(i + 1) % n];
    const turn = Math.abs(
      Math.atan2(
        (p.x - a.x) * (z.y - p.y) - (p.y - a.y) * (z.x - p.x),
        (p.x - a.x) * (z.x - p.x) + (p.y - a.y) * (z.y - p.y),
      ),
    );
    return turn > CORNER_TURN;
  };
  const points: Point[] = [round[0]];
  const anchors = [0];
  for (let i = 1; i <= n; i++) {
    points.push(round[i % n]);
    if (i < n && corner(i)) anchors.push(lengthOf(points));
  }
  return { points, anchors };
}

/** A dash and the gap after it for ink `width` wide: the board's own at the
 * usual widths, longer for a thick pen. */
export function dashLengths(width: number) {
  return {
    on: Math.max(BOARD_INK.dashOn, BOARD_INK.dashOnPerWidth * width),
    off: Math.max(BOARD_INK.dashOff, BOARD_INK.dashOffPerWidth * width),
  };
}

/** The dash and gap for a closed outline `total` long whose corner-to-corner
 * stretches are `lengths`: a thick pen's own, shrunk on a small shape until
 * every stretch holds dashSideMin dashes and the loop dashLoopMin, but never
 * below the floor. */
function loopDashLengths(total: number, lengths: number[], width: number) {
  const { on, off } = dashLengths(width);
  const period = on + off;
  const floor = Math.max(
    BOARD_INK.dashOn + BOARD_INK.dashOff,
    BOARD_INK.dashFloorPerWidth * width,
  );
  const fits = Math.min(
    period,
    total / BOARD_INK.dashLoopMin,
    ...(lengths.length > 1
      ? lengths.map((length) => length / BOARD_INK.dashSideMin)
      : []),
  );
  const scale = Math.min(1, Math.max(fits, floor) / period);
  return { on: on * scale, off: off * scale };
}

/** Dashes walked once round a closed outline in its direction, each stretch
 * between two corners holding a whole number of dash-and-gaps (the board's
 * own lengths, stretched or squeezed a little) so a dash sits on every corner
 * and turns it. The first dash is the one through the start. */
function loopDashes(loop: Loop, width: number): Point[][] {
  const total = lengthOf(loop.points);
  if (!(total > 0.5)) return [];
  const anchors = loop.anchors.filter((a, i) => i === 0 || a < total - 1e-6);
  const lengths = anchors.map((a, i) => (anchors[i + 1] ?? total) - a);
  const { on, off } = loopDashLengths(total, lengths, width);
  const period = on + off;
  const stretches = anchors.map((a, i) => {
    const length = lengths[i];
    const count = Math.max(1, Math.round(length / period));
    const step = length / count;
    return { from: a, count, step, dash: (on * step) / period };
  });
  // The outline twice over, so the dash through the start can begin before
  // it, on the last side.
  const twice = [...loop.points, ...loop.points.slice(1)];
  const piece = (from: number, to: number) =>
    slice(twice, total + from, total + to);
  const out: Point[][] = [];
  stretches.forEach((s, i) => {
    const before = stretches[(i - 1 + stretches.length) % stretches.length];
    out.push(piece(s.from - before.dash / 2, s.from + s.dash / 2));
    for (let k = 1; k < s.count; k++) {
      const middle = s.from + k * s.step;
      out.push(piece(middle - s.dash / 2, middle + s.dash / 2));
    }
  });
  return out;
}

interface Builder {
  hand: Hand;
  el: BoardElement;
  pieces: InkPiece[];
  shapes: LessonNode[];
  texts: LessonNode[];
  bounds: Rect[];
}

/** The ink's width for an element. */
const widthOf = (el: BoardElement) =>
  Math.max(
    BOARD_INK.widthMin,
    (typeof el.strokeWidth === "number" && el.strokeWidth > 0
      ? el.strokeWidth
      : BOARD_INK.defaultWidth) * BOARD_INK.widthGain,
  );

/** The element's opacity as an attribute value, when it has one. */
const opacityOf = (el: BoardElement) =>
  typeof el.opacity === "number" ? num(el.opacity) : undefined;

/** What a piece of ink looks like, for its key: a recoloured piece is new. */
const lookKey = (b: Builder, cls: string, fill: string | undefined) =>
  `${cls}|${fill ?? ""}|${opacityOf(b.el) ?? ""}`;

/** Paths for the strokes of a piece, in the layer `into`; each carries the
 * element's opacity unless `group` says a group around them does. */
function inkNodes(
  b: Builder,
  strokes: readonly HandStroke[],
  piece: number,
  cls: string,
  fill: string | undefined,
  into: LessonNode[],
  group = false,
) {
  const opacity = group ? undefined : opacityOf(b.el);
  for (const stroke of strokes) {
    const attrs: Record<string, string> = {
      class: cls,
      d: fullOutline(stroke),
      "data-ink": String(piece),
    };
    if (fill) attrs.fill = fill;
    if (opacity) attrs.opacity = opacity;
    into.push(s("path", attrs));
    const painted = paintedBounds(stroke.points, stroke.width);
    if (painted) b.bounds.push(painted);
  }
}

/** A piece of pen strokes. */
function penPiece(
  b: Builder,
  role: string,
  from: unknown,
  plan: StrokePlan,
  cls: string,
  fill: string | undefined,
  into: LessonNode[],
) {
  if (!plan.strokes.length) return;
  const piece = b.pieces.length;
  inkNodes(b, plan.strokes, piece, cls, fill, into);
  b.pieces.push({
    key: `${b.el.id}|${role}|${JSON.stringify(from)}|${lookKey(b, cls, fill)}`,
    strokes: plan.strokes,
    wipes: [],
    duration: plan.duration,
  });
}

/** The colour classes of an element's outline ink. */
function shapeInk(el: BoardElement) {
  const paint = inkPaint(el.stroke);
  return {
    cls: `board-ink board-ink-shape${paint.cls ? ` ${paint.cls}` : ""}`,
    fill: paint.fill,
  };
}

/** Dashes as pen strokes: each one quick dash, a short pen-up before every
 * one but the first, which starts the piece. Each dash is timed by its own
 * length, so a longer dash (a thick pen's) and a shorter one (shrunk on a
 * small shape, or fitted to a line) go at the same pen speed; one no longer
 * than the board's own takes the board's own dash time. */
function dashPlan(
  b: Builder,
  seed: string,
  dashes: readonly Point[][],
  width: number,
): StrokePlan {
  const rng = subRng(markSeed(b.hand, seed), "dash");
  const paths = dashes.map((points, k) => ({
    points,
    duration:
      BOARD_INK.dashMs *
      Math.max(1, lengthOf(points) / BOARD_INK.dashOn) *
      b.hand.tempo,
    ...(k
      ? {
          penUp: between(rng, 0.8, 1.2) * BOARD_INK.dashPenUpMs * b.hand.tempo,
        }
      : {}),
  }));
  return penPlan(paths, b.hand, seed, { strokeWidth: width });
}

/** A closed shape's outline: the hand's own box or circle when it is plain,
 * dashes walked round it when it is dashed, and one unbroken loop from the
 * top left in the hand's direction when it is a box with rounded corners. */
function outlinePlan(
  b: Builder,
  kind: "box" | "circle",
  ideal: Parameters<typeof strokePlan>[1],
  loop: () => Loop,
  rounded: boolean,
  width: number,
): StrokePlan {
  const seed = `${b.el.id}:outline`;
  if (b.el.dash === true)
    return dashPlan(b, seed, loopDashes(loop(), width), width);
  const plain = strokePlan(kind, ideal, b.hand, seed, { strokeWidth: width });
  if (!rounded) return plain;
  const round = loop();
  const total = lengthOf(round.points);
  if (!(total > 0.5)) return plain;
  // Ends a little past where it began, along the top, as the hand closes a
  // box: the top stays on the outline.
  const rng = subRng(markSeed(b.hand, seed), "close");
  const past = between(rng, 0, 1) * Math.min(3, total / 8);
  const points = [...round.points, ...slice(round.points, 0, past).slice(1)];
  return penPlan([{ points, duration: plain.duration }], b.hand, seed, {
    strokeWidth: width,
  });
}

/** A line along `points`, with heads as `arrow` says, solid or dashed. */
function lineInk(
  b: Builder,
  role: string,
  points: Point[],
  arrow: string | undefined,
  into: LessonNode[],
  look = shapeInk(b.el),
) {
  if (points.length < 2 || !(lengthOf(points) > 0.5)) return;
  const width = widthOf(b.el);
  const seed = `${b.el.id}:${role}`;
  const from = {
    points: points.map((p) => [num(p.x), num(p.y)]),
    arrow,
    dash: b.el.dash === true,
    width,
  };
  const end = arrow === "end" || arrow === "both";
  const startHead = arrow === "start" || arrow === "both";
  const total = lengthOf(points);
  // A dashed arrow's head reaches further back for a thick pen, so its barbs
  // stay longer than the pen is wide and read as a head, not a blob: up to a
  // third of the line, or half when a third is too short and it has one
  // head. A line too short even for that is drawn solid, an arrow and not a
  // dash and a lump.
  const headMin = BOARD_INK.dashHeadMinPerWidth * width;
  const wanted = Math.max(16, BOARD_INK.dashHeadPerWidth * width);
  let reach = Math.min(wanted, total / 3);
  if (reach < headMin && arrow !== "both") reach = Math.min(wanted, total / 2);
  // The dashes between the heads. A head's shaft stands in for the dash at
  // its end, so the dashes stop a gap short of it and no head paints over a
  // gap. A thick pen's dashes, and a headed line's, are spread over the line
  // a whole number of dash-and-gaps, so no short stub is left at an end.
  const layout = (): Point[][] | undefined => {
    let { on, off } = dashLengths(width);
    const heads = (end ? 1 : 0) + (startHead ? 1 : 0);
    const begin = startHead ? reach : 0;
    const span = total - heads * reach;
    let first = begin;
    if (heads || on !== BOARD_INK.dashOn || off !== BOARD_INK.dashOff) {
      // n dashes and n - 1 + heads gaps fill the span.
      const count = Math.max(
        1,
        Math.round((span + off - heads * off) / (on + off)),
      );
      const fit = span / (count * on + (count - 1 + heads) * off);
      // Squeezed too far, the dashes would close up into a solid line or
      // shrink to dots: drawn solid instead.
      if (!(fit >= BOARD_INK.dashFitMin)) return undefined;
      on *= fit;
      off *= fit;
      if (startHead) first += off;
    }
    const stop = begin + span - (end ? off : 0);
    const out: Point[][] = [];
    for (let walked = first; walked < stop - 1e-6; walked += on + off)
      out.push(slice(points, walked, Math.min(stop, walked + on)));
    return out;
  };
  const dashes =
    b.el.dash === true && !((end || startHead) && reach < headMin)
      ? layout()
      : undefined;
  if (dashes) {
    penPiece(
      b,
      role,
      from,
      dashPlan(b, seed, dashes, width),
      look.cls,
      look.fill,
      into,
    );
    // A dashed arrow's head is drawn on its own, after the dashes. Its shaft
    // is the last stretch of the path itself, round any bend in it, so it
    // stands in for the dash at that end and never sticks out past a corner.
    const head = (shaft: Point[], which: string) => {
      penPiece(
        b,
        `${role}:${which}`,
        from,
        strokePlan("arrow", shaft, b.hand, `${seed}:${which}`, {
          strokeWidth: width,
        }),
        look.cls,
        look.fill,
        into,
      );
    };
    if (end) head(slice(points, total - reach, total), "end-head");
    if (startHead) head(slice(points, 0, reach).reverse(), "start-head");
    return;
  }
  const ordered = arrow === "start" ? [...points].reverse() : points;
  penPiece(
    b,
    role,
    from,
    strokePlan(
      end || arrow === "start" ? "arrow" : "label-leader",
      ordered,
      b.hand,
      seed,
      {
        strokeWidth: width,
      },
    ),
    look.cls,
    look.fill,
    into,
  );
  if (arrow === "both") {
    // The head at the start: a short stroke back along the line to it.
    const reach = Math.min(16, lengthOf(points) / 3);
    const tail = at(points, reach);
    penPiece(
      b,
      `${role}:start-head`,
      from,
      strokePlan("arrow", [tail, points[0]], b.hand, `${seed}:start-head`, {
        strokeWidth: width,
      }),
      look.cls,
      look.fill,
      into,
    );
  }
}

/** A shape's fill, wiped in after its outline. */
/** In the page the fill lies under the outline (placed at `under`, where the
 * outline's nodes begin), as the plain board paints a stroke over its fill. */
function fillPiece(
  b: Builder,
  node: LessonNode | undefined,
  from: unknown,
  under = b.shapes.length,
) {
  if (!node) return;
  const piece = b.pieces.length;
  const look = `${node.attrs?.class ?? ""}|${node.attrs?.fill ?? ""}|${node.attrs?.opacity ?? ""}`;
  node.attrs = {
    ...(node.attrs ?? {}),
    "data-ink": String(piece),
    "data-wipe": "0",
  };
  b.shapes.splice(under, 0, node);
  b.pieces.push({
    key: `${b.el.id}|fill|${JSON.stringify(from)}|${look}`,
    strokes: [],
    wipes: [{ from: 0, to: BOARD_INK.fillMs }],
    duration: BOARD_INK.fillMs,
  });
}

/** The fill of a closed shape as its own node, or nothing when it has none. */
function fillNode(
  el: BoardElement,
  tag: string,
  attrs: Record<string, string>,
) {
  const classes = ["board-ink-fill"];
  const out: Record<string, string> = { ...attrs, stroke: "none" };
  const fill = el.fill;
  if (typeof fill === "string" && Object.hasOwn(BOARD_PALETTE, fill))
    classes.push(`board-fill-${fill}`);
  else if (typeof fill === "string" && HEX.test(fill)) out.fill = fill;
  else if (fill === "none") return undefined;
  else if (tag === "path") return undefined;
  else classes.push("board-fill-default");
  if (typeof el.opacity === "number") out.opacity = num(el.opacity);
  return s(tag, { class: classes.join(" "), ...out });
}

/** Words written at (x, y) with an anchor, as a piece; a knock-out behind
 * them first when `backing` is given. */
function wordsPiece(
  b: Builder,
  role: string,
  text: string,
  place: { x: number; y: number; anchor: "start" | "middle" | "end" },
  px: number,
  tone: string,
  paint: { cls?: string; fill?: string },
  into: LessonNode[],
  options: { bold?: boolean; backing?: Rect } = {},
) {
  const colour = `${tone}${paint.cls ? ` ${paint.cls}` : ""}`;
  const fill = paint.fill;
  if (!text.trim()) return;
  // The same pen as a mark's label (`writingPenWidth`), heavier for bold.
  const width = writingPenWidth(px) * (options.bold ? BOARD_INK.boldGain : 1);
  const writing = writeText(text, b.hand, `${b.el.id}:${role}`, {
    px,
    strokeWidth: width,
  });
  // The writing's box is padded: the ink itself begins and ends inside it.
  const pad = HAND.write.padX * px;
  const inkW = writing.w - 2 * pad;
  const left =
    place.anchor === "start"
      ? place.x - pad
      : place.anchor === "end"
        ? place.x - inkW - pad
        : place.x - writing.w / 2;
  const top = place.y - (writing.baseline - BOARD_INK.middleAbove * px);
  const strokes = writing.plan.strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((p) => ({ ...p, x: p.x + left, y: p.y + top })),
  }));
  const piece = b.pieces.length;
  const wipes: { from: number; to: number }[] = [];
  if (options.backing) {
    const r = options.backing;
    into.push(
      s("rect", {
        class: "board-label-bg",
        x: num(r.x),
        y: num(r.y),
        width: num(r.w),
        height: num(r.h),
        rx: "3",
        ry: "3",
        "data-ink": String(piece),
        "data-wipe": String(wipes.length),
      }),
    );
    wipes.push({ from: 0, to: BOARD_INK.backingMs });
  }
  // The strokes share one group, which carries the halo behind the words.
  const words: LessonNode[] = [];
  inkNodes(
    b,
    strokes,
    piece,
    `board-ink ${colour} is-writing`,
    fill,
    words,
    true,
  );
  const opacity = opacityOf(b.el);
  if (words.length)
    into.push(
      s(
        "g",
        {
          class:
            tone === "board-ink-on-light"
              ? "board-ink-words is-on-light"
              : "board-ink-words",
          ...(opacity ? { opacity } : {}),
        },
        { children: words },
      ),
    );
  // The words as text no one sees, where the writing is: what a mark quoting
  // them finds and measures (src/live-parts.ts). The wiped characters below
  // are left out of that, so each letter is found once.
  into.push(
    s(
      "text",
      {
        class: "board-ink-quote",
        x: num(place.x),
        y: num(place.y),
        "text-anchor": place.anchor,
        "dominant-baseline": "central",
        "font-size": num(px),
      },
      { text },
    ),
  );
  for (const wipe of writing.wipes) {
    const attrs: Record<string, string> = {
      class: `board-ink-char ${colour}`,
      x: num(wipe.x + left + wipe.w / 2),
      y: num(wipe.y + top + wipe.h / 2),
      "text-anchor": "middle",
      "dominant-baseline": "central",
      "font-size": num(wipe.size),
      "data-ink": String(piece),
      "data-wipe": String(wipes.length),
    };
    if (fill) attrs.fill = fill;
    if (opacity) attrs.opacity = opacity;
    into.push(s("text", attrs, { text: wipe.text }));
    wipes.push({ from: wipe.from, to: wipe.to });
  }
  b.pieces.push({
    key: `${b.el.id}|${role}|${JSON.stringify({
      text,
      x: num(place.x),
      y: num(place.y),
      a: place.anchor,
      px,
      bold: options.bold === true,
      backing: options.backing ? true : false,
    })}|${lookKey(b, colour, fill)}`,
    strokes,
    wipes,
    duration: Math.max(
      writing.duration,
      options.backing ? BOARD_INK.backingMs : 0,
    ),
  });
}

/** The lines of a label on or in an element, centred on its layout. */
function labelPieces(
  b: Builder,
  item: ItemLayout,
  inside: boolean,
  onLight: boolean,
) {
  const label = item.label;
  if (!label) return;
  const into = inside ? b.shapes : b.texts;
  const tone = onLight ? "board-ink-on-light" : "board-ink-text";
  label.lines.forEach((line, k) => {
    const y =
      label.y + (k - (label.lines.length - 1) / 2) * BOARD_INK.lineHeight;
    // A label on a line has its knock-out behind it, as the plain board does.
    const backing =
      !inside && k === 0
        ? {
            x: label.box.x - 4,
            y: label.box.y - 4,
            w: label.box.w + 8,
            h: label.box.h + 8,
          }
        : undefined;
    wordsPiece(
      b,
      `label${k}`,
      line,
      { x: label.x, y, anchor: "middle" },
      BOARD_INK.labelPx,
      tone,
      {},
      into,
      backing ? { backing } : {},
    );
  });
}

const luminance = (hex: string) => {
  const c = [1, 3, 5].map((k) => {
    const v = parseInt(hex.slice(k, k + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

/** The cross on a crossed-out element, as the plain board draws it. */
function crossPieces(b: Builder, item: ItemLayout, mid: Point | undefined) {
  const el = b.el;
  const box = item.box;
  if (el.emphasis !== "cross" || !box || el.type === "callout") return;
  const h = BOARD_INK.crossHalf;
  const segments: [Point, Point][] = mid
    ? [
        [
          { x: mid.x - h, y: mid.y - h },
          { x: mid.x + h, y: mid.y + h },
        ],
        [
          { x: mid.x - h, y: mid.y + h },
          { x: mid.x + h, y: mid.y - h },
        ],
      ]
    : el.type === "line" || el.type === "connector" || el.type === "path"
      ? []
      : [
          [
            { x: box.x, y: box.y },
            { x: box.x + box.w, y: box.y + box.h },
          ],
          [
            { x: box.x, y: box.y + box.h },
            { x: box.x + box.w, y: box.y },
          ],
        ];
  segments.forEach(([from, to], k) =>
    penPiece(
      b,
      `cross${k}`,
      [from, to].map((p) => [num(p.x), num(p.y)]),
      strokePlan(
        "label-leader",
        { x1: from.x, y1: from.y, x2: to.x, y2: to.y },
        b.hand,
        `${el.id}:cross${k}`,
        {
          strokeWidth: 2.6,
        },
      ),
      "board-ink board-ink-cross",
      undefined,
      b.shapes,
    ),
  );
}

/** One element's nodes and ink pieces. */
export function elementInk(
  item: ItemLayout,
  hand: Hand,
):
  | { nodes: ElementNodes; pieces: InkPiece[]; bounds: Rect | undefined }
  | undefined {
  const el = item.element;
  // Nothing to see (the frame a macro adds): the plain board's nodes.
  if (isInvisible(el)) return undefined;
  // Bad path data is skipped, as the plain board skips it.
  if (el.type === "path" && !parsePath(el.d).ok) return undefined;
  const b: Builder = {
    hand,
    el,
    pieces: [],
    shapes: [],
    texts: [],
    bounds: [],
  };
  const width = widthOf(el);
  const look = shapeInk(el);
  // `stroke: "none"` has no outline or line, as on the plain board.
  const pen = el.stroke !== "none";
  const clockwise = hand.circleDirection === "clockwise";
  let mid: Point | undefined;
  switch (el.type) {
    case "rect": {
      const ideal = { x: el.x, y: el.y, w: el.w, h: el.h };
      const under = b.shapes.length;
      const corners = cornerRadii(el);
      const rounded = corners.rx > 0;
      if (pen)
        penPiece(
          b,
          "outline",
          {
            ...ideal,
            width,
            ...(rounded ? { rx: corners.rx, ry: corners.ry } : {}),
            ...(el.dash === true ? { dash: true } : {}),
          },
          outlinePlan(
            b,
            "box",
            ideal,
            () => rectLoop(el, clockwise),
            rounded,
            width,
          ),
          look.cls,
          look.fill,
          b.shapes,
        );
      fillPiece(
        b,
        fillNode(el, "rect", {
          x: num(el.x),
          y: num(el.y),
          width: num(el.w),
          height: num(el.h),
          rx: num(el.rx ?? 0),
          ry: num(el.rx ?? 0),
        }),
        // The key carries the corners as the outline's does: a fill whose
        // corners change is new ink, wiped in again.
        rounded ? { ...ideal, rx: corners.rx, ry: corners.ry } : ideal,
        under,
      );
      break;
    }
    case "ellipse": {
      const ideal = { cx: el.cx, cy: el.cy, rx: el.rx, ry: el.ry };
      const under = b.shapes.length;
      if (pen)
        penPiece(
          b,
          "outline",
          { ...ideal, width, ...(el.dash === true ? { dash: true } : {}) },
          outlinePlan(
            b,
            "circle",
            ideal,
            () => ellipseLoop(el, clockwise),
            false,
            width,
          ),
          look.cls,
          look.fill,
          b.shapes,
        );
      fillPiece(
        b,
        fillNode(el, "ellipse", {
          cx: num(el.cx),
          cy: num(el.cy),
          rx: num(el.rx),
          ry: num(el.ry),
        }),
        ideal,
        under,
      );
      break;
    }
    case "polygon": {
      const points = el.points.map(([x, y]) => ({ x, y }));
      const closed = el.closed !== false;
      if (closed && points.length >= 3) {
        const ideal = { points, closed: true };
        const under = b.shapes.length;
        if (pen)
          penPiece(
            b,
            "outline",
            {
              points: el.points,
              width,
              ...(el.dash === true ? { dash: true } : {}),
            },
            outlinePlan(
              b,
              "box",
              ideal,
              () => polygonLoop(points, clockwise),
              false,
              width,
            ),
            look.cls,
            look.fill,
            b.shapes,
          );
        fillPiece(
          b,
          fillNode(el, "polygon", {
            points: el.points.map(([x, y]) => `${num(x)},${num(y)}`).join(" "),
          }),
          el.points,
          under,
        );
      } else if (pen) lineInk(b, "outline", points, undefined, b.shapes);
      break;
    }
    case "line":
      mid = { x: (el.x1 + el.x2) / 2, y: (el.y1 + el.y2) / 2 };
      if (pen)
        lineInk(
          b,
          "line",
          [
            { x: el.x1, y: el.y1 },
            { x: el.x2, y: el.y2 },
          ],
          el.arrow,
          b.shapes,
        );
      break;
    case "path": {
      const subpaths = pathPoints(el.d);
      const last = subpaths.length - 1;
      // The start head goes at the path's first point, the end head at its
      // last, as the plain board's markers do.
      const starts = el.arrow === "start" || el.arrow === "both";
      const ends = el.arrow === "end" || el.arrow === "both";
      const arrowOf = (k: number) => {
        const s0 = starts && k === 0;
        const e0 = ends && k === last;
        return s0 && e0 ? "both" : s0 ? "start" : e0 ? "end" : undefined;
      };
      const under = b.shapes.length;
      if (pen)
        subpaths.forEach((points, k) =>
          lineInk(b, `path${k}`, points, arrowOf(k), b.shapes),
        );
      fillPiece(b, fillNode(el, "path", { d: el.d }), el.d, under);
      const parsed = parsePath(el.d);
      if (parsed.ok && parsed.points.length > 0)
        mid = parsed.points[Math.floor((parsed.points.length - 1) / 2)];
      break;
    }
    case "connector": {
      const c = item.connector;
      if (!c) return undefined;
      const points = c.d
        ? (pathPoints(c.d)[0] ?? [])
        : [
            { x: c.x1, y: c.y1 },
            { x: c.x2, y: c.y2 },
          ];
      if (pen) lineInk(b, "route", points, el.arrow ?? "end", b.shapes);
      mid = { x: c.mx, y: c.my };
      break;
    }
    case "text": {
      const paint = inkPaint(el.color);
      wordsPiece(
        b,
        "text",
        el.text,
        { x: el.x, y: el.y, anchor: el.anchor ?? "start" },
        textSize(el),
        "board-ink-text",
        paint,
        b.texts,
        el.bold === true ? { bold: true } : {},
      );
      break;
    }
    case "callout": {
      const c = item.callout;
      if (!c) return undefined;
      const leader = [
        { x: c.leader.x1, y: c.leader.y1 },
        { x: c.leader.x2, y: c.leader.y2 },
      ];
      lineInk(b, "leader", leader, undefined, b.texts, {
        cls: "board-ink board-ink-muted",
        fill: undefined,
      });
      wordsPiece(
        b,
        "text",
        el.text,
        { x: c.x, y: c.y, anchor: c.anchor },
        BOARD_INK.labelPx,
        "board-ink-muted",
        {},
        b.texts,
        {
          backing: {
            x: c.box.x - 4,
            y: c.box.y - 4,
            w: c.box.w + 8,
            h: c.box.h + 8,
          },
        },
      );
      break;
    }
    default:
      return undefined;
  }
  const isShape =
    el.type === "rect" || el.type === "ellipse" || el.type === "polygon";
  const onLight =
    isShape &&
    typeof el.fill === "string" &&
    HEX.test(el.fill) &&
    luminance(el.fill) > 0.5;
  labelPieces(b, item, isShape, onLight);
  crossPieces(b, item, mid);
  const bounds = rectsUnion([...b.bounds, ...(item.box ? [item.box] : [])]);
  // The element's whole extent, drawn or not yet: what a mark on it measures,
  // so a mark made while it is still being drawn lands where it will be.
  if (bounds)
    b.shapes.unshift(
      s("rect", {
        class: "board-ink-extent",
        x: num(bounds.x),
        y: num(bounds.y),
        width: num(bounds.w),
        height: num(bounds.h),
        fill: "none",
        stroke: "none",
      }),
    );
  return {
    nodes: { shapes: b.shapes, texts: b.texts },
    pieces: b.pieces,
    bounds,
  };
}

/** A board's `ink` option for one hand, keeping what it drew. */
export function createBoardInk(hand: Hand): BoardInk {
  let drawn: ElementInk[] = [];
  return {
    ink(item) {
      const made = elementInk(item, hand);
      if (!made) return undefined;
      drawn.push({
        index: item.index,
        id: item.element.id,
        pieces: made.pieces,
      });
      return made.nodes;
    },
    elements: () => [...drawn].sort((a, z) => a.index - z.index),
    reset() {
      drawn = [];
    },
  };
}

// ---------------------------------------------------------------------------
// The order a change was written in
// ---------------------------------------------------------------------------

/**
 * The ids of the elements a board's ops touched from op `from` on (added,
 * changed, or hanging on one that was: a connector or callout comes right
 * after what it hangs on), in the order the ops touched them first. The elements left as they were are not listed.
 */
export function touchedInOrder(
  ops: readonly BoardOp[],
  from: number,
): string[] {
  let elements: BoardElement[] = [];
  try {
    elements = applyChange([], { ops: ops.slice(0, from) } as never, "tutor");
  } catch {
    elements = [];
  }
  const order: string[] = [];
  const seen = new Map(elements.map((el) => [el.id, JSON.stringify(el)]));
  for (const op of ops.slice(from)) {
    try {
      elements = applyChange(elements, { ops: [op] } as never, "tutor");
    } catch {
      continue;
    }
    const touched: string[] = [];
    for (const el of elements) {
      const now = JSON.stringify(el);
      if (seen.get(el.id) === now) continue;
      seen.set(el.id, now);
      touched.push(el.id);
    }
    // What hangs on a touched element (a connector's ends, a callout's
    // target) may have moved with it: it comes right after.
    const hangsOn = (ref: unknown, id: string) =>
      typeof ref === "string" && (ref === id || ref.startsWith(`${id}.`));
    for (const id of [...touched])
      for (const el of elements) {
        const refs =
          el.type === "connector"
            ? [el.from, el.to]
            : el.type === "callout"
              ? [el.target]
              : [];
        if (refs.some((ref) => hangsOn(ref, id)) && !touched.includes(el.id))
          touched.push(el.id);
      }
    for (const id of touched) if (!order.includes(id)) order.push(id);
  }
  return order;
}
