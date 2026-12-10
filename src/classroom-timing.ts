/**
 * Pure timing rules for the classroom's narration, adopted from Interview
 * Helper: positions are matched on letters and digits only, an interrupted
 * voice stops at the end of the word being said, and the teacher is told what
 * was heard and what was not. See docs/CLASSROOM.md.
 */
import type { Alignment, SpokenWord } from "./classroom-types";

/** The tutor's speaking rate: Interview Helper's measured 390 ms a word at
 * voice speed 1, slowed to the classroom voice's default speed of 0.88
 * (scripts/lib/eleven-voice.mjs), about 136 words a minute. */
export const MS_PER_WORD = 440;

/** Interview Helper's limit on the unheard text sent to the teacher. */
const UNHEARD_LIMIT = 700;
/** How many letters/digits ahead the voice's characters are searched for one
 * spoken character before it is treated as unmatched. */
const LOOKAHEAD = 6;

const WORD = /\S+/gu;
const SOLID = /^[\p{L}\p{N}]$/u;
const isSolid = (ch: string | undefined) => ch !== undefined && SOLID.test(ch);
const fold = (ch: string) => ch.toLowerCase();

const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);

/**
 * A start time (seconds) for every character index of `spoken`. Letters and
 * digits are matched in order against the voice's characters, which may carry
 * extras or normalised text. A character that is not a letter or digit, or
 * that finds no match, takes the time of the next matched character after it,
 * or the last known end time at the end. Never decreases.
 */
export function alignToSpoken(spoken: string, alignment: Alignment): number[] {
  const n = Math.min(
    alignment.chars.length,
    alignment.starts.length,
    alignment.ends.length,
  );
  const times: (number | undefined)[] = new Array(spoken.length).fill(
    undefined,
  );
  if (n === 0) return new Array<number>(spoken.length).fill(0);
  let j = 0;
  let lastEnd: number | undefined;
  for (let i = 0; i < spoken.length; i++) {
    const ch = spoken[i];
    if (!isSolid(ch)) continue;
    const want = fold(ch);
    let seen = 0;
    for (let k = j; k < n && seen < LOOKAHEAD; k++) {
      const c = alignment.chars[k];
      if (!isSolid(c)) continue;
      seen++;
      if (fold(c) === want && finite(alignment.starts[k])) {
        times[i] = alignment.starts[k];
        lastEnd = finite(alignment.ends[k]) ? alignment.ends[k] : lastEnd;
        j = k + 1;
        break;
      }
    }
  }
  const tail =
    lastEnd ??
    [...alignment.ends.slice(0, n)].reverse().find(finite) ??
    [...alignment.starts.slice(0, n)].reverse().find(finite) ??
    0;
  const out = new Array<number>(spoken.length);
  let next = tail;
  for (let i = spoken.length - 1; i >= 0; i--) {
    const t = times[i];
    if (t !== undefined) next = t;
    out[i] = next;
  }
  // Matched times can only run backwards if the voice's own times do.
  let floor = 0;
  for (let i = 0; i < out.length; i++) {
    floor = Math.max(floor, out[i]);
    out[i] = floor;
  }
  return out;
}

/** A synthetic alignment: each whitespace-separated word takes `msPerWord`,
 * its characters evenly spread inside it; spaces take no time. */
export function silentAlignment(
  spoken: string,
  msPerWord = MS_PER_WORD,
): Alignment {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const word = msPerWord / 1000;
  let t = 0;
  let i = 0;
  while (i < spoken.length) {
    if (/\s/u.test(spoken[i])) {
      chars.push(spoken[i]);
      starts.push(t);
      ends.push(t);
      i++;
      continue;
    }
    let end = i;
    while (end < spoken.length && !/\s/u.test(spoken[end])) end++;
    const len = end - i;
    for (let k = 0; k < len; k++) {
      chars.push(spoken[i + k]);
      starts.push(t + (k / len) * word);
      ends.push(t + ((k + 1) / len) * word);
    }
    t += word;
    i = end;
  }
  return { chars, starts, ends };
}

/** The whitespace-separated words of `spoken` with their char ranges and
 * times. A word ends where its last letter or digit ends in the alignment. */
