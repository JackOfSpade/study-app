import type { BoardChange, BoardElement } from "./board-schema.mjs";
import type { ReplyTag } from "./reply-stream.mjs";

export const READY_LINE: string;
export const LEARNER_TEXT_MAX: 2000;
export const STRETCH_WORDS: 60;
export const OPENER_WORDS: 8;
/** What the opener writes when no reaction should be spoken. */
export const OPENER_NONE: "NONE";
/** A learner line with fewer words than this gets no opener. */
export const OPENER_MIN_LEARNER_WORDS: 2;
/** The most of the tutor's last words (their end) an opener note carries. */
export const OPENER_TUTOR_MAX: 300;
export const WAIT: Readonly<{ min: 5; max: 300; fallback: 20 }>;
export type TutorVerdict = "right" | "partly" | "wrong";
export const VERDICTS: readonly TutorVerdict[];
/** The verdict value that closes a check the tutor is leaving unanswered. */
export const VERDICT_SKIPPED: "skipped";
export const RESTART_TRANSCRIPT_MAX: 150000;
export const LINE_BREAK_MARK: "⏎";

export type MarkKind =
  | "circle"
  | "box"
  | "underline"
  | "highlight"
  | "strike"
  | "bracket"
  | "label"
  | "arrow";
export type MarkColor = "accent" | "good" | "bad";
export type MarkSide = "left" | "right" | "top" | "bottom";
export const MARK_KINDS: readonly MarkKind[];
/** The first is used when a mark gives no colour. */
export const MARK_COLORS: readonly MarkColor[];
export const MARK_SIDES: readonly MarkSide[];
/** The longest text a mark may write on screen. */
export const MARK_TEXT_MAX: 40;
export const MARK_TARGETS_MAX: 6;
export const MARK_QUOTE_MAX: 200;
/** Marks per stretch the brief asks for (asked of the tutor, not enforced). */
export const MARKS_PER_STRETCH: 2;
/** The id of the scratch board, which is not one of the plan's exhibits. */
export const SCRATCH_ID: "scratch";
/** The id of a slide made during the class: y1 to y99. */
export const SLIDE_ID: RegExp;
/** Slides made on demand: no limit on how many; an ask of at most
 * `bodyMax` characters with a `because` of at most `becauseMax`; a
 * `<wait for>` of at most `waitMaxS` seconds (the slide itself goes on). */
export const SLIDE_LIMITS: Readonly<{
  bodyMax: 600;
  becauseMax: 120;
  waitMaxS: 180;
}>;

/** One thing a mark points at: a named part of an exhibit (`part` absent is
 * the whole exhibit; on the scratch board `part` is a board element id), or
 * words quoted from it. */
export type MarkTarget =
  | { exhibit: string; part?: string; quote?: undefined }
  | { exhibit: string; quote: string; part?: undefined };

/** A `<mark>` whose fields have been checked. An arrow has `from` and `to`
 * and no `targets`; every other kind has one target or more. */
export interface MarkSpec {
  kind: MarkKind;
  targets: MarkTarget[];
  from?: MarkTarget;
  to?: MarkTarget;
  /** At most MARK_TEXT_MAX characters, one line; always drawn as text. */
  text?: string;
  side?: MarkSide;
  /** The tutor's own name for the mark, for `<mark clear="m1"/>`. */
  id?: string;
  color: MarkColor;
}

/** The voice the learner hears, as far as it is known. */
export interface TutorVoice {
  name?: string;
  gender?: string;
}

/** What is known about the learner. Every part is optional: a class with
 * none of it starts from the basics. */
export interface TutorLearner {
  /** The stored topic profile (scripts/lib/topic-intake.mjs). */
  profile?: {
    summary?: string;
    level?: number;
    knows?: readonly string[];
    /** What the learner has shown in a class; useful evidence, not proof. */
    demonstrated?: readonly string[];
    gaps?: readonly string[];
    misconceptions?: readonly string[];
    focus?: string;
  };
  /** The learner's own words about the topic (`learnerWords` of
   * src/classroom-intake.ts). */
  note?: string;
  /** How they learn across topics (`LearnerStyle` of path-plan.mjs). */
  style?: {
    summary?: string;
    works?: readonly string[];
    struggles?: readonly string[];
  };
}

