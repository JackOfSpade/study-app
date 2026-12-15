import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  LISTEN_FINAL_WAIT_MS,
  LISTEN_RETRY_MS,
  LISTEN_WIRE,
  createLiveListen,
  fetchListenTransport,
} from "../src/live-listen";
import type {
  ListenCloseTarget,
  ListenTransport,
  ListenWireEvent,
} from "../src/live-listen";

/** Lets every promise callback queued so far run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const pcm = (marker: number, length = 4) => new Int16Array(length).fill(marker);
const wav = (name: string) => new Blob([name], { type: "audio/wav" });

interface Gate {
  resolve(): void;
  reject(): void;
}

/**
 * A listener on a stand-in bridge and a clock the test moves. `sent` is
 * every request in the order it reached the bridge; with `holdAudio` an
 * audio post stays in flight until the test lets it go.
 */
function rig(options: { holdAudio?: boolean; hidden?: () => boolean } = {}) {
  const sent: string[] = [];
  /** How many audio posts each commit or discard said its utterance had. */
  const pieces: number[] = [];
  const finals: string[] = [];
  const partials: string[] = [];
  const errors: string[] = [];
  const audioGates: Gate[] = [];
  const batches: {
    blob: Blob;
    signal?: AbortSignal;
    resolve(text: string): void;
    reject(): void;
  }[] = [];
  let clock = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let sessions = 0;
  const state = {
    openFails: false,
    /** An open that does not answer until the test says so. */
    openGate: undefined as Promise<void> | undefined,
    audioFails: false,
    commitFails: false,
    emit: (_event: ListenWireEvent) => {},
    endStream: () => {},
    breakStream: () => {},
  };
  const transport: ListenTransport = {
    async open(request) {
      sent.push(`open ${request.requestId} ${request.classId}`);
      if (state.openGate) await state.openGate;
      if (state.openFails) throw new Error("refused");
      return { sessionId: `s${++sessions}` };
    },
    events(sessionId, onEvent, signal) {
      sent.push(`events ${sessionId}`);
      return new Promise<void>((resolve, reject) => {
        state.emit = (event) => {
          if (!signal.aborted) onEvent(event);
        };
        state.endStream = resolve;
        state.breakStream = () => reject(new Error("cut"));
      });
    },
    async audio(sessionId, utterance, seq, samples) {
      sent.push(`audio ${sessionId} u${utterance} #${seq} ${samples[0]}`);
      if (options.holdAudio)
        await new Promise<void>((resolve, reject) =>
          audioGates.push({ resolve, reject: () => reject(new Error("x")) }),
        );
      if (state.audioFails) throw new Error("audio");
    },
    async commit(sessionId, utterance, count) {
      pieces.push(count);
      sent.push(`commit ${sessionId} u${utterance}`);
      if (state.commitFails) throw new Error("commit");
    },
    async discard(sessionId, utterance, count) {
      pieces.push(count);
      sent.push(`discard ${sessionId} u${utterance}`);
    },
    async close(target: ListenCloseTarget) {
      sent.push(
        "sessionId" in target
          ? `close ${target.sessionId}`
          : `close request ${target.requestId}`,
      );
    },
  };
  const listen = createLiveListen({
    classId: "class-1",
    requestId: "req-1",
    transport,
    transcribe: (blob, signal) =>
      new Promise<string>((resolve, reject) => {
        sent.push("batch");
        batches.push({
          blob,
          signal,
          resolve,
          reject: () => reject(new Error("batch")),
        });
      }),
    now: () => clock,
    timers: {
      set(fn, ms) {
        const id = nextTimer++;
        timers.set(id, { at: clock + ms, fn });
        return id;
      },
      clear: (id) => void timers.delete(id),
    },
    hidden: options.hidden ?? (() => false),
  });
  listen.onFinal = (text, info) =>
    finals.push(`${info.utterance} ${info.via} ${text}`);
  listen.onPartial = (text, info) => partials.push(`${info.utterance} ${text}`);
  listen.onError = (error) => errors.push(error.code);
  /** Moves the clock and runs the timers that came due, oldest first. */
  const advance = (ms: number) => {
    const until = clock + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= until)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = due[1].at;
      due[1].fn();
    }
    clock = until;
  };
  /** One whole utterance: begin, `pieces` of audio, end. */
  const speak = (name: string, pieces = 2) => {
    listen.beginUtterance();
    for (let i = 0; i < pieces; i++) listen.pushAudio(pcm(i + 1));
    listen.endUtterance(wav(name));
  };
  return {
    listen,
    sent,
    pieces,
    finals,
    partials,
    errors,
    audioGates,
    batches,
    state,
    advance,
    speak,
    timerCount: () => timers.size,
  };
}

