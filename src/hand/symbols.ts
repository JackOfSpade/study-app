/** The symbols a tutor writes (arrows, relations, operators, set and logic
 * signs, ticks and stars, currency, small figures, double-struck letters),
 * drawn by hand in the units of the Hershey Simplex alphabet
 * (src/hand/pen-glyph.ts): y grows downward, the baseline is at y = 9, a
 * capital's top at y = -12, a small letter's top at y = -5, and the operators
 * sit on the font's own math axis, y = 0 (where its "+", "=" and "<" are
 * centred).
 *
 * Each symbol is a list of strokes in the order a person writes them, each
 * stroke's points in the direction the pen moves: an arrow's shaft first, in
 * the direction it points, then its head in one stroke; a relation's angle,
 * then its bar; infinity in one continuous loop. Straight parts and curves
 * are sampled about every unit, so the pen follows them as drawn. Some are
 * built from the alphabet's own letters and digits (a superscript is a
 * digit written small and high, "ℝ" is "R" with its stem doubled), so they
 * match the letters beside them. */
import { SIMPLEX } from "./glyphs";
import { extraRecord } from "./glyphs-extra";
import { recordGlyph } from "./pen-glyph";
import type { PenGlyph } from "./pen-glyph";
import type { Point } from "./stroke";

/** Longest step between two sampled points of a stroke, in font units. */
const STEP = 1.2;

const pt = (x: number, y: number): Point => ({ x, y });

/** A straight stroke from one point to the next, through each given point. */
function line(...xy: number[]): Point[] {
  const out: Point[] = [pt(xy[0], xy[1])];
  for (let i = 2; i + 1 < xy.length; i += 2) {
    const a = out[out.length - 1];
    const b = pt(xy[i], xy[i + 1]);
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP));
    for (let k = 1; k <= n; k++)
      out.push(pt(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n));
  }
  return out;
}

/** An elliptical arc around (cx, cy), from angle `from` to angle `to` in
 * degrees (0 points right, 90 down, as y grows downward). */
function arc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  from: number,
  to: number,
): Point[] {
  const span = ((to - from) * Math.PI) / 180;
  const n = Math.max(2, Math.ceil((Math.abs(span) * Math.max(rx, ry)) / STEP));
  const out: Point[] = [];
  for (let k = 0; k <= n; k++) {
    const a = (from * Math.PI) / 180 + (span * k) / n;
    out.push(pt(cx + rx * Math.cos(a), cy + ry * Math.sin(a)));
  }
  return out;
}

/** A smooth curve through the given points (Catmull-Rom), in order. */
function curve(...xy: number[]): Point[] {
  const p: Point[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) p.push(pt(xy[i], xy[i + 1]));
  const out: Point[] = [p[0]];
  for (let i = 0; i + 1 < p.length; i++) {
    const p0 = p[Math.max(0, i - 1)];
    const p1 = p[i];
    const p2 = p[i + 1];
    const p3 = p[Math.min(p.length - 1, i + 2)];
    const n = Math.max(
      1,
      Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / (STEP * 0.8)),
    );
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const at = (a: number, b: number, c: number, d: number) =>
        0.5 *
        (2 * b +
          (-a + c) * t +
          (2 * a - 5 * b + 4 * c - d) * t2 +
          (-a + 3 * b - 3 * c + d) * t3);
      out.push(pt(at(p0.x, p1.x, p2.x, p3.x), at(p0.y, p1.y, p2.y, p3.y)));
    }
  }
  return out;
}

/** One stroke made of parts drawn without lifting the pen. */
function joined(...parts: Point[][]): Point[] {
  const out: Point[] = [];
  for (const part of parts)
    for (const p of part) {
      const last = out[out.length - 1];
      if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1e-6) continue;
      out.push(p);
    }
  return out;
}

/** A dot as the alphabet writes one: a tiny loop (as its "." is). */
const dot = (x: number, y: number): Point[] => [
  pt(x, y - 1),
  pt(x - 1, y),
  pt(x, y + 1),
  pt(x + 1, y),
  pt(x, y - 1),
];

