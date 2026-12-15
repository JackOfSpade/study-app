import assert from "node:assert/strict";
import test from "node:test";
import {
  CLASS_PLAN_FORMAT,
  CLASS_PLAN_INVALID,
  CLASS_PLAN_LIMITS,
  CLASS_PLAN_VERSION,
  MADE_EXHIBIT_FORMAT,
  MADE_EXHIBIT_ID,
  MADE_EXHIBIT_LIMITS,
  dropExhibits,
  exhibitDigest,
  exhibitLeaks,
  exhibitParts,
  exhibitReady,
  lintClassPlan,
  LECTURE_SIZE_SLACK,
  lintExhibit,
  lintLectureSize,
  madeBlockFilled,
  normalizeClassPlan,
  normalizeExhibit,
  planBlocks,
  planForTutor,
} from "../scripts/lib/class-plan-schema.mjs";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">' +
  '<defs><marker id="tip" viewBox="0 0 4 4"><path d="M0 0L4 2L0 4Z"/></marker></defs>' +
  '<g id="front"><rect x="10" y="10" width="40" height="20"/><text x="12" y="24">front of the line</text></g>' +
  '<rect id="back" x="120" y="10" width="40" height="20"/>' +
  "</svg>";

const board = () => ({
  kind: "board",
  alt: "A queue with a front and a back.",
  change: {
    ops: [
      {
        op: "add",
        elements: [
          {
            id: "front",
            type: "rect",
            x: 100,
            y: 200,
            w: 160,
            h: 80,
            label: "front",
          },
          {
            id: "back",
            type: "rect",
            x: 600,
            y: 200,
            w: 160,
            h: 80,
            label: "back",
          },
          { id: "flow", type: "connector", from: "back", to: "front" },
        ],
      },
    ],
  },
});

/** A whole, valid plan. Every test changes one thing in a fresh copy. */
const plan = () => ({
  v: 1,
  title: "How a queue works",
  summary: "First in, first out.",
  minutes: 8,
  methods: ["worked-example", "predict-trace"],
  points: [
    {
      id: "p1",
      goal: "Say what order a queue gives items back in.",
      facts: [
        "A queue returns items in the order they were added.",
        "Adding happens at the back and removing at the front.",
      ],
      misconceptions: [
        "That the newest item comes out first. That is a stack; a queue gives back the oldest.",
      ],
      exhibits: ["x1"],
    },
    {
      id: "p2",
      goal: "Trace enqueue and dequeue calls by hand.",
      facts: ["Dequeue removes and returns the item at the front."],
      example:
        "Enqueue 3, enqueue 7, dequeue returns 3 and leaves 7 at the front.",
      exhibits: ["x2", "x3"],
      check: "c1",
    },
    {
      id: "p3",
      goal: "State the cost of each operation.",
      facts: ["With a deque both operations take constant time."],
      exhibits: ["x4"],
      check: "c2",
    },
  ],
  exhibits: [
    { id: "x1", title: "A queue", block: board() },
    {
      id: "x2",
      block: {
        kind: "code",
        language: "python",
        code: "q = deque()\nq.append(3)\n\nq.popleft()",
      },
    },
    {
      id: "x3",
      title: "Trace",
      block: {
        kind: "steps",
        alt: "The queue after each call.",
        code: "q.append(3)\nq.append(7)",
        frames: [
          { caption: "After the first append", line: 1, cells: ["3"] },
          { caption: "After the second append", line: 2, cells: ["3", "7"] },
        ],
      },
    },
    {
      id: "x4",
      block: {
        kind: "table",
        columns: ["Operation", "Cost"],
        rows: [
          ["append", "constant"],
          ["popleft", "constant"],
        ],
      },
    },
  ],
  checks: [
    {
      id: "c1",
      kind: "short",
      prompt: "After enqueue 3, enqueue 7, dequeue: what is at the front?",
      answer: "ANSWER-KEY-ONE: seven is at the front, because 3 left first.",
    },
    {
      id: "c2",
      kind: "choice",
      prompt: "What does popleft cost on a deque?",
      options: [
        { id: "a", text: "Constant time" },
        { id: "b", text: "Time that grows with the length" },
      ],
      correctId: "a",
      answer: "ANSWER-KEY-TWO: constant, since nothing is shifted.",
    },
  ],
});

/** A fresh plan with `change` applied. */
const plan_ = (change) => {
  const raw = plan();
  change(raw);
  return raw;
};

/** The error normalizeClassPlan throws for `raw`. */
function failure(raw, options) {
  try {
    normalizeClassPlan(raw, options);
  } catch (error) {
    return error;
  }
  return assert.fail("the plan was accepted");
}
/** Asserts the plan is refused with a coded error whose message matches. */
function refused(change, pattern, options) {
  const raw = plan();
  change(raw);
  const error = failure(raw, options);
  assert.equal(error.code, CLASS_PLAN_INVALID);
  assert.ok(Array.isArray(error.problems) && error.problems.length > 0);
  assert.match(error.message, pattern);
  return error;
}

test("a valid plan is accepted and round-trips unchanged", () => {
  const { plan: made, dropped } = normalizeClassPlan(plan(), {
    topic: "PY:T05",
  });
  assert.deepEqual(dropped, []);
  assert.equal(made.v, CLASS_PLAN_VERSION);
  assert.deepEqual(
    made.points.map((p) => p.id),
    ["p1", "p2", "p3"],
  );
  assert.equal(made.points[2].misconceptions, undefined);
  const again = normalizeClassPlan(JSON.parse(JSON.stringify(made)));
  assert.deepEqual(again.plan, made);
  assert.deepEqual(lintClassPlan(made), []);
});

test("unknown keys never survive, and a slide-only key is not carried", () => {
  const raw = plan();
  raw.exhibits[1].block.builds = true;
  raw.exhibits[1].block.onclick = "x";
  raw.checks[0].hint = "extra";
  const { plan: made } = normalizeClassPlan(raw);
  assert.deepEqual(Object.keys(made.exhibits[1].block), [
    "kind",
    "language",
    "code",
  ]);
  assert.equal("hint" in made.checks[0], false);
});

test("the top level is checked", () => {
  assert.equal(failure("no").code, CLASS_PLAN_INVALID);
  assert.match(failure([]).message, /must be a JSON object/);
  refused((p) => (p.v = 2), /v must be 1/);
  refused((p) => (p.title = "ab"), /title/);
  refused((p) => (p.summary = "x".repeat(301)), /summary/);
  refused((p) => (p.minutes = 2), /minutes must be an integer 3-35/);
  refused((p) => (p.minutes = 36), /minutes must be an integer 3-35/);
  refused((p) => (p.minutes = 30.5), /minutes must be an integer 3-35/);
  refused((p) => (p.methods = []), /methods must be a list of 1-6/);
  refused((p) => (p.methods = ["lecture"]), /methods must each be one of/);
  refused((p) => (p.script = "Hello"), /unknown top-level key "script"/);
  refused((p) => (p.mastery = 1), /must not contain "mastery"/);
});

test("a lecture says its number, whether it is the topic's last, and what is left", () => {
  // Lecture 1 of several, about 30 minutes, with what the next ones teach.
  const first = plan();
  Object.assign(first, {
    minutes: 30,
    part: 1,
    lastPart: false,
    later: ["Circular buffers", "Queues in breadth-first search"],
  });
  const { plan: made } = normalizeClassPlan(first, { topic: "PY:T05" });
  assert.equal(made.minutes, 30);
  assert.equal(made.part, 1);
  assert.equal(made.lastPart, false);
  assert.deepEqual(made.later, first.later);
  assert.deepEqual(Object.keys(made).slice(0, 7), [
    "v",
    "title",
    "summary",
    "minutes",
    "part",
    "lastPart",
    "later",
  ]);
  assert.deepEqual(normalizeClassPlan(structuredClone(made)).plan, made);
  // The topic's last lecture leaves nothing for later and may be short.
  const last = plan();
  Object.assign(last, { minutes: 12, part: 3, lastPart: true });
  const lastMade = normalizeClassPlan(last).plan;
  assert.equal(lastMade.lastPart, true);
  assert.equal("later" in lastMade, false);
  assert.equal(normalizeClassPlan({ ...plan(), minutes: 35 }).plan.minutes, 35);
  // Absent fields stay absent (null reads as absent, as elsewhere).
  const bare = normalizeClassPlan({
    ...plan(),
    part: null,
    lastPart: null,
  }).plan;
  for (const key of ["part", "lastPart", "later"])
    assert.equal(key in bare, false, key);
});

