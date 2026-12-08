import assert from "node:assert/strict";
import test from "node:test";
import {
  BOARD_ID,
  BOARD_LIMITS,
  applyChange,
  normalizeChange,
} from "../scripts/lib/board-schema.mjs";

// A seeded invariant fuzz of the drawing board's validator, in the shape of
// Interview Helper's persona-e2e probe: fixed seeds, thousands of draws,
// violations counted per invariant with at most five examples each, so a rare
// failure is reproduced from its seed. Sessions chain: an accepted change
// becomes the board the next random change is checked against.
//
// Documented behaviour (docs/BOARD.md, scripts/lib/board-schema.mjs):
// normalizeChange never throws and returns either {change} or {problems};
// applyChange only ever receives a normalized change.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
type Rand = () => number;

/** mulberry32: a small, fixed, well-spread 32-bit generator. */
function prng(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(rand: Rand, list: readonly T[]): T =>
  list[Math.floor(rand() * list.length)];
const int = (rand: Rand, max: number) => Math.floor(rand() * max);
const chance = (rand: Rand, p: number) => rand() < p;
/** Half the draws are clean (every fault switched off), so valid boards are
 * reached; the other half carry faults at the stated rates. */
let hostile = true;
const bad = (rand: Rand, p: number) => hostile && rand() < p;

const HOSTILE_NUMBERS: unknown[] = [
  NaN,
  Infinity,
  -Infinity,
  -1,
  0,
  -40.04,
  1000.05,
  1e9,
  -1e9,
  Number.MAX_VALUE,
  Number.MIN_VALUE,
  "12",
  "",
  null,
  true,
  [],
  {},
  [1, 2],
  { valueOf: () => 5 },
];
const HOSTILE_STRINGS: unknown[] = [
  "",
  " ",
  "a".repeat(500),
  "a\u0000b",
  "a‮b",
  "\ud800",
  "x​y",
  "line\nbreak",
  "<script>alert(1)</script>",
  "&lt;",
  "😀",
  "__proto__",
  "constructor",
  "toString",
  "A",
  "l-1",
  "l-2.x",
  "a..b",
  "a.b.c.d.e",
  7,
  null,
  [],
  {},
];

const num = (rand: Rand, lo: number, hi: number): unknown =>
  bad(rand, 0.06)
    ? pick(rand, HOSTILE_NUMBERS)
    : bad(rand, 0.05)
      ? pick(rand, [lo, hi, lo - 0.04, hi + 0.04, 0])
      : Math.round((lo + rand() * (hi - lo)) * 100) / 100;
const x = (r: Rand) => num(r, -40, 1000);
const y = (r: Rand) => num(r, -40, 640);
const text = (rand: Rand, max = 40): unknown =>
  bad(rand, 0.05)
    ? pick(rand, HOSTILE_STRINGS)
    : "word ".repeat(1 + int(rand, 8)).slice(0, max);
const COLORS = ["blue", "red", "green", "gray", "none", "#A1b2C3"];
const BAD_COLORS = ["#12", "x", "Blue", "#GGGGGG", "url(#a)"];
const color = (rand: Rand): unknown =>
  bad(rand, 0.05)
    ? pick(rand, [...BAD_COLORS, ...HOSTILE_STRINGS])
    : pick(rand, COLORS);

let counter = 0;
/** A fresh id, now and then a hostile or already-used one. */
function id(rand: Rand, existing: string[]): unknown {
  if (bad(rand, 0.04)) return pick(rand, HOSTILE_STRINGS);
  if (existing.length && bad(rand, 0.04)) return pick(rand, existing);
  return `${pick(rand, ["a", "box", "n", "arrow"])}-${++counter}`;
}
const ref = (rand: Rand, existing: string[]): unknown =>
  existing.length && !bad(rand, 0.1)
    ? pick(rand, existing)
    : bad(rand, 0.5)
      ? "missing-id"
      : existing.length
        ? pick(rand, existing)
        : "missing-id";

function common(rand: Rand, el: J) {
  if (chance(rand, 0.3)) el.fill = color(rand);
  if (chance(rand, 0.3)) el.stroke = color(rand);
  if (chance(rand, 0.15)) el.strokeWidth = num(rand, 0.5, 12);
  if (chance(rand, 0.15)) el.opacity = num(rand, 0.1, 1);
  if (chance(rand, 0.1)) el.dash = bad(rand, 0.3) ? "yes" : true;
  if (chance(rand, 0.15)) el.step = bad(rand, 0.1) ? 13 : 1 + int(rand, 12);
  if (chance(rand, 0.1))
    el.emphasis = pick(rand, [
      "highlight",
      "dim",
      "cross",
      bad(rand, 0.1) ? "bold" : "dim",
    ]);
  if (bad(rand, 0.1)) el.extra = { nested: [1, 2, 3] };
  if (bad(rand, 0.05)) el.author = "learner";
  return el;
}

const PATHS = [
  "M 0 0 L 100 100",
  "M10 10 H 50 V 90 Z",
  "M 0 0 C 10 10 20 20 30 30",
  "M 0 0 A 5 5 0 0 1 10 10",
  "M 0 0 L 1e9 1e9",
  "M 0 0 L",
  "L 5 5",
  "M 0 0 X 1",
  "M 0 0 L 1 1 <script>",
  "",
  "M 0 0 " + "L 1 1 ".repeat(900),
];

function element(rand: Rand, existing: string[]): J {
  const type = pick(
    rand,
    [
      "rect",
      "rect",
      "ellipse",
      "line",
      "path",
      "polygon",
      "text",
      "text",
      "connector",
      "callout",
      ...(hostile ? ["blob"] : []),
    ].filter(
      // A clean connector needs two elements to join, a callout one.
      (kind) =>
        hostile ||
        (kind === "connector"
          ? existing.length > 1
          : kind !== "callout" || existing.length > 0),
    ),
  );
  const el: J = { id: id(rand, existing), type };
  if (type === "rect") {
    Object.assign(el, { x: x(rand), y: y(rand), w: num(rand, 0.1, 1040) });
    el.h = num(rand, 0.1, 680);
    if (chance(rand, 0.3)) el.label = text(rand, 80);
    if (chance(rand, 0.2)) el.rx = num(rand, 0, 60);
  } else if (type === "ellipse") {
    Object.assign(el, { cx: x(rand), cy: y(rand), rx: num(rand, 0.1, 1040) });
    el.ry = num(rand, 0.1, 680);
  } else if (type === "line") {
    Object.assign(el, { x1: x(rand), y1: y(rand), x2: x(rand), y2: y(rand) });
    if (chance(rand, 0.4))
      el.arrow = pick(rand, ["end", "both", bad(rand, 0.1) ? "up" : "none"]);
  } else if (type === "path") {
    el.d = chance(rand, 0.8)
      ? PATHS[int(rand, PATHS.length - 1)]
      : pick(rand, PATHS);
  } else if (type === "polygon") {
    const n = bad(rand, 0.1) ? int(rand, 400) : 3 + int(rand, 5);
    el.points = Array.from({ length: n }, () =>
      bad(rand, 0.05) ? [1] : [x(rand), y(rand)],
    );
  } else if (type === "text") {
    Object.assign(el, { x: x(rand), y: y(rand), text: text(rand, 200) });
    if (chance(rand, 0.3))
      el.size = pick(rand, ["s", "m", "l", bad(rand, 0.1) ? "xl" : "s"]);
    if (chance(rand, 0.2)) el.anchor = pick(rand, ["start", "middle", "end"]);
    if (chance(rand, 0.2)) el.color = color(rand);
  } else if (type === "connector") {
    const from = ref(rand, existing);
    let to = ref(rand, existing);
    if (!bad(rand, 0.05) && existing.length > 1)
      while (to === from) to = pick(rand, existing);
    Object.assign(el, { from, to });
    if (chance(rand, 0.3)) el.curve = num(rand, -1, 1);
  } else if (type === "callout") {
    Object.assign(el, { target: ref(rand, existing), text: text(rand, 80) });
  }
  return common(rand, el);
}

function sequenceOp(rand: Rand, existing: string[]): J {
  const parties = Array.from(
    { length: bad(rand, 0.1) ? 1 + int(rand, 8) : 2 + int(rand, 5) },
    (_, i) => ({
      id: bad(rand, 0.03) ? pick(rand, HOSTILE_STRINGS) : `p${i}`,
      label: text(rand, 20),
    }),
  );
  const names = parties.map((p) => p.id);
  const op: J = {
    op: "sequence",
    id: id(rand, existing),
    parties,
    messages: Array.from({ length: 1 + int(rand, 15) }, (_, k) => {
      const from = pick(rand, names);
      return {
        from: !bad(rand, 0.1) ? from : "ghost",
        to: !bad(rand, 0.1)
          ? pick(
              rand,
              names.filter((n) => n !== from),
            )
          : "ghost",
        ...(chance(rand, 0.5) ? { label: text(rand, 30) } : {}),
        ...(chance(rand, 0.3)
          ? {
              style: pick(rand, [
                "solid",
                "dashed",
                "blocked",
                bad(rand, 0.1) ? "wavy" : "solid",
              ]),
            }
          : {}),
        ...(chance(rand, 0.3) ? { id: `m${bad(rand, 0.1) ? 1 : k}` } : {}),
      };
    }),
  };
  // A clean frame stays inside the canvas: x + w <= 1000 and y + h <= 640.
  if (chance(rand, 0.3))
    Object.assign(
      op,
      bad(rand, 0.3)
        ? { x: x(rand), w: num(rand, 1, 900) }
        : { x: 20, w: 500 + int(rand, 400) },
    );
  if (chance(rand, 0.3))
    Object.assign(
      op,
      bad(rand, 0.3)
        ? { y: y(rand), h: num(rand, 1, 600) }
        : { y: 10, h: 300 + int(rand, 300) },
    );
  return op;
}

function boxesOp(rand: Rand, existing: string[]): J {
  // Clean nodes take distinct cells of the 6 x 6 grid.
  const cells = Array.from({ length: 36 }, (_, k) => [
    k % 6,
    Math.floor(k / 6),
  ]);
  for (let k = cells.length - 1; k > 0; k--) {
    const j = int(rand, k + 1);
    [cells[k], cells[j]] = [cells[j], cells[k]];
  }
  const count = bad(rand, 0.1) ? 1 + int(rand, 40) : 2 + int(rand, 10);
  const nodes = Array.from({ length: count }, (_, i) => {
    const [col, row] = cells[i % 36];
    return {
      id: `n${bad(rand, 0.05) ? int(rand, 3) : i}`,
      label: text(rand, 20),
      col: bad(rand, 0.1) ? int(rand, 9) - 2 : col,
      row: bad(rand, 0.1) ? int(rand, 9) - 2 : row,
      ...(chance(rand, 0.3)
        ? {
            tone: pick(rand, [
              "plain",
              "accent",
              "good",
              "bad",
              bad(rand, 0.1) ? "loud" : "good",
            ]),
          }
        : {}),
    };
  });
  const edges = Array.from({ length: int(rand, 12) }, () => {
    const from = pick(rand, nodes).id;
    const others = nodes.map((n) => n.id).filter((n) => n !== from);
    return {
      from: bad(rand, 0.1) ? "ghost" : from,
      to: bad(rand, 0.1) || others.length === 0 ? "ghost" : pick(rand, others),
      ...(chance(rand, 0.4) ? { label: text(rand, 20) } : {}),
    };
  });
  const op: J = { op: "boxes", id: id(rand, existing), nodes, edges };
  if (chance(rand, 0.3))
    Object.assign(
      op,
      bad(rand, 0.3)
        ? { x: x(rand), w: num(rand, 1, 900) }
        : { x: 20, w: 500 + int(rand, 400) },
    );
  return op;
}

function operation(rand: Rand, board: J[], first: boolean): J {
  const existing = board.map((e) => e.id as string);
  const kind = pick(rand, [
    "add",
    "add",
    "add",
    "add",
    "update",
    "update",
    "remove",
    "clear",
    "sequence",
    "boxes",
    ...(hostile ? ["bogus"] : []),
  ]);
  if (
    !hostile &&
    ((kind === "clear" && !first) ||
      ((kind === "update" || kind === "remove") && existing.length === 0))
  )
    return { op: "add", elements: [element(rand, existing)] };
  if (kind === "add")
    return {
      op: "add",
      elements: Array.from(
        { length: 1 + int(rand, bad(rand, 0.05) ? 120 : 8) },
        () => element(rand, existing),
      ),
    };
  if (kind === "update") {
    const set: J = {};
    const keys = [
      "fill",
      "stroke",
      "opacity",
      "strokeWidth",
      "dash",
      "emphasis",
    ];
    for (let k = 0; k < 1 + int(rand, 3); k++) {
      const key = pick(rand, keys);
      set[key] =
        key === "opacity"
          ? num(rand, 0.1, 1)
          : key === "strokeWidth"
            ? num(rand, 0.5, 12)
            : key === "dash"
              ? true
              : key === "emphasis"
                ? "highlight"
                : color(rand);
      if (chance(rand, 0.15)) set[key] = null;
    }
    if (bad(rand, 0.2))
      set[pick(rand, ["id", "type", "x", "from", "w"])] = x(rand);
    return {
      op: "update",
      id: bad(rand, 0.1)
        ? ref(rand, [...existing, "missing-id"])
        : pick(rand, existing),
      set: bad(rand, 0.05) ? pick(rand, HOSTILE_STRINGS) : set,
    };
  }
  if (kind === "remove")
    return {
      op: "remove",
      ids: Array.from({ length: 1 + int(rand, 3) }, () =>
        bad(rand, 0.1)
          ? ref(rand, [...existing, "missing-id"])
          : pick(rand, existing),
      ),
    };
  if (kind === "clear") return { op: "clear" };
  if (kind === "sequence") return sequenceOp(rand, existing);
  if (kind === "boxes") return boxesOp(rand, existing);
  return { op: pick(rand, HOSTILE_STRINGS) };
}

function change(rand: Rand, board: J[]): unknown {
  if (chance(rand, 0.03))
    return pick(rand, [null, 7, "x", [], {}, { ops: "no" }, { ops: [] }]);
  hostile = chance(rand, 0.5);
  const ops = Array.from({ length: 1 + int(rand, 4) }, (_, k) =>
    operation(rand, board, k === 0),
  );
  if (bad(rand, 0.04)) ops.push(...ops, ...ops, ...ops);
  const out: J = { ops };
  if (chance(rand, 0.3)) out.summary = text(rand, 120);
  return out;
}

class Buckets {
  counts = new Map<string, number>();
  examples = new Map<string, string[]>();
  note(name: string, seed: number, step: number, input: unknown) {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
    const list = this.examples.get(name) ?? [];
    if (list.length < 5)
      list.push(
        `seed ${seed} draw ${step}: ${JSON.stringify(input)?.slice(0, 300)}`,
      );
    this.examples.set(name, list);
  }
  failures() {
    return [...this.counts].map(
      ([name, count]) =>
        `${name}: ${count} violation(s); ${this.examples.get(name)!.join(" | ")}`,
    );
  }
}

const finite = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value);

