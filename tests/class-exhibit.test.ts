import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeClassPlan,
  normalizeExhibit,
} from "../scripts/lib/class-plan-schema.mjs";
import type { ClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import {
  LiveSlideError,
  SLIDE_CHECKING_LINE,
  SLIDE_DRAWING_LINE,
  SLIDE_PHOTO_LINE,
  SLIDE_QUESTION_MAX,
  SLIDE_STALL_MS,
  acceptSlide,
  classExhibitPayload,
  makeSlide,
} from "../src/live-exhibit";
import type { LiveSlideHost, MakeSlideInput } from "../src/live-exhibit";
import { DRAWN_SVG, planFixture } from "./class-plan-fixture";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

const plan = (): ClassPlan => normalizeClassPlan(planFixture()).plan;

const input = (over: Partial<MakeSlideInput> = {}): MakeSlideInput => {
  const p = plan();
  return {
    id: "y1",
    rowKey: "PY:T05",
    topic: { track: "PY", id: "T05", name: "Queues" },
    plan: p,
    point: "p2",
    ask: {
      brief: "A trace of three calls on a small queue.",
      because: "They think dequeue takes the newest item.",
    },
    question: ["wait, doesn't dequeue take the last one I added?"],
    recent: [
      { role: "tutor", text: "Dequeue gives back the front item." },
      { role: "learner", text: "wait, doesn't dequeue take the last one?" },
    ],
    onScreen: [p.exhibits[0]],
    asked: [],
    curriculum: "CURRICULUM",
    ...over,
  };
};

const stepsSlide = (): J => ({
  title: "Three calls, traced",
  block: {
    kind: "steps",
    alt: "A queue after each of three calls.",
    frames: [
      { caption: "enqueue 5", cells: ["5"] },
      { caption: "enqueue 8", cells: ["5", "8"] },
      { caption: "dequeue returns 5", cells: ["8"] },
    ],
  },
  facts: ["After enqueue 5, enqueue 8 and one dequeue, 8 is at the front."],
});

/** A 1x1 PNG, as the picture route would send it. */
const PHOTO = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  width: 640,
  height: 480,
  description: "An open hard drive.",
};

interface Call {
  operation: string;
  payload: J;
  signal?: AbortSignal;
}

/** A host whose relay answers `class-exhibit` with `reply` (streaming `text`
 * first) and a figure with DRAWN_SVG unless told otherwise. */
