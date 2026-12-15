import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { PRODUCTION_EFFORTS } from "./claude-gateway.mjs";
import { HttpInputError, readJsonBody } from "./http-json.mjs";
import { isRecord } from "./lib/is-record.mjs";
import { privateDirectory } from "./lib/private-fs.mjs";
import { createReplyStream } from "./lib/reply-stream.mjs";
import { createWarmSession } from "./lib/warm-session.mjs";

/** The live class's two sessions and their settings. Both are placeholders by
 * analogy until first-tested (docs/LIVE_TUTOR_PLAN.md, "The live session"):
 * the tutor borrows the nearest measured call (`classroom-turn`), the opener
 * only has to start a sentence quickly. */
export const LIVE_TUTOR_PROFILE = Object.freeze({
  model: "opus",
  effort: "medium",
});
export const LIVE_OPENER_PROFILE = Object.freeze({
  model: "sonnet",
  effort: "low",
});
const PROFILES = { tutor: LIVE_TUTOR_PROFILE, opener: LIVE_OPENER_PROFILE };
/** The name each role's rows carry in the usage log. */
export const LIVE_OPERATIONS = Object.freeze({
  tutor: "live-tutor",
  opener: "live-opener",
});
/** The aliases the gateway's task profiles use; a class never runs on a model
 * no other call has been measured on. */
export const LIVE_MODELS = Object.freeze(["opus", "sonnet"]);

export const LIVE_LIMITS = Object.freeze({
  // One class at a time (the newest one asked for): one tutor and one opener.
  /** A page that has gone away stops sending heartbeats; its sessions are
   * closed so they stop holding a Claude process (and the bridge's restart). */
  idleMs: 90_000,
  /** A session counts as work for the bridge's restart this long after its
   * last open, restart or turn; heartbeats do not count. */
  busyMs: 5 * 60_000,
  /** macOS allows about 1 MB for a prompt; the gateway's own cap. */
  instructionsBytes: 700_000,
  noteBytes: 16_000,
  /** What was said aloud in a whole class, for a restart or a resumed open. */
  spokenBytes: 200_000,
  /** How long, and for how many sessions, the route remembers that a session
   * was closed by a newer class, so a later call for it can be told so
   * (LIVE_REPLACED) instead of "not open". */
  replacedMs: 30 * 60_000,
  replaced: 16,
});

const PATHS = new Set([
  "/api/live/open",
  "/api/live/turn",
  "/api/live/abort",
  "/api/live/restart",
  "/api/live/close",
  "/api/live/beat",
]);
const DIAGNOSTICS_PATH = "/api/live/diagnostics";
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const SESSION_ID = /^[0-9a-f-]{36}$/;
const SMALL_BODY = 2_000;
/** JSON escaping can double a string's bytes. */
const bodyLimit = (bytes) => bytes * 2 + SMALL_BODY;

/** A refusal with a code the page can act on; the message is fixed text. */
class LiveError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const badInput = (message) => new LiveError(400, "LIVE_BAD_INPUT", message);

function send(res, status, body) {
  res.writeHead(status);
  res.end(JSON.stringify(body));
}

function onlyKeys(value, keys) {
  if (!isRecord(value) || Object.keys(value).some((k) => !keys.includes(k)))
    throw badInput("The request has an unexpected shape.");
  return value;
}

function boundedText(value, name, maxBytes, { blank = false } = {}) {
  if (typeof value !== "string" || (!blank && !value.trim()))
    throw badInput(`${name} must be text.`);
  if (Buffer.byteLength(value) > maxBytes)
    throw new LiveError(413, "LIVE_BAD_INPUT", `${name} is too long.`);
  return value;
}

/** A failure's code as the usage log spells outcomes: lower-kebab, without
 * the family prefix (the gateway's `failureOutcome` rule). */
function outcomeOf(error) {
  return (
    String(error?.code ?? "")
      .replace(/^(CLAUDE|WARM|LIVE)_/, "")
      .toLowerCase()
      .replace(/_/g, "-") || "error"
  );
}

/** A turn that was never part of a working conversation: the caller's own
 * mistake, not a failure of the session. */
const STATE_CODES = new Set(["WARM_BAD_STATE", "WARM_BAD_INPUT"]);

function failureReply(error, what) {
  if (error instanceof LiveError || typeof error?.code === "string") {
    const status = error.status ?? (STATE_CODES.has(error.code) ? 409 : 502);
    // Every coded error here carries a fixed message: the warm session and
    // the gateway never put learner, tutor or CLI text in one.
    return { status, code: error.code, message: error.message };
  }
  // An uncoded failure is a bug in the bridge: its text stays in this log.
  console.error(`${what} failed:`, error);
  return {
    status: 502,
    code: "LIVE_FAILED",
    message: "The live class request failed.",
  };
}

