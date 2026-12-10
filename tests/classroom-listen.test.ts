import assert from "node:assert/strict";
import test from "node:test";
import {
  createDetector,
  createListener,
  downsample,
  encodePcm16,
  encodeWav,
  endOfSpeechWaitMs,
  levelDb,
} from "../src/classroom-listen";
import type { DetectorEvent, Utterance } from "../src/classroom-listen";

const QUIET = -70;
const LOUD = -20;

/** Feeds `ms` of one level (20 ms frames); every event, with its frame. */
function feed(
  d: ReturnType<typeof createDetector>,
  db: number,
  ms: number,
  out: DetectorEvent[] = [],
) {
  for (let i = 0; i < ms / 20; i++) {
    const e = d.frame(db);
    if (e) out.push(e);
  }
  return out;
}

function warmed(echo = false) {
  const d = createDetector();
  feed(d, QUIET, 600);
  d.setEcho(echo);
  return d;
}

test("speech starts after about 250 ms above the threshold, not before", () => {
  const d = warmed();
  assert.deepEqual(feed(d, LOUD, 240), []);
  const out = feed(d, LOUD, 20);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "start");
});

test("a click shorter than the start time never begins an utterance", () => {
  const d = warmed();
  const out = feed(d, LOUD, 200);
  feed(d, QUIET, 2000, out);
  assert.deepEqual(out, []);
});

test("speech ends after 1.2 s of quiet and a pause inside it does not end it", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 1000, out);
  feed(d, QUIET, 1000, out);
  feed(d, LOUD, 500, out);
  assert.deepEqual(
    out.map((e) => e.type),
    ["start"],
  );
  feed(d, QUIET, 1100, out);
  assert.equal(out.length, 1);
  feed(d, QUIET, 100, out);
  assert.equal(out.length, 2);
  assert.equal(out[1].type, "end");
});

test("quiet just under the starting bar keeps the speech going (hysteresis)", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 600, out);
  const edge = d.threshold() - 2;
  feed(d, edge, 3000, out);
  assert.deepEqual(
    out.map((e) => e.type),
    ["start"],
  );
  feed(d, d.threshold() - 8, 1300, out);
  assert.equal(out.at(-1)?.type, "end");
});

test("an utterance under 400 ms is dropped as short", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 300, out);
  feed(d, QUIET, 1300, out);
  assert.deepEqual(
    out.map((e) => e.type),
    ["start", "short"],
  );
});

test("an utterance is cut at 60 s", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 61_000, out);
  const end = out.find((e) => e.type === "end");
  assert.ok(end && end.type === "end" && end.forced);
});

test("the noise floor follows a steady hum, so the hum is not speech", () => {
  const d = createDetector();
  feed(d, -40, 600);
  const out = feed(d, -40, 3000);
  assert.deepEqual(out, []);
  assert.ok(d.floor() > -45);
});

test("while the class audio plays, speech needs 6 dB more and a longer start", () => {
  const level = -47;
  const normal = warmed(false);
  assert.equal(feed(normal, level, 300)[0]?.type, "start");
  const echo = warmed(true);
  assert.deepEqual(feed(echo, level, 1000), []);
  assert.ok(echo.threshold() - normal.threshold() >= 6 - 1e-9);
  // Clearly louder speaking over the teacher still gets through, but only
  // after 400 ms.
  const loud = warmed(true);
  assert.deepEqual(feed(loud, LOUD, 380), []);
  assert.equal(feed(loud, LOUD, 20)[0]?.type, "start");
});

test("muted speech is reported once as heard, never as a start or an end", () => {
  const d = warmed();
  d.setMuted(true);
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 1000, out);
  feed(d, QUIET, 2000, out);
  assert.deepEqual(
    out.map((e) => e.type),
    ["muted-speech"],
  );
});

test("levelDb is 0 for full scale and very low for silence", () => {
  assert.ok(Math.abs(levelDb([1, -1, 1, -1])) < 1e-6);
  assert.ok(levelDb([0, 0, 0]) < -100);
});

// --- the listener: audio in, utterances out ---------------------------------

const RATE = 8000;
const FRAME = (RATE * 20) / 1000;

/** `ms` of a constant-amplitude signal with a marker value. */
const tone = (ms: number, amp: number) =>
  new Float32Array((RATE * ms) / 1000).fill(amp);