function fakeHost(
  options: {
    reply?: (payload: J) => J;
    texts?: string[];
    fail?: Error;
    figure?: (payload: J) => J;
    photo?: J | null;
    hang?: boolean;
    hangFigure?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const pictures = new Map<string, { owner?: string; key: string }>();
  const deleted: string[] = [];
  const logs: [string, unknown][] = [];
  const waitAbort = (signal?: AbortSignal) =>
    new Promise<never>((_, reject) => {
      const stop = () => reject(new Error("The operation was aborted."));
      if (signal?.aborted) stop();
      signal?.addEventListener("abort", stop, { once: true });
    });
  const host: LiveSlideHost = {
    async request(operation: string, payload: unknown, opts?: J) {
      calls.push({
        operation,
        payload: payload as J,
        signal: opts?.signal,
      });
      if (operation === "classroom-figure") {
        if (options.hangFigure) return waitAbort(opts?.signal);
        const p = payload as J;
        return {
          requestId: p.requestId,
          description: "A row of boxes.",
          ...(options.figure ?? (() => ({ svg: DRAWN_SVG })))(p),
        };
      }
      for (const text of options.texts ?? []) opts?.onText?.(text);
      if (options.hang) return waitAbort(opts?.signal);
      if (options.fail) throw options.fail;
      const p = payload as J;
      const reply = (
        options.reply ??
        (() => ({
          requestId: p.requestId,
          text: "Three calls",
          exhibit: stepsSlide(),
        }))
      )(p);
      // Without scripted texts, the reply's own text streams as written.
      if (!options.texts && typeof reply?.text === "string")
        opts?.onText?.(reply.text);
      return reply;
    },
    picture: (async (_body: unknown, signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error("aborted");
      return options.photo === undefined ? PHOTO : options.photo;
    }) as LiveSlideHost["picture"],
    log: (type: string, data?: unknown) => void logs.push([type, data]),
    store: {
      async savePicture(id, key, _type, _blob, owner) {
        pictures.set(id, { key, ...(owner ? { owner } : {}) });
      },
      async deletePicture(id) {
        deleted.push(id);
        pictures.delete(id);
      },
    },
  };
  return { host, calls, pictures, deleted, logs };
}

const fails = async (run: Promise<unknown>, code: string) => {
  await assert.rejects(run, (error: unknown) => {
    assert.ok(error instanceof LiveSlideError, String(error));
    assert.equal(error.code, code, error.message);
    return true;
  });
};

test("the request carries the point, the ask, the learner's words, what is on screen and the checks still ahead", () => {
  const p = plan();
  const payload = classExhibitPayload(
    input({
      asked: ["c1"],
      learner: { words: "I know lists.", profile: { level: 1 }, style: "x" },
      hasPicture: () => true,
    }),
    "req-1",
  );
  assert.deepEqual(Object.keys(payload), [
    "requestId",
    "id",
    "topic",
    "point",
    "ask",
    "question",
    "recent",
    "onScreen",
    "planFacts",
    "checksAhead",
    "learner",
    "curriculum",
  ]);
  assert.equal(payload.requestId, "req-1");
  assert.equal(payload.id, "y1");
  assert.deepEqual(payload.topic, { track: "PY", id: "T05", name: "Queues" });
  assert.deepEqual(payload.point, {
    id: "p2",
    goal: p.points[1].goal,
    facts: p.points[1].facts,
    example: p.points[1].example,
  });
  assert.deepEqual(payload.ask, input().ask);
  assert.equal(
    payload.question,
    "wait, doesn't dequeue take the last one I added?",
  );
  assert.equal(payload.recent.length, 2);
  assert.deepEqual(payload.onScreen, [
    {
      id: "x1",
      kind: "code",
      digest: "```python\nq = deque()\nq.append(3)\nq.popleft()\n```",
    },
  ]);
  assert.deepEqual(
    payload.planFacts.map((f: J) => f.id),
    ["p1", "p2", "p3"],
  );
  // c1 was asked; c2 is ahead, with its answer key and its right option on
  // its own, which the leak check looks for.
  assert.deepEqual(payload.checksAhead, [
    {
      prompt: "What does popleft cost on a deque?",
      answer: "Constant, since nothing is shifted.",
      right: "Constant time",
    },
  ]);
  assert.deepEqual(payload.learner, {
    profile: { level: 1 },
    note: "I know lists.",
    style: "x",
  });
  // The curriculum is last: the relay caches it.
  assert.equal(payload.curriculum, "CURRICULUM");
});

test("the request keeps the learner's latest words and the last ten turns", () => {
  const many = Array.from(
    { length: 30 },
    (_, i) => `line ${i} ${"w".repeat(100)}`,
  );
  const payload = classExhibitPayload(
    input({
      question: many,
      recent: Array.from({ length: 14 }, (_, i) => ({
        role: i % 2 ? "learner" : "tutor",
        text: i === 13 ? "x".repeat(900) : `turn ${i}`,
      })) as J,
    }),
    "r",
  );
  assert.equal(payload.question.length, SLIDE_QUESTION_MAX);
  assert.ok(payload.question.endsWith(many[29]));
  assert.ok(payload.question.startsWith("…"));
  assert.equal(payload.recent.length, 10);
  assert.equal(payload.recent[0].text, "turn 4");
  assert.equal(payload.recent[9].text.length, 600);
  assert.ok(!("learner" in payload));
});

test("the request refuses an id or a point that is not the class's own", () => {
  assert.throws(() => classExhibitPayload(input({ id: "x1" }), "r"), {
    code: "FAILED",
  });
  assert.throws(() => classExhibitPayload(input({ point: "p9" }), "r"), {
    code: "FAILED",
  });
});

test("a reply is read the way the relay reads a last attempt", () => {
  const made = acceptSlide(
    { requestId: "r", text: "x", exhibit: stepsSlide() },
    "r",
  );
  assert.deepEqual(made, stepsSlide());
  for (const reply of [
    { requestId: "other", exhibit: stepsSlide() },
    { requestId: "r", exhibit: { ...stepsSlide(), id: "y1" } },
    { requestId: "r", exhibit: { block: stepsSlide().block } },
    { requestId: "r", exhibit: { ...stepsSlide(), block: { kind: "x" } } },
    null,
  ])
    assert.throws(() => acceptSlide(reply, "r"), { code: "REFUSED" });
});

test("a reply whose block is already drawn, or already holds a picture, is refused", () => {
  const svg = {
    title: "A queue",
    block: {
      kind: "svg",
      alt: "A queue of three boxes.",
      shows: "Three boxes in a row, front on the left.",
      svg: DRAWN_SVG,
    },
    facts: ["The front is on the left."],
  };
  const photo = {
    title: "A queue",
    block: {
      kind: "photo",
      alt: "People in a queue.",
      search: "people queue",
      shows: "A queue of people.",
      picture: { id: "pic-aaaaaaaa", mediaType: "image/png" },
    },
    facts: ["The front is served first."],
  };
  for (const exhibit of [svg, photo])
    assert.throws(
      () => acceptSlide({ requestId: "r", text: "x", exhibit }, "r"),
      (error: unknown) =>
        error instanceof LiveSlideError &&
        error.code === "REFUSED" &&
        /write only its alt and shows/.test(error.message),
    );
});

/** The fixture with c2's right option one the plan's facts never state. */
const leakyPlan = (): ClassPlan => {
  const raw = planFixture();
  raw.checks[1].options[0].text = "Amortised constant time";
  return normalizeClassPlan(raw).plan;
};

test("a slide that gives away a check still ahead is refused (CHECK); a fair one is not", () => {
  // c2 ("What does popleft cost on a deque?") is ahead; its right option is
  // "Amortised constant time", which no fact of the plan states.
  const payload = classExhibitPayload(
    input({ plan: leakyPlan(), asked: ["c1"] }),
    "r",
  );
  const leak = {
    ...stepsSlide(),
    facts: ["Popleft on a deque takes amortised constant time."],
  };
  assert.throws(
    () =>
      acceptSlide({ requestId: "r", text: "x", exhibit: leak }, "r", payload),
    (error: unknown) =>
      error instanceof LiveSlideError &&
      error.code === "CHECK" &&
      // The diagnostics message never carries the answer's words.
      !/constant/i.test(error.message),
  );
  // The same slide is fine once that check was asked, ...
  const after = classExhibitPayload(
    input({ plan: leakyPlan(), asked: ["c1", "c2"] }),
    "r",
  );
  assert.doesNotThrow(() =>
    acceptSlide({ requestId: "r", text: "x", exhibit: leak }, "r", after),
  );
  // ... a fair slide is fine while it is still ahead, ...
  assert.deepEqual(
    acceptSlide(
      { requestId: "r", text: "x", exhibit: stepsSlide() },
      "r",
      payload,
    ),
    stepsSlide(),
  );
  // ... and so is one that says only what the plan's facts already say
  // (the fixture's p3: "both operations take constant time").
  const grounded = classExhibitPayload(input({ asked: ["c1"] }), "r");
  assert.doesNotThrow(() =>
    acceptSlide(
      {
        requestId: "r",
        text: "x",
        exhibit: { ...stepsSlide(), facts: ["Popleft takes constant time."] },
      },
      "r",
      grounded,
    ),
  );
});

test("makeSlide ends with CHECK when the reply gives a check away, before any figure pass", async () => {
  const { host, calls } = fakeHost({
    reply: (p) => ({
      requestId: p.requestId,
      text: "Popleft cost",
      exhibit: {
        title: "Popleft: amortised constant time",
        block: {
          kind: "svg",
          alt: "A deque.",
          shows: "A deque whose front box is taken off.",
        },
        facts: ["Popleft takes the front box."],
      },
    }),
  });
  await fails(
    makeSlide(host, input({ plan: leakyPlan(), asked: ["c1"] })),
    "CHECK",
  );
  assert.deepEqual(
    calls.map((c) => c.operation),
    ["class-exhibit"],
  );
});

test("a slide is made, its progress lines streamed, and returned finished", async () => {
  const { host, calls } = fakeHost({
    texts: [
      "Three calls",
      "Three calls\nWhat is left",
      "Three calls\nWhat is left",
    ],
  });
  const lines: string[][] = [];
  let clock = 1000;
  const made = await makeSlide(host, input(), {
    onLine: (l) => lines.push(l),
    now: () => (clock += 500),
    newId: () => "req-9",
  });
  assert.deepEqual(lines, [["Three calls"], ["Three calls", "What is left"]]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, "class-exhibit");
  assert.equal(calls[0].payload.requestId, "req-9");
  assert.deepEqual(made, {
    id: "y1",
    title: "Three calls, traced",
    block: stepsSlide().block,
    facts: stepsSlide().facts,
    about: input().ask.brief,
    askedAt: 1500,
    readyAt: 2000,
  });
  // What is returned reads back as a stored class will read it.
  assert.deepEqual(
    normalizeExhibit(
      { id: made.id, title: made.title, block: made.block, facts: made.facts },
      { stored: true },
    ).block,
    made.block,
  );
});

test("a rewritten first draft shows a checking line until the new text comes", async () => {
  const { host } = fakeHost({ texts: ["Draft one", "", "Draft two"] });
  const lines: string[][] = [];
  await makeSlide(host, input(), { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines, [
    ["Draft one"],
    [SLIDE_CHECKING_LINE],
    ["Draft two"],
  ]);
});

test("an svg slide is drawn by the plan's figure pass, with ids asked for", async () => {
  const svg = {
    title: "The line",
    block: {
      kind: "svg",
      alt: "A queue.",
      shows: "Three boxes; front is labelled.",
    },
    facts: ["The front box is the oldest."],
  };
  const { host, calls } = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A queue", exhibit: svg }),
  });
  const lines: string[][] = [];
  const made = await makeSlide(host, input(), { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines.at(-1), ["A queue", SLIDE_DRAWING_LINE]);
  const figure = calls.find((c) => c.operation === "classroom-figure")!;
  assert.match(figure.payload.figurePolicy, /its own id attribute/);
  // The drawing is told the point's facts and the slide's own.
  assert.match(figure.payload.slide.script, /The front box is the oldest\./);
  assert.match(figure.payload.slide.script, /Dequeue removes and returns/);
  assert.equal(figure.payload.slide.title, "The line");
  assert.equal(made.block.kind, "svg");
  assert.match((made.block as J).svg, /id="front"/);
});

test("a figure that is not drawn, or comes back unsafe, fails the slide", async () => {
  const svg = {
    block: { kind: "svg", alt: "A queue.", shows: "Three boxes." },
    facts: ["Three boxes."],
  };
  for (const figure of [
    () => ({ svg: "" }),
    () => ({ svg: "<svg><script>x</script></svg>" }),
  ]) {
    const { host } = fakeHost({
      reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: svg }),
      figure,
    });
    await fails(makeSlide(host, input()), "FAILED");
  }
});

