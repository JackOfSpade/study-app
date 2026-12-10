import assert from "node:assert/strict";
import test from "node:test";
import { HAND, createHand } from "../src/hand/hand";
import { SIMPLEX } from "../src/hand/glyphs";
import { fullOutline, outlinePolygonAt } from "../src/hand/outline";
import type { HandStroke } from "../src/hand/stroke";
import { wipedCharacters, writeText, writingSize } from "../src/hand/write";

const hand = createHand("writer-under-test");
const HANDS = Array.from({ length: 12 }, (_, i) => createHand(`writer-${i}`));
const PX = 15;

/** How many strokes a glyph record draws (" R" lifts the pen). */
const strokesIn = (record: string) =>
  record
    .slice(2)
    .split(" R")
    .filter((part) => part.length > 0).length;
const recordFor = (ch: string) => SIMPLEX[ch.charCodeAt(0) - 32];

const firstT = (stroke: HandStroke) => stroke.points[0].t;
const lastT = (stroke: HandStroke) => stroke.points[stroke.points.length - 1].t;
const meanX = (stroke: HandStroke) =>
  stroke.points.reduce((sum, p) => sum + p.x, 0) / stroke.points.length;

/** The plan's strokes grouped by the letter that drew them (spaces draw none). */
function strokesByLetter(text: string, strokes: HandStroke[]): HandStroke[][] {
  const groups: HandStroke[][] = [];
  let at = 0;
  for (const ch of text) {
    if (ch === " ") continue;
    const n = strokesIn(recordFor(ch));
    groups.push(strokes.slice(at, at + n));
    at += n;
  }
  assert.equal(at, strokes.length, "every stroke belongs to a letter");
  return groups;
}

// ---------------------------------------------------------------------------
// The alphabet
// ---------------------------------------------------------------------------

test("the alphabet holds one record per printable ASCII character", () => {
  assert.equal(SIMPLEX.length, 95);
  assert.equal(SIMPLEX[0], "JZ", "space is edges only");
});

test("every glyph record decodes into sane pairs with left edge before right", () => {
  SIMPLEX.forEach((record, i) => {
    const label = `record for ${JSON.stringify(String.fromCharCode(i + 32))}`;
    assert.equal(record.length % 2, 0, `${label} has whole pairs`);
    const left = record.charCodeAt(0) - 82;
    const right = record.charCodeAt(1) - 82;
    assert.ok(left < right, `${label}: left ${left} < right ${right}`);
    for (let k = 2; k < record.length; k += 2) {
      if (record[k] === " " && record[k + 1] === "R") continue;
      const x = record.charCodeAt(k) - 82;
      const y = record.charCodeAt(k + 1) - 82;
      assert.ok(x >= left - 2 && x <= right + 2, `${label}: x ${x} in edges`);
      assert.ok(
        y >= HAND.write.top && y <= HAND.write.bottom,
        `${label}: y ${y} within the line's room`,
      );
    }
    if (i > 0) assert.ok(strokesIn(record) >= 1, `${label} draws something`);
  });
});

// ---------------------------------------------------------------------------
// writeText
// ---------------------------------------------------------------------------

test("the same text, hand and seed write the same strokes", () => {
  const a = writeText("Hello, world", hand, "seed-1", { px: PX });
  const b = writeText("Hello, world", hand, "seed-1", { px: PX });
  assert.deepEqual(a, b);
});

test("another seed or another hand writes it differently", () => {
  const a = writeText("Hello, world", hand, "seed-1", { px: PX });
  const otherSeed = writeText("Hello, world", hand, "seed-2", { px: PX });
  const otherHand = writeText(
    "Hello, world",
    createHand("someone-else"),
    "seed-1",
    {
      px: PX,
    },
  );
  assert.notDeepEqual(a.plan.strokes, otherSeed.plan.strokes);
  assert.notDeepEqual(a.plan.strokes, otherHand.plan.strokes);
  // Same text, same box whoever writes it.
  assert.equal(otherSeed.w, a.w);
  assert.equal(otherHand.h, a.h);
});

