/** Why a reply completes a drawing-required part without a learner drawing. */
export function drawingAnswerProblem(
  payload: unknown,
  answer: unknown,
): string | undefined;
/** Whether a reply's board value means "no change": null, or an object
 * whose ops is an empty array. */
export function isEmptyBoardChange(raw: unknown): boolean;
/** The problems of a reply's board change, joined, or undefined. */
export function boardReplyProblem(
  payload: unknown,
  answer: unknown,
): string | undefined;
/** Why an assessment credits a facet of a question answered without the
 * drawing every part required. */
export function undrawnAssessmentProblem(
  payload: unknown,
  answer: unknown,
): string | undefined;
/** The assessment with every finding undrawnAssessmentProblem objects to
 * read as unknown. */
export function withoutUndrawnAssessment<T>(payload: unknown, answer: T): T;
/** The demonstrated or implied facets a tutor reply records while the open
 * part needs a drawing the learner has not made since it opened. */
export function undrawnCreditedFacets(
  payload: unknown,
  answer: unknown,
): Record<string, unknown>[];
/** Why a tutor reply credits a facet of a drawing-required part answered
 * only in words, or undefined. */
export function undrawnFacetProblem(
  payload: unknown,
  answer: unknown,
): string | undefined;
/** The reply without the facets undrawnCreditedFacets names. */
export function withoutUndrawnCredit<T>(payload: unknown, answer: T): T;