test("a photo slide is found and stored under the class's row, owned by the live class", async () => {
  const photo = {
    block: {
      kind: "photo",
      alt: "A hard drive.",
      search: "hard drive platter",
      shows: "An open hard drive.",
    },
    facts: ["A hard drive stores data on spinning platters."],
  };
  const { host, pictures } = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: photo }),
  });
  const lines: string[][] = [];
  const made = await makeSlide(host, input(), { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines.at(-1), ["A", SLIDE_PHOTO_LINE]);
  const id = (made.block as J).picture.id;
  assert.deepEqual(pictures.get(id), { key: "PY:T05", owner: "live" });

  // No photo found: the slide fails as NO_PHOTO and nothing is left behind.
  const none = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: photo }),
    photo: null,
  });
  await assert.rejects(makeSlide(none.host, input()), (error: unknown) => {
    assert.ok(error instanceof LiveSlideError);
    assert.equal(error.code, "NO_PHOTO");
    assert.equal(error.message, "No picture was found (none).");
    return true;
  });
  assert.equal(none.pictures.size, 0);
});

test("a photo slide whose picture request fails is NO_PHOTO too (an svg not drawn stays FAILED, above)", async () => {
  const photo = {
    block: {
      kind: "photo",
      alt: "A hard drive.",
      search: "hard drive platter",
      shows: "An open hard drive.",
    },
    facts: ["A hard drive stores data on spinning platters."],
  };
  const broken = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: photo }),
  });
  broken.host.picture = (async () => {
    throw new Error("relay down");
  }) as LiveSlideHost["picture"];
  await assert.rejects(makeSlide(broken.host, input()), (error: unknown) => {
    assert.ok(error instanceof LiveSlideError);
    assert.equal(error.code, "NO_PHOTO");
    assert.equal(error.message, "No picture was found (failed).");
    return true;
  });
});

