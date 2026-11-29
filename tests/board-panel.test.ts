import assert from "node:assert/strict";
import test from "node:test";
import {
  drawingThumbElements,
  insertAtCursor,
  panelState,
  referenceToken,
  sceneForVersion,
} from "../src/board-panel";
import { drawingThumb } from "../src/terminal-panels";

const rect = (id: string, label: string, extra: Record<string, unknown> = {}) =>
  ({
    type: "rect",
    id,
    x: 10,
    y: 10,
    w: 100,
    h: 50,
    label,
    ...extra,
  }) as any;
const record = (
  version: number,
  elements: any[],
  source: "question" | "tutor" = "tutor",
): any => ({
  version,
  source,
  summary: `v${version}`,
  ops: [{ op: "add", elements }],
});

test("referenceToken writes the id and the label", () => {
  assert.equal(
    referenceToken({ ...rect("db", "Database"), author: "tutor" }),
    '[board:db "Database"]',
  );
});

test("referenceToken replaces quotes and white space inside a label", () => {
  assert.equal(
    referenceToken({ ...rect("q", 'Say "hi"\n  now'), author: "tutor" }),
    "[board:q \"Say 'hi' now\"]",
  );
});

test("referenceToken cuts a long label to 40 characters ending in an ellipsis", () => {
  const token = referenceToken({
    ...rect("long", "a".repeat(60)),
    author: "tutor",
  });
  assert.equal(token, `[board:long "${"a".repeat(39)}…"]`);
  const label = token.slice(token.indexOf('"') + 1, token.lastIndexOf('"'));
  assert.equal(label.length, 40);
});

test("referenceToken uses the text of a text element and drops an empty label", () => {
  assert.equal(
    referenceToken({
      type: "text",
      id: "t1",
      x: 1,
      y: 2,
      text: "Cache",
      author: "learner",
    } as any),
    '[board:t1 "Cache"]',
  );
  assert.equal(
    referenceToken({ ...rect("bare", ""), author: "tutor" }),
    "[board:bare]",
  );
});

test("insertAtCursor writes the token at the caret with a space after", () => {
  const token = '[board:a "A"]';
  assert.deepEqual(insertAtCursor("", 0, 0, token), {
    value: `${token} `,
    cursor: token.length + 1,
  });
  assert.deepEqual(insertAtCursor("why is ", 7, 7, token), {
    value: `why is ${token} `,
    cursor: 7 + token.length + 1,
  });
});

test("insertAtCursor adds a leading space after a word and replaces a selection", () => {
  const token = "[board:a]";
  assert.deepEqual(insertAtCursor("why", 3, 3, token), {
    value: "why [board:a] ",
    cursor: 14,
  });
  assert.deepEqual(insertAtCursor("one XX two", 4, 6, token), {
    value: "one [board:a]  two",
    cursor: 14,
  });
  assert.deepEqual(insertAtCursor("ab", 99, 99, token), {
    value: "ab [board:a] ",
    cursor: 13,
  });
  assert.deepEqual(insertAtCursor("ab", 2, 0, token), {
    value: "[board:a] ",
    cursor: 10,
  });
});

const stepped = record(1, [
  rect("s1", "One", { step: 1 }),
  rect("s2", "Two", { step: 2 }),
]);

test("sceneForVersion counts the steps of the shown change only", () => {
  const records = [record(0, [rect("fig", "Fig")], "question"), stepped];
  const scene = sceneForVersion(records, 1);
  assert.deepEqual(
    scene.elements.map((x) => x.id),
    ["fig", "s1", "s2"],
  );
  assert.equal(scene.steps, 2);
  assert.deepEqual(sceneForVersion(records, 0).steps, 0);
  const later = sceneForVersion([...records, record(2, [rect("n", "N")])], 2);
  assert.equal(later.steps, 0);
  assert.deepEqual(
    later.elements.map((x) => x.step),
    [undefined, undefined, undefined, undefined],
  );
  assert.deepEqual(sceneForVersion(records, -1), { elements: [], steps: 0 });
});

test("panelState shows nothing without records", () => {
  assert.deepEqual(panelState([]), {
    latest: -1,
    version: -1,
    step: undefined,
  });
});

test("panelState jumps to a new latest version and starts a stepped change at step 1", () => {
  const first = record(0, [rect("fig", "Fig")], "question");
  const opened = panelState([first]);
  assert.deepEqual(opened, { latest: 0, version: 0, step: undefined });
  assert.deepEqual(panelState([first, stepped], opened), {
    latest: 1,
    version: 1,
    step: 1,
  });
  const plain = record(1, [rect("p", "P")]);
  assert.deepEqual(
    panelState([first, plain], { latest: 0, version: 0, step: undefined }),
    { latest: 1, version: 1, step: undefined },
  );
});

test("panelState keeps the learner's version and step while nothing new arrives", () => {
  const records = [record(0, [rect("fig", "Fig")], "question"), stepped];
  assert.deepEqual(
    panelState(records, { latest: 1, version: 0, step: undefined }),
    { latest: 1, version: 0, step: undefined },
  );
  assert.deepEqual(panelState(records, { latest: 1, version: 1, step: 2 }), {
    latest: 1,
    version: 1,
    step: 2,
  });
  assert.deepEqual(panelState(records, { latest: 1, version: 1, step: 9 }), {
    latest: 1,
    version: 1,
    step: 2,
  });
  assert.deepEqual(
    panelState(records, { latest: 1, version: 1, step: undefined }),
    { latest: 1, version: 1, step: undefined },
  );
});

test("drawingThumbElements puts the learner's marks over the board they drew on", () => {
  const e: any = {
    problem: {
      prompt: "p",
      board: { ops: [{ op: "add", elements: [rect("fig", "Fig")] }] },
    },
    board: { changes: [] },
  };
  const mine = [{ ...rect("mine", "Mine"), author: "learner" }];
  assert.deepEqual(
    drawingThumbElements(e, { base: 0, elements: mine }).map((x) => [
      x.id,
      x.author,
    ]),
    [
      ["fig", "question"],
      ["mine", "learner"],
    ],
  );
  assert.deepEqual(
    drawingThumbElements(e, { base: -1, elements: mine }).map((x) => x.id),
    ["mine"],
  );
});

test("drawingThumb survives a malformed saved drawing", () => {
  const e: any = { problem: undefined, board: { changes: [] } };
  const bad = { id: "l-1", type: "polygon", author: "learner" };
  const m: any = { id: "m1", kind: "human", drawing: { base: -1, elements: [bad] } }; // prettier-ignore
  let html = "";
  assert.doesNotThrow(() => {
    html = drawingThumb(e, m);
  });
  assert.equal(typeof html, "string");
  assert.match(html, /data-board-thumb="m1"/);
  assert.equal(drawingThumb(e, { id: "m2", kind: "human" } as any), "");
});
