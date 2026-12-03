import { effectiveTarget, studyFocus } from "./career-profile";
import { roadmapTrack, type TrackId } from "./tracks";
import { peDependencies, peMissingTsTopics } from "./roadmap-ts";
import type { KnowledgeGapRecord } from "./knowledge-probe";
import type { LearningEvidence } from "./learning-model";
import type { Roadmap, StudyState } from "./model";

type StudyCheckpointStatus =
  "verified" | "gap" | "unassessed" | "partial" | "recheck";

interface StudyCheckpoint {
  id: string;
  /** The curriculum wording; no generated claim about the learner's ability. */
  scope: string;
  label: string;
  status: StudyCheckpointStatus;
  /** Current-depth terminal observations, separate from formal credit. */
  gaps: { id: string; description: string; statement: string }[];
  /** Saved assessment facts supporting the current facet outcomes, if any. */
  evidence: {
    id: string;
    facet: string;
    outcome: string;
    rationale: string;
    at: string;
  }[];
  sourceRefs: string;
}

/** The depth and objectives a track requires at its current (or a given) tier. */
function trackRequirements(
  r: Roadmap,
  s: StudyState,
  track: TrackId,
  tierOverride?: number,
) {
  const live = s.profile === "live";
  const state = live ? s.learner?.tracks[track] : undefined;
  // A review can display its issued depth without changing the track's tier.
  const roadmapSide = roadmapTrack(r, track);
  const tier = tierOverride ?? state?.tier ?? roadmapSide.tier;
  const objectives = roadmapSide.objectives.filter(
    (o) => effectiveTarget(o, studyFocus(s)) >= tier,
  );
  return { live, state, tier, objectives };
}

/** Current-tier requirements only; practice observes imported credit, never adds it. */
export function studyTrackProgress(
  r: Roadmap,
  s: StudyState,
  track: TrackId,
  tierOverride?: number,
) {
  const { live, state, tier, objectives } = trackRequirements(
    r,
    s,
    track,
    tierOverride,
  );
  // Scan retained history once per view, rather than once per checkpoint.
  // These indexes are local so edits, withdrawals and profile changes are
  // reflected immediately without maintaining another saved/cache version.
  const gapsByObjective = new Map<string, KnowledgeGapRecord[]>();
  for (const gap of s.knowledgeGaps ?? []) {
    if (gap.resolved || gap.track !== track || gap.depth !== tier) continue;
    for (const id of new Set(gap.objectiveIds)) {
      const rows = gapsByObjective.get(id) ?? [];
      rows.push(gap);
      gapsByObjective.set(id, rows);
    }
  }
  const evidenceByObjective = new Map<string, LearningEvidence[]>();
  for (const entry of live ? (s.learner?.evidence ?? []) : []) {
    if (entry.depth !== tier) continue;
    const rows = evidenceByObjective.get(entry.objectiveId) ?? [];
    rows.push(entry);
    evidenceByObjective.set(entry.objectiveId, rows);
  }
  const checkpoints: StudyCheckpoint[] = objectives.map((o) => {
    const cell = live ? s.learner?.cells[o.id] : undefined;
    const status = live ? cell?.states[tier - 1] : o.cells[tier - 1];
    const facetPrefix = `D${tier}:`;
    const facets = new Map(
      Object.entries(cell?.facets ?? {})
        .filter(([key]) => key.startsWith(facetPrefix))
        .map(([key, facet]) => [key.slice(facetPrefix.length), facet]),
    );
    const gaps = (gapsByObjective.get(o.id) ?? []).map((gap) => ({
      id: gap.id,
      description: gap.facet.description,
      statement: gap.statement,
    }));
    const contradicted = [...facets].some(
      ([, facet]) => facet.outcome === "contradicted",
    );
    const partial = [...facets].some(([, facet]) =>
      ["independent", "assisted"].includes(facet.outcome),
    );
    const evidence = (evidenceByObjective.get(o.id) ?? [])
      .filter((e) => {
        const facet = facets.get(e.facet);
        return facet?.outcome === e.outcome && facet.evidenceIds.includes(e.id);
      })
      .map(({ id, facet, outcome, rationale, at }) => ({
        id,
        facet,
        outcome,
        rationale,
        at,
      }));
    return {
      id: o.id,
      scope: o.scope,
      label: o.scope,
      // A probe observation never grants or withdraws verified curriculum
      // credit. Retain an open observation alongside P until assessment.
      status:
        status === "P"
          ? "verified"
          : status === "R"
            ? "recheck"
            : gaps.length || contradicted
              ? "gap"
              : status === "G" || partial
                ? "partial"
                : "unassessed",
      gaps,
      evidence,
      sourceRefs: live ? (cell?.sourceRefs ?? o.refs) : o.refs,
    };
  });
  const checkpointsByTopic = new Map<string, StudyCheckpoint[]>();
  for (const checkpoint of checkpoints) {
    const id = checkpoint.id.split(":")[1].split(".")[0];
    const members = checkpointsByTopic.get(id) ?? [];
    members.push(checkpoint);
    checkpointsByTopic.set(id, members);
  }
  const topics = [...checkpointsByTopic].map(([id, members]) => ({
    id,
    name: roadmapTrack(r, track).topics[id] ?? id,
    passed: members.filter((o) => o.status === "verified").length,
    total: members.length,
    checkpoints: members,
  }));
  return {
    tier,
    passed: checkpoints.filter((o) => o.status === "verified").length,
    total: objectives.length,
    topics,
    queue: state?.queue ?? s.queues[track] ?? [],
  };
}

