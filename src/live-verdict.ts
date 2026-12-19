/**
 * The separate verdict step of a live class (docs/AI_TASKS.md, `check-verdict`):
 * a pure client. It builds the request from a plan check, judges through an
 * injected call (so no test needs the network), retries once on an invalid
 * reply and never throws: on failure it returns a fallback result, and the
 * tutor's own `<verdict>` then stands, as before.
 */
import type { PlanCheck } from "../scripts/lib/class-plan-schema.mjs";
import {
  normalizeVerdict,
  VERDICT_LIMITS,
} from "../scripts/lib/verdict-schema.mjs";
import type { Verdict } from "../scripts/lib/verdict-schema.mjs";

export interface VerdictElementKey {
  id: string;
  text: string;
}

export interface VerdictRequest {
  check: {
    id: string;
    prompt: string;
    type: string;
    requiredElements: VerdictElementKey[];
    answerTokens: string[];
    rubric: { right: string; partly: string; wrong: string };
    choiceOptions?: { id: string; text: string }[];
  };
  answer: string;
  hintLevel?: number;
  actualOutput?: string;
  challenge?: {
    claim: string;
    previous: { verdict: string; elements: Verdict["elements"] };
  };
}

export type VerdictResult =
  | (Verdict & { fallback?: false })
  | { verdict: null; fallback: true; reason: string };

/** The injected call: sends the request payload, resolves to the raw reply. */
export type VerdictCall = (payload: VerdictRequest) => Promise<unknown>;

const ELEMENT_MAX = 8;
const ELEMENT_CHARS = 300;
const ANSWER_CHARS = 2000;

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/**
 * The key's required elements of a plan check. Order of preference: explicit
 * `requiredElements`, then the authored `answerParts`; otherwise derived from
 * the key's `answer` line: a choice check has one element (the correct
 * option), a short check has one element per sentence or semicolon clause of
 * its answer (at most 8), or the whole answer when it is a single sentence.
 */
export function requiredElementsOf(check: PlanCheck): VerdictElementKey[] {
  const loose = check as unknown as {
    requiredElements?: unknown;
    answerParts?: unknown;
  };
  const explicit = Array.isArray(loose.requiredElements)
    ? (loose.requiredElements as unknown[])
    : [];
  const given = explicit
    .map((e, i) => {
      if (typeof e === "string") return { id: `e${i + 1}`, text: e };
      const r = e as { id?: unknown; text?: unknown };
      return typeof r?.text === "string"
        ? { id: typeof r.id === "string" ? r.id : `e${i + 1}`, text: r.text }
        : undefined;
    })
    .filter((e): e is VerdictElementKey => !!e && !!e.text.trim());
  let texts: string[];
  if (given.length)
    return given
      .slice(0, ELEMENT_MAX)
      .map((e) => ({ id: e.id, text: clip(e.text, ELEMENT_CHARS) }));
  if (check.kind === "choice") {
    const option = check.options.find((o) => o.id === check.correctId);
    texts = [
      `Chooses option ${check.correctId}${option ? `: ${option.text}` : ""}`,
    ];
  } else if (
    Array.isArray(loose.answerParts) &&
    loose.answerParts.some((p) => typeof p === "string" && p.trim())
  ) {
    texts = (loose.answerParts as unknown[]).filter(
      (p): p is string => typeof p === "string" && !!p.trim(),
    );
  } else {
    texts = check.answer
      .split(/(?<=[.!?])\s+|;\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!texts.length) texts = [check.answer.trim()];
  }
  return texts
    .slice(0, ELEMENT_MAX)
    .map((text, i) => ({ id: `e${i + 1}`, text: clip(text, ELEMENT_CHARS) }));
}

/** The request for one learner answer to a plan check. The rubric is the
 * plan's per-check meaning of each verdict, derived from the key. */
export function buildVerdictRequest(
  planCheck: PlanCheck,
  answer: string,
  opts: { hintLevel?: number; actualOutput?: string } = {},
): VerdictRequest {
  const requiredElements = requiredElementsOf(planCheck);
  const tokens = planCheck.answerTokens ?? [];
  return {
    check: {
      id: planCheck.id,
      prompt: planCheck.prompt,
      type: planCheck.questionType ?? planCheck.kind,
      requiredElements,
      answerTokens: tokens.slice(0, 8),
      rubric: {
        right: `Everything the prompt asks is answered correctly. Teaching key, which may explain more than was asked: ${clip(planCheck.answer, 400)}`,
        partly: "Some but not every required element is met.",
        wrong: "No required element is met, or the answer contradicts the key.",
      },
      ...(planCheck.kind === "choice"
        ? { choiceOptions: planCheck.options.map((o) => ({ ...o })) }
        : {}),
    },
    answer: clip(answer, ANSWER_CHARS),
    ...(opts.hintLevel !== undefined ? { hintLevel: opts.hintLevel } : {}),
    ...(opts.actualOutput
      ? { actualOutput: clip(opts.actualOutput, 2000) }
      : {}),
  };
}

const fallback = (reason: string): VerdictResult => ({
  verdict: null,
  fallback: true,
  reason,
});

/** Judges the request through `call`: one retry when the call fails or the
 * reply is not a valid verdict. Never throws. */
export async function judgeCheck(
  request: VerdictRequest,
  call: VerdictCall,
): Promise<VerdictResult> {
  let reason = "no attempt was made";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return { ...normalizeVerdict(await call(request), request) };
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  return fallback(reason);
}

/** The learner disputes a verdict: a fresh re-grade beside the previous
 * judgement. The verdict changes only when the reply names a misjudged
 * element (the normalizer enforces it); mere pushback keeps it. */
export async function challengeRegrade(
  request: VerdictRequest,
  previous: { verdict: string; elements: Verdict["elements"] },
  claim: string,
  call: VerdictCall,
): Promise<VerdictResult> {
  const { challenge: _earlier, ...plain } = request;
  return judgeCheck(
    {
      ...plain,
      challenge: {
        claim: clip(claim, VERDICT_LIMITS.claim),
        previous: { verdict: previous.verdict, elements: previous.elements },
      },
    },
    call,
  );
}
