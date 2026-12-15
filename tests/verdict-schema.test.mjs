import assert from "node:assert/strict";
import test from "node:test";
import {
  VERDICT_LIMITS,
  derivedVerdict,
  normalizeVerdict,
} from "../scripts/lib/verdict-schema.mjs";

const check = {
  id: "c1",
  prompt: "p",
  type: "recall_definition",
  requiredElements: [
    { id: "e1", text: "one" },
    { id: "e2", text: "two" },
  ],
  answerTokens: [],
  rubric: { right: "r", partly: "p", wrong: "w" },
};
const el = (id, met) => ({ id, met, evidence: `ev ${id}` });
const reply = (verdict, e1, e2, more = {}) => ({
  verdict,
  elements: [el("e1", e1), el("e2", e2)],
  reasonForTutor: "why",
  ...more,
});

test("the verdict is derived from the elements", () => {
  assert.equal(derivedVerdict([{ met: true }, { met: true }]), "right");
  assert.equal(derivedVerdict([{ met: true }, { met: false }]), "partly");
  assert.equal(derivedVerdict([{ met: false }]), "wrong");
  const ok = normalizeVerdict(reply("right", true, true), { check });
  assert.equal(ok.verdict, "right");
  assert.deepEqual(ok.notes, []);
});

test("right with an unmet element is corrected to partly, with a note", () => {
  const out = normalizeVerdict(reply("right", true, false), { check });
  assert.equal(out.verdict, "partly");
  assert.equal(out.notes.length, 1);
  assert.match(out.notes[0], /"right" was corrected to "partly"/);
});

test("partly with none met is corrected to wrong; wrong with some met to partly", () => {
  assert.equal(
    normalizeVerdict(reply("partly", false, false), { check }).verdict,
    "wrong",
  );
  assert.equal(
    normalizeVerdict(reply("wrong", false, true), { check }).verdict,
    "partly",
  );
});

test("ask requires askBack and is never turned into a grade", () => {
  assert.throws(
    () =>
      normalizeVerdict(
        { verdict: "ask", elements: [], reasonForTutor: "x" },
        { check },
      ),
    /askBack/,
  );
  const out = normalizeVerdict(
    {
      verdict: "ask",
      elements: [],
      reasonForTutor: "x",
      askBack: "Did you mean cache, the store?",
    },
    { check },
  );
  assert.equal(out.verdict, "ask");
  assert.equal(out.askBack, "Did you mean cache, the store?");
});

test("an invented element id, a duplicate, a missing element and a bad verdict are rejected", () => {
  const bad = (answer, pattern) =>
    assert.throws(() => normalizeVerdict(answer, { check }), pattern);
  bad(
    {
      ...reply("right", true, true),
      elements: [el("e1", true), el("e9", true)],
    },
    /e9/,
  );
  bad(
    {
      ...reply("right", true, true),
      elements: [el("e1", true), el("e1", true)],
    },
    /twice/,
  );
  bad({ ...reply("right", true, true), elements: [el("e1", true)] }, /e2/);
  bad(reply("great", true, true), /verdict must be/);
});

test("lengths are capped", () => {
  const long = "x".repeat(900);
  const out = normalizeVerdict(
    {
      verdict: "right",
      elements: [
        { id: "e1", met: true, evidence: long },
        { id: "e2", met: true, evidence: long },
      ],
      reasonForTutor: long,
    },
    { check },
  );
  assert.equal(out.reasonForTutor.length, VERDICT_LIMITS.reason);
  assert.equal(out.elements[0].evidence.length, VERDICT_LIMITS.evidence);
  const ask = normalizeVerdict(
    { verdict: "ask", elements: [], reasonForTutor: "r", askBack: long },
    { check },
  );
  assert.equal(ask.askBack.length, VERDICT_LIMITS.askBack);
});

const previous = {
  verdict: "partly",
  elements: [el("e1", true), el("e2", false)],
};

test("a challenge changes the verdict only when it names an element that flipped", () => {
  const challenge = { claim: "I said two", previous };
  const changed = normalizeVerdict(
    reply("right", true, true, { changed: true, misjudgedElement: "e2" }),
    { check, challenge },
  );
  assert.equal(changed.verdict, "right");
  assert.equal(changed.changed, true);
  assert.equal(changed.misjudgedElement, "e2");
});

test("mere pushback keeps the previous verdict, even if the model says changed", () => {
  const challenge = { claim: "you are wrong", previous };
  const kept = normalizeVerdict(reply("right", true, true, { changed: true }), {
    check,
    challenge,
  });
  assert.equal(kept.verdict, "partly");
  assert.equal(kept.changed, false);
  assert.deepEqual(
    kept.elements.map((e) => e.met),
    [true, false],
  );
  // Naming an element that did not change is no reason to change either.
  const same = normalizeVerdict(
    reply("partly", true, false, { changed: true, misjudgedElement: "e1" }),
    { check, challenge },
  );
  assert.equal(same.verdict, "partly");
  assert.equal(same.changed, false);
});
