import assert from "node:assert/strict";
import test from "node:test";
import {
  BOARD_PALETTE,
  boardMarkup,
  boardSvg,
  boardTextVersion,
  elementsAtStep,
  layoutBoard,
} from "../src/board-figure";
import type { LessonNode } from "../src/lesson-figures";
import { applyChange, lintBoard } from "../scripts/lib/board-schema.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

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

function walk(node: LessonNode, visit: (n: LessonNode) => void) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}
const find = (node: LessonNode, pick: (n: LessonNode) => boolean) => {
  const found: LessonNode[] = [];
  walk(node, (n) => {
    if (pick(n)) found.push(n);
  });
  return found;
};
const groups = (svg: LessonNode) =>
  find(
    svg,
    (n) => n.tag === "g" && n.attrs?.["data-board-index"] !== undefined,
  );

const opts = { uid: "u1", title: "A board" };

test("BOARD_PALETTE names every palette colour", () => {
  assert.deepEqual(Object.keys(BOARD_PALETTE).sort(), [
    "amber",
    "blue",
    "coral",
    "gray",
    "green",
    "ink",
    "pink",
    "purple",
    "red",
    "teal",
  ]);
});

test("layoutBoard: connector ends sit on the two box edges", () => {
  const board = scene(
    rect("a", { x: 0, y: 0, w: 100, h: 100 }),
    rect("b", { x: 300, y: 0, w: 100, h: 100 }),
    { id: "c", type: "connector", from: "a", to: "b" },
  );
  const layout = layoutBoard(board);
  const c = layout.items[2].connector!;
  assert.deepEqual([c.x1, c.y1, c.x2, c.y2], [100, 50, 300, 50]);
  assert.equal(c.d, undefined);
  const curved = layoutBoard(
    scene(
      rect("a", { x: 0, y: 0, w: 100, h: 100 }),
      rect("b", { x: 300, y: 0, w: 100, h: 100 }),
      { id: "c", type: "connector", from: "a", to: "b", curve: 1 },
    ),
  ).items[2].connector!;
  assert.match(curved.d!, /^M 100 50 Q 200 \S+ 300 50$/);
  assert.notEqual(curved.my, 50);
});

test("layoutBoard: a label wider than the gap between two boxes sits clear of both", () => {
  // The classroom-6 board: five boxes in one row of the boxes grid, about 44px apart.
  const nodes = ["value is 42", "isText false", "isText true", "toUpperCase()", "TypeError"]; // prettier-ignore
  const labels = ["check", "reassign", "if passes", "runs on 42"];
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "flip",
          nodes: nodes.map((label, col) => ({ id: `n${col}`, label, col, row: 2 })), // prettier-ignore
          edges: labels.map((label, i) => ({ from: `n${i}`, to: `n${i + 1}`, label })), // prettier-ignore
        },
      ],
    } as J,
    "tutor",
  );
  const layout = layoutBoard(board);
  const boxes = layout.items.filter((i) => i.element.type === "rect");
  const chips = layout.items.filter((i) => i.label && i.element.type === "connector"); // prettier-ignore
  assert.equal(chips.length, 4);
  for (const chip of chips) {
    const l = chip.label!.box;
    for (const { box } of boxes)
      assert.ok(
        l.y + l.h <= box!.y || l.x + l.w <= box!.x || l.x >= box!.x + box!.w,
        `"${(chip.element as J).label}" covers a box`,
      );
  }
  // A short label that fits the gap keeps its usual place just above the arrow.
  const near = layoutBoard(
    scene(
      rect("a", { x: 0, y: 0, w: 100, h: 100 }),
      rect("b", { x: 300, y: 0, w: 100, h: 100 }),
      { id: "c", type: "connector", from: "a", to: "b", label: "go" },
    ),
  ).items[2].label!;
  assert.equal(near.y, 50 - 18);
});

test("layoutBoard: connectors clip to an ellipse", () => {
  const board = scene(
    { id: "e", type: "ellipse", cx: 100, cy: 100, rx: 50, ry: 20 },
    rect("b", { x: 300, y: 80, w: 100, h: 40 }),
    { id: "c", type: "connector", from: "e", to: "b" },
  );
  const c = layoutBoard(board).items[2].connector!;
  assert.equal(c.x1, 150);
  assert.equal(c.y1, 100);
  assert.equal(c.x2, 300);
});

test("layoutBoard: shape labels wrap to the shape width", () => {
  const board = scene(
    rect("a", {
      x: 0,
      y: 0,
      w: 80,
      h: 80,
      label: "Authorization server for tokens",
    }),
  );
  const label = layoutBoard(board).items[0].label!;
  assert.ok(label.lines.length > 1);
  const charW = 0.56 * 14;
  for (const line of label.lines) assert.ok(line.length * charW <= 80, line);
  assert.equal(label.x, 40);
  assert.equal(label.y, 40);
});

test("layoutBoard: a callout avoids the element beside its target", () => {
  const board = scene(
    rect("a", { x: 400, y: 250, w: 100, h: 100 }),
    // Sits exactly where the first candidate (right of the target, 16 away)
    // would go.
    rect("b", { x: 516, y: 250, w: 300, h: 100 }),
    { id: "n", type: "callout", target: "a", text: "token" },
  );
  const callout = layoutBoard(board).items[2].callout!;
  const intersects = (b: { x: number; y: number; w: number; h: number }) =>
    b.x < 820 && b.x + b.w > 516 && b.y < 350 && b.y + b.h > 250;
  assert.equal(intersects(callout.box), false);
  assert.equal(callout.leader.x1, 400);
});

test("layoutBoard: two callouts on one target do not collide", () => {
  const board = scene(
    rect("a", { x: 400, y: 250, w: 100, h: 100 }),
    { id: "n1", type: "callout", target: "a", text: "first note" },
    { id: "n2", type: "callout", target: "a", text: "second note" },
  );
  const { items } = layoutBoard(board);
  const a = items[1].callout!.box;
  const b = items[2].callout!.box;
  const overlap =
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  assert.equal(overlap, false);
});

