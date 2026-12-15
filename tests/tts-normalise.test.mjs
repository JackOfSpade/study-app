import assert from "node:assert/strict";
import test from "node:test";
import {
  RAW_CODE_CHARACTERS,
  normaliseForSpeech,
} from "../scripts/lib/tts-normalise.mjs";

const CORPUS = [
  ["Use `a == b` to compare.", "Use a equals equals b to compare."],
  ["Then `x != y` fails.", "Then x is not equal to y fails."],
  ["`total += 1` adds one.", "total plus equals 1 adds one."],
  ["Compute `a ** 2` first.", "Compute a to the power of 2 first."],
  ['Write `f"hello {name}"` here.', "Write an f-string here."],
  ["Take `items[1:3]` now.", "Take items slice 1 to 3 now."],
  ["Reverse with `s[::-1]`.", "Reverse with s slice everything, reversed."],
  ["Use `items[:5]`.", "Use items slice up to 5."],
  ["Put @staticmethod above it.", "Put the staticmethod decorator above it."],
  ["Define `__init__` first.", "Define dunder init first."],
  [
    'Check `__name__ == "__main__"`.',
    'Check dunder name equals equals "dunder main".',
  ],
  ["It returns `x -> y`.", "It returns x returns y."],
  ["Look at `data[0]`.", "Look at data index 0."],
  ["Call `print()` now.", "Call print call now."],
];

test("every corpus line is spoken without raw code characters", () => {
  for (const [input, expected] of CORPUS) {
    const out = normaliseForSpeech(input);
    assert.equal(out, expected, input);
    assert.equal(RAW_CODE_CHARACTERS.test(out), false, `raw char in: ${out}`);
  }
});

test("a fenced block is not read out and plain prose is unchanged", () => {
  const out = normaliseForSpeech("See:\n```py\nx = [1]\n```\nDone.");
  assert.equal(out, "See: the code shown on the board Done.");
  assert.equal(
    normaliseForSpeech("A plain sentence, with commas."),
    "A plain sentence, with commas.",
  );
  assert.equal(normaliseForSpeech(42), "");
});
