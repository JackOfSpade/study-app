# The class and telling the tutor what you know

A class teaches one roadmap topic. Since 2026-12-09 it is a **live class**: a tutor teaches in real time from a lesson
plan prepared for this learner. Only the plan and its visuals are made ahead; every spoken sentence is written by the
tutor during the class, one stretch at a time, and spoken as it arrives. The learner can type or speak at any moment,
and the tutor answers as part of the same conversation. Before a class, the learner tells the tutor in their own
words what they already know about the topic. The class is tailored to that, and topics they do not know are taught
before their scheduled question instead of after it.

The class that came before it, a narrated slide deck written in one call, is still in the app: decks already stored
are the learner's record and open in that player, and a relay that cannot write a lesson plan still writes a deck. It
is described under "The earlier scripted class" below.

The build plan, with what is still to do, is [LIVE_TUTOR_PLAN.md](LIVE_TUTOR_PLAN.md). Stages 1-4 are built (the live
loop, drawing on the exhibits, streaming speech recognition and the opener). One class has been run for real with the
voice off; none has run with a real microphone and voice. See "What has and has not been run".

Much of the voice and timing behaviour is adopted from Interview Helper's practice call
(`interview-helper/docs/interview-practice-call.md`): control tags take effect when playback reaches their place, an
interrupted voice stops at the word being said, and the tutor is told what was heard and what was not.

## Why

Diagnosing every objective before any teaching meant 100+ cold probes. A probe on a topic the learner already knows
confirms what they could have said in seconds. A probe on a topic they have never learned is a struggle that teaches
nothing until the repair phase. Free-text self-assessment plus teaching first turns the scheduled question into the check that
follows teaching. The pinned roadmap still requires every scheduled visit, and nothing here bypasses a tier gate or
changes the ledger: see "What it never does".

## Telling the tutor what you know

Self-assessment is free text, as with a real tutor, instead of a four-level rating (changed 2026-12-02).

