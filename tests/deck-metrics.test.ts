import assert from "node:assert/strict";
import test from "node:test";
import {
  FIGURE_KINDS,
  MS_PER_WORD,
  codeSteps,
  deckMetrics,
  deckOf,
  flags,
  formatSummary,
  newCodeChars,
  rowsFromText,
  scriptParts,
  summarize,
// @ts-expect-error Direct .mjs test.
} from "../scripts/ai-capture/deck-metrics.mjs"; // prettier-ignore

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const say = (count: number) => Array(count).fill("word").join(" ");
const code = (language: string, text: string, extra: J = {}): J => ({
  kind: "code",
  language,
  code: text,
  ...extra,
});
const check = { kind: "short", prompt: "Why?", answer: "Because." };

/** A deck that breaks no rule: three slides after the title, two checks. */
function goodDeck(): J {
  return {
    v: 1,
    title: "Good",
    summary: "",
    minutes: 5,
    methods: ["worked-example"],
    slides: [
      { id: "intro", title: "Intro", blocks: [], script: say(40) },
      {
        id: "a",
        title: "A",
        method: "worked-example",
        blocks: [
          code("python", "def f(x):\n    return x + 1"),
          { kind: "callout", tone: "key-idea", text: "short label" },
        ],
        // 27 characters of code at 0.5 words a character is about 13 words.
        script: `${say(5)} [[show 0]] ${say(14)} [[show 1]] ${say(3)}`,
        check,
      },
      {
        id: "b",
        title: "B",
        method: "write-it",
        blocks: [{ kind: "table", columns: ["a"], rows: [["b"]] }],
        script: `[[show 0]] ${say(30)}`,
        check,
      },
      { id: "end", title: "End", blocks: [], script: say(30) },
    ],
  };
}

test("scriptParts counts the words before and after each mark", () => {
  assert.deepEqual(
    scriptParts("one two [[show 0]] three [[show 1]] four five six"),
    [
      { show: undefined, words: 2 },
      { show: 0, words: 1 },
      { show: 1, words: 3 },
    ],
  );
  assert.deepEqual(scriptParts("no marks here"), [
    { show: undefined, words: 3 },
  ]);
  assert.deepEqual(scriptParts(""), [{ show: undefined, words: 0 }]);
  assert.deepEqual(scriptParts(undefined), [{ show: undefined, words: 0 }]);
  // A mark with the optional inner spaces, and a mark at the very end.
  assert.deepEqual(scriptParts("a [[ show 2 ]]"), [
    { show: undefined, words: 1 },
    { show: 2, words: 0 },
  ]);
});

test("newCodeChars counts only what a build adds", () => {
  assert.equal(newCodeChars("ab\ncd", undefined), 5);
  assert.equal(newCodeChars("", undefined), 0);
  assert.equal(newCodeChars("a = 1\nb = 2", "a = 1"), 5);
  assert.equal(newCodeChars("a = 1\nb = 2", "a = 1\nb = 2"), 0);
  // Repeated lines are counted by multiplicity; blank lines add nothing.
  assert.equal(newCodeChars("x\nx\nx", "x"), 3);
  assert.equal(newCodeChars("a\n\nb", "a"), 2);
  // Indentation is typed, so a changed indent is a new line.
  assert.ok(newCodeChars("    return 1", "return 1") > 0);
});

test("codeSteps pairs each code block with the words after its mark", () => {
  const slide = {
    blocks: [
      code("ts", "const a = 1;"),
      code("ts", "const a = 1;\nconst b = 2;", { builds: true }),
      code("ts", "never shown"),
    ],
    script: `intro words [[show 0]] ${say(6)} [[show 1]] ${say(10)}`,
  };
  const steps = codeSteps(slide);
  assert.equal(steps.length, 3);
  assert.deepEqual(
    steps.map((s: J) => [s.block, s.chars, s.words]),
    [
      [0, 12, 6],
      [1, 12, 10],
      [2, 11, null],
    ],
  );
  assert.equal(steps[0].wordsPerChar, 0.5);
  assert.equal(steps[2].wordsPerChar, null);
  // A block that is not code, and a slide with no blocks, give no step.
  assert.deepEqual(codeSteps({ blocks: [{ kind: "table" }], script: "x" }), []);
  assert.deepEqual(codeSteps({}), []);
});

