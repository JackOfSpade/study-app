/**
 * The class microphone's brain: finds where the learner speaks in a stream of
 * audio. Pure and DOM-free: it is given sample frames (and a flag for whether
 * the class audio is playing), keeps its own time by counting frames, and
 * reports speech starting and ending. `src/classroom-mic.ts` feeds it from a
 * real microphone; the tests feed it numbers.
 *
 * Audio choice (documented in docs/CLASSROOM.md): the mic is read as raw
 * samples through Web Audio, and each finished utterance is cut from a rolling
 * buffer (so the first word is never lost: ~300 ms of pre-roll is kept) and
 * written as a small mono 16 kHz WAV, which the existing
 * `/api/voice/transcribe` route accepts. No MediaRecorder container is needed,
 * so every cut is a valid, self-contained file.
 */

export interface ListenConfig {
  /** One analysis frame, in milliseconds (~20). */
  frameMs: number;
  /** Speech must stay above the threshold this long before it counts. */
  startMs: number;
  /** The same while the class audio is playing (echo): longer. */
  startEchoMs: number;
  /** Silence this long ends an utterance. */
  endMs: number;
  /** An utterance shorter than this is dropped. */
  minMs: number;
  /** An utterance is cut at this length. */
  maxMs: number;
  /** Audio kept from before the speech was confirmed. */
  preRollMs: number;
  /** Silence kept after the last speech in the cut audio. */
  tailMs: number;
  /** How far above the noise floor speech must be, in dB. */
  marginDb: number;
  /** The extra margin while the class audio is playing, in dB. */
  echoMarginDb: number;
  /** Never trigger below this level, in dB full scale. */
  minDb: number;
  /** Once speaking, a frame counts as silent below threshold minus this. */
  hysteresisDb: number;
  /** Frames at the start that only teach the noise floor. */
  warmupFrames: number;
}

export const LISTEN_DEFAULTS: Readonly<ListenConfig> = {
  frameMs: 20,
  startMs: 250,
  startEchoMs: 400,
  endMs: 1200,
  minMs: 400,
  maxMs: 60_000,
  preRollMs: 300,
  tailMs: 300,
  marginDb: 10,
  echoMarginDb: 6,
  minDb: -50,
  hysteresisDb: 3,
  warmupFrames: 25,
};

export type DetectorEvent =
  | { type: "start"; onsetFrames: number }
  | { type: "end"; speechFrames: number; silentFrames: number; forced: boolean }
  | { type: "short" }
  | { type: "muted-speech" };

/** The level of a frame in dB full scale (0 is the loudest possible). */
export function levelDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
  return 20 * Math.log10(rms + 1e-9);
}

/** Decides from one level per frame where speech starts and ends. */
export function createDetector(overrides: Partial<ListenConfig> = {}) {
  const c: ListenConfig = { ...LISTEN_DEFAULTS, ...overrides };
  const frames = (ms: number) => Math.max(1, Math.round(ms / c.frameMs));
  const endFrames = frames(c.endMs);
  const minFrames = frames(c.minMs);
  const maxFrames = frames(c.maxMs);
  let floor = -60;
  let seen = 0;
  let echo = false;
  let muted = false;
  let state: "idle" | "candidate" | "speaking" = "idle";
  let above = 0;
  let speech = 0;
  let silent = 0;
  let announced = false;
  let speechDbSum = 0;
  let speechDbCount = 0;

  const threshold = () =>
    Math.max(c.minDb, floor + c.marginDb) + (echo ? c.echoMarginDb : 0);

  function reset() {
    state = "idle";
    above = 0;
    speech = 0;
    silent = 0;
    announced = false;
    speechDbSum = 0;
    speechDbCount = 0;
  }

  return {
    setEcho(on: boolean) {
      echo = on;
    },
    /** Muted: speech is still noticed (to show a hint) but never "starts". */
    setMuted(on: boolean) {
      if (on === muted) return;
      muted = on;
      reset();
    },
    reset,
    floor: () => floor,
    threshold,
    speaking: () => state === "speaking",
    /** One frame's level in dB; the event it causes, if any. */
    frame(db: number): DetectorEvent | undefined {
      seen++;
      if (seen <= c.warmupFrames) {
        floor += (db - floor) * (seen === 1 ? 1 : 0.2);
        return undefined;
      }
      const start = frames(echo ? c.startEchoMs : c.startMs);
      const loud = db > threshold();
      if (state === "idle") {
        // The floor follows quiet quickly and loud slowly, so a hum is
        // learned but a voice is not.
        floor += (db - floor) * (db < floor ? 0.2 : 0.01);
        if (loud) {
          state = "candidate";
          above = 1;
        }
        return undefined;
      }
      if (state === "candidate") {
        if (!loud) {
          reset();
          return undefined;
        }
        above++;
        if (above < start) return undefined;
        state = "speaking";
        speech = above;
        silent = 0;
        if (muted) {
          announced = true;
          return { type: "muted-speech" };
        }
        announced = true;
        return { type: "start", onsetFrames: above };
      }
      // Speaking. The floor still creeps toward what is heard, far slower
      // than in idle, so a room that got noisy is eventually learned.
      floor += (db - floor) * 0.0005;
      speechDbSum += db;
      speechDbCount++;
      // The bar is lower than to begin, so a pause between words does not
      // cut the sentence in two.
      const speakingNow = db > threshold() - c.hysteresisDb;
      if (speakingNow) {
        speech += silent + 1;
        silent = 0;
        if (speech >= maxFrames) {
          const forced = muted ? undefined : speech;
          // A minute without a pause is a steady noise, not a sentence: the
          // room is that loud now, so it becomes the floor.
          const mean = speechDbSum / Math.max(1, speechDbCount);
          reset();
          floor = Math.max(floor, mean);
          return forced === undefined
            ? undefined
            : {
                type: "end",
                speechFrames: forced,
                silentFrames: 0,
                forced: true,
              };
        }
        return undefined;
      }
      silent++;
      if (silent < endFrames) return undefined;
      const spoke = speech;
      const tail = silent;
      const wasAnnounced = announced;
      reset();
      if (muted || !wasAnnounced) return undefined;
      if (spoke < minFrames) return { type: "short" };
      return {
        type: "end",
        speechFrames: spoke,
        silentFrames: tail,
        forced: false,
      };
    },
  };
}