test("open asks the bridge for a session and listens to its events", async () => {
  const r = rig();
  assert.equal(r.listen.state(), "closed");
  const opened = r.listen.open();
  assert.equal(r.listen.state(), "opening");
  await opened;
  assert.equal(r.listen.state(), "open");
  assert.deepEqual(r.sent, ["open req-1.1 class-1", "events s1"]);
  // A second open while open asks for nothing.
  await r.listen.open();
  assert.equal(r.sent.length, 2);
});

test("the pre-roll goes first, pieces arrive in order one at a time, and the commit follows the last", async () => {
  const r = rig({ holdAudio: true });
  await r.listen.open();
  r.sent.length = 0;
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(100));
  r.listen.pushAudio(pcm(200));
  r.listen.pushAudio(pcm(300));
  r.listen.endUtterance(wav("one"));
  await settle();
  // Only the first piece is in flight; nothing overtakes it.
  assert.deepEqual(r.sent, ["audio s1 u1 #0 100"]);
  r.audioGates[0].resolve();
  await settle();
  assert.deepEqual(r.sent, ["audio s1 u1 #0 100", "audio s1 u1 #1 200"]);
  r.audioGates[1].resolve();
  await settle();
  assert.equal(r.sent.at(-1), "audio s1 u1 #2 300");
  assert.equal(r.sent.includes("commit s1 u1"), false);
  r.audioGates[2].resolve();
  await settle();
  assert.deepEqual(r.sent.slice(3), ["commit s1 u1"]);
  // The commit says how many audio posts the utterance had.
  assert.deepEqual(r.pieces, [3]);
  r.state.emit({ type: "final", text: " hello there ", utterance: 1 });
  assert.deepEqual(r.finals, ["1 stream hello there"]);
  // The stream answered: no batch call, and no timer left behind.
  assert.equal(r.batches.length, 0);
  assert.equal(r.timerCount(), 0);
  r.advance(LISTEN_FINAL_WAIT_MS * 2);
  assert.deepEqual(r.finals, ["1 stream hello there"]);
});

test("nothing is sent between utterances", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.listen.pushAudio(pcm(1));
  r.listen.cancelUtterance();
  await settle();
  assert.deepEqual(r.sent, []);
  assert.deepEqual(r.finals, []);
});

test("an utterance that ends with none begun is recognised through batch, exactly once", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  // The listener was closed and opened again in the middle of it: the new
  // stream never saw it begin, but the whole recording is handed over.
  const whole = wav("lost-stream");
  r.listen.endUtterance(whole);
  await settle();
  assert.deepEqual(r.sent, ["batch"]);
  assert.equal(r.batches[0].blob, whole);
  r.batches[0].resolve(" what the learner said ");
  await settle();
  assert.deepEqual(r.finals, ["1 batch what the learner said"]);
  // Nothing more comes of it: no second call, no second final.
  r.advance(LISTEN_FINAL_WAIT_MS * 3);
  await settle();
  assert.equal(r.batches.length, 1);
  assert.deepEqual(r.finals, ["1 batch what the learner said"]);
  // The next utterance is numbered after it and streamed as usual.
  r.speak("next", 1);
  await settle();
  r.state.emit({ type: "final", text: "streamed", utterance: 2 });
  assert.deepEqual(r.finals.at(-1), "2 stream streamed");
});

test("an utterance handed over after a close and open still gets its final in order", async () => {
  const r = rig();
  await r.listen.open();
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  r.listen.close();
  await r.listen.open();
  r.sent.length = 0;
  r.listen.endUtterance(wav("whole"));
  await settle();
  assert.deepEqual(r.sent, ["batch"]);
  r.batches[0].resolve("whole words");
  await settle();
  assert.equal(r.finals.length, 1);
  assert.match(r.finals[0], / batch whole words$/);
});

test("partial text is passed on for the utterance being spoken only", async () => {
  const r = rig();
  await r.listen.open();
  r.state.emit({ type: "partial", text: "too early" });
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  r.state.emit({ type: "partial", text: "so the" });
  r.state.emit({ type: "partial", text: "so the answer", utterance: 1 });
  r.state.emit({ type: "partial", text: "someone else's", utterance: 7 });
  r.listen.endUtterance(wav("one"));
  r.state.emit({ type: "partial", text: "after the end" });
  assert.deepEqual(r.partials, ["1 so the", "1 so the answer"]);
});

