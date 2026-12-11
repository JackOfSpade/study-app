import assert from "node:assert/strict";
import test from "node:test";
import {
  NOTICE_SHOWN_MS,
  SPEEDS,
  createNoticeGate,
  createAudioSpeaker,
  createSilentSpeaker,
  micHandLowering,
  micStopsClass,
  voiceSounding,
} from "../src/classroom-view";

/** A clock and a timer list the test moves by hand. */
function fakeClock() {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      t += ms;
      for (const x of [...timers])
        if (x.at <= t) {
          timers.splice(timers.indexOf(x), 1);
          x.fn();
        }
    },
    pending: () => timers.length,
  };
}

test("the speeds offered are 0.75x to 2x and include normal speed", () => {
  assert.deepEqual([...SPEEDS], [0.75, 1, 1.25, 1.5, 2]);
});

test("the silent clock runs at the set speed and the end comes sooner", () => {
  const c = fakeClock();
  const s = createSilentSpeaker(c.now, c.setTimer, c.clearTimer);
  let ended = 0;
  s.onEnded(() => ended++);
  void s.load(undefined, 10);
  s.setRate(2);
  s.play(0);
  c.advance(2000);
  assert.equal(s.time(), 4);
  c.advance(2999);
  assert.equal(ended, 0);
  c.advance(1);
  assert.equal(ended, 1);
  assert.equal(s.time(), 10);
});

test("changing the speed mid-way keeps the time already played", () => {
  const c = fakeClock();
  const s = createSilentSpeaker(c.now, c.setTimer, c.clearTimer);
  let ended = 0;
  s.onEnded(() => ended++);
  void s.load(undefined, 10);
  s.play(0);
  c.advance(4000);
  assert.equal(s.time(), 4);
  s.setRate(2);
  assert.equal(s.time(), 4);
  c.advance(1000);
  assert.equal(s.time(), 6);
  // 4 seconds left at 2x: the end is 2 seconds away, not 6.
  c.advance(1999);
  assert.equal(ended, 0);
  c.advance(1);
  assert.equal(ended, 1);
});

test("a slow speed stretches time and pausing holds it", () => {
  const c = fakeClock();
  const s = createSilentSpeaker(c.now, c.setTimer, c.clearTimer);
  void s.load(undefined, 10);
  s.setRate(0.75);
  s.play(2);
  c.advance(4000);
  assert.equal(s.time(), 5);
  s.pause();
  c.advance(5000);
  assert.equal(s.time(), 5);
  assert.equal(c.pending(), 0);
  assert.equal(s.rate(), 0.75);
});

test("a clip load that was replaced never takes over the speaker", async () => {
  const listeners = new Map<string, Set<() => void>>();
  const audio = {
    src: "",
    currentTime: 0,
    pause() {},
    load() {},
    play: () => Promise.resolve(),
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };
  const c = fakeClock();
  const speaker = createAudioSpeaker(
    audio as unknown as HTMLAudioElement,
    createSilentSpeaker(c.now, c.setTimer, c.clearTimer),
  );
  const first = speaker.load("blob:a", 5);
  await Promise.resolve();
  await Promise.resolve();
  // Replaced by a silent clip while the first is still loading.
  await speaker.load(undefined, 3);
  await first;
  for (const fn of listeners.get("canplay") ?? []) fn();
  audio.currentTime = 99;
  speaker.play(0);
  assert.equal(speaker.time() < 99, true);
  assert.equal(listeners.get("canplay")?.size ?? 0, 0);
});

test("the mic's echo guard follows the voice, checks and reviews included", () => {
  const on = (phase: string, speaking?: boolean, muted = false) =>
    voiceSounding({ phase, speaking, muted } as Parameters<
      typeof voiceSounding
    >[0]);
  assert.equal(on("check", true), true, "a check's prompt being read");
  assert.equal(on("review", true), true, "a verdict being read");
  assert.equal(on("hand", true), true, "the word a raised hand lets finish");
  assert.equal(on("check", false), false, "a check waiting in silence");
  assert.equal(on("playing", false), false, "the pause between slides");
  assert.equal(on("check", true, true), false, "the voice is off");
  // A player that does not say: the phases that always speak.
  assert.equal(on("playing"), true);
  assert.equal(on("teacher"), true);
  assert.equal(on("check"), false);
});

