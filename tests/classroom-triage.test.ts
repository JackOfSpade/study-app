import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  classroomTopics,
  contractTopic,
  needsClassFirst,
} from "../src/classroom-triage";
import type {
  DeckRecord,
  RatingRecord,
  TopicProfile,
} from "../src/classroom-types";
import { initialStudy } from "../src/curriculum";
import type { Contract, Roadmap, Track } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { isTeachFirst } from "../src/classroom-triage";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const rating = (value: 0 | 1 | 2 | 3): RatingRecord => ({
  key: "PY:T01",
  rating: value,
  at: "2026-01-01T00:00:00.000Z",
});
const deck = (finishedAt?: string) =>
  ({ key: "PY:T01", ...(finishedAt ? { finishedAt } : {}) }) as DeckRecord;

test("needsClassFirst is true only for ratings 0 and 1 without a finished class", () => {
  assert.equal(needsClassFirst(undefined, undefined), false);
  assert.equal(needsClassFirst(rating(0), undefined), true);
  assert.equal(needsClassFirst(rating(1), deck()), true);
  assert.equal(needsClassFirst(rating(0), deck("2026-01-02")), false);
  assert.equal(needsClassFirst(rating(1), deck("2026-01-02")), false);
  assert.equal(needsClassFirst(rating(2), undefined), false);
  assert.equal(needsClassFirst(rating(3), deck()), false);
});

const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
const topicIdOf = (objectiveId: string) =>
  objectiveId.split(":")[1].split(".")[0];

const contractFor = (track: Track, objectiveIds: string[]): Contract => ({
  id: "c1",
  track,
  objectiveIds,
  scopes: [],
  depth: 1,
  phase: "",
  review: false,
  ledgerVersion: 1,
  priorEvidence: [],
});

test("classroomTopics lists the current tier's topics for PY then PE", () => {
  const study = initialStudy(roadmap);
  const topics = classroomTopics(roadmap, study);
  const py = topics.filter((t) => t.track === "PY");
  const pe = topics.filter((t) => t.track === "PE");
  assert.ok(py.length > 0 && pe.length > 0);
  assert.equal(py.length + pe.length, topics.length);
  // Map order: every PY topic comes before any PE topic.
  assert.deepEqual(
    topics.map((t) => t.track),
    [...py, ...pe].map((t) => t.track),
  );
  assert.equal(py[0].id, "T01");
  assert.equal(
    py[0].name,
    "Python implementation, complexity, correctness, and testing",
  );
  const peT05 = pe.find((t) => t.id === "T05");
  assert.equal(peT05?.name, "Component model and local UI state");
  for (const track of ["PY", "PE"] as const) {
    const tier = roadmap.tracks[track].tier;
    const group = track === "PY" ? py : pe;
    const expectedIds = new Set(
      roadmap.tracks[track].objectives
        .filter((o) => o.target >= tier)
        .map((o) => o.id),
    );
    const seen = new Set<string>();
    for (const topic of group) {
      assert.equal(topic.depth, tier);
      assert.equal(topic.name, roadmap.tracks[track].topics[topic.id]);
      assert.ok(topic.objectives.length > 0);
      for (const o of topic.objectives) {
        assert.equal(topicIdOf(o.id), topic.id);
        assert.ok(o.id.startsWith(`${track}:`));
        assert.equal(typeof o.description, "string");
        assert.ok(o.description.length > 0);
        assert.ok(o.description.length <= 300);
        seen.add(o.id);
      }
    }
    assert.deepEqual(seen, expectedIds);
  }
});

test("classroomTopics uses the live learner's tier as depth and drops shallower objectives", () => {
  const study = initialStudy(roadmap, "live");
  study.learner!.tracks.PE.tier = 3;
  const topics = classroomTopics(roadmap, study);
  const pe = topics.filter((t) => t.track === "PE");
  const py = topics.filter((t) => t.track === "PY");
  assert.ok(pe.length > 0);
  assert.ok(pe.every((t) => t.depth === 3));
  assert.ok(py.every((t) => t.depth === study.learner!.tracks.PY.tier));
  const targets = new Map(
    roadmap.tracks.PE.objectives.map((o) => [o.id, o.target]),
  );
  for (const o of pe.flatMap((t) => t.objectives))
    assert.ok((targets.get(o.id) ?? 0) >= 3, o.id);
});

