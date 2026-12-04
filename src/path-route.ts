/**
 * The adaptive route's hard rules (docs/LEARNING_PATH.md §9): which topics must
 * come before which, where milestones go, and how a checked plan becomes the
 * saved route. Pure: nothing here reads the browser, and nothing here is
 * evidence. The planner's answer is checked by `checkRouteOrder` in
 * scripts/lib/path-plan.mjs against the needs built here.
 */
import { checkRouteOrder } from "../scripts/lib/path-plan.mjs";
import type { PlanAnswer } from "../scripts/lib/path-plan.mjs";
import type { LearnerLedger, PathRoute } from "./learning-model";
import type { Roadmap } from "./model";
import { peDependencies } from "./roadmap-ts";

/** The topic that always ends the route: interview execution. */
export const ROUTE_LAST = "PY:T16";
/** Milestones M1..M5 come after this many topics; M6 ends the route. */
export const MILESTONE_AFTER = [8, 16, 24, 32, 40] as const;

/** Python dependencies the published DSA roadmaps agree on (§5, "Why this
 * order"): [topic, what it needs]. T01 before every other Python topic is
 * added in code. */
const PY_NEEDS: [string, string[]][] = [
  ["T03", ["T02"]],
  ["T04", ["T02"]],
  ["T05", ["T02", "T04"]],
  ["T06", ["T02"]],
  ["T08", ["T02"]],
  ["T10", ["T09"]],
  ["T11", ["T10"]],
  ["T12", ["T10", "T03", "T06"]],
  ["T13", ["T09", "T03"]],
  ["T14", ["T08", "T13"]],
];
/** Product engineering capstones that build on earlier PE topics. */
const PE_NEEDS: [string, string[]][] = [
  ["T19", ["T10", "T11"]],
  ["X07", ["T05", "T06", "T07"]],
];

const topicOfId = (id: string) => id.split(":")[1]?.split(".")[0] ?? "";

/** For each of `keys` ("PY:T05"), the keys among `keys` that must come before
 * it. Prerequisites that are not on the route are dropped. */
export function routeNeeds(
  r: Roadmap,
  keys: readonly string[],
): Record<string, string[]> {
  const on = new Set(keys);
  const needs: Record<string, Set<string>> = {};
  const add = (key: string, need: string) => {
    if (key !== need && on.has(key) && on.has(need))
      (needs[key] ??= new Set()).add(need);
  };
  for (const key of keys) {
    const [track, topic] = key.split(":");
    if (track === "PY" && topic !== "T01") add(key, "PY:T01");
    if (track === "TS") {
      const n = Number(topic.slice(1));
      if (n > 1) add(key, `TS:T${String(n - 1).padStart(2, "0")}`);
    }
  }
  for (const [topic, list] of PY_NEEDS)
    for (const need of list) add(`PY:${topic}`, `PY:${need}`);
  for (const [topic, list] of PE_NEEDS)
    for (const need of list) add(`PE:${topic}`, `PE:${need}`);
  for (const [id, dep] of Object.entries(peDependencies(r)))
    for (const t of dep.topics) add(`PE:${topicOfId(id)}`, `TS:${t}`);
  return Object.fromEntries(
    keys.filter((k) => needs[k]).map((k) => [k, [...needs[k]].sort()]),
  );
}

/** The topic keys of a route, in route order: the saved route's order for
 * the topics in `active`, then any active topic it lacks in `fallback` order
 * (a focus change can add topics). Without a route, `fallback` itself. */
export function routeTopicOrder(
  active: readonly string[],
  fallback: readonly string[],
  route: PathRoute | undefined,
): string[] {
  if (!route) return [...fallback];
  const on = new Set(active);
  const ordered = route.order.filter((k) => on.has(k));
  const placed = new Set(ordered);
  const keys = [
    ...new Set([...ordered, ...fallback.filter((k) => !placed.has(k))]),
  ];
  // Topics added after the route was planned never follow the final topic.
  const last = keys.indexOf(ROUTE_LAST);
  if (last >= 0) keys.push(...keys.splice(last, 1));
  return keys;
}

/** Topic keys with milestones inserted: M1..M5 after MILESTONE_AFTER topics
 * and M6 at the end. */
export function withMilestones(topics: readonly string[]): string[] {
  const out: string[] = [];
  topics.forEach((key, i) => {
    out.push(key);
    const m = MILESTONE_AFTER.indexOf(
      (i + 1) as (typeof MILESTONE_AFTER)[number],
    );
    if (m >= 0 && i + 1 < topics.length) out.push(`M${m + 1}`);
  });
  // A short route still has every milestone before the final one, in order.
  for (let m = 1; m <= MILESTONE_AFTER.length; m++)
    if (!out.includes(`M${m}`)) out.push(`M${m}`);
  out.push("M6");
  return out;
}

/** The request topics' route fields: key, done and needs, in route order. */
export function routeRequestTopics(
  r: Roadmap,
  order: readonly string[],
  completed: Record<string, string>,
) {
  const needs = routeNeeds(r, order);
  return order.map((key) => ({
    key,
    done: !!completed[key],
    needs: needs[key] ?? [],
  }));
}

/**
 * Saves a checked plan as the learner's route. Finished topics keep their
 * place at the front; the plan orders the rest. The plan is re-checked here
 * against the app's own rules, so a reply checked against another request is
 * refused. Throws with the reason; the ledger is untouched on a throw.
 */
export function applyPlan(
  r: Roadmap,
  l: LearnerLedger,
  current: readonly string[],
  plan: Pick<PlanAnswer, "order" | "testFirst" | "change">,
  pinned: string | undefined,
  at: string,
): PathRoute {
  const path = l.learningPath;
  if (!path) throw Error("The learning path has not started");
  const topics = routeRequestTopics(r, current, path.completed);
  const order = checkRouteOrder(plan.order, {
    topics,
    ...(pinned ? { pinned } : {}),
    ...(current.includes(ROUTE_LAST) ? { last: ROUTE_LAST } : {}),
  });
  const open = new Set(order);
  const route: PathRoute = {
    order: [...current.filter((k) => path.completed[k]), ...order],
    testFirst: plan.testFirst.filter((k) => open.has(k)),
    at,
    ...(plan.change ? { change: plan.change } : {}),
  };
  path.route = route;
  return route;
}