test("boardSvg: structure, classes and the index attribute", () => {
  const board = scene(
    rect("secret-id", { label: "Client", fill: "teal", stroke: "red" }),
    { id: "t", type: "text", x: 10, y: 10, text: "hello" },
  );
  const svg = boardSvg(board, {
    ...opts,
    interactive: true,
    highlightIds: ["t"],
  });
  assert.equal(svg.tag, "svg");
  assert.equal(svg.attrs?.class, "board-svg");
  assert.equal(svg.attrs?.viewBox, "0 0 960 600");
  assert.equal(svg.attrs?.role, "img");
  const title = find(svg, (n) => n.tag === "title" && n.text === "A board");
  assert.equal(title.length, 1);
  const marker = find(svg, (n) => n.tag === "marker")[0];
  assert.equal(marker.attrs?.id, "u1-arrow");
  const [g0, g1] = groups(svg);
  assert.equal(g0.attrs?.["data-board-index"], "0");
  assert.equal(g1.attrs?.["data-board-index"], "1");
  assert.equal(
    g0.attrs?.class,
    "board-el board-type-rect board-c-teal board-author-tutor is-interactive",
  );
  assert.match(g1.attrs!.class, /is-highlight/);
  const shape = find(g0, (n) => n.tag === "rect")[0];
  assert.match(shape.attrs!.class, /board-fill-teal/);
  assert.match(shape.attrs!.class, /board-stroke-red/);
  assert.equal(shape.attrs!.fill, undefined);
  const hex = boardSvg(
    scene(rect("a", { fill: "#ff0000", stroke: "#00ff00" })),
    opts,
  );
  const hexRect = find(hex, (n) => n.tag === "rect")[0];
  assert.equal(hexRect.attrs!.fill, "#ff0000");
  assert.equal(hexRect.attrs!.stroke, "#00ff00");
  const emphasis = boardSvg(
    scene(rect("a", { emphasis: "dim" }), rect("b", { emphasis: "cross" })),
    opts,
  );
  const [dim, cross] = groups(emphasis);
  assert.match(dim.attrs!.class, /is-dim/);
  assert.match(cross.attrs!.class, /is-crossed/);
  const bars = find(cross, (n) => n.attrs?.class === "board-cross");
  assert.equal(bars.length, 2);
  assert.deepEqual(
    bars.map((b) => [b.attrs!.x1, b.attrs!.y1, b.attrs!.x2, b.attrs!.y2]),
    [
      ["100", "100", "300", "200"],
      ["100", "200", "300", "100"],
    ],
  );
});

test("boardSvg: arrows use markers", () => {
  const svg = boardSvg(
    scene(
      { id: "l", type: "line", x1: 0, y1: 0, x2: 50, y2: 50, arrow: "both" },
      { id: "m", type: "line", x1: 0, y1: 0, x2: 50, y2: 50 },
    ),
    opts,
  );
  const [l, m] = find(svg, (n) => n.tag === "line");
  assert.equal(l.attrs!["marker-end"], "url(#u1-arrow)");
  assert.equal(l.attrs!["marker-start"], "url(#u1-arrow)");
  assert.equal(m.attrs!["marker-end"], undefined);
  // bl3-gen-r2: with orient="auto" the start head of a two-ended arrow
  // pointed inward (>----->). The start end is turned round.
  const marker = find(svg, (n) => n.tag === "marker")[0];
  assert.equal(marker.attrs!.orient, "auto-start-reverse");
});