test("letters are written left to right, one after another", () => {
  const text = "Mathematics is fun";
  for (const h of HANDS) {
    const writing = writeText(text, h, "ltr", { px: PX });
    const letters = strokesByLetter(text, writing.plan.strokes);
    for (let i = 1; i < letters.length; i++) {
      const before = letters[i - 1];
      const now = letters[i];
      assert.ok(
        firstT(now[0]) > lastT(before[before.length - 1]),
        `letter ${i} starts after letter ${i - 1} ends`,
      );
      const xBefore =
        before.reduce((s, st) => s + meanX(st), 0) / before.length;
      const xNow = now.reduce((s, st) => s + meanX(st), 0) / now.length;
      assert.ok(xNow > xBefore, `letter ${i} sits right of letter ${i - 1}`);
    }
  }
});

test("timing: strokes in order with the pen up between, word gaps longer than letter gaps", () => {
  const text = "ab cd ef gh ij kl";
  const letterGaps: number[] = [];
  const wordGaps: number[] = [];
  for (const h of HANDS) {
    const writing = writeText(text, h, "timing", { px: PX });
    const strokes = writing.plan.strokes;
    for (const stroke of strokes) {
      assert.ok(lastT(stroke) > firstT(stroke), "a stroke takes time");
      for (let k = 1; k < stroke.points.length; k++)
        assert.ok(stroke.points[k].t >= stroke.points[k - 1].t);
    }
    for (let k = 1; k < strokes.length; k++)
      assert.ok(firstT(strokes[k]) > lastT(strokes[k - 1]), "the pen lifts");
    assert.ok(
      Math.abs(writing.plan.duration - lastT(strokes[strokes.length - 1])) < 1,
      "the plan ends when its last stroke does",
    );
    assert.ok(writing.duration >= writing.plan.duration);
    assert.ok(writing.duration > 0);

    const letters = strokesByLetter(text, strokes);
    // Letters run in pairs: a gap after an even index is inside a word.
    for (let i = 1; i < letters.length; i++) {
      const gap =
        firstT(letters[i][0]) -
        lastT(letters[i - 1][letters[i - 1].length - 1]);
      (i % 2 === 1 ? letterGaps : wordGaps).push(gap);
    }
  }
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  assert.ok(
    mean(wordGaps) > mean(letterGaps),
    `word gaps ${mean(wordGaps)} > letter gaps ${mean(letterGaps)}`,
  );
});

test("a slower hand writes the same text more slowly", () => {
  const slow = { ...hand, tempo: 1.4 };
  const fast = { ...hand, tempo: 0.8 };
  const a = writeText("slow and steady", slow, "tempo", { px: PX });
  const b = writeText("slow and steady", fast, "tempo", { px: PX });
  assert.ok(a.duration > b.duration);
});

test("the ink stays inside the writing's box, which is writingSize", () => {
  const texts = [
    "Hello, world",
    "(gjpqy) [brackets] {braces} |pipe|",
    "Qg_jy@$%&",
    "~`^\"'!?;:",
    "x = f(y) + g[z]",
    "WWWWWWWW mmmmmmm",
  ];
  for (const text of texts) {
    for (const [i, h] of HANDS.entries()) {
      for (const px of [10, 15, 24]) {
        const writing = writeText(text, h, `box-${i}`, { px });
        const size = writingSize(text, px);
        assert.equal(writing.w, size.w);
        assert.equal(writing.h, size.h);
        assert.ok(writing.baseline > 0 && writing.baseline < writing.h);
        for (const stroke of writing.plan.strokes)
          for (const p of stroke.points) {
            assert.ok(
              p.x >= 0 && p.x <= writing.w && p.y >= 0 && p.y <= writing.h,
              `${JSON.stringify(text)} at ${px}px by hand ${i}: (${p.x}, ${p.y}) in ${writing.w} x ${writing.h}`,
            );
          }
      }
    }
  }
});

