/**
 * The classroom database: decks, live classes and self-ratings, in a store of
 * their own apart from the learner's saved record. Nothing here is evidence and nothing
 * here is ever part of the save. Rows are checked on read and fail closed: an
 * invalid row reads as missing and is left in place, never thrown on.
 */
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import {
  PICTURE_ID,
  PICTURE_TYPES,
  TOPIC_KEY,
} from "../scripts/lib/classroom-schema.mjs";
import {
  isRating,
  type CheckVerdict,
  type ClassroomTopic,
  type DeckRecord,
  type MethodsRecord,
  type NoteRecord,
  type NoteTurn,
  type Rating,
  type RatingRecord,
  type SheetRecord,
  type TopicProfile,
} from "./classroom-types";
import { normalizeSheet } from "../scripts/lib/cheat-sheet-schema.mjs";
import { PLAN_LIMITS } from "../scripts/lib/path-plan.mjs";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import { cleanProfile } from "./classroom-intake";
import {
  LIVE_LIMITS,
  type LiveAppendResult,
  type LiveCheckResult,
  type LiveClassPatch,
  type LiveClassRecord,
  type LiveClassState,
  type LiveClassSummary,
  type LiveLogEntry,
  type LiveLogTag,
  type LivePlan,
  type LiveVerdict,
  usableLiveClass,
} from "./live-types";
import type { LiveMadeSlide, LiveSlideState } from "./live-types";
import { lectureOfKey } from "./live-series";
import { isTagName } from "../scripts/lib/reply-stream.mjs";
import {
  MADE_EXHIBIT_ID,
  normalizeExhibit,
} from "../scripts/lib/class-plan-schema.mjs";
import { isRecord } from "./records";
import { ALL_TRACKS } from "./tracks";
import {
  QUICK_LIMITS,
  QUICK_TRACK,
  isQuickTopicKey,
  type LessonCard,
} from "./lesson-cards";

export const CLASSROOM_DB = "study-classroom";
export const CLASSROOM_DB_VERSION = 7;
const DECKS = "decks",
  RATINGS = "ratings",
  NOTES = "notes",
  METHODS = "methods",
  SHEETS = "sheets",
  LEARNER = "learner",
  DETOURS = "detours",
  PICTURES = "pictures",
  SESSIONS = "sessions";

type ValidateDeck = (deck: unknown) => ClassroomDeck | undefined;

const STATES: readonly DeckRecord["state"][] = ["pending", "ready", "failed"];
const VERDICTS: readonly CheckVerdict[] = [
  "right",
  "partly",
  "not-yet",
  "skipped",
];
const TRACKS: readonly string[] = [...ALL_TRACKS, QUICK_TRACK];

const str = (v: unknown, max: number, min = 0): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max;
const count = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

const LIMITS = { key: 200, text: 600, objectives: 200, checks: 500 };

/** The default deck check: an object with v === 1 and a `slides` array. The
 * player passes the real normaliser. */
function defaultValidateDeck(deck: unknown): ClassroomDeck | undefined {
  if (!isRecord(deck) || deck.v !== 1 || !Array.isArray(deck.slides))
    return undefined;
  return deck as unknown as ClassroomDeck;
}

function validTopic(value: unknown): ClassroomTopic | undefined {
  if (!isRecord(value)) return undefined;
  const { track, id, name, depth, objectives } = value;
  if (
    typeof track !== "string" ||
    !TRACKS.includes(track) ||
    !str(id, LIMITS.key, 1) ||
    !str(name, LIMITS.text) ||
    !count(depth, 1000) ||
    !Array.isArray(objectives) ||
    objectives.length > LIMITS.objectives
  )
    return undefined;
  const clean: ClassroomTopic["objectives"] = [];
  for (const o of objectives) {
    if (!isRecord(o) || !str(o.id, LIMITS.key, 1) || !str(o.description, 4000))
      return undefined;
    clean.push({ id: o.id, description: o.description });
  }
  return {
    track: track as ClassroomTopic["track"],
    id,
    name,
    depth,
    objectives: clean,
  };
}

/**
 * A clean copy of a stored deck record, or undefined when it is not one. A
 * ready record must hold a deck that `validateDeck` accepts, and the copy
 * carries what `validateDeck` returned.
 */
export function validDeckRecord(
  value: unknown,
  validateDeck: ValidateDeck = defaultValidateDeck,
): DeckRecord | undefined {
  if (!isRecord(value)) return undefined;
  const {
    key,
    topic,
    rating,
    requestId,
    state,
    error,
    deck,
    createdAt,
    slide,
    checks,
    finishedAt,
    methods,
    voiceId,
    voiceGender,
  } = value;
  const cleanMethods = methods === undefined ? undefined : methodList(methods);
  if (
    !str(key, LIMITS.key, 1) ||
    typeof state !== "string" ||
    !(STATES as readonly string[]).includes(state) ||
    cleanMethods === null ||
    !str(requestId, 300) ||
    (rating !== undefined && !isRating(rating)) ||
    (error !== undefined && !str(error, 1000)) ||
    !str(createdAt, 64, 1) ||
    !count(slide, 100_000) ||
    (finishedAt !== undefined && !str(finishedAt, 64, 1)) ||
    (voiceId !== undefined && !str(voiceId, 64, 1)) ||
    (voiceGender !== undefined && !str(voiceGender, 20, 1)) ||
    !isRecord(checks)
  )
    return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  const entries = Object.entries(checks);
  if (entries.length > LIMITS.checks) return undefined;
  const cleanChecks: Record<string, CheckVerdict> = {};
  for (const [k, v] of entries) {
    if (
      !str(k, LIMITS.key, 1) ||
      typeof v !== "string" ||
      !(VERDICTS as readonly string[]).includes(v)
    )
      return undefined;
    cleanChecks[k] = v as CheckVerdict;
  }
  let cleanDeck: ClassroomDeck | undefined;
  if (deck !== undefined || state === "ready") {
    if (deck === undefined) return undefined;
    try {
      cleanDeck = validateDeck(deck);
    } catch {
      return undefined;
    }
    if (!cleanDeck) return undefined;
  }
  return {
    key,
    topic: cleanTopic,
    ...(rating !== undefined ? { rating } : {}),
    requestId,
    state: state as DeckRecord["state"],
    ...(error !== undefined ? { error } : {}),
    ...(cleanDeck ? { deck: cleanDeck } : {}),
    createdAt,
    slide,
    checks: cleanChecks,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(cleanMethods ? { methods: cleanMethods } : {}),
    ...(voiceId !== undefined ? { voiceId } : {}),
    ...(voiceGender !== undefined ? { voiceGender } : {}),
  };
}

