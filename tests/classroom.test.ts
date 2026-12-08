import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import {
  acceptDeck,
  acceptTeacherReply,
  checkTally,
  classroomPayload,
  classroomTurnPayload,
  createClassroom,
  failedSinceClass,
  previousClassOf,
  validateDeck,
} from "../src/classroom";
import type { AttemptRecord } from "../src/attempt-record";
import type { TurnRequest } from "../src/classroom-player";
import type { ClassroomTopic } from "../src/classroom-types";

const topic = {
  track: "dsa",
  id: "queues",
  name: "Queues",
  depth: 2,
  objectives: [
    { id: "q1", description: "Explain FIFO." },
    { id: "q2", description: "Use a queue in a BFS." },
  ],
  // Fields the request must not carry.
  extra: "ignored",
} as unknown as ClassroomTopic;

const words = (n: string) =>
  `This is the narration for ${n}, spoken in plain words.`;
const prose = (text: string) => ({ kind: "prose", text });
const deck = () => ({
  v: 1,
  title: "How a queue works",
  summary: "First in, first out.",
  minutes: 8,
  methods: ["worked-example", "predict-trace"],
  slides: [
    {
      id: "intro",
      title: "Why queues",
      blocks: [],
      script: words("the intro"),
    },
    {
      id: "idea",
      title: "The idea",
      blocks: [prose("Oldest leaves first.")],
      script: `Look at the rule. [[show 0]] The oldest item leaves first and that is all.`,
      check: {
        kind: "short",
        prompt: "Which item leaves first?",
        answer: "The oldest one.",
      },
    },
    {
      id: "example",
      title: "An example",
      blocks: [prose("Three people line up.")],
      script: `[[show 0]] ${words("the example")}`,
      check: {
        kind: "choice",
        prompt: "Who is served first?",
        options: [
          { id: "first", text: "The first to arrive" },
          { id: "last", text: "The last to arrive" },
        ],
        correctId: "first",
        answer: "The first to arrive is served first.",
      },
    },
    { id: "recap", title: "Recap", blocks: [], script: words("the recap") },
  ],
});

const previous = {
  title: "Old title",
  opening: "Picture a line at a coffee shop.",
  outline: ["Opening", "Recap"],
};

test("the classroom payload carries exactly what docs/CLASSROOM.md lists", () => {
  const docs = readFileSync("docs/CLASSROOM.md", "utf8").replace(/\s+/g, " ");
  assert.ok(
    docs.includes(
      "`classroom` payload: `{ requestId, pathTopics?, attemptRecord?, methodsTried?, contrastWith?, topic: { track, id, name, depth, objectives: [{ id, description }] }, rating?, learnerWords?, learnerProfile?, learnerStyle?, previousClass?: { title, opening, outline }, classroomPolicy, curriculum }`",
    ),
  );
  const full = classroomPayload(topic, 1, "req-1", "CURRICULUM", previous);
  assert.deepEqual(full, {
    requestId: "req-1",
    topic: {
      track: "dsa",
      id: "queues",
      name: "Queues",
      depth: 2,
      objectives: [
        { id: "q1", description: "Explain FIFO." },
        { id: "q2", description: "Use a queue in a BFS." },
      ],
    },
    rating: 1,
    previousClass: previous,
    classroomPolicy: CLASSROOM_POLICY,
    curriculum: "CURRICULUM",
  });
  assert.deepEqual(Object.keys(full).sort(), [
    "classroomPolicy",
    "curriculum",
    "previousClass",
    "rating",
    "requestId",
    "topic",
  ]);
});

test("a regenerated class is told the old title, opening and outline, without marks", () => {
  const old = {
    v: 1,
    title: "Queues in a coffee line",
    summary: "s",
    minutes: 5,
    methods: ["worked-example"],
    slides: [
      {
        id: "intro",
        title: "Opening",
        blocks: [{ kind: "code", language: "python", code: "q = []" }],
        script: "Picture a line. [[show 0]] This list is the line.",
      },
      { id: "recap", title: "Recap", blocks: [], script: "That is all." },
    ],
  } as unknown as Parameters<typeof previousClassOf>[0];
  assert.deepEqual(previousClassOf(old), {
    title: "Queues in a coffee line",
    opening: "Picture a line. This list is the line.",
    outline: ["Opening", "Recap"],
  });
});

