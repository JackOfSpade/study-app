import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { isRecord } from "./is-record.mjs";
import { normaliseForSpeech } from "./tts-normalise.mjs";
import { drawVoice, isVoiceId, listBuiltInVoices } from "./voice-library.mjs";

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
const PAGE_CACHE_MS = 60 * 60_000;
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
  "voice-library-unavailable":
    "No voice could be drawn from the ElevenLabs voice library.",
  "voice-failed": "The voice service failed. Try again.",
};
const STATUSES = {
  "voice-unavailable": 503,
  "voice-quota": 429,
  "voice-library-unavailable": 503,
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
  const failed = new VoiceError("voice-failed");
  // The request itself was refused (an unknown voice, say), not the service.
  if ([400, 404, 422].includes(response.status)) failed.refused = true;
  return failed;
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

/** A text-to-speech socket closes after this many seconds without a message
 * (the service's default is 20; the maximum it accepts is 180). */
export const TTS_INACTIVITY_TIMEOUT_S = 180;
/** Without `inactivity_timeout`, one space is sent before 20 s of idleness. */
export const TTS_KEEPALIVE_MS = 15_000;
/** The keep-alive message of a text-to-speech socket: a single space. */
export const TTS_KEEPALIVE_MESSAGE = JSON.stringify({ text: " " });
/** The query that asks for the long inactivity timeout. */
export const ttsSocketQuery = () =>
  `inactivity_timeout=${TTS_INACTIVITY_TIMEOUT_S}`;

const pick = (record, camel, snake) =>
  record[camel] !== undefined ? record[camel] : record[snake];

/**
 * One streamed alignment chunk, either spelling of its fields
 * (`charStartTimesMs`/`char_start_times_ms`, `charDurationsMs`/
 * `char_durations_ms`, `isFinal`/`is_final`). Times are milliseconds from the
 * start of that chunk. Undefined when the chunk has no usable alignment.
 */
export function readAlignmentChunk(raw) {
  if (!isRecord(raw)) return undefined;
  const source = isRecord(raw.alignment)
    ? raw.alignment
    : isRecord(raw.normalizedAlignment)
      ? raw.normalizedAlignment
      : isRecord(raw.normalized_alignment)
        ? raw.normalized_alignment
        : raw;
  const chars = source.chars ?? source.characters;
  const starts = pick(source, "charStartTimesMs", "char_start_times_ms");
  const durations = pick(source, "charDurationsMs", "char_durations_ms");
  const isFinal = pick(raw, "isFinal", "is_final") === true;
  if (
    !Array.isArray(chars) ||
    !chars.every((c) => typeof c === "string") ||
    !numbers(starts) ||
    !numbers(durations) ||
    chars.length !== starts.length ||
    chars.length !== durations.length
  )
    return isFinal
      ? { chars: [], startsMs: [], durationsMs: [], isFinal }
      : undefined;
  return {
    chars: [...chars],
    startsMs: [...starts],
    durationsMs: [...durations],
    isFinal,
  };
}

/**
 * Joins streamed chunks into one alignment in seconds. Each chunk's times
 * restart at zero, so a running offset (the end of everything before it) is
 * added to every chunk's character start times.
 */
export function createAlignmentAccumulator() {
  const out = { chars: [], starts: [], ends: [] };
  let offsetMs = 0;
  let done = false;
  return {
    add(raw) {
      const chunk = readAlignmentChunk(raw);
      if (!chunk) return false;
      let end = offsetMs;
      chunk.chars.forEach((char, i) => {
        const start = offsetMs + chunk.startsMs[i];
        const finish = start + chunk.durationsMs[i];
        out.chars.push(char);
        out.starts.push(start / 1000);
        out.ends.push(finish / 1000);
        end = Math.max(end, finish);
      });
      offsetMs = end;
      if (chunk.isFinal) done = true;
      return true;
    },
    /** The running offset: where the next chunk's time zero falls (ms). */
    get offsetMs() {
      return offsetMs;
    },
    get done() {
      return done;
    },
    alignment: () => ({
      chars: [...out.chars],
      starts: [...out.starts],
      ends: [...out.ends],
    }),
  };
}

/** How many characters of an alignment (seconds) were spoken by `seconds`:
 * the cut for context truncated at a barge-in, using the offset times. */
export function charsSpokenBy(alignment, seconds) {
  let count = 0;
  for (let i = 0; i < alignment.chars.length; i++) {
    if (alignment.ends[i] <= seconds) count = i + 1;
    else break;
  }
  return count;
}

function narrates(voice) {
  const use = isRecord(voice.labels) ? voice.labels.use_case : undefined;
  return (
    typeof use === "string" &&
    NARRATION_LABELS.some((label) => use.toLowerCase().includes(label))
  );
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
  random = Math.random,
  warmUp = true,
} = {}) {
  let key;
  let keyFailure;
  let voiceId;
  /** ElevenLabs' built-in voices, read once: a draw never lands on one. */
  let builtIn;
  /** Library pages already read, with when; kept for an hour. */
  let pages = { at: 0, map: new Map() };
  const cache = new Map();
  const fixedVoice = () =>
    typeof env?.STUDY_ELEVENLABS_VOICE_ID === "string"
      ? env.STUDY_ELEVENLABS_VOICE_ID.trim()
      : "";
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

  /** The default voice: the fixed one, else the first voice on the account
   * labelled for narration, conversation or education, else its first. It
   * speaks a class that has no drawn voice. */
  async function getVoiceId() {
    if (voiceId) return voiceId;
    const fixed = fixedVoice();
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
    const chosen = voices.find(narrates) ?? voices[0];
    if (!chosen)
      throw new VoiceError("voice-unavailable", undefined, "no-voice");
    return (voiceId = chosen.voice_id);
  }

  /** The request that turns `spoken` into audio in voice `id`. */
  const synthesize = (apiKey, id, spoken, signal) =>
    call(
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

    /**
     * A voice for a new class, drawn as Interview Helper draws an
     * interviewer's: uniformly at random from the eligible voices of the
     * ElevenLabs library's high-quality tier, never a built-in voice and
     * never one of `avoid` (the voice of the class before). `gender`
     * ("female" or "male") keeps only that gender. With a fixed voice id the
     * draw is that voice. Throws `voice-library-unavailable` when no voice
     * could be drawn: the class is then spoken in the default voice.
     */
    async draw({ gender, avoid = [], signal } = {}) {
      const fixed = fixedVoice();
      if (fixed) return { voiceId: fixed, gender: "neutral" };
      const apiKey = await getKey();
      // An empty list (the read failed) is asked for again next time.
      const skip =
        builtIn ??
        (await listBuiltInVoices({ fetch: fetchImpl, key: apiKey, signal }));
      if (skip.voiceIds.length) builtIn = skip;
      if (now() - pages.at > PAGE_CACHE_MS)
        pages = { at: now(), map: new Map() };
      const drawn = await drawVoice({
        fetch: fetchImpl,
        key: apiKey,
        random,
        gender: gender === "female" || gender === "male" ? gender : null,
        excludeVoiceIds: [...avoid.filter(isVoiceId), ...skip.voiceIds],
        excludeNames: skip.names,
        pageCache: pages.map,
        signal,
      });
      if (!drawn) throw new VoiceError("voice-library-unavailable");
      // The first line of an unsaved library voice is slow (about 7 s on
      // 2026-12-08) and later ones are not, so one discarded "Hi." is spoken
      // now: the classroom draws the voice when it starts writing the class.
      if (warmUp)
        void synthesize(apiKey, drawn.voiceId, "Hi.").catch(() => undefined);
      return { voiceId: drawn.voiceId, gender: drawn.gender };
    },

    async speak(text, { signal, voiceId: wanted } = {}) {
      // No raw code characters reach the voice.
      const spoken = normaliseForSpeech(
        typeof text === "string" ? text.trim() : "",
      );
      if (!spoken || spoken.length > MAX_TEXT)
        throw new VoiceError(
          "bad-input",
          `Text must be 1 to ${MAX_TEXT} characters.`,
        );
      if (wanted !== undefined && !isVoiceId(wanted))
        throw new VoiceError("bad-input", "The voice is not valid.");
      const apiKey = await getKey();
      const read = (id) => {
        const cacheKey = createHash("sha256")
          .update(`${id}\n${TTS_MODEL}\n${JSON.stringify(settings)}\n${spoken}`)
          .digest("hex");
        const hit = cache.get(cacheKey);
        if (hit) {
          cache.delete(cacheKey);
          cache.set(cacheKey, hit);
        }
        return { cacheKey, hit };
      };
      const say = async (id) => {
        const { cacheKey, hit } = read(id);
        if (hit) return hit;
        const body = await synthesize(apiKey, id, spoken, signal);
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
          while (cache.size > cacheSize)
            cache.delete(cache.keys().next().value);
        }
        return result;
      };
      if (wanted === undefined) return say(await getVoiceId());
      try {
        return await say(wanted);
      } catch (error) {
        // A class's voice that ElevenLabs no longer has (the request itself
        // was refused, not the account's usage) is spoken in the default one.
        if (!(error instanceof VoiceError) || !error.refused) throw error;
        const fallback = await getVoiceId();
        if (fallback === wanted) throw error;
        return say(fallback);
      }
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
