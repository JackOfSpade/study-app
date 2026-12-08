/**
 * What the learner does next on the learning path: say what they know, take
 * the class, or go straight to the question. Pure; nothing here reads the
 * browser or writes the record.
 */
import type { LearnerLedger } from "./learning-model";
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
function latestFailure(l: LearnerLedger, key: string): number | undefined {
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

/**
 * "intake" when the topic has no intake note (every topic starts with the
 * learner saying what they know, route or not; docs/LEARNING_PATH.md §2);
 * "test" for reviews, for a topic the route marks test-first or the learner
 * rated level 3 and has not failed, and after a class finished since the
 * latest failure; otherwise "lesson".
 */
export function nextLessonDecision(
  _r: Roadmap,
  l: LearnerLedger,
  contract: Contract,
  deck: { finishedAt?: string } | undefined,
  profile: { level: number } | undefined,
  note: boolean,
): LessonDecision {
  if (contract.review) return "test";
  const key = contractTopicKey(contract);
  const failure = latestFailure(l, key);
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
  const testOut =
    profile?.level === 3 || (route?.testFirst.includes(key) ?? false);
  if (testOut && failure === undefined) return "test";
  if (
    deck?.finishedAt &&
    (failure === undefined || timeOf(deck.finishedAt) > failure)
  )
    return "test";
  return "lesson";
}