/** A full circle, starting at its top and going the way a hand writes "o"
 * (to the left first). */
const ring = (cx: number, cy: number, r: number, ry = r) =>
  arc(cx, cy, r, ry, -90, -450);

const glyph = (left: number, right: number, ...strokes: Point[][]) => ({
  strokes,
  left,
  right,
});

const moved = (stroke: readonly Point[], dx: number, dy: number, s = 1) =>
  stroke.map((p) => pt(p.x * s + dx, p.y * s + dy));
const reversed = (stroke: readonly Point[]) => [...stroke].reverse();

/** The alphabet's own glyph for a printable ASCII character. */
const letter = (ch: string): PenGlyph =>
  recordGlyph(SIMPLEX[ch.charCodeAt(0) - 32]);

/** A letter with strokes added after it, as a hand adds them. */
const plus = (ch: string, ...extra: Point[][]): PenGlyph => {
  const base = letter(ch);
  return { ...base, strokes: [...base.strokes, ...extra] };
};

/** A character of the alphabet written small: scaled by `s` about its own
 * origin, its top (capital top, or the small letters' x-height for a small
 * letter) or its baseline put at `y`. */
function small(ch: string, s: number, where: "top" | "base", y: number) {
  const g = letter(ch);
  const top = /[a-z]/.test(ch) ? -5 : -12;
  const dy = where === "top" ? y - top * s : y - 9 * s;
  return {
    strokes: g.strokes.map((st) => moved(st, 0, dy, s)),
    left: g.left * s - 1,
    right: g.right * s + 1,
  };
}

/** Superscripts sit with their tops above a capital's; subscripts hang just
 * below the baseline. */
const SUP_SCALE = 0.55;
const sup = (ch: string, top = -14) =>
  small(ch, SUP_SCALE, "top", /[a-z]/.test(ch) ? top + 4 : top);
const sub = (ch: string) => small(ch, SUP_SCALE, "base", 13);

/** A stroke turned half a turn about (0, cy). */
const turned = (stroke: readonly Point[], cy: number) =>
  stroke.map((p) => pt(-p.x, 2 * cy - p.y));

/** A star's outline, five arms, outer radius `r`, inner `r * inner`,
 * starting at its top arm and going round to the left. */
function starOutline(cx: number, cy: number, r: number, inner = 0.42) {
  const out: number[] = [];
  for (let k = 0; k <= 10; k++) {
    const a = -Math.PI / 2 - (k * Math.PI) / 5;
    const rr = k % 2 === 0 ? r : r * inner;
    out.push(cx + rr * Math.cos(a), cy + rr * Math.sin(a));
  }
  return line(...out);
}

/** The lemniscate of infinity, from its crossing, up and to the left first,
 * round both loops and back. */
function infinityLoop(cx: number, cy: number, a: number, tall: number) {
  const out: Point[] = [];
  const n = 64;
  for (let k = 0; k <= n; k++) {
    const t = Math.PI / 2 + (2 * Math.PI * k) / n;
    const d = 1 + Math.sin(t) ** 2;
    out.push(
      pt(
        cx + (a * Math.cos(t)) / d,
        cy + (tall * Math.sin(t) * Math.cos(t)) / d,
      ),
    );
  }
  return out;
}

/** A stroke written once and gone back over beside itself, for the heavy
 * forms (✔, ✘). */
const heavy = (stroke: Point[], dx: number, dy: number) =>
  joined(stroke, reversed(moved(stroke, dx, dy)));

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

const TABLE = new Map<string, () => PenGlyph>();
const def = (chars: string, make: () => PenGlyph) => {
  for (const ch of chars) TABLE.set(ch, make);
};

