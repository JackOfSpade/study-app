/** A character the tables lack, traced from a picture of it into pen strokes
 * (src/hand/trace-glyphs.ts draws the picture from the page's own font).
 * Pure: a bitmap in, a PenGlyph (src/hand/pen-glyph.ts) out, no DOM.
 *
 * "pen" mode (a letter, a CJK character, a symbol): the ink is thinned to a
 * one-pixel skeleton, the skeleton becomes a graph (ends, junctions, loops),
 * and its strokes are the paths a pen takes through it: straight on through a
 * junction where two branches line up (the smallest turn), tiny spurs left
 * out, each path simplified and lightly smoothed. The strokes are ordered and
 * directed the way a hand writes: top to bottom, then left to right; a
 * horizontal before the vertical it crosses; a horizontal stroke written left
 * to right and any other from its top; a closed loop from its top,
 * counter-clockwise; a tiny blob as a dab.
 *
 * "sketch" mode (a colour picture, an emoji): the outline and the strong
 * colour edges inside it are traced instead, a quick pen sketch of it rather
 * than the skeleton of a filled shape.
 *
 * Dense glyphs are capped (`TRACE.maxStrokes`, `TRACE.maxPoints`) so writing
 * one stays cheap. */
import type { PenGlyph } from "./pen-glyph";
import { FONT } from "./pen-glyph";
import type { Point } from "./stroke";

/** A picture of one character: `data[y * width + x]` is how much ink covers
 * that pixel, 0 to 255. In sketch mode `rgba` (4 bytes a pixel, the same
 * size) gives its colours, for the edges inside it. */
export interface TraceBitmap {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  rgba?: Uint8Array | Uint8ClampedArray;
}

/** Where the character sits in its bitmap, in pixels. */
export interface TraceMetrics {
  /** Font units per pixel. */
  unitsPerPx: number;
  /** The row of the baseline (y = 9 in font units). */
  baseline: number;
  /** The column where the character's advance starts. */
  left: number;
  /** The advance, pixels. */
  advance: number;
}

export type TraceMode = "pen" | "sketch";

export const TRACE = {
  /** Ink at or above this counts as ink. */
  threshold: 128,
  /** A spur shorter than this many pen widths is left out. */
  spur: 1.3,
  /** A blob no bigger than this many pen widths across is a dab. */
  dab: 2.2,
  /** A stroke shorter than this many pen widths, not touching another, is a
   * dab too. */
  shortStroke: 1.6,
  /** Two branches through a junction continue each other when they turn by
   * less than this, degrees. */
  straightOn: 55,
  /** A path is cut where it turns by more than this, degrees, measured
   * `cornerReach` pen widths either side. */
  corner: 60,
  cornerReach: 1.6,
  /** A piece shorter than this many pen widths stays on its stroke (a hook,
   * a tail). */
  hook: 2.5,
  /** Two junctions closer than this many pen widths are one crossing. */
  bridge: 1.1,
  /** How far along a branch its direction is taken, pen widths. */
  reach: 2.5,
  /** A spur shorter than this many pen widths at a sharp tip (its two
   * sides meeting at under `tipAngle` degrees) is left out too. */
  tip: 3.5,
  tipAngle: 95,
  /** ... unless it leans to one side (the sides turn from it by angles
   * this far apart, degrees) and is longer than a tip's whisker. */
  tipSymmetry: 25,
  /** A small blob at least this many times as long as it is wide is a
   * tick, not a dab. */
  tick: 1.7,
  /** How level a stroke runs where it crosses another (0 upright, 1 level)
   * for it to count as slanting there, from and below. */
  slant: [0.3, 0.85],
  /** Simplifying tolerance, font units. */
  simplify: 0.35,
  /** Strokes and points of one glyph at most. */
  maxStrokes: 36,
  maxPoints: 480,
  /** A piece of ink with room for a disc this share of a capital's height
   * across is solid (■, ●, ♥, a note's head): its outline is drawn, as a
   * hand draws such a shape, not its skeleton. */
  solid: 0.2,
  /** ... and is at least this share of a capital's height across, */
  solidSpan: 0.5,
  /** ... and that disc is this share of the piece's own size across, or its
   * radius this many times the character's usual stroke's. */
  solidShare: 0.4,
  solidThick: 2,
  /** A solid patch smaller than this many discs of that size is part of a
   * stroke (a thick curl), not a shape. */
  solidArea: 1.6,
  /** A piece with holes is solid as if they were filled when they are this
   * share of it at most (☻'s eyes and mouth; not ○'s middle). */
  solidHoles: 0.25,
  /** ... and there are no more than this many of them. */
  solidHoleCount: 6,
  /** A hole narrower than about this share of a capital's height (a pixel's
   * gap) is filled in, not a hole. */
  solidHoleMin: 0.05,
  /** Pixels between a hole's edge and the pen's ink round it, beyond half
   * the pen's width, so the hole stays open as the hand wavers. */
  holeMargin: 2,
  /** A solid shape is shaded in rows about this share of a capital's height
   * apart (the pen's width as the hand writes), at most `shadeRows` rows in
   * at most `shadeStrokes` strokes. */
  shadePen: 0.16,
  shadeRows: 9,
  shadeStrokes: 3,
  /** ... and in a shape with holes, a pen this share as wide, with two more
   * strokes for each hole. */
  shadeFine: 0.6,
  /** Sketch mode: fewer strokes, and an edge counts when the colour changes
   * by at least this much (0..441). */
  sketchStrokes: 16,
  sketchEdge: 90,
  /** Sketch mode: an edge shorter than this, pixels, is left out. */
  sketchMinLength: 10,
} as const;

/** The pen strokes of a character from its picture, in font units. A blank
 * picture gives no strokes and just the room of its advance; so does a
 * picture or metrics that make no sense (a size that is not a whole number
 * of pixels, a metric that is not a finite number). */