test("a short sound cancels its stream: the bridge is told to discard, and its final is ignored", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  r.listen.cancelUtterance();
  // Nothing of the cancelled sound follows.
  r.listen.pushAudio(pcm(2));
  await settle();
  assert.deepEqual(r.sent, ["audio s1 u1 #0 1", "discard s1 u1"]);
  r.state.emit({ type: "final", text: "cough", utterance: 1 });
  r.advance(LISTEN_FINAL_WAIT_MS * 2);
  await settle();
  assert.deepEqual(r.finals, []);
  assert.equal(r.batches.length, 0);
  // The next utterance is streamed as number 2.
  r.speak("two", 1);
  await settle();
  r.state.emit({ type: "final", text: "real words", utterance: 2 });
  assert.deepEqual(r.finals, ["2 stream real words"]);
});

test("a short sound that sent nothing asks the bridge for nothing", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.listen.beginUtterance();
  r.listen.cancelUtterance();
  await settle();
  assert.deepEqual(r.sent, []);
});

test("when the session cannot open, the whole recording goes to the batch call", async () => {
  const r = rig();
  r.state.openFails = true;
  await r.listen.open();
  assert.equal(r.listen.state(), "fallback");
  assert.deepEqual(r.errors, ["LISTEN_OPEN_FAILED"]);
  r.sent.length = 0;
  const whole = wav("one");
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  r.listen.endUtterance(whole);
  await settle();
  assert.deepEqual(r.sent, ["batch"]);
  assert.equal(r.batches[0].blob, whole);
  r.batches[0].resolve(" from the batch ");
  await settle();
  assert.deepEqual(r.finals, ["1 batch from the batch"]);
});

test("after a failure the session is tried again at most once a minute", async () => {
  const r = rig();
  r.state.openFails = true;
  await r.listen.open();
  const opens = () => r.sent.filter((s) => s.startsWith("open")).length;
  assert.equal(opens(), 1);
  // Within the minute: an unmute and new utterances do not try again.
  r.advance(LISTEN_RETRY_MS - 1);
  await r.listen.open();
  r.speak("one");
  await settle();
  assert.equal(opens(), 1);
  assert.equal(r.listen.state(), "fallback");
  // The minute is over: the next utterance tries once, and is itself served
  // by the batch call. The failed retry starts another minute.
  r.advance(1);
  r.speak("two");
  await settle();
  assert.equal(opens(), 2);
  r.speak("three");
  await settle();
  assert.equal(opens(), 2);
  assert.equal(r.batches.length, 3);
  // A retry that works: later utterances are streamed.
  r.state.openFails = false;
  r.advance(LISTEN_RETRY_MS);
  r.speak("four");
  await settle();
  assert.equal(opens(), 3);
  assert.equal(r.listen.state(), "open");
  assert.equal(r.batches.length, 4);
  r.speak("five", 1);
  await settle();
  assert.equal(r.sent.at(-1), "commit s1 u5");
  assert.equal(r.batches.length, 4);
});

test("an error in the middle of an utterance: batch takes over and there is exactly one final", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  await settle();
  r.state.emit({ type: "error", code: "ELEVEN_SOCKET_LOST" });
  assert.equal(r.listen.state(), "fallback");
  assert.deepEqual(r.errors, ["ELEVEN_SOCKET_LOST"]);
  // The bridge is told to let the session go; no more audio is posted.
  r.listen.pushAudio(pcm(2));
  const whole = wav("one");
  r.listen.endUtterance(whole);
  await settle();
  assert.deepEqual(r.sent, ["audio s1 u1 #0 1", "close s1", "batch"]);
  assert.equal(r.batches[0].blob, whole);
  // A final from the dead stream is not taken.
  r.state.emit({ type: "final", text: "late stream", utterance: 1 });
  assert.deepEqual(r.finals, []);
  r.batches[0].resolve("batch words");
  await settle();
  r.advance(LISTEN_FINAL_WAIT_MS * 2);
  assert.deepEqual(r.finals, ["1 batch batch words"]);
});

test("an error that names an utterance sends only that one to batch; the session goes on", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  await settle();
  r.state.emit({ type: "error", code: "listen-dropped", utterance: 1 });
  assert.equal(r.listen.state(), "open");
  assert.deepEqual(r.errors, ["listen-dropped"]);
  assert.equal(r.batches.length, 1);
  // The same while it is still being spoken: no more of it is posted, and
  // its recording goes to batch when it ends.
  r.sent.length = 0;
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  await settle();
  r.state.emit({ type: "error", code: "listen-dropped", utterance: 2 });
  r.listen.pushAudio(pcm(2));
  r.listen.endUtterance(wav("two"));
  await settle();
  assert.deepEqual(r.sent, ["audio s1 u2 #0 1", "batch"]);
  r.batches[0].resolve("first");
  r.batches[1].resolve("second");
  await settle();
  assert.deepEqual(r.finals, ["1 batch first", "2 batch second"]);
  // The third is streamed as usual.
  r.speak("three", 1);
  await settle();
  r.state.emit({ type: "final", text: "third", utterance: 3 });
  assert.deepEqual(r.finals.at(-1), "3 stream third");
  r.advance(LISTEN_FINAL_WAIT_MS * 2);
  assert.equal(r.batches.length, 2);
});