test("rating and previousClass are left out when not given, and a rating of 0 is kept", () => {
  const bare = classroomPayload(topic, undefined, "req-2", "C");
  assert.deepEqual(Object.keys(bare).sort(), [
    "classroomPolicy",
    "curriculum",
    "requestId",
    "topic",
  ]);
  assert.equal(classroomPayload(topic, 0, "req-3", "C").rating, 0);
});

test("the turn payload adds the request id and the turn policy", () => {
  const request: TurnRequest = {
    kind: "question",
    deck: { title: "How a queue works" },
    slide: {
      id: "idea",
      title: "The idea",
      spoken: "Spoken.",
      shown: "Shown.",
    },
    learner: "Why?",
    heard: "Look at",
    unheard: "the rule.",
    history: [{ role: "learner", text: "Hi" }],
  };
  const payload = classroomTurnPayload(request, "req-4");
  assert.deepEqual(payload, {
    ...request,
    requestId: "req-4",
    classroomPolicy: CLASSROOM_TURN_POLICY,
  });
  assert.notEqual(CLASSROOM_TURN_POLICY, CLASSROOM_POLICY);
});

test("a deck reply is accepted only for its own request and when valid", () => {
  const good = acceptDeck({ requestId: "r1", deck: deck() }, "r1");
  assert.equal(good.title, "How a queue works");
  assert.equal(good.slides.length, 4);
  assert.throws(
    () => acceptDeck({ requestId: "other", deck: deck() }, "r1"),
    /not for this class/,
  );
  assert.throws(() => acceptDeck({ deck: deck() }, "r1"), /not for this class/);
  assert.throws(() => acceptDeck("nope", "r1"), /not for this class/);
  const broken = deck();
  broken.slides[1].script = "No marks at all in this narration of the slide.";
  assert.throws(
    () => acceptDeck({ requestId: "r1", deck: broken }, "r1"),
    /not usable/,
  );
  assert.throws(
    () => acceptDeck({ requestId: "r1", deck: { v: 1 } }, "r1"),
    /not usable/,
  );
});

test("the store's deck validator keeps valid decks and drops the rest", () => {
  assert.equal(validateDeck(deck())?.title, "How a queue works");
  assert.equal(validateDeck({ v: 1 }), undefined);
  assert.equal(validateDeck(undefined), undefined);
});

test("a teacher reply is checked for the kind of turn", () => {
  assert.deepEqual(
    acceptTeacherReply(
      { text: "Yes.", resume: "continue", resolved: false, requestId: "x" },
      "question",
    ),
    { text: "Yes.", resume: "continue", resolved: false },
  );
  assert.equal(
    acceptTeacherReply(
      { text: "Close.", resume: "continue", verdict: "partly" },
      "check",
    ).verdict,
    "partly",
  );
  assert.throws(() => acceptTeacherReply({ text: "Close." }, "question"));
  assert.throws(
    () => acceptTeacherReply({ text: "Yes.", resume: "continue" }, "question"),
    /needs resolved/,
  );
  assert.throws(() =>
    acceptTeacherReply({ text: "Hm.", resume: "continue" }, "check"),
  );
  assert.throws(() => acceptTeacherReply(undefined, "question"));
});

test("the tally counts verdicts of the slides that have checks", () => {
  const input = validateDeck(deck());
  assert.ok(input);
  assert.deepEqual(
    checkTally(input, { idea: "right", example: "skipped", intro: "right" }),
    { total: 2, right: 1, partly: 0, "not-yet": 0, skipped: 1 },
  );
  assert.deepEqual(checkTally(input, {}), {
    total: 2,
    right: 0,
    partly: 0,
    "not-yet": 0,
    skipped: 0,
  });
});