test("Stop ends the request at once, and a stored photo is let go", async () => {
  const stop = new AbortController();
  const { host, calls } = fakeHost({ hang: true });
  const run = makeSlide(host, input(), { signal: stop.signal });
  await new Promise((r) => setImmediate(r));
  stop.abort();
  await fails(run, "STOPPED");
  assert.ok(calls[0].signal?.aborted, "the relay saw the caller go");

  // Stopped during the figure pass.
  const photo = {
    block: { kind: "svg", alt: "A.", shows: "B." },
    facts: ["C."],
  };
  const later = new AbortController();
  const mid = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: photo }),
    hangFigure: true,
  });
  const running = makeSlide(mid.host, input(), { signal: later.signal });
  await new Promise((r) => setTimeout(r, 5));
  later.abort();
  await fails(running, "STOPPED");

  // Already stopped: nothing is asked.
  const gone = fakeHost();
  const dead = new AbortController();
  dead.abort();
  await fails(
    makeSlide(gone.host, input(), { signal: dead.signal }),
    "STOPPED",
  );
});

test("a photo stored just before Stop is deleted", async () => {
  const photo = {
    block: {
      kind: "photo",
      alt: "A hard drive.",
      search: "hard drive",
      shows: "A drive.",
    },
    facts: ["A drive spins."],
  };
  const stop = new AbortController();
  const f = fakeHost({
    reply: (p) => ({ requestId: p.requestId, text: "A", exhibit: photo }),
  });
  const save = f.host.store.savePicture;
  f.host.store.savePicture = async (...args) => {
    await save(...args);
    stop.abort();
  };
  await fails(makeSlide(f.host, input(), { signal: stop.signal }), "STOPPED");
  await new Promise((r) => setImmediate(r));
  assert.equal(f.pictures.size, 0);
  assert.equal(f.deleted.length, 1);
});

