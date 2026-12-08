import assert from "node:assert/strict";
import test from "node:test";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import { initialLearner } from "../src/learner";
import type { LearnerLedger } from "../src/learning-model";
import { pathTopicKeys } from "../src/learning-path";
import type { Roadmap } from "../src/model";
import { createPathPlanner, planPayload } from "../src/path-planner";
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
