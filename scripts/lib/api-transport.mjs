/**
 * A measurement-only stand-in for the Claude CLI process: it speaks the CLI's
 * stream-json protocol to the gateway, but sends the call to the Messages API
 * with an API key. Only the ladder uses it (`--transport api`), to spend API
 * credits instead of the subscription on prompt-quality checks. The app never
 * does: its relay strips every ANTHROPIC_* variable and runs the CLI.
 *
 * The gateway still builds the system prompt and user message, validates the
 * reply and asks for its one correction, so only the transport differs. The
 * CLI adds its own system preamble and caching, so results from this route
 * check prompt quality; they are not evidence for a model or effort choice
 * (docs/AI_MODEL_SELECTION.md).
 */
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import Anthropic from "@anthropic-ai/sdk";

/** The ladder's aliases as the API's current model ids. */
export const API_MODELS = Object.freeze({
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
});

/** USD per million tokens: input, output, cache read, 5-minute cache write. */
export const API_PRICES = Object.freeze({
  "claude-haiku-5-5": { input: 0.1, output: 0.5, read: 0.01, write: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, read: 0.1, write: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, read: 0.2, write: 5 },
});

/** The cost of one reply from its usage, or null for an unpriced model. */
export function apiCost(model, usage = {}) {
  const price = API_PRICES[model];
  if (!price) return null;
  const n = (value) => (Number.isFinite(value) ? value : 0);
  return (
    (n(usage.input_tokens) * price.input +
      n(usage.output_tokens) * price.output +
      n(usage.cache_read_input_tokens) * price.read +
      n(usage.cache_creation_input_tokens) * price.write) /
    1e6
  );
}

/** The value after `flag` in a CLI argument list. */
const flagValue = (args, flag) => {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
};

/**
 * A `spawn` for createClaudeGateway that calls the Messages API. `client` is
 * injectable for tests; by default it is the SDK client on `apiKey`.
 */
export function createApiSpawn({
  apiKey,
  client,
  maxTokens = 64000,
  rawDir,
} = {}) {
  let saved = 0;
  /** With rawDir, every raw reply is kept (owner-only) for diagnosing replies
   * the gateway rejects; the ladder's rows keep only accepted answers. */
  const keepRaw = (text, stopReason) => {
    if (!rawDir) return;
    mkdirSync(rawDir, { recursive: true, mode: 0o700 });
    const name = `${Date.now()}-${process.pid}-${++saved}-${stopReason}.txt`;
    writeFileSync(join(rawDir, name), text, { mode: 0o600 });
  };
  if (!client && !apiKey)
    throw Error("The API transport needs an API key (STUDY_LADDER_API_KEY).");
  const api = client ?? new Anthropic({ apiKey, maxRetries: 2 });
  return function spawnApi(_binary, args) {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const controller = new AbortController();
    child.kill = () => controller.abort();
    const alias = flagValue(args, "--model");
    const effort = flagValue(args, "--effort");
    const system = flagValue(args, "--system-prompt") ?? "";
    const model = API_MODELS[alias] ?? alias;
    const emit = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
    let input = "";
    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (chunk) => (input += chunk));
    child.stdin.on("end", async () => {
      const started = Date.now();
      let code = 0;
      try {
        const line = JSON.parse(input.trim());
        const content = line?.message?.content;
        emit({ type: "system", subtype: "init", model });
        const stream = api.messages.stream(
          {
            model,
            max_tokens: maxTokens,
            thinking: { type: "adaptive" },
            output_config: { effort },
            system: [
              {
                type: "text",
                text: system,
                cache_control: { type: "ephemeral" },
              },
            ],
            messages: [{ role: "user", content }],
          },
          { signal: controller.signal },
        );
        for await (const event of stream)
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          )
            emit({ type: "stream_event", event });
        const message = await stream.finalMessage();
        const text = message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("");
        keepRaw(text, message.stop_reason);
        const refused = message.stop_reason === "refusal";
        emit({
          type: "result",
          subtype: refused ? "error_refusal" : "success",
          is_error: refused,
          result: refused ? "The model declined the request." : text,
          total_cost_usd: apiCost(message.model ?? model, message.usage),
          usage: message.usage,
          num_turns: 1,
          duration_api_ms: Date.now() - started,
          stop_reason: message.stop_reason,
        });
      } catch (error) {
        code = 1;
        const status =
          error instanceof Anthropic.APIError ? error.status : null;
        emit({
          type: "result",
          subtype: "error",
          is_error: true,
          api_error_status: status,
          result: String(error?.message ?? error).slice(0, 300),
        });
      }
      // close only once the gateway has read every line written above.
      child.stdout.once("end", () => child.emit("close", code));
      child.stderr.end();
      child.stdout.end();
    });
    return child;
  };
}
