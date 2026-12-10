// The drawing layer of a live class (src/live-overlay.ts) on a stand-in page
// with a stand-in clock: a mark is drawn along the pen's timing and ends as
// the whole stroke, is the same mark after a resize, fades when cleared, is
// whole at once under reduced motion, and goes when its target does.
import assert from "node:assert/strict";
import test from "node:test";
import type { MarkTarget } from "../scripts/lib/live-tutor.mjs";
import type { Rect } from "../src/hand/geometry";
import { fullOutline } from "../src/hand/outline";
import type { LiveMark } from "../src/live-marks";
import {
  ERASE_MS,
  MARK_FADE_MS,
  REWRITE_PAUSE_MS,
  createLiveOverlay,
} from "../src/live-overlay";
import { CONTENT_RECTS_MAX, measureContent } from "../src/live-parts";
import type { MeasuredTarget } from "../src/live-parts";
import { rectContains, rectsIntersect } from "../src/hand/geometry";

class El {
  attrs = new Map<string, string>();
  children: El[] = [];
  parent: El | undefined;
  textContent = "";
  clientWidth = 900;
  clientHeight = 600;
  constructor(public tag: string) {}
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  get parentNode(): El | null {
    return this.parent ?? null;
  }
  /** How often the page was asked for the size of some text: never, now
   * that a label is handwritten to a size worked out beforehand. */
  static probes = 0;
  getBBox() {
    El.probes++;
    return { x: 0, y: 0, width: this.textContent.length * 9, height: 18 };
  }
  appendChild(child: El) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = undefined;
  }
  all(tag: string): El[] {
    return this.children.flatMap((c) => [
      ...(c.tag === tag ? [c] : []),
      ...c.all(tag),
    ]);
  }
}

const PARTS: Record<string, Rect> = {
  L1: { x: 100, y: 100, w: 160, h: 20 },
  L2: { x: 100, y: 130, w: 220, h: 20 },
  r1c1: { x: 400, y: 300, w: 80, h: 28 },
  r2c2: { x: 520, y: 340, w: 80, h: 28 },
};

function setup(options: { reduced?: boolean; content?: () => Rect[] } = {}) {
  const layer = new El("div");
  const page = { ...PARTS } as Record<string, Rect | undefined>;
  let clock = 0;
  let frames: (() => void)[] = [];
  let timers: { fn: () => void; at: number; id: number }[] = [];
  let ids = 0;
  let resized: (() => void) | undefined;
  const said: string[] = [];
  const gone: string[] = [];
  const measured: { target: MarkTarget; turn: boolean; place?: string }[] = [];
  let caption = "";
  let reduced = options.reduced ?? false;
  let matches: number | undefined;
  // A step-through figure: a part named f<N>… is there only on step N.
  const figure = { frame: 1 };
  const overlay = createLiveOverlay({
    layer: layer as unknown as HTMLElement,
    measure(target, turn, place): MeasuredTarget | undefined {
      measured.push({ target, turn, ...(place ? { place } : {}) });
      const name = target.part ?? target.quote ?? "";
      let turned = false;
      const step = /^f(\d+)/.exec(target.part ?? "");
      if (step && Number(step[1]) !== figure.frame) {
        if (!turn) return undefined;
        figure.frame = Number(step[1]);
        turned = true;
      }
      const box = page[name];
      if (!box) return undefined;
      // Quoted words are found at a place, and looked for there again.
      const at = `${figure.frame}/${name}`;
      if (place !== undefined && place !== at) return undefined;
      return {
        box,
        lines: [box],
        label: `label of ${name}`,
        ...(matches ? { matches } : {}),
        ...(target.quote !== undefined ? { place: at } : {}),
        ...(turned ? { turned } : {}),
      };
    },
    reducedMotion: () => reduced,
    onGone: (key) => gone.push(key),
    announce: (text) => said.push(text),
    caption: () => caption,
    now: () => clock,
    frame(fn) {
      frames.push(fn);
      return ++ids;
    },
    cancelFrame() {
      frames = [];
    },
    setTimer(fn, ms) {
      timers.push({ fn, at: clock + ms, id: ++ids });
      return ids;
    },
    clearTimer(id) {
      timers = timers.filter((t) => t.id !== id);
    },
    observe(_layer, fn) {
      resized = fn;
      return () => (resized = undefined);
    },
    create: (tag) => new El(tag) as unknown as SVGElement,
    ...(options.content ? { content: options.content } : {}),
  });
  overlay.setHand("voice-one");
  /** Moves the clock on, running the frames and timers that fall due. */
  function advance(ms: number, step = 16) {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + step);
      const due = timers.filter((t) => t.at <= clock);
      timers = timers.filter((t) => t.at > clock);
      for (const t of due) t.fn();
      const run = frames;
      frames = [];
      for (const fn of run) fn();
    }
  }
  return {
    layer,
    overlay,
    page,
    advance,
    said,
    gone,
    measured,
    figure,
    svg: () => layer.children[0],
    /** The marks' own groups (not the groups of words inside them). */
    groups: () => layer.all("g").filter((g) => g.getAttribute("data-mark")),
    resize: () => resized?.(),
    pending: () => frames.length,
    setCaption: (text: string) => (caption = text),
    setReduced: (on: boolean) => (reduced = on),
    setMatches: (n: number | undefined) => (matches = n),
  };
}

/** The group a mark's handwritten words are in, if it has one. */
const wordsOf = (group: El) =>
  group.all("g").find((g) => g.getAttribute("class") === "live-mark-words");

const mark = (extra: Partial<LiveMark> = {}): LiveMark => ({
  key: "k1",
  kind: "circle",
  targets: [{ exhibit: "x1", part: "L2" }],
  color: "accent",
  ...extra,
});

test("no SVG is made until there is a mark to draw", () => {
  const h = setup();
  assert.equal(h.layer.children.length, 0);
  h.overlay.sync([]);
  assert.equal(h.layer.children.length, 0);
  h.overlay.draw(mark());
  const svg = h.svg();
  assert.equal(svg.tag, "svg");
  assert.equal(svg.getAttribute("class"), "live-marks");
  assert.equal(svg.getAttribute("aria-hidden"), "true");
});

