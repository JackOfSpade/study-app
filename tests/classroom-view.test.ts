import assert from "node:assert/strict";
import test from "node:test";
import {
  SPEEDS,
  createAudioSpeaker,
  createSilentSpeaker,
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
