import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAppServer, waitForBridge } from "../scripts/serve.mjs";

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}
async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "study-production-"));
  const root = join(directory, "dist");
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "index.html"), "<title>Synthetic app</title>");
  await writeFile(
    join(root, "assets/main-abcdefgh.js"),
    "export const main = 1;",
  );
  await writeFile(join(root, "curriculum.json"), '{"synthetic":true}');
  await writeFile(join(directory, "secret"), "outside the build");
  await symlink(join(directory, "secret"), join(root, "escape.txt"));
  const bridge = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        path: req.url,
        origin: req.headers.origin,
        method: req.method,
        body: Buffer.concat(chunks).toString(),
      }),
    );
  });
  const bridgePort = await listen(bridge);
  let restarts = 0;
  const refreshes = [];
  const server = await createAppServer({
    directory: root,
    bridgePort,
    restartBridge: async () => {
      restarts++;
    },
    refreshBridge: async () => {
      refreshes.push(Date.now());
    },
  });
  const port = await listen(server);
  t.after(async () => {
    await close(server);
    await close(bridge);
    await rm(directory, { recursive: true, force: true });
  });
  return {
    refreshes,
    server,
    bridge,
    port,
    url: `http://127.0.0.1:${port}`,
    restarts: () => restarts,
  };
}

test("production serves the built app with fresh HTML and immutable hashed assets", async (t) => {
  const { url } = await fixture(t);
  for (const path of ["/", "/index.html"]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(await response.text(), /Synthetic/);
  }
  const asset = await fetch(url + "/assets/main-abcdefgh.js?v=1");
  assert.match(asset.headers.get("content-type"), /javascript/);
  assert.match(asset.headers.get("cache-control"), /immutable/);
  assert.equal(
    (await fetch(url + "/curriculum.json")).headers.get("cache-control"),
    "no-store",
  );
  const head = await fetch(url + "/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const health = await (await fetch(url + "/_app-health")).json();
  assert.equal(health.service, "study-app");
  assert.match(health.build, /^[a-f0-9]{64}$/);
});

test("production refuses traversal, build symlinks, unknown hosts and static writes", async (t) => {
  const { url, port } = await fixture(t);
  for (const path of [
    "/missing",
    "/escape.txt",
    "/.env",
    "/%2e%2e%2fsecret",
    "/%5c..%5csecret",
    "/assets/",
  ]) {
    assert.equal((await fetch(url + path)).status, 404, path);
  }
  assert.equal((await fetch(url + "/%zz")).status, 400);
  const denied = await new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/status",
        headers: { Host: "attacker.invalid" },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(denied, 403);
  assert.equal((await fetch(url + "/", { method: "POST" })).status, 405);
});

test("production forwards exact API bodies/origins and reports relay outages", async (t) => {
  const { url, bridge, restarts } = await fixture(t);
  const body = JSON.stringify({ text: "Synthetic 🧟 evidence" });
  const response = await fetch(url + "/api/bridge?request=one", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body,
  });
  assert.deepEqual(await response.json(), {
    path: "/api/bridge?request=one",
    origin: url,
    method: "POST",
    body,
  });
  await close(bridge);
  const down = await fetch(url + "/api/status");
  assert.equal(down.status, 502);
  // The client reads a JSON reason, and a dead bridge is relaunched.
  assert.match((await down.json()).error, /restarting/);
  assert.equal(restarts(), 1);
});

test("a caller leaving mid-request does not restart a healthy bridge", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "study-production-"));
  await writeFile(
    join(directory, "index.html"),
    "<title>Synthetic app</title>",
  );
  let reached;
  const arrived = new Promise((resolve) => (reached = resolve));
  // A bridge still working on an AI task: it never answers in this test.
  const bridge = createServer(() => reached());
  const bridgePort = await listen(bridge);
  let restarts = 0;
  const server = await createAppServer({
    directory,
    bridgePort,
    restartBridge: async () => {
      restarts++;
    },
  });
  const port = await listen(server);
  t.after(async () => {
    await close(server);
    await close(bridge);
    await rm(directory, { recursive: true, force: true });
  });
  const leaving = new AbortController();
  const pending = fetch(`http://127.0.0.1:${port}/api/bridge`, {
    method: "POST",
    body: "{}",
    signal: leaving.signal,
  });
  await arrived;
  leaving.abort();
  await assert.rejects(pending);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(restarts, 0);
});

test("production refuses startup without a built entry point", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "study-no-build-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(createAppServer({ directory }), { code: "ENOENT" });
});

test("startup waits for a bridge that cannot be started, saying each reason once", async () => {
  const failures = [
    "Bridge ownership record belongs to another service",
    "Bridge ownership record belongs to another service",
    "Bridge service did not respond",
  ];
  const reported = [];
  const pauses = [];
  let calls = 0;
  const result = await waitForBridge(
    async () => {
      calls++;
      if (failures.length) throw Error(failures.shift());
      return { reused: true };
    },
    {
      retryMs: 15_000,
      report: (message) => reported.push(message),
      pause: async (ms) => void pauses.push(ms),
    },
  );
  assert.deepEqual(result, { reused: true });
  assert.equal(calls, 4);
  assert.deepEqual(pauses, [15_000, 15_000, 15_000]);
  assert.deepEqual(reported, [
    "Study bridge could not be started: Bridge ownership record belongs to another service; trying again every 15 s",
    "Study bridge could not be started: Bridge service did not respond; trying again every 15 s",
  ]);
});

test("only a page load asks the bridge whether its code changed", async (t) => {
  const f = await fixture(t);
  const get = async (path) =>
    (await fetch(`http://127.0.0.1:${f.port}${path}`)).status;
  assert.equal(await get("/assets/main-abcdefgh.js"), 200);
  assert.equal(await get("/curriculum.json"), 200);
  assert.equal(await get("/api/status"), 200);
  assert.equal(f.refreshes.length, 0);
  assert.equal(await get("/"), 200);
  assert.equal(await get("/index.html?x=1"), 200);
  assert.equal(f.refreshes.length, 2);
});