test("a mark is drawn along the pen's timing and ends as the whole stroke", () => {
  const h = setup();
  assert.equal(h.overlay.draw(mark()), true);
  const [group] = h.groups();
  assert.equal(group.getAttribute("class"), "live-mark is-accent");
  assert.equal(group.getAttribute("data-mark"), "k1");
  assert.equal(group.getAttribute("data-kind"), "circle");
  const drawn = () => h.overlay.marks()[0];
  const plan = drawn().drawing.plan;
  assert.ok(plan.duration > 100, "a hand takes time");
  assert.equal(drawn().done, false);
  assert.equal(h.pending(), 1, "the next frame is asked for");
  // Part way: there is ink, and it is not yet all of it.
  h.advance(plan.duration / 2);
  const half = drawn().paths.join("");
  const whole = plan.strokes.map(fullOutline);
  assert.ok(half.length > 0);
  assert.notEqual(half, whole.join(""));
  assert.equal(drawn().done, false);
  // The pen moves on between frames.
  h.advance(32);
  assert.notEqual(drawn().paths.join(""), half);
  // Past the end: exactly the whole outline, and no more frames are asked for.
  h.advance(plan.duration);
  assert.deepEqual(drawn().paths, whole);
  assert.equal(drawn().done, true);
  assert.equal(h.pending(), 0);
  assert.deepEqual(
    group.all("path").map((p) => p.getAttribute("d")),
    whole,
  );
});

test("the painted bounds are written on the mark and cover its target", () => {
  const h = setup();
  h.overlay.draw(mark());
  const [x, y, w, hh] = h
    .groups()[0]
    .getAttribute("data-bounds")!
    .split(",")
    .map(Number);
  const t = PARTS.L2;
  assert.ok(x <= t.x && y <= t.y && x + w >= t.x + t.w && y + hh >= t.y + t.h);
  assert.equal(h.groups()[0].getAttribute("data-verdict"), "on_target");
});

test("after a resize the same mark is redrawn whole where its target is now", () => {
  const h = setup();
  h.overlay.draw(mark());
  h.advance(5000);
  const before = h.overlay.marks()[0].paths;
  // The same page measured again gives the same ink, to the last digit.
  h.resize();
  h.advance(16);
  assert.deepEqual(h.overlay.marks()[0].paths, before);
  assert.equal(h.groups().length, 1);
  // The target moved: the mark is whole at the new place, not drawn again.
  h.page.L2 = { ...PARTS.L2, x: 300, y: 400 };
  h.resize();
  h.resize();
  assert.equal(h.pending(), 1, "one pass for one resize");
  h.advance(16);
  const after = h.overlay.marks()[0];
  assert.equal(after.done, true);
  assert.notDeepEqual(after.paths, before);
  assert.deepEqual(after.paths, after.drawing.plan.strokes.map(fullOutline));
  assert.ok(Math.abs(after.drawing.target.x - 300) < 0.01);
  // And back again is the first drawing again.
  h.page.L2 = PARTS.L2;
  h.overlay.remeasure();
  assert.deepEqual(h.overlay.marks()[0].paths, before);
  // Measuring again never turns a step-through figure.
  assert.ok(h.measured.slice(1).every((m) => m.turn === false));
  assert.equal(h.measured[0].turn, true);
});

test("a mark still being drawn carries on after a resize", () => {
  const h = setup();
  h.overlay.draw(mark());
  h.advance(60);
  h.page.L2 = { ...PARTS.L2, x: 300 };
  h.overlay.remeasure();
  assert.equal(h.overlay.marks()[0].done, false);
  h.advance(5000);
  const done = h.overlay.marks()[0];
  assert.deepEqual(done.paths, done.drawing.plan.strokes.map(fullOutline));
});

test("clearing fades a mark out and then takes it off the page", () => {
  const h = setup();
  h.overlay.draw(mark());
  h.overlay.draw(mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }));
  h.advance(5000);
  h.overlay.clear("k1");
  assert.deepEqual(
    h.overlay.marks().map((m) => m.key),
    ["k2"],
  );
  assert.equal(h.groups().length, 2, "still fading");
  assert.match(h.groups()[0].getAttribute("class")!, /is-leaving/);
  h.advance(MARK_FADE_MS + 1);
  assert.equal(h.groups().length, 1);
  h.overlay.clear("all");
  h.advance(MARK_FADE_MS + 1);
  assert.equal(h.groups().length, 0);
  assert.deepEqual(h.overlay.marks(), []);
  assert.deepEqual(h.gone, [], "cleared, not lost");
});

test("with reduced motion a mark is whole at once and leaves at once", () => {
  const h = setup({ reduced: true });
  h.overlay.draw(mark());
  const drawn = h.overlay.marks()[0];
  assert.equal(drawn.done, true);
  assert.deepEqual(drawn.paths, drawn.drawing.plan.strokes.map(fullOutline));
  assert.equal(h.pending(), 0);
  // It is still said in words.
  assert.deepEqual(h.said, ["Your tutor marked: label of L2"]);
  h.overlay.clear("k1");
  assert.equal(h.groups().length, 0);
});

test("a mark whose target is not on the page is not drawn", () => {
  const h = setup();
  assert.equal(
    h.overlay.draw(mark({ targets: [{ exhibit: "x1", part: "L9" }] })),
    false,
  );
  assert.equal(h.layer.all("g").length, 0);
  assert.deepEqual(h.overlay.marks(), []);
  assert.deepEqual(h.said, []);
  // One missing target of several is enough: nothing is half drawn.
  assert.equal(
    h.overlay.draw(
      mark({
        kind: "arrow",
        targets: [],
        from: { exhibit: "x1", part: "L1" },
        to: { exhibit: "x1", part: "L9" },
      }),
    ),
    false,
  );
});

test("a mark whose target leaves the page is taken away, and the class is told", () => {
  const h = setup();
  h.overlay.draw(mark());
  h.overlay.draw(mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }));
  h.advance(5000);
  h.page.L2 = undefined;
  h.resize();
  h.advance(16);
  assert.deepEqual(
    h.overlay.marks().map((m) => m.key),
    ["k2"],
  );
  assert.equal(h.groups().length, 1);
  assert.deepEqual(h.gone, ["k1"]);
});

test("check finds what is missing and what is in many places, and draws nothing", () => {
  const h = setup();
  assert.deepEqual(h.overlay.check(mark()), { missing: [], ambiguous: [] });
  const lost: MarkTarget = { exhibit: "x1", quote: "not there" };
  assert.deepEqual(
    h.overlay.check({ targets: [lost, { exhibit: "x1", part: "L1" }] }),
    { missing: [lost], ambiguous: [] },
  );
  h.setMatches(1);
  assert.deepEqual(h.overlay.check(mark()).ambiguous, []);
  // Two places are already one too many: the words do not say which.
  h.setMatches(2);
  assert.deepEqual(h.overlay.check(mark()).ambiguous, [
    { target: { exhibit: "x1", part: "L2" }, count: 2 },
  ]);
  // Such a mark is never drawn on the first place.
  assert.equal(h.overlay.draw(mark()), false);
  h.overlay.sync([mark()]);
  assert.deepEqual(h.gone, ["k1"]);
  assert.equal(h.layer.all("g").length, 0);
  // Looking may turn a step-through figure to the step that is named.
  assert.ok(h.measured.every((m) => m.turn === true));
});

