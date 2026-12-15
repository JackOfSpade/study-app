import assert from "node:assert/strict";
import test from "node:test";
import { MS_PER_WORD, silentAlignment } from "../src/classroom-timing";
import type { Alignment } from "../src/classroom-types";
import {
  LIVE_PREFETCH,
  LIVE_STALL_MS,
  createLivePlayer,
} from "../src/live-player";
import type {
  LiveAudio,
  LiveClip,
  LivePlayerState,
  LiveTag,
} from "../src/live-player";

const WORD = MS_PER_WORD / 1000;
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const near = (actual: number, expected: number) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `expected ${actual} to be ${expected}`,
  );

/** A clock that only moves when the test moves it; timers run in order. */
function fakeClock() {
  let t = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer(fn: () => void, ms: number) {
      id++;
      timers.set(id, { at: t + Math.max(0, ms), fn });
      return id;
    },
    clearTimer(i: number) {
      timers.delete(i);
    },
    pending: () => timers.size,
    advance(ms: number) {
      const target = t + ms;
      for (;;) {
        // The earliest timer that is due; of two set for the same instant,
        // the one set first.
        let next: [number, { at: number; fn: () => void }] | undefined;
        for (const entry of timers)
          if (entry[1].at <= target && (!next || entry[1].at < next[1].at))
            next = entry;
        if (!next) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = target;
    },
  };
}
type Clock = ReturnType<typeof fakeClock>;

/** An audio element stand-in on the fake clock. A url's length is told to it
 * by the fake voice. */
class FakeAudio implements LiveAudio {
  plays: { url: string; at: number; when: number }[] = [];
  pauses = 0;
  preloaded: string[] = [];
  durations = new Map<string, number>();
  /** Urls that refuse to play. */
  broken = new Set<string>();
  /** A clip that plays but whose time never moves. */
  stuck = false;
  /** As a real element does: play() settles only once sound has started,
   * and a pause() before then rejects it with an AbortError. */
  slowStart = false;
  private interrupted: ((error: Error) => void) | undefined;
  rate = 1;
  playing = false;
  private url = "";
  private base = 0;
  private since = 0;
  private timer: number | undefined;
  private ended: (() => void) | undefined;
  constructor(private clock: Clock) {}
  private length() {
    return this.durations.get(this.url) ?? 0;
  }
  private arm() {
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
    if (!this.playing || this.stuck) return;
    this.timer = this.clock.setTimer(
      () => {
        this.timer = undefined;
        this.base = this.length();
        this.playing = false;
        this.ended?.();
      },
      Math.ceil(((this.length() - this.base) * 1000) / this.rate),
    );
  }
  play(url: string, at = 0) {
    this.plays.push({ url, at, when: this.clock.now() });
    if (this.broken.has(url)) return Promise.reject(new Error("no"));
    this.url = url;
    this.base = at;
    this.since = this.clock.now();
    this.playing = true;
    this.arm();
    if (this.slowStart)
      return new Promise<void>((_resolve, reject) => {
        this.interrupted = reject;
      });
    return Promise.resolve();
  }
  pause() {
    this.interrupted?.(
      Object.assign(new Error("interrupted by pause()"), {
        name: "AbortError",
      }),
    );
    this.interrupted = undefined;
    this.base = this.time();
    this.playing = false;
    this.pauses++;
    this.arm();
  }
  time() {
    if (!this.playing || this.stuck) return this.base;
    return Math.min(
      this.length(),
      this.base + ((this.clock.now() - this.since) * this.rate) / 1000,
    );
  }
  onEnded(cb: () => void) {
    this.ended = cb;
  }
  setRate(rate: number) {
    this.base = this.time();
    this.since = this.clock.now();
    this.rate = rate;
    this.arm();
  }
  preload(url: string) {
    this.preloaded.push(url);
  }
}

/** A voice whose clips are handed over when the test says so. Each clip says
 * a word in `msPerWord` (300 ms unless told otherwise) and ends `tail` after
 * its last word. */
function fakeVoice(audio?: FakeAudio, msPerWord = 300, tail = 0.1) {
  const calls: {
    text: string;
    signal: AbortSignal;
    resolve(): void;
    reject(): void;
    settled: boolean;
  }[] = [];
  let inFlight = 0;
  let most = 0;
  return {
    calls,
    most: () => most,
    speak(text: string, signal: AbortSignal): Promise<LiveClip> {
      inFlight++;
      most = Math.max(most, inFlight);
      return new Promise<LiveClip>((resolve, reject) => {
        const call = {
          text,
          signal,
          settled: false,
          resolve() {
            if (call.settled) return;
            call.settled = true;
            inFlight--;
            const alignment: Alignment = silentAlignment(text, msPerWord);
            const duration =
              (alignment.ends[alignment.ends.length - 1] ?? 0) + tail;
            const url = `clip:${calls.indexOf(call)}`;
            audio?.durations.set(url, duration);
            resolve({ url, alignment, duration });
          },
          reject() {
            if (call.settled) return;
            call.settled = true;
            inFlight--;
            reject(new Error("voice failed"));
          },
        };
        signal.addEventListener("abort", () => call.reject(), { once: true });
        calls.push(call);
      });
    },
    /** Hands over every clip asked for so far. */
    async resolveAll() {
      for (let i = 0; i < 10; i++) {
        for (const call of calls) call.resolve();
        await flush();
      }
    },
  };
}

