import assert from "node:assert/strict";
import test from "node:test";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import { replayRecord } from "../src/classroom";
import type { DeckRecord } from "../src/classroom-types";
import { initialLearner } from "../src/learner";
import type { LearnerLedger } from "../src/learning-model";
import { pathTopicKeys } from "../src/learning-path";
import type { Roadmap } from "../src/model";
import {
  createClassPlanGate,
  createPathPlanner,
  pendingAttemptTopic,
  planPayload,
} from "../src/path-planner";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-12-04T10:00:00Z";

async function harness(reply: (payload: any) => unknown) {
  const r: Roadmap = await parseRoadmapDocument(tsRoadmapText());
  const l: LearnerLedger = initialLearner(r);
  l.reviews = {};
  l.learningPath = { startedAt: at, completed: {} };
  const rows: { background?: string; style?: LearnerStyle } = {};
  const calls: any[] = [];
  const logs: string[] = [];
  let saves = 0,
    pinned: string | undefined,
    release: () => void = () => {};
  // The first request waits until the test releases it; later ones answer at once.
  const gate = new Promise<void>((done) => (release = done));
  const store = {
    background: async () =>
      rows.background ? { text: rows.background } : undefined,
    putBackground: async (text: string) => {
      rows.background = text;
    },
    learnerStyle: async () => (rows.style ? { style: rows.style } : undefined),
    putLearnerStyle: async (style: LearnerStyle) => {
      rows.style = style;
    },
    methodsTried: async (key: string) =>
      key === "PY:T02" ? ["worked-example"] : [],
    detours: async () => [
      { from: "PY:T05", to: "PY:T02", skill: "indexing a list", at },
      { from: "PY:T06", to: "PY:T02", skill: "slicing a list", at },
      { from: "PY:T06", to: "PY:T02", skill: "indexing a list", at },
    ],
  };
  const planner = createPathPlanner({
    request: (async (operation: string, payload: any) => {
      calls.push({ operation, payload });
      if (calls.length === 1) await gate;
      return reply(payload);
    }) as any,
    capabilities: () => ["plan-path"],
    store,
    roadmap: () => r,
    learner: () => l,
    notes: () => ({}),
    pinned: async () => pinned,
    save: async () => {
      saves++;
    },
    onChange: () => {},
    log: (type) => logs.push(type),
    now: () => at,
  });
  return {
    r,
    l,
    rows,
    calls,
    logs,
    planner,
    store,
    saves: () => saves,
    pin: (key: string | undefined) => (pinned = key),
    release: () => release(),
  };
}

const keep = (payload: any) => ({
  requestId: payload.requestId,
  order: payload.topics.filter((t: any) => !t.done).map((t: any) => t.key),
  testFirst: ["PY:T01"],
  learner: {
    summary: "Writes Python at work.",
    works: ["worked examples"],
    struggles: [],
  },
  change: "Python basics get a quick test first.",
  rationale: "Background says Python is familiar.",
});

test("the request carries the background, the topics with their needs and evidence, and the last topic", async () => {
  const h = await harness(keep);
  h.rows.background = "Two years of Python.";
  h.l.learningPath!.completed["PY:T01"] = at;
  const payload = await planPayload(
    { roadmap: () => h.r, notes: () => ({}), store: h.store },
    h.l,
    "plan-x",
    "background",
    "PY:T02",
    "2026-12-04",
  );
  assert.equal(payload.background, "Two years of Python.");
  assert.equal(payload.pinned, "PY:T02");
  assert.equal(payload.last, "PY:T16");
  assert.ok(payload.planPolicy.length > 500);
  const keys = payload.topics.map((t) => t.key);
  assert.deepEqual(keys, pathTopicKeys(h.r, undefined));
  const t01 = payload.topics.find((t) => t.key === "PY:T01")!;
  assert.equal(t01.done, true);
  const t02 = payload.topics.find((t) => t.key === "PY:T02")!;
  assert.deepEqual(t02.needs, ["PY:T01"]);
  assert.ok(t02.name.length > 0);
  assert.ok(t02.objectives.length > 0);
  assert.deepEqual(t02.evidence.methodsTried, ["worked-example"]);
  assert.equal(t02.evidence.testsTaken, 0);
  assert.equal(t02.evidence.detoursInto?.count, 3);
  assert.equal(t02.evidence.detoursInto?.from.length, 2);
  assert.deepEqual(t02.evidence.detoursInto?.skills, [
    "indexing a list",
    "slicing a list",
  ]);
  const t03 = payload.topics.find((t) => t.key === "PY:T03")!;
  assert.equal(t03.evidence.detoursInto, undefined);
  assert.ok(payload.planPolicy.includes("evidence.detoursInto"));
});

