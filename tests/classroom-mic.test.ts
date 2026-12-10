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

// --- streaming: live pieces as 16 kHz PCM16 ----------------------------------

/** A mic on a context of the given rate that records what it hands out. */
function streamRig(sampleRate: number, wantChunks = true) {
  let process: ((e: { inputBuffer: AudioBuffer }) => void) | null = null;
  const events: string[] = [];
  const chunks: Int16Array[] = [];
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
  const mic = createMic(
    {
      onSpeechStart: () => events.push("start"),
      onUtterance: (b) => {
        events.push("utterance");
        blobs.push(b);
      },
      onShort: () => events.push("short"),
      onMutedSpeech: () => events.push("muted"),
      ...(wantChunks
        ? {
            onAudioChunk: (pcm: Int16Array) => {
              events.push("chunk");
              chunks.push(pcm);
            },
          }
        : {}),
    },
    {
      getUserMedia: async () =>
        ({ getTracks: () => [{ stop() {} }] }) as unknown as MediaStream,
      createContext: () =>
        ({
          sampleRate,
          state: "running",
          destination: {},
          createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
          createScriptProcessor: () => node,
          close: async () => {},
        }) as unknown as AudioContext,
    },
  );
  const feed = (amp: number, ms: number) => {
    const data = new Float32Array((sampleRate * ms) / 1000).fill(amp);
    for (let i = 0; i < data.length; i += 4096)
      process?.({
        inputBuffer: {
          getChannelData: () => data.slice(i, i + 4096),
        } as unknown as AudioBuffer,
      });
  };
  const total = () => chunks.reduce((n, c) => n + c.length, 0);
  return { mic, events, chunks, blobs, feed, total };
}

test("live pieces are 16 kHz PCM16: pre-roll first, and together they are the whole utterance", async () => {
  const r = streamRig(48_000);
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 1000);
  assert.deepEqual(r.events.slice(0, 2), ["start", "chunk"]);
  // The first piece: 300 ms of pre-roll and the 260 ms onset, at 16 kHz.
  assert.equal(r.chunks[0].length, (16_000 * 560) / 1000);
  assert.ok(Math.abs(r.chunks[0][0]) < 100);
  assert.equal(r.chunks[0][r.chunks[0].length - 1], Math.trunc(0.3 * 0x7fff));
  assert.ok(r.chunks.length > 3);
  // Later pieces are about 100 ms each.
  assert.equal(r.chunks[1].length, 1600);
  r.feed(0.0003, 1500);
  assert.equal(r.events.at(-1), "utterance");
  assert.equal(r.events.at(-2), "chunk");
  assert.equal(r.events.filter((e) => e === "utterance").length, 1);
  // The WAV is a 44-byte header and the same samples, two bytes each.
  assert.equal(r.blobs[0].size, 44 + r.total() * 2);
});

test("at a rate 16 kHz does not divide, no sample is sent twice or dropped beyond one per piece", async () => {
  const r = streamRig(44_100);
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 1000);
  r.feed(0.0003, 1500);
  assert.equal(r.events.at(-1), "utterance");
  const whole = (r.blobs[0].size - 44) / 2;
  assert.ok(r.total() <= whole, `${r.total()} > ${whole}`);
  assert.ok(whole - r.total() <= r.chunks.length + 1);
});

test("a short sound gives pieces, then onShort, then nothing more", async () => {
  const r = streamRig(48_000);
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 300);
  r.feed(0.0003, 1500);
  assert.equal(r.events[0], "start");
  assert.equal(r.events[1], "chunk");
  assert.equal(r.events.at(-1), "short");
  assert.equal(r.events.includes("utterance"), false);
  const n = r.events.length;
  r.feed(0.0003, 500);
  assert.equal(r.events.length, n);
});

test("a mute mid-utterance ends the pieces: nothing more is handed out", async () => {
  const r = streamRig(48_000);
  await r.mic.start();
  r.feed(0.0003, 700);
  r.feed(0.3, 600);
  const n = r.events.length;
  await r.mic.setMuted(true);
  assert.equal(r.mic.active(), false);
  r.feed(0.3, 600);
  r.feed(0.0003, 1500);
  assert.deepEqual(r.events.slice(n), []);
});

test("without onAudioChunk, and below 16 kHz, only the whole utterance is given", async () => {
  const plain = streamRig(48_000, false);
  await plain.mic.start();
  plain.feed(0.0003, 700);
  plain.feed(0.3, 1000);
  plain.feed(0.0003, 1500);
  assert.deepEqual(plain.events, ["start", "utterance"]);
  const slow = streamRig(8000);
  await slow.mic.start();
  slow.feed(0.0003, 700);
  slow.feed(0.3, 1000);
  slow.feed(0.0003, 1500);
  assert.deepEqual(slow.events, ["start", "utterance"]);
});

test("notePartial shortens the end-of-speech wait to 700 ms; without it, it stays 1200 ms", async () => {
  // Fed in 20 ms steps so the end is not rounded up to an audio block.
  const step = (r: ReturnType<typeof streamRig>, amp: number, ms: number) => {
    for (let t = 0; t < ms; t += 20) r.feed(amp, 20);
  };
  const quick = streamRig(48_000);
  await quick.mic.start();
  step(quick, 0.0003, 700);
  step(quick, 0.3, 1000);
  quick.mic.notePartial?.("the answer is four.");
  step(quick, 0.0003, 680);
  assert.equal(quick.events.includes("utterance"), false);
  step(quick, 0.0003, 20);
  assert.equal(quick.events.at(-1), "utterance");

  const full = streamRig(48_000);
  await full.mic.start();
  step(full, 0.0003, 700);
  step(full, 0.3, 1000);
  step(full, 0.0003, 1180);
  assert.equal(full.events.includes("utterance"), false);
  step(full, 0.0003, 20);
  assert.equal(full.events.at(-1), "utterance");
});
