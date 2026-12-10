import assert from "node:assert/strict";
import test from "node:test";
import { SIMPLEX } from "../src/hand/glyphs";
import { recordGlyph } from "../src/hand/pen-glyph";
import type { PenGlyph } from "../src/hand/pen-glyph";
import { extraRecord } from "../src/hand/glyphs-extra";
import { createHand } from "../src/hand/hand";
import type { HandStroke } from "../src/hand/stroke";
import { SYMBOLS, symbolGlyph } from "../src/hand/symbols";
import { wipedCharacters, writeText } from "../src/hand/write";

/** Every symbol the tutor's hand must draw itself. */
const REQUIRED = [
  ..."←→↑↓↔↕⇐⇒⇔↦≤≥≠≈≡±∓×÷·•°√∞∑∏∫∂∇∈∉⊂⊃⊆⊇∪∩∅∀∃¬∧∨⊕∝∠⊥∥′″≪≫⌊⌋⌈⌉⟨⟩",
  ..."✓✗✔✘★☆©®™€£¥¢§¶†‡‰¿¡«»‹›",
  ..."⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉½¼¾ℕℤℚℝℂ∴∵⋯⋮",
  ..."⋅∘∗∼≃≅⟶⟵⟷⟹⟸⟺∆‖✕✖⊗∖∣∄⊄",
];

const glyphOf = (ch: string): PenGlyph => {
  const g = symbolGlyph(ch);
  assert.ok(g, `${ch} has a glyph`);
  return g;
};
const letter = (ch: string) => recordGlyph(SIMPLEX[ch.charCodeAt(0) - 32]);
const ys = (g: PenGlyph) => g.strokes.flat().map((p) => p.y);
const xs = (g: PenGlyph) => g.strokes.flat().map((p) => p.x);
const first = (s: readonly { x: number; y: number }[]) => s[0];
const last = (s: readonly { x: number; y: number }[]) => s[s.length - 1];

test("every required symbol resolves, and SYMBOLS lists it", () => {
  for (const ch of REQUIRED) {
    glyphOf(ch);
    assert.ok(SYMBOLS.includes(ch), `${ch} is in SYMBOLS`);
  }
});

