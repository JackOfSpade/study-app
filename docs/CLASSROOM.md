# The classroom and telling the tutor what you know

The classroom is a narrated slide lesson on one roadmap topic. The AI teacher speaks over slides whose parts appear
when the narration reaches them, asks short check questions along the way, and can be paused or interrupted by a
raised hand at any moment. Before a class, the learner tells the tutor in their own words what they already know about
the topic. The class is tailored to that, and topics they do not know are taught before their scheduled question
instead of after it.

Much of the voice and timing behaviour is adopted from Interview Helper's practice call
(`interview-helper/docs/interview-practice-call.md`): control marks take effect when playback reaches their place,
positions are matched on letters and digits only, an interrupted voice stops at the end of the word being said, and
the teacher is told what was heard and what was not.

## Why

Diagnosing every objective before any teaching meant 100+ cold probes. A probe on a topic the learner already knows
confirms what they could have said in seconds. A probe on a topic they have never learned is a struggle that teaches
nothing until the repair phase. Free-text self-assessment plus teaching first turns the scheduled question into the check that
follows teaching. The pinned roadmap still requires every scheduled visit, and nothing here bypasses a tier gate or
changes the ledger: see "What it never does".

## Telling the tutor what you know

Self-assessment is free text, as with a real tutor, instead of a four-level rating (changed 2026-12-02).

