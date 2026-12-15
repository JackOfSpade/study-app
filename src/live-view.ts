/**
 * The screen of a live class (docs/LIVE_TUTOR_PLAN.md): the stage the tutor
 * puts things on, the conversation, the check being asked and the controls.
 * It is a pure function of
 * `LiveViewState`: the controller owns the class and calls `render` whenever
 * anything changes, and the view calls back with what the learner did. No
 * wording the tutor says is written here; the labels below only name
 * controls and say what the class is doing. While the voice can be heard the conversation lists only the learner's
 * lines; the tutor's are written only when it cannot be heard. There
 * is a loading screen only while a class is regenerated (`progress`); any
 * other preparation is the class screen, with a spoken waiting line
 * (src/live-waiting.ts) and Cancel.
 *
 * Rendering is incremental. A thing on the stage is drawn once and kept (its
 * media, its step-through position and the scroll position survive every
 * later render), and the conversation only grows, so a screen reader hears
 * the new turn and not the whole class again.
 *
 * There is no timeline to drag and no skip button while a class is live: the
 * learner says what they want. A recorded class being watched again has a
 * slider.
 */
import { CLASSROOM_LIMITS } from "../scripts/lib/classroom-schema.mjs";
import type { PhotoBlock } from "../scripts/lib/classroom-schema.mjs";
import type { PlanExhibit } from "../scripts/lib/class-plan-schema.mjs";
import type { MarkTarget } from "../scripts/lib/live-tutor.mjs";
import { CHAT_COUNTER_FROM, SPEEDS } from "./classroom-view";
import { createLiveAudio } from "./live-audio";
import type { LiveMark } from "./live-marks";
import { createLiveOverlay } from "./live-overlay";
import type { LiveOverlay, MarkCheck } from "./live-overlay";
import { measureTarget, partLabels } from "./live-parts";
import type { LiveAudio } from "./live-player";
import { mountBlocks } from "./lesson-render";
import { createBoardInk } from "./board-ink";
import type { BoardInk } from "./board-ink";
import { createHand } from "./hand/hand";
import { createScratchInk, playOptions } from "./scratch-ink";
import type { ScratchInk } from "./scratch-ink";
import type { LessonBlock } from "./lesson-types";

// ---------------------------------------------------------------------------
// State and callbacks
// ---------------------------------------------------------------------------

export type LiveViewPhase =
  /** The lesson plan is being written: the class screen, where the tutor
   * asks the learner to wait. */
  | "preparing"
  /** The plan is ready and the tutor is being reached. */
  | "connecting"
  /** The tutor is speaking. */
  | "teaching"
  /** The tutor has stopped and waits for the learner. */
  | "listening"
  /** The learner said something and the tutor has not started to reply. */
  | "thinking"
  /** A check is open and waits for its answer. */
  | "check"
  | "paused"
  | "finished"
  | "failed"
  /** Another class took this one's place (it was opened somewhere else). */
  | "replaced";

export type LiveVerdict = "right" | "partly" | "wrong";

/** One item of the finished screen's "Work on first" list. */
export interface LiveWorkItem {
  /** What it is about: the goal of a plan point. */
  title: string;
  /** The question of a check that went wrong, when it is one. */
  detail?: string;
  /** "Not yet", "Partly right" or "Not covered". */
  label: string;
}

export interface LiveViewExhibit {
  id: string;
  title?: string;
  block: LessonBlock | PhotoBlock;
  /** The object URL of a photo block's stored picture. */
  photoUrl?: string;
  /** A board the tutor draws by hand (the scratch board): drawn with the
   * class's hand, and what a change adds or alters is drawn in. `settled`:
   * shown as it stands, nothing drawn in (a class picked up again, a
   * recording moved to a place). */
  handDrawn?: {
    settled?: boolean;
    /** Milliseconds of speech this change has to be drawn in. */
    withinMs?: number;
  };
  /** A new slide your tutor is having made: a quiet placeholder where the
   * slide will be, under the id it will have, so it turns into the slide
   * where the learner is already looking. `block` is not drawn. */
  making?: LiveSlideCard;
  /** A slide made during the class: it is temporary, says "New" on its
   * title row and, live, offers "Put away". */
  made?: { canPutAway: boolean };
}

/** The placeholder of a slide on its way. */
export interface LiveSlideCard {
  /** Being made; made and waiting for the tutor to put it up; or it could
   * not be made (shown for a few seconds). */
  state: "making" | "ready" | "failed";
  /** A check is open: the slide goes up only once it is answered, and the
   * placeholder says so. */
  afterCheck?: boolean;
  /** A recording: one fixed line, nothing to press. */
  recorded?: boolean;
}

export interface LiveViewTurn {
  role: "tutor" | "learner";
  text: string;
  /** The learner typed it (otherwise it was said). */
  typed?: boolean;
  /** The tutor was cut off here. */
  cut?: boolean;
}

export interface LiveViewCheck {
  id: string;
  kind: "short" | "choice";
  options?: { id: string; text: string }[];
  /** The plan's wording of the question, shown as text. The tutor asks it
   * aloud in its own words. */
  prompt?: string;
  verdict?: LiveVerdict;
}

export interface LiveViewState {
  phase: LiveViewPhase;
  title: string;
  /** What is on the stage, in the order it was put there. */
  shown: LiveViewExhibit[];
  /** Lines streamed while the plan of a regenerated class is written,
   * oldest first. Present only then: it makes the preparing phase the
   * loading screen instead of the class screen. */
  progress?: {
    lines: string[];
    /** A class is being replaced, and Cancel goes back to it. */
    keeps?: boolean;
  };
  /** A waiting line (src/live-waiting.ts) said while the class is prepared.
   * Never shown on the stage: `spoken` (it can be heard) shows the speaking
   * indicator, otherwise the line shows in the conversation, display only. */
  waiting?: { text: string; spoken: boolean };
  transcript: LiveViewTurn[];
  check?: LiveViewCheck;
  /** Teaching points covered, of `points`. */
  covered: number;
  points: number;
  elapsedMs: number;
  /** The length the class was planned for. */
  minutes: number;
  /** `failed`: clips could not be had or played, and the class is going on
   * silently until one sounds again. */
  voice: { on: boolean; available: boolean; failed?: boolean; name?: string };
  mic: {
    muted: boolean;
    available: boolean;
    listening: boolean;
    hearing: boolean;
  };
  rate: number;
  error?: string;
  /** The class failed before it began and the slide class can be used. */
  slides?: boolean;
  /** The finished class has a recording to watch. */
  canReplay?: boolean;
  /** A recording is being watched. `position` and `length` are milliseconds. */
  replay?: { playing: boolean; position: number; length: number };
  /** The tutor's marks that are up, oldest first. The view draws them over
   * the stage; one marked `settled` is shown whole instead of being drawn. */
  marks?: readonly LiveMark[];
  /** The words recognised so far of what the learner is saying, shown as
   * one quiet line until the finished text replaces it. Absent or empty:
   * no line. */
  hearing?: string;
  /** A short hint for the same quiet line, shown when nothing is being
   * heard ("Didn't catch that."). Never shown in a replay. */
  hint?: string;
  /** Finished class: what to work on first, most important first. */
  workOnFirst?: LiveWorkItem[];
  /** Finished class: the host can open the topic's question now. */
  canTakeQuestion?: boolean;
  /** Finished class with more classes of its topic to follow: the number of
   * the next one, offered as "Continue to class N". */
  nextClass?: number;
  /** The seed of the class's drawing hand (its voice id, or its key). */
  hand?: string;
}

/** What a send callback answers: `false` (or a rejection) means the class did
 * not take it, and the text stays in its box. */
export type LiveTaken = boolean | void | Promise<boolean | void>;

export interface LiveViewCallbacks {
  /** A typed message. */
  onSay(text: string): LiveTaken;
  /** The answer to the open check: the text, or the id of the option. */
  onAnswer(checkId: string, value: string): LiveTaken;
  onPause(): void;
  onResume(): void;
  onToggleVoice(): void;
  onToggleMic(): void;
  onRate(rate: number): void;
  onClose(): void;
  /** Gives up a class that is still being prepared. */
  onCancel(): void;
  /** Tries a class that failed again. */
  onRetry(): void;
  onReplay(): void;
  /** Downloads the saved lesson and its local diagnostics. */
  onDiagnostics?(): void;
  /** Replay only: a position in milliseconds. */
  onSeek(position: number): void;
  /** "Stop, let me ask": the tutor stops at the word. */
  onInterrupt(): void;
  /** The learner is typing in the message box or the answer box (told at
   * most every LIVE_TYPING_EVERY_MS): they are not silent. */
  onTyping?(): void;
  /** "Use the slide class instead", on a class that could not start. */
  onSlides?(): void;
  /** "Take the question now" on the finished screen. Answers why it could
   * not be done, in words for the learner; nothing when the host took them
   * there (the class is then closed). */
  onTakeQuestion?(): string | undefined;
  /** "Continue to class N" on the finished screen of a class that has more
   * classes of its topic to follow. */
  onNextClass?(): void;
  /** A mark was taken away because what it pointed at left the stage. */
  onMarkGone?(key: string): void;
  /** "Stop making it" on the placeholder of a slide being made. */
  onStopSlide?(id: string): void;
  /** "Put away" on a slide made during the class. */
  onPutAway?(id: string): void;
}

