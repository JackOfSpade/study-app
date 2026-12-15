# Deep research and fix session: the AI professor, drawing, and other open gaps

You are working in /Users/jack/Desktop/My Apps/study-app. Read AGENTS.md and CLAUDE.md first and follow them
(protect `.local/saves`, the pinned curriculum files and ports 5173/4318; verify with `npm run typecheck`,
`npm run format:check`, `npm test`, `npx playwright test`, `npm run build`; report real results, failures included).
Also read docs/TEACHING_PRACTICE.md (a first research pass already written, extend it, don't discard it),
docs/LIVE_TUTOR_PLAN.md, docs/CLASSROOM.md ("The live class", "Drawing on the slides"), docs/AI_MODEL_SELECTION.md
(test budget rule: skip ladders that cannot pay back in six months; the first small test of a call always runs) and
the memory-backed user rules: automatic setup with no review steps or jargon on learner screens; route re-planned
continuously from evidence; per-topic disclosure that blocks; read-once text vanishes; no loading screens in class
(the tutor covers waits in character); verify AI prompt changes with real generations judged against the documented
rules, not by handing outputs to the user.

Use the Parallel Search connector (mcp web_search / web_fetch) for all web research. Issue independent searches in
parallel, fetch primary sources (papers, not blogs) when excerpts are thin, and cite every claim you rely on in the
docs you write. This session may run for hours: work through the parts in order, commit nothing unless told, and
keep a running log at docs/drafts/deep-research-log.md (what you searched, what you concluded, what you changed).

## Part 1. The bug that started this (do first)

Bug report: .local/bug-reports/bug-report-2026-12-15T11-07-52-709Z.md. In a live class on PY:T01 the tutor showed a
code exhibit and, in the same reply, asked "In one sentence, what question does it ask on every pass through the
loop?" about one line, with no mark on that line and no walkthrough. The learner asked why the AI did not use the
drawing ability to point at the line, and whether the AI uses drawing as much as it could. Second complaint: the
tutor shows a block of code then instantly questions the learner as if they had read and understood all of it at
once, like an AI. Real professors walk through code with drawings so the learner understands faster than by reading
alone.

Established facts (verify, then build on them):
- scripts/lib/live-tutor.mjs `readMark` (about lines 1385-1397) and `readBoard` refuse every `<mark>`/`<board>`
  while a check is open, because a mark on the check's exhibits could give the answer away. Marks placed before
  `<check/>` stay up until cleared. Keep the guard's semantics unless research and tests justify a safer, narrower
  relaxation (for example, locator-only marks on the part a question names); if you relax it, add tests that prove
  no answer-bearing mark can pass.
- The DRAWING section only asks (does not enforce) "at most 2 marks per stretch" (`MARKS_PER_STRETCH`), and no rule
  tells the tutor to walk code before asking about it. The tutor's first reply in a class is built from the class
  plan's points, exhibits and checks (scripts/lib/class-plan-schema.mjs), so check whether the plan itself should
  carry a walkthrough order (per code exhibit: the parts to point at, in execution order) instead of only prompt text.

Tasks:
1. Audit drawing use. Read (never edit or copy) the learner's saved classroom recordings under .local/saves via the
   bridge's own readers or a read-only script. Count marks and board changes per shown exhibit, per class, and the
   share of exhibit-showing stretches with zero marks, and how often a question about a line came with no mark.
   Write the numbers to docs/drafts/drawing-audit.md. If recordings cannot be read safely, say so and audit the
   test fixtures and prompt instead.
2. Fix the prompt (scripts/lib/live-tutor.mjs TEACHING, DRAWING, CHECKS; scripts/lib/live-tutor.d.mts constants):
   walk-before-ask; point as each piece is named and start the mark with the words; mark the part a question is about
   before `<check/>` and leave it up, never the answer; never ask in the reply that first shows an exhibit; predict
   then trace, with a trace table of changing variables on the scratch board (one board change per pass); fade with
   evidence (short pointed pass for a learner who showed the skill, full step-through for a new idea); no bare
   praise; raise the marks-per-stretch ask from 2 to about 4 and require at least one mark per stretch that talks
   about an exhibit; walk code one mark per step and clear the previous one by id. Add tests for each rule
   (tests/live-tutor.test.mjs, tests/live-drawing-tags.test.mjs); do not weaken any existing assertion.
3. Check the other places that decide drawing use: `class-plan` (does it make exhibits with named parts for every
   line worth pointing at?), `class-exhibit` slides, the opener (`live-opener`), the first-turn builder in
   src/live-class.ts, and `[marks on screen]` notes. Fix any that starve the tutor of parts to point at.
4. Run a real-generation check (the first small test always runs): a handful of real tutor turns on code topics such
   as PY:T01 through the real route, judged blind against the new rules (marked before asked, walked in execution
   order, no question in the first-showing reply, answer never leaked). Iterate by changing structure or model
   settings before appending more rules (the user's rule: rule-appending loops bloat prompts). Record the result and
   the new baseline in docs/AI_MODEL_SELECTION.md.

## Part 2. Deep research: modelling the ideal AI professor

Goal: not to copy human professors, but to keep what raises learning efficiency and drop their deficiencies, for a
one-to-one voice AI tutor with live drawing, a scratch board, exhibits (code, tables, figures) and checks. Build the
evidence base into docs/TEACHING_PRACTICE.md (extend, keep the structure: practices to copy, habits to leave out,
how the rules reach the tutor, sources). For each topic give: the finding, effect size or strength of evidence,
boundary conditions (prior knowledge, topic, age), and the concrete rule or code change it implies. Flag weak or
contested evidence honestly (for example learning styles, Dale's cone, and the myths that circulate about tutoring).

Topics (search each, fetch primary sources):
1. Guiding attention: signaling, pointing, deictic gestures, cueing, spotlight/highlight and animation timing;
   simultaneous versus delayed pointing and the expertise-reversal boundary; eye-tracking of novices versus experts
   reading code; split-attention and spatial/temporal contiguity; redundancy (reading text aloud that is on screen).
2. Teaching code: worked examples, faded examples, subgoal labelling, code tracing and notional machines, PRIMM,
   Parsons problems, "explain in plain English" questions, live coding versus slides, reading before writing,
   misconception research for Python (aliasing, mutation, scope, loop variables), program comprehension models.
3. Pacing and load: segmenting, learner-paced versus system-paced, pauses and wait time (including the 2024 medical
   seminar finding and Rowe's classic work), cognitive load measurement, speaking rate for spoken explanation and
   for listeners with different languages, how long a spoken stretch should be, when to hand the turn back.
4. Questioning: question types and timing, checking understanding without inviting yes, retrieval practice and the
   testing effect, spacing and interleaving, prediction before explanation, hypercorrection, feedback timing and
   content (immediate versus delayed, elaborated versus verdict only), productive failure and when it backfires.
5. Expert human tutoring and its AI versions: Lepper and Woolverton INSPIRE, Chi's ICAP and tutoring studies,
   Graesser's AutoTutor expectation-misconception dialogue, VanLehn's "step-based versus substep-based" tutoring
   effect sizes, Bloom's two sigma and later critiques, Khanmigo/Tutor CoPilot/Harvard physics AI tutor RCT and any
   2024-2026 randomized trials of LLM tutors (including their failures: answer leaking, sycophancy, over-helping).
6. Adapting: expertise reversal, prior-knowledge diagnosis in one or two questions, mastery thresholds, metacognition
   and calibration (illusion of knowing), motivation, frustration and when to slow down, self-explanation prompts.
7. Voice and multimodal delivery: voice versus text tutoring evidence, prosody and social cues, the personalization
   and voice principles, interruptions and barge-in, how to cover latency in character, redundancy of captions.
8. Drawing and visuals made by the tutor: dynamic versus static visuals, learner-generated drawing, whiteboard
   versus slides, what makes a hand-drawn mark look natural without distracting, animation speed.
9. AI-specific deficiencies to design out: assuming instant comprehension, over-explaining, premature answers,
   flattering feedback, verbosity, hallucinated code behaviour (verify claims by running code), and how to detect
   confusion from voice transcripts alone.

For each topic end with "Rules for the tutor": numbered, testable, short enough to put in a prompt. Then decide, with
reasons, which rules belong in the tutor prompt, the class plan schema, the check/verdict logic, the exhibits, or
app behaviour (pacing, timers) so nothing is solved by prompt text that code should enforce.

## Part 3. Other research and fixes surfaced by the same bug report (unrelated to drawing)

Investigate each, write findings in docs/drafts/deep-research-log.md, fix what is safe, and list what needs the
user's decision:
1. Save quota. The report shows `save-fallback-copy-failed: QuotaExceededError` writing `study-save-v1` to
   localStorage at 8,611,344 characters. Biggest parts: `record.study` 6.2 MB, of which `study.roadmapReconciliations`
   3.1 MB, `study.roadmapAdoptionBackups` 1.1 MB, `study.roadmapExport` 0.5 MB, `study.learner` 0.64 MB,
   `study.archives` 0.73 MB. Research browser storage limits and options (IndexedDB-only primary, compression,
   pruning old reconciliation backups) and propose a backward-compatible plan. Never change the save envelope,
   encoding or integrity scheme without an explicit, tested migration (AGENTS.md); never rewrite `.local/saves`.
2. Class preparation latency. `live-prepared` took 229 s and 368 s, `class-plan` call 290 s and $0.97, with a
   33k-token output. Research and measure ways to cut it (shorter plans, streaming partial plans so the class can
   start, splitting exhibits generation, caching, model/effort choice under the test-budget rule), and how long a
   learner will tolerate waiting before a class (research on waiting and perceived latency), respecting the rule that
   only Regenerate class shows a loading screen.
3. Voice reliability. `live-voice-failed code PLAYBACK` appeared once; microphone listening, barge-in and recognition
   accuracy for code words ("i less than length", "dict", "def") have never run a full real class (LIVE_TUTOR_PLAN.md).
   Research streaming speech-recognition options and vocabulary biasing for programming speech, then design a
   real-microphone test checklist the user can run.
4. Hand-drawn mark tuning. `src/hand/geometry.ts` and the `GUESS` constants in `src/live-marks.ts` are first guesses;
   research what makes pen marks read as natural and legible (stroke timing, overshoot, jitter), then tune using
   /hand-lab.html by measured criteria, not taste.
5. Placeholder AI settings. `class-plan`, `class-exhibit`, `live-tutor` and `live-opener` run at placeholder settings
   with first tests only (docs/AI_MODEL_SELECTION.md). Apply the Test budget rule to each: write the three numbers
   (test cost, six-month return, quality at stake) and run only the tests that pass it. Put the rest in Open gaps.
6. Build skew. The report says the page loaded build 3c542f0cd8d336d2 while the server has eb038a01efb6d403.
   Investigate whether the app should tell the learner to reload (in a way that respects the no-jargon rule) and how
   it can do so without interrupting a live class.
7. Learning outcome measurement. The route and checks assume the AI's verdicts are reliable. Research how to measure
   whether classes actually improve retention here (delayed recheck design, transfer questions) using the data the
   app already records, and propose a lightweight, automatic evaluation that needs no extra learner effort.
8. Anything else you notice while doing the above that is a real defect or a missed opportunity for learning
   efficiency. List each with evidence; fix only what is clearly in scope and verified.

## Deliverables

- Updated docs/TEACHING_PRACTICE.md (comprehensive, sourced, with tutor rules per topic).
- The tutor/plan changes of Part 1 with tests, the audit and the real-generation result recorded.
- docs/drafts/deep-research-log.md with findings for Part 3 and a prioritized list of decisions for the user.
- A final report: what changed (file by file), commands run with real results, what was not done and why.
