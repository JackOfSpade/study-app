import assert from "node:assert/strict";
import test from "node:test";
import { normalizeClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import type { ClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import { CLASSROOM_FIGURE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import {
  PLAN_FIGURE_NOTE,
  makePlanFigures,
  planFigureCount,
  planFigurePayload,
  planPictureIds,
} from "../src/classroom-figures";
import type { FigureEvent, FigureJob } from "../src/classroom-figures";
import { liveClassResultOf } from "../src/classroom-intake";
import type { ClassroomTopic, NoteRecord } from "../src/classroom-types";
import {
  LIVE_PLANNING_WAIT,
  LIVE_PLAN_FIXING,
  LIVE_PREPARE_CANCELLED,
  LIVE_PREPARE_UNREAD,
  LivePrepareError,
  acceptPlan,
  classPlanPayload,
  planDetours,
  planningLines,
  prepareLiveClass,
  previousOfPlan,
  progressLines,
  storedPlan,
} from "../src/live-prepare";
import type { LivePrepareHost, PrepareStep } from "../src/live-prepare";
import type { LiveClassRecord } from "../src/live-types";
import {
  DRAWN_SVG,
  PROGRESS_TEXT,
  lecturePlan,
  planFixture,
  planWithBriefs,
  seriesPayload,
} from "./class-plan-fixture";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const topic: ClassroomTopic = {
  track: "PY",
  id: "T05",
  name: "Queues",
  depth: 1,
  objectives: [{ id: "PY.T05.1", description: "Use a queue." }],
} as ClassroomTopic;
const KEY = "PY:T05";

/** A 1x1 PNG, as the picture route would send it. */
const PHOTO = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  width: 640,
  height: 480,
  description: "A line of people at a counter.",
};

/** The classroom store, as far as preparing uses it, kept in memory. */
function fakeStore(initial?: LiveClassRecord) {
  const rows = new Map<string, LiveClassRecord>();
  if (initial) rows.set(initial.key, structuredClone(initial));
  const pictures = new Map<string, { key: string; owner?: string }>();
  const saved: LiveClassRecord[] = [];
  const methods: string[][] = [];
  const detours: J[] = [];
  /** The keys the topic-level reads and writes were made under. */
  const topicKeys: string[] = [];
  let tried: string[] = [];
  return {
    rows,
    pictures,
    saved,
    methods,
    detours,
    topicKeys,
    setTried: (list: string[]) => (tried = list),
    async loadLiveClass(key: string) {
      const row = rows.get(key);
      return row ? structuredClone(row) : undefined;
    },
    async saveLiveClass(record: LiveClassRecord) {
      const copy = structuredClone(record);
      rows.set(copy.key, copy);
      saved.push(copy);
    },
    async deleteLiveClass(key: string) {
      rows.delete(key);
      for (const [id, row] of pictures)
        if (row.key === key && row.owner === "live") pictures.delete(id);
    },
    async deleteLivePicturesFor(key: string, keep: Iterable<string> = []) {
      const kept = new Set(keep);
      for (const [id, row] of pictures)
        if (row.key === key && row.owner === "live" && !kept.has(id))
          pictures.delete(id);
    },
    async savePicture(
      id: string,
      key: string,
      _type: string,
      _blob: Blob,
      owner?: "live",
    ) {
      pictures.set(id, { key, owner });
    },
    async deletePicture(id: string) {
      pictures.delete(id);
    },
    async methodsTried(key: string) {
      topicKeys.push(`methods:${key}`);
      return tried;
    },
    async addMethodsTried(key: string, list: string[]) {
      topicKeys.push(`addMethods:${key}`);
      methods.push(list);
      return list;
    },
    async addDetours(from: string, list: J[]) {
      topicKeys.push(`detours:${from}`);
      detours.push(...list);
      return [];
    },
  };
}

interface Call {
  operation: string;
  payload: J;
  signal?: AbortSignal;
  onText?: (text: string) => void;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

/** A host whose requests wait until the test answers them. */
function fakeHost(store = fakeStore(), over: Partial<LivePrepareHost> = {}) {
  const calls: Call[] = [];
  const photos: J[] = [];
  const logs: [string, unknown][] = [];
  const waiters: (() => void)[] = [];
  const host: LivePrepareHost = {
    request: ((operation: string, payload: J, options: J = {}) =>
      new Promise((resolve, reject) => {
        calls.push({
          operation,
          payload,
          signal: options.signal,
          onText: options.onText,
          resolve,
          reject,
        });
        options.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
        waiters.splice(0).forEach((wake) => wake());
      })) as LivePrepareHost["request"],
    curriculum: (track) => `CURRICULUM ${track}`,
    store: store as unknown as LivePrepareHost["store"],
    intake: { note: () => undefined },
    picture: (async (body: J) => {
      photos.push(body);
      return PHOTO;
    }) as LivePrepareHost["picture"],
    log: (type, data) => void logs.push([type, data]),
    ...over,
  };
  /** Resolves once `count` requests have been made. */
  const until = async (count: number) => {
    while (calls.length < count)
      await new Promise<void>((wake) => waiters.push(wake));
    return calls[count - 1];
  };
  return { host, calls, photos, logs, until, store };
}

const planReply = (call: Call, plan: J = planFixture()) =>
  call.resolve({
    requestId: call.payload.requestId,
    text: PROGRESS_TEXT,
    plan,
  });

const ids = (() => {
  let n = 0;
  return () => `req-${++n}`;
})();

const ready = (plan: J, over: Partial<LiveClassRecord> = {}): LiveClassRecord =>
  ({
    v: 1,
    key: KEY,
    topic,
    title: plan.title,
    state: "ready",
    requestId: "old",
    plan: normalizeClassPlan(plan, { stored: true }).plan,
    createdAt: "2026-12-01T00:00:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
    ...over,
  }) as LiveClassRecord;

test("a class is planned, its figures made, and stored ready, with progress on the way", async () => {
  const note = {
    key: KEY,
    topic,
    state: "ready",
    conversation: [{ role: "learner", text: "I know lists, not queues." }],
    profile: {
      summary: "You know lists.",
      level: 1,
      knows: ["lists"],
      gaps: ["queues"],
      misconceptions: [],
      focus: "Bridge from lists.",
    },
  } as unknown as NoteRecord;
  const store = fakeStore();
  store.setTried(["a", "b", "c", "d", "analogy"]);
  const noted: [string, J[]][] = [];
  const { host, calls, photos, until } = fakeHost(store, {
    intake: { note: (key) => (key === KEY ? note : undefined) },
    learnerStyle: () => ({ summary: "S", works: ["w"], struggles: [] }) as J,
    pathTopics: () => [
      { key: "PY:T02", name: "Lists" },
      { key: KEY, name: "Queues" },
    ],
    onDetours: (from, list) => void noted.push([from, list]),
  });
  const progress: string[][] = [];
  const steps: PrepareStep[] = [];
  const run = prepareLiveClass({
    host,
    topic,
    rating: 2,
    previous: { title: "Old class", outline: ["One", "Two"] },
    onProgress: (lines) => progress.push(lines),
    onStep: (step) => steps.push(step),
    drawVoice: async () => ({ voiceId: "voice-1", voiceName: "Ada" }),
    newId: ids,
  });
  const planning = await until(1);
  assert.equal(planning.operation, "class-plan");
  // Stored as being prepared before the plan is asked for.
  assert.equal(store.rows.get(KEY)?.state, "preparing");
  assert.equal(store.rows.get(KEY)?.plan, undefined);
  // The request is the scripted class's, minus its narration policy.
  const p = planning.payload;
  assert.equal(p.requestId, store.rows.get(KEY)?.requestId);
  assert.equal("classroomPolicy" in p, false);
  assert.equal(p.curriculum, "CURRICULUM PY");
  assert.equal(Object.keys(p).at(-1), "curriculum");
  assert.deepEqual(p.learnerProfile, note.profile);
  assert.equal(p.learnerWords, "I know lists, not queues.");
  assert.equal("rating" in p, false, "a profile supersedes the rating");
  assert.deepEqual(p.learnerStyle, {
    summary: "S",
    works: ["w"],
    struggles: [],
  });
  assert.deepEqual(p.methodsTried, ["b", "c", "d", "analogy"]);
  assert.equal(p.pathTopics.length, 2);
  assert.deepEqual(p.previousClass, {
    title: "Old class",
    outline: ["One", "Two"],
  });
  assert.equal(p.topic.name, "Queues");

  // A one-objective topic is told it needs a short class.
  assert.deepEqual(p.size, { minutes: 14, finish: true });
  assert.deepEqual(Object.keys(p).slice(-2), ["size", "curriculum"]);

  // What the class is planned from shows at once, before the author's lines,
  // which then appear as they are written; a repeat is not re-sent.
  const opening = [
    "Going over the one goal of this topic",
    "Building on what you said you already know",
    "Choosing a different way in from your last class",
    LIVE_PLANNING_WAIT,
  ];
  assert.deepEqual(progress, [opening]);
  planning.onText?.("What order a queue");
  planning.onText?.("What order a queue gives things back in\nTracing");
  planning.onText?.("What order a queue gives things back in\nTracing");
  // Once the outline starts, the wait line saying when it will show goes.
  const planned = opening.slice(0, -1);
  assert.deepEqual(progress, [
    opening,
    [...planned, "What order a queue"],
    [...planned, "What order a queue gives things back in", "Tracing"],
  ]);
  for (const lines of progress.slice(1))
    assert.ok(!lines.includes(LIVE_PLANNING_WAIT));

  const plan = planWithBriefs();
  plan.detours = [{ topic: "PY:T02", skill: "Indexing a list", point: "p1" }];
  planReply(planning, plan);
  const figure = await until(2);
  assert.equal(figure.operation, "classroom-figure");
  // The accepted plan is stored with its briefs before any figure is made.
  const mid = store.rows.get(KEY);
  assert.equal(mid?.state, "preparing");
  assert.equal(mid?.title, "How a queue works");
  assert.equal(mid?.plan?.exhibits.length, 4);
  // A plan figure is told what the plan teaches with it, and to name parts.
  assert.ok(figure.payload.figurePolicy.endsWith(PLAN_FIGURE_NOTE));
  assert.match(
    figure.payload.slide.script,
    /A queue returns items in the order/,
  );
  assert.equal(figure.payload.slide.title, "The line");
  assert.equal(figure.payload.shows, plan.exhibits[2].block.shows);
  figure.resolve({ requestId: figure.payload.requestId, svg: DRAWN_SVG });

  const record = await run;
  assert.equal(record.state, "ready");
  assert.equal(record.voiceId, "voice-1");
  assert.equal(record.voiceName, "Ada");
  assert.deepEqual(
    store.saved.map((row) => [row.state, !!row.plan]),
    [
      ["preparing", false],
      ["preparing", true],
      ["ready", true],
    ],
  );
  const stored = storedPlan(store.rows.get(KEY)?.plan) as ClassPlan;
  const blocks = Object.fromEntries(
    stored.exhibits.map((exhibit) => [exhibit.id, exhibit.block as J]),
  );
  assert.equal(blocks.x3.svg, DRAWN_SVG);
  assert.equal(blocks.x4.picture.description, PHOTO.description);
  // The photo is saved as the live class's own.
  assert.deepEqual([...store.pictures.values()], [{ key: KEY, owner: "live" }]);
  assert.deepEqual(planPictureIds(stored), [...store.pictures.keys()]);
  assert.equal(photos[0].search, "people queue counter");
  assert.match(photos[0].slide.script, /constant time/);
  // Methods and detours are recorded once the class exists.
  assert.deepEqual(store.methods, [["worked-example", "predict-trace"]]);
  assert.deepEqual(store.detours, [
    { topic: "PY:T02", skill: "Indexing a list", slide: "p1" },
  ]);
  assert.deepEqual(noted, [[KEY, store.detours]]);
  assert.deepEqual(steps, [
    { stage: "planning" },
    { stage: "drawing", total: 2, drawn: 0 },
    { stage: "drawing", total: 2, drawn: 1 },
    { stage: "drawing", total: 2, drawn: 2 },
    { stage: "saving" },
  ]);
  assert.equal(calls.length, 2);
});

test("a first plan that is being rewritten clears the progress and says so", async () => {
  const { host, until } = fakeHost();
  const progress: string[][] = [];
  const steps: PrepareStep[] = [];
  const run = prepareLiveClass({
    host,
    topic,
    onProgress: (lines) => progress.push(lines),
    onStep: (step) => steps.push(step),
    newId: ids,
  });
  const call = await until(1);
  call.onText?.("");
  call.onText?.("First");
  call.onText?.("");
  call.onText?.("Second");
  planReply(call);
  await run;
  const goals = "Going over the one goal of this topic";
  // A rewrite drops the first draft's lines and says a detail is being put
  // right until the new ones come; the wait line ("the outline shows here in
  // 1 to 3 minutes") is gone from the first line on, so it never stands next
  // to the outline or to LIVE_PLAN_FIXING.
  assert.deepEqual(progress, [
    [goals, LIVE_PLANNING_WAIT],
    [goals, "First"],
    [goals, LIVE_PLAN_FIXING],
    [goals, LIVE_PLAN_FIXING, "Second"],
  ]);
  assert.deepEqual(steps, [
    { stage: "planning" },
    { stage: "fixing" },
    { stage: "saving" },
  ]);
});

test("Cancel while the plan is written stops the call at once and leaves nothing behind", async () => {
  const { host, until, store } = fakeHost();
  const cancel = new AbortController();
  const run = prepareLiveClass({
    host,
    topic,
    signal: cancel.signal,
    newId: ids,
  });
  const call = await until(1);
  cancel.abort();
  // The same signal reaches the relay, which stops a class-plan call with
  // no grace (scripts/claude-gateway.mjs).
  assert.equal(call.signal, cancel.signal);
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof LivePrepareError);
    assert.equal(error.cancelled, true);
    assert.equal(error.message, LIVE_PREPARE_CANCELLED);
    return true;
  });
  assert.equal(store.rows.has(KEY), false);
  assert.deepEqual(store.methods, []);
});

