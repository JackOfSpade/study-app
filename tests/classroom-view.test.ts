import assert from "node:assert/strict";
import test from "node:test";
import { SPEEDS, createSilentSpeaker } from "../src/classroom-view";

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
