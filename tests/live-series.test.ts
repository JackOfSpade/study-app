import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_LECTURES,
  SERIES_LIMITS,
  isLastLecture,
  lastLectureDigest,
  lectureKey,
  LECTURE_SIZE,
  lectureOfKey,
  lectureSize,
  seriesPayloadOf,
  seriesState,
} from "../src/live-series";
import type { SeriesPayload } from "../src/live-series";
import type {
  LiveClassRecord,
  LiveLogEntry,
  LivePlan,
} from "../src/live-types";

const TOPIC = {
  track: "PY",
  id: "windows",
  name: "Sliding windows",
  depth: 2,
  objectives: [{ id: "o1", description: "Explain a window" }],
};

const plan = (over: Partial<LivePlan> = {}): LivePlan =>
  ({
    v: 1,
    title: "Sliding windows",
    summary: "What a window is and how it slides.",
    minutes: 30,
    points: [
      {
        id: "p1",
        goal: "Say what a window is",
        facts: [],
        exhibits: [],
        check: "c1",
      },
      {
        id: "p2",
        goal: "Slide the window",
        facts: [],
        exhibits: [],
        check: "c2",
      },
      { id: "p3", goal: "Count the cost", facts: [], exhibits: [] },
    ],
    exhibits: [],
    checks: [
      { id: "c1", kind: "short", prompt: "What is a window?" },
      { id: "c2", kind: "short", prompt: "How does it move?" },
    ],
    ...over,
  }) as LivePlan;

const rec = (
  key: string,
  over: Partial<LiveClassRecord> = {},
): LiveClassRecord => ({
  v: 1,
  key,
  topic: TOPIC as LiveClassRecord["topic"],
  title: "Sliding windows",
  state: "finished",
  requestId: `r-${key}`,
  plan: plan(),
  createdAt: "2026-12-09T10:00:00.000Z",
  finishedAt: "2026-12-09T10:31:00.000Z",
  covered: [],
  checks: {},
  shown: [],
  log: [],
  ...over,
});

const tutor = (t: number, text: string, over: Partial<LiveLogEntry> = {}) =>
  ({ t, role: "tutor", text, ...over }) as LiveLogEntry;
const learner = (t: number, text: string) =>
  ({ t, role: "learner", text }) as LiveLogEntry;
const tag = (name: string, attrs: Record<string, string>, at = 0) =>
  ({ name, attrs, at }) as NonNullable<LiveLogEntry["tags"]>[number];

// ---- Keys ----

test("lectureKey and lectureOfKey round trip lectures 1 to MAX", () => {
  assert.equal(lectureKey("PY:windows", 1), "PY:windows");
  assert.equal(lectureKey("PY:windows", 0), "PY:windows");
  assert.equal(lectureKey("PY:windows", 2), "PY:windows#L2");
  for (let n = 1; n <= MAX_LECTURES; n++)
    assert.deepEqual(lectureOfKey(lectureKey("PY:windows", n)), {
      topicKey: "PY:windows",
      n,
    });
});

test("malformed lecture suffixes stay topic keys", () => {
  for (const key of [
    "PY:windows#L1",
    "PY:windows#L0",
    "PY:windows#L21",
    "PY:windows#L99",
    "PY:windows#Lx",
    "PY:windows#L",
    "PY:windows#L02",
    "PY:windows#l2",
    "PY:windows#L2 ",
  ])
    assert.deepEqual(lectureOfKey(key), { topicKey: key, n: 1 }, key);
  assert.deepEqual(lectureOfKey("PY:windows#L20"), {
    topicKey: "PY:windows",
    n: 20,
  });
  assert.deepEqual(lectureOfKey("PY:windows#L2#L3"), {
    topicKey: "PY:windows#L2",
    n: 3,
  });
});

test("a plan that does not say is its topic's last lecture", () => {
  assert.equal(isLastLecture(undefined), true);
  assert.equal(isLastLecture({}), true);
  assert.equal(isLastLecture({ lastPart: true }), true);
  assert.equal(isLastLecture({ lastPart: false }), false);
});

