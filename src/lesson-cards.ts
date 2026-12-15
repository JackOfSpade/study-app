/**
 * The shared contract between the study home (which shows lessons) and the
 * code that keeps them (the live-class store, `src/quick-lesson.ts`, main.ts).
 * Types and two tiny helpers only: no storage, no DOM.
 *
 * A "lesson" is a stored live class. Two kinds exist:
 *  - `curriculum`: a class of a topic on the learning path (track PY, PE, TS).
 *  - `quick`: a one-off lesson the learner asked for in their own words
 *    ("how do spring water companies work?"). It is stored like any live
 *    class under the reserved track `OO` (topic key `OO:<id>`), but it is not
 *    part of the curriculum: it never changes the route, the ledger, a topic's
 *    review state or the learner's questions.
 */

/** The reserved track of a one-off lesson's topic key (`OO:q1abc`). */
export const QUICK_TRACK = "OO";

/** Whether a topic key (`PY:T01`, `OO:q1abc`) belongs to a one-off lesson. */
export const isQuickTopicKey = (topicKey: string): boolean =>
  topicKey.startsWith(`${QUICK_TRACK}:`);

/**
 * Where a lesson stands for the learner:
 *  - `paused`: begun (the tutor has spoken) and not finished; the learner
 *    left, paused it, or it is simply the class they were in. It continues
 *    from where it stopped.
 *  - `ready`: written and waiting, never begun.
 *  - `preparing`: still being written.
 *  - `finished`: taught to the end; it can be replayed as a recording.
 */
export type LessonStatus = "paused" | "ready" | "preparing" | "finished";

/** One lesson as the home shows it. */
export interface LessonCard {
  /** The stored class's row key (`topicKey#n`, see `lectureKey`). */
  key: string;
  /** The topic key: `PY:T01` or `OO:q1abc`. */
  topicKey: string;
  kind: "curriculum" | "quick";
  /** The class's title (a quick lesson's is its subject). */
  title: string;
  /** The track's plain name for a curriculum lesson ("Python"); absent on a
   * quick lesson. */
  trackName?: string;
  status: LessonStatus;
  /** Points of the plan taught so far, and in all; 0 while it has no plan. */
  covered: number;
  points: number;
  /** Class minutes spent so far (rounded); absent before it begins. */
  minutesIn?: number;
  /** Which class of its topic this is, from 1; shown only when the topic has
   * more than one. */
  lecture?: number;
  /** ISO time of the lesson's last activity: finished, else started, else
   * written. The home sorts on it, newest first. */
  at: string;
}

/** What the home needs from the rest of the app to show and use lessons. */
export interface LessonHome {
  /** Every lesson worth showing, newest activity first. Rejects when the
   * store cannot be read (the home then shows nothing for it). */
  list(): Promise<LessonCard[]>;
  /**
   * Starts a new one-off lesson: `request` is what the learner wants to
   * learn, `known` what they say they already know about it (may be
   * "Nothing yet"). Resolves to `{ ok: true }` once the class is opening, or
   * to `{ ok: false, reason }` with a short plain-words reason the home
   * shows, such as Claude not being connected.
   */
  start(
    request: string,
    known: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Opens (continues, or replays) the lesson with this row key. */
  open(key: string): void;
  /** Deletes a one-off lesson and everything stored for it. Curriculum
   * lessons are never removed this way: the call is ignored for them. */
  remove(key: string): Promise<void>;
}

/** The longest subject a learner may ask for, and the longest "what I know". */
export const QUICK_LIMITS = Object.freeze({ request: 300, known: 600 });
