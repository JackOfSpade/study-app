/**
 * The stored record of a live class (docs/LIVE_TUTOR_PLAN.md, "Records and
 * replay"). Types and limits only: the store that reads and writes these is
 * src/classroom-store.ts. A live class is kept beside the scripted decks in
 * the classroom database and, like them, is never part of the learner's save.
 */
import type { ReplyTagName } from "../scripts/lib/reply-stream.mjs";
import type { ClassroomTopic } from "./classroom-types";
import type { LiveMadeSlide } from "./live-exhibit";

/** A slide made during the class (src/live-exhibit.ts declares it). */
export type { LiveMadeSlide };

/**
 * The prepared lesson plan, as far as the store needs to know it. This is a
 * structural stand-in declared here because the plan's own schema
 * (`scripts/lib/class-plan-schema`) did not exist when the store was written:
 * it names the fields the plan doc lists and leaves blocks and checks loose,
 * so the schema's stricter plan type is assignable to it. The class controller
 * passes the real normaliser to the store as `validatePlan`.
 */
export interface LivePlan {
  v: 1;
  title: string;
  summary?: string;
  minutes?: number;
  /** The lecture of its topic this plan is (1 when left out). */
  part?: number;
  /** False when more lectures of the topic follow; a plan that does not say
   * is its topic's last (src/live-series.ts). */
  lastPart?: boolean;
  /** What the topic still needs after this lecture, in teaching order (only
   * when `lastPart` is false). */
  later?: string[];
  methods?: string[];
  detours?: object[];
  points: LivePlanPoint[];
  exhibits: LivePlanExhibit[];
  checks: { id: string }[];
}

/** One teaching point of a plan. */
export interface LivePlanPoint {
  id: string;
  goal: string;
  facts: string[];
  example?: string;
  misconceptions?: string[];
  /** Exhibit ids. */
  exhibits: string[];
  /** A check id. */
  check?: string;
}

/** One prepared visual. `block` is a lesson block (code, table, photo, ...). */
export interface LivePlanExhibit {
  id: string;
  title?: string;
  block: { kind: string };
  /** Optional walkthrough of a code or table exhibit (additive). */
  walkthrough?: object;
}

export type LiveClassState = "preparing" | "ready" | "finished" | "failed";

export type LiveVerdict = "right" | "partly" | "wrong" | "skipped";

/** How one check of the class went. */
export interface LiveCheckResult {
  verdict: LiveVerdict;
  /** What the learner answered, when they did. */
  answer?: string;
  /** Milliseconds since the class started: the clock of the log's `t`. */
  at: number;
  /** How much help the check got (research E15). Only recorded: nothing that
   * credits mastery reads it. Absent on older results. */
  support?:
    | "independent"
    | "relocated"
    | "hinted"
    | "prompted"
    | "bottomed_out"
    | "void_leaked";
}

/** A control tag kept as data, for replay: a show, a mark, a board change. */
export interface LiveLogTag {
  name: ReplyTagName;
  attrs: Record<string, string>;
  /** UTF-16 offset into the entry's text where the tag takes effect. */
  at: number;
  /** Only on `board` (the board operations, as accepted) and on `slide`
   * (what the tutor asked the slide to show, as one line). */
  body?: string;
}

/** What became of a slide made during the class, on the note the app writes
 * at each step: asked for and being made, ready, could not be made (failed,
 * timed out or stopped), or taken off the stage by the app or the learner (a
 * tutor's own `<hide>` is its tag). */
export type LiveSlideState = "making" | "ready" | "failed" | "gone";

/** One line of the class as it actually happened. */
export interface LiveLogEntry {
  /** Milliseconds since the class started. */
  t: number;
  /** `note` is bookkeeping the app wrote down (never spoken or shown as
   * teaching): a pause, a reconnect. */
  role: "tutor" | "learner" | "note";
  text: string;
  /** The learner typed this instead of saying it. */
  typed?: boolean;
  /** The tutor was interrupted: how many characters of `text` were heard. */
  cut?: number;
  /** A tutor line that is the opener's brief acknowledgement, spoken while
   * the tutor's reply was on its way. Replayed like any tutor line. */
  opener?: boolean;
  tags?: LiveLogTag[];
  /** Only on a `note`: a step of a slide made during the class. */
  slide?: { id: string; state: LiveSlideState };
}

