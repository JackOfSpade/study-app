import assert from "node:assert/strict";
import test from "node:test";
import {
  BOARD_PALETTE,
  boardMarkup,
  boardSvg,
  boardTextVersion,
  layoutBoard,
} from "../src/board-figure";
import type { LessonNode } from "../src/lesson-figures";
import { applyChange } from "../scripts/lib/board-schema.mjs";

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
