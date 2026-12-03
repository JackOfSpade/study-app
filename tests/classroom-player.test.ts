import assert from "node:assert/strict";
import test from "node:test";
import { parseScript } from "../scripts/lib/classroom-schema.mjs";
import type {
  ClassroomDeck,
  TeacherReply,
} from "../scripts/lib/classroom-schema.mjs";
import {
  VOICE_NOTICE,
  createPlayer,
  TEACHER_ERROR,
} from "../src/classroom-player";
import type {
  PlayerDeps,
  PlayerState,
  Speaker,
  TurnRequest,
} from "../src/classroom-player";
import {
  alignToSpoken,
  heardSplit,
  resumeTime,
  revealTimes,
  silentAlignment,
  spokenWords,
  stopTime,
} from "../src/classroom-timing";
import type { Alignment } from "../src/classroom-types";

const prose = (text: string) => ({ kind: "prose", text });
const DECK = {
  v: 1,
  title: "Arrays",
  summary: "About arrays.",
  minutes: 5,
  slides: [
    {
      id: "s0",
      title: "Welcome",
      blocks: [prose("First block."), prose("Second block.")],
      script:
        "Welcome to this class. [[show 0]]This first block explains the idea. [[show 1]]This second block shows an example. That is all for now.",
    },
    {
      id: "s1",
      title: "A short check",
      blocks: [prose("Only block.")],
      script: "Now a second slide. [[show 0]]Here is its only block.",
      check: {
        kind: "short",
        prompt: "What is the idea?",
        answer: "The idea is X.",
      },
    },
    {
      id: "s2",
      title: "A choice",
      blocks: [prose("Third block.")],
      script: "Third slide intro. [[show 0]]Third block.",
      check: {
        kind: "choice",
        prompt: "Pick one.",
        options: [
          { id: "a", text: "Alpha" },
          { id: "b", text: "Beta" },
        ],
        correctId: "a",
        answer: "Alpha is right.",
      },
    },
    {
      id: "s3",
      title: "Last",
      blocks: [prose("Done.")],
      script: "Last slide. [[show 0]]Done.",
    },
  ],
} as unknown as ClassroomDeck;

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeSpeaker implements Speaker {
  loads: { url: string | undefined; duration: number }[] = [];
  plays: number[] = [];
  playing = false;
  t = 0;
  private ended: (() => void) | undefined;
  load(url: string | undefined, duration: number) {
    this.loads.push({ url, duration });
    this.t = 0;
    this.playing = false;
    return Promise.resolve();
  }
  play(from: number) {
    this.t = from;
    this.playing = true;
    this.plays.push(from);
  }
  pause() {
    this.playing = false;
  }
  time() {
    return this.t;
  }
  onEnded(cb: () => void) {
    this.ended = cb;
  }
  end() {
    this.playing = false;
    this.ended?.();
  }
}

function fakeTimers() {
  let id = 0;
  const list = new Map<number, { fn: () => void; ms: number }>();
  return {
    setTimer(fn: () => void, ms: number) {
      id++;
      list.set(id, { fn, ms });
      return id;
    },
    clearTimer(i: number) {
      list.delete(i);
    },
    pending: () => [...list.values()],
    /** Runs every timer that is pending now, once. */
    fire() {
      for (const [k, timer] of [...list]) {
        if (!list.has(k)) continue;
        list.delete(k);
        timer.fn();
      }
    },
  };
}

function fakeTeacher() {
  const requests: TurnRequest[] = [];
  const calls: {
    resolve(r: TeacherReply): void;
    reject(e: Error): void;
  }[] = [];
  return {
    requests,
    fn(request: TurnRequest) {
      requests.push(request);
      return new Promise<TeacherReply>((resolve, reject) => {
        calls.push({ resolve, reject });
      });
    },
    reply: (r: TeacherReply) => calls[calls.length - 1].resolve(r),
    fail: () => calls[calls.length - 1].reject(new Error("down")),
  };
}

/** The voice's clips are timed at 200 ms a word, unlike the silent 390 ms. */
const VOICE_MS = 200;
const clipFor = (text: string): { url: string; alignment: Alignment } => ({
  url: `clip:${text}`,
  alignment: silentAlignment(text, VOICE_MS),
});

