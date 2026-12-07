import { effectiveTarget, focusOf, roleFocused } from "./career-profile";
import { focusReviewEligible, localDate } from "./learner";
import type {
  CareerFocus,
  LearnerLedger,
  LearningAttempt,
} from "./learning-model";
import type { Objective, Roadmap } from "./model";
import { baselineReviewSuspended } from "./observation-validity";
import type { PathRoute } from "./learning-model";
import { routeTopicOrder, withMilestones } from "./path-route";

type PathTrack = "PY" | "PE" | "TS";
export type PathStep =
  | { kind: "topic"; key: string; track: PathTrack; topic: string }
  | {
      kind: "milestone";
      key: string;
      index: number;
      final: boolean;
      size: number;
      coverage: string[];
      latest: string[];
    };

/** The path of docs/LEARNING_PATH.md §5: topic keys ("PY:T05") and milestones ("M1"). */
export const PATH_ORDER: readonly string[] = [
  ...["PY:T01", "PE:T01", "PY:T02", "TS:T01", "PY:T03", "TS:T02", "PY:T04"],
  ...["TS:T03", "M1"],
  ...["PY:T05", "TS:T04", "PE:T03", "PY:T06", "TS:T05", "PE:T04", "PY:T08"],
  ...["TS:T06", "M2"],
  ...["PY:T07", "TS:T07", "PE:T10", "PY:T09", "TS:T08", "TS:T09", "PE:T11"],
  ...["PY:T10", "M3"],
  ...["TS:T10", "PY:T11", "TS:T11", "PY:T12", "TS:T12", "PE:T05", "TS:T13"],
  ...["PE:T06", "M4"],
  ...["PY:T13", "PE:T07", "TS:T14", "PE:T18", "PY:T14", "PE:T13", "PE:T08"],
  ...["PE:T09", "M5"],
  ...["PE:T14", "PY:T15", "PE:X08", "PE:T15", "PE:T19", "PE:T20", "PE:X07"],
  ...["PE:X09", "PY:T16", "M6"],
];
const MILESTONE_SIZES = [6, 7, 8, 9, 10, 10];
/** Appended before PY:T16 under the full curriculum, in curriculum order. */
const FULL_EXTRA = ["PE:T02", "PE:T12", "PE:T16", "PE:T17"];
const TRACKS: PathTrack[] = ["PY", "TS", "PE"];

const topicOf = (id: string) => id.split(":")[1].split(".")[0];
const cell = (l: LearnerLedger, id: string, depth: number) =>
  l.cells[id]?.states[depth - 1];
const isOpen = (state: string | undefined) =>
  state !== undefined && state !== "P" && state !== "—";
const trackObjectives = (r: Roadmap, track: string): Objective[] =>
  (r.tracks as Record<string, { objectives: Objective[] } | undefined>)[track]
    ?.objectives ?? [];
const topicObjectives = (
  r: Roadmap,
  focus: CareerFocus | undefined,
  key: string,
) => {
  const [track, topic] = key.split(":");
  return trackObjectives(r, track).filter(
    (o) => topicOf(o.id) === topic && effectiveTarget(o, focus) >= 1,
  );
};

/** The starting order of §5 for this focus, milestones included. */
function defaultKeys(focus: CareerFocus | undefined) {
  const keys: string[] = [];
  for (const key of PATH_ORDER) {
    if (key === "PY:T16" && !roleFocused(focus)) keys.push(...FULL_EXTRA, key);
    else keys.push(key);
  }
  return keys;
}
const isMilestoneKey = (key: string) => /^M\d$/.test(key);

/** The topic keys on the path for this focus, in the starting order. */
export function pathTopicKeys(r: Roadmap, focus: CareerFocus | undefined) {
  return defaultKeys(focus).filter(
    (key) => !isMilestoneKey(key) && topicObjectives(r, focus, key).length > 0,
  );
}

/** The steps for this roadmap and focus, in order: the saved route's order
 * when there is one (§9), else the starting order of §5. */
export function pathSteps(
  r: Roadmap,
  focus: CareerFocus | undefined,
  route?: PathRoute,
): PathStep[] {
  let keys = defaultKeys(focus);
  if (route) {
    const active = pathTopicKeys(r, focus);
    keys = withMilestones(routeTopicOrder(active, active, route));
  }
  const steps: PathStep[] = [];
  const seen: string[] = [];
  let since: string[] = [];
  for (const key of keys) {
    if (isMilestoneKey(key)) {
      const index = Number(key.slice(1));
      steps.push({
        kind: "milestone",
        key,
        index,
        final: index === 6,
        size: MILESTONE_SIZES[index - 1],
        coverage: [...seen],
        latest: since,
      });
      since = [];
      continue;
    }
    if (!topicObjectives(r, focus, key).length) continue;
    const [track, topic] = key.split(":");
    steps.push({ kind: "topic", key, track: track as PathTrack, topic });
    seen.push(key);
    since.push(key);
  }
  return steps;
}

