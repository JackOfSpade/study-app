// The part registry (src/live-parts.ts) on a stand-in page built from the
// lesson renderer's own node tree: a named part of each kind of block is
// found where it is drawn, quoted words are found across lines and cells,
// and what is not there comes back as nothing.
import assert from "node:assert/strict";
import test from "node:test";
import { exhibitParts } from "../scripts/lib/class-plan-schema.mjs";
import { formatNote } from "../scripts/lib/live-tutor.mjs";
import { LIVE_LIMITS } from "../scripts/live-route.mjs";
import type { PlanExhibit } from "../scripts/lib/class-plan-schema.mjs";
import type { MarkTarget } from "../scripts/lib/live-tutor.mjs";
import { lessonTree } from "../src/lesson-render";
import type { LessonBlock, LessonDoc } from "../src/lesson-types";
import {
  NOTE_BYTES_MAX,
  PARTS_NOTE_BYTES,
  PARTS_TOLD_MAX,
  measureQuote,
  measureTarget,
  partLabels,
  partNames,
  partsForTutor,
  partsListing,
  partsWithin,
} from "../src/live-parts";
import type { PartScope } from "../src/live-parts";
import { FakeEl, fakeRange, fromTree, layout } from "./helpers/fake-page";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">' +
  '<defs><marker id="tip" markerWidth="4" markerHeight="4"><path d="M0 0L4 2L0 4z"/></marker></defs>' +
  '<rect id="front" x="10" y="10" width="100" height="50" fill="#dde"/>' +
  '<g id="back"><text x="20" y="40" font-size="16">back of the line</text></g></svg>';

const BLOCKS: Record<string, J> = {
  code: {
    kind: "code",
    language: "python",
    code: "q = deque()\nq.append(3)\n\nq.popleft()",
  },
  table: {
    kind: "table",
    columns: ["Operation", "Cost"],
    rows: [
      ["append", "constant"],
      ["popleft", "constant"],
    ],
  },
  steps: {
    kind: "steps",
    alt: "The queue after each call.",
    code: "q.append(3)\nq.append(7)",
    frames: [
      { caption: "After the first append", line: 1, cells: ["3"] },
      { caption: "After the second append", line: 2, cells: ["3", "7"] },
    ],
  },
  board: {
    kind: "board",
    alt: "Two boxes and an arrow.",
    change: {
      ops: [
        {
          op: "add",
          elements: [
            { id: "a", type: "rect", x: 80, y: 80, w: 160, h: 80, label: "A" },
            { id: "b", type: "rect", x: 480, y: 80, w: 160, h: 80, label: "B" },
            { id: "ab", type: "connector", from: "a", to: "b" },
          ],
        },
      ],
    },
  },
  svg: { kind: "svg", alt: "A queue.", shows: "A row of boxes.", svg: SVG },
  prose: {
    kind: "prose",
    text: "A queue is first in, first out. The first item added is the first item removed.",
  },
};

/** One block drawn by the lesson renderer, on the stand-in page. */
function page(kind: keyof typeof BLOCKS | J, options: { wrap?: number } = {}) {
  const block: J = typeof kind === "string" ? BLOCKS[kind] : kind;
  const doc = {
    v: 1,
    title: "T",
    summary: "S",
    minutes: 3,
    sections: [{ id: "one", title: "One", blocks: [block as LessonBlock] }],
  } as LessonDoc;
  const whole = fromTree(lessonTree(doc, {}));
  // The block's own figure, as an exhibit holds it on the stage.
  const root = new FakeEl("article");
  const body = new FakeEl("div");
  body.setAttribute("class", "live-exhibit-body");
  const figure =
    whole.querySelector(
      "figure.lesson-figure, div.lesson-prose, div.lesson-callout",
    ) ?? whole;
  body.append(figure);
  root.append(body);
  layout(root, options);
  const exhibit = { id: "x1", block } as PlanExhibit;
  const scope: PartScope = {
    root: root as unknown as Element,
    block,
    origin: { left: 0, top: 0 },
    labels: partLabels(exhibit),
    createRange: () => fakeRange(root) as unknown as Range,
  };
  return { root, scope, exhibit, relayout: () => layout(root, options) };
}

