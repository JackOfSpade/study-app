#!/usr/bin/env node
/** Replays captured AI calls through every model/effort arm, so a setting
 * choice is measured instead of guessed. Nothing here changes production
 * behaviour: a ladder always builds its own gateways. */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createClaudeGateway,
  failureOutcome,
  taskProfile,
} from "./claude-gateway.mjs";
import { validateAttachments } from "./lib/attachments.mjs";
import {
  isNumber,
  mean,
  median,
  percentile,
  sumKnown,
} from "./lib/measure.mjs";
import { CHEAT_SHEET_POLICY } from "./lib/cheat-sheet-schema.mjs";
import {
  CLASSROOM_FIGURE_POLICY,
  CLASSROOM_PICTURE_POLICY,
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
  INTAKE_POLICY,
} from "./lib/classroom-policy.mjs";
import { LESSON_POLICY } from "./lib/lesson-policy.mjs";
import { PLAN_POLICY } from "./lib/path-plan.mjs";
import { MAX_CANDIDATES, MAX_TOTAL_BYTES } from "./lib/picture-search.mjs";
import { privateDirectory } from "./lib/private-fs.mjs";

export { median, percentile };

const MODELS = ["haiku", "sonnet", "opus"];
const EFFORTS = ["low", "medium", "high", "xhigh"];

/** One arm's identity: case, setting and rep. A judgment shares its row's key. */
export const rowKey = ({ caseId, setting, rep }) =>
  `${caseId}\u0000${setting}\u0000${rep}`;

/** Outcomes that say the host could not run the arm (out of usage, signed
 * out, no CLI), not that the setting answered badly. Such a row stays in
 * results.jsonl but never counts as finished: a resumed run retries it. */
export const HOST_FAILURES = new Set([
  "usage-limit",
  "not-signed-in",
  "cli-missing",
]);

const HOST_FAILURE_LABELS = {
  "usage-limit": "Usage limit reached",
  "not-signed-in": "The Claude CLI is not signed in",
  "cli-missing": "The Claude CLI was not found",
};

/** The newest row per arm with host failures left out, so a retried arm
 * supersedes its failed row and a host problem never scores the setting. */
export function latestRows(rows) {
  const latest = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || HOST_FAILURES.has(row.outcome)) continue;
    const key = rowKey(row);
    latest.delete(key);
    latest.set(key, row);
  }
  return [...latest.values()];
}

/** A comma list (or an array) as trimmed, non-empty entries. */
export function parseList(value) {
  const list = Array.isArray(value)
    ? value
    : value === undefined || value === null
      ? []
      : String(value).split(",");
  return list.map((entry) => String(entry).trim()).filter(Boolean);
}

/** One `model:effort`, refusing anything production never offers (e.g. `max`). */
function parseOne(text, whole) {
  const match = /^([a-z0-9]+):([a-z0-9]+)$/.exec(text);
  if (!match)
    throw Error(
      `Invalid setting "${whole}": expected <haiku|sonnet|opus>:<low|medium|high|xhigh>`,
    );
  const [, model, effort] = match;
  if (!MODELS.includes(model))
    throw Error(
      `Invalid setting "${whole}": model must be haiku, sonnet or opus (got "${model}")`,
    );
  if (!EFFORTS.includes(effort))
    throw Error(
      `Invalid setting "${whole}": effort must be low, medium, high or xhigh (got "${effort}")`,
    );
  return { model, effort };
}

/** `model:effort`, or `model:effort+model:effort` for a call with a second
 * stage (the generate review). An arm runs exactly what its setting names: a
 * plain setting has no second stage even when production configures one. */
export function parseSetting(value) {
  const text = String(value ?? "").trim();
  // The app's own profile, so an arm measures
  // exactly what a learner's call runs.
  if (text === "production") return { production: true, setting: "production" };
  const [first, second, extra] = text.split("+");
  if (extra !== undefined)
    throw Error(`Invalid setting "${text}": at most one + stage`);
  const { model, effort } = parseOne(first, text);
  if (second === undefined)
    return { model, effort, setting: `${model}:${effort}` };
  const review = parseOne(second, text);
  return {
    model,
    effort,
    review,
    setting: `${model}:${effort}+${review.model}:${review.effort}`,
  };
}

