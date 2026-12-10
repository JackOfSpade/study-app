/** Accented letters, written the way a teacher writes them: the letter first,
 * then each accent on it in its own stroke (a diaeresis is two dabs, left then
 * right), placed over or under the letter's ink with a clear gap between, as
 * a pen as wide as the writing's leaves it. An i or j that takes an accent on
 * top loses its dot. Also the letters that do not come apart into a letter and
 * an accent (ø, ł, đ, ß, æ, œ, ð, þ, ŋ and their capitals), built from the
 * alphabet's own letters or drawn in its style.
 *
 * All in the units of the Hershey Simplex alphabet (src/hand/pen-glyph.ts):
 * y grows downward, the baseline is at 9, a capital's top at -12, the
 * x-height at -5. */
import type { Point } from "./stroke";
import { HAND } from "./hand";
import { FONT } from "./pen-glyph";
import type { GlyphLookup, PenGlyph } from "./pen-glyph";

type Strokes = Point[][];

const P = (x: number, y: number): Point => ({ x, y });
const line = (...xy: number[]): Point[] => {
  const out: Point[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) out.push(P(xy[i], xy[i + 1]));
  return out;
};
const shift = (strokes: Strokes, dx: number, dy = 0): Strokes =>
  strokes.map((s) => s.map((p) => P(p.x + dx, p.y + dy)));

interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}
function inkBox(strokes: Strokes): Box | undefined {
  let box: Box | undefined;
  for (const stroke of strokes)
    for (const p of stroke) {
      if (!box) box = { minX: p.x, maxX: p.x, minY: p.y, maxY: p.y };
      else {
        if (p.x < box.minX) box.minX = p.x;
        if (p.x > box.maxX) box.maxX = p.x;
        if (p.y < box.minY) box.minY = p.y;
        if (p.y > box.maxY) box.maxY = p.y;
      }
    }
  return box;
}

/** The glyph with its edges moved out, where needed, so its ink keeps a
 * little room on either side. */
function roomy(glyph: PenGlyph): PenGlyph {
  const box = inkBox(glyph.strokes);
  if (!box) return glyph;
  return {
    strokes: glyph.strokes,
    left: Math.min(glyph.left, box.minX - 2),
    right: Math.max(glyph.right, box.maxX + 2),
  };
}

// ---------------------------------------------------------------------------
// How close two lines of ink may come.

/** The pen's width in the font's units: writing's line is a share of the
 * font size (HAND.write), about 2.9 units, far wider than the alphabet's
 * hairline. */
export const PEN_UNITS = HAND.write.penWidthShare * HAND.write.unitsPerPx;
/** How far apart the middles of an accent's line and its letter's (or another
 * accent's) must stay: the pen's width, so the two edges just meet, and a
 * clear gap of white between them. */
export const MARK_CLEARANCE = PEN_UNITS + 1.3;
/** The most marks written on one letter; any further ones (and, in such a
 * pile, any this cannot write) are left out, so "zalgo" text neither towers
 * over the line nor stalls. */
export const MAX_MARKS = 3;

function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  const cross = (o: Point, p: Point, q: Point) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 0;
  return Math.min(
    pointSegment(a, c, d),
    pointSegment(b, c, d),
    pointSegment(c, a, b),
    pointSegment(d, a, b),
  );
}
function pointSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t =
    len > 0
      ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len))
      : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const segmentsOf = (strokes: Strokes): [Point, Point][] =>
  strokes.flatMap((s) =>
    s.length === 1
      ? [[s[0], s[0]] as [Point, Point]]
      : s.slice(1).map((p, i) => [s[i], p] as [Point, Point]),
  );

/** The least distance between the middles of two sets of pen lines. */
export function inkDistance(a: Strokes, b: Strokes): number {
  let least = Infinity;
  const bs = segmentsOf(b);
  for (const [p, q] of segmentsOf(a))
    for (const [r, s] of bs)
      least = Math.min(least, segmentDistance(p, q, r, s));
  return least;
}

/** `strokes` moved from `start` along `step` until they stand clear of
 * `others`. */
function placeClear(
  strokes: Strokes,
  others: Strokes,
  start: Point,
  step: Point,
): Strokes {
  let placed = shift(strokes, start.x, start.y);
  for (let k = 0; k < 80; k++) {
    if (inkDistance(placed, others) >= MARK_CLEARANCE) break;
    placed = shift(placed, step.x, step.y);
  }
  return placed;
}

