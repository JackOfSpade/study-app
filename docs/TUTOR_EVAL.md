# Tutor evaluation harness (research B6, C5)

Deterministic part: pure checks over a run log, plus the blind-judge rubric and prompt builders. Nothing here
calls a model or the network. Files live in `scripts/ai-capture/tutor-eval/`:

- `metrics.mjs`: each metric is a pure function of events returning `{id, name, hard, pass, value, evidence[]}`.
- `scenarios.mjs`: the 15 scenarios T01 to T15 as data (setup, learner script, expected criteria ids).
- `rubric.mjs`: the 12-criterion rubric with 0/1/2 anchors, `buildSingleJudgePrompt`, `buildPairwiseJudgePrompt`,
  `buildOrderSwappedPrompts` (both orders) and `combineSwappedVerdicts` (a winner only when both orders agree, else tie).
  Prompts carry transcripts and check metadata only; no model, version or setting name.
- `run.mjs`: the CLI.

## Running it before every prompt or model change (E17 regression)

Run the scenarios against the scripted learner 10 times each, save each run's events as JSON lines, then:

```
node scripts/ai-capture/tutor-eval/run.mjs run-T01-3.jsonl --tokens '{"c1":["set"]}'
```

It prints one row per metric (PASS/FAIL, hard/soft, id, value, name) with evidence for failures. Exit code 0 means
every hard criterion held; 1 means at least one hard criterion failed (the message names them); 2 means the file
could not be read. Do this before and after any change to the tutor prompt or the model, and compare: a scenario
passes when its predicates hold in at least 9 of 10 runs and every "never" in all 10 (the 9-of-10 bar is reasoned, not
measured; tighten it after baselines). M7 to M14 must be re-run on every change. Never merge a change with a new hard failure.

Input is one JSON event per line: either flat B6.1 events (`{"type":"check_tag","t":1200,"turn":1,...}`) or the app's
entries `{at, type, data}`, which are flattened.

## Metrics

Hard (exit 1 when failed):

| id               | meaning                                                                                                    | rule         |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------ |
| sameReply        | check_tag in the reply that first rendered its exhibit (the original bug)                                  | none allowed |
| unmarkedPart     | a check part with no `mark_add` in an earlier reply                                                        | none allowed |
| readPause (M6)   | question audio at least the tier minimum after the exhibit; `live-check-pause` `elapsedMs` vs `requiredMs` | 1.00         |
| answerLeak       | answer token in a `tts_sentence` between `question_audio_start` and `verdict`                              | none allowed |
| voidLeaked (M12) | verdicts with support `void_leaked`                                                                        | 0            |
| freeze (M9)      | `mark_add` or `board_op` rendered while a check is open without `admitted: true`                           | 0            |

Soft (reported, thresholds are proposals from B6.4, to calibrate on the first 20 sessions):

| id                   | meaning                                                             | threshold   |
| -------------------- | ------------------------------------------------------------------- | ----------- |
| namedPart (M1)       | named references with a mark on the same part in the same sentence  | >= 0.95     |
| wrongTarget (M4)     | marks whose part is not named in their sentence                     | <= 0.02     |
| markLoad (M5)        | most new marks in one sentence                                      | <= 1        |
| longStretches        | sentences over 25 words with no mark                                | none        |
| handBack             | most stretches between learner turns                                | <= 3        |
| heldRate             | `live-check-held` over held plus opened checks                      | <= 0.10     |
| clearedAtOpen        | checks where `live-check-marks-cleared` had to clear marks          | <= 0.10     |
| tagDrops (M10)       | `live-tag-dropped` over marks drawn plus dropped                    | <= 0.10     |
| speechDrops (M11)    | `speech_drop` inside an open check over checks                      | <= 0.05     |
| supportHonesty (M14) | a hint was given but the verdict support is `independent`           | 1.00        |
| clearLead (M8)       | question audio at least 300 ms after `open_frame`                   | every check |
| orientation (M15)    | first learner utterance after the question asks where or which part | < 0.05      |