test("sync draws what is new, keeps what is there and fades what is gone", () => {
  const h = setup();
  const a = mark();
  const b = mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] });
  h.overlay.sync([a]);
  h.advance(5000);
  const first = h.groups()[0];
  const ink = h.overlay.marks()[0].paths;
  h.overlay.sync([a, b]);
  assert.equal(h.groups()[0], first, "the mark that was up is not redrawn");
  assert.deepEqual(h.overlay.marks()[0].paths, ink);
  assert.equal(h.overlay.marks()[1].done, false);
  h.overlay.sync([b]);
  h.advance(MARK_FADE_MS + 1);
  assert.deepEqual(
    h.groups().map((g) => g.getAttribute("data-mark")),
    ["k2"],
  );
  // A mark that cannot be drawn is reported as gone, once.
  h.overlay.sync([
    b,
    mark({ key: "k3", targets: [{ exhibit: "x1", part: "L9" }] }),
  ]);
  assert.deepEqual(h.gone, ["k3"]);
});

test("a settled mark is shown whole without being drawn or said again", () => {
  const h = setup();
  h.overlay.sync([mark({ settled: true })]);
  const drawn = h.overlay.marks()[0];
  assert.equal(drawn.done, true);
  assert.deepEqual(drawn.paths, drawn.drawing.plan.strokes.map(fullOutline));
  assert.equal(h.pending(), 0);
  assert.deepEqual(h.said, []);
  // Put up, it may turn a step-through figure to the step it names (a
  // recording moved to this place shows the figure as it stood then).
  assert.ok(h.measured.every((m) => m.turn === true));
  // Measured again, the figure is left where the learner has it.
  h.measured.length = 0;
  h.overlay.remeasure();
  assert.ok(h.measured.length > 0);
  assert.ok(h.measured.every((m) => m.turn === false));
  // Settled or not, it is the same mark: the same ink as when it was drawn.
  const live = setup();
  live.overlay.draw(mark());
  live.advance(5000);
  assert.deepEqual(live.overlay.marks()[0].paths, drawn.paths);
  // And the same mark handed in again, now settled, is left alone.
  const group = live.groups()[0];
  live.overlay.sync([mark({ settled: true })]);
  assert.equal(live.groups()[0], group);
});

test("the same key, hand and page give the same ink; another hand does not", () => {
  const a = setup({ reduced: true });
  const b = setup({ reduced: true });
  a.overlay.draw(mark());
  b.overlay.draw(mark());
  assert.deepEqual(a.overlay.marks()[0].paths, b.overlay.marks()[0].paths);
  b.overlay.setHand("voice-two");
  assert.notDeepEqual(a.overlay.marks()[0].paths, b.overlay.marks()[0].paths);
  b.overlay.setHand("voice-one");
  assert.deepEqual(a.overlay.marks()[0].paths, b.overlay.marks()[0].paths);
});

test("a label is handwritten, never set as text, and coloured by its class", () => {
  const h = setup({ reduced: true });
  El.probes = 0;
  h.overlay.draw(
    mark({ kind: "label", text: "<b>pivot</b>", color: "good", side: "right" }),
  );
  const [group] = h.groups();
  assert.equal(group.getAttribute("class"), "live-mark is-good");
  // Plain letters (markup or not) are all written by the pen: no <text>.
  assert.deepEqual(group.all("text"), []);
  assert.equal(El.probes, 0, "nothing is measured on the page");
  const drawn = h.overlay.marks()[0];
  assert.equal(drawn.drawing.label!.text, "<b>pivot</b>");
  const [from, to] = drawn.drawing.label!.strokes;
  const words = wordsOf(group);
  assert.ok(words, "the words have a group of their own");
  assert.equal(words.all("path").length, to - from);
  for (const path of words.all("path"))
    assert.equal(path.getAttribute("class"), "live-mark-ink is-writing");
  // Already turned by its lean: the strokes carry no transform.
  assert.ok(
    words.all("path").every((p) => p.getAttribute("transform") === null),
  );
});

test("a highlight is marker ink", () => {
  const h = setup({ reduced: true });
  h.overlay.draw(mark({ kind: "highlight" }));
  const [path] = h.groups()[0].all("path");
  assert.equal(path.getAttribute("class"), "live-mark-ink is-marker");
  assert.ok(Number(path.getAttribute("fill-opacity")) < 1);
});

test("what was marked is said in the part's own words unless the sentence says it", () => {
  const h = setup();
  h.overlay.draw(mark());
  assert.deepEqual(h.said, ["Your tutor marked: label of L2"]);
  h.setCaption("Look at the Label of L1 here.");
  h.overlay.draw(mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }));
  assert.equal(h.said.length, 1, "the caption already says it");
  h.overlay.draw(
    mark({
      key: "k3",
      kind: "arrow",
      targets: [],
      from: { exhibit: "x2", part: "r1c1" },
      to: { exhibit: "x2", part: "r2c2" },
    }),
  );
  assert.equal(h.said[1], "Your tutor marked: label of r1c1, label of r2c2");
});

test("destroy stops the frames, the timers and the watching, and empties the layer", () => {
  const h = setup();
  h.overlay.draw(mark());
  h.overlay.draw(mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }));
  h.overlay.clear("k2");
  h.overlay.destroy();
  assert.equal(h.layer.children.length, 0);
  assert.equal(h.pending(), 0);
  h.resize();
  h.advance(1000);
  assert.equal(h.layer.children.length, 0);
  assert.equal(h.overlay.draw(mark()), false);
  h.overlay.destroy();
});

