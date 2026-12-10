import { roadmapTrack } from "./tracks";
import { fnv1a } from "./hash";
import {
  helpGateProblem,
  unlockedHelp,
  validHelp,
  withAssistedFluency,
} from "../scripts/lib/help-gate.mjs";
import {
  closesPart,
  composePrompt,
  partReplyProblem,
  partsProblem,
  stagedParts,
} from "../scripts/lib/question-parts.mjs";
import {
  boardReplyProblem,
  drawingAnswerProblem,
  isEmptyBoardChange,
  withoutUndrawnCredit,
} from "../scripts/lib/board-answer.mjs";
import { FIGURE_OPS, normalizeChange } from "../scripts/lib/board-schema.mjs";
import type { BoardDrawing } from "../scripts/lib/board-schema.mjs";
import {
  applyTutorBoard,
  boardPayload,
  drawingRequired,
  historyText,
  partHasDrawing,
  prepareDrawing,
} from "./board-state";
import { drawingThumbElements } from "./board-panel";
import {
  drawingAttachments,
  pictureRefs,
  putDrawingImage,
  renderDrawingPng,
} from "./drawing-images";
import { sha256 } from "./digest";
import { requestStage } from "./question-parts";
import { completionVerdict, FEEDBACK_LIMIT } from "./completion-verdict";
import { briefError, studyEvent } from "./study-events";
import { careerScopeGuidance, studyFocus } from "./career-profile";
import {
  type KnowledgeGapRecord,
  knowledgeProbeContext,
  parseProbeReply,
  probeRecordsForTrack,
  concessionFeedback,
  encounterProbeContract,
  knowledgeRef,
  probeFacets,
  recordGapReview,
  recordProbeTurn,
  reconcileKnowledgeGaps,
  reviewContract,
  TERMINAL_DIALOGUE_FORMAT,
  TERMINAL_DIALOGUE_INSTRUCTION,
  TERMINAL_REVIEW_FORMAT,
  TERMINAL_REVIEW_INSTRUCTION,
} from "./knowledge-probe";
import {
  bridgeRequest as request,
  isInterruption,
  status,
} from "./bridge-client";
import { isRecord } from "./records";
export { checkBridge, status, type BridgeStatus } from "./bridge-client";
import { browserSteps } from "../scripts/browser-runner/spec.mjs";
import {
  beginVisit,
  countStudyTurn,
  eligible,
  finishVisit,
} from "./curriculum";
import { reviewEnvironment } from "./environment-review";
import { executionEvidence } from "./execution";
import { trackProgressContext } from "./imported-proof";
import {
  encounterKey,
  initialLearner,
  interruptLearningAttempt,
  registerScopes,
} from "./learner";
import {
  type Provider,
  type Contract,
  type Encounter,
  type StudyRecord,
  type Message,
  type Problem,
  type Roadmap,
  type Submission,
  allEncounters,
  nextSeq,
  isProvider,
} from "./model";
import { reconcileRoadmap } from "./roadmap-adoption";
import { settleTutorRequest, supersedeInterrupted } from "./run-learning";
import { assess } from "./learning-assessment";
import {
  recordTopicAssessments,
  topicAssessmentContext,
  validateTopicAssessments,
} from "./topic-assessment";
export { assess } from "./learning-assessment";

/** The stored author of every tutor message, in saved conversations too. */
const TUTOR_AUTHOR = "Terminal AI";
const live = (g: StudyRecord) =>
  g.study.profile === "live" && status().mode !== "development";
const interactiveConnected = (g: StudyRecord) =>
  live(g) ||
  (g.study.profile === "development" && status().mode !== "development");
const activeProvider = (): Provider =>
  status().mode === "development" ? "study-mode" : (status().mode as Provider);
/** Work captured while disconnected is bound to the provider that wrote its
 * question, or to Claude CLI, the only one that can serve it on reconnect. */
const capturedProvider = (problem?: Problem): Provider =>
  status().mode === "claude-cli"
    ? "claude-cli"
    : isProvider(problem?.provenance)
      ? problem.provenance
      : "claude-cli";
/** The private session a tutor request belongs to. */
const privateSession = (g: StudyRecord, e: Encounter) =>
  `${e.runId ?? g.id}/${e.id}/private`;
function validateProblem(
  p: Problem,
  e: Encounter,
  r: Roadmap,
  g: StudyRecord,
  c = eligible(r, g.study),
) {
  if (
    !p ||
    typeof p.prompt !== "string" ||
    p.prompt.length > 30000 ||
    typeof p.title !== "string" ||
    !Array.isArray(p.rubric) ||
    !p.rubric.every((x) => typeof x === "string") ||
    typeof p.starter !== "string" ||
    // A reply without a contract is malformed, not a property-access crash.
    !isRecord(p.contract) ||
    (p.runtime &&
      (!["python", "typescript"].includes(p.runtime.language) ||
        p.contract.depth < 2 ||
        (p.contract.track === "PY" && p.runtime.language !== "python"))) ||
    p.contract.depth !== c.depth ||
    JSON.stringify(p.contract.objectiveIds) !==
      JSON.stringify(c.objectiveIds) ||
    p.contract.track !== c.track ||
    (p.estimatedSolveSeconds !== undefined &&
      !(
        typeof p.estimatedSolveSeconds === "number" &&
        Number.isFinite(p.estimatedSolveSeconds) &&
        p.estimatedSolveSeconds >= 30
      ))
  )
    throw Error(`Invalid or out-of-scope generated problem for ${e.id}`);
  if (
    p.runtime?.environment !== undefined &&
    (p.runtime.environment !== "react" || p.runtime.language !== "typescript")
  )
    throw Error("Invalid generated execution environment");
  if (p.runtime?.steps !== undefined && p.runtime.environment !== "react")
    throw Error("Browser checks require the isolated React environment");
  if (p.runtime?.environment === "react")
    p.runtime.steps = browserSteps(p.runtime.steps);
  // The provider authors the question; scheduler metadata remains local authority.
  // This also prevents a response from stripping preserved historical scope.
  if (
    p.contract.ledgerVersion !== c.ledgerVersion ||
    p.contract.review !== c.review ||
    (p.contract.kind ?? "checkpoint") !== (c.kind ?? "checkpoint") ||
    p.contract.phase !== c.phase
  )
    throw Error(`Stale or altered learning contract for ${e.id}`);
  p.contract = structuredClone(c);
  // A reply names its asks as `parts`; the stored question keeps the whole
  // text in `prompt` and, when there is more than one ask, the staged form.
  const reply = p as Problem & { parts?: unknown };
  const malformed = partsProblem(reply.parts);
  if (malformed)
    throw Error(`Invalid generated problem for ${e.id}: ${malformed}`);
  // Per-part times are the writer's estimate and only measured, so a
  // malformed list is dropped rather than refusing the question.
  const count = Array.isArray(reply.parts) ? reply.parts.length : 1;
  if (
    p.partSolveSeconds !== undefined &&
    !(
      Array.isArray(p.partSolveSeconds) &&
      p.partSolveSeconds.length === count &&
      p.partSolveSeconds.every(
        (t) => typeof t === "number" && Number.isFinite(t) && t > 0,
      )
    )
  )
    delete p.partSolveSeconds;
  // The figure and the drawn parts are likewise optional extras: a change
  // that does not validate, or a malformed list, is dropped and the question
  // is still accepted.
  if (p.board !== undefined) {
    const { change, problems } = normalizeChange(p.board, [], {
      author: "question",
      allowedOps: FIGURE_OPS,
    });
    if (change && !problems.length) p.board = change;
    else delete p.board;
  }
  if (
    p.drawingParts !== undefined &&
    !(
      Array.isArray(p.drawingParts) &&
      p.drawingParts.every(
        (n) => Number.isInteger(n) && n >= 1 && n <= count,
      ) &&
      new Set(p.drawingParts).size === p.drawingParts.length
    )
  )
    delete p.drawingParts;
  delete p.staged;
  if (Array.isArray(reply.parts)) {
    const parts = (reply.parts as string[]).map((part) => part.trim());
    if (parts.length > 1) p.staged = { shared: p.prompt.trim(), parts };
    p.prompt = composePrompt(p.prompt, parts);
  }
  delete reply.parts;
}
const generationCurrent = (g: StudyRecord, e: Encounter, id: string) =>
  g.encounters[e.id] === e &&
  e.generation === id &&
  e.state !== "consumed" &&
  !e.problem;