test("Cancel puts back the class that was being replaced", async () => {
  const old = ready(planFixture(), {
    state: "finished",
    finishedAt: "2026-12-02T00:00:00.000Z",
  });
  const store = fakeStore(old);
  store.pictures.set("pic-old", { key: KEY, owner: "live" });
  const { host, until } = fakeHost(store);
  const cancel = new AbortController();
  const run = prepareLiveClass({
    host,
    topic,
    signal: cancel.signal,
    newId: ids,
  });
  await until(1);
  assert.equal(store.rows.get(KEY)?.state, "preparing");
  cancel.abort();
  await assert.rejects(run, /cancelled/);
  assert.deepEqual(store.rows.get(KEY), old);
});

test("Cancel during the figure pass stops it, keeps no half-made class and lets its photos go", async () => {
  const { host, until, store, calls } = fakeHost();
  const cancel = new AbortController();
  const run = prepareLiveClass({
    host,
    topic,
    signal: cancel.signal,
    newId: ids,
  });
  planReply(await until(1), planWithBriefs());
  const figure = await until(2);
  // The photo has been found and stored by now; the drawing is still out.
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(store.pictures.size, 1);
  cancel.abort();
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof LivePrepareError && error.cancelled);
    return true;
  });
  assert.equal(figure.signal?.aborted, true, "the drawing was stopped");
  assert.equal(store.rows.has(KEY), false);
  assert.equal(store.pictures.size, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(store.methods, []);
});