test("check says when a mark whose targets are there still cannot be drawn", () => {
  const h = setup();
  const same: MarkTarget = { exhibit: "x1", part: "L2" };
  // Without the kind only the targets are looked for.
  assert.equal(
    h.overlay.check({ targets: [], from: same, to: same }).undrawable,
    undefined,
  );
  const arrow = h.overlay.check({
    kind: "arrow",
    targets: [],
    from: same,
    to: same,
  });
  assert.deepEqual(arrow.missing, []);
  assert.match(arrow.undrawable ?? "", /same place/);
  // An arrow between two different things can be drawn.
  assert.equal(
    h.overlay.check({
      kind: "arrow",
      targets: [],
      from: same,
      to: { exhibit: "x1", part: "r2c2" },
    }).undrawable,
    undefined,
  );
  // A label with no room anywhere on the layer.
  h.layer.clientWidth = 8;
  h.layer.clientHeight = 8;
  const label = h.overlay.check({
    kind: "label",
    text: "the pivot",
    targets: [same],
  });
  assert.match(label.undrawable ?? "", /no room/);
  assert.equal(h.layer.all("g").length, 0);
});

test("a mark that turns a figure takes down the marks of the step it left", () => {
  const h = setup();
  h.page.f2c1 = { x: 100, y: 200, w: 40, h: 40 };
  h.page.f3c2 = { x: 150, y: 200, w: 40, h: 40 };
  const second = mark({
    key: "k1",
    targets: [{ exhibit: "x4", part: "f2c1" }],
  });
  const third = mark({ key: "k2", targets: [{ exhibit: "x4", part: "f3c2" }] });
  h.overlay.sync([second, mark({ key: "k9" })]);
  assert.equal(h.figure.frame, 2);
  assert.deepEqual(h.gone, []);
  // The next mark names step 3: the figure turns, and the circle round a
  // cell of step 2 would now sit on a cell of step 3.
  h.overlay.sync([second, mark({ key: "k9" }), third]);
  assert.equal(h.figure.frame, 3);
  assert.deepEqual(h.gone, ["k1"]);
  assert.deepEqual(
    h.overlay.marks().map((m) => m.key),
    ["k9", "k2"],
  );
  // Asking whether a mark can be made turns the figure too, with the same
  // result for what was up.
  const again = setup();
  again.page.f2c1 = h.page.f2c1;
  again.page.f3c2 = h.page.f3c2;
  again.overlay.sync([second]);
  assert.deepEqual(again.overlay.check(third), { missing: [], ambiguous: [] });
  assert.deepEqual(again.gone, ["k1"]);
  assert.deepEqual(again.overlay.marks(), []);
  // One mark cannot name two steps: after the turn the first is not there.
  const both = setup();
  both.page.f2c1 = h.page.f2c1;
  both.page.f3c2 = h.page.f3c2;
  const found = both.overlay.check({
    targets: [
      { exhibit: "x4", part: "f2c1" },
      { exhibit: "x4", part: "f3c2" },
    ],
  });
  assert.deepEqual(found.missing, [{ exhibit: "x4", part: "f2c1" }]);
});

test("marks shown already drawn put the figure on the step they name, oldest first", () => {
  const h = setup();
  h.page.f2c1 = { x: 100, y: 200, w: 40, h: 40 };
  h.page.f3c2 = { x: 150, y: 200, w: 40, h: 40 };
  // A recording moved to a place where a mark on step 3 was up: the figure
  // is mounted on step 1.
  h.overlay.sync([
    mark({
      key: "k1",
      settled: true,
      targets: [{ exhibit: "x4", part: "f3c2" }],
    }),
  ]);
  assert.equal(h.figure.frame, 3);
  assert.deepEqual(h.gone, []);
  assert.equal(h.overlay.marks()[0].done, true);
  assert.deepEqual(h.said, []);
  // Two marks on different steps were both in the books: the newer wins, as
  // it did in the class, and the older is reported gone.
  const two = setup();
  two.page.f2c1 = h.page.f2c1;
  two.page.f3c2 = h.page.f3c2;
  two.overlay.sync([
    mark({
      key: "k1",
      settled: true,
      targets: [{ exhibit: "x4", part: "f2c1" }],
    }),
    mark({
      key: "k2",
      settled: true,
      targets: [{ exhibit: "x4", part: "f3c2" }],
    }),
  ]);
  assert.equal(two.figure.frame, 3);
  assert.deepEqual(two.gone, ["k1"]);
  assert.deepEqual(
    two.overlay.marks().map((m) => m.key),
    ["k2"],
  );
});

test("quoted words are measured again where they were found, or the mark goes", () => {
  const h = setup();
  h.page["the pivot"] = { x: 100, y: 400, w: 90, h: 20 };
  const quoted = mark({
    kind: "underline",
    targets: [{ exhibit: "x4", quote: "the pivot" }],
  });
  h.overlay.sync([quoted]);
  h.measured.length = 0;
  h.overlay.remeasure();
  assert.deepEqual(h.measured, [
    { target: quoted.targets[0], turn: false, place: "1/the pivot" },
  ]);
  assert.deepEqual(h.gone, []);
  // The learner steps the figure on: the same words may be on the new
  // step, but the mark was not about them.
  h.figure.frame = 2;
  h.overlay.remeasure();
  assert.deepEqual(h.gone, ["k1"]);
  assert.deepEqual(h.overlay.marks(), []);
});

test("measuring again rebuilds only the marks whose targets moved", () => {
  const h = setup();
  El.probes = 0;
  h.overlay.sync([
    mark({ text: "here" }),
    mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }),
  ]);
  h.advance(5000);
  const [first, second] = h.groups();
  const paths = [first.all("path")[0], second.all("path")[0]];
  const words = wordsOf(first)!;
  const word = words.all("path")[0];
  // A click or a key press on the stage: nothing moved, nothing is rebuilt.
  h.overlay.remeasure();
  h.overlay.remeasure();
  assert.equal(first.all("path")[0], paths[0]);
  assert.equal(wordsOf(first), words);
  assert.equal(wordsOf(first)!.all("path")[0], word);
  assert.equal(second.all("path")[0], paths[1]);
  // One target moves: that mark alone is rebuilt.
  h.page.L1 = { x: 100, y: 60, w: 160, h: 20 };
  h.overlay.remeasure();
  assert.equal(first.all("path")[0], paths[0]);
  assert.equal(wordsOf(first)!.all("path")[0], word);
  assert.notEqual(second.all("path")[0], paths[1]);
  assert.equal(El.probes, 0, "the words are never sized on the page");
  // A mark that is still being drawn is not started over by a click.
  const fresh = mark({ key: "k3", targets: [{ exhibit: "x1", part: "r1c1" }] });
  h.overlay.sync([
    mark({ text: "here" }),
    mark({ key: "k2", targets: [{ exhibit: "x1", part: "L1" }] }),
    fresh,
  ]);
  const drawing = h.groups()[2].all("path")[0];
  h.advance(48);
  h.overlay.remeasure();
  assert.equal(h.groups()[2].all("path")[0], drawing);
  assert.equal(h.overlay.marks()[2].done, false);
});

