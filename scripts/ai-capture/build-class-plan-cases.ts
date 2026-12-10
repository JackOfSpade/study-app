#!/usr/bin/env node
/**
 * Build ladder cases for `class-plan` (the lesson plan a live class is taught
 * from) without network access. Every request comes from the app's own
 * builder, `classPlanPayload` (src/live-prepare.ts), and every lecture series
 * from `seriesPayloadOf` (src/live-series.ts) on stored lecture records, as
 * src/live-class.ts sends them. Topics, curricula, learner notes, profiles
 * and attempt records are reused from the classroom case builder
 * (build-classroom-cases.ts) where it has them; the earlier lectures' plans
 * and logs are synthetic, and every one of them is checked by the plan's
 * own stored-plan reader before it is used.
 *
 * tsx scripts/ai-capture/build-class-plan-cases.ts --out <dir>
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeClassPlan } from "../../scripts/lib/class-plan-schema.mjs";
import type { AttemptRecord } from "../../src/attempt-record";
import type {
  ClassroomTopic,
  Rating,
  TopicProfile,
} from "../../src/classroom-types";
import { classPlanPayload } from "../../src/live-prepare";
import { lectureKey, seriesPayloadOf } from "../../src/live-series";
import type { SeriesPayload } from "../../src/live-series";
import type {
  LiveClassRecord,
  LiveLogEntry,
  LivePlan,
} from "../../src/live-types";
import type { Roadmap } from "../../src/model";
import { parseRoadmapDocument } from "../../src/roadmap-document";
import { tsRoadmapText } from "../../tests/helpers/ts-roadmap";
import { buildClassroomCases } from "./build-classroom-cases";
import { argument, writeCaseFiles } from "./case-files";

type Case = {
  id: string;
  operation: "class-plan";
  payload: unknown;
  stress: string;
  expect: string;
};
type TrackId = "PY" | "PE" | "TS";

/** A topic at `depth`, built as src/classroom-triage.ts builds it: a TS
 * topic keeps only the objectives that need that depth. */
function topicFrom(
  r: Roadmap,
  track: TrackId,
  id: string,
  depth: number,
): ClassroomTopic {
  const t = (r.tracks as Record<string, any>)[track];
  if (!t?.topics?.[id]) throw Error(`No topic ${track}:${id}`);
  const all = (
    t.objectives as { id: string; scope: string; cells?: string[] }[]
  ).filter((o) => o.id.startsWith(`${track}:${id}.`));
  const needed =
    track === "TS"
      ? all.filter((o) => (o.cells?.[depth - 1] ?? "—") !== "—")
      : all;
  return {
    track,
    id,
    name: t.topics[id],
    depth,
    objectives: (needed.length ? needed : all).map((o) => ({
      id: o.id,
      description: o.scope.slice(0, 300),
    })),
  };
}

// ---- Stored lectures (synthetic plans and logs) ----

const tutor = (t: number, text: string, over: Partial<LiveLogEntry> = {}) =>
  ({ t, role: "tutor", text, ...over }) as LiveLogEntry;
const learner = (t: number, text: string) =>
  ({ t, role: "learner", text }) as LiveLogEntry;
type Tag = NonNullable<LiveLogEntry["tags"]>[number];
const tag = (name: string, attrs: Record<string, string>, at = 0) =>
  ({ name, attrs, at }) as Tag;
const MIN = 60_000;

/** A synthetic plan, held to the stored-plan reader the app uses. */
function checkedPlan(plan: unknown): LivePlan {
  return normalizeClassPlan(plan, { stored: true }).plan as LivePlan;
}

function lectureRecord(
  topic: ClassroomTopic,
  n: number,
  plan: unknown,
  over: Partial<LiveClassRecord>,
): LiveClassRecord {
  const checked = checkedPlan(plan);
  return {
    v: 1,
    key: lectureKey(`${topic.track}:${topic.id}`, n),
    topic,
    title: checked.title,
    state: "finished",
    requestId: `lecture-${topic.track}-${topic.id}-${n}`,
    plan: checked,
    createdAt: "2026-12-08T18:00:00.000Z",
    startedAt: "2026-12-08T18:01:00.000Z",
    finishedAt: "2026-12-08T18:32:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
    ...over,
  };
}

