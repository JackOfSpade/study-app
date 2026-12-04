import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addTsTrack } from "../src/add-ts-track";
import type { Roadmap } from "../src/model";
import { composeRoadmap } from "../src/roadmap-ts";
import { createRecord } from "./helpers/record";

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