test("the request carries the check results of the classes finished most recently", async () => {
  const h = await harness(keep);
  const deck = (title: string) => ({
    title,
    slides: [
      { id: "s1" },
      { id: "s2", check: { prompt: "What does a[0] return?" } },
      { id: "s3", check: { prompt: "What does a[-1] return?" } },
    ],
  });
  const decks: Record<string, unknown> = {
    "PY:T02": {
      state: "ready",
      deck: deck("Lists"),
      checks: { s2: "right" },
      finishedAt: "2026-12-03T10:00:00Z",
    },
    "PY:T03": {
      state: "ready",
      deck: deck("Dicts"),
      checks: { s2: "not-yet", s3: "partly" },
      finishedAt: "2026-12-04T09:00:00Z",
    },
    // A class still under way says nothing yet.
    "PY:T04": { state: "ready", deck: deck("Sets"), checks: { s2: "right" } },
  };
  const request = (store: object) =>
    planPayload(
      { roadmap: () => h.r, notes: () => ({}), store: store as any },
      h.l,
      "plan-x",
      "class",
      undefined,
      "2026-12-04",
    );
  const payload = await request({
    ...h.store,
    deck: async (key: string) => decks[key],
  });
  assert.deepEqual(payload.recentClasses, [
    {
      key: "PY:T03",
      name: payload.topics.find((t) => t.key === "PY:T03")!.name,
      title: "Dicts",
      finishedAt: "2026-12-04T09:00:00Z",
      checks: [
        { prompt: "What does a[0] return?", verdict: "not-yet" },
        { prompt: "What does a[-1] return?", verdict: "partly" },
      ],
    },
    {
      key: "PY:T02",
      name: payload.topics.find((t) => t.key === "PY:T02")!.name,
      title: "Lists",
      finishedAt: "2026-12-03T10:00:00Z",
      checks: [
        { prompt: "What does a[0] return?", verdict: "right" },
        { prompt: "What does a[-1] return?", verdict: "skipped" },
      ],
    },
  ]);
  // No finished class, a store without classes, or a failed read: no field.
  assert.equal("recentClasses" in (await request(h.store)), false);
  const failing = await request({
    ...h.store,
    deck: async () => {
      throw Error("read failed");
    },
  });
  assert.equal("recentClasses" in failing, false);
});

test("a finished class being replayed is left out of the request until the replay ends", async () => {
  const h = await harness(keep);
  const finished = {
    key: "PY:T02",
    title: "Lists",
    createdAt: "2026-12-03T09:00:00Z",
    state: "ready" as const,
    slide: 2,
    deck: {
      title: "Lists",
      slides: [
        { id: "s1" },
        { id: "s2", check: { prompt: "What does a[0] return?" } },
        { id: "s3", check: { prompt: "What does a[-1] return?" } },
      ],
    },
    checks: { s2: "right", s3: "right" },
    finishedAt: "2026-12-03T10:00:00Z",
  } as unknown as DeckRecord;
  const classes = async (record: DeckRecord) =>
    (
      await planPayload(
        {
          roadmap: () => h.r,
          notes: () => ({}),
          store: {
            ...h.store,
            deck: async (key: string) =>
              key === "PY:T02" ? record : undefined,
          } as any,
        },
        h.l,
        "plan-x",
        "class",
        undefined,
        "2026-12-04",
      )
    ).recentClasses;
  assert.deepEqual(
    (await classes(finished))?.[0].checks.map((c) => c.verdict),
    ["right", "right"],
  );
  // "Replay the class" / "Start over": passed checks are not sent as skipped.
  const replay = replayRecord(finished);
  assert.equal(replay.finishedAt, finished.finishedAt);
  assert.equal(await classes(replay), undefined);
  // Left part-way through the replay.
  assert.equal(
    await classes({ ...replay, slide: 1, checks: { s2: "not-yet" } }),
    undefined,
  );
  // Played to its end again: the replay's own verdicts count.
  assert.deepEqual(
    (
      await classes({
        ...replay,
        slide: 2,
        checks: { s2: "not-yet", s3: "right" },
        finishedAt: "2026-12-04T08:00:00Z",
      })
    )?.[0].checks.map((c) => c.verdict),
    ["not-yet", "right"],
  );
});

