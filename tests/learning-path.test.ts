import assert from "node:assert/strict";
import test from "node:test";
import {
  eligibleLearning,
  initialLearner,
  reconcileAttemptGates,
} from "../src/learner";
import {
  PATH_ORDER,
  currentPathStep,
  enableLearningPath,
  markPathCompletions,
  milestoneDone,
  pathObjectives,
  pathOverview,
  pathSteps,
  pathTarget,
  pendingRechecks,
  requestRecheck,
  topicDone,
  type PathStep,
} from "../src/learning-path";
import type { LearnerLedger } from "../src/learning-model";
import type { Contract, Roadmap } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { peDependencies } from "../src/roadmap-ts";
import { pinnedRoadmapText, tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-10-22T16:00:00Z";
const load = async () => parseRoadmapDocument(tsRoadmapText());
const step = (r: Roadmap, key: string, focus: "full" | undefined = "full") =>
  pathSteps(r, focus).find((s) => s.key === key)!;
/** Set D1..min(2, target) to P for every path objective of a topic step. */
const markDone = (r: Roadmap, l: LearnerLedger, key: string) => {
  const s = step(r, key);
  for (const o of pathObjectives(r, l, s))
    for (let d = 1; d <= Math.min(2, o.target); d++)
      l.cells[o.id].states[d - 1] = "P";
};
const pathLedger = (r: Roadmap) => {
  const l = initialLearner(r);
  l.reviews = {};
  l.learningPath = { startedAt: at, completed: {} };
  return l;
};
const open = (l: LearnerLedger, id: string, d: number) =>
  !["P", "—"].includes(l.cells[id].states[d - 1]);
const review = (id: string, due = "2026-10-01") =>
  ({
    objectiveId: id,
    depth: 1,
    due,
    stage: 0,
    verifiedReviews: 0,
  }) as LearnerLedger["reviews"][string];
const topicKeys = (steps: PathStep[]) =>
  steps.filter((s) => s.kind === "topic").map((s) => s.key);

test("PATH_ORDER holds 49 topics and 6 milestones and no X03", () => {
  const milestones = PATH_ORDER.filter((k) => /^M[1-6]$/.test(k));
  assert.deepEqual(milestones, ["M1", "M2", "M3", "M4", "M5", "M6"]);
  const topics = PATH_ORDER.filter((k) => !/^M\d$/.test(k));
  assert.equal(topics.length, 49);
  assert.equal(new Set(topics).size, 49);
  assert.equal(
    PATH_ORDER.some((k) => k === "PE:X03"),
    false,
  );
  assert.equal(PATH_ORDER[0], "PY:T01");
  assert.equal(PATH_ORDER[8], "M1");
  assert.equal(PATH_ORDER.at(-1), "M6");
  assert.equal(PATH_ORDER.at(-2), "PY:T16");
});

test("milestones carry their size, coverage and latest topics", async () => {
  const r = await load();
  const ms = pathSteps(r, "full").filter((s) => s.kind === "milestone");
  assert.equal(ms.length, 6);
  assert.deepEqual(
    ms.map((m) => (m.kind === "milestone" ? m.size : 0)),
    [6, 7, 8, 9, 10, 10],
  );
  assert.deepEqual(
    ms.map((m) => m.kind === "milestone" && m.final),
    [false, false, false, false, false, true],
  );
  const m2 = ms[1];
  assert.ok(m2.kind === "milestone");
  assert.deepEqual(m2.latest, [
    "PY:T05",
    "TS:T04",
    "PE:T03",
    "PY:T06",
    "TS:T05",
    "PE:T04",
    "PY:T08",
    "TS:T06",
  ]);
  const m1 = ms[0];
  assert.ok(m1.kind === "milestone");
  assert.deepEqual(m2.coverage, [...m1.coverage, ...m2.latest]);
  assert.deepEqual(m1.coverage, m1.latest);
});

test("every TS prerequisite precedes the PE topic that needs it", async () => {
  const r = await load(),
    deps = peDependencies(r);
  for (const focus of ["full", "product-feature-owner"] as const) {
    const keys = topicKeys(pathSteps(r, focus));
    let checked = 0;
    for (const [id, dep] of Object.entries(deps)) {
      const pe = `PE:${id.split(":")[1].split(".")[0]}`;
      if (!keys.includes(pe)) continue;
      for (const t of dep.topics) {
        checked++;
        const at = keys.indexOf(`TS:${t}`);
        assert.ok(at >= 0, `${pe} needs TS:${t} on the path`);
        assert.ok(at < keys.indexOf(pe), `TS:${t} before ${pe} (${focus})`);
      }
    }
    assert.ok(checked > 10, "dependencies were checked");
  }
});

test("role focus drops PE T02/T12/T16/T17; full focus puts them before PY:T16", async () => {
  const r = await load();
  const role = topicKeys(pathSteps(r, "product-feature-owner"));
  for (const t of ["T02", "T12", "T16", "T17"])
    assert.equal(role.includes(`PE:${t}`), false, t);
  assert.equal(role.includes("PE:X03"), false);
  assert.ok(role.includes("PE:X07"));
  const full = topicKeys(pathSteps(r, "full"));
  const at = full.indexOf("PY:T16");
  assert.deepEqual(full.slice(at - 4, at), [
    "PE:T02",
    "PE:T12",
    "PE:T16",
    "PE:T17",
  ]);
  assert.deepEqual(topicKeys(pathSteps(r, undefined)), full);
  assert.equal(full.includes("PE:X03"), false);
});

test("enableLearningPath refuses without TS and marks topics already done", async () => {
  const plain = await parseRoadmapDocument(pinnedRoadmapText());
  const bare = initialLearner(plain);
  assert.throws(
    () => enableLearningPath(plain, bare, at),
    /Add the TypeScript track before starting the learning path\./,
  );
  assert.equal(bare.learningPath, undefined);
  const r = await load(),
    l = initialLearner(r);
  l.reviews = {};
  markDone(r, l, "PY:T01");
  assert.equal(topicDone(r, l, step(r, "PY:T01")), true);
  enableLearningPath(r, l, at);
  assert.equal(l.learningPath!.startedAt, at);
  assert.equal(l.learningPath!.completed["PY:T01"], at);
  assert.equal(l.learningPath!.completed["PE:T01"], undefined);
  const again = JSON.stringify(l);
  enableLearningPath(r, l, "2026-11-01T00:00:00Z");
  assert.equal(JSON.stringify(l), again, "idempotent");
});

test("markPathCompletions does nothing without a learning path", async () => {
  const r = await load(),
    l = initialLearner(r);
  markDone(r, l, "PY:T01");
  markPathCompletions(r, l, at);
  assert.equal(l.learningPath, undefined);
});

test("eligibleLearning on a path ledger serves the first open D1, then moves on", async () => {
  const r = await load(),
    l = pathLedger(r);
  const first = pathObjectives(r, l, step(r, "PY:T01")).find((o) =>
    open(l, o.id, 1),
  )!;
  const c = eligibleLearning(r, l, at) as Contract;
  assert.equal(c.objectiveIds[0], first.id);
  assert.match(first.id, /^PY:T01\./);
  assert.equal(c.depth, 1);
  assert.equal(c.review, false);
  markDone(r, l, "PY:T01");
  const c2 = eligibleLearning(r, l, at) as Contract;
  assert.equal(c2.track, "PE");
  assert.match(c2.objectiveIds[0], /^PE:T01\./);
  assert.equal(c2.depth, 1);
});

test("a topic's D2 comes after its D1 and before the next topic", async () => {
  const r = await load(),
    l = pathLedger(r);
  const objs = pathObjectives(r, l, step(r, "PY:T01"));
  for (const o of objs) l.cells[o.id].states[0] = "P";
  const c = eligibleLearning(r, l, at) as Contract;
  const d2 = objs.find((o) => o.target >= 2 && open(l, o.id, 2))!;
  assert.equal(c.objectiveIds[0], d2.id);
  assert.equal(c.depth, 2);
});

test("a due review of a finished topic is served first, never three in a row", async () => {
  const r = await load(),
    l = pathLedger(r);
  l.reviews["PY:T01.1/D1"] = review("PY:T01.1");
  // A review left from before the path waits until its topic is finished.
  assert.equal(pathTarget(r, l, at, [])?.review, false);
  l.learningPath!.completed["PY:T01"] = at;
  const served = (n: number) =>
    Array.from({ length: n }, () => ({ contract: { review: true } })) as never;
  const t = pathTarget(r, l, at, []);
  assert.deepEqual(t, { id: "PY:T01.1", depth: 1, review: true });
  assert.equal(pathTarget(r, l, at, served(1))?.review, true);
  const after = pathTarget(r, l, at, served(2));
  assert.equal(after?.review, false);
  assert.notEqual(after?.id, undefined);
  const mixed = [
    { contract: { review: true } },
    { contract: { review: false } },
  ] as never;
  assert.equal(pathTarget(r, l, at, mixed)?.review, true);
  assert.equal((eligibleLearning(r, l, at) as Contract).review, true);
  // A review that is not yet due is not served.
  l.reviews["PY:T01.1/D1"] = review("PY:T01.1", "2026-12-31");
  assert.equal(pathTarget(r, l, at, [])?.review, false);
});

test("gateTier no longer suspends deeper attempts on a path ledger", async () => {
  const r = await load();
  const attempt = (l: LearnerLedger) => {
    const c = eligibleLearning(r, l, at) as Contract;
    l.attempts.push({
      id: "A1",
      session: "S1",
      encounter: "E1",
      contract: { ...c, track: "PY", objectiveIds: ["PY:T01.1"], depth: 2 },
      status: "in-progress",
    } as never);
    reconcileAttemptGates(l);
    return l.attempts[0].status;
  };
  const old = initialLearner(r);
  assert.equal(attempt(old), "suspended", "tier gates still apply");
  assert.equal(attempt(pathLedger(r)), "in-progress");
});

test("a ledger without learningPath keeps the old contract", async () => {
  const r = await load(),
    l = initialLearner(r);
  l.tsTurn = 0;
  const c = eligibleLearning(r, l, at) as Contract;
  assert.equal(c.objectiveIds[0], "TS:T01.1");
  assert.equal(c.depth, 1);
  assert.equal(c.track, "TS");
  assert.equal("learningPath" in l, false);
  const plain = await parseRoadmapDocument(pinnedRoadmapText());
  assert.equal(eligibleLearning(plain, initialLearner(plain), at).track, "PY");
});

const synthetic = (cells: Record<string, string>) => {
  const obj = (id: string) => ({ id, target: 3 });
  const l = {
    cells: Object.fromEntries(
      Object.entries(cells).map(([id, d3]) => [
        id,
        { states: ["P", "P", d3, "—"] },
      ]),
    ),
  } as never as LearnerLedger;
  const objectives = Object.keys(cells).map(obj);
  const r = { tracks: { PY: { objectives } } } as never as Roadmap;
  return { r, l };
};
const ms = (size: number, coverage: string[], latest: string[]): PathStep => ({
  kind: "milestone",
  key: "M1",
  index: 1,
  final: false,
  size,
  coverage,
  latest,
});

test("milestoneDone meets a latest and an earlier quota", () => {
  const ids = ["PY:T01.1", "PY:T01.2", "PY:T02.1", "PY:T02.2", "PY:T02.3"];
  const run = (passed: string[]) => {
    const { r, l } = synthetic(
      Object.fromEntries(
        ids.map((id) => [id, passed.includes(id) ? "P" : "G"]),
      ),
    );
    return milestoneDone(r, l, ms(3, ["PY:T01", "PY:T02"], ["PY:T02"]));
  };
  // Size 3: two from the latest topic, one from the earlier.
  assert.equal(run([]), false);
  assert.equal(run(["PY:T02.1", "PY:T02.2"]), false);
  assert.equal(run(["PY:T01.1", "PY:T01.2", "PY:T02.1"]), false);
  assert.equal(run(["PY:T02.1", "PY:T02.2", "PY:T01.2"]), true);
  assert.equal(run(["PY:T02.1", "PY:T02.3", "PY:T01.1", "PY:T01.2"]), true);
});

test("milestoneDone tops the latest quota up when earlier work is short", () => {
  const ids = ["PY:T02.1", "PY:T02.2", "PY:T02.3"];
  const run = (n: number) => {
    const { r, l } = synthetic(
      Object.fromEntries(ids.map((id, i) => [id, i < n ? "P" : "G"])),
    );
    return milestoneDone(r, l, ms(3, ["PY:T02"], ["PY:T02"]));
  };
  assert.equal(run(2), false);
  assert.equal(run(3), true);
});

test("a path ledger serves a milestone's D3 once its topics are done", async () => {
  const r = await load(),
    l = pathLedger(r);
  const m1 = step(r, "M1");
  assert.ok(m1.kind === "milestone");
  for (const key of m1.coverage) markDone(r, l, key);
  markPathCompletions(r, l, at);
  assert.equal(currentPathStep(r, l)?.key, "M1");
  const expected = pathObjectives(r, l, m1).find((o) => open(l, o.id, 3))!;
  const c = eligibleLearning(r, l, at) as Contract;
  assert.equal(c.depth, 3);
  assert.equal(c.objectiveIds[0], expected.id);
  assert.equal(milestoneDone(r, l, m1), false);
});

test("a reopened cell shows a gap and does not move the current step back", async () => {
  const r = await load(),
    l = pathLedger(r);
  markDone(r, l, "PY:T01");
  markPathCompletions(r, l, at);
  assert.equal(currentPathStep(r, l)?.key, "PE:T01");
  const before = pathOverview(r, l, "2026-10-22");
  const row = (key: string) =>
    pathOverview(r, l, "2026-10-22").steps.find((s) => s.key === key)!;
  assert.equal(row("PY:T01").status, "done");
  assert.equal(row("PY:T01").gap, false);
  assert.equal(row("PE:T01").status, "current");
  const o = pathObjectives(r, l, step(r, "PY:T01"))[0];
  l.cells[o.id].states[0] = "G";
  assert.equal(row("PY:T01").gap, true);
  assert.equal(row("PY:T01").status, "done");
  assert.equal(currentPathStep(r, l)?.key, "PE:T01");
  const after = pathOverview(r, l, "2026-10-22");
  assert.equal(after.current, "PE:T01");
  assert.equal(after.done, before.done);
  assert.equal(after.remaining, after.total - after.done);
  l.reviews["PY:T01.1/D1"] = review("PY:T01.1");
  assert.equal(row("PY:T01").reviewDue, true);
  assert.equal(row("PE:T01").reviewDue, false);
});

test("a missing cell is not required: the topic is marked and the path moves on", async () => {
  const r = await load(),
    l = pathLedger(r);
  const s = step(r, "PY:T01");
  const objs = pathObjectives(r, l, s);
  assert.ok(objs.length > 1);
  const missing = objs[0];
  delete l.cells[missing.id];
  // The others are not passed yet: the missing objective is never served.
  const first = pathTarget(r, l, at, []);
  assert.equal(first?.id, objs[1].id);
  assert.equal(first?.depth, 1);
  assert.equal(topicDone(r, l, s), false);
  for (const o of objs.slice(1))
    for (let d = 1; d <= Math.min(2, o.target); d++)
      l.cells[o.id].states[d - 1] = "P";
  assert.equal(topicDone(r, l, s), true);
  markPathCompletions(r, l, at);
  assert.equal(l.learningPath!.completed["PY:T01"], at);
  assert.equal(currentPathStep(r, l)?.key, "PE:T01");
  const next = pathTarget(r, l, at, []);
  assert.match(next!.id, /^PE:T01\./);
  assert.equal(next!.depth, 1);
});

test("a missing D3 cell is left out of the milestone pool", async () => {
  const r = await load(),
    l = pathLedger(r);
  const m1 = step(r, "M1");
  assert.ok(m1.kind === "milestone");
  for (const key of m1.coverage) markDone(r, l, key);
  const pool = pathObjectives(r, l, m1);
  const gone = pool[0];
  l.cells[gone.id].states.length = 2;
  const after = pathObjectives(r, l, m1);
  assert.equal(after.length, pool.length - 1);
  assert.equal(
    after.some((o) => o.id === gone.id),
    false,
  );
  const t = pathTarget(r, l, at, []);
  assert.equal(t?.depth, 3);
  assert.notEqual(t?.id, gone.id);
});

test("after completion, reopened D1 then D2 cells are served before any D3", async () => {
  const r = await load(),
    l = pathLedger(r);
  const topics = pathSteps(r, "full").filter((s) => s.kind === "topic");
  for (const s of pathSteps(r, "full")) l.learningPath!.completed[s.key] = at;
  const wasOpen = new Set<string>();
  for (const s of topics)
    for (const o of pathObjectives(r, l, s))
      for (let d = 1; d <= Math.min(2, o.target); d++)
        if (open(l, o.id, d)) {
          wasOpen.add(`${o.id}/${d}`);
          l.cells[o.id].states[d - 1] = "P";
        }
  // Every D1/D2 is passed, so the oldest open D3 is served first.
  const d3 = pathTarget(r, l, at, []);
  assert.equal(d3?.depth, 3);
  const later = pathObjectives(r, l, step(r, "PE:T05")).find((o) =>
    wasOpen.has(`${o.id}/1`),
  )!;
  const earlier = pathObjectives(r, l, step(r, "PY:T02")).find(
    (o) => o.target >= 2 && wasOpen.has(`${o.id}/2`),
  )!;
  l.cells[earlier.id].states[1] = "G";
  assert.deepEqual(pathTarget(r, l, at, []), {
    id: earlier.id,
    depth: 2,
    review: false,
  });
  // A reopened D1 comes before a reopened D2 even from an earlier topic.
  l.cells[later.id].states[0] = "G";
  assert.deepEqual(pathTarget(r, l, at, []), {
    id: later.id,
    depth: 1,
    review: false,
  });
  // Passed again, it falls back to the D2 cell, then to D3.
  l.cells[later.id].states[0] = "P";
  l.cells[earlier.id].states[1] = "P";
  assert.equal(pathTarget(r, l, at, [])?.depth, 3);
});

test("a path ledger leaves an old suspended attempt suspended and serves the path", async () => {
  const r = await load(),
    l = pathLedger(r);
  const expected = pathObjectives(r, l, step(r, "PY:T01")).find((o) =>
    open(l, o.id, 1),
  )!;
  l.attempts.push({
    id: "A1",
    session: "S1",
    encounter: "E1",
    contract: {
      ...(eligibleLearning(r, l, at) as Contract),
      track: "PY",
      objectiveIds: ["PY:T09.1"],
      depth: 2,
    },
    status: "suspended",
  } as never);
  reconcileAttemptGates(l);
  assert.equal(l.attempts[0].status, "suspended");
  const c = eligibleLearning(r, l, at) as Contract;
  assert.equal(c.objectiveIds[0], expected.id);
  assert.equal(c.depth, 1);
  // Without a learning path the old resume rule is unchanged.
  const old = initialLearner(r);
  old.attempts.push({
    id: "A1",
    session: "S1",
    encounter: "E1",
    contract: {
      ...(eligibleLearning(r, old, at) as Contract),
      track: "PY",
      objectiveIds: ["PY:T01.1"],
      depth: 1,
    },
    status: "suspended",
  } as never);
  reconcileAttemptGates(old);
  assert.equal(old.attempts[0].status, "in-progress");
});

test("a faded finished topic gets its ordinary recheck early; the review record is never changed", async () => {
  const r = await load(),
    l = pathLedger(r);
  markDone(r, l, "PY:T01");
  l.learningPath!.completed["PY:T01"] = at;
  // Not due until the end of the year.
  l.reviews["PY:T01.1/D1"] = review("PY:T01.1", "2026-12-31");
  const before = structuredClone(l.reviews);
  assert.equal(pathTarget(r, l, at, [])?.review, false);

  // Only a finished topic can be rechecked.
  assert.equal(requestRecheck(l, "PY:T02", "detour", at), false);
  assert.equal(
    requestRecheck(l, "PY:T01", "A class had to reteach loops", at),
    true,
  );
  // A request still waiting is kept, not renewed.
  assert.equal(
    requestRecheck(l, "PY:T01", "again", "2026-10-23T00:00:00Z"),
    false,
  );
  assert.deepEqual(pendingRechecks(l), ["PY:T01"]);
  assert.equal(l.learningPath!.rechecks!["PY:T01"].at, at);

  assert.deepEqual(pathTarget(r, l, at, []), {
    id: "PY:T01.1",
    depth: 1,
    review: true,
  });
  assert.equal((eligibleLearning(r, l, at) as Contract).review, true);
  // Two reviews in a row still hand over to new work.
  const served = Array.from({ length: 2 }, () => ({
    contract: { review: true },
  })) as never;
  assert.equal(pathTarget(r, l, at, served)?.review, false);
  // The Review screen shows it as a recheck due.
  const overview = pathOverview(r, l, "2026-10-22");
  assert.equal(overview.steps.find((x) => x.key === "PY:T01")?.reviewDue, true);
  assert.deepEqual(l.reviews, before);

  // Once a recheck on the topic is answered, the request is met.
  l.attempts.push({
    id: "a-recheck",
    session: "s",
    encounter: "e",
    contract: {
      track: "PY",
      objectiveIds: ["PY:T01.1"],
      depth: 1,
      review: true,
    } as Contract,
    status: "served",
    startedAt: "2026-10-22T17:00:00Z",
    endedAt: "2026-10-22T17:10:00Z",
  });
  assert.deepEqual(pendingRechecks(l), []);
  assert.equal(pathTarget(r, l, at, [])?.review, false);
  // A later detour can ask again.
  assert.equal(
    requestRecheck(l, "PY:T01", "again", "2026-10-30T00:00:00Z"),
    true,
  );
});
