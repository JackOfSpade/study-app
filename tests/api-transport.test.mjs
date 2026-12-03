import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClaudeGateway } from "../scripts/claude-gateway.mjs";
import { apiCost, createApiSpawn } from "../scripts/lib/api-transport.mjs";

/** A fake SDK client whose stream replies with `text` and records requests. */
function fakeClient(text, { stopReason = "end_turn" } = {}) {
  const requests = [];
  return {
    requests,
    messages: {
      stream(params) {
        requests.push(params);
        const events = [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text },
          },
        ];
        return {
          async *[Symbol.asyncIterator]() {
            yield* events;
          },
          finalMessage: async () => ({
            model: params.model,
            stop_reason: stopReason,
            content: [{ type: "text", text }],
            usage: { input_tokens: 1000, output_tokens: 100 },
          }),
        };
      },
    },
  };
}

const dir = mkdtempSync(join(tmpdir(), "api-transport-"));
const claude = join(dir, "claude");
writeFileSync(claude, "#!/bin/sh\nexit 1\n");
chmodSync(claude, 0o755);

const sheetPayload = { requestId: "r1", topic: { track: "PY", id: "T01" } };
const sheetAnswer = {
  requestId: "r1",
  sheet: {
    title: "Lists",
    keyIdeas: ["Index from zero"],
    patterns: [],
    mistakes: [],
  },
};

test("the API transport runs a gateway call end to end", async () => {
  const client = fakeClient(JSON.stringify(sheetAnswer));
  const gateway = createClaudeGateway({
    env: { PATH: dir },
    cwd: join(dir, "cwd"),
    spawn: createApiSpawn({ client }),
  });
  const answer = await gateway.run("cheat-sheet", sheetPayload);
  assert.deepEqual(answer, sheetAnswer);
  const [request] = client.requests;
  assert.equal(request.model, "claude-sonnet-5-5");
  assert.deepEqual(request.thinking, { type: "adaptive" });
  assert.equal(request.output_config.effort, "medium");
  assert.match(request.system[0].text, /reference sheet/);
  assert.equal(request.messages[0].role, "user");
});

test("a refusal is a failed call, not an answer", async () => {
  const gateway = createClaudeGateway({
    env: { PATH: dir },
    cwd: join(dir, "cwd"),
    spawn: createApiSpawn({
      client: fakeClient("", { stopReason: "refusal" }),
    }),
  });
  await assert.rejects(gateway.run("cheat-sheet", sheetPayload));
});

test("cost follows the price table and an unknown model is unpriced", () => {
  assert.equal(
    apiCost("claude-opus-5-5", { input_tokens: 1e6, output_tokens: 1e6 }),
    24,
  );
  assert.equal(apiCost("claude-unknown", { input_tokens: 1 }), null);
});

test("the transport refuses to start without a key", () => {
  assert.throws(() => createApiSpawn({}), /API key/);
});