test("an unfinished question pins its topic unless the topic is already completed", async () => {
  const h = await harness(keep);
  const attempt = (id: string, status: string) =>
    ({ status, contract: { objectiveIds: [id] } }) as any;
  assert.equal(pendingAttemptTopic(h.l), undefined);
  h.l.attempts.push(attempt("PY:T01.1", "served"));
  assert.equal(pendingAttemptTopic(h.l), undefined);
  // A recheck of a finished topic is open: it is not on the route, so it
  // pins nothing and the current topic's class still can.
  h.l.learningPath!.completed["PY:T01"] = at;
  h.l.attempts.push(attempt("PY:T01.2", "in-progress"));
  assert.equal(pendingAttemptTopic(h.l), undefined);
  h.l.attempts.push(attempt("PY:T02.1", "in-progress"));
  assert.equal(pendingAttemptTopic(h.l), "PY:T02");
});

test("a finished class asks for the class plan only when its profile update lands nothing", async () => {
  const profiles: Record<string, string> = { "PY:T02": "p1" };
  let plans = 0;
  let outcome: "lands" | "nothing" | "fails" = "lands";
  let settle: () => void = () => {};
  const gate = createClassPlanGate({
    afterClass: async (key: string) => {
      await new Promise<void>((done) => (settle = done));
      if (outcome === "fails") throw Error("reading failed");
      if (outcome === "lands") profiles[key] = `${profiles[key]}+`;
    },
    profileAt: (key) => profiles[key],
    plan: () => plans++,
  });
  const finish = async (how: typeof outcome) => {
    outcome = how;
    const update = gate.afterClass("PY:T02").catch(() => {});
    // The class reports itself finished while the update is still running.
    gate.finished("PY:T02");
    const during = plans;
    settle();
    await update;
    return during;
  };
  // The new profile asks for its own "note" plan: no "class" plan at all.
  assert.equal(await finish("lands"), 0);
  assert.equal(plans, 0);
  // Nothing landed (no profile to update, or superseded): one "class" plan,
  // and only once the update has settled.
  assert.equal(await finish("nothing"), 0);
  assert.equal(plans, 1);
  assert.equal(await finish("fails"), 1);
  assert.equal(plans, 2);
  // A class that finishes with no update under way plans at once.
  gate.finished("PY:T03");
  assert.equal(plans, 3);
});

test("a background note plans the first route, saves it and keeps the learner description", async () => {
  const h = await harness(keep);
  const done = h.planner.submitBackground("  I write Python at work.  ");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(h.planner.status(), "planning");
  h.release();
  assert.equal(await done, true);
  assert.equal(h.rows.background, "I write Python at work.");
  assert.deepEqual(h.l.learningPath!.route!.testFirst, ["PY:T01"]);
  assert.equal(
    h.l.learningPath!.route!.change,
    "Python basics get a quick test first.",
  );
  assert.equal(h.planner.learnerStyle()?.summary, "Writes Python at work.");
  assert.equal(h.rows.style?.works[0], "worked examples");
  assert.equal(h.saves(), 1);
  assert.equal(h.planner.status(), "idle");
  assert.equal(h.calls[0].payload.trigger, "background");
});

test("requests that arrive while a plan runs are coalesced into one more plan", async () => {
  const h = await harness(keep);
  const first = h.planner.request("result");
  void h.planner.request("note");
  void h.planner.request("class");
  await new Promise((resolve) => setTimeout(resolve, 0));
  h.release();
  await first;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].payload.trigger, "class");
});

