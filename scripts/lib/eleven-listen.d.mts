export const LISTEN_MODEL: "scribe_v2_realtime";
/** 16 kHz mono signed 16-bit little-endian PCM. */
export const LISTEN_SAMPLE_RATE: 16000;

export interface ListenOptions {
  /** From asking for a socket to the service's `session_started`. */
  connectMs: number;
  /** From a commit to its transcript. */
  finalMs: number;
  /** Silence is sent after this long without a message to the service. */
  keepAliveMs: number;
  keepAliveBytes: number;
  /** A commit is padded with silence up to this much uncommitted audio. */
  minCommitBytes: number;
  /** The most audio in one message to the service. */
  frameBytes: number;
  /** Audio kept while a socket is being reopened. */
  queueBytes: number;
  /** Reopenings in a row that may fail before the listener closes. */
  reconnects: number;
}
export const LISTEN_DEFAULTS: Readonly<ListenOptions>;

export const KEYTERM_LIMITS: Readonly<{
  defaultTerms: 50;
  maxTerms: 100;
  maxChars: 1000;
  maxTermChars: 50;
  maxTermWords: 5;
}>;
/** The keyterm list for a lesson or section, from plain text arguments. */
export function buildKeyterms(args?: {
  title?: string;
  text?: string;
  terms?: readonly string[];
  max?: number;
}): string[];

export type ListenErrorCode =
  /** No key in the keychain, or the keychain could not be read. */
  | "listen-unavailable"
  /** The service refused the key, the account's terms or the request. */
  | "listen-refused"
  | "listen-quota"
  /** The service is rate limiting or at capacity. */
  | "listen-busy"
  /** No socket could be opened (network, timeout). */
  | "listen-failed"
  /** An open socket was lost, or a transcript did not arrive. */
  | "listen-dropped"
  /** The caller reported that part of a recording never arrived. */
  | "listen-gap";

export class ListenError extends Error {
  constructor(code: ListenErrorCode, reason?: string);
  code: ListenErrorCode;
  status: number;
  /** The service's error type, or this module's own word for the cause. */
  reason?: string;
}

/** What a listener reports. Text appears in `partial` and `final` only. */
export type ListenEvent =
  | { partial: { utterance: number; text: string } }
  | { final: { utterance: number; text: string } }
  | {
      error: {
        utterance: number;
        code: ListenErrorCode;
        reason: string;
        message: string;
      };
    }
  | { closed: { code: ListenErrorCode; reason: string } };

/** Counts for the usage log: never any text. */
export interface ListenStats {
  /** Seconds of the learner's audio sent to the service. */
  audioSeconds: number;
  /** Seconds of silence this module added (keep-alive, commit padding). */
  paddingSeconds: number;
  utterances: number;
  finals: number;
  failed: number;
  sockets: number;
  /** The first socket's time to `session_started`. */
  connectMs: number | null;
  /** Mean time from a commit to its transcript. */
  finalMs: number | null;
}

export interface Listener {
  /** False when the audio was not taken (closed, or the utterance ended). */
  audio(utterance: number, audio: Buffer): boolean;
  /** False when `utterance` is not the one being sent. */
  commit(utterance: number): boolean;
  /** Reports everything in flight, and `through`, as lost with `code`. */
  fail(code: ListenErrorCode, through?: number): void;
  close(): void;
  /** Biases recognition towards these terms (kept within the limits);
   * returns the list kept. */
  updateKeyterms(list: readonly string[]): string[];
  readonly closed: boolean;
  stats(): ListenStats;
}

export interface ElevenListen {
  /** Resolves once the service has started a session; rejects with a
   * `ListenError` when it cannot. */
  open(options?: { onEvent?: (event: ListenEvent) => void }): Promise<Listener>;
}

export function createElevenListen(options?: {
  /** Must accept `(url, {headers})`, as Node's own WebSocket does. */
  WebSocket?: new (url: string, options?: any) => any;
  readKey?: () => Promise<string>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (id: any) => void;
  options?: Partial<ListenOptions>;
}): ElevenListen;
