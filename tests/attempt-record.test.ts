import assert from "node:assert/strict";
import test from "node:test";
import { buildAttemptRecord } from "../src/attempt-record";
import type { LearnerLedger, LearningEvidence } from "../src/learning-model";
import type { Roadmap } from "../src/model";

const roadmap = {} as unknown as Roadmap;

let n = 0;
const ev = (
  objectiveId: string,
  facet: string,
  outcome: LearningEvidence["outcome"],
  at: string,
  extra: Partial<LearningEvidence> = {},
): LearningEvidence => ({
  id: `e${++n}`,
  attemptId: "a",
  encounter: "x",
  objectiveId,
  depth: 1,
  facet,
  outcome,
  artifactSequences: [],
  helpMessageIds: [],
  at,
  execution: "not-run",
  rationale: `why ${n}`,
  ...extra,
});

const ledger = (evidence: LearningEvidence[]): LearnerLedger =>
  ({
    evidence,
    scopes: {
      "PY:T05.1/D1": {
        id: "PY:T05.1/D1",
        objectiveId: "PY:T05.1",
        depth: 1,
        sourceScope: "",
        facets: [
          { id: "loops", description: "Write a loop over a list" },
          { id: "slices", description: "Slice a list" },
        ],
      },
    },
  }) as unknown as LearnerLedger;

const T = (m: number) => `2026-12-0${m}T10:00:00.000Z`;

test("no evidence for the topic gives undefined", () => {
  assert.equal(buildAttemptRecord(roadmap, ledger([]), "PY:T05"), undefined);
  const other = ledger([ev("PY:T06.1", "loops", "independent", T(1))]);
  assert.equal(buildAttemptRecord(roadmap, other, "PY:T05"), undefined);
});

test("independent-only facets are solid, with the scope description", () => {
  const l = ledger([
    ev("PY:T05.1", "loops", "independent", T(1)),
    ev("PY:T05.1", "loops", "independent", T(2)),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.equal(rec.topic, "PY:T05");
  assert.equal(rec.updatedAt, T(2));
  assert.equal(rec.improving.length, 0);
  assert.equal(rec.stuck.length, 0);
  assert.equal(rec.lastFailureAt, undefined);
  assert.deepEqual(
    rec.solid.map((p) => [p.facet, p.text, p.seen, p.depth]),
    [["loops", "Write a loop over a list", 0, 1]],
  );
});

test("a non-independent then independent facet is improving", () => {
  const l = ledger([
    ev("PY:T05.1", "loops", "contradicted", T(1)),
    ev("PY:T05.1", "loops", "independent", T(2)),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.deepEqual(
    rec.improving.map((p) => [p.facet, p.seen]),
    [["loops", 1]],
  );
  assert.equal(rec.solid.length, 0);
  assert.equal(rec.lastFailureAt, T(1));
});

test("repeated non-independent outcomes are stuck, with the latest rationale", () => {
  const l = ledger([
    ev("PY:T05.1", "slices", "contradicted", T(1), { rationale: "first" }),
    ev("PY:T05.1", "slices", "unknown", T(3), { rationale: "x".repeat(500) }),
    ev("PY:T05.1", "slices", "contradicted", T(2), { rationale: "middle" }),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.equal(rec.stuck.length, 1);
  assert.equal(rec.stuck[0].seen, 3);
  assert.equal(rec.stuck[0].text, "Slice a list");
  assert.equal(rec.stuck[0].latestRationale, "x".repeat(300));
  // An "unknown" outcome (T(3)) never sets lastFailureAt; T(2) was contradicted.
  assert.equal(rec.lastFailureAt, T(2));
});

test("a single non-independent facet is stuck", () => {
  const l = ledger([ev("PY:T05.1", "loops", "contradicted", T(1))]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.deepEqual(
    rec.stuck.map((p) => p.seen),
    [1],
  );
});

test("hinted after given counts as improving, not stuck", () => {
  const l = ledger([
    ev("PY:T05.1", "loops", "assisted", T(1), { assistance: "given" }),
    ev("PY:T05.1", "loops", "assisted", T(2), { assistance: "hinted" }),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.equal(rec.stuck.length, 0);
  assert.deepEqual(
    rec.improving.map((p) => [p.facet, p.seen]),
    [["loops", 2]],
  );
});

test("hinted twice stays stuck", () => {
  const l = ledger([
    ev("PY:T05.1", "loops", "assisted", T(1), { assistance: "hinted" }),
    ev("PY:T05.1", "loops", "assisted", T(2), { assistance: "hinted" }),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.equal(rec.improving.length, 0);
  assert.equal(rec.stuck.length, 1);
});

test("the facet id stands in when the scope has no description, and other topics are ignored", () => {
  const l = ledger([
    ev("PY:T05.2", "mystery", "contradicted", T(1)),
    ev("PY:T06.1", "loops", "contradicted", T(2)),
    ev("TS:T05.1", "loops", "contradicted", T(3)),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.deepEqual(
    rec.stuck.map((p) => [p.objectiveId, p.text]),
    [["PY:T05.2", "mystery"]],
  );
  assert.equal(rec.updatedAt, T(1));
  assert.equal(rec.lastFailureAt, T(1));
});

test("independent, then a miss, then independent is improving, not solid", () => {
  const l = ledger([
    ev("PY:T05.1", "loops", "independent", T(1)),
    ev("PY:T05.1", "loops", "contradicted", T(2)),
    ev("PY:T05.1", "loops", "independent", T(3)),
  ]);
  const rec = buildAttemptRecord(roadmap, l, "PY:T05")!;
  assert.equal(rec.solid.length, 0);
  assert.deepEqual(
    rec.improving.map((p) => [p.facet, p.seen]),
    [["loops", 1]],
  );
});

test("independent twice is solid, and so is a miss followed by two independents", () => {
  const twice = buildAttemptRecord(
    roadmap,
    ledger([
      ev("PY:T05.1", "loops", "independent", T(1)),
      ev("PY:T05.1", "loops", "independent", T(2)),
    ]),
    "PY:T05",
  )!;
  assert.deepEqual(
    twice.solid.map((p) => p.facet),
    ["loops"],
  );
  assert.equal(twice.improving.length, 0);
  const recovered = buildAttemptRecord(
    roadmap,
    ledger([
      ev("PY:T05.1", "loops", "assisted", T(1)),
      ev("PY:T05.1", "loops", "independent", T(2)),
      ev("PY:T05.1", "loops", "independent", T(3)),
    ]),
    "PY:T05",
  )!;
  assert.deepEqual(
    recovered.solid.map((p) => p.facet),
    ["loops"],
  );
});

test("an unknown outcome is not a failure; assisted and contradicted are", () => {
  const unknownOnly = buildAttemptRecord(
    roadmap,
    ledger([
      ev("PY:T05.1", "loops", "independent", T(1)),
      ev("PY:T05.1", "loops", "unknown", T(2)),
    ]),
    "PY:T05",
  )!;
  assert.equal(unknownOnly.lastFailureAt, undefined);
  const mixed = buildAttemptRecord(
    roadmap,
    ledger([
      ev("PY:T05.1", "loops", "assisted", T(1)),
      ev("PY:T05.1", "loops", "unknown", T(3)),
      ev("PY:T05.1", "slices", "contradicted", T(2)),
    ]),
    "PY:T05",
  )!;
  assert.equal(mixed.lastFailureAt, T(2));
  const assisted = buildAttemptRecord(
    roadmap,
    ledger([ev("PY:T05.1", "loops", "assisted", T(4))]),
    "PY:T05",
  )!;
  assert.equal(assisted.lastFailureAt, T(4));
});
