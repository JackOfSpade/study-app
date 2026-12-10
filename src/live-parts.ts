/**
 * The part registry of a live class (docs/LIVE_TUTOR_PLAN.md, "Drawing"):
 * where a named part of an exhibit, or words quoted from it, sit on the page.
 *
 * The tutor never gives a coordinate. It names a part ("x2.L3", "x3.r2c1",
 * a board element, an svg id) or quotes words, and this file measures the
 * page: the element or the run of text is found in the exhibit as it is
 * drawn right now and its rectangles are returned in the drawing layer's own
 * pixels. Nothing is guessed: a part that is not drawn, or words that are not
 * there, come back as `undefined` and the mark is not made.
 *
 * The names are the ones `exhibitParts` (class-plan-schema.mjs) gives the
 * tutor, found again through the attributes the lesson renderer puts on the
 * parts (`data-line`, `data-row`, `data-col`, `data-cell`, `data-frame`), a
 * board element's place in its figure (`data-board-index`: an element's id
 * is never written into the page) and an svg figure's own ids.
 */
import { applyChange } from "../scripts/lib/board-schema.mjs";
import type { BoardChange } from "../scripts/lib/board-schema.mjs";
import { exhibitParts } from "../scripts/lib/class-plan-schema.mjs";
import type { PlanExhibit } from "../scripts/lib/class-plan-schema.mjs";
import type { MarkTarget } from "../scripts/lib/live-tutor.mjs";
import { lineRuns, rectsUnion } from "./hand/geometry";
import type { PrintedRect, Rect, RunGap } from "./hand/geometry";

/** The most parts of one exhibit the tutor is told by name; the rest are
 * summed up in one line (they can still be pointed at). */
export const PARTS_TOLD_MAX = 60;

export interface ToldPart {
  /** The full name, as the tutor writes it: "x2.L3". */
  name: string;
  description: string;
}

/** Every part name of an exhibit, in full ("x2.L3"), in reading order. */
export function partNames(exhibit: PlanExhibit): string[] {
  return exhibitParts(exhibit).map((part) => `${exhibit.id}.${part.id}`);
}

/**
 * The parts list a note gives the tutor when an exhibit first appears: full
 * names with their labels, at most PARTS_TOLD_MAX of them, and then one line
 * saying how many more there are and how they are named. A step-through
 * figure names every cell of every step, which would otherwise crowd a note.
 */
export function partsForTutor(exhibit: PlanExhibit): (ToldPart | string)[] {
  const all = exhibitParts(exhibit).map((part) => ({
    name: `${exhibit.id}.${part.id}`,
    description: part.label.trim(),
  }));
  if (all.length <= PARTS_TOLD_MAX) return all;
  const rest = all.slice(PARTS_TOLD_MAX);
  return [
    ...all.slice(0, PARTS_TOLD_MAX),
    `and ${rest.length} more, named the same way (${rest[0].name} to ${rest[rest.length - 1].name})`,
  ];
}

/** The most a note to the tutor may be, in bytes: the relay's own limit
 * (`LIVE_LIMITS.noteBytes` of scripts/live-route.mjs), which refuses a longer
 * note outright. */
export const NOTE_BYTES_MAX = 16_000;
/** The most of a note the parts lists may take. One large exhibit's list is
 * about 5,600 bytes, and a note also carries what the learner said and what
 * was cut short. */
export const PARTS_NOTE_BYTES = 8_000;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/**
 * The parts lists of several exhibits for one note, inside `budget` bytes.
 * Exhibits are listed in full, in order, while there is room; one that no
 * longer fits gets a single line saying how many parts it has and how they
 * are named (they can still be pointed at), so a note that shows several
 * large exhibits at once, or lists everything again for a session that was
 * started over, never grows past what the relay accepts.
 */
export function partsWithin(
  exhibits: readonly PlanExhibit[],
  budget: number = PARTS_NOTE_BYTES,
): { id: string; parts: (ToldPart | string)[] }[] {
  let left = budget;
  const out: { id: string; parts: (ToldPart | string)[] }[] = [];
  for (const exhibit of exhibits) {
    let parts: (ToldPart | string)[];
    try {
      parts = partsForTutor(exhibit);
    } catch {
      continue;
    }
    if (!parts.length) continue;
    // As formatNote writes them: "name (description); ".
    const cost =
      20 +
      parts.reduce(
        (sum, part) =>
          sum +
          4 +
          bytesOf(
            typeof part === "string" ? part : part.name + part.description,
          ),
        0,
      );
    if (cost <= left) {
      left -= cost;
      out.push({ id: exhibit.id, parts });
      continue;
    }
    const names = partNames(exhibit);
    out.push({
      id: exhibit.id,
      parts: [
        `${names.length} parts, named like ${names[0]} to ${names[names.length - 1]}`,
      ],
    });
  }
  return out;
}

const range = (first: string, last: string) =>
  first === last ? first : `${first}..${last}`;

/**
 * A step-through figure listed the short way: its code lines and its steps
 * as ranges, and its cells as one pattern, not one entry per cell of every
 * step. Every name is still valid (`x4.f3c4` is cell 4 of step 3); only
 * what the tutor is told is shorter. Undefined for any other exhibit.
 */
