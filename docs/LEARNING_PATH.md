# The learning path

Status: built 2026-12-03. The adaptive route (§9) was added on 2026-12-04: the order of §5 is now only the starting
route, and an AI planner re-plans it from the learner's own evidence.

This replaces the skill map and the "Continue learning" bar with one numbered path through all three tracks (Python,
TypeScript, Product engineering). The learner goes from top to bottom. The tiers, the track ratio and the tier-lead
limit no longer drive what comes next.

The path is an app-side overlay. The pinned curriculum (`interview_prep_roadmap.md`, `SOURCE_INTEGRITY.json`,
`MANIFEST.sha256`) is not edited, and the saved record keeps loading unchanged.

## 1. What the learner sees

The home screen has three actions and nothing else:

| Action                      | What it does                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Start next**              | The main button. Shows the next step and a counter: "Next: Sliding windows · 41 of 55 steps left" ("Next: Sliding windows · class 2 · ..." while a later class of the topic is due). Due rechecks run first (at most two at a time). |
| **Review previous topics**  | Finished topics, each with **Read the cheat sheet** and **Quiz me**. Badges for a recheck that is due or a gap still being worked on.                                                                                                |
| **See the full curriculum** | Read-only. The numbered path, each step marked done, current, upcoming or due for review. A step expands to show its objectives. Nothing is clickable to start.                                                                      |

The skill tree is removed. The checkpoint data it drew from stays exactly as it is; only the screen goes.

The TypeScript track must be adopted before the path can run, because a third of the path is TypeScript. Until it
is adopted, the home screen shows that one step ("Add the TypeScript track", the existing review-and-adopt flow) in
place of Start next.

## 2. Inside one topic

```
Start next
  ├─ A review, a recheck or a milestone ─► Test
  └─ A topic ─► Topic question: a plain question about <topic> (required; "Continue", or one-click "This is all new to me")
                 └─ The tutor reads the note (nothing else can start meanwhile; the note also re-plans the route, §9)
                      ├─ The note says they know it well, or the route marks it "test first" ─► Test (test out)
                      └─ Otherwise ──► Class 1 ─► Class 2 ─► … ─► Last class ──► Test
                                       (each about 30 minutes,                   ├─ All passed on their own ─► Topic done ─► Cheat sheet written
                                        written when reached)                    └─ Not all passed ─► Attempt record updated
                                                                                       ─► One more class (re-teaching the gaps) ─► Test (new variations)
```

**Topic notes.** The learner discloses what they know one topic at a time, as each topic comes up: the free-text
`topic-intake` note and its profile. The dialog asks a natural, per-topic question written in `src/topic-questions.ts`
(its heading is the short question, a paragraph under it says what the topic covers and asks what they have done and
what feels new; it never repeats the curriculum title). The buttons are "Continue" and, on the same row, "This is all
new to me". The note decides test out or lesson, shapes the lesson, and feeds the planner; it is
never evidence. The dialog Start next opens cannot be closed or skipped (no Close, Escape does nothing, and the home
behind it is hidden) until the note is saved and read; it then goes on by itself. The one exception is a reading that
failed: the dialog then offers Close (and Escape works), the note stays saved, and the next Start next continues from
it through the classroom's own "Try again" / "Start without it". The home's "Update what you know
about this topic" still lets the learner update a note, and that dialog can be closed. Since 2026-12-07 there is no
whole-background note: an earlier saved one is still sent to the planner, but it is no longer asked for.

**Rechecks.** Start next serves a due recheck only for a topic finished on the path. Reviews recorded before the
path wait for their topic, whose note, test or lesson covers it; the review records are not changed.

**Fresh start.** The path does not continue the old question-first flow. The first time the path opens without a
route, questions left unfinished from before it are discarded once per `FRESH_START` version
(`learningPath.freshStart`, `freshStartAt`; version 2 cleared review questions started before rechecks waited): their attempts
are marked interrupted and what their conversations recorded is removed, as Regenerate does. Answered questions,
results under review and all evidence stay. On the path's home, the old "Gaps to study" list and "Regenerate
question" are not shown; Regenerate stays with the open question, and while a question is open the home's button
reads "Back to your question".

