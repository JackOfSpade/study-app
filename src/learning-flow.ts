/**
 * What the learner does next on the learning path: say what they know, take
 * the class, or go straight to the question. Pure; nothing here reads the
 * browser or writes the record.
 */
import type { LearnerLedger } from "./learning-model";
import { isLastLecture, lectureOfKey, type SeriesState } from "./live-series";
import type { LectureDue } from "./learning-home";
import type { Contract, Roadmap } from "./model";

export type LessonDecision = "intake" | "lesson" | "test";

const topicOfId = (id: string) => {
  const [track, rest] = id.split(":");
  return rest ? `${track}:${rest.split(".")[0]}` : "";
};

/** The topic key of a contract's first objective: "PY:T05". */
export function contractTopicKey(contract: Pick<Contract, "objectiveIds">) {
  return topicOfId(contract.objectiveIds[0] ?? "");
}

const timeOf = (at: string | undefined) => {
  const time = Date.parse(at ?? "");
  return Number.isNaN(time) ? 0 : time;
};

/** The end of the latest served attempt on this topic whose cell is still not
 * passed at the attempt's depth, or undefined when none failed. */
export function latestFailureAt(
  l: LearnerLedger,
  key: string,
): number | undefined {
  let latest: number | undefined;
  for (const attempt of l.attempts) {
    if (attempt.status !== "served") continue;
    const failed = attempt.contract.objectiveIds.some(
      (id) =>
        topicOfId(id) === key &&
        l.cells[id]?.states[attempt.contract.depth - 1] !== "P",
    );
    if (!failed) continue;
    const at = timeOf(attempt.endedAt ?? attempt.startedAt);
    if (latest === undefined || at > latest) latest = at;
  }
  return latest;
}

/** True when a failure (a time from `latestFailureAt`) came after the stored
 * class was finished, or created if it was never finished: that class did
 * not work, so the lesson the path sends the learner to is a new one. The
 * classroom uses this with the same failure time the decision below used.
 * For a live class taught in lectures, `stored` is the newest lecture: a
 * failure after it means one more lecture, written as a re-teach. */
export function failedAfterClass(
  failure: number | undefined,
  stored: { createdAt?: string; finishedAt?: string },
): boolean {
  if (failure === undefined) return false;
  return failure > timeOf(stored.finishedAt ?? stored.createdAt);
}

/**
 * Where a topic's live class stands, from its lectures (src/live-series.ts):
 * what `latestClass` and the home need, and nothing that names a lecture key.
 * Build it with `liveSeriesStatus(seriesState(topicKey, rows))`.
 */
export interface LiveSeriesStatus {
  /** The topic's last lecture is finished: the topic has been taught. */
  done: boolean;
  /** When the newest finished lecture ended (ISO), if any did. */
  lastFinishedAt?: string;
  /** The lecture the learner is on while the topic is not done: one being
   * prepared, ready or failed, or the next one to write. */
  nextLecture?: number;
}

/** A topic's class as the decision reads it: `finishedAt` is set only when
 * the topic has been taught in full (a finished scripted class, or the last
 * lecture of a live one); `lectureDue` is set while a later lecture of the
 * live class is still to be taken. */
export interface TopicClass {
  finishedAt?: string;
  createdAt?: string;
  /** The number of the lecture due (2 or more once one was taken). */
  lectureDue?: number;
  /** When the newest finished lecture ended, while lectures are still due. */
  lastLectureAt?: string;
}

/** The status of a topic's lectures, for `latestClass` and the home. */
export function liveSeriesStatus(state: SeriesState): LiveSeriesStatus {
  const { current, lastFinishedAt } = state;
  const at = lastFinishedAt ? { lastFinishedAt } : {};
  if (current.kind === "done")
    return current.record ? { done: true, ...at } : { done: false };
  return { done: false, nextLecture: current.n, ...at };
}

const isSeriesStatus = (v: object): v is LiveSeriesStatus =>
  typeof (v as { done?: unknown }).done === "boolean";

/** A topic's lecture status as a `TopicClass`. */
function classOfStatus(status: LiveSeriesStatus): TopicClass {
  if (status.done)
    return status.lastFinishedAt ? { finishedAt: status.lastFinishedAt } : {};
  return {
    ...(status.nextLecture !== undefined
      ? { lectureDue: status.nextLecture }
      : {}),
    ...(status.lastFinishedAt ? { lastLectureAt: status.lastFinishedAt } : {}),
  };
}