test("a stream that breaks after the commit sends the waiting utterance to batch once", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  await settle();
  r.state.breakStream();
  await settle();
  assert.deepEqual(r.errors, ["LISTEN_STREAM_FAILED"]);
  assert.equal(r.batches.length, 1);
  // The wait running out afterwards does not start a second batch call.
  r.advance(LISTEN_FINAL_WAIT_MS);
  await settle();
  assert.equal(r.batches.length, 1);
  r.batches[0].resolve("words");
  await settle();
  assert.deepEqual(r.finals, ["1 batch words"]);
});

test("a failed audio post or commit ends the session and falls back", async () => {
  const audio = rig();
  await audio.listen.open();
  audio.state.audioFails = true;
  audio.speak("one", 3);
  await settle();
  assert.deepEqual(audio.errors, ["LISTEN_AUDIO_FAILED"]);
  // The pieces queued behind the failed one were not sent.
  assert.equal(audio.sent.filter((s) => s.startsWith("audio")).length, 1);
  assert.equal(audio.sent.includes("commit s1 u1"), false);
  assert.equal(audio.batches.length, 1);

  const commit = rig();
  await commit.listen.open();
  commit.state.commitFails = true;
  commit.speak("one");
  await settle();
  assert.deepEqual(commit.errors, ["LISTEN_COMMIT_FAILED"]);
  assert.equal(commit.batches.length, 1);
});

test("events taken over by another request end this listener's session without closing it on the bridge", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.state.emit({ type: "closed", code: "moved" });
  assert.equal(r.listen.state(), "fallback");
  assert.deepEqual(r.errors, ["LISTEN_STREAM_MOVED"]);
  await settle();
  // The session belongs to whoever reads it now.
  assert.deepEqual(r.sent, []);
  r.speak("one");
  assert.deepEqual(r.sent, ["batch"]);
});

test("the stream ending on its own (closed by the bridge) is a failure too", async () => {
  const r = rig();
  await r.listen.open();
  r.state.emit({ type: "closed" });
  assert.equal(r.listen.state(), "fallback");
  assert.deepEqual(r.errors, ["LISTEN_STREAM_CLOSED"]);
  const ended = rig();
  await ended.listen.open();
  ended.state.endStream();
  await settle();
  assert.deepEqual(ended.errors, ["LISTEN_STREAM_ENDED"]);
});

test("a final that does not come within the wait falls back to batch; the late final is ignored", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  await settle();
  r.advance(LISTEN_FINAL_WAIT_MS - 1);
  assert.equal(r.batches.length, 0);
  r.advance(1);
  assert.equal(r.batches.length, 1);
  // One slow final does not give the session up.
  assert.equal(r.listen.state(), "open");
  r.batches[0].resolve("batch words");
  await settle();
  r.state.emit({ type: "final", text: "stream words", utterance: 1 });
  assert.deepEqual(r.finals, ["1 batch batch words"]);
});

test("after the wait, whichever answers first wins and the other is dropped", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  await settle();
  r.advance(LISTEN_FINAL_WAIT_MS);
  assert.equal(r.batches.length, 1);
  r.state.emit({ type: "final", text: "stream words", utterance: 1 });
  r.batches[0].resolve("batch words");
  await settle();
  assert.deepEqual(r.finals, ["1 stream stream words"]);
});

test("two finals in a row that do not come give the session up", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  await settle();
  r.advance(LISTEN_FINAL_WAIT_MS);
  assert.equal(r.listen.state(), "open");
  r.speak("two");
  await settle();
  r.advance(LISTEN_FINAL_WAIT_MS);
  assert.equal(r.listen.state(), "fallback");
  assert.deepEqual(r.errors, ["LISTEN_FINAL_TIMEOUT"]);
  assert.equal(r.sent.includes("close s1"), true);
  assert.equal(r.batches.length, 2);
});

