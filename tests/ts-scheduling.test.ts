import assert from "node:assert/strict";
import test from "node:test";
import { beginVisit, countStudyTurn, initialStudy } from "../src/curriculum";
import { createRecord } from "./helpers/record";
import {
  eligibleLearning,
  ensureTsState,
  initialLearner,
  reconcileAttemptGates,
  reconcileGates,
} from "../src/learner";
import type { Contract, Roadmap } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { parseDependencyMap, peDependencies } from "../src/roadmap-ts";
import { roadmapTracks } from "../src/tracks";
import type { LearnerLedger } from "../src/learning-model";
import { pinnedRoadmapText, tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-10-22T16:00:00Z";
const load = async () => parseRoadmapDocument(tsRoadmapText());
const mark = (l: LearnerLedger, id: string, depth: number, v = "P") => {
  l.cells[id].states[depth - 1] = v as never;
};
const markTopic = (
  r: Roadmap,
  l: LearnerLedger,
  topic: string,
  depth: number,
) => {
  for (const o of r.tracks.TS!.objectives)
    if (
      o.id.startsWith(`TS:${topic}.`) &&
      l.cells[o.id].states[depth - 1] !== "—"
    )
      mark(l, o.id, depth);
};
const next = (r: Roadmap, l: LearnerLedger): Contract => {
  const c = eligibleLearning(r, l, at);
  assert.ok(c && "objectiveIds" in c, "a learning contract");
  return c as Contract;
};
const only = (c: Contract) => `${c.objectiveIds[0]}@D${c.depth}`;

test("roadmapTracks lists TS only for a roadmap that has it", async () => {
  const r = await load(),
    plain = await parseRoadmapDocument(pinnedRoadmapText());
  assert.deepEqual(roadmapTracks(r), ["PY", "PE", "TS"]);
  assert.deepEqual(roadmapTracks(plain), ["PY", "PE"]);
  assert.deepEqual(roadmapTracks(initialLearner(r)), ["PY", "PE", "TS"]);
});

test("TS selection runs topic by topic, D1 then D2, then D3 in order", async () => {
  const r = await load(),
    l = initialLearner(r);
  l.tsTurn = 0;
  assert.equal(only(next(r, l)), "TS:T01.1@D1");
  mark(l, "TS:T01.1", 1);
  assert.equal(only(next(r, l)), "TS:T01.2@D1");
  for (const id of ["TS:T01.2", "TS:T01.3", "TS:T01.4"]) mark(l, id, 1);
  // D1 of the topic is done: its D2 comes before the next topic's D1.
  assert.equal(only(next(r, l)), "TS:T01.1@D2");
  const c = next(r, l);
  assert.equal(c.track, "TS");
  assert.equal(c.kind, "checkpoint");
  assert.equal(c.phase, "REPAIR_VERIFY");
  assert.equal(c.review, false);
  for (const id of ["TS:T01.1", "TS:T01.2", "TS:T01.3", "TS:T01.4"])
    mark(l, id, 2);
  assert.equal(only(next(r, l)), "TS:T02.1@D1");
  // A D1 left open in an earlier topic is revisited before a later D2.
  mark(l, "TS:T01.3", 1, "G");
  assert.equal(only(next(r, l)), "TS:T01.3@D1");
});

test("TS reaches D3 only after every D1 and D2, and is silent when complete", async () => {
  const r = await load(),
    l = initialLearner(r);
  l.tsTurn = 3;
  for (const topic of r.tracks.TS!.order!) {
    markTopic(r, l, topic, 1);
    markTopic(r, l, topic, 2);
  }
  assert.equal(only(next(r, l)), "TS:T01.1@D3");
  mark(l, "TS:T01.1", 3);
  assert.equal(only(next(r, l)), "TS:T01.2@D3");
  for (const topic of r.tracks.TS!.order!) markTopic(r, l, topic, 3);
  // Nothing TS is left, so a TS turn falls through to the breadth tracks.
  l.tsTurn = 3;
  const c = next(r, l);
  assert.notEqual(c.track, "TS");
});

test("a due TS review is served before ordinary TS work", async () => {
  const r = await load(),
    l = initialLearner(r);
  l.tsTurn = 0;
  mark(l, "TS:T01.1", 1);
  l.reviews["TS:T01.1/D1"] = {
    objectiveId: "TS:T01.1",
    depth: 1,
    due: "2026-10-01",
    stage: 0,
    verifiedReviews: 0,
  } as LearnerLedger["reviews"][string];
  const c = next(r, l);
  assert.equal(only(c), "TS:T01.1@D1");
  assert.equal(c.review, true);
});

test("TS attempts at D1 and D2 are not suspended and D3 waits for D1/D2", async () => {
  const r = await load(),
    l = initialLearner(r);
  l.tsTurn = 0;
  const c = next(r, l);
  l.attempts.push({
    id: "A1",
    session: "S1",
    encounter: "E1",
    contract: { ...c, depth: 2 },
    status: "in-progress",
  } as never);
  reconcileAttemptGates(l);
  assert.equal(l.attempts[0].status, "in-progress");
  l.attempts[0].contract = { ...c, depth: 3 };
  reconcileAttemptGates(l);
  assert.equal(l.attempts[0].status, "suspended");
});

test("TS neither caps nor is capped by the PY/PE tier lead", async () => {
  const r = await load(),
    l = initialLearner(r);
  const before = JSON.stringify([l.tracks.PY, l.tracks.PE]);
  for (const topic of r.tracks.TS!.order!) markTopic(r, l, topic, 1);
  assert.equal(l.tracks.TS!.tier, 2);
  assert.equal(JSON.stringify([l.tracks.PY, l.tracks.PE]), before);
});

test("a ledger with no TS state and a roadmap without TS never gains the TS fields", async () => {
  const plain = await parseRoadmapDocument(pinnedRoadmapText()),
    l = initialLearner(plain);
  const snapshot = JSON.stringify(l);
  ensureTsState(plain, l);
  assert.equal(JSON.stringify(l), snapshot);
  assert.equal("TS" in l.tracks, false);
  assert.equal("tsTurn" in l, false);
  assert.equal("tsBreadthTurn" in l, false);
  assert.equal(eligibleLearning(plain, l, at)!.track, "PY");
  assert.equal(JSON.stringify(l), snapshot);
});

/** Serve `n` primary visits and return the tracks in order. */
const visits = (r: Roadmap, st: ReturnType<typeof initialStudy>, n: number) => {
  const served: string[] = [];
  for (let i = 0; i < n; i++) {
    const c = eligibleLearning(r, st.learner!, at) as Contract;
    served.push(c.track);
    countStudyTurn(st, { problem: { contract: c } } as never);
  }
  return served;
};
const withTs = async (phase: "teaching" | "d3" | "complete") => {
  const r = await load(),
    st = initialStudy(r, "live"),
    l = st.learner!;
  if (phase !== "teaching")
    for (const topic of r.tracks.TS!.order!) {
      markTopic(r, l, topic, 1);
      markTopic(r, l, topic, 2);
      if (phase === "complete") markTopic(r, l, topic, 3);
    }
  reconcileGates(r, l);
  return { r, st, l };
};

test("ratio, teaching phase: TS, PE, TS, PY and the PY/PE/PE position is untouched", async () => {
  const { r, st, l } = await withTs("teaching");
  l.reviews = {};
  const position = l.studyTurnPosition;
  assert.deepEqual(visits(r, st, 8), [
    "TS",
    "PE",
    "TS",
    "PY",
    "TS",
    "PE",
    "TS",
    "PY",
  ]);
  assert.equal(l.tsTurn, 8);
  assert.equal(l.tsBreadthTurn, 4);
  assert.equal(l.studyTurnPosition, position);
});

test("ratio, D3 phase: every 4th visit is TS and breadth follows PY/PE/PE", async () => {
  const { r, st, l } = await withTs("d3");
  l.reviews = {};
  assert.deepEqual(visits(r, st, 8), [
    "PY",
    "PE",
    "PE",
    "TS",
    "PY",
    "PE",
    "PE",
    "TS",
  ]);
  assert.equal(l.tsTurn, 8);
  assert.equal(l.tsBreadthTurn, undefined);
});

test("ratio, complete phase: TS only on every 4th visit and only for a due review", async () => {
  const { r, st, l } = await withTs("complete");
  l.reviews = {};
  const noReview = visits(r, st, 4);
  assert.equal(noReview.includes("TS"), false);
  l.reviews["TS:T01.1/D1"] = {
    objectiveId: "TS:T01.1",
    depth: 1,
    due: "2026-10-01",
    stage: 0,
    verifiedReviews: 0,
  } as LearnerLedger["reviews"][string];
  assert.equal(l.tsTurn, 4);
  const more = visits(r, st, 4);
  assert.deepEqual(
    more.map((t, i) => (t === "TS" ? i : -1)).filter((i) => i >= 0),
    [3],
  );
});

test("a TS turn with no runnable TS work falls through with a schedule note", async () => {
  const { r, l } = await withTs("complete");
  l.reviews = {};
  l.tsTurn = 3;
  // Complete and no review due: the breadth track is simply preferred.
  assert.equal(next(r, l).scheduleNote, undefined);
  const teaching = await withTs("teaching");
  teaching.l.reviews = {};
  teaching.l.tsTurn = 0;
  teaching.l.tracks.TS!.phase = "COMPLETE";
  for (const o of teaching.r.tracks.TS!.objectives)
    for (let d = 1; d <= 4; d++)
      if (teaching.l.cells[o.id].states[d - 1] !== "—")
        mark(teaching.l, o.id, d);
  const c = next(teaching.r, teaching.l);
  assert.notEqual(c.track, "TS");
});

test("the PE dependency map is read from the TS curriculum", async () => {
  const r = await load(),
    deps = peDependencies(r);
  assert.deepEqual(deps["PE:T05.1"], {
    topics: ["T10", "T11"],
    fromDepth: 1,
    frontendOnly: false,
  });
  assert.equal(deps["PE:T13.1"].frontendOnly, true);
  const plain = await parseRoadmapDocument(pinnedRoadmapText());
  assert.deepEqual(peDependencies(plain), {});
  assert.deepEqual(parseDependencyMap("no table", r.tracks.PE.objectives), {});
});

/** A ledger whose next visit is a PE visit (TS teaching phase, odd turn). */
const peTurn = async () => {
  const r = await load(),
    l = initialLearner(r);
  l.reviews = {};
  l.tsTurn = 1;
  l.tsBreadthTurn = 0;
  return { r, l };
};

test("PE skips an objective until its TS topics are P at D1", async () => {
  const { r, l } = await peTurn();
  const deps = peDependencies(r);
  l.tracks.PE.queue = ["T05"];
  const c = next(r, l);
  assert.equal(c.track, "PE");
  assert.notEqual(c.objectiveIds[0], "PE:T05.1");
  assert.equal(deps[c.objectiveIds[0]]?.frontendOnly ?? true, true);
  markTopic(r, l, "T10", 1);
  markTopic(r, l, "T11", 1);
  assert.equal(next(r, l).objectiveIds[0], "PE:T05.1");
});

test("PE at D1 needs the named TS topics P at D1 (not taught)", async () => {
  const { r, l } = await peTurn();
  const dep = peDependencies(r)["PE:T05.1"];
  assert.deepEqual(dep.topics, ["T10", "T11"]);
  l.tracks.PE.queue = ["T05"];
  markTopic(r, l, "T10", 1);
  assert.notEqual(next(r, l).objectiveIds[0], "PE:T05.1");
  markTopic(r, l, "T11", 1);
  assert.equal(next(r, l).objectiveIds[0], "PE:T05.1");
});

test("PE T13-T15 carry a codeNote until TS T10-T12 are taught", async () => {
  const { r, l } = await peTurn();
  l.tracks.PE.queue = ["T13"];
  const c = next(r, l);
  assert.equal(c.track, "PE");
  assert.match(c.objectiveIds[0], /^PE:T13\./);
  assert.equal(
    c.codeNote,
    "Supply backend (Python) code for this task; the learner has not yet been taught React with TypeScript.",
  );
  for (const topic of ["T10", "T11", "T12"]) {
    markTopic(r, l, topic, 1);
    markTopic(r, l, topic, 2);
  }
  assert.equal(next(r, l).codeNote, undefined);
});

test("a PE objective a TS topic unlocked within 3 days is preferred", async () => {
  const run = async (taughtAt: string) => {
    const { r, l } = await peTurn();
    l.tracks.PE.queue = ["T01", "T05"];
    for (const topic of ["T10", "T11"]) {
      markTopic(r, l, topic, 1);
      markTopic(r, l, topic, 2);
    }
    for (const o of r.tracks.TS!.objectives)
      if (/^TS:T1[01]\./.test(o.id) && l.cells[o.id].states[1] === "P")
        l.evidence.push({
          id: `EV-${o.id}`,
          attemptId: "A",
          encounter: "E",
          objectiveId: o.id,
          depth: 2,
          facet: "f",
          outcome: "independent",
          artifactSequences: [],
          helpMessageIds: [],
          at: taughtAt,
          execution: "not-run",
          rationale: "test",
        });
    return next(r, l).objectiveIds[0];
  };
  assert.match(await run("2026-10-21T10:00:00Z"), /^PE:T05\./);
  assert.match(await run("2026-09-01T10:00:00Z"), /^PE:T01\./);
});

test("a legacy save gains TS cells and state only, and every other field is kept", async () => {
  const plain = await parseRoadmapDocument(pinnedRoadmapText()),
    r = await load();
  const saved = JSON.parse(JSON.stringify(initialLearner(plain)));
  // A save written for the same curriculum before the TS part existed.
  saved.sourceHash = r.sourceHash;
  const before = JSON.parse(JSON.stringify(saved));
  const l = saved as LearnerLedger;
  ensureTsState(r, l);
  assert.ok(l.tracks.TS);
  assert.equal(
    Object.keys(l.cells).filter((id) => id.startsWith("TS:")).length,
    56,
  );
  const { TS: _ts, ...tracks } = l.tracks;
  assert.deepEqual(tracks, before.tracks);
  for (const id of Object.keys(before.cells))
    assert.deepEqual(l.cells[id], before.cells[id]);
  for (const key of Object.keys(before))
    if (key !== "tracks" && key !== "cells" && key !== "reviews")
      assert.deepEqual((l as never)[key], before[key], key);
  for (const id of Object.keys(before.reviews))
    assert.deepEqual(l.reviews[id], before.reviews[id]);
  const again = JSON.stringify(l);
  ensureTsState(r, l);
  assert.equal(JSON.stringify(l), again);
});

test("export regenerates the TS ledger row and sequence board from the ledger", async () => {
  const { prepareRoadmapExport } = await import("../src/roadmap-export");
  const r = await load(),
    l = initialLearner(r);
  const unchanged = await prepareRoadmapExport(r, l, undefined, at);
  assert.equal(unchanged.content, r.raw);
  // A served TS visit with a recorded gap on T01.1 D1.
  const s = initialStudy(r, "live"),
    live = s.learner!;
  const g = createRecord(r, s),
    e = Object.values(g.encounters)[0];
  e.problem = {
    title: "Synthetic export fixture",
    prompt: "Explain the task",
    starter: "",
    rubric: ["Explain the behavior"],
    provenance: "study-mode",
    contract: eligibleLearning(r, live, at),
  };
  beginVisit(r, s, e);
  mark(live, "TS:T01.1", 1, "G");
  const exported = await prepareRoadmapExport(r, live, undefined, at);
  const block = (text: string, name: string) =>
    text.split(`<!-- BEGIN ${name} -->`)[1].split(`<!-- END ${name} -->`)[0];
  const ts = block(exported.content, "TS_PROGRESS").split("\n");
  const row = ts.find((line) => line.startsWith("| T01.1 | D3 |"));
  assert.ok(row);
  assert.equal(row.split(" | ")[2], "G", "D1 cell of T01.1 is G");
  const board = ts.find((line) => line.startsWith("| T01 | Values"));
  assert.ok(board?.includes("| CHECK |"), board);
  assert.notEqual(
    block(exported.content, "TS_PROGRESS"),
    block(r.raw, "TS_PROGRESS"),
  );
  const reparsed = await parseRoadmapDocument(exported.content);
  assert.equal(reparsed.tracks.TS!.objectives[0].cells[0], "G");
});
