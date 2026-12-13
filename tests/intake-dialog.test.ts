import assert from "node:assert/strict";
import test from "node:test";
import {
  createKnowBlocks,
  intakeDialogState,
  intakeHeading,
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
  // Opening on the note box only redraws: nothing was sent.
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

const host = (notes: Record<string, NoteRecord>) => ({
  notes: () => notes,
  ratings: () => ({}),
  canRead: () => true,
  submit() {},
  retry() {},
  answer() {},
});

test("a read note renders no recap, no 'What you wrote' and no Add more or Cancel", () => {
  const know = createKnowBlocks(host({ "PY:T02": read }), () => {});
  const html = know.html("PY:T02", "dialog");
  assert.doesNotMatch(html, /know-summary/);
  assert.doesNotMatch(html, /You know the basics\./);
  assert.doesNotMatch(html, /What you wrote/);
  assert.doesNotMatch(html, /know-words/);
  assert.doesNotMatch(html, /data-know-act="more"/);
  assert.doesNotMatch(html, /data-know-act="cancel"/);
  assert.doesNotMatch(html, /<textarea/);
});

test("edit() shows the note box and Continue over a read note, without Cancel", () => {
  const know = createKnowBlocks(host({ "PY:T02": read }), () => {});
  assert.equal(know.editing("PY:T02"), false);
  know.edit("PY:T02");
  assert.equal(know.editing("PY:T02"), true);
  const html = know.html("PY:T02", "dialog");
  assert.match(html, /<textarea[^>]*class="know-text"/);
  assert.match(html, /data-know-act="save"[^>]*>Continue</);
  assert.doesNotMatch(html, /data-know-act="cancel"/);
  assert.doesNotMatch(html, /data-know-act="new"/);
});

test("a new topic note requires free text and has no answer-choice shortcut", () => {
  const know = createKnowBlocks(host({}), () => {});
  const html = know.html("PY:T02", "dialog");
  assert.match(html, /<textarea[^>]*class="know-text"/);
  assert.match(html, /data-know-act="save"[^>]*>Continue</);
  assert.doesNotMatch(html, /data-know-act="new"|This is all new to me/);
});

test("a note with a follow-up renders the answer box but not the question text", () => {
  const asking = note({ profile: { ...profile, followUp: "Which part?" } });
  const know = createKnowBlocks(host({ "PY:T02": asking }), () => {});
  const html = know.html("PY:T02", "dialog");
  assert.doesNotMatch(html, /know-question/);
  assert.doesNotMatch(html, /Which part\?/);
  assert.match(html, />Your answer</);
  assert.match(html, /data-know-act="answer"/);
  assert.match(html, /data-know-act="skip"/);
});

test("the heading shows only the open question or the tutor's follow-up", () => {
  const ask = "What do you know about Lists?";
  const asking = note({ profile: { ...profile, followUp: "Which part?" } });
  // No note, or editing a read note: the note box is showing.
  assert.deepEqual(intakeHeading({ note: undefined, editing: false, ask }), {
    title: ask,
  });
  assert.deepEqual(intakeHeading({ note: read, editing: true, ask }), {
    title: ask,
  });
  // A follow-up becomes the only prompt.
  assert.deepEqual(intakeHeading({ note: asking, editing: false, ask }), {
    title: "Which part?",
  });
  // Pending, failed, sent: the heading returns to the original question.
  for (const n of [
    note({ state: "pending" }),
    note({ state: "failed", error: "x" }),
    read,
  ])
    assert.deepEqual(intakeHeading({ note: n, editing: false, ask }), {
      title: ask,
    });
});
