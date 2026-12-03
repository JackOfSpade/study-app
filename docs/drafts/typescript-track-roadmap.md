# Draft roadmap revision: track TS (TypeScript)

Status: **draft for review, 2026-12-02. Not adopted.** Design and reasons: [../TYPESCRIPT_TRACK.md](../TYPESCRIPT_TRACK.md).

This is the text to add to the merged roadmap once the app can read a third track (TYPESCRIPT_TRACK.md, "App
changes", steps 1 to 5). It is written against the structure of merged revision 9 but must be applied to the
learner's **current** roadmap, exported from the app, as the next merged revision. The PY and PE blocks, the merge-rules block, and
their digests do not change (section 3). `ts_curriculum_sha256` is computed over the final TS curriculum bytes when
the revision is assembled.

Placeholders: `DEC_TS_TRACK` and `DEC_TS_RATIO` stand for the next two shared decision numbers at adoption, and
`REV` for the next merged revision.

Counts: 14 topics, 56 objectives; 42 target D3 and 14 target D2; 56 D1 + 56 D2 + 42 D3 = 154 required
checkpoint cells.

---

## 1. Front matter

```yaml
tracks: [PY, PE, TS]
ts_curriculum_sha256: "<computed at assembly>"
```

## 2. Shared progress additions

### Intro table row

| Track | Scope | Origin | Lineage at merge |
|---|---|---|---|
| **TS** | TypeScript and React for a Python programmer: 14 topics, 56 objectives | New track, `DEC_TS_TRACK` | Added at merged revision REV; no study yet |

### S0.1 dashboard row

| Track | Active tier / phase / wave / lap | Sweep | Required checkpoint passes | Pending or unfinished | Next track action |
|---|---|---|---|---|---|
| TS | Sequential / T01 / TEACH | 0/14 topics taught | 0/154; D1 0/56; D2 0/56 | None | Class for T01, then its D1 check |

### S0.2 changes

| Field | Value |
|---|---|
| Interleave mode | RATIO 2 TS : 1 PE : 1 PY (pattern TS, PE, TS, PY) while any TS topic is untaught (`DEC_TS_RATIO`); then RATIO 1 PY : 2 PE : 1 TS until TS D3 clears; then RATIO 1 PY : 2 PE with TS due reviews only |
| Tier-lead status | Add: TS is exempt from the tier-lead limit in both directions (`DEC_TS_TRACK`); PE objectives that need TypeScript wait for the TS topics named in the TS dependency map |

### S0.3 decisions

| Decision ID | Date / session | Type | Affected scope | Reason and authority | Revisit / expiry | Status |
|---|---|---|---|---|---|---|
| DEC_TS_TRACK | 2026-12-02 / structural | TRACK_ADDED | New track TS under M7; PE scheduling | Learner asked to learn TypeScript from scratch for frontend product work, keeping Python for algorithms and PE's TypeScript/React + Python stack (`PE:DEC0009`, DEC0025). Chosen: a separate sequential, teach-first track rather than PE extensions, because PE's breadth tiers would hold applied TypeScript until every PE D1 checkpoint cleared. Scope is fluent everyday TypeScript; type-level programming is excluded unless the learner asks. TS is exempt from the tier-lead limit in both directions; PE objectives that read or produce TypeScript are gated by the TS dependency map instead. PE evidence, including `S0007-EV01` (PE:X08.1), never counts toward TS (M4) | Revisit if the learner adds advanced TypeScript scope or pauses the track | ACTIVE |
| DEC_TS_RATIO | 2026-12-02 / structural | TRACK_BALANCE | Cross-track ratio | Learner has no interview deadline and asked to optimise for learning: teach in small steps and apply each within a day or two. 2 TS : 1 PE : 1 PY while TS topics remain untaught; 1 PY : 2 PE : 1 TS until TS D3 clears; then 1 PY : 2 PE (DEC0019) | Learner may change the ratio at any time | ACTIVE |

### S0.5 revision row

| Merged revision | Date | Change | Learning credit |
|---|---|---|---|
| REV | <date> | Added track TS (`DEC_TS_TRACK`, `DEC_TS_RATIO`) under M7: new Part TS with contract (including its cross-track rules), progress block, and curriculum. Merge rules, PY and PE blocks unchanged | None |

---

## 3. Merge rules stay unchanged

The merge-rules block is protected: the app refuses an adopted revision that changes a byte of it
(`PROTECTED_BLOCKS` in `src/roadmap-structure.ts`). M7 already says how a track is added: round-robin alternation,
and the tier-lead limit measured against the other tracks. So the cross-track rules TS needs are carried by the
shared decision `DEC_TS_TRACK` and by the TS operating contract below ("Cross-track rules"), not by edits to M1, M3
or M6. `merge_rules_sha256` keeps its current value.

---

## 4. New Part TS

# Part TS — TypeScript and React track

## AI operating contract

**Mode: `SEQUENTIAL_TEACH_FIRST`** (see "Cross-track rules" below). The learner has not learned this material, so topics are
taught before they are assessed rather than diagnosed cold.

- **Order.** Topics are worked in curriculum order, T01 to T14. The next topic opens once the current one is taught.
- **Within a topic.** Teach first (a class), then one check visit per depth: D1, then D2. When D2 is independently
  verified, the topic is _taught_: its delayed reviews start (3, 7, then 21 days) and the PE objectives it unlocks
  in the dependency map become runnable once all their other named topics are taught.
- **A topic the learner rates "Interview-ready".** The class is skipped and the checks run first. A check that
  shows a gap brings the class back for that topic before the check is retried.
- **D3.** After all 14 topics are taught, D3 checks run in curriculum order on TS's ratio turns (`DEC_TS_RATIO`).
- **Evidence.** The shared evidence rules apply unchanged: independent, scoped to the objective, never inferred from
  another track. A class, its check answers inside the class, and its chat are never evidence. Only the scheduled
  check is.
- **Practice language and style.** Valid, idiomatic TypeScript (DEC0025, DEC0027). Show JavaScript runtime
  behaviour in TypeScript. Examples lean on the learner's Python: compare with Python where that helps and name the
  trap where Python habits mislead.
- **Tie-ins.** After a topic is taught, PE's next turn prefers an objective that topic unlocked, so the new skill is
  applied within a day or two.

**Cross-track rules** (recorded under `DEC_TS_TRACK`; the merge rules are unchanged and M7 governs adding the track):

- **Ratio.** The shared ratio names every track that receives ordinary visits (`DEC_TS_RATIO`, served as a
  pattern such as TS, PE, TS, PY). A track whose turn has no runnable work passes it to the next track in the
  pattern (M3.2 rule 2).
- **No tiers, no tier-lead limit.** TS has no breadth tiers. It is exempt from the tier-lead limit (M3.3) in both
  directions: it neither blocks PY or PE nor is blocked by them.
- **Prerequisites for PE.** The dependency map (TS curriculum, section 3) names, for some PE objectives, the TS
  topics they need. A listed PE objective is not runnable until each named topic has reached the stated depth. PE
  skips it without counting a visit or a gap and continues with its other runnable work. The map only changes what
  is runnable. It never changes evidence, targets or gates, and a pass in one track still says nothing about
  another (M4).
- **Validation.** On save, check that no PE objective in the dependency map has newly assigned work while a named
  TS topic is below its stated depth.

<!-- BEGIN TS_PROGRESS -->

## 0. AI-managed state

### 0.1 Sequence board

| Topic | Name | Step | D1 | D2 | D3 | Taught on | Review due |
|---|---|---|---|---|---|---|---|
| T01 | Values, equality, and truthiness | TEACH | 0/4 | 0/4 | 0/3 | — | — |
| T02 | Scope, functions, and closures | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T03 | Objects, arrays, and collections | LOCKED | 0/4 | 0/4 | 0/4 | — | — |
| T04 | Modules, npm, and runtimes | LOCKED | 0/4 | 0/4 | 0/1 | — | — |
| T05 | Errors, promises, and async | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T06 | Annotations, inference, and object types | LOCKED | 0/4 | 0/4 | 0/4 | — | — |
| T07 | Unions and narrowing | LOCKED | 0/4 | 0/4 | 0/4 | — | — |
| T08 | Everyday generics and utility types | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T09 | Typed data at boundaries and the compiler | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T10 | Components, props, and JSX | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T11 | State, events, and controlled inputs | LOCKED | 0/4 | 0/4 | 0/4 | — | — |
| T12 | Effects, data fetching, and custom hooks | LOCKED | 0/4 | 0/4 | 0/3 | — | — |
| T13 | Forms, routing, and app structure | LOCKED | 0/4 | 0/4 | 0/2 | — | — |
| T14 | Tooling and tests | LOCKED | 0/4 | 0/4 | 0/2 | — | — |

### 0.2 Sequential scheduler and resume packet

| Field | Current value |
|---|---|
| Mode | SEQUENTIAL_TEACH_FIRST |
| Active topic / step | T01 / TEACH |
| Topics taught | 0/14 |
| Next action | Class for T01, then its D1 check |
| Unfinished attempt | None |
| Due reviews | None |
| Save anchor | Track TS added at merged revision REV |

### 0.4 Objective checkpoint ledger

Same codes as PE 0.4: `U` unassessed, `G` gap or assisted only, `P` independently verified, `R` retest, `—` not
required. Routes for TS are `LEARN` (class first), `PROBE` (class skipped by rating), `GAP_ONLY`, `RETEST`, and
`PAUSED`.

| Objective | Target | D1 | D2 | D3 | D4 | Route | Proof / gap refs | Review due |
|---|---|---|---|---|---|---|---|---|
| T01.1 | D3 | U | U | U | — | LEARN | — | — |
| T01.2 | D3 | U | U | U | — | LEARN | — | — |
| T01.3 | D2 | U | U | — | — | LEARN | — | — |
| T01.4 | D3 | U | U | U | — | LEARN | — | — |
| T02.1 | D3 | U | U | U | — | LEARN | — | — |
| T02.2 | D3 | U | U | U | — | LEARN | — | — |
| T02.3 | D3 | U | U | U | — | LEARN | — | — |
| T02.4 | D2 | U | U | — | — | LEARN | — | — |
| T03.1 | D3 | U | U | U | — | LEARN | — | — |
| T03.2 | D3 | U | U | U | — | LEARN | — | — |
| T03.3 | D3 | U | U | U | — | LEARN | — | — |
| T03.4 | D3 | U | U | U | — | LEARN | — | — |
| T04.1 | D3 | U | U | U | — | LEARN | — | — |
| T04.2 | D2 | U | U | — | — | LEARN | — | — |
| T04.3 | D2 | U | U | — | — | LEARN | — | — |
| T04.4 | D2 | U | U | — | — | LEARN | — | — |
| T05.1 | D3 | U | U | U | — | LEARN | — | — |
| T05.2 | D2 | U | U | — | — | LEARN | — | — |
| T05.3 | D3 | U | U | U | — | LEARN | — | — |
| T05.4 | D3 | U | U | U | — | LEARN | — | — |
| T06.1 | D3 | U | U | U | — | LEARN | — | — |
| T06.2 | D3 | U | U | U | — | LEARN | — | — |
| T06.3 | D3 | U | U | U | — | LEARN | — | — |
| T06.4 | D3 | U | U | U | — | LEARN | — | — |
| T07.1 | D3 | U | U | U | — | LEARN | — | — |
| T07.2 | D3 | U | U | U | — | LEARN | — | — |
| T07.3 | D3 | U | U | U | — | LEARN | — | — |
| T07.4 | D3 | U | U | U | — | LEARN | — | — |
| T08.1 | D3 | U | U | U | — | LEARN | — | — |
| T08.2 | D3 | U | U | U | — | LEARN | — | — |
| T08.3 | D3 | U | U | U | — | LEARN | — | — |
| T08.4 | D2 | U | U | — | — | LEARN | — | — |
| T09.1 | D3 | U | U | U | — | LEARN | — | — |
| T09.2 | D3 | U | U | U | — | LEARN | — | — |
| T09.3 | D2 | U | U | — | — | LEARN | — | — |
| T09.4 | D3 | U | U | U | — | LEARN | — | — |
| T10.1 | D3 | U | U | U | — | LEARN | — | — |
| T10.2 | D3 | U | U | U | — | LEARN | — | — |
| T10.3 | D3 | U | U | U | — | LEARN | — | — |
| T10.4 | D2 | U | U | — | — | LEARN | — | — |
| T11.1 | D3 | U | U | U | — | LEARN | — | — |
| T11.2 | D3 | U | U | U | — | LEARN | — | — |
| T11.3 | D3 | U | U | U | — | LEARN | — | — |
| T11.4 | D3 | U | U | U | — | LEARN | — | — |
| T12.1 | D3 | U | U | U | — | LEARN | — | — |
| T12.2 | D3 | U | U | U | — | LEARN | — | — |
| T12.3 | D3 | U | U | U | — | LEARN | — | — |
| T12.4 | D2 | U | U | — | — | LEARN | — | — |
| T13.1 | D3 | U | U | U | — | LEARN | — | — |
| T13.2 | D2 | U | U | — | — | LEARN | — | — |
| T13.3 | D2 | U | U | — | — | LEARN | — | — |
| T13.4 | D3 | U | U | U | — | LEARN | — | — |
| T14.1 | D2 | U | U | — | — | LEARN | — | — |
| T14.2 | D2 | U | U | — | — | LEARN | — | — |
| T14.3 | D3 | U | U | U | — | LEARN | — | — |
| T14.4 | D3 | U | U | U | — | LEARN | — | — |

### 0.5 Assessment evidence register

| Evidence | Session / attempt | Objective / depth | Result | Facets | Notes |
|---|---|---|---|---|---|

### 0.10 Session history

| Session | Date | Visits | Evidence | Handoff |
|---|---|---|---|---|

### 0.11 Revision and migration history

| Merged revision | Change |
|---|---|
| REV | Track created empty under `DEC_TS_TRACK` |

<!-- END TS_PROGRESS -->

<!-- BEGIN TS_CURRICULUM -->

## 1. Scope and depth

The root is fluent everyday TypeScript for frontend product work, learned by a programmer fluent in Python. Depths
use PE's definitions (PE Section 2.3): D1 recognise and explain, D2 trace or apply a named mechanism, D3 choose and
produce unaided. There is no D4 and no tier structure. Excluded from the default scope (`DEC_TS_TRACK`):
conditional types, `infer`, mapped and template-literal types, and other type-level programming; class-heavy
object-oriented TypeScript; framework internals.

| Family | Branch | Topics |
|---|---|---|
| F01 | JavaScript for a Python programmer | T01, T02, T03, T04, T05 |
| F02 | Everyday TypeScript | T06, T07, T08, T09 |
| F03 | React with TypeScript | T10, T11, T12, T13, T14 |

## 2. Topics and stable objective definitions

### T01 — Values, equality, and truthiness

**Family:** F01 JavaScript for a Python programmer. **Builds on:** T02, T03 and every later topic.

**Common failure modes:** A Python-style `==` comparison of objects; `if (count)` dropping a valid 0; `null` and `undefined` treated as one thing by accident; `NaN` compared with `===`.

| Objective | Target capability | Required depth |
|---|---|---|
| T01.1 | Predict comparisons and boolean contexts with `===` versus `==`, truthy and falsy values, and `NaN`, and use the comparison idiomatic code uses. | D3 |
| T01.2 | Distinguish `null`, `undefined`, and a missing property, and handle each deliberately with defaults or optional fields. | D3 |
| T01.3 | Explain where JavaScript's number and string model differs from Python's (one number type, no integer division, template literals) and avoid the resulting bugs. | D2 |
| T01.4 | Distinguish primitives from objects in assignment and comparison, including that objects compare by reference. | D3 |

**Not necessary at default scope:** Type coercion tables beyond the everyday cases; `BigInt`; `Symbol`; `typeof null` trivia as an end in itself.

### T02 — Scope, functions, and closures

**Family:** F01 JavaScript for a Python programmer. **Builds on:** T01.

**Common failure modes:** `var` habits; a closure in a loop capturing the final value; methods losing `this` when passed as callbacks; clever one-liners where a plain function reads better (DEC0027).

| Objective | Target capability | Required depth |
|---|---|---|
| T02.1 | Choose `const` or `let` and predict block scope, including per-iteration bindings in loops. | D3 |
| T02.2 | Write function declarations, arrow functions, default and rest parameters, and callbacks in idiomatic style. | D3 |
| T02.3 | Predict closure behaviour: captured variables, state kept between calls, and stale captured values. | D3 |
| T02.4 | Predict what `this` refers to in methods, callbacks, and arrow functions at the everyday level, and prefer code that does not depend on it. | D2 |

**Not necessary at default scope:** Prototype chains; `call`/`apply`/`bind` beyond recognition; generators; `var` hoisting puzzles.

### T03 — Objects, arrays, and collections

**Family:** F01 JavaScript for a Python programmer. **Builds on:** T01, T02.

**Common failure modes:** Mutating a prop or state object in place; `sort()` mutating a shared array; `||` replacing a valid `0` or `""`; deep data copied with spread.

| Objective | Target capability | Required depth |
|---|---|---|
| T03.1 | Use destructuring, spread, and rest to read and build objects and arrays without mutating inputs. | D3 |
| T03.2 | Transform data with `map`, `filter`, `reduce`, `find`, `some`/`every`, and `sort`, knowing which methods mutate. | D3 |
| T03.3 | Use optional chaining and nullish coalescing correctly, distinguishing `??` from ` |  | `. | D3 |
| T03.4 | Choose between plain objects, arrays, `Map`, and `Set`, and predict shallow versus deep copies. | D3 |

**Not necessary at default scope:** `WeakMap`, property descriptors, `Object.defineProperty`, typed arrays.

### T04 — Modules, npm, and runtimes

**Family:** F01 JavaScript for a Python programmer. **Builds on:** T02.

**Common failure modes:** Mixing default and named imports; a browser-only API used in Node code; believing types exist at runtime; committing without the lockfile.

| Objective | Target capability | Required depth |
|---|---|---|
| T04.1 | Read and write ES module imports and exports (named, default, type-only) and fix a wrong or missing import. | D3 |
| T04.2 | Explain `package.json`, dependencies versus devDependencies, lockfiles, and npm scripts, and run a project's scripts. | D2 |
| T04.3 | Distinguish what runs in the browser from what runs in Node (globals, DOM, file system, environment variables) and where a bundler fits. | D2 |
| T04.4 | Explain that TypeScript is compiled or stripped before it runs and that its types do not exist at runtime. | D2 |

**Not necessary at default scope:** CommonJS interop details, bundler configuration, publishing packages, monorepo tooling.

### T05 — Errors, promises, and async

**Family:** F01 JavaScript for a Python programmer. **Builds on:** T02, T03.

**Common failure modes:** A forgotten `await`; sequential awaits where the work is independent; a caught error used as if it were an `Error`; `response.ok` never checked; a request that outlives the screen that made it.

| Objective | Target capability | Required depth |
|---|---|---|
| T05.1 | Throw, catch, and rethrow errors, and narrow a caught `unknown` before using it. | D3 |
| T05.2 | Predict the order of synchronous code, promise callbacks, and timers in a small snippet. | D2 |
| T05.3 | Write async functions with `await` and error handling, and run independent work in parallel with `Promise.all` or `Promise.allSettled`. | D3 |
| T05.4 | Fetch JSON over HTTP: check the status, parse the body, handle network failure, and cancel with `AbortController`. | D3 |

**PE tie-in once taught:** A typed fetch client for the Python API (PE T04.3, X08.1).

**Not necessary at default scope:** Writing promise implementations, microtask-queue internals beyond ordering a small snippet, streams, workers.

### T06 — Annotations, inference, and object types

**Family:** F02 Everyday TypeScript. **Builds on:** T01–T05.

**Common failure modes:** Annotating everything or nothing; `{}` or `object` used as a type; silencing an error with `any` instead of reading it.

| Objective | Target capability | Required depth |
|---|---|---|
| T06.1 | Decide where to annotate and where to rely on inference (parameters, return types, empty collections). | D3 |
| T06.2 | Model data with interfaces and type aliases, optional and `readonly` fields, and say when each is used. | D3 |
| T06.3 | Type functions and callbacks, including function types and optional parameters. | D3 |
| T06.4 | Read a TypeScript compiler error and fix the code rather than silencing it. | D3 |

**PE tie-in once taught:** TS types for a FastAPI response (PE T07).

**Not necessary at default scope:** Declaration merging, namespaces, enums beyond reading one, class-heavy object-oriented TypeScript.

### T07 — Unions and narrowing

**Family:** F02 Everyday TypeScript. **Builds on:** T06.

**Common failure modes:** Optional fields standing in for states that cannot coexist; a `switch` that silently misses a new case; `any` on untrusted input.

| Objective | Target capability | Required depth |
|---|---|---|
| T07.1 | Model values that can be one of several shapes with union and literal types. | D3 |
| T07.2 | Narrow with `typeof`, `in`, `instanceof`, equality, and truthiness checks, and predict the narrowed type. | D3 |
| T07.3 | Model UI and request states as a discriminated union (idle, loading, success, error) and handle every case, with an exhaustiveness check. | D3 |
| T07.4 | Choose `unknown` over `any` for untrusted values and narrow them safely. | D3 |

**PE tie-in once taught:** Handling an API error reply as a discriminated union (PE T06, T07).

**Not necessary at default scope:** User-defined type predicates beyond reading one, assertion functions, conditional types.

### T08 — Everyday generics and utility types

**Family:** F02 Everyday TypeScript. **Builds on:** T06, T07.

**Common failure modes:** Copy-pasted near-identical types; a generic parameter that is used once and adds nothing; `Partial` hiding fields that are really required.

| Objective | Target capability | Required depth |
|---|---|---|
| T08.1 | Read and use generic library signatures such as `Array<T>`, `Promise<T>`, `Record<K, V>`, and `useState<T>`. | D3 |
| T08.2 | Write a simple generic function or type with one or two type parameters and a constraint where needed. | D3 |
| T08.3 | Derive types with `Partial`, `Pick`, `Omit`, `Record`, and `ReturnType` instead of duplicating them. | D3 |
| T08.4 | Recognise when a generic is unnecessary and a concrete type is clearer. | D2 |

**PE tie-in once taught:** A `useQuery<T>`-style hook (PE X08.2).

**Not necessary at default scope:** Conditional types, `infer`, mapped and template-literal types, variance annotations (learner decision 2026-12-02).

### T09 — Typed data at boundaries and the compiler

**Family:** F02 Everyday TypeScript. **Builds on:** T05, T07, T08.

**Common failure modes:** Casting `response.json()` with `as` and trusting it; types drifting from the backend; `!` sprinkled to quiet the compiler; strict mode switched off.

| Objective | Target capability | Required depth |
|---|---|---|
| T09.1 | Type an API response and explain why compile-time types do not validate runtime data. | D3 |
| T09.2 | Validate untrusted data at a boundary with a runtime schema (for example Zod) and derive the static type from it. | D3 |
| T09.3 | Use types generated from a backend contract (OpenAPI from FastAPI and Pydantic) and keep them in sync. | D2 |
| T09.4 | Explain the risks of `as`, non-null `!`, and `any`, what strict mode turns on, and the `tsconfig` settings an everyday project relies on. | D3 |

**PE tie-in once taught:** Validating a FastAPI response at the client boundary (PE T07).

**Not necessary at default scope:** Writing a code generator, project references, declaration files for untyped libraries beyond reading one.

### T10 — Components, props, and JSX

**Family:** F03 React with TypeScript. **Builds on:** T03, T06, T07.

**Common failure modes:** Index keys on reorderable lists; logic with side effects in render; prop types duplicated by hand.

| Objective | Target capability | Required depth |
|---|---|---|
| T10.1 | Write function components with typed props, including `children` and optional props. | D3 |
| T10.2 | Render lists with stable keys and conditional content with idiomatic JSX. | D3 |
| T10.3 | Compose components and pass callbacks as props with correct types. | D3 |
| T10.4 | Predict a render from props and explain why rendering must be pure. | D2 |

**PE tie-in once taught:** A component showing the API's data (PE T05).

**Not necessary at default scope:** Class components, legacy lifecycle methods, render props and higher-order components beyond reading one.

### T11 — State, events, and controlled inputs

**Family:** F03 React with TypeScript. **Builds on:** T10.

**Common failure modes:** Mutating state and wondering why nothing re-renders; reading state right after setting it; the wrong event type in a handler.

| Objective | Target capability | Required depth |
|---|---|---|
| T11.1 | Hold state with `useState`, typed explicitly where inference is not enough, and update arrays and objects immutably. | D3 |
| T11.2 | Handle typed events (click, change, submit, keyboard) and read their values correctly. | D3 |
| T11.3 | Build controlled inputs and lift state to the component that owns it. | D3 |
| T11.4 | Predict when state updates apply: batching, functional updates, and stale values in handlers. | D3 |

**PE tie-in once taught:** Interactive state for that component (PE T05.3).

**Not necessary at default scope:** `useReducer` beyond reading one, external state libraries, concurrent-rendering internals.

### T12 — Effects, data fetching, and custom hooks

**Family:** F03 React with TypeScript. **Builds on:** T05, T09, T11.

**Common failure modes:** An effect with a missing or excessive dependency; no cleanup for a subscription; a slow earlier response overwriting a newer one; an effect used for logic that belongs in an event handler.

| Objective | Target capability | Required depth |
|---|---|---|
| T12.1 | Write an effect with correct dependencies and cleanup, and recognise logic that does not belong in an effect. | D3 |
| T12.2 | Fetch data in a component with typed loading, error, and success states, ignoring or aborting stale requests. | D3 |
| T12.3 | Extract a typed custom hook that hides fetching or subscription logic. | D3 |
| T12.4 | Read code that uses a server-state library (TanStack Query) and explain what it replaces. | D2 |

**PE tie-in once taught:** Loading, error, and stale-request handling for real data (PE T05.4, T07).

**Not necessary at default scope:** Suspense data fetching, server components, writing a cache library.

### T13 — Forms, routing, and app structure

**Family:** F03 React with TypeScript. **Builds on:** T09, T11, T12.

**Common failure modes:** Server validation errors dropped on the floor; double submission; one 800-line component; context used for every piece of state.

| Objective | Target capability | Required depth |
|---|---|---|
| T13.1 | Build a form with client-side validation, submission state, and display of server-side validation errors. | D3 |
| T13.2 | Use client-side routing with route parameters and navigation at the everyday level. | D2 |
| T13.3 | Organise a small app into components, hooks, an API client, and types that a reviewer can navigate. | D2 |
| T13.4 | Share state across distant components with context, and choose between context and props. | D3 |

**PE tie-in once taught:** Posting a form to the backend and showing its validation errors (PE T06).

**Not necessary at default scope:** Form-library internals, router data APIs beyond reading one, micro-frontends.

### T14 — Tooling and tests

**Family:** F03 React with TypeScript. **Builds on:** T04, T10–T12.

**Common failure modes:** Assuming the dev server type-checks; tests that query by CSS class; testing implementation details instead of behaviour.

| Objective | Target capability | Required depth |
|---|---|---|
| T14.1 | Run a Vite TypeScript project: dev server, production build, and type-check as separate steps. | D2 |
| T14.2 | Read and act on ESLint and type-check output, including in CI. | D2 |
| T14.3 | Write unit tests with Vitest for functions and hooks. | D3 |
| T14.4 | Write component tests with Testing Library that query by role and simulate user events. | D3 |

**PE tie-in once taught:** Tests for a PE feature's component (PE T13 with frontend code).

**Not necessary at default scope:** Writing build plugins, end-to-end test frameworks (covered by PE), configuring a bundler from scratch.

## 3. Dependency map for PE (see "Cross-track rules")

A PE **D1** task that reads TypeScript needs each named TS topic at D1. A PE **D2 or D3** task that produces code
needs each named topic taught (D2). Objectives not listed are not gated.

| PE scope | TS topics needed | Note |
|---|---|---|
| PE:T04.2, PE:T04.3, PE:T04.4 | T02, T05 |  |
| PE:T05.1–PE:T05.3, PE:T05.5 | T10, T11 |  |
| PE:T05.4 | T10, T11, T12 |  |
| PE:T06 (all objectives) | T05, T11, T13 |  |
| PE:T07 (all objectives) | T09, T12 |  |
| PE:T08, PE:T09 at D2 and above | T10, T11, T12 | D1 is not gated |
| PE:T13, PE:T14, PE:T15 | T10, T11, T12 | Only when the task supplies frontend code. Until these are taught, PE tasks for T13–T15 use backend (Python) code |
| PE:T18, PE:T19 (all objectives) | T10, T11, T12 |  |
| PE:X07 (all objectives) | T10, T11, T12 |  |
| PE:X08.1 | T02, T05, T06 |  |
| PE:X08.2 | T05, T08 |  |
| PE:X08.3 | T10, T11, T12 |  |

Not gated: PE:T01–PE:T03, PE:T04.1, PE:T04.5, PE:T10–PE:T12, PE:T16, PE:T17, PE:T20, PE:X03, PE:X09.

**Existing PE evidence stays PE evidence.** `S0007-EV01` (PE:X08.1, a TypeScript closure facet) counts toward
nothing in TS (M4). X08 work already recorded is kept. Further X08 work waits for its named TS topics.

## 4. References

TypeScript Handbook (typescriptlang.org/docs/handbook); MDN JavaScript Guide; react.dev (Learn); TanStack Query
docs; Vitest and Testing Library docs. Version-specific API details are checked against the current docs when a
class or check is written, not memorised from this file.

<!-- END TS_CURRICULUM -->