test("deckMetrics describes a deck", () => {
  const m = deckMetrics(goodDeck());
  assert.equal(m.slides, 4);
  assert.equal(m.checks, 2);
  assert.equal(m.checksPerSlide, 0.5);
  assert.deepEqual(
    Object.fromEntries(FIGURE_KINDS.map((k: string) => [k, m.figures[k]])),
    { board: 0, svg: 0, table: 1, steps: 0, code: 1 },
  );
  assert.equal(m.figureSlides, 1, "a code block alone is not a figure slide");
  assert.deepEqual(m.labelChars, ["short label".length]);
  assert.equal(m.totalWords, 40 + 22 + 30 + 30);
  assert.equal(
    m.estimatedMinutes,
    Math.round(((m.totalWords * MS_PER_WORD) / 60000) * 10) / 10,
  );
  assert.deepEqual(m.methods, ["worked-example", "write-it"]);
  assert.deepEqual(m.marklessCodeBlocks, []);
  assert.equal(m.codeSteps[0].slide, "a");
});

test("deckMetrics tolerates a malformed deck", () => {
  for (const bad of [
    null,
    undefined,
    {},
    { slides: "x" },
    { slides: [null, {}] },
  ])
    assert.doesNotThrow(() => deckMetrics(bad));
  assert.equal(deckMetrics({}).slides, 0);
  assert.equal(deckMetrics({ slides: [null] }).scriptWordsMax, 0);
});

test("a deck that follows the policy raises no flag", () => {
  assert.deepEqual(flags(deckMetrics(goodDeck())), []);
});

test("flags name each broken rule with an example", () => {
  const deck = goodDeck();
  // Too few checks, a long label, a thin script, code the voice never covers,
  // code with no mark, and a voice far ahead of the code.
  deck.slides[2].check = undefined;
  deck.slides[1].blocks.push({ kind: "prose", text: "x".repeat(120) });
  deck.slides[3].script = "short";
  deck.slides[1].script = `${say(2)} [[show 0]] ${say(1)} [[show 1]]`;
  deck.slides[1].blocks.push(code("python", "print('never shown')"));
  deck.slides[2].blocks.push(code("python", "x = 1\ny = 2\nz = 3"));
  deck.slides[2].script = `[[show 0]] ${say(2)} [[show 1]] ${say(150)}`;
  const found = new Set(flags(deckMetrics(deck)).map((f: J) => f.rule));
  for (const rule of [
    "check-count",
    "label-too-long",
    "script-length",
    "code-outruns-voice",
    "voice-outruns-code",
    "code-without-mark",
  ])
    assert.ok(found.has(rule), `${rule} in ${[...found].join(", ")}`);
  assert.ok(!found.has("slide-count"));
});

test("a tiny code step is never judged for pace", () => {
  const deck = goodDeck();
  deck.slides[1].blocks[0] = code("python", "x = 1");
  deck.slides[1].script = `[[show 0]] ${say(40)} [[show 1]]`;
  assert.ok(
    !flags(deckMetrics(deck)).some((f: J) => f.rule === "voice-outruns-code"),
  );
});

test("slide and length flags", () => {
  const deck = goodDeck();
  deck.slides = deck.slides.slice(0, 2);
  assert.ok(flags(deckMetrics(deck)).some((f: J) => f.rule === "slide-count"));
  const long = goodDeck();
  long.minutes = 3;
  long.slides[3].script = say(1700);
  assert.ok(
    flags(deckMetrics(long)).some((f: J) => f.rule === "longer-than-declared"),
  );
});

