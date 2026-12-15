import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { dirname } from "node:path";
import { HttpInputError, readJsonBody } from "./http-json.mjs";
import {
  LISTEN_MODEL,
  ListenError,
  createElevenListen,
} from "./lib/eleven-listen.mjs";
import { isRecord } from "./lib/is-record.mjs";
import { privateDirectory } from "./lib/private-fs.mjs";

/** The name a listening session's row carries in the usage log. */
export const LISTEN_OPERATION = "voice-listen";

export const LISTEN_LIMITS = Object.freeze({
  /** One microphone: the newest open replaces any session before it. */
  sessions: 1,
  /** A page that has gone away stops reading events and sending audio and
   * heartbeats; after this long its session is closed, so it stops holding a
   * socket to the service. A session whose events are being read stays. */
  idleMs: 90_000,
  /** A session whose events reader has gone away (a closed tab) and that no
   * new reader attaches to within this long is closed. A session that never
   * had a reader keeps the `idleMs` rule. */
  readerGoneMs: 15_000,
  /** One audio request: at most 5 s of 16 kHz mono 16-bit PCM. */
  audioBytes: 160_000,
  /** Events kept while no events request is reading them. */
  backlog: 200,
  /** How long a piece of an utterance that arrived early waits for the ones
   * numbered before it, and how many may wait. */
  reorderMs: 1_500,
  held: 64,
});

const PATHS = new Set([
  "/api/listen/open",
  "/api/listen/events",
  "/api/listen/audio",
  "/api/listen/commit",
  "/api/listen/close",
  "/api/listen/beat",
  "/api/listen/keyterms",
]);
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const SESSION_ID = /^[0-9a-f-]{36}$/;
const SMALL_BODY = 2_000;
const MAX_NUMBER = 1_000_000_000;

/** A refusal with a code the page can act on; the message is fixed text. */
class RouteError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const badInput = (message) => new RouteError(400, "bad-input", message);
const noSession = () =>
  new RouteError(
    404,
    "listen-no-session",
    "This listening session is not open.",
  );

function send(res, status, body) {
  res.writeHead(status);
  res.end(JSON.stringify(body));
}

function onlyKeys(value, keys) {
  if (!isRecord(value) || Object.keys(value).some((k) => !keys.includes(k)))
    throw badInput("The request has an unexpected shape.");
  return value;
}

/** A whole number from `least` up: a JSON number, or with `digits` the
 * digits of a query value or header. */
function count(value, name, least, digits = false) {
  const n =
    typeof value === "number"
      ? value
      : digits && typeof value === "string" && /^\d{1,10}$/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isInteger(n) || n < least || n > MAX_NUMBER)
    throw badInput(`${name} is invalid.`);
  return n;
}