function listen(overrides = {}) {
  const log: string[] = [];
  const utterances: Utterance[] = [];
  const l = createListener(
    RATE,
    {
      onStart: () => log.push("start"),
      onUtterance: (u) => {
        log.push("utterance");
        utterances.push(u);
      },
      onShort: () => log.push("short"),
      onMutedSpeech: () => log.push("muted"),
    },
    overrides,
  );
  l.push(tone(600, 0.0003));
  return { l, log, utterances };
}

test("an utterance keeps about 300 ms before the speech and a short tail after", () => {
  const { l, log, utterances } = listen();
  l.push(tone(200, 0.0003));
  l.push(tone(1000, 0.3));
  assert.deepEqual(log, ["start"]);
  l.push(tone(1500, 0.0003));
  assert.deepEqual(log, ["start", "utterance"]);
  const u = utterances[0];
  // 1000 ms of speech + 300 ms pre-roll + 300 ms tail (+/- one frame).
  assert.ok(Math.abs(u.durationMs - 1600) <= 40, String(u.durationMs));
  // The pre-roll is the quiet before, the speech follows it.
  assert.equal(Math.abs(u.samples[0]) < 0.01, true);
  const at = Math.round((RATE * 300) / 1000);
  assert.ok(Math.abs(u.samples[at + FRAME] - 0.3) < 1e-6);
});

test("samples arrive in any chunk size", () => {
  const { l, log } = listen();
  const speech = tone(1000, 0.3);
  for (let i = 0; i < speech.length; i += 77) l.push(speech.slice(i, i + 77));
  const quiet = tone(1500, 0.0003);
  for (let i = 0; i < quiet.length; i += 333) l.push(quiet.slice(i, i + 333));
  assert.deepEqual(log, ["start", "utterance"]);
});

test("a short burst reports short and sends no audio", () => {
  const { l, log, utterances } = listen();
  l.push(tone(300, 0.3));
  l.push(tone(1500, 0.0003));
  assert.deepEqual(log, ["start", "short"]);
  assert.equal(utterances.length, 0);
});

test("muted: speech is only noticed, and no audio is kept", () => {
  const { l, log, utterances } = listen();
  l.setMuted(true);
  l.push(tone(1000, 0.3));
  l.push(tone(1500, 0.0003));
  assert.deepEqual(log, ["muted"]);
  assert.equal(utterances.length, 0);
});

test("the WAV has a valid header, 16 kHz mono 16-bit, and downsampling halves", () => {
  const down = downsample(new Float32Array(32_000).fill(0.5), 32_000, 16_000);
  assert.equal(down.length, 16_000);
  const wav = encodeWav(new Float32Array([0, 1, -1]), 16_000);
  const text = (a: number, b: number) =>
    String.fromCharCode(...wav.slice(a, b));
  assert.equal(text(0, 4), "RIFF");
  assert.equal(text(8, 12), "WAVE");
  const v = new DataView(wav.buffer);
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 16_000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getUint32(40, true), 6);
  assert.equal(wav.length, 44 + 6);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32768);
});

test("a steady noise far above the floor is learned, so the class is not stuck hearing it", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  // 70 s of a fan 30 dB above the quiet room: the minute-long "speech" ends
  // once, and after that the noise is the floor and starts nothing.
  feed(d, -40, 70_000, out);
  const ends = out.filter((e) => e.type === "end");
  assert.equal(ends.length, 1);
  const after = feed(d, -40, 30_000);
  assert.deepEqual(after, []);
  assert.ok(d.floor() > -45);
  // Real speech over that noise is still heard.
  assert.equal(feed(d, -10, 400)[0]?.type, "start");
});

// --- streaming: live pieces and the shortened end-of-speech wait -------------

test("the end-of-speech wait is 700 ms once the text has been unchanged 400 ms, else 1200 ms", () => {
  assert.equal(endOfSpeechWaitMs(undefined), 1200);
  assert.equal(endOfSpeechWaitMs(0), 1200);
  assert.equal(endOfSpeechWaitMs(399), 1200);
  assert.equal(endOfSpeechWaitMs(400), 700);
  assert.equal(endOfSpeechWaitMs(5000), 700);
  assert.equal(
    endOfSpeechWaitMs(300, { endMs: 1000, quickEndMs: 500, stableMs: 300 }),
    500,
  );
  // The quick wait is never longer than the full one.
  assert.equal(
    endOfSpeechWaitMs(400, { endMs: 600, quickEndMs: 700, stableMs: 400 }),
    600,
  );
});

