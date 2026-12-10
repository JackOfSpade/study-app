// Where the live class meets the rest of the app: the path's next-step
// decision, the route planner's reading of finished classes, the bug report,
// and the scripted classroom stepping aside when a class is to be written.
import assert from "node:assert/strict";
import test from "node:test";
import { buildClientReport } from "../src/bug-report";
import { createClassroom } from "../src/classroom";
import type { ClassroomHost } from "../src/classroom";
import type { ClassroomTopic } from "../src/classroom-types";
import { initialLearner } from "../src/learner";
import { latestClass } from "../src/learning-flow";
import { planPayload } from "../src/path-planner";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

test("the class finished last decides, whichever kind it was", () => {
  type Kept = { finishedAt?: string; kind: string };
  const deck: Kept = { finishedAt: "2026-12-01T10:00:00Z", kind: "deck" };
  const live: Kept = { finishedAt: "2026-12-05T10:00:00Z", kind: "live" };
  assert.equal(latestClass(deck, live), live);
  assert.equal(
    latestClass({ ...deck, finishedAt: "2026-12-06T10:00:00Z" }, live)?.kind,
    "deck",
  );
  // An unfinished class of one kind never hides a finished one of the other.
  const unfinishedDeck: Kept = { kind: "deck" };
  const unfinishedLive: Kept = { kind: "live" };
  assert.equal(latestClass(unfinishedDeck, live), live);
  assert.equal(latestClass(deck, unfinishedLive), deck);
  assert.equal(latestClass(undefined, live), live);
  assert.equal(latestClass(deck, undefined), deck);
  assert.equal(latestClass(undefined, undefined), undefined);
});

test("the route planner is told about a finished live class as it is about a deck", async () => {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const l = initialLearner(r);
  l.reviews = {};
  l.learningPath = { startedAt: "2026-12-04T10:00:00Z", completed: {} };
  const base = {
    background: async () => undefined,
    putBackground: async () => {},
    learnerStyle: async () => undefined,
    putLearnerStyle: async () => {},
    methodsTried: async () => [],
  };
  const plan = {
    v: 1,
    title: "How a list is indexed",
    points: [],
    exhibits: [],
    checks: [
      {
        id: "c1",
        kind: "short",
        prompt: "What does a[0] return?",
        answer: ".",
      },
      {
        id: "c2",
        kind: "short",
        prompt: "What does a[-1] return?",
        answer: ".",
      },
      {
        id: "c3",
        kind: "short",
        prompt: "What does a[1:] return?",
        answer: ".",
      },
    ],
  };
  const lives: Record<string, unknown> = {
    "PY:T02": {
      state: "finished",
      plan,
      finishedAt: "2026-12-05T10:00:00Z",
      checks: {
        c1: { verdict: "right", at: 1 },
        c2: { verdict: "wrong", at: 2 },
      },
    },
    // Not finished: says nothing yet.
    "PY:T03": { state: "ready", plan, checks: {} },
  };
  const decks: Record<string, unknown> = {
    // An older scripted class on the same topic gives way to the live one.
    "PY:T02": {
      state: "ready",
      slide: 1,
      deck: {
        title: "Lists",
        slides: [{ id: "s1" }, { id: "s2", check: { prompt: "Old?" } }],
      },
      checks: { s2: "right" },
      finishedAt: "2026-12-03T10:00:00Z",
    },
  };
  const payload = await planPayload(
    {
      roadmap: () => r,
      notes: () => ({}),
      store: {
        ...base,
        deck: async (key: string) => decks[key],
        loadLiveClass: async (key: string) => lives[key],
      } as never,
    },
    l,
    "plan-x",
    "class",
    undefined,
    "2026-12-05",
  );
  assert.deepEqual(payload.recentClasses, [
    {
      key: "PY:T02",
      name: payload.topics.find((t) => t.key === "PY:T02")!.name,
      title: "How a list is indexed",
      finishedAt: "2026-12-05T10:00:00Z",
      checks: [
        { prompt: "What does a[0] return?", verdict: "right" },
        { prompt: "What does a[-1] return?", verdict: "not-yet" },
        { prompt: "What does a[1:] return?", verdict: "skipped" },
      ],
    },
  ]);
});

const liveReport = {
  topic: "PY:T05",
  name: "Queues",
  depth: 1,
  live: true,
  stage: "teaching",
  replay: false,
  sentencesQueued: 2,
  turnInFlight: true,
  turns: 7,
  restarts: 1,
  lastErrorCode: "WARM_TURN_IDLE",
  sessionAgeMs: 61_400,
  elapsedMs: 245_000,
  covered: 2,
  points: 5,
  checksAnswered: 1,
  checks: 3,
  exhibitsShown: 1,
  logEntries: 31,
  voice: true,
  micMuted: false,
  history: [
    { role: "tutor", text: "A queue hands things back in order." },
    { role: "learner", text: "Like a shop line?" },
  ],
};

const snapshot = () => ({
  url: "http://127.0.0.1:5173/",
  userAgent: "test",
  viewport: "800×600 at 1x",
  view: "classroom",
  terminalOpen: false,
  connection: "claude-cli: ok",
  status: {},
  classroom: liveReport,
  logs: JSON.stringify({ runs: [] }),
});