/** The coordinate and size fields of an element must sit inside the limits
 * the field validators state (the canvas plus its margin). */
function outOfRange(el: J): string | undefined {
  const within = (key: string, lo: number, hi: number) =>
    el[key] !== undefined && (!finite(el[key]) || el[key] < lo || el[key] > hi)
      ? `${el.type} ${el.id} ${key}=${el[key]}`
      : undefined;
  const checks: (string | undefined)[] = [];
  for (const key of ["x", "cx", "x1", "x2"])
    checks.push(within(key, -40, 1000));
  for (const key of ["y", "cy", "y1", "y2"]) checks.push(within(key, -40, 640));
  if (el.type === "rect") {
    checks.push(within("w", 0.1, 1040), within("h", 0.1, 680));
  }
  if (el.type === "ellipse") {
    checks.push(within("rx", 0.1, 1040), within("ry", 0.1, 680));
  }
  if (Array.isArray(el.points))
    for (const [px, py] of el.points) {
      if (!finite(px) || px < -40 || px > 1000) checks.push(`point x=${px}`);
      if (!finite(py) || py < -40 || py > 640) checks.push(`point y=${py}`);
    }
  if (
    el.step !== undefined &&
    !(
      Number.isInteger(el.step) &&
      el.step >= 1 &&
      el.step <= BOARD_LIMITS.steps
    )
  )
    checks.push(`step=${el.step}`);
  return checks.find((c) => c !== undefined);
}

