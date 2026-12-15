/**
 * The study home: where the learning path stands, the done topics to review,
 * and the read-only numbered curriculum. Pure; every model or learner string
 * is escaped.
 */
import { focusOf } from "./career-profile";
import { escapeHtml as esc } from "./html";
import type { LearnerLedger } from "./learning-model";
import {
  pathObjectives,
  pathOverview,
  pathSteps,
  type PathOverviewStep,
  type PathStep,
} from "./learning-path";
import { QUICK_LIMITS, type LessonCard } from "./lesson-cards";
import type { Roadmap, StudyRecord } from "./model";
import { latestTopicAssessment } from "./topic-assessment";
import { roadmapTrack, type TrackId } from "./tracks";

export type HomeView = "home" | "review" | "curriculum";

export const STATUS_ICONS = {
  done: "✓",
  current: "●",
  upcoming: "○",
} as const;

/** The block headings of docs/LEARNING_PATH.md §5; a milestone closes its block. */
const BLOCKS = [
  "Block 1: foundations",
  "Block 2: linear structures and async",
  "Block 3: references, recursion and types",
  "Block 4: React and non-linear structures",
  "Block 5: optimisation and product quality",
  "Block 6: integration and the interview",
];

const TRACK_NAMES: Record<string, string> = {
  PY: "Python",
  TS: "TypeScript",
  PE: "Product engineering",
};
const STATUS_NAMES = {
  done: "Done",
  current: "Current",
  upcoming: "Upcoming",
} as const;

/** The card offered while the roadmap has no TypeScript part. */
const ADD_TS_TRACK_CARD = `<section class="study-add-track" aria-labelledby="study-add-track-title"><h2 id="study-add-track-title">Add the TypeScript track</h2><p>Learn TypeScript and React from scratch, one topic at a time, with a class before each check. Your Python and product-engineering progress stays exactly as it is.</p><button type="button" id="study-add-track-button" data-add-track>Add the TypeScript track</button><p id="study-add-track-status" class="muted" role="status"></p></section>`;

export const START_NEXT_BUTTON = `<button type="button" id="study-next" class="study-primary learning-start">Start next</button>`;
const backButton = `<button type="button" class="learning-back" data-home-view="home">← Back to home</button>`;

const topicName = (r: Roadmap, step: { track?: string; topic?: string }) =>
  (step.track && step.topic
    ? roadmapTrack(r, step.track as TrackId).topics[step.topic]
    : undefined) ?? `${step.track}:${step.topic}`;

const stepName = (r: Roadmap, step: PathOverviewStep) => {
  if (step.kind === "topic") return topicName(r, step);
  return step.key === "M6"
    ? "Final milestone: the interview"
    : `Milestone ${step.key.slice(1)}`;
};

const badges = (step: PathOverviewStep) =>
  `${step.reviewDue ? `<span class="learning-badge is-review">Recheck due</span>` : ""}${step.gap ? `<span class="learning-badge is-gap">Gap reopened</span>` : ""}`;

/** A later class of a topic that is due (its live class is taught in
 * several classes): the topic key and the class's number, 2 or more. main.ts
 * passes the current topic's `liveSeriesStatus(...).nextLecture`. */
export interface LectureDue {
  key: string;
  n: number;
}

/** How long a stored route-change message shows from its first paint. */
export const ROUTE_CHANGE_MS = 8000;

/** The time source for the route-change message; tests replace `now`. */
export const routeChangeClock = { now: (): number => Date.now() };

/** Each route-change message and when it was first painted in this page
 * session. In memory only: the learner's record is never touched. */
const routeChangeFirstShown = new Map<string, number>();

/** Forgets every first-shown time (for tests). */
export function resetRouteChangeShown() {
  routeChangeFirstShown.clear();
}

/** Whether the message is still inside its window. With `paint` the first
 * call for a message starts the window. */
function routeChangeLive(message: string, paint: boolean) {
  const now = routeChangeClock.now();
  let first = routeChangeFirstShown.get(message);
  if (first === undefined) {
    if (!paint) return false;
    first = now;
    routeChangeFirstShown.set(message, first);
  }
  return now - first < ROUTE_CHANGE_MS;
}