test("a bug report describes the live class in numbers, and its words only when asked", () => {
  const lean = buildClientReport(snapshot(), false);
  assert.match(lean, /## Current class/);
  for (const line of [
    "- Topic: PY:T05 · Queues",
    "- Kind: live class",
    "- Phase: teaching",
    "- Sentences queued: 2",
    "- Turn in flight: yes",
    "- Turns sent: 7",
    "- Session restarts: 1",
    "- Last error code: WARM_TURN_IDLE",
    "- Tutor session age: 61 s",
    "- Class time: 245 s",
    "- Points covered: 2 of 5",
    "- Checks answered: 1 of 3",
    "- Exhibits on screen: 1",
    "- Record entries: 31",
    "- Voice: yes",
    "- Mic muted: no",
    "- Class chat: 1 learner, 1 tutor",
    "- Class chat text: left out at the learner's request",
  ])
    assert.ok(lean.includes(line), line);
  assert.ok(!lean.includes("shop line"));
  assert.ok(!lean.includes("hands things back"));
  // The scripted class's own rows are not printed for a live class.
  assert.ok(!lean.includes("- Slide:"));
  assert.ok(!lean.includes("- Hand:"));
  const full = buildClientReport(snapshot(), true);
  assert.match(full, /### Class chat/);
  assert.ok(full.includes("Like a shop line?"));
  assert.ok(!full.includes("left out at the learner's request"));
});

test("the scripted classroom steps aside when the host takes a class that is to be written", async () => {
  const topic = {
    track: "PY",
    id: "T05",
    name: "Queues",
    depth: 1,
    objectives: [],
  } as unknown as ClassroomTopic;
  const asked: unknown[] = [];
  const requests: string[] = [];
  let closes = 0;
  const make = (tag: string) => {
    const el: Record<string, unknown> = {
      tag,
      hidden: false,
      children: [] as unknown[],
      append(...nodes: unknown[]) {
        (el.children as unknown[]).push(...nodes);
      },
      appendChild(node: unknown) {
        (el.children as unknown[]).push(node);
        return node;
      },
      replaceChildren(...nodes: unknown[]) {
        el.children = nodes;
      },
      contains: () => false,
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      focus() {},
    };
    return el;
  };
  const before = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: make,
    activeElement: null,
    body: {},
  };
  try {
    const container = make("div");
    const host = (take: boolean) =>
      ({
        container,
        request: async (operation: string) => {
          requests.push(operation);
          throw new Error("stop here");
        },
        capabilities: () => ["classroom"],
        curriculum: () => "",
        store: {
          deck: async () => undefined,
          putDeck: async () => {},
          methodsTried: async () => [],
          deletePicturesFor: async () => {},
        },
        intake: {
          // A note that is already read: the class goes straight to writing.
          note: () => ({
            state: "ready",
            conversation: [],
            profile: { summary: "s", level: 1 },
          }),
          canRead: () => true,
        },
        voice: {
          status: async () => ({ available: false }),
          dispose() {},
        },
        reducedMotion: () => true,
        log: () => {},
        onClose: () => {
          closes++;
        },
        newClass: (t: ClassroomTopic, ask: unknown) => {
          asked.push([t.id, ask]);
          return take;
        },
      }) as unknown as ClassroomHost;

    const taken = createClassroom(host(true));
    await taken.open(topic, 2);
    assert.deepEqual(asked, [["T05", { rating: 2 }]]);
    assert.equal(taken.isOpen(), false, "it let the place go");
    assert.equal(closes, 0, "without closing the class surface");
    assert.deepEqual(requests, [], "and wrote nothing itself");

    // A host that does not take it gets the scripted class, as before.
    const kept = createClassroom(host(false));
    await kept.open(topic);
    assert.equal(asked.length, 2);
    assert.deepEqual(requests, ["classroom"]);
    assert.equal(kept.isOpen(), true);
    kept.release();
    assert.equal(kept.isOpen(), false);
    assert.equal(closes, 0);

    // A stored slide class the learner failed after: opening it asks for a
    // new class, but going back to it after cancelling that new class opens
    // it as it is (otherwise Cancel would only start the writing again).
    const stored = {
      key: "PY:T05",
      topic,
      requestId: "r",
      state: "ready",
      createdAt: "2026-12-01T10:00:00.000Z",
      slide: 0,
      checks: {},
      deck: {
        title: "Queues",
        slides: [{ id: "s1", title: "A queue", script: "A line.", blocks: [] }],
      },
    };
    const withDeck = (take: boolean) => {
      const base = host(take);
      return {
        ...base,
        store: { ...base.store, deck: async () => stored },
        attemptRecord: () => ({ lastFailureAt: "2026-12-05T10:00:00.000Z" }),
      } as unknown as ClassroomHost;
    };
    const failedSince = createClassroom(withDeck(true));
    await failedSince.open(topic);
    assert.equal(asked.length, 3, "a new class is asked for");
    assert.deepEqual(
      (asked[2] as [string, { previous?: unknown }])[1].previous,
      {
        title: "Queues",
        outline: ["A queue"],
      },
    );
    const back = createClassroom(withDeck(true));
    // The stand-in page cannot draw a slide player; only the decision is
    // checked here, and it is made before anything is drawn.
    await back
      .open(topic, undefined, { asStored: true })
      .catch(() => undefined);
    assert.equal(asked.length, 3, "the stored class opens; nothing is written");
    assert.deepEqual(requests, ["classroom"]);
  } finally {
    (globalThis as { document?: unknown }).document = before;
  }
});
