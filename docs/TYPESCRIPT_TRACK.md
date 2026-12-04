# The TypeScript track

Status: **built, 2026-12-03.** The app supports the track and offers to add it from the skill map ("Add the
TypeScript track"), and one click adds it: no review or Adopt step (`src/add-ts-track.ts`). The pinned
repository roadmap is unchanged. The TS part the app ships is `src/curriculum-parts/ts-track.md`; the reasoning
behind its text is in [drafts/typescript-track-roadmap.md](drafts/typescript-track-roadmap.md).

## What the learner decided

- **PY stays as it is**: algorithm practice in Python, a language the learner already knows.
- **A new track, TS**, teaches TypeScript from scratch: JavaScript for a Python programmer, everyday TypeScript, and
  React with TypeScript. It is a separate track (shape (a)), not new PE extensions (shape (b)), because PE's
  breadth tiers would hold TS's applied depth back until every PE D1 checkpoint cleared.
- **Depth: fluent everyday TypeScript.** No type-level programming (conditional types, `infer`, mapped types) and no
  optional advanced unit. Rarely tested topics are added later only if the learner asks.
- **PE ties the tracks together** on a TypeScript/React frontend with a Python backend, which PE already uses
  (`PE:DEC0009`, shared DEC0025). Nothing changes on the backend side.
- **Interleaved, not front-loaded.** A PE task that needs TypeScript waits until the TS topics it needs are taught
  (their class finished and their check passed). PE work that needs no TypeScript (product judgment, the Python
  backend) continues meanwhile.
- **No interview deadline; optimise for learning.** Teach in small steps and apply each step within a day or two.

## How TS differs from PY and PE

PY and PE are diagnose-first breadth tracks: every topic is probed at a tier before anything is taught, and a tier
opens only when the whole track has cleared the one below. That fits a learner who already knows much of the
material. TS is material the learner has never learned, so probing it cold is the waste the classroom redesign
removed ([CLASSROOM.md](CLASSROOM.md)). TS is therefore a **sequential, teach-first track**:

|                             | PY and PE (breadth)               | TS (sequential)                                     |
| --------------------------- | --------------------------------- | --------------------------------------------------- |
| Order                       | Every topic per tier, in rotation | Topic by topic, T01 to T14, in dependency order     |
| First contact with a topic  | A diagnostic probe                | A class, then a check                               |
| What unlocks the next topic | The whole tier's gate             | This topic's D1 and D2 checks passed                |
| Evidence rules              | The track's own                   | The same rules: independent, scoped, never inferred |

Within a topic: **class → D1 check → D2 check.** At that point the topic is _taught_. A topic the learner rates 3
("Interview-ready") skips the class and goes straight to its checks; failing them brings the class back. Taught
topics get the usual delayed reviews (3, 7 and 21 days).

D3 (choose and produce unaided) is the target for most TS objectives. It is assessed once all 14 topics are taught,
on TS's own ratio turns (see "Decisions" 1).

### Track IDs

TS topics are `T01`–`T14` inside track TS, qualified as `TS:T05.2` outside it (roadmap M2). The side-session names
TS01–TS14 map one to one onto `TS:T01`–`TS:T14`.

## Curriculum

14 topics in three families, 56 objectives (4 per topic). Full objective wording, depths, failure modes and
references are in the draft.

| Family                                 | Topics                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F01 JavaScript for a Python programmer | T01 values, equality and truthiness · T02 scope, functions and closures · T03 objects, arrays and collections · T04 modules, npm and runtimes · T05 errors, promises and async       |
| F02 Everyday TypeScript                | T06 annotations, inference and object types · T07 unions and narrowing · T08 everyday generics and utility types · T09 typed data at boundaries and the compiler                     |
| F03 React with TypeScript              | T10 components, props and JSX · T11 state, events and controlled inputs · T12 effects, data fetching and custom hooks · T13 forms, routing and app structure · T14 tooling and tests |

**Boundary with PE.** TS teaches how to write the code; PE assesses product judgment: where state lives, which UX
states exist, caching strategy, and so on. For example, `TS:T12` asks whether you can write an effect with cleanup and
an abortable fetch, while `PE:T05.4` asks whether synchronization was the right tool in the first place.

## Gating PE on TS

A PE objective that reads or produces TypeScript names the TS topics it needs. The rule:

- a PE **D1** task that reads TS code needs each named TS topic at **D1**;
- a PE **D2 or D3** task that produces code needs each named TS topic at **D2** (taught).

A gated PE objective is skipped by PE's scheduler until its prerequisites are met. It does not count as "no runnable
work" while other PE work remains. The map lives in the TS part of the roadmap, so the PE curriculum block and its
digest stay unchanged.

| PE scope                                  | Needs                                                       |
| ----------------------------------------- | ----------------------------------------------------------- |
| T04.2–T04.4                               | TS T02, T05                                                 |
| T05                                       | TS T10, T11 (T05.4 also T12)                                |
| T06                                       | TS T05, T11, T13                                            |
| T07                                       | TS T09, T12                                                 |
| T08, T09                                  | Only their code-producing checkpoints (D2+) need TS T10–T12 |
| T13–T15                                   | Only when the supplied code is frontend code                |
| T18, T19, X07                             | TS T10–T12                                                  |
| X08.1                                     | TS T02, T05, T06                                            |
| X08.2                                     | TS T05, T08                                                 |
| X08.3                                     | TS T10–T12                                                  |
| T01–T03, T10–T12, T16, T17, T20, X03, X09 | Nothing; available now                                      |

"Only when the supplied code is frontend code" (T13–T15) is a property of the task, not the objective: the
scheduler lets those objectives run, and question generation is told to supply backend (Python) code until the
named TS topics are taught.

**X08 overlap.** S0007 sampled an X08.1 closure facet in TypeScript (`S0007-EV01`). Under M4's no-inference rule
it stays PE evidence and does not count toward `TS:T02`. X08 becomes a tie-in that depends on TS, as the table says.

## Scheduling

**Ratio.** While any TS topic is untaught: **2 TS : 1 PE : 1 PY** over a rolling window (pattern TS, PE, TS, PY).
Then **1 PY : 2 PE : 1 TS** until TS's D3 checkpoints clear, and after that back to **1 PY : 2 PE** with TS due
reviews only. Each change is a shared decision, as M3.1 requires.

**Tier-lead limit.** M3.3 would otherwise hold PY and PE at tier 2 until TS clears its tier 1, and TS has no tiers
in the breadth sense. TS is **exempt from the tier-lead limit in both directions**: it neither blocks nor is
blocked. It is gated by the dependency map instead. This is recorded as a shared decision and in the TS contract (below).

**No runnable work.** If TS's next step is waiting (for example the learner has not taken the class), its turn goes
to the next track in the pattern, as M3.2 rule 2 already says. A class is not a primary visit; its check is.

**Tie-ins.** After a TS topic is taught, the next PE visit prefers an objective that the topic just unlocked, so the
new skill is applied within a day or two. Examples: TS types for a FastAPI response (T06 to PE T07), handling an API
error reply (T07), a typed fetch client for the Python API (T05), a component showing that data (T10, T11),
posting a form and showing the backend's validation errors (T13), a `useQuery<T>`-style hook (T08, T12).

## Roadmap changes

The roadmap is integrity-pinned and adopted through the app's roadmap upload (reconcile-roadmap), so these are
drafted as a revision for the learner to review, not edited in place:

1. **New Part TS** with its own operating contract, a progress block (`BEGIN TS_PROGRESS`), and a curriculum block
   (`BEGIN TS_CURRICULUM`) with a new `ts_curriculum_sha256` in the front matter. It holds the curriculum, the
   sequential mode, and the PE dependency map.
2. **Merge rules stay byte-identical.** The app refuses any adopted revision that changes them (`PROTECTED_BLOCKS`
   in `src/roadmap-structure.ts`), and M7 already says how to add a track. The three-track ratio, the exemption from
   the tier-lead limit and the PE prerequisite rule are carried by the shared decision and by a "Cross-track rules"
   section in the TS contract.
3. **Shared progress**: `tracks: [PY, PE, TS]`, S0.1 and S0.2 rows for TS, a shared decision for the new track, its
   ratio and its exemption, and a merged revision row.
4. **PY and PE blocks are unchanged**, and so are all three existing digests.

The revision is built from the learner's **current** roadmap, not the repo's pinned revision 9: the learner's saved
roadmap has moved on since then. The app builds it, so no file is assembled by hand (step 7 below).

## App changes

The app assumes exactly two tracks in about thirty places. A roadmap with a third track would be refused by today's
parser, so the app work comes **before** the upload. In order:

1. **Track registry: done 2026-12-02.** `src/tracks.ts` holds `BREADTH_TRACKS` (PY, PE), `SEQUENTIAL_TRACKS` (TS),
   `TrackId` and `TRACK_MODES`. `Track` in `model.ts` keeps meaning the breadth tracks, so no saved record type
   changed. The literal two-track loops in the scheduler, gates, adoption, review, export and assessment code now
   loop over `BREADTH_TRACKS`. The tier-lead limit compares against the lowest highest-cleared tier among the other
   breadth tracks (M7). `study-map.ts`, `classroom-store.ts`, `classroom-triage.ts` and `main.ts` still list PY and
   PE themselves and move in step 6. A sequential track gets no scheduling, and no ledger state is saved for it,
   until step 3.
2. **Parser and importer: done 2026-12-02.** The front matter `tracks:` list may add TS. A TS part is read into
   `roadmap.sequential.TS` (objectives from its ledger, scope text from its curriculum, topics in order), and
   `ts_curriculum_sha256` must be present exactly when the part is, and must match. `import-curriculum.mjs` checks
   it when declared. A roadmap without TS parses exactly as before, and exporting a TS-bearing roadmap keeps the TS
   blocks byte-identical. A revision whose only change is an added TS part passes the adoption review: everything
   else is still compared byte for byte (`tests/tracks.test.ts`).
3. **Teach-first scheduling: done 2026-12-03.** TS is a full track in the existing machinery, so its checks use the same
   question, tutor, assessment, evidence and review code as PE. `Track` still means PY or PE, `TrackId` adds TS,
   and `roadmap.tracks.TS` / `ledger.tracks.TS` are optional. TS gives a due review first. Otherwise it serves the first
   topic in order with an objective whose D1 is not passed, then D2, and D3 in order once every D1 and D2 has passed.
   It is exempt from the tier-lead limit both ways. A saved ledger without TS state gains it only when the roadmap
   has TS. Every TS topic is taught first: Start next opens its class first (docs/LEARNING_PATH.md §2), unless the tutor read
   the learner's note as interview-ready.
4. **Ratio: done 2026-12-03.** The saved PY → PE → PE position keeps its meaning. TS has its own optional counters:
   - while teaching, TS, PE, TS, PY (the breadth turns alternate without moving the PY → PE → PE position);
   - in the D3 phase, every fourth visit is TS and the other visits follow PY → PE → PE;
   - once complete, every fourth visit is TS, but only when a TS review is due.

   A track with no runnable work passes its turn on (`src/roadmap-ts.ts`, `src/learner.ts`).

5. **Prerequisite gating: done 2026-12-03.** The dependency map is read from the TS curriculum (`peDependencies`). A
   gated PE objective is skipped without counting a visit or a gap. While TS T10–T12 are untaught, PE T13–T15 tasks
   carry a `codeNote` asking the question writer for backend (Python) code. Among runnable PE work, an objective that
   a TS topic unlocked in the last three days comes first. A PE topic's panel names the TS topics it is still waiting
   for, using the scheduler's own rule.
6. **Skill map and classroom: done 2026-12-03.** The map gains a TypeScript path: the 14 topics in order, marked as
   taught, current (up next), in progress or not started, with D3 progress after teaching. The classroom, the
   classroom topic list includes the next three untaught TS topics (the learn-first card and the "Tell the tutor" button were later replaced by the learning path, docs/LEARNING_PATH.md).
7. **Adding the track from the app: done 2026-12-03.** While the roadmap has no TS part, the skill map offers "Add
   the TypeScript track". Its button builds the next revision from the learner's current roadmap export
   (`src/ts-track-candidate.ts`):
   - the shipped TS part (`src/curriculum-parts/ts-track.md`) is appended;
   - the next two free decision numbers, the new revision number, the parent checksum and the TS checksum are filled
     in;
   - the shared-progress rows are added;
   - the merge rules and the PY and PE blocks stay byte-identical.

   The click adds it at once (`src/add-ts-track.ts`, decided 2026-12-04: setup the app can do needs no learner
   review). The app-built revision still passes every local check an uploaded file gets (direct descent, protected
   blocks byte-identical, active work unchanged, integrity), is recorded as a local `study-mode` reconciliation with
   a backup of the previous ledger, and is adopted and saved. No AI call is made. The page then reloads so every view
   picks up the track. The intro table outside `SHARED_PROGRESS` is left as it is, because the adoption check
   allows no other change outside the TS part.

**Adopted tracks are extensions of the source.** The bundled pinned roadmap stays the curriculum source: the
learner's ledger is bound to its checksum, and its integrity checks are unchanged. Adopting TS stores the TS part's
text and checksum on the ledger (`extensions.TS`). On every load, and after adoption, `composeRoadmap` attaches the TS
track to the source, and export writes the TS part back out. The other option was to make the bundled source include
TS. That would change the source checksum every existing save is bound to, which the project's save-protection rules
forbid without a migration.

## Decisions

The roadmap draft encodes these. A later change means editing the draft as well. The draft lives in `docs/drafts/`,
which Prettier skips: the roadmap parser needs its tables exactly as written (`| T01.1 | D3 |`, no padding).

1. **TS D3 after teaching: decided 2026-12-02.** TS keeps **1** visit in the post-teaching ratio (1 PY : 2 PE :
   1 TS) until its D3 checkpoints clear, then drops to due reviews only. The learner chose the option best for
   learning over the lighter alternative (D2 targets with unaided TypeScript shown only inside PE tasks), which
   would let PE evidence stand in for TS skill.
2. **Self-rating 3 skips the class.** As drafted: the check comes first, and the class follows only if the check
   shows a gap.
3. **T04 (modules, npm) comes fourth.** It gates nothing in PE, so it could move to just before T14 if the learner
   would rather reach React sooner.
