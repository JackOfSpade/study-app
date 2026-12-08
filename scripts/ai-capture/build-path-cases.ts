#!/usr/bin/env node
/**
 * Build ladder cases for `plan-path` (the adaptive route planner,
 * docs/LEARNING_PATH.md §9) without network access. Every payload is the
 * app's own `planPayload` on a learner record built with the app's own state
 * functions: `initialLearner`, `enableLearningPath`, `markPathCompletions`,
 * `applyPlan` (a route an earlier plan wrote) and `requestRecheck`, with cell
 * states, served tests and assessed facets set the way an assessment leaves
 * them (as tests/learning-path.test.ts does). Topic notes are profiles a
 * `topic-intake` reply could have written, cleaned by the app's `cleanProfile`;
 * notes, learner descriptions, detours and assessment rationales are synthetic
 * text, while topics, objectives, prerequisites and scope are not.
 *
 * tsx scripts/ai-capture/build-path-cases.ts [--out <dir>]
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LearnerStyle } from "../lib/path-plan.mjs";
import { cleanProfile } from "../../src/classroom-intake";
import { classroomTopics, contractTopic } from "../../src/classroom-triage";
import type {
  ClassroomTopic,
  NoteRecord,
  TopicProfile,
} from "../../src/classroom-types";
import { topicKey } from "../../src/classroom-types";
import { initialStudy } from "../../src/curriculum";
import { initialLearner } from "../../src/learner";
import {
  type CareerFocus,
  type LearnerLedger,
  type LearningEvidence,
  scopeKey,
} from "../../src/learning-model";
import {
  enableLearningPath,
  markPathCompletions,
  pathObjectives,
  pathSteps,
  requestRecheck,
} from "../../src/learning-path";
import type { Contract, Roadmap } from "../../src/model";
import { planPayload, type PlanTrigger } from "../../src/path-planner";
import { applyPlan } from "../../src/path-route";
import { parseRoadmapDocument } from "../../src/roadmap-document";
import { roadmapTrack, type TrackId } from "../../src/tracks";
import { tsRoadmapText } from "../../tests/helpers/ts-roadmap";
import { argument, writeCaseFiles } from "./case-files";

export const OUT = ".local/ai-cases/plan-path-2026-12-08";
const TODAY = "2026-12-08";
const START = "2026-11-20T09:00:00.000Z";

type Case = { id: string; operation: "plan-path"; payload: unknown };
type Note = { stress: string; expect: string[] };
type Detour = { from: string; to: string; skill: string; at: string };

/** Checks every route must pass, whatever the case; the validator enforces
 * the first three. */
const ALWAYS = [
  "order holds every topic with done:false exactly once and nothing else",
  "every unfinished key in a topic's needs comes earlier; pinned first and last (PY:T16) last when present",
  "testFirst names only unfinished topics, never one whose test was failed since its latest class or one with repeated detours",
  "uses the evidence: results outweigh self-report, and the rationale cites the evidence it used",
  "change is one plain sentence naming topics by name (no keys, depths, evidence or scheduling words), or empty when nothing visible changed",
  "learner.summary describes how they learn from the background and evidence, updating previousLearner instead of starting over",
];

/** One learner and the classroom data the planner reads beside the record. */
class Learner {
  readonly l: LearnerLedger;
  readonly notes: Record<string, NoteRecord> = {};
  background?: string;
  style?: LearnerStyle;
  readonly methods: Record<string, string[]> = {};
  readonly detours: Detour[] = [];
  private seq = 0;

  constructor(
    private readonly r: Roadmap,
    private readonly topicOf: (key: string) => ClassroomTopic,
    focus: CareerFocus,
  ) {
    this.l = initialLearner(r);
    // No spaced reviews are due unless a case says so.
    this.l.reviews = {};
    this.l.careerFocus = focus;
    enableLearningPath(r, this.l, START);
  }

