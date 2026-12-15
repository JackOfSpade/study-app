/**
 * Pure helpers for one-off lessons (src/lesson-cards.ts): the topic a lesson
 * is stored under and the cleaning of what the learner typed. No storage, no
 * DOM.
 */
import type { ClassroomTopic } from "./classroom-types";
import { QUICK_LIMITS, QUICK_TRACK } from "./lesson-cards";
import type { LessonCard } from "./lesson-cards";

// Control characters and the invisible direction and joining marks that can
// make text read differently from what it holds.
const UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/** Text as one clean line: unsafe characters and runs of whitespace become
 * one space, the ends are trimmed, and it is cut to `max` characters without
 * splitting a surrogate pair. */
export function cleanQuickText(text: unknown, max: number): string {
  if (typeof text !== "string") return "";
  const line = text.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trim();
}

/** Whether the two answers of a one-off lesson are within the limits. */
export const quickLimitsOk = (request: string, known: string): boolean =>
  request.length > 0 &&
  request.length <= QUICK_LIMITS.request &&
  known.length <= QUICK_LIMITS.known;

/** The home's lesson list as counts, for the diagnostics log. */
export function lessonListSummary(
  cards: readonly Pick<LessonCard, "kind" | "status">[],
) {
  const count = (status: LessonCard["status"]) =>
    cards.filter((c) => c.status === status).length;
  return {
    count: cards.length,
    paused: count("paused"),
    ready: count("ready"),
    preparing: count("preparing"),
    finished: count("finished"),
    quick: cards.filter((c) => c.kind === "quick").length,
    curriculum: cards.filter((c) => c.kind === "curriculum").length,
  };
}

const ID_CHARS = 8;

/** "q" and eight base-36 characters from the random source. */
function newQuickId(
  random: (bytes: Uint8Array) => Uint8Array = (bytes) =>
    crypto.getRandomValues(bytes),
): string {
  const bytes = random(new Uint8Array(ID_CHARS));
  let id = "q";
  for (let i = 0; i < ID_CHARS; i++) id += (bytes[i] % 36).toString(36);
  return id;
}

/** The topic of a new one-off lesson: no curriculum, no objectives, named by
 * what the learner asked for. `id` is injectable for tests. */
export function newQuickTopic(request: string, id?: string): ClassroomTopic {
  return {
    track: QUICK_TRACK,
    id: id ?? newQuickId(),
    name: cleanQuickText(request, QUICK_LIMITS.request),
    depth: 1,
    objectives: [],
  };
}

/** An error message made safe to log: anything that looks like a key, token
 * or bearer credential is replaced, then the first `limit` characters kept. */
export function redactedMessage(message: unknown, limit = 160): string {
  const text = typeof message === "string" ? message : "";
  return text
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "[redacted]")
    .replace(
      /\b(?:api[_-]?key|token|secret|password|authorization)\b\s*[:=]\s*\S+/gi,
      "[redacted]",
    )
    .replace(/\b(?:sk|pk|ghp|gho|xox[a-z])[-_][A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]")
    .slice(0, limit);
}

/** What a failed or cancelled lesson plan logs: the real cause. */
export function planFailureFields(
  error: unknown,
  extra: { aborted: boolean; ms: number },
): { code: string; message: string; aborted: boolean; ms: number } {
  const given = (error as { code?: unknown } | null)?.code;
  const named = error instanceof Error && error.name ? error.name : "Error";
  return {
    code: typeof given === "string" && given ? given : named,
    message: redactedMessage(error instanceof Error ? error.message : ""),
    aborted: extra.aborted,
    ms: extra.ms,
  };
}