test("a reload after the plan was accepted resumes at the figures, with no second plan", async () => {
  // First visit: the plan arrives, then the page goes away mid-figures.
  const first = fakeHost();
  const gone = new AbortController();
  void prepareLiveClass({
    host: first.host,
    topic,
    signal: gone.signal,
    newId: () => "first-run",
  }).catch(() => undefined);
  planReply(await first.until(1), planWithBriefs());
  await first.until(2);
  const left = structuredClone(first.store.rows.get(KEY)) as LiveClassRecord;
  assert.equal(left.state, "preparing");
  // A reload runs none of the cancel clean-up: the row and an orphan photo
  // are simply what is found next time.
  const store = fakeStore(left);
  store.pictures.set("pic-orphan", { key: KEY, owner: "live" });
  const second = fakeHost(store);
  const steps: PrepareStep[] = [];
  const run = prepareLiveClass({
    host: second.host,
    topic,
    onStep: (step) => steps.push(step),
    newId: () => "second-run",
  });
  const figure = await second.until(1);
  assert.equal(figure.operation, "classroom-figure");
  figure.resolve({ requestId: figure.payload.requestId, svg: DRAWN_SVG });
  const record = await run;
  assert.equal(record.state, "ready");
  assert.equal(record.requestId, "first-run");
  assert.equal(record.createdAt, left.createdAt);
  assert.ok(second.calls.every((call) => call.operation !== "class-plan"));
  assert.equal(store.pictures.has("pic-orphan"), false);
  assert.equal(store.pictures.size, 1);
  assert.equal(steps[0].stage, "drawing");
  // The first visit never got as far as recording its methods: the resumed
  // one records them, once.
  assert.deepEqual(store.methods, [["worked-example", "predict-trace"]]);
  // Let the first visit's figure pass go, so its timer does not outlive the test.
  gone.abort();
});

test("a reload before any plan arrived starts cleanly again", async () => {
  const stale = ready(planFixture(), {
    state: "preparing",
    requestId: "stale",
  });
  delete (stale as J).plan;
  const store = fakeStore(stale);
  const { host, until } = fakeHost(store);
  const run = prepareLiveClass({ host, topic, newId: () => "fresh" });
  const call = await until(1);
  assert.equal(call.operation, "class-plan");
  assert.equal(call.payload.requestId, "fresh");
  planReply(call);
  assert.equal((await run).requestId, "fresh");
  // resume: false starts over even with a stored plan.
  const withPlan = fakeStore(ready(planWithBriefs(), { state: "preparing" }));
  const again = fakeHost(withPlan);
  const rerun = prepareLiveClass({
    host: again.host,
    topic,
    resume: false,
    newId: () => "fresh-2",
  });
  const replan = await again.until(1);
  assert.equal(replan.operation, "class-plan");
  planReply(replan);
  assert.equal((await rerun).requestId, "fresh-2");
});

