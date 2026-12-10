import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createSaveVault } from "../scripts/save-vault.mjs";

const directory = join(mkdtempSync(join(tmpdir(), "study-vault-")), "saves");
let clock = Date.UTC(2026, 11, 10, 12);
const vault = createSaveVault({
  directory,
  keepRecent: 3,
  keepDays: 2,
  historyEveryMs: 60_000,
  now: () => clock,
});
const server = createServer(async (req, res) => {
  try {
    if (!(await vault.route(req, res))) {
      res.writeHead(404);
      res.end("{}");
    }
  } catch (error) {
    res.writeHead(error.status ?? 500);
    res.end(JSON.stringify({ error: error.message }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
after(() => server.close());
const url = (name) =>
  `http://127.0.0.1:${server.address().port}/api/vault/${name}`;
const put = (name, body) =>
  fetch(url(name), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const kinds = (name) =>
  vault.history(name).map((h) => h.file.split("-").pop().replace(".json", ""));

test("nothing stored answers the vault's own 404", async () => {
  const response = await fetch(url("record"));
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "No save on disk");
});

test("a save is stored privately and read back exactly", async () => {
  const response = await put("record", { serial: 10, data: "one", base: 0 });
  assert.equal(response.status, 200);
  const back = await (await fetch(url("record"))).json();
  assert.equal(back.serial, 10);
  assert.equal(back.data, "one");
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(join(directory, "record.json")).mode & 0o777, 0o600);
});

test("a write from an older record is refused but kept in history", async () => {
  const response = await put("record", { serial: 11, data: "stale", base: 5 });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).serial, 10);
  assert.equal(vault.read("record").data, "one");
  assert.ok(kinds("record").includes("conflict"));
});

test("a write that descends from the stored one replaces it", async () => {
  clock += 1000;
  const response = await put("record", { serial: 12, data: "two", base: 10 });
  assert.equal(response.status, 200);
  assert.equal(vault.read("record").data, "two");
});

test("a forced write replaces anything, keeping the replaced copy", async () => {
  clock += 1000;
  const response = await put("record", {
    serial: 1,
    data: "imported",
    force: true,
  });
  assert.equal(response.status, 200);
  assert.equal(vault.read("record").data, "imported");
  assert.ok(kinds("record").includes("replaced"));
});

test("history keeps the newest copies plus one a day", async () => {
  for (let day = 1; day <= 4; day++) {
    clock += 24 * 60 * 60_000;
    await put("record", { serial: 100 + day, data: `day ${day}`, force: true });
  }
  const files = readdirSync(join(directory, "history", "record"));
  // Three most recent, plus at most one more per remaining kept day.
  assert.ok(files.length <= 3 + 2, files.join(", "));
  assert.ok(files.length >= 3);
});

test("bad requests are refused", async () => {
  assert.equal((await put("record", { serial: -1, data: "x" })).status, 400);
  assert.equal((await put("record", { serial: 1, data: "" })).status, 400);
  assert.equal((await put("Bad_Name", { serial: 1, data: "x" })).status, 404);
  assert.equal((await fetch(url("record"), { method: "DELETE" })).status, 405);
});
