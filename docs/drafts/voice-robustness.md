# Voice robustness (research Part C3, rules R7.x): status of the eight items

Audited against the code on this branch. Status is one of: already done, done now, not possible (with the blocker).
`src/live-class.ts` was not edited; the calls it must make are listed at the end.

## 1. Keep the recognition socket fed — already done, interval shortened now

`scripts/lib/eleven-listen.mjs` arms a keep-alive timer when the session starts and after every frame sent
(`stayOpen`), and sends 0.1 s of silence when it fires, so the service's 15 s no-message close cannot happen while the
bridge holds the socket. Done now: the default `keepAliveMs` went from 10 s to 5 s ("every few seconds"). The route
(`scripts/listen-route.mjs`) keeps the session alive while its events are read. Test: `tests/eleven-listen.test.mjs`,
"a socket is fed audio or silence at least every few seconds for a whole session" (fake socket, fake timers, ten quiet
minutes, a frame at every beat).

## 2. The app decides when a turn ends — done now

`src/live-listen.ts`: `createTurnJoiner({onTurn, silenceMs?})` joins committed segments (`addSegment`) into one turn
and ends it only after the silence threshold with no speech (`speechStarted()` cancels the wait).
`TURN_SILENCE_SHORT_MS` = 1500 (short answers, chat), `TURN_SILENCE_REASONING_MS` = 3000 (reasoning checks).
`setSilenceMs(ms)` is the per-check parameter. A joined text that `looksCutOff` (ends on "and", "the", a comma, an
ellipsis ...) gets one more wait of the same length, so a single cut-off voice-activity commit is never graded alone.
Tests in `tests/live-listen.test.ts` (fake timers).

## 3. TTS alignment offsets — done now

`scripts/lib/eleven-voice.mjs`: `readAlignmentChunk` parses both spellings (`charStartTimesMs`/`char_start_times_ms`,
`charDurationsMs`/`char_durations_ms`, `isFinal`/`is_final`); `createAlignmentAccumulator` adds a running offset (the end
of everything before) to each chunk's times and returns seconds; `charsSpokenBy(alignment, seconds)` gives the cut for
truncating context at a barge-in. Client side: `LiveClip.chunks` and `mergeAlignmentChunks` in `src/live-player.ts`
apply the same offset, so tag (mark) times come from the clip's own clock. The current bridge route uses the
non-streaming `with-timestamps` call (one chunk, no restart), so nothing changes for it. Tests: two-chunk fixtures in
`tests/eleven-voice.test.mjs` and `tests/live-player.test.ts`.

## 4. TTS input normaliser — done now

`scripts/lib/tts-normalise.mjs` `normaliseForSpeech` replaces backticks, operators, brackets, slices, f-strings,
decorators and dunder names with short spoken forms ("x slice 1 to 3", "dunder init", "an f-string"), and
`createElevenVoice().speak` applies it before the request (and the cache key). `RAW_CODE_CHARACTERS` is the set that must
never survive. Corpus test: `tests/tts-normalise.test.mjs`. Note: the alignment returned then belongs to the spoken
text, not the written one; the player maps alignment to text by words, which tolerates the difference, but a mark placed
on a code token is timed at the spoken form.

## 5. Keyterm biasing — done now

`buildKeyterms({title, text, terms, max})` in `scripts/lib/eleven-listen.mjs`: pure, plain-text arguments. Named `terms`
first, then code-like identifiers found in the text; default 50, hard 100 terms and 1,000 characters, 50 characters and 5
words per term, case-insensitive dedupe. Wiring: listener `updateKeyterms(list)` sends `{message_type:
"update_keyterms", keyterms}` when the socket is open and again on a reopened socket; route `POST /api/listen/keyterms
{sessionId, keyterms}`; client `LISTEN_WIRE.keytermsPath`, `ListenTransport.keyterms`, `LiveListen.setKeyterms(terms)`.
The `update_keyterms` message name follows the research note; it was not checked against the live service (no network).
Tests: `tests/eleven-listen.test.mjs`, `tests/listen-route.test.mjs`, `tests/live-listen.test.ts`.

## 6. Barge-in duck then confirm; echo filter — done now

`createBargeIn` in `src/live-listen.ts`: after 300 ms of speech that is not echo the tutor is ducked to 20 %
(`player.duck()`, via `LiveAudio.setVolume`, implemented in `src/live-audio.ts`); it is stopped once 2 or more words
that are not echo are recognised, or after 0.8 s of speech; otherwise the volume is restored when the speech ends or
1.5 s after the duck. `filterEcho(heard, tutorText)` removes runs of two or more words (or a whole short text) that
occur in the tutor's recent words. Tests in `tests/live-listen.test.ts` and `tests/live-player.test.ts`.

## 7. Fallback — mostly already done; two parts done now

- TTS fails or audio is blocked: already done. The player makes the sentence silent, keeps its timing and goes on
  (`failures`, `lastFailure`, `silent` in its state); now covered by a test. The view must show `silent` sentences as text.
- Resume the AudioContext on the first gesture: done now, `resumeOnGesture` in `src/live-audio.ts` (the elements the class
  plays through are resumed by their own `play()`; the helper is for any AudioContext, and retries on a refused resume).
- TTS socket keep-alive: not needed now, since the bridge uses HTTP `with-timestamps`, no TTS socket. Done now as
  ready-made pieces for when a socket is used: `ttsSocketQuery()` = `inactivity_timeout=180`, `TTS_KEEPALIVE_MESSAGE` (a
  single space), `TTS_KEEPALIVE_MS` = 15 s.

## 8. Word-timed marks — done now

`src/live-marks.ts` has no scheduler (it builds strokes; the scheduling is in `src/live-class.ts`, not edited). Done now:
`markStartTime({wordStartMs, leadMs?, requestedStartMs?}, log?)`. Lead is 150 to 400 ms (default 250); a requested start
is never more than 1,000 ms before the word and never after it; each clamp is reported to `log`
(default `console.warn`). Tests in `tests/live-marks.test.ts`.

## Calls the controller (`src/live-class.ts`) must make

- Create `createTurnJoiner({onTurn: grade})`; feed `addSegment(final)` from `LiveListen.onFinal`; call
  `speechStarted()` from the mic's speech start; before each check `setSilenceMs(TURN_SILENCE_REASONING_MS)` for a
  reasoning check, `TURN_SILENCE_SHORT_MS` otherwise.
- At each section boundary: `listen.setKeyterms(buildKeyterms(...))` on the bridge side, or pass the plain terms (the
  bridge trims to the limits).
- `createBargeIn({duck: player.duck, restore: player.unduck, stop: handleStop, tutorText: player.spokenSoFar})`; feed
  `speechStart`, `partial` and `speechEnd` from the mic.
- When scheduling a mark: `markStartTime({wordStartMs}).startMs`.
- Call `resumeOnGesture(context)` where an AudioContext is created.

## Not run

The four bridge suites that bind a loopback port (`listen-route`, `voice-route`) could not run in the worker sandbox
(EPERM on listen); `eleven-listen` and `eleven-voice` suites ran and passed.