function stepsListing(exhibit: PlanExhibit): string[] | undefined {
  const block = exhibit.block as {
    kind: string;
    frames?: { cells?: unknown[] }[];
  };
  if (block.kind !== "steps") return undefined;
  const frames = block.frames ?? [];
  const id = exhibit.id;
  const lines = exhibitParts(exhibit).filter((part) => /^L\d+$/.test(part.id));
  const out: string[] = [];
  if (lines.length)
    out.push(
      `${id}.${range(lines[0].id, lines[lines.length - 1].id)} (code lines; a blank line has no part)`,
    );
  if (frames.length)
    out.push(`${id}.${range("f1", `f${frames.length}`)} (steps)`);
  const counts = frames.map((frame) => frame.cells?.length ?? 0);
  const most = Math.max(0, ...counts);
  if (most > 0) {
    const same = counts.every((count) => count === most);
    const at = counts.findIndex((count) => count > 0) + 1;
    out.push(
      `each step has cells ${range("c1", `c${most}`)}${same ? "" : " (some steps have fewer)"}, named with the step: ${id}.f${at}c1 is cell 1 of step ${at}`,
    );
  }
  return out;
}

/**
 * What a note lists for exhibits that have just appeared: nothing unless
 * drawing is on (parts are only for pointing at), a step-through figure by
 * its pattern, and every other exhibit as `partsWithin` lists it.
 */
export function partsListing(
  drawing: boolean,
  exhibits: readonly PlanExhibit[],
  budget: number = PARTS_NOTE_BYTES,
): { id: string; parts: (ToldPart | string)[] }[] {
  if (!drawing) return [];
  const short = new Map<string, string[]>();
  for (const exhibit of exhibits) {
    try {
      const listed = stepsListing(exhibit);
      if (listed?.length) short.set(exhibit.id, listed);
    } catch {
      // An exhibit that cannot be read has no list.
    }
  }
  const spent = [...short.values()].reduce(
    (sum, parts) =>
      sum + 20 + parts.reduce((each, part) => each + 4 + bytesOf(part), 0),
    0,
  );
  const rest = partsWithin(
    exhibits.filter((exhibit) => !short.has(exhibit.id)),
    Math.max(0, budget - spent),
  );
  return exhibits.flatMap((exhibit) => {
    const parts = short.get(exhibit.id);
    return parts
      ? [{ id: exhibit.id, parts }]
      : (rest.find((each) => each.id === exhibit.id) ?? []);
  });
}

/** Each part's own label by its local id ("L3"), for saying what was marked. */
export function partLabels(exhibit: PlanExhibit): Map<string, string> {
  return new Map(exhibitParts(exhibit).map((part) => [part.id, part.label]));
}

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------

/** One exhibit as it is drawn, and what is needed to measure inside it. */
export interface PartScope {
  /** The exhibit's element on the stage. */
  root: Element;
  /** Its block, as the plan (or the scratch board) holds it. */
  block: { kind: string; change?: BoardChange };
  /** The top-left corner of the drawing layer in client pixels: rectangles
   * come back measured from it. `scale` is how many client pixels one of the
   * layer's own pixels takes (the page can be zoomed); 1 when absent. */
  origin: { left: number; top: number; scale?: number };
  /** Each part's label by local id. */
  labels?: ReadonlyMap<string, string>;
  /** The exhibit's title, the label of the exhibit as a whole. */
  title?: string;
  /** Turns a step-through figure to step `frame` (0-based). */
  goStep?(frame: number): void;
  /** A mark is being made (not measured again): a target that lies outside
   * the visible part of a panel that scrolls on its own (a long code line)
   * is scrolled into view inside that panel first. */
  reveal?: boolean;
  /** `document.createRange`, handed in by tests. */
  createRange?(): Range;
  /** How an element clips what is inside it (`getComputedStyle`), handed in
   * by tests. */
  styleOf?(el: Element): { overflowX?: string; overflowY?: string } | undefined;
}

export interface MeasuredTarget {
  /** The box around the whole target. */
  box: Rect;
  /** The rectangles of its lines of text, as the browser reports them (one
   * or more per line); empty when the target holds no text to follow. */
  lines: Rect[];
  /** What the target is, in the part's own words (or the quoted words). */
  label: string;
  /** For quoted words: in how many places they appear, after the places
   * that fit the quote best were picked (see `measureQuote`). More than one
   * and the words do not say which is meant: the rectangles are those of
   * the first, and the caller does not draw on it. */
  matches?: number;
  /** For quoted words: where they were found (the step a step-through
   * figure was on, the line or cell they are in, which of its occurrences).
   * Handed back to `measureTarget` when the mark is measured again, so the
   * mark stays on those words or goes, and never moves to another place
   * that happens to hold the same words. */
  place?: string;
  /** Measuring this target turned a step-through figure to another step. */
  turned?: boolean;
}

/** A target as found, before it is cut to what can be seen. */
interface Found extends MeasuredTarget {
  /** An element of the target, from which the panels it sits in are found. */
  el?: Element;
}

type Box = { left: number; top: number; width: number; height: number };