type Milestone = Extract<PathStep, { kind: "milestone" }>;
/** A milestone's D3 objectives: the latest block's, then the earlier ones, in path order. */
function milestoneGroups(
  r: Roadmap,
  l: LearnerLedger,
  focus: CareerFocus | undefined,
  step: Milestone,
) {
  const latest: Objective[] = [],
    earlier: Objective[] = [];
  for (const key of step.coverage)
    for (const o of topicObjectives(r, focus, key))
      // A missing D3 cell is not required, so it never joins the pool.
      if (effectiveTarget(o, focus) >= 3 && cell(l, o.id, 3) !== undefined)
        (step.latest.includes(key) ? latest : earlier).push(o);
  return { latest, earlier };
}
function quotas(step: Milestone, latest: number, earlier: number) {
  let quotaLatest = Math.min(Math.ceil((2 * step.size) / 3), latest);
  const quotaEarlier = Math.min(step.size - quotaLatest, earlier);
  if (quotaLatest + quotaEarlier < step.size)
    quotaLatest = Math.min(latest, step.size - quotaEarlier);
  return { latest: quotaLatest, earlier: quotaEarlier };
}
const passedD3 = (l: LearnerLedger, objectives: Objective[]) =>
  objectives.filter((o) => cell(l, o.id, 3) === "P").length;
/** The final milestone's D3 pool and its single D4 objective, if required. */
function finalPool(
  r: Roadmap,
  l: LearnerLedger,
  focus: CareerFocus | undefined,
  step: Milestone,
) {
  const all = step.coverage.flatMap((key) =>
    topicObjectives(r, focus, key).filter(
      (o) => effectiveTarget(o, focus) >= 3 && cell(l, o.id, 3) !== undefined,
    ),
  );
  const d4 = trackObjectives(r, "PY").find(
    (o) =>
      o.id === "PY:T16.5" &&
      effectiveTarget(o, focus) >= 4 &&
      cell(l, o.id, 4) !== undefined,
  );
  return { all, d4 };
}

/** The objectives a step schedules: a topic's, or a milestone's D3 pool. */
export function pathObjectives(
  r: Roadmap,
  l: LearnerLedger,
  step: PathStep,
): Objective[] {
  const focus = focusOf(l);
  if (step.kind === "topic") return topicObjectives(r, focus, step.key);
  const { latest, earlier } = milestoneGroups(r, l, focus, step);
  return [...latest, ...earlier];
}

/** Every path objective is P at D1..min(2, target); a "—" cell is not required. */
export function topicDone(r: Roadmap, l: LearnerLedger, step: PathStep) {
  if (step.kind !== "topic") return false;
  const focus = focusOf(l);
  return pathObjectives(r, l, step).every((o) => {
    for (let d = 1; d <= Math.min(2, effectiveTarget(o, focus)); d++) {
      // A missing state is not required, like "—".
      if (isOpen(cell(l, o.id, d))) return false;
    }
    return true;
  });
}

/** Whether a milestone's D3 quota is met. */
export function milestoneDone(r: Roadmap, l: LearnerLedger, step: PathStep) {
  if (step.kind !== "milestone") return false;
  const focus = focusOf(l);
  if (!step.final) {
    const { latest, earlier } = milestoneGroups(r, l, focus, step);
    const q = quotas(step, latest.length, earlier.length);
    return passedD3(l, latest) >= q.latest && passedD3(l, earlier) >= q.earlier;
  }
  const { all, d4 } = finalPool(r, l, focus, step);
  const perTrack = TRACKS.every((t) => {
    const pool = all.filter((o) => o.id.startsWith(`${t}:`));
    return passedD3(l, pool) >= Math.min(3, pool.length);
  });
  return (
    perTrack &&
    passedD3(l, all) >= Math.min(10, all.length) &&
    (!d4 || cell(l, d4.id, 4) === "P")
  );
}

const stepDone = (r: Roadmap, l: LearnerLedger, step: PathStep) =>
  step.kind === "topic" ? topicDone(r, l, step) : milestoneDone(r, l, step);

