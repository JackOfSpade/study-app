import assert from "node:assert/strict";
import test from "node:test";
import {
  QUICK_LIMITS,
  QUICK_TRACK,
  isQuickTopicKey,
} from "../src/lesson-cards";
import { topicKey } from "../src/classroom-types";
import {
  cleanQuickText,
  newQuickTopic,
  quickLimitsOk,
} from "../src/quick-lesson";

test("cleanQuickText collapses whitespace, strips invisible characters and caps", () => {
  assert.equal(
    cleanQuickText("  how  do\n\tsprings\u200B work? ", 100),
    "how do springs work?",
  );
  assert.equal(cleanQuickText("a\u0000b\u202Ec", 10), "a b c");
  assert.equal(cleanQuickText("abcdefghij", 4), "abcd");
  assert.equal(cleanQuickText(42 as unknown as string, 4), "");
  // A cut never leaves half a surrogate pair.
  assert.equal(cleanQuickText("ab\u{1F600}", 3), "ab");
});

test("a new quick topic is a one-line, objective-free topic on the reserved track", () => {
  const topic = newQuickTopic("  how do spring\nwater companies work? ");
  assert.equal(topic.track, QUICK_TRACK);
  assert.match(topic.id, /^q[0-9a-z]{8}$/);
  assert.equal(topic.name, "how do spring water companies work?");
  assert.equal(topic.depth, 1);
  assert.deepEqual(topic.objectives, []);
  assert.equal(isQuickTopicKey(topicKey(topic)), true);
  assert.notEqual(newQuickTopic("x").id, newQuickTopic("x").id);
});

test("the name is capped at the request limit and an id can be given", () => {
  const topic = newQuickTopic(
    "w".repeat(QUICK_LIMITS.request + 50),
    "qabc12345",
  );
  assert.equal(topic.name.length, QUICK_LIMITS.request);
  assert.equal(topic.id, "qabc12345");
});

test("quickLimitsOk needs a request and keeps both answers within their limits", () => {
  assert.equal(quickLimitsOk("springs", "Nothing yet"), true);
  assert.equal(quickLimitsOk("", "x"), false);
  assert.equal(quickLimitsOk("x".repeat(QUICK_LIMITS.request + 1), ""), false);
  assert.equal(quickLimitsOk("x", "y".repeat(QUICK_LIMITS.known + 1)), false);
  assert.equal(
    quickLimitsOk(
      "x".repeat(QUICK_LIMITS.request),
      "y".repeat(QUICK_LIMITS.known),
    ),
    true,
  );
});
