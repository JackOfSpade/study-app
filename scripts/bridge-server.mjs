import { safeEqual } from "./lib/safe-equal.mjs";
import { pathToFileURL } from "node:url";
import { dirname, join, resolve } from "node:path";
import { createClaudeGateway } from "./claude-gateway.mjs";
import {
  claudeConnection,
  createStudyBridgeServer,
} from "./study-bridge-server.mjs";
import { privateDirectory, writePrivate } from "./lib/private-fs.mjs";
import { createBugReports } from "./bug-report-route.mjs";
import { stampConsole } from "./lib/stamp-console.mjs";
import { createVoiceRoute } from "./voice-route.mjs";
import { createPictureRoute } from "./picture-route.mjs";
import { createLiveRoute } from "./live-route.mjs";
import { createListenRoute } from "./listen-route.mjs";
import { createSaveVault } from "./save-vault.mjs";
import { BRIDGE_CODE_DIRECTORY, bridgeCodeHash } from "./lib/bridge-code.mjs";

const CONTROL = "/_bridge-service";
const REFRESH = "/_bridge-service/refresh";
// How often a relay waiting to restart checks whether its work has finished.
const IDLE_CHECK_MS = 250;
// While it still waits, the reason is logged again this often.
const RETIRE_LOG_MS = 10 * 60_000;

/** This process owns AI calls and code execution. Launchers may disconnect
 * without ending it. */
