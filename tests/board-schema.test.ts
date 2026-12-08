import assert from "node:assert/strict";
import test from "node:test";
import {
  BOARD_CANVAS,
  BOARD_COLORS,
  BOARD_FORMAT,
  BOARD_LIMITS,
  applyChange,
  describeBoard,
  changeWithout,
  describeDrawing,
  lintBoard,
  normalizeChange,
  normalizeDrawing,
  sceneAt,
} from "../scripts/lib/board-schema.mjs";

// The fixtures are deliberately loose: the point is to feed the validator
// shapes the types forbid.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const tutor = { author: "tutor" as const };
const rect = (id: string, extra: J = {}): J => ({
  id,
  type: "rect",
  x: 10,
  y: 20,
  w: 100,
  h: 50,
  ...extra,
});
const add = (...elements: J[]): J => ({ op: "add", elements });
const scene = (...elements: J[]): J[] =>
  applyChange([], { ops: [add(...elements)] }, "tutor");

/** The change is refused and one problem matches `pattern`. */
function rejects(ops: J[], pattern: RegExp, current: J[] = []) {
  const result = normalizeChange({ ops }, current, tutor);
  assert.equal(result.change, undefined);
  assert.ok(
    result.problems.some((p) => pattern.test(p)),
    `expected ${pattern} in ${JSON.stringify(result.problems)}`,
  );
}

test("constants", () => {
  assert.deepEqual({ ...BOARD_CANVAS }, { width: 960, height: 600 });
  assert.equal(BOARD_LIMITS.opsPerChange, 60);
  assert.equal(BOARD_LIMITS.boardElements, 400);
  assert.equal(BOARD_COLORS.length, 10);
  assert.ok(BOARD_FORMAT.length < 4000);
  for (const word of ["sequence", "boxes", "clear", "update", "remove"])
    assert.ok(BOARD_FORMAT.includes(`"op":"${word}"`), word);
});

test("a valid change round-trips, drops unknown keys and rounds", () => {
  const raw = {
    ops: [
      add(
        rect("a", {
          x: 10.26,
          label: "  Client  ",
          author: "learner",
          onclick: "alert(1)",
          fill: "#ABCDEF",
        }),
        {
          id: "t",
          type: "text",
          x: 5,
          y: 5,
          text: "hi",
          size: "l",
          bold: true,
        },
        { id: "c", type: "connector", from: "a", to: "t", curve: 0.5 },
      ),
      { op: "update", id: "a", set: { stroke: "red", strokeWidth: 3 } },
    ],
    summary: "Added a client",
    extra: "dropped",
  };
  const { change, problems } = normalizeChange(raw, [], tutor);
  assert.deepEqual(problems, []);
  assert.deepEqual(change, {
    ops: [
      add(
        {
          id: "a",
          type: "rect",
          x: 10.3,
          y: 20,
          w: 100,
          h: 50,
          label: "Client",
          fill: "#abcdef",
        },
        {
          id: "t",
          type: "text",
          x: 5,
          y: 5,
          text: "hi",
          size: "l",
          bold: true,
        },
        { id: "c", type: "connector", from: "a", to: "t", curve: 0.5 },
      ),
      { op: "update", id: "a", set: { stroke: "red", strokeWidth: 3 } },
    ],
    summary: "Added a client",
  });
  const board = applyChange([], change!, "tutor");
  assert.deepEqual(
    board.map((e) => [e.id, e.author]),
    [
      ["a", "tutor"],
      ["t", "tutor"],
      ["c", "tutor"],
    ],
  );
  assert.equal((board[0] as J).stroke, "red");
  assert.equal((board[0] as J).onclick, undefined);
  // A normalized change normalizes to itself.
  assert.deepEqual(normalizeChange(change, [], tutor).change, change);
});

test("applyChange does not touch its input", () => {
  const before = scene(rect("a"));
  const snapshot = JSON.stringify(before);
  const after = applyChange(
    before,
    { ops: [{ op: "update", id: "a", set: { x: 99 } }] },
    "tutor",
  );
  assert.equal(JSON.stringify(before), snapshot);
  assert.equal((after[0] as J).x, 99);
});

test("ids: duplicates and bad patterns name the op", () => {
  rejects([add(rect("a"), rect("a"))], /ops\[0\]\.elements\[1\]\.id "a"/);
  rejects(
    [add(rect("a"))],
    /ops\[0\]\.elements\[0\]\.id "a" is already/,
    scene(rect("a")),
  );
  rejects([add(rect("A"))], /ops\[0\]\.elements\[0\]\.id/);
  rejects([add(rect("a.b.c.d.e"))], /ops\[0\]\.elements\[0\]\.id/);
  rejects(
    [add(rect("a1")), add(rect("a1"))],
    /ops\[1\]\.elements\[0\]\.id "a1"/,
  );
});

