/** A character as a hand writes it: pen strokes in the units of the Hershey
 * Simplex alphabet (src/hand/glyphs.ts), whatever drew them (the alphabet,
 * an accent put on a letter, a symbol drawn by hand, a glyph traced from the
 * page's font). src/hand/write.ts places, slants and times them.
 *
 * The units: y grows downward; the baseline is at y = 9, a capital's top at
 * y = -12, a small letter's top (x-height) at y = -5, a descender's foot at
 * y = 16. `left` and `right` are the edges of the character's room; its
 * advance is `right - left`. Strokes are in the order they are written, and
 * each stroke's points in the direction the pen moves. A stroke of one point
 * is a dab (a dot). */
import type { Point } from "./stroke";

export interface PenGlyph {
  strokes: Point[][];
  left: number;
  right: number;
}

/** Finds the pen strokes for one character as a reader sees it (a grapheme
 * cluster), or undefined when it has none. */
export type GlyphLookup = (cluster: string) => PenGlyph | undefined;

/** The font's baseline, capital top, x-height and descender, in its units. */
export const FONT = {
  baseline: 9,
  capTop: -12,
  xTop: -5,
  descender: 16,
} as const;

/** The strokes of one record of the Hershey font format (two edge
 * characters, then coordinate pairs offset by "R"; " R" lifts the pen). */
export function recordGlyph(record: string): PenGlyph {
  const strokes: Point[][] = [];
  let current: Point[] = [];
  for (let i = 2; i + 1 < record.length; i += 2) {
    if (record[i] === " " && record[i + 1] === "R") {
      if (current.length) strokes.push(current);
      current = [];
      continue;
    }
    current.push({
      x: record.charCodeAt(i) - 82,
      y: record.charCodeAt(i + 1) - 82,
    });
  }
  if (current.length) strokes.push(current);
  return {
    strokes,
    left: record.charCodeAt(0) - 82,
    right: record.charCodeAt(1) - 82,
  };
}
