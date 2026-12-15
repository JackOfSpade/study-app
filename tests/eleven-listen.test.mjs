// The realtime recognition socket with a stand-in WebSocket, key reader,
// clock and timers: this verifies what is sent and how the service's
// messages are read, never the service itself.
import assert from "node:assert/strict";
import test from "node:test";
import {
  LISTEN_DEFAULTS,
  LISTEN_MODEL,
  ListenError,
  createElevenListen,
} from "../scripts/lib/eleven-listen.mjs";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(check, what = "the condition") {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await tick(2);
  }
  assert.fail(`timed out waiting for ${what}`);
}

const KEY = "sk_test_key_never_real";
const SECOND = 32_000;
/** `seconds` of audio whose every byte is `fill`. */
const pcm = (seconds, fill = 1) => Buffer.alloc(seconds * SECOND, fill);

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

function setup(options = {}) {
  const sockets = [];
  class FakeSocket {
    constructor(url, init) {
      this.url = url;
      this.init = init;
      this.sent = [];
      this.closed = false;
      this.listeners = {};
      sockets.push(this);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ??= []).push(fn);
    }
    send(data) {
      if (this.failSend) throw new Error("socket is not open");
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
    }
    emit(type, event = {}) {
      for (const fn of this.listeners[type] ?? []) fn(event);
    }
    message(value) {
      this.emit("message", { data: JSON.stringify(value) });
    }
    started() {
      this.message({ message_type: "session_started", session_id: "s" });
    }
    /** Audio frames as [seconds, first byte, commit]. */
    frames() {
      return this.sent.map((frame) => {
        const audio = Buffer.from(frame.audio_base_64, "base64");
        return [audio.length / SECOND, audio[0] ?? null, frame.commit];
      });
    }
  }
  const timers = fakeTimers();
  const state = { clock: 0, keyReads: 0 };
  const events = [];
  const listen = createElevenListen({
    WebSocket: FakeSocket,
    readKey: async () => {
      state.keyReads++;
      return KEY;
    },
    now: () => state.clock,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...options,
  });
  /** Opens a listener and answers `session_started` for it. */
  async function open() {
    const count = sockets.length;
    const pending = listen.open({ onEvent: (event) => events.push(event) });
    await until(() => sockets.length > count, "the socket");
    sockets[count].started();
    return pending;
  }
  return { listen, sockets, timers, state, events, open };
}

const failure = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
};

test("open asks for the realtime model with manual commits and resolves on session_started", async () => {
  const { listen, sockets } = setup();
  let settled = false;
  const pending = listen.open().then((listener) => {
    settled = true;
    return listener;
  });
  await until(() => sockets.length === 1, "the socket");
  await tick(10);
  assert.equal(settled, false, "resolved before the service started");
  const url = new URL(sockets[0].url);
  assert.equal(
    url.origin + url.pathname,
    "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
  );
  assert.equal(url.searchParams.get("model_id"), LISTEN_MODEL);
  assert.equal(LISTEN_MODEL, "scribe_v2_realtime");
  assert.equal(url.searchParams.get("audio_format"), "pcm_16000");
  assert.equal(url.searchParams.get("commit_strategy"), "manual");
  // The key travels in a header, never in the address.
  assert.deepEqual(sockets[0].init, { headers: { "xi-api-key": KEY } });
  assert.ok(!sockets[0].url.includes(KEY));
  sockets[0].started();
  const listener = await pending;
  assert.equal(listener.closed, false);
  assert.equal(listener.stats().sockets, 1);
});

test("without a key, open fails as unavailable, opens no socket and waits a minute before reading again", async () => {
  const state = { clock: 0, reads: 0 };
  const { listen, sockets } = setup({
    now: () => state.clock,
    readKey: async () => {
      state.reads++;
      throw Object.assign(new Error("none"), { code: "no-key" });
    },
  });
  const first = await failure(listen.open());
  assert.ok(first instanceof ListenError);
  assert.equal(first.code, "listen-unavailable");
  assert.equal(first.reason, "no-key");
  assert.equal(first.status, 503);
  await failure(listen.open());
  assert.equal(state.reads, 1);
  state.clock = 60_001;
  await failure(listen.open());
  assert.equal(state.reads, 2);
  assert.equal(sockets.length, 0);
});