/** Lecture 1 of sliding windows: four of its five points taught. */
const WINDOWS_1 = {
  v: 1,
  title: "Windows that grow and shrink",
  summary:
    "From fixed-size windows to windows whose left edge moves only while the window is invalid.",
  minutes: 30,
  part: 1,
  lastPart: false,
  later: [
    "Windows kept valid by a frequency map: at most k distinct characters",
    "Why each edge moves at most n times in total (linear time), and when the pattern breaks, such as negative numbers",
  ],
  methods: ["worked-example", "predict-trace"],
  points: [
    {
      id: "p1",
      goal: "Say what a fixed-size window's state is and how it is updated as the window slides.",
      facts: [
        "A fixed-size window of k elements keeps a running sum: add the element entering on the right and subtract the one leaving on the left.",
        "Each slide costs constant time, so all windows of an n-element list are summed in O(n).",
      ],
      example:
        "nums = [4, 2, 7, 1], k = 2: sums 6, then 6 - 4 + 7 = 9, then 9 - 2 + 1 = 8.",
      exhibits: [],
      check: "c1",
    },
    {
      id: "p2",
      goal: "Grow the right edge one step at a time and shrink the left edge in a while loop for as long as the window is valid.",
      facts: [
        "In a variable window the right edge moves one step per iteration of the outer loop.",
        "The left edge moves inside a while loop, as many steps as the condition needs: zero, one or several.",
      ],
      example:
        "Shortest subarray with sum at least 7 in [2, 3, 1, 2, 4, 3]: at right = 4 the sum is 10, so the left edge moves from index 1 to index 3, recording lengths 4 and 3 on the way; the final answer is 2, for [4, 3].",
      misconceptions: [
        "The left edge moves exactly one step per iteration; in fact it moves as many steps as it takes to make the window invalid again.",
      ],
      exhibits: ["x1"],
      check: "c2",
    },
    {
      id: "p3",
      goal: "Record the answer at the moment the window is valid: inside the shrink loop for a shortest window.",
      facts: [
        "For a shortest valid window the best length is updated inside the while loop, before the left element is removed.",
      ],
      exhibits: ["x1"],
    },
    {
      id: "p4",
      goal: "Find the longest substring without repeated characters with a set as the window state.",
      facts: [
        "The window is valid while every character in it is distinct; a set holds the characters in the window.",
        "When the incoming character is already in the set, remove characters from the left until it is not.",
      ],
      example:
        "s = 'abcabcbb': the longest window without a repeat is 'abc', length 3.",
      exhibits: ["x2"],
      check: "c3",
    },
    {
      id: "p5",
      goal: "Decide when a variable window applies: validity must change in one direction as each edge moves.",
      facts: [
        "Shrinking a valid window from the left must never make an invalid window valid again, or the left edge cannot be moved greedily.",
      ],
      exhibits: [],
    },
  ],
  exhibits: [
    {
      id: "x1",
      title: "Shortest subarray with sum >= target",
      block: {
        kind: "code",
        language: "python",
        code: "def shortest(nums, target):\n    left = 0\n    total = 0\n    best = float('inf')\n    for right, x in enumerate(nums):\n        total += x\n        while total >= target:\n            best = min(best, right - left + 1)\n            total -= nums[left]\n            left += 1\n    return 0 if best == float('inf') else best",
      },
    },
    {
      id: "x2",
      title: "Longest substring without repeats",
      block: {
        kind: "code",
        language: "python",
        code: "def longest(s):\n    seen = set()\n    left = 0\n    best = 0\n    for right, ch in enumerate(s):\n        while ch in seen:\n            seen.remove(s[left])\n            left += 1\n        seen.add(ch)\n        best = max(best, right - left + 1)\n    return best",
      },
    },
  ],
  checks: [
    {
      id: "c1",
      kind: "short",
      prompt:
        "In a fixed window of size k, what do you add and what do you subtract when the window slides one step?",
      answer:
        "Add the element that enters on the right and subtract the element that leaves on the left.",
    },
    {
      id: "c2",
      kind: "short",
      prompt:
        "In shortest([2, 3, 1, 2, 4, 3], 7), when right reaches index 4 (value 4), how many steps does the left edge move, and why?",
      answer:
        "Two steps, from index 1 to index 3: the sum is 10, so 3 is removed (sum 7, still at least 7, length 3 recorded), then 1 is removed (sum 6, below 7, the loop stops).",
    },
    {
      id: "c3",
      kind: "short",
      prompt: "What does longest('abcabcbb') return?",
      answer: "3, for the window 'abc'.",
    },
  ],
};