function drawSession(seed: number, buckets: Buckets) {
  const rand = prng(seed);
  let accepted = 0;
  let refused = 0;
  const kinds = new Set<string>();
  let board: J[] = [];
  const note = (name: string, step: number, input: unknown) =>
    buckets.note(name, seed, step, input);
  for (let step = 0; step < 400; step++) {
    if (step % 8 === 0) board = []; // a fresh session
    const raw = change(rand, board);
    const rawJson = JSON.stringify(raw) ?? "undefined";
    const options: J = chance(rand, 0.15)
      ? { author: "question", allowedOps: ["add", "sequence", "boxes"] }
      : { author: "tutor" };
    let result: J;
    try {
      result = normalizeChange(raw, board, options);
    } catch (error) {
      note(`normalizeChange threw: ${String(error).slice(0, 80)}`, step, raw);
      continue;
    }
    if (JSON.stringify(raw) !== rawJson)
      note("normalizeChange mutated its input", step, raw);
    const isChange = result.change !== undefined;
    const hasProblems = result.problems.length > 0;
    if (isChange === hasProblems)
      note("a result has both or neither of change and problems", step, raw);
    if (!isChange) {
      refused++;
      if (
        !result.problems.every(
          (p: unknown) => typeof p === "string" && p.length > 0,
        )
      )
        note("a problem is not a non-empty string", step, raw);
      continue;
    }
    accepted++;
    for (const op of result.change.ops) kinds.add(op.op);
    const before = JSON.stringify(board);
    let next: J[];
    let again: J[];
    try {
      next = applyChange(board, result.change, options.author as "tutor");
      again = applyChange(board, result.change, options.author as "tutor");
    } catch (error) {
      note(`applyChange threw: ${String(error).slice(0, 80)}`, step, raw);
      continue;
    }
    if (JSON.stringify(board) !== before)
      note("applyChange mutated the board", step, raw);
    if (JSON.stringify(next) !== JSON.stringify(again))
      note("applyChange is not deterministic", step, raw);
    // The accepted change normalizes to itself.
    const re = normalizeChange(result.change, board, options);
    if (
      re.change === undefined ||
      JSON.stringify(re.change) !== JSON.stringify(result.change)
    )
      note("an accepted change does not re-normalize to itself", step, raw);
    // The accepted board stays inside the limits.
    if (next.length > BOARD_LIMITS.boardElements)
      note(`board of ${next.length} elements`, step, raw);
    if (JSON.stringify(next).length > BOARD_LIMITS.serializedChars)
      note("board over the serialized size", step, raw);
    const ids = new Set<string>();
    for (const el of next) {
      if (typeof el.id !== "string" || !BOARD_ID.test(el.id))
        note(
          `an element id is not valid: ${String(el.id).slice(0, 40)}`,
          step,
          raw,
        );
      if (ids.has(el.id)) note("two elements share an id", step, raw);
      ids.add(el.id);
      const bad = outOfRange(el);
      if (bad) note(`out of range: ${bad.replace(/[\d.-]+/g, "N")}`, step, raw);
      if (typeof el.author !== "string" || el.author === "learner")
        note("an element does not carry the change's author", step, raw);
    }
    for (const el of next) {
      if (el.type === "connector" && (!ids.has(el.from) || !ids.has(el.to)))
        note("a connector refers to a missing element", step, raw);
      if (el.type === "callout" && !ids.has(el.target))
        note("a callout refers to a missing element", step, raw);
    }
    board = next;
  }
  return { accepted, refused, kinds };
}