export interface TutorBrief {
  /** The lesson plan as text for the tutor; used as given, never parsed. */
  planText: string;
  /** The topic's name, or an object carrying it as `name`. */
  topic: string | { name: string };
  learner?: TutorLearner;
  voice?: TutorVoice;
  /** The planned length of the class. */
  minutes?: number;
  /** Same as the option of the second argument, which wins when both are
   * given. */
  drawing?: boolean;
  /** Same as the option of the second argument, which wins when both are
   * given. */
  slides?: boolean;
  /** A one-off lesson: the brief says nothing of a curriculum, a path,
   * interviews or the learner's test. */
  quick?: boolean;
  /** Which class of its topic this one is (src/live-class.ts). Absent, or
   * part 1 that is also the last and no reteach, says nothing. */
  lecture?: TutorLecture;
}

/** A class's place among its topic's classes. */
export interface TutorLecture {
  /** This class's number among its topic's classes (1-20). */
  part: number;
  /** False only when more classes of the topic follow this one. */
  last: boolean;
  /** What the topic's next classes still have to teach; read only when
   * `last` is false. */
  later?: readonly string[];
  /** The earlier classes' titles, oldest first. */
  earlier?: readonly string[];
  /** True for a class written after a failed test, to teach the stuck points
   * again in full: the brief then never says not to teach again what the
   * earlier classes covered. */
  reteach?: boolean;
}

/** The whole standing brief of the tutor session, ending with READY_LINE. The
 * same input gives the same bytes. `drawing` (default false; the live class
 * passes true) swaps the "not yet available" line for the drawing section,
 * which ends with the board format of board-schema.mjs. `slides` true adds
 * the SLIDES section (after DRAWING) and a NOTES line pointing at it; false
 * adds one line saying slides are not available; absent adds nothing, so the
 * brief is the bytes it was before slides existed. */
export function tutorInstructions(
  input: TutorBrief,
  options?: { drawing?: boolean; slides?: boolean; quick?: boolean },
): string;

/** The brief of the fast session that writes only a short neutral reaction;
 * ends with READY_LINE. */
export function openerInstructions(input?: {
  topic?: string | { name: string };
  voice?: TutorVoice;
}): string;

/** Whether to ask the opener at all: false for an answer to an open check and
 * for a learner line of fewer than OPENER_MIN_LEARNER_WORDS words (in a
 * script written without spaces, fewer than twice that many characters). */
export function openerWanted(
  said: string,
  context?: { checkAnswer?: boolean },
): boolean;

/** The opener's message for one learner line: `Learner: '…'`, after a
 * `Tutor: '…'` line (the end of what the tutor last said aloud) when
 * `tutorSaid` is given. */
export function openerNote(
  said: string,
  context?: { typed?: boolean; tutorSaid?: string },
): string;

/** The only phrases the opener may speak. */
export const OPENER_PHRASES: readonly string[];

/** What the callers know of the learner's line and the topic. The whitelist
 * does not need it; it is accepted and ignored. */
export interface OpenerContext {
  learnerLine?: string;
  topic?: string | { name: string };
}

/** Whether the opener's words may be spoken: only a phrase of OPENER_PHRASES,
 * compared after trimming, collapsing spaces and ignoring case and a missing
 * final full stop. OPENER_NONE is not one. */
export function isNeutralOpener(
  text: unknown,
  context?: OpenerContext,
): boolean;

/** The opener's reply as it may be spoken, or "" for nothing (OPENER_NONE,
 * or a reply isNeutralOpener refuses): the canonical phrase of
 * OPENER_PHRASES. The class speaks it and tells the tutor what was heard of
 * it as `NoteParts.openerSaid`. */
export function openerHandOff(reply: unknown, context?: OpenerContext): string;

/** One named part of an exhibit, or its ready-made line. */
export type NotePart =
  | string
  | { name: string; description?: string }
  | { id: string; text?: string };

/** Everything a turn's note can say. Each field is left out of the note when
 * absent; the lines come out in the order of the fields here. */