export function traceGlyph(
  bitmap: TraceBitmap,
  metrics: TraceMetrics,
  mode: TraceMode = "pen",
): PenGlyph {
  const s = metrics.unitsPerPx;
  const sane =
    Number.isFinite(s) &&
    s > 0 &&
    Number.isFinite(metrics.baseline) &&
    Number.isFinite(metrics.left) &&
    Number.isFinite(metrics.advance);
  const half = sane ? Math.abs(metrics.advance * s) / 2 : 0;
  const glyph: PenGlyph = { strokes: [], left: -half, right: half };
  const { width, height } = bitmap;
  if (
    !sane ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !(width > 0 && height > 0) ||
    !bitmap.data ||
    bitmap.data.length < width * height
  )
    return glyph;

  // Only the ink's own box (and a little room) is traced.
  const box = inkBox(bitmap);
  if (!box) return glyph;
  const w = box.w;
  const h = box.h;
  const centre = metrics.left + metrics.advance / 2;
  const toUnits = (p: Point): Point => ({
    x: round2((p.x + box.x0 - centre) * s),
    y: round2(FONT.baseline + (p.y + box.y0 - metrics.baseline) * s),
  });
  let ink: Uint8Array = box.ink;
  // A capital's height, pixels: what "large" means for a solid shape.
  const capPx = (FONT.baseline - FONT.capTop) / s;

  const dabs: Point[] = [];
  const strokes: Traced[] = [];
  /** Junction ids are per piece; each piece's are moved past the last. */
  let nodeBase = 0;
  const place = (traced: Traced[], piece: Piece, nodes: number) => {
    const out = traced.map((t) => shift(t, piece.x0, piece.y0, nodeBase));
    nodeBase += nodes;
    return out;
  };

  if (mode === "sketch") {
    const rgba =
      bitmap.rgba && bitmap.rgba.length >= bitmap.width * bitmap.height * 4
        ? cropRgba(bitmap, box)
        : undefined;
    ink = sketchEdges({ width: w, height: h, data: ink, rgba }, ink);
    for (const component of components(ink, w, h)) {
      const b = bounds(component.pixels, w);
      if (Math.max(b.w, b.h) < TRACE.sketchMinLength) continue;
      const piece = pieceOf(component.pixels, w);
      const { traced, nodes } = traceSkeleton(
        thin(piece.mask, piece.w, piece.h),
        piece.w,
        piece.h,
        2,
      );
      strokes.push(...place(traced, piece, nodes));
    }
    const kept = strokes.filter(
      (t) => length(t.points) >= TRACE.sketchMinLength,
    );
    finish(kept, s);
    let ordered = order(kept, 2);
    // The outline first, as a sketch starts with its shape.
    const outer = longest(ordered);
    if (outer) ordered = [outer, ...ordered.filter((t) => t !== outer)];
    ordered = cap(ordered, TRACE.sketchStrokes, s);
    glyph.strokes = ordered.map((t) => t.points.map(toUnits));
    return glyph;
  }

  // Pen mode. Each piece of ink is thinned once. A solid shape (■, ●, ♥, a
  // note's head) is set aside to be drawn round, as a hand draws it, and only
  // its thin parts (a note's stem) are thinned again and traced.
  const dist = chamfer(ink, w, h);
  interface Thin {
    piece: Piece;
    skel: Uint8Array;
    span: number;
    pixels: number[];
  }
  const thinOf = (pixels: number[], W: number, x0: number, y0: number) => {
    const piece = pieceOf(pixels, W, x0, y0);
    const b = bounds(pixels, W);
    return {
      piece,
      skel: thin(piece.mask, piece.w, piece.h),
      span: Math.max(b.w, b.h),
      pixels: pixels.map((i) => {
        const x = i % W;
        return (Math.floor(i / W) + y0) * w + x + x0;
      }),
    };
  };
  /** Distances to the ink's edge along these skeletons, sorted. */
  const radiiOf = (list: Thin[]) => {
    const radii: number[] = [];
    for (const t of list)
      for (let y = 0; y < t.piece.h; y++)
        for (let x = 0; x < t.piece.w; x++) {
          if (!t.skel[y * t.piece.w + x]) continue;
          const X = x + t.piece.x0;
          const Y = y + t.piece.y0;
          if (X >= 0 && Y >= 0 && X < w && Y < h) radii.push(dist[Y * w + X]);
        }
    return radii.sort((a, b) => a - b);
  };
  const solidRadius = (TRACE.solid * capPx) / 2;
  const minHole = (TRACE.solidHoleMin * capPx) ** 2;
  const found = components(ink, w, h).map((c) => {
    let deepest = 0;
    for (const i of c.pixels) deepest = Math.max(deepest, dist[i]);
    const b = bounds(c.pixels, w);
    const span = Math.max(b.w, b.h);
    // Large, with room for a large disc; round-ish when that disc is as
    // wide as a good share of the piece.
    let large = span >= TRACE.solidSpan * capPx && deepest >= solidRadius;
    let round = large && 2 * deepest >= TRACE.solidShare * span;
    // A solid shape with small holes in it (☻'s eyes and mouth, ⚈'s dot)
    // is measured as if they were filled, so the holes do not make it look
    // thin, and is drawn whole.
    let holed = false;
    // The ink itself must be thick (room for the large disc between the
    // holes), so a character with a closed counter (女, é) is not one.
    const filled = large ? holesFilled(c.pixels, w, minHole) : undefined;
    if (filled && filled.deepest >= solidRadius) {
      const fullRound = 2 * filled.deepest >= TRACE.solidShare * span;
      if (fullRound) {
        large = round = holed = true;
        deepest = Math.max(deepest, filled.deepest);
      }
    }
    return { pixels: c.pixels, deepest, large, round, holed };
  });
  // A round piece is likely solid (■, ●) and costly to thin, so it is thinned
  // only if it turns out not to be.
  const thinned = new Map<number, Thin>();
  found.forEach((c, k) => {
    if (!c.round) thinned.set(k, thinOf(c.pixels, w, 0, 0));
  });
  const usual = radiiOf([...thinned.values()]);
  const typical = usual.length ? usual[usual.length >> 1] : 0;
  const thins: Thin[] = [];
  const solids: { piece: Piece; mask: Uint8Array; holed: boolean }[] = [];
  found.forEach((c, k) => {
    // Solid: round and no thinner than the character's strokes, or far
    // thicker than them somewhere (a note's head on its stem).
    const solid =
      c.large &&
      (c.round
        ? c.deepest >= typical
        : c.deepest >= TRACE.solidThick * typical);
    // A shape with holes is solid all through: the ink between a hole and
    // its edge (round ⚈'s dot) is part of the shape, not a stroke.
    const whole = () => {
      const piece = pieceOf(c.pixels, w);
      return { piece, solid: piece.mask, stems: [] as number[][] };
    };
    const split = !solid
      ? undefined
      : c.holed
        ? whole()
        : solidParts(c.pixels, w, dist, solidRadius);
    if (!split) {
      thins.push(thinned.get(k) ?? thinOf(c.pixels, w, 0, 0));
      return;
    }
    solids.push({ piece: split.piece, mask: split.solid, holed: c.holed });
    for (const stem of split.stems)
      thins.push(thinOf(stem, split.piece.w, split.piece.x0, split.piece.y0));
  });

  // The pen's width, pixels: twice the median distance from the skeleton to
  // the ink's edge (a 3-4 chamfer distance), so a few dots or blobs do not
  // skew it. The chamfer counts the ink pixel itself as one step.
  const radii = radiiOf(thins);
  const pen = radii.length
    ? Math.max(1, 2 * radii[radii.length >> 1] - 1)
    : Math.max(1, 0.1 * capPx);

  // Each solid part (♫: the beam and both heads) is a shape of its own: its
  // outline, those of any holes in it (☻'s eyes and mouth), its shading.
  let shapes = 0;
  // Half the width of the pen the hand writes with, pixels.
  const halfPen = (TRACE.shadePen * capPx) / 2;
  for (const solid of solids) {
    const { x0, y0, w: pw, h: ph } = solid.piece;
    // A shape with holes (☻'s eyes and mouth): its outline round the
    // outside, then each hole's, half the pen's width out from the hole's
    // edge so the pen's ink stops at the edge and the hole stays open (rings
    // of holes closer than that overlap, as a marker's would); the shading
    // keeps clear of the holes too.
    let clear: Float64Array | undefined;
    let holeCount = 0;
    let outlines: Traced[];
    let body = solid.mask;
    if (solid.holed) {
      const all = holesOf(solid.mask, pw, ph);
      const hole = holesOf(solid.mask, pw, ph, minHole);
      const filled = new Uint8Array(pw * ph);
      const notHole = new Uint8Array(pw * ph);
      body = new Uint8Array(pw * ph);
      for (let i = 0; i < pw * ph; i++) {
        filled[i] = solid.mask[i] || all[i] ? 1 : 0;
        notHole[i] = hole[i] ? 0 : 1;
        body[i] = filled[i] && !hole[i] ? 1 : 0;
      }
      clear = chamfer(notHole, pw, ph, true);
      const outer = outlineOf(filled, solid.piece);
      outlines = place(outer.traced, solid.piece, outer.nodes);
      for (const part of components4(hole, pw, ph)) {
        holeCount++;
        const others = new Uint8Array(pw * ph).fill(1);
        for (const i of part) others[i] = 0;
        const near = chamfer(others, pw, ph, true);
        const zone = new Uint8Array(pw * ph);
        for (let i = 0; i < pw * ph; i++)
          if (filled[i] && near[i] <= halfPen + TRACE.holeMargin) zone[i] = 1;
        const ring = outlineOf(zone, solid.piece);
        for (const t of place(ring.traced, solid.piece, ring.nodes)) {
          t.hole = true;
          outlines.push(t);
        }
      }
    } else {
      const { traced, nodes } = outlineOf(solid.mask, solid.piece);
      outlines = place(traced, solid.piece, nodes);
    }
    const parts = components(body, pw, ph);
    const partOf = new Int32Array(pw * ph).fill(-1);
    parts.forEach((part, k) => {
      for (const i of part.pixels) partOf[i] = k;
    });
    // An outline runs round the edge of its part (or of a hole in it).
    const partNear = (t: Traced) => {
      const p = t.points[t.points.length >> 1];
      const cx = Math.round(p.x - x0);
      const cy = Math.round(p.y - y0);
      for (let r = 0; r <= 3; r++)
        for (let y = cy - r; y <= cy + r; y++)
          for (let x = cx - r; x <= cx + r; x++)
            if (x >= 0 && y >= 0 && x < pw && y < ph && partOf[y * pw + x] >= 0)
              return partOf[y * pw + x];
      return 0;
    };
    for (const t of outlines) {
      t.outline = true;
      t.shape = shapes + partNear(t);
      strokes.push(t);
    }
    // Then each shape shaded in, straight after its outlines, as a hand
    // fills ■ or ●, so it is not taken for □ or ○.
    if (outlines.length)
      parts.forEach((part, k) => {
        const mask = new Uint8Array(pw * ph);
        for (const i of part.pixels) mask[i] = 1;
        const own = outlines.filter((o) => o.shape === shapes + k);
        const round = own.length ? own : outlines;
        const shades = shading(mask, solid.piece, capPx, {
          clear,
          halfPen,
          holes: holeCount,
        });
        for (const t of shades) {
          const moved = shift(t, x0, y0, 0);
          const p = moved.points[0];
          let owner = round[0];
          for (const o of round)
            if (toPath(p, o.points) < toPath(p, owner.points)) owner = o;
          moved.fills = owner;
          moved.shape = owner.shape;
          strokes.push(moved);
        }
      });
    shapes += parts.length;
  }
  for (const t of thins) {
    const small = t.span <= TRACE.dab * pen;
    if (small) {
      const tick = blob(t.pixels, w, pen);
      if (tick) strokes.push(tick);
      else dabs.push(centroid(t.pixels, w));
      continue;
    }
    const graphed = traceSkeleton(t.skel, t.piece.w, t.piece.h, pen);
    const traced = place(graphed.traced, t.piece, graphed.nodes);
    // A short stroke on its own is a dab, as a dot is written.
    if (
      traced.length === 0 ||
      (traced.length === 1 &&
        !traced[0].closed &&
        length(traced[0].points) < TRACE.shortStroke * pen)
    ) {
      const tick = blob(t.pixels, w, pen);
      if (tick) strokes.push(tick);
      else dabs.push(centroid(t.pixels, w));
      continue;
    }
    for (const one of traced) strokes.push(...strokesOf(one, pen));
  }

  finish(strokes, s);
  for (const d of dabs)
    strokes.push({
      points: [d],
      closed: false,
      crosses: new Map(),
      touches: new Map(),
      horizontal: false,
    });
  const ordered = cap(order(strokes, pen), 0, s);
  glyph.strokes = ordered.map((t) => t.points.map(toUnits));
  return glyph;
}