test("the detector's end-of-speech silence can be changed while it listens", () => {
  const d = warmed();
  const out: DetectorEvent[] = [];
  feed(d, LOUD, 1000, out);
  feed(d, QUIET, 600, out);
  assert.equal(d.silentFrames(), 30);
  d.setEndMs(700);
  feed(d, QUIET, 80, out);
  assert.equal(out.length, 1);
  feed(d, QUIET, 20, out);
  assert.equal(out.at(-1)?.type, "end");
  assert.equal(d.silentFrames(), 0);
});

/** A listener that also hands out live pieces. */
function streamed(overrides = {}) {
  const log: string[] = [];
  const chunks: Float32Array[] = [];
  const utterances: Utterance[] = [];
  const l = createListener(
    RATE,
    {
      onStart: () => log.push("start"),
      onUtterance: (u) => {
        log.push("utterance");
        utterances.push(u);
      },
      onShort: () => log.push("short"),
      onMutedSpeech: () => log.push("muted"),
      onChunk: (samples) => {
        log.push("chunk");
        chunks.push(samples);
      },
    },
    overrides,
  );
  l.push(tone(600, 0.0003));
  const total = () => chunks.reduce((n, c) => n + c.length, 0);
  return { l, log, chunks, utterances, total };
}

test("live pieces: the pre-roll and onset first, then about 100 ms at a time", () => {
  const { l, log, chunks } = streamed();
  l.push(tone(200, 0.0003));
  l.push(tone(240, 0.3));
  assert.deepEqual(log, []);
  l.push(tone(20, 0.3));
  // Speech is confirmed on its 13th frame (260 ms): one piece with that
  // onset and the 300 ms before it.
  assert.deepEqual(log, ["start", "chunk"]);
  assert.equal(chunks[0].length, (RATE * 560) / 1000);
  assert.ok(Math.abs(chunks[0][0]) < 0.01);
  assert.ok(Math.abs(chunks[0][chunks[0].length - 1] - 0.3) < 1e-6);
  l.push(tone(80, 0.3));
  assert.equal(chunks.length, 1);
  l.push(tone(20, 0.3));
  assert.equal(chunks.length, 2);
  assert.equal(chunks[1].length, (RATE * 100) / 1000);
  l.push(tone(300, 0.3));
  assert.equal(chunks.length, 5);
});

test("live pieces add up to exactly the whole utterance, and the last comes before it", () => {
  const { l, log, chunks, utterances, total } = streamed();
  l.push(tone(1030, 0.3));
  l.push(tone(1500, 0.0003));
  assert.equal(log.at(-1), "utterance");
  assert.equal(log.at(-2), "chunk");
  assert.equal(log.filter((e) => e === "utterance").length, 1);
  const whole = utterances[0].samples;
  assert.equal(total(), whole.length);
  const joined = new Float32Array(total());
  let at = 0;
  for (const c of chunks) {
    joined.set(c, at);
    at += c.length;
  }
  assert.deepEqual(joined, whole);
});

test("silence past the tail is not handed out unless speech resumes", () => {
  const { l, chunks, utterances, total } = streamed();
  l.push(tone(1000, 0.3));
  const before = total();
  // 1000 ms of quiet: only the 300 ms tail may go out while it lasts.
  l.push(tone(1000, 0.0003));
  assert.ok(total() - before <= (RATE * 300) / 1000);
  const held = total();
  // Speech resumes: the held silence is part of the sentence after all.
  l.push(tone(500, 0.3));
  assert.ok(total() - held >= (RATE * 1100) / 1000);
  l.push(tone(1500, 0.0003));
  assert.equal(total(), utterances[0].samples.length);
  assert.ok(chunks.length > 3);
});

test("a short sound: its pieces stop at onShort and no utterance follows", () => {
  const { l, log } = streamed();
  l.push(tone(300, 0.3));
  l.push(tone(1500, 0.0003));
  assert.equal(log[0], "start");
  assert.equal(log.at(-1), "short");
  assert.equal(log.includes("utterance"), false);
  const n = log.length;
  l.push(tone(500, 0.0003));
  assert.equal(log.length, n);
});

