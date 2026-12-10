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
import type { CheckVerdict, DeckRecord, NoteRecord } from "./classroom-types";
import { contractTopicKey } from "./learning-flow";
import { isLastLecture, lectureOfKey } from "./live-series";
import { usableLiveClass, type LiveClassRecord } from "./live-types";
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
  /** Every stored lecture of a topic's live class (src/live-series.ts:
   * lecture 1 under the topic key, lecture n under `topic#Ln`), in any order.
   * Read instead of `loadLiveClass` when given. */
  liveLectures?(topicKey: string): Promise<readonly PlannerLecture[]>;
  /** A topic's live class (docs/LIVE_TUTOR_PLAN.md), if it has one: read as
   * its lecture 1 when the store has no `liveLectures`. */
  loadLiveClass?(
    key: string,
  ): Promise<
    | Pick<LiveClassRecord, "plan" | "checks" | "finishedAt" | "state">
    | undefined
  >;
  /** A topic's saved class with its check verdicts, if it has one. */
  deck?(
    key: string,
  ): Promise<
    | Pick<DeckRecord, "deck" | "checks" | "finishedAt" | "state" | "slide">
    | undefined
  >;
}

/** One stored lecture, as far as the planner reads it. */
export interface PlannerLecture extends Pick<
  LiveClassRecord,
  "key" | "plan" | "checks" | "finishedAt" | "state"
> {
  replaces?: PlannerLecture;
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

/** How many finished classes a plan is told about, newest first. */
const RECENT_CLASSES = 5;
const CLASS_CHECKS = 6;

/** One entry of `payload.recentClasses`. `lecturesTaken` and
 * `lastLectureDone` are present only for a live class taught in more than one
 * lecture, or whose last lecture is still to come; a class taught in one
 * lecture reads exactly as it did before lectures existed. */
export interface RecentClass {
  key: string;
  name: string;
  title: string;
  finishedAt: string;
  checks: { prompt: string; verdict: CheckVerdict }[];
  /** How many of the topic's lectures were finished. */
  lecturesTaken?: number;
  /** The topic's last lecture is finished: the topic has been taught. */
  lastLectureDone?: boolean;
}

/** What the planner is told about a topic's live class: its newest finished
 * lecture (title, time, checks), how many lectures were finished and whether
 * the last one was. Rows of other topics are ignored; a row being prepared as
 * a replacement counts as the class it replaces. */
function liveEntry(key: string, rows: readonly PlannerLecture[]) {
  const lectures = rows
    .map((row) => ({
      n: lectureOfKey(row.key).n,
      topic: lectureOfKey(row.key).topicKey,
      row: usableLiveClass(row)!,
    }))
    .filter((l) => l.topic === key)
    .sort((a, z) => a.n - z.n);
  const finished = lectures.filter(
    (l) => l.row.plan && l.row.finishedAt && l.row.state === "finished",
  );
  const latest = finished[finished.length - 1];
  if (!latest?.row.plan || !latest.row.finishedAt) return undefined;
  const newest = lectures[lectures.length - 1];
  const lastLectureDone = newest === latest && isLastLecture(latest.row.plan);
  // Its plan's checks, each with the tutor's verdict ("wrong" is the path's
  // "not-yet"; a check never asked or never answered is skipped).
  const checks: { prompt: string; verdict: CheckVerdict }[] = [];
  for (const check of latest.row.plan.checks as {
    id: string;
    prompt?: unknown;
  }[]) {
    if (typeof check.prompt !== "string") continue;
    const verdict = latest.row.checks[check.id]?.verdict ?? "skipped";
    checks.push({
      prompt: clip(check.prompt, 200),
      verdict: verdict === "wrong" ? "not-yet" : verdict,
    });
  }
  return {
    title: latest.row.plan.title,
    finishedAt: latest.row.finishedAt,
    checks,
    ...(finished.length > 1 || !lastLectureDone
      ? { lecturesTaken: finished.length, lastLectureDone }
      : {}),
  };
}

/** `payload.recentClasses`: the check results of the classes finished most
 * recently, read from the saved classes, one entry per topic. A class that
 * was not finished, or that was written again since, says nothing yet.
 * Neither does a finished class being played again: a replay keeps
 * `finishedAt` while its verdicts are cleared and its place goes back to the
 * start (`replayRecord` in classroom.ts), and a missing verdict there is not
 * a skipped check. A class played to its end is saved on its last slide. A
 * live class taught in lectures is one entry: its newest finished lecture's
 * checks, with `lecturesTaken` and `lastLectureDone` (see `RecentClass`). */
export async function recentClasses(
  store: PlannerStore,
  keys: string[],
  nameOf: (key: string) => string,
): Promise<RecentClass[]> {
  if (!store.deck && !store.loadLiveClass && !store.liveLectures) return [];
  const lecturesOf = async (
    key: string,
  ): Promise<readonly PlannerLecture[]> => {
    if (store.liveLectures) return store.liveLectures(key);
    const live = await store.loadLiveClass?.(key);
    return live ? [{ ...live, key }] : [];
  };
  const records = await Promise.all(
    keys.map(async (key) => ({
      key,
      record: await store.deck?.(key).catch(() => undefined),
      live: await lecturesOf(key).catch(() => []),
    })),
  );
  return records
    .flatMap(({ key, record, live }) => {
      const found: {
        title: string;
        finishedAt: string;
        checks: { prompt: string; verdict: CheckVerdict }[];
        lecturesTaken?: number;
        lastLectureDone?: boolean;
      }[] = [];
      if (
        record?.deck &&
        record.finishedAt &&
        record.state === "ready" &&
        !(record.slide < record.deck.slides.length - 1)
      ) {
        const checks: { prompt: string; verdict: CheckVerdict }[] = [];
        for (const slide of record.deck.slides)
          if (slide.check)
            checks.push({
              prompt: clip(slide.check.prompt, 200),
              verdict: record.checks[slide.id] ?? "skipped",
            });
        found.push({
          title: record.deck.title,
          finishedAt: record.finishedAt,
          checks,
        });
      }
      // A finished live class says the same things.
      const lectures = liveEntry(key, live);
      if (lectures) found.push(lectures);
      // One entry per topic: the class taken last.
      const last = found.sort((a, b) =>
        a.finishedAt < b.finishedAt ? 1 : -1,
      )[0];
      if (!last) return [];
      return [
        {
          key,
          name: nameOf(key),
          title: clip(last.title, 120),
          finishedAt: last.finishedAt,
          checks: last.checks.slice(0, CLASS_CHECKS),
          ...(last.lecturesTaken !== undefined
            ? {
                lecturesTaken: last.lecturesTaken,
                lastLectureDone: !!last.lastLectureDone,
              }
            : {}),
        },
      ];
    })
    .sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1))
    .slice(0, RECENT_CLASSES);
}