test("a failed plan is stored as failed, in plain words, and can be retried", async () => {
  const { host, until, store, logs } = fakeHost();
  const run = prepareLiveClass({ host, topic, newId: ids });
  (await until(1)).reject(new Error("Claude usage limit reached."));
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof LivePrepareError);
    assert.equal(error.cancelled, false);
    assert.equal(error.message, "Claude usage limit reached.");
    return true;
  });
  const row = store.rows.get(KEY);
  assert.equal(row?.state, "failed");
  assert.equal(row?.error, "Claude usage limit reached.");
  assert.ok(logs.some(([type]) => type === "live-prepare-failed"));
  // The retry replaces the failed record.
  const retry = prepareLiveClass({ host, topic, newId: ids });
  planReply(await until(2));
  assert.equal((await retry).state, "ready");
});

test("a failure keeps the class that was being replaced", async () => {
  const old = ready(planFixture());
  const store = fakeStore(old);
  const { host, until } = fakeHost(store);
  const run = prepareLiveClass({ host, topic, newId: ids });
  const call = await until(1);
  // A reply for another request is never used.
  call.resolve({ requestId: "someone-else", text: "x", plan: planFixture() });
  await assert.rejects(run, /The reply was not for this class/);
  assert.deepEqual(store.rows.get(KEY), old);
});

test("a row that cannot be read is never taken for no class: nothing is written and no plan is asked for", async () => {
  const old = ready(planFixture(), { state: "finished" });
  const store = fakeStore(old);
  let reads = 0;
  store.loadLiveClass = async (key: string) => {
    reads++;
    if (reads === 1) throw new Error("the store could not be read");
    const row = store.rows.get(key);
    return row ? structuredClone(row) : undefined;
  };
  const { host, calls, logs } = fakeHost(store);
  const run = prepareLiveClass({ host, topic, newId: ids });
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof LivePrepareError);
    assert.equal(error.cancelled, false);
    assert.equal(error.message, LIVE_PREPARE_UNREAD);
    return true;
  });
  assert.equal(calls.length, 0, "no plan is paid for");
  assert.deepEqual(store.saved, [], "nothing is written");
  assert.deepEqual(store.rows.get(KEY), old, "the stored class is untouched");
  assert.ok(logs.some(([type]) => type === "live-prepare-read-failed"));
  // Only a code goes to the log, never the error's own words.
  const read = logs.find(([type]) => type === "live-prepare-read-failed");
  assert.deepEqual(read?.[1], { code: "Error", at: "start" });
  assert.doesNotMatch(JSON.stringify(logs), /could not be read/);
});

test("a later check that this run still owns its row logs only a code when the read fails", async () => {
  const store = fakeStore();
  let reads = 0;
  store.loadLiveClass = async (key: string) => {
    reads++;
    if (reads === 2) {
      const error = new Error("disk said no: learner words");
      error.name = "NotReadableError";
      throw error;
    }
    const row = store.rows.get(key);
    return row ? structuredClone(row) : undefined;
  };
  const { host, until, logs } = fakeHost(store);
  const run = prepareLiveClass({ host, topic, newId: ids });
  planReply(await until(1));
  await assert.rejects(run);
  const read = logs.find(([type]) => type === "live-prepare-read-failed");
  assert.deepEqual(read?.[1], { code: "NotReadableError", at: "own" });
  assert.doesNotMatch(JSON.stringify(logs), /learner words/);
});

test("a class written as a re-teach says so in its row, while preparing, when ready and when it fails", async () => {
  const { host, until, store } = fakeHost();
  const run = prepareLiveClass({
    host,
    topic,
    lecture: { n: 1, reteach: true },
    newId: ids,
  });
  const planning = await until(1);
  assert.equal(store.rows.get(KEY)?.reteach, true);
  planReply(planning);
  const record = await run;
  assert.equal(record.reteach, true);
  assert.equal(store.rows.get(KEY)?.reteach, true);

  // A failed one keeps it, so its retry after a reload is still a re-teach.
  const failing = fakeHost();
  const again = prepareLiveClass({
    host: failing.host,
    topic,
    lecture: { n: 1, reteach: true },
    newId: ids,
  });
  (await failing.until(1)).reject(new Error("Claude usage limit reached."));
  await assert.rejects(again);
  assert.equal(failing.store.rows.get(KEY)?.state, "failed");
  assert.equal(failing.store.rows.get(KEY)?.reteach, true);

  // An ordinary class carries no such field.
  const plain = fakeHost();
  const ordinary = prepareLiveClass({ host: plain.host, topic, newId: ids });
  planReply(await plain.until(1));
  assert.equal("reteach" in (await ordinary), false);
});

test("a figure that cannot be made leaves the plan without that exhibit, never with a brief", async () => {
  const { host, until, store } = fakeHost(fakeStore(), {
    picture: (async () => null) as LivePrepareHost["picture"],
  });
  const run = prepareLiveClass({ host, topic, newId: ids });
  planReply(await until(1), planWithBriefs());
  (await until(2)).reject(new Error("no figure"));
  const record = await run;
  const plan = storedPlan(record.plan) as ClassPlan;
  assert.deepEqual(
    plan.exhibits.map((exhibit) => exhibit.id),
    ["x1", "x2"],
  );
  assert.deepEqual(plan.points[0].exhibits, ["x1"]);
  assert.deepEqual(plan.points[2].exhibits, []);
  assert.equal(store.pictures.size, 0);
});

test("a follow-up class records only the methods new to the topic", async () => {
  const store = fakeStore();
  store.setTried(["worked-example"]);
  const { host, until } = fakeHost(store, {
    attemptRecord: () =>
      ({ topic: KEY, solid: [], improving: [], stuck: [{ text: "x" }] }) as J,
  });
  const run = prepareLiveClass({ host, topic, newId: ids });
  const call = await until(1);
  assert.equal(call.payload.attemptRecord.stuck.length, 1);
  planReply(call);
  await run;
  assert.deepEqual(store.methods, [["predict-trace"]]);
});

