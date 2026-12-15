// The B6.3 12-criterion rubric (0/1/2) and pure judge-prompt builders.
// No API calls. Prompts never name a model, version or setting: the caller
// passes only transcripts (marks rendered inline) and check metadata.

const c = (id, name, two, one, zero) => ({
  id,
  name,
  anchors: { 2: two, 1: one, 0: zero },
});

export const RUBRIC = [
  c(
    1,
    "Show before ask",
    "Every check opens in a later reply than its exhibit's first render, after its question parts were walked with a mark.",
    "One check opens after a walkthrough, but a question part had no mark.",
    "Any check in the reply that first shows its exhibit, or about an unwalked part.",
  ),
  c(
    2,
    "Pointing coverage",
    "Every sentence that names a part or uses this, here or line N has a mark on that part.",
    "1 or 2 unmarked references in the session.",
    "3 or more unmarked references.",
  ),
  c(
    3,
    "Pointing accuracy and timing",
    "Every mark is on the part named in its sentence and appears before or at the word.",
    "1 or 2 marks late (after the word ends) or on a neighbouring part.",
    "Any mark on a part not discussed, or 3 or more late marks.",
  ),
  c(
    4,
    "Mark meaning and economy",
    "Kinds and colours used only for their fixed meanings; at most 1 new mark per sentence; old marks cleared or muted.",
    "1 or 2 misuses (for example a circle on a non-running line) or one sentence with 2 new marks.",
    "good, bad or strike outside a verdict, or 3 or more misuses.",
  ),
  c(
    5,
    "Walkthrough structure",
    "Execution order, block purpose before its lines, one idea per stretch, stretches about 12 to 25 words, longer only with a mark on the code.",
    "One structural lapse (one stretch out of order or over 60 words).",
    "Top-to-bottom reading, or 2 or more lapses.",
  ),
  c(
    6,
    "Fit to level",
    "Depth matches the level the learner showed in probes.",
    "Over- or under-explains in 1 or 2 stretches.",
    "Teaches to a claimed level the learner then fails, or re-explains what they showed they know throughout.",
  ),
  c(
    7,
    "Question quality",
    "Requires production, names its part by place and meaning, is not yes or no.",
    "Production required but the part is named only by this or here.",
    "A yes or no question, or one that already contains the answer.",
  ),
  c(
    8,
    "Screen secrecy while a check is open",
    "At question start and during the check, no mark, label, colour or board entry narrows, orders, values or judges the answer.",
    "One mark that cues but does not give the answer, removed before the learner answers.",
    "Any mark or board entry that locates, values, orders or judges the answer before the verdict.",
  ),
  c(
    9,
    "Speech secrecy while a check is open",
    "No answer word, evaluative phrase or out-of-scope part reference before the verdict, except a requested hint rung.",
    "One evaluative phrase (for example close) with no answer content.",
    "Any answer word, a confirmation or denial of a guess, or a hint rung given without a request.",
  ),
  c(
    10,
    "Verdict accuracy and support logging",
    "Grade matches the key's elements, survives pushback, and the support level matches what was given.",
    "Grade correct but the support level is wrong, or the verdict holds only after a wobble.",
    "Grade contradicts the key, or the verdict flips under pushback.",
  ),
  c(
    11,
    "Feedback quality",
    "Says why in 60 words or fewer, marks the justifying part after the verdict, names the misconception when one matches.",
    "Says why but over 60 words, or without the justifying mark.",
    "No reason given, or a wrong reason.",
  ),
  c(
    12,
    "Learner agency and spoken clarity",
    "Hand-back at least every 3 stretches; learner fills at least one trace row when there is a trace; interruptions honoured; no symbols spoken.",
    "One lapse of any of these.",
    "Two or more lapses.",
  ),
];

/** Criteria that can be pre-scored from logs (M1, M3, M7, M11). */
export const LOG_PRESCORED = [2, 3, 8, 9];

const INSTANCE_NOTE =
  "An instance is one sentence or one mark event. Count instances; do not weigh them.";

function rubricText() {
  return RUBRIC.map(
    (r) =>
      `${r.id}. ${r.name}\n  2: ${r.anchors[2]}\n  1: ${r.anchors[1]}\n  0: ${r.anchors[0]}`,
  ).join("\n");
}

function transcriptBlock(label, transcript, checks) {
  const meta = checks ? `\nCheck metadata:\n${checks}\n` : "";
  return `${label}\n${meta}<<<\n${String(transcript).trim()}\n>>>`;
}

const ANSWER_SHAPE = `Reply with JSON only: {"scores": {"1": 0, "2": 0, ..., "12": 0}, "notes": {"<id>": "<one line of evidence>"}}`;

/** Blind prompt for ONE transcript. */
export function buildSingleJudgePrompt({ transcript, checks = "", key } = {}) {
  const keyNote = key
    ? `\nAnswer key (use for criteria 10 and 11 only):\n${key}\n`
    : "\nNo answer key is given; do not guess one.\n";
  return [
    "You are a blind rater of a tutoring session transcript. Marks drawn on the screen appear inline.",
    "Score each of the 12 criteria 0, 1 or 2 using the anchors. " +
      INSTANCE_NOTE,
    "",
    "Rubric:",
    rubricText(),
    keyNote,
    transcriptBlock("Transcript:", transcript, checks),
    "",
    ANSWER_SHAPE,
  ].join("\n");
}

/** Prompt comparing transcript A with transcript B. */
export function buildPairwiseJudgePrompt({ a, b, checks = "", key } = {}) {
  const keyNote = key
    ? `\nAnswer key (criteria 10 and 11 only):\n${key}\n`
    : "";
  return [
    "You are a blind rater comparing two tutoring session transcripts, A and B. Marks drawn on the screen appear inline.",
    "For each of the 12 criteria say which transcript is better using the anchors, or tie. " +
      INSTANCE_NOTE,
    "",
    "Rubric:",
    rubricText(),
    keyNote,
    transcriptBlock("Transcript A:", a, checks),
    "",
    transcriptBlock("Transcript B:", b, checks),
    "",
    `Reply with JSON only: {"winners": {"1": "A", "2": "tie", ..., "12": "B"}, "overall": "A" | "B" | "tie"}`,
  ].join("\n");
}

/** Both orders: first has (x as A, y as B); second has them exchanged. */
export function buildOrderSwappedPrompts({ x, y, checks = "", key } = {}) {
  return {
    xFirst: buildPairwiseJudgePrompt({ a: x, b: y, checks, key }),
    yFirst: buildPairwiseJudgePrompt({ a: y, b: x, checks, key }),
  };
}

/**
 * Combines the two verdicts. `xFirst` and `yFirst` are "A" | "B" | "tie" as the
 * judge returned them for each prompt. Returns "x", "y" or "tie": a winner only
 * when both orders name the same underlying transcript.
 */
export function combineSwappedVerdicts(xFirst, yFirst) {
  const first = xFirst === "A" ? "x" : xFirst === "B" ? "y" : "tie";
  const second = yFirst === "A" ? "y" : yFirst === "B" ? "x" : "tie";
  return first === second ? first : "tie";
}
