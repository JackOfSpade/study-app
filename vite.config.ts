import { defineConfig, type Plugin } from "vite";

/** A page load restarts the bridge when its code has changed, once its work
 * in progress has finished (docs/ARCHITECTURE.md, "Bridge restarts"). Only
 * `npm run dev` turns this on, for the bridge it started; a plain `vite`, and
 * the browser tests, never touch a bridge. */
function bridgeRefresh(): Plugin {
  return {
    name: "study-bridge-refresh",
    apply: "serve",
    configureServer(server) {
      const setting = process.env.STUDY_BRIDGE_REFRESH;
      if (setting === undefined || process.env.STUDY_BRIDGE_URL) return;
      const options = JSON.parse(setting) as Record<string, unknown>;
      // Loaded at run time, not bundled with this config.
      const service = new URL("./scripts/bridge-service.mjs", import.meta.url)
        .href;
      let refresh: Promise<() => Promise<unknown>> | undefined;
      server.middlewares.use((req, _res, next) => {
        const path = (req.url ?? "").split("?")[0];
        if (req.method !== "GET" || (path !== "/" && path !== "/index.html"))
          return next();
        refresh ??= import(service).then((m) => m.pageLoadRefresher(options));
        refresh
          .then((run) => run())
          .catch(() => {})
          .finally(() => next());
      });
    },
  };
}

export default defineConfig({
  plugins: [bridgeRefresh()],
  server: {
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.STUDY_BRIDGE_URL ?? "http://127.0.0.1:4318",
        changeOrigin: true,
        // Answer a relay that is down or restarting the way scripts/serve.mjs
        // does, so the client resends cut-off work instead of treating Vite's
        // empty 500 as a refusal. Vite's own handler skips once headers are sent.
        configure: (proxy) =>
          proxy.on("error", (_error, _req, res) => {
            if (!("writeHead" in res) || res.writableEnded) return;
            if (res.headersSent) return void res.destroy();
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error:
                  "Study bridge unavailable; it is restarting. Retry in a moment.",
              }),
            );
          }),
      },
    },
  },
  build: {
    rollupOptions: {
      input: { main: "index.html" },
      output: {
        // Cache dependencies separately from frequently changed app code.
        manualChunks: (id) =>
          id.includes("/node_modules/") ? "vendor" : undefined,
      },
    },
  },
});
