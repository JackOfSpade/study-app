import { isRecord } from "./records";
import type {
  LiveEffort,
  LiveModel,
  LiveRole,
  LiveRouteErrorCode,
  LiveTurnDone,
} from "../scripts/live-route.mjs";
import type { ReplyTag } from "../scripts/lib/reply-stream.mjs";

/** Transport for the live class only (scripts/live-route.mjs): what a turn
 * means, and what to do when one fails, belongs to the class controller. */

export type {
  LiveEffort,
  LiveModel,
  LiveRole,
  LiveRouteErrorCode,
  LiveTurnDone,
  ReplyTag,
};

/** One event of a turn's reply, in the order the tutor wrote it. */
export type LiveEvent =
  | { type: "say"; text: string; tags: ReplyTag[] }
  | { type: "tag"; tag: ReplyTag }
  | { type: "unknown"; raw: string };

/** Codes this client adds to the bridge's own (`LIVE_*`, `WARM_*`,
 * `CLAUDE_*`): the relay could not be reached, a turn's stream stopped before
 * its last line, or a reply was not in the agreed shape. */
export type LiveClientCode = "LIVE_UNREACHABLE" | "LIVE_CUT" | "LIVE_MALFORMED";

const MESSAGES: Record<LiveClientCode, string> = {
  LIVE_UNREACHABLE: "The study relay could not be reached.",
  LIVE_CUT: "The reply stopped before it was finished.",
  LIVE_MALFORMED: "The study relay sent a reply that could not be read.",
};

/** A session's call was refused because a newer class, or this class in
 * another window, opened its own sessions and the relay closed this one.
 * Reconnecting would only take the class back from the newer one. */
export const LIVE_REPLACED: LiveRouteErrorCode = "LIVE_REPLACED";
/** The relay does not know the session: it closed it after 90 s without a
 * turn or a beat, it restarted, or the session was never opened. The class
 * can be reopened from what was said (`openLive` with `spoken`). */
export const LIVE_NO_SESSION: LiveRouteErrorCode = "LIVE_NO_SESSION";

/** A failed live request. `code` says what happened (one of the relay's
 * codes, such as LIVE_REPLACED or LIVE_NO_SESSION, or one of this file's);
 * the message is fixed text from the bridge or from this file, never the
 * tutor's or learner's. */
export class LiveError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly status?: number,
  ) {
    super(message ?? MESSAGES[code as LiveClientCode] ?? "Live class failed");
  }
}

/** Opening reads the whole plan before it answers READY (the bridge allows
 * the handshake 90 s of silence). */
const OPEN_TIMEOUT_MS = 180_000;
/** The bridge gives a silent turn up after 20 s (WARM_TURN_IDLE; the session
 * then needs `restartLive`); this only ends a turn whose connection hangs
 * without closing. */
const TURN_TIMEOUT_MS = 10 * 60_000;
const SMALL_TIMEOUT_MS = 10_000;

interface PostOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /** Lets the request outlive a page that is closing. */
  keepalive?: boolean;
}

/** POSTs JSON to a live path. A caller's own cancellation is rethrown as it
 * is (the caller knows why); every other failure to connect is
 * LIVE_UNREACHABLE. */
