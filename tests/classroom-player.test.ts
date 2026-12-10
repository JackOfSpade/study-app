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
  settleMs,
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
  MS_PER_WORD,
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
  assert.equal(
    state.notice,
    "The voice is unavailable; the class continues without it.",
  );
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
  assert.ok(
    ctx.timers
      .pending()
      .some((t) => t.ms >= settleMs(0) && t.ms <= settleMs(3)),
  );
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

test("seek to another slide starts at sec with earlier blocks revealed", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0, VOICE_MS);
  const t1 = clip.reveal.get(1) as number;
  assert.ok(t1 > (clip.reveal.get(0) as number));
  // Slide 0 has two blocks; seek to just after the second one is revealed.
  const other = ctx.player.goTo(1);
  await other;
  await flush();
  ctx.speaker.plays.length = 0;
  await ctx.player.seek(0, t1);
  await flush();
  const state = ctx.player.state();
  assert.equal(state.slide, 0);
  assert.equal(state.phase, "playing");
  assert.deepEqual(state.revealed, [0, 1]);
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], t1);
  // The block revealed after t1 on a later slide stays hidden before its time.
  const next = expectedClip(1, VOICE_MS);
  const at = next.reveal.get(0) as number;
  await ctx.player.seek(1, at - 0.01);
  await flush();
  assert.equal(ctx.player.state().slide, 1);
  assert.deepEqual(ctx.player.state().revealed, []);
});

test("seek on the current slide while paused stays paused at sec", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0, VOICE_MS);
  const t1 = clip.reveal.get(1) as number;
  ctx.speaker.t = 0.1;
  ctx.player.pause();
  assert.equal(ctx.player.state().phase, "paused");
  const loads = ctx.speaker.loads.length;
  const plays = ctx.speaker.plays.length;
  await ctx.player.seek(0, t1);
  await flush();
  const state = ctx.player.state();
  assert.equal(state.phase, "paused");
  assert.equal(state.time, t1);
  assert.deepEqual(state.revealed, [0, 1]);
  assert.equal(ctx.speaker.loads.length, loads, "no reload");
  assert.equal(ctx.speaker.plays.length, plays, "no new play while paused");
  assert.equal(ctx.speaker.playing, false);
  ctx.player.resume();
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], t1);
});

test("seek on the current slide is ignored during a check", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await ctx.player.goTo(1);
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  const before = ctx.speaker.plays.length;
  const time = ctx.player.state().time;
  await ctx.player.seek(1, 0.5);
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  assert.equal(ctx.player.state().slide, 1);
  assert.equal(ctx.player.state().time, time);
  assert.equal(ctx.speaker.plays.length, before);
  // A different slide still closes the check, exactly like goTo.
  await ctx.player.seek(0, 0);
  await flush();
  assert.equal(ctx.player.state().slide, 0);
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.player.state().check, undefined);
});

test("slideDurations estimate from spoken words, then the real duration", async () => {
  const ctx = setup({ voice: spokenVoice() });
  const words = (i: number) =>
    parseScript(DECK.slides[i].script).spoken.match(/\S+/gu)?.length ?? 0;
  const estimate = ctx.player.state().slideDurations;
  assert.equal(estimate.length, DECK.slides.length);
  DECK.slides.forEach((_, i) =>
    assert.ok(Math.abs(estimate[i] - (words(i) * MS_PER_WORD) / 1000) < 1e-9),
  );
  // snapshot() hands out a copy.
  estimate[0] = 999;
  assert.notEqual(ctx.player.state().slideDurations[0], 999);
  await ctx.player.start();
  await flush();
  const real = ctx.player.state().slideDurations;
  assert.equal(real[0], ctx.speaker.loads[0].duration);
  assert.notEqual(real[0], (words(0) * MS_PER_WORD) / 1000);
  // The slide not yet loaded keeps its estimate (it may be prefetched only).
  assert.ok(real[3] > 0);
});

test("revealAt and narrationEnd describe the current slide's clip", async () => {
  const ctx = setup({ voice: spokenVoice() });
  // Before the clip loads: no marks known, the estimated duration.
  const first = ctx.player.state();
  assert.deepEqual(first.revealAt, [null, null]);
  assert.equal(first.narrationEnd, first.slideDurations[0]);
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0, VOICE_MS);
  const state = ctx.player.state();
  assert.deepEqual(state.revealAt, [
    clip.reveal.get(0) as number,
    clip.reveal.get(1) as number,
  ]);
  assert.ok((state.revealAt[0] as number) < (state.revealAt[1] as number));
  assert.equal(state.narrationEnd, ctx.speaker.loads[0].duration);
  assert.equal(state.narrationEnd, state.slideDurations[0]);
  assert.ok(state.narrationEnd > (state.revealAt[1] as number));
  // The latest change the view saw carries them too.
  assert.deepEqual(ctx.last().revealAt, state.revealAt);
  // A slide change replaces them with the new slide's.
  await ctx.player.goTo(1);
  await flush();
  const next = expectedClip(1, VOICE_MS);
  assert.deepEqual(ctx.player.state().revealAt, [next.reveal.get(0)]);
  assert.equal(
    ctx.player.state().narrationEnd,
    Math.max(...silentAlignment(next.spoken, VOICE_MS).ends),
  );
});

