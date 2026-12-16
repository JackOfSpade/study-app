import assert from "node:assert/strict";
import test from "node:test";
import { initialLearner } from "../src/learner";
import {
  ROUTE_CHANGE_MS,
  learningHomeHtml,
  resetRouteChangeShown,
  routeChangeClock,
  routeChangeTimeLeft,
  tsTrackChanged,
} from "../src/learning-home";
import {
  enableLearningPath,
  pathObjectives,
  pathOverview,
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
  // The curriculum choice stays reachable, once, through the same panel.
  assert.equal((html.match(/id="study-next"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /data-home-view/);
});

test("gaining or losing the TypeScript track is a track change; any other roadmap change is not", async () => {
  const { r } = await setup();
  const { TS: _ts, ...rest } = r.tracks;
  const without = { ...r, tracks: rest } as Roadmap;
  assert.equal(tsTrackChanged(without, r), true);
  assert.equal(tsTrackChanged(r, without), true);
  assert.equal(tsTrackChanged(r, { ...r }), false);
  assert.equal(tsTrackChanged(without, { ...without }), false);
});

test("home shows Continue curriculum, the counter and the two other actions", async () => {
  const { r, l } = await setup();
  markDone(r, l, "PY:T01");
  const html = learningHomeHtml(record(l), r, "home", today, opts);
  assert.match(
    html,
    /<button[^>]*id="study-next"[^>]*>Continue curriculum<\/button>/,
  );
  const total = pathSteps(r, "full").length;
  assert.match(
    html,
    new RegExp(
      `Next: [^<]+<\\/p><p class="lesson-progress">${total - 1} of ${total} steps left`,
    ),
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

test("the Next line names the class due when a topic's later class is next", async () => {
  const { r, l } = await setup();
  markDone(r, l, "PY:T01");
  const total = pathSteps(r, "full").length;
  const home = (lectureDue?: { key: string; n: number }) =>
    learningHomeHtml(record(l), r, "home", today, { ...opts, lectureDue });
  const current = { key: pathOverview(r, l, today).current! };
  assert.match(
    home({ key: current.key, n: 2 }),
    new RegExp(
      `Next: [^<]+ · class 2<\\/p><p class="lesson-progress">${total - 1} of ${total} steps left`,
    ),
  );
  // Class 1, another topic's class, or nothing due: the usual line.
  for (const due of [
    undefined,
    { key: current.key, n: 1 },
    { key: "PY:T01", n: 3 },
  ]) {
    assert.doesNotMatch(home(due), /· class \d/);
    assert.match(
      home(due),
      new RegExp(
        `Next: [^<·]+<\\/p><p class="lesson-progress">${total - 1} of ${total} steps left`,
      ),
    );
  }
  // The steps-left counter stays topic-based, and no jargon reaches the page.
  assert.doesNotMatch(home({ key: current.key, n: 4 }), /series|lecture|part/i);
  // A class due replaces the "quick test first" hint: the learner is in class.
  l.learningPath!.route = {
    order: pathSteps(r, "full")
      .filter((s) => s.kind === "topic")
      .map((s) => s.key),
    testFirst: [current.key],
    at,
  };
  assert.match(home(), /a quick test first/);
  const due = home({ key: current.key, n: 2 });
  assert.match(due, /· class 2</);
  assert.doesNotMatch(due, /a quick test first/);
});

/** Runs `body` with an injectable clock and a clean first-shown memory. */
async function withRouteClock(
  body: (
    setNow: (ms: number) => void,
    home: (message?: string) => string,
    l: ReturnType<typeof initialLearner>,
    rec: StudyRecord,
  ) => void,
) {
  const { r, l } = await setup();
  const keys = pathSteps(r, "full")
    .filter((s) => s.kind === "topic")
    .map((s) => s.key);
  l.learningPath!.route = { order: keys, testFirst: [], at, change: "First." };
  const rec = record(l);
  const original = routeChangeClock.now;
  let now = 1_000_000;
  routeChangeClock.now = () => now;
  resetRouteChangeShown();
  try {
    body(
      (ms) => {
        now = ms;
      },
      (message) => {
        if (message !== undefined) l.learningPath!.route!.change = message;
        return learningHomeHtml(rec, r, "home", today, opts);
      },
      l,
      rec,
    );
  } finally {
    routeChangeClock.now = original;
    resetRouteChangeShown();
  }
}

const CHANGE = /<p class="learning-route-change" role="status">First\.<\/p>/;

test("a stored route-change message shows for 8 seconds from its first paint, then is omitted", async () => {
  await withRouteClock((setNow, home) => {
    setNow(1_000_000);
    assert.match(home(), CHANGE);
    setNow(1_000_000 + ROUTE_CHANGE_MS - 1);
    assert.match(home(), CHANGE);
    setNow(1_000_000 + ROUTE_CHANGE_MS);
    assert.doesNotMatch(home(), /learning-route-change/);
    // It does not come back on a later paint.
    setNow(1_000_000 + ROUTE_CHANGE_MS * 5);
    assert.doesNotMatch(home(), /learning-route-change/);
  });
});

test("the route-change window starts at the first paint, not at the record's time", async () => {
  await withRouteClock((setNow, home) => {
    // Nothing painted for a long while: the window has not begun.
    setNow(5_000_000);
    assert.equal(ROUTE_CHANGE_MS, 8000);
    assert.match(home(), CHANGE);
    setNow(5_000_000 + 7_999);
    assert.match(home(), CHANGE);
  });
});

test("a different route-change message gets its own window", async () => {
  await withRouteClock((setNow, home) => {
    setNow(1_000_000);
    assert.match(home(), CHANGE);
    setNow(1_000_000 + ROUTE_CHANGE_MS + 1);
    assert.doesNotMatch(home(), /learning-route-change/);
    assert.match(home("Second."), />Second\.<\/p>/);
    setNow(1_000_000 + ROUTE_CHANGE_MS + 2);
    assert.match(home("Second."), />Second\.<\/p>/);
  });
});

test("the planning line is unchanged by the route-change window and does not start it", async () => {
  const { r, l } = await setup();
  l.learningPath!.route = {
    order: pathSteps(r, "full")
      .filter((s) => s.kind === "topic")
      .map((s) => s.key),
    testFirst: [],
    at,
    change: "Planned.",
  };
  const original = routeChangeClock.now;
  let now = 10;
  routeChangeClock.now = () => now;
  resetRouteChangeShown();
  try {
    const planning = () =>
      learningHomeHtml(record(l), r, "home", today, {
        ...opts,
        plan: "planning",
      });
    assert.match(planning(), /Updating your route from your latest results…/);
    assert.doesNotMatch(planning(), /Planned\./);
    now = 10 + ROUTE_CHANGE_MS * 2;
    // Planning never painted the message, so its window starts now.
    assert.match(
      learningHomeHtml(record(l), r, "home", today, opts),
      />Planned\.<\/p>/,
    );
    assert.match(planning(), /Updating your route from your latest results…/);
  } finally {
    routeChangeClock.now = original;
    resetRouteChangeShown();
  }
});

test("routeChangeTimeLeft counts down a painted message and the learner record is untouched", async () => {
  await withRouteClock((setNow, home, l, rec) => {
    const before = JSON.stringify(l);
    setNow(1_000_000);
    assert.equal(routeChangeTimeLeft(rec), undefined, "not painted yet");
    home();
    setNow(1_000_000 + 3_000);
    assert.equal(routeChangeTimeLeft(rec), ROUTE_CHANGE_MS - 3_000);
    setNow(1_000_000 + ROUTE_CHANGE_MS + 1);
    home();
    assert.equal(
      routeChangeTimeLeft(rec),
      undefined,
      "expired: nothing is left to show",
    );
    assert.equal(JSON.stringify(l), before);
  });
});
