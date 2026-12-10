import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { LOCKDOWN_ARGS } from "../scripts/claude-gateway.mjs";
import {
  TRANSCRIPT_HEADING,
  WARM_SYSTEM,
  createWarmSession,
  restartMessage,
} from "../scripts/lib/warm-session.mjs";

const cwd = mkdtempSync(join(tmpdir(), "warm-session-test-"));
const INSTRUCTIONS =
  "Teach binary search. Reply READY when you have read this.";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const caught = (promise) =>
  promise.then(
    () => assert.fail("expected a rejection"),
    (error) => error,
  );

/** A stand-in CLI: the test reads what was written to stdin and scripts the
 * stream-json lines that come back on stdout. */
function fakeCli() {
  const children = [];
  const spawn = (binary, args, options) => {
    const child = new EventEmitter();
    child.binary = binary;
    child.args = args;
    child.options = options;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.signals = [];
    /** The user messages written to stdin, and the control requests. */
    child.sent = [];
    child.controls = [];
    let pending = "";
    child.stdin.on("data", (chunk) => {
      pending += chunk;
      let at;
      while ((at = pending.indexOf("\n")) >= 0) {
        const message = JSON.parse(pending.slice(0, at));
        (message.type === "control_request" ? child.controls : child.sent).push(
          message,
        );
        pending = pending.slice(at + 1);
      }
    });
    child.kill = (name) => {
      child.signals.push(name);
      if (child.exited) return;
      child.exited = true;
      child.emit("close", null);
    };
    child.write = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
    const model = args[args.indexOf("--model") + 1];
    child.init = (id = `claude-${model}-5-5`) =>
      child.write({
        type: "system",
        subtype: "init",
        model: id,
        session_id: "s1",
      });
    child.delta = (text) =>
      child.write({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text },
        },
      });
    child.result = (result, extra = {}) =>
      child.write({
        type: "result",
        subtype: "success",
        is_error: false,
        result,
        ...extra,
      });
    /** The CLI's answer to the newest interrupt; `stillQueued` lists turns
     * it had not started when the interrupt arrived. */
    child.ack = (stillQueued = []) =>
      child.write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: child.controls.at(-1).request_id,
          response: { still_queued: stillQueued },
        },
      });
    /** How the real CLI (2.1.337) ends a turn it was asked to stop. */
    child.stopped = (extra = {}) =>
      child.write({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_streaming",
        user_message_uuid: child.sent.at(-1).uuid,
        usage: { input_tokens: 0, output_tokens: 0 },
        ...extra,
      });
    /** The end of the reply's message, which comes before the result line. */
    child.messageEnd = (stopReason = "end_turn") => {
      child.write({
        type: "stream_event",
        event: { type: "message_delta", delta: { stop_reason: stopReason } },
      });
      child.write({ type: "stream_event", event: { type: "message_stop" } });
    };
    child.crash = (code = 1) => {
      child.exited = true;
      child.emit("close", code);
    };
    children.push(child);
    return child;
  };
  return { spawn, children };
}

function session(extra = {}) {
  const cli = fakeCli();
  const logs = [];
  const warm = createWarmSession({
    command: "/fake/claude",
    model: "opus",
    effort: "medium",
    instructions: INSTRUCTIONS,
    env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-never", HOME: "/h" },
    spawn: cli.spawn,
    onLog: (entry) => logs.push(entry),
    cwd,
    ...extra,
  });
  return { warm, logs, ...cli };
}

/** A session that has answered READY. */
async function ready(extra) {
  const made = session(extra);
  const starting = made.warm.start();
  await tick();
  const child = made.children[0];
  child.init();
  child.result("READY", { total_cost_usd: 0.01 });
  await starting;
  return { ...made, child };
}

