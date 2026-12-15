import assert from "node:assert/strict";
import test from "node:test";
import { clampPanelOffset } from "../src/drag-panel";

const box = { left: 240, top: 100, width: 520, height: 400 };
const viewport = { width: 1000, height: 800 };

test("an offset inside the limits is unchanged", () => {
  assert.deepEqual(clampPanelOffset({ x: 30, y: -20 }, box, viewport), {
    x: 30,
    y: -20,
  });
});

test("the panel cannot leave past the right edge", () => {
  // left edge may reach viewport.width - 48
  assert.deepEqual(clampPanelOffset({ x: 5000, y: 0 }, box, viewport), {
    x: 1000 - 48 - 240,
    y: 0,
  });
});

test("the panel cannot leave past the left edge", () => {
  // right edge keeps 48px inside
  assert.deepEqual(clampPanelOffset({ x: -5000, y: 0 }, box, viewport), {
    x: 48 - (240 + 520),
    y: 0,
  });
});

test("the header cannot go above the top or below the bottom", () => {
  assert.equal(clampPanelOffset({ x: 0, y: -5000 }, box, viewport).y, -100);
  assert.equal(
    clampPanelOffset({ x: 0, y: 5000 }, box, viewport).y,
    800 - 48 - 100,
  );
});

test("a custom keep distance is honoured", () => {
  assert.equal(
    clampPanelOffset({ x: 5000, y: 0 }, box, viewport, 100).x,
    1000 - 100 - 240,
  );
});
