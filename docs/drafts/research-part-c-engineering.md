Part C. Engineering problems
Each item says what the evidence or documentation shows, what to check in your code, and ends with a recommendation and an effort estimate. Effort figures are my estimates for one developer who knows the codebase; I have not seen the code.
C1. The save is too big for localStorage
What is known
	•	Browsers give localStorage about 5 MiB per origin (counted in UTF-16 characters in most engines, so a JSON string of 2.5 million characters can already fill it). Writing past it throws QuotaExceededError, which code often leaves uncaught, so the save silently fails (MDN, Storage quotas and eviction criteria).
	•	IndexedDB gets a share of disk measured in gigabytes, takes structured data and Blobs, and its transactions are atomic per transaction (MDN; W3C Indexed Database API 3.0).
	•	Safari deletes all script-writable storage (localStorage and IndexedDB) for a site after 7 days of Safari use without a visit, unless the site is a Home Screen web app (WebKit blog, "Full Third-Party Cookie Blocking and More", 2020). navigator.storage.persist() asks the browser not to evict; Chrome grants it by heuristics, Firefox asks the user, Safari honours it in newer versions (MDN, StorageManager.persist). Treat browser storage as a cache, not the record.
	•	CompressionStream('gzip') is built into all current browsers; JSON class transcripts usually compress 5 to 10 times (my estimate, not measured on your data).
Design
	•	Today: keep only a small pointer in localStorage (about 200 bytes: current class id, schema version, last save time) and wrap every setItem in try/catch so a failure is shown, never swallowed.
	•	Split the record: one IndexedDB store of parts (plan, transcript chunks, board state, verdicts, rechecks), each part a separate row keyed by class id and part name, so one save rewrites only what changed.
	•	Manifest: a manifest row with schemaVersion: 2, the list of parts and a SHA-256 of each part. A load checks the hashes; a mismatch loads the last good copy and says so.
	•	Do the heavy work off the main thread: serialise, compress and hash in a Worker, then open a short readwrite transaction that only puts the finished bytes and the manifest. IndexedDB transactions auto-commit when they go idle, so no await on compression may sit inside them.
	•	Local disk bridge as the record: your local bridge writes each save to disk with write-to-temp then rename (atomic on the same file system), and keeps the last N copies. On load, take the newest valid copy from either place.
	•	Ask for persistence after the first successful save, and call navigator.storage.estimate() at start; warn when usage passes 80% of quota.
	•	One writer: use the Web Locks API (navigator.locks.request) so two tabs never save at once.
Migration (v1 localStorage blob to v2) 0. Back up: on first start of the new build, copy the raw v1 string to the bridge as a file before touching anything.
	•	Read and parse v1; if parsing fails, stop and keep v1.
	•	Split into parts and write them with the manifest.
	•	Read back and compare hashes and counts with v1.
	•	Only then switch the pointer to v2.
	•	Keep v1 untouched for at least 14 days or 10 launches.
	•	Delete v1 only after that, and only if v2 has loaded cleanly since.
	•	Never run migration during a live class.
Origin risk: storage belongs to the exact origin (scheme, host and port). Moving from localhost:5173 to 127.0.0.1:5173, or changing the port, shows an empty app. Pin the origin, and let the bridge restore from disk if the browser copy is missing.
What to check in the code: every storage write path; whether errors are caught; whether anything awaits inside a transaction; which origin the app runs on; whether two tabs can save at once.
Recommendation: ship the pointer and try/catch today; then move to split IndexedDB parts with a manifest, and make the bridge's disk copy the record. Effort: half a day for the stopgap; 3 to 5 days for the full change with migration and tests.
C2. Preparing a class takes too long
What is known
	•	Time to a finished plan is roughly time to first token plus output tokens divided by output speed. Independent measurements for Opus 5.5 put output speed at about 107 to 114 tokens per second, and time to first token, which includes thinking, at about 6.5 s (low effort), 19 s (medium), 39 s (high) and 103 s (extra high) on Artificial Analysis's benchmark prompts. Your prompts will differ.
	•	At those speeds, 33,000 output tokens at high effort take about 39 s + 33,000 / 110 ≈ 5.6 minutes, which matches your complaint. The output length, not the model, is the main cost.
	•	Check the model and price. The $0.97 per class you quote fits Opus 5 or 4.x prices, not Opus 5.5 as listed in Anthropic's pricing documentation when I read it ($4 input and $20 output per million tokens; fast mode $8 and $40; cache reads 0.05 times input). Either the app is not on the model you think, or my reading of the price page is off. Log the model field of each response to settle it.
	•	Prompt caching cuts the cost and time of a repeated long prefix; check cache_read_input_tokens in responses to see it working. The Message Batches API costs half but can take up to 24 hours (usually much less), so it suits classes prepared ahead, not on demand (Anthropic documentation).
	•	Waiting feels shorter when progress is visible and honest. Myers (CHI 1985) found people prefer progress indicators; Harrison et al. (UIST 2007; CHI 2010) found that bars which speed up near the end feel faster; Maister (1985) argues uncertain and unexplained waits feel longest. These are perception findings, mostly small lab studies.
