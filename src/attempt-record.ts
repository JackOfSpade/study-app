/**
 * What the learner has tried on one topic, read from the saved ledger and
 * grouped by facet, for the classroom and the cheat sheets. Pure and read-only:
 * it is never evidence and writes nothing (docs/LEARNING_PATH.md).
 */
import { scopeKey } from "./learning-model";
import type { LearnerLedger, LearningEvidence } from "./learning-model";
import type { Roadmap } from "./model";

export interface AttemptPoint {
  objectiveId: string;
  depth: number;
  facet: string;
  text: string;
  seen: number;
  latestRationale?: string;
}
export interface AttemptRecord {
  topic: string;
  updatedAt: string;
  solid: AttemptPoint[];
  improving: AttemptPoint[];
  stuck: AttemptPoint[];
  lastFailureAt?: string;
}

const RATIONALE_LIMIT = 300;
const clip = (text: string) =>
  text.length > RATIONALE_LIMIT ? text.slice(0, RATIONALE_LIMIT) : text;

/** "PY:T05.2" belongs to topic "PY:T05". */
const topicKeyOf = (objectiveId: string) => {
  const [track, rest = ""] = objectiveId.split(":");
  return `${track}:${rest.split(".")[0]}`;
};

const weight = (e: LearningEvidence) =>
  e.outcome === "independent" ? 0 : e.assistance === "hinted" ? 1 : 2;

type Kind = "solid" | "improving" | "stuck";
function classify(group: LearningEvidence[]): { kind: Kind; seen: number } {
  const latest = group[group.length - 1];
  const nonIndependent = group.filter((e) => e.outcome !== "independent");
  const seen = nonIndependent.length;
  if (latest.outcome === "independent") {
    if (!seen) return { kind: "solid", seen };
    const first = group.findIndex((e) => e.outcome === "independent");
    const missedAfterFirst = group
      .slice(first + 1)
      .some((e) => e.outcome !== "independent");
    const confirmed = first < group.length - 1 && !missedAfterFirst;
    return { kind: confirmed ? "solid" : "improving", seen };
  }
  const earlier = group.slice(0, -1);
  if (
    latest.assistance === "hinted" &&
    earlier.some((e) => e.assistance === "given")
  )
    return { kind: "improving", seen };
  if (
    earlier.some(
      (e) => e.outcome !== "independent" && weight(e) > weight(latest),
    )
  )
    return { kind: "improving", seen };
  return { kind: "stuck", seen };
}

/** The attempt record of topic `topicKey` ("PY:T05"), or undefined when the
 * ledger holds no evidence for it. */
export function buildAttemptRecord(
  r: Roadmap,
  l: LearnerLedger,
  topicKey: string,
): AttemptRecord | undefined {
  void r;
  const inTopic = l.evidence
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => topicKeyOf(e.objectiveId) === topicKey)
    .sort((a, b) => a.e.at.localeCompare(b.e.at) || a.index - b.index)
    .map(({ e }) => e);
  if (!inTopic.length) return undefined;

  const groups = new Map<string, LearningEvidence[]>();
  for (const e of inTopic) {
    const key = JSON.stringify([e.objectiveId, e.depth, e.facet]);
    const group = groups.get(key);
    if (group) group.push(e);
    else groups.set(key, [e]);
  }

  const record: AttemptRecord = {
    topic: topicKey,
    updatedAt: inTopic[inTopic.length - 1].at,
    solid: [],
    improving: [],
    stuck: [],
  };
  for (const group of groups.values()) {
    const latest = group[group.length - 1];
    const { kind, seen } = classify(group);
    const facets = l.scopes[scopeKey(latest.objectiveId, latest.depth)]?.facets;
    const point: AttemptPoint = {
      objectiveId: latest.objectiveId,
      depth: latest.depth,
      facet: latest.facet,
      text:
        facets?.find((f) => f.id === latest.facet)?.description || latest.facet,
      seen,
    };
    if (latest.rationale) point.latestRationale = clip(latest.rationale);
    record[kind].push(point);
  }
  for (const e of inTopic)
    if (e.outcome === "assisted" || e.outcome === "contradicted")
      record.lastFailureAt = e.at;
  return record;
}