/** Milliseconds until the route-change message painted for this record goes,
 * or undefined when none is showing. For scheduling the repaint. */
export function routeChangeTimeLeft(g: StudyRecord): number | undefined {
  const message = g.study.learner?.learningPath?.route?.change;
  if (!message || !routeChangeLive(message, false)) return undefined;
  return (
    ROUTE_CHANGE_MS -
    (routeChangeClock.now() - routeChangeFirstShown.get(message)!)
  );
}

/** What the route planner is doing, for the home's status line. */
export type PlanStatus = "idle" | "planning" | "failed";

/** The learner's one-off lesson form as the view keeps it. */
export interface QuickFormState {
  draft: { request: string; known: string };
  busy: boolean;
  message: string;
}

/** How many lessons to continue show before "Show all". */
export const LESSON_CARD_CAP = 6;

const byNewest = (a: LessonCard, b: LessonCard) =>
  a.at < b.at ? 1 : a.at > b.at ? -1 : 0;

const kindChip = (c: LessonCard) =>
  `<span class="lesson-chip">${c.kind === "quick" ? "One-off" : `Curriculum${c.trackName ? ` · ${esc(c.trackName)}` : ""}`}</span>`;

function discardHtml(c: LessonCard, discarding?: string) {
  if (c.kind !== "quick") return "";
  const key = esc(c.key);
  if (discarding === c.key)
    return `<span class="lesson-confirm" role="group" aria-label="Discard this lesson?"><span class="lesson-confirm-text">Discard this lesson?</span><button type="button" class="lesson-danger" data-lesson-discard-confirm="${key}">Yes, discard</button><button type="button" class="lesson-quiet" data-lesson-discard-cancel="${key}">Keep</button></span>`;
  return `<button type="button" class="lesson-quiet" data-lesson-discard="${key}">Discard</button>`;
}

function cardHtml(c: LessonCard, discarding?: string) {
  const key = esc(c.key);
  const hasPlan = c.points > 0;
  const text =
    c.status === "preparing"
      ? "Being written…"
      : c.status === "ready"
        ? "Not started"
        : hasPlan
          ? `${c.covered} of ${c.points} parts${typeof c.minutesIn === "number" ? ` · ${c.minutesIn} min in` : ""}`
          : "";
  const progress = text ? `<p class="lesson-progress">${esc(text)}</p>` : "";
  const bar =
    hasPlan && c.status !== "preparing"
      ? `<progress class="lesson-bar" max="${c.points}" value="${Math.min(c.covered, c.points)}" aria-label="Progress of ${esc(c.title)}"></progress>`
      : "";
  const lecture =
    typeof c.lecture === "number" && c.lecture > 1
      ? `<span class="lesson-class">Class ${c.lecture}</span>`
      : "";
  const primary =
    c.status === "preparing"
      ? `<button type="button" class="lesson-open" disabled>Please wait</button>`
      : `<button type="button" class="lesson-open" data-lesson-open="${key}">${c.status === "paused" ? "Continue" : c.status === "ready" ? "Start" : "Replay"}</button>`;
  return `<li class="lesson-card" data-lesson-card="${key}" data-status="${c.status}"><div class="lesson-meta">${kindChip(c)}${lecture}</div><h3 class="lesson-title">${esc(c.title)}</h3>${progress}${bar}<div class="lesson-actions">${primary}${discardHtml(c, discarding)}</div></li>`;
}

/** The lessons to pick up (paused, preparing, ready), newest first: six, then
 * the rest behind "Show all". "" when there are none. */
