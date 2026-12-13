# Live tutor: build plan

Agreed with the owner on 2026-12-09. This replaces the scripted class (one call writes every slide and every spoken
sentence; see `CLASSROOM.md`) with a tutor that teaches in real time from a prepared lesson plan. Stages are built in
order; each ends with `npm run typecheck`, `npm test`, `npx playwright test` and `npm run build` passing. This file is
a working plan: when a stage lands, its section is replaced by a pointer to the doc that describes the built thing.

**Where it stands (2026-12-09).** Stages 1 and 2 are built: the class a learner starts is a live class, described as
built in [CLASSROOM.md](CLASSROOM.md) ("The live class"). Stage 3 (drawing on the slides) is built too, described in
CLASSROOM.md ("Drawing on the slides"). Stage 4 (streaming recognition and the opener) was built on 2026-12-09 too, so
stages 1-4 are built. A real class has been run once with the voice off, and recognition and the opener have had real
checks (see "First real runs"). Not yet done: no class with a real microphone and voice has run; the hand is untuned;
and the first tests of `class-plan`, `live-tutor` and `live-opener` are owed. The sections below are the plan as agreed; where the built thing differs, "What differs from the plan" says how.

## What was decided

- **Only a lesson plan is prepared.** The plan holds the goal, ordered teaching points with their verified facts and
  worked examples, checks with answer keys, likely misconceptions, and the visuals (code, tables, steps, figures,
  photos, boards), which are made before class and shown by reference. No narration is written ahead.
- **One warm Claude session per class** writes every spoken line. Each turn is a short note (elapsed time, what the
  learner said, what was heard and what was cut off, what is on screen). The app never inserts wording, and nothing
  returns "to the script".
- **Speech is streamed sentence by sentence.** The next stretch is generated while the current one plays.
- **Interruptions are ordinary turns.** The voice stops at the word; the note says what was heard and unheard; the
  tutor decides whether to resume, reword or drop the thought.
- **A fast neutral opener** (a second, cheaper warm session) covers the main model's latency after an interruption.
  It never judges ("Right", "Exactly" are forbidden). A gap of up to about 3 s between opener and substance is
  accepted. It is added right after the core loop works.
- **The tutor draws on the slides** in time with its speech: circle, box, underline, highlight, strike, arrow,
  bracket, label, clear. It points by part name or by quoting text; the app measures and draws. A blank scratch board
  takes new drawings through the existing board operations. Regions of photos come later.
- **Marks look and move like a hand drew them**: a fixed "hand" per tutor, a seed per mark, slow wander instead of
  jitter, realistic pen speed, slightly varying width. Sizes the research does not give are tuned by eye with the
  owner.
- **Speech recognition streams** to ElevenLabs realtime from the bridge, gated by the browser's own voice detector so
  only speech is sent. Mute releases the microphone, closes the socket and sends nothing. Partial transcripts allow a
  shorter end-of-speech wait than today's 1200 ms.
- **It stays a web app.** Measured on 2026-12-09: on-device recognition is about 0.3 s faster than today's batch call
  and ties with streaming; most of the delay is the silence wait.
- **Replay is the recorded transcript** with its visuals and marks, not a re-run.
- **Check grading stays on Opus.** Sonnet graded a wrong trace "partly" in 5 of 16 replies (`AI_MODEL_SELECTION.md`).

## Shape of the system

```
browser                                   bridge (loopback)                       outside
live-class.ts (controller)   ──POST /api/live/open──▶  live-route.mjs    ──spawn──▶ claude -p (warm, stream-json)
live-player.ts (speech queue) ◀─NDJSON events────────  reply-stream.mjs (sentences + tags)
live-view.ts (stage, chat)    ──POST /api/live/turn──▶
live-marks.ts + hand/*        ──POST /api/voice/speak (one sentence)──▶ eleven-voice.mjs ──▶ ElevenLabs TTS
classroom-mic/listen          ──POST /api/listen/* (audio)───────────▶ eleven-listen.mjs ──▶ ElevenLabs realtime STT
```