function toRect(box: Box, origin: PartScope["origin"]): Rect | undefined {
  const scale = origin.scale && origin.scale > 0 ? origin.scale : 1;
  const rect = {
    x: (box.left - origin.left) / scale,
    y: (box.top - origin.top) / scale,
    w: box.width / scale,
    h: box.height / scale,
  };
  return [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) &&
    rect.w > 0 &&
    rect.h > 0
    ? rect
    : undefined;
}

const rectOf = (el: Element, origin: PartScope["origin"]) =>
  toRect(el.getBoundingClientRect(), origin);

function rangeOf(scope: PartScope): Range | undefined {
  try {
    return scope.createRange
      ? scope.createRange()
      : typeof document !== "undefined"
        ? document.createRange()
        : undefined;
  } catch {
    return undefined;
  }
}

/** The rectangles of the text inside `el`, line by line. */
function textLines(scope: PartScope, el: Element): Rect[] {
  const range = rangeOf(scope);
  if (!range) return [];
  try {
    range.selectNodeContents(el);
    return [...range.getClientRects()].flatMap(
      (box) => toRect(box, scope.origin) ?? [],
    );
  } catch {
    return [];
  }
}

/** An element as a target: its box, and its text when `text` holds some. */
function measured(
  scope: PartScope,
  el: Element | null | undefined,
  label: string,
  text?: Element | null,
): Found | undefined {
  if (!el) return undefined;
  const box = rectOf(el, scope.origin);
  if (!box) return undefined;
  const lines = text ? textLines(scope, text) : [];
  const around = lines.length ? rectsUnion(lines) : undefined;
  // Text is narrower than the block that holds it (a code line runs the
  // width of the panel): the words are what is pointed at.
  return { box: around ?? box, lines, label, el };
}

/** Several elements as one target: the box around all of them. */
function measuredAll(
  scope: PartScope,
  els: readonly Element[],
  label: string,
  lines: Rect[] = [],
): Found | undefined {
  const box = rectsUnion(els.map((el) => rectOf(el, scope.origin)));
  return box ? { box, lines, label, el: els[0] } : undefined;
}

const attr = (name: string, value: string | number) =>
  `[${name}="${String(value)}"]`;

/** The step-through figure, turned to step `frame` (1-based) when it can be. */
function stepsAt(scope: PartScope, frame: number): Element | undefined {
  const figure = scope.root.querySelector("figure.lesson-steps");
  if (!figure) return undefined;
  if (figure.getAttribute("data-frame") !== String(frame))
    scope.goStep?.(frame - 1);
  return figure.getAttribute("data-frame") === String(frame)
    ? figure
    : undefined;
}

function boardPart(
  scope: PartScope,
  part: string,
  label: string,
): Found | undefined {
  if (!scope.block.change) return undefined;
  let elements: { id: string }[];
  try {
    elements = applyChange([], scope.block.change, "tutor");
  } catch {
    return undefined;
  }
  const groupsOf = (index: number) => [
    ...scope.root.querySelectorAll(attr("data-board-index", index)),
  ];
  const own = elements.flatMap((el, index) =>
    el.id === part ? groupsOf(index) : [],
  );
  if (own.length) return measuredAll(scope, own, label);
  // A frame nothing is drawn for (a figure's own id): everything inside it.
  const inside = elements.flatMap((el, index) =>
    el.id.startsWith(`${part}.`) ? groupsOf(index) : [],
  );
  return inside.length ? measuredAll(scope, inside, label) : undefined;
}

function svgPart(
  scope: PartScope,
  part: string,
  label: string,
): Found | undefined {
  const svg = scope.root.querySelector("svg.lesson-svg");
  // The renderer writes a figure's ids as "<its uid>-<id>", and the title's
  // as "<its uid>--title": the uid is read back from there.
  const titled = svg?.querySelector("title")?.getAttribute("id") ?? "";
  if (!svg || !titled.endsWith("--title")) return undefined;
  const id = `${titled.slice(0, -"--title".length)}-${part.replace(/[^\w-]/g, "_")}`;
  // A definition (a marker, a gradient) is never on screen.
  const el = [...svg.querySelectorAll("[id]")].find(
    (each) => each.getAttribute("id") === id && !each.closest("defs"),
  );
  return measured(scope, el, label);
}