const QUESTION_GENERATION_POLICY =
  "Diagnose before teaching. Write a standalone question: the prompt, its figure (when it has one) and the part on screen together must supply the essential scenario, interface, implementation, data, timing and business-rule facts needed to answer without using the chat. For classification, list the concrete items to classify and their relevant behavior, lifetime and source without supplying their classifications. For tracing, debugging or critique, supply the relevant code, event sequence or evidence. Distinguish fixed facts from intentional design choices; if the learner may choose an example or an approach, say so explicitly rather than expecting them to infer an unspecified implementation. Ask a bounded task that matches the supplied scenario; never paste a capability statement into an unrelated generic story. Every requirement in the rubric must be visible in the question; do not grade unstated assumptions or add unrelated decisions, unrelated personal history or edge cases the objective does not assess (the learner's own project is the subject where the objective is about it). Before returning the question, check that each part can be answered from the prompt, its figure, that part and the confirmed results of the parts before it and repair missing context without revealing the solution. For D1, keep the learner workspace starter empty; put essential scenario or code-reading material in the prompt without supplying the key explanation, endpoint update, worked result or a leading solution hint. Do not interpret an objective's implementation verb as a D1 implementation requirement. Preserve legitimate prior context and assistance attribution without presenting supplied steps as fresh independent understanding. Use probeRecords: build the question around open gaps inside the eligible scope with the facet they blocked as the apex; only a gap marked reuseInScopeDefinitions may add its exact facet id to scopeDefinitions, and existing stable scope definitions are copied exactly; do not spend the question on established facets unless the scope requires them; re-ask what a closed gap blocked. The prompt is read by the learner: never mention the scheduled scope, objective IDs, tiers, depth, scheduling or that this is a formal visit; ask the question in plain language. Keep it minimal: write the smallest self-contained diagnostic that exercises the objective, with one main problem, and a follow-up only when it tests something the main problem does not. Include only the essential facts, not pasted project context or a full-project audit. For code review, include the actual code under review, including any required helper and its authorization semantics; a prose proposal supports design review only. Prefer short snippets, traces or evidence, and never turn an objective's scope verbs into a D1 implementation task. The visible task and rubric must match, without leaking the solution. An honestly integrative objective may stay integrative on a small feature. A narrow example never establishes unrelated facets or mastery. When payload.previousQuestions is present, write a question that differs from every one of them in scenario, data and wording, while testing the same objective at the same depth.";
const QUESTION_RUNTIME_SUPPORT = {
  scripts: ["python", "typescript"],
  react:
    "Optional D2+ TypeScript runtime: {language:typescript,environment:react,steps:[{kind:click|fill|press|expect-text|expect-count,selector:CSS,...}]}. Single TSX module default-exporting App; only installed React imports, no network, workers or external packages. At most eight bounded interaction/check steps. Runtime errors/DOM checks/preview are observations, never automatic correctness or ENV credit; TSX transpilation is not static TypeScript type checking. Docker runtime must be installed locally.",
};
/** Facets of this contract last answered with help, and how much help. */
export function facetAssistance(
  study: Pick<StudyRecord["study"], "learner">,
  contract: Contract,
) {
  const degrees: Record<string, "hinted" | "given"> = {};
  for (const id of contract.objectiveIds) {
    const progress =
      study.learner?.cells[id] ?? study.learner?.finalProgress?.[id];
    const prefix = `D${contract.depth}:`;
    for (const [key, proof] of Object.entries(progress?.facets ?? {}))
      if (
        key.startsWith(prefix) &&
        proof.outcome === "assisted" &&
        proof.assistance
      )
        degrees[key.slice(prefix.length)] = proof.assistance;
  }
  return Object.keys(degrees).length ? { facetAssistance: degrees } : {};
}
/** Earlier questions sent with a request, each field cut to this length. */
const EARLIER_QUESTIONS = 5;
const SUMMARY_CHARS = 160;
const clip = (text: string, max = SUMMARY_CHARS) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
/** What a question asks, one short line per part. A question worked as one
 * ask is not staged: its ask is the last block of the composed prompt. */
const questionAsks = (problem: Problem) => {
  const parts = stagedParts(problem);
  if (parts) return parts.map((part) => clip(part));
  const blocks = problem.prompt.trim().split(/\n{2,}/);
  const last = blocks.length > 1 ? clip(blocks[blocks.length - 1]) : "";
  return last ? [last] : [];
};
/** How a question is summarised for a later generation request. */
const questionSummary = (problem: Problem) => ({
  title: clip(problem.title, 120),
  opening: clip(problem.staged?.shared ?? problem.prompt),
  asks: questionAsks(problem),
});
/** The questions the learner already replaced on this one, as saved. A
 * damaged entry is left out, never sent. */
const discardedQuestions = (e: Encounter) =>
  (Array.isArray(e.discardedQuestions) ? e.discardedQuestions : []).filter(
    (x) =>
      isRecord(x) &&
      typeof x.title === "string" &&
      typeof x.opening === "string" &&
      Array.isArray(x.asks) &&
      x.asks.every((ask) => typeof ask === "string"),
  );