test("boardSvg hides elements of later steps", () => {
  const board = scene(
    rect("a"),
    rect("b", { step: 1 }),
    rect("c", { step: 2 }),
    { id: "k", type: "connector", from: "a", to: "c" },
    { id: "n", type: "callout", target: "c", text: "late note" },
  );
  const at = (step?: number) =>
    groups(boardSvg(board, { ...opts, step })).map(
      (g) => g.attrs!["data-board-index"],
    );
  assert.deepEqual(at(), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(at(1), ["0", "1"]);
  assert.deepEqual(at(2), ["0", "1", "2", "3", "4"]);
  assert.deepEqual(at(0), ["0"]);
});

test("boardSvg puts no element id or model text in any attribute", () => {
  const id = "zzid-unique";
  const nasty = '<img src=x onerror=alert(1)> "quote" url(javascript:x)';
  const board = scene(
    rect(id, { label: nasty, fill: "teal" }),
    { id: "t-1", type: "text", x: 5, y: 5, text: nasty, color: "#112233" },
    {
      id: "l-1",
      type: "line",
      x1: 0,
      y1: 0,
      x2: 9,
      y2: 9,
      label: nasty,
      arrow: "end",
    },
    { id: "c-1", type: "connector", from: id, to: "t-1", label: nasty },
    { id: "n-1", type: "callout", target: id, text: nasty },
    { id: "p-1", type: "path", d: "M 0 0 L 10 10", stroke: "#abcdef" },
    {
      id: "g-1",
      type: "polygon",
      points: [
        [0, 0],
        [10, 0],
        [5, 9],
      ],
      label: nasty,
    },
    {
      id: "e-1",
      type: "ellipse",
      cx: 50,
      cy: 50,
      rx: 10,
      ry: 10,
      label: nasty,
    },
  );
  const svg = boardSvg(board, {
    ...opts,
    uid: 'weird uid"<>',
    interactive: true,
  });
  const bad = /zzid|t-1|l-1|c-1|n-1|p-1|g-1|e-1|onerror|script|<|>|quote/;
  let texts = 0;
  walk(svg, (node) => {
    if (node.text === nasty) texts++;
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      if (name === "class") {
        assert.match(value, /^[a-z0-9 -]+$/, `class ${value}`);
        continue;
      }
      if (name === "d" && /^M [\d. ]+ (L|Q) /.test(value)) continue;
      assert.equal(bad.test(value), false, `${name}=${value}`);
      if (name === "fill" || name === "stroke")
        assert.match(value, /^(#[0-9a-f]{6}|none)$/);
    }
  });
  // Rect label, text, line label, connector label, callout, polygon label, ellipse label.
  assert.ok(texts >= 7, `found ${texts}`);
  const markup = boardMarkup(svg);
  assert.ok(!markup.includes("<img"));
  assert.ok(!markup.includes('onerror="'));
  // Hostile colours and path data never reach an attribute.
  const hostile = boardSvg(
    scene(rect("a", { fill: 'red" onload="x', stroke: "url(#x)" }), {
      id: "p",
      type: "path",
      d: "M 0 0 <script>",
    }),
    opts,
  );
  const out = boardMarkup(hostile);
  assert.ok(!out.includes("onload"));
  assert.ok(!out.includes("script"));
  assert.ok(!out.includes("url(#x)"));
});

test("boardTextVersion describes every element in words", () => {
  const board = scene(
    rect("a", { label: "Client" }),
    rect("b", { label: "Server", emphasis: "highlight" }),
    { id: "c", type: "connector", from: "a", to: "b", label: "calls" },
    { id: "n", type: "callout", target: "b", text: "the API" },
  );
  const ul = boardTextVersion(board);
  assert.equal(ul.tag, "ul");
  assert.deepEqual(
    ul.children!.map((li) => li.text),
    [
      'Box "Client" at 100, 100, 200 by 100',
      'Box "Server" at 100, 100, 200 by 100 (highlighted)',
      'Arrow from "Client" to "Server", labelled "calls"',
      'Note on "Server": "the API"',
    ],
  );
  assert.equal(boardTextVersion([]).children![0].text, "The board is empty.");
});

test("boardMarkup escapes text and attribute values", () => {
  const label = `<script>alert("x")</script> & 'y'`;
  const node: LessonNode = {
    tag: "svg",
    ns: "svg",
    attrs: { class: `a"b<c>&'`, viewBox: "0 0 1 1" },
    children: [{ tag: "text", ns: "svg", attrs: { x: "1" }, text: label }],
  };
  const out = boardMarkup(node);
  assert.equal(
    out,
    '<svg class="a&quot;b&lt;c&gt;&amp;&#39;" viewBox="0 0 1 1"><text x="1">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</text></svg>',
  );
  assert.ok(!out.includes("<script"));
});

test("boardMarkup refuses unknown attributes, html fields and odd tags", () => {
  assert.throws(
    () => boardMarkup({ tag: "g", attrs: { onclick: "alert(1)" } }),
    /attribute "onclick"/,
  );
  assert.throws(
    () => boardMarkup({ tag: "g", attrs: { style: "x" } }),
    /attribute "style"/,
  );
  assert.throws(
    () =>
      boardMarkup({ tag: "g", children: [{ tag: "a", attrs: { href: "x" } }] }),
    /attribute "href"/,
  );
  assert.throws(() => boardMarkup({ tag: "p", html: "<b>x</b>" }), /html/);
  assert.throws(
    () => boardMarkup({ tag: "g", children: [{ tag: "p", html: "x" }] }),
    /html/,
  );
  assert.throws(() => boardMarkup({ tag: "g onload=x" }), /tag/);
  const full = boardMarkup(
    boardSvg(
      scene(rect("a", { label: "A" }), {
        id: "l",
        type: "line",
        x1: 0,
        y1: 0,
        x2: 5,
        y2: 5,
        arrow: "end",
      }),
      opts,
    ),
  );
  assert.ok(
    full.startsWith('<svg class="board-svg" role="img" viewBox="0 0 960 600">'),
  );
  assert.ok(full.includes('<marker id="u1-arrow"'));
});

test("boardSvg: a crossed line gets a fixed-size X centred on its midpoint", () => {
  const svg = boardSvg(
    scene({
      id: "l",
      type: "line",
      x1: 100,
      y1: 300,
      x2: 500,
      y2: 300,
      emphasis: "cross",
    }),
    opts,
  );
  const bars = find(svg, (n) => n.attrs?.class === "board-cross");
  assert.equal(bars.length, 2);
  for (const bar of bars) {
    const a = bar.attrs!;
    assert.equal((Number(a.x1) + Number(a.x2)) / 2, 300);
    assert.equal((Number(a.y1) + Number(a.y2)) / 2, 300);
    assert.equal(Math.abs(Number(a.x2) - Number(a.x1)), 14);
    assert.equal(Math.abs(Number(a.y2) - Number(a.y1)), 14);
  }
});

test("boardSvg: a crossed connector and a crossed path also get a visible X", () => {
  const svg = boardSvg(
    scene(
      rect("a", { x: 0, y: 0, w: 100, h: 100 }),
      rect("b", { x: 300, y: 0, w: 100, h: 100 }),
      { id: "c", type: "connector", from: "a", to: "b", emphasis: "cross" },
      { id: "p", type: "path", d: "M 0 400 L 200 400", emphasis: "cross" },
    ),
    opts,
  );
  const [, , connector, path] = groups(svg);
  const mid = (g: LessonNode) =>
    find(g, (n) => n.attrs?.class === "board-cross").map((n) => [
      (Number(n.attrs!.x1) + Number(n.attrs!.x2)) / 2,
      (Number(n.attrs!.y1) + Number(n.attrs!.y2)) / 2,
      Math.abs(Number(n.attrs!.x2) - Number(n.attrs!.x1)),
    ]);
  assert.deepEqual(mid(connector), [
    [200, 50, 14],
    [200, 50, 14],
  ]);
  assert.equal(mid(path).length, 2);
  assert.equal(mid(path)[0][1], 400);
  assert.equal(mid(path)[0][2], 14);
});

test("layoutBoard: a connector to a vertical line ends on that line", () => {
  const board = scene(
    rect("a", { x: 0, y: 0, w: 100, h: 100 }),
    { id: "life", type: "line", x1: 400, y1: 0, x2: 400, y2: 600 },
    { id: "c", type: "connector", from: "a", to: "life" },
  );
  const c = layoutBoard(board).items[2].connector!;
  assert.equal(c.x2, 400);
  // The nearest point of the segment to the box centre (50, 50), not the
  // middle of the line's bounding box.
  assert.equal(c.y2, 50);
  assert.equal(c.x1, 100);
  const low = layoutBoard(
    scene(
      rect("a", { x: 0, y: 700, w: 100, h: 100 }),
      { id: "life", type: "line", x1: 400, y1: 0, x2: 400, y2: 600 },
      { id: "c", type: "connector", from: "a", to: "life" },
    ),
  ).items[2].connector!;
  assert.equal(low.x2, 400);
  assert.equal(low.y2, 600);
});

test("boardSvg: labels on a light literal fill use the dark text class", () => {
  const svg = boardSvg(
    scene(
      rect("a", { fill: "#ffffff", label: "Light" }),
      rect("b", { fill: "#101820", label: "Dark" }),
      rect("c", { label: "Plain" }),
    ),
    opts,
  );
  const labelClass = (g: LessonNode) =>
    find(g, (n) => n.tag === "text").map((n) => n.attrs?.class);
  const [a, b, c] = groups(svg);
  assert.deepEqual(labelClass(a), ["board-label board-text-on-light"]);
  assert.deepEqual(labelClass(b), ["board-label"]);
  assert.deepEqual(labelClass(c), ["board-label"]);
});

test("boardSvg skips a malformed saved element instead of throwing", () => {
  const board: J[] = [
    rect("ok", { author: "learner" }),
    { id: "l-1", type: "polygon", author: "learner" },
  ];
  let svg: LessonNode | undefined;
  assert.doesNotThrow(() => {
    svg = boardSvg(board, opts);
  });
  assert.equal(svg?.tag, "svg");
  assert.equal(groups(svg!).length, 1);
  assert.equal(find(svg!, (n) => n.tag === "rect").length, 1);
});

const everyNode = (svg: LessonNode) => find(svg, () => true);

test("boardSvg: in a sequence every message label comes after every lifeline", () => {
  const lifeline = (id: string, x: number): J => ({
    id,
    type: "line",
    x1: x,
    y1: 50,
    x2: x,
    y2: 500,
    dash: true,
  });
  const message = (id: string, y: number, x2: number, label: string): J => ({
    id,
    type: "line",
    x1: 100,
    y1: y,
    x2,
    y2: y,
    arrow: "end",
    label,
  });
  const svg = boardSvg(
    scene(
      lifeline("a", 100),
      lifeline("b", 400),
      lifeline("c", 700),
      message("m1", 150, 400, "request"),
      message("m2", 250, 700, "forward"),
      message("m3", 350, 400, "reply"),
    ),
    opts,
  );
  const nodes = everyNode(svg);
  const lifelines = nodes.filter(
    (n) => n.tag === "line" && n.attrs?.["stroke-dasharray"] === "6 4",
  );
  const labels = nodes.filter(
    (n) => n.tag === "text" && n.attrs?.class === "board-label",
  );
  assert.equal(lifelines.length, 3);
  assert.deepEqual(
    labels.map((n) => n.text),
    ["request", "forward", "reply"],
  );
  const lastLifeline = Math.max(...lifelines.map((n) => nodes.indexOf(n)));
  for (const label of labels)
    assert.ok(nodes.indexOf(label) > lastLifeline, String(label.text));
  // Message lines are shapes too: they all precede the first text.
  const firstLabel = Math.min(...labels.map((n) => nodes.indexOf(n)));
  const messageLines = nodes.filter(
    (n) => n.tag === "line" && n.attrs?.["marker-end"] !== undefined,
  );
  assert.equal(messageLines.length, 3);
  for (const line of messageLines) assert.ok(nodes.indexOf(line) < firstLabel);
});

test("boardSvg: a line label sits on a backing rect sized from the text", () => {
  const svg = boardSvg(
    scene({
      id: "l",
      type: "line",
      x1: 100,
      y1: 300,
      x2: 400,
      y2: 300,
      label: "hello world",
    }),
    opts,
  );
  const text = find(svg, (n) => n.tag === "text")[0];
  const [parent] = find(svg, (n) => (n.children ?? []).includes(text));
  const bg = parent.children![parent.children!.indexOf(text) - 1];
  assert.equal(bg.tag, "rect");
  assert.equal(bg.attrs!.class, "board-label-bg");
  assert.ok(Number(bg.attrs!.width) >= "hello world".length * 0.56 * 14);
  assert.equal(bg.attrs!.width, "94.24");
  assert.equal(bg.attrs!.height, "24");
  assert.equal(bg.attrs!.rx, "3");
  // Centred on the text, 4 units of padding each side.
  assert.equal(
    Number(bg.attrs!.x) + Number(bg.attrs!.width) / 2,
    Number(text.attrs!.x),
  );
  assert.equal(
    Number(bg.attrs!.y) + Number(bg.attrs!.height) / 2,
    Number(text.attrs!.y),
  );
  assert.equal(find(svg, (n) => n.attrs?.class === "board-label-bg").length, 1);
});

test("boardSvg: callout text is backed and a rect's own label is not", () => {
  const svg = boardSvg(
    scene(rect("a", { label: "Inside" }), {
      id: "n",
      type: "callout",
      target: "a",
      text: "note",
    }),
    opts,
  );
  const backings = find(svg, (n) => n.attrs?.class === "board-label-bg");
  assert.equal(backings.length, 1);
  assert.equal(backings[0].attrs!.width, "39.36");
  const callout = find(svg, (n) => n.attrs?.class === "board-callout-text")[0];
  const [parent] = find(svg, (n) => (n.children ?? []).includes(callout));
  assert.equal(
    parent.children![parent.children!.indexOf(callout) - 1],
    backings[0],
  );
  const [shapeGroup] = groups(svg);
  assert.equal(
    find(shapeGroup, (n) => n.attrs?.class === "board-label").length,
    1,
  );
  assert.equal(find(shapeGroup, (n) => n.tag === "rect").length, 1);
});

test("boardSvg: a text group carries its element's index and classes", () => {
  const edge = (extra: J = {}): J => ({
    id: "l",
    type: "line",
    x1: 0,
    y1: 0,
    x2: 50,
    y2: 50,
    label: "edge",
    ...extra,
  });
  const svg = boardSvg(scene(rect("a"), edge()), {
    ...opts,
    interactive: true,
  });
  const ofIndex = groups(svg).filter(
    (g) => g.attrs!["data-board-index"] === "1",
  );
  assert.equal(ofIndex.length, 2);
  const [shapeGroup, textGroup] = ofIndex;
  assert.equal(find(shapeGroup, (n) => n.tag === "line").length, 1);
  assert.equal(find(shapeGroup, (n) => n.tag === "text").length, 0);
  assert.deepEqual(
    find(textGroup, (n) => n.tag === "text").map((n) => n.text),
    ["edge"],
  );
  assert.equal(find(textGroup, (n) => n.tag === "line").length, 0);
  assert.deepEqual(textGroup.attrs, shapeGroup.attrs);
  // Step hiding applies to both groups.
  const late = scene(rect("a"), edge({ step: 2 }));
  const shown = (step: number) =>
    groups(boardSvg(late, { ...opts, step })).map(
      (g) => g.attrs!["data-board-index"],
    );
  assert.deepEqual(shown(1), ["0"]);
  assert.deepEqual(shown(2), ["0", "1", "1"]);
});

// ---------------------------------------------------------------------------
// Layout faults the judges found in today's figures.

type Box = { x: number; y: number; w: number; h: number };
const crosses = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("layoutBoard: labels on short arrows between neighbours stay off every box and off each other", () => {
  // lf2-draw-r1 lesson-graph-bfs-layers: 'already in dist' covered the
  // corner of server 3 and hid the arrowhead; 'discovers 3' was pushed far
  // from its own arrow.
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "net",
          nodes: [
            { id: "s0", label: "server 0", col: 0, row: 2 },
            { id: "s1", label: "server 1", col: 1, row: 1 },
            { id: "s2", label: "server 2", col: 1, row: 3 },
            { id: "s3", label: "server 3", col: 2, row: 2, tone: "accent" },
            { id: "s4", label: "server 4", col: 3, row: 2 },
          ],
          edges: [
            { from: "s0", to: "s1" },
            { from: "s0", to: "s2" },
            { from: "s1", to: "s3", label: "discovers 3" },
            { from: "s2", to: "s3", label: "already in dist" },
            { from: "s3", to: "s4" },
          ],
        },
      ],
    } as J,
    "tutor",
  );
  const { items } = layoutBoard(board);
  const boxes = items.filter((i) => i.element.type === "rect").map((i) => i.box!); // prettier-ignore
  const chips = items.filter((i) => i.label && i.element.type === "connector");
  assert.equal(chips.length, 2);
  for (const chip of chips) {
    const l = chip.label!.box;
    for (const b of boxes) assert.ok(!crosses(l, b), `${chip.element.id} covers a box`); // prettier-ignore
    // Beside its own arrow: the label's edge within 30 units of it.
    const c = chip.connector!;
    const gap = (px: number, py: number) =>
      Math.hypot(
        Math.max(l.x - px, 0, px - l.x - l.w),
        Math.max(l.y - py, 0, py - l.y - l.h),
      );
    const near = Math.min(
      ...Array.from({ length: 21 }, (_, k) =>
        gap(c.x1 + ((c.x2 - c.x1) * k) / 20, c.y1 + ((c.y2 - c.y1) * k) / 20),
      ),
    );
    assert.ok(near < 30, `${chip.element.id} is ${near} from its arrow`);
  }
  assert.ok(!crosses(chips[0].label!.box, chips[1].label!.box));
  // The lint measures the same places, so it has nothing to say.
  assert.deepEqual(lintBoard(board), []);
});

