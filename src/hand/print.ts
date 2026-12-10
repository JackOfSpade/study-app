/** Neat print: the printable ASCII characters as the tutor's hand writes
 * them. The tutor always writes in English, so this is where the writing is
 * tuned for reading: the Hershey Simplex records (src/hand/glyphs.ts) set the
 * way a careful teacher prints, not the way the font sets type.
 *
 * - Every letter and digit is written a little narrower than the font draws
 *   it (`HAND.write.condense`): the font's round letters are as wide as they
 *   are tall.
 * - Every character's room is its own ink plus the same small margin each
 *   side (`HAND.write.bearing`), so the gaps between letters are even and
 *   close, and a word space (`HAND.write.space`) is plainly wider than any
 *   of them. The font's own margins were three to four times as wide and
 *   uneven (a "1" sat in the room of a "0"), and its words fell apart.
 * - A few characters are redrawn (`REDRAWN`): those whose font forms read
 *   poorly at a label's size. Each is a single-stroke form in the font's
 *   units (baseline 9, small letters' top -5, capitals' top -12, a
 *   descender's foot 16; y grows downward), its strokes in writing order.
 *
 * Other scripts (Greek, Cyrillic, symbols, accents, traced characters) keep
 * their own forms and spacing. */
import { HAND } from "./hand";
import { SIMPLEX } from "./glyphs";
import { recordGlyph } from "./pen-glyph";
import type { PenGlyph } from "./pen-glyph";
import type { Point } from "./stroke";

const W = HAND.write;

type Strokes = ReadonlyArray<ReadonlyArray<readonly [number, number]>>;

/** A quarter-to-whole ellipse arc, as points: centre, radii, from and to in
 * degrees (0 is to the right, 90 is down, as y grows downward). */
function arc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  from: number,
  to: number,
): Array<[number, number]> {
  const steps = Math.max(4, Math.ceil(Math.abs(to - from) / 15));
  return Array.from({ length: steps + 1 }, (_, k) => {
    const a = ((from + ((to - from) * k) / steps) * Math.PI) / 180;
    return [
      Math.round((cx + rx * Math.cos(a)) * 100) / 100,
      Math.round((cy + ry * Math.sin(a)) * 100) / 100,
    ];
  });
}

/** Characters whose font form reads poorly in a label, redrawn as clean
 * single-stroke print. Coordinates are before `condense`. */
export const REDRAWN: Readonly<Record<string, Strokes>> = {
  // The font's a is a full circle with its stem laid along its right side:
  // at a label's size the two merge and "a" reads as "o". Here the bowl is
  // narrower than the x-height, opens toward the stem, and the stem stands
  // clear of it with a small foot.
  a: [
    arc(-0.6, 2, 5.4, 7, -40, -320),
    [
      [4.6, -5],
      [4.6, 7.6],
      [5.2, 8.6],
      [6.2, 9],
    ],
  ],
  // A plain upright l, I and | look alike; a printed l ends in a small
  // foot, and a printed capital I has its bars.
  l: [
    [
      [0, -12],
      [0, 6],
      [0.4, 7.8],
      [1.5, 8.8],
      [3, 9],
    ],
  ],
  I: [
    [
      [-3.5, -12],
      [3.5, -12],
    ],
    [
      [0, -12],
      [0, 9],
    ],
    [
      [-3.5, 9],
      [3.5, 9],
    ],
  ],
  // Signs a tutor writes between numbers: the font draws them as wide as a
  // capital (18 units), which leaves "mid + 1" looking like three words.
  "+": [
    [
      [0, -4],
      [0, 8],
    ],
    [
      [-6, 2],
      [6, 2],
    ],
  ],
  "-": [
    [
      [-5, 2],
      [5, 2],
    ],
  ],
  "=": [
    [
      [-5.5, -1],
      [5.5, -1],
    ],
    [
      [-5.5, 5],
      [5.5, 5],
    ],
  ],
  "<": [
    [
      [5.5, -3.5],
      [-5.5, 2],
      [5.5, 7.5],
    ],
  ],
  ">": [
    [
      [-5.5, -3.5],
      [5.5, 2],
      [-5.5, 7.5],
    ],
  ],
  // Dashes and the minus sign, which are not ASCII: an en dash and a minus
  // as wide as the plus sign's bar, an em dash wider.
  "\u2013": [
    [
      [-6, 2],
      [6, 2],
    ],
  ],
  "\u2212": [
    [
      [-6, 2],
      [6, 2],
    ],
  ],
  "\u2014": [
    [
      [-9, 2],
      [9, 2],
    ],
  ],
  "*": [
    [
      [0, -4],
      [0, 4],
    ],
    [
      [-3.5, -2],
      [3.5, 2],
    ],
    [
      [3.5, -2],
      [-3.5, 2],
    ],
  ],
};

