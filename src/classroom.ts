/**
 * The classroom: asks the relay for a deck, validates and stores it, and runs
 * the narrated lesson through the player and its view. Decks, check answers,
 * verdicts, the learner's notes and the conversation live only in the
 * classroom database; nothing here reads or writes the learner's record
 * (docs/CLASSROOM.md, "What it never does").
 *
 * The stylesheet, src/classroom.css, is imported from main.ts with the other
 * stylesheets, not here, so this module loads in node tests.
 */
import {
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import {
  CLASSROOM_METHODS,
  normalizeDeck,
  normalizeTeacherReply,
  parseScript,
} from "../scripts/lib/classroom-schema.mjs";
import type { AttemptRecord } from "./attempt-record";
import type {
  ClassroomDeck,
  TeacherReply,
} from "../scripts/lib/classroom-schema.mjs";
import { pictureRequest } from "./bridge-client";
import type { bridgeRequest } from "./bridge-client";
import { createPlayer } from "./classroom-player";
import { summariseFinish, verdictWords } from "./classroom-finish";
import {
  figureCount,
  figurePayload,
  makeFigures,
  pictureIdsOf,
} from "./classroom-figures";
import {
  followStream,
  heardLine,
  prepSteps,
  startStream,
} from "./classroom-progress";
import type { FigureProgress, StreamState } from "./classroom-progress";
import { formatElapsed } from "./dom";
import type {
  HistoryTurn,
  Player,
  PlayerPhase,
  TurnRequest,
} from "./classroom-player";
import type { ClassroomStore } from "./classroom-store";
import { classResultOf, learnerWords } from "./classroom-intake";
import type { IntakeController } from "./classroom-intake";
import { topicKey } from "./classroom-types";
import { QUICK_TRACK } from "./lesson-cards";
import { failedAfterClass } from "./learning-flow";
import { topicQuestion } from "./topic-questions";
import type {
  CheckVerdict,
  ClassroomTopic,
  DeckRecord,
  NoteRecord,
  Rating,
  TopicProfile,
} from "./classroom-types";
import { createMic } from "./classroom-mic";
import type { MicFactory } from "./classroom-mic";
import { createVoiceClient } from "./classroom-voice";
import type { VoiceClient } from "./classroom-voice";
import { mountClassroomView } from "./classroom-view";
import type { ClassroomView } from "./classroom-view";
import { isRecord } from "./records";
import { keepsVoice } from "./tutor-voice";
import type { VoiceChoice } from "./tutor-voice";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import type { ClassDetour } from "../scripts/lib/classroom-schema.mjs";

export interface ClassroomHost {
  container: HTMLElement;
  request: typeof bridgeRequest;
  capabilities(): string[];
  curriculum(track: string): string;
  store: ClassroomStore;
  /** The learner's notes and what the tutor made of them. */
  intake: IntakeController;
  voice?: VoiceClient;
  /** Which tutor voices the learner chose in Settings; any when not given. */
  voiceChoice?: () => VoiceChoice;
  /** Finds a photo for a slide; the app's own route unless a test gives one. */
  picture?: typeof pictureRequest;
  mic?: MicFactory;
  reducedMotion(): boolean;
  log(type: string, data?: unknown): void;
  onClose(): void;
  onFinished?(topic: ClassroomTopic): void;
  takeQuestion?(topic: ClassroomTopic): string | undefined;
  /** What the learner has tried on the topic; a failure later than the stored
   * class makes the next open write a new class instead of reusing it. */
  attemptRecord?: (topic: ClassroomTopic) => AttemptRecord | undefined;
  /** How this learner learns, from the route planner (docs/LEARNING_PATH.md §9). */
  learnerStyle?: () => LearnerStyle | undefined;
  /** Every topic on the learner's path, so a class can name its detours. */
  pathTopics?: () => { key: string; name: string }[];
  /** A class recorded detours into earlier topics. */
  onDetours?: (from: string, detours: ClassDetour[]) => void;
  /** Asked each time a class is about to be written. True means the host
   * took it (the live class, docs/LIVE_TUTOR_PLAN.md): the scripted class
   * steps aside without writing one. Stored classes still open here. */
  newClass?: (
    topic: ClassroomTopic,
    ask: {
      rating?: Rating;
      /** The stored class the new one replaces. */
      previous?: { title: string; outline: string[] };
      /** The learner pressed "Regenerate class" (not an automatic re-teach). */
      regenerate?: boolean;
    },
  ) => boolean;
}

/** What a bug report says about the open class: ids, counts and states. The
 * class chat is included so the report can offer it behind its own checkbox. */
export interface ClassroomReport {
  /** The topic's key ("PY:T05") and its curriculum name. */
  topic: string;
  name: string;
  depth: number;
  /** Which classroom screen is up. */
  stage: "opening" | "note" | "message" | "preparing" | "class" | "finished";
  /** The running class, when one is playing. */
  slide?: number;
  slideCount?: number;
  phase?: PlayerPhase;
  muted?: boolean;
  /** A raised-hand question is open and the class will not move on. */
  thread?: boolean;
  /** The teacher waits for the learner's reply. */
  waiting?: boolean;
  checksAnswered?: number;
  voice?: boolean;
  error?: string;
  history?: HistoryTurn[];
}

export const NO_CAPABILITY = "Connect Claude to take a class.";
/** A stored class that could not be read is never taken for "no class": a
 * class written then would replace it. */
export const CLASS_UNREAD =
  "Your class on this topic could not be read just now. Nothing was changed. Try again.";
/** An error's name only, never its message (it can hold any text). */
const readCode = (error: unknown) =>
  error instanceof Error && error.name ? error.name : "unknown";
export const PREPARING = "Preparing your class…";
export const CANCEL = "Cancel";
export const READING_NOTE = "Reading your note…";
export const VOICE_OFF = "Voice off";
const SAVE_DELAY_MS = 400;

/** The validator the host gives the store. */
export const validateDeck = (value: unknown): ClassroomDeck | undefined => {
  try {
    // A class saved before methods existed has none: it still loads, with [].
    if (
      isRecord(value) &&
      (!Object.hasOwn(value, "methods") ||
        (Array.isArray(value.methods) && value.methods.length === 0))
    )
      return {
        ...normalizeDeck({ ...value, methods: [CLASSROOM_METHODS[0]] }).deck,
        methods: [],
      };
    return normalizeDeck(value).deck;
  } catch {
    return undefined;
  }
};

/** The class microphone the app uses: muting it lets the microphone go. */
export const defaultMic: MicFactory = (events) => createMic(events);

/** True when the learner failed on the topic after the stored class was
 * finished (or, if unfinished, created): the class did not work, so a new one
 * is written instead of replaying it. */
export function failedSinceClass(
  attempts: AttemptRecord | undefined,
  stored: Pick<DeckRecord, "createdAt" | "finishedAt">,
): boolean {
  const failedAt = attempts?.lastFailureAt;
  const taughtAt = stored.finishedAt ?? stored.createdAt;
  if (failedAt === undefined) return false;
  return Date.parse(failedAt) > Date.parse(taughtAt);
}

/** What a regenerated class is told about the class it replaces, so the new
 * one can open, flow and be titled differently. */
export interface PreviousClass {
  title: string;
  /** The opening slide's narration, without its marks. */
  opening: string;
  /** Every slide title, in order. */
  outline: string[];
}

/** Longest opening narration sent back with a regeneration request. */
const PREVIOUS_OPENING_MAX = 600;

/** The `previousClass` field for a class that is being replaced. */
export function previousClassOf(deck: ClassroomDeck): PreviousClass {
  let opening = "";
  const first = deck.slides[0];
  if (first) {
    try {
      opening = parseScript(first.script).spoken;
    } catch {
      opening = first.script.replace(/\[\[[^\]]*\]\]/g, " ");
    }
  }
  return {
    title: deck.title,
    opening: opening.replace(/\s+/g, " ").trim().slice(0, PREVIOUS_OPENING_MAX),
    outline: deck.slides.map((s) => s.title),
  };
}

