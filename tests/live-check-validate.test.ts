import assert from "node:assert/strict";
import test from "node:test";
import {
  QUESTION_TYPES,
  TYPE_RULES,
  countsForMastery,
  covers,
  deixisLint,
  freezeFilter,
  granularity,
  inScope,
  normalisePart,
  normaliseSpeech,
  overlaps,
  parsePart,
  resolveQuestionType,
  speechFilter,
  supportLevel,
  validateAtOpen,
} from "../src/live-check-validate";
import type {
  CheckSpec,
  OpenState,
  QuestionType,
  ValMark,
} from "../src/live-check-validate";

const mark = (
  id: string,
  kind: string,
  on: string | string[],
  extra: Partial<ValMark> = {},
): ValMark => ({ id, kind, colour: "accent", on, ...extra });

const check = (
  questionType: QuestionType,
  extra: Partial<CheckSpec> = {},
): CheckSpec => ({ id: "c1", exhibit: "x2", questionType, ...extra });

const clearedIds = (c: CheckSpec, marks: ValMark[]) =>
  validateAtOpen(c, marks).clear.map((x) => x.id);

// ---------------------------------------------------------------- algebra

test("parsePart reads every part id shape", () => {
  assert.deepEqual(parsePart("x2"), { exhibit: "x2", kind: "exhibit" });
  assert.deepEqual(parsePart("x2.L4"), {
    exhibit: "x2",
    kind: "line",
    lo: 4,
    hi: 4,
  });
  assert.deepEqual(parsePart("x2.L3-L6"), {
    exhibit: "x2",
    kind: "range",
    lo: 3,
    hi: 6,
  });
  assert.deepEqual(parsePart("x2.L4.t3"), {
    exhibit: "x2",
    kind: "token",
    lo: 4,
    hi: 4,
    tok: 3,
  });
  assert.deepEqual(parsePart("x5.r2c3"), {
    exhibit: "x5",
    kind: "cell",
    row: 2,
    col: 3,
  });
  assert.equal(parsePart("x7.gCache")?.kind, "region");
  assert.equal(parsePart("nonsense"), undefined);
});

test("normalisePart gives one spelling", () => {
  assert.equal(normalisePart("X2.l4-l4"), "x2.L4");
  assert.equal(normalisePart("x2.L6-L3"), "x2.L3-L6");
  assert.equal(normalisePart(" x5.R2C3 "), "x5.r2c3");
});

test("covers and overlaps", () => {
  assert.equal(covers("x2", "x2.L4"), true);
  assert.equal(covers("x2.L4", "x2"), false);
  assert.equal(covers("x2.L3-L6", "x2.L4"), true);
  assert.equal(covers("x2.L3-L6", "x2.L5-L8"), false);
  assert.equal(covers("x2.L4", "x2.L4.t3"), true);
  assert.equal(covers("x2.L4.t3", "x2.L4"), false);
  assert.equal(covers("x5.r2", "x5.r2c3"), true);
  assert.equal(covers("x5.r2", "x5.r3c3"), false);
  assert.equal(covers("x2", "x5.L1"), false);
  assert.equal(overlaps("x2.L3-L6", "x2.L5-L8"), true);
  assert.equal(overlaps("x2.L3-L4", "x2.L5-L8"), false);
  assert.equal(overlaps("x2.L4.t1", "x2.L4.t2"), false);
  assert.equal(overlaps("x2.L4.t1", "x2.L4"), true);
  assert.equal(overlaps("x5.r2", "x5.c3"), true);
  assert.equal(overlaps("x7.gA", "x7.gB"), false);
});

test("inScope and granularity", () => {
  assert.equal(inScope("x2.L4", ["x2.L1", "x2.L3-L6"]), true);
  assert.equal(inScope("x2.L7", ["x2.L1", "x2.L3-L6"]), false);
  assert.equal(inScope("x2.L7", []), false);
  assert.equal(granularity("x2"), "exhibit");
  assert.equal(granularity("x2.L3-L6"), "block");
  assert.equal(granularity("x2.L3"), "line");
  assert.equal(granularity("x2.L3.t1"), "token");
  assert.equal(granularity("x5.r2c3"), "token");
});