/** Letters and digits, which are written narrower than the font draws them. */
const CONDENSED = /^[A-Za-z0-9?&$@%#]$/;

const made = new Map<string, PenGlyph | undefined>();

/** The pen strokes and room of a printable ASCII character (or a dash or
 * the minus sign) as the hand prints it, or undefined for any other
 * character. */
export function printGlyph(ch: string): PenGlyph | undefined {
  if (made.has(ch)) return made.get(ch);
  const code = ch.length === 1 ? ch.charCodeAt(0) : -1;
  let glyph: PenGlyph | undefined;
  const redrawn = ch.length === 1 ? REDRAWN[ch] : undefined;
  if (redrawn || (code >= 32 && code <= 126)) {
    const strokes: Point[][] = redrawn
      ? redrawn.map((stroke) => stroke.map(([x, y]) => ({ x, y })))
      : recordGlyph(SIMPLEX[code - 32]).strokes;
    glyph = strokes.length ? spaced(strokes, CONDENSED.test(ch)) : space();
  }
  made.set(ch, glyph);
  return glyph;
}

const space = (): PenGlyph => ({ strokes: [], left: 0, right: W.space });

/** How many rows a letter's height is cut into to find how open its sides
 * are, and how far an edge is pulled in toward the side's average depth (0
 * keeps the outermost ink, 1 the average). */
const ROWS = 8;
export const OPEN_SIDE_PULL = 0.4;
/** The most an edge is pulled in, in the font's units, so two open sides
 * side by side (an r before a T) still keep apart. */
const MAX_PULL = 1.25;

/** The letter's left and right edges as a reader judges the gap beside it:
 * its outermost ink, pulled in where the side is open. An r's arm, an f's
 * hook or an L's foot reaches out at one height only, and spacing from it
 * leaves a hole beside the letter; a round side is pulled in a little, as a
 * type designer spaces an o closer than an n. */
function edgesOf(strokes: Point[][]): { left: number; right: number } {
  const points = strokes.flat();
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const low = Math.min(...xs);
  const high = Math.max(...xs);
  const top = Math.min(...ys);
  const span = Math.max(...ys) - top;
  if (!(span > 0) || !(high > low)) return { left: low, right: high };
  const lefts: number[] = Array(ROWS).fill(Infinity);
  const rights: number[] = Array(ROWS).fill(-Infinity);
  const note = (x: number, y: number) => {
    const row = Math.min(ROWS - 1, Math.floor(((y - top) / span) * ROWS));
    lefts[row] = Math.min(lefts[row], x);
    rights[row] = Math.max(rights[row], x);
  };
  for (const stroke of strokes) {
    if (stroke.length === 1) note(stroke[0].x, stroke[0].y);
    for (let i = 1; i < stroke.length; i++) {
      const a = stroke[i - 1];
      const b = stroke[i];
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.5),
      );
      for (let k = 0; k <= steps; k++)
        note(a.x + ((b.x - a.x) * k) / steps, a.y + ((b.y - a.y) * k) / steps);
    }
  }
  const mean = (values: number[]) => {
    const inked = values.filter(Number.isFinite);
    return inked.reduce((sum, v) => sum + v, 0) / inked.length;
  };
  return {
    left: low + Math.min(MAX_PULL, (mean(lefts) - low) * OPEN_SIDE_PULL),
    right: high - Math.min(MAX_PULL, (high - mean(rights)) * OPEN_SIDE_PULL),
  };
}

/** The strokes, narrowed about their middle when `condense`, in a room of
 * their edges (`edgesOf`) and a bearing each side. */
function spaced(strokes: Point[][], condense: boolean): PenGlyph {
  const xs = strokes.flat().map((p) => p.x);
  const middle = (Math.min(...xs) + Math.max(...xs)) / 2;
  const k = condense ? W.condense : 1;
  const narrowed = strokes.map((stroke) =>
    stroke.map((p) => ({ x: middle + (p.x - middle) * k, y: p.y })),
  );
  const { left, right } = edgesOf(narrowed);
  return {
    strokes: narrowed,
    left: left - W.bearing,
    right: right + W.bearing,
  };
}