test("lecture fields are checked", () => {
  for (const part of [0, 21, 2.5, "2", true])
    refused((p) => (p.part = part), /part must be an integer 1-20/);
  for (const value of ["false", 0, 1, []])
    refused((p) => (p.lastPart = value), /lastPart must be true or false/);
  // A broken lastPart is one fault, not also one about later.
  const one = refused(
    (p) => Object.assign(p, { lastPart: "no", later: ["More"] }),
    /lastPart must be true or false/,
  );
  assert.equal(one.problems.length, 1);
  // later is required exactly when lastPart is false.
  refused(
    (p) => (p.lastPart = false),
    /later is required when lastPart is false/,
  );
  refused(
    (p) => Object.assign(p, { lastPart: true, later: ["More"] }),
    /later is written only when lastPart is false/,
  );
  refused(
    (p) => (p.later = ["More"]),
    /later is written only when lastPart is false/,
  );
  const more = (later) => (p) => Object.assign(p, { lastPart: false, later });
  refused(more([]), /later must hold 1-8 items/);
  refused(more(Array(9).fill("More")), /later must hold 1-8 items/);
  refused(more("More"), /later must be an array/);
  refused(more(["x".repeat(201)]), /later item/);
  refused(more([""]), /later item/);
  refused(more([7]), /later item/);
  assert.equal(
    normalizeClassPlan(plan_(more(["x".repeat(200)]))).plan.later[0].length,
    200,
  );
  // The forbidden keys are unchanged: a lecture never records completion.
  refused((p) => (p.complete = true), /must not contain "complete"/);
  refused((p) => (p.resolved = true), /must not contain "resolved"/);
});

test("a plan stored before lectures existed still reads, as its topic's last lecture", () => {
  // The shape every stored class has: no lecture fields, minutes up to 25.
  const stored = { ...plan(), minutes: 25 };
  const { plan: made } = normalizeClassPlan(stored, { stored: true });
  assert.equal(made.minutes, 25);
  for (const key of ["part", "lastPart", "later"])
    assert.equal(key in made, false, key);
  // A plan with no lastPart is its topic's last (src/live-series.ts).
  assert.notEqual(made.lastPart, false);
  // The figure pass may have dropped every exhibit; it still reads.
  const none = dropExhibits(
    made,
    made.exhibits.map((e) => e.id),
  );
  assert.deepEqual(normalizeClassPlan(none, { stored: true }).plan, none);
});

test("points are checked", () => {
  refused((p) => (p.points = p.points.slice(0, 2)), /points must hold 3-12/);
  refused(
    (p) =>
      (p.points = Array.from({ length: 13 }, (_, i) => ({
        ...p.points[0],
        id: `p${i + 1}`,
      }))),
    /points must hold 3-12 items \(it has 13\)/,
  );
  refused((p) => (p.points[1].id = "intro"), /points\[1\] id must be "p"/);
  refused((p) => (p.points[1].id = "p1"), /the id p1 is used twice/);
  refused((p) => (p.points[0].goal = ""), /point p1 goal/);
  refused((p) => (p.points[0].facts = []), /point p1 facts must hold 1-8/);
  refused(
    (p) => (p.points[0].facts = Array(9).fill("A fact.")),
    /point p1 facts must hold 1-8/,
  );
  refused((p) => (p.points[0].facts = [7]), /point p1 fact/);
  refused((p) => (p.points[1].example = "x".repeat(1501)), /point p2 example/);
  refused(
    (p) => (p.points[0].misconceptions = Array(5).fill("Wrong idea.")),
    /point p1 misconceptions must hold 0-4/,
  );
  refused(
    (p) => (p.points[0].script = "Welcome to the class."),
    /point p1 has an unknown key "script"/,
  );
  refused((p) => (p.points[0].exhibits = "x1"), /point p1 exhibits must be/);
});

test("exhibits are checked as a slide's blocks are", () => {
  refused((p) => (p.exhibits = []), /exhibits must hold 1-16/);
  refused((p) => (p.exhibits[0].id = "queue"), /exhibits\[0\] id must be "x"/);
  refused((p) => (p.exhibits[1].id = "x1"), /the id x1 is used twice/);
  refused((p) => (p.exhibits[0].title = "t".repeat(81)), /exhibit x1 title/);
  refused((p) => (p.exhibits[0].note = "n"), /exhibit x1 has an unknown key/);
  refused((p) => delete p.exhibits[1].block, /exhibit x2 \(no block\)/);
  refused(
    (p) => (p.exhibits[1].block = { kind: "predict", prompt: "?" }),
    /exhibit x2 \(predict\): the block kind must be one of prose, callout/,
  );
  refused(
    (p) => (p.exhibits[1].block.language = "cobol"),
    /exhibit x2 \(code\): code language/,
  );
  refused(
    (p) => (p.exhibits[3].block.rows[0] = ["only one cell"]),
    /exhibit x4 \(table\)/,
  );
  refused(
    (p) =>
      (p.exhibits[1].block = {
        kind: "prose",
        text: "This sentence is far too long to be a label on screen, and so it must be refused here.",
      }),
    /exhibit x2 \(prose\): a prose exhibit is a label of at most 80/,
  );
  refused(
    (p) =>
      (p.exhibits[0].block.change.ops[0] = {
        op: "remove",
        ids: ["front"],
      }),
    /exhibit x1 \(board\): board change/,
  );
  refused(
    (p) =>
      (p.exhibits[1].block = {
        kind: "svg",
        alt: "A curve.",
        shows: "A curve.",
        svg: "<svg onload=\"x()\" viewBox='0 0 1 1'></svg>",
      }),
    /exhibit x2 \(svg\): svg figure is not plain/,
  );
});

test("svg and photo exhibits are accepted as briefs, at most two photos", () => {
  const photo = (n) => ({
    id: `x${n}`,
    block: {
      kind: "photo",
      alt: "A line of people at a counter.",
      search: "people waiting line",
      shows: "People standing in a single line.",
    },
  });
  const raw = plan();
  raw.exhibits.push(
    {
      id: "x5",
      block: { kind: "svg", alt: "A curve.", shows: "Cost against length." },
    },
    photo(6),
    photo(7),
  );
  raw.points[0].exhibits.push("x5", "x6", "x7");
  const { plan: made } = normalizeClassPlan(raw);
  assert.equal(made.exhibits[4].block.svg, undefined);
  assert.equal(made.exhibits[5].block.picture, undefined);
  assert.equal(exhibitReady(made.exhibits[4]), false);
  assert.equal(exhibitReady(made.exhibits[5]), false);
  assert.equal(exhibitReady(made.exhibits[0]), true);

  raw.exhibits.push(photo(8));
  raw.points[1].exhibits.push("x8");
  assert.match(failure(raw).message, /3 photo exhibits; at most 2/);
});

test("checks are checked", () => {
  refused((p) => {
    p.checks = [p.checks[0]];
    delete p.points[2].check;
  }, /checks must hold 2-5 items \(it has 1\)/);
  refused((p) => (p.checks[0].id = "check"), /checks\[0\] id must be "c"/);
  refused((p) => (p.checks[1].id = "c1"), /the id c1 is used twice/);
  refused((p) => (p.checks[0].kind = "essay"), /check c1 check kind must be/);
  refused((p) => delete p.checks[0].answer, /check c1 answer/);
  refused((p) => (p.checks[1].correctId = "z"), /check c2 correctId/);
  refused((p) => (p.checks[1].options.length = 1), /check c2 options/);
});

test("ids must exist and be used the right number of times", () => {
  refused(
    (p) => p.points[0].exhibits.push("x9"),
    /point p1 names the exhibit x9, which is not in exhibits/,
  );
  refused(
    (p) => p.points[0].exhibits.push("x1"),
    /point p1 names the exhibit x1 twice/,
  );
  refused(
    (p) => (p.points[0].check = "c9"),
    /point p1 names the check c9, which is not in checks/,
  );
  refused(
    (p) => delete p.points[2].check,
    /check c2 is not named by any point/,
  );
  refused(
    (p) => (p.points[0].check = "c1"),
    /check c1 is named by p1 and p2: exactly one point/,
  );
  refused(
    (p) => (p.points[2].exhibits = []),
    /exhibit x4 is not named by any point/,
  );
});