test("start spawns a locked-down CLI, sends the instructions and resolves on READY", async () => {
  let clock = 1000;
  const { warm, children, logs } = session({ now: () => clock });
  assert.equal(warm.state(), "new");
  const starting = warm.start();
  assert.equal(warm.state(), "starting");
  await tick();
  const [child] = children;
  assert.equal(child.binary, "/fake/claude");
  for (const flag of [
    "-p",
    "--no-session-persistence",
    "--include-partial-messages",
    "--verbose",
    ...LOCKDOWN_ARGS,
  ])
    assert.ok(child.args.includes(flag), `missing ${flag}`);
  const after = (flag) => child.args[child.args.indexOf(flag) + 1];
  assert.equal(after("--tools"), "");
  assert.equal(after("--setting-sources"), "");
  assert.equal(after("--model"), "opus");
  assert.equal(after("--effort"), "medium");
  assert.equal(after("--system-prompt"), WARM_SYSTEM);
  assert.equal(after("--input-format"), "stream-json");
  assert.equal(after("--output-format"), "stream-json");
  // An API key in the environment would bill it instead of the login.
  assert.equal(child.options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(child.options.env.HOME, "/h");
  assert.equal(child.options.cwd, cwd);

  assert.equal(child.sent.length, 1);
  assert.equal(child.sent[0].type, "user");
  assert.deepEqual(child.sent[0].message, {
    role: "user",
    content: INSTRUCTIONS,
  });
  child.init();
  clock += 2500;
  child.result("READY\n");
  assert.deepEqual(await starting, { ms: 2500 });
  assert.equal(warm.state(), "ready");
  assert.ok(!child.stdin.writableEnded, "stdin stays open between turns");
  // Logs carry counts and codes, never the instructions.
  assert.ok(!JSON.stringify(logs).includes("binary search"));
  await assert.rejects(warm.start(), { code: "WARM_BAD_STATE" });
  warm.close();
});

test("a first reply that is not exactly READY fails the session and kills the process", async () => {
  for (const reply of ["Sure! READY", "READY.", "ready", ""]) {
    const { warm, children } = session();
    const starting = warm.start();
    await tick();
    children[0].init();
    children[0].result(reply);
    const error = await caught(starting);
    assert.equal(error.code, "WARM_NOT_READY", JSON.stringify(reply));
    assert.equal(warm.state(), "failed");
    assert.deepEqual(children[0].signals, ["SIGTERM"]);
    const refused = await caught(warm.turn("[carry on]"));
    assert.equal(refused.code, "WARM_SESSION_FAILED");
    assert.equal(refused.cause.code, "WARM_NOT_READY");
  }
});

test("a turn before READY is refused and bad settings never spawn", async () => {
  const { warm, children } = session();
  assert.equal((await caught(warm.turn("hello"))).code, "WARM_BAD_STATE");
  assert.equal(children.length, 0);
  for (const bad of [
    { effort: "max" },
    { model: "" },
    { model: "opus --tools Bash" },
    { instructions: " " },
    { turnIdleMs: 0 },
  ])
    assert.throws(() => session(bad), { code: "WARM_BAD_CONFIG" });
});

test("a turn delivers its deltas in order and reports usage, cost and timing", async () => {
  let clock = 0;
  const { warm, child, logs } = await ready({ now: () => clock });
  const deltas = [];
  const turn = warm.turn("Learner: 'what is a midpoint?'", {
    onDelta: (delta) => deltas.push(delta),
  });
  assert.equal(warm.state(), "busy");
  await tick();
  assert.equal(child.sent.length, 2);
  assert.equal(child.sent[1].message.content, "Learner: 'what is a midpoint?'");
  // The conversation id the CLI announced is carried on later messages.
  assert.equal(child.sent[1].session_id, "s1");
  // Thinking is not speech.
  child.write({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "hmm" },
    },
  });
  clock = 400;
  child.delta("The midpoint ");
  child.delta("is the middle index. ");
  child.delta('<wait s="20"/>');
  await tick();
  assert.deepEqual(deltas, [
    "The midpoint ",
    "is the middle index. ",
    '<wait s="20"/>',
  ]);
  clock = 900;
  child.result('The midpoint is the middle index. <wait s="20"/>', {
    user_message_uuid: child.sent[1].uuid,
    total_cost_usd: 0.04,
    usage: {
      input_tokens: 12,
      output_tokens: 30,
      cache_read_input_tokens: 9000,
      cache_creation_input_tokens: 0,
    },
  });
  assert.deepEqual(await turn, {
    text: 'The midpoint is the middle index. <wait s="20"/>',
    usage: {
      inputTokens: 12,
      outputTokens: 30,
      cacheReadTokens: 9000,
      cacheWriteTokens: 0,
    },
    // The CLI's total is running: READY cost 0.01 of the 0.04.
    costUsd: 0.04 - 0.01,
    firstDeltaMs: 400,
    durationMs: 900,
    model: "claude-opus-5-5",
    aborted: false,
    interrupted: false,
  });
  assert.equal(warm.state(), "ready");
  const row = logs.find((entry) => entry.event === "turn");
  assert.equal(row.outcome, "done");
  assert.ok(!JSON.stringify(logs).includes("midpoint"));
  warm.close();
});

