import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sha256 } from "./lib/digest.mjs";
import { assertOwnerOnly, privateDirectory } from "./lib/private-fs.mjs";
const project = fileURLToPath(new URL("../", import.meta.url));
const defaults = {
  directory: join(project, ".local/bridge-service"),
  root: project,
  port: 4318,
  entry: fileURLToPath(new URL("./bridge-server.mjs", import.meta.url)),
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A generous allowance for a slow machine; a concurrent starter waits out the
// same allowance.
const STARTUP_TIMEOUT_MS = 60_000;
const SERVICE_LOG_LIMIT = 5 * 1024 * 1024;
class BridgeTransportError extends Error {}
const unavailable = (method, path) =>
  new BridgeTransportError(
    path === "/_bridge-service/refresh"
      ? "Bridge did not answer its code check; nothing was restarted"
      : method === "POST"
        ? "Bridge shutdown request was not acknowledged; shutdown may still be in progress. No unrelated process was signalled"
        : "Bridge service did not respond; no process was stopped or replaced",
  );
function readPrivate(path) {
  const s = lstatSync(path);
  assertOwnerOnly(s, {
    kind: "file",
    maxBytes: 8192,
    message: "Unsafe bridge service ownership record",
  });
  return JSON.parse(readFileSync(path, "utf8"));
}
function record(options) {
  try {
    return readPrivate(join(options.directory, "service.json"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
}
function optionsFor(options) {
  const o = { ...defaults, ...options };
  o.rootPath = realpathSync(o.root);
  o.root = sha256(o.rootPath);
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535)
    throw Error("Invalid bridge port");
  return o;
}
async function request(
  o,
  owner,
  method = "GET",
  retry = true,
  path = "/_bridge-service",
) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${o.port}${path}`, {
      method,
      headers: owner ? { "X-Bridge-Control": owner.token } : {},
      signal: AbortSignal.timeout(1000),
    });
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") return;
    if (
      method === "GET" &&
      retry &&
      ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(error.cause?.code)
    ) {
      await pause(25);
      return request(o, owner, method, false, path);
    }
    throw unavailable(method, path);
  }
  // A relay started before page-load refresh existed has no such route.
  if (owner && path === "/_bridge-service/refresh" && response.status === 404)
    return { unsupported: true };
  if (!owner || !response.ok)
    throw Error(
      "Bridge port belongs to an unverified listener; refusing to replace it",
    );
  let data;
  try {
    data = await response.json();
  } catch (error) {
    // A timeout or disconnected socket can also interrupt the response body.
    // Malformed JSON is an identity failure, never transient silence.
    if (!(error instanceof SyntaxError)) throw unavailable(method, path);
    throw error;
  }
  if (
    data.root !== o.root ||
    data.instance !== owner.instance ||
    data.pid !== owner.pid ||
    data.version !== 1
  )
    throw Error(
      "Bridge ownership does not match this project; refusing to replace it",
    );
  return data;
}
function verifyRecord(o, owner) {
  if (
    owner &&
    (owner.root !== o.root ||
      owner.port !== o.port ||
      !Number.isInteger(owner.pid) ||
      typeof owner.token !== "string" ||
      !/^[a-f0-9]{64}$/.test(owner.token))
  )
    throw Error(
      "Bridge ownership record belongs to another service. If this project was moved by an older version, stop its old relay and remove .local/bridge-service/service.json",
    );
}
/** True when the record was written by this project's relay before the project folder was moved
 * or renamed: the record lives in this project's own private runtime directory, it names the
 * project's former real path, that path matches the recorded hash, and nothing exists there any
 * more. A different project pointed at this directory (its path still exists) is not adopted. */
function movedRecord(o, owner) {
  return Boolean(
    owner &&
    owner.root !== o.root &&
    typeof owner.rootPath === "string" &&
    sha256(owner.rootPath) === owner.root &&
    !existsSync(owner.rootPath),
  );
}
/** Retire a moved project's record: if its relay is still running (proved by the record's
 * control token), ask it to shut down through the authenticated endpoint, then drop the record
 * so a fresh relay starts for the new location. An unverified listener is still refused. */
async function retireMovedRecord(o, owner) {
  const previous = { ...o, root: owner.root };
  verifyRecord(previous, owner);
  await stopVerified(previous, owner);
  try {
    unlinkSync(join(o.directory, "service.json"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
/** Start once, or reconnect to this project's already-running service. */
export async function ensureBridge(options = {}) {
  const o = optionsFor(options);
  privateDirectory(o.directory);
  const lock = join(o.directory, "start.lock");
  let descriptor;
  // A concurrent caller waits out the lock holder's whole startup allowance.
  const lockDeadline = Date.now() + STARTUP_TIMEOUT_MS + 5000;
  while (Date.now() < lockDeadline) {
    const owner = record(o);
    if (movedRecord(o, owner)) {
      await retireMovedRecord(o, owner);
      continue;
    }
    verifyRecord(o, owner);
    const live = await request(o, owner);
    if (live) return { ...live, reused: true };
    try {
      descriptor = openSync(lock, "wx", 0o600);
      writeSync(descriptor, JSON.stringify({ pid: process.pid }));
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let stat;
      try {
        stat = lstatSync(lock);
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      let abandoned = false;
      try {
        const pending = readPrivate(lock);
        if (!Number.isInteger(pending.pid))
          throw Error("Invalid bridge start lock");
        try {
          process.kill(pending.pid, 0);
        } catch (error) {
          if (error.code === "ESRCH") abandoned = true;
          else throw error;
        }
      } catch (error) {
        // An interrupted exclusive-create may leave an empty, owned lock.
        if (error.code === "ENOENT") continue;
        if (error instanceof SyntaxError && stat.size === 0)
          abandoned = Date.now() - stat.mtimeMs > 5000;
        else throw error;
      }
      // A concurrent starter may remove the abandoned lock first.
      if (abandoned) {
        try {
          if (lstatSync(lock).ino === stat.ino) unlinkSync(lock);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      await pause(50);
    }
  }
  if (descriptor === undefined)
    throw Error("Timed out waiting for bridge startup");
  try {
    const owner = record(o);
    verifyRecord(o, owner);
    const live = await request(o, owner);
    if (live) return { ...live, reused: true };
    const log = join(o.directory, "service.log");
    try {
      const stat = lstatSync(log);
      assertOwnerOnly(stat, {
        kind: "file",
        message: "Unsafe bridge log",
      });
      // Only the log's tail is read; keep one older generation.
      if (stat.size > SERVICE_LOG_LIMIT) renameSync(log, `${log}.1`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const output = openSync(log, "a", 0o600);
    const child = fork(o.entry, [], {
      detached: true,
      execArgv: [],
      stdio: ["ignore", output, output, "ipc"],
    });
    closeSync(output);
    let timer;
    const ready = new Promise((resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            Error("Bridge startup timed out; inspect its private service log"),
          ),
        STARTUP_TIMEOUT_MS,
      );
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(
          Error(
            `Bridge failed to start (${code}); inspect its private service log`,
          ),
        ),
      );
      child.once("message", (message) => {
        if (message?.kind === "ready") resolve(message.status);
        else reject(Error("Bridge returned an invalid startup response"));
      });
    });
    // If the send below throws, nothing awaits `ready`; its later rejection
    // (the child's exit) must not surface as an unhandled one.
    ready.catch(() => {});
    try {
      // Inside the try so a failed send still clears the startup timer and
      // stops the child.
      child.send({
        version: 1,
        directory: o.directory,
        root: o.root,
        rootPath: o.rootPath,
        port: o.port,
        token: randomBytes(32).toString("hex"),
        instance: randomBytes(16).toString("hex"),
      });
      await ready;
      const started = record(o);
      verifyRecord(o, started);
      const status = await request(o, started);
      if (!status) throw Error("Bridge exited during startup");
      return { ...status, reused: false };
    } catch (error) {
      child.kill("SIGTERM");
      throw error;
    } finally {
      clearTimeout(timer);
      if (child.connected) child.disconnect();
      child.unref();
    }
  } finally {
    closeSync(descriptor);
    unlinkSync(lock);
  }
}
export async function bridgeStatus(options = {}) {
  const o = optionsFor(options),
    owner = record(o);
  verifyRecord(o, owner);
  return (await request(o, owner)) ?? { version: 1, running: false };
}
export async function stopBridge(options = {}) {
  const o = optionsFor(options),
    owner = record(o);
  if (movedRecord(o, owner)) {
    await retireMovedRecord(o, owner);
    return { running: false };
  }
  verifyRecord(o, owner);
  return stopVerified(o, owner);
}
async function stopVerified(o, owner) {
  const live = await request(o, owner);
  if (!live) return { running: false };
  if (!(await request(o, owner, "POST"))) return { running: false };
  // Shutdown closes open connections before exiting.
  // Once acknowledged, temporary silence is expected; it is not permission
  // to kill or replace a listener. Keep all ownership checks on every reply.
  // One in-flight status request can add at most its one-second timeout.
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await pause(Math.min(50, deadline - Date.now()));
    if (Date.now() >= deadline) break;
    try {
      // The outer loop owns retries, so this read cannot add a second timeout.
      if (!(await request(o, owner, "GET", false))) return { running: false };
    } catch (error) {
      if (!(error instanceof BridgeTransportError)) throw error;
    }
  }
  throw Error(
    "Bridge shutdown was acknowledged but exit is still pending; no unrelated process was signalled",
  );
}
/**
 * Restart the relay if its code on disk has changed since it started, once its
 * work in progress has finished. The relay decides both: it compares the files
 * with what it loaded, and exits only when idle. This waits for that exit and
 * starts the new code. Returns `refreshed: false` with a `reason` when nothing
 * needed doing.
 */
export async function refreshBridge(options = {}) {
  const o = optionsFor(options),
    owner = record(o);
  if (!owner || movedRecord(o, owner))
    return { refreshed: false, reason: "not-running" };
  verifyRecord(o, owner);
  const reply = await request(
    o,
    owner,
    "POST",
    true,
    "/_bridge-service/refresh",
  );
  if (!reply) return { refreshed: false, reason: "not-running" };
  if (reply.unsupported) return { refreshed: false, reason: "unsupported" };
  if (reply.stale !== true) return { refreshed: false, reason: "current" };
  options.onStale?.({ busy: reply.busy === true });
  const deadline = Date.now() + (options.retireTimeoutMs ?? 60 * 60_000);
  while (Date.now() < deadline) {
    await pause(options.pollMs ?? 250);
    try {
      if (!(await request(o, owner, "GET", false))) {
        const started = await ensureBridge(options);
        return { ...started, refreshed: true };
      }
    } catch (error) {
      if (!(error instanceof BridgeTransportError)) throw error;
    }
  }
  throw Error(
    "Bridge code changed, but its work in progress did not finish within the hour; it keeps running the old code",
  );
}

/**
 * For a launcher (the dev server or the app server): call on each page load.
 * One refresh runs at a time; a page load waits for it at most `waitMs`, then
 * the page is served anyway and the restart finishes in the background.
 */
export function pageLoadRefresher(
  options = {},
  {
    waitMs = 15_000,
    log = (message) => console.log(message),
    warn = (message) => console.error(message),
  } = {},
) {
  let running,
    told = false;
  return () => {
    running ??= refreshBridge({
      ...options,
      onStale: ({ busy }) =>
        log(
          busy
            ? "Study bridge code changed; restarting it once its work in progress finishes"
            : "Study bridge code changed; restarting it",
        ),
    })
      .then((result) => {
        if (result.refreshed)
          log("Study bridge restarted with the changed code");
        else if (result.reason === "unsupported" && !told) {
          told = true;
          warn(
            "The running study bridge predates automatic restarts; restart it once with npm run bridge:stop, then npm run bridge:start",
          );
        }
      })
      .catch((error) =>
        warn(`Study bridge could not be refreshed: ${error.message}`),
      )
      .finally(() => (running = undefined));
    let timer;
    return Promise.race([
      running,
      new Promise((done) => {
        timer = setTimeout(done, waitMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const command = process.argv[2] ?? "start";
    if (!["start", "status", "stop"].includes(command))
      throw Error("Use bridge-service.mjs start|status|stop");
    const result = await {
      start: ensureBridge,
      status: bridgeStatus,
      stop: stopBridge,
    }[command]();
    // Management secrets stay in the owner-only runtime record.
    console.log(
      JSON.stringify(
        {
          running: result.running ?? true,
          pid: result.pid,
          reused: result.reused,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
