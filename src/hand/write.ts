/** Words written by the tutor's hand: a line of text turned into pen strokes,
 * letter by letter, left to right, in the single-stroke Hershey Simplex
 * alphabet (src/hand/glyphs.ts), walked by the same pen as every mark
 * (`penPlan` in src/hand/stroke.ts).
 *
 * The same text, hand and seed always give the same strokes, so writing
 * redraws identically on resize and replay. Each hand slants its letters its
 * own way (`Hand.writeSlant`); each piece of writing varies the size of its
 * letters a little, lets its baseline drift slowly and its spacing breathe,
 * all from its seed. Every number is in `HAND.write`.
 *
 * What is written, each character (as a reader sees one: a letter with its
 * accents, an emoji with its modifiers) from the first source that has it:
 * - printable ASCII and the dashes and minus sign, printed from the
 *   alphabet as a neat hand prints English (src/hand/print.ts); typographic
 *   look-alikes as the ASCII they look like (curly quotes, the ellipsis, a
 *   non-breaking space, a tab or a line break);
 * - Greek (Hershey Simplex Greek) and Cyrillic (drawn in the same style)
 *   (src/hand/glyphs-extra.ts);
 * - the symbols a tutor writes, drawn by hand (src/hand/symbols.ts);
 * - a letter with accents, the accents written on it after the letter
 *   (src/hand/accents.ts);
 * - anything else (another script, a rare symbol, an emoji), traced from the
 *   page's own font into pen strokes (src/hand/trace-glyphs.ts, installed in
 *   the browser with `useTracedGlyphs`).
 * Only where none of these can draw it (no page to trace from, as in tests)
 * is a character set as text and wiped in from left to right in its place,
 * over the time a letter takes (`Writing.wipes`), never popped in whole. */
import { HAND, between, markSeed, subRng } from "./hand";
import type { Hand } from "./hand";
import { accentedGlyph } from "./accents";
import { extraRecord } from "./glyphs-extra";
import { recordGlyph } from "./pen-glyph";
import { printGlyph } from "./print";
import type { GlyphLookup, PenGlyph } from "./pen-glyph";
import { symbolGlyph } from "./symbols";
import { penPlan } from "./stroke";
import type { PenPath, Point, StrokePlan } from "./stroke";

/** A character set as text and wiped in, left to right. */
export interface WipedChar {
  text: string;
  /** Its box in the writing's own pixels (the writing's top-left is 0, 0). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Font size, pixels. */
  size: number;
  /** When the wipe starts and ends, milliseconds from the writing's start. */
  from: number;
  to: number;
}

/** A line of handwriting, in its own box. */
export interface Writing {
  /** The strokes, in the box's pixels, timed from the first pen-down. */
  plan: StrokePlan;
  /** Characters with no letter in the alphabet, in order. */
  wipes: WipedChar[];
  /** The box: `w` by `h`, the same as `writingSize` gives for the text. */
  w: number;
  h: number;
  /** The baseline's height in the box. */
  baseline: number;
  /** Milliseconds from the first stroke to the last stroke or wipe. */
  duration: number;
}

export interface WriteOptions {
  /** Font size, pixels. */
  px: number;
  /** Line width, pixels; from the font size when left out. */
  strokeWidth?: number;
}

const W = HAND.write;
/** True for a printable ASCII character, which the alphabet has. */
const isAscii = (ch: string) => {
  const code = ch.codePointAt(0) ?? 0;
  return code >= 32 && code <= 126;
};

const LOOKALIKES: Readonly<Record<string, string>> = {
  "‘": "'",
  "’": "'",
  "‚": ",",
  "“": '"',
  "”": '"',
  "„": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "…": "...",
  " ": " ",
  " ": " ",
  "\t": " ",
  "\n": " ",
  "\r": " ",
};

/** One character of the line as written: a letter from the alphabet or a
 * character to wipe in. */