New files carry the `live-` prefix. The scripted class stays in place until stage 2 is proven, then the class entry
point opens the live class; stored decks keep opening in the scripted player (they are the owner's record).

### The lesson plan (`class-plan` operation)

One call, Opus high (the content must be sound; this is the old `classroom` call minus narration). Reply
`{requestId, plan}`:

- `v: 1`, `title`, `summary`, `minutes` (3-35, about 30 for a class with more to follow), `part`, `lastPart`, `later`
  (see Lectures below), `methods`, optional `detours`.
- `points[]` (3-12): `{id, goal, facts[] (the verified statements to teach), example?, misconceptions[]?, exhibits[]
(exhibit ids), check? (check id)}`.
- Optional `priorObjectives[]`: exact objective ids omitted from this class because prior class evidence directly
  demonstrated them. The validator checks that every id belongs to the requested topic.
- `exhibits[]`: `{id, title?, block}` where `block` is one of today's lesson blocks (prose, callout, code, table,
  steps, board, svg, photo). Validation, the figure pass (`classroom-figure`, `classroom-picture`) and `safeSvg` are
  reused unchanged. `svg` briefs now ask for an id on every labelled part.
- `checks[]` (2-5): today's `short` / `choice` shapes with answer keys.
- Limits and linting mirror `classroom-schema.mjs`; the plan is capped at 48,000 bytes.

The plan spends its points on the objectives still needed by this learner. If `learnerProfile.demonstrated` directly
supports an objective and no newer evidence shows a gap or misconception, the plan may leave that objective out.
Evidence is point-specific: a demonstration of one objective does not remove related objectives. If an already-planned
point is clearly supported by the same prior evidence, the live tutor may mark it demonstrated and skip its teaching
and check. The check is stored as skipped, never correct; the prior learner evidence remains distinct from self-report.

The preparing screen streams progress: the reply puts a top-level `text` field first (one line per point as it is
planned), which the gateway's stream reader already surfaces. That first line comes only after the model's thinking
(86 to 198 s in the first test; the CLI streams no thinking text), so the app shows its own lines about what the
class is planned from at once, and how long the wait is (`planningLines`, `src/live-prepare.ts`). A class with
less than a lecture left to teach is sent `size: {minutes, finish}` (`lectureSize`, `src/live-series.ts`) so it is
not padded to 30 minutes: at 22 minutes or less it must finish the topic, and from 23 to 29 the estimate only caps a
class that finishes the topic, while a topic that truly needs more may still be split.

### The live session (bridge)

- `scripts/lib/warm-session.mjs`: one `claude -p` process kept open with stream-json input and output and
  `--include-partial-messages`, the lockdown flags the gateway already uses, no tools. Ported from interview-helper
  (`electron/interviewClaudeCli.js`, `electron/interviewPracticeTransport.js`): instructions go in the first user
  message and must be answered with the bare word `READY`; a turn is one user message; an interrupted turn is
  stopped with an interrupt control request to the CLI (read to its end when the CLI does not take it) while the
  next turn queues behind it, and a reply's last sentence is released at the end of its text, not at the CLI's
  result line; a turn silent for 20 s fails the
  session, and a failed or crashed session is restarted once with the instructions plus the transcript of what was
  actually spoken, then the note is sent again.