export function lessonCardsHtml(cards: LessonCard[], discarding?: string) {
  const active = cards.filter((c) => c.status !== "finished").sort(byNewest);
  if (!active.length) return "";
  const list = (items: LessonCard[]) =>
    `<ul class="lesson-grid">${items.map((c) => cardHtml(c, discarding)).join("")}</ul>`;
  const more =
    active.length > LESSON_CARD_CAP
      ? `<div data-step-key="lessons-more"><details class="lesson-more"><summary>Show all ${active.length}</summary>${list(active.slice(LESSON_CARD_CAP))}</details></div>`
      : "";
  return `<section class="lesson-section" aria-labelledby="lesson-pick-title"><h2 id="lesson-pick-title">Pick up where you left off</h2>${list(active.slice(0, LESSON_CARD_CAP))}${more}</section>`;
}

/** Finished lessons in a closed list; "" when there are none. */
export function finishedLessonsHtml(cards: LessonCard[], discarding?: string) {
  const done = cards.filter((c) => c.status === "finished").sort(byNewest);
  if (!done.length) return "";
  const rows = done
    .map((c) => {
      const key = esc(c.key);
      return `<li class="lesson-done" data-lesson-card="${key}" data-status="finished">${kindChip(c)}<span class="lesson-done-title">${esc(c.title)}</span><span class="lesson-actions"><button type="button" class="lesson-open" data-lesson-open="${key}">Replay</button>${discardHtml(c, discarding)}</span></li>`;
    })
    .join("");
  return `<div class="lesson-section" data-step-key="lessons-finished"><details class="lesson-finished"><summary>Finished lessons</summary><ul class="lesson-done-list">${rows}</ul></details></div>`;
}

/** The "Learn something new" form. */
export function quickFormHtml(state: QuickFormState) {
  const { draft, busy, message } = state;
  const blank = !draft.request.trim() || !draft.known.trim();
  return `<section class="lesson-section lesson-form" aria-labelledby="lesson-form-title"><h2 id="lesson-form-title">Learn something new</h2><p class="lesson-help">Ask about anything. This lesson is just for you and isn't part of your curriculum.</p><label class="lesson-label" for="lesson-request">What do you want to learn?</label><textarea id="lesson-request" class="lesson-field" rows="2" maxlength="${QUICK_LIMITS.request}" placeholder="For example: how spring water companies work">${esc(draft.request)}</textarea><label class="lesson-label" for="lesson-known">What do you already know about it?</label><textarea id="lesson-known" class="lesson-field" rows="2" maxlength="${QUICK_LIMITS.known}">${esc(draft.known)}</textarea><div class="lesson-form-actions"><button type="button" id="lesson-nothing" class="lesson-quiet" data-lesson-nothing>Nothing yet</button><button type="button" id="lesson-start" class="lesson-open" data-lesson-start${busy || blank ? " disabled" : ""}>${busy ? "Starting…" : "Start lesson"}</button></div><p id="quick-lesson-status" class="quick-lesson-status" role="status">${esc(message)}</p></section>`;
}

interface LessonOptions {
  lessons?: LessonCard[];
  quick?: QuickFormState;
  /** The key of the lesson whose Discard awaits confirmation. */
  discarding?: string;
}

const lessonsTop = (o: LessonOptions) =>
  o.lessons ? lessonCardsHtml(o.lessons, o.discarding) : "";
const lessonsBottom = (o: LessonOptions) =>
  `${o.quick ? quickFormHtml(o.quick) : ""}${o.lessons ? finishedLessonsHtml(o.lessons, o.discarding) : ""}`;