type Piece =
  | {
      kind: "glyph";
      ch: string;
      glyph: PenGlyph;
      advance: number;
      /** From the font's own records, which draw an i's dot first. */
      record: boolean;
    }
  | { kind: "space"; advance: number }
  | { kind: "wipe"; ch: string; advance: number };

/** A character wiped in (nothing could draw it with the pen) from a wide
 * script, a picture or a flag, or an arrow or operator the symbols lack, is
 * about as wide as a letter is tall: it takes a whole em. Anything else is
 * about the width of a letter. */
const WIDE =
  /[←-⏿─-⟿⤀-⯿⺀-꓏가-힣豈-﫿＀-｠\u{1f1e6}-\u{1f1ff}]|\p{Extended_Pictographic}/u;

/** Characters that take no room and show nothing on their own: a zero-width
 * space or joiner, a direction mark, a soft hyphen, a lone accent. */
const INVISIBLE = /^[\p{Cf}\p{Mn}\p{Me}]*$/u;

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

/** The characters as a reader sees them: a letter with its accents, an
 * emoji with its modifiers, a flag, each one. */
const clusters = (text: string): string[] =>
  segmenter ? [...segmenter.segment(text)].map((s) => s.segment) : [...text];

/** Glyphs traced from the page's own font, for any character the tables
 * below lack (src/hand/trace-glyphs.ts installs them in the browser). */
let traced: GlyphLookup | undefined;

/** Sets (or, with undefined, removes) the lookup that traces a character the
 * tables lack from the page's font. Writing measured before and after it is
 * set differs, so it is set once, at start. */
export function useTracedGlyphs(lookup: GlyphLookup | undefined) {
  traced = lookup;
  known.clear();
}

const known = new Map<string, PenGlyph | undefined>();

/** The pen strokes of one character, from the first source that has it: the
 * alphabet, its Greek and Cyrillic, a symbol drawn by hand, a letter with its
 * accents, or a glyph traced from the page's font. */
const glyphOf: GlyphLookup = (cluster) => {
  if (known.has(cluster)) return known.get(cluster);
  const single = [...cluster].length === 1;
  const ascii = single ? printGlyph(cluster) : undefined;
  const extra = single && !ascii ? extraRecord(cluster) : undefined;
  let glyph: PenGlyph | undefined =
    ascii ?? (extra ? recordGlyph(extra) : undefined);
  glyph ??= symbolGlyph(cluster);
  glyph ??= accentedGlyph(cluster, glyphOf);
  glyph ??= traced?.(cluster);
  const usable =
    glyph && Number.isFinite(glyph.right - glyph.left) ? glyph : undefined;
  known.set(cluster, usable);
  return usable;
};

/** True when a character's strokes are the font's own record. */
const fromRecord = (ch: string) =>
  [...ch].length === 1 && (isAscii(ch) || extraRecord(ch) !== undefined);

/** The text as the hand writes it, one piece per character, each with its
 * advance in the font's units. */
function piecesOf(text: string): Piece[] {
  const out: Piece[] = [];
  const mapped = [...String(text ?? "").normalize("NFC")]
    .map((ch) => LOOKALIKES[ch] ?? ch)
    .join("");
  for (const cluster of clusters(mapped)) {
    // A format character (a joiner, a direction mark) clings to the letter
    // before it but shows nothing; inside an emoji it joins its parts.
    const ch = /\p{Extended_Pictographic}/u.test(cluster)
      ? cluster
      : cluster.replace(/\p{Cf}/gu, "");
    if (INVISIBLE.test(ch)) continue;
    const glyph = glyphOf(ch);
    if (glyph) {
      const advance = Math.max(0, glyph.right - glyph.left);
      out.push(
        glyph.strokes.length === 0
          ? { kind: "space", advance }
          : { kind: "glyph", ch, glyph, advance, record: fromRecord(ch) },
      );
      continue;
    }
    // Nothing draws it (a cluster is wiped in whole, so an accent nothing
    // could place stays on its letter).
    out.push({
      kind: "wipe",
      ch,
      advance: (WIDE.test(ch) ? 1 : W.wipeWidth) * W.unitsPerPx,
    });
  }
  return out;
}