// ------------------------------------------------- 18 types, clear and keep

interface Case {
  type: QuestionType;
  extra: Partial<CheckSpec>;
  clear: ValMark;
  keep: ValMark;
}

const CASES: Case[] = [
  {
    type: "predict_output",
    extra: { questionParts: ["x2.L5"] },
    clear: mark("a", "circle", "x2.L3"),
    keep: mark("b", "underline", "x2.L5"),
  },
  {
    type: "trace_values",
    extra: { questionParts: ["x2.L2-L6"] },
    clear: mark("a", "highlight", "x2.L4"),
    keep: mark("b", "bracket", "x2.L2-L6"),
  },
  {
    type: "find_bug",
    extra: { searchSpace: ["x2.L2-L8"] },
    clear: mark("a", "box", "x2.L4"),
    keep: mark("b", "box", "x2.L2-L8"),
  },
  {
    type: "fix_located_bug",
    extra: { questionParts: ["x2.L7"], answerParts: ["x2.L7.t2"] },
    clear: mark("a", "underline", "x2.L7.t2"),
    keep: mark("b", "underline", "x2.L7"),
  },
  {
    type: "which_line_slow",
    extra: { searchSpace: ["x2.L1-L6"] },
    clear: mark("a", "underline", "x2.L3"),
    keep: mark("b", "box", "x2.L1-L6"),
  },
  {
    type: "complexity_named_line",
    extra: { questionParts: ["x2.L4"], answerLinks: ["x5.r2c3"] },
    clear: mark("a", "box", "x5.r2c3"),
    keep: mark("b", "underline", "x2.L4"),
  },
  {
    type: "complexity_function",
    extra: { questionParts: ["x2"] },
    clear: mark("a", "underline", "x2.L4"),
    keep: mark("b", "box", "x2"),
  },
  {
    type: "explain_named_line",
    extra: { questionParts: ["x2.L4"], answerParts: ["x2.L2"] },
    clear: mark("a", "underline", "x2.L2"),
    keep: mark("b", "circle", "x2.L4"),
  },
  {
    type: "line_purpose",
    extra: { questionParts: ["x2.L4"] },
    clear: mark("a", "highlight", "x2.L4"),
    keep: mark("b", "underline", "x2.L4"),
  },
  {
    type: "compare_named_options",
    extra: {
      questionParts: ["x2.L2", "x2.L5"],
      optionParts: ["x2.L2", "x2.L5"],
    },
    clear: mark("a", "box", "x2.L9"),
    keep: mark("b", "box", ["x2.L2", "x2.L5"]),
  },
  {
    type: "fill_blank",
    extra: { questionParts: ["x2.L3.t2"] },
    clear: mark("a", "box", "x2.L1"),
    keep: mark("b", "box", "x2.L3.t2"),
  },
  {
    type: "choose_data_structure",
    extra: { questionParts: ["x2.r2"] },
    clear: mark("a", "highlight", "x2.r3"),
    keep: mark("b", "box", "x2.r2"),
  },
  {
    type: "design_tradeoff",
    extra: { questionParts: ["x2.gCache", "x2.gRedis"] },
    clear: mark("a", "box", "x2.gDb"),
    keep: mark("b", "box", "x2.gCache"),
  },
  {
    type: "spot_edge_case",
    extra: { searchSpace: ["x2.L1-L9"] },
    clear: mark("a", "box", "x2.L3"),
    keep: mark("b", "box", "x2.L1-L9"),
  },
  {
    type: "recall_definition",
    extra: {},
    clear: mark("a", "box", "x2"),
    keep: mark("b", "box", "x9"),
  },
  {
    type: "order_steps",
    extra: { searchSpace: ["x2.L1-L5"] },
    clear: mark("a", "bracket", "x2.L1-L2"),
    keep: mark("b", "box", "x2.L1-L5"),
  },
  {
    type: "read_figure_value",
    extra: { questionParts: ["x2.gTick400"] },
    clear: mark("a", "box", "x2.gPoint"),
    keep: mark("b", "underline", "x2.gTick400"),
  },
  {
    type: "identify_region",
    extra: { searchSpace: ["x2"] },
    clear: mark("a", "box", "x2.gDb"),
    keep: mark("b", "box", "x2"),
  },
];

