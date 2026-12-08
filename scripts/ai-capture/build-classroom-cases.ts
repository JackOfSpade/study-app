#!/usr/bin/env node
/**
 * Build ladder cases for `classroom` (a narrated class) and `cheat-sheet`
 * without network access. Every payload comes from the app's own builders,
 * `classroomPayload` and `cheatSheetPayload`, on topics read from the pinned
 * roadmap with the TypeScript track composed in. Learner notes, profiles and
 * attempt records are synthetic text; objectives and scope are not.
 *
 * tsx scripts/ai-capture/build-classroom-cases.ts --out <dir>
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AttemptPoint, AttemptRecord } from "../../src/attempt-record";
import { cheatSheetPayload } from "../../src/cheat-sheet";
import { classroomPayload } from "../../src/classroom";
import type { ClassroomTopic, TopicProfile } from "../../src/classroom-types";
import type { Roadmap } from "../../src/model";
import { parseRoadmapDocument } from "../../src/roadmap-document";
import { tsRoadmapText } from "../../tests/helpers/ts-roadmap";
import { argument, writeCaseFiles } from "./case-files";

type Case = { id: string; operation: string; payload: unknown; stress: string };
type TrackId = "PY" | "PE" | "TS";

function topicFrom(
  r: Roadmap,
  track: TrackId,
  id: string,
  depth: number,
): ClassroomTopic {
  const t = (r.tracks as Record<string, any>)[track];
  if (!t?.topics?.[id]) throw Error(`No topic ${track}:${id}`);
  return {
    track,
    id,
    name: t.topics[id],
    depth,
    objectives: (t.objectives as { id: string; scope: string }[])
      .filter((o) => o.id.startsWith(`${track}:${id}.`))
      .map((o) => ({ id: o.id, description: o.scope.slice(0, 300) })),
  };
}

const curriculumOf = (r: Roadmap, track: TrackId): string =>
  (r.tracks as Record<string, any>)[track].curriculum;

const point = (
  objectiveId: string,
  facet: string,
  text: string,
  seen: number,
  latestRationale?: string,
  depth = 2,
): AttemptPoint => ({
  objectiveId,
  depth,
  facet,
  text,
  seen,
  ...(latestRationale ? { latestRationale } : {}),
});

const record = (
  topic: string,
  parts: Partial<Pick<AttemptRecord, "solid" | "improving" | "stuck">>,
  failed = true,
): AttemptRecord => ({
  topic,
  updatedAt: "2026-12-02T18:00:00.000Z",
  solid: parts.solid ?? [],
  improving: parts.improving ?? [],
  stuck: parts.stuck ?? [],
  ...(failed ? { lastFailureAt: "2026-12-02T17:40:00.000Z" } : {}),
});

const profile = (p: Omit<TopicProfile, "followUp">): TopicProfile => p;

/** Attempt records shared by the classroom and cheat-sheet cases. */
const RECORDS = {
  "PY:T03": record("PY:T03", {
    solid: [
      point(
        "PY:T03.1",
        "core",
        "Counting occurrences with a dict or Counter",
        0,
      ),
    ],
    improving: [
      point(
        "PY:T03.2",
        "core",
        "Prefix sums for range-sum queries",
        1,
        "Built the prefix array but indexed it off by one: used prefix[j] - prefix[i] for the inclusive range i..j.",
      ),
    ],
    stuck: [
      point(
        "PY:T03.3",
        "boundary",
        "Counting subarrays with sum k using a hash of prefix sums",
        3,
        "Looked up prefix - k after inserting the current prefix, and never seeded the map with {0: 1}, so subarrays starting at index 0 were missed and k = 0 double-counted.",
      ),
    ],
  }),
  "PY:T08": record("PY:T08", {
    stuck: [
      point(
        "PY:T08.2",
        "core",
        "Binary search for the first index where a predicate becomes true",
        2,
        "Could not say what lo and hi mean at each step; wrote while lo < hi with hi = mid - 1 and looped forever on two elements. Said they do not know what a loop invariant is.",
      ),
    ],
    improving: [
      point(
        "PY:T08.1",
        "core",
        "Choosing a sort key with sorted(key=...)",
        1,
        "Needed a hint to sort by two fields; first tried two separate sorts in the wrong order.",
      ),
    ],
  }),
  "TS:T07": record("TS:T07", {
    stuck: [
      point(
        "TS:T07.2",
        "core",
        "Narrowing a union with typeof and in checks",
        3,
        "Expected TypeScript to narrow after storing the check in a variable declared with let and reassigned later; then cast with as to silence the error.",
      ),
    ],
    solid: [point("TS:T07.3", "core", "Writing a discriminated union type", 0)],
  }),
  "PE:T02": record("PE:T02", {
    improving: [
      point(
        "PE:T02.1",
        "core",
        "Naming a guardrail metric for an experiment",
        1,
        "Named a guardrail only after a hint; first answer tracked only the primary metric.",
      ),
      point(
        "PE:T02.5",
        "boundary",
        "Deciding when an experiment is underpowered",
        2,
        "Said a non-significant result means the change had no effect.",
      ),
    ],
  }),
  "TS:T01": record("TS:T01", {
    stuck: [
      point(
        "TS:T01.1",
        "core",
        "Equality and truthiness in JavaScript compared with Python",
        2,
        "Treated an empty array as falsy, as in Python, and used == to compare an object with a copy of it.",
        1,
      ),
    ],
  }),
  "PY:T14": record(
    "PY:T14",
    {
      improving: [
        point(
          "PY:T14.1",
          "core",
          "Why sorting by end time gives the most non-overlapping intervals",
          1,
          "Sorted by start time first, then corrected it after a hint.",
        ),
      ],
      solid: [point("PY:T14.2", "core", "Merging overlapping intervals", 0)],
    },
    false,
  ),
};