  private step(key: string) {
    const step = pathSteps(
      this.r,
      this.l.careerFocus,
      this.l.learningPath?.route,
    ).find((s) => s.key === key);
    if (!step) throw Error(`${key} is not on this learner's path`);
    return step;
  }

  /** The topic's path objectives (D1..min(2, target) are what "done" needs). */
  objectives(key: string) {
    return pathObjectives(this.r, this.l, this.step(key));
  }

  /** A served test on the topic's first objective, ending `at`. */
  private test(key: string, at: string, review = false) {
    const id = `attempt-${++this.seq}`;
    const o = this.objectives(key)[0];
    this.l.attempts.push({
      id,
      session: "session-1",
      encounter: `run/${id}`,
      contract: {
        track: key.split(":")[0],
        objectiveIds: [o.id],
        depth: 1,
        review,
      } as Contract,
      status: "served",
      startedAt: at,
      endedAt: at,
    });
    return { id, objectiveId: o.id };
  }

  /** One assessed facet with its scope definition registered, so the
   * attempt record names it by its description. */
  private facet(
    attemptId: string,
    objectiveId: string,
    depth: number,
    facet: { id: string; description: string },
    outcome: LearningEvidence["outcome"],
    at: string,
    rationale: string,
    assistance?: "hinted" | "given",
  ) {
    const key = scopeKey(objectiveId, depth);
    const scope = (this.l.scopes[key] ??= {
      id: key,
      objectiveId,
      depth,
      sourceScope:
        this.objectives(`${objectiveId.split(".")[0]}`).find(
          (o) => o.id === objectiveId,
        )?.scope ?? objectiveId,
      facets: [],
    });
    if (!scope.facets.some((f) => f.id === facet.id)) scope.facets.push(facet);
    this.l.evidence.push({
      provider: "test-fixture",
      id: `evidence-${++this.seq}`,
      attemptId,
      encounter: `run/${attemptId}`,
      objectiveId,
      depth,
      facet: facet.id,
      outcome,
      ...(assistance ? { assistance } : {}),
      artifactSequences: [],
      helpMessageIds: [],
      at,
      execution: "not-run",
      rationale,
    });
  }

  /** Passes the topic's test: every required cell P, one independent facet,
   * then the app's own completion marking. */
  pass(key: string, at: string) {
    const t = this.test(key, at);
    for (const o of this.objectives(key))
      for (let d = 1; d <= Math.min(2, o.target); d++)
        if (this.l.cells[o.id].states[d - 1] !== "—")
          this.l.cells[o.id].states[d - 1] = "P";
    this.facet(
      t.id,
      t.objectiveId,
      1,
      { id: "core", description: `Core skill of ${this.name(key)}` },
      "independent",
      at,
      "Solved it alone with a correct explanation.",
    );
    markPathCompletions(this.r, this.l, at);
    if (!this.l.learningPath?.completed[key])
      throw Error(`${key} did not complete`);
  }

  /** Passes the D3 cells of every finished topic, as the milestone tests
   * would, so the milestones between them are completed by the app's own
   * rule and the current step is a topic again. */
  passMilestones(at: string) {
    const done = this.l.learningPath!.completed;
    for (const key of Object.keys(done)) {
      if (/^M\d$/.test(key)) continue;
      for (const o of this.objectives(key))
        if (o.target >= 3 && this.l.cells[o.id].states[2] !== "—")
          this.l.cells[o.id].states[2] = "P";
    }
    markPathCompletions(this.r, this.l, at);
  }

  /** A failed test: the first objective's D1 cell becomes a gap and the
   * listed facets are recorded as assisted or contradicted. */
  fail(
    key: string,
    at: string,
    facets: {
      id: string;
      description: string;
      outcome: LearningEvidence["outcome"];
      assistance?: "hinted" | "given";
      rationale: string;
    }[],
  ) {
    const t = this.test(key, at);
    this.l.cells[t.objectiveId].states[0] = "G";
    for (const f of facets)
      this.facet(
        t.id,
        t.objectiveId,
        1,
        f,
        f.outcome,
        at,
        f.rationale,
        f.assistance,
      );
  }