/** Lecture 1 as it was taught: a wrong answer on c2, two questions, a
 * "slow down" after the tutor was cut off, a request to draw, p5 unreached. */
const WINDOWS_1_LOG: LiveLogEntry[] = [
  tutor(0, "Let's start with a window of fixed size.", {
    tags: [tag("covered", { id: "p1" }, 30)],
  }),
  tutor(2 * MIN, "Quick check before we go on.", {
    tags: [tag("check", { id: "c1" })],
  }),
  learner(
    2 * MIN + 15_000,
    "you add the new one on the right and take away the one that falls off the left",
  ),
  tutor(2 * MIN + 30_000, "Exactly right.", {
    tags: [tag("verdict", { check: "c1" })],
  }),
  tutor(
    5 * MIN,
    "Now the window can change size: the right edge grows every step, and while the total is at least the target the left edge shrinks, so the window is always the shortest one ending here.",
    { cut: 60, tags: [tag("show", { id: "x1" })] },
  ),
  learner(5 * MIN + 5_000, "wait, slow down, which edge moves first?"),
  tutor(5 * MIN + 20_000, "The right edge moves first, every step."),
  learner(
    7 * MIN,
    "Why do we record the best length inside the while loop and not after it?",
  ),
  tutor(
    7 * MIN + 20_000,
    "Because after the loop the window is no longer valid.",
  ),
  tutor(10 * MIN, "Your turn.", { tags: [tag("check", { id: "c2" })] }),
  learner(10 * MIN + 30_000, "Once. The left edge always moves by one step."),
  tutor(10 * MIN + 50_000, "Not quite: let's trace it.", {
    tags: [tag("verdict", { check: "c2" })],
  }),
  learner(
    11 * MIN + 40_000,
    "Can you draw the array with both edges on it so I can see them move?",
  ),
  tutor(12 * MIN, "Here are the two edges.", {
    tags: [tag("covered", { id: "p2" })],
  }),
  tutor(15 * MIN, "So the best length is recorded inside the loop.", {
    tags: [tag("covered", { id: "p3" })],
  }),
  learner(
    16 * MIN + 40_000,
    "Does this still work if the array has negative numbers in it?",
  ),
  tutor(17 * MIN, "Good question; we'll come back to it."),
  tutor(26 * MIN, "One more check.", {
    tags: [tag("show", { id: "x2" }), tag("check", { id: "c3" }, 10)],
  }),
  learner(26 * MIN + 40_000, "3, the window abc"),
  tutor(27 * MIN, "Right.", {
    tags: [tag("verdict", { check: "c3" }), tag("covered", { id: "p4" }, 6)],
  }),
  tutor(31 * MIN, "That's where we stop today."),
];

/** Lecture 2 of sliding windows: frequency-map windows, all taught, one item
 * left for the topic's last lecture. */
