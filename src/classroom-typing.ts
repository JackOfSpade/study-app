/**
 * Pure helpers for the classroom view: how much of a code block has been
 * typed at a given time, which part of it changes from an earlier block, and
 * the arithmetic of the whole-class timeline. No DOM. See docs/CLASSROOM.md.
 */

// ---------------------------------------------------------------------------
// Typing code in step with the voice
// ---------------------------------------------------------------------------

/** The share of a block's span after which all of its code is on screen. */
export const TYPING_DONE = 0.9;

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const isWordChar = (char: string | undefined): boolean =>
  typeof char === "string" && char !== "" && WORD_CHAR.test(char);

/** How far back an insertion is looked at for a better place to type it. */
const INSERT_SHIFT_MAX = 400;

/** How good a place `at` in `a` is for typing `text` in: 0 the end of a line
 * (Enter, then the new lines), 1 the start of a line with whole lines typed
 * above it, 2 anywhere not inside a word, 3 inside a word. */
function insertRank(a: string, at: number, text: string): number {
  if (text[0] === "\n") return 0;
  if ((at === 0 || a[at - 1] === "\n") && text.endsWith("\n")) return 1;
  return isWordChar(a[at - 1]) && isWordChar(a[at]) ? 3 : 2;
}

/** What changed between two texts: keep the common start and end, retype the
 * middle. `to` is `from` with `remove` characters at `at` replaced by
 * `insert`. Text that is only added can often go in at several places with the
 * same result (a line between two identical lines, a repeated word); the
 * place a person would type at is taken: the end of the line above, else the
 * start of a line, else somewhere outside a word. */
export function codeEdit(
  from: string,
  to: string,
): { at: number; remove: number; insert: string } {
  const shortest = Math.min(from.length, to.length);
  let start = 0;
  while (start < shortest && from[start] === to[start]) start++;
  let tail = 0;
  while (
    tail < shortest - start &&
    from[from.length - 1 - tail] === to[to.length - 1 - tail]
  )
    tail++;
  const remove = from.length - start - tail;
  const insert = to.slice(start, to.length - tail);
  if (remove || !insert) return { at: start, remove, insert };
  let best = { at: start, insert, rank: insertRank(from, start, insert) };
  let at = start;
  let text = insert;
  for (
    let shift = 0;
    best.rank > 0 &&
    shift < INSERT_SHIFT_MAX &&
    at > 0 &&
    from[at - 1] === text[text.length - 1];
    shift++
  ) {
    text = `${from[at - 1]}${text.slice(0, -1)}`;
    at -= 1;
    const rank = insertRank(from, at, text);
    if (rank < best.rank) best = { at, insert: text, rank };
  }
  return { at: best.at, remove: 0, insert: best.insert };
}

/** A beat a character takes to type (ms) for someone writing code as they go:
 * a new line's content after a pause, a word start after a smaller one,
 * punctuation a little slower, indentation quick, a line end a pause.
 * `jitter` is 0..1 and, here, deterministic. */
