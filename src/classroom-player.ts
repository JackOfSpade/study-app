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
} from "./classroom-timing";
import type { Alignment, CheckVerdict, SpokenWord } from "./classroom-types";

export interface Speaker {
  load(url: string | undefined, durationSec: number): Promise<void>;
  play(fromSec: number): void;
  pause(): void;
  time(): number;
  onEnded(cb: () => void): void;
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
  checks: Record<string, CheckVerdict>;
  error?: string;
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
  history: HistoryTurn[];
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
}

export interface Player {
  start(): Promise<void>;
  pause(): void;
  resume(): void;
  togglePause(): void;
  next(): Promise<void>;
  back(): Promise<void>;
  goTo(i: number): Promise<void>;
  setMuted(b: boolean): void;
  raiseHand(): void;
  ask(text: string): Promise<void>;
  cancelHand(): void;
  answerCheck(answer: string | { choice: string }): Promise<void>;
  skipCheck(): void;
  continueAfterCheck(): void;
  destroy(): void;
  state(): PlayerState;
}

export const VOICE_NOTICE = "The voice is unavailable; captions continue.";
export const TEACHER_ERROR = "The teacher could not answer. Try again.";
export const TICK_MS = 100;
export const ADVANCE_MS = 600;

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

interface Hand {
  source: "slide" | "teacher";
  stopT: number;
  resume: number;
  heard: string;
  unheard: string;
}

type Purpose = "question" | "prompt" | "review";

