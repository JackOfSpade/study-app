/**
 * The classroom's DOM: a thin view over the DOM-free player. Everything is
 * built with createElement and textContent; slide blocks go through the
 * lesson renderer (mountBlocks). See docs/CLASSROOM.md, "Controls".
 */
import { CLASSROOM_LIMITS } from "../scripts/lib/classroom-schema.mjs";
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import type { Mic, MicFactory } from "./classroom-mic";
import type { Player, PlayerState, Speaker } from "./classroom-player";
import type { CheckVerdict } from "./classroom-types";
import { mountBlocks } from "./lesson-render";
import type { LessonBlock } from "./lesson-types";
import {
  blockGeometry,
  blockSpans,
  clampBubble,
  currentBlock,
  keySeekTime,
  lightShare,
  mmss,
  nearestTick,
  pointerTime,
  type TimelineTick,
  stageOf,
  timeOf,
  timelineTicks,
  timelineTotal,
  newLineIndexes,
  revealedLineCount,
  type Span,
  locateTime,
} from "./classroom-typing";

const MIC_MUTED_KEY = "study:classroom-mic-muted";
/** How long the "your mic is off" hint stays up. */
const MIC_HINT_MS = 4000;
/** How long a notice (a line the learner only needs to read once) stays up. */
export const NOTICE_SHOWN_MS = 6000;

/** Shows each distinct notice text once, for NOTICE_SHOWN_MS, then never
 * again for the life of the gate. A different new text shows again. */
export function createNoticeGate(
  onExpire: () => void,
  ms: number = NOTICE_SHOWN_MS,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, d) =>
    setTimeout(fn, d),
  clearTimer: (id: unknown) => void = (id) =>
    clearTimeout(id as ReturnType<typeof setTimeout>),
) {
  const shown = new Set<string>();
  let active = "";
  let timer: unknown;
  let stopped = false;
  function stop() {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  }
  return {
    /** The text to display now for the notice the state asks for. */
    show(text: string): string {
      if (stopped) return "";
      if (text === "") {
        stop();
        active = "";
        return "";
      }
      if (text === active) return text;
      stop();
      active = "";
      if (shown.has(text)) return "";
      shown.add(text);
      active = text;
      timer = setTimer(() => {
        timer = undefined;
        active = "";
        if (!stopped) onExpire();
      }, ms);
      return text;
    },
    destroy() {
      stopped = true;
      stop();
    },
  };
}
export const MIC_UNAVAILABLE = "Microphone unavailable — you can still type.";
export const MIC_MUTED_HINT =
  "Are you talking? Your mic is off. Unmute to speak.";
/** Shown when Enter is pressed in the message box while the class is paused. */
export const PAUSED_SEND = "The class is paused — press play to send.";
export const MIC_NOT_CAUGHT =
  "Sorry, I didn't catch that — say it again or type it.";

