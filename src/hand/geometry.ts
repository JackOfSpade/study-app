/**
 * The measuring half of drawing: where a mark goes, before any hand draws it.
 *
 * Everything here is a pure function over rectangles and points in overlay pixels (x right, y down, the overlay's
 * own top-left as origin). Nothing reads the DOM: the overlay measures elements and text ranges, hands the
 * rectangles in, and gets back shapes, segments and anchors the hand model then deforms and times. Keeping the two
 * apart is what lets a mark redraw identically after a resize: the geometry is recomputed from fresh rectangles and
 * the hand's deformation is reseeded from the mark's id.
 *
 * The enclosing shapes, the label placement, the on-target verdict and the stroke-inflated bounds are translated
 * from the native AI-Chalkboard app (Swift), with its numeric test cases ported to `tests/hand-geometry.test.ts`.
 * Each translated function names its Swift source. The text-line functions (underline, highlight, strike, bracket,
 * arrow) have no native counterpart, because the native app marks controls on a screen and never wrapped text.
 */

export interface Point {
  x: number;
  y: number;
}

/** A rectangle in overlay pixels. `x`,`y` is the top-left corner. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

/** An empty stretch across a run of printed text, `x` to `x + w` (a word
 * space, or the room between two pieces of a line). */
export interface RunGap {
  x: number;
  w: number;
}

/** A box of what is printed. A run of text carries `gaps`, the word spaces
 * in it (empty for a single word): a line drawn through the run must pass
 * through one of them, or it would strike out the letters. A box without
 * `gaps` (a picture, figure ink) has no such spaces known. */
export interface PrintedRect extends Rect {
  gaps?: readonly RunGap[];
}

/** A straight stroke from (x1, y1) to (x2, y2). */
export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Every tunable number of the measuring half, in one table so the by-eye pass on the hand lab page changes one
 * place. Values the native app fixed are marked with their Swift source and must not drift from it without the
 * ported tests changing too.
 */
export const GEOMETRY = {
  /** Largest coordinate or extent accepted (DrawingDefaults.swift, `maxCoordinateMagnitudePx`). */
  maxCoordinate: 10_000_000,
  /** Space left between a target and the shape drawn round it (`highlight_element`'s default `padding_px`). */
  outlinePadding: 8,
  /**
   * A ring is only used while the target's long side is at most this many times its short side. Past that a ring
   * sized to the diagonal would swallow the lines above and below a line of text, so an ellipse is used instead.
   */
  ringMaxAspect: 1.6,
  /** Past this the ellipse is a sliver with needle ends no hand draws; a rounded box is used instead. */
  ellipseMaxAspect: 16,
  /** Corner radius of the rounded box, shrunk to fit a small target. */
  boxCornerRadius: 6,
  /** Fewest and most outline samples `outlinePoints` will return, and what it returns when not told. */
  outlinePointsMin: 8,
  outlinePointsMax: 720,
  outlinePointsDefault: 48,
  /** Gap kept between a label and anything it must not touch (AnnotationCollisionLayout.swift, `padding`). */
  labelGap: 8,
  /** Most positions the label search will look at (AnnotationCollisionLayout.swift, `maximumCandidates`). */
  labelMaxCandidates: 512,
  /** Share of the target a mark must cover to count as on it (AnnotationGeometryVerdict.swift). */
  onTargetCoverage: 0.9,
  /** Two rectangles are on one text line when they overlap vertically by this share of the shorter one. */
  lineOverlapRatio: 0.5,
  /**
   * ...and the shorter is at least this share of the taller. A box several lines tall (a whole paragraph the range
   * happened to report) must not be taken for part of the first line it covers.
   */
  lineHeightRatioMin: 0.4,
  /**
   * Rectangles on one line join into one run when the gap between them is at most this many line heights (and
   * never less than `runMergeGapMin`). Wide enough to bridge a space or an inline code chip, narrow enough that two
   * separate words named on one line stay two marks.
   */
  runMergeGapRatio: 1.5,
  runMergeGapMin: 4,
  /** How far below the bottom of the text box an underline runs. */
  underlineOffset: 2,
  /** How far a highlight band reaches past the first and last letter. */
  highlightPadX: 2,
  /**
   * How far down the text box a strike runs, as a share of its height. A little below the middle, because the box
   * includes room above the letters for accents and the strike should cross the middle of lower-case letters.
   */
  strikeHeightRatio: 0.56,
  /** A bracket's distance from the box it embraces, and the length of its two end hooks. */
  bracketGap: 5,
  bracketDepth: 7,
  /** Space between an arrow's ends and the things it joins. */
  arrowGap: 6,
  /** An arrow shorter than this cannot show a head and a shaft; the route goes round instead. */
  arrowMinLength: 16,
  /** How far an arrow bows sideways: a share of its length, kept between the two limits. */
  arrowBowRatio: 0.18,
  arrowBowMin: 8,
  arrowBowMax: 56,
  /** The same for an arrow that has to arc outside two targets that touch or overlap. */
  arrowLoopRatio: 0.5,
  /** Points checked along a candidate arrow to see what it crosses. */
  arrowSamples: 16,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Rectangles
// ---------------------------------------------------------------------------------------------------------------

const left = (r: Rect) => Math.min(r.x, r.x + r.w);
const right = (r: Rect) => Math.max(r.x, r.x + r.w);
const top = (r: Rect) => Math.min(r.y, r.y + r.h);
const bottom = (r: Rect) => Math.max(r.y, r.y + r.h);
const midX = (r: Rect) => r.x + r.w / 2;
const midY = (r: Rect) => r.y + r.h / 2;

function isFiniteRect(r: Rect | undefined | null): r is Rect {
  return (
    !!r &&
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.w) &&
    Number.isFinite(r.h)
  );
}

/** Finite with positive area (AnnotationCollisionLayout.swift, `isUsable`). */
function isUsableRect(r: Rect | undefined | null): r is Rect {
  return isFiniteRect(r) && r.w > 0 && r.h > 0;
}

/**
 * Whether two rectangles share any area. Rectangles that only touch along an edge do not intersect: nothing is
 * painted twice on a shared edge, and a moved label gets its gap separately.
 * Translated from AnnotationCollisionLayout.swift, `intersects`.
 */
export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    left(a) < right(b) &&
    right(a) > left(b) &&
    top(a) < bottom(b) &&
    bottom(a) > top(b)
  );
}

/**
 * Whether every edge of `inner` falls within `outer` (edges may coincide).
 * Translated from AnnotationCollisionLayout.swift, `contains`.
 */
export function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    left(inner) >= left(outer) &&
    right(inner) <= right(outer) &&
    top(inner) >= top(outer) &&
    bottom(inner) <= bottom(outer)
  );
}

/**
 * The smallest rectangle holding all the given ones, or undefined when none can be measured. A rectangle with a
 * non-finite number is skipped rather than poisoning the result, because the list usually comes from live layout
 * where one element may have vanished between measuring and drawing.
 * Translated from PaintedBounds.swift (`unioned`, and the `.batch` case that skips items with no bounds).
 */