/** Rows go to the gateway's usage file in its row shape. A failing log never
 * breaks or delays a class. The gateway rotates the file on its own writes. */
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
        `Live usage log failed: ${error?.message ?? error ?? "unknown error"}`,
      );
    }
  };
}

/**
 * The live class's bridge routes: warm Claude sessions the page opens, talks
 * to turn by turn and closes.
 *
 *   POST /api/live/open    {requestId, classId, role, model?, effort?, instructions, spoken?} → {sessionId, ms}
 *   POST /api/live/turn    {sessionId, note} → NDJSON: {say} | {tag} | {unknown} …, then {done} or {error}
 *   POST /api/live/abort   {sessionId} → {aborted}
 *   POST /api/live/restart {sessionId, spoken} → {sessionId, ms}
 *   POST /api/live/close   {sessionId} or {requestId} → {closed}
 *   POST /api/live/beat    {sessionId} → {ok: true}
 *
 * `spoken` on open is the record of a class that was already under way (the
 * page went away and came back): the session reads it with the instructions
 * in its one READY handshake, as a restart would.
 *
 * A refusal is `{error: message, code}` with a 4xx or 5xx status; once a turn
 * is streaming, its last line is `{error: {code, message}}` instead. A call
 * that names a session a newer class closed is refused LIVE_REPLACED (410);
 * one that names a session the route does not know (idle limit, relay
 * restart, never opened) is refused LIVE_NO_SESSION (404).
 */