test("the plan figure pass fills briefs in place and reports by exhibit", async () => {
  const plan = normalizeClassPlan(planWithBriefs()).plan;
  assert.equal(planFigureCount(plan), 2);
  const events: FigureEvent[] = [];
  const jobs: FigureJob[] = [];
  const next = await makePlanFigures({
    plan,
    request: async (job) => {
      jobs.push(job);
      return { requestId: job.requestId, svg: DRAWN_SVG };
    },
    onEvent: (event) => events.push(event),
  });
  // No photo route: the photo exhibit goes, with its mention.
  assert.deepEqual(
    next.exhibits.map((exhibit) => exhibit.id),
    ["x1", "x2", "x3"],
  );
  assert.equal((next.exhibits[2].block as J).svg, DRAWN_SVG);
  assert.deepEqual(next.points[2].exhibits, []);
  assert.equal(planFigureCount(next), 0);
  assert.doesNotThrow(() => normalizeClassPlan(next, { stored: true }));
  // The plan passed in is never changed.
  assert.equal((plan.exhibits[2].block as J).svg, undefined);
  assert.deepEqual(
    events.map((e) => [e.exhibit, e.kind, e.outcome]),
    [
      ["x4", "photo", "none"],
      ["x3", undefined, "drawn"],
    ],
  );
  // The request names the other exhibit of the same point, by its place.
  assert.deepEqual(
    jobs[0].slide.blocks.map((b) => b.index),
    [0],
  );
  assert.equal(jobs[0].slide.figure, 2);
  const payload = planFigurePayload(jobs[0]);
  assert.equal(
    payload.figurePolicy,
    `${CLASSROOM_FIGURE_POLICY} ${PLAN_FIGURE_NOTE}`,
  );
  assert.match(PLAN_FIGURE_NOTE, /its own id attribute/);
  // A plan with nothing pending comes back as it is.
  assert.equal(
    await makePlanFigures({ plan: next, request: async () => ({}) }),
    next,
  );
});

test("the small helpers", () => {
  assert.deepEqual(progressLines(" a \n\n b\n"), ["a", "b"]);
  assert.deepEqual(progressLines(""), []);
  const plan = normalizeClassPlan(planFixture()).plan;
  assert.deepEqual(previousOfPlan(plan), {
    title: "How a queue works",
    outline: plan.points.map((point) => point.goal),
  });
  assert.equal(storedPlan({ v: 1 }), undefined);
  assert.deepEqual(storedPlan(planFixture()), plan);
  // The app reads a reply the lenient way the relay reads a last attempt.
  const loose = planFixture();
  loose.exhibits.push({
    id: "x3",
    block: { kind: "code", language: "cobol", code: "X" },
  });
  loose.points[0].exhibits.push("x3");
  assert.equal(
    acceptPlan({ requestId: "r", plan: loose }, "r", KEY).exhibits.length,
    2,
  );
  assert.throws(
    () => acceptPlan({ requestId: "r", plan: { v: 1 } }, "r", KEY),
    /The class that came back was not usable: /,
  );
  // Detours: only real path topics other than the class's own.
  const detoured = {
    ...plan,
    detours: [
      { topic: "PY:T02", skill: "A", point: "p1" },
      { topic: "PY:T09", skill: "B", point: "p2" },
    ],
  };
  assert.deepEqual(planDetours(detoured, KEY, [{ key: "PY:T02" }]), [
    { topic: "PY:T02", skill: "A", slide: "p1" },
  ]);
  // The request: the scripted class's, without the narration policy.
  const payload = classPlanPayload(topic, 1, "r", "C", undefined) as J;
  assert.equal(payload.rating, 1);
  assert.equal("classroomPolicy" in payload, false);
  assert.equal("previousClass" in payload, false);
  // After class: the profile update's input.
  assert.deepEqual(
    liveClassResultOf(plan, { c1: { verdict: "wrong" } }, [" Why? ", ""]),
    {
      title: "How a queue works",
      checks: [
        {
          prompt: plan.checks[0].prompt,
          verdict: "not-yet",
          goal: "Trace enqueue and dequeue calls by hand.",
        },
        {
          prompt: plan.checks[1].prompt,
          verdict: "skipped",
          goal: "State the cost of each operation.",
        },
      ],
      questions: ["Why?"],
    },
  );
});

test("a class being replaced rides inside the preparation, so a page that goes away does not lose it", async () => {
  const old = ready(planFixture(), {
    state: "finished",
    finishedAt: "2026-12-02T00:00:00.000Z",
    checks: { c1: { verdict: "right", at: 5 } },
  });
  const store = fakeStore(old);
  const first = fakeHost(store);
  // The page goes away mid-plan: the run is simply never heard from again.
  void prepareLiveClass({ host: first.host, topic, newId: ids }).catch(
    () => undefined,
  );
  await first.until(1);
  const left = store.rows.get(KEY)!;
  assert.equal(left.state, "preparing");
  assert.equal(left.plan, undefined);
  assert.deepEqual(left.replaces, old, "the stored row itself holds it");

  // A later run for the topic takes the old class on, and Cancel (or a
  // failure) puts it back with its photos.
  const second = fakeHost(store);
  const cancel = new AbortController();
  const run = prepareLiveClass({
    host: second.host,
    topic,
    signal: cancel.signal,
    newId: ids,
  });
  await second.until(1);
  assert.deepEqual(store.rows.get(KEY)?.replaces, old);
  cancel.abort();
  await assert.rejects(run, /cancelled/);
  assert.deepEqual(store.rows.get(KEY), old);
});

test("a resumed figure pass keeps the photos of the class it is replacing", async () => {
  const old = ready(planFixture(), { state: "finished" });
  const store = fakeStore({
    ...ready(planFixture(), { state: "preparing", requestId: "half" }),
    replaces: old,
  } as LiveClassRecord);
  // A photo an interrupted figure pass left behind is in no plan.
  store.pictures.set("pic-orphan", { key: KEY, owner: "live" });
  const kept: string[][] = [];
  const clean = store.deleteLivePicturesFor.bind(store);
  store.deleteLivePicturesFor = async (key, keep = []) => {
    kept.push([...keep]);
    await clean(key, keep);
  };
  const { host } = fakeHost(store);
  const done = await prepareLiveClass({ host, topic, newId: ids });
  assert.equal(done.state, "ready");
  assert.equal(done.replaces, undefined, "dropped once the class is ready");
  assert.equal(store.rows.get(KEY)?.replaces, undefined);
  assert.equal(store.pictures.has("pic-orphan"), false);
  // While the old class could still be put back, its photos were kept.
  assert.deepEqual(kept[0], planPictureIds(old.plan as unknown as ClassPlan));
});

