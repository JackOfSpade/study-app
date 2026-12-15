// Streaming speech recognition: one ElevenLabs realtime speech-to-text socket
// that the bridge feeds with the learner's audio and reads transcripts from.
//
// Built to ElevenLabs' documentation as read on 2026-12-09:
//   https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime
//     (the socket's address, its query parameters, `xi-api-key`, the
//     `input_audio_chunk` message and every message the service sends)
//   https://elevenlabs.io/docs/eleven-api/guides/cookbooks/speech-to-text/realtime/transcripts-and-commit-strategies
//     (manual commit, chunks of 0.1 to 1 s, the automatic commit after about
//     36 s of audio, the close after 15 s without a message from the client)
//   https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/event-reference
//     (what each error type means)
//   https://elevenlabs.io/docs/cookbooks/speech-to-text/streaming
// and to what the service itself did on that day, which the pages do not say:
//   - the key in an `xi-api-key` header is accepted on the socket's opening
//     request; a wrong key still opens the socket, which then sends
//     `auth_error` and closes with code 1000;
//   - a commit with less than 0.3 s of uncommitted audio is answered with
//     `commit_throttled` and the service closes the session.
//
// Nothing here writes to disk, and no transcript text is logged.
import { readElevenLabsKey } from "./eleven-voice.mjs";

export const LISTEN_MODEL = "scribe_v2_realtime";
/** 16 kHz mono signed 16-bit little-endian PCM (`pcm_16000`). */
export const LISTEN_SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = LISTEN_SAMPLE_RATE * 2;
const ADDRESS = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
const KEY_RETRY_MS = 60_000;

export const LISTEN_DEFAULTS = Object.freeze({
  /** From asking for a socket to the service's `session_started`. */
  connectMs: 6_000,
  /** From a commit to its transcript. */
  finalMs: 6_000,
  /** The service closes a socket that has sent nothing for 15 s; a short
   * stretch of silence is sent before that while the learner is quiet. */
  keepAliveMs: 5_000,
  keepAliveBytes: BYTES_PER_SECOND / 10,
  /** The service refuses, and closes on, a commit with less than 0.3 s of
   * uncommitted audio; a shorter stretch is padded with silence to this. */
  minCommitBytes: BYTES_PER_SECOND * 0.4,
  /** One message to the service carries at most a second of audio. */
  frameBytes: BYTES_PER_SECOND,
  /** Audio kept while a socket is being reopened (30 s). */
  queueBytes: BYTES_PER_SECOND * 30,
  /** After this many reopenings in a row that fail, the listener closes. */
  reconnects: 3,
});

const MESSAGES = {
  "listen-unavailable": "Speech recognition is not set up on this computer.",
  "listen-refused": "The speech recognition service refused the connection.",
  "listen-quota":
    "The speech recognition service refused: usage limit reached.",
  "listen-busy": "The speech recognition service is busy.",
  "listen-failed": "The speech recognition service could not be reached.",
  "listen-dropped": "The speech recognition connection was lost.",
  "listen-gap": "Part of the recording did not arrive.",
};
const STATUSES = {
  "listen-unavailable": 503,
  "listen-refused": 502,
  "listen-quota": 429,
  "listen-busy": 503,
  "listen-failed": 502,
  "listen-dropped": 502,
  "listen-gap": 409,
};

/** A recognition failure with a fixed message; the service's own words, the
 * key and what was said never enter it. `reason` is the service's error type
 * or one of this file's own words ("connect-timeout", "final-timeout",
 * "socket-closed", "socket-error", "no-key", "keychain-error"). */
export class ListenError extends Error {
  constructor(code, reason) {
    super(MESSAGES[code] ?? MESSAGES["listen-failed"]);
    this.name = "ListenError";
    this.code = code;
    this.status = STATUSES[code] ?? 502;
    if (reason !== undefined) this.reason = reason;
  }
}

/** Error types the service sends, by what they mean for the listener. Those
 * not named here are a lost connection. */