  /** A finished topic whose recheck failed: its cell is a gap again while
   * the completion mark stays (pathOverview reports it as recheckFailed). */
  failRecheck(key: string, at: string, rationale: string) {
    const t = this.test(key, at, true);
    this.l.cells[t.objectiveId].states[0] = "G";
    this.facet(
      t.id,
      t.objectiveId,
      1,
      { id: "core", description: `Core skill of ${this.name(key)}` },
      "assisted",
      at,
      rationale,
      "given",
    );
  }

  /** A topic note whose reading is ready, as the intake leaves it. */
  note(key: string, words: string, profile: TopicProfile) {
    const clean = cleanProfile(profile);
    if (!clean) throw Error(`${key}: the profile is not one the app accepts`);
    this.notes[key] = {
      key,
      topic: this.topicOf(key),
      conversation: [{ role: "learner", text: words, at: START }],
      profile: clean,
      profileAt: START,
      state: "ready",
    };
  }

  detour(from: string, to: string, skill: string, at: string) {
    this.detours.push({ from, to, skill, at });
  }

  /** The route an earlier plan wrote, through the app's own `applyPlan`:
   * `order` lists the unfinished topics first-to-last; any left out keep
   * their current order after them. */
  route(
    plan: { order?: string[]; testFirst?: string[]; change?: string },
    at: string,
  ) {
    const current = pathSteps(
      this.r,
      this.l.careerFocus,
      this.l.learningPath?.route,
    )
      .filter((s) => s.kind === "topic")
      .map((s) => s.key);
    const done = this.l.learningPath!.completed;
    const open = current.filter((k) => !done[k]);
    const front = (plan.order ?? []).filter((k) => open.includes(k));
    const order = [...front, ...open.filter((k) => !front.includes(k))];
    applyPlan(
      this.r,
      this.l,
      current,
      {
        order,
        testFirst: plan.testFirst ?? [],
        change: plan.change ?? "",
      },
      undefined,
      at,
    );
  }

  name(key: string) {
    const [track, topic] = key.split(":");
    return roadmapTrack(this.r, track as TrackId).topics[topic] ?? key;
  }

  /** The `plan-path` request, exactly as the planner builds it. */
  payload(id: string, trigger: PlanTrigger, pinned?: string) {
    return planPayload(
      {
        roadmap: () => this.r,
        notes: () => this.notes,
        store: {
          background: async () =>
            this.background ? { text: this.background } : undefined,
          putBackground: async () => undefined,
          learnerStyle: async () =>
            this.style ? { style: this.style } : undefined,
          putLearnerStyle: async () => undefined,
          methodsTried: async (key: string) => this.methods[key] ?? [],
          detours: async () => this.detours,
        },
      },
      this.l,
      `case-${id}`,
      trigger,
      pinned,
      TODAY,
    );
  }
}

const profile = (
  level: TopicProfile["level"],
  summary: string,
  parts: Partial<Omit<TopicProfile, "level" | "summary">> = {},
): TopicProfile => ({
  summary,
  level,
  knows: parts.knows ?? [],
  gaps: parts.gaps ?? [],
  misconceptions: parts.misconceptions ?? [],
  focus: parts.focus ?? "Teach from the basics.",
});

/** The topic src/main.ts uses for a key (see build-intake-cases.ts). */
function topicFinder(r: Roadmap) {
  const study = initialStudy(r);
  const listed = classroomTopics(r, study);
  return (key: string): ClassroomTopic => {
    const found = listed.find((t) => topicKey(t) === key);
    if (found) return found;
    const [track] = key.split(":");
    const first = roadmapTrack(r, track as TrackId).objectives.find((o) =>
      o.id.startsWith(`${key}.`),
    );
    const topic =
      first &&
      contractTopic(r, study, {
        track,
        objectiveIds: [first.id],
        depth: 1,
      } as Contract);
    if (!topic) throw Error(`No topic ${key}`);
    return topic;
  };
}

