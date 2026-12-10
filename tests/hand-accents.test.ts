import assert from "node:assert/strict";
import test from "node:test";
import {
  MARK_CLEARANCE,
  MAX_MARKS,
  PEN_UNITS,
  accentedGlyph,
  inkDistance,
} from "../src/hand/accents";
import { extraRecord } from "../src/hand/glyphs-extra";
import { createHand } from "../src/hand/hand";
import { outlinePolygonAt } from "../src/hand/outline";
import { FONT, recordGlyph } from "../src/hand/pen-glyph";
import { printGlyph } from "../src/hand/print";
import { writeText } from "../src/hand/write";
import type { GlyphLookup, PenGlyph } from "../src/hand/pen-glyph";
import type { Point } from "../src/hand/stroke";

/** A base lookup that knows only printable ASCII, printed as write.ts
 * prints it (src/hand/print.ts). */
const ascii: GlyphLookup = (ch) =>
  [...ch].length === 1 ? printGlyph(ch) : undefined;
/** The lookup write.ts gives: the alphabet, then accented letters. */
const lookup: GlyphLookup = (ch) => ascii(ch) ?? accentedGlyph(ch, lookup);

const draw = (cluster: string): PenGlyph => {
  const g = accentedGlyph(cluster.normalize("NFC"), lookup);
  assert.ok(g, `no glyph for ${cluster}`);
  return g;
};
const base = (ch: string) => ascii(ch) as PenGlyph;
/** The strokes written after the base letter's own. */
const added = (cluster: string, of: string) => {
  const g = draw(cluster);
  const b = base(of);
  assert.deepEqual(g.strokes.slice(0, b.strokes.length), b.strokes);
  return g.strokes.slice(b.strokes.length);
};
const ys = (strokes: Point[][]) => strokes.flat().map((p) => p.y);
const xs = (strokes: Point[][]) => strokes.flat().map((p) => p.x);
const minY = (s: Point[][]) => Math.min(...ys(s));
const maxY = (s: Point[][]) => Math.max(...ys(s));

test("é is the e, then one stroke above the x-height", () => {
  const extra = added("é", "e");
  assert.equal(extra.length, 1);
  assert.ok(extra[0].length >= 2);
  assert.ok(maxY(extra) < FONT.xTop);
  // An acute falls from upper right to lower left.
  const [first, last] = [extra[0][0], extra[0][extra[0].length - 1]];
  assert.ok(first.x > last.x && first.y < last.y);
});

test("É puts its accent above the capital's top, higher than é's", () => {
  const extra = added("É", "E");
  assert.ok(maxY(extra) < FONT.capTop);
  assert.ok(minY(extra) < minY(added("é", "e")));
});

test("tall small letters take their accent above the ascender", () => {
  assert.ok(maxY(added("ḱ", "k")) < FONT.capTop);
});

test("ü is the u, then two dabs, left then right", () => {
  const extra = added("ü", "u");
  assert.equal(extra.length, 2);
  assert.ok(extra.every((s) => s.length === 1));
  assert.ok(extra[0][0].x < extra[1][0].x);
  assert.equal(extra[0][0].y, extra[1][0].y);
  assert.ok(extra[0][0].y < FONT.xTop);
});

test("ç hangs a cedilla below the baseline", () => {
  const extra = added("ç", "c");
  assert.equal(extra.length, 1);
  assert.ok(maxY(extra) > FONT.baseline + 3);
  assert.ok(minY(extra) >= FONT.baseline);
});

test("x with a combining macron draws a bar over the x", () => {
  const extra = added("x̄", "x");
  assert.equal(extra.length, 1);
  const [a, b] = extra[0];
  assert.equal(a.y, b.y);
  assert.ok(a.y < FONT.xTop);
  assert.ok(a.x < 0 && b.x > 0);
});

test("ñ is the n with a wave over it", () => {
  const extra = added("ñ", "n");
  assert.equal(extra.length, 1);
  assert.ok(extra[0].length >= 4);
  assert.ok(maxY(extra) < FONT.xTop);
});

