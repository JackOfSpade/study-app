import {
  FACET_ID,
  isFinalTarget,
  scopeKey,
} from "../scripts/lib/scope-ids.mjs";
import type { Provider, Contract } from "./model";
import type { TrackId } from "./tracks";

export { isFinalTarget, scopeKey };
export type CellState = "U" | "G" | "P" | "R" | "—";
export interface ScopeDefinition {
  id: string;
  objectiveId: string;
  depth: number;
  sourceScope: string;
  facets: { id: string; description: string }[];
}
export interface FacetProof {
  outcome: "independent" | "assisted" | "unknown" | "contradicted";
  /** For an assisted facet: answered after a hint, or given the step. */
  assistance?: "hinted" | "given";
  evidenceIds: string[];
  updatedAt: string;
}
export interface HistoricalFacetMapping {
  scopeId: string;
  facet: string;
  sourceHash: string;
  evidenceIds: string[];
  outcome: FacetProof["outcome"];
  rationale: string;
  /** Exact source observation excerpt required for an independent part of a MIXED row. */
  sourceExcerpts?: Record<string, string>;
}
interface HistoricalFacetReview extends HistoricalFacetMapping {
  assessmentId: string;
  reviewedAt: string;
}
interface LearningCell {
  states: CellState[];
  proofs: Record<string, string[]>;
  facets: Record<string, FacetProof>;
  sourceRefs: string;
}
interface FinalProgress {
  kind: "transfer" | "integration";
  status: CellState;
  proofs: Record<string, string[]>;
  facets: Record<string, FacetProof>;
  sourceRefs: string;
}
export const reviewSignature = (record: ReviewRecord | undefined) =>
  JSON.stringify(
    Object.entries(record ?? {})
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
/** The track an objective or requirement id belongs to. */
export const trackOf = (id: string): TrackId =>
  id.startsWith("PY:") ? "PY" : id.startsWith("TS:") ? "TS" : "PE";
export function learningProgress(
  l: LearnerLedger,
  id: string,
): LearningCell | FinalProgress {
  const p = l.cells[id] ?? l.finalProgress?.[id];
  if (!p) throw Error(`Missing learning progress ${id}`);
  return p;
}
export function progressStatus(p: LearningCell | FinalProgress, depth: number) {
  return "states" in p ? p.states[depth - 1] : p.status;
}
export function setProgressStatus(
  p: LearningCell | FinalProgress,
  depth: number,
  status: CellState,
) {
  if ("states" in p) p.states[depth - 1] = status;
  else p.status = status;
}
export interface ReviewRecord {
  objectiveId: string;
  depth: number;
  due: string;
  stage: number;
  lastIndependentAt?: string;
  lastIndependentDate?: string;
  sequence?: string;
  verifiedReviews: number;
}
/** Original delayed-review transactions remain immutable after correction. */
export interface RetentionEvent {
  scopeId: string;
  assessmentId: string;
  attemptId: string;
  at: string;
  evidenceIds: string[];
  before: ReviewRecord;
  after: ReviewRecord;
}
export interface LearningEvidence {
  provider?: Provider | "test-fixture";
  id: string;
  attemptId: string;
  encounter: string;
  objectiveId: string;
  depth: number;
  facet: string;
  outcome: FacetProof["outcome"];
  assistance?: "hinted" | "given";
  artifactSequences: number[];
  helpMessageIds: string[];
  at: string;
  observedAt?: string;
  execution: "not-run" | "executed";
  rationale: string;
}
export interface LearningAttempt {
  id: string;
  session: string;
  encounter: string;
  contract: Contract;
  status:
    | "in-progress"
    | "served"
    | "interrupted"
    | "suspended"
    | "externally-resolved";
  externalResolution?: {
    adoptionId: string;
    canonicalHash: string;
    sourceRow: string;
    disposition: string;
    humanCutoff: number;
    assessedHumanSequences: number[];
    at: string;
  };
  startedAt: string;
  lap?: number;
  endedAt?: string;
  parentAttempt?: string;
}
export type CareerFocus = "product-feature-owner" | "full";
/** Why and when an early recheck was asked for. */
export interface RecheckRequest {
  at: string;
  reason: string;
}
/** The planner's route through the path: topic keys in order (finished ones
 * first), the topics to test before teaching, when it was planned and the
 * sentence that told the learner what changed. Never evidence. */
export interface PathRoute {
  order: string[];
  testFirst: string[];
  at: string;
  change?: string;
}
export interface TrackState {
  tier: number;
  cleared: number;
  phase: string;
  queue: string[];
  lap: number;
  suspended: { tier: number; phase: string; queue: string[]; lap?: number }[];
}
export interface LearnerLedger {
  retentionHistory?: RetentionEvent[];
  identifierCounters?: import("./roadmap-identifiers").IdentifierCounters;
  roadmapAdoptions?: import("./roadmap-adoption-types").RoadmapAdoptionReceipt[];
  environmentEvidence?: import("./environment-status").EnvironmentEvidence[];
  /** Adopted curriculum parts the pinned source does not carry. The part is
   * the exact adopted text; the digest is its curriculum block's SHA-256. */
  extensions?: { TS?: { part: string; digest: string } };
  schema: 1;
  mode: "live" | "test";
  sourceHash: string;
  version: number;
  cycle: number;
  cycleOffset?: number;
  /** Completed human questions; scheduling only, never proof or a served visit. */
  studyTurnPosition?: number;
  careerFocus?: CareerFocus;
  /** The learning path overlay: when it started and the completion mark (ISO
   * time) of each step key. Scheduling only, never evidence. */
  learningPath?: {
    startedAt: string;
    completed: Record<string, string>;
    /** The adaptive route (docs/LEARNING_PATH.md §9); scheduling only. */
    route?: PathRoute;
    /** Early rechecks asked for a finished topic that has faded (a class had
     * to detour into it, docs/LEARNING_PATH.md §3), by topic key. Scheduling
     * only: Start next serves that topic's ordinary recheck early, and the
     * request is met once a recheck on the topic is answered after `at`. */
    rechecks?: Record<string, RecheckRequest>;
    /** When the path started fresh: questions left unfinished from before
     * the path were discarded, once (docs/LEARNING_PATH.md §2). */
    freshStartAt?: string;
    /** The FRESH_START version that last ran; absent before version 2. */
    freshStart?: number;
  };
  /** The full-profile PE cursor saved while a role focus is active. */
  careerFullTrack?: TrackState;
  /** A formal contract issued before a focus switch, valid at this ledger version. */
  careerCarryover?: { ledgerVersion: number; contract: Contract };
  cells: Record<string, LearningCell>;
  finalProgress?: Record<string, FinalProgress>;
  historicalReviews?: HistoricalFacetReview[];
  scopes: Record<string, ScopeDefinition>;
  verifiedScopes: string[];
  tracks: { PY: TrackState; PE: TrackState; TS?: TrackState };
  /** Primary visits since the TS track existed; only with a TS track. */
  tsTurn?: number;
  /** Alternates PY and PE on the breadth turns of the TS teaching phase. */
  tsBreadthTurn?: number;
  reviews: Record<string, ReviewRecord>;
  sessions: {
    id: string;
    status: "imported" | "open" | "closed" | "INTERRUPTED_AT_LAST_SAVE";
    startedAt?: string;
  }[];
  currentSession?: string;
  attempts: LearningAttempt[];
  evidence: LearningEvidence[];
  receipts: Record<
    string,
    { signature: string; version: number; evidenceIds: string[] }
  >;
  continuations: {
    attemptId: string;
    encounter: string;
    objectiveIds: string[];
    depth: number;
    at: string;
  }[];
}

/** A continuation family consumes one visit, while retaining every attempt. */
export function learningAttemptRoot(
  l: LearnerLedger,
  attempt: LearningAttempt,
) {
  const seen = new Set<string>();
  while (attempt.parentAttempt) {
    if (seen.has(attempt.id)) throw Error("Cyclic learning continuation");
    seen.add(attempt.id);
    const parent = l.attempts.find((a) => a.id === attempt.parentAttempt);
    if (!parent) throw Error("Missing learning continuation parent");
    attempt = parent;
  }
  return attempt.id;
}

/** A served or externally resolved attempt: no longer active work. */
export const attemptClosed = (a: Pick<LearningAttempt, "status">) =>
  a.status === "served" || a.status === "externally-resolved";
export function servedLearningAttempts(l: LearnerLedger) {
  const seen = new Set<string>();
  return l.attempts
    .filter((a) => a.status === "served")
    .sort((a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? ""))
    .filter((a) => {
      const root = learningAttemptRoot(l, a);
      if (seen.has(root)) return false;
      seen.add(root);
      return true;
    });
}

export const studyRatioPosition = (s: {
  cycle: number;
  cycleOffset?: number;
  studyTurnPosition?: number;
}) => s.studyTurnPosition ?? (s.cycle + (s.cycleOffset ?? 0)) % 3;

/** Which study track each position of the PY/PE/PE study ratio serves. */
export const STUDY_RATIO = ["PY", "PE", "PE"] as const;
export const ratioTrack = (s: Parameters<typeof studyRatioPosition>[0]) =>
  STUDY_RATIO[studyRatioPosition(s)];
/** Human edits, reasoning, tests and executions: the learner's own work. */
export const isHumanWork = (h: { author: string; kind: string }) =>
  h.author === "human" &&
  ["edit", "reasoning", "test", "execution"].includes(h.kind);
/** History kinds that count as human-authored technical work. */
export const HUMAN_TECHNICAL_KINDS: readonly string[] = [
  "edit",
  "reasoning",
  "test",
];

export const FACET_OUTCOMES: readonly FacetProof["outcome"][] = [
  "independent",
  "assisted",
  "unknown",
  "contradicted",
];
/**
 * Shape checks shared by every facet mapping (historical, imported): a known
 * facet of the scope, a valid outcome, a bounded rationale and a bounded,
 * duplicate-free evidence list. Source-specific evidence rules stay with the
 * caller.
 */
export function facetMappingShapeValid(
  definition: ScopeDefinition | undefined,
  m: {
    facet: string;
    outcome: string;
    rationale?: string;
    evidenceIds: unknown;
  },
): boolean {
  return (
    !!definition &&
    definition.facets.some((f) => f.id === m.facet) &&
    (FACET_OUTCOMES as readonly string[]).includes(m.outcome) &&
    !!m.rationale?.trim() &&
    m.rationale.length <= 1500 &&
    Array.isArray(m.evidenceIds) &&
    m.evidenceIds.length > 0 &&
    m.evidenceIds.length <= 20 &&
    new Set(m.evidenceIds).size === m.evidenceIds.length
  );
}
/**
 * Facet list rules shared by generated and imported scope definitions: 1 to 40
 * facets, unique stable ids, non-empty descriptions. `importedText` adds the
 * bounds an uploaded file must respect (length, no line breaks or fences).
 */
export function scopeFacetsValid(
  facets: unknown,
  importedText = false,
): facets is ScopeDefinition["facets"] {
  return (
    Array.isArray(facets) &&
    facets.length > 0 &&
    facets.length <= 40 &&
    new Set(facets.map((f) => f?.id)).size === facets.length &&
    facets.every(
      (f) =>
        !!f &&
        typeof f.id === "string" &&
        FACET_ID.test(f.id) &&
        typeof f.description === "string" &&
        !!f.description.trim() &&
        (!importedText ||
          (f.description.length <= 500 && !/[\r\n]|```/.test(f.description))),
    )
  );
}
