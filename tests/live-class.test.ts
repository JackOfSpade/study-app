// The live class controller on stand-ins: a relay client the test answers by
// hand, the real speech queue on a clock the test moves (no voice, so every
// sentence runs on the silent clock), a view that only records what it was
// asked to show, and a store kept in memory. No model, voice or page.
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import type { MarkSpec } from "../scripts/lib/live-tutor.mjs";
import type { Mic, MicEvents } from "../src/classroom-mic";
import type { ClassroomTopic } from "../src/classroom-types";
import {
  LIVE_BUSY_RETRY_MS,
  LIVE_CLASSES_UNREAD,
  LIVE_EARLIER_UNREAD,
  LIVE_NO_ENDING_MAX,
  LIVE_PAUSED_SILENT,
  LIVE_PROFILE_WAIT_MS,
  OPENER_MAX_MS,
  createLiveClass,
  learnerQuestions,
  liveClassStatus,
  opensAsLive,
} from "../src/live-class";
import type { LiveClassHost } from "../src/live-class";
import { LiveError } from "../src/live-client";
import { LiveSlideError } from "../src/live-exhibit";
import type { LiveEvent, ReplyTag } from "../src/live-client";
import type { LiveAudio } from "../src/live-player";
import { silentAlignment } from "../src/classroom-timing";
import type { LiveListen, LiveListenOptions } from "../src/live-listen";
import type { MarkCheck } from "../src/live-overlay";
import { LIVE_PREPARE_CANCELLED, LivePrepareError } from "../src/live-prepare";
import { lectureKey, lectureOfKey } from "../src/live-series";
import type { PrepareLiveClassInput } from "../src/live-prepare";
import type {
  LiveClassPatch,
  LiveClassRecord,
  LiveLogEntry,
} from "../src/live-types";
import {
  LIVE_CHECK_IN_LINES,
  LIVE_CHECK_IN_MS,
  LIVE_PREPARING_LINES,
  LIVE_RESTART_LINE,
} from "../src/live-waiting";
import type { LiveViewCallbacks, LiveViewState } from "../src/live-view";
import {
  lecturePlan,
  planFixture,
  walkthroughPlan,
} from "./class-plan-fixture";
import { LIVE_LIMITS as LIVE_ROUTE_LIMITS } from "../scripts/live-route.mjs";

const TOPIC: ClassroomTopic = {
  track: "PY",
  id: "T05",
  name: "Queues",
  depth: 1,
  objectives: [{ id: "PY:T05.1", description: "Use a queue." }],
} as ClassroomTopic;
const KEY = "PY:T05";

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
};

const tag = (
  name: ReplyTag["name"],
  attrs: Record<string, string>,
  at: number,
): ReplyTag => ({ name, attrs, at });

interface FakeTurn {
  sessionId: string;
  note: string;
  signal: AbortSignal | undefined;
  say(text: string, tags?: ReplyTag[]): void;
  emit(event: LiveEvent): void;
  done(): void;
  fail(code: string): void;
}

function readyRecord(extra: Partial<LiveClassRecord> = {}): LiveClassRecord {
  return {
    v: 1,
    key: KEY,
    topic: TOPIC,
    title: "How a queue works",
    state: "ready",
    requestId: "prep-1",
    plan: normalizeClassPlan(planFixture()).plan,
    createdAt: "2026-12-09T10:00:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
    ...extra,
  };
}

function setup(
  options: {
    stored?: LiveClassRecord;
    prepare?: (input: PrepareLiveClassInput) => Promise<LiveClassRecord>;
    mic?: boolean;
    heard?: string;
    /** Each restart waits until the test lets it through. */
    holdRestart?: boolean;
    /** Each recognition waits until the test lets it through. */
    holdTranscribe?: boolean;
    /** The stand-in listener answers only when the test calls `final`, as a
     * live stream would, and never calls the batch recognition itself. */
    streamed?: boolean;
    canPrepare?: () => boolean;
    slideClass?: LiveClassHost["slideClass"];
    /** When the learner last failed the topic's question (ISO). */
    lastFailureAt?: string;
    /** What the page finds when it looks for a mark's targets. */
    checkMark?: (mark: MarkSpec) => MarkCheck;
    /** The opener's session: "off" (the default) never answers its open, so
     * the class runs as if it had none; "on" opens it (ids o1, o2, ...) and
     * its turns are driven through `openerTurns`; "fail" refuses its open. */
    opener?: "off" | "on" | "fail";
    /** The host's "Take the question now"; absent, the host has none. */
    takeQuestion?: LiveClassHost["takeQuestion"];
    /** The first read of the stored class waits until the test lets it go. */
    holdLoad?: boolean;
    /** More stored lectures of the topic (each under its own key). */
    lectures?: LiveClassRecord[];
    /** Reading the topic's lectures fails from this read on (1 = the first). */
    failLecturesFrom?: number;
    /** Only these reads of the topic's lectures fail (1 = the first). */
    failLecturesAt?: number[];
    /** What a read of the topic's lectures gives, from the rows stored. */
    lecturesSeen?: (rows: LiveClassRecord[]) => LiveClassRecord[];
    /** The profile update after a class waits until the test lets it go. */
    holdAfterClass?: boolean;
    /** The relay makes slides during a class (it lists class-exhibit). */
    slides?: boolean;
    /** Makes a slide in the test's place. */
    makeSlide?: LiveClassHost["makeSlide"];
    /** Photos the store holds, by id. */
    pictures?: Map<string, Blob>;
    /** Clips in the test's place (the voice is then available). */
    speak?: (text: string, voiceId?: string) => Promise<unknown>;
    /** The view's audio element: without one no clip is ever sounded. */
    audio?: LiveAudio;
    /** Drawing the class's voice fails. */
    drawFails?: boolean;
    /** Host members that replace the stand-ins (spies, for the guard tests). */
    extraHost?: Record<string, unknown>;
  } = {},
) {
  // The clock -----------------------------------------------------------
  let time = 1_000_000;
  let timerId = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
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

  // The relay ------------------------------------------------------------
  const opens: {
    requestId: string;
    classId: string;
    instructions: string;
    spoken?: string;
  }[] = [];
  const openerOpens: { requestId: string; classId: string }[] = [];
  const restartsSeen: { sessionId: string; spoken: string }[] = [];
  const closed: string[] = [];
  const aborted: string[] = [];
  const beats: string[] = [];
  const turns: FakeTurn[] = [];
  const openerTurns: FakeTurn[] = [];
  let openerSessions = 0;
  let sessions = 0;
  let failOpen: string | undefined;
  const heldRestarts: (() => void)[] = [];
  const heldTranscribes: ((text: string) => void)[] = [];
  let otherOpened: (() => void) | undefined;
  let announced = 0;
  const beatFailures = new Map<string, string>();
  let pageHideFn: (() => void) | undefined;
  let visibilityFn: ((hidden: boolean) => void) | undefined;

  // The store: one row per lecture, keyed as the real store keys them ------
  const rows = new Map<string, LiveClassRecord>();
  for (const given of [
    ...(options.stored ? [options.stored] : []),
    ...(options.lectures ?? []),
  ])
    rows.set(given.key, structuredClone(given));
  /** The newest lecture's row: the topic's only row in a one-class test. */
  const newestRow = () =>
    [...rows.values()].sort(
      (a, z) => lectureOfKey(a.key).n - lectureOfKey(z.key).n,
    )[rows.size - 1];
  const heldLoads: (() => void)[] = [];
  const lectureLoads: string[] = [];
  let loads = 0;
  const hold = async () => {
    if (options.holdLoad && ++loads === 1)
      await new Promise<void>((resolve) => heldLoads.push(resolve));
  };
  const store = {
    async loadLiveClass(key: string) {
      await hold();
      const row = rows.get(key);
      return row ? structuredClone(row) : undefined;
    },
    async loadLectures(key: string) {
      await hold();
      lectureLoads.push(key);
      if (
        options.failLecturesFrom !== undefined &&
        lectureLoads.length >= options.failLecturesFrom
      )
        throw new Error("the store could not be read");
      if (options.failLecturesAt?.includes(lectureLoads.length))
        throw new DOMException("the store could not be read", "UnknownError");
      const found = [...rows.values()]
        .filter((r) => lectureOfKey(r.key).topicKey === key)
        .sort((a, z) => lectureOfKey(a.key).n - lectureOfKey(z.key).n)
        .map((r) => structuredClone(r));
      return options.lecturesSeen ? options.lecturesSeen(found) : found;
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
    async loadPictures(ids: string[]) {
      return new Map(
        [...(options.pictures ?? new Map<string, Blob>())].filter(([id]) =>
          ids.includes(id),
        ),
      );
    },
    async appendLiveLog(
      key: string,
      entries: readonly LiveLogEntry[],
      patch: LiveClassPatch = {},
    ) {
      const row = rows.get(key);
      if (!row) return { found: false, appended: 0, full: false };
      rows.set(
        key,
        structuredClone({
          ...row,
          ...patch,
          log: [...row.log, ...entries],
        }),
      );
      return { found: true, appended: entries.length, full: false };
    },
  };

  // The view -------------------------------------------------------------
  const states: LiveViewState[] = [];
  let callbacks!: LiveViewCallbacks;
  let views = 0;

  const events: { type: string; data?: unknown }[] = [];
  const afterClass: unknown[] = [];
  const heldAfterClass: (() => void)[] = [];
  const finished: string[] = [];
  let closes = 0;
  let prepares = 0;
  const prepared: PrepareLiveClassInput[] = [];
  const lectureEnds: unknown[] = [];
  let micEvents: MicEvents | undefined;
  const micCalls: string[] = [];
  // The listener: unless `streamed`, it answers each utterance from the batch
  // recognition, in the order spoken, and a close drops what is in flight.
  const listenCalls: string[] = [];
  const listeners: { options: LiveListenOptions; listener: LiveListen }[] = [];
  const makeListen = (given: LiveListenOptions): LiveListen => {
    let generation = 0;
    let utterance = 0;
    let chain: Promise<void> = Promise.resolve();
    let state: ReturnType<LiveListen["state"]> = "closed";
    const l: LiveListen = {
      async open() {
        listenCalls.push("open");
        state = "open";
      },
      close() {
        listenCalls.push("close");
        generation++;
        state = "closed";
      },
      beginUtterance() {
        listenCalls.push("begin");
        utterance++;
      },
      pushAudio(pcm) {
        listenCalls.push(`push:${pcm.length}`);
      },
      endUtterance(whole) {
        listenCalls.push("end");
        if (options.streamed) return;
        const mine = generation;
        const number = utterance;
        chain = chain.then(async () => {
          let text = "";
          try {
            text = await given.transcribe(whole);
          } catch {
            text = "";
          }
          if (mine === generation)
            l.onFinal?.(text, { utterance: number, via: "batch" });
        });
      },
      cancelUtterance() {
        listenCalls.push("cancel");
      },
      state: () => state,
    };
    listeners.push({ options: given, listener: l });
    return l;
  };

  const host = {
    container: {} as HTMLElement,
    request: (async () => {
      throw new Error("no AI call is made in this test");
    }) as unknown as LiveClassHost["request"],
    curriculum: () => "",
    store: store as unknown as LiveClassHost["store"],
    intake: {
      note: () => undefined,
      async afterClass(_topic: ClassroomTopic, result: unknown) {
        afterClass.push(result);
        if (options.holdAfterClass)
          await new Promise<void>((resolve) => heldAfterClass.push(resolve));
      },
    },
    voice: {
      async status() {
        return { available: options.mic === true || !!options.speak };
      },
      async draw() {
        if (options.drawFails) throw new Error("no voice could be drawn");
        return { voiceId: "voice1", gender: "female" as const };
      },
      async speak(text: string, _signal: AbortSignal, voiceId?: string) {
        if (options.speak) return options.speak(text, voiceId);
        // No clip: the sentence is spoken on the silent clock.
        throw new Error("no voice in this test");
      },
      async transcribe() {
        if (options.holdTranscribe)
          return new Promise<string>((resolve) =>
            heldTranscribes.push(resolve),
          );
        return options.heard ?? "";
      },
    } as unknown as LiveClassHost["voice"],
    ...(options.mic
      ? {
          mic: (given: MicEvents): Mic => {
            micEvents = given;
            return {
              async start() {
                micCalls.push("start");
              },
              stop() {
                micCalls.push("stop");
              },
              setMuted() {
                micCalls.push("muted");
              },
              notePartial(text: string) {
                micCalls.push(`partial:${text}`);
              },
              setPlaying() {},
              active: () => true,
            };
          },
        }
      : {}),
    listen: makeListen,
    reducedMotion: () => true,
    log: (type: string, data?: unknown) => events.push({ type, data }),
    onClose: () => {
      closes++;
    },
    onFinished: (topic: ClassroomTopic, lecture?: unknown) => {
      finished.push(topic.id);
      lectureEnds.push(lecture);
    },
    client: {
      async open(request: {
        requestId: string;
        classId: string;
        role: string;
        instructions: string;
        spoken?: string;
      }) {
        if (request.role === "opener") {
          openerOpens.push(request);
          if (options.opener === "fail") throw new LiveError("LIVE_FAILED");
          // Off: the open never answers, and the class never has an opener.
          if (options.opener !== "on") return new Promise(() => {});
          return { sessionId: `o${++openerSessions}`, ms: 5 };
        }
        if (failOpen) throw new LiveError(failOpen);
        opens.push(request);
        return { sessionId: `s${++sessions}`, ms: 5 };
      },
      turn(
        sessionId: string,
        note: string,
        opts: { onEvent(e: LiveEvent): void; signal?: AbortSignal },
      ) {
        return new Promise((resolve, reject) => {
          opts.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
          const turn: FakeTurn = {
            sessionId,
            note,
            signal: opts.signal,
            emit: (event) => opts.onEvent(event),
            say: (text, tags = []) => opts.onEvent({ type: "say", text, tags }),
            done: () =>
              resolve({
                ms: 100,
                firstSayMs: 40,
                aborted: false,
                usage: null,
                costUsd: null,
              }),
            fail: (code) => reject(new LiveError(code)),
          };
          (sessionId.startsWith("o") ? openerTurns : turns).push(turn);
        });
      },
      async abort(sessionId: string) {
        aborted.push(sessionId);
        return true;
      },
      async restart(sessionId: string, spoken: string) {
        restartsSeen.push({ sessionId, spoken });
        if (options.holdRestart)
          await new Promise<void>((resolve) => heldRestarts.push(resolve));
        return { sessionId: `s${++sessions}`, ms: 5 };
      },
      async close(sessionId: string) {
        closed.push(sessionId);
        return true;
      },
      async beat(sessionId: string) {
        beats.push(sessionId);
        const code = beatFailures.get(sessionId);
        if (code) throw new LiveError(code);
      },
    } as unknown as LiveClassHost["client"],
    mountView: (_c: HTMLElement, given: LiveViewCallbacks) => {
      callbacks = given;
      views++;
      return {
        render: (state: LiveViewState) => states.push(structuredClone(state)),
        destroy() {},
        audio: options.audio,
        stageElement: () => ({}) as HTMLElement,
        exhibitElement: () => undefined,
        overlayElement: () => ({}) as HTMLElement,
        ...(options.checkMark ? { checkMark: options.checkMark } : {}),
      };
    },
    prepare:
      options.prepare ??
      (async (input: PrepareLiveClassInput) => {
        prepares++;
        prepared.push(input);
        const n = input.lecture?.n ?? 1;
        const row = readyRecord({ key: lectureKey(KEY, n) });
        rows.set(row.key, row);
        return structuredClone(row);
      }),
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
    onPageHide: (fn: () => void) => {
      pageHideFn = fn;
      return () => {};
    },
    onVisibility: (fn: (hidden: boolean) => void) => {
      visibilityFn = fn;
      return () => {};
    },
    otherClasses: (onOpened: () => void) => {
      otherOpened = onOpened;
      return {
        announce() {
          announced++;
        },
        stop() {},
      };
    },
    ...(options.lastFailureAt
      ? { attemptRecord: () => ({ lastFailureAt: options.lastFailureAt }) }
      : {}),
    ...(options.canPrepare ? { canPrepare: options.canPrepare } : {}),
    ...(options.takeQuestion ? { takeQuestion: options.takeQuestion } : {}),
    ...(options.slideClass ? { slideClass: options.slideClass } : {}),
    ...(options.slides ? { slides: () => true } : {}),
    ...(options.makeSlide ? { makeSlide: options.makeSlide } : {}),
    objectUrl: {
      create: (blob: Blob) => `blob:${blob.size}`,
      revoke() {},
    },
    ...(options.extraHost ?? {}),
  } as unknown as LiveClassHost;

  const live = createLiveClass(host);
  return {
    live,
    advance,
    turns,
    opens,
    openerTurns,
    openerOpens,
    aborted,
    beats,
    restartsSeen,
    closed,
    states,
    events,
    afterClass,
    finished,
    micCalls,
    listenCalls,
    /** The newest listener the class made. */
    listener: () => listeners[listeners.length - 1],
    listenerCount: () => listeners.length,
    view: () => states[states.length - 1],
    callbacks: () => callbacks,
    /** The newest lecture's stored row. */
    row: () => newestRow(),
    /** Every stored row, by key. */
    rows,
    /** What each preparation was asked for. */
    prepared,
    lectureLoads,
    lectureEnds,
    closes: () => closes,
    prepares: () => prepares,
    views: () => views,
    mic: () => micEvents!,
    heldRestarts,
    heldTranscribes,
    heldAfterClass,
    heldLoads,
    /** The page is going away. */
    pageHide: () => pageHideFn?.(),
    /** The page is hidden (true) or shown again (false). */
    visibility: (hidden: boolean) => visibilityFn?.(hidden),
    /** The relay refuses this session's heartbeat with `code`. */
    failBeat: (sessionId: string, code: string) =>
      void beatFailures.set(sessionId, code),
    /** Another window of this browser opens a class. */
    otherOpened: () => otherOpened?.(),
    announced: () => announced,
    /** The topic's only stored row (none when undefined). */
    setRow: (next: LiveClassRecord | undefined) => {
      rows.clear();
      if (next) rows.set(next.key, structuredClone(next));
    },
    failOpen: (code: string | undefined) => {
      failOpen = code;
    },
    /** Moves the clock until `check` holds. */
    async until(check: () => boolean, what: string) {
      for (let i = 0; i < 600; i++) {
        if (check()) return;
        await advance(50);
      }
      assert.fail(`timed out waiting for ${what}`);
    },
  };
}

/** Opens a class and returns once the first note has been sent. Unless a
 * test says otherwise the class is already written, so nothing is said before
 * the tutor's own first words (a class still to be prepared has the tutor
 * asking the learner to wait; see the waiting line tests). */
async function started(options: Parameters<typeof setup>[0] = {}) {
  const written = options.stored || options.lectures || options.prepare;
  const s = setup(written ? options : { stored: readyRecord(), ...options });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.turns.length, 1, "the first note was sent");
  return s;
}

test("a class runs from one click to its end and hands its result on", async () => {
  const s = setup();
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.turns.length, 1, "the first note was sent");
  assert.equal(s.prepares(), 1);
  assert.equal(s.opens.length, 1);
  assert.match(s.opens[0].instructions, /How a queue works/);
  assert.match(s.opens[0].instructions, /READY/);
  // The tutor is told what the learner heard while the class was made ready.
  assert.match(
    s.turns[0].note,
    /^\[Before this class started you asked the learner to wait/,
  );
  assert.match(s.turns[0].note, /\n\[elapsed 00:00\]/);
  assert.match(s.turns[0].note, /\[not yet covered: p1, p2, p3\]/);
  assert.match(s.turns[0].note, /\[on screen: nothing\]/);
  assert.match(s.turns[0].note, /\[carry on\]$/);
  assert.equal(s.view().phase, "thinking");

  const first = "A queue hands things back in the order they came.";
  s.turns[0].say(first, [
    tag("show", { id: "x1" }, 0),
    tag("covered", { id: "p1" }, first.length),
  ]);
  const bye = "That is all for today.";
  s.turns[0].say(bye, [tag("end-class", {}, bye.length)]);
  s.turns[0].done();
  await settle();
  // The tutor's words queue behind the line still asking the learner to wait.
  await s.until(() => s.view().phase === "teaching", "the tutor to begin");
  await s.until(() => s.view().phase === "finished", "the class to finish");

  const row = s.row()!;
  assert.equal(row.state, "finished");
  assert.ok(row.finishedAt);
  assert.ok(row.startedAt);
  assert.deepEqual(row.covered, ["p1"]);
  assert.deepEqual(row.shown, ["x1"]);
  assert.deepEqual(
    row.log.map((e) => [e.role, e.text]),
    [
      ["tutor", first],
      ["tutor", bye],
    ],
  );
  assert.deepEqual(
    row.log[0].tags?.map((t) => [t.name, t.at]),
    [
      ["show", 0],
      ["covered", first.length],
    ],
  );
  // The intake reads the class once it is stored as finished.
  assert.equal(s.afterClass.length, 1);
  assert.deepEqual(s.afterClass[0], {
    title: "How a queue works",
    checks: [
      {
        prompt: "After enqueue 3, enqueue 7, dequeue: what is at the front?",
        verdict: "skipped",
        goal: "Trace enqueue and dequeue calls by hand.",
      },
      {
        prompt: "What does popleft cost on a deque?",
        verdict: "skipped",
        goal: "State the cost of each operation.",
      },
    ],
    points: [
      {
        goal: "Say what order a queue gives items back in.",
        result: "taught",
      },
    ],
    questions: [],
    // The points the class never reached, for the profile.
    notReached: [
      "Trace enqueue and dequeue calls by hand.",
      "State the cost of each operation.",
    ],
  });
  assert.deepEqual(s.finished, ["T05"]);
  // A plan that does not say otherwise is its topic's last class: the
  // finished screen offers the question, not another class.
  assert.deepEqual(s.lectureEnds, [{ n: 1, last: true }]);
  assert.equal(s.view().nextClass, undefined);
  assert.equal(s.view().canReplay, true);
  assert.equal(s.view().covered, 1);
  assert.deepEqual(s.closed, ["s1"]);
  assert.equal(s.turns.length, 1, "nothing is asked after the end");
  const types = s.events.map((e) => e.type);
  for (const type of [
    "live-opened",
    "live-ready",
    "live-first-audio",
    "live-turn",
    "live-finished",
  ])
    assert.ok(types.includes(type), type);
});

test("a learner demonstration records evidence and skips its redundant check", async () => {
  const s = await started();
  const answer =
    "A dequeue removes the item that has been waiting the longest.";
  s.callbacks().onSay(answer);
  await s.until(() => s.turns.length === 2, "the tutor's next turn");
  const bridge = "You have already explained the key idea clearly.";
  s.turns[1].say(bridge, [
    tag("covered", { id: "p2", reason: "demonstrated" }, bridge.length),
  ]);
  s.turns[1].done();
  await s.until(
    () => s.row()?.checks.c1?.verdict === "skipped",
    "the redundant check to be skipped",
  );
  assert.deepEqual(s.row()?.covered, ["p2"]);
  assert.equal(s.row()?.checks.c1?.verdict, "skipped");
  assert.equal(s.row()?.checks.c1?.answer, undefined);
  assert.ok(
    s
      .row()
      ?.log.some((entry) =>
        entry.tags?.some(
          (one) =>
            one.name === "covered" &&
            one.attrs.id === "p2" &&
            one.attrs.reason === "demonstrated",
        ),
      ),
  );
});