test("a reply without partial events is delivered whole and missing counts stay null", async () => {
  const { warm, child } = await ready();
  const deltas = [];
  const turn = warm.turn("[carry on]", { onDelta: (d) => deltas.push(d) });
  await tick();
  child.result("One sentence.");
  const result = await turn;
  assert.deepEqual(deltas, ["One sentence."]);
  assert.equal(result.usage, null);
  assert.equal(result.costUsd, null);
  assert.equal(result.aborted, false);
  warm.close();
});

test("a throwing delta listener does not break the turn", async () => {
  const { warm, child } = await ready();
  const turn = warm.turn("[carry on]", {
    onDelta: () => {
      throw Error("listener bug");
    },
  });
  await tick();
  child.delta("Still ");
  child.delta("here.");
  child.result("Still here.");
  assert.equal((await turn).text, "Still here.");
  warm.close();
});

test("turns queue: the second is sent only after the first has finished", async () => {
  const { warm, child } = await ready();
  const order = [];
  const first = warm.turn("one", { onDelta: (d) => order.push(`1:${d}`) });
  const second = warm.turn("two", { onDelta: (d) => order.push(`2:${d}`) });
  await tick();
  assert.equal(child.sent.length, 2, "only the first turn is on the wire");
  child.delta("a");
  child.result("a", { total_cost_usd: 0.02 });
  assert.equal((await first).text, "a");
  await tick();
  assert.equal(child.sent.length, 3);
  assert.equal(child.sent[2].message.content, "two");
  assert.equal(warm.state(), "busy");
  child.delta("b");
  child.result("b", { total_cost_usd: 0.05 });
  const done = await second;
  assert.equal(done.text, "b");
  assert.ok(Math.abs(done.costUsd - 0.03) < 1e-9);
  assert.deepEqual(order, ["1:a", "2:b"]);
  assert.equal(warm.state(), "ready");
  warm.close();
});

test("an aborted turn whose interrupt is not answered drains in place, resolves aborted, and the next turn is clean", async () => {
  const { warm, child, logs } = await ready();
  const abort = new AbortController();
  const heard = [];
  let settled = false;
  const first = warm
    .turn("explain", {
      signal: abort.signal,
      onDelta: (delta) => heard.push(delta),
    })
    .finally(() => (settled = true));
  await tick();
  child.delta("Binary search ");
  await tick();
  abort.abort();
  const nextDeltas = [];
  const next = warm.turn("[You were interrupted after saying: 'Binary']", {
    onDelta: (delta) => nextDeltas.push(delta),
  });
  await tick();
  // The CLI was asked to stop; this stand-in never answers. Nothing is
  // killed and the next turn waits behind the drain.
  assert.equal(child.controls.length, 1);
  assert.deepEqual(child.signals, []);
  assert.equal(child.sent.length, 2);
  assert.equal(settled, false);
  assert.equal(warm.state(), "busy");
  child.delta("halves the range each step.");
  child.result("Binary search halves the range each step.", {
    total_cost_usd: 0.03,
    usage: { input_tokens: 5, output_tokens: 9 },
  });
  const result = await first;
  assert.equal(result.aborted, true);
  assert.equal(result.interrupted, false);
  assert.equal(logs.at(-1).outcome, "aborted");
  assert.equal("interrupted" in logs.at(-1), false);
  // Only what arrived before the abort: the rest was never passed on.
  assert.equal(result.text, "Binary search ");
  assert.deepEqual(heard, ["Binary search "]);
  assert.equal(result.usage.outputTokens, 9);
  assert.ok(Math.abs(result.costUsd - 0.02) < 1e-9);
  await tick();
  assert.equal(child.sent.length, 3);
  child.delta("Sorry, go on.");
  child.result("Sorry, go on.", { total_cost_usd: 0.035 });
  const clean = await next;
  assert.deepEqual(nextDeltas, ["Sorry, go on."]);
  assert.equal(clean.text, "Sorry, go on.");
  assert.equal(clean.aborted, false);
  assert.ok(Math.abs(clean.costUsd - 0.005) < 1e-9);
  warm.close();
});