const SERVICE_ERRORS = {
  auth_error: "listen-refused",
  unaccepted_terms: "listen-refused",
  invalid_request: "listen-refused",
  quota_exceeded: "listen-quota",
  rate_limited: "listen-busy",
  queue_overflow: "listen-busy",
  resource_exhausted: "listen-busy",
  commit_throttled: "listen-dropped",
  session_time_limit_exceeded: "listen-dropped",
  input_error: "listen-dropped",
  chunk_size_exceeded: "listen-dropped",
  insufficient_audio_activity: "listen-dropped",
  transcriber_error: "listen-dropped",
  error: "listen-dropped",
};
/** No later socket would fare better: the listener closes for good. */
const FATAL = new Set(["listen-unavailable", "listen-refused", "listen-quota"]);

/** Keyterm limits: the service takes at most 100 terms and 1,000 characters
 * in all; a lesson or section is given 50 by default. */
export const KEYTERM_LIMITS = Object.freeze({
  defaultTerms: 50,
  maxTerms: 100,
  maxChars: 1_000,
  maxTermChars: 50,
  maxTermWords: 5,
});

/**
 * Builds the keyterm list for a lesson or section from plain text: `terms`
 * (named terms, kept first, in order) then words that look like code or
 * names found in `text` and `title` (identifiers with an underscore or an
 * inner capital, `CamelCase`, dotted names, dunders). Pure; no plan type.
 * The result never has more than `max` (at most 100) terms or 1,000
 * characters in all, and no term twice (case-insensitively).
 */
export function buildKeyterms({
  title = "",
  text = "",
  terms = [],
  max = KEYTERM_LIMITS.defaultTerms,
} = {}) {
  const limit = Math.max(
    0,
    Math.min(
      KEYTERM_LIMITS.maxTerms,
      Number.isFinite(max) ? Math.floor(max) : KEYTERM_LIMITS.defaultTerms,
    ),
  );
  const found = [];
  for (const source of [title, text]) {
    if (typeof source !== "string") continue;
    for (const match of source.matchAll(
      /[A-Za-z_][A-Za-z0-9_.]*[A-Za-z0-9_]/g,
    )) {
      const word = match[0];
      if (/_|[a-z][A-Z]|^[A-Z][a-z]+[A-Z]|[A-Za-z]\.[A-Za-z]/.test(word))
        found.push(word.replace(/^_+|_+$/g, ""));
    }
  }
  const out = [];
  const seen = new Set();
  let chars = 0;
  const named = Array.isArray(terms) ? terms : [];
  for (const raw of [...named, ...found]) {
    if (out.length >= limit) break;
    if (typeof raw !== "string") continue;
    const term = raw.replace(/\s+/g, " ").trim();
    if (
      !term ||
      term.length > KEYTERM_LIMITS.maxTermChars ||
      term.split(" ").length > KEYTERM_LIMITS.maxTermWords
    )
      continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    if (chars + term.length > KEYTERM_LIMITS.maxChars) continue;
    seen.add(key);
    chars += term.length;
    out.push(term);
  }
  return out;
}

const join = (before, after) =>
  before && after ? `${before} ${after}` : before || after;

/**
 * Makes listeners. `WebSocket` must accept `(url, {headers})`, as Node's own
 * does; `readKey`, the clock and the timers are replaceable for tests.
 */
