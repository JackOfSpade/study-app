/**
 * The classroom's DOM: a thin view over the DOM-free player. Everything is
 * built with createElement and textContent; slide blocks go through the
 * lesson renderer (mountBlocks). See docs/CLASSROOM.md, "Controls".
 */
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import type { createRecorder } from "./classroom-voice";
import type {
  CaptionWord,
  Player,
  PlayerState,
  Speaker,
} from "./classroom-player";
import type { CheckVerdict } from "./classroom-types";
import { mountBlocks } from "./lesson-render";
import type { LessonBlock } from "./lesson-types";

type Recorder = ReturnType<typeof createRecorder>;

export const VERDICT_LABELS: Readonly<Record<CheckVerdict, string>> = {
  right: "Right",
  partly: "Partly right",
  "not-yet": "Not yet",
  skipped: "Skipped",
};

// ---------------------------------------------------------------------------
// Speakers
// ---------------------------------------------------------------------------

/** A speaker with no sound: time advances with the clock. */
export function createSilentSpeaker(
  now: () => number = () => performance.now(),
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) =>
    setTimeout(fn, ms),
  clearTimer: (id: unknown) => void = (id) =>
    clearTimeout(id as ReturnType<typeof setTimeout>),
): Speaker {
  let duration = 0;
  let base = 0;
  let startedAt = 0;
  let playing = false;
  let timer: unknown;
  let ended: (() => void) | undefined;
  const time = () =>
    playing ? Math.min(duration, base + (now() - startedAt) / 1000) : base;
  const stop = () => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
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
      stop();
      base = Math.max(0, fromSec);
      startedAt = now();
      playing = true;
      timer = setTimer(
        () => {
          timer = undefined;
          base = duration;
          playing = false;
          ended?.();
        },
        Math.max(0, (duration - base) * 1000),
      );
    },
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
  silent: Speaker = createSilentSpeaker(),
): Speaker {
  let useAudio = false;
  let ended: (() => void) | undefined;
  audio.addEventListener("ended", () => {
    if (useAudio) ended?.();
  });
  silent.onEnded(() => {
    if (!useAudio) ended?.();
  });
  return {
    async load(url, durationSec) {
      audio.pause();
      await silent.load(undefined, durationSec);
      if (url === undefined) {
        useAudio = false;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          audio.removeEventListener("canplay", ok);
          audio.removeEventListener("error", bad);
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
        audio.load();
      });
      useAudio = true;
    },
    play(fromSec) {
      if (!useAudio) return silent.play(fromSec);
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
  | "setMuted"
  | "raiseHand"
  | "ask"
  | "cancelHand"
  | "answerCheck"
  | "skipCheck"
  | "continueAfterCheck"
>;

export interface ClassroomViewOptions {
  container: HTMLElement;
  deck: ClassroomDeck;
  reducedMotion(): boolean;
  /** A new recorder per recording; absent when the voice is off. */
  recorder?: () => Recorder;
  transcribe?: (blob: Blob) => Promise<string>;
  onClose(): void;
  /** A small standing note such as "Voice off: captions only". */
  voiceNote?: string;
}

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

function words(into: HTMLElement, list: CaptionWord[]) {
  into.replaceChildren(
    ...list.flatMap((w, i) => {
      const span = make("span", `classroom-word is-${w.state}`, w.text);
      return i ? [document.createTextNode(" "), span] : [span];
    }),
  );
}

export function mountClassroomView(opts: ClassroomViewOptions): ClassroomView {
  const { container, deck } = opts;
  const audio = document.createElement("audio");
  audio.preload = "auto";
  const speaker = createAudioSpeaker(audio);
  let player: ViewPlayer | undefined;
  let last: PlayerState | undefined;
  let mounted: ReturnType<typeof mountBlocks> | undefined;
  let shownSlide = -1;
  let captionKey = "";
  let historyKey = "";
  let choiceKey = "";
  let lastVerdict: string | undefined;
  let recorder: Recorder | undefined;
  let recording = false;
  let transcribing = false;
  let destroyed = false;

  const root = make("div", "classroom");
  root.tabIndex = -1;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Classroom");
  if (opts.reducedMotion()) root.classList.add("is-reduced-motion");

  // Header
  const header = make("header", "classroom-header");
  const heading = make("h2", "classroom-title", deck.title);
  const progress = make("span", "classroom-progress");
  const closeButton = control("Close class", "Close", "classroom-close", () => {
    cancelRecording();
    opts.onClose();
  });
  header.append(heading, progress, closeButton);

  // Stage and captions
  const stage = make("section", "classroom-stage");
  stage.setAttribute("aria-label", "Slide");
  const slideTitle = make("h3", "classroom-slide-title");
  slideTitle.tabIndex = -1;
  const blocksEl = make("div", "classroom-blocks");
  stage.append(slideTitle, blocksEl);
  const captions = make("div", "classroom-captions");
  captions.setAttribute("aria-label", "Captions");
  const captionLabel = make("span", "classroom-caption-label");
  const captionText = make("span", "classroom-caption-text");
  captions.append(captionLabel, captionText);
  const notice = make("p", "classroom-notice");

  // Side panel
  const side = make("aside", "classroom-side");
  side.setAttribute("aria-label", "Conversation");
  const historyEl = make("ol", "classroom-history");
  const composer = make("div", "classroom-composer");
  composer.hidden = true;
  const composerLabel = make("label", "classroom-label", "Your question");
  const composerText = make("textarea", "classroom-input");
  composerText.rows = 4;
  composerText.id = "classroom-question";
  composerLabel.htmlFor = composerText.id;
  composerText.setAttribute("aria-label", "Your question");
  const composerNote = make("p", "classroom-error");
  composerNote.setAttribute("role", "alert");
  const recordButton = control(
    "Record your question",
    "Record",
    "classroom-record",
    () => void toggleRecord(),
  );
  const sendButton = control("Send question", "Send", "classroom-send", () => {
    void player?.ask(composerText.value);
  });
  const cancelButton = control(
    "Cancel question and resume",
    "Cancel",
    "classroom-cancel",
    () => {
      cancelRecording();
      composerText.value = "";
      player?.cancelHand();
    },
  );
  const composerRow = make("div", "classroom-row");
  composerRow.append(recordButton, sendButton, cancelButton);
  composer.append(composerLabel, composerText, composerNote, composerRow);
  if (!opts.recorder || !opts.transcribe) recordButton.hidden = true;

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
    void player?.answerCheck(answerText.value);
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
  check.append(
    checkPrompt,
    choices,
    answerText,
    checkRow,
    judging,
    checkError,
    result,
  );
  side.append(historyEl, composer, check);

  // Controls
  const controls = make("div", "classroom-controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Class controls");
  const backButton = control(
    "Back to the previous slide",
    "Back",
    "classroom-back",
    () => void player?.back(),
  );
  const playButton = control("Pause", "Pause", "classroom-play", () =>
    player?.togglePause(),
  );
  const handButton = control(
    "Raise hand (H)",
    "Raise hand",
    "classroom-hand",
    () => player?.raiseHand(),
  );
  const skipButton = control(
    "I know this, skip to the next slide",
    "I know this, skip",
    "classroom-skip",
    () => void player?.next(),
  );
  const muteButton = control("Mute narration", "Mute", "classroom-mute", () =>
    player?.setMuted(!last?.muted),
  );
  muteButton.setAttribute("aria-pressed", "false");
  const dots = make("div", "classroom-dots");
  dots.setAttribute("role", "group");
  dots.setAttribute("aria-label", "Slides");
  const dotButtons = deck.slides.map((slide, i) => {
    const dot = control(
      `Slide ${i + 1}: ${slide.title}`,
      "",
      "classroom-dot",
      () => void player?.goTo(i),
    );
    dots.appendChild(dot);
    return dot;
  });
  controls.append(
    backButton,
    playButton,
    handButton,
    skipButton,
    muteButton,
    dots,
  );

  const live = make("div", "classroom-sr");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  const main = make("div", "classroom-main");
  const left = make("div", "classroom-left");
  left.append(stage, captions);
  main.append(left, side);
  root.append(header, main, notice, controls, live);
  container.textContent = "";
  container.appendChild(root);

  function cancelRecording() {
    if (recorder && recording) recorder.cancel();
    recording = false;
    transcribing = false;
    recorder = undefined;
    recordButton.textContent = "Record";
    recordButton.disabled = false;
  }

  async function toggleRecord() {
    if (!opts.recorder || !opts.transcribe || transcribing) return;
    composerNote.textContent = "";
    if (!recording) {
      const mine = opts.recorder();
      recorder = mine;
      try {
        await mine.start();
        recording = true;
        recordButton.textContent = "Stop";
        recordButton.setAttribute("aria-label", "Stop recording");
      } catch {
        recorder = undefined;
        composerNote.textContent =
          "Recording is not available. Type your question instead.";
      }
      return;
    }
    const mine = recorder;
    recording = false;
    transcribing = true;
    recordButton.disabled = true;
    recordButton.textContent = "Transcribing…";
    try {
      const text = (
        await opts.transcribe(await (mine as Recorder).stop())
      ).trim();
      if (destroyed || !transcribing) return;
      const old = composerText.value.trim();
      composerText.value = old ? `${old} ${text}` : text;
      composerText.focus();
    } catch {
      if (destroyed || !transcribing) return;
      composerNote.textContent =
        "The recording could not be transcribed. Type your question instead.";
    } finally {
      if (!destroyed && transcribing) {
        transcribing = false;
        recorder = undefined;
        recordButton.disabled = false;
        recordButton.textContent = "Record";
        recordButton.setAttribute("aria-label", "Record your question");
      }
    }
  }

  function drawSlide(index: number) {
    mounted?.destroy();
    mounted = undefined;
    shownSlide = index;
    const slide = deck.slides[index];
    slideTitle.textContent = slide.title;
    try {
      mounted = mountBlocks(blocksEl, slide.blocks as LessonBlock[], {
        reducedMotion: opts.reducedMotion,
        uid: `classroom-${index}`,
      });
    } catch {
      blocksEl.replaceChildren(
        make("p", "classroom-error", "This slide could not be drawn."),
      );
    }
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
            void player?.answerCheck({ choice: o.id });
          });
          return b;
        }),
      );
      answerText.value = "";
    }
    const open = state.phase === "check";
    for (const b of choices.querySelectorAll("button")) b.disabled = !open;
  }

  function renderPanel(state: PlayerState, prev: PlayerState | undefined) {
    const turns = state.history.map((h) => `${h.role}:${h.text}`).join("\n");
    if (turns !== historyKey) {
      historyKey = turns;
      historyEl.replaceChildren(
        ...state.history.map((h) => {
          const li = make("li", `classroom-turn is-${h.role}`);
          li.append(
            make(
              "strong",
              "classroom-who",
              h.role === "learner" ? "You" : "Teacher",
            ),
            make("span", "classroom-said", ` ${h.text}`),
          );
          return li;
        }),
      );
      historyEl.scrollTop = historyEl.scrollHeight;
    }
    const asking = state.phase === "hand" || state.phase === "asking";
    composer.hidden = !asking;
    sendButton.disabled = state.phase !== "asking";
    composerText.disabled = false;
    if (state.phase === "teacher" && state.teacherText !== undefined)
      composerText.value = "";
    if (state.phase === "asking" && prev?.phase !== "asking")
      composerText.focus();
    if (asking && state.error && !composerNote.textContent)
      composerNote.textContent = state.error;
    if (!state.error && !recording && !transcribing && asking === false)
      composerNote.textContent = "";
    if (state.error && state.phase === "asking")
      composerNote.textContent = state.error;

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
    result.hidden = state.phase !== "review";
    if (spec.verdict) {
      verdictEl.textContent = VERDICT_LABELS[spec.verdict];
      verdictEl.className = `classroom-verdict is-${spec.verdict}`;
    }
    goodText.textContent = spec.answer ?? "";
    if (spec.verdict && spec.verdict !== lastVerdict)
      live.textContent = `Verdict: ${VERDICT_LABELS[spec.verdict]}`;
    lastVerdict = spec.verdict;
    if (!spec.verdict) lastVerdict = undefined;
  }

  function render(state: PlayerState) {
    if (destroyed) return;
    const prev = last;
    last = state;
    progress.textContent = `Slide ${state.slide + 1} of ${state.slideCount}`;
    if (state.slide !== shownSlide) drawSlide(state.slide);
    mounted?.elements.forEach((el, i) => {
      const on = state.revealed.includes(i);
      el.hidden = !on;
      if (on) el.removeAttribute("aria-hidden");
      else el.setAttribute("aria-hidden", "true");
    });

    const teacherMode = state.teacherText !== undefined;
    const shown = teacherMode ? (state.teacherWords ?? []) : state.captionWords;
    const key = `${teacherMode}|${shown.map((w) => `${w.text}:${w.state}`).join(" ")}|${teacherMode && !shown.length ? state.teacherText : ""}`;
    if (key !== captionKey) {
      captionKey = key;
      captions.classList.toggle("is-teacher", teacherMode);
      captionLabel.textContent = teacherMode ? "Teacher: " : "";
      if (teacherMode && !shown.length)
        captionText.textContent = state.teacherText ?? "";
      else words(captionText, shown);
    }
    notice.textContent = state.notice ?? opts.voiceNote ?? "";
    notice.hidden = notice.textContent === "";

    renderPanel(state, prev);

    const phase = state.phase;
    const moving =
      phase === "playing" || phase === "paused" || phase === "teacher";
    playButton.disabled = !moving;
    const label = phase === "paused" ? "Play" : "Pause";
    playButton.textContent = label;
    playButton.setAttribute("aria-label", `${label} (Space)`);
    handButton.disabled = !moving;
    skipButton.disabled = phase === "finished";
    muteButton.textContent = state.muted ? "Unmute" : "Mute";
    muteButton.setAttribute(
      "aria-label",
      state.muted ? "Unmute narration" : "Mute narration",
    );
    muteButton.setAttribute("aria-pressed", String(state.muted));
    dotButtons.forEach((dot, i) => {
      const slide = deck.slides[i];
      const verdict = state.checks[slide.id];
      dot.className = "classroom-dot";
      if (i === state.slide) dot.classList.add("is-current");
      else if (i < state.slide) dot.classList.add("is-done");
      if (verdict) dot.classList.add(`is-${verdict}`);
      dot.setAttribute(
        "aria-label",
        `Slide ${i + 1}: ${slide.title}${verdict ? `, ${VERDICT_LABELS[verdict]}` : ""}`,
      );
      if (i === state.slide) dot.setAttribute("aria-current", "step");
      else dot.removeAttribute("aria-current");
    });
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target instanceof Element ? event.target : null;
    const typing =
      target?.closest("textarea, input, select") !== null && target !== null;
    if (event.key === "Escape") {
      if (last?.phase === "hand" || last?.phase === "asking") {
        event.preventDefault();
        cancelRecording();
        composerText.value = "";
        player?.cancelHand();
      }
      return;
    }
    if (typing) return;
    if (event.key === " " || event.key === "Spacebar") {
      if (target?.closest("button, a, summary")) return;
      event.preventDefault();
      player?.togglePause();
    } else if (event.key === "h" || event.key === "H") {
      event.preventDefault();
      player?.raiseHand();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      void player?.next();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      void player?.back();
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
      cancelRecording();
      destroyed = true;
      audio.pause();
      audio.removeAttribute("src");
      mounted?.destroy();
      root.removeEventListener("keydown", onKey);
      container.textContent = "";
    },
  };
}