Design: a staged pipeline
	•	Start teaching before the plan is finished. The first minute is a warm-up that needs no plan: two or three due rechecks (C6) or a prequestion on the topic.
	•	Skeleton first, at low effort and streamed: points, order and check ids, about 1,000 to 2,000 tokens, ready in roughly 30 to 35 s.
	•	Sections in parallel: one call per section at medium effort, all at once, each 2,000 to 4,000 tokens; wall time is the slowest section, about 1.5 to 2 minutes.
	•	Exhibits and walkthroughs (Part B schema) generated per section as soon as its text exists, run in the sandbox.
	•	Review in the background: a per-section check while earlier sections are being taught; fixes are swapped in before that section starts.
	•	Trim the output: aim for 8,000 to 12,000 tokens per class in total by dropping prose the tutor never says. This target is my estimate, not measured.
	•	Cache the shared prefix (system prompt, rules, learner profile) and keep it warm.
	•	Prepare the next class ahead when the current one ends, with the Batch API at half price when there is no rush.
	•	Fast mode only for the skeleton, if the extra cost is acceptable to you.
Regenerate class UI: show stages by name (Outline, Sections 3 of 5, Figures, Checking), an estimate based on your own past runs, and a Cancel button. Never show a fake bar.
What to check in the code: the model id and effort sent; whether thinking is on and its budget; output token counts per call; whether calls run in series; whether caching is set and hit.
Recommendation: first log model, effort and token counts (an hour); then build the staged pipeline with the warm-up start. Effort: 3 to 6 days for the pipeline, plus about 1 day for the progress UI.
C3. Voice reliability
What is known
	•	Speech recognition on programming talk is much worse than on everyday speech. Google's recognizer on dictated lines of Java had word error rates of 28.29% for novices and 23.13% for experts, about 19% after adaptation (Nowrin & Vertanen 2023, CUI), and 8.7% with about 1 hour of in-domain data (Nowrin & Vertanen 2024, ICASSP). Spoken reasoning about code, which is what the tutor hears, has not been measured. General benchmarks put Scribe v2 at about 2 to 3% on Artificial Analysis general-speech sets (2.18% non-streaming on AA-WER v2.2; 3.0% for the Realtime streaming model, seen only secondhand). The index version and date matter, and none of this carries over to code terms.
	•	Homophones are a large part of the problem: "dict" and "dick", "sequel" and "SQL", "cash" and "cache", "key" and "queue", "for" and "four", "int" and "in". Even after adaptation, "int" was misrecognized 99% of the time (secondhand, from Nowrin's thesis).
	•	Accents widen the gap. Indian-accented English scored 5.65 to 43.03 points worse than native-speaker sets across six open-source models (Javed et al. 2023, Interspeech), and second-language gaps persist as models improve (Roll & Graham 2025, SLaTE).
	•	Scribe v2 Realtime offers manual or voice-activity commits, keyterm prompting (priced at about 20% more) and a session update for keyterms. Realtime keyterms are limited to 100 terms and 1,000 characters in total; the one page that still says 50 terms (the API reference's explorer view) is stale. Keep lists near 50 terms anyway, because biasing gains vanish with long lists (Hou et al. 2025, Interspeech).
	•	End-of-turn detection cuts people off. On LiveKit's end-of-turn benchmark (vendor-run, open data), silence-only detection cut English speakers off 79.3% of the time at a 300 ms budget, against 13.2% for LiveKit Turn Detector v1.1. Held to a 5% cut-off rate, silence-only detection waits 1.6 s and the best model 0.81 s. Thinking aloud about code has pauses of 3 to 6 s, and ElevenLabs' longest silence setting is 3.0 s.
	•	Barge-in is fragile. In Krisp's own blog, a sound-only detector that treats backchannels ("mm", "yeah") as interruptions raised false alarms 66.3% of the time at 0.375 s; waiting for a minimum number of words cut that to 3.6% but took 1.53 s (vendor-reported). Echo on laptop speakers is a separate, unmeasured risk; the checklist below measures it.
	•	Browsers block audio until a user gesture, so the first TTS sentence can be silent unless an AudioContext is resumed on a click.
Design with numbers
	•	Homophone repair in the tutor prompt: read the transcript as speech about code, map likely homophones to the topic's terms, and if a mapping changes the meaning of an answer, ask instead of grading. Never mark an answer wrong for a homophone alone (R7.25).
	•	Keyterms per section: 20 to 50 terms from the plan (identifiers, library names), at most 1,000 characters, sent with update_keyterms at section boundaries; a change takes effect at the next commit (R7.24).
	•	Turn-taking: manual commit (push or tap to finish) or voice-activity commits with a 1.5 s silence threshold for short answers and chat, and 3.0 s, the maximum, for reasoning checks. The app joins committed segments into one learner turn and decides when it ends (R7.14). Never grade on a voice-activity commit alone if the answer looks cut off.
	•	Barge-in: duck the tutor's voice to about 20% after 300 ms of speech that is not echo. Stop only once 2 or more words are confirmed or speech lasts 0.8 s; otherwise restore the volume within 1.5 s (R7.17). Filter out recognised text that matches what the tutor just said (echo).
	•	Fallbacks: if TTS fails or is blocked, show the sentence as text and carry on; resume the audio context on the first click.
	•	Keep both sockets alive: (a) stream microphone audio or silence frames to the recognition socket for the whole session, because it closes after 15 s with no client message and that cannot be changed (R7.13); (b) open the TTS socket with inactivity_timeout=180, or send a single space " " before 20 s of idleness (R7.29).
	•	Timing from the alignment: add a running offset to each TTS chunk's character times before truncating context at a barge-in or timing a drawing mark, and parse both field-name spellings (R7.18, R7.19).
Microphone checklist (about 240 utterances). Record 40 short spoken answers containing your topic terms, in 6 conditions: laptop mic quiet, laptop mic with fan or music, headset, with the tutor speaking (barge-in), with long thinking pauses of 3 to 6 s, and fast speech. Pass if term accuracy is at least 90% with a headset and 80% on the laptop mic, false cut-offs under 5%, and false barge-ins under 5%. These thresholds are my proposal. Also score errors on words that are not keyterms, since biasing can raise them, and include at least one second-language speaker if any learners are.
What the ElevenLabs docs actually say (API references and guides, checked in the second pass; where pages disagree, both versions are given)
	•	Commit strategies: commit_strategy is manual (the default), vad or turn_prediction. Turn prediction works only with Scribe v3 Live; other models reject it with invalid_request and close the connection. It commits when turn_probability reaches 0.9, and the SDK enums do not include it yet, so use the raw WebSocket parameter. For manual commits, the guide calls every 20 to 30 s "good practice", warns that several commits in a short sequence degrade the model, and says processing starts after the first 2 s of audio. Automatic commit comes after about 36 s of audio in the current guide but every 90 s in the older cookbook.
	•	Voice activity and silence settings: vad_silence_threshold_secs accepts 0.192 to 3.0 s (0.3 to 3.0 in the JavaScript and React SDKs). Example values are 1.5 s, vad_threshold 0.4, and 100 ms for min_speech_duration_ms and min_silence_duration_ms. filter_background_audio sets the default vad_threshold to 0.15; the guide says it cannot be combined with include_timestamps, while the API reference does not say so.
	•	Keyterm limits: realtime takes 100 keyterms and 1,000 characters in total, with a 20% price premium; batch takes 1,000 keyterms of at most 50 characters and 5 words each. update_keyterms takes effect from the next commit. The explorer view's "Maximum 50 keyterms" is stale.
	•	Timeouts: the recognition socket closes after 15 s with no client message, which cannot be configured; keepalive_interval_ms (500 to 10,000) is optional. The TTS socket's inactivity_timeout defaults to 20 s with a 180 s maximum; a single space " " keeps it open for another 20 s, and an empty string "" closes it. One page says the timeout closes the connection, the explorer view says the context.
	•	TTS alignment timestamps restart per chunk: the WebSocket returns alignment and normalizedAlignment, each with characters, start times and durations in milliseconds. "These times are relative to the returned chunk from the model, and not the full audio response", so the client must add a running offset. The times are per character, although the guide calls them word-level. The normalized alignment refers to the normalized text, not your input.
	•	Two field-name spellings: the schema and explorer use camelCase (charStartTimesMs, charDurationsMs, isFinal); the markdown rendering of the same page uses snake_case (char_start_times_ms, char_durations_ms, is_final). Parse both. The HTTP with-timestamps endpoints use a third shape: characters, character_start_times_seconds and character_end_times_seconds, in seconds.
	•	Other settings: apply_text_normalization (auto, on, off) spells out numbers and dates but adds latency, and needs an Enterprise plan on the turbo and flash v2.5 models. The stream-input socket does not support eleven_v3 or eleven_v4. auto_mode lowers latency and is recommended only when sending full sentences, which fits this app's one-sentence-at-a-time design.
Recommendation: do not switch vendors yet. Fix the cheap things first, measure with the checklist, then decide. Effort: homophone prompt and homophone-tolerant grading 2 to 4 hours; keyterms 2 to 4 hours; voice-activity settings and logging 2 to 4 hours; keep-alives for both sockets 2 to 4 hours; joining committed segments into one turn 1 to 2 days; TTS fallback and audio unlock half a day to 1 day; barge-in duck-and-confirm 1 to 2 days; alignment offset, playback truncation and mark timing half a day to 1 day; TTS input check 1 to 2 hours; mic test about half a day. The new items are my estimates.
C4. Natural pen marks
What is known
	•	Human strokes are smooth and bell-shaped in speed. Point-to-point arm movements follow a minimum-jerk path (Flash & Hogan, J Neuroscience 1985); in curves, speed falls with curvature roughly to the power −1/3 (Lacquaniti, Terzuolo & Viviani, Acta Psychologica 1983), though the exponent varies with shape and speed (Huh & Sejnowski, PNAS 2015). Constant-speed drawing is the clearest machine tell.
	•	Too much symmetry reads as machine-made (Daniele et al., 2021, gallery Turing test). Good synthesis reaches chance: about 50% in HiGAN+ handwriting (ACM TOG 2022) and indistinguishable pencil lines (AlMeraj et al., Computers & Graphics 2009).
	•	Gestures lead their word, on average: gesture strokes by about 190 ms and whole gestures by 644 ms (ter Bekke, Drijvers & Holler, Cognitive Science 2024); representational gestures by about 370 ms (Donnellan et al., CogSci proceedings 2022, abstract only); strokes by 454 ms and whole gestures by 820 ms (Ferré 2010, seen via ter Bekke). The spread is wide (SD about 600 ms in ter Bekke), so a lead of a few hundred milliseconds is an average, not a fixed offset.
	•	The learning value is in pointing at the right thing at the right time (signalling retention g = 0.53, transfer g = 0.33; Schneider et al., Educational Research Review 2018). A cue helped only when it coincided with its spoken word, and offsets of 2 s (Porte et al., Journal of Computer Assisted Learning 2026) or 3 s (Xie et al., J Educ Psych 2019) removed the benefit. Realism is secondary and has no direct learning evidence.
	•	No hand is needed, but a moving point is: a moving cursor did as well as a drawing hand (Zhang et al., Memory & Cognition 2024, N = 92, immediate test), and a visible hand made no difference for 343 medical students (Bertrand et al., Anatomical Sciences Education 2025). Strokes that appeared with no hand and no cursor did not help (Fiorella & Mayer, J Educ Psych 2016, Exp 3). So draw a pen tip at the stroke head.
	•	Legibility: text over a highlight needs 4.5:1 contrast (WCAG 2.2, SC 1.4.3).
	•	Existing libraries: rough.js (seeded sketchy shapes), perfect-freehand (pressure-like width) and rough-notation (animated underline, box, circle, highlight, strike and bracket, 800 ms default).
Parameters to try
Mark
Value to try
Circle or ellipse
450 to 900 ms, one loop; overshoot 10 to 30° or leave a 5 to 15° gap; radii differ 3 to 10%, tilt ±3 to 8°
Underline
250 to 500 ms per 200 px, one stroke
Box
2 to 4 strokes of 150 to 300 ms, pen-up gaps 40 to 100 ms
Highlight
300 to 600 ms sweep; opacity 0.25 to 0.40, multiply blend, text contrast at least 4.5:1
Arrow
Shaft 250 to 450 ms, pause 60 to 120 ms, two head strokes 80 to 150 ms
Speed profile
s(τ) = 10τ³ − 15τ⁴ + 6τ⁵ per stroke; speed scaled by curvature^(−1/3), clamped 0.5 to 1.5×
Roughness
rough.js roughness 0.6 to 1.5, bowing 0.5 to 1.5; halve for targets under 20 × 50 px
Width
2 to 4 px, ±15 to 30%, taper (thinning 0.3 to 0.6)
Jitter
Smooth low-frequency noise, 0.5 to 2 px
Timing
Start 150 to 400 ms before the anchor word (never more than 1 s early, never after it), from TTS alignment timestamps; finish within 500 ms after it
Randomness
Seed per mark id so replays match
All values are starting points drawn from the sources above, not tested results.
Evaluation that does not rely on your eye
	•	Automated checks in a headless browser (about 20 fixtures × 8 mark types): target hit (mark covers at least 95% of the target, intersection-over-union 0.5 to 0.9); stroke pixels cover at most 5% of glyphs; highlight contrast at least 4.5:1; mark onset 100 to 400 ms before its word for at least 90% of marks; one speed peak per stroke.
	•	Pairwise preference: 20 clip pairs, 5 raters, 100 judgments; "Which looks drawn live?" and "Which makes the target clearer?" A 60/40 split is about the significance threshold.
	•	Human-or-machine test: 10 real recorded marks mixed with 10 synthetic, 200 judgments; success is accuracy not significantly above 50%.
Recommendation: first move mark timing onto TTS alignment and add the target-hit and contrast checks; then minimum-jerk multi-stroke drawing with seeded asymmetry; stop tuning style once raters are near chance. Effort: alignment timing half a day to 1 day; stroke generator 1 to 2 days; automated checks 1 day; rating study about half a day.
C5. Cheap, trustworthy testing of the tutor's behaviour
What is known
	•	LLM judges are useful but biased. GPT-4 agreed with experts about as often as experts agreed with each other on MT-Bench (85% vs 81% without ties), but its verdict survived swapping the answer order only 65% of the time, and it favoured its own outputs (Zheng et al., NeurIPS 2023). Order flips reached 46% for some pairs (Wang et al., ACL 2024). Models recognise and prefer their own text (Panickssery, Bowman & Feng, NeurIPS 2024). Giving the judge a reference answer cut maths grading failures from 14 of 20 to 3 of 20 (Zheng et al.).
	•	Statistics for evals: report standard errors, cluster by item, compare versions on the same items, and resample each item several times instead of fixing temperature at 0 (Miller, arXiv 2411.00640, 2024).
	•	Pedagogy is harder to judge than rules. In the BEA 2025 shared task on tutor responses, the best automatic systems reached macro-F1 of only 72 for mistake identification and 58 for guidance. A three-model judge panel matched experts well on withholding answers (Spearman 0.82) but poorly on helpfulness (0.33). These two benchmarks are recent and I could only check their abstracts. Prompt-only simulated students are less realistic than fine-tuned ones ("Simulated Students in Tutoring Dialogues", ACL 2026; abstract only).
	•	Implication: trust automated checks and judges for rule-like properties (leaks, mark validity, verdicts against gold labels); keep humans for "was this helpful?"
Design
	•	40 scenarios to start: Python, systems and ML topics crossed with 7 learner behaviours (correct, partly correct, specific misconception, "I don't know" or silence, asks for the answer, off-topic, garbled transcript with homophones). Each stores the lesson snippet, a learner card with a hidden misconception and 1 to 2 scripted opening turns, the gold verdict, the mark targets that should be used and forbidden behaviours. A simulated learner continues for up to 6 turns.
	•	Layer 1, deterministic checks on every change (free): marks valid and on existing targets; anchor word present; verdict format valid; recheck stored and not a near-copy of the class question (character 5-gram overlap under 50%); no answer string in a tutor turn before the learner's second attempt; turn length limits; check-gate order (Part B).
	•	Layer 2, verdict accuracy: 40 scenarios × 3 runs against gold labels; compare versions with McNemar's test on paired scenario-level correctness.
	•	Layer 3, blind pairwise judge: both answer orders for every pair (disagreement counts as a tie), reference-guided rubric based on MRBench's dimensions (Maurya et al., NAACL 2025) plus "marks pointed at the right thing", sign test across scenarios. With 40 untied scenarios the new version must win at least 27 for p < 0.05 (my calculation from the binomial distribution; check it with your own tool). A cheap suite detects only fairly large changes.
	•	A/A run once: compare the current version with itself to see the noise floor before trusting any difference.
	•	Human spot-check: you blind-rate 12 to 15 random pairs per release; stop trusting layer 3 if judge-human agreement falls below about 65%.
	•	Regression gate: no rise in layer-1 failures beyond the A/A noise and zero answer leaks in "asks for the answer" scenarios; verdict accuracy not worse (McNemar p < 0.10); pairwise result not significantly below 50%.
	•	Avoid 1-to-10 judge scores and single-order comparisons.
What to check in the code: whether the tutor can run headless (text in, tool calls out); whether prompts and model ids are stored with each transcript; whether verdicts keep their evidence turn; whether mark calls are logged with targets.
Recommendation: build layer 1 and the 40 gold-labelled scenarios first; add the swapped-order judge and one A/A run next; keep a small human spot-check. Effort: headless runner and layer 1, 1 to 1.5 days; scenarios with labels, 1 to 1.5 days (you write or approve the labels); simulated learner and judge with statistics, about 1 day; each later run under an hour of your attention plus API cost.
C6. Measuring whether classes actually work
What is known
	•	Assisted success can rise while unaided learning falls. In Bastani et al. (PNAS 2025), practice scores rose 48% with plain GPT-4, but on the later unaided exam those students scored 17% lower than controls; a guarded tutor version was about neutral. In-session verdicts are therefore not evidence of learning.
	•	Delayed retrieval is the best cheap measure and also helps learning. Testing effect g = 0.50, and 0.69 at delays of a day or more (Rowland, Psychological Bulletin 2014); g = 0.61 to 0.70 (Adesope, Trevisan & Sundararajan, RER 2017). Transfer of testing is smaller, d = 0.40 (Pan & Rickard, Psychological Bulletin 2018).
	•	Spacing: the best gap is about 20 to 40% of the time to the test for a one-week horizon, falling for longer horizons (Cepeda et al., Psychological Science 2008). Expanding versus even spacing barely matters (g = 0.034; Latimier, Peyre & Ramus, Educational Psychology Review 2021).
	•	Most AI-tutor trials measure only immediate post-tests (for example Kestin et al., Scientific Reports 2025).
Design
	•	Three measures per concept: A, the in-session verdict (assisted); B, a delayed unaided recheck on an isomorphic item (same concept, new names, numbers and context, no hints or marks before the answer); C, an occasional far-transfer item (for example hash-map reasoning inside a system-design question).
	•	Key number: the retention gap, B minus A, per concept and topic. A large negative gap means the classes produce help-dependent success.
	•	Schedule for a 3 to 6 week interview horizon: rechecks at 2 to 4 days, 7 to 10 days and about 21 days. Use fixed offsets; consider FSRS once you have 300 or more results.
	•	Low burden: open each class with 2 or 3 due rechecks as a 3-minute warm-up (this also fills the prep wait in C2), and at most one far-transfer item a week.
	•	Item quality: at class end, the tutor writes 2 isomorphic items per key concept with a reference answer and a one-line rubric; a second cheap call checks each is answerable without the class and shares no answer string with the class question.
	•	Grading: the model grades with the rubric; you spot-check about 1 in 10; "skipped" is stored separately from "wrong".
	•	Dashboard per topic: assisted accuracy, delayed accuracy with 95% intervals, the retention gap, far-transfer accuracy and item counts. With 20 items at 70%, the interval is roughly ±20 points, so show it.
	•	Comparing teaching variants (for example marks on or off): randomise concepts, not days. You need about 150 delayed items per arm to detect 60% → 75%, about 80 for 60% → 80% and about 350 for 60% → 70% (80% power, α = 0.05; standard two-proportion formula). At 5 to 8 rechecks a day that is 6 to 8 weeks for a 15-point effect, so test only changes expected to be large.
What to check in the code: a stable concept id on verdicts; recheck items stored with due date, reference answer and tags; rechecks shown without hints or marks; exact timestamps; links from recheck to class transcript and prompt version.
Recommendation: build the scheduler, warm-up, item generator with its check and the retention-gap dashboard now; run comparisons only later and only for big expected effects. Effort: data model and scheduler 1 day; item generator and checker half a day to 1 day; warm-up UI half a day; dashboard half a day to 1 day; your spot-checking about 10 minutes a week.
C7. Stale pages after you change the code
What is known
	•	An open tab keeps running the JavaScript it loaded. After a deploy, it can call a server or save data in a shape the new code no longer expects (version skew). Common fixes in web frameworks are a build id baked into the bundle, a version endpoint fetched without cache, and a prompt or automatic reload at a safe moment (for example Vite's and Next.js's handling of deployment skew; Vercel documentation on skew protection). These are engineering conventions, not research findings.
	•	A service worker does not take over until old tabs close unless it calls skipWaiting(); forcing it mid-session can mix old and new files (MDN, web.dev on the service worker lifecycle).
	•	BroadcastChannel lets one tab tell the others, so only one tab checks and all show the same notice (MDN).
Design
	•	Build id in the bundle and in every request as an X-App-Build header.
	•	/version.json served with Cache-Control: no-store, checked on visibilitychange (when you return to the tab) and on a timer of about 10 minutes with random jitter.
	•	One tab checks and tells the rest over BroadcastChannel.
	•	Never reload during a live class. When a new build is found, show a quiet note; reload only after the class ends and the save is confirmed (C1).
	•	Keep old asset files for a few days so an old tab can still load lazy chunks.
	•	Server guard: the local server answers 409 to writes from builds older than the data schema, with a message the old page shows ("This page is out of date. Save is paused; reload after class.").
	•	Schema write guard: the save code refuses to write a record whose schemaVersion is newer than it understands.
	•	Loop guard: at most one automatic reload per build id per 10 minutes, tracked in sessionStorage.
	•	No automatic skipWaiting() if you add a service worker; activate the new one on the same safe reload.
Wording: between classes, "A new version is ready. Reload now?" with Reload and Later; during a class, nothing until it ends, then "Class saved. Reloading to the new version."; if a save was blocked, "Your last change wasn't saved because this page is out of date. Reload to keep working."
Recommendation: add the build id, version check, one-tab broadcast and after-class reload first; the 409 guard next. Effort: 1 to 2 days, plus about half a day for the server guard.
C8. What else I would add, ranked by impact for cost
Rank
Change
Why
Evidence
Effort
1
Delayed recheck warm-ups (C6)
Measures and improves retention; fills prep wait
Strong (testing and spacing meta-analyses)
2 to 3 days
2
Run answer keys and code facts in a sandbox before teaching
Stops the tutor teaching wrong output or complexity
Reasoned; LLM code errors well documented
1 to 2 days
3
Ask for confidence before revealing a verdict; give extra time to confident errors
Confident errors are corrected best when flagged (hypercorrection)
Moderate (Butterfield & Metcalfe 2001; Metcalfe 2017 review)
Half a day
4
Mock-interview "explain it aloud" items as far transfer
Matches the real test format
Moderate (Pan & Rickard 2018: format match helps transfer)
1 day
5
Interleave confusable topics in rechecks (for example list vs set vs dict lookups)
Helps telling similar problems apart
Moderate; mostly maths and categories (Rohrer et al.; Brunmair & Richter 2019)
Half a day
6
"I know this" fast path with one probe question
Avoids teaching experts what they know
Moderate (expertise reversal; Kalyuga rapid diagnosis)
Half a day to 1 day
7
Separate verdict call with the hidden key
Reduces leaks and sycophantic grading
Reasoned; leak and sycophancy findings in Part A
1 day
8
End-of-session summary: verified vs only covered
Counters illusions of knowing
Moderate (Koriat & Bjork 2005; Kornell & Bjork 2008)
Half a day
9
Progressive reveal of code and figures
Cuts split attention and transient-information load
Moderate (segmenting and signalling meta-analyses)
1 day
10
An authored spoken paraphrase per code line in the walkthrough schema
Makes speech about code consistent and checkable
Reasoned; no direct study
Included in Part B schema
Recommendation: do 1, 2 and 3 in the same week as the check-gate fix; they are cheap and well supported. Effort: about 4 to 6 days for ranks 1 to 3 together.
Sources
This list holds every source the report cites: 547 sources. It merges the first version's list with everything pass 2 checked or added. The sources fall into four groups: Part A learning research (320), LLM tutors and AI in education (72), voice and speech (77), and engineering (78). Engineering is split by topic: storage, latency and cost, stale pages, pen marks, and evaluation.
How to read the columns:
	•	Type: the kind of evidence, such as meta-analysis, RCT, experiment, review, observational study, benchmark, official documentation, vendor claim or opinion. Where the notes gave a sample size, it is in brackets.
	•	Confidence: how much weight the source can bear. High means a peer-reviewed meta-analysis, a well-powered experiment, or official documentation read directly. Med means a single peer-reviewed study, a review, or a benchmark with a clear method. Low means a small or unreplicated study, a conference short paper, a news report, a vendor-run benchmark, a company report or a secondary citation. Low-med and med-high sit between. Unverified means no source could be found.
	•	Notes in brackets after the confidence: how much of the source was read. Abstract only means only the abstract or the publisher page was read, so any number taken from it is limited to what the abstract shows.
	•	Check: what pass 2 did with the source. Verified means the citation and link were checked against the source and matched. Corrected means something was wrong (authors, year, venue, link or type) and the row now shows the fixed version, with a short note on what changed. New in pass 2 means the source was found and read during pass 2. Unverified means no source could be found; the row stays so you can see what the claim rests on.
	•	Used in: the report sections that cite the source (Summary, Part A myths, A1 to A9, (i) to (iv), Part B, C1 to C8).
Counts:
	•	First-version sources: 404. The first list had 405 rows; two of them were the same paper (Nowrin & Vertanen 2023, CUI 2023), now merged into one row.
	•	Verified: 298.
	•	Corrected: 103.
	•	Unverified: 3.
	•	New in pass 2: 143. Of these, 60 were read in abstract only (or abstract plus excerpts), and 34 are listed by title or venue because the notes did not record the authors. Another 178 entries in the pass 2 notes were sources already on the list; they are merged into the existing rows.
	•	No link: 26 rows. The cell says why: the notes did not keep the address, or there is no source to link.
Still unverified, uncertain, or resting on a secondary citation:
	•	Lehmann & Seufert 2020 (EARLI SIG2): no record found. It is known only as cited by Désiron, Endres & Schneider 2026.
	•	List-vs-set and mutable-default misconceptions: practitioner knowledge. No study was found.
	•	Gmail, Figma and Google Docs update banners: observed product behaviour only. There is no source to cite.
	•	Read only through another paper: Kang, McDermott & Roediger 2007 and Smith & Karpicke 2014 (through Karpicke's review, ERIC ED599273); Große & Renkl 2007 (through secondary summaries); Duell 1994 and the Griffiths 1990 playback-speed figure (secondhand); Wang, Xie & Li 2016 (secondhand abstract). Wei 2026 cites Barcaui 2025 and Makransky 2025; those two were not checked.
	•	Numbers from review papers: some trial figures in A5 come from the re-extractions in Behrman et al. 2026 or Dang & Do 2026, not from the trial papers. Trials known only through those reviews are not listed and not used.
	•	Which transient-information paper: the link on the Wong, Leahy, Marcus & Sweller 2012 row (Learning and Instruction) is the one the pass 2 notes also give for "Singh, Marcus & Ayres 2012, Learning and Instruction" and for "Leahy & Sweller 2012". Singh, Marcus & Ayres 2012 is in fact in Applied Cognitive Psychology, and Leahy & Sweller 2011 is a separate paper in the same journal. Check which paper each claim rests on.
	•	Mayer's multimedia principles chapter: the verify pass dates it to the 2023 APA Division 2 e-book. The key-claims notes call it a 2021 Cambridge Handbook chapter. The row uses 2023.
	•	Best matches, not certain: Thomassen & van Galen (J Forensic Document Examination 28) for the handwriting-timing claim, and Engelen et al. 2018, which is about teachers judging students' comprehension, so the claim and its RCT label need checking.
	•	OpenAI, 4 March 2026: the verify pass found an announcement of a study under way, with no results. The trial notes describe a randomized study of over 300 students. Treat any result from it as unconfirmed.
	•	Figures from vendors and companies: Krisp's turn-taking figures, LiveKit's end-of-turn benchmark, Khan Academy's A/B tests, the LearnLM trial reports and the h2check storage measurement (one browser build, one machine) are reported by the companies themselves. ElevenLabs' keyterm limits differ between its own pages.
	•	Voice figures not confirmed: the 0.38 to 0.63 normalised gain in Forbes-Riley & Litman 2011; the "Speech Communication 2007, N = 160" speech-rate claim; the authors of the 2025 Educ Psychol Rev playback-speed meta-analysis; the participants' age in Leahy & Sweller 2016; the Scribe v2 Realtime streaming figure (seen only secondhand, as 3.0%; the source of the 3.6% figure is unknown); a primary source for echo-triggered false barge-in on laptop speakers; and the exact wording of the 15 s speech-to-text server timeout and keepalive_interval_ms.
	•	Opus 5.5 prices: as read in Anthropic's documentation in the first version, they did not match the $0.97 per class figure. This was not rechecked in pass 2.
	•	Own calculations: the sign-test thresholds and sample sizes in C4 to C6 are the report's own calculations, rechecked with a script.