test("a targeted practice marker is saved and cannot repeat for the same point", async () => {
  const s = await started();
  const question = "Which item leaves the queue first?";
  s.turns[0].say(question, [
    tag("practice", { id: "p1" }, question.length),
    tag("wait", { s: "20" }, question.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the practice wait");
  assert.deepEqual(
    s.row()?.log[0].tags?.map((one) => one.name),
    ["practice", "wait"],
  );

  s.callbacks().onSay("The oldest queued item leaves first.");
  await s.until(() => s.turns.length === 2, "the learner's practice response");
  const repeat = "Which item leaves this queue first?";
  s.turns[1].say(repeat, [
    tag("practice", { id: "p1" }, repeat.length),
    tag("wait", { s: "20" }, repeat.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the repeated prompt");
  assert.equal(
    s
      .row()
      ?.log.flatMap((entry) =>
        (entry.tags ?? []).filter((one) => one.name === "practice"),
      ).length,
    1,
  );
  assert.equal(
    s
      .row()
      ?.log.some(
        (entry) =>
          entry.text === repeat &&
          entry.tags?.some((one) => one.name === "practice"),
      ),
    false,
  );
  assert.ok(
    s.events.some(
      (event) =>
        event.type === "live-tag-dropped" &&
        (event.data as { tag?: string }).tag === "practice",
    ),
    JSON.stringify(s.events),
  );
});

test("a tag acts only when the voice reaches it", async () => {
  const s = await started();
  const text = "Look at this code for a moment please.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, text.length),
    tag("covered", { id: "p1" }, text.length),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await settle();
  // Written, queued, and being said: nothing has happened yet.
  await s.advance(500);
  assert.equal(s.view().phase, "teaching");
  assert.deepEqual(s.view().shown, []);
  assert.equal(s.view().covered, 0);
  assert.ok(
    s.view().transcript.some((t) => t.role === "tutor" && t.text),
    "the tutor's words are in the conversation",
  );
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x1"],
  );
  assert.equal(s.view().covered, 1);
});

test("the next stretch is asked for while this one is still being said", async () => {
  const s = await started();
  s.turns[0].say("First we name the two ends.");
  s.turns[0].say("Then we add at the back.");
  const last = "And we take from the front.";
  s.turns[0].say(last, [tag("continue", {}, last.length)]);
  s.turns[0].done();
  await settle();
  // Two sentences still wait behind the first: too early.
  assert.equal(s.turns.length, 1);
  await s.until(() => s.turns.length === 2, "the early carry-on");
  assert.equal(s.view().phase, "teaching", "the voice has not stopped");
  assert.equal(s.live.describe()?.sentencesQueued, 1);
  assert.match(s.turns[1].note, /\[carry on\]$/);
  // The next stretch joins the queue behind what is being said.
  const more = "A deque does both in constant time.";
  s.turns[1].say(more, [tag("wait", { s: "20" }, more.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.turns.length, 2, "the spoken carry-on tag asks for nothing");
  assert.equal(s.row()!.log.length, 4);
});

test("typing while the tutor speaks stops it at the word and says what was heard", async () => {
  const s = await started();
  const one = "One two three four five six seven eight.";
  const two = "Nine ten eleven twelve.";
  s.turns[0].say(one);
  s.turns[0].say(two, [tag("continue", {}, two.length)]);
  await settle();
  await s.advance(1500);
  assert.equal(s.callbacks().onSay("Why?"), true);
  await settle();
  assert.equal(s.turns[0].signal?.aborted, true, "the reply is given up");
  assert.equal(s.turns.length, 2);
  const note = s.turns[1].note;
  const cut =
    /\[You were interrupted after saying: '(.+)'\. Not heard: '(.+)'\]/.exec(
      note,
    );
  assert.ok(cut, note);
  // Exactly the sentence, split at a word: nothing lost, nothing twice.
  assert.equal(`${cut[1]} ${cut[2]}`, `${one} ${two}`);
  assert.ok(cut[1].length > 0 && cut[1].length < one.length);
  assert.match(note, /Learner \(typed\): 'Why\?'$/);
  assert.equal(s.view().phase, "thinking");
  // The record keeps the cut, and what was said, in the order it happened.
  await s.advance(1000);
  const log = s.row()!.log;
  assert.deepEqual(
    log.map((e) => e.role),
    ["tutor", "learner"],
  );
  assert.equal(log[0].text, one);
  assert.equal(log[0].text.slice(0, log[0].cut).trim(), cut[1]);
  assert.equal(log[1].text, "Why?");
  assert.equal(log[1].typed, true);
  assert.equal(s.view().transcript[0].cut, true);
});

test("a check is opened, answered and judged", async () => {
  const s = await started();
  const ask = "What is at the front now?";
  s.turns[0].say(ask, [
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "check", "the check to open");
  assert.equal(s.view().check?.id, "c1");
  assert.equal(s.view().check?.kind, "short");
  assert.equal(s.callbacks().onAnswer("c2", "a"), false, "not the open check");
  assert.equal(s.callbacks().onAnswer("c1", " Seven "), true);
  await settle();
  assert.match(
    s.turns[1].note,
    /Learner \(answer to check c1, typed\): 'Seven'$/,
  );
  const good = "Seven it is.";
  s.turns[1].say(good, [
    tag("verdict", { check: "c1", value: "right" }, good.length),
    tag("wait", { s: "20" }, good.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.view().check?.verdict, "right");
  const saved = s.row()!.checks.c1;
  assert.equal(saved.verdict, "right");
  assert.equal(saved.answer, "Seven");
  assert.equal(s.live.describe()?.checksAnswered, 1);
});

test("a tag that cannot be acted on is dropped and reported once", async () => {
  const s = await started();
  const text = "Here is the picture.";
  s.turns[0].say(text, [
    tag("show", { id: "x9" }, 0),
    tag("wait", { s: "20" }, text.length),
  ]);
  s.turns[0].emit({ type: "unknown", raw: "<zap/>" });
  // A sentence that writes code as symbols is not said; its wait survives.
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(s.view().shown, []);
  s.callbacks().onSay("ok");
  await settle();
  const problems = s.turns[1].note
    .split("\n")
    .filter((line) => line.startsWith("[problem with your last reply"));
  assert.equal(problems.length, 2);
  assert.ok(problems.some((line) => line.includes("x9")));
  assert.ok(problems.some((line) => line.includes("zap")));
  s.turns[1].say("Fine.", [tag("wait", { s: "20" }, 5)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  s.callbacks().onSay("go on");
  await settle();
  assert.doesNotMatch(s.turns[2].note, /problem with your last reply/);
});

test("a tutor wait on a question never times out", async () => {
  const s = await started();
  const text = "Are you with me?";
  s.turns[0].say(text, [tag("wait", { s: "5" }, text.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  // Past the wait, past three times the wait, and far beyond.
  for (const ms of [5100, 10_000, 105_000, 600_000]) {
    await s.advance(ms);
    assert.equal(s.turns.length, 1, "the tutor was not called");
    assert.equal(s.view().phase, "listening");
    assert.equal(s.live.describe()?.paused, undefined);
  }
  assert.ok(!s.events.some((e) => e.type === "live-silence"));
  // The learner comes back after all that and the tutor hears them.
  assert.equal(s.callbacks().onSay("Sorry, I am back"), true);
  await settle();
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /Learner \(typed\): 'Sorry, I am back'$/);
  assert.doesNotMatch(s.turns[1].note, /learner silent/);
});

test("a long tutor wait ends with Resume, and the class goes on", async () => {
  const s = await started();
  await waitAfter(s, 0, "Are you with me?", "5");
  await s.advance(200_000);
  assert.equal(s.turns.length, 1);
  s.callbacks().onPause();
  await settle();
  assert.equal(s.view().phase, "paused");
  s.callbacks().onResume();
  await settle();
  assert.equal(s.view().phase, "listening");
  await s.advance(200_000);
  assert.equal(s.turns.length, 1);
  s.callbacks().onSay("now I answer");
  await settle();
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /Learner \(typed\): 'now I answer'$/);
});

test("three unanswered Stop waits pause the class and stop spending", async () => {
  const s = await started();
  for (let i = 0; i < 2; i++) {
    const text = "Are you with me?";
    s.turns[i].say(text, [tag("wait", { s: "5" }, text.length)]);
    s.turns[i].done();
    await s.until(() => s.view().phase === "listening", `wait ${i + 1}`);
    s.callbacks().onInterrupt?.();
    await s.advance(45_100);
    assert.equal(s.turns.length, i + 2);
    assert.match(s.turns[i + 1].note, /\[learner silent 45s\]/);
  }
  const text = "Take your time.";
  s.turns[2].say(text, [tag("wait", { s: "5" }, text.length)]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "wait 3");
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.view().phase, "paused");
  assert.equal(s.view().error, LIVE_PAUSED_SILENT);
  assert.equal(s.live.describe()?.paused, "silence");
  // Nothing more is asked however long the pause lasts.
  await s.advance(120_000);
  assert.equal(s.turns.length, 3);
  assert.equal(s.view().phase, "paused");
  // Anything typed carries on.
  assert.equal(s.callbacks().onSay("I am back"), true);
  await settle();
  assert.equal(s.turns.length, 4);
  assert.match(s.turns[3].note, /Learner \(typed\): 'I am back'$/);
  assert.equal(s.view().phase, "thinking");
});

test("a reply that never hands back is not an endless monologue", async () => {
  const s = await started();
  for (let i = 0; i < 2; i++) {
    s.turns[i].say("And another thing.");
    s.turns[i].done();
    await s.until(() => s.turns.length === i + 2, `carry-on ${i + 1}`);
    assert.match(s.turns[i + 1].note, /\[carry on\]$/);
  }
  s.turns[2].say("And one more.");
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the forced wait");
  assert.equal(s.turns.length, 3);
});

test("a failed session is restarted once with what was said, then shown as failed", async () => {
  const s = await started();
  const text = "We start with the front.";
  s.turns[0].say(text, [tag("wait", { s: "20" }, text.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("go on");
  await settle();
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(s.restartsSeen.length, 1);
  assert.equal(s.restartsSeen[0].sessionId, "s1");
  assert.equal(
    s.restartsSeen[0].spoken,
    `Tutor: '${text}'\nLearner (typed): 'go on'`,
  );
  // The same note goes to the new session.
  assert.equal(s.turns.length, 3);
  assert.equal(s.turns[2].sessionId, "s2");
  assert.equal(s.turns[2].note, s.turns[1].note);
  assert.equal(s.view().phase, "thinking");
  s.turns[2].fail("WARM_SESSION_EXITED");
  await settle();
  assert.equal(s.view().phase, "failed");
  assert.equal(s.restartsSeen.length, 1, "no second restart");
  assert.equal(s.live.describe()?.lastErrorCode, "WARM_SESSION_EXITED");
  // Retry reconnects from the record.
  s.callbacks().onRetry();
  await settle();
  assert.equal(s.opens.length, 2);
  // A new session reads what was said as part of its one handshake.
  assert.equal(s.restartsSeen.length, 1, "Retry makes no restart call");
  assert.equal(s.opens[1].spoken, s.restartsSeen[0].spoken);
  assert.equal(s.turns.length, 4);
  assert.match(s.turns[3].note, /\[carry on\]$/);
});

test("a turn that stays silent past 25 s is not left on screen as thinking", async () => {
  const s = await started();
  await s.advance(26_000);
  // The stalled turn is given up and the session restarted with the note.
  assert.equal(s.turns[0].signal?.aborted, true);
  assert.equal(s.turns.length, 2);
  assert.equal(s.turns[1].note, s.turns[0].note);
  await s.advance(26_000);
  assert.equal(s.view().phase, "failed");
});

test("a class opened somewhere else ends this one without a retry", async () => {
  const s = await started();
  assert.equal(s.announced(), 1, "this class told the other windows of itself");
  // Another window of this browser opens a class: the relay keeps only that.
  s.otherOpened();
  s.turns[0].fail("LIVE_NO_SESSION");
  await settle();
  assert.equal(s.view().phase, "replaced");
  await s.advance(120_000);
  assert.equal(s.turns.length, 1);
  assert.equal(s.opens.length, 1);
  assert.equal(s.restartsSeen.length, 0);
  assert.deepEqual(s.closed, [], "the newer class owns the relay now");
});

test("the relay going away pauses the class with a way to try again", async () => {
  const s = await started();
  s.turns[0].fail("LIVE_UNREACHABLE");
  await settle();
  assert.equal(s.view().phase, "paused");
  assert.equal(s.live.describe()?.paused, "relay");
  s.callbacks().onResume();
  await settle();
  assert.equal(s.turns.length, 2);
  assert.equal(s.turns[1].note, s.turns[0].note);
});

test("cancel while the class is being prepared goes back", async () => {
  let signal: AbortSignal | undefined;
  const s = setup({
    prepare: (input) =>
      new Promise((_resolve, reject) => {
        signal = input.signal;
        input.signal?.addEventListener("abort", () =>
          reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
        );
      }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "preparing");
  assert.ok(s.view().waiting, "the tutor is asking the learner to wait");
  s.callbacks().onCancel();
  // The tutor stops at once, before the preparation has ended.
  assert.equal(s.view().waiting, undefined);
  await settle();
  assert.equal(signal?.aborted, true);
  assert.equal(s.closes(), 1);
  assert.equal(s.live.isOpen(), false);
  assert.equal(s.opens.length, 0);
});

test("an unfinished class is picked up where it stopped", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      covered: ["p1"],
      shown: ["x1"],
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "A queue is a line.",
          tags: [{ name: "show", attrs: { id: "x1" }, at: 0 }],
        },
        { t: 9000, role: "learner", text: "Like at a shop?" },
        {
          t: 12_000,
          role: "tutor",
          text: "Exactly like at a shop today.",
          cut: 12,
        },
      ],
    }),
  });
  assert.equal(s.prepares(), 0, "nothing is prepared again");
  assert.equal(s.opens.length, 1);
  // The tutor reads what was actually said: the cut line only as far as heard.
  assert.equal(
    s.opens[0].spoken,
    "Tutor: 'A queue is a line.'\nLearner: 'Like at a shop?'\nTutor: 'Exactly like'",
  );
  assert.equal(s.restartsSeen.length, 0, "one handshake, no restart");
  assert.equal(s.turns[0].sessionId, "s1");
  assert.match(s.turns[0].note, /^\[elapsed 00:12\]/);
  assert.match(s.turns[0].note, /\[not yet covered: p2, p3\]/);
  assert.match(s.turns[0].note, /\[on screen: x1\]/);
  assert.match(s.turns[0].note, /\[carry on\]$/);
  assert.deepEqual(
    s.view().transcript.map((t) => t.role),
    ["tutor", "learner", "tutor"],
  );
  assert.equal(s.view().covered, 1);
});

test("a finished class opens as its recording and fires the same shows", async () => {
  const s = setup({
    stored: readyRecord({
      state: "finished",
      finishedAt: "2026-12-09T10:20:00.000Z",
      covered: ["p1"],
      shown: [],
      checks: { c1: { verdict: "right", answer: "Seven", at: 30_000 } },
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "Here is a queue.",
          tags: [{ name: "show", attrs: { id: "x1" }, at: 16 }],
        },
        { t: 8000, role: "learner", text: "I see." },
        {
          t: 10_000,
          role: "tutor",
          text: "And here are the costs.",
          tags: [
            { name: "hide", attrs: { id: "x1" }, at: 0 },
            { name: "show", attrs: { id: "x2" }, at: 4 },
            { name: "covered", attrs: { id: "p1" }, at: 23 },
          ],
        },
      ],
    }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "teaching");
  assert.ok(s.view().replay?.playing);
  assert.equal(s.view().replay?.length, 10_000);
  assert.deepEqual(s.view().shown, [], "the show waits for the voice");
  const seen: string[] = [];
  const from = s.states.length;
  await s.until(() => s.view().phase === "finished", "the recording to end");
  for (const state of s.states.slice(from)) {
    const ids = state.shown.map((x) => x.id).join("+");
    if (seen[seen.length - 1] !== ids) seen.push(ids);
  }
  // x1 with the first line; the second hides it and then shows x2; the
  // finished screen goes back to how the class ended.
  assert.deepEqual(seen, ["", "x1", "", "x2", ""]);
  assert.ok(
    s.states.some(
      (state) =>
        state.replay && state.transcript.some((t) => t.text === "I see."),
    ),
  );
  // No tutor, no new record, and the stored class is untouched.
  assert.equal(s.opens.length, 0);
  assert.equal(s.turns.length, 0);
  assert.equal(s.row()!.log.length, 3);
  assert.deepEqual(s.row()!.covered, ["p1"]);
  assert.equal(s.afterClass.length, 0);

  // Watching again and jumping to a later line puts the screen as it was.
  s.callbacks().onReplay();
  await settle();
  s.callbacks().onSeek(8500);
  await settle();
  assert.equal(s.view().replay?.position, 8000);
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x1"],
  );
  assert.deepEqual(
    s.view().transcript.map((t) => t.text),
    ["Here is a queue.", "I see."],
  );
  s.callbacks().onPause();
  assert.equal(s.view().replay?.playing, false);
});

test("a noise that stopped the tutor lets it pick up again", async () => {
  const s = await started({ mic: true, heard: "" });
  assert.ok(s.micCalls.includes("start"));
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  s.mic().onSpeechStart();
  await settle();
  assert.equal(s.view().mic.hearing, true);
  assert.equal(s.turns[0].signal?.aborted, true);
  assert.equal(
    s.turns.length,
    1,
    "nothing is asked while they may be speaking",
  );
  // The transcription comes back empty.
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.turns.length, 2);
  // Still an interruption line, now in its noise form: the tutor is told
  // the learner said nothing.
  assert.match(s.turns[1].note, /\[A noise cut you off after: '/);
  assert.match(s.turns[1].note, /\[carry on\]$/);
  assert.doesNotMatch(s.turns[1].note, /Learner/);
  // Muting lets the microphone go; typing still works.
  s.callbacks().onToggleMic();
  assert.ok(s.micCalls.includes("muted"));
  assert.equal(s.view().mic.muted, true);
  assert.equal(s.callbacks().onSay("typed while muted"), true);
  s.callbacks().onToggleMic();
});

test("what was said never reaches the diagnostics or the report's numbers", async () => {
  const s = await started();
  const spoken = "Zebras queue politely at the watering hole.";
  s.turns[0].say(spoken, [
    tag("show", { id: "x7" }, 0),
    tag("wait", { s: "20" }, spoken.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("Marmalade is my secret word");
  await settle();
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  s.turns[2].fail("WARM_TURN_IDLE");
  await settle();
  s.live.close();
  const all = JSON.stringify(s.events);
  for (const word of ["Zebras", "watering", "Marmalade", "secret"])
    assert.ok(!all.includes(word), word);
  for (const event of s.events)
    assert.match(event.type, /^live-/, "every entry is the live class's own");
  assert.equal(s.closes(), 1);
});

// ---------------------------------------------------------------------------
// Review fixes: the class loop
// ---------------------------------------------------------------------------

/** Says one line that ends in a wait and returns once the class waits. */
async function waitAfter(
  s: Awaited<ReturnType<typeof started>>,
  at: number,
  text = "We start with the front.",
  seconds = "20",
) {
  s.turns[at].say(text, [tag("wait", { s: seconds }, text.length)]);
  s.turns[at].done();
  await s.until(
    () => s.view().phase === "listening" || s.view().phase === "check",
    "the wait",
  );
}

/** Opens check `id` with turn `at` and returns once it waits for an answer. */
async function askCheck(
  s: Awaited<ReturnType<typeof started>>,
  at: number,
  id = "c1",
  seconds = "60",
) {
  const ask = "What is at the front now?";
  s.turns[at].say(ask, [
    tag("check", { id }, 0),
    tag("wait", { s: seconds }, ask.length),
  ]);
  s.turns[at].done();
  await s.until(
    () => s.view().phase === "check" && s.view().check?.id === id,
    `check ${id} to open`,
  );
}

const problemsOf = (note: string) =>
  note
    .split("\n")
    .filter((line) => line.startsWith("[problem with your last reply"));

test("nothing is sent to a session that is being restarted; what the learner did meanwhile goes first", async () => {
  const s = await started({ holdRestart: true });
  await waitAfter(s, 0);
  s.callbacks().onSay("go on");
  await settle();
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(s.restartsSeen.length, 1);
  assert.equal(s.turns.length, 2);
  // The restart takes a while, and the learner, seeing nothing, types.
  assert.equal(s.callbacks().onSay("hello?"), true);
  await settle();
  assert.equal(s.turns.length, 2, "no turn goes to a restarting session");
  assert.equal(s.restartsSeen.length, 1, "and no second restart is asked for");
  assert.equal(s.view().phase, "thinking");
  // A slow restart is not taken for a stall.
  await s.advance(40_000);
  assert.equal(s.view().phase, "thinking");
  assert.equal(s.turns.length, 2);
  s.heldRestarts[0]();
  await settle();
  // One turn, to the new session, with what they typed last.
  assert.equal(s.turns.length, 3);
  assert.equal(s.turns[2].sessionId, "s2");
  assert.match(s.turns[2].note, /Learner \(typed\): 'hello\?'$/);
  assert.equal(s.restartsSeen.length, 1);
  assert.equal(s.view().phase, "thinking");
  await waitAfter(s, 2, "Hello, I am here.");
  assert.equal(s.turns.length, 3);
});

test("a turn the relay calls busy is sent again shortly, not answered with a restart", async () => {
  const s = await started();
  s.turns[0].fail("LIVE_BUSY");
  await settle();
  assert.equal(s.restartsSeen.length, 0);
  assert.equal(s.turns.length, 1);
  assert.equal(s.view().phase, "thinking");
  await s.advance(LIVE_BUSY_RETRY_MS + 50);
  assert.equal(s.turns.length, 2);
  assert.equal(s.turns[1].note, s.turns[0].note);
  assert.equal(s.turns[1].sessionId, "s1");
  s.turns[1].fail("LIVE_BUSY");
  await settle();
  await s.advance(LIVE_BUSY_RETRY_MS + 50);
  assert.equal(s.turns.length, 3);
  assert.equal(s.restartsSeen.length, 0);
  // Still busy after two tries: now the session is taken as stuck.
  s.turns[2].fail("LIVE_BUSY");
  await settle();
  assert.equal(s.restartsSeen.length, 1);
});

test("words still being recognised when a class is left never hold up the next one", async () => {
  const s = await started({ mic: true, holdTranscribe: true });
  await waitAfter(s, 0);
  s.mic().onSpeechStart();
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.heldTranscribes.length, 1, "the recognition is out");
  // The learner closes the class and opens it again before it comes back.
  s.live.close();
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.turns.length, 2);
  // The reopened class acts on its first reply's ending.
  await waitAfter(s, 1, "Welcome back to the queue.");
  assert.equal(s.view().phase, "listening");
  // The late words belong to the class that was closed.
  s.heldTranscribes[0]("too late");
  await settle();
  assert.equal(s.turns.length, 2);
  await s.advance(20_100);
  await s.advance(100_000);
  assert.equal(s.turns.length, 2, "the wait never runs out into a note");
  assert.equal(s.view().phase, "listening");
  s.callbacks().onSay("here now");
  await settle();
  assert.equal(s.turns.length, 3);
  assert.match(s.turns[2].note, /Learner \(typed\): 'here now'$/);
});

test("a recognition that never comes back does not leave the class hanging", async () => {
  const s = await started({ mic: true, holdTranscribe: true });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  s.mic().onSpeechStart();
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.turns.length, 1);
  // However long it is waited for, nothing moves until that limit.
  await s.advance(60_000);
  assert.equal(s.turns.length, 1);
  // Past the longest a recognition can take, the tutor picks up again.
  await s.advance(6000);
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /\[carry on\]$/);
  assert.ok(s.events.some((e) => e.type === "live-transcribe-lost"));
  assert.notEqual(s.view().phase, "failed");
});

test("an early carry-on note describes the class as the reply being said leaves it", async () => {
  const s = await started();
  s.turns[0].say("First we name the two ends.");
  s.turns[0].say("Then we add at the back.");
  const last = "And we take from the front.";
  s.turns[0].say(last, [
    tag("show", { id: "x1" }, 0),
    tag("covered", { id: "p1" }, last.length),
    tag("continue", {}, last.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.turns.length === 2, "the early carry-on");
  // The voice has not reached the last sentence: nothing has happened yet.
  assert.deepEqual(s.view().shown, []);
  assert.equal(s.view().covered, 0);
  // But the tutor is told what its own tags will have done by then.
  const note = s.turns[1].note;
  assert.match(note, /\[not yet covered: p2, p3\]/);
  assert.match(note, /\[on screen: x1\]/);
  assert.match(note, /\[parts of x1: /);
  await waitAfter(s, 1, "A deque does both in constant time.");
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x1"],
  );
  assert.equal(s.view().covered, 1);
  // The parts of x1 are listed once, not again when it really appears.
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[2].note, /\[parts of x1/);
  assert.match(s.turns[2].note, /\[on screen: x1\]/);
});

test("sounds that keep stopping the tutor do not buy turn after turn", async () => {
  const s = await started({ mic: true, heard: "" });
  const text = "One two three four five six seven eight nine ten.";
  for (let round = 0; round < 3; round++) {
    s.turns[round].say(text, [tag("continue", {}, text.length)]);
    await settle();
    await s.advance(1500);
    s.mic().onSpeechStart();
    s.mic().onUtterance(new Blob(["x"]));
    await settle();
    if (round < 2) assert.equal(s.turns.length, round + 2);
  }
  // The third noise in a row: the class waits instead of asking again.
  assert.equal(s.turns.length, 3);
  assert.equal(s.view().phase, "listening");
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-forced-wait" &&
        (e.data as { after: string }).after === "noise",
    ),
  );
  // From there the class waits for the learner for as long as it takes.
  await s.advance(20_100);
  await s.advance(100_000);
  assert.equal(s.turns.length, 3);
  assert.equal(s.view().phase, "listening");
  s.callbacks().onSay("sorry about the noise");
  await settle();
  assert.equal(s.turns.length, 4);
  assert.match(s.turns[3].note, /Learner \(typed\): 'sorry about the noise'$/);
});

test("a learner who is typing is not counted as silent", async () => {
  const s = await started();
  await waitAfter(s, 0, "What do you think happens next?", "5");
  await s.advance(4000);
  s.callbacks().onTyping?.();
  await s.advance(4000);
  // Eight seconds into a five-second wait, still typing: nothing was sent.
  assert.equal(s.turns.length, 1);
  assert.equal(s.view().phase, "listening");
  assert.ok(!s.events.some((e) => e.type === "live-silence"));
  // They stop typing and send nothing: the tutor still waits.
  await s.advance(1200);
  await s.advance(60_000);
  assert.equal(s.turns.length, 1);
  assert.equal(s.view().phase, "listening");
});

test("typing a long time holds a tutor wait and never ends it", async () => {
  const s = await started();
  await waitAfter(s, 0, "What do you think happens next?", "5");
  for (let i = 0; i < 100; i++) {
    await s.advance(4000);
    s.callbacks().onTyping?.();
  }
  assert.equal(s.turns.length, 1, "no note however long they type");
  assert.ok(!s.events.some((e) => e.type === "live-silence"));
  s.callbacks().onSay("my answer");
  await settle();
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /Learner \(typed\): 'my answer'$/);
});

test("typing holds a Stop wait only so long", async () => {
  const s = await started();
  await waitAfter(s, 0, "What do you think happens next?", "5");
  s.callbacks().onInterrupt?.();
  for (let i = 0; i < 200 && s.turns.length === 1; i++) {
    await s.advance(4000);
    s.callbacks().onTyping?.();
  }
  assert.equal(s.turns.length, 2, "the wait ended while they were typing");
  assert.match(s.turns[1].note, /\[learner silent 45s\]/);
});

test("a session the relay lost is opened again from what was said", async () => {
  const s = await started();
  await waitAfter(s, 0);
  s.callbacks().onSay("go on");
  await settle();
  // The bridge was started again: it has never heard of this session, and
  // no other window has opened a class.
  s.turns[1].fail("LIVE_NO_SESSION");
  await settle();
  assert.equal(s.opens.length, 2);
  assert.equal(s.restartsSeen.length, 0, "the new session reads the class");
  assert.match(s.opens[1].spoken ?? "", /Learner \(typed\): 'go on'/);
  assert.equal(s.turns.length, 3);
  assert.equal(s.turns[2].note, s.turns[1].note);
  assert.equal(s.view().phase, "thinking");
  assert.equal(s.announced(), 2);
  // Lost again at once: something else holds the relay. No tug of war.
  s.turns[2].fail("LIVE_NO_SESSION");
  await settle();
  assert.equal(s.view().phase, "replaced");
  assert.equal(s.opens.length, 2);
});

test("a spoken answer is kept with its verdict, a check open at the end is skipped, and only questions are handed on", async () => {
  const s = await started();
  await waitAfter(s, 0, "Hello.");
  s.callbacks().onSay("Why is it called a queue?");
  await settle();
  await askCheck(s, 1);
  s.callbacks().onSay("Seven I think");
  await settle();
  assert.match(s.turns[2].note, /\[open check: c1\]/);
  const no = "Not quite.";
  s.turns[2].say(no, [
    tag("verdict", { check: "c1", value: "wrong" }, no.length),
  ]);
  const ask = "And what does that cost?";
  s.turns[2].say(ask, [
    tag("check", { id: "c2" }, 0),
    tag("wait", { s: "5" }, ask.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().check?.id === "c2", "the second check");
  // The tutor's own wait never runs out; Stop's does.
  await s.advance(60_000);
  assert.equal(s.turns.length, 3);
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.turns.length, 4);
  assert.match(s.turns[3].note, /\[open check: c2\]/);
  assert.match(s.turns[3].note, /\[every check has been asked\]/);
  const bye = "That is all for today.";
  s.turns[3].say(bye, [tag("end-class", {}, bye.length)]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "finished", "the end");
  const checks = s.row()!.checks;
  assert.equal(checks.c1.verdict, "wrong");
  assert.equal(checks.c1.answer, "Seven I think");
  assert.equal(checks.c2.verdict, "skipped");
  assert.deepEqual(
    (s.afterClass[0] as { questions: string[] }).questions,
    ["Why is it called a queue?"],
    "an answer to a check is not one of the learner's questions",
  );
});

test("the learner's questions are chosen for what they ask, not for coming first", () => {
  assert.deepEqual(
    learnerQuestions([
      "okay",
      "four",
      "the second one",
      "yes",
      "uh, a list?",
      "right",
      "why does the slice copy instead of sharing the list?",
    ]),
    ["uh, a list?", "why does the slice copy instead of sharing the list?"],
  );
  // More questions than fit: the latest are kept, in the order asked.
  const many = Array.from({ length: 9 }, (_, i) => `What about case ${i}?`);
  assert.deepEqual(learnerQuestions(many), many.slice(3));
  // Room left over goes to the longest other lines, never to one-word replies.
  assert.deepEqual(
    learnerQuestions([
      "ok",
      "I never understood the amortised argument",
      "How so?",
    ]),
    ["I never understood the amortised argument", "How so?"],
  );
  assert.deepEqual(learnerQuestions(["yes", " ", "no"]), []);
});

test("a paused voice says nothing more when the learner takes the floor", async () => {
  const heardBy = async (pauseFirst: boolean) => {
    const s = await started();
    const text = "One two three four five six seven eight nine ten.";
    s.turns[0].say(text, [tag("continue", {}, text.length)]);
    await settle();
    await s.advance(1500);
    if (pauseFirst) {
      s.callbacks().onPause();
      await s.advance(3000);
    }
    assert.equal(s.callbacks().onSay("Why?"), true);
    await settle();
    await s.advance(1000);
    const cut = /interrupted after saying: '(.+?)'\. Not heard/.exec(
      s.turns[1].note,
    );
    assert.ok(cut, s.turns[1].note);
    return { heard: cut[1], log: s.row()!.log[0] };
  };
  const running = await heardBy(false);
  const paused = await heardBy(true);
  // Running, the voice finishes its word; paused, it had already stopped.
  assert.equal(running.heard, `${paused.heard} four`);
  assert.equal(paused.heard, "One two three");
  assert.equal(
    paused.log.text.slice(0, paused.log.cut).trim(),
    "One two three",
    "and the record keeps the same cut",
  );
});

// ---------------------------------------------------------------------------
// Review fixes: checks
// ---------------------------------------------------------------------------

test("a verdict on a sentence that was not spoken still closes the check before the answer is said", async () => {
  const s = await started();
  await askCheck(s, 0);
  assert.equal(s.callbacks().onAnswer("c1", "Three"), true);
  await settle();
  const slip = "Not quite, s.pop() takes the last item.";
  s.turns[1].say(slip, [
    tag("show", { id: "x2" }, 0),
    tag("verdict", { check: "c1", value: "wrong" }, slip.length),
  ]);
  const key = "The right answer is seven.";
  s.turns[1].say(key, [tag("wait", { s: "20" }, key.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  // By the time the answer was spoken, the check had its verdict.
  const speaking = s.states.find((state) =>
    state.transcript.some((t) => t.role === "tutor" && t.text === key),
  );
  assert.ok(speaking);
  assert.equal(speaking.check?.verdict, "wrong");
  assert.equal(s.row()!.checks.c1.verdict, "wrong");
  assert.equal(s.row()!.checks.c1.answer, "Three");
  assert.ok(!s.view().transcript.some((t) => t.text.includes("pop")));
  assert.deepEqual(s.view().shown, [], "the show went with its sentence");
  // The tutor is told which tag did not happen.
  s.callbacks().onSay("ok");
  await settle();
  const problems = problemsOf(s.turns[2].note);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /wrote code as symbols/);
  assert.match(problems[0], /did not happen: <show id="x2"\/>/);
  assert.doesNotMatch(problems[0], /verdict/);
});

/** The fixture with a code exhibit (x3) on its last point. */
function recordWithLaterExhibit() {
  const plan = planFixture();
  plan.exhibits.push({
    id: "x3",
    block: { kind: "code", language: "python", code: "q.popleft()" },
  });
  plan.points[2].exhibits.push("x3");
  return readyRecord({ plan: normalizeClassPlan(plan).plan });
}

test("a check with no answer gets no verdict, hides later exhibits, and is left for good", async () => {
  const s = await started({ stored: recordWithLaterExhibit() });
  await askCheck(s, 0, "c1", "5");
  await s.advance(60_000);
  assert.equal(s.turns.length, 1, "the check wait does not run out");
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /\[open check: c1\]/);
  assert.match(s.turns[1].note, /\[checks not yet asked: c2\]/);
  // The tutor gives the answer away and judges an answer it never got.
  const text = "No worries, look at this.";
  s.turns[1].say(text, [
    tag("show", { id: "x3" }, 0),
    tag("verdict", { check: "c1", value: "wrong" }, text.length),
    tag("wait", { s: "5" }, text.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "check", "the second wait");
  await s.advance(60_000);
  assert.equal(s.turns.length, 2, "the second wait does not run out");
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.turns.length, 3);
  assert.deepEqual(s.view().shown, [], "a later point's exhibit stays away");
  assert.equal(s.row()!.checks.c1, undefined, "nothing was judged");
  assert.equal(s.view().check?.id, "c1");
  assert.equal(s.view().check?.verdict, undefined);
  const problems = problemsOf(s.turns[2].note);
  assert.equal(problems.length, 2);
  assert.ok(problems.some((p) => /x3 belongs to a later point/.test(p)));
  assert.ok(problems.some((p) => /has not answered check c1 yet/.test(p)));
  // It leaves the check properly.
  const leave = "We will leave that one there.";
  s.turns[2].say(leave, [
    tag("verdict", { check: "c1", value: "skipped" }, leave.length),
    tag("wait", { s: "20" }, leave.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the check to close");
  assert.equal(s.view().check, undefined, "the answer box is gone");
  assert.equal(s.row()!.checks.c1.verdict, "skipped");
  assert.equal(s.callbacks().onAnswer("c1", "Seven"), false);
  // Now the later exhibit may be shown, but the check cannot come back.
  s.callbacks().onSay("go on");
  await settle();
  assert.doesNotMatch(s.turns[3].note, /open check/);
  assert.match(s.turns[3].note, /\[checks not yet asked: c2\]/);
  const again = "Here it is, so what is at the front?";
  s.turns[3].say(again, [
    tag("show", { id: "x3" }, 0),
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "20" }, again.length),
  ]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x3"],
  );
  assert.equal(s.view().check, undefined);
  s.callbacks().onSay("seven");
  await settle();
  assert.match(
    problemsOf(s.turns[4].note).join("\n"),
    /check c1 already has its verdict or was left/,
  );
  assert.equal(s.row()!.checks.c1.verdict, "skipped");
});

test("teaching on past an open check closes it without a verdict", async () => {
  const s = await started();
  await askCheck(s, 0, "c1", "5");
  await s.advance(60_000);
  assert.equal(s.turns.length, 1, "the check wait does not run out");
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.turns.length, 2);
  const on = "Then let us look at what each step costs.";
  s.turns[1].say(on, [
    tag("covered", { id: "p3" }, on.length),
    tag("wait", { s: "20" }, on.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().check, undefined);
  assert.equal(s.row()!.checks.c1.verdict, "skipped");
  s.callbacks().onSay("seven");
  await settle();
  assert.match(
    problemsOf(s.turns[2].note).join("\n"),
    /check c1 was still open when you marked a later point covered/,
  );
  // The late answer is not judged.
  const late = "Yes, seven.";
  s.turns[2].say(late, [
    tag("verdict", { check: "c1", value: "right" }, late.length),
    tag("wait", { s: "20" }, late.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.row()!.checks.c1.verdict, "skipped");
});

test("a check that has its verdict is never asked or judged again", async () => {
  const s = await started();
  await askCheck(s, 0);
  s.callbacks().onAnswer("c1", "Three");
  await settle();
  const no = "Not quite, it is seven.";
  s.turns[1].say(no, [
    tag("verdict", { check: "c1", value: "wrong" }, no.length),
    tag("wait", { s: "20" }, no.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  // Later (say, after its session was started again) the tutor asks it anew.
  s.callbacks().onSay("go on");
  await settle();
  assert.doesNotMatch(s.turns[2].note, /open check/);
  assert.match(s.turns[2].note, /\[checks not yet asked: c2\]/);
  await askCheckRefused(s, 2);
  s.callbacks().onSay("Seven");
  await settle();
  const yes = "That is right.";
  s.turns[3].say(yes, [
    tag("verdict", { check: "c1", value: "right" }, yes.length),
    tag("wait", { s: "20" }, yes.length),
  ]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.row()!.checks.c1.verdict, "wrong", "the first verdict stands");
  assert.equal(s.row()!.checks.c1.answer, "Three");
});

/** The tutor writes `<check id="c1"/>` for a judged check: no panel opens. */
async function askCheckRefused(
  s: Awaited<ReturnType<typeof started>>,
  at: number,
) {
  const ask = "So what is at the front now?";
  s.turns[at].say(ask, [
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "20" }, ask.length),
  ]);
  s.turns[at].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().check, undefined, "no check was opened");
}

test("a class picked up again still has its open check, and the verdict lands", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      log: [
        { t: 1000, role: "tutor", text: "A queue is a line." },
        { t: 5000, role: "learner", text: "Why a line?" },
        {
          t: 9000,
          role: "tutor",
          text: "What is at the front now?",
          tags: [{ name: "check", attrs: { id: "c1" }, at: 0 }],
        },
        { t: 15_000, role: "learner", text: "Seven" },
      ],
    }),
  });
  // The answer box is back and the tutor is told where the class stands.
  assert.equal(s.view().check?.id, "c1");
  assert.match(s.turns[0].note, /\[open check: c1\]/);
  assert.match(s.turns[0].note, /\[checks not yet asked: c2\]/);
  const yes = "Yes, that is it.";
  s.turns[0].say(yes, [
    tag("verdict", { check: "c1", value: "right" }, yes.length),
    tag("wait", { s: "20" }, yes.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.view().check?.verdict, "right");
  assert.deepEqual(
    { ...s.row()!.checks.c1, at: 0 },
    { verdict: "right", answer: "Seven", at: 0 },
  );
  // Their answer to the check is not handed on as a question; what they
  // asked before it is.
  const bye = "That is all.";
  s.callbacks().onSay("thanks");
  await settle();
  s.turns[1].say(bye, [tag("end-class", {}, bye.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "finished", "the end");
  assert.deepEqual((s.afterClass[0] as { questions: string[] }).questions, [
    "Why a line?",
  ]);
});

// ---------------------------------------------------------------------------
// Review fixes: preparing, replacing and the slide class
// ---------------------------------------------------------------------------

test("one class is prepared at a time", async () => {
  const runs: { signal?: AbortSignal; stop(): void }[] = [];
  const s = setup({
    prepare: (input) =>
      new Promise((_resolve, reject) => {
        runs.push({
          signal: input.signal,
          stop: () =>
            reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
        });
      }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(runs.length, 1);
  // "Regenerate class" while one is being written asks for nothing.
  void s.live.newClass();
  await settle();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].signal?.aborted, false);
  // Closed and opened again: the first run is stopped, and the second waits
  // until it has put the store back before it reads it.
  s.live.close();
  void s.live.open(TOPIC);
  await settle();
  assert.equal(runs[0].signal?.aborted, true);
  assert.equal(runs.length, 1, "the second run has not started");
  runs[0].stop();
  await settle();
  assert.equal(runs.length, 2);
  assert.equal(s.view().phase, "preparing");
});

const FINISHED = () =>
  readyRecord({
    state: "finished",
    finishedAt: "2026-12-09T10:20:00.000Z",
    covered: ["p1"],
    log: [{ t: 1000, role: "tutor", text: "Here is a queue." }],
  });

test("a finished class still opens as its recording when no new class can be written", async () => {
  // The learner failed the topic's question after the class, and opens the
  // class to watch it again while Claude is not connected.
  const s = setup({
    stored: FINISHED(),
    lastFailureAt: "2026-12-10T09:00:00.000Z",
    canPrepare: () => false,
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepares(), 0);
  assert.ok(s.view().replay, "the recording plays");
  assert.equal(s.row()!.state, "finished", "and the stored class is untouched");
  // With Claude connected the same open writes a new class.
  const able = setup({
    stored: FINISHED(),
    lastFailureAt: "2026-12-10T09:00:00.000Z",
  });
  void able.live.open(TOPIC);
  await settle();
  assert.equal(able.prepares(), 1);
});

test("the path's re-teach goes to the slide class when no live class can be written", async () => {
  const sent: unknown[] = [];
  const s = setup({
    stored: FINISHED(),
    canPrepare: () => false,
    slideClass: (topic, ask) => void sent.push([topic.id, ask]),
  });
  const failedAt = Date.parse("2026-12-10T09:00:00.000Z");
  void s.live.open(TOPIC, { failedAt, rating: 2 });
  await settle();
  assert.deepEqual(sent, [["T05", { rating: 2, failedAt }]]);
  assert.equal(s.live.isOpen(), false);
  assert.equal(s.closes(), 0, "the classroom stays up for the slide class");
  assert.equal(s.prepares(), 0);
  assert.equal(s.row()!.state, "finished");
});

test("a class that cannot be prepared or joined offers the slide class", async () => {
  const sent: string[] = [];
  const s = setup({
    prepare: async () => {
      throw new LivePrepareError("The class could not be written.");
    },
    slideClass: (topic) => void sent.push(topic.id),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "failed");
  assert.equal(s.view().slides, true);
  s.callbacks().onSlides?.();
  assert.deepEqual(sent, ["T05"]);
  assert.equal(s.live.isOpen(), false);
  assert.equal(s.closes(), 0);

  // The same when the tutor cannot join a class that was prepared.
  const joined = setup({ slideClass: () => {} });
  joined.failOpen("WARM_START_FAILED");
  void joined.live.open(TOPIC);
  await settle();
  assert.equal(joined.view().phase, "failed");
  assert.equal(joined.view().slides, true);

  // Without a slide class to go to, nothing is offered; and a class that had
  // begun is never swapped for slides.
  const none = setup({
    prepare: async () => {
      throw new LivePrepareError("The class could not be written.");
    },
  });
  void none.live.open(TOPIC);
  await settle();
  assert.equal(none.view().slides, undefined);
  const begun = await started({ slideClass: () => {} });
  await waitAfter(begun, 0);
  begun.callbacks().onSay("go on");
  await settle();
  begun.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  begun.turns[2].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(begun.view().phase, "failed");
  assert.equal(begun.view().slides, undefined);
});

test("cancelling a class that was to replace a slide class goes back to it", async () => {
  let back = 0;
  const s = setup({
    prepare: (input) =>
      new Promise((_resolve, reject) => {
        input.signal?.addEventListener("abort", () =>
          reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
        );
      }),
  });
  void s.live.open(TOPIC, { fresh: true, onCancelled: () => void back++ });
  await settle();
  s.callbacks().onCancel();
  await settle();
  assert.equal(back, 1);
  assert.equal(s.closes(), 0, "the classroom is not closed under it");
  assert.equal(s.live.isOpen(), false);
});

test("a class a half-done replacement left behind is put back when the topic is opened", async () => {
  const old = FINISHED();
  const s = setup({
    stored: {
      ...readyRecord({
        state: "preparing",
        requestId: "half",
        plan: undefined,
      }),
      replaces: old,
    },
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepares(), 0, "nothing is written again");
  assert.deepEqual(s.row(), old);
  assert.ok(s.view().replay, "the class they had opens as its recording");
  assert.ok(s.events.some((e) => e.type === "live-class-put-back"));
});

// --- drawing on the slides --------------------------------------------------

const board = (ops: unknown[], at: number): ReplyTag => ({
  name: "board",
  attrs: {},
  at,
  body: JSON.stringify({ ops }),
});
const BOX_A = {
  op: "add",
  elements: [
    { id: "a", type: "rect", x: 100, y: 100, w: 160, h: 80, label: "A" },
  ],
};
const problemsIn = (note: string) =>
  note
    .split("\n")
    .filter((line) => line.startsWith("[problem with your last reply"));

test("the tutor is briefed to draw, and the class keeps its drawing hand", async () => {
  const s = await started();
  assert.ok(s.opens[0].instructions.includes("\nDRAWING\n"));
  assert.doesNotMatch(s.opens[0].instructions, /NOT YET AVAILABLE/);
  // No voice in this test: the hand is drawn from the class's key, once.
  assert.deepEqual(s.row()!.hand, { seed: KEY });
  await waitAfter(s, 0, "Here we go.");
  assert.equal(s.view().hand, KEY);

  // A class that already has a hand keeps it.
  const kept = await started({
    stored: readyRecord({ hand: { seed: "an-older-hand" } }),
  });
  assert.deepEqual(kept.row()!.hand, { seed: "an-older-hand" });
});

test("a mark is made when the voice reaches it, and is kept on the record", async () => {
  const s = await started();
  const text = "Look at this line of the code right here.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "circle", on: "x1.L2", id: "m1" }, 12),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await settle();
  // Being said, but the voice has not reached the words the mark goes with.
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x1"],
  );
  assert.equal(s.view().marks, undefined);
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(s.view().marks, [
    {
      key: "k1",
      id: "m1",
      kind: "circle",
      targets: [{ exhibit: "x1", part: "L2" }],
      color: "accent",
    },
  ]);
  assert.deepEqual(
    s.row()!.log[0].tags?.map((t) => [t.name, t.at]),
    [
      ["show", 0],
      ["mark", 12],
      ["wait", text.length],
    ],
  );
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-mark" &&
        JSON.stringify(e.data) ===
          JSON.stringify({ turn: 1, kind: "circle", targets: 1 }),
    ),
  );
  // The tutor is told how many marks are up, and can clear them.
  s.callbacks().onSay("ok");
  await settle();
  assert.match(s.turns[1].note, /\[marks on screen: 1\]/);
  assert.deepEqual(problemsIn(s.turns[1].note), []);
  const next = "Now the next line.";
  s.turns[1].say(next, [
    tag("mark", { clear: "m1" }, 0),
    tag("mark", { kind: "underline", quote: "q.popleft()", in: "x1" }, 4),
    tag("wait", { s: "30" }, next.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  assert.deepEqual(
    s.view().marks?.map((m) => [m.key, m.kind]),
    [["k2", "underline"]],
  );
  // Hiding the exhibit takes its marks with it.
  s.callbacks().onSay("ok");
  await settle();
  s.turns[2].say("Done with that.", [
    tag("hide", { id: "x1" }, 0),
    tag("wait", { s: "30" }, 15),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the third wait");
  assert.equal(s.view().marks, undefined);
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[3].note, /marks on screen/);
});

test("a mark on words the learner never heard is never made", async () => {
  const s = await started();
  const one = "One two three four five six seven eight.";
  const two = "Nine ten eleven twelve.";
  s.turns[0].say(one, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "box", on: "x1.L1" }, one.length),
  ]);
  s.turns[0].say(two, [
    tag("mark", { kind: "circle", on: "x1.L2" }, 0),
    tag("continue", {}, two.length),
  ]);
  await settle();
  await s.advance(1500);
  // The learner takes the floor part way through the first sentence.
  assert.equal(s.callbacks().onSay("Why?"), true);
  await settle();
  await s.advance(1000);
  assert.equal(s.view().marks, undefined);
  assert.deepEqual(
    s.row()!.log[0].tags?.map((t) => t.name),
    ["show"],
  );
  assert.doesNotMatch(s.turns[1].note, /marks on screen/);
  assert.ok(!s.events.some((e) => e.type === "live-mark"));
});

test("a mark whose sentence was dropped is not made", async () => {
  const s = await started();
  // Code written as symbols is not said, so nothing it carried is drawn
  // except what must not be lost (a wait).
  const shown = "Here is the code.";
  s.turns[0].say(shown, [tag("show", { id: "x1" }, 0)]);
  s.turns[0].say("Then q.size() === 0 holds.", [
    tag("mark", { kind: "circle", on: "x1.L2" }, 0),
    tag("wait", { s: "30" }, 5),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().marks, undefined);
  assert.ok(!s.row()!.log.some((e) => e.tags?.some((t) => t.name === "mark")));
});

test("a mark the page cannot find is dropped, reported once and not recorded", async () => {
  const lost: MarkCheck = {
    missing: [{ exhibit: "x1", quote: "popright" }],
    ambiguous: [],
  };
  let find: MarkCheck = lost;
  const s = await started({ checkMark: () => find });
  const text = "Look at this call.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "underline", quote: "popright", in: "x1" }, 5),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().marks, undefined);
  assert.deepEqual(
    s.row()!.log[0].tags?.map((t) => t.name),
    ["show", "wait"],
  );
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-tag-dropped" &&
        (e.data as { why?: string }).why === "not-found",
    ),
  );
  s.callbacks().onSay("ok");
  await settle();
  const problems = problemsIn(s.turns[1].note);
  assert.equal(problems.length, 1);
  assert.match(
    problems[0],
    /was dropped: the words "popright" are not on x1 as written/,
  );

  // Words that are in several places do not say which is meant: the mark is
  // not drawn on the first of them, and the tutor is told.
  find = {
    missing: [],
    ambiguous: [{ target: { exhibit: "x1", quote: "q" }, count: 5 }],
  };
  const again = "This one.";
  s.turns[1].say(again, [
    tag("mark", { kind: "underline", quote: "q", in: "x1", id: "m1" }, 0),
    tag("wait", { s: "30" }, again.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  assert.equal(s.view().marks, undefined);
  assert.deepEqual(
    s.row()!.log[2].tags?.map((t) => t.name),
    ["wait"],
  );
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-tag-dropped" &&
        (e.data as { why?: string }).why === "ambiguous",
    ),
  );
  s.callbacks().onSay("ok");
  await settle();
  const told = problemsIn(s.turns[2].note);
  assert.equal(told.length, 1);
  assert.match(told[0], /was dropped: "q" is in 5 places on x1/);
  assert.doesNotMatch(s.turns[2].note, /marks on screen/);

  // Everything it points at is there, and it still cannot be drawn (an
  // arrow from a line to itself): dropped the same way, never counted.
  find = {
    missing: [],
    ambiguous: [],
    undrawable: "from and to are the same place",
  };
  const third = "Follow this arrow.";
  s.turns[2].say(third, [
    tag("mark", { kind: "arrow", from: "x1.L1", to: "x1.L1", id: "m2" }, 0),
    tag("wait", { s: "30" }, third.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the third wait");
  assert.equal(s.view().marks, undefined);
  assert.deepEqual(
    s.row()!.log[4].tags?.map((t) => t.name),
    ["wait"],
  );
  s.callbacks().onSay("ok");
  await settle();
  const why = problemsIn(s.turns[3].note);
  assert.equal(why.length, 1);
  assert.match(
    why[0],
    /was dropped: it could not be drawn \(from and to are the same place\)/,
  );
  // The next mark is the first the class made: nothing was counted.
  find = { missing: [], ambiguous: [] };
  const fourth = "This line, then.";
  s.turns[3].say(fourth, [
    tag("mark", { kind: "circle", on: "x1.L1" }, 0),
    tag("wait", { s: "30" }, fourth.length),
  ]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "listening", "the fourth wait");
  assert.deepEqual(
    s.view().marks?.map((m) => m.key),
    ["k1"],
  );
});

test("a mark that names no such part is dropped and reported once", async () => {
  const s = await started();
  const text = "Look at this line.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "circle", on: "x1.L9" }, 5),
    tag("mark", { kind: "squiggle", on: "x1.L1" }, 5),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().marks, undefined);
  s.callbacks().onSay("ok");
  await settle();
  const problems = problemsIn(s.turns[1].note);
  assert.equal(problems.length, 2);
  assert.ok(problems.some((p) => p.includes("x1.L9 is not a part of x1")));
  assert.ok(problems.some((p) => p.includes("kind must be one of")));
  await waitAfter(s, 1, "Fine.");
  s.callbacks().onSay("go on");
  await settle();
  assert.deepEqual(problemsIn(s.turns[2].note), []);
});

test("the scratch board is made by its first change and changed by the next", async () => {
  const s = await started();
  const text = "Let me sketch two boxes.";
  s.turns[0].say(text, [
    board([BOX_A], 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  const scratch = s.view().shown.find((x) => x.id === "scratch");
  assert.ok(scratch, "the board is on the stage");
  assert.equal(scratch.title, "Scratch board");
  const block = scratch.block as unknown as {
    kind: string;
    change: { ops: { op: string }[] };
  };
  assert.equal(block.kind, "board");
  assert.deepEqual(
    block.change.ops.map((op) => op.op),
    ["add"],
  );
  // What is kept is the change as the board accepted it.
  const kept = s.row()!.log[0].tags?.find((t) => t.name === "board");
  assert.ok(kept?.body);
  assert.equal(JSON.parse(kept.body).ops[0].elements[0].id, "a");
  assert.ok(
    s.events.some(
      (e) => e.type === "live-board" && (e.data as { ops: number }).ops === 1,
    ),
  );

  s.callbacks().onSay("ok");
  await settle();
  assert.match(s.turns[1].note, /\[on screen: nothing; scratch board: yes\]/);
  // A second change, a mark on an element, and an op the board refuses.
  const more = "And a second one beside it.";
  s.turns[1].say(more, [
    board(
      [
        {
          op: "add",
          elements: [
            {
              id: "b",
              type: "rect",
              x: 400,
              y: 100,
              w: 160,
              h: 80,
              label: "B",
            },
          ],
        },
      ],
      1,
    ),
    tag("mark", { kind: "circle", on: "scratch.b" }, 4),
    // The refused change comes first: a board accepted after it means no
    // automatic redraw is owed (see the redraw tests below).
    board([{ op: "add", elements: [{ id: "c", type: "blob" }] }], 0),
    tag("wait", { s: "30" }, more.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  const after = s.view().shown.find((x) => x.id === "scratch")!
    .block as unknown as { change: { ops: unknown[] } };
  assert.equal(after.change.ops.length, 2, "the refused change added nothing");
  assert.deepEqual(s.view().marks?.[0].targets, [
    { exhibit: "scratch", part: "b" },
  ]);
  assert.equal(
    s.row()!.log[2].tags?.filter((t) => t.name === "board").length,
    1,
  );
  s.callbacks().onSay("ok");
  await settle();
  const problems = problemsIn(s.turns[2].note);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /<board> was dropped: the board refused it/);
  // Removing the marked element takes its mark; hiding the board ends it.
  const gone = "That is enough of that.";
  s.turns[2].say(gone, [
    board([{ op: "remove", ids: ["b"] }], 0),
    tag("wait", { s: "30" }, gone.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the third wait");
  assert.equal(s.view().marks, undefined);
  s.callbacks().onSay("ok");
  await settle();
  assert.deepEqual(problemsIn(s.turns[3].note), []);
  s.turns[3].say("Away it goes.", [
    tag("hide", { id: "scratch" }, 0),
    tag("wait", { s: "30" }, 13),
  ]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "listening", "the fourth wait");
  assert.ok(!s.view().shown.some((x) => x.id === "scratch"));
  s.callbacks().onSay("ok");
  await settle();
  assert.match(s.turns[4].note, /\[on screen: nothing\]/);
});

test("while a check is open nothing is marked, written or drawn", async () => {
  const s = await started();
  // Fixture: x2 is shown and pointed at one reply earlier (check gates).
  const pre = "Here is the queue.";
  s.turns[0].say(pre, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "box", on: "x2.r1c1", id: "p0" }, 5),
    tag("mark", { clear: "p0" }, 6),
    tag("wait", { s: "60" }, pre.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  // c1 belongs to p2, whose exhibit is x2; x1 is an earlier point's.
  const ask = "What is at the front now?";
  s.turns[1].say(ask, [
    tag("show", { id: "x1" }, 0),
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "box", on: "x1.L2", id: "m0" }, 0),
    tag("check", { id: "c1" }, 0),
    tag("mark", { kind: "circle", on: "x2.r1c2" }, 5),
    // The answer could be pointed at on an earlier exhibit just as well,
    // written as a label, or drawn on the scratch board.
    tag("mark", { kind: "circle", on: "x1.L1" }, 5),
    tag("mark", { kind: "label", text: "seven", on: "x1" }, 5),
    board([BOX_A], 5),
    // Taking a mark down gives nothing away.
    tag("mark", { clear: "m0" }, 6),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "check", "the check to open");
  assert.equal(s.view().marks, undefined);
  assert.ok(!s.view().shown.some((x) => x.id === "scratch"));
  assert.deepEqual(
    s
      .row()!
      .log.filter((e) => e.role === "tutor")[1]
      .tags?.map((t) => t.name),
    ["show", "show", "mark", "check", "mark", "wait"],
  );
  assert.equal(s.callbacks().onAnswer("c1", "Seven"), true);
  await settle();
  const problems = problemsIn(s.turns[2].note);
  assert.equal(problems.length, 4);
  assert.match(problems[0], /check c1 is open and x2 belongs to the point/);
  assert.match(
    problems[1],
    /on="x1.L1".* was dropped: check c1 is open, and until its verdict nothing is marked or written on screen/,
  );
  assert.match(problems[2], /kind="label".* was dropped: check c1 is open/);
  assert.match(
    problems[3],
    /<board> was dropped: check c1 is open, and until its verdict nothing is drawn on the scratch board/,
  );
  // With the verdict given, the same mark is made.
  const good = "Seven it is.";
  s.turns[2].say(good, [
    tag("verdict", { check: "c1", value: "right" }, 0),
    tag("mark", { kind: "circle", on: "x2.r1c2" }, 5),
    tag("wait", { s: "20" }, good.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.view().marks?.length, 1);
});

test("a session started again is told the parts, the scratch board and its marks' names", async () => {
  const s = await started();
  const text = "Here is the code, and a sketch of it.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    board([BOX_A], 0),
    tag("mark", { kind: "circle", on: "x1.L2", id: "m1" }, 5),
    tag("mark", { kind: "box", on: "x1.L1" }, 5),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("go on");
  await settle();
  // The note that first shows x1 lists its parts; the board's elements are
  // the tutor's own and are not repeated to the session that made them.
  assert.match(s.turns[1].note, /\[parts of x1: x1\.L1 \(/);
  assert.doesNotMatch(s.turns[1].note, /parts of scratch/);
  assert.match(s.turns[1].note, /\[marks on screen: 2\]/);
  const text2 = "So far so good.";
  s.turns[1].say(text2, [tag("wait", { s: "30" }, text2.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  s.callbacks().onSay("and then?");
  await settle();
  // Told once: an ordinary note does not list them again.
  assert.doesNotMatch(s.turns[2].note, /parts of/);
  // The session dies. The new one is built from the plan and the spoken
  // words: it has never seen a parts list.
  s.turns[2].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(s.restartsSeen.length, 1);
  assert.doesNotMatch(s.restartsSeen[0].spoken, /x1\.L1|scratch\.a|m1/);
  const again = s.turns[3].note;
  assert.equal(s.turns[3].sessionId, "s2");
  assert.match(again, /\[parts of x1: x1\.L1 \(.*x1\.L2 \(/);
  assert.match(again, /\[parts of scratch: scratch\.a \(/);
  assert.match(again, /\[marks on screen: 2; the ones you named: m1\]/);
  assert.equal(again.match(/marks on screen/g)?.length, 1);
  // The rest of the note is the one that failed, the learner's line last.
  assert.match(again, /Learner \(typed\): 'and then\?'$/);
  assert.ok(
    again.indexOf("[parts of x1:") < again.indexOf("Learner (typed)"),
    "the lists stand with the class's other lines",
  );
  for (const line of s.turns[2].note.split("\n"))
    if (!/^\[marks on screen/.test(line)) assert.ok(again.includes(line), line);
  // Once: the note after it is an ordinary one.
  const text3 = "Then this.";
  s.turns[3].say(text3, [tag("wait", { s: "30" }, text3.length)]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "listening", "the third wait");
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[4].note, /parts of|the ones you named/);
});

test("a class picked up again tells the new session what is on screen", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      shown: ["x1"],
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "A queue is a line.",
          tags: [
            { name: "show", attrs: { id: "x1" }, at: 0 },
            {
              name: "mark",
              attrs: { kind: "circle", on: "x1.L1", id: "front" },
              at: 2,
            },
            {
              name: "board",
              attrs: {},
              at: 6,
              body: JSON.stringify({ ops: [BOX_A] }),
            },
          ],
        },
      ],
    }),
  });
  assert.equal(s.restartsSeen.length, 0);
  assert.match(s.opens[0].spoken ?? "", /A queue is a line\./);
  const note = s.turns[0].note;
  assert.match(note, /\[on screen: x1; scratch board: yes\]/);
  assert.match(note, /\[parts of x1: x1\.L1 \(/);
  assert.match(note, /\[parts of scratch: scratch\.a \(/);
  assert.match(note, /\[marks on screen: 1; the ones you named: front\]/);
  assert.match(note, /\[carry on\]$/);
  // A class that had not begun has nothing to tell again.
  const fresh = await started();
  assert.equal(fresh.restartsSeen.length, 0);
  assert.equal(fresh.opens[0].spoken, undefined);
  assert.doesNotMatch(fresh.turns[0].note, /parts of/);
});

test("an early carry-on note counts the marks the reply being said will leave", async () => {
  const s = await started();
  s.turns[0].say("First we name the two ends.");
  s.turns[0].say("Then we add at the back.");
  const last = "And we take from the front.";
  s.turns[0].say(last, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "box", on: "x1.L3" }, 4),
    board([BOX_A], 8),
    tag("continue", {}, last.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.turns.length === 2, "the early carry-on");
  assert.equal(s.view().marks, undefined, "nothing is drawn yet");
  const note = s.turns[1].note;
  assert.match(note, /\[on screen: x1; scratch board: yes\]/);
  assert.match(note, /\[marks on screen: 1\]/);
  // The parts are named in full, the way a mark names them.
  assert.match(note, /\[parts of x1: .*x1\.L3/);
});

test("a class picked up again has its marks and its scratch board, already drawn", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      shown: ["x1"],
      hand: { seed: "hand-one" },
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "A queue is a line.",
          tags: [
            { name: "show", attrs: { id: "x1" }, at: 0 },
            { name: "show", attrs: { id: "x2" }, at: 0 },
            { name: "mark", attrs: { kind: "circle", on: "x1.L1" }, at: 2 },
            { name: "mark", attrs: { kind: "box", on: "x2.r1c1" }, at: 2 },
            {
              name: "mark",
              attrs: { kind: "box", on: "x1.L2", id: "m" },
              at: 4,
            },
            {
              name: "board",
              attrs: {},
              at: 6,
              body: JSON.stringify({ ops: [BOX_A] }),
            },
          ],
        },
        {
          t: 5000,
          role: "tutor",
          text: "Now look here instead.",
          cut: 8,
          tags: [
            { name: "mark", attrs: { clear: "m" }, at: 0 },
            { name: "hide", attrs: { id: "x2" }, at: 4 },
            // Past where the learner stopped hearing: never happened.
            { name: "mark", attrs: { clear: "all" }, at: 20 },
          ],
        },
      ],
    }),
  });
  assert.deepEqual(
    s.view().marks?.map((m) => [m.key, m.targets[0].part, m.settled]),
    [["k1", "L1", true]],
  );
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["x1", "scratch"],
  );
  assert.equal(s.view().hand, "hand-one");
  assert.match(s.turns[0].note, /\[on screen: x1; scratch board: yes\]/);
  assert.match(s.turns[0].note, /\[marks on screen: 1\]/);
  // The next mark is numbered on from the ones the class already made.
  const text = "And this line.";
  s.turns[0].say(text, [
    tag("mark", { kind: "circle", on: "scratch.a" }, 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(
    s.view().marks?.map((m) => m.key),
    ["k1", "k4"],
  );
});

test("a recording draws the same marks again, and jumping in it shows them drawn", async () => {
  const s = setup({
    stored: readyRecord({
      state: "finished",
      startedAt: "2026-12-09T10:01:00.000Z",
      finishedAt: "2026-12-09T10:09:00.000Z",
      covered: ["p1"],
      shown: [],
      hand: { seed: "hand-one" },
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "Here is a queue.",
          tags: [
            { name: "show", attrs: { id: "x1" }, at: 0 },
            { name: "mark", attrs: { kind: "circle", on: "x1.L2" }, at: 8 },
          ],
        },
        { t: 8000, role: "learner", text: "I see." },
        {
          t: 10_000,
          role: "tutor",
          text: "And a sketch of it.",
          tags: [
            { name: "mark", attrs: { kind: "box", on: "x1.L1" }, at: 0 },
            {
              name: "board",
              attrs: {},
              at: 4,
              body: JSON.stringify({ ops: [BOX_A] }),
            },
            { name: "mark", attrs: { clear: "all" }, at: 19 },
          ],
        },
      ],
    }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.ok(s.view().replay?.playing);
  assert.equal(s.view().hand, "hand-one");
  assert.equal(s.view().marks, undefined, "the mark waits for the voice");
  const seen: string[] = [];
  const from = s.states.length;
  await s.until(() => s.view().phase === "finished", "the recording to end");
  for (const state of s.states.slice(from)) {
    const marks = (state.marks ?? [])
      .map((m) => `${m.key}${m.settled ? "*" : ""}`)
      .join("+");
    if (seen[seen.length - 1] !== marks) seen.push(marks);
  }
  // Drawn as they were (the same keys, so the same strokes), not settled.
  assert.deepEqual(seen, ["", "k1", "k1+k2", ""]);
  assert.ok(
    s.states
      .slice(from)
      .some((state) => state.shown.some((x) => x.id === "scratch")),
  );
  assert.equal(s.turns.length, 0);
  assert.equal(s.row()!.log.length, 3);

  // Jumping to the second line: the first mark is there, whole.
  s.callbacks().onReplay();
  await settle();
  s.callbacks().onSeek(8500);
  await settle();
  assert.deepEqual(
    s.view().marks?.map((m) => [m.key, m.settled]),
    [["k1", true]],
  );
  assert.ok(!s.view().shown.some((x) => x.id === "scratch"));
});

test("a mark whose target left the stage is forgotten without being redrawn", async () => {
  const s = await started();
  const text = "Look at this line.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    tag("mark", { kind: "circle", on: "x1.L2" }, 5),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().marks?.length, 1);
  s.callbacks().onMarkGone?.("k1");
  s.callbacks().onSay("ok");
  await settle();
  assert.equal(s.view().marks, undefined);
  assert.doesNotMatch(s.turns[1].note, /marks on screen/);
});

test("the parts lists of large exhibits never push a note past what the relay takes", async () => {
  // Two tables of about sixty parts each, with long cells: either list
  // alone is about 5,000 bytes of note.
  const big = planFixture();
  const table = (name: string) => ({
    kind: "table",
    columns: ["Operation", "What it does", "Cost", "When", "Note"],
    rows: Array.from({ length: 10 }, (_, r) => [
      `${name} step ${r + 1} of the worked example in full`,
      `takes the oldest waiting item off the front of the line, number ${r + 1}`,
      `constant time whatever the length of the line is, in case ${r + 1}`,
      `whenever the line is not empty at that moment, in case ${r + 1}`,
      `the rest of the line keeps the order it had, in case ${r + 1}`,
    ]),
  });
  big.exhibits[0].block = table("first");
  big.exhibits[1].block = table("second");
  const { plan } = normalizeClassPlan(big);
  assert.ok(plan, "the large plan is a valid one");
  const s = await started({
    stored: readyRecord({ plan, startedAt: "2026-12-09T10:01:00.000Z" }),
  });
  const text = "Here are both listings side by side.";
  s.turns[0].say(text, [
    tag("show", { id: "x1" }, 0),
    tag("show", { id: "x2" }, 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  // The learner sends as long a message as they can.
  s.callbacks().onSay("why ".repeat(500));
  await settle();
  const note = s.turns[1].note;
  const bytes = Buffer.byteLength(note);
  assert.ok(bytes < LIVE_ROUTE_LIMITS.noteBytes, `${bytes} bytes`);
  // The first exhibit is listed in full, the second by how it is named.
  assert.match(note, /\[parts of x1: x1\.c1 \(column Operation\).*x1\.r9c5 \(/);
  assert.match(
    note,
    /\[parts of x2: 65 parts, named like x2\.c1 to x2\.r10c5\]/,
  );
  // Its parts can still be pointed at.
  const next = "This line of the second one.";
  s.turns[1].say(next, [
    tag("mark", { kind: "circle", on: "x2.r7c2" }, 0),
    tag("wait", { s: "30" }, next.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  assert.equal(s.view().marks?.length, 1);
  // Started again, everything on screen is listed again, still inside the
  // limit.
  s.callbacks().onSay("why ".repeat(500));
  await settle();
  s.turns[2].fail("WARM_TURN_IDLE");
  await settle();
  const again = s.turns[3].note;
  assert.match(again, /\[parts of x1: /);
  assert.match(again, /\[parts of x2: /);
  assert.ok(Buffer.byteLength(again) < LIVE_ROUTE_LIMITS.noteBytes);
});

// ---------------------------------------------------------------------------
// Streaming recognition: the live listener between the mic and the class
// ---------------------------------------------------------------------------

/** The learner says one thing: speech starts, a piece of audio, speech ends. */
function speak(s: Awaited<ReturnType<typeof started>>) {
  s.mic().onSpeechStart();
  s.mic().onAudioChunk!(new Int16Array(3));
  s.mic().onUtterance(new Blob(["x"]));
}

const LISTEN_INFO = { utterance: 1, via: "stream" } as const;

test("a streamed final is handled exactly like the batch text was", async () => {
  const batch = await started({ mic: true, heard: "What is a queue?" });
  await waitAfter(batch, 0);
  speak(batch);
  await settle();

  const streamed = await started({ mic: true, streamed: true });
  await waitAfter(streamed, 0);
  speak(streamed);
  await settle();
  assert.equal(streamed.turns.length, 1, "nothing is asked before the final");
  streamed.listener().listener.onFinal?.("  What is a queue?  ", LISTEN_INFO);
  await settle();

  assert.equal(batch.turns.length, 2);
  assert.equal(streamed.turns.length, 2);
  assert.match(streamed.turns[1].note, /Learner: 'What is a queue\?'$/);
  assert.equal(streamed.turns[1].note, batch.turns[1].note);
  assert.deepEqual(streamed.view().transcript, batch.view().transcript);
  assert.deepEqual(
    streamed.view().transcript.filter((t) => t.role === "learner"),
    [{ role: "learner", text: "What is a queue?" }],
  );
  assert.equal(streamed.row()!.log.at(-1)?.text, "What is a queue?");
  // The class made the listener with the batch call to fall back on.
  assert.equal(typeof streamed.listener().options.transcribe, "function");
  assert.equal(streamed.listener().options.classId.length > 0, true);
  assert.notEqual(
    streamed.listener().options.requestId,
    streamed.listener().options.classId,
  );
});

test("the mic's events reach the listener in order, and the first note waits for the final", async () => {
  const s = await started({ mic: true, streamed: true });
  assert.deepEqual(s.listenCalls, ["open"]);
  speak(s);
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "begin", "push:3", "end"]);
  assert.equal(s.view().mic.hearing, false);
});

test("an empty streamed final is a sound that was not words", async () => {
  const s = await started({ mic: true, streamed: true });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  speak(s);
  await settle();
  assert.equal(s.turns.length, 1);
  s.listener().listener.onFinal?.("   ", LISTEN_INFO);
  await settle();
  assert.equal(s.turns.length, 2);
  assert.match(s.turns[1].note, /\[carry on\]$/);
  assert.doesNotMatch(s.turns[1].note, /Learner/);
});

test("a partial shows as the line being heard and clears when the final arrives", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  const { listener } = s.listener();
  assert.equal(s.view().hearing, undefined);
  s.mic().onSpeechStart();
  listener.onPartial?.("what is a qu", { utterance: 1 });
  assert.equal(s.view().hearing, "what is a qu");
  listener.onPartial?.("what is a queue", { utterance: 1 });
  assert.equal(s.view().hearing, "what is a queue");
  // The same text feeds the shortened end-of-speech wait.
  assert.ok(s.micCalls.includes("partial:what is a qu"));
  assert.ok(s.micCalls.includes("partial:what is a queue"));
  // Speech has ended and the final is awaited: the line stays.
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.view().hearing, "what is a queue");
  listener.onFinal?.("What is a queue?", LISTEN_INFO);
  await settle();
  assert.equal(s.view().hearing, undefined);
  assert.equal(s.states.at(-1)?.hearing, undefined);
  assert.equal(s.turns.length, 2);
});

test("a partial with nobody speaking is not shown", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  s.listener().listener.onPartial?.("ghost words", { utterance: 1 });
  await settle();
  assert.equal(s.view().hearing, undefined);
});

test("a short sound cancels the utterance and clears the partial", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  s.mic().onSpeechStart();
  s.mic().onAudioChunk!(new Int16Array(4));
  s.listener().listener.onPartial?.("hm", { utterance: 1 });
  assert.equal(s.view().hearing, "hm");
  s.mic().onShort();
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "begin", "push:4", "cancel"]);
  assert.equal(s.view().hearing, undefined);
  assert.equal(s.view().mic.hearing, false);
});

test("muting closes the listener and releases the mic; unmuting opens again", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  assert.deepEqual(s.listenCalls, ["open"]);
  assert.deepEqual(s.micCalls, ["start"]);
  s.mic().onSpeechStart();
  s.listener().listener.onPartial?.("half a sent", { utterance: 1 });
  assert.equal(s.view().hearing, "half a sent");

  s.callbacks().onToggleMic();
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "begin", "close"]);
  assert.deepEqual(s.micCalls, [
    "start",
    "partial:",
    "partial:half a sent",
    "muted",
    "stop",
  ]);
  assert.equal(s.view().mic.muted, true);
  assert.equal(s.view().hearing, undefined, "mute clears the line");

  // Nothing said while muted is passed on, and a final from the dropped
  // utterance is not acted on.
  s.mic().onSpeechStart();
  s.mic().onAudioChunk!(new Int16Array(2));
  assert.deepEqual(s.listenCalls, ["open", "begin", "close"]);
  s.listener().listener.onFinal?.("from before the mute", LISTEN_INFO);
  await settle();
  assert.equal(s.turns.length, 1);

  s.callbacks().onToggleMic();
  await settle();
  assert.equal(s.listenerCount(), 1, "the class has one listener");
  assert.deepEqual(s.listenCalls, ["open", "begin", "close", "open"]);
  assert.deepEqual(s.micCalls.slice(-1), ["start"]);
  assert.equal(s.view().mic.muted, false);
});

test("closing the class closes the listener", async () => {
  const s = await started({ mic: true, streamed: true });
  assert.deepEqual(s.listenCalls, ["open"]);
  s.live.close();
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "close"]);
  assert.ok(s.micCalls.includes("stop"));
});

test("a finished class closes the listener", async () => {
  const s = await started({ mic: true, streamed: true });
  const bye = "That is all for today.";
  s.turns[0].say(bye, [tag("end-class", {}, bye.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "finished", "the end");
  assert.equal(s.listenCalls.at(-1), "close");
  assert.equal(s.listenCalls.filter((c) => c === "open").length, 1);
});

test("pausing lets the mic and the listener go, and resuming brings them back", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  s.callbacks().onPause();
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "close"]);
  s.callbacks().onResume();
  await settle();
  assert.deepEqual(s.listenCalls, ["open", "close", "open"]);
});

test("with the voice off nothing is opened", async () => {
  const s = await started({ mic: false });
  s.live.close();
  await settle();
  assert.equal(s.listenerCount(), 0);
  assert.deepEqual(s.listenCalls, []);
  assert.deepEqual(s.micCalls, []);
});

test("a final that arrives after listening started over is ignored", async () => {
  const s = await started({ mic: true, streamed: true });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  speak(s);
  await settle();
  assert.equal(s.turns.length, 1);
  // The words never come: past the limit the class goes on as after a noise
  // and the listener is told to drop what it holds.
  await s.advance(65_100);
  assert.equal(s.listenCalls.at(-2), "close");
  assert.equal(s.listenCalls.at(-1), "open");
  const asked = s.turns.length;
  assert.ok(asked >= 2, "the class picked up again");
  const lines = s.view().transcript.length;
  s.listener().listener.onFinal?.("far too late", LISTEN_INFO);
  await settle();
  assert.equal(s.turns.length, asked);
  assert.equal(s.view().transcript.length, lines);
  assert.ok(
    s.turns.every((t) => !t.note.includes("far too late")),
    "the late words were never sent",
  );
});

test("a final from a class that was closed does not reach the one opened after it", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  speak(s);
  await settle();
  const old = s.listener().listener;
  s.live.close();
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.listenerCount(), 2, "each class has its own listener");
  await waitAfter(s, 1, "Welcome back to the queue.");
  const asked = s.turns.length;
  old.onFinal?.("too late", LISTEN_INFO);
  await settle();
  assert.equal(s.turns.length, asked);
});

test("an error from the listener is logged by its code and nothing else", async () => {
  const s = await started({ mic: true, streamed: true });
  s.listener().listener.onError?.({ code: "LISTEN_OPEN_FAILED" });
  const logged = s.events.filter((e) => e.type === "live-listen-error");
  assert.deepEqual(logged, [
    { type: "live-listen-error", data: { code: "LISTEN_OPEN_FAILED" } },
  ]);
});

// ---------------------------------------------------------------------------
// One-handshake resume, LIVE_REPLACED and the opener
// ---------------------------------------------------------------------------

test("a class resumed from its record opens with what was said and makes no restart call", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      log: [
        { t: 1000, role: "tutor", text: "A queue is a line." },
        { t: 3000, role: "learner", text: "Like at a shop?" },
      ],
    }),
  });
  assert.equal(s.opens.length, 1);
  assert.equal(
    s.opens[0].spoken,
    "Tutor: 'A queue is a line.'\nLearner: 'Like at a shop?'",
  );
  assert.equal(s.restartsSeen.length, 0);
  assert.equal(s.turns[0].sessionId, "s1");
  // The first note still tells the tutor what it cannot have read.
  assert.match(s.turns[0].note, /\[carry on\]$/);
  // An existing session that goes silent is still restarted in place.
  s.turns[0].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(s.restartsSeen.length, 1);
  assert.equal(s.restartsSeen[0].sessionId, "s1");
  assert.equal(s.opens.length, 1, "a restart is not a new open");
});

test("LIVE_REPLACED goes straight to the replaced screen with no reconnect", async () => {
  const s = await started();
  s.turns[0].fail("LIVE_REPLACED");
  await settle();
  assert.equal(s.view().phase, "replaced");
  await s.advance(120_000);
  assert.equal(s.turns.length, 1);
  assert.equal(s.opens.length, 1, "no new session");
  assert.equal(s.restartsSeen.length, 0);
  assert.deepEqual(s.closed, [], "the newer class owns the relay now");
  assert.equal(s.live.describe()?.lastErrorCode, "LIVE_REPLACED");
});

const LINE = "why is it like that";
const HMM = "Hmm, let me think.";
const ANSWER = "Because it is a line.";

/** A class with a working opener, waiting for the learner. */
async function withOpener(options: Parameters<typeof setup>[0] = {}) {
  const s = await started({ opener: "on", ...options });
  await waitAfter(s, 0);
  assert.equal(s.openerOpens.length, 1);
  return s;
}

const droppedFor = (s: Awaited<ReturnType<typeof started>>) =>
  s.events
    .filter((e) => e.type === "live-opener-dropped")
    .map((e) => (e.data as { reason: string }).reason);

const lastLine = (s: Awaited<ReturnType<typeof started>>) =>
  s.view().transcript[s.view().transcript.length - 1];

test("the opener opens after the tutor's handshake with the class's id, is kept alive and is closed with the class", async () => {
  const s = await withOpener();
  assert.equal(s.openerOpens[0].classId, s.opens[0].classId);
  assert.notEqual(s.openerOpens[0].requestId, s.opens[0].requestId);
  await s.advance(26_000);
  assert.ok(s.beats.includes("s1"));
  assert.ok(s.beats.includes("o1"), "the opener gets the tutor's heartbeat");
  s.live.close();
  assert.deepEqual(s.closed.sort(), ["o1", "s1"]);
  // Never before the tutor's handshake, which here fails.
  const down = setup({ opener: "on" });
  down.failOpen("LIVE_UNREACHABLE");
  void down.live.open(TOPIC);
  await settle();
  assert.equal(down.view().phase, "failed");
  assert.equal(down.openerOpens.length, 0);
});

test("a neutral, early opener sentence is spoken first, logged with its flag, and the tutor follows", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  assert.equal(s.turns.length, 2, "the tutor's note did not wait");
  assert.equal(s.openerTurns.length, 1);
  assert.equal(s.openerTurns[0].sessionId, "o1");
  assert.match(s.openerTurns[0].note, /Tutor: 'We start with the front\.'/);
  assert.match(
    s.openerTurns[0].note,
    /Learner \(typed\): 'why is it like that'/,
  );
  await s.advance(OPENER_MAX_MS);
  s.openerTurns[0].say(HMM);
  await settle();
  assert.deepEqual(lastLine(s), { role: "tutor", text: HMM });
  s.openerTurns[0].done();
  const tag20 = tag("wait", { s: "20" }, ANSWER.length);
  s.turns[1].say(ANSWER, [tag20]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the next wait");
  assert.deepEqual(lastLine(s), { role: "tutor", text: `${HMM} ${ANSWER}` });
  await s.until(() => s.row()!.log.length >= 4, "the log to be saved");
  assert.deepEqual(
    s.row()!.log.map((e) => [e.role, e.text, e.opener]),
    [
      ["tutor", "We start with the front.", undefined],
      ["learner", LINE, undefined],
      ["tutor", HMM, true],
      ["tutor", ANSWER, undefined],
    ],
  );
  assert.deepEqual(droppedFor(s), []);

  // The next note carries the hand-off once, and no later one does.
  const handOff = `[Before your last reply the learner heard a short acknowledgement in your voice: '${HMM}'.]`;
  await s.advance(20_000);
  assert.equal(s.turns.length, 2, "the wait does not run out by itself");
  s.callbacks().onSay("go on");
  await settle();
  assert.equal(s.turns.length, 3);
  assert.equal(
    s.turns[2].note.split("\n").filter((l) => l === handOff).length,
    1,
  );
  assert.equal(s.turns[1].note.includes("short acknowledgement"), false);
  s.turns[2].say("Take your time.", [tag("wait", { s: "20" }, 15)]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the wait again");
  s.callbacks().onSay("and one more thing please");
  await settle();
  assert.equal(s.turns.length, 4);
  assert.equal(s.turns[3].note.includes("short acknowledgement"), false);

  // What the learner heard is in what a restarted session reads.
  s.turns[3].fail("WARM_TURN_IDLE");
  await settle();
  assert.match(s.restartsSeen[0].spoken, /Tutor: '[^']*Hmm, let me think\./);
});

test("an opener sentence that comes later than 1200 ms is dropped", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  await s.advance(OPENER_MAX_MS + 100);
  s.openerTurns[0].say(HMM);
  await settle();
  assert.deepEqual(droppedFor(s), ["late"]);
  assert.equal(lastLine(s).role, "learner");
  s.turns[1].say(ANSWER);
  await settle();
  assert.equal(lastLine(s).text, ANSWER);
});

test("an opener sentence that comes after the tutor's first is dropped", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.turns[1].say(ANSWER);
  await s.advance(100);
  s.openerTurns[0].say(HMM);
  await settle();
  assert.deepEqual(droppedFor(s), ["tutor-first"]);
  assert.deepEqual(lastLine(s), { role: "tutor", text: ANSWER });
});

test("an opener sentence that is not neutral is dropped, and its words are never logged", async () => {
  for (const words of [
    "Good question, here is why.",
    "NONE",
    "Hmm, one second?",
  ]) {
    const s = await withOpener();
    s.callbacks().onSay(LINE);
    await settle();
    s.openerTurns[0].say(words);
    await settle();
    assert.deepEqual(droppedFor(s), ["not-neutral"], words);
    assert.equal(lastLine(s).role, "learner");
    assert.ok(!JSON.stringify(s.events).includes("Good question"));
    assert.ok(!JSON.stringify(s.events).includes(LINE));
  }
});

test("the opener is not asked for a one-word line, a check answer or a line said during an open check", async () => {
  const s = await withOpener();
  s.callbacks().onSay("why");
  await settle();
  assert.equal(s.turns.length, 2, "the tutor was still asked");
  assert.equal(s.openerTurns.length, 0, "a one-word line");
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  await askCheck(s, 2);
  s.callbacks().onSay("is it the front one");
  await settle();
  assert.equal(s.openerTurns.length, 0, "a line while a check is open");
  assert.equal(s.turns.length, 4);
  assert.deepEqual(droppedFor(s), []);
  // The check's own answer box is no different.
  const answered = await started({ opener: "on" });
  await askCheck(answered, 0);
  answered.callbacks().onAnswer("c1", "the first one in");
  await settle();
  assert.equal(answered.openerTurns.length, 0, "a check answer");
});

test("the opener is not asked while the class replays a recording", async () => {
  const s = setup({
    opener: "on",
    stored: readyRecord({
      state: "finished",
      startedAt: "2026-12-09T10:01:00.000Z",
      log: [
        { t: 1000, role: "tutor", text: "A queue is a line." },
        { t: 3000, role: "learner", text: LINE, typed: true },
        { t: 5000, role: "tutor", text: HMM, opener: true },
        { t: 6000, role: "tutor", text: ANSWER },
      ],
    }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.openerOpens.length, 0);
  assert.equal(s.opens.length, 0);
  s.callbacks().onSay(LINE);
  await settle();
  assert.equal(s.openerTurns.length, 0);
  // The spoken opener is replayed like any tutor line.
  await s.until(
    () => s.view().transcript.some((t) => t.text.includes(HMM)),
    "the opener line in the replay",
  );
  await s.until(
    () => lastLine(s).text === `${HMM} ${ANSWER}`,
    "the tutor's line after the opener",
  );
});

test("an opener that cannot be opened leaves the class running and is not asked", async () => {
  const s = await started({ opener: "fail" });
  await waitAfter(s, 0);
  assert.deepEqual(
    s.events.filter((e) => e.type === "live-opener-failed"),
    [{ type: "live-opener-failed", data: { code: "LIVE_FAILED" } }],
  );
  assert.equal(s.view().phase, "listening");
  s.callbacks().onSay(LINE);
  await settle();
  assert.equal(s.openerTurns.length, 0);
  assert.equal(s.openerOpens.length, 1, "no second try");
  s.turns[1].say(ANSWER);
  await settle();
  assert.equal(lastLine(s).text, ANSWER);
});

test("an opener turn that fails leaves the class running and stops further asks", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].fail("WARM_TURN_IDLE");
  await settle();
  assert.deepEqual(
    s.events.filter((e) => e.type === "live-opener-failed"),
    [{ type: "live-opener-failed", data: { code: "WARM_TURN_IDLE" } }],
  );
  assert.ok(s.closed.includes("o1"), "the failed opener is let go");
  assert.equal(s.view().phase, "thinking");
  s.turns[1].say(ANSWER, [tag("wait", { s: "20" }, ANSWER.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("and what about the back");
  await settle();
  assert.equal(s.openerTurns.length, 1, "not asked again");
  assert.equal(s.turns.length, 3, "the tutor was");
  assert.equal(s.openerOpens.length, 1, "and not opened again");
});

test("an interruption stops the opener's turn with the tutor's", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  assert.equal(s.openerTurns[0].signal?.aborted, false);
  s.callbacks().onInterrupt?.();
  await settle();
  assert.equal(s.turns[1].signal?.aborted, true);
  assert.equal(s.openerTurns[0].signal?.aborted, true);
  assert.ok(s.aborted.includes("o1"));
  assert.deepEqual(droppedFor(s), ["interrupted"]);
  // Whatever the stopped opener may still write is not spoken.
  s.openerTurns[0].say(HMM);
  await settle();
  assert.notEqual(lastLine(s).text, HMM);
});

test("a learner who speaks again before the opener is in hand stops it too", async () => {
  const s = await withOpener({ mic: true, heard: "" });
  s.callbacks().onSay(LINE);
  await settle();
  s.mic().onSpeechStart();
  await settle();
  assert.equal(s.openerTurns[0].signal?.aborted, true);
  s.openerTurns[0].say(HMM);
  await settle();
  assert.notEqual(lastLine(s).text, HMM);
  assert.deepEqual(droppedFor(s), ["interrupted"]);
});

// ---------------------------------------------------------------------------
// The finished screen, the waiting screen, "Didn't catch that.", the noise note
// ---------------------------------------------------------------------------

/** Runs a class to its end: c1 answered wrong, c2 skipped, p1 covered. */
async function finishedClass(options: Parameters<typeof setup>[0] = {}) {
  const s = setup(options);
  void s.live.open(TOPIC);
  await settle();
  await waitAfter(s, 0, "Hello.");
  s.callbacks().onSay("Why is it called a queue?");
  await settle();
  await askCheck(s, 1);
  s.callbacks().onSay("Seven I think");
  await settle();
  const no = "Not quite.";
  s.turns[2].say(no, [
    tag("verdict", { check: "c1", value: "wrong" }, no.length),
  ]);
  const ask = "And what does that cost?";
  s.turns[2].say(ask, [
    tag("check", { id: "c2" }, 0),
    tag("wait", { s: "5" }, ask.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().check?.id === "c2", "the second check");
  // The tutor's own wait never runs out; Stop's does.
  await s.advance(60_000);
  assert.equal(s.turns.length, 3);
  s.callbacks().onInterrupt?.();
  await s.advance(45_100);
  assert.equal(s.turns.length, 4);
  const bye = "That is all for today.";
  s.turns[3].say(bye, [
    tag("covered", { id: "p1" }, 0),
    tag("end-class", {}, bye.length),
  ]);
  s.turns[3].done();
  await s.until(() => s.view().phase === "finished", "the end");
  return s;
}

test("the finished screen lists what to work on and offers the question", async () => {
  const asked: string[] = [];
  const s = await finishedClass({
    takeQuestion: (topic) => {
      asked.push(topic.id);
      return undefined;
    },
  });
  const view = s.view();
  assert.equal(view.replay, undefined);
  // The wrong check first (its point is not listed twice), then the points
  // never covered. The skipped check is not on the list.
  const plan = planFixture();
  assert.deepEqual(view.workOnFirst, [
    {
      title: plan.points[1].goal,
      detail: plan.checks[0].prompt,
      label: "Not yet",
    },
    { title: plan.points[2].goal, label: "Not covered" },
  ]);
  assert.equal(view.canTakeQuestion, true);
  // The host takes the learner to the question: the class closes.
  assert.equal(s.callbacks().onTakeQuestion?.(), undefined);
  assert.deepEqual(asked, ["T05"]);
  assert.equal(s.closes(), 1);
});

test("a host that cannot take the question gives its reason and the class stays", async () => {
  const s = await finishedClass({
    takeQuestion: () => "Finish your open question first.",
  });
  assert.equal(
    s.callbacks().onTakeQuestion?.(),
    "Finish your open question first.",
  );
  assert.equal(s.closes(), 0);
  assert.equal(s.view().phase, "finished");
  // A host with none shows no button.
  const bare = await finishedClass();
  assert.equal(bare.view().phase, "finished");
  assert.equal(bare.view().canTakeQuestion, undefined);
  assert.equal(bare.callbacks().onTakeQuestion?.(), undefined);
  assert.equal(bare.closes(), 0);
});

test("a recording of a finished class has neither list nor button", async () => {
  let called = 0;
  const s = setup({
    stored: FINISHED(),
    takeQuestion: () => {
      called++;
      return undefined;
    },
  });
  void s.live.open(TOPIC);
  await settle();
  assert.ok(s.view().replay, "the recording plays");
  assert.equal(s.view().canTakeQuestion, undefined);
  assert.equal(s.view().workOnFirst, undefined);
  assert.equal(s.callbacks().onTakeQuestion?.(), undefined);
  assert.equal(called, 0);
});

test("at most as many items as the scripted screen lists are put on the list", async () => {
  const { MAX_WORK_ON } = await import("../src/classroom-finish");
  const { liveWorkOnFirst } = await import("../src/live-class");
  const plan = planFixture();
  const many = {
    ...plan,
    points: Array.from({ length: MAX_WORK_ON + 3 }, (_, i) => ({
      ...plan.points[0],
      id: `q${i}`,
      goal: `Goal ${i}`,
      check: undefined,
    })),
  };
  const items = liveWorkOnFirst(
    many as unknown as Parameters<typeof liveWorkOnFirst>[0],
    [],
    {},
  );
  assert.equal(items.length, MAX_WORK_ON);
});

/** A preparation the test ends by hand, as live-prepare would: the record it
 * gives has the voice that was drawn for it. */
function heldPreparation(rows: () => ReturnType<typeof setup>["rows"]) {
  let finish!: () => Promise<void>;
  let fail!: () => void;
  const prepare = (input: PrepareLiveClassInput) =>
    new Promise<LiveClassRecord>((resolve, reject) => {
      const voice = input.drawVoice?.(input.signal!);
      finish = async () => {
        const voiced = await voice;
        const row = readyRecord(voiced?.voiceId ? voiced : {});
        rows().set(row.key, row);
        resolve(structuredClone(row));
        await settle();
      };
      fail = () =>
        reject(new LivePrepareError("The class could not be written."));
    });
  return { prepare, finish: () => finish(), fail: () => fail() };
}

/** A class being prepared. */
async function preparing(options: Parameters<typeof setup>[0] = {}) {
  let s!: ReturnType<typeof setup>;
  const held = heldPreparation(() => s.rows);
  s = setup({ prepare: held.prepare, ...options });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "preparing");
  return { s, held };
}

const isCheckIn = (text = "") => LIVE_CHECK_IN_LINES.includes(text);

test("while a class is prepared the tutor asks the learner to wait, checks in once after five minutes, and nothing of it is teaching", async () => {
  const { s, held } = await preparing();
  const line = s.view().waiting!.text;
  assert.ok(LIVE_PREPARING_LINES.includes(line), line);
  assert.equal(s.view().waiting?.text, line);
  assert.equal(s.view().progress, undefined, "no loading screen");
  // No clock, no conversation: just the line.
  assert.equal(s.view().elapsedMs, 0);
  await s.advance(3000);
  assert.equal(s.view().elapsedMs, 0);
  assert.equal(s.view().phase, "preparing", "a waiting line is not teaching");
  assert.equal(s.view().waiting?.text, line, "still the one line");
  assert.deepEqual(s.view().transcript, []);
  await s.advance(60_000);
  assert.equal(
    s.view().waiting?.text,
    line,
    "the line stays; nothing is added",
  );
  await s.advance(LIVE_CHECK_IN_MS - 63_000);
  const more = s.view().waiting!.text;
  assert.ok(isCheckIn(more), more);
  await s.advance(LIVE_CHECK_IN_MS * 2);
  assert.equal(s.view().waiting?.text, more, "one check-in only");
  assert.ok(!s.events.some((e) => e.type === "live-first-audio"));
  assert.equal(s.turns.length, 0);

  // Ready: teaching starts by itself, and the tutor is told once what the
  // learner heard.
  await held.finish();
  assert.equal(s.turns.length, 1);
  assert.ok(
    s.turns[0].note.startsWith(
      "[Before this class started you asked the learner to wait",
    ),
    s.turns[0].note,
  );
  assert.ok(s.turns[0].note.includes(`${line} ${more}`), s.turns[0].note);
  assert.equal(s.row()!.startedAt, undefined);
  assert.deepEqual(s.row()!.log, []);
  const first = "A queue hands things back in order.";
  s.turns[0].say(first, [tag("wait", { s: "20" }, first.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  assert.equal(s.view().waiting, undefined);
  assert.ok(s.row()!.startedAt);
  assert.deepEqual(
    s.row()!.log.map((e) => e.text),
    [first],
  );
  assert.deepEqual(
    s.view().transcript.map((t) => t.text),
    [first],
  );
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[1].note, /asked the learner to wait/);
});

test("a preparation that fails or is closed stops the line and leaves no timer", async () => {
  const { s, held } = await preparing();
  held.fail();
  await settle();
  assert.equal(s.view().phase, "failed");
  assert.equal(s.view().waiting, undefined);
  const drawn = s.states.length;
  await s.advance(LIVE_CHECK_IN_MS * 2);
  assert.equal(s.states.length, drawn, "nothing is drawn any more");

  const closed = await preparing();
  closed.s.callbacks().onClose();
  const after = closed.s.states.length;
  await closed.s.advance(LIVE_CHECK_IN_MS * 2);
  assert.equal(closed.s.states.length, after);
});

test("the waiting line is spoken in the class's voice, is not cut when the class is ready, and the tutor's words follow it", async () => {
  const spoken: { text: string; voiceId?: string }[] = [];
  const clips: { text: string; voiceId?: string }[] = [];
  const { s, held } = await preparing({
    speak: async (text, voiceId) => {
      spoken.push({ text, voiceId });
      clips.push({ text, voiceId });
      throw new Error("no clip in this test");
    },
  });
  const line = s.view().waiting!.text;
  await s.advance(500);
  await held.finish();
  assert.equal(s.turns.length, 1);
  // Still being said as the class connects, and no "thinking" over it.
  assert.equal(s.view().phase, "thinking");
  assert.equal(s.view().waiting?.text, line);
  const first = "Here we go.";
  s.turns[0].say(first, [tag("wait", { s: "20" }, first.length)]);
  s.turns[0].done();
  await settle();
  assert.equal(s.view().waiting?.text, line, "the line is left to finish");
  await s.until(() => s.view().phase === "listening", "the tutor");
  assert.equal(
    clips.filter((c) => c.text === line).length,
    1,
    "asked for once, never said again",
  );
  assert.ok(
    spoken.every((c) => c.voiceId === "voice1"),
    JSON.stringify(spoken),
  );
});

test("with no voice to draw, the waiting line is shown in the conversation, never in a default voice", async () => {
  const spoken: string[] = [];
  const { s } = await preparing({
    drawFails: true,
    speak: async (text) => {
      spoken.push(text);
      throw new Error("no clip");
    },
  });
  await s.advance(5000);
  assert.ok(LIVE_PREPARING_LINES.includes(s.view().waiting!.text));
  assert.equal(s.view().waiting!.spoken, false, "it cannot be heard");
  assert.deepEqual(spoken, []);
});

test("taking the floor while the waiting line is still being said does not put it in what was heard", async () => {
  const { s, held } = await preparing();
  const line = s.view().waiting!.text;
  await s.advance(1500);
  await held.finish();
  s.turns[0].say("The front is where things leave.");
  await settle();
  assert.equal(s.callbacks().onSay("Why?"), true);
  await settle();
  const note = s.turns[1].note;
  assert.ok(
    note.includes("Not heard: 'The front is where things leave.'"),
    note,
  );
  const cut = note.split("\n").find((l) => l.includes("interrupted"))!;
  assert.ok(!cut.includes(line.slice(0, 20)), cut);
  // The tutor had answered nothing yet: it is told about the wait again.
  assert.ok(note.startsWith("[Before this class started"), note);
  assert.deepEqual(
    s.row()!.log.map((e) => e.role),
    ["learner"],
  );
});

test("a join that fails while the line's clip is on its way leaves nothing to sound", async () => {
  const clips: (() => void)[] = [];
  const played: string[] = [];
  let s!: ReturnType<typeof setup>;
  const held = heldPreparation(() => s.rows);
  const audio = soundingAudio(() => 0);
  const play = audio.play.bind(audio);
  audio.play = (url, from) => {
    played.push(url);
    return play(url, from);
  };
  s = setup({
    prepare: held.prepare,
    audio,
    speak: (text) =>
      new Promise((resolve) =>
        clips.push(() =>
          resolve({ url: "clip", alignment: silentAlignment(text) }),
        ),
      ),
  });
  void s.live.open(TOPIC);
  await settle();
  s.failOpen("LIVE_UNREACHABLE");
  await held.finish();
  assert.equal(s.view().phase, "failed");
  for (const arrive of clips.splice(0)) arrive();
  await settle();
  assert.deepEqual(played, []);
  assert.equal(s.view().waiting, undefined);
});

test("a join tried again still tells the tutor what the learner heard", async () => {
  const { s, held } = await preparing();
  const line = s.view().waiting!.text;
  s.failOpen("LIVE_UNREACHABLE");
  await held.finish();
  assert.equal(s.view().phase, "failed");
  s.failOpen(undefined);
  s.callbacks().onRetry();
  await settle();
  assert.ok(
    s.turns[0].note.startsWith("[Before this class started"),
    s.turns[0].note,
  );
  assert.ok(s.turns[0].note.includes(line));
});

test("a session started again before the tutor spoke is still told about the wait", async () => {
  const { s, held } = await preparing({ holdRestart: true });
  await held.finish();
  s.turns[0].fail("WARM_TURN_IDLE");
  await settle();
  s.callbacks().onSay("are you there");
  await settle();
  s.heldRestarts[0]();
  await settle();
  assert.match(s.turns[1].note, /asked the learner to wait/);
  assert.match(s.turns[1].note, /are you there/);
  // Answered once, it is not said again.
  const text = "Yes, here I am.";
  s.turns[1].say(text, [tag("wait", { s: "20" }, text.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("good");
  await settle();
  assert.doesNotMatch(s.turns[2].note, /asked the learner to wait/);
});

test("a short sound while the restart line's clip is loading does not mark the reply as unspoken", async () => {
  const s = await started({
    holdRestart: true,
    mic: true,
    holdTranscribe: true,
    speak: (text) =>
      text === LIVE_RESTART_LINE
        ? new Promise(() => {})
        : Promise.resolve({ url: "clip", alignment: silentAlignment(text) }),
  });
  s.turns[0].fail("WARM_TURN_IDLE");
  await settle();
  s.mic().onSpeechStart();
  s.mic().onShort();
  await settle();
  s.heldRestarts[0]();
  await settle();
  const text = "A queue hands things back in order.";
  s.turns[1].say(text, [tag("wait", { s: "20" }, text.length)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  await s.advance(200_000);
  assert.equal(s.turns.length, 2, "no silence note for a tutor wait");
  s.callbacks().onSay("it hands back");
  await settle();
  assert.equal(s.turns.length, 3);
  assert.match(s.turns[2].note, /Learner \(typed\): 'it hands back'$/);
  assert.doesNotMatch(s.turns[2].note, /learner silent|not spoken/);
});

test("a restarted session says one line meanwhile, which is in no record, and a paused class says nothing and stays paused", async () => {
  const s = await started({ holdRestart: true });
  const text = "We start with the front.";
  s.turns[0].say(text, [tag("wait", { s: "20" }, text.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("go on");
  await settle();
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  assert.equal(s.view().waiting?.text, LIVE_RESTART_LINE);
  await s.advance(1000);
  assert.equal(s.view().phase, "thinking");
  s.heldRestarts[0]();
  await settle();
  assert.equal(s.turns.length, 3);
  assert.doesNotMatch(s.turns[2].note, /lost my place/);
  assert.ok(!s.row()!.log.some((e) => e.text === LIVE_RESTART_LINE));
  assert.ok(!s.view().transcript.some((t) => t.text === LIVE_RESTART_LINE));

  // Paused while a restart is under way: it stays paused.
  const p = await started({ holdRestart: true });
  p.turns[0].say(text);
  await settle();
  p.turns[0].fail("WARM_TURN_IDLE");
  p.callbacks().onPause();
  await settle();
  assert.equal(p.view().phase, "paused");
  assert.notEqual(p.view().waiting?.text, LIVE_RESTART_LINE);
  p.heldRestarts[0]();
  await settle();
  assert.equal(p.view().phase, "paused");
});

test("a session the relay lost is opened again behind the same line", async () => {
  const s = await started();
  const text = "We start with the front.";
  s.turns[0].say(text, [tag("wait", { s: "20" }, text.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("go on");
  await settle();
  const from = s.states.length;
  s.turns[1].fail("LIVE_NO_SESSION");
  await settle();
  assert.equal(s.opens.length, 2);
  assert.equal(s.turns.length, 3);
  assert.ok(
    s.states
      .slice(from)
      .some((state) => state.waiting?.text === LIVE_RESTART_LINE),
  );
  // Only the fixed line is ever marked as a waiting line.
  assert.ok(
    s.states.every(
      (state) => !state.waiting || state.waiting?.text === LIVE_RESTART_LINE,
    ),
  );
  assert.ok(!s.row()!.log.some((e) => e.text === LIVE_RESTART_LINE));

  // Paused as the session was found gone: it stays paused.
  const p = await started();
  p.turns[0].say(text);
  await settle();
  p.turns[0].fail("LIVE_NO_SESSION");
  p.callbacks().onPause();
  await settle();
  assert.equal(p.view().phase, "paused");
});

test("the time spent is kept on the record and carried on when the class is picked up, and the finished screen shows it", async () => {
  const s = await started();
  const text = "Think about that for a while.";
  s.turns[0].say(text, [tag("wait", { s: "90" }, text.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  await s.advance(40_000);
  s.callbacks().onPause();
  await settle();
  const spent = s.view().elapsedMs;
  assert.ok(spent >= 40_000);
  assert.equal(s.row()!.elapsedMs, spent);
  s.callbacks().onClose();
  await settle();

  const again = await started({ stored: s.row()! });
  assert.equal(again.view().elapsedMs, spent);

  // Finished, opened fresh: the time the class took, not the last class's.
  const done = setup({
    stored: { ...s.row()!, state: "finished", elapsedMs: 700_000 },
  });
  void done.live.open(TOPIC);
  await settle();
  // It opens as its recording, and ends on the finished screen.
  await done.until(() => done.view().phase === "finished", "the recording");
  assert.equal(done.view().elapsedMs, 700_000);
  assert.equal(done.row()!.elapsedMs, 700_000, "and it is not rewritten");

  // A record from before the time was kept goes by its last line.
  const { elapsedMs: _gone, ...older } = s.row()!;
  const old = setup({ stored: { ...older, state: "finished" } });
  void old.live.open(TOPIC);
  await settle();
  await old.until(() => old.view().phase === "finished", "the recording");
  assert.equal(old.view().elapsedMs, older.log.at(-1)!.t);
});

/** An audio element that plays whatever it is given, on no real clock. */
function soundingAudio(now: () => number): LiveAudio {
  let started = 0;
  let at = 0;
  let playing = false;
  return {
    play(_url, from = 0) {
      at = from;
      started = now();
      playing = true;
    },
    pause() {
      if (playing) at += (now() - started) / 1000;
      playing = false;
    },
    time: () => (playing ? at + (now() - started) / 1000 : at),
    onEnded() {},
  };
}

test("clips that cannot be had are said on screen and logged once, and the notice goes when the voice sounds again", async () => {
  let broken = true;
  let s!: ReturnType<typeof setup>;
  let clock = 0;
  s = setup({
    stored: readyRecord(),
    audio: soundingAudio(() => clock),
    speak: async (text) => {
      if (broken) throw new LiveError("VOICE_QUOTA");
      return { url: "clip", alignment: silentAlignment(text, 300) };
    },
  });
  const step = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += 50) {
      clock += 50;
      await s.advance(50);
    }
  };
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().voice.failed, undefined);
  s.turns[0].say("One two three.");
  await step(200);
  assert.equal(s.view().voice.failed, true);
  assert.equal(s.view().voice.available, true, "the button stays usable");
  assert.equal(s.view().voice.on, true);
  await step(3000);
  broken = false;
  s.turns[0].say("Four five six seven eight nine ten.", [
    tag("wait", { s: "20" }, 5),
  ]);
  s.turns[0].done();
  await step(600);
  assert.equal(s.view().voice.failed, undefined);
  assert.equal(
    s.events.filter((e) => e.type === "live-voice-failed").length,
    1,
  );
});

test("speech with no words shows a hint once, which goes after three seconds", async () => {
  const s = await started({ mic: true, heard: "" });
  await waitAfter(s, 0);
  assert.equal(s.view().hint, undefined);
  speak(s);
  await settle();
  assert.equal(s.view().hint, "Didn't catch that.");
  await s.advance(2900);
  assert.equal(s.view().hint, "Didn't catch that.");
  await s.advance(200);
  assert.equal(s.view().hint, undefined);
  // It is never a line of the class: nothing the learner said, nothing spoken.
  assert.equal(
    s.row()!.log.some((entry) => entry.role === "learner"),
    false,
  );
  assert.equal(
    s.view().transcript.some((t) => t.role === "learner"),
    false,
  );
  // The next speech starts again and takes it away at once.
  speak(s);
  await settle();
  assert.equal(s.view().hint, "Didn't catch that.");
  s.mic().onSpeechStart();
  assert.equal(s.view().hint, undefined);
  assert.equal(s.view().mic.hearing, true);
});

test("a short sound shows no hint", async () => {
  const s = await started({ mic: true, heard: "" });
  await waitAfter(s, 0);
  s.mic().onSpeechStart();
  s.mic().onAudioChunk!(new Int16Array(4));
  s.mic().onShort();
  await settle();
  assert.equal(s.view().hint, undefined);
  assert.equal(
    s.states.some((state) => state.hint !== undefined),
    false,
  );
});

test("the hint goes when the tutor speaks again, and a noise reaches the tutor as one", async () => {
  const s = await started({ mic: true, heard: "" });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  s.mic().onSpeechStart();
  await settle();
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.view().hint, "Didn't catch that.");
  // The pick-up says a noise cut the tutor off, not the learner.
  assert.equal(s.turns.length, 2);
  assert.match(
    s.turns[1].note,
    /\[A noise cut you off after: '.+'\. Not heard: '.+'\. The learner said nothing; pick up where you stopped\.\]/,
  );
  assert.doesNotMatch(s.turns[1].note, /You were interrupted/);
  assert.match(s.turns[1].note, /\[carry on\]$/);
  s.turns[1].say("Here is the rest of it.", []);
  await settle();
  await s.advance(600);
  assert.equal(s.view().hint, undefined);
});

test("a real interruption keeps its own line", async () => {
  const s = await started({ mic: true, heard: "What is a queue?" });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  speak(s);
  await settle();
  assert.match(s.turns[1].note, /\[You were interrupted after saying: '/);
  assert.doesNotMatch(s.turns[1].note, /A noise cut you off/);
});

// ---------------------------------------------------------------------------
// Recognition: the noted partial, a restart while speaking, pagehide, silence
// ---------------------------------------------------------------------------

test("a listener error and each new utterance clear the partial the mic was told", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  s.mic().onSpeechStart();
  s.listener().listener.onPartial?.("so the answer is.", { utterance: 1 });
  assert.equal(s.micCalls.at(-1), "partial:so the answer is.");
  // The stream is lost: its words no longer say the learner has finished.
  s.listener().listener.onError?.({ code: "LISTEN_STREAM_FAILED" });
  assert.equal(s.micCalls.at(-1), "partial:");
  // A new utterance starts with no text noted, whatever the last one left.
  s.mic().onUtterance(new Blob(["x"]));
  s.listener().listener.onPartial?.("left over.", { utterance: 1 });
  assert.equal(s.micCalls.at(-1), "partial:left over.");
  s.mic().onSpeechStart();
  assert.equal(s.micCalls.at(-1), "partial:");
});

test("listening that starts over while the learner speaks waits for the end of that utterance", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  speak(s);
  await settle();
  // A second utterance is being spoken when the first one's words are given
  // up as lost.
  s.mic().onSpeechStart();
  await s.advance(66_000);
  assert.equal(s.listenCalls.includes("close"), false, "not while speaking");
  s.mic().onUtterance(new Blob(["y"]));
  await settle();
  // Then the listener starts over, and this utterance's recording goes to
  // its batch call.
  assert.deepEqual(s.listenCalls.slice(-3), ["close", "open", "end"]);
  // The class does not start over twice.
  await s.advance(1000);
  assert.equal(s.listenCalls.filter((c) => c === "close").length, 1);
});

test("the page going away closes the listener too", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  assert.deepEqual(s.listenCalls, ["open"]);
  s.pageHide();
  assert.deepEqual(s.listenCalls, ["open", "close"]);
  assert.ok(s.closed.includes("s1"), "the tutor's session goes as before");
});

/** Three Stop waits nobody answers: the class pauses itself for silence. */
async function silentClass() {
  const s = await started({ mic: true, streamed: true });
  for (let i = 0; i < 3; i++) {
    const text = "Take your time.";
    s.turns[i].say(text, [tag("wait", { s: "5" }, text.length)]);
    s.turns[i].done();
    await s.until(() => s.view().phase === "listening", `wait ${i + 1}`);
    s.callbacks().onInterrupt?.();
    await s.advance(45_100);
  }
  assert.equal(s.view().phase, "paused");
  return s;
}

test("a class paused by silence lets the listener go after 120 s and speech opens it again", async () => {
  const s = await silentClass();
  assert.deepEqual(s.listenCalls, ["open"]);
  await s.advance(118_000);
  assert.deepEqual(s.listenCalls, ["open"], "not yet");
  await s.advance(2_500);
  assert.deepEqual(s.listenCalls, ["open", "close"]);
  // Only the listener: the microphone is still on, for the speech that
  // resumes the class.
  assert.equal(s.micCalls.includes("stop"), false);
  assert.equal(s.view().phase, "paused");
  // Speech opens the listener again, and its utterance carries on.
  s.mic().onSpeechStart();
  assert.deepEqual(s.listenCalls.slice(-3), ["close", "open", "begin"]);
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.equal(s.listenCalls.at(-1), "end");
});

test("resuming a class paused by silence opens the listener again", async () => {
  const s = await silentClass();
  await s.advance(121_000);
  assert.equal(s.listenCalls.at(-1), "close");
  s.callbacks().onResume();
  await settle();
  assert.equal(s.listenCalls.at(-1), "open");
  assert.equal(s.listenCalls.filter((c) => c === "close").length, 1);
});

test("a silence pause that is lifted before 120 s never closes the listener", async () => {
  const s = await silentClass();
  await s.advance(100_000);
  s.callbacks().onResume();
  await settle();
  // Past the 120 s mark (but short of the 25 s stall limits repeating).
  await s.advance(30_000);
  assert.equal(s.listenCalls.includes("close"), false);
});

// ---------------------------------------------------------------------------
// Screens: an empty final, muting or hiding mid-word, an early Cancel
// ---------------------------------------------------------------------------

test("an empty final for one utterance leaves the next one's words and shows no hint", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  speak(s);
  await settle();
  // The learner is already speaking again when the first one comes back empty.
  s.mic().onSpeechStart();
  s.listener().listener.onPartial?.("second words", { utterance: 2 });
  assert.equal(s.view().hearing, "second words");
  s.listener().listener.onFinal?.("", LISTEN_INFO);
  await settle();
  assert.equal(s.view().hearing, "second words", "the live line stays");
  assert.equal(s.view().hint, undefined);
  assert.equal(
    s.states.some((state) => state.hint !== undefined),
    false,
    "no hint was ever shown",
  );
});

test("an empty final with other words still on the way shows no hint, the last one does", async () => {
  const s = await started({ mic: true, streamed: true });
  await waitAfter(s, 0);
  speak(s);
  speak(s);
  await settle();
  s.listener().listener.onFinal?.("", LISTEN_INFO);
  await settle();
  assert.equal(s.view().hint, undefined, "another is still awaited");
  s.listener().listener.onFinal?.("", LISTEN_INFO);
  await settle();
  assert.equal(s.view().hint, "Didn't catch that.");
});

test("muting or hiding the page mid-word is the learner's cut-in, not a noise", async () => {
  for (const how of ["mute", "hide"] as const) {
    const s = await started({ mic: true, streamed: true });
    const text = "One two three four five six seven eight nine ten.";
    s.turns[0].say(text, [tag("continue", {}, text.length)]);
    await settle();
    await s.advance(1500);
    s.mic().onSpeechStart();
    await settle();
    if (how === "mute") s.callbacks().onToggleMic();
    else s.visibility(true);
    await settle();
    assert.equal(s.turns.length, 2, how);
    assert.match(s.turns[1].note, /\[You were interrupted /, how);
    assert.doesNotMatch(s.turns[1].note, /A noise cut you off/, how);
    assert.doesNotMatch(s.turns[1].note, /The learner said nothing/, how);
  }
});

test("a noise that cuts the tutor off while the mic stays on is still told as a noise", async () => {
  const s = await started({ mic: true, heard: "" });
  const text = "One two three four five six seven eight nine ten.";
  s.turns[0].say(text, [tag("continue", {}, text.length)]);
  await settle();
  await s.advance(1500);
  s.mic().onSpeechStart();
  await settle();
  s.mic().onUtterance(new Blob(["x"]));
  await settle();
  assert.match(s.turns[1].note, /\[A noise cut you off after: /);
});

test("Cancel pressed while the stored class is still being read ends the class as a cancel", async () => {
  let back = 0;
  const s = setup({ holdLoad: true });
  void s.live.open(TOPIC, { fresh: true, onCancelled: () => void back++ });
  await settle();
  assert.equal(s.view().phase, "preparing");
  s.callbacks().onCancel();
  s.heldLoads[0]();
  await settle();
  // Stopped at its next step: nothing was written, nothing is left behind.
  assert.equal(s.prepares(), 0);
  assert.equal(s.row(), undefined);
  assert.equal(back, 1, "the host that sent the learner here is told");
  assert.equal(s.live.isOpen(), false);
  assert.equal(s.closes(), 0);
  assert.equal(s.opens.length, 0);

  // With nothing to go back to the class closes, as after a cancel during
  // the preparation.
  const plain = setup({ holdLoad: true });
  void plain.live.open(TOPIC);
  await settle();
  plain.callbacks().onCancel();
  plain.heldLoads[0]();
  await settle();
  assert.equal(plain.prepares(), 0);
  assert.equal(plain.row(), undefined);
  assert.equal(plain.closes(), 1);
  assert.equal(plain.live.isOpen(), false);
});

test("an early Cancel puts back the class the learner had", async () => {
  const had = FINISHED();
  const s = setup({ stored: had, holdLoad: true });
  void s.live.open(TOPIC, { fresh: true });
  await settle();
  s.callbacks().onCancel();
  s.heldLoads[0]();
  await settle();
  assert.equal(s.prepares(), 0, "no new class was written");
  assert.deepEqual(s.row(), had, "the stored class is untouched");
  assert.ok(s.view().replay, "the class they had opens as its recording");
});

// ---------------------------------------------------------------------------
// The opener: what is told to the tutor, and when the opener is asked again
// ---------------------------------------------------------------------------

const HEARD_BEFORE = `[Before your last reply the learner heard a short acknowledgement in your voice: '${HMM}'.]`;
const heardLines = (note: string) =>
  note.split("\n").filter((line) => line === HEARD_BEFORE).length;

test("an interruption during the opener tells the tutor only its own unheard words", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].say(HMM);
  await settle();
  s.turns[1].say(ANSWER);
  await settle();
  assert.equal(lastLine(s).text, HMM, "the opener is being said");
  s.callbacks().onSay("wait, what do you mean");
  await settle();
  const note = s.turns[2].note;
  // None of the reply was heard, and the opener is not the tutor's.
  assert.match(
    note,
    /\[You were interrupted before any of your reply was heard\. Not heard: 'Because it is a line\.'\]/,
  );
  assert.doesNotMatch(note, /Hmm, let me think/);
  assert.equal(heardLines(note), 0, "none of the opener was heard either");
});

test("an interruption after the opener was heard leaves it out of the heard words and tells it once", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].say(HMM);
  await settle();
  s.turns[1].say(ANSWER);
  await settle();
  await s.until(
    () => lastLine(s).text === `${HMM} ${ANSWER}`,
    "the tutor to start",
  );
  await s.advance(300);
  s.callbacks().onSay("wait, what do you mean");
  await settle();
  const note = s.turns[2].note;
  const interrupted = note
    .split("\n")
    .find((line) => line.startsWith("[You were interrupted"));
  assert.ok(interrupted, "an interruption note");
  assert.equal(interrupted.includes("Hmm"), false);
  assert.equal(heardLines(note), 1, "what was heard of the opener, once");
});

test("what the opener said is not told twice after a stalled turn is restarted", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].say(HMM);
  await s.advance(3000);
  assert.equal(lastLine(s).text, HMM);
  s.turns[1].fail("WARM_TURN_IDLE");
  await settle();
  // The restarted session reads the opener in what was said.
  assert.match(s.restartsSeen[0].spoken, /Hmm, let me think\./);
  assert.equal(s.turns.length, 3);
  s.turns[2].say(ANSWER, [tag("wait", { s: "20" }, ANSWER.length)]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("and what about the back");
  await settle();
  assert.equal(heardLines(s.turns[3].note), 0, "it is not told a second time");
});

test("the tutor's last words are found past an opener and the learner line before it", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].say(HMM);
  await s.advance(3000);
  assert.equal(lastLine(s).text, HMM);
  // Another line before the tutor has answered: the log holds the tutor's
  // question, the learner line and the opener.
  s.callbacks().onSay("and what about the back");
  await settle();
  assert.equal(s.openerTurns.length, 2);
  assert.match(
    s.openerTurns[1].note,
    /^Tutor: 'We start with the front\.'\nLearner \(typed\): 'and what about the back'$/,
  );
});

test("an opener that is told the session is busy asks once more, shortly", async () => {
  const s = await withOpener();
  s.callbacks().onSay(LINE);
  await settle();
  s.openerTurns[0].fail("LIVE_BUSY");
  await settle();
  assert.equal(s.openerTurns.length, 1, "not at once");
  assert.deepEqual(droppedFor(s), []);
  await s.advance(200);
  assert.equal(s.openerTurns.length, 2, "the same ask goes again");
  assert.equal(s.openerTurns[1].note, s.openerTurns[0].note);
  s.openerTurns[1].say(HMM);
  await settle();
  assert.equal(lastLine(s).text, HMM);
  assert.deepEqual(droppedFor(s), []);
});

test("an opener that is busy twice, or too late to retry, is dropped as busy", async () => {
  const twice = await withOpener();
  twice.callbacks().onSay(LINE);
  await settle();
  twice.openerTurns[0].fail("LIVE_BUSY");
  await settle();
  await twice.advance(200);
  twice.openerTurns[1].fail("LIVE_BUSY");
  await twice.advance(1000);
  assert.equal(twice.openerTurns.length, 2, "only one more try");
  assert.deepEqual(droppedFor(twice), ["busy"]);
  assert.equal(twice.view().phase, "thinking", "the class goes on");

  const late = await withOpener();
  late.callbacks().onSay(LINE);
  await settle();
  await late.advance(OPENER_MAX_MS + 100);
  late.openerTurns[0].fail("LIVE_BUSY");
  await late.advance(1000);
  assert.equal(late.openerTurns.length, 1, "past the window: no retry");
  assert.deepEqual(droppedFor(late), ["busy"]);
});

test("a heartbeat the relay could not be reached for does not turn the opener off", async () => {
  const s = await withOpener();
  s.failBeat("o1", "LIVE_UNREACHABLE");
  await s.advance(26_000);
  assert.ok(s.beats.includes("o1"));
  assert.deepEqual(
    s.events.filter((e) => e.type === "live-opener-failed"),
    [],
  );
  s.callbacks().onSay(LINE);
  await settle();
  assert.equal(s.openerTurns.length, 1, "the opener is still asked");
});

test("a heartbeat for a session the relay lost turns the opener off", async () => {
  for (const code of ["LIVE_NO_SESSION", "LIVE_REPLACED", "LIVE_FAILED"]) {
    const s = await withOpener();
    s.failBeat("o1", code);
    await s.advance(26_000);
    assert.deepEqual(
      s.events.filter((e) => e.type === "live-opener-failed"),
      [{ type: "live-opener-failed", data: { code } }],
      code,
    );
    s.callbacks().onSay(LINE);
    await settle();
    assert.equal(s.openerTurns.length, 0, code);
  }
});

// --- the scratch board drawn by hand ------------------------------------------

const BOX_B = {
  op: "add",
  elements: [
    { id: "b", type: "rect", x: 400, y: 100, w: 160, h: 80, label: "B" },
  ],
};
const scratchOf = (state: LiveViewState) =>
  state.shown.find((x) => x.id === "scratch");

test("a board the tutor draws in the class is drawn in by hand, change after change", async () => {
  const s = await started();
  const text = "Let me sketch a box.";
  s.turns[0].say(text, [
    board([BOX_A], 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  const drawn = scratchOf(s.view())?.handDrawn;
  assert.equal(drawn?.settled, undefined);
  assert.ok(typeof drawn?.withinMs === "number" && drawn.withinMs > 0);
  // No state of the class ever showed it settled.
  assert.ok(s.states.every((state) => !scratchOf(state)?.handDrawn?.settled));

  s.callbacks().onSay("ok");
  await settle();
  const more = "And another beside it.";
  s.turns[1].say(more, [
    board([BOX_B], 0),
    tag("mark", { kind: "circle", on: "scratch.b" }, 4),
    tag("wait", { s: "30" }, more.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  const scratch = scratchOf(s.view());
  assert.equal(scratch?.handDrawn?.settled, undefined);
  assert.ok(
    typeof scratch?.handDrawn?.withinMs === "number" &&
      scratch.handDrawn.withinMs > 0,
  );
  const block = scratch!.block as unknown as { change: { ops: unknown[] } };
  assert.equal(block.change.ops.length, 2);
  // The mark is drawn as before: not settled.
  assert.deepEqual(
    s.view().marks?.map((m) => [m.targets[0].part, !!m.settled]),
    [["b", false]],
  );
});

test("a class picked up again shows its board whole, and its next change is drawn in", async () => {
  const s = await started({
    stored: readyRecord({
      startedAt: "2026-12-09T10:01:00.000Z",
      shown: ["x1"],
      hand: { seed: "hand-one" },
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "A queue is a line.",
          tags: [
            { name: "show", attrs: { id: "x1" }, at: 0 },
            { name: "mark", attrs: { kind: "circle", on: "x1.L1" }, at: 2 },
            {
              name: "board",
              attrs: {},
              at: 6,
              body: JSON.stringify({ ops: [BOX_A] }),
            },
          ],
        },
      ],
    }),
  });
  assert.deepEqual(scratchOf(s.view())?.handDrawn, { settled: true });
  assert.deepEqual(
    s.view().marks?.map((m) => [m.key, m.settled]),
    [["k1", true]],
  );

  const text = "Now a second box.";
  s.turns[0].say(text, [
    board([BOX_B], 0),
    tag("mark", { kind: "box", on: "scratch.b" }, 4),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  const scratch = scratchOf(s.view());
  assert.equal(scratch?.handDrawn?.settled, undefined, "drawn in");
  assert.ok(
    typeof scratch?.handDrawn?.withinMs === "number" &&
      scratch.handDrawn.withinMs > 0,
    "the new change is drawn in",
  );
  const block = scratch!.block as unknown as { change: { ops: unknown[] } };
  assert.equal(block.change.ops.length, 2, "the old change is kept");
  // The old mark stays whole; the new one is drawn.
  assert.deepEqual(
    s.view().marks?.map((m) => [m.key, !!m.settled]),
    [
      ["k1", true],
      ["k2", false],
    ],
  );
});

test("a recording draws its board in, and jumping in it shows the board whole", async () => {
  const s = setup({
    stored: readyRecord({
      state: "finished",
      startedAt: "2026-12-09T10:01:00.000Z",
      finishedAt: "2026-12-09T10:09:00.000Z",
      covered: ["p1"],
      shown: [],
      hand: { seed: "hand-one" },
      log: [
        {
          t: 1000,
          role: "tutor",
          text: "Here is a box.",
          tags: [
            {
              name: "board",
              attrs: {},
              at: 0,
              body: JSON.stringify({ ops: [BOX_A] }),
            },
          ],
        },
        { t: 8000, role: "learner", text: "I see." },
        {
          t: 10_000,
          role: "tutor",
          text: "And a second box.",
          tags: [
            {
              name: "board",
              attrs: {},
              at: 0,
              body: JSON.stringify({ ops: [BOX_B] }),
            },
          ],
        },
      ],
    }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.ok(s.view().replay?.playing);
  const from = s.states.length;
  await s.until(() => s.view().phase === "finished", "the recording to end");
  // While it plays (the finished screen after it shows the class as it
  // ended, whole).
  const played = s.states
    .slice(from)
    .filter((state) => state.replay)
    .map(scratchOf)
    .filter((x) => x !== undefined);
  assert.ok(
    played.some(
      (x) =>
        (x.block as unknown as { change: { ops: unknown[] } }).change.ops
          .length === 2,
    ),
    "both changes were played",
  );
  assert.ok(
    played.every((x) => x.handDrawn && !x.handDrawn.settled),
    "played through, every change is drawn in",
  );

  // Jumping past the first change: the board is there whole.
  s.callbacks().onReplay();
  await settle();
  s.callbacks().onSeek(8500);
  await settle();
  const jumped = scratchOf(s.view());
  assert.deepEqual(jumped?.handDrawn, { settled: true });
  assert.equal(
    (jumped!.block as unknown as { change: { ops: unknown[] } }).change.ops
      .length,
    1,
  );
  // Played on from there, the next change is drawn in again.
  const on = s.states.length;
  await s.until(
    () =>
      s.states
        .slice(on)
        .some(
          (state) =>
            (
              scratchOf(state)?.block as unknown as
                { change: { ops: unknown[] } } | undefined
            )?.change.ops.length === 2,
        ),
    "the second change",
  );
  const second = s.states
    .slice(on)
    .map(scratchOf)
    .find(
      (x) =>
        (x?.block as unknown as { change: { ops: unknown[] } } | undefined)
          ?.change.ops.length === 2,
    );
  assert.deepEqual(second?.handDrawn, {});
});

// ---------------------------------------------------------------------------
// Lectures (src/live-series.ts): a topic is taught in classes of about 30
// minutes, each written when the learner reaches it.
// ---------------------------------------------------------------------------

const KEY2 = `${KEY}#L2`;
const KEY3 = `${KEY}#L3`;

/** A stored lecture `n` of the topic. */
function lectureRow(
  n: number,
  last: boolean,
  extra: Partial<LiveClassRecord> = {},
): LiveClassRecord {
  const plan = normalizeClassPlan(lecturePlan(n, last)).plan;
  return readyRecord({
    key: lectureKey(KEY, n),
    title: plan.title,
    plan,
    requestId: `prep-l${n}`,
    ...extra,
  });
}

const finishedLecture = (
  n: number,
  last: boolean,
  extra: Partial<LiveClassRecord> = {},
) =>
  lectureRow(n, last, {
    state: "finished",
    startedAt: `2026-12-0${n}T10:00:00.000Z`,
    finishedAt: `2026-12-0${n}T10:31:00.000Z`,
    covered: ["p1"],
    checks: { c1: { verdict: "partly", answer: "3 I think", at: 5 } },
    ...extra,
  });

/** A preparation that stores lecture `input.lecture.n` with the given plan. */
const prepareLecture =
  (
    s: () => ReturnType<typeof setup>,
    last: (n: number) => boolean = () => true,
  ) =>
  async (input: PrepareLiveClassInput) => {
    const n = input.lecture?.n ?? 1;
    s().prepared.push(input);
    const row = lectureRow(n, last(n));
    s().rows.set(row.key, structuredClone(row));
    return row;
  };

/** Speaks one stretch that ends the class, and waits for the end. */
async function endClass(s: ReturnType<typeof setup>) {
  const turn = s.turns[s.turns.length - 1];
  const bye = "That is all for this class.";
  turn.say(bye, [
    tag("covered", { id: "p1" }, 0),
    tag("end-class", {}, bye.length),
  ]);
  turn.done();
  await s.until(() => s.view().phase === "finished", "the end");
  await settle();
}

test("a finished lecture with more to follow opens by writing the next one, from the earlier ones", async () => {
  const lecture1 = finishedLecture(1, false);
  let s!: ReturnType<typeof setup>;
  s = setup({ stored: lecture1, prepare: prepareLecture(() => s) });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 1);
  const input = s.prepared[0];
  assert.equal(input.lecture?.n, 2);
  // What the next one is written from: lecture 1 as it went.
  const series = input.lecture?.series;
  assert.equal(series?.part, 2);
  assert.deepEqual(
    series?.earlier.map((e) => [e.part, e.title]),
    [[1, "How a queue works"]],
  );
  assert.deepEqual(series?.left, ["Circular buffers", "Queues in a search"]);
  assert.equal(series?.lastLecture.checks[0].verdict, "partly");
  assert.equal(series?.lastLecture.checks[0].answer, "3 I think");
  // A new class: never written over the finished one, which stays.
  assert.equal(input.previous, undefined);
  assert.deepEqual(s.rows.get(KEY), lecture1);
  assert.equal(s.rows.get(KEY2)?.state, "ready");
  // The tutor is told where the class sits in its topic.
  assert.equal(s.opens.length, 1);
  assert.match(s.opens[0].instructions, /This is class 2 of this topic\./);
  assert.match(
    s.opens[0].instructions,
    /Earlier classes covered: How a queue works/,
  );
  // The learner's words go to the plan request only, never the event log.
  assert.doesNotMatch(JSON.stringify(s.events), /3 I think/);
});

test("a lecture that is not the last ends with the next class on offer, never the question", async () => {
  const asked: string[] = [];
  let s!: ReturnType<typeof setup>;
  s = setup({
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
    takeQuestion: (topic) => {
      asked.push(topic.id);
      return undefined;
    },
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared[0].lecture?.n, 1);
  assert.equal(s.prepared[0].lecture?.series, undefined);
  // The first of several: the tutor knows more classes follow.
  assert.match(
    s.opens[0].instructions,
    /This is the first class of this topic\./,
  );
  assert.match(
    s.opens[0].instructions,
    /More classes on this topic follow this one/,
  );
  await endClass(s);
  // Every lecture updates the profile, with its place in the topic; the
  // host is told the topic is not yet taught.
  assert.equal(s.afterClass.length, 1);
  assert.equal((s.afterClass[0] as { lastPart?: boolean }).lastPart, false);
  assert.deepEqual(s.lectureEnds, [{ n: 1, last: false }]);
  const view = s.view();
  assert.equal(view.nextClass, 2);
  assert.equal(view.canTakeQuestion, undefined);
  // "Take the question now" (were it pressed) goes on to the next class.
  assert.equal(s.callbacks().onTakeQuestion?.(), undefined);
  await settle();
  assert.deepEqual(asked, []);
  assert.equal(s.closes(), 0);
  assert.equal(s.prepared.length, 2);
  assert.equal(s.prepared[1].lecture?.n, 2);
  assert.equal(s.prepared[1].lecture?.series?.lastLecture.part, 1);
  assert.equal(s.rows.get(KEY)?.state, "finished", "lecture 1 is kept");
  assert.equal(s.rows.get(KEY2)?.state, "ready");
  assert.match(s.opens[1].instructions, /This is class 2 of this topic\./);
  assert.match(s.opens[1].instructions, /This is the topic's last class\./);
  // The last lecture offers the question.
  await endClass(s);
  assert.deepEqual(s.lectureEnds, [
    { n: 1, last: false },
    { n: 2, last: true },
  ]);
  assert.equal(s.view().nextClass, undefined);
  assert.equal(s.view().canTakeQuestion, true);
});

test("Continue to class N waits for the finished lecture to be stored, then writes the next", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    prepare: prepareLecture(
      () => s,
      () => false,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  assert.equal(s.view().nextClass, 2);
  s.callbacks().onNextClass?.();
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
  assert.equal(s.rows.get(KEY)?.state, "finished");
});

test("a topic whose last lecture is finished opens that lecture's recording", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    lectures: [
      finishedLecture(2, true, {
        log: [{ t: 0, role: "tutor", text: "Hello again." }],
      }),
    ],
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepares(), 0);
  assert.equal(s.prepared.length, 0);
  assert.ok(s.view().replay, "the recording of class 2 plays");
  assert.equal(s.view().title, "Queues, class 2");
});

test("a failure after the last lecture writes one more lecture as a re-teach; earlier ones stay", async () => {
  const lecture1 = finishedLecture(1, false);
  const lecture2 = finishedLecture(2, true);
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lecture1,
    lectures: [lecture2],
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC, { failedAt: Date.parse("2026-12-05T00:00:00Z") });
  await settle();
  assert.equal(s.prepared.length, 1);
  const input = s.prepared[0];
  assert.equal(input.lecture?.n, 3);
  assert.equal(input.previous, undefined);
  assert.deepEqual(
    input.lecture?.series?.earlier.map((e) => e.part),
    [1, 2],
  );
  assert.equal(input.lecture?.series?.lastLecture.part, 2);
  assert.deepEqual(s.rows.get(KEY), lecture1);
  assert.deepEqual(s.rows.get(KEY2), lecture2);
  assert.equal(s.rows.get(KEY3)?.state, "ready");
});

test("a failure before the topic's newest class leaves it as it is", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    lectures: [finishedLecture(2, true)],
  });
  void s.live.open(TOPIC, { failedAt: Date.parse("2026-12-01T00:00:00Z") });
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.view().phase, "finished");
});

test("a ready later lecture opens on its own row, and what is said is kept there", async () => {
  const lecture1 = finishedLecture(1, false);
  const s = setup({ stored: lecture1, lectures: [lectureRow(2, true)] });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.turns.length, 1);
  assert.match(s.opens[0].instructions, /This is class 2 of this topic\./);
  await endClass(s);
  assert.equal(s.rows.get(KEY2)?.state, "finished");
  assert.equal(s.rows.get(KEY2)?.log.length, 1);
  assert.deepEqual(s.rows.get(KEY), lecture1, "lecture 1 untouched");
});

test("Regenerate class rewrites only the open lecture", async () => {
  const lecture1 = finishedLecture(1, false);
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lecture1,
    lectures: [lectureRow(2, true)],
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  await s.live.newClass();
  await settle();
  assert.equal(s.prepared.length, 1);
  assert.equal(s.prepared[0].lecture?.n, 2);
  assert.equal(s.prepared[0].lecture?.series?.part, 2);
  assert.equal(s.prepared[0].previous?.title, "Queues, class 2");
  assert.deepEqual(s.rows.get(KEY), lecture1);
});

test("an earlier lecture can be watched again; it offers no next step and is not rewritten", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    lectures: [lectureRow(2, true)],
    takeQuestion: () => undefined,
  });
  void s.live.open(TOPIC, { lecture: 1 });
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.view().phase, "finished");
  assert.equal(s.view().title, "How a queue works");
  assert.equal(s.view().nextClass, undefined);
  assert.equal(s.view().canTakeQuestion, undefined);
  await s.live.newClass();
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.opens.length, 0);
});

test("with no way to write the next class, a finished lecture opens as its recording", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    canPrepare: () => false,
    takeQuestion: () => undefined,
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.view().phase, "finished");
  assert.equal(s.view().nextClass, undefined);
  assert.equal(s.view().canTakeQuestion, undefined);
});

test("a later lecture is never written blind: unreadable earlier classes fail it, in plain words", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: finishedLecture(1, false),
    failLecturesFrom: 2,
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.view().phase, "failed");
  assert.equal(s.view().error, LIVE_EARLIER_UNREAD);
  assert.ok(s.events.some((e) => e.type === "live-series-read-failed"));
});

test("Cancel on a new later lecture closes, and on a rewritten one goes back to it as it was", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    prepare: (input) =>
      new Promise((_resolve, reject) =>
        input.signal?.addEventListener("abort", () =>
          reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
        ),
      ),
  });
  void s.live.open(TOPIC);
  await settle();
  // Plain words while it is written: the class's number, not its plan.
  assert.equal(s.view().phase, "preparing");
  assert.equal(s.view().title, "Queues, class 2");
  s.callbacks().onCancel();
  await settle();
  assert.equal(s.closes(), 1);
  assert.equal(s.rows.get(KEY)?.state, "finished");

  const lecture2 = lectureRow(2, true);
  const r = setup({
    stored: finishedLecture(1, false),
    lectures: [lecture2],
    prepare: (input) =>
      new Promise((_resolve, reject) =>
        input.signal?.addEventListener("abort", () =>
          reject(new LivePrepareError(LIVE_PREPARE_CANCELLED, true)),
        ),
      ),
  });
  void r.live.open(TOPIC);
  await settle();
  assert.equal(r.turns.length, 1, "class 2 is under way");
  void r.live.newClass();
  await settle();
  r.callbacks().onCancel();
  await settle();
  assert.equal(r.closes(), 0);
  // Back in class 2, not on to a class 3.
  assert.equal(r.opens.length, 2);
  assert.match(r.opens[1].instructions, /This is class 2 of this topic\./);
});

test("the path's helpers read a topic's lectures", () => {
  const lecture1 = finishedLecture(1, false);
  // No live class: the decision reads the scripted class alone.
  assert.equal(liveClassStatus(KEY, []), undefined);
  // A lecture still to come keeps the learner in class.
  assert.deepEqual(liveClassStatus(KEY, [lecture1]), {
    done: false,
    nextLecture: 2,
    lastFinishedAt: lecture1.finishedAt,
  });
  const lecture2 = finishedLecture(2, true);
  assert.deepEqual(liveClassStatus(KEY, [lecture1, lecture2]), {
    done: true,
    lastFinishedAt: lecture2.finishedAt,
  });
  // Which class opens a topic.
  assert.equal(opensAsLive([], true), false);
  assert.equal(
    opensAsLive([lecture1], false),
    true,
    "a recording needs no relay",
  );
  assert.equal(opensAsLive([lectureRow(1, true)], true), true);
  assert.equal(opensAsLive([lectureRow(1, true)], false), false);
  assert.equal(
    opensAsLive(
      [lectureRow(1, true, { state: "failed", plan: undefined })],
      true,
    ),
    false,
    "a failed first class goes through the scripted class, as before",
  );
  assert.equal(
    opensAsLive(
      [lecture1, lectureRow(2, true, { state: "failed", plan: undefined })],
      true,
    ),
    true,
  );
  // A class being prepared over a finished one reads as that one.
  assert.equal(
    opensAsLive(
      [
        lectureRow(1, true, {
          state: "preparing",
          plan: undefined,
          replaces: finishedLecture(1, true),
        }),
      ],
      false,
    ),
    true,
  );
});

// ---------------------------------------------------------------------------
// A topic's classes that cannot be read are never written over
// ---------------------------------------------------------------------------

test("a topic whose classes cannot be read is never written over: a plain retry, and nothing is written", async () => {
  const lecture1 = finishedLecture(1, false);
  const lecture2 = finishedLecture(2, true, {
    log: [{ t: 0, role: "tutor", text: "Hello again." }],
  });
  let slides = 0;
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lecture1,
    lectures: [lecture2],
    failLecturesAt: [1],
    slideClass: () => void slides++,
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 0, "class 1 is not written again");
  assert.equal(s.view().phase, "failed");
  assert.equal(s.view().error, LIVE_CLASSES_UNREAD);
  assert.doesNotMatch(LIVE_CLASSES_UNREAD, /lecture|series|store|error/i);
  assert.equal(s.view().slides, undefined, "no way round it that writes");
  const logged = s.events.find((e) => e.type === "live-series-read-failed");
  // Codes only: never the store's own words.
  assert.deepEqual(logged?.data, { code: "UnknownError", at: "open" });
  assert.equal(
    s.events.some((e) => e.type === "live-read-failed"),
    false,
  );
  // "Regenerate class" writes nothing while the classes cannot be read.
  await s.live.newClass();
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.deepEqual(s.rows.get(KEY), lecture1);
  assert.deepEqual(s.rows.get(KEY2), lecture2);
  assert.equal(slides, 0);
  // Retry reads them again, and the topic opens where the learner was.
  s.callbacks().onRetry();
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.ok(s.view().replay, "class 2's recording plays");
  assert.deepEqual(s.rows.get(KEY), lecture1);
});

test("a read of a topic's classes that misses its stored first class writes nothing", async () => {
  const lecture1 = finishedLecture(1, false);
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lecture1,
    // The list comes back empty while class 1's own row is there.
    lecturesSeen: () => [],
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 0);
  assert.equal(s.view().phase, "failed");
  assert.equal(s.view().error, LIVE_CLASSES_UNREAD);
  assert.deepEqual(
    s.events.find((e) => e.type === "live-series-read-failed")?.data,
    { code: "LIVE_LECTURES_DISAGREE", at: "open" },
  );
  assert.deepEqual(s.rows.get(KEY), lecture1);
});

test("a topic with no class at all still gets its first one", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({ prepare: prepareLecture(() => s) });
  void s.live.open(TOPIC);
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1],
  );
});

// ---------------------------------------------------------------------------
// The next class is written from the profile the finished one updated
// ---------------------------------------------------------------------------

test("Continue to class N waits for the finished class's profile update before writing the next", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  assert.equal(s.afterClass.length, 1);
  assert.equal(s.view().nextClass, 2);
  s.callbacks().onNextClass?.();
  await settle();
  // The tutor covers the wait on the class screen, not a progress message;
  // a second press does nothing more.
  assert.equal(s.view().phase, "preparing");
  assert.equal(s.view().title, `${TOPIC.name}, class 2`);
  assert.ok(LIVE_PREPARING_LINES.includes(s.view().waiting!.text));
  s.callbacks().onNextClass?.();
  await settle();
  assert.equal(s.prepared.length, 1, "class 2 is not written yet");
  s.heldAfterClass[0]();
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
});

test("Continue to class N waits for the profile update only so long, then writes the next", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onNextClass?.();
  await settle();
  await s.advance(LIVE_PROFILE_WAIT_MS - 1000);
  assert.equal(s.prepared.length, 1);
  await s.advance(2000);
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
});

test("closing while Continue to class N waits writes nothing", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onNextClass?.();
  await settle();
  s.callbacks().onClose();
  s.heldAfterClass[0]();
  await settle();
  assert.equal(s.prepared.length, 1);
  assert.equal(s.live.isOpen(), false);
});

test("Regenerate class does nothing while Continue to class N waits, and Continue still goes on", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onNextClass?.();
  await settle();
  assert.equal(s.view().phase, "preparing");
  await s.live.newClass();
  await settle();
  assert.equal(s.prepared.length, 1, "nothing is rewritten while it waits");
  assert.equal(s.view().phase, "preparing");
  s.heldAfterClass[0]();
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
});

test("reopening a topic just after a class finished waits for its profile update before writing the next", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onClose();
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.prepared.length, 1, "class 2 is not written yet");
  assert.equal(s.view().phase, "preparing");
  // The tutor covers this wait too.
  assert.ok(LIVE_PREPARING_LINES.includes(s.view().waiting!.text));
  assert.equal(s.view().title, `${TOPIC.name}, class 2`);
  s.heldAfterClass[0]();
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
});

test("reopening waits for the profile update only so long", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onClose();
  void s.live.open(TOPIC);
  await settle();
  await s.advance(LIVE_PROFILE_WAIT_MS - 1000);
  assert.equal(s.prepared.length, 1);
  await s.advance(2000);
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [1, 2],
  );
  // Once it is done, a later opening does not wait for it again.
  s.heldAfterClass[0]();
  await settle();
});

test("closing while a reopened topic waits for the profile update writes nothing", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    holdAfterClass: true,
    prepare: prepareLecture(
      () => s,
      (n) => n >= 2,
    ),
  });
  void s.live.open(TOPIC);
  await settle();
  await endClass(s);
  s.callbacks().onClose();
  void s.live.open(TOPIC);
  await settle();
  s.callbacks().onClose();
  s.heldAfterClass[0]();
  await settle();
  await s.advance(LIVE_PROFILE_WAIT_MS + 1000);
  assert.equal(s.prepared.length, 1);
  assert.equal(s.live.isOpen(), false);
});

