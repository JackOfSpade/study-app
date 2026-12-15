/**
 * Streaming speech recognition for the live class, browser side. The mic
 * (`classroom-mic.ts`) hands over an utterance's audio while it is spoken;
 * this module posts it to the bridge's listen routes, which hold one
 * recognition socket per class, and reports the text heard so far
 * (`onPartial`) and the finished text (`onFinal`).
 *
 * What it guarantees:
 * - Audio is sent only between `beginUtterance` and `endUtterance`, so
 *   nothing is sent while nobody speaks.
 * - One utterance's audio posts arrive in order (one in flight at a time,
 *   each numbered), and the commit goes after the last of them.
 * - Every ended utterance gets exactly one `onFinal`, in the order spoken,
 *   from the stream or from the batch transcribe call, whichever answers
 *   first; the other's answer is dropped. The text is empty when nothing was
 *   recognised or both paths failed.
 * - When the session cannot open, fails, or a final does not come in time,
 *   the utterance's whole recording goes to the batch call. After a failure
 *   the session is tried again at most once a minute.
 * - `close()` (mute, page hidden, class over) ends the session, drops every
 *   utterance in flight without a final, and sends nothing afterwards.
 *
 * `live-class.ts` wires it to the class microphone.
 */
import { isRecord } from "./records";

/* The bridge contract ------------------------------------------------------
 * The paths and shapes of the listen routes (scripts/listen-route.mjs) are
 * all in LISTEN_WIRE. tests/listen-sim.test.ts runs this file against the
 * real routes. */

/** One line of the events stream, after reading. */
export type ListenWireEvent =
  | { type: "partial"; text: string; utterance?: number }
  | { type: "final"; text: string; utterance: number }
  /** With `utterance`: only that utterance was lost and the session goes
   * on. Without: the session is over. */
  | { type: "error"; code: string; utterance?: number }
  /** The session's last line. `code` "moved" means only that another
   * request took the events over; the session itself is still open. */
  | { type: "closed"; code?: string };

/** Which session to close: the open one, or (when a close overtakes an open
 * that has not answered) whatever the request id opened. */
export type ListenCloseTarget = { sessionId: string } | { requestId: string };

export const LISTEN_WIRE = {
  /** POST JSON `{requestId, classId}` -> `{sessionId, ms}`. The same
   * requestId joins the session it opened; any other open closes whatever
   * session the bridge holds (one microphone, one session). Any refusal
   * means: use the batch call. */
  openPath: "/api/listen/open",
  openBody: (requestId: string, classId: string) => ({ requestId, classId }),
  openReply: (reply: Record<string, unknown>): string | undefined =>
    typeof reply.sessionId === "string" && reply.sessionId
      ? reply.sessionId
      : undefined,

  /** POST JSON `{sessionId}` -> a newline-delimited JSON stream that stays
   * open for the session. The bridge writes `{"partial": {"utterance",
   * "text"}}`, `{"final": {"utterance", "text"}}`, `{"error": {"utterance",
   * "code", "reason", "message"}}` and, last, `{"closed": {"code"}}`. The
   * flat spelling (`{"partial": "text", "utterance": n}` and so on) is read
   * as well. An error that names an utterance lost only that utterance (the
   * bridge's errors always name one); one that names none ended the
   * session. Blank lines and lines of other kinds are skipped. */
  eventsPath: "/api/listen/events",
  eventsBody: (sessionId: string) => ({ sessionId }),
  event(line: Record<string, unknown>): ListenWireEvent | undefined {
    const number = (value: unknown) =>
      typeof value === "number" ? value : undefined;
    /** `{key: "text", utterance}` or `{key: {utterance, text}}`. */
    const spoken = (value: unknown) =>
      typeof value === "string"
        ? { text: value, utterance: number(line.utterance) }
        : isRecord(value) && typeof value.text === "string"
          ? { text: value.text, utterance: number(value.utterance) }
          : undefined;
    const partial = spoken(line.partial);
    if (partial) return { type: "partial", ...partial };
    const final = spoken(line.final);
    if (final)
      return final.utterance === undefined
        ? undefined
        : { type: "final", text: final.text, utterance: final.utterance };
    if (line.error !== undefined && line.error !== null) {
      const from = isRecord(line.error) ? line.error : line;
      return {
        type: "error",
        code: typeof from.code === "string" ? from.code : "LISTEN_STREAM_ERROR",
        utterance: number(from.utterance),
      };
    }
    if (line.closed !== undefined && line.closed !== false)
      return {
        type: "closed",
        ...(isRecord(line.closed) && typeof line.closed.code === "string"
          ? { code: line.closed.code }
          : {}),
      };
    return undefined;
  },

  /** POST, body: raw 16 kHz mono signed 16-bit little-endian PCM (at most
   * 160,000 bytes) -> `{accepted}`. The session, the utterance number
   * (rising within a session) and the piece's number within the utterance
   * (0, 1, ...) ride in the query. `accepted: false` means the utterance
   * has already ended on the bridge; an error line says so too, so the
   * reply is not read. */
  audioPath: "/api/listen/audio",
  audioQuery: (sessionId: string, utterance: number, seq: number) =>
    new URLSearchParams({
      sessionId,
      utterance: String(utterance),
      seq: String(seq),
    }).toString(),
  audioType: "application/octet-stream",

  /** POST JSON `{sessionId, utterance, pieces}`: the utterance's audio is
   * complete. `pieces` is how many audio posts it had, so the bridge applies
   * the commit after the last of them. The final follows on the events
   * stream. There is no discard: a sound to forget is committed and its
   * final ignored. */
  commitPath: "/api/listen/commit",
  commitBody: (sessionId: string, utterance: number, pieces: number) => ({
    sessionId,
    utterance,
    ...(pieces >= 1 ? { pieces } : {}),
  }),

  /** POST JSON `{sessionId, keyterms}` -> `{accepted, count}`: the terms to
   * bias recognition towards (at most 100 terms, 1,000 characters; the
   * bridge trims). Sent at each section boundary. */
  keytermsPath: "/api/listen/keyterms",
  keytermsBody: (sessionId: string, keyterms: readonly string[]) => ({
    sessionId,
    keyterms,
  }),

  /** POST JSON `{sessionId}` or `{requestId}`. */
  closePath: "/api/listen/close",
  closeBody: (target: ListenCloseTarget) => target,
} as const;

