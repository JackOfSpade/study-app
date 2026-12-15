// The drawing half of the tutor's brief and of interpretTag (scripts/lib/live-tutor.mjs): every form a <mark> or a
// <board> can take, every way one is refused, and the guard on an open check. Pure: no page is measured here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { BOARD_FORMAT } from "../scripts/lib/board-schema.mjs";
import {
  MARK_KINDS,
  MARK_QUOTE_MAX,
  MARK_TEXT_MAX,
  MARKS_PER_STRETCH,
  READY_LINE,
  SCRATCH_ID,
  formatNote,
  interpretTag,
  markAmbiguousProblem,
  markNotFoundProblem,
  markUndrawableProblem,
  tutorInstructions,
} from "../scripts/lib/live-tutor.mjs";

const PARTS = new Set(["x1.L1", "x1.L2", "x2.r1c1", "x2.r2c2", "x2.c1"]);
const ctx = (extra = {}) => ({
  points: ["p1", "p2"],
  exhibits: new Set(["x1", "x2", "x3"]),
  checks: ["c1"],
  shown: ["x1", "x2"],
  drawing: true,
  parts: PARTS,
  marks: [],
  ...extra,
});
const mark = (attrs) => ({ name: "mark", attrs, at: 0 });
const board = (body) => ({ name: "board", attrs: {}, at: 0, body });
const read = (attrs, extra) => interpretTag(mark(attrs), ctx(extra));
const BOX = {
  ops: [
    {
      op: "add",
      elements: [
        { id: "a", type: "rect", x: 100, y: 100, w: 120, h: 60, label: "A" },
      ],
    },
  ],
};

// --- the brief ---------------------------------------------------------------------------------------------

const brief = { planText: "p1 goal: halve the range.", topic: "Binary search" };

test("the brief's drawing section teaches how to draw, and when not to", () => {
  const text = tutorInstructions(brief, { drawing: true });
  const drawing = text.slice(
    text.indexOf("\nDRAWING\n"),
    text.indexOf("\nCHECKS\n"),
  );
  for (const rule of [
    /Point instead of describing position/,
    /say "this line" or "this node" and mark it/,
    /right before the words it accompanies, so the pen starts as you say them/,
    new RegExp(`at most ${MARKS_PER_STRETCH} marks per stretch`),
    /Clear them when you move on/,
    /Use it only for something no exhibit shows/,
    /While a check is open you cannot draw: every <mark> \(other than a clear\) and every <board> change is refused until the check has its verdict/,
    /Quoted words must pick out one place/,
    /There are no coordinates/,
    /Free positions exist only there/,
    new RegExp(`at most ${MARK_TEXT_MAX} characters`),
    /is dropped and you are told once: nothing is guessed/,
  ])
    assert.match(drawing, rule);
  // Every kind and every attribute the tag takes is shown.
  for (const kind of MARK_KINDS) assert.ok(drawing.includes(kind), kind);
  for (const shown of [
    'on="x2.L3"',
    'quote="exact words" in="x2"',
    'from="x3.r1c2" to="x3.r2c2"',
    'text="pivot"',
    'side="left"',
    'color="accent"',
    'id="m1"',
    '<mark clear="m1"/>',
    '<mark clear="all"/>',
    '<board>{"ops":[…]}</board>',
    `<hide id="${SCRATCH_ID}"/>`,
    "[marks on screen: N]",
  ])
    assert.ok(drawing.includes(shown), shown);
  // The board is described by the board's own format, word for word.
  assert.ok(drawing.includes(`SCRATCH BOARD FORMAT\n${BOARD_FORMAT}`));
  assert.ok(text.endsWith(READY_LINE));
});

