import assert from "node:assert/strict";
import test from "node:test";
import { SIMPLEX } from "../src/hand/glyphs";
import { extraRecord } from "../src/hand/glyphs-extra";
import { FONT, recordGlyph } from "../src/hand/pen-glyph";

const GREEK_CAPITALS = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ";
const GREEK_SMALL = "αβγδεζηθικλμνξοπρστυφχψω";
const RUSSIAN_CAPITALS = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ";
const RUSSIAN_SMALL = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя";
const ALL = [
  ...GREEK_CAPITALS,
  ...GREEK_SMALL,
  ...RUSSIAN_CAPITALS,
  ...RUSSIAN_SMALL,
  ..."ІіЈјЅѕ",
  ..."ҐґЄєЇїЎў",
  ..."ςϕϵϑ",
  "µ",
  "Ω",
];

const ascii = (ch: string) => SIMPLEX[ch.charCodeAt(0) - 32];

/** The extent of a glyph's ink. */
function inkBounds(ch: string) {
  const glyph = recordGlyph(extraRecord(ch) as string);
  const points = glyph.strokes.flat();
  return {
    glyph,
    top: Math.min(...points.map((p) => p.y)),
    bottom: Math.max(...points.map((p) => p.y)),
    minX: Math.min(...points.map((p) => p.x)),
    maxX: Math.max(...points.map((p) => p.x)),
  };
}

test("every Greek and Cyrillic letter has a record that decodes sanely", () => {
  for (const ch of ALL) {
    const record = extraRecord(ch);
    assert.ok(record, `${ch} has a record`);
    assert.equal(record.length % 2, 0, `${ch}: whole coordinate pairs`);
    assert.doesNotMatch(record, / R( R|$)/, `${ch}: no empty strokes`);
    const { glyph, top, bottom, minX, maxX } = inkBounds(ch);
    assert.ok(glyph.strokes.length >= 1, `${ch}: has strokes`);
    assert.ok(
      glyph.strokes.every((s) => s.length >= 2),
      `${ch}: no stray single points`,
    );
    const advance = glyph.right - glyph.left;
    assert.ok(advance >= 8 && advance <= 30, `${ch}: advance ${advance}`);
    assert.ok(
      minX >= glyph.left && maxX <= glyph.right,
      `${ch}: ink inside its room`,
    );
    assert.ok(top >= -19 && bottom <= FONT.descender, `${ch}: ink in bounds`);
  }
});

test("capitals stand on the baseline at capital height", () => {
  for (const ch of [...GREEK_CAPITALS, ...RUSSIAN_CAPITALS]) {
    const { top, bottom } = inkBounds(ch);
    assert.ok(bottom >= FONT.baseline, `${ch} reaches the baseline`);
    if (ch === "Ё" || ch === "Й") assert.ok(top < FONT.capTop, `${ch} mark`);
    else assert.equal(top, FONT.capTop, `${ch} top`);
  }
});

test("Russian small letters are x-height letters unless they rise or fall", () => {
  const tall = new Set([..."бёйф"]);
  for (const ch of RUSSIAN_SMALL) {
    const { top, bottom } = inkBounds(ch);
    assert.ok(bottom >= FONT.baseline, `${ch} reaches the baseline`);
    if (tall.has(ch)) assert.ok(top < FONT.xTop, `${ch} rises`);
    else assert.equal(top, FONT.xTop, `${ch} top`);
  }
});

test("known letters map to the shapes they should", () => {
  // Greek straight from Hershey Simplex Greek (greeks.jhf 550, 637, 537).
  assert.equal(extraRecord("Ω"), "H\\K[O[LTKPKLLINGQFSFVGXIYLYPXTU[Y[");
  assert.equal(extraRecord("λ"), "JZKFMFOGPHX[ RRML[");
  assert.equal(extraRecord("Λ"), "I[RFJ[ RRFZ[");
  // Cyrillic letters that are Latin ones reuse the Latin record.
  assert.equal(extraRecord("А"), ascii("A"));
  assert.equal(extraRecord("о"), ascii("o"));
  assert.equal(extraRecord("у"), ascii("y"));
  assert.equal(extraRecord("Г"), extraRecord("Γ"));
  assert.equal(extraRecord("Ф"), extraRecord("Φ"));
  // Ё is E with two dots.
  assert.ok(extraRecord("Ё")?.startsWith(ascii("E") + " R"));
  // Ж: three strokes, a centre stem with a stroke on either side.
  const zhe = recordGlyph(extraRecord("Ж") as string);
  assert.equal(zhe.strokes.length, 3);
  assert.deepEqual(
    zhe.strokes[1].map((p) => p.x),
    [0, 0],
  );
  // я: bowl on the left of a stem on the right, leg to the lower left.
  const ya = recordGlyph(extraRecord("я") as string);
  const [bowl, stem, leg] = ya.strokes;
  assert.ok(Math.min(...bowl.map((p) => p.x)) < stem[0].x);
  assert.equal(stem[0].x, stem[1].x);
  assert.ok(leg[1].x < leg[0].x && leg[1].y === FONT.baseline);
});