// ---- seriesState ----

const notLast = (n: number) =>
  plan({ part: n, lastPart: false, later: ["more"] });

test("seriesState: nothing stored is done at lecture 1 with no record", () => {
  assert.deepEqual(seriesState("PY:windows", []), {
    lectures: [],
    current: { kind: "done", n: 1 },
  });
});

test("seriesState: a stored class without lecture fields is a finished last lecture", () => {
  const one = rec("PY:windows");
  const state = seriesState("PY:windows", [one]);
  assert.deepEqual(state.current, { kind: "done", n: 1, record: one });
  assert.equal(state.lastFinishedAt, one.finishedAt);
});

test("seriesState: a finished lecture that is not the last asks for the next", () => {
  const one = rec("PY:windows", { plan: notLast(1) });
  const two = rec("PY:windows#L2", {
    plan: notLast(2),
    finishedAt: "2026-12-10T10:00:00.000Z",
  });
  // Rows in any order; other topics' rows and malformed keys are ignored.
  const state = seriesState("PY:windows", [
    two,
    rec("PY:other", { plan: notLast(1) }),
    rec("PY:windows#L0"),
    one,
  ]);
  assert.deepEqual(
    state.lectures.map((l) => l.n),
    [1, 2],
  );
  assert.deepEqual(state.current, { kind: "next", n: 3 });
  assert.equal(state.lastFinishedAt, "2026-12-10T10:00:00.000Z");
});

test("seriesState: an unfinished or failed newest lecture is opened", () => {
  const one = rec("PY:windows", { plan: notLast(1) });
  for (const state of ["ready", "preparing", "failed"] as const) {
    const two = rec("PY:windows#L2", {
      state,
      finishedAt: undefined,
      plan: state === "ready" ? notLast(2) : undefined,
    });
    const got = seriesState("PY:windows", [one, two]);
    assert.deepEqual(got.current, { kind: "open", n: 2, record: two }, state);
    assert.equal(got.lastFinishedAt, one.finishedAt);
  }
});

test("seriesState: a preparation that replaces a lecture counts as that lecture", () => {
  const one = rec("PY:windows", { plan: notLast(1) });
  const replacing = rec("PY:windows", {
    state: "preparing",
    plan: undefined,
    finishedAt: undefined,
    replaces: one,
  });
  const got = seriesState("PY:windows", [replacing]);
  assert.equal(got.lectures[0].record, one);
  assert.deepEqual(got.current, { kind: "next", n: 2 });
  // Without a class to replace, the preparation is what is open.
  const fresh = { ...replacing, replaces: undefined };
  assert.deepEqual(seriesState("PY:windows", [fresh]).current, {
    kind: "open",
    n: 1,
    record: fresh,
  });
});

test("seriesState: the last allowed lecture ends the topic even when it says more follow", () => {
  const last = rec(lectureKey("PY:windows", MAX_LECTURES), {
    plan: notLast(MAX_LECTURES),
  });
  const got = seriesState("PY:windows", [last]);
  assert.deepEqual(got.current, {
    kind: "done",
    n: MAX_LECTURES,
    record: last,
  });
});

// ---- lastLectureDigest ----

const LOG: LiveLogEntry[] = [
  tutor(0, "Today: windows.", { tags: [tag("covered", { id: "p1" })] }),
  tutor(60_000, "Here is a check.", { tags: [tag("check", { id: "c1" })] }),
  learner(70_000, "a slice of the list"),
  tutor(80_000, "Partly.", { tags: [tag("verdict", { check: "c1" })] }),
  learner(90_000, "why does it start at zero?"),
  tutor(100_000, "Because the first index is zero and so on", { cut: 10 }),
  learner(101_000, "hold on, the left end moves first"),
  learner(120_000, "please slow down a bit"),
  learner(130_000, "ok"),
  learner(140_000, "can you draw the window on the board"),
  tutor(150_000, "Another check.", { tags: [tag("check", { id: "c2" })] }),
  learner(160_000, "it jumps"),
  tutor(170_000, "No.", { tags: [tag("verdict", { check: "c2" })] }),
  learner(180_000, "I never really got the part about the right edge"),
  tutor(1_830_000, "That's all for today."),
];

