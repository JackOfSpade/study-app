/**
 * The live class's speech queue (docs/LIVE_TUTOR_PLAN.md, "Speech (browser)"):
 * the tutor's reply arrives sentence by sentence, each sentence becomes one
 * clip, and the clips play in order, back to back. The queue knows, per word,
 * what has been played, so an interruption yields exactly what the learner
 * heard and what they did not, and a sentence's tags fire when the voice
 * reaches their place. No DOM: the view gives it a clip source and something
 * that plays a url; time is otherwise kept on an injected clock. Word and
 * stop rules are the scripted class's (src/classroom-timing.ts).
 */
import {
  alignToSpoken,
  heardSplit,
  silentAlignment,
  spokenWords,
  stopTime,
} from "./classroom-timing";
import type { Alignment, SpokenWord } from "./classroom-types";

/** One sentence's clip. Without a `url` the sentence keeps the clip's timing
 * but is played on the clock, with no sound. */
export interface LiveClip {
  url?: string;
  alignment: Alignment;
  /** A streamed clip: the alignment of each chunk, every one with times that
   * restart at zero. When present they are joined with a running offset
   * (`mergeAlignmentChunks`) and used instead of `alignment`, so tag times
   * and the cut at a barge-in are on the clip's own clock. */
  chunks?: readonly Alignment[];
  /** Seconds. When missing or unusable, the end of the alignment is used. */
  duration?: number;
}

/** Plays one clip at a time. `time()` is seconds into the clip being played. */
export interface LiveAudio {
  /** Starts `url` at `at` seconds (0 when absent). A throw or a rejected
   * promise means the clip cannot be played and the sentence goes on
   * silently, unless the player has paused or restarted it since (an
   * element rejects a play() that pause() interrupts; that is ignored). */
  play(url: string, at?: number): void | Promise<void>;
  pause(): void;
  time(): number;
  /** Called once, when the player is created. */
  onEnded(cb: () => void): void;
  setRate?(rate: number): void;
  /** Volume from 0 to 1 (a barge-in ducks the tutor to about 0.2). */
  setVolume?(volume: number): void;
  /** A clip that will be played next, so the hand-over has no gap. */
  preload?(url: string): void;
}

/** A control tag of the tutor's reply, at a character offset of the sentence
 * that carries it. */
export interface LiveTag {
  at: number;
}

export interface LiveSentence<T extends LiveTag = LiveTag> {
  text: string;
  tags: readonly T[];
}

export type LivePhase = "idle" | "loading" | "speaking" | "paused";

export interface LivePlayerState {
  phase: LivePhase;
  /** The sentence being spoken or waited for (the number `enqueue` returned). */
  sentence: number | undefined;
  /** Seconds into that sentence. */
  time: number;
  /** Sentences waiting behind it. */
  queued: number;
  /** The sentence being spoken is running on the clock, without sound. */
  silent: boolean;
  /** Sentences so far whose clip could not be fetched or played and were
   * spoken silently instead. */
  failures: number;
  /** Why the latest of those failed: its clip could not be fetched, play()
   * threw or rejected, or the clock of a sounded clip did not move. */
  lastFailure?: LiveFailure;
}

export type LiveFailure = "fetch" | "rejected" | "stalled";

export interface LiveStop {
  /** Every word played of the reply that was being spoken. */
  heard: string;
  /** The rest of the cut sentence and the sentences still queued, clipped as
   * the scripted class clips it (700 characters, then "…"). */
  unheard: string;
  /** The sentence that was cut part-way, when one was. */
  cutSentence?: number;
}

export interface LivePlayerDeps<T extends LiveTag = LiveTag> {
  /** One sentence to one clip. Absent: there is no voice and every sentence
   * runs on the clock. */
  speak?(text: string, signal: AbortSignal): Promise<LiveClip>;
  /** Absent: clips are never sounded. */
  audio?: LiveAudio;
  /** Milliseconds. */
  now(): number;
  setTimer(fn: () => void, ms: number): number;
  clearTimer(id: number): void;
  onState?(state: LivePlayerState): void;
  onTag?(tag: T, sentenceIndex: number): void;
  onSentenceStart?(sentenceIndex: number): void;
  /** `stop` cut this sentence part-way: `heardChars` characters of its text
   * were heard. Called before the sentence ends. */
  onCut?(sentenceIndex: number, heardChars: number): void;
  /** The last sentence of a reply closed with `endOfReply` has finished. Not
   * called for a reply that was stopped. */
  onIdle?(): void;
  /** Starting pace and mute, so the first clip is not requested for nothing. */
  rate?: number;
  muted?: boolean;
}

