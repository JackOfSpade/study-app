/**
 * The drawing layer of a live class (docs/LIVE_TUTOR_PLAN.md, "Drawing"): one
 * SVG over everything on the stage, on which the tutor's marks are drawn the
 * way a hand draws them, in time with the words.
 *
 * The layer is told which marks are up (`sync`) and works out the rest from
 * the page: each mark's targets are measured where they are now
 * (live-parts.ts), the shape and the hand's strokes come from live-marks.ts,
 * and the ink is revealed frame by frame along the pen's own timing. A mark
 * is a function of its key, the class's hand and the measured rectangles, so
 * after a resize or a re-render it is measured again and redrawn whole, the
 * same mark at the new place. A mark whose target is no longer on the page is
 * taken away, never left pointing at nothing.
 *
 * The layer sits inside the scrolling content, so marks scroll with what they
 * mark. It takes no pointer events (text under a mark can still be selected)
 * and is hidden from screen readers; what was marked is said in words through
 * `announce`, using the part's own label and nothing made up here, and the
 * words of a label are said as the tutor wrote them.
 *
 * A label's words are written where the page is empty (the margin, the end
 * of a short line, below the paragraph), clear of what is printed on the
 * stage, and joined to what they name by a leader when they had to go
 * further off; only with no room anywhere are they written over text. Words
 * a later mark lands on are never moved in one frame: like a teacher, the
 * layer wipes them out and writes them again, stroke by stroke, where they
 * are clear of it.
 *
 * A label's words are handwritten (src/hand/write.ts): they are strokes of the
 * mark's plan like any other, written letter by letter after the mark's own
 * strokes. A character the hand's alphabet has no letter for is set as text
 * and wiped in, left to right, at its moment in the writing.
 */
import type { MarkTarget } from "../scripts/lib/live-tutor.mjs";
import type { Rect } from "./hand/geometry";
import { HAND, createHand } from "./hand/hand";
import type { Hand } from "./hand/hand";
import { fullOutline, outlineAt } from "./hand/outline";
import { buildMark, crowds, otherMark, whyNotDrawn } from "./live-marks";
import type {
  BuildOptions,
  LiveMark,
  MarkDrawing,
  MeasuredMark,
  ShapeKind,
} from "./live-marks";
import { measureContent } from "./live-parts";
import type { MeasuredTarget } from "./live-parts";
import { setWipe } from "./scratch-ink";

const SVG_NS = "http://www.w3.org/2000/svg";
/** How long a cleared mark takes to fade, the same as the stylesheet's. */
export const MARK_FADE_MS = 180;
/** GUESS: how long a teacher takes to wipe out a note, left to right, that a
 * later mark landed on, before writing it again elsewhere. */
export const ERASE_MS = 420;
/** GUESS: the pause between the wipe and the pen starting the note again. */
export const REWRITE_PAUSE_MS = 160;

/** What the page found when it looked for a mark's targets. */
export interface MarkCheck {
  /** Targets that are not on the page. */
  missing: MarkTarget[];
  /** Quoted words that fit more than one place equally well: the words do
   * not say which is meant, so the mark is not drawn on any of them. */
  ambiguous: { target: MarkTarget; count: number }[];
  /** Every target is there and still nothing can be drawn (an arrow from a
   * thing to itself, a label with nowhere to go): why, for the tutor. Only
   * looked for when the mark's kind is given. */
  undrawable?: string;
}

/** More places than this for one quote, and the mark is not drawn. */
export const QUOTE_PLACES_TOLD = 1;

export interface OverlayDeps {
  /** The empty layer over the stage (the view's `overlayElement`). */
  layer: HTMLElement;
  /**
   * Measures one target where it is on the page now, in the layer's pixels.
   * `turn` lets a step-through figure be turned to the step that is named,
   * and a panel be scrolled to show the target (only when a mark is first
   * put up: a figure the learner has stepped on is left where they put it).
   * `place` is where quoted words were found before
   * (`MeasuredTarget.place`): they are measured there or not at all.
   */
  measure(
    target: MarkTarget,
    turn: boolean,
    place?: string,
  ): MeasuredTarget | undefined;
  reducedMotion(): boolean;
  /** Told when a mark was taken away because its target left the page. */
  onGone?(key: string): void;
  /** Says a sentence to a screen reader (a polite live region). */
  announce?(text: string): void;
  /** The sentence being spoken, so what it already says is not said twice. */
  caption?(): string;
  /**
   * What is printed on the stage, in the layer's pixels (live-parts.ts,
   * `measureContent`): a label is written in empty space clear of it. By
   * default everything beside the layer in its parent element is measured,
   * the layer itself left out. Read at most once per drawing pass, and only
   * when a mark with words is built.
   */
  content?(): Rect[];
  // Everything below has a working default; tests hand in stand-ins.
  now?(): number;
  frame?(fn: () => void): number;
  cancelFrame?(id: number): void;
  setTimer?(fn: () => void, ms: number): number;
  clearTimer?(id: number): void;
  /** Calls `fn` whenever the layer changes size; returns how to stop. */
  observe?(layer: HTMLElement, fn: () => void): () => void;
  create?(tag: string): SVGElement;
}

