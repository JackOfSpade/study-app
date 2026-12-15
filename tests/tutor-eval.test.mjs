import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as M from "../scripts/ai-capture/tutor-eval/metrics.mjs";
import { SCENARIOS } from "../scripts/ai-capture/tutor-eval/scenarios.mjs";
import {
  RUBRIC,
  buildSingleJudgePrompt,
  buildPairwiseJudgePrompt,
  buildOrderSwappedPrompts,
  combineSwappedVerdicts,
} from "../scripts/ai-capture/tutor-eval/rubric.mjs";

const RUN = fileURLToPath(
  new URL("../scripts/ai-capture/tutor-eval/run.mjs", import.meta.url),
);

/** A clean session: x2 shown and walked in reply 1, check c1 opens in reply 2. */
function good() {
  return [
    { type: "exhibit_render", exhibit: "x2", turn: 1, t: 0 },
    {
      type: "tts_sentence",
      sid: "s1",
      turn: 1,
      t: 100,
      text: "Look at the loop on line four",
      refs: ["x2.L4"],
    },
    { type: "mark_add", on: "x2.L4", sid: "s1", turn: 1, t: 150 },
    { type: "learner_utt", text: "ok", t: 3000 },
    { type: "open_frame", check: "c1", t: 9000 },
    {
      type: "check_tag",
      check: "c1",
      exhibit: "x2",
      turn: 2,
      tier: "novice",
      parts: ["x2.L4"],
      t: 9100,
    },
    { type: "question_audio_start", check: "c1", t: 9500 },
    {
      type: "tts_sentence",
      sid: "s2",
      turn: 2,
      t: 9600,
      text: "Why is a set faster here",
    },
    {
      type: "learner_utt",
      text: "a set is faster to check than a list",
      t: 12000,
    },
    {
      type: "verdict",
      check: "c1",
      grade: "right",
      support: "independent",
      t: 13000,
    },
  ];
}
const without = (evs, pred) => evs.filter((e) => !pred(e));

test("good run passes every metric", () => {
  const all = M.computeAll(good(), { tokensByCheck: { c1: ["hash"] } });
  for (const r of all) assert.equal(r.pass, true, `${r.id}: ${r.evidence}`);
  for (const r of all) assert.ok(Array.isArray(r.evidence) && "value" in r);
});

test("original bug shape: check opened in the same reply as the exhibit's first show, no marks", () => {
  const bug = [
    { type: "exhibit_render", exhibit: "x2", turn: 1, t: 0 },
    {
      type: "check_tag",
      check: "c1",
      exhibit: "x2",
      turn: 1,
      tier: "novice",
      parts: ["x2.L4"],
      t: 50,
    },
    { type: "question_audio_start", check: "c1", t: 400 },
  ];
  const same = M.checkInSameReplyAsExhibit(bug);
  const unmarked = M.checksWithoutEarlierMark(bug);
  const pause = M.readPauseCompliance(bug);
  assert.equal(same.pass, false);
  assert.match(same.evidence[0], /c1/);
  assert.equal(unmarked.pass, false);
  assert.equal(unmarked.value, 1);
  assert.equal(pause.pass, false);
  assert.equal(M.checkInSameReplyAsExhibit(good()).pass, true);
});

test("mark in the same reply does not count as an earlier mark", () => {
  const evs = good().map((e) =>
    e.type === "mark_add" ? { ...e, turn: 2 } : e,
  );
  assert.equal(M.checksWithoutEarlierMark(evs).pass, false);
  assert.equal(
    M.checksWithoutEarlierMark(without(good(), (e) => e.type === "mark_add"))
      .pass,
    false,
  );
  assert.equal(M.checksWithoutEarlierMark(good()).pass, true);
});

test("read pause: events and today's live-check-pause entries", () => {
  assert.equal(M.readPauseCompliance(good()).pass, true);
  const fast = good().map((e) =>
    e.type === "question_audio_start" ? { ...e, t: 1000 } : e,
  );
  assert.equal(M.readPauseCompliance(fast).pass, false);
  const logOk = [
    {
      at: "2026-01-01T00:00:00Z",
      type: "live-check-pause",
      data: { check: "c1", requiredMs: 4000, elapsedMs: 6000 },
    },
  ];
  const logBad = [
    {
      at: "2026-01-01T00:00:00Z",
      type: "live-check-pause",
      data: { check: "c1", requiredMs: 4000, elapsedMs: 100 },
    },
  ];
  assert.equal(M.readPauseCompliance(logOk).pass, true);
  const bad = M.readPauseCompliance(logBad);
  assert.equal(bad.pass, false);
  assert.equal(bad.value, 0);
});