function homeHtml(
  r: Roadmap,
  l: LearnerLedger | undefined,
  today: string,
  plan: PlanStatus = "idle",
  lectureDue?: LectureDue,
  lo: LessonOptions = {},
) {
  const top = lessonsTop(lo);
  const bottom = lessonsBottom(lo);
  if (!l)
    return `<section class="learning-home">${top}${START_NEXT_BUTTON}${bottom}</section>`;
  const overview = pathOverview(r, l, today);
  const current = overview.steps.find((s) => s.key === overview.current);
  const route = l.learningPath?.route;
  const testFirst =
    current?.kind === "topic" && !!route?.testFirst.includes(current.key);
  // A later class of the current topic is due: say which, in plain words.
  const classDue =
    current?.kind === "topic" &&
    lectureDue?.key === current.key &&
    Number.isInteger(lectureDue.n) &&
    lectureDue.n >= 2
      ? lectureDue.n
      : undefined;
  const line = current
    ? `Next: ${stepName(r, current)}${classDue ? ` · class ${classDue}` : testFirst ? " · a quick test first, since you may already know it" : ""} · ${overview.remaining} of ${overview.total} steps left`
    : "Path complete · keep practising";
  const change =
    plan === "planning"
      ? `<p class="learning-route-change" role="status">Updating your route from your latest results…</p>`
      : route?.change && routeChangeLive(route.change, true)
        ? `<p class="learning-route-change" role="status">${esc(route.change)}</p>`
        : "";
  const know =
    current?.kind === "topic" && route
      ? `<button type="button" class="learning-know" data-know-topic="${esc(current.key)}">Update what you know about this topic</button>`
      : "";
  const attention = overview.steps.filter(
    (s) => s.kind === "topic" && s.status === "done" && (s.gap || s.reviewDue),
  ).length;
  const lead = top
    ? `<h2 class="learning-lead">Up next in your curriculum</h2>`
    : "";
  return `<section class="learning-home">${top}<div class="learning-primary">${lead}${START_NEXT_BUTTON}<p class="learning-next">${esc(line)}</p>${know}${change}</div>${bottom}<div class="learning-secondary"><button type="button" class="learning-action" data-home-view="review">Review previous topics${attention ? ` <span class="learning-badge" aria-label="${attention} needing attention">${attention}</span>` : ""}</button><button type="button" class="learning-action" data-home-view="curriculum">See the full curriculum</button></div></section>`;
}

/** Whether two roadmaps differ in having the TypeScript track. The home, the
 * study session and the terminal panels are built once for a track set, so a
 * change needs the page started over from the saved record. */
export const tsTrackChanged = (before: Roadmap, after: Roadmap) =>
  !!before.tracks.TS !== !!after.tracks.TS;

function reviewHtml(r: Roadmap, l: LearnerLedger | undefined, today: string) {
  const done = l
    ? pathOverview(r, l, today).steps.filter(
        (s) => s.kind === "topic" && s.status === "done",
      )
    : [];
  const rows = done
    .map(
      (s) =>
        `<li class="learning-review-row" data-step-key="${esc(s.key)}"><span class="learning-track">${esc(TRACK_NAMES[s.track ?? ""] ?? "")}</span> <span class="learning-name">${esc(topicName(r, s))}</span>${badges(s)}<span class="learning-row-actions"><button type="button" data-cheat-sheet="${esc(s.key)}">Read the cheat sheet</button><button type="button" data-quiz-topic="${esc(s.key)}">Quiz me</button></span></li>`,
    )
    .join("");
  return `<section class="learning-review">${backButton}<h2>Review previous topics</h2>${rows ? `<ul class="learning-review-list">${rows}</ul>` : `<p class="learning-empty">Nothing to review yet. Topics you finish appear here.</p>`}</section>`;
}

const cellMark = (l: LearnerLedger, id: string, depth: number) => {
  const state = l.cells[id]?.states[depth - 1];
  return state === "P" ? "✓" : state === "—" || state === undefined ? "—" : "○";
};

function objectivesHtml(
  r: Roadmap,
  g: StudyRecord,
  l: LearnerLedger,
  step: PathStep | undefined,
  key: string,
) {
  const objectives = step ? pathObjectives(r, l, step) : [];
  const items = objectives
    .map(
      (o) =>
        `<li class="learning-objective"><span class="learning-objective-id">${esc(o.id)}</span> <span class="learning-objective-scope">${esc(o.scope)}</span> <span class="learning-objective-status">D1 ${cellMark(l, o.id, 1)} · D2 ${cellMark(l, o.id, 2)}</span></li>`,
    )
    .join("");
  const record = latestTopicAssessment(g.study, key, r.sourceHash);
  const assessment = record
    ? `<div class="learning-assessment"><span class="study-label">AI KNOWLEDGE ASSESSMENT</span><p class="study-topic-meta">Updated ${esc(record.updatedAt.slice(0, 10))}</p><div class="study-topic-prose">${esc(record.text)}</div></div>`
    : "";
  return `<ul class="learning-objectives">${items}</ul>${assessment}`;
}