test("detours name another topic and a point of the plan", () => {
  const raw = plan();
  raw.detours = [{ topic: "PY:T02", skill: "Indexing a list", point: "p1" }];
  assert.deepEqual(
    normalizeClassPlan(raw, { topic: "PY:T05" }).plan.detours,
    raw.detours,
  );
  refused(
    (p) => (p.detours = [{ topic: "PY:T05", skill: "Lists", point: "p1" }]),
    /detours names PY:T05, the class's own topic/,
    { topic: "PY:T05" },
  );
  refused(
    (p) => (p.detours = [{ topic: "lists", skill: "Lists", point: "p1" }]),
    /detours\[0\]\.topic must be a topic key/,
  );
  refused(
    (p) => (p.detours = [{ topic: "PY:T02", skill: "Lists", point: "p9" }]),
    /detours\[0\]\.point must be the id of the point/,
  );
  refused(
    (p) => (p.detours = [{ topic: "PY:T02", skill: "Lists", slide: "p1" }]),
    /detours\[0\] has an unknown key "slide"/,
  );
  refused(
    (p) =>
      (p.detours = Array(4).fill({
        topic: "PY:T02",
        skill: "Lists",
        point: "p1",
      })),
    /detours must be a list of at most 3/,
  );
});

test("one error lists every problem", () => {
  const error = refused((p) => {
    p.minutes = 99;
    p.points[0].facts = [];
    p.exhibits[1].block.language = "cobol";
    p.checks[1].correctId = "z";
  }, /The class has 4 problems; fix every one of them/);
  assert.equal(error.problems.length, 4);
  for (const part of [/minutes/, /point p1 facts/, /exhibit x2/, /check c2/])
    assert.match(error.message, part);
});

test("the plan is capped at 48,000 bytes", () => {
  assert.equal(CLASS_PLAN_LIMITS.bytes, 48_000);
  // Every field within its own limit; only the total is too much.
  const full = (code) => {
    const raw = plan();
    for (let n = 5; n <= 16; n++) {
      raw.exhibits.push({
        id: `x${n}`,
        block: { kind: "code", language: "text", code },
      });
      // Nine more points make the full twelve; the last three listings go
      // to the points the plan already has.
      if (n > 13) raw.points[n - 14].exhibits.push(`x${n}`);
      else
        raw.points.push({
          id: `p${n - 1}`,
          goal: "Read one more listing.",
          facts: ["The listing runs from top to bottom."],
          exhibits: [`x${n}`],
        });
    }
    return raw;
  };
  const raw = full("word ".repeat(590));
  raw.points.forEach((p) => (p.example = "e".repeat(1500)));
  const error = failure(raw);
  assert.equal(error.code, CLASS_PLAN_INVALID);
  assert.match(
    error.message,
    /is \d+ bytes of JSON; the most allowed is 48000/,
  );
  // Counted in bytes, not characters.
  const wide = full("é".repeat(2500));
  assert.ok(JSON.stringify(wide).length < 48_000);
  assert.match(failure(wide).message, /bytes of JSON/);
});

test("on the last attempt an unusable exhibit is left out, not fatal", () => {
  const raw = plan();
  raw.exhibits[1].block.language = "cobol";
  assert.match(failure(raw).message, /exhibit x2 \(code\)/);
  const { plan: made, dropped } = normalizeClassPlan(raw, { final: true });
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^exhibit x2 \(code\): code language/);
  assert.deepEqual(
    made.exhibits.map((e) => e.id),
    ["x1", "x3", "x4"],
  );
  assert.deepEqual(made.points[1].exhibits, ["x3"]);
  // The plan it leaves is itself valid, gap in the ids and all.
  assert.deepEqual(normalizeClassPlan(made).plan, made);

  // With no usable exhibit left there is nothing to fall back on.
  const bare = plan();
  bare.exhibits = [{ id: "x1", block: { kind: "code", language: "cobol" } }];
  bare.points.forEach((p) => (p.exhibits = ["x1"]));
  assert.match(
    failure(bare, { final: true }).message,
    /The plan has no usable exhibit/,
  );
});

test("dropExhibits removes an exhibit everywhere; a stored plan may have none", () => {
  const { plan: made } = normalizeClassPlan(plan());
  const less = dropExhibits(made, ["x3"]);
  assert.deepEqual(
    less.exhibits.map((e) => e.id),
    ["x1", "x2", "x4"],
  );
  assert.deepEqual(less.points[1].exhibits, ["x2"]);
  assert.equal(made.exhibits.length, 4, "the original is untouched");
  const none = dropExhibits(made, ["x1", "x2", "x3", "x4"]);
  assert.match(failure(none).message, /exhibits must hold 1-16/);
  assert.deepEqual(normalizeClassPlan(none, { stored: true }).plan, none);
});

test("lint: a class that is not the topic's last and plans under 20 minutes", () => {
  const short = plan();
  Object.assign(short, {
    minutes: 19,
    part: 1,
    lastPart: false,
    later: ["Circular buffers"],
  });
  const made = normalizeClassPlan(short).plan;
  assert.equal(CLASS_PLAN_LIMITS.shortLecture, 20);
  assert.deepEqual(lintClassPlan(made), [
    "plan.minutes is 19, but a class that is not the topic's last plans about 30 minutes: move more of plan.later into this class, or set plan.lastPart to true if this class finishes the topic",
  ]);
  assert.deepEqual(lintClassPlan({ ...made, minutes: 20 }), []);
  // A last class, or a stored plan that never said, may be short.
  const { later: _later, ...last } = { ...made, lastPart: true };
  assert.deepEqual(lintClassPlan(last), []);
  const { lastPart: _l, later: _x, ...older } = made;
  assert.deepEqual(lintClassPlan(older), []);
});

test("lint: a class told its size that pads past it or splits the topic anyway", () => {
  const made = normalizeClassPlan({ ...plan(), part: 1, lastPart: true }).plan;
  assert.equal(LECTURE_SIZE_SLACK, 4);
  // No size, or a size that is not a whole number: nothing to say.
  assert.deepEqual(lintLectureSize({ ...made, minutes: 30 }, undefined), []);
  assert.deepEqual(lintLectureSize({ ...made, minutes: 30 }, {}), []);
  assert.deepEqual(
    lintLectureSize({ ...made, minutes: 30 }, { minutes: "16" }),
    [],
  );
  // Up to the size plus the slack is fine; past it is padding.
  assert.deepEqual(
    lintLectureSize({ ...made, minutes: 20 }, { minutes: 16 }),
    [],
  );
  assert.deepEqual(lintLectureSize({ ...made, minutes: 21 }, { minutes: 16 }), [
    "plan.minutes is 21, but what is left of this topic needs only about 16 minutes (payload.size.minutes): keep only the points the objectives need, drop any point added to fill the time, and set plan.minutes to what the remaining points take",
  ]);
  // A class that leaves work for another one when the rest fits in this one.
  assert.deepEqual(
    lintLectureSize(
      { ...made, lastPart: false, later: ["More"], minutes: 12 },
      { minutes: 16 },
    ),
    [
      "plan.lastPart is false, but what is left of this topic needs only about 16 minutes (payload.size.minutes): finish the topic in this class, set plan.lastPart to true and write no plan.later",
    ],
  );
  // A stored plan that never said whether it was the last is not judged on
  // splitting, only on its minutes.
  const { lastPart: _l, ...older } = made;
  assert.deepEqual(
    lintLectureSize({ ...older, minutes: 12 }, { minutes: 16 }),
    [],
  );
  // finish true is the same as a size without the field.
  assert.deepEqual(
    lintLectureSize({ ...made, minutes: 21 }, { minutes: 16, finish: true }),
    lintLectureSize({ ...made, minutes: 21 }, { minutes: 16 }),
  );
  assert.equal(
    lintLectureSize(
      { ...made, lastPart: false, later: ["More"], minutes: 30 },
      { minutes: 16, finish: true },
    ).length,
    1,
  );
});

