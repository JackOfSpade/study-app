export const WARM_SYSTEM: string;
export const TRANSCRIPT_HEADING: "CONVERSATION SO FAR";
export const READY_REPLY: "READY";

export type WarmSessionErrorCode =
  | "WARM_BAD_CONFIG"
  | "WARM_BAD_INPUT"
  | "WARM_BAD_STATE"
  | "WARM_NOT_READY"
  | "WARM_TURN_IDLE"
  | "WARM_SESSION_EXITED"
  | "WARM_SESSION_FAILED"
  | "WARM_SESSION_CLOSED"
  | "WARM_SESSION_RESTARTED"
  | "WARM_TOOL_USE"
  | "WARM_INVALID_OUTPUT"
  | "WARM_WRONG_MODEL"
  | "WARM_OUTPUT_LIMIT"
  | "WARM_WRITE_FAILED"
  | "WARM_TURN_FAILED";

/** A live-session failure with a fixed message (never learner, tutor or CLI
 * text). A session can also reject with the gateway's own coded errors:
 * `CLAUDE_CLI_MISSING`, `CLAUDE_USAGE_LIMIT` and `CLAUDE_NOT_SIGNED_IN`. */
export class WarmSessionError extends Error {
  constructor(code: WarmSessionErrorCode, message?: string);
  code: WarmSessionErrorCode;
  /** On `WARM_SESSION_FAILED`: the failure that ended the session. */
  cause?: unknown;
}

export type WarmSessionState =
  "new" | "starting" | "ready" | "busy" | "closed" | "failed";

/** Token counts as the usage log names them; a count the CLI left out is null. */
export interface WarmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export interface WarmTurnResult {
  /** The whole reply; for an aborted turn, only what arrived before the abort. */
  text: string;
  /** Null when the turn was aborted before it was sent, when the session
   * died while it drained, and when the turn was interrupted (the CLI reports
   * no token counts for a reply it stopped, only the cost). */
  usage: WarmUsage | null;
  /** This turn's share of the session's running cost. */
  costUsd: number | null;
  /** From the moment the turn was sent (not queued) to its first text. */
  firstDeltaMs: number | null;
  /** From the moment the turn was sent to its end; an aborted turn ends when
   * the CLI has stopped it or, failing that, when its reply has drained. */
  durationMs: number;
  /** The model id the CLI reported, when it did. */
  model: string | null;
  aborted: boolean;
  /** The CLI stopped the reply when asked (only ever true with `aborted`).
   * False for an aborted turn whose reply was read to its end instead. */
  interrupted: boolean;
}

/** Counts, timings and codes only: never prompt or reply text. */
export type WarmLogEntry =
  | { event: "spawn"; model: string; effort: string }
  | { event: "ready"; ms: number; costUsd: number | null; model: string | null }
  | {
      event: "turn";
      outcome: "done" | "aborted" | "idle" | string;
      durationMs: number;
      firstDeltaMs?: number | null;
      costUsd?: number | null;
      usage?: WarmUsage | null;
      model?: string | null;
      /** Only on an aborted turn the CLI stopped when asked. */
      interrupted?: true;
    }
  | { event: "failed"; code: string }
  | { event: "restart" }
  | { event: "closed" };

export interface WarmSessionOptions {
  /** The Claude binary; found the way the gateway finds it when omitted. */
  command?: string;
  /** An alias (`opus`, `sonnet`) or a model id; the CLI must report a model
   * whose id contains it. */
  model: string;
  effort: "low" | "medium" | "high" | "xhigh";
  /** Sent as the first user message; they must ask for the reply `READY`. */
  instructions: string;
  env?: NodeJS.ProcessEnv;
  spawn?: (...args: any[]) => any;
  now?: () => number;
  onLog?: (entry: WarmLogEntry) => void;
  /** A sent turn with no stream event for this long rejects `WARM_TURN_IDLE`
   * and the session is "failed": the one way on is `restart()`. */
  turnIdleMs?: number;
  /** The same watchdog for the READY handshake, which reads the whole plan. */
  startIdleMs?: number;
  /** Whether an aborted turn asks the CLI to stop its reply (a
   * `control_request` with subtype `interrupt` on stdin). Default true;
   * false reads every aborted reply to its end. */
  interrupt?: boolean;
  cwd?: string;
}

export interface WarmSession {
  /** Spawns the process and sends the instructions. Resolves when the reply
   * is exactly `READY`; anything else rejects `WARM_NOT_READY` and the
   * session is "failed". Callable once. With a transcript that is not blank
   * the first message is the one `restart` sends (`restartMessage`): a class
   * resumed after its page went away. */
  start(spokenTranscript?: string): Promise<{ ms: number }>;
  /** One user message. Queued behind a running turn. An abort never rejects:
   * a queued turn resolves at once; a sent turn is interrupted and resolves
   * when the CLI ends it (milliseconds when the interrupt takes, otherwise
   * once the reply has drained). Both resolve with `aborted: true`, and
   * `onDelta` stops at the abort. `onTextEnd` is called once when the
   * reply's text is complete, which is 1 to 3 s before the turn resolves; it
   * is not called for an aborted turn, nor by a CLI that sends no partial
   * messages. */
  turn(
    text: string,
    options?: {
      onDelta?: (delta: string) => void;
      onTextEnd?: () => void;
      signal?: AbortSignal;
    },
  ): Promise<WarmTurnResult>;
  /** Replaces the process (outstanding turns reject `WARM_SESSION_RESTARTED`)
   * and resolves once the new one answers READY to the instructions plus
   * "CONVERSATION SO FAR" and the transcript. */
  restart(spokenTranscript: string): Promise<void>;
  /** Kills the process; outstanding work rejects `WARM_SESSION_CLOSED`. */
  close(): void;
  state(): WarmSessionState;
}

export function restartMessage(
  instructions: string,
  spokenTranscript: string,
): string;

export function createWarmSession(options: WarmSessionOptions): WarmSession;
