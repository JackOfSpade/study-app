import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  bridgeStatus,
  ensureBridge,
  pageLoadRefresher,
  refreshBridge,
  stopBridge,
} from "../scripts/bridge-service.mjs";
import { sha256 } from "../scripts/lib/digest.mjs";
const manager = new URL("../scripts/bridge-service.mjs", import.meta.url).href;
const serverModule = new URL("../scripts/bridge-server.mjs", import.meta.url)
  .href;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A free port below the ranges the system hands out for port 0 (Linux
 * 32768-60999, macOS 49152-65535): other tests in the run take those for
 * their own servers, and one could take this port between our check and
 * the relay binding it, which the relay rightly refuses as an unverified
 * listener. */
async function quietPort() {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 12000);
    const server = createServer();
    const free = await new Promise((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (free) {
      await new Promise((resolve) => server.close(resolve));
      return port;
    }
  }
}
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "bridge-life-"));
  const port = await quietPort();
  const entry = join(root, "relay.mjs");
  writeFileSync(
    entry,
    `import {bootstrapBridge} from ${JSON.stringify(serverModule)};bootstrapBridge();`,
  );
  const options = { root, port, entry, directory: join(root, "runtime") };
  const api = async (path, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(path === "/api/bridge" ? { Origin: "http://127.0.0.1:5173" } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  return {
    root,
    options,
    api,
    async close() {
      // Under a loaded suite the one-second acknowledgement window can lapse.
      // Stopping is idempotent, so teardown asks once more before failing.
      await stopBridge(options).catch((error) => {
        if (!/not acknowledged/.test(error.message)) throw error;
        return stopBridge(options);
      });
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function launcher(options) {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {ensureBridge} from ${JSON.stringify(manager)};console.log(JSON.stringify(await ensureBridge(${JSON.stringify(options)})));`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "",
    errors = "";
  child.stdout.on("data", (part) => (output += part));
  child.stderr.on("data", (part) => (errors += part));
  const code = await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(code, 0, errors);
  return JSON.parse(output.trim());
}

test("a relay that needs over ten seconds to start still starts", async () => {
  const f = await fixture();
  try {
    // A synchronous delay stands in for a slow machine at startup.
    writeFileSync(
      f.options.entry,
      `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10500);\n` +
        readFileSync(f.options.entry, "utf8"),
    );
    const [one, two] = await Promise.all([
      launcher(f.options),
      launcher(f.options),
    ]);
    assert.equal(one.pid, two.pid);
    assert.equal((await bridgeStatus(f.options)).pid, one.pid);
  } finally {
    await f.close();
  }
});

async function controlledService(handler) {
  const f = await fixture();
  const owner = {
    version: 1,
    root: sha256(realpathSync(f.root)),
    port: f.options.port,
    pid: process.pid,
    instance: "synthetic-shutdown",
    token: "a".repeat(64),
    running: true,
  };
  mkdirSync(f.options.directory, { mode: 0o700 });
  writeFileSync(
    join(f.options.directory, "service.json"),
    JSON.stringify(owner),
    { mode: 0o600 },
  );
  const server = createServer((req, res) => {
    assert.equal(req.headers["x-bridge-control"], owner.token);
    handler(req, res, () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(owner));
    });
  });
  await new Promise((resolve) =>
    server.listen(f.options.port, "127.0.0.1", resolve),
  );
  const close = async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  };
  return {
    ...f,
    close,
    cleanup: async () => {
      await close();
      rmSync(f.root, { recursive: true, force: true });
    },
  };
}

test("acknowledged shutdown tolerates temporary unresponsive health checks until its socket closes", async () => {
  let stopping = false,
    posts = 0,
    timer;
  const f = await controlledService((req, _res, answer) => {
    if (req.method === "POST") {
      posts++;
      stopping = true;
      answer();
      timer = setTimeout(() => void f.close(), 1600);
    } else if (!stopping) answer();
  });
  try {
    assert.deepEqual(await stopBridge(f.options), { running: false });
    assert.equal(
      posts,
      1,
      "shutdown is requested once, never signalled or repeated",
    );
  } finally {
    clearTimeout(timer);
    await f.cleanup();
  }
});

test("a shutdown request with no acknowledgement reports that its outcome is uncertain", async () => {
  let posts = 0;
  const f = await controlledService((req, _res, answer) => {
    if (req.method === "POST") posts++;
    else answer();
  });
  try {
    await assert.rejects(
      stopBridge(f.options),
      /not acknowledged.*may still be in progress/,
    );
    assert.equal(posts, 1);
  } finally {
    await f.cleanup();
  }
});

test("shutdown waiting never adopts an unverified listener after its acknowledged request", async () => {
  let stopping = false,
    posts = 0;
  const f = await controlledService((req, res, answer) => {
    if (req.method === "POST") {
      posts++;
      stopping = true;
      answer();
    } else if (stopping) {
      res.writeHead(403);
      res.end("{}");
    } else answer();
  });
  try {
    await assert.rejects(stopBridge(f.options), /unverified listener/);
    assert.equal(posts, 1);
  } finally {
    await f.cleanup();
  }
});

test(
  "acknowledged shutdown waiting has a bounded deadline and reports pending exit accurately",
  { timeout: 15000 },
  async () => {
    let posts = 0;
    const f = await controlledService((req, _res, answer) => {
      if (req.method === "POST") posts++;
      answer();
    });
    try {
      await assert.rejects(
        stopBridge(f.options),
        /shutdown was acknowledged but exit is still pending/,
      );
      assert.equal(posts, 1);
    } finally {
      await f.cleanup();
    }
  },
);

test("unresponsive startup and pre-shutdown checks remain conservative", async () => {
  let posts = 0;
  const f = await controlledService((req) => {
    if (req.method === "POST") posts++;
  });
  try {
    await assert.rejects(ensureBridge(f.options), /did not respond/);
    await assert.rejects(stopBridge(f.options), /did not respond/);
    assert.equal(posts, 0, "an unverified listener never receives shutdown");
    assert.throws(
      () => readFileSync(join(f.options.directory, "start.lock")),
      /ENOENT/,
    );
    assert.throws(
      () => readFileSync(join(f.options.directory, "service.log")),
      /ENOENT/,
    );
  } finally {
    await f.cleanup();
  }
});

test("concurrent starters reuse one bridge; management rejects browser origins and missing tokens", async () => {
  const f = await fixture();
  try {
    const starts = await Promise.all(
      Array.from({ length: 6 }, () => ensureBridge(f.options)),
    );
    assert.equal(new Set(starts.map((s) => s.pid)).size, 1);
    assert.equal(starts.filter((s) => !s.reused).length, 1);
    assert.equal((await f.api("/_bridge-service", {})).status, 403);
    const owner = JSON.parse(
      readFileSync(join(f.options.directory, "service.json"), "utf8"),
    );
    assert.equal(
      (
        await f.api(
          "/_bridge-service",
          {},
          { "X-Bridge-Control": owner.token, Origin: "http://127.0.0.1:5173" },
        )
      ).status,
      403,
    );
    assert.equal((await bridgeStatus(f.options)).running, true);
    await assert.rejects(
      ensureBridge({ ...f.options, root: tmpdir() }),
      /another service/,
    );
    assert.equal((await bridgeStatus(f.options)).running, true);
  } finally {
    await f.close();
  }
});

test("moving the project folder retires the old relay and starts a fresh one", async () => {
  const f = await fixture();
  const moved = `${f.root}-moved`;
  const movedOptions = {
    ...f.options,
    root: moved,
    entry: join(moved, "relay.mjs"),
    directory: join(moved, "runtime"),
  };
  try {
    const first = await ensureBridge(f.options);
    const owner = JSON.parse(
      readFileSync(join(f.options.directory, "service.json"), "utf8"),
    );
    assert.equal(owner.rootPath, realpathSync(f.root));
    // The relay keeps running from the old location while the folder is renamed.
    renameSync(f.root, moved);
    writeFileSync(
      movedOptions.entry,
      readFileSync(movedOptions.entry, "utf8").replaceAll(f.root, moved),
    );
    const second = await ensureBridge(movedOptions);
    assert.equal(second.reused, false);
    assert.notEqual(second.pid, first.pid);
    // The old relay was asked to shut down through its authenticated endpoint.
    assert.throws(() => process.kill(first.pid, 0), { code: "ESRCH" });
    assert.equal((await bridgeStatus(movedOptions)).running, true);
  } finally {
    await stopBridge(movedOptions).catch(() => {});
    rmSync(moved, { recursive: true, force: true });
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("a record from a project path that still exists is never adopted", async () => {
  const f = await fixture();
  const other = mkdtempSync(join(tmpdir(), "bridge-other-"));
  try {
    await ensureBridge(f.options);
    await assert.rejects(
      ensureBridge({ ...f.options, root: other }),
      /another service/,
    );
    assert.equal((await bridgeStatus(f.options)).running, true);
  } finally {
    rmSync(other, { recursive: true, force: true });
    await f.close();
  }
});

test("an unrelated listener is neither adopted nor stopped", async () => {
  const f = await fixture();
  const unrelated = createServer((_req, res) => {
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) =>
    unrelated.listen(f.options.port, "127.0.0.1", resolve),
  );
  try {
    await assert.rejects(ensureBridge(f.options), /unverified listener/);
    await assert.rejects(stopBridge(f.options), /unverified listener/);
    assert.equal(unrelated.listening, true);
  } finally {
    await new Promise((resolve) => unrelated.close(resolve));
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("the actual dev-launcher shutdown stops its app child and leaves the bridge reusable", async () => {
  const f = await fixture();
  const client = join(f.root, "client.mjs");
  writeFileSync(
    client,
    "console.log('SYNTHETIC_CLIENT_READY');setInterval(()=>{},1000);",
  );
  const dev = new URL("../scripts/dev.mjs", import.meta.url).href;
  let current;
  async function start() {
    current = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {startDev} from ${JSON.stringify(dev)};await startDev({bridgeOptions:${JSON.stringify(f.options)},clientEntry:${JSON.stringify(client)},clientArgs:[]});`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await new Promise((resolve, reject) => {
      let text = "";
      const timer = setTimeout(
        () => reject(Error("Synthetic relay did not start")),
        10000,
      );
      current.stdout.on("data", (part) => {
        text += part;
        if (text.includes("SYNTHETIC_CLIENT_READY")) {
          clearTimeout(timer);
          resolve();
        }
      });
      current.once("exit", (code) => {
        clearTimeout(timer);
        reject(Error(`App launcher exited early (${code})`));
      });
    });
  }
  async function stop() {
    const child = current;
    current = undefined;
    if (!child) return;
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    assert.equal(await exit, 0);
  }
  try {
    await start();
    const first = await bridgeStatus(f.options);
    await stop();
    assert.equal((await bridgeStatus(f.options)).pid, first.pid);
    await start();
    assert.equal((await bridgeStatus(f.options)).pid, first.pid);
    await stop();
  } finally {
    await stop();
    await f.close();
  }
});

test("a starter rotates an oversized service log before the relay writes to it", async () => {
  const f = await fixture();
  try {
    mkdirSync(f.options.directory, { mode: 0o700 });
    const log = join(f.options.directory, "service.log");
    writeFileSync(log, "x".repeat(5 * 1024 * 1024 + 1), { mode: 0o600 });
    assert.equal((await ensureBridge(f.options)).running, true);
    assert.equal(statSync(`${log}.1`).size, 5 * 1024 * 1024 + 1);
    assert.ok(statSync(log).size < 1024 * 1024);
    assert.equal(statSync(log).mode & 0o777, 0o600);
  } finally {
    await f.close();
  }
});

test("failed and interrupted startup leave the next launcher able to recover", async () => {
  const f = await fixture();
  try {
    const bad = join(f.root, "bad-relay.mjs");
    writeFileSync(bad, "process.exit(3);");
    await assert.rejects(
      ensureBridge({ ...f.options, entry: bad }),
      /failed to start/,
    );
    const lock = join(f.options.directory, "start.lock");
    writeFileSync(lock, "", { mode: 0o600 });
    const old = new Date(Date.now() - 10000);
    utimesSync(lock, old, old);
    assert.equal((await ensureBridge(f.options)).running, true);
  } finally {
    await f.close();
  }
});

/** A fixture whose relay hashes its own small code folder, so a test can
 * "edit the bridge's code" without touching scripts/. `claude` is module
 * source for a fake gateway, evaluated in the relay process. */
async function codeFixture(claude) {
  const f = await fixture();
  const code = join(f.root, "code");
  mkdirSync(code);
  writeFileSync(join(code, "prompt.mjs"), "export const v = 1;\n");
  writeFileSync(
    f.options.entry,
    `import {bootstrapBridge} from ${JSON.stringify(serverModule)};` +
      (claude ? `const claude = ${claude};` : "") +
      `bootstrapBridge({codeDirectory: ${JSON.stringify(code)}${claude ? ", claude" : ""}});`,
  );
  return {
    ...f,
    edit: (text) => writeFileSync(join(code, "prompt.mjs"), text),
  };
}

test("a page load restarts a relay whose code changed and leaves current code running", async () => {
  const f = await codeFixture();
  try {
    const first = await ensureBridge(f.options);
    assert.deepEqual(await refreshBridge(f.options), {
      refreshed: false,
      reason: "current",
    });
    assert.equal((await bridgeStatus(f.options)).pid, first.pid);

    f.edit("export const v = 2;\n");
    const logs = [];
    const refresh = pageLoadRefresher(f.options, {
      log: (m) => logs.push(m),
      warn: (m) => logs.push(`warn: ${m}`),
    });
    await refresh();
    const second = await bridgeStatus(f.options);
    assert.notEqual(second.pid, first.pid);
    assert.deepEqual(logs, [
      "Study bridge code changed; restarting it",
      "Study bridge restarted with the changed code",
    ]);
    // The new process loaded the edited code, so it is current again.
    assert.equal((await refreshBridge(f.options)).reason, "current");
    assert.equal((await bridgeStatus(f.options)).pid, second.pid);
  } finally {
    await f.close();
  }
});

test("changed code waits for work in progress, which finishes undisturbed", async () => {
  const f = await codeFixture(
    `{enabled: () => true, busy: () => 0, run: () => new Promise((r) => setTimeout(() => r({ok: true}), 1200))}`,
  );
  try {
    const first = await ensureBridge(f.options);
    const order = [];
    const work = f
      .api("/api/bridge", { operation: "lesson-chat", payload: {} })
      .then((reply) => (order.push("work"), reply));
    await wait(200);
    f.edit("export const v = 2;\n");
    let stale;
    const refreshed = refreshBridge({
      ...f.options,
      onStale: (s) => (stale = s),
    }).then((r) => (order.push("restart"), r));
    const [reply, result] = await Promise.all([work, refreshed]);
    assert.deepEqual(reply, { status: 200, data: { ok: true } });
    assert.deepEqual(stale, { busy: true });
    assert.equal(result.refreshed, true);
    assert.notEqual(result.pid, first.pid);
    assert.deepEqual(order, ["work", "restart"]);
  } finally {
    await f.close();
  }
});

test("calls a reloaded page will come back for hold the restart", async () => {
  // The gateway reports one call owed for 900 ms after the relay starts.
  const f = await codeFixture(
    `(() => { const t = Date.now(); return {enabled: () => true, run: async () => ({}), busy: () => (Date.now() - t < 900 ? 1 : 0)}; })()`,
  );
  try {
    const first = await ensureBridge(f.options);
    f.edit("export const v = 2;\n");
    const before = Date.now();
    const result = await refreshBridge(f.options);
    assert.equal(result.refreshed, true);
    assert.notEqual(result.pid, first.pid);
    assert.ok(Date.now() - before >= 400, "waited for the owed call");
  } finally {
    await f.close();
  }
});

test("an open listening events stream does not hold off a restart", async () => {
  const f = await codeFixture();
  const stream = new AbortController();
  try {
    const code = join(f.root, "code");
    // A listen route whose events stream stays open, as a mic that is on does.
    writeFileSync(
      f.options.entry,
      `import {bootstrapBridge} from ${JSON.stringify(serverModule)};` +
        `const listen = {busy: () => 0, closeAll() {}, async route(req, res) {` +
        `if (req.url !== "/api/listen/events") return false;` +
        `res.writeHead(200);res.write("{}\\n");return true;}};` +
        `bootstrapBridge({codeDirectory: ${JSON.stringify(code)}, listen});`,
    );
    await ensureBridge(f.options);
    const reading = fetch(
      `http://127.0.0.1:${f.options.port}/api/listen/events`,
      { method: "POST", body: "{}", signal: stream.signal },
    ).then((r) => r.body.getReader().read());
    reading.catch(() => {});
    await reading;
    f.edit("export const v = 2;\n");
    let stale;
    const result = await refreshBridge({
      ...f.options,
      retireTimeoutMs: 8000,
      onStale: (s) => (stale = s),
    });
    // The stream is open, yet the relay was idle and restarted at once.
    assert.deepEqual(stale, { busy: false });
    assert.equal(result.refreshed, true);
  } finally {
    stream.abort();
    await f.close();
  }
});

test("the refresh check needs the owner's token and never accepts a browser", async () => {
  const f = await codeFixture();
  try {
    await ensureBridge(f.options);
    assert.equal((await f.api("/_bridge-service/refresh", {})).status, 403);
    const owner = JSON.parse(
      readFileSync(join(f.options.directory, "service.json"), "utf8"),
    );
    assert.equal(
      (
        await f.api(
          "/_bridge-service/refresh",
          {},
          { "X-Bridge-Control": owner.token, Origin: "http://127.0.0.1:5173" },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await f.api("/_bridge-service/refresh", undefined, {
          "X-Bridge-Control": owner.token,
        })
      ).status,
      405,
    );
    assert.equal((await refreshBridge(f.options)).reason, "current");
  } finally {
    await f.close();
  }
});

test("refreshing with no relay running starts nothing", async () => {
  const f = await codeFixture();
  try {
    assert.deepEqual(await refreshBridge(f.options), {
      refreshed: false,
      reason: "not-running",
    });
    assert.equal((await bridgeStatus(f.options)).running, false);
  } finally {
    await f.close();
  }
});

test("a relay from before page-load refresh gets a one-time hint, not a restart", async () => {
  const f = await controlledService((req, res, identity) => {
    if (req.url === "/_bridge-service/refresh") {
      res.writeHead(404, { "Content-Type": "application/json" });
      return res.end('{"error":"Not found"}');
    }
    identity();
  });
  try {
    assert.deepEqual(await refreshBridge(f.options), {
      refreshed: false,
      reason: "unsupported",
    });
    const warnings = [];
    const refresh = pageLoadRefresher(f.options, {
      log: () => {},
      warn: (m) => warnings.push(m),
    });
    await refresh();
    await refresh();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /bridge:stop/);
  } finally {
    await f.cleanup();
  }
});