const point = (i: number) => ({
  objectiveId: "q1",
  depth: 1,
  facet: `f${i}`,
  text: "t",
  seen: 1,
});
const attempts = (over: Partial<AttemptRecord> = {}): AttemptRecord => ({
  topic: "dsa:queues",
  updatedAt: "2026-12-02T10:00:00.000Z",
  solid: [],
  improving: [],
  stuck: [point(1)],
  ...over,
});

test("follow-up fields are sent only when given, with each list capped at 8", () => {
  const plain = classroomPayload(topic, undefined, "r1", "C");
  assert.equal("attemptRecord" in plain, false);
  assert.equal("methodsTried" in plain, false);
  assert.equal("contrastWith" in plain, false);
  const many = Array.from({ length: 12 }, (_, i) => point(i));
  const sent = classroomPayload(
    topic,
    undefined,
    "r1",
    "C",
    previous,
    {},
    {
      attemptRecord: attempts({ solid: many, improving: many, stuck: many }),
      methodsTried: ["parsons"],
    },
  );
  assert.equal(sent.attemptRecord?.solid.length, 8);
  assert.equal(sent.attemptRecord?.improving.length, 8);
  assert.equal(sent.attemptRecord?.stuck.length, 8);
  assert.deepEqual(sent.methodsTried, ["parsons"]);
});

test("contrastWith python is sent for TS topics T01-T05 only", () => {
  const as = (track: string, id: string) =>
    ({ ...topic, track, id }) as unknown as ClassroomTopic;
  for (const id of ["T01", "T03", "T05"])
    assert.equal(
      (classroomPayload(as("TS", id), undefined, "r", "C") as any).contrastWith,
      "python",
    );
  for (const [track, id] of [
    ["TS", "T06"],
    ["TS", "T10"],
    ["PY", "T01"],
  ])
    assert.equal(
      "contrastWith" in classroomPayload(as(track, id), undefined, "r", "C"),
      false,
    );
});

test("a stored class is replaced only by a failure after it finished (or was created)", () => {
  const finished = {
    createdAt: "2026-12-01T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:00.000Z",
  };
  const unfinished = { createdAt: "2026-12-02T09:00:00.000Z" };
  const later = attempts({ lastFailureAt: "2026-12-02T10:00:00.000Z" });
  const earlier = attempts({ lastFailureAt: "2026-12-01T12:00:00.000Z" });
  assert.equal(failedSinceClass(later, finished), true);
  assert.equal(failedSinceClass(earlier, finished), false);
  assert.equal(failedSinceClass(earlier, unfinished), false);
  assert.equal(failedSinceClass(later, unfinished), true);
  assert.equal(failedSinceClass(attempts(), finished), false);
  assert.equal(failedSinceClass(undefined, finished), false);
});

test("a deck saved without methods still validates, with none", () => {
  const old: any = deck();
  delete old.methods;
  assert.deepEqual(validateDeck(old)?.methods, []);
  assert.deepEqual(validateDeck(deck())?.methods, [
    "worked-example",
    "predict-trace",
  ]);
  assert.throws(
    () => acceptDeck({ requestId: "r", deck: old }, "r"),
    /methods/,
  );
});

test("a legacy deck with an empty methods list survives validateDeck twice", () => {
  const old: any = deck();
  old.methods = [];
  const once = validateDeck(old);
  assert.ok(once);
  assert.equal(Object.hasOwn(once, "methods"), true);
  assert.deepEqual(once.methods, []);
  const twice = validateDeck(JSON.parse(JSON.stringify(once)));
  assert.ok(twice);
  assert.equal(twice.title, "How a queue works");
  assert.deepEqual(twice.methods, []);
  assert.equal(twice.slides.length, 4);
});