export function parseSettings(settings) {
  const list = Array.isArray(settings)
    ? settings
    : typeof settings === "string"
      ? settings.split(",").map((entry) => entry.trim())
      : [];
  const wanted = list.filter(Boolean);
  if (!wanted.length)
    throw Error("At least one setting is required, e.g. haiku:low");
  return wanted.map(parseSetting);
}

export function defaultOut(name) {
  return join(
    homedir(),
    "Library",
    "Application Support",
    "study-app",
    "ai-test-runs",
    String(name),
  );
}

const unsafeRoots = () => [
  ...new Set(
    [
      tmpdir(),
      "/tmp",
      "/private/tmp",
      "/private/var/folders",
      "/var/folders",
    ].map((root) => resolve(root)),
  ),
];

/** Why a directory is a bad place to keep a run, or null when it is fine. */
export function unsafeOutReason(out) {
  const target = resolve(out);
  for (const root of unsafeRoots())
    if (target === root || target.startsWith(`${root}/`))
      return `it is under the temporary directory ${root}`;
  if (`${target}/`.includes("/scratchpad/"))
    return "it is a scratchpad directory";
  return null;
}

export function assertSafeOut(out, { ephemeral = false } = {}) {
  if (typeof out !== "string" || !out.trim())
    throw Error("An output directory is required");
  const reason = unsafeOutReason(out);
  if (reason && !ephemeral)
    throw Error(
      `Refusing output directory ${out}: ${reason}. Pass --ephemeral (or ephemeral: true) to allow it.`,
    );
}

const PICTURE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** A classroom-picture case's candidate images, in the shape the picture route
 * passes to the gateway: {label, mediaType, data}, one per payload candidate,
 * within the route's count and total-size caps. */
export function pictureCandidates(payload, attachments) {
  const refuse = (problem) => ({ images: [], problem });
  const listed = Array.isArray(payload?.candidates) ? payload.candidates : [];
  if (attachments === undefined && listed.length === 0) return { images: [] };
  if (!Array.isArray(attachments))
    return refuse("The candidate pictures must be a list.");
  if (attachments.length > MAX_CANDIDATES)
    return refuse(`At most ${MAX_CANDIDATES} candidate pictures are sent.`);
  if (attachments.length !== listed.length)
    return refuse("Each payload candidate needs exactly one picture.");
  let total = 0;
  const images = [];
  for (const item of attachments) {
    if (
      !item ||
      typeof item !== "object" ||
      Object.keys(item).sort().join() !== "data,label,mediaType"
    )
      return refuse(
        "Each candidate must carry only label, mediaType and data.",
      );
    const { label, mediaType, data } = item;
    if (typeof label !== "string" || !label.trim())
      return refuse("Each candidate needs a label.");
    if (!PICTURE_TYPES.includes(mediaType))
      return refuse("Candidates must be JPEG, PNG or WebP.");
    if (typeof data !== "string" || !data || !BASE64.test(data))
      return refuse("A candidate's data must be base64.");
    total += Buffer.from(data, "base64").length;
    images.push({ label, mediaType, data });
  }
  if (total > MAX_TOTAL_BYTES)
    return refuse(`The candidates exceed ${MAX_TOTAL_BYTES} bytes in all.`);
  return { images };
}

/** The policy each operation's payload carries, as the app sends it at this
 * revision (src/classroom.ts, src/lesson.ts and the like). A case file freezes
 * the payload when it is built, so a policy edited after that would otherwise
 * reach the model twice in two versions: the current one in the system
 * contract and the stale one in the payload. */
export const CURRENT_PAYLOAD_POLICIES = Object.freeze({
  classroom: { classroomPolicy: CLASSROOM_POLICY },
  "classroom-turn": { classroomPolicy: CLASSROOM_TURN_POLICY },
  "classroom-figure": { figurePolicy: CLASSROOM_FIGURE_POLICY },
  "classroom-picture": { picturePolicy: CLASSROOM_PICTURE_POLICY },
  "topic-intake": { intakePolicy: INTAKE_POLICY },
  lesson: { lessonPolicy: LESSON_POLICY },
  "cheat-sheet": { cheatSheetPolicy: CHEAT_SHEET_POLICY },
  "plan-path": { planPolicy: PLAN_POLICY },
});

/** The payload with every policy it already carries replaced by the current
 * one. A field the case does not carry is not added. */