test("layoutBoard: a connector's label stays off every other arrow and nearest its own", () => {
  // bl3-les-r1 lesson-11: in a fan of arrows out of one box, "selectedId,
  // onSelect" (to Swatches) was placed on the SizeGuide arrow and "price" on
  // the Gallery arrow, blanking them out and reading as their labels.
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "tree",
          nodes: [
            { id: "pv", label: "ProductView", col: 2, row: 0, tone: "accent" },
            { id: "cols", label: "Columns", col: 0, row: 0 },
            { id: "gal", label: "Gallery", col: 0, row: 3 },
            { id: "price", label: "PriceTag", col: 1, row: 3 },
            { id: "sw", label: "Swatches", col: 3, row: 3 },
            { id: "sg", label: "SizeGuide", col: 5, row: 3, tone: "good" },
          ],
          edges: [
            { from: "pv", to: "cols", label: "layout only" },
            { from: "pv", to: "gal", label: "photos" },
            { from: "pv", to: "price", label: "price" },
            { from: "pv", to: "sw", label: "selectedId, onSelect" },
            { from: "pv", to: "sg", label: "no props" },
          ],
        },
      ],
    } as J,
    "tutor",
  );
  const { items } = layoutBoard(board);
  const arrows = items.filter((i) => i.connector);
  const gap = (l: J, c: J) =>
    Math.min(
      ...Array.from({ length: 41 }, (_, k) => {
        const px = c.x1 + ((c.x2 - c.x1) * k) / 40;
        const py = c.y1 + ((c.y2 - c.y1) * k) / 40;
        return Math.hypot(
          Math.max(l.x - px, 0, px - l.x - l.w),
          Math.max(l.y - py, 0, py - l.y - l.h),
        );
      }),
    );
  for (const chip of arrows) {
    const l = chip.label!.box;
    const own = gap(l, chip.connector!);
    for (const other of arrows) {
      if (other === chip) continue;
      const d = gap(l, other.connector!);
      assert.ok(d > 0, `${chip.element.id} sits on ${other.element.id}`);
      assert.ok(d > own, `${chip.element.id} is nearer ${other.element.id}`);
    }
  }
  assert.deepEqual(lintBoard(board), []);
});