test("summarize gives statistics, figure totals, pace and capped examples", () => {
  const rows = Array.from({ length: 8 }, (_, i) => {
    const deck = goodDeck();
    deck.title = `Deck ${i}`;
    deck.slides[3].blocks.push({ kind: "prose", text: "y".repeat(100) });
    return deckMetrics(deck);
  });
  const s = summarize(rows);
  assert.equal(s.count, 8);
  assert.equal(s.slides.median, 4);
  assert.equal(s.figures.table, 8);
  assert.equal(s.figures.code, 8);
  assert.equal(s.methods["write-it"], 8);
  assert.equal(s.wordsPerChar.steps, 8);
  assert.equal(s.flags["label-too-long"].decks, 8);
  assert.equal(s.flags["label-too-long"].examples.length, 5, "at most five");
  assert.match(s.flags["label-too-long"].examples[0], /^Deck 0: /);
  const none = summarize([]);
  assert.equal(none.count, 0);
  assert.equal(none.slides.median, null);
  assert.deepEqual(none.flags, {});
  assert.doesNotThrow(() => formatSummary(none));
});

test("formatSummary prints the table, pace and flags", () => {
  const text = formatSummary(summarize([deckMetrics(goodDeck())]));
  for (const part of [
    "metric",
    "figures: board 0",
    "words per new code character",
    "flags: none",
  ])
    assert.ok(text.includes(part), part);
  const flagged = goodDeck();
  flagged.slides[3].blocks.push({ kind: "prose", text: "y".repeat(100) });
  assert.match(
    formatSummary(summarize([deckMetrics(flagged)])),
    /label-too-long: 1 of 1 deck/,
  );
});

test("deckOf finds a deck in each saved shape", () => {
  const deck = goodDeck();
  assert.equal(deckOf(deck), deck);
  assert.equal(deckOf({ requestId: "r", deck }), deck);
  assert.equal(
    deckOf({ operation: "classroom", answers: [{}, { deck }] }),
    deck,
  );
  assert.equal(deckOf({ operation: "classroom", answers: [deck] }), deck);
  assert.equal(deckOf({ operation: "tutor", answers: [{ deck }] }), null);
  for (const other of [null, undefined, 3, "x", {}, { deck: {} }])
    assert.equal(deckOf(other), null);
});

test("rowsFromText reads a raw reply, a fenced reply and a jsonl file", () => {
  const deck = goodDeck();
  const raw = JSON.stringify({ requestId: "r", deck });
  assert.equal(rowsFromText(raw, "reply.txt").length, 1);
  assert.equal(
    rowsFromText(`Here it is:\n\`\`\`json\n${raw}\n\`\`\``, "r.txt").length,
    1,
  );
  assert.equal(rowsFromText("not json", "r.txt").length, 0);
  assert.equal(rowsFromText("", "r.json").length, 0);
  const lines = [
    JSON.stringify({ operation: "classroom", answers: [{ deck }] }),
    "broken {",
    "",
    JSON.stringify({ operation: "generate", answers: [{ prompt: "p" }] }),
    JSON.stringify({ operation: "classroom", answers: [{ deck }, { deck }] }),
  ].join("\n");
  assert.equal(rowsFromText(lines, "results.jsonl").length, 2);
});

test("summarize gives the true median pace over an even number of steps", () => {
  // The pace median was nearest-rank (the lower middle value), not the mean
  // of the two middle values.
  const slow = goodDeck();
  const fast = goodDeck();
  fast.slides[1].script = `${say(5)} [[show 0]] ${say(28)} [[show 1]] ${say(3)}`;
  const rows = [deckMetrics(slow), deckMetrics(fast)];
  const [a, b] = rows.map((row: J) => row.codeSteps[0].wordsPerChar);
  assert.notEqual(a, b);
  assert.equal(summarize(rows).wordsPerChar.median, (a + b) / 2);
});