/** One mark as it stands on the layer, for tests and the tuning page. */
export interface DrawnMark {
  key: string;
  kind: LiveMark["kind"];
  /** The ink is all there. */
  done: boolean;
  /** Path data of each stroke as it is on the page now. */
  paths: string[];
  drawing: MarkDrawing;
}

export interface LiveOverlay {
  /** The class's hand, from its seed text (the voice id, or the class key). */
  setHand(seed: string): void;
  /** Whether a mark's targets are on the page; turns a step-through figure
   * to the step a target names (the marks of the step it left are taken
   * down). With the mark's `kind` it also says whether the mark can be
   * drawn at all. Draws nothing. */
  check(
    mark: Pick<LiveMark, "targets" | "from" | "to"> &
      Partial<Pick<LiveMark, "kind" | "text" | "side">>,
  ): MarkCheck;
  /** Draws one mark, beginning at `at` on the layer's clock (now when left
   * out). False when a target is not on the page: nothing is drawn. */
  draw(mark: LiveMark, at?: number): boolean;
  /** Makes the layer show exactly these marks: new ones are drawn (at once
   * when `settled`), ones no longer listed fade away. */
  sync(marks: readonly LiveMark[]): void;
  /** Takes away one mark by key, or all of them, with a short fade. */
  clear(key: string): void;
  /** Measures every mark again and redraws it whole where its target is now. */
  remeasure(): void;
  marks(): DrawnMark[];
  destroy(): void;
}

interface Entry {
  mark: LiveMark;
  /** The mark as data, to tell a changed mark from the same one. */
  same: string;
  group: SVGElement;
  paths: SVGElement[];
  /** The label's wiped characters, in the order of `drawing.label.wipes`. */
  wipes: SVGElement[];
  /** The group the label's strokes are in. */
  words?: SVGElement | undefined;
  /** How far into the mark each path was last painted: a stroke painted
   * whole is not worked out again. */
  painted: number[];
  drawing: MarkDrawing;
  bornAt: number;
  done: boolean;
  /** Where each quoted target was found when the mark was put up, in the
   * order of its targets: measured again, the words are looked for there
   * and nowhere else. */
  places: (string | undefined)[];
  /** The shapes its loops or boxes took, kept across a resize. */
  shapes: ShapeKind[];
  /** What it was last built from (the measured rectangles, the layer's
   * size, the hand): the same again, and nothing is rebuilt. */
  from: string;
  /** What its target was last measured as, with the hand but without the
   * layer's size: the same again, and its words stay where they were. */
  aim: string;
  /** What it was last built from, measured. */
  measured: MeasuredMark;
  /** The strokes before this one are whole whatever the clock says: the
   * mark's own ink, kept while its words are written again elsewhere. */
  whole: number;
  /** Its old words (and leader) being wiped out, and since when (the
   * layer's clock). */
  erasing?: { node: SVGElement; from: number } | undefined;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

const sameOf = (mark: LiveMark) =>
  JSON.stringify({ ...mark, settled: undefined });

function defaultObserve(layer: HTMLElement, fn: () => void) {
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => fn());
  observer.observe(layer);
  return () => observer.disconnect();
}