interface Tag extends LiveTag {
  name: string;
}

function setup(
  options: {
    voice?: boolean;
    sound?: boolean;
    muted?: boolean;
    msPerWord?: number;
  } = {},
) {
  const clock = fakeClock();
  const audio = new FakeAudio(clock);
  const voice = fakeVoice(audio, options.msPerWord);
  const states: LivePlayerState[] = [];
  const tags: { name: string; sentence: number; at: number }[] = [];
  const starts: { sentence: number; at: number }[] = [];
  const idles: number[] = [];
  const player = createLivePlayer<Tag>({
    ...(options.voice === false
      ? {}
      : { speak: (text, signal) => voice.speak(text, signal) }),
    ...(options.sound === false ? {} : { audio }),
    ...(options.muted ? { muted: true } : {}),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onState: (state) => states.push(state),
    onTag: (tag, sentence) =>
      tags.push({ name: tag.name, sentence, at: clock.now() }),
    onSentenceStart: (sentence) => starts.push({ sentence, at: clock.now() }),
    onIdle: () => idles.push(clock.now()),
  });
  const say = (text: string, ...list: Tag[]) =>
    player.enqueue({ text, tags: list });
  return { clock, audio, voice, states, tags, starts, idles, player, say };
}

test("sentences play in the order they were queued, back to back", async () => {
  const { clock, audio, voice, starts, idles, player, say } = setup();
  assert.equal(say("One two."), 0);
  assert.equal(say("Three four five."), 1);
  assert.equal(say("Six."), 2);
  player.endOfReply();
  assert.equal(player.state().phase, "loading");
  // The clips arrive out of order; the order spoken does not change.
  voice.calls[1].resolve();
  await flush();
  assert.equal(player.state().phase, "loading");
  assert.equal(starts.length, 0);
  await voice.resolveAll();
  assert.equal(player.state().phase, "speaking");
  clock.advance(5000);
  assert.deepEqual(
    starts.map((s) => s.sentence),
    [0, 1, 2],
  );
  assert.deepEqual(
    audio.plays.map((p) => p.url),
    ["clip:0", "clip:1", "clip:2"],
  );
  // Gapless: each clip starts at the instant the one before it ended.
  assert.deepEqual(
    audio.plays.map((p) => p.when),
    [0, 700, 700 + 1000],
  );
  assert.deepEqual(
    starts.map((s) => s.at),
    [0, 700, 1700],
  );
  assert.deepEqual(idles, [1700 + 400]);
  assert.equal(player.state().phase, "idle");
  assert.equal(player.spokenSoFar(), "One two. Three four five. Six.");
  // The next clip was offered for preloading before its turn.
  assert.ok(audio.preloaded.includes("clip:1"));
});

test("at most two clips are requested at a time, each as early as it can be", async () => {
  const { clock, voice, say } = setup();
  for (const text of ["A one.", "B two.", "C three.", "D four.", "E five."])
    say(text);
  // The request is made inside enqueue, not later.
  assert.equal(voice.calls.length, LIVE_PREFETCH);
  assert.deepEqual(
    voice.calls.map((c) => c.text),
    ["A one.", "B two."],
  );
  voice.calls[0].resolve();
  await flush();
  assert.deepEqual(
    voice.calls.map((c) => c.text),
    ["A one.", "B two.", "C three."],
  );
  voice.calls[2].resolve();
  await flush();
  assert.equal(voice.calls.length, 4);
  await voice.resolveAll();
  clock.advance(10_000);
  assert.equal(voice.calls.length, 5);
  assert.equal(voice.most(), LIVE_PREFETCH);
});

test("a clip that is late holds the queue, then the rest follow at once", async () => {
  const { clock, voice, starts, states, say, player } = setup();
  say("One two.");
  say("Three four.");
  voice.calls[0].resolve();
  await flush();
  clock.advance(2000);
  // The first has ended; the second has no clip yet.
  assert.equal(player.state().phase, "loading");
  assert.equal(player.state().sentence, 1);
  assert.ok(states.some((s) => s.phase === "loading" && s.sentence === 1));
  voice.calls[1].resolve();
  await flush();
  assert.equal(player.state().phase, "speaking");
  assert.deepEqual(starts, [
    { sentence: 0, at: 0 },
    { sentence: 1, at: 2000 },
  ]);
});