test("failedSinceClass compares parsed times, not strings", () => {
  const stored = {
    createdAt: "2026-12-01T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:00.000Z",
  };
  // 10:00+02:00 is 08:00Z: earlier than the class finished, though it sorts later.
  const earlier = attempts({ lastFailureAt: "2026-12-02T10:00:00+02:00" });
  assert.equal(failedSinceClass(earlier, stored), false);
  // 08:00-02:00 is 10:00Z: later, though it sorts earlier.
  const later = attempts({ lastFailureAt: "2026-12-02T08:00:00-02:00" });
  assert.equal(failedSinceClass(later, stored), true);
});

class FakeEl {
  children: any[] = [];
  className = "";
  textContent = "";
  hidden = false;
  listeners: Record<string, () => void> = {};
  append(...c: any[]) {
    this.children.push(...c);
  }
  appendChild(c: any) {
    this.children.push(c);
    return c;
  }
  replaceChildren(...c: any[]) {
    this.children = c;
  }
  setAttribute() {}
  addEventListener(type: string, run: () => void) {
    this.listeners[type] = run;
  }
}
const walk = (el: FakeEl, out: FakeEl[] = []): FakeEl[] => {
  // Text appended beside elements ("Elapsed ") is not an element.
  if (!(el instanceof FakeEl)) return out;
  out.push(el);
  for (const c of el.children) walk(c, out);
  return out;
};

async function failingGeneration(
  methods: string[],
  reply?: (payload: any) => unknown,
  added: string[][] = [],
) {
  const rows = new Map<string, any>();
  const ready = {
    key: "dsa:queues",
    topic,
    requestId: "old",
    state: "ready",
    deck: validateDeck(deck()),
    createdAt: "2026-12-01T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:00.000Z",
    slide: 0,
    checks: {},
  };
  rows.set(ready.key, ready);
  const requests: any[] = [];
  const container = new FakeEl();
  const saved: any[] = [];
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  try {
    const classroom = createClassroom({
      container: container as any,
      request: (async (op: string, payload: any) => {
        requests.push({ op, payload });
        if (reply) return reply(payload);
        throw new Error("The bridge is down.");
      }) as any,
      capabilities: () => ["classroom"],
      curriculum: () => "CURRICULUM",
      store: {
        deck: async (key: string) => rows.get(key),
        putDeck: async (record: any) => {
          saved.push(record);
          rows.set(record.key, record);
        },
        methodsTried: async () => methods,
        deletePicturesFor: async () => undefined,
        addMethodsTried: async (_key: string, list: string[]) => {
          added.push(list);
          return list;
        },
      } as any,
      intake: { note: () => undefined } as any,
      reducedMotion: () => true,
      log: () => {},
      onClose: () => {},
      attemptRecord: () =>
        attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" }),
    } as any);
    await classroom.open(topic);
    return { rows, ready, requests, saved, container };
  } finally {
    (globalThis as any).document = previous;
  }
}

test("a failed regeneration puts the previous ready class back, with the error and Retry", async () => {
  const run = await failingGeneration([]);
  assert.equal(run.requests.length, 1);
  assert.equal(run.requests[0].op, "classroom");
  // The pending record replaced the class first, then the ready one came back.
  assert.equal(run.saved[0].state, "pending");
  assert.equal(run.saved[run.saved.length - 1], run.ready);
  assert.equal(run.rows.get(run.ready.key), run.ready);
  assert.equal(run.rows.get(run.ready.key).state, "ready");
  const els = walk(run.container.children[0] as FakeEl);
  assert.ok(
    els.some(
      (e) =>
        e.className === "classroom-message-text" &&
        e.textContent ===
          "The class could not be prepared. The bridge is down.",
    ),
  );
  assert.ok(els.some((e) => e.textContent === "Retry"));
});