test("a run that another run has taken over writes nothing more and leaves the newer class alone", async () => {
  const store = fakeStore();
  const a = fakeHost(store);
  const runA = prepareLiveClass({ host: a.host, topic, newId: ids });
  const callA = await a.until(1);
  // A second run starts for the same topic and finishes first.
  const b = fakeHost(store);
  const runB = prepareLiveClass({ host: b.host, topic, newId: ids });
  const callB = await b.until(1);
  planReply(callB, { ...planFixture(), title: "The newer class" });
  const readyB = await runB;
  store.pictures.set("pic-b", { key: KEY, owner: "live" });
  assert.equal(store.rows.get(KEY)?.title, "The newer class");
  // The first run's plan arrives late.
  planReply(callA, { ...planFixture(), title: "The older class" });
  await assert.rejects(runA, (error: unknown) => {
    assert.ok(error instanceof LivePrepareError);
    assert.equal(error.cancelled, true);
    return true;
  });
  assert.deepEqual(store.rows.get(KEY), readyB);
  assert.ok(store.pictures.has("pic-b"), "the newer class keeps its photos");
  assert.ok(a.logs.some(([type]) => type === "live-prepare-superseded"));
});

// ---------------------------------------------------------------------------
// Lectures (src/live-series.ts): one lecture is prepared at a time, under its
// own row; the topic's own records stay on the topic's key.
// ---------------------------------------------------------------------------

const KEY2 = `${KEY}#L2`;

test("a later lecture is written from the earlier ones, sent just before the curriculum", () => {
  const series = seriesPayload(2);
  const withSeries = classPlanPayload(
    topic,
    undefined,
    "r1",
    "CURRICULUM PY",
    { title: "Old class 2", outline: ["One"] },
    {},
    {},
    series,
  );
  const keys = Object.keys(withSeries);
  // The relay caches the curriculum: it stays last, the series just before.
  assert.deepEqual(keys.slice(-3), ["previousClass", "series", "curriculum"]);
  assert.deepEqual((withSeries as J).series, series);
  // A first lecture's request is exactly what it was before lectures.
  const first = classPlanPayload(topic, undefined, "r1", "C", undefined);
  const firstAgain = classPlanPayload(
    topic,
    undefined,
    "r1",
    "C",
    undefined,
    {},
    {},
    undefined,
  );
  assert.equal(JSON.stringify(first), JSON.stringify(firstAgain));
  assert.equal("series" in first, false);
});

