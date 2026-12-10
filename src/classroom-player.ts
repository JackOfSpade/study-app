/**
 * The classroom's player: every decision about what is spoken, shown, paused
 * or asked, with no DOM. The view gives it a Speaker (an audio element or a
 * silent clock) and draws the state it reports. Timing rules are
 * Interview Helper's (src/classroom-timing.ts); see docs/CLASSROOM.md.
 */
import {
  CLASSROOM_LIMITS,
  parseScript,
  slidePlainText,
} from "../scripts/lib/classroom-schema.mjs";
import type {
  ClassroomDeck,
  SlideCheck,
  TeacherReply,
} from "../scripts/lib/classroom-schema.mjs";
import {
  alignToSpoken,
  heardSplit,
  resumeTime,
  revealTimes,
  sentenceStartBefore,
  silentAlignment,
  spokenWords,
  stopTime,
  wordAt,
  MS_PER_WORD,
} from "./classroom-timing";
import type { Alignment, CheckVerdict, SpokenWord } from "./classroom-types";

export interface Speaker {
  load(url: string | undefined, durationSec: number): Promise<void>;
  play(fromSec: number): void;
  pause(): void;
  time(): number;
  onEnded(cb: () => void): void;
  /** The learner's playback speed, when the speaker has one. */
  rate?(): number;
}

export interface CaptionWord {
  text: string;
  state: "said" | "now" | "next";
}

export type PlayerPhase =
  | "loading"
  | "playing"
  | "paused"
  | "hand"
  | "asking"
  | "teacher"
  | "check"
  | "judging"
  | "review"
  | "finished";

export interface HistoryTurn {
  role: "learner" | "teacher";
  text: string;
}

export interface PlayerState {
  phase: PlayerPhase;
  slide: number;
  slideCount: number;
  /** Seconds into the current slide's narration. */
  time: number;
  /** One per slide: the real clip duration once that slide's clip has loaded,
   * otherwise an estimate from its spoken words. */
  slideDurations: number[];
  /** Seconds into the current slide's narration at which each block is shown
   * (its `[[show N]]` mark), per block; null when the block has no mark. */
  revealAt: (number | null)[];
  /** The end of the current slide's narration: its clip's duration. */
  narrationEnd: number;
  revealed: number[];
  captionWords: CaptionWord[];
  muted: boolean;
  notice?: string;
  teacherText?: string;
  teacherWords?: CaptionWord[];
  check?: {
    prompt: string;
    kind: "short" | "choice";
    options?: { id: string; text: string }[];
    answer?: string;
    verdict?: CheckVerdict;
  };
  history: HistoryTurn[];
  /** True from the learner's first message of a question until the teacher
   * has confirmed the confusion is resolved: the class does not move on, and
   * the timeline, skip and Continue are closed. */
  thread: boolean;
  /** The teacher has finished speaking in a check and waits for the learner's
   * reply to the open question (in the slide the phase is "asking"). */
  waiting?: boolean;
  checks: Record<string, CheckVerdict>;
  error?: string;
  /** The class's own voice is sounding now: the narration, or the teacher in
   * an answer, a check or a review (false while paused or being fetched). */
  speaking?: boolean;
}

/** The classroom-turn payload without requestId and classroomPolicy. */
export interface TurnRequest {
  kind: "question" | "check";
  deck: { title: string };
  slide: { id: string; title: string; spoken: string; shown: string };
  learner: string;
  heard?: string;
  unheard?: string;
  check?: SlideCheck;
  /** Set when the learner asks while a check is on screen: the check's
   * prompt, and whether its answer is already shown. Never the answer. */
  duringCheck?: { prompt: string; reviewed: boolean };
  /** The turns before the question being discussed now. */
  history: HistoryTurn[];
  /** The turns of the open question so far, oldest first (absent for the
   * first message of a question). */
  thread?: HistoryTurn[];
}

export interface PlayerDeps {
  deck: ClassroomDeck;
  speaker: Speaker;
  voice:
    | { speak(text: string): Promise<{ url: string; alignment: Alignment }> }
    | undefined;
  teacher(request: TurnRequest): Promise<TeacherReply>;
  now(): number;
  setTimer(fn: () => void, ms: number): number;
  clearTimer(id: number): void;
  onChange(state: PlayerState): void;
  log?(type: string, data?: unknown): void;
  startSlide?: number;
  checks?: Record<string, CheckVerdict>;
  onProgress?(slide: number, checks: Record<string, CheckVerdict>): void;
  /** Whether the bytes of a photo are on screen. A photo that is not shown is
   * left out of the text the teacher is told is shown. Absent: all are. */
  hasPicture?(id: string): boolean;
}

export interface Player {
  start(): Promise<void>;
  pause(): void;
  resume(): void;
  togglePause(): void;
  next(): Promise<void>;
  back(): Promise<void>;
  goTo(i: number): Promise<void>;
  /** Moves to second `sec` of slide `slide` (goTo(i) is seek(i, 0)). */
  seek(slide: number, sec: number): Promise<void>;
  setMuted(b: boolean): void;
  raiseHand(): void;
  /** Sends a message. Any time the class is not finished: a playing class or
   * a speaking teacher stops at the end of the sentence first. Resolves false
   * when the message was not taken (the caller keeps the text). */
  ask(text: string): Promise<boolean>;
  /** Lowers the hand and resumes from the start of the sentence. With
   * `from: "stop"` (a hand nothing came of, lowered for the learner) it
   * resumes where the voice stopped, so nothing is said twice. `by` names
   * who lowered it, for the log. */
  cancelHand(opts?: { from?: "stop"; by?: string }): void;
  /** Lets the teacher finish an answer that a hand cut short while a question
   * is still open, when nothing came of the hand. The question stays open. */
  resumeInterrupted(by?: string): void;
  answerCheck(answer: string | { choice: string }): Promise<void>;
  skipCheck(): void;
  continueAfterCheck(): void;
  destroy(): void;
  state(): PlayerState;
}