const part = (name: string): MarkTarget => ({ exhibit: "x1", part: name });

test("the renderer names code lines, table cells and step cells in the page", () => {
  const code = page("code").root;
  assert.deepEqual(
    code
      .querySelectorAll(".lesson-line")
      .map((el) => el.getAttribute("data-line")),
    ["1", "2", "3", "4"],
  );
  const table = page("table").root;
  assert.deepEqual(
    table.querySelectorAll("th").map((el) => el.getAttribute("data-col")),
    ["1", "2"],
  );
  assert.deepEqual(
    table
      .querySelectorAll("td")
      .map(
        (el) => `${el.getAttribute("data-row")}:${el.getAttribute("data-col")}`,
      ),
    ["1:1", "1:2", "2:1", "2:2"],
  );
  assert.deepEqual(
    table
      .querySelectorAll("tr[data-row]")
      .map((el) => el.getAttribute("data-row")),
    ["1", "2"],
  );
  const steps = page("steps").root;
  assert.equal(
    steps.querySelector("figure.lesson-steps")?.getAttribute("data-frame"),
    "1",
  );
  assert.deepEqual(
    steps
      .querySelectorAll(".lesson-cell")
      .map((el) => el.getAttribute("data-cell")),
    ["1", "2"],
  );
  assert.deepEqual(
    steps
      .querySelectorAll(".lesson-steps-code .lesson-line, .lesson-line")
      .map((el) => el.getAttribute("data-line")),
    ["1", "2"],
  );
});

test("every part exhibitParts names is found on the page, each in its own place", () => {
  for (const kind of ["code", "table", "board", "svg"] as const) {
    const { scope, exhibit } = page(kind);
    const parts = exhibitParts(exhibit);
    assert.ok(parts.length > 0, kind);
    const seen = new Set<string>();
    for (const each of parts) {
      const got = measureTarget(scope, part(each.id));
      assert.ok(got, `${kind} ${each.id}`);
      assert.ok(got.box.w > 0 && got.box.h > 0, `${kind} ${each.id}`);
      assert.equal(got.label, each.label);
      seen.add(JSON.stringify(got.box));
    }
    // Rows hold their cells, so only the leaves are told apart here.
    assert.ok(seen.size >= Math.min(3, parts.length), kind);
  }
});

test("a code line is measured by its text, not by the panel's width", () => {
  const { scope } = page("code");
  const line = measureTarget(scope, part("L2"));
  assert.ok(line);
  // "q.append(3)" is 11 characters of 8 px.
  assert.equal(line.box.w, 88);
  assert.equal(line.lines.length, 1);
  assert.deepEqual(line.lines[0], line.box);
  assert.equal(line.label, "q.append(3)");
  // Line 4 is the fourth line shown: the blank line keeps its number.
  const last = measureTarget(scope, part("L4"));
  assert.equal(last?.label, "q.popleft()");
  assert.ok(last && last.box.y > line.box.y);
  // The blank line and a line past the end have nothing to point at.
  assert.equal(measureTarget(scope, part("L3")), undefined);
  assert.equal(measureTarget(scope, part("L9")), undefined);
});

test("a table's cell, row and column are three different things", () => {
  const { scope } = page("table");
  const cell = measureTarget(scope, part("r2c1"));
  const row = measureTarget(scope, part("r2"));
  const column = measureTarget(scope, part("c2"));
  assert.ok(cell && row && column);
  assert.equal(cell.label, "Operation: popleft");
  assert.equal(cell.box.w, "popleft".length * 8);
  assert.ok(row.box.h > cell.box.h, "the row holds both its cells");
  assert.equal(column.label, "column Cost");
  assert.ok(column.box.y < cell.box.y, "the heading is above the rows");
  // A column is the heading and every cell under it, not the heading alone.
  const last = measureTarget(scope, part("r2c2"));
  assert.ok(last);
  assert.ok(column.box.y + column.box.h >= last.box.y + last.box.h);
  assert.equal(column.lines.length, 3, "its heading and its two cells");
  // The other column is not part of it.
  const other = measureTarget(scope, part("c1"));
  assert.ok(other);
  assert.equal(other.lines.length, 3);
  assert.ok(!other.lines.some((line) => line.y === last.box.y));
  assert.equal(measureTarget(scope, part("c3")), undefined);
  assert.equal(measureTarget(scope, part("r3c1")), undefined);
  assert.equal(measureTarget(scope, part("r1c3")), undefined);
  assert.equal(measureTarget(scope, part("L1")), undefined);
});

