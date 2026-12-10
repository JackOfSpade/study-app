import { HttpInputError, readJsonBody } from "./http-json.mjs";
import { createServer } from "node:http";
import { executionRoute } from "./execution-route.mjs";
import { AI_OPERATIONS } from "./lib/ai-contracts.mjs";
import { validateAttachments } from "./lib/attachments.mjs";
import { isRecord } from "./lib/is-record.mjs";

/**
 * "connected", "gateway-off", or the gateway's own reason (for example
 * "cli-missing" or "signed-out").
 */
export async function claudeConnection(claude) {
  return !claude?.enabled()
    ? "gateway-off"
    : ((await claude.connection?.()) ?? "connected");
}

/** Construct the actual loopback relay without launching Vite, for isolated transport verification. */
export function createStudyBridgeServer({
  claude,
  control,
  reports,
  voice,
  pictures,
  live,
  listen,
  vault,
} = {}) {
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    // Local relay is deliberately loopback-only and rejects cross-origin mutation.
    const origin = req.headers.origin;
    if (
      origin &&
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) &&
      !/^http:\/\/localhost:\d+$/.test(origin)
    ) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "Origin denied" }));
      return;
    }
    try {
      if (control?.route(req, res)) return;
      if (reports && (await reports.route(req, res))) return;
      if (voice && (await voice.route(req, res))) return;
      if (pictures && (await pictures.route(req, res))) return;
      if (live && (await live.route(req, res))) return;
      if (listen && (await listen.route(req, res))) return;
      if (vault && (await vault.route(req, res))) return;
      if (req.url === "/api/execute") {
        await executionRoute(req, res);
        return;
      }
      if (req.url === "/api/status" && req.method === "GET") {
        const connection = await claudeConnection(claude);
        if (connection === "connected") {
          res.end(
            JSON.stringify({
              mode: "claude-cli",
              label: "Claude CLI",
              capabilities: AI_OPERATIONS,
              detail:
                "AI tasks run through the signed-in Claude CLI on this computer.",
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            mode: "development",
            label: "Claude not connected",
            reason: connection,
            capabilities: [],
            detail:
              connection === "cli-missing"
                ? "Claude CLI was not found on this computer."
                : connection === "signed-out"
                  ? "Claude CLI is not signed in."
                  : "The study relay has no Claude gateway running.",
          }),
        );
        return;
      }
      if (
        req.url === "/api/bridge" &&
        req.method === "POST" &&
        claude?.enabled()
      ) {
        const parsed = await readJsonBody(req);
        if (!isRecord(parsed) || !AI_OPERATIONS.includes(parsed.operation))
          throw new HttpInputError(400, "Unknown operation");
        // Photo candidates are found and attached by the picture route alone.
        if (parsed.operation === "classroom-picture")
          throw new HttpInputError(
            400,
            "This operation is only available through the picture route",
          );
        if (!isRecord(parsed.payload))
          throw new HttpInputError(400, "Invalid payload");
        // A saved request belongs to the provider that captured it.
        if (
          [parsed.provider, parsed.payload?.provider].some(
            (p) => p !== undefined && p !== "claude-cli",
          )
        ) {
          res.writeHead(409);
          res.end(
            JSON.stringify({
              error:
                "Reconnect the captured request's original provider; nothing was forwarded",
            }),
          );
          return;
        }
        const { images, problem } = validateAttachments(
          parsed.operation,
          parsed.payload,
          parsed.attachments,
        );
        if (problem) throw new HttpInputError(400, problem);
        const cancel = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) cancel.abort();
        });
        const streaming = parsed.stream === true;
        if (streaming)
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        const line = (value) => res.write(`${JSON.stringify(value)}\n`);
        try {
          const answer = await claude.run(parsed.operation, parsed.payload, {
            signal: cancel.signal,
            attachments: images,
            ...(streaming
              ? {
                  onText: (text) => {
                    if (!res.destroyed) line({ text });
                  },
                }
              : {}),
          });
          // A caller that left (a reload) is not waiting; the gateway keeps
          // the answer for its resend.
          if (res.destroyed) return;
          if (streaming) {
            line({ answer });
            res.end();
          } else res.end(JSON.stringify(answer));
        } catch (error) {
          // An uncoded failure is an internal bug: log it here and send a
          // fixed message, as the fallback handler below does.
          const coded = error.code !== undefined;
          if (!coded) console.error("Study bridge request failed:", error);
          if (res.destroyed) return;
          const reply = coded
            ? { error: error.message, code: error.code }
            : { error: "Study bridge request failed" };
          if (streaming) {
            line(reply);
            res.end();
            return;
          }
          res.writeHead(coded ? (error.status ?? 502) : 502);
          res.end(JSON.stringify(reply));
        }
        return;
      }
      if (req.url === "/api/bridge" && req.method === "POST") {
        res.writeHead(503);
        res.end(JSON.stringify({ error: "AI gateway not configured" }));
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      // A route that failed after starting its reply cannot send a second
      // status line; writeHead would throw from this handler and, as an
      // unhandled rejection, end the whole relay.
      if (res.destroyed) return;
      if (res.headersSent) return void res.destroy();
      if (err instanceof HttpInputError) {
        res.writeHead(err.status);
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      // Unexpected failures stay in the relay's own log; the browser gets a
      // fixed message rather than internal error text.
      console.error("Study bridge request failed:", err);
      res.writeHead(502);
      res.end(JSON.stringify({ error: "Study bridge request failed" }));
    }
  });
}
