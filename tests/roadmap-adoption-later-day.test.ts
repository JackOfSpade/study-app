import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  adoptReconciledRoadmap,
  reconcileRoadmap,
} from "../src/roadmap-adoption";
import type { RoadmapReconciliationPayload } from "../src/roadmap-adoption-types";
import {
  prepareRoadmapExport,
  roadmapSemanticFingerprint,
} from "../src/roadmap-export";
import { createRecord } from "./helpers/record";
import { baselineFixture, roadmap as r } from "./helpers/baseline-correction";

const DAY = 24 * 60 * 60 * 1000;
const reply = async (p: RoadmapReconciliationPayload) => ({
  requestId: p.requestId,
  localHash: p.localHash,
  candidateHash: p.candidateHash,
  canonical: p.candidate,
  definitions: [],
  mappings: [],
  completeScopes: [],
  decisions: [],
  rationale: "Synthetic: adopt the unchanged descendant",
});
/** A review left ready on one day, with the clock then moved on. */
async function readyThenLater(t: TestContext, ms: number) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-10-16T15:00:00.000Z"),
  });
  const g = createRecord(r);
  g.study.profile = "live";
  const fixture = await baselineFixture(g, "PY:T05.2");
  await reconcileRoadmap(g, r, fixture.raw, async (p) => fixture.proposal(p));
  const first = g.study.roadmapReconciliations!.at(-1)!;
  assert.equal(first.state, "ready", first.error);
  await adoptReconciledRoadmap(g, r, first.id);
  // The ledger moves on after the last committed export, so the next export
  // is a new revision stamped with the day it is prepared. A merged file made
  // from it comes back for review.
  g.study.learner!.version++;
  const local = await prepareRoadmapExport(
    r,
    g.study.learner!,
    g.study.roadmapExport,
  );
  const candidate = local.content
    .replace(/^revision: \d+$/m, `revision: ${local.revision + 1}`)
    .replace(
      /^previous_revision: \d+$/m,
      `previous_revision: ${local.revision}`,
    )
    .replace(/^parent_file_sha256: .+$/m, `parent_file_sha256: ${local.hash}`);
  await reconcileRoadmap(g, r, candidate, reply);
  const job = g.study.roadmapReconciliations!.at(-1)!;
  assert.notEqual(job, first);
  assert.equal(job.state, "ready", job.error);
  assert.equal(job.capturedAt, "2026-10-16T15:00:00.000Z");
  const l = g.study.learner!;
  // The precondition: no saved export to reuse, so the export stamps its date.
  const sameDay = await prepareRoadmapExport(r, l, g.study.roadmapExport);
  assert.equal(sameDay.hash, job.payload.localHash);
  t.mock.timers.tick(ms);
  assert.notEqual(
    (await prepareRoadmapExport(r, l, g.study.roadmapExport)).hash,
    job.payload.localHash,
  );
  return { g, job };
}

test("a ready roadmap review is adopted on a later day when the learner has not changed", async (t) => {
  const { g, job } = await readyThenLater(t, DAY);
  await adoptReconciledRoadmap(g, r, job.id);
  assert.equal(job.state, "applied");
});

test("a review saved by an earlier build, with no capture time, keeps today's stale check", async (t) => {
  const { g, job } = await readyThenLater(t, DAY);
  delete job.capturedAt;
  await assert.rejects(adoptReconciledRoadmap(g, r, job.id), /stale/);
  assert.equal(job.state, "ready");
});

test("a later-day review is still stale once the learner changed", async (t) => {
  const { g, job } = await readyThenLater(t, DAY);
  g.study.learner!.version++;
  await assert.rejects(adoptReconciledRoadmap(g, r, job.id), /stale/);
  g.study.learner!.version--;
  g.study.learner!.cycle++;
  await assert.rejects(adoptReconciledRoadmap(g, r, job.id), /stale|changed/);
});

test("an interrupted review is retried on a later day against its captured snapshot", async (t) => {
  const { g, job } = await readyThenLater(t, 3 * DAY);
  job.state = "interrupted";
  delete job.proposal;
  delete job.proposalHash;
  let asked = 0;
  const retry = () =>
    reconcileRoadmap(
      g,
      r,
      job.payload.candidate,
      async (p) => (asked++, reply(p)),
      job.id,
    );
  // Without the capture time (a job saved by an earlier build) the retry is
  // refused before any request is sent, as it always was.
  const capturedAt = job.capturedAt;
  delete job.capturedAt;
  await Promise.resolve(retry()).catch(() => {});
  assert.equal(asked, 0);
  assert.match(String(job.error), /stale/);
  job.capturedAt = capturedAt;
  await retry();
  assert.equal(asked, 1, job.error);
  assert.equal(job.state, "ready", job.error);
});

test("a review captured over an export an earlier build fingerprinted survives a route re-plan", async () => {
  const g = createRecord(r);
  g.study.profile = "live";
  const fixture = await baselineFixture(g, "PY:T05.2");
  await reconcileRoadmap(g, r, fixture.raw, async (p) => fixture.proposal(p));
  const first = g.study.roadmapReconciliations!.at(-1)!;
  assert.equal(first.state, "ready", first.error);
  await adoptReconciledRoadmap(g, r, first.id);
  const l = g.study.learner!;
  // The saved export as an earlier build left it: the route overlay hashed
  // into its fingerprint.
  l.learningPath = { startedAt: "2026-10-16T15:00:00.000Z", completed: {} };
  const legacy = await roadmapSemanticFingerprint(l, r, true);
  assert.notEqual(legacy, await roadmapSemanticFingerprint(l, r));
  g.study.roadmapExport = { ...g.study.roadmapExport!, fingerprint: legacy };
  const saved = g.study.roadmapExport;
  const candidate = saved.content
    .replace(/^revision: \d+$/m, `revision: ${saved.revision + 1}`)
    .replace(
      /^previous_revision: \d+$/m,
      `previous_revision: ${saved.revision}`,
    )
    .replace(/^parent_file_sha256: .+$/m, `parent_file_sha256: ${saved.hash}`);
  await reconcileRoadmap(g, r, candidate, reply);
  const job = g.study.roadmapReconciliations!.at(-1)!;
  assert.notEqual(job, first);
  assert.equal(job.state, "ready", job.error);
  assert.equal(job.payload.localHash, saved.hash);
  // Capturing the review brought the saved export's fingerprint up to date,
  // bytes untouched.
  assert.equal(g.study.roadmapExport!.hash, saved.hash);
  assert.equal(g.study.roadmapExport!.content, saved.content);
  assert.equal(
    g.study.roadmapExport!.fingerprint,
    await roadmapSemanticFingerprint(l, r),
  );
  // A class finishes and the route is planned again: no learning changed.
  l.learningPath = { startedAt: "2026-10-17T09:00:00.000Z", completed: {} };
  await adoptReconciledRoadmap(g, r, job.id);
  assert.equal(job.state, "applied", job.error);
});