/** A failed listen request; `code` says what happened, never what was said. */
export class ListenError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
  }
}

/** What `createLiveListen` needs from the bridge. The default is
 * `fetchListenTransport()`; tests pass a stand-in. */
export interface ListenTransport {
  open(
    request: { requestId: string; classId: string },
    signal?: AbortSignal,
  ): Promise<{ sessionId: string }>;
  /** Delivers the session's events in order. Resolves when the stream ends,
   * rejects when it breaks; either way the session is over. */
  events(
    sessionId: string,
    onEvent: (event: ListenWireEvent) => void,
    signal: AbortSignal,
  ): Promise<void>;
  audio(
    sessionId: string,
    utterance: number,
    seq: number,
    pcm: Int16Array,
    signal?: AbortSignal,
  ): Promise<void>;
  /** `pieces`: how many audio posts the utterance had. */
  commit(
    sessionId: string,
    utterance: number,
    pieces: number,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Audio was sent for an utterance that turned out to be a short noise.
   * The routes have no discard, so the default commits it (otherwise the
   * noise would be joined to the next utterance) and its final is ignored. */
  discard(
    sessionId: string,
    utterance: number,
    pieces: number,
    signal?: AbortSignal,
  ): Promise<void>;
  /** Sets the recognition keyterms of the session (section boundary). */
  keyterms?(
    sessionId: string,
    keyterms: readonly string[],
    signal?: AbortSignal,
  ): Promise<void>;
  close(target: ListenCloseTarget): Promise<void>;
}

/** The session is opened in the background while the batch call serves, so
 * this only ends an open that hangs. */
const OPEN_TIMEOUT_MS = 10_000;
/** A piece is about 100 ms of audio (3 kB) to a loopback address. */
const SEND_TIMEOUT_MS = 5_000;
const CLOSE_TIMEOUT_MS = 10_000;

/** The routes over fetch, with the headers `live-client.ts` uses. */
export function fetchListenTransport(): ListenTransport {
  async function post(
    url: string,
    body: BodyInit,
    type: string,
    options: { signal?: AbortSignal; timeoutMs?: number; keepalive?: boolean },
  ): Promise<Response> {
    const signals = [
      ...(options.signal ? [options.signal] : []),
      ...(options.timeoutMs ? [AbortSignal.timeout(options.timeoutMs)] : []),
    ];
    let r: Response;
    try {
      r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": type },
        body,
        ...(signals.length ? { signal: AbortSignal.any(signals) } : {}),
        ...(options.keepalive ? { keepalive: true } : {}),
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new ListenError("LISTEN_UNREACHABLE");
    }
    if (!r.ok) {
      void r.body?.cancel().catch(() => {});
      throw new ListenError("LISTEN_REFUSED", r.status);
    }
    return r;
  }
  const json = (
    path: string,
    body: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number; keepalive?: boolean },
  ) => post(path, JSON.stringify(body), "application/json", options);
  /** A reply nobody reads is still drained, so the connection is freed. */
  const drain = (r: Response) => void r.body?.cancel().catch(() => {});