test("lastLectureDigest builds the outline, checks, questions, confusions and draw requests", () => {
  const record = rec("PY:windows#L2", {
    plan: notLast(2),
    covered: ["p1", "p2", "ghost"],
    checks: {
      c1: { verdict: "partly", answer: "a slice of the list", at: 70_000 },
      c2: { verdict: "wrong", answer: "it jumps", at: 160_000 },
    },
    log: LOG,
  });
  const d = lastLectureDigest(record);
  assert.equal(d.part, 2);
  assert.equal(d.title, "Sliding windows");
  assert.equal(d.summary, "What a window is and how it slides.");
  assert.deepEqual(d.taught, ["Say what a window is", "Slide the window"]);
  assert.deepEqual(d.notReached, ["Count the cost"]);
  assert.equal(d.minutesPlanned, 30);
  assert.equal(d.minutesTaken, 31);
  assert.equal(d.ended, "finished");
  // Wrong first, then partly, with the plan's prompts.
  assert.deepEqual(d.checks, [
    { prompt: "How does it move?", verdict: "wrong", answer: "it jumps" },
    {
      prompt: "What is a window?",
      verdict: "partly",
      answer: "a slice of the list",
    },
  ]);
  // Answers to an open check are not questions; short replies are not.
  assert.deepEqual(d.questions, [
    "why does it start at zero?",
    "I never really got the part about the right edge",
  ]);
  assert.deepEqual(d.confusions, [
    "hold on, the left end moves first",
    "please slow down a bit",
  ]);
  assert.deepEqual(d.drawRequests, ["can you draw the window on the board"]);
});

test("lastLectureDigest: a class closed before it ended was left", () => {
  const d = lastLectureDigest(
    rec("PY:windows", { state: "ready", finishedAt: undefined }),
  );
  assert.equal(d.ended, "left");
  assert.equal(d.part, 1);
});