test("the brief with drawing is the same bytes on every call", () => {
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  const first = tutorInstructions(brief, { drawing: true });
  assert.equal(hash(tutorInstructions(brief, { drawing: true })), hash(first));
  assert.equal(
    hash(tutorInstructions(structuredClone(brief), { drawing: true })),
    hash(first),
  );
  // Nothing in it depends on the day it is read.
  assert.doesNotMatch(first, /\b20\d\d\b/);
  // Turning drawing on changes only the drawing lines: the rest is the brief every class reads.
  const off = tutorInstructions(brief);
  const strip = (text) =>
    text
      .replace(/\nDRAWING\n[\s\S]*?\n\nCHECKS\n/, "\n\nCHECKS\n")
      .replace(/\n- <mark> and <board> are NOT YET AVAILABLE[^\n]*/, "");
  assert.equal(strip(first).replace(/\n{3,}/g, "\n\n"), strip(off));
});

test("a note says the scratch board is up and how many marks are", () => {
  assert.equal(
    formatNote({ onScreen: ["x1"], scratchBoard: true, marks: 2 }),
    "[on screen: x1; scratch board: yes]\n[marks on screen: 2]",
  );
  assert.equal(formatNote({ onScreen: ["x1"], marks: 0 }), "[on screen: x1]");
});

// --- marks -------------------------------------------------------------------------------------------------

test("every kind of mark on a named part is read", () => {
  for (const kind of MARK_KINDS) {
    if (kind === "arrow" || kind === "label") continue;
    assert.deepEqual(read({ kind, on: "x1.L2" }), {
      kind: "mark",
      attrs: { kind, on: "x1.L2" },
      mark: {
        kind,
        targets: [{ exhibit: "x1", part: "L2" }],
        color: "accent",
      },
    });
  }
});

test("several parts, a whole exhibit, a colour, a side and an id", () => {
  const reading = read({
    kind: "bracket",
    on: "x2.r1c1, x2.r2c2 ,x1",
    side: "Right",
    color: "GOOD",
    id: "m1",
  });
  assert.deepEqual(reading.mark, {
    kind: "bracket",
    targets: [
      { exhibit: "x2", part: "r1c1" },
      { exhibit: "x2", part: "r2c2" },
      { exhibit: "x1" },
    ],
    side: "right",
    id: "m1",
    color: "good",
  });
});

test("quoted words name their exhibit", () => {
  assert.deepEqual(
    read({ kind: "highlight", quote: "  q.append(3)  ", in: "x1" }).mark,
    {
      kind: "highlight",
      targets: [{ exhibit: "x1", quote: "q.append(3)" }],
      color: "accent",
    },
  );
  assert.match(
    read({ kind: "highlight", quote: "q.append(3)" }).problem,
    /quoted words need the exhibit they are on/,
  );
  assert.match(
    read({ kind: "highlight", quote: "x", in: "x3" }).problem,
    /x3 is not on screen/,
  );
  assert.match(
    read({ kind: "highlight", quote: " ", in: "x1" }).problem,
    /the quoted words are empty/,
  );
  assert.match(
    read({ kind: "underline", quote: "a".repeat(MARK_QUOTE_MAX + 1), in: "x1" })
      .problem,
    /quote at most/,
  );
  assert.match(
    read({ kind: "underline", quote: "a", in: "x1", on: "x1.L1" }).problem,
    /either on or quote, not both/,
  );
});

test("an arrow runs between parts, quoted words, or one of each", () => {
  assert.deepEqual(
    read({ kind: "arrow", from: "x2.r1c1", to: "x2.r2c2" }).mark,
    {
      kind: "arrow",
      targets: [],
      from: { exhibit: "x2", part: "r1c1" },
      to: { exhibit: "x2", part: "r2c2" },
      color: "accent",
    },
  );
  assert.deepEqual(
    read({ kind: "arrow", from: "append", to: "x1.L2", in: "x1" }).mark,
    {
      kind: "arrow",
      targets: [],
      from: { exhibit: "x1", quote: "append" },
      to: { exhibit: "x1", part: "L2" },
      color: "accent",
    },
  );
  assert.match(
    read({ kind: "arrow", from: "x2.r1c1" }).problem,
    /an arrow needs from and to/,
  );
  assert.match(
    read({ kind: "arrow", from: "append", to: "x1.L2" }).problem,
    /quoted words need the exhibit/,
  );
  assert.match(
    read({ kind: "arrow", from: "x3.L1", to: "x1.L2" }).problem,
    /x3 is not on screen/,
  );
});

