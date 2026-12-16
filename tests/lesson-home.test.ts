import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import { QUICK_LIMITS, type LessonCard } from "../src/lesson-cards";
import {
  learningHomeHtml,
  lessonCardsHtml,
  quickFormHtml,
} from "../src/learning-home";
import { pathOverview, enableLearningPath } from "../src/learning-path";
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
  assert.doesNotMatch(preparing, /Please wait|<button[^>]*lesson-open/);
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
  assert.match(
    first,
    /<button[^>]*aria-label="Discard"[^>]*data-lesson-discard="OO:q1#1">×<\/button>/,
  );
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
  const f = quickFormHtml(
    form({
      draft: { request: `</textarea>${bad}`, known: bad },
      message: bad,
    }),
  );
  assert.ok(!f.includes(bad));
  assert.ok(!f.includes("</textarea><img"));
});

test("newest first, every unfinished lesson shown with no cap", () => {
  const cards = Array.from({ length: 12 }, (_, i) =>
    card({
      key: `OO:q${i}#1`,
      title: `T${i}`,
      at: `2026-10-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
    }),
  );
  const html = lessonCardsHtml(cards);
  assert.equal((html.match(/<li class="lesson-card"/g) ?? []).length, 12);
  assert.ok(html.indexOf(">T11<") < html.indexOf(">T10<"));
  assert.ok(html.indexOf(">T1<") < html.indexOf(">T0<"));
  assert.doesNotMatch(html, /Show all|<details/);
  assert.equal(lessonCardsHtml([]), "");
});

test("finished lessons are not rendered anywhere", async () => {
  assert.equal(lessonCardsHtml([card({ status: "finished" })]), "");
  const { r, l } = await setup();
  const html = learningHomeHtml(rec(l), r, "home", today, {
    offerTsTrack: true,
    lessons: [
      card(),
      card({ key: "x#1", title: "Done one", status: "finished" }),
    ],
    quick: form(),
  });
  assert.ok(!html.includes("Done one"));
  assert.doesNotMatch(html, /Finished lessons|data-status="finished"/);
  assert.equal((html.match(/<li class="lesson-card"/g) ?? []).length, 1);
});

test("the form reveals its steps one at a time with the hidden attribute", () => {
  const empty = quickFormHtml(form());
  assert.match(empty, new RegExp(`maxlength="${QUICK_LIMITS.request}"`));
  assert.match(empty, new RegExp(`maxlength="${QUICK_LIMITS.known}"`));
  assert.match(empty, /What do you want to learn\?/);
  assert.match(empty, /id="lesson-known-step"[^>]*hidden/);
  assert.match(empty, /id="lesson-nothing"[^>]*hidden/);
  assert.match(empty, /id="lesson-start"[^>]*hidden/);
  assert.match(empty, /id="quick-lesson-status"[^>]*hidden/);
  const asked = quickFormHtml(form({ draft: { request: "a", known: "  " } }));
  assert.doesNotMatch(asked, /id="lesson-known-step"[^>]*hidden/);
  assert.match(asked, /What do you already know about it\?/);
  assert.doesNotMatch(asked, /id="lesson-nothing"[^>]*hidden/);
  assert.match(asked, /id="lesson-start"[^>]*hidden/);
  const ready = quickFormHtml(form({ draft: { request: "a", known: "b" } }));
  assert.match(ready, /id="lesson-nothing"[^>]*hidden/);
  assert.doesNotMatch(ready, /id="lesson-start"[^>]*hidden/);
  const busy = quickFormHtml(
    form({ draft: { request: "a", known: "b" }, busy: true }),
  );
  assert.match(busy, /data-lesson-start disabled>Starting…</);
  const msg = quickFormHtml(form({ message: "Claude is not connected." }));
  assert.match(msg, /id="quick-lesson-status"[^>]*role="status">Claude is not/);
  assert.doesNotMatch(msg, /id="quick-lesson-status"[^>]*hidden/);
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

const base = (over: Record<string, unknown> = {}) => ({
  offerTsTrack: true,
  quick: form(),
  ...over,
});
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

test("the hub is the curriculum card, the lesson rows and the quiet links", async () => {
  const { r, l } = await setup();
  const html = learningHomeHtml(
    rec(l),
    r,
    "home",
    today,
    base({ lessons: [card()] }),
  );
  const order = [
    'class="lesson-hero',
    'class="lesson-card"',
    'id="lesson-oneoff"',
    'data-home-view="review"',
  ].map((s) => html.indexOf(s));
  assert.ok(order.every((n) => n >= 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.equal(count(html, /id="study-next"/g), 1);
  assert.match(html, /Continue curriculum/);
  assert.match(
    html,
    /Next: [^<]+<\/p><p class="lesson-progress">\d+ of \d+ steps left/,
  );
  assert.doesNotMatch(html, /<textarea/);
  const oneoff = learningHomeHtml(
    rec(l),
    r,
    "home",
    today,
    base({ lessons: [card()], panel: "oneoff" }),
  );
  assert.match(oneoff, /<textarea id="lesson-request"/);
  assert.doesNotMatch(oneoff, /id="study-next"|id="lesson-oneoff"|lesson-card/);
});

test("the current topic's unfinished class is carried by the large card only", async () => {
  const { r, l } = await setup();
  const key = pathOverview(r, l, today).current!;
  const own = card({
    key: `${key}#1`,
    topicKey: key,
    kind: "curriculum",
    title: "Held class",
  });
  const html = learningHomeHtml(
    rec(l),
    r,
    "home",
    today,
    base({ lessons: [own, card()] }),
  );
  assert.equal(count(html, /<li class="lesson-card"/g), 1);
  assert.doesNotMatch(html, /Held class/);
  assert.match(html, /class="lesson-hero[^>]*data-status="paused"/);
  assert.match(html, /3 of 8 parts of this class done · \d+ of \d+ steps left/);
});

test("an open question takes over the large card", async () => {
  const { r, l } = await setup();
  const html = learningHomeHtml(
    rec(l),
    r,
    "home",
    today,
    base({ lessons: [], question: "Your question" }),
  );
  assert.equal(count(html, /id="study-next"/g), 1);
  assert.match(html, /data-status="question"/);
  assert.match(html, /question waiting.*Your question.*id="study-next"/s);
  assert.doesNotMatch(html, /Next: /);
  assert.match(html, /id="lesson-oneoff"/);
  const plain = learningHomeHtml(rec(l), r, "home", today, {
    offerTsTrack: true,
  });
  assert.doesNotMatch(plain, /lesson-card|lesson-oneoff/);
  assert.equal(count(plain, /id="study-next"/g), 1);
  const review = learningHomeHtml(rec(l), r, "review", today, {
    offerTsTrack: true,
    lessons: [card()],
    quick: form(),
  });
  assert.doesNotMatch(review, /lesson-hero|lesson-card/);
});

test("the hub works with no ledger and with no TypeScript track", async () => {
  const { r, l } = await setup();
  const opts = base({ lessons: [card()] });
  const noLedger = learningHomeHtml(rec(undefined), r, "home", today, opts);
  assert.equal(count(noLedger, /id="study-next"/g), 1);
  assert.match(noLedger, /id="lesson-oneoff"/);
  assert.match(noLedger, /lesson-card/);
  const noTs = { ...r, tracks: { ...r.tracks } } as Roadmap;
  delete (noTs.tracks as Record<string, unknown>).TS;
  const html = learningHomeHtml(rec(l), noTs, "home", today, opts);
  assert.match(html, /data-add-track/);
  assert.equal(count(html, /id="study-next"/g), 1);
  assert.match(html, /id="lesson-oneoff"/);
  assert.match(html, /data-lesson-open/);
});

test("the learner's own order places the cards; unknown ones follow", async () => {
  const { r, l } = await setup();
  const html = learningHomeHtml(
    rec(l),
    r,
    "home",
    today,
    base({
      lessons: [
        card({ key: "a#1", at: "2026-10-02T10:00:00Z" }),
        card({ key: "b#1", at: "2026-10-01T10:00:00Z" }),
      ],
      order: ["b#1", "curriculum"],
    }),
  );
  assert.deepEqual(
    [...html.matchAll(/data-lesson-slot="([^"]+)"/g)].map((m) => m[1]),
    ["b#1", "curriculum", "a#1"],
  );
});
