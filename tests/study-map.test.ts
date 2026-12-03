import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { activateCareerFocus } from "../src/career-profile";
import { initialStudy } from "../src/curriculum";
import type { Contract, Roadmap } from "../src/model";
import { studyMapHtml } from "../src/study-map";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { peDependencies } from "../src/roadmap-ts";
import { tsTrackProgress } from "../src/study-progress";
import { createRecord } from "./helpers/record";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
function setup() {
  const r = structuredClone(roadmap);
  const s = initialStudy(r, "live");
  activateCareerFocus(r, s);
  return { r, g: createRecord(r, s) };
}
const issued: Contract = {
  id: "issued-synthetic",
  track: "PE",
  objectiveIds: ["PE:T10.2"],
  scopes: ["Synthetic scope"],
  depth: 1,
  phase: "DIAGNOSE_ALL",
  review: false,
  ledgerVersion: 0,
  priorEvidence: [],
};

test("issued topic is the highlighted node, with real topic and tier counts", () => {
  const { r, g } = setup();
  const html = studyMapHtml(g, r, issued);
  assert.match(html, /7<small> of 131/);
  assert.match(
    html,
    /study-map-topic is-current" data-topic-key="PE:T10"[^>]*aria-current="step"/,
  );
  assert.doesNotMatch(html, /study-checkpoint|<details/);
  assert.match(html, /Probing now/);
  assert.match(html, /study-topic-count">1 of 2/);
  assert.doesNotMatch(html, /study-current-topic|study-review-notes/);
  assert.match(
    html,
    /<button type="button" class="study-topic-toggle quiet" tabindex="-1" data-study-topic-toggle/,
  );
  assert.doesNotMatch(html, /<div[^>]*role="button"/);
});

test("rendering an issued question does not initialize or reschedule the learner ledger", () => {
  const { r, g } = setup();
  delete g.study.learner;
  const before = structuredClone(g.study);
  studyMapHtml(g, r, issued);
  assert.deepEqual(g.study, before);
});

test("carried question outside active requirements never highlights a different required checkpoint", () => {
  const { r, g } = setup();
  // T01 remains required, but this particular objective is reference material.
  const html = studyMapHtml(g, r, { ...issued, objectiveIds: ["PE:T01.2"] });
  assert.doesNotMatch(html, /class="study-map-topic is-current"/);
  assert.doesNotMatch(html, /study-current-topic|data-study-locate/);
});

test("lower-tier review keeps active map totals without adding a summary card", () => {
  const { r, g } = setup();
  g.study.learner!.tracks.PE.tier = 2;
  const html = studyMapHtml(g, r, { ...issued, review: true });
  assert.match(html, /Tier 2/);
  assert.match(html, /0<small> of 51/);
  assert.match(html, /data-current-marker="issued:issued-synthetic"/);
  assert.match(html, /Reviewing Tier 1/);
  assert.match(html, /study-map-topic is-current" data-topic-key="PE:T10"/);
  assert.doesNotMatch(html, /study-current-topic/);
});

test("final transfer requirements are separate from ordinary checkpoint totals", () => {
  const { r, g } = setup();
  g.study.learner!.tracks.PE.tier = 4;
  const html = studyMapHtml(g, r, {
    ...issued,
    kind: "transfer",
    depth: 4,
    objectiveIds: ["PE:T01"],
  });
  assert.doesNotMatch(html, /class="study-map-topic is-current"/);
  assert.doesNotMatch(html, /study-current-topic/);
});

test("topic names are escaped and the diagram contains no deeper checkpoint expansion", () => {
  const { r, g } = setup();
  r.tracks.PE.topics.T10 = '<img src=x onerror="unsafe">';
  r.tracks.PE.objectives.find((o) => o.id === "PE:T10.2")!.scope =
    "<script>unsafe</script>";
  g.study.knowledgeGaps = [
    {
      id: "synthetic-gap",
      encounter: "synthetic",
      runId: "synthetic",
      track: "PE",
      objectiveIds: ["PE:T10.2"],
      depth: 1,
      facet: { id: "request", description: "<b>Observed gap</b>" },
      statement: "Synthetic gap declaration",
      requestId: "synthetic",
      provider: "synthetic",
      at: "2026-10-25T12:00:00Z",
    },
  ];
  const html = studyMapHtml(g, r, issued);
  assert.doesNotMatch(html, /<script|<img|<b>/i);
  assert.match(html, /&lt;img src=x onerror=&quot;unsafe&quot;&gt;/);
  assert.doesNotMatch(
    html,
    /<details|study-checkpoint|Observed gap|Saved learning notes/,
  );
  assert.doesNotMatch(html, /Assessment evidence/);
});

async function tsSetup() {
  const r = await parseRoadmapDocument(tsRoadmapText());
  const s = initialStudy(r, "live");
  activateCareerFocus(r, s);
  assert.ok(s.learner!.cells["TS:T01.1"], "the ledger carries TS cells");
  return { r, g: createRecord(r, s) };
}
/** Marks every required TS cell of a topic proven at a depth. */
function prove(
  r: Roadmap,
  g: ReturnType<typeof createRecord>,
  topic: string,
  depth: number,
) {
  for (const o of r.tracks.TS!.objectives)
    if (o.id.startsWith(`TS:${topic}.`)) {
      const states = g.study.learner!.cells[o.id].states;
      if (states[depth - 1] !== "—") states[depth - 1] = "P";
    }
}
const tsColumn = (html: string) =>
  html.split('data-track="TS"')[1]?.split('<div class="study-map-legend"')[0] ??
  "";

test("without a TS part the map has no TypeScript column and keeps its exact markup", () => {
  const { r, g } = setup();
  const html = studyMapHtml(g, r, issued);
  assert.equal(r.tracks.TS, undefined);
  assert.doesNotMatch(
    html,
    /data-track="TS"|has-three-tracks|data-ts-status|waits for TypeScript|study-add-track/,
  );
  assert.match(html, /class="study-map-columns"/);
  // Every panel is exactly: the rating row, then the AI assessment label.
  assert.equal(
    (
      html.match(/<\/button><\/div><span class="study-label">AI KNOWLEDGE/g) ??
      []
    ).length,
    (html.match(/class="study-topic-assessment-panel"/g) ?? []).length,
  );
  // The card is opt-in: a host that does not offer it gets the same bytes.
  assert.equal(studyMapHtml(g, r, issued, undefined, false), html);
});

test("the TypeScript column lists the 14 topics in curriculum order with their status", async () => {
  const { r, g } = await tsSetup();
  const order = r.tracks.TS!.order!;
  assert.equal(order.length, 14);
  prove(r, g, order[0], 1);
  prove(r, g, order[0], 2);
  prove(r, g, order[1], 1);
  const html = studyMapHtml(g, r);
  assert.match(html, /study-map-columns has-three-tracks"/);
  const column = tsColumn(html);
  const keys = [...column.matchAll(/data-topic-key="TS:(T\d+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(keys, order);
  const statusOf = (id: string) =>
    new RegExp(`data-topic-key="TS:${id}"[^>]*data-ts-status="(\\w+)"`).exec(
      column,
    )?.[1];
  assert.equal(statusOf(order[0]), "taught");
  // The second topic has D1 done but not D2: it is the first untaught one.
  assert.equal(statusOf(order[1]), "current");
  assert.equal(statusOf(order[2]), "fresh");
  assert.match(column, /Up next/);
  assert.match(column, /study-take-class/);
  assert.match(column, /AI KNOWLEDGE ASSESSMENT/);
  assert.match(column, /<h3>TypeScript<\/h3><strong>1 of 14 taught/);
  prove(r, g, order[2], 1);
  prove(r, g, order[1], 2);
  const later = tsColumn(studyMapHtml(g, r));
  const stage = (id: string) =>
    new RegExp(`TS:${id}"[^>]*data-ts-status="(\\w+)"`).exec(later)?.[1];
  assert.equal(stage(order[1]), "taught");
  // The third topic has D1 done: it is now the first untaught topic.
  assert.equal(stage(order[2]), "current");
  assert.equal(stage(order[3]), "fresh");
  prove(r, g, order[3], 1);
  const last = tsColumn(studyMapHtml(g, r));
  assert.match(
    last,
    new RegExp(`TS:${order[3]}"[^>]*data-ts-status="started"`),
  );
  assert.match(last, /<h3>TypeScript<\/h3><strong>2 of 14 taught/);
});

test("once every topic is taught the column shows D3 progress per topic", async () => {
  const { r, g } = await tsSetup();
  const order = r.tracks.TS!.order!;
  for (const topic of order) {
    prove(r, g, topic, 1);
    prove(r, g, topic, 2);
  }
  prove(r, g, order[0], 3);
  const progress = tsTrackProgress(r, g.study);
  assert.ok(progress.allTaught);
  assert.equal(progress.topics.filter((t) => t.current).length, 0);
  const first = progress.topics[0];
  assert.ok(first.d3.total > 0 && first.d3.passed === first.d3.total);
  const column = tsColumn(studyMapHtml(g, r));
  assert.equal((column.match(/data-ts-status="taught"/g) ?? []).length, 14);
  assert.match(
    column,
    new RegExp(`D3 ${first.d3.passed} of ${first.d3.total}`),
  );
});

test("tsTrackProgress is empty without TS and counts D1/D2/D3 per topic", async () => {
  const { r, g } = setup();
  assert.deepEqual(tsTrackProgress(r, g.study).topics, []);
  const ts = await tsSetup();
  const [topic] = tsTrackProgress(ts.r, ts.g.study).topics;
  assert.equal(topic.id, ts.r.tracks.TS!.order![0]);
  assert.equal(topic.name, ts.r.tracks.TS!.topics[topic.id]);
  assert.equal(topic.current, true);
  assert.equal(topic.taught, false);
  assert.equal(topic.d1.passed, 0);
  assert.ok(topic.d1.total > 0 && topic.d2.total > 0);
});

test("a PE topic panel names the TS topics its gated objectives still wait for", async () => {
  const { r, g } = await tsSetup();
  const deps = peDependencies(r);
  const gated = r.tracks.PE.objectives.find((o) => {
    const dep = deps[o.id];
    return (
      dep && !dep.frontendOnly && dep.fromDepth === 1 && o.cells[0] !== "—"
    );
  })!;
  assert.ok(gated, "a PE objective gated at D1");
  const topic = gated.id.split(":")[1].split(".")[0];
  const waitsFor = deps[gated.id].topics.map((t) => r.tracks.TS!.topics[t]);
  g.study.learner!.tracks.PE.tier = 1;
  const html = studyMapHtml(g, r);
  const panel =
    html.split(`data-topic-key="PE:${topic}"`)[1]?.split("</li>")[0] ?? "";
  const line = /Some of this waits for TypeScript: ([^<]*)</.exec(panel);
  assert.ok(line, "the waiting line is in that panel");
  for (const name of waitsFor) assert.ok(line[1].includes(name), name);
  // Once those TS topics reach D1 the line goes away.
  for (const t of deps[gated.id].topics) prove(r, g, t, 1);
  const after =
    studyMapHtml(g, r)
      .split(`data-topic-key="PE:${topic}"`)[1]
      ?.split("</li>")[0] ?? "";
  const still = /Some of this waits for TypeScript: ([^<]*)</.exec(after);
  for (const name of waitsFor) assert.ok(!still || !still[1].includes(name));
  // A roadmap without TS never shows the line.
  const plain = setup();
  assert.doesNotMatch(studyMapHtml(plain.g, plain.r), /waits for TypeScript/);
});

test("the Add card shows only when offered and the roadmap has no TS", async () => {
  const { r, g } = setup();
  const offered = studyMapHtml(g, r, undefined, undefined, true);
  assert.match(
    offered,
    /<h2 id="study-add-track-title">Add the TypeScript track<\/h2>/,
  );
  assert.match(
    offered,
    /data-add-track-review>Review the TypeScript track<\/button>/,
  );
  const ts = await tsSetup();
  assert.doesNotMatch(
    studyMapHtml(ts.g, ts.r, undefined, undefined, true),
    /study-add-track/,
  );
});