function setup(
  over: Partial<PlayerDeps> & { voice?: PlayerDeps["voice"] } = {},
) {
  const speaker = new FakeSpeaker();
  const timers = fakeTimers();
  const teacher = fakeTeacher();
  const states: PlayerState[] = [];
  const progress: { slide: number; checks: Record<string, string> }[] = [];
  const player = createPlayer({
    deck: DECK,
    speaker,
    voice: undefined,
    teacher: teacher.fn,
    now: () => 0,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onChange: (s) => states.push(s),
    onProgress: (slide, checks) => progress.push({ slide, checks }),
    ...over,
  });
  return {
    player,
    speaker,
    timers,
    teacher,
    states,
    progress,
    last: () => states[states.length - 1],
  };
}

/** What the player computes for slide `i` spoken with `ms` per word. */
function expectedClip(i: number, ms?: number) {
  const { spoken, marks } = parseScript(DECK.slides[i].script);
  const alignment = silentAlignment(spoken, ms);
  const times = alignToSpoken(spoken, alignment);
  const words = spokenWords(spoken, times, alignment);
  return { spoken, times, words, reveal: revealTimes(marks, times) };
}

const spokenVoice = () => ({
  speak: (text: string) => Promise.resolve(clipFor(text)),
});

/** Raises a hand in the middle of word `w` and lets the word finish. */
async function handAtWord(
  ctx: ReturnType<typeof setup>,
  clip: ReturnType<typeof expectedClip>,
  w: number,
) {
  const word = clip.words[w];
  ctx.speaker.t = (word.start + word.end) / 2;
  ctx.timers.fire();
  ctx.player.raiseHand();
  return word;
}

/** Raises a hand mid-word and lets the word finish; returns where it stopped. */
async function interrupt(
  ctx: ReturnType<typeof setup>,
  clip: ReturnType<typeof expectedClip>,
  w: number,
) {
  const word = await handAtWord(ctx, clip, w);
  assert.equal(ctx.player.state().phase, "hand");
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  return word.end;
}

/** A word index late enough that block 0 has been revealed. */
const afterFirstReveal = (clip: ReturnType<typeof expectedClip>) =>
  clip.words.findIndex((w) => w.start >= (clip.reveal.get(0) ?? 0)) + 2;

test("blocks reveal at their mark times and not before", async () => {
  const spoken: string[] = [];
  const ctx = setup({
    voice: {
      speak(text) {
        spoken.push(text);
        return Promise.resolve(clipFor(text));
      },
    },
  });
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0, VOICE_MS);
  const t0 = clip.reveal.get(0) as number;
  const t1 = clip.reveal.get(1) as number;
  assert.ok(t0 > 0 && t1 > t0);
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.loads[0].url, `clip:${clip.spoken}`);
  assert.deepEqual(ctx.player.state().revealed, []);
  ctx.speaker.t = t0 - 0.01;
  ctx.timers.fire();
  assert.deepEqual(ctx.player.state().revealed, []);
  ctx.speaker.t = t0;
  ctx.timers.fire();
  assert.deepEqual(ctx.player.state().revealed, [0]);
  ctx.speaker.t = t1 - 0.01;
  ctx.timers.fire();
  assert.deepEqual(ctx.player.state().revealed, [0]);
  ctx.speaker.t = t1;
  ctx.timers.fire();
  assert.deepEqual(ctx.player.state().revealed, [0, 1]);
  ctx.speaker.t = 0;
  ctx.timers.fire();
  assert.deepEqual(ctx.player.state().revealed, [0, 1]);
  // The next slide's narration is requested while this one plays.
  assert.equal(spoken[1], expectedClip(1).spoken);
});

test("captions show the current sentence with the spoken word", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  ctx.speaker.t = clip.words[1].start + 0.01;
  ctx.timers.fire();
  const caption = ctx.player.state().captionWords;
  assert.deepEqual(
    caption.map((w) => w.text),
    ["Welcome", "to", "this", "class."],
  );
  assert.deepEqual(
    caption.map((w) => w.state),
    ["said", "now", "next", "next"],
  );
});