test("ø is the o with a slash through it", () => {
  const g = draw("ø");
  const o = base("o");
  assert.deepEqual(g.strokes.slice(0, 1), o.strokes);
  const slash = g.strokes[1];
  assert.equal(g.strokes.length, 2);
  assert.ok(minY([slash]) < minY(o.strokes));
  assert.ok(maxY([slash]) > maxY(o.strokes));
  assert.ok(draw("Ø").strokes.length === 2);
});

test("ß is drawn: one stroke from the baseline up to the top and back", () => {
  const g = draw("ß");
  assert.equal(g.strokes.length, 1);
  assert.ok(minY(g.strokes) <= FONT.capTop);
  assert.ok(maxY(g.strokes) <= FONT.baseline);
  assert.ok(g.right - g.left > 15);
});

test("i and j lose their dot under an accent; the accent sits on the stem", () => {
  const i = draw("í");
  assert.equal(i.strokes.length, 2); // stem, accent
  assert.deepEqual(i.strokes[0], base("i").strokes[1]);
  const accent = i.strokes[1];
  const mid = (Math.min(...xs([accent])) + Math.max(...xs([accent]))) / 2;
  assert.ok(Math.abs(mid) <= 1);
  // A mark below keeps the dot.
  assert.equal(draw("ị").strokes.length, 3);
  assert.equal(draw("ı").strokes.length, 1);
  assert.equal(draw("ȷ").strokes.length, 1);
});

test("marks stack: each further mark above sits higher than the one before", () => {
  const g = draw("ǘ"); // u, diaeresis, acute
  const [dots1, dots2, acute] = g.strokes.slice(base("u").strokes.length);
  assert.ok(maxY([acute]) < Math.min(dots1[0].y, dots2[0].y));
});

test("marks below go under the letter, marks above over it, in one cluster", () => {
  const extra = added("ệ", "e");
  assert.equal(extra.length, 2);
  // NFD puts the dot below first.
  assert.ok(extra[0][0].y > FONT.baseline);
  assert.ok(maxY([extra[1]]) < FONT.xTop);
});

test("ď, ľ, ť write their caron beside the ascender", () => {
  for (const [ch, of] of [
    ["ď", "d"],
    ["ľ", "l"],
    ["ť", "t"],
  ]) {
    const extra = added(ch, of);
    assert.equal(extra.length, 1);
    assert.ok(minY(extra) >= FONT.capTop, ch);
    assert.ok(Math.min(...xs(extra)) > Math.max(...xs(base(of).strokes)) - 3);
  }
  // ž keeps the ordinary caron above.
  assert.ok(maxY(added("ž", "z")) < FONT.xTop);
});

test("ogonek and horn hang on the letter's foot and top", () => {
  const og = added("ą", "a");
  assert.ok(maxY(og) > FONT.baseline);
  assert.ok(og[0][0].y === FONT.baseline);
  const horn = added("ơ", "o");
  assert.ok(Math.min(...xs(horn)) >= 3);
});

test("ligatures and the other letters that do not decompose", () => {
  for (const ch of "æÆœŒðÐþÞŋŊłŁđĐħĦ") {
    const g = draw(ch);
    assert.ok(g.strokes.length >= 1, ch);
    assert.ok(g.right > g.left, ch);
  }
  // æ is the a's strokes then the e's, side by side.
  const ae = draw("æ");
  assert.equal(
    ae.strokes.length,
    base("a").strokes.length + base("e").strokes.length,
  );
  assert.ok(ae.right - ae.left > base("a").right - base("a").left + 5);
  // A precomposed accent on such a letter works too.
  assert.equal(draw("ǿ").strokes.length, 3);
});

test("the room grows to fit an accent wider than its letter", () => {
  const g = draw("î");
  const ink = xs(g.strokes);
  assert.ok(g.left < Math.min(...ink) && g.right > Math.max(...ink));
});