/** One stored live class, as callers passed it before lectures existed. */
interface StoredLiveClass {
  key?: string;
  finishedAt?: string;
  plan?: { lastPart?: boolean };
}

/** The class the decision reads when a topic has both a scripted class and
 * a live one (docs/LIVE_TUTOR_PLAN.md): the one whose latest finish is newer,
 * so a live class whose last lecture is finished counts exactly as a finished
 * scripted class does, and one with a later lecture due keeps the learner in
 * class. With neither finished, whichever exists.
 *
 * The live class is given as its `LiveSeriesStatus` (what main.ts should
 * pass), or as one stored class, read as the lecture its key names: returned
 * as it is unless it is a finished lecture with more to follow, which reads
 * as the next lecture being due. */
export function latestClass<A extends { finishedAt?: string }>(
  deck: A | undefined,
  live: LiveSeriesStatus | undefined,
): A | TopicClass | undefined;
export function latestClass<
  A extends { finishedAt?: string },
  B extends StoredLiveClass,
>(deck: A | undefined, live: B | undefined): A | (B & TopicClass) | undefined;
export function latestClass(
  deck: { finishedAt?: string } | undefined,
  live: LiveSeriesStatus | StoredLiveClass | undefined,
): TopicClass | undefined {
  if (!live) return deck;
  let cls: TopicClass;
  if (isSeriesStatus(live)) cls = classOfStatus(live);
  else if (live.finishedAt && !isLastLecture(live.plan)) {
    // A finished lecture with more to follow: not a finished class.
    const { finishedAt, ...rest } = live;
    cls = {
      ...rest,
      lectureDue: lectureOfKey(live.key ?? "").n + 1,
      lastLectureAt: finishedAt,
    };
  } else cls = live;
  if (!deck) return cls;
  const liveAt = timeOf(cls.finishedAt ?? cls.lastLectureAt);
  return liveAt > timeOf(deck.finishedAt) ? cls : deck;
}

/** True when a class of the topic after its first is due: the topic's
 * questions wait for it, whatever else is true (test-out, or Claude not
 * being connected to teach it now). */
export function laterClassDue(deck: TopicClass | undefined): boolean {
  return deck?.lectureDue !== undefined && deck.lectureDue >= 2;
}

/** The home's "class N" for a topic, from its lecture status
 * (`liveClassStatus`): set only while a lecture of it is still to take. */
export function homeLectureDue(
  key: string,
  status: LiveSeriesStatus | undefined,
): LectureDue | undefined {
  if (!status || status.done || status.nextLecture === undefined) return;
  return { key, n: status.nextLecture };
}

/** What Start next does once the decision is made: the topic's question,
 * its note, its class, or (a class is due and Claude is not connected to
 * teach it) the classroom's plain "connect Claude" card. Only a later class
 * holds the questions back without Claude; before the first one the question
 * opens as it always has. */
export function startNextStep(
  decision: LessonDecision,
  deck: TopicClass | undefined,
  classroom: boolean,
): "question" | "intake" | "class" | "unavailable" {
  if (decision === "test") return "question";
  if (decision === "intake") return "intake";
  if (classroom) return "class";
  return laterClassDue(deck) ? "unavailable" : "question";
}

/**
 * "intake" when the topic has no intake note (every topic starts with the
 * learner saying what they know, route or not; docs/LEARNING_PATH.md §2);
 * "test" for reviews, for a topic the route marks test-first or the learner
 * rated level 3 and has not failed, and after a class finished since the
 * latest failure; otherwise "lesson". A live class is taught in lectures: while
 * a later lecture is due (`lectureDue`) the answer is "lesson", and the test
 * comes only after the last lecture. Once a lecture is finished (class 2 or
 * later due) that wins over test-out; before the first one is finished,
 * test-out goes to the test as it always has. A failure after the latest
 * finished lecture is a "lesson" too: the next lecture re-teaches.
 */