test("every symbol's strokes are finite, within the line's room, and it advances", () => {
  for (const ch of SYMBOLS) {
    const g = glyphOf(ch);
    assert.ok(g.right - g.left > 0, `${ch} advances`);
    assert.ok(g.strokes.length > 0, `${ch} draws something`);
    for (const stroke of g.strokes) {
      assert.ok(stroke.length > 0, `${ch}: no empty stroke`);
      for (const p of stroke) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${ch} finite`);
        assert.ok(p.y >= -16 && p.y <= 20, `${ch}: y ${p.y} within -16..20`);
        assert.ok(
          p.x >= g.left - 2 && p.x <= g.right + 2,
          `${ch}: x ${p.x} within its edges ${g.left}..${g.right}`,
        );
      }
    }
  }
});

test("strokes are sampled densely enough for the pen to follow curves", () => {
  for (const ch of SYMBOLS) {
    // Symbols built from the alphabet keep its own sparse points.
    const g = glyphOf(ch);
    for (const stroke of g.strokes)
      for (let i = 1; i < stroke.length; i++) {
        const d = Math.hypot(
          stroke[i].x - stroke[i - 1].x,
          stroke[i].y - stroke[i - 1].y,
        );
        assert.ok(d <= 32, `${ch}: step ${d.toFixed(2)} is a sane length`);
      }
  }
  for (const ch of "→∞∫√≈⊂∪") {
    for (const stroke of glyphOf(ch).strokes)
      for (let i = 1; i < stroke.length; i++)
        assert.ok(
          Math.hypot(
            stroke[i].x - stroke[i - 1].x,
            stroke[i].y - stroke[i - 1].y,
          ) <= 1.5,
          `${ch} is sampled about every unit`,
        );
  }
});

test("the right arrow: shaft first, left to right, then the head in one stroke", () => {
  const g = glyphOf("→");
  assert.equal(g.strokes.length, 2);
  const [shaft, head] = g.strokes;
  assert.ok(first(shaft).x < last(shaft).x, "shaft goes left to right");
  assert.ok(
    shaft.every((p) => Math.abs(p.y) < 1e-9),
    "shaft on the math axis",
  );
  const tip = head.reduce((a, b) => (b.x > a.x ? b : a));
  assert.ok(
    Math.abs(tip.x - last(shaft).x) < 1e-9,
    "head's point at the shaft's end",
  );
  assert.ok(
    first(head).y < 0 && last(head).y > 0,
    "upper barb, tip, lower barb",
  );
});

test("the left and vertical arrows draw the shaft toward the point", () => {
  const [left] = glyphOf("←").strokes;
  assert.ok(first(left).x > last(left).x);
  const [up] = glyphOf("↑").strokes;
  assert.ok(first(up).y > last(up).y);
  const [down] = glyphOf("↓").strokes;
  assert.ok(first(down).y < last(down).y);
  assert.equal(glyphOf("↔").strokes.length, 3);
  assert.equal(glyphOf("⇒").strokes.length, 3, "two shafts, one head");
  assert.equal(glyphOf("⇔").strokes.length, 4);
  assert.equal(glyphOf("↦").strokes.length, 3, "bar, shaft, head");
});

test("less-or-equal: the angle, then the bar below it", () => {
  const g = glyphOf("≤");
  assert.equal(g.strokes.length, 2);
  const [angle, bar] = g.strokes;
  const vertex = angle.reduce((a, b) => (b.x < a.x ? b : a));
  assert.ok(
    first(angle).x > vertex.x && last(angle).x > vertex.x,
    "opens right",
  );
  assert.ok(
    Math.min(...bar.map((p) => p.y)) > Math.max(...angle.map((p) => p.y)),
  );
  const ge = glyphOf("≥").strokes[0];
  const gv = ge.reduce((a, b) => (b.x > a.x ? b : a));
  assert.ok(first(ge).x < gv.x, "greater-or-equal opens left");
});

test("one-stroke symbols: infinity, square root, sum, integral, nabla", () => {
  for (const ch of "∞√∑∫∇∂∝¬∠∧∨∪∩⊂⊃")
    assert.equal(glyphOf(ch).strokes.length, 1, ch);
  const inf = glyphOf("∞").strokes[0];
  assert.ok(
    Math.hypot(first(inf).x - last(inf).x, first(inf).y - last(inf).y) < 0.5,
    "infinity closes on itself",
  );
  const root = glyphOf("√").strokes[0];
  assert.ok(first(root).x < last(root).x, "square root written left to right");
  assert.ok(Math.min(...root.map((p) => p.y)) <= -12, "reaches over a capital");
});

test("times is two crossing strokes; divide is a bar and two dots", () => {
  assert.equal(glyphOf("×").strokes.length, 2);
  const div = glyphOf("÷").strokes;
  assert.equal(div.length, 3);
  assert.ok(div[0].length > 5, "the bar first");
});

test("operators sit on the math axis, as the alphabet's own + and = do", () => {
  const plusMid = (() => {
    const y = ys(letter("+"));
    return (Math.min(...y) + Math.max(...y)) / 2;
  })();
  for (const ch of "→←↔⇒≤≥≠≈≡±×÷∞∝∼≃≅∗∘⊗⟶⟹✕") {
    const y = ys(glyphOf(ch));
    const mid = (Math.min(...y) + Math.max(...y)) / 2;
    assert.ok(Math.abs(mid - plusMid) <= 2.5, `${ch} centred at ${mid}`);
  }
});

test("arrows are about x-height tall and as wide as an operator", () => {
  for (const ch of "→←↔⇒⇐⇔↦") {
    const y = ys(glyphOf(ch));
    const h = Math.max(...y) - Math.min(...y);
    assert.ok(h >= 7 && h <= 14, `${ch} height ${h}`);
    const x = xs(glyphOf(ch));
    assert.ok(Math.max(...x) - Math.min(...x) >= 16, `${ch} is long`);
  }
});

test("superscripts are small and high, subscripts small and low", () => {
  const two = letter("2");
  const h2 = Math.max(...ys(two)) - Math.min(...ys(two));
  for (const ch of "⁰¹²³⁴⁵⁶⁷⁸⁹") {
    const y = ys(glyphOf(ch));
    assert.ok(Math.max(...y) - Math.min(...y) < h2 * 0.7, `${ch} is small`);
    assert.ok(Math.max(...y) < 0, `${ch} sits above the middle of the line`);
    assert.ok(Math.min(...y) >= -16, `${ch} stays within the line's room`);
    const g = glyphOf(ch);
    assert.ok(g.right - g.left < two.right - two.left, `${ch} is narrow`);
  }
  for (const ch of "₀₁₂₃₄₅₆₇₈₉") {
    const y = ys(glyphOf(ch));
    assert.ok(Math.max(...y) > 9, `${ch} hangs below the baseline`);
    assert.ok(Math.min(...y) > -5, `${ch} stays below the x-height`);
  }
  // The superscript is the alphabet's digit, written small.
  assert.equal(glyphOf("²").strokes.length, two.strokes.length);
});

test("double-struck letters are the letter plus one stroke", () => {
  for (const [ds, base] of [
    ["ℕ", "N"],
    ["ℤ", "Z"],
    ["ℚ", "Q"],
    ["ℝ", "R"],
    ["ℂ", "C"],
  ]) {
    const g = glyphOf(ds);
    const b = letter(base);
    assert.equal(g.strokes.length, b.strokes.length + 1, ds);
    assert.deepEqual(g.strokes.slice(0, b.strokes.length), b.strokes, ds);
  }
});

test("long arrows are the short ones with a longer shaft", () => {
  for (const [long, short] of [
    ["⟶", "→"],
    ["⟵", "←"],
    ["⟷", "↔"],
    ["⟹", "⇒"],
    ["⟸", "⇐"],
    ["⟺", "⇔"],
  ]) {
    const l = glyphOf(long);
    const s = glyphOf(short);
    assert.equal(l.strokes.length, s.strokes.length, long);
    const width = (g: PenGlyph) => Math.max(...xs(g)) - Math.min(...xs(g));
    assert.ok(width(l) >= width(s) + 8, `${long} is longer than ${short}`);
    const [shaft] = l.strokes;
    assert.equal(
      Math.sign(last(shaft).x - first(shaft).x),
      Math.sign(last(s.strokes[0]).x - first(s.strokes[0]).x),
      `${long}'s shaft goes the same way`,
    );
  }
});

test("lookalike symbols share their twin's strokes", () => {
  assert.deepEqual(glyphOf("⋅"), glyphOf("·"));
  assert.deepEqual(glyphOf("‖"), glyphOf("∥"));
  assert.deepEqual(glyphOf("✕"), glyphOf("×"));
  assert.deepEqual(glyphOf("∆"), recordGlyph(extraRecord("Δ") as string));
});

test("the doubled stroke of ℤ runs the whole height beside the diagonal", () => {
  const extra = glyphOf("ℤ").strokes[3];
  const y = extra.map((p) => p.y);
  assert.ok(Math.min(...y) <= -12 + 1e-9 && Math.max(...y) >= 9 - 1e-9);
});

test("inverted marks write the dot first, then the stroke from the top down", () => {
  for (const ch of "¡¿") {
    const [point, stroke] = glyphOf(ch).strokes;
    const py = Math.max(...point.map((p) => p.y));
    assert.ok(
      py < Math.min(...stroke.map((p) => p.y)) + 1e-9,
      `${ch} dot above`,
    );
    assert.ok(first(stroke).y < last(stroke).y, `${ch} stroke goes down`);
    assert.ok(
      Math.max(...stroke.map((p) => p.y)) > 9,
      `${ch} hangs below the baseline`,
    );
  }
});

test("a variation selector after a symbol gives the same glyph", () => {
  assert.deepEqual(symbolGlyph("✔️"), symbolGlyph("✔"));
  assert.deepEqual(symbolGlyph("✔︎"), symbolGlyph("✔"));
  assert.deepEqual(symbolGlyph("★️"), symbolGlyph("★"));
  assert.deepEqual(symbolGlyph("↔️"), symbolGlyph("↔"));
});

test("characters that are not symbols here are left to the next source", () => {
  for (const ch of ["a", "A", " ", "é", "α", "中", "😀", "…", "", "→→"])
    assert.equal(symbolGlyph(ch), undefined, JSON.stringify(ch));
});

test("the same symbol gives the same strokes every time", () => {
  assert.deepEqual(symbolGlyph("∑"), symbolGlyph("∑"));
  assert.equal(symbolGlyph("∑"), symbolGlyph("∑"), "made once");
});

// ---------------------------------------------------------------------------
// Through the writing itself
// ---------------------------------------------------------------------------

const hand = createHand("symbol-writer");
const meanY = (stroke: HandStroke) =>
  stroke.points.reduce((sum, p) => sum + p.y, 0) / stroke.points.length;

test("a line of symbols is pen-written, with nothing wiped in", () => {
  const lines = [
    "a→b x≤y ✔️ ∑x² ½ ℝ f′(x) f″",
    "2⋅3 g∘f a∗b x∼y A≅B A≃B",
    "x⟶0 A⟹B ⟵ ⟷ ⟸ ⟺ ∆x ‖v‖ ✕ ✖ ⊗ a∣b A∖B ∄ ⊄",
    "∀ε∃δ ∈ ∉ ⊂ ⊆ ∪ ∩ ∅ ¬ ∧ ∨ ⊕ ∞ ∫ ∂ ∇ ≠ ≈ ≡ ± × ÷ √",
    "¿Qué? ¡Sí! «» ‹› © ® ™ € £ ¥ ¢ § ¶ † ‡ ‰ ★ ☆ ✓ ✗ ✘ ° • ⋯ ⋮ ∴ ∵",
  ];
  for (const text of lines) {
    assert.deepEqual(wipedCharacters(text), [], text);
    const writing = writeText(text, hand, text, { px: 30 });
    assert.equal(writing.wipes.length, 0, text);
    assert.ok(writing.plan.strokes.length > 0, text);
  }
  for (const ch of SYMBOLS)
    assert.deepEqual(wipedCharacters(ch), [], `${ch} is not wiped`);
});

test("the right arrow is written shaft first, then its head", () => {
  const [shaft, head] = writeText("→", hand, "arrow", { px: 30 }).plan.strokes;
  assert.ok(
    shaft.points[0].x < shaft.points[shaft.points.length - 1].x,
    "the shaft goes toward the point",
  );
  assert.ok(head.points[0].t >= shaft.points[shaft.points.length - 1].t);
});

test("a prime is its own slanted stroke, not the upright apostrophe", () => {
  const prime = writeText("′", hand, "p", { px: 30 }).plan.strokes;
  assert.equal(prime.length, 1);
  const [a, b] = [prime[0].points[0], prime[0].points.at(-1)!];
  assert.ok(a.x - b.x > 1, "slants down to the left");
  const apostrophe = writeText("'", hand, "p", { px: 30 }).plan.strokes[0];
  assert.notDeepEqual(
    prime[0].points.map((p) => [p.x, p.y]),
    apostrophe.points.map((p) => [p.x, p.y]),
  );
});

test("inverted marks are written dot first on the board too", () => {
  for (const ch of "¡¿") {
    const strokes = writeText(ch, hand, ch, { px: 40 }).plan.strokes;
    assert.equal(strokes.length, 2, ch);
    const [dot, stroke] = strokes;
    assert.ok(
      meanY(dot) < meanY(stroke),
      `${ch}: the dot, on top, comes first`,
    );
    assert.ok(
      stroke.points[0].y < stroke.points[stroke.points.length - 1].y,
      `${ch}: the stroke goes down`,
    );
  }
});

test("the divides and norm bars run as tall as | so they never read as l", () => {
  const bar = letter("|");
  const l = letter("l");
  for (const ch of ["∣", "∥", "‖"]) {
    const g = glyphOf(ch);
    assert.ok(Math.min(...ys(g)) <= Math.min(...ys(bar)) + 0.5, `${ch} top`);
    assert.ok(Math.max(...ys(g)) >= Math.max(...ys(bar)) - 0.5, `${ch} foot`);
    assert.ok(Math.min(...ys(g)) < Math.min(...ys(l)), `${ch} above l`);
    assert.ok(Math.max(...ys(g)) > Math.max(...ys(l)), `${ch} below l`);
  }
});
