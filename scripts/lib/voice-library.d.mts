export const SHARED_VOICES_URL: string;
export const ACCOUNT_VOICES_URL: string;
export const LIBRARY_TIER: "high_quality";
export const DRAW_ATTEMPTS: 24;

export type LibraryGender = "female" | "male" | "neutral";

export interface LibraryVoice {
  voiceId: string;
  gender: LibraryGender;
  name: string;
}

export function normalizeGender(value: unknown): LibraryGender;
export function contradictsGender(gender: string, ...texts: unknown[]): boolean;
export function isVoiceId(value: unknown): value is string;
export function libraryVoice(voice: unknown): LibraryVoice | null;

type Fetch = (url: string, init?: any) => Promise<any>;

export function listBuiltInVoices(options: {
  fetch: Fetch;
  key: string;
  signal?: AbortSignal;
}): Promise<{ voiceIds: string[]; names: string[] }>;

export function drawVoice(options: {
  fetch: Fetch;
  key: string;
  random?: () => number;
  gender?: "female" | "male" | null;
  excludeVoiceIds?: string[];
  excludeNames?: string[];
  pageSize?: number;
  maxAttempts?: number;
  pageCache?: Map<number, unknown>;
  signal?: AbortSignal;
}): Promise<LibraryVoice | undefined>;
