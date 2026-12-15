// The listening routes on the actual relay, with a stand-in recognition
// service: this verifies transport, order, limits and logging, never a
// transcript's quality.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ListenError,
  createElevenListen,
} from "../scripts/lib/eleven-listen.mjs";
import {
  LISTEN_LIMITS,
  LISTEN_OPERATION,
  createListenRoute,
} from "../scripts/listen-route.mjs";
import { createStudyBridgeServer } from "../scripts/study-bridge-server.mjs";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(check, what = "the condition") {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await tick(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}

const STATS = {
  audioSeconds: 3.2,
  paddingSeconds: 0.1,
  utterances: 2,
  finals: 2,
  failed: 0,
  sockets: 1,
  connectMs: 170,
  finalMs: 60,
};
const SPOKEN = "SECRET WORDS the learner said";

/** A stand-in for `createElevenListen` the test drives by hand. */
function fakeListen() {
  const made = [];
  return {
    made,
    open({ onEvent }) {
      const listener = {
        onEvent,
        calls: [],
        closedByRoute: false,
        refuse: new Set(),
        audio(utterance, audio) {
          listener.calls.push(["audio", utterance, audio[0], audio.length]);
          return !listener.refuse.has(utterance);
        },
        commit(utterance) {
          listener.calls.push(["commit", utterance]);
          return !listener.refuse.has(utterance);
        },
        fail(code, through) {
          listener.calls.push(["fail", code, through]);
          listener.refuse.add(through);
        },
        close() {
          listener.closedByRoute = true;
        },
        updateKeyterms(list) {
          listener.calls.push(["keyterms", [...list]]);
          return list.slice(0, 2);
        },
        stats: () => ({ ...STATS }),
      };
      made.push(listener);
      return new Promise((resolve, reject) => {
        listener.ready = () => resolve(listener);
        listener.failOpen = reject;
      });
    },
  };
}

/** Timers the test fires itself, by their delay. */
function fakeTimers() {
  const timers = new Set();
  return {
    timers,
    setTimer(fn, ms) {
      const timer = { fn, ms };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => timers.delete(timer),
    fire(ms) {
      const due = [...timers].filter((timer) => timer.ms === ms);
      for (const timer of due) {
        timers.delete(timer);
        timer.fn();
      }
      return due.length;
    },
  };
}

async function relay(t, options = {}) {
  const service = fakeListen();
  const rows = [];
  let clock = 1_000_000;
  const listen = createListenRoute({
    listen: service,
    usageLog: (row) => rows.push(row),
    now: () => clock,
    ...options,
  });
  const server = createStudyBridgeServer({ listen });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    listen.closeAll();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, init = {}) =>
    fetch(`${base}/api/listen/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
    });
  const audio = (sessionId, utterance, seq, bytes) =>
    fetch(
      `${base}/api/listen/audio?${new URLSearchParams({ sessionId, utterance, seq })}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
      },
    );
  /** Opens a session and lets the service start it. */
  async function open(extra = {}) {
    const count = service.made.length;
    const pending = post("open", {
      requestId: `mic-${count}`,
      classId: "class",
      ...extra,
    });
    await until(() => service.made.length > count, "the listener");
    const listener = service.made[count];
    listener.ready();
    const reply = await pending;
    assert.equal(reply.status, 200);
    return { listener, ...(await reply.json()) };
  }
  /** Starts reading a session's events; `lines` fills as they arrive. */
  async function reader(sessionId) {
    const reply = await post("events", { sessionId });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("content-type"), "application/x-ndjson");
    const lines = [];
    const done = (async () => {
      let rest = "";
      const decoder = new TextDecoder();
      for await (const chunk of reply.body) {
        rest += decoder.decode(chunk, { stream: true });
        const parts = rest.split("\n");
        rest = parts.pop();
        for (const part of parts) if (part) lines.push(JSON.parse(part));
      }
    })().catch(() => {});
    return { lines, done };
  }
  return {
    listen,
    rows,
    post,
    audio,
    open,
    reader,
    base,
    made: service.made,
    setClock: (ms) => (clock = ms),
  };
}

const chunk = (fill, bytes = 3200) => Buffer.alloc(bytes, fill);

