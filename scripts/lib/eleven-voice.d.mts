export const KEYCHAIN_SERVICE: "infinite-canvas-elevenlabs-api-key";
export const TTS_MODEL: "eleven_v4_turbo";
export const SCRIBE_MODEL: "scribe_v2";
export const MS_PER_WORD: 390;
export const DEFAULT_STABILITY: 0.55;
export const DEFAULT_SIMILARITY: 0.75;
export const DEFAULT_SPEED: 0.95;

export type VoiceErrorCode =
  | "voice-unavailable"
  | "voice-quota"
  | "voice-library-unavailable"
  | "bad-input"
  | "voice-failed";

export class VoiceError extends Error {
  constructor(code: VoiceErrorCode, message?: string, reason?: string);
  code: VoiceErrorCode;
  status: number;
  reason?: string;
}

/** A voice drawn for a class. */
export interface DrawnVoice {
  voiceId: string;
  gender: "female" | "male" | "neutral";
}

export type VoiceStatus =
  | { available: true; voiceId: string }
  | {
      available: false;
      reason: "no-key" | "keychain-error" | "no-voice" | "error";
    };

export interface SpeakResult {
  audio: string;
  mediaType: "audio/mpeg";
  alignment: { chars: string[]; starts: number[]; ends: number[] };
}

export interface ElevenVoice {
  status(): Promise<VoiceStatus>;
  draw(options?: {
    gender?: "female" | "male";
    avoid?: string[];
    signal?: AbortSignal;
  }): Promise<DrawnVoice>;
  speak(
    text: string,
    options?: { signal?: AbortSignal; voiceId?: string },
  ): Promise<SpeakResult>;
  transcribe(
    input: { audio: Buffer; mediaType: string },
    options?: { signal?: AbortSignal },
  ): Promise<{ text: string }>;
}

export function readElevenLabsKey(options?: {
  execFile?: (...args: any[]) => any;
  user?: string;
  signal?: AbortSignal;
}): Promise<string>;

export function createElevenVoice(options?: {
  fetch?: (url: string, init?: any) => Promise<any>;
  readKey?: () => Promise<string>;
  env?: Record<string, string | undefined>;
  cacheSize?: number;
  now?: () => number;
  random?: () => number;
  /** Speak one discarded "Hi." in a newly drawn voice; on unless false. */
  warmUp?: boolean;
}): ElevenVoice;

export const TTS_INACTIVITY_TIMEOUT_S: 180;
export const TTS_KEEPALIVE_MS: 15000;
/** JSON of the single-space keep-alive message of a TTS socket. */
export const TTS_KEEPALIVE_MESSAGE: string;
export function ttsSocketQuery(): string;

export interface AlignmentChunk {
  chars: string[];
  startsMs: number[];
  durationsMs: number[];
  isFinal: boolean;
}
/** One streamed chunk, camelCase or snake_case fields. */
export function readAlignmentChunk(raw: unknown): AlignmentChunk | undefined;
export function createAlignmentAccumulator(): {
  add(raw: unknown): boolean;
  readonly offsetMs: number;
  readonly done: boolean;
  alignment(): { chars: string[]; starts: number[]; ends: number[] };
};
export function charsSpokenBy(
  alignment: { chars: string[]; ends: number[] },
  seconds: number,
): number;
