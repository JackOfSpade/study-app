import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import { QUICK_LIMITS, type LessonCard } from "../src/lesson-cards";
import {
  finishedLessonsHtml,
  learningHomeHtml,
  lessonCardsHtml,
  quickFormHtml,
} from "../src/learning-home";
import { enableLearningPath } from "../src/learning-path";
import type { Roadmap, StudyRecord } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const card = (over: Partial<LessonCard> = {}): LessonCard => ({
  key: "OO:q1#1",
  topicKey: "OO:q1",
  kind: "quick",
  title: "Spring water",
  status: "paused",
  covered: 3,
  points: 8,
  minutesIn: 12,
  at: "2026-10-22T10:00:00Z",
  ...over,
});
const form = (over = {}) => ({
  draft: { request: "", known: "" },
  busy: false,
  message: "",
  ...over,
});

test("a paused quick lesson shows chip, progress, bar and Continue", () => {
  const html = lessonCardsHtml([card()]);
  assert.match(html, /<span class="lesson-chip">One-off<\/span>/);
  assert.match(html, /3 of 8 parts · 12 min in/);
  assert.match(html, /<progress[^>]*max="8" value="3"/);
  assert.match(html, /data-lesson-open="OO:q1#1">Continue</);
  assert.doesNotMatch(html, /Class \d/);
});

test("ready, preparing and curriculum wording", () => {
  const ready = lessonCardsHtml([
    card({ status: "ready", covered: 0, points: 0 }),
  ]);
  assert.match(ready, /Not started/);
  assert.match(ready, />Start</);
  assert.doesNotMatch(ready, /<progress/);
  const preparing = lessonCardsHtml([
    card({ status: "preparing", covered: 0, points: 0 }),
  ]);
  assert.match(preparing, /Being written…/);
  assert.match(preparing, /<button[^>]*disabled>Please wait</);
  assert.doesNotMatch(preparing, /data-lesson-open/);
  const cur = lessonCardsHtml([
    card({
      key: "PY:T01#2",
      kind: "curriculum",
      trackName: "Python",
      lecture: 2,
    }),
  ]);
  assert.match(cur, /Curriculum · Python/);
  assert.match(cur, /Class 2/);
  assert.doesNotMatch(cur, /data-lesson-discard/);
});