// ---------------------------------------------------------------------------
// A class written after a failed test is taught again in full
// ---------------------------------------------------------------------------

const RETEACH_LINE = /teaches unresolved points from the lesson plan in full/;
const RECALL_ONLY = /do not teach again what they covered/;

test("a class written after a failed test tells the tutor it is a re-teach, now and on reopening", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: finishedLecture(1, false),
    lectures: [finishedLecture(2, true)],
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC, { failedAt: Date.parse("2026-12-05T00:00:00Z") });
  await settle();
  assert.equal(s.prepared[0].lecture?.n, 3);
  assert.match(s.opens[0].instructions, RETEACH_LINE);
  assert.doesNotMatch(s.opens[0].instructions, RECALL_ONLY);

  // The page is opened again on that class: the stored lectures say so.
  const r = setup({
    stored: finishedLecture(1, false),
    lectures: [finishedLecture(2, true), lectureRow(3, true)],
  });
  void r.live.open(TOPIC);
  await settle();
  assert.equal(r.prepared.length, 0);
  assert.match(r.opens[0].instructions, /This is class 3 of this topic\./);
  assert.match(r.opens[0].instructions, RETEACH_LINE);
  assert.doesNotMatch(r.opens[0].instructions, RECALL_ONLY);
});

/** Lectures 1 to 19 of the topic, finished, none of them its last. */
const nineteenFinished = () =>
  Array.from({ length: 19 }, (_, i) =>
    finishedLecture(i + 1, false, {
      startedAt: "2026-12-01T10:00:00.000Z",
      finishedAt: "2026-12-01T10:31:00.000Z",
    }),
  );

