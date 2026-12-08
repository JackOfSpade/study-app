import assert from "node:assert/strict";
import test from "node:test";
import { keepsVoice, voiceChoice, VOICE_CHOICES } from "../src/tutor-voice";

test("the saved choice is female, male or any; anything else is any", () => {
  assert.deepEqual([...VOICE_CHOICES], ["any", "female", "male"]);
  assert.equal(voiceChoice("female"), "female");
  assert.equal(voiceChoice("male"), "male");
  for (const value of [undefined, null, "any", "Female", "robot", 1, {}])
    assert.equal(voiceChoice(value), "any");
});

test("a class keeps its voice only while it has one that fits the choice", () => {
  const female = { voiceId: "v1", voiceGender: "female" };
  assert.equal(keepsVoice(female, "any"), true);
  assert.equal(keepsVoice(female, "female"), true);
  assert.equal(keepsVoice(female, "male"), false);
  // A voice of neither gender fits only when any voice will do.
  const neutral = { voiceId: "v2", voiceGender: "neutral" };
  assert.equal(keepsVoice(neutral, "any"), true);
  assert.equal(keepsVoice(neutral, "female"), false);
  // A class saved before voices were drawn has none yet.
  assert.equal(keepsVoice({}, "any"), false);
  assert.equal(keepsVoice({ voiceGender: "male" }, "male"), false);
});