**Test out.** If the route marks a topic "test first", or its note says the learner knows it well, there is no lesson.
They go straight to the test. Passing completes the topic. Failing starts the lesson, tailored to what the test showed.
"Failing" has one definition, `latestFailureAt` in `src/learning-flow.ts` (a served attempt that left the topic not
passed), used both to choose lesson or test and, passed to the class as `failedAt`, to write a new class instead of
replaying one that was finished before the failure. Replaying a finished class never un-finishes it. A live class
counts as a finished class only once its topic's last lecture is finished (below); it then counts as a finished
scripted one, and when a topic has both, the one finished last decides (`latestClass`).

**Lesson.** The class (docs/CLASSROOM.md). Since 2026-12-09 a newly written class is a live class: a tutor teaches in
real time from a lesson plan written for this learner, and the learner can type or speak at any moment. A class
already stored as narrated slides still opens in the scripted player. It is built in this order, because
research on teaching programming finds that reading and tracing code before writing it works better (see §6):

1. A worked example, explained step by step.
2. Predict and trace: "what does this hold after each step?" (D1).
3. A partly completed example the learner finishes (a faded example, or a Parsons problem: put mixed-up lines in order).
4. Write it on your own (D2).

**Lectures (2026-12-09).** A live class plans about 30 minutes of material, like a college lecture; it may run longer
when the learner asks a lot, and the last one may be shorter (never padded). A topic that needs more is taught in
several classes ("class 2" on the learner's screens; the code calls them lectures, `src/live-series.ts`). Only one is
written at a time, when the learner reaches it, from what the earlier ones taught and how the learner took part in the
last one. Each plan says whether it is the topic's last (`lastPart`); a class stored before lectures existed is its
topic's only one. The flow reads them as one lesson (`nextLessonDecision` in `src/learning-flow.ts`, given
`latestClass(deck, liveSeriesStatus(seriesState(key, rows)))`):

- while a later lecture is due (`lectureDue`), Start next opens the class: the next lecture, never the test. Finishing a
  lecture that is not the last leads to the next class, not to the questions, so no lecture can be skipped;
- the assessed questions come only after the last lecture;
- a failure after the latest finished lecture means one more lecture, written as a re-teach from the attempt record and
  the earlier lectures, which stay as recordings (`failedAfterClass` is given the newest lecture);
- test-out (profile level 3, or a route marked test-first) applies only before the topic's first class is finished:
  once class 2 or later is due, Start next opens that class (`laterClassDue`), and "Take the question now" says the
  next class comes first. Without Claude, a due later class shows the plain "Connect Claude to take a class." card,
  never the questions (`startNextStep`); before class 1, no Claude still opens the question as before;
- the home's Next line reads "Next: <topic> · class N" while class N (2 or later) is due, and the test-first hint is
  hidden then (`homeLectureDue`);
- the intake gate, reviews and milestones are unchanged. The topic's note, methods, detours, profile, attempt record
  and ratings stay on the topic, never on one lecture.

**Test.** The real assessed questions, using the existing question and answer screen. A pass is evidence and moves
the learner's record. D1 questions come before D2 questions. "On your own" means no hints during the test; this is
the existing split between independent and guided evidence. Every retest uses new variations: question generation
gets the earlier questions on this topic and must not repeat them.

**Topic done** = every objective in the topic is passed at **D1 and D2** (an objective whose target is lower stops at
its target). D3 comes at milestones (§4).

## 3. The attempt record and reteaching

From the first test on, each topic keeps an **attempt record**, updated after every answer:

| Bucket       | Meaning                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| Solid        | Right each time, on their own.                                                                               |
| Improving    | Wrong before, right now, or needing less help than before.                                                   |
| Stuck        | The same mistake across attempts, especially across different variations.                                    |
| Likely cause | For anything stuck: a misconception, a missing earlier skill, how it is written, or misreading the question. |

Every follow-up lesson is built from the record: it skips what is solid, briefly reinforces what is improving and
spends most of its time on what is stuck. There is **no round limit**. The topic stays current until it is passed.

Rules:

- **Change the method, not the volume.** If something stays stuck after a lesson aimed at it, the next lesson must
  teach it differently: a worked example instead of an explanation, smaller steps, a whiteboard picture, a trace
  table, a Parsons problem, or a contrast with the wrong idea the learner keeps using. The record lists which methods
  were already tried so they are not repeated.