export function nextLessonDecision(
  _r: Roadmap,
  l: LearnerLedger,
  contract: Contract,
  deck: TopicClass | undefined,
  profile: { level: number } | undefined,
  note: boolean,
): LessonDecision {
  if (contract.review) return "test";
  const key = contractTopicKey(contract);
  const failure = latestFailureAt(l, key);
  if (contract.depth >= 3) {
    // Milestone problems skip intake; the first one is a test unless a failure
    // came after the topic's latest finished class.
    const reteach =
      failure !== undefined &&
      !(deck?.finishedAt && timeOf(deck.finishedAt) > failure);
    return reteach ? "lesson" : "test";
  }
  const route = l.learningPath?.route;
  // Every topic starts with the learner's own note on it (docs/LEARNING_PATH.md §2).
  if (!note) return "intake";
  // A later lecture of the topic's class is due: the learner takes it first.
  // Once a lecture is finished, test-out no longer applies: a topic whose
  // class has started is taught to its last lecture before its questions.
  if (laterClassDue(deck)) return "lesson";
  const testOut =
    profile?.level === 3 || (route?.testFirst.includes(key) ?? false);
  if (testOut && failure === undefined) return "test";
  if (deck?.lectureDue !== undefined) return "lesson";
  if (
    deck?.finishedAt &&
    (failure === undefined || timeOf(deck.finishedAt) > failure)
  )
    return "test";
  return "lesson";
}

/** The home's "class N" for a topic, from the same class the decision reads
 * (`latestClass` of its scripted class and its lecture status): set only
 * while a lecture of it is still to take, so a slide class finished after a
 * failed lecture clears it exactly as it lets Start next open the question. */
export function homeClassDue(
  key: string,
  cls: TopicClass | undefined,
): LectureDue | undefined {
  return cls?.lectureDue === undefined ? undefined : { key, n: cls.lectureDue };
}

/** A topic's classes as read for the decision: `cls` is `latestClass` of its
 * scripted class and its lecture status; `ok: false` when either read failed,
 * with a code for the diagnostics log (never the error's own text). */
export type TopicClassRead =
  | {
      ok: true;
      series: LiveSeriesStatus | undefined;
      cls: TopicClass | undefined;
    }
  | { ok: false; code: string };

/** The diagnostics code of a failed read: the error's name when it is a
 * plain word, else "unknown". Never its message, which may carry anything. */
export function readFailureCode(error: unknown): string {
  return error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name)
    ? error.name
    : "unknown";
}

/** Reads a topic's classes (`series`: its lecture status, `deck`: its
 * scripted class). A failed read is reported, never taken for "no class". */
export async function readTopicClass(
  series: () => Promise<LiveSeriesStatus | undefined>,
  deck: () => Promise<{ finishedAt?: string; createdAt?: string } | undefined>,
): Promise<TopicClassRead> {
  try {
    const status = await series();
    const stored = await deck();
    return { ok: true, series: status, cls: latestClass(stored, status) };
  } catch (error) {
    return { ok: false, code: readFailureCode(error) };
  }
}

/** Start next's step when the topic's classes could not be read: the step
 * the decision gives whatever they hold (`decide` is the decision and
 * `startNextStep` for a given class), else "unread", which shows a plain
 * "try again" and opens nothing. The question in particular never opens on
 * a failed read when a later class could be due: it waits for that class. */
export function startNextUnread(
  decide: (
    deck: TopicClass | undefined,
  ) => "question" | "intake" | "class" | "unavailable",
): "question" | "intake" | "class" | "unavailable" | "unread" {
  const none = decide(undefined);
  return decide({ lectureDue: 2 }) === none ? none : "unread";
}

/** What the page knows of each topic's class (`TopicClass`, by key), for the
 * hand-offs that must answer at once ("Take the question now") and the
 * home's "class N". A finish is recorded at once, before its save is read
 * back; a read started before it does not overwrite it. */
export function createTopicClasses() {
  const known = new Map<string, TopicClass | undefined>();
  const version = new Map<string, number>();
  const bump = (key: string) => {
    const v = (version.get(key) ?? 0) + 1;
    version.set(key, v);
    return v;
  };
  return {
    get: (key: string) => known.get(key),
    /** Starts a read of the topic's class; the returned function records
     * what it found, unless something newer was recorded meanwhile, and
     * says whether it did. */
    begin(key: string): (cls: TopicClass | undefined) => boolean {
      const mine = bump(key);
      return (cls) => {
        if (version.get(key) !== mine) return false;
        known.set(key, cls);
        return true;
      };
    },
    /** A class of the topic just finished: a scripted class or a live one's
     * last lecture (`lecture` absent, or `last`) teaches the topic in full;
     * an earlier lecture leaves the next one due. */
    finished(
      key: string,
      lecture?: { n: number; last: boolean },
      at = new Date().toISOString(),
    ) {
      bump(key);
      known.set(
        key,
        !lecture || lecture.last
          ? { finishedAt: at }
          : { lectureDue: lecture.n + 1, lastLectureAt: at },
      );
    },
  };
}