test("revealAt and narrationEnd follow the silent rebase when muted", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const voiced = ctx.player.state();
  ctx.player.setMuted(true);
  await flush();
  const silent = expectedClip(0);
  const state = ctx.player.state();
  assert.deepEqual(state.revealAt, [
    silent.reveal.get(0) as number,
    silent.reveal.get(1) as number,
  ]);
  assert.notDeepEqual(state.revealAt, voiced.revealAt);
  assert.equal(state.narrationEnd, state.slideDurations[0]);
  assert.notEqual(state.narrationEnd, voiced.narrationEnd);
  assert.equal(
    state.narrationEnd,
    Math.max(...silentAlignment(silent.spoken).ends),
  );
});

test("silent narration still reports revealAt for the slide's blocks", async () => {
  const ctx = setup({ voice: undefined });
  await ctx.player.start();
  await flush();
  await ctx.player.goTo(3);
  await flush();
  const state = ctx.player.state();
  assert.equal(state.revealAt.length, 1);
  assert.equal(state.revealAt[0], expectedClip(3).reveal.get(0));
});

test("a seek to another slide while paused stays paused at the time", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  ctx.speaker.t = 0.1;
  ctx.player.pause();
  assert.equal(ctx.player.state().phase, "paused");
  const plays = ctx.speaker.plays.length;
  const clip = expectedClip(1, VOICE_MS);
  const t1 = clip.reveal.get(0) as number;
  await ctx.player.seek(1, t1);
  await flush();
  const state = ctx.player.state();
  assert.equal(state.slide, 1);
  assert.equal(state.phase, "paused");
  assert.equal(state.time, t1);
  assert.deepEqual(state.revealed, [0]);
  assert.equal(ctx.speaker.plays.length, plays, "nothing started playing");
  assert.equal(ctx.speaker.playing, false);
  assert.equal(
    ctx.speaker.loads[ctx.speaker.loads.length - 1].url,
    `clip:${clip.spoken}`,
  );
  ctx.player.resume();
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], t1);
});

test("unmuting restores the real narration at the same word", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const voiced = expectedClip(0, VOICE_MS);
  const silent = expectedClip(0);
  ctx.speaker.t = (voiced.words[5].start + voiced.words[5].end) / 2;
  ctx.timers.fire();
  ctx.player.setMuted(true);
  await flush();
  assert.equal(ctx.speaker.loads[ctx.speaker.loads.length - 1].url, undefined);
  ctx.speaker.t = (silent.words[8].start + silent.words[8].end) / 2;
  ctx.timers.fire();
  ctx.player.setMuted(false);
  await flush();
  const last = ctx.speaker.loads[ctx.speaker.loads.length - 1];
  assert.equal(last.url, `clip:${voiced.spoken}`, "real audio is back");
  assert.equal(ctx.player.state().muted, false);
  assert.equal(ctx.player.state().phase, "playing");
  const at = ctx.speaker.plays[ctx.speaker.plays.length - 1];
  assert.ok(
    Math.abs(at - (voiced.words[8].start + voiced.words[8].end) / 2) < 1e-6,
    "resumes at the same word",
  );
});

test("unmuting while paused brings the voice back on resume", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  ctx.player.setMuted(true);
  await flush();
  ctx.player.pause();
  ctx.player.setMuted(false);
  await flush();
  assert.equal(ctx.player.state().phase, "paused");
  ctx.player.resume();
  await flush();
  assert.equal(
    ctx.speaker.loads[ctx.speaker.loads.length - 1].url,
    `clip:${expectedClip(0, VOICE_MS).spoken}`,
  );
  assert.equal(ctx.player.state().phase, "playing");
});

test("the first two slides are warmed when the deck arrives, bounded and never repeated", async () => {
  const asked: string[] = [];
  const ctx = setup({
    startSlide: 1,
    voice: {
      speak(text) {
        asked.push(text);
        return new Promise(() => undefined);
      },
    },
  });
  assert.deepEqual(asked, [expectedClip(1).spoken, expectedClip(2).spoken]);
  void ctx.player.start();
  await flush();
  // Slide 1's own clip is requested too; slide 3 is two ahead but the cap of
  // in-flight look-ahead requests keeps the relay from being flooded.
  assert.ok(asked.length <= 5);
  assert.equal(
    asked.filter((t) => t === expectedClip(2).spoken).length,
    1,
    "a warmed slide is not requested again",
  );
});

test("narration is prefetched two slides ahead once a slide plays", async () => {
  const asked: string[] = [];
  const ctx = setup({
    voice: {
      speak(text) {
        asked.push(text);
        return Promise.resolve(clipFor(text));
      },
    },
  });
  await ctx.player.start();
  await flush();
  for (const i of [0, 1, 2])
    assert.ok(asked.includes(expectedClip(i).spoken), `slide ${i} requested`);
  assert.ok(!asked.includes(expectedClip(3).spoken), "not three ahead");
});