test("a regeneration closed before its class arrives puts the previous class back", async () => {
  const rows = new Map<string, any>();
  const ready = {
    key: "dsa:queues",
    topic,
    requestId: "old",
    state: "ready",
    deck: validateDeck(deck()),
    createdAt: "2026-12-01T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:00.000Z",
    slide: 0,
    checks: {},
  };
  rows.set(ready.key, ready);
  const requests: any[] = [];
  let answer: (value: unknown) => void = () => {};
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  try {
    const classroom = createClassroom({
      container: new FakeEl() as any,
      request: ((op: string, payload: any) => {
        requests.push({ op, payload });
        return new Promise((resolve) => {
          answer = resolve;
        });
      }) as any,
      capabilities: () => ["classroom"],
      curriculum: () => "CURRICULUM",
      store: {
        deck: async (key: string) => rows.get(key),
        putDeck: async (record: any) => {
          rows.set(record.key, record);
        },
        methodsTried: async () => [],
        deletePicturesFor: async () => undefined,
      } as any,
      intake: { note: () => undefined } as any,
      reducedMotion: () => true,
      log: () => {},
      onClose: () => {},
      attemptRecord: () =>
        attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" }),
    } as any);
    const opened = classroom.open(topic);
    for (let i = 0; i < 50 && !requests.length; i++)
      await new Promise((r) => setTimeout(r, 0));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].payload.previousClass.title, ready.deck?.title);
    assert.equal(rows.get(ready.key).state, "pending");
    classroom.close();
    answer({ requestId: requests[0].payload.requestId, deck: deck() });
    await opened;
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(rows.get(ready.key), ready, "the old class is back");
  } finally {
    (globalThis as any).document = previous;
  }
});

/** Opens a class whose request never answers, so the preparing screen stays
 * up; `stored` is the class the topic already holds, if any. */
async function preparing(stored?: Record<string, unknown>) {
  const rows = new Map<string, any>();
  if (stored) rows.set("dsa:queues", stored);
  const requests: { op: string; signal?: AbortSignal }[] = [];
  const logs: string[] = [];
  let closed = 0;
  const container = new FakeEl();
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  const classroom = createClassroom({
    container: container as any,
    request: ((op: string, _payload: any, options?: any) => {
      requests.push({ op, signal: options?.signal });
      // Like the bridge: a cancelled request rejects.
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The request was aborted", "AbortError")),
        );
      });
    }) as any,
    capabilities: () => ["classroom"],
    curriculum: () => "CURRICULUM",
    store: {
      deck: async (key: string) => rows.get(key),
      putDeck: async (record: any) => void rows.set(record.key, record),
      methodsTried: async () => [],
      deletePicturesFor: async () => undefined,
      loadPictures: async () => new Map(),
    } as any,
    // A note with nothing to read: the class is written straight away.
    intake: {
      note: () => ({ state: "failed", conversation: [] }),
      canRead: () => false,
    } as any,
    voice: { status: async () => ({ available: false }) } as any,
    reducedMotion: () => true,
    log: (type: string) => void logs.push(type),
    onClose: () => void closed++,
    attemptRecord: () =>
      stored
        ? attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" })
        : undefined,
  } as any);
  const opened = classroom.open(topic);
  for (let i = 0; i < 50 && !requests.length; i++)
    await new Promise((r) => setTimeout(r, 0));
  const settle = async () => {
    await opened;
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const cancelButton = () =>
    walk(container.children[0] as FakeEl).find(
      (e) => e.textContent === "Cancel" && e.listeners.click,
    );
  return {
    rows,
    requests,
    logs,
    classroom,
    settle,
    cancelButton,
    closed: () => closed,
    restore: () => {
      // A class that opened again is stopped, so no timer outlives the test.
      classroom.close();
      (globalThis as any).document = previous;
    },
  };
}