// Arrows: about as long as "+" is wide, the head about x-height tall. The
// shaft is drawn first, toward the point, then the head in one stroke.
const HEAD = 4.5;
const arrowHead = (x: number, y: number, dir: "r" | "l" | "u" | "d") => {
  if (dir === "r") return line(x - HEAD, y - HEAD, x, y, x - HEAD, y + HEAD);
  if (dir === "l") return line(x + HEAD, y - HEAD, x, y, x + HEAD, y + HEAD);
  if (dir === "u") return line(x - HEAD, y + HEAD, x, y, x + HEAD, y + HEAD);
  return line(x - HEAD, y - HEAD, x, y, x + HEAD, y - HEAD);
};
def("→", () => glyph(-13, 13, line(-9, 0, 9, 0), arrowHead(9, 0, "r")));
def("←", () => glyph(-13, 13, line(9, 0, -9, 0), arrowHead(-9, 0, "l")));
def("↑", () => glyph(-8, 8, line(0, 9, 0, -10), arrowHead(0, -10, "u")));
def("↓", () => glyph(-8, 8, line(0, -10, 0, 9), arrowHead(0, 9, "d")));
def("↔", () =>
  glyph(
    -14,
    14,
    line(-10, 0, 10, 0),
    arrowHead(10, 0, "r"),
    arrowHead(-10, 0, "l"),
  ),
);
def("↕", () =>
  glyph(
    -8,
    8,
    line(0, -11, 0, 9),
    arrowHead(0, 9, "d"),
    arrowHead(0, -11, "u"),
  ),
);
def("↦", () =>
  glyph(-13, 13, line(-9, -4, -9, 4), line(-9, 0, 9, 0), arrowHead(9, 0, "r")),
);
// Double arrows: two shafts stopping short of the point, then a wider head.
const BIG = 6;
def("⇒", () =>
  glyph(
    -13,
    14,
    line(-9, -2.5, 6.5, -2.5),
    line(-9, 2.5, 6.5, 2.5),
    line(10 - BIG, -BIG, 10, 0, 10 - BIG, BIG),
  ),
);
def("⇐", () =>
  glyph(
    -14,
    13,
    line(9, -2.5, -6.5, -2.5),
    line(9, 2.5, -6.5, 2.5),
    line(-10 + BIG, -BIG, -10, 0, -10 + BIG, BIG),
  ),
);
def("⇔", () =>
  glyph(
    -15,
    15,
    line(-8.5, -2.5, 8.5, -2.5),
    line(-8.5, 2.5, 8.5, 2.5),
    line(11 - BIG, -BIG, 11, 0, 11 - BIG, BIG),
    line(-11 + BIG, -BIG, -11, 0, -11 + BIG, BIG),
  ),
);
// Long arrows: the same strokes with a shaft half as long again.
const LONG = 15;
def("⟶", () =>
  glyph(-19, 19, line(-LONG, 0, LONG, 0), arrowHead(LONG, 0, "r")),
);
def("⟵", () =>
  glyph(-19, 19, line(LONG, 0, -LONG, 0), arrowHead(-LONG, 0, "l")),
);
def("⟷", () =>
  glyph(
    -20,
    20,
    line(-16, 0, 16, 0),
    arrowHead(16, 0, "r"),
    arrowHead(-16, 0, "l"),
  ),
);
def("⟹", () =>
  glyph(
    -19,
    20,
    line(-LONG, -2.5, 12.5, -2.5),
    line(-LONG, 2.5, 12.5, 2.5),
    line(16 - BIG, -BIG, 16, 0, 16 - BIG, BIG),
  ),
);
def("⟸", () =>
  glyph(
    -20,
    19,
    line(LONG, -2.5, -12.5, -2.5),
    line(LONG, 2.5, -12.5, 2.5),
    line(-16 + BIG, -BIG, -16, 0, -16 + BIG, BIG),
  ),
);
def("⟺", () =>
  glyph(
    -21,
    21,
    line(-14.5, -2.5, 14.5, -2.5),
    line(-14.5, 2.5, 14.5, 2.5),
    line(17 - BIG, -BIG, 17, 0, 17 - BIG, BIG),
    line(-17 + BIG, -BIG, -17, 0, -17 + BIG, BIG),
  ),
);