test("a hand timer that fires before the audio reaches the word end waits for it", async () => {
  // Playing slower than 1x, media time trails the timer set in media seconds.
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const word = await handAtWord(ctx, clip, 4);
  assert.equal(ctx.player.state().phase, "hand");
  ctx.timers.fire(); // the early timer: the audio is still mid-word
  assert.equal(ctx.player.state().phase, "hand", "did not stop early");
  assert.ok(ctx.speaker.playing, "still speaking the word");
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  const asked = ctx.player.ask("Why?");
  await flush();
  const split = heardSplit(clip.spoken, clip.words, word.end);
  assert.equal(ctx.teacher.requests[0].heard, split.heard);
  ctx.teacher.reply({ text: "Because.", resume: "continue" });
  await asked;
});

test("unmuting while the silent clip is still loading brings the voice back", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const voiced = expectedClip(0, VOICE_MS);
  ctx.speaker.t = (voiced.words[5].start + voiced.words[5].end) / 2;
  ctx.timers.fire();
  // Hold the next load open, as a slow audio element would.
  let release: () => void = () => undefined;
  const realLoad = ctx.speaker.load.bind(ctx.speaker);
  ctx.speaker.load = (url, duration) => {
    const done = realLoad(url, duration);
    if (url !== undefined) return done;
    return new Promise<void>((resolve) => {
      release = () => resolve(done);
    });
  };
  ctx.player.setMuted(true);
  await flush();
  ctx.player.setMuted(false);
  ctx.speaker.load = realLoad;
  await flush();
  release();
  await flush();
  const last = ctx.speaker.loads[ctx.speaker.loads.length - 1];
  assert.equal(last.url, `clip:${voiced.spoken}`, "the real clip is playing");
  assert.equal(ctx.player.state().muted, false);
  assert.equal(ctx.player.state().phase, "playing");
  assert.ok(ctx.speaker.playing, "and it is audible");
});

test("the teacher is told about a photo only while its picture is on screen", async () => {
  const photoDeck = {
    ...DECK,
    slides: [
      {
        id: "p0",
        title: "A photo",
        blocks: [
          {
            kind: "photo",
            alt: "A queue",
            search: "queue",
            shows: "A queue.",
            picture: {
              id: `pic-${"a".repeat(32)}`,
              mediaType: "image/png",
              width: 1,
              height: 1,
              description: "People in a line.",
            },
          },
          prose("Label."),
        ],
        script:
          "Look here. [[show 0]]The photo shows a queue. [[show 1]]A label.",
      },
    ],
  } as unknown as PlayerDeps["deck"];
  const ask = async (hasPicture?: (id: string) => boolean) => {
    const ctx = setup({
      deck: photoDeck,
      ...(hasPicture ? { hasPicture } : {}),
    });
    await ctx.player.start();
    await flush();
    const clip = expectedClip(0);
    const clipOf = { ...clip };
    ctx.speaker.t = (clipOf.words[2].start + clipOf.words[2].end) / 2;
    ctx.timers.fire();
    ctx.player.raiseHand();
    ctx.speaker.t = clipOf.words[2].end;
    ctx.timers.fire();
    void ctx.player.ask("What is this?");
    await flush();
    return ctx.teacher.requests[0].slide.shown;
  };
  assert.match(await ask(), /Photo: A queue\. People in a line\./);
  assert.match(await ask(() => true), /Photo: A queue/);
  const missing = await ask(() => false);
  assert.doesNotMatch(missing, /Photo|People in a line/);
  assert.match(missing, /Label\./);
});

// ---------------------------------------------------------------------------
// Chat at any time, and holding the class until the confusion is resolved
// ---------------------------------------------------------------------------

test("a message sent while the class plays stops it at the sentence end and is answered", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const word = clip.words[4];
  ctx.speaker.t = (word.start + word.end) / 2;
  ctx.timers.fire();
  const sent = ctx.player.ask("  Why is that? ");
  await flush();
  // The narration plays on to the end of the word, then stops.
  assert.equal(ctx.player.state().phase, "hand");
  assert.equal(ctx.teacher.requests.length, 0);
  assert.ok(ctx.speaker.playing);
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.teacher.requests.length, 1);
  const request = ctx.teacher.requests[0];
  const split = heardSplit(clip.spoken, clip.words, word.end);
  assert.equal(request.learner, "Why is that?");
  assert.equal(request.heard, split.heard);
  assert.equal(request.unheard, split.unheard);
  assert.equal(request.thread, undefined);
  assert.equal(ctx.player.state().phase, "teacher");
  ctx.teacher.reply({ text: "Because.", resume: "continue", resolved: true });
  assert.equal(await sent, true);
});

test("a message sent while stopped on a raised hand is answered at once", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const sent = ctx.player.ask("Now?");
  assert.equal(ctx.teacher.requests.length, 1);
  ctx.teacher.reply({ text: "Yes.", resume: "continue", resolved: true });
  assert.equal(await sent, true);
});