export interface LiveClassRecord {
  v: 1;
  /** The topic key, the same one a stored deck uses (`topicKey`). */
  key: string;
  topic: ClassroomTopic;
  title: string;
  state: LiveClassState;
  requestId: string;
  /** Opaque correlation key shared with this class's live usage rows. */
  classId?: string;
  /** Exact non-secret planner request payload, kept locally for review. */
  planInput?: Record<string, unknown>;
  /** Request ids for generated class figures, for usage-log correlation. */
  figureRequestIds?: string[];
  /** Why preparing failed, in plain words. */
  error?: string;
  /** Present once the class is ready; a class still being prepared, or one
   * whose preparation failed, has none. */
  plan?: LivePlan;
  /** ISO time the class was asked for. */
  createdAt: string;
  /** ISO time the tutor first spoke. */
  startedAt?: string;
  /** ISO time the class ended. */
  finishedAt?: string;
  voiceId?: string;
  voiceName?: string;
  /** The tutor's drawing hand (stage 3). Opaque here: any plain JSON object. */
  hand?: Record<string, unknown>;
  /** Only ever true: the class was written after the topic's questions
   * showed points the learner did not hold, and teaches them again in full
   * (kept so a reload still teaches it so). */
  reteach?: true;
  /** Only on a one-off lesson's classes: what the learner asked for and
   * what they said they already know. */
  quick?: { request: string; known: string };
  /** Ids of the points taught, in the order they were covered. */
  covered: string[];
  checks: Record<string, LiveCheckResult>;
  /** Class time spent so far, in milliseconds (the time between lines
   * counts too). Absent on a class saved before 2026-12-13, which goes by
   * the time of its last log line. */
  elapsedMs?: number;
  /** Ids of the exhibits on screen, in order (plan exhibits, the scratch
   * board's id never, and made slides). */
  shown: string[];
  log: LiveLogEntry[];
  /** The slides made during the class, once each was finished, in the order
   * they were made. A failed one is only a note in the log. Written once,
   * when a slide finishes, never by an ordinary checkpoint. */
  made?: LiveMadeSlide[];
  /** Only on a class that is being prepared: the ready or finished class it
   * will replace, kept inside the row so that a page that goes away during
   * the preparation never costs the learner the class they had. Readers see
   * it through `usableLiveClass`; it is dropped when the new class is ready. */
  replaces?: LiveClassRecord;
  /** Only on a class that is being prepared: the learner pressed "Regenerate
   * class" for it, so picking it up after a reload shows the loading screen.
   * An automatic rewrite never sets it. */
  regenerate?: boolean;
}

/** The class a reader should see for a stored row: the row itself, or, while
 * a replacement is still being prepared, the class it will replace. */
export function usableLiveClass<T extends { state: string; replaces?: T }>(
  record: T | undefined,
): T | undefined {
  return record?.state === "preparing" && record.replaces
    ? record.replaces
    : record;
}

/** What the home screen needs to know about a stored live class. */
export interface LiveClassSummary {
  key: string;
  title: string;
  state: LiveClassState;
  finishedAt?: string;
}

/** The fields a checkpoint may change along with the log. The plan, topic and
 * request are not among them: those change only through a full save. */
export type LiveClassPatch = Partial<
  Pick<
    LiveClassRecord,
    | "state"
    | "error"
    | "startedAt"
    | "finishedAt"
    | "voiceId"
    | "voiceName"
    | "hand"
    | "covered"
    | "checks"
    | "shown"
    | "made"
    | "elapsedMs"
  >
>;

/** What a checkpoint did. */
export interface LiveAppendResult {
  /** False when no sound class is stored under the key; nothing was written. */
  found: boolean;
  /** How many of the given entries were kept. */
  appended: number;
  /** The log has reached its limit; later entries will not be kept. */
  full: boolean;
}

export const LIVE_LIMITS = Object.freeze({
  /** Most log entries one class keeps. */
  logEntries: 4000,
  /** Most log text one class keeps, measured as the length of its JSON. */
  logBytes: 1_500_000,
  /** Longest text of one log entry. */
  logText: 4000,
  /** Most tags on one log entry. */
  tags: 40,
  /** Most attributes on one tag, and the longest attribute value. */
  tagAttrs: 20,
  tagValue: 600,
  /** Longest board body on a tag (the reply stream's own limit). */
  boardBody: 20_000,
  title: 200,
  ids: 500,
  checks: 50,
  answer: 4000,
  /** Longest JSON of the opaque hand. */
  hand: 4000,
  /** Most made slides one record keeps: their ids are y1 to y99 (a class
   * may ask for any number; this is the id space, not a limit anyone meets
   * in practice). Records written before 2026-12-09 hold at most y1 to y9. */
  made: 99,
  /** Longest ask of a made slide (the tag's body, and `about`). */
  slideBody: 600,
  /** A class is never longer than a day. */
  clockMs: 24 * 60 * 60 * 1000,
});

/** The ids of the stored photos a plan's exhibits hold, in plan order, then
 * those of the slides made during the class (`made`). */
export function livePictureIds(
  plan: LivePlan | undefined,
  made: readonly { block: { kind: string } }[] = [],
): string[] {
  const ids: string[] = [];
  for (const exhibit of [...(plan?.exhibits ?? []), ...made]) {
    const block = exhibit.block as {
      kind: string;
      picture?: { id?: unknown };
    };
    if (block.kind === "photo" && typeof block.picture?.id === "string")
      ids.push(block.picture.id);
  }
  return ids;
}