test("a batch call that fails still gives the utterance its one final, empty", async () => {
  const r = rig();
  r.state.openFails = true;
  await r.listen.open();
  r.speak("one");
  await settle();
  r.batches[0].reject();
  await settle();
  assert.deepEqual(r.finals, ["1 batch "]);
  assert.deepEqual(r.errors, ["LISTEN_OPEN_FAILED", "LISTEN_BATCH_FAILED"]);
});

test("finals come in the order spoken even when a later one is ready first", async () => {
  const r = rig();
  r.state.openFails = true;
  await r.listen.open();
  r.speak("one");
  r.speak("two");
  await settle();
  r.batches[1].resolve("second");
  await settle();
  assert.deepEqual(r.finals, []);
  r.batches[0].resolve("first");
  await settle();
  assert.deepEqual(r.finals, ["1 batch first", "2 batch second"]);
});

test("an utterance the mic gave no pieces for goes to batch even with a session open", async () => {
  const r = rig();
  await r.listen.open();
  r.sent.length = 0;
  r.speak("one", 0);
  await settle();
  assert.deepEqual(r.sent, ["batch"]);
});

test("mute closes the session, drops what was in flight and sends nothing afterwards", async () => {
  const r = rig();
  await r.listen.open();
  r.speak("one");
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(9));
  await settle();
  r.sent.length = 0;
  r.listen.close();
  assert.equal(r.listen.state(), "closed");
  assert.deepEqual(r.sent, ["close s1"]);
  assert.equal(r.timerCount(), 0);
  // Muted: nothing the mic or the bridge does reaches anyone.
  r.listen.pushAudio(pcm(10));
  r.listen.endUtterance(wav("two"));
  r.speak("three");
  r.state.emit({ type: "final", text: "late", utterance: 1 });
  r.advance(LISTEN_FINAL_WAIT_MS * 2);
  await settle();
  assert.deepEqual(r.sent, ["close s1"]);
  assert.deepEqual(r.finals, []);
  assert.deepEqual(r.errors, []);
  assert.equal(r.batches.length, 0);
  // A second close asks for nothing.
  r.listen.close();
  assert.deepEqual(r.sent, ["close s1"]);
});

test("mute stops a batch call in flight and drops its answer", async () => {
  const r = rig();
  r.state.openFails = true;
  await r.listen.open();
  r.speak("one");
  await settle();
  r.listen.close();
  assert.equal(r.batches[0].signal?.aborted, true);
  r.batches[0].resolve("too late");
  await settle();
  assert.deepEqual(r.finals, []);
});

test("unmuting opens a new session and streams again", async () => {
  const r = rig();
  await r.listen.open();
  r.listen.close();
  r.sent.length = 0;
  await r.listen.open();
  assert.equal(r.listen.state(), "open");
  assert.deepEqual(r.sent, ["open req-1.2 class-1", "events s2"]);
  r.speak("one", 1);
  await settle();
  assert.deepEqual(r.sent.slice(2), ["audio s2 u1 #0 1", "commit s2 u1"]);
  r.state.emit({ type: "final", text: "again", utterance: 1 });
  assert.deepEqual(r.finals, ["1 stream again"]);
});

test("a mute while the session is opening closes it by request, and again by id once it answers", async () => {
  const r = rig();
  let answer!: () => void;
  r.state.openGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const opened = r.listen.open();
  await settle();
  r.listen.close();
  assert.deepEqual(r.sent, ["open req-1.1 class-1", "close request req-1.1"]);
  answer();
  await opened;
  await settle();
  assert.deepEqual(r.sent.slice(2), ["close s1"]);
  assert.equal(r.listen.state(), "closed");
  assert.deepEqual(r.errors, []);
});

test("an utterance begun while the session is still opening is served by batch", async () => {
  const r = rig();
  let answer!: () => void;
  r.state.openGate = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const opened = r.listen.open();
  r.speak("one");
  answer();
  await opened;
  await settle();
  assert.equal(
    r.sent.some((s) => s.startsWith("audio")),
    false,
  );
  assert.equal(r.batches.length, 1);
});

test("while the page is hidden nothing is sent, and the session is closed like a mute", async () => {
  let hidden = false;
  const r = rig({ hidden: () => hidden });
  await r.listen.open();
  r.listen.beginUtterance();
  r.listen.pushAudio(pcm(1));
  await settle();
  r.sent.length = 0;
  hidden = true;
  r.listen.pushAudio(pcm(2));
  assert.equal(r.listen.state(), "closed");
  r.listen.endUtterance(wav("one"));
  r.speak("two");
  await r.listen.open();
  await settle();
  assert.deepEqual(r.sent, ["close s1"]);
  assert.deepEqual(r.finals, []);
  assert.equal(r.batches.length, 0);
  // Shown again: the class opens it again and gets a new session.
  hidden = false;
  await r.listen.open();
  assert.equal(r.listen.state(), "open");
  assert.deepEqual(r.sent.slice(1), ["open req-1.2 class-1", "events s2"]);
});