// Relations, on the math axis, about as wide as "<" and "=".
def("≤", () => glyph(-12, 12, line(8, -10, -8, -4, 8, 2), line(-8, 6, 8, 6)));
def("≥", () => glyph(-12, 12, line(-8, -10, 8, -4, -8, 2), line(-8, 6, 8, 6)));
def("≠", () =>
  glyph(-13, 13, line(-9, -3, 9, -3), line(-9, 3, 9, 3), line(5, -9, -5, 9)),
);
const wave = (y: number, amp = 2.2, x0 = -9, x1 = 9) => {
  const out: number[] = [];
  const n = 18;
  for (let k = 0; k <= n; k++) {
    const x = x0 + ((x1 - x0) * k) / n;
    out.push(x, y - amp * Math.sin((2 * Math.PI * k) / n));
  }
  return curve(...out);
};
def("≈", () => glyph(-13, 13, wave(-3), wave(4)));
def("∼", () => glyph(-12, 12, wave(0, 2.2, -8, 8)));
def("≃", () => glyph(-13, 13, wave(-3, 1.8), line(-9, 4, 9, 4)));
def("≅", () =>
  glyph(-13, 13, wave(-6.5, 1.6), line(-9, -0.5, 9, -0.5), line(-9, 5, 9, 5)),
);
def("≡", () =>
  glyph(-13, 13, line(-9, -5, 9, -5), line(-9, 0, 9, 0), line(-9, 5, 9, 5)),
);
def("≪", () =>
  glyph(-13, 13, line(-0.5, -7, -9, 0, -0.5, 7), line(8.5, -7, 0, 0, 8.5, 7)),
);
def("≫", () =>
  glyph(-13, 13, line(-8.5, -7, 0, 0, -8.5, 7), line(0.5, -7, 9, 0, 0.5, 7)),
);
def("∝", () =>
  glyph(
    -12,
    12,
    curve(
      8,
      -4.5,
      3.5,
      -3.2,
      0,
      0,
      -3,
      3.4,
      -6,
      3.6,
      -8,
      0,
      -6,
      -3.6,
      -3,
      -3.4,
      0,
      0,
      3.5,
      3.2,
      8,
      4.5,
    ),
  ),
);