export function createPlayer(deps: PlayerDeps): Player {
  const { deck, speaker } = deps;
  const count = deck.slides.length;
  const log = (type: string, data?: unknown) => deps.log?.(type, data);
  const st: PlayerState = {
    phase: "loading",
    slide: Math.max(0, Math.min(count - 1, Math.trunc(deps.startSlide ?? 0))),
    slideCount: count,
    revealed: [],
    captionWords: [],
    muted: false,
    history: [],
    checks: { ...deps.checks },
  };
  const revealed = new Set<number>();
  let muted = false;
  let destroyed = false;
  let gen = 0;
  let slideClip: Clip | undefined;
  let teacherClip: (Clip & { purpose: Purpose; resume?: string }) | undefined;
  let loaded: "slide" | "teacher" | undefined;
  let active: "slide" | "teacher" | undefined;
  let tickId: number | undefined;
  let stopId: number | undefined;
  let autoId: number | undefined;
  let advanceDue = false;
  let hand: Hand | undefined;
  let slideResume: number | undefined;
  let pausedAt = 0;
  let pausedPhase: "playing" | "teacher" = "playing";

  function snapshot(): PlayerState {
    const out: PlayerState = {
      ...st,
      revealed: [...revealed].sort((a, b) => a - b),
      captionWords: st.captionWords.map((w) => ({ ...w })),
      history: st.history.map((h) => ({ ...h })),
      checks: { ...st.checks },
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
  const emit = () => {
    if (!destroyed) deps.onChange(snapshot());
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
    if (!deps.voice || muted || !slide) return;
    try {
      const { spoken } = parseScript(slide.script);
      void Promise.resolve(deps.voice.speak(spoken)).catch(() => undefined);
    } catch {
      /* a slide that cannot be parsed is reported when it is reached */
    }
  }

  function startSlidePlay(t: number) {
    if (destroyed || !slideClip) return;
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
    slideClip = silent;
    if (slideResume !== undefined)
      slideResume = mapTime(old.words, silent.words, slideResume);
    return mapTime(old.words, silent.words, t);
  }

  /** Plays the slide's narration from `t`, reloading the speaker if it holds
   * something else or the slide must now be silent. */
  function resumeSlide(t: number) {
    if (!slideClip) return;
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
      try {
        const clip = await loadClip(slideClip as Clip);
        if (my !== gen) return;
        slideClip = clip;
      } catch {
        if (my !== gen) return;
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
    autoId = deps.setTimer(() => {
      autoId = undefined;
      advanceDue = false;
      void advance();
    }, ADVANCE_MS);
  }

  function slideEnded() {
    clearTick();
    clearStop();
    const clip = slideClip;
    active = undefined;
    if (!clip) return;
    for (const block of clip.reveal.keys()) revealed.add(block);
    st.captionWords = captionWords(clip.text, clip.words, clip.duration);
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
    if (st.phase === "hand") pauseForHand();
    else if (active === "slide" && st.phase === "playing") slideEnded();
    else if (active === "teacher") teacherEnded();
  });

  async function speakTeacher(text: string, purpose: Purpose, resume?: string) {
    const my = gen;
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

  async function goTo(i: number): Promise<void> {
    if (destroyed) return;
    if (count === 0) return finish();
    const to = Math.max(0, Math.min(count - 1, Math.trunc(i)));
    const my = ++gen;
    clearTick();
    clearStop();
    clearAuto();
    speaker.pause();
    active = undefined;
    loaded = undefined;
    advanceDue = false;
    hand = undefined;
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
    startSlidePlay(0);
    prefetch(to + 1);
  }

  // -------------------------------------------------------------------------
  // The raised hand
  // -------------------------------------------------------------------------

  /** Records what was heard up to `t` and opens the question box. */
  function openAsking(source: "slide" | "teacher", clip: Clip, t: number) {
    const { heard, unheard } = heardSplit(clip.text, clip.words, t);
    const resume = resumeTime(clip.text, clip.words, clip.times, t);
    hand = { source, stopT: t, resume, heard, unheard };
    if (source === "slide") slideResume = resume;
    delete st.error;
    st.phase = "asking";
    emit();
    log("hand", { source, stopT: t, resume });
  }

  function pauseForHand() {
    stopId = undefined;
    if (st.phase !== "hand" || !hand) return;
    clearStop();
    clearTick();
    speaker.pause();
    active = undefined;
    const clip = hand.source === "slide" ? slideClip : teacherClip;
    if (clip) openAsking(hand.source, clip, hand.stopT);
  }

  function raiseHand() {
    if (destroyed) return;
    if (st.phase === "paused") {
      const source = pausedPhase === "teacher" ? "teacher" : "slide";
      const clip = source === "teacher" ? teacherClip : slideClip;
      if (!clip) return;
      clearAuto();
      advanceDue = false;
      openAsking(source, clip, pausedAt);
      return;
    }
    const source =
      st.phase === "playing" && active === "slide"
        ? "slide"
        : st.phase === "teacher" &&
            active === "teacher" &&
            teacherClip?.purpose === "question"
          ? "teacher"
          : undefined;
    const clip = source === "slide" ? slideClip : teacherClip;
    if (!source || !clip) return;
    const t = speaker.time();
    const stopT = stopTime(clip.words, t);
    hand = { source, stopT, resume: 0, heard: "", unheard: "" };
    st.phase = "hand";
    emit();
    if (stopT - t <= 1e-6) pauseForHand();
    else
      stopId = deps.setTimer(
        pauseForHand,
        Math.max(1, Math.ceil((stopT - t) * 1000)),
      );
  }

  function cancelHand() {
    if (st.phase === "hand" && hand) {
      clearStop();
      st.phase = hand.source === "slide" ? "playing" : "teacher";
      hand = undefined;
      emit();
      return;
    }
    if (st.phase !== "asking" || !hand) return;
    const h = hand;
    hand = undefined;
    delete st.error;
    if (h.source === "slide") {
      st.phase = "playing";
      resumeSlide(h.resume);
    } else resumeTeacher(h.resume);
  }

  function request(
    kind: "question" | "check",
    learner: string,
    extra: Pick<TurnRequest, "heard" | "unheard" | "check">,
  ): TurnRequest {
    const slide = deck.slides[st.slide];
    const plain = slidePlainText(slide);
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
        .slice(-CLASSROOM_LIMITS.history)
        .map((h) => ({ ...h })),
    };
  }

  async function ask(raw: string): Promise<void> {
    if (destroyed || st.phase !== "asking" || !hand) return;
    const text = raw.trim();
    if (!text || text.length > CLASSROOM_LIMITS.learnerText) return;
    const h = hand;
    const my = ++gen;
    const turn = request("question", text, {
      ...(h.heard ? { heard: h.heard } : {}),
      ...(h.unheard ? { unheard: h.unheard } : {}),
    });
    st.history.push({ role: "learner", text });
    delete st.error;
    delete st.teacherText;
    delete st.teacherWords;
    st.phase = "teacher";
    active = undefined;
    emit();
    let reply: TeacherReply;
    try {
      reply = await deps.teacher(turn);
    } catch (error) {
      if (my !== gen) return;
      log("teacher-failed", String(error));
      st.history.pop();
      st.error = TEACHER_ERROR;
      st.phase = "asking";
      emit();
      return;
    }
    if (my !== gen) return;
    hand = undefined;
    st.history.push({ role: "teacher", text: reply.text });
    await speakTeacher(reply.text, "question", reply.resume);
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
    if (destroyed || st.phase !== "check") return;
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
    if (destroyed || st.phase !== "check") return;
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
    if (destroyed || st.phase !== "review") return;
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
    if (destroyed || st.phase === "finished") return;
    const slide = deck.slides[st.slide];
    if (slide?.check && st.checks[slide.id] === undefined)
      st.checks[slide.id] = "skipped";
    await advance();
  }

  function setMuted(value: boolean) {
    if (destroyed || muted === value) return;
    muted = value;
    st.muted = value;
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

  return {
    start: () => goTo(deps.startSlide ?? 0),
    pause,
    resume,
    togglePause() {
      if (st.phase === "paused") resume();
      else pause();
    },
    next,
    back: () => goTo(st.slide - 1),
    goTo,
    setMuted,
    raiseHand,
    ask,
    cancelHand,
    answerCheck,
    skipCheck,
    continueAfterCheck,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      gen++;
      clearTick();
      clearStop();
      clearAuto();
      speaker.pause();
    },
    state: snapshot,
  };
}