/** Smooths, simplifies and turns each stroke the way a hand writes it. */
function finish(strokes: Traced[], unitsPerPx: number) {
  const tol = TRACE.simplify / unitsPerPx;
  for (const t of strokes) {
    // Shading is already straight rows; smoothing would round it away.
    if (!t.fills) t.points = smooth(t.points, t.closed);
    t.points = simplify(t.points, tol, t.closed);
    direct(t);
  }
}

/** Scales a traced glyph about its baseline, its room with it, so its ink
 * stays between `top` and `bottom` (font units); never enlarges it. With
 * `capital`, the ink is instead set where a capital stands (`top` to
 * `bottom`, its middle on theirs), only shrunk to fit: an emoji written in
 * a line of words. */
export function fitGlyph(
  glyph: PenGlyph,
  top: number,
  bottom: number,
  capital = false,
): PenGlyph {
  const ys = glyph.strokes.flat().map((p) => p.y);
  if (!ys.length || !(bottom > top)) return glyph;
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const b = FONT.baseline;
  let k = 1;
  let dy = 0;
  if (capital) {
    if (hi - lo > bottom - top) k = (bottom - top) / (hi - lo);
    // Middle of the ink, scaled about the baseline, moved to the box's.
    dy = (top + bottom) / 2 - (b + ((lo + hi) / 2 - b) * k);
  } else {
    if (lo < top && top < b) k = Math.min(k, (b - top) / (b - lo));
    if (hi > bottom && bottom > b) k = Math.min(k, (bottom - b) / (hi - b));
  }
  if (!(k > 0) || (k === 1 && Math.abs(dy) < 0.01)) return glyph;
  const mid = (glyph.left + glyph.right) / 2;
  return {
    strokes: glyph.strokes.map((s) =>
      s.map((p) => ({
        x: round2(mid + (p.x - mid) * k),
        y: round2(b + (p.y - b) * k + dy),
      })),
    ),
    left: round2(mid + (glyph.left - mid) * k),
    right: round2(mid + (glyph.right - mid) * k),
  };
}

/** A stroke being traced, in pixels. */
interface Traced {
  points: Point[];
  closed: boolean;
  /** The junctions it goes straight through, each with how level it runs
   * there (0 upright, 1 level). */
  crosses: Map<number, { level: number; at: Point }>;
  /** The junctions it starts or ends at, and where they are. */
  touches: Map<number, Point>;
  horizontal: boolean;
  /** The outline drawn round a solid shape. */
  outline?: boolean;
  /** The shading that fills a solid shape, and the outline it fills. */
  fills?: Traced;
  /** Which solid shape an outline or shading belongs to (its outline and
   * those of its holes share one). */
  shape?: number;
  /** The outline round a hole in a solid shape, drawn after the shape's. */
  hole?: boolean;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** The thresholded ink, cropped to its box with two pixels of room, or
 * undefined when there is none. */
function inkBox(bitmap: TraceBitmap) {
  const { width: W, height: H, data } = bitmap;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if ((data[y * W + x] ?? 0) < TRACE.threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (x1 < 0) return undefined;
  const pad = 2;
  const bx = x0 - pad;
  const by = y0 - pad;
  const w = x1 - x0 + 1 + 2 * pad;
  const h = y1 - y0 + 1 + 2 * pad;
  const ink = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++)
      if ((data[y * W + x] ?? 0) >= TRACE.threshold)
        ink[(y - by) * w + (x - bx)] = 1;
  return { x0: bx, y0: by, w, h, ink };
}

function cropRgba(
  bitmap: TraceBitmap,
  box: { x0: number; y0: number; w: number; h: number },
) {
  const src = bitmap.rgba as Uint8Array | Uint8ClampedArray;
  const out = new Uint8Array(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++)
    for (let x = 0; x < box.w; x++) {
      const X = x + box.x0;
      const Y = y + box.y0;
      if (X < 0 || Y < 0 || X >= bitmap.width || Y >= bitmap.height) continue;
      const from = (Y * bitmap.width + X) * 4;
      out.set(src.subarray(from, from + 4), (y * box.w + x) * 4);
    }
  return out;
}

/** How far each ink pixel is from the nearest pixel without ink, pixels (a
 * 3-4 chamfer distance; an ink pixel at the edge is 1). Outside the picture
 * counts as no ink, or with `inkOutside` as ink. */
function chamfer(
  ink: Uint8Array,
  w: number,
  h: number,
  inkOutside = false,
): Float64Array {
  const far = 1e9;
  const d = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = ink[i] ? far : 0;
  const outside = inkOutside ? far : 0;
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? outside : d[y * w + x];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      d[i] = Math.min(
        d[i],
        at(x - 1, y) + 3,
        at(x, y - 1) + 3,
        at(x - 1, y - 1) + 4,
        at(x + 1, y - 1) + 4,
      );
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      d[i] = Math.min(
        d[i],
        at(x + 1, y) + 3,
        at(x, y + 1) + 3,
        at(x + 1, y + 1) + 4,
        at(x - 1, y + 1) + 4,
      );
    }
  for (let i = 0; i < w * h; i++) d[i] /= 3;
  return d;
}

/** A piece of ink in its own small picture (its box and a pixel of room
 * round it), so thinning and tracing it cost only its own size. `x0`, `y0`
 * place the small picture in the large one. */
interface Piece {
  x0: number;
  y0: number;
  w: number;
  h: number;
  mask: Uint8Array;
}

/** The piece made of `pixels` (indices in a picture `W` wide, itself at
 * `ox`, `oy` in the traced picture). */
function pieceOf(pixels: number[], W: number, ox = 0, oy = 0): Piece {
  const b = bounds(pixels, W);
  const x0 = b.x0 - 1;
  const y0 = b.y0 - 1;
  const w = b.w + 2;
  const h = b.h + 2;
  const mask = new Uint8Array(w * h);
  for (const i of pixels) {
    const x = i % W;
    const y = (i - x) / W;
    mask[(y - y0) * w + (x - x0)] = 1;
  }
  return { x0: x0 + ox, y0: y0 + oy, w, h, mask };
}

/** A stroke traced in a piece, moved into the whole picture, its junctions
 * renumbered past `nodeBase`. */
function shift(t: Traced, dx: number, dy: number, nodeBase: number): Traced {
  const move = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  const crosses = new Map<number, { level: number; at: Point }>();
  for (const [k, v] of t.crosses)
    crosses.set(k + nodeBase, { level: v.level, at: move(v.at) });
  const touches = new Map<number, Point>();
  for (const [k, v] of t.touches) touches.set(k + nodeBase, move(v));
  return { ...t, points: t.points.map(move), crosses, touches };
}

/** A solid piece of ink split into the solid shape, to be drawn round, and
 * the thin strokes that leave it (a note's stem), to be thinned. The solid
 * part is what discs of at least `radius` fit in; a sliver left beside it
 * (a square's corner) stays with it. */
function solidParts(
  pixels: number[],
  W: number,
  dist: Float64Array,
  radius: number,
) {
  const piece = pieceOf(pixels, W);
  const { w, h, mask } = piece;
  const local = (i: number) => {
    const x = i % W;
    const y = (i - x) / W;
    return (y - piece.y0) * w + (x - piece.x0);
  };
  // The core: ink at least `radius` inside; then grown back by `radius`.
  const notCore = new Uint8Array(w * h).fill(1);
  for (const i of pixels) if (dist[i] >= radius) notCore[local(i)] = 0;
  const fromCore = chamfer(notCore, w, h, true);
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++)
    if (mask[i] && fromCore[i] <= radius + 1.5) solid[i] = 1;
  // A solid patch too small to be a shape of its own (the thick part of a
  // curl, a flag) stays with the strokes.
  let kept = 0;
  for (const part of components(solid, w, h)) {
    if (part.pixels.length >= TRACE.solidArea * Math.PI * radius * radius) {
      kept++;
      continue;
    }
    for (const i of part.pixels) solid[i] = 0;
  }
  if (!kept) return undefined;
  const rest = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (mask[i] && !solid[i]) rest[i] = 1;
  const touchesSolid = (pixels: number[]) =>
    pixels.some((i) => {
      const x = i % w;
      const y = (i - x) / w;
      for (const [dx, dy] of RING) {
        const X = x + dx;
        const Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h && solid[Y * w + X]) return true;
      }
      return false;
    });
  // A sliver beside the shape (a square's corner, which the discs miss)
  // belongs to it; anything longer is a stroke of its own.
  const stems: number[][] = [];
  const slivers: number[][] = [];
  for (const part of components(rest, w, h)) {
    const b = bounds(part.pixels, w);
    if (Math.max(b.w, b.h) < 2.5 * radius && touchesSolid(part.pixels))
      slivers.push(part.pixels);
    else stems.push(part.pixels);
  }
  for (const part of slivers) for (const i of part) solid[i] = 1;
  return { piece, solid, stems };
}

/** The holes in ink: the background not reached from the picture's edge
 * (4-connected, as the ink is 8-connected, so a diagonal gap closes it),
 * those of at least `minArea` pixels. */