// Operators.
def("±", () =>
  glyph(
    -13,
    13,
    line(0, -11, 0, 4),
    line(-9, -3.5, 9, -3.5),
    line(-9, 8, 9, 8),
  ),
);
def("∓", () =>
  glyph(
    -13,
    13,
    line(-9, -9, 9, -9),
    line(0, -4, 0, 11),
    line(-9, 3.5, 9, 3.5),
  ),
);
const times = (r: number) => [line(-r, -r, r, r), line(r, -r, -r, r)];
def("×✕", () => glyph(-11, 11, ...times(6)));
def("✖", () => glyph(-12, 12, ...times(7).map((s) => heavy(s, 1.3, 0))));
// An asterisk on the axis, six arms: down, then the two slants.
def("∗", () =>
  glyph(
    -9,
    9,
    line(0, -5.5, 0, 5.5),
    line(-4.8, -2.75, 4.8, 2.75),
    line(4.8, -2.75, -4.8, 2.75),
  ),
);
def("∘", () => glyph(-6, 6, ring(0, 0, 3.6)));
def("÷", () => glyph(-13, 13, line(-9, 0, 9, 0), dot(0, -6), dot(0, 6)));
def("·⋅", () => glyph(-4, 4, dot(0, 0)));
def("•", () =>
  glyph(
    -6,
    6,
    // A filled dot: a small spiral from its rim inward.
    (() => {
      const out: Point[] = [];
      const n = 40;
      for (let k = 0; k <= n; k++) {
        const a = -Math.PI / 2 - (k / n) * 4 * Math.PI;
        const r = 2.6 * (1 - (k / n) * 0.85);
        out.push(pt(r * Math.cos(a), 1 + r * Math.sin(a)));
      }
      return out;
    })(),
  ),
);
def("°", () => glyph(-5, 6, ring(0.5, -9, 2.8)));
def("√", () => glyph(-12, 13, line(-10, -1, -7, -3, -2, 9, 4, -14, 12, -14)));
def("∞", () => glyph(-13, 13, infinityLoop(0, 0, 10, 11)));
def("∑", () => glyph(-11, 11, line(8, -12, -8, -12, 2, -1.5, -8, 9, 8, 9)));
def("∏", () =>
  glyph(
    -12,
    12,
    line(-9, -12, 9, -12),
    line(-6, -12, -6, 9),
    line(6, -12, 6, 9),
  ),
);
def("∫", () =>
  glyph(
    -8,
    8,
    joined(
      arc(3.5, -12, 2.5, 2.5, 0, -180),
      line(1, -12, -1, 13),
      arc(-3.5, 13, 2.5, 2.5, 0, 180),
    ),
  ),
);
def("∂", () =>
  glyph(
    -9,
    10,
    curve(
      -4,
      -9,
      -1,
      -11.8,
      2.5,
      -11.5,
      5,
      -7,
      5.5,
      -1,
      4,
      5,
      0.5,
      8.8,
      -3,
      8.5,
      -5,
      5.5,
      -4.5,
      1.5,
      -1.5,
      -0.8,
      2,
      -0.5,
      5,
      1.5,
    ),
  ),
);
def("∇", () => glyph(-11, 11, line(-8, -12, 8, -12, 0, 9, -8, -12)));
// The increment sign is the alphabet's own capital delta.
def("∆", () => recordGlyph(extraRecord("Δ") as string));

// Sets and logic.
const R6 = 6;
const opensRight = (cx: number, cy: number) =>
  joined(
    line(cx + 7, cy - R6, cx, cy - R6),
    arc(cx, cy, R6, R6, -90, -270),
    line(cx, cy + R6, cx + 7, cy + R6),
  );
const opensLeft = (cx: number, cy: number) =>
  joined(
    line(cx - 7, cy - R6, cx, cy - R6),
    arc(cx, cy, R6, R6, -90, 90),
    line(cx, cy + R6, cx - 7, cy + R6),
  );