test("the rule table covers every question type", () => {
  assert.deepEqual(Object.keys(TYPE_RULES).sort(), [...QUESTION_TYPES].sort());
  assert.deepEqual(CASES.map((c) => c.type).sort(), [...QUESTION_TYPES].sort());
});

for (const t of CASES) {
  test(`${t.type}: a failing mark is cleared with a V-code reason`, () => {
    const out = validateAtOpen(check(t.type, t.extra), [t.clear]);
    assert.deepEqual(
      out.clear.map((x) => x.id),
      ["a"],
    );
    assert.match(out.clear[0].reason, /^V\d+ /);
    if (TYPE_RULES[t.type].locate) assert.match(out.clear[0].reason, /^V10 /);
  });
  test(`${t.type}: a permitted mark stays`, () => {
    const out = validateAtOpen(check(t.type, t.extra), [t.keep]);
    assert.deepEqual(out.clear, []);
  });
}

test("compare_named_options: equal marks on both options stay, one mark is cleared", () => {
  const c = check("compare_named_options", {
    questionParts: ["x2.L2", "x2.L5"],
    optionParts: ["x2.L2", "x2.L5"],
  });
  assert.deepEqual(
    clearedIds(c, [mark("a", "box", "x2.L2"), mark("b", "box", "x2.L5")]),
    [],
  );
  assert.deepEqual(clearedIds(c, [mark("a", "box", "x2.L2")]), ["a"]);
});

// ----------------------------------------------- V1 to V15: fire and silent

const reasonOf = (c: CheckSpec, m: ValMark, id = m.id) =>
  validateAtOpen(c, [m]).clear.find((x) => x.id === id)?.reason;

const predict = check("predict_output", { questionParts: ["x2.L5"] });

test("V1 verdict colour", () => {
  assert.match(
    reasonOf(predict, mark("a", "box", "x2", { colour: "good" }))!,
    /^V1 /,
  );
  assert.match(
    reasonOf(predict, mark("a", "box", "x2", { colour: "bad" }))!,
    /^V1 /,
  );
  assert.equal(reasonOf(predict, mark("a", "box", "x2.L5")), undefined);
});

test("V2 strike", () => {
  assert.match(reasonOf(predict, mark("a", "strike", "x2.L5"))!, /^V2 /);
  assert.equal(reasonOf(predict, mark("a", "underline", "x2.L5")), undefined);
});

test("V3 arrow, label kind and label text", () => {
  assert.match(
    reasonOf(predict, mark("a", "arrow", "x2.L5", { to: "x2.L2" }))!,
    /^V3 /,
  );
  assert.match(reasonOf(predict, mark("a", "label", "x2.L5"))!, /^V3 /);
  const out = validateAtOpen(predict, [
    mark("a", "underline", "x2.L5", { label: "seen" }),
  ]);
  assert.deepEqual(out.clear, []);
  assert.equal(out.stripLabels.length, 1);
  assert.match(out.stripLabels[0].reason, /^V3 /);
  assert.deepEqual(
    validateAtOpen(predict, [mark("a", "underline", "x2.L5")]).stripLabels,
    [],
  );
});

test("V4 kind and scope", () => {
  assert.match(reasonOf(predict, mark("a", "highlight", "x2.L5"))!, /^V4 /);
  assert.equal(reasonOf(predict, mark("a", "box", "x2.L5")), undefined);
  const scoped = check("explain_named_line", { questionParts: ["x2.L4"] });
  assert.match(
    reasonOf(scoped, mark("a", "underline", "x2.L6"))!,
    /^V4 .*scope/,
  );
  assert.equal(reasonOf(scoped, mark("a", "underline", "x2.L4")), undefined);
});

