import { sha256 } from "./lib/digest.mjs";
import { createServer, request } from "node:http";
import { open, readFile, realpath } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ensureBridge, pageLoadRefresher } from "./bridge-service.mjs";
import { stampConsole } from "./lib/stamp-console.mjs";

/** Live class requests that may legitimately stay silent past the proxy's
 * idle limit (scripts/live-route.mjs). */
const LIVE_SLOW_PATHS = new Set([
  "/api/live/open",
  "/api/live/turn",
  "/api/live/restart",
]);
/** The reply that carries a listening session's transcripts stays open, and
 * silent while the learner is, for as long as the microphone is on
 * (scripts/listen-route.mjs). */
const LISTEN_EVENTS_PATH = "/api/listen/events";
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8",
};

/** Serve only a built client, keeping the existing browser origin and saves.
 * The bridge keeps ownership of its credentials and API validation. */
export async function createAppServer({
  directory = fileURLToPath(new URL("../dist", import.meta.url)),
  bridgePort = 4318,
  restartBridge,
  // Called before the page itself is served: restarts a bridge whose code has
  // changed, once idle (bridge-service.mjs pageLoadRefresher).
  refreshBridge,
} = {}) {
  // A bridge that died after startup is relaunched on the next API call.
  let restarting = null;
  const reviveBridge = () => {
    if (!restartBridge) return;
    restarting ??= Promise.resolve()
      .then(restartBridge)
      .catch((error) =>
        console.error(`Study bridge restart failed: ${error.message}`),
      )
      .finally(() => (restarting = null));
  };
  const root = await realpath(directory);
  const build = sha256(await readFile(resolve(root, "index.html")));
  return createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const fail = (code, text) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    // Loopback binding plus Host validation prevents DNS-rebinding access.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? ""))
      return fail(403, "Host denied");
    if (req.url?.startsWith("/api/")) {
      const proxy = request(
        {
          hostname: "127.0.0.1",
          port: bridgePort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${bridgePort}` },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers);
          upstream.on("error", () => res.destroy());
          upstream.pipe(res);
        },
      );
      // Why this server ended the proxy itself: such an error is no sign that
      // the bridge died, so it is not restarted for it.
      let ended;
      const end = (why) => {
        ended ??= why;
        proxy.destroy();
      };
      // An AI task legitimately outlasts this; the gateway enforces its own limit.
      // A photo request searches, downloads and then asks Claude, so it does too.
      // So does a live class: its opening reads the whole plan before it
      // answers, and a turn may think for a while before its first sentence.
      if (
        req.url !== "/api/bridge" &&
        req.url !== "/api/classroom/picture" &&
        !LIVE_SLOW_PATHS.has(req.url) &&
        req.url !== LISTEN_EVENTS_PATH
      )
        proxy.setTimeout(65_000, () => end("timeout"));
      proxy.on("error", () => {
        if (ended === "client") return;
        if (ended !== "timeout") reviveBridge();
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        if (ended === "timeout") {
          res.writeHead(504, { "Content-Type": "application/json" });
          return res.end(
            JSON.stringify({ error: "Study bridge did not answer in time" }),
          );
        }
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error:
              "Study bridge unavailable; it is restarting. Retry in a moment.",
          }),
        );
      });
      req.on("aborted", () => end("client"));
      res.on("close", () => end("client"));
      req.pipe(proxy);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      return fail(405, "Method not allowed");
    }
    if (req.url === "/_app-health") {
      res.setHeader("Content-Type", "application/json");
      return res.end(
        req.method === "HEAD"
          ? undefined
          : JSON.stringify({ service: "study-app", build }),
      );
    }
    let file;
    try {
      const pathname = decodeURIComponent((req.url ?? "/").split("?")[0]);
      if (
        refreshBridge &&
        req.method === "GET" &&
        (pathname === "/" || pathname === "/index.html")
      )
        await refreshBridge();
      if (
        !pathname.startsWith("/") ||
        pathname.includes("\0") ||
        pathname.includes("\\") ||
        pathname.split("/").some((part) => part.startsWith("."))
      )
        return fail(404, "Not found");
      const path = await realpath(
        resolve(root, `.${pathname === "/" ? "/index.html" : pathname}`),
      );
      if (!path.startsWith(root + sep)) return fail(404, "Not found");
      file = await open(path, "r");
      const stat = await file.stat();
      if (!stat.isFile()) {
        await file.close();
        return fail(404, "Not found");
      }
      res.setHeader(
        "Content-Type",
        mime[extname(path)] ?? "application/octet-stream",
      );
      res.setHeader("Content-Length", stat.size);
      // Hashed assets are safe to retain; HTML and curriculum always revalidate.
      if (/\/assets\/[^/]+-[\w-]{8,}\.[\w]+$/.test(pathname))
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      if (req.method === "HEAD") {
        await file.close();
        return res.end();
      }
      const stream = file.createReadStream();
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      await file?.close().catch(() => {});
      fail(error instanceof URIError ? 400 : 404, "Not found");
    }
  });
}

/**
 * Start or reconnect the study bridge before the app listens, waiting when it
 * cannot be started. An uncaught failure here (an ownership record for another
 * copy of the project, a stranger on the bridge's port, a bridge that does not
 * answer) used to end the process with a stack trace, and the supervisor
 * relaunched it every ten seconds. Each distinct reason is logged once, and
 * the wait ends by itself when the cause is cleared.
 */
export async function waitForBridge(
  ensure,
  {
    retryMs = 15_000,
    report = (message) => console.error(message),
    pause = (ms) => new Promise((done) => setTimeout(done, ms)),
  } = {},
) {
  for (let last; ;) {
    try {
      return await ensure();
    } catch (error) {
      const reason = String(error?.message ?? error);
      if (reason !== last)
        report(
          `Study bridge could not be started: ${reason}; trying again every ${Math.round(retryMs / 1000)} s`,
        );
      last = reason;
      await pause(retryMs);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  stampConsole();
  const port = Number(process.env.PORT ?? 5173);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid app port");
  // Validate the build before starting or reconnecting any background service.
  const server = await createAppServer({
    restartBridge: () => ensureBridge(),
    refreshBridge: pageLoadRefresher(),
  });
  await waitForBridge(() => ensureBridge());
  // A second copy (a dev server, or an older instance still shutting down) can
  // hold the port. Crashing here made the supervisor relaunch every ten seconds
  // and write a stack trace each time; wait for the port instead, saying so once.
  let waiting = false,
    retry;
  server.on("error", (error) => {
    if (error.code !== "EADDRINUSE") throw error;
    if (!waiting)
      console.error(
        `Port ${port} is already in use by another program; waiting for it to be released`,
      );
    waiting = true;
    retry = setTimeout(() => server.listen(port, "127.0.0.1"), 15_000);
  });
  server.on("listening", () => {
    waiting = false;
    console.log(`Learning workspace: http://127.0.0.1:${port}`);
  });
  server.listen(port, "127.0.0.1");
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => {
      clearTimeout(retry);
      server.closeAllConnections();
      server.close();
    });
}