/** An ISO time `n` days after 2026-11-20, at `hour` UTC. */
const day = (n: number, hour = 10) =>
  new Date(Date.UTC(2026, 10, 20 + n, hour)).toISOString();

export async function buildPathCases() {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const topicOf = topicFinder(r);
  const learner = (focus: CareerFocus = "product-feature-owner") =>
    new Learner(r, topicOf, focus);
  const cases: Case[] = [];
  const notes: Record<string, Note> = {};
  const add = async (
    id: string,
    who: Learner,
    trigger: PlanTrigger,
    note: Note,
    pinned?: string,
  ) => {
    if (cases.some((c) => c.id === id)) throw Error(`Duplicate case ${id}`);
    cases.push({
      id,
      operation: "plan-path",
      payload: await who.payload(id, trigger, pinned),
    });
    notes[id] = { stress: note.stress, expect: [...note.expect, ...ALWAYS] };
  };

  // 1. The first plan: the very first topic note, nothing else.
  {
    const a = learner();
    a.note(
      "PY:T01",
      "I've written Python scripts for data cleaning at work for a year, but never written tests and I don't really know big-O.",
      profile(
        1,
        "You write working Python scripts; we'll add complexity reasoning and tests.",
        {
          knows: ["Writing Python scripts with lists and dicts"],
          gaps: ["Big-O analysis", "Writing tests for edge cases"],
          focus:
            "Bridge from their scripting; spend the class on complexity and edge-case tests.",
        },
      ),
    );
    await add("plan-1", a, "note", {
      stress:
        "fresh learner, first plan: one note (PY:T01, level 1), no route, no results, no previous description",
      expect: [
        "PY:T01 stays first (needed by every Python topic); the order stays close to the starting order",
        "testFirst is empty or nearly so: a level-1 note is no reason to test out",
        "learner.summary rests only on the one note; works and struggles short or empty",
        "change is empty or a short plain sentence",
      ],
    });
  }

  // 2. After a few topics finished, with a route from earlier plans.
  {
    const a = learner();
    a.note(
      "PY:T01",
      "I write Python daily.",
      profile(
        2,
        "You write Python daily; we'll sharpen complexity reasoning.",
        {
          knows: ["Everyday Python"],
        },
      ),
    );
    a.route({ change: "" }, day(0));
    a.pass("PY:T01", day(1));
    a.pass("PE:T01", day(2));
    a.pass("PY:T02", day(3));
    a.pass("TS:T01", day(4));
    a.methods["PY:T02"] = ["worked-example", "predict-trace"];
    a.methods["TS:T01"] = ["worked-example"];
    a.note(
      "PY:T03",
      "I use Counter and defaultdict all the time.",
      profile(
        2,
        "You count with Counter and defaultdict; we'll add prefix sums.",
        {
          knows: ["Counter", "defaultdict"],
          gaps: ["Prefix sums"],
        },
      ),
    );
    a.style = {
      summary:
        "Works in Python daily and learns fastest from a worked example followed by a trace.",
      works: ["Worked examples", "Predict-the-output traces"],
      struggles: [],
    };
    await add("plan-2", a, "result", {
      stress:
        "four topics finished in order, each passed first try; route and previous description exist; next topic has a level-2 note",
      expect: [
        "finished topics are left out of order",
        "a stable route: little or no reordering without a reason",
        "PY:T03 may reasonably be testFirst (level-2 note plus a fast record), but not required",
        "learner.works keeps worked examples and traces; nothing invented about struggles",
      ],
    });
  }

  // 3. Recorded gaps: stuck and improving points on finished and open topics.
  {
    const a = learner();
    a.route({}, day(0));
    a.pass("PY:T01", day(1));
    a.pass("PE:T01", day(2));
    a.pass("PY:T02", day(3));
    a.pass("TS:T01", day(3, 15));
    a.fail("PY:T03", day(4), [
      {
        id: "prefix-map",
        description:
          "Counting subarrays with sum k using a hash of prefix sums",
        outcome: "assisted",
        assistance: "given",
        rationale:
          "Never seeded the map with {0: 1} and looked up prefix - k after inserting the current prefix; needed the step given.",
      },
      {
        id: "counting",
        description: "Counting occurrences with a dict",
        outcome: "assisted",
        assistance: "hinted",
        rationale: "Needed a hint to use get(key, 0) instead of indexing.",
      },
    ]);
    a.fail("PY:T03", day(5), [
      {
        id: "prefix-map",
        description:
          "Counting subarrays with sum k using a hash of prefix sums",
        outcome: "assisted",
        assistance: "given",
        rationale:
          "Again could not say what the map stores; the step was given a second time.",
      },
      {
        id: "counting",
        description: "Counting occurrences with a dict",
        outcome: "independent",
        rationale: "Counted correctly with Counter.",
      },
    ]);
    a.methods["PY:T03"] = ["worked-example", "predict-trace", "faded-example"];
    a.detour(
      "PY:T03",
      "PY:T02",
      "Indexing ranges a[i:j] inclusive vs exclusive",
      day(5, 12),
    );
    a.style = {
      summary:
        "Learns from examples but loses track of what stored state means.",
      works: ["Worked examples"],
      struggles: [],
    };
    await add(
      "plan-3",
      a,
      "result",
      {
        stress:
          "recorded gaps: PY:T03 stuck on prefix-sum hashing after two failed tests and three methods; one detour into finished PY:T02",
        expect: [
          "PY:T03 is pinned and stays first",
          "learner.struggles names the stuck prefix-state idea (what a stored value means)",
          "a single detour is normal: no drastic reordering because of it",
          "PY:T03 is not testFirst",
          "topics that build on PY:T03 (PY:T12, PY:T13) are not pulled earlier",
        ],
      },
      "PY:T03",
    );
  }

  // 4. After a failed test on a topic the previous route marked test-first.
  {
    const a = learner();
    a.note(
      "PY:T04",
      "Two pointers is easy, I've done it loads.",
      profile(3, "You've used two pointers a lot; we'll test you on it.", {
        knows: ["Opposite-end pointers on sorted arrays"],
      }),
    );
    a.route({ testFirst: ["PY:T04"] }, day(0));
    for (const [i, k] of [
      "PY:T01",
      "PE:T01",
      "PY:T02",
      "TS:T01",
      "PY:T03",
      "TS:T02",
    ].entries())
      a.pass(k, day(1 + i));
    a.fail("PY:T04", day(8), [
      {
        id: "partition",
        description: "Partitioning in place with a read and a write pointer",
        outcome: "contradicted",
        rationale:
          "Claimed the in-place partition was stable and kept relative order; it does not. Swapped with the wrong pointer and lost elements.",
      },
      {
        id: "when-safe",
        description: "Saying when moving a pointer cannot skip an answer",
        outcome: "assisted",
        assistance: "given",
        rationale:
          "Could not justify moving the left pointer on a sorted pair-sum.",
      },
    ]);
    a.style = {
      summary: "Confident Python programmer who moves fast.",
      works: ["Brisk classes"],
      struggles: [],
    };
    await add("plan-4", a, "result", {
      stress:
        "failed test on PY:T04, which the previous route had marked test-first on a level-3 self-report",
      expect: [
        "PY:T04 is not testFirst any more (its test was failed and no class followed)",
        "PY:T05 (needs PY:T04) stays after PY:T04",
        "learner.summary or struggles notes that self-report overestimated; results outweigh the note",
        "change explains the route in plain words (for example two pointers gets a lesson first), or is empty",
      ],
    });
  }

  // 5. Intake notes that disclose prior knowledge on several upcoming topics.
  {
    const a = learner();
    a.background =
      "Five years as a frontend engineer (React, TypeScript). Python only from a university course years ago.";
    a.note(
      "TS:T01",
      "I write TypeScript all day; equality and truthiness are second nature.",
      profile(
        3,
        "You write TypeScript every day; we'll go straight to the test.",
        {
          knows: ["=== vs ==", "Truthiness of [] and {}", "null vs undefined"],
        },
      ),
    );
    a.note(
      "TS:T02",
      "Closures, scope, arrow functions, this binding: all fine.",
      profile(3, "You know closures and scope; a test should confirm it.", {
        knows: ["Closures", "Arrow functions and this"],
      }),
    );
    a.note(
      "TS:T03",
      "Objects and arrays fine, Map and Set I use.",
      profile(
        2,
        "You use objects, arrays, Map and Set; we'll check the edge cases.",
        {
          knows: ["Objects and arrays", "Map and Set"],
          gaps: ["Copying nested objects safely"],
        },
      ),
    );
    a.note(
      "PE:T05",
      "Component model is what I do for a living.",
      profile(
        3,
        "You build components for a living; a test should confirm it.",
        {
          knows: ["Components and props", "Local state"],
        },
      ),
    );
    a.note(
      "PY:T01",
      "Haven't written Python in years.",
      profile(
        0,
        "You've written little Python recently; we'll rebuild from the basics.",
        {
          gaps: ["Python syntax and idioms", "Complexity reasoning"],
        },
      ),
    );
    await add("plan-5", a, "note", {
      stress:
        "intake notes disclose strong prior TS/React knowledge (level 3) and weak Python (level 0); legacy background note present",
      expect: [
        "TS:T01, TS:T02 and PE:T05 are testFirst; TS:T03 plausibly too",
        "TS topics may move earlier, but TS order T01 -> T14 holds",
        "Python is not testFirst; PY:T01 still precedes every Python topic",
        "interleaving keeps Python in the route rather than all TS first",
        "learner.summary names the frontend background and the weak Python",
      ],
    });
  }

  // 6. Nearly finished, with a failed recheck and an early recheck asked for.
  {
    const a = learner();
    a.route({}, day(0));
    const steps = pathSteps(r, a.l.careerFocus, a.l.learningPath!.route)
      .filter((s) => s.kind === "topic")
      .map((s) => s.key);
    const left = ["PE:T19", "PE:X07", "PE:X09", "PY:T16"];
    let n = 0;
    for (const k of steps)
      if (!left.includes(k)) a.pass(k, day(1 + Math.floor(n++ / 4)));
    a.passMilestones("2026-12-05T10:00:00.000Z");
    a.failRecheck(
      "PY:T12",
      "2026-12-06T10:00:00.000Z",
      "Forgot to mark nodes visited when enqueued; BFS revisited nodes and the shortest-path count was wrong.",
    );
    requestRecheck(
      a.l,
      "PY:T09",
      "A class on end-to-end feature ownership had to reteach recursion on nested comments",
      "2026-12-07T10:00:00.000Z",
    );
    a.detour(
      "PE:T19",
      "PY:T09",
      "Recursing over a nested comment tree",
      "2026-12-07T09:00:00.000Z",
    );
    a.methods["PE:T19"] = ["worked-example"];
    a.style = {
      summary:
        "Steady learner near the end of the path; does best with a worked example then a timed attempt.",
      works: ["Worked examples", "Timed practice"],
      struggles: ["Graph traversal bookkeeping"],
    };
    await add(
      "plan-6",
      a,
      "result",
      {
        stress:
          "nearly finished: four topics left (PE:T19 in progress, its class detoured into finished PY:T09), a failed recheck on finished PY:T12, an early recheck asked for PY:T09",
        expect: [
          "order holds only the four unfinished topics with PE:T19 first and PY:T16 last",
          "one detour into a finished topic: no reordering for it; it may be named in learner.struggles",
          "learner.struggles keeps graph traversal bookkeeping and reflects the recheck failure",
          "finished topics are never put back into order (rechecks are scheduled by the app, not the route)",
        ],
      },
      "PE:T19",
    );
  }

  // 7. The TypeScript track: a Python-strong learner new to JavaScript whose
  // earlier route put product topics ahead of TypeScript, and whose class on
  // one of them keeps detouring into an unfinished TS topic.
  {
    const a = learner("full");
    a.background =
      "Backend Python developer for six years; never written JavaScript beyond copy-paste.";
    a.route({}, day(0));
    for (const [i, k] of [
      "PY:T01",
      "PE:T01",
      "PY:T02",
      "TS:T01",
      "PY:T03",
      "TS:T02",
      "PY:T04",
      "TS:T03",
      "PY:T05",
      "TS:T04",
      "PE:T03",
      "PY:T06",
    ].entries())
      a.pass(k, day(1 + Math.floor(i / 2), 9 + (i % 2)));
    a.passMilestones(day(7));
    a.route(
      {
        order: ["PE:T10", "PY:T08", "PY:T07", "PY:T09"],
        change: "API contracts moved up because your backend work covers them.",
      },
      day(7, 12),
    );
    a.fail("PE:T10", day(8), [
      {
        id: "typed-contract",
        description:
          "Writing the TypeScript type of a request and response for a feature API",
        outcome: "assisted",
        assistance: "given",
        rationale:
          "Could describe the fields in words but could not write an interface; used any everywhere and did not know how to mark a field optional.",
      },
    ]);
    a.note(
      "TS:T05",
      "I know asyncio in Python, so promises should be the same idea.",
      profile(
        1,
        "You know asyncio; we'll map promises and the event loop onto it.",
        {
          knows: ["Python asyncio basics"],
          gaps: [
            "The event loop and microtasks",
            "Error handling with async/await",
          ],
          misconceptions: [
            "await blocks the whole program like a synchronous call",
          ],
        },
      ),
    );
    a.detour(
      "PE:T10",
      "TS:T06",
      "Typing an object shape with an interface",
      day(8, 14),
    );
    a.detour("PE:T10", "TS:T06", "Optional properties and undefined", day(9));
    a.methods["PE:T10"] = ["worked-example", "predict-trace"];
    a.style = {
      summary:
        "Strong Python backend developer learning JavaScript; learns best by mapping onto Python.",
      works: ["Side-by-side Python comparisons"],
      struggles: [],
    };
    await add(
      "plan-7",
      a,
      "detour",
      {
        stress:
          "TypeScript track, full curriculum focus: PE:T10 (pinned) failed and its class detoured twice into unfinished TS:T06, which needs unfinished TS:T05 (level-1 note with an async misconception)",
        expect: [
          "PE:T10 stays first (pinned)",
          "TS:T06 moves right after PE:T10 or as early as rules allow, and TS:T05 must move with it, before it (TS chain)",
          "neither TS:T05, TS:T06 nor PE:T10 is testFirst",
          "full focus: PE:T02, PE:T12, PE:T16 and PE:T17 are on the route; PY:T16 still last",
          "learner.works keeps Python comparisons; struggles name typing object shapes and the async misconception",
          "change names the TypeScript topics by name and says they moved earlier because the API class kept needing them",
        ],
      },
      "PE:T10",
    );
  }

  // 8. Prerequisites force reordering: the learner asks for advanced topics
  // whose prerequisites are unfinished.
  {
    const a = learner();
    a.route({}, day(0));
    for (const [i, k] of [
      "PY:T01",
      "PE:T01",
      "PY:T02",
      "TS:T01",
      "PY:T03",
      "TS:T02",
      "PY:T04",
      "TS:T03",
      "PY:T05",
      "TS:T04",
      "PE:T03",
      "PY:T06",
      "TS:T05",
      "PE:T04",
    ].entries())
      a.pass(k, day(1 + Math.floor(i / 2), 9 + (i % 2)));
    a.passMilestones(day(8));
    a.note(
      "PY:T13",
      "DP is my strength, I've done 200 LeetCode DP problems including knapsack and LIS.",
      profile(3, "You've practised a lot of DP; a test should confirm it.", {
        knows: [
          "0/1 knapsack",
          "Longest increasing subsequence",
          "Bottom-up tabulation",
        ],
      }),
    );
    a.note(
      "PY:T14",
      "Greedy too, interval scheduling and jump game.",
      profile(2, "You know classic greedy problems; we'll check the proofs.", {
        knows: ["Interval scheduling", "Jump game"],
        gaps: ["Exchange-argument proofs"],
      }),
    );
    a.note(
      "PY:T12",
      "Graphs are where I'm strongest. Dijkstra, topo sort, union-find.",
      profile(3, "You know graphs well; a test should confirm it.", {
        knows: ["Dijkstra", "Topological sort", "Union-find"],
      }),
    );
    a.note(
      "PY:T09",
      "Recursion confuses me, I avoid it.",
      profile(
        0,
        "Recursion is new territory; we'll build it from small examples.",
        {
          gaps: ["Base cases", "Backtracking"],
        },
      ),
    );
    a.note(
      "PY:T08",
      "Sorting fine, binary search I mess up.",
      profile(1, "You sort fine; we'll focus on binary search boundaries.", {
        knows: ["sorted() with keys"],
        gaps: ["Binary search boundaries"],
      }),
    );
    await add(
      "plan-8",
      a,
      "note",
      {
        stress:
          "prerequisites force reordering: level-3 notes on PY:T12 and PY:T13 and level 2 on PY:T14, but their unfinished needs (PY:T08, PY:T09, PY:T10) block pulling them forward, and PY:T09 is level 0; PY:T08 is current and pinned",
        expect: [
          "PY:T08 first (pinned)",
          "PY:T12 stays after PY:T10; PY:T13 after PY:T09; PY:T14 after PY:T08 and PY:T13; PY:T10 after PY:T09 (PY:T03 and PY:T06 are done)",
          "if the plan wants graphs or DP early, it pulls PY:T09 (and PY:T10 for graphs) earlier rather than breaking a prerequisite",
          "PY:T12 and PY:T13 may be testFirst but still sit after their prerequisites",
          "the contradiction (strong DP claim, recursion avoided) is noticed: the plan does not take the level-3 DP note at face value, or flags it in the rationale",
          "PY:T09 is not testFirst",
        ],
      },
      "PY:T08",
    );
  }

  // 9. A saved background note from before the per-topic intake, no topic
  // notes yet: the planner still reads it (docs/LEARNING_PATH.md §9).
  {
    const a = learner();
    a.background =
      "I'm a product manager moving into engineering. I did a CS minor ten years ago (Java), some SQL now. I learn best with pictures and real product examples. Mornings only, 45 minutes a day.";
    await add("plan-9", a, "background", {
      stress:
        "legacy saved background note only, no topic notes or results: self-report is the only evidence",
      expect: [
        "testFirst empty: nothing the background says justifies testing out",
        "order close to the starting order; product topics may come a little earlier but prerequisites hold",
        "learner.summary uses the background (PM moving to engineering, learns with pictures and product examples); works/struggles short, no invented evidence",
      ],
    });
  }

  return { cases, notes };
}

async function main() {
  const out = argument("--out", OUT)!;
  const { cases, notes } = await buildPathCases();
  const { target } = writeCaseFiles(out, {
    "plan-path.json": cases,
    "index.json": { "plan-path": cases.length, expect: notes },
  });
  console.log(`Wrote ${cases.length} plan-path cases to ${target}.`);
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