  const commit: ListenTransport["commit"] = async (
    sessionId,
    utterance,
    pieces,
    signal,
  ) => {
    drain(
      await json(
        LISTEN_WIRE.commitPath,
        LISTEN_WIRE.commitBody(sessionId, utterance, pieces),
        { signal, timeoutMs: SEND_TIMEOUT_MS },
      ),
    );
  };

  return {
    async open(request, signal) {
      const r = await json(
        LISTEN_WIRE.openPath,
        LISTEN_WIRE.openBody(request.requestId, request.classId),
        { signal, timeoutMs: OPEN_TIMEOUT_MS },
      );
      let data: unknown;
      try {
        data = await r.json();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ListenError("LISTEN_MALFORMED");
      }
      const sessionId = isRecord(data)
        ? LISTEN_WIRE.openReply(data)
        : undefined;
      if (!sessionId) throw new ListenError("LISTEN_MALFORMED");
      return { sessionId };
    },

    async events(sessionId, onEvent, signal) {
      // No time limit: the stream lasts as long as the session.
      const r = await json(
        LISTEN_WIRE.eventsPath,
        LISTEN_WIRE.eventsBody(sessionId),
        { signal },
      );
      if (!r.body) throw new ListenError("LISTEN_MALFORMED");
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) return;
          buffer += chunk.value;
          let at;
          while ((at = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, at).trim();
            buffer = buffer.slice(at + 1);
            if (signal.aborted) return;
            if (!line) continue;
            let value: unknown;
            try {
              value = JSON.parse(line);
            } catch {
              throw new ListenError("LISTEN_MALFORMED");
            }
            const event = isRecord(value)
              ? LISTEN_WIRE.event(value)
              : undefined;
            if (event) onEvent(event);
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
    },

    async audio(sessionId, utterance, seq, pcm, signal) {
      // The bytes as they lie in memory: little-endian on every machine a
      // browser runs on.
      const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      drain(
        await post(
          `${LISTEN_WIRE.audioPath}?${LISTEN_WIRE.audioQuery(sessionId, utterance, seq)}`,
          bytes as BodyInit,
          LISTEN_WIRE.audioType,
          { signal, timeoutMs: SEND_TIMEOUT_MS },
        ),
      );
    },

    commit,
    discard: commit,

    async keyterms(sessionId, keyterms, signal) {
      drain(
        await json(
          LISTEN_WIRE.keytermsPath,
          LISTEN_WIRE.keytermsBody(sessionId, keyterms),
          { signal, timeoutMs: SEND_TIMEOUT_MS },
        ),
      );
    },

    async close(target) {
      drain(
        await json(LISTEN_WIRE.closePath, LISTEN_WIRE.closeBody(target), {
          timeoutMs: CLOSE_TIMEOUT_MS,
          keepalive: true,
        }),
      );
    },
  };
}

/* The listener ------------------------------------------------------------ */

/**
 * How long an ended utterance waits for the stream's final before its
 * recording goes to the batch call instead. By the time of the commit the
 * recogniser has heard all the audio and has been sending partial text, so a
 * final is expected well inside a second; 4 s is far outside that, and short
 * enough that the learner's worst wait (4 s plus the batch call) stays under
 * the batch path's own limit. A shorter bound would pay for the batch call
 * while a merely slow final was still on its way. Counted from the end of
 * the utterance, so it also covers audio posts or a commit that hang. Not
 * measured against the real service yet.
 */
export const LISTEN_FINAL_WAIT_MS = 4_000;
/** After a failed open or a failed session, the next open is not tried for
 * this long (on the clock given as `now`). */
export const LISTEN_RETRY_MS = 60_000;
/** This many utterances in a row with no final in time, and the session is
 * given up (it would cost every later utterance the wait). */
export const LISTEN_MAX_MISSED_FINALS = 2;

/**
 * - `closed`: muted or not yet opened; nothing is accepted or sent.
 * - `opening`: the session is being opened; utterances use the batch call.
 * - `open`: utterances are streamed.
 * - `fallback`: the session failed; utterances use the batch call, and the
 *   session is tried again once `LISTEN_RETRY_MS` has passed.
 */
export type LiveListenState = "closed" | "opening" | "open" | "fallback";

export interface ListenFinalInfo {
  /** Counts the utterances begun on this listener, from 1. */
  utterance: number;
  via: "stream" | "batch";
}