/** The characters of `text` that have no letter in the alphabet and are
 * wiped in instead, each once, in the order they first appear. */
export function wipedCharacters(text: string): string[] {
  const seen: string[] = [];
  for (const piece of piecesOf(text))
    if (piece.kind === "wipe" && !seen.includes(piece.ch)) seen.push(piece.ch);
  return seen;
}

/** The ink's reach above and below, in the font's units. */
const reachOf = new WeakMap<PenGlyph, { top: number; bottom: number }>();
const reach = (glyph: PenGlyph) => {
  let found = reachOf.get(glyph);
  if (!found) {
    let top = Infinity;
    let bottom = -Infinity;
    for (const stroke of glyph.strokes)
      for (const p of stroke) {
        if (Number.isFinite(p.y)) {
          top = Math.min(top, p.y);
          bottom = Math.max(bottom, p.y);
        }
      }
    found = { top, bottom };
    reachOf.set(glyph, found);
  }
  return found;
};

/** The line's top and bottom in the font's units: the alphabet's own, grown
 * for a character that reaches further (an accent on a capital, a stacked
 * script, an emoji), with room for the letters' size and baseline wander. */
const extentOf_ = (pieces: readonly Piece[]) => {
  // The alphabet's own tallest letters fill W.top..W.bottom exactly; a
  // character reaching past them gets what it reaches past, and room for its
  // size to vary.
  const room = 1 + W.sizeSpread;
  let top: number = W.top;
  let bottom: number = W.bottom;
  for (const piece of pieces) {
    if (piece.kind !== "glyph") continue;
    const { top: t, bottom: b } = reach(piece.glyph);
    if (t < W.top) top = Math.min(top, 9 - (9 - t) * room - 1);
    if (b > W.bottom) bottom = Math.max(bottom, 9 + (b - 9) * room + 1);
  }
  return { top, bottom };
};

const sizeOf = (pieces: readonly Piece[], px: number) => {
  const u = px / W.unitsPerPx;
  const advance = pieces.reduce((sum, piece) => sum + piece.advance, 0);
  const { top, bottom } = extentOf_(pieces);
  return {
    w: advance * u + 2 * W.padX * px,
    h: (bottom - top) * u + 2 * W.padY * px,
  };
};

/** The box a line of handwriting takes at font size `px`, before it is
 * written: whatever hand writes it and however its letters vary, the pen's
 * path stays inside; the pen's own width may reach a pixel past the top or
 * bottom, well within the gap kept around a label. */
export function writingSize(
  text: string,
  px: number,
): { w: number; h: number } {
  return sizeOf(piecesOf(text), px > 0 ? px : 1);
}

/** The line width handwriting at font size `px` is written with, pixels,
 * when the caller gives none. */
export function writingPenWidth(px: number): number {
  return Math.max(W.penWidthMin, W.penWidthShare * (px > 0 ? px : 1));
}

/** One pass of corner cutting, ends kept: a pen rounds the corners a font
 * draws sharp. */
function softened(points: readonly Point[]): Point[] {
  if (points.length < 3) return [...points];
  const out: Point[] = [points[0]];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    out.push(
      { x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 },
      { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 },
    );
  }
  out.push(points[points.length - 1]);
  return out;
}

/** The font's dots are loops at most this many units across. */
const DOT_UNITS = 2.5;

const extentOf = (points: readonly Point[]) => {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  };
};
const isDot = (stroke: readonly Point[]) => {
  const box = extentOf(stroke);
  return stroke.length > 2 && Math.max(box.w, box.h) <= DOT_UNITS;
};
const centreOf = (stroke: readonly Point[]): Point => {
  const box = extentOf(stroke);
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
};

const lengthOf = (points: readonly Point[]) => {
  let total = 0;
  for (let i = 1; i < points.length; i++)
    total += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
    );
  return total;
};