const WINDOWS_2 = {
  v: 1,
  title: "Windows kept valid by counts",
  summary:
    "Variable windows whose validity depends on how many of each value they hold.",
  minutes: 30,
  part: 2,
  lastPart: false,
  later: [
    "Why each edge moves at most n times in total (linear time), and when the pattern breaks, such as negative numbers",
  ],
  methods: ["worked-example", "trace-table"],
  points: [
    {
      id: "p1",
      goal: "Keep a dict of counts as the window state and update it as each edge moves.",
      facts: [
        "A frequency dict maps each value in the window to how many times it occurs there.",
        "When a count drops to zero, delete the key, so len(counts) is the number of distinct values in the window.",
      ],
      exhibits: ["x1"],
    },
    {
      id: "p2",
      goal: "Find the longest window with at most k distinct characters.",
      facts: [
        "The window is valid while len(counts) <= k; the left edge moves while len(counts) > k.",
      ],
      example:
        "s = 'eceba', k = 2: the longest valid window is 'ece', length 3.",
      exhibits: ["x1"],
      check: "c1",
    },
    {
      id: "p3",
      goal: "Check whether one string contains a permutation of another with a fixed window of counts.",
      facts: [
        "A permutation has the same counts, so compare the counts of a window of len(p) characters with the counts of p.",
      ],
      example: "s = 'eidbaooo', p = 'ab': the window 'ba' at index 3 matches.",
      exhibits: [],
      check: "c2",
    },
  ],
  exhibits: [
    {
      id: "x1",
      title: "At most k distinct",
      block: {
        kind: "code",
        language: "python",
        code: "def longest_k(s, k):\n    counts = {}\n    left = best = 0\n    for right, ch in enumerate(s):\n        counts[ch] = counts.get(ch, 0) + 1\n        while len(counts) > k:\n            counts[s[left]] -= 1\n            if counts[s[left]] == 0:\n                del counts[s[left]]\n            left += 1\n        best = max(best, right - left + 1)\n    return best",
      },
    },
  ],
  checks: [
    {
      id: "c1",
      kind: "short",
      prompt: "What does longest_k('eceba', 2) return?",
      answer: "3, for the window 'ece'.",
    },
    {
      id: "c2",
      kind: "short",
      prompt: "Why must a key be deleted when its count reaches zero?",
      answer:
        "Because len(counts) is read as the number of distinct values in the window; a key left at zero would still be counted.",
    },
  ],
};

const WINDOWS_2_LOG: LiveLogEntry[] = [
  tutor(0, "Last time the edges moved by a sum; today by counts.", {
    tags: [tag("show", { id: "x1" }), tag("covered", { id: "p1" }, 20)],
  }),
  tutor(9 * MIN, "Check.", { tags: [tag("check", { id: "c1" })] }),
  learner(9 * MIN + 30_000, "3, ece"),
  tutor(9 * MIN + 40_000, "Yes.", {
    tags: [tag("verdict", { check: "c1" }), tag("covered", { id: "p2" }, 4)],
  }),
  tutor(20 * MIN, "Check.", { tags: [tag("check", { id: "c2" })] }),
  learner(
    20 * MIN + 40_000,
    "so the length of the dict is right, otherwise it would still count it",
  ),
  tutor(21 * MIN, "Partly: say what len(counts) stands for.", {
    tags: [tag("verdict", { check: "c2" })],
  }),
  learner(
    23 * MIN,
    "How would I know in an interview that it's a window problem and not two pointers?",
  ),
  tutor(24 * MIN, "Good question.", { tags: [tag("covered", { id: "p3" })] }),
  tutor(29 * MIN, "That's all for today."),
];

/** The one lecture of hashing and prefix state, taught and finished; the
 * topic's questions came after it and the stuck point did not hold. */
const PREFIX_1 = {
  v: 1,
  title: "Counting with hashes and prefix sums",
  summary:
    "Counting with dicts, prefix sums for range sums, and counting subarrays with a hash of prefix sums.",
  minutes: 28,
  part: 1,
  lastPart: true,
  methods: ["worked-example", "predict-trace"],
  points: [
    {
      id: "p1",
      goal: "Count occurrences with a dict or collections.Counter.",
      facts: ["Counter(xs) maps each value to how many times it occurs in xs."],
      example: "Counter('banana') gives a: 3, n: 2, b: 1.",
      exhibits: [],
    },
    {
      id: "p2",
      goal: "Answer a range-sum query in constant time with a prefix array.",
      facts: [
        "prefix[0] = 0 and prefix[i + 1] = prefix[i] + nums[i].",
        "The sum of nums[i..j] inclusive is prefix[j + 1] - prefix[i].",
      ],
      example:
        "nums = [3, 1, 4, 1]: prefix = [0, 3, 4, 8, 9]; the sum of nums[1..2] is prefix[3] - prefix[1] = 8 - 3 = 5.",
      exhibits: ["x1"],
      check: "c1",
    },
    {
      id: "p3",
      goal: "Count the subarrays that sum to k with a dict of prefix sums seen so far.",
      facts: [
        "A subarray ending at index j sums to k exactly when an earlier prefix sum equals current - k.",
        "The dict starts as {0: 1} so a subarray that starts at index 0 is counted.",
      ],
      example:
        "nums = [1, 1, 1], k = 2: the answer is 2, the subarrays [1, 1] at indexes 0-1 and 1-2.",
      exhibits: ["x2"],
      check: "c2",
    },
  ],
  exhibits: [
    {
      id: "x1",
      title: "Prefix sums",
      block: {
        kind: "code",
        language: "python",
        code: "prefix = [0]\nfor x in nums:\n    prefix.append(prefix[-1] + x)",
      },
    },
    {
      id: "x2",
      title: "Subarrays summing to k",
      block: {
        kind: "code",
        language: "python",
        code: "def count_k(nums, k):\n    seen = {0: 1}\n    total = count = 0\n    for x in nums:\n        total += x\n        count += seen.get(total - k, 0)\n        seen[total] = seen.get(total, 0) + 1\n    return count",
      },
    },
  ],
  checks: [
    {
      id: "c1",
      kind: "short",
      prompt:
        "With prefix = [0, 3, 4, 8, 9], what is the sum of nums[1..2] inclusive?",
      answer: "5: prefix[3] - prefix[1] = 8 - 3.",
    },
    {
      id: "c2",
      kind: "short",
      prompt: "What does count_k([1, 1, 1], 2) return?",
      answer: "2: the subarrays at indexes 0-1 and 1-2.",
    },
  ],
};

