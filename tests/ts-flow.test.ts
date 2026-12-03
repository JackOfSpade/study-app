// End-to-end TS flows. Attempts and assessments are the existing ones
// (learner.test.ts); the learner evidence is an explicitly simulated fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initialStudy } from "../src/curriculum";
import {
  applyLearningAssessment,
  beginLearningAttempt,
  eligibleLearning,
  initialLearner,
  registerScopes,
} from "../src/learner";
import type { LearnerLedger } from "../src/learning-model";
import type { Assessment, Contract, Roadmap, StudyRecord } from "../src/model";
import { sha256 } from "../src/digest";
import {
  adoptReconciledRoadmap,
  reconcileRoadmap,
} from "../src/roadmap-adoption";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { prepareRoadmapExport } from "../src/roadmap-export";
import { reviewRoadmap } from "../src/roadmap-review";
import {
  composeRoadmap,
  peDependencies,
  tsPartOf,
  tsTopicTaught,
} from "../src/roadmap-ts";
import { buildTsTrackCandidate } from "../src/ts-track-candidate";
import { createRecord } from "./helpers/record";
import { tsRoadmapText } from "./helpers/ts-roadmap";

// Midday UTC so the local calendar date is the same in every time zone.
const at = "2026-10-22T12:00:00.000Z";
const reviewDue = "2026-10-25";

/** A live study on the TS-bearing roadmap where the next visit is a TS visit. */
async function tsStudy() {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const st = initialStudy(r, "live"),
    l = st.learner!;
  l.reviews = {};
  l.tsTurn = 0;
  const g = createRecord(r, st);
  return { r, st, l, g, used: { n: 0 } };
}
type Ctx = Awaited<ReturnType<typeof tsStudy>>;

const contractOf = (r: Roadmap, l: LearnerLedger) => {
  const c = eligibleLearning(r, l, at);
  assert.ok(c && "objectiveIds" in c, "a learning contract");
  return c as Contract;
};
const label = (c: Contract) => `${c.objectiveIds[0]}@D${c.depth}`;

/** The learner.test.ts flow: an encounter holding the contract and its scope
 * definition, independent reasoning and test history, registerScopes,
 * beginLearningAttempt, then an independent assessment through
 * applyLearningAssessment. */
function learn(ctx: Ctx, c: Contract) {
  const { r, l, g } = ctx;
  const e = g.encounters[`question-${ctx.used.n++}`];
  const def = {
    id: `${c.objectiveIds[0]}/D${c.depth}`,
    objectiveId: c.objectiveIds[0],
    depth: c.depth,
    sourceScope: c.scopes[0],
    facets: [
      { id: "purpose", description: "Explain the mechanism and its purpose" },
      {
        id: "boundary",
        description: "Trace and explain the relevant boundary",
      },
    ],
  };
  e.problem = {
    title: "Isolated TS ledger fixture",
    prompt: "This is a test fixture, not actual study.",
    rubric: ["purpose", "boundary"],
    starter: "",
    provenance: "study-mode",
    contract: c,
    scopeDefinitions: [def],
  };
  e.history = [
    {
      seq: 1,
      author: "human",
      kind: "reasoning",
      text: "Independent fixture purpose reasoning.",
      at: 1,
      revision: 0,
      wallTime: at,
    },
    {
      seq: 2,
      author: "human",
      kind: "test",
      text: "An independent fixture boundary test design.",
      at: 2,
      revision: 0,
      wallTime: at,
    },
  ];
  registerScopes(r, l, e);
  beginLearningAttempt(r, l, e, at);
  const assessment: Assessment = {
    id: `assessment-${ctx.used.n}`,
    encounter: e.id,
    sourceVersion: 0,
    provenance: "study-mode",
    status: "pending",
    visitOutcome: "usable",
    evidenceCutoffSequence: 2,
    scopeReviews: [
      {
        id: def.id,
        completeCoverage: true,
        rationale: "Isolated fixture scope review, not real learning.",
      },
    ],
    findings: ["purpose", "boundary"].map((facet, i) => ({
      objectiveId: def.objectiveId,
      depth: c.depth,
      facet,
      outcome: "independent" as const,
      evidence: [i + 1],
      completeCheckpointScope: false,
      rationale: "Explicitly simulated valid test evidence.",
    })),
  };
  applyLearningAssessment(r, l, e, assessment, at, "study-mode");
  return e;
}