export interface NoteParts {
  /** `[elapsed mm:ss]` */
  elapsedMs?: number;
  /** Minutes: `[about N minutes left]`, or `[the planned time is up]` at 0
   * or below. */
  timeLeft?: number;
  /** Point ids: `[not yet covered: p4, p5]`; an empty list is
   * `[every point is covered]`. */
  uncovered?: readonly string[];
  /** Exhibit ids: `[on screen: x1, x4]`; an empty list is
   * `[on screen: nothing]`. */
  onScreen?: readonly string[];
  /** Adds `; scratch board: yes|no` to the on-screen line. The class gives
   * it only while the scratch board is up. */
  scratchBoard?: boolean;
  /** `[marks on screen: N]`; left out at 0. */
  marks?: number;
  /** The ids the tutor gave the marks that are up, added to that line as
   * `; the ones you named: m1, m2`. The class gives them only to a session
   * that was started again and so has never seen them. */
  markIds?: readonly string[];
  /** What is on screen, as one `[screen: ...]` line after the marks line,
   * plus `[exhibit x2 shown, unmarked for N stretches]` for an exhibit shown
   * 2 or more stretches with no mark. Left out when no exhibit is up. */
  screen?: {
    exhibits: {
      id: string;
      shownAgo: number;
      marks: number;
      unmarkedStretches: number;
      named: string[];
      unmarkedNamed: string[];
    }[];
    marksDetail?: { id: string; kind: string; on: string; muted?: boolean }[];
    openCheck?: string | null;
  };
  /** `[open check: c2]`: the check waiting for its verdict. */
  openCheck?: string | null;
  /** Check ids never opened: `[checks not yet asked: c3, c4]`; an empty
   * list is `[every check has been asked]`. */
  checksLeft?: readonly string[];
  /** `[parts of x2: x2.L1 (…); x2.L2 (…)]`, one line per exhibit that has
   * parts. */
  newlyShown?: readonly { id: string; parts?: readonly NotePart[] }[];
  /** `[slide y1 is being made: 0:42 so far; not on screen yet]`, one line
   * per slide; with `after` (a slide waiting for an earlier one to be made)
   * `[slide y2 is waiting to be made after y1: asked 0:12 ago; not on screen
   * yet]`, where `seconds` count from the ask. */
  slideMaking?: SlideMakingPart | readonly SlideMakingPart[];
  /** `[slide y1 is ready: table, "<title>"; it holds: '<digest>'; its
   * facts: '<fact>' | '<fact>']`, then `[parts of y1: …]` when it has parts.
   * Everything from the first quote mark on is the slide's own text: the
   * title loses any quote marks, and title, digest and facts are one line
   * each, clipped, with square brackets turned into round ones. With
   * `blockedBy` (a check that is open) the line begins `[slide y1 is ready
   * but cannot be shown until check c2 has its verdict: …`. */
  slideReady?: SlideReadyPart | readonly SlideReadyPart[];
  /** `[slide y1 could not be made (…); carry on with words or the scratch
   * board]`; with `drawing: false` (no scratch board in this class) it ends
   * `carry on with words]`. One line per slide. */
  slideFailed?: SlideFailedPart | readonly SlideFailedPart[];
  /** `[the learner put slide y1 away]`. Only the learner's own put-away is
   * told; any other `by` gives no line. One line per slide. */
  slideGone?:
    { id: string; by: "learner" } | readonly { id: string; by: "learner" }[];
  /** `[problem with your last reply: …]`, one line each (at most six). The
   * caller reports each problem once. */
  problems?: readonly string[];
  /** `[Your previous reply was not spoken]` */
  notSpoken?: boolean;
  /** `[You were interrupted after saying: '…'. Not heard: '…']` */
  interrupted?: { heard?: string; unheard?: string };
  /** With `interrupted`: a sound that was not words cut the tutor off, so the
   * line reads `[A noise cut you off after: '…'. Not heard: '…'. The learner
   * said nothing; pick up where you stopped.]` */
  noise?: boolean;
  /** `[learner silent Ns]` */
  silentSeconds?: number;
  /** `Learner: '…'` or `Learner (typed): '…'` */
  learner?: { text: string; typed?: boolean };
  /** `Learner (answer to check c2, typed): '…'`, or
   * `Learner (answer to check c2): option 'b'` when `choice` is given: the
   * learner's form, so the words can never pose as a classroom note. */
  checkAnswer?: { id: string; text?: string; choice?: string };
  /** What the app already spoke in the tutor's voice while the class was
   * being prepared, sent with the first note only: `[Before this class
   * started you asked the learner to wait while you got ready, saying: '…'.
   * They have been waiting; pick up from there.]` */
  waited?: string;
  /** `[Before your last reply the learner heard a short acknowledgement in
   * your voice: '…'.]` (what was heard of the opener's words). */
  openerSaid?: string;
  /** `[the app judged check c2: right|partly|wrong|ask; elements met: …;
   * reason: …]`: the app's verdict step for the learner's answer. Text is
   * one line, quotes and brackets removed, and capped. */
  judged?: {
    id: string;
    verdict: "right" | "partly" | "wrong" | "ask";
    met?: readonly string[];
    reason?: string;
    askBack?: string;
    /** A challenge re-grade changed the judgement. */
    changed?: boolean;
  };
  /** `[hand the turn back now]`: three stretches with no learner turn. */
  handBack?: boolean;
  /** `[carry on]` */
  carryOn?: boolean;
}