function curriculumHtml(
  g: StudyRecord,
  r: Roadmap,
  l: LearnerLedger | undefined,
  today: string,
) {
  if (!l)
    return `<section class="learning-curriculum">${backButton}<h2>Full curriculum</h2><p class="learning-empty">The learning path is not available.</p></section>`;
  const overview = pathOverview(r, l, today);
  const steps = pathSteps(r, focusOf(l), l.learningPath?.route);
  const blocks: string[][] = [[]];
  overview.steps.forEach((s, i) => {
    const status = `<span class="learning-status" data-status="${s.status}">${STATUS_ICONS[s.status]} ${STATUS_NAMES[s.status]}</span>${badges(s)}`;
    const num = `<span class="learning-num">${i + 1}.</span>`;
    const current = s.status === "current" ? ' aria-current="step"' : "";
    let row: string;
    if (s.kind === "milestone") {
      row = `<li class="learning-row is-milestone" data-step-key="${esc(s.key)}" data-status="${s.status}"${current}>${num} <span class="learning-track">${esc(s.key)}</span> <span class="learning-name">${esc(stepName(r, s))}</span> ${status}</li>`;
    } else {
      const body = objectivesHtml(
        r,
        g,
        l,
        steps.find((x) => x.key === s.key),
        s.key,
      );
      row = `<li class="learning-row" data-step-key="${esc(s.key)}" data-status="${s.status}"${current}><details class="learning-topic"><summary>${num} <span class="learning-track">${esc(TRACK_NAMES[s.track ?? ""] ?? "")}</span> <span class="learning-name">${esc(topicName(r, s))}</span> ${status}</summary>${body}</details></li>`;
    }
    blocks[blocks.length - 1].push(row);
    if (s.kind === "milestone") blocks.push([]);
  });
  const sections = blocks
    .filter((rows) => rows.length)
    .map(
      (rows, i) =>
        `<section class="learning-block"><h3>${esc((l.learningPath?.route ? undefined : BLOCKS[i]) ?? `Block ${i + 1}`)}</h3><ul class="learning-steps">${rows.join("")}</ul></section>`,
    )
    .join("");
  return `<section class="learning-curriculum">${backButton}<h2>Full curriculum</h2>${sections}</section>`;
}

/** The home screen for the given view. Without the TypeScript track only the
 * "Add the TypeScript track" card is shown, and only when it is offered. */
export function learningHomeHtml(
  g: StudyRecord,
  r: Roadmap,
  view: HomeView,
  today: string,
  options: {
    offerTsTrack: boolean;
    plan?: PlanStatus;
    /** The current topic's next class, when a later one is due. */
    lectureDue?: LectureDue;
    /** The lessons to show; present only when the host keeps lessons. */
    lessons?: LessonCard[];
    /** The "Learn something new" form's state; same condition. */
    quick?: QuickFormState;
    /** The lesson whose Discard is awaiting its confirmation. */
    discarding?: string;
  },
) {
  const lo: LessonOptions = {
    ...(options.lessons ? { lessons: options.lessons } : {}),
    ...(options.quick ? { quick: options.quick } : {}),
    ...(options.discarding ? { discarding: options.discarding } : {}),
  };
  if (!r.tracks.TS) {
    const add = options.offerTsTrack ? ADD_TS_TRACK_CARD : "";
    return `${lessonsTop(lo)}${add}${lessonsBottom(lo)}`;
  }
  const l = g.study.learner;
  if (!l) return homeHtml(r, undefined, today, "idle", undefined, lo);
  if (view === "review") return reviewHtml(r, l, today);
  if (view === "curriculum") return curriculumHtml(g, r, l, today);
  return homeHtml(r, l, today, options.plan, options.lectureDue, lo);
}