test("a refusal from the service fails open with a code and none of the service's words", async () => {
  const cases = [
    ["auth_error", "listen-refused", 502],
    ["unaccepted_terms", "listen-refused", 502],
    ["invalid_request", "listen-refused", 502],
    ["quota_exceeded", "listen-quota", 429],
    ["rate_limited", "listen-busy", 503],
    ["resource_exhausted", "listen-busy", 503],
  ];
  for (const [type, code, status] of cases) {
    const { listen, sockets, events } = setup();
    const pending = listen.open({ onEvent: (event) => events.push(event) });
    await until(() => sockets.length === 1, "the socket");
    sockets[0].message({
      message_type: type,
      error: "SERVICE WORDS about this account",
    });
    const error = await failure(pending);
    assert.equal(error.code, code, type);
    assert.equal(error.status, status, type);
    assert.equal(error.reason, type);
    assert.ok(!error.message.includes("SERVICE WORDS"));
    assert.ok(!JSON.stringify(events).includes("SERVICE WORDS"));
    assert.equal(sockets[0].closed, true);
  }
});

test("a socket that errors, closes or stays silent before starting fails open as unreachable", async () => {
  for (const how of ["error", "close", "timeout"]) {
    const { listen, sockets, timers } = setup();
    const pending = listen.open();
    await until(() => sockets.length === 1, "the socket");
    if (how === "timeout")
      assert.equal(timers.fire(LISTEN_DEFAULTS.connectMs), 1);
    else sockets[0].emit(how, { code: 1006 });
    const error = await failure(pending);
    assert.equal(error.code, "listen-failed", how);
    assert.equal(error.status, 502);
    assert.equal(sockets[0].closed, true);
    assert.equal(timers.timers.size, 0, "a timer was left running");
  }
});

test("audio is forwarded in order as base64 chunks of at most a second, then committed", async () => {
  const { open, sockets } = setup();
  const listener = await open();
  assert.equal(listener.audio(1, pcm(0.1, 1)), true);
  assert.equal(listener.audio(1, pcm(0.1, 2)), true);
  // A long request is split; nothing is reordered or lost.
  assert.equal(listener.audio(1, pcm(2.5, 3)), true);
  assert.equal(listener.commit(1), true);
  assert.deepEqual(sockets[0].frames(), [
    [0.1, 1, false],
    [0.1, 2, false],
    [1, 3, false],
    [1, 3, false],
    [0.5, 3, false],
    [0, null, true],
  ]);
  for (const frame of sockets[0].sent)
    assert.deepEqual(Object.keys(frame).sort(), [
      "audio_base_64",
      "commit",
      "message_type",
      "sample_rate",
    ]);
  assert.equal(sockets[0].sent[0].message_type, "input_audio_chunk");
  assert.equal(sockets[0].sent[0].sample_rate, 16_000);
  // Committing twice, or an utterance that is not being sent, does nothing.
  assert.equal(listener.commit(1), false);
  assert.equal(listener.commit(2), false);
  assert.equal(sockets[0].sent.length, 6);
});

test("partials and the final carry their utterance's number", async () => {
  const { open, sockets, events, state } = setup();
  const listener = await open();
  // Before any audio a partial is the service reading silence.
  sockets[0].message({ message_type: "partial_transcript", text: "hm" });
  listener.audio(1, pcm(1));
  sockets[0].message({ message_type: "partial_transcript", text: "what is" });
  sockets[0].message({ message_type: "partial_transcript", text: "" });
  sockets[0].message({
    message_type: "partial_transcript",
    text: " what is a heap ",
  });
  state.clock = 1000;
  listener.commit(1);
  state.clock = 1080;
  sockets[0].message({
    message_type: "committed_transcript",
    text: "What is a heap?",
  });
  // A second utterance on the same socket.
  listener.audio(2, pcm(1));
  sockets[0].message({ message_type: "partial_transcript", text: "and" });
  listener.commit(2);
  state.clock = 1200;
  sockets[0].message({ message_type: "committed_transcript", text: "" });
  assert.deepEqual(events, [
    { partial: { utterance: 1, text: "what is" } },
    { partial: { utterance: 1, text: "what is a heap" } },
    { final: { utterance: 1, text: "What is a heap?" } },
    { partial: { utterance: 2, text: "and" } },
    { final: { utterance: 2, text: "" } },
  ]);
  assert.equal(sockets.length, 1);
  const stats = listener.stats();
  assert.deepEqual(
    {
      utterances: stats.utterances,
      finals: stats.finals,
      failed: stats.failed,
    },
    { utterances: 2, finals: 2, failed: 0 },
  );
  assert.equal(stats.finalMs, 100);
});

