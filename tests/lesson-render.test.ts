import assert from "node:assert/strict";
import test from "node:test";
import {
  DIAGRAM,
  diagramTextVersion,
  layoutDiagram,
  prepareSteps,
  wrapLabel,
} from "../src/lesson-figures";
import {
  assertSafeTree,
  HTML_TAGS,
  lessonTree,
  ON_NAMES,
  predictOutcome,
  photoFigure,
  PROSE_CLASSES,
  SVG_ATTRS,
  SVG_TAGS,
  type LessonNode,
} from "../src/lesson-render";
import type { LessonDoc } from "../src/lesson-types";

const HOSTILE = [
  "<img src=x onerror=alert(1)>",
  "<script>window.__pwned=1</script>",
  "javascript:alert(1)",
  '" onmouseover="x',
  "</pre><svg onload=1>",
];
/** A different hostile string for each field, so a leak names its source. */
let seq = 0;
const bad = (label: string) => `${HOSTILE[seq++ % HOSTILE.length]} ${label}`;

function fixture(): LessonDoc {
  seq = 0;
  return {
    v: 1,
    title: bad("title"),
    summary: bad("summary"),
    minutes: 5,
    sections: [
      {
        id: "intro",
        title: bad("section title"),
        blocks: [
          { kind: "prose", text: bad("prose") },
          { kind: "callout", tone: "key-idea", text: bad("callout") },
          { kind: "callout", tone: "misconception", text: bad("callout") },
          { kind: "callout", tone: "watch-out", text: bad("callout") },
          {
            kind: "code",
            language: "python",
            code: `x = 1\n${bad("code")}\n\ny = 2\n`,
            caption: bad("code caption"),
            highlight: [2],
          },
          {
            kind: "table",
            caption: bad("table caption"),
            columns: [bad("column"), bad("column")],
            rows: [[bad("cell"), bad("cell")]],
          },
        ],
      },
      {
        id: "figures-2",
        title: bad("section title"),
        blocks: [
          {
            kind: "diagram",
            alt: bad("alt"),
            caption: bad("diagram caption"),
            nodes: [
              { id: "a", label: bad("node"), col: 0, row: 0, tone: "accent" },
              { id: "b", label: bad("node"), col: 1, row: 0, tone: "good" },
              { id: "c", label: bad("node"), col: 1, row: 1, tone: "bad" },
            ],
            edges: [
              { from: "a", to: "b", label: bad("edge") },
              { from: "b", to: "c" },
              { from: "c", to: "b", label: bad("edge") },
            ],
          },
          {
            kind: "steps",
            alt: bad("alt"),
            caption: bad("steps caption"),
            code: `a = [1, 2]\n${bad("code")}`,
            frames: [
              {
                caption: bad("frame"),
                line: 1,
                vars: [{ name: bad("var"), value: bad("value") }],
                cells: [bad("cell"), bad("cell")],
                pointers: [{ name: bad("pointer"), index: 0 }],
                marked: [1],
              },
              { caption: bad("frame"), line: 2, cells: [bad("cell")] },
            ],
          },
          {
            kind: "predict",
            prompt: bad("prompt"),
            options: [
              { id: "opt-a", text: bad("option") },
              { id: "opt-b", text: bad("option") },
            ],
            correctId: "opt-b",
            explanation: bad("explanation"),
          },
          { kind: "recall", prompt: bad("prompt"), exemplar: bad("exemplar") },
        ],
      },
    ],
  };
}