def("∈", () => glyph(-11, 11, opensRight(-2, 0), line(-8, 0, 4, 0)));
def("∉", () =>
  glyph(-11, 11, opensRight(-2, 0), line(-8, 0, 4, 0), line(4, -9, -4, 9)),
);
def("⊂", () => glyph(-11, 11, opensRight(-2.5, 0)));
def("⊄", () => glyph(-11, 11, opensRight(-2.5, 0), line(4, -9, -4, 9)));
def("⊃", () => glyph(-11, 11, opensLeft(2.5, 0)));
def("⊆", () =>
  glyph(-11, 11, opensRight(-2.5, -2.5), line(-8.5, 7.5, 6.5, 7.5)),
);
def("⊇", () => glyph(-11, 11, opensLeft(2.5, -2.5), line(-6.5, 7.5, 8.5, 7.5)));
def("∪", () =>
  glyph(
    -11,
    11,
    joined(line(-7, -7, -7, 0), arc(0, 0, 7, 7, 180, 0), line(7, 0, 7, -7)),
  ),
);
def("∩", () =>
  glyph(
    -11,
    11,
    joined(line(-7, 7, -7, 0), arc(0, 0, 7, 7, 180, 360), line(7, 0, 7, 7)),
  ),
);
def("∅", () => glyph(-11, 11, ring(0, -1.5, 7, 8), line(7, -12, -7, 9)));
def("∀", () =>
  glyph(-11, 11, line(-8, -12, 0, 9, 8, -12), line(-5.3, -5, 5.3, -5)),
);
const exists = () => [
  line(-6, -12, 6, -12, 6, 9, -6, 9),
  line(-5, -1.5, 6, -1.5),
];
def("∃", () => glyph(-10, 10, ...exists()));
def("∄", () => glyph(-10, 10, ...exists(), line(4, -15, -4, 12)));
def("¬", () => glyph(-13, 13, line(-9, -3, 8, -3, 8, 3)));
def("∧", () => glyph(-11, 11, line(-7, 7, 0, -8, 7, 7)));
def("∨", () => glyph(-11, 11, line(-7, -8, 0, 7, 7, -8)));
def("⊕", () =>
  glyph(-12, 12, ring(0, 0, 8), line(0, -8, 0, 8), line(-8, 0, 8, 0)),
);
const D45 = 8 * Math.SQRT1_2;
def("⊗", () =>
  glyph(
    -12,
    12,
    ring(0, 0, 8),
    line(-D45, -D45, D45, D45),
    line(D45, -D45, -D45, D45),
  ),
);
def("∖", () => glyph(-9, 9, line(-6, -12, 6, 9)));
// Bars run as tall as the alphabet's "|", past the cap height and below the
// baseline, so a∣b and ‖v‖ never read as the letter l.
def("∣", () => glyph(-5, 5, line(0, -16, 0, 16)));
def("∠", () => glyph(-12, 12, line(8, -10, -8, 7, 9, 7)));
def("⊥", () => glyph(-12, 12, line(0, -11, 0, 9), line(-9, 9, 9, 9)));
def("∥‖", () =>
  glyph(-7, 7, line(-2.5, -16, -2.5, 16), line(2.5, -16, 2.5, 16)),
);
def("′", () => glyph(-4, 4, line(1.5, -12, -1, -5)));
def("″", () => glyph(-6, 6, line(-0.5, -12, -3, -5), line(3.5, -12, 1, -5)));
def("∴", () => glyph(-9, 9, dot(0, -3), dot(-5, 6), dot(5, 6)));
def("∵", () => glyph(-9, 9, dot(-5, -3), dot(5, -3), dot(0, 6)));
def("⋯", () => glyph(-11, 11, dot(-6, 0), dot(0, 0), dot(6, 0)));
def("⋮", () => glyph(-4, 4, dot(0, -10), dot(0, -1), dot(0, 8)));

// Brackets, as tall as the alphabet's "[" and "]".
def("⌊", () => glyph(-7, 7, line(-2, -16, -2, 16, 5, 16)));
def("⌋", () => glyph(-7, 7, line(2, -16, 2, 16, -5, 16)));
def("⌈", () => glyph(-7, 7, line(5, -16, -2, -16, -2, 16)));
def("⌉", () => glyph(-7, 7, line(-5, -16, 2, -16, 2, 16)));
def("⟨〈", () => glyph(-7, 7, line(4, -16, -3, 0, 4, 16)));
def("⟩〉", () => glyph(-7, 7, line(-4, -16, 3, 0, -4, 16)));

// Ticks, crosses and stars.
const tick = () => line(-7, 0, -2, 6.5, 9, -10);
def("✓", () => glyph(-10, 12, tick()));
def("✔", () => glyph(-10, 12, heavy(tick(), 1.4, -0.6)));
const crossA = () => curve(-6, -8, 0, -0.5, 6.5, 8);
const crossB = () => curve(6, -8.5, 0, -0.5, -6.5, 7.5);
def("✗", () => glyph(-10, 10, crossA(), crossB()));
def("✘", () =>
  glyph(-10, 10, heavy(crossA(), 1.3, 0), heavy(crossB(), 1.3, 0)),
);
def("☆", () => glyph(-12, 12, starOutline(0, -1, 10)));
def("★", () =>
  glyph(
    -12,
    12,
    // The outline, then filled in: smaller and smaller copies, unbroken.
    starOutline(0, -1, 10),
    joined(
      starOutline(0, -1, 7.6),
      starOutline(0, -1, 5.2),
      starOutline(0, -1, 2.8),
    ),
  ),
);