export interface LiveListenOptions {
  classId: string;
  /** Each open adds its own number to this (`<requestId>.1`, `.2`, ...), so
   * a close that is still on its way can only end the session it was sent
   * for, never the one opened after it. */
  requestId: string;
  /** The existing batch call (`VoiceClient.transcribe`): a whole utterance
   * as a WAV in, its text out. */
  transcribe(audio: Blob, signal?: AbortSignal): Promise<string>;
  transport?: ListenTransport;
  /** The clock the once-a-minute retry rule is counted on. */
  now?: () => number;
  timers?: {
    set(fn: () => void, ms: number): number;
    clear(id: number): void;
  };
  /** True while the page is hidden. Anything asked while hidden closes the
   * listener instead, exactly as a mute does. */
  hidden?: () => boolean;
}

export interface LiveListen {
  /** Unmuted: opens a session in the background. Never rejects; resolves
   * once the session is open or it is known that it will not open now. */
  open(): Promise<void>;
  /** Muted, hidden or done: ends the session and drops every utterance in
   * flight (no final for them). Nothing is sent afterwards until `open()`. */
  close(): void;
  /** Speech was confirmed (the mic's `onSpeechStart`). */
  beginUtterance(): void;
  /** One piece of the utterance, 16 kHz mono PCM16 (`onAudioChunk`). */
  pushAudio(pcm: Int16Array): void;
  /** The utterance is over; `whole` is its full recording (`onUtterance`),
   * used when the stream cannot give the text. */
  endUtterance(whole: Blob): void;
  /** The sound was too short to be speech (`onShort`): no final. */
  cancelUtterance(): void;
  state(): LiveListenState;
  /** The terms recognition should favour in this lesson or section (build
   * them with `buildKeyterms` on the bridge side's rules: at most 100 terms,
   * 1,000 characters). Sent now when the session is open, and again on every
   * later open. Call at section boundaries. */
  setKeyterms?(terms: readonly string[]): void;
  /** The text heard so far of the utterance being spoken. Feed it to the
   * mic's `notePartial` for the shortened end-of-speech wait. */
  onPartial?: (text: string, info: { utterance: number }) => void;
  /** Exactly once per ended utterance, in the order spoken. */
  onFinal?: (text: string, info: ListenFinalInfo) => void;
  /** For the log only: a session or batch failure. The utterance still gets
   * its `onFinal`. */
  onError?: (error: { code: string }) => void;
}

interface Session {
  /** What this open sent as its requestId. */
  request: string;
  id?: string;
  abort: AbortController;
  dead: boolean;
}

interface Pending {
  n: number;
  /** Its audio goes to the session (false: the batch call will serve it). */
  streaming: boolean;
  /** Pieces handed to the session so far. */
  sent: number;
  /** The sends of this utterance, one after the other. */
  chain: Promise<void>;
  ended: boolean;
  whole?: Blob;
  batchStarted: boolean;
  result?: { text: string; via: "stream" | "batch" };
  dropped: boolean;
  timer?: number;
}

const pageHidden = () =>
  typeof document !== "undefined" && document.visibilityState === "hidden";