/** A preparation that stores lecture n, marked as a re-teach when asked. */
const prepareMarked =
  (s: () => ReturnType<typeof setup>) =>
  async (input: PrepareLiveClassInput) => {
    const n = input.lecture?.n ?? 1;
    s().prepared.push(input);
    const row = lectureRow(
      n,
      true,
      input.lecture?.reteach ? { reteach: true } : {},
    );
    s().rows.set(row.key, structuredClone(row));
    return row;
  };

test("a class not yet finished, rewritten in place after a failed test, is a re-teach, now and after a reload", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lectureRow(1, true),
    prepare: prepareMarked(() => s),
  });
  void s.live.open(TOPIC, { failedAt: Date.parse("2026-12-10T00:00:00Z") });
  await settle();
  assert.equal(s.prepared[0].lecture?.n, 1);
  assert.equal(s.prepared[0].lecture?.reteach, true);
  assert.match(s.opens[0].instructions, RETEACH_LINE);
  // The first class has no earlier classes to speak of.
  assert.doesNotMatch(s.opens[0].instructions, /After the earlier classes/);
  assert.match(s.opens[0].instructions, /already been taught this topic/);

  // Opened again after a reload: the row says so.
  const r = setup({ stored: lectureRow(1, true, { reteach: true }) });
  void r.live.open(TOPIC);
  await settle();
  assert.equal(r.prepared.length, 0);
  assert.match(r.opens[0].instructions, RETEACH_LINE);
});