test("lint: a class told a rough size (finish false) may split, but may not pad", () => {
  const made = normalizeClassPlan({ ...plan(), part: 1, lastPart: true }).plan;
  const rough = { minutes: 24, finish: false };
  // Finishing the topic within the size plus the slack is fine.
  for (const minutes of [12, 24, 28])
    assert.deepEqual(lintLectureSize({ ...made, minutes }, rough), []);
  // Finishing it past that is padding, as in the finish band.
  assert.deepEqual(lintLectureSize({ ...made, minutes: 29 }, rough), [
    "plan.minutes is 29, but what is left of this topic needs only about 24 minutes (payload.size.minutes): keep only the points the objectives need, drop any point added to fill the time, and set plan.minutes to what the remaining points take",
  ]);
  assert.equal(lintLectureSize({ ...made, minutes: 30 }, rough).length, 1);
  // Splitting the topic is accepted, at any length: a first class of a
  // split topic is a normal lecture (lintClassPlan judges a short one).
  for (const minutes of [20, 30, 33])
    assert.deepEqual(
      lintLectureSize(
        { ...made, lastPart: false, later: ["More"], minutes },
        rough,
      ),
      [],
    );
  // A stored plan that never said whether it was the last: only its minutes.
  const { lastPart: _l, ...older } = made;
  assert.deepEqual(lintLectureSize({ ...older, minutes: 28 }, rough), []);
  assert.equal(lintLectureSize({ ...older, minutes: 29 }, rough).length, 1);
});

test("lint: a board number no point states, and board layout", () => {
  const raw = plan();
  raw.exhibits[0].block.change.ops[0].elements[0].label = "450 waiting";
  const { plan: made } = normalizeClassPlan(raw);
  const soft = lintClassPlan(made);
  assert.equal(soft.length, 1);
  assert.match(
    soft[0],
    /exhibit x1 \(board\) writes the number 450, which no point that uses it states: put it in a fact or example of p1/,
  );
  // Said in a fact of the point that uses it, the number is grounded.
  raw.points[0].facts.push("The queue holds 450 people at its busiest.");
  assert.deepEqual(lintClassPlan(normalizeClassPlan(raw).plan), []);

  const crowded = plan();
  crowded.exhibits[0].block.change.ops[0].elements.push(
    { id: "note-a", type: "text", x: 300, y: 400, text: "oldest item here" },
    { id: "note-b", type: "text", x: 304, y: 402, text: "newest item here" },
  );
  const messy = normalizeClassPlan(crowded).plan;
  assert.ok(
    lintClassPlan(messy).some((m) => /^exhibit x1 \(board\): /.test(m)),
  );
  // The last attempt removes the text at fault and keeps the figure.
  const tidy = normalizeClassPlan(crowded, { final: true }).plan;
  assert.deepEqual(lintClassPlan(tidy), []);
  assert.equal(tidy.exhibits[0].block.kind, "board");
});

test("planForTutor carries every fact and answer key and no markup", () => {
  const raw = plan();
  raw.exhibits.push(
    {
      id: "x5",
      title: "The line",
      block: { kind: "svg", alt: "A line.", shows: "BRIEF-WORDS", svg: SVG },
    },
    {
      id: "x6",
      block: { kind: "svg", alt: "Pending.", shows: "Not drawn yet." },
    },
    {
      id: "x7",
      block: {
        kind: "photo",
        alt: "People in a line.",
        search: "SEARCH-WORDS",
        shows: "A single line of people.",
        picture: {
          id: `pic-${"a".repeat(32)}`,
          mediaType: "image/jpeg",
          width: 800,
          height: 600,
          description: "Shoppers queue at a till.",
        },
      },
    },
  );
  raw.points[0].exhibits.push("x5", "x6", "x7");
  raw.detours = [{ topic: "PY:T02", skill: "Indexing a list", point: "p1" }];
  const { plan: made } = normalizeClassPlan(raw);
  const text = planForTutor(made);

  for (const point of made.points) {
    assert.ok(text.includes(`${point.id}. Goal: ${point.goal}`));
    for (const fact of point.facts) assert.ok(text.includes(fact));
  }
  assert.ok(text.includes(made.points[1].example));
  assert.ok(text.includes(made.points[0].misconceptions[0]));
  for (const check of made.checks) {
    assert.ok(text.includes(check.prompt));
    assert.ok(text.includes(check.answer), `answer key of ${check.id}`);
  }
  assert.match(text, /Correct option: a: Constant time/);
  assert.match(text, /c1 \[short\] \(asked after p2\)/);
  for (const word of ["right:", "partly:", "wrong:"])
    assert.equal(text.split(word).length - 1, 2, `${word} once per check`);
  assert.match(text, /Detour at p1: an earlier skill from PY:T02/);

  // Exhibits: id, kind, title and what they hold.
  assert.match(text, /x1 \[board\] A queue \(for p1\)/);
  assert.match(text, /x2 \[code\] \(for p2\)/);
  assert.ok(text.includes("q.popleft()"));
  assert.match(text, /x5 \[svg\] The line/);
  assert.ok(text.includes("front of the line"), "the figure's own words");
  assert.ok(text.includes("Shoppers queue at a till."));
  // Never markup, image data, a drawing brief or search words.
  for (const never of ["<svg", "<rect", "<g ", "viewBox", "pic-aaaa"])
    assert.equal(text.includes(never), false, never);
  assert.equal(text.includes("BRIEF-WORDS"), false);
  assert.equal(text.includes("SEARCH-WORDS"), false);
  // A figure that is still a brief has nothing to show, so it is not offered.
  assert.equal(/\bx6\b/.test(text), false);
  assert.match(text, /Exhibits: x1, x5, x7/);
  // Nor is a photo whose bytes are gone.
  const without = planForTutor(made, { hasPicture: () => false });
  assert.equal(/\bx7\b/.test(without), false);

  // A long exhibit is cut to the digest limit.
  const long = plan();
  long.exhibits[1].block.code = "value = value + 1\n".repeat(79);
  const cut = planForTutor(normalizeClassPlan(long).plan);
  assert.ok(cut.includes("…"));
  const lines = cut.split("value = value + 1").length - 1;
  assert.ok(lines > 10 && lines < 79, `${lines} of 79 lines are told`);
});

test("exhibitParts names the parts of each block kind", () => {
  const raw = plan();
  raw.exhibits.push(
    { id: "x5", block: { kind: "svg", alt: "A.", shows: "B.", svg: SVG } },
    { id: "x6", block: { kind: "svg", alt: "A.", shows: "B." } },
    { id: "x7", block: { kind: "prose", text: "FIFO" } },
    { id: "x8", block: { kind: "callout", tone: "key-idea", text: "FIFO" } },
    {
      id: "x9",
      block: { kind: "photo", alt: "A.", search: "line", shows: "B." },
    },
  );
  raw.points[0].exhibits.push("x5", "x6", "x7");
  raw.points[1].exhibits.push("x8", "x9");
  const { plan: made } = normalizeClassPlan(raw);
  const at = planBlocks(made);
  const parts = (id) => exhibitParts(at.exhibit(id));

  assert.deepEqual(parts("x1"), [
    { id: "front", label: "front" },
    { id: "back", label: "back" },
    { id: "flow", label: "arrow from back to front" },
  ]);
  // Code: one part per line that has something on it, numbered as shown.
  assert.deepEqual(parts("x2"), [
    { id: "L1", label: "q = deque()" },
    { id: "L2", label: "q.append(3)" },
    { id: "L4", label: "q.popleft()" },
  ]);
  assert.deepEqual(parts("x3"), [
    { id: "L1", label: "q.append(3)" },
    { id: "L2", label: "q.append(7)" },
    { id: "f1", label: "After the first append" },
    { id: "f1c1", label: "step 1, cell 1: 3" },
    { id: "f2", label: "After the second append" },
    { id: "f2c1", label: "step 2, cell 1: 3" },
    { id: "f2c2", label: "step 2, cell 2: 7" },
  ]);
  assert.deepEqual(parts("x4"), [
    { id: "c1", label: "column Operation" },
    { id: "c2", label: "column Cost" },
    { id: "r1", label: "row append | constant" },
    { id: "r1c1", label: "Operation: append" },
    { id: "r1c2", label: "Cost: constant" },
    { id: "r2", label: "row popleft | constant" },
    { id: "r2c1", label: "Operation: popleft" },
    { id: "r2c2", label: "Cost: constant" },
  ]);
  // A drawn figure: its ids, but not a definition's; a brief has none.
  assert.deepEqual(parts("x5"), [
    { id: "front", label: "front of the line" },
    { id: "back", label: "rect" },
  ]);
  assert.deepEqual(parts("x6"), []);
  assert.deepEqual(parts("x7"), []);
  assert.deepEqual(parts("x8"), []);
  assert.deepEqual(parts("x9"), []);
  // Labels are one short line each.
  const wide = plan();
  wide.exhibits[1].block.code = `total = ${"1 + ".repeat(60)}1`;
  const [line] = exhibitParts(normalizeClassPlan(wide).plan.exhibits[1]);
  assert.equal(line.label.length, CLASS_PLAN_LIMITS.partLabelChars);
});