test("V5 narrowing on locate tasks", () => {
  const c = check("which_line_slow", { searchSpace: ["x2.L1-L6"] });
  assert.match(reasonOf(c, mark("a", "box", "x2.L1-L3"))!, /V5 narrows/);
  assert.equal(reasonOf(c, mark("a", "box", "x2.L1-L6")), undefined);
  assert.equal(reasonOf(c, mark("a", "box", "x2")), undefined);
});

test("V6 touches an unnamed answer part", () => {
  const c = check("explain_named_line", {
    questionParts: ["x2.L4"],
    answerParts: ["x2.L2"],
    locatorScope: ["x2"],
  });
  assert.match(reasonOf(c, mark("a", "underline", "x2.L2"))!, /^V6 /);
  assert.equal(reasonOf(c, mark("a", "underline", "x2.L3")), undefined);
  assert.equal(reasonOf(c, mark("a", "underline", "x2.L4")), undefined);
});

test("V7 granularity", () => {
  const c = check("fix_located_bug", { questionParts: ["x2.L7"] });
  assert.match(reasonOf(c, mark("a", "underline", "x2.L7.t1"))!, /^V7 /);
  assert.equal(reasonOf(c, mark("a", "underline", "x2.L7")), undefined);
});

test("V8 path marks", () => {
  const c = check("predict_output", {
    questionParts: ["x2"],
    locatorKinds: ["circle", "box"],
  });
  assert.match(reasonOf(c, mark("a", "circle", "x2.L5"))!, /^V8 /);
  assert.equal(reasonOf(c, mark("a", "circle", "x2")), undefined);
  assert.match(reasonOf(c, mark("a", "highlight", "x2"))!, /^V4 /);
});

test("V9 answer link", () => {
  const c = check("complexity_named_line", {
    questionParts: ["x2.L4"],
    answerLinks: ["x5.r2c3"],
  });
  assert.match(reasonOf(c, mark("a", "box", "x5.r2"))!, /^V9 /);
  assert.equal(reasonOf(c, mark("a", "box", "x5.r1c1")), undefined);
});

test("V10 atomic clear: the original bug shape", () => {
  const c = check("find_bug", { searchSpace: ["x2.L1-L8"] });
  const marks = [
    mark("bug", "underline", "x2.L4"),
    mark("whole", "box", "x2.L1-L8"),
    mark("other", "box", "x9"),
  ];
  const out = validateAtOpen(c, marks);
  assert.deepEqual(out.clear.map((x) => x.id).sort(), ["bug", "whole"]);
  for (const x of out.clear) assert.match(x.reason, /^V10 /);
  // silent: nothing fails, nothing is cleared
  assert.deepEqual(clearedIds(c, [mark("whole", "box", "x2.L1-L8")]), []);
});

test("a legacy check with no questionType uses the prompt classifier", () => {
  const legacy: CheckSpec = {
    exhibit: "x2",
    prompt: "Which line is wrong?",
    searchSpace: ["x2.L1-L8"],
  };
  assert.equal(resolveQuestionType(legacy), "find_bug");
  assert.equal(
    resolveQuestionType({ exhibit: "x2", prompt: "What does it print?" }),
    "predict_output",
  );
  assert.equal(
    resolveQuestionType({ exhibit: "x2", prompt: "Compare the two versions." }),
    "compare_named_options",
  );
  const out = validateAtOpen(legacy, [mark("bug", "underline", "x2.L4")]);
  assert.match(out.clear[0].reason, /^V10 /);
  assert.equal(out.type, "find_bug");
});

test("V11 hidden rows", () => {
  const c = check("trace_values", {
    questionParts: ["x2"],
    openPolicy: { boardHiddenRows: [3, 4] },
  });
  const out = validateAtOpen(c, []);
  assert.deepEqual(out.hideRows, [3, 4]);
  assert.match(out.rowReasons[0].reason, /^V11 /);
  assert.deepEqual(validateAtOpen(check("trace_values"), []).hideRows, []);
});