test("layoutBoard: a callout keeps a margin from the canvas edge and stays off arrows", () => {
  // lf2-l2-r1-a lesson-11: the note on the Thumbnail Strip was placed flush
  // with the left edge and over the arrow coming into the box.
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "tree",
          nodes: [
            { id: "gallery", label: "Gallery", col: 2, row: 0, tone: "accent" },
            { id: "strip", label: "Thumbnail Strip", col: 0, row: 2 },
            { id: "viewer", label: "Viewer", col: 2, row: 2, tone: "good" },
            { id: "editor", label: "Caption Editor", col: 4, row: 2 },
          ],
          edges: [
            { from: "gallery", to: "strip", label: "selectedId, onSelect" },
            { from: "gallery", to: "viewer", label: "photo" },
            { from: "gallery", to: "editor", label: "caption, onSave" },
          ],
        },
        {
          op: "add",
          elements: [
            { id: "n1", type: "callout", target: "tree.gallery", text: "owns selectedId" }, // prettier-ignore
            { id: "n2", type: "callout", target: "tree.strip", text: "owns nothing; reports clicks" }, // prettier-ignore
            { id: "n3", type: "callout", target: "tree.viewer", text: "owns zoom" }, // prettier-ignore
            { id: "n4", type: "callout", target: "tree.editor", text: "owns draft until Save" }, // prettier-ignore
          ],
        },
      ],
    } as J,
    "tutor",
  );
  const { items } = layoutBoard(board);
  const segments = items.filter((i) => i.connector).map((i) => i.connector!);
  for (const item of items.filter((i) => i.callout)) {
    const b = item.callout!.box;
    assert.ok(b.x >= 8 && b.y >= 8, `${item.element.id} is in the margin`);
    assert.ok(b.x + b.w <= 952 && b.y + b.h <= 592);
    for (const c of segments)
      for (let k = 0; k <= 20; k++) {
        const p = { x: c.x1 + ((c.x2 - c.x1) * k) / 20, y: c.y1 + ((c.y2 - c.y1) * k) / 20 }; // prettier-ignore
        assert.ok(
          !(p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h),
          `${item.element.id} sits on an arrow`,
        );
      }
  }
});

