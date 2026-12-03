import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder the relay's code is loaded from (`scripts/`). */
export const BRIDGE_CODE_DIRECTORY = fileURLToPath(
  new URL("../", import.meta.url),
);

const CODE = /\.(mjs|cjs|js|json)$/;
// Offline capture and judging tools are never loaded by the relay.
const SKIP = new Set(["node_modules", "ai-capture"]);

/**
 * One digest of every code file under `directory`, so the relay can tell
 * whether the files on disk still match the code it started with. Names and
 * contents both count, so an added, removed or renamed module changes it.
 */
export function bridgeCodeHash(directory = BRIDGE_CODE_DIRECTORY) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && CODE.test(entry.name)) files.push(path);
    }
  };
  walk(directory);
  const hash = createHash("sha256");
  for (const path of files
    .map((path) => relative(directory, path).split(sep).join("/"))
    .sort()) {
    hash.update(`${path}\0`);
    hash.update(readFileSync(join(directory, path)));
    hash.update("\0");
  }
  return hash.digest("hex");
}