function holesOf(
  mask: Uint8Array,
  w: number,
  h: number,
  minArea = 0,
): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const reach = (i: number) => {
    if (mask[i] || outside[i]) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) {
    reach(x);
    reach((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    reach(y * w);
    reach(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop() as number;
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) reach(i - 1);
    if (x < w - 1) reach(i + 1);
    if (y > 0) reach(i - w);
    if (y < h - 1) reach(i + w);
  }
  const hole = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (!mask[i] && !outside[i]) hole[i] = 1;
  if (minArea > 0)
    for (const part of components4(hole, w, h))
      if (part.length < minArea) for (const i of part) hole[i] = 0;
  return hole;
}

/** The 4-connected pieces of `on`, each as its pixel indices. */
function components4(on: Uint8Array, w: number, h: number): number[][] {
  const seen = new Uint8Array(w * h);
  const out: number[][] = [];
  for (let start = 0; start < w * h; start++) {
    if (!on[start] || seen[start]) continue;
    const part: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop() as number;
      part.push(i);
      const x = i % w;
      for (const j of [
        x > 0 ? i - 1 : -1,
        x < w - 1 ? i + 1 : -1,
        i - w,
        i + w,
      ])
        if (j >= 0 && j < w * h && on[j] && !seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
    }
    out.push(part);
  }
  return out;
}

/** The deepest point of a piece of ink with its holes filled in, when it has
 * holes and they are small (together at most `solidHoles` of the filled
 * shape: ☻'s eyes and mouth, not ○'s middle), and a few; otherwise
 * undefined. */
function holesFilled(pixels: number[], W: number, minArea: number) {
  const { w, h, mask } = pieceOf(pixels, W);
  // Every hole is filled; only those of some size count as holes (a pixel's
  // gap where a club's leaves meet its stem does not).
  const all = holesOf(mask, w, h);
  const big = holesOf(mask, w, h, minArea);
  const filled = new Uint8Array(w * h);
  let holes = 0;
  for (let i = 0; i < w * h; i++) {
    if (mask[i] || all[i]) filled[i] = 1;
    if (big[i]) holes++;
  }
  if (
    !holes ||
    holes > TRACE.solidHoles * (pixels.length + holes) ||
    components4(big, w, h).length > TRACE.solidHoleCount
  )
    return undefined;
  const d = chamfer(filled, w, h);
  let deepest = 0;
  for (let i = 0; i < w * h; i++) deepest = Math.max(deepest, d[i]);
  return { deepest };
}

/** The outline of a solid shape (and of any hole in it) as closed strokes,
 * in the piece's pixels. */
function outlineOf(solid: Uint8Array, piece: Piece) {
  const { w, h } = piece;
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : solid[y * w + x];
  const edge = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (
        solid[y * w + x] &&
        (!at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1))
      )
        edge[y * w + x] = 1;
  const grown = grow(edge, w, h);
  return traceSkeleton(thin(grown, w, h), w, h, 2);
}

/** The shading a hand fills a solid shape with: back and forth across it,
 * row under row, inside its outline (by about half the pen's width), in one
 * stroke while the pen can turn inside the shape, a new one where it would
 * leave it (a heart's notch). In the piece's pixels. */
function shading(
  solid: Uint8Array,
  piece: Piece,
  capPx: number,
  around: { clear?: Float64Array; halfPen: number; holes: number } = {
    halfPen: 0,
    holes: 0,
  },
): Traced[] {
  const { w, h } = piece;
  const d = chamfer(solid, w, h);
  const { clear, halfPen, holes } = around;
  // The pen's width as the hand writes, about a sixth of a capital's height;
  // finer round holes (☻'s eyes), so the rows fit between them.
  const penPx = TRACE.shadePen * capPx * (holes ? TRACE.shadeFine : 1);
  // Inside the outline by half the pen's width, or less in a shape too thin
  // for that (a note's beam), where a row runs along its middle.
  let deepest = 0;
  for (let i = 0; i < w * h; i++) deepest = Math.max(deepest, d[i]);
  const inset = Math.min(penPx / 2 + 1, deepest * 0.7);
  // Room for a row: that far inside, and the pen's ink clear of any hole.
  const room = (i: number) =>
    d[i] >= inset && (!clear || clear[i] >= halfPen + TRACE.holeMargin + 1);
  let y0 = h;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (room(y * w + x)) {
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  if (y1 < y0) return [];
  const tall = y1 - y0;
  // Rows a pen's width apart, closer in a small shape (a note's head), and
  // never more than `shadeRows` of them.
  const gap = Math.max(
    tall / (TRACE.shadeRows - 1),
    Math.min(penPx, tall / 2),
    1,
  );
  const rows = Math.max(1, Math.floor(tall / gap) + 1);
  const start = y0 + (tall - (rows - 1) * gap) / 2;
  const inside = (x: number, y: number) => {
    const X = Math.round(x);
    const Y = Math.round(y);
    if (X < 0 || Y < 0 || X >= w || Y >= h) return false;
    const i = Y * w + X;
    return (
      d[i] >= inset / 2 && (!clear || clear[i] >= halfPen + TRACE.holeMargin)
    );
  };
  const out: Traced[] = [];
  const stroke = (points: Point[]): Traced => ({
    points,
    closed: false,
    crosses: new Map(),
    touches: new Map(),
    horizontal: false,
  });
  // The pen turns down from `p` to `q` only if it stays in the shape.
  const stays = (p: Point, q: Point) => {
    for (let k = 1; k < 8; k++)
      if (!inside(p.x + ((q.x - p.x) * k) / 8, p.y + ((q.y - p.y) * k) / 8))
        return false;
    return true;
  };
  // Each row's runs of room, all of them (a heart's two lobes, the room
  // either side of ☻'s eyes). A stroke goes on down into the run under the
  // one it last drew; a run with none above it (past a hole, a lobe) starts
  // a stroke of its own, and a stroke with no run under it ends.
  let open: { points: Point[]; run: [number, number] }[] = [];
  for (let r = 0; r < rows; r++) {
    const y = Math.round(start + r * gap);
    const runs: [number, number][] = [];
    let from = -1;
    for (let x = 0; x <= w; x++) {
      const free = x < w && room(y * w + x);
      if (free && from < 0) from = x;
      if (!free && from >= 0) {
        if (x - 1 - from >= 1) runs.push([from, x - 1]);
        from = -1;
      }
    }
    const next: typeof open = [];
    for (const run of runs) {
      let best: (typeof open)[number] | undefined;
      let overlap = 0;
      for (const o of open) {
        if (next.includes(o)) continue;
        const shared =
          Math.min(o.run[1], run[1]) - Math.max(o.run[0], run[0]) + 1;
        const p = o.points[o.points.length - 1];
        // Into the run from its nearer end, as the pen comes back.
        const ltr = Math.abs(p.x - run[0]) <= Math.abs(p.x - run[1]);
        const a = { x: ltr ? run[0] : run[1], y };
        if (shared > overlap && stays(p, a)) {
          best = o;
          overlap = shared;
        }
      }
      if (best) {
        const p = best.points[best.points.length - 1];
        const ltr = Math.abs(p.x - run[0]) <= Math.abs(p.x - run[1]);
        best.points.push(
          { x: ltr ? run[0] : run[1], y },
          { x: ltr ? run[1] : run[0], y },
        );
        best.run = run;
        next.push(best);
      } else {
        const o = {
          points: [
            { x: run[0], y },
            { x: run[1], y },
          ],
          run,
        };
        out.push(stroke(o.points));
        next.push(o);
      }
    }
    open = next;
  }
  // A scrap of a row (a star's point) is not worth a stroke of its own; the
  // longest is kept, however short (a small note's head). The longest few
  // are kept, more where holes split the rows, in the order they began.
  const main = longest(out);
  const kept = out.filter((t) => t === main || length(t.points) >= 2 * penPx);
  const most = TRACE.shadeStrokes + 2 * holes;
  const longestFirst = [...kept].sort(
    (a, b) => length(b.points) - length(a.points),
  );
  return kept.filter((t) => longestFirst.indexOf(t) < most);
}

/** Thickens ink by a pixel all round. */
function grow(ink: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!ink[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X >= 0 && Y >= 0 && X < w && Y < h) out[Y * w + X] = 1;
        }
    }
  return out;
}

/** The outline of a colour picture and its strong colour edges, as a thin
 * ink map. */
function sketchEdges(bitmap: TraceBitmap, ink: Uint8Array): Uint8Array {
  const { width: w, height: h, rgba } = bitmap;
  const out = new Uint8Array(w * h);
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : ink[y * w + x];
  // A colour, blended onto white so the outside counts as white.
  const colour = (x: number, y: number): [number, number, number] => {
    if (!rgba || x < 0 || y < 0 || x >= w || y >= h) return [255, 255, 255];
    const i = (y * w + x) * 4;
    const a = rgba[i + 3] / 255;
    return [
      rgba[i] * a + 255 * (1 - a),
      rgba[i + 1] * a + 255 * (1 - a),
      rgba[i + 2] * a + 255 * (1 - a),
    ];
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!ink[i]) continue;
      // The outline: ink beside no ink.
      if (!at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1)) {
        out[i] = 1;
        continue;
      }
      if (!rgba) continue;
      const c = colour(x, y);
      const r = colour(x + 1, y);
      const d = colour(x, y + 1);
      const diff = Math.max(dist(c, r), dist(c, d));
      if (diff >= TRACE.sketchEdge) out[i] = 1;
    }
  // Thicken by a pixel so a broken edge joins up before thinning.
  return grow(out, w, h);
}

const dist = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** A small blob of ink: a dot (undefined, so a dab) when it is round, a
 * short tick along its length (an accent, a stroke of 氵) when it is long. */