test("boardSvg: a sequence message label over a middle lifeline is backed, so the lifeline never crosses it", () => {
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "sequence",
          id: "s",
          parties: [
            { id: "a", label: "AlbumHeader" },
            { id: "b", label: "RenamePanel" },
            { id: "c", label: "Server" },
          ],
          messages: [{ from: "a", to: "c", label: "GET /api/albums/a1" }],
        },
      ],
    } as J,
    "tutor",
  );
  const life = board.find((e: J) => e.id === "s.life-b") as J;
  const { items } = layoutBoard(board);
  const label = items.find((i) => i.element.id === "s.msg-1")!.label!;
  // The label is centred over the middle lifeline...
  assert.ok(label.box.x < life.x1 && label.box.x + label.box.w > life.x1);
  // ...and drawn on a knock-out backing after it.
  const svg = boardSvg(board, opts);
  const nodes = everyNode(svg);
  const text = nodes.find((n) => n.tag === "text" && n.text === "GET /api/albums/a1")!; // prettier-ignore
  const bg = nodes[nodes.indexOf(text) - 1];
  assert.equal(bg.attrs?.class, "board-label-bg");
  const lifeNode = nodes.find(
    (n) => n.tag === "line" && n.attrs?.x1 === String(life.x1) && n.attrs?.["stroke-dasharray"] === "6 4", // prettier-ignore
  )!;
  assert.ok(nodes.indexOf(lifeNode) < nodes.indexOf(bg));
  assert.ok(Number(bg.attrs!.x) < life.x1 && Number(bg.attrs!.x) + Number(bg.attrs!.width) > life.x1); // prettier-ignore
});

test("layoutBoard: every label of a boxes row sits just above its own arrow, wide or narrow", () => {
  // bl3-les-r2 lesson-7: "not it" was wider than the gap between boxes and
  // was lifted ~50 units above its arrow while "found" sat beside its own.
  // Ops the app accepts now carry layout 2 (labels size the boxes).
  const board = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "lst",
          layout: 2,
          nodes: [
            { id: "a", label: "ana: 12", col: 0, row: 1 },
            { id: "b", label: "bo: 7", col: 1, row: 1 },
            { id: "c", label: "cy: 30", col: 2, row: 1 },
            { id: "d", label: "dee: 4", col: 3, row: 1, tone: "accent" },
          ],
          edges: [
            { from: "a", to: "b", label: "not it" },
            { from: "b", to: "c", label: "not it" },
            { from: "c", to: "d", label: "found" },
          ],
        },
      ],
    } as J,
    "tutor",
  );
  const { items } = layoutBoard(board);
  const chips = items.filter((i) => i.label && i.element.type === "connector");
  assert.equal(chips.length, 3);
  const lifts = chips.map((chip) => chip.connector!.y1 - chip.label!.y);
  for (const lift of lifts) assert.ok(lift > 0 && lift < 25, `lift ${lift}`);
  assert.equal(new Set(lifts.map((l) => Math.round(l))).size, 1);
  // The narrowed boxes still hold their labels on one line, all one width.
  const rects = board.filter((e) => e.type === "rect");
  assert.equal(new Set(rects.map((r) => r.w)).size, 1);
  assert.deepEqual(lintBoard(board), []);
  // bl3-les-r1 lesson-7: labels too wide for one-line boxes; the boxes take
  // their labels on two lines, whole words, and the labels stay by their
  // arrows.
  const wide = applyChange(
    [],
    {
      ops: [
        {
          op: "boxes",
          id: "lst",
          layout: 2,
          nodes: [
            { id: "q", label: "list: B-207", col: 0, row: 0 },
            { id: "a", label: "[0] B-101", col: 1, row: 0 },
            { id: "b", label: "[1] B-150", col: 2, row: 0 },
            { id: "c", label: "[2] B-207", col: 3, row: 0, tone: "accent" },
            { id: "r", label: "Mei record", col: 4, row: 0, tone: "good" },
          ],
          edges: [
            { from: "q", to: "a", label: "compare" },
            { from: "a", to: "b", label: "no match" },
            { from: "b", to: "c", label: "no match" },
            { from: "c", to: "r", label: "match" },
          ],
        },
      ],
    } as J,
    "tutor",
  );
  const wideChips = layoutBoard(wide).items.filter(
    (i) => i.label && i.element.type === "connector",
  );
  for (const chip of wideChips) {
    const lift = chip.connector!.y1 - chip.label!.y;
    assert.ok(lift > 0 && lift < 25, `${chip.element.id} lift ${lift}`);
  }
  assert.deepEqual(lintBoard(wide), []);
});