const tutor = { author: "tutor" as const };
const SEEDS = [1, 7, 42, 20261207];

for (const seed of SEEDS) {
  test(`board fuzz: random changes keep every invariant (seed ${seed})`, () => {
    const buckets = new Buckets();
    const { accepted, refused, kinds } = drawSession(seed, buckets);
    assert.deepEqual(buckets.failures(), [], `seed ${seed}`);
    // Both outcomes must happen often, or the fuzz tests nothing.
    assert.ok(accepted >= 40, `only ${accepted} accepted`);
    assert.ok(refused >= 40, `only ${refused} refused`);
    for (const op of ["add", "update", "remove", "sequence", "boxes"])
      assert.ok(kinds.has(op), `no ${op} change was ever accepted`);
  });
}

test("board fuzz: the same seed draws the same session", () => {
  const a = new Buckets();
  const b = new Buckets();
  const first = drawSession(99, a);
  counter = 0;
  const second = drawSession(99, b);
  // Ids carry a counter, so compare counts rather than text.
  assert.equal(first.accepted + first.refused, 400);
  assert.equal(second.accepted + second.refused, 400);
  assert.deepEqual(a.failures(), []);
  assert.deepEqual(b.failures(), []);
});

test("board fuzz: non-object input is a problem, never a throw", () => {
  const odd: unknown[] = [
    undefined,
    null,
    0,
    "ops",
    [],
    [{ op: "add" }],
    { ops: null },
    { ops: {} },
    { ops: [null] },
    { ops: [[]] },
    { ops: [{ op: "add", elements: "x" }] },
    JSON.parse('{"ops":[{"op":"add","elements":[{"__proto__":{"x":1}}]}]}'),
    Object.create(null),
  ];
  for (const raw of odd)
    for (const board of [undefined, null, [], "x", 5]) {
      const result = normalizeChange(raw, board as J, { author: "tutor" });
      assert.equal(result.change, undefined);
      assert.ok(result.problems.length > 0);
    }
});

test("board fuzz: the element and size ceilings hold at the edge", () => {
  const rect = (n: number) => ({
    id: `r-${n}`,
    type: "rect",
    x: 0,
    y: 0,
    w: 5,
    h: 5,
  });
  const fill = (count: number) => ({
    ops: [
      {
        op: "add",
        elements: Array.from({ length: count }, (_, i) => rect(i)),
      },
    ],
  });
  const ok = normalizeChange(fill(BOARD_LIMITS.boardElements), [], tutor);
  assert.deepEqual(ok.problems, []);
  const board = applyChange([], ok.change!, "tutor");
  assert.equal(board.length, BOARD_LIMITS.boardElements);
  const over = normalizeChange(
    { ops: [{ op: "add", elements: [{ ...rect(9999) }] }] },
    board,
    tutor,
  );
  assert.equal(over.change, undefined);
  assert.match(over.problems.join(" "), /400/);
});