// --- the routes over fetch ---------------------------------------------------

type Call = { url: string; init: RequestInit };

function fakeFetch(
  t: TestContext,
  answer: (call: Call) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const calls: Call[] = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return answer(call);
  };
  return calls;
}

const ok = (body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
const header = (call: Call) =>
  new Headers(call.init.headers).get("Content-Type");

test("the wire: open, audio, commit and close in the bridge's shapes", async (t) => {
  const calls = fakeFetch(t, (call) =>
    call.url === "/api/listen/open" ? ok({ sessionId: "abc" }) : ok(),
  );
  const transport = fetchListenTransport();
  assert.deepEqual(await transport.open({ requestId: "r", classId: "c" }), {
    sessionId: "abc",
  });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(header(calls[0]), "application/json");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    requestId: "r",
    classId: "c",
  });

  await transport.audio("abc", 3, 2, new Int16Array([1, -2, 256]));
  assert.equal(
    calls[1].url,
    "/api/listen/audio?sessionId=abc&utterance=3&seq=2",
  );
  assert.equal(header(calls[1]), "application/octet-stream");
  // Signed 16-bit little-endian.
  assert.deepEqual(
    [...(calls[1].init.body as Uint8Array)],
    [1, 0, 0xfe, 0xff, 0, 1],
  );

  // The commit says how many audio posts its utterance had.
  await transport.commit("abc", 3, 2);
  assert.equal(calls[2].url, "/api/listen/commit");
  assert.deepEqual(JSON.parse(String(calls[2].init.body)), {
    sessionId: "abc",
    utterance: 3,
    pieces: 2,
  });
  // There is no discard route: a cancelled utterance is committed.
  await transport.discard("abc", 4, 1);
  assert.equal(calls[3].url, "/api/listen/commit");

  await transport.close({ sessionId: "abc" });
  assert.equal(calls[4].url, "/api/listen/close");
  assert.deepEqual(JSON.parse(String(calls[4].init.body)), {
    sessionId: "abc",
  });
  // The close may be sent as the page goes away.
  assert.equal(calls[4].init.keepalive, true);
  await transport.close({ requestId: "r" });
  assert.deepEqual(JSON.parse(String(calls[5].init.body)), { requestId: "r" });
});

test("the wire: a refusal, an unreachable bridge and an unreadable open reply reject with a code", async (t) => {
  let mode = "refuse";
  fakeFetch(t, () => {
    if (mode === "refuse") return new Response("no", { status: 503 });
    if (mode === "down") throw new TypeError("fetch failed");
    return ok({ session: 1 });
  });
  const transport = fetchListenTransport();
  const request = { requestId: "r", classId: "c" };
  await assert.rejects(transport.open(request), { code: "LISTEN_REFUSED" });
  mode = "down";
  await assert.rejects(transport.audio("s", 1, 0, new Int16Array(2)), {
    code: "LISTEN_UNREACHABLE",
  });
  mode = "odd";
  await assert.rejects(transport.open(request), { code: "LISTEN_MALFORMED" });
});

test("the wire: the events stream is read line by line, across chunk borders", async (t) => {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const calls = fakeFetch(t, () => new Response(body));
  const events: ListenWireEvent[] = [];
  const abort = new AbortController();
  const done = fetchListenTransport().events(
    "abc",
    (event) => events.push(event),
    abort.signal,
  );
  await settle();
  assert.equal(calls[0].url, "/api/listen/events");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    sessionId: "abc",
  });
  controller.enqueue(encoder.encode('{"partial":"so th'));
  controller.enqueue(encoder.encode('e","utterance":1}\n\n{"other":1}\n'));
  controller.enqueue(
    encoder.encode('{"final":"so the answer","utterance":1}\n'),
  );
  controller.enqueue(
    encoder.encode('{"error":{"code":"ELEVEN_DOWN","message":"x"}}\n'),
  );
  controller.enqueue(encoder.encode('{"closed":{"code":"idle"}}\n'));
  controller.close();
  await done;
  assert.deepEqual(events, [
    { type: "partial", text: "so the", utterance: 1 },
    { type: "final", text: "so the answer", utterance: 1 },
    { type: "error", code: "ELEVEN_DOWN", utterance: undefined },
    { type: "closed", code: "idle" },
  ]);
});