test("layoutBoard: a callout's leader runs from its target to the text it names", () => {
  // bl3-gen-r2 sweep-04 T05.1: text left of its target was drawn from the
  // left of its estimated box and ended ~40 units short of the leader, and
  // a note slid in from the canvas edge got a stub off the box corner that
  // missed its text.
  // prettier-ignore
  const raw = {"ops": [{"op": "boxes", "id": "tree", "nodes": [{"id": "a-page", "label": "PhotoPage", "col": 0, "row": 1}, {"id": "a-upper", "label": "UpperPanel", "col": 1, "row": 0}, {"id": "a-lower", "label": "LowerPanel", "col": 1, "row": 3}, {"id": "a-like", "label": "LikeButton", "col": 2, "row": 0}, {"id": "a-count", "label": "CountHeader", "col": 2, "row": 1}, {"id": "a-list", "label": "CommentList", "col": 2, "row": 3}, {"id": "a-composer", "label": "Composer", "col": 2, "row": 4}, {"id": "b-page", "label": "PhotoPage", "col": 3, "row": 1}, {"id": "b-like", "label": "LikeButton", "col": 4, "row": 0}, {"id": "b-comments", "label": "Comments", "col": 4, "row": 3}, {"id": "b-count", "label": "CountHeader", "col": 5, "row": 2}, {"id": "b-list", "label": "CommentList", "col": 5, "row": 3}, {"id": "b-composer", "label": "Composer", "col": 5, "row": 4}], "edges": [{"from": "a-page", "to": "a-upper"}, {"from": "a-page", "to": "a-lower"}, {"from": "a-upper", "to": "a-like"}, {"from": "a-upper", "to": "a-count"}, {"from": "a-lower", "to": "a-list"}, {"from": "a-lower", "to": "a-composer"}, {"from": "b-page", "to": "b-like"}, {"from": "b-page", "to": "b-comments"}, {"from": "b-comments", "to": "b-count"}, {"from": "b-comments", "to": "b-list"}, {"from": "b-comments", "to": "b-composer"}]}, {"op": "add", "elements": [{"id": "title-a", "type": "text", "x": 260, "y": 20, "text": "Split A", "size": "m", "anchor": "middle", "bold": true}, {"id": "title-b", "type": "text", "x": 700, "y": 20, "text": "Split B", "size": "m", "anchor": "middle", "bold": true}, {"id": "divider", "type": "line", "x1": 480, "y1": 40, "x2": 480, "y2": 560, "dash": true, "stroke": "gray"}, {"id": "note-a-upper", "type": "callout", "target": "tree.a-upper", "text": "state: liked, likeCount, commentCount"}, {"id": "note-a-lower", "type": "callout", "target": "tree.a-lower", "text": "state: comments, draftText"}, {"id": "note-b-like", "type": "callout", "target": "tree.b-like", "text": "state: liked, likeCount"}, {"id": "note-b-comments", "type": "callout", "target": "tree.b-comments", "text": "state: comments"}, {"id": "note-b-composer", "type": "callout", "target": "tree.b-composer", "text": "state: draftText"}]}], "summary": "Two proposed component trees for the photo detail page, with the state each component owns"};
  const board = applyChange([], raw as J, "question");
  const { items } = layoutBoard(board);
  const notes = items.filter((i) => i.callout);
  assert.equal(notes.length, 5);
  for (const note of notes) {
    const c = note.callout!;
    const { x2, y2 } = c.leader;
    const w = c.box.w;
    // The leader ends on the text box, within the part the drawn text
    // surely covers, measured from the anchor on the side facing the target.
    assert.ok(y2 >= c.box.y && y2 <= c.box.y + c.box.h);
    if (c.anchor === "start") assert.ok(x2 >= c.x && x2 <= c.x + 0.75 * w);
    else if (c.anchor === "end") assert.ok(x2 <= c.x && x2 >= c.x - 0.75 * w);
    else
      assert.ok(Math.abs(x2 - c.x) <= 0.375 * w + 0.01, `${note.element.id}`);
  }
  const at = (id: string) => notes.find((n) => n.element.id === id)!.callout!;
  // Left of its target: the text ends where the leader meets it.
  assert.equal(at("note-b-comments").anchor, "end");
  assert.equal(at("note-b-comments").x, at("note-b-comments").leader.x2);
  assert.equal(at("note-a-lower").anchor, "middle");
  const svg = boardSvg(board, opts);
  const texts = find(svg, (n) => n.attrs?.class === "board-callout-text");
  assert.ok(texts.some((t) => t.attrs!["text-anchor"] === "end"));
});