export function createLiveListen(options: LiveListenOptions): LiveListen {
  const { classId, requestId, transcribe } = options;
  const transport = options.transport ?? fetchListenTransport();
  const now = options.now ?? (() => Date.now());
  const timers = options.timers ?? {
    set: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
    clear: (id) =>
      globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };
  const hidden = options.hidden ?? pageHidden;

  let state: LiveListenState = "closed";
  let session: Session | undefined;
  let opening: Promise<void> | undefined;
  /** Stops batch calls when the listener closes. */
  let life = new AbortController();
  let blockedUntil = -Infinity;
  let opens = 0;
  let missed = 0;
  let count = 0;
  let current: Pending | undefined;
  /** Every utterance begun and neither delivered nor dropped, oldest first. */
  let order: Pending[] = [];

  function deliver() {
    while (order[0]?.result) {
      const u = order.shift() as Pending;
      const { text, via } = u.result as NonNullable<Pending["result"]>;
      api.onFinal?.(text, { utterance: u.n, via });
    }
  }

  /** The first answer for an utterance is its final; later ones are dropped. */
  function settle(u: Pending, text: string, via: "stream" | "batch") {
    if (u.result || u.dropped) return;
    u.result = { text: text.trim(), via };
    if (u.timer !== undefined) timers.clear(u.timer);
    u.timer = undefined;
    deliver();
  }

  function batch(u: Pending) {
    if (u.batchStarted || u.result || u.dropped || !u.whole) return;
    u.batchStarted = true;
    transcribe(u.whole, life.signal).then(
      (text) => settle(u, typeof text === "string" ? text : "", "batch"),
      () => {
        if (u.result || u.dropped) return;
        api.onError?.({ code: "LISTEN_BATCH_FAILED" });
        settle(u, "", "batch");
      },
    );
  }

  /** The session is over without `close()` being asked: batch from here. */
  function fail(s: Session, code: string, keep = false) {
    if (s.dead || s !== session) return;
    s.dead = true;
    session = undefined;
    s.abort.abort();
    // The bridge's socket must not stay open (and billed) behind a session
    // this side has given up; `keep` when another reader has taken it.
    if (!keep)
      void transport
        .close(s.id ? { sessionId: s.id } : { requestId: s.request })
        .catch(() => {});
    state = "fallback";
    blockedUntil = now() + LISTEN_RETRY_MS;
    missed = 0;
    api.onError?.({ code });
    for (const u of [...order]) {
      if (!u.streaming) continue;
      u.streaming = false;
      if (u.ended) batch(u);
    }
  }

  function onWire(s: Session, event: ListenWireEvent) {
    if (s.dead || s !== session) return;
    if (event.type === "partial") {
      const u = current;
      if (!u || !u.streaming) return;
      if (event.utterance !== undefined && event.utterance !== u.n) return;
      api.onPartial?.(event.text, { utterance: u.n });
    } else if (event.type === "final") {
      // A final for an utterance that was dropped, already answered or
      // never ended is nobody's.
      const u = order.find((x) => x.n === event.utterance);
      if (!u || !u.ended || u.sent === 0) return;
      if (!u.result) missed = 0;
      settle(u, event.text, "stream");
    } else if (event.type === "error") {
      if (event.utterance === undefined) {
        fail(s, event.code);
        return;
      }
      // Only this utterance was lost: its recording goes to the batch call
      // (now, or when it ends) and the session carries on.
      const u = order.find((x) => x.n === event.utterance);
      if (!u || !u.streaming || u.result) return;
      u.streaming = false;
      api.onError?.({ code: event.code });
      if (u.ended) batch(u);
    } else if (event.code === "moved")
      // Another request reads this session's events now: this listener
      // will get no more of them, and the session is not its to close.
      fail(s, "LISTEN_STREAM_MOVED", true);
    else fail(s, "LISTEN_STREAM_CLOSED");
  }

  /** The keyterms last asked for, kept for every session opened later. */
  let keyterms: string[] = [];
  function sendKeyterms(s: Session) {
    if (!keyterms.length || !s.id || s.dead || !transport.keyterms) return;
    // A failed keyterm post costs only the biasing, never the session.
    void transport.keyterms(s.id, keyterms, s.abort.signal).catch(() => {});
  }

  function connect(): Promise<void> {
    const s: Session = {
      request: `${requestId}.${++opens}`,
      abort: new AbortController(),
      dead: false,
    };
    session = s;
    state = "opening";
    const run = (async () => {
      let sessionId: string;
      try {
        ({ sessionId } = await transport.open(
          { requestId: s.request, classId },
          s.abort.signal,
        ));
      } catch {
        fail(s, "LISTEN_OPEN_FAILED");
        return;
      }
      if (s.dead) {
        // Closed while it was opening: `close()` asked the bridge by request
        // id, which may have been before this session existed.
        void transport.close({ sessionId }).catch(() => {});
        return;
      }
      s.id = sessionId;
      state = "open";
      sendKeyterms(s);
      transport
        .events(sessionId, (event) => onWire(s, event), s.abort.signal)
        .then(
          () => fail(s, "LISTEN_STREAM_ENDED"),
          () => fail(s, "LISTEN_STREAM_FAILED"),
        );
    })();
    opening = run;
    void run.finally(() => {
      if (opening === run) opening = undefined;
    });
    return run;
  }

  function close() {
    if (state === "closed") return;
    const s = session;
    session = undefined;
    state = "closed";
    life.abort();
    for (const u of order) {
      u.dropped = true;
      if (u.timer !== undefined) timers.clear(u.timer);
      u.timer = undefined;
    }
    order = [];
    current = undefined;
    missed = 0;
    if (s) {
      s.dead = true;
      s.abort.abort();
      void transport
        .close(s.id ? { sessionId: s.id } : { requestId: s.request })
        .catch(() => {});
    }
  }

  /** True when the call must do nothing: closed, or hidden (which closes). */
  function shut(): boolean {
    if (state === "closed") return true;
    if (!hidden()) return false;
    close();
    return true;
  }

  /** Queues one send behind the utterance's earlier ones. */
  function queue(
    u: Pending,
    s: Session,
    send: (sessionId: string) => Promise<void>,
    code: string,
  ) {
    u.chain = u.chain
      .then(() => {
        if (s.dead || !s.id) return undefined;
        return send(s.id);
      })
      .catch(() => fail(s, code));
  }

  const api: LiveListen = {
    open() {
      if (hidden()) {
        close();
        return Promise.resolve();
      }
      if (state === "opening") return opening ?? Promise.resolve();
      if (state === "open") return Promise.resolve();
      if (state === "closed") life = new AbortController();
      if (now() < blockedUntil) {
        state = "fallback";
        return Promise.resolve();
      }
      return connect();
    },

    close,

    beginUtterance() {
      if (shut()) return;
      // A begin with no end before it: the earlier sound was dropped.
      if (current) api.cancelUtterance();
      if (state === "fallback" && now() >= blockedUntil) void connect();
      const u: Pending = {
        n: ++count,
        // Read after the retry above: an utterance that starts while the
        // session is still opening is served by the batch call.
        streaming: state === "open",
        sent: 0,
        chain: Promise.resolve(),
        ended: false,
        batchStarted: false,
        dropped: false,
      };
      current = u;
      order.push(u);
    },

    pushAudio(pcm) {
      if (shut()) return;
      const u = current;
      const s = session;
      if (!u || !u.streaming || !s || !pcm.length) return;
      const seq = u.sent++;
      queue(
        u,
        s,
        (id) => transport.audio(id, u.n, seq, pcm, s.abort.signal),
        "LISTEN_AUDIO_FAILED",
      );
    },

    endUtterance(whole) {
      if (shut()) return;
      let u = current;
      if (!u) {
        // The utterance began before the listener was closed and opened
        // again (the class starts listening over): the stream never knew of
        // it, but its whole recording is here, so the batch call serves it,
        // and it still gets its one final in turn.
        u = {
          n: ++count,
          streaming: false,
          sent: 0,
          chain: Promise.resolve(),
          ended: true,
          whole,
          batchStarted: false,
          dropped: false,
        };
        order.push(u);
        batch(u);
        return;
      }
      current = undefined;
      u.ended = true;
      u.whole = whole;
      const s = session;
      if (!u.streaming || !s || u.sent === 0) {
        // Nothing was streamed (no session, or the mic gave no pieces).
        u.streaming = false;
        batch(u);
        return;
      }
      queue(
        u,
        s,
        (id) => transport.commit(id, u.n, u.sent, s.abort.signal),
        "LISTEN_COMMIT_FAILED",
      );
      u.timer = timers.set(() => {
        u.timer = undefined;
        if (u.result || u.dropped || u.batchStarted) return;
        batch(u);
        missed++;
        if (missed >= LISTEN_MAX_MISSED_FINALS && session)
          fail(session, "LISTEN_FINAL_TIMEOUT");
      }, LISTEN_FINAL_WAIT_MS);
    },

    cancelUtterance() {
      if (shut()) return;
      const u = current;
      if (!u) return;
      current = undefined;
      u.dropped = true;
      order = order.filter((x) => x !== u);
      const s = session;
      if (u.streaming && s && u.sent > 0)
        queue(
          u,
          s,
          (id) => transport.discard(id, u.n, u.sent, s.abort.signal),
          "LISTEN_COMMIT_FAILED",
        );
      deliver();
    },

    state: () => state,

    setKeyterms(terms) {
      keyterms = terms.filter((t) => typeof t === "string" && t.trim());
      if (session && state === "open") sendKeyterms(session);
    },
  };
  return api;
}

