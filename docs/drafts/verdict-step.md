# Verdict step: wiring points for the next job

Built: operation `check-verdict` (`scripts/lib/ai-contracts.mjs`), normalizer (`scripts/lib/verdict-schema.mjs`), gateway profile (Sonnet low, provisional, untested), bridge wrapper `verdictRequest` (`src/bridge-client.ts`), pure client `src/live-verdict.ts`, triage mapping in `scripts/ai-triage.mjs`, gold cases in `scripts/ai-capture/build-verdict-cases.ts`. `src/live-class.ts` and `scripts/lib/live-tutor.mjs` are untouched.

## Where live-class applies `<verdict>` today

The live tutor writes `<verdict check="c2" value="right|partly|wrong"/>` (see CHECKS in `scripts/lib/live-tutor.mjs`) and `src/live-class.ts` records it through `interpretTag` into the stored `checks` map (`{verdict, answer, at}`). Find it by searching `verdict` in `src/live-class.ts`.

## Wiring

1. When the learner answers an open check, before the tutor turn is sent, call `buildVerdictRequest(planCheck, heardAnswer, {hintLevel, actualOutput})` and `judgeCheck(request, verdictRequest)` (`verdictRequest` from `src/bridge-client.ts`, only when the status capabilities include `check-verdict`).
2. Pass `actualOutput` only from a real run of the learner's code.
3. Give the tutor the result as a note: verdict, `reasonForTutor`, and for `ask` the `askBack` to speak (never grade it). The tutor's own `<verdict>` tag should then agree with it; the app's record uses the step's verdict.
4. Required elements: the plan check has none, so `requiredElementsOf` derives them: explicit `requiredElements`, else `answerParts`, else one for a choice (the correct option), else one per sentence or semicolon clause of the key `answer` (max 8).

## On fallback

`judgeCheck` never throws. A result with `fallback: true` and `verdict: null` means the call failed twice or replied invalid: do nothing special, the tutor's own verdict stands, as today. Log `reason` only.

## How a challenge flows

When the learner disputes a verdict, call `challengeRegrade(request, previous, claimText, verdictRequest)` with the previous result's `verdict` and `elements`. The reply changes the verdict only when `changed` is true and `misjudgedElement` names an element whose `met` differs from the previous judgement; mere pushback keeps the verdict (the normalizer enforces it). Tell the tutor the outcome; on a fallback keep the previous verdict.

## Still owed

`npm run ai:triage record` for `check-verdict` after real generations; a ladder run of the gold cases and a measured setting in `docs/AI_MODEL_SELECTION.md`.