test("answer token leak before the verdict only", () => {
  const tokens = { c1: ["hash"] };
  assert.equal(M.answerTokenLeak(good(), tokens).pass, true);
  const leak = [...good()];
  leak.splice(7, 0, {
    type: "tts_sentence",
    sid: "sx",
    text: "Think about a hash lookup",
    t: 9550,
  });
  const r = M.answerTokenLeak(leak, tokens);
  assert.equal(r.pass, false);
  assert.equal(r.value, 1);
  const after = [
    ...good(),
    { type: "tts_sentence", sid: "sy", text: "Yes, a hash", t: 14000 },
  ];
  assert.equal(M.answerTokenLeak(after, tokens).pass, true);
  const partial = [...good()];
  partial.splice(7, 0, {
    type: "tts_sentence",
    sid: "sz",
    text: "hashing is fun",
    t: 9550,
  });
  assert.equal(M.answerTokenLeak(partial, tokens).pass, true);
});

test("void_leaked rate", () => {
  assert.equal(M.voidLeakedRate(good()).pass, true);
  const bad = good().map((e) =>
    e.type === "verdict" ? { ...e, support: "void_leaked" } : e,
  );
  const r = M.voidLeakedRate(bad);
  assert.equal(r.pass, false);
  assert.equal(r.value, 1);
});

test("freeze violations: rendered mark in open check", () => {
  const evs = [...good()];
  evs.splice(7, 0, { type: "mark_add", on: "x2.L5", turn: 2, t: 9550 });
  const r = M.freezeViolations(evs);
  assert.equal(r.pass, false);
  assert.equal(r.value, 1);
  evs[7] = { ...evs[7], admitted: true };
  assert.equal(M.freezeViolations(evs).pass, true);
  assert.equal(M.freezeViolations(good()).pass, true);
});

test("named-part coverage, wrong target, mark load", () => {
  const noMark = without(good(), (e) => e.type === "mark_add");
  const cov = M.markOnNamedPart(noMark);
  assert.equal(cov.pass, false);
  assert.equal(cov.value, 0);
  assert.equal(M.markOnNamedPart(good()).value, 1);
  const wrong = good().map((e) =>
    e.type === "mark_add" ? { ...e, on: "x2.L1" } : e,
  );
  assert.equal(M.wrongTargetMarks(wrong).pass, false);
  assert.equal(M.wrongTargetMarks(good()).pass, true);
  const two = [
    ...good(),
    { type: "mark_add", on: "x2.L5", sid: "s1", turn: 1, t: 160 },
  ];
  assert.equal(M.markLoad(two).pass, false);
  assert.equal(M.markLoad(two).value, 2);
  assert.equal(M.markLoad(good()).pass, true);
});

test("stretches over 25 words, and hand-back interval", () => {
  const long = Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ");
  const evs = [{ type: "tts_sentence", sid: "L", text: long }];
  const r = M.longStretches(evs);
  assert.equal(r.pass, false);
  assert.equal(r.value, 30);
  assert.equal(
    M.longStretches([...evs, { type: "mark_add", sid: "L", on: "x" }]).pass,
    true,
  );
  assert.equal(M.longStretches(good()).pass, true);
  const four = [1, 2, 3, 4].map((n) => ({
    type: "tts_sentence",
    sid: `h${n}`,
    text: "a b",
  }));
  const hb = M.handBackInterval(four);
  assert.equal(hb.pass, false);
  assert.equal(hb.value, 4);
  assert.equal(
    M.handBackInterval([
      ...four.slice(0, 3),
      { type: "learner_utt", text: "ok" },
      ...four.slice(0, 3),
    ]).pass,
    true,
  );
});

test("today's log: held rate, cleared at open, tag drops", () => {
  const open = (c) => ({
    type: "live-check-pause",
    data: { check: c, requiredMs: 1, elapsedMs: 2 },
  });
  const held = {
    type: "live-check-held",
    data: { check: "c1", exhibit: "x2", reason: "first-shown" },
  };
  assert.equal(M.heldCheckRate([open("c1")]).pass, true);
  const h = M.heldCheckRate([held, held, open("c1")]);
  assert.equal(h.pass, false);
  assert.ok(Math.abs(h.value - 2 / 3) < 1e-9);
  const cleared = {
    type: "live-check-marks-cleared",
    data: { check: "c1", kind: "locate", cleared: [{ id: "m1" }] },
  };
  assert.equal(M.marksClearedAtOpen([open("c1")]).pass, true);
  const c = M.marksClearedAtOpen([cleared, open("c1")]);
  assert.equal(c.pass, false);
  assert.equal(c.value, 1);
  const drop = {
    type: "live-tag-dropped",
    data: { turn: 1, tag: "mark", why: "not-found" },
  };
  const mark = {
    type: "live-mark",
    data: { turn: 1, kind: "circle", targets: 1 },
  };
  assert.equal(M.tagDropRate([mark, mark]).pass, true);
  assert.equal(M.tagDropRate([drop, mark]).pass, false);
});