/** A list of short method names, or null when it is not one. */
function methodList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const out: string[] = [];
  for (const entry of value) {
    if (!str(entry, 40, 1)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/** A clean copy of a stored method history, or undefined when it is not one. */
export function validMethodsRecord(value: unknown): MethodsRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, methods, at } = value;
  const clean = methodList(methods);
  if (!str(key, LIMITS.key, 1) || !clean || !str(at, 64, 1)) return undefined;
  return { key, methods: clean, at };
}

/** A clean copy of a stored cheat sheet, or undefined when it is not one. The
 * sheet is rebuilt by the sheet schema, so a row it rejects reads as missing. */
export function validSheetRecord(value: unknown): SheetRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, topic, sheet, at } = value;
  if (!str(key, LIMITS.key, 1) || !str(at, 64, 1)) return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  try {
    return { key, topic: cleanTopic, sheet: normalizeSheet(sheet), at };
  } catch {
    return undefined;
  }
}

/** A clean copy of a stored rating, or undefined when it is not one. */
export function validRatingRecord(value: unknown): RatingRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, rating, at } = value;
  if (!str(key, LIMITS.key, 1) || !isRating(rating) || !str(at, 64, 1))
    return undefined;
  return { key, rating, at };
}

/** A clean copy of a stored note, or undefined when it is not one. */
export function validNoteRecord(value: unknown): NoteRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, topic, conversation, profile, profileAt, state, error } = value;
  if (
    !str(key, LIMITS.key, 1) ||
    typeof state !== "string" ||
    !(STATES as readonly string[]).includes(state) ||
    (error !== undefined && !str(error, 1000)) ||
    (profileAt !== undefined && !str(profileAt, 64, 1)) ||
    !Array.isArray(conversation) ||
    conversation.length > 200
  )
    return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  const turns: NoteTurn[] = [];
  for (const turn of conversation) {
    if (
      !isRecord(turn) ||
      (turn.role !== "learner" && turn.role !== "tutor") ||
      !str(turn.text, 2000, 1) ||
      !str(turn.at, 64, 1)
    )
      return undefined;
    turns.push({ role: turn.role, text: turn.text, at: turn.at });
  }
  let cleanProfileValue: TopicProfile | undefined;
  if (profile !== undefined) {
    cleanProfileValue = cleanProfile(profile);
    if (!cleanProfileValue) return undefined;
  }
  return {
    key,
    topic: cleanTopic,
    conversation: turns,
    ...(cleanProfileValue ? { profile: cleanProfileValue } : {}),
    ...(profileAt !== undefined ? { profileAt } : {}),
    state: state as NoteRecord["state"],
    ...(error !== undefined ? { error } : {}),
  };
}

/** The learner's background note (docs/LEARNING_PATH.md §9). */
export interface BackgroundRecord {
  key: "background";
  text: string;
  at: string;
}
/** How the learner learns, as the route planner last described it. */
export interface StyleRecord {
  key: "style";
  style: LearnerStyle;
  at: string;
}

/** One detour a class taught: from the class's topic to an earlier skill of
 * another path topic (docs/LEARNING_PATH.md §3). Append-only. */
export interface DetourRecord {
  key: string;
  from: string;
  to: string;
  skill: string;
  at: string;
}
/** A clean copy of a stored detour, or undefined. */
export function validDetourRecord(value: unknown): DetourRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, from, to, skill, at } = value;
  if (
    !str(key, LIMITS.key, 1) ||
    typeof from !== "string" ||
    !TOPIC_KEY.test(from) ||
    typeof to !== "string" ||
    !TOPIC_KEY.test(to) ||
    !str(skill, 200, 1) ||
    !str(at, 64, 1)
  )
    return undefined;
  return { key, from, to, skill, at };
}

/** A clean copy of a stored background note, or undefined. */
export function validBackgroundRecord(
  value: unknown,
): BackgroundRecord | undefined {
  if (!isRecord(value) || value.key !== "background") return undefined;
  const { text, at } = value;
  if (!str(text, PLAN_LIMITS.background, 1) || !str(at, 64, 1))
    return undefined;
  return { key: "background", text, at };
}
const textList = (v: unknown) =>
  Array.isArray(v) &&
  v.length <= PLAN_LIMITS.list.items &&
  v.every((x) => str(x, PLAN_LIMITS.list.text[1], 1))
    ? (v as string[])
    : undefined;
/** A clean copy of a stored learner description, or undefined. */
export function validStyleRecord(value: unknown): StyleRecord | undefined {
  if (!isRecord(value) || value.key !== "style" || !isRecord(value.style))
    return undefined;
  const { summary, works, struggles } = value.style;
  const w = textList(works),
    s = textList(struggles);
  if (
    !str(summary, PLAN_LIMITS.summary[1], 1) ||
    !w ||
    !s ||
    !str(value.at, 64, 1)
  )
    return undefined;
  return {
    key: "style",
    style: { summary, works: [...w], struggles: [...s] },
    at: value.at as string,
  };
}

type ValidatePlan = (plan: unknown) => LivePlan | undefined;
/** Reads one made slide's title, block and facts back; throws or answers
 * undefined when they are not sound. */
type ValidateMade = (
  slide: Pick<LiveMadeSlide, "id" | "title" | "block" | "facts">,
) => Pick<LiveMadeSlide, "title" | "block" | "facts"> | undefined;

/** A made slide read back by the plan's own exhibit rules, as the class
 * reads it when the slide is finished (src/live-exhibit.ts). */
const madeByPlanRules: ValidateMade = (slide) => {
  const checked = normalizeExhibit(slide, { stored: true });
  if (!checked.facts?.length) return undefined;
  return {
    ...(checked.title !== undefined ? { title: checked.title } : {}),
    block: checked.block,
    facts: checked.facts,
  };
};

/** A made slide as stored, for a checkpoint that carries the slides through
 * without reading them again (they were read when they were written). */
