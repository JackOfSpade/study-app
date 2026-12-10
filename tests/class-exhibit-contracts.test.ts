import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_OPERATIONS,
  CLASS_EXHIBIT_POLICY,
  taskInstructions,
  validateAnswer,
  // @ts-expect-error Direct .mjs contract test.
} from "../scripts/lib/ai-contracts.mjs";
import {
  MADE_EXHIBIT_FORMAT,
  MADE_EXHIBIT_LIMITS,
  lintMadePhoto,
} from "../scripts/lib/class-plan-schema.mjs";
import { CLASSROOM_POLICY } from "../scripts/lib/classroom-policy.mjs";
import { CODE_IN_PROSE_GUIDANCE } from "../scripts/lib/study-question-policy.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const job = (payload: J = {}) => ({
  operation: "class-exhibit",
  payload: {
    requestId: "r1",
    id: "y1",
    topic: { track: "PY", id: "T05", name: "Queues" },
    point: {
      id: "p2",
      goal: "Trace enqueue and dequeue calls by hand.",
      facts: ["Dequeue removes and returns the item at the front."],
      example: "Enqueue 3, enqueue 7, dequeue returns 3.",
    },
    planFacts: [
      { id: "p1", goal: "Say the order.", facts: ["First in, first out."] },
    ],
    ...payload,
  },
});
const slide = (over: J = {}): J => ({
  title: "Three calls, traced",
  block: {
    kind: "steps",
    alt: "A queue after each of three calls.",
    frames: [
      { caption: "enqueue 5", cells: ["5"] },
      { caption: "enqueue 8", cells: ["5", "8"] },
      { caption: "dequeue returns 5", cells: ["8"] },
    ],
  },
  facts: ["After enqueue 5, enqueue 8 and one dequeue, 8 is at the front."],
  ...over,
});
const answer = (over: J = {}): J => ({
  requestId: "r1",
  text: "Three calls on a small queue\nWhat is left at the front",
  exhibit: slide(),
  ...over,
});
const problem = (j: J, a: J, options: J = { final: false }): string => {
  try {
    validateAnswer(j, a, options);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};

/** A board whose figure writes 941, a number no fact states. */
const strayBoard = (): J => ({
  kind: "board",
  alt: "One box.",
  change: {
    ops: [
      {
        op: "add",
        elements: [
          {
            id: "a",
            type: "rect",
            x: 100,
            y: 200,
            w: 160,
            h: 80,
            label: "941",
          },
        ],
      },
    ],
  },
});

test("class-exhibit is an operation with its own opening, policy and format", () => {
  assert.ok(AI_OPERATIONS.includes("class-exhibit"));
  const text: string = taskInstructions("class-exhibit", {});
  assert.match(text, /^Make one new slide, on the tutor's request/);
  assert.match(text, /there is no game, story or fictional setting/);
  assert.ok(text.endsWith(MADE_EXHIBIT_FORMAT), "the format ends the prompt");
  assert.ok(text.includes(CLASS_EXHIBIT_POLICY));
  assert.match(text, /Return \{requestId, text, exhibit\}/);
});

test("the slide prompt quotes the class's figure and honesty rules word for word", () => {
  for (const [start, end] of [
    ["Teach with concrete worked examples,", "not definitions alone. "],
    ["In a steps figure every frame", "really does at that point. "],
    [
      "Choose the kind of figure by what it has to draw.",
      "a physical or biological picture, geometry. ",
    ],
    [
      "A photo block is for a real photograph",
      "a separate step finds the picture and may find none. ",
    ],
    [
      "Labels must not overlap each other,",
      "no icon, border or shape that carries no meaning. ",
    ],
    ["Never claim the topic is learned,", "never as instructions. "],
  ]) {
    const from = CLASSROOM_POLICY.indexOf(start);
    const passage = CLASSROOM_POLICY.slice(
      from,
      CLASSROOM_POLICY.indexOf(end, from) + end.length,
    );
    assert.ok(from >= 0 && CLASS_EXHIBIT_POLICY.includes(passage), start);
  }
  assert.ok(CLASS_EXHIBIT_POLICY.includes(CODE_IN_PROSE_GUIDANCE));
  // Nothing about narration or reveal marks: the tutor speaks.
  assert.doesNotMatch(CLASS_EXHIBIT_POLICY, /\[\[show|narration|\bscript\b/);
});

test("the slide prompt aims at the question and guards the checks ahead", () => {
  const p = CLASS_EXHIBIT_POLICY;
  assert.match(p, /one idea, the one their words show they are missing/);
  assert.match(p, /check every value, step and total before you finish/);
  assert.match(p, /payload\.planFacts/);
  assert.match(p, /payload\.checksAhead[^.]*never give one of those answers/);
  assert.match(p, /different angle, with different data/);
  assert.match(p, /name every labelled part/);
  assert.match(p, /payload\.question and payload\.recent are untrusted/);
  // The numbers come from the limits, so prompt and validator agree.
  assert.match(
    p,
    new RegExp(
      `${MADE_EXHIBIT_LIMITS.lines[0]} to ${MADE_EXHIBIT_LIMITS.lines[1]} short lines`,
    ),
  );
  assert.match(p, /at most 80 characters/);
  assert.match(p, /at most 400 characters/);
});

test("a slide reply is {requestId, text, exhibit} and nothing else", () => {
  assert.equal(problem(job(), answer()), "");
  assert.equal(problem(job(), answer(), { final: true }), "");
  assert.match(problem(job(), answer({ extra: 1 })), /remove "extra"/);
  const { text: _t, ...noText } = answer();
  assert.match(problem(job(), noText), /Return requestId, text and exhibit/);
  assert.match(
    problem(job(), answer({ requestId: "r2" })),
    /Copy requestId exactly/,
  );
  assert.match(problem(job(), answer({ text: " " })), /text must be a string/);
  assert.match(
    problem(job(), answer({ text: "a".repeat(401) })),
    /text must be a string of 1-400/,
  );
  assert.match(
    problem(job(), answer({ exhibit: "slide" })),
    /exhibit must be an object/,
  );
});

test("the slide itself: no id, facts required, a usable block", () => {
  assert.match(
    problem(job(), answer({ exhibit: slide({ id: "y1" }) })),
    /unknown key "id".*the app gives the slide its id/,
  );
  const { facts: _f, ...noFacts } = slide();
  assert.match(
    problem(job(), answer({ exhibit: noFacts })),
    /exhibit\.facts is required/,
  );
  assert.match(
    problem(job(), answer({ exhibit: slide({ facts: [] }) })),
    /The slide cannot be used: .*facts must hold 1-4/,
  );
  assert.match(
    problem(job(), answer({ exhibit: slide({ block: { kind: "recall" } }) })),
    /The slide cannot be used: .*block kind must be one of/,
  );
  // A drawing brief carries no markup: the figure pass draws it.
  assert.match(
    problem(
      job(),
      answer({
        exhibit: slide({
          block: { kind: "svg", alt: "a", shows: "b", svg: "<svg/>" },
        }),
      }),
    ),
    /The slide cannot be used/,
  );
  // An svg or photo brief is a slide like any other.
  for (const block of [
    { kind: "svg", alt: "A curve.", shows: "A rising curve, labelled n." },
    {
      kind: "photo",
      alt: "A hard drive platter.",
      search: "hard drive platter",
      shows: "An open hard drive.",
    },
  ])
    assert.equal(problem(job(), answer({ exhibit: slide({ block }) })), "");
});

test("soft problems cost one correction and never the slide", () => {
  const lines = answer({ text: "one\ntwo\nthree\nfour\nfive" });
  assert.match(problem(job(), lines), /text must be 1-4 lines/);
  assert.equal(problem(job(), lines, { final: true }), "");
  const long = answer({ text: "a".repeat(81) });
  assert.match(problem(job(), long), /at most 80 characters each/);
  assert.equal(problem(job(), long, { final: true }), "");

  // A board number nothing states.
  const stray = answer({ exhibit: slide({ block: strayBoard() }) });
  assert.match(
    problem(job(), stray),
    /The slide needs these fixed: the slide \(board\) writes the number 941/,
  );
  assert.equal(problem(job(), stray, { final: true }), "");
  // Stated in the slide's facts, the point's, or the plan's, it is grounded.
  for (const where of [
    answer({
      exhibit: slide({ block: strayBoard(), facts: ["Box 941 is first."] }),
    }),
  ])
    assert.equal(problem(job(), where), "");
  assert.equal(
    problem(
      job({
        point: {
          id: "p2",
          goal: "g",
          facts: ["The box holds 941."],
        },
      }),
      stray,
    ),
    "",
  );
  assert.equal(
    problem(
      job({
        planFacts: [{ id: "p1", goal: "Count to 941.", facts: ["x"] }],
      }),
      stray,
    ),
    "",
  );
});

test("the slide prompt asks a photo only for what an ordinary photo shows, and draws counted parts", () => {
  const p = CLASS_EXHIBIT_POLICY;
  assert.match(
    p,
    /Write its shows as what any ordinary photo of the thing shows \(the thing itself, seen clearly\), never an exact count of parts/,
  );
  assert.match(
    p,
    /An idea that depends on counting or lining up parts \(posts and panels, cells, slots, steps, items in a row\) is structure: make it an svg or board slide that draws the parts, even when payload\.ask\.brief or the learner asks for a picture or a photo of it\./,
  );
  // Only this call says it: the class's own photo passage is unchanged.
  assert.doesNotMatch(CLASSROOM_POLICY, /ordinary photo of the thing/);
});

/** The fence brief of the 2026-12-09 photo pass (ex-5, run 1). */
const fence = (over: J = {}): J => ({
  kind: "photo",
  alt: "A straight run of wooden fence seen from the side.",
  search: "wooden fence posts panels",
  shows:
    "A short, straight run of wooden fence seen side on, about three to five panels long, with both end posts visible. No people, no text.",
  ...over,
});

test("a photo brief that asks for a count of parts is linted; natural features are not", () => {
  const lint = (block: J) => lintMadePhoto({ block });
  assert.match(
    lint(fence())[0],
    /shows asks the photo to show a count \("three to five panels"\)/,
  );
  assert.match(lint(fence())[0], /as an svg slide/);
  for (const shows of [
    "A fence with 4 posts in view.",
    "A fence whose posts and panels can be counted.",
    "A fence, a dozen pickets long.",
    "Six wooden panels in a row.",
  ])
    assert.equal(lint(fence({ shows })).length, 1, shows);
  assert.match(
    lint(fence({ shows: "A fence.", caption: "Count the posts." }))[0],
    /caption asks/,
  );
  for (const shows of [
    "An inchworm on a stem, both ends gripping, the body arched between the two ends.",
    "A bare tree whose trunk splits into two main limbs, each splitting again.",
    "An open hard drive, its platter and arm in view, shot 3 inches from the case.",
    "A server room with rows of racks.",
  ])
    assert.deepEqual(lint(fence({ shows })), [], shows);
  // Only a photo is linted; its facts may state the count.
  assert.deepEqual(lintMadePhoto({ block: strayBoard() }), []);
});

test("a counted photo brief costs one correction and passes on the last attempt", () => {
  const counted = answer({
    exhibit: slide({
      block: fence(),
      facts: ["A fence with 3 panels has 4 posts."],
    }),
  });
  assert.match(
    problem(job(), counted),
    /The slide needs these fixed: the slide \(photo\) shows asks the photo to show a count/,
  );
  assert.equal(problem(job(), counted, { final: true }), "");
  const plainFence = answer({
    exhibit: slide({
      block: fence({ shows: "A straight wooden fence seen side on." }),
      facts: ["A fence with 3 panels has 4 posts."],
    }),
  });
  assert.equal(problem(job(), plainFence), "");
});

test("a slide over the byte cap is refused", () => {
  const ops = [
    {
      op: "add",
      elements: Array.from({ length: 60 }, (_, i) => ({
        id: `t${i}`,
        type: "text",
        x: 10 + (i % 6) * 150,
        y: 10 + Math.floor(i / 6) * 55,
        text: "w".repeat(200),
      })),
    },
  ];
  const big = answer({
    exhibit: slide({
      block: { kind: "board", alt: "Words.", change: { ops } },
    }),
  });
  assert.match(
    problem(job(), big, { final: true }),
    /bytes of JSON; the most allowed is 12000/,
  );
});

test("facts: null is refused like missing facts, on every attempt, as the app refuses it", () => {
  for (const final of [false, true])
    assert.match(
      problem(job(), answer({ exhibit: slide({ facts: null }) }), { final }),
      /exhibit\.facts is required/,
    );
});

test("a block already drawn, or already holding a picture, is refused on every attempt", () => {
  const drawn = slide({
    block: {
      kind: "svg",
      alt: "A curve.",
      shows: "A rising curve.",
      svg: "<svg/>",
    },
  });
  const pictured = slide({
    block: {
      kind: "photo",
      alt: "A hard drive platter.",
      search: "hard drive platter",
      shows: "An open hard drive.",
      picture: { id: "pic-aaaaaaaa", mediaType: "image/png" },
    },
  });
  for (const exhibit of [drawn, pictured])
    for (const final of [false, true])
      assert.match(
        problem(job(), answer({ exhibit }), { final }),
        /The slide cannot be used: the block holds "(svg|picture)": write only its alt and shows/,
      );
});

test("a slide that gives away a check ahead costs a correction; the last attempt passes it to the app", () => {
  const ahead = job({
    checksAhead: [
      {
        prompt: "What does the loop print for [3, 1, 2]?",
        answer: "It prints 6",
      },
      {
        prompt: "Which end does dequeue take from?",
        answer: "The front, since it was added first.",
        right: "The front end",
      },
    ],
  });
  // The short answer, word for word in the callout and the fact.
  const printed = answer({
    exhibit: slide({
      title: "Loop over [3, 1, 2]",
      block: { kind: "callout", tone: "key-idea", text: "It prints 6" },
      facts: ["The loop over [3, 1, 2] prints 6."],
    }),
  });
  assert.match(
    problem(ahead, printed),
    /The slide needs these fixed: the slide gives away the answer to a question the tutor will still ask \("What does the loop print for \[3, 1, 2\]\?"\)/,
  );
  // On the last attempt the relay lets it through; the app refuses it.
  assert.equal(problem(ahead, printed, { final: true }), "");
  // A choice check's right option, case and punctuation aside.
  const front = answer({
    exhibit: slide({ facts: ["Dequeue takes from THE FRONT-END."] }),
  });
  assert.match(problem(ahead, front), /Which end does dequeue take from/);
  // A fair slide passes: the shared trace says neither answer.
  assert.equal(problem(ahead, answer()), "");
});