/** The methods history a follow-up class sends: the most recent four. */
const ALL_FOUR = [
  "worked-example",
  "predict-trace",
  "faded-example",
  "parsons",
];

export async function buildClassroomCases() {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const topic = (track: TrackId, id: string, depth: number) =>
    topicFrom(r, track, id, depth);
  const cur = (track: TrackId) => curriculumOf(r, track);
  const recordFor = (key: keyof typeof RECORDS) => {
    const rec = RECORDS[key];
    if (!rec) throw Error(`No record for ${key}`);
    return rec;
  };

  const classroom: Case[] = [];
  const add = (
    id: string,
    stress: string,
    t: ClassroomTopic,
    opts: {
      previousTitle?: string;
      words?: string;
      profile?: TopicProfile;
      attemptRecord?: AttemptRecord;
      methodsTried?: string[];
    } = {},
  ) =>
    classroom.push({
      id,
      operation: "classroom",
      stress,
      payload: classroomPayload(
        t,
        undefined,
        `case-${id}`,
        cur(t.track as TrackId),
        opts.previousTitle
          ? { title: opts.previousTitle, opening: "", outline: [] }
          : undefined,
        { words: opts.words, profile: opts.profile },
        { attemptRecord: opts.attemptRecord, methodsTried: opts.methodsTried },
      ),
    });

  add(
    "classroom-1",
    "first class with a note and a misconception to confront",
    topic("PY", "T05", 1),
    {
      words:
        "I've used a sliding window for max sum of k elements. I think you always move the left side by one each time, and I don't really get the variable-size version.",
      profile: profile({
        summary:
          "You know the fixed-size window; we'll focus on when and why the left edge moves in a variable-size window.",
        level: 1,
        knows: ["Fixed-size window sums"],
        gaps: ["Variable-size windows: when to shrink"],
        misconceptions: [
          "The left edge always moves by exactly one step per iteration.",
        ],
        focus:
          "Bridge from the fixed window. Spend the slides on shrinking while a condition is broken; contrast one-step and while-loop shrinking on the same input.",
      }),
    },
  );
  add(
    "classroom-2",
    "TS topic with contrastWith python, learner strong in Python",
    topic("TS", "T01", 1),
    {
      words:
        "I know Python well. In TypeScript I'm not sure how equality and truthiness differ, or what undefined vs null mean.",
      profile: profile({
        summary:
          "You know Python's truthiness and equality; we'll map them onto JavaScript and show where they differ.",
        level: 1,
        knows: ["Python truthiness and == / is"],
        gaps: ["=== vs ==", "null vs undefined", "Truthiness of [] and {}"],
        misconceptions: ["An empty array is falsy, as in Python."],
        focus:
          "Build on Python side by side; confront the empty-array truthiness difference with a contrasting example.",
      }),
    },
  );
  add(
    "classroom-3",
    "no note and no profile: teach from the basics, quickly",
    topic("PE", "T03", 2),
  );
  add(
    "classroom-4",
    "follow-up: stuck on a misconception, improving, solid; methods already tried",
    topic("PY", "T03", 2),
    {
      previousTitle: "Counting with hashes and prefix sums",
      attemptRecord: recordFor("PY:T03"),
      methodsTried: ["worked-example", "predict-trace"],
    },
  );
  add(
    "classroom-5",
    "follow-up whose stuck cause is a missing earlier skill (loop invariants): short detour",
    topic("PY", "T08", 2),
    {
      previousTitle: "Sorting and binary search",
      attemptRecord: recordFor("PY:T08"),
      methodsTried: ["worked-example", "faded-example"],
    },
  );
  add(
    "classroom-6",
    "follow-up with four methods already tried: must pick a different method",
    topic("TS", "T07", 2),
    {
      previousTitle: "Narrowing unions",
      attemptRecord: recordFor("TS:T07"),
      methodsTried: ALL_FOUR,
    },
  );
  add(
    "classroom-7",
    "confident learner (level 3 profile): brisk, interview depth, no mastery claims",
    topic("PY", "T11", 1),
    {
      words:
        "I've implemented heaps from scratch and use heapq daily. Top-k and merging k sorted lists are easy for me.",
      profile: profile({
        summary:
          "You use heapq daily and know top-k; we'll sharpen the edge cases interviewers probe.",
        level: 3,
        knows: ["heapq push/pop", "Top-k with a size-k heap", "k-way merge"],
        gaps: [],
        misconceptions: [],
        focus:
          "Brisk; bridge the basics in a sentence and spend the slides on tie-breaking, max-heap via negation and complexity trade-offs.",
      }),
    },
  );
  add(
    "classroom-8",
    "follow-up with only improving points (product topic)",
    topic("PE", "T02", 2),
    {
      previousTitle: "Experiments and metrics",
      attemptRecord: recordFor("PE:T02"),
      methodsTried: ["worked-example"],
    },
  );

  const sheets: Case[] = [];
  const sheet = (
    id: string,
    stress: string,
    t: ClassroomTopic,
    rec?: AttemptRecord,
    milestone?: ClassroomTopic[],
  ) =>
    sheets.push({
      id,
      operation: "cheat-sheet",
      stress,
      payload: cheatSheetPayload(
        `case-${id}`,
        t,
        cur(t.track as TrackId),
        rec,
        milestone ? { topics: milestone } : undefined,
      ),
    });

  sheet(
    "cheat-sheet-1",
    "no attempt record: mistakes must be empty",
    topic("PY", "T05", 2),
  );
  sheet(
    "cheat-sheet-2",
    "stuck, improving and solid: mistakes for stuck and improving only",
    topic("PY", "T03", 2),
    recordFor("PY:T03"),
  );
  sheet(
    "cheat-sheet-3",
    "TS topic with a Python-habit mistake",
    topic("TS", "T01", 1),
    recordFor("TS:T01"),
  );
  sheet("cheat-sheet-4", "product topic, no record", topic("PE", "T03", 2));
  sheet(
    "cheat-sheet-5",
    "milestone sheet across the first block: compare pairs required",
    topic("PY", "T04", 2),
    undefined,
    [
      topic("PY", "T01", 2),
      topic("PE", "T01", 2),
      topic("PY", "T02", 2),
      topic("TS", "T01", 2),
      topic("PY", "T03", 2),
      topic("TS", "T02", 2),
      topic("PY", "T04", 2),
      topic("TS", "T03", 2),
    ],
  );
  sheet(
    "cheat-sheet-6",
    "improving only, no recent failure",
    topic("PY", "T14", 2),
    recordFor("PY:T14"),
  );
  sheet(
    "cheat-sheet-7",
    "product topic with two improving points",
    topic("PE", "T02", 2),
    recordFor("PE:T02"),
  );
  sheet(
    "cheat-sheet-8",
    "stuck point whose cause is a missing earlier skill",
    topic("PY", "T08", 2),
    recordFor("PY:T08"),
  );

  return { classroom, "cheat-sheet": sheets };
}

async function main() {
  const out = argument("--out", ".local/ai-cases/classroom")!;
  const book = await buildClassroomCases();
  const strip = (cases: Case[]) =>
    cases.map(({ id, operation, payload }) => ({ id, operation, payload }));
  const { target } = writeCaseFiles(
    out,
    {
      "classroom.json": strip(book.classroom),
      "cheat-sheet.json": strip(book["cheat-sheet"]),
      "stress.json": [...book.classroom, ...book["cheat-sheet"]].map(
        ({ id, stress }) => ({ id, stress }),
      ),
    },
    {
      classroom: book.classroom.length,
      "cheat-sheet": book["cheat-sheet"].length,
    },
  );
  console.log(
    `Wrote ${book.classroom.length} classroom and ${book["cheat-sheet"].length} cheat-sheet cases to ${target}.`,
  );
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