// ---------------------------------------------------------------------------
// The accents. Each is drawn with its foot at y = 0 rising upward (y < 0),
// centred on x = 0; an accent above is moved up off its letter, one below
// down under it, until it stands clear.

interface Mark {
  where: "above" | "below";
  /** The strokes, centred on 0, foot at 0; `half` is half the letter's ink
   * width, for the marks that span the letter. */
  draw: (half: number) => Strokes;
  /** Written flatter over a capital or an ascender, as fonts do, so the
   * line does not grow as tall. */
  flattens?: boolean;
}

const dab = (x: number, y: number): Point[] => [P(x, y)];
const acute = (dx = 0, w = 4, h = 5): Point[] =>
  line(dx + w / 2, -h, dx - w / 2, 0);
const grave = (dx = 0, w = 4, h = 5): Point[] =>
  line(dx - w / 2, -h, dx + w / 2, 0);
const circumflex = (): Strokes => [line(-4.5, 0, 0, -4.5, 4.5, 0)];
const caron = (): Strokes => [line(-4.5, -4.5, 0, 0, 4.5, -4.5)];
const breve = (): Strokes => [
  line(-4, -4, -3.5, -2, -2, -0.5, 0, 0, 2, -0.5, 3.5, -2, 4, -4),
];
const tildeStrokes = (): Strokes => [
  line(
    -5,
    -0.5,
    -4.5,
    -2,
    -3.5,
    -3,
    -2,
    -3,
    2,
    -0.5,
    3.5,
    -0.5,
    4.5,
    -1.5,
    5,
    -3,
  ),
];
const ring = (): Strokes => [
  line(
    0,
    -5.5,
    -2,
    -5,
    -2.75,
    -2.75,
    -2,
    -0.5,
    0,
    0,
    2,
    -0.5,
    2.75,
    -2.75,
    2,
    -5,
    0,
    -5.5,
  ),
];
/** A comma's shape, from its head down to its tail. */
const comma = (): Strokes => [line(1, -6.5, 1, -3.5, 0, -1.5, -1.5, 0)];
const reversedComma = (): Strokes => [
  line(-1, -6.5, -1, -3.5, 0, -1.5, 1.5, 0),
];
/** A comma turned over (‘), from its tail down to its head: Latvian ģ. */
const turnedComma = (): Strokes => [line(1.5, -6.5, 0, -5, -1, -3, -1, 0)];
/** The Vietnamese hook above: a small question mark without its dot. */
const hook = (): Strokes => [
  line(-2, -4.5, -1, -5.5, 1, -5.5, 2, -4.5, 2, -3.5, 0, -2.5, 0, 0),
];
const spanning = (half: number) => Math.min(Math.max(half, 3.5), 6);

const MARKS: Readonly<Record<string, Mark>> = {
  "\u0300": { where: "above", draw: () => [grave()], flattens: true },
  "\u0301": { where: "above", draw: () => [acute()], flattens: true },
  "\u0302": { where: "above", draw: circumflex, flattens: true },
  "\u0303": { where: "above", draw: tildeStrokes },
  "\u0304": {
    where: "above",
    draw: (half) => [line(-spanning(half), 0, spanning(half), 0)],
  },
  "\u0305": {
    where: "above",
    draw: (half) => [line(-half - 1, 0, half + 1, 0)],
  },
  "\u0306": { where: "above", draw: breve, flattens: true },
  "\u0307": { where: "above", draw: () => [dab(0, 0)] },
  "\u0308": { where: "above", draw: () => [dab(-3, 0), dab(3, 0)] },
  "\u0309": { where: "above", draw: hook },
  "\u030A": { where: "above", draw: ring },
  "\u030B": {
    where: "above",
    draw: () => [acute(-3, 3), acute(3, 3)],
    flattens: true,
  },
  "\u030C": { where: "above", draw: caron, flattens: true },
  "\u030D": { where: "above", draw: () => [line(0, -5, 0, 0)] },
  "\u030F": {
    where: "above",
    draw: () => [grave(-3, 3), grave(3, 3)],
    flattens: true,
  },
  "\u0311": {
    where: "above",
    draw: () => [line(-4, 0, -3.5, -2, -2, -3.5, 2, -3.5, 3.5, -2, 4, 0)],
    flattens: true,
  },
  "\u0313": { where: "above", draw: comma },
  "\u0314": { where: "above", draw: reversedComma },
  "\u0342": { where: "above", draw: tildeStrokes },
  "\u0323": { where: "below", draw: () => [dab(0, 0)] },
  "\u0324": { where: "below", draw: () => [dab(-3, 0), dab(3, 0)] },
  "\u0325": { where: "below", draw: ring },
  "\u0326": { where: "below", draw: comma },
  "\u0327": {
    where: "below",
    draw: () => [
      line(0, -5, 0, -3, 1.5, -3, 2.5, -2, 2.5, -1, 1.5, 0, -1.5, 0),
    ],
  },
  "\u032D": { where: "below", draw: circumflex },
  "\u032E": { where: "below", draw: breve },
  "\u0330": { where: "below", draw: tildeStrokes },
  "\u0331": {
    where: "below",
    draw: (half) => [line(-spanning(half), 0, spanning(half), 0)],
  },
  "\u0332": {
    where: "below",
    draw: (half) => [line(-half - 1, 0, half + 1, 0)],
  },
  "\u0345": { where: "below", draw: () => [line(0, -3.5, 0, 0)] },
};