test("V12 answer tokens in on-screen text", () => {
  const c = check("complexity_named_line", {
    questionParts: ["x2.L4"],
    answerTokens: ["O(1)"],
  });
  const board = [
    { row: 1, text: "lookup is O of 1" },
    { row: 2, text: "pass two" },
  ];
  const out = validateAtOpen(
    c,
    [mark("a", "underline", "x2.L4", { label: "O(1)" })],
    {
      board,
      screenText: [{ id: "cap", text: "constant time" }],
    },
  );
  assert.deepEqual(out.hideRows, [1]);
  assert.match(out.rowReasons[0].reason, /^V12 /);
  assert.match(out.hideText[0].reason, /^V12 /);
  assert.match(out.stripLabels[0].reason, /^V12 /);
  const clean = validateAtOpen(c, [], {
    board: [{ row: 2, text: "pass two" }],
    screenText: [{ id: "cap", text: "a set" }],
  });
  assert.deepEqual(clean.hideRows, []);
  assert.deepEqual(clean.hideText, []);
});

test("V13 symmetry of compared options", () => {
  const c = check("compare_named_options", {
    questionParts: ["x2.L2", "x2.L5"],
    optionParts: ["x2.L2", "x2.L5"],
  });
  const odd = validateAtOpen(c, [
    mark("a", "box", "x2.L2"),
    mark("b", "underline", "x2.L5"),
  ]);
  assert.deepEqual(odd.clear.map((x) => x.id).sort(), ["a", "b"]);
  assert.match(odd.clear[0].reason, /^V13 /);
  assert.deepEqual(
    clearedIds(c, [mark("a", "box", "x2.L2"), mark("b", "box", "x2.L5")]),
    [],
  );
  assert.deepEqual(clearedIds(c, []), []);
});

test("V15 open book", () => {
  const c = check("recall_definition", { answerTokens: ["amortised"] });
  const screenText = [{ id: "t", text: "Amortised cost spreads work" }];
  const closed = validateAtOpen(c, [], { screenText });
  assert.match(closed.hideText[0].reason, /^V15 /);
  const open = validateAtOpen({ ...c, openBook: true }, [], { screenText });
  assert.deepEqual(open.hideText, []);
});

test("locators missing at open are placed once, invalid ones are a problem", () => {
  const c = check("fix_located_bug", {
    questionParts: ["x2.L7"],
    preOpenMarks: [{ on: "x2.L7", kind: "underline" }],
  });
  assert.deepEqual(validateAtOpen(c, []).locators, [
    { id: "loc:x2.L7:underline", on: "x2.L7", kind: "underline" },
  ]);
  assert.deepEqual(
    validateAtOpen(c, [mark("a", "underline", "x2.L7")]).locators,
    [],
  );
  const bad = validateAtOpen(
    { ...c, preOpenMarks: [{ on: "x2.L7", kind: "circle" }] },
    [],
  );
  assert.deepEqual(bad.locators, []);
  assert.equal(bad.problems.length, 1);
});

// ------------------------------------------------------------ freezeFilter

const open = (extra: Partial<OpenState> = {}): OpenState => ({
  validatedLocators: [{ on: "x2.L4", kind: "underline" }],
  helpRequestedSinceLastRung: false,
  lastLearnerUtterance: "I think it is three one three",
  ...extra,
});
const frozen = check("line_purpose", {
  questionParts: ["x2.L4"],
  openPolicy: { allowRepulse: true, allowScribe: true },
});

test("freezeFilter re-pulse", () => {
  const ok = freezeFilter(
    { type: "mark", kind: "underline", on: "x2.L4" },
    frozen,
    open(),
  );
  assert.equal(ok.allow, true);
  assert.equal(ok.exception, "repulse");
  assert.equal(
    freezeFilter({ type: "mark", kind: "box", on: "x2.L4" }, frozen, open())
      .allow,
    false,
  );
  assert.equal(
    freezeFilter(
      { type: "mark", kind: "underline", on: "x2.L5" },
      frozen,
      open(),
    ).allow,
    false,
  );
  assert.equal(
    freezeFilter(
      { type: "mark", kind: "underline", on: "x2.L4" },
      { ...frozen, openPolicy: { allowRepulse: false } },
      open(),
    ).allow,
    false,
  );
});

