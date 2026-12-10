import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  cheapestFirst,
  latestRows,
  median,
  parseArgs,
  parseList,
  parseSetting,
  percentile,
  readCases,
  readLadderRows,
  readRejectedRows,
  runLadder,
  summarizeLadder,
  unsafeOutReason,
} from "../scripts/ai-ladder.mjs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  createClaudeGateway,
  taskProfile,
} from "../scripts/claude-gateway.mjs";

const store = () => mkdtempSync(join(tmpdir(), "ai-ladder-"));
const cases = [
  { id: "a", operation: "review-environment", payload: {} },
  { id: "b", operation: "assess", payload: {} },
];

/** A gateway double: no CLI, real rows through the arm's usage sink. */
function scriptedFactory({ fail = () => null } = {}) {
  const arms = [];
  const factory = (options) => {
    const arm = { options, runs: [] };
    arms.push(arm);
    return {
      run: async (operation, payload) => {
        arm.runs.push({ operation, payload });
        const profile = options.profileFor(operation, payload);
        const base = {
          operation,
          attempt: 0,
          outcome: "accepted",
          costUsd: profile.model === "haiku" ? 0.25 : 0.5,
          durationMs: 100,
          firstTextMs: 40,
          model: `claude-${profile.model}-5-5`,
          alias: profile.model,
          effort: profile.effort,
        };
        const scripted = fail(operation, payload, profile);
        if (scripted === "invalid") {
          options.usageLog({ ...base, outcome: "rejected" });
          options.onRejected?.({
            operation,
            attempt: 0,
            problem: "first reason",
            text: "{bad",
          });
          options.usageLog({ ...base, attempt: 1, outcome: "rejected" });
          options.onRejected?.({
            operation,
            attempt: 1,
            problem: "second reason",
            text: "{worse",
          });
          const error = Error("bad answer");
          error.code = "CLAUDE_INVALID_ANSWER";
          throw error;
        }
        if (scripted === "usage-limit") {
          options.usageLog({ ...base, costUsd: null, outcome: "usage-limit" });
          const error = Error("limit reached");
          error.code = "CLAUDE_USAGE_LIMIT";
          throw error;
        }
        if (scripted === "not-signed-in") {
          const error = Error("not signed in");
          error.code = "CLAUDE_NOT_SIGNED_IN";
          throw error;
        }
        options.usageLog(base);
        return { ok: true, model: profile.model, effort: profile.effort };
      },
    };
  };
  return { factory, arms };
}

test("settings production cannot run are refused before any arm starts", async () => {
  const out = join(store(), "run");
  let called = 0;
  const gatewayFactory = () => {
    called++;
    throw Error("no arm should start");
  };
  await assert.rejects(
    runLadder({
      cases,
      settings: ["opus:max"],
      out,
      ephemeral: true,
      gatewayFactory,
    }),
    /effort must be low, medium, high or xhigh \(got "max"\)/,
  );
  await assert.rejects(
    runLadder({
      cases,
      settings: ["fable:high"],
      out,
      ephemeral: true,
      gatewayFactory,
    }),
    /model must be haiku, sonnet or opus \(got "fable"\)/,
  );
  assert.equal(called, 0);
  assert.deepEqual(parseSetting("sonnet:xhigh"), {
    model: "sonnet",
    effort: "xhigh",
    setting: "sonnet:xhigh",
  });
});