test("undefined for what it cannot draw", () => {
  assert.equal(accentedGlyph("e", lookup), undefined);
  assert.equal(accentedGlyph("한", lookup), undefined);
  assert.equal(accentedGlyph("ά", ascii), undefined);
  assert.equal(accentedGlyph("e⃝", lookup), undefined);
  assert.equal(accentedGlyph("́", lookup), undefined);
});

test("an accented letter of another alphabet works when base draws it", () => {
  const alpha: PenGlyph = {
    strokes: [
      [
        { x: 0, y: -5 },
        { x: 0, y: 9 },
      ],
    ],
    left: -5,
    right: 5,
  };
  const withAlpha: GlyphLookup = (ch) => (ch === "α" ? alpha : ascii(ch));
  const g = accentedGlyph("ά", withAlpha);
  assert.ok(g);
  assert.equal(g.strokes.length, 2);
  assert.ok(maxY([g.strokes[1]]) < FONT.xTop);
});

/** The alphabet with its Greek and Cyrillic, then accented letters. */
const withGreek: GlyphLookup = (ch) => {
  if ([...ch].length === 1) {
    const own = ascii(ch);
    if (own) return own;
    const record = extraRecord(ch);
    if (record) return recordGlyph(record);
  }
  return accentedGlyph(ch, withGreek);
};
const drawGreek = (cluster: string): PenGlyph => {
  const g = accentedGlyph(cluster.normalize("NFC"), withGreek);
  assert.ok(g, `no glyph for ${cluster}`);
  return g;
};

/** Letters whose marks stand off the letter (not the ogonek, horn or a
 * cedilla, which hang on it). */
const STANDING_OFF = [
  ..."áàâãäåāăčěéőǘǚǜėżÉÅÖÎŻǺẤẦẨẪỆệỵḍṣïíĵŗņķļģșțḱĺďľťĽŐÜŮȚṢḌ",
];

/** The letter's own strokes and the marks' strokes, apart. */
function split(cluster: string): { letter: Point[][]; marks: Point[][] } {
  const g = draw(cluster);
  const of = cluster.normalize("NFD")[0];
  const own = new Set(base(of).strokes.map((s) => JSON.stringify(s)));
  return {
    letter: g.strokes.filter((s) => own.has(JSON.stringify(s))),
    marks: g.strokes.filter((s) => !own.has(JSON.stringify(s))),
  };
}

test("at the writing's pen width, every mark keeps a clear gap from its letter and from the other marks", () => {
  // The line is about 2.9 units wide: two lines whose middles are closer
  // than that touch, so the gap is the pen's width and more.
  assert.ok(PEN_UNITS > 2.6 && PEN_UNITS < 3.6);
  assert.ok(MARK_CLEARANCE >= PEN_UNITS + 1);
  for (const ch of STANDING_OFF) {
    const { letter, marks } = split(ch);
    assert.ok(marks.length >= 1, ch);
    assert.ok(
      inkDistance(marks, letter) >= MARK_CLEARANCE - 1e-9,
      `${ch}: mark ${inkDistance(marks, letter).toFixed(2)} from its letter`,
    );
    for (let i = 0; i < marks.length; i++)
      for (let j = i + 1; j < marks.length; j++)
        assert.ok(
          inkDistance([marks[i]], [marks[j]]) >= MARK_CLEARANCE - 1e-9,
          `${ch}: two marks touch`,
        );
  }
  // The Greek ones too, and the marks set before a capital.
  for (const ch of ["ά", "ἄ", "ὧ", "Ά", "Ἄ", "Ὅ"]) {
    const g = drawGreek(ch);
    const of = withGreek(ch.normalize("NFD")[0]) as PenGlyph;
    const n = of.strokes.length;
    assert.ok(
      inkDistance(g.strokes.slice(n), g.strokes.slice(0, n)) >=
        MARK_CLEARANCE - 1e-9,
      ch,
    );
  }
});

