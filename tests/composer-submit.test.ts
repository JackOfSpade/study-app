import assert from "node:assert/strict";
import test from "node:test";
import type { Encounter } from "../src/model";
import { submitComposer } from "../src/terminal-panels";

const encounter = (fields: object = {}) =>
  ({
    id: "question-0",
    problem: { title: "Fixture" },
    tutor: [],
    chatDraft: "my answer",
    ...fields,
  }) as unknown as Encounter;

function submit(
  e: Encounter,
  text: string,
  records: boolean,
  hasDrawing = false,
) {
  const logs: [string, any][] = [];
  let sends = 0;
  const sent = submitComposer({
    e,
    text,
    hasDrawing,
    send: () => {
      sends++;
      if (records) e.tutor.push({ kind: "human", text } as any);
    },
    log: (type, data) => logs.push([type, data]),
  });
  return { sent, sends, logs };
}

test("a recorded message leaves the composer and is logged by its length", () => {
  const e = encounter();
  const r = submit(e, "my answer", true);
  assert.equal(r.sent, true);
  assert.equal(e.chatDraft, "");
  assert.deepEqual(r.logs, [["terminal-message", { chars: 9 }]]);
});

test("words typed while the question is still being written are kept", () => {
  const e = encounter({ problem: undefined, chatDraft: undefined });
  const r = submit(e, "an early note", true);
  assert.equal(r.sent, false);
  assert.equal(r.sends, 0);
  assert.equal(e.chatDraft, "an early note");
  assert.deepEqual(r.logs, [
    ["terminal-message-blocked", { reason: "no-question" }],
  ]);
});

test("a send that records nothing (a refused drawing, a picture still rendering) keeps the words and their draft", () => {
  const e = encounter();
  const r = submit(e, "my answer", false, true);
  assert.equal(r.sent, false);
  assert.equal(r.sends, 1);
  assert.equal(e.chatDraft, "my answer");
  assert.equal(e.tutor.length, 0);
  // Never logged as sent.
  assert.deepEqual(r.logs, [
    ["terminal-message-blocked", { reason: "not-recorded" }],
  ]);
});

test("an empty message and a pending tutor reply send nothing", () => {
  const empty = submit(encounter({ chatDraft: "" }), "  ", true);
  assert.equal(empty.sends, 0);
  assert.deepEqual(empty.logs, [
    ["terminal-message-blocked", { reason: "empty" }],
  ]);
  const e = encounter({ tutorRequests: [{ state: "pending" }] });
  const pending = submit(e, "my answer", true);
  assert.equal(pending.sent, false);
  assert.equal(pending.sends, 0);
  assert.equal(e.chatDraft, "my answer");
  assert.deepEqual(pending.logs, [
    ["terminal-message-blocked", { reason: "tutor-pending" }],
  ]);
  // A drawing alone is a message.
  assert.equal(submit(encounter(), "", true, true).sent, true);
});