test("tags fire once, when the voice reaches their place in the sentence", async () => {
  const { clock, voice, tags, say, player } = setup();
  const text = "Look at this circle now.";
  say(
    text,
    { at: text.length, name: "end" },
    { at: text.indexOf("circle"), name: "circle" },
    { at: 0, name: "first" },
    // Between words: the place is the start of the next word.
    { at: text.indexOf(" now"), name: "gap" },
  );
  say("Then this.", { at: 5, name: "second" });
  player.endOfReply();
  await voice.resolveAll();
  assert.deepEqual(tags, [{ name: "first", sentence: 0, at: 0 }]);
  clock.advance(899);
  assert.equal(tags.length, 1);
  clock.advance(1);
  assert.deepEqual(tags[1], { name: "circle", sentence: 0, at: 900 });
  clock.advance(10_000);
  assert.deepEqual(tags, [
    { name: "first", sentence: 0, at: 0 },
    { name: "circle", sentence: 0, at: 900 },
    { name: "gap", sentence: 0, at: 1200 },
    // The clip runs 100 ms past its last word.
    { name: "end", sentence: 0, at: 1600 },
    { name: "second", sentence: 1, at: 1600 + 300 },
  ]);
});

test("stopping mid-word plays the word out and reports exactly what was heard", async () => {
  const { clock, audio, voice, tags, starts, idles, player, say } = setup();
  const first = "One two three four five.";
  say("Before this.");
  say(
    first,
    { at: first.indexOf("three"), name: "at-three" },
    { at: first.indexOf("four"), name: "at-four" },
    { at: first.length, name: "end" },
  );
  say("Six seven.", { at: 0, name: "dropped" });
  say("Eight.");
  say("Nine.");
  player.endOfReply();
  await voice.resolveAll();
  // "Before this." is 700 ms; "three" is said from 600 to 900 ms after it.
  clock.advance(700 + 750);
  assert.equal(player.spokenSoFar(), "Before this. One two");
  const pausesBefore = audio.pauses;
  const stopped = player.stop();
  assert.deepEqual(stopped, {
    heard: "Before this. One two three",
    unheard: "four five. Six seven. Eight. Nine.",
    cutSentence: 1,
  });
  // The word is still being said.
  assert.equal(player.state().phase, "speaking");
  assert.equal(audio.pauses, pausesBefore);
  assert.equal(audio.playing, true);
  clock.advance(149);
  assert.equal(audio.playing, true);
  clock.advance(1);
  assert.equal(audio.playing, false);
  near(audio.time(), 0.9);
  assert.equal(player.state().phase, "idle");
  assert.equal(player.state().queued, 0);
  assert.equal(player.spokenSoFar(), "Before this. One two three");
  clock.advance(10_000);
  assert.deepEqual(
    tags.map((t) => t.name),
    ["at-three"],
  );
  assert.deepEqual(
    starts.map((s) => s.sentence),
    [0, 1],
  );
  assert.deepEqual(idles, []);
  assert.equal(clock.pending(), 0);
});

test("stop aborts the clip requests still in flight and frees their places", async () => {
  const { clock, voice, player, say, starts } = setup();
  say("One two three.");
  say("Four five.");
  say("Six.");
  voice.calls[0].resolve();
  await flush();
  voice.calls[2]?.resolve();
  clock.advance(100);
  assert.equal(voice.calls.length, 3);
  const stopped = player.stop();
  assert.deepEqual(stopped, {
    heard: "One",
    unheard: "two three. Four five. Six.",
    cutSentence: 0,
  });
  assert.equal(voice.calls[1].signal.aborted, true);
  // A new reply can ask for its clips straight away.
  say("New reply here.");
  say("And more.");
  assert.equal(voice.calls.length, 5);
  await voice.resolveAll();
  clock.advance(10_000);
  // It starts when the cut word has ended, not over it.
  assert.deepEqual(starts.slice(1), [
    { sentence: 3, at: 300 },
    { sentence: 4, at: 300 + 1000 },
  ]);
  assert.equal(player.spokenSoFar(), "New reply here. And more.");
});

test("stopping while the first clip loads: nothing was heard", async () => {
  const { clock, audio, voice, tags, starts, idles, player, say } = setup();
  say("One two three.", { at: 0, name: "never" });
  say("Four five.");
  player.endOfReply();
  assert.equal(player.state().phase, "loading");
  assert.deepEqual(player.stop(), {
    heard: "",
    unheard: "One two three. Four five.",
  });
  assert.equal(player.state().phase, "idle");
  assert.deepEqual(
    voice.calls.map((c) => c.signal.aborted),
    [true, true],
  );
  await voice.resolveAll();
  clock.advance(10_000);
  assert.deepEqual(audio.plays, []);
  assert.deepEqual(tags, []);
  assert.deepEqual(starts, []);
  assert.deepEqual(idles, []);
  assert.equal(player.spokenSoFar(), "");
});