test("a step's parts are found only while the figure shows that step", () => {
  const { scope, root, relayout } = page("steps");
  assert.ok(measureTarget(scope, part("L2")), "its code is always there");
  assert.equal(measureTarget(scope, part("f1c1"))?.label, "step 1, cell 1: 3");
  assert.equal(
    measureTarget(scope, part("f1"))?.label,
    "After the first append",
  );
  // The second cell belongs to step 2, which is not on show.
  assert.equal(measureTarget(scope, part("f2c2")), undefined);
  assert.equal(measureTarget(scope, part("f2")), undefined);
  // With leave to turn the figure, the step is turned to first.
  const turned: number[] = [];
  const figure = root.querySelector("figure.lesson-steps")!;
  const turning: PartScope = {
    ...scope,
    goStep(frame) {
      turned.push(frame);
      // The figure has two steps and never goes past its last.
      figure.setAttribute("data-frame", String(Math.min(1, frame) + 1));
      for (const cell of root.querySelectorAll(".lesson-cell"))
        cell.hidden = false;
      relayout();
    },
  };
  const cell = measureTarget(turning, part("f2c2"));
  assert.ok(cell);
  assert.deepEqual(turned, [1]);
  // Already there: nothing is turned again.
  assert.ok(measureTarget(turning, part("f2c1")));
  assert.deepEqual(turned, [1]);
  assert.equal(measureTarget(turning, part("f9c1")), undefined);
  assert.deepEqual(turned, [1, 8]);
});

test("a board element is found by its place in the figure, and an svg part by its id", () => {
  const board = page("board");
  const a = measureTarget(board.scope, part("a"));
  const b = measureTarget(board.scope, part("b"));
  const arrow = measureTarget(board.scope, part("ab"));
  assert.ok(a && b && arrow);
  assert.notDeepEqual(a.box, b.box);
  assert.equal(a.label, "A");
  assert.equal(measureTarget(board.scope, part("zz")), undefined);
  // No element id is written into the page: the registry reads the block.
  const ids = board.root
    .querySelectorAll("[data-board-index]")
    .flatMap((el) => [...el.attrs.values()]);
  assert.ok(!ids.includes("ab"));

  const svg = page("svg");
  assert.equal(
    measureTarget(svg.scope, part("back"))?.label,
    "back of the line",
  );
  assert.ok(measureTarget(svg.scope, part("front")));
  // A definition is not a part, and neither is an id nobody drew.
  assert.equal(measureTarget(svg.scope, part("tip")), undefined);
  assert.equal(measureTarget(svg.scope, part("nothing")), undefined);
});

test("the whole exhibit can be pointed at", () => {
  const { scope } = page("table");
  const whole = measureTarget({ ...scope, title: "Costs" }, { exhibit: "x1" });
  const cell = measureTarget(scope, part("r1c1"));
  assert.ok(whole && cell);
  assert.equal(whole.label, "Costs");
  assert.ok(whole.box.h > cell.box.h);
});

test("quoted words are found where they are, as one rectangle per line", () => {
  const { scope } = page("prose");
  const found = measureQuote(scope, "first in, first out");
  assert.ok(found);
  assert.equal(found.lines.length, 1);
  assert.equal(found.box.w, "first in, first out".length * 8);
  assert.equal(found.box.x, 10 + "A queue is ".length * 8);
  assert.equal(found.matches, 1);
  assert.equal(found.label, "first in, first out");
});