export const VOICE_NOTICE =
  "The voice is unavailable; the class continues without it.";
export const TEACHER_ERROR = "The teacher could not answer. Try again.";
export const TICK_MS = 100;
/** A resume point this close to the end of a clip has nothing left to say. */
const END_SLACK = 0.05;
/** Most look-ahead narration requests allowed in flight at once. */
const MAX_WARMING = 3;
/** The pause after a slide before the next one starts, at speed 1: a short
 * beat to let a spoken idea land, longer when the slide put code or figures
 * on screen to take in. Lecture research favours purposeful pauses at logical
 * breaks (the checks are the long, active ones), not long silent gaps, so
 * this stays a few seconds at most. */
export const SETTLE_MS = { base: 1200, perBlock: 500, blocks: 3 } as const;

/** The pause after slide narration ends, in ms, at playback `rate`. */
export function settleMs(blockCount: number, rate = 1): number {
  const blocks = Math.min(Math.max(0, blockCount), SETTLE_MS.blocks);
  const ms = SETTLE_MS.base + blocks * SETTLE_MS.perBlock;
  return Math.round(ms / (rate > 0 ? rate : 1));
}

/** The words of the sentence being said at `t`, marked said, now or next. */
export function captionWords(
  spoken: string,
  words: SpokenWord[],
  t: number,
): CaptionWord[] {
  if (!words.length) return [];
  const at = wordAt(words, t);
  const from = sentenceStartBefore(spoken, words[Math.max(at, 0)].charStart);
  let first = words.findIndex((w) => w.charStart >= from);
  if (first < 0) first = Math.max(at, 0);
  const out: CaptionWord[] = [];
  for (let k = first; k < words.length; k++) {
    out.push({
      text: words[k].text,
      state: k < at ? "said" : k === at ? "now" : "next",
    });
    if (/[.?!]$/u.test(words[k].text)) break;
    const after = words[k + 1];
    if (after && spoken.slice(words[k].charEnd, after.charStart).includes("\n"))
      break;
  }
  return out;
}

const sameWords = (a: CaptionWord[] | undefined, b: CaptionWord[]) =>
  a !== undefined &&
  a.length === b.length &&
  a.every((w, i) => w.text === b[i].text && w.state === b[i].state);

function durationOf(alignment: Alignment): number {
  let end = 0;
  for (const e of alignment.ends) if (Number.isFinite(e) && e > end) end = e;
  return end;
}

/** The same place in a differently timed copy of the same words. */
function mapTime(from: SpokenWord[], to: SpokenWord[], t: number): number {
  const i = wordAt(from, t);
  if (i < 0 || !to[i]) return to[0]?.start ?? 0;
  const span = from[i].end - from[i].start;
  const frac =
    span > 0 ? Math.min(1, Math.max(0, (t - from[i].start) / span)) : 0;
  return to[i].start + frac * (to[i].end - to[i].start);
}

interface Clip {
  text: string;
  marks: { block: number; offset: number }[];
  times: number[];
  words: SpokenWord[];
  reveal: Map<number, number>;
  url: string | undefined;
  duration: number;
}

function buildClip(
  text: string,
  marks: { block: number; offset: number }[],
  alignment: Alignment,
  url: string | undefined,
): Clip {
  const times = alignToSpoken(text, alignment);
  return {
    text,
    marks,
    times,
    words: spokenWords(text, times, alignment),
    reveal: revealTimes(marks, times),
    url,
    duration: durationOf(alignment),
  };
}

/** Where a clip has nothing left to say: the end of its last word, or just
 * short of its end. Resuming from here on would only play out the silence
 * after the words (or, on a clip that has ended, start it again). */
function spokenEnd(clip: Clip): number {
  const last = clip.words[clip.words.length - 1];
  const end = clip.duration - END_SLACK;
  return last ? Math.min(end, last.end - 1e-6) : end;
}

interface Hand {
  source: "slide" | "teacher";
  stopT: number;
  resume: number;
  heard: string;
  unheard: string;
  /** The clip ran out before the stop time: nothing is left to play. */
  ended?: boolean;
}

/** question: a resolved answer, then the class resumes. hold: an answer the
 * learner has yet to confirm, then the class waits. aside: an answer about an
 * open check, which stays as it was. */
type Purpose = "question" | "hold" | "aside" | "prompt" | "review";

/** What a slide's narration is expected to last before its clip is loaded. */
function estimateDuration(script: string): number {
  try {
    const words = parseScript(script).spoken.match(/\S+/gu)?.length ?? 0;
    return (words * MS_PER_WORD) / 1000;
  } catch {
    return 0;
  }
}

