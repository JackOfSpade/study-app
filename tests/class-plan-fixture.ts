/** A whole, valid lesson plan for tests, and the pieces to vary it with. Not
 * a test file: it is imported by the class-plan and live-prepare tests. */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

export const DRAWN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">' +
  '<rect id="front" x="10" y="10" width="100" height="50" fill="#dde"/>' +
  '<text x="20" y="40" font-size="16">front</text></svg>';

export const svgBrief = (): J => ({
  kind: "svg",
  alt: "A queue drawn as a row of boxes.",
  shows: "A row of three boxes; the left one is labelled front.",
});

export const photoBrief = (): J => ({
  kind: "photo",
  alt: "People standing in a line at a counter.",
  search: "people queue counter",
  shows: "A line of people waiting, seen from the side.",
});

/** Every test changes one thing in a fresh copy. */
export const planFixture = (): J => ({
  v: 1,
  title: "How a queue works",
  summary: "First in, first out.",
  minutes: 8,
  // A new reply always says whether it finishes the topic (the relay fails
  // one that does not); this one is the topic's only class.
  lastPart: true,
  methods: ["worked-example", "predict-trace"],
  points: [
    {
      id: "p1",
      goal: "Say what order a queue gives items back in.",
      facts: [
        "A queue returns items in the order they were added.",
        "Adding happens at the back and removing at the front.",
      ],
      exhibits: ["x1"],
    },
    {
      id: "p2",
      goal: "Trace enqueue and dequeue calls by hand.",
      facts: ["Dequeue removes and returns the item at the front."],
      example:
        "Enqueue 3, enqueue 7, dequeue returns 3 and leaves 7 at the front.",
      exhibits: ["x2"],
      check: "c1",
    },
    {
      id: "p3",
      goal: "State the cost of each operation.",
      facts: ["With a deque both operations take constant time."],
      exhibits: [],
      check: "c2",
    },
  ],
  exhibits: [
    {
      id: "x1",
      block: {
        kind: "code",
        language: "python",
        code: "q = deque()\nq.append(3)\nq.popleft()",
      },
    },
    {
      id: "x2",
      title: "Costs",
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
      answer: "Seven is at the front, because 3 left first.",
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
      answer: "Constant, since nothing is shifted.",
    },
  ],
});

/** The fixture with a figure brief (x3, on p1) and a photo brief (x4, on p3). */
export const planWithBriefs = (): J => {
  const plan = planFixture();
  plan.exhibits.push(
    { id: "x3", title: "The line", block: svgBrief() },
    { id: "x4", block: photoBrief() },
  );
  plan.points[0].exhibits.push("x3");
  plan.points[2].exhibits.push("x4");
  return plan;
};

export const PROGRESS_TEXT =
  "What order a queue gives things back in\nTracing a few calls by hand\nWhat each operation costs";

/** The fixture as lecture `part` of its topic: about 30 minutes, with what
 * the next lectures teach unless it is the last (`last: true`). */
export const lecturePlan = (part = 1, last = false): J => ({
  ...planFixture(),
  title: part === 1 ? "How a queue works" : `Queues, class ${part}`,
  minutes: last ? 14 : 30,
  part,
  lastPart: last,
  ...(last ? {} : { later: ["Circular buffers", "Queues in a search"] }),
});

/** A class-plan request's `series` for lecture `part` (src/live-series.ts,
 * SeriesPayload): lecture 1 taught most of its points, and the learner got a
 * check partly right, asked a question and lost the thread once. */
export const seriesPayload = (part = 2): J => {
  const lecture = (n: number) => ({
    part: n,
    title: n === 1 ? "How a queue works" : `Queues, class ${n}`,
    summary: "First in, first out.",
    taught: ["Say what order a queue gives items back in."],
    notReached: n === part - 1 ? ["State the cost of each operation."] : [],
    minutesPlanned: 30,
    minutesTaken: 34,
  });
  const earlier = Array.from({ length: part - 1 }, (_, i) => lecture(i + 1));
  return {
    part,
    earlier,
    left: ["Circular buffers", "Queues in a search"],
    lastLecture: {
      ...earlier[earlier.length - 1],
      ended: "finished",
      checks: [
        {
          prompt: "After enqueue 3, enqueue 7, dequeue: what is at the front?",
          verdict: "partly",
          answer: "3 I think",
        },
      ],
      questions: ["Why not just use a list?"],
      confusions: ["wait, which end is the front?"],
      drawRequests: [],
    },
  };
};

/** The walkthrough of research B4's worked example (first_repeat), in the
 * scaled shape: exhibit x2, four checks with their authoring fields. */