/** A clock the test moves by hand, for the stall guard. */
function handClock() {
  let at = 0;
  let next = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();
  return {
    setTimeout(fn: () => void, ms: number) {
      const id = next++;
      timers.set(id, { due: at + ms, fn });
      return id;
    },
    clearTimeout(id: unknown) {
      timers.delete(id as number);
    },
    now: () => at,
    /** Moves the clock on, running every timer that falls due. */
    advance(ms: number) {
      const until = at + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.due <= until)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (!due) break;
        timers.delete(due[0]);
        at = due[1].due;
        due[1].fn();
      }
      at = until;
    },
    pending: () => timers.size,
  };
}

/** A slide writer the test drives: it streams what the test says, when the
 * test says, and answers when told. */
function handWriter() {
  const { host, calls } = fakeHost();
  let onText: ((text: string) => void) | undefined;
  let answer: ((reply: unknown) => void) | undefined;
  let requestId = "";
  const base = host.request;
  host.request = ((operation: string, payload: unknown, opts?: J) => {
    if (operation !== "class-exhibit") return base(operation, payload, opts);
    calls.push({ operation, payload: payload as J, signal: opts?.signal });
    requestId = (payload as J).requestId;
    onText = opts?.onText;
    return new Promise<unknown>((resolve, reject) => {
      answer = resolve;
      opts?.signal?.addEventListener("abort", () =>
        reject(new Error("The operation was aborted.")),
      );
    });
  }) as LiveSlideHost["request"];
  return {
    host,
    calls,
    write: (text: string) => onText?.(text),
    finish: () =>
      answer?.({
        requestId,
        text: "Three calls",
        exhibit: stepsSlide(),
      }),
  };
}

const tick = () => new Promise((r) => setImmediate(r));