export interface LivePlayer<T extends LiveTag = LiveTag> {
  /** Queues a sentence and asks for its clip. Returns its number, counted
   * from 0 over the player's life (-1 once destroyed). */
  enqueue(sentence: LiveSentence<T>): number;
  endOfReply(): void;
  stop(): LiveStop;
  pause(): void;
  resume(): void;
  setRate(rate: number): void;
  setMuted(muted: boolean): void;
  /** Lowers the sound to `level` (default 0.2) without pausing: the first
   * step of a barge-in, before it is confirmed. */
  duck(level?: number): void;
  /** Back to full volume. */
  unduck(): void;
  /** The words played so far of the reply being spoken, or of the last one
   * spoken when nothing is playing. */
  spokenSoFar(): string;
  state(): LivePlayerState;
  destroy(): void;
}

/** Clip requests allowed at once: the sentence being said and the one after. */
export const LIVE_PREFETCH = 2;
/** A sounded clip whose time has not moved for this long is treated as
 * stuck and the sentence goes on silently, so the class never hangs on it. */
export const LIVE_STALL_MS = 500;
export const LIVE_RATE_RANGE = { min: 0.5, max: 2 } as const;

/** Slack for comparing clip times (seconds). */
const EPS = 1e-6;
/** The shortest wait before looking at a sounded clip's time again. */
const POLL_MS = 20;

const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);

/** The volume of a ducked tutor. */
export const LIVE_DUCK_LEVEL = 0.2;

/**
 * Joins the alignments of streamed chunks into one. Each chunk's times
 * restart at zero, so a running offset (the end of everything before it) is
 * added to the chunk's character start and end times.
 */
export function mergeAlignmentChunks(chunks: readonly Alignment[]): Alignment {
  const merged: Alignment = { chars: [], starts: [], ends: [] };
  let offset = 0;
  for (const chunk of chunks) {
    let end = offset;
    chunk.chars.forEach((char, i) => {
      const start = offset + (chunk.starts[i] ?? 0);
      const stop = offset + (chunk.ends[i] ?? chunk.starts[i] ?? 0);
      merged.chars.push(char);
      merged.starts.push(start);
      merged.ends.push(stop);
      if (finite(stop)) end = Math.max(end, stop);
    });
    offset = end;
  }
  return merged;
}

interface Item<T extends LiveTag> {
  index: number;
  reply: number;
  text: string;
  /** Ordered by offset. */
  tags: T[];
  clip: "none" | "pending" | "ready";
  abort?: AbortController;
  dropped: boolean;
  url?: string;
  /** The clip could not be played; the sentence stays on the clock. */
  noSound: boolean;
  words: SpokenWord[];
  duration: number;
  /** Seconds at which each tag is reached; Infinity for the sentence's end. */
  tagTimes: number[];
  fired: number;
  /** A stop is waiting for this time (the end of the word being said). */
  stopAt?: number;
  /** Where the heard text ends when stopped. */
  cutChar: number;
}

