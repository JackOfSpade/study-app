import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { isRecord } from "./is-record.mjs";

export const KEYCHAIN_SERVICE = "infinite-canvas-elevenlabs-api-key";
export const TTS_MODEL = "eleven_v4_turbo";
export const SCRIBE_MODEL = "scribe_v2";
// A calm teaching voice. ElevenLabs defaults to stability 0.5 when nothing is
// sent; a little steadier keeps long narration even. Interview Helper uses 0.3
// for expressive calls, which is wrong for a lesson.
export const DEFAULT_STABILITY = 0.55;
export const DEFAULT_SIMILARITY = 0.75;
// A tutor speaks more slowly than conversation: good lecturers explaining new
// material run at roughly 120-140 words a minute, well below the voice's own
// pace, so the default sits near the slow end of the 0.7-1.2 range while
// staying natural. The learner's playback speed still changes it per class.
export const DEFAULT_SPEED = 0.88;

const API = "https://api.elevenlabs.io";
const KEY_RETRY_MS = 60_000;
const MAX_TEXT = 2500;
const MAX_AUDIO = 6 * 1024 * 1024;
const NARRATION_LABELS = [
  "narration",
  "narrative",
  "conversational",
  "informative",
  "educational",
];
const EXTENSIONS = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

const MESSAGES = {
  "voice-unavailable": "The voice service is not set up on this computer.",
  "voice-quota": "The voice service refused: usage limit reached.",
  "voice-failed": "The voice service failed. Try again.",
};
const STATUSES = {
  "voice-unavailable": 503,
  "voice-quota": 429,
  "bad-input": 400,
  "voice-failed": 502,
};

/** A voice failure with a fixed message; provider text and the key never enter it. */
export class VoiceError extends Error {
  constructor(code, message, reason) {
    super(message ?? MESSAGES[code] ?? MESSAGES["voice-failed"]);
    this.name = "VoiceError";
    this.code = code;
    this.status = STATUSES[code] ?? 502;
    if (reason !== undefined) this.reason = reason;
  }
}

function keyError(code) {
  const error = new Error(
    code === "no-key"
      ? "No ElevenLabs key in the keychain"
      : "The keychain could not be read",
  );
  error.code = code;
  return error;
}

/** Reads the ElevenLabs key from the macOS login keychain. */
export async function readElevenLabsKey({
  execFile = nodeExecFile,
  user,
  signal,
} = {}) {
  let account = user;
  if (account === undefined) {
    try {
      account = userInfo().username;
    } catch {
      account = process.env.USER ?? "";
    }
  }
  const args = [
    "find-generic-password",
    "-a",
    account,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
  ];
  let stdout;
  try {
    stdout = await new Promise((resolve, reject) => {
      const done = (error, out) => (error ? reject(error) : resolve(out));
      const returned = execFile(
        "/usr/bin/security",
        args,
        { encoding: "utf8", ...(signal ? { signal } : {}) },
        done,
      );
      // An execFile that returns a promise instead of calling back.
      if (returned && typeof returned.then === "function")
        returned.then((out) => resolve(out), reject);
    });
  } catch (error) {
    throw keyError(
      error?.code === 44 || error?.status === 44 ? "no-key" : "keychain-error",
    );
  }
  const text = typeof stdout === "string" ? stdout : stdout?.stdout;
  const key = (
    typeof text === "string" ? text : (text?.toString?.("utf8") ?? "")
  ).trim();
  if (!key) throw keyError("no-key");
  return key;
}

async function refusedForQuota(response) {
  try {
    const body =
      typeof response.text === "function"
        ? await response.text()
        : JSON.stringify(await response.json());
    return /quota|credits|limit/i.test(String(body));
  } catch {
    return false;
  }
}

async function failure(response) {
  if (response.status === 429) return new VoiceError("voice-quota");
  if (
    [401, 402, 403].includes(response.status) &&
    (await refusedForQuota(response))
  )
    return new VoiceError("voice-quota");
  return new VoiceError("voice-failed");
}

async function call(fetchImpl, url, init) {
  let response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw new VoiceError("voice-failed");
  }
  if (!response?.ok) throw await failure(response ?? {});
  try {
    return await response.json();
  } catch {
    throw new VoiceError("voice-failed");
  }
}

function numbers(list) {
  return (
    Array.isArray(list) &&
    list.every((n) => typeof n === "number" && Number.isFinite(n))
  );
}

function mapAlignment(body) {
  const source = isRecord(body.alignment)
    ? body.alignment
    : body.normalized_alignment;
  if (!isRecord(source)) throw new VoiceError("voice-failed");
  const chars = source.characters;
  const starts = source.character_start_times_seconds;
  const ends = source.character_end_times_seconds;
  if (
    !Array.isArray(chars) ||
    !chars.every((c) => typeof c === "string") ||
    !numbers(starts) ||
    !numbers(ends) ||
    chars.length !== starts.length ||
    chars.length !== ends.length
  )
    throw new VoiceError("voice-failed");
  return { chars: [...chars], starts: [...starts], ends: [...ends] };
}

function clampEnv(raw, low, high, fallback) {
  const n = typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;
}