/** The `classroom` request, as docs/CLASSROOM.md gives it. The learner's own
 * words and the tutor's profile are optional; the legacy rating is sent only
 * when there is no profile. */
export function classroomPayload(
  topic: ClassroomTopic,
  rating: Rating | undefined,
  requestId: string,
  curriculum: string,
  previousClass?: PreviousClass,
  learner: {
    words?: string;
    profile?: TopicProfile;
    style?: LearnerStyle;
  } = {},
  followUp: {
    attemptRecord?: AttemptRecord;
    methodsTried?: string[];
    pathTopics?: { key: string; name: string }[];
  } = {},
) {
  const { attemptRecord, methodsTried, pathTopics } = followUp;
  return {
    requestId,
    ...(pathTopics?.length ? { pathTopics } : {}),
    ...(attemptRecord
      ? {
          attemptRecord: {
            ...attemptRecord,
            solid: attemptRecord.solid.slice(0, 8),
            improving: attemptRecord.improving.slice(0, 8),
            stuck: attemptRecord.stuck.slice(0, 8),
          },
        }
      : {}),
    ...(methodsTried?.length ? { methodsTried } : {}),
    ...(topic.track === "TS" && /^T0[1-5]$/.test(topic.id)
      ? { contrastWith: "python" }
      : {}),
    topic: {
      track: topic.track,
      id: topic.id,
      name: topic.name,
      depth: topic.depth,
      objectives: topic.objectives.map((o) => ({
        id: o.id,
        description: o.description,
      })),
    },
    ...(rating !== undefined && !learner.profile ? { rating } : {}),
    ...(learner.words ? { learnerWords: learner.words } : {}),
    ...(learner.profile ? { learnerProfile: learner.profile } : {}),
    ...(learner.style ? { learnerStyle: learner.style } : {}),
    ...(previousClass !== undefined ? { previousClass } : {}),
    classroomPolicy: CLASSROOM_POLICY,
    curriculum,
  };
}

/** The `classroom-turn` request: the player's turn plus its id and policy. */
export function classroomTurnPayload(
  request: TurnRequest,
  requestId: string,
  learnerProfile?: TopicProfile,
  learnerStyle?: LearnerStyle,
) {
  return {
    requestId,
    ...request,
    ...(learnerProfile ? { learnerProfile } : {}),
    ...(learnerStyle ? { learnerStyle } : {}),
    classroomPolicy: CLASSROOM_TURN_POLICY,
  };
}

/** The deck of a `classroom` reply. Throws, in plain words, when the reply is
 * for another request or the deck breaks a rule. */
export function acceptDeck(reply: unknown, requestId: string): ClassroomDeck {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new Error("The reply was not for this class.");
  try {
    return normalizeDeck(reply.deck).deck;
  } catch (error) {
    throw new Error(
      `The class that came back was not usable: ${
        error instanceof Error ? error.message : "unknown problem"
      }`.slice(0, 300),
    );
  }
}

/** The detours of a class that name a path topic other than its own; the
 * relay checks the same, and the app does not trust it. */
export function classDetours(
  deck: ClassroomDeck,
  own: string,
  pathTopics: { key: string }[] | undefined,
): ClassDetour[] {
  const keys = new Set((pathTopics ?? []).map((t) => t.key));
  return (deck.detours ?? []).filter(
    (d) => d.topic !== own && keys.has(d.topic),
  );
}

/** A `classroom-turn` reply, checked for the kind of turn asked. */
export function acceptTeacherReply(
  reply: unknown,
  kind: "question" | "check",
): TeacherReply {
  if (!isRecord(reply)) throw new Error("The teacher's reply was not usable.");
  return normalizeTeacherReply(
    {
      text: reply.text,
      resume: reply.resume,
      ...(reply.verdict !== undefined ? { verdict: reply.verdict } : {}),
      ...(reply.resolved !== undefined ? { resolved: reply.resolved } : {}),
    },
    kind,
  );
}