test("a raised hand only stops the class and waits for as long as it takes", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const states = ctx.states.length;
  for (let n = 0; n < 5; n++) {
    ctx.timers.fire();
    await flush();
  }
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.timers.pending().length, 0);
  assert.equal(ctx.teacher.requests.length, 0);
  assert.equal(ctx.states.length, states, "nothing changes by itself");
  assert.equal(ctx.player.state().slide, 0);
  // Lowering the hand resumes the class.
  ctx.player.cancelHand();
  assert.equal(ctx.player.state().phase, "playing");
});

test("an unresolved answer holds the class until a later reply resolves it", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const stopT = await interrupt(ctx, clip, afterFirstReveal(clip));
  const first = ctx.player.ask("What is a block?");
  ctx.teacher.reply({
    text: "A block is a part. Does that clear it up?",
    resume: "continue",
    resolved: false,
  });
  assert.equal(await first, true);
  await flush();
  assert.equal(ctx.player.state().thread, true);
  assert.equal(ctx.player.state().phase, "teacher");
  ctx.speaker.end();
  await flush();
  // The teacher finished speaking: the class waits for the learner.
  let state = ctx.player.state();
  assert.equal(state.phase, "asking");
  assert.equal(state.thread, true);
  assert.equal(ctx.speaker.playing, false);
  // Nothing moves on, however long it takes, and the hand cannot be lowered.
  ctx.timers.fire();
  ctx.player.cancelHand();
  await ctx.player.next();
  await ctx.player.goTo(2);
  await ctx.player.seek(0, 1);
  ctx.player.resume();
  await flush();
  state = ctx.player.state();
  assert.equal(state.phase, "asking");
  assert.equal(state.slide, 0);
  assert.equal(state.thread, true);
  assert.equal(ctx.teacher.requests.length, 1);
  // The learner is unsure: the thread goes along with the next request.
  const second = ctx.player.ask("Not really.");
  const request = ctx.teacher.requests[1];
  assert.equal(request.learner, "Not really.");
  assert.deepEqual(request.thread, [
    { role: "learner", text: "What is a block?" },
    { role: "teacher", text: "A block is a part. Does that clear it up?" },
  ]);
  assert.equal(request.heard, undefined);
  assert.deepEqual(request.history, []);
  ctx.teacher.reply({
    text: "Think of a box. Is that clearer?",
    resume: "continue",
    resolved: false,
  });
  await second;
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "asking");
  // Understood: the teacher says so briefly and the class resumes.
  const third = ctx.player.ask("Got it.");
  assert.equal(ctx.teacher.requests[2].thread?.length, 4);
  ctx.teacher.reply({
    text: "Good. Back to the class.",
    resume: "continue",
    resolved: true,
  });
  await third;
  await flush();
  assert.equal(ctx.player.state().thread, false);
  assert.equal(ctx.player.state().phase, "teacher");
  assert.equal(ctx.player.state().teacherText, "Good. Back to the class.");
  ctx.speaker.end();
  await flush();
  state = ctx.player.state();
  assert.equal(state.phase, "playing");
  assert.equal(
    ctx.speaker.plays[ctx.speaker.plays.length - 1],
    resumeTime(clip.spoken, clip.words, clip.times, stopT),
  );
  assert.equal(state.history.length, 6);
  // The question is closed: the class moves again.
  await ctx.player.goTo(1);
  await flush();
  assert.equal(ctx.player.state().slide, 1);
});

test("a later question starts a new thread and the earlier turns are history", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const one = ctx.player.ask("First?");
  ctx.teacher.reply({ text: "Yes.", resume: "continue", resolved: true });
  await one;
  await flush();
  ctx.speaker.end();
  await flush();
  await interrupt(ctx, expectedClip(0), 6);
  const two = ctx.player.ask("Second?");
  const request = ctx.teacher.requests[1];
  assert.equal(request.thread, undefined);
  assert.deepEqual(request.history, [
    { role: "learner", text: "First?" },
    { role: "teacher", text: "Yes." },
  ]);
  ctx.teacher.reply({ text: "Sure.", resume: "continue", resolved: true });
  await two;
});

test("a message sent while the teacher speaks stops the teacher at the sentence end", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 2);
  const first = ctx.player.ask("First?");
  const reply = "One two three four five six seven.";
  ctx.teacher.reply({ text: reply, resume: "continue", resolved: false });
  await first;
  await flush();
  const alignment = silentAlignment(reply);
  const times = alignToSpoken(reply, alignment);
  const words = spokenWords(reply, times, alignment);
  ctx.speaker.t = (words[2].start + words[2].end) / 2;
  ctx.timers.fire();
  const second = ctx.player.ask("Wait, why?");
  await flush();
  assert.equal(ctx.player.state().phase, "hand");
  assert.equal(ctx.teacher.requests.length, 1);
  ctx.speaker.t = stopTime(words, ctx.speaker.t);
  ctx.timers.fire();
  await flush();
  const request = ctx.teacher.requests[1];
  assert.ok(request.heard);
  assert.ok(request.unheard);
  assert.equal(request.thread?.length, 2);
  ctx.teacher.reply({ text: "Ok.", resume: "continue", resolved: true });
  assert.equal(await second, true);
});