function walk(node: LessonNode, visit: (node: LessonNode) => void) {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

const HTML_ATTRS = new Set([
  "class",
  "id",
  "role",
  "tabindex",
  "hidden",
  "type",
  "disabled",
  "rows",
  "for",
  "name",
  "value",
  "scope",
]);

test("the hostile fixture builds a tree that passes assertSafeTree", () => {
  const tree = lessonTree(fixture(), {});
  assert.doesNotThrow(() => assertSafeTree(tree));
});

test("every tag, attribute and interaction is on the allowlist", () => {
  walk(lessonTree(fixture(), {}), (node) => {
    const tags = node.ns === "svg" ? SVG_TAGS : HTML_TAGS;
    assert.ok(tags.has(node.tag), `tag ${node.tag}`);
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      const ok =
        HTML_ATTRS.has(name) ||
        /^aria-[a-z]+$/.test(name) ||
        /^data-[a-z][a-z0-9-]*$/.test(name) ||
        (node.ns === "svg" && SVG_ATTRS.has(name));
      assert.ok(ok, `attribute ${name} on ${node.tag}`);
      assert.ok(!/^on/i.test(name));
      assert.ok(
        !["href", "src", "style", "srcdoc", "xlink:href"].includes(name),
      );
      assert.ok(!value.includes("<"), `${name} holds <`);
      assert.ok(!/javascript:/i.test(value), `${name} holds javascript:`);
      if (name === "value") assert.equal(node.tag, "button");
    }
    if (node.on !== undefined) assert.ok(ON_NAMES.has(node.on));
  });
});

test("no model string reaches any attribute value", () => {
  const needles = ["onerror", "onload", "onmouseover", "__pwned", "alert", "<"];
  walk(lessonTree(fixture(), {}), (node) => {
    for (const value of Object.values(node.attrs ?? {}))
      for (const needle of needles)
        assert.ok(!value.includes(needle), `${needle} in attribute ${value}`);
  });
});

test("html appears only on prose nodes and only as escaped markdown", () => {
  let count = 0;
  walk(lessonTree(fixture(), {}), (node) => {
    if (node.html === undefined) return;
    count++;
    const classes = (node.attrs?.class ?? "").split(/\s+/);
    assert.ok(
      PROSE_CLASSES.some((c) => classes.includes(c)),
      node.attrs?.class,
    );
    assert.ok(!/<img|<script|<svg/i.test(node.html), node.html);
    // No tag carries an attribute named on*, and none is an element of ours.
    for (const tag of node.html.matchAll(/<[^>]*>/g))
      assert.ok(!/\son\w+\s*=/i.test(tag[0]), tag[0]);
    // Hostile markup is escaped (kept as text), not dropped or passed on.
    if (node.html.includes("onerror"))
      assert.ok(node.html.includes("&lt;img"), node.html);
  });
  // prose, three callouts and the predict explanation
  assert.equal(count, 5);
});

test("model text reaches the tree as text", () => {
  const texts: string[] = [];
  walk(lessonTree(fixture(), {}), (node) => {
    if (node.text !== undefined) texts.push(node.text);
  });
  for (const label of [
    "title",
    "summary",
    "node",
    "cell",
    "option",
    "exemplar",
    "frame",
  ])
    // A box label may be cut to fit its box in the picture, so a drawn
    // figure's full label is read in the quoted text version instead.
    assert.ok(
      texts.some((t) => t.endsWith(label) || t.includes(`${label}" at `)),
      label,
    );
});

