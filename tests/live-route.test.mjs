// The live class routes on the actual relay, with stand-in sessions: this
// verifies transport, limits and logging, never a model's output.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  LIVE_LIMITS,
  LIVE_OPENER_PROFILE,
  LIVE_TUTOR_PROFILE,
  createLiveRoute,
} from "../scripts/live-route.mjs";
import { createStudyBridgeServer } from "../scripts/study-bridge-server.mjs";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(check, what = "the condition") {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await tick(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}
const coded = (code, message = `fixed text for ${code}`) =>
  Object.assign(new Error(message), { code });

const INSTRUCTIONS = "Teach heaps from the plan. Answer READY when read.";
const USAGE = {
  inputTokens: 11,
  outputTokens: 42,
  cacheReadTokens: 9000,
  cacheWriteTokens: 0,
};
const finished = (extra = {}) => ({
  text: "",
  usage: USAGE,
  costUsd: 0.03,
  firstDeltaMs: 300,
  durationMs: 1200,
  model: "claude-opus-5-5",
  aborted: false,
  ...extra,
});

/** Stand-in warm sessions the test drives by hand. */
function fakeSessions() {
  const made = [];
  const createSession = (options) => {
    const session = {
      options,
      turns: [],
      restarts: [],
      closed: false,
      starts: [],
      start: (...args) =>
        new Promise((resolve, reject) => {
          session.starts.push(args);
          session.ready = (ms = 40) => {
            options.onLog?.({
              event: "ready",
              ms,
              costUsd: 0.02,
              model: `claude-${options.model}-5-5`,
            });
            resolve({ ms });
          };
          session.failStart = reject;
        }),
      turn: (text, { onDelta, onTextEnd, signal } = {}) =>
        new Promise((resolve, reject) => {
          session.turns.push({
            text,
            onDelta,
            onTextEnd,
            signal,
            resolve,
            reject,
          });
        }),
      restart(spoken) {
        session.restarts.push(spoken);
        options.onLog?.({
          event: "ready",
          ms: 55,
          costUsd: 0.05,
          model: `claude-${options.model}-5-5`,
        });
        return Promise.resolve();
      },
      close() {
        session.closed = true;
        session.failStart?.(coded("WARM_SESSION_CLOSED"));
        for (const turn of session.turns)
          turn.reject(coded("WARM_SESSION_CLOSED"));
      },
    };
    made.push(session);
    return session;
  };
  return { made, createSession };
}

/** Timers the test fires itself. */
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
    fire() {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

async function relay(t, options = {}) {
  const sessions = fakeSessions();
  const rows = [];
  let clock = 0;
  const live = createLiveRoute({
    createSession: sessions.createSession,
    usageLog: (row) => rows.push(row),
    now: () => clock,
    ...options,
  });
  const server = createStudyBridgeServer({ live });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    live.closeAll();
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, init = {}) =>
    fetch(`${base}/api/live/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
      ...init,
    });
  /** Opens a session and answers READY for it. */
  async function open(extra = {}) {
    const count = sessions.made.length;
    const pending = post("open", {
      requestId: `class-${count}`,
      classId: "class",
      role: "tutor",
      instructions: INSTRUCTIONS,
      ...extra,
    });
    await until(() => sessions.made.length > count, "the session");
    const session = sessions.made[count];
    await until(() => session.ready, "start()");
    session.ready();
    const reply = await pending;
    assert.equal(reply.status, 200);
    return { session, ...(await reply.json()) };
  }
  return {
    live,
    rows,
    post,
    open,
    base,
    ...sessions,
    setClock: (ms) => (clock = ms),
  };
}

/** The whole NDJSON body as parsed lines. */
async function lines(response) {
  return (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("open starts a session with the role's settings and answers after READY", async (t) => {
  const { post, made, live, rows } = await relay(t);
  assert.equal(live.busy(), 0);
  let settled = false;
  const pending = post("open", {
    requestId: "class-a",
    classId: "class",
    role: "tutor",
    instructions: INSTRUCTIONS,
  }).then((reply) => {
    settled = true;
    return reply;
  });
  await until(() => made[0]?.ready, "start()");
  // A session still reading its plan already holds a Claude process.
  assert.equal(live.busy(), 1);
  await tick(20);
  assert.equal(settled, false, "answered before READY");
  assert.deepEqual(
    {
      model: made[0].options.model,
      effort: made[0].options.effort,
      instructions: made[0].options.instructions,
    },
    { ...LIVE_TUTOR_PROFILE, instructions: INSTRUCTIONS },
  );
  made[0].ready(40);
  const reply = await pending;
  assert.equal(reply.status, 200);
  const body = await reply.json();
  assert.match(body.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(body.ms, 40);

  const opener = post("open", {
    requestId: "class-a-opener",
    classId: "class",
    role: "opener",
    effort: "medium",
    instructions: INSTRUCTIONS,
  });
  await until(() => made[1]?.ready, "the opener");
  assert.equal(made[1].options.model, LIVE_OPENER_PROFILE.model);
  assert.equal(made[1].options.effort, "medium");
  made[1].ready();
  assert.equal((await opener).status, 200);
  assert.equal(live.busy(), 2);

  // The handshake's cost is logged, as numbers only.
  assert.deepEqual(
    rows.map((row) => [row.operation, row.mode, row.outcome, row.alias]),
    [
      ["live-tutor", "open", "accepted", "opus"],
      ["live-opener", "open", "accepted", "sonnet"],
    ],
  );
  assert.equal(rows[0].costUsd, 0.02);
  assert.equal(rows[0].durationMs, 40);
  assert.equal(rows[0].model, "claude-opus-5-5");
});

test("open refuses bad input before any session is made", async (t) => {
  const { post, made, base } = await relay(t, {
    limits: { instructionsBytes: 200 },
  });
  const good = {
    requestId: "r1",
    classId: "c1",
    role: "tutor",
    instructions: INSTRUCTIONS,
  };
  const cases = [
    [{ ...good, requestId: "has spaces" }, 400],
    [{ ...good, classId: "has spaces" }, 400],
    [{ ...good, classId: undefined }, 400],
    [{ ...good, requestId: undefined }, 400],
    [{ ...good, role: "learner" }, 400],
    [{ ...good, role: "constructor" }, 400],
    [{ ...good, model: "haiku" }, 400],
    [{ ...good, model: "claude-opus-4" }, 400],
    [{ ...good, effort: "max" }, 400],
    [{ ...good, instructions: "   " }, 400],
    [{ ...good, instructions: 7 }, 400],
    [{ ...good, extra: true }, 400],
    [{ ...good, instructions: "é".repeat(101) }, 413],
    [[good], 400],
    ["{not json", 400],
  ];
  for (const [body, status] of cases) {
    const reply = await post("open", body);
    assert.equal(reply.status, status, JSON.stringify(body));
    const answer = await reply.json();
    assert.equal(answer.code, "LIVE_BAD_INPUT");
    assert.equal(typeof answer.error, "string");
  }
  // A body far past the limit is cut off while it is read.
  const huge = await post("open", { ...good, instructions: "x".repeat(5000) });
  assert.equal(huge.status, 413);
  assert.equal((await fetch(`${base}/api/live/open`)).status, 405);
  // The relay's origin rule covers the live routes like every other.
  const foreign = await post("open", good, {
    headers: { "Content-Type": "application/json", Origin: "https://x.test" },
  });
  assert.equal(foreign.status, 403);
  assert.equal(made.length, 0);
});

test("a turn streams sentences and tags in order, then its measurements", async (t) => {
  const { post, open, rows, setClock } = await relay(t);
  const { session, sessionId } = await open();
  const note = "[elapsed 00:10]\nLearner: 'why a heap and not a sorted list?'";
  setClock(1000);
  const pending = post("turn", { sessionId, note });
  await until(() => session.turns.length === 1, "the turn");
  const [turn] = session.turns;
  assert.equal(turn.text, note);
  const reply = await pending;
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get("content-type"), /application\/x-ndjson/);
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();

  setClock(1400);
  turn.onDelta('<show id="x1"/>A heap keeps the smal');
  turn.onDelta("lest item on top. Insert");
  // The first sentence is on the wire before the reply has finished.
  const first = JSON.parse((await reader.read()).value);
  assert.deepEqual(first, {
    say: {
      text: "A heap keeps the smallest item on top.",
      tags: [{ name: "show", attrs: { id: "x1" }, at: 0 }],
    },
  });
  setClock(1900);
  turn.onDelta("ing costs log n. <blink/>");
  turn.onDelta('<covered id="p1"/> <wait s="20"/>');
  setClock(2600);
  turn.resolve(finished({ text: "the whole reply" }));
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += value;
  }
  assert.deepEqual(
    rest
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
    [
      { say: { text: "Inserting costs log n.", tags: [] } },
      { unknown: "<blink/>" },
      { tag: { name: "covered", attrs: { id: "p1" }, at: 0 } },
      { tag: { name: "wait", attrs: { s: "20" }, at: 0 } },
      {
        done: {
          ms: 1600,
          firstSayMs: 400,
          aborted: false,
          usage: USAGE,
          costUsd: 0.03,
        },
      },
    ],
  );

  const row = rows.at(-1);
  assert.deepEqual(row, {
    v: 1,
    // When the turn started, not when its row was written.
    at: new Date(1000).toISOString(),
    operation: "live-tutor",
    // A first try, as the usage report and the bug report read the column.
    attempt: 0,
    alias: "opus",
    effort: "medium",
    model: "claude-opus-5-5",
    costUsd: 0.03,
    inputTokens: 11,
    outputTokens: 42,
    cacheReadTokens: 9000,
    cacheWriteTokens: 0,
    numTurns: null,
    durationMs: 1200,
    apiDurationMs: null,
    firstTextMs: 300,
    firstSayMs: 400,
    mode: "turn",
    outcome: "accepted",
    classId: "class",
  });
  // Nothing the learner, the plan or the tutor said reaches the log.
  const logged = JSON.stringify(rows);
  for (const word of ["heap", "sorted", "Teach", "smallest", "whole reply"])
    assert.ok(!logged.includes(word), `the usage log holds "${word}"`);
});

test("turn refuses an unknown session, a second live turn and an oversized note", async (t) => {
  const { post, open } = await relay(t);
  const { session, sessionId } = await open();
  const unknown = await post("turn", {
    sessionId: "00000000-0000-4000-8000-000000000000",
    note: "[carry on]",
  });
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).code, "LIVE_NO_SESSION");
  for (const body of [
    { sessionId },
    { sessionId, note: "  " },
    { sessionId, note: "[carry on]", more: 1 },
  ]) {
    const reply = await post("turn", body);
    assert.equal(reply.status, 400);
    assert.equal((await reply.json()).code, "LIVE_BAD_INPUT");
  }
  const long = await post("turn", {
    sessionId,
    note: "n".repeat(LIVE_LIMITS.noteBytes + 1),
  });
  assert.equal(long.status, 413);
  assert.equal(session.turns.length, 0);

  const first = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 1, "the turn");
  const second = await post("turn", { sessionId, note: "[carry on]" });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, "LIVE_BUSY");
  assert.equal(session.turns.length, 1);
  session.turns[0].resolve(finished());
  assert.deepEqual((await lines(await first)).at(-1).done.aborted, false);
});

test("abort ends the stream at once; the next turn starts while the old reply drains", async (t) => {
  const { post, open, rows, setClock } = await relay(t);
  const { session, sessionId } = await open();
  const idle = await post("abort", { sessionId });
  assert.deepEqual(await idle.json(), { aborted: false });

  const pending = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 1, "the turn");
  const [turn] = session.turns;
  turn.onDelta("One sentence here. And the start of ");
  setClock(700);
  const aborted = await post("abort", { sessionId });
  assert.deepEqual(await aborted.json(), { aborted: true });
  assert.equal(turn.signal.aborted, true);
  // The page hears straight away, without the half sentence.
  assert.deepEqual(await lines(await pending), [
    { say: { text: "One sentence here.", tags: [] } },
    {
      done: {
        ms: 700,
        firstSayMs: 0,
        aborted: true,
        usage: null,
        costUsd: null,
      },
    },
  ]);
  const before = rows.length;

  const next = post("turn", { sessionId, note: "Learner: 'wait, why?'" });
  await until(() => session.turns.length === 2, "the next turn");
  // The old reply finishes draining: its real usage is logged then.
  turn.resolve(finished({ aborted: true, costUsd: 0.07 }));
  await until(() => rows.length === before + 1, "the aborted turn's row");
  assert.equal(rows.at(-1).outcome, "accepted");
  assert.equal(rows.at(-1).aborted, true);
  assert.equal(rows.at(-1).costUsd, 0.07);
  assert.equal(rows.at(-1).outputTokens, 42);

  session.turns[1].onDelta("Because the root is the minimum.");
  session.turns[1].resolve(finished());
  assert.deepEqual(await lines(await next), [
    { say: { text: "Because the root is the minimum.", tags: [] } },
    {
      done: {
        ms: 0,
        firstSayMs: 0,
        aborted: false,
        usage: USAGE,
        costUsd: 0.03,
      },
    },
  ]);
});

test("a page that stops listening mid-turn aborts that turn", async (t) => {
  const { post, open, rows } = await relay(t);
  const { session, sessionId } = await open();
  const leave = new AbortController();
  const reply = await (async () => {
    const pending = post(
      "turn",
      { sessionId, note: "[carry on]" },
      { signal: leave.signal },
    );
    await until(() => session.turns.length === 1, "the turn");
    session.turns[0].onDelta("A first sentence. Then");
    return pending;
  })();
  const reader = reply.body.getReader();
  await reader.read();
  assert.equal(session.turns[0].signal.aborted, false);
  leave.abort();
  await until(() => session.turns[0].signal.aborted, "the abort");
  const before = rows.length;
  session.turns[0].resolve(finished({ aborted: true }));
  await until(() => rows.length > before, "the row");
  // The reply was read to its end and paid for: a sound call, flagged as
  // interrupted, not one that "did not end accepted".
  assert.equal(rows.at(-1).outcome, "accepted");
  assert.equal(rows.at(-1).aborted, true);
  assert.equal(rows.at(-1).costUsd, 0.03);
  // The session is free again for whoever comes back.
  const next = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 2, "the next turn");
  session.turns[1].resolve(finished());
  assert.equal((await lines(await next)).at(-1).done.aborted, false);
});

test("a failed turn ends its stream with the failure's code and logs the outcome", async (t) => {
  const { post, open, rows } = await relay(t);
  const { session, sessionId } = await open();
  const pending = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 1, "the turn");
  session.turns[0].onDelta("It started well. Then");
  session.turns[0].reject(coded("WARM_TURN_IDLE", "The tutor went quiet."));
  assert.deepEqual(await lines(await pending), [
    { say: { text: "It started well.", tags: [] } },
    { error: { code: "WARM_TURN_IDLE", message: "The tutor went quiet." } },
  ]);
  assert.equal(rows.at(-1).outcome, "turn-idle");
  assert.equal(rows.at(-1).costUsd, null);

  // A failure without a code is a bug: its text never leaves the bridge.
  const error = t.mock.method(console, "error", () => {});
  const again = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 2, "the retry");
  session.turns[1].reject(new TypeError("secret detail"));
  const last = (await lines(await again)).at(-1);
  assert.equal(last.error.code, "LIVE_FAILED");
  assert.ok(!JSON.stringify(last).includes("secret"));
  assert.equal(error.mock.callCount(), 1);
  assert.equal(rows.at(-1).outcome, "error");
});

test("an interrupted turn that was never sent writes no row; one the session died under is aborted", async (t) => {
  const { post, open, rows } = await relay(t);
  const { session, sessionId } = await open();
  const cancelled = {
    text: "",
    usage: null,
    costUsd: null,
    firstDeltaMs: null,
    durationMs: 0,
    model: null,
    aborted: true,
  };
  const before = rows.length;
  for (const [durationMs, expected] of [
    [0, []],
    [900, ["aborted"]],
  ]) {
    const pending = post("turn", { sessionId, note: "[carry on]" });
    await until(() => session.turns.length > 0, "the turn");
    const turn = session.turns.pop();
    await post("abort", { sessionId });
    turn.resolve({ ...cancelled, durationMs });
    await lines(await pending);
    await tick(10);
    assert.deepEqual(
      rows.slice(before).map((row) => row.outcome),
      expected,
    );
  }
  assert.equal(rows.at(-1).aborted, true);
});

test("a handshake row is stamped with when the handshake started", async (t) => {
  const { open, rows, setClock } = await relay(t);
  setClock(5000);
  await open();
  assert.equal(rows[0].at, new Date(5000 - 40).toISOString());
  assert.equal(rows[0].attempt, 0);
  assert.equal(rows[0].mode, "open");
});

test("a session without a turn or a heartbeat for the idle limit is closed", async (t) => {
  const clock = fakeTimers();
  const { post, open, live } = await relay(t, {
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  const { session, sessionId } = await open();
  assert.equal(clock.timers.size, 1);
  assert.equal([...clock.timers][0].ms, LIVE_LIMITS.idleMs);
  assert.equal(LIVE_LIMITS.idleMs, 90_000);

  // A heartbeat starts the wait again.
  const armed = [...clock.timers][0];
  const beat = await post("beat", { sessionId });
  assert.deepEqual(await beat.json(), { ok: true });
  assert.equal(clock.timers.size, 1);
  assert.ok(!clock.timers.has(armed));

  // A turn in progress is its own sign of life.
  const pending = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 1, "the turn");
  clock.fire();
  assert.equal(session.closed, false);
  assert.equal(live.busy(), 1);
  session.turns[0].resolve(finished());
  await lines(await pending);

  clock.fire();
  assert.equal(session.closed, true);
  assert.equal(live.busy(), 0);
  assert.equal(clock.timers.size, 0);
  const late = await post("beat", { sessionId });
  assert.equal(late.status, 404);
  assert.equal((await late.json()).code, "LIVE_NO_SESSION");
});

test("the same request joins its own session; a new open replaces the same role's session of the class", async (t) => {
  const { post, open, made, live } = await relay(t);
  const tutor = await open({ requestId: "class-tutor" });
  const opener = await open({ requestId: "class-opener", role: "opener" });
  assert.equal(made.length, 2);

  // A retry or a reload with the same request id pays for nothing new.
  const again = await post("open", {
    requestId: "class-tutor",
    classId: "class",
    role: "tutor",
    instructions: INSTRUCTIONS,
  });
  assert.equal(again.status, 200);
  assert.equal((await again.json()).sessionId, tutor.sessionId);
  assert.equal(made.length, 2);

  // A restart's open can beat its close calls: a second tutor open with a new
  // request id for the same class succeeds and replaces the old tutor only.
  const newer = await open({ requestId: "class-tutor-new" });
  assert.notEqual(newer.sessionId, tutor.sessionId);
  assert.equal(made.length, 3);
  assert.equal(tutor.session.closed, true);
  assert.equal(opener.session.closed, false);
  assert.equal(newer.session.closed, false);
  assert.equal(live.busy(), 2);
  const stale = await post("beat", { sessionId: tutor.sessionId });
  assert.equal(stale.status, 410);
  assert.equal((await stale.json()).code, "LIVE_REPLACED");
  const openerBeat = await post("beat", { sessionId: opener.sessionId });
  assert.deepEqual(await openerBeat.json(), { ok: true });

  const closed = await post("close", { sessionId: newer.sessionId });
  assert.deepEqual(await closed.json(), { closed: true });
  assert.equal(newer.session.closed, true);
  assert.equal(live.busy(), 1);
  const twice = await post("close", { sessionId: newer.sessionId });
  assert.deepEqual(await twice.json(), { closed: false });
  await open({ requestId: "class-tutor-again" });
  assert.equal(live.busy(), 2);
});

test("a new class takes over from the sessions a page left behind", async (t) => {
  const { post, open, live } = await relay(t);
  // The page reloaded mid-class: nothing closed its two sessions.
  const tutor = await open({ requestId: "old-tutor", classId: "old" });
  const opener = await open({
    requestId: "old-opener",
    classId: "old",
    role: "opener",
  });
  const running = post("turn", {
    sessionId: tutor.sessionId,
    note: "[carry on]",
  });
  await until(() => tutor.session.turns.length === 1, "the turn");

  const next = await open({ requestId: "new-tutor", classId: "new" });
  assert.ok(tutor.session.closed && opener.session.closed);
  assert.equal(live.busy(), 1);
  // What the old page still had running ends with a code, not a hang.
  assert.equal(
    (await lines(await running)).at(-1).error.code,
    "WARM_SESSION_CLOSED",
  );
  // Its later calls are told why, not just that the session is gone.
  const stale = await post("beat", { sessionId: tutor.sessionId });
  assert.equal(stale.status, 410);
  assert.equal((await stale.json()).code, "LIVE_REPLACED");
  // The new class's own second session is not mistaken for another class.
  await open({ requestId: "new-opener", classId: "new", role: "opener" });
  assert.equal(live.busy(), 2);
  assert.equal(next.session.closed, false);
});

test("an open the page gave up on can be closed by its request id", async (t) => {
  const { post, open, live } = await relay(t);
  // Cancel landed just after the reply was sent: the page never learned the
  // session's id.
  const lost = await open({ requestId: "lost-open" });
  assert.equal(live.busy(), 1);
  const closed = await post("close", { requestId: "lost-open" });
  assert.deepEqual(await closed.json(), { closed: true });
  assert.equal(lost.session.closed, true);
  assert.equal(live.busy(), 0);
  const none = await post("close", { requestId: "never-opened" });
  assert.deepEqual(await none.json(), { closed: false });
});

test("a session that fails to start is forgotten and its code reported", async (t) => {
  const { post, made, live } = await relay(t);
  const pending = post("open", {
    requestId: "class-a",
    classId: "class",
    role: "tutor",
    instructions: INSTRUCTIONS,
  });
  await until(() => made[0]?.failStart, "start()");
  made[0].failStart(
    Object.assign(coded("CLAUDE_NOT_SIGNED_IN", "Claude is signed out."), {
      status: 503,
    }),
  );
  const reply = await pending;
  assert.equal(reply.status, 503);
  assert.deepEqual(await reply.json(), {
    error: "Claude is signed out.",
    code: "CLAUDE_NOT_SIGNED_IN",
  });
  assert.equal(live.busy(), 0);
  assert.equal(made[0].closed, true);
});

test("leaving while a session is still starting stops it", async (t) => {
  const { post, made, live } = await relay(t);
  const leave = new AbortController();
  const pending = post(
    "open",
    {
      requestId: "class-a",
      classId: "class",
      role: "tutor",
      instructions: INSTRUCTIONS,
    },
    { signal: leave.signal },
  );
  await until(() => made[0]?.ready, "start()");
  leave.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await until(() => made[0].closed, "the close");
  assert.equal(live.busy(), 0);
});

test("restart hands the spoken record to the session and logs the new handshake", async (t) => {
  const { post, open, rows, setClock } = await relay(t);
  const { session, sessionId } = await open();
  setClock(500);
  const reply = await post("restart", {
    sessionId,
    spoken: "Tutor: A heap keeps the smallest item on top.",
  });
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { sessionId, ms: 0 });
  assert.deepEqual(session.restarts, [
    "Tutor: A heap keeps the smallest item on top.",
  ]);
  assert.equal(rows.at(-1).mode, "restart");
  assert.equal(rows.at(-1).costUsd, 0.05);
  assert.ok(!JSON.stringify(rows).includes("smallest"));
  // Nothing was said before the crash: an empty record is allowed.
  assert.equal((await post("restart", { sessionId, spoken: "" })).status, 200);
  assert.equal((await post("restart", { sessionId })).status, 400);

  session.restart = () => Promise.reject(coded("WARM_NOT_READY"));
  const failed = await post("restart", { sessionId, spoken: "" });
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, "WARM_NOT_READY");
});

test("closeAll ends every session, and rows reach a private usage file", async (t) => {
  const file = join(mkdtempSync(join(tmpdir(), "live-route-")), "usage.jsonl");
  const { open, live } = await relay(t, { usageLog: file });
  const a = await open({ requestId: "a" });
  const b = await open({ requestId: "b", role: "opener" });
  assert.equal(live.busy(), 2);
  live.closeAll();
  assert.equal(live.busy(), 0);
  assert.ok(a.session.closed && b.session.closed);
  const written = readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(
    written.map((row) => row.operation),
    ["live-tutor", "live-opener"],
  );
  assert.equal(statSync(file).mode & 0o077, 0);
});

test("paths outside the live routes are left to the rest of the relay", async (t) => {
  const { base } = await relay(t);
  const reply = await fetch(`${base}/api/live/elsewhere`, { method: "POST" });
  assert.equal(reply.status, 404);
  assert.deepEqual(await reply.json(), { error: "Not found" });
});

// --- a class resumed in one handshake -------------------------------------

test("open with a spoken record starts the session from it and flags the handshake row", async (t) => {
  const { post, open, rows } = await relay(t);
  const spoken = "Tutor: A heap keeps the smallest item on top.";
  const { session, sessionId } = await open({ spoken });
  assert.deepEqual(session.starts, [[spoken]]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mode, "open");
  assert.equal(rows[0].resumed, true);
  assert.equal(rows[0].outcome, "accepted");
  assert.ok(!JSON.stringify(rows).includes("smallest"));

  // A restart of that session is a restart row, without the flag.
  await post("restart", { sessionId, spoken });
  assert.equal(rows.at(-1).mode, "restart");
  assert.equal("resumed" in rows.at(-1), false);
  const opener = await open({ role: "opener" });
  // No record, or a blank one: a plain start and a plain row.
  assert.deepEqual(opener.session.starts, [[]]);
  assert.equal("resumed" in rows.at(-1), false);
});

test("a blank spoken record on open is a plain start; a bad or oversized one is refused", async (t) => {
  const { post, open, rows, made } = await relay(t, {
    limits: { spokenBytes: 64 },
  });
  const { session } = await open({ spoken: "  \n" });
  assert.deepEqual(session.starts, [[]]);
  assert.equal("resumed" in rows[0], false);
  const request = {
    requestId: "class-b",
    classId: "class",
    role: "opener",
    instructions: INSTRUCTIONS,
  };
  const wrong = await post("open", { ...request, spoken: 7 });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).code, "LIVE_BAD_INPUT");
  const long = await post("open", { ...request, spoken: "x".repeat(65) });
  assert.equal(long.status, 413);
  assert.equal((await long.json()).code, "LIVE_BAD_INPUT");
  assert.equal(made.length, 1);
});

test("the same request sent again with a spoken record joins its session without a second start", async (t) => {
  const { post, open, made } = await relay(t);
  const first = await open({ requestId: "class-a", spoken: "Tutor: One." });
  const again = await post("open", {
    requestId: "class-a",
    classId: "class",
    role: "tutor",
    instructions: INSTRUCTIONS,
    spoken: "Tutor: One. Tutor: Two.",
  });
  assert.equal((await again.json()).sessionId, first.sessionId);
  assert.equal(made.length, 1);
  assert.deepEqual(first.session.starts, [["Tutor: One."]]);
});

// --- LIVE_REPLACED ---------------------------------------------------------

test("every call for a session a newer class closed is refused LIVE_REPLACED", async (t) => {
  const { post, open } = await relay(t);
  const old = await open({ requestId: "old-tutor", classId: "old" });
  await open({ requestId: "new-tutor", classId: "new" });
  for (const [path, body] of [
    ["beat", {}],
    ["turn", { note: "[carry on]" }],
    ["abort", {}],
    ["restart", { spoken: "" }],
  ]) {
    const reply = await post(path, { sessionId: old.sessionId, ...body });
    assert.equal(reply.status, 410, path);
    assert.deepEqual(
      await reply.json(),
      {
        error: "This live class was closed because a newer class was opened.",
        code: "LIVE_REPLACED",
      },
      path,
    );
  }
  // Closing what is already closed stays harmless.
  const close = await post("close", { sessionId: old.sessionId });
  assert.deepEqual(await close.json(), { closed: false });
});

test("a session the route never had, closed itself or timed out is LIVE_NO_SESSION, not replaced", async (t) => {
  const timers = fakeTimers();
  const { post, open } = await relay(t, timers);
  const never = await post("beat", {
    sessionId: "00000000-0000-4000-8000-000000000000",
  });
  assert.equal(never.status, 404);
  assert.equal((await never.json()).code, "LIVE_NO_SESSION");

  const closed = await open();
  await post("close", { sessionId: closed.sessionId });
  const afterClose = await post("beat", { sessionId: closed.sessionId });
  assert.equal((await afterClose.json()).code, "LIVE_NO_SESSION");

  const idle = await open();
  timers.fire();
  assert.equal(idle.session.closed, true);
  const afterIdle = await post("beat", { sessionId: idle.sessionId });
  assert.equal(afterIdle.status, 404);
  assert.equal((await afterIdle.json()).code, "LIVE_NO_SESSION");
});

test("a replaced session is remembered for the limit's time and no longer", async (t) => {
  const { post, open, setClock } = await relay(t, {
    limits: { replacedMs: 1000 },
  });
  const old = await open({ requestId: "old", classId: "old" });
  setClock(100);
  await open({ requestId: "new", classId: "new" });
  setClock(1099);
  const still = await post("beat", { sessionId: old.sessionId });
  assert.equal((await still.json()).code, "LIVE_REPLACED");
  setClock(1100);
  const later = await post("beat", { sessionId: old.sessionId });
  assert.equal(later.status, 404);
  assert.equal((await later.json()).code, "LIVE_NO_SESSION");
});

test("only the newest replaced sessions are remembered", async (t) => {
  const { post, open } = await relay(t, { limits: { replaced: 2 } });
  const ids = [];
  for (const name of ["a", "b", "c", "d"])
    ids.push((await open({ requestId: name, classId: name })).sessionId);
  // a, b and c were each closed by the class after it; two are remembered.
  const codes = [];
  for (const sessionId of ids)
    codes.push((await (await post("beat", { sessionId })).json()).code);
  assert.deepEqual(codes, [
    "LIVE_NO_SESSION",
    "LIVE_REPLACED",
    "LIVE_REPLACED",
    undefined,
  ]);
});

test("an open still reading its plan when a newer class arrives is answered LIVE_REPLACED", async (t) => {
  const { post, open, made } = await relay(t);
  const slow = post("open", {
    requestId: "old",
    classId: "old",
    role: "tutor",
    instructions: INSTRUCTIONS,
  });
  await until(() => made[0]?.ready, "start()");
  await open({ requestId: "new", classId: "new" });
  const reply = await slow;
  assert.equal(reply.status, 410);
  assert.equal((await reply.json()).code, "LIVE_REPLACED");
});

// --- the end of a reply's text, and a stopped reply -------------------------

test("the last sentence and its closing tag go out when the text ends, before the turn's result", async (t) => {
  const { post, open, rows, setClock } = await relay(t);
  const { session, sessionId } = await open();
  setClock(1000);
  const pending = post("turn", { sessionId, note: "Learner: 'hang on'" });
  await until(() => session.turns.length === 1, "the turn");
  const [turn] = session.turns;
  const reply = await pending;
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  setClock(1600);
  turn.onDelta('Okay.<wait s="20"/>');
  turn.onTextEnd();
  // On the wire now, though the session has not reported the turn's end.
  assert.deepEqual(JSON.parse((await reader.read()).value), {
    say: {
      text: "Okay.",
      tags: [{ name: "wait", attrs: { s: "20" }, at: 5 }],
    },
  });
  setClock(3900);
  turn.resolve(finished());
  const last = JSON.parse((await reader.read()).value);
  assert.equal(last.done.firstSayMs, 600);
  assert.equal(last.done.ms, 2900);
  assert.equal(rows.at(-1).firstSayMs, 600);
  assert.equal((await reader.read()).done, true);
});

test("a reply the session stopped is logged accepted and aborted, with its cost and no token counts", async (t) => {
  const { post, open, rows } = await relay(t);
  const { session, sessionId } = await open();
  const pending = post("turn", { sessionId, note: "[carry on]" });
  await until(() => session.turns.length === 1, "the turn");
  await post("abort", { sessionId });
  const before = rows.length;
  session.turns[0].resolve(
    finished({
      usage: null,
      costUsd: 0.004,
      durationMs: 520,
      aborted: true,
      interrupted: true,
    }),
  );
  await lines(await pending);
  await until(() => rows.length === before + 1, "the row");
  const row = rows.at(-1);
  assert.equal(row.outcome, "accepted");
  assert.equal(row.aborted, true);
  assert.equal(row.costUsd, 0.004);
  assert.equal(row.outputTokens, null);
  assert.equal(row.inputTokens, null);
});

test("busy() ignores a session kept alive only by heartbeats", async (t) => {
  const { live, open, post, setClock } = await relay(t);
  const { sessionId } = await open();
  assert.equal(live.busy(), 1);
  // Just inside the window it still counts; heartbeats do not extend it.
  setClock(LIVE_LIMITS.busyMs - 1);
  assert.equal(live.busy(), 1);
  setClock(LIVE_LIMITS.busyMs + 1);
  assert.equal(live.busy(), 0);
  assert.equal((await post("beat", { sessionId })).status, 200);
  assert.equal(live.busy(), 0);
  // The session itself is still open: only the restart hold is lifted.
  assert.equal((await post("restart", { sessionId, spoken: "" })).status, 200);
  assert.equal(live.busy(), 1);
});

test("busy() counts a turn in flight however old, and a recent turn", async (t) => {
  const { live, open, post, setClock } = await relay(t);
  const { sessionId, session } = await open();
  setClock(LIVE_LIMITS.busyMs * 3);
  assert.equal(live.busy(), 0);
  const turn = post("turn", { sessionId, note: "hello" });
  await until(() => session.turns.length === 1, "the turn");
  setClock(LIVE_LIMITS.busyMs * 6);
  assert.equal(live.busy(), 1, "a turn in flight");
  session.turns[0].resolve({
    text: "",
    usage: null,
    costUsd: null,
    durationMs: 0,
    aborted: false,
  });
  await (await turn).text();
  assert.equal(live.busy(), 1, "just after the turn");
  setClock(LIVE_LIMITS.busyMs * 6 + LIVE_LIMITS.busyMs + 1);
  assert.equal(live.busy(), 0);
});