test("a turn aborted while still queued is never sent", async () => {
  const { warm, child } = await ready();
  const abort = new AbortController();
  const first = warm.turn("one");
  const second = warm.turn("two", { signal: abort.signal });
  await tick();
  abort.abort();
  assert.deepEqual(await second, {
    text: "",
    usage: null,
    costUsd: null,
    firstDeltaMs: null,
    durationMs: 0,
    model: null,
    aborted: true,
    interrupted: false,
  });
  // Nothing was written for it: no turn and no interrupt.
  assert.equal(child.controls.length, 0);
  child.result("a");
  await first;
  await tick();
  assert.equal(child.sent.length, 2);
  assert.equal(warm.state(), "ready");
  const already = AbortSignal.abort();
  assert.equal((await warm.turn("three", { signal: already })).aborted, true);
  assert.equal(child.sent.length, 2);
  warm.close();
});

test("a silent turn fails the session at once, and the retry runs on a fresh process", async () => {
  const { warm, child, children, logs } = await ready({ turnIdleMs: 40 });
  const turn = warm.turn("[carry on]");
  await tick(15);
  // Any stream event, thinking included, keeps the turn alive.
  child.write({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      delta: { type: "thinking_delta", thinking: "…" },
    },
  });
  await tick(30);
  assert.equal(warm.state(), "busy");
  const error = await caught(turn);
  assert.equal(error.code, "WARM_TURN_IDLE");
  // The reply it gave up on is never waited for: a retry queued behind it
  // could not start before it finished, or ever if the process is stuck.
  assert.equal(warm.state(), "failed");
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(
    (await caught(warm.turn("[carry on]"))).code,
    "WARM_SESSION_FAILED",
  );
  assert.equal(
    child.sent.length,
    2,
    "nothing more is written to the old process",
  );
  assert.ok(logs.some((e) => e.event === "turn" && e.outcome === "idle"));

  const restarting = warm.restart("Tutor: A stack is last in, first out.");
  await tick();
  const fresh = children[1];
  fresh.init();
  fresh.result("READY", { total_cost_usd: 0.01 });
  await restarting;
  const retry = warm.turn("[carry on]");
  await tick();
  assert.equal(fresh.sent.at(-1).message.content, "[carry on]");
  fresh.result("Here we go.", { total_cost_usd: 0.03 });
  const result = await retry;
  assert.equal(result.text, "Here we go.");
  assert.ok(Math.abs(result.costUsd - 0.02) < 1e-9);
  warm.close();
});

test("a silent turn takes everything queued behind it with it", async () => {
  const { warm, child } = await ready({ turnIdleMs: 25 });
  const turn = warm.turn("[carry on]");
  const queued = warm.turn("[carry on]");
  assert.equal((await caught(turn)).code, "WARM_TURN_IDLE");
  assert.equal((await caught(queued)).code, "WARM_TURN_IDLE");
  assert.equal(warm.state(), "failed");
  assert.deepEqual(child.signals, ["SIGTERM"]);
});

test("an interrupted turn whose reply never finishes resolves aborted and fails the session", async () => {
  const { warm, child } = await ready({ turnIdleMs: 25 });
  const cancel = new AbortController();
  const turn = warm.turn("[carry on]", { signal: cancel.signal });
  await tick();
  child.delta("Half a");
  cancel.abort();
  const result = await turn;
  assert.equal(result.aborted, true);
  assert.equal(result.text, "Half a");
  assert.equal(warm.state(), "failed");
});