export function createLiveRoute({
  createSession = createWarmSession,
  usageLog,
  limits: limitOverrides,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const limits = { ...LIVE_LIMITS, ...limitOverrides };
  const logUsage = usageSink(usageLog);
  const usageByClass = new Map();
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** Ids of sessions a newer class closed, each with the time it is
   * forgotten; oldest first. */
  /** @type {Map<string, number>} */
  const replaced = new Map();

  function wasReplaced(id) {
    const until = replaced.get(id);
    if (until === undefined) return false;
    if (until > now()) return true;
    replaced.delete(id);
    return false;
  }
  function rememberReplaced(id) {
    for (const [each, until] of replaced)
      if (until <= now()) replaced.delete(each);
    replaced.set(id, now() + limits.replacedMs);
    while (replaced.size > limits.replaced)
      replaced.delete(replaced.keys().next().value);
  }
  const replacedError = () =>
    new LiveError(
      410,
      "LIVE_REPLACED",
      "This live class was closed because a newer class was opened.",
    );

  /** One usage row: counts, timings and an outcome, never any text. Written
   * when the call ends and stamped with when it started (`startedAt`, or the
   * end less the call's own duration), as every reader of the log expects. */
  function row(session, mode, outcome, measured = {}) {
    const usage = measured.usage ?? {};
    const usageRow = {
      v: 1,
      at: new Date(
        measured.startedAt ?? now() - (measured.durationMs ?? 0),
      ).toISOString(),
      operation: LIVE_OPERATIONS[session.role],
      // The log's meaning: 0 is a first try, 1 or more a correction turn. A
      // live call is never a correction of a rejected reply.
      attempt: 0,
      alias: session.model,
      effort: session.effort,
      model: measured.model ?? session.modelId ?? null,
      costUsd: measured.costUsd ?? null,
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      cacheReadTokens: usage.cacheReadTokens ?? null,
      cacheWriteTokens: usage.cacheWriteTokens ?? null,
      numTurns: null,
      durationMs: measured.durationMs ?? null,
      apiDurationMs: null,
      firstTextMs: measured.firstDeltaMs ?? null,
      // To the first whole sentence, which is when a voice can start.
      firstSayMs: measured.firstSayMs ?? null,
      // The kind of call ("open", "restart", "turn"), under the name the bug
      // report's phase column already reads.
      mode,
      // A READY handshake that also read what a class under way had said.
      ...(measured.resumed ? { resumed: true } : {}),
      // The learner cut in; the reply itself was sound. It was stopped there
      // (cost only, no token counts) or, failing that, read to its end.
      ...(measured.interrupted ? { aborted: true } : {}),
      outcome,
      classId: session.classId,
    };
    logUsage(usageRow);
    const rows = usageByClass.get(session.classId) ?? [];
    rows.push(usageRow);
    if (rows.length > 500) rows.splice(0, rows.length - 500);
    usageByClass.set(session.classId, rows);
  }

  function touch(session) {
    if (!sessions.has(session.id)) return;
    clearTimer(session.timer);
    session.timer = setTimer(() => {
      // Work in progress is its own sign of life.
      if (session.turn || session.opening) return touch(session);
      drop(session);
    }, limits.idleMs);
    // The bridge must be able to exit while a class sits idle.
    session.timer?.unref?.();
  }

  /** Close and forget a session. `byNewerClass` leaves its id behind for
   * a while, so its page can be told why its calls stopped working. */
  function drop(session, byNewerClass = false) {
    if (!sessions.delete(session.id)) return false;
    if (byNewerClass) rememberReplaced(session.id);
    clearTimer(session.timer);
    try {
      session.warm.close();
    } catch {
      // Closing is best effort; the session is already forgotten.
    }
    return true;
  }

  function need(body) {
    onlyKeys(body, ["sessionId", "note", "spoken"]);
    const known =
      typeof body.sessionId === "string" && SESSION_ID.test(body.sessionId);
    const session = known ? sessions.get(body.sessionId) : undefined;
    if (!session && known && wasReplaced(body.sessionId)) throw replacedError();
    if (!session || !session.ready)
      throw new LiveError(
        404,
        "LIVE_NO_SESSION",
        "This live class session is not open.",
      );
    return session;
  }

  function create({
    requestId,
    classId,
    role,
    model,
    effort,
    instructions,
    spoken,
  }) {
    const resumed = spoken.trim() !== "";
    const session = {
      id: randomUUID(),
      requestId,
      classId,
      role,
      model,
      effort,
      modelId: null,
      ready: false,
      readyMs: 0,
      // "open" or "restart" while a READY handshake is running.
      opening: "open",
      waiters: 0,
      // The last open, restart or turn (never a heartbeat), for busy().
      workAt: now(),
      turn: undefined,
      timer: undefined,
    };
    session.warm = createSession({
      model,
      effort,
      instructions,
      onLog(entry) {
        // The handshake reads the whole plan: spend no turn row carries.
        if (entry.event !== "ready") return;
        session.modelId = entry.model ?? null;
        const mode = session.opening ?? "open";
        row(session, mode, "accepted", {
          costUsd: entry.costUsd,
          durationMs: entry.ms,
          model: entry.model,
          resumed: resumed && mode === "open",
        });
      },
    });
    sessions.set(session.id, session);
    session.starting = Promise.resolve()
      .then(() => (resumed ? session.warm.start(spoken) : session.warm.start()))
      .then(
        ({ ms }) => {
          session.ready = true;
          session.readyMs = ms;
          session.opening = undefined;
          session.workAt = now();
          touch(session);
        },
        (error) => {
          drop(session);
          throw error;
        },
      );
    return session;
  }

  async function open(req, res) {
    const body = onlyKeys(
      await readJsonBody(
        req,
        bodyLimit(limits.instructionsBytes + limits.spokenBytes),
      ),
      [
        "requestId",
        "classId",
        "role",
        "model",
        "effort",
        "instructions",
        "spoken",
      ],
    );
    if (typeof body.requestId !== "string" || !REQUEST_ID.test(body.requestId))
      throw badInput("requestId is invalid.");
    if (typeof body.classId !== "string" || !REQUEST_ID.test(body.classId))
      throw badInput("classId is invalid.");
    if (!Object.hasOwn(PROFILES, body.role))
      throw badInput("role must be tutor or opener.");
    const profile = PROFILES[body.role];
    const model = body.model ?? profile.model;
    const effort = body.effort ?? profile.effort;
    if (!LIVE_MODELS.includes(model))
      throw badInput("model is not one of the allowed aliases.");
    if (!PRODUCTION_EFFORTS.has(effort))
      throw badInput("effort is not one of the allowed efforts.");
    const instructions = boundedText(
      body.instructions,
      "instructions",
      limits.instructionsBytes,
    );
    // Optional, and held to restart's rules: what a class already under way
    // has said aloud, so resuming it costs one handshake instead of two.
    const spoken =
      body.spoken === undefined
        ? ""
        : boundedText(body.spoken, "spoken", limits.spokenBytes, {
            blank: true,
          });
    // The same request sent again (a retry, a reload) joins the session it
    // already started: the plan is never read, and paid for, twice.
    let session = [...sessions.values()].find(
      (each) => each.requestId === body.requestId,
    );
    if (!session) {
      // The newest class wins. A page that reloaded, crashed or never got
      // its open's reply cannot close what it left, and the route cannot tell
      // those sessions from a class still being watched; refusing instead
      // would lock the learner out of their own class until the idle limit.
      // A session of the same class and role goes too: a restart's close
      // calls may arrive after its open, and the open must not be refused.
      for (const other of [...sessions.values()])
        if (other.classId !== body.classId || other.role === body.role)
          drop(other, true);
      session = create({
        requestId: body.requestId,
        classId: body.classId,
        role: body.role,
        model,
        effort,
        instructions,
        spoken,
      });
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
      // Nobody is waiting for this class any more (Cancel on the preparing
      // screen): stop the handshake instead of paying for a plan read.
      if (session.waiters === 0 && !session.ready) drop(session);
    });
    try {
      await session.starting;
    } catch (error) {
      // A newer class closed this one while it was still reading its plan.
      if (wasReplaced(session.id)) throw replacedError();
      throw error;
    } finally {
      leave();
    }
    if (res.destroyed) return;
    touch(session);
    send(res, 200, { sessionId: session.id, ms: session.readyMs });
  }

  async function turn(req, res) {
    const body = await readJsonBody(req, bodyLimit(limits.noteBytes));
    const session = need(body);
    const note = boundedText(body.note, "note", limits.noteBytes);
    // An aborted turn is no longer "the" turn, so the next one may start
    // while it is being stopped; two live turns at once would interleave
    // their speech.
    if (session.turn || session.opening)
      throw new LiveError(
        409,
        "LIVE_BUSY",
        "This live class session is already answering.",
      );
    touch(session);
    const started = now();
    session.workAt = started;
    const cancel = new AbortController();
    const mine = { cancel };
    session.turn = mine;
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    // Sent now, so the page learns the turn was accepted before the tutor
    // has a first sentence.
    res.flushHeaders?.();
    let streaming = true;
    let firstSayMs = null;
    const line = (value) => {
      if (streaming && !res.destroyed) res.write(`${JSON.stringify(value)}\n`);
    };
    /** The stream's last line; after it the session is free for a new turn. */
    const finish = (last) => {
      if (!streaming) return;
      line(last);
      streaming = false;
      if (!res.destroyed) res.end();
      if (session.turn === mine) session.turn = undefined;
      session.workAt = now();
      touch(session);
    };
    const parser = createReplyStream({
      onEvent(event) {
        if (event.type === "say") {
          // Includes any wait behind an earlier turn that was still draining:
          // this is the silence the learner sat through.
          firstSayMs ??= now() - started;
          line({ say: { text: event.text, tags: event.tags } });
        } else if (event.type === "tag") line({ tag: event.tag });
        else line({ unknown: event.raw });
      },
    });
    // The page is told at once; the session stops the reply (or, failing
    // that, reads it to its end) and its real spend reaches the log then.
    cancel.signal.addEventListener(
      "abort",
      () =>
        finish({
          done: {
            ms: now() - started,
            firstSayMs,
            aborted: true,
            usage: null,
            costUsd: null,
          },
        }),
      { once: true },
    );
    // A page that stops listening (it closed, reloaded, or the learner
    // interrupted) no longer wants this reply.
    res.on?.("close", () => {
      if (!res.writableEnded) cancel.abort();
    });
    let result, failure;
    try {
      result = await session.warm.turn(note, {
        signal: cancel.signal,
        onDelta: (delta) => {
          if (streaming) parser.push(delta);
        },
        // The reply's text is complete 1 to 3 s before the CLI reports the
        // turn's result (measured). Its last sentence and closing tags are
        // sent on now; for a one-sentence reply that is the whole reply.
        onTextEnd: () => {
          if (streaming) parser.end();
        },
      });
    } catch (error) {
      failure = error;
    }
    if (result) {
      const whole = !result.aborted && streaming;
      // The last sentence and any closing tag are only known now; read
      // before the row is written, so a one-sentence reply has its time.
      if (whole) parser.end();
      // An interrupted reply that was stopped (its cost is known, its token
      // counts are not) or read to its end is a sound call with real spend:
      // "accepted", flagged. One the session died under has neither and
      // stays "aborted"; one never sent made no call and no row.
      const sent = result.usage !== null || result.durationMs > 0;
      const measured = result.usage !== null || result.costUsd !== null;
      if (sent)
        row(
          session,
          "turn",
          result.aborted && !measured ? "aborted" : "accepted",
          {
            ...result,
            startedAt: started,
            interrupted: result.aborted,
            firstSayMs,
          },
        );
      if (whole)
        finish({
          done: {
            ms: now() - started,
            firstSayMs,
            aborted: false,
            usage: result.usage,
            costUsd: result.costUsd,
          },
        });
      return;
    }
    row(session, "turn", outcomeOf(failure), {
      startedAt: started,
      durationMs: now() - started,
      firstSayMs,
    });
    const { code, message } = failureReply(failure, "Live turn");
    finish({ error: { code, message } });
  }

  async function restart(req, res) {
    const body = await readJsonBody(req, bodyLimit(limits.spokenBytes));
    const session = need(body);
    const spoken = boundedText(body.spoken, "spoken", limits.spokenBytes, {
      blank: true,
    });
    if (session.opening)
      throw new LiveError(
        409,
        "LIVE_BUSY",
        "This live class session is already restarting.",
      );
    session.opening = "restart";
    const started = now();
    session.workAt = started;
    try {
      await session.warm.restart(spoken);
    } finally {
      session.opening = undefined;
      session.workAt = now();
      touch(session);
    }
    if (res.destroyed) return;
    send(res, 200, { sessionId: session.id, ms: now() - started });
  }

  async function small(path, req, res) {
    const body = await readJsonBody(req, SMALL_BODY);
    if (path === "/api/live/close") {
      onlyKeys(body, ["sessionId", "requestId"]);
      // Closing twice, or after the idle limit already closed it, is fine.
      // By requestId for a page that gave up on an open before learning the
      // session's id: the reply may already have been on its way.
      const session =
        typeof body.sessionId === "string"
          ? sessions.get(body.sessionId)
          : typeof body.requestId === "string"
            ? [...sessions.values()].find(
                (each) => each.requestId === body.requestId,
              )
            : undefined;
      return send(res, 200, { closed: session ? drop(session) : false });
    }
    const session = need(body);
    if (path === "/api/live/beat") {
      touch(session);
      return send(res, 200, { ok: true });
    }
    const running = session.turn;
    running?.cancel.abort();
    send(res, 200, { aborted: running !== undefined });
  }

  return {
    async route(req, res) {
      const path = (req.url ?? "").split("?")[0];
      if (path === DIAGNOSTICS_PATH) {
        if (req.method !== "GET") {
          send(res, 405, {
            error: "Method not allowed",
            code: "LIVE_BAD_INPUT",
          });
          return true;
        }
        const url = new URL(req.url ?? path, "http://127.0.0.1");
        const classId = url.searchParams.get("classId");
        const requestRefs = url.searchParams.getAll("requestRef");
        if (typeof classId !== "string" || !REQUEST_ID.test(classId)) {
          send(res, 400, {
            error: "classId is invalid.",
            code: "LIVE_BAD_INPUT",
          });
          return true;
        }
        if (requestRefs.some((ref) => !/^[a-f0-9]{64}$/.test(ref))) {
          send(res, 400, {
            error: "requestRef is invalid.",
            code: "LIVE_BAD_INPUT",
          });
          return true;
        }
        let rows = usageByClass.get(classId) ?? [];
        if (typeof usageLog === "string") {
          try {
            rows = readFileSync(usageLog, "utf8")
              .split("\n")
              .filter(Boolean)
              .flatMap((line) => {
                try {
                  const entry = JSON.parse(line);
                  return entry?.classId === classId ||
                    requestRefs.includes(entry?.requestRef)
                    ? [entry]
                    : [];
                } catch {
                  return [];
                }
              });
          } catch {
            // A missing local usage file means no rows are available yet.
          }
        }
        send(res, 200, { classId, rows });
        return true;
      }
      if (!PATHS.has(path)) return false;
      if (req.method !== "POST") {
        send(res, 405, { error: "Method not allowed", code: "LIVE_BAD_INPUT" });
        return true;
      }
      try {
        if (path === "/api/live/open") await open(req, res);
        else if (path === "/api/live/turn") await turn(req, res);
        else if (path === "/api/live/restart") await restart(req, res);
        else await small(path, req, res);
      } catch (error) {
        if (res.writableEnded || res.destroyed) return true;
        // A turn reports its own failures once it is streaming.
        if (res.headersSent) {
          res.destroy();
          return true;
        }
        if (error instanceof HttpInputError)
          send(res, error.status, {
            error: error.message,
            code: "LIVE_BAD_INPUT",
          });
        else {
          const { status, code, message } = failureReply(
            error,
            "Live class request",
          );
          send(res, status, { error: message, code });
        }
      }
      return true;
    },
    /** Sessions that are opening or restarting, have a turn in flight, or did
     * one of those within busyMs. A session kept only by heartbeats is not
     * work: a paused class must not hold the bridge's restart. */
    busy: () => {
      let count = 0;
      for (const session of sessions.values())
        if (
          session.opening ||
          session.turn ||
          now() - session.workAt < limits.busyMs
        )
          count++;
      return count;
    },
    /** Ends every session (bridge shutdown). */
    closeAll() {
      for (const session of [...sessions.values()]) drop(session);
    },
  };
}