test("a broken route is refused and the previous route stays", async () => {
  const h = await harness((payload) => ({
    ...keep(payload),
    order: keep(payload).order.reverse(),
  }));
  const running = h.planner.request("result");
  h.release();
  assert.equal(await running, false);
  assert.equal(h.l.learningPath!.route, undefined);
  assert.equal(h.planner.status(), "failed");
  assert.ok(h.logs.includes("plan-path-failed"));
  assert.equal(h.saves(), 0);
});

test("a plan written while the learner moved on drops finished topics and keeps the topic in progress first", async () => {
  const h = await harness(keep);
  const running = h.planner.request("result");
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Meanwhile PY:T01 was finished and PY:T02 was started.
  h.l.learningPath!.completed["PY:T01"] = at;
  h.pin("PY:T02");
  h.release();
  assert.equal(await running, true);
  const route = h.l.learningPath!.route!;
  assert.equal(route.order[0], "PY:T01");
  assert.equal(route.order[1], "PY:T02");
  assert.deepEqual(route.testFirst, []);
});

test("a plan whose learning path was withdrawn meanwhile leaves the planner idle", async () => {
  let withdraw = () => {};
  const h = await harness((payload) => {
    withdraw();
    return keep(payload);
  });
  withdraw = () => delete h.l.learningPath;
  const running = h.planner.request("result");
  h.release();
  assert.equal(await running, false);
  assert.equal(h.planner.status(), "idle");
  assert.equal(h.saves(), 0);
});

const lectureRow = (
  key: string,
  state: string,
  finishedAt: string | undefined,
  lastPart: boolean | undefined,
  verdicts: Record<string, string>,
) => ({
  key,
  state,
  ...(finishedAt ? { finishedAt } : {}),
  plan: {
    v: 1,
    title: `${key} class`,
    ...(lastPart === undefined ? {} : { lastPart }),
    points: [],
    exhibits: [],
    checks: [
      { id: "c1", prompt: `${key}: first check` },
      { id: "c2", prompt: `${key}: second check` },
    ],
  },
  checks: Object.fromEntries(
    Object.entries(verdicts).map(([id, verdict]) => [id, { verdict, at: 1 }]),
  ),
});

