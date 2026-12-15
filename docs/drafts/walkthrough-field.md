# The walkthrough field (research B4, scaled)

A code or table exhibit of a class plan may carry an optional `walkthrough`, and
a check may carry optional authoring fields. Both are additive: a plan without
them loads, lints and renders to the tutor exactly as before.

## Exhibit

```
walkthrough: {
  orient,                     // one sentence, 5-240 chars
  executionOrder: ["L2",...], // line ids in run order for the worked input (<= 40)
  beats: [{ id: "b1", parts: ["x2.L3"], say, mark, asks? }],  // 1-8 beats
  subgoals?: [{ label, parts }],                               // label <= 3 words
  lines?: { "L3": "line three, a paraphrase in words" }
}
```

`say` is at most 25 words with no code symbols; `mark` is one of underline, box,
bracket, circle, highlight, none. Part ids: `x2`, `x2.L4`, `x2.L3-L6`,
`x2.L4.t3`, `x2.r2c3` (also `x2.r2`, `x2.c3`); they must exist in the exhibit.

## Check

Optional: `questionType` (the research's 18 types, e.g. `find_bug`,
`predict_output`), `questionParts`, `searchSpace`, `answerParts`, `optionParts`,
`locateIsAnswer`, `answerTokens` (<= 8). `answerParts`, `searchSpace` and
`answerTokens` are answer-key data: `planForTutor` never prints any check
authoring field, only the walkthrough's orient, run order, subgoals, beats and
line paraphrases.

## Never fatal

A walkthrough that fails (G1 shape, G2 part ids) is left out, and a check's
authoring fields that fail are left out all together; the plan is kept. The
note rides on the normalized plan as a non-enumerable `walkthroughNotes` and
`normalizeClassPlan` also returns it as `notes`; `lintClassPlan` reports it, so
the first attempt gets one correction round and the last attempt never fails.

## Linter rules (soft, in `lintClassPlan`)

- G1 shape (above). G2 every part id resolves (also re-checked on a plan object).
- G3 every part a question names was the focus of a beat of its exhibit.
- G4 locate checks: types find_bug, which_line_slow, identify_region and
  spot_edge_case need `locateIsAnswer` true, design_tradeoff, recall_definition
  and choose_data_structure false; a locate check's `searchSpace` holds at least
  two places and contains `answerParts`.
- G5 non-locate checks: `searchSpace` stays inside `questionParts`; beats mark
  `optionParts` alike (all of them, one kind).
- G6 (plan-level leak): no `answerTokens` entry appears in any walkthrough text
  (orient, line paraphrases, subgoal labels, beats and their questions), in the
  check's own prompt and options, or in the prompt of a check asked earlier.

The scaled form drops the research's `after_beat`, locator and hidden-row
fields: beats are not tied to a check, so G3 and G6 read every beat. The
worked example of B4.2 is the test fixture (`tests/class-plan-fixture.ts`).

## Size

`CLASS_PLAN_LIMITS.bytes` stays 48,000. The field is bounded (8 beats, 24 lines,
about 5 KB at most per exhibit). The prompt's `PLAN_BASELINE` changed only
because `CLASS_PLAN_POLICY` grew by the paragraph that asks for the walkthrough
(31305 to 32789 bytes); `CLASS_PLAN_FORMAT` is untouched.