test("stopping between sentences reports the sentences already said", async () => {
  const { clock, voice, player, say } = setup();
  say("One two.");
  say("Three four.");
  voice.calls[0].resolve();
  await flush();
  clock.advance(1000);
  assert.equal(player.state().phase, "loading");
  assert.deepEqual(player.stop(), {
    heard: "One two.",
    unheard: "Three four.",
  });
});

test("stopping on a sentence's last word lets it end and fires its closing tags", async () => {
  const { clock, voice, tags, idles, player, say } = setup();
  const text = "One two three.";
  say(text, { at: text.length, name: "covered" });
  say("Four.", { at: 0, name: "dropped" });
  player.endOfReply();
  await voice.resolveAll();
  clock.advance(700);
  assert.deepEqual(player.stop(), {
    heard: "One two three.",
    unheard: "Four.",
  });
  clock.advance(10_000);
  assert.deepEqual(
    tags.map((t) => t.name),
    ["covered"],
  );
  assert.equal(player.state().phase, "idle");
  // A stopped reply does not report itself finished.
  assert.deepEqual(idles, []);
});

test("what was not heard is clipped to 700 characters", async () => {
  const { clock, voice, player, say } = setup();
  say("One two.");
  for (let i = 0; i < 40; i++) say(`Sentence number ${i} goes on and on.`);
  voice.calls[0].resolve();
  await flush();
  clock.advance(100);
  const { heard, unheard } = player.stop();
  assert.equal(heard, "One");
  assert.ok(unheard.startsWith("two. Sentence number 0 goes"));
  assert.ok(unheard.endsWith("…"));
  assert.ok(unheard.length <= 701);
  assert.ok(unheard.length > 650);
});

test("a clip request that fails is spoken on the silent clock and reported", async () => {
  const { clock, audio, voice, states, tags, starts, idles, player, say } =
    setup();
  say("One two.");
  const text = "Three four five.";
  say(text, { at: text.indexOf("five"), name: "five" });
  say("Six.");
  player.endOfReply();
  voice.calls[0].resolve();
  voice.calls[1].reject();
  await flush();
  assert.equal(states[states.length - 1].failures, 1);
  await voice.resolveAll();
  clock.advance(700);
  // The failed sentence runs at 440 ms a word, with no sound.
  assert.equal(player.state().sentence, 1);
  assert.equal(player.state().silent, true);
  assert.ok(states.some((s) => s.sentence === 1 && s.silent && s.failures));
  clock.advance(10_000);
  assert.deepEqual(tags, [
    { name: "five", sentence: 1, at: 700 + 2 * MS_PER_WORD },
  ]);
  assert.deepEqual(starts, [
    { sentence: 0, at: 0 },
    { sentence: 1, at: 700 },
    { sentence: 2, at: 700 + 3 * MS_PER_WORD },
  ]);
  // The voice is back for the sentence after it.
  assert.deepEqual(
    audio.plays.map((p) => p.url),
    ["clip:0", "clip:2"],
  );
  assert.deepEqual(idles, [700 + 3 * MS_PER_WORD + 400]);
  assert.equal(player.state().failures, 1);
});

test("a clip that will not play, or stops moving, carries on silently", async () => {
  const blocked = setup();
  blocked.audio.broken.add("clip:0");
  blocked.say("One two three.");
  blocked.player.endOfReply();
  await blocked.voice.resolveAll();
  assert.equal(blocked.player.state().silent, true);
  assert.equal(blocked.player.state().failures, 1);
  blocked.clock.advance(999);
  assert.deepEqual(blocked.idles, []);
  blocked.clock.advance(1);
  // The clip's own length (three words and its tail) on the clock.
  assert.deepEqual(blocked.idles, [1000]);

  const stalled = setup();
  stalled.audio.stuck = true;
  stalled.say("One two three.");
  stalled.player.endOfReply();
  await stalled.voice.resolveAll();
  stalled.clock.advance(LIVE_STALL_MS - 1);
  assert.equal(stalled.player.state().silent, false);
  stalled.clock.advance(100);
  assert.equal(stalled.player.state().silent, true);
  assert.equal(stalled.player.state().failures, 1);
  stalled.clock.advance(5000);
  assert.equal(stalled.idles.length, 1);
});

