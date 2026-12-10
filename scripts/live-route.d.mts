import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReplyTag } from "./lib/reply-stream.mjs";
import type {
  WarmSession,
  WarmSessionOptions,
  WarmUsage,
} from "./lib/warm-session.mjs";

export type LiveRole = "tutor" | "opener";
export type LiveModel = "opus" | "sonnet";
export type LiveEffort = "low" | "medium" | "high" | "xhigh";

export const LIVE_TUTOR_PROFILE: Readonly<{
  model: LiveModel;
  effort: LiveEffort;
}>;
export const LIVE_OPENER_PROFILE: Readonly<{
  model: LiveModel;
  effort: LiveEffort;
}>;
export const LIVE_OPERATIONS: Readonly<Record<LiveRole, string>>;
export const LIVE_MODELS: readonly LiveModel[];

export interface LiveLimits {
  /** Open sessions at once, all of one class: an open for another class
   * closes the sessions of the one before it. */
  sessions: number;
  /** A session with no turn and no heartbeat for this long is closed. */
  idleMs: number;
  instructionsBytes: number;
  noteBytes: number;
  spokenBytes: number;
  /** How long the id of a session closed by a newer class is remembered. */
  replacedMs: number;
  /** How many such ids are remembered at most (the oldest go first). */
  replaced: number;
}
export const LIVE_LIMITS: Readonly<LiveLimits>;

/** Codes the route itself refuses with; a session's own failures keep the
 * warm session's and the gateway's codes (`WARM_*`, `CLAUDE_*`).
 * `LIVE_REPLACED` (410): the session was closed because a newer class (or
 * the same class in another window) opened one; answered for
 * `LIVE_LIMITS.replacedMs` after that. `LIVE_NO_SESSION` (404): the route
 * does not know the session (idle limit, relay restart, never opened). */
export type LiveRouteErrorCode =
  | "LIVE_BAD_INPUT"
  | "LIVE_NO_SESSION"
  | "LIVE_REPLACED"
  | "LIVE_FULL"
  | "LIVE_BUSY"
  | "LIVE_FAILED";

/** One line of a turn's NDJSON stream. */
export type LiveTurnLine =
  | { say: { text: string; tags: ReplyTag[] } }
  | { tag: ReplyTag }
  | { unknown: string }
  | { done: LiveTurnDone }
  | { error: { code: string; message: string } };

export interface LiveTurnDone {
  /** From the turn request's arrival to this line. */
  ms: number;
  /** From the turn request's arrival to its first whole sentence. */
  firstSayMs: number | null;
  aborted: boolean;
  /** Null for an aborted turn: its real spend is only known once the reply
   * has been stopped or has drained, and goes to the usage log then. */
  usage: WarmUsage | null;
  costUsd: number | null;
}

/** A usage-log row in the gateway's row shape: never any text. */
export interface LiveUsageRow {
  v: 1;
  at: string;
  operation: string;
  /** Always a first try, in the log's sense (1 or more is a correction turn). */
  attempt: 0;
  alias: string;
  effort: string;
  model: string | null;
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  numTurns: null;
  durationMs: number | null;
  apiDurationMs: null;
  firstTextMs: number | null;
  firstSayMs: number | null;
  /** "open" and "restart" are READY handshakes. */
  mode: "open" | "restart" | "turn";
  /** Only on an "open" that was given `spoken`: the handshake also read what
   * a class already under way had said. */
  resumed?: true;
  /** Only on a turn the learner interrupted. */
  aborted?: true;
  /** "accepted" (an interrupted turn included, whether its reply was stopped,
   * which leaves a cost and null token counts, or read to its end),
   * "aborted" (interrupted, and the session ended before the reply did), or
   * a failure code in lower-kebab form without its family prefix
   * ("turn-idle", "session-exited"). */
  outcome: string;
}

export interface LiveRouteOptions {
  /** Makes one warm session; `createWarmSession` unless a test injects fakes. */
  createSession?: (
    options: Pick<
      WarmSessionOptions,
      "model" | "effort" | "instructions" | "onLog"
    >,
  ) => WarmSession;
  /** The usage file's path, or a function given each row. */
  usageLog?: string | ((row: LiveUsageRow) => void);
  limits?: Partial<LiveLimits>;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => any;
  clearTimer?: (id: any) => void;
}

export interface LiveRoute {
  /** Resolves true when the request was one of the live paths. */
  route(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** How many sessions are open or starting. */
  busy(): number;
  closeAll(): void;
}

export function createLiveRoute(options?: LiveRouteOptions): LiveRoute;
