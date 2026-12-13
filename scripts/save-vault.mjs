import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { HttpInputError, readJsonBody } from "./http-json.mjs";
import { privateDirectory, writePrivate } from "./lib/private-fs.mjs";

/**
 * The learner's saves on disk, beside the browser's own copies, so a cleared
 * browser, another browser or another address (`localhost` and `127.0.0.1`
 * are separate stores) still finds the record. Lives in the checkout's
 * git-ignored `.local/saves`. Each entry holds exactly the bytes the browser
 * stored (for the record, its `format: 2` checkpoint, envelope untouched).
 *
 *   GET /api/vault/<name>  -> { serial, data, savedAt } or 404; 500 with
 *                             `damaged: true` when the stored file is unreadable
 *   PUT /api/vault/<name>  <- { serial, data, base?, force? }
 *
 * A write is accepted when nothing newer than `base` (the serial the writer's
 * state descends from) is stored, or with `force` (an imported backup, or a
 * database snapshot). A refused write is kept in the history all the same,
 * so no browser's work is ever thrown away. History keeps the newest
 * `keepRecent` copies plus the newest copy of each of the last `keepDays`
 * days; a new history copy is taken at most every `historyEveryMs`, and
 * always before a stored one is replaced by a forced write or by one whose
 * `base` is not its serial (the writer never saw it).
 */
export const VAULT_PATH = /^\/api\/vault\/([a-z0-9][a-z0-9-]{0,63})$/;
/** Saves can carry drafts, archives and pictures; far above any real one. */
const MAX_BODY = 256 * 1024 * 1024;

/** The stored file is there but is not a save. */
class DamagedSave extends Error {}

export function createSaveVault({
  directory,
  keepRecent = 40,
  keepDays = 60,
  historyEveryMs = 10 * 60_000,
  now = () => Date.now(),
} = {}) {
  if (!directory) throw Error("A save vault needs a directory");
  const current = (name) => join(directory, `${name}.json`);
  const historyDir = (name) => join(directory, "history", name);

  function read(name) {
    const file = current(name);
    if (!existsSync(file)) return null;
    const text = readFileSync(file, "utf8");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (
      !Number.isSafeInteger(parsed?.serial) ||
      typeof parsed?.data !== "string"
    )
      throw new DamagedSave(`Stored ${name} save is damaged`);
    return parsed;
  }

  function history(name) {
    const dir = historyDir(name);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => /^\d+-[a-z]+\.json$/.test(f))
      .map((f) => ({ file: join(dir, f), time: Number(f.split("-")[0]) }))
      .sort((a, b) => b.time - a.time);
  }

  function keepCopy(name, entry, why) {
    const dir = historyDir(name);
    privateDirectory(join(directory, "history"));
    privateDirectory(dir);
    // A clock tie only renames; the entry itself is never dropped.
    let time = now();
    while (existsSync(join(dir, `${time}-${why}.json`))) time++;
    writePrivate(join(dir, `${time}-${why}.json`), JSON.stringify(entry));
    prune(name);
  }

  function prune(name) {
    const all = history(name);
    const keep = new Set(all.slice(0, keepRecent).map((h) => h.file));
    const days = new Set();
    for (const h of all) {
      const day = new Date(h.time).toISOString().slice(0, 10);
      if (days.has(day)) continue;
      days.add(day);
      if (days.size <= keepDays) keep.add(h.file);
    }
    for (const h of all)
      if (!keep.has(h.file))
        try {
          unlinkSync(h.file);
        } catch {}
  }

  function write(name, body) {
    const { serial, data, base, force } = body;
    if (!Number.isSafeInteger(serial) || serial < 0)
      throw new HttpInputError(400, "Invalid serial");
    if (typeof data !== "string" || !data)
      throw new HttpInputError(400, "Invalid save data");
    if (base !== undefined && (!Number.isSafeInteger(base) || base < 0))
      throw new HttpInputError(400, "Invalid base");
    privateDirectory(directory);
    const entry = { serial, data, savedAt: new Date(now()).toISOString() };
    let stored = null;
    try {
      stored = read(name);
    } catch {
      // A damaged current copy is replaced, but kept in history first.
      keepCopy(
        name,
        { damaged: readFileSync(current(name), "utf8") },
        "damaged",
      );
    }
    if (stored && stored.serial === serial && stored.data === data)
      return { status: 200, reply: { serial } };
    if (!force && stored && stored.serial > (base ?? -1)) {
      keepCopy(name, entry, "conflict");
      return { status: 409, reply: { serial: stored.serial } };
    }
    if (stored && (force || base !== stored.serial))
      keepCopy(name, stored, "replaced");
    writePrivate(current(name), JSON.stringify(entry));
    const latest = history(name)[0];
    if (!latest || now() - latest.time >= historyEveryMs)
      keepCopy(name, entry, "save");
    return { status: 200, reply: { serial } };
  }

  return {
    directory,
    read,
    history,
    /** Handles a vault request; false for any other path. */
    async route(req, res) {
      const match = VAULT_PATH.exec((req.url ?? "").split("?")[0]);
      if (!match) return false;
      const name = match[1];
      if (req.method === "GET") {
        let stored;
        try {
          stored = read(name);
        } catch (error) {
          res.writeHead(500);
          res.end(
            JSON.stringify({
              error: error.message,
              ...(error instanceof DamagedSave ? { damaged: true } : {}),
            }),
          );
          return true;
        }
        if (!stored) {
          res.writeHead(404);
          res.end(JSON.stringify({ error: "No save on disk" }));
          return true;
        }
        res.writeHead(200);
        res.end(JSON.stringify(stored));
        return true;
      }
      if (req.method === "PUT") {
        const body = await readJsonBody(req, MAX_BODY, "Save too large");
        if (!body || typeof body !== "object")
          throw new HttpInputError(400, "Invalid save request");
        const { status, reply } = write(name, body);
        res.writeHead(status);
        res.end(JSON.stringify(reply));
        return true;
      }
      res.writeHead(405);
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return true;
    },
  };
}
