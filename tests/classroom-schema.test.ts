import assert from "node:assert/strict";
import test from "node:test";
import {
  CLASSROOM_FORMAT,
  CLASSROOM_LIMITS,
  CLASSROOM_METHODS,
  SLIDE_BLOCK_KINDS,
  normalizeDeck,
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
    ["prose", "callout", "code", "board", "table", "steps"],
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
      blocks: Array.from({ length: 6 }, (_, b) => prose(`${b}`.repeat(2400))),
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
      { text: "Because.", resume: "repeat-slide" },
      "question",
    ),
    { text: "Because.", resume: "repeat-slide" },
  );
  assert.deepEqual(
    normalizeTeacherReply(
      { text: "Ok.", resume: "continue", requestId: "r1" },
      "question",
    ),
    { text: "Ok.", resume: "continue" },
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
        { text: "t", resume: "continue", verdict: "right" },
        "question",
      ),
    /question reply has no verdict/,
  );
});

test("normalizeTeacherReply checks text and resume and refuses recording keys", () => {
  const ok = { text: "Fine.", resume: "continue" };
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
