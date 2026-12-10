import assert from "node:assert/strict";
import test from "node:test";
import {
  MS_PER_WORD,
  alignToSpoken,
  heardSplit,
  resumeTime,
  revealTimes,
  sentenceStartBefore,
  silentAlignment,
  spokenWords,
  stopTime,
  wordAt,
} from "../src/classroom-timing";
import type { Alignment, SpokenWord } from "../src/classroom-types";

/** One second per character, in order: char i spans [i, i + 1). */
const unit = (text: string): Alignment => ({
  chars: [...text],
  starts: [...text].map((_, i) => i),
  ends: [...text].map((_, i) => i + 1),
});
const monotonic = (times: number[]) =>
  times.every((t, i) => i === 0 || t >= times[i - 1]);
const near = (a: number, b: number) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test("MS_PER_WORD is the tutor's slowed 440 ms", () => {
  assert.equal(MS_PER_WORD, 440);
});

test("alignToSpoken maps every character of an exact alignment", () => {
  const times = alignToSpoken("Hi there", unit("Hi there"));
  // The space is not a letter: it takes the time of the "t" after it.
  assert.deepEqual(times, [0, 1, 3, 3, 4, 5, 6, 7]);
});

test("alignToSpoken drops punctuation and takes the next letter's time", () => {
  // The voice reports no comma; the space and comma take the next letter's time.
  const alignment: Alignment = {
    chars: ["a", "b", "c", "d"],
    starts: [0, 1, 2, 3],
    ends: [1, 2, 3, 4],
  };
  const times = alignToSpoken("ab, cd.", alignment);
  assert.deepEqual(times, [0, 1, 2, 2, 2, 3, 4]);
});

test("alignToSpoken matches case-insensitively and across Unicode letters", () => {
  const times = alignToSpoken("Écoute 42", unit("écoute 42"));
  assert.deepEqual(times, [0, 1, 2, 3, 4, 5, 7, 7, 8]);
});

test("alignToSpoken survives extra letters in the alignment", () => {
  // Spoken "&", voiced "and": the extras are skipped, later words stay put.
  const spoken = "Tom & Jerry";
  const alignment = unit("Tom and Jerry");
  const times = alignToSpoken(spoken, alignment);
  assert.equal(times.length, spoken.length);
  assert.ok(monotonic(times));
  assert.equal(times[0], 0);
  assert.equal(times[1], 1);
  assert.equal(times[2], 2);
  assert.equal(times[spoken.indexOf("J")], alignment.chars.indexOf("J"));
  assert.equal(times[spoken.indexOf("y")], alignment.chars.lastIndexOf("y"));
  // "&" is not a letter: it takes the time of the next matched character.
  assert.equal(times[spoken.indexOf("&")], times[spoken.indexOf("J")]);
});

test("alignToSpoken gives unmatched spoken letters the next matched time", () => {
  // Spoken "and", voiced "&": the three letters have no match.
  const spoken = "Tom and Jerry";
  const alignment = unit("Tom & Jerry");
  const times = alignToSpoken(spoken, alignment);
  assert.ok(monotonic(times));
  const j = times[spoken.indexOf("J")];
  assert.equal(j, alignment.chars.indexOf("J"));
  for (const ch of ["a", "n", "d"]) {
    assert.equal(times[spoken.indexOf(ch)], j);
  }
  assert.equal(times[spoken.length - 1], alignment.chars.lastIndexOf("y"));
});

test("alignToSpoken uses the last end for trailing characters", () => {
  const times = alignToSpoken("ab!!", unit("ab"));
  assert.deepEqual(times, [0, 1, 2, 2]);
});

test("alignToSpoken with an empty alignment is all zeros", () => {
  assert.deepEqual(
    alignToSpoken("hi you", { chars: [], starts: [], ends: [] }),
    [0, 0, 0, 0, 0, 0],
  );
});

test("silentAlignment gives each word 440 ms and spaces no time", () => {
  const a = silentAlignment("ab cd");
  assert.deepEqual(a.chars, [..."ab cd"]);
  const w = MS_PER_WORD / 1000;
  near(a.starts[0], 0);
  near(a.ends[0], w / 2);
  near(a.starts[1], w / 2);
  near(a.ends[1], w);
  assert.equal(a.starts[2], a.ends[2]);
  near(a.starts[2], w);
  near(a.starts[3], w);
  near(a.ends[4], 2 * w);
  const slow = silentAlignment("one", 1000);
  near(slow.ends[2], 1);
});

test("spokenWords gives each word a char range and the voice's times", () => {
  const spoken = "Hello, big world";
  const alignment = unit(spoken);
  const times = alignToSpoken(spoken, alignment);
  const words = spokenWords(spoken, times, alignment);
  assert.deepEqual(
    words.map((w) => [w.text, w.charStart, w.charEnd]),
    [
      ["Hello,", 0, 6],
      ["big", 7, 10],
      ["world", 11, 16],
    ],
  );
  // The comma is not a letter: "Hello," ends where its "o" ends.
  assert.deepEqual(
    words.map((w) => [w.start, w.end]),
    [
      [0, 5],
      [7, 10],
      [11, 16],
    ],
  );
});

test("spokenWords falls back when the end cannot be found", () => {
  const spoken = "one — two";
  const times = alignToSpoken(spoken, { chars: [], starts: [], ends: [] });
  const words = spokenWords(spoken, times, { chars: [], starts: [], ends: [] });
  assert.equal(words.length, 3);
  assert.equal(words[1].text, "—");
  assert.equal(words[0].end, words[1].start);
  near(words[2].end, words[2].start + MS_PER_WORD / 1000);
});

