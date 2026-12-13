import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { roadmapTrack, roadmapTracks } from "../src/tracks";
import { TOPIC_QUESTIONS, topicQuestion } from "../src/topic-questions";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const roadmap = await parseRoadmapDocument(tsRoadmapText());
const topics: { key: string; title: string }[] = [];
for (const track of roadmapTracks(roadmap))
  for (const [id, title] of Object.entries(roadmapTrack(roadmap, track).topics))
    topics.push({ key: `${track}:${id}`, title });

test("the roadmap has the 59 topics the questions are written for", () => {
  assert.equal(topics.length, 59);
  assert.deepEqual(roadmapTracks(roadmap), ["PY", "PE", "TS"]);
});

test("every topic has exactly one question and nothing else does", () => {
  assert.deepEqual(
    Object.keys(TOPIC_QUESTIONS).sort(),
    topics.map((t) => t.key).sort(),
  );
});

test("every topic has one concise open-ended question and no description", () => {
  for (const { key, title } of topics) {
    const q = TOPIC_QUESTIONS[key];
    assert.ok(q.ask.endsWith("?"), `${key} ask ends with a question mark`);
    assert.deepEqual(Object.keys(q), ["ask"], `${key} has no description`);
    assert.doesNotMatch(q.ask, /tutor|e\.g\./i, `${key} stays learner-facing`);
    assert.ok(
      !q.ask.toLowerCase().includes(title.toLowerCase()),
      `${key} ask repeats the curriculum title`,
    );
    assert.ok(q.ask.length <= 100, `${key} ask is ${q.ask.length} characters`);
    assert.doesNotMatch(
      q.ask,
      /how comfortable/i,
      `${key} avoids vague comfort`,
    );
  }
});

test("every ask is distinct", () => {
  const asks = Object.values(TOPIC_QUESTIONS).map((q) => q.ask);
  assert.equal(new Set(asks).size, asks.length);
});

test("topicQuestion returns the entry for a known key", () => {
  assert.equal(
    topicQuestion("PY:T01", "ignored").ask,
    "What do you know about choosing data structures, runtime, correctness, and testing?",
  );
  assert.equal(topicQuestion("TS:T14", "ignored"), TOPIC_QUESTIONS["TS:T14"]);
});

test("topicQuestion builds a fallback from the name for an unknown key", () => {
  assert.deepEqual(topicQuestion("ZZ:T99", "Graph theory basics"), {
    ask: "What do you already know about graph theory basics?",
  });
  assert.equal(
    topicQuestion("toString", "Odd key").ask,
    "What do you already know about odd key?",
  );
});
