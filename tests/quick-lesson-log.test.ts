import assert from "node:assert/strict";
import { test } from "node:test";
import { lessonListSummary } from "../src/quick-lesson";

test("lessonListSummary counts lessons by status and kind", () => {
  const summary = lessonListSummary([
    { kind: "quick", status: "paused" },
    { kind: "quick", status: "finished" },
    { kind: "curriculum", status: "ready" },
    { kind: "curriculum", status: "preparing" },
    { kind: "curriculum", status: "finished" },
  ]);
  assert.deepEqual(summary, {
    count: 5,
    paused: 1,
    ready: 1,
    preparing: 1,
    finished: 2,
    quick: 2,
    curriculum: 3,
  });
});

test("lessonListSummary of an empty list is all zeros", () => {
  assert.deepEqual(lessonListSummary([]), {
    count: 0,
    paused: 0,
    ready: 0,
    preparing: 0,
    finished: 0,
    quick: 0,
    curriculum: 0,
  });
});

// ---------------------------------------------------------------------------
// Lifecycle events of a real live class on stand-ins (host style of
// tests/live-class.test.ts, in miniature: no voice, no relay, memory store).
// ---------------------------------------------------------------------------
import { normalizeClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import type { ClassroomTopic } from "../src/classroom-types";
import { createLiveClass } from "../src/live-class";
import type { LiveClassHost } from "../src/live-class";
import { LIVE_PREPARE_CANCELLED, LivePrepareError } from "../src/live-prepare";
import type { PrepareLiveClassInput } from "../src/live-prepare";
import { planFailureFields, redactedMessage } from "../src/quick-lesson";
import type { LiveClassRecord } from "../src/live-types";
import type { LiveEvent, ReplyTag } from "../src/live-client";
import { planFixture } from "./class-plan-fixture";

const CURRICULUM: ClassroomTopic = {
  track: "PY",
  id: "T05",
  name: "Queues",
  depth: 1,
  objectives: [{ id: "PY:T05.1", description: "Use a queue." }],
} as ClassroomTopic;
const QUICK: ClassroomTopic = {
  track: "OO",
  id: "qabcd1234",
  name: "How a queue works",
  depth: 1,
  objectives: [],
} as ClassroomTopic;

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};

function recordFor(topic: ClassroomTopic, key: string): LiveClassRecord {
  return {
    v: 1,
    key,
    topic,
    title: "How a queue works",
    state: "ready",
    requestId: "prep-1",
    plan: normalizeClassPlan(planFixture()).plan,
    createdAt: "2026-12-09T10:00:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
  } as LiveClassRecord;
}