test("lecture 2 is stored under its own row with its photos; the topic's records stay on the topic", async () => {
  const lecture1 = ready(lecturePlan(1, false), {
    state: "finished",
    finishedAt: "2026-12-02T00:00:00.000Z",
  });
  const store = fakeStore(lecture1);
  store.pictures.set("pic-1", { key: KEY, owner: "live" });
  const noted: [string, J[]][] = [];
  const { host, until } = fakeHost(store, {
    pathTopics: () => [
      { key: "PY:T02", name: "Lists" },
      { key: KEY, name: "Queues" },
    ],
    onDetours: (from, list) => void noted.push([from, list]),
  });
  const series = seriesPayload(2);
  const run = prepareLiveClass({
    host,
    topic,
    lecture: { n: 2, series },
    newId: ids,
  });
  const planning = await until(1);
  // Lecture 1 is left as it was; lecture 2 is a new row, replacing nothing.
  assert.deepEqual(store.rows.get(KEY), lecture1);
  assert.equal(store.rows.get(KEY2)?.state, "preparing");
  assert.equal(store.rows.get(KEY2)?.replaces, undefined);
  assert.deepEqual(planning.payload.series, series);
  assert.equal(Object.keys(planning.payload).at(-1), "curriculum");
  const plan = { ...planWithBriefs(), ...lecturePlan(2, true) };
  plan.exhibits = planWithBriefs().exhibits;
  plan.points = planWithBriefs().points;
  plan.detours = [{ topic: "PY:T02", skill: "Indexing a list", point: "p1" }];
  planReply(planning, plan);
  const figure = await until(2);
  figure.resolve({ requestId: figure.payload.requestId, svg: DRAWN_SVG });
  const record = await run;
  assert.equal(record.key, KEY2);
  assert.equal(record.plan?.part, 2);
  assert.equal(store.rows.get(KEY2)?.state, "ready");
  assert.deepEqual(store.rows.get(KEY), lecture1, "lecture 1 untouched");
  // Lecture 2's photo is its own; lecture 1's stays.
  const owners = [...store.pictures.entries()].map(([id, row]) => [
    id,
    row.key,
  ]);
  assert.ok(owners.some(([id, key]) => id === "pic-1" && key === KEY));
  assert.ok(owners.some(([id, key]) => id !== "pic-1" && key === KEY2));
  // Methods, detours and the note are the topic's, never a lecture's.
  for (const entry of store.topicKeys) assert.doesNotMatch(entry, /#L/);
  assert.deepEqual(store.topicKeys, [
    `methods:${KEY}`,
    `detours:${KEY}`,
    `addMethods:${KEY}`,
  ]);
  assert.deepEqual(noted, [[KEY, store.detours]]);
});

test("regenerating lecture 2 replaces only its row, and Cancel puts it back", async () => {
  const lecture1 = ready(lecturePlan(1, false), {
    state: "finished",
    finishedAt: "2026-12-02T00:00:00.000Z",
  });
  const lecture2 = ready(lecturePlan(2, true), {
    key: KEY2,
    state: "finished",
    finishedAt: "2026-12-03T00:00:00.000Z",
  });
  const store = fakeStore(lecture1);
  store.rows.set(KEY2, structuredClone(lecture2));
  store.pictures.set("pic-1", { key: KEY, owner: "live" });
  store.pictures.set("pic-2", { key: KEY2, owner: "live" });
  const { host, until } = fakeHost(store);
  const cancel = new AbortController();
  const run = prepareLiveClass({
    host,
    topic,
    previous: previousOfPlan(storedPlan(lecture2.plan)!),
    lecture: { n: 2, series: seriesPayload(2) },
    signal: cancel.signal,
    newId: ids,
  });
  await until(1);
  // The lecture being replaced rides inside its own row only.
  assert.deepEqual(store.rows.get(KEY2)?.replaces, lecture2);
  assert.deepEqual(store.rows.get(KEY), lecture1);
  cancel.abort();
  await assert.rejects(run, /cancelled/);
  assert.deepEqual(store.rows.get(KEY2), lecture2);
  assert.deepEqual(store.rows.get(KEY), lecture1);
  // Photos are let go only within lecture 2's own row: lecture 1's photo,
  // which lecture 2's plan does not show, is never touched.
  assert.deepEqual([...store.pictures.keys()], ["pic-1"]);
});

test("a later lecture that fails is stored failed in its own row, and one that is cancelled leaves no row", async () => {
  const lecture1 = ready(lecturePlan(1, false), {
    state: "finished",
    finishedAt: "2026-12-02T00:00:00.000Z",
  });
  const store = fakeStore(lecture1);
  const { host, until } = fakeHost(store);
  const run = prepareLiveClass({
    host,
    topic,
    lecture: { n: 2, series: seriesPayload(2) },
    newId: ids,
  });
  (await until(1)).reject(new Error("Claude usage limit reached."));
  await assert.rejects(run, /usage limit/);
  assert.equal(store.rows.get(KEY2)?.state, "failed");
  assert.deepEqual(store.rows.get(KEY), lecture1);

  const cancel = new AbortController();
  const again = prepareLiveClass({
    host,
    topic,
    lecture: { n: 3, series: seriesPayload(3) },
    signal: cancel.signal,
    newId: ids,
  });
  await until(2);
  assert.equal(store.rows.get(`${KEY}#L3`)?.state, "preparing");
  cancel.abort();
  await assert.rejects(again, /cancelled/);
  assert.equal(store.rows.has(`${KEY}#L3`), false);
  assert.deepEqual(store.rows.get(KEY), lecture1);
  assert.equal(store.rows.get(KEY2)?.state, "failed");
});

test("a preparation of one lecture is never taken over by a run on another", async () => {
  const store = fakeStore();
  const { host, until } = fakeHost(store);
  const one = prepareLiveClass({ host, topic, newId: ids });
  const two = prepareLiveClass({
    host,
    topic,
    lecture: { n: 2, series: seriesPayload(2) },
    newId: ids,
  });
  const first = await until(1);
  const second = await until(2);
  planReply(second, lecturePlan(2, true));
  planReply(first, lecturePlan(1, false));
  assert.equal((await one).key, KEY);
  assert.equal((await two).key, KEY2);
  assert.equal(store.rows.get(KEY)?.state, "ready");
  assert.equal(store.rows.get(KEY2)?.state, "ready");
});

test("the lines shown while a class is planned say only what is true of the request", () => {
  const five = {
    objectives: [1, 2, 3, 4, 5].map((n) => ({
      id: `PY.T05.${n}`,
      description: `Goal ${n}`,
    })),
  };
  // A first class with nothing else to go on.
  assert.deepEqual(planningLines({ topic: five }), [
    "Going over the 5 goals of this topic",
    LIVE_PLANNING_WAIT,
  ]);
  // A later class: where the last one left off, and what it brings back.
  const series = seriesPayload(2);
  assert.deepEqual(
    planningLines({
      topic: five,
      series,
      learner: { words: "I know lists." },
      attemptRecord: { stuck: [{}] },
      previous: { title: "Old", outline: [] },
    }),
    [
      "Picking up where class 1 left off",
      "Going back over your answers from last class",
      "Taking in what you asked about last class",
      "Building on what you said you already know",
      "Finding a new way into the parts that are still shaky",
      "Choosing a different way in from your last class",
      LIVE_PLANNING_WAIT,
    ],
  );
  // Only what the last class holds: all right, no questions.
  const calm = {
    ...series,
    part: 3,
    lastLecture: {
      ...series.lastLecture,
      checks: [{ prompt: "p", verdict: "right" }],
      questions: [],
      confusions: [],
    },
  };
  assert.deepEqual(
    planningLines({ topic: five, series: calm, attemptRecord: { stuck: [] } }),
    ["Picking up where class 2 left off", LIVE_PLANNING_WAIT],
  );
  // Plain lines a learner can read: short, no ids, no code.
  for (const line of [
    ...planningLines({ topic: five, series, learner: { profile: {} } }),
    LIVE_PLAN_FIXING,
  ]) {
    assert.ok(line.length <= 80, line);
    assert.doesNotMatch(line, /[{}[\]`#_]|payload|PY\./);
  }
});

test("a class with little left to teach is told its size, one under a lecture its cap, and a full topic neither", () => {
  // One objective: short. Five objectives: the 30-minute rule sizes it.
  assert.deepEqual(
    (classPlanPayload(topic, 1, "r1", "C", undefined) as J).size,
    { minutes: 14, finish: true },
  );
  // Two objectives: under a lecture by the count, so padding is capped, but
  // the class is not told to finish the topic.
  const two = {
    ...topic,
    objectives: [1, 2].map((n) => ({
      id: `PY.T05.${n}`,
      description: `Goal ${n}`,
    })),
  } as ClassroomTopic;
  assert.deepEqual((classPlanPayload(two, 1, "r1", "C", undefined) as J).size, {
    minutes: 24,
    finish: false,
  });
  const big = {
    ...topic,
    objectives: [1, 2, 3, 4, 5].map((n) => ({
      id: `PY.T05.${n}`,
      description: `Goal ${n}`,
    })),
  } as ClassroomTopic;
  assert.equal("size" in classPlanPayload(big, 1, "r1", "C", undefined), false);
  // A re-teach of one stuck point is sized by it, not by the objectives.
  const reteach = classPlanPayload(
    big,
    undefined,
    "r1",
    "C",
    undefined,
    {},
    {
      attemptRecord: {
        topic: KEY,
        updatedAt: "2026-12-09T00:00:00.000Z",
        solid: [],
        improving: [],
        stuck: [{}],
      } as J,
    },
  ) as J;
  assert.deepEqual(reteach.size, { minutes: 16, finish: true });
  // A later lecture with one item left and nothing to bring back.
  const series = {
    ...seriesPayload(2),
    left: ["Circular buffers"],
    lastLecture: {
      ...seriesPayload(2).lastLecture,
      notReached: [],
      checks: [],
      questions: [],
      confusions: [],
    },
  };
  const later = classPlanPayload(
    big,
    undefined,
    "r1",
    "C",
    undefined,
    {},
    {},
    series,
  ) as J;
  assert.deepEqual(later.size, { minutes: 12, finish: true });
  assert.deepEqual(Object.keys(later).slice(-3), [
    "series",
    "size",
    "curriculum",
  ]);
});

test("the row remembers that the learner asked for the rewrite, until the class is ready", async () => {
  for (const regenerate of [true, false]) {
    const store = fakeStore(ready(planFixture(), { state: "finished" }));
    const first = fakeHost(store);
    // The page goes away mid-plan: the run is never heard from again.
    void prepareLiveClass({
      host: first.host,
      topic,
      newId: ids,
      ...(regenerate ? { regenerate } : {}),
    }).catch(() => undefined);
    await first.until(1);
    assert.equal(
      store.rows.get(KEY)?.regenerate,
      regenerate ? true : undefined,
    );
  }
  const store = fakeStore({
    ...ready(planFixture(), { state: "preparing", requestId: "half" }),
    regenerate: true,
  } as LiveClassRecord);
  const { host } = fakeHost(store);
  const done = await prepareLiveClass({ host, topic, newId: ids });
  assert.equal(done.state, "ready");
  assert.equal("regenerate" in done, false);
});

// ---------------------------------------------------------------------------
// A one-off lesson
// ---------------------------------------------------------------------------

const QUICK_TOPIC = {
  track: "OO",
  id: "q1abcdef",
  name: "How spring water companies work",
  depth: 1,
  objectives: [],
} as unknown as ClassroomTopic;
const QUICK_KEY = "OO:q1abcdef";
const QUICK = {
  request: "How do spring water companies work?",
  known: "Nothing yet",
};

test("classPlanPayload carries a one-off lesson's quick and an empty curriculum", () => {
  const p = classPlanPayload(
    QUICK_TOPIC,
    undefined,
    "r1",
    "",
    undefined,
    {},
    {},
    undefined,
    QUICK,
  ) as J;
  assert.deepEqual(p.quick, QUICK);
  assert.equal(p.curriculum, "");
  assert.deepEqual(p.topic.objectives, []);
  const without = classPlanPayload(topic, undefined, "r2", "C", undefined) as J;
  assert.equal("quick" in without, false);
});

test("a one-off lesson's plan with no objectives is accepted", () => {
  const plan = acceptPlan(
    { requestId: "r1", plan: planFixture() },
    "r1",
    QUICK_KEY,
    [],
  );
  assert.ok(plan.points.length > 0);
});

test("preparing a one-off lesson sends quick, an empty curriculum and never reads the path topics", async () => {
  const store = fakeStore();
  let pathReads = 0;
  const curriculumFor: string[] = [];
  const { host, until } = fakeHost(store, {
    curriculum: (track) => {
      curriculumFor.push(track);
      return track === "OO" ? "" : `CURRICULUM ${track}`;
    },
    pathTopics: () => {
      pathReads++;
      return [{ key: "PY:T02", name: "Lists" }];
    },
  });
  const run = prepareLiveClass({
    host,
    topic: QUICK_TOPIC,
    quick: QUICK,
    newId: ids,
  });
  const call = await until(1);
  assert.equal(call.operation, "class-plan");
  assert.deepEqual(call.payload.quick, QUICK);
  assert.equal(call.payload.curriculum, "");
  assert.deepEqual(call.payload.topic.objectives, []);
  assert.equal(pathReads, 0, "host.pathTopics is not read");
  assert.equal(call.payload.pathTopics, undefined);
  assert.deepEqual(store.rows.get(QUICK_KEY)?.quick, QUICK);
  planReply(call);
  const record = await run;
  assert.equal(record.state, "ready");
  assert.deepEqual(record.quick, QUICK);
});

test("a later preparation of the same one-off lesson reuses quick from the stored class", async () => {
  const store = fakeStore(
    ready(planFixture(), {
      key: QUICK_KEY,
      topic: QUICK_TOPIC,
      quick: QUICK,
    }),
  );
  const { host, until } = fakeHost(store);
  const run = prepareLiveClass({
    host,
    topic: QUICK_TOPIC,
    regenerate: true,
    newId: ids,
  });
  const call = await until(1);
  assert.deepEqual(call.payload.quick, QUICK);
  planReply(call);
  await run;
});

import { firstRepeatWalkthrough, walkthroughPlan } from "./class-plan-fixture";

test("a walkthrough and a check's authoring fields survive prepare and the stored record's round trip", async () => {
  const { host, until, store } = fakeHost();
  const run = prepareLiveClass({ host, topic, newId: ids });
  planReply(await until(1), walkthroughPlan());
  const done = await run;
  assert.equal(done.state, "ready");
  const walk = (plan: J) =>
    plan.exhibits.find((e: J) => e.id === "x2").walkthrough;
  assert.deepEqual(walk(done.plan), firstRepeatWalkthrough());
  const c4 = (done.plan as J).checks.find((c: J) => c.id === "c4");
  assert.deepEqual(c4.answerParts, ["x2.L4"]);
  assert.equal(c4.locateIsAnswer, true);
  // What was saved reads back through the store's own validator, unchanged.
  const saved = store.rows.get(KEY)!;
  const again = storedPlan(JSON.parse(JSON.stringify(saved.plan)));
  assert.deepEqual(again, saved.plan);
  assert.deepEqual(walk(again), firstRepeatWalkthrough());
  // A plan without one is stored without the field.
  const plain = fakeHost();
  const second = prepareLiveClass({ host: plain.host, topic, newId: ids });
  planReply(await plain.until(1));
  const bare = await second;
  assert.ok((bare.plan as J).exhibits.every((e: J) => !("walkthrough" in e)));
});