function blob(pixels: number[], w: number, pen: number): Traced | undefined {
  const c = centroid(pixels, w);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const i of pixels) {
    const x = (i % w) + 0.5 - c.x;
    const y = Math.floor(i / w) + 0.5 - c.y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  let lo = Infinity;
  let hi = -Infinity;
  let side = 0;
  for (const i of pixels) {
    const x = (i % w) + 0.5 - c.x;
    const y = Math.floor(i / w) + 0.5 - c.y;
    const along = x * ux + y * uy;
    lo = Math.min(lo, along);
    hi = Math.max(hi, along);
    side = Math.max(side, Math.abs(-x * uy + y * ux));
  }
  const long = hi - lo;
  if (long < TRACE.tick * 2 * side || long < pen * 1.2) return undefined;
  // The pen's centre stops short of the ink's ends by about half its width.
  const inset = Math.min(side, long / 4);
  return {
    points: [
      { x: c.x + ux * (lo + inset), y: c.y + uy * (lo + inset) },
      { x: c.x + ux * (hi - inset), y: c.y + uy * (hi - inset) },
    ],
    closed: false,
    crosses: new Map(),
    touches: new Map(),
    horizontal: false,
  };
}

/** The 8-connected pieces of ink, each as its pixel indices. */
function components(ink: Uint8Array, w: number, h: number) {
  const seen = new Uint8Array(w * h);
  const out: { pixels: number[] }[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || seen[start]) continue;
    const pixels: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop() as number;
      pixels.push(i);
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx;
          const Y = y + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const j = Y * w + X;
          if (ink[j] && !seen[j]) {
            seen[j] = 1;
            stack.push(j);
          }
        }
    }
    out.push({ pixels });
  }
  return out;
}

function bounds(pixels: number[], w: number) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of pixels) {
    const x = i % w;
    const y = (i - x) / w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function centroid(pixels: number[], w: number): Point {
  let sx = 0;
  let sy = 0;
  for (const i of pixels) {
    const x = i % w;
    sx += x;
    sy += (i - x) / w;
  }
  return { x: sx / pixels.length + 0.5, y: sy / pixels.length + 0.5 };
}

// The eight neighbours, clockwise from north: P2..P9 in Zhang-Suen's names.
const RING: readonly [number, number][] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/** Guo-Hall thinning to a one-pixel skeleton (it keeps thick diagonal
 * strokes, which Zhang-Suen can wear away), then the corner pixels of a
 * staircase taken out so a line's middle has exactly two neighbours. */
function thin(src: Uint8Array, w: number, h: number): Uint8Array {
  const img = src.slice();
  const get = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : img[y * w + x];
  let changed = true;
  const remove: number[] = [];
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      remove.length = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          if (!img[y * w + x]) continue;
          // p2 north, then clockwise to p9 north-west.
          const [p2, p3, p4, p5, p6, p7, p8, p9] = RING.map(([dx, dy]) =>
            get(x + dx, y + dy),
          );
          const c =
            (!p2 && (p3 || p4) ? 1 : 0) +
            (!p4 && (p5 || p6) ? 1 : 0) +
            (!p6 && (p7 || p8) ? 1 : 0) +
            (!p8 && (p9 || p2) ? 1 : 0);
          if (c !== 1) continue;
          const n1 =
            (p9 || p2 ? 1 : 0) +
            (p3 || p4 ? 1 : 0) +
            (p5 || p6 ? 1 : 0) +
            (p7 || p8 ? 1 : 0);
          const n2 =
            (p2 || p3 ? 1 : 0) +
            (p4 || p5 ? 1 : 0) +
            (p6 || p7 ? 1 : 0) +
            (p8 || p9 ? 1 : 0);
          const n = Math.min(n1, n2);
          if (n < 2 || n > 3) continue;
          const m =
            pass === 0 ? (p6 || p7 || !p9) && p8 : (p2 || p3 || !p5) && p4;
          if (m) continue;
          remove.push(y * w + x);
        }
      for (const i of remove) img[i] = 0;
      if (remove.length) changed = true;
    }
  }
  // Staircase corners: a pixel with two side neighbours at a right angle
  // (north and east, say) whose neighbours all hang together without it
  // adds nothing to the line. (A line's end, with no such pair, stays.)
  let again = true;
  while (again) {
    again = false;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (!img[y * w + x]) continue;
        const on: number[] = [];
        for (let k = 0; k < 8; k++)
          if (get(x + RING[k][0], y + RING[k][1])) on.push(k);
        if (on.length < 2 || on.length > 4) continue;
        // RING: 0 north, 2 east, 4 south, 6 west.
        const has = (k: number) => on.includes(k);
        const corner =
          (has(0) && has(2)) ||
          (has(2) && has(4)) ||
          (has(4) && has(6)) ||
          (has(6) && has(0));
        if (!corner || groups(on) !== 1) continue;
        img[y * w + x] = 0;
        again = true;
      }
  }
  return img;
}

/** How many 8-connected groups the given ring positions form. */
function groups(on: number[]): number {
  const parent = on.map((_, i) => i);
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < on.length; i++)
    for (let j = i + 1; j < on.length; j++) {
      const [ax, ay] = RING[on[i]];
      const [bx, by] = RING[on[j]];
      if (Math.max(Math.abs(ax - bx), Math.abs(ay - by)) === 1)
        parent[find(i)] = find(j);
    }
  return new Set(on.map((_, i) => find(i))).size;
}

/** A branch of the skeleton between two nodes (or a loop with none). */
interface Edge {
  id: number;
  a: number;
  b: number;
  points: Point[];
  removed?: boolean;
}

interface Node {
  id: number;
  at: Point;
  edges: number[];
}

/** The strokes along a skeleton, and how many junctions its graph has. */
function traceSkeleton(skel: Uint8Array, w: number, h: number, pen: number) {
  const { nodes, edges } = graph(skel, w, h);
  prune(nodes, edges, pen);
  return { traced: chains(nodes, edges, pen), nodes: nodes.length };
}

/** The skeleton as a graph: ends and junctions (a cluster of touching
 * junction pixels is one node), and the branches between them. */
function graph(skel: Uint8Array, w: number, h: number) {
  const neighbours = (i: number) => {
    const x = i % w;
    const y = (i - x) / w;
    const out: number[] = [];
    for (const [dx, dy] of RING) {
      const X = x + dx;
      const Y = y + dy;
      if (X >= 0 && Y >= 0 && X < w && Y < h && skel[Y * w + X])
        out.push(Y * w + X);
    }
    return out;
  };
  const centre = (i: number): Point => ({
    x: (i % w) + 0.5,
    y: Math.floor(i / w) + 0.5,
  });
  const nodeOf = new Map<number, number>();
  const nodes: Node[] = [];
  const all: number[] = [];
  for (let i = 0; i < w * h; i++) if (skel[i]) all.push(i);
  for (const i of all) {
    const n = neighbours(i).length;
    if (n === 2 || nodeOf.has(i)) continue;
    // A node: flood its touching junction pixels into one.
    const id = nodes.length;
    const members: number[] = [];
    const stack = [i];
    nodeOf.set(i, id);
    while (stack.length) {
      const j = stack.pop() as number;
      members.push(j);
      if (neighbours(j).length < 3) continue;
      for (const k of neighbours(j))
        if (!nodeOf.has(k) && neighbours(k).length >= 3) {
          nodeOf.set(k, id);
          stack.push(k);
        }
    }
    const cs = members.map(centre);
    nodes.push({
      id,
      at: {
        x: cs.reduce((a, p) => a + p.x, 0) / cs.length,
        y: cs.reduce((a, p) => a + p.y, 0) / cs.length,
      },
      edges: [],
    });
  }
  const edges: Edge[] = [];
  const used = new Set<string>();
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const visited = new Uint8Array(w * h);
  for (const [pixel, id] of nodeOf) {
    for (const next of neighbours(pixel)) {
      if (nodeOf.get(next) === id) continue;
      if (used.has(key(pixel, next))) continue;
      used.add(key(pixel, next));
      const path: Point[] = [nodes[id].at];
      let prev = pixel;
      let cur = next;
      let end = nodeOf.get(cur);
      while (end === undefined) {
        visited[cur] = 1;
        path.push(centre(cur));
        const step = neighbours(cur).find(
          (k) => k !== prev && !used.has(key(cur, k)),
        );
        if (step === undefined) break;
        used.add(key(cur, step));
        prev = cur;
        cur = step;
        end = nodeOf.get(cur);
      }
      if (end === undefined) continue;
      used.add(key(prev, cur));
      path.push(nodes[end].at);
      const edge: Edge = { id: edges.length, a: id, b: end, points: path };
      edges.push(edge);
      nodes[id].edges.push(edge.id);
      nodes[end].edges.push(edge.id);
    }
  }
  // Loops with no node at all: rings of pixels each with two neighbours.
  for (const i of all) {
    if (visited[i] || nodeOf.has(i)) continue;
    const path: Point[] = [];
    let prev = -1;
    let cur = i;
    while (!visited[cur]) {
      visited[cur] = 1;
      path.push(centre(cur));
      const step = neighbours(cur).find((k) => k !== prev && !visited[k]);
      if (step === undefined) break;
      prev = cur;
      cur = step;
    }
    const id = nodes.length;
    nodes.push({ id, at: path[0], edges: [] });
    path.push(path[0]);
    const edge: Edge = { id: edges.length, a: id, b: id, points: path };
    edges.push(edge);
    nodes[id].edges.push(edge.id, edge.id);
  }
  return { nodes, edges };
}

