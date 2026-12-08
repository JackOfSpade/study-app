/**
 * The route planner (docs/LEARNING_PATH.md §9): builds the `plan-path`
 * request from the learner's record, notes and classes, checks the answer with
 * the app's own rules, saves the route on the learner record and the learner
 * description in the classroom database. One plan runs at a time; requests
 * that arrive meanwhile run one more plan after it. Nothing here is evidence.
 */
import {
  PLAN_LIMITS,
  PLAN_POLICY,
  normalizePlanAnswer,
} from "../scripts/lib/path-plan.mjs";
import type { LearnerStyle, PlanAnswer } from "../scripts/lib/path-plan.mjs";
import { buildAttemptRecord } from "./attempt-record";
import type { bridgeRequest } from "./bridge-client";
import { focusOf } from "./career-profile";
import type { NoteRecord } from "./classroom-types";
import type { LearnerLedger, PathRoute } from "./learning-model";
import { pathObjectives, pathOverview, pathSteps } from "./learning-path";
import type { Roadmap } from "./model";
import { ROUTE_LAST, applyPlan, routeRequestTopics } from "./path-route";
import { roadmapTrack, type TrackId } from "./tracks";

export type PlanTrigger =
  "background" | "result" | "note" | "class" | "detour" | "retry";

export interface PlannerStore {
  background(): Promise<{ text: string } | undefined>;
  putBackground(text: string): Promise<unknown>;
  learnerStyle(): Promise<{ style: LearnerStyle } | undefined>;
  putLearnerStyle(style: LearnerStyle): Promise<unknown>;
  methodsTried(key: string): Promise<string[]>;
  /** Every detour a class taught, oldest first (docs/LEARNING_PATH.md §3). */
  detours?(): Promise<
    { from: string; to: string; skill: string; at: string }[]
  >;
}

