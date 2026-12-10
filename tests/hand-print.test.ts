import assert from "node:assert/strict";
import test from "node:test";
import { HAND, createHand } from "../src/hand/hand";
import { outlinePolygonAt } from "../src/hand/outline";
import { FONT } from "../src/hand/pen-glyph";
import type { PenGlyph } from "../src/hand/pen-glyph";
import { REDRAWN, printGlyph } from "../src/hand/print";
import type { HandStroke } from "../src/hand/stroke";
import { writeText, writingPenWidth, writingSize } from "../src/hand/write";

const W = HAND.write;
const HANDS = Array.from({ length: 6 }, (_, i) => createHand(`print-${i}`));

const inkX = (g: PenGlyph) => {
  const xs = g.strokes.flat().map((p) => p.x);
  return { low: Math.min(...xs), high: Math.max(...xs) };
};
const glyph = (ch: string) => {
  const g = printGlyph(ch);
  assert.ok(g, ch);
  return g;
};

test("handwriting is written larger than the page's text, with a heavier, even pen", () => {
  // A small letter is 0.55 to 0.62 of the font size tall (typed text's is
  // about 0.52), a capital under the font size.
  const xHeight = (FONT.baseline - FONT.xTop) / W.unitsPerPx;
  const cap = (FONT.baseline - FONT.capTop) / W.unitsPerPx;
  assert.ok(xHeight >= 0.55 && xHeight <= 0.62, `${xHeight}`);
  assert.ok(cap < 0.95, `${cap}`);
  // The pen is about a fifth of a small letter's height, never a hairline.
  for (const px of [12, 14, 15, 16, 22]) {
    const ratio = writingPenWidth(px) / (xHeight * px);
    assert.ok(ratio >= 0.18 && ratio <= 0.3, `${px}px: ${ratio}`);
    assert.ok(writingPenWidth(px) >= W.penWidthMin);
  }
  assert.ok(W.thinning < HAND.pen.thinning);
});

test("every letter and digit is set in its ink and the same small margin each side", () => {
  for (const ch of "abcdefghijkmnopqstuvwxyzABCDEFGHJKMNOQSUWXZ023456789") {
    const g = glyph(ch);
    const { low, high } = inkX(g);
    // The room reaches the bearing past the ink, less any pull for an open
    // side, which is never more than half the bearing.
    for (const edge of [low - g.left, g.right - high]) {
      assert.ok(edge <= W.bearing + 1e-9, `${ch}: ${edge}`);
      assert.ok(edge >= W.bearing / 2 - 1e-9, `${ch}: ${edge}`);
    }
  }
});

test("a letter with an open side is set closer on that side", () => {
  // An r's arm, an f's hook, an L's foot and a T's bar reach out at one
  // height only.
  for (const [ch, side] of [
    ["r", "right"],
    ["f", "right"],
    ["L", "right"],
    ["T", "left"],
    ["T", "right"],
  ] as const) {
    const g = glyph(ch);
    const { low, high } = inkX(g);
    const margin = side === "right" ? g.right - high : low - g.left;
    assert.ok(margin < W.bearing - 0.5, `${ch} ${side}: ${margin}`);
  }
  // An upright side keeps the whole bearing.
  const n = glyph("n");
  assert.ok(Math.abs(inkX(n).low - n.left - W.bearing) < 1e-9);
});

test("letters and digits are narrower than the font draws them, other signs are not", () => {
  // The font's o is 13 units across, a little less than its height.
  const o = inkX(glyph("o"));
  assert.ok(Math.abs(o.high - o.low - 13 * W.condense) < 1e-9);
  const slash = inkX(glyph("/"));
  assert.ok(slash.high - slash.low > 13);
});

test("a word space is plainly wider than the gap between two letters", () => {
  const n = glyph("n");
  const letterGap = inkX(n).low - n.left + (n.right - inkX(n).high);
  const space = glyph(" ");
  assert.equal(space.strokes.length, 0);
  assert.ok(space.right - space.left + letterGap >= 2.5 * letterGap);
  // And on the page: "n n" is wider than "nn" by the space.
  const px = 15;
  const gap = writingSize("n n", px).w - writingSize("nn", px).w;
  assert.ok(Math.abs(gap - (W.space * px) / W.unitsPerPx) < 1e-9);
});

test("the redrawn letters read apart from their look-alikes", () => {
  // a: a bowl and a separate stem standing at its right, with a foot.
  const a = glyph("a");
  assert.equal(a.strokes.length, 2);
  const [bowl, stem] = a.strokes;
  const bowlRight = Math.max(...bowl.map((p) => p.x));
  assert.ok(Math.min(...stem.map((p) => p.x)) >= bowlRight - 1e-9);
  assert.ok(Math.min(...stem.map((p) => p.y)) <= FONT.xTop);
  // l ends in a foot to the right; I has its bars; | stays a plain line.
  const l = glyph("l").strokes[0];
  assert.ok(l[l.length - 1].x > l[0].x + 2);
  assert.equal(glyph("I").strokes.length, 3);
  assert.equal(glyph("|").strokes.length, 1);
  // Signs written between numbers are about a small letter wide, not a
  // capital's 18 units.
  for (const ch of "+-=<>*") {
    const { low, high } = inkX(glyph(ch));
    assert.ok(high - low <= 12.5, `${ch}: ${high - low}`);
    assert.ok(REDRAWN[ch], ch);
  }
  // Every redrawn character stays inside the line's room.
  for (const [ch, strokes] of Object.entries(REDRAWN))
    for (const stroke of strokes)
      for (const [, y] of stroke)
        assert.ok(y >= W.top && y <= W.bottom, `${ch}: ${y}`);
});