test("Cancel while a class is regenerated stops the request and puts the old class back", async () => {
  const ready = {
    key: "dsa:queues",
    topic,
    requestId: "old",
    state: "ready",
    deck: validateDeck(deck()),
    createdAt: "2026-12-01T09:00:00.000Z",
    slide: 2,
    checks: { idea: "right" },
  };
  const run = await preparing(ready);
  try {
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].op, "classroom");
    assert.equal(run.rows.get(ready.key).state, "pending");
    const cancel = run.cancelButton();
    assert.ok(cancel, "the preparing screen has a Cancel button");
    assert.equal(run.requests[0].signal?.aborted, false);
    cancel.listeners.click();
    assert.equal(run.requests[0].signal?.aborted, true, "the request stops");
    await run.settle();
    assert.equal(run.rows.get(ready.key), ready, "the old class is back");
    assert.ok(run.logs.includes("classroom-cancelled"));
    assert.equal(run.closed(), 0, "the classroom stays open on the old class");
    assert.equal(run.requests.length, 1, "nothing is asked again");
    assert.equal(run.classroom.isOpen(), true);
  } finally {
    run.restore();
  }
});

test("Cancel on a first class closes the classroom and stops the request", async () => {
  const run = await preparing();
  try {
    assert.equal(run.requests.length, 1);
    const cancel = run.cancelButton();
    assert.ok(cancel);
    cancel.listeners.click();
    // A second press does nothing more.
    cancel.listeners.click();
    assert.equal(run.requests[0].signal?.aborted, true);
    await run.settle();
    assert.equal(run.closed(), 1);
    assert.equal(run.classroom.isOpen(), false);
    assert.equal(run.requests.length, 1);
  } finally {
    run.restore();
  }
});

test("closing the classroom while a class is written stops the request", async () => {
  const run = await preparing();
  try {
    run.classroom.close();
    assert.equal(run.requests[0].signal?.aborted, true);
    await run.settle();
    assert.equal(run.closed(), 1);
  } finally {
    run.restore();
  }
});

test("a class's voice is drawn while the class is written, not when it opens", async () => {
  const rows = new Map<string, any>();
  const old = {
    key: "dsa:queues",
    topic,
    requestId: "old",
    state: "ready",
    deck: validateDeck(deck()),
    createdAt: "2026-12-01T09:00:00.000Z",
    finishedAt: "2026-12-02T09:00:00.000Z",
    slide: 0,
    checks: {},
    voiceId: "oldvoice",
    voiceGender: "male",
  };
  rows.set(old.key, old);
  const requests: any[] = [];
  const draws: { choice: string; avoid: string[]; signal?: AbortSignal }[] = [];
  let answer: (value: unknown) => void = () => {};
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  const classroom = createClassroom({
    container: new FakeEl() as any,
    request: ((op: string, payload: any) => {
      requests.push({ op, payload });
      return new Promise((resolve) => {
        answer = resolve;
      });
    }) as any,
    capabilities: () => ["classroom"],
    curriculum: () => "CURRICULUM",
    store: {
      deck: async (key: string) => rows.get(key),
      putDeck: async (record: any) => void rows.set(record.key, record),
      methodsTried: async () => [],
      deletePicturesFor: async () => undefined,
      loadPictures: async () => new Map(),
    } as any,
    intake: { note: () => undefined } as any,
    voice: {
      status: async () => ({ available: true }),
      draw: async (choice: string, avoid: string[], signal?: AbortSignal) => {
        draws.push({ choice, avoid, signal });
        return { voiceId: `drawn${draws.length}`, gender: "female" };
      },
    } as any,
    voiceChoice: () => "female",
    reducedMotion: () => true,
    log: () => {},
    onClose: () => {},
    attemptRecord: () =>
      attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" }),
  } as any);
  try {
    // The class opens on fake elements and cannot be shown: only what was
    // drawn and saved before that is looked at.
    const opened = classroom.open(topic).catch(() => {});
    for (let i = 0; i < 50 && !(requests.length && draws.length); i++)
      await new Promise((r) => setTimeout(r, 0));
    assert.equal(requests.length, 1, "Claude is still writing the class");
    assert.equal(draws.length, 1, "and its voice is already drawn");
    assert.equal(draws[0].choice, "female");
    assert.deepEqual(draws[0].avoid, ["oldvoice"]);
    assert.equal(rows.get(old.key).state, "pending");
    answer({ requestId: requests[0].payload.requestId, deck: deck() });
    await opened;
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    const saved = rows.get(old.key);
    assert.equal(saved.state, "ready");
    assert.equal(saved.voiceId, "drawn1");
    assert.equal(saved.voiceGender, "female");
    assert.equal(draws.length, 1, "opening the class draws nothing more");
  } finally {
    classroom.close();
    (globalThis as any).document = previous;
  }
});