test("targets must exist after the earlier ops of the same change", () => {
  rejects(
    [add({ id: "c", type: "connector", from: "a", to: "zz" })],
    /ops\[0\]\.elements\[0\]\.to "zz" is not an element/,
    scene(rect("a")),
  );
  rejects([{ op: "update", id: "nope", set: { x: 1 } }], /ops\[0\]\.id "nope"/);
  rejects(
    [{ op: "remove", ids: ["a", "ghost"] }],
    /ops\[0\]\.ids\[1\] "ghost"/,
    scene(rect("a")),
  );
  rejects(
    [add({ id: "n", type: "callout", target: "ghost", text: "x" })],
    /ops\[0\]\.elements\[0\]\.target "ghost"/,
  );
  // Removed earlier in the same change.
  rejects(
    [
      { op: "remove", ids: ["a"] },
      { op: "update", id: "a", set: { x: 1 } },
    ],
    /ops\[1\]\.id "a"/,
    scene(rect("a")),
  );
  // Added earlier in the same change is fine.
  const ok = normalizeChange(
    {
      ops: [
        add(rect("a")),
        add({ id: "n", type: "callout", target: "a", text: "x" }),
      ],
    },
    [],
    tutor,
  );
  assert.deepEqual(ok.problems, []);
  rejects(
    [add({ id: "c", type: "connector", from: "a", to: "a" })],
    /ops\[0\]\.elements\[0\]\.to must differ/,
    scene(rect("a")),
  );
});

test("clear is only allowed as the first op", () => {
  rejects(
    [add(rect("b")), { op: "clear" }],
    /ops\[1\].*clear.*first/,
    scene(rect("a")),
  );
  const ok = normalizeChange(
    { ops: [{ op: "clear" }, add(rect("a"))] },
    scene(rect("a")),
    tutor,
  );
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(
    applyChange(scene(rect("a")), ok.change!, "tutor").map((e) => e.id),
    ["a"],
  );
});

test("colours: only palette names, none and #rrggbb", () => {
  rejects(
    [add(rect("a", { fill: "javascript:alert(1)" }))],
    /ops\[0\]\.elements\[0\]\.fill/,
  );
  rejects(
    [add(rect("a", { stroke: "url(#x)" }))],
    /ops\[0\]\.elements\[0\]\.stroke/,
  );
  rejects([add(rect("a", { fill: "#12345" }))], /elements\[0\]\.fill/);
  rejects(
    [add(rect("a", { fill: "red; background:url(x)" }))],
    /elements\[0\]\.fill/,
  );
  rejects(
    [add({ id: "t", type: "text", x: 1, y: 1, text: "a", color: "none" })],
    /elements\[0\]\.color/,
  );
  for (const name of [...BOARD_COLORS, "none", "#00ff7f"]) {
    const r = normalizeChange(
      { ops: [add(rect("a", { fill: name }))] },
      [],
      tutor,
    );
    assert.deepEqual(r.problems, [], name);
  }
});

test("path data keeps to the grammar", () => {
  const path = (d: unknown) => add({ id: "p", type: "path", d });
  rejects([path("M0 0 X")], /ops\[0\]\.elements\[0\]\.d .*"X"/);
  rejects([path("M0 0 L 10 10 e")], /elements\[0\]\.d/);
  rejects([path("L 10 10")], /elements\[0\]\.d/);
  rejects([path("M 0 0 L 10")], /elements\[0\]\.d/);
  rejects([path("M 0 0 <script>")], /elements\[0\]\.d/);
  rejects([path(`M 0 0${" L 1 1".repeat(700)}`)], /elements\[0\]\.d.*4000/);
  for (const d of ["M0 0 L10 10", "M 1e2,-3.5 c1 1 2 2 3 3 z", "m.5.5l1-1"]) {
    const r = normalizeChange({ ops: [path(d)] }, [], tutor);
    assert.deepEqual(r.problems, [], d);
  }
});

