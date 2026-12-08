import assert from "node:assert/strict";
import test from "node:test";
import {
  CLASSROOM_FORMAT,
  CLASSROOM_LIMITS,
  CLASSROOM_METHODS,
  PHOTO_MAX,
  SLIDE_BLOCK_KINDS,
  slideBlockText,
  dropSlideBlock,
  normalizeDeck,
  numbersIn,
  renderProblems,
  normalizeTeacherReply,
  parseScript,
  slidePlainText,
} from "../scripts/lib/classroom-schema.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const words = (n: string) =>
  `This is the narration for ${n}, spoken in plain words.`;
const prose = (text: string) => ({ kind: "prose", text });

const deck = (): J => ({
  v: 1,
  title: "How a queue works",
  summary: "First in, first out.",
  minutes: 8,
  methods: ["worked-example", "predict-trace"],
  slides: [
    {
      id: "intro",
      title: "Why queues",
      blocks: [],
      script: words("the intro"),
    },
    {
      id: "idea",
      title: "The idea",
      blocks: [
        prose("Oldest leaves first."),
        { kind: "callout", tone: "key-idea", text: "FIFO." },
      ],
      script: `Look at the rule. [[show 0]] The oldest item leaves first. [[show 1]] That is called FIFO.`,
      check: {
        kind: "short",
        prompt: "Which item leaves first?",
        answer: "The oldest one.",
      },
    },
    {
      id: "example",
      title: "An example",
      blocks: [prose("Three people line up.")],
      script: `[[show 0]] ${words("the example")}`,
      check: {
        kind: "choice",
        prompt: "Who is served first?",
        options: [
          { id: "first", text: "The first to arrive" },
          { id: "last", text: "The last to arrive" },
        ],
        correctId: "first",
        answer: "The first to arrive is served first.",
      },
    },
    {
      id: "recap",
      title: "Recap",
      blocks: [],
      script: words("the recap"),
    },
  ],
});

test("the limits and slide block kinds are as designed", () => {
  assert.equal(CLASSROOM_LIMITS.bytes, 64_000);
  assert.deepEqual([...CLASSROOM_LIMITS.slides], [3, 14]);
  assert.equal(CLASSROOM_LIMITS.blocksPerSlide, 6);
  assert.deepEqual([...CLASSROOM_LIMITS.script], [40, 1800]);
  assert.deepEqual([...CLASSROOM_LIMITS.checks], [2, 5]);
  assert.equal(CLASSROOM_LIMITS.turnText, 1500);
  assert.equal(CLASSROOM_LIMITS.learnerText, 2000);
  assert.equal(CLASSROOM_LIMITS.history, 6);
  assert.deepEqual(
    [...SLIDE_BLOCK_KINDS],
    ["prose", "callout", "code", "board", "svg", "table", "steps", "photo"],
  );
});

test("the format text carries the rules and only the slide block kinds", () => {
  for (const needle of [
    "[[show N]]",
    "0-based",
    "at least 2 and at most 5 checks",
    "The first slide has no check",
    "never write knowledge, complete, outcome, help, mastery, findings, closes or resolved",
    '{"kind":"prose"',
    '{"kind":"steps"',
    '{"kind":"board"',
    '{"kind":"svg"',
    '{"kind":"photo"',
    '"shows"',
    'never write an "svg" key',
    "Ops allowed here",
  ])
    assert.ok(CLASSROOM_FORMAT.includes(needle), needle);
  for (const kind of ["diagram", "predict", "recall"])
    assert.ok(!CLASSROOM_FORMAT.includes(`{"kind":"${kind}"`), kind);
});

test("parseScript removes marks and spaces the words once", () => {
  const parsed = parseScript(
    "Look here [[show 0]] this is a list [[ show 1 ]]and that is next.",
  );
  assert.equal(parsed.spoken, "Look here this is a list and that is next.");
  assert.deepEqual(parsed.parts, [
    { text: "Look here" },
    { text: "this is a list", show: 0 },
    { text: "and that is next.", show: 1 },
  ]);
  assert.deepEqual(parsed.marks, [
    { block: 0, offset: 10 },
    { block: 1, offset: 25 },
  ]);
  for (const mark of parsed.marks)
    assert.ok(
      parsed.spoken
        .slice(mark.offset)
        .startsWith(mark.block === 0 ? "this" : "and"),
    );
});

test("parseScript glues no words, leaves no double space and omits an empty opening", () => {
  const glued = parseScript("one[[show 0]]two   [[show 1]]   three");
  assert.equal(glued.spoken, "one two three");
  assert.deepEqual(glued.marks, [
    { block: 0, offset: 4 },
    { block: 1, offset: 8 },
  ]);
  const opening = parseScript("[[show 0]] Start here.");
  assert.equal(opening.spoken, "Start here.");
  assert.deepEqual(opening.parts, [{ text: "Start here.", show: 0 }]);
  assert.deepEqual(opening.marks, [{ block: 0, offset: 0 }]);
  assert.deepEqual(parseScript("   plain words only  "), {
    spoken: "plain words only",
    parts: [{ text: "plain words only" }],
    marks: [],
  });
});

test("adjacent marks give an empty part and share an offset", () => {
  const parsed = parseScript("Intro. [[show 0]][[show 1]] Both appear.");
  assert.equal(parsed.spoken, "Intro. Both appear.");
  assert.deepEqual(parsed.parts, [
    { text: "Intro." },
    { text: "", show: 0 },
    { text: "Both appear.", show: 1 },
  ]);
  assert.deepEqual(parsed.marks, [
    { block: 0, offset: 7 },
    { block: 1, offset: 7 },
  ]);
});

test("a malformed mark throws", () => {
  for (const script of [
    "Hello [[show x]] there",
    "Hello [[foo]] there",
    "Hello [[show -1]] there",
    "Hello [[show 1.5]] there",
    "Hello [[Show 1]] there",
    "Hello [[  show 1]] there",
    "Hello [[show]] there",
    "Hello [[show 1 there",
  ])
    assert.throws(() => parseScript(script), /mark|bracket/, script);
});

test("normalizeDeck accepts a valid deck and rebuilds it", () => {
  const { deck: out, dropped } = normalizeDeck(deck());
  assert.deepEqual(dropped, []);
  assert.equal(out.slides.length, 4);
  assert.equal(out.slides.filter((s) => s.check).length, 2);
  assert.equal(
    out.slides[1].script,
    "Look at the rule. [[show 0]] The oldest item leaves first. [[show 1]] That is called FIFO.",
  );
  assert.deepEqual(Object.keys(out), [
    "v",
    "title",
    "summary",
    "minutes",
    "slides",
    "methods",
  ]);
  assert.deepEqual(out.methods, ["worked-example", "predict-trace"]);
  assert.equal(out.slides[2].check?.kind, "choice");
});