- `scripts/lib/reply-stream.mjs`: incremental parser that emits whole sentences and separates control tags (ported
  from interview-helper's `createReplyStreamParser`).
- `scripts/live-route.mjs`: `POST /api/live/open` (`requestId`, `classId`, role, instructions, optional `spoken` → session id, after
  READY; the same `requestId` joins the session it already opened), `POST /api/live/turn` (session id, note → NDJSON
  stream of `{say}`, `{tag}`, `{unknown}`, then `{done}` or `{error}`), `/abort`, `/restart`, `/beat`, `/close` (by
  session or by `requestId`). Sessions close after 90 s without a turn or a beat and count toward `busy()`. At most
  two live sessions (tutor + opener), and a class opened with a new `classId` closes the previous class's sessions,
  so an unclean page exit never locks the learner out. A call that names a session a newer class closed is answered `LIVE_REPLACED`.
- Closing tags (`covered`, `verdict`, `wait`, `continue`, `end-class`) ride at the end of the sentence before them;
  other tags ride on the sentence after them. A reply that ends in tags with no sentence delivers them alone.
- Usage rows are written per READY handshake and per turn (`live-tutor`, `live-opener`; `mode` is open, restart or
  turn; an interrupted turn is `accepted` with `aborted: true`, a real cost and null token counts) with first-sentence time; text is never logged.
- Model settings are placeholders by analogy until first-tested (`AI_MODEL_SELECTION.md` policy): main `opus` /
  `medium` (nearest measured call is `classroom-turn`), opener `sonnet` / `low`. Both are one constant each.

### What the tutor writes

Plain spoken sentences with inline tags, no JSON:

| Tag                                                  | Meaning                                                                                                                     |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `<show id="x1"/>`                                    | put exhibit x1 on the stage (replaces or adds; `<hide id/>` removes)                                                        |
| `<covered id="p3"/>`                                 | point p3 has been taught (counted only when the sentence carrying it was spoken)                                            |
| `<practice id="p3"/>`                                | the preceding targeted practice question is for point p3; its response and tutor feedback are retained as unscored evidence |
| `<exchange id="p3"/>`                                | link the learner's latest response and the tutor's current feedback to point p3, without scoring it                         |
| `<check id="c2"/>`                                   | open check c2; the tutor's next words ask it                                                                                |
| `<verdict check="c2" value="right\|partly\|wrong"/>` | the judgement of the learner's answer                                                                                       |
| `<mark .../>`                                        | draw on the slide (below)                                                                                                   |
| `<board>…ops…</board>`                               | draw on the scratch board (existing board ops, validated by `normalizeChange`)                                              |
| `<wait s="20"/>`                                     | stop and wait for the learner (clamped 5-300 s)                                                                             |
| `<continue/>`                                        | nothing to wait for; the app asks for the next stretch                                                                      |
| `<end-class/>`                                       | the class is over (honoured after the farewell is spoken)                                                                   |

A stretch is at most about 60 spoken words. Unknown tags and unknown ids are dropped and reported to the tutor once.
Spoken text passes the existing `spokenCodeSlips` check per sentence; a failing sentence is dropped, not re-asked.

### Turn notes (what the tutor is told)

`[elapsed mm:ss]`, `[on screen: x1, x4; scratch board: yes]`, the part list of a newly shown exhibit,
`[You were interrupted after saying: '…'. Not heard: '…']`, `[Your previous reply was not spoken]`,
`[A noise cut you off after: '…'. Not heard: '…'. The learner said nothing; pick up where you stopped.]` (a sound that
was not words cut the tutor off; it comes with `[carry on]`),
`[learner silent Ns]`, `Learner: '…'` or `Learner (typed): '…'`, `[check c2 answer: '…']`,
`[Before your last reply the learner heard a short acknowledgement in your voice: '…'.]` (after a spoken opener; only
the part actually heard), `[carry on]`.

### Speech (browser)

`live-player.ts` keeps a queue of sentence clips. Each sentence is one `/api/voice/speak` request (already returns
character alignment); clips play back to back; sentence N+1 is requested while N plays. The player knows, per word,
what has been heard, so an interruption yields exact heard and unheard text. Tags fire when playback reaches their
place in the sentence. Without a voice the same queue runs on the silent 440 ms-per-word clock.

### Drawing

- **Part registry** (`live-parts.ts`): every exhibit part gets a stable name and a one-line description: board
  element ids (as built: found through `data-board-index`, because the board figure deliberately writes no element
  id into the page), code lines (`x2.L3`), table cells (`x3.r2c1`), step cells, SVG ids. The list goes to
  the tutor when the exhibit is first shown.
- **Marks**: `<mark kind="circle|box|underline|highlight|strike|bracket|label|arrow" on="id[,id…]" | quote="exact
words" in="x2" from= to= text= side= id= color="accent|good|bad"/>` and `<mark clear="all|id"/>`. Quoted text is
  found with a DOM Range over the exhibit. No coordinates.
- **Overlay**: one SVG per stage, inside the scrolling content, covering all exhibits so arrows cross blocks; marks
  re-measure on resize (`ResizeObserver`) and are rebuilt from state after a re-render.
- **Geometry** (`src/hand/geometry.ts`), translated from AI-Chalkboard with its numeric tests: enclosing ring
  (`hypot(w, h) / 2 + padding`), two-arc ellipse path, collision-avoiding label placement (bounded search, nil rather
  than overlap), on-target verdict with correction, stroke-inflated bounds.
- **Hand model** (`src/hand/`): targets → low-frequency deformation (bow, tilt, axis scale, closure overlap with a
  tail, endpoint scatter growing with length) → pen path timed by minimum jerk on straights and the one-third power
  law on curves, corner slow-downs, duration ∝ size^0.25 → variable-width outline (`perfect-freehand`, MIT). A
  `Hand` (direction, start clock position, tilt, tempo, pressure profile) is derived from the class's voice id; each
  mark's seed comes from its id, so it redraws identically on resize and replay. Reduced motion draws marks at once.
- **Handwriting** (`src/hand/write.ts` and `src/hand/`): words are never typed. A label's words and every word on
  the scratch board are written letter by letter, left to right, by the class's hand (its own slant), with each
  piece of writing's size, baseline and spacing varying from its seed, walked by the same pen (`penPlan`). Every
  character is pen-written: ASCII as neat English print (Hershey Simplex set closer and narrower, a few letters and
  signs redrawn, a round-tipped pen of even width, written a little larger than the page's text), Greek and Cyrillic
  in the same style, a tutor's symbols and accented letters drawn by hand, anything else traced from the page's font
  in the browser. Only a character none
  of these can draw (no page to trace from) is set as text and wiped in, left to right, in its place.
- **Scratch board ink** (`src/board-ink.ts`, `src/scratch-ink.ts`): the scratch board is the board figure drawn by
  the class's hand (an opt-in `ink` on `boardSvg`; the scripted class's boards are unchanged). What a change adds or
  alters is drawn in, element by element in the order written; what was there stays still.
- **Guard**: while a check is open, marks on the exhibit holding its answer are refused.
- A tuning page (`/hand-lab.html`, dev only) shows sample marks for the by-eye pass.

### Speech recognition

Built. `scripts/lib/eleven-listen.mjs` holds one realtime socket (`scribe_v2_realtime`) per class behind the
bridge's `/api/listen/*` routes (`scripts/listen-route.mjs`). The browser (`src/live-listen.ts`) sends 16 kHz PCM
pieces only while its detector hears speech (the pre-roll first) and commits at the end of the utterance. Partial
text is shown as a quiet line and the final replaces the batch result. The end-of-speech wait is 700 ms only when the
partial text has been unchanged for 400 ms and ends in sentence punctuation; otherwise it is 1200 ms. Mute, pause, a
hidden page, closing the class and finishing release the microphone and close the socket. Closing the tab closes the
listening session; the relay also drops a listening session 15 s after its events reader goes away; after 120 s in a
silence pause the listening socket is closed (the microphone stays on) and speech reopens it; an open listening
stream does not hold off a relay restart. The batch `/api/voice/transcribe` route is the fallback,
taken silently when the open is refused, an utterance gets an error, or no final arrives within 4 s. A
`voice-listen` usage row holds audio seconds, utterances and padding, never text.

### Lectures (added 2026-12-09)

A topic is taught as classes of about 30 minutes, written one at a time when the learner reaches them
(`src/live-series.ts`; `docs/CLASSROOM.md`, "A topic taught in several classes"). Class 1 keeps the topic's key;
class n is the row `<topic key>#L<n>` (n up to 20). The next class's plan request carries `series`: the earlier
classes' outlines, what the previous plan left, and a bounded digest of how the last class went (checks with the
learner's answers, questions, confusions, drawing requests, points not reached, minutes). The questions come after
the last class; a failure after it adds a re-teach class. The tutor's brief says which class it is and whether more
follow.

### Records and replay

IndexedDB `study-classroom` goes to version 7 with a `sessions` store (additive): `{key, topic, plan, createdAt,
finishedAt?, voiceId, hand, covered[], checks{}, log[]}` where `log` entries are `{t, role, text, tags[]}` with tags
as data (shows, marks, board changes) at character offsets. Replay walks the log with the same player and overlay.
Stored decks are untouched and still open in the scripted player. Classes remain outside the learner's save.

After each class, `topic-intake`'s `classResult` receives covered points, points not reached, check verdicts, up to
three point-linked targeted practice prompts with the learner's response and the tutor's next feedback, up to six
point-linked unscored exchanges, recent unscored dialogue and the learner's questions. For a topic in several
classes it also receives the class number and whether it was the last; the path planner is asked to replan after the
profile update of the topic's last class lands.

Slides made during the class (added 2026-12-09): the tutor can ask for a new slide with `<slide>` whenever it judges
one helps, with no limit on how many (the learner's decision, 2026-12-09; it was three a class at first); the relay's
`class-exhibit` writes one from the class's own context, the browser draws its figure or finds its photo, and the
learner watches a progress card that turns into the slide in place. A slide asked for while another is being made
waits its turn (they are made one after another, each with its own card); one asked for while a check is open is made
but goes up only after the verdict. There is no fixed time limit: a slide is given up only after 120 s with
nothing from the relay (which resends the progress text every 15 s while its process is still writing), on a real
error, or when the learner stops it. Made slides
are kept in the row as `made[]`, their steps as note entries in the log, and they replay and resume like the planned
ones. See "Slides made during the class" in CLASSROOM.md.

## Stages

1. **Warm session and streamed speech. Built 2026-12-09.** `scripts/lib/warm-session.mjs`,
   `scripts/lib/reply-stream.mjs`, `scripts/live-route.mjs`, `src/live-client.ts`, `src/live-player.ts`; unit tests
   with a stand-in CLI and voice, plus `tests/live-sim.test.ts` on a virtual clock. Not yet run against the real
   Claude CLI.
2. **Plan and live loop. Built 2026-12-09.** Described in [CLASSROOM.md](CLASSROOM.md): the `class-plan` operation
   and `scripts/lib/class-plan-schema.mjs`, the figure pass reused for a plan's exhibits, `scripts/lib/live-tutor.mjs`
   (instructions, turn notes, tag rules), `src/live-prepare.ts`, `src/live-class.ts` (silence ladder, carry-on,
   checks, covered bookkeeping, recovery, replay), `src/live-view.ts`, the `sessions` store, the class entry switched
   to the live class, the bug report's live section and the intake hand-off. Unit tests with stand-ins
   (`tests/live-class.test.ts`, `live-wiring`, `live-prepare`, `live-view`, `live-tutor`, `class-plan-*`) and a
   Playwright spec with the relay mocked (`tests/browser/live-class.spec.ts`). Not yet run against the real Claude
   CLI or ElevenLabs.
3. **Drawing. Built 2026-12-09.** Described in [CLASSROOM.md](CLASSROOM.md) ("Drawing on the slides"):
   `src/live-parts.ts` (part registry), `src/live-marks.ts` (marks as data and as strokes), `src/live-overlay.ts`
   (the drawing layer), `src/hand/` (geometry and hand model), the mark and board rules in
   `scripts/lib/live-tutor.mjs`, the scratch board, marks in the record and the recording, and `/hand-lab.html`.
   Unit tests (`tests/live-parts`, `live-marks`, `live-overlay`, `live-drawing-tags`, the drawing tests in
   `live-class`) and a Playwright spec with the relay mocked (`tests/browser/live-marks.spec.ts`). No real tutor
   has drawn yet.
4. **Recognition and opener. Built 2026-12-09.** `scripts/lib/eleven-listen.mjs`, `scripts/listen-route.mjs`,
   `src/live-listen.ts` (gated streaming from the browser, the shortened end-of-speech wait in
   `src/classroom-listen.ts`, mute, batch fallback); the interrupt, the flush at the end of a reply's text,
   `spoken` on open and `LIVE_REPLACED` in `scripts/lib/warm-session.mjs` and `scripts/live-route.mjs`; the opener
   section of `scripts/lib/live-tutor.mjs` and its wiring in `src/live-class.ts`. Unit tests with stand-ins, and the
   listen routes against a simulated page (`tests/listen-sim.test.ts`).
5. **Close-out.** Done for stages 1 and 2 on 2026-12-09: `CLASSROOM.md`, `AI_TASKS.md`, `ARCHITECTURE.md`,
   `RUN_LOGGING.md`, `LEARNING_PATH.md`, `AI_MODEL_SELECTION.md` (new calls as placeholders, first tests listed as
   owed) and the mocked Playwright spec. Owed: the triage record for the changed call files (`npm run ai:triage --
record`), and the same close-out after stages 3 and 4.

## What remains

- **Drawing (stage 3) is built; what it still needs:**
  - A by-eye tuning pass on `/hand-lab.html`. The numbers in `HAND` (`src/hand/hand.ts`), `GEOMETRY`
    (`src/hand/geometry.ts`) and the `GUESS` constants in `src/live-marks.ts` are first guesses. The lab already
    shows one thing to fix: a loop round a sentence that wraps over several lines is one very large ellipse. (A
    label is now written in empty space clear of the page's text, near its target first and anywhere on the stage
    after that, joined by a line that passes only between words and never runs alongside print; it is written over
    the text, beside its target, only when no empty room can be reached that way. Words a later mark crowds are
    wiped out and written again. `docs/CLASSROOM.md` has the order.) The marks were looked at on
    2026-12-09 and left as they are.
  - The handwriting (`HAND.write`) had its by-eye pass on 2026-12-09, for English (the tutor always writes in
    English): the learner found it hard to read, and its letter size, pen, spacing, wobble and worst letterforms
    were fixed (`docs/CLASSROOM.md`, Handwriting). The scratch board's ink (`BOARD_INK` in `src/board-ink.ts`)
    beyond its words has not had its pass: how long a board change takes to draw (a box, an ellipse, a connector
    and a title take about 10 s) is a first guess. The lab shows both.
  - A real tutor has never written a `<mark>` or a `<board>`: how often it draws, whether it quotes exactly, and
    whether the longer brief (the drawing section and the board format) changes its teaching are unmeasured. The
    brief's size grew, so the `live-tutor` first test owed in AI_MODEL_SELECTION.md now covers drawing as well.
  - A highlight is drawn translucent over the words, not blended behind them.
  - Not drawn in, on purpose: the prepared slides, their figures and photos (shown when the tutor shows them).
- **Not done after stage 4:**
  - No real class with a real microphone and voice has run. Echo and noise behaviour, and utterances over about
    36 s (the service commits on its own after about 36 s of audio), are unverified.
  - The end-of-speech rule (700 ms only when the partial text has been unchanged 400 ms and ends in sentence punctuation, else 1200 ms) and the 4 s wait
    for a final are guesses, not tuned.
  - First tests of `class-plan`, `live-tutor` and `live-opener` are owed (`AI_MODEL_SELECTION.md`).
  - Not built, on purpose: a hint for speech heard while muted (Mute releases the microphone), and telling the tutor
    or the opener its voice's gender. The class passes no voice to the tutor's brief, so the tutor is told nothing
    about it, and the opener's brief can use a gender only, which the class does not have.

## What differs from the plan

- **Entry.** The class entry goes through the scripted classroom's own pre-class steps (stored deck, the topic's
  note, the failed-since rule) and hands over at the moment a class would be written (`ClassroomHost.newClass`),
  instead of a separate live entry. So "Regenerate class" on a stored deck also writes a live class.
- **A finished class** opens straight into its recording, with "Regenerate class" in the top bar; there is no
  chooser screen.
- **The record** is `{v, key, topic, title, state, requestId, error?, plan?, createdAt, startedAt?, finishedAt?,
voiceId?, voiceName?, hand?, covered, checks, shown, log, replaces?}`: `plan` is there once the class is ready,
  `error` is why preparing failed, `startedAt` is when the tutor first spoke, and `replaces` is only on a class being
  prepared (the class it will replace). It also keeps what is on screen (`shown`); `hand` is `{seed}`, the text the
  class's drawing hand is made from. Log entries are `{t, role, text, typed?, cut?, opener?, tags?}`: `role` is
  `tutor`, `learner` or `note` (bookkeeping the app wrote down, such as a pause or a reconnect, never spoken), `typed`
  marks a typed learner line, `cut` is how many characters of an interrupted tutor line were heard, and `opener`
  marks the opener's spoken acknowledgement. A tag is `{name, attrs, at, body?}`.
- **Cancel** works from the first moment of preparing.
- **The live finished screen's "Work on first"** lists wrong checks first, then points not covered, then
  partly-right checks, at most 4; unlike the scripted class it has no headline, tally or "Questions you asked".
- **Drawing.** Marks reach the screen as state: the controller keeps the marks that are up and the view's layer
  draws what is new, so a re-render or a resize redraws from the same data. The page is asked whether a mark's
  target exists before the mark is recorded (`LiveView.checkMark`); a target that is not there drops the mark and
  the tutor is told once. Quoted words are ranked (spaces aligned, whole words, never across cells), capitals
  matter only when no exact match exists, and a quote with two or more equally good places is dropped and the
  tutor told. A whole exhibit can be marked (`on="x2"`). While a check is open every mark and scratch-board change
  is refused until the verdict, clears excepted. The scratch board is an exhibit with the id `scratch`, put last on the stage; its
  elements are parts (`scratch.<id>`) and `<hide id="scratch"/>` takes it down. At most 12 marks stay up (the oldest
  go). For an ordinary exhibit the tutor is told at most 60 parts, then how the rest are named. A
  step-through exhibit is listed shorter: its code lines as a line range, its steps as a step range, and its cells as
  one pattern given once (`x4.f3c1` is cell 1 of step 3), and the listing says blank code lines have no part. Every
  note says how many marks are up.
- **Every note** carries the time left, the points not yet covered and what is on screen, not only the elapsed
  time; the first note is `[carry on]`.
- **Carry-on is asked for early**, from the tag as the reply arrives (once fewer than 2 sentences wait), not when
  the voice reaches it. Every other tag acts only when spoken; the early note reports the books as the unspoken
  rest of the reply will leave them.
- **A dropped sentence** (code written as symbols) keeps its `wait`, `continue` or `end-class` and its `verdict`;
  its other tags are dropped with it and named to the tutor.
- **Checks.** `<verdict … value="skipped"/>` closes a check the tutor leaves; a check is asked and judged once; a
  verdict needs an answer; a later point's exhibit is not shown while a check is open. A check answer reaches the
  tutor as a `Learner (answer to check c2 …)` line, not as `[check c2 answer: …]`. Notes also carry
  `[open check: c2]` and the checks not yet asked.
- **Stored decks.** Once a topic has a live class with a plan, the app opens that; the deck stays stored but is
  reached only by cancelling a class that was to replace it. Until a real class has run, a live class that cannot
  be prepared or joined offers "Use the slide class instead".
- **Resuming** a class after the page went away costs one handshake: `/api/live/open` takes `spoken`, the
  transcript of what was said.
- **"Replaced" is told by the relay.** A call that names a session a newer class closed is answered
  `LIVE_REPLACED` (the relay remembers such ids for 30 minutes) and the class goes straight to "opened in another
  window"; `LIVE_NO_SESSION` still reconnects from the transcript.
- **Listen routes** are `/api/listen/*` (open, events, audio, commit, beat, close), not `/api/voice/listen`.
- **The opener says one of eight fixed phrases or nothing.** The phrases are "Hmm, let me think.", "Mm, one
  moment.", "Let me think about that.", "One moment.", "Hmm.", "Let me see.", "Give me a second." and "Mm, let me
  think about that."; anything else is dropped.
- **Keep-alive silence.** The bridge sends 0.1 s of silence every 10 s while the microphone is on and the learner
  is quiet; a commit with under 0.3 s of audio is padded.
- **The opener hand-off.** The page asks the opener at the same moment as the tutor and speaks its sentence only
  if `isNeutralOpener` accepts it, it arrived within 1200 ms, the tutor's first sentence has not arrived and the
  learner is not speaking; otherwise it is dropped with a logged reason. A busy opener is retried once after 150 ms
  inside the 1200 ms window; an unreachable relay on one opener heartbeat does not turn the opener off. The next note
  to the tutor carries `[Before your last reply the learner heard a short acknowledgement in your voice: '…'.]`, with
  only the part actually heard; opener words are never included in the heard or unheard text of an interruption note.
- **Speech start stops the tutor at once**, before it is known to be words; noise then costs a turn: the tutor is told in the noise form, with `[carry on]`. Muting or hiding the page while the learner is mid-word uses the plain interruption form, not the noise form.
- **Numbers chosen while building:** "Stop" waits 45 s; a forced wait is 20 s after 12 carry-ons or 3 replies with
  no ending; 3 unanswered waits pause the class; a heartbeat every 25 s; a 25 s stall rule on the page beside the
  relay's 20 s silent-turn rule; a replayed learner line is held 900 ms.
- **Replay** moves line by line (a seek lands on a line, not inside a sentence) and its length is the last line's
  time.
- **After class** the profile update and the route plan run once the finished record is saved, not in the same
  tick, so the planner reads the finished class.
- **Handwriting.** The plan had a label set as text in the app's font. It is handwritten instead (Hershey Simplex
  printed as neat English print, `src/hand/write.ts` and `src/hand/print.ts`), and so is every word on the scratch board, which the plan had drawn by the plain board figure;
  the board is drawn by the class's hand and drawn in as the tutor draws it. A label's size comes from its
  handwriting, not from the page measuring set text.