test("characters with no letter are wiped in, in order, in their place", () => {
  // With no page to trace from (as here), what no table draws is wiped in.
  const text = "a 漢 b 한 c ক d 🙂 e";
  const writing = writeText(text, hand, "wipes", { px: PX });
  assert.deepEqual(
    writing.wipes.map((w) => w.text),
    ["漢", "한", "ক", "🙂"],
  );
  for (const wipe of writing.wipes) {
    assert.ok(wipe.to > wipe.from, "a wipe takes time");
    assert.ok(wipe.w > 0 && wipe.h > 0 && wipe.size > 0);
    assert.ok(wipe.x >= 0 && wipe.x + wipe.w <= writing.w + 1e-9);
  }
  for (let i = 1; i < writing.wipes.length; i++) {
    const a = writing.wipes[i - 1];
    const b = writing.wipes[i];
    assert.ok(b.from >= a.to, "wipes one after another");
    assert.ok(b.x > a.x, "wipes left to right");
  }
  // Each wipe sits between the letters either side of it, in time and place.
  const letters = strokesByLetter("abcde", writing.plan.strokes);
  writing.wipes.forEach((wipe, i) => {
    const before = letters[i];
    const after = letters[i + 1];
    assert.ok(wipe.from >= lastT(before[before.length - 1]));
    assert.ok(wipe.to <= firstT(after[0]));
    assert.ok(Math.max(...before.map(meanX)) < wipe.x + wipe.w);
    assert.ok(Math.min(...after.map(meanX)) > wipe.x);
  });
  assert.ok(writing.duration >= writing.wipes[writing.wipes.length - 1].to);
});

test("wipedCharacters lists each wiped character once, in first-seen order", () => {
  assert.deepEqual(wipedCharacters("漢 ক 漢 🙂 ক"), ["漢", "ক", "🙂"]);
  assert.deepEqual(wipedCharacters("plain ASCII text!"), []);
});

test("a line of only wiped characters still takes time and has no strokes", () => {
  const writing = writeText("漢ক", hand, "only-wipes", { px: PX });
  assert.equal(writing.plan.strokes.length, 0);
  assert.equal(writing.wipes.length, 2);
  assert.ok(writing.duration >= writing.wipes[1].to);
  assert.ok(writing.duration > 0);
});

test("typographic look-alikes are written as the ASCII they look like", () => {
  const cases: [string, string][] = [
    ["‘it’s’", "'it's'"],
    ["“quote”", '"quote"'],
    ["wait…", "wait..."],
    ["a b", "a b"],
    ["a\tb", "a b"],
    ["a\nb", "a b"],
  ];
  for (const [fancy, plain] of cases) {
    assert.deepEqual(wipedCharacters(fancy), [], `${JSON.stringify(fancy)}`);
    const a = writeText(fancy, hand, "look", { px: PX });
    const b = writeText(plain, hand, "look", { px: PX });
    assert.equal(a.wipes.length, 0);
    assert.deepEqual(a.plan.strokes, b.plan.strokes, JSON.stringify(fancy));
    assert.deepEqual(writingSize(fancy, PX), writingSize(plain, PX));
  }
});

test("dots are dabs of the pen with real ink", () => {
  for (const ch of ["i", ".", ":", "!", "j", ";"]) {
    for (const h of HANDS.slice(0, 4)) {
      const writing = writeText(ch, h, `dot-${ch}`, { px: PX });
      const strokes = writing.plan.strokes;
      assert.equal(strokes.length, strokesIn(recordFor(ch)));
      const dabs = strokes.filter((stroke) => {
        const xs = stroke.points.map((p) => p.x);
        const ys = stroke.points.map((p) => p.y);
        return (
          Math.max(...xs) - Math.min(...xs) < 1e-6 &&
          Math.max(...ys) - Math.min(...ys) < 1e-6
        );
      });
      const expected = ch === ":" ? 2 : 1;
      assert.equal(dabs.length, expected, `${ch} has ${expected} dab(s)`);
      for (const dab of dabs) {
        assert.ok(fullOutline(dab).length > 0, `${ch}: the dab is drawn`);
        const polygon = outlinePolygonAt(dab, Infinity);
        assert.ok(polygon.length >= 3);
        const xs = polygon.map(([x]) => x);
        const ys = polygon.map(([, y]) => y);
        assert.ok(Math.max(...xs) - Math.min(...xs) > 0.5, "the dab has width");
        assert.ok(
          Math.max(...ys) - Math.min(...ys) > 0.5,
          "the dab has height",
        );
      }
    }
  }
});

