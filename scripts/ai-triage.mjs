#!/usr/bin/env node
/** The change-triage guard for AI calls (docs/AI_MODEL_SELECTION.md,
 * "Versions and change triage"). Each call's prompt and contract are decided by
 * a known set of files; docs/ai-triage.json records a content digest of each as
 * of the call's last recorded triage. `tests/ai-triage.test.mjs` fails when a
 * call's files differ from that record, so a prompt change cannot land without
 * a triage level in the Log.
 *
 *   npm run ai:triage -- status
 *   npm run ai:triage -- record --ops <a,b|all|stale> --level <1|2|3> --reason "<text>" [--date YYYY-MM-DD]
 *   npm run ai:triage -- init [--force] [--date YYYY-MM-DD]
 *
 * No model is called and nothing is spent. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AI_OPERATIONS } from "./lib/ai-contracts.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const RECORD_FILE = "docs/ai-triage.json";
export const DOC_FILE = "docs/AI_MODEL_SELECTION.md";

/** Every call: the gateway (system prompt, preamble, CLI tools, reply parsing),
 * the contracts module (each call's opening, contract text and validator
 * branch) and the record check those validators share. A change to
 * ai-contracts.mjs is therefore a change to every call, which is right: the
 * shared preamble and every contract live there. */
const BASE = [
  "scripts/claude-gateway.mjs",
  "scripts/lib/ai-contracts.mjs",
  "scripts/lib/is-record.mjs",
];
/** The question-writing guidance and the board schema it imports. */
const QUESTION_POLICY = [
  "scripts/lib/study-question-policy.mjs",
  "scripts/lib/board-schema.mjs",
];
/** The lesson policy and schema with what they import. */
const LESSON_LIBS = [
  "scripts/lib/lesson-policy.mjs",
  "scripts/lib/lesson-schema.mjs",
  ...QUESTION_POLICY,
  "scripts/lib/svg-safe.mjs",
];
/** The classroom policies (class, turn, figure, picture and intake) and the
 * schema with what they import. */
const CLASSROOM_LIBS = [
  "scripts/lib/classroom-policy.mjs",
  "scripts/lib/classroom-schema.mjs",
  "scripts/lib/lesson-schema.mjs",
  ...QUESTION_POLICY,
  "scripts/lib/svg-safe.mjs",
];

/** The files whose difference decides each call's triage level: the shared
 * base, the scripts/lib modules its instructions, validator, schema and policy
 * come from (with the lib modules they import), and the app code that builds
 * its payload. `scripts/lib/attachments.mjs` is listed only for the calls that
 * send pictures (it writes their image labels). */