const live = (node: Node, edges: Edge[]) =>
  node.edges.filter((e) => !edges[e].removed);

/** Leaves out short spurs (a branch from a junction to a loose end) and
 * joins the branches either side of a junction left with two. */
function prune(nodes: Node[], edges: Edge[], pen: number) {
  // A spur at a sharp tip (a star's point, the apex of a thin V): thinning
  // runs a whisker out to the tip from where the two sides meet. Its junction
  // has the spur and two sides that meet at a sharp angle.
  const tip = (spur: Edge) => {
    const da = live(nodes[spur.a], edges).length;
    const node = nodes[da === 1 ? spur.b : spur.a];
    const others = live(node, edges).filter((i) => i !== spur.id);
    if (others.length !== 2) return false;
    const reach = TRACE.reach * pen;
    // The two sides may be the two ends of one loop.
    const [u, v] =
      others[0] === others[1]
        ? [
            leaving(edges[others[0]], true, reach),
            leaving(edges[others[0]], false, reach),
          ]
        : others.map((i) => leaving(edges[i], edges[i].a === node.id, reach));
    const deg = (a: Point, b: Point) =>
      (Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y))) * 180) /
      Math.PI;
    if (deg(u, v) >= TRACE.tipAngle) return false;
    // A whisker runs out between the two sides, and no further than
    // thinning reaches into such a corner (its point lies 1 / sin(half the
    // angle) half-widths from where the sides' middles meet). A spur that
    // leans to one side and runs on past that is a stroke's end (₹'s bar,
    // carrying on past where the bowl leaves it), kept.
    const out = leaving(spur, spur.a === node.id, reach);
    const back = { x: -out.x, y: -out.y };
    const lopsided = Math.abs(deg(back, u) - deg(back, v)) >= TRACE.tipSymmetry;
    const halfWidth = (pen + 1) / 2;
    const whisker =
      halfWidth / Math.max(0.05, Math.sin((deg(u, v) * Math.PI) / 360)) + pen;
    return !(lopsided && length(spur.points) > whisker);
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of edges) {
      if (e.removed || e.a === e.b) continue;
      const da = live(nodes[e.a], edges).length;
      const db = live(nodes[e.b], edges).length;
      const spur = (da === 1 && db >= 3) || (db === 1 && da >= 3);
      if (!spur) continue;
      const len = length(e.points);
      if (len < TRACE.spur * pen || (len < TRACE.tip * pen && tip(e))) {
        e.removed = true;
        changed = true;
      }
    }
    // Two junctions a short bridge apart are one crossing that thinning
    // split (an X becomes two Ys): they are made one.
    for (const e of edges) {
      if (e.removed || e.a === e.b) continue;
      const A = nodes[e.a];
      const B = nodes[e.b];
      if (live(A, edges).length < 3 || live(B, edges).length < 3) continue;
      if (length(e.points) >= TRACE.bridge * pen) continue;
      e.removed = true;
      const at = {
        x: (e.points[0].x + e.points[e.points.length - 1].x) / 2,
        y: (e.points[0].y + e.points[e.points.length - 1].y) / 2,
      };
      for (const i of [...live(A, edges), ...live(B, edges)]) {
        const o = edges[i];
        if (o.a === B.id) o.a = A.id;
        if (o.b === B.id) o.b = A.id;
        if (o.a === A.id) o.points[0] = at;
        if (o.b === A.id) o.points[o.points.length - 1] = at;
      }
      A.edges = [...live(A, edges), ...live(B, edges)];
      A.at = at;
      B.edges = [];
      changed = true;
    }
    // A tiny loop at a junction is a knot of the thinning, not a stroke.
    for (const e of edges) {
      if (e.removed || e.a !== e.b) continue;
      const others = live(nodes[e.a], edges).filter((i) => i !== e.id);
      if (others.length && length(e.points) < 2 * TRACE.spur * pen) {
        e.removed = true;
        changed = true;
      }
    }
    for (const node of nodes) {
      const own = live(node, edges);
      if (own.length !== 2 || own[0] === own[1]) continue;
      const [e1, e2] = own.map((i) => edges[i]);
      // e1 ... node ... e2 becomes one branch.
      const p1 = e1.b === node.id ? e1.points : [...e1.points].reverse();
      const p2 = e2.a === node.id ? e2.points : [...e2.points].reverse();
      const from = e1.b === node.id ? e1.a : e1.b;
      const to = e2.a === node.id ? e2.b : e2.a;
      e2.removed = true;
      e1.a = from;
      e1.b = to;
      e1.points = [...p1, ...p2.slice(1)];
      node.edges = [];
      nodes[to].edges = nodes[to].edges.map((i) => (i === e2.id ? e1.id : i));
      changed = true;
    }
  }
}

/** The direction a branch leaves a node in, as a unit vector. */
function leaving(e: Edge, fromStart: boolean, reach: number) {
  const pts = fromStart ? e.points : [...e.points].reverse();
  const o = pts[0];
  let target = pts[pts.length - 1];
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    walked += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (walked >= reach) {
      target = pts[i];
      break;
    }
  }
  const dx = target.x - o.x;
  const dy = target.y - o.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: dx / d, y: dy / d };
}

/** The pen's paths through the graph: at each junction the branches that
 * line up best are joined (the smallest turn first), the rest end there. */
function chains(nodes: Node[], edges: Edge[], pen: number): Traced[] {
  // An end of a branch: the edge, and whether it is the edge's start.
  type End = { e: number; start: boolean };
  const endKey = (x: End) => x.e * 2 + (x.start ? 0 : 1);
  const link = new Map<number, End>();
  // End key -> the junction the branch goes straight on through there, and
  // how level it runs; or the junction it stops at.
  const crossing = new Map<number, { node: number; level: number }>();
  const touching = new Map<number, number>();
  for (const node of nodes) {
    const ends: End[] = [];
    for (const e of edges) {
      if (e.removed) continue;
      if (e.a === node.id) ends.push({ e: e.id, start: true });
      if (e.b === node.id) ends.push({ e: e.id, start: false });
    }
    if (ends.length < 2) continue;
    const dirs = ends.map((x) =>
      leaving(edges[x.e], x.start, TRACE.reach * pen),
    );
    const pairs: { i: number; j: number; turn: number }[] = [];
    for (let i = 0; i < ends.length; i++)
      for (let j = i + 1; j < ends.length; j++) {
        if (ends[i].e === ends[j].e && ends.length > 2) continue;
        // Going in along i and out along j: straight on when opposite.
        const dot = -(dirs[i].x * dirs[j].x + dirs[i].y * dirs[j].y);
        const turn =
          (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
        pairs.push({ i, j, turn });
      }
    pairs.sort((p, q) => p.turn - q.turn);
    const taken = new Set<number>();
    for (const p of pairs) {
      if (taken.has(p.i) || taken.has(p.j)) continue;
      // A node with two ends (a loop's own start) always joins them.
      if (ends.length > 2 && p.turn > TRACE.straightOn) continue;
      taken.add(p.i);
      taken.add(p.j);
      link.set(endKey(ends[p.i]), ends[p.j]);
      link.set(endKey(ends[p.j]), ends[p.i]);
      if (ends.length > 2) {
        const level = Math.abs(dirs[p.i].x - dirs[p.j].x) / 2;
        crossing.set(endKey(ends[p.i]), { node: node.id, level });
        crossing.set(endKey(ends[p.j]), { node: node.id, level });
      }
    }
    if (ends.length > 2)
      ends.forEach((x, i) => {
        if (!taken.has(i)) touching.set(endKey(x), node.id);
      });
  }
  const done = new Set<number>();
  const out: Traced[] = [];
  const loose = (x: End) => {
    const e = edges[x.e];
    return live(nodes[x.start ? e.a : e.b], edges).length === 1;
  };
  const walk = (first: End): Traced => {
    const points: Point[] = [];
    const crosses = new Map<number, { level: number; at: Point }>();
    const touches = new Map<number, Point>();
    let cur: End | undefined = first;
    let closed = false;
    let last: End | undefined;
    while (cur && !done.has(cur.e)) {
      done.add(cur.e);
      const e = edges[cur.e];
      const pts = cur.start ? e.points : [...e.points].reverse();
      points.push(...(points.length ? pts.slice(1) : pts));
      const far: End = { e: cur.e, start: !cur.start };
      last = far;
      const through = crossing.get(endKey(far));
      if (through)
        crosses.set(through.node, {
          level: through.level,
          at: nodes[through.node].at,
        });
      cur = link.get(endKey(far));
      if (cur && cur.e === first.e && cur.start === first.start) {
        closed = true;
        break;
      }
    }
    if (!closed && points.length > 1) {
      // Thinning stops half a pen short of a stroke's loose ends.
      if (loose(first)) extend(points, true, pen / 2);
      if (last && loose(last)) extend(points, false, pen / 2);
    }
    for (const x of last ? [first, last] : [first]) {
      const node = touching.get(endKey(x));
      if (node !== undefined) touches.set(node, nodes[node].at);
    }
    return { points, closed, crosses, touches, horizontal: false };
  };
  // Open paths first, from their loose ends.
  for (const e of edges) {
    if (e.removed || done.has(e.id)) continue;
    for (const start of [true, false]) {
      const x: End = { e: e.id, start };
      if (!link.has(endKey(x)) && !done.has(e.id)) out.push(walk(x));
    }
  }
  // What is left goes round: loops.
  for (const e of edges) {
    if (e.removed || done.has(e.id)) continue;
    const t = walk({ e: e.id, start: true });
    t.closed = true;
    out.push(t);
  }
  for (const t of out) {
    if (t.closed) {
      const a = t.points[0];
      const b = t.points[t.points.length - 1];
      if (Math.hypot(a.x - b.x, a.y - b.y) < 0.01) t.points.pop();
    }
  }
  return out.filter((t) => t.points.length > 0);
}

/** Lengthens a path at one end along its own direction. */
function extend(points: Point[], atStart: boolean, by: number) {
  const n = points.length;
  const end = atStart ? points[0] : points[n - 1];
  let from = end;
  for (let k = 1; k < n; k++) {
    from = atStart ? points[k] : points[n - 1 - k];
    if (Math.hypot(from.x - end.x, from.y - end.y) >= by * 2) break;
  }
  const dx = end.x - from.x;
  const dy = end.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return;
  const tip = { x: end.x + (dx / d) * by, y: end.y + (dy / d) * by };
  if (atStart) points[0] = tip;
  else points[n - 1] = tip;
}

function length(points: Point[]) {
  let sum = 0;
  for (let i = 1; i < points.length; i++)
    sum += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
    );
  return sum;
}

