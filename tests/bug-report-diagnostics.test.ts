import assert from "node:assert/strict";
import test from "node:test";
import { buildClientReport } from "../src/bug-report";

const snapshot = (logs: string) => ({
  url: "http://127.0.0.1:5173/",
  userAgent: "test",
  viewport: "800×600 at 1x",
  view: "map",
  terminalOpen: false,
  connection: "claude-cli: ok",
  status: {},
  logs,
});

test("damaged stored diagnostics never stop a report being built", () => {
  const damaged = JSON.stringify({
    runs: [
      null,
      "not a run",
      { id: "run-odd", started: 1, entries: "lost", audit: "lost" },
      { id: "run-events", started: 2, audit: { events: { length: 3 } } },
      {
        id: "run-good",
        started: 3,
        entries: [{ at: 7, type: "kept-entry" }],
        audit: { events: [{ type: "kept-event" }] },
      },
    ],
  });
  const report = buildClientReport(snapshot(damaged), true);
  assert.match(report, /Run run-good/);
  assert.match(report, /kept-entry/);
  // Runs written by earlier builds carried an audit block; it is not echoed.
  assert.doesNotMatch(report, /kept-event|Lifecycle events|"audit"/);
  assert.match(report, /Run run-odd/);
  assert.match(report, /Run run-events/);
  assert.match(
    buildClientReport(snapshot(JSON.stringify({ runs: [null, 4] })), true),
    /No runs recorded/,
  );
});

test("the planner's prose leaves a report made without the conversation", () => {
  const plan = {
    at: "2026-12-09T00:00:00.000Z",
    type: "plan-path",
    data: {
      trigger: "note",
      change: "PLAN-CHANGE-TEXT",
      rationale: "PLAN-RATIONALE-TEXT about the learner",
      testFirst: false,
    },
  };
  const entries = [
    plan,
    { at: "2026-12-09T00:00:01.000Z", type: "plan-path-failed", data: "Error" },
    // A damaged entry of the same type passes through untouched.
    { at: "2026-12-09T00:00:02.000Z", type: "plan-path", data: "lost" },
  ];
  const logs = JSON.stringify({
    runs: [{ id: "run-plan", started: "2026-12-09", entries }],
  });
  const full = buildClientReport(snapshot(logs), true);
  // Ticked: every entry is printed exactly as it was recorded.
  for (const entry of entries) assert.ok(full.includes(JSON.stringify(entry)));
  const lean = buildClientReport(snapshot(logs), false);
  assert.doesNotMatch(lean, /PLAN-CHANGE-TEXT|PLAN-RATIONALE-TEXT/);
  assert.ok(
    lean.includes(
      '"data":{"trigger":"note","change":"<16 characters left out>","rationale":"<37 characters left out>","testFirst":false}',
    ),
  );
  assert.ok(lean.includes(JSON.stringify(entries[1])));
  assert.ok(lean.includes(JSON.stringify(entries[2])));
  // Nothing else in the report differs between the two.
  assert.equal(
    lean,
    full.replace(
      JSON.stringify(plan),
      JSON.stringify({
        ...plan,
        data: {
          ...plan.data,
          change: "<16 characters left out>",
          rationale: "<37 characters left out>",
        },
      }),
    ),
  );
});

test("an open class is named in the report; without one nothing changes", () => {
  const logs = JSON.stringify({ runs: [] });
  const plain = buildClientReport(snapshot(logs), true);
  assert.doesNotMatch(plain, /Current class/);
  assert.equal(
    plain,
    "## Browser\n\n- Page: http://127.0.0.1:5173/\n- Browser: test\n- Viewport: 800×600 at 1x\n- View: map\n- Claude connection: claude-cli: ok\n\n## Current question\n\n_No question is selected._\n\n## Browser diagnostics\n\n_No runs recorded._",
  );
  assert.equal(
    buildClientReport({ ...snapshot(logs), classroom: undefined }, true),
    plain,
  );
  const open = {
    ...snapshot(logs),
    view: "classroom",
    classroom: {
      topic: "PY:T05",
      name: "Heaps",
      depth: 2,
      stage: "class",
      slide: 3,
      slideCount: 12,
      phase: "hand",
      muted: true,
      thread: true,
      waiting: false,
      checksAnswered: 1,
      voice: true,
      history: [
        { role: "learner", text: "CLASS-QUESTION-TEXT" },
        { role: "teacher", text: "CLASS-ANSWER-TEXT" },
      ],
    },
  };
  const full = buildClientReport(open, true);
  assert.match(full, /- View: classroom\n/);
  // The existing sections stay as they are, and the class follows them.
  assert.match(
    full,
    /## Current question\n\n_No question is selected\._\n\n## Current class\n\n- Topic: PY:T05 · Heaps\n- Depth: 2\n- Screen: class\n- Slide: 4 of 12\n- Player phase: hand\n- Muted: yes\n- Hand: raised; a question is open\n- Teacher waits for a reply: no\n- Checks answered: 1\n- Voice: yes\n- Class chat: 1 learner, 1 teacher\n\n### Class chat\n/,
  );
  assert.match(full, /CLASS-QUESTION-TEXT/);
  assert.match(full, /CLASS-ANSWER-TEXT/);
  const lean = buildClientReport(open, false);
  assert.doesNotMatch(
    lean,
    /CLASS-QUESTION-TEXT|CLASS-ANSWER-TEXT|### Class chat/,
  );
  assert.match(lean, /- Class chat: 1 learner, 1 teacher\n/);
  assert.match(lean, /- Class chat text: left out at the learner's request\n/);
  // A class that is still being prepared has no player to describe.
  const preparing = buildClientReport(
    { ...open, classroom: { topic: "PY:T05", stage: "preparing" } },
    false,
  );
  assert.match(
    preparing,
    /## Current class\n\n- Topic: PY:T05\n- Screen: preparing\n\n## Browser diagnostics/,
  );
});

test("a live class's section says marks, scratch board, listening and opener", () => {
  const logs = JSON.stringify({ runs: [] });
  const live = {
    topic: "PY:T05",
    name: "Heaps",
    depth: 2,
    live: true,
    stage: "listening",
    replay: false,
    turns: 3,
    marks: 2,
    scratch: true,
    listening: "streamed",
    opener: true,
    voice: true,
    micMuted: false,
    history: [],
  };
  const report = (over: object) =>
    buildClientReport(
      { ...snapshot(logs), classroom: { ...live, ...over } },
      true,
    );
  const on = report({});
  assert.match(on, /\n- Marks on screen: 2\n/);
  assert.match(on, /\n- Scratch board: Up\n/);
  assert.match(on, /\n- Listening: streamed\n/);
  assert.match(on, /\n- Opener: on\n/);
  const off = report({
    marks: 0,
    scratch: false,
    listening: "batch",
    opener: false,
  });
  assert.match(off, /\n- Marks on screen: 0\n/);
  assert.match(off, /\n- Scratch board: Not up\n/);
  assert.match(off, /\n- Listening: batch\n/);
  assert.match(off, /\n- Opener: off\n/);
  assert.match(report({ listening: "off" }), /\n- Listening: off\n/);
  // A report from a build that did not send them has no such rows.
  const bare = report({
    marks: undefined,
    scratch: undefined,
    listening: undefined,
    opener: undefined,
  });
  assert.doesNotMatch(bare, /Marks on screen|Scratch board|Listening|Opener/);
});