const madeAsStored: ValidateMade = (slide) =>
  isRecord(slide.block) &&
  typeof (slide.block as { kind?: unknown }).kind === "string" &&
  Array.isArray(slide.facts) &&
  slide.facts.every((f) => typeof f === "string") &&
  (slide.title === undefined || typeof slide.title === "string")
    ? {
        ...(slide.title !== undefined ? { title: slide.title } : {}),
        block: slide.block,
        facts: [...slide.facts],
      }
    : undefined;

const SLIDE_STATES: readonly LiveSlideState[] = [
  "making",
  "ready",
  "failed",
  "gone",
];

const LIVE_STATES: readonly LiveClassState[] = [
  "preparing",
  "ready",
  "finished",
  "failed",
];
const LIVE_VERDICTS: readonly LiveVerdict[] = [
  "right",
  "partly",
  "wrong",
  "skipped",
];
const clock = (v: unknown): v is number =>
  typeof v === "number" &&
  Number.isFinite(v) &&
  v >= 0 &&
  v <= LIVE_LIMITS.clockMs;

/** The default plan check: the fields the store itself relies on. The class
 * controller passes the plan's real normaliser. */
function defaultValidatePlan(plan: unknown): LivePlan | undefined {
  if (
    !isRecord(plan) ||
    plan.v !== 1 ||
    !str(plan.title, LIVE_LIMITS.title, 1) ||
    !Array.isArray(plan.points) ||
    !Array.isArray(plan.exhibits) ||
    !Array.isArray(plan.checks)
  )
    return undefined;
  for (const point of plan.points)
    if (!isRecord(point) || !str(point.id, LIMITS.key, 1)) return undefined;
  for (const exhibit of plan.exhibits)
    if (
      !isRecord(exhibit) ||
      !str(exhibit.id, LIMITS.key, 1) ||
      !isRecord(exhibit.block) ||
      typeof exhibit.block.kind !== "string"
    )
      return undefined;
  for (const check of plan.checks)
    if (!isRecord(check) || !str(check.id, LIMITS.key, 1)) return undefined;
  return plan as unknown as LivePlan;
}