test("revealTimes maps blocks to the time at their offset", () => {
  const times = [0, 1, 2, 3, 4];
  const shown = revealTimes(
    [
      { block: 0, offset: 0 },
      { block: 1, offset: 3 },
      { block: 2, offset: 5 },
    ],
    times,
  );
  assert.deepEqual(
    [...shown],
    [
      [0, 0],
      [1, 3],
      [2, 4],
    ],
  );
});

const words: SpokenWord[] = [
  { text: "one", charStart: 0, charEnd: 3, start: 0, end: 1 },
  { text: "two.", charStart: 4, charEnd: 8, start: 1.5, end: 2.5 },
  { text: "three", charStart: 9, charEnd: 14, start: 3, end: 4 },
];
const SPOKEN = "one two. three";

test("wordAt finds the last word that has started", () => {
  assert.equal(wordAt(words, -1), -1);
  assert.equal(wordAt(words, 0), 0);
  assert.equal(wordAt(words, 0.5), 0);
  assert.equal(wordAt(words, 1.2), 0);
  assert.equal(wordAt(words, 2), 1);
  assert.equal(wordAt(words, 99), 2);
  assert.equal(wordAt([], 1), -1);
});

test("stopTime is the end of the word being said, else t", () => {
  assert.equal(stopTime(words, 0.4), 1);
  assert.equal(stopTime(words, 2), 2.5);
  assert.equal(stopTime(words, 1.2), 1.2);
  assert.equal(stopTime(words, 2.7), 2.7);
  assert.equal(stopTime(words, -0.5), -0.5);
});

test("heardSplit splits at the last finished word", () => {
  assert.deepEqual(heardSplit(SPOKEN, words, 0.5), {
    heard: "",
    unheard: "one two. three",
  });
  assert.deepEqual(heardSplit(SPOKEN, words, 1.2), {
    heard: "one",
    unheard: "two. three",
  });
  assert.deepEqual(heardSplit(SPOKEN, words, 2.5), {
    heard: "one two.",
    unheard: "three",
  });
  assert.deepEqual(heardSplit(SPOKEN, words, 9), {
    heard: "one two. three",
    unheard: "",
  });
});

test("heardSplit clips the unheard text to 700 characters at a word", () => {
  const long = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
  const all = spokenWords(long, alignToSpoken(long, unit(long)), unit(long));
  const { heard, unheard } = heardSplit(long, all, 0);
  assert.equal(heard, "");
  assert.ok(unheard.endsWith("…"));
  const body = unheard.slice(0, -1);
  assert.ok(body.length <= 700 && body.length > 680);
  assert.ok(long.startsWith(body));
  // A word boundary: the next character of the original is a space.
  assert.equal(long[body.length], " ");
  // Text of exactly 700 characters is not clipped.
  const exact = "a".repeat(350) + " " + "b".repeat(349);
  assert.equal(exact.length, 700);
  assert.equal(heardSplit(exact, [], 0).unheard, exact);
  const over = "a".repeat(350) + " " + "b".repeat(350);
  assert.equal(heardSplit(over, [], 0).unheard, `${"a".repeat(350)}…`);
});

test("sentenceStartBefore finds the sentence containing an offset", () => {
  const s = "First one. Second? Third!  Fourth\nFifth";
  assert.equal(sentenceStartBefore(s, 0), 0);
  assert.equal(sentenceStartBefore(s, 5), 0);
  assert.equal(sentenceStartBefore(s, s.indexOf("Second")), 11);
  assert.equal(sentenceStartBefore(s, s.indexOf("econd") + 2), 11);
  assert.equal(sentenceStartBefore(s, s.indexOf("Third")), 19);
  assert.equal(
    sentenceStartBefore(s, s.indexOf("Fourth")),
    s.indexOf("Fourth"),
  );
  assert.equal(sentenceStartBefore(s, s.indexOf("Fifth")), s.indexOf("Fifth"));
  assert.equal(sentenceStartBefore("3.5 is a number", 8), 0);
});

test("resumeTime restarts from the start of the cut sentence", () => {
  const spoken = "Alpha beta. Gamma delta. Eps";
  const alignment = unit(spoken);
  const times = alignToSpoken(spoken, alignment);
  const w = spokenWords(spoken, times, alignment);
  // Mid "delta": back to the start of "Gamma".
  const delta = w.find((x) => x.text === "delta.")!;
  assert.equal(resumeTime(spoken, w, times, delta.start + 1), 12);
  // Inside the first sentence: the beginning.
  assert.equal(resumeTime(spoken, w, times, 7), 0);
  // Between words, after "beta." has ended and before "Gamma" starts: the next
  // word opens a sentence, so resume there.
  const gap: SpokenWord[] = w.map((x) => ({ ...x, end: x.end - 0.5 }));
  const beta = gap.find((x) => x.text === "beta.")!;
  assert.equal(resumeTime(spoken, gap, times, beta.end + 0.1), 12);
  assert.equal(resumeTime(spoken, [], times, 3), 0);
});

test("resumeTime after the last word has been said is the end of that word", () => {
  const spoken = "Alpha beta. Gamma delta.";
  const alignment = unit(spoken);
  const times = alignToSpoken(spoken, alignment);
  const w = spokenWords(spoken, times, alignment);
  const last = w[w.length - 1];
  assert.equal(resumeTime(spoken, w, times, last.end), last.end);
  assert.equal(resumeTime(spoken, w, times, last.end + 3), last.end);
  // Still inside the last word: back to the start of its sentence.
  assert.equal(resumeTime(spoken, w, times, last.end - 0.01), 12);
});