test("raiseHand mid-word pauses at the word end and sends what was heard", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const word = await handAtWord(ctx, clip, 4);
  assert.equal(ctx.player.state().phase, "hand");
  assert.ok(ctx.speaker.playing, "the word is still being said");
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.speaker.playing, false);
  const asked = ctx.player.ask("  What is a block?  ");
  await flush();
  const request = ctx.teacher.requests[0];
  const split = heardSplit(clip.spoken, clip.words, word.end);
  assert.ok(split.heard && split.unheard);
  assert.equal(request.kind, "question");
  assert.equal(request.heard, split.heard);
  assert.equal(request.unheard, split.unheard);
  assert.equal(request.learner, "What is a block?");
  assert.equal(request.deck.title, "Arrays");
  assert.equal(request.slide.id, "s0");
  assert.deepEqual(request.history, []);
  assert.equal(ctx.player.state().phase, "teacher");
  ctx.teacher.reply({ text: "A block is a part.", resume: "continue" });
  await asked;
});

test("a continue reply resumes at the sentence start and keeps reveals", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const w = afterFirstReveal(clip);
  const stopT = await interrupt(ctx, clip, w);
  assert.deepEqual(ctx.player.state().revealed, [0]);
  const asked = ctx.player.ask("Why?");
  ctx.teacher.reply({ text: "Because it helps.", resume: "continue" });
  await asked;
  await flush();
  assert.equal(ctx.player.state().phase, "teacher");
  assert.equal(ctx.player.state().teacherText, "Because it helps.");
  ctx.speaker.end();
  await flush();
  const state = ctx.player.state();
  assert.equal(state.phase, "playing");
  assert.equal(state.teacherText, undefined);
  const from = resumeTime(clip.spoken, clip.words, clip.times, stopT);
  assert.ok(from < stopT);
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], from);
  assert.equal(ctx.speaker.loads.length, 3);
  assert.equal(ctx.speaker.loads[2].duration, ctx.speaker.loads[0].duration);
  assert.deepEqual(state.revealed, [0]);
  assert.deepEqual(
    state.history.map((h) => h.role),
    ["learner", "teacher"],
  );
});

test("a repeat-slide reply restarts the slide and resets reveals", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  await interrupt(ctx, clip, afterFirstReveal(clip));
  assert.deepEqual(ctx.player.state().revealed, [0]);
  const asked = ctx.player.ask("I am lost.");
  ctx.teacher.reply({ text: "Let us start again.", resume: "repeat-slide" });
  await asked;
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], 0);
  assert.deepEqual(ctx.player.state().revealed, []);
});

test("cancelHand resumes narration from the resume point", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const stopT = await interrupt(ctx, clip, afterFirstReveal(clip));
  ctx.player.cancelHand();
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(
    ctx.speaker.plays[ctx.speaker.plays.length - 1],
    resumeTime(clip.spoken, clip.words, clip.times, stopT),
  );
  assert.equal(ctx.teacher.requests.length, 0);
});

test("a raised hand cancelled before the word ends keeps playing", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await handAtWord(ctx, expectedClip(0), 4);
  ctx.player.cancelHand();
  assert.equal(ctx.player.state().phase, "playing");
  assert.ok(ctx.speaker.playing);
});

test("a hand raised on the teacher's reply is told what of the reply was heard", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  await interrupt(ctx, clip, 2);
  const asked = ctx.player.ask("First?");
  const reply = "One two three four five six seven.";
  ctx.teacher.reply({ text: reply, resume: "continue" });
  await asked;
  await flush();
  const alignment = silentAlignment(reply);
  const times = alignToSpoken(reply, alignment);
  const words = spokenWords(reply, times, alignment);
  ctx.speaker.t = (words[2].start + words[2].end) / 2;
  ctx.timers.fire();
  ctx.player.raiseHand();
  assert.equal(ctx.player.state().phase, "hand");
  const stopT = stopTime(words, ctx.speaker.t);
  ctx.speaker.t = stopT;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  const again = ctx.player.ask("Again?");
  await flush();
  const split = heardSplit(reply, words, stopT);
  const request = ctx.teacher.requests[1];
  assert.equal(request.heard, split.heard);
  assert.equal(request.unheard, split.unheard);
  assert.equal(request.history.length, 2);
  ctx.teacher.reply({ text: "Fine.", resume: "continue" });
  await again;
});