test("dashes and the minus sign are level strokes of their own widths", () => {
  const width = (ch: string) => {
    const g = glyph(ch);
    assert.equal(g.strokes.length, 1, ch);
    const ys = g.strokes[0].map((p) => p.y);
    assert.equal(Math.min(...ys), Math.max(...ys), ch);
    return inkX(g).high - inkX(g).low;
  };
  const hyphen = width("-");
  const en = width("\u2013");
  const em = width("\u2014");
  assert.ok(hyphen < en && en < em, `${hyphen} ${en} ${em}`);
  // A minus is as wide as the plus sign's bar.
  const plus = glyph("+").strokes[1];
  assert.equal(width("\u2212"), plus[1].x - plus[0].x);
  // Written with the pen, not wiped in.
  const writing = writeText("a\u2013b \u2014 x\u2212y", HANDS[0], "dash", {
    px: 15,
  });
  assert.equal(writing.wipes.length, 0);
});

test("only printable ASCII is printed; other characters are left to their own sources", () => {
  assert.equal(printGlyph("é"), undefined);
  assert.equal(printGlyph("λ"), undefined);
  assert.equal(printGlyph("ab"), undefined);
  assert.equal(printGlyph("\u007f"), undefined);
});

test("the writing pen ends its strokes round, not in a hairline", () => {
  const stroke = (tip?: "round"): HandStroke => ({
    points: Array.from({ length: 31 }, (_, i) => ({
      x: i,
      y: 0,
      t: i * 8,
      pressure: 0.5,
    })),
    width: 2,
    style: "pen",
    ...(tip ? { tip } : {}),
  });
  // How thick the ink is a little before the stroke's end.
  const nearEnd = (s: HandStroke) => {
    const polygon = outlinePolygonAt(s, Infinity);
    const ys = polygon.filter(([x]) => x >= 27 && x <= 30).map(([, y]) => y);
    return Math.max(...ys) - Math.min(...ys);
  };
  assert.ok(nearEnd(stroke("round")) > 1.8, `${nearEnd(stroke("round"))}`);
  assert.ok(nearEnd(stroke("round")) > nearEnd(stroke()) + 0.3);
  // Handwriting asks for it on every stroke.
  const writing = writeText("abc", HANDS[0], "tip", { px: 15 });
  assert.ok(writing.plan.strokes.every((s) => s.tip === "round"));
});

test("a short note is written at a teacher's pace: about 3 to 4 letters a second", () => {
  for (const text of [
    "call",
    "next",
    "a running sum",
    "and another",
    "base case",
  ]) {
    let ms = 0;
    for (const h of HANDS) ms += writeText(text, h, text, { px: 15 }).duration;
    ms /= HANDS.length;
    const rate = text.replace(/\s/g, "").length / (ms / 1000);
    assert.ok(rate >= 2.8 && rate <= 4.2, `${text}: ${rate.toFixed(2)}/s`);
  }
});

test("a letter of one line takes a hand as long as any letter: short words keep the pace", () => {
  // 'l' and 'c' are each one quick line; written bare they came at over five
  // letters a second. Each letter's strokes take at least `letterMinMs`.
  for (const h of HANDS) {
    const least =
      HAND.write.letterMinMs * h.tempo * (1 - HAND.time.durationSpread);
    const written = writeText("l", h, "one-line", { px: 15 });
    assert.ok(written.duration >= least - 1, `${written.duration} < ${least}`);
  }
  // A word of one-line letters is no faster than a word of many-line ones.
  const rate = (text: string) => {
    let ms = 0;
    for (const h of HANDS) ms += writeText(text, h, text, { px: 15 }).duration;
    return text.length / (ms / HANDS.length / 1000);
  };
  assert.ok(rate("call") <= 4.2, `call: ${rate("call").toFixed(2)}/s`);
  assert.ok(rate("call") - rate("next") < 0.6);
});

test("the gaps between letters stay even: neighbours never touch or drift apart", () => {
  // Two n's side by side: the white between their stems is the gap, every
  // time, within the breathing the spacing is allowed.
  const px = 30;
  const u = px / W.unitsPerPx;
  const n = glyph("n");
  const nominal = (inkX(n).low - n.left + (n.right - inkX(n).high)) * u;
  for (const h of HANDS) {
    const writing = writeText("nnnnnn", h, "even", { px });
    // Each n is two strokes (stem, then arch and stem).
    const letters: number[][] = [];
    writing.plan.strokes.forEach((s, k) => {
      const at = Math.floor(k / 2);
      (letters[at] ??= []).push(...s.points.map((p) => p.x));
    });
    for (let k = 1; k < letters.length; k++) {
      const gap = Math.min(...letters[k]) - Math.max(...letters[k - 1]);
      assert.ok(gap > writing.plan.strokes[0].width, `${gap}`);
      assert.ok(
        Math.abs(gap - nominal) < nominal * 0.45,
        `${gap} ~ ${nominal}`,
      );
    }
  }
});
