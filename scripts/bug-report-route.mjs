import { HttpInputError, readJsonBody } from "./http-json.mjs";
import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { privateDirectory } from "./lib/private-fs.mjs";
import { isRecord } from "./lib/is-record.mjs";
import { rowSucceeded } from "./ai-usage-report.mjs";

/** A learner-filed bug report: what the browser collected plus this computer's
 * service logs, written to one Markdown file. The clipboard only ever carries
 * the file's path and the learner's own words, so an assistant reads the report
 * from disk in pieces rather than receiving it pasted whole. */
export const REPORT_LIMITS = {
  /** Newest reports kept; older ones are removed on every write. */
  retention: 20,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  description: 20_000,
  client: 1_500_000,
  /** Bytes read from the end of each service log. */
  logTail: 48_000,
  logLines: 120,
  /** Service-log lines older than this are left out of a report. */
  logMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  usageRows: 60,
};
// Only files of this shape are ever pruned from the report folder.
const REPORT_FILE = /^bug-report-[\dTZ-]+(?:-\d+)?\.md$/;

/** The end of a text file, without reading a multi-megabyte log whole, and
 * when the file last changed (absent for a missing or unreadable file). */
function tailWithAge(path, bytes) {
  let descriptor;
  try {
    descriptor = openSync(path, "r");
    const { size, mtimeMs } = fstatSync(descriptor);
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A read that began mid-file starts on a partial line.
    return {
      text: size > length ? text.slice(text.indexOf("\n") + 1) : text,
      mtimeMs,
    };
  } catch (error) {
    return {
      text: error.code === "ENOENT" ? "" : `(unreadable: ${error.code})`,
    };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
const tail = (path, bytes) => tailWithAge(path, bytes).text;

/** A crash loop writes the same stack hundreds of times; keep one copy and a
 * count, whether the repeat is a single line or a whole block. */
export function collapseRepeats(lines) {
  const out = [];
  for (let i = 0; i < lines.length;) {
    let collapsed = false;
    for (let span = 1; span <= 24 && i + 2 * span <= lines.length; span++) {
      const same = (at) =>
        lines.slice(at, at + span).every((line, k) => line === lines[i + k]);
      if (!same(i + span)) continue;
      let times = 2;
      while (i + (times + 1) * span <= lines.length && same(i + times * span))
        times++;
      out.push(...lines.slice(i, i + span));
      out.push(
        `… the previous ${span === 1 ? "line" : `${span} lines`} repeated ${times - 1} more time${times === 2 ? "" : "s"}`,
      );
      i += times * span;
      collapsed = true;
      break;
    }
    if (!collapsed) out.push(lines[i++]);
  }
  return out;
}

const fence = (text) =>
  // A log line can itself hold a code fence; a longer fence always closes it.
  `\`\`\`\`text\n${text.replace(/`{4,}/g, "```")}\n\`\`\`\``;

// The stamp stampConsole puts before every console line.
const LOG_STAMP = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)(?:\s|$)/;

/** The lines of a service log young enough for a report. A stamped line is
 * kept when its time is inside the window, and the unstamped lines under it
 * (a stack, a multi-line message) go with it. A stamp that cannot be read
 * counts as no stamp. Crash output is written without a stamp, so the
 * unstamped lines after the last stamped one are kept, whatever that line's
 * age, when the file itself changed inside the window: a crash happening now
 * is never hidden behind an old line. Unstamped lines between an old stamped
 * line and a recent one go with the old line: an old crash loop would
 * otherwise come back into every report. Lines before the first stamp have no
 * known age and are left out unless they are that last run.
 * @param {string[]} lines
 * @param {number} now
 * @param {number} maxAgeMs
 * @param {number} [mtimeMs] when the log file last changed
 * @returns {{kept: string[], omitted: number, undated: number}} `undated`
 *   counts the trailing unstamped lines kept only because the file is recent.
 */
export function recentLogLines(lines, now, maxAgeMs, mtimeMs) {
  const cutoff = now - maxAgeMs;
  const kept = [];
  let fresh = false;
  let lastStamped = -1;
  let lastStampedFresh = false;
  lines.forEach((line, at) => {
    const stamp = Date.parse(LOG_STAMP.exec(line)?.[1] ?? "");
    if (Number.isFinite(stamp)) {
      fresh = stamp >= cutoff;
      lastStamped = at;
      lastStampedFresh = fresh;
    }
    if (fresh) kept.push(line);
  });
  let undated = 0;
  if (!lastStampedFresh && Number.isFinite(mtimeMs) && mtimeMs >= cutoff) {
    const trailing = lines.slice(lastStamped + 1);
    undated = trailing.length;
    kept.push(...trailing);
  }
  return { kept, omitted: lines.length - kept.length, undated };
}

