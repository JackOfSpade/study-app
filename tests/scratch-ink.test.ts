import assert from "node:assert/strict";
import test from "node:test";
import { applyChange } from "../scripts/lib/board-schema.mjs";
import { boardSvg } from "../src/board-figure";
import { BOARD_INK, createBoardInk, touchedInOrder } from "../src/board-ink";
import type { ElementInk } from "../src/board-ink";
import { createHand } from "../src/hand/hand";
import type { LessonNode } from "../src/lesson-figures";
import { createScratchInk, playOptions, setWipe } from "../src/scratch-ink";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

// ---------------------------------------------------------------------------
// A tiny page: elements with attributes and [name="value"] selectors.
// ---------------------------------------------------------------------------

class El {
  attrs = new Map<string, string>();
  children: El[] = [];
  constructor(public tag: string) {}
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
  }
  hasAttribute(name: string) {
    return this.attrs.has(name);
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  querySelectorAll(selector: string): El[] {
    const m = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector);
    if (!m) throw new Error(`unsupported selector ${selector}`);
    const out: El[] = [];
    const walk = (el: El) => {
      for (const child of el.children) {
        if (child.attrs.get(m[1]) === m[2]) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}
/** The tiny page handed in where a real one would be. */
const page = (el: El) => el as unknown as ParentNode;

function fromTree(node: LessonNode): El {
  const el = new El(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    el.attrs.set(name, value);
  for (const child of node.children ?? []) el.children.push(fromTree(child));
  return el;
}
const nodes = (root: El) => {
  const out: El[] = [];
  const walk = (el: El) => {
    out.push(el);
    el.children.forEach(walk);
  };
  walk(root);
  return out;
};

// ---------------------------------------------------------------------------
// A clock and frames under the test's control.
// ---------------------------------------------------------------------------

function fakeTime(start = 1000) {
  let time = start;
  let nextId = 1;
  const pending = new Map<number, () => void>();
  const cancelled: number[] = [];
  return {
    now: () => time,
    frame(fn: () => void) {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    cancelFrame(id: number) {
      cancelled.push(id);
      pending.delete(id);
    },
    pending: () => pending.size,
    cancelled,
    /** Moves the clock to `to`, running the frames that were waiting. */
    to(to: number) {
      time = to;
      const run = [...pending.values()];
      pending.clear();
      for (const fn of run) fn();
    },
    get time() {
      return time;
    },
  };
}

// ---------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------

const hand = createHand("scratch-under-test");
const scene = (...elements: J[]): J[] =>
  applyChange([], { ops: [{ op: "add", elements }] }, "tutor");
const rect = (id: string, extra: J = {}): J => ({
  id,
  type: "rect",
  x: 100,
  y: 100,
  w: 200,
  h: 100,
  ...extra,
});
const words = (id: string, text: string, y = 400): J => ({
  id,
  type: "text",
  x: 100,
  y,
  text,
});

const boardInk = createBoardInk(hand);
/** The board drawn whole, as the page would have it, and its ink. */
function render(board: J[]): { root: El; elements: ElementInk[] } {
  boardInk.reset();
  const svg = boardSvg(board, { uid: "u", title: "t", ink: boardInk.ink });
  return { root: fromTree(svg), elements: boardInk.elements() };
}

/** The nodes of one piece of one element. */
function pieceNodes(root: El, index: number, piece: number) {
  const mine = root
    .querySelectorAll(`[data-board-index="${index}"]`)
    .flatMap((g) => g.querySelectorAll(`[data-ink="${piece}"]`));
  return {
    paths: mine.filter((n) => !n.hasAttribute("data-wipe")),
    wipes: mine.filter((n) => n.hasAttribute("data-wipe")),
  };
}

type State = "blank" | "partial" | "whole";
/** How far one piece is drawn, against the whole drawing `whole`. */
function stateOf(root: El, whole: El, index: number, piece: number): State {
  const now = pieceNodes(root, index, piece);
  const full = pieceNodes(whole, index, piece);
  const ds = now.paths.map((p) => p.getAttribute("d") ?? "");
  const fullDs = full.paths.map((p) => p.getAttribute("d") ?? "");
  const styles = now.wipes.map((w) => w.getAttribute("style"));
  const blank =
    ds.every((d) => d === "") &&
    styles.every((s) => s === "clip-path: inset(0 100% 0 0)");
  if (blank) return "blank";
  const done =
    ds.every((d, k) => d === fullDs[k]) && styles.every((s) => s === null);
  return done ? "whole" : "partial";
}

/** Every piece of a drawing, in the order given, as [index, piece]. */
const piecesOf = (elements: ElementInk[], order: string[]) =>
  [...elements]
    .sort(
      (a, z) =>
        (order.indexOf(a.id) + 1 || Infinity) -
          (order.indexOf(z.id) + 1 || Infinity) || a.index - z.index,
    )
    .flatMap((el) => el.pieces.map((_, k) => [el.index, k] as const));

const allWhole = (root: El, whole: El, elements: ElementInk[]) =>
  elements.every((el) =>
    el.pieces.every((_, k) => stateOf(root, whole, el.index, k) === "whole"),
  );

const STEP = 5;

/** Runs the clock in steps, noting when each piece first shows ink and when
 * it is whole. */
function watch(
  time: ReturnType<typeof fakeTime>,
  root: El,
  whole: El,
  list: readonly (readonly [number, number])[],
  until: number,
) {
  const began = new Map<string, number>();
  const done = new Map<string, number>();
  const note = () => {
    for (const [index, k] of list) {
      const key = `${index}:${k}`;
      const state = stateOf(root, whole, index, k);
      if (state !== "blank" && !began.has(key)) began.set(key, time.time);
      if (state === "whole" && !done.has(key)) done.set(key, time.time);
    }
  };
  note();
  while (time.time < until) {
    time.to(time.time + STEP);
    note();
  }
  return { began, done };
}

// ---------------------------------------------------------------------------
// Drawing in
// ---------------------------------------------------------------------------

test("new ink starts blank and is drawn in, piece after piece, in order", () => {
  const board = scene(rect("a", { label: "Client" }), words("t", "Hi there"));
  const { root, elements } = render(board);
  const whole = render(board).root;
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  // The change wrote t first, then a.
  ink.play(page(root), elements, { order: ["t", "a"], settled: false });
  const list = piecesOf(elements, ["t", "a"]);
  assert.deepEqual(list, [
    [1, 0],
    [0, 0],
    [0, 1],
    [0, 2],
  ]);
  // Nothing but the very first touch of the pen shows yet.
  for (const [index, k] of list.slice(1))
    assert.equal(stateOf(root, whole, index, k), "blank", `${index}:${k}`);
  assert.notEqual(stateOf(root, whole, 1, 0), "whole");
  assert.ok(ink.drawing());
  assert.equal(time.pending(), 1);

  const total = elements
    .flatMap((e) => e.pieces)
    .reduce((sum, p) => sum + p.duration + 300, 0);
  const { began, done } = watch(time, root, whole, list, time.time + total);
  const keys = list.map(([i, k]) => `${i}:${k}`);
  for (const key of keys) {
    assert.ok(began.has(key), `${key} never began`);
    assert.ok(done.has(key), `${key} never finished`);
  }
  // One after another: each piece begins after the one before is whole, with
  // the pen lifted between them (longer between elements).
  for (let k = 1; k < keys.length; k++) {
    const gap = began.get(keys[k])! - done.get(keys[k - 1])!;
    const between = keys[k][0] === keys[k - 1][0];
    const least = between
      ? BOARD_INK.piecePenUpMs[0]
      : BOARD_INK.elementPenUpMs[0];
    assert.ok(gap >= least - STEP, `${keys[k - 1]} -> ${keys[k]}: gap ${gap}`);
  }
  // Pieces fill over time, not at once.
  const outline = elements[0].pieces[0];
  assert.ok(
    done.get("0:0")! - began.get("0:0")! >= outline.duration * 0.5,
    "the outline took its time",
  );
  assert.ok(allWhole(root, whole, elements));
  assert.equal(ink.drawing(), false);
  assert.equal(time.pending(), 0, "no frames once everything is drawn");
});

test("elements the order does not name follow in the board's order", () => {
  const board = scene(rect("a"), rect("b", { y: 300 }), words("c", "x"));
  const { root, elements } = render(board);
  const whole = render(board).root;
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  ink.play(page(root), elements, { order: ["c"], settled: false });
  const list = piecesOf(elements, ["c"]);
  assert.deepEqual(
    list.map(([index]) => index),
    [2, 0, 0, 1, 1],
  );
  const { began } = watch(time, root, whole, list, time.time + 8000);
  const starts = list.map(([i, k]) => began.get(`${i}:${k}`)!);
  for (let k = 1; k < starts.length; k++) assert.ok(starts[k] > starts[k - 1]);
});

test("a fill and a backing are wiped in, from hidden to no style", () => {
  const board = scene(rect("a"), rect("b", { x: 600 }), {
    id: "c",
    type: "connector",
    from: "a",
    to: "b",
    label: "calls",
  });
  const { root, elements } = render(board);
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  ink.play(page(root), elements, { order: [], settled: false });
  const fill = pieceNodes(root, 0, 1).wipes[0];
  const backing = pieceNodes(root, 2, 1).wipes[0];
  assert.equal(fill.getAttribute("style"), "clip-path: inset(0 100% 0 0)");
  assert.equal(backing.getAttribute("style"), "clip-path: inset(0 100% 0 0)");
  const seen = new Set<string | null>();
  for (let k = 0; k < 2000 && ink.drawing(); k++) {
    time.to(time.time + STEP);
    seen.add(fill.getAttribute("style"));
  }
  // Part way: a share shown from the left.
  assert.ok(
    [...seen].some(
      (s) =>
        s !== null && /^clip-path: inset\(0 [1-9]\d?(\.\d)?% 0 0\)$/.test(s),
    ),
    [...seen].join(" | "),
  );
  assert.equal(fill.hasAttribute("style"), false);
  assert.equal(backing.hasAttribute("style"), false);
});

test("drawn again mid-draw: ink carries on where it was", () => {
  const board = scene(rect("a", { label: "Client" }), words("t", "Hello"));
  const whole = render(board).root;
  const time = fakeTime();
  const once = render(board);
  const steady = createScratchInk({ reducedMotion: () => false, ...time });
  steady.play(page(once.root), once.elements, { order: [], settled: false });
  const twice = render(board);
  const again = createScratchInk({ reducedMotion: () => false, ...time });
  again.play(page(twice.root), twice.elements, { order: [], settled: false });

  time.to(time.time + 400);
  // The board is drawn again (the same board) half way through the outline.
  const fresh = render(board);
  again.play(page(fresh.root), fresh.elements, { order: [], settled: false });
  const ds = (root: El) =>
    nodes(root)
      .filter((n) => n.hasAttribute("data-ink"))
      .map((n) => `${n.getAttribute("d")}|${n.getAttribute("style")}`);
  assert.deepEqual(ds(fresh.root), ds(once.root));
  assert.notEqual(stateOf(fresh.root, whole, 0, 0), "whole");
  for (let k = 0; k < 600 && steady.drawing(); k++) {
    time.to(time.time + 7);
    assert.deepEqual(ds(fresh.root), ds(once.root));
  }
  assert.equal(again.drawing(), false);
  assert.ok(allWhole(fresh.root, whole, fresh.elements));
});

test("drawn again when done: known ink stays whole, only new ink is drawn", () => {
  const first = scene(rect("a", { label: "Client" }));
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(first);
  ink.play(page(one.root), one.elements, { order: ["a"], settled: false });
  for (let k = 0; k < 2000 && ink.drawing(); k++) time.to(time.time + STEP);
  assert.equal(ink.drawing(), false);

  const second = [...first, ...scene(words("t", "new words"))];
  const two = render(second);
  const whole = render(second).root;
  ink.play(page(two.root), two.elements, { order: ["t"], settled: false });
  for (let k = 0; k < 3; k++)
    assert.equal(stateOf(two.root, whole, 0, k), "whole", `a piece ${k}`);
  assert.equal(stateOf(two.root, whole, 1, 0), "partial");
  assert.ok(ink.drawing());
  for (let k = 0; k < 2000 && ink.drawing(); k++) time.to(time.time + STEP);
  assert.ok(allWhole(two.root, whole, two.elements));
});

test("new ink waits for what is still being drawn", () => {
  const first = scene(rect("a", { label: "A long label here" }));
  const second = [...first, ...scene(words("t", "next"))];
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(first);
  ink.play(page(one.root), one.elements, { order: ["a"], settled: false });
  const busyUntil =
    time.time +
    one.elements[0].pieces.reduce((sum, p) => sum + p.duration, 0) +
    2 * BOARD_INK.piecePenUpMs[0];
  time.to(time.time + 100);
  const two = render(second);
  const whole = render(second).root;
  ink.play(page(two.root), two.elements, { order: ["t"], settled: false });
  const list = piecesOf(two.elements, ["a", "t"]);
  const { began, done } = watch(time, two.root, whole, list, time.time + 9000);
  assert.ok(began.get("1:0")! >= busyUntil, "t waited for a");
  assert.ok(began.get("1:0")! >= done.get("0:2")!);
});

test("a board shown whole leaves nothing queued for the next change", () => {
  const first = scene(rect("a", { label: "A long label here" }));
  const second = [...first, ...scene(words("t", "next"))];
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(first);
  ink.play(page(one.root), one.elements, { order: ["a"], settled: false });
  time.to(time.time + 50);
  // A seek: the same board, settled, while it was still being drawn.
  const shown = render(first);
  ink.play(page(shown.root), shown.elements, { order: [], settled: true });
  time.to(time.time + 50);
  const two = render(second);
  const whole = render(second).root;
  const start = time.time;
  ink.play(page(two.root), two.elements, { order: ["t"], settled: false });
  const { began } = watch(time, two.root, whole, [[1, 0]], start + 2000);
  assert.ok(
    began.get("1:0")! <= start + BOARD_INK.elementPenUpMs[1] + STEP,
    "the new words start at once",
  );
});

test("ink removed while it waited gives its time back", () => {
  const big = scene(rect("a", { label: "A long label here" }));
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(big);
  ink.play(page(one.root), one.elements, { order: ["a"], settled: false });
  time.to(time.time + 50);
  // The box is gone; new words take its place at once.
  const other = scene(words("t", "next"));
  const two = render(other);
  const whole = render(other).root;
  const start = time.time;
  ink.play(page(two.root), two.elements, { order: ["t"], settled: false });
  const { began } = watch(time, two.root, whole, [[0, 0]], start + 2000);
  assert.ok(began.get("0:0")! <= start + STEP);
});

test("settled and reduced motion show everything whole at once", () => {
  const board = scene(
    rect("a", { label: "Client", emphasis: "cross" }),
    words("t", "a→b"),
    { id: "l", type: "line", x1: 0, y1: 500, x2: 300, y2: 500, dash: true },
  );
  const whole = render(board).root;
  for (const [settled, reduced] of [
    [true, false],
    [false, true],
  ]) {
    const time = fakeTime();
    const ink = createScratchInk({ reducedMotion: () => reduced, ...time });
    const { root, elements } = render(board);
    ink.play(page(root), elements, { order: [], settled });
    assert.ok(allWhole(root, whole, elements));
    assert.equal(ink.drawing(), false);
    assert.equal(time.pending(), 0);
  }
  // A settled play while drawing stops the drawing and shows it whole.
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const moving = render(board);
  ink.play(page(moving.root), moving.elements, { order: [], settled: false });
  assert.ok(ink.drawing());
  const shown = render(board);
  ink.play(page(shown.root), shown.elements, { order: [], settled: true });
  assert.equal(ink.drawing(), false);
  assert.ok(allWhole(shown.root, whole, shown.elements));
  // What was shown settled is known: drawn again, it stays whole.
  const later = render(board);
  ink.play(page(later.root), later.elements, { order: [], settled: false });
  assert.ok(allWhole(later.root, whole, later.elements));
  assert.equal(ink.drawing(), false);
});

test("restart forgets the ink that was on the board", () => {
  const board = scene(rect("a"));
  const whole = render(board).root;
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(board);
  ink.play(page(one.root), one.elements, { order: [], settled: false });
  for (let k = 0; k < 2000 && ink.drawing(); k++) time.to(time.time + STEP);
  // Without restart: known, whole.
  const two = render(board);
  ink.play(page(two.root), two.elements, { order: [], settled: false });
  assert.ok(allWhole(two.root, whole, two.elements));
  // With restart: drawn in again from nothing.
  const three = render(board);
  ink.play(page(three.root), three.elements, {
    order: [],
    settled: false,
    restart: true,
  });
  assert.notEqual(stateOf(three.root, whole, 0, 0), "whole");
  assert.equal(stateOf(three.root, whole, 0, 1), "blank");
  assert.ok(ink.drawing());
});

test("destroy stops the frames and later plays", () => {
  const board = scene(rect("a", { label: "Client" }));
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(board);
  ink.play(page(one.root), one.elements, { order: [], settled: false });
  assert.equal(time.pending(), 1);
  const before = nodes(one.root).map((n) => n.getAttribute("d"));
  ink.destroy();
  assert.equal(time.pending(), 0);
  assert.equal(time.cancelled.length, 1);
  assert.equal(ink.drawing(), false);
  time.to(time.time + 5000);
  assert.deepEqual(
    nodes(one.root).map((n) => n.getAttribute("d")),
    before,
  );
  // A play after destroy touches nothing.
  const two = render(board);
  const untouched = nodes(two.root).map((n) => n.getAttribute("d"));
  ink.play(page(two.root), two.elements, { order: [], settled: false });
  assert.deepEqual(
    nodes(two.root).map((n) => n.getAttribute("d")),
    untouched,
  );
  assert.equal(time.pending(), 0);
});

test("a frame already handed out does nothing after destroy", () => {
  const time = fakeTime();
  const ink = createScratchInk({
    reducedMotion: () => false,
    now: time.now,
    frame: time.frame,
    // A page that cannot take a frame back.
    cancelFrame: () => {},
  });
  const one = render(scene(rect("a")));
  ink.play(page(one.root), one.elements, { order: [], settled: false });
  ink.destroy();
  const before = nodes(one.root).map((n) => n.getAttribute("d"));
  time.to(time.time + 5000);
  assert.deepEqual(
    nodes(one.root).map((n) => n.getAttribute("d")),
    before,
  );
  assert.equal(time.pending(), 0);
});

// ---------------------------------------------------------------------------
// setWipe and playOptions
// ---------------------------------------------------------------------------

test("setWipe shows a share from the left; whole has no style", () => {
  const el = new El("rect");
  setWipe(el as unknown as Element, 0);
  assert.equal(el.getAttribute("style"), "clip-path: inset(0 100% 0 0)");
  setWipe(el as unknown as Element, 0.25);
  assert.equal(el.getAttribute("style"), "clip-path: inset(0 75% 0 0)");
  setWipe(el as unknown as Element, -3);
  assert.equal(el.getAttribute("style"), "clip-path: inset(0 100% 0 0)");
  setWipe(el as unknown as Element, 1);
  assert.equal(el.hasAttribute("style"), false);
  setWipe(el as unknown as Element, 7);
  assert.equal(el.hasAttribute("style"), false);
});

const add = (...elements: J[]) => ({ op: "add", elements });
const block = (...ops: J[]) => ({ kind: "board", change: { ops } });

test("playOptions: a board that goes on plays only the new ops, in order", () => {
  const a = add(rect("a"));
  const b = add(rect("b", { y: 300 }));
  const move = { op: "update", id: "a", set: { x: 140 } };
  const before = block(a);
  const after = block(a, b, move);
  assert.deepEqual(playOptions(before, after, false), {
    order: ["b", "a"],
    settled: false,
    restart: false,
  });
  assert.deepEqual(
    playOptions(before, after, false).order,
    touchedInOrder(after.change.ops, 1),
  );
  // The same board again: nothing new.
  assert.deepEqual(playOptions(after, after, false), {
    order: [],
    settled: false,
    restart: false,
  });
  // Nothing before: everything is new, nothing to forget.
  assert.deepEqual(playOptions(undefined, block(a, b), false), {
    order: ["a", "b"],
    settled: false,
    restart: false,
  });
});

test("playOptions: a board started over restarts, ordered from its first op", () => {
  const a = add(rect("a"));
  const b = add(rect("b", { y: 300 }));
  const c = add(words("c", "hi"));
  const cleared = playOptions(block(a, b), block({ op: "clear" }, c, a), true);
  assert.deepEqual(cleared, {
    order: ["c", "a"],
    settled: true,
    restart: true,
  });
  // Fewer ops than before: started over too.
  assert.equal(playOptions(block(a, b), block(a), false).restart, true);
  // A different first op: started over.
  assert.equal(playOptions(block(a, b), block(b, a, c), false).restart, true);
  // Not a board: no ops.
  assert.deepEqual(playOptions(block(a), { kind: "prose" }, false), {
    order: [],
    settled: false,
    restart: true,
  });
});

test("playOptions passes settled through", () => {
  const a = add(rect("a"));
  assert.equal(playOptions(block(), block(a), true).settled, true);
  assert.equal(playOptions(block(), block(a), false).settled, false);
});

// ---------------------------------------------------------------------------
// Keeping pace with the voice (withinMs)
// ---------------------------------------------------------------------------

/** Plays a board with `options` and returns how long until it is whole. */
function finishTime(extra: { withinMs?: number }) {
  const board = scene(rect("a", { label: "Client" }), words("t", "Hi there"));
  const { root, elements } = render(board);
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const start = time.time;
  ink.play(page(root), elements, {
    order: ["t", "a"],
    settled: false,
    ...extra,
  });
  for (let k = 0; k < 20000 && ink.drawing(); k++) time.to(time.time + 5);
  assert.equal(ink.drawing(), false);
  return time.time - start;
}

test("withinMs shorter than the natural time finishes about then", () => {
  const natural = finishTime({});
  const within = Math.round(natural / 2);
  const sped = finishTime({ withinMs: within });
  assert.ok(sped < natural * 0.6, `sped ${sped} vs natural ${natural}`);
  assert.ok(Math.abs(sped - within) <= 30, `sped ${sped} vs within ${within}`);
});

test("withinMs is never slower than natural, and speeds up at most 4x", () => {
  const natural = finishTime({});
  assert.equal(finishTime({ withinMs: natural * 3 }), natural);
  const capped = finishTime({ withinMs: 10 });
  assert.ok(capped >= natural / 4 - 10, `capped ${capped} natural ${natural}`);
  assert.ok(capped <= natural / 4 + 30, `capped ${capped} natural ${natural}`);
});

test("re-timing ink in progress does not make it jump", () => {
  const board = scene(rect("a", { label: "Client" }), words("t", "Hello"));
  const second = [...board, ...scene(words("u", "more", 450))];
  const time = fakeTime();
  const ink = createScratchInk({ reducedMotion: () => false, ...time });
  const one = render(board);
  ink.play(page(one.root), one.elements, { order: [], settled: false });
  time.to(time.time + 400);
  const marks = (root: El) =>
    nodes(root)
      .filter((n) => n.hasAttribute("data-ink"))
      .map((n) => `${n.getAttribute("d")}|${n.getAttribute("style")}`);
  const before = marks(one.root).slice();
  // Drawn again with another change, to be drawn quickly.
  const two = render(second);
  ink.play(page(two.root), two.elements, {
    order: ["u"],
    settled: false,
    withinMs: 500,
  });
  const after = marks(two.root);
  // The ink that was under way is exactly where it was.
  assert.deepEqual(after.slice(0, before.length), before);
  assert.ok(ink.drawing());
  // Then it carries on faster: whole well before its natural end.
  const whole = render(second).root;
  for (let k = 0; k < 4000 && ink.drawing(); k++) time.to(time.time + 5);
  assert.ok(allWhole(two.root, whole, two.elements));
});

test("playOptions carries withinMs only when given", () => {
  const a = add(rect("a"));
  assert.equal("withinMs" in playOptions(block(), block(a), false), false);
  assert.equal(playOptions(block(), block(a), false, 1234).withinMs, 1234);
});