/** The learner's state of an objective at a depth: the ledger for a live
 * record, the roadmap's own cell otherwise. */
const cellAt = (
  s: StudyState,
  o: { id: string; cells: string[] },
  depth: number,
): string =>
  (s.profile === "live"
    ? s.learner?.cells[o.id]?.states[depth - 1]
    : undefined) ??
  o.cells[depth - 1] ??
  "—";

const topicOf = (id: string) => id.split(":")[1].split(".")[0];

interface TsDepthCount {
  passed: number;
  /** Objectives that require the depth (a cell of "—" does not). */
  total: number;
}

export interface TsTopicProgress {
  id: string;
  name: string;
  d1: TsDepthCount;
  d2: TsDepthCount;
  d3: TsDepthCount;
  /** Every required objective is P at D1 and at D2. */
  taught: boolean;
  /** The first untaught topic in curriculum order. */
  current: boolean;
  /** Not taught, but some D1 or D2 work has begun. */
  started: boolean;
  objectives: { id: string; scope: string }[];
}

/** The TypeScript path: its topics in curriculum order with D1/D2/D3 counts.
 * Empty when the roadmap has no TS part. Pure; reads nothing it does not get. */
export function tsTrackProgress(r: Roadmap, s: StudyState) {
  const ts = r.tracks.TS;
  if (!ts) return { topics: [] as TsTopicProgress[], allTaught: false };
  const byTopic = new Map<string, typeof ts.objectives>();
  for (const o of ts.objectives) {
    const rows = byTopic.get(topicOf(o.id)) ?? [];
    rows.push(o);
    byTopic.set(topicOf(o.id), rows);
  }
  const order = ts.order ?? [...byTopic.keys()];
  const topics: TsTopicProgress[] = order
    .filter((id) => byTopic.has(id))
    .map((id) => {
      const members = byTopic.get(id)!;
      const count = (depth: number): TsDepthCount => {
        const needed = members.filter((o) => cellAt(s, o, depth) !== "—");
        return {
          passed: needed.filter((o) => cellAt(s, o, depth) === "P").length,
          total: needed.length,
        };
      };
      const d1 = count(1),
        d2 = count(2);
      const taught = d1.passed === d1.total && d2.passed === d2.total;
      return {
        id,
        name: ts.topics[id] ?? id,
        d1,
        d2,
        d3: count(3),
        taught,
        current: false,
        started:
          !taught &&
          members.some((o) =>
            [1, 2].some((d) => ["P", "G", "R"].includes(cellAt(s, o, d))),
          ),
        objectives: members.map((o) => ({ id: o.id, scope: o.scope })),
      };
    });
  const first = topics.find((t) => !t.taught);
  if (first) first.current = true;
  return { topics, allTaught: !first };
}

/** Whether TS topic `topic` is proven at `depth` (every required objective P). */
function tsTopicReached(
  r: Roadmap,
  s: StudyState,
  topic: string,
  depth: number,
) {
  return (r.tracks.TS?.objectives ?? [])
    .filter((o) => topicOf(o.id) === topic)
    .every((o) => cellAt(s, o, depth) === "—" || cellAt(s, o, depth) === "P");
}

/** Names of the TS topics that gated objectives of PE topic `peTopic` are still
 * waiting for at the PE tier shown, in curriculum order. Empty when nothing is
 * gated or nothing waits. The rule itself is the scheduler's
 * (peMissingTsTopics); only the cell source differs. */
export function peWaitingForTs(
  r: Roadmap,
  s: StudyState,
  peTopic: string,
  tier: number,
): string[] {
  const ts = r.tracks.TS;
  if (!ts) return [];
  const deps = peDependencies(r);
  const waiting = new Set<string>();
  for (const o of r.tracks.PE.objectives) {
    if (topicOf(o.id) !== peTopic || effectiveTarget(o, studyFocus(s)) < tier)
      continue;
    for (const t of peMissingTsTopics(deps[o.id], tier, (topic, depth) =>
      tsTopicReached(r, s, topic, depth),
    ))
      waiting.add(t);
  }
  return (ts.order ?? [...waiting])
    .filter((t) => waiting.has(t))
    .map((t) => ts.topics[t] ?? t);
}