test("a play() that pause() interrupts is not a clip that cannot be played", async () => {
  const paused = setup();
  paused.audio.slowStart = true;
  paused.say("One two three four five.");
  paused.player.endOfReply();
  await paused.voice.resolveAll();
  paused.clock.advance(10);
  paused.player.pause();
  // The interrupted play() rejects here, after the player has moved on.
  await flush();
  assert.equal(paused.player.state().failures, 0);
  paused.player.resume();
  await flush();
  assert.equal(paused.audio.plays.length, 2, "the clip is played again");
  near(paused.audio.plays[1].at, 0.01);
  assert.equal(paused.player.state().silent, false);
  assert.equal(paused.player.state().failures, 0);

  // The same for mute and unmute just after a sentence starts.
  const muted = setup();
  muted.audio.slowStart = true;
  muted.say("One two three four five.");
  muted.player.endOfReply();
  await muted.voice.resolveAll();
  muted.clock.advance(10);
  muted.player.setMuted(true);
  await flush();
  assert.equal(muted.player.state().failures, 0);
  muted.clock.advance(300);
  muted.player.setMuted(false);
  await flush();
  assert.equal(muted.audio.plays.length, 2);
  near(muted.audio.plays[1].at, 0.31);
  assert.equal(muted.player.state().silent, false);
  assert.equal(muted.player.state().failures, 0);

  // A clip that really cannot be played still fails after a pause.
  const broken = setup();
  broken.say("One two three.");
  broken.player.endOfReply();
  await broken.voice.resolveAll();
  broken.clock.advance(10);
  broken.player.pause();
  broken.audio.broken.add("clip:0");
  broken.player.resume();
  await flush();
  assert.equal(broken.player.state().silent, true);
  assert.equal(broken.player.state().failures, 1);
});

test("a sentence with no words is silent and asks the voice for nothing", async () => {
  const { clock, voice, tags, idles, player, say } = setup();
  say("", { at: 0, name: "alone" });
  player.endOfReply();
  await flush();
  clock.advance(1);
  assert.equal(voice.calls.length, 0);
  assert.equal(player.state().failures, 0);
  assert.deepEqual(
    tags.map((tag) => tag.name),
    ["alone"],
  );
  assert.equal(idles.length, 1);
});

test("a tag touching the last word heard fires when the voice is stopped there", () => {
  const run = (text: string, at: number, stopAfterMs: number) => {
    const { clock, tags, player, say } = setup({ voice: false });
    say(text, { at, name: "mark" });
    clock.advance(stopAfterMs);
    const stop = player.stop();
    clock.advance(5000);
    return { stop, fired: tags.map((tag) => tag.name) };
  };
  const text = "Look at this line, then move on.";
  // Written as "line,<mark/> then": the word ends in punctuation, so the
  // tag's own time (the next word's start) is after the voice has stopped.
  const touching = run(text, text.indexOf(" then"), 1420);
  assert.equal(touching.stop.heard, "Look at this line,");
  assert.deepEqual(touching.fired, ["mark"]);
  // Written as "line, <mark/>then": it belongs to the word not said.
  const next = run(text, text.indexOf("then"), 1420);
  assert.equal(next.stop.heard, "Look at this line,");
  assert.deepEqual(next.fired, []);
  // Stopped a word earlier, the voice never got there.
  assert.deepEqual(run(text, text.indexOf(" then"), 1000).fired, []);
});

test("the same holds for a voice that pauses between words", async () => {
  const text = "One two three.";
  // Each word takes 200 ms of a 500 ms slot; the gap belongs to no word.
  const chars = [...text];
  const starts: number[] = [];
  const ends: number[] = [];
  let word = 0;
  let k = 0;
  for (const char of chars) {
    if (char === " ") {
      starts.push(word * 0.5 + 0.2);
      ends.push(word * 0.5 + 0.2);
      word++;
      k = 0;
      continue;
    }
    starts.push(word * 0.5 + k * 0.04);
    ends.push(word * 0.5 + (k + 1) * 0.04);
    k++;
  }
  const clock = fakeClock();
  const fired: string[] = [];
  const player = createLivePlayer<Tag>({
    speak: async () => ({ alignment: { chars, starts, ends } }),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTag: (tag) => fired.push(tag.name),
  });
  player.enqueue({
    text,
    tags: [
      { at: text.indexOf(" two"), name: "after-one" },
      { at: text.indexOf(" three"), name: "after-two" },
    ],
  });
  await flush();
  clock.advance(60);
  const stop = player.stop();
  assert.equal(stop.heard, "One");
  clock.advance(5000);
  assert.deepEqual(fired, ["after-one"]);
});