test("classroomTopics clips long scopes to 300 characters", () => {
  const long: Roadmap = structuredClone(roadmap);
  const first = long.tracks.PY.objectives[0];
  first.scope = "x".repeat(450);
  const topics = classroomTopics(long, initialStudy(long));
  const objective = topics[0].objectives.find((o) => o.id === first.id);
  assert.equal(objective?.description, "x".repeat(300));
});

test("contractTopic maps the first objective id to its topic", () => {
  const study = initialStudy(roadmap);
  const topic = contractTopic(
    roadmap,
    study,
    contractFor("PE", ["PE:T05.1", "PE:T06.1"]),
  );
  assert.ok(topic);
  assert.equal(topic.track, "PE");
  assert.equal(topic.id, "T05");
  assert.equal(topic.name, "Component model and local UI state");
  assert.equal(topic.depth, 1);
  assert.ok(topic.objectives.length > 0);
  assert.ok(topic.objectives.every((o) => topicIdOf(o.id) === "T05"));
  assert.ok(topic.objectives.some((o) => o.id === "PE:T05.1"));
  assert.ok(topic.objectives.every((o) => o.description.length > 0));
  const listed = classroomTopics(roadmap, study).find(
    (t) => t.track === "PE" && t.id === "T05",
  );
  assert.deepEqual(topic, { ...listed, depth: 1 });
  const deeper = contractTopic(roadmap, study, {
    ...contractFor("PE", ["PE:T05.1"]),
    depth: 3,
  });
  assert.equal(deeper?.depth, 3);
  const py = contractTopic(roadmap, study, contractFor("PY", ["PY:T02.1"]));
  assert.equal(py?.track, "PY");
  assert.equal(py?.id, "T02");
  assert.equal(py?.name, "Arrays, strings, matrices, and direct scans");
});

test("contractTopic returns undefined without objective ids or for an unknown topic", () => {
  const study = initialStudy(roadmap);
  assert.equal(contractTopic(roadmap, study, contractFor("PE", [])), undefined);
  assert.equal(
    contractTopic(roadmap, study, contractFor("PE", ["PE:T99.1"])),
    undefined,
  );
  assert.equal(
    contractTopic(roadmap, study, contractFor("PE", ["nonsense"])),
    undefined,
  );
  assert.equal(
    contractTopic(
      roadmap,
      study,
      contractFor("XX" as unknown as Track, ["PE:T05.1"]),
    ),
    undefined,
  );
});

const profile = (level: 0 | 1 | 2 | 3): TopicProfile => ({
  summary: "s",
  level,
  knows: [],
  gaps: [],
  misconceptions: [],
  focus: "f",
});
const tsStudy = async () => {
  const r = await parseRoadmapDocument(tsRoadmapText());
  return { r, study: initialStudy(r, "live") };
};
const proveTopic = (
  r: Roadmap,
  study: ReturnType<typeof initialStudy>,
  topic: string,
) => {
  for (const o of r.tracks.TS!.objectives.filter((x) =>
    x.id.startsWith(`TS:${topic}.`),
  )) {
    const states = study.learner!.cells[o.id].states;
    for (const d of [0, 1]) if (states[d] !== "—") states[d] = "P";
  }
};

test("classroomTopics lists the first three untaught TS topics after PY and PE", async () => {
  const { r, study } = await tsStudy();
  const order = r.tracks.TS!.order!;
  const ts = () => classroomTopics(r, study).filter((t) => t.track === "TS");
  assert.deepEqual(
    ts().map((t) => t.id),
    order.slice(0, 3),
  );
  const all = classroomTopics(r, study).map((t) => t.track);
  assert.deepEqual(
    all,
    [...all].sort((a, b) => "PY PE TS".indexOf(a) - "PY PE TS".indexOf(b)),
  );
  assert.equal(ts()[0].name, r.tracks.TS!.topics[order[0]]);
  assert.equal(ts()[0].depth, 1);
  assert.ok(
    ts()[0].objectives.every((o) => o.id.startsWith(`TS:${order[0]}.`)),
  );
  // A taught topic drops out and the window slides by one.
  proveTopic(r, study, order[0]);
  assert.deepEqual(
    ts().map((t) => t.id),
    order.slice(1, 4),
  );
  // D1 done but not D2: the topic is offered at D2.
  for (const o of r.tracks.TS!.objectives.filter((x) =>
    x.id.startsWith(`TS:${order[1]}.`),
  ))
    study.learner!.cells[o.id].states[1] = "—" as never;
  const states = r.tracks
    .TS!.objectives.filter((x) => x.id.startsWith(`TS:${order[1]}.`))
    .map((o) => o.id);
  for (const id of states) study.learner!.cells[id].states[0] = "P";
  study.learner!.cells[states[0]].states[1] = "N" as never;
  const second = ts().find((t) => t.id === order[1])!;
  assert.equal(second.depth, 2);
});