export interface LiveViewOptions {
  reducedMotion?(): boolean;
  /** Where the class sits in the curriculum, shown under the title. */
  location?: string;
  /** Quiet buttons shown in the top bar. */
  tools?: HTMLElement;
  /** The sound the view owns (the tests hand in a stand-in). */
  audio?: LiveAudio & { destroy?(): void };
  /** Draws one exhibit into `body` (the tests hand in a stand-in). */
  mountExhibit?(body: HTMLElement, exhibit: LiveViewExhibit): MountedExhibit;
  /** The drawing layer (the tests hand in a stand-in). */
  createOverlay?: typeof createLiveOverlay;
}

/** One exhibit as drawn on the stage. */
export interface MountedExhibit {
  destroy(): void;
  /** Turns a step-through figure to step `frame` (0-based). */
  goStep?(frame: number): void;
}

export interface LiveView {
  render(state: LiveViewState): void;
  destroy(): void;
  /** What the speech queue plays its clips through. */
  audio: LiveAudio;
  /** The scrolling element that holds the exhibits. */
  stageElement(): HTMLElement;
  /** The element of an exhibit on the stage, by its id. */
  exhibitElement(id: string): HTMLElement | undefined;
  /** The layer over everything on the stage, inside the scrolling element,
   * that the tutor's marks are drawn on. */
  overlayElement(): HTMLElement;
  /** Whether what a mark points at is on the stage right now. Asked before
   * a mark is made, so one that points at nothing is never recorded. A
   * step-through figure is turned to the step a target names. Given the
   * mark's kind, it also says when the mark could not be drawn although
   * its targets are there. */
  checkMark?(
    mark: Pick<LiveMark, "targets" | "from" | "to"> &
      Partial<Pick<LiveMark, "kind" | "text" | "side">>,
  ): MarkCheck;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const LIVE_PREPARING = "Preparing your class…";
export const LIVE_PLANNING =
  "Planning your class. This usually takes a few minutes.";
export const LIVE_CANCEL_KEEPS = "Your current class is kept if you cancel.";
export const LIVE_FAILED = "The class could not go on.";
export const LIVE_REPLACED =
  "This class was closed because a class was opened in another window.";
export const LIVE_FINISHED = "Class finished";
/** The finished screen's way on to the topic's next class. */
export const liveNextClassLabel = (n: number) => `Continue to class ${n}`;
export const LIVE_USE_SLIDES = "Use the slide class instead";
/** The placeholder of a slide being made, and what a made slide says. */
export const LIVE_SLIDE_SKETCHING = "Your tutor is sketching this out…";
/** On a placeholder while a check is open: the slide waits for the answer. */
export const LIVE_SLIDE_AFTER_CHECK =
  "It will go up once you've answered the question.";
export const LIVE_SLIDE_READY = "Your new slide is ready";
export const LIVE_SLIDE_READY_NOTE = "Your tutor will put it up in a moment.";
export const LIVE_SLIDE_FAILED =
  "Your tutor couldn't make that slide. Carry on with the explanation.";
export const LIVE_SLIDE_RECORDED = "Your tutor made a new slide here.";
export const LIVE_SLIDE_STOP = "Stop making it";
export const LIVE_SLIDE_PUT_AWAY = "Put away";
export const LIVE_SLIDE_NEW = "New";
/** How long a made slide's "New" label stays before it is taken away. */
export const LIVE_SLIDE_NEW_MS = 8000;
export const LIVE_VOICE_OFF =
  "Voice off: what your tutor says is in the conversation.";
/** How long the "voice is off" notice stays when there is no voice; the voice
 * button is the lasting cue. */
export const LIVE_VOICE_NOTICE_MS = 6000;
/** Said when the card turns into the slide. */
export const liveSlideShown = (title: string | undefined) =>
  title ? `New slide: ${title}` : "New slide";
/** Typing is reported to the class at most this often. */
export const LIVE_TYPING_EVERY_MS = 2000;
export const LIVE_SEND_FAILED =
  "That message was not sent. It is still in the box: try again.";
export const LIVE_ANSWER_FAILED =
  "That answer was not sent. It is still here: try again.";
export const LIVE_VERDICT_LABELS: Readonly<Record<LiveVerdict, string>> = {
  right: "Right",
  partly: "Partly right",
  wrong: "Not yet",
};
/** What the class is doing, said under the conversation. */
export const LIVE_STATUS: Readonly<Partial<Record<LiveViewPhase, string>>> = {
  connecting: "Your tutor is joining…",
  thinking: "Your tutor is thinking…",
  listening: "Waiting for you",
  check: "Waiting for your answer",
};
/** Seconds a replay moves with J, L and the arrow keys on its slider. */
export const LIVE_REPLAY_STEP_SEC = 10;

const SIDE_KEY = "study:classroom-side-width";
const SIDE_DEFAULT = 360;
const SIDE_MIN = 280;
const SIDE_STAGE_MIN = 420;
const SIDE_STEP = 24;

/** Phases that show a message instead of the class itself. */
const MESSAGE_PHASES: ReadonlySet<LiveViewPhase> = new Set([
  "finished",
  "failed",
  "replaced",
]);

function readStored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // Storage can be missing or full: the choice lasts for this class only.
  }
}