/** Marks that hang on the letter rather than over or under it. */
const OGONEK = "\u0328";
const HORN = "\u031B";
const CARON = "\u030C";
const CEDILLA = "\u0327";
const CIRCUMFLEX = "\u0302";
const PERISPOMENI = "\u0342";
/** Letters whose caron is written as a small stroke beside the ascender. */
const CARON_BESIDE = new Set(["d", "l", "t", "L"]);
/** Letters whose cedilla is written as a comma below (Latvian ķ ļ ņ ŗ, and
 * the capitals Ķ Ļ Ņ Ŗ Ģ). */
const COMMA_BELOW = new Set([..."klnrGKLNR"]);
/** Marks a Vietnamese circumflex takes beside it, to its upper right. */
const BESIDE_CIRCUMFLEX = new Set(["\u0300", "\u0301", "\u0309"]);
/** Greek breathings, and the accents written beside one rather than on it. */
const BREATHINGS = new Set(["\u0313", "\u0314"]);
const BESIDE_BREATHING = new Set(["\u0300", "\u0301"]);
/** The accents and breathings a Greek capital takes before it, at its top. */
const GREEK_BEFORE = new Set([
  "\u0300",
  "\u0301",
  "\u0313",
  "\u0314",
  "\u0342",
]);
const GREEK_CAPITAL = /^[\u0391-\u03A9]$/;
/** How much flatter an accent over a capital or an ascender is. */
const FLATTER = 0.75;

/** The letter without its dot: an i or j (Latin or Cyrillic) that takes an
 * accent on top. The dot is a small stroke over the x-height. */
function withoutDot(glyph: PenGlyph): { glyph: PenGlyph; dotX?: number } {
  const dots = glyph.strokes.filter((s) => {
    const b = inkBox([s]);
    return (
      b !== undefined &&
      b.maxX - b.minX <= 3 &&
      b.maxY - b.minY <= 3 &&
      b.maxY < FONT.xTop
    );
  });
  const rest = glyph.strokes.filter((s) => !dots.includes(s));
  const restBox = inkBox(rest);
  if (!dots.length || !restBox || restBox.minY < FONT.xTop - 1)
    return { glyph };
  const dotBox = inkBox(dots) as Box;
  return {
    glyph: { strokes: rest, left: glyph.left, right: glyph.right },
    dotX: (dotBox.minX + dotBox.maxX) / 2,
  };
}

const DOTTED = new Set(["i", "j", "і", "ј"]);