function logSection(title, path, limits, now) {
  const { text, mtimeMs } = tailWithAge(path, limits.logTail);
  const all = text.split("\n").filter((line) => line.trim());
  // A log that could not be read says so in one line, which is always shown.
  const { kept, omitted, undated } =
    mtimeMs === undefined
      ? { kept: all, omitted: 0, undated: 0 }
      : recentLogLines(all, now, limits.logMaxAgeMs, mtimeMs);
  // Age first, then repeats, then the line limit: an old crash loop folded
  // to a few lines would otherwise sit inside the newest lines for ever.
  const lines = collapseRepeats(kept).slice(-limits.logLines);
  const days = Math.round(limits.logMaxAgeMs / 86_400_000);
  const window = `${days} day${days === 1 ? "" : "s"}`;
  const older = `${omitted} older line${omitted === 1 ? "" : "s"} omitted`;
  const body = lines.length ? [fence(lines.join("\n"))] : [];
  // Nothing omitted: the section reads exactly as it did before the window.
  if (!omitted) {
    if (!body.length) body.push("_Empty or missing._");
  } else if (!lines.length)
    body.push(`_Nothing logged in the last ${window}; ${older}._`);
  else
    body.unshift(
      `_${older} (more than ${window} old, or undated lines that sit with them).${
        undated
          ? ` The file changed in the last ${window}, so the ${undated} undated line${undated === 1 ? "" : "s"} at its end ${undated === 1 ? "is" : "are"} kept, whatever their own age.`
          : ""
      }_`,
      "",
    );
  return `## ${title}\n\n${body.join("\n")}`;
}

/** AI calls as counts, timings and outcomes: the usage log never holds a
 * prompt, a reply or validator text, so none can reach a report this way. */
function usageSection(path, limits) {
  const rows = [];
  for (const line of tail(path, 400_000).split("\n")) {
    if (!line.trim()) continue;
    try {
      // A bare `null` or number is valid JSON but not a usage row; reading a
      // field of `null` would fail the whole report.
      const row = JSON.parse(line);
      if (isRecord(row)) rows.push(row);
    } catch {}
  }
  // The log gains a row when a call ends but stamps it with when the call
  // started, so a long call lands after shorter ones that began later. The
  // newest rows by file order are the right set; shown in start order they
  // read as the `at` column says.
  const recent = rows
    .slice(-limits.usageRows)
    .sort((a, b) =>
      typeof a.at === "string" && typeof b.at === "string"
        ? a.at < b.at
          ? -1
          : a.at > b.at
            ? 1
            : 0
        : 0,
    );
  if (!recent.length) return "## Recent AI calls\n\n_None recorded._";
  // The two columns keep their names from earlier builds, whose rows carried
  // `phase` and `conversationTurn`. Today's rows say which kind of tutor
  // reply it was (or how many parts a generated question has) and how many
  // messages the conversation held, with the open part where there is one.
  const phase = (row) =>
    (row.stage === "review" ? `review: ${row.review ?? row.outcome}` : null) ??
    row.phase ??
    row.mode ??
    (Number.isInteger(row.parts)
      ? `${row.parts} ${row.parts === 1 ? "part" : "parts"}`
      : undefined);
  const turn = (row) =>
    row.conversationTurn ??
    (row.turn === null || row.turn === undefined
      ? undefined
      : Number.isInteger(row.part) && Number.isInteger(row.ofParts)
        ? `${row.turn} (part ${row.part}/${row.ofParts})`
        : row.turn);
  const cell = (value) =>
    value === null || value === undefined
      ? ""
      : String(value).replace(/[|\n]/g, " ");
  const seconds = (ms) => (Number.isFinite(ms) ? (ms / 1000).toFixed(1) : "");
  const table = recent.map(
    (row) =>
      `| ${[
        row.at,
        row.operation,
        phase(row),
        turn(row),
        row.attempt,
        `${row.alias ?? ""}/${row.effort ?? ""}`,
        row.model,
        row.outcome,
        seconds(row.durationMs),
        row.outputTokens,
        Number.isFinite(row.costUsd) ? row.costUsd.toFixed(3) : "",
      ]
        .map(cell)
        .join(" | ")} |`,
  );
  const failed = recent.filter((row) => !rowSucceeded(row)).length;
  return [
    "## Recent AI calls",
    "",
    `Newest ${recent.length} of the usage log; ${failed} did not end accepted (a voice-listen session that ended closed, idle, replaced or shutdown counts as accepted). Times are UTC and say when each call started; rows are in that order. Phase is the kind of tutor reply, the number of parts in a generated question, or the verdict of its review; turn counts the conversation's messages. Rejected calls record neither.`,
    "",
    "| at | operation | phase | turn | attempt | alias/effort | model | outcome | seconds | output tokens | cost USD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...table,
  ].join("\n");
}