test("a commit of less than 0.3 s of audio is padded with silence first", async () => {
  // The service closes the session on such a commit.
  const { open, sockets } = setup();
  const listener = await open();
  listener.audio(1, pcm(0.1, 7));
  listener.commit(1);
  const frames = sockets[0].frames();
  assert.deepEqual(frames[0], [0.1, 7, false]);
  assert.deepEqual(frames[2], [0, null, true]);
  const [seconds, byte, commit] = frames[1];
  assert.ok(Math.abs(seconds - 0.3) < 0.001, `padded ${seconds} s`);
  assert.equal(byte, 0);
  assert.equal(commit, false);
  assert.equal(listener.stats().audioSeconds, 0.1);
  assert.equal(listener.stats().paddingSeconds, 0.3);
  // Enough audio needs none.
  listener.audio(2, pcm(0.5));
  listener.commit(2);
  assert.equal(sockets[0].sent.length, 5);
});

test("text the service commits by itself during a long utterance opens that utterance's transcript", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  sockets[0].message({
    message_type: "committed_transcript",
    text: "first half",
  });
  sockets[0].message({ message_type: "partial_transcript", text: "second" });
  listener.audio(1, pcm(1));
  listener.commit(1);
  sockets[0].message({
    message_type: "committed_transcript",
    text: "second half",
  });
  assert.deepEqual(events, [
    { partial: { utterance: 1, text: "first half" } },
    { partial: { utterance: 1, text: "first half second" } },
    { final: { utterance: 1, text: "first half second half" } },
  ]);
});

test("audio for a later utterance commits the one before it", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  listener.audio(1, pcm(1, 1));
  listener.audio(2, pcm(1, 2));
  assert.deepEqual(sockets[0].frames(), [
    [1, 1, false],
    [0, null, true],
    [1, 2, false],
  ]);
  // Audio for an utterance already left behind is not taken.
  assert.equal(listener.audio(1, pcm(1)), false);
  sockets[0].message({ message_type: "committed_transcript", text: "one" });
  listener.commit(2);
  sockets[0].message({ message_type: "committed_transcript", text: "two" });
  assert.deepEqual(events, [
    { final: { utterance: 1, text: "one" } },
    { final: { utterance: 2, text: "two" } },
  ]);
});

test("a socket lost mid-utterance reports each utterance in flight, and the next utterance opens a new socket", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  listener.commit(1);
  listener.audio(2, pcm(1));
  sockets[0].emit("close", { code: 1006 });
  assert.deepEqual(
    events.map((event) => [
      event.error.utterance,
      event.error.code,
      event.error.reason,
    ]),
    [
      [1, "listen-dropped", "socket-closed"],
      [2, "listen-dropped", "socket-closed"],
    ],
  );
  assert.equal(typeof events[0].error.message, "string");
  assert.equal(listener.closed, false);
  // The rest of the lost utterance is not taken, nor is its commit.
  assert.equal(listener.audio(2, pcm(1)), false);
  assert.equal(listener.commit(2), false);
  assert.equal(sockets.length, 1);
  // The next one is kept while a new socket opens, then sent in order.
  events.length = 0;
  assert.equal(listener.audio(3, pcm(0.5, 4)), true);
  assert.equal(listener.audio(3, pcm(0.5, 5)), true);
  assert.equal(listener.commit(3), true);
  await until(() => sockets.length === 2, "the new socket");
  assert.deepEqual(sockets[1].sent, []);
  sockets[1].started();
  assert.deepEqual(sockets[1].frames(), [
    [0.5, 4, false],
    [0.5, 5, false],
    [0, null, true],
  ]);
  sockets[1].message({ message_type: "committed_transcript", text: "again" });
  assert.deepEqual(events, [{ final: { utterance: 3, text: "again" } }]);
  assert.deepEqual([listener.stats().sockets, listener.stats().failed], [2, 2]);
});

test("an error the service sends mid-utterance is a lost utterance, reported by type only", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  sockets[0].message({
    message_type: "transcriber_error",
    error: "SERVICE WORDS",
  });
  assert.deepEqual(
    [events[0].error.utterance, events[0].error.code, events[0].error.reason],
    [1, "listen-dropped", "transcriber_error"],
  );
  assert.ok(!JSON.stringify(events).includes("SERVICE WORDS"));
  assert.equal(sockets[0].closed, true);
  assert.equal(listener.closed, false);
});

test("a socket lost while nobody is speaking reports nothing and is reopened by the next utterance", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  sockets[0].message({
    message_type: "insufficient_audio_activity",
    error: "x",
  });
  sockets[0].emit("close", { code: 1000 });
  assert.deepEqual(events, []);
  assert.equal(listener.closed, false);
  listener.audio(1, pcm(1));
  await until(() => sockets.length === 2, "the new socket");
  sockets[1].started();
  assert.equal(sockets[1].sent.length, 1);
});