/** The outlines a stroke of writing fills, as the page shows them. */
const outline = (stroke: Parameters<typeof outlinePolygonAt>[0]) =>
  outlinePolygonAt(stroke, Infinity).map((p) =>
    Array.isArray(p) ? { x: p[0], y: p[1] } : (p as Point),
  );
const inside = (p: Point, poly: Point[]) => {
  let into = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      into = !into;
  }
  return into;
};

test("written by a hand at 15 and 30 pixels, no mark's ink touches its letter's", () => {
  for (const px of [15, 30])
    for (const seed of ["one", "two"]) {
      const hand = createHand(seed);
      for (const ch of STANDING_OFF) {
        const { letter } = split(ch);
        const writing = writeText(ch, hand, seed, { px });
        const shapes = writing.plan.strokes.map(outline);
        const n = letter.length;
        for (let i = 0; i < shapes.length; i++)
          for (let j = Math.max(i + 1, n); j < shapes.length; j++) {
            const a = shapes[i];
            const b = shapes[j];
            const apart =
              !a.some((p) => inside(p, b)) &&
              !b.some((p) => inside(p, a)) &&
              inkDistance([[...a, a[0]]], [[...b, b[0]]]) > 0.3;
            assert.ok(apart, `${ch} at ${px}px: strokes ${i} and ${j} touch`);
          }
      }
    }
});

test("a pile of marks writes only the first few, without stalling or towering", () => {
  const few = draw("e" + "́".repeat(MAX_MARKS));
  for (const count of [MAX_MARKS + 1, 10, 70000]) {
    const g = accentedGlyph("e" + "́".repeat(count), lookup);
    assert.ok(g);
    assert.equal(g.strokes.length, base("e").strokes.length + MAX_MARKS);
    assert.equal(minY(g.strokes), minY(few.strokes));
  }
  // In a pile, marks it cannot write are left out rather than wiping it.
  const zalgo = accentedGlyph("é̸⃝̵̂̃", lookup);
  assert.ok(zalgo);
  assert.equal(zalgo.strokes.length, base("e").strokes.length + 3);
  // A writing of it stays a sane height.
  const writing = writeText("x" + "́̂".repeat(5000), createHand("z"), 1, {
    px: 30,
  });
  assert.ok(writing.h < 80);
});

test("marks stay close: one mark over a capital, or under a descender, reaches only a little past the line", () => {
  for (const ch of ["É", "Ö", "Ž", "Å", "Ấ", "Ǘ", "Ặ"])
    assert.ok(minY(draw(ch).strokes) > -25, ch);
  for (const ch of ["ỵ", "ŗ", "ņ", "ç", "ş", "ţ", "ḍ"])
    assert.ok(maxY(draw(ch).strokes) < 21, ch);
  // A single accent over a small letter stays below the capitals' top room.
  for (const ch of ["é", "è", "ê", "ë", "ñ", "ő"])
    assert.ok(minY(draw(ch).strokes) >= -16, ch);
});

test("a Greek capital takes its accents and breathings before it, at its top", () => {
  for (const ch of ["Ά", "Ἀ", "Ἄ", "Ὅ"]) {
    const g = drawGreek(ch);
    const of = withGreek(ch.normalize("NFD")[0]) as PenGlyph;
    const n = of.strokes.length;
    const marks = g.strokes.slice(n);
    assert.ok(marks.length >= 1, ch);
    assert.ok(Math.max(...xs(marks)) < Math.max(...xs(of.strokes)), ch);
    assert.ok(Math.min(...xs(marks)) < Math.min(...xs(of.strokes)), ch);
    assert.ok(minY(marks) >= FONT.capTop - 0.5, ch);
    assert.ok(maxY(marks) < FONT.xTop, ch);
    assert.ok(g.left < Math.min(...xs(marks)), ch);
  }
  // Ἄ: the breathing first and leftmost, the accent after it.
  const g = drawGreek("Ἄ");
  const n = (withGreek("Α") as PenGlyph).strokes.length;
  const [breathing, accent] = g.strokes.slice(n);
  assert.ok(Math.max(...xs([breathing])) < Math.min(...xs([accent])));
  // A small letter's breathing and accent stand side by side, on top.
  const small = drawGreek("ἄ");
  const m = (withGreek("α") as PenGlyph).strokes.length;
  const [b2, a2] = small.strokes.slice(m);
  assert.ok(Math.max(...xs([b2])) < Math.min(...xs([a2])));
  assert.ok(maxY([b2, a2]) < FONT.xTop);
});

