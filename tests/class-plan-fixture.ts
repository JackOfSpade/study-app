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
