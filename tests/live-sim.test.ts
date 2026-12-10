// A simulated class: a stand-in Claude CLI behind the real warm session, the
// real live route on the real relay, the real client and the real speech
// queue on a clock the test moves. No model and no voice is called.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { createWarmSession } from "../scripts/lib/warm-session.mjs";
import { createLiveRoute } from "../scripts/live-route.mjs";
import type { LiveUsageRow } from "../scripts/live-route.mjs";
// @ts-expect-error Local .mjs server is exercised directly without a declaration shim.
import { createStudyBridgeServer } from "../scripts/study-bridge-server.mjs";
import { MS_PER_WORD } from "../src/classroom-timing";
import { closeLive, liveTurn, openLive } from "../src/live-client";
import type { LiveEvent, ReplyTag } from "../src/live-client";
import { createLivePlayer } from "../src/live-player";

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await tick(5);
  }
  assert.fail(`timed out waiting for ${what}`);
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: PassThrough;
  /** Every user message written to the process, parsed. */
  sent: { uuid: string; message: { content: string } }[];
  signals: string[];
  kill(name: string): void;
  init(): void;
  delta(text: string): void;
  result(text: string, extra?: Record<string, unknown>): void;
}

/** A stand-in CLI speaking the stream-json lines the warm session reads. */
function fakeCli() {
  const children: FakeChild[] = [];
  const spawn = (_binary: string, args: string[]) => {
    const child = new EventEmitter() as FakeChild;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.sent = [];
    child.signals = [];
    let pending = "";
    child.stdin.on("data", (chunk) => {
      pending += chunk;
      let at;
      while ((at = pending.indexOf("\n")) >= 0) {
        const message = JSON.parse(pending.slice(0, at));
        if (message.type !== "control_request") child.sent.push(message);
        pending = pending.slice(at + 1);
      }
    });
    let exited = false;
    child.kill = (name) => {
      child.signals.push(name);
      if (exited) return;
      exited = true;
      child.emit("close", null);
    };
    const write = (event: unknown) =>
      child.stdout.write(`${JSON.stringify(event)}\n`);
    child.init = () =>
      write({
        type: "system",
        subtype: "init",
        model: `claude-${args[args.indexOf("--model") + 1]}-5-5`,
        session_id: "sim",
      });
    child.delta = (text) =>
      write({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text },
        },
      });
    child.result = (result, extra = {}) =>
      write({
        type: "result",
        subtype: "success",
        is_error: false,
        result,
        ...extra,
      });
    children.push(child);
    return child;
  };
  return { spawn, children };
}

/** A clock that only moves when the test moves it; timers run in order. */
function fakeClock() {
  let t = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer(fn: () => void, ms: number) {
      id++;
      timers.set(id, { at: t + Math.max(0, ms), fn });
      return id;
    },
    clearTimer(i: number) {
      timers.delete(i);
    },
    advance(ms: number) {
      const target = t + ms;
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | undefined;
        for (const entry of timers)
          if (entry[1].at <= target && (!next || entry[1].at < next[1].at))
            next = entry;
        if (!next) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = target;
    },
  };
}

const INSTRUCTIONS =
  "Teach binary search from the plan below. Answer READY when you have read it.";

