import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { AI_OPERATIONS } from "../scripts/lib/ai-contracts.mjs";
import {
  CALL_FILES,
  HOST_ONLY,
  RECORD_HINT,
  ROOT,
  currentDigests,
  describeStale,
  insertLogEntry,
  libImports,
  logLine,
  readRecord,
  resolveOps,
  staleOps,
} from "../scripts/ai-triage.mjs";

test("every AI call has a recorded triage for its current files", () => {
  const stale = staleOps(readRecord(ROOT), currentDigests(ROOT));
  assert.deepEqual(
    stale.map((s) => s.op),
    [],
    `AI call files changed since their recorded triage:\n${describeStale(stale)}\n\n${RECORD_HINT.replace("<ops>", stale.map((s) => s.op).join(","))}`,
  );
});

test("CALL_FILES maps exactly the AI operations", () => {
  assert.deepEqual(Object.keys(CALL_FILES).sort(), [...AI_OPERATIONS].sort());
});

test("every mapped file exists", () => {
  const missing = Object.entries(CALL_FILES).flatMap(([op, files]) =>
    files.filter((f) => !existsSync(join(ROOT, f))).map((f) => `${op}: ${f}`),
  );
  assert.deepEqual(missing, []);
});

test("every scripts/lib module is mapped to a call or listed as host-only", () => {
  const mapped = new Set(Object.values(CALL_FILES).flat());
  const libs = readdirSync(join(ROOT, "scripts/lib"))
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".d.mts"))
    .map((f) => `scripts/lib/${f}`);
  const unmapped = libs.filter((f) => !mapped.has(f) && !(f in HOST_ONLY));
  assert.deepEqual(
    unmapped,
    [],
    `Add each to the CALL_FILES of the calls whose prompt it shapes, or to HOST_ONLY with a reason (scripts/ai-triage.mjs)`,
  );
  const both = Object.keys(HOST_ONLY).filter((f) => mapped.has(f));
  assert.deepEqual(both, [], "A host-only module is also mapped to a call");
  const gone = Object.keys(HOST_ONLY).filter((f) => !libs.includes(f));
  assert.deepEqual(gone, [], "HOST_ONLY names a module that does not exist");
});