function prune(directory, limits, keep, now) {
  let removed = 0;
  try {
    const reports = readdirSync(directory)
      .filter((name) => REPORT_FILE.test(name))
      .map((name) => {
        const path = join(directory, name);
        try {
          const stat = statSync(path);
          return stat.isFile() ? { path, at: stat.mtimeMs } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.at - b.at);
    const fresh = reports.filter((r) => now - r.at <= limits.maxAgeMs);
    const doomed = [
      ...reports.filter((r) => now - r.at > limits.maxAgeMs),
      ...fresh
        .filter((r) => r.path !== keep)
        .slice(0, Math.max(0, fresh.length - limits.retention)),
    ];
    for (const { path } of doomed) {
      try {
        unlinkSync(path);
        removed++;
      } catch {}
    }
  } catch {}
  return removed;
}

/**
 * @param {{directory: string, logs?: {title: string, path: string}[],
 *   usageLog?: string, status?: () => Promise<string> | string,
 *   now?: () => number, limits?: Partial<typeof REPORT_LIMITS>}} options
 */
export function createBugReports({
  directory,
  logs = [],
  usageLog,
  status,
  now = Date.now,
  limits: overrides = {},
}) {
  const limits = { ...REPORT_LIMITS, ...overrides };
  async function render(description, client) {
    const generated = now();
    const at = new Date(generated).toISOString();
    let connection = "unknown";
    try {
      connection = String((await status?.()) ?? "unknown");
    } catch (error) {
      connection = `status check failed: ${error.message}`;
    }
    return [
      "# Learning workspace bug report",
      "",
      `- Generated: ${at}`,
      `- Claude connection: ${connection}`,
      `- Bridge process: pid ${process.pid}, Node ${process.version}, up ${Math.round(process.uptime())} s`,
      "",
      "## What went wrong",
      "",
      description.trim() || "_No description given._",
      "",
      client.trim() || "_The browser sent no diagnostics._",
      "",
      ...(usageLog ? [usageSection(usageLog, limits), ""] : []),
      ...logs.flatMap(({ title, path }) => [
        logSection(title, path, limits, generated),
        "",
      ]),
    ].join("\n");
  }
  function save(markdown) {
    privateDirectory(directory);
    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
    // Exclusive create: two reports in one millisecond never share a file.
    for (let n = 0; ; n++) {
      const path = join(directory, `bug-report-${stamp}${n ? `-${n}` : ""}.md`);
      try {
        writeFileSync(path, markdown, { flag: "wx", mode: 0o600 });
        return path;
      } catch (error) {
        if (error.code !== "EEXIST" || n > 50) throw error;
      }
    }
  }
  return {
    directory,
    async route(req, res) {
      if (req.url !== "/api/bug-report") return false;
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        res.end(JSON.stringify({ error: "Method not allowed" }));
        return true;
      }
      // A JSON body cannot be sent by a plain cross-site form.
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? ""))
        throw new HttpInputError(415, "Send the report as JSON");
      const body = await readJsonBody(req, limits.client + 200_000);
      if (
        !isRecord(body) ||
        !["save", "render"].includes(body.mode) ||
        typeof body.description !== "string" ||
        typeof body.client !== "string"
      )
        throw new HttpInputError(400, "Invalid bug report");
      if (body.description.length > limits.description)
        throw new HttpInputError(413, "The description is too long");
      if (body.client.length > limits.client)
        throw new HttpInputError(413, "The diagnostics are too large");
      const markdown = await render(body.description, body.client);
      if (body.mode === "render") {
        res.end(JSON.stringify({ markdown }));
        return true;
      }
      const savedPath = save(markdown);
      const removed = prune(directory, limits, savedPath, now());
      const described = body.description.trim();
      res.end(
        JSON.stringify({
          delivery: "file-pointer",
          savedPath,
          bytes: Buffer.byteLength(markdown),
          removed,
          clipboardText: [
            "Bug report for the learning workspace.",
            `The full report (diagnostics and logs) is saved at: ${savedPath}`,
            "Read that file from disk; it is not pasted here.",
            ...(described ? ["", "What went wrong:", described] : []),
          ].join("\n"),
        }),
      );
      return true;
    },
  };
}