test("a muted class asks for no clips and keeps time at 440 ms a word", async () => {
  const { clock, audio, voice, tags, starts, idles, player, say } = setup({
    muted: true,
  });
  const text = "One two three four.";
  say(text, { at: text.indexOf("three"), name: "three" });
  say("Five six.");
  player.endOfReply();
  assert.equal(voice.calls.length, 0);
  assert.equal(player.state().phase, "speaking");
  assert.equal(player.state().silent, true);
  clock.advance(2 * MS_PER_WORD + 100);
  near(player.state().time, 2 * WORD + 0.1);
  assert.equal(player.spokenSoFar(), "One two");
  assert.deepEqual(tags, [{ name: "three", sentence: 0, at: 2 * MS_PER_WORD }]);
  assert.deepEqual(player.stop(), {
    heard: "One two three",
    unheard: "four. Five six.",
    cutSentence: 0,
  });
  clock.advance(10_000);
  assert.deepEqual(audio.plays, []);
  assert.equal(voice.calls.length, 0);
  assert.deepEqual(starts, [{ sentence: 0, at: 0 }]);
  assert.deepEqual(idles, []);
});

test("with no voice at all the same queue runs on the silent clock", () => {
  const { clock, starts, idles, player, say } = setup({ voice: false });
  say("One two three.");
  say("Four five.");
  player.endOfReply();
  clock.advance(10_000);
  assert.deepEqual(starts, [
    { sentence: 0, at: 0 },
    { sentence: 1, at: 3 * MS_PER_WORD },
  ]);
  assert.deepEqual(idles, [5 * MS_PER_WORD]);
  assert.equal(player.spokenSoFar(), "One two three. Four five.");
});

test("muting part-way keeps the place; unmuting brings the voice back there", async () => {
  const { clock, audio, voice, idles, player, say } = setup();
  say("One two three four.");
  say("Five six.");
  say("Seven.");
  player.endOfReply();
  await voice.resolveAll();
  clock.advance(400);
  player.setMuted(true);
  assert.equal(audio.playing, false);
  assert.equal(player.state().silent, true);
  near(player.state().time, 0.4);
  clock.advance(400);
  near(player.state().time, 0.8);
  player.setMuted(false);
  assert.equal(audio.playing, true);
  const last = audio.plays[audio.plays.length - 1];
  assert.equal(last.url, "clip:0");
  near(last.at, 0.8);
  clock.advance(10_000);
  // Nothing was lost or repeated: the reply took exactly its own length.
  assert.deepEqual(idles, [1300 + 700 + 400]);
});

test("unmuting fetches the clips of the sentences still waiting", async () => {
  const { clock, audio, voice, player, say } = setup({ muted: true });
  say("One two.");
  say("Three four.");
  say("Five six.");
  clock.advance(100);
  player.setMuted(false);
  assert.deepEqual(
    voice.calls.map((c) => c.text),
    ["Three four.", "Five six."],
  );
  await voice.resolveAll();
  clock.advance(10_000);
  // The sentence that began muted finishes on its clock; the rest are heard.
  assert.deepEqual(
    audio.plays.map((p) => [p.url, p.when]),
    [
      ["clip:0", 2 * MS_PER_WORD],
      ["clip:1", 2 * MS_PER_WORD + 700],
    ],
  );
});

test("pause holds the voice and the queue; resume carries on from the same place", async () => {
  const { clock, audio, voice, tags, starts, idles, player, say } = setup();
  const text = "One two three four.";
  say(text, { at: text.indexOf("four"), name: "four" });
  say("Five six.");
  player.endOfReply();
  await voice.resolveAll();
  clock.advance(500);
  player.pause();
  assert.equal(player.state().phase, "paused");
  assert.equal(audio.playing, false);
  clock.advance(60_000);
  near(player.state().time, 0.5);
  assert.deepEqual(tags, []);
  assert.equal(clock.pending(), 0);
  player.resume();
  assert.equal(player.state().phase, "speaking");
  const last = audio.plays[audio.plays.length - 1];
  assert.equal(last.url, "clip:0");
  near(last.at, 0.5);
  clock.advance(10_000);
  assert.deepEqual(tags, [{ name: "four", sentence: 0, at: 60_500 + 400 }]);
  assert.deepEqual(starts[1], { sentence: 1, at: 60_500 + 800 });
  assert.deepEqual(idles, [60_500 + 800 + 700]);
});

test("a sentence queued while paused waits for resume; a paused stop cuts at once", async () => {
  const { clock, voice, starts, player, say } = setup();
  player.pause();
  say("One two three.");
  say("Four.");
  await voice.resolveAll();
  clock.advance(5000);
  assert.equal(player.state().phase, "paused");
  assert.deepEqual(starts, []);
  player.resume();
  assert.deepEqual(starts, [{ sentence: 0, at: 5000 }]);
  clock.advance(450);
  player.pause();
  // "two" was being said when the class was paused: it does not count.
  assert.deepEqual(player.stop(), {
    heard: "One",
    unheard: "two three. Four.",
    cutSentence: 0,
  });
  assert.equal(player.state().sentence, undefined);
  player.resume();
  assert.equal(player.state().phase, "idle");
});