test("a Greek capital's perispomeni stands on its breathing, before the letter", () => {
  for (const ch of ["Ἆ", "Ἇ", "Ἦ", "Ὧ"]) {
    const g = drawGreek(ch);
    const of = withGreek(ch.normalize("NFD")[0]) as PenGlyph;
    const n = of.strokes.length;
    const marks = g.strokes.slice(n);
    assert.equal(marks.length, 2, ch);
    const [breathing, tilde] = marks;
    // Above the breathing, not beside it.
    assert.ok(maxY([tilde]) < minY([breathing]), ch);
    const mid = (s: Point[][]) => (Math.min(...xs(s)) + Math.max(...xs(s))) / 2;
    assert.ok(Math.min(...xs([tilde])) <= Math.min(...xs([breathing])), ch);
    assert.ok(Math.max(...xs([tilde])) >= Math.max(...xs([breathing])), ch);
    // Both before the letter, the breathing at its top.
    assert.ok(Math.min(...xs(marks)) < Math.min(...xs(of.strokes)), ch);
    assert.ok(mid([breathing]) < mid(of.strokes), ch);
    assert.ok(g.left < Math.min(...xs(marks)), ch);
    assert.ok(minY([breathing]) >= FONT.capTop - 0.5, ch);
    assert.ok(inkDistance([tilde], of.strokes) >= MARK_CLEARANCE, ch);
    assert.ok(inkDistance([tilde], [breathing]) >= MARK_CLEARANCE, ch);
  }
});

test("Latvian: ķ ļ ņ ŗ take a comma below, ģ a turned comma above", () => {
  for (const [ch, of] of [
    ["ķ", "k"],
    ["ļ", "l"],
    ["ņ", "n"],
    ["ŗ", "r"],
    ["Ņ", "N"],
    ["Ģ", "G"],
    ["Ķ", "K"],
  ]) {
    const extra = added(ch, of);
    assert.equal(extra.length, 1, ch);
    assert.ok(minY(extra) >= FONT.baseline + PEN_UNITS - 1e-9, ch);
    const ink = xs(base(of).strokes);
    const mid = (Math.min(...xs(extra)) + Math.max(...xs(extra))) / 2;
    assert.ok(mid >= Math.min(...ink) - 1 && mid <= Math.max(...ink) + 1, ch);
  }
  const g = added("ģ", "g");
  assert.equal(g.length, 1);
  assert.ok(maxY(g) < FONT.xTop);
  // Its head is at the bottom: written from the tail down.
  assert.ok(g[0][0].y < g[0][g[0].length - 1].y);
  // ç keeps the cedilla hanging from the letter itself.
  assert.equal(minY(added("ç", "c")), maxY(base("c").strokes));
});

test("Vietnamese: a tone mark on a circumflex stands to its upper right", () => {
  for (const ch of ["ấ", "ầ", "ẩ", "Ấ"]) {
    const of = ch.normalize("NFD")[0];
    const [circ, tone] = added(ch, of);
    const circMid = (Math.min(...xs([circ])) + Math.max(...xs([circ]))) / 2;
    assert.ok(Math.min(...xs([tone])) > circMid, ch);
    // Beside it, not stacked a whole mark higher.
    assert.ok(maxY([tone]) > minY([circ]) - PEN_UNITS, ch);
  }
  // A tilde still goes on top of it.
  const [circ, tilde] = added("ẫ", "a");
  assert.ok(maxY([tilde]) < minY([circ]));
  // And ả takes its hook over the letter.
  assert.ok(maxY(added("ả", "a")) < FONT.xTop);
});