/* The turn ---------------------------------------------------------------- *
 * The recogniser's own voice-activity commits are not the end of the
 * learner's turn: a pause to think commits a segment that looks cut off. The
 * APP decides when a turn ends: committed segments are joined into one turn
 * and the turn ends after a silence threshold that the controller sets per
 * check. */

/** Short answers and chat: 1.5 s of silence ends the turn. */
export const TURN_SILENCE_SHORT_MS = 1_500;
/** Reasoning checks ("explain why ..."): 3.0 s, so thinking aloud is not cut. */
export const TURN_SILENCE_REASONING_MS = 3_000;

const DANGLING =
  /(?:[,;:\-–—…]|\.\.\.|\b(?:and|or|but|so|because|then|the|a|an|to|of|in|on|with|that|which|if|when|is|are|um|uh|like|i|it|its|it's)\s*)$/i;

/** True when `text` looks like a sentence that was cut off (it ends on a
 * conjunction, an article, a comma or an ellipsis). */
export const looksCutOff = (text: string): boolean =>
  DANGLING.test(text.trim());

export interface TurnJoinerOptions {
  /** Called once per turn with every segment joined by single spaces. */
  onTurn(text: string): void;
  timers?: LiveListenOptions["timers"];
  /** Initial silence threshold (default: `TURN_SILENCE_SHORT_MS`). */
  silenceMs?: number;
}

export interface TurnJoiner {
  /** A committed segment (the recogniser's final text). Empty text is
   * ignored. Restarts the silence wait. */
  addSegment(text: string): void;
  /** The learner is speaking again (voice activity): the wait is cancelled;
   * it restarts at the next segment. */
  speechStarted(): void;
  /** The threshold for the turn being waited for and the ones after it: the
   * controller sets 1.5 s for short answers and chat, 3.0 s for a reasoning
   * check. A turn already waiting is re-timed from now. */
  setSilenceMs(ms: number): void;
  silenceMs(): number;
  /** Ends the turn now (a button, or the class moving on). */
  flush(): void;
  /** Drops the pending segments without a turn. */
  reset(): void;
  /** What has been committed so far in the turn being gathered. */
  pending(): string;
}

/**
 * Joins committed segments into one turn. The turn ends only when the
 * silence threshold has passed with no new speech; a joined text that looks
 * cut off gets one more wait of the same length before it is handed on, so
 * a single voice-activity commit is never graded on its own.
 */
export function createTurnJoiner(options: TurnJoinerOptions): TurnJoiner {
  const timers = options.timers ?? {
    set: (fn: () => void, ms: number) =>
      globalThis.setTimeout(fn, ms) as unknown as number,
    clear: (id: number) =>
      globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };
  let wait = Math.max(0, options.silenceMs ?? TURN_SILENCE_SHORT_MS);
  let segments: string[] = [];
  let timer: number | undefined;
  let extended = false;

  const stop = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
  };
  const text = () => segments.join(" ");
  const end = () => {
    stop();
    const joined = text();
    segments = [];
    extended = false;
    if (joined) options.onTurn(joined);
  };
  const arm = () => {
    stop();
    if (!segments.length) return;
    timer = timers.set(() => {
      timer = undefined;
      if (!extended && looksCutOff(text())) {
        extended = true;
        arm();
        return;
      }
      end();
    }, wait);
  };

  return {
    addSegment(segment) {
      const clean = segment.trim();
      if (!clean) return;
      segments.push(clean);
      extended = false;
      arm();
    },
    speechStarted() {
      stop();
    },
    setSilenceMs(ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      wait = ms;
      if (timer !== undefined) arm();
    },
    silenceMs: () => wait,
    flush: end,
    reset() {
      stop();
      segments = [];
      extended = false;
    },
    pending: text,
  };
}

/* Barge-in ----------------------------------------------------------------- */

/** Speech of the learner this long (and not echo) ducks the tutor. */
export const BARGE_DUCK_AFTER_MS = 300;
/** The tutor's volume while ducked. */
export const BARGE_DUCK_LEVEL = 0.2;
/** Confirmed by this many words not echo of the tutor ... */
export const BARGE_CONFIRM_WORDS = 2;
/** ... or by this much speech. */
export const BARGE_CONFIRM_MS = 800;
/** A duck that is not confirmed restores the volume within this long. */
export const BARGE_RESTORE_MS = 1_500;

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * `heard` without the words the microphone picked up from the tutor's own
 * speaker: a run of two or more words that sits in `tutorText` in the same
 * order is echo, and so is the whole of a shorter text that does. What is
 * left is returned (empty when everything was echo).
 */
export function filterEcho(heard: string, tutorText: string): string {
  const said = wordsOf(tutorText);
  const words = heard.trim().split(/\s+/).filter(Boolean);
  const norm = words.map((w) => wordsOf(w).join(" "));
  const within = (from: number, to: number) => {
    const run = norm.slice(from, to);
    if (run.some((w) => !w)) return false;
    for (let at = 0; at + run.length <= said.length; at++)
      if (run.every((w, k) => said[at + k] === w)) return true;
    return false;
  };
  if (words.length && within(0, words.length)) return "";
  const echoed = new Array<boolean>(words.length).fill(false);
  for (let i = 0; i < words.length; i++) {
    let best = 0;
    for (let j = words.length; j >= i + 2; j--)
      if (within(i, j)) {
        best = j - i;
        break;
      }
    for (let k = 0; k < best; k++) echoed[i + k] = true;
    if (best) i += best - 1;
  }
  return words.filter((_, i) => !echoed[i]).join(" ");
}

export interface BargeInOptions {
  /** Lowers the tutor to `level` (0 to 1) without stopping it. */
  duck(level: number): void;
  /** Brings the tutor back to full volume. */
  restore(): void;
  /** Confirmed: the learner is talking over the tutor; stop the tutor. */
  stop(): void;
  /** What the tutor has just said (the player's `spokenSoFar()`): echo of
   * these words is not the learner. */
  tutorText(): string;
  now?: () => number;
  timers?: LiveListenOptions["timers"];
}

export interface BargeIn {
  /** Voice activity began (the mic's `onSpeechStart`). */
  speechStart(): void;
  /** Voice activity ended without being confirmed as an interruption. */
  speechEnd(): void;
  /** The text heard so far of this speech (`onPartial`). */
  partial(text: string): void;
  /** "idle", "ducked" or "stopped". */
  phase(): "idle" | "ducked" | "stopped";
  /** Forget everything (the tutor stopped or the class closed). */
  reset(): void;
}

/**
 * Duck, then confirm. After `BARGE_DUCK_AFTER_MS` of speech that is not echo
 * the tutor is ducked to 20 %. It is stopped once the learner has said at
 * least `BARGE_CONFIRM_WORDS` words that are not echo, or has spoken for
 * `BARGE_CONFIRM_MS` (echo of the tutor's own words never counts). Otherwise
 * the volume is restored when the speech ends or `BARGE_RESTORE_MS` after
 * the duck, whichever is first.
 */
export function createBargeIn(options: BargeInOptions): BargeIn {
  const now = options.now ?? (() => Date.now());
  const timers = options.timers ?? {
    set: (fn: () => void, ms: number) =>
      globalThis.setTimeout(fn, ms) as unknown as number,
    clear: (id: number) =>
      globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };
  let phase: "idle" | "ducked" | "stopped" = "idle";
  let speaking = false;
  let startedAt = 0;
  let residual = "";
  let echoOnly = false;
  let tick: number | undefined;
  let giveUp: number | undefined;

  const clear = () => {
    if (tick !== undefined) timers.clear(tick);
    if (giveUp !== undefined) timers.clear(giveUp);
    tick = giveUp = undefined;
  };
  const restore = () => {
    clear();
    if (phase === "ducked") options.restore();
    phase = "idle";
  };
  const confirmed = () =>
    wordsOf(residual).length >= BARGE_CONFIRM_WORDS ||
    (!echoOnly && speaking && now() - startedAt >= BARGE_CONFIRM_MS);
  const check = () => {
    tick = undefined;
    if (!speaking || phase === "stopped") return;
    const elapsed = now() - startedAt;
    // Echo only: wait for the next partial to say otherwise.
    if (phase === "idle" && elapsed >= BARGE_DUCK_AFTER_MS && echoOnly) return;
    if (phase === "idle" && elapsed >= BARGE_DUCK_AFTER_MS) {
      phase = "ducked";
      options.duck(BARGE_DUCK_LEVEL);
      giveUp = timers.set(() => {
        giveUp = undefined;
        if (phase === "ducked") restore();
      }, BARGE_RESTORE_MS);
    }
    if (phase === "ducked" && confirmed()) {
      clear();
      phase = "stopped";
      options.stop();
      return;
    }
    schedule();
  };
  const schedule = () => {
    if (tick !== undefined) timers.clear(tick);
    const target =
      phase === "idle"
        ? BARGE_DUCK_AFTER_MS - (now() - startedAt)
        : BARGE_CONFIRM_MS - (now() - startedAt);
    if (phase === "ducked" && target <= 0) return;
    tick = timers.set(check, Math.max(1, target));
  };

  return {
    speechStart() {
      if (speaking || phase === "stopped") return;
      speaking = true;
      startedAt = now();
      residual = "";
      echoOnly = false;
      schedule();
    },
    speechEnd() {
      speaking = false;
      if (phase === "ducked") restore();
      else if (phase === "stopped") phase = "idle";
      clear();
    },
    partial(text) {
      if (!speaking && phase !== "ducked") return;
      residual = filterEcho(text, options.tutorText());
      // Text that is all the tutor's own words: the mic hears the speaker.
      echoOnly = text.trim() !== "" && residual === "";
      if (phase === "idle" && speaking && !echoOnly && tick === undefined)
        schedule();
      if (phase === "ducked" && confirmed()) {
        clear();
        phase = "stopped";
        options.stop();
      } else if (phase === "ducked" && echoOnly) {
        restore();
      }
    },
    phase: () => phase,
    reset() {
      clear();
      if (phase === "ducked") options.restore();
      phase = "idle";
      speaking = false;
    },
  };
}