test("the pace changes the clock and the clip together", async () => {
  const silent = setup({ voice: false });
  silent.player.setRate(2);
  silent.say("One two three four.");
  silent.player.endOfReply();
  silent.clock.advance(2 * MS_PER_WORD - 1);
  assert.deepEqual(silent.idles, []);
  silent.clock.advance(1);
  assert.deepEqual(silent.idles, [2 * MS_PER_WORD]);

  const { clock, audio, voice, tags, idles, player, say } = setup();
  const text = "One two three four.";
  say(text, { at: text.indexOf("four"), name: "four" });
  player.endOfReply();
  await voice.resolveAll();
  clock.advance(300);
  player.setRate(2);
  assert.equal(audio.rate, 2);
  clock.advance(10_000);
  // 0.6 s of clip left before "four" takes 300 ms at twice the pace.
  assert.deepEqual(tags, [{ name: "four", sentence: 0, at: 600 }]);
  assert.deepEqual(idles, [300 + 500]);
});

test("endOfReply after the last sentence has ended reports idle at once; replies may overlap", async () => {
  const { clock, voice, idles, player, say } = setup();
  say("One two.");
  await voice.resolveAll();
  clock.advance(2000);
  assert.equal(player.state().phase, "idle");
  assert.deepEqual(idles, []);
  player.endOfReply();
  assert.deepEqual(idles, [2000]);

  // The next stretch arrives while this one is still being said.
  say("Three four.");
  player.endOfReply();
  await voice.resolveAll();
  clock.advance(300);
  say("Five six.");
  await voice.resolveAll();
  clock.advance(800);
  // The first of these replies ended at 2700 with more queued: no idle yet.
  assert.deepEqual(idles, [2000]);
  assert.equal(player.spokenSoFar(), "Five");
  player.endOfReply();
  clock.advance(10_000);
  assert.deepEqual(idles, [2000, 2700 + 700]);
  // Heard text is kept per reply.
  assert.equal(player.spokenSoFar(), "Five six.");
});

test("a callback may stop the player from inside a tag", async () => {
  const clock = fakeClock();
  const fired: string[] = [];
  let stopped: unknown;
  const player = createLivePlayer<Tag>({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTag(tag) {
      fired.push(tag.name);
      if (tag.name === "halt") stopped = player.stop();
    },
  });
  const text = "One two three four.";
  player.enqueue({
    text,
    tags: [
      { at: text.indexOf("two"), name: "halt" },
      { at: text.indexOf("two"), name: "same-place" },
      { at: text.indexOf("four"), name: "later" },
    ],
  });
  player.enqueue({ text: "Five.", tags: [{ at: 0, name: "dropped" }] });
  clock.advance(10_000);
  assert.deepEqual(stopped, {
    heard: "One two",
    unheard: "three four. Five.",
    cutSentence: 0,
  });
  // A tag at the place already reached still fires; later ones never do.
  assert.deepEqual(fired, ["halt", "same-place"]);
  assert.equal(player.state().phase, "idle");
});

test("destroy cancels everything and nothing is reported afterwards", async () => {
  const { clock, audio, voice, states, tags, starts, idles, player, say } =
    setup();
  const text = "One two three.";
  say(text, { at: text.indexOf("three"), name: "three" });
  say("Four five.");
  say("Six.");
  player.endOfReply();
  voice.calls[0].resolve();
  await flush();
  clock.advance(100);
  const seen = states.length;
  player.destroy();
  assert.equal(audio.playing, false);
  assert.equal(clock.pending(), 0);
  assert.equal(voice.calls[1].signal.aborted, true);
  await voice.resolveAll();
  clock.advance(10_000);
  assert.equal(states.length, seen);
  assert.deepEqual(tags, []);
  assert.deepEqual(starts, [{ sentence: 0, at: 0 }]);
  assert.deepEqual(idles, []);
  assert.equal(audio.plays.length, 1);
  // Every call is harmless afterwards.
  assert.equal(say("More."), -1);
  assert.deepEqual(player.stop(), { heard: "", unheard: "" });
  player.resume();
  player.setMuted(true);
  player.endOfReply();
  assert.equal(voice.calls.length, 3);
  assert.deepEqual(idles, []);
});

test("a failure says why: rejected, stalled or fetch", async () => {
  const fresh = setup();
  assert.equal(fresh.player.state().lastFailure, undefined);

  const rejected = setup();
  rejected.audio.broken.add("clip:0");
  rejected.say("One two three.");
  rejected.player.endOfReply();
  await rejected.voice.resolveAll();
  await flush();
  assert.equal(rejected.player.state().failures, 1);
  assert.equal(rejected.player.state().lastFailure, "rejected");

  const stalled = setup();
  stalled.audio.stuck = true;
  stalled.say("One two three.");
  stalled.player.endOfReply();
  await stalled.voice.resolveAll();
  stalled.clock.advance(LIVE_STALL_MS * 3);
  assert.equal(stalled.player.state().failures, 1);
  assert.equal(stalled.player.state().lastFailure, "stalled");

  const fetched = setup();
  fetched.say("One two three.");
  fetched.player.endOfReply();
  fetched.voice.calls[0].reject();
  await flush();
  assert.equal(fetched.player.state().failures, 1);
  assert.equal(fetched.player.state().lastFailure, "fetch");
});