test("freezeFilter scribe is verbatim (V14)", () => {
  const ok = freezeFilter(
    { type: "board", text: "three, one, three" },
    frozen,
    open(),
  );
  assert.equal(ok.exception, "scribe");
  const no = freezeFilter(
    { type: "board", text: "three one four" },
    frozen,
    open(),
  );
  assert.equal(no.allow, false);
  assert.match(no.reason, /^V14 /);
  const off = freezeFilter(
    { type: "board", text: "three one three" },
    { ...frozen, openPolicy: {} },
    open(),
  );
  assert.equal(off.allow, false);
});

test("freezeFilter point-rung hint mark", () => {
  const rung = { rung: "point", marks: ["x2.L6"] };
  const state = open({
    lastRequestedRung: rung,
    helpRequestedSinceLastRung: true,
  });
  const ok = freezeFilter(
    { type: "mark", kind: "box", on: "x2.L6" },
    frozen,
    state,
  );
  assert.equal(ok.exception, "hint");
  assert.equal(ok.support, "hinted");
  const cases = [
    { op: { type: "mark", kind: "box", on: "x2.L7" } as const, state },
    {
      op: { type: "mark", kind: "box", on: "x2.L6" } as const,
      state: open({ lastRequestedRung: rung }),
    },
    { op: { type: "mark", kind: "arrow", on: "x2.L6" } as const, state },
    {
      op: { type: "mark", kind: "box", on: "x2.L6", colour: "bad" } as const,
      state,
    },
    {
      op: { type: "mark", kind: "box", on: "x2.L6", label: "hi" } as const,
      state,
    },
    {
      op: { type: "mark", kind: "box", on: "x2.L6" } as const,
      state: open({
        lastRequestedRung: { rung: "teach", marks: ["x2.L6"] },
        helpRequestedSinceLastRung: true,
      }),
    },
  ];
  for (const t of cases) {
    const r = freezeFilter(t.op, frozen, t.state);
    assert.equal(r.allow, false);
    assert.match(r.reason, /^E14 /);
  }
});

// ------------------------------------------------------------ speechFilter

const speak = check("line_purpose", {
  questionParts: ["x2.L4"],
  answerTokens: ["O(n)", "hash set"],
});

test("speechFilter answer tokens after normalisation", () => {
  for (const s of [
    "It is O of n.",
    "Say big O n for that.",
    "A HASH SET does it.",
  ]) {
    const r = speechFilter(s, speak);
    assert.equal(r.drop, true, s);
    assert.equal(r.list, "answer_token");
  }
  assert.equal(
    speechFilter("Think about the hashing idea.", speak).drop,
    false,
  );
  assert.equal(speechFilter("The seen set grows.", speak).drop, false);
  assert.equal(normaliseSpeech("big O n"), "o(n)");
  assert.equal(normaliseSpeech("O of n"), "o(n)");
});

test("speechFilter evaluative phrases, only while a check is open", () => {
  for (const p of [
    "close",
    "almost",
    "look again",
    "not quite",
    "exactly",
    "right",
    "correct",
    "nope",
    "on the right track",
  ]) {
    const r = speechFilter(`Well, ${p} there.`, speak);
    assert.equal(r.drop, true, p);
    assert.equal(r.list, "evaluative");
    assert.equal(r.match, p);
  }
  assert.equal(speechFilter("Take your time.", speak).drop, false);
  assert.equal(
    speechFilter("Closely read the closed form.", speak).drop,
    false,
  );
  assert.equal(
    speechFilter("Turn to the right side of the table.", speak).drop,
    false,
  );
  // context rule: "close the file" is dropped only while a check is open
  assert.equal(speechFilter("Then close the file.", speak).drop, true);
  assert.equal(
    speechFilter("Then close the file.", speak, { open: false }).drop,
    false,
  );
  assert.equal(
    speechFilter("That is almost O(n).", speak, { open: false }).drop,
    false,
  );
});