/** Record a completion mark for every step that is done and not yet marked. */
export function markPathCompletions(r: Roadmap, l: LearnerLedger, at: string) {
  const path = l.learningPath;
  if (!path) return;
  for (const step of pathSteps(r, focusOf(l), l.learningPath?.route))
    if (!path.completed[step.key] && stepDone(r, l, step))
      path.completed[step.key] = at;
}

const topicKeyOfId = (id: string) => `${id.split(":")[0]}:${topicOf(id)}`;

/** The topics with an early recheck still waiting, oldest request first: no
 * recheck on the topic has been answered (served) since it was asked for. */
export function pendingRechecks(l: LearnerLedger): string[] {
  const asked = l.learningPath?.rechecks ?? {};
  return Object.entries(asked)
    .filter(
      ([key, request]) =>
        !l.attempts.some(
          (a) =>
            a.status === "served" &&
            a.contract.review &&
            a.startedAt >= request.at &&
            a.contract.objectiveIds.some((id) => topicKeyOfId(id) === key),
        ),
    )
    .sort((a, b) => a[1].at.localeCompare(b[1].at))
    .map(([key]) => key);
}

/**
 * Asks for an early recheck of a finished topic that has faded (a class had
 * to detour into it). Only a topic with a completion mark is rechecked, and a
 * request still waiting is kept as it is. Returns whether one was added.
 */
export function requestRecheck(
  l: LearnerLedger,
  key: string,
  reason: string,
  at: string,
): boolean {
  const path = l.learningPath;
  if (!path?.completed[key] || pendingRechecks(l).includes(key)) return false;
  (path.rechecks ??= {})[key] = { at, reason: reason.slice(0, 300) };
  return true;
}

/** Start the learning path; the TypeScript track must be on the roadmap. */
export function enableLearningPath(r: Roadmap, l: LearnerLedger, at: string) {
  if (!r.tracks.TS)
    throw Error("Add the TypeScript track before starting the learning path.");
  l.learningPath ??= { startedAt: at, completed: {} };
  markPathCompletions(r, l, at);
}

/** The first step without a completion mark. */
export function currentPathStep(r: Roadmap, l: LearnerLedger) {
  const completed = l.learningPath?.completed ?? {};
  return pathSteps(r, focusOf(l), l.learningPath?.route).find(
    (s) => !completed[s.key],
  );
}

export type PathTargetResult = { id: string; depth: number; review: boolean };
/** The next open cell of one step, or undefined when it has none. */
function stepTarget(
  r: Roadmap,
  l: LearnerLedger,
  step: PathStep,
): { id: string; depth: number } | undefined {
  const focus = focusOf(l);
  if (step.kind === "topic") {
    const objs = pathObjectives(r, l, step);
    const d1 = objs.find((o) => isOpen(cell(l, o.id, 1)));
    if (d1) return { id: d1.id, depth: 1 };
    const d2 = objs.find(
      (o) => effectiveTarget(o, focus) >= 2 && isOpen(cell(l, o.id, 2)),
    );
    return d2 && { id: d2.id, depth: 2 };
  }
  const open3 = (o: Objective) => isOpen(cell(l, o.id, 3));
  if (!step.final) {
    const { latest, earlier } = milestoneGroups(r, l, focus, step);
    const q = quotas(step, latest.length, earlier.length);
    const pick =
      (passedD3(l, latest) < q.latest ? latest.find(open3) : undefined) ??
      (passedD3(l, earlier) < q.earlier ? earlier.find(open3) : undefined);
    return pick && { id: pick.id, depth: 3 };
  }
  const { all, d4 } = finalPool(r, l, focus, step);
  for (const t of TRACKS) {
    const pool = all.filter((o) => o.id.startsWith(`${t}:`));
    if (passedD3(l, pool) < Math.min(3, pool.length)) {
      const o = pool.find(open3);
      if (o) return { id: o.id, depth: 3 };
    }
  }
  if (passedD3(l, all) < Math.min(10, all.length)) {
    const o = all.find(open3);
    if (o) return { id: o.id, depth: 3 };
  }
  if (d4 && isOpen(cell(l, d4.id, 4))) return { id: d4.id, depth: 4 };
  return undefined;
}

/**
 * The next scheduled objective: a due review of a finished topic (never a third
 * in a row), else the
 * current step's next open cell, else (path complete) the first open D3/D4 cell.
 */
