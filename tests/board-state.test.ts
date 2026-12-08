import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTutorBoard,
  boardPayload,
  boardRecords,
  boardVersion,
  currentBoard,
  drawingAnswers,
  drawingRequired,
  historyText,
  partHasDrawing,
  prepareDrawing,
} from "../src/board-state";

const rect = (id: string, label: string, x = 10) => ({
  type: "rect",
  id,
  x,
  y: 10,
  w: 100,
  h: 50,
  label,
});
const figure = {
  summary: "The setup",
  ops: [{ op: "add", elements: [rect("fig-a", "Client")] }],
};
const human = (seq: number, drawing?: unknown): any => ({
  id: `message-${seq}`,
  author: "human",
  kind: "human",
  text: "x",
  seq,
  worldTime: 0,
  provenance: "live-human",
  ...(drawing ? { drawing } : {}),
});
const drawn = { base: 0, elements: [rect("mine", "Mine", 300)] };
const encounter = (extra: Record<string, unknown> = {}): any => ({
  state: "open",
  tutor: [],
  ...extra,
});
const staged = (drawingParts?: number[]): any => ({
  prompt: "p",
  staged: { shared: "shared", parts: ["one", "two", "three"] },
  ...(drawingParts ? { drawingParts } : {}),
});

test("an encounter without a figure or tutor change has no board", () => {
  const e = encounter({ problem: { prompt: "p" } });
  assert.deepEqual(boardRecords(e), []);
  assert.equal(boardVersion(e), -1);
  assert.deepEqual(currentBoard(e), []);
  assert.deepEqual(boardPayload(e), { version: -1, elements: [] });
});

test("the question's figure is version 0 and tutor changes follow from version 1", () => {
  const e = encounter({ problem: { prompt: "p", board: figure } });
  assert.deepEqual(boardRecords(e), [
    { version: 0, source: "question", summary: "The setup", ops: figure.ops },
  ]);
  assert.equal(boardVersion(e), 0);
  assert.deepEqual(
    currentBoard(e).map((x) => [x.id, x.author]),
    [["fig-a", "question"]],
  );
  const result = applyTutorBoard(
    e,
    {
      ops: [{ op: "add", elements: [rect("t1", "Cache", 300)] }],
      summary: "Cache",
    },
    "message-9",
  );
  assert.deepEqual(result, { applied: true, problems: [] });
  assert.deepEqual(
    e.board.changes.map((c: any) => [
      c.version,
      c.source,
      c.messageId,
      c.summary,
    ]),
    [[1, "tutor", "message-9", "Cache"]],
  );
  assert.equal(boardVersion(e), 1);
  assert.deepEqual(
    currentBoard(e).map((x) => x.id),
    ["fig-a", "t1"],
  );
  assert.deepEqual(
    currentBoard(e, 0).map((x) => x.id),
    ["fig-a"],
  );
  assert.equal(boardPayload(e).version, 1);
  assert.equal(boardPayload(e).elements.length, 2);
});

test("without a figure the first tutor change is version 1, not 0", () => {
  const e = encounter({ problem: { prompt: "p" } });
  assert.equal(
    applyTutorBoard(
      e,
      { ops: [{ op: "add", elements: [rect("t1", "A")] }] },
      "m1",
    ).applied,
    true,
  );
  assert.deepEqual(
    e.board.changes.map((c: any) => c.version),
    [1],
  );
  applyTutorBoard(
    e,
    { ops: [{ op: "add", elements: [rect("t2", "B", 300)] }] },
    "m2",
  );
  assert.deepEqual(
    e.board.changes.map((c: any) => c.version),
    [1, 2],
  );
});

test("a tutor change that does not validate is not recorded and names its problem", () => {
  const e = encounter({ problem: { prompt: "p", board: figure } });
  const result = applyTutorBoard(
    e,
    { ops: [{ op: "update", id: "nowhere", set: { label: "x" } }] },
    "m1",
  );
  assert.equal(result.applied, false);
  assert.ok(result.problems.length > 0);
  assert.match(result.problems.join(" "), /nowhere/);
  assert.equal(e.board, undefined);
  assert.equal(boardVersion(e), 0);
});