export interface SlideMakingPart {
  id: string;
  seconds: number;
  /** The slide being made before it: this one waits its turn. */
  after?: string;
}

export interface SlideReadyPart {
  id: string;
  kind: string;
  title?: string;
  digest: string;
  /** The slide's checked facts: at most four are told, each at most 400
   * characters. */
  facts?: readonly string[];
  /** The open check that holds the slide back until its verdict. */
  blockedBy?: string;
  parts?: readonly NotePart[];
}

export interface SlideFailedPart {
  id: string;
  why: LiveSlideFailure;
  drawing?: boolean;
}

/** Why a slide could not be made: its writer stopped making progress, the
 * maker refused or failed, the learner stopped it, the app refused it
 * because it would have given away the answer to a check still to come, or
 * no usable photo was found for a photo slide (`no-photo`). */
export type LiveSlideFailure =
  "stalled" | "refused" | "stopped" | "check" | "no-photo";

/** One turn's note, one item per line. Learner text is one line, in quotes,
 * cut to LEARNER_TEXT_MAX, so it can never start a bracketed line. */
export function formatNote(parts?: NoteParts): string;

type IdSet = Iterable<string> | { has(id: string): boolean };

export interface TagContext {
  /** The plan's point ids. */
  points?: IdSet;
  /** The point ids that already have a targeted practice prompt in this class. */
  practiced?: IdSet;
  /** The check, if any, attached to each point. */
  checkForPoint?: Readonly<Record<string, string>>;
  /** The plan's exhibit ids. */
  exhibits?: IdSet;
  /** The plan's check ids. */
  checks?: IdSet;
  /** The check waiting for a verdict, if any. */
  openCheck?: string | null;
  /** Checks that have a verdict or were left: `<check>` for one of them is
   * dropped (each check is asked once). Absent: nothing is refused. */
  closedChecks?: IdSet;
  /** Whether the learner has said or sent anything since the open check
   * was opened. `false` drops a right/partly/wrong verdict; absent (a
   * replay of what was already accepted) accepts it. */
  answered?: boolean;
  /** The exhibits that may be shown while the open check is open: those of
   * the point that asks it and of earlier points. Absent: no guard. */
  openCheckExhibits?: IdSet;
  /** The exhibit ids on screen now. */
  shown?: IdSet;
  /** Whether `<mark>` and `<board>` are accepted (default false). */
  drawing?: boolean;
  /** The full names ("x2.L3") of the parts of what is on screen. Absent:
   * a part name is only checked for its exhibit being on screen. */
  parts?: IdSet;
  /** The ids the tutor gave the marks now up, for `<mark clear="m1"/>`.
   * Absent: any id is accepted. */
  marks?: IdSet;
  /** The exhibits of the point that asks the open check. Given (a live
   * class always gives it, empty or not), every `<mark>` other than a clear
   * and every `<board>` is refused while a check is open, on any exhibit
   * and on the scratch board; the ids only choose the wording of the
   * refusal. Absent, or with `replay`: no guard. */
  openCheckOwn?: IdSet;
  /** The elements on the scratch board; absent while there is no board. A
   * `<board>` change is validated against them. */
  scratch?: readonly BoardElement[];
  /** A recording is being replayed: a board change keeps the layout it was
   * saved with, and a `<slide>` or `<wait for>` is never refused. */
  replay?: boolean;
  /** Slides made on demand. Absent (or `enabled` not true): `<slide>` is
   * refused. */
  slides?: TagSlides;
}

export interface TagSlides {
  /** The relay can make slides (it lists `class-exhibit`). */
  enabled: boolean;
  /** The ids of the slides being made or waiting to be, in the order they
   * were asked for (one id is read as a list of one). There is no limit on
   * how many a class asks for. */
  making?: readonly string[] | string;
  /** What each slide made, being made or waiting asked for: a `<slide>`
   * asking the same again (case, spacing and punctuation aside) is refused
   * and told to show that one. Optional. */
  asks?: readonly { id: string; ask: string }[];
  /** Ids of the slides made (finished) in this class: never asked again. */
  made: string[];
  /** Ids asked for earlier that never finished (failed or stopped), so they
   * are not used again either. Optional. */
  used?: string[];
}