test("lastLectureDigest bounds every list and every text", () => {
  const long = "word ".repeat(200);
  const checks: LiveClassRecord["checks"] = {};
  const checkList: { id: string; prompt: string }[] = [];
  for (let i = 0; i < 10; i++) {
    checkList.push({ id: `c${i}`, prompt: `Q${i} ${long}` });
    checks[`c${i}`] = {
      verdict: i % 2 ? "right" : "wrong",
      answer: long,
      at: i,
    };
  }
  const log: LiveLogEntry[] = [];
  for (let i = 0; i < 20; i++) {
    log.push(learner(i * 1000, `why ${i} ${long}?`));
    log.push(learner(i * 1000 + 1, `I'm lost ${i} ${long}`));
    log.push(learner(i * 1000 + 2, `draw ${i} ${long}`));
  }
  const d = lastLectureDigest(
    rec("PY:windows", {
      plan: plan({ checks: checkList }),
      checks,
      log,
    }),
  );
  assert.equal(d.checks.length, SERIES_LIMITS.checks);
  assert.deepEqual(
    d.checks.slice(0, 5).map((c) => c.verdict),
    ["wrong", "wrong", "wrong", "wrong", "wrong"],
  );
  for (const c of d.checks) {
    assert.ok(c.prompt.length <= SERIES_LIMITS.prompt);
    assert.ok((c.answer ?? "").length <= SERIES_LIMITS.answer);
  }
  assert.equal(d.questions.length, SERIES_LIMITS.questions);
  assert.equal(d.confusions.length, SERIES_LIMITS.confusions);
  assert.equal(d.drawRequests.length, SERIES_LIMITS.drawRequests);
  for (const s of [...d.questions, ...d.confusions, ...d.drawRequests])
    assert.ok(s.length <= 300);
  // The latest of each kind are kept.
  assert.match(d.drawRequests.at(-1)!, /^draw 19 /);
  assert.match(d.confusions.at(-1)!, /^I'm lost 19 /);
});

test("lastLectureDigest tolerates a missing plan, a cut-short log and bad numbers", () => {
  const record = rec("PY:windows", {
    state: "ready",
    plan: undefined,
    finishedAt: undefined,
    covered: ["p1"],
    checks: { c9: { verdict: "wrong", at: Number.NaN } },
    log: [
      tutor(Number.NaN, "Hi"),
      // A check left open when the log was cut: what follows is an answer.
      tutor(5_000, "Check.", { tags: [tag("check", { id: "c9" })] }),
      learner(10_000, "what is this?"),
    ],
  });
  const d = lastLectureDigest(record);
  assert.equal(d.title, "Sliding windows");
  assert.deepEqual(d.taught, []);
  assert.deepEqual(d.notReached, []);
  assert.equal("minutesPlanned" in d, false);
  assert.equal(d.minutesTaken, 0);
  assert.deepEqual(d.checks, [{ prompt: "c9", verdict: "wrong" }]);
  assert.deepEqual(d.questions, []);
  // A plan whose minutes are not a number has none; no log and no start
  // leaves the time taken out.
  const bare = lastLectureDigest(
    rec("PY:windows", {
      plan: plan({ minutes: Number.NaN }),
      log: [],
      finishedAt: undefined,
    }),
  );
  assert.equal("minutesPlanned" in bare, false);
  assert.equal("minutesTaken" in bare, false);
  // Without a log, start to end is the time taken.
  const timed = lastLectureDigest(
    rec("PY:windows", {
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: "2026-12-09T10:24:40.000Z",
    }),
  );
  assert.equal(timed.minutesTaken, 25);
  // A cut tutor line's later tags do not count: the check was never heard.
  const cut = lastLectureDigest(
    rec("PY:windows", {
      log: [
        tutor(0, "Now a check.", {
          cut: 2,
          tags: [tag("check", { id: "c1" }, 5)],
        }),
        learner(1000, "why is that so?"),
      ],
    }),
  );
  assert.deepEqual(cut.confusions, ["why is that so?"]);
  // A check with no prompt in the plan is named by its point's goal.
  const goal = lastLectureDigest(
    rec("PY:windows", {
      plan: plan({ checks: [{ id: "c1" }, { id: "c2" }] }),
      checks: { c1: { verdict: "right", at: 1 } },
    }),
  );
  assert.deepEqual(goal.checks, [
    { prompt: "Say what a window is", verdict: "right" },
  ]);
});

// ---- seriesPayloadOf ----

test("seriesPayloadOf carries every earlier lecture, the later list and the last digest", () => {
  const one = rec("PY:windows", { plan: notLast(1), covered: ["p1"] });
  const two = rec("PY:windows#L2", {
    plan: plan({
      part: 2,
      lastPart: false,
      later: ["  Count   the cost ", "Two pointers", ""],
    }),
    covered: ["p1", "p2"],
    log: LOG,
    checks: { c2: { verdict: "wrong", answer: "it jumps", at: 1 } },
  });
  const payload = seriesPayloadOf(
    [
      { n: 1, record: one },
      { n: 2, record: two },
    ],
    3,
  );
  assert.equal(payload.part, 3);
  assert.deepEqual(
    payload.earlier.map((e) => [e.part, e.taught, e.notReached]),
    [
      [1, ["Say what a window is"], ["Slide the window", "Count the cost"]],
      [2, ["Say what a window is", "Slide the window"], ["Count the cost"]],
    ],
  );
  assert.deepEqual(payload.left, ["Count the cost", "Two pointers"]);
  assert.equal(payload.lastLecture.part, 2);
  assert.equal(payload.lastLecture.checks[0].verdict, "wrong");
  assert.ok(JSON.stringify(payload).length <= SERIES_LIMITS.bytes);
});

test("seriesPayloadOf keeps lecture 1 and the latest when there are many", () => {
  const lectures = Array.from({ length: 10 }, (_, i) => ({
    n: i + 1,
    record: rec(lectureKey("PY:windows", i + 1), { plan: notLast(i + 1) }),
  }));
  const payload = seriesPayloadOf(lectures, 11);
  assert.deepEqual(
    payload.earlier.map((e) => e.part),
    [1, 6, 7, 8, 9, 10],
  );
  assert.equal(payload.lastLecture.part, 10);
});

test("seriesPayloadOf stays within its size by trimming", () => {
  const long = "x".repeat(400);
  const points = Array.from({ length: 12 }, (_, i) => ({
    id: `p${i}`,
    goal: `${i} ${long}`,
    facts: [],
    exhibits: [],
    check: `c${i}`,
  }));
  const checks: LiveClassRecord["checks"] = {};
  for (let i = 0; i < 12; i++)
    checks[`c${i}`] = { verdict: "wrong", answer: long, at: i };
  const log: LiveLogEntry[] = [];
  for (let i = 0; i < 20; i++)
    log.push(
      learner(i, `why ${i} ${long}?`),
      learner(i, `I'm lost ${i} ${long}`),
      learner(i, `draw ${i} ${long}`),
    );
  const big = (n: number) =>
    rec(lectureKey("PY:windows", n), {
      plan: plan({
        part: n,
        lastPart: false,
        summary: long,
        title: `Lecture ${n} ${long}`,
        later: Array.from({ length: 8 }, () => long),
        points,
        checks: points.map((p) => ({ id: p.check, prompt: long })),
      }),
      covered: points.slice(0, 6).map((p) => p.id),
      checks,
      log,
    });
  const payload = seriesPayloadOf(
    Array.from({ length: 8 }, (_, i) => ({ n: i + 1, record: big(i + 1) })),
    9,
  );
  assert.ok(
    JSON.stringify(payload).length <= SERIES_LIMITS.bytes,
    String(JSON.stringify(payload).length),
  );
  // What matters most is still there.
  assert.equal(payload.earlier[0].part, 1);
  assert.equal(payload.lastLecture.part, 8);
  assert.ok(payload.lastLecture.checks.length >= 1);
  assert.ok(payload.lastLecture.notReached.length >= 1);
});

test("seriesPayloadOf needs an earlier lecture", () => {
  assert.throws(() => seriesPayloadOf([], 2), RangeError);
});

test("a class with little left is sized short, one under a lecture is capped, and a full topic is left to the 30-minute rule", () => {
  const topicOf = (depth: number, n: number) => ({
    depth,
    objectives: Array.from({ length: n }, (_, i) => ({ id: `o${i + 1}` })),
  });
  // A first lecture: 4 minutes to open and close, plus each objective.
  assert.deepEqual(lectureSize(topicOf(3, 1)), { minutes: 16, finish: true });
  assert.deepEqual(lectureSize(topicOf(1, 1)), { minutes: 14, finish: true });
  assert.deepEqual(lectureSize(topicOf(2, 1)), { minutes: 14, finish: true });
  // Two objectives are under a lecture by the count, but not clearly: the
  // estimate caps padding without asking the class to finish the topic.
  assert.deepEqual(lectureSize(topicOf(1, 2)), { minutes: 24, finish: false });
  assert.deepEqual(lectureSize(topicOf(3, 2)), { minutes: 28, finish: false });
  // Three objectives or more are a full lecture.
  assert.equal(lectureSize(topicOf(1, 3)), undefined);
  assert.equal(lectureSize(topicOf(2, 5)), undefined);
  assert.equal(lectureSize(topicOf(2, 0)), undefined);
  // An out-of-range depth is read as the nearest one.
  assert.deepEqual(lectureSize(topicOf(7, 1)), { minutes: 16, finish: true });
  assert.deepEqual(lectureSize(topicOf(0, 1)), { minutes: 14, finish: true });

  // A later lecture: what is left plus what the last lecture brings back.
  const last = (over: Partial<SeriesPayload["lastLecture"]> = {}) =>
    ({
      part: 1,
      title: "Windows",
      taught: [],
      notReached: [],
      ended: "finished",
      checks: [],
      questions: [],
      confusions: [],
      drawRequests: [],
      ...over,
    }) as SeriesPayload["lastLecture"];
  const one = topicOf(2, 5);
  assert.deepEqual(
    lectureSize(one, { left: ["Why it is linear"], lastLecture: last() }),
    { minutes: 12, finish: true },
  );
  // A partly right check and a question: 6 more minutes.
  assert.deepEqual(
    lectureSize(one, {
      left: ["Why it is linear"],
      lastLecture: last({
        checks: [
          { prompt: "a", verdict: "partly" },
          { prompt: "b", verdict: "right" },
        ],
        questions: ["Window or two pointers?"],
      }),
    }),
    { minutes: 18, finish: true },
  );
  // Two items left and a lot to bring back is a full lecture.
  assert.equal(
    lectureSize(one, {
      left: ["A", "B"],
      lastLecture: last({
        notReached: ["c"],
        checks: [{ prompt: "a", verdict: "wrong" }],
        questions: ["q1", "q2"],
        confusions: ["slow down"],
      }),
    }),
    undefined,
  );
  // Nothing left and nothing to bring back is not a request the app sends.
  assert.equal(lectureSize(one, { left: [], lastLecture: last() }), undefined);

  // A re-teach: the stuck and improving points (and anything left).
  const record = { stuck: [{}], improving: [{}] };
  assert.deepEqual(
    lectureSize(one, { left: [], lastLecture: last() }, record),
    { minutes: 19, finish: true },
  );
  assert.deepEqual(lectureSize(one, undefined, record), {
    minutes: 19,
    finish: true,
  });
  assert.deepEqual(
    lectureSize(one, undefined, { stuck: [{}, {}], improving: [] }),
    { minutes: 28, finish: false },
  );
  assert.equal(
    lectureSize(one, undefined, { stuck: [{}, {}], improving: [{}] }),
    undefined,
  );
  // An attempt record with nothing stuck sizes the class as usual.
  assert.deepEqual(
    lectureSize(topicOf(3, 1), undefined, { stuck: [], improving: [{}] }),
    { minutes: 16, finish: true },
  );
  // Never below the floor.
  assert.equal(LECTURE_SIZE.floor, 8);
  assert.deepEqual(
    lectureSize(one, { left: [], lastLecture: last({ questions: ["q"] }) }),
    { minutes: 8, finish: true },
  );
  // The band edges: 22 finishes the topic, 23 to 29 cap padding, 30 and
  // over are left to the 30-minute rule.
  assert.equal(LECTURE_SIZE.short, 22);
  assert.equal(LECTURE_SIZE.cap, 29);
  /** A later lecture: 4 + 8 a left item + 3 a question brought back. */
  const later = (left: number, questions: number) =>
    lectureSize(one, {
      left: Array.from({ length: left }, (_, i) => `item ${i}`),
      lastLecture: last({
        questions: Array.from({ length: questions }, (_, i) => `q${i}`),
      }),
    });
  assert.deepEqual(later(2, 0), { minutes: 20, finish: true });
  assert.deepEqual(
    lectureSize(one, undefined, { stuck: [{}], improving: [{}, {}] }),
    { minutes: 22, finish: true },
  );
  assert.deepEqual(later(2, 1), { minutes: 23, finish: false });
  assert.deepEqual(later(2, 2), { minutes: 26, finish: false });
  assert.deepEqual(later(3, 0), { minutes: 28, finish: false });
  assert.deepEqual(later(2, 3), { minutes: 29, finish: false });
  assert.equal(later(1, 6), undefined); // 30
  assert.equal(later(2, 4), undefined); // 32
  // A re-teach in the cap band: 4 + 12 + 3 x 3 = 25.
  assert.deepEqual(
    lectureSize(one, undefined, { stuck: [{}], improving: [{}, {}, {}] }),
    { minutes: 25, finish: false },
  );
});