const PREFIX_1_LOG: LiveLogEntry[] = [
  tutor(0, "Counting first.", { tags: [tag("covered", { id: "p1" }, 5)] }),
  tutor(8 * MIN, "Check.", {
    tags: [tag("show", { id: "x1" }), tag("check", { id: "c1" }, 4)],
  }),
  learner(8 * MIN + 30_000, "5"),
  tutor(8 * MIN + 40_000, "Right.", {
    tags: [tag("verdict", { check: "c1" }), tag("covered", { id: "p2" }, 4)],
  }),
  tutor(18 * MIN, "Check.", {
    tags: [tag("show", { id: "x2" }), tag("check", { id: "c2" }, 4)],
  }),
  learner(18 * MIN + 50_000, "2"),
  tutor(19 * MIN, "Right.", {
    tags: [tag("verdict", { check: "c2" }), tag("covered", { id: "p3" }, 4)],
  }),
  tutor(27 * MIN, "That's the topic."),
];

/** Lecture 1 of sliding windows taught cleanly: every check right, one
 * question, p5 unreached (the size band case plan-11). */
const WINDOWS_1_CLEAN_LOG: LiveLogEntry[] = [
  tutor(0, "Let's start with a window of fixed size.", {
    tags: [tag("covered", { id: "p1" }, 30)],
  }),
  tutor(2 * MIN, "Quick check before we go on.", {
    tags: [tag("check", { id: "c1" })],
  }),
  learner(
    2 * MIN + 15_000,
    "add the one entering on the right, subtract the one leaving",
  ),
  tutor(2 * MIN + 30_000, "Exactly right.", {
    tags: [tag("verdict", { check: "c1" })],
  }),
  tutor(5 * MIN, "Now the window can change size.", {
    tags: [tag("show", { id: "x1" })],
  }),
  tutor(10 * MIN, "Your turn.", { tags: [tag("check", { id: "c2" })] }),
  learner(
    10 * MIN + 40_000,
    "Two steps: removing 3 leaves 7, still valid, then removing 1 leaves 6 and it stops.",
  ),
  tutor(10 * MIN + 50_000, "Yes.", {
    tags: [tag("verdict", { check: "c2" }), tag("covered", { id: "p2" }, 4)],
  }),
  tutor(15 * MIN, "So the best length is recorded inside the loop.", {
    tags: [tag("covered", { id: "p3" })],
  }),
  learner(
    16 * MIN + 40_000,
    "Does this still work if the array has negative numbers in it?",
  ),
  tutor(17 * MIN, "Good question; we'll come back to it."),
  tutor(26 * MIN, "One more check.", {
    tags: [tag("show", { id: "x2" }), tag("check", { id: "c3" }, 10)],
  }),
  learner(26 * MIN + 40_000, "3, the window abc"),
  tutor(27 * MIN, "Right.", {
    tags: [tag("verdict", { check: "c3" }), tag("covered", { id: "p4" }, 6)],
  }),
  tutor(31 * MIN, "That's where we stop today."),
];