test("a roadmap without TS has no TS classroom topics", () => {
  const topics = classroomTopics(roadmap, initialStudy(roadmap));
  assert.equal(topics.filter((t) => (t.track as string) === "TS").length, 0);
});

test("TS is teach-first unless the learner's profile says level 3", async () => {
  const { r, study } = await tsStudy();
  const order = r.tracks.TS!.order!;
  const first = { track: "TS" as const, id: order[0] };
  assert.equal(isTeachFirst(r, study, first), true);
  assert.equal(isTeachFirst(r, study, { track: "PY", id: "T01" }), false);
  assert.equal(needsClassFirst(undefined, undefined, undefined, true), true);
  assert.equal(needsClassFirst(rating(3), undefined, undefined, true), true);
  assert.equal(needsClassFirst(rating(2), deck(), profile(2), true), true);
  // Level 3 checks first; a finished class never asks again.
  assert.equal(needsClassFirst(undefined, undefined, profile(3), true), false);
  assert.equal(
    needsClassFirst(undefined, deck("2026-01-02"), undefined, true),
    false,
  );
  // Without teach-first the old rule is unchanged.
  assert.equal(needsClassFirst(rating(2), undefined, profile(2)), false);
  assert.equal(needsClassFirst(rating(1), undefined, undefined, false), true);
  proveTopic(r, study, order[0]);
  assert.equal(isTeachFirst(r, study, first), false);
});

test("contractTopic resolves a TS contract", async () => {
  const { r, study } = await tsStudy();
  const order = r.tracks.TS!.order!;
  const c = contractFor("TS" as unknown as Track, [`TS:${order[1]}.1`]);
  const topic = contractTopic(r, study, c);
  assert.ok(topic);
  assert.equal(topic.track, "TS");
  assert.equal(topic.id, order[1]);
  assert.equal(topic.name, r.tracks.TS!.topics[order[1]]);
  assert.ok(topic.objectives.some((o) => o.id === `TS:${order[1]}.1`));
  assert.deepEqual(
    topic,
    classroomTopics(r, study).find(
      (t) => t.track === "TS" && t.id === order[1],
    ),
  );
  // The pinned roadmap has no TS, so the same contract resolves to nothing.
  assert.equal(contractTopic(roadmap, initialStudy(roadmap), c), undefined);
});

test("contractTopic finds a topic the track tier has moved past", () => {
  const study = initialStudy(roadmap, "live");
  const peTargets = new Map<string, number>();
  for (const o of roadmap.tracks.PE.objectives) {
    const id = topicIdOf(o.id);
    peTargets.set(id, Math.max(peTargets.get(id) ?? 0, o.target));
  }
  const shallow = [...peTargets].find(([, max]) => max >= 1 && max < 4);
  assert.ok(shallow, "a PE topic whose objectives stop below D4");
  study.learner!.tracks.PE.tier = 4;
  // The listing at the track tier drops that topic ...
  assert.equal(
    classroomTopics(roadmap, study).some(
      (t) => t.track === "PE" && t.id === shallow[0],
    ),
    false,
  );
  // ... but a D1 contract on it still resolves, built at the contract depth.
  const id = roadmap.tracks.PE.objectives.find(
    (o) => topicIdOf(o.id) === shallow[0],
  )!.id;
  const topic = contractTopic(roadmap, study, contractFor("PE", [id]));
  assert.ok(topic);
  assert.equal(topic.id, shallow[0]);
  assert.equal(topic.depth, 1);
  assert.ok(topic.objectives.some((o) => o.id === id));
});