test("a loop stays a loop when a resize carries its target past the line", () => {
  const h = setup();
  // 22 px high: up to 352 px wide it gets a loop, wider a box.
  h.page.L2 = { x: 100, y: 130, w: 350, h: 22 };
  h.overlay.sync([mark()]);
  h.advance(5000);
  assert.deepEqual(h.overlay.marks()[0].drawing.shapes, ["ellipse"]);
  const strokes = h.overlay.marks()[0].drawing.plan.strokes.length;
  const start = h.overlay.marks()[0].drawing.plan.strokes[0].points[0];
  h.page.L2 = { x: 100, y: 130, w: 356, h: 22 };
  h.resize();
  h.advance(16);
  const after = h.overlay.marks()[0].drawing;
  assert.deepEqual(after.shapes, ["ellipse"]);
  assert.equal(after.plan.strokes.length, strokes);
  // The ink moved by about as much as the target grew, not across the mark.
  const moved = after.plan.strokes[0].points[0];
  assert.ok(Math.hypot(moved.x - start.x, moved.y - start.y) < 12);
  // The other way round: a box stays a box when its target narrows.
  const wide = setup();
  wide.page.L2 = { x: 100, y: 130, w: 356, h: 22 };
  wide.overlay.sync([mark()]);
  assert.deepEqual(wide.overlay.marks()[0].drawing.shapes, ["box"]);
  wide.page.L2 = { x: 100, y: 130, w: 350, h: 22 };
  wide.resize();
  wide.advance(16);
  assert.deepEqual(wide.overlay.marks()[0].drawing.shapes, ["box"]);
  // A mark made afresh at the new size is decided afresh.
  const fresh = setup();
  fresh.page.L2 = { x: 100, y: 130, w: 350, h: 22 };
  fresh.overlay.sync([mark()]);
  assert.deepEqual(fresh.overlay.marks()[0].drawing.shapes, ["ellipse"]);
});

// --- handwritten words -------------------------------------------------------

/** The `d` of each of the label's word paths, as painted now. */
const wordInk = (h: ReturnType<typeof setup>) => {
  return wordsOf(h.groups()[0])!
    .all("path")
    .map((p) => p.getAttribute("d") ?? "");
};

test("a mark's words are written stroke by stroke after its own ink", () => {
  const h = setup();
  h.overlay.draw(mark({ text: "the pivot" }));
  const [group] = h.groups();
  const drawn = () => h.overlay.marks()[0];
  const { plan, label } = drawn().drawing;
  const [from, to] = label!.strokes;
  assert.ok(from >= 1, "the loop comes first");
  // The loop's strokes sit straight in the mark's group; the words in theirs.
  const words = wordsOf(group)!;
  assert.equal(words.getAttribute("class"), "live-mark-words");
  assert.equal(words.parent, group);
  assert.equal(group.all("g").length, 1, "one group for all the words");
  assert.equal(words.all("path").length, to - from);
  const own = group.children.filter((c) => c.tag === "path");
  assert.equal(own.length, from);
  for (const path of own)
    assert.notEqual(path.getAttribute("class"), "live-mark-ink is-writing");
  // At the start: no word is written yet.
  assert.ok(wordInk(h).every((d) => d === ""));
  // Part way into the words: some are, some are not.
  const start = plan.strokes[from].points[0].t;
  const end = plan.duration;
  h.advance(start + (end - start) / 2);
  const half = wordInk(h);
  assert.ok(
    half.some((d) => d !== ""),
    "some words are on the board",
  );
  assert.ok(
    half.some((d) => d === ""),
    "and some still to come",
  );
  assert.equal(drawn().done, false);
  // At the end: every stroke whole.
  h.advance(end);
  assert.equal(drawn().done, true);
  assert.deepEqual(wordInk(h), plan.strokes.slice(from, to).map(fullOutline));
  assert.deepEqual(drawn().paths, plan.strokes.map(fullOutline));
});

test("a character with no letter is wiped in over its moment in the writing", () => {
  const h = setup();
  h.overlay.draw(mark({ text: "a 🙂 b" }));
  const [group] = h.groups();
  const label = h.overlay.marks()[0].drawing.label!;
  const [wipe] = label.wipes;
  assert.equal(label.wipes.length, 1);
  const texts = group.all("text");
  assert.equal(texts.length, 1, "only the arrow is set as text");
  const [text] = texts;
  assert.equal(text.textContent, "🙂");
  assert.equal(text.getAttribute("class"), "live-mark-text");
  assert.equal(text.children.length, 0, "never markup");
  // Hidden whole at first.
  assert.equal(text.getAttribute("style"), "clip-path: inset(0 100% 0 0)");
  // Uncovered left to right between its from and to.
  const hidden = () => {
    const style = text.getAttribute("style");
    if (style === null) return 0;
    const m = /^clip-path: inset\(0 ([\d.]+)% 0 0\)$/.exec(style);
    assert.ok(m, style);
    return Number(m[1]);
  };
  h.advance(wipe.from - 1);
  assert.equal(hidden(), 100);
  h.advance(1 + (wipe.to - wipe.from) / 2);
  const mid = hidden();
  assert.ok(mid > 0 && mid < 100, `part way: ${mid}`);
  h.advance((wipe.to - wipe.from) / 4);
  assert.ok(hidden() < mid, "it keeps uncovering");
  h.advance(wipe.to);
  assert.equal(text.getAttribute("style"), null, "whole at the end");
  // Turned by the label's lean about the label's middle.
  if (label.rotate)
    assert.match(
      text.getAttribute("transform")!,
      /^rotate\(-?[\d.]+ [\d.]+ [\d.]+\)$/,
    );
});

test("settled, or with reduced motion, the words and wiped characters are whole at once", () => {
  for (const options of [
    { settled: true, reduced: false },
    { settled: false, reduced: true },
  ]) {
    const h = setup({ reduced: options.reduced });
    const m = mark({
      text: "a 🙂 b",
      ...(options.settled ? { settled: true } : {}),
    });
    if (options.settled) h.overlay.sync([m]);
    else h.overlay.draw(m);
    const drawn = h.overlay.marks()[0];
    const [from, to] = drawn.drawing.label!.strokes;
    assert.equal(drawn.done, true);
    assert.equal(h.pending(), 0);
    assert.deepEqual(
      wordInk(h),
      drawn.drawing.plan.strokes.slice(from, to).map(fullOutline),
    );
    const [text] = h.groups()[0].all("text");
    assert.equal(text.getAttribute("style"), null);
  }
});