test("a slide has no time limit while its writer makes progress", async () => {
  const clock = handClock();
  const w = handWriter();
  const lines: string[][] = [];
  const run = makeSlide(w.host, input(), {
    clock,
    onLine: (l) => lines.push(l),
  });
  await tick();
  // Well past three minutes, with something new every so often: never given
  // up.
  let text = "";
  for (let minute = 1; minute <= 5; minute++) {
    clock.advance(SLIDE_STALL_MS - 30_000);
    text = text ? `${text}\nStep ${minute}` : `Step ${minute}`;
    w.write(text);
  }
  assert.equal(clock.now(), 5 * (SLIDE_STALL_MS - 30_000));
  assert.ok(clock.now() > 3 * 60_000, "past the old 3-minute limit");
  assert.equal(w.calls[0].signal?.aborted, false, "still going");
  w.finish();
  const made = await run;
  assert.equal(made.id, "y1");
  assert.deepEqual(lines.at(-1), [
    "Step 1",
    "Step 2",
    "Step 3",
    "Step 4",
    "Step 5",
  ]);
  assert.equal(clock.pending(), 0, "the stall clock is stopped once it is in");
});

test("the relay's keep-alive (the same text again) keeps a slide going while its text stands still", async () => {
  // Room for the relay's own stall retry: 15 s after the last keep-alive
  // plus its 90 s idle guard, before the page would give up.
  assert.ok(SLIDE_STALL_MS > 15_000 + 90_000);
  const clock = handClock();
  const w = handWriter();
  const lines: string[][] = [];
  const run = makeSlide(w.host, input(), {
    clock,
    onLine: (l) => lines.push(l),
  });
  await tick();
  // Lines in the first 10 s, then the model writes the exhibit JSON (or
  // thinks) for 100 s: no change to the text, only keep-alives every 15 s.
  w.write("Step 1");
  clock.advance(10_000);
  w.write("Step 1\nStep 2");
  for (let s = 0; s < 100_000; s += 15_000) {
    clock.advance(15_000);
    w.write("Step 1\nStep 2");
  }
  // And once more past a full stall from the last line, all keep-alive.
  clock.advance(SLIDE_STALL_MS - 1);
  assert.equal(w.calls[0].signal?.aborted, false, "never STALLED");
  w.finish();
  const made = await run;
  assert.equal(made.id, "y1");
  // The card's step text stayed honest: no line repeated or added.
  assert.deepEqual(lines, [["Step 1"], ["Step 1", "Step 2"]]);
});

test("a writer silent for SLIDE_STALL_MS is given up as STALLED, before or after its first line", async () => {
  // Silent from the start.
  const quiet = handClock();
  const a = handWriter();
  const first = makeSlide(a.host, input(), { clock: quiet });
  await tick();
  quiet.advance(SLIDE_STALL_MS - 1);
  assert.equal(a.calls[0].signal?.aborted, false);
  quiet.advance(1);
  await fails(first, "STALLED");
  assert.equal(a.calls[0].signal?.aborted, true, "the relay saw it go");

  // Silent after a line; a fresh start ("") counts as progress.
  const later = handClock();
  const b = handWriter();
  const second = makeSlide(b.host, input(), { clock: later });
  await tick();
  b.write("One");
  later.advance(SLIDE_STALL_MS - 1);
  b.write("");
  later.advance(SLIDE_STALL_MS - 1);
  assert.equal(b.calls[0].signal?.aborted, false, "a restart is progress");
  later.advance(1);
  await fails(second, "STALLED");

  // A shorter stall is the caller's to choose; Stop still wins.
  const own = handClock();
  const c = handWriter();
  const stop = new AbortController();
  const third = makeSlide(c.host, input(), {
    clock: own,
    stallMs: 10,
    signal: stop.signal,
  });
  await tick();
  stop.abort();
  own.advance(10);
  await fails(third, "STOPPED");
});

test("a reply the relay refused, or that cannot be used, is REFUSED; anything else FAILED", async () => {
  await fails(
    makeSlide(
      fakeHost({
        fail: new Error("Claude's answer failed validation: text must be"),
      }).host,
      input(),
    ),
    "REFUSED",
  );
  await fails(
    makeSlide(
      fakeHost({ reply: () => ({ requestId: "someone-else" }) }).host,
      input(),
    ),
    "REFUSED",
  );
  await fails(
    makeSlide(
      fakeHost({ fail: new Error("The study bridge is not running.") }).host,
      input(),
    ),
    "FAILED",
  );
});

test("a screen that throws never stops the slide", async () => {
  const { host, logs } = fakeHost({ texts: ["One"] });
  const made = await makeSlide(host, input(), {
    onLine: () => {
      throw new Error("screen gone");
    },
  });
  assert.equal(made.id, "y1");
  assert.ok(logs.some(([type]) => type === "live-slide-screen-failed"));
});
