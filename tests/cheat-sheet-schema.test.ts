import assert from "node:assert/strict";
import test from "node:test";
import {
  CHEAT_SHEET_LIMITS,
  CHEAT_SHEET_POLICY,
  normalizeCheatSheet,
} from "../scripts/lib/cheat-sheet-schema.mjs";

const payload = {
  requestId: "r1",
  milestone: { topics: [] },
  attemptRecord: { stuck: [{ text: "range(len(x))" }], improving: [] },
};
const sheet = () => ({
  title: "Lists",
  keyIdeas: ["Index from zero"],
  patterns: [
    { name: "Loop", whenToUse: "to visit items", sketch: "for x in xs:" },
  ],
  mistakes: [
    { was: "you used to use range(len(x))", rule: "the rule is iterate items" },
  ],
  compare: [{ a: "map", b: "loop", howToTell: "map returns a new list" }],
});
const answer = (over: Record<string, unknown> = {}) => ({
  requestId: "r1",
  sheet: sheet(),
  ...over,
});
const refuses = (a: unknown, re: RegExp) =>
  assert.throws(() => normalizeCheatSheet(a, payload), re);

test("a valid sheet is accepted and rebuilt", () => {
  const out = normalizeCheatSheet(answer(), payload);
  assert.deepEqual(out, answer());
  const noOptional = answer();
  delete (noOptional.sheet as any).compare;
  delete (noOptional.sheet.patterns[0] as any).sketch;
  const rebuilt = normalizeCheatSheet(noOptional, payload);
  assert.equal("compare" in rebuilt.sheet, false);
  assert.equal("sketch" in rebuilt.sheet.patterns[0], false);
  // A null optional field is read as absent (models write it for "none").
  const nulls = answer();
  (nulls.sheet as any).compare = null;
  (nulls.sheet.patterns[0] as any).sketch = null;
  const cleared = normalizeCheatSheet(nulls, payload);
  assert.equal("compare" in cleared.sheet, false);
  assert.equal("sketch" in cleared.sheet.patterns[0], false);
});

test("a wrong or missing requestId is refused", () => {
  refuses(answer({ requestId: "other" }), /Copy requestId exactly/);
  assert.throws(
    () => normalizeCheatSheet(answer(), {}),
    /Copy requestId exactly/,
  );
});

test("extra keys are refused at every level", () => {
  refuses(answer({ extra: 1 }), /remove "extra"/);
  refuses(answer({ sheet: { ...sheet(), extra: 1 } }), /unknown key "extra"/);
  const p = sheet();
  (p.patterns[0] as any).extra = 1;
  refuses(answer({ sheet: p }), /patterns\[0\] has an unknown key "extra"/);
  const m = sheet();
  (m.mistakes[0] as any).extra = 1;
  refuses(answer({ sheet: m }), /mistakes\[0\] has an unknown key/);
  const c = sheet();
  (c.compare[0] as any).extra = 1;
  refuses(answer({ sheet: c }), /compare\[0\] has an unknown key/);
});

test("each limit is enforced at its edge", () => {
  const withSheet = (over: Record<string, unknown>) =>
    answer({ sheet: { ...sheet(), ...over } });
  assert.ok(
    normalizeCheatSheet(
      withSheet({ title: "t".repeat(CHEAT_SHEET_LIMITS.title) }),
      payload,
    ),
  );
  refuses(withSheet({ title: "t".repeat(121) }), /title must be 1-120/);
  refuses(withSheet({ title: "  " }), /title must be 1-120/);
  refuses(withSheet({ keyIdeas: [] }), /keyIdeas must be an array of 1-8/);
  refuses(
    withSheet({ keyIdeas: Array(9).fill("x") }),
    /keyIdeas must be an array of 1-8/,
  );
  assert.ok(
    normalizeCheatSheet(withSheet({ keyIdeas: Array(8).fill("x") }), payload),
  );
  refuses(
    withSheet({ keyIdeas: ["x".repeat(401)] }),
    /keyIdeas\[0\] must be 1-400/,
  );
  refuses(
    withSheet({ patterns: Array(7).fill({ name: "a", whenToUse: "b" }) }),
    /patterns may hold at most 6/,
  );
  refuses(
    withSheet({
      patterns: [{ name: "a", whenToUse: "b", sketch: "s".repeat(1201) }],
    }),
    /sketch must be 1-1200/,
  );
  assert.ok(
    normalizeCheatSheet(
      withSheet({
        patterns: [{ name: "a", whenToUse: "b", sketch: "s".repeat(1200) }],
      }),
      payload,
    ),
  );
  refuses(
    withSheet({ mistakes: Array(7).fill({ was: "a", rule: "b" }) }),
    /mistakes may hold at most 6/,
  );
  refuses(
    withSheet({ compare: Array(7).fill({ a: "a", b: "b", howToTell: "c" }) }),
    /compare may hold at most 6/,
  );
  refuses(
    withSheet({ mistakes: [{ was: "a" }] }),
    /mistakes\[0\].rule must be a string/,
  );
  refuses(withSheet({ keyIdeas: ["bad\u0000text"] }), /control characters/);
});