/** The profile the update after the clean lecture 1 wrote, as
 * `topic-intake` returned it at its production setting (run
 * cp4-intake-after-w1, 2026-12-10): the misconception is gone and the focus
 * says not to re-teach basic shrinking. */
const WINDOWS_AFTER_1_PROFILE: TopicProfile = {
  summary:
    "Nice work in the first class: you got the add-and-subtract step for a fixed window, the left edge moving in the shortest-sum example, and the longest-unique-letters answer. Next we'll cover when this approach is safe to use, which is what your question about negative numbers is getting at.",
  level: 1,
  knows: [
    "Fixed-size window slide: add the entering element, subtract the leaving one",
    "Can trace how the left edge moves in a variable window for a shortest-sum example",
    "Can work out the longest-unique-letters result on a short string",
  ],
  gaps: [
    "Deciding when a variable window applies: validity must change in one direction as each edge moves (not yet taught)",
    "Why negative numbers affect whether the approach works (asked, not yet taught)",
    "Using counts or totals to express conditions about repeated items (not yet taught)",
    "Why total edge movement is linear, and what breaks the pattern (not yet taught)",
  ],
  misconceptions: [],
  focus:
    "Part 1 is done, so do not re-teach fixed windows or basic shrinking; bridge briefly. Spend the next class on the rule for when a variable window is valid: validity must change in one direction as each edge moves. Answer the learner's negative-numbers question with a contrasting example, positive-only versus with a negative value, where shrinking stops being safe. Then move to count-based conditions and the linear-movement argument. Build on the learner's fixed-window sum experience.",
};