/** Whether the learner muted the class microphone (default: not muted). */
export function readMicMuted(): boolean {
  try {
    return globalThis.localStorage?.getItem(MIC_MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeMicMuted(muted: boolean) {
  try {
    if (muted) globalThis.localStorage?.setItem(MIC_MUTED_KEY, "1");
    else globalThis.localStorage?.removeItem(MIC_MUTED_KEY);
  } catch {
    // Storage can be missing or full: the choice lasts for this class only.
  }
}

type MicState = "starting" | "listening" | "hearing" | "muted" | "unavailable";

export const VERDICT_LABELS: Readonly<Record<CheckVerdict, string>> = {
  right: "Right",
  partly: "Partly right",
  "not-yet": "Not yet",
  skipped: "Skipped",
};

// ---------------------------------------------------------------------------
// Speakers
// ---------------------------------------------------------------------------

/** The speeds the learner can pick, slowest first. */
export const SPEEDS: readonly number[] = [0.75, 1, 1.25, 1.5, 2];
export const SKIP_STEP_SEC = 10;
const SPEED_KEY = "study:classroom-speed";
const SIDE_KEY = "study:classroom-side-width";
const BOX_KEY = "study:classroom-box-height";
/** The counter under the message box appears when the end of the limit is near. */
export const CHAT_COUNTER_FROM = 1800;
const BOX_MIN = 56;
const BOX_MAX = 480;
export const SEND_FAILED =
  "That message was not sent. It is back in the box: try again.";

/** A speaker whose pace can change while it plays. */
export type RateSpeaker = Speaker & {
  setRate(rate: number): void;
  rate(): number;
};

/** The remembered speed, or 1 when none is saved or storage is unavailable. */
export function readSpeed(): number {
  try {
    const v = Number(globalThis.localStorage?.getItem(SPEED_KEY));
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

function writeStored(key: string, value: number | null) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else
      globalThis.localStorage?.setItem(
        key,
        String(Math.round(value * 100) / 100),
      );
  } catch {
    // Storage can be missing or full: the choice lasts for this class only.
  }
}

/** A speaker with no sound: time advances with the clock, at the set rate. */
export function createSilentSpeaker(
  now: () => number = () => performance.now(),
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) =>
    setTimeout(fn, ms),
  clearTimer: (id: unknown) => void = (id) =>
    clearTimeout(id as ReturnType<typeof setTimeout>),
): RateSpeaker {
  let duration = 0;
  let rate = 1;
  let base = 0;
  let startedAt = 0;
  let playing = false;
  let timer: unknown;
  let ended: (() => void) | undefined;
  const time = () =>
    playing
      ? Math.min(duration, base + ((now() - startedAt) * rate) / 1000)
      : base;
  const stop = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  };
  const arm = () => {
    stop();
    startedAt = now();
    playing = true;
    timer = setTimer(
      () => {
        timer = undefined;
        base = duration;
        playing = false;
        ended?.();
      },
      Math.max(0, ((duration - base) * 1000) / rate),
    );
  };
  return {
    load(_url, durationSec) {
      stop();
      playing = false;
      base = 0;
      duration = durationSec;
      return Promise.resolve();
    },
    play(fromSec) {
      base = Math.max(0, fromSec);
      arm();
    },
    setRate(next) {
      if (!(next > 0) || next === rate) return;
      // Rebase first so the time already played keeps its old pace.
      if (playing) {
        base = time();
        startedAt = now();
      }
      rate = next;
      if (playing) arm();
    },
    rate: () => rate,
    pause() {
      if (playing) base = time();
      playing = false;
      stop();
    },
    time,
    onEnded(cb) {
      ended = cb;
    },
  };
}

/** Plays a clip through an audio element; with no url it runs silently. */
export function createAudioSpeaker(
  audio: HTMLAudioElement,
  silent: RateSpeaker = createSilentSpeaker(),
): RateSpeaker {
  let useAudio = false;
  let rate = 1;
  // A new source resets the pace to defaultPlaybackRate, so both are set and
  // the pace is applied again whenever the clip loads or starts.
  const applyRate = () => {
    try {
      audio.defaultPlaybackRate = rate;
      audio.playbackRate = rate;
      audio.preservesPitch = true;
      (audio as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    } catch {
      // Not ready yet: the next load applies it.
    }
  };
  audio.addEventListener("loadedmetadata", applyRate);
  let ended: (() => void) | undefined;
  // A load that is superseded drops its listeners and must not take over.
  let loadId = 0;
  let abandonLoad: (() => void) | undefined;
  audio.addEventListener("ended", () => {
    if (useAudio) ended?.();
  });
  silent.onEnded(() => {
    if (!useAudio) ended?.();
  });
  return {
    async load(url, durationSec) {
      audio.pause();
      abandonLoad?.();
      const mine = ++loadId;
      await silent.load(undefined, durationSec);
      if (mine !== loadId) return;
      if (url === undefined) {
        useAudio = false;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          abandonLoad = undefined;
          audio.removeEventListener("canplay", ok);
          audio.removeEventListener("error", bad);
        };
        abandonLoad = () => {
          done();
          resolve();
        };
        const ok = () => {
          done();
          resolve();
        };
        const bad = () => {
          done();
          reject(new Error("The audio could not be loaded."));
        };
        audio.addEventListener("canplay", ok);
        audio.addEventListener("error", bad);
        audio.src = url;
        applyRate();
        audio.load();
      });
      if (mine === loadId) useAudio = true;
    },
    play(fromSec) {
      if (!useAudio) return silent.play(fromSec);
      applyRate();
      audio.currentTime = Math.max(0, fromSec);
      audio.play().catch(() => undefined);
    },
    pause() {
      if (useAudio) audio.pause();
      else silent.pause();
    },
    time: () => (useAudio ? audio.currentTime : silent.time()),
    onEnded(cb) {
      ended = cb;
    },
    setRate(next) {
      if (!(next > 0)) return;
      rate = next;
      applyRate();
      silent.setRate(next);
    },
    rate: () => rate,
  };
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

export type ViewPlayer = Pick<
  Player,
  | "togglePause"
  | "next"
  | "back"
  | "goTo"
  | "seek"
  | "setMuted"
  | "raiseHand"
  | "ask"
  | "cancelHand"
  | "answerCheck"
  | "skipCheck"
  | "continueAfterCheck"
> &
  Partial<Pick<Player, "resumeInterrupted">>;

/** Whether the class's own voice is sounding, so the microphone needs its
 * higher bar: the narration, or the teacher in an answer, a check or a review.
 * A player that does not say falls back to the phases that always speak. */
export function voiceSounding(
  state: Pick<PlayerState, "muted" | "phase" | "speaking">,
): boolean {
  if (state.muted) return false;
  return (
    state.speaking ?? (state.phase === "playing" || state.phase === "teacher")
  );
}

/** Whether speech heard by the microphone stops the class. Not in a check or
 * a review: a sound there must not cut the teacher off, and a real message
 * stops the speech itself when it is sent. */
export function micStopsClass(phase: PlayerState["phase"] | undefined) {
  return phase !== "check" && phase !== "review";
}

/** What to do with a hand the microphone raised and nothing came of:
 * "lower" it (the class goes on from where it stopped; a hand asked for while
 * a slide loads is withdrawn, unless the learner asked for one too),
 * "teacher" to let an answer the hand cut short finish while its question is
 * still open, or nothing while something else is pending. */
export function micHandLowering(
  state: Pick<PlayerState, "phase" | "thread"> | undefined,
  ctx: { raisedByMic: boolean; learnerAsked: boolean; pending: boolean },
): "lower" | "teacher" | undefined {
  if (!state || !ctx.raisedByMic || ctx.pending) return undefined;
  if (state.phase === "loading") return ctx.learnerAsked ? undefined : "lower";
  if (state.phase !== "hand" && state.phase !== "asking") return undefined;
  return state.thread ? "teacher" : "lower";
}

export interface ClassroomViewOptions {
  container: HTMLElement;
  deck: ClassroomDeck;
  reducedMotion(): boolean;
  /** The always-listening microphone; absent when the voice is off. */
  mic?: MicFactory;
  transcribe?: (blob: Blob) => Promise<string>;
  onClose(): void;
  /** A small standing note such as "Voice off". */
  voiceNote?: string;
  /** Where the class sits in the curriculum, shown in the top bar. */
  location?: string;
  /** Quiet buttons (Start over, Regenerate class...) shown in the top bar. */
  tools?: HTMLElement;
  /** The object URL of a stored photo, by picture id. */
  pictureUrl?: (id: string) => string | undefined;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** A small inline icon: stroked paths, or filled shapes when `filled`. */
function icon(paths: string[], filled = false): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "classroom-icon");
  svg.setAttribute("fill", filled ? "currentColor" : "none");
  svg.setAttribute("stroke", filled ? "none" : "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

const ICONS = {
  play: () => icon(["M8 5v14l11-7z"], true),
  pause: () => icon(["M7 5h3v14H7z", "M14 5h3v14h-3z"], true),
  back: () => icon(["M6 5v14", "M19 5v14L9 12z"]),
  skip: () => icon(["M18 5v14", "M5 5v14l10-7z"]),
  volume: () =>
    icon([
      "M4 9h4l5-4v14l-5-4H4z",
      "M16.5 8.5a5 5 0 0 1 0 7",
      "M19 6a8.5 8.5 0 0 1 0 12",
    ]),
  muted: () => icon(["M4 9h4l5-4v14l-5-4H4z", "M17 9l5 6", "M22 9l-5 6"]),
  close: () => icon(["M6 6l12 12", "M18 6L6 18"]),
  enlarge: () => icon(["M15 4h5v5", "M9 20H4v-5", "M20 4l-6 6", "M4 20l6-6"]),
  shrink: () => icon(["M20 9h-5V4", "M4 15h5v5", "M15 9l6-6", "M9 15l-6 6"]),
  mic: () =>
    icon([
      "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z",
      "M6 11a6 6 0 0 0 12 0",
      "M12 17v4",
    ]),
  micOff: () =>
    icon([
      "M9 9v3a3 3 0 0 0 5 2.2",
      "M15 10V6a3 3 0 0 0-5.9-.8",
      "M6 11a6 6 0 0 0 9 5.2",
      "M12 17v4",
      "M3 3l18 18",
    ]),
  hand: () =>
    icon([
      "M8 12V5.5a1.5 1.5 0 0 1 3 0V11",
      "M11 10V4.5a1.5 1.5 0 0 1 3 0V11",
      "M14 10.5V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2-4a1.5 1.5 0 0 1 2.5-1.5L8 14",
    ]),
};

export interface ClassroomView {
  speaker: Speaker;
  attach(player: ViewPlayer): void;
  render(state: PlayerState): void;
  destroy(): void;
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function control(
  label: string,
  text: string,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const b = make("button", className, text);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.addEventListener("click", onClick);
  return b;
}

/** A ghost button holding only an icon; its name is the aria-label. */
function iconControl(
  label: string,
  className: string,
  glyph: SVGSVGElement,
  onClick: () => void,
): HTMLButtonElement {
  const b = control(label, "", `${className} classroom-icon-button`, onClick);
  b.appendChild(glyph);
  return b;
}

/** Phases in which the player ignores a seek within the current slide. */
const BUSY_PHASES: ReadonlySet<PlayerState["phase"]> = new Set([
  "check",
  "judging",
  "review",
  "hand",
  "asking",
  "teacher",
]);

export function mountClassroomView(opts: ClassroomViewOptions): ClassroomView {
  const { container, deck } = opts;
  const audio = document.createElement("audio");
  audio.preload = "auto";
  const speaker = createAudioSpeaker(audio);
  let speed = readSpeed();
  speaker.setRate(speed);
  let player: ViewPlayer | undefined;
  let last: PlayerState | undefined;
  let mounted: ReturnType<typeof mountBlocks> | undefined;
  let shownSlide = -1;
  let historyKey = "";
  let historyKeys: string[] = [];
  let choiceKey = "";
  let lastVerdict: string | undefined;
  let mic: Mic | undefined;
  let micState: MicState = "starting";
  /** Bumped whenever the mic is released or asked for, to drop stale starts. */
  let micEpoch = 0;
  let micMuted = readMicMuted();
  /** Utterances being written down, and spoken text waiting for a free send. */
  let transcribing = 0;
  let transcribeChain: Promise<void> = Promise.resolve();
  const spokenQueue: string[] = [];
  let micHint = "";
  let micHintTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the microphone, not the learner, raised the hand now up. */
  let micRaised = false;
  /** The learner asked for a hand (H or the button) while a slide loads. */
  let handAskedLoading = false;
  let destroyed = false;
  let sending = false;
  let pendingHand: { slide: number; offset: number } | undefined;
  /** Paused means paused: no message goes and the microphone is let go. */
  const isPaused = () => last?.phase === "paused";

  const root = make("div", "classroom");
  root.tabIndex = -1;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Classroom");
  if (opts.reducedMotion()) root.classList.add("is-reduced-motion");

  // Header
  const header = make("header", "classroom-header");
  const heading = make("h2", "classroom-title", deck.title);
  const titleBox = make("div", "classroom-titlebox");
  titleBox.appendChild(heading);
  if (opts.location)
    titleBox.appendChild(make("p", "classroom-location", opts.location));
  const progress = make("span", "classroom-progress");
  const closeButton = iconControl(
    "Close class",
    "classroom-close",
    ICONS.close(),
    () => {
      releaseMic();
      opts.onClose();
    },
  );
  header.append(titleBox, progress);
  if (opts.tools) header.appendChild(opts.tools);
  header.appendChild(closeButton);

  // Stage
  const stage = make("section", "classroom-stage");
  stage.setAttribute("aria-label", "Slide");
  const slideTitle = make("h3", "classroom-slide-title");
  slideTitle.tabIndex = -1;
  const blocksEl = make("div", "classroom-blocks");
  stage.append(slideTitle, blocksEl);
  // The overlays sit on a wrapper so they stay put while the slide scrolls.
  const stageWrap = make("div", "classroom-stage-wrap");
  const pausedEl = make("div", "classroom-paused");
  pausedEl.hidden = true;
  pausedEl.setAttribute("aria-hidden", "true");
  pausedEl.append(
    make("span", "classroom-paused-title", "Paused"),
    make("span", "classroom-paused-hint", "Press Space to resume"),
  );
  const speakingEl = make("div", "classroom-speaking");
  speakingEl.hidden = true;
  const bars = make("span", "classroom-bars");
  bars.setAttribute("aria-hidden", "true");
  bars.append(make("i"), make("i"), make("i"));
  speakingEl.append(
    bars,
    make("span", "classroom-speaking-text", "Teacher is speaking"),
  );
  stageWrap.append(stage, pausedEl, speakingEl);
  const notice = make("p", "classroom-notice");
  // Each distinct notice text shows once, for NOTICE_SHOWN_MS.
  const noticeGate = createNoticeGate(() => {
    notice.textContent = "";
    notice.hidden = true;
  });

  // Side panel
  const side = make("aside", "classroom-side");
  side.setAttribute("aria-label", "Conversation");
  const historyEl = make("ol", "classroom-history");
  historyEl.setAttribute("aria-live", "polite");
  historyEl.setAttribute("aria-label", "Class conversation");
  const statusEl = make("p", "classroom-status");
  statusEl.hidden = true;
  const listeningEl = make("p", "classroom-listening");
  listeningEl.hidden = true;
  listeningEl.setAttribute("role", "status");
  listeningEl.setAttribute("aria-live", "polite");
  const composer = make("div", "classroom-composer");
  const composerLabel = make("label", "classroom-label", "Ask a question");
  const composerText = make("textarea", "classroom-input");
  composerText.rows = 2;
  composerText.id = "classroom-question";
  composerText.maxLength = CLASSROOM_LIMITS.learnerText;
  composerLabel.htmlFor = composerText.id;
  composerText.setAttribute("aria-label", "Ask a question");
  composerText.placeholder = "Type or say a question";
  const counter = make("span", "classroom-counter");
  counter.hidden = true;
  counter.setAttribute("aria-hidden", "true");
  const composerNote = make("p", "classroom-error");
  composerNote.setAttribute("role", "alert");
  const sendButton = control("Send question", "Send", "classroom-send", () => {
    sendMessage();
  });
  const cancelButton = control(
    "Lower hand and resume",
    "Lower hand",
    "classroom-cancel",
    () => {
      player?.cancelHand();
    },
  );
  cancelButton.hidden = true;
  const composerRow = make("div", "classroom-row");
  composerRow.append(sendButton, cancelButton, counter);
  // Dragging this grip up makes the box taller; a double click goes back to
  // automatic, as in the practice call's chat.
  const grip = make("div", "classroom-grip");
  grip.tabIndex = 0;
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.setAttribute("aria-label", "Resize message box");
  grip.title = "Drag to resize. Double-click to reset.";
  grip.append(make("span"));
  const composerHint = make(
    "p",
    "classroom-hint",
    "Press Enter to send, Shift+Enter for a new line. The class keeps going while you type; Raise hand stops it.",
  );
  composerHint.id = "classroom-question-hint";
  composerText.setAttribute("aria-describedby", composerHint.id);
  composer.append(
    composerLabel,
    grip,
    composerText,
    composerHint,
    composerNote,
    composerRow,
  );

  const check = make("div", "classroom-check");
  check.hidden = true;
  const checkPrompt = make("p", "classroom-check-prompt");
  const choices = make("div", "classroom-choices");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Choices");
  const answerText = make("textarea", "classroom-input");
  answerText.rows = 3;
  answerText.setAttribute("aria-label", "Your answer");
  const answerSend = control("Send answer", "Answer", "classroom-send", () => {
    sendOnce(async () => {
      await player?.answerCheck(answerText.value);
      if (!last?.error) markSent();
    });
  });
  const checkSkip = control(
    "Skip this question",
    "Skip",
    "classroom-skip-check",
    () => player?.skipCheck(),
  );
  const checkRow = make("div", "classroom-row");
  checkRow.append(answerSend, checkSkip);
  const judging = make("p", "classroom-judging", "Checking your answer…");
  const checkError = make("p", "classroom-error");
  checkError.setAttribute("role", "alert");
  const result = make("div", "classroom-result");
  const verdictEl = make("p", "classroom-verdict");
  const goodTitle = make(
    "h4",
    "classroom-good-title",
    "What a good answer says",
  );
  const goodText = make("p", "classroom-good");
  const continueButton = control(
    "Continue to the next slide",
    "Continue",
    "classroom-continue",
    () => player?.continueAfterCheck(),
  );
  result.append(verdictEl, goodTitle, goodText, continueButton);
  answerText.setAttribute("aria-describedby", composerHint.id);
  check.append(
    checkPrompt,
    choices,
    answerText,
    checkRow,
    judging,
    checkError,
    result,
  );
  side.append(historyEl, listeningEl, statusEl, check, composer);

  /** The key-press hint is read once: after the first send that went through
   * it is hidden (still in the page, so aria-describedby keeps pointing at it). */
  function markSent() {
    composerHint.hidden = true;
  }

  /** Runs one send at a time: a second Enter or click while the first is
   * still in flight does nothing. */
  function sendOnce(run: () => Promise<unknown> | undefined) {
    if (sending) return;
    sending = true;
    syncComposer();
    void Promise.resolve(run())
      .catch(() => undefined)
      .finally(() => {
        sending = false;
        syncComposer();
        if (refocus && !destroyed) composerText.focus();
        refocus = false;
        const next = spokenQueue.splice(0).join(" ");
        if (next && !destroyed) sendSpoken(next);
      });
  }
  let refocus = false;

  /** Sends what is in the box. The message leaves the box at once; when the
   * class could not take it, it comes back with an error line, never lost. */
  function sendMessage() {
    const text = composerText.value.trim();
    if (!text || sending || last?.phase === "finished") return;
    if (isPaused()) {
      composerNote.textContent = PAUSED_SEND;
      return;
    }
    // Clicking Send leaves the focus on the button: the box still takes it back.
    refocus = composer.contains(document.activeElement);
    composerNote.textContent = "";
    composerText.value = "";
    growBox(composerText, true);
    deliver(text);
  }

  function deliver(text: string) {
    sendOnce(async () => {
      const taken = await player?.ask(text);
      if (taken) markSent();
      if (taken || destroyed) return;
      const draft = composerText.value;
      composerText.value = draft.trim() ? `${text}\n${draft}` : text;
      composerNote.textContent = last?.error ?? SEND_FAILED;
      growBox(composerText, true);
    });
  }

  /** What the learner said goes the way a typed message does. While another
   * message is on its way it waits its turn; the typed draft is never used. */
  function sendSpoken(text: string) {
    // Nothing said is answered while the class is paused.
    if (destroyed || last?.phase === "finished" || isPaused()) return;
    if (sending) {
      spokenQueue.push(text);
      return;
    }
    refocus = false;
    deliver(text);
  }

  /** What the box and its buttons allow now, from the class and the send. */
  function syncComposer() {
    const finished = last?.phase === "finished";
    // Read-only, not disabled: the box keeps its focus while a message goes.
    composerText.readOnly = sending || finished;
    composerText.disabled = finished;
    composerText.setAttribute("aria-busy", String(sending));
    sendButton.disabled =
      sending || finished || isPaused() || composerText.value.trim() === "";
    if (!isPaused() && composerNote.textContent === PAUSED_SEND)
      composerNote.textContent = "";
    const len = composerText.value.length;
    counter.hidden = len < CHAT_COUNTER_FROM;
    counter.textContent = `${len}/${CLASSROOM_LIMITS.learnerText}`;
  }

  /** Enter sends and Shift+Enter makes a new line. A key that belongs to an
   * input method (accents, Japanese, Chinese...) never sends. */
  function sendOnEnter(box: HTMLTextAreaElement, button: HTMLButtonElement) {
    let composing = false;
    box.addEventListener("compositionstart", () => {
      composing = true;
    });
    box.addEventListener("compositionend", () => {
      // The Enter that confirms a word arrives just after compositionend.
      setTimeout(() => {
        composing = false;
      }, 0);
    });
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
      if (composing || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      if (box === composerText && isPaused() && box.value.trim() !== "") {
        composerNote.textContent = PAUSED_SEND;
        return;
      }
      if (e.repeat || button.hidden || button.disabled) return;
      if (box.value.trim() === "") return;
      button.click();
    });
    box.addEventListener("input", () => {
      growBox(box, box === composerText);
      syncComposer();
    });
  }

  // A height dragged from the grip (null: the box sizes itself).
  let boxHeight: number | null = (() => {
    try {
      const v = Number(globalThis.localStorage?.getItem(BOX_KEY));
      return Number.isFinite(v) && v >= BOX_MIN ? Math.min(v, BOX_MAX) : null;
    } catch {
      return null;
    }
  })();

  /** Grows a box with its text, up to about ten lines (or the height the
   * learner dragged it to). */
  function growBox(box: HTMLTextAreaElement, message = false) {
    box.style.height = "auto";
    if (box.scrollHeight === 0) return;
    const rem =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const own = message ? (boxHeight ?? 0) : 0;
    const max = Math.max(rem * 12, own);
    const want = Math.max(box.scrollHeight + 2, own);
    box.style.height = `${Math.min(want, max)}px`;
    box.style.overflowY = box.scrollHeight + 2 > max ? "auto" : "hidden";
  }
  function setBoxHeight(h: number | null) {
    boxHeight =
      h === null ? null : Math.round(Math.min(Math.max(h, BOX_MIN), BOX_MAX));
    writeStored(BOX_KEY, boxHeight);
    grip.setAttribute("aria-valuenow", String(boxHeight ?? 0));
    growBox(composerText, true);
  }
  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const from = composerText.getBoundingClientRect().height || BOX_MIN;
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture.
    }
    const move = (m: PointerEvent) => setBoxHeight(from + (startY - m.clientY));
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  });
  grip.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const now = composerText.getBoundingClientRect().height || BOX_MIN;
    const step = e.shiftKey ? 48 : 16;
    if (e.key === "Home") setBoxHeight(null);
    else if (e.key === "ArrowUp") setBoxHeight(now + step);
    else if (e.key === "ArrowDown") setBoxHeight(now - step);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  grip.addEventListener("dblclick", () => setBoxHeight(null));
  sendOnEnter(composerText, sendButton);
  sendOnEnter(answerText, answerSend);

  // Controls
  const controls = make("div", "classroom-controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Class controls");
  const backButton = iconControl(
    "Back to the previous slide",
    "classroom-back",
    ICONS.back(),
    () => void player?.back(),
  );
  const playButton = iconControl("Pause", "classroom-play", ICONS.pause(), () =>
    player?.togglePause(),
  );
  const handButton = control(
    "Raise hand (H)",
    "Raise hand",
    "classroom-hand",
    () => toggleHand(),
  );
  handButton.prepend(ICONS.hand());
  const skipButton = iconControl(
    "I know this, skip to the next slide",
    "classroom-skip",
    ICONS.skip(),
    () => void player?.next(),
  );
  const muteButton = iconControl(
    "Mute narration",
    "classroom-mute",
    ICONS.volume(),
    () => player?.setMuted(!last?.muted),
  );
  muteButton.setAttribute("aria-pressed", "false");
  const speedButton = control("", "", "classroom-speed", () => {
    const at = SPEEDS.indexOf(speed);
    setSpeed(SPEEDS[(at + 1) % SPEEDS.length]);
  });
  const micButton = control(
    "Mute microphone",
    "Mute mic",
    "classroom-mic",
    () => toggleMicMuted(),
  );
  micButton.setAttribute("aria-pressed", "false");
  micButton.hidden = !opts.mic;
  const micChip = make("span", "classroom-mic-chip");
  micChip.setAttribute("role", "status");
  micChip.hidden = !opts.mic;
  /** Raise hand: stop and wait for me. Pressing it again lowers the hand,
   * unless a question is open (the teacher is waiting for the learner). */
  function toggleHand() {
    const phase = last?.phase;
    if ((phase === "hand" || phase === "asking") && !last?.thread) {
      player?.cancelHand();
      return;
    }
    micRaised = false;
    if (phase === "loading") handAskedLoading = true;
    player?.raiseHand();
    composerText.focus();
  }
  function setSpeed(next: number) {
    speed = next;
    speaker.setRate(next);
    writeStored(SPEED_KEY, next === 1 ? null : next);
    syncSpeedButton();
  }
  function syncSpeedButton() {
    speedButton.textContent = `${speed}x`;
    speedButton.setAttribute(
      "aria-label",
      `Speed ${speed}x. Press to change the speed.`,
    );
    speedButton.title = "Playback speed";
  }
  syncSpeedButton();

  // The timeline: one range over the whole class, a segment per slide.
  const timelineBox = make("div", "classroom-timeline-box");
  const track = make("div", "classroom-track");
  const ticksEl = make("div", "classroom-ticks");
  const playhead = make("div", "classroom-playhead");
  // A detour names the id of the slide that teaches it.
  const detourOf = new Map<number, string>();
  for (const d of deck.detours ?? []) {
    const at = deck.slides.findIndex((s) => s.id === d.slide);
    if (at >= 0) detourOf.set(at, d.skill);
  }
  const methodOf = (i: number) => deck.slides[i]?.method;
  const lightShares: number[] = deck.slides.map(() => 0);
  const segments = deck.slides.map((_slide, i) => {
    const seg = make("span", "classroom-segment");
    seg.style.setProperty("--stage", stageOf(methodOf(i)).color);
    const light = make("span", "classroom-segment-light");
    seg.appendChild(light);
    track.appendChild(seg);
    return { seg, light };
  });
  const timeline = make("div", "classroom-timeline");
  timeline.tabIndex = 0;
  timeline.setAttribute("role", "slider");
  timeline.setAttribute("aria-label", "Class timeline");
  timeline.setAttribute("aria-valuemin", "0");
  timeline.setAttribute("aria-valuemax", "0");
  timeline.setAttribute("aria-valuenow", "0");
  const bubble = make("span", "classroom-preview");
  bubble.hidden = true;
  bubble.setAttribute("aria-hidden", "true");
  timeline.append(ticksEl, track, playhead, bubble);
  timelineBox.append(timeline);
  const timeLabel = make("span", "classroom-time", "0:00 / 0:00");
  let dragging = false;
  let dragValue: number | undefined;
  let tickKey = "";
  // The player's ticks plus the learner's raised hands.
  let ticks: TimelineTick[] = [];
  const durationsNow = () => last?.slideDurations ?? [];
  const widthPx = () => timeline.getBoundingClientRect().width;
  const pointerX = (e: PointerEvent) =>
    e.clientX - timeline.getBoundingClientRect().left;
  const setPlayhead = (value: number) => {
    const total = timelineTotal(durationsNow());
    playhead.style.left = `${total > 0 ? Math.min(100, (value / total) * 100) : 0}%`;
  };
  const showBubble = (x: number) => {
    const durations = durationsNow();
    const total = timelineTotal(durations);
    const value = pointerTime(x, widthPx(), durations);
    const at = locateTime(durations, value);
    const slide = deck.slides[at.slide];
    if (!slide) return;
    const tick = nearestTick(ticks, x, widthPx(), total);
    bubble.textContent = [
      tick ? tick.label : slide.title,
      stageOf(methodOf(at.slide)).name,
      mmss(value),
    ].join(" · ");
    bubble.hidden = false;
    bubble.style.left = `${clampBubble(x, bubble.offsetWidth, widthPx())}px`;
  };
  // Where the class is now, in seconds from its start.
  const nowValue = () => {
    if (!last) return 0;
    return timeOf(durationsNow(), last.slide, last.time);
  };
  const seekTo = (value: number) => {
    const durations = durationsNow();
    const total = timelineTotal(durations);
    // The very end would end the slide at once and open its check, or
    // finish the class: a scrub stops just short of it.
    const to = total > 0.5 ? Math.min(value, total - 0.25) : value;
    const at = locateTime(durations, to);
    // The player ignores a seek within a slide whose check, raised hand or
    // reply is open; the playhead then goes back to where the class is.
    if (
      last &&
      (last.thread || (at.slide === last.slide && BUSY_PHASES.has(last.phase)))
    ) {
      setPlayhead(nowValue());
      return;
    }
    void player?.seek(at.slide, at.offset);
  };
  const endDrag = (seek: boolean) => {
    if (!dragging) return;
    const value = dragValue;
    dragging = false;
    dragValue = undefined;
    bubble.hidden = true;
    if (seek && value !== undefined) seekTo(value);
    else setPlayhead(nowValue());
  };
  timeline.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || last?.phase === "finished") return;
    try {
      timeline.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture.
    }
    dragging = true;
    dragValue = pointerTime(pointerX(e), widthPx(), durationsNow());
    setPlayhead(dragValue);
    showBubble(pointerX(e));
  });
  timeline.addEventListener("pointermove", (e) => {
    if (dragging) {
      dragValue = pointerTime(pointerX(e), widthPx(), durationsNow());
      setPlayhead(dragValue);
    }
    showBubble(pointerX(e));
  });
  timeline.addEventListener("pointerleave", () => {
    if (!dragging) bubble.hidden = true;
  });
  timeline.addEventListener("pointerup", () => endDrag(true));
  timeline.addEventListener("pointercancel", () => endDrag(false));
  timeline.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !last) return;
    if (last.phase === "finished") return;
    const to = keySeekTime(e.key, durationsNow(), last.slide, nowValue());
    if (to === undefined) return;
    // The classroom's own arrow keys change slides; here they seek.
    e.preventDefault();
    e.stopPropagation();
    seekTo(to);
  });
  controls.append(
    playButton,
    backButton,
    skipButton,
    timelineBox,
    timeLabel,
    speedButton,
    muteButton,
    handButton,
    micButton,
    micChip,
  );

  const live = make("div", "classroom-sr");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  const main = make("div", "classroom-main");
  const left = make("div", "classroom-left");
  left.append(stageWrap, notice, controls);

  // The conversation's edge can be dragged, or moved with the arrow keys.
  const SIDE_DEFAULT = 360;
  const SIDE_MIN = 280;
  const SIDE_STAGE_MIN = 420;
  const SIDE_STEP = 24;
  const handle = make("div", "classroom-resize");
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "Resize the conversation");
  handle.title = "Drag to resize. Double-click to reset.";
  let sideWidth = (() => {
    try {
      const v = Number(globalThis.localStorage?.getItem(SIDE_KEY));
      return Number.isFinite(v) && v > 0 ? v : SIDE_DEFAULT;
    } catch {
      return SIDE_DEFAULT;
    }
  })();
  const clampSide = (w: number) => {
    const row = main.getBoundingClientRect().width;
    const max = row > 0 ? Math.max(SIDE_MIN, row - SIDE_STAGE_MIN) : Infinity;
    return Math.round(Math.min(Math.max(w, SIDE_MIN), max));
  };
  const applySide = () => {
    const w = clampSide(sideWidth);
    root.style.setProperty("--classroom-side-w", `${w}px`);
    const row = main.getBoundingClientRect().width;
    handle.setAttribute("aria-valuemin", String(SIDE_MIN));
    handle.setAttribute(
      "aria-valuemax",
      String(row > 0 ? Math.max(SIDE_MIN, row - SIDE_STAGE_MIN) : 1200),
    );
    handle.setAttribute("aria-valuenow", String(w));
    return w;
  };
  const setSide = (w: number | null) => {
    sideWidth = w === null ? SIDE_DEFAULT : clampSide(w);
    writeStored(SIDE_KEY, w === null ? null : sideWidth);
    applySide();
  };
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = applySide();
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture.
    }
    handle.classList.add("is-dragging");
    const move = (m: PointerEvent) =>
      setSide(startWidth - (m.clientX - startX));
    const end = () => {
      handle.classList.remove("is-dragging");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {
        // Already released.
      }
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  });
  handle.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? SIDE_STEP * 4 : SIDE_STEP;
    // The panel is on the right, so Left makes it wider.
    if (e.key === "ArrowLeft") setSide(applySide() + step);
    else if (e.key === "ArrowRight") setSide(applySide() - step);
    else if (e.key === "Home") setSide(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  handle.addEventListener("dblclick", () => setSide(null));
  const onResize = () => applySide();
  window.addEventListener("resize", onResize);
  main.append(left, handle, side);
  root.append(header, main, live);
  container.textContent = "";
  container.appendChild(root);
  applySide();

  // The microphone ------------------------------------------------------

  function setMicState(next: MicState) {
    micState = next;
    syncMic();
  }

  function syncMic() {
    if (!opts.mic) return;
    const finished = last?.phase === "finished";
    // Without a working microphone the button tries it again, so it says so
    // instead of offering a mute that would not happen.
    const retry = micState === "unavailable" && !micMuted;
    micButton.setAttribute(
      "aria-label",
      retry
        ? "Try the microphone again (M)"
        : micMuted
          ? "Unmute microphone (M)"
          : "Mute microphone (M)",
    );
    if (retry) micButton.removeAttribute("aria-pressed");
    else micButton.setAttribute("aria-pressed", String(micMuted));
    micButton.replaceChildren(
      micMuted ? ICONS.micOff() : ICONS.mic(),
      retry ? "Try mic" : micMuted ? "Unmute mic" : "Mute mic",
    );
    micButton.classList.toggle("is-muted", micMuted);
    micButton.disabled = finished;
    const text =
      micState === "unavailable"
        ? "Microphone unavailable"
        : micMuted
          ? "Mic muted"
          : finished
            ? "Mic off"
            : isPaused()
              ? "Mic paused"
              : micState === "hearing"
                ? "Hearing you…"
                : micState === "starting"
                  ? "Starting the mic…"
                  : "Listening";
    micChip.textContent = text;
    micChip.className = `classroom-mic-chip is-${
      micMuted && micState !== "unavailable"
        ? "muted"
        : isPaused() && micState !== "unavailable"
          ? "paused"
          : micState
    }`;
    const line = transcribing
      ? "Writing down what you said…"
      : micMuted || isPaused()
        ? micHint
        : micState === "hearing"
          ? "Listening…"
          : micHint;
    listeningEl.textContent = line;
    listeningEl.hidden = line === "";
  }

  function showHint(text: string, ms = MIC_HINT_MS) {
    micHint = text;
    clearTimeout(micHintTimer);
    micHintTimer = setTimeout(() => {
      micHint = "";
      syncMic();
    }, ms);
    syncMic();
  }

  function releaseMic() {
    micEpoch++;
    mic?.stop();
    micRaised = false;
  }

  async function acquireMic() {
    if (
      !mic ||
      destroyed ||
      micMuted ||
      isPaused() ||
      last?.phase === "finished"
    )
      return;
    const mine = ++micEpoch;
    try {
      await mic.start();
      if (destroyed) return mic.stop();
      // Muted, hidden or asked again meanwhile: a newer decision owns the mic.
      if (mine !== micEpoch) return;
      if (composerNote.textContent === MIC_UNAVAILABLE)
        composerNote.textContent = "";
      setMicState("listening");
    } catch {
      // A start that was cancelled on purpose is not a refusal.
      if (destroyed || mine !== micEpoch) return;
      setMicState("unavailable");
      composerNote.textContent = MIC_UNAVAILABLE;
    }
  }

  function toggleMicMuted() {
    if (!mic) return;
    if (micState === "unavailable" && !micMuted) {
      // Try again: the learner may have allowed the microphone since.
      setMicState("starting");
      void acquireMic();
      return;
    }
    micEpoch++;
    micMuted = !micMuted;
    writeMicMuted(micMuted);
    micHint = "";
    clearTimeout(micHintTimer);
    if (micMuted) {
      // Anything half-heard is dropped with the stream.
      void mic.setMuted(true);
      micRaised = lowerMicHand(micRaised, "mic-muted");
      setMicState("muted");
    } else {
      setMicState("starting");
      void acquireMic();
    }
  }

  /** Lowers a hand the microphone raised, when nothing else is pending. The
   * class goes on from where it stopped: nothing was said in between, so
   * nothing is said twice. */
  function lowerMicHand(raisedByMic: boolean, by: string): boolean {
    const what = micHandLowering(last, {
      raisedByMic,
      learnerAsked: handAskedLoading,
      pending:
        composerText.value.trim() !== "" ||
        sending ||
        transcribing > 0 ||
        spokenQueue.length > 0,
    });
    if (what === "lower") player?.cancelHand({ from: "stop", by });
    else if (what === "teacher") player?.resumeInterrupted?.(by);
    return false;
  }

  if (opts.mic) {
    mic = opts.mic({
      onSpeechStart() {
        // Speech never takes the class out of a pause.
        if (destroyed || micMuted || isPaused() || last?.phase === "finished")
          return;
        const phase = last?.phase;
        if (!micStopsClass(phase)) {
          // In a check the teacher is not cut off by a sound: a message that
          // is really sent stops the speech itself.
          micRaised = false;
        } else {
          // A hand the learner already raised stays theirs; one the mic
          // raised for an earlier sound stays the mic's.
          micRaised = micRaised || !(phase === "hand" || phase === "asking");
          player?.raiseHand();
        }
        clearTimeout(micHintTimer);
        micHint = "";
        setMicState("hearing");
      },
      onShort() {
        if (destroyed) return;
        setMicState(micMuted ? "muted" : "listening");
        micRaised = lowerMicHand(micRaised, "mic-short");
      },
      onMutedSpeech() {
        if (destroyed || !micMuted) return;
        showHint(MIC_MUTED_HINT);
      },
      onUtterance(audio) {
        if (destroyed || micMuted || isPaused()) return;
        setMicState("listening");
        const raisedByMic = micRaised;
        transcribing++;
        syncMic();
        const transcribe = opts.transcribe;
        // One at a time, in the order spoken.
        transcribeChain = transcribeChain.then(async () => {
          let text = "";
          try {
            text = transcribe ? (await transcribe(audio)).trim() : "";
          } catch {
            text = "";
          }
          if (destroyed) return;
          transcribing--;
          if (micMuted || isPaused()) {
            // Muted or paused while it was being written down: nothing is sent.
            micRaised = false;
            syncMic();
            return;
          }
          if (text) {
            micRaised = false;
            syncMic();
            sendSpoken(text);
          } else {
            // The learner is already speaking again: the hand stays up and
            // what they are saying now decides.
            if (micState === "hearing") micRaised = micRaised || raisedByMic;
            else micRaised = lowerMicHand(raisedByMic, "mic-empty");
            showHint(MIC_NOT_CAUGHT);
          }
        });
      },
    });
    if (micMuted) setMicState("muted");
    else void acquireMic();
  }

  // The mic is let go while the page is hidden, and taken again after.
  const onVisibility = () => {
    if (!mic || destroyed) return;
    if (document.visibilityState === "hidden") {
      micEpoch++;
      mic.stop();
      // Half a sentence is dropped with the stream: put the hand down too.
      micRaised = lowerMicHand(micRaised, "mic-hidden");
      if (!micMuted && micState !== "unavailable") setMicState("starting");
    } else if (!micMuted && micState !== "unavailable") void acquireMic();
  };
  document.addEventListener("visibilitychange", onVisibility);

  // Enlarging a figure: a copy of it opens over the stage. The copy follows
  // the original, so a figure that steps or types keeps moving.
  let enlarged:
    | {
        overlay: HTMLElement;
        body: HTMLElement;
        source: HTMLElement;
        opener: HTMLElement;
        key: string;
      }
    | undefined;

  function figureCopy(source: HTMLElement): HTMLElement {
    const copy = source.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".classroom-enlarge").forEach((e) => e.remove());
    // The copy is not interactive: steps are driven by the narration.
    copy.querySelectorAll(".lesson-steps-controls").forEach((e) => e.remove());
    copy.removeAttribute("hidden");
    copy.classList.add("is-enlarged");
    return copy;
  }

  function closeEnlarged(returnFocus = true) {
    if (!enlarged) return;
    const { overlay, opener } = enlarged;
    enlarged = undefined;
    overlay.remove();
    if (!returnFocus) return;
    // Focus goes back to the button it came from.
    if (opener.isConnected) opener.focus();
    else root.focus({ preventScroll: true });
  }

  function openEnlarged(source: HTMLElement, opener: HTMLElement) {
    if (enlarged) return;
    const overlay = make("div", "classroom-enlarged");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Figure, enlarged");
    const shrink = iconControl(
      "Shrink the figure (Esc)",
      "classroom-shrink",
      ICONS.shrink(),
      () => closeEnlarged(),
    );
    shrink.title = "Shrink";
    const body = make("div", "classroom-enlarged-body");
    const copy = figureCopy(source);
    body.appendChild(copy);
    overlay.append(shrink, body);
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay || e.target === body) closeEnlarged();
    });
    overlay.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      // Keep Tab inside the enlarged view while it is open.
      const items = Array.from(
        overlay.querySelectorAll<HTMLElement>(
          'button, [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey
        ? at <= 0
          ? items.length - 1
          : at - 1
        : at === items.length - 1
          ? 0
          : at + 1;
      e.preventDefault();
      items[to].focus();
    });
    stageWrap.appendChild(overlay);
    enlarged = { overlay, body, source, opener, key: copy.outerHTML };
    shrink.focus();
  }

  function syncEnlarged() {
    if (!enlarged) return;
    if (!enlarged.source.isConnected) return closeEnlarged();
    const copy = figureCopy(enlarged.source);
    if (copy.outerHTML === enlarged.key) return;
    enlarged.key = copy.outerHTML;
    // Replacing the copy would drop focus to the page behind the dialog (and
    // with it Esc and the Tab trap): put it back on the equivalent control.
    const hadFocus = enlarged.body.contains(document.activeElement);
    enlarged.body.replaceChildren(copy);
    if (hadFocus)
      (
        enlarged.overlay.querySelector<HTMLElement>(
          '.lesson-figure-body[tabindex="0"]',
        ) ?? enlarged.overlay.querySelector<HTMLElement>(".classroom-shrink")
      )?.focus({ preventScroll: true });
  }

  function addEnlargeButtons() {
    blocksEl.querySelectorAll<HTMLElement>(".lesson-figure").forEach((fig) => {
      const b = iconControl(
        "Enlarge the figure",
        "classroom-enlarge",
        ICONS.enlarge(),
        () => openEnlarged(fig, b),
      );
      b.title = "Enlarge";
      fig.appendChild(b);
    });
  }

  function drawSlide(index: number) {
    closeEnlarged(false);
    mounted?.destroy();
    mounted = undefined;
    shownSlide = index;
    const slide = deck.slides[index];
    slideTitle.textContent = slide.title;
    // A slide that could not be drawn leaves its message behind otherwise.
    blocksEl.replaceChildren();
    try {
      mounted = mountBlocks(blocksEl, slide.blocks as LessonBlock[], {
        reducedMotion: opts.reducedMotion,
        uid: `classroom-${index}`,
        ...(opts.pictureUrl ? { pictureUrl: opts.pictureUrl } : {}),
      });
    } catch {
      blocksEl.replaceChildren(
        make("p", "classroom-error", "This slide could not be drawn."),
      );
    }
    addEnlargeButtons();
    live.textContent = `Slide ${index + 1} of ${deck.slides.length}: ${slide.title}`;
  }

  function renderChoices(state: PlayerState) {
    const spec = state.check;
    const key = spec ? `${state.slide}|${spec.prompt}|${spec.kind}` : "";
    if (key !== choiceKey) {
      choiceKey = key;
      choices.replaceChildren(
        ...(spec?.options ?? []).map((o) => {
          const b = make("button", "classroom-choice", o.text);
          b.type = "button";
          b.setAttribute("aria-label", `Answer: ${o.text}`);
          b.addEventListener("click", () => {
            void Promise.resolve(player?.answerCheck({ choice: o.id })).then(
              () => {
                if (!last?.error) markSent();
              },
              () => undefined,
            );
          });
          return b;
        }),
      );
      answerText.value = "";
    }
    // Once there is a verdict the choices are no longer needed on screen.
    choices.hidden = spec?.verdict !== undefined;
    const open = state.phase === "check";
    for (const b of choices.querySelectorAll("button"))
      b.disabled = !open || state.thread;
  }

  function renderPanel(state: PlayerState, prev: PlayerState | undefined) {
    const keys = state.history.map((h) => `${h.role}:${h.text}`);
    const turns = keys.join("\n");
    if (turns !== historyKey) {
      historyKey = turns;
      // The list is a live region: only new turns are appended, so a screen
      // reader reads the new turn, not the whole conversation again. It is
      // rebuilt only when what is shown is no longer a prefix of the history
      // (a failed send takes a turn back).
      const keep =
        historyKeys.length <= keys.length &&
        historyKeys.every((k, i) => k === keys[i]);
      if (!keep) {
        historyEl.replaceChildren();
        historyKeys = [];
      }
      for (const h of state.history.slice(historyKeys.length)) {
        const li = make("li", `classroom-turn is-${h.role}`);
        li.append(
          make(
            "strong",
            "classroom-who",
            h.role === "learner" ? "You" : "Teacher",
          ),
          make("span", "classroom-said", ` ${h.text}`),
        );
        historyEl.append(li);
      }
      historyKeys = keys;
      // The newest message stays in view.
      historyEl.scrollTop = historyEl.scrollHeight;
    }
    // The learner's own question is on its way to the teacher.
    const answering =
      state.teacherText === undefined &&
      (state.phase === "teacher" ||
        (sending && (state.phase === "check" || state.phase === "review")));
    const waiting = state.phase === "asking" || state.waiting === true;
    statusEl.hidden = !(answering || waiting || state.phase === "hand");
    statusEl.textContent = answering
      ? "The teacher is answering…"
      : waiting
        ? "Waiting for you"
        : state.phase === "hand"
          ? "Stopping at the end of the sentence…"
          : "";
    const raised =
      (state.phase === "hand" || state.phase === "asking") && !state.thread;
    cancelButton.hidden = !raised;
    handButton.textContent = "";
    handButton.append(ICONS.hand(), raised ? "Lower hand" : "Raise hand");
    handButton.setAttribute(
      "aria-label",
      raised ? "Lower hand (H)" : "Raise hand (H)",
    );
    handButton.setAttribute("aria-pressed", String(raised));
    if (state.error && !composerNote.textContent)
      composerNote.textContent = state.error;
    if (
      !state.error &&
      !transcribing &&
      !sending &&
      composerNote.textContent !== MIC_UNAVAILABLE
    )
      composerNote.textContent = "";
    // Focus goes to the box when the class starts waiting for the learner.
    const wasWaiting = prev?.phase === "asking" || prev?.waiting === true;
    if (waiting && !wasWaiting) composerText.focus();
    syncComposer();
    growBox(composerText, true);
    const spec = state.check;
    const checking =
      spec !== undefined &&
      (state.phase === "check" ||
        state.phase === "judging" ||
        state.phase === "review");
    check.hidden = !checking;
    if (!spec || !checking) return;
    checkPrompt.textContent = spec.prompt;
    renderChoices(state);
    const open = state.phase === "check";
    answerText.hidden = spec.kind !== "short" || !open;
    answerSend.hidden = spec.kind !== "short" || !open;
    checkSkip.hidden = !open;
    judging.hidden = state.phase !== "judging";
    checkError.textContent = state.phase === "check" ? (state.error ?? "") : "";
    if (!answerText.hidden) growBox(answerText);
    result.hidden = state.phase !== "review";
    if (spec.verdict) {
      verdictEl.textContent = VERDICT_LABELS[spec.verdict];
      verdictEl.className = `classroom-verdict is-${spec.verdict}`;
    }
    goodText.textContent = spec.answer ?? "";
    if (spec.verdict && spec.verdict !== lastVerdict)
      live.textContent = `Verdict: ${VERDICT_LABELS[spec.verdict]}`;
    lastVerdict = spec.verdict;
  }

  function render(state: PlayerState) {
    if (destroyed) return;
    const prev = last;
    last = state;
    // A new slide's load drops the hand the player was holding, so the view
    // forgets who asked for it too.
    if (state.phase !== "loading" || state.slide !== prev?.slide)
      handAskedLoading = false;
    progress.textContent = `Slide ${state.slide + 1} of ${state.slideCount}`;
    if (state.slide !== shownSlide) drawSlide(state.slide);
    mounted?.elements.forEach((el, i) => {
      const on = state.revealed.includes(i);
      el.hidden = !on;
      if (on) el.removeAttribute("aria-hidden");
      else el.setAttribute("aria-hidden", "true");
    });

    notice.textContent = noticeGate.show(state.notice ?? opts.voiceNote ?? "");
    notice.hidden = notice.textContent === "";

    renderPanel(state, prev);
    if (mic) {
      // The class's own voice is playing: speech needs a higher bar.
      mic.setPlaying(voiceSounding(state));
      if (state.phase === "finished" && prev?.phase !== "finished") {
        releaseMic();
        syncMic();
      } else if (state.phase === "paused" && prev?.phase !== "paused") {
        // Paused: the microphone is let go, so nothing said is heard.
        releaseMic();
        if (micState === "hearing") micState = "listening";
        syncMic();
      } else if (prev?.phase === "paused" && state.phase !== "paused") {
        if (
          !micMuted &&
          micState !== "unavailable" &&
          document.visibilityState !== "hidden"
        ) {
          setMicState("starting");
          void acquireMic();
        } else syncMic();
      }
    }
    applySide();
    trackHands(state, prev);

    const phase = state.phase;
    pausedEl.hidden = phase !== "paused";
    // Only while the narration is still being said: not in the pause after
    // it ends, and not while the teacher's reply is still on its way. (With
    // the voice off the captions still run at the voice's pace, so the mark
    // stays: tests/browser/classroom.spec.ts asserts it in that mode.)
    speakingEl.hidden = !(
      !state.muted &&
      ((phase === "playing" && state.time < state.narrationEnd - 0.05) ||
        (phase === "teacher" && state.teacherText !== undefined))
    );
    root.classList.toggle("is-paused", phase === "paused");
    const moving =
      phase === "playing" || phase === "paused" || phase === "teacher";
    playButton.disabled = !moving;
    const label = phase === "paused" ? "Play" : "Pause";
    playButton.replaceChildren(label === "Play" ? ICONS.play() : ICONS.pause());
    playButton.setAttribute("aria-label", `${label} (Space)`);
    handButton.disabled =
      phase === "finished" || phase === "loading" || phase === "judging";
    skipButton.disabled = phase === "finished" || state.thread;
    backButton.disabled = state.thread;
    answerSend.disabled = state.thread;
    checkSkip.disabled = state.thread;
    continueButton.disabled = state.thread;
    muteButton.replaceChildren(state.muted ? ICONS.muted() : ICONS.volume());
    muteButton.setAttribute(
      "aria-label",
      state.muted ? "Unmute narration" : "Mute narration",
    );
    muteButton.setAttribute("aria-pressed", String(state.muted));
    renderTimeline(state);
    syncEnlarged();
    keepFocus();
  }

  // Keys only reach the class while focus is inside it. When the focused
  // control is hidden, disabled or removed (the composer after Send, a check
  // choice, the enlarge dialog on a slide change), focus falls to the page:
  // bring it back to the class, unless the learner clicked away on purpose.
  let focusInside = true;
  const onFocusIn = () => {
    focusInside = true;
  };
  const onPointerOutside = (e: Event) => {
    if (!(e.target instanceof Node && root.contains(e.target)))
      focusInside = false;
  };
  root.addEventListener("focusin", onFocusIn);
  document.addEventListener("mousedown", onPointerOutside, true);
  function keepFocus() {
    if (!focusInside || !root.isConnected) return;
    const active = document.activeElement;
    if (active === null || active === document.body)
      root.focus({ preventScroll: true });
  }

  // Where the learner raised a hand: the slide and how far into it, so the
  // marks stay right when a clip's real length replaces its estimate.
  const hands: { slide: number; offset: number; text: string }[] = [];
  /** What each learner turn in the history was: a raised-hand question, or the
   * answer to a check (which gets no mark on the timeline). */
  const turnKinds: ("question" | "check")[] = [];
  function trackHands(state: PlayerState, prev: PlayerState | undefined) {
    const raised = (p: PlayerState | undefined) =>
      p?.phase === "hand" || p?.phase === "asking";
    if (raised(state) && !raised(prev))
      pendingHand = { slide: state.slide, offset: state.time };
    const learner = state.history.filter((h) => h.role === "learner");
    // A refused turn leaves the history again; its mark (if any) goes with it.
    while (turnKinds.length > learner.length)
      if (turnKinds.pop() === "question") hands.pop();
    while (turnKinds.length < learner.length) {
      // A turn is a question unless the player is judging a check answer or
      // it carries on a question already open (it gets no mark of its own).
      const question = state.phase !== "judging" && !prev?.thread;
      turnKinds.push(question ? "question" : "check");
      if (!question) continue;
      hands.push({
        slide: pendingHand?.slide ?? state.slide,
        offset: pendingHand?.offset ?? state.time,
        text: learner[turnKinds.length - 1].text,
      });
      pendingHand = undefined;
    }
  }

  function renderTimeline(state: PlayerState) {
    const durations = state.slideDurations;
    const total = timelineTotal(durations);
    const elapsed = Math.min(total, timeOf(durations, state.slide, state.time));
    if (state.revealAt.some((x) => x !== null))
      lightShares[state.slide] = lightShare(
        state.revealAt,
        durations[state.slide] ?? 0,
      );
    segments.forEach(({ seg, light }, i) => {
      const g = blockGeometry(durations, i);
      seg.style.left = `${g.left}%`;
      seg.style.width = `calc(${g.width}% - 2px)`;
      light.style.width = `${(lightShares[i] ?? 0) * 100}%`;
      seg.classList.toggle("is-current", i === state.slide);
    });
    ticks = [
      ...timelineTicks(
        durations,
        deck.slides.map((s, i) => ({
          check: s.check !== undefined,
          detour: detourOf.get(i),
        })),
      ),
      ...hands.flatMap((h): TimelineTick[] => {
        const at = timeOf(durations, h.slide, h.offset);
        return Number.isFinite(at)
          ? [
              {
                kind: "hand",
                slide: h.slide,
                at: Math.max(0, Math.min(total, at)),
                label: "Your question",
              },
            ]
          : [];
      }),
    ].sort((a, b) => a.at - b.at);
    const verdictOf = (slide: number) => state.checks[deck.slides[slide].id];
    const key = ticks
      .map((t) => `${t.kind}${t.slide}@${t.at}:${verdictOf(t.slide) ?? ""}`)
      .join("|");
    if (key !== tickKey) {
      tickKey = key;
      ticksEl.replaceChildren(
        ...ticks.map((t) => {
          const el = make("span", "classroom-tick");
          const v = verdictOf(t.slide);
          el.classList.add(`is-${t.kind}`);
          if (t.kind === "check" && v) el.classList.add(`is-${v}`);
          el.style.left = `${total > 0 ? (t.at / total) * 100 : 0}%`;
          return el;
        }),
      );
    }
    timeline.setAttribute("aria-valuemax", String(total));
    timeline.setAttribute("aria-valuenow", String(elapsed));
    const slide = deck.slides[state.slide];
    timeLabel.textContent = `${mmss(elapsed)} / ${mmss(total)}`;
    timeline.setAttribute(
      "aria-valuetext",
      `${mmss(elapsed)} of ${mmss(total)}, Slide ${state.slide + 1}: ${slide?.title ?? ""}`,
    );
    timeline.setAttribute(
      "aria-disabled",
      String(state.phase === "finished" || state.thread),
    );
    setPlayhead(dragging ? (dragValue ?? elapsed) : elapsed);
    syncBlocks(state, state.time);
  }

  // Code lines and figures step in sync with the voice: all a pure
  // function of the slide time, so seeking, pausing and going back just work.
  const frames = new WeakMap<HTMLElement, number>();
  const codeLines = new WeakMap<HTMLElement, string[]>();
  /** The text of each rendered line of a code block (cached: it never changes). */
  function codeLinesOf(el: HTMLElement): string[] {
    let lines = codeLines.get(el);
    if (!lines) {
      lines = Array.from(
        el.querySelectorAll(".lesson-line"),
        (line) => line.textContent ?? "",
      );
      codeLines.set(el, lines);
    }
    return lines;
  }
  function syncBlocks(state: PlayerState, t: number) {
    if (!mounted || state.slide !== shownSlide) return;
    const blocks = deck.slides[state.slide].blocks as {
      kind: string;
      builds?: unknown;
      frames?: unknown[];
    }[];
    const spans: (Span | null)[] = blockSpans(
      state.revealAt,
      state.narrationEnd,
    );
    const current = currentBlock(spans, t, state.narrationEnd);
    const calm =
      state.phase === "check" ||
      state.phase === "judging" ||
      state.phase === "review";
    const els = mounted.elements;
    const shown = new Set(state.revealed);
    // A code block that builds on the one before it takes its place.
    const source = new Map<number, number>();
    let earlier = -1;
    blocks.forEach((b, i) => {
      if (b.kind !== "code") return;
      if (b.builds === true && earlier >= 0 && shown.has(i))
        source.set(i, earlier);
      earlier = i;
    });
    for (const from of source.values()) {
      els[from].hidden = true;
      els[from].setAttribute("aria-hidden", "true");
    }
    els.forEach((el, i) => {
      const span = spans[i];
      const on = shown.has(i);
      el.classList.toggle("is-current", on && i === current);
      el.classList.toggle(
        "is-done",
        on && !calm && span !== null && i !== current && t >= span.end,
      );
      if (!on || !span) {
        if (blocks[i].kind === "code")
          el.querySelectorAll(".lesson-line").forEach((line) => {
            line.classList.remove("classroom-line-hidden", "is-revealing");
          });
        return;
      }
      if (blocks[i].kind === "code") {
        const lines = Array.from(el.querySelectorAll(".lesson-line"));
        // A build reveals only the lines it adds: the lines it shares with
        // the block it replaces are on screen from the start.
        const from = source.get(i);
        const fresh = newLineIndexes(
          from === undefined ? undefined : codeLinesOf(els[from]),
          codeLinesOf(el),
        );
        const visible = revealedLineCount(
          span.start,
          span.end,
          t,
          fresh.length,
        );
        const rank = new Map(fresh.map((line, at) => [line, at]));
        lines.forEach((line, lineIndex) => {
          const at = rank.get(lineIndex);
          line.classList.toggle(
            "classroom-line-hidden",
            at !== undefined && at >= visible,
          );
          line.classList.toggle(
            "is-revealing",
            at !== undefined && at === visible - 1 && visible < fresh.length,
          );
        });
      } else if (blocks[i].kind === "steps") {
        const count = blocks[i].frames?.length ?? 0;
        if (count < 1) return;
        const length = span.end - span.start;
        const fraction = length > 0 ? (t - span.start) / length : 1;
        const frame = Math.max(
          0,
          Math.min(count - 1, Math.floor(fraction * count)),
        );
        if (frames.get(el) !== frame) {
          frames.set(el, frame);
          mounted?.goStep?.(i, frame);
        }
      }
    });
  }

  // The state ticks four times a second; line reveals follow the speaker's clock.
  const frameLoop = () => {
    if (destroyed) return;
    if (last?.phase === "playing") syncBlocks(last, speaker.time());
    requestAnimationFrame(frameLoop);
  };
  if (typeof requestAnimationFrame === "function") frameLoop();

  /** Moves the class forward or back by some seconds. */
  function skipBy(seconds: number) {
    if (!last || last.phase === "finished") return;
    const total = timelineTotal(durationsNow());
    seekTo(Math.max(0, Math.min(total, nowValue() + seconds)));
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target : null;
    const typing =
      target?.closest("textarea, input, select") !== null && target !== null;
    if (event.key === "Escape") {
      if (enlarged) {
        event.preventDefault();
        // The app's own Escape (it opens the menu) must not also run.
        event.stopPropagation();
        closeEnlarged();
        return;
      }
      // Escape lowers a raised hand, once the box has nothing in it.
      if (
        (last?.phase === "hand" || last?.phase === "asking") &&
        !last.thread &&
        composerText.value === ""
      ) {
        event.preventDefault();
        // This Esc lowers the hand: it must not also open the app's menu.
        event.stopPropagation();
        player?.cancelHand();
        return;
      }
      // Esc in the message box belongs to the box: it never opens the
      // app's menu over a message being written.
      if (target === composerText) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (typing) return;
    // The enlarged figure is a modal dialog: the class behind it keeps still.
    if (enlarged) return;
    if (event.key === " " || event.key === "Spacebar") {
      if (target?.closest("button, a, summary")) return;
      event.preventDefault();
      player?.togglePause();
    } else if (event.key === "j" || event.key === "J") {
      event.preventDefault();
      skipBy(-SKIP_STEP_SEC);
    } else if (event.key === "l" || event.key === "L") {
      event.preventDefault();
      skipBy(SKIP_STEP_SEC);
    } else if ((event.key === "m" || event.key === "M") && opts.mic) {
      event.preventDefault();
      toggleMicMuted();
    } else if (event.key === "h" || event.key === "H") {
      event.preventDefault();
      toggleHand();
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      // Arrows move between options and inside the panel; they only change
      // slide while the class itself is playing, never while a check is open
      // (a stray arrow would record it as skipped).
      const busy =
        last?.thread ||
        ["check", "judging", "review", "hand", "asking"].includes(
          last?.phase ?? "",
        );
      if (busy || target?.closest(".classroom-side, .classroom-enlarged"))
        return;
      event.preventDefault();
      if (event.key === "ArrowRight") void player?.next();
      else void player?.back();
    }
  };
  root.addEventListener("keydown", onKey);
  root.focus({ preventScroll: true });

  return {
    speaker,
    attach(p) {
      player = p;
    },
    render,
    destroy() {
      if (destroyed) return;
      releaseMic();
      clearTimeout(micHintTimer);
      noticeGate.destroy();
      document.removeEventListener("visibilitychange", onVisibility);
      destroyed = true;
      audio.pause();
      audio.removeAttribute("src");
      mounted?.destroy();
      root.removeEventListener("keydown", onKey);
      root.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("mousedown", onPointerOutside, true);
      window.removeEventListener("resize", onResize);
      container.textContent = "";
    },
  };
}