// ---- streamed chunks, ducking, TTS failure ---------------------------------

import { LIVE_DUCK_LEVEL, mergeAlignmentChunks } from "../src/live-player";

/** Every character takes 0.1 s, counted from the chunk's own start. */
const chunkOf = (text: string): Alignment => ({
  chars: [...text],
  starts: [...text].map((_, i) => i / 10),
  ends: [...text].map((_, i) => (i + 1) / 10),
});

test("chunk alignments are joined with a running offset", () => {
  const merged = mergeAlignmentChunks([chunkOf("Hello "), chunkOf("you")]);
  assert.equal(merged.chars.join(""), "Hello you");
  // "you" restarts at 0 in its chunk but starts at 0.6 s in the clip.
  near(merged.starts[6], 0.6);
  near(merged.ends[8], 0.9);
  // Without the offset the second chunk would start over at zero.
  assert.ok(merged.starts[6] > merged.starts[5]);
});

test("a tag in the second chunk fires at its offset time, not at the chunk's start", async () => {
  const clock = fakeClock();
  const fired: number[] = [];
  const text = "Hello world again.";
  const player = createLivePlayer<LiveTag>({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    speak: async () => ({
      alignment: chunkOf(text),
      chunks: [chunkOf("Hello world "), chunkOf("again.")],
    }),
    onTag: () => fired.push(clock.now()),
  });
  player.enqueue({ text, tags: [{ at: 12 }] });
  await flush();
  clock.advance(1_100);
  assert.deepEqual(fired, []);
  clock.advance(100);
  assert.equal(fired.length, 1);
  assert.ok(Math.abs(fired[0] - 1_200) <= 20, `fired at ${fired[0]}`);
  player.destroy();
});

test("duck lowers the volume to 20 % and unduck restores it without pausing", () => {
  const volumes: number[] = [];
  let pauses = 0;
  const audio: LiveAudio = {
    play: () => undefined,
    pause: () => void pauses++,
    time: () => 0,
    onEnded: () => {},
    setVolume: (v) => void volumes.push(v),
  };
  const clock = fakeClock();
  const player = createLivePlayer({
    audio,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  assert.equal(LIVE_DUCK_LEVEL, 0.2);
  player.duck();
  player.unduck();
  player.duck(0.5);
  assert.deepEqual(volumes, [0.2, 1, 0.5]);
  assert.equal(pauses, 0);
  player.destroy();
  player.duck();
  assert.equal(volumes.length, 3, "nothing after destroy");
});

test("when the voice fails the sentence goes on as text and the class continues", async () => {
  const clock = fakeClock();
  const started: number[] = [];
  let idle = 0;
  const player = createLivePlayer({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    speak: async () => {
      throw new Error("tts down");
    },
    onSentenceStart: (i) => started.push(i),
    onIdle: () => void idle++,
  });
  player.enqueue({ text: "First sentence here.", tags: [] });
  player.enqueue({ text: "Second one.", tags: [] });
  player.endOfReply();
  await flush();
  const s = player.state();
  assert.equal(s.silent, true);
  assert.equal(s.lastFailure, "fetch");
  assert.deepEqual(started, [0]);
  clock.advance(10_000);
  await flush();
  assert.deepEqual(started, [0, 1], "the next sentence is still spoken");
  assert.equal(idle, 1);
  assert.equal(player.state().failures, 2);
  player.destroy();
});

import { resumeOnGesture } from "../src/live-audio";

test("the audio context is resumed on the first user gesture, then listening stops", async () => {
  const handlers = new Map<string, () => void>();
  const target = {
    addEventListener: (type: string, fn: () => void) =>
      void handlers.set(type, fn),
    removeEventListener: (type: string) => void handlers.delete(type),
  };
  let resumes = 0;
  const context = {
    state: "suspended",
    async resume() {
      resumes++;
      if (resumes === 1) throw new Error("not allowed yet");
      this.state = "running";
    },
  };
  let resumed = 0;
  resumeOnGesture(context, target, () => void resumed++);
  assert.equal(resumes, 0, "nothing is resumed before a gesture");
  handlers.get("pointerdown")?.();
  await flush();
  assert.equal(resumes, 1);
  assert.ok(handlers.size > 0, "a refused resume keeps listening");
  handlers.get("keydown")?.();
  await flush();
  assert.equal(resumes, 2);
  assert.equal(resumed, 1);
  assert.equal(handlers.size, 0);
});