test("numbers, text and counts are range checked", () => {
  rejects([add(rect("a", { x: 5000 }))], /elements\[0\]\.x/);
  rejects([add(rect("a", { w: 0 }))], /elements\[0\]\.w/);
  rejects([add(rect("a", { x: "10" }))], /elements\[0\]\.x/);
  rejects([add(rect("a", { x: Infinity }))], /elements\[0\]\.x/);
  rejects([add(rect("a", { strokeWidth: 20 }))], /elements\[0\]\.strokeWidth/);
  rejects([add(rect("a", { opacity: 0 }))], /elements\[0\]\.opacity/);
  rejects([add(rect("a", { step: 13 }))], /elements\[0\]\.step/);
  rejects([add(rect("a", { step: 1.5 }))], /elements\[0\]\.step/);
  rejects([add(rect("a", { emphasis: "glow" }))], /elements\[0\]\.emphasis/);
  rejects([add(rect("a", { label: "x".repeat(81) }))], /elements\[0\]\.label/);
  rejects([add(rect("a", { label: "" }))], /elements\[0\]\.label/);
  rejects(
    [add({ id: "t", type: "text", x: 1, y: 1, text: "x".repeat(201) })],
    /elements\[0\]\.text/,
  );
  rejects(
    [
      add({
        id: "p",
        type: "polygon",
        points: [
          [0, 0],
          [1, 1],
        ],
      }),
    ],
    /elements\[0\]\.points/,
  );
  rejects(
    [add({ id: "t", type: "text", x: 1, y: 1 })],
    /elements\[0\]\.text is required/,
  );
  rejects([add({ id: "q", type: "blob" })], /elements\[0\]\.type/);
  rejects([add(rect("a", { label: "x\u0007y" }))], /elements\[0\]\.label/);
  rejects([], /ops/);
  rejects(
    Array.from({ length: 61 }, () => ({ op: "clear" })),
    /ops must hold 1-60/,
  );
  const result = normalizeChange(
    { ops: [add(rect("a"))], summary: "s".repeat(121) },
    [],
    tutor,
  );
  assert.equal(result.change, undefined);
  assert.match(result.problems.join("\n"), /summary/);
  assert.equal(normalizeChange("nope", [], tutor).change, undefined);
  assert.equal(normalizeChange({ ops: [5] }, [], tutor).change, undefined);
});

test("board limits apply after the change", () => {
  const many = (prefix: string, count: number) =>
    add(...Array.from({ length: count }, (_, i) => rect(`${prefix}${i}`)));
  rejects([many("a", 401)], /ops\[0\]\.elements must hold 1-400/);
  rejects([many("a", 250), many("b", 250)], /500 elements/);
  const d = `M0 0${" L1 1".repeat(790)}`;
  assert.ok(d.length < 4000);
  rejects(
    [
      add(
        ...Array.from({ length: 25 }, (_, i) => ({
          id: `p${i}`,
          type: "path",
          d,
        })),
      ),
    ],
    /larger than 80000/,
  );
});

test("allowedOps restricts the ops", () => {
  const result = normalizeChange({ ops: [{ op: "clear" }] }, [], {
    author: "question",
    allowedOps: ["add", "sequence", "boxes"],
  });
  assert.equal(result.change, undefined);
  assert.match(result.problems[0], /ops\[0\]\.op "clear" is not allowed/);
});

test("update cannot change id, type or author, and checks its fields", () => {
  const current = scene(rect("a", { label: "Old" }));
  rejects(
    [{ op: "update", id: "a", set: { type: "ellipse" } }],
    /ops\[0\]\.set\.type cannot be changed/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: { author: "learner" } }],
    /ops\[0\]\.set\.author cannot be changed/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: { id: "b" } }],
    /ops\[0\]\.set\.id cannot be changed/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: { fill: "url(x)" } }],
    /ops\[0\]\.set\.fill/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: { w: null } }],
    /ops\[0\]\.set\.w cannot be removed/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: { bogus: 1 } }],
    /ops\[0\]\.set has no field/,
    current,
  );
  rejects(
    [{ op: "update", id: "a", set: "x" }],
    /ops\[0\]\.set must be an object/,
    current,
  );
  const ok = normalizeChange(
    {
      ops: [
        { op: "update", id: "a", set: { label: null, x: 12.34, bogus: 1 } },
      ],
    },
    current,
    tutor,
  );
  assert.deepEqual(ok.change!.ops[0], {
    op: "update",
    id: "a",
    set: { label: null, x: 12.3 },
  });
  const after = applyChange(current, ok.change!, "tutor")[0] as J;
  assert.equal(after.label, undefined);
  assert.equal(after.x, 12.3);
  assert.equal(after.author, "tutor");
});

test("remove takes children by dot prefix and drops dangling connectors", () => {
  const current = scene(
    rect("a"),
    rect("a.b"),
    rect("a.b.c"),
    rect("ab"),
    rect("z"),
    { id: "c1", type: "connector", from: "a.b", to: "z" },
    { id: "c2", type: "connector", from: "ab", to: "z" },
    { id: "n1", type: "callout", target: "c1", text: "on the arrow" },
    { id: "n2", type: "callout", target: "z", text: "stays" },
  );
  const { change, problems } = normalizeChange(
    { ops: [{ op: "remove", ids: ["a", "a"] }] },
    current,
    tutor,
  );
  assert.deepEqual(problems, []);
  assert.deepEqual((change!.ops[0] as J).ids, ["a"]);
  assert.deepEqual(
    applyChange(current, change!, "tutor").map((e) => e.id),
    ["ab", "z", "c2", "n2"],
  );
  // The dangling connector's callout goes too, even when only a child is named.
  const child = applyChange(
    current,
    { ops: [{ op: "remove", ids: ["a.b"] }] },
    "tutor",
  );
  assert.deepEqual(
    child.map((e) => e.id),
    ["a", "ab", "z", "c2", "n2"],
  );
});