test("a READY handshake that goes silent fails the start", async () => {
  const { warm, children } = session({ startIdleMs: 25 });
  const error = await caught(warm.start());
  assert.equal(error.code, "WARM_TURN_IDLE");
  assert.equal(warm.state(), "failed");
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
});

test("a crash mid-turn rejects the turn and everything queued, and the session is failed", async () => {
  const { warm, child, logs } = await ready();
  const turn = warm.turn("one");
  const queued = warm.turn("two");
  await tick();
  child.delta("Half a sent");
  child.crash(137);
  assert.equal((await caught(turn)).code, "WARM_SESSION_EXITED");
  assert.equal((await caught(queued)).code, "WARM_SESSION_EXITED");
  assert.equal(warm.state(), "failed");
  assert.equal((await caught(warm.turn("x"))).code, "WARM_SESSION_FAILED");
  assert.deepEqual(
    logs.filter((entry) => entry.event === "failed"),
    [{ event: "failed", code: "WARM_SESSION_EXITED" }],
  );
});

test("a crash during the handshake, a failed spawn and a usage limit are coded", async () => {
  const a = session();
  const starting = a.warm.start();
  await tick();
  a.children[0].crash(1);
  assert.equal((await caught(starting)).code, "WARM_SESSION_EXITED");
  assert.equal(a.warm.state(), "failed");

  const b = session();
  const failing = b.warm.start();
  await tick();
  b.children[0].emit("error", Error("spawn ENOENT"));
  assert.equal((await caught(failing)).code, "WARM_SESSION_EXITED");

  const c = await ready();
  const turn = c.warm.turn("one");
  await tick();
  c.child.write({
    type: "result",
    subtype: "success",
    is_error: true,
    api_error_status: 429,
    result: "You have hit your limit",
  });
  assert.equal((await caught(turn)).code, "CLAUDE_USAGE_LIMIT");
  assert.equal(c.warm.state(), "failed");

  const d = await ready();
  const other = d.warm.turn("one");
  await tick();
  d.child.write({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    result: "secret detail",
  });
  const error = await caught(other);
  assert.equal(error.code, "WARM_TURN_FAILED");
  assert.ok(!error.message.includes("secret"));
});

test("a tool-use event kills the session", async () => {
  const blocks = [
    {
      type: "stream_event",
      event: {
        type: "content_block_start",
        content_block: { type: "tool_use", name: "Bash" },
      },
    },
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: {} }] },
    },
    {
      type: "assistant",
      message: { content: [{ type: "server_tool_use", name: "web_search" }] },
    },
  ];
  for (const event of blocks) {
    const { warm, child } = await ready();
    const turn = warm.turn("one");
    await tick();
    child.write(event);
    assert.equal((await caught(turn)).code, "WARM_TOOL_USE");
    assert.equal(warm.state(), "failed");
    assert.deepEqual(child.signals, ["SIGTERM"]);
  }
});

test("a different model, unreadable output and a stray result fail the session", async () => {
  const a = session();
  const starting = a.warm.start();
  await tick();
  a.children[0].init("claude-sonnet-5");
  assert.equal((await caught(starting)).code, "WARM_WRONG_MODEL");

  const b = await ready();
  const turn = b.warm.turn("one");
  await tick();
  b.child.stdout.write("not json\n");
  assert.equal((await caught(turn)).code, "WARM_INVALID_OUTPUT");

  const c = await ready();
  c.child.result("nobody asked");
  await tick();
  assert.equal(c.warm.state(), "failed");

  const d = await ready();
  const mismatched = d.warm.turn("one");
  await tick();
  d.child.result("x", { user_message_uuid: "someone-else" });
  assert.equal((await caught(mismatched)).code, "WARM_INVALID_OUTPUT");
});