/**
 * Writes a line of text with a hand. `seed` names this piece of writing (a
 * mark's key, a board element's id), so it is written the same way every
 * time and differently from every other. The strokes are in the writing's
 * own box, `writingSize(text, px)` large, with its top-left at 0, 0.
 */
export function writeText(
  text: string,
  hand: Hand,
  seed: string | number,
  options: WriteOptions,
): Writing {
  const px = options.px > 0 && Number.isFinite(options.px) ? options.px : 1;
  const u = px / W.unitsPerPx;
  const pieces = piecesOf(text);
  const { w, h } = sizeOf(pieces, px);
  const baseline = W.padY * px + (9 - extentOf_(pieces).top) * u;
  const base = markSeed(hand, `write:${seed}`);
  const stream = (purpose: string) => subRng(base, purpose);

  // The gaps breathe, but the line keeps its length: the stretch of each is
  // drawn and the whole is scaled back to the length the box was made for.
  // Only the gap breathes, not the letter: a share of a whole letter's room
  // would move a letter by half the gap beside it.
  const spacing = stream("spacing");
  const stretched = pieces.map((piece) => {
    const gap =
      piece.kind === "glyph"
        ? Math.min(piece.advance, 2 * W.bearing)
        : piece.advance;
    return piece.advance + gap * between(spacing, -1, 1) * W.spacingSpread;
  });
  const nominal = pieces.reduce((sum, piece) => sum + piece.advance, 0);
  const actual = stretched.reduce((sum, value) => sum + value, 0);
  const fit = actual > 0 ? nominal / actual : 1;

  // The baseline drifts slowly along the line: two slow swings.
  const drift = stream("drift");
  const swings = [0, 1].map((k) => ({
    size: (k === 0 ? 1 : 0.5) * between(drift, 0.5, 1),
    cycles: between(drift, 0.3, 1.1),
    phase: between(drift, 0, 2 * Math.PI),
  }));
  const driftAt = (f: number) =>
    (W.baselineDrift *
      px *
      swings.reduce(
        (sum, s) =>
          sum + s.size * Math.sin(2 * Math.PI * s.cycles * f + s.phase),
        0,
      )) /
    1.5;

  const slant = Math.tan(hand.writeSlant);
  const tempo = hand.tempo;
  const pace = between(
    stream("pace"),
    1 - HAND.time.durationSpread,
    1 + HAND.time.durationSpread,
  );
  const pauses = stream("pauses");
  const pause = ([low, high]: readonly number[]) =>
    between(pauses, low, high) * tempo;

  // Each stroke and wipe in order, with the time before it; times are put
  // together at the end, once the whole has been fitted to `maxMs`.
  interface Step {
    before: number;
    duration: number;
    path?: Point[];
    wipe?: Omit<WipedChar, "from" | "to">;
  }
  const steps: Step[] = [];
  let x = W.padX * px;
  let gapBefore = 0;
  pieces.forEach((piece, at) => {
    const advance = stretched[at] * fit * u;
    const left = x;
    x += advance;
    const f = nominal > 0 ? (left - W.padX * px) / (nominal * u) : 0;
    if (piece.kind === "space") {
      gapBefore = Math.max(gapBefore, pause(W.wordPenUpMs));
      return;
    }
    const between_ = steps.length
      ? Math.max(gapBefore, pause(W.letterPenUpMs))
      : 0;
    gapBefore = 0;
    const rng = stream(`letter:${at}`);
    const lineY =
      baseline + driftAt(f) + between(rng, -1, 1) * W.baselineJitter * px;
    if (piece.kind === "wipe") {
      const size = px * (1 + between(rng, -1, 1) * W.sizeSpread);
      const tall = 21 * u;
      steps.push({
        before: between_,
        duration: W.wipeMs * tempo * pace,
        wipe: {
          text: piece.ch,
          x: left,
          y: lineY - tall,
          w: advance,
          h: tall + 4 * u,
          size,
        },
      });
      return;
    }
    const scale = u * (1 + between(rng, -1, 1) * W.sizeSpread);
    const lean = (between(rng, -1, 1) * W.letterLeanDegrees * Math.PI) / 180;
    const cos = Math.cos(lean);
    const sin = Math.sin(lean);
    const leftEdge = piece.glyph.left;
    // The letter sits in the middle of its own room, as the font sets it.
    const room = piece.advance * scale;
    const cx = left + advance / 2;
    const place = (p: Point): Point => {
      const lx = (p.x - leftEdge) * scale - room / 2;
      const ly = (p.y - 9) * scale;
      // Lean about the letter's foot, then the hand's slant (a shear about
      // the baseline: what is above it moves right).
      const rx = lx * cos - ly * sin;
      const ry = lx * sin + ly * cos;
      return { x: cx + rx - ry * slant, y: lineY + ry };
    };
    // The font draws the dot of an i or j first; a hand dots it last.
    const strokes = piece.glyph.strokes.filter((stroke) => stroke.length);
    // (Only the font's records: anything else is drawn in writing order.)
    const ordered = piece.record
      ? [
          ...strokes.filter((stroke) => !isDot(stroke)),
          ...strokes.filter((stroke) => isDot(stroke)),
        ]
      : strokes;
    const first = steps.length;
    ordered.forEach((stroke, k) => {
      // A dot (the font draws it as a loop two units across) is a dab of
      // the pen: a loop that small has no outline to fill.
      const path = isDot(stroke)
        ? [place(centreOf(stroke))]
        : stroke.length === 1
          ? [place(stroke[0])]
          : softened(stroke.map(place));
      const length = lengthOf(path);
      const duration = Math.max(
        HAND.time.minStrokeMs,
        W.strokeMs *
          Math.pow(Math.max(length, 0.5) / px, HAND.time.sizeExponent) *
          tempo *
          pace,
      );
      steps.push({
        before: k === 0 ? between_ : pause(W.strokePenUpMs),
        duration,
        path,
      });
    });
    // A hand takes a moment over every letter, however few its lines: a
    // one-line letter (an l, a c) is not dashed off faster than that, so a
    // short word of simple letters keeps the same pace as any other.
    const mine = steps.slice(first);
    const spent = mine.reduce(
      (sum, s, k) => sum + (k ? s.before : 0) + s.duration,
      0,
    );
    const least = W.letterMinMs * tempo * pace;
    if (spent > 0 && spent < least) {
      const inner = spent - mine.reduce((sum, s) => sum + s.duration, 0);
      const stretch = (least - inner) / (spent - inner);
      for (const s of mine) s.duration *= stretch;
    }
  });

  // Long writing is written faster, all of it alike.
  const total = steps.reduce(
    (sum, s, k) => sum + (k ? s.before : 0) + s.duration,
    0,
  );
  const most = W.maxMs * tempo;
  const squeeze = total > most ? most / total : 1;

  const paths: PenPath[] = [];
  const wipes: WipedChar[] = [];
  let clock = 0;
  let pendingWait = 0;
  steps.forEach((step, k) => {
    const before = (k ? step.before : 0) * squeeze;
    const duration = step.duration * squeeze;
    clock += before;
    if (step.wipe) {
      wipes.push({ ...step.wipe, from: clock, to: clock + duration });
      pendingWait += before + duration;
      clock += duration;
      return;
    }
    // A wipe before this stroke is time the pen spends up.
    paths.push({
      points: step.path as Point[],
      duration,
      penUp: pendingWait + before,
    });
    pendingWait = 0;
    clock += duration;
  });
  const width =
    options.strokeWidth && options.strokeWidth > 0
      ? options.strokeWidth
      : writingPenWidth(px);
  const plan = penPlan(paths, hand, `write:${seed}`, {
    strokeWidth: width,
    tip: "round",
  });
  return {
    plan,
    wipes,
    w,
    h,
    baseline,
    duration: Math.max(plan.duration, clock),
  };
}