// Signs: copyright and kin, currency, typographic marks.
const inRing = (ch: string) => {
  const inner = small(ch, 0.5, "top", ch === "c" ? -4.5 : -7);
  const dx = ch === "c" ? -0.5 : 0;
  return glyph(
    -13,
    13,
    ring(0, -1.5, 10.5),
    ...inner.strokes.map((s) => moved(s, dx, 0)),
  );
};
def("©", () => inRing("C"));
def("®", () => inRing("R"));
def("™", () => {
  const t = small("T", 0.5, "top", -12);
  const m = small("M", 0.5, "top", -12);
  return glyph(
    -10,
    11,
    ...t.strokes.map((s) => moved(s, -4.5, 0)),
    ...m.strokes.map((s) => moved(s, 4.5, 0)),
  );
});
def("€", () => {
  const c = letter("C");
  return {
    strokes: [...c.strokes, line(-11, -3, 3, -3), line(-11, 1.5, 2, 1.5)],
    left: -13,
    right: c.right,
  };
});
def("£", () =>
  glyph(
    -10,
    10,
    joined(
      curve(6, -8, 5, -11, 2, -12, -1, -11, -2.5, -8, -2.5, -2, -3, 4, -6.5, 9),
      line(-6.5, 9, 7, 9),
    ),
    line(-7, -2, 3, -2),
  ),
);
def("¥", () => plus("Y", line(-5, 0, 5, 0), line(-5, 4, 5, 4)));
def("¢", () => plus("c", line(2, -9, 0, 12)));
def("§", () =>
  glyph(
    -8,
    8,
    curve(
      4,
      -9.5,
      2,
      -11.8,
      -1.5,
      -11.8,
      -3.6,
      -9.5,
      -2.6,
      -7,
      2.5,
      -4.5,
      4.2,
      -1.8,
      2.5,
      0.8,
    ),
    curve(
      -2.5,
      -4.2,
      -4.2,
      -1.8,
      -2.6,
      0.8,
      2.5,
      3.5,
      3.6,
      6.5,
      1.5,
      8.8,
      -1.8,
      8.8,
      -4,
      6.5,
    ),
  ),
);
def("¶", () =>
  glyph(
    -9,
    10,
    joined(
      line(8, -12, 0, -12),
      arc(0, -7, 5, 5, -90, -270),
      line(0, -2, 3, -2),
    ),
    line(3, -12, 3, 9),
    line(7, -12, 7, 9),
  ),
);
def("†", () => glyph(-8, 8, line(0, -12, 0, 12), line(-6, -5, 6, -5)));
def("‡", () =>
  glyph(-8, 8, line(0, -12, 0, 12), line(-6, -6, 6, -6), line(-6, 5, 6, 5)),
);
def("‰", () => {
  const pct = letter("%");
  const second = pct.strokes[2];
  return {
    strokes: [...pct.strokes, moved(second, 10, 0)],
    left: pct.left,
    right: pct.right + 10,
  };
});

// Inverted marks: "!" and "?" turned over. A hand writes them from the top
// down, as it writes the upright marks: so the dot, now on top, comes first,
// then the stroke from just under it downward.
const TURN_Y = 0.5;
def("¡", () => {
  const g = letter("!");
  const [stem, point] = g.strokes;
  return glyph(-4, 4, turned(point, TURN_Y), reversed(turned(stem, TURN_Y)));
});
def("¿", () => {
  const g = letter("?");
  const [hook, point] = g.strokes;
  return glyph(
    -g.right,
    -g.left,
    turned(point, TURN_Y),
    reversed(turned(hook, TURN_Y)),
  );
});