test("a label needs text, and text is short and one line", () => {
  assert.deepEqual(
    read({ kind: "label", text: " the  pivot\n", on: "x1.L1", side: "top" })
      .mark,
    {
      kind: "label",
      targets: [{ exhibit: "x1", part: "L1" }],
      text: "the pivot",
      side: "top",
      color: "accent",
    },
  );
  assert.equal(
    read({ kind: "circle", on: "x1.L1", text: "here" }).mark.text,
    "here",
  );
  assert.match(
    read({ kind: "label", on: "x1.L1" }).problem,
    /a label needs its text/,
  );
  assert.match(
    read({ kind: "label", on: "x1.L1", text: "a".repeat(MARK_TEXT_MAX + 1) })
      .problem,
    /text is at most 40 characters/,
  );
  assert.equal(
    read({ kind: "label", on: "x1.L1", text: "a".repeat(MARK_TEXT_MAX) }).mark
      .text.length,
    MARK_TEXT_MAX,
  );
  // Markup in a label is only ever text: it is carried as written, for the page to set as text.
  assert.equal(
    read({ kind: "label", on: "x1.L1", text: "<b>x</b>" }).mark.text,
    "<b>x</b>",
  );
});

test("a mark with a bad field or an unknown target is dropped, never guessed", () => {
  const cases = [
    [{ on: "x1.L1" }, /kind must be one of circle, box/],
    [{ kind: "squiggle", on: "x1.L1" }, /kind must be one of/],
    [{ kind: "circle" }, /it needs what to mark/],
    [{ kind: "circle", on: " , " }, /it needs what to mark|on names 1 to 6/],
    [{ kind: "circle", on: "x1.L9" }, /x1\.L9 is not a part of x1/],
    [{ kind: "circle", on: "x3.L1" }, /x3 is not on screen/],
    [{ kind: "circle", on: "x9.L1" }, /x9 is not on screen/],
    [{ kind: "circle", on: "x1." }, /is not a part name/],
    [{ kind: "circle", on: "x1 L1" }, /is not a part name/],
    [{ kind: "circle", on: "x1.L1", color: "purple" }, /color must be one of/],
    [{ kind: "bracket", on: "x1.L1", side: "under" }, /side must be one of/],
    [{ kind: "circle", on: "x1.L1", id: "all" }, /a mark's id is a short name/],
    [{ kind: "circle", on: "x1.L1", id: "m 1" }, /a mark's id is a short name/],
    [
      {
        kind: "circle",
        on: "x1.L1,x1.L2,x1.L1,x1.L2,x1.L1,x1.L2,x1.L1",
      },
      /on names 1 to 6 parts/,
    ],
    [{ kind: "circle", on: `${SCRATCH_ID}.a` }, /no scratch board on screen/],
  ];
  for (const [attrs, why] of cases) {
    const reading = read(attrs);
    assert.match(reading.problem ?? "", why, JSON.stringify(attrs));
    assert.match(reading.problem, /^<mark.* was dropped: /);
    assert.equal(reading.kind, undefined);
  }
});

test("clearing takes all or the id of a mark that is up", () => {
  assert.deepEqual(read({ clear: "all" }), { kind: "unmark", id: "all" });
  assert.deepEqual(read({ clear: "m1" }, { marks: ["m1"] }), {
    kind: "unmark",
    id: "m1",
  });
  assert.match(read({ clear: "m2" }, { marks: ["m1"] }).problem, /no mark m2/);
  assert.match(read({ clear: "" }).problem, /clear takes all or the id/);
});

test("while a check is open, nothing is marked, written or drawn anywhere", () => {
  const open = { openCheck: "c1", openCheckOwn: ["x2"] };
  assert.match(
    read({ kind: "circle", on: "x2.r1c1" }, open).problem,
    /check c1 is open and x2 belongs to the point that asks it, so a mark there could give the answer away/,
  );
  assert.match(
    read({ kind: "underline", quote: "constant", in: "x2" }, open).problem,
    /check c1 is open/,
  );
  assert.match(
    read({ kind: "arrow", from: "x1.L1", to: "x2.r1c1" }, open).problem,
    /check c1 is open/,
  );
  // An earlier point's exhibit may hold the answer just as well (the deciding line of an earlier example), and a
  // label can simply say it: nothing is marked or written until the verdict.
  assert.match(
    read({ kind: "circle", on: "x1.L1" }, open).problem,
    /check c1 is open, and until its verdict nothing is marked or written on screen/,
  );
  assert.match(
    read({ kind: "label", text: "prints 3", on: "x1" }, open).problem,
    /check c1 is open/,
  );
  assert.match(
    read({ kind: "underline", quote: "q", in: "x1", text: "3" }, open).problem,
    /check c1 is open/,
  );
  const scratch = [{ ...BOX.ops[0].elements[0], author: "tutor" }];
  assert.match(
    read({ kind: "circle", on: `${SCRATCH_ID}.a` }, { ...open, scratch })
      .problem,
    /check c1 is open/,
  );
  // The scratch board takes no drawing either, new or already up.
  for (const extra of [
    open,
    { ...open, scratch },
    { ...open, openCheckOwn: [] },
  ])
    assert.match(
      interpretTag(
        board(
          '{"ops":[{"op":"add","elements":[{"id":"t","type":"text","x":100,"y":100,"text":"prints 3"}]}]}',
        ),
        ctx(extra),
      ).problem,
      /^<board> was dropped: check c1 is open, and until its verdict nothing is drawn on the scratch board/,
    );
  // Marks can be cleared, and with no check open nothing is guarded.
  assert.equal(read({ clear: "all" }, open).kind, "unmark");
  assert.equal(
    read({ clear: "m1" }, { ...open, marks: ["m1"] }).kind,
    "unmark",
  );
  assert.equal(
    interpretTag(board(JSON.stringify(BOX)), ctx({ openCheckOwn: ["x2"] }))
      .kind,
    "board",
  );
  assert.equal(
    read({ kind: "circle", on: "x2.r1c1" }, { openCheckOwn: ["x2"] }).kind,
    "mark",
  );
  // A recording replays what was accepted once: it is given no guard.
  assert.equal(
    read({ kind: "circle", on: "x2.r1c1" }, { openCheck: "c1" }).kind,
    "mark",
  );
  for (const replayed of [
    { openCheck: "c1", replay: true },
    { openCheck: "c1", openCheckOwn: ["x2"], replay: true },
  ]) {
    assert.equal(
      read({ kind: "label", text: "prints 3", on: "x2" }, replayed).kind,
      "mark",
    );
    assert.equal(
      interpretTag(board(JSON.stringify(BOX)), ctx(replayed)).kind,
      "board",
    );
  }
});

test("what the page could not find is told in the tutor's own terms", () => {
  const tag = mark({ kind: "underline", quote: "popright", in: "x1" });
  assert.equal(
    markNotFoundProblem(tag, [{ exhibit: "x1", quote: "popright" }]),
    '<mark kind="underline" quote="popright" in="x1"/> was dropped: the words "popright" are not on x1 as written (quote them exactly as they appear).',
  );
  assert.match(
    markNotFoundProblem(mark({ kind: "circle", on: "x4.f3c2" }), [
      { exhibit: "x4", part: "f3c2" },
    ]),
    /x4\.f3c2 could not be found on screen\.$/,
  );
  assert.equal(
    markAmbiguousProblem(tag, { exhibit: "x1", quote: "q" }, 5),
    '<mark kind="underline" quote="popright" in="x1"/> was dropped: "q" is in 5 places on x1, and quoted words must pick out one. Quote more of the surrounding words, or name the part.',
  );
  assert.equal(
    markUndrawableProblem(
      mark({ kind: "arrow", from: "x1.L1", to: "x1.L1" }),
      "from and to are the same place",
    ),
    '<mark kind="arrow" from="x1.L1" to="x1.L1"/> was dropped: it could not be drawn (from and to are the same place).',
  );
  assert.ok(!markUndrawableProblem(tag, "a\nb").includes("\n"));
  for (const text of [
    markNotFoundProblem(tag, [{ exhibit: "x1", quote: "a\nb" }]),
    markAmbiguousProblem(tag, { exhibit: "x1", quote: "a\nb" }, 4),
  ])
    assert.ok(!text.includes("\n"));
});

// --- the scratch board -------------------------------------------------------------------------------------

test("a board change goes through normalizeChange against the board as it stands", () => {
  const first = interpretTag(board(JSON.stringify(BOX)), ctx());
  assert.equal(first.kind, "board");
  assert.equal(first.change.ops[0].op, "add");
  assert.equal(first.change.ops[0].elements[0].id, "a");
  // A bare list of ops is the same change.
  assert.equal(
    interpretTag(board(JSON.stringify(BOX.ops)), ctx()).kind,
    "board",
  );
  // An id already on the board cannot be added again; an update of it can be made.
  const scratch = [{ ...BOX.ops[0].elements[0], author: "tutor" }];
  assert.match(
    interpretTag(board(JSON.stringify(BOX)), ctx({ scratch })).problem,
    /^<board> was dropped: the board refused it: /,
  );
  assert.equal(
    interpretTag(
      board('{"ops":[{"op":"update","id":"a","set":{"label":"B"}}]}'),
      ctx({ scratch }),
    ).kind,
    "board",
  );
});

test("a board change that is not a change is dropped with the reason", () => {
  for (const body of ["draw a box", "", "{", '"ops"'])
    assert.match(
      interpretTag(board(body), ctx()).problem ?? "",
      /^<board> was dropped: (between <board> and <\/board> goes one board change as JSON|the board refused it)/,
      body,
    );
  const bad = interpretTag(
    board('{"ops":[{"op":"add","elements":[{"id":"a","type":"blob"}]}]}'),
    ctx(),
  );
  assert.match(bad.problem, /the board refused it: .*ops\[0\]/);
  assert.ok(!bad.problem.includes("\n"));
});

test("scratch elements are parts, and the board is hidden by its own id", () => {
  const scratch = [{ ...BOX.ops[0].elements[0], author: "tutor" }];
  assert.deepEqual(
    read({ kind: "circle", on: `${SCRATCH_ID}.a` }, { scratch }).mark.targets,
    [{ exhibit: SCRATCH_ID, part: "a" }],
  );
  assert.match(
    read({ kind: "circle", on: `${SCRATCH_ID}.b` }, { scratch }).problem,
    /scratch\.b is not a part of the scratch board/,
  );
  const hide = { name: "hide", attrs: { id: SCRATCH_ID }, at: 0 };
  assert.deepEqual(interpretTag(hide, ctx({ scratch })), {
    kind: "hide",
    id: SCRATCH_ID,
  });
  assert.match(interpretTag(hide, ctx()).problem, /no scratch board on screen/);
  assert.match(
    interpretTag({ name: "show", attrs: { id: SCRATCH_ID }, at: 0 }, ctx())
      .problem,
    /appears when you draw on it/,
  );
});

test("a note can name the marks that are up and list the scratch board's parts", () => {
  // What a session that was started again has never seen: the names it gave its marks, and what is on the
  // scratch board.
  assert.equal(
    formatNote({
      onScreen: ["x1"],
      scratchBoard: true,
      marks: 3,
      markIds: ["m1", "m2"],
      newlyShown: [
        { id: "x1", parts: [{ name: "x1.L1", description: "q = deque()" }] },
        {
          id: SCRATCH_ID,
          parts: [{ name: `${SCRATCH_ID}.a`, description: "A" }],
        },
      ],
    }),
    [
      "[on screen: x1; scratch board: yes]",
      "[marks on screen: 3; the ones you named: m1, m2]",
      "[parts of x1: x1.L1 (q = deque())]",
      "[parts of scratch: scratch.a (A)]",
    ].join("\n"),
  );
  // Without names the line is as it always was.
  assert.equal(formatNote({ marks: 2, markIds: [] }), "[marks on screen: 2]");
  assert.equal(formatNote({ marks: 0, markIds: ["m1"] }), "");
});

test("a refused or unparsable board tells the tutor nothing appeared and to redraw", () => {
  const scratch = [{ ...BOX.ops[0].elements[0], author: "tutor" }];
  const refused = [
    interpretTag(board("draw a box"), ctx()).problem,
    interpretTag(board(JSON.stringify(BOX)), ctx({ scratch })).problem,
  ];
  for (const problem of refused) {
    assert.match(problem, /Nothing appeared on the screen/);
    assert.match(problem, /write a corrected <board> now\.$/);
  }
  // An open check's refusal is unchanged: the picture is to wait for the verdict.
  const open = interpretTag(
    board(JSON.stringify(BOX)),
    ctx({ openCheck: "c1", openCheckOwn: new Set(["x1"]) }),
  ).problem;
  assert.match(open, /Draw it after the verdict\.$/);
  assert.doesNotMatch(open, /Nothing appeared/);
});

test("the brief tells the tutor to build a drawing up sentence by sentence, only with drawing", () => {
  const on = tutorInstructions(brief, { drawing: true });
  for (const rule of [
    /Build a drawing up in step with your words, in small changes/,
    /one <board> change right before each sentence that talks about what it adds/,
    /in the order you will name them/,
    /an arrow or connector in the change for the sentence that talks about the link/,
    /at least one short sentence before the first large change/,
    /Never write the whole picture in one change/,
    /the <board> tag must really be there/,
  ])
    assert.match(on, rule);
  const off = tutorInstructions(brief);
  assert.doesNotMatch(off, /Build a drawing up in step/);
  assert.doesNotMatch(off, /Never write the whole picture in one change/);
});

test("the brief gives the mark meanings and rules only with drawing on", () => {
  const on = tutorInstructions(brief, { drawing: true });
  const off = tutorInstructions(brief, { drawing: false });
  for (const phrase of [
    "Each mark kind has one meaning",
    "circle: this line is running now",
    "strike: wrong, after a verdict",
    "a mark must land on that part in the same sentence",
    "Add at most one new mark per sentence",
    "Clear the running line's circle by id before marking the next line",
    "Never leave a mark on a part with no purpose",
  ])
    assert.ok(on.includes(phrase), phrase);
  for (const phrase of [
    "Each mark kind has one meaning",
    "a mark must land on that part",
    "one new mark per sentence",
  ])
    assert.ok(!off.includes(phrase), phrase);
  // The walk-before-ask rules stay with drawing off.
  assert.ok(
    off.includes(
      "Never ask about an exhibit in the same reply that first shows it",
    ),
  );
  assert.ok(off.includes("Hand the turn back at least every three stretches"));
});

test("the example tags in the new drawing text are tags the reader accepts", () => {
  assert.equal(read({ id: "m1", kind: "circle", on: "x1.L1" }).kind, "mark");
  assert.equal(read({ id: "m1", kind: "circle", on: "x1.L1" }).mark.id, "m1");
});

test("the brief carries the B2/B3 mark rules with drawing on and none with it off", () => {
  const rules = [
    "bracket it with a label of three words or fewer, and keep that bracket while you walk the lines inside it",
    "add exactly one row per pass with a single board change",
    "the learner fills the next cell",
    "Keep at most three marks emphasised at once",
    "Start a mark's stroke slightly before the word it points at, never after it",
    "leave on screen no label, arrow, strike, good or bad mark, and no trace row for the pass you are about to ask about or any later pass",
  ];
  const on = tutorInstructions(brief, { drawing: true });
  const off = tutorInstructions(brief, { drawing: false });
  for (const rule of rules) {
    assert.ok(on.includes(rule), rule);
    assert.ok(!off.includes(rule), `off: ${rule}`);
  }
  assert.ok(off.includes("WALKING THROUGH CODE AND FIGURES"));
  assert.ok(!off.includes("\nDRAWING\n"));
  assert.ok(!/re-pulse|\bscribe\b|hint mark/i.test(on));
  assert.ok(new TextEncoder().encode(on).length < 36_000);
});