/** The questions the learner replaced on this one, then the most recent
 * questions already issued on any of this contract's objectives, newest
 * first, so a new one can change scenario and shape of ask.
 * Question text only: never a learner answer or tutor message. Absent when
 * there are none, so a first question's request is unchanged. */
export function earlierQuestions(
  g: StudyRecord,
  contract: Contract,
  current: Encounter,
) {
  const ids = new Set(contract.objectiveIds);
  const issued = allEncounters(g)
    .filter(
      (x) =>
        x !== current &&
        encounterKey(x) !== encounterKey(current) &&
        x.problem &&
        isProvider(x.problem.provenance) &&
        x.problem.contract?.objectiveIds?.some((id) => ids.has(id)),
    )
    .sort(
      (a, b) =>
        (b.problemPresentedSequence ?? -1) - (a.problemPresentedSequence ?? -1),
    )
    .map((x) => questionSummary(x.problem!));
  // A regeneration names the question it replaces as `replaces`; the ones
  // replaced before it are in no other encounter, so they lead this list.
  const earlier = [...discardedQuestions(current), ...issued].slice(
    0,
    EARLIER_QUESTIONS,
  );
  return earlier.length ? { earlierQuestions: earlier } : {};
}
/** The newest saved questions (any run) with the same first objective and
 * depth as this contract, so a new one can differ from every one of them. */
export function previousQuestionsFor(
  g: StudyRecord,
  contract: Contract,
  current: Encounter,
) {
  const first = contract.objectiveIds?.[0];
  const issued = allEncounters(g)
    .filter(
      (x) =>
        x !== current &&
        encounterKey(x) !== encounterKey(current) &&
        x.problem?.contract?.objectiveIds?.[0] === first &&
        x.problem.contract.depth === contract.depth,
    )
    .sort(
      (a, b) =>
        (b.problemPresentedSequence ?? -1) - (a.problemPresentedSequence ?? -1),
    )
    .slice(0, 6)
    .map((x) => ({
      title: x.problem!.title,
      prompt: x.problem!.prompt.slice(0, 600),
    }));
  return issued.length ? { previousQuestions: issued } : {};
}
/** The request for one generated question. */
function generationPayload(
  g: StudyRecord,
  r: Roadmap,
  contract: Contract,
  requestId: string,
  e: Encounter,
) {
  const study = g.study;
  return {
    requestId,
    encounterId: e.id,
    contract,
    ...(contract.codeNote ? { codeNote: contract.codeNote } : {}),
    careerScopeGuidance: careerScopeGuidance(contract, studyFocus(study)),
    generationPolicy: QUESTION_GENERATION_POLICY,
    runtimeSupport: QUESTION_RUNTIME_SUPPORT,
    existingScopeDefinitions: study.learner?.scopes,
    probeRecords: probeRecordsForTrack(g, contract.track, contract),
    ...facetAssistance(study, contract),
    ...earlierQuestions(g, contract, e),
    ...previousQuestionsFor(g, contract, e),
    progressContext: trackProgressContext(study.learner!, r, contract.track),
    curriculum: roadmapTrack(r, contract.track).curriculum,
  };
}
/** A tutor reply while it is still being written. Display only: never saved,
 * and the validated answer replaces it. */
const streamingReplies = new WeakMap<object, string>();
let onStreamingReply: (() => void) | undefined;
export const streamingReply = (job: object) => streamingReplies.get(job);
export function watchStreamingReplies(listener: () => void) {
  onStreamingReply = listener;
}
/** Older saves can hold work waiting on a chat connection that no longer
 * exists. Free it so the learner can carry on in the workspace; the question
 * and the learner's own work stay. */
export function releaseRetiredChatRequests(g: StudyRecord) {
  if (status().mode !== "claude-cli") return;
  for (const e of allEncounters(g)) {
    if (e.pendingGeneration && e.pendingGeneration.provider !== "claude-cli")
      delete e.pendingGeneration;
    const session = e.directStudy;
    if (
      session &&
      session.provider === "chatgpt-handoff" &&
      ["pending", "interrupted", "paused"].includes(session.state)
    )
      delete e.directStudy;
    for (const job of e.tutorRequests ?? [])
      if (job.state === "pending" && job.provider !== "claude-cli")
        job.state = "superseded";
    for (const submission of e.submissions)
      if (
        submission.status === "pending" &&
        submission.completionRequest?.provider !== "claude-cli"
      ) {
        submission.status = "error";
        submission.feedback =
          "This answer was waiting on a connection that no longer exists. No verdict was recorded.";
        delete submission.completionRequest;
      }
  }
}
/** Where a question request is, for the progress display. The
 * request is one bridge call, so these are the client-side stages around it. */
type GenerationPhase = "writing" | "checking";
const generationProgresses = new WeakMap<
  Encounter,
  { id: string; phase: GenerationPhase; startedAt: number }
>();
/** The question's own request, while it is writing the problem. */
export function generatingEncounter(e: Encounter) {
  return !e.problem && e.state !== "consumed" && e.generation ? e : undefined;
}
export function generationProgress(e: Encounter) {
  const p = generationProgresses.get(e);
  return p && p.id === e.generation ? p : undefined;
}
function markGeneration(e: Encounter, id: string, phase: GenerationPhase) {
  const p = generationProgresses.get(e);
  if (p?.id === id) p.phase = phase;
  else generationProgresses.set(e, { id, phase, startedAt: Date.now() });
}
/** A new identity for a generation request. */
const newGenerationId = (g: StudyRecord, e: Encounter) =>
  `gen-${g.id}-${e.id}-${crypto.randomUUID()}`;
/** Questions whose generation was cut off before any answer (the relay or the
 * reply stream dropped). Kept in memory only: after a reload every saved
 * generation is sent again anyway. A refused generation is never here, so it
 * keeps waiting for its Retry button. */
const interruptedGenerations = new WeakSet<Encounter>();
/** The displayed question when its generation was cut off and nothing is
 * writing it now: the same saved request may go again without asking. */