test("class 20 rewritten in place after a failed test is a re-teach, now and after a reload", async () => {
  const rows = nineteenFinished();
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: rows[0],
    lectures: [
      ...rows.slice(1),
      finishedLecture(20, true, {
        startedAt: "2026-12-01T11:00:00.000Z",
        finishedAt: "2026-12-01T11:31:00.000Z",
      }),
    ],
    prepare: prepareMarked(() => s),
  });
  void s.live.open(TOPIC, { failedAt: Date.parse("2026-12-05T00:00:00Z") });
  await settle();
  assert.equal(s.prepared[0].lecture?.n, 20);
  assert.equal(s.prepared[0].lecture?.reteach, true);
  assert.match(s.opens[0].instructions, RETEACH_LINE);

  const reloaded = setup({
    stored: rows[0],
    lectures: [...rows.slice(1), lectureRow(20, true, { reteach: true })],
  });
  void reloaded.live.open(TOPIC);
  await settle();
  assert.match(reloaded.opens[0].instructions, RETEACH_LINE);
  assert.doesNotMatch(reloaded.opens[0].instructions, RECALL_ONLY);

  // Without the mark it is an ordinary class 20.
  const plain = setup({
    stored: rows[0],
    lectures: [...rows.slice(1), lectureRow(20, true)],
  });
  void plain.live.open(TOPIC);
  await settle();
  assert.doesNotMatch(plain.opens[0].instructions, RETEACH_LINE);
});