test("a transcript that does not arrive after a commit is a lost utterance", async () => {
  const { open, sockets, events, timers } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  listener.commit(1);
  assert.equal(timers.fire(LISTEN_DEFAULTS.finalMs), 1);
  assert.deepEqual(
    [events[0].error.utterance, events[0].error.code, events[0].error.reason],
    [1, "listen-dropped", "final-timeout"],
  );
  assert.equal(sockets[0].closed, true);
  // A transcript that arrives in time stops the wait.
  listener.audio(2, pcm(1));
  await until(() => sockets.length === 2, "the new socket");
  sockets[1].started();
  listener.commit(2);
  sockets[1].message({ message_type: "committed_transcript", text: "ok" });
  assert.equal(timers.fire(LISTEN_DEFAULTS.finalMs), 0);
});

test("silence keeps a quiet socket open and is counted apart from the learner's audio", async () => {
  const { open, sockets, timers, events } = setup();
  const listener = await open();
  // Armed as soon as the session starts: the service closes after 15 s.
  assert.ok(LISTEN_DEFAULTS.keepAliveMs < 15_000);
  assert.equal(timers.fire(LISTEN_DEFAULTS.keepAliveMs), 1);
  assert.equal(timers.fire(LISTEN_DEFAULTS.keepAliveMs), 1);
  assert.deepEqual(sockets[0].frames(), [
    [0.1, 0, false],
    [0.1, 0, false],
  ]);
  assert.deepEqual(
    [listener.stats().audioSeconds, listener.stats().paddingSeconds],
    [0, 0.2],
  );
  // The service's reading of that silence is not the learner's.
  sockets[0].message({ message_type: "committed_transcript", text: "" });
  sockets[0].message({ message_type: "partial_transcript", text: "uh" });
  assert.deepEqual(events, []);
  // Sending audio restarts the wait: one timer, not two.
  listener.audio(1, pcm(1));
  assert.equal(
    [...timers.timers].filter((t) => t.ms === LISTEN_DEFAULTS.keepAliveMs)
      .length,
    1,
  );
});

test("after three reopenings in a row fail, the listener closes itself", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  sockets[0].emit("close", { code: 1006 });
  for (let n = 1; n <= 3; n++) {
    assert.equal(listener.closed, false);
    listener.audio(n, pcm(1));
    await until(() => sockets.length === n + 1, "the new socket");
    sockets[n].emit("error", {});
  }
  assert.equal(listener.closed, true);
  assert.deepEqual(
    events.map((event) => Object.keys(event)[0]),
    ["error", "error", "error", "closed"],
  );
  assert.deepEqual(events[2].error.code, "listen-failed");
  assert.deepEqual(events[3], {
    closed: { code: "listen-failed", reason: "socket-error" },
  });
  assert.equal(listener.audio(4, pcm(1)), false);
  assert.equal(sockets.length, 4);
});

test("a refusal on a reopening closes the listener at once", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  sockets[0].emit("close", { code: 1006 });
  listener.audio(1, pcm(1));
  await until(() => sockets.length === 2, "the new socket");
  sockets[1].message({ message_type: "quota_exceeded", error: "x" });
  assert.equal(listener.closed, true);
  assert.deepEqual(events, [
    {
      error: {
        utterance: 1,
        code: "listen-quota",
        reason: "quota_exceeded",
        message: events[0].error.message,
      },
    },
    { closed: { code: "listen-quota", reason: "quota_exceeded" } },
  ]);
});

test("more audio than the reopening queue holds gives the utterance up", async () => {
  const { open, sockets, events } = setup({
    options: { queueBytes: SECOND * 2 },
  });
  const listener = await open();
  sockets[0].emit("close", { code: 1006 });
  assert.equal(listener.audio(1, pcm(1)), true);
  assert.equal(listener.audio(1, pcm(1)), true);
  assert.equal(listener.audio(1, pcm(1)), false);
  assert.deepEqual(
    [events[0].error.utterance, events[0].error.code, events[0].error.reason],
    [1, "listen-failed", "queue-full"],
  );
});

test("fail reports what is in flight and the utterance named, and drops the socket", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  listener.fail("listen-gap", 2);
  assert.deepEqual(
    events.map((event) => [event.error.utterance, event.error.code]),
    [
      [1, "listen-gap"],
      [2, "listen-gap"],
    ],
  );
  assert.equal(sockets[0].closed, true);
  assert.equal(listener.audio(2, pcm(1)), false);
  assert.equal(listener.audio(3, pcm(1)), true);
});