export function withCurrentPolicies(operation, payload) {
  const current = CURRENT_PAYLOAD_POLICIES[operation];
  if (!current) return payload;
  const fresh = { ...payload };
  for (const [key, value] of Object.entries(current))
    if (key in fresh) fresh[key] = keepPlanNote(payload[key], value);
  return fresh;
}

/** The paragraph a lesson plan's (or a slide's) figure request adds after the
 * drawing rules (PLAN_FIGURE_NOTE in src/classroom-figures.ts). A case keeps
 * it when the current rules replace the stored ones, so a plan figure is
 * tested as a plan figure. */
export const PLAN_NOTE_START = "This figure is an exhibit of a live class";

function keepPlanNote(stored, current) {
  if (typeof stored !== "string" || typeof current !== "string") return current;
  const at = stored.indexOf(PLAN_NOTE_START);
  return at < 0 || current.includes(PLAN_NOTE_START)
    ? current
    : `${current} ${stored.slice(at)}`;
}

function normalizeCase(item, fallbackId) {
  if (!item || typeof item !== "object")
    throw Error(`Case ${fallbackId} must be an object`);
  const operation = item.operation;
  if (typeof operation !== "string" || !operation)
    throw Error(`Case ${fallbackId} needs an operation`);
  const id = typeof item.id === "string" && item.id ? item.id : fallbackId;
  if (!item.payload || typeof item.payload !== "object")
    throw Error(`Case ${id} needs a payload object`);
  // Learner-drawing pictures travel beside the payload, as the bridge sends
  // them (docs/BOARD.md); they are checked the way the bridge checks them, so
  // a case the relay would refuse fails here instead of in every arm. Photo
  // candidates for classroom-picture are built by the relay itself
  // (scripts/picture-route.mjs), so they get that route's own limits.
  const { images, problem } =
    operation === "classroom-picture"
      ? pictureCandidates(item.payload, item.attachments)
      : validateAttachments(operation, item.payload, item.attachments);
  if (problem) throw Error(`Case ${id} has unusable attachments: ${problem}`);
  return {
    id,
    operation,
    payload: withCurrentPolicies(operation, item.payload),
    ...(images.length ? { attachments: images } : {}),
  };
}

export function readCaseFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw Error(`Invalid cases file ${file}: ${error.message}`);
  }
  if (!Array.isArray(parsed))
    throw Error(`Cases file ${file} must hold a JSON array`);
  return parsed.map((item, index) =>
    normalizeCase(item, `${file}#${index + 1}`),
  );
}

/** A replay-sample directory: one case per live call, in file-name order. */
export function readReplayCases(directory) {
  const cases = [];
  for (const operation of readdirSync(directory).sort()) {
    const folder = join(directory, operation);
    if (!statSync(folder).isDirectory()) continue;
    for (const name of readdirSync(folder)
      .filter((entry) => entry.endsWith(".json"))
      .sort()) {
      let sample;
      try {
        sample = JSON.parse(readFileSync(join(folder, name), "utf8"));
      } catch {
        continue;
      }
      const payload = sample?.payload;
      if (!payload || typeof payload !== "object") continue;
      cases.push({
        id: name.replace(/\.json$/, ""),
        operation,
        payload: withCurrentPolicies(operation, payload),
      });
    }
  }
  return cases;
}

export function readCases(target) {
  if (typeof target !== "string" || !target)
    throw Error("Pass --cases <file|dir>");
  if (!existsSync(target)) throw Error(`Cases not found: ${target}`);
  if (statSync(target).isDirectory()) return readReplayCases(target);
  return readCaseFile(target);
}