test("raiseHand while paused goes straight to asking", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  ctx.speaker.t = clip.words[3].end;
  ctx.timers.fire();
  ctx.player.pause();
  ctx.player.raiseHand();
  assert.equal(ctx.player.state().phase, "asking");
  const asked = ctx.player.ask("Pardon?");
  await flush();
  const split = heardSplit(clip.spoken, clip.words, clip.words[3].end);
  assert.equal(ctx.teacher.requests[0].heard, split.heard);
  assert.equal(ctx.teacher.requests[0].unheard, split.unheard);
  ctx.teacher.reply({ text: "Sure.", resume: "continue" });
  await asked;
});

test("a failing teacher call returns to asking with an error", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const asked = ctx.player.ask("Hello?");
  ctx.teacher.fail();
  await asked;
  const state = ctx.player.state();
  assert.equal(state.phase, "asking");
  assert.equal(state.error, TEACHER_ERROR);
  assert.deepEqual(state.history, []);
  const again = ctx.player.ask("Hello?");
  ctx.teacher.reply({ text: "Hi.", resume: "continue" });
  await again;
  assert.equal(ctx.player.state().error, undefined);
  assert.equal(ctx.player.state().history.length, 2);
});

test("pause and resume keep the time", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  ctx.speaker.t = 1.234;
  ctx.timers.fire();
  ctx.player.pause();
  assert.equal(ctx.player.state().phase, "paused");
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.timers.pending().length, 0);
  ctx.player.resume();
  assert.equal(ctx.player.state().phase, "playing");
  assert.ok(ctx.speaker.playing);
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], 1.234);
  assert.equal(ctx.timers.pending().length, 1);
  ctx.player.togglePause();
  assert.equal(ctx.player.state().phase, "paused");
  ctx.player.togglePause();
  assert.equal(ctx.player.state().phase, "playing");
});

test("a check slide goes check, judging, review, and shows the answer only after", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  assert.equal(ctx.player.state().slide, 1);
  ctx.speaker.end();
  await flush();
  let state = ctx.player.state();
  assert.equal(state.phase, "check");
  assert.equal(state.check?.prompt, "What is the idea?");
  assert.equal(state.check?.kind, "short");
  assert.equal(state.check?.answer, undefined);
  assert.equal(state.teacherText, "What is the idea?");
  const answered = ctx.player.answerCheck("  A thing  ");
  await flush();
  state = ctx.player.state();
  assert.equal(state.phase, "judging");
  assert.equal(state.check?.answer, undefined);
  const request = ctx.teacher.requests[0];
  assert.equal(request.kind, "check");
  assert.equal(request.learner, "A thing");
  assert.deepEqual(request.check, DECK.slides[1].check);
  ctx.teacher.reply({ text: "Good.", resume: "continue", verdict: "right" });
  await answered;
  state = ctx.player.state();
  assert.equal(state.phase, "review");
  assert.equal(state.check?.answer, "The idea is X.");
  assert.equal(state.check?.verdict, "right");
  assert.deepEqual(state.checks, { s1: "right" });
  assert.deepEqual(ctx.progress[ctx.progress.length - 1].checks, {
    s1: "right",
  });
  ctx.player.continueAfterCheck();
  await flush();
  assert.equal(ctx.player.state().slide, 2);
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().check?.options?.length, 2);
  const picked = ctx.player.answerCheck({ choice: "b" });
  await flush();
  const choice = ctx.teacher.requests[1];
  assert.equal(choice.learner, "Beta");
  assert.deepEqual(choice.check, DECK.slides[2].check);
  assert.equal(choice.history.length, 2);
  ctx.teacher.reply({
    text: "Not quite.",
    resume: "continue",
    verdict: "not-yet",
  });
  await picked;
  assert.deepEqual(ctx.player.state().checks, { s1: "right", s2: "not-yet" });
});