test("long writing is squeezed to fit the hand's longest time", () => {
  const text = "The quick brown fox jumps over the lazy dog. ".repeat(8);
  for (const h of HANDS) {
    const writing = writeText(text, h, "long", { px: PX });
    assert.ok(
      writing.duration <= HAND.write.maxMs * h.tempo + 50,
      `${writing.duration} <= ${HAND.write.maxMs * h.tempo}`,
    );
    // Still written in order, all of it.
    assert.equal(
      writing.plan.strokes.length,
      strokesByLetter(text, writing.plan.strokes).flat().length,
    );
  }
  // Short writing is not squeezed: it takes well under the limit.
  const short = writeText("hi", hand, "short", { px: PX });
  assert.ok(short.duration < (HAND.write.maxMs * hand.tempo) / 4);
});

test("empty or blank text writes nothing and takes no time", () => {
  for (const text of ["", " ", "   ", "\t\n", " "]) {
    const writing = writeText(text, hand, "blank", { px: PX });
    assert.equal(writing.plan.strokes.length, 0, JSON.stringify(text));
    assert.equal(writing.wipes.length, 0);
    assert.equal(writing.duration, 0);
    assert.equal(writing.plan.duration, 0);
  }
});

test("a bad font size falls back rather than writing nothing sane", () => {
  for (const px of [0, -3, Number.NaN]) {
    const writing = writeText("ok", hand, "px", { px });
    assert.ok(writing.plan.strokes.length > 0);
    for (const stroke of writing.plan.strokes)
      for (const p of stroke.points)
        assert.ok(
          Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t),
        );
  }
});

test("a given stroke width is used; otherwise it follows the font size", () => {
  const given = writeText("ab", hand, "w", { px: PX, strokeWidth: 3.3 });
  assert.ok(given.plan.strokes.every((s) => s.width === 3.3));
  const small = writeText("ab", hand, "w", { px: 10 });
  const large = writeText("ab", hand, "w", { px: 40 });
  assert.ok(large.plan.strokes[0].width > small.plan.strokes[0].width);
});

test("each hand has its own slant, the same every time", () => {
  assert.equal(createHand("writer-0").writeSlant, HANDS[0].writeSlant);
  const slants = new Set(HANDS.map((h) => h.writeSlant));
  assert.ok(slants.size > HANDS.length / 2, "hands slant differently");
  const [low, high] = HAND.write.slantDegrees;
  for (const h of HANDS) {
    const degrees = (h.writeSlant * 180) / Math.PI;
    assert.ok(degrees >= low && degrees <= high);
  }
});

test("a right-slanting hand leans an upright stroke to the right", () => {
  // "|" is one vertical stroke from top to bottom: its top moves right with
  // the slant (a shear about the baseline).
  const lean = (slantDegrees: number) => {
    const h = { ...hand, writeSlant: (slantDegrees * Math.PI) / 180 };
    const shifts = Array.from({ length: 20 }, (_, i) => {
      const [stroke] = writeText("|", h, `slant-${i}`, { px: 40 }).plan.strokes;
      const top = stroke.points.reduce((a, p) => (p.y < a.y ? p : a));
      const foot = stroke.points.reduce((a, p) => (p.y > a.y ? p : a));
      return top.x - foot.x;
    });
    return shifts.reduce((a, b) => a + b, 0) / shifts.length;
  };
  assert.ok(lean(8) > lean(-1.5) + 1);
  assert.ok(lean(8) > 0);
});

test("an i or j is dotted after its stem", () => {
  for (const ch of ["i", "j"]) {
    const strokes = writeText(ch, hand, `dot-last-${ch}`, { px: PX }).plan
      .strokes;
    const last = strokes[strokes.length - 1];
    const xs = last.points.map((p) => p.x);
    assert.ok(Math.max(...xs) - Math.min(...xs) < 1e-6, `${ch}: dab last`);
    assert.ok(strokes[0].points.length > 1, `${ch}: stem first`);
  }
});

