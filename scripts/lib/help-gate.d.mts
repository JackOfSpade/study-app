export const HELP_GATE_GUIDANCE: string;
export interface DeclaredHelp {
  /** Free rungs: what is wrong, or a reworded question. */
  nudges: string[];
  /** A concrete hint that leaves the step to the learner. */
  hints: string[];
  /** The step or the full answer. */
  gives: string[];
  /** Facets this reply warned about before hinting; the learner's acceptance unlocks them. */
  offers: string[];
}
export function validHelp(help: unknown): boolean;
export function unlockedHelp(messages: unknown): string[];
export function helpGateProblem(
  payload: unknown,
  answer: Record<string, unknown>,
  required?: boolean,
): string | undefined;
export function helpStreamGate(
  payload: unknown,
): ((raw: string) => boolean) | undefined;
/** Which kind of reply had its missing declaration read as no help, if any. */
export function fillOmittedHelp(
  payload: unknown,
  answer: Record<string, unknown>,
): "closing" | "part-accepting" | undefined;
/** The reply with a 'fluent' signal read as 'partial' when an earlier tutor
 * reply in the open part nudged, hinted or gave a step; otherwise unchanged. */
export function withAssistedFluency<T>(payload: unknown, answer: T): T;