test("restart starts a new process with the instructions and the spoken transcript", async () => {
  const { warm, child, children } = await ready();
  const turn = warm.turn("one");
  await tick();
  child.crash(1);
  await caught(turn);
  assert.equal(warm.state(), "failed");

  const transcript = "Tutor: A sorted list lets us halve.\nLearner: why?";
  const restarting = warm.restart(transcript);
  assert.equal(warm.state(), "starting");
  await tick();
  assert.equal(children.length, 2);
  const fresh = children[1];
  const first = fresh.sent[0].message.content;
  assert.ok(first.startsWith(INSTRUCTIONS));
  assert.ok(first.includes(`\n${TRANSCRIPT_HEADING}\n`));
  assert.ok(first.indexOf(TRANSCRIPT_HEADING) < first.indexOf(transcript));
  assert.equal(first, restartMessage(INSTRUCTIONS, transcript));
  // The new process has its own conversation id.
  assert.equal(fresh.sent[0].session_id, undefined);
  fresh.init();
  fresh.result("READY", { total_cost_usd: 0.02 });
  assert.equal(await restarting, undefined);
  assert.equal(warm.state(), "ready");

  const next = warm.turn("[carry on]");
  await tick();
  fresh.result("So, halving.", { total_cost_usd: 0.03 });
  const result = await next;
  assert.equal(result.text, "So, halving.");
  // Cost is counted from the new process's own total.
  assert.ok(Math.abs(result.costUsd - 0.01) < 1e-9);
  warm.close();
});

test("restart replaces a live process, and an empty transcript is a plain start", async () => {
  const { warm, child, children } = await ready();
  const turn = warm.turn("one");
  await tick();
  const restarting = warm.restart("  ");
  assert.equal((await caught(turn)).code, "WARM_SESSION_RESTARTED");
  assert.deepEqual(child.signals, ["SIGTERM"]);
  await tick();
  assert.equal(children[1].sent[0].message.content, INSTRUCTIONS);
  children[1].init();
  children[1].result("nope");
  assert.equal((await caught(restarting)).code, "WARM_NOT_READY");
  assert.equal(warm.state(), "failed");
  warm.close();
  await assert.rejects(warm.restart("x"), { code: "WARM_SESSION_CLOSED" });
});

test("close kills the child, rejects outstanding turns and is final", async () => {
  const { warm, child, children } = await ready();
  const turn = warm.turn("one");
  const queued = warm.turn("two");
  await tick();
  warm.close();
  assert.equal(warm.state(), "closed");
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal((await caught(turn)).code, "WARM_SESSION_CLOSED");
  assert.equal((await caught(queued)).code, "WARM_SESSION_CLOSED");
  warm.close();
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal((await caught(warm.turn("x"))).code, "WARM_SESSION_CLOSED");
  assert.equal(warm.state(), "closed");
  assert.equal(children.length, 1);

  const b = session();
  const starting = b.warm.start();
  await tick();
  b.warm.close();
  assert.equal((await caught(starting)).code, "WARM_SESSION_CLOSED");
  assert.equal(b.warm.state(), "closed");
  assert.deepEqual(b.children[0].signals, ["SIGTERM"]);
});

test("a child that ignores SIGTERM is killed after the grace period", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cli = fakeCli();
  const warm = createWarmSession({
    command: "/fake/claude",
    model: "sonnet",
    effort: "low",
    instructions: INSTRUCTIONS,
    env: {},
    spawn: (...args) => {
      const child = cli.spawn(...args);
      child.kill = (name) => child.signals.push(name);
      return child;
    },
    cwd,
  });
  const starting = warm.start();
  warm.close();
  assert.equal((await caught(starting)).code, "WARM_SESSION_CLOSED");
  assert.deepEqual(cli.children[0].signals, ["SIGTERM"]);
  t.mock.timers.tick(2000);
  assert.deepEqual(cli.children[0].signals, ["SIGTERM", "SIGKILL"]);
});

// --- interrupting an aborted turn (measured against CLI 2.1.337) ----------