export const CALL_FILES = Object.freeze({
  generate: [
    ...BASE,
    ...QUESTION_POLICY,
    "scripts/lib/question-parts.mjs",
    "scripts/lib/scope-ids.mjs",
    "scripts/lib/question-review.mjs",
    "src/ai.ts",
    "src/career-profile.ts",
  ],
  tutor: [
    ...BASE,
    ...QUESTION_POLICY,
    "scripts/lib/question-parts.mjs",
    "scripts/lib/help-gate.mjs",
    "scripts/lib/board-answer.mjs",
    "scripts/lib/probe-reply.mjs",
    "scripts/lib/topic-assessment.mjs",
    "scripts/lib/attachments.mjs",
    "src/ai.ts",
    "src/knowledge-probe.ts",
    "src/question-parts.ts",
    "src/drawing-images.ts",
  ],
  assess: [
    ...BASE,
    ...QUESTION_POLICY,
    "scripts/lib/attachments.mjs",
    "scripts/lib/board-answer.mjs",
    "scripts/lib/question-parts.mjs",
    "src/ai.ts",
    "src/board-state.ts",
    "src/curriculum.ts",
    "src/learning-assessment.ts",
    "src/drawing-images.ts",
  ],
  "reconcile-roadmap": [
    ...BASE,
    "scripts/lib/roadmap-edits.mjs",
    "src/roadmap-adoption.ts",
  ],
  "review-environment": [...BASE, "src/ai.ts", "src/environment-review.ts"],
  lesson: [...BASE, ...LESSON_LIBS, "src/lesson.ts"],
  "lesson-chat": [...BASE, ...LESSON_LIBS, "src/lesson.ts"],
  classroom: [...BASE, ...CLASSROOM_LIBS, "src/classroom.ts"],
  "classroom-turn": [
    ...BASE,
    ...CLASSROOM_LIBS,
    "src/classroom.ts",
    "src/classroom-player.ts",
  ],
  // src/classroom-figures.ts also builds the request for a figure of a live
  // class's lesson plan (planFigurePayload), which reads the plan's shape.
  "classroom-figure": [
    ...BASE,
    ...CLASSROOM_LIBS,
    "scripts/lib/class-plan-schema.mjs",
    "src/classroom-figures.ts",
  ],
  "classroom-picture": [
    ...BASE,
    ...CLASSROOM_LIBS,
    "scripts/lib/picture-search.mjs",
    "scripts/lib/attachments.mjs",
    "scripts/picture-route.mjs",
    "src/classroom-figures.ts",
  ],
  // The lesson plan of a live class: its policy (ai-contracts.mjs) quotes the
  // class policy, its format and validator are the plan schema, and its
  // request is the scripted class's own (classroomPayload in
  // src/classroom.ts) as src/live-prepare.ts sends it, with the earlier
  // classes of the topic built by src/live-series.ts.
  "class-plan": [
    ...BASE,
    ...CLASSROOM_LIBS,
    "scripts/lib/class-plan-schema.mjs",
    "scripts/lib/class-plan-check.mjs",
    "src/classroom.ts",
    "src/live-prepare.ts",
    "src/live-series.ts",
  ],
  // A slide made during a live class on the tutor's request: its policy
  // (ai-contracts.mjs) quotes the class policy, its format and validator are
  // the plan schema's (normalizeExhibit, lintExhibit), its request is built
  // and its figure or photo made by src/live-exhibit.ts through the plan
  // figure pass of src/classroom-figures.ts.
  "class-exhibit": [
    ...BASE,
    ...CLASSROOM_LIBS,
    "scripts/lib/class-plan-schema.mjs",
    "src/classroom-figures.ts",
    "src/live-exhibit.ts",
  ],
  "topic-intake": [
    ...BASE,
    "scripts/lib/topic-intake.mjs",
    ...CLASSROOM_LIBS,
    "src/classroom-intake.ts",
  ],
  "cheat-sheet": [
    ...BASE,
    "scripts/lib/cheat-sheet-schema.mjs",
    "src/cheat-sheet.ts",
  ],
  // The separate verdict step: the reply's normalizer, the client that
  // builds the request and judges with one retry, and the bridge wrapper.
  "check-verdict": [
    ...BASE,
    "scripts/lib/verdict-schema.mjs",
    "src/live-verdict.ts",
    "src/bridge-client.ts",
  ],
  "plan-path": [
    ...BASE,
    "scripts/lib/path-plan.mjs",
    "src/path-planner.ts",
    "src/attempt-record.ts",
    "src/path-route.ts",
    "src/learning-path.ts",
  ],
});

/** scripts/lib modules deliberately mapped to no call, and why. */
export const HOST_ONLY = Object.freeze({
  "scripts/lib/api-transport.mjs":
    "measurement-only stand-in for the CLI process used by the ladder's --transport api; never in production",
  "scripts/lib/bridge-code.mjs":
    "locates the relay's own code folder for the bridge server",
  "scripts/lib/digest.mjs":
    "SHA-256 helper for runners, serving and the curriculum import",
  "scripts/lib/eleven-listen.mjs":
    "streams the learner's speech to ElevenLabs' realtime recognition for a class (scripts/listen-route.mjs); no model prompt",
  "scripts/lib/tts-normalise.mjs":
    "turns code symbols into spoken words before text-to-speech (live-player); no model prompt",
  "scripts/lib/eleven-voice.mjs":
    "text-to-speech route for the classroom voice; no model prompt",
  "scripts/lib/live-tutor.mjs":
    "the live tutor's and its opener's instructions and turn notes (live-tutor, live-opener). They are model prompts, but those two calls run in the warm session (scripts/live-route.mjs), not through the gateway, so they are not in AI_OPERATIONS and this guard, which is keyed by operation, cannot hold a record for them; until they join it (docs/LIVE_TUTOR_PLAN.md, stage 5) a change to this file is triaged by hand against their rows in docs/AI_MODEL_SELECTION.md",
  "scripts/lib/measure.mjs":
    "numeric helpers for usage logs and measurement scripts",
  "scripts/lib/private-fs.mjs":
    "private file and folder writes for logs and stores",
  "scripts/lib/reply-stream.mjs":
    "splits the live tutor's streamed reply into sentences and tags; no model prompt",
  "scripts/lib/safe-equal.mjs": "constant-time token comparison for the bridge",
  "scripts/lib/stamp-console.mjs": "timestamps service log lines",
  "scripts/lib/voice-library.mjs":
    "draws the classroom's tutor voice from the ElevenLabs library; no model prompt",
  "scripts/lib/warm-session.mjs":
    "the live tutor's warm Claude process (scripts/live-route.mjs), which runs outside the gateway's operations; it holds that session's system prompt, so it moves to the live-tutor and live-opener calls when they join AI_OPERATIONS (docs/LIVE_TUTOR_PLAN.md, stage 5)",
});