- **Just-enough detours.** If the likely cause is a missing basic ("sorting, but doesn't know what a list is"), the
  next lesson teaches that basic only as far as this topic needs, then returns to the topic. A detour does not
  complete the basic's own topic. If the basic belongs to a topic already done, it has faded: that topic also gets a
  recheck under Review. The app asks for it as `learningPath.rechecks[topic]` (scheduling only, like the completion
  marks): Start next serves that topic's ordinary recheck early, under the same "never three rechecks in a row" rule,
  and the review record itself is never changed, so the recheck counts toward retention exactly as a scheduled one
  would. The request is met once a recheck on the topic is answered, and a later detour can ask again.
- **Detours feed back into the order.** Every class names the detours it teaches (`deck.detours`: the path topic
  the skill belongs to, the skill, and the slide that teaches it; the relay checks the topic is on the path and is not
  the class's own). The app appends them to a detour log in `study-classroom`, outside the save, and the route
  planner sees, per topic, how many classes detoured into it, from which topics and for which skills (§9). A second
  detour into the same topic re-plans the route at once: an unfinished topic moves earlier, and a finished one that
  has faded gets its early recheck (above) and is named in the learner description so every class reinforces it.
- **Suggest a break, never force one.** Research on "wheel-spinning" (§6) finds that struggling learners who keep
  retrying in quick succession are the ones who don't get there. After two lessons in a row with no progress on the same
  gap, the app suggests coming back tomorrow. The topic stays current and the learner can carry on.

The attempt record lives with the lessons (`study-classroom`), outside the save. It is built from the learner's real
results but is never evidence itself, and nothing in it can change the saved record.

## 4. Levels and milestones

Each objective is checked at increasing depth (roadmap §1.2):

| Level | What the learner shows                                                          | Sliding-window example                                                    |
| ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| D1    | Explain or trace code: what it tracks, what happens at the edges.               | "What does this window hold after each step? What if the input is empty?" |
| D2    | Do it when the question names the technique.                                    | "Using a sliding window, find the longest substring without repeats."     |
| D3    | Choose it with no hint, reject the wrong options, justify correctness and cost. | "Find the longest substring without repeats."                             |
| D4    | Adapt when a key constraint changes. Only a few objectives.                     | —                                                                         |

**Topics teach and test D1 + D2.** Choosing a technique only means something once the alternatives are known, so D3
waits for milestones.

**Milestones** come after every 8–10 topics (six in total, §5). A milestone is a set of unlabelled problems from
everything learned so far: about two thirds from the latest block, the rest sampled from earlier blocks. The size grows
with what has been learned: 6 problems at milestone 1, rising by one per milestone to 10 at milestone 5. It is how D3 is reached,
and it runs the same loop as a topic (attempt record, detours, reteaching, no round limit). Mixing problem types like
this is one of the best-supported findings in learning research, and it is the closest thing to a real interview
(§6). Milestones count toward "N steps left".

The **final milestone** is the interview: whole problems under interview conditions across all three tracks,
including the one D4 objective on the path (PY T16.5; the other D4 objectives are outside the role profile).

**Cheat sheets.** When a topic or milestone is passed, the AI writes a cheat sheet: the key ideas and patterns,
plus the learner's own past mistakes ("you used to mix up X and Y; here is the rule"). Milestone cheat sheets
compare the techniques side by side ("window vs two pointers vs prefix sums: how to tell"). They live in the lessons
store and are never evidence.

**Rechecks.** A finished topic is rechecked 3, 7 and 21 days after it is passed (the existing review timing in
`learner.ts`, unchanged so saved review stages keep their meaning). Research finds the gap matters more than whether
the intervals grow (§6). Due rechecks come first in Start next, at most two at a time.
A failed recheck reopens that topic's gap and puts a badge on it under Review; it does not move the learner back in
the path.

## 5. The path

49 topics and 6 milestones: 55 steps. The reasoning comes after the list.

**Block 1: foundations**

| #   | Track | Topic                                                                 |
| --- | ----- | --------------------------------------------------------------------- |
| 1   | PY    | T01 Python implementation, complexity, correctness, testing           |
| 2   | PE    | T01 Product problem framing and MVP scope                             |
| 3   | PY    | T02 Arrays, strings, matrices, direct scans                           |
| 4   | TS    | T01 Values, equality and truthiness                                   |
| 5   | PY    | T03 Hashing, counting, prefix state                                   |
| 6   | TS    | T02 Scope, functions and closures                                     |
| 7   | PY    | T04 Two pointers and partitioning                                     |
| 8   | TS    | T03 Objects, arrays and collections                                   |
| M1  | —     | **Milestone 1**: PY T01–T04 unlabelled; JS T01–T03 predict-the-output |

**Block 2: linear structures and async**

| #   | Track | Topic                                                                          |
| --- | ----- | ------------------------------------------------------------------------------ |
| 9   | PY    | T05 Sliding windows and monotonic boundaries                                   |
| 10  | TS    | T04 Modules, npm and runtimes                                                  |
| 11  | PE    | T03 Work slicing, estimation, proposals, decision communication                |
| 12  | PY    | T06 Stacks, queues and monotonic structures                                    |
| 13  | TS    | T05 Errors, promises and async                                                 |
| 14  | PE    | T04 Browser and web-platform execution model                                   |
| 15  | PY    | T08 Sorting, binary search, intervals, sweeps                                  |
| 16  | TS    | T06 Annotations, inference and object types                                    |
| M2  | —     | **Milestone 2**: PY topics so far (T01–T06, T08); JS/TS T01–T06; browser model |

**Block 3: references, recursion and types**

| #   | Track | Topic                                                     |
| --- | ----- | --------------------------------------------------------- |
| 17  | PY    | T07 Linked lists and pointer manipulation                 |
| 18  | TS    | T07 Unions and narrowing                                  |
| 19  | PE    | T10 Feature-level API contracts and product data modeling |
| 20  | PY    | T09 Recursion, backtracking, state-space search           |
| 21  | TS    | T08 Everyday generics and utility types                   |
| 22  | TS    | T09 Typed data at boundaries and the compiler             |
| 23  | PE    | T11 Authentication, sessions, authorization, tenancy      |
| 24  | PY    | T10 Trees and binary search trees                         |
| M3  | —     | **Milestone 3**                                           |

**Block 4: React and non-linear structures**

| #   | Track | Topic                                              |
| --- | ----- | -------------------------------------------------- |
| 25  | TS    | T10 Components, props and JSX                      |
| 26  | PY    | T11 Heaps, priority queues, streaming order        |
| 27  | TS    | T11 State, events and controlled inputs            |
| 28  | PY    | T12 Graph modelling and traversal                  |
| 29  | TS    | T12 Effects, data fetching and custom hooks        |
| 30  | PE    | T05 Component model and local UI state             |
| 31  | TS    | T13 Forms, routing and app structure               |
| 32  | PE    | T06 Forms, routing, asynchronous interaction flows |
| M4  | —     | **Milestone 4**                                    |

**Block 5: optimisation and product quality**

| #   | Track | Topic                                                    |
| --- | ----- | -------------------------------------------------------- |
| 33  | PY    | T13 Dynamic programming                                  |
| 34  | PE    | T07 Client/server state, caching, optimistic interaction |
| 35  | TS    | T14 Tooling and tests                                    |
| 36  | PE    | T18 Product UX states, resilience, interaction polish    |
| 37  | PY    | T14 Greedy algorithms and proof boundaries               |
| 38  | PE    | T13 Testing strategy for product code                    |
| 39  | PE    | T08 Accessibility, responsive behavior, i18n readiness   |
| 40  | PE    | T09 Frontend and perceived performance                   |
| M5  | —     | **Milestone 5**                                          |

**Block 6: integration and the interview**

| #   | Track | Topic                                                                          |
| --- | ----- | ------------------------------------------------------------------------------ |
| 41  | PE    | T14 Reading unfamiliar code and debugging safely                               |
| 42  | PY    | T15 Bits, arithmetic, ranges, specialized techniques                           |
| 43  | PE    | X08 Timed JavaScript and TypeScript UI coding                                  |
| 44  | PE    | T15 Code review and maintainability judgment                                   |
| 45  | PE    | T19 End-to-end feature ownership and cross-layer integration                   |
| 46  | PE    | T20 AI-assisted software-engineering judgment                                  |
| 47  | PE    | X07 Frontend system design and real-time client architecture                   |
| 48  | PE    | X09 Project deep dives and behavioral narratives                               |
| 49  | PY    | T16 Interview execution, review, mixed technique selection                     |
| M6  | —     | **Final milestone: the interview**, all three tracks, including PY T16.5 at D4 |

Product engineering covers the topics with at least one objective in the learner's role profile ("Product feature
owner"), and within each topic only those objectives (`effectiveTarget` in `career-profile.ts`), so X07 teaches X07.1
and X09 teaches X09.1–X09.2. X03 (LLM-powered product features) is left out by decision (2026-12-03). Topics with no
role-profile objective (PE T02, T12, T16, T17 and the unselected X topics) are not on the path. Under the "Full
curriculum" focus, the path appends PE T02, T12, T16 and T17 to block 6, before PY T16, in curriculum order.

### Why this order

**Python algorithms follow the published consensus, which is mostly the curriculum's own numbering.** The sources
in §6 agree on the dependency chain: Python and complexity basics → arrays and strings → hashing → two pointers →
sliding window → stacks and queues → binary search → linked lists → recursion → trees → heaps → graphs → dynamic
programming → greedy and intervals → bits. NeetCode's roadmap, the most widely followed, has this shape. Its
reasoning: hashing, index arithmetic and stack bookkeeping are reused by every later topic, and "weak hashing skills
show up later as 'hard' tree and graph problems". Several sources say the same about recursion before trees ("trees
are recursion made visible") and dynamic programming last, because it depends on recursion and memoisation. Two
changes from the curriculum's numbering:

- **T08 (sorting and binary search) moves before T07 (linked lists).** Binary search builds on the array work just
  finished, and linked lists lead into recursion and trees.
- **T13 (dynamic programming) comes before T14 (greedy).** T14 is about where greedy _stops_ being correct, and
  the usual alternative when it fails is dynamic programming. Teaching DP first lets greedy lessons show the
  counterexample and what to use instead. NeetCode uses the same order.

**TypeScript keeps its own dependency order (T01 → T14).** The track was designed that way: JavaScript for a
Python programmer, then everyday TypeScript, then React with TypeScript. The frontend roadmaps agree that JavaScript
comes first and React builds on it. They split on whether TypeScript comes before React or after. This track teaches
types before React, so React is written in TypeScript from its first lesson, the way most teams write it today.

**Product engineering topics come only after their TypeScript prerequisites.** These are the existing gating rules
(TYPESCRIPT_TRACK.md, "Gating PE on TS"):

| PE topic | Needs                          | Earliest position | Placed at  |
| -------- | ------------------------------ | ----------------- | ---------- |
| T04      | TS T02, T05                    | after 13          | 14         |
| T05      | TS T10, T11 (T05.4: T12)       | after 29          | 30         |
| T06      | TS T05, T11, T13               | after 31          | 32         |
| T07      | TS T09, T12                    | after 29          | 34         |
| T18, T19 | TS T10–T12                     | after 29          | 36, 45     |
| X08      | TS T02, T05, T06, T08, T10–T12 | after 29          | 43         |
| T08, T09 | TS T10–T12 for D2              | after 29          | 39, 40     |
| T13–T15  | TS only for frontend code      | —                 | 38, 41, 44 |

Topics with no prerequisite go early when they are foundational (T01 framing, T03 work slicing) or where they pair
with what was just learned (T10 API contracts right after TS unions and narrowing; T11 auth after typed data at
boundaries). System design (X07) and project narratives (X09) are capstones: they draw on everything before them,
which is how the frontend interview guides order them.

**The tracks alternate instead of running one after another.** Two reasons from the research:

- Alternating spaces each track's practice out. In one study, spacing gave the same benefit when the topics in
  between were from an unrelated subject (§6).
- One track at a time would leave Python untouched for months while the other two are taught, and that is when it
  would fade.

Where tracks are swapped, it is never between two topics that depend on each other. Blocks 5–6 lean towards product
engineering because its topics are the ones that build on React. Python stays active there through milestones and
rechecks, with PY T15 and T16 placed late to keep it in rotation.

**JavaScript is taught as a contrast with Python.** Research on programmers learning a second language finds that
mistakes come mostly from things that look the same in both but behave differently ("false carryover": `==`,
truthiness, mutable defaults, `this`, integer division). TS T01–T05 lessons are told to show the Python version next
to the JavaScript one and name exactly where they differ. Those differences are also what the JS predict-the-output
questions at milestones target.

**What the learner already has counts.** Verified checkpoints are kept. A topic whose D1 and D2 are already verified
starts as done (it still gets rechecks). One with partial evidence only tests what is missing.

## 6. Research behind the design

| Finding                                                                                                                                                                                                                                                                         | Used for                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| DSA roadmaps agree on a dependency order: arrays and hashing first, recursion before trees, dynamic programming last. NeetCode's 18-topic tree is the most followed. [1][2][3][4][5]                                                                                            | Python order                                |
| Interleaved practice beats blocked practice: g ≈ 0.34 in maths (meta-analysis), d = 0.83 in one large classroom trial, g = 0.40 in a 2026 classroom meta-analysis. It also trains choosing a strategy, which is what D3 tests. [6][7][8]                                        | Milestones; alternating tracks              |
| Interleaving helps partly through spacing, and spacing still helps when the material in between is unrelated. [9]                                                                                                                                                               | Alternating tracks                          |
| Interleaving helped short-term but not end-of-year retention in one long trial, so spaced reviews are still needed on top. [10]                                                                                                                                                 | Rechecks are kept                           |
| The best review gap is about 10–40% of how long the learner needs to remember. Expanding and equal intervals give similar long-term results. [11][12][13]                                                                                                                       | Keep 3/7/21 days                            |
| Mastery learning assumes the learner can get there. "Wheel-spinning" learners fail to master a skill within about 10 tries and mostly never do with the same teaching; persisting with short gaps is a warning sign; a missing prerequisite is a common cause. [14][15][16][17] | Change the method; detours; suggest a break |
| Knowledge tracing: keep a running estimate of what each learner knows and choose the next practice from it until mastered. [18]                                                                                                                                                 | The attempt record                          |
| Worked examples, especially faded ones, help novice programmers. Explaining and tracing code is linked to, and comes before, writing it. Parsons problems help when someone is stuck on writing code. [19][20][21][22][23]                                                      | Lesson structure; reteaching methods        |
| Expertise reversal: guidance that helps novices can slow down learners who already know the material. [24]                                                                                                                                                                      | Testing out; shorter lessons for knowers    |
| Learning a second language goes wrong where the two look alike but behave differently; teaching the differences directly helps. [25][26]                                                                                                                                        | JS taught as a contrast with Python         |
| JavaScript comes before React; sources split on TypeScript before or after React. Frontend interview prep runs fundamentals → UI coding → system design. [27][28][29][30]                                                                                                       | TypeScript and PE order                     |

Sources:

1. NeetCode roadmap, one-page walkthrough — https://www.grokkingthecodinginterview.com/blog/neetcode-roadmap
2. Tech Interview Handbook study plan — https://www.techinterviewhandbook.org/coding-interview-study-plan
3. Masai School, DSA roadmap 2027 — https://www.masaischool.com/blog/dsa-roadmap-coding-interviews-2027/
4. Modern Age Coders, how to start DSA — https://learn.modernagecoders.com/blog/how-to-start-learning-data-structures-and-algorithms
5. Parlel, NeetCode roadmap guide — https://parlel.com/guides/neetcode-roadmap
6. Brunmair & Richter 2019, cited in Educational Psychology Review 2025 — https://link.springer.com/content/pdf/10.1007/s10648-025-10035-1.pdf
7. Rohrer et al., interleaved maths classroom trial — https://psycnet.apa.org/fulltext/2019-26066-001.html
8. Meta-analysis of retrieval, spacing and interleaving in classrooms, 2026 — https://link.springer.com/article/10.1007/s10648-026-10225-5
9. Foster et al. 2019, why interleaving improves maths learning — https://link.springer.com/article/10.3758/s13421-019-00918-4
10. Interleaving maths programme in Nigeria, long-term effects — http://edworkingpapers.com/sites/default/files/ai23-876.pdf
11. Cepeda et al. 2008, spacing effects in learning — https://journals.sagepub.com/doi/10.1111/j.1467-9280.2008.02209.x
12. Kang et al. 2014, expanding vs equal intervals — https://link.springer.com/article/10.3758/s13423-014-0636-z
13. Karpicke 2025, retrieval-based learning review — https://learninglab.psych.purdue.edu/downloads/2025/2025_Karpicke_Retrieval_Based_Learning_Review.pdf
14. Beck & Gong 2013, wheel-spinning — https://link.springer.com/chapter/10.1007/978-3-642-39112-5_44
15. Kai et al. 2018, wheel-spinning vs productive persistence — https://jedm.educationaldatamining.org/index.php/JEDM/article/view/210
16. Zhang et al. 2019, early detection of wheel spinning — https://files.eric.ed.gov/fulltext/ED599222.pdf
17. Mu et al., interventions for wheel-spinning students — https://files.eric.ed.gov/fulltext/ED608061.pdf
18. Corbett & Anderson 1994, knowledge tracing — https://link.springer.com/article/10.1007/BF01099821
19. Review of worked examples in programming (ACM TOCE 2022) — https://dl.acm.org/doi/full/10.1145/3560266
20. Faded worked examples experiment, 2025 — https://link.springer.com/article/10.1007/s10758-025-09901-2
21. Nelson et al. 2017, comprehension-first programming — https://dl.acm.org/doi/10.1145/3105726.3106178
22. PRIMM (predict, run, investigate, modify, make) — https://dl.acm.org/doi/10.1145/3287324.3287477
23. Parsons problems as scaffolding for writing code — https://dl.acm.org/doi/10.1145/3501385.3543977
24. Kalyuga & Renkl, expertise reversal effect — https://link.springer.com/article/10.1007/s11251-009-9102-0
25. Shrestha et al. 2020, why learning another language is hard — https://cacm.acm.org/research/here-we-go-again
26. Tshukudu 2022, conceptual transfer between programming languages — https://theses.gla.ac.uk/82984/
27. ReadyToDev, TypeScript before React? — https://readytodev.pro/blog/should-you-learn-typescript-before-react
28. GreatFrontEnd frontend roadmap — https://greatfrontend.com/blog/frontend-developer-roadmap
29. GreatFrontEnd, frontend at big tech (12-week plan) — https://www.greatfrontend.com/blog/how-to-get-frontend-developer-job-at-faang
30. FrontendLead study plan — https://frontendlead.com/handbook/study-plan

## 7. How it fits the app

- **The path** starts as the fixed list in `src/learning-path.ts` (`PATH_ORDER`), checked by a unit test: every TS
  prerequisite comes before the PE topic that needs it, every active topic appears once, and every milestone covers
  only topics before it. Once the planner has written a route (§9), the route's order replaces it, under the same
  rules, checked in code (`src/path-route.ts`).
- **Topic status is derived from the ledger**: a topic is done when every path objective in it has its D1 and D2
  cells (up to its effective target) at `P`. The saved record stays the single source of truth for evidence.
- **Path position** is a separate, scheduling-only field on the learner record, `learningPath` (`startedAt` and the
  time each step was first completed), like the existing `tsTurn` and `careerFocus` fields. It is never evidence. The
  current step is the first step without a completion mark, so a recheck that later reopens a cell shows as a gap
  badge under Review and never moves the learner back. When the path is first switched on, steps already done in
  the record get their marks, so existing progress carries over. After the final milestone, Start next serves the
  remaining D3 and D4 checkpoints in path order.
- **Attempt records and cheat sheets** live in the `study-classroom` database, outside the save, like intake notes.
  D3 evidence earned at a milestone goes into the ledger as normal evidence.
- **AI operations.** Existing: `topic-intake`, `classroom`, `classroom-turn`, question generation and assessment
  (since 2026-12-09 also `class-plan` and the live tutor's session, which get the same attempt record and methods).
  Changed: the classroom prompt gets the attempt record and the list of methods already tried; question generation
  gets the earlier questions to avoid and the target depth. New: `cheat-sheet`, and a milestone question generator
  for unlabelled problems across several topics. New and changed operations get a model choice recorded in
  `AI_MODEL_SELECTION.md` and the usual generate-and-judge check before they ship.
- **Removed from the UI:** the skill tree, the "Continue learning" bar and "Tell the tutor what you know" as a
  separate button (intake is now automatic).
- **Verification:** `npm run typecheck`, `npm test` (including the legacy-save tests unchanged), `npx playwright test`
  and `npm run build`.

## 8. Decisions

1. **X03 (LLM-powered product features)** is dropped from the path (2026-12-03).
2. **Milestone size** grows from 6 problems at milestone 1 to 10 at milestone 5, about two thirds from the latest
   block; the final milestone is sized separately (2026-12-03).
3. **No "this felt out of order" button.** The learner reports order problems directly; the app only records
   repeated detours (2026-12-03).
4. **The route adapts (2026-12-04).** The app teaches one person, so the order is tailored to them as far as the
   prerequisites allow, and re-planned as their results come in (§9). The fixed order of §5 is only the starting
   route. Model and effort for the planner are chosen by reasoning for now and measured once the app is finished.

## 9. The adaptive route

The app teaches one learner. Nothing forces one order on everyone, and how someone learns only shows once they start,
so the route is planned for this learner and re-planned as they go. What stays fixed is the destination: the pinned
curriculum's topics and objectives, what "topic done" means (§2), and the hard prerequisites below. Everything about
the way there can change.

### What the planner decides

A `plan-path` AI call (Opus high, the measured knee, 2026-12-08) returns:

| Field       | Meaning                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| `order`     | Every unfinished topic on the path, in the order to learn them.                                             |
| `testFirst` | Topics the evidence says the learner probably knows: Start next goes straight to the test (test out).       |
| `learner`   | How this learner learns: a short summary, what works, what doesn't. Every class is tailored with it.        |
| `change`    | One plain sentence for the learner when the route changed ("Moved trees earlier: your recursion is solid"). |

### What it reads

- every topic note's profile, and an earlier saved background note if there is one (self-report: a first guess,
  never proof);
- per topic: done or not, cells passed and still open at D1 and D2, tests taken, the attempt record's stuck and
  improving points with the latest assessment of each, rechecks due or failed, and the detours other classes made
  into it (§3);
- class results: which methods were tried, and `payload.recentClasses`, the check results of up to 5 finished
  classes, newest first, as `{key, name, title, finishedAt, checks: [{prompt, verdict}], lecturesTaken?,
lastLectureDone?}` (at most 6 checks each). A class not yet finished is left out, and so is a finished class being
  played again ("Replay the class", "Start over") until the replay reaches its end, because a replay clears the
  verdicts. A topic gives one entry, the class finished last of either kind; a live class's "wrong" is sent as
  `not-yet` and a check it never asked as `skipped`, and watching a live class's recording changes nothing. A live
  class taught in lectures is one entry: its newest finished lecture's title, time and checks, with `lecturesTaken`
  (lectures finished) and `lastLectureDone` (the topic's last lecture is finished). Those two are sent only for a
  topic taught in more than one lecture or whose last lecture is still to come, so a one-lecture class reads as it
  did before lectures (`RecentClass`, `recentClasses` in `src/path-planner.ts`; the store's `liveLectures`);
- the current route and the step in progress, and what triggered this plan.

### When it re-plans

- after every save that changed the learner's record (a test or recheck result);
- after a topic note is saved (the first note writes the first route; until then §5's order applies) or a class
  finishes. A finished class plans once: the "note" plan when the profile rewritten after the class lands, otherwise
  the "class" plan (`createClassPlanGate` in `src/path-planner.ts`). A live class taught in lectures plans only after
  its topic's last lecture: the profile is rewritten after every lecture, but a lecture with more to follow plans
  nothing (the gate's `lastLecture` is false, and while that rewrite runs `quiet(key)` tells the note re-plan to skip
  the profile it lands). A topic with a lecture still to come stays the step in progress;
- at once, when a class records a second detour into the same topic.

Requests are coalesced: one plan runs at a time, and anything that arrives meanwhile triggers one more plan after it.
Plans run in the background; Start next never waits for them.

### Rules checked in code

The planner proposes; `src/path-route.ts` checks, and the route is used straight away with no review step. A reply
that breaks a rule is sent back once with the reason (in the relay); if it still fails, the previous route stays.

- `order` holds every unfinished active topic exactly once and nothing else.
- Hard prerequisites come first. Python: T01 before every other Python topic; T02 before T03, T04, T05, T06 and T08;
  T04 before T05; T09 before T10 and T13; T10 before T11 and T12; T03 and T06 before T12; T03 before T13; T08 and T13
  before T14. TypeScript keeps T01 → T14. Product engineering: every TS topic in `peDependencies` before the PE topic
  that needs it; PE T10 and T11 before T19; PE T05, T06 and T07 before X07. PY T16 is always the last topic. A
  finished topic counts as already before everything.
- **The step in progress stays.** If the current topic has a test or a class under way, it stays first.
- Milestones are placed by code, not the planner: after the 8th, 16th, 24th, 32nd and 40th topic, and the final
  milestone at the end, so each covers what came before it in this learner's route.
- Finished topics keep their place at the front; a completion mark is never moved or removed.

### What it never does

The route is scheduling only, like `learningPath.completed`. It never marks a topic done, never grants or removes
evidence, and a "test first" topic is still only done when its test is passed. Topic notes, any background note and the learner
summary live in the classroom database, outside the save; the route itself (`learningPath.route`) is saved with the
learner record so the scheduler can read it.