// Guillemets, within the small letters' height.
def("«", () =>
  glyph(-9, 9, line(-0.5, -3, -5.5, 2, -0.5, 7), line(5.5, -3, 0.5, 2, 5.5, 7)),
);
def("»", () =>
  glyph(-9, 9, line(-5.5, -3, -0.5, 2, -5.5, 7), line(0.5, -3, 5.5, 2, 0.5, 7)),
);
def("‹", () => glyph(-6, 6, line(2.5, -3, -2.5, 2, 2.5, 7)));
def("›", () => glyph(-6, 6, line(-2.5, -3, 2.5, 2, -2.5, 7)));

// Superscripts and subscripts: the alphabet's own, written small.
const SUPERS: Record<string, string> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "⁺": "+",
  "⁻": "-",
  "⁼": "=",
  "⁽": "(",
  "⁾": ")",
  ⁿ: "n",
  ⁱ: "i",
  ˣ: "x",
  ʸ: "y",
  ᵃ: "a",
  ᵇ: "b",
  ᶜ: "c",
  ᵈ: "d",
  ᵉ: "e",
  ᵏ: "k",
  ᵐ: "m",
  ᵗ: "t",
};
const SUBS: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
  "₊": "+",
  "₋": "-",
  "₌": "=",
  "₍": "(",
  "₎": ")",
  ₐ: "a",
  ₑ: "e",
  ₒ: "o",
  ₓ: "x",
  ₕ: "h",
  ₖ: "k",
  ₗ: "l",
  ₘ: "m",
  ₙ: "n",
  ₚ: "p",
  ₛ: "s",
  ₜ: "t",
  ᵢ: "i",
  ⱼ: "j",
  ᵣ: "r",
  ᵤ: "u",
  ᵥ: "v",
};
for (const [ch, base] of Object.entries(SUPERS)) {
  // Brackets reach a little higher and lower than the small digits.
  const top = "()".includes(base) ? -13.6 : -14;
  def(ch, () => sup(base, top));
}
for (const [ch, base] of Object.entries(SUBS)) def(ch, () => sub(base));

// Vulgar fractions: a small numerator, a slash, a small denominator.
const FRACTION_SCALE = 0.45;
const fraction = (num: string, den: string) => () => {
  const n = small(num, FRACTION_SCALE, "top", -12);
  const d = small(den, FRACTION_SCALE, "base", 9);
  return glyph(
    -13,
    13,
    ...n.strokes.map((s) => moved(s, -6, 0)),
    line(5, -12, -5, 9),
    ...d.strokes.map((s) => moved(s, 6.5, 0)),
  );
};
def("½", fraction("1", "2"));
def("¼", fraction("1", "4"));
def("¾", fraction("3", "4"));
def("⅓", fraction("1", "3"));
def("⅔", fraction("2", "3"));

// Double-struck letters: the letter, then the stroke that doubles it.
def("ℕ", () => plus("N", line(-2.5, -5.25, -2.5, 9)));
// The doubled diagonal runs the whole height beside the first, and the pen
// carries on along the foot to meet the bottom bar.
def("ℤ", () => plus("Z", line(3, -12, -11, 9, -7, 9)));
def("ℚ", () => plus("Q", curve(-3.8, -8.8, -4.6, -1.5, -3.8, 5.8)));
def("ℝ", () => plus("R", line(-2.5, -12, -2.5, 9)));
def("ℂ", () => plus("C", curve(-2.2, -9, -3, -2.5, -2.2, 4)));

/** Every character this table draws. */
export const SYMBOLS: readonly string[] = [...TABLE.keys()];

const made = new Map<string, PenGlyph>();

/** The pen strokes of a symbol a tutor writes, or undefined when it is not
 * one. A symbol followed by a variation selector (the emoji or the text
 * form, as in "✔️") is the same symbol. */
export function symbolGlyph(cluster: string): PenGlyph | undefined {
  const ch = cluster.replace(/[︎️]/g, "");
  const make = TABLE.get(ch);
  if (!make) return undefined;
  let g = made.get(ch);
  if (!g) {
    g = make();
    made.set(ch, g);
  }
  return g;
}
