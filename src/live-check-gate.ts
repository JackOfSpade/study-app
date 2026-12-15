/**
 * Pure rules behind the live class's check gates: how long an exhibit needs
 * to be read before a check about it, what a check prompt asks for, and which
 * marks would give a check's answer away. Nothing here touches the class.
 */

/** Time to read an exhibit of `nonBlankLines` lines: 3 s plus 1.5 s a line,
 * at most 20 s. */
export function readPauseMs(nonBlankLines: number): number {
  const lines = Number.isFinite(nonBlankLines)
    ? Math.max(0, Math.floor(nonBlankLines))
    : 0;
  return Math.min(20000, 3000 + 1500 * lines);
}

export type CheckPromptKind = "locate" | "predict" | "compare" | "other";

const PART = "(?:line|part|step|row|column|statement|call|clause|branch|loop)";
const FAULT =
  "(?:bug|error|mistake|slow(?:est)?|bottleneck|problem|issue|off-by-one|flaw|culprit)";

const LOCATE = [
  new RegExp(`\\bwhere(?:'s| is| are| does| do)?\\b[^.?!]*\\b${FAULT}\\b`),
  new RegExp(
    `\\bwhich\\s+${PART}s?\\b[^.?!]*\\b(?:wrong|buggy|slow|broken|incorrect|fails?|causes?|has the|is the|contains?)`,
  ),
  new RegExp(
    `\\b(?:find|spot|locate|point (?:to|at|out)|identify|pick out)\\s+(?:the|a|an|which)\\s+(?:\\w+\\s+)?(?:${FAULT}|${PART})\\b`,
  ),
  /\bwhat(?:'s| is)\s+wrong\b/,
  /\bwhat\s+went\s+wrong\b/,
  /\bwhat(?:'s| is)\s+the\s+(?:bug|mistake|error)\b/,
];

const COMPARE = [
  /\bcompare\b/,
  /\bversus\b/,
  /\bvs\.?(?=\s)/,
  /\bwhich\s+of\b[^.?!]*\bor\b/,
  /\bwhich\s+(?:one\s+)?is\s+(?:faster|slower|better|cheaper|simpler)\b[^.?!]*\bor\b/,
  /\bdifference between\b/,
];

const PREDICT = [
  /\bwhat\s+(?:does|will|would)\b[^.?!]*\b(?:print|output|return|log|show|display|produce|give|yield|evaluate)\b/,
  /\bwhat\s+(?:is|gets|will be)\s+(?:printed|output|returned|logged)\b/,
  /\bwhat\s+(?:value|result)\b/,
  /\bwhat\s+is\s+(?:x|y|i|n|the value|the result)\b/,
  /\btrace\b/,
  /\bhow\s+many\s+times\b/,
  /\bwhat(?:'s| is)?\s+(?:the\s+)?(?:time\s+|space\s+)?complexity\b/,
  /\bbig[\s-]?o\b/,
  /\bwhat\s+(?:does|will)\b[^.?!]*\bcost\b/,
  /\bhow\s+much\s+(?:work|time|memory)\b/,
  /\bwhat\s+(?:is|will be)\s+the\s+(?:cost|output|return value)\b/,
];

/** What a check prompt asks the learner to do. Case-insensitive. */
export function classifyCheckPrompt(prompt: string): CheckPromptKind {
  const text = String(prompt ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (LOCATE.some((re) => re.test(text))) return "locate";
  if (COMPARE.some((re) => re.test(text))) return "compare";
  if (PREDICT.some((re) => re.test(text))) return "predict";
  return "other";
}

/** The part of a mark this module reads. */
export interface GateMark {
  key?: string;
  id?: string;
  kind: string;
  color: string;
  targets: { exhibit: string; part?: string; quote?: string }[];
  from?: unknown;
  to?: unknown;
}

export interface Clearing {
  id: string;
  reason: string;
}

/** The name a mark is cleared by: the tutor's id, else its own key. */
export const gateMarkId = (mark: GateMark): string => mark.id ?? mark.key ?? "";

/** A box round the whole of one exhibit (no part, no quoted words). */
const wholeBox = (mark: GateMark): boolean =>
  mark.kind === "box" &&
  !mark.from &&
  !mark.to &&
  mark.targets.length === 1 &&
  mark.targets[0].part === undefined &&
  mark.targets[0].quote === undefined;

/**
 * The marks that must come down when a check of `kind` opens (the marks are
 * those on the check's exhibits). V1: a verdict colour; V2: a strike; V3: an
 * arrow or a label; V8: path marks for a predict prompt; V10: for a locate
 * prompt everything but one box round the whole exhibit. Locator marks (box,
 * underline, bracket in the accent colour) otherwise stay. V13 (compare:
 * unequal marks on the options) is not implemented: the options of a
 * comparison cannot be told from mark targets.
 */
export function marksToClear(
  marks: readonly GateMark[],
  kind: CheckPromptKind,
): Clearing[] {
  const out: Clearing[] = [];
  let keptBox = false;
  for (const mark of marks) {
    const id = gateMarkId(mark);
    let reason: string | undefined;
    if (mark.color === "good" || mark.color === "bad")
      reason = `V1 verdict colour (${mark.color}) gives the answer away`;
    else if (mark.kind === "strike") reason = "V2 strike gives the answer away";
    else if (mark.kind === "arrow" || mark.kind === "label")
      reason = `V3 ${mark.kind} states or points at the answer`;
    else if (
      kind === "predict" &&
      (mark.kind === "circle" ||
        mark.kind === "highlight" ||
        mark.kind === "arrow")
    )
      reason = `V8 path mark (${mark.kind}) traces the answer`;
    else if (kind === "locate") {
      if (wholeBox(mark) && !keptBox) keptBox = true;
      else reason = `V10 locate: ${mark.kind} mark narrows where to look`;
    }
    if (reason) out.push({ id, reason });
  }
  return out;
}