export function createLivePlayer<T extends LiveTag = LiveTag>(
  deps: LivePlayerDeps<T>,
): LivePlayer<T> {
  const { audio } = deps;
  let destroyed = false;
  let paused = false;
  let muted = deps.muted === true;
  let rate = clampRate(deps.rate ?? 1);
  let failures = 0;
  let lastFailure: LiveFailure | undefined;
  let nextIndex = 0;
  /** Sentences between two `endOfReply` calls (or stops) share a number. */
  let reply = 0;
  /** `endOfReply` was called and its last sentence has not finished yet. */
  let idleOwed = false;
  let inFlight = 0;

  const queue: Item<T>[] = [];
  let current: Item<T> | undefined;
  /** `current` has begun (its clip arrived and it was not paused away). */
  let started = false;

  // The transport of the sentence being said: a sounded clip, or the clock.
  let mode: "sound" | "clock" = "clock";
  let running = false;
  /** Counts `run` calls, so a late answer from an earlier one can be told. */
  let runs = 0;
  let base = 0;
  let startedAt = 0;
  let timer: number | undefined;
  let lastSeen = 0;
  let stuckSince: number | undefined;

  /** What has been played of the reply being spoken, sentence by sentence. */
  let said: string[] = [];
  let saidReply = -1;

  function clampRate(n: number) {
    if (!finite(n) || n <= 0) return 1;
    return Math.min(LIVE_RATE_RANGE.max, Math.max(LIVE_RATE_RANGE.min, n));
  }

  function time(): number {
    if (!current || !started) return 0;
    if (!running) return base;
    if (mode === "sound" && audio) {
      const t = audio.time();
      return finite(t) && t >= 0 ? t : base;
    }
    return Math.min(
      current.duration,
      base + ((deps.now() - startedAt) * rate) / 1000,
    );
  }

  function state(): LivePlayerState {
    const phase: LivePhase = paused
      ? "paused"
      : current && started
        ? "speaking"
        : current || queue.length
          ? "loading"
          : "idle";
    return {
      phase,
      sentence: current?.index,
      time: time(),
      queued: queue.length,
      silent: !!current && started && mode === "clock",
      failures,
      ...(lastFailure ? { lastFailure } : {}),
    };
  }

  function emit() {
    if (!destroyed) deps.onState?.(state());
  }

  function clearTimer() {
    if (timer !== undefined) deps.clearTimer(timer);
    timer = undefined;
  }

  // ---------------------------------------------------------------------
  // Clips
  // ---------------------------------------------------------------------

  /** Word and tag times of `item` from an alignment. */
  function setTiming(item: Item<T>, alignment: Alignment, duration?: number) {
    const times = alignToSpoken(item.text, alignment);
    const words = spokenWords(item.text, times, alignment);
    const lastWord = words[words.length - 1];
    const wordsEnd = lastWord ? lastWord.end : 0;
    item.words = words;
    // A clip is never shorter than its last word: the word must be able to
    // finish on the clock too.
    item.duration = Math.max(
      wordsEnd,
      finite(duration) && duration > 0
        ? duration
        : ([...alignment.ends].reverse().find(finite) ?? 0),
    );
    const textEnd = lastWord ? lastWord.charEnd : 0;
    item.tagTimes = item.tags.map((tag) =>
      !finite(tag.at) || tag.at <= 0
        ? 0
        : tag.at >= textEnd
          ? Infinity
          : (times[Math.floor(tag.at)] ?? Infinity),
    );
  }

  function makeSilent(item: Item<T>) {
    delete item.url;
    setTiming(item, silentAlignment(item.text));
    item.clip = "ready";
  }

  function request(item: Item<T>, speak: NonNullable<typeof deps.speak>) {
    const controller = new AbortController();
    item.clip = "pending";
    item.abort = controller;
    inFlight++;
    let answer: Promise<LiveClip>;
    try {
      answer = speak(item.text, controller.signal);
    } catch (error) {
      answer = Promise.reject(error);
    }
    const settle = (clip: LiveClip | undefined) => {
      // A dropped sentence gave its place back when it was dropped.
      if (item.dropped || destroyed) return;
      inFlight--;
      delete item.abort;
      let usable = false;
      if (clip) {
        try {
          setTiming(
            item,
            clip.chunks?.length
              ? mergeAlignmentChunks(clip.chunks)
              : clip.alignment,
            clip.duration,
          );
          if (typeof clip.url === "string" && clip.url) item.url = clip.url;
          item.clip = "ready";
          usable = true;
        } catch {
          usable = false;
        }
      }
      if (!usable) {
        failures++;
        lastFailure = "fetch";
        item.noSound = true;
        makeSilent(item);
      } else if (item.url && !muted) audio?.preload?.(item.url);
      if (current === item && !started) begin();
      else if (!usable) emit();
      pump();
    };
    answer.then(
      (clip) => settle(clip),
      () => settle(undefined),
    );
  }

  /** Asks for the clips of the next sentences, in order, a few at a time. */
  function pump() {
    if (destroyed) return;
    const { speak } = deps;
    for (const item of current ? [current, ...queue] : queue) {
      if (item.clip !== "none") continue;
      // Nothing to say (a sentence that only carries tags) needs no clip.
      if (!speak || !item.text.trim()) {
        makeSilent(item);
        continue;
      }
      // A muted class asks for no clips; a sentence reached while muted is
      // made silent then, so unmuting can still fetch the ones behind it.
      if (muted) continue;
      if (inFlight >= LIVE_PREFETCH) break;
      request(item, speak);
    }
  }

  function drop(item: Item<T>) {
    item.dropped = true;
    if (item.clip === "pending") {
      inFlight--;
      item.abort?.abort();
    }
    delete item.abort;
  }

  // ---------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------

  /** Runs the current sentence from `at`, sounded when it can be. */
  function run(at: number) {
    const item = current;
    if (!item) return;
    base = at;
    startedAt = deps.now();
    running = true;
    lastSeen = at;
    stuckSince = undefined;
    mode = item.url && audio && !muted && !item.noSound ? "sound" : "clock";
    const mine = ++runs;
    if (mode === "sound" && audio && item.url) {
      // Only the run still in force can fail its clip. A real element
      // rejects a pending play() when it is paused before sound starts, so a
      // rejection after a pause, a mute or a restart says nothing about
      // whether the clip can be played.
      const failed = () => {
        if (mine === runs && running) soundFailed(item, "rejected");
      };
      try {
        audio.setRate?.(rate);
        const played: unknown = audio.play(item.url, at);
        if (played instanceof Promise) played.then(undefined, failed);
      } catch {
        failed();
        return;
      }
    }
    schedule();
  }

  function halt() {
    clearTimer();
    if (!running) return;
    base = time();
    running = false;
    if (mode === "sound") audio?.pause();
  }

  /** The clip would not play, or stopped moving: the sentence carries on from
   * the same place on the clock. */
  function soundFailed(item: Item<T>, why: LiveFailure) {
    if (destroyed || current !== item || item.noSound) return;
    item.noSound = true;
    failures++;
    lastFailure = why;
    if (started && running && mode === "sound") {
      const at = Math.max(base, lastSeen);
      clearTimer();
      running = false;
      audio?.pause();
      run(at);
    }
    emit();
  }

  function fireTags(item: Item<T>, t: number) {
    while (item.fired < item.tags.length) {
      const k = item.fired;
      const at = item.tagTimes[k];
      if (at > t + EPS) return;
      // In a sentence being stopped, a tag fires only if the voice got to it:
      // strictly before the stop, or no later than the last heard character.
      if (
        item.stopAt !== undefined &&
        !(at < item.stopAt - EPS || item.tags[k].at <= item.cutChar)
      )
        return;
      item.fired++;
      deps.onTag?.(item.tags[k], item.index);
      // The callback may have stopped or destroyed the player.
      if (destroyed || current !== item) return;
    }
  }

  function schedule() {
    clearTimer();
    const item = current;
    if (!item || !started || !running || destroyed) return;
    const t = time();
    let next = item.stopAt ?? Infinity;
    if (item.fired < item.tags.length)
      next = Math.min(next, item.tagTimes[item.fired]);
    if (mode === "clock") next = Math.min(next, item.duration);
    // Rounded up, less the slack `tick` allows, so a wait that is a whole
    // number of milliseconds is not stretched by a rounding error.
    let ms = Math.max(0, Math.ceil(((next - t) * 1000) / rate - EPS * 1000));
    // A sounded clip keeps its own time: look again at least often enough to
    // notice one that has stopped moving, and never spin.
    if (mode === "sound")
      ms = Math.min(LIVE_STALL_MS, Math.max(POLL_MS, finite(ms) ? ms : 0));
    timer = deps.setTimer(() => {
      timer = undefined;
      tick();
    }, ms);
  }

  function tick() {
    const item = current;
    if (!item || !started || !running || destroyed) return;
    const t = time();
    fireTags(item, t);
    if (destroyed || current !== item || !running) return;
    if (item.stopAt !== undefined && t >= item.stopAt - EPS) {
      completeStop();
      return;
    }
    if (mode === "clock") {
      if (t >= item.duration - EPS) {
        sentenceEnded();
        return;
      }
    } else if (t <= lastSeen + EPS) {
      const now = deps.now();
      if (stuckSince === undefined) stuckSince = now;
      else if (now - stuckSince >= LIVE_STALL_MS) {
        soundFailed(item, "stalled");
        return;
      }
    } else {
      stuckSince = undefined;
      lastSeen = t;
    }
    schedule();
  }

  function begin() {
    const item = current;
    if (!item || started || paused || destroyed || item.clip !== "ready")
      return;
    started = true;
    if (saidReply !== item.reply) {
      saidReply = item.reply;
      said = [];
    }
    run(0);
    emit();
    deps.onSentenceStart?.(item.index);
    if (destroyed || current !== item) return;
    // Tags at the very start, and a sentence with nothing to say.
    tick();
  }

  function advance() {
    if (destroyed || current) return;
    const next = queue.shift();
    if (!next) {
      emit();
      if (idleOwed) {
        idleOwed = false;
        deps.onIdle?.();
      }
      return;
    }
    current = next;
    started = false;
    pump();
    // Still not asked for: the class is muted, so it is spoken on the clock.
    if (next.clip === "none") makeSilent(next);
    if (next.clip === "ready" && !paused) begin();
    else emit();
  }

  function leaveCurrent() {
    clearTimer();
    running = false;
    current = undefined;
    started = false;
  }

  function sentenceEnded() {
    const item = current;
    if (!item) return;
    if (item.stopAt !== undefined) {
      completeStop();
      return;
    }
    fireTags(item, Infinity);
    if (destroyed || current !== item) return;
    if (item.text.trim()) said.push(item.text.trim());
    leaveCurrent();
    advance();
  }

  /** The word being said when the learner cut in has ended. */
  function completeStop() {
    const item = current;
    if (!item) return;
    halt();
    // A tag touching the last word heard was reached, whatever its time: it
    // is timed at the start of the next word, which punctuation or a pause
    // in the voice puts after the moment the word ended.
    while (
      item.fired < item.tags.length &&
      item.tags[item.fired].at <= item.cutChar
    ) {
      const tag = item.tags[item.fired++];
      deps.onTag?.(tag, item.index);
      if (destroyed || current !== item) return;
    }
    const heard = item.text.slice(0, item.cutChar).trim();
    if (heard) said.push(heard);
    leaveCurrent();
    advance();
  }

  audio?.onEnded(() => {
    if (destroyed || !current || !started || !running || mode !== "sound")
      return;
    running = false;
    base = current.duration;
    clearTimer();
    sentenceEnded();
  });

  // ---------------------------------------------------------------------
  // The public surface
  // ---------------------------------------------------------------------

  function enqueue(sentence: LiveSentence<T>): number {
    if (destroyed) return -1;
    const item: Item<T> = {
      index: nextIndex++,
      reply,
      text: sentence.text,
      tags: [...sentence.tags].sort((a, b) => a.at - b.at),
      clip: "none",
      dropped: false,
      noSound: false,
      words: [],
      duration: 0,
      tagTimes: [],
      fired: 0,
      cutChar: 0,
    };
    queue.push(item);
    pump();
    if (!current) advance();
    else emit();
    return item.index;
  }

  function endOfReply() {
    if (destroyed) return;
    reply++;
    if (current || queue.length) {
      idleOwed = true;
      return;
    }
    idleOwed = false;
    deps.onIdle?.();
  }

  function spokenSoFar(): string {
    const parts = [...said];
    const item = current;
    if (item && started && item.reply === saidReply) {
      const t = Math.min(time(), item.stopAt ?? Infinity);
      const { heard } = heardSplit(item.text, item.words, t + EPS);
      if (heard) parts.push(heard);
    }
    return parts.join(" ");
  }

  function stop(): LiveStop {
    if (destroyed) return { heard: "", unheard: "" };
    idleOwed = false;
    reply++;
    const rest: string[] = [];
    const heardParts: string[] = [];
    let cutSentence: number | undefined;
    let cutChars = 0;
    const item = current;
    let stopNow = false;
    if (item && started) {
      if (item.reply === saidReply) heardParts.push(...said);
      if (item.stopAt !== undefined) {
        // Already stopping: the same cut is reported again.
        const heard = item.text.slice(0, item.cutChar).trim();
        if (heard) heardParts.push(heard);
        rest.push(item.text.slice(item.cutChar));
        cutSentence = item.index;
        cutChars = item.cutChar;
      } else {
        const t = time();
        // A paused voice is between sounds already: nothing more is played.
        const stopT = running ? stopTime(item.words, t) : t;
        let cut = 0;
        for (const word of item.words) {
          if (word.end <= stopT + EPS) cut = word.charEnd;
          else break;
        }
        const heard = item.text.slice(0, cut).trim();
        const unheard = item.text.slice(cut).trim();
        if (heard) heardParts.push(heard);
        if (unheard) {
          // Otherwise the last word is being said: the sentence just ends,
          // and its closing tags count as reached.
          rest.push(unheard);
          cutSentence = item.index;
          cutChars = cut;
          item.stopAt = stopT;
          item.cutChar = cut;
          stopNow = !running || stopT - t <= EPS;
        }
      }
    } else if (item) {
      // Still waiting for its clip: none of it was heard.
      if (item.reply === saidReply) heardParts.push(...said);
      rest.push(item.text);
      drop(item);
      leaveCurrent();
    } else heardParts.push(...said);
    for (const queued of queue.splice(0)) {
      rest.push(queued.text);
      drop(queued);
    }
    const unheardAll = rest
      .map((text) => text.trim())
      .filter(Boolean)
      .join(" ");
    const result: LiveStop = {
      heard: heardParts.join(" "),
      // heardSplit with no words clips the whole text the way the scripted
      // class clips what was not heard.
      unheard: heardSplit(unheardAll, [], 0).unheard,
      ...(cutSentence === undefined ? {} : { cutSentence }),
    };
    // Before the cut sentence can end: the class marks its record of it.
    if (cutSentence !== undefined) deps.onCut?.(cutSentence, cutChars);
    if (destroyed) return result;
    if (stopNow) completeStop();
    else {
      // The timer now aims at the end of the word.
      if (current && started && running) schedule();
      emit();
    }
    return result;
  }

  function pause() {
    if (destroyed || paused) return;
    paused = true;
    halt();
    emit();
  }

  function resume() {
    if (destroyed || !paused) return;
    paused = false;
    if (current && started) {
      run(base);
      emit();
    } else if (current && current.clip === "ready") begin();
    else emit();
  }

  function setRate(next: number) {
    if (destroyed) return;
    const to = clampRate(next);
    if (to === rate) return;
    if (running && mode === "clock") {
      base = time();
      startedAt = deps.now();
    }
    rate = to;
    audio?.setRate?.(rate);
    if (running) schedule();
  }

  function setMuted(next: boolean) {
    if (destroyed || muted === next) return;
    muted = next;
    const item = current;
    if (item && started && running) {
      if (muted && mode === "sound") {
        // The clip's own timing goes on, on the clock.
        const at = time();
        clearTimer();
        running = false;
        audio?.pause();
        run(at);
      } else if (!muted && mode === "clock" && item.url && !item.noSound) {
        const at = time();
        clearTimer();
        running = false;
        run(at);
      }
    }
    if (!muted) pump();
    emit();
  }

  function duck(level = LIVE_DUCK_LEVEL) {
    if (destroyed) return;
    audio?.setVolume?.(finite(level) ? Math.min(1, Math.max(0, level)) : 1);
  }

  function unduck() {
    if (destroyed) return;
    audio?.setVolume?.(1);
  }

  function destroy() {
    if (destroyed) return;
    clearTimer();
    if (running && mode === "sound") audio?.pause();
    destroyed = true;
    running = false;
    if (current) drop(current);
    for (const item of queue.splice(0)) drop(item);
    current = undefined;
    started = false;
    idleOwed = false;
  }

  return {
    enqueue,
    endOfReply,
    stop,
    pause,
    resume,
    setRate,
    setMuted,
    duck,
    unduck,
    spokenSoFar,
    state,
    destroy,
  };
}
