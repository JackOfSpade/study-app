import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { apiCost } from "../scripts/lib/api-transport.mjs";
import {
  correctnessRequest,
  judgeCorrectness,
  judgeMethods,
  methodsRequest,
  parseCorrectness,
  readRows,
  requireKey,
} from "../scripts/ai-capture/judge-classroom.mjs";

const deck = { methods: ["worked-example"], reteach: ["analogy"], slides: [] };
const payload = {
  topic: "heaps",
  methodsTried: ["worked-example"],
  attemptRecord: { stuck: ["sift"] },
};
const rows = [{ caseId: "c1", rep: 1, outcome: "valid", answers: [{ deck }] }];
const cases = { c1: payload };
const text = (t) => ({ type: "text", text: t });

test("methods request: opus, adaptive thinking, high effort, strict schema", () => {
  const req = methodsRequest(payload, deck);
  assert.equal(req.model, "claude-opus-5-5");
  assert.deepEqual(req.thinking, { type: "adaptive" });
  assert.equal(req.output_config.effort, "high");
  const format = req.output_config.format;
  assert.equal(format.type, "json_schema");
  const check = (schema) => {
    if (schema?.type === "object") {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(
        [...schema.required].sort(),
        Object.keys(schema.properties).sort(),
      );
      Object.values(schema.properties).forEach(check);
    }
    if (schema?.type === "array") check(schema.items);
  };
  check(format.schema);
  for (const key of ["mislabelled", "stuckBreaches", "reteachMismatch"])
    assert.ok(format.schema.required.includes(key), key);
  const user = JSON.parse(req.messages[0].content);
  assert.deepEqual(user.methodsTried, ["worked-example"]);
  assert.deepEqual(user.stuck, ["sift"]);
  assert.deepEqual(user.deck, deck);
});

test("correctness request carries the code execution tool", () => {
  const req = correctnessRequest(payload, deck);
  assert.deepEqual(req.tools, [
    { type: "code_execution_20260521", name: "code_execution" },
  ]);
  assert.equal(req.model, "claude-opus-5-5");
  assert.equal(JSON.parse(req.messages[0].content).topic, "heaps");
  const own = [{ role: "user", content: "x" }];
  assert.equal(correctnessRequest(payload, deck, own).messages, own);
});

test("judgeCorrectness resumes pause_turn once and sums cost", async () => {
  const usage1 = { input_tokens: 1000, output_tokens: 500 };
  const usage2 = { input_tokens: 2000, output_tokens: 100 };
  const replies = [
    {
      model: "claude-opus-5-5",
      stop_reason: "pause_turn",
      content: [text("working")],
      usage: usage1,
    },
    {
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      content: [text('notes\n{"errors":[],"checked":"ran it"}')],
      usage: usage2,
    },
  ];
  const calls = [];
  const client = {
    messages: {
      stream(params) {
        calls.push(JSON.parse(JSON.stringify(params.messages)));
        return { finalMessage: async () => replies[calls.length - 1] };
      },
    },
  };
  const { results, costUsd } = await judgeCorrectness(client, rows, cases);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].length, 2);
  assert.equal(calls[1][1].role, "assistant");
  assert.deepEqual(calls[1][1].content, [text("working")]);
  assert.deepEqual(results, [
    { caseId: "c1", rep: 1, errors: [], checked: "ran it" },
  ]);
  const expected =
    apiCost("claude-opus-5-5", usage1) + apiCost("claude-opus-5-5", usage2);
  assert.ok(expected > 0);
  assert.equal(costUsd, expected);
});

test("parseCorrectness reads the last line, or reports unparsed", () => {
  assert.deepEqual(
    parseCorrectness(
      'prose\n{"errors":[{"slide":2,"claim":"a","reality":"b"}],"checked":"ok"}',
    ),
    { errors: [{ slide: 2, claim: "a", reality: "b" }], checked: "ok" },
  );
  const long = `${"x".repeat(600)}END`;
  const bad = parseCorrectness(long);
  assert.equal(bad.errors.length, 1);
  assert.equal(bad.errors[0].slide, -1);
  assert.equal(bad.errors[0].claim, "unparsed");
  assert.equal(bad.errors[0].reality, long.slice(-400));
});

test("judgeMethods parses structured output and prices the reply", async () => {
  const verdict = {
    slides: [{ i: 0, methods: ["analogy"], explainsStuck: true }],
    mislabelled: [{ i: 1, declared: "parsons", actual: "write-it" }],
    stuckBreaches: [],
    reteachMismatch: [],
    undeclared: [],
    verdict: "FAIL",
    note: "one mislabelled slide",
  };
  const usage = { input_tokens: 3000, output_tokens: 700 };
  let seen;
  const client = {
    messages: {
      create: async (params) => {
        seen = params;
        return {
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [
            { type: "thinking", thinking: "..." },
            text(JSON.stringify(verdict)),
          ],
          usage,
        };
      },
    },
  };
  const { results, costUsd } = await judgeMethods(client, rows, cases);
  assert.equal(seen.model, "claude-opus-5-5");
  assert.deepEqual(results, [
    {
      caseId: "c1",
      rep: 1,
      declared: ["worked-example"],
      reteach: ["analogy"],
      tried: ["worked-example"],
      ...verdict,
    },
  ]);
  assert.equal(costUsd, apiCost("claude-opus-5-5", usage));
});

test("requireKey throws without STUDY_LADDER_API_KEY and returns it when set", () => {
  assert.throws(() => requireKey({}), /STUDY_LADDER_API_KEY/);
  assert.throws(
    () => requireKey({ ANTHROPIC_API_KEY: "other" }),
    /STUDY_LADDER_API_KEY/,
  );
  assert.equal(requireKey({ STUDY_LADDER_API_KEY: "sk-test" }), "sk-test");
});

test("readRows fails a malformed line with its number", () => {
  const dir = mkdtempSync(join(tmpdir(), "judge-classroom-"));
  try {
    const good = JSON.stringify({ caseId: "a", outcome: "valid" });
    const skipped = JSON.stringify({ caseId: "b", outcome: "invalid" });
    const file = join(dir, "results.jsonl");
    writeFileSync(file, `${good}\n${skipped}\n`);
    assert.deepEqual(readRows(file), [{ caseId: "a", outcome: "valid" }]);
    writeFileSync(file, `${good}\n{oops\n${good}\n`);
    assert.throws(() => readRows(file), /line 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