test("planBlocks finds points, exhibits and checks by id", () => {
  const { plan: made } = normalizeClassPlan(plan());
  const at = planBlocks(made);
  assert.equal(at.point("p2"), made.points[1]);
  assert.equal(at.exhibit("x3"), made.exhibits[2]);
  assert.equal(at.block("x3"), made.exhibits[2].block);
  assert.equal(at.check("c2"), made.checks[1]);
  assert.equal(at.pointOfCheck("c2"), made.points[2]);
  assert.deepEqual(at.pointsOfExhibit("x2"), [made.points[1]]);
  for (const missing of [
    at.point("p9"),
    at.exhibit("x9"),
    at.block("x9"),
    at.check("c9"),
    at.pointOfCheck("c9"),
  ])
    assert.equal(missing, undefined);
  assert.deepEqual(at.pointsOfExhibit("x9"), []);
});

test("the format states the limits the validator enforces", () => {
  for (const said of [
    '"v":1',
    "integer 3-35",
    '"part":integer 1-20',
    '"lastPart":boolean',
    '"later"?:[1-8 strings of 1-200',
    "[3-12 points",
    "[1-16 exhibits]",
    "[2-5 checks]",
    "[1-8 strings",
    "at most 48000 bytes",
    '{"kind":"code"',
    '{"kind":"board"',
    '{"kind":"table"',
    '{"kind":"steps"',
    '{"kind":"svg"',
    '{"kind":"photo"',
  ])
    assert.ok(CLASS_PLAN_FORMAT.includes(said), said);
  // A plan has no narration, and a slide's words never leak into its format.
  assert.equal(/\bnarration never\b/.test(CLASS_PLAN_FORMAT), false);
  assert.equal(/\[\[show/.test(CLASS_PLAN_FORMAT), false);
  assert.equal(CLASS_PLAN_FORMAT.includes('"kind":"predict"'), false);
});

// ---------------------------------------------------------------------------
// One exhibit on its own: a slide made during a class (class-exhibit).
// ---------------------------------------------------------------------------

const madeCode = () => ({
  title: "The loop on [3, 1, 2]",
  block: {
    kind: "code",
    language: "python",
    code: "for x in [3, 1, 2]:\n    print(x)",
  },
  facts: ["The loop prints 3, then 1, then 2."],
});

test("normalizeExhibit reads a made slide by the plan's own block rules", () => {
  assert.deepEqual(normalizeExhibit(madeCode()), madeCode());
  // An id is optional, and a plan id or a made id when given.
  assert.equal(normalizeExhibit({ ...madeCode(), id: "y3" }).id, "y3");
  assert.equal(normalizeExhibit({ ...madeCode(), id: "x12" }).id, "x12");
  // Made ids run y1 to y99: a class has no limit on its slides.
  assert.equal(normalizeExhibit({ ...madeCode(), id: "y42" }).id, "y42");
  for (const id of ["y0", "y01", "y100", "p1", 3])
    assert.throws(
      () => normalizeExhibit({ ...madeCode(), id }),
      /slide id must be "x" or "y"/,
    );
  assert.ok(MADE_EXHIBIT_ID.test("y9"));
  assert.ok(MADE_EXHIBIT_ID.test("y10"));
  assert.ok(MADE_EXHIBIT_ID.test("y99"));
  assert.ok(!MADE_EXHIBIT_ID.test("y100"));
  // Facts are optional here (the relay requires them of a reply).
  const { facts: _f, ...bare } = madeCode();
  assert.deepEqual(normalizeExhibit(bare), bare);
});

test("normalizeExhibit names every problem in one coded error", () => {
  const raw = {
    ...madeCode(),
    title: "",
    facts: [],
    extra: true,
    block: { kind: "diagram" },
  };
  try {
    normalizeExhibit(raw);
    assert.fail("accepted");
  } catch (error) {
    assert.equal(error.code, CLASS_PLAN_INVALID);
    assert.equal(error.problems.length, 4, error.problems.join(" | "));
    assert.match(error.message, /unknown key "extra"/);
    assert.match(error.message, /block kind must be one of/);
    assert.match(error.message, /facts must hold 1-4 items/);
  }
  assert.throws(() => normalizeExhibit("x"), /must be a JSON object/);
  // A label exhibit is a label, as in a plan.
  assert.throws(
    () =>
      normalizeExhibit({
        block: {
          kind: "prose",
          text: "a".repeat(CLASS_PLAN_LIMITS.labelChars + 1),
        },
      }),
    /is a label of at most/,
  );
  // Five facts, or one too long.
  assert.throws(
    () => normalizeExhibit({ ...madeCode(), facts: ["a", "b", "c", "d", "e"] }),
    /facts must hold 1-4/,
  );
  assert.throws(
    () =>
      normalizeExhibit({
        ...madeCode(),
        facts: ["a".repeat(MADE_EXHIBIT_LIMITS.factChars + 1)],
      }),
    /fact/,
  );
});

test("normalizeExhibit caps what was written, not the drawn figure added later", () => {
  const svg = {
    kind: "svg",
    alt: "A curve.",
    shows: "A rising curve.",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${'<rect x="1" y="1" width="2" height="2"/>'.repeat(300)}</svg>`,
  };
  const drawn = { id: "y1", block: svg, facts: ["It rises."] };
  assert.ok(JSON.stringify(drawn).length > MADE_EXHIBIT_LIMITS.bytes);
  assert.throws(
    () => normalizeExhibit(drawn),
    /bytes of JSON; the most allowed is 12000/,
  );
  assert.equal(normalizeExhibit(drawn, { stored: true }).block.svg, svg.svg);
});

test("the last attempt removes the board text its layout lint faults, as a plan's does", () => {
  const crowded = { block: board(), facts: ["A queue has a front."] };
  crowded.block.change.ops[0].elements.push(
    { id: "note-a", type: "text", x: 300, y: 400, text: "oldest item here" },
    { id: "note-b", type: "text", x: 304, y: 402, text: "newest item here" },
  );
  const messy = normalizeExhibit(crowded);
  assert.ok(lintExhibit(messy).some((m) => /^the slide \(board\): /.test(m)));
  const tidy = normalizeExhibit(crowded, { final: true });
  assert.deepEqual(lintExhibit(tidy), []);
  assert.equal(tidy.block.kind, "board");
});

test("lintExhibit: a board number its facts never state", () => {
  const raw = { title: "Front at 2", block: board(), facts: ["One queue."] };
  raw.block.change.ops[0].elements[0].label = "450 waiting";
  const made = normalizeExhibit(raw);
  assert.deepEqual(lintExhibit(made, "One queue."), [
    "the slide (board) writes the number 450, which none of the facts state: put it in exhibit.facts, or take it out of the figure",
  ]);
  assert.deepEqual(lintExhibit(made, "At its busiest 450 people wait."), []);
  // Only a board is linted.
  assert.deepEqual(lintExhibit(normalizeExhibit(madeCode()), ""), []);
});

test("exhibitDigest is the same words for a plan exhibit and a made slide", () => {
  const p = normalizeClassPlan(plan()).plan;
  const digest = exhibitDigest(p.exhibits[0]);
  assert.ok(
    digest.length > 0 && digest.length <= CLASS_PLAN_LIMITS.digestChars,
  );
  assert.ok(planForTutor(p).includes(digest.split("\n")[0]));
  const made = normalizeExhibit({ ...madeCode(), id: "y1" });
  assert.match(exhibitDigest(made), /for x in \[3, 1, 2\]/);
  // The parts of a made slide are pointable like any exhibit's.
  assert.deepEqual(
    exhibitParts(made).map((part) => part.id),
    ["L1", "L2"],
  );
});

test("the made slide's format is built from the plan's own block lines and limits", () => {
  assert.match(MADE_EXHIBIT_FORMAT, /"facts":\[1-4 strings of 1-400/);
  assert.match(MADE_EXHIBIT_FORMAT, /at most 12000 bytes of JSON/);
  // Every block line of the plan's format is in it, word for word.
  const lines = CLASS_PLAN_FORMAT.split("\n");
  const from = lines.findIndex((l) => l.startsWith('{"kind":"prose"'));
  const to = lines.findIndex((l) => l.startsWith("In an svg exhibit"));
  assert.ok(from > 0 && to > from);
  for (const line of lines.slice(from, to))
    assert.ok(MADE_EXHIBIT_FORMAT.includes(line), line.slice(0, 60));
  assert.doesNotMatch(MADE_EXHIBIT_FORMAT, /narration/);
});

const callout = (text, over = {}) => ({
  title: "A slide",
  block: { kind: "callout", tone: "key-idea", text },
  facts: ["A fact."],
  ...over,
});
const ahead = (...checksAhead) => ({
  checksAhead,
  point: { goal: "Trace a loop.", facts: ["The loop adds each value."] },
  planFacts: [{ goal: "Sum a list.", facts: ["sum([10, 20]) is 30."] }],
});

test("exhibitLeaks: a distinctive answer on the slide, anywhere in it", () => {
  const short = ahead({ prompt: "What does it print?", answer: "It prints 6" });
  for (const exhibit of [
    callout("It prints 6"),
    callout("so... it PRINTS 6!"),
    callout("x", { title: "It prints 6" }),
    callout("x", { facts: ["Here it prints 6."] }),
    // Any string of the block counts, a figure brief's shows too.
    {
      block: { kind: "svg", alt: "A loop.", shows: "A box: it prints 6." },
      facts: ["x"],
    },
  ])
    assert.equal(
      exhibitLeaks(exhibit, short).length,
      1,
      JSON.stringify(exhibit),
    );
  const [message] = exhibitLeaks(callout("It prints 6"), short);
  assert.match(
    message,
    /gives away the answer to a question the tutor will still ask \("What does it print\?"\)/,
  );
  // A choice check: its right option, not the reason in answer.
  const choice = ahead({
    prompt: "Which is faster?",
    answer: "Hashing avoids the scan.",
    right: "The hash lookup",
  });
  assert.equal(exhibitLeaks(callout("Use the hash lookup."), choice).length, 1);
  assert.deepEqual(
    exhibitLeaks(callout("Hashing avoids the scan."), choice),
    [],
  );
  // Numbers of 2+ digits, in digits or words.
  const number = ahead({ prompt: "How many steps?", answer: "42" });
  assert.equal(exhibitLeaks(callout("It takes 42 steps."), number).length, 1);
  assert.equal(exhibitLeaks(callout("forty-two steps"), number).length, 1);
  // A number inside a short answer: 3+ digits or not round, in digits.
  const prints = ahead({
    prompt: "What does it print?",
    answer: "It prints 42",
  });
  assert.equal(exhibitLeaks(callout("The output: 42."), prints).length, 1);
  assert.equal(exhibitLeaks(callout("x", { facts: ["42"] }), prints).length, 1);
  const steps = ahead({
    prompt: "How many steps on 1000 items?",
    answer: "About 10 steps since 2^10 = 1024",
  });
  assert.equal(exhibitLeaks(callout("2^10 is 1,024"), steps).length, 1);
  assert.equal(
    exhibitLeaks(
      callout("a half: 3.5"),
      ahead({ prompt: "Mean?", answer: "The mean is 3.5" }),
    ).length,
    1,
  );
});

test("exhibitLeaks: modest, so a fair slide is never refused", () => {
  const none = (exhibit, payload) =>
    assert.deepEqual(
      exhibitLeaks(exhibit, payload),
      [],
      JSON.stringify(exhibit),
    );
  // A single word, a lone digit, or a common word and one other is not
  // distinctive.
  none(
    callout("This is recursion."),
    ahead({ prompt: "Name it.", answer: "Recursion" }),
  );
  none(
    callout("It prints 6 lines"),
    ahead({ prompt: "What is left?", answer: "6" }),
  );
  none(
    callout("Walk the list."),
    ahead({ prompt: "What is walked?", answer: "the list" }),
  );
  // Part of the answer is not the answer.
  none(callout("prints 6"), ahead({ prompt: "What?", answer: "It prints 6" }));
  // Whole words only.
  none(
    callout("It prints 60"),
    ahead({ prompt: "What?", answer: "It prints 6" }),
  );
  // What the plan or the prompt already says may be said.
  none(
    callout("sum([10, 20]) is 30"),
    ahead({ prompt: "What is the sum?", answer: "30" }),
  );
  none(
    callout("Each value is added."),
    ahead({ prompt: "What?", answer: "The loop adds each value." }),
  );
  none(
    callout("Look at range(10)."),
    ahead({
      prompt: "How many times does range(10) loop?",
      answer: "10 times",
    }),
  );
  // A choice check's reason is never looked for, nor its numbers.
  none(
    callout("12 items"),
    ahead({
      prompt: "Which?",
      answer: "Because 12 items fit.",
      right: "The array",
    }),
  );
  // A long answer key's words are not looked for, only its numbers.
  const key =
    "Seven is at the front, because three left the queue before it did.";
  none(callout(key), ahead({ prompt: "What is at the front?", answer: key }));
  // A long key's reasons are never mined for numbers.
  const binary = ahead({
    prompt: "How many steps does binary search take on 1000 items?",
    answer:
      "About 10 steps, because 2 to the power 10 is 1024, which is more than 1000.",
  });
  none(callout("Look at [3, 10, 17, 25]"), binary);
  none(callout("1024 is a power of two"), binary);
  none(
    callout("15 calls in all"),
    ahead({
      prompt: "How many calls?",
      answer: "It makes 15 calls, because each level doubles the work it does.",
    }),
  );
  // In a short answer that says more than the number, a round 2-digit
  // number is incidental, and number words on the slide never count.
  const steps = ahead({
    prompt: "How many steps on 1000 items?",
    answer: "About 10 steps since 2^10 = 1024",
  });
  none(callout("Look at [3, 10, 17, 25]"), steps);
  none(callout("Ten items take at most four looks"), steps);
  none(callout("One thousand and twenty-four"), steps);
  none(
    callout("forty-two lines"),
    ahead({ prompt: "What does it print?", answer: "It prints 42" }),
  );
  // A name glued to a number is not that number.
  none(
    callout("Node n42 is next."),
    ahead({ prompt: "What does it print?", answer: "It prints 42" }),
  );
  // No checks ahead, or a payload without them.
  none(callout("It prints 6"), ahead());
  none(callout("It prints 6"), {});
  none(callout("It prints 6"), null);
});

test("madeBlockFilled: a written block may not carry a drawing or a picture", () => {
  assert.equal(madeBlockFilled(callout("x")), undefined);
  assert.equal(
    madeBlockFilled({ block: { kind: "svg", alt: "a", shows: "b" } }),
    undefined,
  );
  assert.match(
    madeBlockFilled({
      block: { kind: "svg", alt: "a", shows: "b", svg: "<svg/>" },
    }),
    /the block holds "svg"/,
  );
  assert.match(
    madeBlockFilled({ block: { kind: "photo", alt: "a", picture: {} } }),
    /the block holds "picture"/,
  );
  for (const raw of [null, "x", {}, { block: "x" }])
    assert.equal(madeBlockFilled(raw), undefined);
});

test("exhibitLeaks: a round number that is the whole answer is not a leak when the slide's data holds it", () => {
  const prompt = "How many steps does binary search take on 1000 items?";
  const slides = [
    "Look at [3, 10, 17, 25]",
    "Ten items take at most four looks",
  ];
  for (const check of [
    { prompt, answer: "10" },
    { prompt, right: "10", answer: "Because 2^10 is over 1000." },
  ])
    for (const text of slides)
      assert.deepEqual(
        exhibitLeaks(
          {
            title: "Halving",
            block: { kind: "prose", text },
            facts: ["Each look halves the range."],
          },
          { checksAhead: [check] },
        ),
        [],
      );
  assert.equal(
    exhibitLeaks(
      {
        title: "Lines",
        block: { kind: "prose", text: "It prints forty-two lines." },
        facts: ["x"],
      },
      { checksAhead: [{ prompt: "How many lines?", answer: "42" }] },
    ).length,
    1,
  );
});

test("a short check asks for no more than its question, and the writer is told so", () => {
  const { plan: made } = normalizeClassPlan(plan());
  const text = planForTutor(made);
  assert.match(
    text,
    /right: their answer correctly gives, in any wording, everything the question asks for, and nothing that contradicts the answer key\. Extra explanation, alternatives or better algorithms in the key are for teaching afterwards, never required\./,
  );
  assert.doesNotMatch(text, /everything the answer key says/);
  assert.match(text, /partly: the main thing the question asks for is there/);
  // A choice check reads as it did.
  assert.match(
    text,
    /partly: they choose a but give a reason that contradicts/,
  );
  assert.match(
    CLASS_PLAN_FORMAT,
    /Whatever a short check's key requires, its prompt asks for\./,
  );
});

test("a check that names an exhibit by its id is asked to say it in words", () => {
  const { plan: made } = normalizeClassPlan(plan());
  const id = made.exhibits[0].id;
  made.checks[0].prompt = `What does the code in ${id} print?`;
  assert.match(
    lintClassPlan(made).join("\n"),
    new RegExp(`names the exhibit id ${id}`),
  );
  made.checks[0].prompt = `If ${id} = 3, what is printed?`;
  assert.deepEqual(lintClassPlan(made), []);
});

// ---- The walkthrough field (docs/drafts/walkthrough-field.md) ----
import {
  firstRepeatWalkthrough,
  planFixture as legacyPlan,
  walkthroughPlan,
} from "./class-plan-fixture.ts";

const wt = (change) => {
  const raw = walkthroughPlan();
  change(raw);
  return normalizeClassPlan(raw).plan;
};
const x2 = (raw) => raw.exhibits.find((e) => e.id === "x2");
const check = (raw, id) => raw.checks.find((c) => c.id === id);
const only = (lines, rule) => lines.filter((l) => l.startsWith(rule));

test("a valid walkthrough and the research's worked example round-trip and lint clean", () => {
  const { plan: made, notes } = normalizeClassPlan(walkthroughPlan());
  assert.equal(notes.length, 0);
  assert.deepEqual(made.exhibits[1].walkthrough, firstRepeatWalkthrough());
  assert.equal(made.checks[3].locateIsAnswer, true);
  assert.deepEqual(made.checks[0].answerParts, ["x2.L4"]);
  const again = normalizeClassPlan(JSON.parse(JSON.stringify(made))).plan;
  assert.deepEqual(again, made);
  // The worked example trips none of G1 to G6.
  assert.deepEqual(lintClassPlan(made), []);
});

test("a plan with no walkthrough is unchanged: same fields, same tutor text", () => {
  const raw = legacyPlan();
  const { plan: made, notes } = normalizeClassPlan(raw);
  assert.deepEqual(notes, []);
  assert.deepEqual(made, raw);
  assert.ok(!planForTutor(made).includes("Walkthrough"));
  // Taking the walkthrough out of a plan that has one leaves exactly the
  // text of the plan without it.
  const withWt = normalizeClassPlan(walkthroughPlan()).plan;
  const bare = structuredClone(withWt);
  delete bare.exhibits[1].walkthrough;
  const shown = planForTutor(withWt).split("\n");
  const start = shown.findIndex((l) => l.includes("Walkthrough ("));
  const end = shown.findIndex((l, i) => i > start && l === "");
  const stripped = [...shown.slice(0, start), ...shown.slice(end)].join("\n");
  assert.equal(stripped, planForTutor(bare));
  assert.ok(start > 0);
});

test("an invalid or partly invalid walkthrough is dropped with a lint note, never the plan", () => {
  const cases = [
    [
      "a part that is not in the exhibit",
      (r) => (x2(r).walkthrough.beats[0].parts = ["x2.L9"]),
      /G2/,
    ],
    [
      "a part that is not an id",
      (r) => (x2(r).walkthrough.beats[0].parts = ["line 3"]),
      /G2/,
    ],
    [
      "another exhibit's part",
      (r) => (x2(r).walkthrough.beats[0].parts = ["x1.L1"]),
      /G2/,
    ],
    [
      "a line that does not exist in the run order",
      (r) => (x2(r).walkthrough.executionOrder = ["L2", "L40"]),
      /G2/,
    ],
    [
      "an unknown mark",
      (r) => (x2(r).walkthrough.beats[0].mark = "strike"),
      /G1/,
    ],
    [
      "a beat of too many words",
      (r) => (x2(r).walkthrough.beats[0].say = "one ".repeat(26)),
      /G1/,
    ],
    [
      "a beat with code symbols",
      (r) => (x2(r).walkthrough.beats[0].say = "seen equals set of nothing ()"),
      /G1/,
    ],
    [
      "a subgoal label over three words",
      (r) => (x2(r).walkthrough.subgoals[0].label = "a b c d"),
      /G1/,
    ],
    ["an unknown key", (r) => (x2(r).walkthrough.extra = 1), /G1/],
  ];
  for (const [name, change, rule] of cases) {
    const made = wt(change);
    assert.equal(made.exhibits[1].walkthrough, undefined, name);
    assert.equal(made.exhibits.length, 2, name);
    const notes = lintClassPlan(made);
    assert.ok(
      notes.some(
        (n) => /^exhibit x2 walkthrough left out: /.test(n) && rule.test(n),
      ),
      `${name}: ${notes.join(" | ")}`,
    );
  }
  // A walkthrough on a prose exhibit is dropped too.
  const prose = wt((r) => {
    r.exhibits[0].block = { kind: "prose", text: "Label" };
    r.exhibits[0].walkthrough = firstRepeatWalkthrough();
  });
  assert.equal(prose.exhibits[0].walkthrough, undefined);
});

test("check fields: the question types are the research's 18, part ids are validated", () => {
  const made = wt(() => {});
  assert.equal(made.checks[1].questionType, "trace_values");
  const typeBad = wt((r) => (check(r, "c1").questionType = "guess"));
  assert.equal(typeBad.checks[0].questionType, undefined);
  assert.equal(typeBad.checks[0].answerParts, undefined);
  assert.ok(
    lintClassPlan(typeBad).some((n) =>
      /^check c1 authoring fields left out: G1/.test(n),
    ),
  );
  const partBad = wt((r) => (check(r, "c2").searchSpace = ["x2.L3-L1"]));
  assert.equal(partBad.checks[1].searchSpace, undefined);
  assert.equal(partBad.checks[1].prompt, made.checks[1].prompt);
  assert.ok(
    lintClassPlan(partBad).some((n) =>
      /^check c2 authoring fields left out: G2/.test(n),
    ),
  );
  const cell = wt((r) => {
    r.exhibits[0].block = {
      kind: "table",
      columns: ["a", "b"],
      rows: [
        ["1", "2"],
        ["3", "4"],
      ],
    };
    check(r, "c1").questionParts = ["x1.r2c2", "x2.L2"];
  });
  assert.deepEqual(cell.checks[0].questionParts, ["x1.r2c2", "x2.L2"]);
  const outside = wt((r) => {
    r.exhibits[0].block = {
      kind: "table",
      columns: ["a", "b"],
      rows: [["1", "2"]],
    };
    check(r, "c1").questionParts = ["x1.r2c2"];
  });
  assert.equal(outside.checks[0].questionParts, undefined);
});

test("G1 and G2 fire on a hand-built plan whose walkthrough or check names a missing part", () => {
  const made = normalizeClassPlan(walkthroughPlan()).plan;
  made.exhibits[1].walkthrough.beats[0].parts = ["x2.L99"];
  made.checks[0].answerParts = ["x7.L1"];
  const notes = lintClassPlan(made);
  assert.equal(only(notes, "G2 exhibit x2").length, 1);
  assert.equal(only(notes, "G2 check c1 answerParts").length, 1);
});

test("G3 fires when a question names a part no beat focused", () => {
  const made = normalizeClassPlan(walkthroughPlan()).plan;
  check(made, "c1").questionParts = ["x2.L2", "x2.L7"];
  const found = only(lintClassPlan(made), "G3");
  assert.equal(found.length, 1);
  assert.match(found[0], /check c1/);
});

test("G4 fires on a locate check that searches one place, hides its answer outside it, or has the wrong flag", () => {
  const narrow = normalizeClassPlan(walkthroughPlan()).plan;
  check(narrow, "c4").searchSpace = ["x2.L4"];
  assert.match(only(lintClassPlan(narrow), "G4")[0], /fewer than two places/);
  const outside = normalizeClassPlan(walkthroughPlan()).plan;
  check(outside, "c4").searchSpace = ["x2.L1-L3"];
  assert.ok(
    only(lintClassPlan(outside), "G4").some((n) =>
      /outside its searchSpace/.test(n),
    ),
  );
  const flag = normalizeClassPlan(walkthroughPlan()).plan;
  check(flag, "c4").locateIsAnswer = false;
  assert.ok(
    only(lintClassPlan(flag), "G4").some((n) =>
      /locateIsAnswer must be true/.test(n),
    ),
  );
  const recall = normalizeClassPlan(walkthroughPlan()).plan;
  Object.assign(check(recall, "c1"), {
    questionType: "recall_definition",
    locateIsAnswer: true,
  });
  assert.ok(
    only(lintClassPlan(recall), "G4").some((n) => /must be false/.test(n)),
  );
});

test("G5 fires when a search reaches beyond the question and when options are marked unevenly", () => {
  const wide = normalizeClassPlan(walkthroughPlan()).plan;
  check(wide, "c2").searchSpace = ["x2.L1-L7"];
  assert.equal(only(lintClassPlan(wide), "G5").length, 1);
  const uneven = normalizeClassPlan(walkthroughPlan()).plan;
  // Beat b4 circles line 4 only: comparing lines 4 and 6 marks one of them.
  check(uneven, "c1").optionParts = ["x2.L4", "x2.L6"];
  const found = only(lintClassPlan(uneven), "G5");
  assert.ok(
    found.some((n) => /beat b4 marks some of the options/.test(n)),
    found.join("|"),
  );
});

test("G6 fires when an answer token is in the walkthrough text or an earlier question", () => {
  const where = (change) => {
    const made = normalizeClassPlan(walkthroughPlan()).plan;
    change(made);
    return only(lintClassPlan(made), "G6");
  };
  const line = where(
    (p) =>
      (p.exhibits[1].walkthrough.lines.L4 =
        "line four, a set checks by hashing: is the item in seen"),
  );
  assert.equal(line.length, 0, "hashing is not the token hash");
  assert.match(
    where(
      (p) =>
        (p.exhibits[1].walkthrough.lines.L4 =
          "line four, a hash lookup of the item"),
    )[0],
    /line L4.*"hash".*check c1/,
  );
  assert.match(
    where(
      (p) => (p.exhibits[1].walkthrough.orient += " It runs in linear time."),
    )[0],
    /orient.*"linear"/,
  );
  assert.match(
    where(
      (p) =>
        (p.exhibits[1].walkthrough.beats[2].say =
          "Each item is checked, which scans nothing"),
    )[0],
    /beat b3.*"scans"/,
  );
  assert.match(
    where(
      (p) => (p.exhibits[1].walkthrough.subgoals[0].label = "linear setup"),
    )[0],
    /subgoal label/,
  );
  assert.match(
    where(
      (p) =>
        (p.exhibits[1].walkthrough.beats[3].asks = "Is a set quadratic here?"),
    )[0],
    /beat b4 question/,
  );
  // The check's own prompt, and a question asked before it.
  assert.match(
    where((p) => (check(p, "c4").prompt += " Think about TypeError."))[0],
    /check c4 question/,
  );
  assert.match(
    where((p) => (check(p, "c1").prompt += " Is it O(n) overall?"))[0],
    /check c1 question.*check c3/,
  );
});

test("answer keys never reach the tutor's plan text, the beats and lines do", () => {
  const made = normalizeClassPlan(walkthroughPlan()).plan;
  check(made, "c4").answerTokens = ["zorblat-token"];
  check(made, "c4").answerParts = ["x2.L4.t3"];
  check(made, "c4").searchSpace = ["x2.L1-L7"];
  const text = planForTutor(made);
  for (const secret of [
    "zorblat-token",
    "answerParts",
    "searchSpace",
    "answerTokens",
    "locateIsAnswer",
    "questionType",
    "spot_edge_case",
    "x2.L4.t3",
    "x2.L1-L7",
  ])
    assert.ok(!text.includes(secret), `the tutor text holds ${secret}`);
  assert.match(
    text,
    /Run order for the worked input: L2, L3, L4, L6, L3, L4, L6, L3, L4, L5/,
  );
  assert.match(
    text,
    /b4 \[mark: circle\] on x2\.L4: Line four is the question asked on every pass/,
  );
  assert.match(text, /L5: line five, if so, hand the item back straight away/);
  assert.match(
    text,
    /Subgoals: set up \(x2\.L2\); check each item \(x2\.L3-L6\)/,
  );
});

const withRaw = (change) => {
  const raw = walkthroughPlan();
  change(raw);
  return normalizeClassPlan(raw);
};
const allNotes = (result) => result.notes.concat(lintClassPlan(result.plan));

test("optionParts only matter for compare_named_options; an empty list counts as not given", () => {
  for (const empty of [[], ["x2.L4"]]) {
    const result = withRaw((raw) =>
      Object.assign(check(raw, "c4"), {
        questionType: "find_bug",
        optionParts: empty,
      }),
    );
    const c4 = check(result.plan, "c4");
    assert.equal(c4.questionType, "find_bug");
    assert.deepEqual(c4.searchSpace, ["x2.L1-L7"]);
    assert.deepEqual(c4.answerParts, ["x2.L4"]);
    assert.equal(c4.locateIsAnswer, true);
    assert.equal(c4.optionParts, undefined);
    assert.ok(
      !allNotes(result).some((n) => /authoring fields left out/.test(n)),
    );
  }
  const emptyQ = withRaw((raw) => {
    check(raw, "c2").searchSpace = [];
  });
  assert.equal(check(emptyQ.plan, "c2").searchSpace, undefined);
  assert.deepEqual(check(emptyQ.plan, "c2").questionParts, ["x2.L3-L6"]);
  const compare = withRaw((raw) => {
    check(raw, "c1").optionParts = ["x2.L4"];
  });
  const c1 = check(compare.plan, "c1");
  assert.equal(c1.questionType, undefined);
  assert.equal(c1.optionParts, undefined);
  assert.ok(
    allNotes(compare).some(
      (n) =>
        /^check c1 authoring fields left out: /.test(n) &&
        /optionParts must be a list of 2-8 part ids/.test(n),
    ),
  );
});

test("a table walkthrough needs no executionOrder; a long code run order keeps its first 40", () => {
  const made = wt((raw) => {
    const x = x2(raw);
    x.block = {
      kind: "table",
      columns: ["Operation", "Cost"],
      rows: [
        ["append", "constant"],
        ["popleft", "constant"],
      ],
    };
    x.walkthrough = {
      orient: "A table of what each operation costs.",
      beats: [
        { id: "b1", parts: ["x2.r1"], say: "the first operation", mark: "box" },
      ],
    };
  });
  const w = made.exhibits[1].walkthrough;
  assert.ok(w);
  assert.deepEqual(w.executionOrder, []);
  const shown = planForTutor(made);
  assert.ok(shown.includes("Walkthrough ("));
  assert.ok(!shown.includes("Run order"));
  const long = withRaw((raw) => {
    x2(raw).walkthrough.executionOrder = Array.from(
      { length: 55 },
      (_, i) => `L${(i % 7) + 1}`,
    );
  });
  const order = long.plan.exhibits[1].walkthrough.executionOrder;
  assert.equal(order.length, 40);
  assert.equal(order[39], "L5");
  assert.ok(
    allNotes(long).some((n) =>
      /executionOrder listed 55 line ids; kept the first 40/.test(n),
    ),
  );
});
