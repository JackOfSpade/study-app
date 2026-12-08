export const KEYCHAIN_SERVICE: "infinite-canvas-elevenlabs-api-key";
export const TTS_MODEL: "eleven_v4_turbo";
export const SCRIBE_MODEL: "scribe_v2";
export const MS_PER_WORD: 390;
export const DEFAULT_STABILITY: 0.55;
export const DEFAULT_SIMILARITY: 0.75;
export const DEFAULT_SPEED: 0.95;

export type VoiceErrorCode =
  "voice-unavailable" | "voice-quota" | "bad-input" | "voice-failed";

export class VoiceError extends Error {
  constructor(code: VoiceErrorCode, message?: string, reason?: string);
  code: VoiceErrorCode;
  status: number;
  reason?: string;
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
  speak(text: string, options?: { signal?: AbortSignal }): Promise<SpeakResult>;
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
}): ElevenVoice;