function harness(
  topic: ClassroomTopic,
  prepare?: (input: PrepareLiveClassInput) => Promise<LiveClassRecord>,
) {
  let time = 1_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let timerId = 0;
  const advance = async (ms: number) => {
    const end = time + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined;
      for (const each of timers)
        if (each[1].at <= end && (!next || each[1].at < next[1].at))
          next = each;
      if (!next) break;
      timers.delete(next[0]);
      time = Math.max(time, next[1].at);
      next[1].fn();
    }
    time = end;
    await settle();
  };
  const rows = new Map<string, LiveClassRecord>();
  const stored = prepare
    ? undefined
    : recordFor(topic, `${topic.track}:${topic.id}`);
  if (stored) rows.set(stored.key, stored);
  const store = {
    async loadLiveClass(key: string) {
      const row = rows.get(key);
      return row ? structuredClone(row) : undefined;
    },
    async loadLectures(key: string) {
      return [...rows.values()]
        .filter((r) => r.key === key || r.key.startsWith(`${key}#`))
        .map((r) => structuredClone(r));
    },
    async saveLiveClass(record: LiveClassRecord) {
      rows.set(record.key, structuredClone(record));
    },
    async deleteLiveClass(key: string) {
      rows.delete(key);
    },
    async deleteLivePicturesFor() {},
    async savePicture() {},
    async deletePicture() {},
    async methodsTried() {
      return [];
    },
    async addMethodsTried() {},
    async addDetours() {},
    async loadPictures() {
      return new Map();
    },
    async appendLiveLog(key: string, entries: unknown[], patch = {}) {
      const row = rows.get(key);
      if (!row) return { found: false, appended: 0, full: false };
      rows.set(key, {
        ...row,
        ...patch,
        log: [...row.log, ...(entries as typeof row.log)],
      });
      return { found: true, appended: entries.length, full: false };
    },
  };
  const events: { type: string; data?: Record<string, unknown> }[] = [];
  const turns: { say(text: string, tags?: ReplyTag[]): void; done(): void }[] =
    [];
  let sessions = 0;
  let closes = 0;
  let callbacks: { onClose(): void; onCancel(): void } | undefined;
  const host = {
    container: {} as HTMLElement,
    request: async () => {
      throw new Error("no AI call is made in this test");
    },
    curriculum: () => "",
    store,
    intake: { note: () => undefined, async afterClass() {} },
    voice: {
      async status() {
        return { available: false };
      },
      async draw() {
        throw new Error("no voice");
      },
      async speak() {
        throw new Error("no voice");
      },
      async transcribe() {
        return "";
      },
    },
    listen: () => ({
      async open() {},
      close() {},
      beginUtterance() {},
      pushAudio() {},
      endUtterance() {},
      cancelUtterance() {},
      state: () => "closed",
    }),
    reducedMotion: () => true,
    log: (type: string, data?: unknown) =>
      events.push({ type, data: data as Record<string, unknown> }),
    onClose: () => {
      closes++;
    },
    onFinished: () => {},
    client: {
      async open() {
        return { sessionId: `s${++sessions}`, ms: 5 };
      },
      turn(
        _id: string,
        _note: string,
        opts: { onEvent(e: LiveEvent): void; signal?: AbortSignal },
      ) {
        return new Promise((resolve, reject) => {
          opts.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
          turns.push({
            say: (text, tags = []) => opts.onEvent({ type: "say", text, tags }),
            done: () =>
              resolve({
                ms: 100,
                firstSayMs: 40,
                aborted: false,
                usage: null,
                costUsd: null,
              }),
          });
        });
      },
      async abort() {
        return true;
      },
      async restart() {
        return { sessionId: `s${++sessions}`, ms: 5 };
      },
      async close() {
        return true;
      },
      async beat() {},
    },
    mountView: (_c: HTMLElement, given: typeof callbacks) => {
      callbacks = given;
      return {
        render() {},
        destroy() {},
        stageElement: () => ({}) as HTMLElement,
        exhibitElement: () => undefined,
        overlayElement: () => ({}) as HTMLElement,
      };
    },
    ...(prepare ? { prepare } : {}),
    now: () => time,
    setTimer: (fn: () => void, ms: number) => {
      timers.set(++timerId, { at: time + ms, fn });
      return timerId;
    },
    clearTimer: (id: number) => {
      timers.delete(id);
    },
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    onPageHide: () => () => {},
    onVisibility: () => () => {},
    otherClasses: () => ({ announce() {}, stop() {} }),
    objectUrl: { create: () => "blob:x", revoke() {} },
  } as unknown as LiveClassHost;
  const live = createLiveClass(host);
  const of = (type: string) => events.filter((e) => e.type === type);
  return {
    live,
    events,
    of,
    turns,
    advance,
    callbacks: () => callbacks!,
    closes: () => closes,
    async open() {
      void live.open(topic);
      await settle();
    },
    async until(check: () => boolean, what: string) {
      for (let i = 0; i < 600; i++) {
        if (check()) return;
        await advance(50);
      }
      assert.fail(`timed out waiting for ${what}`);
    },
  };
}