async function post(path: string, body: unknown, options: PostOptions) {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  try {
    return await fetch(`/api/live/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: options.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout,
      ...(options.keepalive ? { keepalive: true } : {}),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new LiveError("LIVE_UNREACHABLE");
  }
}

/** A refusal's `{error, code}` body; a proxy's plain-text error still gets a
 * code so callers never branch on wording. */
async function refusal(r: Response): Promise<LiveError> {
  let data: unknown;
  try {
    data = JSON.parse(await r.text());
  } catch {
    // Not JSON: the app server or a proxy answered, not the live route.
  }
  if (isRecord(data)) {
    // A turn's stream reports failures as {error: {code, message}}; every
    // other reply as {error: message, code}.
    const nested = isRecord(data.error) ? data.error : undefined;
    const code = nested?.code ?? data.code;
    const message = nested?.message ?? data.error;
    if (typeof code === "string")
      return new LiveError(
        code,
        typeof message === "string" ? message : undefined,
        r.status,
      );
  }
  // 502-504 without a code is the app server saying the relay is away.
  return new LiveError(
    r.status >= 502 && r.status <= 504 ? "LIVE_UNREACHABLE" : "LIVE_MALFORMED",
    undefined,
    r.status,
  );
}

async function json(r: Response, signal?: AbortSignal) {
  if (!r.ok) throw await refusal(r);
  let data: unknown;
  try {
    data = await r.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new LiveError("LIVE_MALFORMED");
  }
  if (!isRecord(data)) throw new LiveError("LIVE_MALFORMED");
  return data;
}

export interface LiveOpenRequest {
  /** Sending the same id again joins the session it already started. */
  requestId: string;
  /** The same for both of a class's sessions (tutor and opener). An open
   * for a new class closes whatever an earlier class left on the bridge, so
   * a reload mid-class is never refused by its own leftovers. */
  classId: string;
  role: LiveRole;
  /** Omitted: the bridge's setting for the role. */
  model?: LiveModel;
  effort?: LiveEffort;
  instructions: string;
  /** For a class that was already under way (the page went away and came
   * back): the record of what was said aloud, as `restartLive` takes it. The
   * session reads it with the instructions, so resuming is one handshake.
   * Omitted or blank: a class from its start. */
  spoken?: string;
}

export interface LiveSession {
  sessionId: string;
  /** How long the session took to answer READY. */
  ms: number;
}

function session(data: Record<string, unknown>): LiveSession {
  if (typeof data.sessionId !== "string" || typeof data.ms !== "number")
    throw new LiveError("LIVE_MALFORMED");
  return { sessionId: data.sessionId, ms: data.ms };
}

/** Starts a warm session and resolves once it has read its instructions.
 * Cancelling `signal` while it waits stops the session being prepared. */
export async function openLive(
  request: LiveOpenRequest,
  signal?: AbortSignal,
): Promise<LiveSession> {
  try {
    const r = await post("open", request, {
      signal,
      timeoutMs: OPEN_TIMEOUT_MS,
    });
    return session(await json(r, signal));
  } catch (error) {
    // The bridge may have answered just before the cancel: that session is
    // ready, nobody knows its id, and it would hold a place until the idle
    // limit. Its request id is the one name this side has for it.
    if (signal?.aborted)
      void post(
        "close",
        { requestId: request.requestId },
        { timeoutMs: SMALL_TIMEOUT_MS, keepalive: true },
      ).catch(() => {});
    throw error;
  }
}

const isTag = (value: unknown): value is ReplyTag =>
  isRecord(value) &&
  typeof value.name === "string" &&
  typeof value.at === "number" &&
  isRecord(value.attrs) &&
  Object.values(value.attrs).every((v) => typeof v === "string") &&
  (value.body === undefined || typeof value.body === "string");

const numberOrNull = (value: unknown): value is number | null =>
  value === null || typeof value === "number";

function done(value: Record<string, unknown>): LiveTurnDone {
  const usage = value.usage;
  if (
    typeof value.ms !== "number" ||
    !numberOrNull(value.firstSayMs) ||
    typeof value.aborted !== "boolean" ||
    !numberOrNull(value.costUsd) ||
    !(usage === null || isRecord(usage))
  )
    throw new LiveError("LIVE_MALFORMED");
  const count = (key: string) => {
    const n = (usage as Record<string, unknown>)[key];
    return typeof n === "number" ? n : null;
  };
  return {
    ms: value.ms,
    firstSayMs: value.firstSayMs,
    aborted: value.aborted,
    usage:
      usage === null
        ? null
        : {
            inputTokens: count("inputTokens"),
            outputTokens: count("outputTokens"),
            cacheReadTokens: count("cacheReadTokens"),
            cacheWriteTokens: count("cacheWriteTokens"),
          },
    costUsd: value.costUsd,
  };
}

/** One stream line: the turn's end, or undefined after an event line. */
function turnLine(
  line: string,
  onEvent: (event: LiveEvent) => void,
): LiveTurnDone | undefined {
  // Blank keep-alive lines carry nothing.
  if (!line.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new LiveError("LIVE_MALFORMED");
  }
  if (!isRecord(value)) throw new LiveError("LIVE_MALFORMED");
  if (isRecord(value.done)) return done(value.done);
  if (isRecord(value.error)) {
    const { code, message } = value.error;
    if (typeof code !== "string") throw new LiveError("LIVE_MALFORMED");
    throw new LiveError(
      code,
      typeof message === "string" ? message : undefined,
    );
  }
  if (isRecord(value.say)) {
    const { text, tags } = value.say;
    if (typeof text !== "string" || !Array.isArray(tags) || !tags.every(isTag))
      throw new LiveError("LIVE_MALFORMED");
    onEvent({ type: "say", text, tags });
  } else if (value.tag !== undefined) {
    if (!isTag(value.tag)) throw new LiveError("LIVE_MALFORMED");
    onEvent({ type: "tag", tag: value.tag });
  } else if (typeof value.unknown === "string")
    onEvent({ type: "unknown", raw: value.unknown });
  // A line of a kind this build does not know is skipped, so the bridge can
  // add kinds without breaking an open page.
  return undefined;
}

export interface LiveTurnOptions {
  /** Each sentence, tag or unreadable tag as it arrives. A throw from here
   * ends the turn: a class that cannot place an event must not carry on as
   * if it had. */
  onEvent: (event: LiveEvent) => void;
  /** Cancelling ends the turn on the bridge too (it sees the page stop
   * listening) and rejects with the signal's own reason. */
  signal?: AbortSignal;
}

/**
 * Sends one turn note and delivers the reply's events in order. Resolves with
 * the turn's measurements once its last line has arrived; rejects with a
 * LiveError (LIVE_CUT when the stream stopped early) or, when `signal` was
 * cancelled, with that cancellation.
 */
export async function liveTurn(
  sessionId: string,
  note: string,
  options: LiveTurnOptions,
): Promise<LiveTurnDone> {
  const { signal, onEvent } = options;
  const r = await post(
    "turn",
    { sessionId, note },
    { signal, timeoutMs: TURN_TIMEOUT_MS },
  );
  if (!r.ok) throw await refusal(r);
  if (!r.body) throw new LiveError("LIVE_MALFORMED");
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new LiveError("LIVE_CUT");
      }
      if (chunk.done) {
        // The bridge ends every line with a newline, so leftover text is a
        // line that was cut off, not one to act on.
        if (signal?.aborted) throw signal.reason;
        throw new LiveError("LIVE_CUT");
      }
      buffer += chunk.value;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        // Nothing that arrives after the caller cancelled is delivered.
        if (signal?.aborted) throw signal.reason;
        const end = turnLine(line, onEvent);
        if (end) return end;
      }
    }
  } finally {
    // The last line or an error ends the exchange: never leave it open.
    void reader.cancel().catch(() => {});
  }
}

/** Stops the session's running turn, if any, without closing the stream
 * from this side; resolves to whether a turn was running. */
export async function abortLive(sessionId: string): Promise<boolean> {
  const r = await post("abort", { sessionId }, { timeoutMs: SMALL_TIMEOUT_MS });
  return (await json(r)).aborted === true;
}

/** Replaces a failed session's process with a new one that has read the
 * instructions and `spoken`, the record of what was actually said aloud. */
export async function restartLive(
  sessionId: string,
  spoken: string,
  signal?: AbortSignal,
): Promise<LiveSession> {
  const r = await post(
    "restart",
    { sessionId, spoken },
    { signal, timeoutMs: OPEN_TIMEOUT_MS },
  );
  return session(await json(r, signal));
}

/** Ends the session. Safe to call as the page goes away, and for a session
 * that is already closed (resolves false). */
export async function closeLive(sessionId: string): Promise<boolean> {
  const r = await post(
    "close",
    { sessionId },
    { timeoutMs: SMALL_TIMEOUT_MS, keepalive: true },
  );
  return (await json(r)).closed === true;
}

/** Tells the bridge the page is still there; without a turn or a beat for
 * 90 s the session is closed. Rejects LIVE_NO_SESSION once it has been, and
 * LIVE_REPLACED when a newer class closed it. */
export async function beatLive(sessionId: string): Promise<void> {
  const r = await post("beat", { sessionId }, { timeoutMs: SMALL_TIMEOUT_MS });
  await json(r);
}