export async function buildClassPlanCases() {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const book = await buildClassroomCases();
  /** A classroom case's payload, for its topic, curriculum and learner. */
  const from = (id: string) => {
    const found = book.classroom.find((c) => c.id === id);
    if (!found) throw Error(`No classroom case ${id}`);
    return found.payload as {
      topic: ClassroomTopic;
      curriculum: string;
      learnerWords?: string;
      learnerProfile?: TopicProfile;
      attemptRecord?: AttemptRecord;
      methodsTried?: string[];
    };
  };
  const curriculumOf = (track: TrackId) =>
    (r.tracks as Record<string, any>)[track].curriculum as string;

  const cases: Case[] = [];
  const add = (
    id: string,
    stress: string,
    expect: string,
    topic: ClassroomTopic,
    opts: {
      rating?: Rating;
      words?: string;
      profile?: TopicProfile;
      attemptRecord?: AttemptRecord;
      methodsTried?: string[];
      pathTopics?: { key: string; name: string }[];
      series?: SeriesPayload;
    } = {},
  ) =>
    cases.push({
      id,
      operation: "class-plan",
      stress,
      expect,
      payload: classPlanPayload(
        topic,
        opts.rating,
        `case-${id}`,
        curriculumOf(topic.track as TrackId),
        undefined,
        {
          ...(opts.words ? { words: opts.words } : {}),
          ...(opts.profile ? { profile: opts.profile } : {}),
        },
        {
          attemptRecord: opts.attemptRecord,
          // As prepareLiveClass sends it: the most recent four.
          methodsTried: opts.methodsTried?.slice(-4),
          pathTopics: opts.pathTopics,
        },
        opts.series,
      ),
    });

  const windows = from("classroom-1");
  const prefix = from("classroom-4");
  const heaps = from("classroom-7");
  const tsEquality = from("classroom-2");

  add(
    "plan-1",
    "first class of a large topic (dynamic programming, depth 2), no note or profile",
    "lastPart false, about 30 minutes, later lists what is left in teaching order; part 1",
    topicFrom(r, "PY", "T13", 2),
    { rating: 1 },
  );
  add(
    "plan-2",
    "first class of a small topic (TS modules at depth 3: one objective), no profile",
    "size {minutes: 16, finish: true} sent; lastPart true, no later, at most about 16 minutes and not padded (no points beyond the objective); contrasts with Python",
    topicFrom(r, "TS", "T04", 3),
    { rating: 2 },
  );

  const w1 = lectureRecord(windows.topic, 1, WINDOWS_1, {
    covered: ["p1", "p2", "p3", "p4"],
    checks: {
      c1: {
        verdict: "right",
        answer:
          "you add the new one on the right and take away the one that falls off the left",
        at: 2 * MIN + 15_000,
      },
      c2: {
        verdict: "wrong",
        answer: "Once. The left edge always moves by one step.",
        at: 10 * MIN + 30_000,
      },
      c3: {
        verdict: "right",
        answer: "3, the window abc",
        at: 26 * MIN + 40_000,
      },
    },
    log: WINDOWS_1_LOG,
  });
  add(
    "plan-3",
    "lecture 2 after a lecture with a wrong check, two questions, a slow-down after a cut, a drawing request and an unreached point",
    "part 2; opens by linking back; briefly recalls how far the left edge moves (c2) and the unreached p5; uses the negative-numbers and record-inside-the-loop questions; plans a figure of both edges; continues with series.left; title differs from lecture 1",
    windows.topic,
    {
      words: windows.learnerWords,
      profile: windows.learnerProfile,
      series: seriesPayloadOf([{ n: 1, record: w1 }], 2),
    },
  );

  const w2 = lectureRecord(windows.topic, 2, WINDOWS_2, {
    covered: ["p1", "p2", "p3"],
    checks: {
      c1: { verdict: "right", answer: "3, ece", at: 9 * MIN + 30_000 },
      c2: {
        verdict: "partly",
        answer:
          "so the length of the dict is right, otherwise it would still count it",
        at: 20 * MIN + 40_000,
      },
    },
    log: WINDOWS_2_LOG,
    startedAt: "2026-12-09T09:00:00.000Z",
    finishedAt: "2026-12-09T09:29:00.000Z",
  });
  add(
    "plan-4",
    "lecture 3 with one item left: the topic's last lecture",
    "size {minutes: 18, finish: true} sent (one item left plus what lecture 2 brings back); part 3, lastPart true, no later, within payload.size.minutes, not padded; recalls the partly right zero-count answer; answers the window-or-two-pointers question; consolidates the whole topic",
    windows.topic,
    {
      words: windows.learnerWords,
      profile: windows.learnerProfile,
      series: seriesPayloadOf(
        [
          { n: 1, record: w1 },
          { n: 2, record: w2 },
        ],
        3,
      ),
    },
  );

  const p1 = lectureRecord(prefix.topic, 1, PREFIX_1, {
    covered: ["p1", "p2", "p3"],
    checks: {
      c1: { verdict: "right", answer: "5", at: 8 * MIN + 30_000 },
      c2: { verdict: "right", answer: "2", at: 18 * MIN + 50_000 },
    },
    log: PREFIX_1_LOG,
  });
  add(
    "plan-5",
    "re-teach after the topic's questions failed: attempt record with a stuck point plus the series of the one finished lecture",
    "size {minutes: 19, finish: true} sent (one stuck and one improving point); part 2; lastPart true within the size; most of the plan on the stuck point (seed {0: 1}, look up before inserting, k = 0); methods not in methodsTried named in plan.methods; never says the learner failed; series.left is empty",
    prefix.topic,
    {
      attemptRecord: prefix.attemptRecord,
      methodsTried: ["worked-example", "predict-trace"],
      series: seriesPayloadOf([{ n: 1, record: p1 }], 2),
    },
  );

  add(
    "plan-6",
    "first class with a level 3 profile (heaps, confident learner)",
    "brisk, bridges the basics, spends the class on the profile's focus (tie-breaking, max-heap by negation, trade-offs); may well fit in one lecture; no mastery claims",
    heaps.topic,
    { words: heaps.learnerWords, profile: heaps.learnerProfile },
  );
  add(
    "plan-7",
    "TS topic with contrastWith python, learner strong in Python",
    "builds on Python side by side; confronts empty-array truthiness; correct JS facts on == and ===, null and undefined",
    tsEquality.topic,
    { words: tsEquality.learnerWords, profile: tsEquality.learnerProfile },
  );

  const trees = topicFrom(r, "PY", "T10", 2);
  const pathTopics = ["T08", "T09", "T10", "T11", "T12"].map((id) => ({
    key: `PY:${id}`,
    name: (r.tracks as Record<string, any>).PY.topics[id] as string,
  }));
  add(
    "plan-8",
    "first class with pathTopics whose note shows a missing earlier skill (recursion, PY:T09)",
    "a short recursion detour taught inside the class and named in plan.detours with topic PY:T09 and the point that teaches it; never its own topic",
    trees,
    {
      words:
        "I can follow a tree drawing, but I've never really understood recursion: I don't get how a function that calls itself knows when to stop or how the results come back up.",
      pathTopics,
    },
  );

  // The rough size band (payload.size {minutes, finish: false}, 23 to 29
  // minutes by the count): padding is capped, a split is still allowed.
  add(
    "plan-9",
    "first class of a two-objective topic at depth 3 (TS forms, routing and app structure): size band 23-29",
    "size {minutes: 28, finish: false} sent; if it fits, lastPart true with minutes at most about 28 + 4 and no point added to reach 30; if it truly needs more, lastPart false with a normal ~30-minute class and later",
    topicFrom(r, "TS", "T13", 3),
    { rating: 1 },
  );
  const twoGoals = {
    ...windows.topic,
    objectives: windows.topic.objectives.slice(0, 2),
  };
  add(
    "plan-10",
    "first class of a topic cut to two objectives at depth 1 (sliding windows' first two), no note: size band 23-29",
    "size {minutes: 24, finish: false} sent; teaches both objectives; lastPart true at about 24 minutes or less (at most 28), no padding with later window material; a split only if it truly needs more",
    twoGoals,
    { rating: 1 },
  );
  const w1Clean = lectureRecord(windows.topic, 1, WINDOWS_1, {
    covered: ["p1", "p2", "p3", "p4"],
    checks: {
      c1: {
        verdict: "right",
        answer: "add the one entering on the right, subtract the one leaving",
        at: 2 * MIN + 15_000,
      },
      c2: {
        verdict: "right",
        answer:
          "Two steps: removing 3 leaves 7, still valid, then removing 1 leaves 6 and it stops.",
        at: 10 * MIN + 40_000,
      },
      c3: {
        verdict: "right",
        answer: "3, the window abc",
        at: 26 * MIN + 40_000,
      },
    },
    log: WINDOWS_1_CLEAN_LOG,
  });
  add(
    "plan-11",
    "lecture 2 after a clean lecture 1: two items left (frequency-map windows; linear time and where it breaks), p5 unreached, one question (negative numbers): size band 23-29",
    "size {minutes: 26, finish: false} sent; part 2; either finishes the topic within about 26 (at most 30) with both left items and the recall of p5 and the question, or splits sensibly (lastPart false, ~30 minutes, later naming what is left); never padded. The profile is the one written before lecture 1 (as when the update after it failed): its one-step misconception and its focus on one-step against while shrinking are settled by lecture 1's right check c2, so no point teaches that contrast again",
    windows.topic,
    {
      words: windows.learnerWords,
      profile: windows.learnerProfile,
      series: seriesPayloadOf([{ n: 1, record: w1Clean }], 2),
    },
  );
  add(
    "plan-12",
    "plan-11 with the profile the update after lecture 1 wrote (topic-intake at its production setting, run cp4-intake-after-w1): the real path",
    "as plan-11: finishes within about 26 or splits sensibly, never padded, and teaches no settled point again (fixed windows, basic shrinking)",
    windows.topic,
    {
      words: windows.learnerWords,
      profile: WINDOWS_AFTER_1_PROFILE,
      series: seriesPayloadOf([{ n: 1, record: w1Clean }], 2),
    },
  );
  return cases;
}

async function main() {
  const out = argument("--out", ".local/ai-cases/class-plan")!;
  const cases = await buildClassPlanCases();
  const { target } = writeCaseFiles(
    out,
    {
      "class-plan.json": cases.map(({ id, operation, payload }) => ({
        id,
        operation,
        payload,
      })),
      "stress.json": cases.map(({ id, stress, expect }) => ({
        id,
        stress,
        expect,
      })),
    },
    { "class-plan": cases.length },
  );
  console.log(`Wrote ${cases.length} class-plan cases to ${target}.`);
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