test("a failing judge returns to the check with the answer still hidden", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  const answered = ctx.player.answerCheck("x");
  ctx.teacher.fail();
  await answered;
  const state = ctx.player.state();
  assert.equal(state.phase, "check");
  assert.equal(state.error, TEACHER_ERROR);
  assert.equal(state.check?.answer, undefined);
  assert.deepEqual(state.checks, {});
});

test("skipCheck records skipped and reveals the answer", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  ctx.player.skipCheck();
  const state = ctx.player.state();
  assert.equal(state.phase, "review");
  assert.deepEqual(state.checks, { s1: "skipped" });
  assert.equal(state.check?.answer, "The idea is X.");
  assert.equal(state.check?.verdict, "skipped");
  assert.equal(ctx.teacher.requests.length, 0);
});

test("next on an unanswered check records skipped and moves on", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  await ctx.player.next();
  await flush();
  assert.equal(ctx.player.state().slide, 2);
  assert.deepEqual(ctx.player.state().checks, { s1: "skipped" });
});

test("next on a slide without a check records nothing, and back returns", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await ctx.player.next();
  await flush();
  assert.equal(ctx.player.state().slide, 1);
  assert.deepEqual(ctx.player.state().checks, {});
  ctx.speaker.t = 99;
  await ctx.player.back();
  await flush();
  const state = ctx.player.state();
  assert.equal(state.slide, 0);
  assert.deepEqual(state.revealed, []);
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], 0);
});

test("a failing voice falls back to silent with a notice", async () => {
  const ctx = setup({
    voice: { speak: () => Promise.reject(new Error("no")) },
  });
  await ctx.player.start();
  await flush();
  const state = ctx.player.state();
  assert.equal(state.notice, VOICE_NOTICE);
  assert.equal(state.notice, "The voice is unavailable; captions continue.");
  assert.equal(state.phase, "playing");
  assert.equal(ctx.speaker.loads[0].url, undefined);
  const { spoken } = expectedClip(0);
  assert.equal(
    ctx.speaker.loads[0].duration,
    Math.max(...silentAlignment(spoken).ends),
  );
  ctx.speaker.end();
  await flush();
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.player.state().slide, 1);
});

test("muting switches to silent captions at the same word", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const voiced = expectedClip(0, VOICE_MS);
  const silent = expectedClip(0);
  ctx.speaker.t = (voiced.words[5].start + voiced.words[5].end) / 2;
  ctx.timers.fire();
  ctx.player.setMuted(true);
  await flush();
  assert.equal(ctx.player.state().muted, true);
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.loads[ctx.speaker.loads.length - 1].url, undefined);
  const at = ctx.speaker.plays[ctx.speaker.plays.length - 1];
  assert.ok(
    Math.abs(at - (silent.words[5].start + silent.words[5].end) / 2) < 1e-6,
  );
});

test("the class is finished after the last slide", async () => {
  const ctx = setup({ startSlide: 3 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.ok(ctx.timers.pending().some((t) => t.ms === 600));
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.player.state().phase, "finished");
  assert.equal(ctx.progress[ctx.progress.length - 1].slide, 3);
});

test("history sent to the teacher is capped at six turns", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  for (let i = 0; i < 5; i++) {
    ctx.player.pause();
    ctx.player.raiseHand();
    const asked = ctx.player.ask(`q${i}`);
    await flush();
    ctx.teacher.reply({ text: `a${i}`, resume: "continue" });
    await asked;
    await flush();
    ctx.speaker.end();
    await flush();
    assert.equal(ctx.player.state().phase, "playing");
  }
  assert.deepEqual(ctx.teacher.requests[3].history.length, 6);
  assert.deepEqual(
    ctx.teacher.requests[4].history.map((h) => h.text),
    ["q1", "a1", "q2", "a2", "q3", "a3"],
  );
  assert.equal(ctx.player.state().history.length, 10);
});

test("destroy stops the speaker and the timers", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  ctx.player.destroy();
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.timers.pending().length, 0);
});