export interface PlannerHost {
  request: typeof bridgeRequest;
  capabilities(): string[];
  store: PlannerStore;
  roadmap(): Roadmap;
  /** The live learner record; the route is written on it. */
  learner(): LearnerLedger | undefined;
  notes(): Record<string, NoteRecord>;
  /** The topic in progress (a test or class under way), which stays first. */
  pinned(): Promise<string | undefined>;
  /** Saves the learner record after the route changed. */
  save(): Promise<void>;
  onChange(): void;
  log(type: string, data?: unknown): void;
  now?(): string;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
const topicOfId = (id: string) => {
  const [track, rest = ""] = id.split(":");
  return `${track}:${rest.split(".")[0]}`;
};

/** What the planner is told about one topic's real results. */
function topicEvidence(
  r: Roadmap,
  l: LearnerLedger,
  key: string,
  status: { status: string; gap: boolean; reviewDue: boolean } | undefined,
  methods: string[],
  note: NoteRecord | undefined,
  testFirst: boolean,
  detoursInto: { from: string; skill: string }[],
  nameOf: (key: string) => string,
) {
  const step = pathSteps(r, focusOf(l), l.learningPath?.route).find(
    (s) => s.key === key,
  );
  const objectives = step ? pathObjectives(r, l, step) : [];
  let passed = 0,
    open = 0;
  for (const o of objectives)
    for (let d = 1; d <= Math.min(2, o.target); d++) {
      const state = l.cells[o.id]?.states[d - 1];
      if (state === "P") passed++;
      else if (state !== "—" && state !== undefined) open++;
    }
  const tests = l.attempts.filter(
    (a) =>
      a.status === "served" &&
      a.contract.objectiveIds.some((id) => topicOfId(id) === key),
  ).length;
  const record = buildAttemptRecord(r, l, key);
  const point = (p: {
    text: string;
    depth: number;
    seen: number;
    latestRationale?: string;
  }) => ({
    point: clip(p.text, 200),
    depth: p.depth,
    misses: p.seen,
    ...(p.latestRationale ? { lastResult: clip(p.latestRationale, 240) } : {}),
  });
  const profile = note?.state === "ready" ? note.profile : undefined;
  return {
    status: status?.status ?? "upcoming",
    cellsPassed: passed,
    cellsOpen: open,
    testsTaken: tests,
    ...(record
      ? {
          solid: record.solid.length,
          improving: record.improving.slice(0, 4).map(point),
          stuck: record.stuck.slice(0, 4).map(point),
          ...(record.lastFailureAt
            ? { lastFailureAt: record.lastFailureAt }
            : {}),
        }
      : {}),
    ...(status?.gap ? { recheckFailed: true } : {}),
    ...(status?.reviewDue ? { recheckDue: true } : {}),
    ...(methods.length ? { methodsTried: methods.slice(0, 8) } : {}),
    ...(profile
      ? {
          note: {
            level: profile.level,
            summary: profile.summary,
            gaps: profile.gaps,
            misconceptions: profile.misconceptions,
          },
        }
      : {}),
    ...(testFirst ? { testFirst: true } : {}),
    ...(detoursInto.length
      ? {
          detoursInto: {
            count: detoursInto.length,
            from: [...new Set(detoursInto.map((d) => nameOf(d.from)))].slice(
              0,
              6,
            ),
            skills: [...new Set(detoursInto.map((d) => d.skill))]
              .slice(-4)
              .map((skill) => clip(skill, 200)),
          },
        }
      : {}),
  };
}

/** The `plan-path` request for the learner's current state. */
export async function planPayload(
  host: Pick<PlannerHost, "roadmap" | "notes" | "store">,
  l: LearnerLedger,
  requestId: string,
  trigger: PlanTrigger,
  pinned: string | undefined,
  today: string,
) {
  const r = host.roadmap();
  const route = l.learningPath?.route;
  const steps = pathSteps(r, focusOf(l), route);
  const order = steps.filter((s) => s.kind === "topic").map((s) => s.key);
  const overview = pathOverview(r, l, today);
  const completed = l.learningPath?.completed ?? {};
  const notes = host.notes();
  const [background, previous, detours] = await Promise.all([
    host.store.background().catch(() => undefined),
    host.store.learnerStyle().catch(() => undefined),
    host.store.detours?.().catch(() => []) ?? Promise.resolve([]),
  ]);
  const nameOf = (key: string) => {
    const [track, topic] = key.split(":");
    return roadmapTrack(r, track as TrackId).topics[topic] ?? key;
  };
  const topics = await Promise.all(
    routeRequestTopics(r, order, completed).map(async (t) => {
      const [track] = t.key.split(":");
      const step = steps.find((s) => s.key === t.key);
      const methods = await host.store.methodsTried(t.key).catch(() => []);
      return {
        ...t,
        track,
        name: nameOf(t.key),
        objectives: (step ? pathObjectives(r, l, step) : []).map((o) => ({
          id: o.id,
          description: clip(o.scope, 200),
        })),
        evidence: topicEvidence(
          r,
          l,
          t.key,
          overview.steps.find((s) => s.key === t.key),
          methods,
          notes[t.key],
          route?.testFirst.includes(t.key) ?? false,
          detours.filter((d) => d.to === t.key),
          nameOf,
        ),
      };
    }),
  );
  return {
    requestId,
    planPolicy: PLAN_POLICY,
    trigger,
    today,
    ...(background ? { background: background.text } : {}),
    ...(previous ? { previousLearner: previous.style } : {}),
    topics,
    ...(pinned && !completed[pinned] ? { pinned } : {}),
    ...(order.includes(ROUTE_LAST) && !completed[ROUTE_LAST]
      ? { last: ROUTE_LAST }
      : {}),
  };
}

/** Adapts a plan to a record that moved on while it was written: topics
 * finished meanwhile are dropped, and the topic now in progress goes first. */
function freshen(
  plan: PlanAnswer,
  completed: Record<string, string>,
  pinned: string | undefined,
): PlanAnswer {
  let order = plan.order.filter((k) => !completed[k]);
  if (pinned && order.includes(pinned))
    order = [pinned, ...order.filter((k) => k !== pinned)];
  return { ...plan, order };
}

export function createPathPlanner(host: PlannerHost) {
  const now = host.now ?? (() => new Date().toISOString());
  let running: Promise<boolean> | undefined;
  let queued: PlanTrigger | undefined;
  let counter = 0;
  let style: LearnerStyle | undefined;
  let status: "idle" | "planning" | "failed" = "idle";

  const canPlan = () => host.capabilities().includes("plan-path");

  async function planOnce(trigger: PlanTrigger): Promise<boolean> {
    const l = host.learner();
    if (!l?.learningPath || !canPlan()) return false;
    const requestId = `plan-path-${Date.now().toString(36)}-${++counter}`;
    status = "planning";
    host.onChange();
    try {
      const pinned = await host.pinned();
      const payload = await planPayload(
        host,
        l,
        requestId,
        trigger,
        pinned,
        now().slice(0, 10),
      );
      const reply = await host.request("plan-path", payload);
      const plan = normalizePlanAnswer(reply, payload);
      // The record may have moved on while the plan was written.
      const live = host.learner();
      if (!live?.learningPath) {
        // The path was withdrawn meanwhile: nothing to plan, nothing failed.
        status = "idle";
        return false;
      }
      const r = host.roadmap();
      const current = pathSteps(r, focusOf(live), live.learningPath.route)
        .filter((s) => s.kind === "topic")
        .map((s) => s.key);
      const pinnedNow = await host.pinned();
      applyPlan(
        r,
        live,
        current,
        freshen(plan, live.learningPath.completed, pinnedNow),
        pinnedNow,
        now(),
      );
      style = plan.learner;
      await host.store
        .putLearnerStyle(plan.learner)
        .catch((error: unknown) =>
          host.log("plan-path-style-failed", String(error)),
        );
      await host.save();
      host.log("plan-path", {
        trigger,
        change: plan.change,
        rationale: plan.rationale,
        testFirst: plan.testFirst,
      });
      status = "idle";
      return true;
    } catch (error) {
      host.log("plan-path-failed", String(error));
      status = "failed";
      return false;
    } finally {
      host.onChange();
    }
  }

  function run(trigger: PlanTrigger): Promise<boolean> {
    if (running) {
      queued = trigger;
      return running;
    }
    running = planOnce(trigger).finally(() => {
      running = undefined;
      const next = queued;
      queued = undefined;
      if (next) void run(next);
    });
    return running;
  }

  return {
    async load() {
      style = (await host.store.learnerStyle().catch(() => undefined))?.style;
    },
    canPlan,
    /** "planning" while a plan runs, "failed" after the latest one failed. */
    status: () => status,
    /** The route on the learner record, if there is one. */
    route: (): PathRoute | undefined => host.learner()?.learningPath?.route,
    /** How the learner learns, as last planned. */
    learnerStyle: () => style,
    async background() {
      return (await host.store.background().catch(() => undefined))?.text;
    },
    /** Saves the background note and plans the first route from it. Resolves
     * true when a route was saved. */
    async submitBackground(text: string): Promise<boolean> {
      const clean = text.trim().slice(0, PLAN_LIMITS.background);
      if (!clean) return false;
      await host.store.putBackground(clean);
      return run("background");
    },
    /** Plans again; coalesced with any plan already running. */
    request(trigger: PlanTrigger): Promise<boolean> {
      return run(trigger);
    },
  };
}

export type PathPlanner = ReturnType<typeof createPathPlanner>;