/** Teach TS topic T01 completely (D1 then D2 of each objective). */
function teachT01(ctx: Ctx) {
  const served: string[] = [];
  for (let i = 0; i < 8; i++) {
    const c = contractOf(ctx.r, ctx.l);
    served.push(label(c));
    learn(ctx, c);
  }
  return served;
}

test("TS checkpoint flow: a passing assessment makes a P cell with TS evidence, T01 completes and T02 follows", async () => {
  const ctx = await tsStudy(),
    { r, l } = ctx;
  const first = contractOf(r, l);
  assert.equal(first.track, "TS");
  assert.equal(label(first), "TS:T01.1@D1");
  assert.notEqual(l.cells["TS:T01.1"].states[0], "P");
  learn(ctx, first);
  assert.equal(l.cells["TS:T01.1"].states[0], "P");
  const rows = l.evidence.filter((e) => e.objectiveId === "TS:T01.1");
  assert.ok(rows.length >= 2, "evidence recorded for the TS objective");
  assert.ok(
    rows.every((e) => e.depth === 1 && e.outcome === "independent"),
    "TS evidence is independent D1 evidence",
  );
  assert.equal(l.attempts.at(-1)!.status, "served");
  assert.equal(label(contractOf(r, l)), "TS:T01.2@D1");
  // The remaining T01 work, each through the same flow.
  const rest = [
    "TS:T01.2@D1",
    "TS:T01.3@D1",
    "TS:T01.4@D1",
    "TS:T01.1@D2",
    "TS:T01.2@D2",
    "TS:T01.3@D2",
    "TS:T01.4@D2",
  ];
  const served: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const c = contractOf(r, l);
    served.push(label(c));
    assert.equal(tsTopicTaught(l, "T01"), false);
    learn(ctx, c);
  }
  assert.deepEqual(served, rest);
  assert.equal(tsTopicTaught(l, "T01"), true);
  for (const id of ["TS:T01.1", "TS:T01.2", "TS:T01.3", "TS:T01.4"]) {
    assert.equal(l.cells[id].states[0], "P", `${id} D1`);
    assert.equal(l.cells[id].states[1], "P", `${id} D2`);
    for (const d of [1, 2]) {
      const review = l.reviews[`${id}/D${d}`];
      assert.ok(review, `${id}/D${d} has a review record`);
      assert.equal(review.due, reviewDue, `${id}/D${d} is due 3 days on`);
      assert.equal(review.stage, 0);
    }
  }
  assert.equal(tsTopicTaught(l, "T02"), false);
  assert.equal(label(contractOf(r, l)), "TS:T02.1@D1");
  assert.equal(contractOf(r, l).track, "TS");
});

const markTopicD1 = (r: Roadmap, l: LearnerLedger, topic: string) => {
  for (const o of r.tracks.TS!.objectives)
    if (o.id.startsWith(`TS:${topic}.`) && l.cells[o.id].states[0] !== "—")
      l.cells[o.id].states[0] = "P";
};