test("an aborted turn is interrupted: it ends at the CLI's stop and the next turn is written at once", async () => {
  let clock = 0;
  const { warm, child, logs } = await ready({ now: () => clock });
  const abort = new AbortController();
  const heard = [];
  const first = warm.turn("explain", {
    signal: abort.signal,
    onDelta: (delta) => heard.push(delta),
  });
  await tick();
  clock = 300;
  child.delta("Binary search ");
  await tick();
  clock = 500;
  abort.abort();
  const next = warm.turn("[You were interrupted after saying: 'Binary']");
  await tick();
  // One control request, in the shape the CLI reads; the next turn is still
  // held back, because the CLI has not ended the first one yet.
  assert.equal(child.controls.length, 1);
  const [control] = child.controls;
  assert.equal(control.type, "control_request");
  assert.deepEqual(control.request, { subtype: "interrupt" });
  assert.match(control.request_id, /^[0-9a-f-]{36}$/);
  assert.equal(child.sent.length, 2);
  child.ack();
  clock = 520;
  child.stopped({ total_cost_usd: 0.016 });
  const result = await first;
  assert.deepEqual(result, {
    text: "Binary search ",
    // The CLI reports no token counts for a reply it stopped, only the cost.
    usage: null,
    costUsd: 0.016 - 0.01,
    firstDeltaMs: 300,
    durationMs: 520,
    model: "claude-opus-5-5",
    aborted: true,
    interrupted: true,
  });
  assert.deepEqual(heard, ["Binary search "]);
  const row = logs.at(-1);
  assert.equal(row.outcome, "aborted");
  assert.equal(row.interrupted, true);
  assert.deepEqual(child.signals, []);
  await tick();
  // The next turn went out as soon as the stop arrived.
  assert.equal(child.sent.length, 3);
  assert.equal(child.controls.length, 1);
  child.result("Sorry, go on.", { total_cost_usd: 0.02 });
  const clean = await next;
  assert.equal(clean.text, "Sorry, go on.");
  assert.equal(clean.aborted, false);
  assert.equal(clean.interrupted, false);
  assert.ok(Math.abs(clean.costUsd - 0.004) < 1e-9);
  assert.equal(warm.state(), "ready");
  warm.close();
});

test("an interrupt that found the turn still queued is sent again once the turn is running", async () => {
  const { warm, child } = await ready();
  const abort = new AbortController();
  const turn = warm.turn("explain", { signal: abort.signal });
  await tick();
  abort.abort();
  await tick();
  assert.equal(child.controls.length, 1);
  // The CLI had not started the turn: its answer names it as still queued.
  child.ack([child.sent.at(-1).uuid]);
  await tick();
  assert.equal(child.controls.length, 1);
  // A line that is not about the turn running sends nothing.
  child.write({ type: "command_lifecycle", state: "started" });
  await tick();
  assert.equal(child.controls.length, 1);
  child.write({ type: "system", subtype: "status", status: "requesting" });
  await tick();
  assert.equal(child.controls.length, 2);
  assert.notEqual(child.controls[0].request_id, child.controls[1].request_id);
  child.ack();
  child.stopped();
  const result = await turn;
  assert.equal(result.aborted, true);
  assert.equal(result.interrupted, true);
  assert.equal(result.costUsd, null);
  assert.equal(warm.state(), "ready");
  warm.close();
});

test("a turn is interrupted at most four times, then read to its end", async () => {
  const { warm, child } = await ready();
  const abort = new AbortController();
  const turn = warm.turn("explain", { signal: abort.signal });
  await tick();
  abort.abort();
  await tick();
  for (let round = 0; round < 6; round++) {
    child.ack([child.sent.at(-1).uuid]);
    child.delta("more ");
    await tick();
  }
  assert.equal(child.controls.length, 4);
  child.result("more more more more more more ");
  const result = await turn;
  assert.equal(result.aborted, true);
  assert.equal(result.interrupted, false);
  assert.equal(result.text, "");
  warm.close();
});

test("an interrupt that arrives after the reply finished changes nothing", async () => {
  const { warm, child } = await ready();
  const abort = new AbortController();
  const first = warm.turn("explain", { signal: abort.signal });
  await tick();
  child.delta("Done already.");
  await tick();
  abort.abort();
  // The reply's own result was already on its way; the answer to the
  // interrupt follows it and belongs to no turn.
  child.result("Done already.", {
    total_cost_usd: 0.02,
    usage: { input_tokens: 1, output_tokens: 3 },
  });
  const result = await first;
  assert.equal(result.aborted, true);
  assert.equal(result.interrupted, false);
  assert.equal(result.usage.outputTokens, 3);
  const next = warm.turn("[carry on]");
  await tick();
  child.ack();
  child.result("On we go.");
  assert.equal((await next).text, "On we go.");
  assert.equal(child.controls.length, 1);
  assert.equal(warm.state(), "ready");
  warm.close();
});