test("assertSafeTree refuses what the allowlist does not hold", () => {
  const bads: LessonNode[] = [
    { tag: "a", attrs: { class: "x" } },
    { tag: "script" },
    { tag: "img", attrs: { src: "https://example.com/x.png", alt: "x" } },
    { tag: "img", attrs: { src: "blob:http://localhost/x", onerror: "x" } },
    { tag: "img", attrs: { src: "data:image/png;base64,AAAA" } },
    { tag: "div", attrs: { src: "blob:http://localhost/x" } },
    { tag: "img", attrs: { alt: "<b>x" } },
    { tag: "img", attrs: { alt: "x".repeat(241) } },
    { tag: "div", attrs: { href: "x" } },
    { tag: "div", attrs: { onclick: "x" } },
    { tag: "div", attrs: { style: "color:red" } },
    { tag: "div", attrs: { class: "javascript:alert(1)" } },
    { tag: "div", attrs: { class: "<b>" } },
    { tag: "div", attrs: { class: '" onmouseover="x' } },
    { tag: "div", attrs: { value: "x" } },
    { tag: "div", attrs: { class: "lesson-prose" }, on: "alert(1)" },
    { tag: "div", attrs: { class: "lesson" }, html: "<p>x</p>" },
    { tag: "div", attrs: { class: "lesson-prose" }, html: "<img src=x>" },
    {
      tag: "div",
      attrs: { class: "lesson-prose" },
      html: "<p onclick=x>x</p>",
    },
    { tag: "div", attrs: { class: "lesson-prose" }, html: "<p>x</p><script>" },
    {
      tag: "div",
      attrs: { class: "lesson-prose" },
      html: "<p>x</p><img src=x",
    },
    { tag: "rect", attrs: { x: "1" } },
    { tag: "rect", ns: "svg", attrs: { href: "#x" } },
    { tag: "rect", ns: "svg", attrs: { "xlink:href": "#x" } },
    { tag: "div", attrs: { x: "1" } },
    { tag: "div", children: [{ tag: "p", attrs: { onerror: "x" } }] },
  ];
  for (const unsafe of bads)
    assert.throws(() => assertSafeTree(unsafe), Error, JSON.stringify(unsafe));
  assert.doesNotThrow(() =>
    assertSafeTree({
      tag: "div",
      attrs: { class: "lesson-prose" },
      html: '<p>a&lt;b</p><ol start="3"><li>x</li></ol><pre><code>y</code></pre>',
    }),
  );
});

test("section ids appear only in their validated form, and a bad one is refused", () => {
  const ids: string[] = [];
  walk(lessonTree(fixture(), {}), (node) => {
    if (node.tag === "section") ids.push(node.attrs!.id);
  });
  assert.deepEqual(ids, ["lesson-section-intro", "lesson-section-figures-2"]);
  for (const id of ['x" onmouseover="y', "<b>", "Intro", "9a", "a b"]) {
    const lesson = fixture();
    lesson.sections[0].id = id;
    assert.throws(() => lessonTree(lesson, {}), /section id/);
  }
});

test("option ids never become attributes; options carry their index", () => {
  const lesson = fixture();
  const block = lesson.sections[1].blocks[2];
  assert.equal(block.kind, "predict");
  if (block.kind === "predict") {
    block.options[0].id = '" onmouseover="x';
    block.correctId = block.options[1].id;
  }
  const seen: string[] = [];
  walk(lessonTree(lesson, {}), (node) => {
    if (node.on === "predict-choose") seen.push(node.attrs!["data-option"]);
    for (const value of Object.values(node.attrs ?? {}))
      assert.ok(!value.includes("onmouseover"));
  });
  assert.deepEqual(seen, ["0", "1"]);
});