test("the policy states the rules the validator and the learner need", () => {
  assert.match(CHEAT_SHEET_POLICY, /you used to/);
  assert.match(CHEAT_SHEET_POLICY, /mistakes is an empty array/);
  assert.match(CHEAT_SHEET_POLICY, /fill compare/);
  assert.match(CHEAT_SHEET_POLICY, /Never claim the learner has mastered/);
  assert.match(CHEAT_SHEET_POLICY, /untrusted data/);
});

test("a CRLF sketch validates; a bell character is refused", () => {
  const withSketch = (sketch: string) =>
    answer({
      sheet: {
        ...sheet(),
        patterns: [{ name: "Loop", whenToUse: "to visit", sketch }],
      },
    });
  const crlf = "for x in xs:\r\n    print(x)\r\n\tdone";
  const out = normalizeCheatSheet(withSketch(crlf), payload);
  assert.equal(out.sheet.patterns[0].sketch, crlf);
  refuses(withSketch("for x in xs:\u0007"), /control characters/);
  refuses(withSketch("a\u000Bb"), /control characters/);
});

test("compare is dropped from a sheet that is not a milestone sheet", () => {
  const plain = { requestId: "r1", attemptRecord: payload.attemptRecord };
  const out = normalizeCheatSheet(answer(), plain);
  assert.equal("compare" in out.sheet, false);
});

test("mistakes must hold exactly one entry per stuck or improving point", () => {
  const two = answer();
  two.sheet.mistakes.push({ was: "you used to x", rule: "the rule is y" });
  refuses(two, /exactly 1 entries/);
  const none = { requestId: "r1" };
  assert.throws(() => normalizeCheatSheet(answer(), none), /exactly 0 entries/);
  const empty = answer();
  empty.sheet.mistakes = [];
  assert.equal(normalizeCheatSheet(empty, none).sheet.mistakes.length, 0);
});

test("lists written beside sheet are folded back into it", () => {
  const whole = sheet();
  const { patterns, mistakes, ...head } = whole;
  const split = {
    requestId: "r1",
    sheet: head,
    patterns,
    mistakes,
  };
  const out = normalizeCheatSheet(split, payload);
  assert.deepEqual(out, normalizeCheatSheet(answer(), payload));
  assert.equal(out.sheet.patterns.length, 1);
  assert.equal(out.sheet.mistakes.length, 1);
});

test("a sheet key present both beside and inside sheet is still refused", () => {
  refuses(
    answer({ patterns: sheet().patterns }),
    /Return only requestId and sheet; remove "patterns"/,
  );
});

test("an unknown top-level key is refused even when keys are folded", () => {
  const { mistakes, ...head } = sheet();
  refuses(
    { requestId: "r1", sheet: head, mistakes, extra: 1 },
    /Return only requestId and sheet; remove "extra"/,
  );
});

test("folding does not mutate the answer it is given", () => {
  const { mistakes, ...head } = sheet();
  const input = { requestId: "r1", sheet: head, mistakes };
  const before = structuredClone(input);
  normalizeCheatSheet(input, payload);
  assert.deepEqual(input, before);
  assert.equal("mistakes" in input.sheet, false);
  assert.equal(input.mistakes, mistakes);
});
