/**
 * Pure helpers for the classroom view: how many lines of a code block are
 * revealed at a given time, which lines are new against the block it builds
 * on, and the arithmetic of the whole-class timeline. No DOM. See
 * docs/CLASSROOM.md.
 */

// ---------------------------------------------------------------------------
// Revealing code in step with the voice
// ---------------------------------------------------------------------------

/** The share of a block's span after which all of its code is on screen. */
export const REVEAL_DONE = 0.9;

/** Number of complete code lines visible during a block's narration span. */
export function revealedLineCount(
  start: number,
  end: number,
  t: number,
  lines: number,
): number {
  const count = Math.max(0, Math.trunc(lines));
  if (count === 0 || !(t >= start)) return 0;
  const span = end - start;
  if (!(span > 0)) return count;
  const progress = Math.min(1, (t - start) / (span * REVEAL_DONE));
  return Math.min(count, Math.floor(progress * count) + 1);
}

/** Which lines of `to` are new relative to `from` (the code block it builds
 * on): every line not matched by a longest common subsequence of whole lines.
 * Without `from` every line is new. Indexes are ascending. */
export function newLineIndexes(
  from: readonly string[] | undefined,
  to: readonly string[],
): number[] {
  if (!from?.length) return to.map((_, i) => i);
  const n = from.length;
  const m = to.length;
  // lcs[i][j]: the longest common subsequence of from[i..] and to[j..].
  const lcs: Uint16Array[] = Array.from(
    { length: n + 1 },
    () => new Uint16Array(m + 1),
  );
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] =
        from[i] === to[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const fresh: number[] = [];
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && from[i] === to[j]) {
      i++;
      j++;
    } else if (i < n && lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else fresh.push(j++);
  }
  return fresh;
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
  kind: "check" | "detour" | "hand";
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