export function pathTarget(
  r: Roadmap,
  l: LearnerLedger,
  at: string,
  served: LearningAttempt[],
): PathTargetResult | undefined {
  const focus = focusOf(l),
    steps = pathSteps(r, focus, l.learningPath?.route),
    today = localDate(at);
  const lastTwo = served.slice(-2);
  const completed = l.learningPath?.completed ?? {};
  if (!(lastTwo.length === 2 && lastTwo.every((a) => a.contract.review))) {
    // Rechecks are for topics finished on the path. A review left from before
    // the path waits for its topic, whose note, test or lesson covers it
    // (docs/LEARNING_PATH.md §2); the review record itself is not changed.
    const onPath = new Set(
      steps
        .filter((s) => s.kind === "topic" && completed[s.key])
        .map((s) => s.key),
    );
    const servable = Object.values(l.reviews).filter((v) => {
      const [track, rest] = v.objectiveId.split(":");
      const o = trackObjectives(r, track).find((x) => x.id === v.objectiveId);
      return (
        !!rest &&
        !!o &&
        onPath.has(`${track}:${topicOf(v.objectiveId)}`) &&
        effectiveTarget(o, focus) >= v.depth &&
        !baselineReviewSuspended(r, l, v) &&
        (!roleFocused(focus) || focusReviewEligible(r, l, v))
      );
    });
    const byDue = (a: { due: string }, b: { due: string }) =>
      a.due.localeCompare(b.due);
    const due = servable.filter((v) => v.due <= today).sort(byDue)[0];
    if (due) return { id: due.objectiveId, depth: due.depth, review: true };
    // A faded topic's recheck, asked for early (§3): its ordinary review,
    // served before it is due. The review record itself is not changed.
    for (const key of pendingRechecks(l)) {
      const early = servable
        .filter(
          (v) =>
            `${v.objectiveId.split(":")[0]}:${topicOf(v.objectiveId)}` === key,
        )
        .sort(byDue)[0];
      if (early)
        return { id: early.objectiveId, depth: early.depth, review: true };
    }
  }
  // A step whose cells are all met (marks not yet written) is passed over.
  for (const step of steps) {
    if (completed[step.key]) continue;
    const t = stepTarget(r, l, step);
    if (t) return { ...t, review: false };
  }
  if (steps.every((s) => completed[s.key])) {
    // Reopened D1/D2 work under a marked topic comes before any D3/D4.
    for (const depth of [1, 2])
      for (const step of steps) {
        if (step.kind !== "topic") continue;
        for (const o of pathObjectives(r, l, step))
          if (
            effectiveTarget(o, focus) >= depth &&
            isOpen(cell(l, o.id, depth))
          )
            return { id: o.id, depth, review: false };
      }
  }
  for (const step of steps) {
    if (step.kind !== "topic") continue;
    for (const o of pathObjectives(r, l, step))
      for (const depth of [3, 4])
        if (effectiveTarget(o, focus) >= depth && isOpen(cell(l, o.id, depth)))
          return { id: o.id, depth, review: false };
  }
  return undefined;
}

export interface PathOverviewStep {
  key: string;
  kind: PathStep["kind"];
  track?: PathTrack;
  topic?: string;
  status: "done" | "current" | "upcoming";
  gap: boolean;
  reviewDue: boolean;
}
/** The numbered path with each step's status, for the read-only curriculum view. */
export function pathOverview(r: Roadmap, l: LearnerLedger, today: string) {
  const completed = l.learningPath?.completed ?? {};
  const steps = pathSteps(r, focusOf(l), l.learningPath?.route);
  const current = steps.find((s) => !completed[s.key])?.key;
  const dueIds = new Set(
    Object.values(l.reviews)
      .filter((v) => v.due <= today)
      .map((v) => v.objectiveId),
  );
  const rechecking = new Set(pendingRechecks(l));
  const out: PathOverviewStep[] = steps.map((s) => {
    const marked = !!completed[s.key];
    return {
      key: s.key,
      kind: s.kind,
      ...(s.kind === "topic" ? { track: s.track, topic: s.topic } : {}),
      status: marked ? "done" : s.key === current ? "current" : "upcoming",
      gap: marked && !stepDone(r, l, s),
      reviewDue:
        s.kind === "topic" &&
        (rechecking.has(s.key) ||
          pathObjectives(r, l, s).some((o) => dueIds.has(o.id))),
    };
  });
  const done = out.filter((s) => s.status === "done").length;
  return {
    steps: out,
    done,
    total: out.length,
    remaining: out.length - done,
    ...(current ? { current } : {}),
  } as {
    steps: PathOverviewStep[];
    done: number;
    total: number;
    remaining: number;
    current?: string;
  };
}