/** The topic of the unfinished question, when a route can keep it first. A
 * recheck or milestone question is on a topic already completed, which is
 * never on the route: it pins nothing, so the current topic's own class still
 * can. */
export function pendingAttemptTopic(l: LearnerLedger): string | undefined {
  const completed = l.learningPath?.completed ?? {};
  for (const a of l.attempts) {
    if (a.status !== "in-progress") continue;
    const key = contractTopicKey(a.contract);
    if (!completed[key]) return key;
  }
  return undefined;
}

/**
 * Decides which plan follows a finished class. The class's only new signal
 * for the planner is the profile the intake rewrites from how the class went,
 * and a new profile already asks for a "note" plan; a "class" plan beside it
 * would be a second, earlier call that cannot know how the class went. So the
 * "class" plan runs only when that update lands no new profile (no note or
 * profile to update, no reading capability, a failed or superseded request),
 * or when a class finishes with no update under way at all.
 *
 * A live class taught in lectures re-plans the route only after the topic's
 * last lecture: the profile is still updated after every lecture, but a
 * lecture with more to follow asks for no plan, and while its update runs
 * `quiet(key)` is true so that the "note" plan a new profile would ask for is
 * skipped too (main.ts's `replanAfterNote` checks it). The second-detour
 * re-plan (main.ts `replanAfterDetours`) is not this gate's and still runs.
 */
export function createClassPlanGate<T, A extends unknown[]>(host: {
  /** The intake's after-class update. */
  afterClass(key: string, ...rest: A): Promise<T>;
  /** When the topic's profile was last written. */
  profileAt(key: string): string | undefined;
  /** Asks for the "class" plan. */
  plan(): void;
  /** False when the class whose update this is was a lecture with more
   * lectures of its topic to follow (main.ts: the `ClassResult`'s
   * `lastPart`). Left out, every class is its topic's last. */
  lastLecture?(key: string, ...rest: A): boolean;
}) {
  const updating = new Map<string, number>();
  const quiet = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string, by: 1 | -1) => {
    const left = (map.get(key) ?? 0) + by;
    if (left > 0) map.set(key, left);
    else map.delete(key);
  };
  return {
    async afterClass(key: string, ...rest: A): Promise<T> {
      const before = host.profileAt(key);
      const last = host.lastLecture?.(key, ...rest) !== false;
      bump(updating, key, 1);
      if (!last) bump(quiet, key, 1);
      try {
        return await host.afterClass(key, ...rest);
      } finally {
        bump(updating, key, -1);
        if (!last) bump(quiet, key, -1);
        if (last && host.profileAt(key) === before) host.plan();
      }
    },
    /** The class on this topic finished; `lastLecture` false for a lecture
     * with more of its topic to follow, which plans nothing. */
    finished(key: string, lastLecture = true) {
      if (lastLecture && !updating.has(key)) host.plan();
    },
    /** True while the update after a lecture with more to follow runs: a
     * profile it writes must not re-plan the route. */
    quiet(key: string) {
      return quiet.has(key);
    },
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
  const classes = await recentClasses(
    host.store,
    topics.map((t) => t.key),
    nameOf,
  );
  return {
    requestId,
    planPolicy: PLAN_POLICY,
    trigger,
    today,
    ...(background ? { background: background.text } : {}),
    ...(previous ? { previousLearner: previous.style } : {}),
    ...(classes.length ? { recentClasses: classes } : {}),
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
      // The one diagnostics entry that holds prose: the rationale is written
      // for the logs and kept nowhere else. A bug report made without the
      // question text and conversation carries only its length
      // (docs/RUN_LOGGING.md).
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