test("no text is set for a label of plain letters", () => {
  const h = setup();
  h.overlay.draw(mark({ text: "O(n log n) - 'fast'!" }));
  h.overlay.draw(
    mark({
      key: "k2",
      kind: "label",
      text: "pivot = 3",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  h.advance(10_000);
  assert.deepEqual(h.layer.all("text"), []);
  assert.equal(
    h.layer
      .all("g")
      .filter((g) => g.getAttribute("class") === "live-mark-words").length,
    2,
  );
});

test("what the tutor wrote is said with what it marked, unless the sentence says it", () => {
  const h = setup();
  h.overlay.draw(mark({ text: "the pivot" }));
  assert.deepEqual(h.said, [
    "Your tutor marked: label of L2, and wrote: the pivot",
  ]);
  // A label on its own says what it wrote.
  h.setCaption("Look at the label of L1.");
  h.overlay.draw(
    mark({
      key: "k2",
      kind: "label",
      text: "smallest",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  assert.equal(h.said[1], "Your tutor wrote: smallest");
  // The sentence already says both: nothing is said.
  h.setCaption("So THE PIVOT here is the label of r1c1.");
  h.overlay.draw(
    mark({
      key: "k3",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "r1c1" }],
    }),
  );
  assert.equal(h.said.length, 2);
  // The sentence says the words but not the part: only the part is said.
  h.overlay.draw(
    mark({
      key: "k4",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "r2c2" }],
    }),
  );
  assert.equal(h.said[2], "Your tutor marked: label of r2c2");
  // A settled mark says nothing.
  const quiet = setup();
  quiet.overlay.sync([mark({ text: "the pivot", settled: true })]);
  assert.deepEqual(quiet.said, []);
});

test("measured again part way through, the words carry on from where the pen was", () => {
  const h = setup();
  h.overlay.draw(mark({ text: "the pivot" }));
  const { plan, label } = h.overlay.marks()[0].drawing;
  const [from] = label!.strokes;
  const start = plan.strokes[from].points[0].t;
  h.advance(start + (plan.duration - start) / 2);
  const before = wordInk(h).map((d) => d !== "");
  // The target moves while the words are being written.
  h.page.L2 = { ...PARTS.L2, x: 300, y: 260 };
  h.overlay.remeasure();
  const moved = h.overlay.marks()[0];
  assert.equal(moved.done, false, "not finished by the move");
  assert.notDeepEqual(moved.drawing.label!.x, label!.x);
  // As far along as before: the same strokes written, the rest still to come.
  assert.deepEqual(
    wordInk(h).map((d) => d !== ""),
    before,
  );
  assert.equal(
    wordsOf(h.groups()[0])!.all("path").length,
    label!.strokes[1] - label!.strokes[0],
  );
  h.advance(plan.duration);
  const done = h.overlay.marks()[0];
  assert.equal(done.done, true);
  assert.deepEqual(done.paths, done.drawing.plan.strokes.map(fullOutline));
  // Only one words group, however often it was rebuilt.
  assert.equal(h.groups()[0].all("g").length, 1);
});

// --- words written where the page is empty ------------------------------------

/** A paragraph of three lines; L1 is a word on its middle line. */
const PARAGRAPH: Rect[] = [
  { x: 40, y: 76, w: 420, h: 20 },
  { x: 40, y: 100, w: 420, h: 20 },
  { x: 40, y: 124, w: 420, h: 20 },
];

test("a label is written clear of what is printed, read once per pass", () => {
  let reads = 0;
  const h = setup({
    content: () => {
      reads++;
      return PARAGRAPH;
    },
  });
  // A mark without words never reads the page.
  h.overlay.draw(mark({ key: "plain" }));
  assert.equal(reads, 0);
  h.overlay.draw(
    mark({
      key: "w",
      kind: "label",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  assert.equal(reads, 1);
  const label = h.overlay.marks().find((m) => m.key === "w")!.drawing.label!;
  for (const line of PARAGRAPH)
    assert.ok(!rectsIntersect(label, line), "not over the paragraph's text");
  assert.ok(rectContains({ x: 0, y: 0, w: 900, h: 600 }, label));
  // Measured again after a move: the page is read once for the whole pass,
  // however many marks with words are rebuilt.
  h.overlay.draw(
    mark({
      key: "w2",
      text: "here",
      targets: [{ exhibit: "x1", part: "r1c1" }],
    }),
  );
  assert.equal(reads, 2);
  h.page.L1 = { x: 110, y: 100, w: 150, h: 20 };
  h.page.r1c1 = { x: 410, y: 300, w: 80, h: 28 };
  h.overlay.remeasure();
  assert.equal(reads, 3);
  // Nothing moved: nothing is rebuilt and the page is not read.
  h.overlay.remeasure();
  assert.equal(reads, 3);
});

test("words already written stay put when the stage grows, unless something now lies under them", () => {
  let printed: Rect[] = PARAGRAPH;
  const h = setup({ content: () => printed });
  h.overlay.draw(
    mark({
      key: "w",
      kind: "underline",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  const before = h.overlay.marks()[0].drawing.label!;
  // A new exhibit below: the layer grows and the page has more on it.
  h.layer.clientHeight = 1200;
  printed = [...PARAGRAPH, { x: 40, y: 700, w: 600, h: 300 }];
  h.overlay.remeasure();
  const after = h.overlay.marks()[0].drawing.label!;
  assert.deepEqual(
    { x: after.x, y: after.y, side: after.side },
    { x: before.x, y: before.y, side: before.side },
    "the words did not move",
  );
  // Something is now printed where they were: they are written afresh,
  // clear of it.
  const under: Rect = { x: before.x, y: before.y, w: before.w, h: before.h };
  h.layer.clientHeight = 1300;
  printed = [...printed, under];
  h.overlay.remeasure();
  const moved = h.overlay.marks()[0].drawing.label!;
  assert.ok(!rectsIntersect(moved, under), "moved off what is printed");
});

test("a label goes over the text only when the page has no room left", () => {
  // Everything but the target is printed.
  const full: Rect[] = [
    { x: 0, y: 0, w: 900, h: 100 },
    { x: 0, y: 120, w: 900, h: 480 },
    { x: 0, y: 100, w: 100, h: 20 },
    { x: 260, y: 100, w: 640, h: 20 },
  ];
  const h = setup({ content: () => full });
  assert.equal(
    h.overlay.draw(
      mark({
        kind: "label",
        text: "pivot",
        targets: [{ exhibit: "x1", part: "L1" }],
      }),
    ),
    true,
  );
  const label = h.overlay.marks()[0].drawing.label!;
  assert.ok(!rectsIntersect(label, PARTS.L1), "never over its own target");
  assert.ok(rectContains({ x: 0, y: 0, w: 900, h: 600 }, label));
});

test("by default the layer measures what is printed beside it, not itself", () => {
  // A stand-in page: the layer and a picture in one parent, the picture
  // right where a label below L2 would go.
  const picture: Rect = { x: 90, y: 150, w: 260, h: 60 };
  const node = (tag: string, box?: Rect, kids: object[] = []) => ({
    nodeType: 1,
    localName: tag,
    childNodes: kids,
    children: kids,
    matches: (selector: string) =>
      selector.split(",").some((s) => s.trim() === tag),
    getBoundingClientRect: () =>
      box
        ? { left: box.x, top: box.y, width: box.w, height: box.h }
        : { left: 0, top: 0, width: 0, height: 0 },
  });
  const h = setup();
  const layer = h.layer as unknown as Record<string, unknown>;
  const stage = node("div", undefined, [node("img", picture), layer]);
  layer.parentElement = stage;
  layer.offsetWidth = 900;
  layer.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 900,
    height: 600,
  });
  layer.matches = () => false;
  layer.nodeType = 1;
  layer.childNodes = [];
  h.overlay.draw(mark({ text: "adds at the back", side: "bottom" }));
  const label = h.overlay.marks()[0].drawing.label!;
  assert.ok(!rectsIntersect(label, picture), "not written over the picture");
});

/** A stand-in for the DOM measureContent walks: elements with boxes, text
 * nodes whose line boxes a range reports. */
type FakeNode = {
  nodeType: number;
  nodeValue?: string;
  lines?: Rect[];
  /** The box of the white space starting at each offset of a text node. */
  spaceAt?: Record<number, Rect>;
  localName?: string;
  classes?: string[];
  box?: Rect;
  childNodes: FakeNode[];
  children: FakeNode[];
  matches?(selector: string): boolean;
  getBoundingClientRect?(): {
    left: number;
    top: number;
    width: number;
    height: number;
  };
};
const client = (r: Rect | undefined) =>
  r
    ? { left: r.x, top: r.y, width: r.w, height: r.h }
    : { left: 0, top: 0, width: 0, height: 0 };
const text = (value: string, lines: Rect[]): FakeNode => ({
  nodeType: 3,
  nodeValue: value,
  lines,
  childNodes: [],
  children: [],
});
function elem(
  tag: string,
  kids: FakeNode[] = [],
  extra: { classes?: string[]; box?: Rect; hidden?: boolean } = {},
): FakeNode {
  return {
    nodeType: 1,
    localName: tag,
    childNodes: kids,
    children: kids.filter((k) => k.nodeType === 1),
    matches(selector) {
      return selector.split(",").some((part) => {
        const s = part.trim();
        if (s === tag) return true;
        if (s === "[hidden]") return extra.hidden === true;
        return s.startsWith(".") && (extra.classes ?? []).includes(s.slice(1));
      });
    },
    getBoundingClientRect: () => client(extra.box),
  };
}
function fakeRange() {
  let node: FakeNode | undefined;
  let from: number | undefined;
  return {
    selectNodeContents(n: FakeNode) {
      node = n;
      from = undefined;
    },
    setStart(n: FakeNode, offset: number) {
      node = n;
      from = offset;
    },
    setEnd() {},
    getClientRects: () => {
      if (from === undefined) return (node?.lines ?? []).map(client);
      const space = node?.spaceAt?.[from];
      return space ? [client(space)] : [];
    },
  } as unknown as Range;
}
const measureFake = (root: FakeNode, skip?: FakeNode, left = 0, top = 0) =>
  measureContent({
    root: root as unknown as Element,
    ...(skip ? { skip: skip as unknown as Element } : {}),
    origin: { left, top },
    createRange: fakeRange,
  });

test("what is printed is measured as runs of text per line, pictures and figure ink", () => {
  const layer = elem("div", [text("never", [{ x: 0, y: 0, w: 900, h: 600 }])]);
  const root = elem("div", [
    elem("p", [
      // Two text nodes on one line join; the next line is its own run.
      text("Pick the ", [{ x: 40, y: 100, w: 60, h: 20 }]),
      elem("b", [text("pivot", [{ x: 100, y: 100, w: 40, h: 20 }])]),
      text(" and go on", [
        { x: 140, y: 100, w: 300, h: 20 },
        { x: 40, y: 124, w: 120, h: 20 },
      ]),
    ]),
    // Not printed: screen-reader text, hidden things, white space.
    elem("span", [text("for a reader", [{ x: 0, y: 300, w: 80, h: 20 }])], {
      classes: ["lesson-sr"],
    }),
    elem("div", [text("gone", [{ x: 0, y: 340, w: 80, h: 20 }])], {
      hidden: true,
    }),
    text("   ", [{ x: 0, y: 380, w: 80, h: 20 }]),
    // A 1 px box is not something a label could cover.
    text("x", [{ x: 0, y: 420, w: 1, h: 1 }]),
    elem("img", [], { box: { x: 500, y: 100, w: 120, h: 80 } }),
    elem(
      "svg",
      [
        // The backdrop is left out; the drawn shapes and words count.
        elem("rect", [], { box: { x: 40, y: 200, w: 400, h: 200 } }),
        elem("circle", [], { box: { x: 60, y: 220, w: 40, h: 40 } }),
        elem("g", [
          elem("text", [], { box: { x: 120, y: 230, w: 50, h: 14 } }),
        ]),
        elem("title", [], { box: { x: 40, y: 200, w: 10, h: 10 } }),
      ],
      { box: { x: 40, y: 200, w: 400, h: 200 } },
    ),
    layer,
  ]);
  const found = measureFake(root, layer);
  const has = (r: Rect) =>
    found.some((f) => f.x === r.x && f.y === r.y && f.w === r.w && f.h === r.h);
  assert.ok(has({ x: 40, y: 100, w: 400, h: 20 }), "one run for the line");
  assert.ok(has({ x: 40, y: 124, w: 120, h: 20 }), "the short next line");
  assert.ok(has({ x: 500, y: 100, w: 120, h: 80 }), "the picture");
  assert.ok(has({ x: 60, y: 220, w: 40, h: 40 }), "a drawn shape");
  assert.ok(has({ x: 120, y: 230, w: 50, h: 14 }), "words in a figure");
  assert.equal(found.length, 5, JSON.stringify(found));
  // In the layer's own pixels.
  const moved = measureFake(root, layer, 40, 100);
  assert.ok(
    moved.some((f) => f.x === 0 && f.y === 0 && f.w === 400 && f.h === 20),
  );
});

test("a run of text carries its word spaces; a picture has none", () => {
  const words = text("Pick the pivot", [{ x: 40, y: 100, w: 140, h: 20 }]);
  words.spaceAt = {
    4: { x: 80, y: 100, w: 5, h: 20 },
    8: { x: 120, y: 100, w: 5, h: 20 },
  };
  // A space between two elements is a gap too, though it prints nothing.
  const between = text(" ", []);
  between.spaceAt = { 0: { x: 180, y: 100, w: 5, h: 20 } };
  const after = text("and go", [{ x: 185, y: 100, w: 60, h: 20 }]);
  after.spaceAt = { 3: { x: 213, y: 100, w: 5, h: 20 } };
  // A space a line breaks at, past the run's end, is no gap in it.
  const wrapped = text("on ", [{ x: 40, y: 124, w: 30, h: 20 }]);
  wrapped.spaceAt = { 2: { x: 70, y: 124, w: 5, h: 20 } };
  const root = elem("div", [
    elem("p", [words, between, after, wrapped]),
    elem("img", [], { box: { x: 500, y: 100, w: 120, h: 80 } }),
  ]);
  const found = measureFake(root);
  const line = found.find((f) => f.y === 100 && f.x === 40)!;
  assert.deepEqual(line.gaps, [
    { x: 80, w: 5 },
    { x: 120, w: 5 },
    { x: 180, w: 5 },
    { x: 213, w: 5 },
  ]);
  assert.deepEqual(found.find((f) => f.y === 124)!.gaps, []);
  assert.equal(found.find((f) => f.x === 500)!.gaps, undefined);
});

test("a run of text starts at its first letter: a code line's indent is empty room", () => {
  // "    x = 1": four spaces of indent, then the words.
  const line = text("    x = 1", [{ x: 20, y: 100, w: 72, h: 20 }]);
  line.spaceAt = {
    0: { x: 20, y: 100, w: 32, h: 20 },
    5: { x: 60, y: 100, w: 8, h: 20 },
    7: { x: 76, y: 100, w: 8, h: 20 },
  };
  const found = measureFake(elem("pre", [line]));
  assert.equal(found.length, 1);
  assert.equal(found[0].x, 52);
  assert.equal(found[0].w, 40);
  assert.deepEqual(found[0].gaps, [
    { x: 60, w: 8 },
    { x: 76, w: 8 },
  ]);
});

test("measuring what is printed stops at a cap and survives a page that throws", () => {
  const many = Array.from({ length: CONTENT_RECTS_MAX + 500 }, (_, i) =>
    text("w", [{ x: 10 + (i % 2) * 400, y: i * 30, w: 20, h: 20 }]),
  );
  assert.ok(measureFake(elem("div", many)).length <= CONTENT_RECTS_MAX);
  const broken = elem("div");
  broken.getBoundingClientRect = () => {
    throw new Error("detached");
  };
  broken.localName = "img";
  assert.deepEqual(measureFake(elem("div", [broken])), []);
});

test("words a later mark lands on are written again clear of it", () => {
  const h = setup();
  h.overlay.draw(
    mark({
      key: "note",
      kind: "label",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  const before = h.overlay.marks()[0].drawing.label!;
  // Written just under L1, over the line L2 stands on.
  assert.ok(rectsIntersect(before, PARTS.L2), "first under L1, on L2");
  h.overlay.draw(mark({ key: "line", kind: "underline" }));
  const note = h.overlay.marks().find((m) => m.key === "note")!;
  const line = h.overlay.marks().find((m) => m.key === "line")!;
  const after = note.drawing.label!;
  assert.ok(!rectsIntersect(after, PARTS.L2), "off what the underline names");
  assert.ok(!rectsIntersect(after, line.drawing.bounds), "off its ink");
  // The group on the page shows the words where they are now.
  const group = h.groups().find((g) => g.getAttribute("data-mark") === "note")!;
  const b = note.drawing.bounds;
  assert.equal(
    group.getAttribute("data-bounds"),
    [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10).join(","),
  );
});

test("words already written are wiped out and written again, never moved in one frame", () => {
  const h = setup();
  h.overlay.draw(
    mark({
      key: "note",
      kind: "label",
      text: "the pivot",
      targets: [{ exhibit: "x1", part: "L1" }],
    }),
  );
  h.advance(20_000);
  const note = () =>
    h.groups().find((g) => g.getAttribute("data-mark") === "note")!;
  const written = wordsOf(note())!
    .all("path")
    .map((path) => path.getAttribute("d"));
  assert.ok(h.overlay.marks()[0].done);
  assert.ok(written.every((d) => d));
  // A later mark lands on the words.
  h.overlay.draw(mark({ key: "line", kind: "underline" }));
  const erasing = () =>
    note()
      .all("g")
      .find((g) => g.getAttribute("class") === "live-mark-erasing");
  // In that frame the old words are still there, as they were, and the new
  // ones are not yet begun.
  assert.deepEqual(
    erasing()!
      .all("path")
      .map((path) => path.getAttribute("d")),
    written,
  );
  const fresh = () =>
    wordsOf(note())!
      .all("path")
      .filter((path) => !erasing()?.all("path").includes(path))
      .map((path) => path.getAttribute("d") ?? "");
  assert.ok(
    fresh().every((d) => !d),
    "nothing new written in the same frame",
  );
  const moved = h.overlay.marks().find((m) => m.key === "note")!;
  assert.equal(moved.done, false);
  // They are wiped out left to right.
  h.advance(ERASE_MS / 2);
  assert.match(erasing()!.getAttribute("style") ?? "", /inset\(0 0 0 \d/);
  assert.ok(
    fresh().every((d) => !d),
    "not written while being wiped",
  );
  h.advance(ERASE_MS / 2 + REWRITE_PAUSE_MS + 120);
  assert.equal(erasing(), undefined, "wiped away");
  // Then written again, stroke by stroke.
  const part = fresh();
  assert.ok(part.some((d) => d) && part.some((d) => !d), "part way written");
  h.advance(20_000);
  assert.ok(fresh().every((d) => d));
  assert.ok(h.overlay.marks().find((m) => m.key === "note")!.done);
});
