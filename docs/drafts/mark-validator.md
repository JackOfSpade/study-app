# Typed mark validator (draft)

Pure module: `src/live-check-validate.ts`. Tests: `tests/live-check-validate.test.ts`. Nothing is wired into
`src/live-class.ts` yet. `src/live-check-gate.ts` is unchanged; its `classifyCheckPrompt` is the fallback for a
legacy check with no `questionType`.

## API

- Part algebra: `parsePart`, `normalisePart`, `covers(a, b)`, `overlaps(a, b)`, `inScope(part, scope[])`,
  `coversAll`, `meetsAny`, `granularity(part)` (token, line, block, exhibit). Ids: `x2`, `x2.L4`, `x2.L3-L6`,
  `x2.L4.t3`, `x2.r2c3`, `x2.r2`, `x2.c1`, `x2.gRegion`.
- `validateAtOpen(check, marks, { board?, screenText? })` returns `{ type, clear, stripLabels, hideRows,
  locators, problems, rowReasons, hideText }`. Every `reason` starts with its V-code (V1 to V15). It runs a data
  table (`TYPE_RULES`, Table B) for all 18 question types. On a locate task one failing mark on the check's
  exhibit makes every mark on it clear with a `V10` reason.
- `freezeFilter(op, check, state)` returns `{ allow, reason, exception?, support? }`. Exceptions: `repulse`,
  `scribe` (V14: the text must be inside the learner's last utterance after normalisation), `hint` (point rung,
  asked since the last rung; sets `support: "hinted"`). A strip reason starts with `E14` (or `V14`).
- `speechFilter(sentence, check, { open?, requestedRung? })` returns `{ drop, list?, match? }`, `list` being
  `answer_token`, `evaluative` or `out_of_scope`. It does nothing when `open` is false (default true: call it only
  while a check is open, so "close the file" is dropped during a check and spoken otherwise). A sentence equal to
  the requested rung's `text` is exempt.
- `deixisLint(sentence, marksInSentence, openCheck, { exhibit, names })` returns `{ insert: { kind: "underline",
  colour: "accent", on }, beforeWord }` or `{ log }`. Nothing is inserted with a check open.
- `supportLevel(events)` (independent, relocated, hinted, prompted, bottomed_out, void_leaked) and
  `countsForMastery(level)` (independent and relocated only).
- Helpers: `toValMark(gateMark)` adapts a `GateMark`/`LiveMark` (a target with no part is the whole exhibit; quotes
  are not resolved), `resolveQuestionType`, `normaliseSpeech`, `hasAnswerToken`, `findPartRefs`.

The check is a `CheckSpec` (camelCase plan fields: `questionType`, `questionParts`, `searchSpace`, `answerParts`,
`answerLinks`, `optionParts`, `locateIsAnswer`, `locatorScope`, `locatorKinds`, `minLocatorGranularity`,
`openPolicy`, `preOpenMarks`, `openBook`, `answerTokens`, `hints`, `prompt` for legacy).

## Wiring points for the next job (src/live-class.ts)

1. Check open (E3/E13): after E1/E2 pass, call `validateAtOpen` with the on-screen marks (`toValMark`). In one
   frame clear `clear`, strip `stripLabels`, hide `hideRows` and `hideText`, place `locators`; hold question audio
   until painted. Log each `reason`; surface `problems` to the plan linter.
2. While open (E14): run every mark or board op through `freezeFilter`; strip when `allow` is false and log the
   `reason`; record `support` / `repulse` events.
3. Before TTS of each sentence while open (E11): `speechFilter`; on a drop regenerate once, then speak the fixed
   line. If a match reaches audio, push `void_leaked`.
4. Each sentence with no check open (E6): `deixisLint`; apply `insert` fixes, report `log` in the next state line.
5. Verdict (E15): `supportLevel(events)`; only `countsForMastery` levels count; `void_leaked` schedules a fresh
   isomorphic check.

Not covered: ordinal part references ("the fourth line") in `speechFilter`/`deixisLint`; V14 is enforced in
`freezeFilter`, not at open.
