import assert from "node:assert/strict";
import test from "node:test";
import { normalizeDrawing, parsePath } from "../scripts/lib/board-schema.mjs";
import type { BoardElement } from "../scripts/lib/board-schema.mjs";
import {
  clampPoint,
  createBoardEditor,
  hitTest,
  hitTestJoinable,
  nextLearnerId,
  simplifyStroke,
  strokePath,
  translateElement,
} from "../src/board-editor";

const learner = (el: object) => ({ ...el, author: "learner" }) as BoardElement;
const tutor = (el: object) => ({ ...el, author: "tutor" }) as BoardElement;

test("importing the module touches no DOM global", () => {
  assert.equal(typeof globalThis.document, "undefined");
  assert.equal(typeof createBoardEditor, "function");
});

test("clampPoint keeps points on the canvas and rounds to one decimal", () => {
  assert.deepEqual(clampPoint(-5, 700), { x: 0, y: 600 });
  assert.deepEqual(clampPoint(1200, -1), { x: 960, y: 0 });
  assert.deepEqual(clampPoint(480.26, 300.04), { x: 480.3, y: 300 });
  assert.deepEqual(clampPoint(960, 600), { x: 960, y: 600 });
  assert.deepEqual(clampPoint(Number.NaN, 10), { x: 0, y: 10 });
});

test("simplifyStroke reduces a straight 10-point stroke to its ends", () => {
  const stroke = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: 5 }));
  assert.deepEqual(simplifyStroke(stroke, 1.5), [
    { x: 0, y: 5 },
    { x: 90, y: 5 },
  ]);
});

test("simplifyStroke keeps corners and drops points on the runs", () => {
  const stroke = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
    { x: 100, y: 100 },
  ];
  assert.deepEqual(simplifyStroke(stroke, 1.5), [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
  ]);
});

test("simplifyStroke honours the tolerance", () => {
  const bump = [
    { x: 0, y: 0 },
    { x: 5, y: 10 },
    { x: 10, y: 0 },
  ];
  assert.deepEqual(simplifyStroke(bump, 1.5), bump);
  assert.deepEqual(simplifyStroke(bump, 20), [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
  ]);
  assert.deepEqual(simplifyStroke([{ x: 1, y: 2 }], 1.5), [{ x: 1, y: 2 }]);
  assert.deepEqual(simplifyStroke([], 1.5), []);
});

test("strokePath writes absolute M, L and Q with one decimal", () => {
  assert.equal(strokePath([]), "");
  assert.equal(strokePath([{ x: 5, y: 5 }]), "M5 5");
  assert.equal(
    strokePath([
      { x: 0, y: 0 },
      { x: 10, y: 10.5 },
    ]),
    "M0 0 L10 10.5",
  );
  assert.equal(
    strokePath([
      { x: 0.04, y: 0.06 },
      { x: 10.26, y: 10.24 },
    ]),
    "M0 0.1 L10.3 10.2",
  );
  assert.equal(
    strokePath([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ]),
    "M0 0 Q10 10 20 0",
  );
  assert.equal(
    strokePath([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
      { x: 30, y: 10 },
    ]),
    "M0 0 Q10 10 15 5 Q20 0 30 10",
  );
});

test("strokePath output is valid path data in a valid drawing", () => {
  const d = strokePath([
    { x: 10, y: 10 },
    { x: 60, y: 40 },
    { x: 120, y: 15 },
    { x: 200, y: 90 },
  ]);
  assert.equal(parsePath(d).ok, true);
  const result = normalizeDrawing(
    { base: -1, elements: [learner({ id: "l-1", type: "path", d })] },
    [],
  );
  assert.deepEqual(result.problems, []);
  assert.equal(result.drawing?.elements[0]?.id, "l-1");
});

test("translateElement moves a path through its absolute coordinates", () => {
  const path = learner({
    id: "l-1",
    type: "path",
    d: "M10 10 L20 20 Q30 30 40 40",
    stroke: "red",
  });
  const moved = translateElement(path, 5, -5);
  assert.deepEqual(moved, { ...path, d: "M15 5 L25 15 Q35 25 45 35" });
  assert.equal(
    (path as { d: string }).d,
    "M10 10 L20 20 Q30 30 40 40",
    "the original is not changed",
  );
});

test("translateElement moves every learner element type", () => {
  assert.deepEqual(
    translateElement(
      learner({ id: "l-1", type: "rect", x: 10, y: 20, w: 30, h: 40 }),
      5,
      -5,
    ),
    learner({ id: "l-1", type: "rect", x: 15, y: 15, w: 30, h: 40 }),
  );
  assert.deepEqual(
    translateElement(
      learner({ id: "l-2", type: "ellipse", cx: 100, cy: 50, rx: 20, ry: 10 }),
      -10.5,
      0.25,
    ),
    learner({ id: "l-2", type: "ellipse", cx: 89.5, cy: 50.3, rx: 20, ry: 10 }),
  );
  assert.deepEqual(
    translateElement(
      learner({
        id: "l-3",
        type: "line",
        x1: 0,
        y1: 0,
        x2: 10,
        y2: 20,
        arrow: "end",
      }),
      3,
      4,
    ),
    learner({
      id: "l-3",
      type: "line",
      x1: 3,
      y1: 4,
      x2: 13,
      y2: 24,
      arrow: "end",
    }),
  );
  assert.deepEqual(
    translateElement(
      learner({
        id: "l-4",
        type: "polygon",
        points: [
          [0, 0],
          [10, 0],
          [5, 8],
        ],
      }),
      1,
      2,
    ),
    learner({
      id: "l-4",
      type: "polygon",
      points: [
        [1, 2],
        [11, 2],
        [6, 10],
      ],
    }),
  );
  assert.deepEqual(
    translateElement(
      learner({ id: "l-5", type: "text", x: 50, y: 60, text: "hi" }),
      -50,
      10,
    ),
    learner({ id: "l-5", type: "text", x: 0, y: 70, text: "hi" }),
  );
  const connector = learner({
    id: "l-6",
    type: "connector",
    from: "l-1",
    to: "l-2",
  });
  assert.deepEqual(translateElement(connector, 40, 40), connector);
});