export function resumableGeneration(
  g: StudyRecord,
  id: string | undefined,
): Encounter | undefined {
  const e = id ? g.encounters[id] : undefined;
  return e &&
    e.state !== "consumed" &&
    !e.problem &&
    !e.generation &&
    !!e.pendingGeneration &&
    interruptedGenerations.has(e)
    ? e
    : undefined;
}
export async function ensureProblem(g: StudyRecord, e: Encounter, r: Roadmap) {
  if (e.problem || e.state === "consumed") return;
  // Every question comes from Claude; there is no local stand-in.
  if (!live(g)) {
    e.error = "Claude is not connected. Your work is saved.";
    return;
  }
  if (e.generation) return;
  const generation = e.pendingGeneration?.requestId ?? newGenerationId(g, e),
    study = g.study,
    profile = study.profile;
  e.generation = generation;
  interruptedGenerations.delete(e);
  markGeneration(e, generation, "writing");
  // Set once Claude has answered: a failure after that is the app refusing
  // the reply, not a transport failure.
  let answered = false;
  try {
    if (
      e.pendingGeneration &&
      // Saves from before providers were recorded were ChatGPT handoffs.
      status().mode !== (e.pendingGeneration.provider ?? "chatgpt-handoff")
    )
      throw Error(
        "Reconnect the original generation provider to retry this saved question",
      );
    // A saved generation keeps its contract.
    const contract =
      (e.pendingGeneration?.payload?.contract as Contract | undefined) ??
      eligible(r, study);
    const payload =
      e.pendingGeneration?.payload ??
      generationPayload(g, r, contract, generation, e);
    const provider = activeProvider();
    e.pendingGeneration = {
      provider,
      requestId: generation,
      payload: structuredClone(payload),
    };
    const p = await request<Problem>("generate", payload);
    answered = true;
    p.provenance = provider;
    if (
      g.study !== study ||
      study.profile !== profile ||
      !generationCurrent(g, e, generation)
    )
      return;
    markGeneration(e, generation, "checking");
    validateProblem(p, e, r, g, contract);
    g.study.learner ??= initialLearner(r);
    registerScopes(r, g.study.learner, { ...e, problem: p });
    e.problem = p;
    delete e.error;
    delete e.pendingGeneration;
    if (e.revision === 0 && !e.workspace) e.workspace = p.starter;
    e.state = "in-progress";
  } catch (err) {
    if (
      g.study === study &&
      study.profile === profile &&
      generationCurrent(g, e, generation)
    ) {
      e.error = String(err);
      // Cut off before any answer: the same saved request is sent again.
      if (!answered && isInterruption(err)) interruptedGenerations.add(e);
      // The gateway keeps an accepted answer by request id and payload, so a
      // retry under the same identity would be handed the reply the app just
      // refused. Renew only the identity; the captured request stays as it is.
      if (answered && e.pendingGeneration) {
        const requestId = newGenerationId(g, e);
        e.pendingGeneration = {
          ...e.pendingGeneration,
          requestId,
          payload: { ...e.pendingGeneration.payload, requestId },
        };
      }
    }
  } finally {
    if (e.generation === generation) delete e.generation;
  }
}
/**
 * Prepare a practice question that re-tests one recorded gap. It reuses the
 * contract of the question that recorded the gap, marked `practice`, so the
 * conversation probes and records knowledge (which is what can close the gap)
 * while the scheduler, the formal visit and the assessment are left alone.
 * The caller then prepares the question as usual.
 */
export function seedGapPractice(
  g: StudyRecord,
  r: Roadmap,
  e: Encounter,
  gap: Pick<KnowledgeGapRecord, "encounter">,
) {
  if (!live(g) || status().mode !== "claude-cli")
    throw Error("Claude is not connected. Your work is saved.");
  const source = allEncounters(g).find(
    (x) => encounterKey(x) === gap.encounter,
  );
  const issued = source?.problem?.contract;
  if (!issued)
    throw Error("The question that recorded this gap is no longer saved.");
  const contract: Contract = {
    ...structuredClone(issued),
    id: `practice-${issued.id}-${e.id}`,
    practice: true,
    review: false,
    ledgerVersion: g.study.learner?.version ?? issued.ledgerVersion,
  };
  delete contract.scheduleNote;
  delete contract.codeNote;
  const requestId = newGenerationId(g, e);
  e.pendingGeneration = {
    provider: activeProvider(),
    requestId,
    payload: structuredClone(generationPayload(g, r, contract, requestId, e)),
  };
}
/** A workspace question that can be thrown away and written again. */
const regenerable = (g: StudyRecord, e: Encounter) =>
  !!e.studyOnly &&
  !!e.problem &&
  e.state !== "consumed" &&
  !e.generation &&
  g.encounters[e.id] === e;
export const canRegenerate = (g: StudyRecord, e: Encounter) =>
  regenerable(g, e) && live(g) && status().mode === "claude-cli";
/** Removes what a discarded question's conversation recorded about the
 * learner: its knowledge gaps and established findings. */
export function forgetQuestionKnowledge(g: StudyRecord, e: Encounter) {
  // Probe records are written with knowledgeRef. The learner's encounterKey
  // (the same while runId is set) and the bare id match earlier saves.
  const refs = new Set([knowledgeRef(g, e), encounterKey(e), e.id]);
  const mine = (record: { encounter: string }) => refs.has(record.encounter);
  const study = g.study;
  if (study.knowledgeGaps)
    study.knowledgeGaps = study.knowledgeGaps.filter((x) => !mine(x));
  // A gap the discarded question had closed opens again: resolutions follow
  // the established records, so they are re-derived when any was removed.
  const established = study.knowledgeEstablished;
  if (established) {
    const kept = established.filter((x) => !mine(x));
    study.knowledgeEstablished = kept;
    if (kept.length !== established.length) reconcileKnowledgeGaps(g);
  }
}
/**
 * Discard a workspace question and its conversation and ask for a fresh one on
 * the same scheduled contract, so a change to question writing can be seen
 * without answering first. Nothing is completed: the visit stays bound to this
 * encounter, no assessment runs, and what the discarded conversation recorded
 * about the learner is removed. The caller then prepares the question as usual.
 */