function namedPart(
  scope: PartScope,
  part: string,
  label: string,
): Found | undefined {
  const find = (selector: string) => scope.root.querySelector(selector);
  const kind = scope.block.kind;
  if (kind === "board") return boardPart(scope, part, label);
  if (kind === "svg") return svgPart(scope, part, label);
  const line = /^L([1-9]\d*)$/.exec(part);
  if (line && (kind === "code" || kind === "steps")) {
    const el = find(attr("data-line", line[1]));
    const text = el?.querySelector(".lesson-line-text") ?? el;
    // A blank line has nothing on it to point at.
    if (!text || (text.textContent ?? "").trim() === "") return undefined;
    return measured(scope, el, label, text);
  }
  if (kind === "table") {
    const cell = /^r([1-9]\d*)c([1-9]\d*)$/.exec(part);
    if (cell) {
      const el = find(
        `td${attr("data-row", cell[1])}${attr("data-col", cell[2])}`,
      );
      return measured(scope, el, label, el);
    }
    const row = /^r([1-9]\d*)$/.exec(part);
    if (row)
      return measured(scope, find(`tr${attr("data-row", row[1])}`), label);
    const column = /^c([1-9]\d*)$/.exec(part);
    if (column) {
      // The whole column, as its name says: the heading and every cell
      // under it. Its lines of text are the cells' own, so an underline or a
      // highlight goes down the column and not along the table.
      const cells = [
        ...scope.root.querySelectorAll(
          `th${attr("data-col", column[1])}, td${attr("data-col", column[1])}`,
        ),
      ];
      if (!find(`th${attr("data-col", column[1])}`)) return undefined;
      return measuredAll(
        scope,
        cells,
        label,
        cells.flatMap((cell) => textLines(scope, cell)),
      );
    }
    return undefined;
  }
  if (kind === "steps") {
    const step = /^f([1-9]\d*)(?:c([1-9]\d*))?$/.exec(part);
    if (!step) return undefined;
    const figure = stepsAt(scope, Number(step[1]));
    if (!figure) return undefined;
    if (step[2] === undefined) {
      const caption = figure.querySelector(".lesson-steps-caption");
      return measured(scope, caption, label, caption);
    }
    const cell = figure.querySelector(
      `.lesson-cell${attr("data-cell", step[2])}`,
    );
    if (!cell || (cell as HTMLElement).hidden) return undefined;
    return measured(scope, cell, label);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Quoted words
// ---------------------------------------------------------------------------

/** Text that is in the page for a screen reader or as a line number, not as
 * something the learner sees the tutor point at; and a character wiped into
 * handwriting on the scratch board, whose words are found once in the text
 * beside them (src/board-ink.ts). */
const UNSEEN =
  '[hidden], [aria-hidden="true"], .lesson-sr, .lesson-line-no, .lesson-svg-text, .board-text-version, .board-ink-char, title, desc, defs, script, style';

/** What keeps words apart on the page besides white space: two letters in
 * different ones of these are never one word, and words quoted without a
 * space between them are not found running from one into the next. */
const CELL =
  "[data-line], [data-cell], [data-board-index], td, th, li, p, text, figcaption";

interface Letter {
  node: Node;
  offset: number;
  /** White space, a line break or the edge of a cell lies before it. */
  gap: boolean;
  /** The edge of a cell (a table cell, a code line) lies before it. */
  edge: boolean;
  /** The cell it is in (the exhibit itself when it is in none). */
  cell: Element;
}

/** Every character of the exhibit's visible text that is not white space,
 * in reading order, with where it sits and what lies before it. */
function letters(root: Element): { text: string; at: Letter[] } {
  const at: Letter[] = [];
  let text = "";
  let gap = false;
  let cell = root;
  let lastCell: Element | undefined;
  const walk = (node: Node) => {
    // 3: a text node; 1: an element.
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      for (let offset = 0; offset < value.length; offset++) {
        const ch = value[offset];
        if (/\s/.test(ch)) {
          gap = true;
          continue;
        }
        const edge = lastCell !== undefined && lastCell !== cell;
        text += ch;
        at.push({ node, offset, gap: gap || edge, edge, cell });
        gap = false;
        lastCell = cell;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const can = typeof el.matches === "function";
    if (el !== root && can && el.matches(UNSEEN)) return;
    if (can && el.matches("br")) gap = true;
    const outer = cell;
    if (el !== root && can && el.matches(CELL)) cell = el;
    for (const child of [...node.childNodes]) walk(child);
    cell = outer;
  };
  walk(root);
  return { text, at };
}

function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (
    let from = haystack.indexOf(needle);
    from >= 0;
    from = haystack.indexOf(needle, from + needle.length)
  )
    found.push(from);
  return found;
}

const WORD = /[\p{L}\p{N}_]/u;

/** One place the quoted words could be. */
interface Hit {
  start: number;
  /** How well the place fits the quote: 2 when its spaces fall where the
   * page's do, plus 1 when it is whole words (not the inside of a longer
   * one). */
  fit: number;
  /** Where it is, as `MeasuredTarget.place` says. */
  place: string;
}

/** The step a step-through figure is on, for words that change with it. */
function frameOf(cell: Element): string {
  const closest = (el: Element, selector: string) =>
    typeof el.closest === "function" ? el.closest(selector) : null;
  // The figure's code stays the same from step to step.
  if (closest(cell, "[data-line]")) return "";
  const figure = closest(cell, "figure.lesson-steps");
  if (!figure) return "";
  return figure.getAttribute("data-frame") ?? "";
}

/** Every place the quoted words could be, in reading order. */
function quoteHits(
  root: Element,
  quote: string,
): { hits: Hit[]; at: Letter[] } {
  // The quote without its white space, and where that white space was.
  let needle = "";
  const spaced: boolean[] = [];
  let pending = false;
  for (const ch of quote.trim()) {
    if (/\s/.test(ch)) {
      pending = true;
      continue;
    }
    for (let k = 0; k < ch.length; k++) spaced.push(k === 0 && pending);
    needle += ch;
    pending = false;
  }
  const { text, at } = letters(root);
  if (!needle) return { hits: [], at };
  const cells: Element[] = [];
  const cellKey = (cell: Element) => {
    const get = (name: string) => cell.getAttribute?.(name);
    if (cell === root) return "";
    if (get("data-line") != null) return `L${get("data-line")}`;
    if (get("data-cell") != null) return `C${get("data-cell")}`;
    if (get("data-board-index") != null) return `B${get("data-board-index")}`;
    if (get("data-col") != null)
      return `r${get("data-row") ?? 0}c${get("data-col")}`;
    if (!cells.includes(cell)) cells.push(cell);
    return `T${cells.indexOf(cell)}`;
  };
  const read = (haystack: string, wanted: string): Hit[] => {
    const seen = new Map<string, number>();
    const hits: Hit[] = [];
    for (const start of occurrences(haystack, wanted)) {
      // Lower-casing can change a string's length in a few scripts; a place
      // that no longer lines up with the page is not used.
      if (start + needle.length > at.length) continue;
      let apart = true;
      let fits = true;
      for (let k = 1; k < needle.length; k++) {
        const letter = at[start + k];
        // Words quoted as one run are never found running from one table
        // cell or code line into the next ("105" is not "10" beside "5").
        if (letter.edge && !spaced[k]) apart = false;
        if (letter.gap !== spaced[k]) fits = false;
      }
      if (!apart) continue;
      const end = start + needle.length;
      const whole =
        (!WORD.test(text[start]) ||
          start === 0 ||
          at[start].gap ||
          !WORD.test(text[start - 1])) &&
        (!WORD.test(text[end - 1]) ||
          end === at.length ||
          at[end].gap ||
          !WORD.test(text[end]));
      const first = at[start];
      const where = `${frameOf(first.cell)}/${cellKey(first.cell)}`;
      const nth = seen.get(where) ?? 0;
      seen.set(where, nth + 1);
      hits.push({
        start,
        fit: (fits ? 2 : 0) + (whole ? 1 : 0),
        place: `${where}/${nth}`,
      });
    }
    return hits;
  };
  let hits = read(text, needle);
  // As written when it can be, otherwise without regard to capitals.
  if (!hits.length) hits = read(text.toLowerCase(), needle.toLowerCase());
  return { hits, at };
}

function findQuote(
  scope: PartScope,
  quote: string,
  place?: string,
): Found | undefined {
  const { hits, at } = quoteHits(scope.root, quote);
  // The places that fit the quote best. A quote of "n" means the name n, not
  // the third letter of "function"; "is a" means those two words, not the
  // inside of "isArray". Only when no place fits well is a looser one used.
  const best = Math.max(-1, ...hits.map((hit) => hit.fit));
  const chosen = hits.filter((hit) => hit.fit === best);
  // Measured again: the same words where they were found, or nothing.
  const hit =
    place === undefined ? chosen[0] : hits.find((each) => each.place === place);
  if (!hit) return undefined;
  const length = quote.replace(/\s+/g, "").length;
  // One run per text node the words pass through. A single range from the
  // first letter to the last would also take in whatever lies between two
  // nodes and is not part of the words: a code panel's line numbers, text
  // kept for screen readers.
  const runs: { node: Node; from: number; to: number }[] = [];
  for (const letter of at.slice(hit.start, hit.start + length)) {
    const last = runs[runs.length - 1];
    if (last && last.node === letter.node) last.to = letter.offset + 1;
    else
      runs.push({
        node: letter.node,
        from: letter.offset,
        to: letter.offset + 1,
      });
  }
  const lines: Rect[] = [];
  try {
    for (const run of runs) {
      const range = rangeOf(scope);
      if (!range) return undefined;
      range.setStart(run.node, run.from);
      range.setEnd(run.node, run.to);
      for (const box of range.getClientRects()) {
        const rect = toRect(box, scope.origin);
        if (rect) lines.push(rect);
      }
    }
  } catch {
    return undefined;
  }
  const box = rectsUnion(lines);
  if (!box) return undefined;
  const parent = at[hit.start].node.parentNode;
  return {
    box,
    lines,
    label: quote.trim(),
    matches: place === undefined ? chosen.length : 1,
    place: hit.place,
    ...(parent && parent.nodeType === 1 ? { el: parent as Element } : {}),
  };
}

// ---------------------------------------------------------------------------
// What can be seen
// ---------------------------------------------------------------------------

type ClientBox = { left: number; top: number; right: number; bottom: number };

const CLIPS = new Set(["auto", "scroll", "hidden", "clip"]);
const SCROLLS = new Set(["auto", "scroll"]);

function styleOf(scope: PartScope, el: Element) {
  try {
    if (scope.styleOf) return scope.styleOf(el);
    return typeof getComputedStyle === "function"
      ? getComputedStyle(el)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The inside of an element in client pixels (its box without its border). */
function innerBox(el: Element): ClientBox | undefined {
  const box = el.getBoundingClientRect();
  if (!(box.width > 0) || !(box.height > 0)) return undefined;
  const html = el as HTMLElement;
  const scale = html.offsetWidth > 0 ? box.width / html.offsetWidth : 1;
  const left = box.left + (html.clientLeft || 0) * scale;
  const top = box.top + (html.clientTop || 0) * scale;
  return {
    left,
    top,
    right:
      html.clientWidth > 0
        ? left + html.clientWidth * scale
        : box.left + box.width,
    bottom:
      html.clientHeight > 0
        ? top + html.clientHeight * scale
        : box.top + box.height,
  };
}

/** The panels round `el` inside the exhibit that cut off what does not fit
 * (a code panel with a long line scrolls sideways), nearest first. */
function panels(
  scope: PartScope,
  el: Element | undefined,
): {
  el: Element;
  x: boolean;
  y: boolean;
  scrollX: boolean;
  scrollY: boolean;
}[] {
  const out: ReturnType<typeof panels> = [];
  for (
    let at: Node | null | undefined = el;
    at && at.nodeType === 1;
    at = at.parentNode
  ) {
    const style = styleOf(scope, at as Element);
    const x = CLIPS.has(style?.overflowX ?? "");
    const y = CLIPS.has(style?.overflowY ?? "");
    if (x || y)
      out.push({
        el: at as Element,
        x,
        y,
        scrollX: SCROLLS.has(style?.overflowX ?? ""),
        scrollY: SCROLLS.has(style?.overflowY ?? ""),
      });
    // The stage scrolls the exhibits themselves, and the marks with them.
    if (at === scope.root) break;
  }
  return out;
}

/** A target cut to what its panels show. Nothing when none of it shows: a
 * mark is never drawn outside the panel its target is in. */
function seen(scope: PartScope, found: Found | undefined): Found | undefined {
  if (!found) return undefined;
  const around = panels(scope, found.el);
  if (!around.length) return found;
  const scale =
    scope.origin.scale && scope.origin.scale > 0 ? scope.origin.scale : 1;
  let clip = {
    left: -Infinity,
    top: -Infinity,
    right: Infinity,
    bottom: Infinity,
  };
  for (const panel of around) {
    const box = innerBox(panel.el);
    if (!box) continue;
    if (panel.x)
      clip = {
        ...clip,
        left: Math.max(clip.left, box.left),
        right: Math.min(clip.right, box.right),
      };
    if (panel.y)
      clip = {
        ...clip,
        top: Math.max(clip.top, box.top),
        bottom: Math.min(clip.bottom, box.bottom),
      };
  }
  const cut = (rect: Rect): Rect | undefined => {
    const left = Math.max(rect.x, (clip.left - scope.origin.left) / scale);
    const top = Math.max(rect.y, (clip.top - scope.origin.top) / scale);
    const right = Math.min(
      rect.x + rect.w,
      (clip.right - scope.origin.left) / scale,
    );
    const bottom = Math.min(
      rect.y + rect.h,
      (clip.bottom - scope.origin.top) / scale,
    );
    // A sliver is not something to point at.
    return right - left > 0.5 && bottom - top > 0.5
      ? { x: left, y: top, w: right - left, h: bottom - top }
      : undefined;
  };
  const box = cut(found.box);
  if (!box) return undefined;
  const had = found.lines.length > 0;
  const lines = found.lines.flatMap((line) => cut(line) ?? []);
  if (had && !lines.length) return undefined;
  return { ...found, box, lines };
}

/** Scrolls the panels round a target, and only those, so that the target
 * shows: the tutor is about to mark it. The stage itself is left where the
 * learner put it. */
function reveal(scope: PartScope, found: Found | undefined) {
  if (!found?.el) return;
  const scale =
    scope.origin.scale && scope.origin.scale > 0 ? scope.origin.scale : 1;
  for (const panel of panels(scope, found.el)) {
    if (!panel.scrollX && !panel.scrollY) continue;
    const box = innerBox(panel.el);
    if (!box) continue;
    const el = panel.el as HTMLElement;
    const left = scope.origin.left + found.box.x * scale;
    const top = scope.origin.top + found.box.y * scale;
    const right = left + found.box.w * scale;
    const bottom = top + found.box.h * scale;
    const own =
      el.offsetWidth > 0
        ? el.getBoundingClientRect().width / el.offsetWidth
        : 1;
    // The least movement that brings it in; the start of something too
    // wide for the panel wins over its end.
    const shift = (lo: number, hi: number, from: number, to: number) =>
      lo < from ? lo - from : hi > to ? Math.min(hi - to, lo - from) : 0;
    const margin = 8 * own;
    if (panel.scrollX && typeof el.scrollLeft === "number") {
      const dx = shift(left - margin, right + margin, box.left, box.right);
      if (dx) el.scrollLeft += dx / own;
    }
    if (panel.scrollY && typeof el.scrollTop === "number") {
      const dy = shift(top - margin, bottom + margin, box.top, box.bottom);
      if (dy) el.scrollTop += dy / own;
    }
  }
}

/** The public form of a target: without the element it was found through. */
function plain(found: Found | undefined): MeasuredTarget | undefined {
  if (!found) return undefined;
  const { el, ...rest } = found;
  void el;
  return rest;
}

/**
 * Where quoted words sit on an exhibit.
 *
 * The words are looked for as written first and then without regard to
 * capitals. White space is free: a quote may run over a line break or from
 * one cell into the next, and may leave out spaces the page has. But of the
 * places found, the ones that fit best are kept: first those whose spaces
 * fall where the page's do and that are whole words, and a run of letters is
 * never found spanning two cells or two code lines unless the quote has a
 * space there. `matches` says how many such places there are; with more than
 * one the words do not say which is meant, and the caller does not draw.
 *
 * `place` (a `MeasuredTarget.place` from an earlier measuring) asks for the
 * words at that place only: undefined when they are no longer there.
 */
export function measureQuote(
  scope: PartScope,
  quote: string,
  place?: string,
): MeasuredTarget | undefined {
  return plain(seen(scope, findQuote(scope, quote, place)));
}

/**
 * Measures one target of a mark on the exhibit it names. `undefined` when
 * the part is not drawn or the words are not there.
 */
export function measureTarget(
  scope: PartScope,
  target: MarkTarget,
  place?: string,
): MeasuredTarget | undefined {
  let turned = false;
  const within: PartScope = scope.goStep
    ? {
        ...scope,
        goStep(frame) {
          const figure = scope.root.querySelector("figure.lesson-steps");
          const before = figure?.getAttribute("data-frame");
          scope.goStep?.(frame);
          if (figure?.getAttribute("data-frame") !== before) turned = true;
        },
      }
    : scope;
  const find = (): Found | undefined => {
    if (typeof target.quote === "string")
      return findQuote(within, target.quote, place);
    if (!target.part) {
      // The exhibit as a whole: its figure, or all of it.
      const body =
        scope.root.querySelector(".lesson-figure-body") ??
        scope.root.querySelector(".live-exhibit-body") ??
        scope.root;
      return measured(scope, body, scope.title ?? "");
    }
    return namedPart(
      within,
      target.part,
      scope.labels?.get(target.part) ?? target.part,
    );
  };
  try {
    let found = find();
    if (found && scope.reveal) {
      reveal(scope, found);
      found = find();
    }
    const got = plain(seen(scope, found));
    return got && turned ? { ...got, turned: true } : got;
  } catch {
    // A page that cannot be measured is a target that was not found.
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// What is printed on the stage
// ---------------------------------------------------------------------------

/** Where to look for what is printed, for `measureContent`. */
export interface ContentScope {
  /** Everything inside it is looked at. */
  root: Element;
  /** Left out, with everything in it (the drawing layer itself). */
  skip?: Element;
  /** The drawing layer's top-left corner in client pixels, and its scale
   * (as `PartScope.origin`). */
  origin: PartScope["origin"];
  /** `document.createRange`, handed in by tests. */
  createRange?(): Range;
}

/** What is never printed for the learner to see: text for a screen reader,
 * and an svg's own titles and definitions. Unlike `UNSEEN`, a line number
 * and the words of a hand-drawn board are ink on the page. */
const UNPRINTED =
  "[hidden], .lesson-sr, .lesson-svg-text, title, desc, defs, script, style, template, noscript";
/** Things measured by their box, not looked inside. */
const SOLID = "img, picture, canvas, video, iframe, input, textarea, select";
/** The drawn things of an svg figure. */
const SVG_INK =
  "text, path, line, polyline, polygon, rect, circle, ellipse, image, use, foreignObject";
/** More rectangles than this and the rest of the page is not looked at: a
 * label is placed among what was found first, which is what comes first in
 * the page. */
export const CONTENT_RECTS_MAX = 1500;
/** More word spaces than this are not measured: past them a run of text is
 * taken as having none, and a leader keeps off it. */
export const CONTENT_SPACES_MAX = 6000;
/** An svg shape covering more of its figure than this is its background. */
const BACKGROUND_SHARE = 0.5;
/** Rectangles thinner than this (an element hidden for a screen reader is
 * 1 px) are not something a label could cover. */
const SLIVER = 2;

/**
 * The boxes of what is printed inside `scope.root`, in the drawing layer's
 * pixels: one box per run of text on a line (its words, not the block they
 * are in, so the empty end of a short line is free), the box of each image
 * or control, and the box of each drawn shape or word of an svg figure (a
 * shape that fills most of its figure is its background and is left out).
 * A label is written clear of them where there is room. A run of text
 * carries its word spaces (`PrintedRect.gaps`): a leader that has to cross a
 * line goes through one, between the words, not through the letters. Cheap
 * enough to run once per drawing pass: at most `CONTENT_RECTS_MAX`
 * rectangles and `CONTENT_SPACES_MAX` spaces are read, and the rectangles on
 * one line are joined.
 */
export function measureContent(scope: ContentScope): PrintedRect[] {
  const raw: Rect[] = [];
  /** The raw boxes that are text, and the spaces between its words. */
  const texts = new Set<Rect>();
  const spaces: Rect[] = [];
  let range: Range | undefined;
  try {
    range = scope.createRange
      ? scope.createRange()
      : typeof document !== "undefined"
        ? document.createRange()
        : undefined;
  } catch {
    range = undefined;
  }
  const full = () => raw.length >= CONTENT_RECTS_MAX;
  const push = (box: Box | undefined, text = false) => {
    if (!box || full()) return;
    const rect = toRect(box, scope.origin);
    if (rect && rect.w >= SLIVER && rect.h >= SLIVER) {
      raw.push(rect);
      if (text) texts.add(rect);
    }
  };
  // The spaces of one text node, each as the box a range round it reports
  // (a space a line breaks at has no width there, and is left out).
  const measureSpaces = (node: Node, value: string) => {
    if (!range) return;
    for (const space of value.matchAll(/\s+/g)) {
      if (spaces.length >= CONTENT_SPACES_MAX) return;
      range.setStart(node, space.index);
      range.setEnd(node, space.index + space[0].length);
      for (const box of range.getClientRects()) {
        const rect = toRect(box, scope.origin);
        if (rect && rect.w >= 1 && rect.h >= SLIVER) spaces.push(rect);
      }
    }
  };
  const svgInk = (svg: Element) => {
    const whole = svg.getBoundingClientRect();
    const area = whole.width * whole.height;
    const walk = (node: Element) => {
      for (const child of [...node.children]) {
        if (full()) return;
        if (child.matches(UNPRINTED)) continue;
        if (child.matches(SVG_INK)) {
          const box = child.getBoundingClientRect();
          // The figure's backdrop is not ink: a label may go on it.
          if (area > 0 && box.width * box.height > area * BACKGROUND_SHARE)
            continue;
          push(box);
        } else walk(child);
      }
    };
    walk(svg);
  };
  const walk = (node: Node) => {
    if (full()) return;
    // 3: a text node; 1: an element.
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      if (!range || !value) return;
      // White space alone prints nothing, but may be the space between two
      // words set in different elements.
      if (/\S/.test(value))
        try {
          range.selectNodeContents(node);
          for (const box of range.getClientRects()) push(box, true);
        } catch {
          // A node that cannot be measured prints nothing a label can avoid.
        }
      try {
        measureSpaces(node, value);
      } catch {
        // Spaces that cannot be measured are not passed through.
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el === scope.skip) return;
    if (typeof el.matches === "function") {
      if (el !== scope.root && el.matches(UNPRINTED)) return;
      if (el.matches(SOLID)) {
        push(el.getBoundingClientRect());
        return;
      }
      if (el.localName === "svg") {
        svgInk(el);
        return;
      }
    }
    for (const child of [...node.childNodes]) walk(child);
  };
  try {
    walk(scope.root);
  } catch {
    // A page that cannot be measured has nothing to keep clear of.
    return [];
  }
  return lineRuns(raw).map((run) => {
    const inside = raw.filter((rect) => within(rect, run));
    if (!inside.some((rect) => texts.has(rect))) return run;
    const words = trimmed(run, spaces);
    return { ...words, gaps: runGaps(words, inside, spaces) };
  });
}

/**
 * A run of text without the white space at its start and end (a code line's
 * indent, the space a line breaks at): nothing is printed there, so a label
 * may sit and a leader pass in it without crossing the line. The run as it
 * is when white space would be all of it.
 */
function trimmed(run: Rect, spaces: readonly Rect[]): Rect {
  const middle = (rect: Rect) => rect.y + rect.h / 2;
  const level = spaces.filter(
    (space) => middle(space) >= run.y && middle(space) <= run.y + run.h,
  );
  let from = run.x;
  let to = run.x + run.w;
  // Spaces may stand side by side (a tab after spaces): cut while one more
  // reaches the edge.
  for (let cut = true; cut;) {
    cut = false;
    for (const space of level) {
      if (space.x <= from + 0.5 && space.x + space.w > from + 0.5) {
        from = space.x + space.w;
        cut = true;
      }
      if (space.x + space.w >= to - 0.5 && space.x < to - 0.5) {
        to = space.x;
        cut = true;
      }
    }
  }
  return to - from >= SLIVER ? { ...run, x: from, w: to - from } : run;
}

/** Whether a raw box was joined into `run` (it lies within it). */
const within = (rect: Rect, run: Rect) =>
  rect.x >= run.x - 0.5 &&
  rect.x + rect.w <= run.x + run.w + 0.5 &&
  rect.y >= run.y - 0.5 &&
  rect.y + rect.h <= run.y + run.h + 0.5;

/**
 * The empty stretches across a run of text, left to right: the word spaces
 * measured on its line, and the room between the pieces it was joined from,
 * kept only where nothing printed of the run covers them.
 */
function runGaps(
  run: Rect,
  pieces: readonly Rect[],
  spaces: readonly Rect[],
): RunGap[] {
  const middle = (rect: Rect) => rect.y + rect.h / 2;
  const found: RunGap[] = [];
  for (const space of spaces) {
    if (middle(space) < run.y || middle(space) > run.y + run.h) continue;
    const from = Math.max(space.x, run.x);
    const to = Math.min(space.x + space.w, run.x + run.w);
    if (to - from >= 1 && from > run.x && to < run.x + run.w)
      found.push({ x: from, w: to - from });
  }
  const sorted = [...pieces].sort((a, b) => a.x - b.x);
  let reached = run.x;
  for (const piece of sorted) {
    if (piece.x - reached >= 1)
      found.push({ x: reached, w: piece.x - reached });
    reached = Math.max(reached, piece.x + piece.w);
  }
  // A space the text nodes' boxes cover is still a space (a node's box runs
  // across its own spaces); room between pieces may overlap a space.
  found.sort((a, b) => a.x - b.x);
  const merged: RunGap[] = [];
  for (const gap of found) {
    const last = merged[merged.length - 1];
    if (last && gap.x <= last.x + last.w)
      last.w = Math.max(last.w, gap.x + gap.w - last.x);
    else merged.push({ ...gap });
  }
  return merged;
}