test("PE gating: PE:T05.1-T05.3 stay unserved at D1 until TS T10 and T11 are P at D1, then release", async () => {
  const r = await parseRoadmapDocument(tsRoadmapText()),
    l = initialStudy(r, "live").learner!;
  l.reviews = {};
  // A PE visit in the teaching phase.
  l.tsTurn = 1;
  l.tsBreadthTurn = 0;
  l.tracks.PE.queue = ["T05"];
  const gated = ["PE:T05.1", "PE:T05.2", "PE:T05.3"];
  const deps = peDependencies(r);
  for (const id of gated)
    assert.deepEqual(deps[id].topics, ["T10", "T11"], `${id} dependency`);
  const before = contractOf(r, l);
  assert.equal(before.track, "PE");
  assert.equal(
    gated.includes(before.objectiveIds[0]) && before.depth === 1,
    false,
    "a gated PE objective is not served at D1",
  );
  markTopicD1(r, l, "T10");
  assert.equal(
    contractOf(r, l).objectiveIds[0].startsWith("PE:T05."),
    false,
    "T11 is still not at D1",
  );
  markTopicD1(r, l, "T11");
  const released = contractOf(r, l);
  assert.equal(released.track, "PE");
  assert.equal(label(released), "PE:T05.1@D1");
});

/** The lines of one export table whose first cell starts with `prefix`. */
const rowsOf = (text: string, prefix: string) =>
  text.split("\n").filter((line) => line.startsWith(prefix));

test("TS evidence, ledger rows and the sequence board are exported, re-parse to matching cells, and an unchanged export is byte-identical", async () => {
  const ctx = await tsStudy(),
    { r, st, l } = ctx;
  teachT01(ctx);
  const first = await prepareRoadmapExport(r, l, st.roadmapExport, at);
  st.roadmapExport = first;
  const tsBlock = first.content
    .split("<!-- BEGIN TS_PROGRESS -->")[1]
    .split("<!-- END TS_PROGRESS -->")[0];
  const cellsOf = (line: string) =>
    line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
  // 0.5: one row per evidence record, in the TS register's column layout.
  const evidence = l.evidence.filter((e) => e.objectiveId.startsWith("TS:"));
  assert.equal(evidence.length, 16);
  const register = rowsOf(tsBlock, "| S0").map(cellsOf);
  assert.equal(register.length, evidence.length);
  const e1 = evidence.find(
    (e) => e.objectiveId === "TS:T01.1" && e.depth === 1,
  )!;
  const row = register.find((c) => c[0] === e1.id)!;
  assert.ok(row, "the first evidence record has a register row");
  assert.equal(row.length, 6);
  assert.equal(
    row[1],
    `${l.attempts.find((a) => a.id === e1.attemptId)!.session} / ${e1.attemptId}`,
  );
  assert.equal(row[2], "T01.1 / D1");
  assert.equal(row[3], "P");
  assert.equal(row[4], `${e1.facet}: Explain the mechanism and its purpose`);
  assert.match(
    row[5],
    /^STUDY_AI_ASSESSED_INDEPENDENT; not executed; observed 2026-10-22T12:00:00\.000Z\. /,
  );
  // 0.4: the ledger row shows P with the proof reference and the due review.
  const ledger = cellsOf(rowsOf(tsBlock, "| T01.1 |")[0]);
  assert.deepEqual(ledger.slice(2, 4), ["P", "P"]);
  assert.ok(ledger[7].split("; ").includes(e1.id), "proof reference");
  assert.equal(ledger[8], `D1 ${reviewDue}; D2 ${reviewDue}`);
  // 0.1: the sequence board reflects the taught topic and the next one.
  assert.deepEqual(cellsOf(rowsOf(tsBlock, "| T01 |")[0]), [
    "T01",
    "Values, equality, and truthiness",
    "TAUGHT",
    "4/4",
    "4/4",
    "0/3",
    "2026-10-22",
    reviewDue,
  ]);
  assert.equal(cellsOf(rowsOf(tsBlock, "| T02 |")[0])[2], "TEACH");
  assert.deepEqual(cellsOf(rowsOf(tsBlock, "| Topics taught |")[0]), [
    "Topics taught",
    "1/14",
  ]);
  // The export re-parses to a TS track whose cells match the ledger.
  const parsed = await parseRoadmapDocument(first.content);
  assert.equal(parsed.tracks.TS!.objectives.length, 56);
  const reloaded = initialLearner(parsed);
  for (const o of r.tracks.TS!.objectives) {
    assert.deepEqual(
      parsed.tracks.TS!.objectives.find((p) => p.id === o.id)!.cells,
      l.cells[o.id].states,
      `${o.id} parsed cells`,
    );
    assert.deepEqual(reloaded.cells[o.id].states, l.cells[o.id].states);
  }
  assert.equal(tsTopicTaught(reloaded, "T01"), true);
  const second = await prepareRoadmapExport(r, l, st.roadmapExport, at);
  assert.equal(second.content, first.content);
  assert.equal(second.hash, first.hash);
});