test("a message that cannot be sent is handed back and leaves the class as it was", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const sent = ctx.player.ask("Hello?");
  ctx.teacher.fail();
  assert.equal(await sent, false);
  const state = ctx.player.state();
  assert.equal(state.phase, "asking");
  assert.equal(state.thread, false);
  assert.equal(state.error, TEACHER_ERROR);
  assert.deepEqual(state.history, []);
  // An empty message, a finished class and a destroyed player take nothing.
  assert.equal(await ctx.player.ask("   "), false);
  assert.equal(await ctx.player.ask("x".repeat(2001)), false);
});

test("a failed follow-up leaves the open question open", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 3);
  const first = ctx.player.ask("Why?");
  ctx.teacher.reply({
    text: "Because. Clear?",
    resume: "continue",
    resolved: false,
  });
  await first;
  await flush();
  ctx.speaker.end();
  await flush();
  const second = ctx.player.ask("Yes.");
  ctx.teacher.fail();
  assert.equal(await second, false);
  const state = ctx.player.state();
  assert.equal(state.thread, true);
  assert.equal(state.phase, "asking");
  assert.equal(state.history.length, 2);
});

test("a message sent while a slide loads waits for it and then stops it", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ctx = setup({
    voice: {
      speak: async (text) => {
        await gate;
        return clipFor(text);
      },
    },
  });
  const starting = ctx.player.start();
  await flush();
  assert.equal(ctx.player.state().phase, "loading");
  const sent = ctx.player.ask("Early question");
  await flush();
  assert.equal(ctx.teacher.requests.length, 0);
  release();
  await starting;
  await flush();
  assert.equal(ctx.player.state().phase, "hand");
  const clip = expectedClip(0, VOICE_MS);
  ctx.speaker.t = clip.words[0].end;
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.teacher.requests[0]?.learner, "Early question");
  ctx.teacher.reply({ text: "Ok.", resume: "continue", resolved: true });
  assert.equal(await sent, true);
});

test("a question during a check is answered without the answer and leaves the check open", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  const sent = ctx.player.ask("What does idea mean here?");
  await flush();
  const request = ctx.teacher.requests[0];
  assert.equal(request.kind, "question");
  assert.deepEqual(request.duringCheck, {
    prompt: "What is the idea?",
    reviewed: false,
  });
  assert.equal(request.check, undefined);
  assert.ok(!JSON.stringify(request).includes("The idea is X."));
  ctx.teacher.reply({
    text: "It means the main point. Does that help?",
    resume: "continue",
    resolved: false,
  });
  await sent;
  await flush();
  let state = ctx.player.state();
  assert.equal(state.phase, "check", "the check stays where it was");
  assert.equal(state.check?.answer, undefined);
  assert.equal(state.thread, true);
  assert.equal(state.teacherText, "It means the main point. Does that help?");
  ctx.speaker.end();
  await flush();
  state = ctx.player.state();
  assert.equal(state.phase, "check");
  assert.equal(state.waiting, true);
  // While the teacher waits, the check cannot be answered or skipped.
  await ctx.player.answerCheck("A thing");
  ctx.player.skipCheck();
  assert.equal(ctx.player.state().phase, "check");
  assert.equal(ctx.teacher.requests.length, 1);
  const again = ctx.player.ask("Yes, thanks.");
  await flush();
  assert.equal(ctx.teacher.requests[1].thread?.length, 2);
  ctx.teacher.reply({ text: "Good.", resume: "continue", resolved: true });
  await again;
  await flush();
  ctx.speaker.end();
  await flush();
  state = ctx.player.state();
  assert.equal(state.thread, false);
  assert.equal(state.waiting, undefined);
  assert.equal(state.phase, "check");
  // The check can now be answered as usual.
  const answered = ctx.player.answerCheck("A thing");
  await flush();
  assert.equal(ctx.player.state().phase, "judging");
  assert.equal(ctx.teacher.requests[2].kind, "check");
  ctx.teacher.reply({ text: "Good.", resume: "continue", verdict: "right" });
  await answered;
  assert.equal(ctx.player.state().phase, "review");
});

test("a message sent while a verdict is being judged is answered after it", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  const answered = ctx.player.answerCheck("A thing");
  await flush();
  assert.equal(ctx.player.state().phase, "judging");
  const sent = ctx.player.ask("Wait, what?");
  await flush();
  assert.equal(ctx.teacher.requests.length, 1);
  ctx.teacher.reply({ text: "Good.", resume: "continue", verdict: "right" });
  await answered;
  await flush();
  assert.equal(ctx.player.state().phase, "review");
  assert.equal(ctx.teacher.requests.length, 2);
  assert.equal(ctx.teacher.requests[1].kind, "question");
  assert.equal(ctx.teacher.requests[1].duringCheck?.reviewed, true);
  ctx.teacher.reply({ text: "Sure.", resume: "continue", resolved: true });
  assert.equal(await sent, true);
  assert.equal(ctx.player.state().phase, "review");
  assert.deepEqual(ctx.player.state().checks, { s1: "right" });
});