export const firstRepeatWalkthrough = (): J => ({
  orient:
    "A function that walks a list once and returns the first value it meets for the second time, or nothing if no value repeats.",
  executionOrder: ["L2", "L3", "L4", "L6", "L3", "L4", "L6", "L3", "L4", "L5"],
  subgoals: [
    { label: "set up", parts: ["x2.L2"] },
    { label: "check each item", parts: ["x2.L3-L6"] },
    { label: "no repeat", parts: ["x2.L7"] },
  ],
  lines: {
    L1: "line one, the function takes a list called items",
    L2: "line two, seen starts as an empty set",
    L3: "line three, the loop takes each item in turn",
    L4: "line four, the membership test: is the item already in seen",
    L5: "line five, if so, hand the item back straight away",
    L6: "line six, otherwise add the item to seen",
    L7: "line seven, the loop ended with no repeat, so hand back nothing",
  },
  beats: [
    {
      id: "b1",
      parts: ["x2.L1"],
      mark: "underline",
      say: "The function takes a list and gives back the first value that shows up a second time.",
    },
    {
      id: "b2",
      parts: ["x2.L2"],
      mark: "bracket",
      say: "Before the loop, seen starts empty. It will hold every value met so far.",
    },
    {
      id: "b3",
      parts: ["x2.L3-L6"],
      mark: "bracket",
      say: "The loop body does one job per item: check it, then remember it.",
    },
    {
      id: "b4",
      parts: ["x2.L4"],
      mark: "circle",
      say: "Line four is the question asked on every pass: has this value been met before?",
      asks: "What do you think that line is asking?",
    },
    {
      id: "b5",
      parts: ["x2.L3", "x2.L6"],
      mark: "circle",
      say: "Pass one: the item is three, it is not in seen, so three is added.",
    },
    {
      id: "b6",
      parts: ["x2.L4", "x2.L5"],
      mark: "circle",
      say: "Pass three: the item is three again, the test says yes, so line five hands it back.",
    },
  ],
});

const FIRST_REPEAT_CODE = [
  "def first_repeat(items):",
  "    seen = set()",
  "    for x in items:",
  "        if x in seen:",
  "            return x",
  "        seen.add(x)",
  "    return None",
].join("\n");

/** A plan with the worked example's exhibit (x2, with walkthrough) and its
 * four checks. x1 is a plain exhibit with no walkthrough. */
export const walkthroughPlan = (): J => {
  const point = (
    n: number,
    goal: string,
    fact: string,
    exhibits: string[],
  ) => ({
    id: `p${n}`,
    goal,
    facts: [fact],
    exhibits,
    check: `c${n}`,
  });
  return {
    v: 1,
    title: "Finding the first repeat",
    summary: "Reading a function that uses a set.",
    minutes: 10,
    lastPart: true,
    methods: ["worked-example"],
    points: [
      point(
        1,
        "Explain why the function keeps a set.",
        "A set answers a membership test in about constant time.",
        ["x1", "x2"],
      ),
      point(
        2,
        "Trace the second pass.",
        "Each pass adds the item to seen after the test.",
        ["x2"],
      ),
      point(
        3,
        "State the cost of the whole function.",
        "The loop runs at most once per item.",
        ["x2"],
      ),
      point(
        4,
        "Name an input that breaks it.",
        "A set can only hold hashable values.",
        ["x2"],
      ),
    ],
    exhibits: [
      {
        id: "x1",
        block: { kind: "code", language: "python", code: "total = 0" },
      },
      {
        id: "x2",
        title: "first_repeat",
        block: { kind: "code", language: "python", code: FIRST_REPEAT_CODE },
        walkthrough: firstRepeatWalkthrough(),
      },
    ],
    checks: [
      {
        id: "c1",
        kind: "short",
        prompt:
          "Seen, on line two, is a set, and line four asks it a question on every pass. Why a set and not a list?",
        answer:
          "Because a set answers the membership test in about constant time by hashing, while a list scans every stored value.",
        questionType: "compare_named_options",
        questionParts: ["x2.L2", "x2.L4"],
        searchSpace: ["x2.L2", "x2.L4"],
        answerParts: ["x2.L4"],
        locateIsAnswer: false,
        answerTokens: ["constant time", "hash", "scans", "linear", "quadratic"],
      },
      {
        id: "c2",
        kind: "short",
        prompt:
          "Now pass two. What is x, does line four say yes or no, and what does seen hold after the pass?",
        answer: "x is 1; line four says no; seen holds 3 and 1 afterwards.",
        questionType: "trace_values",
        questionParts: ["x2.L3-L6"],
        searchSpace: ["x2.L3-L6"],
        answerParts: ["x2.L3", "x2.L4", "x2.L6"],
        locateIsAnswer: false,
        answerTokens: ["{3, 1}", "{1, 3}", "3 and 1", "x is 1"],
      },
      {
        id: "c3",
        kind: "short",
        prompt:
          "For a list of n items, what is the running time of the whole function, and which operation decides it?",
        answer:
          "Linear on average: n passes, each set operation about constant time.",
        questionType: "complexity_function",
        questionParts: ["x2"],
        searchSpace: ["x2.L1-L7"],
        answerParts: ["x2.L3", "x2.L4", "x2.L6"],
        locateIsAnswer: false,
        answerTokens: ["O(n)", "linear", "constant time", "O(1)"],
      },
      {
        id: "c4",
        kind: "short",
        prompt:
          "Name one kind of input that makes this function raise an error instead of returning a value.",
        answer:
          "A list holding unhashable items such as lists: line four raises TypeError.",
        questionType: "spot_edge_case",
        questionParts: ["x2"],
        searchSpace: ["x2.L1-L7"],
        answerParts: ["x2.L4"],
        locateIsAnswer: true,
        answerTokens: ["unhashable", "hashable", "TypeError", "list of lists"],
      },
    ],
  };
};