test("a quote that wraps over lines gets a rectangle for each line", () => {
  const { scope } = page("prose", { wrap: 20 });
  const quote = "first in, first out. The first item added";
  const found = measureQuote(scope, quote);
  assert.ok(found);
  assert.ok(found.lines.length >= 3, `${found.lines.length} lines`);
  const tops = found.lines.map((line) => line.y);
  assert.deepEqual(
    tops,
    [...tops].sort((a, b) => a - b),
  );
  assert.equal(new Set(tops).size, tops.length);
  // Every character of the quote is covered once (spaces included).
  assert.equal(
    found.lines.reduce((sum, line) => sum + line.w, 0),
    quote.length * 8,
  );
});

test("white space and line breaks in a quote do not matter; capitals matter first", () => {
  const prose = page("prose").scope;
  assert.ok(measureQuote(prose, "first   in,\nfirst out"));
  assert.ok(measureQuote(prose, "firstin,firstout"));
  // As written when it can be, otherwise without regard to capitals.
  const exact = measureQuote(prose, "The first item");
  const loose = measureQuote(prose, "the FIRST item added");
  assert.ok(exact && loose);
  assert.equal(exact.box.x, loose.box.x);
  // Across two code lines, and from one table cell into the next.
  const code = page("code").scope;
  const lines = measureQuote(code, "q = deque() q.append(3)");
  assert.equal(lines?.lines.length, 2);
  const table = page("table").scope;
  assert.equal(measureQuote(table, "append constant")?.lines.length, 2);
});

test("words that are not there are not found, and line numbers are not words", () => {
  const prose = page("prose").scope;
  assert.equal(measureQuote(prose, "last in, first out"), undefined);
  assert.equal(measureQuote(prose, "   "), undefined);
  assert.equal(
    measureTarget(prose, { exhibit: "x1", quote: "stack" }),
    undefined,
  );
  // "1" is a line number in the page, but only "3" is in the code.
  const code = page("code").scope;
  assert.equal(measureQuote(code, "1"), undefined);
  assert.equal(measureQuote(code, "3")?.matches, 1);
  // The words of a screen reader's text version of a figure are not on show.
  const steps = page("steps").scope;
  assert.equal(measureQuote(steps, "The queue after each call."), undefined);
});

test("words that appear several times are counted, so the caller can refuse them", () => {
  const { scope } = page("prose");
  const found = measureQuote(scope, "first");
  assert.ok(found);
  assert.equal(found.matches, 4);
  assert.equal(found.box.x, 10 + "A queue is ".length * 8);
  // More of the surrounding words pick one place.
  assert.equal(measureQuote(scope, "first item added")?.matches, 1);
});

test("a quote means whole words where the page has them", () => {
  // "n" is the name n, not the third letter of "function".
  const code = page({
    kind: "code",
    language: "js",
    code: "function count(items) {\n  let n = items.length\n  return items\n}",
  }).scope;
  const n = measureQuote(code, "n");
  assert.ok(n);
  assert.equal(n.matches, 1);
  assert.equal(n.box.y, measureTarget(code, part("L2"))?.box.y);
  assert.equal(n.box.w, 8);
  // Part of a longer word is still found when that is all there is.
  const inside = measureQuote(code, "unct");
  assert.equal(inside?.matches, 1);
  assert.equal(inside?.box.y, measureTarget(code, part("L1"))?.box.y);

  // "is a" is those two words, not the inside of "isArray".
  const prose = page({
    kind: "prose",
    text: "Call isArray(x) first. A list is a sequence.",
  }).scope;
  const words = measureQuote(prose, "is a");
  assert.ok(words);
  assert.equal(words.matches, 1);
  assert.equal(words.box.x, 10 + "Call isArray(x) first. A list ".length * 8);
  // Spaces the page has may still be left out of a quote.
  assert.equal(measureQuote(prose, "listisa")?.matches, 1);
});

