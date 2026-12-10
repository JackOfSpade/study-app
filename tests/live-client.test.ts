import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  LIVE_NO_SESSION,
  LIVE_REPLACED,
  LiveError,
  abortLive,
  beatLive,
  closeLive,
  liveTurn,
  openLive,
  restartLive,
} from "../src/live-client";
import type { LiveEvent } from "../src/live-client";

type Call = { url: string; init: RequestInit; body: unknown };
type Answer = (call: Call) => Response | Promise<Response>;

/** Replaces fetch for one test and records what was asked. */
function fakeFetch(t: TestContext, answer: Answer) {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const calls: Call[] = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      url: String(url),
      init,
      body: JSON.parse(String(init.body)),
    };
    calls.push(call);
    return answer(call);
  };
  return calls;
}

/** A reply body the test feeds chunk by chunk. */
function feed() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    response: new Response(body, {
      headers: { "Content-Type": "application/x-ndjson" },
    }),
    bytes: (chunk: Uint8Array) => controller.enqueue(chunk),
    text: (chunk: string) => controller.enqueue(encoder.encode(chunk)),
    line: (value: unknown) =>
      controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`)),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError("network error")),
    cancelled: () => cancelled,
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof LiveError, `not a LiveError: ${String(error)}`);
    return error;
  }
  return assert.fail("expected a rejection");
};

const DONE = {
  ms: 900,
  firstSayMs: 300,
  aborted: false,
  usage: {
    inputTokens: 5,
    outputTokens: 40,
    cacheReadTokens: 8000,
    cacheWriteTokens: null,
  },
  costUsd: 0.02,
};

test("openLive posts the request and returns the session", async (t) => {
  const calls = fakeFetch(t, () =>
    Response.json({ sessionId: "s-1", ms: 4200 }),
  );
  const request = {
    requestId: "class-1",
    classId: "class",
    role: "tutor" as const,
    instructions: "Teach heaps. Answer READY.",
  };
  assert.deepEqual(await openLive(request), { sessionId: "s-1", ms: 4200 });
  assert.equal(calls[0].url, "/api/live/open");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(calls[0].body, request);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test("a refusal keeps the bridge's code, message and status", async (t) => {
  fakeFetch(t, () =>
    Response.json(
      { error: "Another live class is already open.", code: "LIVE_FULL" },
      { status: 429 },
    ),
  );
  const error = await failure(
    openLive({
      requestId: "r",
      classId: "c",
      role: "tutor",
      instructions: "x",
    }),
  );
  assert.equal(error.code, "LIVE_FULL");
  assert.equal(error.status, 429);
  assert.equal(error.message, "Another live class is already open.");
});

test("an unreachable relay, a proxy's error page and a malformed reply each get a code", async (t) => {
  const request = {
    requestId: "r",
    classId: "c",
    role: "opener" as const,
    instructions: "x",
  };
  let answer: Answer = () => {
    throw new TypeError("fetch failed");
  };
  fakeFetch(t, (call) => answer(call));
  assert.equal((await failure(openLive(request))).code, "LIVE_UNREACHABLE");
  // The app server answers for a relay that is restarting.
  answer = () =>
    Response.json(
      {
        error: "Study bridge unavailable; it is restarting. Retry in a moment.",
      },
      { status: 502 },
    );
  assert.equal((await failure(openLive(request))).code, "LIVE_UNREACHABLE");
  answer = () => new Response("Bad gateway", { status: 504 });
  assert.equal((await failure(openLive(request))).code, "LIVE_UNREACHABLE");
  answer = () => new Response("<html>", { status: 400 });
  assert.equal((await failure(openLive(request))).code, "LIVE_MALFORMED");
  answer = () => new Response("not json");
  assert.equal((await failure(openLive(request))).code, "LIVE_MALFORMED");
  answer = () => Response.json({ sessionId: 7, ms: 1 });
  assert.equal((await failure(openLive(request))).code, "LIVE_MALFORMED");
  answer = () => Response.json([1]);
  assert.equal((await failure(openLive(request))).code, "LIVE_MALFORMED");
});

test("cancelling an open rejects with the caller's own cancellation and closes what it may have started", async (t) => {
  const calls = fakeFetch(t, ({ url, init }) =>
    url.endsWith("/close")
      ? Response.json({ closed: true })
      : new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
  );
  const cancel = new AbortController();
  const pending = openLive(
    { requestId: "r", classId: "c", role: "tutor", instructions: "x" },
    cancel.signal,
  );
  cancel.abort();
  await assert.rejects(pending, { name: "AbortError" });
  // The bridge may have answered READY just before the cancel; the request
  // id is the only name this side has for that session.
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "/api/live/close");
  assert.deepEqual(calls[1].body, { requestId: "r" });
  assert.equal(calls[1].init.keepalive, true);
});

test("an open that fails without being cancelled closes nothing", async (t) => {
  const calls = fakeFetch(t, () =>
    Response.json({ error: "x", code: "LIVE_FULL" }, { status: 429 }),
  );
  await failure(
    openLive({
      requestId: "r",
      classId: "c",
      role: "tutor",
      instructions: "x",
    }),
  );
  assert.equal(calls.length, 1);
});

test("liveTurn delivers events in order however the stream is cut into chunks", async (t) => {
  const stream = feed();
  const calls = fakeFetch(t, () => stream.response);
  const events: LiveEvent[] = [];
  const pending = liveTurn("s-1", "Learner: 'why?'", {
    onEvent: (event) => events.push(event),
  });
  await flush();
  assert.equal(calls[0].url, "/api/live/turn");
  assert.deepEqual(calls[0].body, {
    sessionId: "s-1",
    note: "Learner: 'why?'",
  });

  const show = { name: "show", attrs: { id: "x1" }, at: 0 };
  const first = JSON.stringify({
    say: { text: "A naïve scan costs n.", tags: [show] },
  });
  // A line split in two, with one character's bytes on both sides.
  const bytes = new TextEncoder().encode(`${first}\n`);
  const middle = bytes.indexOf(0xc3) + 1;
  stream.bytes(bytes.slice(0, middle));
  await flush();
  assert.deepEqual(events, []);
  stream.bytes(bytes.slice(middle));
  await flush();
  assert.deepEqual(events, [
    { type: "say", text: "A naïve scan costs n.", tags: [show] },
  ]);

  const board = { name: "board", attrs: {}, at: 0, body: '[{"op":"add"}]' };
  // Several lines in one chunk, a keep-alive, and a kind this build does not know.
  stream.text(
    [
      JSON.stringify({ tag: board }),
      "",
      JSON.stringify({ unknown: "<blink/>" }),
      JSON.stringify({ later: { kind: "new" } }),
      JSON.stringify({ say: { text: "Halving costs log n.", tags: [] } }),
      "",
    ].join("\n"),
  );
  stream.line({ done: DONE });
  assert.deepEqual(await pending, DONE);
  assert.deepEqual(events.slice(1), [
    { type: "tag", tag: board },
    { type: "unknown", raw: "<blink/>" },
    { type: "say", text: "Halving costs log n.", tags: [] },
  ]);
  await flush();
  assert.equal(stream.cancelled(), true);
});

test("a turn's error line rejects with its code after the events before it", async (t) => {
  const stream = feed();
  fakeFetch(t, () => stream.response);
  const events: LiveEvent[] = [];
  const pending = liveTurn("s-1", "[carry on]", {
    onEvent: (event) => events.push(event),
  });
  stream.line({ say: { text: "It started well.", tags: [] } });
  stream.line({
    error: { code: "WARM_TURN_IDLE", message: "The tutor went quiet." },
  });
  const error = await failure(pending);
  assert.equal(error.code, "WARM_TURN_IDLE");
  assert.equal(error.message, "The tutor went quiet.");
  assert.equal(events.length, 1);
});

test("a stream that stops without its last line is LIVE_CUT, never a finished turn", async (t) => {
  let stream = feed();
  fakeFetch(t, () => stream.response);
  const events: LiveEvent[] = [];
  const onEvent = (event: LiveEvent) => events.push(event);
  let pending = liveTurn("s-1", "[carry on]", { onEvent });
  stream.line({ say: { text: "One sentence.", tags: [] } });
  // A final line cut before its newline is not acted on.
  stream.text(JSON.stringify({ done: DONE }).slice(0, -3));
  stream.end();
  assert.equal((await failure(pending)).code, "LIVE_CUT");
  assert.equal(events.length, 1);

  stream = feed();
  pending = liveTurn("s-1", "[carry on]", { onEvent });
  await flush();
  stream.fail();
  assert.equal((await failure(pending)).code, "LIVE_CUT");
});

test("lines that are not in the agreed shape reject as LIVE_MALFORMED", async (t) => {
  for (const line of [
    "{not json",
    "[1]",
    JSON.stringify({ say: { text: 5, tags: [] } }),
    JSON.stringify({ say: { text: "x", tags: [{ name: "show" }] } }),
    JSON.stringify({ tag: { name: "show", attrs: { id: 4 }, at: 0 } }),
    JSON.stringify({ done: { ms: "soon" } }),
    JSON.stringify({ error: { message: "no code" } }),
  ]) {
    const stream = feed();
    fakeFetch(t, () => stream.response);
    const pending = liveTurn("s-1", "[carry on]", { onEvent() {} });
    stream.text(`${line}\n`);
    assert.equal((await failure(pending)).code, "LIVE_MALFORMED", line);
  }
});

test("a refused turn rejects before any stream is read", async (t) => {
  fakeFetch(t, () =>
    Response.json(
      {
        error: "This live class session is not open.",
        code: "LIVE_NO_SESSION",
      },
      { status: 404 },
    ),
  );
  const error = await failure(liveTurn("gone", "[carry on]", { onEvent() {} }));
  assert.equal(error.code, "LIVE_NO_SESSION");
  assert.equal(error.status, 404);
});

test("cancelling a turn delivers nothing more and closes the stream", async (t) => {
  const stream = feed();
  fakeFetch(t, () => stream.response);
  const cancel = new AbortController();
  const events: LiveEvent[] = [];
  const pending = liveTurn("s-1", "[carry on]", {
    signal: cancel.signal,
    onEvent: (event) => events.push(event),
  });
  stream.line({ say: { text: "Heard this.", tags: [] } });
  await flush();
  assert.equal(events.length, 1);
  cancel.abort();
  // Already on its way when the learner spoke: it must not reach the player.
  stream.line({ say: { text: "Never delivered.", tags: [] } });
  stream.line({ done: DONE });
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(events.length, 1);
  await flush();
  assert.equal(stream.cancelled(), true);
});

test("an event the class cannot place ends the turn with that failure", async (t) => {
  const stream = feed();
  fakeFetch(t, () => stream.response);
  const pending = liveTurn("s-1", "[carry on]", {
    onEvent() {
      throw new RangeError("no such exhibit");
    },
  });
  stream.line({ say: { text: "Look here.", tags: [] } });
  await assert.rejects(pending, RangeError);
  await flush();
  assert.equal(stream.cancelled(), true);
});

test("abort, restart, close and beat post the session id and read their replies", async (t) => {
  const replies: Record<string, unknown> = {
    "/api/live/abort": { aborted: true },
    "/api/live/restart": { sessionId: "s-1", ms: 3100 },
    "/api/live/close": { closed: true },
    "/api/live/beat": { ok: true },
  };
  const calls = fakeFetch(t, ({ url }) => Response.json(replies[url]));
  assert.equal(await abortLive("s-1"), true);
  assert.deepEqual(await restartLive("s-1", "Tutor: said this."), {
    sessionId: "s-1",
    ms: 3100,
  });
  assert.equal(await closeLive("s-1"), true);
  assert.equal(await beatLive("s-1"), undefined);
  assert.deepEqual(
    calls.map((call) => [call.url, call.body]),
    [
      ["/api/live/abort", { sessionId: "s-1" }],
      ["/api/live/restart", { sessionId: "s-1", spoken: "Tutor: said this." }],
      ["/api/live/close", { sessionId: "s-1" }],
      ["/api/live/beat", { sessionId: "s-1" }],
    ],
  );
  // Closing must survive the page that sends it going away.
  assert.equal(calls[2].init.keepalive, true);
  assert.equal(calls[3].init.keepalive, undefined);

  replies["/api/live/abort"] = { aborted: false };
  replies["/api/live/close"] = { closed: false };
  assert.equal(await abortLive("s-1"), false);
  assert.equal(await closeLive("s-1"), false);
});

test("a heartbeat for a session the bridge has closed says so", async (t) => {
  fakeFetch(t, () =>
    Response.json(
      {
        error: "This live class session is not open.",
        code: "LIVE_NO_SESSION",
      },
      { status: 404 },
    ),
  );
  assert.equal((await failure(beatLive("s-1"))).code, "LIVE_NO_SESSION");
});

test("openLive sends the spoken record of a class under way only when it is given", async (t) => {
  const calls = fakeFetch(t, () => Response.json({ sessionId: "s1", ms: 9 }));
  const request = {
    requestId: "r1",
    classId: "c1",
    role: "tutor" as const,
    instructions: "Teach heaps.",
  };
  await openLive(request);
  assert.equal("spoken" in (calls[0].body as object), false);
  const resumed = await openLive({ ...request, spoken: "Tutor: A heap." });
  assert.deepEqual(calls[1].body, { ...request, spoken: "Tutor: A heap." });
  assert.equal(calls[1].url, "/api/live/open");
  assert.deepEqual(resumed, { sessionId: "s1", ms: 9 });
});

test("a session closed by a newer class rejects LIVE_REPLACED, apart from one the relay lost", async (t) => {
  const replaced = () =>
    Response.json(
      {
        error: "This live class was closed because a newer class was opened.",
        code: "LIVE_REPLACED",
      },
      { status: 410 },
    );
  fakeFetch(t, ({ url }) =>
    url.endsWith("/beat")
      ? Response.json(
          {
            error: "This live class session is not open.",
            code: "LIVE_NO_SESSION",
          },
          { status: 404 },
        )
      : replaced(),
  );
  assert.equal(LIVE_REPLACED, "LIVE_REPLACED");
  assert.equal(LIVE_NO_SESSION, "LIVE_NO_SESSION");
  for (const call of [
    () => liveTurn("s1", "[carry on]", { onEvent: () => assert.fail() }),
    () => abortLive("s1"),
    () => restartLive("s1", ""),
  ]) {
    const error = await failure(call());
    assert.equal(error.code, LIVE_REPLACED);
    assert.equal(error.status, 410);
    assert.equal(
      error.message,
      "This live class was closed because a newer class was opened.",
    );
  }
  const lost = await failure(beatLive("s1"));
  assert.equal(lost.code, LIVE_NO_SESSION);
  assert.equal(lost.status, 404);
});
