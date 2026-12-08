/**
 * What the learner sees when a class ends: how the checks went, what to work
 * on first and the questions they asked. Pure, so it can be tested without a
 * page. Structure borrowed from Interview Helper's ended screen and replay
 * overview ("Work on first", at most a few priorities, a short warm summary);
 * unlike there, nothing here is scored or sent anywhere: it is read straight
 * from the checks the learner already answered.
 */

export type FinishVerdict = "right" | "partly" | "not-yet" | "skipped";

/** The parts of a class the review reads. */
export interface FinishDeck {
  slides: {
    id: string;
    title: string;
    check?: { prompt: string };
  }[];
}

export interface FinishItem {
  slideId: string;
  /** The slide the check came from. */
  slideTitle: string;
  /** The check's question. */
  prompt: string;
  verdict: "not-yet" | "partly";
}

export interface FinishSummary {
  total: number;
  right: number;
  partly: number;
  notYet: number;
  skipped: number;
  /** "Checks: 3 right, 1 partly right, ..." as the screen has always said it. */
  tally: string;
  /** One warm sentence about how the class went. */
  headline: string;
  /** Not-yet checks first, then partly right ones, each in class order. */
  workOnFirst: FinishItem[];
  /** What the learner asked during the class, once each, in order. */
  questions: string[];
}

/** The most items listed under "Work on first". */
export const MAX_WORK_ON = 4;
/** The most questions listed. */
export const MAX_QUESTIONS = 6;

function headline(
  total: number,
  right: number,
  notYet: number,
  partly: number,
  skipped: number,
): string {
  if (total === 0) return "This class had no check questions.";
  if (right === total) return "Every check was right. Well done.";
  if (skipped === total) return "You skipped the checks this time.";
  if (notYet === 0 && partly === 0)
    return "No check went wrong. The skipped ones are there when you want them.";
  if (right >= Math.ceil(total / 2))
    return "Most of it is landing. A few points are worth another look.";
  return "This one was a stretch, and that is fine. Start with the points below.";
}

export function summariseFinish(
  deck: FinishDeck,
  checks: Record<string, FinishVerdict>,
  questions: readonly string[],
): FinishSummary {
  let total = 0;
  const count = { right: 0, partly: 0, "not-yet": 0, skipped: 0 };
  const notYet: FinishItem[] = [];
  const partly: FinishItem[] = [];
  for (const slide of deck.slides) {
    if (!slide.check) continue;
    total++;
    const verdict = checks[slide.id];
    // A check never answered (the learner scrubbed past it) counts as skipped,
    // so the tally always adds up to the total.
    if (!verdict || !(verdict in count)) {
      count.skipped++;
      continue;
    }
    count[verdict]++;
    if (verdict === "not-yet" || verdict === "partly")
      (verdict === "not-yet" ? notYet : partly).push({
        slideId: slide.id,
        slideTitle: slide.title,
        prompt: slide.check.prompt,
        verdict,
      });
  }
  const seen = new Set<string>();
  const asked: string[] = [];
  for (const raw of questions) {
    const q = raw.trim();
    const key = q.toLowerCase();
    if (!q || seen.has(key)) continue;
    seen.add(key);
    asked.push(q);
  }
  return {
    total,
    right: count.right,
    partly: count.partly,
    notYet: count["not-yet"],
    skipped: count.skipped,
    tally:
      total === 0
        ? "This class had no check questions."
        : `Checks: ${count.right} right, ${count.partly} partly right, ${count["not-yet"]} not yet, ${count.skipped} skipped, of ${total}.`,
    headline: headline(
      total,
      count.right,
      count["not-yet"],
      count.partly,
      count.skipped,
    ),
    workOnFirst: [...notYet, ...partly].slice(0, MAX_WORK_ON),
    questions: asked.slice(0, MAX_QUESTIONS),
  };
}

/** The label beside a "Work on first" item. */
export const verdictWords = (verdict: FinishItem["verdict"]): string =>
  verdict === "not-yet" ? "Not yet" : "Partly right";