test("a letter with its accents is one character, written with the accent on it", () => {
  // x + combining macron: one character to a reader, the macron written
  // after the x.
  assert.deepEqual(wipedCharacters("x\u0304 = mean"), []);
  const plain = writeText("x", hand, "macron", { px: PX });
  const writing = writeText("x\u0304", hand, "macron", { px: PX });
  assert.equal(writing.wipes.length, 0);
  assert.equal(writing.plan.strokes.length, plain.plan.strokes.length + 1);
  const macron = writing.plan.strokes[writing.plan.strokes.length - 1];
  const top = Math.min(
    ...writing.plan.strokes
      .slice(0, -1)
      .flatMap((s) => s.points.map((p) => p.y)),
  );
  assert.ok(Math.max(...macron.points.map((p) => p.y)) < top);
  // An emoji with its modifier, and a flag, are each one character.
  assert.deepEqual(wipedCharacters("\u{1F44D}\u{1F3FD}"), [
    "\u{1F44D}\u{1F3FD}",
  ]);
  assert.deepEqual(wipedCharacters("\u{1F1FA}\u{1F1F8}"), [
    "\u{1F1FA}\u{1F1F8}",
  ]);
  // A symbol with the emoji variation selector is the symbol, drawn.
  assert.deepEqual(wipedCharacters("\u2714\uFE0F"), []);
});

test("characters that show nothing take no room", () => {
  for (const ch of ["\u200B", "\u200D", "\u00AD", "\u2060", "\u200E"]) {
    assert.deepEqual(wipedCharacters(`ab${ch}c`), [], JSON.stringify(ch));
    assert.equal(writingSize(`ab${ch}c`, PX).w, writingSize("abc", PX).w);
  }
  // A lone accent with no letter before it shows nothing either.
  assert.deepEqual(wipedCharacters("\u0304abc"), []);
});

test("wide scripts and emoji wiped in get a whole em, other wiped characters less", () => {
  const room = (text: string) =>
    writingSize(`a${text}b`, PX).w - writingSize("ab", PX).w;
  for (const ch of ["漢", "한", "🙂", "\u{1F1FA}\u{1F1F8}"])
    assert.ok(Math.abs(room(ch) - PX) < 1e-6, ch);
  assert.ok(room("ক") < PX * 0.7);
});

test("Greek, Cyrillic, symbols and accented letters are written with the pen", () => {
  const text = "a→b x≤y \u2714\uFE0F ∑x² ½ ℝ f′ é ñ ß λΩ Жизнь ¿";
  assert.deepEqual(wipedCharacters(text), []);
  const writing = writeText(text, hand, "beyond", { px: PX });
  assert.equal(writing.wipes.length, 0);
  assert.ok(writing.plan.strokes.length > 40);
  // An arrow's shaft comes first, left to right.
  const arrow = writeText("→", hand, "arrow", { px: PX }).plan.strokes[0];
  assert.ok(arrow.points[arrow.points.length - 1].x > arrow.points[0].x + 5);
  // A prime is its own mark, not the apostrophe.
  const prime = writeText("′", hand, "prime", { px: PX }).plan.strokes;
  const apostrophe = writeText("'", hand, "prime", { px: PX }).plan.strokes;
  assert.notDeepEqual(
    prime.map((s) => s.points.map((p) => [p.x, p.y])),
    apostrophe.map((s) => s.points.map((p) => [p.x, p.y])),
  );
  // An inverted question mark keeps the order it was drawn in: only the
  // alphabet's own records move their dots last.
  const inverted = writeText("¿", hand, "inverted", { px: PX }).plan.strokes;
  const isDab = (s: HandStroke) =>
    Math.max(...s.points.map((p) => p.x)) -
      Math.min(...s.points.map((p) => p.x)) <
      1e-6 &&
    Math.max(...s.points.map((p) => p.y)) -
      Math.min(...s.points.map((p) => p.y)) <
      1e-6;
  assert.ok(isDab(inverted[0]), "¿ is dotted first");
});

test("the box grows for a character reaching past the alphabet, and only then", () => {
  // The alphabet's own tallest letters fit the usual box.
  assert.equal(writingSize("|[]{}", PX).h, writingSize("ab", PX).h);
  // An accent on a capital reaches higher: the box grows, and the ink stays
  // inside it.
  const tall = "ÅÉ ǛĶ ģ";
  const size = writingSize(tall, PX);
  assert.ok(size.h > writingSize("AE", PX).h);
  for (const h of HANDS) {
    const writing = writeText(tall, h, "tall", { px: PX });
    assert.equal(writing.h, size.h);
    for (const stroke of writing.plan.strokes)
      for (const p of stroke.points)
        assert.ok(p.y >= 0 && p.y <= size.h, `${p.y}`);
  }
});