test("normalizeDeck requires 1-6 distinct known methods", () => {
  refuses((d) => {
    delete d.methods;
  }, /methods must be a list of 1-6/);
  refuses((d) => {
    d.methods = [];
  }, /methods must be a list of 1-6/);
  refuses((d) => {
    d.methods = [
      "worked-example",
      "predict-trace",
      "faded-example",
      "parsons",
      "write-it",
      "trace-table",
      "whiteboard",
    ];
  }, /methods must be a list of 1-6/);
  refuses((d) => {
    d.methods = ["worked-example", "worked-example"];
  }, /methods repeats worked-example/);
  refuses((d) => {
    d.methods = ["lecture"];
  }, /methods must each be one of/);
  refuses((d) => {
    d.methods = "worked-example";
  }, /methods must be a list of 1-6/);
  const input = deck();
  input.methods = [...CLASSROOM_METHODS];
  input.methods.length = 6;
  assert.equal(normalizeDeck(input).deck.methods?.length, 6);
  assert.ok(
    CLASSROOM_FORMAT.includes('"methods":[1-6 distinct teaching methods'),
  );
  for (const method of CLASSROOM_METHODS)
    assert.ok(CLASSROOM_FORMAT.includes(method), method);
});

test("normalizeDeck drops unknown slide keys and carries no stray fields", () => {
  const input = deck();
  input.slides[0].mood = "loud";
  const { deck: out } = normalizeDeck(input);
  assert.deepEqual(Object.keys(out.slides[0]), [
    "id",
    "title",
    "blocks",
    "script",
  ]);
});

const refuses = (change: (d: J) => void, pattern: RegExp) => {
  const input = deck();
  change(input);
  assert.throws(() => normalizeDeck(input), pattern);
};

test("normalizeDeck enforces mark coverage and order", () => {
  refuses((d) => {
    d.slides[1].script =
      "Look at the rule. [[show 0]] The oldest leaves first and that is all.";
  }, /no \[\[show 1\]\] mark/);
  refuses((d) => {
    d.slides[1].script =
      "Look at the rule. [[show 1]] The oldest leaves first. [[show 0]] That is called FIFO.";
  }, /block 0 before block 1/);
  refuses((d) => {
    d.slides[1].script =
      "Look at the rule. [[show 0]] The oldest leaves first. [[show 0]] That is called FIFO.";
  }, /more than once/);
  refuses((d) => {
    d.slides[1].script =
      "Look at the rule. [[show 0]] The oldest leaves first. [[show 1]] That is [[show 2]] called FIFO.";
  }, /block 2, which does not exist/);
  refuses((d) => {
    d.slides[0].script = `${words("the intro")} [[show 0]] extra`;
  }, /block 0, which does not exist/);
  refuses((d) => {
    d.slides[1].script =
      "Look at the rule. [[show x]] The oldest leaves first.";
  }, /not a valid mark/);
});

test("normalizeDeck enforces the check rules", () => {
  refuses((d) => {
    d.slides[0].check = { kind: "short", prompt: "Q?", answer: "A." };
  }, /first slide must have no check/);
  refuses((d) => {
    delete d.slides[2].check;
  }, /needs 2-5 checks \(it has 1\)/);
  refuses((d) => {
    d.slides[2].check.correctId = "missing";
  }, /correctId does not name an option/);
  refuses((d) => {
    d.slides[2].check.options[1].id = "first";
  }, /is repeated/);
  refuses((d) => {
    d.slides[2].check.options = [d.slides[2].check.options[0]];
  }, /options must hold 2-4 items/);
  refuses((d) => {
    d.slides[2].check.options[0].id = "Bad Id";
  }, /option id must be lowercase/);
  refuses((d) => {
    d.slides[1].check.answer = "";
  }, /answer must be 1-1500 characters/);
  refuses((d) => {
    d.slides[1].check.kind = "essay";
  }, /short or choice/);
  const many = deck();
  for (const extra of ["a-one", "a-two", "a-three", "a-four"])
    many.slides.push({
      id: extra,
      title: "More",
      blocks: [],
      script: words(extra),
      check: { kind: "short", prompt: "Q?", answer: "A." },
    });
  assert.throws(() => normalizeDeck(many), /needs 2-5 checks \(it has 6\)/);
});

test("normalizeDeck enforces core fields, keys and limits", () => {
  refuses((d) => {
    d.extra = 1;
  }, /unknown top-level key/);
  for (const key of [
    "knowledge",
    "complete",
    "outcome",
    "help",
    "mastery",
    "findings",
    "closes",
    "resolved",
  ])
    refuses(
      (d) => {
        d[key] = true;
      },
      new RegExp(`must not contain "${key}"`),
    );
  refuses((d) => {
    d.v = 2;
  }, /v must be 1/);
  refuses((d) => {
    d.title = "ab";
  }, /title must be 3-100/);
  refuses((d) => {
    d.minutes = 2;
  }, /minutes must be an integer 3-25/);
  refuses((d) => {
    d.slides[1].id = "Bad Id";
  }, /slide 2 id must be lowercase/);
  refuses((d) => {
    d.slides[2].id = "idea";
  }, /slide id idea is repeated/);
  refuses((d) => {
    d.slides = d.slides.slice(0, 2);
  }, /slides must hold 3-14 items/);
  refuses((d) => {
    d.slides[0].script = "Too short.";
  }, /script must be 40-1800 characters/);
  refuses((d) => {
    d.slides[0].script = "word ".repeat(400);
  }, /script must be/);
  refuses((d) => {
    d.slides[0].blocks = Array.from({ length: 7 }, () => prose("x"));
  }, /more than 6 blocks/);
  refuses((d) => {
    d.slides[0].title = "Bad\u0007title";
  }, /control character/);
  refuses((d) => {
    d.slides[0].title = "Bad\u202Etitle";
  }, /bidirectional/);
});

test("a deck larger than the byte limit is refused", () => {
  const input = deck();
  input.slides = [];
  for (let at = 0; at < 14; at += 1)
    input.slides.push({
      id: `slide-${at}`,
      title: "Big",
      blocks: Array.from({ length: 6 }, (_, b) => ({
        kind: "code",
        language: "text",
        code: Array.from({ length: 60 }, () => `${b}`.repeat(39)).join("\n"),
      })),
      script: `${[0, 1, 2, 3, 4, 5].map((b) => `[[show ${b}]] ${words("big")}`).join(" ")}`,
      ...(at === 1 || at === 2
        ? { check: { kind: "short", prompt: "Q?", answer: "A." } }
        : {}),
    });
  assert.throws(() => normalizeDeck(input), /larger than 64000 bytes/);
});