test("a run of letters is never found across two cells or two lines", () => {
  const table = page({
    kind: "table",
    columns: ["a", "b"],
    rows: [
      ["10", "5"],
      ["7", "105"],
    ],
  }).scope;
  // "105" is the last cell, not "10" beside "5".
  const found = measureQuote(table, "105");
  assert.ok(found);
  assert.equal(found.matches, 1);
  assert.equal(found.box.y, measureTarget(table, part("r2c2"))?.box.y);
  assert.equal(measureQuote(table, "57"), undefined);
  // With the space the quote says so itself.
  assert.equal(measureQuote(table, "5 7")?.lines.length, 2);
  const code = page("code").scope;
  assert.equal(measureQuote(code, "deque()q.append"), undefined);
  assert.equal(measureQuote(code, "deque() q.append")?.lines.length, 2);
});

test("quoted words measured again stay where they were found, or are gone", () => {
  const { scope, root, relayout } = page("steps");
  const figure = root.querySelector("figure.lesson-steps")!;
  const caption = root.querySelector(".lesson-steps-caption")!;
  const first = measureQuote(scope, "the first append");
  assert.ok(first?.place);
  // Still there: the same words at the same place.
  assert.deepEqual(
    measureQuote(scope, "the first append", first.place)?.box,
    first.box,
  );
  // The figure is stepped on. Even if the new step holds the same words,
  // they are not the words that were marked.
  figure.setAttribute("data-frame", "2");
  relayout();
  assert.ok(measureQuote(scope, "the first append"), "found afresh");
  assert.equal(measureQuote(scope, "the first append", first.place), undefined);
  // The figure's code does not change with the step: a quote from it stays.
  figure.setAttribute("data-frame", "1");
  const code = measureQuote(scope, "q.append(7)");
  assert.ok(code?.place);
  figure.setAttribute("data-frame", "2");
  assert.deepEqual(
    measureQuote(scope, "q.append(7)", code.place)?.box,
    code.box,
  );
  // The words go from where they were (the caption now says something
  // else) while the same words stand elsewhere on the exhibit: the mark is
  // not moved there.
  figure.setAttribute("data-frame", "1");
  const text = caption.childNodes[0] as { nodeValue: string };
  text.nodeValue = "After q.append(3)";
  relayout();
  const moved = measureQuote(scope, "After the first append", first.place);
  assert.equal(moved, undefined);
  // Through measureTarget the place is passed on the same way.
  const again = measureTarget(scope, { exhibit: "x1", quote: "q.append(3)" });
  assert.ok(again?.place);
  assert.ok(
    measureTarget(scope, { exhibit: "x1", quote: "q.append(3)" }, again.place),
  );
  assert.equal(
    measureTarget(scope, { exhibit: "x1", quote: "q.append(3)" }, "9/L9/0"),
    undefined,
  );
});

test("a turned figure is reported, once", () => {
  const { scope, root, relayout } = page("steps");
  const figure = root.querySelector("figure.lesson-steps")!;
  const turning: PartScope = {
    ...scope,
    goStep(frame) {
      figure.setAttribute("data-frame", String(Math.min(1, frame) + 1));
      for (const cell of root.querySelectorAll(".lesson-cell"))
        cell.hidden = false;
      relayout();
    },
  };
  assert.equal(measureTarget(turning, part("f1c1"))?.turned, undefined);
  assert.equal(measureTarget(turning, part("f2c2"))?.turned, true);
  assert.equal(measureTarget(turning, part("f2c1"))?.turned, undefined);
});

/** A panel that shows only part of what is inside it, as a code panel with
 * a long line does: 100 px wide from x = 10, scrolled by `scrollLeft`. */
