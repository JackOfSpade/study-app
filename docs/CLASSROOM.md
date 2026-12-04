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
  in the "Tell the tutor what you know" dialog (the current tier's topics), or as the first step of a class that has
  no note yet. "Add more" appends to the note.
- **The tutor reads it.** Each save runs `topic-intake`, which turns the note into a profile:
  - a `summary` shown back to the learner;
  - a `level` from 0 to 3;
  - what they `knows`, their `gaps` and any `misconceptions`;
  - a `focus`: how to teach this learner.

  When the note is too vague to plan a class, the tutor asks one `followUp` question. Answering it re-runs the
  intake, and the tutor never asks a second one.

- **The class is tailored to it.** `classroom` receives the learner's own words (`learnerWords`) and the profile
  (`learnerProfile`). The deck opens by acknowledging what the learner already knows, bridges from it instead of
  re-teaching it, spends its slides on the gaps, confronts each misconception with a contrasting example, and aims
  its checks at the gaps. `classroom-turn` receives the profile too, so answers to a raised hand build on what the
  learner knows.
- **The profile learns from the class.** When a class finishes, `topic-intake` runs again with the class result:
  each check's prompt and verdict, plus the questions the learner asked. The updated profile shapes the next class
  ("New class") and the teacher's answers.
- **What Start next does (docs/LEARNING_PATH.md §2).** With no note on the next topic, Start next first opens the
  "Tell the tutor what you know about <topic>" dialog, and carries on once the note is read. Then it opens the class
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

**Teacher turns.** `classroom-turn` answers a raised hand (`kind: "question"`) or judges a check answer
(`kind: "check"`). The reply is `{ text, resume, verdict? }`: `text` is spoken, `resume` is `continue` or
`repeat-slide`, and `verdict` (`right`, `partly`, `not-yet`) is present exactly for a check. A `not-yet` or `partly`
reply re-teaches the missed point in `text`. When the hand interrupted narration, the request carries what had been
heard and what had not, in Interview Helper's form, and the teacher answers first, then the narration picks up from
the start of the cut sentence.

**Voice.** The relay speaks through ElevenLabs: `GET /api/voice/status`, `POST /api/voice/speak` (text to MP3 with
character timings) and `POST /api/voice/transcribe` (a recording to text, Scribe). The key is read from the macOS
login keychain, service `infinite-canvas-elevenlabs-api-key`, the same item Interview Helper uses, and never leaves
the relay. The text-to-speech model is `eleven_v4_turbo` and transcription uses `scribe_v2`, both as in Interview
Helper. `STUDY_ELEVENLABS_VOICE_ID` picks the voice; otherwise the first voice on the account labelled for
narration, conversation or education is used, then the first voice. The relay keeps the last 64 spoken clips in
memory, so replaying a slide or resuming after a pause is not billed again.

**Without a voice.** When the voice is unavailable or muted the classroom still runs: captions show the narration
and each word is timed at 390 ms (the measured speaking rate of Interview Helper's voices), so reveals and checks
keep their order.

**Controls.** Play or pause (Space), raise hand (H), back and "I know this, skip" (next slide), mute, close. A raised
hand lets the current word finish, then opens a box where the learner types or records a question. The microphone
records in the browser and is transcribed by the relay; the text can be edited before sending. A hand can also
interrupt the teacher's reply.

## Follow-up classes

A class is written once per topic and replayed, unless the learner has since failed on the topic. The host may pass `attemptRecord(topic)` (built by `buildAttemptRecord` in `src/attempt-record.ts` from the saved ledger, read-only). When its `lastFailureAt` is later than the stored class's `finishedAt` (or its `createdAt` if the class was never finished), `open` does not reuse the stored class: it asks for a new one and passes the old title as `previousTitle` so the new class differs.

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

`POST /api/voice/speak` `{ text }` (1-2500 characters) → `{ audio, mediaType: "audio/mpeg", alignment: { chars,
starts, ends } }`. `audio` is base64; `chars[i]` is spoken from `starts[i]` to `ends[i]` seconds.

`POST /api/voice/transcribe` `{ audio, mediaType }` (`audio` base64 of at most 6 MB, `mediaType` one of
`audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg`, `audio/wav`) → `{ text }`.

Errors are JSON `{ error, code }` with status 503 and `voice-unavailable` when no key or voice, 429 and
`voice-quota` when ElevenLabs refuses for quota or rate, 400 for bad input, and 502 and `voice-failed` otherwise.
Provider error text is never passed on.

`classroom` payload: `{ requestId, topic: { track, id, name, depth, objectives: [{ id, description }] }, rating?,
learnerWords?, learnerProfile?, previousTitle?, classroomPolicy, curriculum }` → `{ requestId, deck }`. `rating` is
sent only when there is no profile.

`topic-intake` payload: `{ requestId, topic, conversation: [{ role: "learner" | "tutor", text }], classResult?: {
title, checks: [{ prompt, verdict }], questions }, previous?, intakePolicy }` → `{ requestId, profile: { summary,
level, knows, gaps, misconceptions, focus, followUp? } }`. `followUp` is allowed only on a first note: never after
a tutor turn, and never with `classResult`.

`classroom-turn` payload: `{ requestId, kind, deck: { title }, slide: { id, title, spoken, shown }, learner,
heard?, unheard?, check?, history, learnerProfile?, classroomPolicy }` → `{ text, resume, verdict? }`. `shown` is the plain text of
the blocks on screen; `history` holds at most 6 earlier `{ role: "learner" | "teacher", text }` turns of this class.

## Models

| Operation        | Model and effort | Why                                                                                                                                                                |
| ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `classroom`      | Opus high        | Chosen by analogy with `lesson` (Opus high was its measured knee, 2026-11-20). Not measured for decks yet.                                                         |
| `topic-intake`   | Opus medium      | A placeholder, not measured. Reading a short note well matters more than speed, and the learner sees the result before the class starts.                           |
| `classroom-turn` | Opus low         | Adopted from Interview Helper's live main reply (Opus low, proven 2026-11-19: Sonnet low was 2.5 s faster but lost blind 22 to 43). Not measured for teaching yet. |

## What it never does

A class is never evidence. Decks, check answers, verdicts, ratings, notes, profiles and the teacher conversation live only in the
`study-classroom` browser database. They never write the learner's record, never close a gap, and are never sent
into `generate`, `assess` or `tutor`. A class does not skip or reorder scheduled visits, credit a checkpoint, or
pass a tier gate; the scheduled question after a class is assessed exactly as before. A class cannot be opened while
a question is in progress.