test("sequence expands into the documented ids and layout", () => {
  const op = {
    op: "sequence",
    id: "s",
    parties: [
      { id: "a", label: "Browser" },
      { id: "b", label: "Server" },
    ],
    messages: [
      { id: "req", from: "a", to: "b", label: "GET /" },
      { from: "b", to: "a", style: "dashed" },
      { from: "a", to: "b", style: "blocked", label: "No cookie" },
    ],
  };
  const { change, problems } = normalizeChange({ ops: [op] }, [], tutor);
  assert.deepEqual(problems, []);
  const board = applyChange([], change!, "question") as J[];
  assert.deepEqual(
    board.map((e) => e.id),
    [
      "s",
      "s.party-a",
      "s.party-b",
      "s.life-a",
      "s.life-b",
      "s.msg-req",
      "s.msg-2",
      "s.msg-3",
    ],
  );
  assert.ok(board.every((e) => e.author === "question"));
  const byId = new Map(board.map((e) => [e.id, e]));
  assert.deepEqual(
    { ...byId.get("s.party-a") },
    {
      id: "s.party-a",
      type: "rect",
      x: 190,
      y: 30,
      w: 140,
      h: 40,
      rx: 6,
      label: "Browser",
      author: "question",
    },
  );
  assert.deepEqual(
    { ...byId.get("s.life-b") },
    {
      id: "s.life-b",
      type: "line",
      x1: 700,
      y1: 70,
      x2: 700,
      y2: 560,
      stroke: "gray",
      dash: true,
      author: "question",
    },
  );
  assert.deepEqual(
    { ...byId.get("s.msg-req") },
    {
      id: "s.msg-req",
      type: "line",
      x1: 260,
      y1: 192.5,
      x2: 700,
      y2: 192.5,
      arrow: "end",
      label: "GET /",
      author: "question",
    },
  );
  const dashed = byId.get("s.msg-2");
  assert.equal(dashed.dash, true);
  assert.equal(dashed.y1, 315);
  assert.equal(dashed.x1, 700);
  assert.equal(dashed.x2, 260);
  const blocked = byId.get("s.msg-3");
  assert.equal(blocked.stroke, "red");
  assert.equal(blocked.emphasis, "cross");
  assert.equal(blocked.y1, 437.5);
  // Later changes can reach any part.
  const next = normalizeChange(
    {
      ops: [
        { op: "update", id: "s.msg-2", set: { stroke: "teal" } },
        { op: "remove", ids: ["s.party-b"] },
      ],
    },
    board,
    tutor,
  );
  assert.deepEqual(next.problems, []);
  // The macro's own ids are checked like any others.
  rejects([op], /ops\[0\]: the id "s" it would create is already used/, board);
});

test("sequence rules", () => {
  const base = {
    op: "sequence",
    id: "s",
    parties: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    messages: [{ from: "a", to: "b" }],
  };
  rejects(
    [{ ...base, parties: [{ id: "a", label: "A" }] }],
    /ops\[0\]\.parties must hold 2-6/,
  );
  rejects([{ ...base, messages: [] }], /ops\[0\]\.messages must hold 1-16/);
  rejects(
    [{ ...base, messages: [{ from: "a", to: "zz" }] }],
    /ops\[0\]\.messages\[0\]\.to/,
  );
  rejects(
    [{ ...base, messages: [{ from: "a", to: "a" }] }],
    /ops\[0\]\.messages\[0\]\.to must differ/,
  );
  rejects(
    [{ ...base, messages: [{ from: "a", to: "b", style: "wavy" }] }],
    /ops\[0\]\.messages\[0\]\.style/,
  );
  rejects(
    [
      {
        ...base,
        parties: [
          { id: "a", label: "A" },
          { id: "a", label: "B" },
        ],
      },
    ],
    /ops\[0\]\.parties\[1\]\.id "a" is repeated/,
  );
  rejects([{ ...base, w: 5000 }], /ops\[0\]\.w/);
});