test("open answers with a session once the service has started one", async (t) => {
  const { post, made, listen } = await relay(t);
  assert.equal(listen.busy(), 0);
  let settled = false;
  const pending = post("open", { requestId: "mic-a", classId: "class" }).then(
    (reply) => {
      settled = true;
      return reply;
    },
  );
  await until(() => made.length === 1, "the listener");
  assert.equal(listen.busy(), 1);
  await tick(20);
  assert.equal(settled, false, "answered before the service started");
  made[0].ready();
  const reply = await pending;
  assert.equal(reply.status, 200);
  const body = await reply.json();
  assert.match(body.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(typeof body.ms, "number");
  // The same request again joins its session: no second socket.
  const again = await post("open", { requestId: "mic-a", classId: "class" });
  assert.equal((await again.json()).sessionId, body.sessionId);
  assert.equal(made.length, 1);
});

test("an open the service cannot serve is refused with the code that sends the page to the batch route", async (t) => {
  const cases = [
    ["listen-unavailable", 503],
    ["listen-refused", 502],
    ["listen-quota", 429],
    ["listen-busy", 503],
    ["listen-failed", 502],
  ];
  const { post, made, rows, listen } = await relay(t);
  for (const [code, status] of cases) {
    const count = made.length;
    const pending = post("open", { requestId: `mic-${code}`, classId: "c" });
    await until(() => made.length > count, "the listener");
    made[count].failOpen(new ListenError(code, "auth_error"));
    const reply = await pending;
    assert.equal(reply.status, status, code);
    const body = await reply.json();
    assert.equal(body.code, code);
    assert.equal(typeof body.error, "string");
    assert.equal(listen.busy(), 0);
    assert.equal(rows.at(-1).outcome, code);
    assert.equal(rows.at(-1).audioSeconds, 0);
  }
  assert.equal(rows.length, cases.length);
  // An uncoded failure is a bug: a fixed message, and only "error" is logged.
  const pending = post("open", { requestId: "mic-bug", classId: "c" });
  await until(() => made.length > cases.length, "the listener");
  const logged = [];
  const error = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  t.after(() => (console.error = error));
  made.at(-1).failOpen(new TypeError(`${SPOKEN} in a bug`));
  const reply = await pending;
  console.error = error;
  assert.equal(reply.status, 502);
  assert.deepEqual(await reply.json(), {
    error: "The speech recognition request failed.",
    code: "listen-failed",
  });
  assert.equal(rows.at(-1).outcome, "error");
  assert.ok(!logged.join("\n").includes("SECRET"));
});

test("requests from another origin, with another method or with a wrong shape are refused", async (t) => {
  const { post, base, open, made } = await relay(t);
  const denied = await post(
    "open",
    { requestId: "a", classId: "c" },
    {
      headers: {
        "Content-Type": "application/json",
        Origin: "https://example.com",
      },
    },
  );
  assert.equal(denied.status, 403);
  assert.equal(made.length, 0);
  const get = await fetch(`${base}/api/listen/open`);
  assert.equal(get.status, 405);
  for (const body of [
    { requestId: "a" },
    { requestId: "bad id", classId: "c" },
    { requestId: "a", classId: "c", extra: 1 },
    "not json",
  ]) {
    const reply = await post("open", body);
    assert.equal(reply.status, 400);
    assert.equal((await reply.json()).code, "bad-input");
  }
  assert.equal(made.length, 0);
  const { sessionId } = await open();
  for (const [path, body] of [
    ["events", { sessionId: "nope" }],
    ["beat", { sessionId: "00000000-0000-4000-8000-000000000000" }],
    ["commit", { sessionId: "nope", utterance: 1 }],
  ]) {
    const reply = await post(path, body);
    assert.equal(reply.status, 404, path);
    assert.equal((await reply.json()).code, "listen-no-session");
  }
  for (const body of [
    { sessionId, utterance: 0 },
    { sessionId },
    { sessionId, utterance: 1.5 },
    { sessionId, utterance: 1, pieces: 0 },
    { sessionId, utterance: 1, pieces: "2" },
    { sessionId, utterance: 1, text: "x" },
  ]) {
    const reply = await post("commit", body);
    assert.equal(reply.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(made[0].calls, []);
});

test("an utterance's audio reaches the service in the order of its numbers, then the commit", async (t) => {
  const { open, audio, post, base } = await relay(t);
  const { sessionId, listener } = await open();
  // Sent out of order on purpose: piece 2 and the commit arrive before
  // pieces 0 and 1.
  const late = [
    audio(sessionId, 1, 2, chunk(3)),
    post("commit", { sessionId, utterance: 1, pieces: 3 }),
  ];
  await tick(30);
  assert.deepEqual(listener.calls, []);
  const second = audio(sessionId, 1, 1, chunk(2));
  await tick(30);
  assert.deepEqual(listener.calls, []);
  const first = await audio(sessionId, 1, 0, chunk(1));
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { accepted: true });
  for (const reply of [await second, ...(await Promise.all(late))]) {
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { accepted: true });
  }
  assert.deepEqual(listener.calls, [
    ["audio", 1, 1, 3200],
    ["audio", 1, 2, 3200],
    ["audio", 1, 3, 3200],
    ["commit", 1],
  ]);
  // A number already used is refused and reaches nothing.
  const twice = await audio(sessionId, 1, 2, chunk(9));
  assert.equal(twice.status, 409);
  assert.equal((await twice.json()).code, "listen-out-of-order");
  assert.equal(listener.calls.length, 4);
  // Each utterance counts its pieces from 0; a commit that does not say how
  // many there were is applied as it arrives.
  await audio(sessionId, 2, 0, chunk(4));
  await audio(sessionId, 2, 1, chunk(5));
  const plain = await post("commit", { sessionId, utterance: 2 });
  assert.deepEqual(await plain.json(), { accepted: true });
  assert.deepEqual(listener.calls.slice(4), [
    ["audio", 2, 4, 3200],
    ["audio", 2, 5, 3200],
    ["commit", 2],
  ]);
  // The three values may ride in headers instead.
  const headed = await fetch(`${base}/api/listen/audio`, {
    method: "POST",
    headers: {
      "X-Listen-Session": sessionId,
      "X-Listen-Utterance": "3",
      "X-Listen-Seq": "0",
    },
    body: chunk(6),
  });
  assert.deepEqual(await headed.json(), { accepted: true });
  assert.deepEqual(listener.calls.at(-1), ["audio", 3, 6, 3200]);
  // What the service did not take is said so.
  listener.refuse.add(4);
  const refused = await audio(sessionId, 4, 0, chunk(1));
  assert.deepEqual(await refused.json(), { accepted: false });
});

test("a piece of an utterance that never arrives loses that utterance, and the next one is taken", async (t) => {
  const timers = fakeTimers();
  const { open, audio, post } = await relay(t, {
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const { sessionId, listener } = await open();
  await audio(sessionId, 1, 0, chunk(1));
  // Piece 1 is lost; piece 2 and the commit wait for it.
  const waiting = [
    audio(sessionId, 1, 2, chunk(3)),
    post("commit", { sessionId, utterance: 1, pieces: 3 }),
  ];
  const gaps = () =>
    [...timers.timers].filter((x) => x.ms === LISTEN_LIMITS.reorderMs).length;
  await until(() => gaps() === 1, "the wait for the missing piece");
  await tick(30);
  // One wait however many are held.
  assert.equal(gaps(), 1);
  assert.equal(listener.calls.length, 1);
  timers.fire(LISTEN_LIMITS.reorderMs);
  for (const reply of await Promise.all(waiting)) {
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { accepted: false });
  }
  assert.deepEqual(listener.calls.slice(0, 2), [
    ["audio", 1, 1, 3200],
    ["fail", "listen-gap", 1],
  ]);
  // The rest of that utterance is not taken either.
  assert.deepEqual(await (await audio(sessionId, 1, 3, chunk(4))).json(), {
    accepted: false,
  });
  const next = await audio(sessionId, 2, 0, chunk(5));
  assert.deepEqual(await next.json(), { accepted: true });
  assert.equal(gaps(), 0);
});

test("a new utterance that begins while pieces of the one before are missing loses the one before", async (t) => {
  const { open, audio } = await relay(t);
  const { sessionId, listener } = await open();
  await audio(sessionId, 1, 0, chunk(1));
  const held = audio(sessionId, 1, 2, chunk(3));
  await tick(30);
  const next = await audio(sessionId, 2, 0, chunk(4));
  assert.deepEqual(await next.json(), { accepted: true });
  const reply = await held;
  assert.equal(reply.status, 409);
  assert.equal((await reply.json()).code, "listen-out-of-order");
  assert.deepEqual(listener.calls, [
    ["audio", 1, 1, 3200],
    ["fail", "listen-gap", 1],
    ["audio", 2, 4, 3200],
  ]);
});

test("partials, the final and a lost utterance stream to the page as they happen", async (t) => {
  const { open, reader, audio } = await relay(t);
  const { sessionId, listener } = await open();
  // Before the page reads, events are kept for it.
  await audio(sessionId, 1, 0, chunk(1));
  listener.onEvent({ partial: { utterance: 1, text: "what" } });
  const { lines } = await reader(sessionId);
  await until(() => lines.length === 1, "the kept partial");
  listener.onEvent({ partial: { utterance: 1, text: "what is a heap" } });
  listener.onEvent({ final: { utterance: 1, text: "What is a heap?" } });
  await until(() => lines.length === 3, "the final");
  const lost = {
    utterance: 2,
    code: "listen-dropped",
    reason: "socket-closed",
    message: "The speech recognition connection was lost.",
  };
  listener.onEvent({ error: lost });
  await until(() => lines.length === 4, "the error");
  assert.deepEqual(lines, [
    { partial: { utterance: 1, text: "what" } },
    { partial: { utterance: 1, text: "what is a heap" } },
    { final: { utterance: 1, text: "What is a heap?" } },
    { error: lost },
  ]);
});

test("events kept for an absent reader are bounded, dropping old partials first", async (t) => {
  const { open, reader } = await relay(t, { limits: { backlog: 3 } });
  const { sessionId, listener } = await open();
  listener.onEvent({ partial: { utterance: 1, text: "a" } });
  listener.onEvent({ final: { utterance: 1, text: "A" } });
  listener.onEvent({ partial: { utterance: 2, text: "b" } });
  listener.onEvent({ partial: { utterance: 2, text: "b c" } });
  listener.onEvent({ final: { utterance: 2, text: "B C" } });
  const { lines } = await reader(sessionId);
  await until(() => lines.length === 3, "the kept events");
  assert.deepEqual(lines, [
    { final: { utterance: 1, text: "A" } },
    { partial: { utterance: 2, text: "b c" } },
    { final: { utterance: 2, text: "B C" } },
  ]);
});

test("a second events request takes the stream over", async (t) => {
  const { open, reader } = await relay(t);
  const { sessionId, listener } = await open();
  const first = await reader(sessionId);
  const second = await reader(sessionId);
  await first.done;
  assert.deepEqual(first.lines, [{ closed: { code: "moved" } }]);
  listener.onEvent({ partial: { utterance: 1, text: "hi" } });
  await until(() => second.lines.length === 1, "the partial");
  assert.equal(listener.closedByRoute, false);
});

test("close (mute) closes the socket, ends the stream and writes one row", async (t) => {
  const { open, reader, post, rows, listen, setClock, audio } = await relay(t);
  const { sessionId, listener } = await open();
  const { lines, done } = await reader(sessionId);
  setClock(1_000_000 + 42_000);
  const reply = await post("close", { sessionId });
  assert.deepEqual(await reply.json(), { closed: true });
  await done;
  assert.deepEqual(lines, [{ closed: { code: "closed" } }]);
  assert.equal(listener.closedByRoute, true);
  assert.equal(listen.busy(), 0);
  assert.deepEqual(rows, [
    {
      v: 1,
      at: new Date(1_000_000).toISOString(),
      operation: LISTEN_OPERATION,
      attempt: 0,
      alias: null,
      effort: null,
      model: "scribe_v2_realtime",
      costUsd: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      numTurns: null,
      durationMs: 42_000,
      apiDurationMs: null,
      firstTextMs: null,
      mode: "session",
      ...STATS,
      outcome: "closed",
    },
  ]);
  // Closing again is fine; the session takes nothing more.
  assert.deepEqual(await (await post("close", { sessionId })).json(), {
    closed: false,
  });
  assert.equal((await audio(sessionId, 1, 0, chunk(1))).status, 404);
  assert.equal(rows.length, 1);
});

test("close by requestId ends an open that has not answered yet", async (t) => {
  const { post, made, rows, listen } = await relay(t);
  const pending = post("open", { requestId: "mic-a", classId: "class" });
  await until(() => made.length === 1, "the listener");
  const closed = await post("close", { requestId: "mic-a" });
  assert.deepEqual(await closed.json(), { closed: true });
  assert.equal(listen.busy(), 0);
  // The socket that then opens is closed at once, and counted.
  made[0].ready();
  const reply = await pending;
  assert.equal(reply.status, 404);
  assert.equal((await reply.json()).code, "listen-no-session");
  assert.equal(made[0].closedByRoute, true);
  assert.deepEqual(
    rows.map((row) => row.outcome),
    ["closed"],
  );
});

test("a session nobody reads, with no audio, commit or heartbeat for the idle limit, is closed", async (t) => {
  const timers = fakeTimers();
  const { open, reader, post, rows, listen, audio } = await relay(t, {
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const { sessionId, listener } = await open();
  const idle = () =>
    [...timers.timers].filter((x) => x.ms === LISTEN_LIMITS.idleMs);
  assert.equal(idle().length, 1);
  // Each of these restarts the wait.
  for (const send of [
    () => post("beat", { sessionId }),
    () => audio(sessionId, 1, 0, chunk(1)),
    () => post("commit", { sessionId, utterance: 1 }),
  ]) {
    const before = idle()[0];
    assert.equal((await send()).status, 200);
    assert.equal(idle().length, 1);
    assert.notEqual(idle()[0], before);
  }
  // A page reading the events keeps a quiet session.
  const cancel = new AbortController();
  const reply = await post("events", { sessionId }, { signal: cancel.signal });
  assert.equal(reply.status, 200);
  timers.fire(LISTEN_LIMITS.idleMs);
  assert.equal(listen.busy(), 1);
  assert.equal(idle().length, 1);
  // The page goes away: the next expiry closes the session.
  cancel.abort();
  await until(() => {
    timers.fire(LISTEN_LIMITS.idleMs);
    return listen.busy() === 0;
  }, "the session to expire");
  assert.equal(listener.closedByRoute, true);
  assert.equal(rows[0].outcome, "idle");
  assert.equal(timers.timers.size, 0);
  assert.equal((await post("beat", { sessionId })).status, 404);
  // A reader still attached at an expiry it does not prevent is told why.
  const second = await open();
  const { lines, done } = await reader(second.sessionId);
  listen.closeAll();
  await done;
  assert.deepEqual(lines, [{ closed: { code: "shutdown" } }]);
});

test("a session whose reader goes away is dropped after the reader limit unless a new reader attaches", async (t) => {
  const timers = fakeTimers();
  const { open, post, rows, listen } = await relay(t, {
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const gone = () => timers.fire(LISTEN_LIMITS.readerGoneMs);
  const pending = () =>
    [...timers.timers].filter((x) => x.ms === LISTEN_LIMITS.readerGoneMs);
  // A session that never had a reader keeps the idle rule only.
  const first = await open({ requestId: "mic-a" });
  assert.equal(pending().length, 0);
  // The reader goes away; a new one attaches in time: the session stays.
  const cancel = new AbortController();
  const reply = await post(
    "events",
    { sessionId: first.sessionId },
    { signal: cancel.signal },
  );
  assert.equal(reply.status, 200);
  assert.equal(pending().length, 0);
  cancel.abort();
  await until(() => pending().length === 1, "the reader-gone countdown");
  const again = new AbortController();
  const second = await post(
    "events",
    { sessionId: first.sessionId },
    { signal: again.signal },
  );
  assert.equal(second.status, 200);
  assert.equal(pending().length, 0);
  assert.equal(gone(), 0);
  assert.equal(listen.busy(), 1);
  // It goes away again and nobody attaches: the session is dropped.
  again.abort();
  await until(() => pending().length === 1, "the reader-gone countdown");
  assert.equal(listen.busy(), 1);
  gone();
  assert.equal(listen.busy(), 0);
  assert.equal(first.listener.closedByRoute, true);
  assert.equal(rows.at(-1).outcome, "idle");
  assert.equal(
    (await post("beat", { sessionId: first.sessionId })).status,
    404,
  );
});

test("a new open replaces the session before it, whichever class it was for", async (t) => {
  const { open, reader, rows, listen, post } = await relay(t);
  const first = await open({ requestId: "mic-a", classId: "class-1" });
  const { lines, done } = await reader(first.sessionId);
  const second = await open({ requestId: "mic-b", classId: "class-2" });
  await done;
  assert.deepEqual(lines, [{ closed: { code: "replaced" } }]);
  assert.equal(first.listener.closedByRoute, true);
  assert.equal(second.listener.closedByRoute, false);
  assert.notEqual(second.sessionId, first.sessionId);
  assert.equal(listen.busy(), 1);
  assert.deepEqual(
    rows.map((row) => row.outcome),
    ["replaced"],
  );
  assert.equal(
    (await post("beat", { sessionId: first.sessionId })).status,
    404,
  );
  // The same class unmuting again is a new session too.
  const third = await open({ requestId: "mic-c", classId: "class-2" });
  assert.equal(second.listener.closedByRoute, true);
  assert.equal(third.listener.closedByRoute, false);
  assert.equal(listen.busy(), 1);
});

test("a listener that closes itself ends the session with its code", async (t) => {
  const { open, reader, rows, listen, audio } = await relay(t);
  const { sessionId, listener } = await open();
  const { lines, done } = await reader(sessionId);
  listener.onEvent({
    closed: { code: "listen-quota", reason: "quota_exceeded" },
  });
  await done;
  assert.deepEqual(lines, [{ closed: { code: "listen-quota" } }]);
  assert.equal(listen.busy(), 0);
  assert.equal(rows[0].outcome, "listen-quota");
  assert.equal((await audio(sessionId, 1, 0, chunk(1))).status, 404);
});

test("audio and other bodies over their limits are refused", async (t) => {
  const { open, audio, post, base } = await relay(t);
  const { sessionId, listener } = await open();
  const big = await audio(
    sessionId,
    1,
    0,
    Buffer.alloc(LISTEN_LIMITS.audioBytes + 2),
  );
  assert.equal(big.status, 413);
  assert.equal((await big.json()).code, "bad-input");
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(3201)]) {
    const reply = await audio(sessionId, 1, 0, bytes);
    assert.equal(reply.status, 400, `${bytes.length} bytes`);
    assert.equal((await reply.json()).code, "bad-input");
  }
  // The largest allowed body is taken.
  const most = await audio(
    sessionId,
    1,
    0,
    Buffer.alloc(LISTEN_LIMITS.audioBytes),
  );
  assert.equal(most.status, 200);
  assert.deepEqual(listener.calls, [["audio", 1, 0, LISTEN_LIMITS.audioBytes]]);
  // Numbers that are not plain whole numbers.
  for (const query of [
    "utterance=1",
    "utterance=one&seq=1",
    "utterance=0&seq=1",
    "utterance=1&seq=1e3",
    "utterance=1&seq=-1",
  ]) {
    const reply = await fetch(
      `${base}/api/listen/audio?sessionId=${sessionId}&${query}`,
      { method: "POST", body: chunk(1) },
    );
    assert.equal(reply.status, 400, query);
  }
  for (const path of ["open", "commit", "close", "beat", "events"]) {
    const reply = await post(path, { sessionId, pad: "x".repeat(3000) });
    assert.equal(reply.status, 413, path);
  }
  assert.equal(listener.calls.length, 1);
});

test("closeAll ends every session as a shutdown", async (t) => {
  const { open, rows, listen } = await relay(t);
  const { listener } = await open();
  listen.closeAll();
  assert.equal(listener.closedByRoute, true);
  assert.equal(listen.busy(), 0);
  assert.equal(rows[0].outcome, "shutdown");
});

test("nothing the learner said reaches the usage file or the bridge's log", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "listen-usage-"));
  const usageLog = join(directory, "logs", "claude-usage.jsonl");
  const logged = [];
  const originals = {};
  for (const name of ["log", "info", "warn", "error", "debug"]) {
    originals[name] = console[name];
    console[name] = (...args) => logged.push(args.map(String).join(" "));
  }
  t.after(() => Object.assign(console, originals));
  // The real socket module behind the route, on a stand-in socket.
  const sockets = [];
  class FakeSocket {
    constructor() {
      this.listeners = {};
      sockets.push(this);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    }
    send() {}
    close() {}
    message(value) {
      for (const fn of this.listeners.message ?? [])
        fn({ data: JSON.stringify(value) });
    }
  }
  const { post, audio, reader, base } = await relay(t, {
    listen: createElevenListen({
      WebSocket: FakeSocket,
      readKey: async () => "sk_test_key_never_real",
    }),
    usageLog,
  });
  const pending = post("open", { requestId: "mic-a", classId: "class" });
  await until(() => sockets.length === 1, "the socket");
  sockets[0].message({ message_type: "session_started" });
  const { sessionId } = await (await pending).json();
  const { lines, done } = await reader(sessionId);
  await audio(sessionId, 1, 0, chunk(1, 32_000));
  sockets[0].message({ message_type: "partial_transcript", text: SPOKEN });
  await post("commit", { sessionId, utterance: 1, pieces: 1 });
  sockets[0].message({ message_type: "committed_transcript", text: SPOKEN });
  await until(() => lines.length === 2, "the transcript");
  assert.deepEqual(lines[1], { final: { utterance: 1, text: SPOKEN } });
  // A second utterance is lost to a service error that quotes the learner.
  await audio(sessionId, 2, 0, chunk(1, 32_000));
  sockets[0].message({ message_type: "transcriber_error", error: SPOKEN });
  await until(() => lines.length === 3, "the error");
  assert.ok(!JSON.stringify(lines[2]).includes("SECRET"));
  // A malformed request made of the learner's words.
  await fetch(`${base}/api/listen/commit`, { method: "POST", body: SPOKEN });
  await post("close", { sessionId });
  await done;
  Object.assign(console, originals);
  const file = readFileSync(usageLog, "utf8");
  const rows = file
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 1);
  assert.deepEqual(
    {
      operation: rows[0].operation,
      outcome: rows[0].outcome,
      audioSeconds: rows[0].audioSeconds,
      utterances: rows[0].utterances,
      finals: rows[0].finals,
      failed: rows[0].failed,
      sockets: rows[0].sockets,
    },
    {
      operation: "voice-listen",
      outcome: "closed",
      audioSeconds: 2,
      utterances: 2,
      finals: 1,
      failed: 1,
      sockets: 1,
    },
  );
  for (const value of Object.values(rows[0]))
    assert.ok(
      value === null || typeof value === "number" || /^[\w:.-]+$/.test(value),
      `unexpected value in a usage row: ${value}`,
    );
  assert.ok(!file.includes("SECRET"));
  assert.ok(!file.includes("sk_test"));
  assert.ok(!logged.join("\n").includes("SECRET"));
  assert.ok(!logged.join("\n").includes("sk_test"));
  // Owner-only, like the gateway's own rows.
  assert.equal(statSync(usageLog).mode & 0o777, 0o600);
});

test("keyterms reach the listener, trimmed by it, and bad lists are refused", async (t) => {
  const { post, open } = await relay(t);
  const { listener, sessionId } = await open();
  const ok = await post("keyterms", {
    sessionId,
    keyterms: ["asyncio", "GIL", "heapq"],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { accepted: true, count: 2 });
  assert.deepEqual(listener.calls.at(-1), [
    "keyterms",
    ["asyncio", "GIL", "heapq"],
  ]);
  for (const bad of [
    { sessionId, keyterms: "asyncio" },
    { sessionId, keyterms: [1] },
  ]) {
    const reply = await post("keyterms", bad);
    assert.equal(reply.status, 400);
    assert.equal((await reply.json()).code, "bad-input");
  }
  const none = await post("keyterms", {
    sessionId: "00000000-0000-0000-0000-000000000000",
    keyterms: [],
  });
  assert.equal(none.status, 404);
});
