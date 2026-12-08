import assert from "node:assert/strict";
import test from "node:test";
import { createMic } from "../src/classroom-mic";

function rig() {
  const stopped: string[] = [];
  const constraints: unknown[] = [];
  let process: ((e: { inputBuffer: AudioBuffer }) => void) | null = null;
  let closed = 0;
  const events: string[] = [];
  const blobs: Blob[] = [];
  const node = {
    set onaudioprocess(fn: typeof process) {
      process = fn;
    },
    get onaudioprocess() {
      return process;
    },
    connect() {},
    disconnect() {},
  };
  const ctx = {
    sampleRate: 8000,
    state: "running",
    destination: {},
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createScriptProcessor: () => node,
    close: async () => {
      closed++;
    },
  };
  const stream = {
    getTracks: () => [
      { stop: () => stopped.push("a") },
      { stop: () => stopped.push("b") },
    ],
  };
  const mic = createMic(
    {
      onSpeechStart: () => events.push("start"),
      onUtterance: (b) => {
        events.push("utterance");
        blobs.push(b);
      },
      onShort: () => events.push("short"),
      onMutedSpeech: () => events.push("muted"),
    },
    {
      getUserMedia: async (c) => {
        constraints.push(c);
        return stream as unknown as MediaStream;
      },
      createContext: () => ctx as unknown as AudioContext,
    },
  );
  const feed = (amp: number, ms: number) => {
    const data = new Float32Array((8000 * ms) / 1000).fill(amp);
    for (let i = 0; i < data.length; i += 4096)
      process?.({
        inputBuffer: {
          getChannelData: () => data.slice(i, i + 4096),
        } as unknown as AudioBuffer,
      });
  };
  return {
    mic,
    events,
    blobs,
    stopped,
    constraints,
    feed,
    closed: () => closed,
  };
}

test("it asks for echo cancellation, noise suppression and gain control", async () => {
  const r = rig();
  await r.mic.start();
  assert.deepEqual(r.constraints, [
    {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    },
  ]);
  assert.equal(r.mic.active(), true);
});

test("speech becomes one WAV utterance", async () => {
  const r = rig();
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 1000);
  r.feed(0.0003, 1500);
  assert.deepEqual(r.events, ["start", "utterance"]);
  assert.equal(r.blobs[0].type, "audio/wav");
  assert.ok(r.blobs[0].size > 44);
});

test("stop releases every track and the audio context", async () => {
  const r = rig();
  await r.mic.start();
  r.mic.stop();
  assert.deepEqual(r.stopped.sort(), ["a", "b"]);
  assert.equal(r.closed(), 1);
  assert.equal(r.mic.active(), false);
});

test("muting releases the microphone, and unmuting takes it again", async () => {
  const r = rig();
  await r.mic.start();
  await r.mic.setMuted(true);
  assert.equal(r.mic.active(), false);
  assert.equal(r.stopped.length, 2);
  await r.mic.setMuted(false);
  assert.equal(r.mic.active(), true);
  assert.equal(r.constraints.length, 2);
});

test("with monitoring, muted speech is only reported and never turned into audio", async () => {
  const events: string[] = [];
  let process: ((e: { inputBuffer: AudioBuffer }) => void) | null = null;
  const node = {
    set onaudioprocess(fn: typeof process) {
      process = fn;
    },
    get onaudioprocess() {
      return process;
    },
    connect() {},
    disconnect() {},
  };
  const mic = createMic(
    {
      onSpeechStart: () => events.push("start"),
      onUtterance: () => events.push("utterance"),
      onShort: () => events.push("short"),
      onMutedSpeech: () => events.push("muted"),
    },
    {
      monitorWhileMuted: true,
      getUserMedia: async () =>
        ({ getTracks: () => [{ stop() {} }] }) as unknown as MediaStream,
      createContext: () =>
        ({
          sampleRate: 8000,
          state: "running",
          destination: {},
          createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
          createScriptProcessor: () => node,
          close: async () => {},
        }) as unknown as AudioContext,
    },
  );
  await mic.start();
  await mic.setMuted(true);
  assert.equal(mic.active(), true);
  const send = (amp: number, ms: number) => {
    const data = new Float32Array((8000 * ms) / 1000).fill(amp);
    process?.({
      inputBuffer: { getChannelData: () => data } as unknown as AudioBuffer,
    });
  };
  send(0.0003, 700);
  send(0.3, 1000);
  send(0.0003, 1500);
  assert.deepEqual(events, ["muted"]);
});

test("a refused microphone rejects start and keeps nothing", async () => {
  const mic = createMic(
    {
      onSpeechStart() {},
      onUtterance() {},
      onShort() {},
      onMutedSpeech() {},
    },
    {
      getUserMedia: async () => {
        throw new DOMException("denied", "NotAllowedError");
      },
    },
  );
  await assert.rejects(mic.start());
  assert.equal(mic.active(), false);
});

test("a stop while the browser is still asking drops the stream that arrives", async () => {
  const stopped: string[] = [];
  let give!: (s: MediaStream) => void;
  const mic = createMic(
    {
      onSpeechStart() {},
      onUtterance() {},
      onShort() {},
      onMutedSpeech() {},
    },
    {
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          give = resolve;
        }),
    },
  );
  const started = mic.start();
  mic.stop();
  give({
    getTracks: () => [{ stop: () => stopped.push("x") }],
  } as unknown as MediaStream);
  await assert.rejects(started);
  assert.deepEqual(stopped, ["x"]);
});

test("start after a mute listens again: the old mute does not carry over", async () => {
  const r = rig();
  await r.mic.start();
  await r.mic.setMuted(true);
  // The view only calls start() to unmute.
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 1000);
  r.feed(0.0003, 1500);
  assert.deepEqual(r.events, ["start", "utterance"]);
});
