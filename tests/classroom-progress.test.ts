import assert from "node:assert/strict";
import test from "node:test";
import {
  FIXING_STEP,
  classProgress,
  followStream,
  formatQuiet,
  heardLine,
  prepSteps,
  stageOf,
  startStream,
} from "../src/classroom-progress";

test("nothing streamed yet is still planning", () => {
  const p = classProgress("");
  assert.deepEqual(p, { slides: [] });
  assert.equal(stageOf(p), "planning");
  const steps = prepSteps("planning", p);
  assert.equal(steps[0].state, "done");
  assert.equal(steps[1].state, "active");
  assert.equal(steps[1].label, "Claude is planning the class");
});

test("a half-written class title is not shown", () => {
  assert.equal(classProgress('{"v":1,"title":"Queues an').title, undefined);
});

test("the class title and the slides begun so far are read from the stream", () => {
  const text =
    '{"v":1,"title":"Queues \\"FIFO\\"","summary":"s","slides":[' +
    '{"id":"intro","title":"Why queues","blocks":[{"kind":"callout","title":"Not a slide"}],"script":"x"},' +
    '{"id":"choice","title":"Pick one","check":{"kind":"choice","options":[{"id":"a","text":"A"}]}},' +
    '{"id":"wor';
  const p = classProgress(text);
  assert.equal(p.title, 'Queues "FIFO"');
  assert.deepEqual(p.slides, ["Why queues", "Pick one"]);
  assert.equal(stageOf(p), "writing");
  const steps = prepSteps("writing", p);
  assert.equal(steps[1].state, "done");
  assert.equal(steps[1].label, 'Planned the class: “Queues "FIFO"”');
  assert.equal(steps[2].label, "Writing slide 2: Pick one");
  assert.equal(steps[2].state, "active");
  const checking = prepSteps("checking", p);
  assert.equal(checking[2].label, "Wrote 2 slides");
  assert.equal(checking[3].state, "active");
});

test("a class with figures gets a drawing step with a live count", () => {
  const p = classProgress('{"title":"T","slides":[{"id":"a","title":"One"');
  // Without figures the steps are the same three as before.
  assert.equal(prepSteps("drawing", p).length, 4);
  assert.equal(prepSteps("drawing", p)[3].state, "active");
  assert.equal(prepSteps("drawing", p, { total: 0, drawn: 0 }).length, 4);

  const writing = prepSteps("writing", p, { total: 3, drawn: 0 });
  assert.equal(writing.length, 5);
  assert.equal(writing[3].label, "Drawing 3 figures");
  assert.equal(writing[3].state, "todo");

  const drawing = prepSteps("drawing", p, { total: 3, drawn: 1 });
  assert.deepEqual(
    drawing.map((s) => s.state),
    ["done", "done", "done", "active", "todo"],
  );
  assert.equal(drawing[2].label, "Wrote 1 slide");
  assert.equal(drawing[3].label, "Drawing 3 figures: 1 of 3 drawn");
  assert.equal(
    prepSteps("drawing", p, { total: 1, drawn: 0 })[3].label,
    "Drawing 1 figure: 0 of 1 drawn",
  );

  const checking = prepSteps("checking", p, { total: 3, drawn: 2 });
  assert.equal(checking[3].state, "done");
  assert.equal(checking[3].label, "Drew 2 of 3 figures");
  assert.equal(checking[4].state, "active");
  assert.equal(checking[4].label, "Checking the class and opening it");
});

const DRAFT =
  '{"v":1,"title":"Queues","slides":[{"id":"a","title":"Why queues","blocks":[]}';

test("a reset after text arrived is a fixing step, not planning again", () => {
  let s = followStream(startStream(), DRAFT);
  assert.equal(s.stage, "writing");
  s = followStream(s, "");
  assert.equal(s.stage, "fixing");
  assert.equal(s.progress.title, "Queues");
  const steps = prepSteps(s.stage, s.progress);
  assert.equal(steps[1].label, "Planned the class: “Queues”");
  assert.equal(steps[2].label, FIXING_STEP);
  assert.equal(steps[2].state, "active");
  assert.equal(steps[1].state, "done");
  assert.equal(steps.at(-1)?.state, "todo");
  // The rewrite starting does not drop the step until a slide is written.
  s = followStream(s, '{"v":1,"title":"Queues');
  assert.equal(s.stage, "fixing");
  s = followStream(s, DRAFT);
  assert.equal(s.stage, "writing");
});

test("a reset before any text stays planning, and the figures step survives", () => {
  const s = followStream(startStream(), "");
  assert.equal(s.stage, "planning");
  const fixing = followStream(followStream(startStream(), DRAFT), "");
  const steps = prepSteps(fixing.stage, fixing.progress, {
    total: 2,
    drawn: 0,
  });
  assert.equal(steps.length, 5);
  assert.equal(steps[2].label, FIXING_STEP);
  assert.equal(steps[3].label, "Drawing 2 figures");
});

test("the liveness line counts quiet time and turns amber after 120 s", () => {
  assert.equal(heardLine(undefined, "writing"), undefined);
  assert.equal(
    heardLine(500, "writing")?.text,
    "Last heard from Claude just now",
  );
  assert.equal(
    heardLine(8000, "writing")?.text,
    "Last heard from Claude 8s ago",
  );
  assert.equal(heardLine(8000, "writing")?.quiet, false);
  assert.equal(heardLine(119_000, "planning")?.quiet, false);
  const quiet = heardLine(125_000, "writing");
  assert.equal(quiet?.text, "Last heard from Claude 2 min ago");
  assert.equal(quiet?.quiet, true);
  assert.match(quiet?.note ?? "", /may still be working/);
  // Drawing and checking are quiet by nature.
  assert.equal(heardLine(300_000, "drawing"), undefined);
  assert.equal(formatQuiet(3_900_000), "1 h 5 min");
});