/** A light smoothing: each inner point moved toward its neighbours' mean,
 * twice. A closed path wraps around. */
function smooth(points: Point[], closed: boolean): Point[] {
  let pts = points;
  const n = pts.length;
  if (n < 3) return pts;
  for (let round = 0; round < 2; round++) {
    pts = pts.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const a = pts[(i - 1 + n) % n];
      const b = pts[(i + 1) % n];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  }
  return pts;
}

/** Ramer-Douglas-Peucker. A closed path is split at its farthest point so
 * both halves keep their shape. */
function simplify(points: Point[], tol: number, closed: boolean): Point[] {
  if (points.length < 3) return points;
  if (closed) {
    let far = 0;
    let best = -1;
    for (let i = 0; i < points.length; i++) {
      const d = Math.hypot(
        points[i].x - points[0].x,
        points[i].y - points[0].y,
      );
      if (d > best) {
        best = d;
        far = i;
      }
    }
    const a = rdp([...points.slice(0, far + 1)], tol);
    const b = rdp([...points.slice(far), points[0]], tol);
    return [...a, ...b.slice(1, -1)];
  }
  return rdp(points, tol);
}

function rdp(points: Point[], tol: number): Point[] {
  if (points.length < 3) return points;
  const a = points[0];
  const b = points[points.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  let far = -1;
  let best = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d =
      len < 1e-9
        ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs(dx * (a.y - p.y) - dy * (a.x - p.x)) / len;
    if (d > best) {
      best = d;
      far = i;
    }
  }
  if (best <= tol) return [a, b];
  const left = rdp(points.slice(0, far + 1), tol);
  const right = rdp(points.slice(far), tol);
  return [...left, ...right.slice(1)];
}

/** Turns a stroke the way a hand writes it: a horizontal one left to right,
 * any other from its top; a loop from its top, counter-clockwise. */
function direct(t: Traced) {
  const pts = t.points;
  if (pts.length < 2) return;
  if (t.closed) {
    let top = 0;
    for (let i = 1; i < pts.length; i++)
      if (
        pts[i].y < pts[top].y - 1e-9 ||
        (Math.abs(pts[i].y - pts[top].y) < 1e-9 && pts[i].x < pts[top].x)
      )
        top = i;
    let rolled = [...pts.slice(top), ...pts.slice(0, top)];
    // y grows down, so a positive shoelace sum turns clockwise on screen.
    let area = 0;
    for (let i = 0; i < rolled.length; i++) {
      const p = rolled[i];
      const q = rolled[(i + 1) % rolled.length];
      area += p.x * q.y - q.x * p.y;
    }
    if (area > 0) rolled = [rolled[0], ...rolled.slice(1).reverse()];
    t.points = [...rolled, rolled[0]];
    return;
  }
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  t.horizontal = Math.abs(dx) > Math.abs(dy) * 1.2;
  if (!forward({ x: dx, y: dy })) t.points = [...pts].reverse();
}

/** Whether a pen moving by `v` moves the way a hand writes: down (a sweep
 * down to the left included), or to the right (rising a little included),
 * never up or to the left. */
const forward = (v: Point) =>
  v.y > 0.35 * Math.abs(v.x) || (v.x > 0 && -v.y < 0.8 * v.x);

const near = (a: Point, b: Point, d: number) =>
  Math.hypot(a.x - b.x, a.y - b.y) < d;

/** Where a path turns sharply (more than `TRACE.corner` degrees, measured
 * over `reach` either side), as indices of its points. */
function corners(points: Point[], closed: boolean, reach: number): number[] {
  const n = points.length;
  if (n < 5) return [];
  // Distances along the path, for walking `reach` either way.
  const along = [0];
  for (let i = 1; i < n; i++)
    along.push(
      along[i - 1] +
        Math.hypot(
          points[i].x - points[i - 1].x,
          points[i].y - points[i - 1].y,
        ),
    );
  const total = along[n - 1];
  const turn: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (!closed && (along[i] < reach || total - along[i] < reach)) continue;
    let j = i;
    let k = i;
    for (let step = 1; step < n; step++) {
      j = closed ? (i - step + n) % n : i - step;
      const d = closed
        ? (along[i] - along[j] + total) % total
        : along[i] - along[j];
      if (j <= 0 && !closed) break;
      if (d >= reach) break;
    }
    for (let step = 1; step < n; step++) {
      k = closed ? (i + step) % n : i + step;
      const d = closed
        ? (along[k] - along[i] + total) % total
        : along[k] - along[i];
      if (k >= n - 1 && !closed) break;
      if (d >= reach) break;
    }
    const a = { x: points[i].x - points[j].x, y: points[i].y - points[j].y };
    const b = { x: points[k].x - points[i].x, y: points[k].y - points[i].y };
    const la = Math.hypot(a.x, a.y);
    const lb = Math.hypot(b.x, b.y);
    if (la < 1e-9 || lb < 1e-9) continue;
    const cos = (a.x * b.x + a.y * b.y) / (la * lb);
    turn[i] = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (turn[i] < TRACE.corner) continue;
    const prev = turn[(i - 1 + n) % n];
    const next = turn[(i + 1) % n];
    if (turn[i] >= prev && turn[i] > next) out.push(i);
  }
  return out;
}

/** The strokes a hand writes for one traced path. The pen only moves down
 * or to the right, so a path is cut where it turns sharply into going up
 * or left (a box's far side, its top coming back), and each piece written
 * its own way; pieces meeting at a corner are joined again where a hand
 * keeps the pen down: across then down (ㄱ), or down then across (ㄴ)
 * unless that would close a box. A smooth loop (o, ㅇ) stays whole, and so
 * does a hook or a short tail. */