test("each case and setting gets a fresh gateway and one measured row", async () => {
  const { factory, arms } = scriptedFactory({
    fail: (operation) => (operation === "assess" ? "invalid" : null),
  });
  const out = join(store(), "run");
  const result = await runLadder({
    cases,
    settings: ["haiku:low", "sonnet:high"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-1",
    gatewayFactory: factory,
  });
  assert.equal(arms.length, 4);
  const override = arms[0].options.profileFor("review-environment", {});
  assert.equal(override.model, "haiku");
  assert.equal(override.effort, "low");
  assert.equal(
    override.timeoutMs,
    taskProfile("review-environment", {}).timeoutMs,
  );
  assert.equal(result.rows.length, 4);
  const rows = readLadderRows(out);
  assert.equal(rows.length, 4);
  const pick = (caseId, setting) =>
    rows.find((row) => row.caseId === caseId && row.setting === setting);
  const a = pick("a", "haiku:low");
  assert.equal(a.v, 1);
  assert.equal(a.runId, "run-1");
  assert.equal(a.operation, "review-environment");
  assert.equal(a.rep, 0);
  assert.equal(a.outcome, "valid");
  assert.deepEqual(a.answers, [{ ok: true, model: "haiku", effort: "low" }]);
  assert.equal(a.attempts, 1);
  assert.equal(a.corrections, 0);
  assert.equal(a.costUsd, 0.25);
  assert.equal(a.durationMs, 100);
  assert.equal(a.firstTextMs, 40);
  assert.deepEqual(a.model, ["claude-haiku-5-5"]);
  const b = pick("b", "sonnet:high");
  assert.equal(b.outcome, "invalid");
  assert.deepEqual(b.answers, []);
  assert.equal(b.attempts, 2);
  assert.equal(b.corrections, 1);
  assert.equal(b.costUsd, 0.5 + 0.5);
  assert.equal(b.durationMs, 200);
  assert.deepEqual(b.model, ["claude-sonnet-5-5"]);
  assert.deepEqual(b.correctionReasons, ["first reason", "second reason"]);
  assert.equal(a.correctionReasons, undefined);
});

test("the production setting runs the app's own profile", async () => {
  assert.deepEqual(parseSetting("production"), {
    production: true,
    setting: "production",
  });
  const { factory, arms } = scriptedFactory({ fail: () => null });
  await runLadder({
    cases,
    settings: ["production"],
    out: join(store(), "run"),
    ephemeral: true,
    parallel: 1,
    gatewayFactory: factory,
  });
  const profileFor = arms[0].options.profileFor;
  assert.deepEqual(
    profileFor("classroom-turn", { kind: "check" }),
    taskProfile("classroom-turn"),
  );
  assert.deepEqual(profileFor("lesson", {}), taskProfile("lesson"));
});

test("with rawDir each rejected reply is kept, named by its arm", async () => {
  const { factory } = scriptedFactory({
    fail: (operation) => (operation === "assess" ? "invalid" : null),
  });
  const root = store();
  const rawDir = join(root, "raw");
  await runLadder({
    cases,
    settings: ["sonnet:high"],
    out: join(root, "run"),
    ephemeral: true,
    rawDir,
    gatewayFactory: factory,
  });
  assert.deepEqual(readdirSync(rawDir).sort(), [
    "b-sonnet_high-r0-a0-rejected.txt",
    "b-sonnet_high-r0-a1-rejected.txt",
  ]);
});

test("every rejected reply is kept in rejected.jsonl with its reason", async () => {
  const { factory } = scriptedFactory({
    fail: (operation) => (operation === "assess" ? "invalid" : null),
  });
  const out = join(store(), "run");
  await runLadder({
    cases: [
      cases[0],
      { id: "b", operation: "assess", payload: { kind: "check" } },
    ],
    settings: ["sonnet:high"],
    out,
    ephemeral: true,
    runId: "run-r",
    now: () => Date.parse("2026-01-01T00:00:00.000Z"),
    gatewayFactory: factory,
  });
  const common = {
    v: 1,
    at: "2026-01-01T00:00:00.000Z",
    runId: "run-r",
    caseId: "b",
    operation: "assess",
    setting: "sonnet:high",
    kind: "check",
    rep: 0,
  };
  assert.deepEqual(readRejectedRows(out), [
    { ...common, attempt: 0, reason: "first reason", text: "{bad" },
    { ...common, attempt: 1, reason: "second reason", text: "{worse" },
  ]);
  // Owner-only, like results.jsonl; no payload is copied in.
  assert.equal(statSync(join(out, "rejected.jsonl")).mode & 0o777, 0o600);
  assert.equal(readRejectedRows(join(store(), "none")).length, 0);
});

test("p50 is a true median and p95 stays nearest-rank", () => {
  assert.equal(median([3691, 3388, 3539.5 * 2 - 3691, 4000]), 3539.5);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([null, 7, Number.NaN, "x"]), 7);
  assert.equal(median([]), null);
  const twenty = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.equal(percentile(twenty, 95), 19);
  assert.equal(percentile([100, 300], 95), 300);
  assert.equal(percentile([], 95), null);
});

