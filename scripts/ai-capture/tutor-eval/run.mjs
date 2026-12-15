#!/usr/bin/env node
// node scripts/ai-capture/tutor-eval/run.mjs <runlog.jsonl> [--tokens '{"c1":["set"]}']
// Prints the metrics table; exits 1 when a hard criterion fails, 2 on bad input.
import { readFileSync } from "node:fs";
import { computeAll } from "./metrics.mjs";

export function parseJsonLines(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l, i) => {
      try {
        return JSON.parse(l);
      } catch {
        throw new Error(`line ${i + 1} is not JSON`);
      }
    });
}

export function formatTable(results) {
  const rows = results.map((r) => [
    r.pass ? "PASS" : "FAIL",
    r.hard ? "hard" : "soft",
    r.id,
    typeof r.value === "number"
      ? String(Math.round(r.value * 1000) / 1000)
      : String(r.value),
    r.name,
  ]);
  const lines = rows.map((r) => r.join("  "));
  for (const r of results)
    if (!r.pass) for (const e of r.evidence) lines.push(`  ${r.id}: ${e}`);
  return lines.join("\n");
}

function main(argv) {
  const args = argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("usage: run.mjs <runlog.jsonl> [--tokens JSON]");
    return 2;
  }
  let events;
  let tokensByCheck = {};
  try {
    events = parseJsonLines(readFileSync(file, "utf8"));
    const i = args.indexOf("--tokens");
    if (i >= 0) tokensByCheck = JSON.parse(args[i + 1] ?? "{}");
  } catch (error) {
    console.error(`cannot read run log: ${error.message}`);
    return 2;
  }
  const results = computeAll(events, { tokensByCheck });
  console.log(formatTable(results));
  const failed = results.filter((r) => r.hard && !r.pass);
  console.log(
    failed.length
      ? `HARD FAIL: ${failed.map((r) => r.id).join(", ")}`
      : "hard criteria ok",
  );
  return failed.length ? 1 : 0;
}

process.exitCode = main(process.argv);
