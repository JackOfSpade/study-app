/**
 * What the study flow reports to diagnostics: that a reply, a completion, a
 * grading or a save copy settled, and how. Identifiers, states and counts
 * only; never the learner's words or the question's text.
 */
type Listener = (type: string, data: Record<string, unknown>) => void;
let listener: Listener | undefined;
/**
 * Events reported before anything watches. Loading the save is the first thing
 * the page does and can report (a legacy copy that could not be read) before
 * diagnostics are ready to record it. They are handed, in order, to the first
 * listener ever installed; from then on nothing is held, so removing a
 * listener later drops events as before.
 */
let early: [string, Record<string, unknown>][] | undefined = [];
const EARLY_LIMIT = 20;
export function watchStudyEvents(next: Listener | undefined) {
  listener = next;
  if (!next || !early) return;
  const held = early;
  early = undefined;
  for (const [type, data] of held)
    try {
      next(type, data);
    } catch {}
}
/** A failing listener must never disturb the learning flow it observes. */
export function studyEvent(type: string, data: Record<string, unknown>) {
  if (!listener) {
    if (early && early.length < EARLY_LIMIT) early.push([type, data]);
    return;
  }
  try {
    listener(type, data);
  } catch {}
}
/** An error message short enough for a diagnostic entry. */
export const briefError = (error: unknown) => String(error).slice(0, 300);