test("variant and compatibility forms share a letter's record", () => {
  assert.equal(extraRecord("µ"), extraRecord("μ"));
  assert.equal(extraRecord("Ω"), extraRecord("Ω"));
});

test("characters that are not Greek or Cyrillic letters give undefined", () => {
  for (const ch of ["A", "a", " ", "", "ϖ", "é", "∑", "中", "ΑΒ", "toString"])
    assert.equal(extraRecord(ch), undefined, JSON.stringify(ch));
});

/** Whether point p lies on one of the stroke's segments. */
function onStroke(
  p: { x: number; y: number },
  stroke: { x: number; y: number }[],
) {
  return stroke.some((a, i) => {
    const b = stroke[i + 1];
    if (!b) return false;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    return (
      Math.abs(cross) < 1e-9 &&
      p.x >= Math.min(a.x, b.x) &&
      p.x <= Math.max(a.x, b.x) &&
      p.y >= Math.min(a.y, b.y) &&
      p.y <= Math.max(a.y, b.y)
    );
  });
}

test("Ю and ю: the bar reaches the bowl", () => {
  for (const ch of ["Ю", "ю"]) {
    const [, bar, bowl] = recordGlyph(extraRecord(ch) as string).strokes;
    assert.ok(onStroke(bar[bar.length - 1], bowl), `${ch}: bar joins the O`);
  }
});

test("Д and д: every stroke of the base moves down or across, never up", () => {
  for (const ch of ["Д", "д"]) {
    const { strokes } = recordGlyph(extraRecord(ch) as string);
    for (const stroke of strokes.slice(2))
      stroke.forEach((p, i) => {
        if (i) assert.ok(p.y >= stroke[i - 1].y, `${ch}: no upward stroke`);
      });
  }
});

test("θ is the closed oval with a bar; ϑ keeps Hershey's open form", () => {
  const theta = recordGlyph(extraRecord("θ") as string);
  assert.equal(theta.strokes.length, 2);
  const [oval, bar] = theta.strokes;
  assert.deepEqual(oval[0], oval[oval.length - 1], "the oval closes");
  assert.equal(Math.min(...oval.map((p) => p.y)), FONT.capTop);
  assert.equal(Math.max(...oval.map((p) => p.y)), FONT.baseline);
  assert.equal(bar[0].y, bar[1].y, "the bar is level");
  assert.ok(bar[0].x < bar[1].x, "the bar is written left to right");
  assert.ok(onStroke(bar[0], oval) && onStroke(bar[1], oval), "bar meets oval");
  assert.equal(
    extraRecord("ϑ"),
    "G\\HQIOKMMMNNNPMUMXNZO[Q[SZUWVUWRXMXJWGUFSFRHRJSMUPWRZT",
  );
  assert.notEqual(extraRecord("θ"), extraRecord("ϑ"));
});

test("ς starts at x-height and hooks below the baseline in one stroke", () => {
  const { glyph, top, bottom } = inkBounds("ς");
  assert.equal(glyph.strokes.length, 1);
  assert.equal(top, FONT.xTop);
  assert.ok(bottom > FONT.baseline && bottom <= FONT.descender);
});

test("Ukrainian and Belarusian letters build on their base letters", () => {
  assert.ok(extraRecord("Ї")?.startsWith("MWRFR[ R"), "Ї: the I stem first");
  assert.ok(extraRecord("Ў")?.startsWith(extraRecord("У") + " R"));
  assert.ok(extraRecord("ў")?.startsWith(extraRecord("у") + " R"));
  assert.ok(extraRecord("Є")?.startsWith(ascii("C") + " R"));
  assert.ok(extraRecord("є")?.startsWith(ascii("c") + " R"));
  // Ґ: one stroke, the upturn rising above the capital line.
  const ghe = inkBounds("Ґ");
  assert.equal(ghe.glyph.strokes.length, 1);
  assert.ok(ghe.top < FONT.capTop && ghe.top >= -16);
});
