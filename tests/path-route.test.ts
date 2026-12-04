import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import type { LearnerLedger } from "../src/learning-model";
import {
  PATH_ORDER,
  currentPathStep,
  pathSteps,
  pathTopicKeys,
} from "../src/learning-path";
import type { Roadmap } from "../src/model";
import {
  ROUTE_LAST,
  applyPlan,
  routeNeeds,
  routeRequestTopics,
  withMilestones,
} from "../src/path-route";
import { checkRouteOrder } from "../scripts/lib/path-plan.mjs";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-12-04T10:00:00Z";
const load = async (): Promise<Roadmap> =>
  parseRoadmapDocument(tsRoadmapText());
const pathLedger = (r: Roadmap) => {
  const l: LearnerLedger = initialLearner(r);
  l.reviews = {};
  l.learningPath = { startedAt: at, completed: {} };
  return l;
};
const topicsOf = (keys: string[]) => keys.filter((k) => !/^M\d$/.test(k));

test("the starting order of §5 keeps every hard prerequisite, for both focuses", async () => {
  const r = await load();
  for (const focus of ["full", "product-feature-owner"] as const) {
    const keys = pathTopicKeys(r, focus);
    const topics = routeRequestTopics(r, keys, {});
    assert.deepEqual(checkRouteOrder(keys, { topics, last: ROUTE_LAST }), keys);
    assert.equal(keys.at(-1), ROUTE_LAST);
  }
});

test("the hard prerequisites name the Python chain, the TS chain and the PE gates", async () => {
  const r = await load();
  const needs = routeNeeds(r, pathTopicKeys(r, "full"));
  assert.ok(needs["PY:T10"].includes("PY:T09"));
  assert.ok(needs["PY:T14"].includes("PY:T13"));
  assert.ok(needs["PY:T05"].includes("PY:T01"));
  assert.deepEqual(needs["TS:T05"], ["TS:T04"]);
  assert.ok(needs["PE:T05"].includes("TS:T10"));
  assert.ok(needs["PE:X07"].includes("PE:T05"));
  assert.equal(needs["PY:T01"], undefined);
  assert.equal(needs["TS:T01"], undefined);
});

test("milestones placed by count reproduce the starting order exactly", async () => {
  const r = await load();
  for (const focus of ["full", "product-feature-owner"] as const) {
    const fixed = pathSteps(r, focus).map((s) => s.key);
    const keys = pathTopicKeys(r, focus);
    assert.deepEqual(withMilestones(keys), fixed);
    const routed = pathSteps(r, focus, { order: keys, testFirst: [], at });
    assert.deepEqual(
      routed.map((s) => s.key),
      fixed,
    );
  }
  assert.equal(PATH_ORDER.at(-1), "M6");
});

test("a checked plan becomes the route: finished topics stay in front and milestones follow the new order", async () => {
  const r = await load();
  const l = pathLedger(r);
  const keys = pathTopicKeys(r, "full");
  l.learningPath!.completed["PY:T01"] = at;
  // Move every TypeScript topic before PE and the rest of Python where allowed.
  const open = keys.filter((k) => k !== "PY:T01");
  const ts = open.filter((k) => k.startsWith("TS:"));
  const order = [...ts, ...open.filter((k) => !k.startsWith("TS:"))];
  const route = applyPlan(
    r,
    l,
    keys,
    { order, testFirst: ["TS:T01", "PY:T01"], change: "TypeScript first." },
    undefined,
    at,
  );
  assert.equal(route.order[0], "PY:T01");
  assert.deepEqual(route.order.slice(1), order);
  assert.deepEqual(route.testFirst, ["TS:T01"]);
  assert.equal(l.learningPath!.route, route);
  const steps = pathSteps(r, "full", route).map((s) => s.key);
  assert.deepEqual(topicsOf(steps), route.order);
  assert.equal(steps[8], "M1");
  assert.equal(steps.at(-1), "M6");
  const m1 = pathSteps(r, "full", route).find((s) => s.key === "M1")!;
  assert.ok(m1.kind === "milestone" && m1.coverage.includes("TS:T07"));
  assert.equal(currentPathStep(r, l)?.key, "TS:T01");
});

test("a plan that breaks a rule throws and leaves the record as it was", async () => {
  const r = await load();
  const l = pathLedger(r);
  const keys = pathTopicKeys(r, "full");
  const before = JSON.stringify(l);
  const swapped = [...keys];
  const a = swapped.indexOf("PY:T09"),
    b = swapped.indexOf("PY:T10");
  [swapped[a], swapped[b]] = [swapped[b], swapped[a]];
  assert.throws(
    () =>
      applyPlan(
        r,
        l,
        keys,
        { order: swapped, testFirst: [], change: "" },
        undefined,
        at,
      ),
    /PY:T09 must come before PY:T10/,
  );
  const pinnedLater = keys.filter((k) => k !== "PY:T02");
  pinnedLater.splice(1, 0, "PY:T02");
  assert.throws(
    () =>
      applyPlan(
        r,
        l,
        keys,
        { order: pinnedLater, testFirst: [], change: "" },
        "PY:T02",
        at,
      ),
    /in progress and must stay first/,
  );
  assert.equal(JSON.stringify(l), before);
});

test("topics the route lacks (a focus change) are added in the starting order", async () => {
  const r = await load();
  const role = pathTopicKeys(r, "product-feature-owner");
  const full = pathTopicKeys(r, "full");
  const steps = pathSteps(r, "full", { order: role, testFirst: [], at });
  const topics = topicsOf(steps.map((s) => s.key));
  assert.deepEqual(new Set(topics), new Set(full));
  assert.deepEqual(topics.slice(0, role.length - 1), role.slice(0, -1));
  assert.equal(topics.at(-1), ROUTE_LAST);
});