test("muting mid-utterance stops the pieces with no further event", () => {
  const { l, log } = streamed();
  l.push(tone(600, 0.3));
  const n = log.length;
  l.setMuted(true);
  l.push(tone(600, 0.3));
  l.push(tone(1500, 0.0003));
  // Muted speech is still noticed for the hint, but no audio comes out.
  assert.deepEqual(log.slice(n), ["muted"]);
});

test("a listener nobody asked pieces from behaves as before", () => {
  const { l, log } = listen();
  l.push(tone(1000, 0.3));
  l.notePartial("ignored between frames is fine");
  l.push(tone(1500, 0.0003));
  assert.deepEqual(log, ["start", "utterance"]);
});

test("with no partial text the utterance ends after 1200 ms of silence", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.push(tone(1180, 0.0003));
  assert.equal(log.includes("utterance"), false);
  l.push(tone(20, 0.0003));
  assert.equal(log.at(-1), "utterance");
});

test("partial text unchanged for 400 ms ends the utterance after 700 ms of silence", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.notePartial("so the answer is.");
  // The same text again does not restart the 400 ms.
  l.push(tone(300, 0.0003));
  l.notePartial("so the answer is. ");
  l.push(tone(380, 0.0003));
  assert.equal(log.includes("utterance"), false);
  l.push(tone(20, 0.0003));
  assert.equal(log.at(-1), "utterance");
});

test("partial text that changed less than 400 ms ago keeps the 1200 ms wait", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.notePartial("so the.");
  l.push(tone(500, 0.0003));
  // The recogniser is still catching up: the text changes during the pause.
  l.notePartial("so the answer.");
  l.push(tone(380, 0.0003));
  // 880 ms of silence, text stable for 380 ms: not yet.
  assert.equal(log.includes("utterance"), false);
  l.push(tone(20, 0.0003));
  // Stable for 400 ms now, and the silence is already past 700 ms.
  assert.equal(log.at(-1), "utterance");
});

test("the shortened wait does not carry over to the next utterance", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.notePartial("first.");
  l.push(tone(700, 0.0003));
  assert.equal(log.filter((e) => e === "utterance").length, 1);
  // Text that arrives between utterances belongs to neither.
  l.notePartial("first");
  l.push(tone(1000, 0.3));
  l.push(tone(1180, 0.0003));
  assert.equal(log.filter((e) => e === "utterance").length, 1);
  l.push(tone(20, 0.0003));
  assert.equal(log.filter((e) => e === "utterance").length, 2);
});

test("the quick wait needs a stable partial that ends in sentence punctuation", () => {
  assert.equal(endOfSpeechWaitMs(400, undefined, "so the answer is"), 1200);
  assert.equal(endOfSpeechWaitMs(5000, undefined, "so the answer is,"), 1200);
  assert.equal(endOfSpeechWaitMs(400, undefined, ""), 1200);
  assert.equal(endOfSpeechWaitMs(400, undefined, "   "), 1200);
  for (const text of [
    "Done.",
    "Why?",
    "Stop!",
    " Done. ",
    "終わり。",
    "なぜ？",
    "ええ！",
  ])
    assert.equal(endOfSpeechWaitMs(400, undefined, text), 700, text);
  // Not yet stable: the full wait even for a finished sentence.
  assert.equal(endOfSpeechWaitMs(399, undefined, "Done."), 1200);
});

test("a stable partial with no sentence end keeps the 1200 ms wait", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.notePartial("so the answer is");
  l.push(tone(1000, 0.0003));
  assert.equal(log.includes("utterance"), false);
  l.push(tone(200, 0.0003));
  assert.equal(log.at(-1), "utterance");
});

test("clearing the noted partial puts the 1200 ms wait back", () => {
  const { l, log } = streamed();
  l.push(tone(1000, 0.3));
  l.notePartial("so the answer is.");
  l.push(tone(500, 0.0003));
  // The stream was lost: nothing is recognised any more.
  l.notePartial("");
  l.push(tone(500, 0.0003));
  assert.equal(log.includes("utterance"), false);
  l.push(tone(200, 0.0003));
  assert.equal(log.at(-1), "utterance");
});

test("PCM16 uses the WAV's scaling and clips", () => {
  assert.deepEqual(
    [...encodePcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]))],
    [0, 32767, -32768, 32767, -32768, 16383],
  );
});