test("the wire: event lines in the other accepted spellings", () => {
  assert.deepEqual(LISTEN_WIRE.event({ partial: "a" }), {
    type: "partial",
    text: "a",
    utterance: undefined,
  });
  // A final must say which utterance it is for.
  assert.equal(LISTEN_WIRE.event({ final: "a" }), undefined);
  assert.deepEqual(LISTEN_WIRE.event({ error: "it broke", code: "X" }), {
    type: "error",
    code: "X",
    utterance: undefined,
  });
  assert.deepEqual(LISTEN_WIRE.event({ error: "it broke" }), {
    type: "error",
    code: "LISTEN_STREAM_ERROR",
    utterance: undefined,
  });
  // The shapes scripts/lib/eleven-listen.mjs emits.
  assert.deepEqual(
    LISTEN_WIRE.event({ partial: { utterance: 2, text: "so" } }),
    { type: "partial", text: "so", utterance: 2 },
  );
  assert.deepEqual(
    LISTEN_WIRE.event({ final: { utterance: 2, text: "so it is" } }),
    { type: "final", text: "so it is", utterance: 2 },
  );
  assert.deepEqual(
    LISTEN_WIRE.event({
      error: { utterance: 2, code: "listen-dropped", reason: "x" },
    }),
    { type: "error", code: "listen-dropped", utterance: 2 },
  );
  assert.deepEqual(
    LISTEN_WIRE.event({ closed: { code: "listen-closed", reason: "x" } }),
    { type: "closed", code: "listen-closed" },
  );
  assert.deepEqual(LISTEN_WIRE.event({ closed: true }), { type: "closed" });
  assert.equal(LISTEN_WIRE.event({ beat: 1 }), undefined);
});

// ---- turn joining, barge-in, echo, keyterms ------------------------------

import {
  BARGE_DUCK_LEVEL,
  TURN_SILENCE_REASONING_MS,
  TURN_SILENCE_SHORT_MS,
  createBargeIn,
  createTurnJoiner,
  filterEcho,
  looksCutOff,
} from "../src/live-listen";

/** A clock and timers the test moves; timers fire in time order. */
function clockwork() {
  let t = 0;
  let id = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    timers: {
      set(fn: () => void, ms: number) {
        pending.set(++id, { at: t + ms, fn });
        return id;
      },
      clear(n: number) {
        pending.delete(n);
      },
    },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        const next = [...pending.entries()]
          .filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        pending.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = end;
    },
  };
}

test("committed segments join into one turn after the silence threshold", () => {
  const c = clockwork();
  const turns: string[] = [];
  const joiner = createTurnJoiner({
    onTurn: (text) => turns.push(text),
    timers: c.timers,
  });
  assert.equal(joiner.silenceMs(), TURN_SILENCE_SHORT_MS);
  joiner.addSegment("It uses a hash map.");
  c.advance(1_000);
  joiner.speechStarted();
  c.advance(5_000);
  assert.deepEqual(turns, [], "speech in progress never ends the turn");
  joiner.addSegment("So lookups are constant time.");
  c.advance(1_499);
  assert.deepEqual(turns, []);
  c.advance(1);
  assert.deepEqual(turns, [
    "It uses a hash map. So lookups are constant time.",
  ]);
});

test("the controller picks 1.5 s or 3.0 s per check", () => {
  const c = clockwork();
  const turns: string[] = [];
  const joiner = createTurnJoiner({
    onTurn: (text) => turns.push(text),
    timers: c.timers,
  });
  joiner.setSilenceMs(TURN_SILENCE_REASONING_MS);
  assert.equal(joiner.silenceMs(), 3_000);
  joiner.addSegment("Because the list is sorted.");
  c.advance(2_999);
  assert.deepEqual(turns, []);
  c.advance(1);
  assert.deepEqual(turns, ["Because the list is sorted."]);
  // Back to a short answer: a waiting turn is re-timed from now.
  joiner.setSilenceMs(TURN_SILENCE_SHORT_MS);
  joiner.addSegment("Yes.");
  c.advance(1_500);
  assert.deepEqual(turns, ["Because the list is sorted.", "Yes."]);
});

test("a commit that looks cut off is not handed on alone", () => {
  assert.equal(looksCutOff("I would use a"), true);
  assert.equal(looksCutOff("Well, because"), true);
  assert.equal(looksCutOff("It is constant time."), false);
  const c = clockwork();
  const turns: string[] = [];
  const joiner = createTurnJoiner({
    onTurn: (text) => turns.push(text),
    timers: c.timers,
  });
  joiner.addSegment("I would use a");
  c.advance(1_500);
  assert.deepEqual(turns, [], "one more wait for a cut-off segment");
  joiner.addSegment("heap because it is faster.");
  c.advance(1_500);
  assert.deepEqual(turns, ["I would use a heap because it is faster."]);
  joiner.addSegment("and");
  c.advance(3_000);
  assert.deepEqual(turns.length, 2, "the extra wait happens only once");
});

