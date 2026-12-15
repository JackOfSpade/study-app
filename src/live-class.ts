/**
 * The live class (docs/LIVE_TUTOR_PLAN.md): a tutor that teaches in real time
 * from a prepared lesson plan. This file is the controller. It prepares or
 * reopens the class, keeps one tutor session open on the relay, sends it a
 * short note each turn, queues what it writes for the voice, acts on its tags
 * at the moment the voice reaches them, and keeps the record that a replay
 * walks later.
 *
 * It keeps books and writes no teaching words: every teaching sentence the
 * learner hears is the tutor's, and what the tutor is told (a note) is
 * assembled by scripts/lib/live-tutor.mjs from the facts gathered here. The
 * one exception is the fixed waiting lines (src/live-waiting.ts), said while
 * there is nothing else to say. Like the scripted class, nothing here reads
 * or writes the learner's record.
 *
 * The states, as the view names them:
 *   preparing → connecting → thinking ⇄ teaching ⇄ listening / check
 *                               ↘ paused (by the learner, after three
 *                                 unanswered waits, or with the relay away)
 *                               ↘ failed (Retry reconnects from what was said)
 *                               ↘ replaced (opened elsewhere; nothing retries)
 *                               ↘ finished (a recording can be watched)
 */
import { applyChange } from "../scripts/lib/board-schema.mjs";
import type { BoardElement, BoardOp } from "../scripts/lib/board-schema.mjs";
import {
  exhibitDigest,
  exhibitReady,
  planBlocks,
  planForTutor,
} from "../scripts/lib/class-plan-schema.mjs";
import type {
  ClassPlan,
  PlanExhibit,
  PlanIndex,
} from "../scripts/lib/class-plan-schema.mjs";
import {
  SCRATCH_ID,
  WAIT,
  checkLeftProblem,
  droppedSentenceProblem,
  OPENER_TUTOR_MAX,
  formatNote,
  interpretTag,
  isNeutralOpener,
  markAmbiguousProblem,
  markUndrawableProblem,
  markNotFoundProblem,
  openerHandOff,
  openerInstructions,
  openerNote,
  openerWanted,
  spokenProblems,
  transcriptForRestart,
  tutorInstructions,
  unknownProblem,
} from "../scripts/lib/live-tutor.mjs";
import type {
  LiveSlideFailure,
  NoteParts,
  SlideMakingPart,
  SlideReadyPart,
  TagReading,
} from "../scripts/lib/live-tutor.mjs";
import {
  classLocation,
  defaultMic,
  failedSinceClass,
  recentVoice,
  rememberVoice,
} from "./classroom";
import type { ClassroomHost } from "./classroom";
import {
  INTAKE_LIMITS,
  learnerWords,
  liveClassResultOf,
} from "./classroom-intake";
import type { ClassResult } from "./classroom-intake";
import { MAX_WORK_ON, verdictWords } from "./classroom-finish";
import type { Mic } from "./classroom-mic";
import { createLiveListen } from "./live-listen";
import type { LiveListen } from "./live-listen";
import type { ClassroomStore } from "./classroom-store";
import { topicKey } from "./classroom-types";
import { isQuickTopicKey } from "./lesson-cards";
import { planFailureFields } from "./quick-lesson";
import type { ClassroomTopic, NoteRecord, Rating } from "./classroom-types";
import { createVoiceClient } from "./classroom-voice";
import type { VoiceClient } from "./classroom-voice";
import { download } from "./dom";
import { isRecord } from "./records";
import { failedAfterClass, liveSeriesStatus } from "./learning-flow";
import type { LiveSeriesStatus } from "./learning-flow";
import {
  LIVE_REPLACED,
  LiveError,
  abortLive,
  beatLive,
  closeLive,
  liveTurn,
  openLive,
  restartLive,
} from "./live-client";
import type { LiveEvent, LiveTurnDone, ReplyTag } from "./live-client";
import {
  addMark,
  clearMarks,
  dropExhibitMarks,
  dropMark,
  emptyMarks,
  MARKS_ON_SCREEN_MAX,
  markExhibits,
  markTargets,
} from "./live-marks";
import type { LiveMark, MarkBook } from "./live-marks";
import {
  classifyCheckPrompt,
  gateMarkId,
  marksToClear,
  readPauseMs,
} from "./live-check-gate";
import {
  covers,
  deixisLint,
  findPartRefs,
  freezeFilter,
  overlaps,
  speechFilter,
  supportLevel,
  toValMark,
  validateAtOpen,
} from "./live-check-validate";
import { verdictRequest } from "./bridge-client";
import type {
  CheckSpec,
  FreezeOp,
  SupportEvent,
  SupportLevel,
} from "./live-check-validate";
import {
  buildVerdictRequest,
  challengeRegrade,
  judgeCheck,
} from "./live-verdict";
import type {
  VerdictCall,
  VerdictRequest,
  VerdictResult,
} from "./live-verdict";
import type { Verdict, VerdictValue } from "../scripts/lib/verdict-schema.mjs";
import {
  NOTE_BYTES_MAX,
  PARTS_NOTE_BYTES,
  partNames,
  partsListing,
} from "./live-parts";
import { LiveSlideError, makeSlide } from "./live-exhibit";
import type { LiveSlideCode, MakeSlideInput } from "./live-exhibit";
import { createLivePlayer } from "./live-player";
import type { LivePlayer, LivePlayerState } from "./live-player";
import {
  LIVE_PREPARE_CANCELLED,
  LivePrepareError,
  prepareLiveClass,
  previousOfPlan,
  storedPlan,
} from "./live-prepare";
import type {
  LivePrepareHost,
  PrepareStep,
  PreviousLiveClass,
} from "./live-prepare";
import { prepSteps } from "./classroom-progress";
import {
  MAX_LECTURES,
  isLastLecture,
  lectureKey,
  lectureOfKey,
  seriesPayloadOf,
  seriesState,
} from "./live-series";
import type { SeriesPayload } from "./live-series";
import { pretraceGlyphs } from "./hand/trace-glyphs";
import { LIVE_LIMITS, livePictureIds, usableLiveClass } from "./live-types";
import type {
  LiveCheckResult,
  LiveClassPatch,
  LiveClassRecord,
  LiveLogEntry,
  LiveMadeSlide,
  LiveSlideState,
} from "./live-types";
import {
  LIVE_CHECK_IN_LINES,
  LIVE_CHECK_IN_MS,
  LIVE_PREPARING_LINES,
  LIVE_RESTART_LINE,
  pickLine,
} from "./live-waiting";
import { mountLiveView } from "./live-view";
import type {
  LiveView,
  LiveViewCallbacks,
  LiveViewCheck,
  LiveViewExhibit,
  LiveViewOptions,
  LiveViewPhase,
  LiveViewState,
  LiveViewTurn,
  LiveWorkItem,
} from "./live-view";

// ---------------------------------------------------------------------------
// What the class is given
// ---------------------------------------------------------------------------

/** Whether a topic whose stored lecture rows (`ClassroomStore.loadLectures`)
 * are these opens in the live class rather than the scripted one: any
 * finished lecture opens there (its recording, or the next class), and,
 * when a live class can go on (`goesOn`: the relay writes them and the topic
 * was not given to slides), so does a class ready or being prepared, or a
 * later lecture still to be written. */
export function opensAsLive(
  rows: readonly LiveClassRecord[],
  goesOn: boolean,
): boolean {
  if (rows.some((row) => usableLiveClass(row)?.state === "finished"))
    return true;
  if (!goesOn) return false;
  const newest = usableLiveClass(rows[rows.length - 1]);
  return (
    rows.length > 1 ||
    (!!newest?.plan &&
      (newest.state === "ready" || newest.state === "preparing"))
  );
}

/** The topic's live class as the path's next-step decision reads it
 * (`latestClass`): undefined when it has none. */
export function liveClassStatus(
  key: string,
  rows: readonly LiveClassRecord[],
): LiveSeriesStatus | undefined {
  return rows.length ? liveSeriesStatus(seriesState(key, rows)) : undefined;
}

/** The relay calls of a class (src/live-client.ts); a test hands in its own. */
export interface LiveClient {
  open: typeof openLive;
  turn: typeof liveTurn;
  abort: typeof abortLive;
  restart: typeof restartLive;
  close: typeof closeLive;
  beat: typeof beatLive;
}

const DEFAULT_CLIENT: LiveClient = {
  open: openLive,
  turn: liveTurn,
  abort: abortLive,
  restart: restartLive,
  close: closeLive,
  beat: beatLive,
};

export interface LiveClassHost extends Pick<
  ClassroomHost,
  | "container"
  | "request"
  | "curriculum"
  | "voiceChoice"
  | "picture"
  | "mic"
  | "reducedMotion"
  | "log"
  | "onClose"
  | "takeQuestion"
  | "attemptRecord"
  | "learnerStyle"
  | "pathTopics"
  | "onDetours"
> {
  store: LivePrepareHost["store"] &
    Pick<ClassroomStore, "appendLiveLog" | "loadPictures" | "loadLectures">;
  /** A lecture ended: `last` is false when more lectures of its topic
   * follow (the topic is taught only once its last lecture is finished). */
  onFinished?(
    topic: ClassroomTopic,
    lecture?: { n: number; last: boolean },
  ): void;
  /** The learner's note on the topic, and the reading of a finished class. */
  intake: {
    note(key: string): NoteRecord | undefined;
    afterClass(topic: ClassroomTopic, result: ClassResult): Promise<unknown>;
  };
  voice?: Pick<VoiceClient, "status" | "draw" | "speak" | "transcribe">;
  /** Whether a new class can be written right now (Claude connected and a
   * relay that plans classes). Absent means yes. When it cannot, a finished
   * class still opens as its recording instead of failing to be rewritten. */
  canPrepare?: () => boolean;
  /** Opens the topic's slide class in this class's place. With it, a class
   * that could not be prepared or joined offers "Use the slide class
   * instead", and a path's re-teach that cannot be written goes there. */
  slideClass?: (
    topic: ClassroomTopic,
    ask: { rating?: Rating; failedAt?: number },
  ) => void;
  /** Whether the relay makes slides during a class (it lists
   * `class-exhibit`). Absent means it does not: the tutor is told so. */
  slides?: () => boolean;
  /** Classes opened in other windows of this browser: `onOpened` is called
   * when one opens a tutor session, and `announce` tells them of ours.
   * The relay keeps one class, and gives a session a newer class closed and
   * one it simply lost the same answer; this is how the two are told apart. */
  otherClasses?: (onOpened: () => void) => {
    announce(): void;
    stop(): void;
  };
  // Everything below has a working default; tests hand in stand-ins.
  client?: LiveClient;
  mountView?: (
    container: HTMLElement,
    callbacks: LiveViewCallbacks,
    options?: LiveViewOptions,
  ) => LiveView;
  createPlayer?: typeof createLivePlayer<ReplyTag>;
  /** Builds the class's streaming listener (src/live-listen.ts). */
  listen?: typeof createLiveListen;
  prepare?: typeof prepareLiveClass;
  makeSlide?: typeof makeSlide;
  /** The verdict judge's call (`check-verdict`, src/live-verdict.ts): sends
   * the request, resolves to the raw reply. Absent, an authored check is
   * judged through `request`, and a legacy check is not judged at all: the
   * tutor's own verdict stands. */
  judge?: VerdictCall;
  /** Milliseconds. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
  newId?: () => string;
  /** Calls `fn` when the page is going away; returns how to stop. */
  onPageHide?: (fn: () => void) => () => void;
  /** Calls `fn` when the page is hidden or shown again; returns how to stop. */
  onVisibility?: (fn: (hidden: boolean) => void) => () => void;
  objectUrl?: { create(blob: Blob): string; revoke(url: string): void };
}

export interface LiveOpenOptions {
  /** A new one-off lesson: what the learner asked for and what they know.
   * Written with the first class; later classes read it from that one. */
  quick?: { request: string; known: string };
  /** The learner's own rating; sent only when the topic has no profile. */
  rating?: Rating;
  /** When the learning path last saw the learner fail the topic, given only
   * when the path itself sends them here to be taught again. */
  failedAt?: number;
  /** A new class was asked for: whatever is stored is replaced. */
  fresh?: boolean;
  /** The learner asked for a new class ("Regenerate class" on a stored slide
   * class): it is prepared behind the loading screen, with no waiting line.
   * Absent for an automatic re-teach, which also arrives with `fresh`. */
  regenerate?: boolean;
  /** The class a new one replaces, when it is not a stored live class. */
  previous?: PreviousLiveClass;
  /** Opens this lecture of the topic as it is stored (its recording, or the
   * class where it was) instead of the lecture the learner is on; nothing
   * new is written. Ignored when the topic has no such lecture. */
  lecture?: number;
  /** Cancel on the preparing screen with no live class to go back to: the
   * caller puts back what was there (a stored slide class). Absent, the
   * class closes. */
  onCancelled?: () => void;
}

/** What a bug report says about the open live class: ids, counts, states and
 * codes. The conversation rides along so the report can offer it behind its
 * own checkbox; nothing else here is text anyone said. */
export interface LiveClassReport {
  topic: string;
  name: string;
  depth: number;
  /** Marks the report as a live class's. */
  live: true;
  /** Whether the class is a one-off lesson. */
  quick: boolean;
  /** The screen the learner is on (the view's phase). */
  stage: LiveViewPhase;
  replay: boolean;
  /** Why the class is paused, when it is. */
  paused?: "learner" | "silence" | "relay";
  sentencesQueued: number;
  turnInFlight: boolean;
  turns: number;
  restarts: number;
  lastErrorCode?: string;
  /** Milliseconds since the tutor session was opened; absent with none. */
  sessionAgeMs?: number;
  elapsedMs: number;
  covered: number;
  points: number;
  checksAnswered: number;
  checks: number;
  exhibitsShown: number;
  logEntries: number;
  /** Marks on screen. */
  marks?: number;
  /** The scratch board is up. */
  scratch?: boolean;
  /** How the learner's speech is turned into words. */
  listening?: "streamed" | "batch" | "off";
  /** The opener's session is open and has not failed. */
  opener?: boolean;
  voice: boolean;
  micMuted: boolean;
  history: { role: string; text: string }[];
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** The relay closes a session it has not heard from for 90 s. */
export const LIVE_BEAT_MS = 25_000;
/** Longer than this with nothing happening is never left on screen as if the
 * class were going on (the relay itself gives a silent turn up after 20 s). */
export const LIVE_STALL_MS = 25_000;
/** Past this without a word to the relay, a missing session is this page's
 * own (the computer slept), not a class opened somewhere else. */
const RELAY_IDLE_MS = 85_000;
/** The next stretch is asked for once fewer sentences than this wait behind
 * the one being said. */
export const LIVE_PREFETCH_BELOW = 2;
/** Stretches in a row the tutor may carry on for with no word from the
 * learner before the class stops and waits. */
export const LIVE_CARRY_ON_MAX = 12;
/** Replies in a row that end with neither a wait, a carry-on nor the end,
 * with nothing from the learner and no point covered, before a wait. */
export const LIVE_NO_ENDING_MAX = 3;
/** Waits in a row the learner may leave unanswered before the class pauses. */
export const LIVE_SILENCES_MAX = 3;
/** Sounds in a row that stopped the tutor and were not words, before the
 * class stops and waits instead of asking the tutor to pick up again. */
export const LIVE_NOISE_MAX = 3;
/** A turn the relay refused as busy is sent again after this long, at most
 * LIVE_BUSY_RETRIES times: the session is fine, only not free yet. */
export const LIVE_BUSY_RETRY_MS = 700;
export const LIVE_BUSY_RETRIES = 2;
/** Recognising one utterance never takes longer than this (the voice
 * client gives up at 60 s): past it the class stops waiting for the words. */
const TRANSCRIBE_MAX_MS = 65_000;
/** The opener's acknowledgement is spoken only if it is in hand this soon
 * after the learner's line ended: later, the tutor's own words are close
 * behind and a stalling "Hmm" would only slow them down. */
export const OPENER_MAX_MS = 1200;
/** Wait before the opener is asked again after the relay said busy. */
export const OPENER_BUSY_RETRY_MS = 150;
/** A class paused by silence lets go of the recogniser's socket after this
 * long; the microphone stays on, and speech opens the listener again. */
export const LISTEN_SILENCE_CLOSE_MS = 120_000;
/** Looked at again after this long when someone was speaking at that moment. */
const LISTEN_SILENCE_RETRY_MS = 5_000;
/** A session lost twice within this long, with this page talking to the
 * relay all along, was taken by a class the page cannot see (a relay that
 * answers LIVE_NO_SESSION for a session a newer class closed; the current
 * relay says LIVE_REPLACED, which needs no guess). */
const RECLAIM_AGAIN_MS = 120_000;
/** Sentences between two saves of the record. */
const CHECKPOINT_EVERY = 4;
/** How long the class waits after "Stop" for the learner to say why. */
const STOP_WAIT_S = 45;
const UI_TICK_MS = 500;
/** How long a replay rests on a line the learner said. */
export const LIVE_REPLAY_DWELL_MS = 900;
/** A recording dwells this long on the card of a slide being made, in place
 * of the real wait. */
export const LIVE_SLIDE_REPLAY_DWELL_MS = 1500;
/** How long the card of a slide that could not be made stays up. */
export const LIVE_SLIDE_FAILED_MS = 4000;
/** What the tutor is told of a slide that could not be made, by why. A
 * slide that would give away a check still ahead (`CHECK`) is told as
 * "check"; a photo slide with no usable photo (`NO_PHOTO`) as "no-photo", so
 * the tutor describes the thing or draws it instead; one that failed for any
 * other reason as "refused". */
const SLIDE_WHY: Record<LiveSlideCode, LiveSlideFailure> = {
  STALLED: "stalled",
  REFUSED: "refused",
  STOPPED: "stopped",
  FAILED: "refused",
  CHECK: "check",
  NO_PHOTO: "no-photo",
};
/** A slide asked for and not ended yet: what it asks, what stops it, the
 * class clock and the wall clock when it was asked for, and the wall clock
 * when it began being made (absent while it waits its turn). */
interface SlideJob {
  id: string;
  ask: string;
  because: string;
  point: string;
  abort: AbortController;
  since: number;
  askedAt: number;
  startedAt?: number;
  /** The class run it belongs to (`seq` when asked). */
  seq: number;
  /** Asked while an earlier slide was still on its way. */
  queued?: boolean;
}

/** What the next note says of slides, each told once. */
interface SlideNews {
  ready: string[];
  failed: { id: string; why: LiveSlideFailure }[];
  /** Made slides the learner put away ("Put away"). */
  gone: string[];
}
const freshNews = (): SlideNews => ({ ready: [], failed: [], gone: [] });

/** A learner who typed this recently is not interrupted by a slide's news. */
const SLIDE_TYPING_QUIET_MS = 3000;

/** Shown when the class has paused itself after three unanswered waits. */
export const LIVE_PAUSED_SILENT = "Paused — say or type anything to continue";
/** Whether the class draws (marks and the scratch board). The tutor is told
 * the parts of what appears only then, since parts are for pointing at. */
const DRAWING = true;
/** The label of a plan point the class never reached. */
export const LIVE_NOT_COVERED = "Not covered";
/** Said on screen, once, when a sound ended and no words were in it. */
export const LIVE_NO_WORDS = "Didn't catch that.";
/** A later class could not be written because the earlier ones of its topic
 * could not be read. */
export const LIVE_EARLIER_UNREAD =
  "Your earlier classes on this topic could not be read, so the next one could not be written. Try again.";
/** The topic's classes could not be read when it was opened: nothing was
 * written, and nothing is until they can be. */
export const LIVE_CLASSES_UNREAD =
  "Your classes on this topic could not be read just now. Nothing was changed. Try again.";
/** How long "Continue to class N" waits for what the finished class showed
 * to reach the learner's profile before the next class is written anyway. */
export const LIVE_PROFILE_WAIT_MS = 20_000;
/** The reads of a topic's classes disagreed (src/live-class.ts, open). */
const LECTURES_DISAGREE = "LIVE_LECTURES_DISAGREE";

/** A short code for a failed store read, for the diagnostics log: the
 * error's name (a DOMException's is a code), never its message. */
function readCode(error: unknown): string {
  if (error instanceof Error && error.message === LECTURES_DISAGREE)
    return LECTURES_DISAGREE;
  return error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name)
    ? error.name
    : "unknown";
}
/** How long it stays. */
export const LIVE_HINT_MS = 3000;
/** The channel on which this browser's windows tell each other of a class. */
const OTHER_CLASSES_CHANNEL = "study-live-class";

/** The default `otherClasses`: a BroadcastChannel, where there is one. */
function broadcastClasses(onOpened: () => void) {
  if (typeof BroadcastChannel === "undefined")
    return { announce() {}, stop() {} };
  const channel = new BroadcastChannel(OTHER_CLASSES_CHANNEL);
  channel.onmessage = () => onOpened();
  return {
    announce: () => channel.postMessage("opened"),
    stop: () => channel.close(),
  };
}

/**
 * What the finished screen lists under "Work on first", from the class as it
 * went: checks answered wrong, then points never covered, then checks
 * answered partly right (a skipped check is not here), each in plan order,
 * at most as many as the scripted class's screen lists.
 */
export function liveWorkOnFirst(
  plan: ClassPlan | undefined,
  covered: readonly string[],
  checks: Readonly<Record<string, { verdict: string }>>,
): LiveWorkItem[] {
  if (!plan) return [];
  const asked = (verdict: "wrong" | "partly"): LiveWorkItem[] =>
    plan.points.flatMap((point) => {
      const check = point.check
        ? plan.checks.find((c) => c.id === point.check)
        : undefined;
      return check && checks[check.id]?.verdict === verdict
        ? [
            {
              title: point.goal,
              detail: check.prompt,
              label: verdictWords(verdict === "wrong" ? "not-yet" : "partly"),
            },
          ]
        : [];
    });
  const wrong = asked("wrong");
  const partly = asked("partly");
  // A point already listed for its check is not listed again.
  const listed = new Set([...wrong, ...partly].map((item) => item.title));
  const missed: LiveWorkItem[] = plan.points
    .filter((point) => !covered.includes(point.id) && !listed.has(point.goal))
    .map((point) => ({ title: point.goal, label: LIVE_NOT_COVERED }));
  return [...wrong, ...missed, ...partly].slice(0, MAX_WORK_ON);
}

const ASKS =
  /^(what|why|how|when|where|which|who|whose|can|could|does|do|did|is|are|was|were|should|would|will|isn't|doesn't|aren't)\b/i;

/**
 * The learner's lines that a class result hands on as their questions, at
 * most `max`, in the order they were said. Lines that ask something come
 * first in the choosing; what room is left goes to the longest other lines
 * of four words or more ("I never got why the copy is shallow"). Short
 * replies to the tutor ("yes", "four") are not questions and are left out.
 */
export function learnerQuestions(
  lines: readonly string[],
  max: number = INTAKE_LIMITS.questions,
): string[] {
  const said = lines.map((line) => line.trim()).filter(Boolean);
  const asks = (line: string) => line.endsWith("?") || ASKS.test(line);
  const chosen = new Set<number>();
  // The latest questions: an early one has usually been answered since.
  for (let i = said.length - 1; i >= 0 && chosen.size < max; i--)
    if (asks(said[i])) chosen.add(i);
  const rest = said
    .map((line, i) => ({ i, words: line.split(/\s+/).length }))
    .filter(({ i, words }) => !chosen.has(i) && words >= 4)
    .sort((a, b) => b.words - a.words || b.i - a.i);
  for (const { i } of rest) {
    if (chosen.size >= max) break;
    chosen.add(i);
  }
  return said.filter((_line, i) => chosen.has(i));
}

const RATE_KEY = "study:live-rate";
const VOICE_OFF_KEY = "study:live-voice-off";
/** The scripted class's own choice: muting the mic is one decision. */
const MIC_MUTED_KEY = "study:classroom-mic-muted";

function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function store(key: string, value: string | null) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    // Private browsing: the choice lasts for this class only.
  }
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return error instanceof Error && typeof code === "string"
    ? code
    : "LIVE_FAILED";
};

const FLOW_TAGS: ReadonlySet<string> = new Set([
  "wait",
  "continue",
  "end-class",
]);
/** The tags that decide what is drawn: a class picked up again reads the
 * marks and the scratch board back from these. */
const DRAWING_TAGS: ReadonlySet<string> = new Set([
  "show",
  "hide",
  "mark",
  "board",
]);

/** What names the scratch board on the stage: labels of the screen, not
 * words of the tutor's. */
export const LIVE_SCRATCH_TITLE = "Scratch board";
export const LIVE_SCRATCH_ALT =
  "What your tutor has drawn on the scratch board.";

/** The scratch board: every operation drawn on it so far, the elements they
 * leave, and the block the stage draws (one object per change, so the stage
 * redraws it only when it changes). */
interface Scratch {
  ops: BoardOp[];
  elements: BoardElement[];
  block: LiveViewExhibit["block"];
  /** Rebuilt from the log (a class picked up again, a recording moved to a
   * place): shown as it stands, not drawn in. */
  settled?: boolean;
  /** Milliseconds of speech the latest change has to be drawn in. */
  withinMs?: number;
}

/** GUESS: how fast the tutor's voice speaks, in characters per second, to
 * tell how long the words that go with a drawing last. */
const SPEECH_CHARS_PER_SECOND = 15;

/** What was heard of a logged tutor line. */
const heardOf = (entry: Pick<LiveLogEntry, "text" | "cut">) =>
  entry.cut === undefined ? entry.text : entry.text.slice(0, entry.cut);

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

/** What the class has done so far: what is on screen, what was taught and
 * how the checks went. A replay keeps a set of its own. */
interface Books {
  shown: string[];
  covered: string[];
  checks: Record<string, LiveCheckResult>;
  /** The check waiting for a verdict. */
  openCheck: string | null;
  /** The learner has said or sent something since that check was opened. */
  answered: boolean;
  /** The check panel on screen. */
  panel: LiveViewCheck | undefined;
  transcript: LiveViewTurn[];
  /** The tutor's marks that are up. Replaced, never changed in place. */
  marks: MarkBook;
  /** The scratch board, once the tutor has drawn on it. Replaced likewise. */
  scratch: Scratch | undefined;
  /** The slides being made, in the order they were asked for: each one's
   * id, what it was asked to show, the class clock when it was asked for
   * and, while an earlier one is still being made, `queued`. Only the first
   * is ever being made; the rest wait their turn. Replaced, never changed in
   * place. */
  making: Making[];
  /** The slides that are made and that the tutor has not put up yet: each
   * one's card says so until it does (or it is taken away). Replaced, never
   * changed in place. */
  pending: { id: string }[];
}

interface Making {
  id: string;
  about: string;
  since: number;
  queued?: boolean;
}

const emptyBooks = (): Books => ({
  shown: [],
  covered: [],
  checks: {},
  openCheck: null,
  answered: false,
  panel: undefined,
  transcript: [],
  marks: emptyMarks(),
  scratch: undefined,
  making: [],
  pending: [],
});

/** One request to the tutor. */
interface Turn {
  id: number;
  note: string;
  abort: AbortController;
  /** Sent a second time after the session was restarted. */
  retried: boolean;
  /** Times the relay refused it as busy and it was sent again. */
  busyTries: number;
  sentAt: number;
  enqueued: number;
  /** The reply carries a carry-on tag: the next stretch may be asked for
   * before this one has been said. */
  sawContinue: boolean;
  firstAudio: boolean;
}

/** A sentence handed to the speech queue. */
interface Sentence {
  turn: number;
  text: string;
  /** Its tags, and the ones the voice has reached. */
  tags: readonly ReplyTag[];
  fired: Set<ReplyTag>;
  /** The voice was stopped before it: what is left of it never happens. */
  abandoned?: boolean;
  /** A brief acknowledgement written by the opener, not the tutor. */
  opener?: boolean;
  /** A waiting line (src/live-waiting.ts): said and captioned, and nothing
   * more. It is not teaching, not logged and not part of what was heard. */
  filler?: boolean;
  /** Its line in the record, once the voice has started on it. */
  entry?: LiveLogEntry;
  /** A replay: the log entry it speaks. */
  replayAt?: number;
}

/** One request to the opener, made when a learner line ended. */
interface OpenerAsk {
  /** The tutor turn asked for at the same moment. */
  turn: number;
  askedAt: number;
  abort: AbortController;
  /** Its sentence came (and was spoken or dropped). */
  arrived: boolean;
  /** Its turn has ended on the relay. */
  finished: boolean;
  /** Asked again once after the relay said the session was busy. */
  retried: boolean;
}

