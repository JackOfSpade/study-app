import assert from "node:assert/strict";
import test from "node:test";
import {
  createKnowBlocks,
  intakeDialogState,
} from "../src/classroom-intake-view";
import type { NoteRecord, TopicProfile } from "../src/classroom-types";

const profile: TopicProfile = {
  summary: "You know the basics.",
  level: 1,
  knows: [],
  gaps: [],
  misconceptions: [],
  focus: "Start with the details.",
};
const note = (fields: Partial<NoteRecord>): NoteRecord => ({
  key: "PY:T02",
  topic: { track: "PY", id: "T02", name: "Lists" } as NoteRecord["topic"],
  conversation: [{ role: "learner", text: "Some of it.", at: "2026-12-09" }],
  state: "ready",
  ...fields,
});
const read = note({ profile });
const state = (o: Partial<Parameters<typeof intakeDialogState>[0]>) =>
  intakeDialogState({
    note: read,
    canRead: true,
    continues: true,
    submitted: false,
    ...o,
  });

test("Start next's dialog closes once its note is read and offers no Close meanwhile", () => {
  assert.deepEqual(state({ note: undefined }), {
    close: false,
    closable: false,
  });
  assert.deepEqual(state({ note: note({ state: "pending" }) }), {
    close: false,
    closable: false,
  });
  const asking = note({ profile: { ...profile, followUp: "Which part?" } });
  assert.deepEqual(state({ note: asking }), { close: false, closable: false });
  assert.deepEqual(state({}), { close: true, closable: false });
  // Without the reading capability a saved note is enough.
  assert.equal(state({ note: note({}), canRead: false }).close, true);
});

test("a reading that failed keeps the dialog open but lets the learner leave", () => {
  const failed = note({ state: "failed", error: "Claude usage limit reached" });
  assert.deepEqual(state({ note: failed }), { close: false, closable: true });
  // A retry that is reading again is not skippable.
  assert.equal(state({ note: note({ state: "pending" }) }).closable, false);
});

test("the update dialog opens on a read note and closes only after the learner sent something", () => {
  // "Add more" and "Cancel" only redraw: nothing was sent.
  assert.deepEqual(state({ continues: false }), {
    close: false,
    closable: true,
  });
  assert.deepEqual(state({ continues: false, submitted: true }), {
    close: true,
    closable: true,
  });
  assert.equal(
    state({
      continues: false,
      submitted: true,
      note: note({ profile, state: "pending" }),
    }).close,
    false,
  );
});

test("a failed reading says why, escaped", () => {
  const notes: Record<string, NoteRecord> = {
    "PY:T02": note({
      state: "failed",
      error: "Claude usage limit reached <img src=x>",
    }),
  };
  const know = createKnowBlocks(
    {
      notes: () => notes,
      ratings: () => ({}),
      canRead: () => true,
      submit() {},
      retry() {},
      answer() {},
    },
    () => {},
  );
  const html = know.html("PY:T02", "dialog");
  assert.match(
    html,
    /be read yet\. Claude usage limit reached &lt;img src=x&gt;</,
  );
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /data-know-act="retry"/);
  // With no recorded reason the sentence stands alone.
  notes["PY:T02"] = note({ state: "failed" });
  assert.match(know.html("PY:T02", "dialog"), /be read yet\.</);
});