test("boxes expands into the documented ids and grid", () => {
  const op = {
    op: "boxes",
    id: "g",
    nodes: [
      { id: "a", label: "Client", col: 0, row: 0 },
      { id: "b", label: "API", col: 1, row: 0, tone: "good" },
      { id: "c", label: "DB", col: 1, row: 1, tone: "bad" },
    ],
    edges: [
      { from: "a", to: "b", label: "calls" },
      { from: "b", to: "c" },
    ],
  };
  const { change, problems } = normalizeChange({ ops: [op] }, [], tutor);
  assert.deepEqual(problems, []);
  const board = applyChange([], change!, "tutor") as J[];
  assert.deepEqual(
    board.map((e) => e.id),
    ["g.a", "g.b", "g.c", "g.edge-1", "g.edge-2"],
  );
  assert.deepEqual(
    { ...board[0] },
    {
      id: "g.a",
      type: "rect",
      x: 62,
      y: 56.5,
      w: 102.7,
      h: 53.7,
      rx: 8,
      label: "Client",
      fill: "gray",
      stroke: "gray",
      author: "tutor",
    },
  );
  assert.equal(board[1].fill, "green");
  assert.equal(board[2].fill, "red");
  assert.equal(board[1].x, 208.7);
  assert.deepEqual(
    { ...board[3] },
    {
      id: "g.edge-1",
      type: "connector",
      from: "g.a",
      to: "g.b",
      label: "calls",
      author: "tutor",
    },
  );
  // A group id removes everything under it, even without an element of that id.
  const gone = normalizeChange(
    { ops: [{ op: "remove", ids: ["g"] }] },
    board,
    tutor,
  );
  assert.deepEqual(gone.problems, []);
  assert.deepEqual(applyChange(board, gone.change!, "tutor"), []);
  rejects(
    [
      {
        ...op,
        nodes: [
          { id: "a", label: "A", col: 0, row: 0 },
          { id: "b", label: "B", col: 0, row: 0 },
        ],
      },
    ],
    /ops\[0\]\.nodes\[1\] shares col 0 row 0/,
  );
  rejects(
    [{ ...op, edges: [{ from: "a", to: "nope" }] }],
    /ops\[0\]\.edges\[0\]\.to/,
  );
  rejects(
    [{ ...op, nodes: [{ id: "a", label: "A", col: 6, row: 0 }] }],
    /ops\[0\]\.nodes\[0\]\.col/,
  );
});

test("sceneAt replays records, skips a corrupt one, and honours the version", () => {
  const records: J[] = [
    { version: 0, source: "question", ops: [add(rect("a", { label: "Q" }))] },
    { version: 1, source: "tutor", messageId: "m1", ops: [add(rect("b"))] },
    { version: 2, source: "tutor", ops: [add(rect("a"))] }, // duplicate id
    { version: 3, source: "tutor", ops: "garbage" },
    null,
    {
      version: 4,
      source: "tutor",
      ops: [{ op: "update", id: "b", set: { x: 50 } }],
    },
  ];
  const full = sceneAt(records) as J[];
  assert.deepEqual(
    full.map((e) => [e.id, e.author]),
    [
      ["a", "question"],
      ["b", "tutor"],
    ],
  );
  assert.equal(full[1].x, 50);
  assert.equal((sceneAt(records, 1)[1] as J).x, 10);
  assert.equal(sceneAt(records, 0).length, 1);
  assert.deepEqual(sceneAt(records, -1), []);
  assert.deepEqual(sceneAt([]), []);
  assert.deepEqual(sceneAt(undefined as J), []);
});

test("normalizeDrawing forces the learner author and refuses base id collisions", () => {
  const base = scene(rect("box", { label: "Server" }));
  const good = normalizeDrawing(
    {
      base: 2,
      elements: [
        {
          id: "l-1",
          type: "rect",
          x: 1,
          y: 1,
          w: 10,
          h: 10,
          author: "tutor",
          step: 3,
        },
        { id: "l-2", type: "connector", from: "box", to: "l-1" },
      ],
    },
    base,
  );
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.drawing, {
    base: 2,
    elements: [
      { id: "l-1", type: "rect", x: 1, y: 1, w: 10, h: 10, author: "learner" },
      {
        id: "l-2",
        type: "connector",
        from: "box",
        to: "l-1",
        author: "learner",
      },
    ],
  });
  const clash = normalizeDrawing(
    {
      base: 0,
      elements: [{ id: "box", type: "rect", x: 1, y: 1, w: 10, h: 10 }],
    },
    base,
  );
  assert.equal(clash.drawing, undefined);
  assert.match(clash.problems[0], /elements\[0\]\.id "box" is already used/);
  const callout = normalizeDrawing(
    {
      base: 0,
      elements: [{ id: "n", type: "callout", target: "box", text: "x" }],
    },
    base,
  );
  assert.equal(callout.drawing, undefined);
  assert.match(callout.problems[0], /elements\[0\]\.type/);
  const dangling = normalizeDrawing(
    {
      base: -1,
      elements: [{ id: "c", type: "connector", from: "box", to: "ghost" }],
    },
    base,
  );
  assert.match(dangling.problems[0], /elements\[0\]\.to "ghost"/);
  assert.equal(
    normalizeDrawing({ base: 0, elements: [] }, base).drawing,
    undefined,
  );
  assert.equal(
    normalizeDrawing(
      { elements: [{ id: "x", type: "rect", x: 0, y: 0, w: 1, h: 1 }] },
      base,
    ).drawing,
    undefined,
  );
  const tooMany = normalizeDrawing(
    {
      base: 0,
      elements: Array.from({ length: 301 }, (_, i) => ({
        id: `l-${i}`,
        type: "rect",
        x: 0,
        y: 0,
        w: 1,
        h: 1,
      })),
    },
    [],
  );
  assert.match(tooMany.problems[0], /elements must hold 1-300/);
});