export function createPlayer(deps: PlayerDeps): Player {
  const { deck, speaker } = deps;
  const count = deck.slides.length;
  const log = (type: string, data?: unknown) => deps.log?.(type, data);
  // A saved position that is missing, NaN or out of range starts at a slide.
  const startAt = Math.max(
    0,
    Math.min(count - 1, Math.trunc(deps.startSlide || 0)),
  );
  const durations = deck.slides.map((s) => estimateDuration(s.script));
  const st: PlayerState = {
    phase: "loading",
    slide: startAt,
    slideCount: count,
    time: 0,
    slideDurations: durations,
    revealAt: [],
    narrationEnd: 0,
    revealed: [],
    captionWords: [],
    muted: false,
    history: [],
    thread: false,
    checks: { ...deps.checks },
  };
  const revealed = new Set<number>();
  let muted = false;
  let destroyed = false;
  let gen = 0;
  /** Where a slide reload in flight will start (in the loading clip's own
   * time), so a mute change during the load can redo it with the other clip. */
  let reloading: number | undefined;
  let slideClip: Clip | undefined;
  let teacherClip: (Clip & { purpose: Purpose; resume?: string }) | undefined;
  let loaded: "slide" | "teacher" | undefined;
  let active: "slide" | "teacher" | undefined;
  let tickId: number | undefined;
  let stopId: number | undefined;
  let autoId: number | undefined;
  let advanceDue = false;
  /** The generation of a teacher clip that is still being fetched. */
  let teacherPending: number | undefined;
  /** A raised hand asked for while a slide was loading. */
  let handWanted = false;
  let hand: Hand | undefined;
  /** The speaker's time when a raised hand last waited for its word to end. */
  let handSeen: number | undefined;
  let slideResume: number | undefined;
  let pausedAt = 0;
  let pausedPhase: "playing" | "teacher" = "playing";
  /** Index in st.history of the first turn of the open question. */
  let threadStart: number | undefined;
  /** A message is being taken: a second one waits for the first. */
  let asking = false;
  const stopWaiters: ((stopped: boolean) => void)[] = [];
  const settleWaiters: (() => void)[] = [];
  // The real-audio clip of the current slide, kept while muting swaps in a
  // silent copy, so unmuting can bring the voice back at the same place.
  let mutedReal: { slide: number; clip: Clip } | undefined;
  // Slides whose narration was already requested ahead of time, and how many
  // of those requests are still in flight (a hard cap keeps a burst of seeks
  // from flooding the relay).
  const warmed = new Set<number>();
  let warming = 0;

  function snapshot(): PlayerState {
    const out: PlayerState = {
      ...st,
      slideDurations: [...durations],
      // Read from the current clip on every snapshot, so a new clip, the
      // silent rebase and a slide change are all reflected at once.
      revealAt: (deck.slides[st.slide]?.blocks ?? []).map(
        (_, block) => slideClip?.reveal.get(block) ?? null,
      ),
      narrationEnd: slideClip?.duration ?? durations[st.slide] ?? 0,
      revealed: [...revealed].sort((a, b) => a - b),
      captionWords: st.captionWords.map((w) => ({ ...w })),
      history: st.history.map((h) => ({ ...h })),
      checks: { ...st.checks },
      speaking:
        active !== undefined &&
        ["playing", "teacher", "hand", "check", "review"].includes(st.phase),
    };
    if (st.teacherWords)
      out.teacherWords = st.teacherWords.map((w) => ({ ...w }));
    if (st.check) {
      out.check = { ...st.check };
      if (st.check.options)
        out.check.options = st.check.options.map((o) => ({ ...o }));
    }
    return out;
  }
  /** Whether the class is in a moment when a message cannot be acted on yet:
   * a slide or a verdict is on its way, or the teacher's reply is. */
  const unsettled = () =>
    st.phase === "loading" ||
    st.phase === "judging" ||
    (st.phase === "teacher" && active === undefined) ||
    (st.phase === "playing" && active === undefined && !advanceDue);
  const emit = () => {
    if (destroyed) return;
    deps.onChange(snapshot());
    if (settleWaiters.length && !unsettled())
      for (const wake of settleWaiters.splice(0)) wake();
  };
  const dropStopWaiters = () => {
    for (const done of stopWaiters.splice(0)) done(false);
  };
  const progress = () => deps.onProgress?.(st.slide, { ...st.checks });

  const clearTick = () => {
    if (tickId !== undefined) deps.clearTimer(tickId);
    tickId = undefined;
  };
  const clearStop = () => {
    if (stopId !== undefined) deps.clearTimer(stopId);
    stopId = undefined;
  };
  const clearAuto = () => {
    if (autoId !== undefined) deps.clearTimer(autoId);
    autoId = undefined;
  };
  const startTick = () => {
    clearTick();
    tickId = deps.setTimer(tick, TICK_MS);
  };

  /** Brings reveals and captions up to `t`; true when anything changed. */
  function update(t: number): boolean {
    let changed = false;
    if (active === "slide" && slideClip) {
      // The time moves every tick; it is announced each quarter second.
      if (Math.floor(t * 4) !== Math.floor(st.time * 4)) changed = true;
      st.time = t;
      for (const [block, at] of slideClip.reveal)
        if (at <= t && !revealed.has(block)) {
          revealed.add(block);
          changed = true;
        }
      const words = captionWords(slideClip.text, slideClip.words, t);
      if (!sameWords(st.captionWords, words)) {
        st.captionWords = words;
        changed = true;
      }
    } else if (active === "teacher" && teacherClip) {
      const words = captionWords(teacherClip.text, teacherClip.words, t);
      if (!sameWords(st.teacherWords, words)) {
        st.teacherWords = words;
        changed = true;
      }
    }
    return changed;
  }

  function tick() {
    tickId = undefined;
    if (destroyed || !active) return;
    const t = speaker.time();
    const changed = update(t);
    if (st.phase === "hand" && hand && t >= hand.stopT - 1e-6) {
      pauseForHand();
      return;
    }
    if (changed) emit();
    tickId = deps.setTimer(tick, TICK_MS);
  }

  async function makeClip(
    text: string,
    marks: { block: number; offset: number }[],
  ): Promise<Clip> {
    if (deps.voice && !muted) {
      try {
        const clip = await deps.voice.speak(text);
        return buildClip(text, marks, clip.alignment, clip.url);
      } catch (error) {
        st.notice = VOICE_NOTICE;
        log("voice-failed", String(error));
      }
    }
    return buildClip(text, marks, silentAlignment(text), undefined);
  }

  /** Loads `clip` into the speaker, falling back to a silent copy. */
  async function loadClip(clip: Clip): Promise<Clip> {
    loaded = undefined;
    try {
      await speaker.load(clip.url, clip.duration);
      return clip;
    } catch (error) {
      if (clip.url === undefined) throw error;
      st.notice = VOICE_NOTICE;
      log("voice-load-failed", String(error));
      const silent = buildClip(
        clip.text,
        clip.marks,
        silentAlignment(clip.text),
        undefined,
      );
      await speaker.load(undefined, silent.duration);
      return silent;
    }
  }

  function prefetch(i: number) {
    const slide = deck.slides[i];
    if (!deps.voice || muted || !slide || warmed.has(i)) return;
    if (warming >= MAX_WARMING) return;
    try {
      const { spoken } = parseScript(slide.script);
      warmed.add(i);
      warming++;
      const done = () => {
        warming--;
      };
      void Promise.resolve(deps.voice.speak(spoken)).then(done, done);
    } catch {
      /* a slide that cannot be parsed is reported when it is reached */
    }
  }

  /** A resume point at or past the end of the narration: the slide is over,
   * so its check or the move to the next slide starts with nothing replayed
   * (playing an ended clip would start it again from the top). */
  function slideOver(t: number): boolean {
    if (destroyed || !slideClip || t < spokenEnd(slideClip)) return false;
    speaker.pause();
    hand = undefined;
    delete st.teacherText;
    delete st.teacherWords;
    st.phase = "playing";
    slideEnded();
    return true;
  }

  function startSlidePlay(t: number) {
    if (destroyed || !slideClip) return;
    if (slideOver(t)) return;
    active = "slide";
    loaded = "slide";
    hand = undefined;
    delete st.teacherText;
    delete st.teacherWords;
    st.phase = "playing";
    speaker.play(t);
    update(t);
    startTick();
    emit();
  }

  function rebase(t: number): number {
    const old = slideClip;
    if (!old) return t;
    const silent = buildClip(
      old.text,
      old.marks,
      silentAlignment(old.text),
      undefined,
    );
    if (old.url !== undefined) mutedReal = { slide: st.slide, clip: old };
    slideClip = silent;
    durations[st.slide] = silent.duration;
    if (slideResume !== undefined)
      slideResume = mapTime(old.words, silent.words, slideResume);
    return mapTime(old.words, silent.words, t);
  }

  /** Plays the slide's narration from `t`, reloading the speaker if it holds
   * something else or the slide must now be silent. */
  function resumeSlide(t: number) {
    if (!slideClip) return;
    if (slideOver(t)) return;
    const my = gen;
    const toSilent = muted && slideClip.url !== undefined;
    if (!toSilent && loaded === "slide") {
      startSlidePlay(t);
      return;
    }
    active = undefined;
    void (async () => {
      let at = t;
      if (toSilent) {
        speaker.pause();
        at = rebase(t);
      }
      reloading = at;
      try {
        const clip = await loadClip(slideClip as Clip);
        if (my !== gen) return;
        reloading = undefined;
        slideClip = clip;
        durations[st.slide] = clip.duration;
      } catch {
        if (my !== gen) return;
        reloading = undefined;
        st.error = "This slide could not be played.";
        st.phase = "paused";
        emit();
        return;
      }
      startSlidePlay(at);
    })();
  }

  function resumeTeacher(t: number) {
    active = "teacher";
    st.phase = "teacher";
    if (teacherClip && t >= spokenEnd(teacherClip)) {
      // Nothing is left of the answer: it ends without being started again.
      speaker.pause();
      teacherEnded();
      return;
    }
    speaker.play(t);
    update(t);
    startTick();
    emit();
  }

  function finish() {
    gen++;
    clearTick();
    clearStop();
    clearAuto();
    speaker.pause();
    active = undefined;
    loaded = undefined;
    advanceDue = false;
    hand = undefined;
    dropStopWaiters();
    st.thread = false;
    threadStart = undefined;
    delete st.waiting;
    st.phase = "finished";
    delete st.check;
    delete st.teacherText;
    delete st.teacherWords;
    progress();
    log("finished");
    emit();
  }

  const advance = () =>
    st.slide + 1 < count ? goTo(st.slide + 1) : Promise.resolve(finish());

  function armAdvance() {
    advanceDue = true;
    autoId = deps.setTimer(
      () => {
        autoId = undefined;
        advanceDue = false;
        void advance();
      },
      settleMs(deck.slides[st.slide]?.blocks.length ?? 0, speaker.rate?.()),
    );
  }

  function slideEnded() {
    clearTick();
    clearStop();
    const clip = slideClip;
    active = undefined;
    if (!clip) return;
    for (const block of clip.reveal.keys()) revealed.add(block);
    st.captionWords = captionWords(clip.text, clip.words, clip.duration);
    st.time = clip.duration;
    const check = deck.slides[st.slide].check;
    if (check) {
      st.phase = "check";
      st.check = {
        prompt: check.prompt,
        kind: check.kind,
        ...(check.kind === "choice"
          ? { options: check.options.map((o) => ({ ...o })) }
          : {}),
      };
      emit();
      void speakTeacher(check.prompt, "prompt");
      return;
    }
    emit();
    armAdvance();
  }

  function teacherEnded() {
    clearTick();
    const clip = teacherClip;
    active = undefined;
    if (!clip) return;
    st.teacherWords = captionWords(clip.text, clip.words, clip.duration);
    if (clip.purpose === "hold") {
      // The teacher asked whether that cleared it up: the class waits, with
      // nothing to time out, until the learner answers.
      hand = {
        source: "teacher",
        stopT: clip.duration,
        resume: clip.duration,
        heard: "",
        unheard: "",
      };
      st.phase = "asking";
      emit();
      log("waiting");
      return;
    }
    if (clip.purpose === "aside") {
      if (st.thread) st.waiting = true;
      emit();
      return;
    }
    if (clip.purpose !== "question") {
      emit();
      return;
    }
    if (clip.resume === "repeat-slide") {
      revealed.clear();
      slideResume = 0;
      resumeSlide(0);
    } else resumeSlide(slideResume ?? 0);
  }

  speaker.onEnded(() => {
    if (destroyed) return;
    // The clip is over: a hand waiting for its word to end waits no longer.
    if (st.phase === "hand") pauseForHand(true);
    else if (active === "slide" && st.phase === "playing") slideEnded();
    else if (active === "teacher") teacherEnded();
  });

  async function speakTeacher(text: string, purpose: Purpose, resume?: string) {
    const my = gen;
    teacherPending = my;
    st.teacherText = text;
    st.teacherWords = [];
    active = undefined;
    teacherClip = undefined;
    emit();
    let clip = await makeClip(text, []);
    if (my !== gen) return;
    let failed = false;
    try {
      clip = await loadClip(clip);
    } catch {
      failed = true;
    }
    if (my !== gen) return;
    teacherPending = undefined;
    teacherClip = { ...clip, purpose, ...(resume ? { resume } : {}) };
    active = "teacher";
    if (failed) {
      teacherEnded();
      return;
    }
    loaded = "teacher";
    speaker.play(0);
    update(0);
    startTick();
    emit();
  }

  /** Loads slide `to` and starts its narration at `sec` (clamped). */
  async function load(
    to: number,
    sec: number,
    stayPaused = false,
  ): Promise<void> {
    const my = ++gen;
    handWanted = false;
    teacherPending = undefined;
    mutedReal = undefined;
    st.time = 0;
    clearTick();
    clearStop();
    clearAuto();
    speaker.pause();
    active = undefined;
    loaded = undefined;
    advanceDue = false;
    hand = undefined;
    dropStopWaiters();
    st.thread = false;
    threadStart = undefined;
    delete st.waiting;
    slideResume = undefined;
    slideClip = undefined;
    teacherClip = undefined;
    revealed.clear();
    st.slide = to;
    st.phase = "loading";
    st.captionWords = [];
    delete st.notice;
    delete st.teacherText;
    delete st.teacherWords;
    delete st.check;
    delete st.error;
    emit();
    progress();
    let parsed: ReturnType<typeof parseScript>;
    try {
      parsed = parseScript(deck.slides[to].script);
    } catch {
      st.error = "This slide could not be played.";
      st.phase = "paused";
      emit();
      return;
    }
    let clip = await makeClip(parsed.spoken, parsed.marks);
    if (my !== gen) return;
    try {
      clip = await loadClip(clip);
    } catch {
      if (my !== gen) return;
      st.error = "This slide could not be played.";
      st.phase = "paused";
      emit();
      return;
    }
    if (my !== gen) return;
    slideClip = clip;
    durations[to] = clip.duration;
    const at = Math.max(0, Math.min(clip.duration, sec));
    if (handWanted && !stayPaused) {
      // The hand went up while the slide was loading: it stops before a word.
      handWanted = false;
      active = "slide";
      loaded = "slide";
      st.time = at;
      update(at);
      openAsking("slide", clip, at);
    } else if (stayPaused) {
      // Same as a paused seek within a slide: land on the time, stay paused.
      active = "slide";
      loaded = "slide";
      pausedAt = at;
      pausedPhase = "playing";
      st.time = at;
      update(at);
      st.phase = "paused";
      emit();
    } else startSlidePlay(at);
    prefetch(to + 1);
    prefetch(to + 2);
  }

  /** Moves to second `sec` of slide `slideNo`. Within the current slide
   * (clip loaded) it repositions without reloading, and is ignored while a
   * check, raised hand, question or teacher reply is open. */
  async function seek(slideNo: number, secs: number): Promise<void> {
    if (destroyed) return;
    if (count === 0) return finish();
    // The class does not move on past a question the teacher has not
    // confirmed the learner understood.
    if (st.thread) return;
    const to = Math.max(0, Math.min(count - 1, Math.trunc(slideNo)));
    const sec = Number.isFinite(secs) ? Math.max(0, secs) : 0;
    const here =
      to === st.slide &&
      slideClip !== undefined &&
      (st.phase === "playing" || st.phase === "paused");
    if (!here) {
      if (
        to === st.slide &&
        ["check", "judging", "review", "hand", "asking", "teacher"].includes(
          st.phase,
        )
      )
        return;
      return load(to, sec, st.phase === "paused");
    }
    const clip = slideClip as Clip;
    if (st.phase === "paused" && pausedPhase === "teacher") return;
    const at = Math.min(clip.duration, sec);
    gen++;
    clearAuto();
    clearStop();
    advanceDue = false;
    hand = undefined;
    slideResume = undefined;
    revealed.clear();
    if (st.phase === "paused") {
      clearTick();
      speaker.pause();
      pausedAt = at;
      pausedPhase = "playing";
      active = "slide";
      st.time = at;
      update(at);
      st.phase = "paused";
      emit();
      return;
    }
    clearTick();
    st.time = at;
    resumeSlide(at);
  }

  function goTo(i: number): Promise<void> {
    return seek(i, 0);
  }

  // -------------------------------------------------------------------------
  // The raised hand
  // -------------------------------------------------------------------------

  /** Records what was heard up to `t` and opens the question box. */
  function openAsking(
    source: "slide" | "teacher",
    clip: Clip,
    t: number,
    ended = false,
  ) {
    const { heard, unheard } = heardSplit(clip.text, clip.words, t);
    const resume = resumeTime(clip.text, clip.words, clip.times, t);
    hand = { source, stopT: t, resume, heard, unheard };
    if (ended) hand.ended = true;
    if (source === "slide") slideResume = resume;
    delete st.error;
    st.phase = "asking";
    // The voice was turned back on while the hand was going up: the real clip
    // comes back now that nothing is playing, and the hand's times with it.
    if (source !== "slide" || muted || !restoreVoice()) emit();
    log("hand", { source, stopT: hand.stopT, resume: hand.resume });
    for (const done of stopWaiters.splice(0)) done(true);
  }

  function pauseForHand(ended = false) {
    clearStop();
    if (st.phase !== "hand" || !hand) return;
    // Playing slower than 1x, the timer (set in media seconds) fires before
    // the audio has reached the word end: wait out what is left, so what the
    // learner "heard" is what was actually played.
    const now = speaker.time();
    const behind = hand.stopT - now;
    if (ended) hand.ended = true;
    if (behind > END_SLACK) {
      // A clip that has ended, or a clock that did not move since the last
      // wait (a stalled or blocked clip), will never reach the word end: the
      // hand stops where the voice actually is.
      const stalled = handSeen !== undefined && now <= handSeen + 1e-6;
      if (!ended && !stalled) {
        handSeen = now;
        stopId = deps.setTimer(() => pauseForHand(), Math.ceil(behind * 1000));
        return;
      }
      hand.stopT = now;
    }
    handSeen = undefined;
    clearStop();
    clearTick();
    speaker.pause();
    active = undefined;
    const clip = hand.source === "slide" ? slideClip : teacherClip;
    if (clip) openAsking(hand.source, clip, hand.stopT, hand.ended);
  }

  /** Stops the teacher's speech now (a check prompt, a review or an answer
   * about a check): these have no narration to resume, so there is no
   * sentence to wait for. */
  function stopSpeech() {
    // A clip still being fetched counts: it must not start talking afterwards.
    if (active !== "teacher" && teacherPending !== gen) return;
    gen++;
    teacherPending = undefined;
    silenceTeacher();
    delete st.teacherWords;
    // An open question stays unresolved: say the class is waiting for them.
    if (st.thread) st.waiting = true;
    emit();
  }

  /** "Stop and wait for me": the narration or the teacher stops at the end of
   * the sentence being said and the class waits for the learner, who may
   * write or say a message. Nothing is sent and nothing times out. */
  function raiseHand() {
    if (destroyed) return;
    if (st.phase === "check" || st.phase === "review") {
      stopSpeech();
      return;
    }
    if (st.phase === "paused") {
      const source = pausedPhase === "teacher" ? "teacher" : "slide";
      const clip = source === "teacher" ? teacherClip : slideClip;
      if (!clip) return;
      clearAuto();
      advanceDue = false;
      openAsking(source, clip, pausedAt);
      return;
    }
    if (st.phase === "playing" && advanceDue && slideClip) {
      // The slide has ended and the next one is about to start.
      clearAuto();
      advanceDue = false;
      openAsking("slide", slideClip, slideClip.duration);
      return;
    }
    if (st.phase === "loading") {
      handWanted = true;
      return;
    }
    const source =
      st.phase === "playing" && active === "slide"
        ? "slide"
        : st.phase === "teacher" &&
            active === "teacher" &&
            (teacherClip?.purpose === "question" ||
              teacherClip?.purpose === "hold")
          ? "teacher"
          : undefined;
    const clip = source === "slide" ? slideClip : teacherClip;
    if (!source || !clip) return;
    const t = speaker.time();
    const stopT = stopTime(clip.words, t);
    hand = { source, stopT, resume: 0, heard: "", unheard: "" };
    handSeen = undefined;
    st.phase = "hand";
    emit();
    if (stopT - t <= 1e-6) pauseForHand();
    else
      stopId = deps.setTimer(
        () => pauseForHand(),
        Math.max(1, Math.ceil((stopT - t) * 1000)),
      );
  }

  /** A hand lowered before its word ended: the voice just carries on. */
  function keepPlaying(by: string) {
    const source = (hand as Hand).source;
    clearStop();
    dropStopWaiters();
    handSeen = undefined;
    st.phase = source === "slide" ? "playing" : "teacher";
    hand = undefined;
    log("hand-lowered", { by, source });
    // The voice was turned back on while the hand was going up.
    if (source !== "slide" || muted || !restoreVoice()) emit();
  }

  /** Lowers the hand and resumes. Not while a question is open: the class
   * waits for the teacher to confirm the learner understood. */
  function cancelHand(opts?: { from?: "stop"; by?: string }) {
    if (destroyed || st.thread) return;
    const by = opts?.by ?? "learner";
    if (st.phase === "loading") {
      // Asked for while the slide was loading: it is simply withdrawn.
      if (handWanted) log("hand-lowered", { by, source: "loading" });
      handWanted = false;
      return;
    }
    if (st.phase === "hand" && hand) {
      keepPlaying(by);
      return;
    }
    if (st.phase !== "asking" || !hand) return;
    const h = hand;
    const clip = h.source === "slide" ? slideClip : teacherClip;
    // The learner lowering their own hand hears the sentence again; a hand
    // nothing came of goes on from where the voice stopped (the end of the
    // clip when it had run out).
    const t =
      opts?.from === "stop"
        ? h.ended
          ? (clip?.duration ?? h.stopT)
          : h.stopT
        : h.resume;
    hand = undefined;
    delete st.error;
    log("hand-lowered", { by, source: h.source, resume: t });
    if (h.source === "slide") {
      st.phase = "playing";
      resumeSlide(t);
    } else resumeTeacher(t);
  }

  function resumeInterrupted(by = "learner") {
    if (destroyed || !hand || hand.source !== "teacher" || !teacherClip) return;
    if (st.phase === "hand") {
      keepPlaying(by);
      return;
    }
    if (
      st.phase !== "asking" ||
      hand.ended ||
      hand.stopT >= spokenEnd(teacherClip)
    )
      return;
    const t = hand.stopT;
    hand = undefined;
    delete st.error;
    log("hand-lowered", { by, source: "teacher", resume: t });
    resumeTeacher(t);
  }

  function request(
    kind: "question" | "check",
    learner: string,
    extra: Pick<TurnRequest, "heard" | "unheard" | "check" | "duringCheck">,
  ): TurnRequest {
    const slide = deck.slides[st.slide];
    const plain = slidePlainText(slide, deps.hasPicture);
    const split = threadStart ?? st.history.length;
    const thread = st.history
      .slice(split)
      .slice(-CLASSROOM_LIMITS.thread)
      .map((h) => ({ ...h }));
    return {
      kind,
      deck: { title: deck.title },
      slide: {
        id: slide.id,
        title: slide.title,
        spoken: plain.spoken,
        shown: plain.shown,
      },
      learner,
      ...extra,
      history: st.history
        .slice(0, split)
        .slice(-CLASSROOM_LIMITS.history)
        .map((h) => ({ ...h })),
      ...(thread.length ? { thread } : {}),
    };
  }

  /** Waits until the class is stopped and ready for a message: a playing
   * slide or a speaking teacher stops at the end of the sentence, a slide or
   * verdict on its way is waited for. False when the class moved on. */
  async function reachStop(): Promise<boolean> {
    for (let n = 0; n < 6; n++) {
      if (destroyed) return false;
      const phase = st.phase;
      if (phase === "asking") return true;
      if (phase === "finished") return false;
      if (phase === "check" || phase === "review") {
        stopSpeech();
        return true;
      }
      if (unsettled()) {
        await new Promise<void>((wake) => settleWaiters.push(wake));
        continue;
      }
      if (phase !== "hand") {
        raiseHand();
        if (st.phase === "asking") return true;
        if (st.phase !== "hand") return false;
      }
      if (!(await new Promise<boolean>((done) => stopWaiters.push(done))))
        return false;
    }
    return false;
  }

  function ask(raw: string): Promise<boolean> {
    if (destroyed || st.phase === "finished" || asking)
      return Promise.resolve(false);
    const text = raw.trim();
    if (!text || text.length > CLASSROOM_LIMITS.learnerText)
      return Promise.resolve(false);
    asking = true;
    return (async () => {
      try {
        // Already stopped: the question goes at once, with no wait.
        if (st.phase !== "asking" && !(await reachStop())) return false;
        return await sendQuestion(text);
      } finally {
        asking = false;
      }
    })();
  }

  async function sendQuestion(text: string): Promise<boolean> {
    const inCheck = st.phase === "check" || st.phase === "review";
    const h = inCheck ? undefined : hand;
    if (destroyed || (!inCheck && (st.phase !== "asking" || !h))) return false;
    const slide = deck.slides[st.slide];
    const my = ++gen;
    const opens = !st.thread;
    const turn = request("question", text, {
      ...(h?.heard ? { heard: h.heard } : {}),
      ...(h?.unheard ? { unheard: h.unheard } : {}),
      ...(inCheck && slide.check
        ? {
            duringCheck: {
              prompt: slide.check.prompt,
              reviewed: st.phase === "review",
            },
          }
        : {}),
    });
    if (opens) threadStart = st.history.length;
    st.thread = true;
    st.history.push({ role: "learner", text });
    delete st.error;
    delete st.waiting;
    delete st.teacherText;
    delete st.teacherWords;
    if (!inCheck) {
      st.phase = "teacher";
      active = undefined;
    }
    emit();
    let reply: TeacherReply;
    try {
      reply = await deps.teacher(turn);
    } catch (error) {
      if (my !== gen) return true;
      log("teacher-failed", String(error));
      st.history.pop();
      if (opens) {
        st.thread = false;
        threadStart = undefined;
      }
      st.error = TEACHER_ERROR;
      if (inCheck) {
        if (st.thread) st.waiting = true;
      } else st.phase = "asking";
      emit();
      return false;
    }
    if (my !== gen) return true;
    st.history.push({ role: "teacher", text: reply.text });
    const resolved = reply.resolved !== false;
    if (resolved) {
      st.thread = false;
      threadStart = undefined;
    }
    if (inCheck) {
      await speakTeacher(reply.text, "aside");
      return true;
    }
    if (resolved) hand = undefined;
    await speakTeacher(
      reply.text,
      resolved ? "question" : "hold",
      reply.resume,
    );
    return true;
  }

  // -------------------------------------------------------------------------
  // Checks
  // -------------------------------------------------------------------------

  /** Stops whatever the teacher is saying and forgets it. */
  function silenceTeacher() {
    clearTick();
    speaker.pause();
    active = undefined;
    loaded = undefined;
    teacherClip = undefined;
  }

  async function answerCheck(
    answer: string | { choice: string },
  ): Promise<void> {
    if (destroyed || st.phase !== "check" || st.thread) return;
    const slide = deck.slides[st.slide];
    const check = slide.check;
    if (!check) return;
    let learner: string;
    if (typeof answer === "string") {
      if (check.kind !== "short") return;
      learner = answer.trim();
    } else {
      if (check.kind !== "choice") return;
      const option = check.options.find((o) => o.id === answer.choice);
      if (!option) return;
      learner = option.text;
    }
    learner = learner.slice(0, CLASSROOM_LIMITS.learnerText);
    if (!learner) return;
    const my = ++gen;
    silenceTeacher();
    const turn = request("check", learner, { check });
    st.history.push({ role: "learner", text: learner });
    delete st.error;
    delete st.teacherText;
    delete st.teacherWords;
    st.phase = "judging";
    emit();
    let reply: TeacherReply;
    try {
      reply = await deps.teacher(turn);
    } catch (error) {
      if (my !== gen) return;
      log("teacher-failed", String(error));
      st.history.pop();
      st.error = TEACHER_ERROR;
      st.phase = "check";
      emit();
      return;
    }
    if (my !== gen) return;
    const verdict: CheckVerdict = reply.verdict ?? "partly";
    st.checks[slide.id] = verdict;
    st.check = {
      ...(st.check as NonNullable<PlayerState["check"]>),
      answer: check.answer,
      verdict,
    };
    st.history.push({ role: "teacher", text: reply.text });
    st.phase = "review";
    progress();
    log("verdict", { slide: slide.id, verdict });
    await speakTeacher(reply.text, "review");
  }

  function skipCheck() {
    if (destroyed || st.phase !== "check" || st.thread) return;
    const slide = deck.slides[st.slide];
    if (!slide.check) return;
    gen++;
    silenceTeacher();
    st.checks[slide.id] = "skipped";
    st.check = {
      ...(st.check as NonNullable<PlayerState["check"]>),
      answer: slide.check.answer,
      verdict: "skipped",
    };
    delete st.teacherText;
    delete st.teacherWords;
    delete st.error;
    st.phase = "review";
    progress();
    emit();
  }

  function continueAfterCheck() {
    if (destroyed || st.phase !== "review" || st.thread) return;
    gen++;
    silenceTeacher();
    delete st.teacherText;
    delete st.teacherWords;
    void advance();
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  function pause() {
    if (destroyed) return;
    if (st.phase === "playing" && advanceDue) {
      clearAuto();
      pausedAt = slideClip?.duration ?? 0;
      pausedPhase = "playing";
      st.phase = "paused";
      emit();
      return;
    }
    if (!active || (st.phase !== "playing" && st.phase !== "teacher")) return;
    pausedAt = speaker.time();
    speaker.pause();
    clearTick();
    clearStop();
    pausedPhase = st.phase;
    update(pausedAt);
    st.phase = "paused";
    emit();
  }

  function resume() {
    if (destroyed || st.phase !== "paused") return;
    if (pausedPhase === "teacher") resumeTeacher(pausedAt);
    else if (advanceDue) {
      st.phase = "playing";
      emit();
      armAdvance();
    } else {
      st.phase = "playing";
      resumeSlide(pausedAt);
    }
  }

  async function next(): Promise<void> {
    if (destroyed || st.phase === "finished" || st.thread) return;
    const slide = deck.slides[st.slide];
    if (slide?.check && st.checks[slide.id] === undefined)
      st.checks[slide.id] = "skipped";
    await advance();
  }

  /** Swaps the silent copy back for the real narration kept at mute time.
   * Returns true when it took over (and emitted). */
  function restoreVoice(): boolean {
    const real = mutedReal;
    const silent = slideClip;
    if (
      !real ||
      real.slide !== st.slide ||
      !silent ||
      silent.url !== undefined ||
      destroyed ||
      // A hand is waiting for the silent clip to reach its word end: the swap
      // waits until the hand has landed (or is lowered).
      (st.phase === "hand" && hand?.source === "slide")
    )
      return false;
    mutedReal = undefined;
    const map = (t: number) => mapTime(silent.words, real.clip.words, t);
    if (slideResume !== undefined) slideResume = map(slideResume);
    // A raised hand's times were taken on the silent clip too.
    if (hand?.source === "slide")
      hand = { ...hand, stopT: map(hand.stopT), resume: map(hand.resume) };
    slideClip = real.clip;
    durations[st.slide] = real.clip.duration;
    loaded = undefined;
    if (st.phase === "playing" && active === "slide") {
      const t = map(speaker.time());
      speaker.pause();
      clearTick();
      resumeSlide(t);
    } else if (
      st.phase === "playing" &&
      active === undefined &&
      reloading !== undefined
    ) {
      // The silent clip is still loading: drop that load and start the real
      // clip where the silent one was going to.
      const t = map(reloading);
      reloading = undefined;
      gen++;
      resumeSlide(t);
    } else if (st.phase === "paused" && pausedPhase === "playing") {
      pausedAt = map(pausedAt);
      st.time = pausedAt;
      update(pausedAt);
      emit();
    } else {
      // Mid-teacher or in a check: the slide reloads when it next plays.
      emit();
    }
    return true;
  }

  function setMuted(value: boolean) {
    if (destroyed || muted === value) return;
    muted = value;
    st.muted = value;
    if (!value && restoreVoice()) return;
    if (
      value &&
      st.phase === "playing" &&
      active === "slide" &&
      slideClip?.url !== undefined
    ) {
      const t = speaker.time();
      speaker.pause();
      clearTick();
      resumeSlide(t);
    } else emit();
  }

  // Warm the first two slides' narration as soon as the deck arrives, so
  // pressing play does not wait for a cold synthesis.
  prefetch(st.slide);
  prefetch(st.slide + 1);

  return {
    start: () => goTo(startAt),
    pause,
    resume,
    togglePause() {
      if (st.phase === "paused") resume();
      else pause();
    },
    next,
    back: () => goTo(st.slide - 1),
    goTo,
    seek,
    setMuted,
    raiseHand,
    ask,
    cancelHand,
    resumeInterrupted,
    answerCheck,
    skipCheck,
    continueAfterCheck,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      gen++;
      dropStopWaiters();
      for (const wake of settleWaiters.splice(0)) wake();
      clearTick();
      clearStop();
      clearAuto();
      speaker.pause();
    },
    state: snapshot,
  };
}