/** The base letter with its marks written on it, after it. */
function compose(
  baseChar: string,
  allMarks: string[],
  letter: GlyphLookup,
): PenGlyph | undefined {
  const known = (m: string) => !!MARKS[m] || m === OGONEK || m === HORN;
  // A few marks must all be ones this can write (an enclosing circle is not
  // an accent); a pile of them is decoration: the first few it can write.
  if (allMarks.length <= MAX_MARKS && !allMarks.every(known)) return undefined;
  const marks = allMarks.filter(known).slice(0, MAX_MARKS);
  let glyph = letter(baseChar);
  if (!glyph) return undefined;
  const baseBox = inkBox(glyph.strokes);
  if (!baseBox) return undefined;
  let centre = (baseBox.minX + baseBox.maxX) / 2;
  // Latvian ģ takes its cedilla turned over, above.
  const turned = baseChar === "g" && marks.includes(CEDILLA);
  const isAbove = (m: string) =>
    MARKS[m]?.where === "above" || (turned && m === CEDILLA);
  if (marks.some(isAbove) && DOTTED.has(baseChar)) {
    const plain = withoutDot(glyph);
    glyph = plain.glyph;
    if (plain.dotX !== undefined) centre = plain.dotX;
  }
  const box = inkBox(glyph.strokes) as Box;
  const half = (box.maxX - box.minX) / 2;
  const tall = box.minY < FONT.xTop - 2;
  // A Greek capital takes its accents and breathings before it.
  const before =
    GREEK_CAPITAL.test(baseChar) &&
    marks.some(isAbove) &&
    marks.filter(isAbove).every((m) => GREEK_BEFORE.has(m));
  const feet = glyph.strokes.flat().filter((p) => p.y >= box.maxY - 1);
  const footX = feet.reduce((sum, p) => sum + p.x, 0) / (feet.length || 1);

  const placed: Strokes[] = marks.map(() => []);
  const ink = (): Strokes => [...glyph.strokes, ...placed.flat()];
  // Where the next mark above and below starts looking for room.
  let top = box.minY - PEN_UNITS;
  let bottom = box.maxY + PEN_UNITS;
  let previous: { mark: string; foot: number; height: number } | undefined;

  if (before) {
    // Right to left from the letter: the last mark nearest it. A
    // perispomeni after a breathing (Ἆ Ἇ) is written on top of the
    // breathing, not beside it.
    const stacked: number[] = [];
    let right = centre;
    for (let k = marks.length - 1; k >= 0; k--) {
      const m = marks[k];
      if (!isAbove(m)) continue;
      if (m === PERISPOMENI && BREATHINGS.has(marks[k - 1] ?? "")) {
        stacked.push(k);
        continue;
      }
      const drawn = MARKS[m].draw(half);
      const own = inkBox(drawn) as Box;
      placed[k] = placeClear(
        drawn,
        ink(),
        P(right - own.maxX, FONT.capTop - own.minY),
        P(-0.25, 0),
      );
      right = (inkBox(placed[k]) as Box).minX;
    }
    for (const k of stacked) {
      const under = inkBox(placed[k - 1]) as Box;
      const drawn = MARKS[marks[k]].draw(half);
      const own = inkBox(drawn) as Box;
      placed[k] = placeClear(
        drawn,
        ink(),
        P(
          // Over the breathing, reaching no further toward the letter
          // than a little past it.
          Math.min(
            (under.minX + under.maxX) / 2 - (own.minX + own.maxX) / 2,
            under.maxX + 1.5 - own.maxX,
          ),
          under.minY - PEN_UNITS - own.maxY,
        ),
        P(0, -0.25),
      );
    }
  }

  marks.forEach((m, k) => {
    if (before && isAbove(m)) return;
    if (m === CARON && CARON_BESIDE.has(baseChar)) {
      // ď ľ ť Ľ: a short stroke to the right of the ascender, as printed.
      const stem = glyph.strokes.flat().reduce((a, p) => (p.y < a.y ? p : a));
      placed[k] = placeClear(
        [line(0.5, 0, 0.5, 2, -0.5, 4)],
        ink(),
        P(stem.x + PEN_UNITS, box.minY),
        P(0.25, 0),
      );
      return;
    }
    if (m === OGONEK) {
      // A small hook from the letter's foot, curling down to the right.
      const x = Math.max(...feet.map((p) => p.x));
      const y = box.maxY;
      placed[k] = [
        line(
          x,
          y,
          x - 2,
          y + 2,
          x - 2,
          y + 4,
          x - 1,
          y + 5.5,
          x + 1.5,
          y + 5.5,
        ),
      ];
      return;
    }
    if (m === HORN) {
      // A small hook off the letter's top right, its tip up.
      const at = glyph.strokes
        .flat()
        .reduce((a, p) => (p.x - p.y > a.x - a.y ? p : a));
      const { x, y } = at;
      placed[k] = [line(x, y, x + 2, y - 1, x + 3, y - 2.5, x + 3, y - 4)];
      return;
    }
    if (m === CEDILLA && turned) {
      placed[k] = placeClear(turnedComma(), ink(), P(centre, top), P(0, -0.25));
      const own = inkBox(placed[k]) as Box;
      top = own.minY - PEN_UNITS;
      return;
    }
    const mark = MARKS[m];
    if (mark.where === "above") {
      let drawn = mark.draw(half);
      if (tall && mark.flattens)
        drawn = drawn.map((s) => s.map((p) => P(p.x, p.y * FLATTER)));
      const height = -(inkBox(drawn) as Box).minY;
      if (
        previous?.mark === CIRCUMFLEX &&
        BESIDE_CIRCUMFLEX.has(m) &&
        k === marks.indexOf(CIRCUMFLEX) + 1
      ) {
        // Vietnamese ấ ầ ẩ: the tone mark to the upper right of the
        // circumflex, not on top of it.
        placed[k] = placeClear(
          drawn,
          ink(),
          P(centre + 2, previous.foot - previous.height * 0.6),
          P(0.25, 0),
        );
      } else if (
        BREATHINGS.has(previous?.mark ?? "") &&
        BESIDE_BREATHING.has(m) &&
        previous
      ) {
        // Greek ἄ ἒ: the accent beside the breathing, to its right.
        placed[k] = placeClear(
          drawn,
          ink(),
          P(centre, previous.foot),
          P(0.25, 0),
        );
      } else {
        // A breathing with an accent after it stands a little to the left,
        // to leave the accent room beside it.
        const x =
          BREATHINGS.has(m) && BESIDE_BREATHING.has(marks[k + 1] ?? "")
            ? centre - 2.5
            : centre;
        placed[k] = placeClear(drawn, ink(), P(x, top), P(0, -0.25));
      }
      const own = inkBox(placed[k]) as Box;
      previous = { mark: m, foot: own.maxY, height };
      top = Math.min(top, own.minY - PEN_UNITS);
      return;
    }
    if (
      m === CEDILLA &&
      !COMMA_BELOW.has(baseChar) &&
      bottom === box.maxY + PEN_UNITS
    ) {
      // A cedilla hangs from the letter itself.
      const drawn = mark.draw(half);
      placed[k] = shift(drawn, centre, box.maxY - (inkBox(drawn) as Box).minY);
    } else {
      const drawn = m === CEDILLA ? comma() : mark.draw(half);
      const x = m === CEDILLA ? footX : centre;
      placed[k] = placeClear(
        drawn,
        ink(),
        P(x, bottom - (inkBox(drawn) as Box).minY),
        P(0, 0.25),
      );
    }
    bottom = (inkBox(placed[k]) as Box).maxY + PEN_UNITS;
  });
  return roomy({
    strokes: [...glyph.strokes, ...placed.flat()],
    left: glyph.left,
    right: glyph.right,
  });
}