- **The note.** For each topic the learner writes in their own words what they already know and what they don't,
  for example "I know what a binary tree is but I don't know how to sort it." They write it in the topic's panel on
  the skill map, in the topic question dialog (the current tier's topics), or as the first step of a class that has
  no note yet. `src/topic-questions.ts` supplies one concise, objective-oriented question; the UI has no explanatory
  paragraph or answer-choice buttons. The learner can answer briefly, name what feels unclear, or say they are new
  to it. "Add more" appends to the note.
- **The tutor reads it.** Each save runs `topic-intake`, which turns the note into a profile:
  - a `summary` shown back to the learner;
  - a `level` from 0 to 3;
  - what they `knows`, their `gaps` and any `misconceptions`;
  - what they have `demonstrated` in class, kept separate from self-report and never treated as proof of mastery;
  - a `focus`: how to teach this learner.

  If the first note is too vague to plan from, the tutor may ask one short `followUp` question. After the learner
  answers or skips, the tutor makes a conservative profile and teaching begins; the intake never turns into a
  question chain.

- **The class is tailored to it.** `class-plan` receives the learner's own words (`learnerWords`) and the profile
  (`learnerProfile`): the plan bridges from what the learner already knows instead of re-teaching it, spends its
  points on the gaps, lists each misconception with the point that confronts it, and aims its checks at the gaps.
  During the live class, the tutor reassesses after each learner turn and adapts the remaining depth, order where
  prerequisites allow, examples and explanations to the evidence it receives. It chooses a fresh example or analogy
  for the specific obstacle, and asks for a visual slide when a comparison, layout or trace would help. It checks the
  learner's next response and changes approach if the same difficulty remains. A specific point demonstrated in
  prior class evidence may be omitted from this learner's plan when no newer evidence shows a gap; evidence is not
  generalized to related objectives. During class it may also skip a point the learner explains clearly, recording
  it as demonstrated and its check as skipped, never as a correct answer. When uncertainty remains, it can use one
  small, targeted practice prompt, then adapt to the response. A vague claim does not count as a demonstration,
  and practice is not added just to test a learner who has already shown the skill. (A scripted deck's `classroom`
  and `classroom-turn` requests carry the same profile information.)
- **The profile learns from the class.** When a class finishes, `topic-intake` runs again with the class result:
  each check's prompt, linked point, learner answer and verdict; point-level classroom observations; the learner's
  questions; up to six recent, unscored live-class exchanges; up to six point-linked observations; and up to three
  point-linked practice prompts with the learner's response and the tutor's next feedback. These sources stay distinct from the learner's own `knows`
  claims and from one another; informal
  dialogue can reveal confusion or a practice outcome, but a tutor's approval alone is never treated as proof. The
  session log and checks persist in the classroom database. The updated profile shapes the next class ("Regenerate
  class") and the teacher's answers.
- **What Start next does (docs/LEARNING_PATH.md §2).** With no note on the next topic, Start next first opens the
  topic's own question dialog (heading from `src/topic-questions.ts`), and
  carries on once the note is read. Then it opens the class
  directly, or goes straight to the question when the tutor read the note as interview-ready (level 3, a test-out),
  for a review, or when the topic's class was finished after its latest failed attempt. A failed attempt after the
  class brings a new class back. A milestone problem never asks for a note and starts as a test. Without the
  classroom capability the question starts directly. The "Learn it first" card is gone. A finished live class counts exactly as a
  finished scripted one; when a topic has both, the one finished last decides (`latestClass` in
  `src/learning-flow.ts`).
- **Legacy ratings.** Ratings saved by the earlier four-button control are still read: they are shown on the topic
  as "Earlier you rated this", used for triage when there is no profile, and sent as `rating` only when there is no
  profile.
- **Storage and isolation.** Notes, profiles and class results live only in the classroom database (`notes`, beside
  `decks`, `sessions` and `ratings`). They are never part of the learner's save, never evidence, and never sent into
  `generate`, `assess` or `tutor`. A self-report is something to teach from, never proof of mastery.

## The live class

Files: `src/live-class.ts` (the controller), `src/live-prepare.ts` (preparing), `src/live-view.ts` (the screen),
`src/live-player.ts` and `src/live-audio.ts` (the speech queue and its sound), `src/live-client.ts` (the relay
client), `src/live-types.ts` (the stored record), `src/live-parts.ts`, `src/live-marks.ts`, `src/live-overlay.ts` and
`src/hand/` (drawing on the slides), `src/live-listen.ts` (streaming recognition); on the relay `scripts/live-route.mjs`, `scripts/listen-route.mjs`, `scripts/lib/eleven-listen.mjs`,
`scripts/lib/warm-session.mjs`, `scripts/lib/reply-stream.mjs`, `scripts/lib/live-tutor.mjs` (the tutor's
instructions, turn notes and tag rules) and `scripts/lib/class-plan-schema.mjs` (the plan). The code never writes a
teaching sentence: it keeps the books (what was heard, what is on screen, which points are covered) and the tutor
writes every spoken word. The one exception is a small set of fixed lines said while the learner has to wait (see
"Waiting lines").

### When a class is a live class

The live class is offered when Claude is connected through the CLI and the relay lists the `class-plan` operation
(`liveClassOffered` in `src/main.ts`); a relay started before the live class existed does not list it.
`openClass` decides in this order:

1. The topic has a stored live class with a plan. A finished one always opens, as its recording (no relay needed):
   when the failed-since rule asks for a new class and none can be written right now (`canPrepare`), a class the
   learner opened still plays its recording, and the path's re-teach goes to the scripted classroom instead. A
   ready or half-prepared one opens when the live class is offered, and goes on from where it was. From then on the
   topic opens its live class: a deck stored earlier for the same topic stays in the database but is no longer
   opened from the app.
2. Otherwise the scripted classroom opens as before: a stored deck opens in its player, a topic with no note asks
   for one first, and the failed-since rule is applied. At the moment it would write a class, it asks the host
   (`ClassroomHost.newClass`), and when the live class is offered the live class takes over and writes a lesson plan
   instead. "Regenerate class" in the scripted player goes the same way, so it also produces a live class, told the
   old deck's title and slide titles; Cancel on that preparation reopens the deck as it is.

**The slide class stays reachable.** No class has yet been run with a real microphone and voice. A live class
that cannot be prepared, or whose tutor cannot join, shows "Use the slide class instead" beside Retry
(`LiveClassHost.slideClass`); choosing it opens the scripted classroom for the topic and keeps that topic on slides
until the page is reloaded (`slidesOnly` in `src/main.ts`). A class that had already begun is never swapped.

Starting is one click: nothing asks the learner to review or approve the plan.

### A topic taught in several classes

Each class is planned as about 30 minutes of material at a talking pace with its checks, like a college lecture; it
runs longer when the learner asks a lot, and answering questions is never counted against it. A topic that needs
more is taught in several classes (lectures in the code, `src/live-series.ts`; the learner sees "class 2"). They
are written one at a time, never ahead: the plan of a class says whether it is the topic's last (`lastPart`) and,
when it is not, what is left to teach (`later`, 1-8 short items). A topic that fits in one class is not split, and
the last class is as short as what is left, never padded. A topic can have at most 20 classes; the twentieth is
always the last.

When what is left is less than a lecture by the app's count, the app says how short the class should be: the request
carries `size: {minutes, finish}` (`lectureSize` in `src/live-series.ts`), counted from the topic's objectives for a
first class (4 minutes to open and close plus 10 an objective, 12 at depth 3), from `series.left` plus what the last
class brings back (points not reached, wrong or partly right checks, questions, confusions) for a later one, and from
the stuck and improving points for a re-teach. A count of 22 minutes or less is sent with `finish: true`: what is left
is clearly less than a lecture, so the plan must finish the topic and stay within `size.minutes` plus 4. A count of 23
to 29 minutes (two objectives, for example) is rough, so it is sent with `finish: false` as a cap on padding only: a
plan that finishes the topic must stay within `size.minutes` plus 4, never padded to 30, but the planner may still
split the topic when it truly needs more than one class, and that first class is then a normal lecture. A count of 30
or more is not sent, and the 30-minute rule sizes the class. The relay asks for one correction when a plan breaks its
band (`lintLectureSize`), and never refuses the class over it on the last attempt.

- **Where they are kept.** Class 1 is the topic's row in the `sessions` store, under the topic's key as before, so
  every class stored before lectures existed is class 1 and, having no `lastPart`, the topic's last. Class n (2 to 20) is the row `<topic key>#L<n>`; its photos are stored under that row's key, so preparing one class never
  touches another's. The topic's notes, methods, detours, profile, attempt record and ratings stay on the topic's
  own key. No database upgrade was needed (`loadLectures` reads the topic's rows).
- **Which class opens.** `open` reads the topic's classes and opens the newest: a class being prepared, ready or
  half-taught goes on as before; a finished class that is not the last leads to the next one, written then; the
  finished last class plays its recording. A failure after the last class means one more class, written as a
  re-teach from the attempt record and the earlier classes, which stay as recordings: a finished class is never
  written over. A class written after a failed test is stored with `reteach: true` (an optional field of the row),
  so a reload, a Regenerate or a retry still gives the tutor the re-teach brief. "Regenerate class" and Cancel act
  only on the class that is open. If the classes (or the topic's slide class) cannot be read, the screen says so
  with Try again and nothing is written; the scripted classroom follows the same rule (`CLASS_UNREAD`).
- **What the next class is written from.** Its `class-plan` request carries `series` (just before `curriculum`):
  the class number; the earlier classes (at most 6, class 1 always kept), each with its title, summary, the points
  it taught and those it did not reach; the previous plan's `later` list; and a digest of the last class: how it
  ended, minutes planned and taken, its checks with the verdict and the learner's answer (wrong and partly right
  first), the learner's questions, what they said when they cut the tutor off or asked to slow down or go again,
  and what they asked to have drawn. The digest is at most about 6 KB. The writer continues from what is left,
  recalls briefly what the learner got wrong, found confusing or did not reach, opens by linking back, and tailors
  the class to the learner's questions and answers. The last class's digest outranks the learner's profile and
  note, which may predate it (a profile update that failed, ran past the wait or was cut off by a reload): a
  misconception, gap or focus there that a check answered right in the last class covers is settled, and is not
  taught again. The learner's words go only into this request.
- **The tutor is told where the class stands** ("This is class 2 of this topic; earlier classes covered …", whether
  more follow, and for a re-teach that it teaches the stuck points again in full). A class that is not the last
  ends by saying what the next class takes up, without summing up the whole topic.
- **Gating.** The finished screen of a class that is not the last offers "Continue to class N", not the question;
  the topic's assessed questions come only after its last class. Start next opens the due class ("Next: <topic> ·
  class N" on the home screen), even for a learner whose route would test first. The learner profile is refreshed
  after every class; the next class, whether from "Continue to class N" or by opening the topic again, waits up to
  20 s for that refresh (`LIVE_PROFILE_WAIT_MS`), the tutor asking the learner to wait, so it is written from the
  updated profile. The route is re-planned only after the last class.

### Preparing

One `class-plan` request (Opus high, then the fact check below) writes the plan. The request is the scripted class's own (`classroomPayload`)
without its narration policy: the topic and its objectives, the learner's note and profile, the learning style, the
attempt record, the methods already tried, the path topics, and, when a class is being replaced, `previousClass`
(`{title, outline}`). The reply is `{requestId, text, plan}`:

```text
plan: { v: 1, title, summary, minutes (3-35), part?, lastPart?, later?, methods, detours?,
        points:   [ { id, goal, facts, example?, misconceptions?, exhibits: [exhibit id], check?: check id } ],  3-12
        exhibits: [ { id, title?, block } ],                                                                  1-16
        checks:   [ { id, kind: "short", prompt, answer } | { id, kind: "choice", prompt, options, correctId, answer } ] }
```

A point holds what must be true (its `facts`, a worked `example`), never words to say. An exhibit's `block` is a
lesson block (`prose`, `callout`, `code`, `table`, `steps`, `board`, `svg`, `photo`), validated by the same block
rules as a slide's. The whole plan is at most 48,000 bytes (`CLASS_PLAN_LIMITS`). The relay holds the reply to the
strict rules and asks for one correction; the app reads the accepted plan again itself (`acceptPlan`).

**Fact check.** The tutor states the plan's facts as settled and judges answers by its keys, which no schema or
lint can prove true. So an accepted plan is read once more, in the same request, by a second call that looks only
for false statements and wrong or too narrow keys (`scripts/lib/class-plan-check.mjs`, Opus medium). It may only
replace whole points, exhibits and checks under their own ids; each replacement must pass the plan's validator or
it is left out. A check that fails, times out or replies badly leaves the writer's plan as it was, so it never
costs the class; Cancel stops it. It runs before the figure pass, so figures are drawn from the corrected plan, and
the tutor's waiting line covers it. It lowers the number of false claims and does not remove them all
([AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md)).

`text` is written before the plan: one short line per point, in teaching order. The live class does not show it.
The plan author thinks for minutes. A live class has **no loading screen, with one exception: Regenerate class**.
Every other preparation (the first class, the next class of a series, an automatic re-teach after a failure, an
automatic reload of those) shows the class screen, where the tutor says one line asking the learner to wait (see
"Waiting lines"); then nothing happens until the class is ready, when teaching starts by itself. The only controls are
a quiet Cancel, the voice button and Close. The class's voice is drawn first, so the waiting line is said in it, while
the plan is written; then the figure pass runs (below).

**Regenerating** a class (the "Regenerate class" button of a live class, its Retry after a failure, a half-done
regeneration picked up again after a reload, and "Regenerate class" on a stored slide class, which reaches
`LiveClass.open` with `fresh` and `regenerate`) shows the loading screen instead: the "Preparing your class…" heading,
the planning note, a moving bar, the lines `onProgress` and `onStep` of `src/live-prepare.ts` stream, the elapsed
clock and Cancel, with a line saying the current class is kept when there is one to go back to. The relay adds\n"Checking the facts" after the outline when the plan's check begins. No waiting line is picked, said or announced, there is no check-in, and the tutor is told nothing was
heard (`waited` stays empty). The class voice is still drawn (`drawVoice`) while the plan is written. Cancel goes back
to the class being replaced, as above. Once the plan is ready the normal connecting and class flow follows.
The button's preparation is marked `regenerate: true` in its row until the class is ready, so a reload tells it from
an automatic rewrite, which carries no mark and is picked up with a waiting line.

The record is saved at each step (`state: "preparing"`, then with its plan, then `"ready"`). A reload while the plan
is being written asks for the plan again under a new request (the relay stops a `class-plan` call the moment its
caller leaves); a reload after the plan was accepted runs only the figure pass again.

One class is prepared at a time: "Regenerate class" is disabled while one is being written, a preparation that is
asked for while another is stopping waits until that one has put the store back, and every write after a run's
first is made only while the stored row is still that run's own (a run another has taken over stops as cancelled).

A class that is being replaced rides inside the row of its replacement (`replaces`) until the new class is ready.
Readers (`loadLiveClass`, `listLiveClasses`) still see the class being replaced, so the path and the route planner
never lose a finished class. If the page goes away mid-preparation, the next open of the topic puts the old class
back when no plan had arrived, and otherwise finishes the figure pass.

**Cancel** works from the first moment of preparing; it stops the tutor's line, the plan call and the figure pass at once and lets go of any photos already
stored. When the class was replacing a live class, that class is put back and opens again; when it was replacing a
stored deck, the deck reopens; with none to go back to, the class closes and nothing is left stored for the topic. Closing the class while it is prepared does the same. A
failure shows the reason and a Retry button; a failed first class leaves a `"failed"` record that the next open
prepares again.

### Waiting lines

`src/live-waiting.ts` holds the only sentences the app writes for the tutor to say. They are fixed (no AI call), name
no gender, and never mention loading, generating or AI.

- **Preparing** a class (the first, the next, an automatic re-teach, or an unfinished such preparation picked up
  again, including the short wait for the last class's profile update; **not** a regeneration, which has the loading
  screen and no line): one of a few in-character excuses that says it will
  take a few minutes. If the preparation runs past 5 minutes (`LIVE_CHECK_IN_MS`), one more line checks in; there is
  never a third. A learner who reloads mid-preparation hears a line again.
- **A session started again** during a class (restart or reconnect): "Sorry, give me a second, I lost my place in my
  notes." A paused class says nothing and stays paused.

A waiting line goes through the class's own speech queue, as a reply of its own. It is only spoken: nothing is drawn
on the stage (**the live class has no subtitles**). While it is being said during preparation the "Your tutor is
speaking" mark shows. When the voice is off or unavailable, so the line cannot be heard, it is shown as a tutor message
in the conversation panel instead (display only: never stored, logged or in the transcript), and the panel is open
during preparation for that case only, with no composer in use. A screen reader is told it either way. It is spoken in the class's
voice; when no voice could be drawn it runs on the silent clock, never in a default voice followed by another. It is
not teaching: it is not logged, sets no `startedAt`, is not in the conversation, does not count as heard or unheard
when the learner takes the floor, and never makes the class "teaching". A line still being said when the class is
ready is left to finish, and the tutor's first words queue behind it; meanwhile the "joining" and "thinking" lines
are not shown. The first note of a class that was just prepared tells the tutor what the learner heard (`waited`):
`[Before this class started you asked the learner to wait while you got ready, saying: '…'. …]`. Every note carries
it until the tutor has answered one, so a join that failed and was tried again, or a session started again before
the tutor spoke, is told too. Cancel, a failure and Close stop the line, even one whose clip is still on its way,
and its timer. The microphone is off while a class is prepared.

### The tutor's session

When the class is ready the page opens one warm Claude session on the relay (`POST /api/live/open`, role `tutor`,
Opus medium: a placeholder setting, see "Models"). Its instructions hold the plan as the tutor reads it
(`planForTutor`: points, facts, examples, misconceptions, checks with their answers, and each exhibit's content in
words), the topic, the learner's profile, note and learning style, and the planned length. The session answers
`READY`, and from then on each turn is one short **note** from the page and one streamed reply.

A note (`formatNote` in `scripts/lib/live-tutor.mjs`) carries only facts: the elapsed time and the time left, the
points not yet covered, what is on screen, the open check (`[open check: c2]`) and the checks not yet asked, the
named parts of an exhibit shown since the last note, any problem with the last reply, and what happened:
`Learner: '…'` or `Learner (typed): '…'`, `Learner (answer to check c2, typed): '…'` or
`Learner (answer to check c2): option 'b'`, `[You were interrupted after saying: '…'. Not heard: '…']`,
`[A noise cut you off after: '…'. Not heard: '…'. The learner said nothing; pick up where you stopped.]` (sent with
`[carry on]` when a sound that was not words cut the tutor off),
`[Before your last reply the learner heard a short acknowledgement in your voice: '…'.]` (after a spoken opener; only
the part actually heard), `[Your previous reply was not spoken]`, `[learner silent 20s]`, or `[carry on]`. Everything the learner said or
typed, an answer-box answer included, is on a `Learner` line, never inside brackets. The first note of a class is a
`[carry on]`.

A reply is plain spoken sentences with inline tags, no JSON:

| Tag                                                  | What the app does when the voice reaches it                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------- |
| `<show id="x1"/>`, `<hide id="x1"/>`                 | puts exhibit x1 on the stage, or takes it off                             |
| `<covered id="p3"/>`                                 | counts point p3 as taught                                                 |
| `<check id="c2"/>`                                   | opens check c2 beside the conversation; the tutor's next words ask it     |
| `<verdict check="c2" value="right\|partly\|wrong"/>` | records and shows the judgement of the learner's answer to the open check |
| `<verdict check="c2" value="skipped"/>`              | closes a check the tutor is leaving unanswered; nothing is judged         |
| `<wait s="20"/>`                                     | stops and waits for the learner (held to 5-300 s; 20 s when unreadable)   |
| `<continue/>`                                        | nothing to wait for: the app asks for the next stretch                    |
| `<end-class/>`                                       | the class is over once the farewell has been spoken                       |

The relay's stream parser (`reply-stream.mjs`) cuts the reply into whole sentences and attaches each tag to a
sentence: `covered`, `verdict`, `wait`, `continue` and `end-class` ride at the end of the sentence before them, the
others at the start of the sentence after them. **A tag acts only when its sentence is spoken up to that place**, so a
point is never counted, an exhibit never shown and a verdict never given for words the learner did not hear. The one
exception is `continue`: the next stretch is asked for as soon as the reply has arrived and fewer than 2 sentences
wait behind the one being said (`LIVE_PREFETCH_BELOW`), so the voice does not wait on the tutor between stretches.
That early note describes the class as the reply still being said will leave it (its unspoken shows, hides, covered
points and checks are read ahead into a copy of the books), so the tutor is not told its own tags did not happen.

What cannot be acted on is dropped and the tutor is told once, in the next note: a tag it does not have, an id the
plan does not have, a verdict for a check that is not open, and a `<mark>` or `<board>` that cannot be acted on (see "Drawing on the
slides"). A sentence that writes code as symbols (`spokenCodeSlips`, the scripted class's rule)
is not spoken and not asked for again; its `wait`, `continue` or `end-class` survives, and so does a `verdict` (it
judges the learner's answer, and the sentences after it may say the right answer); its other tags are dropped and
named in the note.

**Checks are kept honest in code** (`interpretTag`, `applyReading`): a check is asked once (`<check>` for one that
has a verdict or was left is dropped) and judged once (the first verdict stands); a right, partly or wrong verdict
is dropped until the learner has said or sent something since the check was opened; while a check is open, only
exhibits of the point that asks it and of earlier points can be shown; and an open check is closed as skipped, its
answer box removed, when the tutor writes `value="skipped"`, marks a later point covered, or ends the class.

### Speech and the conversation

`live-player.ts` keeps a queue of sentences. Each sentence is one `/api/voice/speak` request in the class's voice;
clips play back to back and the next is fetched while one plays. From the clip's character timings the player knows,
to the word, what has been heard. There are no subtitles: no caption on the stage and no captions button or key. The control
bar shows the time spent so far and no length: a live class has none. While the voice can be heard
(on, available and no clip failed) the conversation panel lists only the learner's typed lines ("You"; spoken words are never written on screen, though they stay in the record and go to the tutor); the tutor's words
are not written there. Only when the voice cannot be heard (turned off, unavailable, or a clip failed) does the panel
list the tutor's lines as they are spoken ("Your tutor"), as the only way to follow the class; switching the voice on
or off redraws the panel at once. This is display only: the stored transcript always holds both. The message box has
no visible label and no key hint; it keeps its accessible name "Message to your tutor". The slide class's panel follows the same rule for its
"Teacher" lines (heard unless muted, voice off or failed).

Without a voice (ElevenLabs unavailable, a clip that fails, or the learner turned the voice off) the same queue runs
on a silent clock of 440 ms a word, so tags, checks and the order of everything are unchanged and the class goes on
with the words in the conversation; a notice says "Voice off: what your tutor says is in the conversation." With no voice at all it shows for six seconds
(the disabled voice button is the lasting cue). When clips cannot be had or played mid-class it stays until one
sounds again, the voice button stays usable, and `live-voice-failed` is logged once per class with its code.

### The learner's turn

- **Typing.** The message box is open through the whole class. Sending while the tutor speaks stops the voice at
  the word, gives up the reply still being written, and sends a note with the message and exactly what was heard and
  not heard. The tutor decides whether to resume, reword or drop the thought; nothing returns "to a script". A
  message the class cannot take stays in the box.
- **Speaking.** With a voice available the microphone opens with the class (`src/classroom-mic.ts`, the scripted
  class's detector and its mute choice, `study:classroom-mic-muted`). Speech start stops the tutor at once; the
  utterance is recognised (see "Speech recognition") and sent as the learner's line. A
  sound that turns out not to be words (too short, or an empty transcription) after it cut the tutor off sends the
  noise form of the note (`[A noise cut you off after: '…'. Not heard: '…'. The learner said nothing; pick up where
you stopped.]`) together with `[carry on]`, which costs a turn and counts as a carry-on; muting or hiding the page
  while the learner is mid-word uses the plain interruption form, not the noise form; after 3 such sounds in a row (`LIVE_NOISE_MAX`) the
  class waits (a tutor wait that lasts until the learner speaks) instead. A recognition that has not come back after 65 s is
  given up as a noise. Mute (the button or M) releases the microphone entirely. The microphone is also
  released while the page is hidden. Speech heard while muted gets no hint: Mute releases the microphone, so nothing hears it.
- **Stop / let me ask (H).** Stops the tutor at the word and waits 45 s for the learner to say why; if nothing
  comes, the tutor is told it was interrupted and that the learner stayed silent.
- **Checks.** An open check shows the plan's wording of the question with its choices or an answer box. The answer
  goes to the tutor as a `Learner (answer to check c2 …)` line; the tutor judges it by the check's own grading lines
  in the plan (for a choice check, picking the correct option is right) and its `<verdict>` is shown as Right, Partly
  right or Not yet. What the learner says or types in the message box while a check is open is kept as their answer
  with the check's result. A check never answered, or left, is recorded as skipped in the class result.
- **Waiting for an answer.** A tutor `<wait s=N/>` with no slide (and the forced fallback waits) never runs out:
  the class stays in listening (or check) for as long as the learner needs, the tutor gets no `[learner silent]`
  note and the class does not pause itself. After N seconds only the class clock stops; speech, typing, a check
  answer or Resume sends the learner's words to the tutor and the clock runs again. The tutor's prompt forbids
  asking a question and answering it in the same reply.
- **Silence.** Only the "Stop / let me ask" wait (45 s) and a `<wait for=slide>` still run out: typing there starts
  the wait over (for at most 300 s more in all, `WAIT.max`), and after the Stop wait the tutor is told
  `[learner silent Ns]`. After 3 such waits in a row (`LIVE_SILENCES_MAX`) the class pauses itself ("Paused — say or
  type anything to continue") and stops spending; speech, a typed message or Resume brings it back.
- **No unbounded monologue.** After 12 carry-ons in a row with no word from the learner (`LIVE_CARRY_ON_MAX`), or 3
  replies in a row that end in neither a wait, a continue nor the end (`LIVE_NO_ENDING_MAX`), the class stops and
  waits 20 s instead of asking again.
- **Pause (Space).** Pauses the voice and the class clock and releases the microphone; only Resume or a typed
  message ends it. Space resumes from an empty message box too; with text in it, Space types a space.

Other controls: speaking speed (0.75, 1, 1.25, 1.5 or 2; `study:live-rate`), the voice on or off
(`study:live-voice-off`), "Regenerate class" in the top bar (writes a new plan, told the title and point goals of the
one it replaces, in a different voice), and Close. The top bar counts "N of M points".

"Restart lesson" in the top bar of a live class (beside Regenerate class) starts the same lesson again from the
beginning using the stored plan, voice and drawing hand, with no regeneration; the log, covered points, check
answers, slides made during the class and elapsed time are cleared.

### When something goes wrong

- **A silent or failed turn.** The relay gives up a turn that writes nothing for 20 s; the page also treats 25 s
  with nothing happening as a stall (`LIVE_STALL_MS`). The session is restarted once (`/api/live/restart`) with the
  transcript of what was actually said, and the same note is sent again. No turn is sent while the restart runs:
  what the learner says or types meanwhile is kept, and the newest of it is sent in place of the failed note when
  the session is back. A turn the relay refuses as busy (`LIVE_BUSY`) is sent again after 0.7 s, twice at most,
  before it counts as a failure. A second failure shows "Something went wrong" with Retry, which reconnects from
  the stored record.
- **The relay cannot be reached.** The class pauses with the relay's message; Resume sends the same note again.
- **A session closed by a newer class or window** (`LIVE_REPLACED`). The relay remembers for 30 minutes the ids of
  sessions a newer class closed and answers a call that names one with `LIVE_REPLACED`. The class goes straight to
  the screen that says it was opened in another window, and nothing reconnects or closes the newer class's session.
- **The session is gone on the relay** (`LIVE_NO_SESSION`). The relay answers this for a session it lost or never
  had (the bridge was started again, or the session sat idle past 90 s while the computer slept), and the page
  opens a new session from the transcript. Two guesses stay in the page for a relay that does not say
  `LIVE_REPLACED`: windows of the same browser tell each other when they open a class (a `BroadcastChannel`,
  `LiveClassHost.otherClasses`): if one did since this session opened, the screen says the class was closed because
  one was opened in another window, and nothing retries. Otherwise the page opens a new session from the transcript
  and sends the note again; losing that one too within two minutes, with the page talking to the relay all along,
  is taken as a class the page cannot see, and shown the same way.
- **The page goes away.** What was heard is saved and the session closed. Reopening the topic's class connects
  again in one handshake: `/api/live/open` carries the transcript of what was said (`spoken`), and the tutor reads
  it with its instructions. The session is then told the parts of what is on screen, the scratch board's elements
  and its named marks in its first note. The screen is rebuilt from the record (conversation, exhibits on screen, points covered,
  and the check that was open, read from the log with its answer box and what the learner had answered) and the
  first note is `[carry on]`.

### The record, the finished screen and the recording

A live class is one row of the `sessions` store in the `study-classroom` database (version 7, added beside the
earlier stores; every earlier row is kept): `{v, key, topic, title, state, requestId, error?, plan?, createdAt,
startedAt?, finishedAt?, voiceId?, voiceName?, hand?, covered, checks, elapsedMs?, shown, log, replaces?}`.
`elapsedMs` is the class time spent so far (the time between lines counts), saved with each checkpoint and carried on
when the class is picked up; a record without it goes by the time of its last log line. `error` is why
preparing failed, `plan` is there once the class is ready, `startedAt` is when the tutor first spoke, and `replaces`
is only on a class being prepared (the class it will replace). `hand` is `{seed}`, the text the class's drawing hand
is made from (see "Drawing on the slides"). `log` is the class as it happened: `{t, role, text, typed?, cut?, opener?,
tags?}`, with `t` in milliseconds of class time, `role` one of `tutor`, `learner` or `note` (bookkeeping the app
wrote down, such as a pause or a reconnect; never spoken or shown as teaching), `typed` for a typed learner line,
`cut` the number of characters heard of a line that was interrupted, `opener` for a tutor line that is the opener's
acknowledgement, and the tags that acted kept as data, `{name, attrs, at, body?}`, at their character offsets. A tutor line enters the log when the voice starts on it
and is saved once the voice has left it; the record is saved every few sentences, at every learner line and when
the class pauses, ends or the page hides (`appendLiveLog`). A class keeps at most 4000 log entries.

When `<end-class/>` is reached the record becomes `finished`, the result goes to `topic-intake` (`liveClassResultOf`:
the plan's title, each check's prompt with its verdict and answer, covered-point evidence, the learner's questions,
up to six recent unscored dialogue turns and up to three tagged targeted-practice exchanges), and the route is
planned once from it, exactly as after a scripted class. The finished screen says "Class finished" and how many
points were covered in how long, with
"Watch it again" and "Close", and, like the scripted class's finished screen, a "Work on first" list and "Take the
question now". The live "Work on first" lists wrong checks first, then points not covered, then partly-right checks,
at most 4; unlike the scripted class it has no headline, tally or "Questions you asked".

"Watch it again", and opening a finished class later, plays the **recording**: the stored log through the same
speech queue and screen, each line's tags fired from the record (so the same exhibits appear at the same words and
the same verdicts show), a learner line held for 900 ms. Nothing is sent to the tutor, the message box and the
microphone are hidden, and the record is never changed. The top bar says "Recording"; a slider ("Place in the
recording") seeks to a line, by pointer, the arrow keys, Home and End, or J and L (10 s). The recording's position
moves line by line.

### Drawing on the slides

Pacing and redraw of the scratch board: when the voice reaches a `<board>` tag in a live class, the class estimates the
seconds of speech the drawing has (the rest of the sentence and the queued sentences of the turn up to the next one with a
board tag, about 15 characters a second, divided by the speech rate) and hands it to the view as `handDrawn.withinMs`. If
the ink still to be drawn would take longer, the pen is sped up by one factor (at most 4x, never slower than its own
timing), and ink already under way keeps its progress. A board refused for any reason other than an open check is
redrawn at once: when the reply has been said, one note carrying the `problems` goes to the tutor before a `<wait>` is
honored, at most once until a board is accepted or the learner speaks, and never over `<end-class>`.

The tutor points at things instead of describing where they are: it circles a line of code, draws an arrow from one
table cell to another, highlights quoted words, writes a short label, and sketches on a scratch board. It names what
to mark; it never gives a position. The code finds the thing on the page, and draws. Everything the tutor draws is
drawn in, stroke by stroke, the way a hand draws it; nothing it draws appears whole, and words it writes are
handwritten, letter by letter, not typed. (The prepared slides, their figures and photos, are shown, not drawn.)

**Parts** (`src/live-parts.ts`). Every exhibit's parts have names, told to the tutor in a note when the exhibit
first appears (for an ordinary exhibit at most 60 of them, then how the rest are named; a step-through exhibit is
listed shorter: its code lines as a line range, its steps as a step range and its cells as one pattern given once,
with a line saying blank code lines have no part): a code line `x1.L2`, a table cell `x2.r1c2`, row
`x2.r1` or column `x2.cN` (the column's header and every cell of the column), a step of a step-through `x4.f3` and a cell of it `x4.f3c2`, a board element or a drawn
figure's element by its id `x5.front`. `measureTarget` finds a part where it is drawn now, through attributes the
renderer writes for this (`data-line`, `data-row`, `data-col`, `data-cell`, `data-frame`; a board element through its
`data-board-index`, since the board figure writes no element id into the page). Quoted words (`quote="…" in="x1"`)
are found in the exhibit's visible text with a DOM Range, one rectangle per line they run over; places
are ranked (spaces aligned, whole words, never across cells), and capitals are ignored only when no exact match
exists. A quote with two or more equally good places is not drawn on a guess: the mark is dropped and the tutor is
told it was ambiguous. Line numbers and text kept
for screen readers are never matched.

**Tags** (`interpretTag` in `scripts/lib/live-tutor.mjs`; the brief's DRAWING section teaches them):
`<mark kind="circle|box|underline|highlight|strike|bracket|label|arrow" on="part[,part…]"/>`, or `quote="…" in="x1"`
instead of `on`, `from=` and `to=` for an arrow, `text=` (at most 40 characters, set as text, never as markup),
`side=`, `color="accent|good|bad"` and `id=`; `<mark clear="all|id"/>`; and `<board>{"ops":[…]}</board>`, one
change to the scratch board in the board format the lesson figures use, read by `normalizeChange` against the board
as it stands. Anything that cannot be acted on is dropped whole and reported to the tutor once in its next note: an
unknown kind, a part that does not exist, an exhibit that is not on screen, words that are not on the exhibit, a
board change the board refuses. Nothing is guessed. While a check is open, every mark and every scratch-board change is refused until the verdict (a clear is let
through), so the answer cannot be pointed at or drawn; a recording replays what was accepted once and refuses
nothing.

**When.** A mark is made when the voice reaches its place in the sentence, like every other tag, so the pen starts
with the words. A mark on a sentence that was cut short before it, or that was never said, is never made. Before a
mark is recorded the page is asked whether its target is there (`LiveView.checkMark`). The marks that are up, and
the scratch board, are part of the class's books: every note tells the tutor `[marks on screen: N]` and whether the
scratch board is up, an early carry-on note counts the marks the rest of the reply will leave, hiding an exhibit
takes its marks with it, and at most 12 marks stay up.

**The layer** (`src/live-overlay.ts`). One SVG lies over the stage's content, inside the scrolling area, so marks
scroll with what they mark and an arrow can cross from one exhibit to another. It takes no pointer events and is
hidden from screen readers; what was marked is announced in words ("Your tutor marked: …", using the part's own
label, and "… and wrote: …" or "Your tutor wrote: …" with a label's words) unless the sentence being said already
says it. A mark is a function of its key, the class's hand and the
rectangles measured on the page: when the window changes size or an exhibit is drawn again, every mark is measured
again and redrawn whole at the new place, and a mark whose target has left the page is taken down. With reduced
motion a mark appears whole at once and leaves without a fade.

**The hand** (`src/hand/`, `src/live-marks.ts`). The shape comes from the geometry module (a loop that encloses its
target, an underline or highlight per line of wrapped text, a curved arrow between the two targets' edges, a label
placed clear of its target, of other labels and of what is printed on the stage) and the strokes from the hand model, which draws them the way a
person does and times the pen. The ink is judged against the shape it was meant to take, and moved back onto it once
when it strayed; a bracket is judged against its ideal box less what the hand varies on purpose (each point a little
off its place, each arm up to 15% short), since judged against the whole of that thin box about one bracket in two
hundred, drawn exactly as meant with both arms a little short, read as off its target in the lab. Each class has one hand, made from `hand.seed` on its record (the class's voice id,
or its key when it has no voice), so every mark of a class looks written by the same person.

**Handwriting** (`src/hand/write.ts` and the glyph sources beside it in `src/hand/`). Words the tutor writes (a
mark's `text=`, and every word on the scratch board) are written letter by letter, left to right, by the class's
hand: each hand slants its letters its own way, and each piece of writing, from its own seed, varies the size of its
letters a little (3%), lets its baseline drift and its spacing breathe. The tutor always writes in English, so the
writing is tuned to be read at a glance as a teacher's neat print (the learner found the first version hard to
read; by-eye pass 2026-12-09, before and after at 1x and 2x on labels beside code and prose, the alphabet and board
titles): a small letter is 0.58 of the font size tall and a capital 0.88 (`HAND.write.unitsPerPx`, 24 units to a
pixel), a little larger than the page's own text, since a pen line reads smaller than type of the same height; a
label is written at 15 px, so its small letters stand about 9 px tall beside 15 to 16 px text. The pen is 0.12 of
the font size wide (at least 1.5 px), about a fifth of a small letter's height, keeps an even width and ends round
(`HAND.write.thinning`, no taper), where a drawn mark's pen tapers. Each stroke is walked by the same pen as every
mark (`penPlan`: the one-third power law, the hand's pressure), with short pen-ups inside a letter, longer ones
between letters and longer still between words, and every letter takes at least `HAND.write.letterMinMs` (200 ms
for a hand of tempo 1) however few its lines, so a short note comes at 3 to 4 letters a second on average across the
hands, a word of one-line letters ("call") no faster than any other; writing longer
than `HAND.write.maxMs` (6 s for a hand of tempo 1) is written faster to fit. A character is what a reader sees as one (a letter with its accents, an emoji with its
modifiers, a flag); characters that show nothing (a zero-width space or joiner, a soft hyphen) take no room. Each
character comes from the first source that can draw it with the pen:

- printable ASCII, from the single-stroke Hershey Simplex alphabet (`glyphs.ts`; its source and licence are in its
  header), printed as a neat hand prints it (`print.ts`): letters and digits 0.88 as wide as the font draws them,
  every character set in its own ink and the same small margin each side (`HAND.write.bearing`, pulled in a little
  where a side is open, as beside an r's arm or a T's bar), and a word space (`HAND.write.space`) three times the
  gap between two letters, so words never fall apart into letters; a, l and I, and the signs + - = < > *, are
  redrawn (an a with its stem standing clear of its bowl, an l with a foot, an I with bars, the signs a small
  letter wide, not a capital's), and the en dash, em dash and minus sign are their own level strokes. Curly quotes,
  the ellipsis and non-breaking spaces are written as the ASCII they look like, and an i or j is dotted after its
  stem;
- Greek and Cyrillic (`glyphs-extra.ts`): Hershey Simplex Greek, except θ (the closed form a teacher writes; ϑ keeps
  Hershey's open one), ς, ϕ and ϵ, which were drawn for the app; Cyrillic is a Simplex-style set drawn for the app
  (Hershey has no Simplex Cyrillic), reusing the Latin and Greek letters whose shape it shares, with Ґ Є Ї Ў;
- the symbols a tutor writes (`symbols.ts`): arrows, operators and relations, set notation, logic, superscript and
  subscript digits, fractions, ticks and crosses, currency and typographic marks, each drawn in the order and
  direction a person writes it;
- a letter with accents (`accents.ts`): the letter, then each accent written on it (at most three; a pile beyond
  that is dropped), placed clear of the letter, with the letters that do not decompose (ø ł đ ß æ œ ð þ ŋ …) drawn;
- anything else (another script, a rare symbol, an emoji) is traced from the page's own font in the browser
  (`trace.ts`, `trace-glyphs.ts`, installed at start-up): the glyph is rendered once, thinned to its centre lines
  and turned into strokes ordered like handwriting (top to bottom, left to right, a level stroke before a crossing
  upright, loops from their top), a solid shape drawn as its outline and shaded in (a small hole in it, such as ☻'s eyes, ringed and left white), an emoji as a quick pen sketch
  of its outline and inner edges. Tracing costs a few milliseconds a character the first time (cached after);
  past a per-task budget the rest are traced roughly at once and properly when the page is idle, and a live class
  traces its plan's characters while the page is idle before the tutor writes them (`pretraceGlyphs`). The stroke order
  of Chinese, Japanese and Korean characters is plausible, not canonical (it comes from the shape, not from
  stroke-order data), and Arabic is written in its unjoined forms; neither is worked on further, since the tutor
  always writes in English (`scripts/lib/live-tutor.mjs`).

Only where none of these can draw a character (no page to trace from, as in the unit tests) is it set as text in
its place and wiped in from left to right over the time a letter takes, never popped in; such a character gets a
whole em when it is from a wide script or an emoji and the width of a letter otherwise. The writing's box is the
alphabet's own height, grown for a character that reaches past it (an accent on a capital, a stacked script), so
nothing written spills over the line above or below. A pen stroke shorter than the pen is wide (an accent, a dash)
keeps its width. A label is written after the mark's own strokes (a label mark's line to its target
comes last), in a box as large as its handwriting (`writingSize`), and is placed by that box, so labels keep clear
of their target and of each other at the size they are written. Like a teacher's, the words go where the page is
empty: the drawing layer measures what is printed on the stage (each run of text on a line with the spaces between
its words, pictures, a figure's drawn shapes and words; `measureContent` in `src/live-parts.ts`, once per drawing
pass) and the label is placed clear of it, in the margin, beside a short line or above or below the paragraph. When
it is further off than right beside what it names, a line joins them, drawn from the words' own ink to the letters
named (or to the mark's own ink, an underline's stroke or a loop). That line never strikes printed words: it passes
through the spaces between words, stepping steeply across the room between two lines where the spaces do not line
up, or leaves a line level past its last letter; it never runs flat alongside print (it keeps at least 0.6 of a line
height off it, `LEADER_CLEAR`), so it cannot read as an underline, and it keeps clear of other marks' ink and of what
they name. Notes on one line keep three handwritten word spaces apart, so two cannot read as one phrase. The words
are placed in this order (`src/live-marks.ts`): empty room within `LABEL_REACH` (120 px at normal size, about five
lines of text) of what they name; then anywhere on the stage with a line crossing at most two lines of print (`LEADER_FAR_CROSSINGS`), including a
note level beside its own line past the line's end, which is where a note on code goes; then with a line crossing up
to six lines (`LEADER_MANY_CROSSINGS`), always between words, or one found round everything in the way through the
stage's empty room; then beside the target where the words cover no printed letters; then a line threaded between
the words of up to a paragraph's lines (`LEADER_THREAD_CROSSINGS`, 12). Only then are the words written over the
print right beside what they name, level with its line or over or under the named words themselves, never on a
neighbouring line, covering as few letters as they can, with a halo of the page colour; a teacher does that rather
than run a long line down the side of a block of code, which reads as a bracket round all its lines (such a line,
ending in a level hook into the named line, is kept for when even that fails). A note level with a line that is not
its own needs a line that plainly ends on its own words. Placing a note runs on the page's main thread during the
class, so it is kept quick: each kind of line is found once per place and reused across those looks, what is
printed is looked up by place rather than point by point, and a place that cannot win is not given a line. The
slowest scenes measured (code as wide as a 420 px stage, four notes on neighbouring lines of a dense block, dense
prose) take 15 to 20 ms once the page is warm and under 40 ms on the page's first notes, reading the page
included; the browser spec holds each under 50 ms (2026-12-09; they took 55 to 65 ms before, and the places chosen
are the same). On a tall page of prose and pictures where few places are free of the print, looking at every free
place took 100 to 450 ms, so the search has a deadline (`PLACE_DEADLINE_MS`, 30 ms from the start of building the
mark; the looks with plain lines only get the first 15, `PLAIN_SHARE_MS`, and the looks that may route round
everything the rest) and takes the best place found by then. The free places are worked out once for every look,
and each look tries them in the order they are likely to win: places level with what the words name first (a note
at the end of its line), then by their least possible cost plus the lines a straight line to them would cross; none
whose least possible cost cannot beat the best found is looked at. A look begun out of time still tries its first
eight places level with the named words (`LATE_LOOKS`), and laying out the way round everything is given up when
time runs out (before the code is warm, on a large stage, that alone took 25 to 30 ms). Every note then takes under
50 ms, the page's first included: the five slowest made-up pages found (`tests/fixtures/live-marks-slow-scenes.json`,
random pages, not anyone's lesson) take 15 to 34 ms in the browser, where they took 62 to 216 ms. A placement that finishes within the time does not depend on the clock and is the
same as before; on 1,050 random pages (about 2,100 notes) six notes were placed elsewhere than with no deadline,
three of them over the print beside their target instead of in empty room far off (2026-12-09).
When a later mark lands on words already written, they are wiped out and written again stroke by stroke at a new
place (`ERASE_MS`, `REWRITE_PAUSE_MS` in `src/live-overlay.ts`), never moved in one frame. Something new printed
elsewhere on the page does not move words already written. When the stage changes size (the window, a new exhibit,
an exhibit drawn again) every mark is rebuilt: words whose target did not move stay where they were while that place
is still clear and inside the layer, and are placed afresh, near their target, when something new now lies under
them or their target moved.

**The scratch board** is an exhibit the tutor makes by drawing on it: id `scratch`, titled "Scratch board", last on
the stage, laid out by the same board figure as a lesson's but drawn by the class's hand (`src/board-ink.ts`, handed
to the figure as its opt-in `ink`; the scripted class never passes it, so its boards are drawn exactly as before).
Outlines, lines, paths, connectors and their arrowheads, dashes and crosses are pen strokes; text, labels and
callouts are handwritten; a shape's fill and the knock-out behind words are wiped in. Whatever a `<board>` change
adds or alters is drawn in (`src/scratch-ink.ts`), element by element in the order the change wrote them, each
element's ink in a hand's order (its outline, its fill, its words, a cross last), after anything still being drawn;
ink that was already on the board stays still (each piece of ink is known by the element's id, its role and what it
was drawn from and how it looks, so moving or recolouring an element redraws its ink, relabelling it redraws only the
words, and crossing it out draws only the cross). A connector or callout hanging on an element the change touched
is drawn right after that element. The ink honours what the plain board does: `stroke: "none"` draws no outline (the
invisible frame a macro adds stays invisible), opacity carries to every stroke and word, a fill lies under its
outline though it is wiped in after it, a path's start head is at its first point, and bad path data is skipped.
A dashed rectangle, ellipse or closed polygon is drawn as dashes walked once round its outline, a dash turning
every corner, and a rounded rectangle's outline is one loop with its rounded corners (cut to half a side, as the
plain board's are), from the top left in the hand's direction, so both match the plain board. A thicker pen draws
longer dashes and gaps; on a small shape they shrink so every side keeps at least two dashes (a loop with no
corners six), a dashed line is fitted end to end with whole dashes (no stub at its end), and each dash is drawn at
the pen's usual speed whatever its length. On a dashed arrow the dashes stop a gap short of each head, whose shaft
follows the line's own last stretch, round a bend; an arrow too short for dashes and a readable head is drawn solid
(`BOARD_INK` in `src/board-ink.ts`). A board that is
cleared and drawn again is drawn in afresh, and ink taken away while it waited gives its time back to what comes
next. The words on the board are also there as text no one sees, where they are written, so a mark can quote
them. Each element keeps an invisible box of its whole extent, so a mark made
on it while it is still being drawn lands where it will be. Its elements are parts (`scratch.<id>`), and
`<hide id="scratch"/>` takes it down.

**The record and the recording.** Mark and board tags are kept in the log at their character offsets like every
other tag (a board change as the board accepted it). The recording fires them again at the same words with the same
keys and hand, so the same strokes, labels and scratch board are drawn in again. Seeking in a recording, and picking
up an unfinished class, rebuild the marks and the scratch board from the log and show them already drawn; with
reduced motion (the system setting) marks, labels and the scratch board appear whole.

**Tuning.** `/hand-lab.html` (served by `npm run dev` only; the production build's one entry is `index.html`) shows
every kind of mark on five sample targets under six hands, then the whole alphabet as each hand writes it,
handwritten labels of several kinds (one with characters that are wiped in), and a scratch board written in two
changes (the second adds to the first while it is still being drawn, and crosses out an element of it), with Redraw,
a speed slider, a reduced-motion switch and the `HAND`, `GEOMETRY` and `BOARD_INK` numbers. Marks that did not land
on their target are outlined. Those numbers are first guesses; the marks and the handwriting were looked at by eye
on 2026-12-09, the rest of the scratch board's ink has not had its by-eye pass.

### Check gates

Code (`src/live-check-gate.ts`, applied where `live-class.ts` reads a `<check>` tag) enforces what the brief only
asks. All of it is skipped for recordings and for a check whose point has no exhibit. State is in memory only; no
stored format changed.

- **E1 first shown.** A live check whose point exhibit first appeared in the same reply is not opened. The tutor gets
  a problem (`check c1 held: exhibit x2 was first shown in this reply; ...`) at once (see the cut below) and may ask
  in a later reply. Log `live-check-held` `{check, exhibit, reason: "first-shown"}`, once per check per
  reply.
- **E2 unmarked.** With drawing on, a check on a code or table exhibit of more than one line opens only if a mark was
  placed on it in an earlier reply (a mark taken down since still counts). Else `live-check-held` with reason
  `"unmarked"`.
- **E3 marks cleared.** When a check opens, `marksToClear` runs on the marks of the point's exhibits for the prompt's
  class (`classifyCheckPrompt`: locate, predict, compare, other). V1 verdict colours, V2 strike, V3 arrow and label
  always go; V8 path marks (circle, highlight, arrow) go for predict; V10 for locate clears all but one box round the
  whole exhibit. Accent box, underline and bracket marks otherwise stay. Log `live-check-marks-cleared`
  `{check, kind, cleared: [{id, reason}]}`, only when something was cleared. Done at the check tag, not later.
- **The cut at a held check.** Words before a held check's tag stay (spoken and kept). The voice stops at the tag:
  the question and everything after it in that reply are neither spoken nor shown in the transcript (the line keeps
  a `cut`), and the tag is not recorded. The tutor is asked again at once, in the same way a refused board is, with
  the held note. One re-ask: if the corrected reply holds a check again, its words after the tag are dropped too,
  nothing more is asked and the class listens (a wait). Log `live-check-held` `{check, exhibit, reason}` (as before)
  and, with it, `live-check-cut` `{check, cut: true, reAsked: true | false}`.
- **E4 read pause (enforced).** `readPauseMs(lines)` is `min(20000, 3000 + 1500 * lines)` for the non-blank lines of
  the point's code or table exhibit. When the voice reaches an accepted live check tag and less than that has passed
  since the exhibit first rendered (speech counts), the voice is paused for the remainder (the controller's timer,
  never over 20 s) and the question is then spoken. No text or loading screen is shown and the silence pause is not
  involved. Any learner turn or typing ends it at once; pause, close, restart and replay cancel it; replays have none.
  Log `live-check-pause` `{check, requiredMs, elapsedMs, waitedMs, reason: "held" | "none-needed"}`.
- **E3 typed.** For a check with plan authoring fields (`questionType`, `questionParts`, `searchSpace`,
  `answerParts`, `optionParts`, `locateIsAnswer`, `answerTokens`) `validateAtOpen` (`src/live-check-validate.ts`)
  replaces `marksToClear`: it clears marks, strips labels, hides scratch-board rows and keeps legal locators, with
  V-code reasons, under the same log name `live-check-marks-cleared`. A legacy plan (no such field) behaves as before.
- **E5 screen note.** The note's `screen` line is filled from the controller's memory (exhibit shown N stretches ago,
  marks, unmarked stretches, named but unmarked parts of the last stretch, mark ids, open check); authored plans only.
- **E6 deixis.** With no check open, drawing on and not a replay, `deixisLint` runs on each spoken sentence; an
  `insert` becomes a real accent underline (id `d1`...) at that sentence. Log `live-deixis` `{action: inserted |
logged, sentence, part}`.
- **E14 freeze, defence in depth.** `freezeFilter` strips and logs (`live-freeze-strip` `{check, kind, reason}`) any
  mark or board op reaching the controller between open and verdict. The three exceptions stay disabled, and the
  relay's guard (`readMark`/`readBoard` in `scripts/lib/live-tutor.mjs`) still refuses every such op and the prompt
  still says so: loosening it risks leaking the answer, which outweighs the benefit. The strip only catches what the
  guard misses.
- **E11 speech filter.** While a check is open each tutor sentence goes through `speechFilter` before TTS. A match
  is dropped and the tutor is re-asked once (the held-check re-ask path) with a note naming the list (a, b or c); a
  second match speaks `That is what I am asking. Take your time, or say pass.` A sentence that already reached audio
  records support `void_leaked`. Log `live-speech-filter` `{check, list, regenerated, fixedLine}`.
- **Verdict step.** When the learner answers an open authored check, the app calls `judgeCheck` (`host.judge`, else the
  bridge's `check-verdict`) before the tutor replies, and the note carries `[the app judged check c2: ...]`. The
  tutor's tag is overridden when it disagrees (`live-verdict-override`); a failed or absent judge leaves the tutor's
  own verdict. The wait is covered by the ordinary thinking phase and waiting lines. A challenge after a verdict goes
  to `challengeRegrade` and changes the verdict only when it names a misjudged element. Log `live-verdict`
  `{check, verdict, source: app | tutor, ms, fallback}` and `live-verdict-challenge`.
- **E10 hand-back.** After three tutor stretches with no learner turn the next note carries `[hand the turn back
now]`; a fourth is logged `live-handback-missed`.
- **E15 support level.** `independent | relocated | hinted | prompted | bottomed_out | void_leaked` is stored as the
  optional field `support` on the check's stored result and logged (`live-check-support`). Mastery and intake
  evidence are unchanged: whether support should change crediting is the owner's decision.
- **Eval logs.** `live-sentence` `{turn, index, words, text <= 200 chars}` and `live-stretch` `{turn, sentences,
words, stretches}` (authored plans only), plus the events above. See `docs/TUTOR_EVAL.md`.

Not implemented: V13 (unequal marks on compared options) is skipped.

When the planned slides do not reach a learner, the tutor can have a new one made in the middle of the class, the way
a teacher turns to the board when the prepared slide is not working. It writes `<slide id="y1" because="…">what the
slide should show</slide>`, says something like "let me make a slide for that", and either waits for it
(`<wait for="y1"/>`) or carries on in words. There is no limit on how many a class asks for (the learner's decision,
2026-12-09): the tutor asks whenever it judges a slide helps. Ids run `y1` to `y99` (an earlier build stopped at `y9`;
both read the same) and are never reused, and asking again for what a slide made, being made or waiting already shows
(the same ask, case, spacing and punctuation aside) is refused with a problem line that says to show that one; the
brief also tells the tutor never to ask twice for the same slide. None is made when the relay does not list
`class-exhibit` (`host.slides()` in `src/main.ts`): the tutor's brief then says slides are not available and a
`<slide>` tag is answered with a problem line.

**One after another, never refused.** A slide asked for while another is being made waits its turn and is made as
soon as the one before it is done, in the order they were asked for; each is ready on its own. They are not made side
by side because the relay runs at most three calls at once for everything the app asks of it (a slide's figure is a
second call), a call held back there streams nothing so the learner would see no progress, and each slide is written
knowing the ones made before it (they are in its `onScreen`), so it never repeats them.

**No fixed time limit.** A slide goes on as long as its writer is alive: it is given up only after 120 s in which
nothing at all arrives from the relay (`SLIDE_STALL_MS` in `src/live-exhibit.ts`), on a real error, or when the
learner stops it. The relay streams every change to the progress text, and while the Claude process is still thinking
or writing the slide itself after its text, it resends that text unchanged at most every 15 s (`aliveMs` of
`class-exhibit` in `scripts/claude-gateway.mjs`), so the page can tell a long think or a long slide from a dead one;
the learner sees no difference. The relay's own guard (`idleMs`, 90 s of a silent
process) stops a stuck call and starts it once more, streaming "" at once; the page's 120 s leaves that retry room
(15 s since the last keep-alive plus 90 s), and a fresh start counts as progress. The call's `timeoutMs` (30 minutes)
is only the browser's own ceiling for any request (`src/bridge-client.ts`), so nothing ends a slide that is still
moving. A figure or photo then
has the limits of its own calls (a drawing up to 5 minutes, a photo search and pick 120 s). The first test's slides
took 11 to 44 s.

**Photo slides.** A slide's photo is found, not taken for it, so the writer is told to ask a photo only for what any
ordinary photo of the thing shows, never an exact count of parts or a framing made to order, and to draw an idea that
depends on counting or lining up parts (posts and panels, cells, steps) as an svg or board slide even when a picture
was asked for (the 2026-12-09 photo pass: a fence brief that asked for three to five countable panels failed every
time). The relay's validator adds a soft check (`lintMadePhoto` in `scripts/lib/class-plan-schema.mjs`): a photo
brief whose shows, alt or caption asks to count, or names three or more of some part ("three to five panels",
"4 posts"), costs one correction; "both ends" or "two limbs" is what a photo of the thing shows and passes. The
image's alt text is the pick's own description of the chosen photo (`photoFigure`), not the brief's alt, which is
written before the photo is found and can be wrong about it.

**During a check.** A slide may be asked for while a check is open: it is made, but no made slide can be shown until
the check has its verdict (a `<show>` is refused), so it never gives the answer away. Every placeholder on the stage
says so while the check is open ("It will go up once you've answered the question."). The tutor is told such a slide is
ready but held back until the verdict, and, once the check is closed, told once more that it is ready.

What the learner sees (`src/live-view.ts`): the moment the voice reaches the tag, a quiet placeholder takes the place
the slide will have on the stage, about a block high, with one line, "Your tutor is sketching this out…", and a quiet
"Stop making it". No bar, progress lines or clock; the tutor says why there is a wait in its own words. Slides waiting
their turn have no placeholder of their own, and Stop gives up every slide on its way. When a slide is made the
placeholder says "Your new slide is ready" until the tutor puts it up; then the same element turns into the slide in
place (no jump), with a "New" badge and a quiet "Put away" beside its title, and a screen-reader line "New slide:
<title>". A slide that could not be made says "Your tutor couldn't make that slide. Carry on with the explanation."
for four seconds; one that was stopped (Stop or Pause) just goes. No learner-facing text names ids, models or
"exhibits".

What the tutor is told (`src/live-class.ts`, notes from `scripts/lib/live-tutor.mjs`): every note lists each slide
on its way, one line each: being made and for how long, or waiting to be made after the one before it and how long
ago it was asked for; when one is ready, its kind, title, what it holds, its checked facts (which it may state as
settled) and its parts (so marks can point into it), and, when a check is open at that moment, that it cannot be shown
until that check's verdict; when one fails, why (it stopped making progress, the learner stopped it, no good slide
could be made, it would have given away the answer to a check still to come: the `CHECK` code of `makeSlide`, or, for
a photo slide, no usable photo was found: the `NO_PHOTO` code, told with "describe it in words, or draw a simple
sketch of it on the scratch board if that would help", the sketch only when drawing is on);
when the learner puts one away, that they did. Several of each are told one line each. There is no count of slides
left. The tutor's own `<hide>` of a slide being made or waiting drops it quietly: no failure card for the learner and
no failure line for the tutor (it chose to drop it). A tutor waiting for a slide is told when that slide ends, not
when an earlier one does; a tutor waiting on a learner who is doing nothing (not answering a check, speaking or
typing) is told when any slide ends, so nobody sits looking at a finished placeholder. Waiting for a slide never counts as
silence; a `<wait for>` lasts at most three minutes, after which the tutor gets a note saying the slide is still being
made and may wait again. A `<wait for="y1"/>` the voice reaches after y1 already finished (made or not) is a good
ending that hands back at once, not a mistake.

How it ends: the tutor shows it (a newer made slide shown replaces an older one on screen), hides it, or a later turn
covers a later point than the one it was asked for (`moved-on`); the learner presses Put away (the tutor's next note
says so) or Stop on the placeholder; pausing the class or leaving the page stops every slide being made or waiting. A made
slide that is not up yet stays waiting in its place when a newer one is asked for. Choices made where the spec was
silent: a ready slide waits in its place rather than going up by itself, because the tutor decides when it fits what it
is saying.

The record: each made slide is kept in the class's row as `made[]` (`{id, title?, block, facts, about, askedAt,
readyAt}`, at most 99, the id space, validated as an exhibit), written once with the checkpoint that follows it being
ready. The log holds the `<slide>` tag with its body and the point it served (`for`), and a note entry `{role: "note",
slide: {id, state}}` for each step (`making`, written when it is asked for, waiting or not; `ready`, `failed`,
`gone`). A made slide's photo is protected from clean-up as long as its class is kept. A class picked up again has its
made slides back; every one that was still being made or waiting is written down as failed and the tutor is told.
One that was finished and kept but whose `ready` note never reached the store (the page died between the two saves) is
ready, not failed: a `ready` note is written for it. A recording replays each placeholder (one fixed line) from the step notes (marked as a
recording, with no Stop or Put away) and then the slide, and seeking agrees; a made slide shown there takes an older
one's place at once (the `gone` note comes a line later), so a recording never has two made slides up.

### Speech recognition

With a voice available the class listens by streaming (`src/live-listen.ts`, `scripts/listen-route.mjs`,
`scripts/lib/eleven-listen.mjs`). When the microphone is on, the page opens a session on `/api/listen/open`; the
bridge holds one ElevenLabs realtime socket (`scribe_v2_realtime`) for it. The class microphone's own detector
decides what is sent: 16 kHz PCM goes up only while it hears speech, the 300 ms before speech start first, and the
utterance is committed when it ends. Partial text is never drawn (the learner's spoken words are not written on screen); only the "Hearing you…" chip and a hint such as "Didn't catch that." show. The final text
replaces the batch result and is sent as the learner's line. The end-of-speech wait is 700 ms only when the
partial text has been unchanged for 400 ms and ends in sentence punctuation; otherwise it is 1200 ms
(`endOfSpeechWaitMs` in `src/classroom-listen.ts`).

The class falls back to the batch `/api/voice/transcribe` route for an utterance, without a notice, when the
session is refused or cannot open, when an error comes for that utterance, or when no final has arrived 4 s after
the utterance ended; after a failure a new session is tried at most once a minute. While the microphone is on and
the learner is quiet the bridge sends 0.1 s of silence every 10 s so the service does not close the socket, and a
commit with under 0.3 s of audio is padded with silence. Mute, Pause, a hidden page, closing the class and the
class finishing release the microphone and close the session. Closing the tab closes the listening session; the
relay also drops a listening session 15 s after its events reader goes away; after 120 s in a silence pause the
listening socket is closed (the microphone stays on) and speech reopens it; an open listening stream does not hold
off a relay restart. Each session writes one `voice-listen` usage row
with audio seconds, utterance count and padding, never text ([RUN_LOGGING.md](RUN_LOGGING.md)). A sound that cut the tutor off and
turned out not to be words is reported to it as `[A noise cut you off after: …]` instead of an interruption.

**The hint.** When an utterance had no recognisable words the screen shows "Didn't catch that." (`LIVE_NO_WORDS`)
for 3 s (`LIVE_HINT_MS`). It is cleared by the next speech or by the tutor speaking, is not shown while the learner is
already speaking again, is never shown for a short sound, and is never shown in a recording.

### The opener

After the tutor's handshake the page opens a second warm session, role `opener` (Sonnet low, a placeholder), told
only the topic and the voice. When a learner line is sent to the tutor, the same line is sent to the opener at the
same moment, unless it answers a check, is one word, a check is open, the class is replaying or it is paused. The
opener says exactly one of eight fixed phrases or nothing: "Hmm, let me think.", "Mm, one moment.", "Let me think
about that.", "One moment.", "Hmm.", "Let me see.", "Give me a second." or "Mm, let me think about that."; anything
else it writes is dropped. The page speaks it only if `isNeutralOpener` accepts it, it arrived
within 1200 ms (`OPENER_MAX_MS`), the tutor's first sentence has not arrived and the learner is not speaking.
Otherwise it is dropped and the reason is logged (`live-opener-dropped`). A spoken opener is a tutor line in the
log flagged `opener`, is replayed in the recording and is part of the transcript a restarted session reads. The
tutor's brief says a reply may follow an acknowledgement already spoken, and its next note carries `[Before your last
reply the learner heard a short acknowledgement in your voice: '…'.]`, with only the part actually heard; opener
words are never included in the heard or unheard text of an interruption note. A busy opener is retried once after
150 ms inside the 1200 ms window. An unreachable relay on one opener heartbeat does not turn the opener off; any
other failure of the opener turns it off for that class only.

### The finished and prepare screens and the hint

The finished screen offers "Work on first" and "Take the question now" as the scripted class does. There is no prepare
screen (see "Preparing").
Not built, on purpose: a hint for speech heard while muted, and telling the tutor or the opener its voice's gender.

### What has and has not been run

Unit tests drive the controller, the player, the view, preparing, the route and the warm session with stand-ins
(`tests/live-*.test.ts`, `tests/live-*.test.mjs`, `tests/class-plan-*.test.*`), and
`tests/browser/live-class.spec.ts` drives a whole class in a browser with the relay mocked;
`tests/browser/live-marks.spec.ts` does the same for drawing (three marks land on their targets, stay there
through a resize, and are drawn again, stroke for stroke, in the recording). One class has been run
against the real Claude CLI with the voice off, and the listen routes against the real ElevenLabs service (numbers in
[LIVE_TUTOR_PLAN.md](LIVE_TUTOR_PLAN.md), "First real runs"); none with a real microphone and voice, so the echo
guard and noise behaviour are unmeasured, and `class-plan` and `live-tutor` run at placeholder settings
whose first tests are owed ([AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md)).

## Figures drawn and photos found for a class

Both kinds of class use the same pass (`src/classroom-figures.ts`). The text below is written for a deck; for a
lesson plan read "exhibit" for "slide block":

- A plan's `svg` or `photo` exhibit is written as a brief and made before the class is stored ready
  (`makePlanFigures`). The figure request (`planFigurePayload`) carries, in place of a slide's script, the goal,
  facts and example of each point the exhibit is shown with, and one added rule (`PLAN_FIGURE_NOTE`): every labelled
  part of the drawing gets a plain `id`, which is how the tutor will point at parts.
- An exhibit that could not be made is taken out of the plan (`dropExhibits`); the class opens without it and the
  tutor is never told about it. There are no `[[show N]]` marks to renumber.
- A live class's photos are stored with `owner: "live"`, so replacing or deleting a topic's deck never deletes its
  live class's photos, nor the other way round.

**Figures drawn.** The class writer does not draw free-form pictures. Values on one scale (a timeline, a
schedule, bars to compare) go on a board with the `bars` op. For anything the board cannot show (a plot of a curve, a
map, a physical or biological picture, geometry) it writes an `svg`
block with only a text for the figure (`alt`) and a drawing brief (`shows`) that names every label and value to draw,
all taken from the slide's own script. Once the class is accepted and before it opens, a second pass draws each of
those figures with its own `classroom-figure` request (`src/classroom-figures.ts`, ported from Interview Helper's
`makeVisuals`). The figures are drawn at the same time, at most 6 for one class and within 90 seconds; each request
gets the slide's title, its script, the text of its other blocks and the brief, and may answer with nothing when a
figure would not help. A figure that comes back drawn is checked again by the app (plain SVG only: no scripts,
links, images or styles) and put into the class. A figure that could not be drawn (the request failed, ran past the
time, came back empty or was not safe) is removed from its slide together with its `[[show N]]` mark and the later
marks are renumbered, so the slide keeps its words and the class opens without it. The preparing screen shows a step
"Drawing N figures" with a live "k of N drawn". The finished class, drawings included, is what is saved, so opening
it again never draws anything; closing the screen while figures are drawn stops the pass. The prompt rules for a
figure are in `CLASSROOM_FIGURE_POLICY` (`scripts/lib/classroom-policy.mjs`): only what the slide says, every
number and label checked against the script, a clean slide look with text of 14 px or more and clear gaps, dimension
lines and break marks for distances, and an empty drawing when a figure would not help.

**Photos found.** When a real photograph of a real thing helps (a machine, a piece of hardware, a place,
a historic artefact), the class writer may add a `photo` block: `alt`, `search` (2 to 6 plain words), `shows` (what
the photo must show) and an optional `caption`. At most 2 per class. Never for numbers, labels, structure or steps
(those are board or svg), and never for identifiable people, logos, screenshots or text. The class must make sense
without the photo. The same pass as the figures (`src/classroom-figures.ts`) finds each photo with its own request to
`POST /api/classroom/picture` (`pictureRequest` in `src/bridge-client.ts`), at the same time as the drawings and inside
a shared 120 second budget (the pass keeps 90 seconds when the class has no photo). The app server searches the web
(Parallel's image search) and Wikimedia Commons, downloads the candidates, and asks Claude (`classroom-picture`) to
pick the one photo that fits, or none. The reply is the photo's bytes, its size, one or two plain sentences on what it
shows (given to the teacher as part of the slide's shown text, and the image's alt text) and, for Commons, the credit
line. A Commons file that the web search finds (a file page on commons.wikimedia.org, or an image under
upload.wikimedia.org/wikipedia/commons/) is credited the same way: its licence and author are looked up from Commons
(one request for all of them, same user agent and 20 s limit as a search), and it is kept as a Commons candidate
with its credit only when the licence is free; one whose licence is not free or cannot be read is dropped. Web
results from stock libraries whose copies are watermarked (Alamy, Getty, Shutterstock, Freepik and others,
`WATERMARKED_HOSTS`) are never downloaded, and neither are shop listings (Amazon, eBay, Etsy, Walmart, AliExpress,
Shopify stores and others, by image host, page host or path, or a listing's title: `isShopListing`, whose lists are
kept together in `scripts/lib/picture-search.mjs`; the shops' own non-shop sites such as `aws.amazon.com`, and
government, university and military sites, are exempt, `NOT_SHOP_HOSTS`). The pick marks every candidate it is shown for a watermark, an
identifiable person anywhere in the frame (any face that can be seen, even a small one or one behind glass, or a name
badge) and a shop or catalogue shot, and never chooses a marked one; the relay refuses a marked choice, and the route
returns no photo when the chosen candidate's own marks do not clear it. A photo that is not
found, fails, is unusable or cannot be stored is removed from its slide with its `[[show N]]` mark, like a figure
that could not be drawn. The preparing screen counts photos in "Drawing N figures".

_Safe downloads._ A candidate is fetched only from an https address that names a public host: no IP literal, no
`localhost`, `.local` or `.internal` style name (a trailing dot changes nothing), and the name must resolve
(`dns.lookup`, all addresses) only to public addresses: never loopback, private, link-local, CGNAT, unique-local,
multicast, unspecified, or an IPv4-mapped form of those. Redirects are followed by hand, at most 3, and each target
is checked the same way before it is requested. Candidates stay small: Commons thumbnails at 1024 px, at most
1.5 MB and 4000 px per candidate and 4 MB of candidates in all sent to the pick; the kept photo is at most 1.5 MB.

_What leaves the machine._ Only words that came from the class itself: the photo block's `search` words go to the
image search and Commons, and the slide's title, script, its other blocks' text and the photo brief go to Claude for
the pick, as for any class request. No learner text, answers or note is sent, and the downloads use a generic
user agent. The optional Parallel key is the keychain item `study-parallel-api-key`; without it the search is
anonymous. Nothing needs setting up.

_Where the bytes live._ Never in the deck, which holds only a picture id and its description, size and credit. The
bytes are kept in the classroom database (`study-classroom`, store `pictures`, database version 6, index on
`deckKey`), apart from the learner's saved record and never part of its export. Opening a class loads its pictures to
object URLs, drawn by the same renderer as other figures (`photoFigure` in `src/lesson-render.ts`: the image, the
caption and a small credit line, enlargeable like any figure), and the URLs are revoked when the class closes. A photo
whose bytes are missing draws nothing and is left out of the slide's shown text, so the teacher is never told about it. A photo with no picture is never drawn. A class's pictures are deleted when
the class is replaced or removed, and a photo stored for a class that was closed or replaced before it was saved is
deleted at once. Upgrading the database only adds the store: classes saved earlier, with or without
figures, are kept as they are.

## Voice

**The service.** The relay speaks through ElevenLabs: `GET /api/voice/status`, `POST /api/voice/speak` (text to MP3 with
character timings) and `POST /api/voice/transcribe` (a recording to text, Scribe). The key is read from the macOS
login keychain, service `infinite-canvas-elevenlabs-api-key`, the same item Interview Helper uses, and never leaves
the relay. The text-to-speech model is `eleven_v4_turbo` and transcription uses `scribe_v2`, both as in Interview
Helper. The relay keeps the last 64 spoken clips in memory, so replaying a slide or resuming after a pause is not
billed again. A live class asks for one sentence at a time.

**The tutor's voice.** Every newly written class is spoken in a voice of its own, so a regenerated class never sounds
like the one it replaces. The voice is drawn the way Interview Helper draws an interviewer's voice (its
`voiceLibrary.js` and `voiceCatalog.js`, ported to `scripts/lib/voice-library.mjs` on 2026-12-08):

- One uniformly random draw over the high-quality tier of the ElevenLabs shared Voice Library (`GET /v1/shared-voices`
  with `language=en`, `use_cases=conversational`, `category=high_quality`), never over the account's own voices, by
  rejection sampling over the index space: `i = floor(random × total_count)`, page `floor(i / 100)`, row `i % 100`, up
  to 24 tries. Pages read are kept for an hour.
- A row is eligible only when it has a gender label, lists `conversational` among its use cases, is English (its
  language label and any verified languages), costs the standard price (a multiplier of at most 1), is in the
  high-quality tier (checked again on the row drawn), is not already saved to the account, and its own name and
  description do not speak only of the other gender.
- ElevenLabs' built-in voices are never drawn: their ids and names (the account's `premade` voices, read once from
  `GET /v1/voices`) are skipped, since a few have library copies under another id.
- The voice of the class being replaced and the voice of the class opened last (`localStorage`
  `study:classroom-last-voice`) are skipped.
- **Settings → Tutor voice** (`settings.tutorVoice` in the save: `female` or `male`; absent means any) keeps only
  voices of that gender. A voice labelled neither is drawn only when any voice will do.

The drawn voice is used unsaved (checked live on 2026-12-08: an unsaved library id works with the
`with-timestamps` route) and nothing is ever written to the ElevenLabs account. Its first line is slow (about 7 s that
day), so the relay speaks one discarded "Hi." as soon as it draws a voice, and the classroom draws the voice when it
starts writing the class, not when the class opens: the warm-up is over long before the first slide is spoken, and
the draw is ended with the request if the learner cancels. Measured that day through the running app, a line in a
warmed voice took 0.3 to 0.4 s: right after the warm-up, 4 minutes later, 6 minutes after that, and (a second voice) after 9 minutes of silence. A scripted deck's record keeps
`voiceId` and `voiceGender`, so a reopened class keeps its voice. A class without a voice (saved before this, or
whose draw failed), or whose voice no longer fits the Settings choice, draws one the next time it opens, and its
first line then waits for the voice.

Two things differ from Interview Helper, which ends the call when no voice can be drawn: a class whose draw fails is
still spoken, in the default voice (the first account voice labelled for narration, conversation or education, else
the first voice), and a line whose drawn voice ElevenLabs refuses (it has left the library) is spoken in the default
voice too. `STUDY_ELEVENLABS_VOICE_ID` fixes one voice for every class: nothing is drawn and the Settings choice has
no effect.

**Voice tuning.** Two optional environment variables, read by the relay when it starts, shape how the voice sounds:
`STUDY_ELEVENLABS_STABILITY` (0 to 1, default 0.55; lower is more expressive, higher is steadier) and
`STUDY_ELEVENLABS_SPEED` (0.7 to 1.2, default 0.88, a deliberate tutor pace of about 135 words a minute, slower than the voice's own). A value outside the range is held to its
nearest end and one that is not a number is ignored. The similarity setting stays at 0.75. This is separate from the
learner's own playback speed below, which changes how fast an already spoken clip plays.

**In a live class.** The voice is drawn the same way while the plan is written, skipping the voice of the class it
replaces and the voice heard last, and of the gender chosen in Settings. The live record keeps `voiceId`, and `voiceName` when
one is stored (the draw returns the id only, so none is stored today). The tutor is told nothing about the voice: the
class passes no voice to its brief. The opener's brief is given the stored name if there is one, but writes a voice
line from a gender only, so the opener is told nothing either; neither is told the voice's gender. A stored voice is not checked again against a later change of the
Settings choice. A class prepared while the voice was unavailable draws one the next time it opens.

## The earlier scripted class

Files: `src/classroom.ts`, `classroom-player.ts`, `classroom-view.ts`, `classroom-timing.ts`, `classroom-progress.ts`,
`classroom-finish.ts`; `scripts/lib/classroom-schema.mjs` and `classroom-policy.mjs`. This class is no longer
written when the live class is offered, and nothing in it was changed except the hand-over described above. It still
runs in two cases: a deck already stored opens in its player (it is the learner's record, and it is never converted),
and a relay that does not list `class-plan` writes a deck as before. The full description of its behaviour is this
file's history before 2026-12-09 (`git log -- docs/CLASSROOM.md`); in short:

- **Deck.** The `classroom` operation returns `{ v: 1, title, summary, minutes, slides: [ { id, title, blocks,
script, check? } ] }`. `script` is the whole spoken narration of a slide, written ahead, with `[[show N]]` marks
  where block N appears. The preparing screen names each slide as it is written, with the same Cancel rules as the
  live class.
- **Player.** The narration is spoken slide by slide; blocks, code lines and step frames appear as the narration
  reaches them. A timeline slider spans the class, with back, "I know this, skip", speed and mute.
- **Questions.** The chat is always open; a message or speech raises a hand, the voice stops at the end of the
  sentence, and a `classroom-turn` call answers (`{text, resume, resolved?, verdict?}`). A question holds the class
  until a reply says it is resolved, then the narration resumes from the start of the cut sentence. Checks are
  judged by `classroom-turn` (`right`, `partly`, `not-yet`).
- **Finished.** A tally of the checks, "Work on first", "Questions you asked", and "Take the question now",
  "Replay the class" (the same deck from its first slide) and "Close". "Start over" and "Regenerate class" are in
  the top bar.
- **Remembered choices.** `study:classroom-speed`, `study:classroom-side-width` (the conversation panel's width,
  shared with the live class), `study:classroom-box-height`, `study:classroom-mic-muted` (shared with the live
  class) and `study:classroom-last-voice`.

## Follow-up classes

The rules below decide when a stored class is replaced, and they apply to a live class as to a deck: `open` in
`src/live-class.ts` uses the same `failedSinceClass` and `failedAfterClass`, and a `class-plan` request carries the
same `attemptRecord`, `methodsTried`, `contrastWith`, `pathTopics` and `learnerStyle`. A plan differs in two ways:
it has no `reteach` list (a follow-up plan records the methods it brings that the topic had not tried, a first plan
all of its methods), and a detour names the point that teaches the skill (`{topic, skill, point}`) where a deck
names a slide.

A class is written once per topic and replayed, unless the learner has since failed on the topic. The host may pass `attemptRecord(topic)` (built by `buildAttemptRecord` in `src/attempt-record.ts` from the saved ledger, read-only). When its `lastFailureAt` is later than the stored class's `finishedAt` (or its `createdAt` if the class was never finished), `open` does not reuse the stored class: it asks for a new one and passes the old class as `previousClass` so the new class differs.

The learning path counts a failure more widely than `lastFailureAt` does: any served attempt that left the topic not passed (`latestFailureAt` in `src/learning-flow.ts`), including one with only unknown points or with only some facets shown independently. When Start next sends the learner to a lesson for that reason, the host passes that time as `open(topic, rating, { failedAt })`, and `open` applies the same rule to it (`failedAfterClass`: later than `finishedAt`, or `createdAt` if never finished), so the lesson is never the class that came before the failure. A class written after the failure and not yet finished is resumed, not written again. A class opened by hand carries no `failedAt`.

The `classroom` request then also carries:

- `attemptRecord`: `{ topic, updatedAt, solid, improving, stuck, lastFailureAt? }`, each list capped at 8 points `{ objectiveId, depth, facet, text, seen, latestRationale? }`. The class skips `solid` points, reinforces `improving` ones briefly and spends most slides on `stuck` ones, teaching to the likely cause. It never mentions attempts, records, scores or failure counts.
- `methodsTried`: the 4 most recent methods the topic's history holds. A stuck point is retaught with methods not in it: a class with stuck points must name in `deck.reteach` the 1-3 methods its slides on those points use, and the relay rejects a `reteach` that is missing, repeats a tried method, or appears on a class without stuck points (`predict-trace` and `trace-table` count as one).
- `contrastWith: "python"` for TypeScript topics T01-T05, so the class shows the Python version beside the JavaScript one.

Every class declares `methods` (1-6 distinct values of `worked-example, predict-trace, faded-example, parsons, write-it, trace-table, whiteboard, contrast-case, analogy, smaller-steps`). Each slide except the first and the last also names its own `method`, the one teaching method the slide is built around (optional in the schema, so a class saved before slide methods existed still loads); the relay requires it on every middle slide of a new class and refuses the reply, naming the slide, when one is missing. The app builds the deck's `methods` from the slides: it is the declared list (still 1-6) followed by every slide method not already in it, in slide order, without repeats, so it may hold up to all 10 methods. A `reteach` method must be the `method` of at least one slide (`predict-trace` and `trace-table` count as one), so the reteach list names methods the slides really use. The deck record keeps `methods`, and the store keeps a per-topic history in the `methods` object store: a first class adds every method it used, a follow-up only its `reteach` methods, since only those were aimed at the stuck points. A class saved before methods existed still loads, with none. The classroom database is at version 5: version 3 added the `methods` and `sheets` (cheat sheets) stores, version 4 the `learner` store (background note and learner description) and version 5 the `detours` log; each upgrade keeps every earlier row.

## Detours and the learner description

Since 2026-12-04 every class request on the learning path also carries `pathTopics` (`[{key, name}]`, every topic on
the learner's route) and, once the route planner has run, `learnerStyle` (`{summary, works, struggles}`: how this
learner learns, written from their results across topics). When a class teaches a missing earlier skill as a short
detour, it names it in `deck.detours` (at most 3 entries of `{topic, skill, slide}`, one per earlier topic). The relay
rejects a detour into the class's own topic, a topic not in `pathTopics`, a slide id the deck lacks, or any detour
when the request has no `pathTopics`; the app keeps only detours into another path topic and appends them to the
`detours` store. The route planner counts them per topic (docs/LEARNING_PATH.md §3 and §9). With a planned route, a
class on a topic with no note starts without asking for one.

## Wire formats

`GET /api/voice/status` → `{ available: true, voiceId }` or `{ available: false, reason }`, `reason` one of
`no-key`, `keychain-error`, `no-voice`, `error`.

`POST /api/voice/speak` `{ text, voiceId? }` (1-2500 characters; `voiceId` is the class's drawn voice, at most 64
letters, digits, `_` or `-`; without it the default voice speaks) → `{ audio, mediaType: "audio/mpeg", alignment:
{ chars, starts, ends } }`. `audio` is base64; `chars[i]` is spoken from `starts[i]` to `ends[i]` seconds.

`POST /api/voice/draw` `{ gender?, avoid? }` (`gender` `female` or `male`; `avoid` at most 20 voice ids) →
`{ voiceId, gender }`, `gender` one of `female`, `male`, `neutral`.

`POST /api/voice/transcribe` `{ audio, mediaType }` (`audio` base64 of at most 6 MB, `mediaType` one of
`audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`) → `{ text }`.

Errors are JSON `{ error, code }` with status 503 and `voice-unavailable` when no key or voice, 429 and
`voice-quota` when ElevenLabs refuses for quota or rate, 503 and `voice-library-unavailable` when no voice could be
drawn, 400 for bad input, and 502 and `voice-failed` otherwise.
Provider error text is never passed on.

`classroom` payload: `{ requestId, pathTopics?, attemptRecord?, methodsTried?, contrastWith?, topic: { track, id,
name, depth, objectives: [{ id, description }] }, rating?, learnerWords?, learnerProfile?, learnerStyle?,
previousClass?: { title, opening, outline }, classroomPolicy, curriculum }` → `{ requestId, deck }`. `rating` is
sent only when there is no profile.

`topic-intake` payload: `{ requestId, topic, conversation: [{ role: "learner" | "tutor", text }], classResult?: {
title, checks: [{ prompt, goal?, verdict, answer? }], points?: [{ goal, result, response? }], dialogue?: [{ prompt,
response, feedback? }], practices?: [{ goal, prompt, response, feedback? }], observations?: [{ goal, prompt, response,
feedback? }], questions }, previous?, intakePolicy }` → `{ requestId, profile: { summary,
level, knows, demonstrated, gaps, misconceptions, focus, followUp? } }`. `followUp` is allowed only before any tutor follow-up
appears in the conversation and when there is no `classResult`; at most one pre-class question is asked. The
conversation sent is the first note plus the newest turns, at most 40.

`classroom-figure` payload: `{ requestId, figurePolicy, slide: { title, script, blocks: [{ index, text }], figure },
shows, alt }` → `{ requestId, svg, description }`. `script` keeps its `[[show N]]` marks, `blocks` are the slide's other
blocks, `figure` is the index of the block being drawn. `svg` is `""` (no figure) or one plain SVG document of at
most 16000 characters that passes `safeSvg`; the relay rejects anything else so the correction turn fixes it.

`classroom-turn` payload: `{ requestId, kind, deck: { title }, slide: { id, title, spoken, shown }, learner,
heard?, unheard?, check?, duringCheck?, history, thread?, learnerProfile?, classroomPolicy }` → `{ text, resume, resolved?, verdict? }`.
`shown` is the plain text of the blocks on screen; `history` holds at most 6 earlier `{ role: "learner" | "teacher", text }`
turns of this class, before the open question; `thread` holds the turns of the open question (at most 24) and is absent
for its first message; `duringCheck` is `{ prompt, reviewed }` when the message came during a check.

`class-plan` payload: the `classroom` payload without `classroomPolicy`, and with `previousClass` as `{ title,
outline }` (at most 40 lines: the replaced plan's point goals, or a replaced deck's slide titles) → `{ requestId,
text, plan }`. With `stream: true` the reply is NDJSON: lines of `{ text }` (the progress text so far), then
`{ answer }`.

The live routes (`scripts/live-route.mjs`), all `POST` with JSON:

| Path                | Body                                                          | Reply                                                                                             |
| ------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `/api/live/open`    | `{ requestId, classId, role, model?, effort?, instructions }` | `{ sessionId, ms }` once the session has answered READY                                           |
| `/api/live/turn`    | `{ sessionId, note }`                                         | NDJSON: `{ say: { text, tags } }`, `{ tag }`, `{ unknown }` lines, then `{ done }` or `{ error }` |
| `/api/live/abort`   | `{ sessionId }`                                               | `{ aborted }`                                                                                     |
| `/api/live/restart` | `{ sessionId, spoken }`                                       | `{ sessionId, ms }`                                                                               |
| `/api/live/close`   | `{ sessionId }` or `{ requestId }`                            | `{ closed }`                                                                                      |
| `/api/live/beat`    | `{ sessionId }`                                               | `{ ok: true }`                                                                                    |

A tag is `{ name, attrs, at, body? }` with `at` the character offset in its sentence. `done` is `{ ms, firstSayMs,
aborted, usage, costUsd }`. The same `requestId` joins the session it already opened. At most one tutor and one
opener exist (one class's tutor and, from stage 4, its opener). A new open replaces the same role's session of the
same class (a restart's close calls may arrive after its open), and an open with a new `classId` replaces both, so
a page that left uncleanly never locks the learner out; calls on a replaced session get `LIVE_REPLACED`. A refusal is `{ error, code }` (`LIVE_*`,
`WARM_*` or `CLAUDE_*` codes with fixed messages); once a turn is streaming its last line is `{ error: { code,
message } }` instead. Limits: instructions 700,000 bytes, a note 16,000, `spoken` 200,000.

## Models

| Operation           | Model and effort | Why                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `classroom`         | Opus high        | Measured knee, 2026-12-08. In a blind run of 48 classes, Sonnet xhigh scored 8.42 of 10 at $0.54 a class, Opus high 8.21 at $0.53 and Opus medium 7.66 at $0.47. Opus medium lost to Sonnet xhigh on 8 of 8 cases and is rejected. Opus high and Sonnet xhigh differ by 0.21, inside the noise, at equal cost, so Opus high stays and Sonnet xhigh is an open alternative. Evidence: [AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md). |
| `topic-intake`      | Sonnet low       | Measured knee, 2026-12-08: 8.75-8.77 of 10 on 12 cases, and no dearer setting beat it. Opus medium scored 8.33-8.46 at about 2.2 times the cost.                                                                                                                                                                                                                                                                                     |
| `classroom-figure`  | Sonnet medium    | Measured knee, 2026-12-08. See [AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md) for the evidence.                                                                                                                                                                                                                                                                                                                                      |
| `classroom-turn`    | Opus medium      | Measured knee, 2026-12-08: pooled 8.69 of 10 against 8.45 for Sonnet; Sonnet graded a fully wrong trace as partly right in 5 of 16 replies and no Opus setting did.                                                                                                                                                                                                                                                                  |
| `classroom-picture` | Haiku xhigh      | Measured knee, 2026-12-08: 9.87 of 10 over 30 answers; it never followed a misleading title or picked a watermarked image. Refusals of shop shots and identifiable people tested 2026-12-09: 44 picks, none chose either.                                                                                                                                                                                                            |
| `class-plan`        | Opus high        | Placeholder, not measured: by analogy with `classroom`, whose teaching content it writes without the narration. First test owed ([AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md)).                                                                                                                                                                                                                                                    |
| `live-tutor`        | Opus medium      | Placeholder, not measured: the warm session that speaks the class and judges check answers; the nearest measured call is `classroom-turn`. It runs outside the gateway (`LIVE_TUTOR_PROFILE` in `scripts/live-route.mjs`). First test owed.                                                                                                                                                                                          |

## What it never does

A class provides instructional evidence, not formal evidence of mastery. Decks, lesson plans, live class records,
check answers, verdicts, ratings, notes, profiles and the conversation with the tutor live only in the
`study-classroom` browser database. Class observations inform the next teaching profile but do not write the
learner's formal record or grant credit; they are never sent into `generate`, `assess` or `tutor`. A class does not
skip or reorder scheduled visits, credit a checkpoint, or
pass a tier gate; the scheduled question after a class is assessed exactly as before. A class cannot be opened while
a question is in progress.

## One-off lessons

A learner can ask for a temporary lesson on any subject in their own words, without it joining the curriculum.

- **Diagnostics.** Events go through the usual log and appear in bug reports (`quick` also appears on the class report):
  - `lesson-quick-started` {key, requestChars, knownChars, request (first 120 chars), known (first 60)};
    `lesson-quick-refused` {reason: empty | not-connected | question-open}.
  - `lesson-quick-opened` {key, lecture, resumed}; `lesson-quick-discarded` {key}.
  - `lesson-list` {count, paused, ready, preparing, finished, quick, curriculum, ms}, logged only when the counts
    change; `lesson-list-failed` {code}.
  - For every class: `live-plan-requested` {topic, quick, lecture}, `live-plan-ready` {topic, quick, points, minutes, exhibits, checks, ms, lecture},
    `live-plan-failed` {topic, quick, code (the error's own code, else its name), message (first 160 characters, keys
    and tokens redacted), aborted (cancelled by the learner rather than failed), ms, lecture}.
  - `live-paused` and `live-resumed` carry `topic` and `quick`.
  - `live-closed` {topic, quick, phase, covered, points, elapsedMs, finished, lecture} and `live-finished` {topic,
    quick, covered, points, elapsedMs, checksAnswered, lecture}: one each per class.

- The topic is built by `newQuickTopic` (`src/quick-lesson.ts`): track `OO`, id `q` plus eight base-36 characters,
  depth 1, no objectives, name = the request on one line. The shared contract is `src/lesson-cards.ts`.
- The learner's two answers are stored as the optional `quick: {request, known}` on the first class's
  `LiveClassRecord` and sent in the `class-plan` payload; later classes reuse them. The plan's points are the
  objectives; a subject too big for one class still uses `lastPart` and `later`.
- The tutor's brief (`tutorInstructions(..., {quick: true})`) says nothing of a curriculum, a path, interviews or a test.
- A one-off lesson runs no topic intake, no `onFinished` ledger or route update, offers no question and has no detours.
  A finished one replays as a recording.
- `classroomStore.listLessonCards()` returns one `LessonCard` per class row, newest activity first, for the home.
