import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isNumber,
  mean,
  median,
  percentile,
  sumKnown,
} from "./lib/measure.mjs";
import { isRecord } from "./lib/is-record.mjs";

/** The bridge's log in this checkout, wherever the report is run from. */
const DEFAULT_LOG = fileURLToPath(
  new URL("../.local/bridge-service/claude-usage.jsonl", import.meta.url),
);

/** Reads the JSONL logs, skipping and counting lines that are not rows. */
export function readUsageRows(paths) {
  const rows = [];
  let malformed = 0;
  const files = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    files.push(path);
    const text = readFileSync(path, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        malformed++;
        continue;
      }
      if (!isRecord(row)) {
        malformed++;
        continue;
      }
      rows.push(row);
    }
  }
  return { rows, malformed, files };
}

/** A voice-listen row's outcome is why its session ended; these four are
 * ordinary ends (docs/RUN_LOGGING.md), not failures. */
const LISTEN_ENDS = new Set(["closed", "idle", "replaced", "shutdown"]);

/** Whether a usage row's call did what it was for. */
export function rowSucceeded(row) {
  return (
    row.outcome === "accepted" ||
    (row.operation === "voice-listen" && LISTEN_ENDS.has(row.outcome))
  );
}

/** Groups measured calls so model and effort choices can be made from data. */
export function summarizeUsage(rows) {
  const groups = new Map();
  for (const row of rows) {
    const attempt =
      Number.isInteger(row.attempt) && row.attempt > 0 ? row.attempt : 0;
    const alias = row.alias ?? null;
    const model = row.model ?? null;
    const key = [row.operation, alias, row.effort, model].join("\u0000");
    if (!groups.has(key))
      groups.set(key, {
        operation: row.operation ?? null,
        alias,
        effort: row.effort ?? null,
        model,
        rows: [],
        firstTry: 0,
        firstTryAccepted: 0,
        correctionTurns: 0,
        failures: {},
      });
    const group = groups.get(key);
    group.rows.push(row);
    if (attempt === 0) {
      group.firstTry++;
      if (rowSucceeded(row)) group.firstTryAccepted++;
    }
    if (attempt > 0) group.correctionTurns++;
    if (!rowSucceeded(row))
      group.failures[row.outcome ?? "unknown"] =
        (group.failures[row.outcome ?? "unknown"] ?? 0) + 1;
  }
  const summary = [];
  for (const group of groups.values()) {
    const costs = group.rows.map((row) => row.costUsd).filter(isNumber);
    const inputs = group.rows.map((row) => row.inputTokens).filter(isNumber);
    const outputs = group.rows.map((row) => row.outputTokens).filter(isNumber);
    const durations = group.rows.map((row) => row.durationMs).filter(isNumber);
    const firstTexts = group.rows
      .map((row) => row.firstTextMs)
      .filter(isNumber);
    summary.push({
      operation: group.operation,
      alias: group.alias,
      effort: group.effort,
      model: group.model,
      calls: group.rows.length,
      firstTryAcceptRate:
        group.firstTry === 0 ? null : group.firstTryAccepted / group.firstTry,
      correctionTurns: group.correctionTurns,
      failures: group.failures,
      totalCostUsd: sumKnown(costs),
      meanCostUsd: mean(costs),
      meanInputTokens: mean(inputs),
      meanOutputTokens: mean(outputs),
      p50DurationMs: median(durations),
      p95DurationMs: percentile(durations, 95),
      p95FirstTextMs: percentile(firstTexts, 95),
    });
  }
  summary.sort(
    (a, b) =>
      String(a.operation).localeCompare(String(b.operation)) ||
      String(a.alias ?? "").localeCompare(String(b.alias ?? "")) ||
      String(a.effort ?? "").localeCompare(String(b.effort ?? "")) ||
      String(a.model ?? "").localeCompare(String(b.model ?? "")),
  );
  return { calls: rows.length, groups: summary.length, summary };
}

const formatNumber = (value, digits = 0) =>
  !isNumber(value)
    ? "-"
    : digits
      ? value.toFixed(digits)
      : String(Math.round(value));
const HEADER = [
  "operation",
  "alias:effort",
  "model",
  "calls",
  "first%",
  "corr",
  "failures",
  "total$",
  "mean$",
  "in",
  "out",
  "p50ms",
  "p95ms",
  "p95first",
];

/** An aligned table: one line per operation, alias:effort, model. */
export function formatUsageReport({
  summary,
  calls,
  malformed = 0,
  files = [],
}) {
  const cells = summary.map((group) => [
    group.operation ?? "-",
    `${group.alias ?? "-"}:${group.effort ?? "-"}`,
    group.model ?? "-",
    String(group.calls),
    group.firstTryAcceptRate === null
      ? "-"
      : `${Math.round(group.firstTryAcceptRate * 100)}%`,
    String(group.correctionTurns),
    Object.entries(group.failures)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([outcome, count]) => `${outcome}:${count}`)
      .join(" ") || "-",
    formatNumber(group.totalCostUsd, 4),
    formatNumber(group.meanCostUsd, 4),
    formatNumber(group.meanInputTokens),
    formatNumber(group.meanOutputTokens),
    formatNumber(group.p50DurationMs),
    formatNumber(group.p95DurationMs),
    formatNumber(group.p95FirstTextMs),
  ]);
  const table = [HEADER, ...cells];
  const widths = HEADER.map((_, column) =>
    Math.max(...table.map((row) => row[column].length)),
  );
  const render = (row) =>
    row
      .map((cell, column) =>
        column < 3
          ? cell.padEnd(widths[column])
          : cell.padStart(widths[column]),
      )
      .join("  ")
      .trimEnd();
  return [
    ...table.map(render),
    "",
    `${calls} calls across ${summary.length} group(s) in ${files.length} file(s); ${malformed} malformed line(s)`,
  ].join("\n");
}

function defaultPaths() {
  return existsSync(`${DEFAULT_LOG}.1`)
    ? [`${DEFAULT_LOG}.1`, DEFAULT_LOG]
    : [DEFAULT_LOG];
}

function main(argv) {
  const named = argv.filter((arg) => !arg.startsWith("--"));
  const paths = named.length
    ? named.map((path) => resolve(path))
    : defaultPaths();
  const { rows, malformed, files } = readUsageRows(paths);
  const report = summarizeUsage(rows);
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ ...report, malformed, files }, null, 2));
    return;
  }
  console.log(formatUsageReport({ ...report, malformed, files }));
  if (!files.length) console.log(`No usage log found at ${paths.join(", ")}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main(process.argv.slice(2));