export function spokenWords(
  spoken: string,
  times: number[],
  alignment: Alignment,
): SpokenWord[] {
  const found = [...spoken.matchAll(WORD)];
  const words: SpokenWord[] = [];
  for (let w = 0; w < found.length; w++) {
    const m = found[w];
    const text = m[0];
    const charStart = m.index;
    const charEnd = charStart + text.length;
    const start = times[charStart] ?? 0;
    let end: number | undefined;
    for (let i = charEnd - 1; i >= charStart; i--) {
      if (!isSolid(spoken[i])) continue;
      const t = times[i];
      for (let k = 0; k < alignment.chars.length; k++) {
        if (
          alignment.starts[k] === t &&
          alignment.chars[k] !== undefined &&
          fold(alignment.chars[k]) === fold(spoken[i]) &&
          finite(alignment.ends[k])
        ) {
          end = alignment.ends[k];
          break;
        }
      }
      break;
    }
    if (end === undefined || end < start) {
      const after = found[w + 1];
      end = after
        ? (times[after.index] ?? start + MS_PER_WORD / 1000)
        : start + MS_PER_WORD / 1000;
      if (end < start) end = start;
    }
    words.push({ text, charStart, charEnd, start, end });
  }
  return words;
}

/** Block index -> seconds at which it is revealed. An offset at the end of
 * the narration takes the last character's time. */
export function revealTimes(
  marks: { block: number; offset: number }[],
  times: number[],
): Map<number, number> {
  const out = new Map<number, number>();
  for (const { block, offset } of marks) {
    const at = offset >= times.length ? times.length - 1 : offset;
    out.set(block, times[Math.max(0, at)] ?? 0);
  }
  return out;
}

/** Index of the word being said at `t` (the last word starting at or before
 * it), -1 before the first. */
export function wordAt(words: SpokenWord[], t: number): number {
  let at = -1;
  for (let i = 0; i < words.length; i++) {
    if (words[i].start <= t) at = i;
    else break;
  }
  return at;
}

/** When a raised hand should stop the voice: the end of the word being said
 * at `t`, or `t` itself between words or before the first. */
export function stopTime(words: SpokenWord[], t: number): number {
  const i = wordAt(words, t);
  if (i < 0) return t;
  return t < words[i].end ? words[i].end : t;
}

/** The narration split at the last word finished by `t`. The unheard part is
 * clipped to 700 characters at a word boundary, with "…" when clipped. */
export function heardSplit(
  spoken: string,
  words: SpokenWord[],
  t: number,
): { heard: string; unheard: string } {
  let cut = 0;
  for (const word of words) {
    if (word.end <= t) cut = word.charEnd;
    else break;
  }
  const heard = spoken.slice(0, cut).trim();
  let unheard = spoken.slice(cut).trim();
  if (unheard.length > UNHEARD_LIMIT) {
    let clip = unheard.slice(0, UNHEARD_LIMIT);
    if (!/\s/u.test(unheard[UNHEARD_LIMIT])) {
      const space = clip.search(/\s\S*$/u);
      if (space > 0) clip = clip.slice(0, space);
    }
    unheard = `${clip.trimEnd()}…`;
  }
  return { heard, unheard };
}

/** Where the sentence containing `offset` starts: after the previous ". ",
 * "? ", "! " or newline, past any whitespace; 0 for the first sentence. */
export function sentenceStartBefore(spoken: string, offset: number): number {
  let start = 0;
  for (const m of spoken.matchAll(/[.?!]\s|\n/gu)) {
    let at = m.index + m[0].length;
    while (at < spoken.length && /\s/u.test(spoken[at])) at++;
    if (at > offset) break;
    start = at;
  }
  return start;
}

/** The time to resume narration from after an interruption at `t`: the start
 * of the sentence containing the word being said, or the next word when `t`
 * falls between words. Once the last word has been said nothing is left to
 * repeat: the answer is the end of that word. */
export function resumeTime(
  spoken: string,
  words: SpokenWord[],
  times: number[],
  t: number,
): number {
  if (!words.length) return 0;
  const i = wordAt(words, t);
  if (i === words.length - 1 && t >= words[i].end) return words[i].end;
  let index = i;
  if (i < 0) index = 0;
  else if (t >= words[i].end && i + 1 < words.length) index = i + 1;
  const from = sentenceStartBefore(spoken, words[index].charStart);
  return times[from] ?? words[index].start;
}