test("nextLearnerId is one past the highest l-<n>", () => {
  assert.equal(nextLearnerId([]), "l-1");
  assert.equal(nextLearnerId(["l-1", "l-3", "a", "l-x", "l-2.b"]), "l-4");
  assert.equal(nextLearnerId(new Set(["box", "l-9"])), "l-10");
  assert.equal(nextLearnerId(["l-2", "l-10"]), "l-11");
});

test("hitTest returns the topmost of two overlapping rects", () => {
  const a = learner({ id: "l-1", type: "rect", x: 0, y: 0, w: 100, h: 100 });
  const b = learner({ id: "l-2", type: "rect", x: 50, y: 50, w: 100, h: 100 });
  assert.equal(hitTest([a, b], 75, 75, 0), "l-2");
  assert.equal(hitTest([b, a], 75, 75, 0), "l-1");
  assert.equal(hitTest([a, b], 10, 10, 0), "l-1");
  assert.equal(hitTest([a, b], 300, 300, 0), undefined);
  assert.equal(hitTest([a, b], 152, 100, 0), undefined);
  assert.equal(hitTest([a, b], 152, 100, 3), "l-2");
});

test("hitTest ignores base elements", () => {
  const base = tutor({ id: "box", type: "rect", x: 200, y: 200, w: 50, h: 50 });
  const mine = learner({ id: "l-1", type: "rect", x: 0, y: 0, w: 50, h: 50 });
  assert.equal(hitTest([mine, base], 220, 220, 5), undefined);
  const over = tutor({ id: "top", type: "rect", x: 0, y: 0, w: 50, h: 50 });
  assert.equal(hitTest([mine, over], 25, 25, 0), "l-1");
});

test("hitTest matches lines and paths by distance to their segments", () => {
  const line = learner({
    id: "l-1",
    type: "line",
    x1: 0,
    y1: 0,
    x2: 100,
    y2: 0,
    strokeWidth: 2,
  });
  assert.equal(hitTest([line], 50, 4, 3), "l-1");
  assert.equal(hitTest([line], 50, 5.5, 3), undefined);
  assert.equal(hitTest([line], 104, 0, 3), "l-1");
  assert.equal(hitTest([line], 105.5, 0, 3), undefined);
  const path = learner({ id: "l-2", type: "path", d: "M0 0 L100 0" });
  assert.equal(hitTest([path], 50, 2, 2), "l-2");
  assert.equal(hitTest([path], 50, 20, 2), undefined);
});

test("hitTest matches shapes by area, ellipses by their curve", () => {
  const ellipse = learner({
    id: "l-1",
    type: "ellipse",
    cx: 100,
    cy: 100,
    rx: 50,
    ry: 20,
  });
  assert.equal(hitTest([ellipse], 100, 115, 0), "l-1");
  assert.equal(hitTest([ellipse], 145, 100, 0), "l-1");
  assert.equal(hitTest([ellipse], 145, 115, 0), undefined);
  assert.equal(hitTest([ellipse], 100, 130, 0), undefined);
  const triangle = learner({
    id: "l-2",
    type: "polygon",
    points: [
      [0, 0],
      [100, 0],
      [50, 100],
    ],
  });
  assert.equal(hitTest([triangle], 50, 30, 0), "l-2");
  assert.equal(hitTest([triangle], 5, 80, 0), undefined);
});

test("hitTest matches text by its estimated box", () => {
  const text = learner({
    id: "l-1",
    type: "text",
    x: 10,
    y: 20,
    text: "hello",
  });
  assert.equal(hitTest([text], 30, 20, 0), "l-1");
  assert.equal(hitTest([text], 100, 20, 0), undefined);
  assert.equal(hitTest([text], 30, 40, 0), undefined);
  const centred = learner({
    id: "l-2",
    type: "text",
    x: 200,
    y: 20,
    text: "hello",
    anchor: "middle",
  });
  assert.equal(hitTest([centred], 185, 20, 0), "l-2");
  assert.equal(hitTest([centred], 230, 20, 0), undefined);
});

test("hitTest matches a connector along the line between its elements", () => {
  const a = learner({ id: "l-1", type: "rect", x: 0, y: 0, w: 100, h: 100 });
  const b = learner({ id: "l-2", type: "rect", x: 300, y: 0, w: 100, h: 100 });
  const c = learner({ id: "l-3", type: "connector", from: "l-1", to: "l-2" });
  assert.equal(hitTest([a, b, c], 200, 50, 3), "l-3");
  assert.equal(hitTest([a, b, c], 200, 80, 3), undefined);
});

test("hitTestJoinable sees base elements but not connectors", () => {
  const base = tutor({ id: "box", type: "rect", x: 200, y: 200, w: 50, h: 50 });
  const mine = learner({ id: "l-1", type: "rect", x: 0, y: 0, w: 50, h: 50 });
  const link = learner({
    id: "l-2",
    type: "connector",
    from: "box",
    to: "l-1",
  });
  assert.equal(hitTestJoinable([base, mine, link], 220, 220, 0), "box");
  assert.equal(hitTestJoinable([base, mine, link], 25, 25, 0), "l-1");
  assert.equal(hitTestJoinable([base, mine, link], 125, 125, 3), undefined);
});