/** How the checks of a finished class went. */
export function checkTally(
  deck: ClassroomDeck,
  checks: Record<string, CheckVerdict>,
) {
  const out = { total: 0, right: 0, partly: 0, "not-yet": 0, skipped: 0 };
  for (const slide of deck.slides) {
    if (!slide.check) continue;
    out.total++;
    const verdict = checks[slide.id];
    if (verdict) out[verdict]++;
  }
  return out;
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

const TRACK_NAMES: Record<string, string> = {
  PY: "Python",
  TS: "TypeScript",
  PE: "Product engineering",
};

/** Where a topic sits for the learner: "Python · Topic 3 of 12 · Loops" on
 * the learner's path, "Python · Loops" off it. */
export function classLocation(
  topic: ClassroomTopic,
  pathTopics: { key: string; name: string }[] | undefined,
): string {
  if (topic.track === QUICK_TRACK) return "One-off lesson";
  const track = TRACK_NAMES[topic.track] ?? topic.track;
  const list = pathTopics ?? [];
  const at = list.findIndex((p) => p.key === topicKey(topic));
  return at >= 0
    ? `${track} · Topic ${at + 1} of ${list.length} · ${topic.name}`
    : `${track} · ${topic.name}`;
}

/** True under the Vite dev server; node tests have no import.meta.env. */
function isDevServer(): boolean {
  return (
    (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV === true
  );
}

function button(label: string, className: string, run: () => void) {
  const b = make("button", className, label);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

/** Where the voice of the class opened last is remembered, so the next new
 * class is drawn a different one (as Interview Helper skips the voice of the
 * call before). */
const LAST_VOICE_KEY = "study:classroom-last-voice";

export function recentVoice(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(LAST_VOICE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function rememberVoice(voiceId: string) {
  try {
    globalThis.localStorage?.setItem(LAST_VOICE_KEY, voiceId);
  } catch {
    // Private browsing: the next draw may repeat a voice, nothing more.
  }
}

/** Where a stored class opens: its saved slide, or the start once it was
 * played to its end. A finished class that is being replayed keeps
 * `finishedAt` (the topic's class has been taken, so its question stays
 * reachable) and reopens where the replay was left. */
export function resumeSlide(rec: DeckRecord): number {
  const last = (rec.deck?.slides.length ?? 1) - 1;
  if (rec.finishedAt && rec.slide >= last) return 0;
  return Math.max(0, Math.min(last, rec.slide));
}

/** The record of a class played again from its first slide ("Replay the
 * class", "Start over"): its place and check verdicts are cleared. A finished
 * class stays finished, so replaying it never takes the topic's question
 * away (learning-flow.ts reads `finishedAt`); finishing the replay renews it. */
export function replayRecord(rec: DeckRecord): DeckRecord {
  return { ...rec, slide: 0, checks: {} };
}

export function createClassroom(host: ClassroomHost) {
  let topic: ClassroomTopic | undefined;
  let rating: Rating | undefined;
  let seq = 0;
  let view: ClassroomView | undefined;
  let player: Player | undefined;
  let record: DeckRecord | undefined;
  /** Which screen is up, for bug reports. */
  let stage: ClassroomReport["stage"] = "opening";
  /** Whether the class on screen plays with a voice; a saved voice id alone
   * does not say so, because the voice service can be off. */
  let classVoice = false;
  /** The player's log entries, named as the classroom's in diagnostics. */
  const playerLog = (type: string, data?: unknown) =>
    host.log(type.startsWith("classroom-") ? type : `classroom-${type}`, data);
  /** The learner's raised-hand questions in the class that is running. */
  let questions: string[] = [];
  let pending:
    { slide: number; checks: Record<string, CheckVerdict> } | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let ownedVoice: VoiceClient | undefined;
  let available: boolean | undefined;
  /** Stops the request that is writing the class being prepared. */
  let prepAbort: AbortController | undefined;
  /** The clock on the preparing screen, while a class is being written. */
  let prepClock: ReturnType<typeof setInterval> | undefined;
  /** Stops the figure pass of the class being prepared. */
  let figuresAbort: AbortController | undefined;
  /** The object URLs of the running class's photos, by picture id. */
  let pictureUrls = new Map<string, string>();

  const shell = make("div", "classroom-shell");
  const tools = make("div", "classroom-tools");
  const body = make("div", "classroom-body");
  shell.append(tools, body);

  const save = (value: DeckRecord) =>
    host.store
      .putDeck(value)
      .catch((error: unknown) =>
        host.log("classroom-save-failed", String(error)),
      );

  function flushSave() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!pending || !record) {
      pending = undefined;
      return;
    }
    record = { ...record, slide: pending.slide, checks: pending.checks };
    pending = undefined;
    void save(record);
  }

  function saveProgress(slide: number, checks: Record<string, CheckVerdict>) {
    pending = { slide, checks };
    if (saveTimer === undefined)
      saveTimer = setTimeout(flushSave, SAVE_DELAY_MS);
  }

  /** Ends the running class: saves its place, stops audio and recording. */
  function stopClass() {
    // Leaving the preparing screen (Cancel, Close, another run) ends the
    // request that is writing the class and the figure pass. The relay stops
    // the Claude call at once when the request closes: classroom operations
    // get no abandoned-call grace in the gateway.
    prepAbort?.abort();
    prepAbort = undefined;
    figuresAbort?.abort();
    figuresAbort = undefined;
    if (prepClock !== undefined) clearInterval(prepClock);
    prepClock = undefined;
    flushSave();
    player?.destroy();
    player = undefined;
    view?.destroy();
    view = undefined;
    // The photos of the class that ended are let go with it.
    for (const url of pictureUrls.values()) URL.revokeObjectURL(url);
    pictureUrls = new Map();
  }

  /** Object URLs for the photos a class holds, from the picture store. A
   * photo whose bytes are missing is simply left out. */
  async function loadPictureUrls(deck: ClassroomDeck) {
    const ids = pictureIdsOf(deck);
    const urls = new Map<string, string>();
    if (!ids.length) return urls;
    try {
      const blobs = await host.store.loadPictures(ids);
      for (const [id, blob] of blobs) urls.set(id, URL.createObjectURL(blob));
    } catch (error) {
      host.log("classroom-pictures-read-failed", String(error));
    }
    return urls;
  }

  /** Swaps the screen. When the learner's focus was in the screen being
   * replaced (the class they were using), it moves to the new one, so the
   * keyboard and screen readers follow instead of landing on the page. */
  function showScreen(box: HTMLElement, focus: HTMLElement = box) {
    const active = document.activeElement;
    const had = active === document.body || body.contains(active);
    body.replaceChildren(box);
    if (!had) return;
    focus.tabIndex = -1;
    focus.focus?.({ preventScroll: true });
  }

  function message(
    text: string,
    actions: { label: string; run: () => void }[],
    lead?: string,
  ) {
    stopClass();
    stage = "message";
    tools.hidden = true;
    const box = make("div", "classroom-message");
    if (topic)
      box.appendChild(
        make(
          "p",
          "classroom-location",
          classLocation(topic, host.pathTopics?.()),
        ),
      );
    if (lead) box.appendChild(make("p", "classroom-summary", lead));
    const p = make("p", "classroom-message-text", text);
    p.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    for (const a of actions)
      row.appendChild(button(a.label, "classroom-action", a.run));
    box.append(p, row);
    showScreen(box);
    return { box, text: p };
  }

  /** The preparing screen: the steps so far, the slide being written and an
   * elapsed clock, so a class that takes minutes never looks stuck, and a
   * Cancel button that gives the class up. */
  function showPreparing(lead: string | undefined, onCancel: () => void) {
    const { box, text: headline } = message(PREPARING, [], lead);
    stage = "preparing";
    // The step being worked on is announced here, not on the headline.
    headline.removeAttribute?.("role");
    const status = make("p", "visually-hidden");
    status.setAttribute("role", "status");
    const bar = make("div", "generation-bar");
    bar.setAttribute("aria-hidden", "true");
    bar.appendChild(make("span"));
    const list = make("ol", "generation-steps");
    const clock = make("strong");
    const elapsed = make("p", "generation-elapsed");
    elapsed.setAttribute("aria-hidden", "true");
    const hint = make("span");
    elapsed.append("Elapsed ", clock, hint);
    // Time since Claude last sent anything; amber with a note when it is long.
    const heard = make("p", "generation-heard");
    heard.hidden = true;
    const quietNote = make("p", "generation-heard-note");
    quietNote.hidden = true;
    const quietStatus = make("p", "visually-hidden");
    quietStatus.setAttribute("role", "status");
    const wrap = make("div", "generation-progress classroom-preparing");
    wrap.append(status, bar, list, elapsed, heard, quietNote, quietStatus);
    const row = make("div", "classroom-row classroom-preparing-actions");
    const cancel = button(CANCEL, "classroom-action", () => {
      // One press is enough: the button goes quiet while the class is put back.
      cancel.disabled = true;
      onCancel();
    });
    row.appendChild(cancel);
    box.append(wrap, row);
    const started = Date.now();
    let stream: StreamState = startStream();
    let lastText: number | undefined;
    let quietSaid = false;
    let figures: FigureProgress | undefined;
    let said = "";
    const draw = () => {
      const steps = prepSteps(stream.stage, stream.progress, figures);
      list.replaceChildren(
        ...steps.map((step) => make("li", step.state, step.label)),
      );
      // The live line changes only when the step does, never with the clock.
      const active = steps.find((step) => step.state === "active")?.label;
      if (active && active !== said) {
        said = active;
        status.textContent = `${PREPARING} ${active}.`;
      }
    };
    const tick = () => {
      const ms = Date.now() - started;
      clock.textContent = formatElapsed(ms);
      hint.textContent =
        ms >= 45_000
          ? " · Still working: a full class can take a few minutes to write."
          : "";
      const line = heardLine(
        lastText === undefined ? undefined : Date.now() - lastText,
        stream.stage,
      );
      heard.hidden = !line;
      heard.textContent = line?.text ?? "";
      heard.className = line?.quiet
        ? "generation-heard is-quiet"
        : "generation-heard";
      quietNote.hidden = !line?.quiet;
      quietNote.textContent = line?.note ?? "";
      // Said once, when the silence begins, not on every tick.
      if (line?.quiet && !quietSaid) {
        quietSaid = true;
        quietStatus.textContent = "No word from Claude for 2 minutes.";
      } else if (!line?.quiet && quietSaid) {
        quietSaid = false;
        quietStatus.textContent = "";
      }
    };
    draw();
    tick();
    prepClock = setInterval(tick, 1000);
    return {
      text(sofar: string) {
        if (sofar || stream.sawText) lastText = Date.now();
        const next = followStream(stream, sofar);
        const same =
          next.stage === stream.stage &&
          next.progress.title === stream.progress.title &&
          next.progress.slides.length === stream.progress.slides.length;
        stream = next;
        if (!same) draw();
        tick();
      },
      /** The figure pass began (`total` figures) or one more was drawn. */
      drawing(total: number, drawn: number) {
        figures = { total, drawn };
        stream = { ...stream, stage: "drawing" };
        draw();
      },
      checking() {
        stream = { ...stream, stage: "checking" };
        draw();
      },
    };
  }

  function close() {
    if (!topic) return;
    seq++;
    const last = player?.state();
    host.log("classroom-closed", {
      topic: topicKey(topic),
      stage,
      ...(last
        ? { slide: last.slide, slides: last.slideCount, phase: last.phase }
        : {}),
    });
    stopClass();
    ownedVoice?.dispose();
    ownedVoice = undefined;
    host.container.textContent = "";
    topic = undefined;
    record = undefined;
    host.onClose();
  }

  /** Lets the class go without telling the host: another class is taking
   * the same place on the page. */
  function release() {
    if (!topic) return;
    seq++;
    stopClass();
    ownedVoice?.dispose();
    ownedVoice = undefined;
    topic = undefined;
    record = undefined;
  }

  function showFinished(
    t: ClassroomTopic,
    deck: ClassroomDeck,
    checks: Record<string, CheckVerdict>,
  ) {
    stopClass();
    stage = "finished";
    tools.hidden = true;
    const sum = summariseFinish(deck, checks, questions);
    const box = make("div", "classroom-message classroom-finished");
    box.appendChild(
      make("p", "classroom-location", classLocation(t, host.pathTopics?.())),
    );
    const heading = make("h2", "classroom-title", "Class finished");
    box.appendChild(heading);
    box.appendChild(make("p", "classroom-finish-headline", sum.headline));
    if (sum.total > 0) box.appendChild(make("p", "classroom-tally", sum.tally));
    if (sum.workOnFirst.length) {
      const work = make("section", "classroom-finish-work");
      work.setAttribute("aria-label", "Work on first");
      work.appendChild(make("h3", "classroom-finish-heading", "Work on first"));
      const list = make("ul", "classroom-finish-list");
      for (const item of sum.workOnFirst) {
        const li = make("li");
        li.append(
          make("strong", undefined, `${item.slideTitle}: `),
          `${item.prompt} (${verdictWords(item.verdict)})`,
        );
        list.appendChild(li);
      }
      work.appendChild(list);
      box.appendChild(work);
    }
    if (sum.questions.length) {
      const asked = make("section", "classroom-finish-questions");
      asked.setAttribute("aria-label", "Your questions");
      asked.appendChild(
        make("h3", "classroom-finish-heading", "Questions you asked"),
      );
      const list = make("ul", "classroom-finish-list");
      for (const q of sum.questions) list.appendChild(make("li", undefined, q));
      asked.appendChild(list);
      box.appendChild(asked);
    }
    const reason = make("p", "classroom-error");
    reason.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    const take = host.takeQuestion;
    if (take)
      row.appendChild(
        button("Take the question now", "classroom-action", () => {
          const why = take(t);
          if (why) reason.textContent = why;
          else close();
        }),
      );
    const again = record;
    if (again?.deck)
      row.appendChild(
        button("Replay the class", "classroom-action", () => {
          const fresh = replayRecord(again);
          const m = ++seq;
          void save(fresh);
          void launch(fresh, 0, {}, false, m);
        }),
      );
    row.appendChild(button("Close", "classroom-action", close));
    box.append(reason, row);
    showScreen(box, heading);
  }

  function finishClass(
    t: ClassroomTopic,
    deck: ClassroomDeck,
    checks: Record<string, CheckVerdict>,
  ) {
    pending = { slide: deck.slides.length - 1, checks };
    flushSave();
    if (record) {
      record = { ...record, finishedAt: new Date().toISOString() };
      void save(record);
    }
    // Nothing blocks on this: a failed reading is logged and ignored.
    void host.intake
      .afterClass(t, classResultOf(deck, checks, [...questions]))
      .catch((error: unknown) =>
        host.log("topic-intake-after-class-failed", String(error)),
      );
    host.onFinished?.(t);
    showFinished(t, deck, checks);
  }

  /** What the class request carries about the learner: their own words, and
   * the profile when the tutor read them. */
  function learnerFor(t: ClassroomTopic) {
    const note = host.intake.note(topicKey(t));
    const words = learnerWords(note);
    const profile =
      note?.state === "ready" && note.profile ? note.profile : undefined;
    const style = host.learnerStyle?.();
    return {
      ...(words ? { words } : {}),
      ...(profile ? { profile } : {}),
      ...(style ? { style } : {}),
    };
  }

  /** The voice client, and whether the voice service is on (asked once each
   * time the classroom opens). */
  async function voiceService() {
    const voice = host.voice ?? (ownedVoice ??= createVoiceClient());
    if (available === undefined) {
      try {
        available = (await voice.status()).available;
      } catch {
        available = false;
      }
    }
    return { voice, on: available === true };
  }

  /** Draws a voice for a class, of the gender chosen in Settings and none of
   * `avoid` or the voice of the class opened last. Undefined, never a
   * failure, when the voice is off or no voice could be drawn: the class is
   * then spoken in the default voice. */
  async function drawVoice(
    avoid: (string | undefined)[],
    signal?: AbortSignal,
  ): Promise<Pick<DeckRecord, "voiceId" | "voiceGender"> | undefined> {
    const { voice, on } = await voiceService();
    if (!on || signal?.aborted) return undefined;
    const skip = [...avoid, recentVoice()].filter(
      (id, at, all): id is string => !!id && all.indexOf(id) === at,
    );
    try {
      const drawn = await voice.draw(
        host.voiceChoice?.() ?? "any",
        skip,
        signal,
      );
      return { voiceId: drawn.voiceId, voiceGender: drawn.gender };
    } catch (error) {
      if (!signal?.aborted)
        host.log("classroom-voice-draw-failed", String(error));
      return undefined;
    }
  }

  async function launch(
    rec: DeckRecord,
    startSlide: number,
    checks: Record<string, CheckVerdict>,
    resumed: boolean,
    mine: number,
    /** The voice of the class this one replaces. */
    avoidVoice?: string,
  ) {
    const deck = rec.deck;
    const t = topic;
    if (!deck || !t) return;
    const urls = await loadPictureUrls(deck);
    const drop = () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
    if (mine !== seq) return drop();
    const { voice, on: voiceOn } = await voiceService();
    if (mine !== seq) return drop();
    // A class keeps its voice for as long as Settings allows it. A class
    // written now already has the voice drawn while it was written; one
    // without a voice (saved before voices were drawn, or whose draw failed),
    // or whose voice no longer fits the Settings choice, draws one here.
    if (voiceOn && !keepsVoice(rec, host.voiceChoice?.() ?? "any")) {
      const drawn = await drawVoice([avoidVoice, rec.voiceId]);
      if (mine !== seq) return drop();
      if (
        drawn &&
        (drawn.voiceId !== rec.voiceId || drawn.voiceGender !== rec.voiceGender)
      ) {
        rec = { ...rec, ...drawn };
        void save(rec);
      }
    }
    stopClass();
    const voiceId = voiceOn ? rec.voiceId : undefined;
    if (voiceId) rememberVoice(voiceId);
    stage = "class";
    classVoice = !!voiceId;
    pictureUrls = urls;
    record = rec;
    questions = [];
    // Mute releases the microphone completely (classroom-mic.ts): the app
    // never keeps it open while muted, so the browser's recording light goes
    // off and nothing is heard until the learner unmutes.
    const makeMic = voiceOn ? (host.mic ?? defaultMic) : undefined;

    tools.hidden = false;
    tools.replaceChildren();
    if (resumed)
      tools.appendChild(
        button("Start over", "classroom-action", () => {
          const fresh = replayRecord(rec);
          const m = ++seq;
          void save(fresh);
          void launch(fresh, 0, {}, false, m);
        }),
      );
    tools.appendChild(
      button("Regenerate class", "classroom-action", () => {
        const m = ++seq;
        void generate(t, rating, previousClassOf(deck), m, undefined, true);
      }),
    );
    if (isDevServer())
      tools.appendChild(
        button("Regenerate (dev)", "classroom-action", () => {
          const m = ++seq;
          void generate(t, rating, undefined, m, undefined, true);
        }),
      );

    const viewHost = make("div", "classroom-view");
    body.replaceChildren(viewHost);
    let finished = false;
    let shownSlide = startSlide;
    const mounted = mountClassroomView({
      container: viewHost,
      deck,
      reducedMotion: host.reducedMotion,
      ...(makeMic
        ? {
            mic: makeMic,
            transcribe: (blob: Blob) => voice.transcribe(blob),
          }
        : {}),
      onClose: close,
      location: classLocation(t, host.pathTopics?.()),
      tools,
      pictureUrl: (id) => pictureUrls.get(id),
      ...(voiceOn ? {} : { voiceNote: VOICE_OFF }),
    });
    view = mounted;
    const made = createPlayer({
      deck,
      speaker: mounted.speaker,
      hasPicture: (id) => pictureUrls.has(id),
      voice: voiceOn
        ? { speak: (text) => voice.speak(text, undefined, voiceId) }
        : undefined,
      teacher: async (request) => {
        const note = host.intake.note(topicKey(t));
        const reply = await host.request(
          "classroom-turn",
          classroomTurnPayload(
            request,
            crypto.randomUUID(),
            note?.state === "ready" ? note.profile : undefined,
            host.learnerStyle?.(),
          ),
        );
        const accepted = acceptTeacherReply(reply, request.kind);
        // Only the message that opens a question is listed, and only once its
        // reply is accepted: a failed send that is retried is not listed twice,
        // and the follow-ups of a thread ("got it", "why?") belong to it.
        if (
          request.kind === "question" &&
          !request.thread?.length &&
          request.learner.trim()
        )
          questions.push(request.learner.trim());
        return accepted;
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
      clearTimer: (id) =>
        globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
      onChange: (state) => {
        mounted.render(state);
        if (state.slide !== shownSlide) {
          shownSlide = state.slide;
          host.log("classroom-slide", {
            slide: state.slide,
            slides: state.slideCount,
          });
        }
        if (state.phase === "finished" && !finished) {
          finished = true;
          finishClass(t, deck, state.checks);
        }
      },
      log: playerLog,
      startSlide,
      checks,
      onProgress: saveProgress,
    });
    player = made;
    mounted.attach(made);
    host.log("classroom-ready", {
      topic: topicKey(t),
      slides: deck.slides.length,
      slide: startSlide,
      resumed,
      voice: !!voiceId,
    });
    void made.start();
  }

  /** Draws the figures the new class asks for, before it opens, and returns
   * the class with the drawn ones filled in and the rest removed. A class
   * whose figures are already drawn is returned as it is. */
  async function drawFigures(
    deck: ClassroomDeck,
    prep: { drawing(total: number, drawn: number): void; checking(): void },
    mine: number,
    deckKey: string,
  ): Promise<ClassroomDeck> {
    const total = figureCount(deck);
    if (!total) return deck;
    let drawn = 0;
    prep.drawing(total, drawn);
    const abort = new AbortController();
    figuresAbort = abort;
    const next = await makeFigures({
      deck,
      signal: abort.signal,
      request: (job, signal) =>
        host.request("classroom-figure", figurePayload(job), { signal }),
      requestPhoto: (job, signal) =>
        (host.picture ?? pictureRequest)(
          {
            requestId: job.requestId,
            search: job.search,
            shows: job.shows,
            alt: job.alt,
            slide: job.slide,
          },
          signal,
        ),
      storePicture: (id, photo) =>
        host.store.savePicture(
          id,
          deckKey,
          photo.mediaType,
          new Blob([photo.bytes as BlobPart], { type: photo.mediaType }),
        ),
      discardPicture: (id) => host.store.deletePicture?.(id),
      onEvent: (event) => {
        if (event.outcome === "drawn") drawn++;
        if (mine === seq) prep.drawing(total, drawn);
        if (event.outcome !== "drawn")
          host.log(
            event.kind === "photo" ? "classroom-photo" : "classroom-figure",
            `${event.outcome} (slide ${event.slide + 1}, ${event.ms} ms)`,
          );
      },
    });
    if (figuresAbort === abort) figuresAbort = undefined;
    if (mine === seq) prep.checking();
    return next;
  }

  /** Lets go of the stored photos of a class that will not be saved. */
  function releasePictures(deck: ClassroomDeck) {
    for (const id of pictureIdsOf(deck))
      void Promise.resolve(host.store.deletePicture?.(id)).catch(
        () => undefined,
      );
  }

  async function generate(
    t: ClassroomTopic,
    rate: Rating | undefined,
    previous: PreviousClass | undefined,
    mine: number,
    lead?: string,
    regenerating = false,
  ) {
    if (
      host.newClass?.(t, {
        ...(rate !== undefined ? { rating: rate } : {}),
        // Only the "Regenerate class" button: a re-teach after a failure
        // also arrives here with a previous class, and is not one.
        ...(regenerating ? { regenerate: true } : {}),
        ...(previous
          ? { previous: { title: previous.title, outline: previous.outline } }
          : {}),
      })
    ) {
      release();
      return;
    }
    const requestId = crypto.randomUUID();
    const learner = learnerFor(t);
    const base: DeckRecord = {
      key: topicKey(t),
      topic: t,
      ...(rate !== undefined ? { rating: rate } : {}),
      requestId,
      state: "pending",
      createdAt: new Date().toISOString(),
      slide: 0,
      checks: {},
    };
    // The ready class this request replaces: kept if the request fails.
    let replaced: DeckRecord | undefined;
    // A run given up after its pending record is written (the classroom was
    // closed, the learner cancelled or started another run) puts back the
    // class it was replacing, so Regenerate followed by Close or Cancel never
    // loses the old class. Only while the topic still holds this run's own
    // pending record: a newer run's record is never overwritten.
    const abandon = async () => {
      if (!replaced) return;
      try {
        const stored = await host.store.deck(base.key);
        if (stored?.state === "pending" && stored.requestId === requestId)
          await save(replaced);
      } catch (error) {
        host.log("classroom-read-failed", readCode(error));
      }
    };
    // Cancel gives the run up and stops the request and the figure pass. A
    // class that was being replaced opens again where it was left; with none
    // to go back to, the classroom closes.
    const cancelRun = async () => {
      if (mine !== seq) return;
      const m = ++seq;
      stopClass();
      host.log("classroom-cancelled");
      let back = replaced;
      let stored: DeckRecord | undefined;
      try {
        stored = await host.store.deck(base.key);
      } catch (error) {
        host.log("classroom-read-failed", readCode(error));
      }
      if (
        stored?.state === "ready" &&
        stored.deck &&
        stored.requestId === requestId
      ) {
        // Too late to cancel: this run's class is already saved, and the
        // photos of the class it replaced are let go. Open the new class;
        // going back would show the old one without its photos and then
        // save it over the new one.
        if (m !== seq) return;
        void host.store
          .deletePicturesFor(base.key, pictureIdsOf(stored.deck))
          .catch((error: unknown) =>
            host.log("classroom-pictures-clean-failed", String(error)),
          );
        await launch(stored, 0, {}, false, m, replaced?.voiceId);
        return;
      }
      // Cancelled before this run had read the class it would replace.
      if (!back && stored?.state === "ready" && stored.deck) back = stored;
      await abandon();
      if (m !== seq) return;
      if (!back?.deck) return close();
      await launch(back, resumeSlide(back), back.checks, true, m);
    };
    const prep = showPreparing(
      lead,
      () =>
        void cancelRun().catch((error: unknown) =>
          host.log("classroom-cancel-failed", String(error)),
        ),
    );
    const writing = new AbortController();
    prepAbort = writing;
    try {
      const stored = await host.store.deck(base.key);
      if (stored?.state === "ready" && stored.deck) replaced = stored;
    } catch (error) {
      host.log("classroom-read-failed", readCode(error));
      if (mine !== seq) return;
      writing.abort();
      message(CLASS_UNREAD, [
        {
          label: "Try again",
          run: () => {
            const m = ++seq;
            void generate(t, rate, previous, m, lead);
          },
        },
        { label: "Close", run: close },
      ]);
      return;
    }
    if (mine !== seq) return;
    // The class's voice is drawn now, while the class is written: the first
    // line of a newly drawn voice is slow, and the relay's warm-up of it is
    // long over by the time the class opens. Never the voice of the class
    // this one replaces.
    const drawing = drawVoice([replaced?.voiceId], writing.signal);
    await save(base);
    if (mine !== seq) return void abandon();
    let methodsTried: string[] = [];
    try {
      methodsTried = (await host.store.methodsTried?.(topicKey(t))) ?? [];
    } catch (error) {
      host.log("classroom-methods-read-failed", String(error));
    }
    if (mine !== seq) return void abandon();
    let deck: ClassroomDeck;
    try {
      const reply = await host.request(
        "classroom",
        classroomPayload(
          t,
          rate,
          requestId,
          host.curriculum(t.track),
          previous,
          learner,
          {
            attemptRecord: host.attemptRecord?.(t),
            methodsTried: methodsTried.slice(-4),
            pathTopics: host.pathTopics?.(),
          },
        ),
        {
          signal: writing.signal,
          onText: (sofar) => {
            if (mine === seq) prep.text(sofar);
          },
        },
      );
      if (mine !== seq) return void abandon();
      prep.checking();
      deck = acceptDeck(reply, requestId);
      deck = await drawFigures(deck, prep, mine, base.key);
      if (mine !== seq) {
        // This class is never saved: the photos it stored go with it.
        releasePictures(deck);
        return void abandon();
      }
    } catch (error) {
      if (mine !== seq) return void abandon();
      const text =
        error instanceof Error && error.message
          ? error.message.slice(0, 300)
          : "Something went wrong.";
      void save(replaced ?? { ...base, state: "failed", error: text });
      // Photos kept for the class that did not open are let go.
      void host.store
        .deletePicturesFor(
          base.key,
          replaced?.deck ? pictureIdsOf(replaced.deck) : [],
        )
        .catch(() => undefined);
      message(`The class could not be prepared. ${text}`, [
        {
          label: "Retry",
          run: () => {
            const m = ++seq;
            void generate(t, rate, previous, m, lead);
          },
        },
        { label: "Close", run: close },
      ]);
      return;
    }
    const methods = deck.methods ?? [];
    const voiced = await drawing;
    const ready: DeckRecord = {
      ...base,
      state: "ready",
      deck,
      methods,
      ...(voiced ?? {}),
    };
    // A newer run owns the topic now: this class is never saved, and only
    // the photos this run stored are let go.
    const superseded = () => {
      if (mine === seq) return false;
      releasePictures(deck);
      void abandon();
      return true;
    };
    const detours = classDetours(deck, topicKey(t), host.pathTopics?.());
    if (detours.length)
      try {
        await host.store.addDetours?.(topicKey(t), detours);
        if (superseded()) return;
        host.onDetours?.(topicKey(t), detours);
      } catch (error) {
        host.log("classroom-detours-save-failed", String(error));
      }
    if (superseded()) return;
    try {
      // A follow-up class records only the methods aimed at the stuck
      // points; a first class records every method it used.
      await host.store.addMethodsTried?.(
        topicKey(t),
        deck.reteach?.length ? deck.reteach : methods,
      );
    } catch (error) {
      host.log("classroom-methods-save-failed", String(error));
    }
    if (superseded()) return;
    await save(ready);
    // Saved: this class may be what reopens (a newer run that fails restores
    // it), so its photos stay; a newer run that saves lets them go by key.
    if (mine !== seq) return;
    // The photos of the class this one replaces are let go.
    void host.store
      .deletePicturesFor(base.key, pictureIdsOf(deck))
      .catch((error: unknown) =>
        host.log("classroom-pictures-clean-failed", String(error)),
      );
    if (mine !== seq) return;
    await launch(ready, 0, {}, false, mine, replaced?.voiceId);
  }

  /** A labelled text box with the intake's own limit. */
  function field(id: string, label: string) {
    const wrap = make("div", "classroom-intake-field");
    const name = make("label", "classroom-intake-label", label);
    name.htmlFor = id;
    const area = make("textarea", "classroom-intake-text");
    area.id = id;
    area.rows = 4;
    area.maxLength = 2000;
    wrap.append(name);
    wrap.append(area);
    return { wrap, area };
  }

  function showBox(parts: HTMLElement[]) {
    stopClass();
    stage = "note";
    tools.hidden = true;
    const box = make("div", "classroom-message classroom-intake");
    box.append(...parts);
    body.replaceChildren(box);
  }

  /** The first step of a class on a topic without a note. */
  function showIntakeStep(t: ClassroomTopic, mine: number) {
    const question = topicQuestion(topicKey(t), t.name);
    const { wrap, area } = field("classroom-intake-note", question.ask);
    const status = make("p", "classroom-error");
    status.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    row.append(
      button("Start the class", "classroom-action", () => {
        const words = area.value.trim();
        if (!words) {
          status.textContent = "Write a few words about what you know so far.";
          return;
        }
        void readNote(t, mine, () => host.intake.submit(t, words));
      }),
    );
    showBox([wrap, status, row]);
    area.focus({ preventScroll: true });
  }

  /** Runs the intake, then goes on to the follow-up question or the class. */
  async function readNote(
    t: ClassroomTopic,
    mine: number,
    produce: () => Promise<NoteRecord | undefined>,
  ) {
    message(READING_NOTE, []);
    const note = await produce();
    if (mine !== seq) return;
    if (note?.state === "failed") {
      message(
        `The tutor couldn't read your note yet. ${note.error ?? ""}`.trim(),
        [
          {
            label: "Try again",
            run: () => {
              const m = ++seq;
              void readNote(t, m, () => host.intake.retry(topicKey(t)));
            },
          },
          {
            label: "Start without it",
            run: () => {
              const m = ++seq;
              void generate(t, rating, undefined, m);
            },
          },
        ],
      );
      return;
    }
    const summary = note?.profile?.summary;
    const question = note?.profile?.followUp;
    if (question && summary) {
      showFollowUp(t, summary, question, mine);
      return;
    }
    await generate(t, rating, undefined, mine, summary);
  }

  function showFollowUp(
    t: ClassroomTopic,
    summary: string,
    question: string,
    mine: number,
  ) {
    const { wrap, area } = field("classroom-intake-answer", question);
    const row = make("div", "classroom-row");
    row.append(
      button("Answer", "classroom-action", () => {
        const words = area.value.trim();
        if (!words) {
          area.focus();
          return;
        }
        void readNote(t, mine, () => host.intake.answer(t, words));
      }),
      button("Skip question", "classroom-action", () => {
        // A second click takes a newer turn, so only the last one goes on.
        const m = ++seq;
        void host.intake.answer(t, undefined).then(() => {
          if (m === seq) void generate(t, rating, undefined, m, summary);
        });
      }),
    );
    showBox([make("p", "classroom-summary", summary), wrap, row]);
    area.focus({ preventScroll: true });
  }

  async function open(
    t: ClassroomTopic,
    rate?: Rating,
    /** Why the class opens. `failedAt` is when the learning path last saw the
     * learner fail the topic (`latestFailureAt` in learning-flow.ts), given
     * only when the path itself sends the learner here to be taught again.
     * `asStored` opens the stored class as it is, whatever has happened
     * since: the learner cancelled the class that was to replace it. */
    why?: { failedAt?: number; asStored?: boolean },
  ): Promise<void> {
    const mine = ++seq;
    stopClass();
    topic = t;
    rating = rate;
    record = undefined;
    available = undefined;
    stage = "opening";
    host.log("classroom-opened", { topic: topicKey(t), depth: t.depth });
    host.container.replaceChildren(shell);
    if (!host.capabilities().includes("classroom")) {
      message(NO_CAPABILITY, [{ label: "Close", run: close }]);
      return;
    }
    message(PREPARING, []);
    let existing: DeckRecord | undefined;
    try {
      existing = await host.store.deck(topicKey(t));
    } catch (error) {
      host.log("classroom-read-failed", readCode(error));
      if (mine !== seq) return;
      message(CLASS_UNREAD, [
        { label: "Try again", run: () => void open(t, rate, why) },
        { label: "Close", run: close },
      ]);
      return;
    }
    if (mine !== seq) return;
    // A failure newer than the stored class means it did not work: write a
    // new class (different from the stored one) instead of replaying it.
    // The path's own failure (an attempt that did not pass, whatever its
    // evidence) counts the same way, so the lesson it sends the learner to
    // is never the class that came before the failure.
    if (
      existing?.state === "ready" &&
      existing.deck &&
      !why?.asStored &&
      (failedSinceClass(host.attemptRecord?.(t), existing) ||
        failedAfterClass(why?.failedAt, existing))
    ) {
      await generate(t, rating, previousClassOf(existing.deck), mine);
      return;
    }
    if (existing?.state === "ready" && existing.deck) {
      await launch(
        existing,
        resumeSlide(existing),
        existing.checks,
        true,
        mine,
      );
      return;
    }
    const note = host.intake.note(topicKey(t));
    // Every class starts from the learner's note on its topic.
    if (!note) {
      showIntakeStep(t, mine);
      return;
    }
    if (host.intake.canRead() && !(note.state === "ready" && note.profile)) {
      await readNote(t, mine, () => host.intake.ensure(topicKey(t)));
      return;
    }
    await generate(t, rating, undefined, mine);
  }

  return {
    open,
    close,
    release,
    isOpen: () => topic !== undefined,
    current: () => topic,
    /** The open class for a bug report; undefined when none is open. */
    describe(): ClassroomReport | undefined {
      if (!topic) return undefined;
      const st = player?.state();
      return {
        topic: topicKey(topic),
        name: topic.name,
        depth: topic.depth,
        stage,
        ...(st
          ? {
              slide: st.slide,
              slideCount: st.slideCount,
              phase: st.phase,
              muted: st.muted,
              thread: st.thread,
              waiting: !!st.waiting,
              checksAnswered: Object.keys(st.checks).length,
              voice: classVoice,
              ...(st.error ? { error: st.error } : {}),
              history: st.history.map(({ role, text }) => ({ role, text })),
            }
          : {}),
      };
    },
  };
}