test("close closes the socket, reports nothing and stops every timer", async () => {
  const { open, sockets, events, timers } = setup();
  const listener = await open();
  listener.audio(1, pcm(1));
  listener.commit(1);
  listener.audio(2, pcm(1));
  listener.close();
  assert.equal(sockets[0].closed, true);
  assert.equal(listener.closed, true);
  assert.equal(timers.timers.size, 0);
  // What the socket says afterwards is not read.
  sockets[0].message({ message_type: "committed_transcript", text: "late" });
  sockets[0].emit("close", { code: 1000 });
  assert.deepEqual(events, []);
  assert.equal(listener.audio(3, pcm(1)), false);
  assert.equal(listener.commit(2), false);
});

test("a send that throws is a lost utterance, not a crash", async () => {
  const { open, sockets, events } = setup();
  const listener = await open();
  sockets[0].failSend = true;
  assert.equal(listener.audio(1, pcm(1)), false);
  assert.deepEqual(
    [events[0].error.utterance, events[0].error.code, events[0].error.reason],
    [1, "listen-dropped", "socket-error"],
  );
});

test("stats hold counts and times, never text", async () => {
  const { open, sockets } = setup();
  const listener = await open();
  listener.audio(1, pcm(2));
  sockets[0].message({
    message_type: "partial_transcript",
    text: "SECRET WORDS",
  });
  listener.commit(1);
  sockets[0].message({
    message_type: "committed_transcript",
    text: "SECRET WORDS",
  });
  const stats = listener.stats();
  assert.deepEqual(Object.keys(stats).sort(), [
    "audioSeconds",
    "connectMs",
    "failed",
    "finalMs",
    "finals",
    "paddingSeconds",
    "sockets",
    "utterances",
  ]);
  for (const value of Object.values(stats))
    assert.ok(value === null || typeof value === "number");
  assert.equal(stats.audioSeconds, 2);
});

// ---- whole-session keep-alive, keyterms ---------------------------------

import {
  KEYTERM_LIMITS,
  buildKeyterms,
} from "../scripts/lib/eleven-listen.mjs";

test("a socket is fed audio or silence at least every few seconds for a whole session", async () => {
  const { open, sockets, timers } = setup();
  const listener = await open();
  assert.ok(LISTEN_DEFAULTS.keepAliveMs <= 5_000);
  // Ten quiet minutes: a silence frame every keep-alive interval.
  const beats = (10 * 60_000) / LISTEN_DEFAULTS.keepAliveMs;
  for (let i = 0; i < beats; i++)
    assert.equal(timers.fire(LISTEN_DEFAULTS.keepAliveMs), 1, `beat ${i}`);
  assert.equal(sockets[0].sent.length, beats);
  // Audio in the middle restarts the wait; silence resumes after it.
  listener.audio(1, pcm(1));
  assert.equal(timers.fire(LISTEN_DEFAULTS.keepAliveMs), 1);
  assert.equal(sockets[0].sent.length, beats + 2);
});

test("buildKeyterms respects 100 terms, 1,000 characters and dedupes", () => {
  const many = Array.from({ length: 300 }, (_, i) => `term${i}`);
  assert.equal(buildKeyterms({ terms: many }).length, 50);
  assert.equal(buildKeyterms({ terms: many, max: 500 }).length, 100);
  const long = Array.from({ length: 100 }, (_, i) => `${"x".repeat(40)}${i}`);
  const kept = buildKeyterms({ terms: long, max: 100 });
  assert.ok(kept.join("").length <= KEYTERM_LIMITS.maxChars);
  assert.ok(kept.length < 100 && kept.length > 0);
  assert.deepEqual(
    buildKeyterms({
      title: "Using get_item",
      text: "Call get_item then HashMap and dict.items. get_item again.",
      terms: ["Big O", "big o"],
    }),
    ["Big O", "get_item", "HashMap", "dict.items"],
  );
  assert.deepEqual(buildKeyterms({ terms: [42, "", "a b c d e f"] }), []);
});

test("updateKeyterms is sent when open and again on a reopened socket", async () => {
  const { open, sockets } = setup();
  const listener = await open();
  assert.deepEqual(listener.updateKeyterms(["asyncio", "GIL"]), [
    "asyncio",
    "GIL",
  ]);
  assert.deepEqual(sockets[0].sent[0], {
    message_type: "update_keyterms",
    keyterms: ["asyncio", "GIL"],
  });
  sockets[0].emit("close", { code: 1006 });
  listener.audio(1, pcm(1));
  await until(() => sockets.length === 2, "the new socket");
  sockets[1].started();
  assert.equal(sockets[1].sent[0].message_type, "update_keyterms");
});