export function readLadderRows(out) {
  const file = join(out, "results.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

/** The gateway's own failure label (a killed timer reads as timeout), but a
 * rejected answer is "invalid" as in the replay samples. */
const outcomeOf = (error) =>
  error?.code === "CLAUDE_INVALID_ANSWER" ? "invalid" : failureOutcome(error);

/** Keeps one rejected raw reply (owner-only) under rawDir, named by arm. */
function keepRejected(rawDir, { entry, setting, rep, attempt, text }) {
  if (!rawDir || typeof text !== "string") return;
  mkdirSync(rawDir, { recursive: true, mode: 0o700 });
  const safe = (value) => String(value).replace(/[^A-Za-z0-9._-]+/g, "_");
  const name = `${safe(entry.id)}-${safe(setting.setting)}-r${rep}-a${attempt}-rejected.txt`;
  writeFileSync(join(rawDir, name), text, { mode: 0o600 });
}

/** One line of <run>/rejected.jsonl: a reply the gateway refused, with the
 * arm, the attempt and the correction reason, so a judge can render or check
 * it later. Only the model's own reply text is kept (the case payload stays in
 * the case file); nothing from the environment or the learner's store. */
export function rejectedRow({
  runId,
  entry,
  setting,
  rep,
  attempt,
  problem,
  text,
  at,
}) {
  return {
    v: 1,
    at,
    runId,
    caseId: entry.id,
    operation: entry.operation,
    setting: setting.setting,
    ...(typeof entry.payload?.kind === "string"
      ? { kind: entry.payload.kind }
      : {}),
    rep,
    attempt,
    reason: typeof problem === "string" ? problem : String(problem ?? ""),
    text: typeof text === "string" ? text : null,
  };
}

/** Reads <run>/rejected.jsonl, skipping unreadable lines. */
export function readRejectedRows(out) {
  const file = join(out, "rejected.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

/** Runs every case under every setting, one fresh gateway per arm, appending
 * each row at once so an interrupted run resumes where it stopped. */
export async function runLadder({
  cases,
  settings,
  reps = 1,
  out,
  parallel = 2,
  gatewayFactory = createClaudeGateway,
  only,
  ephemeral = false,
  transport = "cli",
  // Stream each reply as the live bridge does, so firstTextMs is measured.
  stream = false,
  rawDir,
  name,
  runId,
  now = Date.now,
  log = console.log,
} = {}) {
  // Settings are validated before any directory or gateway is touched.
  const chosen = parseSettings(settings);
  assertSafeOut(out, { ephemeral });
  if (!Array.isArray(cases)) throw Error("cases must be an array");
  if (!Number.isInteger(reps) || reps < 1)
    throw Error("reps must be a positive integer");
  const limit = Math.max(1, Math.floor(Number(parallel)) || 1);
  privateDirectory(out);
  const resultsFile = join(out, "results.jsonl");
  const rejectedFile = join(out, "rejected.jsonl");
  // latestRows skips host failures and any line that is not a row object, so a
  // stray `null` line in results.jsonl cannot stop a resumed run.
  const done = new Set(latestRows(readLadderRows(out)).map(rowKey));
  const wanted = new Set(parseList(only));
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const ladderId = runId ?? `${name ?? "ladder"}-${stamp}`;
  const jobs = [];
  for (const entry of cases) {
    if (wanted.size && !wanted.has(entry.operation)) continue;
    for (const setting of chosen)
      for (let rep = 0; rep < reps; rep++) jobs.push({ entry, setting, rep });
  }
  const rows = [];
  let next = 0,
    stopped = false;
  const runArm = async ({ entry, setting, rep }) => {
    const usageRows = [];
    const correctionReasons = [];
    const gateway = gatewayFactory({
      profileFor: (operation) =>
        setting.production
          ? taskProfile(operation)
          : {
              ...taskProfile(operation),
              model: setting.model,
              effort: setting.effort,
              review: setting.review,
            },
      usageLog: (row) => usageRows.push(row),
      // Why each correction was asked for, so a first-try drop can be
      // attributed. Every rejected reply goes to <run>/rejected.jsonl so a
      // judge can render it; rawDir also keeps it as a loose file.
      onRejected: ({ attempt, problem, text }) => {
        correctionReasons.push(problem);
        const row = rejectedRow({
          runId: ladderId,
          entry,
          setting,
          rep,
          attempt,
          problem,
          text,
          at: new Date(now()).toISOString(),
        });
        appendFileSync(rejectedFile, `${JSON.stringify(row)}\n`, {
          mode: 0o600,
        });
        keepRejected(rawDir, { entry, setting, rep, attempt, text });
      },
    });
    const answers = [];
    let outcome = "valid";
    const runOptions = {
      ...(entry.attachments?.length ? { attachments: entry.attachments } : {}),
      // The streamed text itself is not kept; asking for it is what makes
      // the call stream and record when its first words appeared.
      ...(stream ? { onText: () => {} } : {}),
    };
    try {
      answers.push(
        await (Object.keys(runOptions).length
          ? gateway.run(entry.operation, entry.payload, runOptions)
          : gateway.run(entry.operation, entry.payload)),
      );
    } catch (error) {
      outcome = outcomeOf(error);
    }
    return {
      v: 1,
      at: new Date(now()).toISOString(),
      runId: ladderId,
      caseId: entry.id,
      operation: entry.operation,
      setting: setting.setting,
      ...(typeof entry.payload?.kind === "string"
        ? { kind: entry.payload.kind }
        : {}),
      rep,
      outcome,
      ...(transport === "cli" ? {} : { transport }),
      ...(stream ? { stream: true } : {}),
      answers,
      attempts: usageRows.length,
      corrections: usageRows.filter((row) => row.attempt === 1).length,
      ...(correctionReasons.length ? { correctionReasons } : {}),
      costUsd: sumKnown(usageRows.map((row) => row.costUsd)),
      durationMs: sumKnown(usageRows.map((row) => row.durationMs)),
      firstTextMs:
        usageRows.map((row) => row.firstTextMs).find(isNumber) ?? null,
      effort: [
        ...new Set(
          usageRows
            .map((row) => row.effort)
            .filter((effort) => typeof effort === "string" && effort),
        ),
      ],
      model: [
        ...new Set(
          usageRows
            .map((row) => row.model)
            .filter((model) => typeof model === "string" && model),
        ),
      ],
    };
  };
  const worker = async () => {
    while (!stopped) {
      const job = jobs[next++];
      if (!job) return;
      if (
        done.has(
          rowKey({
            caseId: job.entry.id,
            setting: job.setting.setting,
            rep: job.rep,
          }),
        )
      )
        continue;
      const row = await runArm(job);
      appendFileSync(resultsFile, `${JSON.stringify(row)}\n`, { mode: 0o600 });
      rows.push(row);
      if (HOST_FAILURES.has(row.outcome)) {
        // An arm another worker had in flight may fail the same way; only the
        // first stop is reported.
        if (!stopped)
          log(
            `${HOST_FAILURE_LABELS[row.outcome]} on ${row.caseId} (${row.setting}); stopping. New rows: ${rows.length}. Resume later with the same --out.`,
          );
        stopped = true;
        return;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, () => worker()),
  );
  return { runId: ladderId, out, resultsFile, rows };
}

/** Per operation × setting: reliability, retry-inclusive cost and speed over
 * the newest row per arm (host failures left out). */
export function summarizeLadder(rows) {
  const groups = new Map();
  for (const row of latestRows(rows)) {
    const key = `${row.operation}\u0000${row.setting}`;
    const group = groups.get(key) ?? {
      operation: row.operation,
      setting: row.setting,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  const summary = [];
  for (const { operation, setting, rows: group } of groups.values()) {
    const n = group.length;
    const costs = group.map((row) => row.costUsd);
    const durations = group.map((row) => row.durationMs);
    const firsts = group.map((row) => row.firstTextMs);
    summary.push({
      operation,
      setting,
      n,
      validRate: group.filter((row) => row.outcome === "valid").length / n,
      firstTryRate:
        group.filter((row) => row.outcome === "valid" && row.corrections === 0)
          .length / n,
      meanCostUsd: mean(costs),
      p50DurationMs: median(durations),
      p95DurationMs: percentile(durations, 95),
      p50FirstTextMs: median(firsts),
      p95FirstTextMs: percentile(firsts, 95),
    });
  }
  return summary.sort(
    (a, b) =>
      a.operation.localeCompare(b.operation) ||
      a.setting.localeCompare(b.setting),
  );
}

/** The settings per operation, cheapest mean cost first (unknown cost last). */
export function cheapestFirst(summary) {
  const grouped = new Map();
  for (const entry of Array.isArray(summary) ? summary : []) {
    const list = grouped.get(entry.operation) ?? [];
    list.push(entry);
    grouped.set(entry.operation, list);
  }
  return [...grouped.keys()].sort().map((operation) => ({
    operation,
    settings: grouped
      .get(operation)
      .sort((a, b) => {
        const left = isNumber(a.meanCostUsd) ? a.meanCostUsd : Infinity;
        const right = isNumber(b.meanCostUsd) ? b.meanCostUsd : Infinity;
        return left === right
          ? a.setting.localeCompare(b.setting)
          : left - right;
      })
      .map((entry) => entry.setting),
  }));
}

const percent = (value) =>
  isNumber(value) ? `${Math.round(value * 100)}%` : "-";
const money = (value) => (isNumber(value) ? value.toFixed(4) : "-");
const number = (value) => (isNumber(value) ? String(value) : "-");

export function formatSummary(summary) {
  const headers = [
    "operation",
    "setting",
    "n",
    "valid",
    "first-try",
    "mean$",
    "p50ms",
    "p95ms",
    "p50first",
    "p95first",
  ];
  const table = summary.map((entry) => [
    entry.operation,
    entry.setting,
    String(entry.n),
    percent(entry.validRate),
    percent(entry.firstTryRate),
    money(entry.meanCostUsd),
    number(entry.p50DurationMs),
    number(entry.p95DurationMs),
    number(entry.p50FirstTextMs),
    number(entry.p95FirstTextMs),
  ]);
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...table.map((row) => row[column].length)),
  );
  const line = (values) =>
    values.map((value, column) => value.padEnd(widths[column])).join("  ");
  return [line(headers), ...table.map(line)].join("\n");
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    // Only the first "=" ends the flag name, so a value may contain "=".
    const body = token.slice(2);
    const at = body.indexOf("=");
    const flag = at === -1 ? body : body.slice(0, at);
    const inline = at === -1 ? undefined : body.slice(at + 1);
    if (["json", "ephemeral", "stream"].includes(flag)) {
      args[flag] = true;
      continue;
    }
    const value = inline ?? argv[++index];
    if (value === undefined) throw Error(`Missing value for --${flag}`);
    args[flag] = value;
  }
  return args;
}

/** `--transport api` sends each call to the Messages API with the key in
 * STUDY_LADDER_API_KEY instead of the signed-in CLI. It checks prompt
 * quality only; never use its rows to choose a setting. */
async function transportOptions(transport = "cli") {
  // CLI runs keep only rejected replies (the API transport keeps every one).
  if (transport === "cli") return { rawDir: process.env.STUDY_LADDER_RAW_DIR };
  if (transport !== "api")
    throw Error(`Invalid --transport "${transport}": expected cli or api`);
  const { createApiSpawn } = await import("./lib/api-transport.mjs");
  const spawn = createApiSpawn({
    apiKey: process.env.STUDY_LADDER_API_KEY,
    rawDir: process.env.STUDY_LADDER_RAW_DIR,
  });
  return {
    transport: "api",
    gatewayFactory: (options) => createClaudeGateway({ ...options, spawn }),
  };
}

async function main(argv) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  if (command === "run") {
    if (!args.name && !args.out)
      throw Error("Pass --name <name> or --out <dir>");
    const out = args.out ?? defaultOut(args.name);
    const cases = readCases(args.cases);
    const result = await runLadder({
      cases,
      settings: args.settings,
      out,
      name: args.name,
      reps: args.reps === undefined ? 1 : Number(args.reps),
      parallel: args.parallel === undefined ? 2 : Number(args.parallel),
      only: args.only,
      ephemeral: !!args.ephemeral,
      stream: !!args.stream,
      ...(await transportOptions(args.transport)),
    });
    console.log(formatSummary(summarizeLadder(readLadderRows(result.out))));
    console.log(`\n${result.rows.length} new row(s) in ${result.resultsFile}`);
    return;
  }
  if (command === "summarize") {
    if (!args.name && !args.out)
      throw Error("Pass --name <name> or --out <dir>");
    const out = args.out ?? defaultOut(args.name);
    const summary = summarizeLadder(readLadderRows(out));
    if (args.json) console.log(JSON.stringify(summary, null, 2));
    else {
      if (!summary.length)
        console.log(`No rows in ${join(out, "results.jsonl")}`);
      else console.log(formatSummary(summary));
      for (const { operation, settings } of cheapestFirst(summary))
        console.log(
          `\n${operation}: cheapest first -> ${settings.join(" < ")}`,
        );
    }
    return;
  }
  throw Error(
    "Usage: ai-ladder.mjs run --cases <file|dir> --settings a,b [--name name] [--stream] | summarize [--name name] [--json]",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  });