export function keyDelayMs(char: string, previous = "", jitter = 0.5): number {
  const j = Math.max(0, Math.min(1, Number(jitter) || 0));
  if (char === "\n") return previous === "\n" ? 400 + j * 300 : 250 + j * 300;
  if (char === " " && previous === " ") return 20;
  if (previous === "\n") return 380 + j * 420;
  if (/[(){}[\]:,.=;<>+\-*/%!&|"'`]/u.test(char)) return 150 + j * 120;
  if (isWordChar(char) && !isWordChar(previous)) return 190 + j * 200;
  return 90 + j * 80;
}

/** A fixed 0..1 value from the text and position, so the rhythm is uneven but
 * the same every time (seeking back and forth never changes it). */
function jitterAt(text: string, i: number): number {
  let h = 2166136261 ^ i;
  h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const weightCache = new Map<string, Float64Array>();

/** Cumulative typing time (ms) after 0..text.length characters; entry i is the
 * time at which i characters are on screen. Always increasing. Without text, a
 * flat 120 ms a character is assumed. */
function cumulativeMs(text: string | undefined, length: number): Float64Array {
  if (text === undefined || text.length !== length) {
    const flat = new Float64Array(length + 1);
    for (let i = 1; i <= length; i++) flat[i] = i * 120;
    return flat;
  }
  const hit = weightCache.get(text);
  if (hit) return hit;
  const cum = new Float64Array(length + 1);
  for (let i = 0; i < length; i++)
    cum[i + 1] =
      cum[i] + keyDelayMs(text[i], text[i - 1] ?? "", jitterAt(text, i));
  if (weightCache.size > 200) weightCache.clear();
  weightCache.set(text, cum);
  return cum;
}

/** Natural time (ms) for a person to type `text`. */
export function naturalTypingMs(text: string): number {
  const cum = cumulativeMs(text, text.length);
  return cum[text.length];
}

/** The most a typing window is stretched past natural speed. */
export const TYPING_PACE_MAX = 1.8;

/** Extend a typed count to the end of the word it stops in, so typing cut
 * short never rests mid-identifier. Capped at the text's length. */
export function snapToWordEnd(text: string, count: number): number {
  let n = Math.max(0, Math.min(text.length, Math.trunc(count)));
  if (n <= 0) return n;
  while (n < text.length && isWordChar(text[n - 1]) && isWordChar(text[n])) n++;
  return n;
}

/** How many of `length` characters are typed at time `t` for a block whose
 * narration runs from `spanStart` to `spanEnd`: none before the start, all of
 * them once 90% of the span has passed. In between the keys come at a human
 * rhythm (given `text`, the characters themselves; else evenly), at natural
 * speed at the slowest 1.8 times over: a short snippet under a long span is
 * typed at a natural pace and then held, not stretched. A zero-length span
 * shows everything. */
export function typedCount(
  spanStart: number,
  spanEnd: number,
  t: number,
  length: number,
  text?: string,
): number {
  const total = Math.max(0, Math.trunc(length));
  if (total === 0 || !(t >= spanStart)) return 0;
  const span = spanEnd - spanStart;
  if (!(span > 0)) return total;
  const elapsed = t - spanStart;
  if (elapsed >= span * TYPING_DONE) return total;
  const cum = cumulativeMs(text, total);
  const natural = cum[total] / 1000;
  const window = Math.min(span * TYPING_DONE, natural * TYPING_PACE_MAX);
  if (elapsed >= window) return total;
  const target = (elapsed / window) * cum[total];
  // Largest i with cum[i] <= target.
  let lo = 0;
  let hi = total;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return Math.min(total, Math.max(0, lo));
}

export interface Span {
  start: number;
  end: number;
}

/** The narration span of each block: from its reveal mark to the next later
 * mark, or to the end of the narration. Null for a block with no mark. */
export function blockSpans(
  revealAt: readonly (number | null)[],
  narrationEnd: number,
): (Span | null)[] {
  const marks = revealAt.filter((x): x is number => typeof x === "number");
  return revealAt.map((start) => {
    if (typeof start !== "number") return null;
    const next = marks.filter((m) => m > start);
    const end = next.length ? Math.min(...next) : narrationEnd;
    return { start, end: Math.max(start, end) };
  });
}

/** The index of the block being talked about at `t`: the one whose span holds
 * it, or the last block once the narration is over. -1 when none. */
export function currentBlock(
  spans: readonly (Span | null)[],
  t: number,
  narrationEnd: number,
): number {
  let best = -1;
  spans.forEach((s, i) => {
    if (!s || t < s.start) return;
    if (t < s.end || (t >= narrationEnd && s.end >= narrationEnd)) {
      if (best < 0 || s.start >= (spans[best] as Span).start) best = i;
    }
  });
  return best;
}

export interface TypingMask {
  /** Characters in [hideFrom, hideTo) are not typed yet. Equal: none hidden. */
  hideFrom: number;
  hideTo: number;
  /** Where the caret sits (an index into the text), or null for no caret. */
  caret: number | null;
}

/** Which characters of `to` are hidden at time `t`. With `from` (the earlier
 * block this one builds on) only the changed middle is typed; the unchanged
 * start and end are there at once. The caret shows while typing is under way. */
export function typingMask(
  from: string | undefined,
  to: string,
  span: Span,
  t: number,
  /** Stop at the end of the word being typed (for a pause or a raised hand). */
  wordStop = false,
): TypingMask {
  const edit = from === undefined ? undefined : codeEdit(from, to);
  const at = edit ? edit.at : 0;
  const length = edit ? edit.insert.length : to.length;
  const typed = edit ? edit.insert : to;
  let done = typedCount(span.start, span.end, t, length, typed);
  if (wordStop && done > 0) done = snapToWordEnd(typed, done);
  const active = t >= span.start && done < length;
  return {
    hideFrom: at + done,
    hideTo: at + length,
    caret: active ? at + done : null,
  };
}

// ---------------------------------------------------------------------------
// The whole-class timeline
// ---------------------------------------------------------------------------

export const TIMELINE_GAP_PX = 2;
export const TICK_HIT_PX = 6;
export const SEEK_STEP_SEC = 5;

export const timelineTotal = (durations: readonly number[]): number =>
  durations.reduce((a, b) => a + Math.max(0, b), 0);

/** Where a position on the whole-class timeline falls. */
export function locateTime(
  durations: readonly number[],
  value: number,
): { slide: number; offset: number } {
  let rest = Math.max(0, value);
  for (let i = 0; i < durations.length; i++) {
    const last = i === durations.length - 1;
    // A slide of no length still holds the moment at its start.
    if (rest < durations[i] || (durations[i] <= 0 && rest <= 0) || last)
      return { slide: i, offset: Math.min(rest, durations[i]) };
    rest -= durations[i];
  }
  return { slide: 0, offset: 0 };
}

/** Seconds from the class start to second `offset` of slide `slide`. */
export function timeOf(
  durations: readonly number[],
  slide: number,
  offset: number,
): number {
  let before = 0;
  for (let i = 0; i < slide && i < durations.length; i++)
    before += Math.max(0, durations[i]);
  const own = Math.max(0, durations[slide] ?? offset);
  return before + Math.max(0, Math.min(offset, own));
}

/** A slide's block on the track, as percentages of the track width. The view
 * takes `TIMELINE_GAP_PX` off the width. */
export function blockGeometry(
  durations: readonly number[],
  slide: number,
): { left: number; width: number } {
  const total = timelineTotal(durations);
  if (total <= 0) {
    const n = Math.max(1, durations.length);
    return { left: (slide / n) * 100, width: 100 / n };
  }
  return {
    left: (timeOf(durations, slide, 0) / total) * 100,
    width: (Math.max(0, durations[slide] ?? 0) / total) * 100,
  };
}

/** A pointer's x (px from the slider's left edge) as seconds into the class. */
export function pointerTime(
  x: number,
  widthPx: number,
  durations: readonly number[],
): number {
  const total = timelineTotal(durations);
  if (!(widthPx > 0) || !(total > 0)) return 0;
  return Math.max(0, Math.min(1, x / widthPx)) * total;
}

export interface TimelineTick {
  kind: "check" | "detour";
  slide: number;
  /** Seconds from the class start. */
  at: number;
  label: string;
}

export interface TickSlide {
  check: boolean;
  detour?: string;
}

/** A tick at the end of each slide with a check and at the start of each
 * detour slide. */
export function timelineTicks(
  durations: readonly number[],
  slides: readonly TickSlide[],
): TimelineTick[] {
  const out: TimelineTick[] = [];
  slides.forEach((s, slide) => {
    if (s.detour !== undefined)
      out.push({
        kind: "detour",
        slide,
        at: timeOf(durations, slide, 0),
        label: `Detour: ${s.detour}`,
      });
    if (s.check)
      out.push({
        kind: "check",
        slide,
        at: timeOf(durations, slide, durations[slide] ?? 0),
        label: "Check",
      });
  });
  return out;
}

/** The tick within `hitPx` of x, the nearest one when several are. */
export function nearestTick(
  ticks: readonly TimelineTick[],
  x: number,
  widthPx: number,
  total: number,
  hitPx = TICK_HIT_PX,
): TimelineTick | undefined {
  if (!(widthPx > 0) || !(total > 0)) return undefined;
  let best: TimelineTick | undefined;
  let bestDistance = Infinity;
  for (const tick of ticks) {
    const distance = Math.abs((tick.at / total) * widthPx - x);
    if (distance <= hitPx && distance < bestDistance) {
      best = tick;
      bestDistance = distance;
    }
  }
  return best;
}

/** Left edge for a bubble `bubblePx` wide centred on x, kept inside. */
export function clampBubble(
  x: number,
  bubblePx: number,
  widthPx: number,
): number {
  const room = Math.max(0, widthPx - bubblePx);
  return Math.max(0, Math.min(x - bubblePx / 2, room));
}

/** Where a key moves the playhead, in seconds into the class; undefined for a
 * key the timeline does not use. */
export function keySeekTime(
  key: string,
  durations: readonly number[],
  slide: number,
  value: number,
): number | undefined {
  const total = timelineTotal(durations);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, value - SEEK_STEP_SEC);
    case "ArrowRight":
      return Math.min(total, value + SEEK_STEP_SEC);
    case "Home":
      return 0;
    case "End":
      return total;
    case "PageUp": {
      // Back to this slide's start, or the previous one's when already there.
      const start = timeOf(durations, slide, 0);
      return value - start > 1
        ? start
        : timeOf(durations, Math.max(0, slide - 1), 0);
    }
    case "PageDown":
      return slide + 1 < durations.length
        ? timeOf(durations, slide + 1, 0)
        : total;
    default:
      return undefined;
  }
}

export const mmss = (sec: number): string => {
  const total = Math.max(0, Math.round(sec));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

// ---------------------------------------------------------------------------
// Teaching stage colours
// ---------------------------------------------------------------------------

export interface Stage {
  name: string;
  color: string;
}

const STAGES: Record<string, Stage> = {
  opening: { name: "Opening", color: "#64748b" },
  explain: { name: "Explain", color: "#3b82f6" },
  predict: { name: "Predict", color: "#8b5cf6" },
  fade: { name: "Practice with support", color: "#f59e0b" },
  write: { name: "Write it", color: "#10b981" },
  contrast: { name: "Contrast", color: "#14b8a6" },
};

const STAGE_OF: Record<string, keyof typeof STAGES> = {
  "worked-example": "explain",
  whiteboard: "explain",
  analogy: "explain",
  "predict-trace": "predict",
  "trace-table": "predict",
  "faded-example": "fade",
  parsons: "fade",
  "smaller-steps": "fade",
  "write-it": "write",
  "contrast-case": "contrast",
};

/** The teaching stage of a slide: name and colour. No method is the opening or
 * recap (slate). */
export function stageOf(method: string | undefined): Stage {
  return STAGES[(method && STAGE_OF[method]) || "opening"];
}

/** The share of a slide's block (0..1) before its first reveal, which is drawn
 * lighter. */
export function lightShare(
  revealAt: readonly (number | null)[],
  duration: number,
): number {
  const marks = revealAt.filter((x): x is number => typeof x === "number");
  if (!marks.length || !(duration > 0)) return 0;
  return Math.max(0, Math.min(1, Math.min(...marks) / duration));
}