const learner = (el: J): J => ({ author: "learner", ...el });
const drawing = (...elements: J[]): J => ({
  base: 0,
  elements: elements.map(learner),
});

test("describeDrawing: inside, overlaps, near", () => {
  const base = scene(
    rect("a", { x: 0, y: 0, w: 100, h: 50, label: "A" }),
    rect("big", { x: 0, y: 200, w: 300, h: 200, label: "Big" }),
  );
  assert.equal(
    describeDrawing(
      drawing(rect("l-1", { x: 50, y: 250, w: 40, h: 40, stroke: "red" })),
      base,
    ),
    'rect l-1 box (50,250)-(90,290) stroke red; inside big "Big"',
  );
  assert.equal(
    describeDrawing(drawing(rect("l-1", { x: 80, y: 20, w: 60, h: 60 })), base),
    'rect l-1 box (80,20)-(140,80) stroke ink; overlaps a "A"',
  );
  assert.equal(
    describeDrawing(
      drawing({ id: "l-1", type: "text", x: 110, y: 70, text: "note" }),
      base,
    ),
    'text l-1 box (110,62)-(141,78) stroke ink text "note"; near a "A"',
  );
});

test("describeDrawing: encircles", () => {
  const base = scene(rect("db", { x: 200, y: 200, w: 60, h: 40, label: "DB" }));
  const ring = {
    id: "l-1",
    type: "path",
    d: "M 150 150 L 350 150 L 350 300 L 150 300 Z",
  };
  assert.equal(
    describeDrawing(drawing(ring), base),
    'path l-1 box (150,150)-(350,300) stroke ink; encircles db "DB"',
  );
  // Nearly closed counts; a straight stroke does not.
  const open = {
    id: "l-1",
    type: "path",
    d: "M 150 150 L 350 150 L 350 300 L 150 300 L 150 160",
  };
  assert.match(describeDrawing(drawing(open), base), /; encircles db "DB"$/);
  const stroke = { id: "l-1", type: "path", d: "M 150 150 L 350 300" };
  assert.doesNotMatch(describeDrawing(drawing(stroke), base), /encircles/);
});

test("describeDrawing: arrow from X to Y, nearest endpoint wins", () => {
  const base = scene(
    rect("cli", { x: 100, y: 100, w: 100, h: 60, label: "Client" }),
    rect("srv", { x: 400, y: 100, w: 120, h: 60, label: "Server" }),
  );
  assert.equal(
    describeDrawing(
      drawing({
        id: "l-1",
        type: "line",
        x1: 205,
        y1: 130,
        x2: 395,
        y2: 130,
        arrow: "end",
      }),
      base,
    ),
    'line l-1 box (205,130)-(395,130) stroke ink; arrow from cli "Client" to srv "Server"',
  );
  assert.equal(
    describeDrawing(
      drawing({
        id: "l-1",
        type: "line",
        x1: 395,
        y1: 130,
        x2: 205,
        y2: 130,
        arrow: "end",
      }),
      base,
    ),
    'line l-1 box (205,130)-(395,130) stroke ink; arrow from srv "Server" to cli "Client"',
  );
  assert.equal(
    describeDrawing(
      drawing({ id: "l-1", type: "line", x1: 205, y1: 130, x2: 395, y2: 130 }),
      base,
    ),
    'line l-1 box (205,130)-(395,130) stroke ink; line between cli "Client" and srv "Server"',
  );
  // Only one end reaches anything (the other is 200 units from every box).
  assert.match(
    describeDrawing(
      drawing({
        id: "l-1",
        type: "line",
        x1: 205,
        y1: 130,
        x2: 300,
        y2: 500,
        arrow: "end",
      }),
      base,
    ),
    /; arrow starts at cli "Client"$/,
  );
  // A connector between a board element and a learner element.
  const text = describeDrawing(
    drawing(rect("l-1", { x: 600, y: 300, w: 50, h: 50 }), {
      id: "l-2",
      type: "connector",
      from: "srv",
      to: "l-1",
    }),
    base,
  );
  assert.ok(
    text.split("\n")[1].endsWith('; connector from srv "Server" to l-1'),
    text,
  );
  assert.equal(describeDrawing(drawing(), base), "(empty drawing)");
  // Deterministic.
  assert.equal(
    describeDrawing(drawing(rect("l-1", { x: 80, y: 20, w: 60, h: 60 })), base),
    describeDrawing(drawing(rect("l-1", { x: 80, y: 20, w: 60, h: 60 })), base),
  );
});

