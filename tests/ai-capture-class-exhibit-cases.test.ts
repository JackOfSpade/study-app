import assert from "node:assert/strict";
import test from "node:test";
import {
  CLASS_EXHIBIT_CASE_IDS,
  selectSpecs,
} from "../scripts/ai-capture/build-class-exhibit-cases";

test("class-exhibit case ids are unique and include the photo cases", () => {
  assert.equal(
    new Set(CLASS_EXHIBIT_CASE_IDS).size,
    CLASS_EXHIBIT_CASE_IDS.length,
  );
  for (const id of ["ex-5", "ex-9", "ex-10", "ex-11", "ex-12"])
    assert.ok(CLASS_EXHIBIT_CASE_IDS.includes(id), id);
});

test("selectSpecs builds every case when none is named", () => {
  assert.deepEqual(
    selectSpecs().map((spec) => spec.id),
    CLASS_EXHIBIT_CASE_IDS,
  );
  assert.deepEqual(
    selectSpecs("").map((spec) => spec.id),
    CLASS_EXHIBIT_CASE_IDS,
  );
});

test("selectSpecs keeps the named cases in the order given", () => {
  assert.deepEqual(
    selectSpecs("ex-12, ex-5,ex-9").map((spec) => spec.id),
    ["ex-12", "ex-5", "ex-9"],
  );
});

test("selectSpecs refuses an unknown case", () => {
  assert.throws(() => selectSpecs("ex-5,ex-99"), /No class-exhibit case ex-99/);
});

test("the photo cases ask for a photo and say what they stress", () => {
  for (const spec of selectSpecs("ex-5,ex-9,ex-10,ex-11,ex-12")) {
    assert.match(spec.ask.brief, /^A photo of /, spec.id);
    assert.ok(spec.stress && spec.expect, spec.id);
    assert.ok(
      spec.recent.some((turn) => turn.role === "learner"),
      `${spec.id} has a learner line`,
    );
  }
});