test("a predict block is dropped and the later marks are renumbered", () => {
  const input = deck();
  input.slides[1].blocks = [
    prose("Oldest leaves first."),
    {
      kind: "predict",
      prompt: "Who goes first?",
      options: [
        { id: "a", text: "A" },
        { id: "b", text: "B" },
      ],
      correctId: "a",
      explanation: "A.",
    },
    { kind: "callout", tone: "key-idea", text: "FIFO." },
  ];
  input.slides[1].script =
    "Look at the rule. [[show 0]] The oldest leaves first. [[show 1]] Guess who goes first. [[show 2]] That is called FIFO.";
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:predict: /);
  assert.deepEqual(
    out.slides[1].blocks.map((b) => b.kind),
    ["prose", "callout"],
  );
  assert.equal(
    out.slides[1].script,
    "Look at the rule. [[show 0]] The oldest leaves first. Guess who goes first. [[show 1]] That is called FIFO.",
  );
  const parsed = parseScript(out.slides[1].script);
  assert.equal(
    parsed.spoken,
    "Look at the rule. The oldest leaves first. Guess who goes first. That is called FIFO.",
  );
  assert.deepEqual(parsed.marks, [
    { block: 0, offset: 18 },
    { block: 1, offset: 65 },
  ]);
});

test("an invalid optional block and a dropped prose block are dropped, not fatal", () => {
  const input = deck();
  input.slides[1].blocks = [
    { kind: "callout", tone: "loud", text: "x" },
    { kind: "prose", text: "" },
  ];
  input.slides[1].script =
    "Look at the rule. [[show 0]] The oldest leaves first. [[show 1]] That is called FIFO.";
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 2);
  assert.deepEqual(out.slides[1].blocks, []);
  assert.equal(
    out.slides[1].script,
    "Look at the rule. The oldest leaves first. That is called FIFO.",
  );
  const kinds = deck();
  kinds.slides[0].blocks = [{ kind: "diagram" }, { kind: "recall" }, 4];
  kinds.slides[0].script = `[[show 0]] [[show 1]] [[show 2]] ${words("it")}`;
  const result = normalizeDeck(kinds);
  assert.equal(result.dropped.length, 3);
  assert.equal(result.deck.slides[0].script, words("it"));
});

test("normalizeTeacherReply requires a verdict exactly for a check", () => {
  assert.deepEqual(
    normalizeTeacherReply(
      { text: "Right.", resume: "continue", verdict: "right" },
      "check",
    ),
    { text: "Right.", resume: "continue", verdict: "right" },
  );
  assert.deepEqual(
    normalizeTeacherReply(
      { text: "Because.", resume: "repeat-slide", resolved: false },
      "question",
    ),
    { text: "Because.", resume: "repeat-slide", resolved: false },
  );
  assert.deepEqual(
    normalizeTeacherReply(
      { text: "Ok.", resume: "continue", resolved: true, requestId: "r1" },
      "question",
    ),
    { text: "Ok.", resume: "continue", resolved: true },
  );
  for (const verdict of ["right", "partly", "not-yet"])
    assert.equal(
      normalizeTeacherReply({ text: "t", resume: "continue", verdict }, "check")
        .verdict,
      verdict,
    );
  assert.throws(
    () => normalizeTeacherReply({ text: "t", resume: "continue" }, "check"),
    /needs a verdict/,
  );
  assert.throws(
    () =>
      normalizeTeacherReply(
        { text: "t", resume: "continue", verdict: "great" },
        "check",
      ),
    /needs a verdict/,
  );
  assert.throws(
    () =>
      normalizeTeacherReply(
        { text: "t", resume: "continue", verdict: "right", resolved: true },
        "question",
      ),
    /question reply has no verdict/,
  );
});

test("normalizeTeacherReply needs resolved for a question and refuses it for a check", () => {
  const base = { text: "Does that clear it up?", resume: "continue" };
  for (const resolved of [true, false])
    assert.equal(
      normalizeTeacherReply({ ...base, resolved }, "question").resolved,
      resolved,
    );
  for (const bad of [undefined, "true", 1, null])
    assert.throws(
      () => normalizeTeacherReply({ ...base, resolved: bad }, "question"),
      /needs resolved/,
    );
  assert.throws(
    () =>
      normalizeTeacherReply(
        { ...base, verdict: "right", resolved: true },
        "check",
      ),
    /check reply has no resolved/,
  );
  assert.equal(
    "resolved" in normalizeTeacherReply({ ...base, verdict: "right" }, "check"),
    false,
  );
});

test("normalizeTeacherReply checks text and resume and refuses recording keys", () => {
  const ok = { text: "Fine.", resume: "continue", resolved: true };
  for (const bad of [
    { ...ok, text: "" },
    { ...ok, text: "   " },
    { ...ok, text: 4 },
    { ...ok, text: "x".repeat(CLASSROOM_LIMITS.turnText + 1) },
    { ...ok, resume: "skip" },
    { text: "Fine." },
  ])
    assert.throws(() => normalizeTeacherReply(bad, "question"));
  assert.equal(
    normalizeTeacherReply(
      { ...ok, text: "x".repeat(CLASSROOM_LIMITS.turnText) },
      "question",
    ).text.length,
    CLASSROOM_LIMITS.turnText,
  );
  for (const key of ["knowledge", "complete", "outcome", "help", "extra"])
    assert.throws(
      () => normalizeTeacherReply({ ...ok, [key]: true }, "question"),
      /a classroom reply records nothing/,
      key,
    );
  assert.throws(() => normalizeTeacherReply("text", "question"));
  assert.throws(() => normalizeTeacherReply(null, "question"));
});

test("slidePlainText gives the spoken words and the shown text", () => {
  const { deck: out } = normalizeDeck(deck());
  assert.deepEqual(slidePlainText(out.slides[1]), {
    spoken:
      "Look at the rule. The oldest item leaves first. That is called FIFO.",
    shown: "Oldest leaves first.\n\n[key idea] FIFO.",
  });
  assert.deepEqual(slidePlainText(out.slides[0]), {
    spoken: words("the intro"),
    shown: "",
  });
  const long = structuredClone(out.slides[1]);
  long.blocks = [prose("y".repeat(2400)), prose("z".repeat(2400))] as J;
  long.script = `[[show 0]] [[show 1]] ${words("long")}`;
  const clipped = slidePlainText(long);
  assert.equal(clipped.shown.length, 4000);
  assert.ok(clipped.shown.endsWith("…"));
});

test("a slide method is kept, and a slide without one has no method key", () => {
  const input = deck();
  input.slides[1].method = "analogy";
  const { deck: out } = normalizeDeck(input);
  assert.equal(out.slides[1].method, "analogy");
  assert.deepEqual(Object.keys(out.slides[1]), [
    "id",
    "title",
    "blocks",
    "script",
    "method",
    "check",
  ]);
  assert.ok(!("method" in out.slides[0]));
});

test("an invalid slide method is refused and a null one is dropped", () => {
  refuses((d) => {
    d.slides[1].method = "lecture";
  }, /slide idea method must be one of worked-example/);
  refuses((d) => {
    d.slides[1].method = 3;
  }, /slide idea method must be one of/);
  const input = deck();
  input.slides[1].method = null;
  const { deck: out } = normalizeDeck(input);
  assert.ok(!("method" in out.slides[1]));
  assert.deepEqual(out.methods, ["worked-example", "predict-trace"]);
});