export function createElevenVoice({
  fetch: fetchImpl = globalThis.fetch,
  readKey = readElevenLabsKey,
  env = process.env,
  cacheSize = 64,
  now = Date.now,
} = {}) {
  let key;
  let keyFailure;
  let voiceId;
  const cache = new Map();
  const settings = {
    stability: clampEnv(
      env?.STUDY_ELEVENLABS_STABILITY,
      0,
      1,
      DEFAULT_STABILITY,
    ),
    similarity_boost: DEFAULT_SIMILARITY,
    speed: clampEnv(env?.STUDY_ELEVENLABS_SPEED, 0.7, 1.2, DEFAULT_SPEED),
  };

  async function getKey() {
    if (key !== undefined) return key;
    if (keyFailure && now() < keyFailure.until) throw keyFailure.error;
    keyFailure = undefined;
    try {
      key = await readKey();
      if (typeof key !== "string" || !key) {
        key = undefined;
        throw keyError("no-key");
      }
      return key;
    } catch (error) {
      const reason =
        error?.code === "no-key" || error?.code === "keychain-error"
          ? error.code
          : "error";
      if (reason === "error")
        throw new VoiceError("voice-failed", undefined, "error");
      // A missing or unreadable key is not looked up again for a minute.
      const mapped = new VoiceError("voice-unavailable", undefined, reason);
      keyFailure = { until: now() + KEY_RETRY_MS, error: mapped };
      throw mapped;
    }
  }

  async function getVoiceId() {
    if (voiceId) return voiceId;
    const fixed =
      typeof env?.STUDY_ELEVENLABS_VOICE_ID === "string"
        ? env.STUDY_ELEVENLABS_VOICE_ID.trim()
        : "";
    if (fixed) return (voiceId = fixed);
    const apiKey = await getKey();
    const body = await call(fetchImpl, `${API}/v2/voices?page_size=100`, {
      method: "GET",
      headers: { "xi-api-key": apiKey },
    });
    const voices = (
      isRecord(body) && Array.isArray(body.voices) ? body.voices : []
    ).filter(
      (v) => isRecord(v) && typeof v.voice_id === "string" && v.voice_id,
    );
    const preferred = voices.find((v) => {
      const use = isRecord(v.labels) ? v.labels.use_case : undefined;
      return (
        typeof use === "string" &&
        NARRATION_LABELS.some((label) => use.toLowerCase().includes(label))
      );
    });
    const chosen = preferred ?? voices[0];
    if (!chosen)
      throw new VoiceError("voice-unavailable", undefined, "no-voice");
    return (voiceId = chosen.voice_id);
  }

  return {
    async status() {
      try {
        await getKey();
        return { available: true, voiceId: await getVoiceId() };
      } catch (error) {
        return {
          available: false,
          reason:
            error instanceof VoiceError && error.reason
              ? error.reason
              : "error",
        };
      }
    },

    async speak(text, { signal } = {}) {
      const spoken = typeof text === "string" ? text.trim() : "";
      if (!spoken || spoken.length > MAX_TEXT)
        throw new VoiceError(
          "bad-input",
          `Text must be 1 to ${MAX_TEXT} characters.`,
        );
      const apiKey = await getKey();
      const id = await getVoiceId();
      const cacheKey = createHash("sha256")
        .update(`${id}\n${TTS_MODEL}\n${JSON.stringify(settings)}\n${spoken}`)
        .digest("hex");
      const hit = cache.get(cacheKey);
      if (hit) {
        cache.delete(cacheKey);
        cache.set(cacheKey, hit);
        return hit;
      }
      const body = await call(
        fetchImpl,
        `${API}/v1/text-to-speech/${encodeURIComponent(id)}/with-timestamps?output_format=mp3_44100_128`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text: spoken,
            model_id: TTS_MODEL,
            voice_settings: settings,
          }),
          ...(signal ? { signal } : {}),
        },
      );
      if (
        !isRecord(body) ||
        typeof body.audio_base64 !== "string" ||
        !body.audio_base64
      )
        throw new VoiceError("voice-failed");
      const result = {
        audio: body.audio_base64,
        mediaType: "audio/mpeg",
        alignment: mapAlignment(body),
      };
      if (cacheSize > 0) {
        cache.set(cacheKey, result);
        while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
      }
      return result;
    },

    async transcribe({ audio, mediaType } = {}, { signal } = {}) {
      const extension = Object.hasOwn(EXTENSIONS, mediaType)
        ? EXTENSIONS[mediaType]
        : undefined;
      if (!extension)
        throw new VoiceError("bad-input", "Unsupported recording type.");
      if (!Buffer.isBuffer(audio) || audio.length === 0)
        throw new VoiceError("bad-input", "The recording is empty.");
      if (audio.length > MAX_AUDIO)
        throw new VoiceError("bad-input", "The recording is too large.");
      const apiKey = await getKey();
      const form = new FormData();
      form.append("model_id", SCRIBE_MODEL);
      // A learner question goes to the teacher as clean text: no "(coughs)"
      // style audio-event tags, and no filler words.
      form.append("tag_audio_events", "false");
      form.append("no_verbatim", "true");
      form.append(
        "file",
        new Blob([audio], { type: mediaType }),
        `recording.${extension}`,
      );
      const body = await call(fetchImpl, `${API}/v1/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": apiKey },
        body: form,
        ...(signal ? { signal } : {}),
      });
      if (!isRecord(body) || typeof body.text !== "string")
        throw new VoiceError("voice-failed");
      return { text: body.text.trim() };
    },
  };
}