test("Cancel ends the voice draw of the class it gives up", async () => {
  const requests: any[] = [];
  const signals: AbortSignal[] = [];
  const container = new FakeEl();
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  const classroom = createClassroom({
    container: container as any,
    request: ((op: string, _payload: any, options?: any) => {
      requests.push(op);
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The request was aborted", "AbortError")),
        );
      });
    }) as any,
    capabilities: () => ["classroom"],
    curriculum: () => "CURRICULUM",
    store: {
      deck: async () => undefined,
      putDeck: async () => undefined,
      methodsTried: async () => [],
      deletePicturesFor: async () => undefined,
    } as any,
    intake: {
      note: () => ({ state: "failed", conversation: [] }),
      canRead: () => false,
    } as any,
    voice: {
      status: async () => ({ available: true }),
      // A draw that never answers by itself.
      draw: (_choice: string, _avoid: string[], signal: AbortSignal) => {
        signals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("The request was aborted", "AbortError")),
          );
        });
      },
    } as any,
    reducedMotion: () => true,
    log: () => {},
    onClose: () => {},
  } as any);
  try {
    const opened = classroom.open(topic);
    for (let i = 0; i < 50 && !(requests.length && signals.length); i++)
      await new Promise((r) => setTimeout(r, 0));
    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    const cancel = walk(container.children[0] as FakeEl).find(
      (e) => e.textContent === "Cancel" && e.listeners.click,
    );
    assert.ok(cancel);
    cancel.listeners.click();
    assert.equal(signals[0].aborted, true);
    await opened;
    assert.equal(classroom.isOpen(), false);
  } finally {
    classroom.close();
    (globalThis as any).document = previous;
  }
});