function strokesOf(t: Traced, pen: number): Traced[] {
  const n = t.points.length;
  let cut = corners(t.points, t.closed, TRACE.cornerReach * pen);
  if (t.closed && cut.length < 2) return [t];
  if (!cut.length) return [t];
  const minPiece = TRACE.hook * pen;
  const pieceLen = (a: number, b: number) => {
    let sum = 0;
    for (let i = a; i !== b; i = (i + 1) % n) {
      const j = (i + 1) % n;
      sum += Math.hypot(
        t.points[j].x - t.points[i].x,
        t.points[j].y - t.points[i].y,
      );
    }
    return sum;
  };
  // Leave out corners that would cut off a hook or a short tail.
  let changed = true;
  while (changed && cut.length) {
    changed = false;
    const bounds = t.closed ? cut : [0, ...cut, n - 1];
    const m = bounds.length;
    for (let c = 0; c < m - (t.closed ? 0 : 1); c++) {
      const a = bounds[c];
      const b = bounds[(c + 1) % m];
      if (pieceLen(a, b) >= minPiece) continue;
      // Drop the corner at the shorter piece's inner side.
      const drop = t.closed ? b : c === 0 ? b : a;
      cut = cut.filter((x) => x !== drop);
      changed = true;
      break;
    }
  }
  if (t.closed && cut.length < 2) return [t];
  if (!cut.length) return [t];
  const bounds = t.closed ? cut : [0, ...cut, n - 1];
  const pieces: Traced[] = [];
  for (let c = 0; c < bounds.length - (t.closed ? 0 : 1); c++) {
    const a = bounds[c];
    const b = bounds[(c + 1) % bounds.length];
    const points: Point[] = [];
    for (let i = a; ; i = (i + 1) % n) {
      points.push(t.points[i]);
      if (i === b) break;
    }
    const v = {
      x: points[points.length - 1].x - points[0].x,
      y: points[points.length - 1].y - points[0].y,
    };
    pieces.push({
      points: forward(v) ? points : points.reverse(),
      closed: false,
      crosses: new Map(),
      touches: new Map(),
      horizontal: false,
    });
  }
  // A closed shape is cut only when it is a box (口, ㅁ), its sides level
  // or upright; a star or a triangle is drawn round in one stroke.
  const square = (piece: Traced) => {
    const a = piece.points[0];
    const b = piece.points[piece.points.length - 1];
    const angle =
      (Math.atan2(Math.abs(b.y - a.y), Math.abs(b.x - a.x)) * 180) / Math.PI;
    return angle < 25 || angle > 65;
  };
  if (t.closed && !pieces.every(square)) return [t];
  // Each piece keeps the junctions it passes.
  const close = pen * 1.5;
  for (const piece of pieces) {
    for (const [node, c] of t.crosses)
      if (piece.points.some((p) => near(p, c.at, close)))
        piece.crosses.set(node, c);
    for (const [node, at] of t.touches)
      if (piece.points.some((p) => near(p, at, close)))
        piece.touches.set(node, at);
  }
  const dir = (piece: Traced) => {
    const a = piece.points[0];
    const b = piece.points[piece.points.length - 1];
    return { x: b.x - a.x, y: b.y - a.y };
  };
  const across = (v: Point) => v.x > 0 && Math.abs(v.y) <= v.x;
  const down = (v: Point) => v.y > 0 && v.y > Math.abs(v.x) * 0.5;
  const endOf = (piece: Traced) => piece.points[piece.points.length - 1];
  const join = (a: Traced, b: Traced) => {
    a.points = [...a.points, ...b.points.slice(1)];
    for (const [k, v] of b.crosses) a.crosses.set(k, v);
    for (const [k, v] of b.touches) a.touches.set(k, v);
    pieces.splice(pieces.indexOf(b), 1);
  };
  // Across then down first (ㄱ), then down then across (ㄴ).
  for (const kind of ["across-down", "down-across"] as const) {
    let joined = true;
    while (joined) {
      joined = false;
      for (const a of pieces) {
        const b = pieces.find(
          (b) => b !== a && near(endOf(a), b.points[0], close),
        );
        if (!b) continue;
        const va = dir(a);
        const vb = dir(b);
        const ok =
          kind === "across-down"
            ? across(va) && down(vb)
            : down(va) &&
              across(vb) &&
              !pieces.some(
                (o) => o !== a && o !== b && near(endOf(o), endOf(b), close),
              );
        if (!ok) continue;
        join(a, b);
        joined = true;
        break;
      }
    }
  }
  return pieces;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const boxOf = (pts: Point[]): Box => ({
  x0: Math.min(...pts.map((p) => p.x)),
  y0: Math.min(...pts.map((p) => p.y)),
  x1: Math.max(...pts.map((p) => p.x)),
  y1: Math.max(...pts.map((p) => p.y)),
});

/** The order a hand writes the strokes in: a solid shape's outline before
 * the strokes leaving it, and of those that meet, the one on the shape
 * first (♪: the head, the stem, then the flag); a shape's shading straight
 * after its outline; of two strokes that cross, the more level one first
 * (十, 左, さ: the bar, then the other), unless the other turns back a long
 * way below the crossing (女: く before the bar); a stroke that goes
 * through a junction before one that stops there (木: the bar and the
 * upright before the sweeps from their crossing); a stroke above another it
 * shares columns with first, and a dot or short stroke well clear above
 * any other; else one left of another first; else by where
 * they start, top then left. */
function order(all: Traced[], pen: number): Traced[] {
  const strokes = all.filter((t) => !t.fills);
  const tol = Math.max(1, pen * 0.75);
  const ends = (t: Traced) => [t.points[0], t.points[t.points.length - 1]];
  const outlines = strokes.filter((t) => t.outline);
  const meet = (a: Traced, b: Traced) =>
    ends(a).some((p) => toPath(p, b.points) < 2 * pen) ||
    ends(b).some((p) => toPath(p, a.points) < 2 * pen);
  // How many strokes away from a solid shape each stroke attached to one
  // is: 1 for one leaving the shape (a note's stem), 2 for one leaving that
  // (its flag), and so on.
  const rank = new Map<Traced, number>();
  let ring = outlines;
  for (let r = 1; ring.length && r < 8; r++) {
    const next = strokes.filter(
      (t) => !t.outline && !rank.has(t) && ring.some((o) => meet(t, o)),
    );
    for (const t of next) rank.set(t, r);
    ring = next;
  }
  /** Whether `t`, below where it crosses at `at`, turns back a long way
   * (女's く: down to the left, then far to the right), not just a hook. */
  const turnsBack = (t: Traced, at: Point) => {
    const below = t.points.filter((p) => p.y > at.y);
    const lead = below.find((p) => Math.abs(p.x - at.x) > pen);
    if (!lead) return false;
    const dir = Math.sign(lead.x - at.x);
    let far = at.x;
    for (const p of below) if (dir * (p.x - far) > 0) far = p.x;
    const end = t.points[t.points.length - 1];
    const out = dir * (far - at.x);
    const back = dir * (far - end.x);
    return back >= 3 * pen && back >= 2 * out;
  };
  const boxes = new Map(strokes.map((t) => [t, boxOf(t.points)]));
  const small = (t: Traced) => length(t.points) < 3 * pen;
  const top = Math.min(
    ...strokes
      .filter((t) => !small(t))
      .map((t) => boxes.get(t)?.y0 ?? Infinity),
  );
  const crown = (t: Traced) =>
    small(t) && (boxes.get(t) as Box).y1 <= top + tol;
  // Whether a stroke sets off from a junction (as 木's sweeps do).
  const startsAt = (t: Traced, node: number) => {
    const at = t.touches.get(node);
    const p = t.points[0];
    return !!at && Math.hypot(p.x - at.x, p.y - at.y) < 2 * pen;
  };
  const before = (a: Traced, b: Traced): boolean => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (a.outline && rb) return true;
    if (b.outline && ra) return false;
    // A shape's outline before those of its holes (☻: the face, then its
    // eyes and mouth).
    if (a.outline && b.outline && a.shape === b.shape && !a.hole !== !b.hole)
      return !a.hole;
    if (ra && rb && ra !== rb) return ra < rb;
    for (const [node, { level, at }] of a.crosses) {
      const other = b.crosses.get(node);
      if (other !== undefined && Math.abs(other.level - level) > 0.15) {
        // A level stroke goes first (十, 左, さ), unless the other slants
        // there and turns back a long way below (女: く before the bar).
        const slant = (v: number) => v >= TRACE.slant[0] && v < TRACE.slant[1];
        if (level >= TRACE.slant[1] && slant(other.level))
          return !turnsBack(b, other.at);
        if (other.level >= TRACE.slant[1] && slant(level))
          return turnsBack(a, at);
        return level > other.level;
      }
      if (startsAt(b, node)) return true;
    }
    for (const node of a.touches.keys())
      if (b.crosses.has(node) && startsAt(a, node)) return false;
    const A = boxes.get(a) as Box;
    const B = boxes.get(b) as Box;
    const columns = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) > -tol;
    if (columns && A.y1 <= B.y0 + tol && !(B.y1 <= A.y0 + tol)) return true;
    if (columns && B.y1 <= A.y0 + tol && !(A.y1 <= B.y0 + tol)) return false;
    // A dot or a short stroke on top of the whole character, well clear
    // above another stroke, comes before it (永, 文, 方).
    if (crown(a) && A.y1 < B.y0 - tol) return true;
    if (crown(b) && B.y1 < A.y0 - tol) return false;
    if (A.x1 <= B.x0 + tol && !(B.x1 <= A.x0 + tol)) return true;
    return false;
  };
  const key = (t: Traced) => t.points[0].y + t.points[0].x * 0.5;
  const left = [...strokes];
  const out: Traced[] = [];
  while (left.length) {
    const free = left.filter((b) => !left.some((a) => a !== b && before(a, b)));
    const pool = free.length ? free : left;
    let best = pool[0];
    for (const t of pool) if (key(t) < key(best)) best = t;
    out.push(best);
    left.splice(left.indexOf(best), 1);
    // A shape's shading straight after its outline, and those of its holes
    // (☻: the face, its eyes and mouth, then the shading round them).
    const { shape } = best;
    if (
      best.outline &&
      !strokes.some((t) => t.outline && t.shape === shape && !out.includes(t))
    )
      for (const t of all) if (t.fills && t.shape === shape) out.push(t);
  }
  return out;
}

/** How far `p` is from the path through `points`. */
function toPath(p: Point, points: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[Math.min(i + 1, points.length - 1)];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const l2 = vx * vx + vy * vy;
    const t = l2
      ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2))
      : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy));
  }
  return best;
}

const longest = (strokes: Traced[]) => {
  let best: Traced | undefined;
  let bestLen = -1;
  for (const t of strokes) {
    const l = length(t.points);
    if (l > bestLen) {
      bestLen = l;
      best = t;
    }
  }
  return best;
};

/** Keeps a dense glyph cheap: the longest strokes, in their order, and at
 * most `TRACE.maxPoints` points, simplifying harder until it fits. */
function cap(strokes: Traced[], maxStrokes: number, unitsPerPx: number) {
  let out = strokes;
  const limit = maxStrokes || TRACE.maxStrokes;
  if (out.length > limit) {
    const keep = new Set(
      [...out]
        .sort((a, b) => length(b.points) - length(a.points))
        .slice(0, limit),
    );
    out = out.filter((t) => keep.has(t));
  }
  let tol = TRACE.simplify / unitsPerPx;
  const total = () => out.reduce((sum, t) => sum + t.points.length, 0);
  for (let round = 0; round < 8 && total() > TRACE.maxPoints; round++) {
    tol *= 1.6;
    for (const t of out) {
      const closed = t.closed;
      const body = closed ? t.points.slice(0, -1) : t.points;
      const simpler = simplify(body, tol, closed);
      t.points = closed ? [...simpler, simpler[0]] : simpler;
    }
  }
  return out;
}