interface Replay {
  entries: LiveLogEntry[];
  /** The next entry to play. */
  at: number;
  playing: boolean;
  position: number;
  length: number;
  dwell?: number;
}

export function createLiveClass(host: LiveClassHost) {
  const client = host.client ?? DEFAULT_CLIENT;
  const now = host.now ?? (() => Date.now());
  const setTimer =
    host.setTimer ??
    ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
  const clearTimer =
    host.clearTimer ??
    ((id) =>
      globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  const newId = host.newId ?? (() => crypto.randomUUID());
  const objectUrl = host.objectUrl ?? {
    create: (blob: Blob) => URL.createObjectURL(blob),
    revoke: (url: string) => URL.revokeObjectURL(url),
  };
  const onPageHide =
    host.onPageHide ??
    ((fn) => {
      if (typeof window === "undefined") return () => {};
      window.addEventListener("pagehide", fn);
      return () => window.removeEventListener("pagehide", fn);
    });
  const onVisibility =
    host.onVisibility ??
    ((fn) => {
      if (typeof document === "undefined") return () => {};
      const run = () => fn(document.visibilityState === "hidden");
      document.addEventListener("visibilitychange", run);
      return () => document.removeEventListener("visibilitychange", run);
    });

  // The class that is open -------------------------------------------------
  let topic: ClassroomTopic | undefined;
  let rating: Rating | undefined;
  /** Bumped whenever the screen is given to something else, so a late answer
   * to an earlier request is dropped. */
  let seq = 0;
  let record: LiveClassRecord | undefined;
  let plan: ClassPlan | undefined;
  let index: PlanIndex | undefined;
  let readyExhibits = new Set<string>();
  let pictureUrls = new Map<string, string>();
  /** The slides made during the class, by id (`LiveClassRecord.made`). */
  let made = new Map<string, LiveMadeSlide>();
  /** Each made slide as an exhibit, made once per slide, so its part names
   * are worked out once (`partsOf`). */
  const madeExhibits = new Map<string, PlanExhibit>();

  // The screen -------------------------------------------------------------
  let view: LiveView | undefined;
  let phase: LiveViewPhase = "preparing";
  let errorText: string | undefined;
  let uiTimer: number | undefined;
  /** What Retry does on the failed screen. */
  let retry: (() => void) | undefined;
  let rate = Number(stored(RATE_KEY)) || 1;
  let voiceOn = stored(VOICE_OFF_KEY) !== "1";
  let voiceAvailable = false;
  let ownedVoice: VoiceClient | undefined;
  let classVoiceId: string | undefined;
  /** The voice the player speaks with; absent for a silent one. */
  let playerVoice: string | undefined;
  /** A clip could not be had or played, and nothing has sounded since. */
  let voiceFailed = false;
  /** The player's failure count as last seen, and the sentence it was on
   * when it rose: a later one that sounds means the voice is back. */
  let voiceFailures = 0;
  let voiceFailedAt = -1;
  let voiceFailureLogged = false;
  let voiceErrorCode: string | undefined;

  // Waiting --------------------------------------------------------------------
  /** The preparation under way is a regeneration: it shows the loading
   * screen (progress lines, no waiting line). */
  let regenerating = false;
  /** That regeneration replaces a class Cancel goes back to. */
  let keepsClass = false;
  let planLines: string[] = [];
  let stepLine: string | undefined;
  let prepStarted = 0;
  /** The waiting line in hand. */
  let waitLine: string | undefined;
  /** The preparation the waiting lines cover: the voice drawn for it (and
   * for the class it writes), and whether there is a player to say them. */
  let waitRun:
    | {
        seq: number;
        drawn: Promise<{ voiceId: string } | undefined>;
        abort: AbortController;
        ready: boolean;
      }
    | undefined;
  let checkInTimer: number | undefined;
  /** What a preparation's waiting lines said, told to the tutor in each note
   * until it has answered one. */
  let waited: string[] = [];
  /** The seed of the class's drawing hand: kept on the record, so a mark is
   * drawn the same way when the class is watched again. */
  let handSeed: string | undefined;
  /** Each exhibit's part names, worked out once. */
  const partsOf = new WeakMap<PlanExhibit, Set<string>>();

  // The microphone -----------------------------------------------------------
  let mic: Mic | undefined;
  let micMuted = stored(MIC_MUTED_KEY) === "1";
  let micState: "off" | "starting" | "listening" | "unavailable" = "off";
  let micEpoch = 0;
  let hearing = false;
  /** Utterances being turned into words, of this class's own listening. */
  let transcribing = 0;
  const transcribeTimers = new Set<number>();
  /** The class's streaming listener; absent with no voice client to
   * recognise speech. */
  let listen: LiveListen | undefined;
  /** The words heard so far of the utterance being spoken; shown as one
   * quiet line until the final text, a cancel, a mute or the tutor's voice
   * clears it. */
  let partial = "";
  /** "Didn't catch that." while it is up: an utterance that ended with no
   * words in it. Cleared by its timer, by the next speech and by the tutor's
   * voice. */
  let hint = "";
  let hintTimer: number | undefined;
  /** Utterances ended and waiting for their final, oldest first (finals come
   * in the order spoken), each with the "lost" timer that guards it. */
  const awaitingFinal: { epoch: number; lost: number }[] = [];
  /** Bumped whenever listening starts over, so a recognition that comes
   * back late never counts against a class it does not belong to. */
  let listenEpoch = 0;
  /** Listening was to start over while the learner was speaking: it does so
   * when that utterance has ended. */
  let restartPending = false;
  /** Closes the listener (not the mic) after a long silence pause. */
  let silenceTimer: number | undefined;
  /** Cancel was pressed before the preparation had begun. */
  let cancelAsked = false;
  let stopVisibility: (() => void) | undefined;
  let stopPageHide: (() => void) | undefined;

  // The tutor session --------------------------------------------------------
  let session: { id: string; openedAt: number; dead: boolean } | undefined;
  let lastContact = 0;
  let connAbort: AbortController | undefined;
  let prepAbort: AbortController | undefined;
  /** The preparation in flight, settled once it has put the store right. */
  let prepRun: Promise<void> = Promise.resolve();
  /** How the open class was asked for. */
  let asked: LiveOpenOptions = {};
  /** The open one-off lesson's request and what the learner knows, from the
   * open options or its first stored class; absent on a curriculum class. */
  let quickAsk: { request: string; known: string } | undefined;
  /** Whether the open class is a one-off lesson: it joins no curriculum. */
  const isQuick = () => !!topic && isQuickTopicKey(topicKey(topic));
  /** The topic and kind every lifecycle event carries. */
  const whoIs = () => ({
    topic: topic ? topicKey(topic) : undefined,
    quick: isQuick(),
  });
  /** The lecture of the topic that is open (src/live-series.ts): its row is
   * `lectureKey(topicKey, lecture)`. */
  let lecture = 1;
  /** The titles of the topic's lectures before the open one, oldest first. */
  let earlierTitles: string[] = [];
  /** An earlier lecture opened as its recording (`LiveOpenOptions.lecture`),
   * not the one the learner is on: it offers no next step. */
  let earlierLecture = false;
  /** Settles once the lecture that just ended is stored as finished. */
  let finishSaved: Promise<unknown> = Promise.resolve();
  /** Per topic key: settles once the profile update from the topic's lecture
   * that just ended is done (or failed), so the next lecture is written from
   * the updated profile. Outlives `release()`: closing the class and opening
   * the topic again still waits for it. An entry goes once it settles. */
  const profileRefreshes = new Map<string, Promise<unknown>>();
  /** "Continue to class N" was pressed and the next class is being opened. */
  let goingOn = false;
  /** The topic's classes could not be read on opening: nothing may be
   * written for it (no new class, no slide class) until a retry reads them. */
  let unread = false;
  /** The lecture before the open one was its topic's last: the open one was
   * written after a failed test, to teach the stuck points again. */
  let afterLast = false;
  /** A lecture written in this page after a failed test (`open`). */
  let reteachLecture: number | undefined;
  let regenerate: HTMLButtonElement | undefined;
  let restartButton: HTMLButtonElement | undefined;
  /** "Restart lesson" is under way. */
  let lessonRestarting = false;
  /** The session is being started again: no turn may be sent meanwhile. */
  let restarting = false;
  /** The newest turn asked for during that restart. */
  let pendingTurn: Turn | undefined;
  let others: { announce(): void; stop(): void } | undefined;
  /** When another window of this browser last opened a class. */
  let otherClassAt: number | undefined;
  /** When this page last took back a session the relay had lost. */
  let reclaimedAt: number | undefined;
  let beatTimer: number | undefined;
  let stallTimer: number | undefined;
  // The opener: a second warm session that writes one neutral
  // acknowledgement while the tutor's real reply is on its way. Nothing about
  // it can fail the class: a failure only means "no opener" from then on.
  let opener: { id: string; dead: boolean } | undefined;
  let openerOpening: AbortController | undefined;
  /** The opener failed: it is not asked again until the next class. */
  let openerOff = false;
  let openerAsk: OpenerAsk | undefined;
  /** What the opener said aloud; the next note to the tutor reports it. */
  let openerSaid = "";
  /** Opener lines whose heard part has already been taken for the next note. */
  const openerNoted = new WeakSet<LiveLogEntry>();
  let turnSeq = 0;
  /** The turn whose reply is arriving. */
  let gen: Turn | undefined;
  /** The newest turn asked for; only its ending decides what comes next. */
  let lastTurn = 0;
  const turns = new Map<number, Turn>();
  let restarts = 0;
  let lastError: string | undefined;

  // Speech -----------------------------------------------------------------
  let player: LivePlayer<ReplyTag> | undefined;
  const sentences = new Map<number, Sentence>();
  /** The sentence being handed to the queue: one with nothing to say is
   * reached inside `enqueue`, before its number is known. */
  let enqueuing: Sentence | undefined;
  let speaking: (Sentence & { index: number; before: number }) | undefined;
  /** How the reply being said hands back, once the voice got to its tag. */
  let ending:
    | {
        turn: number;
        kind: "wait" | "continue" | "end";
        seconds: number;
        /** `<wait for="y1"/>`: the wait ends when the slide does. */
        slide?: string;
      }
    | undefined;
  /** The turn whose carry-on may be asked for early. */
  let prefetch: number | undefined;
  let waiting:
    | {
        timer: number | undefined;
        seconds: number;
        /** When the wait runs out, and the latest typing may push that to. */
        until: number;
        cap: number;
        /** Waiting for this slide to be made, not for the learner: it is
         * not a silence. */
        slide?: string;
        /** The "Stop / let me ask" wait: the only learner wait that ends
         * in a silence note. Every other tutor wait lasts as long as the
         * learner needs. */
        stop?: boolean;
      }
    | undefined;
  /** A wait that speech (perhaps only a noise) put aside. */
  let waitAside: number | undefined;
  /** Whether the put-aside wait was the "Stop / let me ask" one. */
  let waitAsideStop = false;
  /** The slide that wait was for, if it was for one. */
  let waitAsideSlide: string | undefined;
  let paused: "learner" | "silence" | "relay" | undefined;
  /** The note to send again once the relay is back. */
  let resend: Turn | undefined;

  // Books ------------------------------------------------------------------
  let books = emptyBooks();
  let log: LiveLogEntry[] = [];
  let unsaved: LiveLogEntry[] = [];
  let dirty = false;
  let sinceCheckpoint = 0;
  let saving: Promise<void> = Promise.resolve();
  let answers: Record<string, string> = {};
  let questions: string[] = [];
  let problems: string[] = [];
  let newlyShown: string[] = [];
  // Check gates (memory only, re-derivable): the reply an exhibit was first
  // shown / first marked in, when it first rendered, and the holds logged.
  const shownIn = new Map<string, number>();
  const markedIn = new Map<string, number>();
  const renderedAt = new Map<string, number>();
  const heldLogged = new Set<string>();
  /** E4: the voice is held at a check tag until its exhibit has been read. */
  let readHold:
    | {
        id: string;
        tag: ReplyTag;
        at: number;
        timer: number;
        since: number;
        requiredMs: number;
        elapsedMs: number;
        remainMs: number;
      }
    | undefined;
  /** A check was held in the reply being said: set by `applyReading`. */
  let heldNow: { exhibit: string; reason: string } | undefined;
  /** Turns whose words after a held check were dropped. */
  const cutTurns = new Set<number>();
  /** Turns in which a check was held. */
  const heldTurns = new Set<number>();
  /** The tutor was asked again (in place of its held check) and has not yet
   * answered without a hold: no second re-ask. */
  let heldRun = false;
  /** The cut stretch is to be re-asked at its end. */
  let reAskNow = false;
  /** The cut stretch ended without a re-ask (second hold): listen. */
  let heldEnd = false;
  /** Exhibits whose parts an early note already listed, before the voice
   * reached the tag that shows them. */
  const toldEarly = new Set<string>();
  /** The tutor's session was started again from what was said aloud: it
   * has the plan and the spoken words, and has never seen a parts list, the
   * scratch board's elements or the names it gave its marks. The next note
   * that goes out tells it all three again (`retold`). */
  let retell = false;
  /** Sounds in a row that stopped the tutor and were not words. */
  let noises = 0;
  /** What the next note says about a reply that was cut short. */
  let held: Pick<NoteParts, "interrupted" | "notSpoken"> = {};
  let silences = 0;
  let carryOns = 0;
  let noEndings = 0;
  /** A live board was refused (not for an open check) and the tutor has not
   * been told yet. */
  let boardRefused = false;
  /** The tutor was already sent one automatic redraw note since a board was
   * last accepted or the learner last spoke. */
  let boardRedrawn = false;
  let clockBase = 0;
  let clockFrom: number | undefined;
  /** The clock has run since it was last saved. */
  let clockUnsaved = false;
  let replay: Replay | undefined;

  // Slides made during the class ---------------------------------------------
  /** The relay makes them: decided when the tutor's session opens, so the
   * brief and the tag checks agree. */
  let slidesOn = false;
  /** The slides asked for and not ended yet, in the order they were asked
   * for: the first is being made (once `startedAt` is set), the rest wait
   * their turn. `books.making` is what is shown. There is no limit on how
   * many a class asks for. */
  let slideJobs: SlideJob[] = [];
  /** Ids asked for in this class: never asked again. */
  let slideUsed = new Set<string>();
  /** Slides told to the tutor as ready but held back by an open check: told
   * again, once, when the check is closed. */
  const slideBlocked = new Set<string>();
  /** `turn:id` for each slide asked in a turn, or being made when the turn's
   * note went out: a `<wait for>` in that turn naming it may find it ended. */
  const slideTurns = new Set<string>();
  /** The point each slide was asked for (the tag's `for`, or the point in
   * progress), and when each made slide on screen was put up. */
  const slidePoints = new Map<string, string>();
  const slideUp = new Map<string, number>();
  /** What the next note says of slides: told once. */
  let slideNews: SlideNews = freshNews();
  /** The cards of slides that could not be made, each for a few seconds. */
  let failedCards: { id: string; timer: number }[] = [];
  /** When the learner last typed: a wait they are typing in is theirs. */
  let typedAt = -Infinity;

  // The typed gates (memory only) --------------------------------------------
  /** The app's verdict of each open check's answer, until the tutor's tag
   * (or the check's end) uses it. */
  const appVerdict = new Map<string, VerdictValue>();
  /** The last judged answer, kept for a challenge's re-grade. */
  let lastJudged:
    | {
        check: string;
        request: VerdictRequest;
        verdict: string;
        elements: Verdict["elements"];
      }
    | undefined;
  /** The verdict call being waited for (a counter, and the seq it is for). */
  let verdictToken = 0;
  /** What each check has earned in help so far (E15). */
  const supportEvents = new Map<string, SupportEvent[]>();
  /** Speech-filter re-asks used per check since the learner last spoke. */
  const speechTries = new Map<string, number>();
  /** Tutor stretches finished since the learner last took a turn. */
  let stretchesSince = 0;
  /** The words of the tutor's last stretch, by sentence. */
  let lastStretch: { turn: number; sentences: string[] } = {
    turn: 0,
    sentences: [],
  };
  let deixisMarks = 0;

  // -----------------------------------------------------------------------
  // Clock and screen
  // -----------------------------------------------------------------------

  const clock = () =>
    Math.min(
      LIVE_LIMITS.clockMs,
      Math.round(clockBase + (clockFrom === undefined ? 0 : now() - clockFrom)),
    );
  function clockRun() {
    if (clockFrom === undefined) clockFrom = now();
  }
  function clockHalt() {
    if (clockFrom !== undefined) clockUnsaved = true;
    clockBase = clock();
    clockFrom = undefined;
  }

  const TICKING: ReadonlySet<LiveViewPhase> = new Set([
    "preparing",
    "connecting",
    "teaching",
    "listening",
    "thinking",
    "check",
  ]);

  /** One exhibit by id: the plan's, or a slide made during the class. */
  function exhibitOf(id: string): PlanExhibit | undefined {
    const planned = index?.exhibit(id);
    if (planned) return planned;
    const slide = made.get(id);
    if (!slide) return undefined;
    let exhibit = madeExhibits.get(id);
    if (exhibit?.block !== slide.block) {
      exhibit = {
        id,
        ...(slide.title !== undefined ? { title: slide.title } : {}),
        block: slide.block,
      };
      madeExhibits.set(id, exhibit);
    }
    return exhibit;
  }

  function exhibitView(id: string): LiveViewExhibit | undefined {
    const exhibit = exhibitOf(id);
    if (!exhibit) return undefined;
    const block = exhibit.block as unknown as LiveViewExhibit["block"] & {
      kind: string;
      picture?: { id?: string };
    };
    const photoUrl =
      block.kind === "photo" && block.picture?.id
        ? pictureUrls.get(block.picture.id)
        : undefined;
    return {
      id,
      ...(exhibit.title ? { title: exhibit.title } : {}),
      block,
      ...(photoUrl ? { photoUrl } : {}),
      ...(made.has(id) ? { made: { canPutAway: !replay } } : {}),
    };
  }

  /** The places of the slides on their way: one for the slide being made
   * (those waiting their turn have none of their own), one for each made and
   * not up yet, and one for each that could not be made. While a check is
   * open each live one says its slide is shown only once the check is
   * answered. */
  function slideCards(): LiveViewExhibit[] {
    const afterCheck = !replay && !!books.openCheck;
    const card = (
      id: string,
      state: NonNullable<LiveViewExhibit["making"]>["state"],
    ): LiveViewExhibit => ({
      id,
      block: { kind: "prose", text: "" } as unknown as LiveViewExhibit["block"],
      making: {
        state,
        ...(replay ? { recorded: true } : {}),
        ...(afterCheck && state !== "failed" ? { afterCheck: true } : {}),
      },
    });
    const cards: LiveViewExhibit[] = [];
    const carded = new Set<string>();
    const making = books.making[0];
    if (making) {
      carded.add(making.id);
      cards.push(card(making.id, "making"));
    }
    for (const one of books.pending)
      if (!books.shown.includes(one.id) && !carded.has(one.id)) {
        carded.add(one.id);
        cards.push(card(one.id, "ready"));
      }
    if (!replay)
      for (const failed of failedCards)
        if (!books.shown.includes(failed.id) && !carded.has(failed.id)) {
          carded.add(failed.id);
          cards.push(card(failed.id, "failed"));
        }
    return cards;
  }

  function viewState(): LiveViewState {
    // A waiting line is never drawn on the stage. While it can be heard the
    // view shows the speaking mark; otherwise it is a display-only message
    // in the conversation.
    let waiting: LiveViewState["waiting"];
    const line =
      speaking?.filler && speaking.text.trim() && player
        ? speaking.text
        : waitLine &&
            (phase === "preparing" ||
              phase === "connecting" ||
              phase === "thinking")
          ? waitLine
          : undefined;
    if (line && !(regenerating && phase === "preparing")) {
      const audible =
        voiceOn &&
        voiceAvailable &&
        !voiceFailed &&
        !(player && playerVoice === undefined && waitRun?.ready);
      waiting = { text: line, spoken: audible };
    }
    return {
      phase,
      title:
        plan?.title ??
        // A later class being written has no title yet: its number stands in.
        (phase === "preparing" && lecture >= 2 && topic
          ? `${topic.name}, class ${lecture}`
          : (record?.title ?? topic?.name ?? "")),
      shown: [
        ...books.shown.flatMap((id) => exhibitView(id) ?? []),
        // A slide being made takes the place it will have when it is up.
        ...slideCards(),
        // The scratch board sits under everything the plan prepared.
        ...(books.scratch
          ? [
              {
                id: SCRATCH_ID,
                title: LIVE_SCRATCH_TITLE,
                block: books.scratch.block,
                // The tutor draws it by hand, in time with the words.
                handDrawn: books.scratch.settled
                  ? { settled: true }
                  : books.scratch.withinMs !== undefined
                    ? { withinMs: books.scratch.withinMs }
                    : {},
              },
            ]
          : []),
      ],
      ...(books.marks.list.length ? { marks: books.marks.list } : {}),
      ...(handSeed !== undefined ? { hand: handSeed } : {}),
      ...(waiting ? { waiting } : {}),
      ...(regenerating && phase === "preparing"
        ? {
            progress: {
              lines: stepLine ? [...planLines, stepLine] : planLines,
              ...(keepsClass ? { keeps: true } : {}),
            },
          }
        : {}),
      ...(partial ? { hearing: partial } : {}),
      ...(hint && !replay ? { hint } : {}),
      transcript: books.transcript,
      ...(books.panel ? { check: books.panel } : {}),
      covered: books.covered.length,
      points: plan?.points.length ?? 0,
      elapsedMs: replay
        ? replay.position
        : regenerating && phase === "preparing"
          ? now() - prepStarted
          : clock(),
      minutes: plan?.minutes ?? 0,
      voice: {
        on: voiceOn && voiceAvailable,
        available: voiceAvailable,
        ...(voiceFailed ? { failed: true } : {}),
      },
      mic: {
        muted: micMuted,
        available: !!mic && micState !== "unavailable",
        listening: micState === "listening" && !paused,
        hearing,
      },
      rate,
      ...(errorText ? { error: errorText } : {}),
      ...(phase === "failed" && host.slideClass && !log.length && !unread
        ? { slides: true }
        : {}),
      ...(phase === "finished" ? { canReplay: log.length > 0 } : {}),
      ...(phase === "finished" && !replay
        ? {
            workOnFirst: liveWorkOnFirst(plan, books.covered, books.checks),
            ...finishedNext(),
          }
        : {}),
      ...(replay
        ? {
            replay: {
              playing: replay.playing,
              position: replay.position,
              length: replay.length,
            },
          }
        : {}),
    };
  }

  /** More lectures of the open topic follow the open one. */
  function moreToCome(): boolean {
    return (
      !!plan &&
      !isLastLecture(plan) &&
      lecture < MAX_LECTURES &&
      !earlierLecture
    );
  }

  /** What the finished screen offers next: the topic's next class while
   * lectures are left (its question only comes after the last one: gating
   * steps can't be skipped), else its question. An earlier lecture watched
   * again offers neither. */
  function finishedNext(): Pick<
    LiveViewState,
    "nextClass" | "canTakeQuestion"
  > {
    if (earlierLecture) return {};
    if (moreToCome())
      return host.canPrepare?.() !== false ? { nextClass: lecture + 1 } : {};
    return host.takeQuestion && !isQuick() ? { canTakeQuestion: true } : {};
  }

  function render() {
    if (!view || !topic) return;
    // A second preparation started over the first would pay for two plans;
    // an earlier lecture watched again is not the one to rewrite.
    if (regenerate)
      regenerate.disabled = phase === "preparing" || earlierLecture || goingOn;
    if (restartButton)
      restartButton.disabled =
        !record ||
        !plan ||
        phase === "preparing" ||
        phase === "replaced" ||
        goingOn ||
        unread ||
        lessonRestarting;
    try {
      view.render(viewState());
    } catch (error) {
      host.log("live-render-failed", String(error).slice(0, 200));
    }
  }

  function tick() {
    uiTimer = undefined;
    if (!topic || !TICKING.has(phase)) return;
    uiTimer = setTimer(tick, UI_TICK_MS);
    if (player) soundBack(player.state());
    render();
  }

  /** Something happened: the class is not stuck. While the learner waits on
   * the tutor, 25 s of nothing is turned into a state they can see. */
  function touch() {
    if (stallTimer !== undefined) clearTimer(stallTimer);
    stallTimer = undefined;
    if (replay || paused || (phase !== "thinking" && phase !== "teaching"))
      return;
    stallTimer = setTimer(stalled, LIVE_STALL_MS);
  }

  function setPhase(next: LiveViewPhase, error?: string) {
    // A waiting line has nothing left to cover once the class stops for
    // something else.
    if (next === "failed" || next === "replaced" || next === "finished")
      endWaiting();
    else if (next === "listening" || next === "check" || next === "paused")
      waitLine = undefined;
    phase = next;
    errorText = error;
    if (uiTimer === undefined && TICKING.has(next))
      uiTimer = setTimer(tick, UI_TICK_MS);
    touch();
    render();
  }

  /** The phase the class is in when nothing else decides it. */
  function settledPhase(): LiveViewPhase {
    if (waiting) return books.openCheck ? "check" : "listening";
    if (!player) return "thinking";
    const { phase: voice, queued } = player.state();
    return voice !== "idle" && !(speaking?.filler && !queued)
      ? "teaching"
      : "thinking";
  }

  // -----------------------------------------------------------------------
  // The record
  // -----------------------------------------------------------------------

  /** Adds a line to the record, in the order things happened. A tutor line
   * is added when the voice starts on it and stays open (not yet saved)
   * until the voice leaves it. */
  function record1(entry: LiveLogEntry) {
    entry.t = Math.max(0, Math.min(LIVE_LIMITS.clockMs, Math.round(entry.t)));
    entry.text = entry.text.slice(0, LIVE_LIMITS.logText);
    log.push(entry);
    unsaved.push(entry);
    sinceCheckpoint++;
  }

  /** Closes a tutor line. What the store would refuse is put right here, so
   * a single odd line never costs the lines saved with it. */
  function seal(entry: LiveLogEntry) {
    if (entry.cut !== undefined)
      entry.cut = Math.max(0, Math.min(entry.text.length, entry.cut));
    if (entry.tags) {
      // Only a board's and a slide's tag keep a body.
      for (const tag of entry.tags)
        if (
          tag.body !== undefined &&
          tag.name !== "board" &&
          tag.name !== "slide"
        )
          delete tag.body;
      entry.tags = entry.tags
        .filter(
          (tag) =>
            Object.keys(tag.attrs).length <= LIVE_LIMITS.tagAttrs &&
            Object.values(tag.attrs).every(
              (v) => v.length <= LIVE_LIMITS.tagValue,
            ) &&
            // A body as the store takes it: a slide's is shorter.
            (tag.body === undefined ||
              (tag.name === "board"
                ? tag.body.length <= LIVE_LIMITS.boardBody
                : tag.name === "slide" &&
                  tag.body.length <= LIVE_LIMITS.slideBody)),
        )
        .slice(0, LIVE_LIMITS.tags);
      for (const tag of entry.tags)
        tag.at = Math.max(0, Math.min(entry.text.length, Math.round(tag.at)));
      if (!entry.tags.length) delete entry.tags;
    }
  }

  function patch(extra: LiveClassPatch = {}): LiveClassPatch {
    return {
      covered: [...books.covered],
      checks: { ...books.checks },
      shown: [...books.shown],
      elapsedMs: clock(),
      ...extra,
    };
  }

  /** Saves what the class has said and done since the last save. */
  function checkpoint(extra: LiveClassPatch = {}): Promise<void> {
    const rec = record;
    if (!rec || replay) return saving;
    // The time spent is part of the class even when nothing was said in it.
    const timed = clockFrom !== undefined || clockUnsaved;
    if (!unsaved.length && !dirty && !timed && !Object.keys(extra).length)
      return saving;
    // The line being said is saved once the voice has left it, and so is
    // anything said after it began.
    const open = speaking?.entry ? unsaved.indexOf(speaking.entry) : -1;
    const batch = open < 0 ? unsaved : unsaved.slice(0, open);
    const change = patch(extra);
    unsaved = open < 0 ? [] : unsaved.slice(open);
    dirty = false;
    clockUnsaved = false;
    sinceCheckpoint = 0;
    record = { ...rec, ...change, log };
    saving = saving
      .then(() => host.store.appendLiveLog(rec.key, batch, change))
      .then((result) => {
        if (!result.found || result.full)
          host.log("live-save-short", {
            found: result.found,
            full: result.full,
            kept: result.appended,
          });
      })
      .catch((error: unknown) =>
        host.log("live-save-failed", String(error).slice(0, 200)),
      );
    return saving;
  }

  /** What was actually said so far, for a session that starts again. */
  function spokenSoFar(): string {
    const open = speaking?.entry;
    const lines = log.map((entry) => ({
      role: entry.role,
      text:
        entry.role !== "tutor"
          ? entry.text
          : entry === open && entry.cut === undefined && speaking && player
            ? // The line being said: only as far as the voice has got.
              player
                .spokenSoFar()
                .slice(speaking.before + (speaking.before ? 1 : 0))
            : heardOf(entry),
      ...(entry.typed ? { typed: true } : {}),
    }));
    return transcriptForRestart(lines);
  }

  function restoreBooks(rec: LiveClassRecord, entries = rec.log): Books {
    const next = emptyBooks();
    next.shown = rec.shown.filter((id) => readyExhibits.has(id));
    next.covered = [...rec.covered];
    next.checks = { ...rec.checks };
    for (const entry of entries) {
      addToTranscript(next, entry);
      // `rec.shown` already says what was up when the class stopped.
      applySlideNote(entry, next, true);
      // A made slide the tutor put up is no longer waiting to be.
      if (next.pending.length && entry.role === "tutor")
        for (const tag of entry.tags ?? [])
          if (
            tag.name === "show" &&
            (entry.cut === undefined || tag.at <= entry.cut)
          )
            next.pending = next.pending.filter((p) => p.id !== tag.attrs.id);
    }
    next.pending = next.pending.filter((p) => readyExhibits.has(p.id));
    // Nothing is being made in a class that is over.
    if (rec.state === "finished") next.making = [];
    const drawn = drawingOf(entries);
    next.scratch = drawn.scratch;
    // A mark on something that is no longer on screen went with it.
    const up = new Set([...next.shown, ...(drawn.scratch ? [SCRATCH_ID] : [])]);
    next.marks = {
      made: drawn.marks.made,
      list: drawn.marks.list.filter((mark) =>
        markTargets(mark).every((target) => up.has(target.exhibit)),
      ),
    };
    return next;
  }

  /** The marks and the scratch board as a stored log leaves them: its
   * drawing tags read again, in order, into books of their own. The marks
   * come back `settled`: they are shown whole, not drawn a second time. */
  function drawingOf(
    entries: readonly LiveLogEntry[],
  ): Pick<Books, "marks" | "scratch"> {
    const temp = emptyBooks();
    for (const entry of entries) {
      if (entry.role !== "tutor") continue;
      for (const tag of entry.tags ?? []) {
        if (!DRAWING_TAGS.has(tag.name)) continue;
        if (entry.cut !== undefined && tag.at > entry.cut) continue;
        const reading = interpretTag(tag, tagContext(temp, true));
        if (!("problem" in reading)) applyReading(reading, temp, true);
      }
    }
    return {
      marks: settled(temp.marks),
      scratch: temp.scratch && { ...temp.scratch, settled: true },
    };
  }

  const settled = (marks: MarkBook): MarkBook => ({
    made: marks.made,
    list: marks.list.map((mark) => ({ ...mark, settled: true })),
  });

  /** Whether `name` ("x2.L3") is a part of an exhibit of the plan. */
  function partKnown(name: string): boolean {
    const exhibit = exhibitOf(name.split(".")[0]);
    if (!exhibit) return false;
    let names = partsOf.get(exhibit);
    if (!names) {
      try {
        names = new Set(partNames(exhibit));
      } catch {
        names = new Set();
      }
      partsOf.set(exhibit, names);
    }
    return names.has(name);
  }

  /** The exhibits that cannot give check `id` away: those of the point that
   * asks it and of the points before. Undefined when the plan does not say
   * which point asks it (then nothing is guarded). */
  function safeExhibits(id: string | null): Set<string> | undefined {
    const point = id ? index?.pointOfCheck(id) : undefined;
    if (!point || !plan) return undefined;
    const upTo = plan.points.findIndex((p) => p.id === point.id);
    return new Set(plan.points.slice(0, upTo + 1).flatMap((p) => p.exhibits));
  }

  /** Whether point `id` comes after the point that asks `check`. */
  function pastCheck(id: string, check: string): boolean {
    const asks = index?.pointOfCheck(check);
    if (!asks || !plan) return false;
    const order = plan.points.map((p) => p.id);
    return order.indexOf(id) > order.indexOf(asks.id);
  }

  /** What a stored log says of the class's checks and of the learner's own
   * lines: the check still open at its end (asked, with no verdict), whether
   * the learner has answered it and with what, and the lines they said
   * outside any check (inside one, a line is an answer, not a question). */
  function logFacts(
    entries: readonly LiveLogEntry[],
    results: Readonly<Record<string, LiveCheckResult>>,
  ) {
    let open: string | null = null;
    let answered = false;
    let answer: string | undefined;
    const said: string[] = [];
    for (const entry of entries) {
      if (entry.role === "learner") {
        if (open) {
          answered = true;
          answer = entry.text;
        } else said.push(entry.text);
        continue;
      }
      if (entry.role !== "tutor") continue;
      for (const tag of entry.tags ?? []) {
        if (entry.cut !== undefined && tag.at > entry.cut) continue;
        const closes =
          (tag.name === "verdict" && tag.attrs.check === open) ||
          (tag.name === "covered" &&
            !!open &&
            pastCheck(tag.attrs.id ?? "", open));
        if (tag.name === "check" && tag.attrs.id && tag.attrs.id !== open) {
          open = tag.attrs.id;
          answered = false;
          answer = undefined;
        } else if (closes) {
          open = null;
          answered = false;
          answer = undefined;
        }
      }
    }
    if (open && (results[open] || !index?.check(open))) open = null;
    return open
      ? { open, answered, answer, said }
      : { open: null, answered: false, answer: undefined, said };
  }

  function addToTranscript(to: Books, entry: LiveLogEntry) {
    if (entry.role === "note") return;
    const text = entry.role === "tutor" ? heardOf(entry) : entry.text;
    if (!text.trim()) return;
    if (entry.role === "learner") {
      to.transcript.push({
        role: "learner",
        text,
        ...(entry.typed ? { typed: true } : {}),
      });
      return;
    }
    const last = to.transcript[to.transcript.length - 1];
    // A stretch of the tutor's sentences reads as one turn.
    if (last?.role === "tutor" && !last.cut)
      last.text = `${last.text} ${text.trim()}`;
    else to.transcript.push({ role: "tutor", text: text.trim() });
    if (entry.cut !== undefined)
      to.transcript[to.transcript.length - 1].cut = true;
  }

  // -----------------------------------------------------------------------
  // Tags
  // -----------------------------------------------------------------------

  /** What a tag is read against. A recording replays tags that were already
   * accepted once, so none of the live class's refusals apply to it. */
  const tagContext = (of: Books = books, recorded = !!replay) => ({
    points: (plan?.points ?? []).map((p) => p.id),
    practiced: (record?.log ?? []).flatMap((entry) =>
      entry.role === "tutor"
        ? (entry.tags ?? [])
            .filter((tag) => tag.name === "practice" && tag.attrs.id)
            .map((tag) => tag.attrs.id)
        : [],
    ),
    checkForPoint: Object.fromEntries(
      (plan?.points ?? []).flatMap((point) =>
        point.check ? [[point.id, point.check]] : [],
      ),
    ),
    exhibits: readyExhibits,
    checks: (plan?.checks ?? []).map((c) => c.id),
    shown: of.shown,
    openCheck: of.openCheck,
    drawing: DRAWING,
    parts: { has: partKnown },
    marks: of.marks.list.flatMap((mark) => (mark.id ? [mark.id] : [])),
    ...(of.scratch ? { scratch: of.scratch.elements } : {}),
    ...(recorded
      ? { replay: true }
      : {
          closedChecks: Object.keys(of.checks),
          answered: of.answered,
          openCheckExhibits: safeExhibits(of.openCheck),
          // The exhibits of the point that asks the open check may hold its
          // answer: nothing is marked there until the verdict.
          openCheckOwn: of.openCheck
            ? (index?.pointOfCheck(of.openCheck)?.exhibits ?? [])
            : [],
          slides: {
            enabled: slidesOn,
            making: of.making.map((one) => one.id),
            made: [...made.keys()],
            used: [...slideUsed],
            // What each slide made or on its way asked for: the same ask
            // again is refused, and the tutor shows that one instead.
            asks: [
              ...[...made.values()].map((slide) => ({
                id: slide.id,
                ask: slide.about,
              })),
              ...of.making.map((one) => ({ id: one.id, ask: one.about })),
            ],
          },
        }),
  });

  function panelOf(id: string): LiveViewCheck | undefined {
    const check = index?.check(id);
    if (!check) return undefined;
    return {
      id,
      kind: check.kind,
      prompt: check.prompt,
      ...(check.kind === "choice"
        ? { options: check.options.map((o) => ({ id: o.id, text: o.text })) }
        : {}),
    };
  }

  const linesOf = (id: string): number => {
    const block = exhibitOf(id)?.block as
      { kind: string; code?: string; rows?: unknown[] } | undefined;
    if (!block) return 0;
    if (block.kind === "code")
      return String(block.code ?? "")
        .split("\n")
        .filter((line) => line.trim()).length;
    if (block.kind === "table") return (block.rows?.length ?? 0) + 1;
    return 0;
  };
  const markable = (id: string): boolean => {
    const kind = (exhibitOf(id)?.block as { kind?: string } | undefined)?.kind;
    return kind === "code" || kind === "table";
  };

  /** E1 and E2: why a live check may not open yet, if it may not. */
  function checkHold(
    id: string,
    to: Books,
  ): { problem: string; exhibit: string; reason: string } | undefined {
    const own = (index?.pointOfCheck(id)?.exhibits ?? []).filter((x) =>
      to.shown.includes(x),
    );
    const fresh = own.find((x) => shownIn.get(x) === lastTurn);
    if (fresh)
      return {
        exhibit: fresh,
        reason: "first-shown",
        problem: `check ${id} held: exhibit ${fresh} was first shown in this reply; walk through it first (point at what it shows) and ask in a later reply`,
      };
    if (DRAWING) {
      const candidates = own.filter((x) => markable(x) && linesOf(x) > 1);
      const marked = (x: string) => {
        const at = markedIn.get(x);
        return at === undefined
          ? to.marks.list.some((m) =>
              markTargets(m).some((t) => t.exhibit === x),
            )
          : at < lastTurn;
      };
      if (candidates.length && !candidates.some(marked))
        return {
          exhibit: candidates[0],
          reason: "unmarked",
          problem: `check ${id} held: nothing on ${candidates[0]} was pointed at yet; point at the part you will ask about in a completed stretch first`,
        };
    }
    return undefined;
  }

  /** E3 and E4: takes down marks that would give the answer away, and
   * measures the read pause (measure-only: no safe hold point exists). */
  function clearCheckMarks(id: string, to: Books) {
    const own = index?.pointOfCheck(id)?.exhibits ?? [];
    if (!own.length) return;
    const kind = classifyCheckPrompt(index?.check(id)?.prompt ?? "");
    const on = to.marks.list.filter((m) =>
      markTargets(m).some((t) => own.includes(t.exhibit)),
    );
    const spec = authoredSpec(id, own);
    // A legacy check (no authoring fields) is cleared as it always was.
    if (!spec) {
      const cleared = marksToClear(on, kind);
      if (cleared.length) {
        const gone = new Set(cleared.map((c) => c.id));
        to.marks = {
          made: to.marks.made,
          list: to.marks.list.filter((m) => !gone.has(gateMarkId(m))),
        };
        host.log("live-check-marks-cleared", { check: id, kind, cleared });
      }
      return;
    }
    const board = (to.scratch?.elements ?? []).flatMap((el, row) => {
      const text = (el as { text?: unknown }).text;
      return typeof text === "string" ? [{ row, text }] : [];
    });
    const actions = validateAtOpen(
      spec,
      on.map((m) => ({
        ...toValMark(m),
        ...(m.text ? { label: m.text } : {}),
      })),
      { board },
    );
    const gone = new Set(actions.clear.map((c) => c.id));
    const bare = new Set(actions.stripLabels.map((c) => c.id));
    if (actions.hideRows.length && to.scratch) {
      const hide = actions.hideRows.flatMap((row) => {
        const el = to.scratch?.elements[row];
        return el ? [el.id] : [];
      });
      if (hide.length) {
        const change = { ops: [{ op: "remove", ids: hide }] } as never;
        const ops = [...to.scratch.ops, ...(change as { ops: never[] }).ops];
        const elements = applyChange(to.scratch.elements, change, "tutor");
        to.scratch = {
          ...to.scratch,
          ops,
          elements,
          block: {
            kind: "board",
            alt: LIVE_SCRATCH_ALT,
            change: { ops },
          } as unknown as LiveViewExhibit["block"],
        };
      }
    }
    if (gone.size || bare.size) {
      to.marks = {
        made: to.marks.made,
        list: to.marks.list
          .filter((m) => !gone.has(gateMarkId(m)))
          .map((m) => {
            if (!bare.has(gateMarkId(m)) || m.text === undefined) return m;
            const { text: _text, ...rest } = m;
            return rest;
          }),
      };
    }
    if (gone.size || bare.size || actions.hideRows.length) {
      host.log("live-check-marks-cleared", {
        check: id,
        kind,
        type: actions.type,
        cleared: actions.clear,
        ...(bare.size ? { labelsStripped: actions.stripLabels } : {}),
        ...(actions.hideRows.length ? { hiddenRows: actions.rowReasons } : {}),
        ...(actions.locators.length ? { locators: actions.locators } : {}),
      });
    }
  }

  /** The plan check as the validator reads it, or undefined for a legacy
   * check that has none of the authoring fields. */
  function authoredSpec(id: string, own: string[]): CheckSpec | undefined {
    const c = index?.check(id) as unknown as
      (CheckSpec & { prompt: string }) | undefined;
    if (!c) return undefined;
    const has =
      !!c.questionType ||
      !!c.questionParts?.length ||
      !!c.searchSpace?.length ||
      !!c.answerParts?.length ||
      !!c.optionParts?.length ||
      c.locateIsAnswer !== undefined ||
      !!c.answerTokens?.length;
    if (!has) return undefined;
    // The exhibit its parts are on, not merely the point's first one: "line 4"
    // names x2's line when the check asks about x2 and the point also owns x1.
    const named = [
      ...(c.questionParts ?? []),
      ...(c.searchSpace ?? []),
      ...(c.answerParts ?? []),
    ]
      .map((part) => String(part).split(".")[0])
      .find((x) => own.includes(x));
    return { ...c, id, exhibit: c.exhibit ?? named ?? own[0] };
  }

  /** E4: what the read pause of a check needs, if its exhibit has rendered. */
  function readNeed(id: string) {
    const own = (index?.pointOfCheck(id)?.exhibits ?? []).filter(
      (x) => renderedAt.has(x) && markable(x),
    );
    let best:
      { requiredMs: number; elapsedMs: number; remainMs: number } | undefined;
    for (const x of own) {
      const requiredMs = readPauseMs(linesOf(x));
      const elapsedMs = Math.max(0, clock() - (renderedAt.get(x) ?? clock()));
      const remainMs = Math.min(20000, Math.max(0, requiredMs - elapsedMs));
      if (!best || remainMs > best.remainMs)
        best = { requiredMs, elapsedMs, remainMs };
    }
    return best;
  }

  /** Ends the read hold. `apply`: the check tag is applied now; `resume`:
   * the voice is let go on (a caller that stops or pauses the voice does
   * that itself). */
  function endReadHold(apply: boolean, resume: boolean) {
    const hold = readHold;
    if (!hold) return;
    readHold = undefined;
    clearTimer(hold.timer);
    host.log("live-check-pause", {
      check: hold.id,
      requiredMs: hold.requiredMs,
      elapsedMs: hold.elapsedMs,
      waitedMs: Math.min(hold.remainMs, Math.max(0, now() - hold.since)),
      reason: "held",
    });
    if (!apply) return;
    const sentence = sentences.get(hold.at);
    if (!sentence || sentence.abandoned || !player) return;
    if (resume) player.resume();
    onTag(hold.tag, hold.at, true);
  }

  /** Cuts the stretch at a held check: what follows the tag is neither
   * spoken nor kept, and the tutor is asked again unless it already was. */
  function cutHeld(
    sentence: Sentence,
    tag: ReplyTag,
    held: { exhibit: string; reason: string },
  ) {
    const turnId = sentence.turn;
    cutTurns.add(turnId);
    heldTurns.add(turnId);
    const reAsk = !heldRun;
    const once = `${turnId}:${tag.attrs.id}`;
    if (!heldLogged.has(once)) {
      heldLogged.add(once);
      host.log("live-check-held", {
        check: tag.attrs.id,
        exhibit: held.exhibit,
        reason: held.reason,
      });
      // What was done about it; the held event's own fields are unchanged.
      host.log("live-check-cut", {
        check: tag.attrs.id,
        cut: true,
        reAsked: reAsk,
      });
    }
    const keep = Math.max(0, tag.at);
    const before = sentence.text.slice(0, keep).trim();
    const full = sentence.text.trim();
    player?.stop();
    if (sentence.entry)
      sentence.entry.cut = Math.min(sentence.entry.cut ?? keep, keep);
    const last = books.transcript[books.transcript.length - 1];
    if (
      full &&
      sentence.entry &&
      last?.role === "tutor" &&
      last.text.endsWith(full)
    ) {
      const head = last.text.slice(0, last.text.length - full.length).trim();
      const text = [head, before].filter(Boolean).join(" ");
      if (text) last.text = text;
      else books.transcript.pop();
    }
    abandon();
    ending = undefined;
    prefetch = undefined;
    if (reAsk) {
      heldRun = true;
      reAskNow = true;
    } else heldEnd = true;
    // The rest of the turn is ignored; when it is over the class goes on.
    if (!gen) player?.endOfReply();
    render();
  }

  const ownOf = (id: string): string[] =>
    index?.pointOfCheck(id)?.exhibits ?? [];

  const partsOfMark = (mark: Pick<LiveMark, "targets" | "from" | "to">) =>
    markTargets(mark).map((t) =>
      t.part ? `${t.exhibit}.${t.part}` : t.exhibit,
    );

  /** Whether the plan has any check with authoring fields. A legacy plan has
   * none, and none of the typed gates run for it. */
  function authoredPlan(): boolean {
    return (plan?.checks ?? []).some((c) => !!authoredSpec(c.id, ownOf(c.id)));
  }

  const speechProblem = (list: string, id: string) =>
    `your last sentence was not said: while check ${id} is open, ${
      list === "a"
        ? "words that are the answer"
        : list === "b"
          ? "words that judge the answer"
          : "parts the question does not name"
    } stay unsaid (list ${list}). Say the question again plainly, or wait.`;

  // E5: what the note's screen line says, from the controller's memory.
  function screenOf(at: Books): NoteParts["screen"] | undefined {
    if (!DRAWING || replay || !authoredPlan()) return undefined;
    const ids = at.shown.filter((id) => id !== SCRATCH_ID && markable(id));
    if (!ids.length) return undefined;
    const said = lastStretch.sentences.join(" ");
    const exhibits = ids.map((id) => {
      const mine = at.marks.list.filter((m) => markExhibits(m).includes(id));
      const ago = Math.max(0, turnSeq - (shownIn.get(id) ?? turnSeq));
      const named = [...new Set(findPartRefs(said, id).map((ref) => ref.part))];
      const up = mine.flatMap((m) => partsOfMark(m));
      return {
        id,
        shownAgo: ago,
        marks: mine.length,
        unmarkedStretches: mine.length ? 0 : ago,
        named,
        unmarkedNamed: named.filter(
          (part) => !up.some((q) => covers(q, part) || overlaps(q, part)),
        ),
      };
    });
    const marksDetail = at.marks.list.flatMap((m) => {
      const id = m.id ?? m.key;
      const on = partsOfMark(m)[0];
      return id && on ? [{ id, kind: m.kind, on }] : [];
    });
    return { exhibits, marksDetail, openCheck: at.openCheck };
  }

  // E6: a line or row named with no mark at its sentence gets an underline.
  function lintDeixis(sentence: Sentence, at: number) {
    if (
      replay ||
      !DRAWING ||
      books.openCheck ||
      !authoredPlan() ||
      sentence.filler ||
      sentence.opener ||
      !sentence.entry
    )
      return;
    const exhibit = [...books.shown].reverse().find((id) => markable(id));
    if (!exhibit) return;
    const own = sentence.tags
      .filter((tag) => tag.name === "mark")
      .map((tag) => ({
        on: (tag.attrs.on ?? tag.attrs.from ?? "")
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      }));
    let inserted = false;
    for (const fix of deixisLint(sentence.text, own, null, { exhibit })) {
      if ("log" in fix) {
        host.log("live-deixis", {
          action: "logged",
          sentence: at,
          why: fix.log,
        });
        continue;
      }
      const part = fix.insert.on;
      const logged = (why: string) =>
        host.log("live-deixis", { action: "logged", sentence: at, part, why });
      if (inserted || books.marks.list.length >= MARKS_ON_SCREEN_MAX - 1) {
        logged("limit");
        continue;
      }
      const attrs = {
        kind: "underline",
        on: part,
        id: `d${++deixisMarks}`,
        color: "accent",
      };
      const reading = interpretTag(
        { name: "mark", attrs, at: 0 },
        tagContext(),
      );
      if ("problem" in reading || reading.kind !== "mark") {
        logged("refused");
        continue;
      }
      const found = view?.checkMark?.(reading.mark);
      if (
        found?.missing.length ||
        found?.ambiguous.length ||
        found?.undrawable
      ) {
        logged("not-found");
        continue;
      }
      applyReading(reading);
      sentence.entry.tags?.push({ name: "mark", attrs, at: 0 });
      inserted = true;
      dirty = true;
      host.log("live-deixis", { action: "inserted", sentence: at, part });
      render();
    }
  }

  const SPEECH_LISTS = {
    answer_token: "a",
    evaluative: "b",
    out_of_scope: "c",
  } as const;
  const SPEECH_FIXED_LINE =
    "That is what I am asking. Take your time, or say pass.";

  /** E11: a sentence of the stretch being read, while a check is open. Gives
   * nothing back when it may be spoken; "stop" when it was dropped and the
   * rest of the stretch is cut; else the sentence to speak in its place. */
  function filterSpeech(
    turn: Turn,
    tags: readonly ReplyTag[],
    text: string,
  ): "stop" | { text: string; kept: readonly ReplyTag[] } | undefined {
    if (replay || !plan || !plan.checks.length) return undefined;
    if (tags.some((tag) => tag.name === "verdict" || tag.name === "check"))
      return undefined;
    const id = (books.openCheck ? ahead().books.openCheck : null) ?? null;
    if (!id) return undefined;
    const spec = authoredSpec(id, ownOf(id));
    if (!spec) return undefined;
    const hit = speechFilter(text, spec, {});
    if (!hit.drop || !hit.list) return undefined;
    const list = SPEECH_LISTS[hit.list];
    const tries = speechTries.get(id) ?? 0;
    speechTries.set(id, tries + 1);
    cutTurns.add(turn.id);
    const stays = (tag: ReplyTag) =>
      FLOW_TAGS.has(tag.name) || tag.name === "verdict";
    if (!tries) {
      problems.push(speechProblem(list, id));
      reAskNow = true;
      host.log("live-speech-filter", {
        check: id,
        list,
        regenerated: true,
        fixedLine: false,
      });
      return "stop";
    }
    heldEnd = true;
    host.log("live-speech-filter", {
      check: id,
      list,
      regenerated: false,
      fixedLine: true,
    });
    return {
      text: SPEECH_FIXED_LINE,
      kept: tags.filter(stays).map((tag) => ({ ...tag, at: 0 })),
    };
  }

  /** E11: a sentence that reached audio while a check was open and would
   * have been dropped: the check is void. */
  function checkLeak(sentence: Sentence, at: number) {
    const id = books.openCheck;
    if (
      replay ||
      !id ||
      sentence.filler ||
      sentence.opener ||
      sentence.text === SPEECH_FIXED_LINE ||
      sentence.tags.some((t) => t.name === "check" || t.name === "verdict")
    )
      return;
    const spec = authoredSpec(id, ownOf(id));
    const hit = spec ? speechFilter(sentence.text, spec, {}) : undefined;
    if (!hit?.drop || !hit.list) return;
    supportEvents.set(id, [...(supportEvents.get(id) ?? []), "void_leaked"]);
    host.log("live-speech-filter", {
      check: id,
      list: SPEECH_LISTS[hit.list],
      regenerated: false,
      fixedLine: false,
      leaked: true,
      sentence: at,
    });
  }

  /** E14, as defence in depth only: a mark or board change reaching the
   * controller while a check is open is stripped. The relay refuses these
   * first; the three exceptions of freezeFilter stay disabled. */
  function frozen(
    reading: Exclude<TagReading, { problem: string }>,
    turn: number,
  ): boolean {
    const id = books.openCheck;
    if (replay || !id || (reading.kind !== "mark" && reading.kind !== "board"))
      return false;
    const spec = authoredSpec(id, ownOf(id));
    if (!spec) return false;
    const op: FreezeOp =
      reading.kind === "mark"
        ? {
            type: "mark",
            kind: reading.mark.kind,
            on: partsOfMark(reading.mark),
            colour: reading.mark.color,
            ...(reading.mark.text ? { label: reading.mark.text } : {}),
          }
        : { type: "board", text: JSON.stringify(reading.change) };
    const result = freezeFilter(
      op,
      { ...spec, openPolicy: { allowRepulse: false, allowScribe: false } },
      {
        validatedLocators: [],
        lastRequestedRung: null,
        helpRequestedSinceLastRung: false,
        lastLearnerUtterance: "",
      },
    );
    if (result.allow) return false;
    host.log("live-freeze-strip", {
      check: id,
      kind: reading.kind,
      reason: result.reason,
      turn,
    });
    return true;
  }

  /** E15: the support a check earned, recorded (and logged) with its result;
   * nothing that credits mastery reads it. Only for an authored check. */
  function supportOf(id: string): SupportLevel | undefined {
    if (!authoredSpec(id, ownOf(id))) return undefined;
    const level = supportLevel(supportEvents.get(id) ?? []);
    host.log("live-check-support", { check: id, support: level });
    return level;
  }

  /** The verdict judge's call for a check: the host's, else the bridge's for
   * a check with authoring fields. A legacy check has none (the tutor's own
   * verdict stands). */
  function judgeFor(id: string): VerdictCall | undefined {
    if (replay || !authoredSpec(id, ownOf(id))) return undefined;
    return host.judge ?? ((payload) => verdictRequest(payload));
  }

  /** A learner line that disputes a verdict. */
  const CHALLENGE =
    /\b(but|disagree|that'?s not|not right|i (said|meant|wrote)|you (said|marked)|my answer|should (count|be)|actually|why (is|was|did) (that|it|you)|mistake|unfair|already (said|did))\b/i;

  /** The verdict step: the app judges the learner's answer (or re-grades a
   * challenge) before the tutor is asked to reply. `go` sends the tutor's
   * note, with the judgement when there is one. Answers whether the call was
   * started; false means the caller sends at once, as it always did. */
  function judgeFirst(
    id: string,
    text: string,
    challenge: boolean,
    go: (judged?: NonNullable<NoteParts["judged"]>) => void,
  ): boolean {
    const call = judgeFor(id);
    const planCheck = index?.check(id);
    if (!call || !planCheck) return false;
    const token = ++verdictToken;
    const mine = seq;
    const t0 = now();
    const prior =
      challenge && lastJudged?.check === id ? lastJudged : undefined;
    if (challenge && !prior) return false;
    const finish = (judged?: NonNullable<NoteParts["judged"]>) => {
      if (token !== verdictToken || mine !== seq || !live()) return;
      go(judged);
    };
    let request: VerdictRequest;
    try {
      request = prior?.request ?? buildVerdictRequest(planCheck, text);
    } catch {
      return false;
    }
    const run = prior
      ? challengeRegrade(
          request,
          { verdict: prior.verdict, elements: prior.elements },
          text,
          call,
        )
      : judgeCheck(request, call);
    void run.then((result: VerdictResult) => {
      const ms = Math.round(now() - t0);
      if (result.fallback || !result.verdict) {
        host.log("live-verdict", {
          check: id,
          verdict: null,
          source: "tutor",
          ms,
          fallback: true,
        });
        return finish();
      }
      const keyText = new Map(
        request.check.requiredElements.map((e) => [e.id, e.text]),
      );
      const judged = {
        id,
        verdict: result.verdict,
        met: result.elements
          .filter((e) => e.met)
          .map((e) => keyText.get(e.id) ?? e.id),
        reason: result.reasonForTutor,
        ...(result.askBack ? { askBack: result.askBack } : {}),
      };
      if (prior) {
        const stored = books.checks[id];
        const flips =
          result.changed === true &&
          !!result.misjudgedElement &&
          result.verdict !== "ask" &&
          !!stored &&
          stored.verdict !== "skipped" &&
          stored.verdict !== result.verdict;
        host.log("live-verdict-challenge", {
          check: id,
          changed: flips,
          verdict: result.verdict,
          ...(result.misjudgedElement
            ? { element: result.misjudgedElement }
            : {}),
          ms,
        });
        if (flips && stored && result.verdict !== "ask") {
          books.checks[id] = { ...stored, verdict: result.verdict };
          if (books.panel?.id === id)
            books.panel = { ...books.panel, verdict: result.verdict };
          lastJudged = {
            check: id,
            request,
            verdict: result.verdict,
            elements: result.elements,
          };
          void checkpoint();
        }
        return finish({
          ...judged,
          verdict: flips ? result.verdict : (prior.verdict as never),
          ...(flips ? { changed: true } : {}),
        });
      }
      appVerdict.set(id, result.verdict);
      lastJudged = {
        check: id,
        request,
        verdict: result.verdict,
        elements: result.elements,
      };
      host.log("live-verdict", {
        check: id,
        verdict: result.verdict,
        source: "app",
        ms,
        fallback: false,
      });
      finish(judged);
    });
    return true;
  }

  /** Closes the open check with no judgement: the tutor left it. */
  function leaveCheck(to: Books) {
    const id = to.openCheck;
    if (!id) return;
    if (!replay && !to.checks[id])
      to.checks[id] = {
        verdict: "skipped",
        ...(answers[id] ? { answer: answers[id] } : {}),
        at: clock(),
      };
    to.openCheck = null;
    to.answered = false;
    to.panel = undefined;
  }

  /** Does what a tag says to the books. Flow tags are the caller's.
   * `ahead` reads a tag the voice has not reached yet into a copy of the
   * books (see `ahead()`): nothing but that copy changes. */
  function applyReading(
    reading: Exclude<TagReading, { problem: string }>,
    to: Books = books,
    aheadOnly = false,
  ) {
    const real = !replay && !aheadOnly;
    switch (reading.kind) {
      case "show":
        // A made slide put up is no longer waiting to be.
        if (to.pending.some((p) => p.id === reading.id))
          to.pending = to.pending.filter((p) => p.id !== reading.id);
        // At most one made slide is up: a newer one takes the older's place
        // here too, so a recording (whose "gone" note comes after the line
        // that showed the new one) never has two up at once.
        if (made.has(reading.id) && !to.shown.includes(reading.id))
          for (const other of to.shown.filter((id) => made.has(id))) {
            to.shown = to.shown.filter((id) => id !== other);
            to.marks = dropExhibitMarks(to.marks, other);
          }
        if (!to.shown.includes(reading.id)) {
          to.shown.push(reading.id);
          if (real) {
            shownIn.set(reading.id, lastTurn);
            renderedAt.set(reading.id, clock());
          }
          // Its parts are listed once: not again if an early note did.
          if (real && !toldEarly.delete(reading.id))
            newlyShown.push(reading.id);
        }
        break;
      case "hide":
        if (reading.id === SCRATCH_ID) to.scratch = undefined;
        else to.shown = to.shown.filter((id) => id !== reading.id);
        // What was marked on it goes with it.
        to.marks = dropExhibitMarks(to.marks, reading.id);
        break;
      case "mark":
        to.marks = addMark(to.marks, reading.mark).book;
        if (real)
          for (const target of markTargets(reading.mark))
            if (!markedIn.has(target.exhibit))
              markedIn.set(target.exhibit, lastTurn);
        break;
      case "unmark":
        to.marks = clearMarks(to.marks, reading.id);
        break;
      case "board": {
        const change = reading.change;
        // A change that begins by clearing the board starts it over.
        const ops =
          change.ops[0]?.op === "clear"
            ? [...change.ops]
            : [...(to.scratch?.ops ?? []), ...change.ops];
        const elements = applyChange(
          to.scratch?.elements ?? [],
          change,
          "tutor",
        );
        to.scratch = {
          ops,
          elements,
          block: {
            kind: "board",
            alt: LIVE_SCRATCH_ALT,
            change: { ops },
          } as unknown as LiveViewExhibit["block"],
        };
        // A mark on an element the change took away goes with it.
        const left = new Set(elements.map((el) => el.id));
        to.marks = {
          made: to.marks.made,
          list: to.marks.list.filter((mark) =>
            markTargets(mark).every(
              (target) =>
                target.exhibit !== SCRATCH_ID ||
                !target.part ||
                left.has(target.part),
            ),
          ),
        };
        break;
      }
      case "covered":
        if (!to.covered.includes(reading.id)) {
          to.covered.push(reading.id);
          // The tutor is getting somewhere: not a monologue going nowhere.
          if (real) noEndings = 0;
        }
        if (reading.reason === "demonstrated") {
          const check = plan?.points.find(
            (point) => point.id === reading.id,
          )?.check;
          if (check && !to.checks[check]) {
            if (to.openCheck === check) leaveCheck(to);
            else if (!replay)
              to.checks[check] = { verdict: "skipped", at: clock() };
          }
        }
        // Teaching has moved past the open check: what comes next may give
        // its answer away, so it can no longer be answered or judged.
        if (to.openCheck && pastCheck(reading.id, to.openCheck)) {
          if (real) problems.push(checkLeftProblem(to.openCheck));
          leaveCheck(to);
        }
        break;
      case "practice":
        // The marker is retained in the transcript; it has no class-state
        // effect. The intake handoff pairs it with the learner's next turn.
        break;
      case "exchange":
        // The marker links the latest learner response to this point; it
        // adds evidence without judging the response.
        break;
      case "check":
        if (real && to.openCheck !== reading.id) {
          const held = checkHold(reading.id, to);
          if (held) {
            if (!problems.includes(held.problem)) problems.push(held.problem);
            heldNow = { exhibit: held.exhibit, reason: held.reason };
            break;
          }
        }
        if (to.openCheck !== reading.id) {
          // The tutor moved on from a check it left unanswered.
          leaveCheck(to);
          to.answered = false;
          if (real) clearCheckMarks(reading.id, to);
        }
        to.openCheck = reading.id;
        to.panel = panelOf(reading.id);
        break;
      case "slide":
        // Only an early note's copy of the books: the real ask starts when
        // the voice reaches the tag (`startSlide`), and a recording reads
        // its slide notes (`applySlideNote`).
        if (aheadOnly)
          to.making = [
            ...to.making,
            {
              id: reading.id,
              about: reading.ask,
              since: clock(),
              ...(to.making.length ? { queued: true } : {}),
            },
          ];
        break;
      case "slide-cancel":
        if (aheadOnly)
          to.making = to.making.filter((one) => one.id !== reading.id);
        break;
      case "verdict": {
        if (reading.value === "skipped") {
          leaveCheck(to);
          break;
        }
        // The first judgement stands: a check is never judged twice.
        const had = to.checks[reading.check];
        let value: "right" | "partly" | "wrong" = reading.value;
        if (real && (!had || had.verdict === "skipped")) {
          // The app's own verdict wins when the tutor's tag disagrees.
          const app = appVerdict.get(reading.check);
          if (app && app !== "ask" && app !== value) {
            host.log("live-verdict-override", {
              check: reading.check,
              tutor: value,
              app,
            });
            value = app;
          }
          appVerdict.delete(reading.check);
        }
        const support = real ? supportOf(reading.check) : undefined;
        if (!replay && (!had || had.verdict === "skipped"))
          to.checks[reading.check] = {
            verdict: value,
            ...(answers[reading.check]
              ? { answer: answers[reading.check] }
              : {}),
            at: clock(),
            ...(support ? { support } : {}),
          };
        to.openCheck = null;
        to.answered = false;
        to.panel = {
          ...(panelOf(reading.check) ?? {
            id: reading.check,
            kind: "short" as const,
          }),
          verdict: value,
        };
        break;
      }
      default:
        break;
    }
  }

  /** The books as they will stand once everything already written has been
   * said: the tags of the sentences still waiting for the voice, read into a
   * copy. A note sent early (while its reply is still being spoken) reports
   * this, so the tutor is not told that the tags it has just written did not
   * happen. `shows` are the exhibits those tags put on screen. */
  function ahead(): { books: Books; shows: string[] } {
    const next: Books = {
      ...books,
      shown: [...books.shown],
      covered: [...books.covered],
      checks: { ...books.checks },
    };
    const shows: string[] = [];
    for (const sentence of sentences.values()) {
      if (sentence.abandoned || sentence.turn > lastTurn) continue;
      for (const tag of sentence.tags) {
        if (sentence.fired.has(tag)) continue;
        const reading = interpretTag(tag, tagContext(next));
        if ("problem" in reading) continue;
        if (reading.kind === "show" && !next.shown.includes(reading.id))
          shows.push(reading.id);
        applyReading(reading, next, true);
      }
    }
    return { books: next, shows };
  }

  function onTag(tag: ReplyTag, at: number, afterPause = false) {
    const sentence = sentences.get(at) ?? enqueuing;
    if (!sentence || !topic) return;
    sentence.fired.add(tag);
    touch();
    if (!replay && cutTurns.has(sentence.turn)) return;
    const first = interpretTag(tag, tagContext());
    // A `<wait for>` naming a slide asked for in this class, which ended
    // (made or not) during this reply, before the voice reached the wait: a
    // good ending, not a mistake. A slide that ended before this reply began
    // is still a dropped tag (and the reply has no ending).
    // It is read as a recording reads it, and the wait then hands back at
    // once (`startWait`).
    const reading =
      !replay &&
      "problem" in first &&
      tag.name === "wait" &&
      tag.attrs.for !== undefined &&
      slideUsed.has(tag.attrs.for) &&
      !books.making.some((one) => one.id === tag.attrs.for) &&
      slideTurns.has(`${sentence.turn}:${tag.attrs.for}`)
        ? interpretTag(tag, tagContext(books, true))
        : first;
    if (replay) {
      if (!("problem" in reading)) applyReading(reading);
      render();
      return;
    }
    if ("problem" in reading) {
      // Told to the tutor once, in the next note.
      if (!problems.includes(reading.problem)) problems.push(reading.problem);
      host.log("live-tag-dropped", {
        turn: sentence.turn,
        tag: tag.name,
        why: "refused",
        detail: reading.problem.slice(0, 200),
      });
      // A board refused for any reason but an open check is drawn again.
      if (tag.name === "board" && !books.openCheck) boardRefused = true;
      return;
    }
    // E14, defence in depth: the relay already refuses these while a check is
    // open; anything that still reaches here is stripped and logged.
    if (frozen(reading, sentence.turn)) return;
    if (
      reading.kind === "check" &&
      !afterPause &&
      books.openCheck !== reading.id &&
      !checkHold(reading.id, books)
    ) {
      // E4: the question waits until the exhibit has had time to be read.
      const need = readNeed(reading.id);
      if (need && need.remainMs > 0 && player && !paused && !readHold) {
        player.pause();
        readHold = {
          id: reading.id,
          tag,
          at,
          since: now(),
          timer: setTimer(() => endReadHold(true, true), need.remainMs),
          ...need,
        };
        return;
      }
      if (need)
        host.log("live-check-pause", {
          check: reading.id,
          requiredMs: need.requiredMs,
          elapsedMs: need.elapsedMs,
          waitedMs: 0,
          reason: "none-needed",
        });
    }
    if (reading.kind === "mark") {
      // The page looks for what the mark points at before anything is
      // recorded: a part that is not drawn, or words that are not there, are
      // never guessed at. The tutor is told once.
      const found = view?.checkMark?.(reading.mark);
      // Not there; there more than once (quoted words that do not say which
      // place is meant are not drawn on the first); or there and still not
      // drawable (an arrow from a thing to itself). Each is dropped before
      // it reaches the books or the record, and the tutor is told why.
      const refused = found?.missing.length
        ? {
            why: "not-found",
            problems: [markNotFoundProblem(tag, found.missing)],
          }
        : found?.ambiguous.length
          ? {
              why: "ambiguous",
              problems: found.ambiguous.map((twice) =>
                markAmbiguousProblem(tag, twice.target, twice.count),
              ),
            }
          : found?.undrawable
            ? {
                why: "undrawable",
                problems: [markUndrawableProblem(tag, found.undrawable)],
              }
            : undefined;
      if (refused) {
        for (const problem of refused.problems)
          if (!problems.includes(problem)) problems.push(problem);
        host.log("live-tag-dropped", {
          turn: sentence.turn,
          tag: tag.name,
          why: refused.why,
          detail: (refused.problems[0] ?? "").slice(0, 200),
        });
        return;
      }
      host.log("live-mark", {
        turn: sentence.turn,
        kind: reading.mark.kind,
        targets: markTargets(reading.mark).length,
      });
    }
    let boardWithin: number | undefined;
    if (reading.kind === "board") {
      boardRefused = false;
      boardRedrawn = false;
      // The speech the drawing has: the rest of this sentence and the
      // queued ones of the turn up to the next that carries a board.
      let chars = Math.max(0, sentence.text.length - Math.max(0, tag.at));
      const later = [...sentences.entries()]
        .filter(([key]) => key > at)
        .sort((a, z) => a[0] - z[0]);
      for (const [, next] of later) {
        if (next.turn !== sentence.turn || next.abandoned) continue;
        if (next.tags.some((one) => one.name === "board")) break;
        chars += next.text.length;
      }
      if (chars > 0)
        boardWithin = Math.round(
          (chars / SPEECH_CHARS_PER_SECOND / (rate || 1)) * 1000,
        );
    }
    dirty = true;
    const attrs = { ...tag.attrs };
    if (reading.kind === "wait")
      ending = {
        turn: sentence.turn,
        kind: "wait",
        seconds: reading.seconds,
        ...(reading.slide ? { slide: reading.slide } : {}),
      };
    else if (reading.kind === "continue" || reading.kind === "end")
      ending = { turn: sentence.turn, kind: reading.kind, seconds: 0 };
    // The slide is asked for now that the voice has reached its tag; it is
    // kept with the point it serves, so a class picked up again knows it.
    else if (reading.kind === "slide")
      attrs.for = startSlide(reading, sentence.turn);
    else if (reading.kind === "slide-cancel") stopSlide(reading.id);
    else {
      const slideShown =
        reading.kind === "show" &&
        made.has(reading.id) &&
        !books.shown.includes(reading.id);
      // At most one made slide is up: a newer one takes the older's place.
      if (slideShown)
        for (const other of books.shown.filter((id) => made.has(id)))
          takeAway(other, "replaced");
      const slideHidden =
        reading.kind === "hide" &&
        made.has(reading.id) &&
        books.shown.includes(reading.id);
      heldNow = undefined;
      applyReading(reading);
      const heldHere = (() => heldNow)();
      if (heldHere) {
        cutHeld(sentence, tag, heldHere);
        return;
      }
      if (reading.kind === "board") {
        if (books.scratch && boardWithin !== undefined)
          books.scratch = { ...books.scratch, withinMs: boardWithin };
        host.log("live-board", {
          turn: sentence.turn,
          ops: reading.change.ops.length,
          elements: books.scratch?.elements.length ?? 0,
          ...(boardWithin !== undefined ? { withinMs: boardWithin } : {}),
        });
      }
      if (slideShown) slideUp.set(reading.id, sentence.turn);
      if (slideHidden) {
        slideUp.delete(reading.id);
        host.log("live-slide-gone", { id: reading.id, by: "tutor" });
      }
      if (reading.kind === "covered") movedOn(reading.id, sentence.turn);
    }
    // Kept as data where the voice was, so a replay does the same there.
    // A board change is kept as it was accepted (laid out and fitted), so a
    // recording draws the board that was drawn; one too long for the record
    // is kept as the tutor wrote it.
    const accepted =
      reading.kind === "board"
        ? JSON.stringify(reading.change)
        : reading.kind === "slide"
          ? reading.ask
          : undefined;
    const body =
      accepted !== undefined && accepted.length <= LIVE_LIMITS.boardBody
        ? accepted
        : tag.body;
    sentence.entry?.tags?.push({
      name: tag.name,
      attrs,
      at: sentence.entry.text ? tag.at : 0,
      ...(body !== undefined ? { body } : {}),
    });
    render();
  }

  // -----------------------------------------------------------------------
  // Slides made during the class
  // -----------------------------------------------------------------------

  /** The point in progress: the first the tutor has not covered, else the
   * last. */
  function pointInProgress(): string {
    const points = plan?.points ?? [];
    return (
      (
        points.find((p) => !books.covered.includes(p.id)) ??
        points[points.length - 1]
      )?.id ?? ""
    );
  }

  /** Writes a step of a slide down, as the app's own note. */
  function slideStep(id: string, state: LiveSlideState, t = clock()) {
    record1({
      t,
      role: "note",
      text: `Slide ${id}: ${state}.`,
      slide: { id, state },
    });
    dirty = true;
  }

  /** Reads one slide note into books: the one reading of a recording
   * (`booksAt`, `feedReplay`) and of a class picked up again
   * (`restoreBooks`, which passes `restoring`: what was on screen it takes
   * from the record, so a note never takes a slide away there). */
  function applySlideNote(entry: LiveLogEntry, to: Books, restoring = false) {
    const step = entry.role === "note" ? entry.slide : undefined;
    if (!step) return;
    const { id } = step;
    const notMaking = () =>
      (to.making = to.making.filter((one) => one.id !== id));
    const waiting = () =>
      (to.pending = [...to.pending.filter((p) => p.id !== id), { id }]);
    switch (step.state) {
      case "making":
        // A class picked up again whose slide was finished and kept, but
        // whose "ready" note was never saved (the page died first): it is
        // ready, not still being made.
        if (restoring && made.has(id)) {
          notMaking();
          if (!to.shown.includes(id)) waiting();
          break;
        }
        notMaking();
        to.making = [
          ...to.making,
          { id, about: made.get(id)?.about ?? "", since: entry.t },
        ];
        break;
      case "ready":
        notMaking();
        if (!to.shown.includes(id) && made.has(id)) waiting();
        break;
      case "failed":
        notMaking();
        break;
      case "gone":
        to.pending = to.pending.filter((p) => p.id !== id);
        if (restoring) break;
        to.shown = to.shown.filter((x) => x !== id);
        to.marks = dropExhibitMarks(to.marks, id);
        break;
    }
  }

  /** The class's made slides (from its record) and every exhibit that can
   * be put up: the plan's that are ready, and the made slides. */
  function takeExhibits(
    p: ClassPlan,
    rec: LiveClassRecord,
    urls: Map<string, string>,
  ): Set<string> {
    made = new Map((rec.made ?? []).map((slide) => [slide.id, slide]));
    madeExhibits.clear();
    const has = (id: string) => urls.has(id);
    return new Set([
      ...p.exhibits.filter((x) => exhibitReady(x, has)).map((x) => x.id),
      ...[...made.values()]
        .filter((x) => exhibitReady(x, has))
        .map((x) => x.id),
    ]);
  }

  /** What the log says of the class's slides: the ids asked for (never
   * asked again) and the point each served. */
  function takeSlideLedger(entries: readonly LiveLogEntry[]) {
    slideUsed = new Set(made.keys());
    slidePoints.clear();
    slideUp.clear();
    slideBlocked.clear();
    slideNews = freshNews();
    clearFailedCards();
    for (const entry of entries) {
      if (entry.role === "tutor")
        for (const tag of entry.tags ?? [])
          if (
            tag.name === "slide" &&
            tag.attrs.id &&
            tag.attrs.for &&
            (entry.cut === undefined || tag.at <= entry.cut)
          )
            slidePoints.set(tag.attrs.id, tag.attrs.for);
      const step = entry.role === "note" ? entry.slide : undefined;
      if (step?.state === "making") slideUsed.add(step.id);
    }
    // A made slide that is up has been up for a turn at least.
    for (const id of books.shown) if (made.has(id)) slideUp.set(id, -1);
  }

  const photoOf = (block: { kind: string }) => {
    const picture = (block as { picture?: { id?: unknown } }).picture;
    return block.kind === "photo" && typeof picture?.id === "string"
      ? picture.id
      : undefined;
  };

  /** A slide's line for the tutor: what it is and holds, with its parts
   * when they are asked for. */
  function slideReadyLine(
    id: string,
    withParts: boolean,
    at: Books = books,
  ): SlideReadyPart | undefined {
    const slide = made.get(id);
    const exhibit = exhibitOf(id);
    if (!slide || !exhibit) return undefined;
    const parts = withParts
      ? partsListing(DRAWING, [exhibit], PARTS_NOTE_BYTES)[0]?.parts
      : undefined;
    // A slide that is not up while a check is open cannot be put up until
    // the verdict (its show would be refused): the line says so.
    const blockedBy =
      at.openCheck && !at.shown.includes(id) ? at.openCheck : undefined;
    return {
      id,
      kind: slide.block.kind,
      ...(slide.title ? { title: slide.title } : {}),
      digest: exhibitDigest(slide, (pid) => pictureUrls.has(pid)),
      // Its checked facts: the tutor may state them as settled.
      ...(slide.facts.length ? { facts: [...slide.facts] } : {}),
      ...(blockedBy ? { blockedBy } : {}),
      ...(parts?.length ? { parts } : {}),
    };
  }

  /** What a note says of slides: the ones being made or waiting their
   * turn (every note), and, once each, those that are ready, those that
   * could not be made and those the learner put away. A slide told as ready
   * while a check held it back is told again, once, when the check is
   * closed. */
  function slideParts(at: Books): Partial<NoteParts> {
    const news = slideNews;
    slideNews = freshNews();
    const ready: SlideReadyPart[] = [];
    for (const id of news.ready) {
      const line = slideReadyLine(id, true, at);
      if (!line) continue;
      ready.push(line);
      // Its parts are told here: not again when it is put up.
      toldEarly.add(id);
      if (line.blockedBy) slideBlocked.add(id);
      else slideBlocked.delete(id);
    }
    if (!at.openCheck)
      for (const id of [...slideBlocked]) {
        slideBlocked.delete(id);
        if (
          ready.some((line) => line.id === id) ||
          !at.pending.some((p) => p.id === id) ||
          at.shown.includes(id)
        )
          continue;
        const line = slideReadyLine(id, false, at);
        if (line) ready.push(line);
      }
    const making: SlideMakingPart[] = at.making.map((one, i) => ({
      id: one.id,
      seconds: Math.max(0, Math.floor((clock() - one.since) / 1000)),
      ...(i > 0 ? { after: at.making[i - 1].id } : {}),
    }));
    return {
      ...(making.length ? { slideMaking: making } : {}),
      ...(ready.length ? { slideReady: ready } : {}),
      ...(news.failed.length
        ? {
            slideFailed: news.failed.map((failed) => ({
              ...failed,
              drawing: DRAWING,
            })),
          }
        : {}),
      ...(news.gone.length
        ? {
            slideGone: news.gone.map((id) => ({
              id,
              by: "learner" as const,
            })),
          }
        : {}),
    };
  }

  /** Asks for the slide a `<slide>` tag the voice has just reached wants:
   * made now, or after the slides asked for before it. Answers the point it
   * serves. */
  function startSlide(
    reading: Extract<TagReading, { kind: "slide" }>,
    turn: number,
  ): string {
    const point = reading.point ?? pointInProgress();
    if (!topic || !plan || !record) return point;
    const queued = slideJobs.length;
    const job: SlideJob = {
      id: reading.id,
      ask: reading.ask,
      because: reading.because,
      point,
      abort: new AbortController(),
      since: clock(),
      askedAt: now(),
      seq,
      ...(queued ? { queued: true } : {}),
    };
    slideJobs = [...slideJobs, job];
    slideUsed.add(job.id);
    slideTurns.add(`${turn}:${job.id}`);
    slidePoints.set(job.id, point);
    books.making = [
      ...books.making.filter((one) => one.id !== job.id),
      {
        id: job.id,
        about: reading.ask,
        since: job.since,
        ...(queued ? { queued: true } : {}),
      },
    ];
    slideStep(job.id, "making");
    host.log("live-slide-asked", {
      turn,
      id: job.id,
      ...(queued ? { queued } : {}),
    });
    nextSlide();
    return point;
  }

  /** Starts making the first slide asked for, if it is not being made yet.
   * Slides are made one after another, never side by side: the relay runs
   * at most three calls at once for everything the app asks of it (a
   * slide's figure is a second call), a call held back there streams
   * nothing, so the learner would see no progress, and each slide is written
   * knowing the ones made before it, so it never repeats them. */
  function nextSlide() {
    const job = slideJobs[0];
    const t = topic;
    const p = plan;
    const rec = record;
    if (!job || job.startedAt !== undefined || !t || !p || !rec) return;
    if (job.seq !== seq) return;
    job.startedAt = now();
    books.making = books.making.map((one) =>
      one.id === job.id && one.queued
        ? { id: one.id, about: one.about, since: one.since }
        : one,
    );
    // One that waited its turn says how long it waited.
    if (job.queued)
      host.log("live-slide-started", {
        id: job.id,
        waitedMs: Math.round(job.startedAt - job.askedAt),
      });
    // A one-off lesson has no note: it is not part of the learner's path.
    const note = isQuickTopicKey(topicKey(t))
      ? undefined
      : host.intake.note(topicKey(t));
    const words = learnerWords(note);
    const profile =
      note?.state === "ready" && note.profile ? note.profile : undefined;
    const style = host.learnerStyle?.();
    const heard = log.flatMap((entry) =>
      entry.role === "note"
        ? []
        : [
            {
              role: entry.role as "tutor" | "learner",
              text: entry.role === "tutor" ? heardOf(entry) : entry.text,
            },
          ],
    );
    const input: MakeSlideInput = {
      id: job.id,
      topic: t,
      plan: p,
      point: job.point,
      ask: { brief: job.ask, because: job.because },
      question: heard
        .filter((turn) => turn.role === "learner")
        .slice(-3)
        .map((turn) => turn.text),
      recent: heard,
      // What is up, then the slides made earlier and put away.
      onScreen: [
        ...books.shown,
        ...[...made.keys()].filter((id) => !books.shown.includes(id)),
      ].flatMap((id) => exhibitOf(id) ?? []),
      asked: [
        ...Object.keys(books.checks),
        ...(books.openCheck ? [books.openCheck] : []),
      ],
      learner: {
        ...(words ? { words } : {}),
        ...(profile ? { profile } : {}),
        ...(style ? { style } : {}),
      },
      hasPicture: (id) => pictureUrls.has(id),
      curriculum: isQuickTopicKey(topicKey(t)) ? "" : host.curriculum(t.track),
      rowKey: rec.key,
    };
    const mine = seq;
    const failed = (error: unknown) => {
      if (!slideJobs.includes(job) || mine !== seq) return;
      endSlide(job, error instanceof LiveSlideError ? error.code : "FAILED");
    };
    try {
      (host.makeSlide ?? makeSlide)(
        {
          request: host.request,
          ...(host.picture ? { picture: host.picture } : {}),
          log: host.log,
          store: host.store,
        },
        input,
        {
          signal: job.abort.signal,
          now: clock,
        },
      ).then((slide) => void slideReady(job, slide, mine), failed);
    } catch (error) {
      failed(error);
    }
  }

  /** Lets go of the photo of a slide that is not kept. */
  function discardSlide(slide: LiveMadeSlide) {
    const id = photoOf(slide.block);
    if (id)
      void host.store
        .deletePicture(id)
        .catch((error: unknown) =>
          host.log("live-slide-picture-clean-failed", String(error)),
        );
  }

  /** A slide is made: it is kept with the class and waits for the tutor to
   * put it up (the tutor is told now if it is waiting for it, else in its
   * next note), and the next slide asked for is started. */
  async function slideReady(job: SlideJob, slide: LiveMadeSlide, mine: number) {
    const stale = () => !slideJobs.includes(job) || mine !== seq;
    if (stale()) return discardSlide(slide);
    const pid = photoOf(slide.block);
    if (pid && !pictureUrls.has(pid)) {
      let blob: Blob | undefined;
      try {
        blob = (await host.store.loadPictures([pid])).get(pid);
      } catch (error) {
        host.log("live-pictures-read-failed", String(error).slice(0, 200));
      }
      if (stale()) return discardSlide(slide);
      if (!blob) {
        discardSlide(slide);
        return endSlide(job, "FAILED");
      }
      pictureUrls.set(pid, objectUrl.create(blob));
    }
    slideJobs = slideJobs.filter((one) => one !== job);
    made.set(slide.id, slide);
    readyExhibits.add(slide.id);
    books.making = books.making.filter((one) => one.id !== slide.id);
    books.pending = [
      ...books.pending.filter((p) => p.id !== slide.id),
      { id: slide.id },
    ];
    slideStep(slide.id, "ready");
    slideNews.ready.push(slide.id);
    host.log("live-slide-ready", {
      id: slide.id,
      ms: Math.round(now() - (job.startedAt ?? job.askedAt)),
      kind: slide.block.kind,
    });
    // Saved once, now: the slide is part of the class's record.
    void checkpoint({ made: [...made.values()] });
    nextSlide();
    slideSettled(slide.id);
    render();
  }

  /** A slide ended unmade: written down, the tutor told, and, when it could
   * not be made, its place says so for a few seconds; the next slide asked
   * for is started. A slide somebody stopped (`STOPPED`: the learner's Stop
   * or Pause) just goes: nothing failed. `by` "class" (the class itself is
   * going) shows nothing; `by` "tutor" (its own `<hide>` while it was being
   * made or waiting) shows nothing and tells the tutor nothing: it chose to
   * drop it. `settle` false: the caller tells the waiting tutor itself. */
  function endSlide(
    job: SlideJob,
    code: LiveSlideCode,
    by: "learner" | "class" | "tutor" = "learner",
    next = true,
    settle = true,
  ) {
    slideJobs = slideJobs.filter((one) => one !== job);
    books.making = books.making.filter((one) => one.id !== job.id);
    slideStep(job.id, "failed");
    if (by !== "tutor")
      slideNews.failed.push({ id: job.id, why: SLIDE_WHY[code] });
    host.log("live-slide-failed", {
      id: job.id,
      code,
      ms: Math.round(now() - (job.startedAt ?? job.askedAt)),
      ...(job.startedAt === undefined ? { queued: true } : {}),
      ...(by === "tutor" ? { by } : {}),
    });
    if (next) nextSlide();
    // The class going is not drawn again here; the tutor's own drop takes
    // the card away at once.
    if (by === "class") return;
    if (by === "tutor") return render();
    if (code !== "STOPPED") {
      const mine = seq;
      const card = {
        id: job.id,
        timer: setTimer(() => {
          if (mine !== seq) return;
          failedCards = failedCards.filter((one) => one !== card);
          render();
        }, LIVE_SLIDE_FAILED_MS),
      };
      failedCards = [...failedCards.filter((one) => one.id !== job.id), card];
    }
    if (settle) slideSettled(job.id);
    render();
  }

  /** Stops slide `id`, being made or waiting its turn, for the tutor (its
   * `<hide>`). */
  function stopSlide(id: string) {
    const job = slideJobs.find((one) => one.id === id);
    if (!job) return;
    job.abort.abort();
    endSlide(job, "STOPPED", "tutor");
  }

  /** Stops every slide being made or waiting: the learner pressed Stop or
   * paused the class (`learner`), or the class itself is going (`class`). */
  function stopSlides(by: "learner" | "class") {
    const jobs = slideJobs;
    slideJobs = [];
    const stopped = new Set(jobs.map((job) => job.id));
    books.making = books.making.filter((one) => !stopped.has(one.id));
    for (const job of jobs) {
      job.abort.abort();
      endSlide(job, "STOPPED", by, false, false);
    }
    // Only now is the tutor told, so one note says all of them.
    if (by === "learner") for (const job of jobs) slideSettled(job.id);
  }

  function clearFailedCards() {
    for (const card of failedCards) clearTimer(card.timer);
    failedCards = [];
  }

  /** A slide has ended one way or the other. The tutor is told at once
   * when it was waiting for it, and also when it was waiting for the
   * learner who is doing nothing yet (not answering a check, not speaking or
   * typing): they would otherwise sit looking at a finished card. */
  function slideSettled(id: string) {
    if (!waiting || !live() || paused) return;
    const idle =
      waiting.slide === undefined &&
      !books.openCheck &&
      !hearing &&
      !transcribing &&
      now() - typedAt > SLIDE_TYPING_QUIET_MS;
    if (waiting.slide !== id && !idle) return;
    stopWaiting();
    setPhase("thinking");
    send({ ...held });
    held = {};
  }

  /** Takes a made slide off the stage (or its card, while it waits to be
   * put up), by the learner, for a newer one, or because teaching moved on. */
  function takeAway(id: string, by: "learner" | "replaced" | "moved-on") {
    if (!books.shown.includes(id) && !books.pending.some((p) => p.id === id))
      return;
    books.shown = books.shown.filter((x) => x !== id);
    books.marks = dropExhibitMarks(books.marks, id);
    books.pending = books.pending.filter((p) => p.id !== id);
    slideBlocked.delete(id);
    slideUp.delete(id);
    slideStep(id, "gone");
    // The tutor is told the learner put it away, so it does not talk on
    // about a slide that is no longer there.
    if (by === "learner") slideNews.gone.push(id);
    host.log("live-slide-gone", { id, by });
    render();
  }

  /** The tutor covered point `covered` in `turn`: a made slide that served
   * an earlier point, and has been up for a whole turn, has done its work. */
  function movedOn(covered: string, turn: number) {
    const order = (plan?.points ?? []).map((p) => p.id);
    const at = order.indexOf(covered);
    const past = (id: string) => {
      const served = order.indexOf(slidePoints.get(id) ?? "");
      return served >= 0 && at > served;
    };
    for (const id of books.shown.filter((x) => made.has(x))) {
      const since = slideUp.get(id);
      if (since !== undefined && turn > since && past(id))
        takeAway(id, "moved-on");
    }
    for (const one of books.pending.filter((p) => past(p.id)))
      takeAway(one.id, "moved-on");
  }

  // -----------------------------------------------------------------------
  // Speech
  // -----------------------------------------------------------------------

  /** The line being said has been left: it goes into the record. */
  function commitSpeaking() {
    const done = speaking;
    speaking = undefined;
    if (!done?.entry || replay) return;
    seal(done.entry);
    // The tutor's next note says what the learner heard of an opener line.
    if (done.entry.opener) noteOpenerHeard(done.entry);
    // A line that was cut short held back what the learner said after it.
    if (done.entry.cut !== undefined) void checkpoint();
  }

  /** Keeps the part of an opener line that was actually heard for the next
   * note to the tutor; nothing when none of it was. Once per line. */
  function noteOpenerHeard(entry: LiveLogEntry) {
    if (openerNoted.has(entry)) return;
    openerNoted.add(entry);
    const heard = heardOf(entry).trim();
    if (heard) openerSaid = heard;
  }

  /** A sentence after the one that failed is sounding: the voice is back. */
  function soundBack(state: LivePlayerState) {
    if (
      !voiceFailed ||
      state.phase !== "speaking" ||
      state.silent ||
      !(state.time > 0) ||
      (state.sentence ?? -1) <= voiceFailedAt
    )
      return;
    voiceFailed = false;
  }

  function onPlayerState(state: LivePlayerState) {
    if (!topic) return;
    if (speaking && state.sentence !== speaking.index) commitSpeaking();
    mic?.setPlaying(
      state.phase === "speaking" && !state.silent && voiceOn && voiceAvailable,
    );
    if (state.failures > voiceFailures) {
      // A clip could not be had or played: the class goes on in captions,
      // and the screen says so.
      voiceFailures = state.failures;
      voiceFailedAt = state.sentence ?? voiceFailedAt;
      voiceFailed = true;
      if (!voiceFailureLogged) {
        voiceFailureLogged = true;
        host.log("live-voice-failed", {
          code: voiceErrorCode ?? "PLAYBACK",
          ...(state.lastFailure ? { reason: state.lastFailure } : {}),
        });
      }
      render();
    } else soundBack(state);
  }

  function onSentenceStart(at: number) {
    const sentence = sentences.get(at) ?? enqueuing;
    if (!sentence || !topic || !player) return;
    touch();
    clearHint();
    speaking = {
      ...sentence,
      index: at,
      before: player.spokenSoFar().length,
    };
    if (sentence.filler) {
      // Not teaching: no line in the record, nothing in the conversation,
      // and the class stays in the phase it is in.
      sentences.set(at, sentence);
      render();
      return;
    }
    if (replay) {
      const entry = replay.entries[sentence.replayAt ?? -1];
      if (entry) {
        replay.position = entry.t;
        addToTranscript(books, entry);
      }
      render();
      return;
    }
    const entry: LiveLogEntry = {
      t: clock(),
      role: "tutor",
      text: sentence.text,
      ...(sentence.opener ? { opener: true } : {}),
      tags: [],
    };
    sentence.entry = entry;
    speaking.entry = entry;
    sentences.set(at, sentence);
    record1(entry);
    addToTranscript(books, entry);
    const turn = turns.get(sentence.turn);
    if (turn && !sentence.opener && !turn.firstAudio && sentence.text.trim()) {
      turn.firstAudio = true;
      host.log("live-first-audio", {
        turn: turn.id,
        ms: Math.round(now() - turn.sentAt),
      });
    }
    // The typed gates (no-ops for a plan with no authored check).
    checkLeak(sentence, at);
    lintDeixis(sentence, at);
    if (!sentence.opener && sentence.text.trim() && authoredPlan())
      host.log("live-sentence", {
        turn: sentence.turn,
        index: at,
        words: sentence.text.trim().split(/\s+/).length,
        text: sentence.text.trim().slice(0, 200),
      });
    // It is answering: it has been told what the learner heard before.
    if (!sentence.opener) waited = [];
    // The tutor has the floor: what was being heard is no longer shown.
    partial = "";
    if (sentence.text.trim()) waitLine = undefined;
    if (waiting) stopWaiting();
    if (!paused && phase !== "teaching" && sentence.text.trim())
      setPhase("teaching");
    if (!record?.startedAt && record) {
      const startedAt = new Date().toISOString();
      void checkpoint({ startedAt });
    } else if (sinceCheckpoint >= CHECKPOINT_EVERY) void checkpoint();
    maybePrefetch();
    render();
  }

  function onCut(at: number, heardChars: number) {
    const sentence = sentences.get(at);
    if (sentence?.filler) return;
    if (sentence?.entry) sentence.entry.cut = heardChars;
    const last = books.transcript[books.transcript.length - 1];
    if (!replay && last?.role === "tutor") last.cut = true;
  }

  /** `silent`: the sentences run on the clock, with no voice. */
  function makePlayer(silent = false) {
    endReadHold(false, false);
    player?.destroy();
    sentences.clear();
    speaking = undefined;
    voiceFailed = false;
    voiceFailures = 0;
    voiceFailedAt = -1;
    voiceErrorCode = undefined;
    const voice = host.voice ?? ownedVoice;
    const voiceId = classVoiceId;
    playerVoice = silent ? undefined : voiceId;
    player = (host.createPlayer ?? createLivePlayer<ReplyTag>)({
      ...(voiceAvailable && voice && !silent
        ? {
            speak: async (text: string, signal: AbortSignal) => {
              try {
                const clip = await voice.speak(text, signal, voiceId);
                return { url: clip.url, alignment: clip.alignment };
              } catch (error) {
                if (!signal.aborted) voiceErrorCode = codeOf(error);
                throw error;
              }
            },
          }
        : {}),
      ...(view ? { audio: view.audio } : {}),
      now,
      setTimer,
      clearTimer,
      onState: onPlayerState,
      onTag,
      onSentenceStart,
      onCut,
      onIdle: () => (replay ? feedReplay() : settle()),
      rate,
      muted: !voiceOn,
    });
  }

  function enqueue(
    said: Pick<Sentence, "turn" | "text" | "replayAt" | "opener" | "filler">,
    tags: readonly ReplyTag[],
  ) {
    if (!player) return;
    const sentence: Sentence = { ...said, tags, fired: new Set() };
    enqueuing = sentence;
    const at = player.enqueue({ text: sentence.text, tags });
    enqueuing = undefined;
    if (at >= 0 && !sentences.has(at)) sentences.set(at, sentence);
  }

  // -----------------------------------------------------------------------
  // Waiting lines
  // -----------------------------------------------------------------------

  /** Says a waiting line through the class's own queue, as a reply of its
   * own: what was heard of the tutor never includes it, and the tutor's next
   * words queue behind it. */
  function sayWaiting(text: string) {
    waitLine = text;
    enqueue({ turn: 0, text, filler: true }, []);
    player?.endOfReply();
    render();
  }

  /** The tutor covers a preparation: one line now (on screen at once, spoken
   * as soon as a voice is drawn), and one more only if it runs long. Answers
   * the voice drawn, which the class being written then keeps. With no voice
   * the lines run silently: never one voice and then another. */
  function beginWaiting(
    mine: number,
    avoid: (string | undefined)[],
  ): Promise<{ voiceId: string } | undefined> {
    if (waitRun?.seq === mine) return waitRun.drawn;
    endWaiting();
    const abort = new AbortController();
    const line = pickLine(LIVE_PREPARING_LINES);
    waitLine = line;
    waited = [line];
    const run = {
      seq: mine,
      drawn: drawVoice(avoid, abort.signal),
      abort,
      ready: false,
    };
    waitRun = run;
    void run.drawn.then((voiced) => {
      if (waitRun !== run || mine !== seq || phase !== "preparing") return;
      classVoiceId = voiced?.voiceId;
      makePlayer(!classVoiceId);
      run.ready = true;
      if (waitLine) sayWaiting(waitLine);
    });
    checkInTimer = setTimer(() => {
      checkInTimer = undefined;
      if (waitRun !== run || mine !== seq || phase !== "preparing") return;
      const more = pickLine(LIVE_CHECK_IN_LINES);
      waited.push(more);
      if (run.ready) return sayWaiting(more);
      waitLine = more;
      render();
    }, LIVE_CHECK_IN_MS);
    render();
    return run.drawn;
  }

  /** The preparation is over: nothing more is added to its lines. */
  function settleWaiting() {
    if (checkInTimer !== undefined) clearTimer(checkInTimer);
    checkInTimer = undefined;
    waitRun = undefined;
  }

  /** Whether the player holds anything besides waiting lines: the sentence it
   * is on, loading or being said, or one queued behind it. */
  function holdsTeaching({ phase: voice, sentence }: LivePlayerState) {
    return (
      voice !== "idle" &&
      sentence !== undefined &&
      [...sentences].some(
        ([at, one]) =>
          !one.filler && (at === sentence || (at > sentence && !one.abandoned)),
      )
    );
  }

  /** There is nothing left to wait for (cancelled, failed, closed): a
   * waiting line still being said, or about to be, stops at once. */
  function endWaiting() {
    const run = waitRun;
    settleWaiting();
    run?.abort.abort();
    waitLine = undefined;
    const state = player?.state();
    if (
      player &&
      (run ||
        speaking?.filler ||
        (state!.phase !== "idle" && !holdsTeaching(state!)))
    ) {
      player.destroy();
      player = undefined;
      speaking = undefined;
      sentences.clear();
    }
  }

  // -----------------------------------------------------------------------
  // Turns
  // -----------------------------------------------------------------------

  const live = () =>
    !!topic &&
    !replay &&
    (phase === "teaching" ||
      phase === "listening" ||
      phase === "thinking" ||
      phase === "check" ||
      phase === "paused");

  /** Sends the tutor a note. Everything it always needs to know (the time,
   * what is on screen, what is left) is added here. */
  function send(parts: NoteParts, early = false) {
    if (!plan) return;
    if (parts.learner) {
      boardRefused = false;
      boardRedrawn = false;
    }
    const said = problems.splice(0);
    // A note that goes out while its reply is still being said describes
    // the class as that reply leaves it.
    const view = early ? ahead() : { books, shows: [] };
    const at = view.books;
    // E10: the learner took a turn, or the tutor has had three stretches in
    // a row with none.
    const learnerTurn = !!(parts.learner || parts.checkAnswer);
    if (learnerTurn) {
      stretchesSince = 0;
      speechTries.clear();
    }
    const handBack = !replay && !learnerTurn && stretchesSince >= 3;
    const screen = screenOf(at);
    for (const id of view.shows) toldEarly.add(id);
    const fresh = [...newlyShown.splice(0), ...view.shows].filter(
      (id, i, all) => at.shown.includes(id) && all.indexOf(id) === i,
    );
    const rest: NoteParts = {
      elapsedMs: clock(),
      timeLeft: Math.ceil(plan.minutes - clock() / 60_000),
      uncovered: plan.points
        .map((p) => p.id)
        .filter((id) => !at.covered.includes(id)),
      onScreen: at.shown,
      ...(at.scratch ? { scratchBoard: true } : {}),
      marks: at.marks.list.length,
      openCheck: at.openCheck,
      checksLeft: plan.checks
        .map((c) => c.id)
        .filter((id) => !at.checks[id] && id !== at.openCheck),
      ...(said.length ? { problems: said } : {}),
      // Told once: the tutor knows what the learner heard before its reply.
      ...(openerSaid ? { openerSaid } : {}),
      ...(waited.length ? { waited: waited.join(" ") } : {}),
      ...slideParts(at),
      ...(screen ? { screen } : {}),
      ...(handBack ? { handBack: true } : {}),
      ...parts,
    };
    openerSaid = "";
    const note = formatNote({
      ...rest,
      // Each exhibit's list is capped (a step-through figure names every
      // cell of every step), and all of them together are kept inside what
      // is left of the note: the relay refuses a note that is too long.
      newlyShown: partsListing(
        DRAWING,
        fresh.flatMap((id) => exhibitOf(id) ?? []),
        partsRoom(formatNote(rest)),
      ),
    });
    const turn: Turn = {
      id: ++turnSeq,
      note,
      abort: new AbortController(),
      retried: false,
      busyTries: 0,
      sentAt: now(),
      enqueued: 0,
      sawContinue: false,
      firstAudio: false,
    };
    lastTurn = turn.id;
    for (const one of [...at.making, ...books.making])
      slideTurns.add(`${turn.id}:${one.id}`);
    ending = undefined;
    prefetch = undefined;
    turns.set(turn.id, turn);
    // Only the turns whose sentences may still be said are kept.
    for (const id of turns.keys()) if (id < turn.id - 3) turns.delete(id);
    startTurn(turn);
  }

  /** How many bytes of parts lists a note that is otherwise `note` can take. */
  const partsRoom = (note: string) =>
    Math.max(
      0,
      Math.min(
        PARTS_NOTE_BYTES,
        NOTE_BYTES_MAX - 400 - new TextEncoder().encode(note).length,
      ),
    );

  /**
   * A note for a session that was started again. Such a session is built
   * from the plan and the words that were spoken, so it has never been told
   * the parts of what is on screen, what is on the scratch board or what it
   * named its marks, and without them it can only guess at names or stop
   * drawing. They are added to the first note it gets.
   */
  function retold(note: string): string {
    const listed = (id: string) => note.includes(`[parts of ${id}:`);
    const exhibits = [
      ...books.shown.flatMap((id) => exhibitOf(id) ?? []),
      ...(books.scratch
        ? [{ id: SCRATCH_ID, block: books.scratch.block } as PlanExhibit]
        : []),
    ].filter((exhibit) => !listed(exhibit.id));
    const named = books.marks.list.flatMap((mark) =>
      mark.id ? [mark.id] : [],
    );
    // The slides made in this class: it has never been told them. Their
    // parts come with them when they are up; one put up later lists its
    // parts then.
    const ready = [...made.values()]
      .filter((slide) => !note.includes(`[slide ${slide.id} is ready`))
      .flatMap((slide) => {
        const line = slideReadyLine(slide.id, false);
        return line ? [formatNote({ slideReady: line })] : [];
      });
    for (const id of made.keys())
      if (!books.shown.includes(id)) toldEarly.delete(id);
    const more = [
      ...ready,
      formatNote({
        ...(named.length
          ? { marks: books.marks.list.length, markIds: named }
          : {}),
        newlyShown: partsListing(DRAWING, exhibits, partsRoom(note)),
      }),
    ]
      .filter(Boolean)
      .join("\n");
    if (!more) return note;
    // The line that counts the marks is said once, with their names. (A
    // learner's words are one quoted line that begins "Learner", so no
    // line of theirs can be taken for it.)
    const lines = note
      .split("\n")
      .filter(
        (line) => !named.length || !/^\[marks on screen: \d+\]$/.test(line),
      );
    // With the class's other standing lines: before what the learner said,
    // or before the closing line when they said nothing.
    const said = lines.findIndex((line) => !line.startsWith("["));
    const where =
      said >= 0
        ? said
        : lines[lines.length - 1] === "[carry on]"
          ? lines.length - 1
          : lines.length;
    return [...lines.slice(0, where), more, ...lines.slice(where)].join("\n");
  }

  function startTurn(turn: Turn) {
    if (restarting) {
      // The relay refuses a turn while the session starts again. The newest
      // one asked for is sent when it has.
      pendingTurn = turn;
      return;
    }
    if (!session || session.dead) {
      void reconnect(turn);
      return;
    }
    if (retell) {
      retell = false;
      turn.note = retold(turn.note);
    }
    const mine = seq;
    gen = turn;
    turn.sentAt = now();
    touch();
    const current = () => mine === seq && gen === turn;
    client
      .turn(session.id, turn.note, {
        signal: turn.abort.signal,
        onEvent: (event) => {
          if (current()) onEvent(turn, event);
        },
      })
      .then(
        (done) => {
          if (current()) turnDone(turn, done);
        },
        (error: unknown) => {
          if (current() && !turn.abort.signal.aborted) turnFailed(turn, error);
        },
      );
  }

  function onEvent(turn: Turn, event: LiveEvent) {
    touch();
    lastContact = now();
    if (cutTurns.has(turn.id)) return;
    if (event.type === "unknown") {
      problems.push(unknownProblem(event.raw));
      return;
    }
    const tags = event.type === "say" ? event.tags : [{ ...event.tag, at: 0 }];
    if (tags.some((tag) => tag.name === "continue")) turn.sawContinue = true;
    let text = event.type === "say" ? event.text : "";
    let kept: readonly ReplyTag[] = tags;
    if (text) {
      const slips = spokenProblems(text);
      if (slips.length) {
        // Not said, and not asked for again: the tutor is told once, with
        // the tags that went with it. How the reply hands back survives, and
        // so does a verdict: it judges the learner's answer, not this
        // sentence, and the sentences after it (which may say the right
        // answer) must not be spoken with the check still open. Nothing else
        // on a sentence nobody heard may happen.
        const stays = (tag: ReplyTag) =>
          FLOW_TAGS.has(tag.name) || tag.name === "verdict";
        problems.push(
          droppedSentenceProblem(
            slips,
            tags.filter((tag) => !stays(tag)),
          ),
        );
        host.log("live-sentence-dropped", { turn: turn.id });
        text = "";
        kept = tags.filter(stays).map((tag) => ({ ...tag, at: 0 }));
        if (!kept.length) return;
      }
    }
    // E11: while a check is open, a sentence that gives it away is not said.
    if (text && !replay && authoredPlan()) {
      const filtered = filterSpeech(turn, kept, text);
      if (filtered === "stop") return;
      if (filtered) {
        text = filtered.text;
        kept = filtered.kept;
      }
    }
    if (text) {
      if (lastStretch.turn !== turn.id)
        lastStretch = { turn: turn.id, sentences: [] };
      lastStretch.sentences.push(text);
    }
    turn.enqueued++;
    enqueue({ turn: turn.id, text }, kept);
  }

  function turnDone(turn: Turn, done: LiveTurnDone) {
    gen = undefined;
    waited = [];
    lastContact = now();
    host.log("live-turn", {
      turn: turn.id,
      outcome: "done",
      ms: Math.round(done.ms),
      firstSayMs: done.firstSayMs === null ? null : Math.round(done.firstSayMs),
      sentences: turn.enqueued,
      retried: turn.retried,
    });
    if (turn.sawContinue && !cutTurns.has(turn.id)) prefetch = turn.id;
    // E10: a stretch is over; the fourth with no learner turn was missed.
    if (!replay) {
      stretchesSince++;
      if (stretchesSince >= 4)
        host.log("live-handback-missed", {
          turn: turn.id,
          stretches: stretchesSince,
        });
      if (authoredPlan() && lastStretch.turn === turn.id)
        host.log("live-stretch", {
          turn: turn.id,
          sentences: lastStretch.sentences.length,
          words: lastStretch.sentences.join(" ").trim().split(/\s+/).length,
          stretches: stretchesSince,
        });
    }
    touch();
    player?.endOfReply();
    maybePrefetch();
    settle();
  }

  /** Asks for the next stretch while this one is still being said, so the
   * voice never waits on the tutor between them. */
  function maybePrefetch() {
    if (
      prefetch === undefined ||
      prefetch !== lastTurn ||
      gen ||
      restarting ||
      paused ||
      !live() ||
      !player ||
      carryOns >= LIVE_CARRY_ON_MAX
    )
      return;
    const state = player.state();
    if (state.phase === "idle" || state.queued >= LIVE_PREFETCH_BELOW) return;
    carryOn(true);
  }

  /** Asks for the next stretch; `early` while this one is still being said. */
  function carryOn(early = false, noise = false) {
    if (carryOns >= LIVE_CARRY_ON_MAX) {
      // Never an unbounded monologue: the class stops and waits instead.
      host.log("live-forced-wait", { after: "carry-on", turns: carryOns });
      startWait(WAIT.fallback);
      return;
    }
    carryOns++;
    send(
      {
        ...held,
        ...(held.interrupted && noise ? { noise: true } : {}),
        carryOn: true,
      },
      early,
    );
    held = {};
  }

  /** Everything written has been said: decide what happens next. */
  function settle() {
    if (!live() || gen || restarting || paused || waiting || !player) return;
    if (player.state().phase !== "idle") return;
    if (hearing || transcribing) return;
    const end = ending?.turn === lastTurn ? ending : undefined;
    ending = undefined;
    void checkpoint();
    if (end?.kind === "end") return finish();
    // A check was held and its question cut: the tutor is asked again at
    // once, with the held note (once; a second hold just ends the stretch).
    if (reAskNow) {
      reAskNow = false;
      heldEnd = false;
      setPhase("thinking");
      carryOn();
      return;
    }
    if (heldEnd) {
      heldEnd = false;
      return startWait(WAIT.fallback);
    }
    // A stretch said to its end with no hold: the next hold is asked about.
    heldRun = false;
    // A board the tutor drew was refused: it is told at once, once, so it
    // draws it again while the class is still looking at the slide.
    if (
      boardRefused &&
      !boardRedrawn &&
      !(end?.kind === "wait" && end.slide !== undefined)
    ) {
      boardRefused = false;
      boardRedrawn = true;
      host.log("live-board-redraw", { turn: lastTurn });
      setPhase("thinking");
      carryOn();
      return;
    }
    if (end?.kind === "wait") return startWait(end.seconds, end.slide);
    if (!end) {
      // A reply that hands back in no way is taken as a carry-on, but not
      // again and again.
      noEndings++;
      if (noEndings >= LIVE_NO_ENDING_MAX) {
        host.log("live-forced-wait", { after: "no-ending", turns: noEndings });
        noEndings = 0;
        return startWait(WAIT.fallback);
      }
    }
    setPhase("thinking");
    carryOn();
  }

  function clearSilenceTimer() {
    if (silenceTimer !== undefined) clearTimer(silenceTimer);
    silenceTimer = undefined;
  }

  function stopWaiting() {
    if (waiting?.timer !== undefined) clearTimer(waiting.timer);
    waiting = undefined;
  }

  function startWait(seconds: number, slide?: string, stop = false) {
    stopWaiting();
    if (!paused) clockRun();
    // The slide it was to wait for is already made (or not): the tutor is
    // told at once instead.
    if (slide !== undefined && !books.making.some((one) => one.id === slide)) {
      setPhase("thinking");
      send({ ...held });
      held = {};
      return;
    }
    const from = now();
    waiting = {
      seconds,
      timer: setTimer(() => waitOver(seconds, slide, stop), seconds * 1000),
      until: from + seconds * 1000,
      // However long they type, a wait ends: at most WAIT.max more.
      cap: from + (seconds + WAIT.max) * 1000,
      ...(slide !== undefined ? { slide } : {}),
      ...(stop ? { stop } : {}),
    };
    setPhase(books.openCheck ? "check" : "listening");
  }

  /** The learner is typing: they are not silent. The wait starts over (up
   * to its cap) and is not counted as unanswered. */
  function typing() {
    typedAt = now();
    endReadHold(true, true);
    const wait = waiting;
    if (!wait || !live() || paused) return;
    if (wait.slide === undefined && !wait.stop) {
      // A tutor's wait never runs out; the clock is only running again.
      clockRun();
      return;
    }
    const until = Math.min(now() + wait.seconds * 1000, wait.cap);
    if (until <= wait.until) return;
    if (wait.timer !== undefined) clearTimer(wait.timer);
    wait.until = until;
    wait.timer = setTimer(
      () => waitOver(wait.seconds, wait.slide, wait.stop === true),
      until - now(),
    );
  }

  function waitOver(seconds: number, slide?: string, stop = false) {
    if (slide === undefined && !stop) {
      // The tutor asked and waits for the answer for as long as it takes:
      // no note, no silence count. Only the class clock stops, and the
      // learner's return (speech, typing, an answer) runs it again. The
      // wait itself, the listener and the mic are left as they are.
      if (waiting) waiting.timer = undefined;
      if (live() && !paused) clockHalt();
      return;
    }
    waiting = undefined;
    if (!live() || paused) return;
    if (slide !== undefined) {
      // Waiting for a slide is not the learner being silent.
      setPhase("thinking");
      send({ ...held });
      held = {};
      return;
    }
    silences++;
    host.log("live-silence", { waits: silences, seconds });
    if (silences >= LIVE_SILENCES_MAX) {
      // Three waits nobody answered: stop spending until the learner is back.
      paused = "silence";
      // The microphone and the local detector stay on (speech resumes the
      // class), but an idle recogniser socket is not kept open for ever.
      clearSilenceTimer();
      const mine = seq;
      const closeListener = () => {
        silenceTimer = undefined;
        if (mine !== seq || paused !== "silence") return;
        // Someone is speaking right now: it is closed once they are done.
        if (hearing || transcribing) {
          silenceTimer = setTimer(closeListener, LISTEN_SILENCE_RETRY_MS);
          return;
        }
        host.log("live-listen-closed", { by: "silence" });
        listen?.close();
      };
      silenceTimer = setTimer(closeListener, LISTEN_SILENCE_CLOSE_MS);
      clockHalt();
      void checkpoint();
      host.log("live-paused", { by: "silence", ...whoIs() });
      setPhase("paused", LIVE_PAUSED_SILENT);
      return;
    }
    setPhase("thinking");
    send({ ...held, silentSeconds: seconds });
    held = {};
  }

  // -----------------------------------------------------------------------
  // The learner
  // -----------------------------------------------------------------------

  /** What a stopped voice heard and did not hear, as the tutor is told: the
   * opener's sentences are not the tutor's words, so they are left out (the
   * opener's own line says what the learner heard of it). An opener line
   * that was cut is reported to the next note from here, since the voice may
   * not have left the line yet. */
  function withoutOpener(stop: { heard: string; unheard: string }) {
    let { heard, unheard } = stop;
    for (const sentence of sentences.values()) {
      if (!sentence.opener || sentence.abandoned) continue;
      if (sentence.turn !== lastTurn) continue;
      const entry = sentence.entry;
      const got = entry ? heardOf(entry).trim() : "";
      const rest = (
        entry ? sentence.text.slice(got.length) : sentence.text
      ).trim();
      if (entry) noteOpenerHeard(entry);
      if (got && heard.startsWith(got)) heard = heard.slice(got.length).trim();
      if (rest && unheard.startsWith(rest))
        unheard = unheard.slice(rest.length).trim();
    }
    return { heard, unheard };
  }

  /** The same for waiting lines, which are not the tutor's teaching either.
   * `current` is the one being said, when one is: it is a reply of its own,
   * so nothing else has been heard. */
  function withoutFiller(
    stop: { heard: string; unheard: string },
    current: string | undefined,
  ) {
    let { heard, unheard } = stop;
    if (current !== undefined) {
      heard = "";
      // What is left of it comes first in what was not heard.
      for (let i = 0; i < current.length; i++) {
        const rest = current.slice(i).trim();
        if (rest && unheard.startsWith(rest)) {
          unheard = unheard.slice(rest.length).trim();
          break;
        }
      }
    }
    // One said (or queued) among the tutor's own sentences, when a session
    // was opened again while its words were still being said.
    for (const sentence of sentences.values()) {
      if (!sentence.filler || sentence.text === current) continue;
      heard = heard.replace(sentence.text, "").trim();
      unheard = unheard.replace(sentence.text, "").trim();
    }
    return { heard, unheard };
  }

  /** Stops the tutor at the word and gives up the reply being written. What
   * was heard and what was not goes into the next note. */
  function takeFloor(by: string) {
    if (!player) return;
    const holding = !!readHold;
    endReadHold(false, false);
    reAskNow = false;
    heldEnd = false;
    heldRun = false;
    // A verdict call still out is no longer waited for.
    verdictToken++;
    const filling = speaking?.filler ? speaking.text : undefined;
    // A waiting line with nothing behind it is not the tutor talking.
    const busy = holdsTeaching(player.state());
    waitLine = undefined;
    // Stopped while still paused, so the cut is where the pause left the
    // voice: a resumed voice would say the rest of its word first.
    const stop = withoutFiller(withoutOpener(player.stop()), filling);
    if (paused === "learner" || paused === "relay" || holding) player.resume();
    abandon();
    // The opener's turn goes with the tutor's.
    abortOpenerAsk(true);
    const cut = gen;
    if (cut) {
      // Not waited for: the relay sees the page stop listening.
      cut.abort.abort();
      gen = undefined;
      host.log("live-turn", {
        turn: cut.id,
        outcome: "interrupted",
        sentences: cut.enqueued,
      });
    }
    if (waiting) {
      waitAside = waiting.seconds;
      waitAsideSlide = waiting.slide;
      waitAsideStop = waiting.stop === true;
      stopWaiting();
    }
    ending = undefined;
    prefetch = undefined;
    if (held.interrupted) return;
    if (busy && (stop.heard || stop.unheard)) {
      held = { interrupted: { heard: stop.heard, unheard: stop.unheard } };
      host.log("live-interrupted", {
        by,
        heardChars: stop.heard.length,
        unheardChars: stop.unheard.length,
      });
    } else if (cut || busy) {
      held = { notSpoken: true };
      host.log("live-interrupted", { by, heardChars: 0, unheardChars: 0 });
    }
  }

  /** What was written and not yet said will not be: its tags never happen. */
  function abandon() {
    for (const sentence of sentences.values()) sentence.abandoned = true;
    toldEarly.clear();
  }

  function unpause() {
    if (!paused) return;
    host.log("live-resumed", { from: paused, ...whoIs() });
    paused = undefined;
    clearSilenceTimer();
    resend = undefined;
    clockRun();
    void acquireMic();
  }

  const canTalk = () => live() && !!session && !!player;

  function learnerLine(text: string, typed: boolean) {
    const entry: LiveLogEntry = {
      t: clock(),
      role: "learner",
      text,
      ...(typed ? { typed: true } : {}),
    };
    record1(entry);
    addToTranscript(books, entry);
    silences = 0;
    carryOns = 0;
    noEndings = 0;
    noises = 0;
    waitAside = undefined;
    // Back after a long wait: the class clock runs again.
    if (!paused) clockRun();
  }

  /** The learner said or typed something: an ordinary turn. */
  function say(raw: string, typed: boolean): boolean {
    const text = raw.trim();
    if (!text || !canTalk()) return false;
    takeFloor(typed ? "typed" : "speech");
    // Read before the line is recorded and before a pause is lifted.
    const tutorSaid = lastTutorWords();
    const wasPaused = !!paused;
    unpause();
    learnerLine(text, typed);
    const open = books.openCheck;
    if (open) {
      // Said while a check is open: it is (or leads to) their answer, kept
      // with the check's result, and not one of their questions.
      answers[open] = text.slice(0, LIVE_LIMITS.answer);
      books.answered = true;
    } else questions.push(text);
    // A verdict already given leaves the screen with the next thing said.
    if (books.panel?.verdict) books.panel = undefined;
    setPhase("thinking");
    const tell = (judged?: NonNullable<NoteParts["judged"]>) => {
      send({
        ...held,
        learner: { text, ...(typed ? { typed: true } : {}) },
        ...(judged ? { judged } : {}),
      });
      held = {};
    };
    // An answer said aloud is judged first; so is a challenge to a verdict.
    const recent = lastJudged?.check;
    const started = open
      ? judgeFirst(open, text, false, tell)
      : !!recent &&
        !!books.checks[recent] &&
        books.checks[recent].verdict !== "skipped" &&
        CHALLENGE.test(text) &&
        judgeFirst(recent, text, true, tell);
    if (!started) tell();
    // At the same moment, and never waited for.
    if (!open && !wasPaused) askOpener(text, typed, tutorSaid);
    void checkpoint();
    return true;
  }

  // -----------------------------------------------------------------------
  // The opener
  // -----------------------------------------------------------------------

  /** The end of what the tutor last said aloud, before the learner spoke. */
  function lastTutorWords(): string {
    const parts: string[] = [];
    let size = 0;
    // Only opener lines since the learner line after them: that learner
    // line is passed over, to the tutor's real words before it.
    let onlyOpener = false;
    for (let i = log.length - 1; i >= 0 && size < OPENER_TUTOR_MAX; i--) {
      const entry = log[i];
      if (entry.role === "learner") {
        if (parts.length || !onlyOpener) break;
        onlyOpener = false;
        continue;
      }
      if (entry.role !== "tutor") continue;
      if (entry.opener) {
        if (!parts.length) onlyOpener = true;
        continue;
      }
      const words = heardOf(entry).trim();
      if (!words) continue;
      parts.unshift(words);
      size += words.length + 1;
    }
    return parts.join(" ");
  }

  function openerDropped(reason: string, ask: OpenerAsk) {
    host.log("live-opener-dropped", { turn: ask.turn, reason });
  }

  /** Whatever went wrong with the opener means "no opener" until the next
   * class. Only the code is logged. */
  function openerFailed(code: string) {
    host.log("live-opener-failed", { code });
    openerOff = true;
    closeOpener();
  }

  /** Stops the running opener turn, if any; with `remote` the relay is told
   * too (the tutor's turn is stopped by the page going quiet). */
  function abortOpenerAsk(remote: boolean) {
    const ask = openerAsk;
    if (!ask) return;
    openerAsk = undefined;
    if (!ask.arrived) {
      ask.arrived = true;
      openerDropped("interrupted", ask);
    }
    ask.abort.abort();
    const open = opener;
    if (remote && open && !open.dead && !ask.finished)
      void client.abort(open.id).catch(() => undefined);
  }

  function closeOpener() {
    openerOpening?.abort();
    openerOpening = undefined;
    abortOpenerAsk(false);
    openerSaid = "";
    const open = opener;
    opener = undefined;
    if (open && !open.dead) void client.close(open.id).catch(() => undefined);
  }

  /** Opens the opener's session once the tutor's has answered: in the
   * background, never waited for. */
  async function startOpener(mine: number, classId: string) {
    const t = topic;
    if (!t || openerOff) return;
    const abort = new AbortController();
    openerOpening = abort;
    try {
      const opened = await client.open(
        {
          requestId: newId(),
          classId,
          role: "opener",
          instructions: openerInstructions({
            topic: { name: t.name },
            ...(record?.voiceName ? { voice: { name: record.voiceName } } : {}),
          }),
        },
        abort.signal,
      );
      if (mine !== seq || abort.signal.aborted || openerOpening !== abort) {
        void client.close(opened.sessionId).catch(() => undefined);
        return;
      }
      openerOpening = undefined;
      opener = { id: opened.sessionId, dead: false };
    } catch (error) {
      if (mine !== seq || abort.signal.aborted) return;
      openerOpening = undefined;
      openerFailed(codeOf(error));
    }
  }

  /** The learner's line ended: asks the opener for one neutral
   * acknowledgement, at the moment the tutor's note goes out. */
  function askOpener(text: string, typed: boolean, tutorSaid: string) {
    const open = opener;
    const t = topic;
    if (!open || open.dead || openerOff || !t || !session || restarting) return;
    if (replay || paused || books.openCheck) return;
    if (!openerWanted(text, { checkAnswer: false })) return;
    // (An ask still running was stopped with the tutor's, in `takeFloor`,
    // which every learner line goes through first.)
    const mine = seq;
    const ask: OpenerAsk = {
      turn: lastTurn,
      askedAt: now(),
      abort: new AbortController(),
      arrived: false,
      finished: false,
      retried: false,
    };
    openerAsk = ask;
    const note = openerNote(text, {
      typed,
      ...(tutorSaid ? { tutorSaid } : {}),
    });
    const send = () => {
      ask.finished = false;
      client
        .turn(open.id, note, {
          signal: ask.abort.signal,
          onEvent: (event) => {
            if (mine !== seq || ask.arrived || openerAsk !== ask) return;
            if (event.type === "say") openerSentence(ask, text, event);
          },
        })
        .then(
          () => {
            ask.finished = true;
            if (openerAsk === ask) openerAsk = undefined;
            if (mine !== seq || ask.arrived) return;
            ask.arrived = true;
            openerDropped("empty", ask);
          },
          (error: unknown) => {
            ask.finished = true;
            if (mine !== seq || ask.abort.signal.aborted) return;
            const code = codeOf(error);
            // Only busy: the session is sound, not free yet (the aborted
            // ask before it is still draining). Once more, shortly, while
            // the line is still fresh; otherwise no opener this time.
            if (code === "LIVE_BUSY") {
              const fresh = () =>
                openerAsk === ask &&
                !ask.abort.signal.aborted &&
                now() - ask.askedAt < OPENER_MAX_MS;
              if (!ask.retried && fresh()) {
                ask.retried = true;
                setTimer(() => {
                  if (mine !== seq || openerAsk !== ask) return;
                  if (ask.abort.signal.aborted) return;
                  if (fresh() && opener === open && !open.dead) return send();
                  if (openerAsk === ask) openerAsk = undefined;
                  if (!ask.arrived) {
                    ask.arrived = true;
                    openerDropped("busy", ask);
                  }
                }, OPENER_BUSY_RETRY_MS);
                return;
              }
              if (openerAsk === ask) openerAsk = undefined;
              if (!ask.arrived) {
                ask.arrived = true;
                openerDropped("busy", ask);
              }
              return;
            }
            if (openerAsk === ask) openerAsk = undefined;
            openerFailed(code);
          },
        );
    };
    send();
  }

  /** The opener's sentence is here: spoken only if it is neutral, early, the
   * first of the turn, for the turn still on, and the learner is quiet. */
  function openerSentence(
    ask: OpenerAsk,
    line: string,
    event: Extract<LiveEvent, { type: "say" }>,
  ) {
    ask.arrived = true;
    const t = topic;
    const turn = turns.get(ask.turn);
    const context = { learnerLine: line, ...(t ? { topic: t.name } : {}) };
    const said =
      event.tags.length || !isNeutralOpener(event.text, context)
        ? ""
        : openerHandOff(event.text, context);
    const why = !said
      ? "not-neutral"
      : !turn || turn.enqueued > 0
        ? "tutor-first"
        : now() - ask.askedAt > OPENER_MAX_MS
          ? "late"
          : hearing || transcribing
            ? "learner-speaking"
            : ask.turn !== lastTurn ||
                gen?.id !== ask.turn ||
                !live() ||
                paused ||
                !player
              ? "stale"
              : undefined;
    if (why || !player) return openerDropped(why ?? "stale", ask);
    host.log("live-opener", {
      turn: ask.turn,
      ms: Math.round(now() - ask.askedAt),
    });
    enqueue({ turn: ask.turn, text: said, opener: true }, []);
  }

  function answer(checkId: string, value: string): boolean {
    const check = index?.check(checkId);
    if (!check || !canTalk() || books.openCheck !== checkId) return false;
    let text = value.trim();
    let parts: NoteParts["checkAnswer"];
    if (check.kind === "choice") {
      const option = check.options.find((o) => o.id === value);
      if (!option) return false;
      text = option.text;
      parts = { id: checkId, choice: option.id };
    } else {
      if (!text) return false;
      parts = { id: checkId, text };
    }
    takeFloor("check");
    unpause();
    answers[checkId] = text.slice(0, LIVE_LIMITS.answer);
    books.answered = true;
    learnerLine(text, true);
    setPhase("thinking");
    const tell = (judged?: NonNullable<NoteParts["judged"]>) => {
      send({ ...held, checkAnswer: parts, ...(judged ? { judged } : {}) });
      held = {};
    };
    // The verdict step: the app judges first, covered by the same thinking
    // phase as any tutor wait; with no judge the tutor's turn goes at once.
    if (!judgeFirst(checkId, text, false, tell)) tell();
    void checkpoint();
    return true;
  }

  /** "Stop, let me ask": the tutor stops and waits to hear why. */
  function interrupt() {
    if (!canTalk() || paused) return;
    takeFloor("stop");
    waitAside = undefined;
    startWait(STOP_WAIT_S, undefined, true);
  }

  /** The sound that stopped the tutor was not words: it may pick up again. */
  function noise(spoke = false) {
    if (!live() || paused || restarting || hearing || transcribing) return;
    if (held.interrupted || held.notSpoken) {
      noises++;
      if (noises >= LIVE_NOISE_MAX) {
        // A room that keeps cutting the tutor off: each pick-up is a paid
        // turn, so the class waits instead and the silence rule can pause it.
        host.log("live-forced-wait", { after: "noise", turns: noises });
        waitAside = undefined;
        startWait(WAIT.fallback);
        return;
      }
      setPhase("thinking");
      // Through the same count as every other carry-on; the note says it
      // was a noise, not the learner, that cut the tutor off. (`spoke`: the
      // learner was being heard when the mic was let go, so it was them.)
      carryOn(false, !spoke);
      return;
    }
    if (waitAside !== undefined) {
      const seconds = waitAside;
      waitAside = undefined;
      startWait(seconds, waitAsideSlide, waitAsideStop);
      return;
    }
    setPhase(settledPhase());
    settle();
  }

  // -----------------------------------------------------------------------
  // The microphone
  // -----------------------------------------------------------------------

  /** Listening starts over: a recognition still out is no longer waited
   * for, and when it comes back it counts for nothing. */
  function forgetTranscribing() {
    listenEpoch++;
    transcribing = 0;
    awaitingFinal.length = 0;
    partial = "";
    for (const id of transcribeTimers) clearTimer(id);
    transcribeTimers.clear();
  }

  /** The listener lets go of every utterance in flight and starts again. */
  function restartListen() {
    if (!listen) return;
    // The learner is speaking: closing now would cost that utterance its
    // stream. It starts over once the utterance has ended.
    if (hearing) {
      restartPending = true;
      return;
    }
    restartPending = false;
    listen.close();
    if (mic && !micMuted && micState === "listening") void listen.open();
  }

  /** The listener starts over now if that was put off for an utterance. */
  function flushRestart() {
    if (!restartPending) return;
    restartPending = false;
    restartListen();
  }

  /** The words of the oldest utterance still waiting: the same path the
   * batch text took before the listener. An empty text is a sound that was
   * not words. */
  function heardFinal(raw: string, mine: number) {
    const next = awaitingFinal.shift();
    // Listening started over since: this utterance is no longer waited for.
    if (!next) return;
    clearTimer(next.lost);
    transcribeTimers.delete(next.lost);
    // Counted down only for the listening it was counted up in: a class
    // closed, written again or retried meanwhile starts at zero.
    if (next.epoch !== listenEpoch) return;
    transcribing = Math.max(0, transcribing - 1);
    const text = raw.trim();
    // Someone is speaking, or other words are still on the way: the partial
    // on screen is theirs, not this utterance's, and an empty final is not
    // news worth a hint over it.
    const others = hearing || awaitingFinal.length > 0;
    if (partial && (text || !others)) {
      partial = "";
      render();
    }
    if (mine !== seq) return;
    if (!live() || micMuted || paused === "learner") return;
    if (text) {
      if (!say(text, false)) noise();
    } else {
      if (!others) showHint();
      noise();
    }
  }

  /** Puts "Didn't catch that." on the screen for a moment. Shown only,
   * never spoken or logged as something the learner said. */
  function showHint() {
    if (replay) return;
    if (hintTimer !== undefined) clearTimer(hintTimer);
    hint = LIVE_NO_WORDS;
    hintTimer = setTimer(() => {
      hintTimer = undefined;
      clearHint();
    }, LIVE_HINT_MS);
    render();
  }

  function clearHint() {
    if (hintTimer !== undefined) clearTimer(hintTimer);
    hintTimer = undefined;
    if (!hint) return;
    hint = "";
    render();
  }

  function setMicState(next: typeof micState) {
    micState = next;
    render();
  }

  function releaseMic() {
    micEpoch++;
    hearing = false;
    restartPending = false;
    // The listener drops every utterance in flight with no final, so none
    // is waited for any more.
    forgetTranscribing();
    mic?.stop();
    listen?.close();
    if (micState !== "unavailable") micState = "off";
  }

  async function acquireMic() {
    if (!mic || micMuted || paused === "learner" || !live()) return;
    const mine = ++micEpoch;
    micState = "starting";
    try {
      await mic.start();
      if (mine !== micEpoch || !mic) return;
      void listen?.open();
      setMicState("listening");
    } catch {
      // A start that was cancelled on purpose is not a refusal.
      if (mine !== micEpoch) return;
      setMicState("unavailable");
    }
  }

  function makeMic() {
    const factory = voiceAvailable ? (host.mic ?? defaultMic) : undefined;
    const voice = host.voice ?? ownedVoice;
    if (!factory || !voice) return;
    const mine = seq;
    const here = () => mine === seq && live();
    // One listener for the class: it streams each utterance while it is
    // spoken and falls back to the batch call by itself.
    listen?.close();
    const listener =
      typeof voice.transcribe === "function"
        ? (host.listen ?? createLiveListen)({
            classId: newId(),
            requestId: newId(),
            transcribe: (audio, signal) => voice.transcribe(audio, signal),
          })
        : undefined;
    listen = listener;
    if (listener) {
      listener.onPartial = (text) => {
        if (!here() || listen !== listener || micMuted || paused === "learner")
          return;
        mic?.notePartial?.(text);
        if (!hearing && !transcribing) return;
        const next = text.trim();
        if (next === partial) return;
        partial = next;
        render();
      };
      listener.onFinal = (text) => {
        if (listen !== listener) return;
        heardFinal(text, mine);
      };
      listener.onError = (error) => {
        host.log("live-listen-error", { code: error.code });
        // Whatever stream the noted text came from is lost: the recogniser's
        // words no longer say the learner has finished, so no quick wait.
        if (listen === listener) mic?.notePartial?.("");
      };
    }
    mic = factory({
      onSpeechStart() {
        // Speech never takes the class out of a pause the learner chose.
        if (!here() || micMuted || paused === "learner") return;
        hearing = true;
        partial = "";
        // The text noted for an earlier utterance is not this one's.
        mic?.notePartial?.("");
        clearHint();
        // After a long silence pause the listener was closed: it opens
        // again, and this utterance is served by its batch call meanwhile.
        if (listener && listener.state() === "closed") void listener.open();
        listener?.beginUtterance();
        // The tutor's voice stops at the word while the learner speaks.
        if (!paused) takeFloor("speech");
        if (!paused) setPhase("listening");
        else render();
      },
      onAudioChunk(pcm) {
        if (!here() || micMuted || paused === "learner") return;
        listener?.pushAudio(pcm);
      },
      onShort() {
        if (!here()) return;
        hearing = false;
        partial = "";
        listener?.cancelUtterance();
        flushRestart();
        render();
        noise();
      },
      onMutedSpeech() {
        // The view has no hint for this yet; nothing is kept or sent.
      },
      onUtterance(audio) {
        if (!here() || micMuted || paused === "learner") return;
        hearing = false;
        // A restart put off while they spoke happens now; this utterance's
        // recording then goes through the listener's own batch call.
        flushRestart();
        const epoch = listenEpoch;
        transcribing++;
        // No recognition takes this long: past it, its words are not coming
        // and the class goes on as after a noise.
        const lost = setTimer(() => {
          transcribeTimers.delete(lost);
          if (epoch !== listenEpoch || !transcribing) return;
          host.log("live-transcribe-lost", { waiting: transcribing });
          forgetTranscribing();
          // Whatever the listener still holds is dropped with it.
          restartListen();
          noise();
        }, TRANSCRIBE_MAX_MS);
        transcribeTimers.add(lost);
        awaitingFinal.push({ epoch, lost });
        render();
        // The listener answers once per utterance, in the order spoken.
        if (listener) listener.endUtterance(audio);
        else heardFinal("", mine);
      },
    });
    stopVisibility = onVisibility((hidden) => {
      if (!mic || mine !== seq) return;
      // The mic is let go while the page is hidden, and taken again after.
      if (hidden) {
        const was = hearing;
        releaseMic();
        if (was) noise(true);
        render();
      } else void acquireMic();
    });
  }

  function toggleMic() {
    if (!mic) return;
    if (micState === "unavailable" && !micMuted) {
      // Try again: the learner may have allowed the microphone since.
      void acquireMic();
      return;
    }
    micMuted = !micMuted;
    store(MIC_MUTED_KEY, micMuted ? "1" : null);
    if (micMuted) {
      // Muted means released: the browser's recording light goes off.
      const was = hearing;
      void mic.setMuted(true);
      // Releases the mic and closes the listener, which drops every
      // utterance in flight without a final.
      releaseMic();
      micState = "off";
      if (was) noise(true);
      render();
    } else void acquireMic();
  }

  // -----------------------------------------------------------------------
  // Pause
  // -----------------------------------------------------------------------

  function pause() {
    if (replay) {
      replay.playing = false;
      if (replay.dwell !== undefined) clearTimer(replay.dwell);
      replay.dwell = undefined;
      player?.pause();
      render();
      return;
    }
    if (!live() || paused) return;
    // The read hold ends at once (the voice stays paused with the class).
    endReadHold(true, false);
    paused = "learner";
    // A slide is not made for a class nobody is in.
    stopSlides("learner");
    if (waiting) {
      waitAside = waiting.seconds;
      waitAsideSlide = waiting.slide;
      waitAsideStop = waiting.stop === true;
      stopWaiting();
    }
    player?.pause();
    releaseMic();
    clockHalt();
    void checkpoint();
    host.log("live-paused", { by: "learner", ...whoIs() });
    setPhase("paused");
  }

  function resume() {
    if (replay) {
      replay.playing = true;
      player?.resume();
      if (player?.state().phase === "idle") feedReplay();
      render();
      return;
    }
    if (!live() || !paused) return;
    const from = paused;
    const again = resend;
    unpause();
    if (from === "silence") {
      silences = 0;
      setPhase("thinking");
      send({ ...held, carryOn: true });
      held = {};
      return;
    }
    player?.resume();
    if (from === "relay" && again) {
      setPhase("thinking");
      startTurn({ ...again, abort: new AbortController() });
      return;
    }
    if (waitAside !== undefined && !gen && player?.state().phase === "idle") {
      const seconds = waitAside;
      waitAside = undefined;
      startWait(seconds, waitAsideSlide, waitAsideStop);
      return;
    }
    setPhase(settledPhase());
    settle();
  }

  // -----------------------------------------------------------------------
  // Failures
  // -----------------------------------------------------------------------

  /** Ends everything that spends or listens; the screen is the caller's.
   * `keepLine`: the waiting line being said is left to finish. */
  function stopLive(closeSession: boolean, keepLine = false) {
    endReadHold(false, false);
    reAskNow = false;
    heldEnd = false;
    heldRun = false;
    connAbort?.abort();
    connAbort = undefined;
    gen?.abort.abort();
    gen = undefined;
    restarting = false;
    pendingTurn = undefined;
    forgetTranscribing();
    noises = 0;
    stopWaiting();
    // The slides being made go with the class: written down, not told.
    stopSlides("class");
    for (const id of [beatTimer, stallTimer])
      if (id !== undefined) clearTimer(id);
    beatTimer = undefined;
    stallTimer = undefined;
    stopVisibility?.();
    stopVisibility = undefined;
    releaseMic();
    mic = undefined;
    listen = undefined;
    micState = "off";
    restartPending = false;
    clearSilenceTimer();
    paused = undefined;
    resend = undefined;
    clockHalt();
    const open = session;
    session = undefined;
    if (open && closeSession && !open.dead)
      void client.close(open.id).catch(() => undefined);
    // The opener goes wherever the class's own session goes.
    closeOpener();
    if (!keepLine) {
      endWaiting();
      if (player && player.state().phase !== "idle") player.stop();
      abandon();
      commitSpeaking();
    }
    // Nothing is told to a tutor that is gone: the next class starts clean.
    openerSaid = "";
    void checkpoint();
  }

  function fail(code: string, message?: string) {
    lastError = code;
    host.log("live-failed", { code });
    stopLive(true);
    const rec = record;
    retry = rec ? () => void connect(rec, ++seq, true) : undefined;
    setPhase("failed", message);
  }

  function replaced() {
    lastError = "LIVE_REPLACED";
    host.log("live-replaced");
    // The session belongs to the newer class now: nothing here closes it or
    // tries again.
    stopLive(false);
    retry = undefined;
    setPhase("replaced");
  }

  /** The relay no longer has this class's session (LIVE_NO_SESSION: the
   * bridge was started again, or the session sat idle while the computer
   * slept). A session a newer class closed is told apart by the relay itself
   * (LIVE_REPLACED, handled before this); the guesses below are kept for a
   * relay that does not say: a class this browser saw open elsewhere since
   * has taken it; otherwise the page opens it again from what was said,
   * once. Losing it a second time straight after means another class holds
   * the relay. */
  function sessionGone(turn: Turn | undefined) {
    const open = session;
    const quiet = now() - lastContact > RELAY_IDLE_MS;
    const taken =
      otherClassAt !== undefined && !!open && otherClassAt >= open.openedAt;
    const again =
      !quiet &&
      reclaimedAt !== undefined &&
      now() - reclaimedAt < RECLAIM_AGAIN_MS;
    if (taken || again) return replaced();
    if (!quiet) reclaimedAt = now();
    if (open) open.dead = true;
    // With no turn to send, the next one opens the session again.
    if (!turn) return;
    if (turn.retried) return fail("LIVE_NO_SESSION");
    turn.retried = true;
    void reconnect({ ...turn, abort: new AbortController() });
  }

  function relayAway(turn: Turn | undefined, message?: string) {
    if (!live()) return;
    paused = "relay";
    resend = turn;
    if (waiting) {
      waitAside = waiting.seconds;
      waitAsideSlide = waiting.slide;
      waitAsideStop = waiting.stop === true;
      stopWaiting();
    }
    player?.pause();
    clockHalt();
    void checkpoint();
    host.log("live-paused", { by: "relay", ...whoIs() });
    setPhase("paused", message);
  }

  function turnFailed(turn: Turn, error: unknown) {
    const code = codeOf(error);
    lastError = code;
    host.log("live-turn", {
      turn: turn.id,
      outcome: "failed",
      code,
      sentences: turn.enqueued,
      retried: turn.retried,
    });
    if (code === "LIVE_BUSY" && turn.busyTries < LIVE_BUSY_RETRIES) {
      // The session is sound, only not free yet (a turn still draining, a
      // restart finishing): the same note goes again shortly. It stays the
      // turn in flight meanwhile, so nothing else is asked for in its place.
      turn.busyTries++;
      const mine = seq;
      setTimer(() => {
        if (mine !== seq || gen !== turn || turn.abort.signal.aborted) return;
        startTurn(turn);
      }, LIVE_BUSY_RETRY_MS);
      return;
    }
    gen = undefined;
    // Certain: a newer class or window closed it. Nothing reconnects.
    if (code === LIVE_REPLACED) return replaced();
    if (code === "LIVE_NO_SESSION" || code === "WARM_SESSION_CLOSED")
      return sessionGone(turn);
    if (code === "LIVE_UNREACHABLE")
      return relayAway(turn, error instanceof Error ? error.message : "");
    recover(turn, code);
  }

  /** The session failed: it is started again with what was actually said,
   * and the note is sent once more. A second failure is shown. */
  function recover(turn: Turn, code: string) {
    const open = session;
    if (turn.retried || !open) return fail(code);
    restarts++;
    host.log("live-restart", { turn: turn.id, code });
    // What was written and not yet said is given up with the session.
    const holding = !!readHold;
    endReadHold(false, false);
    if (player && player.state().phase !== "idle") player.stop();
    if (holding && !paused) player?.resume();
    abandon();
    stopWaiting();
    restarting = true;
    pendingTurn = undefined;
    // A class paused meanwhile stays paused: Resume carries it on.
    if (!paused) {
      sayWaiting(LIVE_RESTART_LINE);
      setPhase("thinking");
    }
    const mine = seq;
    const again: Turn = {
      ...turn,
      retried: true,
      busyTries: 0,
      abort: new AbortController(),
    };
    turns.set(again.id, again);
    connAbort = new AbortController();
    const spoken = spokenSoFar();
    // The restart transcript already holds what the opener said.
    openerSaid = "";
    client.restart(open.id, spoken, connAbort.signal).then(
      (next) => {
        if (mine !== seq || session !== open) return;
        open.id = next.sessionId;
        open.openedAt = now();
        lastContact = now();
        restarting = false;
        retell = true;
        // What the learner did while it restarted comes first; the note that
        // failed goes again only if nothing has been asked for since.
        const parked = pendingTurn;
        pendingTurn = undefined;
        if (parked) startTurn(parked);
        else if (lastTurn === again.id) startTurn(again);
        else settle();
      },
      (error: unknown) => {
        if (mine !== seq || session !== open) return;
        restarting = false;
        const next = pendingTurn ?? again;
        pendingTurn = undefined;
        const why = codeOf(error);
        if (why === LIVE_REPLACED) return replaced();
        if (why === "LIVE_NO_SESSION" || why === "WARM_SESSION_CLOSED")
          return sessionGone(next);
        if (why === "LIVE_UNREACHABLE")
          return relayAway(next, error instanceof Error ? error.message : "");
        fail(why);
      },
    );
  }

  function stalled() {
    stallTimer = undefined;
    if (!live() || paused || !player) return;
    // A restart has its own limit on the relay, and reports its own failure.
    if (restarting) return touch();
    if (player.state().phase !== "idle") return touch();
    host.log("live-stalled", { turn: gen?.id ?? null });
    const turn = gen;
    if (turn) {
      turn.abort.abort();
      gen = undefined;
      lastError = "LIVE_STALLED";
      return recover(turn, "LIVE_STALLED");
    }
    if (waiting) return;
    // The learner is speaking, or their words are on the way: looked at
    // again, never left without a timer.
    if (hearing || transcribing) return touch();
    fail("LIVE_STALLED");
  }

  function beat() {
    beatTimer = undefined;
    const open = session;
    if (!open || !topic) return;
    beatTimer = setTimer(beat, LIVE_BEAT_MS);
    const mine = seq;
    // The opener's session idles out like the tutor's: it gets the same beat.
    const second = opener;
    if (second && !second.dead)
      client.beat(second.id).catch((error: unknown) => {
        if (mine !== seq || opener !== second) return;
        const code = codeOf(error);
        // One beat the relay could not be reached for says nothing about
        // the session: the next beat tries again. Anything else (the
        // session is gone, or was replaced) means no opener from now on.
        if (code === "LIVE_UNREACHABLE") return;
        openerFailed(code);
      });
    if (open.dead) return;
    client.beat(open.id).then(
      () => {
        if (mine === seq) lastContact = now();
      },
      (error: unknown) => {
        // A turn that is running reports the same trouble itself.
        if (mine !== seq || session !== open || gen) return;
        const code = codeOf(error);
        if (code === LIVE_REPLACED) replaced();
        else if (code === "LIVE_NO_SESSION") sessionGone(undefined);
        else if (code === "LIVE_UNREACHABLE" && !paused)
          relayAway(undefined, error instanceof Error ? error.message : "");
      },
    );
  }

  // -----------------------------------------------------------------------
  // Finishing
  // -----------------------------------------------------------------------

  function finish() {
    const t = topic;
    const p = plan;
    if (!t || !p || !record) return;
    const finishedAt = new Date().toISOString();
    const ms = clock();
    // A check still open at the end was asked and never judged.
    leaveCheck(books);
    dirty = true;
    stopLive(true);
    // The patch `stopLive` saved is followed by the one that ends the class.
    const saved = checkpoint({ state: "finished", finishedAt });
    host.log("live-finished", {
      topic: topicKey(t),
      quick: isQuickTopicKey(topicKey(t)),
      elapsedMs: ms,
      ms,
      covered: books.covered.length,
      points: p.points.length,
      checks: Object.keys(books.checks).length,
      checksAnswered: Object.keys(books.checks).length,
      lecture,
      turns: turnSeq,
      restarts,
    });
    const n = lecture;
    const last = isLastLecture(p);
    const result = liveClassResultOf(
      p,
      books.checks,
      learnerQuestions(questions),
      { n, covered: books.covered, log: record.log },
    );
    const mine = seq;
    finishSaved = saved;
    // Once the record says the class is finished: the profile update, and
    // through it the new route, read what the class found (as the scripted
    // class's finish does). Every lecture updates the profile; the host
    // treats the topic as taught only after its last lecture. Only
    // "Continue to class N" waits for it (`nextClass`), so the next lecture
    // is written from the updated profile.
    const afterFailed = (error: unknown) =>
      host.log("topic-intake-after-class-failed", String(error));
    const refreshKey = topicKey(t);
    const profileRefresh = saved.then(() => {
      let update: Promise<unknown> = Promise.resolve();
      // A one-off lesson joins no curriculum: no profile update, no ledger.
      const oneOff = isQuickTopicKey(refreshKey);
      if (!oneOff) {
        try {
          update = host.intake.afterClass(t, result).catch(afterFailed);
        } catch (error) {
          afterFailed(error);
          update = Promise.resolve();
        }
        host.onFinished?.(t, { n, last });
      }
      if (mine === seq) render();
      return update;
    });
    profileRefreshes.set(refreshKey, profileRefresh);
    void profileRefresh
      .catch(() => undefined)
      .then(() => {
        if (profileRefreshes.get(refreshKey) === profileRefresh)
          profileRefreshes.delete(refreshKey);
      });
    retry = undefined;
    setPhase("finished");
  }

  // -----------------------------------------------------------------------
  // Replay
  // -----------------------------------------------------------------------

  /** The books as they stood just before entry `upTo` of the recording. */
  function booksAt(entries: LiveLogEntry[], upTo: number): Books {
    const before = books;
    books = emptyBooks();
    for (const entry of entries.slice(0, upTo)) {
      addToTranscript(books, entry);
      applySlideNote(entry, books);
      for (const tag of entry.tags ?? []) {
        if (entry.cut !== undefined && tag.at > entry.cut) continue;
        const reading = interpretTag(tag, tagContext());
        if (!("problem" in reading)) applyReading(reading);
      }
    }
    const made = books;
    books = before;
    // Where the recording was moved to, the marks and the scratch board are
    // already drawn.
    made.marks = settled(made.marks);
    if (made.scratch) made.scratch = { ...made.scratch, settled: true };
    return made;
  }

  function feedReplay() {
    const r = replay;
    if (!r || !r.playing || !player) return;
    if (r.dwell !== undefined) return;
    const n = r.entries.length;
    // What the learner said is shown, with a moment to read it.
    while (r.at < n && r.entries[r.at].role !== "tutor") {
      const entry = r.entries[r.at++];
      if (entry.role === "note" && entry.slide) {
        // A slide's step: the card shows where it was asked for, for a
        // moment in place of the real wait, and leaves as it did.
        applySlideNote(entry, books);
        r.position = entry.t;
        render();
        if (entry.slide.state !== "making") continue;
        r.dwell = setTimer(() => {
          r.dwell = undefined;
          feedReplay();
        }, LIVE_SLIDE_REPLAY_DWELL_MS);
        return;
      }
      if (entry.role !== "learner") continue;
      addToTranscript(books, entry);
      r.position = entry.t;
      if (books.panel?.verdict) books.panel = undefined;
      render();
      r.dwell = setTimer(() => {
        r.dwell = undefined;
        feedReplay();
      }, LIVE_REPLAY_DWELL_MS);
      return;
    }
    if (r.at >= n) return endReplay();
    while (r.at < n && r.entries[r.at].role === "tutor") {
      const entry = r.entries[r.at];
      const tags = (entry.tags ?? []).filter(
        (tag) => entry.cut === undefined || tag.at <= entry.cut,
      );
      enqueue({ turn: 0, text: heardOf(entry), replayAt: r.at }, tags);
      r.at++;
    }
    player.endOfReply();
  }

  function endReplay() {
    if (!replay) return;
    replay = undefined;
    host.log("live-replay-ended");
    player?.destroy();
    player = undefined;
    speaking = undefined;
    if (record) books = restoreBooks(record);
    setPhase("finished");
  }

  /** Plays the recording of the finished class from entry `at`: the same
   * queue and screen, the tags fired from the record, and no call to the
   * tutor. */
  function startReplay(at = 0) {
    const rec = record;
    if (!rec || !plan || !rec.log.length) return;
    stopLive(true);
    const last = rec.log[rec.log.length - 1];
    replay = {
      entries: rec.log,
      at,
      playing: true,
      position: rec.log[at]?.t ?? 0,
      length: Math.max(1, last.t),
    };
    books = booksAt(rec.log, at);
    makePlayer();
    host.log("live-replay", { entries: rec.log.length, from: at });
    setPhase("teaching");
    feedReplay();
  }

  function seek(position: number) {
    const r = replay;
    if (!r || !player) return;
    let at = 0;
    r.entries.forEach((entry, i) => {
      if (entry.t <= position) at = i;
    });
    if (r.dwell !== undefined) clearTimer(r.dwell);
    r.dwell = undefined;
    // A fresh queue: nothing of the place left behind may still fire.
    makePlayer();
    if (!r.playing) player.pause();
    books = booksAt(r.entries, at);
    r.at = at;
    r.position = r.entries[at]?.t ?? 0;
    render();
    feedReplay();
  }

  // -----------------------------------------------------------------------
  // Opening
  // -----------------------------------------------------------------------

  async function voiceService() {
    const voice = host.voice ?? (ownedVoice ??= createVoiceClient());
    try {
      voiceAvailable = (await voice.status()).available;
    } catch {
      voiceAvailable = false;
    }
    return voice;
  }

  /** Draws a voice for a new class, as the scripted class does: of the kind
   * chosen in Settings, and never the voice of the class before. */
  async function drawVoice(
    avoid: (string | undefined)[],
    signal?: AbortSignal,
  ): Promise<{ voiceId: string } | undefined> {
    const voice = await voiceService();
    if (!voiceAvailable || signal?.aborted) return undefined;
    const skip = [...avoid, recentVoice()].filter(
      (id, at, all): id is string => !!id && all.indexOf(id) === at,
    );
    try {
      const drawn = await voice.draw(
        host.voiceChoice?.() ?? "any",
        skip,
        signal,
      );
      return { voiceId: drawn.voiceId };
    } catch (error) {
      if (!signal?.aborted)
        host.log("live-voice-draw-failed", String(error).slice(0, 200));
      return undefined;
    }
  }

  async function loadPictures(
    p: ClassPlan,
    slides: readonly LiveMadeSlide[] = [],
  ) {
    const urls = new Map<string, string>();
    const ids = livePictureIds(p, slides);
    if (!ids.length) return urls;
    try {
      const blobs = await host.store.loadPictures(ids);
      for (const [id, blob] of blobs) urls.set(id, objectUrl.create(blob));
    } catch (error) {
      host.log("live-pictures-read-failed", String(error).slice(0, 200));
    }
    return urls;
  }

  function dropPictures() {
    for (const url of pictureUrls.values()) objectUrl.revoke(url);
    pictureUrls = new Map();
  }

  /** Opens the tutor's session: it reads the plan and who the learner is,
   * and, when the class has already begun, what was said so far. */
  async function openSession(mine: number) {
    const t = topic;
    const p = plan;
    if (!t || !p) throw new LiveError("LIVE_FAILED");
    // A one-off lesson has no note: it is not part of the learner's path.
    const note = isQuickTopicKey(topicKey(t))
      ? undefined
      : host.intake.note(topicKey(t));
    const words = learnerWords(note);
    const profile =
      note?.state === "ready" && note.profile ? note.profile : undefined;
    const style = host.learnerStyle?.();
    // Where this lecture sits in its topic: the brief ignores a topic's one
    // and only lecture, so a class from before lectures reads as it did.
    const brief = {
      planText: planForTutor(p, {
        hasPicture: (id) => pictureUrls.has(id),
      }),
      topic: { name: t.name },
      learner: {
        ...(profile ? { profile } : {}),
        ...(words ? { note: words } : {}),
        ...(style ? { style } : {}),
      },
      minutes: p.minutes,
      lecture: {
        part: lecture,
        last: isLastLecture(p),
        ...(p.later?.length ? { later: [...p.later] } : {}),
        ...(earlierTitles.length ? { earlier: [...earlierTitles] } : {}),
        // Written after a failed test: the stuck points are taught again in
        // full, not only recalled.
        // A reloaded one says so on its record.
        ...(afterLast ||
        reteachLecture === lecture ||
        (record?.reteach === true && lectureOfKey(record.key).n === lecture)
          ? { reteach: true }
          : {}),
      },
    };
    // Slides are asked for only from a relay that makes them; otherwise the
    // tutor is told it cannot.
    slidesOn = host.slides?.() === true;
    const instructions = tutorInstructions(brief, {
      drawing: DRAWING,
      slides: slidesOn,
      ...(isQuick() ? { quick: true } : {}),
    });
    // The characters the tutor will quote and write that the hand traces
    // from the font are traced while the page is idle, so a mark or a board
    // never waits on them.
    pretraceGlyphs(brief.planText);
    const abort = new AbortController();
    connAbort = abort;
    // A new class on the relay: the last one's opener goes with it.
    closeOpener();
    // A class that had begun is opened with what was said, in one handshake.
    const spoken = spokenSoFar();
    // The transcript holds what the opener said: not told a second time.
    openerSaid = "";
    const requestId = newId();
    const classId = record?.classId ?? record?.requestId ?? newId();
    const opened = await client.open(
      {
        requestId,
        classId,
        role: "tutor",
        instructions,
        ...(spoken ? { spoken } : {}),
      },
      abort.signal,
    );
    const id = opened.sessionId;
    // This session knows what was said, not what is on screen.
    retell = !!spoken;
    if (mine !== seq) {
      void client.close(id).catch(() => undefined);
      throw new LiveError("LIVE_FAILED");
    }
    session = { id, openedAt: now(), dead: false };
    lastContact = now();
    // The relay keeps one class: any other window's has just been closed.
    others?.announce();
    // Only now, and in the background: the class never waits for it.
    void startOpener(mine, classId);
  }

  /** The session is gone on the relay: open another and send `turn` to it. */
  async function reconnect(turn: Turn) {
    const mine = seq;
    const old = session;
    session = undefined;
    // As during a restart: what is asked for meanwhile waits for the session.
    restarting = true;
    pendingTurn = undefined;
    if (!paused) {
      // Once: a restart that ended here has already said it.
      if (waitLine !== LIVE_RESTART_LINE) sayWaiting(LIVE_RESTART_LINE);
      setPhase("connecting");
    }
    try {
      await openSession(mine);
      if (mine !== seq) return;
      if (old && !old.dead) void client.close(old.id).catch(() => undefined);
      restarts++;
      host.log("live-restart", { turn: turn.id, code: "LIVE_NO_SESSION" });
      if (beatTimer === undefined) beatTimer = setTimer(beat, LIVE_BEAT_MS);
      restarting = false;
      const next = pendingTurn ?? turn;
      pendingTurn = undefined;
      if (!paused) setPhase("thinking");
      turns.set(next.id, next);
      startTurn(next);
    } catch (error) {
      if (mine !== seq) return;
      restarting = false;
      const code = codeOf(error);
      if (code === LIVE_REPLACED) return replaced();
      fail(
        code,
        code === "LIVE_UNREACHABLE" && error instanceof Error
          ? error.message
          : undefined,
      );
    }
  }

  /** Starts (or picks up) the class of a stored record. */
  async function connect(rec: LiveClassRecord, mine: number, resumed: boolean) {
    const t = topic;
    const p = storedPlan(rec.plan);
    if (!t) return;
    if (!p) {
      // A record whose plan cannot be read cannot be taught from.
      host.log("live-plan-unreadable");
      retry = () => void newClass();
      setPhase("failed");
      return;
    }
    // The class just prepared is still being covered by a waiting line.
    const covered = waitRun?.seq === mine;
    stopLive(true, covered);
    replay = undefined;
    record = rec;
    lecture = lectureOfKey(rec.key).n;
    plan = p;
    index = planBlocks(p);
    setPhase("connecting");
    const started = now();
    const urls = await loadPictures(p, rec.made);
    if (mine !== seq) {
      for (const url of urls.values()) objectUrl.revoke(url);
      return;
    }
    dropPictures();
    pictureUrls = urls;
    readyExhibits = takeExhibits(p, rec, urls);
    await voiceService();
    if (mine !== seq) return;
    // A class prepared while the voice was off draws its voice now.
    if (voiceAvailable && !rec.voiceId) {
      const drawn = await drawVoice([]);
      if (mine !== seq) return;
      if (drawn) {
        record = rec = { ...rec, ...drawn };
        void host.store
          .appendLiveLog(rec.key, [], drawn)
          .catch((error: unknown) =>
            host.log("live-save-failed", String(error).slice(0, 200)),
          );
      }
    }
    classVoiceId = voiceAvailable ? rec.voiceId : undefined;
    if (classVoiceId) rememberVoice(classVoiceId);
    // The drawing hand is the class's own, drawn once from its voice (or,
    // with no voice, from its key) and kept: a recording then shows the
    // marks exactly as they were drawn.
    if (typeof rec.hand?.seed !== "string") {
      const hand = { seed: rec.voiceId ?? rec.key };
      record = rec = { ...rec, hand };
      void host.store
        .appendLiveLog(rec.key, [], { hand })
        .catch((error: unknown) =>
          host.log("live-save-failed", String(error).slice(0, 200)),
        );
    }
    handSeed = rec.hand?.seed as string;
    log = [...rec.log];
    unsaved = [];
    dirty = false;
    sinceCheckpoint = 0;
    books = restoreBooks(rec);
    answers = {};
    // The record says what is on screen, covered and judged; the check that
    // was open when the class stopped is read from the log, so its answer
    // box is back and the verdict the tutor gives next has a check to land
    // on.
    const facts = logFacts(rec.log, rec.checks);
    if (facts.open) {
      books.openCheck = facts.open;
      books.panel = panelOf(facts.open);
      books.answered = facts.answered;
      if (facts.answer)
        answers[facts.open] = facts.answer.slice(0, LIVE_LIMITS.answer);
    }
    questions = facts.said;
    problems = [];
    reAskNow = false;
    heldEnd = false;
    heldRun = false;
    boardRefused = false;
    boardRedrawn = false;
    newlyShown = [];
    toldEarly.clear();
    takeSlideLedger(rec.log);
    // A slide that was finished and kept but whose "ready" note was never
    // saved: written down as ready now (restoreBooks has it waiting to be
    // put up), so a recording and a later resume read it the same way.
    for (const id of made.keys()) {
      let last: LiveSlideState | undefined;
      for (const entry of rec.log)
        if (entry.role === "note" && entry.slide?.id === id)
          last = entry.slide.state;
      if (last === "making") {
        slideStep(id, "ready", rec.log[rec.log.length - 1].t);
        void checkpoint();
      }
    }
    if (books.making.length) {
      // The page went away while slides were being made: nobody is making
      // them now. They are written down as not made, and the tutor is told.
      const ids = books.making.map((one) => one.id);
      books.making = [];
      const t = rec.log.length ? rec.log[rec.log.length - 1].t : 0;
      for (const id of ids) {
        slideStep(id, "failed", t);
        slideNews.failed.push({ id, why: "stopped" });
      }
      void checkpoint();
    }
    reclaimedAt = undefined;
    openerOff = false;
    held = {};
    silences = carryOns = noEndings = noises = 0;
    ending = undefined;
    prefetch = undefined;
    waitAside = undefined;
    waitAsideSlide = undefined;
    // The time as it was saved; a record from before that was kept goes by
    // its last line.
    clockBase = Math.max(
      rec.elapsedMs ?? 0,
      rec.log.length ? rec.log[rec.log.length - 1].t : 0,
    );
    clockFrom = undefined;
    // The player that is saying the waiting line stays when its voice is the
    // class's, so the line finishes and the tutor's words queue behind it.
    const keep =
      covered &&
      !!player &&
      playerVoice === classVoiceId &&
      (classVoiceId !== undefined || !voiceAvailable);
    if (covered) settleWaiting();
    if (!keep) makePlayer();
    try {
      await openSession(mine);
    } catch (error) {
      if (mine !== seq) return;
      const code = codeOf(error);
      if (code === LIVE_REPLACED) return replaced();
      lastError = code;
      host.log("live-connect-failed", { code });
      retry = () => void connect(rec, ++seq, true);
      setPhase(
        "failed",
        code === "LIVE_UNREACHABLE" && error instanceof Error
          ? error.message
          : undefined,
      );
      return;
    }
    if (mine !== seq) return;
    host.log("live-ready", {
      topic: topicKey(t),
      ms: Math.round(now() - started),
      resumed,
      voice: !!classVoiceId,
      points: p.points.length,
      exhibits: readyExhibits.size,
    });
    retry = undefined;
    beatTimer = setTimer(beat, LIVE_BEAT_MS);
    clockRun();
    makeMic();
    // A line may be sounding already: the microphone is told.
    if (player) onPlayerState(player.state());
    phase = "thinking";
    void acquireMic();
    setPhase("thinking");
    // The first note opens the class; on a class picked up again the tutor
    // has just read what was said and carries on from there. Until the class
    // has begun it is also told what the learner heard while it was made
    // ready, a join that had to be tried again included.
    if (log.some((entry) => entry.role === "tutor" && !entry.opener))
      waited = [];
    send({ carryOn: true });
  }

  /** The topic's lectures before lecture `n`, oldest first, as their
   * readers see them. */
  function lecturesBefore(rows: readonly LiveClassRecord[], n: number) {
    return rows
      .map((row) => ({
        n: lectureOfKey(row.key).n,
        record: usableLiveClass(row) ?? row,
      }))
      .filter((l) => l.n < n)
      .sort((a, z) => a.n - z.n);
  }

  /** The titles of lectures, one line each, for the tutor's brief. */
  const titlesOf = (lectures: readonly { record: LiveClassRecord }[]) =>
    lectures
      .map(({ record: r }) =>
        (r.plan?.title || r.title).replace(/\s+/g, " ").trim().slice(0, 100),
      )
      .filter(Boolean);

  /** Takes in the lectures before the open one: their titles for the
   * tutor's brief, and whether the newest of them was its topic's last (a
   * lecture after the last one is only ever written after a failed test). */
  function learnEarlier(
    before: readonly { n: number; record: LiveClassRecord }[],
    n: number,
  ) {
    earlierTitles = titlesOf(before);
    const prior = before[before.length - 1];
    afterLast =
      !!prior && prior.n === n - 1 && isLastLecture(prior.record.plan);
  }

  /** What lecture `n` (2 or later) is written from: the earlier lectures,
   * and how the learner took part in the last of them. Undefined for the
   * first lecture, or when no earlier lecture is stored. Throws when the
   * earlier lectures cannot be read: a later lecture is never written blind. */
  async function seriesFor(
    t: ClassroomTopic,
    n: number,
  ): Promise<SeriesPayload | undefined> {
    earlierTitles = [];
    afterLast = false;
    if (n < 2) return undefined;
    const before = lecturesBefore(
      await host.store.loadLectures(topicKey(t)),
      n,
    );
    learnEarlier(before, n);
    return before.length ? seriesPayloadOf(before, n) : undefined;
  }

  /** The line shown on the loading screen while the figures are drawn and
   * the class is stored: the scripted class's own steps. */
  function stepLabel(step: PrepareStep): string | undefined {
    const none = { title: "", slides: [] };
    const steps =
      step.stage === "drawing"
        ? prepSteps("drawing", none, { total: step.total, drawn: step.drawn })
        : step.stage === "saving"
          ? prepSteps("checking", none)
          : [];
    return steps.find((s) => s.state === "active")?.label;
  }

  async function prepare(
    t: ClassroomTopic,
    previous: PreviousLiveClass | undefined,
    mine: number,
    resumeHalf: boolean,
    avoidVoice: string | undefined,
    n: number,
    reteach = false,
    regenerate = false,
    keeps = previous !== undefined,
  ) {
    stopLive(true, waitRun?.seq === mine);
    regenerating = regenerate;
    keepsClass = keeps;
    planLines = [];
    stepLine = undefined;
    replay = undefined;
    lecture = n;
    earlierLecture = false;
    plan = undefined;
    index = undefined;
    books = emptyBooks();
    // One preparation at a time: an earlier one is stopped, and has put the
    // store back as it found it, before this one reads the store. Two at
    // once would pay for two plans and write over each other's class.
    const earlier = prepRun;
    prepAbort?.abort();
    const abort = new AbortController();
    prepAbort = abort;
    // Cancel was pressed before this preparation could be stopped: it is
    // stopped at its first step, as a cancel during it would be.
    const early = cancelAsked;
    cancelAsked = false;
    const started = now();
    prepStarted = started;
    setPhase("preparing");
    // The tutor asks the learner to wait, in the voice the class will have.
    // A regeneration has the loading screen instead: no line is said.
    const voice =
      early || regenerate ? undefined : beginWaiting(mine, [avoidVoice]);
    try {
      await earlier;
      if (mine !== seq) return;
      if (early) throw new LivePrepareError(LIVE_PREPARE_CANCELLED, true);
      let series: SeriesPayload | undefined;
      try {
        series = await seriesFor(t, n);
      } catch (error) {
        host.log("live-series-read-failed", {
          code: readCode(error),
          at: "prepare",
        });
        throw new LivePrepareError(LIVE_EARLIER_UNREAD);
      }
      if (mine !== seq) return;
      host.log("live-plan-requested", {
        topic: topicKey(t),
        quick: isQuickTopicKey(topicKey(t)),
        lecture: n,
      });
      const run = (host.prepare ?? prepareLiveClass)({
        host,
        topic: t,
        ...(rating !== undefined ? { rating } : {}),
        ...(previous ? { previous } : {}),
        lecture: {
          n,
          ...(series ? { series } : {}),
          ...(reteach ? { reteach: true } : {}),
        },
        ...(regenerate ? { regenerate: true } : {}),
        ...(quickAsk ? { quick: quickAsk } : {}),
        signal: abort.signal,
        resume: resumeHalf,
        newId,
        // Drawn while the plan is written: a new voice's first line is slow,
        // and the relay's warm-up of it is over by the time the class opens.
        ...(regenerate
          ? {
              onProgress: (lines: string[]) => {
                if (mine !== seq) return;
                planLines = lines;
                render();
              },
              onStep: (step: PrepareStep) => {
                if (mine !== seq) return;
                stepLine = stepLabel(step);
                render();
              },
            }
          : {}),
        drawVoice: (signal) =>
          regenerate
            ? drawVoice([avoidVoice], signal)
            : (voice ?? Promise.resolve(undefined)),
      });
      prepRun = run.then(
        () => undefined,
        () => undefined,
      );
      const rec = await run;
      if (prepAbort === abort) prepAbort = undefined;
      // Too late to cancel: connecting has nothing of its own to stop.
      cancelAsked = false;
      if (mine !== seq) return;
      host.log("live-prepared", {
        ms: Math.round(now() - started),
        quick: isQuickTopicKey(topicKey(t)),
      });
      host.log("live-plan-ready", {
        topic: topicKey(t),
        quick: isQuickTopicKey(topicKey(t)),
        points: storedPlan(rec.plan)?.points.length ?? 0,
        minutes: storedPlan(rec.plan)?.minutes ?? 0,
        exhibits: storedPlan(rec.plan)?.exhibits.length ?? 0,
        checks: storedPlan(rec.plan)?.checks.length ?? 0,
        ms: Math.round(now() - started),
        lecture: n,
      });
      await connect(rec, mine, false);
    } catch (error) {
      if (prepAbort === abort) prepAbort = undefined;
      if (mine !== seq) return;
      const cancelledNow =
        (error instanceof LivePrepareError && error.cancelled) ||
        abort.signal.aborted;
      host.log("live-plan-failed", {
        topic: topicKey(t),
        quick: isQuickTopicKey(topicKey(t)),
        ...planFailureFields(error, {
          aborted: cancelledNow,
          ms: Math.round(now() - started),
        }),
        lecture: n,
      });
      if (error instanceof LivePrepareError && error.cancelled)
        return cancelledEnd(t, mine, n);
      lastError = "LIVE_PREPARE_FAILED";
      retry = () =>
        void prepare(
          t,
          previous,
          ++seq,
          true,
          avoidVoice,
          n,
          reteach,
          regenerate,
          keeps,
        );
      setPhase(
        "failed",
        error instanceof Error && error.message
          ? error.message.slice(0, 300)
          : undefined,
      );
    }
  }

  /** How a cancelled preparation of lecture `n` ends. */
  async function cancelledEnd(t: ClassroomTopic, mine: number, n: number) {
    host.log("live-cancelled");
    // The class this one was to replace is back in the store: open it
    // where it was, as it is (nothing new is written). With none to go back
    // to, the class closes.
    let back: LiveClassRecord | undefined;
    try {
      back = await host.store.loadLiveClass(lectureKey(topicKey(t), n));
    } catch {
      back = undefined;
    }
    if (mine !== seq) return;
    if (
      back &&
      (back.state === "ready" || back.state === "finished") &&
      storedPlan(back.plan)
    )
      return void open(t, {
        ...(rating !== undefined ? { rating } : {}),
        lecture: n,
      });
    // The class being replaced was not a live one (a stored slide
    // class): whoever sent the learner here puts it back.
    const goBack = asked.onCancelled;
    if (goBack) {
      release();
      return goBack();
    }
    return close();
  }

  function cancel() {
    if (phase !== "preparing") return;
    // The tutor stops at once.
    endWaiting();
    render();
    // Not yet preparing (the stored class is still being read): the run
    // stops at its next step instead.
    if (prepAbort) prepAbort.abort();
    else cancelAsked = true;
  }

  /** Writes a new class for the open lecture, different from the one it
   * has. Only that lecture's row is replaced; the topic's other lectures
   * stay as they are. */
  async function newClass() {
    const t = topic;
    // One is already being written: a second would only be paid for twice.
    // An earlier lecture watched again is not rewritten.
    // Nothing is written while the topic's classes cannot be read.
    // Nor while "Continue to class N" is opening the next one.
    if (!t || phase === "preparing" || earlierLecture || unread || goingOn)
      return;
    const mine = ++seq;
    const old = record;
    const oldPlan = storedPlan(old?.plan);
    const n = old ? lectureOfKey(old.key).n : lecture;
    // A re-teach written again is still a re-teach.
    await prepare(
      t,
      oldPlan ? previousOfPlan(oldPlan) : undefined,
      mine,
      false,
      old?.voiceId,
      n,
      old?.reteach === true || afterLast || reteachLecture === n,
      true,
    );
  }

  /** "Continue to class N" on a finished lecture with more to follow: the
   * topic's next lecture is written now (never ahead) and opened, as opening
   * the topic again would (`open` waits for the profile update, the tutor
   * asking the learner to wait). */
  async function nextClass() {
    const t = topic;
    if (!t || phase !== "finished" || !moreToCome() || goingOn) return;
    const mine = seq;
    goingOn = true;
    // The next lecture is decided from the store: it must say this one is
    // finished first.
    await finishSaved.catch(() => undefined);
    // Closed or replaced meanwhile: `release` has let the press go.
    if (mine !== seq) return;
    await open(t, rating !== undefined ? { rating } : {});
  }

  /** Settles when `work` does or after `ms`, whichever is first; never
   * rejects. */
  function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
    let timer: number | undefined;
    return Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimer(resolve, ms);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimer(timer);
    });
  }

  /** "Restart lesson": the open lesson starts again from the beginning with
   * its stored plan. Only this lecture's progress is cleared; nothing is
   * written by the planner. */
  async function restartClass() {
    const t = topic;
    const rec = record;
    if (
      !t ||
      !rec ||
      !plan ||
      phase === "preparing" ||
      phase === "replaced" ||
      goingOn ||
      unread ||
      lessonRestarting
    )
      return;
    const key = rec.key;
    const n = lectureOfKey(key).n;
    const wasPhase = phase;
    const mine = ++seq;
    lessonRestarting = true;
    try {
      stopLive(true);
      // The recording ends the way `release` ends it.
      if (replay?.dwell !== undefined) clearTimer(replay.dwell);
      replay = undefined;
      // Nothing of the old run is still spoken while the record is saved.
      player?.destroy();
      player = undefined;
      speaking = undefined;
      sentences.clear();
      // A restart never shows the loading screen: nothing is being written.
      regenerating = false;
      // Nothing old can be written back or acted on.
      record = undefined;
      log = [];
      unsaved = [];
      books = emptyBooks();
      dirty = false;
      clockBase = 0;
      clockFrom = undefined;
      clockUnsaved = false;
      sinceCheckpoint = 0;
      retry = undefined;
      setPhase("preparing");
      await saving;
      let base: LiveClassRecord = rec;
      try {
        base = (await host.store.loadLiveClass(key)) ?? rec;
      } catch {
        base = rec;
      }
      const fresh: LiveClassRecord = {
        ...base,
        state: "ready",
        log: [],
        covered: [],
        checks: {},
        shown: [],
        elapsedMs: 0,
      };
      delete fresh.startedAt;
      delete fresh.finishedAt;
      delete fresh.made;
      delete fresh.error;
      delete fresh.replaces;
      delete fresh.regenerate;
      try {
        await host.store.saveLiveClass(fresh);
        await host.store.deleteLivePicturesFor(
          fresh.key,
          livePictureIds(fresh.plan),
        );
      } catch (error) {
        host.log("live-save-failed", String(error).slice(0, 200));
      }
      host.log("live-lesson-restarted", {
        topic: topicKey(t),
        lecture: n,
        from: wasPhase,
      });
      lessonRestarting = false;
      if (mine !== seq) return;
      await open(t, {
        lecture: n,
        ...(rating !== undefined ? { rating } : {}),
      });
    } finally {
      if (mine === seq) lessonRestarting = false;
    }
  }

  function mount(t: ClassroomTopic) {
    view?.destroy();
    let viewHost = host.container;
    let tools: HTMLElement | undefined;
    if (typeof document !== "undefined") {
      // The scripted class's own frame, so the same layout rules apply.
      const shell = document.createElement("div");
      shell.className = "classroom-shell";
      tools = document.createElement("div");
      tools.className = "classroom-tools";
      const restart = document.createElement("button");
      restart.type = "button";
      restart.className = "classroom-action";
      restart.textContent = "Restart lesson";
      restart.addEventListener("click", () => void restartClass());
      restartButton = restart;
      tools.appendChild(restart);
      const again = document.createElement("button");
      again.type = "button";
      again.className = "classroom-action";
      again.textContent = "Regenerate class";
      again.addEventListener("click", () => void newClass());
      regenerate = again;
      tools.appendChild(again);
      const body = document.createElement("div");
      body.className = "classroom-body";
      viewHost = document.createElement("div");
      viewHost.className = "classroom-view";
      body.appendChild(viewHost);
      shell.append(body);
      host.container.replaceChildren(shell);
    }
    const callbacks: LiveViewCallbacks = {
      onSay: (text) => say(text, true),
      onAnswer: (checkId, value) => answer(checkId, value),
      onPause: pause,
      onResume: resume,
      onToggleVoice() {
        voiceOn = !voiceOn;
        store(VOICE_OFF_KEY, voiceOn ? null : "1");
        // Without the voice the same queue runs on the silent clock.
        player?.setMuted(!voiceOn);
        render();
      },
      onToggleMic: toggleMic,
      onRate(next) {
        rate = next;
        store(RATE_KEY, String(next));
        player?.setRate(next);
        render();
      },
      onClose: close,
      onCancel: cancel,
      onRetry: () => retry?.(),
      onReplay: () => startReplay(0),
      onDiagnostics: () => {
        if (!record) return;
        const lesson = structuredClone(record);
        const classId = lesson.classId ?? lesson.requestId;
        void (async () => {
          const query = new URLSearchParams({ classId });
          try {
            for (const requestId of [
              lesson.requestId,
              ...(lesson.figureRequestIds ?? []),
            ]) {
              const digest = await crypto.subtle.digest(
                "SHA-256",
                new TextEncoder().encode(requestId),
              );
              const requestRef = Array.from(new Uint8Array(digest), (byte) =>
                byte.toString(16).padStart(2, "0"),
              ).join("");
              query.append("requestRef", requestRef);
            }
          } catch {
            // The lesson still downloads if browser hashing is unavailable.
          }
          let usage: unknown[] = [];
          let visualAssets: {
            id: string;
            mediaType: string;
            base64: string;
          }[] = [];
          let visualsError: string | undefined;
          try {
            const pictureIds = lesson.plan
              ? livePictureIds(lesson.plan, lesson.made ?? [])
              : [];
            const pictures = await host.store.loadPictures(pictureIds);
            visualAssets = await Promise.all(
              [...pictures].map(async ([id, blob]) => {
                const bytes = new Uint8Array(await blob.arrayBuffer());
                let binary = "";
                for (let at = 0; at < bytes.length; at += 0x8000)
                  binary += String.fromCharCode(
                    ...bytes.subarray(at, at + 0x8000),
                  );
                return {
                  id,
                  mediaType: blob.type || "application/octet-stream",
                  base64: btoa(binary),
                };
              }),
            );
          } catch (error) {
            visualsError = String(error).slice(0, 200);
          }
          try {
            const response = await fetch(`/api/live/diagnostics?${query}`);
            if (response.ok) {
              const body: unknown = await response.json();
              if (isRecord(body) && Array.isArray(body.rows)) usage = body.rows;
            }
          } catch {
            // The class record remains useful when the local relay is closed.
          }
          download(
            `lesson-diagnostics-${lesson.key}.json`,
            JSON.stringify(
              {
                schema: "study-app.lesson-diagnostics",
                schemaVersion: 1,
                exportedAt: new Date().toISOString(),
                lesson,
                usage,
                visualAssets,
                ...(visualsError ? { visualsError } : {}),
                limits: {
                  voiceAudio:
                    "not recorded; recognized learner text is in the class log",
                  thinkingSummary:
                    "Not captured. The app uses Claude Code CLI; Anthropic documents summarized thinking for the Messages API, and I found no official CLI setting for it.",
                  rejectedDrafts:
                    "Raw rejected model drafts are not retained; their attempt usage is included when logged.",
                },
              },
              null,
              2,
            ),
          );
        })();
      },
      onSeek: seek,
      onInterrupt: interrupt,
      onTyping: typing,
      onSlides: useSlides,
      onNextClass: () => void nextClass(),
      // The scripted class's own handling: the host's reason is shown, and
      // with none the class closes (the host has taken the learner there).
      onTakeQuestion: () => {
        const t = topic;
        if (!t || replay) return undefined;
        // The topic's question comes after its last class: before that,
        // this goes on to the next class.
        if (moreToCome()) {
          void nextClass();
          return undefined;
        }
        if (earlierLecture || !host.takeQuestion || isQuick()) return undefined;
        const why = host.takeQuestion(t);
        if (!why) close();
        return why;
      },
      // What a mark pointed at has left the stage (the learner stepped a
      // figure on, the board was redrawn): the mark is no longer up.
      onMarkGone(key) {
        books.marks = dropMark(books.marks, key);
      },
      // Those waiting their turn have no place of their own on screen: one
      // Stop gives up every slide on its way.
      onStopSlide: () => {
        if (!replay) stopSlides("learner");
      },
      onPutAway: (id) => {
        if (replay || !live() || !made.has(id)) return;
        takeAway(id, "learner");
        void checkpoint();
      },
    };
    view = (host.mountView ?? mountLiveView)(viewHost, callbacks, {
      reducedMotion: host.reducedMotion,
      location: classLocation(t, isQuick() ? undefined : host.pathTopics?.()),
      ...(tools ? { tools } : {}),
    });
  }

  /** Gives the topic to the slide class: this one could not be prepared or
   * joined, or the path's re-teach cannot be written here. */
  function useSlides() {
    const t = topic;
    if (!t || !host.slideClass || isQuick()) return;
    const ask = {
      ...(rating !== undefined ? { rating } : {}),
      ...(asked.failedAt !== undefined ? { failedAt: asked.failedAt } : {}),
    };
    host.log("live-slides-instead", { topic: topicKey(t), phase });
    release();
    host.slideClass(t, ask);
  }

  /** Lets go of everything the open class holds. */
  function release() {
    seq++;
    cancelAsked = false;
    prepAbort?.abort();
    prepAbort = undefined;
    others?.stop();
    others = undefined;
    otherClassAt = undefined;
    reclaimedAt = undefined;
    regenerate = undefined;
    restartButton = undefined;
    lessonRestarting = false;
    stopLive(true);
    if (uiTimer !== undefined) clearTimer(uiTimer);
    uiTimer = undefined;
    if (hintTimer !== undefined) clearTimer(hintTimer);
    hintTimer = undefined;
    hint = "";
    if (replay?.dwell !== undefined) clearTimer(replay.dwell);
    replay = undefined;
    stopPageHide?.();
    stopPageHide = undefined;
    player?.destroy();
    player = undefined;
    sentences.clear();
    turns.clear();
    view?.destroy();
    view = undefined;
    dropPictures();
    topic = undefined;
    record = undefined;
    lecture = 1;
    earlierTitles = [];
    earlierLecture = false;
    finishSaved = Promise.resolve();
    goingOn = false;
    unread = false;
    afterLast = false;
    reteachLecture = undefined;
    plan = undefined;
    index = undefined;
    made = new Map();
    madeExhibits.clear();
    slideUsed = new Set();
    slideJobs = [];
    slideTurns.clear();
    slidePoints.clear();
    slideUp.clear();
    slideBlocked.clear();
    slideNews = freshNews();
    clearFailedCards();
    retry = undefined;
    log = [];
    books = emptyBooks();
    handSeed = undefined;
    clockBase = 0;
    clockFrom = undefined;
    clockUnsaved = false;
    waited = [];
    waitLine = undefined;
    regenerating = false;
    planLines = [];
    stepLine = undefined;
    voiceFailed = false;
  }

  function close() {
    const t = topic;
    if (!t) return;
    host.log("live-closed", {
      topic: topicKey(t),
      phase,
      ms: clock(),
      turns: turnSeq,
      quick: isQuickTopicKey(topicKey(t)),
      covered: books.covered.length,
      points: plan?.points.length ?? 0,
      elapsedMs: clock(),
      finished: phase === "finished",
      lecture,
    });
    release();
    ownedVoice?.dispose();
    ownedVoice = undefined;
    host.container.textContent = "";
    host.onClose();
  }

  /** Waits, never for long, for the profile update of the topic's lecture
   * that just ended, the tutor already asking the learner to wait, before
   * lecture `n` is written. False when the class was closed or replaced
   * meanwhile. */
  async function profileSettled(
    t: ClassroomTopic,
    mine: number,
    n: number,
    avoidVoice: string | undefined,
  ): Promise<boolean> {
    const key = topicKey(t);
    const refresh = profileRefreshes.get(key);
    if (!refresh) return true;
    lecture = n;
    if (!cancelAsked) void beginWaiting(mine, [avoidVoice]);
    await settledWithin(refresh, LIVE_PROFILE_WAIT_MS);
    if (profileRefreshes.get(key) === refresh) profileRefreshes.delete(key);
    return mine === seq;
  }

  async function open(
    t: ClassroomTopic,
    options: LiveOpenOptions = {},
  ): Promise<void> {
    release();
    const mine = seq;
    topic = t;
    rating = options.rating;
    asked = options;
    others = (host.otherClasses ?? broadcastClasses)(() => {
      otherClassAt = now();
    });
    lastError = undefined;
    restarts = 0;
    turnSeq = 0;
    lastTurn = 0;
    voiceFailureLogged = false;
    // "Regenerate class" on a stored slide class shows the loading screen
    // from the start, while the stored classes are read.
    regenerating = options.regenerate === true;
    prepStarted = now();
    host.log("live-opened", { topic: topicKey(t), depth: t.depth });
    mount(t);
    // The page going away: what was said is saved and the session let go, so
    // it never waits out the relay's idle limit holding a Claude process.
    stopPageHide = onPageHide(() => {
      // The voice stops with the page: the record keeps what was heard.
      if (player && player.state().phase !== "idle") player.stop();
      commitSpeaking();
      // A slide being made is given up: nobody is there to see it.
      stopSlides("class");
      void checkpoint();
      if (session && !session.dead) {
        session.dead = true;
        void client.close(session.id).catch(() => undefined);
      }
      closeOpener();
      // The recogniser's socket is closed too (a request that outlives the
      // page), so it is not billed until the relay's idle limit.
      listen?.close();
    });
    setPhase("preparing");
    const key = topicKey(t);
    let rows: LiveClassRecord[];
    try {
      // As stored: a preparation the page left behind is this file's to
      // pick up or to undo.
      rows = [...(await host.store.loadLectures(key))];
      if (mine !== seq) return;
      // What is written next is decided from these rows, so they must be
      // the topic's own, and a topic that reads as having no first class
      // must have none under its first class's own key: the two reads
      // agree, or nothing is written.
      if (rows.some((row) => lectureOfKey(row.key).topicKey !== key))
        throw new Error(LECTURES_DISAGREE);
      if (
        !rows.some((row) => lectureOfKey(row.key).n === 1) &&
        (await host.store.loadLiveClass(lectureKey(key, 1), { raw: true }))
      )
        throw new Error(LECTURES_DISAGREE);
    } catch (error) {
      if (mine !== seq) return;
      // A failed read is never taken for a topic with no class: that would
      // write a new first class over the one stored (and its photos). The
      // learner is asked to try again, and nothing is written.
      host.log("live-series-read-failed", {
        code: readCode(error),
        at: "open",
      });
      unread = true;
      cancelAsked = false;
      lastError = "LIVE_READ_FAILED";
      retry = () => void open(t, options);
      setPhase("failed", LIVE_CLASSES_UNREAD);
      return;
    }
    if (mine !== seq) return;
    quickAsk = isQuickTopicKey(key)
      ? (options.quick ?? rows.find((row) => row.quick)?.quick)
      : undefined;
    const canWrite = host.canPrepare?.() !== false;
    const lectures = rows
      .map((row) => ({ n: lectureOfKey(row.key).n, row }))
      .sort((a, z) => a.n - z.n);
    const newest = lectures[lectures.length - 1];
    // The lecture to open: the one asked for, else the newest the topic has
    // (lecture 1 when it has none). Every other lecture is left as it is.
    const picked =
      options.lecture !== undefined
        ? lectures.find((l) => l.n === options.lecture)
        : undefined;
    const n = picked?.n ?? newest?.n ?? 1;
    let existing = (picked ?? newest)?.row;
    earlierLecture = !!picked && !!newest && picked.n < newest.n;
    lecture = n;
    learnEarlier(lecturesBefore(rows, n), n);
    // A new class was being written over one the learner had, and the page
    // went away before a plan arrived (or nothing can be written now): the
    // class they had is put back, not lost.
    const kept =
      existing?.state === "preparing" ? existing.replaces : undefined;
    let putBack = false;
    if (
      existing &&
      kept &&
      !options.fresh &&
      (!storedPlan(existing.plan) || !canWrite)
    ) {
      host.log("live-class-put-back");
      try {
        await host.store.saveLiveClass(kept);
        await host.store.deleteLivePicturesFor(
          kept.key,
          livePictureIds(kept.plan),
        );
      } catch (error) {
        host.log("live-save-failed", String(error).slice(0, 200));
      }
      if (mine !== seq) return;
      existing = kept;
      putBack = true;
    }
    const had = storedPlan(existing?.plan);
    const usable =
      existing && had && existing.state !== "preparing" ? existing : undefined;
    if (options.fresh || !usable || existing?.state === "failed") {
      await prepare(
        t,
        options.previous ?? (usable && had ? previousOfPlan(had) : undefined),
        mine,
        !options.fresh,
        usable?.voiceId,
        n,
        // A re-teach whose writing failed (or was left half done) is
        // written again as one.
        existing?.reteach === true,
        // A regeneration picked up again after a reload is still one; an
        // automatic rewrite picked up again is not.
        options.regenerate === true ||
          (existing?.state === "preparing" && existing.regenerate === true),
        options.previous !== undefined || !!usable || !!kept,
      );
      return;
    }
    if (!picked && usable.state === "finished" && !isLastLecture(had)) {
      // A lecture with more to follow is finished: the next one is written
      // now, as a new class (the finished one stays as its recording). With
      // nothing to write it with, the finished one opens as its recording.
      // So does one just put back: the learner was having it rewritten
      // when the page went away, and sees it again (with "Continue to
      // class N" and "Regenerate class") rather than being moved on.
      if (canWrite && n < MAX_LECTURES && !putBack) {
        // Written from the profile as the finished lecture left it: its
        // update may still be under way (the class was closed and opened
        // again at once), so it is waited for here too, never for long.
        if (!(await profileSettled(t, mine, n + 1, usable.voiceId))) return;
        await prepare(t, undefined, mine, true, usable.voiceId, n + 1);
        return;
      }
    } else if (
      !picked &&
      (failedSinceClass(host.attemptRecord?.(t), usable) ||
        failedAfterClass(options.failedAt, usable))
    ) {
      // A failure newer than the topic's newest class means it did not
      // work: a new class is written, as the scripted class decides it
      // (classroom.ts). After a finished last lecture that is one more
      // lecture, written from the attempt record and the earlier lectures
      // (which stay as recordings); a class not yet finished is rewritten
      // in its place.
      if (canWrite) {
        const next = usable.state === "finished" && n < MAX_LECTURES;
        reteachLecture = next ? n + 1 : n;
        if (next)
          await prepare(t, undefined, mine, false, usable.voiceId, n + 1, true);
        else
          await prepare(
            t,
            previousOfPlan(had!),
            mine,
            false,
            usable.voiceId,
            n,
            true,
          );
        return;
      }
      // No new class can be written here now. The path's re-teach goes to
      // the slide class, which can still write one; a class the learner
      // opened themselves opens as it is (a finished one as its recording).
      if (options.failedAt !== undefined && host.slideClass) return useSlides();
    }
    // No preparation follows: a Cancel pressed so far has nothing to stop.
    cancelAsked = false;
    if (usable.state === "finished") {
      // A finished class opens as its recording; "Regenerate class" writes a
      // new one, where the scripted class offers the same two.
      record = usable;
      plan = had;
      index = planBlocks(had!);
      const urls = await loadPictures(had!, usable.made);
      if (mine !== seq) {
        for (const url of urls.values()) objectUrl.revoke(url);
        return;
      }
      pictureUrls = urls;
      readyExhibits = takeExhibits(had!, usable, urls);
      await voiceService();
      if (mine !== seq) return;
      classVoiceId = voiceAvailable ? usable.voiceId : undefined;
      handSeed =
        typeof usable.hand?.seed === "string"
          ? usable.hand.seed
          : (usable.voiceId ?? usable.key);
      log = [...usable.log];
      books = restoreBooks(usable);
      // The finished screen says how long the class took.
      clockBase = usable.elapsedMs ?? usable.log[usable.log.length - 1]?.t ?? 0;
      clockFrom = undefined;
      if (!usable.log.length) return setPhase("finished");
      startReplay(0);
      return;
    }
    await connect(usable, mine, usable.log.length > 0);
  }

  return {
    open,
    close,
    /** Lets the class go without telling the host: another class is taking
     * the same place on the page. */
    release,
    newClass,
    restartClass,
    isOpen: () => topic !== undefined,
    current: () => topic,
    /** The open class for a bug report; undefined when none is open. */
    describe(): LiveClassReport | undefined {
      if (!topic) return undefined;
      return {
        quick: isQuick(),
        topic: topicKey(topic),
        name: topic.name,
        depth: topic.depth,
        live: true,
        stage: phase,
        replay: !!replay,
        ...(paused ? { paused } : {}),
        sentencesQueued: player?.state().queued ?? 0,
        turnInFlight: !!gen,
        turns: turnSeq,
        restarts,
        ...(lastError ? { lastErrorCode: lastError } : {}),
        ...(session
          ? { sessionAgeMs: Math.round(now() - session.openedAt) }
          : {}),
        elapsedMs: clock(),
        covered: books.covered.length,
        points: plan?.points.length ?? 0,
        checksAnswered: Object.keys(books.checks).length,
        checks: plan?.checks.length ?? 0,
        exhibitsShown: books.shown.length,
        logEntries: log.length,
        marks: books.marks.list.length,
        scratch: !!books.scratch,
        listening:
          listen?.state() === "open" || listen?.state() === "opening"
            ? "streamed"
            : listen?.state() === "fallback"
              ? "batch"
              : "off",
        opener: !!opener && !opener.dead && !openerOff,
        voice: !!classVoiceId && voiceOn,
        micMuted,
        history: books.transcript.map(({ role, text }) => ({ role, text })),
      };
    },
  };
}

export type LiveClass = ReturnType<typeof createLiveClass>;