- **The note.** For each topic the learner can write what they already know and what they don't, for example "I
  know what a binary tree is but I don't know how to sort it." They write it in the topic's panel on the skill map,
  in the topic question dialog (the current tier's topics), or as the first step of a class that has
  no note yet. Both ask a natural, per-topic question from `src/topic-questions.ts` (a short question plus a plain
  paragraph on what the topic covers) and offer "Continue" and "This is all new to me". "Add more" appends to the
  note.
- **The tutor reads it.** Each save runs `topic-intake`, which turns the note into a profile:
  - a `summary` shown back to the learner;
  - a `level` from 0 to 3;
  - what they `knows`, their `gaps` and any `misconceptions`;
  - a `focus`: how to teach this learner.

  When the note is too vague to plan a class, the tutor asks one `followUp` question. Answering it re-runs the
  intake, and the tutor never asks a second one.

- **The class is tailored to it.** `classroom` receives the learner's own words (`learnerWords`) and the profile
  (`learnerProfile`). Early on, where it fits the flow the model chooses, the deck acknowledges what the learner already knows, bridges from it instead of
  re-teaching it, spends its slides on the gaps, confronts each misconception with a contrasting example, and aims
  its checks at the gaps. `classroom-turn` receives the profile too, so answers to a raised hand build on what the
  learner knows.
- **The profile learns from the class.** When a class finishes, `topic-intake` runs again with the class result:
  each check's prompt and verdict, plus the questions the learner asked. The updated profile shapes the next class
  ("Regenerate class") and the teacher's answers.
- **What Start next does (docs/LEARNING_PATH.md §2).** With no note on the next topic, Start next first opens the
  topic's own question dialog (heading from `src/topic-questions.ts`; "Continue" or "This is all new to me"), and
  carries on once the note is read. Then it opens the class
  directly, or goes straight to the question when the tutor read the note as interview-ready (level 3, a test-out),
  for a review, or when the topic's class was finished after its latest failed attempt. A failed attempt after the
  class brings a new class back. A milestone problem never asks for a note and starts as a test. Without the
  classroom capability the question starts directly. The "Learn it first" card is gone.
- **Legacy ratings.** Ratings saved by the earlier four-button control are still read: they are shown on the topic
  as "Earlier you rated this", used for triage when there is no profile, and sent as `rating` only when there is no
  profile.
- **Storage and isolation.** Notes, profiles and class results live only in the classroom database (`notes`, beside
  `decks` and `ratings`). They are never part of the learner's save, never evidence, and never sent into
  `generate`, `assess` or `tutor`. A self-report is something to teach from, never proof of mastery.

## The classroom

**Deck.** The `classroom` operation returns a deck (`scripts/lib/classroom-schema.mjs`, types in `.d.mts`):

```text
{ v: 1, title, summary, minutes, slides: [ { id, title, blocks, script, check? } ] }
```

- `blocks` are lesson blocks (`prose`, `callout`, `code`, `board`, `table`, `steps`), validated by the lesson
  schema's own block rules and drawn by the lesson renderer. A slide may have no blocks (a title slide).
- `script` is the spoken narration in plain speech. `[[show N]]` marks where block N (0-based) appears. Every block
  index appears exactly once, in increasing order. Words before the first mark are spoken over the title alone.
- `check` is an optional question the teacher asks after the slide's narration: `{ kind: "short", prompt, answer }`
  or `{ kind: "choice", prompt, options, correctId, answer }`. `answer` is what a good answer says; it is shown to
  the learner only after they answer or skip.

**Preparing.** While the deck is written the classroom shows its steps (what the learner knows, planning, the slide
being written, checking), an elapsed clock and, after 45 seconds, a note that a class can take minutes. With Claude CLI
the reply streams, and `src/classroom-progress.ts` reads the class title and each slide title from the partial JSON;
other providers stay on "planning" until the reply arrives. Only a change of step is announced to screen readers.

**Cancel.** The preparing screen has a Cancel button. It ends the request that is writing the class (the relay stops
Claude when the request closes) and the figure pass, and lets go of any photos already stored for the class. When the
class was replacing one (Regenerate class, or a new class after a failure), the old class is put back and opens again
where it was left; with no class to go back to, the classroom closes. Closing the classroom while a class is being
written ends the request the same way.

Two lines help a long wait feel alive, both borrowed from Interview Helper's run status (`claudeJobProgress.js`):

- **Last heard from Claude.** Once text has started to stream, a line under the clock says "Last heard from Claude 8s
  ago" and counts up every second from the moment the last streamed text arrived. After 120 seconds without anything
  it turns amber and a note says Claude has gone quiet, that a long think is normal and that the learner can keep
  waiting or close the screen and try again; screen readers are told once, when the silence begins. The line is not
  shown before the first text (other providers do not stream), nor while figures are drawn or the class is being
  checked, which are quiet by nature. The wording and the 120 second limit are in `heardLine` and `QUIET_AFTER_MS`.
- **A correction round.** When the relay throws a draft away and asks Claude again to fix its problems, it streams an
  empty text to start over. If text had already arrived, the steps do not go back to "Claude is planning the class":
  the writing step reads "Fixing a few problems Claude found in its first draft", the class title already seen stays,
  and the step goes back to naming slides once the rewrite reaches its first one. A reset before any text is only the
  start and changes nothing (`followStream` in `src/classroom-progress.ts`).

**The finished class.** When the last slide is done, the screen (`showFinished` in `src/classroom.ts`, content from
the pure `summariseFinish` in `src/classroom-finish.ts`, shaped after Interview Helper's ended screen and replay
overview) has a short warm sentence about how it went, the tally of checks (right, partly right, not yet, skipped),
a "Work on first" list and "Questions you asked". "Work on first" holds up to 4 checks, those marked not yet first
and then partly right ones, each with the title of the slide it came from, its question and how it went. Right and
skipped checks are not listed, and the list is left out when there is nothing to work on. "Questions you asked" is
what the learner raised their hand to ask, once each, up to 6. The actions are "Take the question now" (when the
host offers it, as before), "Replay the class" (starts the same class again from its first slide with the checks
cleared, as "Start over" does) and "Close". It reads only what the class already holds: no score, no new request, and
nothing written to the learner's record.

**Figures drawn for the class.** The class writer does not draw free-form pictures. Values on one scale (a timeline, a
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

**Photos found for the class.** When a real photograph of a real thing helps (a machine, a piece of hardware, a place,
a historic artefact), the class writer may add a `photo` block: `alt`, `search` (2 to 6 plain words), `shows` (what
the photo must show) and an optional `caption`. At most 2 per class. Never for numbers, labels, structure or steps
(those are board or svg), and never for identifiable people, logos, screenshots or text. The class must make sense
without the photo. The same pass as the figures (`src/classroom-figures.ts`) finds each photo with its own request to
`POST /api/classroom/picture` (`pictureRequest` in `src/bridge-client.ts`), at the same time as the drawings and inside
a shared 120 second budget (the pass keeps 90 seconds when the class has no photo). The app server searches the web
(Parallel's image search) and Wikimedia Commons, downloads the candidates, and asks Claude (`classroom-picture`) to
pick the one photo that fits, or none. The reply is the photo's bytes, its size, one or two plain sentences on what it
shows (given to the teacher as part of the slide's shown text) and, for Commons, the credit line. A photo that is not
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

**Teacher turns.** `classroom-turn` answers a message from the learner (`kind: "question"`) or judges a check answer
(`kind: "check"`). The reply is `{ text, resume, resolved?, verdict? }`: `text` is spoken, `resume` is `continue` or
`repeat-slide`, `verdict` (`right`, `partly`, `not-yet`) is present exactly for a check, and `resolved` (a boolean) is
present exactly for a question. A `not-yet` or `partly` reply re-teaches the missed point in `text`. When the
learner's message stopped narration, the request carries what had been heard and what had not, in Interview Helper's
form, and the teacher answers first, then the narration picks up from the start of the cut sentence. Every reply is
spoken in the class's own voice (silent only when the learner muted the class or the voice is unavailable). The reply
that resolves a question is written as a spoken bridge: a brief acknowledgement that ties what was just discussed to
the point the narration is about to continue with, varied each time, so the class flows on as one conversation.

**Pacing.** The tutor voice runs at speed 0.88 (about 135 words a minute, near a lecturer explaining new material),
and the learner's speed control scales it further. After each slide's narration the player leaves a short beat before
the next slide (`settleMs` in `src/classroom-player.ts`: 1.2 s, plus 0.5 s for each code block or figure up to three,
divided by the playback speed). The long, active pauses are the checks, and the class prompt asks the writer to end a
slide by inviting the learner to do something with the idea where that helps, never to pad the script.

**Chat, mic and holding until resolved.** The side panel is a chat (after Interview Helper's call chat) that is
visible and usable all the time, in every phase except "finished": a scrolling transcript (`aria-live="polite"`, text
selectable, newest turn kept in view, learner turns "You", teacher turns "Teacher") above a message box. Typing never
pauses the class. Enter sends, Shift+Enter adds a line, an input-method Enter never sends, the box grows with its text
(a grip above it resizes it: drag, arrow keys, double-click or Home to reset; the height is kept in
`study:classroom-box-height`), the limit is 2000 characters with a counter from 1800, and the draft survives phase
changes. The box is read-only, not disabled, while a message is in flight, so it keeps its focus.

- **Sending at any time.** A message sent while the class plays or the teacher speaks acts as a raised hand: the
  speech stops at the end of the current sentence (the heard/unheard split above), then the question is answered. A
  message sent while stopped is answered at once; one sent while a slide loads or a check answer is being judged waits
  for that to finish. A message sent during a check (`check`, `judging`, `review`) is a question about the slide: the
  teacher's speech stops, the request carries `duringCheck: { prompt, reviewed }` (never the check's answer), the
  reply is spoken as an aside, and the check stays open as it was. If a send fails the text goes back into the box
  with an error line (`Player.ask` resolves `false`); nothing typed is lost.
- **The class mic is always listening, with a Mute button.** When the voice is on, the microphone opens as the class
  does (unless the learner muted it: `localStorage` `study:classroom-mic-muted`, default unmuted, kept across
  classes) and anything the learner says is taken as a question, like a call. `getUserMedia` asks for echo
  cancellation, noise suppression and automatic gain. A voice-activity finder (`src/classroom-listen.ts`, pure and
  unit-tested; `src/classroom-mic.ts` is the Web Audio glue) reads 20 ms frames, keeps an adaptive noise floor, needs
  about 250 ms above `floor + 10 dB` to start, ends after 1.2 s below (a little lower bar once speaking, so a pause
  between words does not cut it), drops anything under 400 ms and cuts at 60 s. While the class audio plays the bar is
  6 dB higher and the start takes 400 ms, so the teacher's own voice is not taken for a question, but speaking
  clearly over it still gets through. Audio choice: the mic is read as raw samples, ~300 ms of pre-roll is kept in a
  ring buffer, and each utterance is written as a mono 16 kHz WAV (`audio/wav`), which the existing
  `/api/voice/transcribe` route accepts; no MediaRecorder container is involved, so every cut is a valid file.
  On confirmed speech the hand goes up (the class stops at the end of the sentence) and the chat shows "Listening…";
  at the end the clip is transcribed (one at a time, in order) and sent as the learner's message, the same path as a
  typed send, including the hold until resolved. The box is never touched: a typed draft stays, and a spoken message
  that cannot be sent goes back into the box after it. An empty or failed transcription shows "Sorry, I didn't catch
  that — say it again or type it." and lowers a hand the mic raised, unless something else is pending. Speaking during
  a check is a chat question like any other: the check stays open and its answer is not revealed. The mute button
  (next to Raise hand, icon and label, `aria-pressed`, "Mute microphone"/"Unmute microphone", key M while not typing)
  releases the microphone entirely (every track stopped, the audio context closed): nothing is recorded or sent. The
  detector can also run locally while muted only to show "Are you talking? Your mic is off. Unmute to speak." for
  four seconds (`monitorWhileMuted` in `createMic`, off in the app: the browser's recording light goes off on mute).
  The mic is also released when the class closes or finishes and while the page is hidden. A chip shows plain words:
  Listening, Hearing you…, Mic muted, Microphone unavailable. If the microphone is refused or missing the chip and a
  note say "Microphone unavailable — you can still type." and the chat works as before. With the voice off there is
  no mic button at all. Audio goes only to the local transcribe route (ElevenLabs) and is never stored.
- **Raise hand (H) is "stop and wait for me".** It stops the tutor at the end of the sentence (a check's speech stops
  at once), focuses the box and waits, with no timeout; nothing is sent. Lowering it (the Lower hand button, H again, or
  Esc while the box is empty) resumes the class as before, keeping the draft. Esc in the box never opens the app menu.
- **Hold until resolved.** A question reply carries `resolved`. `false` (the usual answer to a new question) ends
  `text` with a short check of understanding and the player stays stopped (phase `asking`, `PlayerState.thread` true,
  status "Waiting for you", box focused, mic ready; in a check the check stays open and `PlayerState.waiting` is
  set). The class resumes only after a later reply with `resolved: true` (the learner confirmed in their own words, even
  without answering the follow-up, answered it correctly or asked to move on; also straight away for "ok" or a remark;
  a hedged "I think so?" keeps the question open): that reply is a brief spoken bridge into what comes next, then
  `resume` applies
  (`continue` from the cut sentence, or `repeat-slide`). While `thread` is open the timeline, back, skip, Next, Lower
  hand and a check's answer, Skip and Continue are closed, and Play cannot resume past it. The turns of the open
  question go in the request as `payload.thread` (at most `CLASSROOM_LIMITS.thread`, 24); `payload.history` holds the
  turns before it (at most 6). Only the message that opens a question is listed under "Questions you asked" and marks
  the timeline. `acceptTeacherReply` and the relay validator require `resolved` for a question and refuse it for a
  check.

**Voice.** The relay speaks through ElevenLabs: `GET /api/voice/status`, `POST /api/voice/speak` (text to MP3 with
character timings) and `POST /api/voice/transcribe` (a recording to text, Scribe). The key is read from the macOS
login keychain, service `infinite-canvas-elevenlabs-api-key`, the same item Interview Helper uses, and never leaves
the relay. The text-to-speech model is `eleven_v4_turbo` and transcription uses `scribe_v2`, both as in Interview
Helper. The relay keeps the last 64 spoken clips in memory, so replaying a slide or resuming after a pause is not
billed again.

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
warmed voice took 0.3 to 0.4 s: right after the warm-up, 4 minutes later, 6 minutes after that, and (a second voice) after 9 minutes of silence. The class record keeps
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

**Without a voice.** When the voice is unavailable or muted the classroom still runs, silently (the classroom
shows no captions; the slides and the conversation panel carry the class): each word of the narration is timed at 440 ms (Interview Helper's measured 390 ms at voice speed 1, slowed to the tutor's default speed of 0.88), so reveals and checks
keep their order.

**Controls.** Play or pause (Space), raise hand (H), back and "I know this, skip" (next slide), mute, close. A raised
hand lets the current word finish, then waits for the learner (see "Chat, mic and holding until resolved"). The
microphone listens in the browser and each thing the learner says is transcribed by the relay and sent as a question
(see "Chat, mic and holding until resolved"); mute it with the Mute button or M. A hand can also interrupt the
teacher's reply.

**Remembered choices.** The browser keeps two settings in `localStorage`, shared by every class and never part of
the learner's save: `study:classroom-speed` is the playback speed picked on the speed control (one of 0.75, 1, 1.25,
1.5 or 2; anything else reads as 1) and `study:classroom-side-width` is the width in pixels of the conversation panel
after it is dragged or moved with the arrow keys (at least 280, and always leaving 420 for the slide; double-click the
edge to go back to the default of 360, which removes the key). If storage is missing or full the choice lasts for that
class only.

The **timeline** replaces the old row of slide dots. A `role="slider"` element ("Class timeline", with
`aria-valuemin/max/now` and an `aria-valuetext` like "1:20 of 6:05, Slide 3: Loops") spans the whole class, next to
a "1:20 / 6:05" time label. It draws one block per slide (left and width in proportion to the slide's duration, a
2px gap), coloured by teaching stage: no method (opening, recap) slate; worked-example, whiteboard and analogy blue;
predict-trace and trace-table violet; faded-example, parsons and smaller-steps amber; write-it emerald;
contrast-case teal. The narration before a slide's first reveal is drawn lighter and the rest solid; the current
slide has a white ring. Above the blocks, ticks mark the end of every slide with a check (white until answered, then
green for right, amber for partly, red for not yet, grey for skipped) and the start of each detour slide. A white
playhead with a round knob shows the position. Hovering or dragging shows a dark bubble with the slide title (or
"Check" / "Detour: skill" within 6px of a tick), the stage and the time, clamped inside the slider. Pressing the
pointer starts a drag that does not move the playhead back while it lasts; releasing seeks once (a cancelled
pointer seeks to the last drag position). Keyboard: ArrowLeft / ArrowRight seek -5s / +5s, PageUp / PageDown go to
the previous / next slide start, Home / End to the class start / end. The position maths lives in
`src/classroom-typing.ts` (unit-tested). A slide's duration is estimated from its spoken words at 440 ms a word
until its narration is loaded, then it is the real clip length (`PlayerState.slideDurations`; `time` is the position
in the current slide). A seek calls `player.seek(slide, sec)`. Seeking to another slide behaves like `goTo` but starts at `sec`
with earlier blocks revealed; on the current slide it repositions without reloading (staying paused if paused), and
it is ignored while a check, raised hand, question or teacher reply is open, and every seek is ignored while a question is unresolved. `goTo(i)` is `seek(i, 0)`.

**Synced line reveal.** The narration between a block's `[[show N]]` mark and the next mark (or the end) is the block's
span (`PlayerState.revealAt` per block and `narrationEnd` for the current slide). A code block keeps its full layout,
but lines not yet reached by the narration are `visibility: hidden`, so the slide does not jump as it builds. Lines
appear one at a time across the span, with the last line visible by 90% of it; the line being introduced gets
`is-revealing`. A code block with `builds: true` replaces the previous code block on the slide; the lines it shares with that block
(matched as a longest common subsequence of lines, `newLineIndexes`) are on screen at once and only its new lines are
revealed in sequence; seeking before its reveal shows the earlier block again. A steps figure advances its frame evenly across
its span (`goStep`); its own prev/next buttons still work while paused. All of it is a function of the slide time, so
pause, seek and back just work. The block being narrated has `is-current` (accent border) and blocks whose span is
over are dimmed to about 55%, except while a check is open.

The **layout** is full-page: the class fills the window below the app's floating buttons, with a slim top bar (title,
location, quiet "Start over" / "Regenerate class" buttons, close), a large dark stage, and a control bar under it (icon
buttons, the timeline, the time, mute, and the accent "Raise hand" pill). The conversation panel is a 360px right-hand
panel, always shown, with the conversation, any open check and the message box.

The **location** line ("Python · Topic 3 of 12 · Loops", or "Python · Loops" for a topic off the learner's path) is
shown in the top bar and on the preparing, message and finished screens.

**Regenerate (dev).** Only under the Vite dev server, the top bar also has "Regenerate (dev)", which discards the
stored class for the topic and writes it again from scratch with the current prompts (no previous class). "Regenerate class"
writes a new class on the same topic that must differ from the one just taken: it sends `previousClass` (the old
title, its opening narration without marks, at most 600 characters, and its slide titles), and the prompt asks for a
different opening, angle, flow, examples and title rather than a rewording. Nothing in a class is fixed text: the
opening, the order of teaching steps and the close are all the model's choice for the topic and learner.

## Follow-up classes

A class is written once per topic and replayed, unless the learner has since failed on the topic. The host may pass `attemptRecord(topic)` (built by `buildAttemptRecord` in `src/attempt-record.ts` from the saved ledger, read-only). When its `lastFailureAt` is later than the stored class's `finishedAt` (or its `createdAt` if the class was never finished), `open` does not reuse the stored class: it asks for a new one and passes the old class as `previousClass` so the new class differs.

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
title, checks: [{ prompt, verdict }], questions }, previous?, intakePolicy }` → `{ requestId, profile: { summary,
level, knows, gaps, misconceptions, focus, followUp? } }`. `followUp` is allowed only on a first note: never after
a tutor turn, and never with `classResult`.

`classroom-figure` payload: `{ requestId, figurePolicy, slide: { title, script, blocks: [{ index, text }], figure },
shows, alt }` → `{ requestId, svg, description }`. `script` keeps its `[[show N]]` marks, `blocks` are the slide's other
blocks, `figure` is the index of the block being drawn. `svg` is `""` (no figure) or one plain SVG document of at
most 16000 characters that passes `safeSvg`; the relay rejects anything else so the correction turn fixes it.

`classroom-turn` payload: `{ requestId, kind, deck: { title }, slide: { id, title, spoken, shown }, learner,
heard?, unheard?, check?, duringCheck?, history, thread?, learnerProfile?, classroomPolicy }` → `{ text, resume, resolved?, verdict? }`.
`shown` is the plain text of the blocks on screen; `history` holds at most 6 earlier `{ role: "learner" | "teacher", text }`
turns of this class, before the open question; `thread` holds the turns of the open question (at most 24) and is absent
for its first message; `duringCheck` is `{ prompt, reviewed }` when the message came during a check.

## Models

| Operation           | Model and effort | Why                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `classroom`         | Opus high        | Measured knee, 2026-12-08. In a blind run of 48 classes, Sonnet xhigh scored 8.42 of 10 at $0.54 a class, Opus high 8.21 at $0.53 and Opus medium 7.66 at $0.47. Opus medium lost to Sonnet xhigh on 8 of 8 cases and is rejected. Opus high and Sonnet xhigh differ by 0.21, inside the noise, at equal cost, so Opus high stays and Sonnet xhigh is an open alternative. Evidence: [AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md). |
| `topic-intake`      | Sonnet low       | Measured knee, 2026-12-08: 8.75-8.77 of 10 on 12 cases, and no dearer setting beat it. Opus medium scored 8.33-8.46 at about 2.2 times the cost.                                                                                                                                                                                                                                                                                     |
| `classroom-figure`  | Sonnet medium    | Measured knee, 2026-12-08. See [AI_MODEL_SELECTION.md](AI_MODEL_SELECTION.md) for the evidence.                                                                                                                                                                                                                                                                                                                                      |
| `classroom-turn`    | Opus medium      | Measured knee, 2026-12-08: pooled 8.69 of 10 against 8.45 for Sonnet; Sonnet graded a fully wrong trace as partly right in 5 of 16 replies and no Opus setting did.                                                                                                                                                                                                                                                                  |
| `classroom-picture` | Haiku xhigh      | Measured knee, 2026-12-08: 9.87 of 10 over 30 answers; it never followed a misleading title or picked a watermarked image.                                                                                                                                                                                                                                                                                                           |

## What it never does

A class is never evidence. Decks, check answers, verdicts, ratings, notes, profiles and the teacher conversation live only in the
`study-classroom` browser database. They never write the learner's record, never close a gap, and are never sent
into `generate`, `assess` or `tutor`. A class does not skip or reorder scheduled visits, credit a checkpoint, or
pass a tier gate; the scheduled question after a class is assessed exactly as before. A class cannot be opened while
a question is in progress.