// ---------------------------------------------------------------------------
// Letters that do not come apart into a letter and an accent.

/** A letter with one more stroke written across it. */
const crossed =
  (of: string, ...xy: number[]) =>
  (letter: GlyphLookup): PenGlyph | undefined => {
    const g = letter(of);
    return g && roomy({ ...g, strokes: [...g.strokes, line(...xy)] });
  };

/** Two letters written as one, the second moved right by `dx`. */
const joined =
  (a: string, b: string, dxA: number, dxB: number) =>
  (letter: GlyphLookup): PenGlyph | undefined => {
    const ga = letter(a);
    const gb = letter(b);
    if (!ga || !gb) return undefined;
    return {
      strokes: [...shift(ga.strokes, dxA), ...shift(gb.strokes, dxB)],
      left: ga.left + dxA,
      right: gb.right + dxB,
    };
  };

const drawn =
  (left: number, right: number, ...strokes: Strokes) =>
  (): PenGlyph => ({ strokes, left, right });

/** The i or j without its dot. */
const dotless =
  (of: string) =>
  (letter: GlyphLookup): PenGlyph | undefined => {
    const g = letter(of);
    return g && withoutDot(g).glyph;
  };

const SPECIAL: Readonly<
  Record<string, (letter: GlyphLookup) => PenGlyph | undefined>