test("echo of the tutor's own words is filtered", () => {
  const tutor = "A dictionary maps keys to values in constant time.";
  assert.equal(filterEcho("maps keys to values", tutor), "");
  assert.equal(filterEcho("Maps keys, to values!", tutor), "");
  assert.equal(filterEcho("wait maps keys to values why", tutor), "wait why");
  assert.equal(filterEcho("no that is wrong", tutor), "no that is wrong");
  assert.equal(
    filterEcho("keys", tutor),
    "",
    "the whole text is in the speech",
  );
  assert.equal(filterEcho("stop", tutor), "stop");
});

function barge(tutorText = "A dictionary maps keys to values.") {
  const c = clockwork();
  const log: string[] = [];
  const b = createBargeIn({
    duck: (level) => log.push(`duck ${level}`),
    restore: () => log.push("restore"),
    stop: () => log.push("stop"),
    tutorText: () => tutorText,
    now: c.now,
    timers: c.timers,
  });
  return { c, log, b };
}

test("barge-in ducks after 300 ms, then stops on 2 confirmed words", () => {
  const { c, log, b } = barge();
  b.speechStart();
  c.advance(299);
  assert.deepEqual(log, []);
  c.advance(1);
  assert.deepEqual(log, [`duck ${BARGE_DUCK_LEVEL}`]);
  assert.equal(BARGE_DUCK_LEVEL, 0.2);
  b.partial("wait");
  assert.deepEqual(log, [`duck 0.2`]);
  b.partial("wait why");
  assert.deepEqual(log, ["duck 0.2", "stop"]);
  assert.equal(b.phase(), "stopped");
});

test("barge-in stops after 0.8 s of speech with no recognised words", () => {
  const { c, log, b } = barge();
  b.speechStart();
  c.advance(799);
  assert.deepEqual(log, ["duck 0.2"]);
  c.advance(1);
  assert.deepEqual(log, ["duck 0.2", "stop"]);
});

test("a cough restores the volume within 1.5 s and never stops the tutor", () => {
  const { c, log, b } = barge();
  b.speechStart();
  c.advance(400);
  b.speechEnd();
  assert.deepEqual(log, ["duck 0.2", "restore"]);
  assert.equal(b.phase(), "idle");
  // Speech that goes quiet unconfirmed is restored by the 1.5 s limit too.
  const second = barge();
  second.b.speechStart();
  second.c.advance(300);
  second.b.partial("hm");
  second.c.advance(1_500);
  assert.deepEqual(
    second.log,
    ["duck 0.2", "stop"],
    "0.8 s of speech confirms",
  );
});

test("echo of the tutor neither ducks nor stops it", () => {
  const { c, log, b } = barge();
  b.speechStart();
  b.partial("a dictionary maps keys");
  c.advance(2_000);
  assert.deepEqual(log, []);
  b.speechEnd();
  assert.equal(b.phase(), "idle");
  // Echo seen after the duck restores it and cannot confirm a stop.
  const late = barge();
  late.b.speechStart();
  late.c.advance(300);
  late.b.partial("maps keys to values");
  assert.deepEqual(late.log, ["duck 0.2", "restore"]);
  late.c.advance(3_000);
  assert.deepEqual(late.log, ["duck 0.2", "restore"]);
});

test("keyterms are posted when the session opens and on a later setKeyterms", async () => {
  const posted: string[][] = [];
  const transport: ListenTransport = {
    open: async () => ({ sessionId: "s1" }),
    events: () => new Promise<void>(() => {}),
    audio: async () => {},
    commit: async () => {},
    discard: async () => {},
    close: async () => {},
    keyterms: async (_id, terms) => {
      posted.push([...terms]);
    },
  };
  const listen = createLiveListen({
    classId: "c",
    requestId: "r",
    transcribe: async () => "",
    transport,
    hidden: () => false,
  });
  listen.setKeyterms?.(["asyncio", " ", "GIL"]);
  await listen.open();
  await settle();
  assert.deepEqual(posted, [["asyncio", "GIL"]]);
  listen.setKeyterms?.(["heapq"]);
  await settle();
  assert.deepEqual(posted, [["asyncio", "GIL"], ["heapq"]]);
  listen.close();
  assert.deepEqual(LISTEN_WIRE.keytermsBody("s", ["a"]), {
    sessionId: "s",
    keyterms: ["a"],
  });
});