/** Hex SHA-256 of a file's text with CRLF read as LF, so a checkout with
 * converted line endings records the same digest. */
export function fileDigest(root, file) {
  const text = readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(text).digest("hex");
}

/** `{op: {path: digest}}` for the given ops (default all) in the given tree. */
export function currentDigests(root = ROOT, ops = AI_OPERATIONS) {
  return Object.fromEntries(
    ops.map((op) => [
      op,
      Object.fromEntries(
        [...new Set(CALL_FILES[op])].map((file) => [
          file,
          fileDigest(root, file),
        ]),
      ),
    ]),
  );
}

export function readRecord(root = ROOT) {
  const path = join(root, RECORD_FILE);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

export function writeRecord(root, record) {
  const ordered = Object.fromEntries(
    AI_OPERATIONS.filter((op) => record[op]).map((op) => [op, record[op]]),
  );
  writeFileSync(
    join(root, RECORD_FILE),
    `${JSON.stringify(ordered, null, 2)}\n`,
  );
}

/** The ops whose current files differ from the record, each with its changed,
 * added (newly mapped or never recorded) and removed files. An op missing from
 * the record is stale with every file added. */
export function staleOps(record, current) {
  const stale = [];
  for (const op of Object.keys(current)) {
    const was = record?.[op]?.files ?? {};
    const now = current[op];
    const changed = Object.keys(now).filter(
      (file) => file in was && was[file] !== now[file],
    );
    const added = Object.keys(now).filter((file) => !(file in was));
    const removed = Object.keys(was).filter((file) => !(file in now));
    if (changed.length || added.length || removed.length)
      stale.push({
        op,
        triaged: record?.[op]?.triaged ?? null,
        changed,
        added,
        removed,
      });
  }
  return stale;
}

/** One line per stale op, naming the files. */
export function describeStale(stale) {
  return stale
    .map(({ op, triaged, changed, added, removed }) => {
      const parts = [
        ...changed.map((f) => `${f} changed`),
        ...added.map((f) => `${f} added`),
        ...removed.map((f) => `${f} removed`),
      ];
      return `- ${op} (last triaged ${triaged ?? "never"}): ${parts.join(", ")}`;
    })
    .join("\n");
}

export const RECORD_HINT =
  'Triage the change (docs/AI_MODEL_SELECTION.md, "Versions and change triage"), then run: npm run ai:triage -- record --ops <ops> --level <1|2|3> --reason "<one-line reason>"';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's local date as YYYY-MM-DD. */
export function today(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The Log line for one triage, in the form the existing entries use. */
export function logLine({ date, ops, level, reason }) {
  if (!DATE.test(date ?? "")) throw Error("--date must be YYYY-MM-DD");
  if (!Array.isArray(ops) || !ops.length) throw Error("Name at least one op");
  if (![1, 2, 3].includes(level)) throw Error("--level must be 1, 2 or 3");
  const text = String(reason ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text)
    throw Error(
      "--reason is required: say why this level, and for level 2 or 3 what test ran or that it is deferred",
    );
  return `- ${date}, ${ops.map((op) => `\`${op}\``).join(", ")}: level ${level}. ${text}`;
}

/** `doc` with `line` added as the last entry of its "## Log" section (just
 * before the next "## " heading, or at the end). Trailing blank lines of the
 * section stay after the new entry. Pure: no file is read or written. */
export function insertLogEntry(doc, line) {
  const lines = doc.split("\n");
  const start = lines.findIndex((l) => /^## Log\s*$/.test(l));
  if (start === -1) throw Error('No "## Log" section in the document');
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end === -1) end = lines.length;
  let last = end - 1;
  while (last > start && lines[last].trim() === "") last--;
  lines.splice(last + 1, 0, line);
  return lines.join("\n");
}

/** Resolves `--ops` against the stale list: "all", "stale" or a comma list. */
export function resolveOps(spec, stale) {
  const value = String(spec ?? "").trim();
  if (!value) throw Error("Pass --ops <a,b|all|stale>");
  if (value === "all") return [...AI_OPERATIONS];
  if (value === "stale") {
    if (!stale.length) throw Error("No call is stale; nothing to record");
    return stale.map((s) => s.op);
  }
  const ops = [
    ...new Set(
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const unknown = ops.filter((op) => !AI_OPERATIONS.includes(op));
  if (unknown.length)
    throw Error(
      `Unknown op(s): ${unknown.join(", ")}. Known: ${AI_OPERATIONS.join(", ")}`,
    );
  if (!ops.length) throw Error("Pass --ops <a,b|all|stale>");
  return AI_OPERATIONS.filter((op) => ops.includes(op));
}

/** Appends the Log line and re-records the named ops' digests. */
export function recordTriage({ root = ROOT, ops, level, reason, date }) {
  const current = currentDigests(root);
  const record = readRecord(root);
  const chosen = resolveOps(ops, staleOps(record, current));
  const line = logLine({ date, ops: chosen, level, reason });
  const docPath = join(root, DOC_FILE);
  writeFileSync(docPath, insertLogEntry(readFileSync(docPath, "utf8"), line));
  for (const op of chosen) record[op] = { files: current[op], triaged: date };
  writeRecord(root, record);
  return { ops: chosen, line };
}

/** Writes every op's current digests without touching the doc (bootstrap). */
export function initRecord({ root = ROOT, date, force = false }) {
  if (!DATE.test(date ?? "")) throw Error("--date must be YYYY-MM-DD");
  if (existsSync(join(root, RECORD_FILE)) && !force)
    throw Error(
      `${RECORD_FILE} already exists; use record, or init --force to overwrite it`,
    );
  const current = currentDigests(root);
  const record = Object.fromEntries(
    AI_OPERATIONS.map((op) => [op, { files: current[op], triaged: date }]),
  );
  writeRecord(root, record);
  return record;
}

/** scripts/lib modules a source file imports at runtime (type-only imports
 * skipped), as repo-relative paths. `file` is repo-relative. */
export function libImports(root, file) {
  const source = readFileSync(join(root, file), "utf8");
  const found = new Set();
  const pattern = /^import\s+(type\s+)?[^;]*?from\s+"([^"]+)"/gm;
  for (const match of source.matchAll(pattern)) {
    if (match[1]) continue;
    const target = join(dirname(file), match[2]).replace(/\\/g, "/");
    if (/^scripts\/lib\/[^/]+\.mjs$/.test(target)) found.add(target);
  }
  return [...found];
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const body = token.slice(2);
    const at = body.indexOf("=");
    const flag = at === -1 ? body : body.slice(0, at);
    const inline = at === -1 ? undefined : body.slice(at + 1);
    if (["force", "json"].includes(flag)) {
      args[flag] = true;
      continue;
    }
    const value = inline ?? argv[++index];
    if (value === undefined) throw Error(`Missing value for --${flag}`);
    args[flag] = value;
  }
  return args;
}

function main(argv) {
  const [command, ...rest] = argv;
  const args = parseArgs(rest);
  if (command === "status") {
    const stale = staleOps(readRecord(), currentDigests());
    if (args.json) console.log(JSON.stringify(stale, null, 2));
    else if (!stale.length)
      console.log(`Every call matches ${RECORD_FILE}; nothing to triage.`);
    else {
      console.log(
        `${stale.length} call(s) changed since their recorded triage:\n${describeStale(stale)}\n\n${RECORD_HINT}`,
      );
    }
    if (stale.length) process.exitCode = 1;
    return;
  }
  if (command === "record") {
    const level = Number(args.level);
    const { ops, line } = recordTriage({
      ops: args.ops,
      level,
      reason: args.reason,
      date: args.date ?? today(),
    });
    console.log(
      `Recorded ${ops.join(", ")} in ${RECORD_FILE} and added to the Log of ${DOC_FILE}:\n${line}`,
    );
    return;
  }
  if (command === "init") {
    const record = initRecord({
      date: args.date ?? today(),
      force: !!args.force,
    });
    console.log(
      `Wrote ${RECORD_FILE} for ${Object.keys(record).length} calls (the doc is unchanged).`,
    );
    return;
  }
  throw Error(
    'Usage: ai-triage.mjs status [--json] | record --ops <a,b|all|stale> --level <1|2|3> --reason "<text>" [--date YYYY-MM-DD] | init [--force] [--date YYYY-MM-DD]',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error?.message ?? error);
    process.exitCode = 1;
  }