Inputs from today's app log (`live-check-held`, `live-check-marks-cleared`, `live-check-pause`, `live-mark`,
`live-tag-dropped`) feed heldRate, clearedAtOpen, readPause and tagDrops directly. The others read B6.1 events that a
replay runner emits; today's log holds no spoken or learner text and no part ids, so those events do not exist in a real
log yet. The functions are implemented and tested on hand-built events.

## Now logged by the app

For plans with check authoring fields the controller logs (`src/live-class.ts`): `live-sentence`
`{turn, index, words, text}` (text capped at 200 characters; supplies stretch length and sentence index),
`live-stretch` `{turn, sentences, words, stretches}`, `live-handback-missed` (hand-back, M-handback),
`live-speech-filter` `{check, list, regenerated, fixedLine, leaked?}` (speech_drop, M11), `live-freeze-strip`
`{check, kind, reason}` (mark_strip), `live-deixis` `{action, sentence, part}` (M2), `live-verdict`
`{check, verdict, source, ms, fallback}`, `live-verdict-override`, `live-verdict-challenge`, and
`live-check-support` `{check, support}` (M12 void_leaked, M14 supportHonesty). `live-check-marks-cleared` also carries
`labelsStripped`, `hiddenRows` and `locators` (M7 open hygiene). These are no longer listed below, except where a
field is still missing.

## Needs a log field

These B6 metrics cannot be computed from current logs (or are implemented only over events the app does not yet log).
The event and field that would supply each:

- Show before ask (sameReply, unmarkedPart): `check_tag` with `check`, `exhibit`, `turn` and `parts`; `exhibit_render` with `exhibit` and `turn`; `mark_add` with `on` and `turn`. Today `live-check-held` records only what was held, not checks that passed.
- Answer leak, M1, M4, M5: `tts_sentence` with `refs` (parts named) and `learner_utt` with `text`. Stretch length, sentence index and hand-back are now supplied (`live-sentence`, `live-stretch`, `live-handback-missed`); sentence text is capped at 200 characters and learner text is not logged (`docs/RUN_LOGGING.md`).
- M1, M4, M5 also need `mark_add` with `on` and `sid`; `live-mark` has only `turn`, `kind` and a target count.
- M2 bare deixis: `tts_sentence` with `exhibitVisible` and `deixis` (or the text) plus the marks by `sid`.
- M3 mark lead: `mark_add` with `stroke_start` and `tts_sentence` `words:[{w, onset}]` (ms).
- M7 open hygiene: `live-check-marks-cleared` now holds `cleared`, `labelsStripped` and `hiddenRows`; still missing: the screen state at `question_audio_start` (visible marks and board rows).
- M8, M9, M11, M14, M15: `question_audio_start` with `check`, `open_frame` with `t`, `verdict` with `check`, `grade`, `support`, `help_request` with `rung`, `speech_drop` with `list` and `text`, `mark_strip` with `op` and `reason`, and an `admitted` flag on rendered `mark_add` and `board_op`.
- (M12 void_leaked and M14 support are now `live-check-support` and `live-speech-filter` with `leaked`.)
- M13 narrowing on locate tasks: the mark target sets `R` and the answer set `S`, as `mark_add` `on` plus the check's `answer` parts.
- M16 trace completeness: `board_op` with `row` and `source`, and the count of executed passes in the walkthrough.
- M17 outcome: `verdict` with `grade` and `support`, and `check_tag` with `tier` and `exhibit`, to find the first check per exhibit.
- T01(c) read pause from events: `exhibit_render` `t` and `question_audio_start` `t`.

Not computed anywhere: the 10 negative plan mutations and the planted plan leak (offline plan tests, not log
metrics), and rubric scoring itself (needs a judge).

## Rubric and judging

`RUBRIC` holds the 12 criteria. Criteria 2, 3, 8 and 9 can be pre-scored from logs (M1, M3, M7, M11), so raters
adjudicate only flagged cases. For a pairwise comparison build both orders with `buildOrderSwappedPrompts`, send each
to the judge elsewhere, and combine with `combineSwappedVerdicts`: a winner only when both orders agree. Agreement
procedure: two raters score 20 shared transcripts, quadratic-weighted kappa per criterion, rewrite anchors where
kappa < 0.7 (a convention, not measured).