test("a second run resumes by skipping every finished row", async () => {
  const out = join(store(), "run");
  const settings = ["haiku:low", "sonnet:high"];
  const first = await runLadder({
    cases,
    settings,
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-1",
    gatewayFactory: scriptedFactory().factory,
  });
  assert.equal(first.rows.length, 4);
  let calls = 0;
  const base = scriptedFactory().factory;
  const second = await runLadder({
    cases,
    settings,
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-2",
    gatewayFactory: (options) => {
      calls++;
      return base(options);
    },
  });
  assert.equal(second.rows.length, 0);
  assert.equal(calls, 0);
  assert.equal(readLadderRows(out).length, 4);
});

test("a usage limit stops the whole run after writing its row", async () => {
  const { factory, arms } = scriptedFactory({
    fail: (_operation, payload) => (payload.limit ? "usage-limit" : null),
  });
  const out = join(store(), "run");
  const messages = [];
  const result = await runLadder({
    cases: [
      {
        id: "limit",
        operation: "review-environment",
        payload: { limit: true },
      },
      { id: "later", operation: "review-environment", payload: {} },
    ],
    settings: ["haiku:low"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-u",
    gatewayFactory: factory,
    log: (message) => messages.push(message),
  });
  const rows = readLadderRows(out);
  assert.equal(rows.length, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(rows[0].caseId, "limit");
  assert.equal(rows[0].outcome, "usage-limit");
  assert.equal(rows[0].costUsd, null);
  assert.equal(arms.length, 1);
  assert.equal(messages.length, 1);
  assert.match(
    messages[0],
    /^Usage limit reached on limit \(haiku:low\); stopping\./,
  );
});

test("a usage-limit arm is retried on resume and only its newer row counts", async () => {
  const out = join(store(), "run");
  const limited = scriptedFactory({
    fail: (_operation, payload) => (payload.limit ? "usage-limit" : null),
  });
  const limitCases = [
    { id: "limit", operation: "review-environment", payload: { limit: true } },
    { id: "later", operation: "review-environment", payload: {} },
  ];
  await runLadder({
    cases: limitCases,
    settings: ["haiku:low"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-1",
    gatewayFactory: limited.factory,
    log: () => {},
  });
  assert.deepEqual(
    readLadderRows(out).map((row) => [row.caseId, row.outcome]),
    [["limit", "usage-limit"]],
  );
  assert.deepEqual(summarizeLadder(readLadderRows(out)), []);
  const healthy = scriptedFactory();
  const second = await runLadder({
    cases: limitCases,
    settings: ["haiku:low"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-2",
    gatewayFactory: healthy.factory,
  });
  assert.deepEqual(
    second.rows.map((row) => [row.caseId, row.outcome]),
    [
      ["limit", "valid"],
      ["later", "valid"],
    ],
  );
  const rows = readLadderRows(out);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    latestRows(rows).map((row) => [row.caseId, row.runId]),
    [
      ["limit", "run-2"],
      ["later", "run-2"],
    ],
  );
  const [summary] = summarizeLadder(rows);
  assert.equal(summary.n, 2);
  assert.equal(summary.validRate, 1);
});

test("a signed-out CLI stops the run instead of failing every arm", async () => {
  const { factory, arms } = scriptedFactory({ fail: () => "not-signed-in" });
  const out = join(store(), "run");
  const messages = [];
  await runLadder({
    cases,
    settings: ["haiku:low", "sonnet:high"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-s",
    gatewayFactory: factory,
    log: (message) => messages.push(message),
  });
  assert.equal(arms.length, 1);
  assert.deepEqual(
    readLadderRows(out).map((row) => row.outcome),
    ["not-signed-in"],
  );
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^The Claude CLI is not signed in on a /);
});

test("flags keep every '=' after the first, and lists are trimmed", () => {
  assert.deepEqual(parseArgs(["--out=/runs/a=b", "--json", "--name", "x"]), {
    _: [],
    out: "/runs/a=b",
    json: true,
    name: "x",
  });
  assert.deepEqual(parseList("tutor, assess,,"), ["tutor", "assess"]);
  assert.deepEqual(parseList([" generate ", ""]), ["generate"]);
  assert.deepEqual(parseList(undefined), []);
});

test("a temporary output directory is refused unless the run is ephemeral", async () => {
  const target = join(tmpdir(), `ai-ladder-refuse-${process.pid}`);
  assert.match(unsafeOutReason(target), /temporary directory/);
  assert.match(unsafeOutReason("/var/data/scratchpad/run"), /scratchpad/);
  assert.equal(
    unsafeOutReason(
      "/Users/example/Library/Application Support/study-app/ai-test-runs/compare",
    ),
    null,
  );
  await assert.rejects(
    runLadder({ cases: [], settings: ["haiku:low"], out: target }),
    /Refusing output directory/,
  );
  const allowed = await runLadder({
    cases: [],
    settings: ["haiku:low"],
    out: target,
    ephemeral: true,
    gatewayFactory: () => {
      throw Error("no arm should start");
    },
  });
  assert.equal(allowed.rows.length, 0);
  assert.equal(readLadderRows(target).length, 0);
});

test("the summary reports exact reliability, cost and speed figures", () => {
  const rows = [
    {
      caseId: "a",
      operation: "tutor",
      setting: "haiku:low",
      rep: 0,
      outcome: "valid",
      corrections: 0,
      costUsd: 0.2,
      durationMs: 100,
      firstTextMs: 10,
    },
    {
      caseId: "b",
      operation: "tutor",
      setting: "haiku:low",
      rep: 0,
      outcome: "invalid",
      corrections: 1,
      costUsd: 0.6,
      durationMs: 300,
      firstTextMs: 30,
    },
    {
      caseId: "a",
      operation: "tutor",
      setting: "opus:xhigh",
      rep: 0,
      outcome: "valid",
      corrections: 0,
      costUsd: 2,
      durationMs: 500,
      firstTextMs: null,
    },
  ];
  const summary = summarizeLadder(rows);
  assert.equal(summary.length, 2);
  assert.deepEqual(summary[0], {
    operation: "tutor",
    setting: "haiku:low",
    n: 2,
    validRate: 0.5,
    firstTryRate: 0.5,
    meanCostUsd: (0.2 + 0.6) / 2,
    // Two rows: p50 is the mean of both, p95 the nearest-rank upper one.
    p50DurationMs: 200,
    p95DurationMs: 300,
    p50FirstTextMs: 20,
    p95FirstTextMs: 30,
  });
  assert.deepEqual(summary[1], {
    operation: "tutor",
    setting: "opus:xhigh",
    n: 1,
    validRate: 1,
    firstTryRate: 1,
    meanCostUsd: 2,
    p50DurationMs: 500,
    p95DurationMs: 500,
    p50FirstTextMs: null,
    p95FirstTextMs: null,
  });
  assert.deepEqual(cheapestFirst(summary), [
    { operation: "tutor", settings: ["haiku:low", "opus:xhigh"] },
  ]);
});

test("a replay-sample directory becomes one case per sample", () => {
  const directory = store();
  const complete = join(directory, "review-environment");
  mkdirSync(complete, { recursive: true });
  writeFileSync(
    join(complete, "2025-01-01T00-00-00.000Z-aaaa1111.json"),
    JSON.stringify({
      v: 1,
      at: "2025-01-01T00:00:00.000Z",
      operation: "review-environment",
      payload: { note: "one" },
    }),
  );
  assert.deepEqual(readCases(directory), [
    {
      id: "2025-01-01T00-00-00.000Z-aaaa1111",
      operation: "review-environment",
      payload: { note: "one" },
    },
  ]);
});

test("arms run in parallel only up to the requested limit", async () => {
  let active = 0,
    peak = 0;
  const factory = (options) => ({
    run: async (operation, payload) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const profile = options.profileFor(operation, payload);
      options.usageLog({
        attempt: 0,
        model: `claude-${profile.model}-5-5`,
        costUsd: 0.1,
        durationMs: 5,
        firstTextMs: 1,
      });
      active--;
      return { ok: true };
    },
  });
  const out = join(store(), "run");
  await runLadder({
    cases,
    settings: ["haiku:low", "sonnet:high"],
    out,
    ephemeral: true,
    parallel: 2,
    runId: "run-p",
    gatewayFactory: factory,
  });
  assert.equal(peak, 2);
  assert.equal(readLadderRows(out).length, 4);
});

test("only narrows the ladder to the named operations", async () => {
  const { factory } = scriptedFactory();
  const out = join(store(), "run");
  await runLadder({
    cases,
    settings: ["haiku:low"],
    out,
    ephemeral: true,
    only: "assess",
    runId: "run-o",
    gatewayFactory: factory,
  });
  const rows = readLadderRows(out);
  assert.deepEqual(
    rows.map((row) => [row.caseId, row.operation]),
    [["b", "assess"]],
  );
});

test("a setting may name a second stage, and a plain setting has none", async () => {
  const { parseSetting } = await import("../scripts/ai-ladder.mjs");
  assert.deepEqual(parseSetting("opus:high+sonnet:medium"), {
    model: "opus",
    effort: "high",
    review: { model: "sonnet", effort: "medium" },
    setting: "opus:high+sonnet:medium",
  });
  assert.equal(parseSetting("opus:high").review, undefined);
  assert.throws(() => parseSetting("opus:high+sonnet:max"), /effort/);
  assert.throws(() => parseSetting("opus:high+a:b+c:d"), /at most one/);
});

/** A CLI double that streams its reply in two text deltas, 30 ms apart on
 * the injected clock, when the call asks for partial messages. */
function streamingSpawn(clock, calls) {
  return (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => child.emit("close", null);
    calls.push(args);
    const reply = '{"text":"hello there"}';
    const delta = (text) =>
      `${JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } })}\n`;
    setImmediate(() => {
      const model = args[args.indexOf("--model") + 1];
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: `claude-${model}-5-5` })}\n`,
      );
      if (args.includes("--include-partial-messages")) {
        clock.t += 30;
        child.stdout.write(delta(reply.slice(0, 15)));
        clock.t += 30;
        child.stdout.write(delta(reply.slice(15)));
      }
      clock.t += 40;
      child.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: reply })}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
}

test("--stream makes each arm stream and record when its first words appeared", async () => {
  assert.equal(parseArgs(["run", "--stream", "--name", "x"]).stream, true);
  const bin = mkdtempSync(join(tmpdir(), "ladder-claude-"));
  writeFileSync(join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  const runWith = async (stream) => {
    const clock = { t: 1_000 };
    const calls = [];
    const out = join(store(), "run");
    await runLadder({
      cases: [
        { id: "t", operation: "classroom-turn", payload: { kind: "check" } },
      ],
      settings: ["opus:low"],
      out,
      ephemeral: true,
      runId: "run-s",
      stream,
      gatewayFactory: (options) =>
        createClaudeGateway({
          ...options,
          env: { PATH: bin },
          cwd: bin,
          spawn: streamingSpawn(clock, calls),
          validate: () => {},
          now: () => clock.t,
        }),
    });
    return { rows: readLadderRows(out), calls };
  };
  const streamed = await runWith(true);
  assert.ok(streamed.calls[0].includes("--include-partial-messages"));
  // The ladder's explicit setting beats the check kind's medium effort.
  assert.equal(
    streamed.calls[0][streamed.calls[0].indexOf("--effort") + 1],
    "low",
  );
  assert.equal(streamed.rows[0].outcome, "valid");
  assert.equal(streamed.rows[0].stream, true);
  assert.equal(streamed.rows[0].firstTextMs, 30);
  const plain = await runWith(false);
  assert.ok(!plain.calls[0].includes("--include-partial-messages"));
  assert.equal(plain.rows[0].firstTextMs, null);
  assert.equal(plain.rows[0].stream, undefined);
});

test("cases carry the current payload policy, never a stale copy", async () => {
  const { CLASSROOM_TURN_POLICY } =
    await import("../scripts/lib/classroom-policy.mjs");
  const dir = store();
  const file = join(dir, "cases.json");
  writeFileSync(
    file,
    JSON.stringify([
      {
        id: "turn",
        operation: "classroom-turn",
        payload: { kind: "check", classroomPolicy: "an old policy" },
      },
      { id: "bare", operation: "classroom-turn", payload: { kind: "check" } },
      {
        id: "other",
        operation: "review-environment",
        payload: { classroomPolicy: "kept" },
      },
    ]),
  );
  const [turn, bare, other] = readCases(file);
  assert.equal(turn.payload.classroomPolicy, CLASSROOM_TURN_POLICY);
  assert.equal(turn.payload.kind, "check");
  assert.equal("classroomPolicy" in bare.payload, false);
  assert.equal(other.payload.classroomPolicy, "kept");
});

test("a resumed run ignores a null line in results.jsonl", async () => {
  const out = join(store(), "run");
  mkdirSync(out, { recursive: true, mode: 0o700 });
  writeFileSync(join(out, "results.jsonl"), "null\n");
  const result = await runLadder({
    cases: [cases[0]],
    settings: ["haiku:low"],
    out,
    ephemeral: true,
    parallel: 1,
    runId: "run-null",
    gatewayFactory: scriptedFactory().factory,
  });
  assert.equal(result.rows.length, 1);
});

test("a plan figure case keeps the plan's added paragraph when the current drawing rules replace the stored ones", async () => {
  const { withCurrentPolicies, CURRENT_PAYLOAD_POLICIES, PLAN_NOTE_START } =
    await import("../scripts/ai-ladder.mjs");
  const rules = CURRENT_PAYLOAD_POLICIES["classroom-figure"].figurePolicy;
  const note = `${PLAN_NOTE_START} that a tutor teaches. Give every labelled part an id.`;
  const plan = withCurrentPolicies("classroom-figure", {
    figurePolicy: `Old drawing rules. ${note}`,
  });
  assert.equal(plan.figurePolicy, `${rules} ${note}`);
  const deck = withCurrentPolicies("classroom-figure", {
    figurePolicy: "Old drawing rules.",
  });
  assert.equal(deck.figurePolicy, rules);
});

test("a classroom-picture case gets the current pick policy, as the picture route sends it", async () => {
  const { withCurrentPolicies } = await import("../scripts/ai-ladder.mjs");
  const { CLASSROOM_PICTURE_POLICY } =
    await import("../scripts/lib/classroom-policy.mjs");
  const fresh = withCurrentPolicies("classroom-picture", {
    requestId: "p1",
    picturePolicy: "Old pick rules: return {requestId, choice, description}.",
    candidates: [],
  });
  assert.equal(fresh.picturePolicy, CLASSROOM_PICTURE_POLICY);
  assert.equal(fresh.requestId, "p1");
  assert.equal(
    "picturePolicy" in withCurrentPolicies("classroom-picture", { a: 1 }),
    false,
  );
});