test("elementsAtStep drops what boardSvg hides, including links to it", () => {
  const board = scene(
    rect("a"),
    rect("b", { step: 2 }),
    { id: "link", type: "connector", from: "a", to: "b" },
    { id: "note", type: "callout", target: "b", text: "hi" },
  );
  assert.deepEqual(
    elementsAtStep(board, 1).map((e: J) => e.id),
    ["a"],
  );
  assert.deepEqual(
    elementsAtStep(board, 2).map((e: J) => e.id),
    ["a", "b", "link", "note"],
  );
  assert.equal(elementsAtStep(board, undefined).length, 4);
});

// ---------------------------------------------------------------------------
// The opt-in ink (src/board-ink.ts)
// ---------------------------------------------------------------------------

// (Imports are hoisted; they sit here so this section only appends.)
import { createBoardInk } from "../src/board-ink";
import { createHand } from "../src/hand/hand";
import { assertSafeTree } from "../src/lesson-render";

/** Every kind of element, with model-written words and ids to look for. */
const inkBoard = (nasty: string) =>
  scene(
    rect("zzid-unique", { label: nasty, fill: "teal", emphasis: "cross" }),
    { id: "t-1", type: "text", x: 5, y: 5, text: nasty, color: "#112233" },
    { id: "t-2", type: "text", x: 300, y: 500, text: nasty, bold: true, anchor: "end" }, // prettier-ignore
    {
      id: "l-1",
      type: "line",
      x1: 0,
      y1: 300,
      x2: 200,
      y2: 300,
      label: nasty,
      arrow: "both",
      dash: true,
    },
    { id: "c-1", type: "connector", from: "zzid-unique", to: "e-1", label: nasty, curve: 0.5 }, // prettier-ignore
    { id: "n-1", type: "callout", target: "zzid-unique", text: nasty },
    { id: "p-1", type: "path", d: "M 0 0 C 10 10 20 10 30 0 Z", stroke: "#abcdef", fill: "amber" }, // prettier-ignore
    {
      id: "g-1",
      type: "polygon",
      points: [
        [400, 400],
        [500, 400],
        [450, 490],
      ],
      label: nasty,
    },
    { id: "e-1", type: "ellipse", cx: 600, cy: 150, rx: 40, ry: 40, label: nasty }, // prettier-ignore
  );

test("boardSvg without ink is unchanged by an ink that draws nothing", () => {
  const nasty = '<img src=x onerror=alert(1)> "quote"';
  const board = inkBoard(nasty);
  for (const extra of [{}, { interactive: true }, { step: 1 }]) {
    const plain = boardSvg(board, { ...opts, ...extra });
    let asked = 0;
    const none = boardSvg(board, {
      ...opts,
      ...extra,
      ink: () => {
        asked++;
        return undefined;
      },
    });
    assert.deepEqual(none, plain);
    assert.equal(boardMarkup(none), boardMarkup(plain));
    assert.ok(asked >= board.length - 1, `ink asked ${asked} times`);
  }
  // And still no element id in any attribute.
  const bad = /zzid|t-1|t-2|l-1|c-1|n-1|p-1|g-1|e-1|onerror|<|>|quote/;
  walk(boardSvg(board, { ...opts, ink: () => undefined }), (node) => {
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      if (name === "class") continue;
      if (name === "d" && /^M [\d. ]+ (L|Q|C) /.test(value)) continue;
      assert.equal(bad.test(value), false, `${name}=${value}`);
    }
  });
});

test("boardSvg with the board's ink: ids and words only ever as node text", () => {
  const nasty = '<img src=x onerror=alert(1)> "quote" url(javascript:x)';
  const board = inkBoard(nasty);
  const ink = createBoardInk(createHand("figure-ink"));
  const svg = boardSvg(board, { ...opts, interactive: true, ink: ink.ink });
  const bad = /zzid|t-1|t-2|l-1|c-1|n-1|p-1|g-1|e-1|onerror|script|<|>|quote/;
  let inked = 0;
  walk(svg, (node) => {
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      if (name === "class") {
        assert.match(value, /^[a-z0-9 -]+$/, `class ${value}`);
        continue;
      }
      if (name === "data-ink" || name === "data-wipe") {
        assert.match(value, /^\d+$/, `${name}=${value}`);
        if (name === "data-ink") inked++;
        continue;
      }
      if (name === "d") {
        assert.match(value, /^[MmLlHhVvCcSsQqTtAaZz0-9.,eE +-]+$/, value);
        continue;
      }
      assert.equal(bad.test(value), false, `${name}=${value}`);
      assert.ok(!value.includes(nasty), `${name} holds the model's words`);
      if (name === "fill" || name === "stroke")
        assert.match(value, /^(#[0-9a-f]{6}|none)$/);
    }
  });
  assert.ok(inked > 50, `only ${inked} inked nodes`);
  // Every element was drawn by the ink.
  assert.equal(ink.elements().length, board.length);
  // The tree passes the lesson renderer's own check, which the live class
  // mounts it through.
  // (Interactive boards carry role=button, which a lesson never mounts.)
  const shown = boardSvg(board, {
    ...opts,
    ink: createBoardInk(createHand("figure-ink")).ink,
  });
  assert.doesNotThrow(() => assertSafeTree(shown));
  // A hostile path is not drawn and its data never reaches an attribute.
  const hostile = createBoardInk(createHand("figure-ink"));
  const tree = boardSvg(
    scene({ id: "p", type: "path", d: "M 0 0 <script>", fill: "teal" }),
    { ...opts, ink: hostile.ink },
  );
  walk(tree, (node) => {
    for (const [name, value] of Object.entries(node.attrs ?? {}))
      assert.ok(!/script|</.test(value), `${name}=${value}`);
  });
  assert.doesNotThrow(() => assertSafeTree(tree));
});
