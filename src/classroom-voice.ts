/**
 * Browser side of the classroom's voice: a client for the relay's
 * `/api/voice/*` routes (docs/CLASSROOM.md, "Wire formats"). The microphone is
 * in `classroom-mic.ts`. Plain `fetch`, not `bridgeRequest`. Messages never carry a
 * response body other than the relay's own `error` field.
 */
import type { Alignment } from "./classroom-types";
import { isRecord } from "./records";
import type { DrawnVoice, VoiceChoice } from "./tutor-voice";

export interface VoiceClip {
  url: string;
  alignment: Alignment;
  mediaType: string;
}

export class VoiceRequestError extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = "VoiceRequestError";
    this.code = code;
    this.status = status;
  }
}

const SPEAK_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;
const DRAW_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE = 24;

const abortError = () =>
  new DOMException("The request was aborted", "AbortError");

/** A signal that fires after `ms`, or when `outer` fires. */
function timed(ms: number, outer?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onOuter = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener("abort", onOuter, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    abort: () => controller.abort(),
    done() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuter);
    },
  };
}

function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const isNumbers = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((n) => typeof n === "number");

export function createVoiceClient(
  deps: {
    fetch?: typeof fetch;
    createUrl?: (blob: Blob) => string;
    revokeUrl?: (url: string) => void;
    cacheSize?: number;
  } = {},
) {
  const doFetch: typeof fetch = (input, init) =>
    (deps.fetch ?? fetch)(input, init);
  const createUrl =
    deps.createUrl ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeUrl =
    deps.revokeUrl ?? ((url: string) => URL.revokeObjectURL(url));
  const cacheSize = Math.max(1, deps.cacheSize ?? DEFAULT_CACHE);
  const clips = new Map<string, VoiceClip>();
  interface Flight {
    promise: Promise<VoiceClip>;
    waiters: number;
    abort: () => void;
  }
  const flights = new Map<string, Flight>();
  interface Status {
    available: boolean;
    reason?: string;
    voiceId?: string;
  }
  let statusAnswer: Promise<Status>;
  let generation = 0;
  /** A clip is kept per voice: the same words in another voice are another
   * clip. */
  const clipKey = (text: string, voiceId?: string) =>
    voiceId ? `${voiceId}\n${text}` : text;

  /** One POST of a JSON body; the parsed JSON object of a 2xx reply. */
  async function post(
    path: string,
    body: unknown,
    ms: number,
    outer?: AbortSignal,
    timer = timed(ms, outer),
  ): Promise<Record<string, unknown>> {
    try {
      let response: Response;
      try {
        response = await doFetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: timer.signal,
        });
      } catch {
        if (timer.timedOut())
          throw new VoiceRequestError(
            "The voice service took too long.",
            "voice-timeout",
            0,
          );
        if (timer.signal.aborted) throw abortError();
        throw new VoiceRequestError(
          "The voice service could not be reached.",
          "voice-unreachable",
          0,
        );
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        data = undefined;
      }
      if (!response.ok) {
        const error = isRecord(data) ? data.error : undefined;
        const code = isRecord(data) ? data.code : undefined;
        throw new VoiceRequestError(
          typeof error === "string" && error
            ? error.slice(0, 500)
            : "The voice service failed.",
          typeof code === "string" && code ? code : "voice-failed",
          response.status,
        );
      }
      if (!isRecord(data))
        throw new VoiceRequestError(
          "The voice service sent an unusable reply.",
          "voice-failed",
          response.status,
        );
      return data;
    } finally {
      timer.done();
    }
  }

  function remember(key: string, clip: VoiceClip) {
    clips.set(key, clip);
    while (clips.size > cacheSize) {
      const oldest = clips.keys().next().value as string;
      const gone = clips.get(oldest)!;
      clips.delete(oldest);
      revokeUrl(gone.url);
    }
  }

  async function fetchClip(
    text: string,
    voiceId: string | undefined,
    timer: ReturnType<typeof timed>,
  ): Promise<VoiceClip> {
    const data = await post(
      "/api/voice/speak",
      voiceId ? { text, voiceId } : { text },
      SPEAK_TIMEOUT_MS,
      undefined,
      timer,
    );
    const { audio, mediaType, alignment } = data;
    if (
      typeof audio !== "string" ||
      !isRecord(alignment) ||
      !Array.isArray(alignment.chars) ||
      !alignment.chars.every((c) => typeof c === "string") ||
      !isNumbers(alignment.starts) ||
      !isNumbers(alignment.ends)
    )
      throw new VoiceRequestError(
        "The voice service sent an unusable reply.",
        "voice-failed",
        200,
      );
    const type =
      typeof mediaType === "string" && mediaType ? mediaType : "audio/mpeg";
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(audio);
    } catch {
      throw new VoiceRequestError(
        "The voice service sent unusable audio.",
        "voice-failed",
        200,
      );
    }
    const clip: VoiceClip = {
      url: createUrl(new Blob([bytes as BlobPart], { type })),
      alignment: {
        chars: alignment.chars as string[],
        starts: alignment.starts,
        ends: alignment.ends,
      },
      mediaType: type,
    };
    remember(clipKey(text, voiceId), clip);
    return clip;
  }

  return {
    status(force = false) {
      if (statusAnswer && !force) return statusAnswer;
      const timer = timed(10_000);
      const answer = (async (): Promise<Status> => {
        try {
          const response = await doFetch("/api/voice/status", {
            signal: timer.signal,
          });
          const data: unknown = await response.json();
          if (
            !response.ok ||
            !isRecord(data) ||
            typeof data.available !== "boolean"
          )
            return { available: false, reason: "error" };
          if (data.available)
            return {
              available: true,
              ...(typeof data.voiceId === "string"
                ? { voiceId: data.voiceId }
                : {}),
            };
          return {
            available: false,
            reason: typeof data.reason === "string" ? data.reason : "error",
          };
        } catch {
          return { available: false, reason: "error" };
        } finally {
          timer.done();
        }
      })();
      statusAnswer = answer;
      return answer;
    },

    /**
     * A voice for a new class, drawn at random by the relay from the
     * ElevenLabs voice library: of the chosen gender unless the choice is
     * any, and none of `avoid` (the voice of the class before). Rejects when
     * no voice could be drawn; the class is then spoken in the default voice.
     */
    async draw(
      choice: VoiceChoice,
      avoid: string[] = [],
      signal?: AbortSignal,
    ): Promise<DrawnVoice> {
      const data = await post(
        "/api/voice/draw",
        { ...(choice === "any" ? {} : { gender: choice }), avoid },
        DRAW_TIMEOUT_MS,
        signal,
      );
      const { voiceId, gender } = data;
      if (
        typeof voiceId !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(voiceId) ||
        (gender !== "female" && gender !== "male" && gender !== "neutral")
      )
        throw new VoiceRequestError(
          "The voice service sent an unusable reply.",
          "voice-failed",
          200,
        );
      return { voiceId, gender };
    },

    /** Speaks `text`, in the class's drawn voice `voiceId` when one is given,
     * otherwise in the relay's default voice. */
    async speak(
      text: string,
      signal?: AbortSignal,
      voiceId?: string,
    ): Promise<VoiceClip> {
      if (signal?.aborted) throw abortError();
      const key = clipKey(text, voiceId);
      const hit = clips.get(key);
      if (hit) {
        clips.delete(key);
        clips.set(key, hit);
        return hit;
      }
      let flight = flights.get(key);
      if (!flight) {
        const timer = timed(SPEAK_TIMEOUT_MS);
        const started = generation;
        const promise = fetchClip(text, voiceId, timer).then(
          (clip) => {
            if (flights.get(key) === flight) flights.delete(key);
            if (started !== generation) {
              clips.delete(key);
              revokeUrl(clip.url);
            }
            return clip;
          },
          (error: unknown) => {
            if (flights.get(key) === flight) flights.delete(key);
            throw error;
          },
        );
        // Callers each handle their own copy; this one only keeps the
        // shared promise from being reported twice.
        promise.catch(() => undefined);
        flight = { promise, waiters: 0, abort: timer.abort };
        flights.set(key, flight);
      }
      const shared = flight;
      shared.waiters++;
      return new Promise<VoiceClip>((resolve, reject) => {
        const leave = () => {
          signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          leave();
          shared.waiters--;
          // The request goes on only while someone still waits for it. An
          // abandoned flight leaves the map now, so a speak that follows
          // starts a fresh request instead of joining the aborted one.
          if (shared.waiters <= 0) {
            if (flights.get(key) === shared) flights.delete(key);
            shared.abort();
          }
          reject(abortError());
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        shared.promise.then(
          (clip) => {
            if (signal?.aborted) return;
            leave();
            resolve(clip);
          },
          (error: unknown) => {
            if (signal?.aborted) return;
            leave();
            reject(error);
          },
        );
      });
    },

    async transcribe(blob: Blob, signal?: AbortSignal): Promise<string> {
      const audio = toBase64(new Uint8Array(await blob.arrayBuffer()));
      const mediaType = blob.type.split(";")[0].trim();
      const data = await post(
        "/api/voice/transcribe",
        { audio, mediaType },
        TRANSCRIBE_TIMEOUT_MS,
        signal,
      );
      if (typeof data.text !== "string")
        throw new VoiceRequestError(
          "The voice service sent an unusable reply.",
          "voice-failed",
          200,
        );
      return data.text;
    },

    dispose() {
      generation++;
      for (const clip of clips.values()) revokeUrl(clip.url);
      clips.clear();
    },
  };
}

export type VoiceClient = ReturnType<typeof createVoiceClient>;
