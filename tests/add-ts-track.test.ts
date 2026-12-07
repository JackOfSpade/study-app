import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addTsTrack } from "../src/add-ts-track";
import {
  applyLearningAssessment,
  beginLearningAttempt,
  eligibleLearning,
  registerScopes,
} from "../src/learner";
import type { LearnerLedger } from "../src/learning-model";
import type { Assessment, Roadmap, StudyRecord } from "../src/model";
import { prepareRoadmapExport } from "../src/roadmap-export";
import { composeRoadmap } from "../src/roadmap-ts";
import { createRecord } from "./helpers/record";

const at = "2026-10-15T16:00:00.000Z";

/** One isolated synthetic served visit, so the learner's export is no longer
 * the bundled base (not real study). */
function recordOneVisit(g: StudyRecord, l: LearnerLedger) {
  const e = Object.values(g.encounters)[0],
    c = eligibleLearning(r, l, at);
  assert.ok(c && "objectiveIds" in c, "a learning contract");
  const id = `${c.objectiveIds[0]}/D${c.depth}`;
  e.problem = {
    provenance: "study-mode",
    title: "Synthetic fixture task",
    prompt: "Synthetic fixture prompt, not actual study.",
    starter: "",
    rubric: ["fixture"],
    contract: c,
    scopeDefinitions: [
      {
        id,
        objectiveId: c.objectiveIds[0],
        sourceScope: c.scopes[0],
        depth: c.depth,
        facets: [
          {
            id: "purpose",
            description: "Explain the mechanism and its purpose",
          },
          { id: "boundary", description: "Explain the relevant boundary" },
        ],
      },
    ],
  };
  e.history = [1, 2].map((seq) => ({
    seq,
    at: seq,
    author: "human" as const,
    kind: "reasoning" as const,
    text: "Synthetic fixture reasoning.",
    revision: 0,
    wallTime: at,
  }));
  registerScopes(r, l, e);
  beginLearningAttempt(r, l, e, at);
  const a: Assessment = {
    id: "synthetic-1",
    encounter: e.id,
    provenance: "study-mode",
    sourceVersion: l.version,
    status: "pending",
    evidenceCutoffSequence: 2,
    visitOutcome: "usable",
    scopeReviews: [
      { id, completeCoverage: true, rationale: "Synthetic scope review." },
    ],
    findings: ["purpose", "boundary"].map((facet, i) => ({
      objectiveId: c.objectiveIds[0],
      facet,
      depth: c.depth,
      outcome: "independent" as const,
      evidence: [i + 1],
      completeCheckpointScope: false,
      rationale: "Synthetic fixture evidence.",
    })),
  };
  applyLearningAssessment(r, l, e, a, at, "study-mode");
}

const r: Roadmap = JSON.parse(readFileSync("public/curriculum.json", "utf8"));
const tsPart = readFileSync("src/curriculum-parts/ts-track.md", "utf8");
const input = { tsPart, today: "2026-12-04" };

function fixture() {
  const g = createRecord(r);
  g.study.profile = "live";
  return g;
}

test("adds the TypeScript track in one step, with no reviewer and no other change", async () => {
  const g = fixture();
  const before = g.study.learner!;
  const py = structuredClone(before.tracks.PY),
    pe = structuredClone(before.tracks.PE),
    encounters = JSON.stringify(g.encounters);
  await addTsTrack(g, r, input);
  const job = g.study.roadmapReconciliations!.at(-1)!;
  assert.equal(job.state, "applied");
  assert.equal(job.payload.provider, "study-mode");
  const l = g.study.learner!;
  assert.ok(l.extensions?.TS, "the TS part is stored on the ledger");
  assert.ok(composeRoadmap(r, l).tracks.TS, "the composed roadmap has TS");
  assert.deepEqual(l.tracks.PY, py);
  assert.deepEqual(l.tracks.PE, pe);
  assert.equal(JSON.stringify(g.encounters), encounters);
  assert.equal(g.study.roadmapAdoptionBackups?.length, 1);
});

test("does nothing when the roadmap already has the track", async () => {
  const g = fixture();
  await addTsTrack(g, r, input);
  const withTs = composeRoadmap(r, g.study.learner!);
  const jobs = g.study.roadmapReconciliations!.length;
  await addTsTrack(g, withTs, input);
  assert.equal(g.study.roadmapReconciliations!.length, jobs);
});

test("refuses while a question is being prepared, changing nothing", async () => {
  const g = fixture();
  const e = Object.values(g.encounters)[0];
  (e as { generation?: unknown }).generation = { id: "pending" };
  const before = JSON.stringify(g.study);
  await assert.rejects(addTsTrack(g, r, input), /still being prepared/);
  assert.equal(JSON.stringify(g.study), before);
});

test("adopts when the learner's progress changed an S0.2 row the TS revision also edits", async () => {
  const g = fixture();
  const l0 = g.study.learner!;
  recordOneVisit(g, l0);
  const local = (await prepareRoadmapExport(r, l0, g.study.roadmapExport))
    .content;
  const key =
    "SHARED_PROGRESS/S0.2 Shared scheduler and resume packet/1/Tier-lead status";
  const baseRow = r.raw
    .split("\n")
    .find((x) => x.startsWith("| Tier-lead status |"));
  const localRow = local
    .split("\n")
    .find((x) => x.startsWith("| Tier-lead status |"));
  assert.ok(baseRow && localRow);
  assert.notEqual(
    localRow,
    baseRow,
    "the learner's export differs from the base",
  );
  await addTsTrack(g, r, input);
  const job = g.study.roadmapReconciliations!.at(-1)!;
  assert.equal(job.state, "applied");
  const l = g.study.learner!;
  assert.ok(l.extensions?.TS, "the TS part is stored on the ledger");
  assert.ok(composeRoadmap(r, l).tracks.TS, "the composed roadmap has TS");
  const decisions = l.roadmapAdoptions!.at(-1)!.proposal.decisions;
  const tier = decisions.filter((d) => d.key === key);
  assert.equal(tier.length, 1);
  assert.equal(tier[0].choice, "incoming");
  assert.ok(tier[0].rationale.trim().length > 0);
});