test("raising a hand in a check stops the teacher's speech", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  assert.ok(ctx.speaker.playing, "the prompt is being read");
  ctx.player.raiseHand();
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.player.state().phase, "check");
  assert.equal(ctx.teacher.requests.length, 0);
});

test("a hand raised while paused, or between slides, waits for the learner", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  // The slide has ended and the next one is about to start.
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.timers.pending().length > 0, true);
  ctx.player.raiseHand();
  assert.equal(ctx.player.state().phase, "asking");
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.player.state().slide, 0, "the class does not move on");
});

/** A voice whose clip for `slow` is held back until `release()` is called. */
function slowVoice(slow: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    release: () => release(),
    voice: {
      speak: async (text: string) => {
        if (text === slow) await gate;
        return clipFor(text);
      },
    },
  };
}

test("a hand raised while the check prompt is still loading stops it", async () => {
  const slow = slowVoice("What is the idea?");
  const ctx = setup({ startSlide: 1, voice: slow.voice });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  const plays = ctx.speaker.plays.length;
  ctx.player.raiseHand();
  slow.release();
  await flush();
  assert.equal(ctx.speaker.plays.length, plays, "the prompt never starts");
  assert.equal(ctx.speaker.playing, false);
});

test("stopping an unresolved check aside shows the class is waiting", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  ctx.speaker.end();
  await flush();
  const sent = ctx.player.ask("What does idea mean here?");
  await flush();
  ctx.teacher.reply({
    text: "The main point. Clear?",
    resume: "continue",
    resolved: false,
  });
  await sent;
  await flush();
  assert.ok(ctx.speaker.playing);
  assert.equal(ctx.player.state().waiting, undefined);
  ctx.player.raiseHand();
  assert.equal(ctx.speaker.playing, false);
  assert.equal(ctx.player.state().waiting, true);
  assert.equal(ctx.player.state().thread, true);
});

test("a hand raised while a slide loads stops it before it starts", async () => {
  const slow = slowVoice(expectedClip(0).spoken);
  const ctx = setup({ voice: slow.voice });
  const started = ctx.player.start();
  await flush();
  assert.equal(ctx.player.state().phase, "loading");
  ctx.player.raiseHand();
  slow.release();
  await started;
  await flush();
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.speaker.plays.length, 0, "the narration never plays");
  ctx.player.cancelHand();
  assert.equal(ctx.player.state().phase, "playing");
});

test("the pause after a slide grows with what it showed and shrinks with speed", () => {
  assert.equal(settleMs(0), 1200);
  assert.equal(settleMs(1), 1700);
  assert.equal(settleMs(9), 2700, "capped at three blocks");
  assert.equal(settleMs(0, 2), 600);
  assert.equal(settleMs(2, 0), settleMs(2), "a bad rate counts as 1");
});

test("a start slide that is NaN or out of range falls back to a real slide", async () => {
  const nan = setup({ startSlide: Number.NaN });
  assert.equal(nan.player.state().slide, 0);
  await nan.player.start();
  await flush();
  assert.equal(nan.player.state().slide, 0);
  const far = setup({ startSlide: 99 });
  await far.player.start();
  await flush();
  assert.equal(far.player.state().slide, far.player.state().slideCount - 1);
});

test("a hand lowered from where it stopped says nothing twice", async () => {
  const logs: { type: string; data: unknown }[] = [];
  const ctx = setup({ log: (type, data) => logs.push({ type, data }) });
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const stopT = await interrupt(ctx, clip, afterFirstReveal(clip));
  assert.ok(resumeTime(clip.spoken, clip.words, clip.times, stopT) < stopT);
  ctx.player.cancelHand({ from: "stop", by: "mic-short" });
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], stopT);
  assert.equal(ctx.teacher.requests.length, 0);
  assert.deepEqual(logs.filter((l) => l.type === "hand-lowered").at(-1)?.data, {
    by: "mic-short",
    source: "slide",
    resume: stopT,
  });
});

test("a hand asked for while a slide loads can be withdrawn", async () => {
  const slow = slowVoice(expectedClip(0).spoken);
  const ctx = setup({ voice: slow.voice });
  const started = ctx.player.start();
  await flush();
  assert.equal(ctx.player.state().phase, "loading");
  ctx.player.raiseHand();
  ctx.player.cancelHand({ from: "stop" });
  slow.release();
  await started;
  await flush();
  assert.equal(ctx.player.state().phase, "playing");
  assert.deepEqual(ctx.speaker.plays, [0]);
});