test("deck.methods is the declared list then each new slide method, once, in slide order", () => {
  const input = deck();
  input.slides[0].method = "whiteboard";
  input.slides[1].method = "predict-trace";
  input.slides[2].method = "analogy";
  input.slides[3].method = "whiteboard";
  assert.deepEqual(normalizeDeck(input).deck.methods, [
    "worked-example",
    "predict-trace",
    "whiteboard",
    "analogy",
  ]);
  // The declared list is still limited to 1-6, but the result may hold all 10.
  const full = deck();
  full.methods = CLASSROOM_METHODS.slice(0, 6);
  full.slides[0].method = CLASSROOM_METHODS[9];
  full.slides[1].method = CLASSROOM_METHODS[8];
  full.slides[2].method = CLASSROOM_METHODS[7];
  full.slides[3].method = CLASSROOM_METHODS[6];
  assert.deepEqual(normalizeDeck(full).deck.methods, [
    ...CLASSROOM_METHODS.slice(0, 6),
    "smaller-steps",
    "analogy",
    "contrast-case",
    "whiteboard",
  ]);
  assert.equal(normalizeDeck(full).deck.methods?.length, 10);
  refuses((d) => {
    d.methods = [...CLASSROOM_METHODS].slice(0, 7);
  }, /methods must be a list of 1-6/);
});

test("a deck without slide methods keeps its declared methods unchanged", () => {
  const input = deck();
  input.methods = ["parsons", "write-it"];
  const { deck: out } = normalizeDeck(input);
  assert.deepEqual(out.methods, ["parsons", "write-it"]);
  assert.ok(out.slides.every((entry) => !("method" in entry)));
});

test("the format documents the slide method and that the app adds it to deck.methods", () => {
  assert.ok(
    CLASSROOM_FORMAT.includes(
      '"method"?:the one teaching method the slide is built around, one of the methods above; required on every slide except the first and the last',
    ),
  );
  assert.ok(CLASSROOM_FORMAT.includes("the app adds every slide method to it"));
});

const SENTENCE =
  "Today: the core Python containers and what each operation costs. Then complexity, a loop invariant, edge-case tests, and two short coding tasks.";
const LABEL_80 = "x".repeat(CLASSROOM_LIMITS.labelChars);
const dropScript =
  "Look at the rule. [[show 0]] The oldest leaves first. [[show 1]] Guess who goes first. [[show 2]] That is called FIFO.";

test("the label limit is 80 and the format tells the writer", () => {
  assert.equal(CLASSROOM_LIMITS.labelChars, 80);
  assert.ok(SENTENCE.length > 80);
  assert.ok(
    CLASSROOM_FORMAT.includes(
      "a short label or key term of at most 80 characters",
    ),
  );
  assert.ok(!CLASSROOM_FORMAT.includes("title-only"));
  assert.ok(
    CLASSROOM_FORMAT.includes("an agenda, if any, is spoken, never shown"),
  );
  assert.ok(CLASSROOM_FORMAT.includes("say it in the script"));
});

test("a long prose block is dropped with its mark; the slide survives", () => {
  const input = deck();
  input.slides[1].blocks = [
    prose("Oldest leaves first."),
    prose(SENTENCE),
    { kind: "callout", tone: "key-idea", text: "FIFO." },
  ];
  input.slides[1].script = dropScript;
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:prose: /);
  assert.equal(out.slides.length, 4);
  assert.deepEqual(out.slides[1].blocks, [
    prose("Oldest leaves first."),
    { kind: "callout", tone: "key-idea", text: "FIFO." },
  ]);
  assert.equal(
    out.slides[1].script,
    "Look at the rule. [[show 0]] The oldest leaves first. Guess who goes first. [[show 1]] That is called FIFO.",
  );
  const parsed = parseScript(out.slides[1].script);
  assert.deepEqual(
    parsed.marks.map((m) => m.block),
    [0, 1],
  );
});

test("a long callout block is dropped and later marks are renumbered", () => {
  const input = deck();
  input.slides[1].blocks = [
    { kind: "callout", tone: "watch-out", text: SENTENCE },
    prose("Oldest leaves first."),
    { kind: "callout", tone: "key-idea", text: "FIFO." },
  ];
  input.slides[1].script = dropScript;
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/0:callout: /);
  assert.deepEqual(
    out.slides[1].blocks.map((b) => b.kind),
    ["prose", "callout"],
  );
  assert.equal(
    out.slides[1].script,
    "Look at the rule. The oldest leaves first. [[show 0]] Guess who goes first. [[show 1]] That is called FIFO.",
  );
});

test("an 80-character label is kept and an 81-character one is dropped", () => {
  const input = deck();
  input.slides[1].blocks = [
    prose(LABEL_80),
    { kind: "callout", tone: "key-idea", text: LABEL_80 },
    prose(`${LABEL_80}y`),
  ];
  input.slides[1].script = dropScript;
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/2:prose: /);
  assert.deepEqual(out.slides[1].blocks, [
    prose(LABEL_80),
    { kind: "callout", tone: "key-idea", text: LABEL_80 },
  ]);
  assert.equal(
    out.slides[1].script,
    "Look at the rule. [[show 0]] The oldest leaves first. [[show 1]] Guess who goes first. That is called FIFO.",
  );
});

test("code blocks longer than the label limit are kept", () => {
  const code = Array.from({ length: 10 }, (_, i) => `line_${i} = ${i} * 2`)
    .join("\n")
    .padEnd(400, " ");
  assert.ok(code.length > CLASSROOM_LIMITS.labelChars);
  const input = deck();
  input.slides[1].blocks = [
    { kind: "code", language: "python", code },
    prose(SENTENCE),
  ];
  input.slides[1].script =
    "Look at the code. [[show 0]] The oldest leaves first. [[show 1]] That is called FIFO.";
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.deepEqual(
    out.slides[1].blocks.map((b) => b.kind),
    ["code"],
  );
  assert.equal((out.slides[1].blocks[0] as J).code.length > 80, true);
  assert.equal(
    out.slides[1].script,
    "Look at the code. [[show 0]] The oldest leaves first. That is called FIFO.",
  );
});

const codeBlock = (language: string, code: string, builds?: unknown) => ({
  kind: "code",
  language,
  code,
  ...(builds === undefined ? {} : { builds }),
});
const buildsScript =
  "Look at the code. [[show 0]] First we start the function here. [[show 1]] Then we add the return line. [[show 2]] Last comes a closing remark.";
const withBlocks = (blocks: J[], script = buildsScript) => {
  const input = deck();
  input.slides[1].blocks = blocks;
  input.slides[1].script = script;
  return normalizeDeck(input);
};

test("the format and types describe builds", () => {
  assert.ok(
    CLASSROOM_FORMAT.includes(
      '"builds"?:true on a code block shows it in place of the previous code block on the slide, revealing its new lines one at a time',
    ),
  );
});