test("a topic's lectures are one recent class: the newest finished lecture, how many were taken, and whether the last is done", async () => {
  const h = await harness(keep);
  const rows: Record<string, unknown[]> = {
    // Lecture 1 finished, lecture 2 due: the topic is not taught yet.
    "PY:T02": [
      lectureRow("PY:T02", "finished", "2026-12-03T10:00:00Z", false, {
        c1: "wrong",
      }),
    ],
    // Lectures 1 and 2 finished, lecture 2 the last; rows in any order, a row
    // of another topic ignored.
    "PY:T03": [
      lectureRow("PY:T03#L2", "finished", "2026-12-04T09:00:00Z", true, {
        c1: "right",
        c2: "partly",
      }),
      lectureRow("PY:T03", "finished", "2026-12-03T09:00:00Z", false, {
        c1: "wrong",
      }),
      lectureRow("PY:T04", "finished", "2026-12-04T11:00:00Z", undefined, {}),
    ],
    // Lecture 2 being prepared after lecture 1: lecture 1 is still the newest
    // finished one, and the last lecture is not done.
    "PY:T04": [
      lectureRow("PY:T04", "finished", "2026-12-02T09:00:00Z", false, {
        c2: "right",
      }),
      lectureRow("PY:T04#L2", "preparing", undefined, undefined, {}),
    ],
    // One lecture, the topic's only one (a class stored before lectures):
    // the entry reads exactly as before.
    "PY:T05": [
      lectureRow("PY:T05", "finished", "2026-12-01T09:00:00Z", undefined, {
        c1: "right",
      }),
    ],
  };
  const payload = await planPayload(
    {
      roadmap: () => h.r,
      notes: () => ({}),
      store: {
        ...h.store,
        liveLectures: async (key: string) => rows[key] ?? [],
        // Never read when the store lists lectures.
        loadLiveClass: async () => {
          throw Error("not read");
        },
      } as any,
    },
    h.l,
    "plan-x",
    "class",
    undefined,
    "2026-12-04",
  );
  const name = (key: string) => payload.topics.find((t) => t.key === key)!.name;
  assert.deepEqual(payload.recentClasses, [
    {
      key: "PY:T03",
      name: name("PY:T03"),
      title: "PY:T03#L2 class",
      finishedAt: "2026-12-04T09:00:00Z",
      checks: [
        { prompt: "PY:T03#L2: first check", verdict: "right" },
        { prompt: "PY:T03#L2: second check", verdict: "partly" },
      ],
      lecturesTaken: 2,
      lastLectureDone: true,
    },
    {
      key: "PY:T02",
      name: name("PY:T02"),
      title: "PY:T02 class",
      finishedAt: "2026-12-03T10:00:00Z",
      checks: [
        { prompt: "PY:T02: first check", verdict: "not-yet" },
        { prompt: "PY:T02: second check", verdict: "skipped" },
      ],
      lecturesTaken: 1,
      lastLectureDone: false,
    },
    {
      key: "PY:T04",
      name: name("PY:T04"),
      title: "PY:T04 class",
      finishedAt: "2026-12-02T09:00:00Z",
      checks: [
        { prompt: "PY:T04: first check", verdict: "skipped" },
        { prompt: "PY:T04: second check", verdict: "right" },
      ],
      lecturesTaken: 1,
      lastLectureDone: false,
    },
    {
      key: "PY:T05",
      name: name("PY:T05"),
      title: "PY:T05 class",
      finishedAt: "2026-12-01T09:00:00Z",
      checks: [
        { prompt: "PY:T05: first check", verdict: "right" },
        { prompt: "PY:T05: second check", verdict: "skipped" },
      ],
    },
  ]);
  // A store with only loadLiveClass reads it as lecture 1: one that says more
  // follows is a topic not taught yet.
  const single = await planPayload(
    {
      roadmap: () => h.r,
      notes: () => ({}),
      store: {
        ...h.store,
        loadLiveClass: async (key: string) =>
          key === "PY:T02" ? (rows["PY:T02"][0] as object) : undefined,
      } as any,
    },
    h.l,
    "plan-x",
    "class",
    undefined,
    "2026-12-04",
  );
  assert.equal(single.recentClasses?.length, 1);
  assert.equal(single.recentClasses?.[0].lecturesTaken, 1);
  assert.equal(single.recentClasses?.[0].lastLectureDone, false);
  // A failed lecture read is no class.
  const failing = await planPayload(
    {
      roadmap: () => h.r,
      notes: () => ({}),
      store: {
        ...h.store,
        liveLectures: async () => {
          throw Error("read failed");
        },
      } as any,
    },
    h.l,
    "plan-x",
    "class",
    undefined,
    "2026-12-04",
  );
  assert.equal("recentClasses" in failing, false);
});

test("a lecture with more to follow updates the profile but never plans the route", async () => {
  const profiles: Record<string, string> = { "PY:T02": "p1" };
  let plans = 0;
  let land = true;
  let quietDuring: boolean | undefined;
  let settle: () => void = () => {};
  const gate = createClassPlanGate({
    afterClass: async (key: string, _last: boolean) => {
      await new Promise<void>((done) => (settle = done));
      // The profile lands while the update runs: main.ts's note re-plan
      // asks the gate whether to skip it.
      quietDuring = gate.quiet(key);
      if (land) profiles[key] = `${profiles[key]}+`;
    },
    profileAt: (key) => profiles[key],
    plan: () => plans++,
    lastLecture: (_key, last) => last,
  });
  const finish = async (last: boolean, lands: boolean) => {
    land = lands;
    const update = gate.afterClass("PY:T02", last);
    gate.finished("PY:T02", last);
    settle();
    await update;
  };
  // A lecture with more to follow: the update runs, quietly, and nothing plans
  // whether or not a profile landed.
  await finish(false, true);
  assert.equal(quietDuring, true);
  assert.equal(plans, 0);
  await finish(false, false);
  assert.equal(plans, 0);
  assert.equal(gate.quiet("PY:T02"), false);
  gate.finished("PY:T03", false);
  assert.equal(plans, 0);
  // The last lecture behaves as any class: a landed profile plans through the
  // note, nothing landed plans the class, and the update is not quiet.
  await finish(true, true);
  assert.equal(quietDuring, false);
  assert.equal(plans, 0);
  await finish(true, false);
  assert.equal(plans, 1);
  gate.finished("PY:T03");
  assert.equal(plans, 2);
});