export function regenerateQuestion(g: StudyRecord, e: Encounter, r: Roadmap) {
  if (!regenerable(g, e)) return false;
  const contract = structuredClone(e.problem!.contract);
  // Without this the identical request tends to return the same question.
  const replaces = {
    title: e.problem!.title,
    prompt: e.problem!.prompt.slice(0, 1200),
    asks: questionAsks(e.problem!),
  };
  const discarded = questionSummary(e.problem!);
  forgetQuestionKnowledge(g, e);
  delete e.problem;
  delete e.probe;
  delete e.partsDone;
  delete e.partReady;
  delete e.tutorRequests;
  delete e.chatDraft;
  delete e.executions;
  delete e.error;
  // The tutor's board and an unsent drawing belong to the discarded question.
  delete e.board;
  delete e.drawingDraft;
  delete e.drawingDraftBase;
  interruptedGenerations.delete(e);
  delete e.workspaceBase;
  delete e.problemPresentedSequence;
  delete e.problemPresentedAt;
  e.tutor = [];
  e.history = [];
  e.submissions = [];
  e.workspace = "";
  e.revision = 0;
  e.state = "available";
  // A saved generation keeps its contract: the same topic is asked again.
  const requestId = newGenerationId(g, e);
  e.pendingGeneration = {
    provider: activeProvider(),
    requestId,
    payload: structuredClone({
      ...generationPayload(g, r, contract, requestId, e),
      replaces,
    }),
  };
  // This request names the replaced question itself; the next regeneration
  // has to be told about it too, or it can return to the same scenario.
  e.discardedQuestions = [discarded, ...discardedQuestions(e)].slice(
    0,
    EARLIER_QUESTIONS,
  );
  return true;
}
export function edit(
  g: StudyRecord,
  e: Encounter,
  text: string,
  revision: number,
  r?: Roadmap,
) {
  if (e.state === "consumed") return false;
  if (revision !== e.revision)
    throw Error("Workspace changed. Refresh before editing.");
  if (text === e.workspace) return true;
  if (r && g.study.profile === "live") {
    try {
      beginVisit(r, g.study, e);
    } catch (err) {
      e.error = String(err);
    }
  }
  const old = e.workspace;
  e.workspaceBase ??= old;
  e.workspace = text;
  e.revision++;
  const ev = { seq: nextSeq(g) };
  let prefix = 0;
  while (
    prefix < old.length &&
    prefix < text.length &&
    old[prefix] === text[prefix]
  )
    prefix++;
  let endOld = old.length,
    endNew = text.length;
  while (
    endOld > prefix &&
    endNew > prefix &&
    old[endOld - 1] === text[endNew - 1]
  ) {
    endOld--;
    endNew--;
  }
  e.history.push({
    seq: ev.seq,
    author: "human",
    kind: "edit",
    delta: {
      prefix,
      removed: old.slice(prefix, endOld),
      inserted: text.slice(prefix, endNew),
    },
    text: text.slice(prefix, endNew) || `Removed: ${old.slice(prefix, endOld)}`,
    at: g.time,
    wallTime: new Date().toISOString(),
    revision: e.revision,
    refs: [`previous:${old.length}`],
  });
  return true;
}
export function presentProblem(g: StudyRecord, e: Encounter, r?: Roadmap) {
  // A displayed scheduled assessment is issued even before an answer exists.
  // Generation alone, development practice and completed-lock inspection are not issuance.
  if (
    r &&
    g.study.profile === "live" &&
    isProvider(e.problem?.provenance) &&
    e.state !== "consumed" &&
    !g.study.learner?.attempts.some((a) => a.encounter === encounterKey(e))
  ) {
    try {
      beginVisit(r, g.study, e);
    } catch (err) {
      // A question outside the schedule stays open without becoming a visit.
      e.error = String(err);
    }
  }
  if (!e.problem || e.problemPresentedSequence !== undefined) return;
  const ev = { seq: nextSeq(g) };
  e.problemPresentedSequence = ev.seq;
  if (e.problemPresentedAt === undefined) e.problemPresentedAt = Date.now();
  e.history.push({
    seq: ev.seq,
    author: "generator",
    kind: "starter",
    text: JSON.stringify({
      prompt: e.problem.prompt,
      starter: e.problem.starter,
    }),
    at: g.time,
    wallTime: new Date().toISOString(),
    revision: e.revision,
    presented: ev.seq,
  });
}
function message(
  g: StudyRecord,
  e: Encounter,
  author: string,
  kind: Message["kind"],
  text: string,
  provenance: string,
  sourceSeq?: number | number[],
  accepts?: string[],
  /** A learner drawing and its description; the description joins the
   * history artifact's text so the assessment reads it. */
  drawn?: { drawing: BoardDrawing; drawingText: string },
) {
  const ev = { seq: nextSeq(g) };
  const m: Message = {
    ...(accepts?.length ? { accepts } : {}),
    ...(drawn
      ? { drawing: drawn.drawing, drawingText: drawn.drawingText }
      : {}),
    id: `message-${ev.seq}`,
    author,
    kind,
    text,
    seq: ev.seq,
    worldTime: g.time,
    presented: kind === "human" || kind === "system" ? ev.seq : undefined,
    provenance,
    sourceRefs:
      sourceSeq === undefined
        ? undefined
        : Array.isArray(sourceSeq)
          ? sourceSeq
          : [sourceSeq],
  };
  e.tutor.push(m);
  e.history.push({
    seq: ev.seq,
    author,
    kind: kind === "tutor" ? "tutor" : kind === "human" ? "reasoning" : "chat",
    text: historyText(text, drawn?.drawingText),
    at: g.time,
    wallTime: new Date().toISOString(),
    revision: e.revision,
    refs:
      sourceSeq === undefined
        ? undefined
        : (Array.isArray(sourceSeq) ? sourceSeq : [sourceSeq]).map(String),
    presented: m.presented,
  });
  return m;
}
/** Record that each tutor message became visible to the learner. */
export function presentMessages(g: StudyRecord, e: Encounter) {
  for (const m of e.tutor) {
    if (m.presented !== undefined) continue;
    const seq = nextSeq(g);
    m.presented = seq;
    const original = e.history.find((h) => h.seq === m.seq);
    if (original) original.presented = seq;
  }
}
const tutorInFlight = new WeakMap<object, Promise<void>>();
export function retryTutorRequest(
  g: StudyRecord,
  e: Encounter,
  id: string,
  r?: Roadmap,
): Promise<void> {
  const job = e.tutorRequests?.find((j) => j.id === id);
  if (!job || job.state === "applied" || job.state === "superseded")
    return Promise.resolve();
  const pending = tutorInFlight.get(job);
  if (pending) return pending;
  const study = g.study,
    profile = study.profile;
  job.state = "pending";
  delete job.error;
  delete job.resume;
  const operation = (async () => {
    // Whether the relay's reply arrived, and whether the saved question then
    // turned out to have changed underneath it (no fault of the reply).
    let replied = false,
      moved = false;
    try {
      if (!interactiveConnected(g) || status().mode !== job.provider)
        throw Error(
          "Reconnect the original tutor connection to retry this saved request",
        );
      const payload = JSON.parse(job.payloadJson);
      if (
        payload.requestId !== job.id ||
        payload.sessionId !== privateSession(g, e) ||
        !e.tutor.some(
          (m) => m.kind === "human" && m.seq === job.questionSequence,
        )
      )
        throw Error(
          "Saved tutor request does not match its original private question",
        );
      const dialogue = payload.mode === "terminal-dialogue";
      // Discussion after the question finished: it may close a recorded gap.
      const review = payload.mode === "terminal-review";
      const checkSnapshot = () => {
        const captured = payload.messages
          ?.filter((m: Message) => m.kind === "human")
          .at(-1);
        const current = e.tutor.filter((m) => m.kind === "human").at(-1);
        if (
          g.study !== study ||
          study.profile !== profile ||
          job.state !== "pending" ||
          !interactiveConnected(g) ||
          status().mode !== job.provider ||
          g.encounters[e.id] !== e ||
          (dialogue &&
            ((e.owner && e.owner !== "human") ||
              !sameIssuedProblem(payload.problem, e.problem) ||
              payload.draftRevision !== e.revision ||
              payload.workspace !== e.workspace ||
              current?.seq !== job.questionSequence ||
              captured?.seq !== current?.seq ||
              captured?.text !== current?.text)) ||
          (review &&
            (!sameIssuedProblem(payload.problem, e.problem) ||
              current?.seq !== job.questionSequence))
        ) {
          moved = true;
          throw Error(
            "Saved terminal conversation changed during review; no credit applied",
          );
        }
      };
      checkSnapshot();
      const existing = e.tutor.find(
        (m) => m.kind === "tutor" && m.requestId === job.id,
      );
      if (existing) {
        settleTutorRequest(job, "applied");
        job.responseMessageId = existing.id;
        return;
      }
      // Pictures of the latest drawings travel beside the payload, never in
      // it; one that is missing from this browser is skipped (its text
      // description is in the payload anyway).
      const attachments = pictureRefs(payload.messages).length
        ? await drawingAttachments(payload.messages)
        : [];
      if (attachments.length) checkSnapshot();
      // Same request id and payload; the count alone makes the relay ask
      // again instead of returning the answer the app refused.
      const reply = await request(
        "tutor",
        job.refused ? { ...payload, refusedReplies: job.refused } : payload,
        {
          ...(attachments.length ? { attachments } : {}),
          onText: (text) => {
            if (job.state !== "pending") return;
            streamingReplies.set(job, text);
            onStreamingReply?.();
          },
        },
      ).finally(() => streamingReplies.delete(job));
      replied = true;
      // Words alone answer no part that needs a drawing: the relay refuses
      // a reply that credits one of its facets while it can still retry, and
      // a reply that still does arrives here without that credit.
      // A 'fluent' signal after earlier help in the open part is read as
      // 'partial' (the relay does the same).
      const answer = dialogue
        ? withAssistedFluency(payload, withoutUndrawnCredit(payload, reply))
        : reply;
      if (
        typeof answer.text !== "string" ||
        !answer.text.trim() ||
        answer.text.length > 100_000 ||
        ((dialogue || answer.complete !== undefined) &&
          typeof answer.complete !== "boolean")
      )
        throw Error("Invalid tutor reply");
      if (dialogue && answer.text.length > FEEDBACK_LIMIT)
        throw Error("Terminal reply exceeds 8000 characters");
      // The relay already rejects this; a reply that hints before the
      // learner was warned is never shown or recorded.
      const helpProblem = dialogue
        ? helpGateProblem(payload, answer as Record<string, unknown>)
        : undefined;
      if (helpProblem) throw Error(`Tutor reply withheld. ${helpProblem}`);
      // Also rejected by the relay: a question cannot finish while parts of
      // it are still hidden from the learner.
      const partProblem = dialogue
        ? partReplyProblem(payload, answer as Record<string, unknown>)
        : undefined;
      if (partProblem) throw Error(`Tutor reply withheld. ${partProblem}`);
      // A part that must be answered with a drawing is not closed without
      // one; the same check the relay makes, over the captured request.
      const drawingProblem = dialogue
        ? drawingAnswerProblem(payload, answer)
        : undefined;
      if (drawingProblem)
        throw Error(`Tutor reply withheld. ${drawingProblem}`);
      const probe = dialogue
        ? parseProbeReply(
            answer as Record<string, unknown>,
            // Sub-facets declared on earlier turns belong to the universe too.
            e.probe?.facets ??
              (Array.isArray(payload.probe?.facets)
                ? payload.probe.facets
                : probeFacets(e.problem ?? payload.problem)),
            1,
          )
        : undefined;
      checkSnapshot();
      if (dialogue && answer.complete === true && !r)
        throw Error(
          "Reconnect this saved conversation with its curriculum before accepting the answer",
        );
      if (
        dialogue &&
        answer.complete === true &&
        e.state !== "consumed" &&
        e.submissions.some((s) => s.status === "pending")
      )
        throw Error(
          "An earlier answer check is still pending; no duplicate credit applied",
        );
      // Validate the whole assessment list before any completion effect.
      const topicUpdates =
        dialogue && answer.complete === true && e.state !== "consumed"
          ? validateTopicAssessments(e, answer.topicAssessments)
          : [];
      // A request saved before help policies existed skips the gate's shape
      // check; malformed help is ignored, as unlockedHelp ignores it.
      const help =
        dialogue && answer.help !== undefined && validHelp(answer.help)
          ? (answer.help as NonNullable<Message["help"]>)
          : undefined;
      const delivered = message(
        g,
        e,
        TUTOR_AUTHOR,
        "tutor",
        answer.text,
        job.provider,
        job.questionSequence,
      );
      delivered.requestId = job.id;
      if (help)
        delivered.help = {
          nudges: [...help.nudges],
          hints: [...help.hints],
          gives: [...help.gives],
          offers: [...help.offers],
        };
      job.responseMessageId = delivered.id;
      // The relay already rejects an unusable board change; one that still
      // has problems here is dropped, and the reply's text is kept.
      // An empty change (null, or no ops) means the board stays as it is: it
      // is neither applied nor reported as dropped.
      if (
        (dialogue || review) &&
        answer.board !== undefined &&
        !isEmptyBoardChange(answer.board)
      ) {
        // Checked against the board the request carried (as the relay does),
        // then against the board as it stands now.
        const carried = boardReplyProblem(payload, answer);
        const board = carried
          ? { applied: false, problems: [carried] }
          : applyTutorBoard(e, answer.board, delivered.id);
        if (!board.applied)
          studyEvent("tutor-board-dropped", {
            encounter: e.id,
            request: job.id,
            problems: board.problems.length,
          });
      }
      // The tutor confirmed the open part: the learner is offered the next
      // one, and opens it when ready.
      const partClosed =
        dialogue &&
        e.state !== "consumed" &&
        closesPart(payload, answer as Record<string, unknown>) &&
        (e.partsDone?.length ?? 0) === payload.stage.part - 1;
      if (partClosed) e.partReady = delivered.seq;
      const gaps = probe
        ? recordProbeTurn(g, e, probe, {
            requestId: job.id,
            questionSequence: job.questionSequence,
            provider: job.provider,
            statement:
              payload.messages
                ?.filter((m: Message) => m.kind === "human")
                .at(-1)?.text ?? "",
            partClosed,
          })
        : [];
      if (review)
        recordGapReview(g, e, answer as Record<string, unknown>, {
          requestId: job.id,
          questionSequence: job.questionSequence,
          provider: job.provider,
        });
      if (dialogue && answer.complete === true && e.state !== "consumed") {
        const ev = { seq: nextSeq(g) };
        const captured = [
          payload.workspace ? `Saved work:\n${payload.workspace}` : "",
          ...payload.messages
            .filter((m: Message) => m.kind === "human")
            .map((m: Message) => historyText(m.text, m.drawingText)),
        ]
          .filter(Boolean)
          .join("\n\n");
        const feedback =
          probe?.outcome === "gap"
            ? concessionFeedback(
                gaps.map((gap) => gap.facet.description),
                answer.text,
                undefined,
                drawingRequired(e) && !partHasDrawing(e),
              )
            : answer.text;
        // Validate before recording a pending submission, so a rejected
        // verdict can never leave one behind to block later awards.
        const verdict = completionVerdict({
          complete: true,
          feedback,
          qualified: ["human"],
        });
        const submission: Submission = {
          id: `dialogue-${job.id}`,
          revision: payload.draftRevision,
          author: "human",
          content: captured,
          seq: ev.seq,
          status: "pending",
          feedback,
          dialogueRequestId: job.id,
        };
        e.submissions.push(submission);
        applyCompletion(g, e, r!, submission, verdict);
        if (topicUpdates.length)
          recordTopicAssessments(g, e, topicUpdates, {
            requestId: job.id,
            questionFingerprint: `${e.id}:${fnv1a(JSON.stringify(e.problem))}`,
            startedAt: e.problemPresentedAt,
            sourceHash:
              payload.topicAssessmentContext?.sourceHash ?? r?.sourceHash,
          });
      }
      settleTutorRequest(job, "applied");
      studyEvent("tutor-reply", {
        encounter: e.id,
        request: job.id,
        complete: answer.complete === true,
      });
    } catch (error) {
      if ((job.state as string) === "superseded") return;
      job.state = "interrupted";
      job.error = String(error);
      // Cut off, or waiting only for its own connection to come back: sent
      // again by itself. A reply that was refused waits for the learner.
      job.resume =
        isInterruption(error) ||
        (job.provider === "claude-cli" && !interactiveConnected(g));
      // The reply itself was refused: the learner's retry must reach Claude,
      // so it is told apart from this one. A cut-off request, or one whose
      // question changed underneath it, is resent unchanged.
      if (replied && !moved && !job.resume)
        job.refused = (job.refused ?? 0) + 1;
      studyEvent("tutor-reply-failed", {
        encounter: e.id,
        request: job.id,
        error: briefError(error),
      });
    }
  })();
  tutorInFlight.set(job, operation);
  void operation.finally(() => tutorInFlight.delete(job));
  return operation;
}
/** A request saved before the rubric was sent as examples holds the question unchanged. */
const sameIssuedProblem = (sent: unknown, problem?: Problem) => {
  const text = JSON.stringify(sent);
  return (
    !!problem &&
    (text === JSON.stringify(tutorProblem(problem)) ||
      text === JSON.stringify(problem))
  );
};
/**
 * The question as the tutor receives it. The rubric goes under
 * `evidenceExamples`: the tutor accepts on what the question asks and the
 * facet descriptions, and reads these lines as what a full answer may
 * contain, never as a checklist the learner cannot see.
 */