export type TagReading =
  | { kind: "show"; id: string }
  /** `id` is an exhibit id, or SCRATCH_ID to take the scratch board away. */
  | { kind: "hide"; id: string }
  | { kind: "covered"; id: string; reason?: "demonstrated" }
  /** Marks the immediately preceding targeted practice prompt for a point. */
  | { kind: "practice"; id: string }
  /** Links the latest learner response and this tutor feedback to a point. */
  | { kind: "exchange"; id: string }
  /** A check opened while another is open is still a `check`: the caller
   * closes the earlier one without a verdict. */
  | { kind: "check"; id: string }
  /** `skipped` closes a check the tutor is leaving; nothing is judged. */
  | { kind: "verdict"; check: string; value: TutorVerdict | "skipped" }
  /** Clamped to WAIT.min..WAIT.max; WAIT.fallback when `s` was unreadable.
   * With `slide` (`<wait for="y1"/>`, only while y1 is being made or waiting
   * to be): clamped
   * to WAIT.min..SLIDE_LIMITS.waitMaxS, and waitMaxS when `s` is absent. */
  | { kind: "wait"; seconds: number; slide?: string }
  | { kind: "continue" }
  | { kind: "end" }
  /** Only with `drawing`. The fields are checked and every exhibit and
   * part named is on screen; whether quoted words are really there is for
   * the page to find out (markNotFoundProblem). */
  | { kind: "mark"; attrs: Record<string, string>; mark: MarkSpec }
  /** `<mark clear="all|m1"/>`. */
  | { kind: "unmark"; id: string }
  /** Only with `drawing`: `change` is the body through normalizeChange,
   * against the scratch board as it stands. */
  | {
      kind: "board";
      attrs: Record<string, string>;
      body: string;
      change: BoardChange;
    }
  /** `<slide id="y1" because="…" for="p3">ask</slide>`: `ask` and
   * `because` are one line each; `point` only when `for` was written (the
   * caller defaults it to the point in progress). */
  | {
      kind: "slide";
      id: string;
      ask: string;
      because: string;
      point?: string;
    }
  /** `<hide id="y1"/>` while y1 is being made or waiting: stop making it. */
  | { kind: "slide-cancel"; id: string }
  /** The tag was dropped; the sentence goes in the next note's `problems`. */
  | { problem: string };

/** Decides whether one tag of the tutor's reply can be acted on. */
export function interpretTag(tag: ReplyTag, ctx?: TagContext): TagReading;

/** The `problems` sentence for a mark that passed interpretTag and whose
 * targets (`missing`) the page then could not find. */
export function markNotFoundProblem(
  tag: ReplyTag,
  missing?: readonly MarkTarget[],
): string;

/** The `problems` sentence for a mark dropped because its quoted words are
 * in `count` places and do not pick out one. */
export function markAmbiguousProblem(
  tag: ReplyTag,
  target: MarkTarget,
  count: number,
): string;

/** The `problems` sentence for a mark whose targets were all found and that
 * still could not be drawn; `why` is the page's reason. */
export function markUndrawableProblem(tag: ReplyTag, why: string): string;

/** The `problems` sentence for a reply stream's `unknown` event. */
export function unknownProblem(raw: string): string;

/** The `problems` sentence for a sentence dropped by spokenProblems; `lost`
 * are the tags that were dropped with it, named in the sentence. */
export function droppedSentenceProblem(
  slips: readonly string[],
  lost?: readonly ReplyTag[],
): string;

/** The `problems` sentence for a check the class closed, without a verdict,
 * because a later point was marked covered while it was open. */
export function checkLeftProblem(check: string): string;

/** The code a sentence writes as symbols (spokenCodeSlips); empty when it
 * may be spoken. */
export function spokenProblems(sentence: string): string[];

/** One entry of a class log, as far as the restart transcript reads it. */
export interface SpokenLogEntry {
  /** "tutor" and "opener" are the tutor's voice; "learner" is the learner.
   * Any other role is left out. */
  role: string;
  /** For the tutor: only the words that were heard. */
  text: string;
  typed?: boolean;
  /** `false` leaves the entry out (a reply that was never spoken). */
  spoken?: boolean;
}

/** What was actually said, oldest first, for `restartLive` / a warm
 * session's `restart`. At most `maxBytes` of UTF-8 (default
 * RESTART_TRANSCRIPT_MAX), keeping the newest lines. */
export function transcriptForRestart(
  log: readonly SpokenLogEntry[],
  options?: { maxBytes?: number },
): string;