export function createLiveOverlay(deps: OverlayDeps): LiveOverlay {
  const now = deps.now ?? (() => performance.now());
  const frame =
    deps.frame ??
    ((fn) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(fn)
        : (setTimeout(fn, 16) as unknown as number));
  const cancelFrame =
    deps.cancelFrame ??
    ((id) =>
      typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame(id)
        : clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  const setTimer =
    deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms) as unknown as number);
  const clearTimer =
    deps.clearTimer ??
    ((id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  const create =
    deps.create ??
    ((tag: string) => document.createElementNS(SVG_NS, tag) as SVGElement);

  let hand: Hand = createHand("");
  let svg: SVGElement | undefined;
  let stopObserving: (() => void) | undefined;
  const entries = new Map<string, Entry>();
  const leaving = new Map<SVGElement, number>();
  let frameId: number | undefined;
  let remeasureId: number | undefined;
  let destroyed = false;

  /** The SVG is made when the first mark is: a class with no marks never
   * pays for it. */
  function root(): SVGElement {
    if (svg) return svg;
    svg = create("svg");
    svg.setAttribute("class", "live-marks");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    deps.layer.appendChild(svg);
    // The layer covers the stage's content: when that changes size (the
    // window, a new exhibit, an exhibit drawn again) every mark is measured
    // again. Asked for on the next frame, so one resize is one pass.
    stopObserving = (deps.observe ?? defaultObserve)(deps.layer, () => {
      if (remeasureId !== undefined || destroyed) return;
      remeasureId = frame(() => {
        remeasureId = undefined;
        remeasure();
      });
    });
    return svg;
  }

  function layerBounds(): Rect {
    const w = deps.layer.clientWidth || deps.layer.offsetWidth || 0;
    const h = deps.layer.clientHeight || deps.layer.offsetHeight || 0;
    // A layer that cannot be measured does not hem a label in.
    return { x: 0, y: 0, w: w > 0 ? w : 100_000, h: h > 0 ? h : 100_000 };
  }

  interface Measuring {
    measured?: MeasuredMark;
    found: MeasuredTarget[];
    check: MarkCheck;
    /** Where each quoted target was found, in the order of the targets. */
    places: (string | undefined)[];
    /** A step-through figure was turned to find a target. */
    turned: boolean;
  }

  function measureOnce(
    mark: Pick<LiveMark, "targets" | "from" | "to">,
    turn: boolean,
    places: readonly (string | undefined)[] | undefined,
  ): Measuring {
    const check: MarkCheck = { missing: [], ambiguous: [] };
    const found: MeasuredTarget[] = [];
    const foundAt: (string | undefined)[] = [];
    let turned = false;
    let at = 0;
    const one = (target: MarkTarget) => {
      const place = places?.[at++];
      const got = deps.measure(target, turn, place);
      foundAt.push(got?.place);
      if (got?.turned) turned = true;
      if (!got) {
        check.missing.push(target);
        return undefined;
      }
      found.push(got);
      if ((got.matches ?? 1) > QUOTE_PLACES_TOLD)
        check.ambiguous.push({ target, count: got.matches as number });
      return { box: got.box, lines: got.lines };
    };
    const targets = mark.targets.map(one);
    const from = mark.from ? one(mark.from) : undefined;
    const to = mark.to ? one(mark.to) : undefined;
    if (check.missing.length) return { found, check, places: foundAt, turned };
    return {
      measured: {
        targets: targets as MeasuredMark["targets"],
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      },
      found,
      check,
      places: foundAt,
      turned,
    };
  }

  function measureMark(
    mark: Pick<LiveMark, "targets" | "from" | "to">,
    turn: boolean,
    places?: readonly (string | undefined)[],
  ): Measuring {
    const first = measureOnce(mark, turn, places);
    if (!first.turned) return first;
    // A figure was turned while this mark's targets were being found: what
    // was measured before the turn may be of the step that has just left
    // (a mark naming two steps cannot be drawn on both). So everything is
    // measured once more with the figure where it now is.
    const settledOn = measureOnce(mark, false, places);
    return { ...settledOn, turned: true };
  }

  /** The labels of the marks that are up, which a new label keeps clear of. */
  function labelBoxes(except?: string): Rect[] {
    const boxes: Rect[] = [];
    for (const [key, entry] of entries) {
      const label = entry.drawing.label;
      if (key !== except && label)
        boxes.push({ x: label.x, y: label.y, w: label.w, h: label.h });
    }
    return boxes;
  }

  /** What is printed beside the layer, in its pixels: everything in the
   * layer's parent but the layer (the stage's exhibits). */
  function defaultContent(): Rect[] {
    const layer = deps.layer;
    const parent = layer.parentElement;
    if (!parent || typeof layer.getBoundingClientRect !== "function") return [];
    const box = layer.getBoundingClientRect();
    const own = layer.offsetWidth;
    return measureContent({
      root: parent,
      skip: layer,
      origin: {
        left: box.left,
        top: box.top,
        scale: own > 0 && box.width > 0 ? box.width / own : 1,
      },
    });
  }

  /** What is printed, read once per pass (`draw`, `remeasure`, `check`):
   * the page is the same page for every mark built in one pass, and a page
   * read between two writes lays itself out again. */
  let printed: Rect[] | undefined;
  function contentBoxes(): Rect[] {
    if (printed) return printed;
    try {
      printed = (deps.content ?? defaultContent)();
    } catch {
      printed = [];
    }
    return printed;
  }
  /** A new pass: the page may have changed since the last one. */
  const newPass = () => {
    printed = undefined;
  };

  /** The other marks up, as words being placed keep off them. */
  function otherMarks(except?: string) {
    return [...entries]
      .filter(([key]) => key !== except)
      .map(([, entry]) => otherMark(entry.drawing));
  }

  const buildOptions = (
    mark: Pick<LiveMark, "key" | "text">,
    shapes?: readonly ShapeKind[],
    keep?: BuildOptions["keep"],
  ) => ({
    bounds: layerBounds(),
    obstacles: labelBoxes(mark.key),
    // Only words are placed among the other marks.
    ...(mark.text ? { others: otherMarks(mark.key) } : {}),
    // Only words are placed among what is printed: a mark without any
    // never pays for reading the page.
    ...(mark.text ? { content: contentBoxes() } : {}),
    ...(shapes ? { shapes } : {}),
    ...(keep ? { keep } : {}),
  });

  function build(
    mark: LiveMark,
    measured: MeasuredMark,
    shapes?: readonly ShapeKind[],
    keep?: BuildOptions["keep"],
  ) {
    return buildMark(mark, measured, hand, buildOptions(mark, shapes, keep));
  }

  /** What a mark is built from, as text: the same text, the same mark.
   * Where its words went among the other labels and the printed page is
   * not part of it: something new printed elsewhere rebuilds nothing. The
   * layer's size is, so when the stage grows (a new exhibit) every mark is
   * rebuilt; words whose target did not move (`aimOf`) are then kept where
   * they were while that place is still clear, and placed afresh only when
   * something now lies under them or their target moved. */
  const fromOf = (measured: MeasuredMark) =>
    JSON.stringify([measured, layerBounds(), hand.seed]);
  const aimOf = (measured: MeasuredMark) =>
    JSON.stringify([measured, hand.seed]);

  function paint(entry: Entry, t: number) {
    const plan = entry.drawing.plan;
    const whole = t >= plan.duration;
    entry.paths.forEach((path, at) => {
      const stroke = plan.strokes[at];
      if (!stroke) return;
      const when = at < entry.whole ? Infinity : t;
      const end = stroke.points[stroke.points.length - 1]?.t ?? 0;
      // Finished when last painted, and still finished: nothing to redo
      // (a label is dozens of strokes, painted every frame).
      if ((entry.painted[at] ?? -Infinity) >= end && when >= end) return;
      const d =
        whole || when >= end ? fullOutline(stroke) : outlineAt(stroke, when);
      if (path.getAttribute("d") !== d) path.setAttribute("d", d);
      entry.painted[at] = when;
    });
    entry.drawing.label?.wipes.forEach((wipe, at) => {
      const node = entry.wipes[at];
      if (!node) return;
      const share =
        whole || t >= wipe.to
          ? 1
          : t <= wipe.from
            ? 0
            : (t - wipe.from) / Math.max(1, wipe.to - wipe.from);
      setWipe(node, share);
    });
    if (whole) entry.done = true;
  }

  /** Builds the mark's elements for its current drawing. */
  function dress(entry: Entry) {
    const { group, drawing, mark } = entry;
    for (const path of entry.paths) path.remove();
    for (const wipe of entry.wipes) wipe.remove();
    entry.painted = [];
    entry.words?.remove();
    entry.words = undefined;
    const label = drawing.label;
    const [wordsFrom, wordsTo] = label?.strokes ?? [0, 0];
    if (wordsTo > wordsFrom) {
      // The words' strokes share one group, so one rim goes round the
      // whole word and no stroke's rim covers another's ink.
      entry.words = create("g");
      entry.words.setAttribute("class", "live-mark-words");
    }
    entry.paths = drawing.plan.strokes.map((stroke, at) => {
      const path = create("path");
      const writing = at >= wordsFrom && at < wordsTo;
      path.setAttribute(
        "class",
        stroke.style === "marker"
          ? "live-mark-ink is-marker"
          : writing
            ? "live-mark-ink is-writing"
            : "live-mark-ink",
      );
      if (stroke.style === "marker")
        path.setAttribute("fill-opacity", String(HAND.marker.opacity));
      if (writing && entry.words) {
        if (!entry.words.parentNode) group.appendChild(entry.words);
        entry.words.appendChild(path);
      } else group.appendChild(path);
      return path;
    });
    entry.wipes = (label?.wipes ?? []).map((wipe) => {
      const text = create("text");
      const cx = round2(wipe.x + wipe.w / 2);
      const cy = round2(wipe.y + wipe.h / 2);
      text.setAttribute("class", "live-mark-text");
      text.setAttribute("x", String(cx));
      text.setAttribute("y", String(cy));
      text.setAttribute("font-size", String(round2(wipe.size)));
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("dominant-baseline", "central");
      if (label?.rotate) {
        const lx = round2(label.x + label.w / 2);
        const ly = round2(label.y + label.h / 2);
        text.setAttribute("transform", `rotate(${label.rotate} ${lx} ${ly})`);
      }
      // As text, whatever it holds: a label is never read as markup.
      text.textContent = wipe.text;
      setWipe(text, 0);
      group.appendChild(text);
      return text;
    });
    const b = drawing.bounds;
    group.setAttribute(
      "data-bounds",
      [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10).join(","),
    );
    group.setAttribute("data-verdict", drawing.verdict.verdict);
    group.setAttribute("class", `live-mark is-${mark.color}`);
    group.setAttribute("data-mark", mark.key);
    group.setAttribute("data-kind", mark.kind);
  }

  function tick() {
    frameId = undefined;
    if (destroyed) return;
    const t = now();
    let moving = false;
    for (const entry of entries.values()) {
      if (entry.erasing && erase(entry, t)) moving = true;
      if (entry.done) continue;
      paint(entry, t - entry.bornAt);
      if (!entry.done) moving = true;
    }
    if (moving) frameId = frame(tick);
  }

  /** Wipes a mark's old words out, left to right, as far as `t` has come;
   * false once they are gone. */
  function erase(entry: Entry, t: number): boolean {
    const erasing = entry.erasing;
    if (!erasing) return false;
    const share = (t - erasing.from) / ERASE_MS;
    if (share >= 1) {
      erasing.node.remove();
      entry.erasing = undefined;
      return false;
    }
    const gone = Math.round(Math.max(0, share) * 1000) / 10;
    const style = gone > 0 ? `clip-path: inset(0 0 0 ${gone}%)` : "";
    if ((erasing.node.getAttribute("style") ?? "") !== style) {
      if (style) erasing.node.setAttribute("style", style);
      else erasing.node.removeAttribute("style");
    }
    return true;
  }

  function remove(entry: Entry, fade: boolean) {
    entries.delete(entry.mark.key);
    const group = entry.group;
    if (!fade || deps.reducedMotion()) {
      group.remove();
      return;
    }
    group.setAttribute(
      "class",
      `${group.getAttribute("class") ?? "live-mark"} is-leaving`,
    );
    const id = setTimer(() => {
      leaving.delete(group);
      group.remove();
    }, MARK_FADE_MS);
    leaving.set(group, id);
  }

  /** What the tutor marked, in the parts' own labels, and what it wrote, for
   * a screen reader: each said only when the sentence being spoken does not
   * already say it. */
  function say(found: readonly MeasuredTarget[], written?: string) {
    if (!deps.announce) return;
    const labels = found
      .map((target) => target.label.trim())
      .filter((label, at, all) => label && all.indexOf(label) === at);
    const caption = (deps.caption?.() ?? "").toLowerCase();
    const told = (words: string) => caption.includes(words.toLowerCase());
    const marked = labels.length && !labels.every(told) ? labels : [];
    const words = written?.trim();
    const wrote = words && !told(words) ? words : undefined;
    if (marked.length && wrote)
      deps.announce(
        `Your tutor marked: ${marked.join(", ")}, and wrote: ${wrote}`,
      );
    else if (marked.length)
      deps.announce(`Your tutor marked: ${marked.join(", ")}`);
    else if (wrote) deps.announce(`Your tutor wrote: ${wrote}`);
  }

  function draw(mark: LiveMark, at?: number): boolean {
    if (destroyed) return false;
    const old = entries.get(mark.key);
    if (old) remove(old, false);
    // A mark that is put up turns a step-through figure to the step it
    // names, whether it is drawn now or shown already drawn (a recording
    // moved to this place, a class picked up again): `settled` only decides
    // that it appears whole and is not announced. Only a mark that is
    // already up is measured without turning anything (`remeasure`).
    const { measured, found, check, places, turned } = measureMark(mark, true);
    // The figure was turned: the marks of the step it left go with it.
    if (turned) remeasure();
    // A figure turned or a panel scrolled to show the target: what is
    // printed is read afresh.
    newPass();
    // Quoted words that could be in several places are not guessed at.
    if (check.ambiguous.length) return false;
    // The same mark put up again keeps the shape it had.
    const shapes = old && old.same === sameOf(mark) ? old.shapes : undefined;
    const drawing = measured ? build(mark, measured, shapes) : undefined;
    if (!measured || !drawing) return false;
    const whole = mark.settled === true || deps.reducedMotion();
    const group = create("g");
    const entry: Entry = {
      mark,
      same: sameOf(mark),
      group,
      paths: [],
      wipes: [],
      painted: [],
      drawing,
      bornAt: at ?? now(),
      done: false,
      places,
      shapes: drawing.shapes,
      from: fromOf(measured),
      aim: aimOf(measured),
      measured,
      whole: 0,
    };
    dress(entry);
    root().appendChild(group);
    entries.set(mark.key, entry);
    if (whole) paint(entry, Infinity);
    else {
      paint(entry, now() - entry.bornAt);
      if (!entry.done && frameId === undefined) frameId = frame(tick);
    }
    // Words of a mark already up that this one now lies on (its target or
    // its ink under them, its ink on their leader) are written again where
    // they are clear of it.
    respace(entry);
    // A mark that is new is said in words, drawn stroke by stroke or not.
    if (!mark.settled) say(found, drawing.label?.text);
    return true;
  }

  /** Places again the words of every other mark that `by` lies on. Words
   * not yet begun are simply written in the new place. Words already on
   * the board are never moved in one frame: a teacher wipes them out, left
   * to right, and writes them again stroke by stroke where they are clear
   * (the mark's own ink stays as it is). Shown whole (settled, or with
   * reduced motion), they are whole at the new place at once. */
  function respace(by: Entry) {
    const other = otherMark(by.drawing);
    for (const entry of [...entries.values()]) {
      if (entry === by || !crowds(entry.drawing, other)) continue;
      const drawing = build(entry.mark, entry.measured, entry.shapes);
      if (!drawing) continue;
      const was = entry.drawing.label;
      const t = now() - entry.bornAt;
      const begun =
        was !== undefined &&
        (entry.done ||
          t >= (entry.drawing.plan.strokes[was.strokes[0]]?.points[0]?.t ?? 0));
      const instant =
        entry.mark.settled === true || deps.reducedMotion() || !begun;
      if (instant) {
        entry.drawing = drawing;
        dress(entry);
        paint(entry, entry.done ? Infinity : t);
        continue;
      }
      // The same words in the same place: nothing to write again.
      const words = (one: MarkDrawing) =>
        JSON.stringify(
          one.label ? one.plan.strokes.slice(one.label.strokes[0]) : [],
        );
      if (words(drawing) === words(entry.drawing)) continue;
      rewrite(entry, drawing);
    }
  }

  /** Wipes out a mark's words (and leader) where they are and writes them
   * again, stroke by stroke, as `drawing` has them. */
  function rewrite(entry: Entry, drawing: MarkDrawing) {
    const at = now();
    const [from] = entry.drawing.label?.strokes ?? [entry.paths.length];
    // The old words, their leader and their wiped-in characters are moved
    // into a group of their own, which is wiped out.
    entry.erasing?.node.remove();
    const node = create("g");
    node.setAttribute("class", "live-mark-erasing");
    const kept = entry.paths.slice(0, from);
    const old = [
      ...(entry.words ? [entry.words] : []),
      ...entry.paths
        .slice(from)
        .filter((path) => path.parentNode !== entry.words),
      ...entry.wipes,
    ];
    for (const one of old) {
      one.remove();
      node.appendChild(one);
    }
    entry.paths = kept;
    entry.wipes = [];
    entry.words = undefined;
    entry.group.appendChild(node);
    entry.erasing = { node, from: at };
    entry.drawing = drawing;
    dress(entry);
    // The mark's own ink stays whole; the words begin once the old ones
    // are wiped out.
    const words = drawing.label?.strokes[0] ?? drawing.plan.strokes.length;
    entry.whole = words;
    const begins =
      drawing.plan.strokes[words]?.points[0]?.t ?? drawing.plan.duration;
    entry.bornAt = at + ERASE_MS + REWRITE_PAUSE_MS - begins;
    entry.done = false;
    paint(entry, at - entry.bornAt);
    erase(entry, at);
    if (frameId === undefined) frameId = frame(tick);
  }

  function remeasure(force = false) {
    if (destroyed) return;
    // Every mark is measured first and only then is anything rebuilt:
    // reading the page between two writes makes it lay itself out again
    // each time, once per mark.
    const read = [...entries.values()].map((entry) => ({
      entry,
      measured: measureMark(entry.mark, false, entry.places).measured,
    }));
    // What is printed is read when the first mark with words is rebuilt,
    // and that once serves the whole pass.
    newPass();
    for (const { entry, measured } of read) {
      if (entries.get(entry.mark.key) !== entry) continue;
      const from = measured ? fromOf(measured) : "";
      // Where it was, as it was: nothing to do (this runs on every click
      // and key press on the stage).
      if (measured && !force && from === entry.from) continue;
      const aim = measured ? aimOf(measured) : "";
      const was = entry.drawing.label;
      // Its target did not move: its words stay put if they still can.
      const keep =
        !force && was && aim === entry.aim
          ? { x: was.x, y: was.y, side: was.side }
          : undefined;
      const drawing = measured
        ? build(entry.mark, measured, entry.shapes, keep)
        : undefined;
      if (!drawing || !measured) {
        // Its target has left the page: the mark goes with it.
        remove(entry, false);
        deps.onGone?.(entry.mark.key);
        continue;
      }
      entry.drawing = drawing;
      entry.from = from;
      entry.measured = measured;
      entry.aim = aim;
      // Words being wiped out where the page no longer is go at once.
      entry.erasing?.node.remove();
      entry.erasing = undefined;
      dress(entry);
      // A mark still being drawn carries on along its new path; a finished
      // one is simply whole at the new place.
      paint(entry, entry.done ? Infinity : now() - entry.bornAt);
    }
  }

  return {
    setHand(seed) {
      const next = createHand(seed);
      if (next.seed === hand.seed) return;
      hand = next;
      remeasure(true);
    },
    check(mark) {
      const { measured, check, turned } = measureMark(mark, true);
      // The figure was turned for this mark: the marks of the step it left
      // are no longer about what they are drawn on.
      if (turned) remeasure();
      if (measured && mark.kind && !check.ambiguous.length) {
        newPass();
        const why = whyNotDrawn(
          { key: "check", color: "accent", ...mark, kind: mark.kind },
          measured,
          hand,
          buildOptions({ key: "check", text: mark.text }),
        );
        if (why) check.undrawable = why;
      }
      return check;
    },
    draw,
    sync(marks) {
      if (destroyed) return;
      const wanted = new Map(marks.map((mark) => [mark.key, mark]));
      for (const entry of [...entries.values()]) {
        const mark = wanted.get(entry.mark.key);
        if (!mark) remove(entry, true);
        // The same key holding another mark: a different class's books.
        else if (sameOf(mark) !== entry.same) remove(entry, false);
      }
      for (const mark of marks) {
        if (entries.has(mark.key)) continue;
        if (!draw(mark)) deps.onGone?.(mark.key);
      }
    },
    clear(key) {
      for (const entry of [...entries.values()])
        if (key === "all" || entry.mark.key === key) remove(entry, true);
    },
    remeasure: () => remeasure(),
    marks: () =>
      [...entries.values()].map((entry) => ({
        key: entry.mark.key,
        kind: entry.mark.kind,
        done: entry.done,
        paths: entry.paths.map((path) => path.getAttribute("d") ?? ""),
        drawing: entry.drawing,
      })),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (frameId !== undefined) cancelFrame(frameId);
      if (remeasureId !== undefined) cancelFrame(remeasureId);
      for (const id of leaving.values()) clearTimer(id);
      leaving.clear();
      stopObserving?.();
      entries.clear();
      svg?.remove();
      svg = undefined;
    },
  };
}