test("speech heard in a check or a review does not stop the teacher", () => {
  assert.equal(micStopsClass("check"), false);
  assert.equal(micStopsClass("review"), false);
  for (const phase of ["playing", "teacher", "loading", "hand"] as const)
    assert.equal(micStopsClass(phase), true, phase);
});

test("a hand the mic raised is lowered only when nothing else is pending", () => {
  const mic = { raisedByMic: true, learnerAsked: false, pending: false };
  const at = (phase: string, thread = false) =>
    ({ phase, thread }) as Parameters<typeof micHandLowering>[0];
  assert.equal(micHandLowering(at("hand"), mic), "lower");
  assert.equal(micHandLowering(at("asking"), mic), "lower");
  assert.equal(micHandLowering(at("asking", true), mic), "teacher");
  assert.equal(micHandLowering(at("playing"), mic), undefined);
  assert.equal(micHandLowering(at("check"), mic), undefined);
  assert.equal(micHandLowering(undefined, mic), undefined);
  assert.equal(
    micHandLowering(at("asking"), { ...mic, raisedByMic: false }),
    undefined,
    "the learner's own hand stays up",
  );
  assert.equal(
    micHandLowering(at("asking"), { ...mic, pending: true }),
    undefined,
  );
});

test("a hand the mic asked for while a slide loads is withdrawn, not the learner's", () => {
  const at = { phase: "loading", thread: false } as Parameters<
    typeof micHandLowering
  >[0];
  const mic = { raisedByMic: true, learnerAsked: false, pending: false };
  assert.equal(micHandLowering(at, mic), "lower");
  assert.equal(micHandLowering(at, { ...mic, learnerAsked: true }), undefined);
  assert.equal(micHandLowering(at, { ...mic, raisedByMic: false }), undefined);
});

test("a notice shows for about six seconds, once, then never again", () => {
  const c = fakeClock();
  let expired = 0;
  const gate = createNoticeGate(
    () => expired++,
    NOTICE_SHOWN_MS,
    c.setTimer,
    c.clearTimer,
  );
  assert.equal(NOTICE_SHOWN_MS, 6000);
  assert.equal(gate.show("Voice off"), "Voice off");
  // Renders in between keep showing it and do not restart the clock.
  c.advance(3000);
  assert.equal(gate.show("Voice off"), "Voice off");
  c.advance(2999);
  assert.equal(expired, 0);
  c.advance(1);
  assert.equal(expired, 1);
  assert.equal(gate.show("Voice off"), "", "hidden after its time");
  // The same text never comes back, even after it went away and returned.
  assert.equal(gate.show(""), "");
  assert.equal(gate.show("Voice off"), "");
  assert.equal(c.pending(), 0);
});

test("a different notice text shows again for its own six seconds", () => {
  const c = fakeClock();
  let expired = 0;
  const gate = createNoticeGate(
    () => expired++,
    NOTICE_SHOWN_MS,
    c.setTimer,
    c.clearTimer,
  );
  assert.equal(gate.show("A"), "A");
  c.advance(2000);
  // A new text replaces the first and gets a full six seconds.
  assert.equal(gate.show("B"), "B");
  c.advance(5999);
  assert.equal(expired, 0);
  assert.equal(gate.show("B"), "B");
  c.advance(1);
  assert.equal(expired, 1);
  assert.equal(gate.show("A"), "", "A was already shown");
  assert.equal(gate.show("C"), "C");
  assert.equal(c.pending(), 1);
});

test("destroying the notice gate clears its timer", () => {
  const c = fakeClock();
  let expired = 0;
  const gate = createNoticeGate(
    () => expired++,
    NOTICE_SHOWN_MS,
    c.setTimer,
    c.clearTimer,
  );
  gate.show("A");
  assert.equal(c.pending(), 1);
  gate.destroy();
  assert.equal(c.pending(), 0);
  c.advance(NOTICE_SHOWN_MS * 2);
  assert.equal(expired, 0);
  assert.equal(gate.show("B"), "");
});