test("a re-teach written again with Regenerate class, or retried after it failed, stays a re-teach", async () => {
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: lectureRow(1, true, { reteach: true }),
    prepare: prepareMarked(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  await s.live.newClass();
  await settle();
  assert.equal(s.prepared[0].lecture?.reteach, true);

  // A re-teach whose writing failed is written again as one.
  let f!: ReturnType<typeof setup>;
  f = setup({
    stored: lectureRow(1, true, {
      state: "failed",
      plan: undefined,
      error: "No.",
      reteach: true,
    }),
    prepare: prepareMarked(() => f),
  });
  void f.live.open(TOPIC);
  await settle();
  assert.equal(f.prepared[0].lecture?.reteach, true);

  // An ordinary class written again is not.
  let o!: ReturnType<typeof setup>;
  o = setup({ stored: lectureRow(1, true), prepare: prepareMarked(() => o) });
  void o.live.open(TOPIC);
  await settle();
  await o.live.newClass();
  await settle();
  assert.equal(o.prepared[0].lecture?.reteach, undefined);
});

test("an ordinary next class is not a re-teach", async () => {
  const s = setup({
    stored: finishedLecture(1, false),
    lectures: [lectureRow(2, true)],
  });
  void s.live.open(TOPIC);
  await settle();
  assert.match(s.opens[0].instructions, /This is class 2 of this topic\./);
  assert.doesNotMatch(s.opens[0].instructions, RETEACH_LINE);
  assert.match(s.opens[0].instructions, RECALL_ONLY);
});

// ---------------------------------------------------------------------------
// A rewrite the page left behind
// ---------------------------------------------------------------------------

test("a finished class with more to follow, left half-rewritten, is shown again rather than moved past", async () => {
  const old = finishedLecture(1, false);
  let s!: ReturnType<typeof setup>;
  s = setup({
    stored: {
      ...lectureRow(1, false, {
        state: "preparing",
        requestId: "half",
        plan: undefined,
      }),
      replaces: old,
    },
    prepare: prepareLecture(() => s),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.ok(s.events.some((e) => e.type === "live-class-put-back"));
  assert.equal(s.prepared.length, 0, "class 2 is not written behind its back");
  assert.deepEqual(s.rows.get(KEY), old);
  assert.equal(s.rows.get(KEY2), undefined);
  assert.equal(s.view().phase, "finished");
  assert.equal(s.view().nextClass, 2);
  // The learner goes on when they choose to.
  s.callbacks().onNextClass?.();
  await settle();
  assert.deepEqual(
    s.prepared.map((p) => p.lecture?.n),
    [2],
  );
});

// ---------------------------------------------------------------------------
// Slides made during the class
// ---------------------------------------------------------------------------

const SLIDE_TABLE = {
  id: "y1",
  title: "Enqueue 3, 7 then dequeue",
  block: {
    kind: "table" as const,
    columns: ["Call", "Front"],
    rows: [
      ["enqueue 3", "3"],
      ["enqueue 7", "3"],
      ["dequeue", "7"],
    ],
  },
  facts: ["Dequeue removes the item at the front."],
};

/** A slide maker the test answers by hand. */
function slideMaker() {
  const asked: {
    input: Parameters<NonNullable<LiveClassHost["makeSlide"]>>[1];
    options: Parameters<NonNullable<LiveClassHost["makeSlide"]>>[2];
    resolve(slide: unknown): void;
    reject(error: unknown): void;
  }[] = [];
  const make = ((
    _host: unknown,
    input: (typeof asked)[number]["input"],
    options: (typeof asked)[number]["options"],
  ) =>
    new Promise((resolve, reject) => {
      asked.push({ input, options, resolve, reject });
      options?.signal?.addEventListener("abort", () =>
        reject(new LiveSlideError("STOPPED")),
      );
    })) as unknown as NonNullable<LiveClassHost["makeSlide"]>;
  /** Finishes the newest ask with SLIDE_TABLE (as `id`). */
  const finish = (over: Record<string, unknown> = {}) => {
    const last = asked[asked.length - 1];
    last.resolve({
      ...SLIDE_TABLE,
      id: last.input.id,
      about: last.input.ask.brief,
      askedAt: 1000,
      readyAt: 2000,
      ...over,
    });
  };
  return { make, asked, finish };
}

const slideTag = (
  id: string,
  body = "a table tracing enqueue 3, enqueue 7, dequeue",
  attrs: Record<string, string> = {},
): ReplyTag => ({
  name: "slide",
  attrs: { id, because: "mixes up front and back", ...attrs },
  at: 0,
  body,
});
const ASK = "Let me make a slide for that; it takes about a minute.";

test("a slide is asked for when the voice reaches its tag, made while the learner waits, and put up by the tutor", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  assert.match(s.opens[0].instructions, /\nSLIDES\n/);
  s.turns[0].say(ASK, [slideTag("y1"), tag("wait", { for: "y1" }, ASK.length)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the slide to be asked for");
  const { input } = maker.asked[0];
  assert.equal(input.id, "y1");
  assert.equal(input.point, "p1", "the point in progress");
  assert.deepEqual(input.ask, {
    brief: "a table tracing enqueue 3, enqueue 7, dequeue",
    because: "mixes up front and back",
  });
  assert.deepEqual(input.asked, []);
  assert.equal(input.rowKey, KEY);
  // The card is up where the slide will be.
  const card = () => s.view().shown.find((x) => x.id === "y1");
  assert.equal(card()?.making?.state, "making");
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-asked" &&
        JSON.stringify(e.data) === JSON.stringify({ turn: 1, id: "y1" }),
    ),
  );
  assert.deepEqual(card()?.making, { state: "making" }, "no progress on it");
  await s.until(() => s.view().phase === "listening", "the wait for it");
  // Waiting for a slide is not silence: a long wait asks nothing.
  await s.advance(90_000);
  assert.equal(s.turns.length, 1);

  maker.finish();
  await settle();
  // The tutor was waiting for it: told at once.
  assert.equal(s.turns.length, 2);
  const note = s.turns[1].note;
  assert.match(
    note,
    /\[slide y1 is ready: table, "Enqueue 3, 7 then dequeue"; it holds: '/,
  );
  assert.match(note, /\[parts of y1: /);
  assert.doesNotMatch(note, /slides left/, "there is no count of slides");
  assert.doesNotMatch(note, /learner silent/);
  assert.equal(card()?.making?.state, "ready");
  // Stored with the class, once, and written down in the log.
  await settle();
  assert.equal(s.row()!.made?.[0].id, "y1");
  assert.deepEqual(
    s.row()!.log.flatMap((e) => (e.slide ? [e.slide.state] : [])),
    ["making", "ready"],
  );
  const asking = s
    .row()!
    .log.find((e) => e.tags?.some((t) => t.name === "slide"))!;
  assert.deepEqual(asking.tags![0].attrs, {
    id: "y1",
    because: "mixes up front and back",
    for: "p1",
  });
  assert.equal(asking.tags![0].body, input.ask.brief);

  // Put up: the card becomes the slide, and its parts are not listed again.
  const here = "Here it is.";
  s.turns[1].say(here, [tag("show", { id: "y1" }, 0)]);
  s.turns[1].say("See the front.", [tag("wait", { s: "20" }, 14)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the next wait");
  const up = card()!;
  assert.equal(up.making, undefined);
  assert.equal(up.title, SLIDE_TABLE.title);
  assert.deepEqual(up.made, { canPutAway: true });
  s.callbacks().onSay("got it");
  await settle();
  assert.match(s.turns[2].note, /\[on screen: y1\]/);
  assert.doesNotMatch(s.turns[2].note, /\[parts of y1/);

  // The learner puts it away.
  s.callbacks().onPutAway?.("y1");
  assert.equal(card(), undefined);
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-gone" &&
        JSON.stringify(e.data) === JSON.stringify({ id: "y1", by: "learner" }),
    ),
  );
  // Diagnostics carry codes and numbers only: never the ask.
  for (const e of s.events.filter((e) => e.type.startsWith("live-slide")))
    assert.doesNotMatch(JSON.stringify(e.data ?? ""), /enqueue|front/);
});

test("a photo slide with no usable photo tells the tutor to describe it, not that it was refused", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  s.turns[0].say("While it is made, look at the code.", [
    tag("wait", { s: "20" }, 10),
  ]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the slide");
  await s.until(() => s.view().phase === "listening", "the wait");
  maker.asked[0].reject(
    new LiveSlideError("NO_PHOTO", "No picture was found (none)."),
  );
  await settle();
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-failed" &&
        (e.data as { code: string }).code === "NO_PHOTO",
    ),
  );
  const told = s.turns[s.turns.length - 1].note;
  assert.match(
    told,
    /\[slide y1 could not be made \(no usable photo of it was found\); describe it in words/,
  );
  assert.doesNotMatch(told, /no good slide could be made/);
});

test("Stop, a failure and the tutor's hide each end a slide", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  s.turns[0].say("While it is made, look at the code.", [
    tag("wait", { s: "20" }, 10),
  ]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the first slide");
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onStopSlide?.("y1");
  await settle();
  assert.equal(maker.asked[0].options?.signal?.aborted, true);
  const card = () => s.view().shown.find((x) => x.id === "y1");
  // Stopped, not failed: it just goes, and nothing says it could not be made.
  assert.equal(card(), undefined);
  // The learner was only waiting: the tutor is told at once.
  assert.equal(s.turns.length, 2);
  const told = s.turns[1].note;
  assert.match(
    told,
    /\[slide y1 could not be made \(the learner stopped it\); carry on/,
  );

  // A writer that stopped making progress.
  const t = s.turns[s.turns.length - 1];
  t.say(ASK, [slideTag("y2")]);
  t.say("Meanwhile.", [tag("wait", { s: "30" }, 10)]);
  t.done();
  await s.until(() => maker.asked.length === 2, "the second slide");
  await s.advance(20_000);
  maker.asked[1].reject(new LiveSlideError("STALLED"));
  await settle();
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-failed" &&
        (e.data as { code: string }).code === "STALLED",
    ),
  );
  assert.equal(s.turns.length, 3, "told at once again");
  const failed = () => s.view().shown.find((x) => x.id === "y2");
  assert.equal(failed()?.making?.state, "failed");
  await s.advance(4100);
  assert.equal(failed(), undefined, "the failure card goes after a moment");
  const later = s.turns[2].note;
  assert.match(
    later,
    /\[slide y2 could not be made \(it stopped making progress\)/,
  );

  // The tutor's hide stops one being made; y2 cannot be asked again.
  const u = s.turns[s.turns.length - 1];
  u.say(ASK, [slideTag("y2"), slideTag("y3")]);
  u.say("Never mind.", [
    tag("hide", { id: "y3" }, 0),
    tag("wait", { s: "20" }, 11),
  ]);
  u.done();
  await s.until(() => s.view().phase === "listening", "the third wait");
  assert.equal(maker.asked.length, 3);
  assert.equal(maker.asked[2].input.id, "y3");
  assert.equal(maker.asked[2].options?.signal?.aborted, true);
  s.callbacks().onSay("fine");
  await settle();
  const last = s.turns[s.turns.length - 1].note;
  assert.match(last, /y2 was already used/);
  // The tutor dropped it itself: it is not told the learner stopped it, and
  // the learner sees no failure card.
  assert.doesNotMatch(last, /slide y3 could not be made/);
  assert.doesNotMatch(last, /slides left/);
  assert.equal(
    s.view().shown.some((x) => x.id === "y3"),
    false,
    "no card for the tutor's own cancel",
  );
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-failed" &&
        JSON.stringify(e.data).includes('"by":"tutor"') &&
        (e.data as { id: string }).id === "y3",
    ),
  );
  assert.deepEqual(
    s
      .row()!
      .log.flatMap((e) => (e.slide ? [`${e.slide.id}:${e.slide.state}`] : [])),
    [
      "y1:making",
      "y1:failed",
      "y2:making",
      "y2:failed",
      "y3:making",
      "y3:failed",
    ],
  );
});

test("slides asked back to back are made one after another, one asked during a check waits for its verdict, and none are made when the relay does not make them", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  s.turns[0].say("And another.", [
    slideTag("y2", "the same queue drawn as a row of boxes"),
    tag("wait", { s: "20" }, 12),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  // Never refused: y2 waits its turn. One placeholder is enough.
  assert.equal(maker.asked.length, 1, "one is made at a time");
  const state = (id: string) =>
    s.view().shown.find((x) => x.id === id)?.making?.state;
  assert.equal(state("y1"), "making");
  assert.equal(state("y2"), undefined);
  await s.advance(3000);
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[1].note, /was dropped/);
  assert.match(
    s.turns[1].note,
    /\[slide y1 is being made: \d:\d\d so far; not on screen yet\]\n\[slide y2 is waiting to be made after y1: asked \d:\d\d ago; not on screen yet\]/,
  );
  // y1 is done: y2 is started, and is written knowing y1.
  maker.finish();
  await settle();
  assert.equal(maker.asked.length, 2);
  assert.equal(maker.asked[1].input.id, "y2");
  assert.deepEqual(
    maker.asked[1].input.onScreen.map((x) => x.id),
    ["y1"],
  );
  assert.equal(state("y1"), "ready");
  assert.equal(state("y2"), "making");
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-started" &&
        (e.data as { id: string }).id === "y2",
    ),
  );

  // A check is opened: a made slide is not shown while it is open, but a
  // slide asked for meanwhile is still made (after y2), and every card says
  // it goes up once the question is answered.
  const q = "What is at the front now?";
  s.turns[1].say(q, [
    tag("check", { id: "c1" }, 0),
    tag("show", { id: "y1" }, q.length),
    slideTag("y3", "a queue at a bus stop"),
    tag("wait", { s: "20" }, q.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "check", "the check");
  assert.equal(maker.asked.length, 2);
  assert.equal(state("y3"), undefined);
  for (const id of ["y1", "y2"])
    assert.equal(
      s.view().shown.find((x) => x.id === id)?.making?.afterCheck,
      true,
      id,
    );
  maker.finish();
  await settle();
  assert.equal(maker.asked.length, 3, "y3 is started once y2 is done");
  assert.ok(maker.asked[2].input.asked.includes("c1"));
  assert.equal(state("y2"), "ready");
  s.callbacks().onAnswer("c1", "seven");
  await settle();
  const during = s.turns[2].note;
  assert.match(
    during,
    /slide made during the class could give the answer away/,
  );
  assert.doesNotMatch(during, /a new slide could give the answer away/);
  assert.match(
    during,
    /\[slide y1 is ready but cannot be shown until check c1 has its verdict/,
  );
  assert.match(
    during,
    /\[slide y2 is ready but cannot be shown until check c1 has its verdict/,
  );
  assert.match(during, /\[slide y3 is being made/);
  // The verdict: the held-back slides are told again, once, as showable.
  const v = "Right, seven is at the front.";
  s.turns[2].say(v, [
    tag("verdict", { check: "c1", value: "right" }, v.length),
    tag("wait", { s: "20" }, v.length),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "after the verdict");
  assert.equal(
    s.view().shown.find((x) => x.id === "y1")?.making?.afterCheck,
    undefined,
  );
  s.callbacks().onSay("ok");
  await settle();
  const after = s.turns[3].note;
  assert.match(after, /\[slide y1 is ready: table/);
  assert.match(after, /\[slide y2 is ready: table/);
  assert.doesNotMatch(after, /cannot be shown until/);
  assert.doesNotMatch(after, /\[parts of y1/, "its parts were told already");
  s.callbacks().onSay("and?");
  await settle();
  assert.doesNotMatch(s.turns[4].note, /\[slide y1 is ready/, "told once");

  const off = setup({ makeSlide: maker.make });
  void off.live.open(TOPIC);
  await settle();
  assert.match(off.opens[0].instructions, /<slide> is NOT AVAILABLE/);
  off.turns[0].say(ASK, [slideTag("y1"), tag("wait", { s: "20" }, ASK.length)]);
  off.turns[0].done();
  await off.until(() => off.view().phase === "listening", "the wait");
  assert.equal(maker.asked.length, 3, "nothing is asked of a relay without it");
  off.callbacks().onSay("ok");
  await settle();
  assert.match(off.turns[1].note, /new slides cannot be made in this class/);
});

test("a class has no slide limit; a slide waiting its turn can be waited for, the learner's Stop and pause stop them all, and the tutor can drop one", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  const state = (id: string) =>
    s.view().shown.find((x) => x.id === id)?.making?.state;
  // Five slides, one after another: none is refused.
  for (let n = 1; n <= 5; n++) {
    const t = s.turns[s.turns.length - 1];
    t.say(ASK, [
      slideTag(`y${n}`, `a queue trace number ${n}`),
      tag("wait", { for: `y${n}` }, ASK.length),
    ]);
    t.done();
    await s.until(() => maker.asked.length === n, `slide ${n}`);
    maker.finish();
    await s.until(() => s.turns.length === n + 1, `the note for slide ${n}`);
    assert.match(s.turns[n].note, new RegExp(`\\[slide y${n} is ready`));
    assert.doesNotMatch(s.turns[n].note, /was dropped/);
  }
  assert.equal(s.row()!.made?.length, 5);

  // Three asked at once; the tutor waits for the last of them.
  const t = s.turns[s.turns.length - 1];
  t.say(ASK, [
    slideTag("y6", "a stack beside the queue"),
    slideTag("y7", "a deque with both ends marked"),
    slideTag("y8", "a ring buffer of four cells"),
    tag("wait", { for: "y8" }, ASK.length),
  ]);
  t.done();
  await s.until(() => s.view().phase === "listening", "the wait for y8");
  assert.equal(maker.asked.length, 6);
  // One placeholder for the three of them.
  assert.deepEqual(["y6", "y7", "y8"].map(state), [
    "making",
    undefined,
    undefined,
  ]);
  const turns = s.turns.length;
  // y6 is done: the wait is for y8, so the tutor is not told yet.
  maker.finish();
  await settle();
  assert.equal(maker.asked.length, 7);
  assert.equal(maker.asked[6].input.id, "y7");
  assert.equal(state("y7"), "making");
  assert.equal(s.turns.length, turns, "the wait for y8 goes on");
  // The learner's Stop gives up every slide on its way, in one note.
  s.callbacks().onStopSlide?.("y7");
  await settle();
  assert.equal(maker.asked[6].options?.signal?.aborted, true);
  assert.equal(maker.asked.length, 7, "y8 is not started");
  assert.deepEqual(["y7", "y8"].map(state), [undefined, undefined]);
  assert.equal(s.turns.length, turns + 1, "the wait is over");
  const told = s.turns[turns].note;
  assert.match(told, /\[slide y6 is ready/);
  assert.match(told, /\[slide y7 could not be made \(the learner stopped it\)/);
  assert.match(told, /\[slide y8 could not be made \(the learner stopped it\)/);

  // The tutor drops one waiting its turn; pause stops the rest.
  const u = s.turns[s.turns.length - 1];
  u.say(ASK, [
    slideTag("y9", "a queue of print jobs"),
    slideTag("y10", "a queue of network packets"),
    slideTag("y11", "a queue of customers"),
  ]);
  u.say("Never mind the packets.", [
    tag("hide", { id: "y10" }, 0),
    tag("wait", { s: "20" }, 10),
  ]);
  u.done();
  await s.until(() => s.view().phase === "listening", "the last wait");
  assert.equal(state("y10"), undefined, "no card for the tutor's own drop");
  assert.equal(state("y9"), "making");
  s.callbacks().onPause();
  assert.equal(maker.asked[7].options?.signal?.aborted, true);
  assert.equal(maker.asked.length, 8, "nothing more is started while paused");
  await settle();
  const told2 = () => s.view().shown.map((x) => x.id);
  assert.deepEqual(
    told2().filter((id) => ["y9", "y11"].includes(id)),
    [],
    "stopped by the pause: nothing says they could not be made",
  );
  assert.deepEqual(
    s
      .row()!
      .log.flatMap((e) => (e.slide ? [`${e.slide.id}:${e.slide.state}`] : []))
      .slice(-6),
    [
      "y9:making",
      "y10:making",
      "y11:making",
      "y10:failed",
      "y9:failed",
      "y11:failed",
    ],
  );
});

test("teaching past the point a slide served takes it away after a turn, and a newer slide replaces it", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1"), tag("wait", { for: "y1" }, ASK.length)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the slide");
  maker.finish();
  await s.until(() => s.turns.length === 2, "the ready note");
  const shownIds = () => s.view().shown.map((x) => x.id);
  // Shown and moved past in the same turn: it stays for now.
  s.turns[1].say("Here.", [
    tag("show", { id: "y1" }, 0),
    tag("covered", { id: "p1" }, 5),
  ]);
  s.turns[1].say("On we go.", [
    tag("covered", { id: "p2" }, 9),
    tag("wait", { s: "20" }, 9),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(shownIds(), ["y1"], "up for less than a turn");
  s.callbacks().onSay("ok");
  await settle();
  // A later turn covers a later point: it has done its work.
  s.turns[2].say("Costs now.", [
    tag("covered", { id: "p3" }, 0),
    tag("wait", { s: "20" }, 10),
  ]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the next wait");
  assert.deepEqual(shownIds(), []);
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-gone" &&
        (e.data as { by: string }).by === "moved-on",
    ),
  );
  // It can be put up again; a newer slide takes its place.
  s.callbacks().onSay("show me again");
  await settle();
  s.turns[3].say("Again.", [
    tag("show", { id: "y1" }, 0),
    slideTag("y2", "a picture", { for: "p3" }),
  ]);
  s.turns[3].say("Wait.", [tag("wait", { for: "y2" }, 5)]);
  s.turns[3].done();
  await s.until(() => maker.asked.length === 2, "the second slide");
  assert.equal(maker.asked[1].input.point, "p3");
  assert.deepEqual(
    maker.asked[1].input.onScreen.map((x) => x.id),
    ["y1"],
    "it is told what is up",
  );
  maker.finish({ title: "Second" });
  await s.until(() => s.turns.length === 5, "the second ready note");
  s.turns[4].say("Look.", [
    tag("show", { id: "y2" }, 0),
    tag("wait", { s: "20" }, 5),
  ]);
  s.turns[4].done();
  await s.until(() => s.view().phase === "listening", "the last wait");
  assert.deepEqual(shownIds(), ["y2"]);
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-slide-gone" &&
        JSON.stringify(e.data) === JSON.stringify({ id: "y1", by: "replaced" }),
    ),
  );
  await settle();
  assert.deepEqual(
    s.row()!.made?.map((m) => m.id),
    ["y1", "y2"],
    "a slide taken away stays in the record",
  );
});

const madeRow = (over: Partial<LiveClassRecord> = {}) =>
  readyRecord({
    startedAt: "2026-12-09T10:01:00.000Z",
    shown: ["y1"],
    made: [
      {
        ...SLIDE_TABLE,
        about: "a table tracing enqueue 3, enqueue 7, dequeue",
        askedAt: 2000,
        readyAt: 30_000,
      },
    ],
    log: [
      {
        t: 1000,
        role: "tutor",
        text: ASK,
        tags: [
          {
            name: "slide",
            attrs: { id: "y1", because: "mixes up", for: "p1" },
            at: 0,
            body: "a table tracing enqueue 3, enqueue 7, dequeue",
          },
        ],
      },
      {
        t: 2000,
        role: "note",
        text: "Slide y1: making.",
        slide: { id: "y1", state: "making" },
      },
      {
        t: 30_000,
        role: "note",
        text: "Slide y1: ready.",
        slide: { id: "y1", state: "ready" },
      },
      {
        t: 31_000,
        role: "tutor",
        text: "Here it is.",
        tags: [{ name: "show", attrs: { id: "y1" }, at: 0 }],
      },
      { t: 40_000, role: "learner", text: "Can I see another?" },
      {
        t: 41_000,
        role: "tutor",
        text: ASK,
        tags: [
          {
            name: "slide",
            attrs: { id: "y2", because: "b", for: "p1" },
            at: 0,
            body: "another",
          },
        ],
      },
      {
        t: 42_000,
        role: "note",
        text: "Slide y2: making.",
        slide: { id: "y2", state: "making" },
      },
      { t: 60_000, role: "learner", text: "Still there?" },
    ],
    ...over,
  });

test("a class picked up again has its made slides and gives up one nobody is making", async () => {
  const maker = slideMaker();
  const s = await started({
    slides: true,
    makeSlide: maker.make,
    stored: madeRow(),
  });
  const y1 = s.view().shown.find((x) => x.id === "y1");
  assert.equal(y1?.title, SLIDE_TABLE.title);
  assert.equal(y1?.making, undefined);
  assert.equal(
    s.view().shown.some((x) => x.id === "y2"),
    false,
    "no card for work nobody is doing",
  );
  const note = s.turns[0].note;
  // The restarted tutor is told the slides it has, and the one given up.
  assert.match(note, /\[slide y1 is ready: table/);
  assert.match(note, /\[parts of y1: /);
  assert.match(note, /\[slide y2 could not be made \(the learner stopped it\)/);
  assert.doesNotMatch(note, /slides left/);
  assert.equal(maker.asked.length, 0);
  await settle();
  const states = s
    .row()!
    .log.flatMap((e) => (e.slide ? [`${e.slide.id}:${e.slide.state}`] : []));
  assert.deepEqual(states, ["y1:making", "y1:ready", "y2:making", "y2:failed"]);
  // Its parts can be marked and it can be hidden like any exhibit.
  s.turns[0].say("Gone.", [
    tag("hide", { id: "y1" }, 0),
    slideTag("y1"),
    tag("wait", { s: "20" }, 5),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.view().shown.length, 0);
  s.callbacks().onSay("ok");
  await settle();
  assert.match(s.turns[1].note, /y1 was already used/);
});

test("a recording shows the card where the slide was asked for, then the slide, and seeking agrees", async () => {
  const row = madeRow({
    state: "finished",
    finishedAt: "2026-12-09T10:20:00.000Z",
    shown: [],
  });
  row.log = row.log.slice(0, 5);
  const s = setup({ stored: row });
  void s.live.open(TOPIC);
  await settle();
  const from = s.states.length;
  await s.until(() => s.view().phase === "finished", "the recording to end");
  const seen: string[] = [];
  for (const state of s.states.slice(from)) {
    const ids = state.shown
      .map((x) =>
        x.making
          ? `${x.id}:${x.making.state}${x.making.recorded ? "*" : ""}`
          : x.id,
      )
      .join("+");
    if (seen[seen.length - 1] !== ids) seen.push(ids);
  }
  assert.deepEqual(seen, ["", "y1:making*", "y1:ready*", "y1", ""]);
  // Seeking into the wait shows the card; past the show, the slide.
  s.callbacks().onReplay();
  await settle();
  s.callbacks().onSeek(2500);
  await settle();
  assert.equal(s.view().shown[0]?.making?.state, "making");
  assert.equal(s.view().shown[0]?.making?.recorded, true);
  s.callbacks().onSeek(35_000);
  await settle();
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["y1"],
  );
  assert.deepEqual(s.view().shown[0].made, { canPutAway: false });
});

test("a slide being made is given up on pause and when the page goes, and never interrupts a learner who is typing", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  s.turns[0].say("What do you think?", [tag("wait", { s: "60" }, 18)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  // The learner is typing: the news waits for their turn.
  s.callbacks().onTyping?.();
  maker.finish();
  await settle();
  assert.equal(s.turns.length, 1);
  s.callbacks().onSay("my answer");
  await settle();
  assert.match(s.turns[1].note, /\[slide y1 is ready/);

  // Paused: the slide being made stops.
  s.turns[1].say(ASK, [slideTag("y2", "the same queue drawn as a row")]);
  s.turns[1].say("Think it over.", [tag("wait", { s: "60" }, 14)]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the second wait");
  assert.equal(maker.asked.length, 2);
  s.callbacks().onPause();
  assert.equal(maker.asked[1].options?.signal?.aborted, true);
  s.callbacks().onResume();
  await settle();
  s.callbacks().onSay("back");
  await settle();
  assert.match(
    s.turns[s.turns.length - 1].note,
    /\[slide y2 could not be made \(the learner stopped it\)/,
  );

  // The page goes away: given up and written down.
  const t = s.turns[s.turns.length - 1];
  t.say(ASK, [slideTag("y3", "a queue of three people at a till")]);
  t.done();
  await s.until(() => maker.asked.length === 3, "the third slide");
  s.pageHide();
  await settle();
  assert.equal(maker.asked[2].options?.signal?.aborted, true);
  assert.deepEqual(s.row()!.log.at(-1)?.slide, { id: "y3", state: "failed" });
});

test("a class picked up with a made slide not yet put up shows it waiting", async () => {
  const row = madeRow({ shown: [] });
  row.log = row.log.slice(0, 3);
  const s = await started({ slides: true, stored: row });
  assert.deepEqual(
    s.view().shown.map((x) => [x.id, x.making?.state]),
    [["y1", "ready"]],
  );
  assert.match(s.turns[0].note, /\[slide y1 is ready/);
});

// --- slide review fixes -----------------------------------------------------

test("a wait for a slide that ended before the voice reached it is a good ending, made or not", async () => {
  for (const end of ["fail", "finish"] as const) {
    const maker = slideMaker();
    const s = await started({ slides: true, makeSlide: maker.make });
    s.turns[0].say(ASK, [slideTag("y1")]);
    s.turns[0].say("Meanwhile here is the idea at length.", [
      tag("wait", { for: "y1" }, 30),
    ]);
    await s.until(() => maker.asked.length === 1, "y1");
    if (end === "fail") maker.asked[0].reject(new LiveSlideError("FAILED"));
    else maker.finish();
    s.turns[0].done();
    await s.until(() => s.turns.length === 2, "the next note");
    const note = s.turns[1].note;
    assert.doesNotMatch(note, /was dropped/, end);
    assert.doesNotMatch(note, /\[carry on\]/, end);
    assert.match(
      note,
      end === "fail"
        ? /\[slide y1 could not be made/
        : /\[slide y1 is ready: table/,
    );
    assert.equal(
      s.events.some((e) => e.type === "live-tag-dropped"),
      false,
      end,
    );
  }
  // A wait for a slide this class never asked for is still a mistake.
  const s = await started({ slides: true, makeSlide: slideMaker().make });
  s.turns[0].say("Wait.", [tag("wait", { for: "y2" }, 5)]);
  s.turns[0].done();
  await s.until(() => s.turns.length === 2, "the next note");
  assert.match(s.turns[1].note, /slide y2 is not being made/);
});

test("a wait for a slide still being made when the reply began is a good ending once it ends", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  // Asked in one reply, which hands back in no way: the class carries on.
  s.turns[0].say(ASK, [slideTag("y1")]);
  await s.until(() => maker.asked.length === 1, "y1");
  s.turns[0].done();
  await s.until(() => s.turns.length === 2, "the carry-on");
  assert.match(s.turns[1].note, /slide y1/);
  // The next reply waits for it, and it is made before the voice gets there.
  s.turns[1].say("Meanwhile here is the idea at length.", [
    tag("wait", { for: "y1" }, 30),
  ]);
  maker.finish();
  s.turns[1].done();
  await s.until(() => s.turns.length === 3, "the next note");
  assert.doesNotMatch(s.turns[2].note, /not being made/);
  assert.match(s.turns[2].note, /\[slide y1 is ready/);
  assert.equal(
    s.events.some((e) => e.type === "live-tag-dropped"),
    false,
  );
});

test("a wait for a slide that ended before this reply began is still dropped, and cannot loop", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  s.turns[0].say("Wait for it.", [tag("wait", { for: "y1" }, 12)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "y1");
  maker.finish();
  await s.until(() => s.turns.length === 2, "the ready note");
  assert.match(s.turns[1].note, /\[slide y1 is ready/);
  // Reply after reply waits for the slide that is long made.
  for (let i = 1; i < 8 && s.turns[i]; i++) {
    s.turns[i].say("Still waiting on it.", [tag("wait", { for: "y1" }, 20)]);
    s.turns[i].done();
    await s.until(
      () => s.turns.length > i + 1 || s.view().phase === "listening",
      `after reply ${i}`,
    );
  }
  assert.match(s.turns[2].note, /slide y1 is not being made/);
  assert.ok(s.events.filter((e) => e.type === "live-tag-dropped").length >= 1);
  // The replies without an ending are capped: the class waits for the
  // learner instead of asking again and again.
  assert.equal(s.turns.length, 1 + LIVE_NO_ENDING_MAX);
  assert.ok(
    s.events.some(
      (e) =>
        e.type === "live-forced-wait" &&
        (e.data as { after: string }).after === "no-ending",
    ),
  );
  assert.equal(s.view().phase, "listening");
});

test("a ready note carries the slide's facts, and says when an open check holds it back", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1")]);
  const q = "What is at the front now?";
  // The check opens while the slide is being made: it keeps being made.
  s.turns[0].say(q, [
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "30" }, q.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "check", "the check");
  assert.equal(maker.asked[0].options?.signal?.aborted, false);
  maker.finish({ facts: ["Dequeue removes the item at the front."] });
  await settle();
  assert.equal(
    s.view().shown.find((x) => x.id === "y1")?.making?.state,
    "ready",
  );
  s.callbacks().onAnswer("c1", "seven");
  await settle();
  const note = s.turns[1].note;
  assert.match(note, /\[slide y1 is ready but cannot be shown until check c1/);
  assert.match(note, /Dequeue removes the item at the front\./);
  assert.doesNotMatch(note, /could not be made/, "no check failure");
  // After the verdict the slide can go up; a later ready line has no hold.
  const verdict = "Right.";
  s.turns[1].say(verdict, [
    tag("verdict", { check: "c1", value: "right" }, 0),
    tag("show", { id: "y1" }, verdict.length),
    tag("wait", { s: "20" }, verdict.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.deepEqual(
    s.view().shown.map((x) => x.id),
    ["y1"],
  );
});

test("a slide that would give a check away is told to the tutor as 'check'", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1"), tag("wait", { for: "y1" }, ASK.length)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the slide");
  await s.until(() => s.view().phase === "listening", "the wait");
  maker.asked[0].reject(new LiveSlideError("CHECK"));
  await settle();
  assert.equal(s.turns.length, 2);
  assert.match(
    s.turns[1].note,
    /\[slide y1 could not be made \(it would have given away the answer/,
  );
  assert.equal(
    s.view().shown.find((x) => x.id === "y1")?.making?.state,
    "failed",
  );
});

test("the tutor is told when the learner puts a made slide away, and only then", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1"), tag("wait", { for: "y1" }, ASK.length)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "the slide");
  maker.finish();
  await s.until(() => s.turns.length === 2, "the ready note");
  s.turns[1].say("Here.", [
    tag("show", { id: "y1" }, 0),
    tag("wait", { s: "20" }, 5),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onPutAway?.("y1");
  s.callbacks().onSay("thanks");
  await settle();
  assert.match(s.turns[2].note, /\[the learner put slide y1 away\]/);
  s.turns[2].say("Good.", [tag("wait", { s: "20" }, 5)]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "listening", "the next wait");
  s.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(s.turns[3].note, /put slide y1 away/, "told once");
});

test("a recording never has two made slides up at once", async () => {
  const maker = slideMaker();
  const s = await started({ slides: true, makeSlide: maker.make });
  s.turns[0].say(ASK, [slideTag("y1"), tag("wait", { for: "y1" }, ASK.length)]);
  s.turns[0].done();
  await s.until(() => maker.asked.length === 1, "y1");
  maker.finish();
  await s.until(() => s.turns.length === 2, "y1 ready");
  s.turns[1].say("Here.", [tag("show", { id: "y1" }, 0)]);
  s.turns[1].say(ASK, [
    slideTag("y2", "another"),
    tag("wait", { for: "y2" }, ASK.length),
  ]);
  s.turns[1].done();
  await s.until(() => maker.asked.length === 2, "y2");
  maker.finish({ title: "Second" });
  await s.until(() => s.turns.length === 3, "y2 ready");
  const look = "Look at this new one carefully now please.";
  s.turns[2].say(look, [tag("show", { id: "y2" }, 0)]);
  s.turns[2].say("Bye.", [tag("end-class", {}, 4)]);
  s.turns[2].done();
  await s.until(() => s.view().phase === "finished", "the end");
  await settle();
  const from = s.states.length;
  s.callbacks().onReplay();
  await s.until(
    () => s.view().phase === "finished" && s.states.length > from + 3,
    "the recording to end",
  );
  const seen: string[] = [];
  for (const state of s.states.slice(from)) {
    const made = state.shown.filter((x) => /^y\d$/.test(x.id) && !x.making);
    assert.ok(made.length <= 1, JSON.stringify(state.shown.map((x) => x.id)));
    const ids = state.shown.map((x) => x.id).join("+");
    if (seen[seen.length - 1] !== ids) seen.push(ids);
  }
  assert.ok(seen.includes("y1") && seen.includes("y2"), seen.join(" "));
  // Seeking to the line that showed y2 agrees.
  const at = s.row()!.log.find((e) => e.text === look)!.t;
  s.callbacks().onSeek(at + 1);
  await settle();
  assert.deepEqual(
    s
      .view()
      .shown.filter((x) => !x.making)
      .map((x) => x.id),
    ["y2"],
  );
});

test("a class picked up whose made slide lost its ready note has it ready, not failed", async () => {
  const row = madeRow({ shown: [] });
  row.log = [
    row.log[0],
    row.log[1],
    { t: 40_000, role: "learner", text: "Hello?" },
  ];
  const maker = slideMaker();
  const s = await started({
    slides: true,
    makeSlide: maker.make,
    stored: row,
  });
  assert.deepEqual(
    s.view().shown.map((x) => [x.id, x.making?.state]),
    [["y1", "ready"]],
  );
  const note = s.turns[0].note;
  assert.doesNotMatch(note, /could not be made/);
  assert.match(note, /\[slide y1 is ready/);
  // The restarted tutor is told its checked facts too.
  assert.match(note, /Dequeue removes the item at the front\./);
  await settle();
  assert.deepEqual(
    s
      .row()!
      .log.flatMap((e) => (e.slide ? [`${e.slide.id}:${e.slide.state}`] : [])),
    ["y1:making", "y1:ready"],
  );
});

test("a tag body the store would refuse is put right before the line is saved", async () => {
  const s = await started();
  const line = "A queue hands things back in order.";
  s.turns[0].say(line, [
    { ...tag("show", { id: "x1" }, 0), body: "stray" },
    tag("wait", { s: "20" }, line.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("ok");
  await settle();
  const saved = s.row()!.log.find((e) => e.text === line);
  assert.ok(saved, "the line is saved");
  const show = saved!.tags!.find((t) => t.name === "show")!;
  assert.equal(show.body, undefined);
});

test("a regenerated class shows the loading screen's progress and says no waiting line", async () => {
  let input!: PrepareLiveClassInput;
  const s = setup({
    prepare: (given) => {
      input = given;
      return new Promise(() => {});
    },
  });
  void s.live.open(TOPIC, { fresh: true, regenerate: true });
  await settle();
  assert.equal(s.view().phase, "preparing");
  assert.deepEqual(s.view().progress, { lines: [] });
  assert.equal(s.view().waiting, undefined, "no waiting line");
  assert.ok(input.onProgress && input.onStep, "progress is streamed");
  assert.ok(input.drawVoice, "the class voice is still drawn");
  input.onProgress!(["Reading your notes"]);
  input.onStep!({ stage: "saving" });
  await settle();
  const lines = s.view().progress!.lines;
  assert.equal(lines[0], "Reading your notes");
  assert.equal(lines.length, 2, "the step follows the plan's lines");
  await s.advance(LIVE_CHECK_IN_MS * 2);
  assert.equal(s.view().waiting, undefined, "no check-in either");
  assert.deepEqual(s.view().transcript, []);
  s.callbacks().onCancel();
});

test("a first class still says a waiting line and has no progress screen or progress callbacks", async () => {
  let input!: PrepareLiveClassInput;
  const s = setup({
    prepare: (given) => {
      input = given;
      return new Promise(() => {});
    },
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "preparing");
  assert.equal(s.view().progress, undefined);
  assert.ok(LIVE_PREPARING_LINES.includes(s.view().waiting!.text));
  assert.equal(input.onProgress, undefined);
  s.callbacks().onCancel();
});

test("after a reload only a rewrite the learner asked for comes back to the loading screen", async () => {
  for (const asked of [true, false]) {
    let input!: PrepareLiveClassInput;
    const s = setup({
      stored: lectureRow(1, true, {
        state: "preparing",
        replaces: finishedLecture(1, true),
        ...(asked ? { regenerate: true } : {}),
      }),
      prepare: (given) => {
        input = given;
        return new Promise(() => {});
      },
    });
    void s.live.open(TOPIC);
    await settle();
    assert.equal(s.view().phase, "preparing");
    assert.equal(s.view().progress !== undefined, asked);
    assert.equal(s.view().waiting === undefined, asked);
    assert.equal(input.regenerate === true, asked);
    assert.equal(s.view().progress?.keeps === true, asked);
    s.callbacks().onCancel();
  }
});

const restartedLines = (s: { events: { type: string }[] }) =>
  s.events.filter((e) => e.type === "live-lesson-restarted").length;

test("restart lesson mid-class clears the progress, keeps the plan and starts a new session", async () => {
  const s = await started();
  const plan = structuredClone(s.row()!.plan);
  const line = "A queue hands things back in the order they came.";
  s.turns[0].say(line, [tag("covered", { id: "p1" }, line.length)]);
  s.turns[0].done();
  await s.until(() => s.row()!.log.length > 0, "the line to be saved");
  assert.deepEqual(s.row()!.covered, ["p1"]);

  await s.live.restartClass();
  await settle();

  const row = s.row()!;
  assert.equal(row.state, "ready");
  assert.deepEqual(row.log, []);
  assert.deepEqual(row.covered, []);
  assert.deepEqual(row.checks, {});
  assert.deepEqual(row.shown, []);
  assert.equal(row.elapsedMs, 0);
  assert.equal(row.startedAt, undefined);
  assert.deepEqual(row.plan, plan);
  assert.equal(row.title, "How a queue works");
  assert.equal(s.prepares(), 0, "no planner call");
  assert.equal(s.opens.length, 2, "a new session was opened");
  assert.equal(s.opens[1].spoken, undefined);
  assert.equal(restartedLines(s), 1);
  // The old turn answering late writes nothing back.
  s.turns[0].say("Late words.", []);
  await s.advance(5000);
  assert.deepEqual(s.row()!.log, []);
});

test("restart lesson on a finished class teaches it again and the old log does not come back", async () => {
  const entry: LiveLogEntry = { role: "tutor", text: "Hello there.", t: 0 };
  const s = setup({
    stored: readyRecord({
      state: "finished",
      log: [entry],
      covered: ["p1"],
      elapsedMs: 9000,
      finishedAt: "2026-12-09T11:00:00.000Z",
    }),
  });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.opens.length, 0, "the recording plays, nothing is taught");

  await s.live.restartClass();
  await settle();
  assert.equal(s.opens.length, 1, "taught again");
  assert.equal(s.opens[0].spoken, undefined);
  assert.equal(s.prepares(), 0);
  await s.advance(10_000);
  const row = s.row()!;
  assert.equal(row.state, "ready");
  assert.deepEqual(row.log, []);
  assert.deepEqual(row.covered, []);
  assert.equal(row.finishedAt, undefined);
  assert.equal(row.elapsedMs, 0);
});

test("restart lesson on an earlier lecture leaves the other lectures alone", async () => {
  const first = readyRecord({
    key: lectureKey(KEY, 1),
    state: "finished",
    log: [{ role: "tutor", text: "Hello there.", t: 0 }],
    covered: ["p1"],
  });
  const second = readyRecord({
    key: lectureKey(KEY, 2),
    state: "finished",
    log: [{ role: "tutor", text: "Second class.", t: 0 }],
    covered: ["p1"],
  });
  const s = setup({ stored: first, lectures: [second] });
  void s.live.open(TOPIC, { lecture: 1 });
  await settle();
  const before = structuredClone(s.rows.get(second.key));

  await s.live.restartClass();
  await settle();

  const one = s.rows.get(lectureKey(KEY, 1))!;
  assert.equal(one.state, "ready");
  assert.deepEqual(one.log, []);
  assert.deepEqual(one.covered, []);
  assert.deepEqual(s.rows.get(second.key), before);
  assert.equal(s.rows.size, 2);
  assert.equal(s.prepares(), 0);
  assert.equal(s.opens.length, 1);
});

test("restart lesson does nothing while the class is being prepared", async () => {
  const s = setup({ prepare: () => new Promise(() => {}) });
  void s.live.open(TOPIC);
  await settle();
  assert.equal(s.view().phase, "preparing");
  await s.live.restartClass();
  await settle();
  assert.equal(s.view().phase, "preparing");
  assert.equal(restartedLines(s), 0);
  assert.equal(s.opens.length, 0);
  assert.equal(s.rows.size, 0);
});

const BAD_BOARD = [{ op: "add", elements: [{ id: "z", type: "blob" }] }];

test("a refused board is redrawn at once, once, until a board is accepted or the learner speaks", async () => {
  const s = await started();
  const text = "Here is a picture.";
  s.turns[0].say(text, [
    board(BAD_BOARD, 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.turns.length >= 2, "the redraw note");
  assert.equal(s.view().phase, "thinking");
  assert.match(problemsIn(s.turns[1].note)[0], /<board> was dropped/);
  assert.equal(
    s.events.filter((e) => e.type === "live-board-redraw").length,
    1,
  );
  const dropped = s.events.find((e) => e.type === "live-tag-dropped")!.data as {
    why?: string;
    detail?: string;
  };
  assert.equal(dropped.why, "refused");
  assert.match(dropped.detail ?? "", /board/);
  assert.ok((dropped.detail ?? "").length <= 200);
  // Refused again: not redrawn a second time, the wait is honored.
  s.turns[1].say(text, [
    board(BAD_BOARD, 0),
    tag("wait", { s: "30" }, text.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  assert.equal(s.turns.length, 2);
  assert.equal(
    s.events.filter((e) => e.type === "live-board-redraw").length,
    1,
  );
});

test("a refused board is not redrawn while a check is open, nor over end-class", async () => {
  const s = await started();
  // Fixture: x2 is shown and pointed at one reply earlier (check gates).
  const pre = "Here is the queue.";
  s.turns[0].say(pre, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "box", on: "x2.r1c1", id: "p0" }, 5),
    tag("mark", { clear: "p0" }, 6),
    tag("wait", { s: "60" }, pre.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  const ask = "What is at the front now?";
  s.turns[1].say(ask, [
    tag("show", { id: "x2" }, 0),
    tag("check", { id: "c1" }, 0),
    board([BOX_A], 5),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[1].done();
  await s.until(() => s.view().phase === "check", "the check to open");
  assert.equal(
    s.events.some((e) => e.type === "live-board-redraw"),
    false,
  );
  assert.equal(s.turns.length, 2);

  const t = await started();
  const bye = "That is all, here is a picture.";
  t.turns[0].say(bye, [board(BAD_BOARD, 0), tag("end-class", {}, bye.length)]);
  t.turns[0].done();
  await t.until(() => t.view().phase === "finished", "the end");
  assert.equal(
    t.events.some((e) => e.type === "live-board-redraw"),
    false,
  );
  assert.equal(t.turns.length, 1);
});

test("live-board logs the element count and withinMs, handed to the view", async () => {
  const s = await started();
  const first = "Two boxes now.";
  const second = "Then something else to say after it.";
  s.turns[0].say(first, [board([BOX_A], 4)]);
  s.turns[0].say(second, [tag("wait", { s: "30" }, second.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  const logged = s.events.find((e) => e.type === "live-board")!.data as {
    elements: number;
    withinMs: number;
  };
  assert.equal(logged.elements, 1);
  // 10 + 36 characters at 15 per second, at the player's rate.
  assert.equal(logged.withinMs, Math.round(((46 / 15) * 1000) / s.view().rate));
  const scratch = s.view().shown.find((x) => x.id === "scratch")!;
  assert.equal(scratch.handDrawn?.withinMs, logged.withinMs);
});

// ---------------------------------------------------------------------------
// A one-off lesson (topic track OO) joins no curriculum
// ---------------------------------------------------------------------------

const OO_TOPIC = {
  track: "OO",
  id: "q1abcdef",
  name: "How spring water companies work",
  depth: 1,
  objectives: [],
} as unknown as ClassroomTopic;
const OO_KEY = "OO:q1abcdef";

/** A one-off lesson, run to its end, with every curriculum-side host member
 * a spy. */
async function oneOffClass() {
  const spies = {
    noteKeys: [] as string[],
    afterClass: [] as unknown[],
    curriculum: [] as string[],
    pathTopics: 0,
    slideClass: 0,
    question: 0,
  };
  const s = setup({
    stored: readyRecord({
      key: OO_KEY,
      topic: OO_TOPIC,
      quick: { request: "how spring water works", known: "Nothing yet" },
    }),
    takeQuestion: () => {
      spies.question++;
      return undefined;
    },
    extraHost: {
      curriculum: (track: string) => {
        spies.curriculum.push(track);
        return "";
      },
      pathTopics: () => {
        spies.pathTopics++;
        return [{ key: "PY:T01", name: "Lists" }];
      },
      slideClass: () => {
        spies.slideClass++;
        return undefined;
      },
      intake: {
        note: (key: string) => {
          spies.noteKeys.push(key);
          return undefined;
        },
        async afterClass(_topic: ClassroomTopic, result: unknown) {
          spies.afterClass.push(result);
        },
      },
    },
  });
  void s.live.open(OO_TOPIC);
  await settle();
  assert.equal(s.turns.length, 1, "the first note was sent");
  const first = "Spring water comes out of the ground.";
  s.turns[0].say(first, [tag("covered", { id: "p1" }, first.length)]);
  const bye = "That is all for today.";
  s.turns[0].say(bye, [tag("end-class", {}, bye.length)]);
  s.turns[0].done();
  await settle();
  await s.until(() => s.view().phase === "finished", "the class to finish");
  return { s, spies };
}

test("a one-off lesson never asks the topic intake, nor reports the class finished", async () => {
  const { s, spies } = await oneOffClass();
  assert.equal(s.row()?.state, "finished");
  assert.deepEqual(spies.noteKeys, []);
  assert.deepEqual(spies.afterClass, []);
  assert.deepEqual(s.finished, [], "host.onFinished is not called");
  assert.deepEqual(s.lectureEnds, []);
});

test("a one-off lesson does not offer the question at its end", async () => {
  const { s, spies } = await oneOffClass();
  assert.equal(s.view().canTakeQuestion, undefined);
  assert.equal(s.callbacks().onTakeQuestion?.(), undefined);
  assert.equal(spies.question, 0, "takeQuestion is never called");
});

test("a one-off lesson reads no curriculum, no path topics and offers no slide class", async () => {
  const { spies } = await oneOffClass();
  assert.ok(
    !spies.curriculum.includes("OO"),
    "the curriculum is not looked up for the OO track",
  );
  assert.equal(spies.pathTopics, 0);
  assert.equal(spies.slideClass, 0);
});

// ---------------------------------------------------------------------------
// Check gates (docs/CLASSROOM.md "Check gates")
// ---------------------------------------------------------------------------

function recordWithPrompt(prompt: string) {
  const plan = planFixture();
  plan.checks[0].prompt = prompt;
  return readyRecord({ plan: normalizeClassPlan(plan).plan });
}

type GateClass = Awaited<ReturnType<typeof started>>;

/** Teaches `first` in one reply, then the learner speaks and `second` is the
 * next reply. */
async function twoReplies(
  s: GateClass,
  first: ReturnType<typeof tag>[],
  second: ReturnType<typeof tag>[],
) {
  const a = "Here is the table.";
  s.turns[0].say(a, [...first, tag("wait", { s: "60" }, a.length)]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  const b = "Now a question.";
  s.turns[1].say(b, [...second, tag("wait", { s: "60" }, b.length)]);
  s.turns[1].done();
  await settle();
  // Long enough for the read pause (at most 20 s) to have run out.
  await s.advance(21_000);
}

const eventsOf = (s: GateClass, type: string) =>
  s.events.filter((e) => e.type === type).map((e) => e.data as unknown);

test("a check about an exhibit first shown in the same reply is held and the tutor is told", async () => {
  const s = await started();
  const ask = "What is at the front now?";
  s.turns[0].say(ask, [
    tag("show", { id: "x2" }, 0),
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[0].done();
  // The held check cuts the stretch: the tutor is asked again at once.
  await s.until(() => s.turns.length === 2, "the re-ask");
  assert.notEqual(s.view().phase, "check");
  assert.deepEqual(eventsOf(s, "live-check-held"), [
    { check: "c1", exhibit: "x2", reason: "first-shown" },
  ]);
  s.callbacks().onSay("ok");
  await settle();
  const problems = problemsIn(s.turns[1].note);
  assert.equal(problems.length, 1);
  assert.match(
    problems[0],
    /^\[problem with your last reply: check c1 held: exhibit x2 was first shown in this reply; walk through it first/,
  );
});

test("the held check opens in a later reply once the exhibit was shown and marked", async () => {
  const s = await started();
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "box", on: "x2.r1c1" }, 5),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
  assert.deepEqual(eventsOf(s, "live-check-held"), []);
});

test("a check about an exhibit shown earlier but never marked is held as unmarked", async () => {
  const s = await started();
  await twoReplies(
    s,
    [tag("show", { id: "x2" }, 0)],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.notEqual(s.view().phase, "check");
  assert.deepEqual(eventsOf(s, "live-check-held"), [
    { check: "c1", exhibit: "x2", reason: "unmarked" },
  ]);
  s.callbacks().onSay("ok");
  await settle();
  assert.match(
    problemsIn(s.turns[2].note)[0],
    /^\[problem with your last reply: check c1 held: nothing on x2 was pointed at yet/,
  );
});

test("a mark cleared before the check still counts as pointing", async () => {
  const s = await started();
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "box", on: "x2.r1c1", id: "m1" }, 5),
      tag("mark", { clear: "m1" }, 6),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
});

type Cleared = {
  check: string;
  kind: string;
  cleared: { id: string; reason: string }[];
};

test("opening a check for a predict prompt clears path marks and keeps locator boxes", async () => {
  const s = await started({
    stored: recordWithPrompt("What does popleft return here?"),
  });
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "circle", on: "x2.r1c1", id: "m1" }, 5),
      tag("mark", { kind: "box", on: "x2.r1c2", id: "m2" }, 5),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
  const cleared = eventsOf(s, "live-check-marks-cleared") as Cleared[];
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].check, "c1");
  assert.equal(cleared[0].kind, "predict");
  assert.deepEqual(
    cleared[0].cleared.map((c) => c.id),
    ["m1"],
  );
  assert.match(cleared[0].cleared[0].reason, /^V8/);
});

test("opening a check for a locate prompt clears every mark but a whole-exhibit box", async () => {
  const s = await started({ stored: recordWithPrompt("Which row is wrong?") });
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "box", on: "x2", id: "m0" }, 5),
      tag("mark", { kind: "box", on: "x2.r1c1", id: "m1" }, 5),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
  const cleared = eventsOf(s, "live-check-marks-cleared") as Cleared[];
  assert.equal(cleared[0].kind, "locate");
  assert.deepEqual(
    cleared[0].cleared.map((c) => c.id),
    ["m1"],
  );
  assert.match(cleared[0].cleared[0].reason, /^V10/);
});

test("a locator box stays when the prompt asks for neither locating nor a path", async () => {
  const s = await started();
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "box", on: "x2.r1c1", id: "m1" }, 5),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
  assert.deepEqual(eventsOf(s, "live-check-marks-cleared"), []);
});

test("a one-off class holds a check shown in the same reply too", async () => {
  const s = setup({
    stored: readyRecord({
      key: OO_KEY,
      topic: OO_TOPIC,
      quick: { request: "how spring water works", known: "Nothing yet" },
    }),
  });
  void s.live.open(OO_TOPIC);
  await settle();
  const ask = "What is at the front now?";
  s.turns[0].say(ask, [
    tag("show", { id: "x2" }, 0),
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.turns.length === 2, "the re-ask");
  assert.deepEqual(eventsOf(s, "live-check-held"), [
    { check: "c1", exhibit: "x2", reason: "first-shown" },
  ]);
});

// ---------------------------------------------------------------------------
// Check gates, part 2: the enforced read pause and the cut at a held check
// ---------------------------------------------------------------------------

type PauseEvent = {
  check: string;
  requiredMs: number;
  elapsedMs: number;
  waitedMs: number;
  reason: string;
};

/** The exhibit is shown and marked in one reply; the next reply opens its
 * check at once. Returns with the second reply written and settled. */
async function readPauseClass() {
  const s = await started();
  const a = "Here is the table.";
  s.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "box", on: "x2.r1c1" }, 5),
    tag("wait", { s: "60" }, a.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  const b = "Now a question.";
  s.turns[1].say(b, [
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "60" }, b.length),
  ]);
  s.turns[1].done();
  await settle();
  return s;
}

test("the read pause delays the question by the remainder: not just under, then open just over", async () => {
  const probe = await readPauseClass();
  await probe.advance(25_000);
  assert.equal(probe.view().phase, "check");
  const seen = eventsOf(probe, "live-check-pause") as PauseEvent[];
  assert.equal(seen.length, 1);
  assert.equal(seen[0].reason, "held");
  assert.ok(seen[0].requiredMs >= 3000 && seen[0].requiredMs <= 20000);
  const remain = seen[0].requiredMs - seen[0].elapsedMs;
  assert.ok(remain > 1000, `a pause is due: ${remain}`);
  assert.ok(seen[0].waitedMs > 0 && seen[0].waitedMs <= remain);

  const s = await readPauseClass();
  assert.notEqual(s.view().phase, "check", "not at the tag");
  assert.equal(s.view().check, undefined);
  await s.advance(remain - 400);
  assert.notEqual(s.view().phase, "check", "just under the threshold");
  assert.equal(s.view().check, undefined);
  assert.equal(eventsOf(s, "live-check-pause").length, 0);
  await s.advance(800);
  assert.equal(s.view().check?.id, "c1", "just over it");
  const done = eventsOf(s, "live-check-pause") as PauseEvent[];
  assert.equal(done.length, 1);
  assert.equal(done[0].reason, "held");
  assert.equal(done[0].check, "c1");
});

test("the read pause is not silence: no pause by silence and no note to the tutor", async () => {
  const s = await readPauseClass();
  await s.advance(5000);
  assert.notEqual(s.view().phase, "paused");
  assert.equal(
    s.events.filter((e) => e.type === "live-paused").length,
    0,
    "no live-paused event",
  );
  assert.equal(
    s.events.filter((e) => e.type === "live-silence").length,
    0,
    "no silence count",
  );
  assert.equal(s.turns.length, 2, "the tutor is not called");
  assert.equal(s.view().waiting, undefined, "nothing is shown while it waits");
});

test("a learner turn ends the read pause at once", async () => {
  const s = await readPauseClass();
  await s.advance(300);
  assert.equal(s.view().check, undefined);
  assert.equal(s.callbacks().onSay("I see it"), true);
  await settle();
  const seen = eventsOf(s, "live-check-pause") as PauseEvent[];
  assert.equal(seen.length, 1);
  assert.equal(seen[0].reason, "held");
  assert.ok(seen[0].waitedMs < seen[0].requiredMs - seen[0].elapsedMs);
  assert.equal(s.turns.length, 3, "their turn went out at once");
  assert.match(s.turns[2].note, /I see it/);
});

test("typing ends the read pause at once and the question is asked", async () => {
  const s = await readPauseClass();
  await s.advance(300);
  assert.equal(s.view().check, undefined);
  s.callbacks().onTyping?.();
  await settle();
  assert.equal(s.view().check?.id, "c1");
  const seen = eventsOf(s, "live-check-pause") as PauseEvent[];
  assert.equal(seen.length, 1);
  assert.ok(seen[0].waitedMs < seen[0].requiredMs - seen[0].elapsedMs);
});

test("a check whose exhibit has been read long enough has no pause: none-needed", async () => {
  const s = await started();
  const a = "Here is the table.";
  s.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "box", on: "x2.r1c1" }, 5),
    tag("wait", { s: "60" }, a.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  await s.advance(30_000);
  s.callbacks().onSay("ok");
  await settle();
  s.turns[1].say("Now a question.", [tag("check", { id: "c1" }, 0)]);
  s.turns[1].done();
  await settle();
  await s.advance(100);
  assert.equal(s.view().check?.id, "c1");
  const seen = eventsOf(s, "live-check-pause") as PauseEvent[];
  assert.equal(seen.length, 1);
  assert.equal(seen[0].reason, "none-needed");
  assert.equal(seen[0].waitedMs, 0);
  assert.ok(seen[0].elapsedMs >= seen[0].requiredMs);
});

test("a replay opens its checks with no read pause and logs none", async () => {
  const s = await readPauseClass();
  await s.advance(25_000);
  assert.equal(s.view().phase, "check");
  const before = eventsOf(s, "live-check-pause").length;
  assert.equal(before, 1);
  s.callbacks().onReplay();
  await settle();
  await s.advance(60_000);
  assert.equal(eventsOf(s, "live-check-pause").length, before);
});

const HELD_Q = "What is at the front now?";

/** One reply that shows x2 and asks about it in the same breath. */
function askHeld(s: GateClass) {
  s.turns[0].say("Look at the table.", [tag("show", { id: "x2" }, 0)]);
  s.turns[0].say(`Read it. ${HELD_Q}`, [tag("check", { id: "c1" }, 9)]);
  s.turns[0].say("And then the rest of my words.", [
    tag("wait", { s: "60" }, 5),
  ]);
  s.turns[0].done();
}

const said = (s: GateClass) =>
  s
    .view()
    .transcript.filter((t) => t.role === "tutor")
    .map((t) => t.text)
    .join(" ");

async function cutAndReAsk(s: GateClass) {
  askHeld(s);
  await s.until(() => s.turns.length === 2, "the re-ask");
  await settle();
  const heard = said(s);
  assert.ok(heard.includes("Look at the table."), heard);
  assert.ok(heard.includes("Read it."), heard);
  assert.ok(!heard.includes(HELD_Q), heard);
  assert.ok(!heard.includes("the rest of my words"), heard);
  assert.notEqual(s.view().phase, "check");
  const problems = problemsIn(s.turns[1].note);
  assert.equal(problems.length, 1);
  assert.match(
    problems[0],
    /^\[problem with your last reply: check c1 held: exhibit x2 was first shown in this reply; walk through it first/,
  );
  assert.deepEqual(eventsOf(s, "live-check-held"), [
    {
      check: "c1",
      exhibit: "x2",
      reason: "first-shown",
    },
  ]);
  assert.deepEqual(eventsOf(s, "live-check-cut"), [
    { check: "c1", cut: true, reAsked: true },
  ]);
  const log = s.row()!.log.filter((e) => e.role === "tutor");
  assert.ok(
    log.every((e) => !(e.tags ?? []).some((t) => t.name === "check")),
    "the held tag is not recorded",
  );
  assert.ok(
    log.every(
      (e) =>
        !(e.cut === undefined ? e.text : e.text.slice(0, e.cut)).includes(
          HELD_Q,
        ),
    ),
    "the question is not recorded as heard",
  );
}

test("a held check cuts the question and what follows it, keeps what came before, and re-asks at once", async () => {
  const s = await started();
  await cutAndReAsk(s);
});

test("a held check in the corrected reply ends the stretch: no second re-ask, no loop, no dead end", async () => {
  const s = await started();
  await cutAndReAsk(s);
  s.turns[1].say("Let me try again.", []);
  s.turns[1].say(`Still: ${HELD_Q}`, [tag("check", { id: "c1" }, 7)]);
  s.turns[1].say("More after the tag.", []);
  s.turns[1].done();
  await settle();
  await s.advance(20_000);
  assert.equal(eventsOf(s, "live-check-held").length, 2);
  const held = eventsOf(s, "live-check-cut") as {
    reAsked: boolean;
    cut: boolean;
  }[];
  assert.equal(held.length, 2);
  assert.equal(held[1].cut, true);
  assert.equal(held[1].reAsked, false);
  assert.equal(s.turns.length, 2, "no third turn is asked for");
  assert.equal(s.view().phase, "listening", "the class listens");
  const heard = said(s);
  assert.ok(heard.includes("Let me try again."), heard);
  assert.ok(!heard.includes("Still:") || !heard.includes(HELD_Q), heard);
  assert.ok(!heard.includes("More after the tag."), heard);
  // Not a dead end: the learner can go on.
  assert.equal(s.callbacks().onSay("ready"), true);
  await settle();
  assert.equal(s.turns.length, 3);
});

test("a one-off class cuts a held check and re-asks too", async () => {
  const s = setup({
    stored: readyRecord({
      key: OO_KEY,
      topic: OO_TOPIC,
      quick: { request: "how spring water works", known: "Nothing yet" },
    }),
  });
  void s.live.open(OO_TOPIC);
  await settle();
  await cutAndReAsk(s as unknown as GateClass);
});

// ---------------------------------------------------------------------------
// The typed gates, the verdict step and the hand-back (docs/CLASSROOM.md,
// "Check gates"). An authored plan (walkthroughPlan) has the authoring
// fields; the legacy plan of every test above has none.
// ---------------------------------------------------------------------------

const authored = () =>
  readyRecord({ plan: normalizeClassPlan(walkthroughPlan()).plan });

const verdictReply = (verdict: string, met: boolean, more = {}) => ({
  verdict,
  elements: [{ id: "e1", met, evidence: "the answer says so" }],
  reasonForTutor: "it names the membership test",
  ...more,
});

/** Opens c1 of the authored plan on x2 (shown and marked first). */
async function openAuthored(extraHost?: Record<string, unknown>) {
  const s = await started({
    stored: authored(),
    ...(extraHost ? { extraHost } : {}),
  });
  await twoReplies(
    s,
    [
      tag("show", { id: "x2" }, 0),
      tag("mark", { kind: "underline", on: "x2.L1", id: "m1" }, 5),
    ],
    [tag("check", { id: "c1" }, 0)],
  );
  assert.equal(s.view().phase, "check");
  return s;
}

test("the verdict step: the app judges before the tutor replies and its verdict wins", async () => {
  const asked: string[] = [];
  const s = await openAuthored({
    judge: async (request: { answer: string }) => {
      asked.push(request.answer);
      return verdictReply("right", true);
    },
  });
  const before = s.turns.length;
  assert.equal(s.callbacks().onAnswer("c1", "it tests membership"), true);
  await settle();
  assert.deepEqual(asked, ["it tests membership"]);
  assert.equal(s.turns.length, before + 1);
  const note = s.turns[before].note;
  assert.match(
    note,
    /\n\[the app judged check c1: right; elements met: x2\.L4; reason: it names the membership test\]/,
  );
  const said = "Not quite.";
  s.turns[before].say(said, [
    tag("verdict", { check: "c1", value: "wrong" }, said.length),
    tag("wait", { s: "20" }, said.length),
  ]);
  s.turns[before].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.row()!.checks.c1.verdict, "right", "the app's verdict wins");
  assert.deepEqual(eventsOf(s, "live-verdict-override"), [
    { check: "c1", tutor: "wrong", app: "right" },
  ]);
  const logged = eventsOf(s, "live-verdict") as {
    verdict: string;
    source: string;
    fallback: boolean;
  }[];
  assert.equal(logged[0].verdict, "right");
  assert.equal(logged[0].source, "app");
  assert.equal(logged[0].fallback, false);
});

test("the verdict step waits for the judge: the tutor is not asked until it answers", async () => {
  let release: (v: unknown) => void = () => undefined;
  const s = await openAuthored({
    judge: () => new Promise((resolve) => (release = resolve)),
  });
  const before = s.turns.length;
  s.callbacks().onAnswer("c1", "it tests membership");
  await settle();
  assert.equal(s.turns.length, before, "no tutor turn while the judge runs");
  assert.equal(s.view().phase, "thinking");
  release(verdictReply("partly", false, { verdict: "wrong" }));
  await settle();
  assert.equal(s.turns.length, before + 1);
  assert.match(s.turns[before].note, /\[the app judged check c1: wrong;/);
});

test("a judge that fails leaves the tutor's own verdict standing", async () => {
  let calls = 0;
  const s = await openAuthored({
    judge: async () => {
      calls++;
      throw new Error("offline");
    },
  });
  const before = s.turns.length;
  s.callbacks().onAnswer("c1", "it tests membership");
  await settle();
  assert.equal(calls, 2, "one retry, then the fallback");
  assert.equal(s.turns.length, before + 1);
  assert.doesNotMatch(s.turns[before].note, /the app judged/);
  const said = "Right.";
  s.turns[before].say(said, [
    tag("verdict", { check: "c1", value: "partly" }, said.length),
    tag("wait", { s: "20" }, said.length),
  ]);
  s.turns[before].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.row()!.checks.c1.verdict, "partly");
  assert.deepEqual(eventsOf(s, "live-verdict-override"), []);
  assert.equal(
    (eventsOf(s, "live-verdict") as { fallback: boolean }[])[0].fallback,
    true,
  );
});

test("a legacy check is never judged by the app, even when the host has a judge", async () => {
  let calls = 0;
  const s = await started({
    extraHost: {
      judge: async () => {
        calls++;
        return verdictReply("right", true);
      },
    },
  });
  const ask = "What is at the front now?";
  s.turns[0].say(ask, [
    tag("check", { id: "c1" }, 0),
    tag("wait", { s: "60" }, ask.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "check", "the check to open");
  s.callbacks().onAnswer("c1", "Seven");
  await settle();
  assert.equal(calls, 0);
  assert.doesNotMatch(s.turns[1].note, /the app judged/);
});

test("the note's screen field is filled from the controller for an authored plan only", async () => {
  const s = await started({ stored: authored() });
  const a = "Here is the table.";
  s.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "underline", on: "x2.L1", id: "m1" }, 5),
    tag("wait", { s: "60" }, a.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the wait");
  s.callbacks().onSay("ok");
  await settle();
  assert.match(
    s.turns[1].note,
    /\n\[screen: exhibit x2 shown 0 stretches ago; marks on screen: 1 \(m1 underline x2\.L1\); open check: none\]\n/,
  );
  const legacy = await started();
  legacy.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("wait", { s: "60" }, a.length),
  ]);
  legacy.turns[0].done();
  await legacy.until(() => legacy.view().phase === "listening", "the wait");
  legacy.callbacks().onSay("ok");
  await settle();
  assert.doesNotMatch(legacy.turns[1].note, /\[screen: /);
});

test("while a check is open a sentence giving its answer is dropped, re-asked once, then the fixed line is said", async () => {
  const s = await openAuthored();
  s.callbacks().onSay("hmm");
  await settle();
  const last = s.turns.length - 1;
  s.turns[last].say("It is constant time because of hashing.", []);
  await settle();
  const hits = eventsOf(s, "live-speech-filter") as {
    list: string;
    regenerated: boolean;
    fixedLine: boolean;
  }[];
  assert.equal(hits.length, 1);
  assert.equal(hits[0].list, "a");
  assert.equal(hits[0].regenerated, true);
  assert.equal(hits[0].fixedLine, false);
  s.turns[last].done();
  await settle();
  await s.until(() => s.turns.length === last + 2, "the re-ask");
  assert.match(s.turns[last + 1].note, /list a/);
  s.turns[last + 1].say("It is constant time because of hashing.", []);
  await settle();
  const again = eventsOf(s, "live-speech-filter") as { fixedLine: boolean }[];
  assert.equal(again.length, 2);
  assert.equal(again[1].fixedLine, true);
});

test("a mark while a check is open is refused by the relay guard, and the freeze strip has nothing left to log", async () => {
  const s = await openAuthored();
  s.callbacks().onSay("hmm");
  await settle();
  const last = s.turns.length - 1;
  const t = "Look here.";
  s.turns[last].say(t, [tag("mark", { kind: "circle", on: "x2.L4" }, 0)]);
  await settle();
  // The relay's refusal guard comes first and is unchanged: the mark never
  // reaches the books, so the client-side freeze strip has nothing to log.
  const dropped = eventsOf(s, "live-tag-dropped") as {
    tag: string;
    why: string;
  }[];
  assert.deepEqual(
    dropped.map((d) => [d.tag, d.why]),
    [["mark", "refused"]],
  );
  assert.deepEqual(eventsOf(s, "live-freeze-strip"), []);
  assert.equal(eventsOf(s, "live-mark").length, 1, "only the earlier mark");
});

test("after three tutor stretches with no learner turn the note says to hand back, and a fourth is logged", async () => {
  const s = await started();
  const go = async (n: number) => {
    const t = `Stretch number ${n}.`;
    s.turns[n].say(t, [tag("continue", {}, t.length)]);
    s.turns[n].done();
    await s.until(
      () => s.turns.length === n + 2,
      `the note after stretch ${n}`,
    );
  };
  await go(0);
  await go(1);
  assert.doesNotMatch(s.turns[1].note, /hand the turn back/);
  assert.doesNotMatch(s.turns[2].note, /hand the turn back/);
  await go(2);
  assert.match(s.turns[3].note, /\n\[hand the turn back now\]\n/);
  assert.deepEqual(eventsOf(s, "live-handback-missed"), []);
  await go(3);
  assert.equal(eventsOf(s, "live-handback-missed").length, 1);
});

test("the support level of an answered check is stored as an optional field and the verdict is untouched", async () => {
  const s = await openAuthored({
    judge: async () => verdictReply("right", true),
  });
  s.callbacks().onAnswer("c1", "it tests membership");
  await settle();
  const n = s.turns.length - 1;
  const said = "Yes.";
  s.turns[n].say(said, [
    tag("verdict", { check: "c1", value: "right" }, said.length),
    tag("wait", { s: "20" }, said.length),
  ]);
  s.turns[n].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  const saved = s.row()!.checks.c1;
  assert.equal(saved.verdict, "right");
  assert.equal(saved.support, "independent");
  assert.deepEqual(eventsOf(s, "live-check-support"), [
    { check: "c1", support: "independent" },
  ]);
});

// ---------------------------------------------------------------------------
// E6 deixis, E11 lists b and c and the leak, and the challenge re-grade.
// ---------------------------------------------------------------------------

/** An authored class with x2 shown and marked, the learner's "ok" said, and
 * the tutor's next stretch handed to `second` (no check opened). */
async function authoredStretch(
  sentences: [string, ReturnType<typeof tag>[]][],
) {
  const s = await started({ stored: authored() });
  const a = "Here is the table.";
  s.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "underline", on: "x2.L1", id: "m1" }, 5),
    tag("wait", { s: "60" }, a.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  for (const [text, tags] of sentences) s.turns[1].say(text, tags);
  s.turns[1].say("Over to you.", [tag("wait", { s: "60" }, 12)]);
  s.turns[1].done();
  await settle();
  await s.advance(1000);
  return s;
}

test("E6: an unmarked 'line 4' with no check open gets an accent underline with an id, and a live-deixis log", async () => {
  const s = await authoredStretch([["Now look at line 4.", []]]);

  const inserted = (
    eventsOf(s, "live-deixis") as { action: string; part: string }[]
  ).filter((e) => e.action === "inserted");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].part, "x2.L4");
  const marks = s
    .view()
    .marks!.filter((m) => m.targets.some((t) => t.part === "L4"));
  assert.equal(marks.length, 1);
  assert.equal(marks[0].kind, "underline");
  assert.equal(marks[0].color, "accent");
  assert.match(marks[0].id ?? "", /^d\d+$/);
  // A replay never inserts another.
  s.callbacks().onReplay();
  await settle();
  await s.advance(60_000);
  assert.equal(
    (eventsOf(s, "live-deixis") as { action: string }[]).filter(
      (e) => e.action === "inserted",
    ).length,
    1,
  );
});

test("E6: a sentence that already marks its line gets no inserted mark", async () => {
  const s = await authoredStretch([
    [
      "Now look at line 4.",
      [tag("mark", { kind: "underline", on: "x2.L4", id: "m2" }, 0)],
    ],
  ]);
  assert.deepEqual(
    (eventsOf(s, "live-deixis") as { action: string }[]).filter(
      (e) => e.action === "inserted",
    ),
    [],
  );
});

test("E6: with a check open, a 'line 4' sentence gets no inserted mark", async () => {
  const s = await openAuthored();
  s.callbacks().onSay("hmm");
  await settle();
  const last = s.turns.length - 1;
  s.turns[last].say("Take your time with line 4.", []);
  s.turns[last].done();
  await settle();
  await s.advance(1000);
  assert.equal(
    (eventsOf(s, "live-sentence") as { text: string }[]).filter((e) =>
      e.text.includes("Take your time"),
    ).length,
    1,
    "the sentence was said",
  );
  assert.deepEqual(eventsOf(s, "live-deixis"), []);
  assert.equal(eventsOf(s, "live-mark").length, 1, "only the earlier mark");
});

async function openedCheckStretch(
  extra: string,
  tags: ReturnType<typeof tag>[],
) {
  const s = await openAuthored();
  s.callbacks().onSay("hmm");
  await settle();
  const last = s.turns.length - 1;
  s.turns[last].say(extra, tags);
  await settle();
  return { s, last };
}

test("E11 list b: an evaluative phrase while a check is open is dropped and the tutor told", async () => {
  const { s, last } = await openedCheckStretch("Almost there.", []);
  const hits = eventsOf(s, "live-speech-filter") as {
    list: string;
    regenerated: boolean;
  }[];
  assert.equal(hits.length, 1);
  assert.equal(hits[0].list, "b");
  assert.equal(hits[0].regenerated, true);
  s.turns[last].done();
  await s.until(() => s.turns.length === last + 2, "the re-ask");
  assert.match(
    problemsIn(s.turns[last + 1].note)[0],
    /words that judge the answer stay unsaid \(list b\)/,
  );
  assert.ok(!said(s).includes("Almost there."));
});

test("E11 list c: a part the question does not name is dropped and the tutor told", async () => {
  const { s, last } = await openedCheckStretch("Now look at line 6.", []);
  const hits = eventsOf(s, "live-speech-filter") as { list: string }[];
  assert.equal(hits.length, 1);
  assert.equal(hits[0].list, "c");
  s.turns[last].done();
  await s.until(() => s.turns.length === last + 2, "the re-ask");
  assert.match(
    problemsIn(s.turns[last + 1].note)[0],
    /parts the question does not name stay unsaid \(list c\)/,
  );
  assert.ok(!said(s).includes("line 6"));
});

test("E11: a sentence that reached audio before the check opened and would have been dropped records void_leaked", async () => {
  const s = await started({ stored: authored() });
  const a = "Here is the table.";
  s.turns[0].say(a, [
    tag("show", { id: "x2" }, 0),
    tag("mark", { kind: "underline", on: "x2.L1", id: "m1" }, 5),
    tag("wait", { s: "60" }, a.length),
  ]);
  s.turns[0].done();
  await s.until(() => s.view().phase === "listening", "the first wait");
  s.callbacks().onSay("ok");
  await settle();
  const q = "Now a question.";
  s.turns[1].say(q, [tag("check", { id: "c1" }, 0)]);
  s.turns[1].say("It is constant time because of hashing.", []);
  s.turns[1].say("Over to you.", [tag("wait", { s: "60" }, 12)]);
  s.turns[1].done();
  await settle();
  await s.advance(21_000);
  const leaks = (
    eventsOf(s, "live-speech-filter") as { leaked?: boolean; list: string }[]
  ).filter((e) => e.leaked);
  assert.equal(leaks.length, 1);
  assert.equal(leaks[0].list, "a");
  s.callbacks().onAnswer("c1", "it tests membership");
  await settle();
  const n = s.turns.length - 1;
  const t = "Yes.";
  s.turns[n].say(t, [
    tag("verdict", { check: "c1", value: "right" }, t.length),
    tag("wait", { s: "20" }, t.length),
  ]);
  s.turns[n].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.row()!.checks.c1.support, "void_leaked");
  assert.deepEqual(eventsOf(s, "live-check-support"), [
    { check: "c1", support: "void_leaked" },
  ]);
});

/** An authored check answered and given its verdict "wrong" by the app; the
 * second judge call (the challenge's re-grade) answers `regrade`. */
async function challengedClass(regrade: Record<string, unknown>) {
  const payloads: { answer: string; challenge?: { claim: string } }[] = [];
  let call = 0;
  const s = await openAuthored({
    judge: async (request: {
      answer: string;
      challenge?: { claim: string };
    }) => {
      payloads.push(request);
      return call++ === 0 ? verdictReply("wrong", false) : regrade;
    },
  });
  s.callbacks().onAnswer("c1", "it is faster");
  await settle();
  const n = s.turns.length - 1;
  const t = "Not yet.";
  s.turns[n].say(t, [
    tag("verdict", { check: "c1", value: "wrong" }, t.length),
    tag("wait", { s: "20" }, t.length),
  ]);
  s.turns[n].done();
  await s.until(() => s.view().phase === "listening", "the verdict");
  assert.equal(s.row()!.checks.c1.verdict, "wrong");
  const before = s.turns.length;
  s.callbacks().onSay("but I said it hashes, that is the membership test");
  await settle();
  assert.equal(s.turns.length, before + 1);
  return { s, payloads, note: s.turns[before].note };
}

test("a challenge that names a misjudged element changes the recorded verdict and the tutor is told", async () => {
  const { s, payloads, note } = await challengedClass(
    verdictReply("right", true, { changed: true, misjudgedElement: "e1" }),
  );
  assert.equal(payloads.length, 2);
  assert.match(payloads[1].challenge?.claim ?? "", /I said it hashes/);
  assert.equal(s.row()!.checks.c1.verdict, "right");
  assert.match(note, /\[the app judged check c1: right;/);
  assert.match(
    note,
    /\[the app re-graded check c1 after the learner's challenge and the judgement changed\]/,
  );
  assert.deepEqual(
    (
      eventsOf(s, "live-verdict-challenge") as {
        changed: boolean;
        element?: string;
      }[]
    ).map((e) => [e.changed, e.element]),
    [[true, "e1"]],
  );
});

test("mere pushback keeps the verdict: no element is named, so nothing changes", async () => {
  const { s, payloads, note } = await challengedClass(
    verdictReply("right", true, { changed: true }),
  );
  assert.equal(payloads.length, 2);
  assert.equal(s.row()!.checks.c1.verdict, "wrong");
  assert.match(note, /\[the app judged check c1: wrong;/);
  assert.doesNotMatch(note, /re-graded/);
  assert.deepEqual(
    (eventsOf(s, "live-verdict-challenge") as { changed: boolean }[]).map(
      (e) => e.changed,
    ),
    [false],
  );
});