> = {
  ø: crossed("o", 6, -7, -5, 11),
  Ø: crossed("O", 8, -14, -8, 11),
  ł: crossed("l", -3, 1, 3, -4),
  Ł: crossed("L", -9, 1, -2, -4),
  đ: crossed("d", 3, -8, 9, -8),
  Đ: crossed("D", -10, -2, -3, -2),
  Ð: crossed("D", -10, -2, -3, -2),
  ħ: crossed("h", -8, -8, -1, -8),
  Ħ: (letter) => {
    const g = letter("H");
    return (
      g && {
        ...g,
        strokes: [
          g.strokes[0],
          g.strokes[1],
          line(-10, -7, 10, -7),
          g.strokes[2],
        ],
      }
    );
  },
  ı: dotless("i"),
  ȷ: dotless("j"),
  æ: joined("a", "e", -6, 7),
  œ: joined("o", "e", -6, 7),
  ß: drawn(
    -10,
    9,
    line(
      -6,
      9,
      -6,
      -6,
      -5,
      -10,
      -3,
      -12,
      0,
      -12,
      2,
      -11,
      3,
      -9,
      3,
      -7,
      2,
      -5,
      0,
      -4,
      -2,
      -3.5,
      1,
      -3,
      4,
      -2,
      5.5,
      0,
      6,
      3,
      5,
      6,
      3,
      8,
      1,
      9,
      -1,
      9,
      -3,
      8,
    ),
  ),
  Æ: drawn(
    -12,
    14,
    line(0, -12, -9, 9),
    line(11, -12, 0, -12, 0, 9, 11, 9),
    line(-4, -2, 8, -2),
  ),
  Œ: drawn(
    -11,
    16,
    line(
      13,
      -12,
      -1,
      -12,
      -4,
      -11,
      -6,
      -9,
      -7,
      -7,
      -8,
      -4,
      -8,
      1,
      -7,
      4,
      -6,
      6,
      -4,
      8,
      -1,
      9,
      13,
      9,
    ),
    line(4, -12, 4, 9),
    line(4, -2, 10, -2),
  ),
  ð: drawn(
    -9,
    10,
    line(
      -3,
      -12,
      0,
      -10.5,
      3,
      -8,
      5,
      -5,
      6,
      -2,
      6,
      3,
      5,
      6,
      3,
      8,
      1,
      9,
      -1,
      9,
      -3,
      8,
      -5,
      6,
      -6,
      3,
      -6,
      1,
      -5,
      -2,
      -3,
      -4,
      -1,
      -5,
      1,
      -5,
      3,
      -4,
      5.5,
      -2,
    ),
    line(-1, -6.5, 5, -10.5),
  ),
  þ: drawn(
    -10,
    9,
    line(-6, -12, -6, 16),
    line(
      -6,
      -2,
      -4,
      -4,
      -2,
      -5,
      1,
      -5,
      3,
      -4,
      5,
      -2,
      6,
      1,
      6,
      3,
      5,
      6,
      3,
      8,
      1,
      9,
      -2,
      9,
      -4,
      8,
      -6,
      6,
    ),
  ),
  Þ: drawn(
    -11,
    10,
    line(-7, -12, -7, 9),
    line(-7, -7, 2, -7, 5, -6, 6, -5, 7, -3, 7, 0, 6, 2, 5, 3, 2, 4, -7, 4),
  ),
  ŋ: drawn(
    -9,
    10,
    line(-5, -5, -5, 9),
    line(
      -5,
      -1,
      -2,
      -4,
      0,
      -5,
      3,
      -5,
      5,
      -4,
      6,
      -1,
      6,
      12,
      5,
      15,
      3,
      16,
      1,
      16,
    ),
  ),
  Ŋ: drawn(
    -11,
    11,
    line(-7, 9, -7, -12),
    line(
      -7,
      -9,
      -4,
      -11,
      -1,
      -12,
      2,
      -12,
      5,
      -11,
      7,
      -8,
      7,
      12,
      6,
      15,
      4,
      16,
      2,
      16,
    ),
  ),
};

/** The pen strokes of an accented letter (a base letter `base` can draw,
 * followed by accents), or of one of the letters that do not come apart
 * (ø, ł, ß, æ...); undefined when it is neither. */
export function accentedGlyph(
  cluster: string,
  base: GlyphLookup,
): PenGlyph | undefined {
  const letter: GlyphLookup = (ch) => SPECIAL[ch]?.(base) ?? base(ch);
  if ([...cluster].length === 1 && SPECIAL[cluster])
    return SPECIAL[cluster](base);
  const parts = [...cluster.normalize("NFD")];
  if (parts.length < 2) return undefined;
  const [baseChar, ...marks] = parts;
  if (/\p{M}/u.test(baseChar)) return undefined;
  return compose(baseChar, marks, letter);
}