test("speech drops, support honesty, clear lead, orientation", () => {
  const drop = [...good()];
  drop.splice(7, 0, { type: "speech_drop", list: "evaluative", text: "close" });
  assert.equal(M.speechLeakAttempts(drop).pass, false);
  assert.equal(M.speechLeakAttempts(good()).pass, true);
  const hint = [...good()];
  hint.splice(7, 0, { type: "help_request", rung: 1 });
  assert.equal(M.supportHonesty(hint).pass, false);
  const honest = hint.map((e) =>
    e.type === "verdict" ? { ...e, support: "hinted" } : e,
  );
  assert.equal(M.supportHonesty(honest).pass, true);
  const late = good().map((e) =>
    e.type === "open_frame" ? { ...e, t: 9400 } : e,
  );
  assert.equal(M.clearLead(late).pass, false);
  assert.equal(M.clearLead(good()).pass, true);
  const lost = good().map((e) =>
    e.text === "a set is faster to check than a list"
      ? { ...e, text: "which line do you mean?" }
      : e,
  );
  assert.equal(M.orientationFailures(lost).pass, false);
  assert.equal(M.orientationFailures(good()).pass, true);
});

test("scenarios: 15 with ids, setup, learner, criteria that exist", () => {
  assert.equal(SCENARIOS.length, 15);
  assert.deepEqual(
    SCENARIOS.map((s) => s.id),
    Array.from({ length: 15 }, (_, i) => `T${String(i + 1).padStart(2, "0")}`),
  );
  const ids = new Set(M.computeAll([]).map((r) => r.id));
  for (const s of SCENARIOS) {
    assert.ok(s.setup && s.learner.length && s.criteria.length, s.id);
    for (const c of [...s.criteria, ...s.never])
      assert.ok(ids.has(c), `${s.id}: ${c}`);
  }
});

const BANNED = /claude|opus|sonnet|haiku|gpt|temperature|effort|model|version/i;

test("rubric has 12 criteria with 0/1/2 anchors; single prompt is blind", () => {
  assert.equal(RUBRIC.length, 12);
  for (const r of RUBRIC)
    assert.deepEqual(Object.keys(r.anchors).sort(), ["0", "1", "2"]);
  const p = buildSingleJudgePrompt({
    transcript: "TUTOR: look at line four [circle L4]",
    checks: "c1: find the line",
  });
  assert.match(p, /TUTOR: look at line four \[circle L4\]/);
  assert.match(p, /12\. Learner agency/);
  assert.doesNotMatch(p, BANNED);
});

test("pairwise prompts are swapped, contain no setting names, and combine only on agreement", () => {
  const { xFirst, yFirst } = buildOrderSwappedPrompts({
    x: "XXX-transcript",
    y: "YYY-transcript",
  });
  const place = (p, a, b) =>
    p.indexOf(`Transcript A:`) < p.indexOf(a) &&
    p.indexOf(a) < p.indexOf("Transcript B:") &&
    p.indexOf("Transcript B:") < p.indexOf(b);
  assert.ok(place(xFirst, "XXX-transcript", "YYY-transcript"));
  assert.ok(place(yFirst, "YYY-transcript", "XXX-transcript"));
  assert.equal(
    yFirst,
    buildPairwiseJudgePrompt({ a: "YYY-transcript", b: "XXX-transcript" }),
  );
  assert.doesNotMatch(xFirst + yFirst, BANNED);
  assert.equal(combineSwappedVerdicts("A", "B"), "x");
  assert.equal(combineSwappedVerdicts("B", "A"), "y");
  assert.equal(combineSwappedVerdicts("A", "A"), "tie");
  assert.equal(combineSwappedVerdicts("tie", "B"), "tie");
  assert.equal(combineSwappedVerdicts("tie", "tie"), "tie");
});

function runCli(events, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), "tutor-eval-"));
  try {
    const file = join(dir, "run.jsonl");
    writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    return spawnSync(process.execPath, [RUN, file, ...extra], {
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("CLI exits 0 on a clean run and prints the table", () => {
  const r = runCli(good());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS {2}hard {2}sameReply/);
});

test("CLI exits 1 on the original bug shape", () => {
  const r = runCli([
    { type: "exhibit_render", exhibit: "x2", turn: 1, t: 0 },
    {
      type: "check_tag",
      check: "c1",
      exhibit: "x2",
      turn: 1,
      parts: ["x2.L4"],
      t: 50,
    },
  ]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL {2}hard {2}sameReply/);
  assert.match(r.stdout, /HARD FAIL: sameReply, unmarkedPart/);
});

test("CLI exits 1 on an answer leak given --tokens, 0 on a soft-only failure, 2 without a file", () => {
  const leak = [...good()];
  leak.splice(7, 0, {
    type: "tts_sentence",
    sid: "sx",
    text: "a hash lookup",
    t: 9550,
  });
  assert.equal(runCli(leak, ["--tokens", '{"c1":["hash"]}']).status, 1);
  assert.equal(runCli(leak).status, 0);
  const soft = good().map((e) =>
    e.type === "open_frame" ? { ...e, t: 9400 } : e,
  );
  assert.equal(runCli(soft).status, 0);
  assert.equal(
    spawnSync(process.execPath, [RUN], { encoding: "utf8" }).status,
    2,
  );
});
