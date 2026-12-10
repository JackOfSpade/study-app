import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  ElevenListen,
  ListenErrorCode,
  ListenStats,
} from "./lib/eleven-listen.mjs";

export const LISTEN_OPERATION: "voice-listen";

export interface ListenLimits {
  /** Open sessions at once: an open replaces any session before it. */
  sessions: number;
  /** A session whose events nobody is reading, with no audio, commit or
   * heartbeat for this long, is closed. */
  idleMs: number;
  /** A session whose events reader went away and that no new reader attaches
   * to within this long is closed. */
  readerGoneMs: number;
  /** The most bytes in one audio request. */
  audioBytes: number;
  /** Events kept while no events request is reading. */
  backlog: number;
  /** How long a piece of an utterance that arrived early waits for the ones
   * numbered before it. */
  reorderMs: number;
  /** How many early pieces may wait. */
  held: number;
}
export const LISTEN_LIMITS: Readonly<ListenLimits>;

/** Codes a request is refused with. An open refused with any of them means
 * the page should use the batch `/api/voice/transcribe` route. */
export type ListenRouteErrorCode =
  ListenErrorCode | "bad-input" | "listen-no-session" | "listen-out-of-order";

/** Why a session ended, as its events stream's last line and its usage
 * row's outcome say it. "moved" ends only a stream that another events
 * request took over; the session itself is still open. */
export type ListenClosedCode =
  "closed" | "replaced" | "idle" | "shutdown" | "moved" | ListenErrorCode;

/** One line of the events stream. */
export type ListenEventLine =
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
  | { closed: { code: ListenClosedCode } };

/** A usage-log row in the gateway's row shape: never any text. */
export interface ListenUsageRow extends ListenStats {
  v: 1;
  /** When the session was asked for. */
  at: string;
  operation: "voice-listen";
  attempt: 0;
  alias: null;
  effort: null;
  model: "scribe_v2_realtime";
  costUsd: null;
  inputTokens: null;
  outputTokens: null;
  cacheReadTokens: null;
  cacheWriteTokens: null;
  numTurns: null;
  /** How long the session was open. */
  durationMs: number;
  apiDurationMs: null;
  firstTextMs: null;
  mode: "session";
  /** A `ListenClosedCode` other than "moved"; for a session that never
   * opened, the code its open was refused with ("error" for an uncoded
   * failure). */
  outcome: string;
}

export interface ListenRouteOptions {
  listen?: ElevenListen;
  /** The usage file's path, or a function given each row. */
  usageLog?: string | ((row: ListenUsageRow) => void);
  limits?: Partial<ListenLimits>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (id: any) => void;
}

export interface ListenRoute {
  /** Resolves true when the request was one of the listen paths. */
  route(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** How many sessions are open or opening. */
  busy(): number;
  closeAll(): void;
}

export function createListenRoute(options?: ListenRouteOptions): ListenRoute;
