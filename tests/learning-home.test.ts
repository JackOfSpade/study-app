import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import { learningHomeHtml } from "../src/learning-home";
import {
  enableLearningPath,
  pathObjectives,
  pathSteps,
} from "../src/learning-path";
import type { Roadmap, StudyRecord } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-10-22T16:00:00Z";
const today = "2026-10-22";
const opts = { offerTsTrack: true };
const record = (l: unknown) => ({ study: { learner: l } }) as StudyRecord;
const setup = async () => {
  const r: Roadmap = await parseRoadmapDocument(tsRoadmapText());
  const l = initialLearner(r);
  l.reviews = {};
  enableLearningPath(r, l, at);
  return { r, l };
};
const markDone = (
  r: Roadmap,
  l: ReturnType<typeof initialLearner>,
  key: string,
) => {
  const s = pathSteps(r, "full").find((x) => x.key === key)!;
  for (const o of pathObjectives(r, l, s))
    for (let d = 1; d <= Math.min(2, o.target); d++)
      l.cells[o.id].states[d - 1] = "P";
  l.learningPath!.completed[key] = at;
};

test("without the TS track only the add card shows", async () => {
  const { r, l } = await setup();
  const noTs = { ...r, tracks: { ...r.tracks } } as Roadmap;
  delete (noTs.tracks as Record<string, unknown>).TS;
  const html = learningHomeHtml(record(l), noTs, "home", today, opts);
  assert.match(html, /Add the TypeScript track/);
  assert.match(html, /data-add-track\b/);
  assert.doesNotMatch(html, /id="study-next"/);
  assert.doesNotMatch(html, /data-home-view/);
});

test("home shows Start next, the counter and the two other actions", async () => {
  const { r, l } = await setup();
  markDone(r, l, "PY:T01");
  const html = learningHomeHtml(record(l), r, "home", today, opts);
  assert.match(html, /<button[^>]*id="study-next"[^>]*>Start next<\/button>/);
  const total = pathSteps(r, "full").length;
  assert.match(
    html,
    new RegExp(`Next: [^<]+ · ${total - 1} of ${total} steps left`),
  );
  assert.match(html, /data-home-view="review"/);
  assert.match(html, /data-home-view="curriculum"/);
  assert.doesNotMatch(html, /Add the TypeScript track/);
});

test("review lists only done topics with badges and buttons", async () => {
  const { r, l } = await setup();
  markDone(r, l, "PY:T01");
  const s = pathSteps(r, "full").find((x) => x.key === "PY:T01")!;
  l.cells[pathObjectives(r, l, s)[0].id].states[0] = "G";
  const html = learningHomeHtml(record(l), r, "review", today, opts);
  assert.match(html, /data-cheat-sheet="PY:T01"/);
  assert.match(html, /data-quiz-topic="PY:T01"/);
  assert.match(html, /Gap reopened/);
  assert.doesNotMatch(html, /data-quiz-topic="PY:T02"/);
  assert.equal((html.match(/data-quiz-topic=/g) ?? []).length, 1);
  const empty = learningHomeHtml(
    record((await setup()).l),
    r,
    "review",
    today,
    opts,
  );
  assert.doesNotMatch(empty, /data-quiz-topic/);
  assert.match(empty, /Nothing to review yet/);
});

test("curriculum numbers every step, groups by block and starts nothing", async () => {
  const { r, l } = await setup();
  const html = learningHomeHtml(record(l), r, "curriculum", today, opts);
  const total = pathSteps(r, "full").length;
  assert.equal((html.match(/class="learning-num"/g) ?? []).length, total);
  assert.ok(html.includes(`<span class="learning-num">${total}.</span>`));
  assert.equal((html.match(/<h3>Block \d: /g) ?? []).length, 6);
  assert.match(html, /Block 6: integration and the interview/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.match(html, /<button[^>]*data-home-view="home"/);
  assert.doesNotMatch(html, /id="study-next"/);
  assert.match(html, /D1 [^<]* · D2/);
});

test("hostile topic and scope text is escaped", async () => {
  const { r, l } = await setup();
  const bad = `<img src=x onerror=alert(1)>`;
  r.tracks.PY.topics.T01 = bad;
  markDone(r, l, "PY:T01");
  const s = pathSteps(r, "full").find((x) => x.key === "PY:T01")!;
  const o = pathObjectives(r, l, s)[0];
  const original = o.scope;
  o.scope = bad;
  for (const view of ["home", "review", "curriculum"] as const) {
    const html = learningHomeHtml(record(l), r, view, today, opts);
    assert.ok(!html.includes(bad), view);
  }
  const html = learningHomeHtml(record(l), r, "curriculum", today, opts);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  o.scope = original;
});

test("with a route the home follows it, says what changed, and offers the optional topic note", async () => {
  const { r, l } = await setup();
  const keys = pathSteps(r, "full")
    .filter((s) => s.kind === "topic")
    .map((s) => s.key);
  const order = [
    "PY:T01",
    "TS:T01",
    ...keys.filter((k) => k !== "PY:T01" && k !== "TS:T01"),
  ];
  l.learningPath!.completed["PY:T01"] = at;
  l.learningPath!.route = {
    order,
    testFirst: ["TS:T01"],
    at,
    change: "TypeScript basics come next <because>.",
  };
  const html = learningHomeHtml(record(l), r, "home", today, opts);
  assert.match(html, /Next: [^<]*Values[^<]* · a quick test first/);
  assert.match(html, /TypeScript basics come next &lt;because&gt;\./);
  assert.match(html, /data-know-topic="TS:T01"/);
  const planning = learningHomeHtml(record(l), r, "home", today, {
    ...opts,
    plan: "planning",
  });
  assert.match(planning, /Updating your route from your latest results/);
  // Without a route there is no optional note link: intake opens on its own.
  delete l.learningPath!.route;
  assert.doesNotMatch(
    learningHomeHtml(record(l), r, "home", today, opts),
    /data-know-topic/,
  );
});