test("builds:true after a code block of the same language is kept", () => {
  const { deck: out, dropped } = withBlocks([
    codeBlock("python", "def f(x):\n    pass"),
    codeBlock("python", "def f(x):\n    return x", true),
    codeBlock("python", "def f(x):\n    return x + 1", true),
  ]);
  assert.deepEqual(dropped, []);
  const blocks = out.slides[1].blocks as J[];
  assert.equal(blocks.length, 3);
  assert.ok(!("builds" in blocks[0]));
  assert.equal(blocks[1].builds, true);
  assert.equal(blocks[2].builds, true);
  assert.equal(out.slides[1].script, buildsScript);
});

test("builds on the first code block of a slide is dropped, the block kept", () => {
  const { deck: out, dropped } = withBlocks([
    prose("A label."),
    codeBlock("python", "x = 1", true),
    codeBlock("python", "x = 1\ny = 2", true),
  ]);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:code: .*builds/);
  const blocks = out.slides[1].blocks as J[];
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["prose", "code", "code"],
  );
  assert.ok(!("builds" in blocks[1]));
  assert.equal(blocks[1].code, "x = 1");
  assert.equal(blocks[2].builds, true);
  assert.equal(out.slides[1].script, buildsScript);
});

test("builds after a code block of another language is dropped", () => {
  const { deck: out, dropped } = withBlocks([
    codeBlock("python", "x = 1"),
    codeBlock("javascript", "const x = 1;", true),
    codeBlock("javascript", "const x = 1;\nconst y = 2;", true),
  ]);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:code: /);
  const blocks = out.slides[1].blocks as J[];
  assert.equal(blocks.length, 3);
  assert.ok(!("builds" in blocks[1]));
  assert.equal(blocks[2].builds, true);
});

test("a non-true builds value is removed silently", () => {
  for (const value of [false, "yes", 1, null, {}]) {
    const { deck: out, dropped } = withBlocks([
      codeBlock("python", "x = 1"),
      codeBlock("python", "x = 1\ny = 2", value),
      codeBlock("python", "x = 1\ny = 2\nz = 3"),
    ]);
    assert.deepEqual(dropped, [], String(value));
    const blocks = out.slides[1].blocks as J[];
    assert.equal(blocks.length, 3);
    assert.ok(!("builds" in blocks[1]), String(value));
  }
});

test("marks renumber correctly when a block is dropped among builds blocks", () => {
  const { deck: out, dropped } = withBlocks([
    codeBlock("python", "def f(x):\n    pass"),
    prose(SENTENCE),
    codeBlock("python", "def f(x):\n    return x", true),
  ]);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:prose: /);
  const blocks = out.slides[1].blocks as J[];
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ["code", "code"],
  );
  assert.equal(blocks[1].builds, true);
  assert.equal(
    out.slides[1].script,
    "Look at the code. [[show 0]] First we start the function here. Then we add the return line. [[show 1]] Last comes a closing remark.",
  );
  assert.deepEqual(
    parseScript(out.slides[1].script).marks.map((m) => m.block),
    [0, 1],
  );
});

const GOOD_SVG =
  '<svg viewBox="0 0 10 10"><text x="1" y="5">Heart</text></svg>';
const svgBlock = (extra: J = {}) => ({
  kind: "svg",
  alt: "A heart with four chambers.",
  caption: "The heart",
  shows: "A heart with its four chambers labelled.",
  ...extra,
});

test("an svg block is valid pending, kept when its svg is safe", () => {
  const input = deck();
  input.slides[1].blocks = [
    prose("Heart"),
    svgBlock(),
    svgBlock({ svg: GOOD_SVG }),
  ];
  input.slides[1].script =
    "Look at the heart. [[show 0]] A label. [[show 1]] The heart is drawn later. [[show 2]] And here it is.";
  const { deck: out, dropped } = normalizeDeck(input);
  assert.deepEqual(dropped, []);
  const [, pending, drawn] = out.slides[1].blocks as J[];
  assert.equal(pending.kind, "svg");
  assert.equal("svg" in pending, false);
  assert.equal(drawn.svg, GOOD_SVG);
  assert.equal(out.slides[1].script, input.slides[1].script);
  assert.deepEqual(normalizeDeck(out), { deck: out, dropped: [] });
});

test("an unsafe svg block is dropped, its mark removed and later marks renumbered", () => {
  const input = deck();
  input.slides[1].blocks = [
    prose("Heart"),
    svgBlock({ svg: '<svg viewBox="0 0 1 1"><script>x</script></svg>' }),
    { kind: "callout", tone: "key-idea", text: "Four chambers." },
  ];
  input.slides[1].script =
    "Look at the heart. [[show 0]] A label. [[show 1]] The drawing. [[show 2]] Four chambers.";
  const { deck: out, dropped } = normalizeDeck(input);
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], /^idea\/1:svg: /);
  assert.deepEqual(
    out.slides[1].blocks.map((b) => b.kind),
    ["prose", "callout"],
  );
  assert.equal(
    out.slides[1].script,
    "Look at the heart. [[show 0]] A label. The drawing. [[show 1]] Four chambers.",
  );
});

test("an svg block's shown text is its alt, caption and the words in the drawing", () => {
  const input = deck();
  input.slides[1].blocks = [svgBlock({ svg: GOOD_SVG })];
  input.slides[1].script =
    "Look at the heart. [[show 0]] This is the heart and its four chambers.";
  const { deck: out } = normalizeDeck(input);
  const { shown } = slidePlainText(out.slides[1]);
  assert.match(shown, /A heart with four chambers\./);
  assert.match(shown, /Caption: The heart/);
  assert.match(shown, /Heart/);
});

test("dropSlideBlock removes a block and its mark, renumbers, and does not mutate", () => {
  const slide = {
    id: "idea",
    title: "Idea",
    blocks: [prose("a"), svgBlock(), prose("c")],
    script:
      "Start here. [[show 0]] First words. [[show 1]] Middle words. [[show 2]] Last words.",
  } as J;
  const copy = JSON.parse(JSON.stringify(slide));
  const out = dropSlideBlock(slide, 1);
  assert.deepEqual(slide, copy, "the input is not changed");
  assert.notEqual(out, slide);
  assert.deepEqual(
    out.blocks.map((b: J) => b.kind),
    ["prose", "prose"],
  );
  assert.equal(
    out.script,
    "Start here. [[show 0]] First words. Middle words. [[show 1]] Last words.",
  );
  assert.equal(
    dropSlideBlock(slide, 0).script,
    "Start here. First words. [[show 0]] Middle words. [[show 1]] Last words.",
  );
  assert.equal(
    dropSlideBlock(slide, 2).script,
    "Start here. [[show 0]] First words. [[show 1]] Middle words. Last words.",
  );
  const unchanged = dropSlideBlock(slide, 9);
  assert.deepEqual(unchanged, slide);
  assert.notEqual(unchanged.blocks, slide.blocks);
  const only = dropSlideBlock(
    {
      id: "one",
      title: "One",
      blocks: [svgBlock()],
      script: "Hello [[show 0]] there friend.",
    } as J,
    0,
  );
  assert.deepEqual(only.blocks, []);
  assert.equal(only.script, "Hello there friend.");
  assert.doesNotThrow(() => parseScript(only.script));
});