test("describeBoard leaves out defaults and keeps what matters", () => {
  const board = scene(
    rect("a", {
      label: "A",
      strokeWidth: 1.5,
      stroke: "ink",
      dash: false,
      rx: 0,
    }),
    rect("b", { emphasis: "highlight", step: 2, stroke: "red", dash: true }),
    { id: "c", type: "connector", from: "a", to: "b", arrow: "end", curve: 0 },
    { id: "d", type: "line", x1: 0, y1: 0, x2: 1, y2: 1, arrow: "none" },
  );
  assert.deepEqual(describeBoard(board), [
    {
      id: "a",
      type: "rect",
      x: 10,
      y: 20,
      w: 100,
      h: 50,
      label: "A",
      author: "tutor",
    },
    {
      id: "b",
      type: "rect",
      x: 10,
      y: 20,
      w: 100,
      h: 50,
      emphasis: "highlight",
      step: 2,
      stroke: "red",
      dash: true,
      author: "tutor",
    },
    { id: "c", type: "connector", from: "a", to: "b", author: "tutor" },
    { id: "d", type: "line", x1: 0, y1: 0, x2: 1, y2: 1, author: "tutor" },
  ]);
});

test("path numbers must be finite and at most 100000 in size", () => {
  const path = (d: unknown) => add({ id: "p", type: "path", d });
  rejects([path("M 0 0 L 1e999 0 l -1e999 0")], /ops\[0\]\.elements\[0\]\.d .*1e999/); // prettier-ignore
  rejects([path("M 0 0 L 100001 0")], /ops\[0\]\.elements\[0\]\.d .*100001/);
  const ok = normalizeChange({ ops: [path("M 0 0 L 100000 0")] }, [], tutor);
  assert.deepEqual(ok.problems, []);
});

test("a sequence with a small width never makes a rect under 20", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const op = {
    op: "sequence",
    id: "s",
    w: 50,
    parties: ids.map((id) => ({ id, label: `Party ${id}` })),
    messages: [{ from: "a", to: "f" }],
  };
  const { change, problems } = normalizeChange({ ops: [op] }, [], tutor);
  assert.deepEqual(problems, []);
  const rects = applyChange([], change!, "tutor").filter(
    (e) => e.type === "rect",
  ) as J[];
  assert.ok(rects.length >= 6, `rects ${rects.length}`);
  for (const r of rects) {
    assert.ok(r.w >= 20, `${r.id} w ${r.w}`);
    assert.ok(r.h >= 20, `${r.id} h ${r.h}`);
  }
});

test("ids whose first segment is l-<digits> are reserved for the learner", () => {
  rejects([add(rect("l-2"))], /l-2.*reserved for the learner/);
  rejects([add(rect("l-12.x"))], /l-12\.x.*reserved for the learner/);
  rejects(
    [
      {
        op: "sequence",
        id: "l-3",
        parties: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
        messages: [{ from: "a", to: "b" }],
      },
    ],
    /l-3.*reserved for the learner/,
  );
  assert.deepEqual(normalizeChange({ ops: [add(rect("l-x"))] }, [], tutor).problems, []); // prettier-ignore
  assert.deepEqual(normalizeChange({ ops: [add(rect("x.l-2"))] }, [], tutor).problems, []); // prettier-ignore
  assert.match(BOARD_FORMAT, /l-.*reserved for the learner/);
});

test("text made only of zero-width or bidi characters is rejected", () => {
  rejects([add({ id: "t", type: "text", x: 1, y: 1, text: "\u200B" })], /ops\[0\]\.elements\[0\]\.text/); // prettier-ignore
  rejects([add({ id: "t", type: "text", x: 1, y: 1, text: "\uFEFF\u2060" })], /ops\[0\]\.elements\[0\]\.text/); // prettier-ignore
  const { change } = normalizeChange(
    { ops: [add({ id: "t", type: "text", x: 1, y: 1, text: "a\u200Bb" })] },
    [],
    tutor,
  );
  assert.equal((change as J).ops[0].elements[0].text, "ab");
});