export function createElevenListen({
  WebSocket: Socket = globalThis.WebSocket,
  readKey = readElevenLabsKey,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  options,
} = {}) {
  const set = { ...LISTEN_DEFAULTS, ...options };
  let key;
  let keyFailure;

  async function getKey() {
    if (key !== undefined) return key;
    if (keyFailure && now() < keyFailure.until) throw keyFailure.error;
    keyFailure = undefined;
    let read;
    try {
      read = await readKey();
    } catch (error) {
      const reason =
        error?.code === "no-key" || error?.code === "keychain-error"
          ? error.code
          : "error";
      const mapped = new ListenError("listen-unavailable", reason);
      // A missing or unreadable key is not looked up again for a minute.
      if (reason !== "error")
        keyFailure = { until: now() + KEY_RETRY_MS, error: mapped };
      throw mapped;
    }
    if (typeof read !== "string" || !read) {
      const mapped = new ListenError("listen-unavailable", "no-key");
      keyFailure = { until: now() + KEY_RETRY_MS, error: mapped };
      throw mapped;
    }
    return (key = read);
  }

  const timer = (fn, ms) => {
    const made = setTimer(fn, ms);
    // The bridge must be able to exit while a listener sits idle.
    made?.unref?.();
    return made;
  };

  /**
   * Opens a listener: resolves once the service has started a session,
   * rejects with a `ListenError` when it cannot (the caller then uses the
   * batch route instead).
   *
   * `onEvent` receives `{partial: {utterance, text}}`,
   * `{final: {utterance, text}}`, `{error: {utterance, code, reason,
   * message}}` (that utterance was lost; later ones still work) and
   * `{closed: {code, reason}}` (the listener ended by itself and takes no
   * more audio).
   */
  async function open({ onEvent = () => {} } = {}) {
    /** "connecting", "open", "down" (no socket; the next utterance reopens
     * one) or "closed". */
    let phase = "down";
    let socket;
    let connecting;
    let failedReconnects = 0;
    /** Audio and commits accepted while a socket is being reopened. */
    let queue = [];
    let queuedBytes = 0;
    /** The utterance audio is being accepted for, and the newest utterance
     * that has ended (with a transcript or an error). */
    let current = null;
    let ended = 0;
    /** The utterance whose audio is uncommitted at the service, with the
     * text of any stretch the service committed by itself. */
    let wire = null;
    let uncommitted = 0;
    /** Committed utterances whose transcripts have not arrived, oldest first. */
    let awaiting = [];
    let keepAlive;
    const stats = {
      audioBytes: 0,
      paddingBytes: 0,
      utterances: 0,
      finals: 0,
      failed: 0,
      sockets: 0,
      connectMs: null,
      finalMsTotal: 0,
    };

    const emit = (event) => {
      try {
        onEvent(event);
      } catch {
        // A listener's reader failing must not break the socket's handling.
      }
    };

    function frame(audio, commit) {
      socket.send(
        JSON.stringify({
          message_type: "input_audio_chunk",
          audio_base_64: audio.toString("base64"),
          commit,
          sample_rate: LISTEN_SAMPLE_RATE,
        }),
      );
      stayOpen();
    }

    /** Restarts the wait after which silence is sent to keep the socket. */
    function stayOpen() {
      clearTimer(keepAlive);
      keepAlive = timer(() => {
        if (phase !== "open") return;
        stats.paddingBytes += set.keepAliveBytes;
        uncommitted += set.keepAliveBytes;
        try {
          frame(Buffer.alloc(set.keepAliveBytes), false);
        } catch {
          lose("listen-dropped", "socket-error");
        }
      }, set.keepAliveMs);
    }

    /** The terms to bias recognition towards; sent when a socket is open
     * (and again on a reopened socket). */
    let keyterms = [];
    function sendKeyterms() {
      if (phase !== "open" || !socket || !keyterms.length) return;
      socket.send(
        JSON.stringify({ message_type: "update_keyterms", keyterms }),
      );
      stayOpen();
    }

    /** Puts one accepted item on the socket. */
    function transmit(item) {
      if (item.commit) {
        const short = set.minCommitBytes - uncommitted;
        if (short > 0) {
          // Whole samples only.
          const padding = Math.ceil(short / 2) * 2;
          stats.paddingBytes += padding;
          frame(Buffer.alloc(padding), false);
        }
        frame(Buffer.alloc(0), true);
        const waiting = {
          utterance: item.utterance,
          before: wire?.utterance === item.utterance ? wire.before : "",
          at: now(),
        };
        waiting.timer = timer(() => {
          // Later transcripts could no longer be matched to their
          // utterances, so the socket is given up.
          if (awaiting.includes(waiting))
            lose("listen-dropped", "final-timeout");
        }, set.finalMs);
        awaiting.push(waiting);
        wire = null;
        uncommitted = 0;
        return;
      }
      if (wire?.utterance !== item.utterance)
        wire = { utterance: item.utterance, before: "" };
      for (let at = 0; at < item.audio.length; at += set.frameBytes)
        frame(item.audio.subarray(at, at + set.frameBytes), false);
      uncommitted += item.audio.length;
      stats.audioBytes += item.audio.length;
    }

    function accept(item) {
      if (phase === "open") {
        try {
          transmit(item);
        } catch {
          lose("listen-dropped", "socket-error");
        }
        return;
      }
      queue.push(item);
      queuedBytes += item.audio?.length ?? 0;
      if (queuedBytes > set.queueBytes) lose("listen-failed", "queue-full");
    }

    function end(utterance) {
      if (utterance > ended) ended = utterance;
      if (current !== null && current <= ended) current = null;
    }

    function release() {
      const old = socket;
      socket = undefined;
      clearTimer(keepAlive);
      clearTimer(connecting?.timer);
      connecting = undefined;
      try {
        old?.close();
      } catch {
        // Already closed.
      }
    }

    /** The socket is gone or given up: every utterance in flight is lost and
     * reported, and the next utterance opens a new socket (unless the reason
     * rules that out). `through` also ends utterances up to that number. */
    function lose(code, reason, through = 0) {
      if (phase === "closed") return;
      const failure = connecting;
      if (failure) failedReconnects++;
      release();
      const lost = new Set(awaiting.map((each) => each.utterance));
      for (const each of awaiting) clearTimer(each.timer);
      for (const item of queue) lost.add(item.utterance);
      if (current !== null) lost.add(current);
      if (through > ended) lost.add(through);
      awaiting = [];
      queue = [];
      queuedBytes = 0;
      wire = null;
      uncommitted = 0;
      phase = "down";
      const message = MESSAGES[code] ?? MESSAGES["listen-failed"];
      for (const utterance of [...lost].sort((a, b) => a - b)) {
        if (utterance <= ended) continue;
        stats.failed++;
        end(utterance);
        emit({ error: { utterance, code, reason, message } });
      }
      failure?.reject(new ListenError(code, reason));
      if (FATAL.has(code) || failedReconnects >= set.reconnects) {
        phase = "closed";
        emit({ closed: { code, reason } });
      }
    }

    function onMessage(data) {
      let message;
      try {
        message = JSON.parse(typeof data === "string" ? data : String(data));
      } catch {
        return;
      }
      const type = message?.message_type;
      if (type === "session_started") {
        if (phase !== "connecting") return;
        phase = "open";
        failedReconnects = 0;
        stats.connectMs ??= now() - connecting.at;
        clearTimer(connecting.timer);
        const { resolve } = connecting;
        connecting = undefined;
        const waiting = queue;
        queue = [];
        queuedBytes = 0;
        stayOpen();
        try {
          sendKeyterms();
          for (const item of waiting) transmit(item);
        } catch {
          return lose("listen-dropped", "socket-error");
        }
        return resolve();
      }
      if (type === "partial_transcript") {
        const text =
          typeof message.text === "string" ? message.text.trim() : "";
        // With nothing uncommitted of the learner's, a partial is the
        // service reading silence.
        if (!wire || !text) return;
        return emit({
          partial: { utterance: wire.utterance, text: join(wire.before, text) },
        });
      }
      if (type === "committed_transcript") {
        const text =
          typeof message.text === "string" ? message.text.trim() : "";
        const waiting = awaiting.shift();
        if (waiting) {
          clearTimer(waiting.timer);
          stats.finals++;
          stats.finalMsTotal += now() - waiting.at;
          end(waiting.utterance);
          return emit({
            final: {
              utterance: waiting.utterance,
              text: join(waiting.before, text),
            },
          });
        }
        // No commit of ours is waiting: the service committed by itself
        // (after about 36 s of audio). The text opens the utterance still
        // being spoken. One that crosses a commit of ours on the way is
        // taken for that commit's transcript; the stretch after it is then
        // lost to the timeout rule above.
        uncommitted = 0;
        if (!wire || !text) return;
        wire.before = join(wire.before, text);
        return emit({
          partial: { utterance: wire.utterance, text: wire.before },
        });
      }
      if (typeof type === "string" && Object.hasOwn(SERVICE_ERRORS, type)) {
        // Only the error's type is kept: its text is the service's own.
        return lose(SERVICE_ERRORS[type], type);
      }
      // Warnings and message types this file has no use for.
    }

    function connect() {
      phase = "connecting";
      const mine = new Promise((resolve, reject) => {
        connecting = { resolve, reject, at: now() };
      });
      // A reopening nobody awaits reports through `lose` alone.
      mine.catch(() => {});
      const attempt = connecting;
      attempt.timer = timer(
        () => lose("listen-failed", "connect-timeout"),
        set.connectMs,
      );
      void getKey().then(
        (apiKey) => {
          if (connecting !== attempt) return;
          let made;
          try {
            made = new Socket(
              `${ADDRESS}?model_id=${LISTEN_MODEL}&audio_format=pcm_${LISTEN_SAMPLE_RATE}&commit_strategy=manual&no_verbatim=true`,
              { headers: { "xi-api-key": apiKey } },
            );
          } catch {
            return lose("listen-failed", "socket-error");
          }
          socket = made;
          stats.sockets++;
          const live = () => socket === made && phase !== "closed";
          made.addEventListener("message", (event) => {
            if (live()) onMessage(event.data);
          });
          const gone = (reason) => () => {
            if (!live()) return;
            lose(
              phase === "connecting" ? "listen-failed" : "listen-dropped",
              reason,
            );
          };
          made.addEventListener("close", gone("socket-closed"));
          made.addEventListener("error", gone("socket-error"));
        },
        (error) => {
          if (connecting !== attempt) return;
          lose(
            error instanceof ListenError ? error.code : "listen-failed",
            error?.reason ?? "error",
          );
        },
      );
      return mine;
    }

    function commit(utterance) {
      if (phase === "closed" || current !== utterance) return false;
      current = null;
      accept({ utterance, commit: true });
      return phase !== "closed" && utterance > ended;
    }

    await connect();

    return {
      /**
       * Forwards audio of one utterance (a positive whole number, rising).
       * False when it was not taken: the listener is closed, or that
       * utterance has already ended. Audio for a later utterance commits the
       * one before it.
       */
      audio(utterance, audio) {
        if (phase === "closed" || utterance <= ended) return false;
        if (current !== null && utterance < current) return false;
        if (current !== null && utterance > current) commit(current);
        if (current === null) {
          current = utterance;
          stats.utterances++;
        }
        if (phase === "down") void connect();
        accept({ utterance, audio });
        return phase !== "closed" && utterance > ended;
      },
      /** Ends an utterance: its transcript follows as a `final` event.
       * False when that utterance is not the one being sent. */
      commit,
      /** Sets the keyterms (a section boundary): trimmed to the service's
       * limits, sent now when the socket is open and on every reopening.
       * Returns the list kept. */
      updateKeyterms(list) {
        keyterms = buildKeyterms({ terms: list, max: KEYTERM_LIMITS.maxTerms });
        if (phase === "closed") return keyterms;
        try {
          sendKeyterms();
        } catch {
          lose("listen-dropped", "socket-error");
        }
        return keyterms;
      },
      /** Gives up everything in flight (a part of the recording never
       * arrived): those utterances, and `through`, are reported lost. */
      fail(code, through = 0) {
        lose(code, "caller", through);
      },
      /** Closes the socket. Nothing is reported for utterances in flight. */
      close() {
        if (phase === "closed") return;
        phase = "closed";
        for (const each of awaiting) clearTimer(each.timer);
        awaiting = [];
        queue = [];
        release();
      },
      get closed() {
        return phase === "closed";
      },
      /** Counts for the usage log: never any text. */
      stats() {
        const seconds = (bytes) =>
          Math.round((bytes / BYTES_PER_SECOND) * 100) / 100;
        return {
          audioSeconds: seconds(stats.audioBytes),
          // Silence this file added: keep-alive stretches and commit padding.
          paddingSeconds: seconds(stats.paddingBytes),
          utterances: stats.utterances,
          finals: stats.finals,
          failed: stats.failed,
          sockets: stats.sockets,
          connectMs: stats.connectMs,
          // Mean time from a commit to its transcript.
          finalMs: stats.finals
            ? Math.round(stats.finalMsTotal / stats.finals)
            : null,
        };
      },
    };
  }

  return { open };
}