test("a call's lib modules carry the lib modules they import", () => {
  // ai-contracts.mjs holds every call's contract and the gateway serves every
  // call, so their imports are traced per call by hand instead.
  const hubs = new Set([
    "scripts/lib/ai-contracts.mjs",
    "scripts/claude-gateway.mjs",
  ]);
  const missing = [];
  for (const [op, files] of Object.entries(CALL_FILES)) {
    const listed = new Set(files);
    for (const file of files) {
      if (hubs.has(file) || !file.startsWith("scripts/")) continue;
      for (const dep of libImports(ROOT, file))
        if (!listed.has(dep)) missing.push(`${op}: ${file} imports ${dep}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("staleOps names changed, added and removed files", () => {
  const record = {
    a: { files: { x: "1", y: "2", gone: "3" }, triaged: "2026-12-01" },
    b: { files: { z: "9" }, triaged: "2026-12-01" },
  };
  const current = {
    a: { x: "1", y: "changed", fresh: "4" },
    b: { z: "9" },
    c: { w: "5" },
  };
  assert.deepEqual(staleOps(record, current), [
    {
      op: "a",
      triaged: "2026-12-01",
      changed: ["y"],
      added: ["fresh"],
      removed: ["gone"],
    },
    { op: "c", triaged: null, changed: [], added: ["w"], removed: [] },
  ]);
  assert.match(
    describeStale(staleOps(record, current)),
    /- a \(last triaged 2026-12-01\): y changed, fresh added, gone removed\n- c \(last triaged never\): w added/,
  );
});

test("logLine matches the Log's entry form and refuses bad input", () => {
  assert.equal(
    logLine({
      date: "2026-12-08",
      ops: ["classroom", "plan-path"],
      level: 1,
      reason: "  wording only;\n no test. ",
    }),
    "- 2026-12-08, `classroom`, `plan-path`: level 1. wording only; no test.",
  );
  const base = { date: "2026-12-08", ops: ["tutor"], level: 2, reason: "x" };
  assert.throws(() => logLine({ ...base, reason: "  " }), /--reason/);
  assert.throws(() => logLine({ ...base, reason: undefined }), /--reason/);
  assert.throws(() => logLine({ ...base, level: 4 }), /--level/);
  assert.throws(() => logLine({ ...base, level: NaN }), /--level/);
  assert.throws(() => logLine({ ...base, date: "8 Dec" }), /--date/);
  assert.throws(() => logLine({ ...base, ops: [] }), /op/);
});

test("insertLogEntry appends at the end of the Log section", () => {
  const doc = [
    "# Title",
    "",
    "## Log",
    "",
    "- 2026-12-01: first.",
    "",
    "- 2026-12-02: second.",
    "",
    "## Later",
    "",
    "text",
    "",
  ].join("\n");
  assert.equal(
    insertLogEntry(doc, "- NEW"),
    [
      "# Title",
      "",
      "## Log",
      "",
      "- 2026-12-01: first.",
      "",
      "- 2026-12-02: second.",
      "- NEW",
      "",
      "## Later",
      "",
      "text",
      "",
    ].join("\n"),
  );
  // Log as the last section: the entry goes after the last line of text.
  assert.equal(
    insertLogEntry("## Log\n\n- a\n\n", "- NEW"),
    "## Log\n\n- a\n- NEW\n\n",
  );
  assert.equal(insertLogEntry("## Log\n", "- NEW"), "## Log\n- NEW\n");
  // A "### " subheading inside the Log does not end it.
  assert.equal(
    insertLogEntry("## Log\n- a\n### Sub\n- b\n## Next", "- NEW"),
    "## Log\n- a\n### Sub\n- b\n- NEW\n## Next",
  );
  assert.throws(() => insertLogEntry("# No log\n", "- NEW"), /## Log/);
});

test("insertLogEntry works on the real document's Log", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = readFileSync(join(ROOT, "docs/AI_MODEL_SELECTION.md"), "utf8");
  const out = insertLogEntry(doc, "- TEST-ENTRY");
  const lines = out.split("\n");
  const at = lines.indexOf("- TEST-ENTRY");
  const log = lines.indexOf("## Log");
  assert.ok(at > log);
  assert.equal(
    lines.slice(log + 1, at).some((l) => /^## /.test(l)),
    false,
    "the entry stays inside the Log",
  );
  const next = lines.findIndex((l, i) => i > at && /^## /.test(l));
  assert.ok(
    next === -1 || lines.slice(at + 1, next).every((l) => l.trim() === ""),
    "the entry is the Log's last",
  );
  assert.equal(out.length, doc.length + "- TEST-ENTRY\n".length);
});

test("resolveOps reads all, stale and comma lists", () => {
  assert.deepEqual(resolveOps("all", []), [...AI_OPERATIONS]);
  assert.deepEqual(
    resolveOps("stale", [{ op: "tutor" }, { op: "classroom" }]),
    ["tutor", "classroom"],
  );
  assert.throws(() => resolveOps("stale", []), /nothing to record/);
  assert.deepEqual(resolveOps("plan-path, generate,generate", []), [
    "generate",
    "plan-path",
  ]);
  assert.throws(() => resolveOps("generate,nope", []), /Unknown op\(s\): nope/);
  assert.throws(() => resolveOps("", []), /--ops/);
});

test("init, status and record on a temporary copy of the tree", async () => {
  const { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { initRecord, recordTriage, RECORD_FILE, DOC_FILE } =
    await import("../scripts/ai-triage.mjs");
  const root = mkdtempSync(join(tmpdir(), "ai-triage-"));
  try {
    for (const file of [...new Set(Object.values(CALL_FILES).flat()), DOC_FILE])
      cpSync(join(ROOT, file), join(root, file), { recursive: true });
    initRecord({ root, date: "2026-12-01" });
    assert.throws(() => initRecord({ root, date: "2026-12-01" }), /exists/);
    assert.deepEqual(staleOps(readRecord(root), currentDigests(root)), []);

    appendFileSync(join(root, "scripts/lib/path-plan.mjs"), "\n// edit\n");
    const stale = staleOps(readRecord(root), currentDigests(root));
    assert.deepEqual(
      stale.map((s) => [s.op, s.changed]),
      [["plan-path", ["scripts/lib/path-plan.mjs"]]],
    );

    const docBefore = readFileSync(join(root, DOC_FILE), "utf8");
    assert.throws(
      () =>
        recordTriage({
          root,
          ops: "stale",
          level: 1,
          reason: "",
          date: "2026-12-08",
        }),
      /--reason/,
    );
    assert.equal(readFileSync(join(root, DOC_FILE), "utf8"), docBefore);

    const { ops, line } = recordTriage({
      root,
      ops: "stale",
      level: 1,
      reason: "a comment only.",
      date: "2026-12-08",
    });
    assert.deepEqual(ops, ["plan-path"]);
    assert.equal(line, "- 2026-12-08, `plan-path`: level 1. a comment only.");
    assert.equal(
      readFileSync(join(root, DOC_FILE), "utf8"),
      insertLogEntry(docBefore, line),
    );
    const record = JSON.parse(readFileSync(join(root, RECORD_FILE), "utf8"));
    assert.equal(record["plan-path"].triaged, "2026-12-08");
    assert.equal(record.generate.triaged, "2026-12-01");
    assert.deepEqual(Object.keys(record), [...AI_OPERATIONS]);
    assert.deepEqual(staleOps(record, currentDigests(root)), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