test("the classroom sends only the 4 most recent methods tried", async () => {
  const run = await failingGeneration(["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual(run.requests[0].payload.methodsTried, ["c", "d", "e", "f"]);
  const few = await failingGeneration(["a", "b"]);
  assert.deepEqual(few.requests[0].payload.methodsTried, ["a", "b"]);
});

test("a follow-up class records only its reteach methods in the topic's history", async () => {
  const added: string[][] = [];
  await failingGeneration(
    ["worked-example"],
    (payload) => ({
      requestId: payload.requestId,
      deck: { ...deck(), reteach: ["contrast-case"] },
    }),
    added,
  ).catch(() => {});
  assert.deepEqual(added, [["contrast-case"]]);
  const first: string[][] = [];
  await failingGeneration(
    [],
    (payload) => ({ requestId: payload.requestId, deck: deck() }),
    first,
  ).catch(() => {});
  assert.deepEqual(first, [deck().methods]);
});

test("photos stored for a class that was closed while it was prepared are deleted", async () => {
  const PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const withPhoto = () => {
    const d = deck();
    d.slides[1].blocks = [
      {
        kind: "photo",
        alt: "A queue of people",
        search: "people queue",
        shows: "People waiting in a line.",
      },
    ] as never;
    return d;
  };
  const stored: string[] = [];
  const deleted: string[] = [];
  const saved: any[] = [];
  const container = new FakeEl();
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  let classroom: ReturnType<typeof createClassroom> | undefined;
  try {
    classroom = createClassroom({
      container: container as any,
      request: (async (_op: string, payload: any) => ({
        requestId: payload.requestId,
        deck: withPhoto(),
      })) as any,
      picture: (async () => {
        return {
          mediaType: "image/png",
          data: PNG_B64,
          width: 1,
          height: 1,
          description: "People standing in a line.",
        };
      }) as any,
      capabilities: () => ["classroom"],
      curriculum: () => "CURRICULUM",
      store: {
        deck: async () => ({
          key: "dsa:queues",
          topic,
          requestId: "old",
          state: "ready",
          deck: validateDeck(deck()),
          createdAt: "2026-12-01T09:00:00.000Z",
          finishedAt: "2026-12-02T09:00:00.000Z",
          slide: 0,
          checks: {},
        }),
        putDeck: async (record: any) => void saved.push(record),
        methodsTried: async () => [],
        addMethodsTried: async (_k: string, list: string[]) => list,
        savePicture: async (id: string) => {
          stored.push(id);
          // The learner leaves while the photo is being written.
          classroom!.close();
        },
        deletePicture: async (id: string) => void deleted.push(id),
        deletePicturesFor: async () => undefined,
        loadPictures: async () => new Map(),
      } as any,
      intake: { note: () => undefined } as any,
      reducedMotion: () => true,
      log: () => {},
      onClose: () => {},
      attemptRecord: () =>
        attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" }),
    } as any);
    await classroom.open(topic);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(stored.length, 1, "the photo was written");
    assert.deepEqual(deleted, stored, "and then let go, as no class kept it");
    assert.ok(!saved.some((r) => r.state === "ready"));
  } finally {
    (globalThis as any).document = previous;
  }
});

test("a run superseded while its class is being recorded neither saves the class nor cleans the topic's other photos", async () => {
  const PNG_B64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const d = deck();
  d.slides[1].blocks = [
    {
      kind: "photo",
      alt: "A queue of people",
      search: "people queue",
      shows: "People waiting in a line.",
    },
  ] as never;
  const stored: string[] = [];
  const deleted: string[] = [];
  const saved: any[] = [];
  const cleaned: unknown[] = [];
  const container = new FakeEl();
  const previous = (globalThis as any).document;
  (globalThis as any).document = { createElement: () => new FakeEl() };
  let classroom: ReturnType<typeof createClassroom> | undefined;
  try {
    classroom = createClassroom({
      container: container as any,
      request: (async (_op: string, payload: any) => ({
        requestId: payload.requestId,
        deck: d,
      })) as any,
      picture: (async () => ({
        mediaType: "image/png",
        data: PNG_B64,
        width: 1,
        height: 1,
        description: "People standing in a line.",
      })) as any,
      capabilities: () => ["classroom"],
      curriculum: () => "CURRICULUM",
      store: {
        deck: async () => ({
          key: "dsa:queues",
          topic,
          requestId: "old",
          state: "ready",
          deck: validateDeck(deck()),
          createdAt: "2026-12-01T09:00:00.000Z",
          finishedAt: "2026-12-02T09:00:00.000Z",
          slide: 0,
          checks: {},
        }),
        putDeck: async (record: any) => void saved.push(record),
        methodsTried: async () => [],
        // A newer run takes over while the methods are being recorded.
        addMethodsTried: async (_k: string, list: string[]) => {
          classroom!.close();
          return list;
        },
        savePicture: async (id: string) => void stored.push(id),
        deletePicture: async (id: string) => void deleted.push(id),
        deletePicturesFor: async (...args: unknown[]) =>
          void cleaned.push(args),
        loadPictures: async () => new Map(),
      } as any,
      intake: { note: () => undefined } as any,
      reducedMotion: () => true,
      log: () => {},
      onClose: () => {},
      attemptRecord: () =>
        attempts({ lastFailureAt: "2026-12-03T09:00:00.000Z" }),
    } as any);
    await classroom.open(topic);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(stored.length, 1, "the photo was written");
    assert.ok(!saved.some((r) => r.state === "ready"), "no ready class saved");
    assert.deepEqual(cleaned, [], "other photos of the topic are left alone");
    assert.deepEqual(deleted, stored, "only this run's own photos are let go");
  } finally {
    (globalThis as any).document = previous;
  }
});
