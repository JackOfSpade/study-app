import { normalizeChange } from "./board-schema.mjs";
import { isRecord as object } from "./is-record.mjs";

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

/** The problems of a reply's board change against the board the request
 * carried, joined, or undefined when there is no change or it is valid. */
export function boardReplyProblem(payload, answer) {
  if (!object(answer) || answer.board === undefined) return undefined;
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