test("speechFilter parts outside questionParts", () => {
  const r = speechFilter("Look at line five.", speak);
  assert.equal(r.drop, true);
  assert.equal(r.list, "out_of_scope");
  assert.equal(r.match, "x2.L5");
  assert.equal(speechFilter("Look at line four.", speak).drop, false);
  assert.equal(speechFilter("Lines 3 to 6 matter.", speak).drop, true);
  assert.equal(speechFilter("The part at x2.L9 matters.", speak).drop, true);
  assert.equal(
    speechFilter("Look at line four.", speak, { open: false }).drop,
    false,
  );
});

test("speechFilter exempts hint text at the requested rung", () => {
  const rung = {
    rung: "bottom_out",
    text: "It is O of n because of line five.",
  };
  assert.equal(
    speechFilter("It is O of n because of line five.", speak).drop,
    true,
  );
  assert.equal(
    speechFilter("It is O of n because of line five.", speak, {
      requestedRung: rung,
    }).drop,
    false,
  );
  assert.equal(
    speechFilter("It is O of n.", speak, {
      requestedRung: { rung: "point", text: "Look at the name." },
    }).drop,
    true,
  );
});

// -------------------------------------------------------------- deixisLint

test("deixisLint inserts an accent underline with no check open", () => {
  const fixes = deixisLint("Now line four does the test.", [], null, {
    exhibit: "x2",
  });
  assert.deepEqual(fixes, [
    {
      insert: { kind: "underline", colour: "accent", on: "x2.L4" },
      beforeWord: 1,
    },
  ]);
  const row = deixisLint("Row two holds the cost.", [], undefined, {
    exhibit: "x5",
  });
  assert.deepEqual(row, [
    {
      insert: { kind: "underline", colour: "accent", on: "x5.r2" },
      beforeWord: 0,
    },
  ]);
  const named = deixisLint("The membership test is slow.", [], null, {
    exhibit: "x2",
    names: [{ name: "membership test", part: "x2.L4" }],
  });
  assert.equal(named.length, 1);
  assert.equal("insert" in named[0] && named[0].insert.kind, "underline");
});

test("deixisLint inserts nothing when marked or when a check is open", () => {
  assert.deepEqual(
    deixisLint("Now line four does the test.", [{ on: "x2.L4" }], null, {
      exhibit: "x2",
    }),
    [],
  );
  assert.deepEqual(
    deixisLint("Now line four does the test.", [], speak, { exhibit: "x2" }),
    [],
  );
  const wrong = deixisLint("Now line four.", [{ on: "x2.L9" }], null, {
    exhibit: "x2",
  });
  assert.equal(wrong.length, 1);
});

test("deixisLint logs a bare this, here, that or these", () => {
  assert.deepEqual(deixisLint("Look at this.", [], null), [
    { log: "bare_deixis" },
  ]);
  assert.deepEqual(deixisLint("Look at this.", [{ on: "x2.L1" }], null), []);
  assert.deepEqual(deixisLint("Look at this.", [], speak), []);
  assert.deepEqual(deixisLint("Walk the loop.", [], null), []);
});

// ------------------------------------------------------------ supportLevel

test("supportLevel takes the worst event; only two levels count", () => {
  assert.equal(supportLevel([]), "independent");
  assert.equal(supportLevel(["repulse"]), "relocated");
  assert.equal(
    supportLevel(["repulse", { type: "hint", rung: "point" }]),
    "hinted",
  );
  assert.equal(supportLevel(["hint_mark"]), "hinted");
  assert.equal(supportLevel([{ type: "hint", rung: "teach" }]), "prompted");
  assert.equal(
    supportLevel([
      { type: "hint", rung: "point" },
      { type: "hint", rung: "bottom_out" },
      "repulse",
    ]),
    "bottomed_out",
  );
  assert.equal(
    supportLevel([{ type: "hint", rung: "bottom_out" }, "void_leaked"]),
    "void_leaked",
  );
  assert.equal(countsForMastery("independent"), true);
  assert.equal(countsForMastery("relocated"), true);
  for (const l of [
    "hinted",
    "prompted",
    "bottomed_out",
    "void_leaked",
  ] as const)
    assert.equal(countsForMastery(l), false);
});