export function rectsUnion(
  rects: ReadonlyArray<Rect | undefined | null>,
): Rect | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (!isFiniteRect(r)) continue;
    minX = Math.min(minX, left(r));
    minY = Math.min(minY, top(r));
    maxX = Math.max(maxX, right(r));
    maxY = Math.max(maxY, bottom(r));
  }
  if (minX === Infinity) return undefined;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * What a stroke through the given points actually paints: their box grown by half the stroke width on every side
 * (half the pen width beside each segment, and the same again past each end for the round caps). Without the
 * growth a flat stroke has a box of no height, which then covers nothing and is judged off its target.
 * Undefined when there are no points or one is not a finite number. A stroke width that is zero, negative or not
 * finite adds nothing.
 * Translated from PaintedBounds.swift, the `.vectorPath` case of `paintedBounds(of:)`.
 */
export function paintedBounds(
  points: ReadonlyArray<Point>,
  strokeWidth: number,
): Rect | undefined {
  if (points.length === 0) return undefined;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return undefined;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const box = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 0) return box;
  const inset = strokeWidth / 2;
  return {
    x: box.x - inset,
    y: box.y - inset,
    w: box.w + strokeWidth,
    h: box.h + strokeWidth,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Enclosing shapes
// ---------------------------------------------------------------------------------------------------------------

/** A ring (`rx === ry`) or an ellipse, by centre and radii. */
export interface EllipseShape {
  kind: "ring" | "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

/** A box with rounded corners. `radius` may be 0. */
export interface BoxShape {
  kind: "box";
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
}

export type OutlineShape = EllipseShape | BoxShape;

const withinLimit = (...values: number[]) =>
  values.every(
    (v) => Number.isFinite(v) && Math.abs(v) <= GEOMETRY.maxCoordinate,
  );

/**
 * The target grown by `padding` on every side, or undefined when that is not something a shape can be drawn round:
 * a non-finite or oversized number, a negative padding, or no extent left.
 * Translated from HighlightOutlineGeometry.swift, the first guard of `pathData`. (The native tool rejects a
 * negative padding one layer up, in its argument parsing; here it is the same check.)
 */
function paddedTarget(target: Rect, padding: number): Rect | undefined {
  if (!isFiniteRect(target) || !Number.isFinite(padding) || padding < 0) {
    return undefined;
  }
  const padded = {
    x: target.x - padding,
    y: target.y - padding,
    w: target.w + 2 * padding,
    h: target.h + 2 * padding,
  };
  if (!withinLimit(padded.x, padded.y, padded.w, padded.h)) return undefined;
  if (padded.w <= 0 || padded.h <= 0) return undefined;
  return padded;
}

/**
 * The radius of a ring round a `w` by `h` target: half the diagonal plus the padding. That is the tightest circle
 * that stays `padding` away from every point of the target. Half the longer padded side, the obvious formula,
 * only reaches the middle of each edge and passes through the corners of a square target.
 * Translated from HighlightOutlineGeometry.swift, `circleRadius`.
 */
export function ringRadius(w: number, h: number, padding: number): number {
  return Math.hypot(w, h) / 2 + padding;
}

/**
 * A ring centred on the target that keeps every corner at least `padding` inside it.
 * Translated from HighlightOutlineGeometry.swift, the `.circle` case of `pathData` and `rawPathData`.
 */
export function ringAround(
  target: Rect,
  padding: number = GEOMETRY.outlinePadding,
): EllipseShape | undefined {
  const padded = paddedTarget(target, padding);
  if (!padded) return undefined;
  // From the target itself, not the padded box: see `ringRadius`.
  const r = ringRadius(target.w, target.h, padding);
  const cx = midX(padded);
  const cy = midY(padded);
  if (!withinLimit(cx, cy, r) || r <= 0) return undefined;
  return { kind: "ring", cx, cy, rx: r, ry: r };
}

/**
 * The ellipse that fits inside the padded target, touching the middle of each side. It traces the outline of
 * something already round or pill-shaped; on a rectangular target it cuts the corners, so marks that must contain
 * their target use `enclosingEllipse`.
 * Translated from HighlightOutlineGeometry.swift, the `.ellipse` case of `pathData` and `rawPathData`.
 */
export function inscribedEllipse(
  target: Rect,
  padding: number = GEOMETRY.outlinePadding,
): EllipseShape | undefined {
  const padded = paddedTarget(target, padding);
  if (!padded) return undefined;
  const cx = midX(padded);
  const cy = midY(padded);
  const rx = padded.w / 2;
  const ry = padded.h / 2;
  if (!withinLimit(cx, cy, rx, ry) || rx <= 0 || ry <= 0) return undefined;
  return { kind: "ellipse", cx, cy, rx, ry };
}

/**
 * The smallest-area ellipse that contains the padded target: it passes through the padded box's four corners, so
 * its radii are the padded half-sides times the square root of two. Because the padded box lies inside it, every
 * point of the target is at least `padding` from the line. Not in the native app, whose ellipse is the inscribed
 * one; a circled phrase must not have its first and last letters cut.
 */
export function enclosingEllipse(
  target: Rect,
  padding: number = GEOMETRY.outlinePadding,
): EllipseShape | undefined {
  const padded = paddedTarget(target, padding);
  if (!padded) return undefined;
  const cx = midX(padded);
  const cy = midY(padded);
  const rx = (padded.w / 2) * Math.SQRT2;
  const ry = (padded.h / 2) * Math.SQRT2;
  if (!withinLimit(cx, cy, rx, ry) || rx <= 0 || ry <= 0) return undefined;
  return { kind: "ellipse", cx, cy, rx, ry };
}

/**
 * The padded target as a box, corners rounded by `radius` (never more than half its shorter side).
 * Translated from HighlightOutlineGeometry.swift, the `.rect` case of `pathData` and `rawPathData`; the rounding
 * is added here because a hand never draws a square corner.
 */
export function boxAround(
  target: Rect,
  padding: number = GEOMETRY.outlinePadding,
  radius: number = GEOMETRY.boxCornerRadius,
): BoxShape | undefined {
  const padded = paddedTarget(target, padding);
  if (!padded) return undefined;
  const r = Number.isFinite(radius)
    ? Math.max(0, Math.min(radius, padded.w / 2, padded.h / 2))
    : 0;
  return { kind: "box", ...padded, radius: r };
}

export interface EnclosingOptions {
  /** The shape asked for. "auto" (the default) is a ring where one fits. */
  prefer?: "auto" | "ring" | "ellipse" | "box";
  padding?: number;
}

/**
 * One shape round one target, or round several taken together (their union). The shape asked for is kept only
 * while it stays sensible for the target's proportions:
 *
 * - a ring, or "auto", gives a ring while the long side is at most `ringMaxAspect` times the short one, because a
 *   ring is sized to the diagonal and round a line of code it would cover the lines above and below;
 * - past that, and for "ellipse", an enclosing ellipse, up to `ellipseMaxAspect`;
 * - past that, and for "box", a rounded box.
 *
 * Undefined when there is nothing measurable to enclose.
 */
export function enclosingShape(
  targets: Rect | ReadonlyArray<Rect>,
  options: EnclosingOptions = {},
): OutlineShape | undefined {
  const list = (
    Array.isArray(targets) ? targets : [targets]
  ) as ReadonlyArray<Rect>;
  const target = rectsUnion(list);
  if (!target) return undefined;
  const padding = options.padding ?? GEOMETRY.outlinePadding;
  const prefer = options.prefer ?? "auto";
  if (prefer === "box") return boxAround(target, padding);
  const long = Math.max(target.w, target.h);
  const short = Math.min(target.w, target.h);
  // A target with no extent one way is infinitely thin; it takes the last shape in the ladder.
  const aspect = short > 0 ? long / short : Infinity;
  if (prefer !== "ellipse" && aspect <= GEOMETRY.ringMaxAspect) {
    return ringAround(target, padding);
  }
  if (aspect <= GEOMETRY.ellipseMaxAspect) {
    return enclosingEllipse(target, padding);
  }
  return boxAround(target, padding);
}

/** The box a shape's line runs along (before any stroke width). */
export function shapeBounds(shape: OutlineShape): Rect {
  if (shape.kind === "box") {
    return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
  }
  return {
    x: shape.cx - shape.rx,
    y: shape.cy - shape.ry,
    w: 2 * shape.rx,
    h: 2 * shape.ry,
  };
}

/** A closed outline as the hand model receives it. */
export interface Outline {
  /** `n` points round the shape in drawing order. The outline closes from the last point back to the first. */
  points: Point[];
  closed: true;
  center: Point;
  /** Length of the true outline in pixels (an ellipse's by Ramanujan's approximation). */
  length: number;
  /**
   * Where the outline turns sharply, each as a share (0 to 1) of the way round from the first point. Empty for a
   * ring or ellipse; the four corner middles for a box. The hand slows down there.
   */
  corners: number[];
}

/**
 * Sample points round a shape, for the hand model to deform. Not an SVG string: the hand needs positions it can
 * push about, and it builds its own path afterwards.
 *
 * A ring or ellipse is traced the way the native app traces it: from the left-most point, through the bottom, to
 * the right-most point, and back over the top (two half-arcs; on screen that is anticlockwise). The samples are
 * evenly spaced in angle, so with `n` a multiple of four the four extreme points are hit exactly.
 * Translated from MCPToolHandlers+Shape.swift, `ellipsePathData`
 * (`M cx-rx cy A rx ry 0 1 0 cx+rx cy A rx ry 0 1 0 cx-rx cy Z`).
 *
 * A box is traced from the start of its top edge, clockwise, evenly spaced along its length, as the native rect
 * path (`M x y H x+w V y+h H x Z`, HighlightOutlineGeometry.swift) runs.
 */
export function outlinePoints(
  shape: OutlineShape,
  n: number = GEOMETRY.outlinePointsDefault,
): Outline {
  const count = Math.max(
    GEOMETRY.outlinePointsMin,
    Math.min(
      GEOMETRY.outlinePointsMax,
      Number.isFinite(n) ? Math.floor(n) : GEOMETRY.outlinePointsDefault,
    ),
  );
  if (shape.kind === "box") return boxOutline(shape, count);
  const { cx, cy, rx, ry } = shape;
  const points: Point[] = [];
  for (let i = 0; i < count; i += 1) {
    // Sweep flag 0 with y pointing down: the angle falls from pi, so the first quarter turn reaches the bottom.
    const angle = Math.PI - (2 * Math.PI * i) / count;
    points.push({
      x: cx + rx * Math.cos(angle),
      y: cy + ry * Math.sin(angle),
    });
  }
  const sum = rx + ry;
  const hTerm = sum > 0 ? ((rx - ry) * (rx - ry)) / (sum * sum) : 0;
  const length =
    Math.PI * sum * (1 + (3 * hTerm) / (10 + Math.sqrt(4 - 3 * hTerm)));
  return {
    points,
    closed: true,
    center: { x: cx, y: cy },
    length,
    corners: [],
  };
}

function boxOutline(shape: BoxShape, count: number): Outline {
  const { x, y, w, h } = shape;
  const r = Math.max(0, Math.min(shape.radius, w / 2, h / 2));
  const straightW = w - 2 * r;
  const straightH = h - 2 * r;
  const arc = (Math.PI * r) / 2;
  // Eight pieces in drawing order: top edge, top-right corner, right edge, and so on round.
  const pieces: Array<{ length: number; at: (t: number) => Point }> = [
    { length: straightW, at: (t) => ({ x: x + r + straightW * t, y }) },
    { length: arc, at: (t) => corner(x + w - r, y + r, -Math.PI / 2, t) },
    { length: straightH, at: (t) => ({ x: x + w, y: y + r + straightH * t }) },
    { length: arc, at: (t) => corner(x + w - r, y + h - r, 0, t) },
    {
      length: straightW,
      at: (t) => ({ x: x + w - r - straightW * t, y: y + h }),
    },
    { length: arc, at: (t) => corner(x + r, y + h - r, Math.PI / 2, t) },
    { length: straightH, at: (t) => ({ x, y: y + h - r - straightH * t }) },
    { length: arc, at: (t) => corner(x + r, y + r, Math.PI, t) },
  ];
  function corner(cx: number, cy: number, from: number, t: number): Point {
    const angle = from + (Math.PI / 2) * t;
    return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
  }
  const length = pieces.reduce((total, piece) => total + piece.length, 0);
  const points: Point[] = [];
  for (let i = 0; i < count; i += 1) {
    let distance = length > 0 ? (length * i) / count : 0;
    let placed: Point | undefined;
    for (const piece of pieces) {
      if (distance <= piece.length && piece.length > 0) {
        placed = piece.at(distance / piece.length);
        break;
      }
      distance -= piece.length;
    }
    points.push(placed ?? { x: x + r, y });
  }
  const corners: number[] = [];
  let walked = 0;
  pieces.forEach((piece, index) => {
    if (index % 2 === 1) {
      corners.push(length > 0 ? (walked + piece.length / 2) / length : 0);
    }
    walked += piece.length;
  });
  return {
    points,
    closed: true,
    center: { x: x + w / 2, y: y + h / 2 },
    length,
    corners,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Label placement
// ---------------------------------------------------------------------------------------------------------------

export type Side = "below" | "above" | "right" | "left";

/** Which way a rectangle was first moved to get clear, or "unchanged" when it was clear where proposed. */
export type Placement = "unchanged" | Side;

export interface Resolution {
  proposed: Rect;
  placed: Rect;
  placement: Placement;
  /** `placed` minus `proposed`. */
  offset: Point;
}

export interface ResolveOptions {
  /** Gap left between a moved rectangle and what it moved away from. Default `GEOMETRY.labelGap`. */
  padding?: number;
  /** The rectangle the result must stay inside. */
  within?: Rect;
}

/** The tie-break order, and the order new positions are tried in (AnnotationCollisionLayout.swift). */
const SIDE_ORDER: readonly Side[] = ["below", "above", "right", "left"];

const placementRank = (placement: Placement) =>
  placement === "unchanged" ? 0 : SIDE_ORDER.indexOf(placement) + 1;

interface Candidate {
  rect: Rect;
  placement: Placement;
}

const rectKey = (r: Rect) => `${r.x},${r.y},${r.w},${r.h}`;

/**
 * The search itself, returning how many positions it looked at so `placeLabel` can share one budget between the
 * sides it tries.
 */
function searchPlacement(
  proposed: Rect,
  rawAvoided: ReadonlyArray<Rect>,
  padding: number,
  within: Rect | undefined,
  maxCandidates: number,
): { resolution: Resolution | undefined; visited: number } {
  if (!isUsableRect(proposed) || !Number.isFinite(padding) || padding < 0) {
    return { resolution: undefined, visited: 0 };
  }
  if (within !== undefined && !isUsableRect(within)) {
    return { resolution: undefined, visited: 0 };
  }
  // An avoided rectangle with no area cannot overlap anything, and one that cannot be measured is skipped: the
  // list comes from live layout, where an item may have gone between measuring and placing.
  const avoided = rawAvoided.filter(isUsableRect);
  const inside = (candidate: Rect) =>
    within === undefined || rectContains(within, candidate);
  const acceptable = (candidate: Rect) =>
    inside(candidate) &&
    !avoided.some((obstacle) => rectsIntersect(candidate, obstacle));
  const resolved = (rect: Rect, placement: Placement): Resolution => ({
    proposed,
    placed: rect,
    placement,
    offset: { x: rect.x - proposed.x, y: rect.y - proposed.y },
  });

  if (acceptable(proposed)) {
    return { resolution: resolved(proposed, "unchanged"), visited: 1 };
  }

  const pending: Candidate[] = [];
  const visited = new Set<string>([rectKey(proposed)]);
  const accepted: Candidate[] = [];

  // A candidate only has to move one edge just past the thing it hits. Further hits are expanded the same way,
  // which walks a label down a stack of obstacles while keeping the search local and repeatable.
  const appendCandidates = (candidate: Candidate, obstacle: Rect) => {
    const positions: Record<Side, Point> = {
      below: { x: candidate.rect.x, y: bottom(obstacle) + padding },
      above: {
        x: candidate.rect.x,
        y: top(obstacle) - padding - candidate.rect.h,
      },
      right: { x: right(obstacle) + padding, y: candidate.rect.y },
      left: {
        x: left(obstacle) - padding - candidate.rect.w,
        y: candidate.rect.y,
      },
    };
    for (const side of SIDE_ORDER) {
      if (visited.size >= maxCandidates) break;
      const rect = {
        ...positions[side],
        w: candidate.rect.w,
        h: candidate.rect.h,
      };
      const key = rectKey(rect);
      if (visited.has(key)) continue;
      visited.add(key);
      // Keep the first direction moved, even when a later obstacle needs a second nudge.
      pending.push({
        rect,
        placement:
          candidate.placement === "unchanged" ? side : candidate.placement,
      });
    }
  };

  const initial: Candidate = { rect: proposed, placement: "unchanged" };
  for (const obstacle of avoided) {
    if (rectsIntersect(proposed, obstacle)) appendCandidates(initial, obstacle);
  }

  let cursor = 0;
  while (cursor < pending.length && visited.size <= maxCandidates) {
    const candidate = pending[cursor];
    cursor += 1;
    if (acceptable(candidate.rect)) {
      accepted.push(candidate);
      continue;
    }
    // A candidate outside the allowed rectangle cannot get back in by moving further the same way.
    if (!inside(candidate.rect)) continue;
    const obstacle = avoided.find((o) => rectsIntersect(candidate.rect, o));
    if (!obstacle) continue;
    appendCandidates(candidate, obstacle);
  }

  // Least movement wins; then below, above, right, left; then the higher and the more leftward position, so the
  // answer never depends on the order the obstacles were listed in.
  const distance = (c: Candidate) =>
    Math.abs(c.rect.x - proposed.x) + Math.abs(c.rect.y - proposed.y);
  let best: Candidate | undefined;
  for (const candidate of accepted) {
    if (!best) {
      best = candidate;
      continue;
    }
    const byDistance = distance(candidate) - distance(best);
    const byRank =
      placementRank(candidate.placement) - placementRank(best.placement);
    const byY = candidate.rect.y - best.rect.y;
    const byX = candidate.rect.x - best.rect.x;
    const order =
      byDistance !== 0
        ? byDistance
        : byRank !== 0
          ? byRank
          : byY !== 0
            ? byY
            : byX;
    if (order < 0) best = candidate;
  }
  return {
    resolution: best ? resolved(best.rect, best.placement) : undefined,
    visited: visited.size,
  };
}

/**
 * Finds a nearby position for an already-sized rectangle where it overlaps none of `avoiding` and, when given,
 * stays inside `within`. Returns undefined when the input cannot be measured or no position was found.
 *
 * The search is bounded (`GEOMETRY.labelMaxCandidates` positions). Every position it returns has been checked
 * against every avoided rectangle, so running out of budget can only give undefined, never an overlap.
 * Translated from AnnotationCollisionLayout.swift, `resolve(proposed:avoiding:padding:within:)`.
 */
export function resolvePlacement(
  proposed: Rect,
  avoiding: ReadonlyArray<Rect>,
  options: ResolveOptions = {},
): Resolution | undefined {
  return searchPlacement(
    proposed,
    avoiding,
    options.padding ?? GEOMETRY.labelGap,
    options.within,
    GEOMETRY.labelMaxCandidates,
  ).resolution;
}

export interface LabelPlacement extends Rect {
  /** The side of the target the label ended up on. */
  side: Side;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);

/** Where a label of this size sits beside the target on one side, centred along that side, one gap away. */
function besideTarget(
  target: Rect,
  label: Size,
  side: Side,
  gap: number,
): Rect {
  const size = { w: label.w, h: label.h };
  switch (side) {
    case "below":
      return {
        x: midX(target) - label.w / 2,
        y: bottom(target) + gap,
        ...size,
      };
    case "above":
      return {
        x: midX(target) - label.w / 2,
        y: top(target) - gap - label.h,
        ...size,
      };
    case "right":
      return { x: right(target) + gap, y: midY(target) - label.h / 2, ...size };
    case "left":
      return {
        x: left(target) - gap - label.w,
        y: midY(target) - label.h / 2,
        ...size,
      };
  }
}

function sideOfTarget(placed: Rect, target: Rect, fallback: Side): Side {
  if (top(placed) >= bottom(target)) return "below";
  if (bottom(placed) <= top(target)) return "above";
  if (left(placed) >= right(target)) return "right";
  if (right(placed) <= left(target)) return "left";
  return fallback;
}

/**
 * Where to write a label for a target: beside it, clear of the target itself and of every obstacle, and inside
 * `bounds`. Returns undefined when there is no such place; it never returns a position that overlaps.
 *
 * The preferred side is tried first, then below, above, right and left (the native order). Each side is first
 * tried as it stands, slid along the target's edge to stay inside the bounds. Only if no side is free does the
 * bounded search run from each side in turn, sharing one budget of `GEOMETRY.labelMaxCandidates` positions, and
 * the result that moved least is taken. Only if that search finds nothing is every candidate position in the
 * bounds looked at (`nearestFreeSpot`), so undefined means there is truly no room, not that the search gave up.
 *
 * Built on AnnotationCollisionLayout.swift (`resolve`). The native app is handed a proposed position by its
 * caller; here the proposal is worked out from the target, because the tutor names a part and never a position.
 */
export function placeLabel(
  target: Rect,
  labelSize: Size,
  obstacles: ReadonlyArray<Rect>,
  bounds: Rect,
  preferredSide?: Side,
): LabelPlacement | undefined {
  if (!isFiniteRect(target) || !isUsableRect(bounds)) return undefined;
  if (
    !labelSize ||
    !Number.isFinite(labelSize.w) ||
    !Number.isFinite(labelSize.h) ||
    labelSize.w <= 0 ||
    labelSize.h <= 0
  ) {
    return undefined;
  }
  if (labelSize.w > bounds.w || labelSize.h > bounds.h) return undefined;

  const gap = GEOMETRY.labelGap;
  const avoiding = [target, ...obstacles].filter(isUsableRect);
  const sides: Side[] =
    preferredSide && SIDE_ORDER.includes(preferredSide)
      ? [preferredSide, ...SIDE_ORDER.filter((side) => side !== preferredSide)]
      : [...SIDE_ORDER];
  const free = (rect: Rect) =>
    rectContains(bounds, rect) &&
    !avoiding.some((obstacle) => rectsIntersect(rect, obstacle));
  const clampX = (x: number) =>
    clamp(x, left(bounds), right(bounds) - labelSize.w);
  const clampY = (y: number) =>
    clamp(y, top(bounds), bottom(bounds) - labelSize.h);
  const placedAt = (rect: Rect, side: Side): LabelPlacement => ({
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    side: sideOfTarget(rect, target, side),
  });

  // First: a side that is simply free. Sliding along the edge keeps a label for a target at the stage edge beside
  // its target instead of sending it to the far side.
  const proposals = sides.map((side) => {
    const beside = besideTarget(target, labelSize, side, gap);
    const along =
      side === "below" || side === "above"
        ? { ...beside, x: clampX(beside.x) }
        : { ...beside, y: clampY(beside.y) };
    return { side, rect: along };
  });
  for (const { side, rect } of proposals) {
    if (free(rect)) return placedAt(rect, side);
  }

  // Then: search outward from each side's position, pulled fully inside the bounds so the search can start.
  let budget: number = GEOMETRY.labelMaxCandidates;
  let best: { resolution: Resolution; side: Side; moved: number } | undefined;
  for (const { side, rect } of proposals) {
    if (budget <= 1) break;
    const start = { ...rect, x: clampX(rect.x), y: clampY(rect.y) };
    const { resolution, visited } = searchPlacement(
      start,
      avoiding,
      gap,
      bounds,
      budget,
    );
    budget -= visited;
    if (!resolution) continue;
    const moved = Math.abs(resolution.offset.x) + Math.abs(resolution.offset.y);
    if (!best || moved < best.moved) best = { resolution, side, moved };
  }
  if (best) {
    // Belt and braces: whatever the search did, an overlapping position is never handed back.
    return free(best.resolution.placed)
      ? placedAt(best.resolution.placed, best.side)
      : undefined;
  }
  // Last: the search ran out (a crowded page walks it from obstacle to obstacle). Every position that lies one gap
  // past an obstacle's edge, beside the target or against the bounds is looked at, and the free one nearest the
  // target is taken: if there is room anywhere, it is found.
  const spot = nearestFreeSpot(target, labelSize, avoiding, bounds, gap);
  return spot && free(spot) ? placedAt(spot, sides[0]) : undefined;
}

/** How far apart two rectangles are: 0 when they touch or overlap. */
function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(0, left(b) - right(a), left(a) - right(b));
  const dy = Math.max(0, top(b) - bottom(a), top(a) - bottom(b));
  return Math.hypot(dx, dy);
}

/**
 * Every x and y where a free position for a label could start: one gap past an edge of the target, `clearance`
 * past an edge of an obstacle (the gap when not given), centred on the target, or against the bounds, kept to
 * those that put the label inside the bounds. With `alongObstacles`, also centred across each obstacle (a label
 * written in line with a line of text). Sorted, so the positions are looked at top to bottom and left to right.
 */
function spotGrid(
  target: Rect,
  label: Size,
  avoiding: ReadonlyArray<Rect>,
  bounds: Rect,
  gap: number,
  clearance = gap,
  alongObstacles = false,
): { xs: number[]; ys: number[] } {
  const xs = new Set<number>([
    left(bounds),
    right(bounds) - label.w,
    midX(target) - label.w / 2,
  ]);
  const ys = new Set<number>([
    top(bounds),
    bottom(bounds) - label.h,
    midY(target) - label.h / 2,
  ]);
  xs.add(right(target) + gap);
  xs.add(left(target) - gap - label.w);
  ys.add(bottom(target) + gap);
  ys.add(top(target) - gap - label.h);
  for (const rect of avoiding) {
    xs.add(right(rect) + clearance);
    xs.add(left(rect) - clearance - label.w);
    ys.add(bottom(rect) + clearance);
    ys.add(top(rect) - clearance - label.h);
    if (alongObstacles) ys.add(midY(rect) - label.h / 2);
  }
  const fits = (value: number, low: number, high: number) =>
    Number.isFinite(value) && value >= low && value <= high;
  return {
    xs: [...xs]
      .filter((x) => fits(x, left(bounds), right(bounds) - label.w))
      .sort((a, b) => a - b),
    ys: [...ys]
      .filter((y) => fits(y, top(bounds), bottom(bounds) - label.h))
      .sort((a, b) => a - b),
  };
}

/**
 * The free position for a label nearest to its target, from every x and y where a free position could start
 * (`spotGrid`). A free position can always be slid toward the target until it meets one of those, so when this
 * finds nothing there is no room. Ties go to the higher, then the more leftward, position, so the answer does not
 * depend on the obstacles' order.
 */
export function nearestFreeSpot(
  target: Rect,
  label: Size,
  avoiding: ReadonlyArray<Rect>,
  bounds: Rect,
  gap: number = GEOMETRY.labelGap,
): Rect | undefined {
  const { xs, ys } = spotGrid(target, label, avoiding, bounds, gap);
  let best: { rect: Rect; distance: number } | undefined;
  // Rows top to bottom and positions left to right, and only a strictly nearer one replaces the best: ties keep
  // the higher, then the more leftward.
  for (const y of ys) {
    for (const x of xs) {
      const rect = { x, y, w: label.w, h: label.h };
      const distance = rectGap(rect, target);
      if (best && distance >= best.distance) continue;
      if (avoiding.some((obstacle) => rectsIntersect(rect, obstacle))) continue;
      best = { rect, distance };
    }
  }
  return best?.rect;
}

export interface FreeSpotOptions {
  /** The furthest gap between a position and the target, pixels. Unlimited when not given. */
  reach?: number;
  /** How far beside the target a position starts. `GEOMETRY.labelGap` when not given. */
  gap?: number;
  /** How far past an obstacle a position may start. The gap when not given; 0 for obstacles already grown by
   * the room to keep off them. */
  clearance?: number;
}

/**
 * Every free position for a label within reach of its target (gap between the two boxes) and at least the gap from
 * it, clear of every obstacle and inside the bounds: from the positions `nearestFreeSpot` looks at, and also each in
 * line with an obstacle (words written at the empty end of a line of text). Nearest first; ties go to the higher,
 * then the more leftward. For a caller that weighs more than distance (whether a line from the words to the
 * target would cross something), choosing among them itself.
 */
export function freeSpots(
  target: Rect,
  label: Size,
  avoiding: ReadonlyArray<Rect>,
  bounds: Rect,
  options: FreeSpotOptions = {},
): Rect[] {
  if (!isFiniteRect(target) || !isUsableRect(bounds)) return [];
  if (
    !label ||
    !Number.isFinite(label.w) ||
    !Number.isFinite(label.h) ||
    label.w <= 0 ||
    label.h <= 0
  ) {
    return [];
  }
  const reach = options.reach ?? Infinity;
  const gap = options.gap ?? GEOMETRY.labelGap;
  const obstacles = avoiding.filter(isUsableRect);
  const blocking = [target, ...obstacles];
  const { xs, ys } = spotGrid(
    target,
    label,
    obstacles,
    bounds,
    gap,
    options.clearance ?? gap,
    true,
  );
  const found: Array<{ rect: Rect; distance: number }> = [];
  for (const y of ys) {
    for (const x of xs) {
      const rect = { x, y, w: label.w, h: label.h };
      const distance = rectGap(rect, target);
      // Never closer to the target than the gap beside it.
      if (distance > reach || distance < gap - 1e-6) continue;
      if (blocking.some((obstacle) => rectsIntersect(rect, obstacle))) continue;
      found.push({ rect, distance });
    }
  }
  // A stable sort keeps rows top to bottom and positions left to right among equals.
  return found.sort((a, b) => a.distance - b.distance).map((spot) => spot.rect);
}

// ---------------------------------------------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------------------------------------------

export type VerdictKind = "on_target" | "partial" | "off_target";

export interface Verdict {
  verdict: VerdictKind;
  /** Share of the target's area the mark's bounds cover, 0 to 1. 0 for a target with no area. */
  coverageOfTarget: number;
  /** Shared area over combined area, 0 to 1. */
  intersectionOverUnion: number;
  /** True only when the mark's bounds fully enclose a target that has area. */
  containsTarget: boolean;
  /** Target centre minus mark centre: how far the mark would have to move to be centred on the target. */
  centerDeltaX: number;
  centerDeltaY: number;
  /**
   * The suggested correction: move the mark by this much. Present only when the mark is not on its target and
   * both rectangles could be measured.
   */
  correction?: { dx: number; dy: number };
}

/**
 * Compares what a mark paints (`markBounds`, from `paintedBounds`) with what it was meant for. A check of
 * geometry against geometry, used to catch a mark measured against stale layout before it is drawn; it says
 * nothing about what reached the screen.
 *
 * "on_target" when the mark encloses the target or covers at least 90% of it: a ring or box drawn with padding
 * round a target is correct without lying flush on every edge. "partial" for any smaller overlap, "off_target"
 * for none. No field is ever NaN: rectangles that cannot be measured give zeros and "off_target", and a target
 * with no area has coverage 0 by definition (there was nowhere to land).
 * Translated from AnnotationGeometryVerdict.swift, `compare(painted:target:)`.
 */
export function verdict(markBounds: Rect, targetBounds: Rect): Verdict {
  if (!isFiniteRect(markBounds) || !isFiniteRect(targetBounds)) {
    return {
      verdict: "off_target",
      coverageOfTarget: 0,
      intersectionOverUnion: 0,
      containsTarget: false,
      centerDeltaX: 0,
      centerDeltaY: 0,
    };
  }
  const markArea = Math.abs(markBounds.w) * Math.abs(markBounds.h);
  const targetArea = Math.abs(targetBounds.w) * Math.abs(targetBounds.h);
  const overlapW = Math.max(
    0,
    Math.min(right(markBounds), right(targetBounds)) -
      Math.max(left(markBounds), left(targetBounds)),
  );
  const overlapH = Math.max(
    0,
    Math.min(bottom(markBounds), bottom(targetBounds)) -
      Math.max(top(markBounds), top(targetBounds)),
  );
  const overlap = overlapW * overlapH;
  const coverageOfTarget =
    targetArea > 0 ? Math.min(1, overlap / targetArea) : 0;
  const unionArea = markArea + targetArea - overlap;
  const intersectionOverUnion =
    unionArea > 0 ? Math.min(1, overlap / unionArea) : 0;
  const containsTarget =
    targetArea > 0 && rectContains(markBounds, targetBounds);
  const centerDeltaX = midX(targetBounds) - midX(markBounds);
  const centerDeltaY = midY(targetBounds) - midY(markBounds);
  const kind: VerdictKind =
    containsTarget || coverageOfTarget >= GEOMETRY.onTargetCoverage
      ? "on_target"
      : coverageOfTarget > 0
        ? "partial"
        : "off_target";
  const result: Verdict = {
    verdict: kind,
    coverageOfTarget,
    intersectionOverUnion,
    containsTarget,
    centerDeltaX,
    centerDeltaY,
  };
  if (kind !== "on_target") {
    result.correction = { dx: centerDeltaX, dy: centerDeltaY };
  }
  return result;
}

/**
 * Whether a mark touches or crosses an edge of the area it is drawn in, so part of it is cut off and its verdict
 * describes more than can be seen. Touching counts: a clipped mark's bounds stop exactly at the edge. A mark that
 * cannot be measured is reported as clipped, the safe direction.
 * Translated from AnnotationGeometryVerdict.swift, `clippedAtScreenEdge`; the native screen (origin 0, 0) becomes
 * any bounds rectangle, here the overlay.
 */
export function clippedAtEdge(markBounds: Rect, bounds: Rect): boolean {
  if (!isFiniteRect(markBounds) || !isFiniteRect(bounds)) return true;
  return (
    left(markBounds) <= left(bounds) ||
    top(markBounds) <= top(bounds) ||
    right(markBounds) >= right(bounds) ||
    bottom(markBounds) >= bottom(bounds)
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Text lines (not in the native app)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Groups the rectangles a DOM range reports (`getClientRects`, converted to overlay pixels) into text lines: one
 * array per line, lines top to bottom, each line's rectangles left to right. Two rectangles are on one line when
 * they overlap vertically by at least `lineOverlapRatio` of the shorter one and are of comparable height, which
 * keeps a subscript or a small inline code chip on its line and keeps neighbouring lines apart. Rectangles with no area (a range reports them
 * for collapsed boxes) or that cannot be measured are dropped.
 */
export function lineGroups(clientRects: ReadonlyArray<Rect>): Rect[][] {
  const rects = clientRects
    .filter(isUsableRect)
    .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }))
    .sort((a, b) => midY(a) - midY(b) || a.x - b.x);
  const lines: Array<{ top: number; bottom: number; rects: Rect[] }> = [];
  for (const rect of rects) {
    let bestLine: (typeof lines)[number] | undefined;
    let bestShare = 0;
    for (const line of lines) {
      const overlap =
        Math.min(line.bottom, bottom(rect)) - Math.max(line.top, top(rect));
      const lineHeight = line.bottom - line.top;
      const shorter = Math.min(lineHeight, rect.h);
      const taller = Math.max(lineHeight, rect.h);
      const share = shorter > 0 ? overlap / shorter : 0;
      if (
        share >= GEOMETRY.lineOverlapRatio &&
        shorter >= taller * GEOMETRY.lineHeightRatioMin &&
        share > bestShare
      ) {
        bestLine = line;
        bestShare = share;
      }
    }
    if (bestLine) {
      bestLine.rects.push(rect);
      // The line keeps the band of its first rectangle. Growing it with each joiner would let one tall box (an
      // inline figure, a fully selected paragraph) bridge two lines into one.
    } else {
      lines.push({ top: top(rect), bottom: bottom(rect), rects: [rect] });
    }
  }
  return lines
    .sort((a, b) => a.top - b.top)
    .map((line) => line.rects.sort((a, b) => a.x - b.x));
}

/**
 * One rectangle per unbroken run of text on a line, in reading order. Rectangles on the same line join when the
 * gap between them is small (see `runMergeGapRatio`), so a phrase the browser reports as several boxes becomes
 * one mark while two separate words named on the same line stay two.
 */
export function lineRuns(lineRects: ReadonlyArray<Rect>): Rect[] {
  const runs: Rect[] = [];
  for (const line of lineGroups(lineRects)) {
    const lineBox = rectsUnion(line);
    if (!lineBox) continue;
    const mergeGap = Math.max(
      GEOMETRY.runMergeGapMin,
      lineBox.h * GEOMETRY.runMergeGapRatio,
    );
    let run: Rect | undefined;
    for (const rect of line) {
      if (run && rect.x - right(run) <= mergeGap) {
        run = rectsUnion([run, rect]);
      } else {
        if (run) runs.push(run);
        run = rect;
      }
    }
    if (run) runs.push(run);
  }
  return runs;
}

/**
 * Underline strokes for a piece of text: one per run per wrapped line, left to right, a little below the bottom
 * of the text box so the stroke clears the tails of letters such as g and y.
 */
export function underlineSegments(lineRects: ReadonlyArray<Rect>): Segment[] {
  return lineRuns(lineRects).map((run) => {
    const y = bottom(run) + GEOMETRY.underlineOffset;
    return { x1: run.x, y1: y, x2: right(run), y2: y };
  });
}

/**
 * Highlighter bands for a piece of text: one per run per wrapped line, the full height of the text box and a
 * touch wider than the text. Rectangles that share a line and sit next to each other become one band.
 */
export function highlightBands(lineRects: ReadonlyArray<Rect>): Rect[] {
  return lineRuns(lineRects).map((run) => ({
    x: run.x - GEOMETRY.highlightPadX,
    y: run.y,
    w: run.w + 2 * GEOMETRY.highlightPadX,
    h: run.h,
  }));
}

/**
 * Strike-through strokes for a piece of text: one per run per wrapped line, through the middle of the lower-case
 * letters (see `strikeHeightRatio`).
 */
export function strikeSegments(lineRects: ReadonlyArray<Rect>): Segment[] {
  return lineRuns(lineRects).map((run) => {
    const y = run.y + run.h * GEOMETRY.strikeHeightRatio;
    return { x1: run.x, y1: y, x2: right(run), y2: y };
  });
}

/** The same function under the name the drawing plan uses. Text that wraps is struck once per line. */
export const strikeSegment = strikeSegments;

export type BracketSide = "left" | "right" | "top" | "bottom";

export interface BracketAnchors {
  side: BracketSide;
  /**
   * The four points of a square bracket in drawing order: hook tip, corner, corner, hook tip. The hooks point at
   * the box. Left and right brackets run top to bottom; top and bottom brackets run left to right.
   */
  points: [Point, Point, Point, Point];
  /** The middle of the bracket's back, on the side away from the box: where a label for the bracket attaches. */
  mid: Point;
}

/**
 * The anchor points of a bracket embracing one side of a box (usually the union of several lines or cells). The
 * bracket's back stands `bracketGap + bracketDepth` off the box and spans that whole side; its two hooks reach
 * back to `bracketGap` from the box. Undefined when the box cannot be measured.
 */
export function bracketPath(
  box: Rect,
  side: BracketSide,
): BracketAnchors | undefined {
  if (!isFiniteRect(box)) return undefined;
  const near = GEOMETRY.bracketGap;
  const far = GEOMETRY.bracketGap + GEOMETRY.bracketDepth;
  const l = left(box);
  const r = right(box);
  const t = top(box);
  const b = bottom(box);
  switch (side) {
    case "left":
      return {
        side,
        points: [
          { x: l - near, y: t },
          { x: l - far, y: t },
          { x: l - far, y: b },
          { x: l - near, y: b },
        ],
        mid: { x: l - far, y: (t + b) / 2 },
      };
    case "right":
      return {
        side,
        points: [
          { x: r + near, y: t },
          { x: r + far, y: t },
          { x: r + far, y: b },
          { x: r + near, y: b },
        ],
        mid: { x: r + far, y: (t + b) / 2 },
      };
    case "top":
      return {
        side,
        points: [
          { x: l, y: t - near },
          { x: l, y: t - far },
          { x: r, y: t - far },
          { x: r, y: t - near },
        ],
        mid: { x: (l + r) / 2, y: t - far },
      };
    case "bottom":
      return {
        side,
        points: [
          { x: l, y: b + near },
          { x: l, y: b + far },
          { x: r, y: b + far },
          { x: r, y: b + near },
        ],
        mid: { x: (l + r) / 2, y: b + far },
      };
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Arrows (not in the native app)
// ---------------------------------------------------------------------------------------------------------------

export interface ArrowRoute {
  start: Point;
  end: Point;
  /** The one control point of the quadratic curve from `start` to `end`. Equal to their midpoint when straight. */
  control: Point;
  /**
   * Which way the curve bows, seen travelling from start to end: 1 to the left, -1 to the right, 0 for straight.
   * (On screen, an arrow pointing right that bows upward is 1.)
   */
  side: -1 | 0 | 1;
  /** Direction the arrow is travelling as it arrives, in radians (`Math.atan2`, y down): how the head points. */
  headAngle: number;
  /** True when the two targets touch or overlap and the arrow arcs outside them from one shared side. */
  around: boolean;
}

function quadraticAt(
  start: Point,
  control: Point,
  end: Point,
  t: number,
): Point {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
  };
}

/** `n + 1` points along a route, start and end included, for the hand model to deform. */
export function curvePoints(
  route: Pick<ArrowRoute, "start" | "control" | "end">,
  n: number = GEOMETRY.arrowSamples,
): Point[] {
  const count = Math.max(1, Number.isFinite(n) ? Math.floor(n) : 1);
  const points: Point[] = [];
  for (let i = 0; i <= count; i += 1) {
    points.push(quadraticAt(route.start, route.control, route.end, i / count));
  }
  return points;
}

const strictlyInside = (p: Point, r: Rect) =>
  p.x > left(r) && p.x < right(r) && p.y > top(r) && p.y < bottom(r);

/** Where a ray from a rectangle's centre leaves it. */
function exitPoint(rect: Rect, ux: number, uy: number): Point {
  const tx = ux !== 0 ? Math.abs(rect.w) / 2 / Math.abs(ux) : Infinity;
  const ty = uy !== 0 ? Math.abs(rect.h) / 2 / Math.abs(uy) : Infinity;
  const t = Math.min(tx, ty);
  return { x: midX(rect) + ux * t, y: midY(rect) + uy * t };
}

function finishRoute(
  start: Point,
  control: Point,
  end: Point,
  side: -1 | 0 | 1,
  around: boolean,
): ArrowRoute {
  return {
    start,
    end,
    control,
    side,
    headAngle: Math.atan2(end.y - control.y, end.x - control.x),
    around,
  };
}

/**
 * The route of an arrow from one target to another: where it starts, where it ends, and one gentle curve between.
 *
 * Normally the ends sit on the edges that face each other, on the line joining the two centres, each `arrowGap`
 * off its target. The curve bows to one side by a share of its length. The side is the one whose curve crosses
 * neither target, then the one crossing fewer obstacles, then upward (or rightward for a vertical arrow) so the
 * same pair always gets the same arrow. If both bows would clip a target the arrow is straight, which cannot.
 *
 * When the targets touch or overlap, or are too close for an arrow to fit between, there are no facing edges; the
 * arrow leaves and arrives on the same side of both (above, else below, right, left: the first where the two
 * ends are far enough apart) and arcs outward round them.
 *
 * That choice of bow is the whole of the routing: there is no path search round obstacles. Undefined when a
 * target cannot be measured or the two are in the same place.
 */
export function arrowRoute(
  fromRect: Rect,
  toRect: Rect,
  obstacles: ReadonlyArray<Rect> = [],
): ArrowRoute | undefined {
  if (!isFiniteRect(fromRect) || !isFiniteRect(toRect)) return undefined;
  const blocking = obstacles.filter(isUsableRect);
  const cost = (start: Point, control: Point, end: Point) => {
    let targets = 0;
    let others = 0;
    // The two ends are left out: they sit on or beside the targets by design.
    for (let i = 1; i < GEOMETRY.arrowSamples; i += 1) {
      const p = quadraticAt(start, control, end, i / GEOMETRY.arrowSamples);
      if (strictlyInside(p, fromRect) || strictlyInside(p, toRect)) {
        targets += 1;
      }
      if (blocking.some((o) => strictlyInside(p, o))) others += 1;
    }
    return { targets, others };
  };

  const dx = midX(toRect) - midX(fromRect);
  const dy = midY(toRect) - midY(fromRect);
  const distance = Math.hypot(dx, dy);
  if (distance > 0 && !rectsIntersect(fromRect, toRect)) {
    const ux = dx / distance;
    const uy = dy / distance;
    const leave = exitPoint(fromRect, ux, uy);
    const arrive = exitPoint(toRect, -ux, -uy);
    const span = (arrive.x - leave.x) * ux + (arrive.y - leave.y) * uy;
    if (span >= GEOMETRY.arrowMinLength) {
      // Give up some of the gap before giving up the arrow.
      const gap = Math.min(
        GEOMETRY.arrowGap,
        (span - GEOMETRY.arrowMinLength) / 2,
      );
      const start = { x: leave.x + ux * gap, y: leave.y + uy * gap };
      const end = { x: arrive.x - ux * gap, y: arrive.y - uy * gap };
      const length = span - 2 * gap;
      const bow = clamp(
        length * GEOMETRY.arrowBowRatio,
        GEOMETRY.arrowBowMin,
        GEOMETRY.arrowBowMax,
      );
      const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      // The normal to the travelling arrow's left (y down), and which side is "up, else right" on screen.
      const nx = uy;
      const ny = -ux;
      const upward: 1 | -1 =
        Math.abs(ny) > 1e-9 ? (ny < 0 ? 1 : -1) : nx > 0 ? 1 : -1;
      let chosen:
        | { side: 1 | -1; control: Point; targets: number; others: number }
        | undefined;
      for (const side of [upward, -upward as 1 | -1]) {
        const control = {
          x: mid.x + nx * bow * side,
          y: mid.y + ny * bow * side,
        };
        const crossed = cost(start, control, end);
        if (
          !chosen ||
          crossed.targets < chosen.targets ||
          (crossed.targets === chosen.targets && crossed.others < chosen.others)
        ) {
          chosen = { side, control, ...crossed };
        }
      }
      if (chosen && chosen.targets === 0) {
        return finishRoute(start, chosen.control, end, chosen.side, false);
      }
      return finishRoute(start, mid, end, 0, false);
    }
  }

  // Touching, overlapping or too close: arc outside both from one shared side.
  const gap = GEOMETRY.arrowGap;
  const sides: Array<{ start: Point; end: Point; out: Point }> = [
    {
      start: { x: midX(fromRect), y: top(fromRect) - gap },
      end: { x: midX(toRect), y: top(toRect) - gap },
      out: { x: 0, y: -1 },
    },
    {
      start: { x: midX(fromRect), y: bottom(fromRect) + gap },
      end: { x: midX(toRect), y: bottom(toRect) + gap },
      out: { x: 0, y: 1 },
    },
    {
      start: { x: right(fromRect) + gap, y: midY(fromRect) },
      end: { x: right(toRect) + gap, y: midY(toRect) },
      out: { x: 1, y: 0 },
    },
    {
      start: { x: left(fromRect) - gap, y: midY(fromRect) },
      end: { x: left(toRect) - gap, y: midY(toRect) },
      out: { x: -1, y: 0 },
    },
  ];
  let best: { route: ArrowRoute; targets: number; others: number } | undefined;
  for (const { start, end, out } of sides) {
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    if (length < GEOMETRY.arrowMinLength) continue;
    const bow = clamp(
      length * GEOMETRY.arrowLoopRatio,
      GEOMETRY.arrowBowMin,
      GEOMETRY.arrowBowMax,
    );
    // The control point stands beyond whichever end is further out, so the curve clears both.
    const reach = Math.max(
      start.x * out.x + start.y * out.y,
      end.x * out.x + end.y * out.y,
    );
    const control = {
      x: out.x !== 0 ? out.x * (reach + bow) : (start.x + end.x) / 2,
      y: out.y !== 0 ? out.y * (reach + bow) : (start.y + end.y) / 2,
    };
    const travelX = end.x - start.x;
    const travelY = end.y - start.y;
    // Left of travel is (travelY, -travelX); the bow is on that side when it points the way `out` does.
    const side: 1 | -1 = travelY * out.x - travelX * out.y >= 0 ? 1 : -1;
    const crossed = cost(start, control, end);
    if (
      !best ||
      crossed.targets < best.targets ||
      (crossed.targets === best.targets && crossed.others < best.others)
    ) {
      best = {
        route: finishRoute(start, control, end, side, true),
        ...crossed,
      };
    }
  }
  return best?.route;
}