function panelled() {
  const made = page({
    kind: "code",
    language: "js",
    code: "const total = items.reduce((sum, item) => sum + item.price, 0)",
  });
  const pre = made.root.querySelector(".lesson-pre") ?? made.root;
  const panel = pre as unknown as {
    scrollLeft: number;
    getBoundingClientRect(): unknown;
  };
  panel.scrollLeft = 0;
  panel.getBoundingClientRect = () => ({
    left: 10,
    top: 0,
    width: 100,
    height: 400,
  });
  const scope: PartScope = {
    ...made.scope,
    styleOf: (el) =>
      el === (pre as unknown as Element)
        ? { overflowX: "auto", overflowY: "auto" }
        : { overflowX: "visible", overflowY: "visible" },
    // The text moves left as the panel scrolls.
    createRange: () => {
      const range = fakeRange(made.root);
      return {
        ...range,
        getClientRects: () =>
          range
            .getClientRects()
            .map((box) => ({ ...box, left: box.left - panel.scrollLeft })),
      } as unknown as Range;
    },
  };
  return { scope, panel };
}

test("a target is cut to what its scrolling panel shows", () => {
  const { scope, panel } = panelled();
  // The line is 61 characters (488 px); the panel shows 100 px of it.
  const line = measureTarget(scope, part("L1"));
  assert.ok(line);
  assert.equal(line.box.x, 10);
  assert.equal(line.box.w, 100);
  assert.deepEqual(line.lines, [line.box]);
  // Words past the panel's edge are not on show: no mark is drawn outside.
  assert.equal(measureQuote(scope, "item.price"), undefined);
  assert.equal(
    measureTarget(scope, { exhibit: "x1", quote: "item.price" }),
    undefined,
  );
  // Words that straddle the edge are cut at it.
  const cut = measureQuote(scope, "total = items");
  assert.ok(cut);
  assert.equal(cut.box.x + cut.box.w, 110);
  // Scrolled into view, they are measured where they now are.
  const code = "const total = items.reduce((sum, item) => sum + item.price, 0)";
  panel.scrollLeft = code.indexOf("item.price") * 8 - 10;
  const shown = measureQuote(scope, "item.price");
  assert.ok(shown);
  assert.equal(shown.box.w, "item.price".length * 8);
  assert.ok(shown.box.x >= 10 && shown.box.x + shown.box.w <= 110);
});

test("a new mark's target is scrolled into view inside its panel", () => {
  const { scope, panel } = panelled();
  const target: MarkTarget = { exhibit: "x1", quote: "item.price" };
  // Measured again (not a new mark): nothing is scrolled for it.
  assert.equal(measureTarget(scope, target), undefined);
  assert.equal(panel.scrollLeft, 0);
  const found = measureTarget({ ...scope, reveal: true }, target);
  assert.ok(found);
  assert.ok(panel.scrollLeft > 0);
  assert.equal(found.box.w, "item.price".length * 8);
  assert.ok(found.box.x >= 10 && found.box.x + found.box.w <= 110);
  // Already on show: left where it is.
  const at = panel.scrollLeft;
  assert.ok(measureTarget({ ...scope, reveal: true }, target));
  assert.equal(panel.scrollLeft, at);
});

test("rectangles are in the drawing layer's own pixels", () => {
  const { scope } = page("code");
  const plain = measureTarget(scope, part("L2"));
  const moved = measureTarget(
    { ...scope, origin: { left: 100, top: 40 } },
    part("L2"),
  );
  const zoomed = measureTarget(
    { ...scope, origin: { left: 0, top: 0, scale: 2 } },
    part("L2"),
  );
  assert.ok(plain && moved && zoomed);
  assert.equal(moved.box.x, plain.box.x - 100);
  assert.equal(moved.box.y, plain.box.y - 40);
  assert.equal(zoomed.box.w, plain.box.w / 2);
  assert.equal(zoomed.lines[0].x, plain.box.x / 2);
});