test("prepareDrawing rebases onto the current version and describes the drawing", () => {
  const e = encounter({ problem: { prompt: "p", board: figure } });
  applyTutorBoard(
    e,
    { ops: [{ op: "add", elements: [rect("t1", "Cache", 500)] }] },
    "m1",
  );
  const result = prepareDrawing(e, { base: 0, elements: drawn.elements });
  assert.deepEqual(result.problems, []);
  assert.equal(result.drawing?.base, 1);
  assert.equal(result.drawing?.elements[0].author, "learner");
  assert.match(result.text ?? "", /rect mine/);
  assert.match(result.text ?? "", /label "Mine"/);
});

test("prepareDrawing on an empty board is based on -1 and rejects a clashing id", () => {
  const e = encounter({ problem: { prompt: "p" } });
  assert.equal(prepareDrawing(e, drawn).drawing?.base, -1);
  const f = encounter({ problem: { prompt: "p", board: figure } });
  const clash = prepareDrawing(f, {
    base: 0,
    elements: [rect("fig-a", "Again", 400)],
  });
  assert.equal(clash.drawing, undefined);
  assert.equal(clash.text, undefined);
  assert.match(clash.problems.join(" "), /fig-a/);
  assert.ok(prepareDrawing(f, "nonsense").problems.length > 0);
});

test("drawingRequired follows the open part of a staged question and part 1 of a whole one", () => {
  const e = encounter({ problem: staged([2]), partsDone: [] });
  assert.equal(drawingRequired(e), false);
  e.partsDone = [5];
  assert.equal(drawingRequired(e), true);
  e.partsDone = [5, 9];
  assert.equal(drawingRequired(e), false);
  e.state = "consumed";
  e.partsDone = [5];
  assert.equal(drawingRequired(e), false);
  const whole = encounter({ problem: { prompt: "p", drawingParts: [1] } });
  assert.equal(drawingRequired(whole), true);
  assert.equal(drawingRequired({ ...whole, state: "consumed" }), false);
  assert.equal(drawingRequired(encounter({ problem: { prompt: "p" } })), false);
});

test("partHasDrawing counts only learner messages sent while the open part was open", () => {
  const e = encounter({
    problem: staged([2]),
    partsDone: [4],
    tutor: [human(1, drawn), human(3), human(6)],
  });
  assert.equal(partHasDrawing(e), false);
  e.tutor.push(human(7, drawn));
  assert.equal(partHasDrawing(e), true);
  const tutorDrew = { ...human(8), kind: "tutor", drawing: drawn };
  assert.equal(partHasDrawing({ ...e, tutor: [human(1), tutorDrew] }), false);
  const whole = encounter({
    problem: { prompt: "p" },
    tutor: [human(1, drawn)],
  });
  assert.equal(partHasDrawing(whole), true);
  assert.equal(
    partHasDrawing(encounter({ problem: { prompt: "p" }, tutor: [human(1)] })),
    false,
  );
});

test("drawingAnswers marks each drawing part by whether a learner drew while it was open", () => {
  const tutor = [human(1, drawn), human(3), human(6)];
  const e = encounter({ problem: staged([1, 2, 3]), partsDone: [2, 5] });
  assert.deepEqual(drawingAnswers(e, tutor), [
    { part: 1, drawn: true },
    { part: 2, drawn: false },
    { part: 3, drawn: false },
  ]);
  tutor.push(human(7, drawn));
  assert.deepEqual(drawingAnswers(e, tutor)?.[2], { part: 3, drawn: true });
  const tutorDrew = { ...human(4), kind: "tutor", drawing: drawn };
  assert.deepEqual(drawingAnswers(e, [tutorDrew])?.[1], { part: 2, drawn: false }); // prettier-ignore
  const whole = encounter({ problem: { prompt: "p", drawingParts: [1] } });
  assert.deepEqual(drawingAnswers(whole, [human(1)]), [{ part: 1, drawn: false }]); // prettier-ignore
  assert.equal(drawingAnswers(encounter({ problem: { prompt: "p" } }), tutor), undefined); // prettier-ignore
});

test("historyText puts the drawing description after the text, and stands alone without text", () => {
  assert.equal(historyText("My answer", undefined), "My answer");
  assert.equal(
    historyText("My answer", "rect a"),
    "My answer\n\n[Drawing]\nrect a",
  );
  assert.equal(historyText("", "rect a"), "[Drawing]\nrect a");
});