test("a simulated class speaks sentences as they arrive, survives an interruption and starts the next turn clean", async (t) => {
  // --- bridge: stand-in CLI → warm session → live route → relay ---
  const cli = fakeCli();
  const rows: LiveUsageRow[] = [];
  const cwd = mkdtempSync(join(tmpdir(), "live-sim-"));
  const live = createLiveRoute({
    createSession: (options) =>
      createWarmSession({
        ...options,
        command: "/fake/claude",
        spawn: cli.spawn,
        env: { PATH: "/usr/bin" },
        cwd,
      }),
    usageLog: (row) => rows.push(row),
  });
  const server: Server = createStudyBridgeServer({ live });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  // The client asks for paths, as a page does; here they lead to the relay.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => realFetch(new URL(String(url), base), init);
  t.after(() => {
    globalThis.fetch = realFetch;
    live.closeAll();
    server.closeAllConnections();
    server.close();
  });

  // --- browser: client → reply events → speech queue on a virtual clock ---
  const clock = fakeClock();
  const started: number[] = [];
  const fired: { name: string; sentence: number; at: number }[] = [];
  let idles = 0;
  const player = createLivePlayer<ReplyTag>({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onSentenceStart: (sentence) => started.push(sentence),
    onTag: (tag, sentence) =>
      fired.push({ name: tag.name, sentence, at: clock.now() }),
    onIdle: () => idles++,
  });
  t.after(() => player.destroy());
  const events: LiveEvent[] = [];
  const alone: ReplyTag[] = [];
  const onEvent = (event: LiveEvent) => {
    events.push(event);
    if (event.type === "say")
      player.enqueue({ text: event.text, tags: event.tags });
    else if (event.type === "tag") alone.push(event.tag);
  };
  // Read through a function: an earlier deepEqual against [] would otherwise
  // narrow the array's type for the rest of the test.
  const firedNames = () => fired.map((tag) => [tag.name, tag.sentence]);
  const said = () =>
    events.flatMap((event) => (event.type === "say" ? [event.text] : []));

  // --- the class opens: the instructions go in, READY comes back ---
  const opening = openLive({
    requestId: "sim-class",
    classId: "sim",
    role: "tutor",
    instructions: INSTRUCTIONS,
  });
  await until(() => cli.children[0]?.sent.length === 1, "the instructions");
  const [child] = cli.children;
  assert.equal(child.sent[0].message.content, INSTRUCTIONS);
  child.init();
  child.result("READY", { total_cost_usd: 0.05 });
  const { sessionId } = await opening;
  assert.equal(live.busy(), 1);

  // --- turn 1: sentences are spoken in order, each as soon as it is whole ---
  const interrupt = new AbortController();
  const first = liveTurn(sessionId, "[elapsed 00:00]\n[carry on]", {
    signal: interrupt.signal,
    onEvent,
  });
  // The rejection is expected (the learner interrupts) and checked below.
  first.catch(() => {});
  await until(() => child.sent.length === 2, "turn 1 to reach the CLI");
  assert.equal(child.sent[1].message.content, "[elapsed 00:00]\n[carry on]");

  child.delta("Binary search needs a sor");
  child.delta('ted list. <show id="x1"/>Look at the mid');
  await until(() => events.length === 1, "the first sentence");
  // Speaking starts on the first sentence, while the reply is still coming.
  assert.deepEqual(said(), ["Binary search needs a sorted list."]);
  assert.deepEqual(started, [0]);
  assert.equal(player.state().phase, "speaking");

  clock.advance(2 * MS_PER_WORD);
  child.delta("dle item first, then drop half. After each step ");
  await until(() => events.length === 2, "the second sentence");
  // It arrived while the first was being said, so it waits its turn.
  assert.deepEqual(started, [0]);
  assert.equal(player.state().queued, 1);
  assert.deepEqual(fired, []);

  // Six words at the silent pace, then the second sentence follows at once,
  // and its picture comes up as its first word is said.
  clock.advance(4 * MS_PER_WORD);
  assert.deepEqual(started, [0, 1]);
  assert.deepEqual(fired, [{ name: "show", sentence: 1, at: 6 * MS_PER_WORD }]);

  // --- the learner speaks while "item" (the fifth word) is being said ---
  clock.advance(4 * MS_PER_WORD + 150);
  const stop = player.stop();
  assert.deepEqual(stop, {
    heard: "Binary search needs a sorted list. Look at the middle item",
    unheard: "first, then drop half.",
    cutSentence: 1,
  });
  interrupt.abort();
  await assert.rejects(first, { name: "AbortError" });
  // The voice finishes the word it was on and falls silent.
  clock.advance(MS_PER_WORD);
  assert.equal(player.state().phase, "idle");
  assert.equal(idles, 0, "a stopped reply does not report itself finished");

  // --- turn 2 is asked for at once, while the CLI is still writing turn 1 ---
  const note =
    `[elapsed 00:07]\n[You were interrupted after saying: '${stop.heard}'. ` +
    `Not heard: '${stop.unheard}']\nLearner: 'what if the list is not sorted?'`;
  const second = liveTurn(sessionId, note, { onEvent });
  child.delta("the range halves. That is why it is fast. ");
  await tick(30);
  // Nothing of the abandoned reply reaches the page or the voice, and the
  // new turn waits in line instead of landing in the middle of it.
  assert.equal(events.length, 2);
  assert.equal(child.sent.length, 2);
  child.result("the whole first reply", {
    user_message_uuid: child.sent[1].uuid,
    total_cost_usd: 0.09,
    usage: { input_tokens: 9, output_tokens: 40 },
  });
  await until(() => child.sent.length === 3, "turn 2 to reach the CLI");
  assert.equal(child.sent[2].message.content, note);

  child.delta("Then sort it first, or check ");
  child.delta('every item in turn. <wait s="20"/>');
  child.result("the whole second reply", {
    user_message_uuid: child.sent[2].uuid,
    total_cost_usd: 0.12,
    usage: { input_tokens: 30, output_tokens: 20 },
  });
  const done = await second;
  player.endOfReply();
  assert.equal(done.aborted, false);
  assert.equal(done.usage?.outputTokens, 20);
  assert.ok(Math.abs((done.costUsd ?? 0) - 0.03) < 1e-9);
  // The second turn's events are its own reply and nothing else.
  // The wait closes the sentence it follows, so it travels with it.
  assert.deepEqual(events.slice(2), [
    {
      type: "say",
      text: "Then sort it first, or check every item in turn.",
      tags: [{ name: "wait", attrs: { s: "20" }, at: 48 }],
    },
  ]);
  assert.deepEqual(alone, []);
  assert.deepEqual(started, [0, 1, 2]);
  assert.equal(idles, 0);
  assert.equal(
    fired.length,
    1,
    "the wait is not reached before its sentence is said",
  );
  clock.advance(10 * MS_PER_WORD);
  assert.deepEqual(firedNames(), [
    ["show", 1],
    ["wait", 2],
  ]);
  assert.equal(idles, 1);
  assert.equal(player.state().phase, "idle");
  assert.equal(
    player.spokenSoFar(),
    "Then sort it first, or check every item in turn.",
  );
  // The picture was shown once; the cut sentence's text was never replayed.
  assert.equal(firedNames().filter(([name]) => name === "show").length, 1);

  // --- the log: one row per handshake and turn, numbers only ---
  assert.deepEqual(
    rows.map((row) => [row.mode, row.outcome, row.aborted === true]),
    [
      ["open", "accepted", false],
      // Interrupted, but read to its end and paid for.
      ["turn", "accepted", true],
      ["turn", "accepted", false],
    ],
  );
  assert.ok(rows.every((row) => row.attempt === 0));
  assert.ok(Math.abs((rows[1].costUsd ?? 0) - 0.04) < 1e-9);
  assert.equal(rows[1].outputTokens, 40);
  assert.equal(typeof rows[2].firstSayMs, "number");
  const logged = JSON.stringify(rows);
  for (const word of ["Binary", "sorted", "interrupted", "READY", "Teach"])
    assert.ok(!logged.includes(word), `the usage log holds "${word}"`);

  // --- the class closes: the process is told to stop ---
  assert.equal(await closeLive(sessionId), true);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(live.busy(), 0);
});