test("the tutor is told an exhibit's parts by full name, sixty at most", () => {
  const code = { id: "x2", block: BLOCKS.code } as PlanExhibit;
  assert.deepEqual(partNames(code), ["x2.L1", "x2.L2", "x2.L4"]);
  assert.deepEqual(partsForTutor(code), [
    { name: "x2.L1", description: "q = deque()" },
    { name: "x2.L2", description: "q.append(3)" },
    { name: "x2.L4", description: "q.popleft()" },
  ]);
  // A step-through names every cell of every step.
  const frames = Array.from({ length: 8 }, (_, f) => ({
    caption: `Step ${f + 1}`,
    cells: Array.from({ length: 9 }, (_, c) => String(c)),
  }));
  const steps = {
    id: "x4",
    block: { kind: "steps", alt: "A trace.", frames },
  } as unknown as PlanExhibit;
  const all = partNames(steps);
  assert.equal(all.length, 80);
  const told = partsForTutor(steps);
  assert.equal(told.length, PARTS_TOLD_MAX + 1);
  assert.equal(
    told[PARTS_TOLD_MAX],
    "and 20 more, named the same way (x4.f7 to x4.f8c9)",
  );
  // Prose has no named parts: its words are quoted.
  assert.deepEqual(
    partsForTutor({ id: "x7", block: BLOCKS.prose } as PlanExhibit),
    [],
  );
});

test("the parts lists of one note stay inside a budget of bytes", () => {
  // The limit the class budgets against is the relay's own.
  assert.equal(NOTE_BYTES_MAX, LIVE_LIMITS.noteBytes);
  assert.ok(PARTS_NOTE_BYTES < NOTE_BYTES_MAX);
  // Three step-through figures of the largest kind: sixty parts told each,
  // every label as long as a label gets.
  const large = (id: string) =>
    ({
      id,
      block: {
        kind: "steps",
        alt: "A trace.",
        frames: Array.from({ length: 8 }, (_, f) => ({
          caption: `Step ${f + 1}: ${"the pointer moves on by one more place ".repeat(3)}`,
          cells: Array.from({ length: 9 }, (_, c) => `value number ${c}`),
        })),
      },
    }) as unknown as PlanExhibit;
  const three = [large("x1"), large("x2"), large("x3")];
  const bytes = (parts: ReturnType<typeof partsWithin>) =>
    Buffer.byteLength(formatNote({ newlyShown: parts }));
  // With room for all, all are listed in full.
  const all = partsWithin(three, 1_000_000);
  assert.deepEqual(
    all.map((each) => each.parts.length),
    [61, 61, 61],
  );
  const whole = bytes(all);
  // Inside the budget: in order, in full while there is room, then by how
  // the parts are named.
  const some = partsWithin(three, Math.ceil(whole / 3) + 200);
  assert.equal(some[0].parts.length, 61);
  assert.deepEqual(some[1].parts, ["80 parts, named like x2.f1 to x2.f8c9"]);
  assert.deepEqual(some[2].parts, ["80 parts, named like x3.f1 to x3.f8c9"]);
  assert.ok(bytes(some) <= Math.ceil(whole / 3) + 200 + 400);
  // No room at all still says that the parts exist and how they are named.
  const none = partsWithin(three, 0);
  assert.deepEqual(
    none.map((each) => each.parts.length),
    [1, 1, 1],
  );
  // A small exhibit after a large one that did not fit is still listed.
  const small = { id: "x9", block: BLOCKS.code } as PlanExhibit;
  const mixed = partsWithin([large("x1"), small], 600);
  assert.equal(mixed[0].parts.length, 1);
  assert.equal(mixed[1].parts.length, 3);
  // The default budget, beside the longest interruption, the longest
  // learner message and six problems, stays under the relay's limit.
  const rest = formatNote({
    elapsedMs: 600_000,
    timeLeft: 3,
    uncovered: ["p4", "p5"],
    onScreen: ["x1", "x2", "x3"],
    scratchBoard: true,
    marks: 12,
    openCheck: "c2",
    checksLeft: ["c3"],
    problems: Array.from({ length: 6 }, (_, i) => `${i} ${"p".repeat(400)}`),
    interrupted: { heard: "h".repeat(5000), unheard: "u".repeat(5000) },
    learner: { text: "w".repeat(3000), typed: true },
  });
  const room = Math.max(
    0,
    Math.min(PARTS_NOTE_BYTES, NOTE_BYTES_MAX - 400 - Buffer.byteLength(rest)),
  );
  const note = `${rest}\n${formatNote({ newlyShown: partsWithin(three, room) })}`;
  assert.ok(
    Buffer.byteLength(note) < LIVE_LIMITS.noteBytes,
    `${Buffer.byteLength(note)} bytes`,
  );
  // Prose has no parts and takes no line.
  assert.deepEqual(
    partsWithin([{ id: "x7", block: BLOCKS.prose } as PlanExhibit]),
    [],
  );
});

