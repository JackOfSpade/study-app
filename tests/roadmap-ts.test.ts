import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { initialStudy } from "../src/curriculum";
import type { Roadmap } from "../src/model";
import {
  composeRoadmap,
  sha256Sync,
  tsPartDigest,
  tsPartOf,
  tsTaughtAt,
} from "../src/roadmap-ts";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const pinned = (): Roadmap =>
  JSON.parse(readFileSync("public/curriculum.json", "utf8"));
const part = () => tsPartOf(tsRoadmapText());
const withTs = (source: Roadmap, p: string, digest = tsPartDigest(p)) => {
  const ledger = initialStudy(source, "live").learner!;
  ledger.extensions = { TS: { part: p, digest } };
  return ledger;
};

test("sha256Sync matches node's SHA-256 for short, block-edge and multibyte text", () => {
  for (const text of [
    "",
    "abc",
    "x".repeat(55),
    "x".repeat(56),
    "é—".repeat(90),
  ])
    assert.equal(
      sha256Sync(text),
      createHash("sha256").update(text).digest("hex"),
      text.slice(0, 8),
    );
});

test("composeRoadmap returns the very same object when the ledger has no extension", () => {
  const source = pinned();
  assert.equal(composeRoadmap(source), source);
  const ledger = initialStudy(source, "live").learner!;
  assert.equal("extensions" in ledger, false);
  assert.equal(composeRoadmap(source, ledger), source);
});

test("composeRoadmap attaches tracks.TS from the stored part and leaves the source untouched", () => {
  const source = pinned(),
    before = structuredClone(source),
    p = part(),
    ledger = withTs(source, p),
    composed = composeRoadmap(source, ledger);
  assert.notEqual(composed, source);
  assert.equal(composed.tracks.TS!.objectives.length, 56);
  assert.equal(composed.tracks.TS!.mode, "sequential");
  assert.equal(composed.sourceHash, source.sourceHash);
  assert.equal(composed.raw, source.raw);
  assert.deepEqual(composed.tracks.PY, source.tracks.PY);
  assert.deepEqual(composed.tracks.PE, source.tracks.PE);
  assert.equal(
    "TS" in source.tracks,
    false,
    "the source object is not mutated",
  );
  assert.deepEqual(source, before);
  assert.equal(
    tsPartDigest(p),
    createHash("sha256")
      .update(
        p
          .split("<!-- BEGIN TS_CURRICULUM -->\n")[1]
          .split("<!-- END TS_CURRICULUM -->")[0],
      )
      .digest("hex"),
  );
});

test("composeRoadmap throws on a tampered part and on a wrong digest", () => {
  const source = pinned(),
    p = part();
  assert.throws(
    () =>
      composeRoadmap(
        source,
        withTs(source, p.replace("### T01 — ", "### T01 - "), tsPartDigest(p)),
      ),
    /digest/,
  );
  assert.throws(
    () => composeRoadmap(source, withTs(source, p, "0".repeat(64))),
    /digest/,
  );
});

test("tsTaughtAt prefers the D2 review time over the D1 one when there is no evidence", () => {
  const ledger = withTs(pinned(), part());
  const roadmap = composeRoadmap(pinned(), ledger);
  const ts = roadmap.tracks.TS!;
  const topic = ts.order![0];
  const ids = ts.objectives
    .filter((o) => o.id.split(":")[1].split(".")[0] === topic)
    .map((o) => o.id);
  const cells: Record<string, { states: string[] }> = {};
  const reviews: Record<string, { lastIndependentAt: string }> = {};
  for (const id of ids) {
    cells[id] = { states: ["P", "P", "—", "—"] };
    reviews[`${id}/D1`] = { lastIndependentAt: "2026-01-01T00:00:00Z" };
    reviews[`${id}/D2`] = { lastIndependentAt: "2026-02-02T00:00:00Z" };
  }
  const l = { cells, evidence: [], reviews } as unknown as Parameters<
    typeof tsTaughtAt
  >[0];
  assert.equal(tsTaughtAt(l, topic), "2026-02-02T00:00:00Z");
  for (const id of ids) delete reviews[`${id}/D2`];
  assert.equal(tsTaughtAt(l, topic), "2026-01-01T00:00:00Z");
});