test("adopting a buildTsTrackCandidate revision adds TS state, leaves PY/PE untouched, and a later export carries TS", async () => {
  const pinned: Roadmap = JSON.parse(
    readFileSync("public/curriculum.json", "utf8"),
  );
  const st = initialStudy(pinned, "live"),
    l0 = st.learner!;
  const g: StudyRecord = createRecord(pinned, st);
  const ctx: Ctx = { r: pinned, st, l: l0, g, used: { n: 0 } };
  // Real PY/PE progress first: two attempts through the ordinary flow.
  const served = [contractOf(pinned, l0)];
  learn(ctx, served[0]);
  served.push(contractOf(pinned, l0));
  learn(ctx, served[1]);
  assert.ok(l0.evidence.length >= 4 && l0.attempts.length >= 2);
  assert.equal("TS" in l0.tracks, false);
  assert.equal(
    Object.keys(l0.cells).some((id) => id.startsWith("TS:")),
    false,
  );
  const local = await prepareRoadmapExport(pinned, l0, st.roadmapExport, at);
  st.roadmapExport = local;
  const candidate = await buildTsTrackCandidate({
    local: local.content,
    tsPart: readFileSync("src/curriculum-parts/ts-track.md", "utf8"),
    today: "2026-10-22",
  });
  assert.equal(candidate.includes("BEGIN TS_CURRICULUM"), true);
  // The revision edits shared rows (dashboard, interleave, tier lead...); the
  // reviewer explicitly takes the incoming row for each flagged conflict.
  const conflicts = (
    await reviewRoadmap(pinned, local.content, candidate)
  ).changes.filter((c) => c.conflict);
  await reconcileRoadmap(g, pinned, candidate, async (p) => ({
    requestId: p.requestId,
    localHash: p.localHash,
    candidateHash: p.candidateHash,
    canonical: p.candidate,
    definitions: [],
    mappings: [],
    completeScopes: [],
    decisions: conflicts.map((c) => ({
      key: c.key,
      choice: "incoming" as const,
      rationale: "The TS revision's shared-row wording replaces the local row",
    })),
    rationale:
      "Synthetic native review only; the revision adds the TS track and no learner progress",
  }));
  const job = st.roadmapReconciliations!.at(-1)!;
  assert.equal(job.state, "ready", job.error);
  assert.equal(job.proposal!.canonical, candidate);
  const beforeLedger = structuredClone(st.learner!);
  const adopted = await adoptReconciledRoadmap(g, pinned, job.id);
  const after = st.learner!,
    next = adopted.parsed;
  assert.equal(next.tracks.TS!.objectives.length, 56);
  assert.equal(after, adopted.ledger);
  // TS state was added.
  const tsIds = Object.keys(after.cells).filter((id) => id.startsWith("TS:"));
  assert.equal(tsIds.length, 56);
  assert.ok(after.tracks.TS, "TS track state");
  assert.equal(
    next.tracks.TS!.objectives.every(
      (o) => after.cells[o.id].states.join() === o.cells.join(),
    ),
    true,
  );
  assert.equal(
    tsIds.every((id) => !after.cells[id].states.includes("P")),
    true,
    "adoption certifies no TS proof",
  );
  // Every PY/PE cell, review, attempt and evidence row is unchanged.
  const breadth = (ids: string[]) =>
    ids.filter((id) => !id.startsWith("TS:")).sort();
  assert.deepEqual(
    breadth(Object.keys(after.cells)),
    breadth(Object.keys(beforeLedger.cells)),
  );
  for (const id of breadth(Object.keys(beforeLedger.cells)))
    assert.deepEqual(after.cells[id], beforeLedger.cells[id], id);
  assert.deepEqual(after.reviews, beforeLedger.reviews);
  assert.deepEqual(after.attempts, beforeLedger.attempts);
  assert.deepEqual(after.evidence, beforeLedger.evidence);
  assert.deepEqual(after.tracks.PY, beforeLedger.tracks.PY);
  assert.deepEqual(after.tracks.PE, beforeLedger.tracks.PE);
  // The export saved by the adoption contains the TS part and re-parses.
  const later = st.roadmapExport!;
  assert.equal(later.content, adopted.cache.content);
  for (const marker of [
    "<!-- BEGIN TS_PROGRESS -->",
    "<!-- BEGIN TS_CURRICULUM -->",
  ])
    assert.equal(later.content.split(marker).length, 2, marker);
  const reparsed = await parseRoadmapDocument(later.content);
  assert.equal(reparsed.tracks.TS!.objectives.length, 56);
  assert.equal(await sha256(later.content), later.hash);
  assert.equal(peDependencies(reparsed)["PE:T05.1"].topics.join(), "T10,T11");
  for (const o of next.tracks.TS!.objectives)
    assert.deepEqual(
      reparsed.tracks.TS!.objectives.find((p) => p.id === o.id)!.cells,
      after.cells[o.id].states,
    );
  // The adoption stored the extension on the ledger; the part is the exact
  // text adopted and its digest is the revision's ts_curriculum_sha256.
  assert.equal(after.extensions!.TS!.part, tsPartOf(adopted.cache.content));
  assert.equal(
    after.extensions!.TS!.digest,
    /^ts_curriculum_sha256: "?(\w+)"?$/m.exec(adopted.cache.content)![1],
  );
  // Without re-binding any hash, the pinned roadmap plus the ledger is the
  // live roadmap: it serves TS and exports.
  const live = composeRoadmap(pinned, after);
  assert.equal(live.sourceHash, pinned.sourceHash);
  assert.equal(live.sourceHash, after.sourceHash);
  assert.equal(live.tracks.TS!.objectives.length, 56);
  after.tsTurn = 0;
  const c = eligibleLearning(live, after, at) as Contract;
  assert.equal(c.track, "TS");
  assert.equal(label(c), "TS:T01.1@D1");
  const first = await prepareRoadmapExport(live, after, st.roadmapExport, at);
  assert.ok(first.content.includes("<!-- BEGIN TS_CURRICULUM -->"));
  assert.ok(first.content.includes("tracks: [PY, PE, TS]"));
  assert.equal(
    /^ts_curriculum_sha256: "?(\w+)"?$/m.exec(first.content)![1],
    after.extensions!.TS!.digest,
  );
  const exportedTs = await parseRoadmapDocument(first.content);
  assert.equal(exportedTs.tracks.TS!.objectives.length, 56);
  st.roadmapExport = first;
  const second = await prepareRoadmapExport(live, after, st.roadmapExport, at);
  assert.equal(second.content, first.content);
  assert.equal(second.hash, first.hash);
  // Reload: the record survives a JSON round trip and composes the same TS.
  const reloaded: LearnerLedger = JSON.parse(JSON.stringify(after));
  const again = composeRoadmap(pinned, reloaded);
  assert.deepEqual(again.tracks.TS, live.tracks.TS);
  assert.equal(again.sourceHash, pinned.sourceHash);
  const third = await prepareRoadmapExport(
    again,
    reloaded,
    st.roadmapExport,
    at,
  );
  assert.equal(third.content, first.content);
});