export interface Utterance {
  /** Mono samples at `sampleRate`, with the pre-roll and a short tail. */
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
}

export interface ListenEvents {
  /** Speech is confirmed (not muted). */
  onStart(): void;
  onUtterance(utterance: Utterance): void;
  /** Confirmed speech that was too short to use. */
  onShort(): void;
  /** Speech heard while muted: only to show a hint; nothing is kept. */
  onMutedSpeech(): void;
}

/**
 * The detector plus the audio: push samples as they arrive; whole utterances
 * come out through the events. Muted audio is never copied into a buffer.
 */
export function createListener(
  sampleRate: number,
  events: ListenEvents,
  overrides: Partial<ListenConfig> = {},
) {
  const c: ListenConfig = { ...LISTEN_DEFAULTS, ...overrides };
  const detector = createDetector(c);
  const frameSize = Math.max(1, Math.round((sampleRate * c.frameMs) / 1000));
  const preFrames = Math.max(1, Math.round(c.preRollMs / c.frameMs));
  const tailFrames = Math.max(1, Math.round(c.tailMs / c.frameMs));
  const ringSize = preFrames + Math.round(c.startEchoMs / c.frameMs) + 2;
  let muted = false;
  let ring: Float32Array[] = [];
  let utterance: Float32Array[] | undefined;
  let carry = new Float32Array(0);

  function onFrame(frame: Float32Array) {
    const db = levelDb(frame);
    // Muted audio is analysed for the hint and then dropped at once.
    if (!muted) {
      if (utterance) utterance.push(frame);
      else {
        ring.push(frame);
        if (ring.length > ringSize) ring.shift();
      }
    }
    const event = detector.frame(db);
    if (!event) return;
    if (event.type === "muted-speech") {
      events.onMutedSpeech();
    } else if (event.type === "start") {
      // Everything since the onset, and the pre-roll before it.
      const keep = Math.min(ring.length, event.onsetFrames + preFrames);
      utterance = ring.slice(ring.length - keep);
      ring = [];
      events.onStart();
    } else if (event.type === "short") {
      utterance = undefined;
      ring = [];
      events.onShort();
    } else if (event.type === "end") {
      const frames = utterance ?? [];
      utterance = undefined;
      ring = [];
      const drop = Math.max(0, event.silentFrames - tailFrames);
      const kept = frames.slice(0, Math.max(1, frames.length - drop));
      const samples = new Float32Array(kept.length * frameSize);
      kept.forEach((f, i) => samples.set(f, i * frameSize));
      events.onUtterance({
        samples,
        sampleRate,
        durationMs: Math.round((kept.length * frameSize * 1000) / sampleRate),
      });
    }
  }

  return {
    /** Any amount of samples; split into frames internally. */
    push(samples: Float32Array) {
      let data = samples;
      if (carry.length) {
        data = new Float32Array(carry.length + samples.length);
        data.set(carry);
        data.set(samples, carry.length);
      }
      let at = 0;
      while (data.length - at >= frameSize) {
        onFrame(data.slice(at, at + frameSize));
        at += frameSize;
      }
      carry = data.slice(at);
    },
    setEcho(on: boolean) {
      detector.setEcho(on);
    },
    setMuted(on: boolean) {
      if (on === muted) return;
      muted = on;
      detector.setMuted(on);
      // Nothing heard before muting is kept.
      ring = [];
      utterance = undefined;
    },
    /** Drops everything in flight (the class closed). */
    reset() {
      detector.reset();
      ring = [];
      utterance = undefined;
      carry = new Float32Array(0);
    },
    detector,
  };
}

/** Averages samples down to a lower rate (for speech, 16 kHz is plenty). */
export function downsample(
  samples: Float32Array,
  from: number,
  to: number,
): Float32Array {
  if (to >= from) return samples;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b && j < samples.length; j++) sum += samples[j];
    out[i] = sum / (b - a);
  }
  return out;
}

/** A 16-bit mono PCM WAV file. */
export function encodeWav(
  samples: Float32Array,
  sampleRate: number,
): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}
