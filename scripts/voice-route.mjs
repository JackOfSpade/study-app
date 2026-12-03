import { HttpInputError, readJsonBody } from "./http-json.mjs";
import { createElevenVoice, VoiceError } from "./lib/eleven-voice.mjs";
import { isRecord } from "./lib/is-record.mjs";

const PATHS = {
  "/api/voice/status": "GET",
  "/api/voice/speak": "POST",
  "/api/voice/transcribe": "POST",
};

function send(res, status, body) {
  res.writeHead(status);
  res.end(JSON.stringify(body));
}

/** Strict base64: canonical alphabet and padding only. */
function decodeBase64(value) {
  if (
    typeof value !== "string" ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    throw new HttpInputError(400, "The recording is not valid base64.");
  return Buffer.from(value, "base64");
}

export function createVoiceRoute({ voice = createElevenVoice() } = {}) {
  return {
    async route(req, res) {
      const path = (req.url ?? "").split("?")[0];
      if (!Object.hasOwn(PATHS, path)) return false;
      if (req.method !== PATHS[path]) {
        send(res, 405, { error: "Method not allowed" });
        return true;
      }
      const cancel = new AbortController();
      res.on?.("close", () => {
        if (!res.writableEnded) cancel.abort();
      });
      try {
        if (path === "/api/voice/status") {
          send(res, 200, await voice.status());
        } else if (path === "/api/voice/speak") {
          const body = await readJsonBody(req, 20_000);
          if (!isRecord(body) || typeof body.text !== "string")
            throw new HttpInputError(400, "Text is required.");
          send(
            res,
            200,
            await voice.speak(body.text, { signal: cancel.signal }),
          );
        } else {
          const body = await readJsonBody(req, 9_000_000);
          if (!isRecord(body) || typeof body.mediaType !== "string")
            throw new HttpInputError(400, "A recording type is required.");
          const audio = decodeBase64(body.audio);
          send(
            res,
            200,
            await voice.transcribe(
              { audio, mediaType: body.mediaType },
              { signal: cancel.signal },
            ),
          );
        }
      } catch (error) {
        if (res.writableEnded || res.destroyed) return true;
        if (error instanceof HttpInputError)
          send(res, error.status, { error: error.message, code: "bad-input" });
        else if (error instanceof VoiceError)
          send(res, error.status, { error: error.message, code: error.code });
        else {
          console.error("Voice request failed:", error?.name);
          const failed = new VoiceError("voice-failed");
          send(res, failed.status, {
            error: failed.message,
            code: failed.code,
          });
        }
      }
      return true;
    },
  };
}