// ---------------------------------------------------------------------------
// lintBoard
// ---------------------------------------------------------------------------

const txt = (id: string, x: number, y: number, text: string, extra: J = {}): J => ({ id, type: "text", x, y, text, ...extra }); // prettier-ignore

test("lintBoard flags text that crosses text, and names the later text to drop", () => {
  const found = lintBoard([
    txt("a", 100, 100, "cache hit"),
    txt("b", 110, 103, "miss"),
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].rule, "text-overlap");
  assert.deepEqual(found[0].drop, ["b"]);
  assert.match(
    found[0].message,
    /text "cache hit" \(a\) overlaps text "miss" \(b\) near \(110,/,
  );
});

test("lintBoard leaves a tight list and well spaced text alone", () => {
  assert.deepEqual(
    lintBoard([txt("a", 100, 100, "front"), txt("b", 100, 114, "next")]),
    [],
  ); // 14 apart: touching
  assert.deepEqual(
    lintBoard([txt("a", 100, 100, "front"), txt("b", 400, 100, "back")]),
    [],
  );
  assert.equal(
    lintBoard([txt("a", 100, 100, "front"), txt("b", 100, 107, "next")]).length,
    1,
  );
});

test("lintBoard flags text across a shape's label, never dropping the label", () => {
  const rectEl: J = {
    id: "r",
    type: "rect",
    x: 100,
    y: 100,
    w: 200,
    h: 60,
    label: "queue",
  };
  const found = lintBoard([rectEl, txt("t", 170, 135, "queue")]);
  assert.equal(found.length, 1);
  assert.match(found[0].message, /the label of rect r/);
  assert.deepEqual(found[0].drop, ["t"]);
  assert.deepEqual(lintBoard([rectEl, txt("t", 100, 200, "below")]), []);
});

test("lintBoard flags anything outside the 960x600 canvas", () => {
  assert.deepEqual(lintBoard([txt("a", 20, 20, "ok"), { id: "r", type: "rect", x: 0, y: 0, w: 960, h: 600 }]), []); // prettier-ignore
  const off = lintBoard([txt("a", 940, 100, "far too wide to fit"), { id: "r", type: "rect", x: 900, y: 580, w: 100, h: 40 }]); // prettier-ignore
  assert.deepEqual(
    off.map((p) => p.rule),
    ["off-canvas", "off-canvas"],
  );
  assert.deepEqual(off[0].drop, ["a"]);
  assert.deepEqual(off[1].drop, [], "a shape is never dropped");
  assert.match(off[1].message, /outside the 960x600 canvas/);
});

test("lintBoard flags a label too long for its shape", () => {
  const long = "a label that goes on and on and on and on and on";
  const found = lintBoard([
    { id: "r", type: "rect", x: 100, y: 100, w: 90, h: 30, label: long } as J,
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].rule, "label-overflow");
  assert.match(found[0].message, /needs \d+ lines but the shape holds 1/);
  assert.deepEqual(lintBoard([{ id: "r", type: "rect", x: 100, y: 100, w: 200, h: 60, label: "short" } as J]), []); // prettier-ignore
});

test("lintBoard reads macro output too", () => {
  const { change } = normalizeChange(
    {
      ops: [
        {
          op: "boxes",
          id: "g",
          nodes: [{ id: "a", label: "Load balancer in front", col: 0, row: 0 }],
          edges: [],
        },
      ],
    },
    [],
    tutor,
  );
  const found = lintBoard(applyChange([], change as J, "tutor"));
  assert.deepEqual(
    found.map((p) => p.rule),
    ["label-overflow"],
  );
});

test("changeWithout removes free text only, and never empties the figure", () => {
  const change: J = {
    ops: [
      {
        op: "add",
        elements: [rect("r"), txt("a", 1, 1, "x"), txt("b", 1, 1, "y")],
      },
    ],
  };
  const out: J = changeWithout(change, ["a", "r"]);
  assert.deepEqual(
    out.ops[0].elements.map((e: J) => e.id),
    ["r", "b"],
  );
  assert.equal(change.ops[0].elements.length, 3, "the input is not touched");
  const lone: J = { ops: [{ op: "add", elements: [txt("a", 1, 1, "x")] }] };
  assert.equal(changeWithout(lone, ["a"]), lone);
  const pointed: J = {
    ops: [
      {
        op: "add",
        elements: [
          txt("a", 1, 1, "x"),
          rect("r"),
          { id: "c", type: "connector", from: "a", to: "r" },
        ],
      },
    ],
  };
  assert.equal((changeWithout(pointed, ["a"]) as J).ops[0].elements.length, 3);
});