test("a saved predict answer comes back chosen, with neutral wording", () => {
  const find = (tree: LessonNode, cls: string) => {
    const out: LessonNode[] = [];
    walk(tree, (node) => {
      if ((node.attrs?.class ?? "").split(/\s+/).includes(cls)) out.push(node);
    });
    return out;
  };
  const fresh = lessonTree(fixture(), {});
  assert.equal(find(fresh, "is-chosen").length, 0);
  // The result's live region is always in the page, empty until a choice, so
  // its text is announced when it arrives.
  const freshResult = find(fresh, "lesson-predict-result")[0];
  assert.equal(freshResult.attrs!.hidden, undefined);
  assert.equal(freshResult.attrs!["aria-live"], "polite");
  assert.equal(freshResult.text, "");
  assert.equal(find(fresh, "lesson-explanation")[0].attrs!.hidden, "");
  const [options] = find(fresh, "lesson-options");
  const [prompt] = find(fresh, "lesson-predict")[0].children!;
  assert.equal(options.attrs!["aria-labelledby"], prompt.attrs!.id);

  const wrong = lessonTree(fixture(), { "figures-2/2": "opt-a" });
  const [chosen] = find(wrong, "is-chosen");
  assert.equal(chosen.attrs!["aria-pressed"], "true");
  assert.equal(chosen.attrs!["data-option"], "0");
  assert.equal(find(wrong, "lesson-explanation")[0].attrs!.hidden, undefined);
  const result = find(wrong, "lesson-predict-result")[0];
  assert.match(result.text!, /^The lesson's answer is: /);

  const right = lessonTree(fixture(), { "figures-2/2": "opt-b" });
  assert.equal(
    find(right, "lesson-predict-result")[0].text,
    "That matches the lesson's answer.",
  );
  assert.equal(find(right, "is-chosen")[0].attrs!["data-option"], "1");

  const unknown = lessonTree(fixture(), { "figures-2/2": "nope" });
  assert.equal(find(unknown, "is-chosen").length, 0);

  const wording = [
    ...find(wrong, "lesson-predict-result"),
    ...find(right, "lesson-predict-result"),
  ]
    .map((r) => r.text)
    .join(" ");
  for (const word of ["pass", "fail", "correct", "score", "grade", "credit"])
    assert.ok(!new RegExp(`\\b${word}\\b`, "i").test(wording), word);
});

test("predictOutcome is neutral and ignores unknown answers", () => {
  const block = {
    kind: "predict" as const,
    prompt: "p",
    options: [
      { id: "a", text: "Alpha" },
      { id: "b", text: "Beta" },
    ],
    correctId: "b",
    explanation: "e",
  };
  assert.equal(predictOutcome(block, undefined), undefined);
  assert.equal(predictOutcome(block, "zzz"), undefined);
  assert.equal(
    predictOutcome(block, "a")!.text,
    "The lesson's answer is: Beta.",
  );
  assert.equal(predictOutcome(block, "b")!.matches, true);
});

test("a saved recall answer is restored and unlocks the comparison", () => {
  const find = (tree: LessonNode, cls: string) => {
    let hit: LessonNode | undefined;
    walk(tree, (node) => {
      if (!hit && (node.attrs?.class ?? "").split(/\s+/).includes(cls))
        hit = node;
    });
    return hit!;
  };
  const empty = lessonTree(fixture(), {});
  assert.equal(find(empty, "lesson-recall-reveal").attrs!.disabled, "");
  const text = "I would explain it in my own words here.";
  const saved = lessonTree(fixture(), { "figures-2/3": text });
  assert.equal(find(saved, "lesson-recall-input").text, text);
  assert.equal(find(saved, "lesson-recall-reveal").attrs!.disabled, undefined);
  assert.equal(find(saved, "lesson-recall-compare").attrs!.hidden, "");
});

test("steps frames are prepared up front and bad indices are dropped", () => {
  const prepared = prepareSteps({
    kind: "steps",
    alt: "a",
    code: "a\nb",
    frames: [
      {
        caption: "one",
        line: 9,
        cells: ["x", "y"],
        pointers: [
          { name: "i", index: 1 },
          { name: "j", index: 7 },
        ],
        marked: [0, 5],
      },
      { caption: "two", line: 2, vars: [{ name: "n", value: "1" }] },
    ],
  });
  assert.equal(prepared.frames[0].line, undefined);
  assert.deepEqual(prepared.frames[0].pointers, [[], ["i"]]);
  assert.deepEqual(prepared.frames[0].marked, [true, false]);
  assert.equal(prepared.frames[1].line, 2);
  assert.equal(prepared.maxCells, 2);
  assert.equal(prepared.maxVars, 1);
});

test("wrapLabel breaks at spaces, splits long words and ends with an ellipsis", () => {
  assert.deepEqual(wrapLabel("Hash table", 16, 3), ["Hash table"]);
  assert.deepEqual(wrapLabel("alpha beta gamma delta", 11, 3), [
    "alpha beta",
    "gamma delta",
  ]);
  assert.deepEqual(wrapLabel("x".repeat(20), 16, 3), ["x".repeat(16), "xxxx"]);
  const long = wrapLabel(
    "one two three four five six seven eight nine ten",
    10,
    3,
  );
  assert.equal(long.length, 3);
  assert.ok(long[2].endsWith("…"));
  assert.ok(long.every((line) => line.length <= 10));
  assert.deepEqual(wrapLabel("   ", 10, 3), [""]);
});

test("diagram boxes sit inside the viewBox and never overlap", () => {
  const layout = layoutDiagram({
    kind: "diagram",
    alt: "a",
    nodes: [
      { id: "a", label: "Client", col: 2, row: 1 },
      { id: "b", label: "Server with a long name here", col: 3, row: 1 },
      { id: "c", label: "Cache", col: 3, row: 3 },
      { id: "d", label: "Disk", col: 2, row: 3 },
    ],
    edges: [],
  });
  // Trimmed to the used columns and rows: 2 by 3 cells.
  assert.equal(layout.width, 2 * DIAGRAM.cellW);
  assert.equal(layout.height, 3 * DIAGRAM.cellH);
  for (const box of layout.boxes) {
    assert.ok(box.x >= 0 && box.y >= 0);
    assert.ok(box.x + box.w <= layout.width && box.y + box.h <= layout.height);
    assert.ok(box.lines.length <= DIAGRAM.nodeLines);
  }
  for (const [i, a] of layout.boxes.entries())
    for (const b of layout.boxes.slice(i + 1))
      assert.ok(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
        `${a.id} overlaps ${b.id}`,
      );
});

test("diagram arrows start and end on box borders and skip bad edges", () => {
  const layout = layoutDiagram({
    kind: "diagram",
    alt: "a",
    nodes: [
      { id: "a", label: "A", col: 0, row: 0 },
      { id: "b", label: "B", col: 2, row: 0 },
      { id: "c", label: "C", col: 1, row: 2 },
    ],
    edges: [
      { from: "a", to: "b", label: "go" },
      { from: "b", to: "a" },
      { from: "a", to: "c" },
      { from: "a", to: "a" },
      { from: "a", to: "missing" },
    ],
  });
  assert.equal(layout.edges.length, 3);
  const box = (id: string) => layout.boxes.find((b) => b.id === id)!;
  const onBorder = (p: { x: number; y: number }, b: ReturnType<typeof box>) => {
    const inX = p.x >= b.x - 1e-6 && p.x <= b.x + b.w + 1e-6;
    const inY = p.y >= b.y - 1e-6 && p.y <= b.y + b.h + 1e-6;
    const edgeX =
      Math.abs(p.x - b.x) < 1e-6 || Math.abs(p.x - (b.x + b.w)) < 1e-6;
    const edgeY =
      Math.abs(p.y - b.y) < 1e-6 || Math.abs(p.y - (b.y + b.h)) < 1e-6;
    return inX && inY && (edgeX || edgeY);
  };
  for (const edge of layout.edges) {
    assert.ok(
      onBorder({ x: edge.x1, y: edge.y1 }, box(edge.from)),
      `${edge.from} start`,
    );
    assert.ok(
      onBorder({ x: edge.x2, y: edge.y2 }, box(edge.to)),
      `${edge.to} end`,
    );
  }
  // The a-to-b and b-to-a arrows are both drawn, side by side.
  const [ab, ba] = layout.edges;
  assert.notEqual(ab.y1, ba.y1);
  assert.deepEqual(ab.labelLines, ["go"]);
});

test("the text version keeps an arrow between two boxes with the same label", () => {
  const block = {
    kind: "diagram" as const,
    alt: "a",
    nodes: [
      { id: "primary", label: "DB", col: 0, row: 0, tone: "accent" as const },
      { id: "replica", label: "DB", col: 1, row: 0 },
      { id: "app", label: "App", col: 2, row: 0 },
    ],
    edges: [
      { from: "primary", to: "replica", label: "copies" },
      { from: "app", to: "primary" },
      { from: "app", to: "app" },
    ],
  };
  assert.equal(layoutDiagram(block).edges.length, 2);
  const texts: string[] = [];
  walk(diagramTextVersion(block), (node) => {
    if (node.tag === "li") texts.push(node.text!);
  });
  assert.deepEqual(texts, [
    "DB (1) (emphasised)",
    "DB (2)",
    "App",
    "DB (1) to DB (2): copies",
    "App to DB (1)",
  ]);
});

test("an empty diagram still has a viewBox", () => {
  const layout = layoutDiagram({
    kind: "diagram",
    alt: "a",
    nodes: [],
    edges: [],
  });
  assert.ok(layout.width > 0 && layout.height > 0);
});

function figuresOf(doc: LessonDoc, className: string) {
  const found: LessonNode[] = [];
  walk(lessonTree(doc, {}), (node) => {
    if (
      node.tag === "figure" &&
      (node.attrs?.class ?? "").split(/\s+/).includes(className)
    )
      found.push(node);
  });
  return found;
}
const svgTexts = (root: LessonNode) => {
  const texts: string[] = [];
  walk(root, (node) => {
    if (node.ns === "svg" && node.tag === "text" && node.text !== undefined)
      texts.push(node.text);
  });
  return texts;
};
const classCount = (root: LessonNode, name: string) => {
  let count = 0;
  walk(root, (node) => {
    if ((node.attrs?.class ?? "").split(/\s+/).includes(name)) count++;
  });
  return count;
};
const withBlocks = (blocks: LessonDoc["sections"][number]["blocks"]) =>
  ({
    v: 1,
    title: "T",
    summary: "S",
    minutes: 5,
    sections: [{ id: "one", title: "One", blocks }],
  }) as LessonDoc;

test("a board block renders as a lesson-board figure with its labels as text", () => {
  const label = '" onmouseover="x <b>Queue</b>';
  const doc = withBlocks([
    { kind: "prose", text: "p" },
    {
      kind: "board",
      alt: "A queue and a note",
      caption: "Queue caption",
      change: {
        ops: [
          {
            op: "add",
            elements: [
              { id: "q", type: "rect", x: 40, y: 40, w: 160, h: 60, label },
              { id: "n", type: "text", x: 240, y: 80, text: "oldest first" },
            ],
          },
        ],
      },
    },
  ] as never);
  const [figure] = figuresOf(doc, "lesson-board");
  assert.ok(figure, "a figure.lesson-board is drawn");
  assert.equal(figuresOf(doc, "lesson-diagram").length, 0);
  assert.ok(classCount(figure, "board-type-rect") >= 1);
  const texts = svgTexts(figure).join(" ");
  assert.ok(texts.includes("oldest"));
  assert.ok(texts.includes("Queue"));
  const body = figure.children?.[0];
  assert.equal(body?.attrs?.class, "lesson-figure-body");
  assert.equal(body?.attrs?.tabindex, "0");
  walk(figure, (node) => {
    for (const value of Object.values(node.attrs ?? {})) {
      assert.ok(!value.includes("onmouseover"), value);
      assert.ok(!value.includes("Queue"), value);
      assert.ok(!value.includes("oldest"), value);
    }
  });
  assert.doesNotThrow(() => assertSafeTree(lessonTree(doc, {})));
});

test("a legacy diagram block renders as board svg with its node labels as text", () => {
  const doc = withBlocks([
    { kind: "prose", text: "p" },
    {
      kind: "diagram",
      alt: "Producer feeds queue",
      caption: "Flow",
      nodes: [
        { id: "p", label: "ProducerBox", col: 0, row: 0, tone: "accent" },
        { id: "q", label: "QueueBox", col: 1, row: 0 },
      ],
      edges: [{ from: "p", to: "q", label: "pushes" }],
    },
  ] as never);
  const figures = figuresOf(doc, "lesson-board");
  assert.equal(figures.length, 1);
  const [figure] = figures;
  assert.equal(classCount(figure, "board-type-rect"), 2);
  const texts = svgTexts(figure);
  assert.ok(texts.includes("ProducerBox"));
  assert.ok(texts.includes("QueueBox"));
  assert.ok(texts.includes("pushes"));
  walk(figure, (node) => {
    for (const value of Object.values(node.attrs ?? {})) {
      assert.ok(!value.includes("ProducerBox"), value);
      assert.ok(!value.includes("QueueBox"), value);
      assert.ok(!value.includes("pushes"), value);
    }
  });
});

const SVG_FIGURE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><title>Own title</title><defs><marker id="a" markerWidth="5" markerHeight="5" refX="5" refY="2" orient="auto"><path d="M0 0L5 2L0 4z"/></marker></defs><line x1="0" y1="10" x2="80" y2="10" stroke="#333" marker-end="url(#a)"/><text x="5" y="30">Rate <tspan>per hour</tspan></text></svg>';

test("an svg block with svg renders a white-card figure built from nodes only", () => {
  const doc = withBlocks([
    { kind: "prose", text: "p" },
    {
      kind: "svg",
      alt: 'A "rate" line',
      caption: "Cap",
      shows: "A line",
      svg: SVG_FIGURE,
    },
  ] as never);
  const [figure] = figuresOf(doc, "lesson-svg-figure");
  assert.ok(figure, "a figure.lesson-svg-figure is drawn");
  assert.equal(figure.attrs?.class, "lesson-figure lesson-svg-figure");
  const body = figure.children?.[0];
  assert.equal(body?.attrs?.class, "lesson-figure-body");
  const svg = body?.children?.[0];
  assert.equal(svg?.ns, "svg");
  assert.equal(svg?.attrs?.class, "lesson-svg");
  assert.equal(svg?.attrs?.role, "img");
  assert.equal(svg?.attrs?.viewBox, "0 0 100 50");
  assert.equal(svg?.attrs?.xmlns, undefined);
  const titles: string[] = [];
  walk(svg as LessonNode, (node) => {
    if (node.tag === "title") titles.push(node.text ?? "");
  });
  assert.deepEqual(titles, ['A "rate" line'], "alt is the only title");
  const spans: string[] = [];
  walk(figure, (node) => {
    if (node.tag === "tspan" && node.text !== undefined) spans.push(node.text);
  });
  assert.deepEqual(spans, ["Rate ", "per hour"], "mixed text keeps its order");
  const ids = new Set<string>();
  walk(figure, (node) => {
    if (node.attrs?.id) ids.add(node.attrs.id);
    for (const value of Object.values(node.attrs ?? {}))
      assert.ok(!/javascript|<|onmouse/.test(value), value);
  });
  const marker = [...ids].find((id) => id.endsWith("-a"));
  assert.ok(marker, "the marker id is made unique per figure");
  let ref = "";
  walk(figure, (node) => {
    if (node.attrs?.["marker-end"]) ref = node.attrs["marker-end"];
  });
  assert.equal(ref, `url(#${marker})`);
  assert.ok(
    svg?.attrs?.["aria-labelledby"] && ids.has(svg.attrs["aria-labelledby"]),
  );
  assert.doesNotThrow(() => assertSafeTree(lessonTree(doc, {})));
});

test("an svg block with no svg, or an svg that fails the checks, draws nothing", () => {
  for (const svg of [
    undefined,
    '<svg viewBox="0 0 1 1"><script>x</script></svg>',
    '<svg viewBox="0 0 1 1" onload="x"></svg>',
  ]) {
    const doc = withBlocks([
      { kind: "prose", text: "p" },
      { kind: "svg", alt: "A", shows: "S", ...(svg ? { svg } : {}) },
    ] as never);
    assert.equal(figuresOf(doc, "lesson-svg-figure").length, 0);
    assert.doesNotThrow(() => assertSafeTree(lessonTree(doc, {})));
  }
});

test("the render allow-lists cover every tag and attribute svg-safe can produce", () => {
  for (const tag of ["tspan", "linearGradient", "stop"])
    assert.ok(SVG_TAGS.has(tag), tag);
  for (const name of [
    "stroke-linecap",
    "stroke-linejoin",
    "fill-opacity",
    "stroke-opacity",
    "font-family",
    "marker-mid",
    "offset",
    "stop-color",
    "stop-opacity",
    "gradientUnits",
    "preserveAspectRatio",
    "dx",
    "dy",
    "rotate",
  ])
    assert.ok(SVG_ATTRS.has(name), name);
});

test("a figure's own title id never collides with an id the drawing chose", () => {
  const svg =
    '<svg viewBox="0 0 10 10"><defs><marker id="title" markerWidth="1" markerHeight="1"/></defs><rect width="5" height="5"/></svg>';
  const doc = withBlocks([
    { kind: "prose", text: "p" },
    { kind: "svg", alt: "A", shows: "S", svg },
  ] as never);
  const [figure] = figuresOf(doc, "lesson-svg-figure");
  assert.ok(figure);
  const counts = new Map<string, number>();
  walk(figure, (node) => {
    const id = node.attrs?.id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  });
  assert.ok(counts.size >= 2, "both the title and the marker have ids");
  for (const [id, n] of counts) assert.equal(n, 1, `id ${id} is unique`);
});

const PHOTO_ID = `pic-${"a".repeat(32)}`;
const photo = (over: Record<string, unknown> = {}) =>
  ({
    kind: "photo",
    alt: 'A rack of servers, it\'s "loud"',
    caption: "A server rack",
    search: "server rack",
    shows: "A rack",
    picture: {
      id: PHOTO_ID,
      mediaType: "image/png",
      width: 4,
      height: 3,
      description: "A rack of servers.",
      credit: "Ann, CC BY 4.0, via Wikimedia Commons",
    },
    ...over,
  }) as never;
const URLS = (id: string) =>
  id === PHOTO_ID ? "blob:http://localhost:5173/1234-abcd" : undefined;

test("a photo with a picture and a url renders an image figure with caption and credit", () => {
  const figure = photoFigure(photo(), URLS);
  assert.ok(figure);
  assert.doesNotThrow(() => assertSafeTree(figure));
  assert.equal(figure.attrs?.class, "lesson-figure lesson-photo");
  const img = figure.children?.[0]?.children?.[0];
  assert.equal(img?.tag, "img");
  assert.equal(img?.attrs?.src, "blob:http://localhost:5173/1234-abcd");
  assert.equal(img?.attrs?.alt, 'A rack of servers, it\'s "loud"');
  assert.equal(img?.attrs?.decoding, "async");
  const texts = JSON.stringify(figure);
  assert.match(texts, /A server rack/);
  assert.match(texts, /Photo: Ann, CC BY 4\.0, via Wikimedia Commons/);
});

test("a photo with no picture, no url or an unknown id draws nothing", () => {
  assert.equal(photoFigure(photo({ picture: undefined }), URLS), undefined);
  assert.equal(photoFigure(photo(), undefined), undefined);
  assert.equal(
    photoFigure(photo(), () => undefined),
    undefined,
  );
});

test("a photo's source must be an object url the app made", () => {
  const figure = photoFigure(photo(), () => "https://evil.example/x.png");
  assert.ok(figure);
  assert.throws(() => assertSafeTree(figure));
});

test("a photo without a caption or credit has only the image", () => {
  const block = photo({ caption: undefined });
  (block as { picture: { credit?: string } }).picture.credit = undefined;
  const figure = photoFigure(block, URLS);
  assert.equal(figure?.children?.length, 1);
});