test("quick lessons offer a two-step discard", () => {
  const first = lessonCardsHtml([card()]);
  assert.match(first, /data-lesson-discard="OO:q1#1">Discard</);
  assert.doesNotMatch(first, /data-lesson-discard-confirm/);
  const second = lessonCardsHtml([card()], "OO:q1#1");
  assert.match(second, /Discard this lesson\?/);
  assert.match(second, /data-lesson-discard-confirm="OO:q1#1">Yes, discard</);
  assert.match(second, /data-lesson-discard-cancel="OO:q1#1">Keep</);
  assert.doesNotMatch(second, /data-lesson-discard="/);
});

test("hostile titles and form text are escaped", () => {
  const bad = `<img src=x onerror=alert(1)>`;
  const html = lessonCardsHtml([card({ title: bad, trackName: bad })]);
  assert.ok(!html.includes(bad));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  const done = finishedLessonsHtml([card({ title: bad, status: "finished" })]);
  assert.ok(!done.includes(bad));
  const f = quickFormHtml(
    form({
      draft: { request: `</textarea>${bad}`, known: bad },
      message: bad,
    }),
  );
  assert.ok(!f.includes(bad));
  assert.ok(!f.includes("</textarea><img"));
});

test("newest first, six shown, the rest behind Show all", () => {
  const cards = Array.from({ length: 8 }, (_, i) =>
    card({
      key: `OO:q${i}#1`,
      title: `T${i}`,
      at: `2026-10-0${i + 1}T10:00:00Z`,
    }),
  );
  const html = lessonCardsHtml(cards);
  assert.match(html, /<summary>Show all 8<\/summary>/);
  assert.equal((html.match(/<li class="lesson-card"/g) ?? []).length, 8);
  const [shown, hidden] = html.split("<details");
  assert.ok(shown.indexOf("T7") < shown.indexOf("T6"));
  assert.equal((shown.match(/<li class="lesson-card"/g) ?? []).length, 6);
  assert.ok(hidden.includes("T1") && hidden.includes("T0"));
  assert.doesNotMatch(lessonCardsHtml(cards.slice(0, 6)), /Show all/);
  assert.equal(lessonCardsHtml([]), "");
});

test("finished lessons only in a closed details list", () => {
  assert.equal(finishedLessonsHtml([card()]), "");
  assert.equal(lessonCardsHtml([card({ status: "finished" })]), "");
  const html = finishedLessonsHtml([
    card({ status: "finished" }),
    card({ key: "PY:T01#1", kind: "curriculum", status: "finished" }),
  ]);
  assert.match(html, /<details class="lesson-finished"><summary>Finished/);
  assert.doesNotMatch(html, /<details[^>]*open/);
  assert.equal((html.match(/>Replay</g) ?? []).length, 2);
  assert.equal((html.match(/data-lesson-discard="/g) ?? []).length, 1);
});

test("the form: limits, disabled until both fields have text, busy, message", () => {
  const empty = quickFormHtml(form());
  assert.match(empty, new RegExp(`maxlength="${QUICK_LIMITS.request}"`));
  assert.match(empty, new RegExp(`maxlength="${QUICK_LIMITS.known}"`));
  assert.match(empty, /What do you want to learn\?/);
  assert.match(empty, /What do you already know about it\?/);
  assert.match(empty, />Nothing yet</);
  assert.match(empty, /data-lesson-start disabled>Start lesson</);
  const half = quickFormHtml(form({ draft: { request: "a", known: "  " } }));
  assert.match(half, /data-lesson-start disabled>/);
  const ready = quickFormHtml(form({ draft: { request: "a", known: "b" } }));
  assert.match(ready, /data-lesson-start>Start lesson</);
  const busy = quickFormHtml(
    form({ draft: { request: "a", known: "b" }, busy: true }),
  );
  assert.match(busy, /data-lesson-start disabled>Starting…</);
  const msg = quickFormHtml(form({ message: "Claude is not connected." }));
  assert.match(msg, /role="status">Claude is not connected\.</);
});

const setup = async () => {
  const r: Roadmap = await parseRoadmapDocument(tsRoadmapText());
  const l = initialLearner(r);
  l.reviews = {};
  enableLearningPath(r, l, "2026-10-22T16:00:00Z");
  return { r, l };
};
const rec = (l: unknown) => ({ study: { learner: l } }) as StudyRecord;
const today = "2026-10-22";

test("the home puts lessons, the next step and the form in order", async () => {
  const { r, l } = await setup();
  const html = learningHomeHtml(rec(l), r, "home", today, {
    offerTsTrack: true,
    lessons: [card(), card({ key: "x#1", status: "finished" })],
    quick: form(),
  });
  const order = [
    "Pick up where you left off",
    "Up next in your curriculum",
    'id="study-next"',
    "Learn something new",
    "Finished lessons",
    'data-home-view="review"',
  ].map((s) => html.indexOf(s));
  assert.ok(order.every((n) => n >= 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  const plain = learningHomeHtml(rec(l), r, "home", today, {
    offerTsTrack: true,
  });
  assert.doesNotMatch(plain, /lesson-|Learn something new/);
  const review = learningHomeHtml(rec(l), r, "review", today, {
    offerTsTrack: true,
    lessons: [card()],
    quick: form(),
  });
  assert.doesNotMatch(review, /Learn something new/);
});

test("the form shows with no ledger and with no TypeScript track", async () => {
  const { r, l } = await setup();
  const opts = { offerTsTrack: true, lessons: [card()], quick: form() };
  const noLedger = learningHomeHtml(rec(undefined), r, "home", today, opts);
  assert.match(noLedger, /id="study-next"/);
  assert.match(noLedger, /Learn something new/);
  assert.match(noLedger, /Pick up where you left off/);
  const noTs = { ...r, tracks: { ...r.tracks } } as Roadmap;
  delete (noTs.tracks as Record<string, unknown>).TS;
  const html = learningHomeHtml(rec(l), noTs, "home", today, opts);
  assert.match(html, /data-add-track/);
  assert.match(html, /Learn something new/);
  assert.match(html, /data-lesson-open/);
});