test("a question between slides goes on to the next slide, not the last sentence", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const end = clip.words[clip.words.length - 1].end;
  ctx.speaker.t = end;
  ctx.speaker.end();
  await flush();
  const plays = ctx.speaker.plays.length;
  ctx.player.raiseHand();
  assert.equal(ctx.player.state().phase, "asking");
  const asked = ctx.player.ask("One thing?");
  await flush();
  assert.equal(ctx.teacher.requests[0].unheard, undefined);
  ctx.teacher.reply({ text: "Yes.", resume: "continue" });
  await asked;
  await flush();
  ctx.speaker.end();
  await flush();
  // The answer was the only thing played: the slide's narration is not.
  assert.equal(ctx.speaker.plays.length, plays + 1);
  assert.equal(ctx.player.state().phase, "playing");
  assert.equal(ctx.player.state().teacherText, undefined);
  assert.equal(ctx.player.state().slide, 0);
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.player.state().slide, 1, "the class moves on");
});

test("a hand lowered after the narration ended moves on without replaying", async () => {
  for (const opts of [undefined, { from: "stop" as const }]) {
    const ctx = setup();
    await ctx.player.start();
    await flush();
    ctx.speaker.t = ctx.speaker.loads[0].duration;
    ctx.speaker.end();
    await flush();
    const plays = ctx.speaker.plays.length;
    ctx.player.raiseHand();
    assert.equal(ctx.player.state().phase, "asking");
    ctx.player.cancelHand(opts);
    await flush();
    assert.equal(ctx.speaker.plays.length, plays, "nothing is replayed");
    assert.equal(ctx.player.state().phase, "playing");
    ctx.timers.fire();
    await flush();
    assert.equal(ctx.player.state().slide, 1);
  }
});

test("resuming a pause at the end of a slide with a check opens the check", async () => {
  const ctx = setup({ startSlide: 1 });
  await ctx.player.start();
  await flush();
  const duration = ctx.speaker.loads[0].duration;
  ctx.speaker.t = duration;
  ctx.timers.fire();
  ctx.player.pause();
  assert.equal(ctx.player.state().phase, "paused");
  const plays = ctx.speaker.plays.length;
  ctx.player.resume();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  // Only the check's prompt is played: the ended narration is not restarted.
  assert.deepEqual(ctx.speaker.plays.slice(plays), [0]);
  assert.equal(ctx.speaker.loads.length, 2);
});

test("unmuting with a hand raised maps the hand into the real clip's time", async () => {
  for (const opts of [undefined, { from: "stop" as const }]) {
    const ctx = setup({ voice: spokenVoice() });
    await ctx.player.start();
    await flush();
    const voiced = expectedClip(0, VOICE_MS);
    const silent = expectedClip(0);
    ctx.player.setMuted(true);
    await flush();
    const w = afterFirstReveal(silent);
    const stopT = await interrupt(ctx, silent, w);
    assert.equal(stopT, silent.words[w].end);
    ctx.player.setMuted(false);
    await flush();
    assert.equal(ctx.player.state().phase, "asking");
    ctx.player.cancelHand(opts);
    await flush();
    assert.equal(
      ctx.speaker.loads[ctx.speaker.loads.length - 1].url,
      `clip:${voiced.spoken}`,
    );
    const want = opts
      ? voiced.words[w].end
      : resumeTime(
          voiced.spoken,
          voiced.words,
          voiced.times,
          voiced.words[w].end,
        );
    const at = ctx.speaker.plays[ctx.speaker.plays.length - 1];
    assert.ok(Math.abs(at - want) < 1e-6, `resumes at ${want}, not ${at}`);
  }
});

test("unmuting while a hand is going up swaps the voice in once it has landed", async () => {
  const ctx = setup({ voice: spokenVoice() });
  await ctx.player.start();
  await flush();
  const voiced = expectedClip(0, VOICE_MS);
  const silent = expectedClip(0);
  ctx.player.setMuted(true);
  await flush();
  const word = await handAtWord(ctx, silent, 4);
  assert.equal(ctx.player.state().phase, "hand");
  const loads = ctx.speaker.loads.length;
  ctx.player.setMuted(false);
  await flush();
  assert.equal(ctx.player.state().phase, "hand");
  assert.equal(ctx.speaker.loads.length, loads, "the silent clip plays on");
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  const asked = ctx.player.ask("Why?");
  await flush();
  const split = heardSplit(voiced.spoken, voiced.words, voiced.words[4].end);
  assert.equal(ctx.teacher.requests[0].heard, split.heard);
  ctx.teacher.reply({ text: "Because.", resume: "continue" });
  await asked;
  await flush();
  ctx.speaker.end();
  await flush();
  assert.equal(
    ctx.speaker.loads[ctx.speaker.loads.length - 1].url,
    `clip:${voiced.spoken}`,
  );
  const want = resumeTime(
    voiced.spoken,
    voiced.words,
    voiced.times,
    voiced.words[4].end,
  );
  const at = ctx.speaker.plays[ctx.speaker.plays.length - 1];
  assert.ok(Math.abs(at - want) < 1e-6);
});

test("a hand whose clip ends short of the word end stops anyway", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const last = clip.words.length - 1;
  const word = await handAtWord(ctx, clip, last);
  const stoppedAt = ctx.speaker.t;
  assert.ok(word.end - stoppedAt > 0.05);
  const sent = ctx.player.ask("Why?");
  await flush();
  // The audio is shorter than its timings: it ends before the word does.
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.timers.pending().length, 0, "nothing is left waiting");
  assert.equal(ctx.teacher.requests.length, 1, "the message was sent");
  const split = heardSplit(clip.spoken, clip.words, stoppedAt);
  assert.equal(ctx.teacher.requests[0].heard, split.heard);
  ctx.teacher.reply({ text: "Because.", resume: "continue" });
  await sent;
});