async function readBytes(req, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const part of req) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += chunk.length;
    if (bytes > limit)
      throw new RouteError(413, "bad-input", "The audio is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

/** Rows go to the gateway's usage file. A failing log never breaks or delays
 * a class. The gateway rotates the file on its own writes. */
function usageSink(target) {
  if (!target) return () => {};
  let warned = false,
    ready = false;
  return (row) => {
    try {
      if (typeof target === "function") return void target(row);
      if (!ready) {
        privateDirectory(dirname(target));
        ready = true;
      }
      appendFileSync(target, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    } catch (error) {
      if (warned) return;
      warned = true;
      console.warn(
        `Listen usage log failed: ${error?.message ?? error ?? "unknown error"}`,
      );
    }
  };
}

/**
 * Streaming speech recognition for a class: the page opens a session when the
 * microphone unmutes, sends each utterance's audio as it is spoken, says when
 * the utterance ended, and reads transcripts from one long reply.
 *
 *   POST /api/listen/open   {requestId, classId} → {sessionId, ms}
 *   POST /api/listen/events {sessionId} → NDJSON: {partial: {utterance, text}}
 *                           | {final: {utterance, text}}
 *                           | {error: {utterance, code, reason, message}} …,
 *                           then {closed: {code}}
 *   POST /api/listen/audio?sessionId=…&utterance=…&seq=…  raw PCM body
 *                           → {accepted}
 *   POST /api/listen/commit {sessionId, utterance, pieces?} → {accepted}
 *   POST /api/listen/beat   {sessionId} → {ok: true}
 *   POST /api/listen/keyterms {sessionId, keyterms: string[]} → {accepted, count}
 *   POST /api/listen/close  {sessionId} or {requestId} → {closed}
 *
 * Audio is 16 kHz mono signed 16-bit little-endian PCM. `utterance` counts
 * the session's utterances from 1 and `seq` an utterance's audio requests
 * from 0; they are applied in that order however they arrive. A commit that
 * gives `pieces` (how many audio requests its utterance had) waits for them
 * too; one that does not must be sent after the last of them was answered.
 * The three audio values may ride in `X-Listen-Session`,
 * `X-Listen-Utterance` and `X-Listen-Seq` headers instead of the query.
 *
 * A session lasts while its events are being read, or for `idleMs` after the
 * last audio, commit or heartbeat when nobody reads them. A session whose
 * reader goes away is closed `readerGoneMs` later unless a reader attaches.
 *
 * A refusal is `{error: message, code}` with a 4xx or 5xx status. An open
 * refused with a `listen-*` code means the page should use the batch
 * `/api/voice/transcribe` route instead. Nothing is written to disk but one
 * usage row per session, which holds counts and times, never text.
 */
export function createListenRoute({
  listen = createElevenListen(),
  usageLog,
  limits: limitOverrides,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const limits = { ...LISTEN_LIMITS, ...limitOverrides };
  const logUsage = usageSink(usageLog);
  /** @type {Map<string, any>} */
  const sessions = new Map();

  /** One usage row in the gateway's row shape: what a session sent and how
   * long it was open. The service bills by the audio it is sent. */
  function row(startedAt, outcome, stats = {}) {
    logUsage({
      v: 1,
      at: new Date(startedAt).toISOString(),
      operation: LISTEN_OPERATION,
      attempt: 0,
      alias: null,
      effort: null,
      model: LISTEN_MODEL,
      costUsd: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      numTurns: null,
      durationMs: now() - startedAt,
      apiDurationMs: null,
      firstTextMs: null,
      mode: "session",
      audioSeconds: stats.audioSeconds ?? 0,
      paddingSeconds: stats.paddingSeconds ?? 0,
      utterances: stats.utterances ?? 0,
      finals: stats.finals ?? 0,
      failed: stats.failed ?? 0,
      sockets: stats.sockets ?? 0,
      connectMs: stats.connectMs ?? null,
      finalMs: stats.finalMs ?? null,
      outcome,
    });
  }

  function touch(session) {
    if (!sessions.has(session.id)) return;
    clearTimer(session.timer);
    session.timer = setTimer(() => {
      // A page still reading the events is there, however quiet the learner.
      if (session.stream && !session.stream.destroyed) return touch(session);
      drop(session, "idle");
    }, limits.idleMs);
    // The bridge must be able to exit while a session sits idle.
    session.timer?.unref?.();
  }

  /** Writes an event to the page, or keeps it until the page reads. */
  function deliver(session, event) {
    const { stream } = session;
    if (stream && !stream.destroyed)
      return void stream.write(`${JSON.stringify(event)}\n`);
    session.backlog.push(event);
    if (session.backlog.length <= limits.backlog) return;
    // Partials are superseded by later ones; transcripts and errors are not.
    const stale = session.backlog.findIndex((each) => each.partial);
    session.backlog.splice(stale === -1 ? 0 : stale, 1);
  }

  function endStream(session, code) {
    const { stream } = session;
    session.stream = undefined;
    if (!stream || stream.destroyed) return;
    stream.write(`${JSON.stringify({ closed: { code } })}\n`);
    stream.end();
  }

  /** Ends a session: `code` is "closed" (the page asked), "replaced" (a newer
   * open), "idle", "shutdown", or the code the listener closed itself with. */
  function drop(session, code) {
    if (!sessions.delete(session.id)) return false;
    clearTimer(session.timer);
    clearTimer(session.readerTimer);
    clearTimer(session.piece.timer);
    for (const held of session.piece.held.values()) held.reject(noSession());
    session.piece.held.clear();
    session.gone = code;
    const stats = session.listener?.stats();
    try {
      session.listener?.close();
    } catch {
      // Closing is best effort; the session is already forgotten.
    }
    endStream(session, code);
    // A session still opening is reported by its open, which knows why.
    if (session.listener) row(session.startedAt, code, stats);
    return true;
  }

  function find(id) {
    const session =
      typeof id === "string" && SESSION_ID.test(id)
        ? sessions.get(id)
        : undefined;
    if (!session?.listener) throw noSession();
    return session;
  }

  function create(requestId, classId) {
    const session = {
      id: randomUUID(),
      requestId,
      classId,
      startedAt: now(),
      listener: undefined,
      stream: undefined,
      backlog: [],
      /** The utterance whose pieces are arriving: the next piece's number
       * and the pieces that arrived ahead of it. */
      piece: {
        utterance: 0,
        expected: 0,
        held: new Map(),
        timer: undefined,
        lost: false,
      },
      waiters: 0,
      timer: undefined,
      gone: undefined,
    };
    sessions.set(session.id, session);
    session.starting = listen
      .open({
        onEvent(event) {
          // A listener that never opened is reported by its open's failure.
          if (!session.listener) return;
          if (event.closed) return void drop(session, event.closed.code);
          deliver(session, event);
        },
      })
      .then(
        (listener) => {
          // Closed while it was opening (replaced, cancelled, shut down).
          if (session.gone) {
            listener.close();
            row(session.startedAt, session.gone, listener.stats());
            throw noSession();
          }
          session.listener = listener;
          touch(session);
        },
        (error) => {
          const code = error instanceof ListenError ? error.code : "error";
          // Nothing but the code: an uncoded failure is a bug in the bridge
          // and its text stays out of the usage log.
          if (!session.gone) row(session.startedAt, code);
          sessions.delete(session.id);
          session.gone ??= code;
          throw error;
        },
      );
    // Each open that waits handles the failure itself.
    session.starting.catch(() => {});
    return session;
  }

  async function open(req, res) {
    const body = onlyKeys(await readJsonBody(req, SMALL_BODY), [
      "requestId",
      "classId",
    ]);
    if (typeof body.requestId !== "string" || !REQUEST_ID.test(body.requestId))
      throw badInput("requestId is invalid.");
    if (typeof body.classId !== "string" || !REQUEST_ID.test(body.classId))
      throw badInput("classId is invalid.");
    // The same request sent again (a retry) joins the session it started.
    let session = [...sessions.values()].find(
      (each) => each.requestId === body.requestId,
    );
    if (!session) {
      // The newest open wins: a page that reloaded or crashed cannot close
      // what it left, and there is one microphone.
      for (const other of [...sessions.values()]) drop(other, "replaced");
      session = create(body.requestId, body.classId);
    }
    session.waiters++;
    let waiting = true;
    const leave = () => {
      if (!waiting) return;
      waiting = false;
      session.waiters--;
    };
    res.on?.("close", () => {
      if (res.writableEnded) return;
      leave();
      // Nobody is waiting for it any more (the learner muted again).
      if (session.waiters === 0 && !session.listener) drop(session, "closed");
    });
    try {
      await session.starting;
    } finally {
      leave();
    }
    if (res.destroyed) return;
    send(res, 200, {
      sessionId: session.id,
      ms: now() - session.startedAt,
    });
  }

  async function events(req, res) {
    const body = onlyKeys(await readJsonBody(req, SMALL_BODY), ["sessionId"]);
    const session = find(body.sessionId);
    // One reader: a second request takes the stream over.
    endStream(session, "moved");
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.flushHeaders?.();
    session.stream = res;
    // A reader is here: the countdown for a vanished one stops.
    clearTimer(session.readerTimer);
    session.readerTimer = undefined;
    res.on?.("close", () => {
      if (session.stream !== res) return;
      session.stream = undefined;
      // The page stopped reading (tab closed, network gone). If no reader
      // takes over soon, the session is dropped rather than left to idleMs.
      if (!sessions.has(session.id)) return;
      clearTimer(session.readerTimer);
      session.readerTimer = setTimer(() => {
        session.readerTimer = undefined;
        if (session.stream && !session.stream.destroyed) return;
        drop(session, "idle");
      }, limits.readerGoneMs);
      session.readerTimer?.unref?.();
    });
    for (const event of session.backlog.splice(0))
      res.write(`${JSON.stringify(event)}\n`);
  }

  /** Lets the piece that is due go, if it is waiting. */
  function release(session) {
    const { piece } = session;
    const next = piece.held.get(piece.expected);
    if (next) {
      piece.held.delete(piece.expected);
      next.resolve();
    }
    if (piece.held.size === 0) {
      clearTimer(piece.timer);
      piece.timer = undefined;
    }
  }

  /** Starts the wait for the pieces numbered before the ones held. When they
   * never come the utterance is reported lost; what was waiting is let go
   * and, like the rest of that utterance, is not taken. */
  function awaitGap(session, piece) {
    if (piece.timer !== undefined) return;
    piece.timer = setTimer(() => {
      piece.timer = undefined;
      if (session.piece !== piece || piece.held.size === 0) return;
      piece.lost = true;
      session.listener.fail("listen-gap", piece.utterance);
      const waiting = [...piece.held.entries()].sort(([a], [b]) => a - b);
      piece.held.clear();
      for (const [, held] of waiting) held.resolve();
    }, limits.reorderMs);
    piece.timer?.unref?.();
  }

  const outOfOrder = (status, message) =>
    new RouteError(status, "listen-out-of-order", message);

  /** Applies an utterance's pieces in the order of their numbers, however
   * they arrive: one that is early waits for those before it. `seq` is the
   * piece's number within its utterance, from 0; a commit that says how many
   * pieces its utterance had takes the number after the last of them, and
   * one that does not is applied as it arrives. */
  async function inOrder(session, utterance, seq, run) {
    if (utterance > session.piece.utterance) {
      const old = session.piece;
      clearTimer(old.timer);
      // Pieces of the utterance before never came: it must not be committed
      // with a hole in it when the new one's audio arrives.
      if (old.held.size > 0 && !old.lost)
        session.listener.fail("listen-gap", old.utterance);
      for (const held of old.held.values())
        held.reject(outOfOrder(409, "A later utterance has begun."));
      session.piece = {
        utterance,
        expected: 0,
        held: new Map(),
        timer: undefined,
        lost: false,
      };
    }
    const { piece } = session;
    // An utterance that is over, or a lost one: the listener refuses it.
    if (utterance < piece.utterance || piece.lost || seq === undefined)
      return run();
    if (seq < piece.expected || piece.held.has(seq))
      throw outOfOrder(409, "This part of the recording was already received.");
    if (seq > piece.expected) {
      if (piece.held.size >= limits.held)
        throw outOfOrder(429, "Too many parts of the recording are waiting.");
      await new Promise((resolve, reject) => {
        piece.held.set(seq, { resolve, reject });
        awaitGap(session, piece);
      });
    }
    try {
      return run();
    } finally {
      if (session.piece === piece && !piece.lost) {
        piece.expected = seq + 1;
        release(session);
      }
    }
  }

  async function audio(req, res) {
    const query = new URL(req.url ?? "", "http://127.0.0.1").searchParams;
    const named = (name, header) =>
      query.get(name) ?? req.headers[`x-listen-${header}`];
    const session = find(named("sessionId", "session"));
    const utterance = count(
      named("utterance", "utterance"),
      "utterance",
      1,
      true,
    );
    const seq = count(named("seq", "seq"), "seq", 0, true);
    const pcm = await readBytes(req, limits.audioBytes);
    if (pcm.length === 0 || pcm.length % 2 !== 0)
      throw badInput("The audio must be whole 16-bit samples.");
    touch(session);
    const accepted = await inOrder(session, utterance, seq, () =>
      session.listener.audio(utterance, pcm),
    );
    if (!res.destroyed) send(res, 200, { accepted });
  }

  async function commit(req, res) {
    const body = onlyKeys(await readJsonBody(req, SMALL_BODY), [
      "sessionId",
      "utterance",
      "pieces",
    ]);
    const session = find(body.sessionId);
    const utterance = count(body.utterance, "utterance", 1);
    const pieces =
      body.pieces === undefined ? undefined : count(body.pieces, "pieces", 1);
    touch(session);
    const accepted = await inOrder(session, utterance, pieces, () =>
      session.listener.commit(utterance),
    );
    if (!res.destroyed) send(res, 200, { accepted });
  }

  /** A section boundary: the terms to bias recognition towards. The list
   * is trimmed to the service's limits (100 terms, 1,000 characters). */
  async function keyterms(req, res) {
    const body = onlyKeys(await readJsonBody(req, 20_000), [
      "sessionId",
      "keyterms",
    ]);
    const session = find(body.sessionId);
    if (
      !Array.isArray(body.keyterms) ||
      body.keyterms.length > 1_000 ||
      !body.keyterms.every((term) => typeof term === "string")
    )
      throw badInput("keyterms must be a list of text.");
    touch(session);
    const kept = session.listener.updateKeyterms(body.keyterms);
    send(res, 200, { accepted: true, count: kept.length });
  }

  async function small(path, req, res) {
    const body = onlyKeys(await readJsonBody(req, SMALL_BODY), [
      "sessionId",
      "requestId",
    ]);
    if (path === "/api/listen/beat") {
      touch(find(body.sessionId));
      return send(res, 200, { ok: true });
    }
    // Closing twice, or after the idle limit already closed it, is fine. By
    // requestId for a page that muted before its open had answered.
    const session =
      typeof body.sessionId === "string"
        ? sessions.get(body.sessionId)
        : typeof body.requestId === "string"
          ? [...sessions.values()].find(
              (each) => each.requestId === body.requestId,
            )
          : undefined;
    send(res, 200, { closed: session ? drop(session, "closed") : false });
  }

  return {
    async route(req, res) {
      const path = (req.url ?? "").split("?")[0];
      if (!PATHS.has(path)) return false;
      if (req.method !== "POST") {
        send(res, 405, { error: "Method not allowed", code: "bad-input" });
        return true;
      }
      try {
        if (path === "/api/listen/open") await open(req, res);
        else if (path === "/api/listen/events") await events(req, res);
        else if (path === "/api/listen/audio") await audio(req, res);
        else if (path === "/api/listen/commit") await commit(req, res);
        else if (path === "/api/listen/keyterms") await keyterms(req, res);
        else await small(path, req, res);
      } catch (error) {
        if (res.writableEnded || res.destroyed) return true;
        if (res.headersSent) {
          res.destroy();
          return true;
        }
        if (error instanceof HttpInputError)
          send(res, error.status, { error: error.message, code: "bad-input" });
        else if (error instanceof RouteError || error instanceof ListenError)
          send(res, error.status, { error: error.message, code: error.code });
        else {
          // An uncoded failure is a bug in the bridge. Only its kind is
          // logged: nothing a learner said can reach this log.
          console.error("Listen request failed:", error?.name);
          send(res, 502, {
            error: "The speech recognition request failed.",
            code: "listen-failed",
          });
        }
      }
      return true;
    },
    /** Open sessions, including one still opening: each holds a socket to
     * the service. */
    busy: () => sessions.size,
    /** Ends every session (bridge shutdown). */
    closeAll() {
      for (const session of [...sessions.values()]) drop(session, "shutdown");
    },
  };
}