for (const [label, topic, quick] of [
  ["an OO topic", QUICK, true],
  ["a curriculum topic", CURRICULUM, false],
] as const) {
  const key = `${topic.track}:${topic.id}`;

  test(`closing ${label} logs one live-closed with quick ${quick}`, async () => {
    const h = harness(topic);
    await h.open();
    assert.equal(h.turns.length, 1, "the class began");
    h.callbacks().onClose();
    assert.equal(h.closes(), 1);
    const closed = h.of("live-closed");
    assert.equal(closed.length, 1);
    const data = closed[0].data!;
    assert.equal(data.topic, key);
    assert.equal(data.quick, quick);
    assert.equal(data.finished, false);
    assert.equal(data.covered, 0);
    assert.equal(data.points, 3);
    assert.equal(typeof data.phase, "string");
    assert.equal(typeof data.elapsedMs, "number");
    assert.equal(data.lecture, 1);
  });

  test(`finishing ${label} logs one live-finished`, async () => {
    const h = harness(topic);
    await h.open();
    const first = "A queue hands things back in the order they came.";
    h.turns[0].say(first, [{ name: "covered", attrs: { id: "p1" }, at: 0 }]);
    const bye = "That is all for today.";
    h.turns[0].say(bye, [{ name: "end-class", attrs: {}, at: bye.length }]);
    h.turns[0].done();
    await settle();
    await h.until(() => h.of("live-finished").length > 0, "the class to end");
    await h.advance(2000);
    const done = h.of("live-finished");
    assert.equal(done.length, 1);
    const data = done[0].data!;
    assert.equal(data.topic, key);
    assert.equal(data.quick, quick);
    assert.equal(data.covered, 1);
    assert.equal(data.points, 3);
    assert.equal(data.checksAnswered, 0);
    assert.equal(data.lecture, 1);
    assert.equal(typeof data.elapsedMs, "number");
  });

  test(`a failed plan of ${label} logs its real code and message`, async () => {
    const h = harness(topic, async () => {
      throw Object.assign(new Error("model said no token=abc123secret"), {
        code: "PLAN_REFUSED",
      });
    });
    await h.open();
    const failed = h.of("live-plan-failed");
    assert.equal(failed.length, 1);
    const data = failed[0].data!;
    assert.equal(data.quick, quick);
    assert.equal(data.code, "PLAN_REFUSED");
    assert.equal(data.message, "model said no [redacted]");
    assert.equal(data.aborted, false);
    assert.equal(typeof data.ms, "number");
  });

  test(`a cancelled plan of ${label} logs aborted true`, async () => {
    const h = harness(
      topic,
      (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener("abort", () =>
            reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
          );
        }),
    );
    await h.open();
    h.callbacks().onCancel();
    await settle();
    const failed = h.of("live-plan-failed");
    assert.equal(failed.length, 1);
    assert.equal(failed[0].data!.aborted, true);
    assert.equal(failed[0].data!.code, "LivePrepareError");
    assert.equal(failed[0].data!.message, LIVE_PREPARE_CANCELLED);
  });

  test(`a ready plan of ${label} logs minutes, exhibits and checks`, async () => {
    const plan = normalizeClassPlan(planFixture()).plan;
    const h = harness(topic, async () => recordFor(topic, key));
    await h.open();
    const ready = h.of("live-plan-ready");
    assert.equal(ready.length, 1);
    const data = ready[0].data!;
    assert.equal(data.quick, quick);
    assert.equal(data.points, plan.points.length);
    assert.equal(data.minutes, plan.minutes);
    assert.equal(data.exhibits, plan.exhibits.length);
    assert.equal(data.checks, plan.checks.length);
    assert.equal(data.lecture, 1);
    assert.equal(typeof data.ms, "number");
  });
}

test("redactedMessage hides keys and keeps 160 characters", () => {
  assert.equal(
    redactedMessage("bad Bearer abc.def-123 here"),
    "bad [redacted] here",
  );
  assert.equal(redactedMessage("word ".repeat(100)).length, 160);
  assert.equal(
    planFailureFields(new TypeError("boom"), { aborted: false, ms: 3 }).code,
    "TypeError",
  );
});