export function tutorProblem(problem: Problem) {
  const { rubric, ...rest } = problem;
  return { ...rest, evidenceExamples: rubric };
}
/**
 * The facets the tutor's latest reply warned about before hinting, while that offer is
 * still the open decision: the question is unfinished and nothing has been
 * said or requested since.
 */
export function offeredHelp(e: Encounter): string[] {
  if (e.state === "consumed") return [];
  if (e.tutorRequests?.some((j) => j.state === "pending")) return [];
  const last = e.tutor.at(-1);
  return last?.kind === "tutor" ? (last.help?.offers ?? []) : [];
}
/** Encounters whose learner message is still being prepared (its picture is
 * rendered before the request exists). */
const sending = new WeakSet<object>();
/** Renders, hashes and stores the picture of a drawing; undefined when any
 * step fails, in which case the message goes with its text description only. */
async function drawingPicture(
  elements: Parameters<typeof renderDrawingPng>[0],
): Promise<NonNullable<Message["drawingImage"]> | undefined> {
  const png = await renderDrawingPng(elements);
  if (!png) return undefined;
  const hash = await sha256(png.bytes);
  const ref = {
    sha256: hash,
    mediaType: "image/png" as const,
    width: png.width,
    height: png.height,
  };
  if (!(await putDrawingImage({ ...ref, bytes: png.bytes }))) return undefined;
  return ref;
}
export async function send(
  g: StudyRecord,
  e: Encounter,
  text: string,
  r: Roadmap,
  /** Set by the hint button only: the learner accepts the hint the tutor just offered. */
  acceptHint = false,
  /** A drawing the learner made over the board (docs/BOARD.md); the text may
   * then be empty. */
  drawing?: unknown,
) {
  const problem = e.problem;
  if ((!text.trim() && drawing === undefined) || !problem) return;
  if (e.tutorRequests?.some((j) => j.state === "pending")) return;
  // The picture is rendered before the request exists, so the pending check
  // above cannot yet see a send that is still preparing one.
  if (sending.has(e)) return;
  const drawn = drawing === undefined ? undefined : prepareDrawing(e, drawing);
  if (drawn?.problems.length || (drawn && !drawn.drawing)) {
    e.error = `The drawing cannot be sent: ${(drawn.problems[0] ?? "it is empty").slice(0, 200)}`;
    return;
  }
  supersedeInterrupted(e);
  delete e.error;
  const accepts = acceptHint ? offeredHelp(e) : [];
  const recorded = message(
    g,
    e,
    "human",
    "human",
    text,
    "live-human",
    undefined,
    accepts,
    drawn?.drawing
      ? { drawing: drawn.drawing, drawingText: drawn.text ?? "" }
      : undefined,
  );
  if (recorded.drawing) {
    sending.add(e);
    try {
      recorded.drawingImage = await drawingPicture(
        drawingThumbElements(e, recorded.drawing),
      );
      if (!recorded.drawingImage) delete recorded.drawingImage;
    } catch {
      delete recorded.drawingImage;
    } finally {
      sending.delete(e);
    }
  }
  try {
    if (e.state !== "consumed") beginVisit(r, g.study, e);
  } catch {
    /* Non-eligible participation stays unscheduled. */
  }
  const provider = capturedProvider(problem);
  const id = `tutor-${g.id}-${e.id}-${g.seq}`;
  const capture = () => {
    const stage = requestStage(e);
    return {
      requestId: id,
      sessionId: privateSession(g, e),
      ...(e.state !== "consumed"
        ? {
            mode: "terminal-dialogue",
            responseFormat: TERMINAL_DIALOGUE_FORMAT,
            instruction: TERMINAL_DIALOGUE_INSTRUCTION,
            probe: encounterProbeContract(e, problem),
            // Hints may follow only on facets the tutor already warned about.
            helpPolicy: { unlocked: unlockedHelp(e.tutor) },
            // Which part the learner can see, when the question has several.
            ...(stage ? { stage } : {}),
            ...(g.study.profile === "live" && r
              ? {
                  topicAssessmentContext: topicAssessmentContext(
                    g,
                    r,
                    problem.contract,
                  ),
                }
              : {}),
          }
        : {
            // The result is final; only a gap recorded here can still close.
            mode: "terminal-review",
            responseFormat: TERMINAL_REVIEW_FORMAT,
            instruction: TERMINAL_REVIEW_INSTRUCTION,
            review: reviewContract(g, e),
          }),
      // The whiteboard as it stands and whether this part needs a drawing;
      // both change every turn, so they stay out of the cached prompt.
      board: boardPayload(e),
      drawingRequired: drawingRequired(e),
      problem: tutorProblem(problem),
      workspace: e.workspace,
      draftRevision: e.revision,
      submissions: e.submissions.slice(-5).map((s) => ({
        id: s.id,
        revision: s.revision,
        content: s.content,
        status: s.status,
        feedback: s.feedback,
      })),
      messages: structuredClone(e.tutor),
      executions: (e.executions ?? [])
        .filter((j) => j.status === "finished")
        .map(executionEvidence),
      learning: problem.contract,
      prompt: text,
      curriculum: roadmapTrack(r, problem.contract.track).curriculum,
      progressContext: [
        trackProgressContext(g.study.learner, r, problem.contract.track),
        knowledgeProbeContext(g, problem.contract.track),
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  };
  let payloadJson: string;
  try {
    payloadJson = JSON.stringify(capture());
  } catch (err) {
    // The message is recorded; a context that cannot be captured (a track
    // the roadmap no longer holds, say) is reported, never left unhandled.
    e.error = `Your message is saved, but its question context could not be prepared. ${String(err)}`;
    return;
  }
  (e.tutorRequests ??= []).push({
    id,
    provider,
    payloadJson,
    questionSequence: e.tutor.at(-1)!.seq,
    state: "pending",
  });
  await retryTutorRequest(g, e, id, r);
}
// Every validated completion uses this exactly-once reward and evidence path.
// Only a validated provider reply may reach it; tests apply a fixed verdict here.
export function applyCompletion(
  g: StudyRecord,
  e: Encounter,
  r: Roadmap,
  s: Submission,
  result: ReturnType<typeof completionVerdict>,
) {
  if ((e.state as string) === "consumed" || g.encounters[e.id] !== e) {
    if (e.accepted === s.id) return;
    s.status = "error";
    s.feedback =
      "This evaluation was superseded; the accepted record remains unchanged.";
    return;
  }
  s.status = result.complete ? "complete" : "needs-work";
  s.feedback = result.feedback;
  if (result.complete) {
    const worked = e.history.some(
      (h) =>
        h.author === "human" &&
        ["defense", "edit", "reasoning", "test"].includes(h.kind) &&
        h.seq <= s.seq,
    );
    e.contributors =
      worked && result.qualified.includes("human") ? ["human"] : [];
    // A practice question never spends a scheduled track turn.
    if (!e.problem?.contract.practice) countStudyTurn(g.study, e);
    completeQuestion(g, e, s.id, result.feedback);
    e.workspace = s.content;
    e.revision = s.revision;
    finishVisit(r, g.study, e);
    // Variety practice records probe knowledge but is never assessed as a visit.
    // runAssessment records its own failures; this only keeps an unexpected
    // throw from becoming an unhandled rejection.
    if (!e.problem?.contract.practice)
      void assess(g, e, r, s.seq).catch(() => {});
  } else {
    e.state = "in-progress";
  }
}
/** Close an answered question: its record is final and its attempt stays open
 * only until a valid assessment settles it. A closed question stays closed. */
export function completeQuestion(
  g: StudyRecord,
  e: Encounter,
  submissionId: string,
  feedback: string,
) {
  if (e.state === "consumed") return false;
  e.state = "consumed";
  if (g.study.learner) interruptLearningAttempt(g.study.learner, e);
  e.accepted = submissionId;
  const submission = e.submissions.find((s) => s.id === submissionId);
  if (submission) {
    submission.status = "complete";
    submission.feedback = feedback;
    e.workspace = submission.content;
    e.revision = submission.revision;
  }
  e.chatOpen = false;
  e.history.push({
    seq: nextSeq(g),
    author: "system",
    kind: "completion",
    text: `Study question completed. ${feedback}`,
    at: g.time,
    revision: e.revision,
  });
  studyEvent("question-completed", {
    encounter: e.id,
    submission: submissionId,
  });
  return true;
}
export function reviewEnvironmentObservation(
  g: StudyRecord,
  r: Roadmap,
  id: string,
  retry = false,
) {
  if (!live(g) || !status().capabilities.includes("review-environment"))
    throw Error(
      "Environment review is unavailable. The saved packet remains downloadable for external review.",
    );
  const provider = activeProvider();
  return reviewEnvironment(
    g,
    r,
    id,
    async (payload) => {
      const connected = () =>
        live(g) &&
        status().mode === provider &&
        status().capabilities.includes("review-environment");
      if (!connected())
        throw Error(
          "Reconnect the original environment review provider; captured packet remains saved",
        );
      const result = await request("review-environment", payload);
      if (!connected())
        throw Error("Environment review provider changed; no result applied");
      return result;
    },
    retry,
    provider,
  );
}

export function reconcileUploadedRoadmap(
  g: StudyRecord,
  r: Roadmap,
  candidate: string,
  retryId?: string,
  captured?: () => Promise<void>,
) {
  if (!live(g) || !status().capabilities.includes("reconcile-roadmap"))
    throw Error(
      "Roadmap reconciliation is unavailable; comparison and files remain available without changing learning state",
    );
  const provider = activeProvider();
  return reconcileRoadmap(
    g,
    r,
    candidate,
    async (payload) => {
      const ensure = () => {
        if (!live(g) || status().mode !== provider)
          throw Error(
            "Reconnect the original roadmap review provider; captured files remain saved",
          );
      };
      ensure();
      await captured?.();
      ensure();
      return request("reconcile-roadmap", payload);
    },
    retryId,
    provider,
  );
}