test("the listing of a step-through figure with code says that a blank line has no part", () => {
  const withBlank = {
    id: "x6",
    block: {
      kind: "steps",
      alt: "A trace.",
      code: "a = 1\n\nb = 2",
      frames: [{ caption: "One", cells: ["a"] }],
    },
  } as unknown as PlanExhibit;
  const names = new Set(partNames(withBlank));
  // The blank middle line is not a part, so a mark on it cannot resolve.
  assert.equal(names.has("x6.L2"), false);
  const [codeLine] = partsListing(true, [withBlank])[0].parts;
  assert.equal(typeof codeLine, "string");
  assert.match(codeLine as string, /code lines; a blank line has no part\)$/);
});

test("a step-through figure is listed to the tutor by its pattern, and every cell still resolves", () => {
  const steps = {
    id: "x4",
    block: {
      kind: "steps",
      alt: "A trace.",
      frames: Array.from({ length: 6 }, (_, f) => ({
        caption: `Step ${f + 1}: the pointer moves on by one more place`,
        cells: Array.from({ length: 10 }, (_, c) => `value ${c}`),
      })),
    },
  } as unknown as PlanExhibit;
  assert.equal(partNames(steps).length, 66);
  const listed = partsListing(true, [steps]);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "x4");
  const line = formatNote({ newlyShown: listed });
  assert.ok(line.length < 400, `${line.length} characters`);
  assert.equal(
    line,
    "[parts of x4: x4.f1..f6 (steps); each step has cells c1..c10, named with the step: x4.f1c1 is cell 1 of step 1]",
  );
  // The names the tutor can write from it are all real part names: a cell
  // of step 3, and the last cell of the last step.
  const names = new Set(partNames(steps));
  for (const named of ["x4.f3", "x4.f3c4", "x4.f6c10", "x4.f1c1"])
    assert.ok(names.has(named), `${named} resolves`);
  assert.equal(names.has("x4.f3c11"), false);
  // With code lines they are one range, and a step with fewer cells is said.
  const uneven = {
    id: "x5",
    block: {
      kind: "steps",
      alt: "A trace.",
      code: "a = 1\nb = 2\n\nc = 3",
      frames: [
        { caption: "One", line: 1, cells: [] },
        { caption: "Two", line: 2, cells: ["1", "2", "3"] },
        { caption: "Three", line: 3, cells: ["1"] },
      ],
    },
  } as unknown as PlanExhibit;
  assert.deepEqual(partsListing(true, [uneven])[0].parts, [
    "x5.L1..L4 (code lines; a blank line has no part)",
    "x5.f1..f3 (steps)",
    "each step has cells c1..c3 (some steps have fewer), named with the step: x5.f2c1 is cell 1 of step 2",
  ]);
  // Other exhibits are listed as before, in the order given.
  const code = { id: "x2", block: BLOCKS.code } as PlanExhibit;
  const mixed = partsListing(true, [steps, code]);
  assert.deepEqual(
    mixed.map((each) => each.id),
    ["x4", "x2"],
  );
  assert.deepEqual(mixed[1].parts, partsForTutor(code));
});

test("parts are listed to the tutor only when drawing is on", () => {
  const code = { id: "x2", block: BLOCKS.code } as PlanExhibit;
  assert.deepEqual(partsListing(false, [code]), []);
  assert.deepEqual(partsListing(true, [code]), [
    { id: "x2", parts: partsForTutor(code) },
  ]);
  assert.equal(formatNote({ newlyShown: partsListing(false, [code]) }), "");
  assert.match(
    formatNote({ newlyShown: partsListing(true, [code]) }),
    /^\[parts of x2: x2\.L1 \(q = deque\(\)\); x2\.L2 /,
  );
});
