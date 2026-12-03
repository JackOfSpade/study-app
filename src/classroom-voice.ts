/**
 * Browser side of the classroom's voice: a client for the relay's
 * `/api/voice/*` routes (docs/CLASSROOM.md, "Wire formats") and a microphone
 * recorder. Plain `fetch`, not `bridgeRequest`. Messages never carry a
 * response body other than the relay's own `error` field.
 */
import type { Alignment } from "./classroom-types";
import { isRecord } from "./records";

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
  const flights = new Map<
    string,
    { promise: Promise<VoiceClip>; waiters: number; abort: () => void }
  >();
  let statusAnswer: Promise<{
    available: boolean;
    reason?: string;
    voiceId?: string;
  }>;
  let generation = 0;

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
      } catch (error) {
        if (timer.timedOut())
          throw new VoiceRequestError(
            "The voice service took too long.",
            "voice-timeout",
            0,
          );
        if (timer.signal.aborted) throw abortError();
        void error;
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

  function remember(text: string, clip: VoiceClip) {
    clips.set(text, clip);
    while (clips.size > cacheSize) {
      const oldest = clips.keys().next().value as string;
      const gone = clips.get(oldest)!;
      clips.delete(oldest);
      revokeUrl(gone.url);
    }
  }

  async function fetchClip(
    text: string,
    timer: ReturnType<typeof timed>,
  ): Promise<VoiceClip> {
    const data = await post(
      "/api/voice/speak",
      { text },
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
    remember(text, clip);
    return clip;
  }

  return {
    status(force = false) {
      if (statusAnswer && !force) return statusAnswer;
      const timer = timed(10_000);
      const answer = (async () => {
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

    async speak(text: string, signal?: AbortSignal): Promise<VoiceClip> {
      if (signal?.aborted) throw abortError();
      const hit = clips.get(text);
      if (hit) {
        clips.delete(text);
        clips.set(text, hit);
        return hit;
      }
      let flight = flights.get(text);
      if (!flight) {
        const timer = timed(SPEAK_TIMEOUT_MS);
        const started = generation;
        const promise = fetchClip(text, timer).then(
          (clip) => {
            flights.delete(text);
            if (started !== generation) {
              clips.delete(text);
              revokeUrl(clip.url);
            }
            return clip;
          },
          (error: unknown) => {
            flights.delete(text);
            throw error;
          },
        );
        // Callers each handle their own copy; this one only keeps the
        // shared promise from being reported twice.
        promise.catch(() => undefined);
        flight = { promise, waiters: 0, abort: timer.abort };
        flights.set(text, flight);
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
          // The request goes on only while someone still waits for it.
          if (shared.waiters <= 0) shared.abort();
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

const RECORDER_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
];

export function createRecorder(
  deps: {
    getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
    MediaRecorder?: typeof MediaRecorder;
    maxMs?: number;
  } = {},
) {
  const maxMs = deps.maxMs ?? 90_000;
  const recorderClass = () =>
    deps.MediaRecorder ??
    (typeof MediaRecorder === "undefined" ? undefined : MediaRecorder);
  const media = () =>
    deps.getUserMedia ??
    (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia
      ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
      : undefined);
  interface Session {
    recorder: MediaRecorder;
    stream: MediaStream;
    chunks: Blob[];
    timer: ReturnType<typeof setTimeout>;
    done: Promise<Blob>;
    stopping: boolean;
    released: boolean;
    finish: (blob: Blob) => void;
    fail: (error: Error) => void;
  }
  let session: Session | undefined;
  let attempt = 0;

  const release = (s: Session) => {
    clearTimeout(s.timer);
    if (s.released) return;
    s.released = true;
    for (const track of s.stream.getTracks()) track.stop();
  };

  return {
    supported(): boolean {
      return recorderClass() !== undefined && media() !== undefined;
    },

    async start(): Promise<void> {
      if (session) return;
      const Recorder = recorderClass();
      const getUserMedia = media();
      if (!Recorder || !getUserMedia)
        throw new Error("Recording is not supported in this browser.");
      const mine = ++attempt;
      const stream = await getUserMedia({ audio: true });
      if (mine !== attempt || session) {
        for (const track of stream.getTracks()) track.stop();
        if (session) return;
        throw new Error("Recording was cancelled.");
      }
      const mimeType =
        typeof Recorder.isTypeSupported === "function"
          ? RECORDER_TYPES.find((t) => Recorder.isTypeSupported(t))
          : undefined;
      let recorder: MediaRecorder;
      try {
        recorder = mimeType
          ? new Recorder(stream, { mimeType })
          : new Recorder(stream);
      } catch (error) {
        for (const track of stream.getTracks()) track.stop();
        throw error;
      }
      let finish!: (blob: Blob) => void;
      let fail!: (error: Error) => void;
      const done = new Promise<Blob>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      done.catch(() => undefined);
      const s: Session = {
        recorder,
        stream,
        chunks: [],
        timer: setTimeout(() => {
          s.stopping = true;
          if (recorder.state !== "inactive") recorder.stop();
        }, maxMs),
        done,
        stopping: false,
        released: false,
        finish,
        fail,
      };
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) s.chunks.push(event.data);
      };
      recorder.onstop = () => {
        release(s);
        const type = (recorder.mimeType || mimeType || "audio/webm")
          .split(";")[0]
          .trim();
        s.finish(new Blob(s.chunks, { type }));
      };
      session = s;
      try {
        recorder.start();
      } catch (error) {
        release(s);
        session = undefined;
        throw error;
      }
    },

    async stop(): Promise<Blob> {
      const s = session;
      if (!s) throw new Error("Not recording.");
      s.stopping = true;
      if (s.recorder.state !== "inactive") s.recorder.stop();
      try {
        return await s.done;
      } finally {
        release(s);
        if (session === s) session = undefined;
      }
    },

    cancel(): void {
      attempt++;
      const s = session;
      if (!s) return;
      session = undefined;
      s.recorder.ondataavailable = null;
      s.recorder.onstop = null;
      release(s);
      if (s.recorder.state !== "inactive") s.recorder.stop();
      s.fail(new Error("Recording was cancelled."));
    },

    recording(): boolean {
      return session !== undefined && !session.stopping;
    },
  };
}