/** A list of ids, or undefined when it is not one. */
function idList(value: unknown, unique: boolean): string[] | undefined {
  if (!Array.isArray(value) || value.length > LIVE_LIMITS.ids) return undefined;
  const out: string[] = [];
  for (const id of value) {
    if (!str(id, LIMITS.key, 1)) return undefined;
    if (unique && out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

function validLiveTag(
  value: unknown,
  textLength: number,
): LiveLogTag | undefined {
  if (!isRecord(value)) return undefined;
  const { name, attrs, at, body } = value;
  if (
    !isTagName(name) ||
    !isRecord(attrs) ||
    !count(at, textLength) ||
    (body !== undefined &&
      !(name === "board"
        ? str(body, LIVE_LIMITS.boardBody)
        : name === "slide" && str(body, LIVE_LIMITS.slideBody)))
  )
    return undefined;
  const pairs = Object.entries(attrs);
  if (pairs.length > LIVE_LIMITS.tagAttrs) return undefined;
  const clean: Record<string, string> = {};
  for (const [k, v] of pairs) {
    if (!str(k, 40, 1) || !str(v, LIVE_LIMITS.tagValue)) return undefined;
    clean[k] = v;
  }
  return {
    name,
    attrs: clean,
    at,
    ...(typeof body === "string" ? { body } : {}),
  };
}

/** A clean copy of one log entry, or undefined when it is not one. */
export function validLiveLogEntry(value: unknown): LiveLogEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { t, role, text, typed, cut, tags, opener, slide } = value;
  if (
    !clock(t) ||
    (role !== "tutor" && role !== "learner" && role !== "note") ||
    !str(text, LIVE_LIMITS.logText) ||
    (typed !== undefined && typeof typed !== "boolean") ||
    (cut !== undefined && !count(cut, text.length)) ||
    (tags !== undefined &&
      (!Array.isArray(tags) || tags.length > LIVE_LIMITS.tags))
  )
    return undefined;
  let cleanTags: LiveLogTag[] | undefined;
  if (tags !== undefined) {
    cleanTags = [];
    for (const tag of tags as unknown[]) {
      const clean = validLiveTag(tag, text.length);
      if (!clean) return undefined;
      cleanTags.push(clean);
    }
  }
  return {
    t,
    role,
    text,
    ...(typed !== undefined ? { typed } : {}),
    ...(cut !== undefined ? { cut } : {}),
    // The opener's acknowledgement is a tutor line: kept only as exactly true.
    ...(opener === true && role === "tutor" ? { opener: true } : {}),
    ...(cleanTags ? { tags: cleanTags } : {}),
    // A slide's step is the app's own bookkeeping: only on a note, and one
    // that is not sound is dropped, not the entry.
    ...(role === "note" && validSlideStep(slide)
      ? { slide: { id: slide.id, state: slide.state } }
      : {}),
  };
}

function validSlideStep(
  value: unknown,
): value is { id: string; state: LiveSlideState } {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    MADE_EXHIBIT_ID.test(value.id) &&
    typeof value.state === "string" &&
    (SLIDE_STATES as readonly string[]).includes(value.state)
  );
}

/** The sound slides of a record's `made`, each read by `validateMade`. One
 * that is not sound (or repeats an id, or comes past the limit) is left out;
 * the record stays. */
function validMade(
  value: unknown,
  validateMade: ValidateMade,
): LiveMadeSlide[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: LiveMadeSlide[] = [];
  for (const raw of value as unknown[]) {
    if (out.length >= LIVE_LIMITS.made) break;
    if (!isRecord(raw)) continue;
    const { id, title, block, facts, about, askedAt, readyAt } = raw;
    if (
      typeof id !== "string" ||
      !MADE_EXHIBIT_ID.test(id) ||
      out.some((slide) => slide.id === id) ||
      !str(about, LIVE_LIMITS.slideBody) ||
      !clock(askedAt) ||
      !clock(readyAt) ||
      readyAt < askedAt
    )
      continue;
    let read: ReturnType<ValidateMade>;
    try {
      read = validateMade({
        id,
        ...(title !== undefined ? { title: title as string } : {}),
        block: block as LiveMadeSlide["block"],
        facts: facts as string[],
      });
    } catch {
      read = undefined;
    }
    if (!read) continue;
    out.push({
      id,
      ...(read.title !== undefined ? { title: read.title } : {}),
      block: read.block,
      facts: read.facts,
      about,
      askedAt,
      readyAt,
    });
  }
  return out;
}

/** The size one entry counts for against the log's byte limit. */
const logSize = (entry: LiveLogEntry) => JSON.stringify(entry).length + 1;

/**
 * Adds entries to a log up to its limits (4,000 entries, 1.5 MB). The log
 * keeps its beginning: once an entry does not fit, it and everything after it
 * are left out, so a replay never starts in the middle of a class. Throws on
 * an entry that is not one.
 */
function extendLog(
  log: LiveLogEntry[],
  used: number,
  entries: readonly unknown[],
): { appended: number; full: boolean } {
  let appended = 0;
  for (const raw of entries) {
    const entry = validLiveLogEntry(raw);
    if (!entry) throw Error("The class log entry is not valid.");
    const size = logSize(entry);
    if (
      log.length >= LIVE_LIMITS.logEntries ||
      used + size > LIVE_LIMITS.logBytes
    )
      return { appended, full: true };
    log.push(entry);
    used += size;
    appended += 1;
  }
  return { appended, full: log.length >= LIVE_LIMITS.logEntries };
}

/**
 * A clean copy of a stored live class, or undefined when it is not one. A
 * ready or finished class must hold a plan that `validatePlan` accepts, and
 * the copy carries what `validatePlan` returned. Unknown fields are left out.
 * A log past its limits is cut back to the entries that fit, from the start;
 * any entry that is malformed makes the whole record read as missing.
 */
export function validLiveRecord(
  value: unknown,
  validatePlan: ValidatePlan = defaultValidatePlan,
  validateMade: ValidateMade = madeByPlanRules,
): LiveClassRecord | undefined {
  if (!isRecord(value) || value.v !== 1) return undefined;
  const {
    key,
    topic,
    title,
    state,
    requestId,
    error,
    plan,
    createdAt,
    startedAt,
    finishedAt,
    voiceId,
    voiceName,
    hand,
    covered,
    checks,
    shown,
    log,
    replaces,
    reteach,
    regenerate,
    made,
    elapsedMs,
    quick,
  } = value;
  // Optional; a malformed one drops the row like any other bad field.
  if (
    quick !== undefined &&
    (!isRecord(quick) ||
      !str(quick.request, QUICK_LIMITS.request) ||
      !str(quick.known, QUICK_LIMITS.known))
  )
    return undefined;
  if (
    !str(key, LIMITS.key, 1) ||
    !str(title, LIVE_LIMITS.title) ||
    typeof state !== "string" ||
    !(LIVE_STATES as readonly string[]).includes(state) ||
    !str(requestId, 300) ||
    (error !== undefined && !str(error, 1000)) ||
    !str(createdAt, 64, 1) ||
    (startedAt !== undefined && !str(startedAt, 64, 1)) ||
    (finishedAt !== undefined && !str(finishedAt, 64, 1)) ||
    (voiceId !== undefined && !str(voiceId, 64, 1)) ||
    (voiceName !== undefined && !str(voiceName, 80, 1)) ||
    !isRecord(checks) ||
    !Array.isArray(log)
  )
    return undefined;
  const cleanTopic = validTopic(topic);
  const cleanCovered = idList(covered, true);
  const cleanShown = idList(shown, false);
  if (!cleanTopic || !cleanCovered || !cleanShown) return undefined;
  let cleanHand: Record<string, unknown> | undefined;
  if (hand !== undefined) {
    if (!isRecord(hand)) return undefined;
    try {
      // Through JSON, so only plain data is kept and its size is known.
      const json = JSON.stringify(hand);
      if (json.length > LIVE_LIMITS.hand) return undefined;
      cleanHand = JSON.parse(json) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  const results = Object.entries(checks);
  if (results.length > LIVE_LIMITS.checks) return undefined;
  const cleanChecks: Record<string, LiveCheckResult> = {};
  for (const [id, result] of results) {
    if (
      !str(id, LIMITS.key, 1) ||
      !isRecord(result) ||
      typeof result.verdict !== "string" ||
      !(LIVE_VERDICTS as readonly string[]).includes(result.verdict) ||
      (result.answer !== undefined &&
        !str(result.answer, LIVE_LIMITS.answer)) ||
      !clock(result.at)
    )
      return undefined;
    cleanChecks[id] = {
      verdict: result.verdict as LiveVerdict,
      ...(result.answer !== undefined ? { answer: result.answer } : {}),
      at: result.at,
    };
  }
  const cleanLog: LiveLogEntry[] = [];
  try {
    extendLog(cleanLog, 0, log);
  } catch {
    return undefined;
  }
  let cleanPlan: LivePlan | undefined;
  if (plan !== undefined || state === "ready" || state === "finished") {
    if (plan === undefined) return undefined;
    try {
      cleanPlan = validatePlan(plan);
    } catch {
      return undefined;
    }
    if (!cleanPlan) return undefined;
  }
  const cleanMade = validMade(made, validateMade);
  // The class a preparation will replace rides inside its row. One that is
  // not a sound, usable class of the same topic is left out; the row stays.
  let cleanReplaces: LiveClassRecord | undefined;
  if (state === "preparing" && isRecord(replaces)) {
    const { replaces: _nested, ...flat } = replaces;
    const inner = validLiveRecord(flat, validatePlan, validateMade);
    if (
      inner &&
      inner.key === key &&
      (inner.state === "ready" || inner.state === "finished")
    )
      cleanReplaces = inner;
  }
  return {
    v: 1,
    key,
    topic: cleanTopic,
    title,
    state: state as LiveClassState,
    requestId,
    ...(error !== undefined ? { error } : {}),
    ...(cleanPlan ? { plan: cleanPlan } : {}),
    createdAt,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(voiceId !== undefined ? { voiceId } : {}),
    ...(voiceName !== undefined ? { voiceName } : {}),
    ...(cleanHand ? { hand: cleanHand } : {}),
    // Kept only when exactly true; anything else is dropped, not the row.
    ...(reteach === true ? { reteach: true } : {}),
    ...(quick !== undefined
      ? {
          quick: {
            request: (quick as { request: string }).request,
            known: (quick as { known: string }).known,
          },
        }
      : {}),
    ...(state === "preparing" && regenerate === true
      ? { regenerate: true }
      : {}),
    covered: cleanCovered,
    checks: cleanChecks,
    // Like a time in the log; anything else is dropped, not the row.
    ...(clock(elapsedMs) ? { elapsedMs } : {}),
    shown: cleanShown,
    log: cleanLog,
    ...(cleanMade?.length ? { made: cleanMade } : {}),
    ...(cleanReplaces ? { replaces: cleanReplaces } : {}),
  };
}

const LESSON_TRACK_NAMES: Readonly<Record<string, string>> = {
  PY: "Python",
  TS: "TypeScript",
  PE: "Product engineering",
};

/** What a checkpoint may change (`LiveClassPatch`). */
const PATCHABLE: ReadonlySet<string> = new Set<keyof LiveClassPatch>([
  "state",
  "error",
  "startedAt",
  "finishedAt",
  "voiceId",
  "voiceName",
  "hand",
  "covered",
  "checks",
  "shown",
  "made",
  "elapsedMs",
]);

/** A plan check that trusts the plan as stored: for a checkpoint, which
 * carries the plan through without reading it. */
const planAsStored: ValidatePlan = (plan) =>
  isRecord(plan) ? (plan as unknown as LivePlan) : undefined;

/** Every photo id a stored row mentions, read loosely so that even a row
 * that no longer validates still protects its photos. */
function mentionedPictures(row: unknown): Set<string> {
  const ids = new Set<string>();
  const take = (block: unknown) => {
    if (!isRecord(block) || !isRecord(block.picture)) return;
    if (typeof block.picture.id === "string") ids.add(block.picture.id);
  };
  if (!isRecord(row)) return ids;
  if (isRecord(row.deck) && Array.isArray(row.deck.slides))
    for (const slide of row.deck.slides as unknown[])
      if (isRecord(slide) && Array.isArray(slide.blocks))
        (slide.blocks as unknown[]).forEach(take);
  if (isRecord(row.plan) && Array.isArray(row.plan.exhibits))
    for (const exhibit of row.plan.exhibits as unknown[])
      if (isRecord(exhibit)) take(exhibit.block);
  for (const id of madePictures(row)) ids.add(id);
  // A class kept inside the preparation that will replace it.
  if (isRecord(row.replaces))
    for (const id of mentionedPictures({
      plan: row.replaces.plan,
      made: row.replaces.made,
    }))
      ids.add(id);
  return ids;
}

/** The photo ids of the slides a stored row's class made (and of the class
 * a preparation in the row will replace), read loosely. */
function madePictures(row: unknown): Set<string> {
  const ids = new Set<string>();
  const read = (made: unknown) => {
    if (!Array.isArray(made)) return;
    for (const slide of made as unknown[])
      if (
        isRecord(slide) &&
        isRecord(slide.block) &&
        isRecord(slide.block.picture) &&
        typeof slide.block.picture.id === "string"
      )
        ids.add(slide.block.picture.id);
  };
  if (!isRecord(row)) return ids;
  read(row.made);
  if (isRecord(row.replaces)) read(row.replaces.made);
  return ids;
}

/** The bytes of a class photo are kept at most this large. */
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

/** One stored photo: the bytes of a picture a class asked for, kept apart
 * from the deck or plan (which holds only the picture's id). */
export interface PictureRow {
  key: string;
  /** The topic key of the class the photo belongs to. */
  deckKey: string;
  /** "live" on a live class's photo; a scripted deck's photo has none. A
   * topic can hold a deck and a live class at once, and each one's cleanup
   * touches only its own photos. */
  owner?: "live";
  mediaType: (typeof PICTURE_TYPES)[number];
  blob: Blob;
  bytes: number;
  createdAt: string;
}

/** A stored photo row, or undefined when it is not sound. */
export function validPictureRow(value: unknown): PictureRow | undefined {
  if (!isRecord(value)) return undefined;
  const { key, deckKey, owner, mediaType, blob, bytes, createdAt } = value;
  if (
    typeof key !== "string" ||
    !PICTURE_ID.test(key) ||
    !str(deckKey, LIMITS.key, 1) ||
    (owner !== undefined && owner !== "live") ||
    typeof mediaType !== "string" ||
    !(PICTURE_TYPES as readonly string[]).includes(mediaType) ||
    typeof Blob === "undefined" ||
    !(blob instanceof Blob) ||
    !count(bytes, PICTURE_MAX_BYTES) ||
    bytes < 1 ||
    blob.size !== bytes ||
    blob.type !== mediaType ||
    !str(createdAt, 40, 1)
  )
    return undefined;
  return {
    key,
    deckKey,
    ...(owner !== undefined ? { owner } : {}),
    mediaType: mediaType as PictureRow["mediaType"],
    blob,
    bytes,
    createdAt,
  };
}

/** The current database: decks and ratings (version 1), notes (version 2),
 * the method history and cheat sheets (version 3), the learner's background
 * and description (version 4), the detour log (version 5), class photos
 * (version 6), and live classes (version 7). An upgrade only creates the
 * stores that are missing, so every earlier row is kept. */
function openDb(idb: Pick<IDBFactory, "open">) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open(CLASSROOM_DB, CLASSROOM_DB_VERSION);
    let failed = false;
    const fail = (error: unknown) => {
      failed = true;
      reject(error);
    };
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [
        DECKS,
        RATINGS,
        NOTES,
        METHODS,
        SHEETS,
        LEARNER,
        DETOURS,
      ])
        if (!db.objectStoreNames.contains(name))
          db.createObjectStore(name, { keyPath: "key" });
      if (!db.objectStoreNames.contains(PICTURES)) {
        const store = db.createObjectStore(PICTURES, { keyPath: "key" });
        store?.createIndex?.("deckKey", "deckKey");
      }
      if (!db.objectStoreNames.contains(SESSIONS))
        db.createObjectStore(SESSIONS, { keyPath: "key" });
    };
    req.onsuccess = () => {
      const db = req.result;
      // A blocked open cannot be cancelled; close its eventual connection.
      if (failed) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () =>
      fail(req.error ?? Error("Could not open the classroom database"));
    req.onblocked = () =>
      fail(
        Error("Another browser tab is blocking the classroom database upgrade"),
      );
  });
}