async function startBridgeService(boot, options = {}) {
  if (
    boot.version !== 1 ||
    !/^[a-f0-9]{64}$/.test(boot.token) ||
    !/^[a-f0-9]{64}$/.test(boot.root) ||
    !Number.isInteger(boot.port) ||
    boot.port < 1 ||
    boot.port > 65535
  )
    throw Error("Invalid bridge bootstrap");
  privateDirectory(boot.directory);
  const identity = {
    version: 1,
    running: true,
    pid: process.pid,
    root: boot.root,
    instance: boot.instance,
  };
  let closing = false;
  // The code this process loaded, so a page load can ask whether the files on
  // disk have changed since (docs/ARCHITECTURE.md, "Bridge restarts").
  const codeDirectory = options.codeDirectory ?? BRIDGE_CODE_DIRECTORY;
  const startedCode = bridgeCodeHash(codeDirectory);
  const codeChanged = () => {
    try {
      return bridgeCodeHash(codeDirectory) !== startedCode;
    } catch {
      // A file caught mid-save is read again on the next page load.
      return false;
    }
  };
  let open = 0;
  let retiring;
  // An open live class holds a warm Claude process between its requests.
  const idle = () => open === 0 && !(claude.busy?.() > 0) && !(live.busy() > 0);
  const usageLog = join(boot.directory, "claude-usage.jsonl");
  const claude =
    options.claude ??
    createClaudeGateway({
      usageLog,
      // Opt-in only: a study install keeps no copies of prompts or replies.
      // ZOMBIE_AI_REPLAY_SAMPLES is the pre-rename name, still honoured.
      ...((process.env.STUDY_AI_REPLAY_SAMPLES ??
        process.env.ZOMBIE_AI_REPLAY_SAMPLES) === "1"
        ? { replaySamples: join(boot.directory, "ai-replay-samples") }
        : {}),
    });
  const live = options.live ?? createLiveRoute({ usageLog });
  // Streaming recognition sessions. A listening session is not work in
  // progress: idle() ignores it, so it never holds off a restart.
  const listen = options.listen ?? createListenRoute({ usageLog });
  // Reports sit beside the service folders (.local/bug-reports in a checkout).
  const local = dirname(boot.directory);
  const server = createStudyBridgeServer({
    claude,
    voice: createVoiceRoute(),
    pictures: createPictureRoute({ claude }),
    live,
    listen,
    // The learner's saves on disk, in the checkout's git-ignored .local/saves.
    vault:
      options.vault ?? createSaveVault({ directory: join(local, "saves") }),
    reports: createBugReports({
      directory: join(local, "bug-reports"),
      usageLog,
      logs: [
        {
          title: "Study bridge log",
          path: join(boot.directory, "service.log"),
        },
        {
          title: "App server log",
          path: join(local, "production", "service.log"),
        },
      ],
      status: () => claudeConnection(claude),
    }),
    control: {
      route(req, res) {
        if (req.url !== CONTROL && req.url !== REFRESH) return false;
        const token = req.headers["x-bridge-control"];
        if (req.headers.origin || !safeEqual(token, boot.token)) {
          res.writeHead(403);
          res.end(
            JSON.stringify({ error: "Bridge owner authorization required" }),
          );
          return true;
        }
        if (
          !["GET", "POST"].includes(req.method) ||
          (req.url === REFRESH && req.method !== "POST")
        ) {
          res.writeHead(405);
          res.end("{}");
          return true;
        }
        if (req.url === REFRESH) {
          const stale = codeChanged();
          if (stale) retireWhenIdle();
          res.writeHead(200);
          res.end(JSON.stringify({ ...identity, stale, busy: !idle() }));
          return true;
        }
        res.writeHead(200);
        res.end(JSON.stringify(identity));
        if (req.method === "POST")
          setImmediate(() => {
            void close();
          });
        return true;
      },
    },
  });
  // Every request except the owner's control calls and the long listening
  // events stream is work in progress (a listening session never holds off a
  // restart, and its stream stays open as long as the microphone is on).
  server.on("request", (req, res) => {
    if (req.url === CONTROL || req.url === REFRESH) return;
    if ((req.url ?? "").split("?")[0] === "/api/listen/events") return;
    open++;
    res.once("close", () => open--);
  });
  /** Changed code: finish what is running (open requests, and calls a reloaded
   * page will come back for), then exit so the launcher starts the new code.
   * New requests are still served meanwhile; nothing is cut off. */
  function retireWhenIdle() {
    if (retiring || closing) return;
    const holding = () =>
      `${open} open request(s), claude busy ${claude.busy?.() ?? 0}, live busy ${live.busy()}`;
    console.log(
      idle()
        ? "Bridge code changed; restarting"
        : `Bridge code changed; restarting once work in progress finishes (${holding()})`,
    );
    let lastLogged = Date.now();
    retiring = setInterval(() => {
      if (!idle()) {
        if (Date.now() - lastLogged >= RETIRE_LOG_MS) {
          lastLogged = Date.now();
          console.log(`Bridge restart still waiting (${holding()})`);
        }
        return;
      }
      clearInterval(retiring);
      void close();
    }, IDLE_CHECK_MS);
  }
  async function close() {
    if (closing) return;
    closing = true;
    live.closeAll();
    listen.closeAll();
    server.closeAllConnections();
    server.close(() => process.exit(0));
  }
  // Publish ownership before binding, so concurrent starters can authenticate
  // immediately when the port becomes reachable.
  writePrivate(
    join(boot.directory, "service.json"),
    JSON.stringify({
      ...identity,
      token: boot.token,
      port: boot.port,
      // The project's real path, so a later start can recognise this record after the project
      // folder is moved or renamed (see bridge-service.mjs movedRecord). Owner-only file.
      ...(typeof boot.rootPath === "string" ? { rootPath: boot.rootPath } : {}),
    }),
  );
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(boot.port, "127.0.0.1", resolve);
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      void close();
    });
  console.log(
    `Persistent study bridge: http://127.0.0.1:${boot.port} (loopback only)`,
  );
  return { status: identity, server };
}
export function bootstrapBridge(options = {}) {
  if (!process.send)
    throw Error("Start the bridge through npm run bridge:start");
  stampConsole();
  process.once("message", async (boot) => {
    try {
      const service = await startBridgeService(boot, options);
      process.send?.({ kind: "ready", status: service.status });
      // Deliberately no disconnect shutdown: dev launchers are clients.
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  bootstrapBridge();