test("a hand lowered from the stop after its clip ran out ends the slide", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  await handAtWord(ctx, clip, clip.words.length - 1);
  ctx.speaker.end();
  assert.equal(ctx.player.state().phase, "asking");
  const plays = ctx.speaker.plays.length;
  ctx.player.cancelHand({ from: "stop" });
  await flush();
  assert.equal(ctx.speaker.plays.length, plays, "the ended clip is not played");
  ctx.timers.fire();
  await flush();
  assert.equal(ctx.player.state().slide, 1);
});

test("a hand whose clock stalls stops after one more wait", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  await handAtWord(ctx, clip, 4);
  const stalledAt = ctx.speaker.t;
  ctx.timers.fire(); // the first wait is always allowed
  assert.equal(ctx.player.state().phase, "hand");
  ctx.timers.fire(); // no progress since: the clip is not going to get there
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.speaker.playing, false);
  const asked = ctx.player.ask("Why?");
  await flush();
  const split = heardSplit(clip.spoken, clip.words, stalledAt);
  assert.equal(ctx.teacher.requests[0].heard, split.heard);
  ctx.teacher.reply({ text: "Because.", resume: "continue" });
  await asked;
});

test("a hand keeps waiting while a slow clip is still moving", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  const clip = expectedClip(0);
  const word = await handAtWord(ctx, clip, 4);
  const step = (word.end - ctx.speaker.t) / 8;
  for (let n = 0; n < 4; n++) {
    ctx.speaker.t += step;
    ctx.timers.fire();
    assert.equal(ctx.player.state().phase, "hand", `wait ${n}`);
  }
  ctx.speaker.t = word.end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
});

test("speaking is true only while the class's voice sounds", async () => {
  const ctx = setup({ startSlide: 1 });
  assert.equal(ctx.player.state().speaking, false);
  await ctx.player.start();
  await flush();
  assert.equal(ctx.player.state().speaking, true, "narration");
  ctx.player.pause();
  assert.equal(ctx.player.state().speaking, false, "paused");
  ctx.player.resume();
  assert.equal(ctx.player.state().speaking, true);
  ctx.speaker.end();
  await flush();
  assert.equal(ctx.player.state().phase, "check");
  assert.equal(ctx.player.state().speaking, true, "the check's prompt");
  assert.equal(ctx.last().speaking, true, "and the view was told");
  ctx.speaker.end();
  assert.equal(ctx.player.state().speaking, false, "the prompt is over");
  void ctx.player.answerCheck("X");
  await flush();
  assert.equal(ctx.player.state().speaking, false, "judging");
  ctx.teacher.reply({
    text: "Right. Well done.",
    resume: "continue",
    verdict: "right",
  });
  await flush();
  assert.equal(ctx.player.state().phase, "review");
  assert.equal(ctx.player.state().speaking, true, "the verdict");
  assert.equal(ctx.last().speaking, true);
  ctx.speaker.end();
  assert.equal(ctx.last().speaking, false);
});

test("an unresolved answer cut short by a hand nothing came of is finished", async () => {
  const ctx = setup();
  await ctx.player.start();
  await flush();
  await interrupt(ctx, expectedClip(0), 2);
  const asked = ctx.player.ask("First?");
  const reply = "One two three four five six seven. Is that clear?";
  ctx.teacher.reply({ text: reply, resume: "continue", resolved: false });
  await asked;
  await flush();
  const alignment = silentAlignment(reply);
  const words = spokenWords(reply, alignToSpoken(reply, alignment), alignment);
  ctx.speaker.t = (words[2].start + words[2].end) / 2;
  ctx.timers.fire();
  ctx.player.raiseHand();
  ctx.speaker.t = words[2].end;
  ctx.timers.fire();
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.player.state().thread, true);
  // Lower hand stays closed while the question is open.
  ctx.player.cancelHand();
  ctx.player.cancelHand({ from: "stop" });
  assert.equal(ctx.player.state().phase, "asking");
  ctx.player.resumeInterrupted("mic-short");
  assert.equal(ctx.player.state().phase, "teacher");
  assert.equal(ctx.speaker.plays[ctx.speaker.plays.length - 1], words[2].end);
  assert.equal(ctx.player.state().thread, true, "the question stays open");
  ctx.speaker.t = ctx.speaker.loads[ctx.speaker.loads.length - 1].duration;
  ctx.speaker.end();
  assert.equal(ctx.player.state().phase, "asking");
  // The whole answer was said: there is nothing more to resume.
  const plays = ctx.speaker.plays.length;
  ctx.player.resumeInterrupted();
  assert.equal(ctx.player.state().phase, "asking");
  assert.equal(ctx.speaker.plays.length, plays);
});