- **Bridge file names.** The session code is `scripts/lib/warm-session.mjs` and the routes `scripts/live-route.mjs`;
  there is no `live-session.mjs`.

## First real runs

These are observations from single runs, not tests.

- **Recognition** (real ElevenLabs realtime service): the model and plan were accepted; a session started in about
  115-200 ms; the first partial came about 2.0-2.2 s after speech start on a fresh socket and about 0.9 s on a
  used one; commit to final took 54-83 ms; 19.5 s of audio was sent in the check.
- **Interrupt** (real Claude CLI): from an abort to the next first sentence took 0.8-0.9 s with the interrupt,
  against 5.7 s when the reply was drained. The CLI's result line arrives 1.3-4.0 s after a reply's text is
  complete.
- **Opener** (real Claude CLI, Sonnet low, 24 learner lines, run by the bridge's check and not yet in a class):
  20 of 20 reactions accepted by the stricter guard in the re-check, time to first sentence median 624 ms and max
  706 ms, cost $0.0220. One run per version, replies read by the engineer.
- **First real class** (2026-12-09, voice off, one objective of one topic, learner played by an engineer):
  `class-plan` on Opus high was valid on the first try, 215 s, $0.78, first progress line after 143 s.
  `live-tutor` on Opus medium: READY in 4.1 s, 28 turns, median 1.06 s and max 2.08 s to the first sentence, no
  dropped tags, about $0.42 for the class. One brief fix came out of it (a hint on an open check).

## What needs the owner

- **A live run with a real microphone and voice.** Unit tests use stand-ins; the real runs above had no voice and
  no learner microphone. Echo, noise, utterances over about 36 s and the 700/1200 ms and 4 s rules need it.
- **First tests** of `class-plan`, `live-tutor` and `live-opener` at their placeholder settings (small validity and
  serious-fault reads, per the model-selection policy).
- **The by-eye tuning pass** for the hand.

## Risks

- **Wrong teaching at speed.** Mitigated by the plan carrying verified facts and by Opus grading; measured in the
  first test.
- **Dead air.** A turn with no output for 20 s fails its session, which is restarted and the note resent once; the silence ladder always ends in the
  tutor speaking or the class pausing visibly.
- **Voice turn-taking.** Typed and detector-gated speech first; talking over the tutor uses the existing echo guard.
  If that proves unreliable in the browser, a native helper is the fallback, not a desktop conversion.
- **Cost.** One class measured (see "First real runs"); each turn's usage row makes the per-class cost visible.
