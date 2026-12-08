import assert from "node:assert/strict";
import test from "node:test";
import { summariseFinish, verdictWords } from "../src/classroom-finish";

const deck = {
  slides: [
    { id: "s0", title: "Intro" },
    { id: "s1", title: "The idea", check: { prompt: "Which leaves first?" } },
    { id: "s2", title: "An example", check: { prompt: "Who is served?" } },
    { id: "s3", title: "Edge cases", check: { prompt: "What if empty?" } },
    { id: "s4", title: "Wrap", check: { prompt: "Name one use." } },
  ],
};

test("work on first lists not-yet checks, then partly, with their slides", () => {
  const s = summariseFinish(
    deck,
    { s1: "partly", s2: "right", s3: "not-yet", s4: "skipped" },
    [],
  );
  assert.deepEqual(
    s.workOnFirst.map((i) => [i.slideTitle, i.verdict]),
    [
      ["Edge cases", "not-yet"],
      ["The idea", "partly"],
    ],
  );
  assert.equal(s.workOnFirst[0].prompt, "What if empty?");
  assert.equal(
    s.tally,
    "Checks: 1 right, 1 partly right, 1 not yet, 1 skipped, of 4.",
  );
  assert.equal(s.total, 4);
  assert.equal(s.notYet, 1);
});

test("a class with every check right says so and lists nothing to work on", () => {
  const s = summariseFinish(
    deck,
    { s1: "right", s2: "right", s3: "right", s4: "right" },
    [],
  );
  assert.equal(s.headline, "Every check was right. Well done.");
  assert.deepEqual(s.workOnFirst, []);
});

test("a class without checks and a class of skips are told plainly", () => {
  const none = summariseFinish({ slides: [deck.slides[0]] }, {}, []);
  assert.equal(none.total, 0);
  assert.equal(none.headline, "This class had no check questions.");
  assert.equal(none.tally, "This class had no check questions.");
  const skipped = summariseFinish(
    deck,
    { s1: "skipped", s2: "skipped", s3: "skipped", s4: "skipped" },
    [],
  );
  assert.equal(skipped.headline, "You skipped the checks this time.");
});

test("the list is capped and the learner's questions are cleaned", () => {
  const many = {
    slides: Array.from({ length: 7 }, (_, i) => ({
      id: `c${i}`,
      title: `T${i}`,
      check: { prompt: `Q${i}` },
    })),
  };
  const checks = Object.fromEntries(
    many.slides.map((s) => [s.id, "not-yet" as const]),
  );
  const s = summariseFinish(many, checks, [" Why? ", "why?", "", "How so?"]);
  assert.equal(s.workOnFirst.length, 4);
  assert.deepEqual(s.questions, ["Why?", "How so?"]);
  assert.equal(verdictWords("not-yet"), "Not yet");
  assert.equal(verdictWords("partly"), "Partly right");
});

test("checks never answered (scrubbed past) count as skipped, so the tally adds up", () => {
  const none = summariseFinish(deck, {}, []);
  assert.equal(none.skipped, 4);
  assert.equal(none.headline, "You skipped the checks this time.");
  assert.doesNotMatch(none.headline, /No check went wrong/);
  assert.equal(
    none.tally,
    "Checks: 0 right, 0 partly right, 0 not yet, 4 skipped, of 4.",
  );
  const some = summariseFinish(deck, { s1: "right" }, []);
  assert.equal(
    some.right + some.partly + some.notYet + some.skipped,
    some.total,
  );
  assert.equal(some.skipped, 3);
});