// ---------------------------------------------------------------------------
// Every hard problem at once, and the soft lint
// ---------------------------------------------------------------------------

const thrown = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected a throw");
};

test("a deck with several faults throws all of them in one message", () => {
  const input = deck();
  input.slides[1].script = "[[show 0]] hi [[show 1]] ok"; // slide 2: script length
  input.slides[1].blocks.push(prose("Extra")); // slide 2: block 2 never marked
  input.slides[2].method = "not-a-method"; // slide 3
  input.slides[2].check.correctId = "nowhere"; // slide 3
  input.minutes = 99;
  const message = thrown(() => normalizeDeck(input));
  assert.match(message, /5 problems|problems; fix every one/);
  assert.match(message, /slide 2: slide idea script must be 40-1800/);
  assert.match(message, /slide 2: slide idea has no \[\[show/);
  assert.match(message, /slide 3: slide example method must be one of/);
  assert.match(message, /slide 3: slide example correctId/);
  assert.match(message, /minutes must be an integer 3-25/);
});

test("one fault is still reported as its own sentence", () => {
  const input = deck();
  input.slides[1].script = "[[show 0]] hi [[show 1]] ok";
  const message = thrown(() => normalizeDeck(input));
  assert.doesNotMatch(message, /fix every one/);
  assert.match(message, /^slide 2: slide idea script must be/);
});

test("problems are grouped by rule and capped with an 'and N more' line", () => {
  const input = deck();
  const slide = input.slides[1];
  input.slides = [input.slides[0]];
  // 14 slides, each with its own bad script: one rule, one line.
  for (let n = 0; n < 13; n++)
    input.slides.push({
      ...slide,
      id: `s-${n}`,
      script: "[[show 0]] hi [[show 1]] ok",
    });
  const grouped = thrown(() => normalizeDeck(input));
  assert.match(grouped, /and 10 more of this kind/);
  assert.equal(grouped.split(" | ").length, 1); // one rule, one line
  // More than twelve kinds of problem: the cap line counts the rest.
  const many = Array.from({ length: 20 }, (_, i) => ({
    rule: `rule-${i}`,
    slide: i + 1,
    message: `fault ${i}`,
  }));
  const text = renderProblems(many);
  assert.equal(text.split(" | ").length, 13);
  assert.match(text, /and 8 more kinds of problem beyond those listed/);
  assert.match(text, /\(12\) slide 12: fault 11/);
  assert.doesNotMatch(text, /fault 12\b/);
});

test("a dropped block is no hard problem without the lint, a hard one on a first attempt", () => {
  const input = deck();
  input.slides[1].blocks[0] = { kind: "prose", text: "x".repeat(200) };
  const plain = normalizeDeck(input);
  assert.equal(plain.dropped.length, 1);
  assert.equal("lint" in plain, false);
  const first = thrown(() => normalizeDeck(input, { final: false }));
  assert.match(first, /slide 2 block 0: a prose block was dropped/);
  const last = normalizeDeck(input, { final: true });
  assert.equal(last.dropped.length, 1);
});

const text = (id: string, x: number, y: number, t: string, extra = {}) => ({
  id,
  type: "text",
  x,
  y,
  text: t,
  ...extra,
});
const boardBlock = (elements: unknown[], alt = "A figure") => ({
  kind: "board",
  alt,
  change: { ops: [{ op: "add", elements }] },
});
const withFigure = (block: J, script?: string) => {
  const input = deck();
  input.slides[1].blocks = [block, ...input.slides[1].blocks];
  input.slides[1].script = script ?? input.slides[1].script;
  // The marks name block 0 first, then the two that follow.
  input.slides[1].script = `[[show 0]] Look at the picture. [[show 1]] The oldest item leaves first. [[show 2]] That is called FIFO.`;
  return input;
};

test("the layout lint: a first attempt reports overlaps, a final attempt drops only the text", () => {
  const input = withFigure(
    boardBlock([
      text("a", 100, 100, "cache hit"),
      text("b", 110, 102, "miss"),
      { id: "r", type: "rect", x: 300, y: 300, w: 120, h: 60, label: "queue" },
    ]),
  );
  assert.doesNotThrow(() => normalizeDeck(input)); // no lint without the flag
  const first = thrown(() => normalizeDeck(input, { final: false }));
  assert.match(
    first,
    /slide 2 block 0: board block 0: text "cache hit" \(a\) overlaps text "miss" \(b\)/,
  );
  const last = normalizeDeck(input, { final: true });
  const kept = last.deck.slides[1].blocks[0] as J;
  assert.deepEqual(
    kept.change.ops[0].elements.map((e: J) => e.id),
    ["a", "r"],
  );
  assert.equal(
    last.deck.slides[1].blocks.length,
    3,
    "the figure and its siblings stay",
  );
});

test("the layout lint never empties a figure or drops a shape", () => {
  const onlyText = withFigure(
    boardBlock([
      text("a", 100, 100, "same spot"),
      text("b", 100, 100, "same spot"),
    ]),
  );
  const kept = normalizeDeck(onlyText, { final: true }).deck.slides[1]
    .blocks[0] as J;
  assert.deepEqual(
    kept.change.ops[0].elements.map((e: J) => e.id),
    ["a"],
  );
  // Far too wide to be moved or shrunk inside the canvas (a figure that is
  // only a little out is fitted by the app instead).
  const offShape = withFigure(
    boardBlock([
      { id: "l", type: "rect", x: 0, y: 10, w: 100, h: 40 },
      { id: "r", type: "rect", x: 900, y: 10, w: 300, h: 40 },
    ]),
  );
  assert.match(
    thrown(() => normalizeDeck(offShape, { final: false })),
    /rect r reaches .* outside the 960x600 canvas/,
  );
  const shape = normalizeDeck(offShape, { final: true }).deck.slides[1]
    .blocks[0] as J;
  assert.deepEqual(
    shape.change.ops[0].elements.map((e: J) => e.id),
    ["l", "r"],
  );
});

test("a well laid out figure passes the lint on every attempt", () => {
  const ok = withFigure(
    boardBlock([
      { id: "r", type: "rect", x: 100, y: 100, w: 200, h: 60, label: "queue" },
      text("t", 100, 300, "front"),
      text("u", 100, 320, "back"),
    ]),
  );
  assert.doesNotThrow(() => normalizeDeck(ok, { final: false }));
  assert.deepEqual(normalizeDeck(ok, { final: true }).lint, []);
});

test("numbersIn normalises written numbers", () => {
  assert.deepEqual([...numbersIn("2 million")], ["2000000"]);
  assert.deepEqual([...numbersIn("2,000,000")], ["2000000"]);
  assert.deepEqual([...numbersIn("two million")], ["2000000"]);
  assert.ok(numbersIn("0.50").has("0.5"));
  assert.ok(numbersIn("half of it").has("0.5"));
  assert.ok(numbersIn("twenty-five percent").has("25"));
  assert.ok(numbersIn("a hundred").has("100"));
  assert.equal(numbersIn("the n1 and v2 names").size, 0);
  assert.ok(numbersIn("O(n log n) on 450 items").has("450"));
});

// A board figure with one label that writes `cell`, for the grounding lint.
const gboard = (cell: string) =>
  boardBlock([text("a", 100, 100, `small ${cell}`)], "A size and its steps.");
const spoken = (say: string) =>
  `[[show 0]] ${say} [[show 1]] The oldest item leaves first. [[show 2]] That is called FIFO.`;
const grounded = (block: J, say: string) => {
  const input = withFigure(block);
  input.slides[1].script = spoken(say);
  return input;
};

test("the grounding lint: a figure's number must be said or shown on the slide", () => {
  const input = grounded(
    gboard("450"),
    "Here is a table of how the cost grows.",
  );
  const first = thrown(() => normalizeDeck(input, { final: false }));
  assert.match(first, /slide 2 block 0: board block 0 writes the number 450/);
  assert.doesNotMatch(first, /small/, "the model's own words are not echoed");
  // On the final attempt the figure and the number stay.
  const last = normalizeDeck(input, { final: true });
  assert.equal(last.deck.slides[1].blocks.length, 3);
  assert.match(last.lint?.join("\n") ?? "", /writes the number 450/);
});

test("the grounding lint accepts a number the script says in other words", () => {
  for (const say of [
    "It takes 450 steps.",
    "It takes four hundred fifty steps.".replace("four hundred fifty", "450"),
    "It takes 450 steps",
  ])
    assert.doesNotThrow(
      () => normalizeDeck(grounded(gboard("450"), say), { final: false }),
      say,
    );
  assert.doesNotThrow(() =>
    normalizeDeck(grounded(gboard("2,000,000"), "That is two million steps."), {
      final: false,
    }),
  );
  assert.doesNotThrow(() =>
    normalizeDeck(grounded(gboard("0.5"), "Half of the steps are saved."), {
      final: false,
    }),
  );
  // Another block of the slide grounds it too: a code literal read aloud.
  const withCode = grounded(gboard("1024"), "Here is the table.");
  withCode.slides[1].blocks.push({
    kind: "code",
    language: "python",
    code: "size = 1024",
  });
  withCode.slides[1].script += " [[show 3]] The code sets it.";
  assert.doesNotThrow(() => normalizeDeck(withCode, { final: false }));
});

test("the grounding lint ignores single digits and never checks a table", () => {
  assert.doesNotThrow(() =>
    normalizeDeck(grounded(gboard("3"), "A table of steps."), { final: false }),
  );
  // A table's cells are content the learner reads on screen (a trace column,
  // a spec of calls and results), so the script need not recite them.
  const trace = grounded(
    {
      kind: "table",
      columns: ["i", "prefix[i]"],
      rows: [
        ["0", "0"],
        ["5", "14"],
        ["6", "3.14159"],
      ],
    },
    "Here is the prefix column.",
  );
  assert.doesNotThrow(() => normalizeDeck(trace, { final: false }));
  assert.deepEqual(normalizeDeck(trace, { final: true }).lint, []);
  const board = grounded(
    boardBlock([text("a", 100, 100, "cost 12 ms")]),
    "A picture of the cost.",
  );
  assert.match(
    thrown(() => normalizeDeck(board, { final: false })),
    /board block 0 writes the number 12/,
  );
  const spokenIt = grounded(
    boardBlock([text("a", 100, 100, "cost 12 ms")]),
    "It costs 12 milliseconds.",
  );
  assert.doesNotThrow(() => normalizeDeck(spokenIt, { final: false }));
});

test("the grounding lint ignores a bars figure's own tick numbers, not its labels", () => {
  const bars = (label: string) => ({
    kind: "board",
    alt: "Two jobs on a timeline.",
    change: {
      ops: [
        {
          op: "bars",
          id: "jobs",
          rows: [
            { id: "a", label: "job A", spans: [{ start: 0, end: 45, label }] },
          ],
        },
      ],
    },
  });
  // The axis ticks 0, 10 ... 40 come from the app, so the script need not say them.
  assert.doesNotThrow(() =>
    normalizeDeck(grounded(bars("A"), "Job A runs 45 seconds."), {
      final: false,
    }),
  );
  assert.match(
    thrown(() =>
      normalizeDeck(grounded(bars("A 77"), "Job A runs 45 seconds."), {
        final: false,
      }),
    ),
    /board block 0 writes the number 77/,
  );
});

test("the grounding lint ignores bars labels that write their own span or mark values", () => {
  // The classroom-8 slide: interval endpoints written on the spans themselves.
  const intervals = (label: string) => ({
    kind: "board",
    alt: "Two intervals on a number line.",
    change: {
      ops: [
        {
          op: "bars",
          id: "cis",
          rows: [
            { id: "a", label: "Result A", spans: [{ start: -0.3, end: 1.1, label: "-0.3 to +1.1" }] }, // prettier-ignore
            { id: "c", label: "Result C", spans: [{ start: 0.2, end: 0.4, label }] }, // prettier-ignore
          ],
          axis: { from: -1, to: 2, step: 0.5 },
          marks: [{ at: 0.5, label: "+0.5 worth shipping" }],
        },
      ],
    },
  });
  assert.doesNotThrow(() =>
    normalizeDeck(grounded(intervals("+0.2 to +0.4"), "Read each interval."), {
      final: false,
    }),
  );
  // A number that is not the span's own value still has to be said.
  assert.match(
    thrown(
      () =>
      normalizeDeck(grounded(intervals("+0.2 to +0.4, lift 0.3"), "Read each interval."), { final: false }), // prettier-ignore
    ),
    /board block 0 writes the number 0\.3/,
  );
});

test("a kept code block whose builds:true was ignored is not reported as dropped", () => {
  const input = deck();
  input.slides[1].blocks = [
    { kind: "code", language: "python", code: "x = 1", builds: true },
    ...input.slides[1].blocks,
  ];
  input.slides[1].script = `[[show 0]] Here is some code. [[show 1]] The oldest item leaves first. [[show 2]] That is called FIFO.`;
  const message = thrown(() => normalizeDeck(input, { final: false }));
  assert.match(message, /builds:true/);
  assert.match(message, /block was kept/);
  assert.doesNotMatch(message, /code block was dropped/);
  const last = normalizeDeck(input, { final: true });
  assert.equal(last.deck.slides[1].blocks[0].kind, "code");
});

test("dropping a shown block keeps closing punctuation against the word before", () => {
  const input = deck();
  input.slides[1].blocks[0] = { kind: "prose", text: "x".repeat(200) };
  input.slides[1].script = `This is the picture [[show 0]], and that is the code. [[show 1]] That is called FIFO.`;
  const { deck: out } = normalizeDeck(input);
  assert.match(
    out.slides[1].script,
    /This is the picture, and that is the code/,
  );
  assert.doesNotMatch(out.slides[1].script, / ,/);
});

const PIC = {
  id: `pic-${"a1".repeat(16)}`,
  mediaType: "image/jpeg",
  width: 1024,
  height: 768,
  description: "A rack of servers in a data centre.",
  credit: "Jane Doe, CC BY 4.0, via Wikimedia Commons",
};
const photoBlock = (extra: J = {}) => ({
  kind: "photo",
  alt: "A data centre aisle.",
  search: "data centre server racks",
  shows: "Rows of server racks in a data centre aisle.",
  ...extra,
});
const withPhotos = (blocks: J[]): J => {
  const input = deck();
  input.slides[1].blocks = blocks;
  input.slides[1].script = `Look at this slide together. ${blocks.map((_, i) => `[[show ${i}]] Part ${i} is here in the room.`).join(" ")}`;
  return input;
};
const kept = (extra: J): J =>
  normalizeDeck(withPhotos([photoBlock(extra)])).deck.slides[1].blocks[0];
const rejectsPhoto = (extra: J, pattern: RegExp) => {
  const { dropped } = normalizeDeck(withPhotos([photoBlock(extra)]));
  assert.equal(dropped.length, 1);
  assert.match(dropped[0], pattern);
};

test("photo is a slide kind with a format line, never a lesson kind", () => {
  assert.equal(PHOTO_MAX, 2);
  assert.ok(SLIDE_BLOCK_KINDS.includes("photo"));
  assert.ok(CLASSROOM_FORMAT.includes('Never write a "picture" key'));
});

test("a photo block is valid without a picture", () => {
  const input = withPhotos([photoBlock({ caption: "A data centre" })]);
  const { deck: out, dropped } = normalizeDeck(input);
  assert.deepEqual(dropped, []);
  assert.deepEqual(out.slides[1].blocks[0], {
    kind: "photo",
    alt: "A data centre aisle.",
    caption: "A data centre",
    search: "data centre server racks",
    shows: "Rows of server racks in a data centre aisle.",
  });
  assert.deepEqual(normalizeDeck(out), { deck: out, dropped: [] });
});

test("a photo block with a picture keeps exactly its metadata", () => {
  const out = kept({ picture: { ...PIC, extra: "x" }, stray: 1 });
  assert.deepEqual(out.picture, PIC);
  assert.equal("stray" in out, false);
  const noCredit = kept({ picture: { ...PIC, credit: undefined } });
  assert.equal("credit" in noCredit.picture, false);
});

test("photo bounds: alt, search, shows, caption", () => {
  assert.equal(kept({ alt: "a".repeat(240) }).alt.length, 240);
  assert.equal(kept({ search: "s".repeat(100) }).search.length, 100);
  assert.equal(kept({ shows: "w".repeat(400) }).shows.length, 400);
  assert.equal(kept({ caption: "c".repeat(160) }).caption.length, 160);
  rejectsPhoto({ alt: "a".repeat(241) }, /^idea\/0:photo: /);
  rejectsPhoto({ alt: "" }, /photo/);
  rejectsPhoto({ search: "s".repeat(101) }, /photo search/);
  rejectsPhoto({ search: "" }, /photo search/);
  rejectsPhoto({ shows: "w".repeat(401) }, /photo shows/);
  rejectsPhoto({ shows: "" }, /photo shows/);
  rejectsPhoto({ caption: "c".repeat(161) }, /photo caption/);
});

test("photo picture bounds: id, type, size, description, credit", () => {
  const picture = (extra: J) => ({ picture: { ...PIC, ...extra } });
  assert.equal(kept(picture({ width: 10000, height: 1 })).picture.width, 10000);
  assert.equal(
    kept(picture({ description: "d".repeat(400) })).picture.description.length,
    400,
  );
  assert.equal(
    kept(picture({ credit: "c".repeat(240) })).picture.credit.length,
    240,
  );
  rejectsPhoto(picture({ id: "pic-123" }), /picture id/);
  rejectsPhoto(picture({ id: `pic-${"A".repeat(32)}` }), /picture id/);
  rejectsPhoto(picture({ id: `pic-${"a".repeat(33)}` }), /picture id/);
  rejectsPhoto(picture({ id: `../${"a".repeat(36)}` }), /picture id/);
  rejectsPhoto(picture({ mediaType: "image/gif" }), /mediaType/);
  rejectsPhoto(picture({ mediaType: "image/svg+xml" }), /mediaType/);
  rejectsPhoto(picture({ width: 0 }), /width/);
  rejectsPhoto(picture({ width: 10001 }), /width/);
  rejectsPhoto(picture({ height: 1.5 }), /height/);
  rejectsPhoto(picture({ height: "5" }), /height/);
  rejectsPhoto(picture({ description: "" }), /description/);
  rejectsPhoto(picture({ description: "d".repeat(401) }), /description/);
  rejectsPhoto(picture({ credit: "c".repeat(241) }), /credit/);
  rejectsPhoto({ picture: "pic" }, /picture must be an object/);
});

test("more than 2 photos in a class is a problem, 2 is fine", () => {
  const two = normalizeDeck(withPhotos([photoBlock(), photoBlock()]));
  assert.equal(
    two.deck.slides[1].blocks.filter((b) => b.kind === "photo").length,
    2,
  );
  const three = withPhotos([photoBlock(), photoBlock()]);
  three.slides[2].blocks = [photoBlock()];
  three.slides[2].script =
    "Here is more for you. [[show 0]] And the rest of it is here.";
  assert.throws(() => normalizeDeck(three), /3 photo blocks; at most 2/);
});

test("a photo's shown text is Photo: alt, then the picture description", () => {
  assert.equal(
    slideBlockText(photoBlock() as J),
    "Photo: A data centre aisle.",
  );
  assert.equal(
    slideBlockText(photoBlock({ picture: PIC }) as J),
    "Photo: A data centre aisle.. A rack of servers in a data centre.",
  );
  const out = normalizeDeck(withPhotos([photoBlock({ picture: PIC })])).deck
    .slides[1];
  const { shown } = slidePlainText(out);
  assert.ok(shown.includes("Photo: A data centre aisle."));
  assert.ok(shown.includes("A rack of servers in a data centre."));
  assert.ok(!shown.includes("server racks in a data centre aisle"));
  assert.ok(!shown.includes("data centre server racks"));
});

test("dropSlideBlock removes a photo, its mark and renumbers the rest", () => {
  const input = withPhotos([prose("Label"), photoBlock(), prose("After")]);
  input.slides[1].script =
    "Look at this slide. [[show 0]] A label. [[show 1]] The photo. [[show 2]] After it, we go on.";
  const out = normalizeDeck(input).deck.slides[1];
  const dropped = dropSlideBlock(out, 1);
  assert.deepEqual(
    dropped.blocks.map((b) => b.kind),
    ["prose", "prose"],
  );
  assert.equal(
    dropped.script,
    "Look at this slide. [[show 0]] A label. The photo. [[show 1]] After it, we go on.",
  );
});