test("the CLI's stop result for a turn nobody interrupted is still a failure", async () => {
  const { warm, child } = await ready();
  const turn = warm.turn("[carry on]");
  await tick();
  child.stopped();
  assert.equal((await caught(turn)).code, "WARM_TURN_FAILED");
  assert.equal(warm.state(), "failed");
});

test("a usage limit that ends an interrupted turn keeps its own code", async () => {
  const { warm, child } = await ready();
  const abort = new AbortController();
  const turn = warm.turn("[carry on]", { signal: abort.signal });
  await tick();
  abort.abort();
  await tick();
  child.stopped({ api_error_status: 429 });
  // The caller walked away from the turn; the session reports the limit.
  assert.equal((await turn).aborted, true);
  assert.equal(warm.state(), "failed");
  const error = await caught(warm.turn("[carry on]"));
  assert.equal(error.code, "WARM_SESSION_FAILED");
  assert.equal(error.cause.code, "CLAUDE_USAGE_LIMIT");
});

test("with interrupts turned off an aborted turn only drains", async () => {
  const { warm, child } = await ready({ interrupt: false });
  const abort = new AbortController();
  const turn = warm.turn("explain", { signal: abort.signal });
  await tick();
  abort.abort();
  await tick();
  assert.equal(child.controls.length, 0);
  child.result("All of it.");
  assert.equal((await turn).interrupted, false);
  warm.close();
});

// --- the end of a reply's text --------------------------------------------

test("onTextEnd is called once when the reply's message ends, before the result", async () => {
  const { warm, child } = await ready();
  const order = [];
  const turn = warm
    .turn("[carry on]", {
      onDelta: (delta) => order.push(delta),
      onTextEnd: () => {
        order.push("end");
        throw new Error("a listener's fault is not the session's");
      },
    })
    .then((result) => order.push("resolved") && result);
  await tick();
  child.delta("One sentence.");
  child.messageEnd();
  await tick();
  assert.deepEqual(order, ["One sentence.", "end"]);
  child.messageEnd();
  child.result("One sentence.");
  await turn;
  assert.deepEqual(order, ["One sentence.", "end", "resolved"]);
  warm.close();
});

test("onTextEnd is not called for a message that stops for a tool, an aborted turn, or without a stop reason", async () => {
  const { warm, child } = await ready();
  let ends = 0;
  const abort = new AbortController();
  const turn = warm.turn("[carry on]", {
    onTextEnd: () => ends++,
    signal: abort.signal,
  });
  await tick();
  child.messageEnd("pause_turn");
  child.write({ type: "stream_event", event: { type: "message_stop" } });
  await tick();
  assert.equal(ends, 0);
  abort.abort();
  child.messageEnd("end_turn");
  child.result("Too late.");
  await turn;
  assert.equal(ends, 0);
  warm.close();
});

// --- starting from a transcript -------------------------------------------

test("start with a transcript sends the restart message; a blank one sends the instructions alone", async () => {
  const resumed = session();
  const starting = resumed.warm.start("Tutor: A heap is a tree.");
  await tick();
  const [child] = resumed.children;
  assert.equal(
    child.sent[0].message.content,
    restartMessage(INSTRUCTIONS, "Tutor: A heap is a tree."),
  );
  assert.ok(child.sent[0].message.content.includes(TRANSCRIPT_HEADING));
  child.init();
  child.result("READY");
  await starting;
  assert.equal(resumed.warm.state(), "ready");
  resumed.warm.close();

  const plain = session();
  const plainStart = plain.warm.start("  \n ");
  await tick();
  assert.equal(plain.children[0].sent[0].message.content, INSTRUCTIONS);
  plain.children[0].init();
  plain.children[0].result("READY");
  await plainStart;
  plain.warm.close();
});
