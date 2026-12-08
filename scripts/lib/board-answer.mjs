import { normalizeChange } from "./board-schema.mjs";
import { isRecord as object } from "./is-record.mjs";
import { stagedParts } from "./question-parts.mjs";

/**
 * Checks on a tutor reply that concern the whiteboard, shared by the relay's
 * validator and the app so both agree (docs/BOARD.md).
 */

/** Whether a learner message sent while the open part was open carries a
 * drawing. payload.stage.since is the sequence number of the last message of
 * the part before the open one (src/question-parts.ts requestStage); it is
 * absent on the first part and on a question shown whole, where every message
 * counts. */
function drawnSincePartOpened(payload) {
  const since = Number.isFinite(payload.stage?.since)
    ? payload.stage.since
    : undefined;
  return (
    Array.isArray(payload.messages) &&
    payload.messages.some(
      (m) =>
        object(m) &&
        m.kind === "human" &&
        object(m.drawing) &&
        (since === undefined || !(m.seq <= since)),
    )
  );
}

/** Why a reply closes a part that must be answered with a drawing before the
 * learner has drawn one, or undefined. */
export function drawingAnswerProblem(payload, answer) {
  if (!object(payload) || !object(answer) || payload.drawingRequired !== true)
    return undefined;
  const closes =
    answer.complete === true
      ? answer.outcome !== "gap"
      : answer.partComplete === true && !recordsGap(answer);
  if (!closes || drawnSincePartOpened(payload)) return undefined;
  return "This part must be answered with a drawing and no learner message since it opened carries one, so do not close it as answered. Ask the learner to answer with the Draw button. If they want to move on instead, record the gap in knowledge.facets (status 'gap') and close the part with partComplete:true on a non-final part, or return complete:true with outcome:'gap' on the last part.";
}

/** The facets a reply credits (demonstrated or implied) while the open part
 * must be answered with a drawing and no learner message since it opened
 * carries one: words alone show none of that part's facets, as for an
 * assessment (undrawnAssessmentProblem). Facets are not tied to parts in the
 * request, so every credited facet of the reply counts. */
export function undrawnCreditedFacets(payload, answer) {
  if (
    !object(payload) ||
    !object(answer) ||
    payload.drawingRequired !== true ||
    !object(answer.knowledge) ||
    !Array.isArray(answer.knowledge.facets) ||
    drawnSincePartOpened(payload)
  )
    return [];
  return answer.knowledge.facets.filter(
    (f) => object(f) && (f.status === "demonstrated" || f.status === "implied"),
  );
}

/** Why a tutor reply credits a facet of a drawing-required part the learner
 * has answered only in words, or undefined. */
export function undrawnFacetProblem(payload, answer) {
  const credited = undrawnCreditedFacets(payload, answer);
  if (!credited.length) return undefined;
  const ids = credited.map((f) => JSON.stringify(f.id)).join(", ");
  return `This part must be answered with a drawing and no learner message since it opened carries one, so words alone show none of its facets, even when they state the right structure. Remove ${ids} from knowledge.facets (keep any status 'gap'), and ask the learner to answer with the Draw button.`;
}

/** The reply with every facet undrawnCreditedFacets names taken out of
 * knowledge.facets: the app's last word when a reply still credits one. */
export function withoutUndrawnCredit(payload, answer) {
  const credited = undrawnCreditedFacets(payload, answer);
  if (!credited.length) return answer;
  return {
    ...answer,
    knowledge: {
      ...answer.knowledge,
      facets: answer.knowledge.facets.filter((f) => !credited.includes(f)),
    },
  };
}

/** Why an assessment credits a facet of a question whose every part had to
 * be answered with a drawing and none was, or undefined. The packet's
 * drawingAnswers (src/board-state.ts) lists each drawing part and whether it
 * was drawn; on a question with other parts the facets of each part are not
 * known here, so the instruction alone governs it. */
export function undrawnAssessmentProblem(payload, answer) {
  const credited = undrawnAssessedFindings(payload, answer)[0];
  return credited
    ? `Every part of this question had to be answered with a drawing and none was (packet.drawingAnswers), so no facet is demonstrated, with or without help: words alone do not answer it. Make facet ${JSON.stringify(credited.facet)} unknown, or contradicted where the words are wrong.`
    : undefined;
}

/** The findings an assessment credits (independent or assisted) on a
 * question whose every part had to be drawn and none was. */
function undrawnAssessedFindings(payload, answer) {
  const packet = object(payload) ? payload.packet : undefined;
  const answers = object(packet) ? packet.drawingAnswers : undefined;
  if (!Array.isArray(answers) || !object(answer)) return [];
  const parts = stagedParts(packet.problem)?.length ?? 1;
  const undrawn = answers.filter((a) => object(a) && a.drawn === false);
  if (undrawn.length < parts || !Array.isArray(answer.findings)) return [];
  return answer.findings.filter(
    (f) =>
      object(f) && (f.outcome === "independent" || f.outcome === "assisted"),
  );
}

/** The assessment with every finding undrawnAssessmentProblem objects to
 * read as unknown: the app's last word when the reply still credits one. */
export function withoutUndrawnAssessment(payload, answer) {
  const credited = undrawnAssessedFindings(payload, answer);
  if (!credited.length) return answer;
  return {
    ...answer,
    findings: answer.findings.map((f) => {
      if (!credited.includes(f)) return f;
      const { assistance: _assistance, ...rest } = f;
      return { ...rest, outcome: "unknown" };
    }),
  };
}

/** Whether a reply records that the learner gave something up: a facet with
 * status gap, or a declared-gap signal. */
function recordsGap(answer) {
  const knowledge = object(answer.knowledge) ? answer.knowledge : undefined;
  if (!knowledge) return false;
  if (object(knowledge.signal) && knowledge.signal.fluency === "declared-gap")
    return true;
  return (
    Array.isArray(knowledge.facets) &&
    knowledge.facets.some((f) => object(f) && f.status === "gap")
  );
}

/** Whether a reply's board value says "no change": null, or an object whose
 * ops is an empty array (whatever else it carries, such as a summary). */
export function isEmptyBoardChange(raw) {
  if (raw === null) return true;
  return (
    object(raw) &&
    !Array.isArray(raw) &&
    Object.hasOwn(raw, "ops") &&
    Array.isArray(raw.ops) &&
    raw.ops.length === 0
  );
}

/** The problems of a reply's board change against the board the request
 * carried, joined, or undefined when there is no change or it is valid. An
 * empty change is no change. */
export function boardReplyProblem(payload, answer) {
  if (!object(answer) || answer.board === undefined) return undefined;
  if (isEmptyBoardChange(answer.board)) return undefined;
  const elements = Array.isArray(payload?.board?.elements)
    ? payload.board.elements
    : [];
  const { problems } = normalizeChange(answer.board, elements, {
    author: "tutor",
  });
  return problems.length
    ? `The board change cannot be used: ${problems.join("; ")}`
    : undefined;
}