/** Each instance owns its connection; rejected or closed connections are never cached. */
export function createClassroomStore(
  options: {
    factory?: () => Pick<IDBFactory, "open">;
    validateDeck?: ValidateDeck;
    /** The plan's normaliser; the default checks only the plan's outline. */
    validatePlan?: ValidatePlan;
    now?: () => string;
  } = {},
) {
  const factory = options.factory ?? (() => indexedDB);
  const now = options.now ?? (() => new Date().toISOString());
  let opening: Promise<IDBDatabase> | undefined;
  function database() {
    if (opening) return opening;
    // Defer open so even a synchronous SecurityError can clear the assigned promise.
    const pending = Promise.resolve()
      .then(() => openDb(factory()))
      .then((db) => {
        const forget = () => {
          if (opening === pending) opening = undefined;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        return db;
      });
    opening = pending;
    void pending.catch(() => {
      if (opening === pending) opening = undefined;
    });
    return pending;
  }
  /** Runs one transaction and resolves with what `use` collected once the
   * transaction itself completes. */
  async function transact<T>(
    name: string,
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore, collect: (value: T) => void) => void,
    empty: T,
  ) {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode);
      let result = empty;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () =>
        reject(tx.error ?? Error("The classroom database transaction failed"));
      use(tx.objectStore(name), (value) => {
        result = value;
      });
    });
  }
  const getRow = (name: string, key: string) =>
    transact<unknown>(
      name,
      "readonly",
      (store, collect) => {
        const req = store.get(key);
        req.onsuccess = () => collect(req.result as unknown);
      },
      undefined,
    );
  /** Inline keys (keyPath) take no explicit key; a store without one does. */
  const putRow = (name: string, key: string, value: unknown) =>
    transact<void>(
      name,
      "readwrite",
      (store) => {
        if (store.keyPath === null || store.keyPath === undefined)
          store.put(value, key);
        else store.put(value);
      },
      undefined,
    );
  const deleteRow = (name: string, key: string) =>
    transact<void>(
      name,
      "readwrite",
      (store) => {
        store.delete(key);
      },
      undefined,
    );
  const allRows = (name: string) =>
    transact<unknown[]>(
      name,
      "readonly",
      (store, collect) => {
        const req = store.getAll();
        req.onsuccess = () => collect(req.result as unknown[]);
      },
      [],
    );
  /**
   * The stored rows of a topic's lectures, as stored (unchecked): lecture 1
   * under the topic's own key and lecture n under `topic#Ln`. Only keys are
   * read to find them, so other topics' classes are never loaded. A key
   * that names a lecture is not a topic: it finds nothing.
   */
  const lectureRows = (topicKey: string) =>
    transact<{ key: string; row: unknown }[]>(
      SESSIONS,
      "readonly",
      (store, collect) => {
        const found: { key: string; row: unknown }[] = [];
        if (lectureOfKey(topicKey).topicKey !== topicKey) return;
        const keys = store.getAllKeys();
        keys.onsuccess = () => {
          const ours = (keys.result as IDBValidKey[]).filter(
            (k): k is string =>
              typeof k === "string" &&
              (k === topicKey || lectureOfKey(k).topicKey === topicKey),
          );
          for (const k of ours) {
            const req = store.get(k);
            req.onsuccess = () => {
              found.push({ key: k, row: req.result as unknown });
              collect([...found]);
            };
          }
        };
      },
      [],
    );
  /**
   * Deletes the photos one class owns: the scripted deck's (`owner`
   * undefined) or one live lecture's ("live", `key` the lecture's row key).
   * Nothing else is harmed: the topic's other class carries the other owner,
   * another lecture's photos carry its own row key, and a photo that the
   * topic's stored deck or any other of its lectures still shows is kept
   * whoever saved it.
   */
  async function deleteOwnedPictures(
    key: string,
    owner: "live" | undefined,
    keep: Iterable<string>,
  ) {
    const kept = new Set(keep);
    const topicKey = lectureOfKey(key).topicKey;
    if (owner === "live")
      for (const id of mentionedPictures(await getRow(DECKS, topicKey)))
        kept.add(id);
    for (const lecture of await lectureRows(topicKey))
      if (owner !== "live" || lecture.key !== key)
        for (const id of mentionedPictures(lecture.row)) kept.add(id);
      // A class's own made slides are its record, not its preparation's:
      // a preparation that lets go of its photos never takes theirs (the
      // class goes with its row, and then nothing protects them).
      else for (const id of madePictures(lecture.row)) kept.add(id);
    for (const row of await allRows(PICTURES))
      if (
        isRecord(row) &&
        row.deckKey === key &&
        row.owner === owner &&
        typeof row.key === "string" &&
        !kept.has(row.key)
      )
        await deleteRow(PICTURES, row.key);
  }
  return {
    async rating(key: string): Promise<RatingRecord | undefined> {
      return validRatingRecord(await getRow(RATINGS, key));
    },
    /** Every sound rating by key; unsound rows are skipped and left in place. */
    async ratings(): Promise<Record<string, RatingRecord>> {
      const values = await transact<unknown[]>(
        RATINGS,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      const out: Record<string, RatingRecord> = {};
      for (const value of values) {
        const record = validRatingRecord(value);
        if (record) out[record.key] = record;
      }
      return out;
    },
    async setRating(key: string, rating: Rating): Promise<RatingRecord> {
      const record: RatingRecord = { key, rating, at: now() };
      await putRow(RATINGS, key, { ...record });
      return record;
    },
    async clearRating(key: string): Promise<void> {
      await deleteRow(RATINGS, key);
    },
    async deck(key: string): Promise<DeckRecord | undefined> {
      return validDeckRecord(await getRow(DECKS, key), options.validateDeck);
    },
    async putDeck(record: DeckRecord): Promise<void> {
      // Copied before the first await, so a later change cannot reach the write.
      const value = structuredClone(record);
      await putRow(DECKS, record.key, value);
    },
    /** Every sound note by key; unsound rows are skipped and left in place. */
    async notes(): Promise<Record<string, NoteRecord>> {
      const values = await transact<unknown[]>(
        NOTES,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      const out: Record<string, NoteRecord> = {};
      for (const value of values) {
        const record = validNoteRecord(value);
        if (record) out[record.key] = record;
      }
      return out;
    },
    async note(key: string): Promise<NoteRecord | undefined> {
      return validNoteRecord(await getRow(NOTES, key));
    },
    async putNote(record: NoteRecord): Promise<void> {
      const value = structuredClone(record);
      await putRow(NOTES, record.key, value);
    },
    async removeDeck(key: string): Promise<void> {
      await deleteRow(DECKS, key);
      await this.deletePicturesFor(key);
    },
    /** Keeps the bytes of one class photo. A live class's photo is saved
     * with `owner` "live"; a scripted deck's with none. */
    async savePicture(
      id: string,
      deckKey: string,
      mediaType: PictureRow["mediaType"],
      blob: Blob,
      owner?: "live",
    ): Promise<void> {
      const row: PictureRow = {
        key: id,
        deckKey,
        ...(owner ? { owner } : {}),
        mediaType,
        blob,
        bytes: blob.size,
        createdAt: now(),
      };
      if (!validPictureRow(row)) throw Error("The picture is not valid.");
      await putRow(PICTURES, id, row);
    },
    /** The photos stored under these ids. A missing or unsound row is left
     * out and left in place. */
    async loadPictures(ids: string[]): Promise<Map<string, Blob>> {
      const out = new Map<string, Blob>();
      for (const id of new Set(ids)) {
        if (!PICTURE_ID.test(id)) continue;
        const row = validPictureRow(await getRow(PICTURES, id));
        if (row) out.set(id, row.blob);
      }
      return out;
    },
    /** Deletes one photo by id; a missing one is not an error. */
    async deletePicture(id: string): Promise<void> {
      if (PICTURE_ID.test(id)) await deleteRow(PICTURES, id);
    },
    /**
     * Deletes the photos of a scripted class, except the ids in `keep`. A
     * topic's deck and its live class share the topic key, so two things are
     * never deleted here: a photo saved for the live class (`owner` "live"),
     * and any photo the stored live class's plan still shows.
     */
    async deletePicturesFor(
      deckKey: string,
      keep: Iterable<string> = [],
    ): Promise<void> {
      await deleteOwnedPictures(deckKey, undefined, keep);
    },
    /** The same for a live class: deletes only photos saved for the live
     * class of this topic, never one the topic's stored deck still shows. */
    async deleteLivePicturesFor(
      key: string,
      keep: Iterable<string> = [],
    ): Promise<void> {
      await deleteOwnedPictures(key, "live", keep);
    },
    /** The stored live class of a topic; an unsound row reads as missing and
     * is left in place. While a replacement is being prepared this is still
     * the class it will replace (`usableLiveClass`), so a reader never loses
     * sight of a finished class; `raw` gives the row as stored, for the
     * preparation itself. */
    async loadLiveClass(
      key: string,
      how: { raw?: boolean } = {},
    ): Promise<LiveClassRecord | undefined> {
      const row = validLiveRecord(
        await getRow(SESSIONS, key),
        options.validatePlan,
      );
      return how.raw ? row : usableLiveClass(row);
    },
    /** Writes a whole live class, replacing the one stored for its topic.
     * Throws, and writes nothing, when the record is not a sound one. Photos
     * are not touched: let the replaced class's go with
     * `deleteLivePicturesFor(key, livePictureIds(plan))`. */
    async saveLiveClass(record: LiveClassRecord): Promise<void> {
      // Checked and copied before the first await, so a later change to the
      // caller's object cannot reach the write.
      const value = validLiveRecord(structuredClone(record), planAsStored);
      if (!value) throw Error("The class record is not valid.");
      await putRow(SESSIONS, value.key, value);
    },
    /** Deletes one stored live class (one lecture: `key` is its row key)
     * and the photos saved for it. A stored deck of the same topic, the
     * topic's other lectures, and their photos, stay. */
    async deleteLiveClass(key: string): Promise<void> {
      await deleteRow(SESSIONS, key);
      await deleteOwnedPictures(key, "live", []);
    },
    /**
     * Every stored lecture of a topic, lecture 1 first, each checked like
     * `loadLiveClass` and given as stored (`raw`: a row being prepared keeps
     * the class it `replaces`, for `seriesState`). An unsound row is left
     * out and left in place.
     */
    async loadLectures(topicKey: string): Promise<LiveClassRecord[]> {
      return (await lectureRows(topicKey))
        .map(({ key, row }) => ({
          n: lectureOfKey(key).n,
          record: validLiveRecord(row, options.validatePlan),
        }))
        .filter((l): l is { n: number; record: LiveClassRecord } => !!l.record)
        .sort((a, z) => a.n - z.n)
        .map((l) => l.record);
    },
    /** Deletes every lecture of a topic and the photos saved for them. A
     * stored deck of the topic, and its photos, stay. */
    async deleteLectures(topicKey: string): Promise<void> {
      const keys = (await lectureRows(topicKey)).map((l) => l.key);
      for (const key of keys) await deleteRow(SESSIONS, key);
      for (const key of keys) await deleteOwnedPictures(key, "live", []);
    },
    /** Every sound live class, for the home screen; unsound rows are skipped
     * and left in place. */
    async listLiveClasses(): Promise<LiveClassSummary[]> {
      const rows = await allRows(SESSIONS);
      const out: LiveClassSummary[] = [];
      for (const row of rows) {
        const record = usableLiveClass(
          validLiveRecord(row, options.validatePlan),
        );
        if (record)
          out.push({
            key: record.key,
            title: record.title,
            state: record.state,
            ...(record.finishedAt !== undefined
              ? { finishedAt: record.finishedAt }
              : {}),
          });
      }
      return out;
    },
    /** One card per sound lecture row for the home, newest activity first. */
    async listLessonCards(): Promise<LessonCard[]> {
      const rows = await allRows(SESSIONS);
      const items: { record: LiveClassRecord; n: number }[] = [];
      const perTopic = new Map<string, number>();
      for (const row of rows) {
        const stored = validLiveRecord(row, options.validatePlan);
        if (!stored) continue;
        const topicKey = lectureOfKey(stored.key).topicKey;
        perTopic.set(topicKey, (perTopic.get(topicKey) ?? 0) + 1);
        const record = usableLiveClass(stored);
        if (!record || record.state === "failed") continue;
        items.push({ record, n: lectureOfKey(stored.key).n });
      }
      const cards: LessonCard[] = [];
      for (const { record, n } of items) {
        const topicKey = lectureOfKey(record.key).topicKey;
        const quick = isQuickTopicKey(topicKey);
        const last = record.log[record.log.length - 1];
        const ms = record.elapsedMs ?? last?.t ?? 0;
        const status: LessonCard["status"] =
          record.state === "preparing"
            ? "preparing"
            : record.state === "finished" || record.finishedAt !== undefined
              ? "finished"
              : record.startedAt !== undefined
                ? "paused"
                : "ready";
        const trackName = LESSON_TRACK_NAMES[record.topic.track];
        cards.push({
          key: record.key,
          topicKey,
          kind: quick ? "quick" : "curriculum",
          title: record.title || record.topic.name,
          ...(!quick && trackName ? { trackName } : {}),
          status,
          covered: record.covered.length,
          points: record.plan?.points.length ?? 0,
          ...(record.startedAt !== undefined
            ? { minutesIn: Math.round(ms / 60000) }
            : {}),
          ...((perTopic.get(topicKey) ?? 0) > 1 ? { lecture: n } : {}),
          at: record.finishedAt ?? record.startedAt ?? record.createdAt,
        });
      }
      return cards.sort((a, z) => (a.at < z.at ? 1 : a.at > z.at ? -1 : 0));
    },
    /**
     * A checkpoint: adds entries to a class's log and, with `patch`, updates
     * its bookkeeping, as one read and one write of the class's own row in a
     * single transaction. Photos are in another store and are not read or
     * written, and the plan is carried through without being checked again,
     * so this is cheap enough to call every few sentences. Entries past the
     * log's limits are left out (`full`); the patch is still applied. Throws,
     * and writes nothing, on a malformed entry or patch.
     */
    async appendLiveLog(
      key: string,
      entries: readonly LiveLogEntry[],
      patch: LiveClassPatch = {},
    ): Promise<LiveAppendResult> {
      // Copied before the first await, as in saveLiveClass.
      const added = structuredClone([...entries]);
      const change = structuredClone(patch);
      for (const name of Object.keys(change))
        if (!PATCHABLE.has(name))
          throw Error(`A class checkpoint cannot change "${name}".`);
      // A refused checkpoint writes nothing, so its transaction completes
      // empty and the refusal is raised once it has.
      const outcome = await transact<LiveAppendResult | { refused: unknown }>(
        SESSIONS,
        "readwrite",
        (store, collect) => {
          const req = store.get(key);
          req.onsuccess = () => {
            const current = validLiveRecord(
              req.result,
              planAsStored,
              madeAsStored,
            );
            if (!current) return;
            try {
              const used = current.log.reduce((n, e) => n + logSize(e), 0);
              const done = extendLog(current.log, used, added);
              // New made slides are read as a stored class will read them;
              // the ones already kept are carried through.
              const next = validLiveRecord(
                { ...current, ...change },
                planAsStored,
                "made" in change ? madeByPlanRules : madeAsStored,
              );
              if (!next) throw Error("The class checkpoint is not valid.");
              if (store.keyPath === null || store.keyPath === undefined)
                store.put(next, key);
              else store.put(next);
              collect({ found: true, ...done });
            } catch (error) {
              collect({ refused: error });
            }
          };
        },
        { found: false, appended: 0, full: false },
      );
      if ("refused" in outcome) throw outcome.refused;
      return outcome;
    },
    /** Every teaching method used in decks generated for a topic, oldest
     * first. Empty when none is recorded. */
    async methodsTried(key: string): Promise<string[]> {
      return validMethodsRecord(await getRow(METHODS, key))?.methods ?? [];
    },
    /** Adds the methods of a newly generated deck to the topic's history. */
    async addMethodsTried(key: string, methods: string[]): Promise<string[]> {
      // Recency order: methods used again move behind the ones not used this
      // time, new methods follow them, and nothing repeats.
      const previous = await this.methodsTried(key);
      const used = new Set(methods);
      const merged = [
        ...previous.filter((m) => !used.has(m)),
        ...previous.filter((m) => used.has(m)),
        ...methods.filter(
          (m, i) => !previous.includes(m) && methods.indexOf(m) === i,
        ),
      ];
      const record: MethodsRecord = { key, methods: merged, at: now() };
      await putRow(METHODS, key, { ...record });
      return merged;
    },
    async sheet(key: string): Promise<SheetRecord | undefined> {
      return validSheetRecord(await getRow(SHEETS, key));
    },
    async putSheet(record: SheetRecord): Promise<void> {
      const value = structuredClone(record);
      await putRow(SHEETS, record.key, value);
    },
    /** Appends the detours one class taught. */
    async addDetours(
      from: string,
      detours: { topic: string; skill: string }[],
    ): Promise<DetourRecord[]> {
      const at = now();
      const rows = detours.map((d, i) => ({
        key: `${from}|${d.topic}|${at}|${i}`,
        from,
        to: d.topic,
        skill: d.skill,
        at,
      }));
      for (const row of rows) await putRow(DETOURS, row.key, { ...row });
      return rows;
    },
    /** Every recorded detour, oldest first; invalid rows read as missing. */
    async detours(): Promise<DetourRecord[]> {
      const rows = await transact<unknown[]>(
        DETOURS,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      return rows
        .map(validDetourRecord)
        .filter((r): r is DetourRecord => !!r)
        .sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
    },
    async background(): Promise<BackgroundRecord | undefined> {
      return validBackgroundRecord(await getRow(LEARNER, "background"));
    },
    async putBackground(text: string): Promise<BackgroundRecord> {
      const record: BackgroundRecord = {
        key: "background",
        text: text.trim().slice(0, PLAN_LIMITS.background),
        at: now(),
      };
      await putRow(LEARNER, record.key, { ...record });
      return record;
    },
    async learnerStyle(): Promise<StyleRecord | undefined> {
      return validStyleRecord(await getRow(LEARNER, "style"));
    },
    async putLearnerStyle(style: LearnerStyle): Promise<StyleRecord> {
      const record: StyleRecord = {
        key: "style",
        style: structuredClone(style),
        at: now(),
      };
      await putRow(LEARNER, record.key, structuredClone(record));
      return record;
    },
  };
}

export type ClassroomStore = ReturnType<typeof createClassroomStore>;