/** Minutes and seconds of a number of milliseconds, as "m:ss". */
export function liveClock(ms: number): string {
  const s = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Small DOM helpers (the scripted class's, copied: its view is not shared)
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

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
  volume: () =>
    icon([
      "M4 9h4l5-4v14l-5-4H4z",
      "M16.5 8.5a5 5 0 0 1 0 7",
      "M19 6a8.5 8.5 0 0 1 0 12",
    ]),
  muted: () => icon(["M4 9h4l5-4v14l-5-4H4z", "M17 9l5 6", "M22 9l-5 6"]),
  close: () => icon(["M6 6l12 12", "M18 6L6 18"]),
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

/** Writes only what changed, so a render that changes nothing touches
 * nothing (a live region is not read again, a selection is not lost). */
function setText(el: { textContent: string | null }, text: string) {
  if (el.textContent !== text) el.textContent = text;
}
function setHidden(el: { hidden: boolean }, hidden: boolean) {
  if (el.hidden !== hidden) el.hidden = hidden;
}
function setAttr(el: Element, name: string, value: string) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/** Runs a send callback and reports whether the class took what was sent. */
function taken(run: () => LiveTaken, done: (ok: boolean) => void) {
  let answer: LiveTaken;
  try {
    answer = run();
  } catch {
    done(false);
    return;
  }
  if (answer && typeof (answer as Promise<unknown>).then === "function")
    (answer as Promise<boolean | void>).then(
      (ok) => done(ok !== false),
      () => done(false),
    );
  else done(answer !== false);
}

/** The element a key or pointer event started on, when it is one. */
function targetElement(event: Event): Element | null {
  const t = event.target as Partial<Element> | null;
  return t && typeof t.closest === "function" ? (t as Element) : null;
}

/** The progress of a class being written, on the loading screen of a
 * regenerated class: a line announced to a screen reader, a note shown
 * until the first line arrives, a bar, the streamed lines (the newest
 * active) and an elapsed clock. */
interface ProgressParts {
  wrap: HTMLElement;
  status: HTMLElement;
  note: HTMLElement;
  list: HTMLElement;
  clock: HTMLElement;
  lines: string[];
}

function progressParts(className: string, noteText: string): ProgressParts {
  // The line being worked on is announced here, not the whole list.
  const status = make("p", "visually-hidden");
  status.setAttribute("role", "status");
  const bar = make("div", "generation-bar");
  bar.setAttribute("aria-hidden", "true");
  bar.appendChild(make("span"));
  const list = make("ol", "generation-steps");
  list.setAttribute("aria-label", "Progress");
  const clock = make("strong");
  const elapsed = make("p", "generation-elapsed");
  elapsed.setAttribute("aria-hidden", "true");
  elapsed.append("Elapsed ", clock);
  // Until the first line arrives this is the only thing that says it is
  // being written.
  const note = make("p", "generation-note generation-planning", noteText);
  const wrap = make("div", `generation-progress ${className}`);
  wrap.append(status, note, bar, list, elapsed);
  return { wrap, status, note, list, clock, lines: [] };
}

/** Brings progress up to `lines` and `elapsedMs`: lines are added (or the
 * list starts over when they do not continue it), the newest is the active
 * one and is announced after `announce`. */
function updateProgress(
  parts: ProgressParts,
  given: readonly string[],
  elapsedMs: number,
  announce: string,
) {
  const lines = given.filter((l) => l.trim());
  setHidden(parts.note, lines.length > 0);
  const { list, status } = parts;
  if (lines.join("\n") !== parts.lines.join("\n")) {
    const grew =
      lines.length >= parts.lines.length &&
      parts.lines.every((l, i) => l === lines[i]);
    if (!grew) {
      list.replaceChildren();
      parts.lines = [];
    }
    const before = list.children;
    // The line that was being worked on is done once another follows it.
    if (before.length) before[before.length - 1].className = "done";
    for (const line of lines.slice(parts.lines.length))
      list.appendChild(make("li", "done", line));
    const now = list.children;
    if (now.length) now[now.length - 1].className = "active";
    parts.lines = lines;
    setText(status, `${announce} ${lines[lines.length - 1] ?? ""}`);
  }
  setText(parts.clock, liveClock(elapsedMs));
}

/** The loading screen is only the regeneration's: the plan of any other
 * class is written behind the class screen. */
const isLoading = (state: LiveViewState) =>
  state.phase === "preparing" && state.progress !== undefined;

/** How many exhibits this page has drawn, so each one's figure ids are its
 * own (see `drawExhibit`). */
let exhibitSerial = 0;

/** Draws one exhibit with the lesson renderer. The renderer names a figure's
 * inner ids (an SVG's gradients and markers, a board's elements) after the
 * block's place in the list it is given, and an exhibit is drawn on its own,
 * so every exhibit would get the same ids and one figure's arrowheads would
 * be taken from another's. Empty blocks in front give this exhibit a place
 * no other has; their wrappers are taken out again. */
function drawExhibit(
  body: HTMLElement,
  exhibit: LiveViewExhibit,
  reducedMotion: () => boolean,
  boardInk?: BoardInk,
): MountedExhibit {
  const place = exhibitSerial++;
  const filler: LessonBlock = { kind: "prose", text: "" } as LessonBlock;
  const blocks = [
    ...Array.from({ length: place }, () => filler),
    exhibit.block,
  ];
  const mounted = mountBlocks(body, blocks, {
    reducedMotion,
    uid: `live-${exhibit.id}`,
    pictureUrl: () => exhibit.photoUrl,
    ...(boardInk ? { boardInk: boardInk.ink } : {}),
  });
  mounted.elements.slice(0, place).forEach((el) => el.remove());
  return {
    destroy: () => mounted.destroy(),
    goStep: (frame) => mounted.goStep?.(place, frame),
  };
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

interface StageItem {
  el: HTMLElement;
  title: HTMLElement;
  /** A made slide's "New" label and "Put away", on its title row. */
  tools?: {
    el: HTMLElement;
    badge: HTMLElement;
    putAway: HTMLButtonElement;
  };
  /** The placeholder of a slide being made, while it is one. */
  card?: { key: string };
  body: HTMLElement;
  mounted: MountedExhibit | undefined;
  /** A hand-drawn board's pen, kept across its redraws, and the hand it
   * was last drawn with. */
  ink?: ScratchInk;
  handKey?: string;
  /** Each part's own label, read from the block when a mark first needs it. */
  labels: Map<string, string> | undefined;
  /** What was drawn, to tell when it has to be drawn again. */
  block: unknown;
  blockKey: string | undefined;
  photoUrl: string | undefined;
}

interface TurnRow {
  li: HTMLElement;
  who: HTMLElement;
  said: HTMLElement;
  mark: HTMLElement;
  role: LiveViewTurn["role"];
}

export function mountLiveView(
  container: HTMLElement,
  callbacks: LiveViewCallbacks,
  options: LiveViewOptions = {},
): LiveView {
  const reducedMotion = () => options.reducedMotion?.() === true;
  const audio: LiveAudio & { destroy?(): void } =
    options.audio ?? createLiveAudio();
  let last: LiveViewState | undefined;
  let destroyed = false;
  let sending = false;
  let answering = false;
  let typedAt = 0;

  const root = make("div", "classroom live-class");
  root.tabIndex = -1;
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Class");
  if (reducedMotion()) root.classList.add("is-reduced-motion");

  // Header ---------------------------------------------------------------
  const header = make("header", "classroom-header");
  const heading = make("h2", "classroom-title");
  const titleBox = make("div", "classroom-titlebox");
  titleBox.appendChild(heading);
  if (options.location)
    titleBox.appendChild(make("p", "classroom-location", options.location));
  const progress = make("span", "classroom-progress");
  const closeButton = iconControl(
    "Close class",
    "classroom-close",
    ICONS.close(),
    () => callbacks.onClose(),
  );
  header.append(titleBox, progress);
  if (options.tools) header.appendChild(options.tools);
  header.appendChild(closeButton);

  // The message screen: finished, failed, replaced -------------------------
  const screen = make("div", "classroom-message live-screen");
  screen.hidden = true;
  let screenKind: LiveViewPhase | undefined;
  /** The parts of the screen now up that later renders update. */
  let screenParts:
    | {
        text?: HTMLElement;
        /** The finished screen's "Work on first" list, and what it holds. */
        work?: HTMLElement;
        workList?: HTMLElement;
        workKey?: string;
        progress?: ProgressParts;
      }
    | undefined;

  // Stage ------------------------------------------------------------------
  const stage = make("section", "classroom-stage live-stage");
  stage.setAttribute("aria-label", "What your tutor is showing");
  // Everything shown sits in one positioned box, and the drawing layer covers
  // that box: a mark can then reach from one exhibit to another and scrolls
  // with them.
  const content = make("div", "live-stage-content");
  const exhibitsEl = make("div", "classroom-blocks live-exhibits");
  const overlay = make("div", "live-overlay");
  overlay.setAttribute("aria-hidden", "true");
  content.append(exhibitsEl, overlay);
  stage.appendChild(content);
  const stageWrap = make("div", "classroom-stage-wrap");
  const pausedEl = make("div", "classroom-paused");
  pausedEl.hidden = true;
  pausedEl.setAttribute("aria-hidden", "true");
  const pausedHint = make(
    "span",
    "classroom-paused-hint",
    "Press Space to resume",
  );
  pausedEl.append(make("span", "classroom-paused-title", "Paused"), pausedHint);
  const speakingEl = make("div", "classroom-speaking");
  speakingEl.hidden = true;
  const bars = make("span", "classroom-bars");
  bars.setAttribute("aria-hidden", "true");
  bars.append(make("i"), make("i"), make("i"));
  speakingEl.append(
    bars,
    make("span", "classroom-speaking-text", "Your tutor is speaking"),
  );
  stageWrap.append(stage, pausedEl, speakingEl);
  const notice = make("p", "classroom-notice");
  notice.hidden = true;

  const items = new Map<string, StageItem>();

  // Conversation -----------------------------------------------------------
  const side = make("aside", "classroom-side");
  side.setAttribute("aria-label", "Conversation");
  const historyEl = make("ol", "classroom-history");
  historyEl.setAttribute("aria-live", "polite");
  historyEl.setAttribute("aria-label", "Class conversation");
  const rows: TurnRow[] = [];
  const statusEl = make("p", "classroom-status");
  statusEl.hidden = true;
  statusEl.setAttribute("role", "status");
  const listeningEl = make("p", "classroom-listening");
  listeningEl.hidden = true;
  listeningEl.setAttribute("role", "status");
  // What is being heard, word by word. It changes many times a second, so a
  // screen reader is not told of it; the finished line joins the conversation.
  const hearingEl = make("p", "classroom-hearing");
  hearingEl.hidden = true;
  hearingEl.setAttribute("aria-live", "off");
  const errorEl = make("p", "classroom-error");
  errorEl.setAttribute("role", "alert");

  const composer = make("div", "classroom-composer");
  const composerText = make("textarea", "classroom-input");
  composerText.rows = 2;
  composerText.id = "live-message";
  composerText.maxLength = CLASSROOM_LIMITS.learnerText;
  composerText.setAttribute("aria-label", "Message to your tutor");
  composerText.placeholder = "Type a question or a comment";
  const composerNote = make("p", "classroom-error");
  composerNote.setAttribute("role", "alert");
  const counter = make("span", "classroom-counter");
  counter.hidden = true;
  counter.setAttribute("aria-hidden", "true");
  const sendButton = control("Send message", "Send", "classroom-send", () =>
    sendMessage(),
  );
  const composerRow = make("div", "classroom-row");
  composerRow.append(sendButton, counter);
  composer.append(composerText, composerNote, composerRow);

  // The check --------------------------------------------------------------
  const check = make("div", "classroom-check");
  check.hidden = true;
  check.setAttribute("role", "group");
  check.setAttribute("aria-label", "Question");
  const checkPrompt = make("p", "classroom-check-prompt");
  const choices = make("div", "classroom-choices");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", "Choices");
  const answerText = make("textarea", "classroom-input");
  answerText.rows = 3;
  answerText.maxLength = CLASSROOM_LIMITS.learnerText;
  answerText.setAttribute("aria-label", "Your answer");
  const answerSend = control("Send answer", "Answer", "classroom-send", () =>
    sendAnswer(answerText.value.trim(), true),
  );
  const checkRow = make("div", "classroom-row");
  checkRow.appendChild(answerSend);
  const checkNote = make("p", "classroom-error");
  checkNote.setAttribute("role", "alert");
  const verdictEl = make("p", "classroom-verdict");
  verdictEl.hidden = true;
  check.append(
    checkPrompt,
    choices,
    answerText,
    checkRow,
    checkNote,
    verdictEl,
  );
  let checkKey = "";
  // Text that is read once goes away once it has been read or acted on.
  let pausedBefore = false;
  let pauseCount = 0;
  let voiceNoticeStarted = false;
  let voiceFailShown = false;
  let voiceNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Slides whose "New" label ran out: it does not come back for them. */
  const newBadgeExpired = new Set<string>();
  const newBadgeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let choiceButtons: HTMLButtonElement[] = [];
  let lastVerdict: string | undefined;

  side.append(
    historyEl,
    listeningEl,
    hearingEl,
    statusEl,
    errorEl,
    check,
    composer,
  );

  // Sending ----------------------------------------------------------------

  /** A recording takes no messages; neither does a class that is over. */
  const composerOpen = () =>
    !!last &&
    !MESSAGE_PHASES.has(last.phase) &&
    last.phase !== "preparing" &&
    !last.replay;
  const checkOpen = () =>
    !!last &&
    last.phase === "check" &&
    !!last.check &&
    !last.check.verdict &&
    !last.replay;

  /** Sends what is in the box. It stays there, greyed, until the class has
   * taken it: a message the class refuses is never lost. */
  function sendMessage() {
    const text = composerText.value.trim();
    if (!text || sending || !composerOpen()) return;
    // Clicking Send leaves the focus on the button: the box still takes it back.
    const hadFocus = composer.contains(document.activeElement);
    sending = true;
    setText(composerNote, "");
    syncComposer();
    taken(
      () => callbacks.onSay(text),
      (ok) => {
        sending = false;
        if (destroyed) return;
        if (ok) {
          composerText.value = "";
          growBox(composerText);
        } else setText(composerNote, last?.error ?? LIVE_SEND_FAILED);
        syncComposer();
        // A read-only box keeps its focus in a browser; this is for the rest.
        if (hadFocus && document.activeElement !== composerText)
          composerText.focus();
      },
    );
  }

  function sendAnswer(value: string, fromBox: boolean) {
    const spec = last?.check;
    if (!spec || !value || answering || !checkOpen()) return;
    answering = true;
    setText(checkNote, "");
    syncCheck();
    taken(
      () => callbacks.onAnswer(spec.id, value),
      (ok) => {
        answering = false;
        if (destroyed) return;
        if (ok) {
          if (fromBox) answerText.value = "";
        } else setText(checkNote, last?.error ?? LIVE_ANSWER_FAILED);
        syncCheck();
      },
    );
  }

  function syncComposer() {
    const open = composerOpen();
    setHidden(composer, !!last?.replay);
    // Read-only, not disabled: the box keeps its focus while a message goes.
    composerText.readOnly = sending;
    composerText.disabled = !open;
    setAttr(composerText, "aria-busy", String(sending));
    sendButton.disabled = sending || !open || composerText.value.trim() === "";
    const len = composerText.value.length;
    setHidden(counter, len < CHAT_COUNTER_FROM);
    setText(counter, `${len}/${CLASSROOM_LIMITS.learnerText}`);
  }

  function syncCheck() {
    const open = checkOpen() && !answering;
    for (const b of choiceButtons) b.disabled = !open;
    answerText.readOnly = answering;
    answerText.disabled = !checkOpen();
    answerSend.disabled = !open || answerText.value.trim() === "";
  }

  /** Grows a box with its text, up to about ten lines. */
  function growBox(box: HTMLTextAreaElement) {
    if (!box.style) return;
    box.style.height = "auto";
    if (!box.scrollHeight) return;
    const rem =
      parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const max = rem * 12;
    box.style.height = `${Math.min(box.scrollHeight + 2, max)}px`;
    box.style.overflowY = box.scrollHeight + 2 > max ? "auto" : "hidden";
  }

  /** Enter sends and Shift+Enter makes a new line. A key that belongs to an
   * input method (accents, Japanese, Chinese...) never sends. */
  function sendOnEnter(box: HTMLTextAreaElement, send: () => void) {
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
      if (e.repeat) return;
      send();
    });
    box.addEventListener("input", () => {
      growBox(box);
      syncComposer();
      syncCheck();
      // Someone typing is not someone silent: the class holds its wait.
      const at = Date.now();
      if (at - typedAt >= LIVE_TYPING_EVERY_MS) {
        typedAt = at;
        callbacks.onTyping?.();
      }
    });
  }
  sendOnEnter(composerText, sendMessage);
  sendOnEnter(answerText, () => sendAnswer(answerText.value.trim(), true));

  // Controls ---------------------------------------------------------------
  const controls = make("div", "classroom-controls live-controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Class controls");
  const playButton = iconControl(
    "Pause (Space)",
    "classroom-play",
    ICONS.pause(),
    () => togglePause(),
  );
  const interruptButton = control(
    "Stop, let me ask (H)",
    "",
    "classroom-hand live-interrupt",
    () => interrupt(),
  );
  interruptButton.append(ICONS.hand(), "Stop / let me ask");
  const timeLabel = make("span", "classroom-time");
  // The recording's slider. A live class has none.
  const seekBar = make("div", "live-seek");
  seekBar.hidden = true;
  seekBar.tabIndex = 0;
  seekBar.setAttribute("role", "slider");
  seekBar.setAttribute("aria-label", "Place in the recording");
  seekBar.setAttribute("aria-valuemin", "0");
  const seekFill = make("span", "live-seek-fill");
  seekBar.appendChild(seekFill);
  const spacer = make("span", "live-controls-gap");
  spacer.setAttribute("aria-hidden", "true");
  const speedButton = control("", "", "classroom-speed", () => {
    const at = SPEEDS.indexOf(last?.rate ?? 1);
    callbacks.onRate(SPEEDS[(at + 1) % SPEEDS.length]);
  });
  speedButton.title = "Speaking speed";
  const voiceButton = iconControl(
    "Turn your tutor's voice off",
    "classroom-mute",
    ICONS.volume(),
    () => callbacks.onToggleVoice(),
  );
  const micButton = control("Mute microphone (M)", "", "classroom-mic", () =>
    callbacks.onToggleMic(),
  );
  const micChip = make("span", "classroom-mic-chip");
  micChip.setAttribute("role", "status");
  // Only while the class is being prepared.
  const cancelButton = control(
    "Cancel",
    "Cancel",
    "classroom-action live-cancel",
    () => {
      // One press is enough: the button goes quiet while the class closes.
      cancelButton.disabled = true;
      callbacks.onCancel();
    },
  );
  cancelButton.hidden = true;
  controls.append(
    playButton,
    interruptButton,
    timeLabel,
    seekBar,
    spacer,
    cancelButton,
    speedButton,
    voiceButton,
    micButton,
    micChip,
  );

  function togglePause() {
    if (!last || MESSAGE_PHASES.has(last.phase)) return;
    if (last.phase === "preparing") return;
    const stopped = last.replay
      ? !last.replay.playing
      : last.phase === "paused";
    if (stopped) callbacks.onResume();
    else callbacks.onPause();
  }

  /** Something of the tutor's is under way that a "stop" can stop. */
  const canInterrupt = (state: LiveViewState | undefined) =>
    !!state &&
    !state.replay &&
    (state.phase === "teaching" || state.phase === "thinking");

  function interrupt() {
    if (!canInterrupt(last)) return;
    callbacks.onInterrupt();
    // The learner stopped the tutor to say something: the box is ready.
    composerText.focus();
  }

  // The recording's slider ---------------------------------------------------
  let dragAt: number | undefined;
  const replayLength = () => Math.max(0, last?.replay?.length ?? 0);
  const clampSeek = (ms: number) =>
    Math.max(0, Math.min(replayLength(), Math.round(ms)));
  const pointerPosition = (e: PointerEvent) => {
    const box = seekBar.getBoundingClientRect();
    return box.width > 0
      ? clampSeek(((e.clientX - box.left) / box.width) * replayLength())
      : 0;
  };
  const drawSeek = (position: number) => {
    const length = replayLength();
    seekFill.style.width = `${length > 0 ? Math.min(100, (position / length) * 100) : 0}%`;
  };
  seekBar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !last?.replay) return;
    try {
      seekBar.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture.
    }
    dragAt = pointerPosition(e);
    drawSeek(dragAt);
  });
  seekBar.addEventListener("pointermove", (e) => {
    if (dragAt === undefined) return;
    dragAt = pointerPosition(e);
    drawSeek(dragAt);
  });
  seekBar.addEventListener("pointerup", () => {
    const to = dragAt;
    dragAt = undefined;
    if (to !== undefined && last?.replay) callbacks.onSeek(to);
  });
  seekBar.addEventListener("pointercancel", () => {
    dragAt = undefined;
    if (last?.replay) drawSeek(last.replay.position);
  });
  function seekBy(seconds: number) {
    if (!last?.replay) return;
    callbacks.onSeek(clampSeek(last.replay.position + seconds * 1000));
  }
  seekBar.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !last?.replay) return;
    if (e.key === "ArrowRight" || e.key === "ArrowUp")
      seekBy(LIVE_REPLAY_STEP_SEC);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown")
      seekBy(-LIVE_REPLAY_STEP_SEC);
    else if (e.key === "Home") callbacks.onSeek(0);
    else if (e.key === "End") callbacks.onSeek(replayLength());
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  // Layout -----------------------------------------------------------------
  const live = make("div", "classroom-sr");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  const main = make("div", "classroom-main");
  main.hidden = true;
  const left = make("div", "classroom-left");
  left.append(stageWrap, notice, controls);

  // The conversation's edge can be dragged, or moved with the arrow keys. The
  // width is the one the scripted class remembers: it is the same panel.
  const handle = make("div", "classroom-resize");
  handle.tabIndex = 0;
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-label", "Resize the conversation");
  handle.title = "Drag to resize. Double-click to reset.";
  let sideWidth = (() => {
    const v = Number(readStored(SIDE_KEY));
    return Number.isFinite(v) && v > 0 ? v : SIDE_DEFAULT;
  })();
  const rowWidth = () => main.getBoundingClientRect?.().width ?? 0;
  const clampSide = (w: number) => {
    const row = rowWidth();
    const max = row > 0 ? Math.max(SIDE_MIN, row - SIDE_STAGE_MIN) : Infinity;
    return Math.round(Math.min(Math.max(w, SIDE_MIN), max));
  };
  let appliedSide = "";
  const applySide = () => {
    const w = clampSide(sideWidth);
    const row = rowWidth();
    const key = `${w}|${row}`;
    if (key === appliedSide) return w;
    appliedSide = key;
    root.style.setProperty("--classroom-side-w", `${w}px`);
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
    writeStored(SIDE_KEY, w === null ? null : String(sideWidth));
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
  globalThis.addEventListener?.("resize", onResize);

  main.append(left, handle, side);
  root.append(header, screen, main, live);
  container.textContent = "";
  container.appendChild(root);
  applySide();

  // The message screen -------------------------------------------------------

  function button(label: string, run: () => void) {
    const b = make("button", "classroom-action", label);
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }

  /** Builds the screen for a phase. It is built once per phase; what changes
   * while it is up is updated in place. */
  function buildScreen(state: LiveViewState) {
    screenKind = state.phase;
    screenParts = {};
    const title =
      state.phase === "preparing"
        ? LIVE_PREPARING
        : state.phase === "finished"
          ? LIVE_FINISHED
          : state.phase === "replaced"
            ? "Class closed"
            : "Something went wrong";
    const head = make("h2", "classroom-title", title);
    head.tabIndex = -1;
    const row = make("div", "classroom-row classroom-preparing-actions");
    const parts: HTMLElement[] = [head];
    if (state.phase === "preparing") {
      // Until the first line arrives (it can take minutes) the note is the
      // only thing that says the class is being written.
      const progress = progressParts("classroom-preparing", LIVE_PLANNING);
      parts.push(progress.wrap);
      const cancel = button("Cancel", () => {
        // One press is enough: the button goes quiet while the class closes.
        cancel.disabled = true;
        callbacks.onCancel();
      });
      row.appendChild(cancel);
      screenParts.progress = progress;
      if (state.progress?.keeps)
        parts.push(make("p", "generation-note", LIVE_CANCEL_KEEPS));
      parts.push(row);
      screen.replaceChildren(...parts);
      head.focus({ preventScroll: true });
      return;
    }
    const text = make("p", "classroom-message-text");
    if (state.phase !== "finished") text.setAttribute("role", "alert");
    parts.push(text);
    screenParts.text = text;
    if (state.phase === "finished") {
      // The scripted class's finished screen, with the same words and
      // class names (src/classroom.ts, showFinished).
      const work = make("section", "classroom-finish-work");
      work.setAttribute("aria-label", "Work on first");
      work.hidden = true;
      work.appendChild(make("h3", "classroom-finish-heading", "Work on first"));
      const workList = make("ul", "classroom-finish-list");
      work.appendChild(workList);
      const reason = make("p", "classroom-error");
      reason.setAttribute("role", "status");
      parts.push(work, reason);
      screenParts.work = work;
      screenParts.workList = workList;
      if (state.nextClass !== undefined && !state.replay)
        row.appendChild(
          button(liveNextClassLabel(state.nextClass), () =>
            callbacks.onNextClass?.(),
          ),
        );
      else if (state.canTakeQuestion && !state.replay)
        row.appendChild(
          button("Take the question now", () => {
            const why = callbacks.onTakeQuestion?.();
            if (why) setText(reason, why);
          }),
        );
    }
    if (state.phase === "failed")
      row.appendChild(button("Retry", () => callbacks.onRetry()));
    if (state.phase === "failed" && state.slides)
      row.appendChild(button(LIVE_USE_SLIDES, () => callbacks.onSlides?.()));
    if (state.phase === "finished" && state.canReplay)
      row.appendChild(button("Watch it again", () => callbacks.onReplay()));
    if (state.phase === "finished" && callbacks.onDiagnostics)
      row.appendChild(
        button("Download lesson diagnostics", () =>
          callbacks.onDiagnostics?.(),
        ),
      );
    row.appendChild(button("Close", () => callbacks.onClose()));
    parts.push(row);
    screen.replaceChildren(...parts);
    // A screen reader starts at the heading of the new screen.
    head.focus({ preventScroll: true });
  }

  function renderScreen(state: LiveViewState) {
    // Whether a recording is on offer decides the finished screen's buttons.
    const kind = `${state.phase}|${isLoading(state)}|${state.canReplay === true}|${state.slides === true}|${state.canTakeQuestion === true && !state.replay}|${state.replay ? "" : (state.nextClass ?? "")}`;
    if (
      screenKind !== state.phase ||
      screen.getAttribute("data-kind") !== kind
    ) {
      buildScreen(state);
      screen.setAttribute("data-kind", kind);
    }
    const parts = screenParts;
    if (!parts) return;
    if (state.phase === "preparing") {
      if (parts.progress)
        updateProgress(
          parts.progress,
          state.progress?.lines ?? [],
          state.elapsedMs,
          LIVE_PREPARING,
        );
      return;
    }
    if (!parts.text) return;
    if (parts.work && parts.workList) {
      const items = state.replay ? [] : (state.workOnFirst ?? []);
      const key = JSON.stringify(items);
      if (key !== parts.workKey) {
        parts.workKey = key;
        parts.workList.replaceChildren(
          ...items.map((item) => {
            const li = make("li");
            li.append(
              make("strong", undefined, `${item.title}: `),
              item.detail
                ? `${item.detail} (${item.label})`
                : `(${item.label})`,
            );
            return li;
          }),
        );
      }
      setHidden(parts.work, items.length === 0);
    }
    if (state.phase === "failed")
      setText(parts.text, state.error ? state.error : LIVE_FAILED);
    else if (state.phase === "replaced")
      setText(parts.text, state.error ? state.error : LIVE_REPLACED);
    else
      setText(
        parts.text,
        state.points > 0
          ? `You covered ${Math.min(state.covered, state.points)} of ${state.points} points in ${liveClock(state.elapsedMs)}.`
          : `The class took ${liveClock(state.elapsedMs)}.`,
      );
  }

  // The stage ----------------------------------------------------------------

  function mountItem(
    item: StageItem,
    exhibit: LiveViewExhibit,
    hand: string | undefined,
  ) {
    const before = item.block;
    const handChanged =
      item.handKey !== undefined && item.handKey !== (hand ?? "");
    item.mounted?.destroy();
    item.mounted = undefined;
    item.card = undefined;
    item.body.replaceChildren();
    item.block = exhibit.block;
    item.blockKey = undefined;
    item.labels = undefined;
    item.photoUrl = exhibit.photoUrl;
    redrawn = true;
    try {
      if (options.mountExhibit)
        item.mounted = options.mountExhibit(item.body, exhibit);
      else if (exhibit.handDrawn && exhibit.block.kind === "board") {
        item.handKey = hand ?? "";
        const boardInk = createBoardInk(createHand(item.handKey));
        item.mounted = drawExhibit(item.body, exhibit, reducedMotion, boardInk);
        item.ink ??= createScratchInk({ reducedMotion });
        item.ink.play(
          item.body,
          boardInk.elements(),
          // Drawn again with another hand: shown, not drawn a second time.
          playOptions(
            before,
            exhibit.block,
            exhibit.handDrawn.settled === true || handChanged,
            exhibit.handDrawn.withinMs,
          ),
        );
      } else item.mounted = drawExhibit(item.body, exhibit, reducedMotion);
    } catch {
      item.body.replaceChildren(
        make("p", "classroom-error", "This could not be drawn."),
      );
    }
  }

  /** Draws (or brings up to date) the placeholder of a slide being made in
   * an item. It is rebuilt only when its state changes. */
  function mountCard(item: StageItem, exhibit: LiveViewExhibit) {
    const card = exhibit.making!;
    const key = `${card.state}|${card.recorded === true}|${card.afterCheck === true}`;
    if (item.card?.key === key) return;
    item.mounted?.destroy();
    item.mounted = undefined;
    item.ink?.destroy();
    item.ink = undefined;
    item.handKey = undefined;
    item.block = undefined;
    item.blockKey = undefined;
    item.labels = undefined;
    item.photoUrl = undefined;
    const wrap = make("div", "live-slide-card");
    wrap.setAttribute("data-state", card.recorded ? "recorded" : card.state);
    const line = (className: string, text: string) => {
      const p = make("p", className, text);
      wrap.appendChild(p);
      return p;
    };
    if (card.state === "failed")
      line("live-slide-failed", LIVE_SLIDE_FAILED).setAttribute(
        "role",
        "alert",
      );
    else if (card.recorded) line("live-slide-recorded", LIVE_SLIDE_RECORDED);
    else {
      line(
        "live-slide-line",
        card.state === "ready" ? LIVE_SLIDE_READY : LIVE_SLIDE_SKETCHING,
      );
      // While a check is open, it says when the slide will go up.
      if (card.afterCheck) line("live-slide-after", LIVE_SLIDE_AFTER_CHECK);
      else if (card.state === "ready")
        line("live-slide-note", LIVE_SLIDE_READY_NOTE);
      if (card.state === "making") {
        const stop = make(
          "button",
          "classroom-action live-slide-quiet",
          LIVE_SLIDE_STOP,
        );
        stop.type = "button";
        stop.addEventListener("click", () => {
          // One press is enough: the button goes quiet while it stops.
          stop.disabled = true;
          callbacks.onStopSlide?.(exhibit.id);
        });
        const row = make("div", "classroom-row live-slide-actions");
        row.appendChild(stop);
        wrap.appendChild(row);
      }
    }
    item.body.replaceChildren(wrap);
    item.card = { key };
    redrawn = true;
  }

  /** Takes the voice notice away for the rest of the view. */
  function endVoiceNotice() {
    if (voiceNoticeTimer !== undefined) clearTimeout(voiceNoticeTimer);
    voiceNoticeTimer = undefined;
    setText(notice, "");
    setHidden(notice, true);
  }

  /** The "New" label and "Put away" of a made slide, on its title row. */
  function syncTools(item: StageItem, exhibit: LiveViewExhibit) {
    if (!exhibit.made) {
      if (item.tools) setHidden(item.tools.el, true);
      return;
    }
    if (!item.tools) {
      const el = make("div", "live-slide-tools");
      const badge = make("span", "live-slide-new", LIVE_SLIDE_NEW);
      const putAway = make(
        "button",
        "classroom-action live-slide-quiet",
        LIVE_SLIDE_PUT_AWAY,
      );
      putAway.type = "button";
      putAway.addEventListener("click", () => {
        putAway.disabled = true;
        callbacks.onPutAway?.(exhibit.id);
      });
      el.append(badge, putAway);
      item.el.insertBefore(el, item.body);
      item.tools = { el, badge, putAway };
    }
    setHidden(item.tools.el, false);
    const id = exhibit.id;
    if (newBadgeExpired.has(id)) setHidden(item.tools.badge, true);
    else if (!newBadgeTimers.has(id) && !destroyed) {
      // First shown now: the label goes after a while and stays gone.
      newBadgeTimers.set(
        id,
        setTimeout(() => {
          newBadgeTimers.delete(id);
          newBadgeExpired.add(id);
          const tools = items.get(id)?.tools;
          if (tools) setHidden(tools.badge, true);
        }, LIVE_SLIDE_NEW_MS),
      );
    }
    setHidden(item.tools.putAway, !exhibit.made.canPutAway);
    if (exhibit.made.canPutAway) item.tools.putAway.disabled = false;
  }

  /** Whether what an item shows is no longer what the state holds. The same
   * object is the same exhibit; a new object is compared by value, so a state
   * that is rebuilt on every render does not redraw the stage. */
  function stale(
    item: StageItem,
    exhibit: LiveViewExhibit,
    hand: string | undefined,
  ) {
    if (item.photoUrl !== exhibit.photoUrl) return true;
    // A hand-drawn board is drawn by the class's hand: a new hand, a new
    // drawing.
    if (exhibit.handDrawn && item.handKey !== (hand ?? "")) return true;
    if (item.block === exhibit.block) return false;
    item.blockKey ??= JSON.stringify(item.block);
    if (JSON.stringify(exhibit.block) !== item.blockKey) return true;
    item.block = exhibit.block;
    return false;
  }

  // The tutor's marks ----------------------------------------------------------

  /** An exhibit was drawn (or drawn again) in this render: marks on it are
   * measured again. */
  let redrawn = false;
  let marksLayer: LiveOverlay | undefined;
  let handSeed: string | undefined;

  /** Where one target of a mark is on the stage, in the layer's pixels.
   * `place` is where quoted words were found when the mark was put up. */
  function measureOnStage(target: MarkTarget, turn: boolean, place?: string) {
    const item = items.get(target.exhibit);
    if (!item || !item.block) return undefined;
    const exhibit = last?.shown.find((x) => x.id === target.exhibit);
    try {
      item.labels ??= partLabels({
        id: target.exhibit,
        block: item.block,
      } as PlanExhibit);
    } catch {
      item.labels = new Map();
    }
    const box = overlay.getBoundingClientRect();
    // The page can be zoomed (the display scale): the layer's own pixels are
    // then not the client's.
    const own = overlay.offsetWidth;
    return measureTarget(
      {
        root: item.el,
        block: item.block as { kind: string },
        origin: {
          left: box.left,
          top: box.top,
          scale: own > 0 && box.width > 0 ? box.width / own : 1,
        },
        labels: item.labels,
        ...(exhibit?.title ? { title: exhibit.title } : {}),
        // A mark being put up may bring its target into view: the figure
        // is turned to the step it names, and a panel that scrolls on its
        // own is scrolled to it.
        ...(turn ? { reveal: true } : {}),
        ...(turn && item.mounted?.goStep
          ? {
              goStep: (frame: number) => {
                item.mounted?.goStep?.(frame);
                // The figure now shows another step: every mark on it is
                // looked at again (the layer does so at once when the
                // target was found; this covers the rest).
                onStageChange();
              },
            }
          : {}),
      },
      target,
      place,
    );
  }

  function marksOverlay(): LiveOverlay {
    marksLayer ??= (options.createOverlay ?? createLiveOverlay)({
      layer: overlay,
      measure: measureOnStage,
      reducedMotion,
      onGone: (key) => callbacks.onMarkGone?.(key),
      announce: (text) => setText(live, text),
      // What the tutor is saying (the newest of its words), so a label it
      // already says aloud is not announced twice.
      caption: () =>
        [...(last?.transcript ?? [])].reverse().find((t) => t.role === "tutor")
          ?.text ?? "",
    });
    return marksLayer;
  }

  function renderMarks(state: LiveViewState) {
    const marks = MESSAGE_PHASES.has(state.phase) ? [] : (state.marks ?? []);
    // No layer is made for a class that never marks anything.
    if (!marks.length && !marksLayer) return;
    const layer = marksOverlay();
    if (state.hand !== undefined && state.hand !== handSeed) {
      handSeed = state.hand;
      layer.setHand(state.hand);
    }
    if (redrawn) layer.remeasure();
    redrawn = false;
    layer.sync(marks);
  }

  /** The learner stepped a figure or opened something on the stage: what a
   * mark pointed at may have moved or gone. However many things happen in
   * one moment (a held key, a click that is also a key-up), the marks are
   * measured again once. */
  let remeasureDue = false;
  const onStageChange = () => {
    if (!marksLayer || destroyed || remeasureDue) return;
    remeasureDue = true;
    setTimeout(() => {
      remeasureDue = false;
      if (!destroyed) marksLayer?.remeasure();
    }, 0);
  };
  stage.addEventListener("click", onStageChange);
  stage.addEventListener("keyup", onStageChange);
  // An exhibit slides in as it appears: a mark made in the same breath is
  // measured again where the exhibit came to rest.
  stage.addEventListener("animationend", onStageChange);
  /** A panel inside an exhibit was scrolled (a code panel with a long line
   * scrolls sideways): its words moved and the marks on them must follow.
   * Scroll events do not bubble, so they are caught on the way down. The
   * stage's own scrolling moves the marks with everything else. */
  const onPanelScroll = (event: Event) => {
    if (event.target === stage) return;
    onStageChange();
  };
  stage.addEventListener("scroll", onPanelScroll, {
    capture: true,
    passive: true,
  });

  function renderStage(state: LiveViewState) {
    const wanted = new Set(state.shown.map((x) => x.id));
    for (const [id, item] of items) {
      if (wanted.has(id)) continue;
      item.mounted?.destroy();
      item.ink?.destroy();
      item.el.remove();
      items.delete(id);
    }
    let added: StageItem | undefined;
    /** A card that has just turned into its slide. */
    let became: StageItem | undefined;
    let at = 0;
    const done = new Set<string>();
    for (const exhibit of state.shown) {
      // An id shown twice is one exhibit.
      if (done.has(exhibit.id)) continue;
      done.add(exhibit.id);
      let item = items.get(exhibit.id);
      if (!item) {
        const el = make("article", "live-exhibit");
        el.setAttribute("data-exhibit", exhibit.id);
        const title = make("h3", "live-exhibit-title");
        const body = make("div", "live-exhibit-body");
        el.append(title, body);
        item = {
          el,
          title,
          body,
          mounted: undefined,
          labels: undefined,
          block: undefined,
          blockKey: undefined,
          photoUrl: undefined,
        };
        items.set(exhibit.id, item);
        if (exhibit.making) mountCard(item, exhibit);
        else mountItem(item, exhibit, state.hand);
        added = item;
      } else if (exhibit.making) mountCard(item, exhibit);
      else if (item.card) {
        // The slide is ready and up: the card turns into it, in place.
        mountItem(item, exhibit, state.hand);
        became = item;
      } else if (stale(item, exhibit, state.hand))
        mountItem(item, exhibit, state.hand);
      item.el.classList.toggle("is-making", !!exhibit.making);
      // A placeholder says it all in its own line.
      const title = exhibit.making ? "" : (exhibit.title ?? "");
      setText(item.title, title);
      setHidden(item.title, !title);
      syncTools(item, exhibit);
      // Only an exhibit that is out of place is moved: moving a node restarts
      // its media.
      const here = exhibitsEl.children[at] as Element | undefined;
      if (here !== item.el) exhibitsEl.insertBefore(item.el, here ?? null);
      at++;
    }
    const shownAs = (item: StageItem) =>
      state.shown.find((x) => items.get(x.id) === item);
    const into = became ?? added;
    if (into) {
      into.el.scrollIntoView?.({
        block: "start",
        behavior: reducedMotion() ? "auto" : "smooth",
      });
      const exhibit = shownAs(into);
      if (became) setText(live, liveSlideShown(exhibit?.title));
      else if (exhibit?.making) {
        const { state: at, recorded } = exhibit.making;
        if (at !== "failed")
          setText(
            live,
            recorded
              ? LIVE_SLIDE_RECORDED
              : at === "ready"
                ? LIVE_SLIDE_READY
                : LIVE_SLIDE_SKETCHING,
          );
      } else if (exhibit?.title) setText(live, `Now showing: ${exhibit.title}`);
    }
  }

  /** The waiting line a screen reader was last told. */
  let announced = "";

  /** A waiting line is announced to a screen reader through the (visually
   * hidden) live region; nothing of it is drawn on the stage. */
  function announceWaiting(state: LiveViewState) {
    const line = state.waiting?.text.trim() ?? "";
    if (line !== announced) {
      announced = line;
      if (line) setText(live, line);
    }
  }

  /** The conversation as drawn. The learner's spoken words are never written
   * here (they stay in the record); typed messages are. While the voice can
   * be heard the tutor's words are not written either. When it cannot (off,
   * unavailable or a clip failed) the tutor's lines are shown, and a waiting
   * line that cannot be heard is a tutor message too, display only. */
  function shownTurns(state: LiveViewState): LiveViewTurn[] {
    const v = state.voice;
    const turns = state.transcript.filter(
      (t) => !(t.role === "learner" && !t.typed),
    );
    if (v.on && v.available && !v.failed)
      return turns.filter((t) => t.role !== "tutor");
    const w = state.waiting;
    return w && !w.spoken && w.text.trim()
      ? [...turns, { role: "tutor", text: w.text }]
      : turns;
  }

  // The conversation ---------------------------------------------------------

  function renderTranscript(turns: LiveViewTurn[]) {
    // A turn already shown never changes who said it; when it does, the
    // conversation was replaced (a recording, a restart) and is drawn again
    // from there.
    let keep = 0;
    while (
      keep < rows.length &&
      keep < turns.length &&
      rows[keep].role === turns[keep].role
    )
      keep++;
    for (const row of rows.splice(keep)) row.li.remove();
    // Follow the newest words only while the learner is at the bottom: one
    // reading back is not pulled away.
    const atBottom =
      historyEl.scrollHeight - historyEl.scrollTop - historyEl.clientHeight <
      48;
    let grew = false;
    turns.forEach((turn, i) => {
      let row = rows[i];
      if (!row) {
        const li = make("li", `classroom-turn is-${turn.role}`);
        const who = make(
          "strong",
          "classroom-who",
          turn.role === "learner" ? "You" : "Your tutor",
        );
        const said = make("span", "classroom-said");
        const mark = make("span", "live-turn-cut", " (stopped here)");
        mark.hidden = true;
        li.append(who, " ", said, mark);
        row = { li, who, said, mark, role: turn.role };
        rows.push(row);
        historyEl.appendChild(li);
        grew = true;
      }
      // The tutor's turn grows as it is spoken: the text is changed in place.
      if (row.said.textContent !== turn.text) {
        row.said.textContent = turn.text;
        grew = true;
      }
      setHidden(row.mark, turn.cut !== true);
      row.li.classList.toggle("is-cut", turn.cut === true);
      row.li.classList.toggle("is-typed", turn.typed === true);
    });
    if (grew && (atBottom || !(historyEl.scrollHeight > 0)))
      historyEl.scrollTop = historyEl.scrollHeight;
  }

  function renderCheck(state: LiveViewState) {
    const spec = state.check;
    setHidden(check, !spec);
    if (!spec) {
      checkKey = "";
      lastVerdict = undefined;
      return;
    }
    const key = `${spec.id}|${spec.kind}|${(spec.options ?? [])
      .map((o) => `${o.id}:${o.text}`)
      .join("|")}`;
    if (key !== checkKey) {
      checkKey = key;
      lastVerdict = undefined;
      answerText.value = "";
      setText(checkNote, "");
      choiceButtons =
        spec.kind === "choice"
          ? (spec.options ?? []).map((o) => {
              const b = make("button", "classroom-choice", o.text);
              b.type = "button";
              b.setAttribute("aria-label", `Answer: ${o.text}`);
              b.addEventListener("click", () => sendAnswer(o.id, false));
              return b;
            })
          : [];
      choices.replaceChildren(...choiceButtons);
    }
    setText(checkPrompt, spec.prompt ?? "");
    setHidden(checkPrompt, !spec.prompt);
    // Once it is answered the choices are done with; the verdict stays.
    setHidden(choices, spec.kind !== "choice" || !!spec.verdict);
    const box = spec.kind === "short" && !spec.verdict;
    setHidden(answerText, !box);
    setHidden(checkRow, !box);
    setHidden(verdictEl, !spec.verdict);
    if (spec.verdict) {
      setText(verdictEl, LIVE_VERDICT_LABELS[spec.verdict]);
      // The scripted class's colours: its "not yet" is this class's "wrong".
      verdictEl.className = `classroom-verdict is-${
        spec.verdict === "wrong" ? "not-yet" : spec.verdict
      }`;
      if (spec.verdict !== lastVerdict)
        setText(live, `Verdict: ${LIVE_VERDICT_LABELS[spec.verdict]}`);
    }
    lastVerdict = spec.verdict;
    syncCheck();
    if (box) growBox(answerText);
  }

  // The controls -------------------------------------------------------------

  function renderMic(state: LiveViewState) {
    const { mic } = state;
    const paused = state.phase === "paused";
    // Without a working microphone the button tries it again, so it says so
    // instead of offering a mute that would not happen.
    const retry = !mic.available && !mic.muted;
    // The microphone is not on while the class is being prepared.
    const off = !!state.replay || state.phase === "preparing";
    setHidden(micButton, off);
    setHidden(micChip, off);
    setAttr(
      micButton,
      "aria-label",
      retry
        ? "Try the microphone again (M)"
        : mic.muted
          ? "Unmute microphone (M)"
          : "Mute microphone (M)",
    );
    if (retry) micButton.removeAttribute("aria-pressed");
    else setAttr(micButton, "aria-pressed", String(mic.muted));
    const label = retry ? "Try mic" : mic.muted ? "Unmute mic" : "Mute mic";
    if (micButton.getAttribute("data-label") !== label) {
      micButton.setAttribute("data-label", label);
      micButton.replaceChildren(
        mic.muted ? ICONS.micOff() : ICONS.mic(),
        label,
      );
    }
    micButton.classList.toggle("is-muted", mic.muted);
    const chip = !mic.available
      ? "unavailable"
      : mic.muted
        ? "muted"
        : paused
          ? "paused"
          : mic.hearing
            ? "hearing"
            : mic.listening
              ? "listening"
              : "starting";
    setText(
      micChip,
      {
        unavailable: mic.muted ? "Mic muted" : "Microphone unavailable",
        muted: "Mic muted",
        paused: "Mic paused",
        hearing: "Hearing you…",
        listening: "Listening",
        starting: "Starting the mic…",
      }[chip],
    );
    const cls = `classroom-mic-chip is-${chip}`;
    if (micChip.className !== cls) micChip.className = cls;
    const hearing = chip === "hearing";
    setText(listeningEl, hearing ? "Listening…" : "");
    setHidden(listeningEl, !hearing);
    // The hint ("Didn't catch that.") takes the same quiet line: it is only
    // ever up when nothing is being heard.
    const heard = state.replay ? "" : state.hint || "";
    setText(hearingEl, heard);
    setHidden(hearingEl, !heard);
  }

  function renderControls(state: LiveViewState) {
    const { phase, replay } = state;
    const preparing = phase === "preparing";
    const stopped = replay ? !replay.playing : phase === "paused";
    const label = stopped ? (replay ? "Play" : "Resume") : "Pause";
    if (playButton.getAttribute("data-label") !== label) {
      playButton.setAttribute("data-label", label);
      playButton.replaceChildren(stopped ? ICONS.play() : ICONS.pause());
    }
    setAttr(playButton, "aria-label", `${label} (Space)`);
    // Nothing is running yet while the class is prepared and the tutor is
    // being reached.
    playButton.disabled = preparing || (phase === "connecting" && !replay);
    setHidden(playButton, preparing);
    setHidden(interruptButton, !!replay || preparing);
    interruptButton.disabled = !canInterrupt(state);
    setHidden(timeLabel, preparing);
    setHidden(speedButton, preparing);
    if (!preparing) {
      // A hidden button keeps no focus: it goes to the class.
      const held = document.activeElement === cancelButton;
      cancelButton.disabled = false;
      setHidden(cancelButton, true);
      if (held) root.focus({ preventScroll: true });
    } else setHidden(cancelButton, false);

    setHidden(seekBar, !replay);
    if (replay) {
      const length = Math.max(0, replay.length);
      const position = Math.max(0, Math.min(length, replay.position));
      setAttr(seekBar, "aria-valuemax", String(Math.round(length / 1000)));
      setAttr(seekBar, "aria-valuenow", String(Math.round(position / 1000)));
      setAttr(
        seekBar,
        "aria-valuetext",
        `${liveClock(position)} of ${liveClock(length)}`,
      );
      if (dragAt === undefined) drawSeek(position);
      setText(timeLabel, `${liveClock(position)} / ${liveClock(length)}`);
    } else {
      dragAt = undefined;
      // The time so far only: a live class has no length.
      setText(timeLabel, liveClock(state.elapsedMs));
    }

    setText(speedButton, `${state.rate}x`);
    setAttr(
      speedButton,
      "aria-label",
      `Speed ${state.rate}x. Press to change the speed.`,
    );

    const { voice } = state;
    const sounding = voice.available && voice.on;
    if (voiceButton.getAttribute("data-on") !== String(sounding)) {
      voiceButton.setAttribute("data-on", String(sounding));
      voiceButton.replaceChildren(sounding ? ICONS.volume() : ICONS.muted());
    }
    setAttr(
      voiceButton,
      "aria-label",
      !voice.available
        ? "Voice unavailable"
        : voice.on
          ? "Turn your tutor's voice off"
          : "Turn your tutor's voice on",
    );
    setAttr(voiceButton, "aria-pressed", String(!sounding));
    voiceButton.disabled = !voice.available;
    voiceButton.title = voice.name ? `Voice: ${voice.name}` : "";
    // Nothing is said of the voice before it is known.
    if (preparing) {
      renderMic(state);
      return;
    }
    if (voice.available && voice.on && voice.failed) {
      // Stays for as long as the class is silent for it.
      if (voiceNoticeTimer !== undefined) clearTimeout(voiceNoticeTimer);
      voiceNoticeTimer = undefined;
      voiceFailShown = true;
      setText(notice, LIVE_VOICE_OFF);
      setHidden(notice, false);
    } else if (voice.available) {
      if (voiceNoticeStarted || voiceFailShown) endVoiceNotice();
      voiceFailShown = false;
    } else if (!voiceNoticeStarted) {
      voiceNoticeStarted = true;
      setText(notice, LIVE_VOICE_OFF);
      setHidden(notice, false);
      voiceNoticeTimer = setTimeout(endVoiceNotice, LIVE_VOICE_NOTICE_MS);
    }

    renderMic(state);
  }

  // Rendering ----------------------------------------------------------------

  function renderClass(state: LiveViewState, prev: LiveViewState | undefined) {
    const { phase } = state;
    // While the class is prepared there is no conversation yet: the stage
    // and Cancel. Only a waiting line that cannot be heard opens it.
    const preparing = phase === "preparing";
    const unheard = !!state.waiting && !state.waiting.spoken;
    root.classList.toggle("is-preparing", preparing);
    setHidden(side, preparing && !unheard);
    setHidden(handle, preparing && !unheard);
    setText(
      progress,
      state.replay
        ? "Recording"
        : state.points > 0
          ? `${Math.min(state.covered, state.points)} of ${state.points} points`
          : "",
    );
    renderStage(state);
    renderMarks(state);
    announceWaiting(state);
    renderTranscript(shownTurns(state));
    renderCheck(state);
    renderControls(state);

    const paused = state.replay ? false : phase === "paused";
    if (paused && !pausedBefore) pauseCount++;
    pausedBefore = paused;
    // "Press Space to resume" is for the first pause only.
    setHidden(pausedHint, pauseCount > 1);
    setHidden(pausedEl, !paused);
    root.classList.toggle("is-paused", paused);
    setHidden(
      speakingEl,
      !(
        (phase === "teaching" &&
          state.voice.available &&
          state.voice.on &&
          !state.voice.failed) ||
        // A waiting line being said aloud: the stage is not silent-looking.
        state.waiting?.spoken === true
      ),
    );
    // A waiting line says it instead of "joining" or "thinking".
    const status =
      state.replay || state.waiting ? "" : (LIVE_STATUS[phase] ?? "");
    setText(statusEl, status);
    setHidden(statusEl, status === "");
    setText(errorEl, state.error ?? "");
    syncComposer();
    growBox(composerText);
    applySide();

    // When the class starts waiting for the learner, the box they will type
    // in takes the focus, unless they are already writing somewhere.
    const writing = targetIsTextBox(document.activeElement);
    if (!writing && !state.replay) {
      if (phase === "listening" && prev?.phase !== "listening")
        composerText.focus();
      else if (
        phase === "check" &&
        prev?.phase !== "check" &&
        state.check?.kind === "short" &&
        !state.check.verdict
      )
        answerText.focus();
    }
  }

  function targetIsTextBox(el: Element | null): boolean {
    return el === composerText || el === answerText;
  }

  function render(state: LiveViewState) {
    if (destroyed) return;
    const prev = last;
    last = state;
    setText(heading, state.title);
    root.classList.toggle("is-reduced-motion", reducedMotion());
    const message = MESSAGE_PHASES.has(state.phase) || isLoading(state);
    setHidden(screen, !message);
    setHidden(main, message);
    setHidden(progress, message);
    if (message) {
      renderScreen(state);
      // What was on the class's screen is over with it.
      sending = false;
      answering = false;
      renderMarks(state);
    } else {
      if (screenKind !== undefined) {
        // The screen's buttons go with it. A browser drops the focus of a
        // hidden control to the page a moment later, after `keepFocus` has
        // looked, so it is moved to the class here.
        const held = screen.contains(document.activeElement);
        screen.replaceChildren();
        if (held) root.focus({ preventScroll: true });
      }
      screenKind = undefined;
      screenParts = undefined;
      screen.removeAttribute("data-kind");
      renderClass(state, prev);
    }
    keepFocus();
  }

  // Keys only reach the class while focus is inside it. When the focused
  // control is hidden, disabled or removed (a check's choice, the Cancel of a
  // screen that has gone), focus falls to the page: bring it back to the
  // class, unless the learner clicked away on purpose.
  let focusInside = true;
  const onFocusIn = () => {
    focusInside = true;
  };
  const onPointerOutside = (e: Event) => {
    const t = e.target as Node | null;
    if (!(t && root.contains(t))) focusInside = false;
  };
  root.addEventListener("focusin", onFocusIn);
  document.addEventListener("mousedown", onPointerOutside, true);
  function keepFocus() {
    if (!focusInside || !root.isConnected) return;
    const active = document.activeElement;
    if (active === null || active === document.body)
      root.focus({ preventScroll: true });
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = targetElement(event);
    // "Press Space to resume": an empty message box has nothing to put a
    // space into, so it resumes there too (the box often holds the focus
    // when the class pauses itself).
    if (
      (event.key === " " || event.key === "Spacebar") &&
      event.target === composerText &&
      composerText.value === "" &&
      !event.isComposing &&
      last?.phase === "paused" &&
      !last.replay
    ) {
      event.preventDefault();
      if (!event.repeat) togglePause();
      return;
    }
    const typing = !!target?.closest("textarea, input, select");
    if (event.key === "Escape") {
      // Esc in a text box belongs to the box: it never opens the app's menu
      // over a message being written.
      if (typing) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (typing || !last || MESSAGE_PHASES.has(last.phase)) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === " " || key === "Spacebar") {
      // Space on a button presses that button.
      if (target?.closest("button, a, summary")) return;
      if (playButton.disabled) return;
      event.preventDefault();
      togglePause();
    } else if (key === "h") {
      // The key that raises a hand in the scripted class.
      if (!canInterrupt(last)) return;
      event.preventDefault();
      interrupt();
    } else if (key === "m") {
      if (last.replay || last.phase === "preparing") return;
      event.preventDefault();
      callbacks.onToggleMic();
    } else if ((key === "j" || key === "l") && last.replay) {
      event.preventDefault();
      seekBy(key === "j" ? -LIVE_REPLAY_STEP_SEC : LIVE_REPLAY_STEP_SEC);
    }
  };
  root.addEventListener("keydown", onKey);
  root.focus({ preventScroll: true });

  return {
    render,
    audio,
    stageElement: () => stage,
    overlayElement: () => overlay,
    exhibitElement: (id) => items.get(id)?.el,
    checkMark: (mark) => marksOverlay().check(mark),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (voiceNoticeTimer !== undefined) clearTimeout(voiceNoticeTimer);
      voiceNoticeTimer = undefined;
      for (const t of newBadgeTimers.values()) clearTimeout(t);
      newBadgeTimers.clear();
      marksLayer?.destroy();
      stage.removeEventListener("click", onStageChange);
      stage.removeEventListener("keyup", onStageChange);
      stage.removeEventListener("animationend", onStageChange);
      stage.removeEventListener("scroll", onPanelScroll, { capture: true });
      audio.pause();
      audio.destroy?.();
      for (const item of items.values()) {
        item.mounted?.destroy();
        item.ink?.destroy();
      }
      items.clear();
      root.removeEventListener("keydown", onKey);
      root.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("mousedown", onPointerOutside, true);
      globalThis.removeEventListener?.("resize", onResize);
      container.textContent = "";
    },
  };
}
