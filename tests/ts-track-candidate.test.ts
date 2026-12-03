import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sha256 } from "../src/digest";
import { initialLearner } from "../src/learner";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { allocationCounters } from "../src/roadmap-identifiers";
import { reviewRoadmap } from "../src/roadmap-review";
import { inspectMergedDocument } from "../src/roadmap-structure";
import { buildTsTrackCandidate } from "../src/ts-track-candidate";

const local = readFileSync("interview_prep_roadmap.md", "utf8");
const tsPart = readFileSync("src/curriculum-parts/ts-track.md", "utf8");
const today = "2026-12-05";
const build = () => buildTsTrackCandidate({ local, tsPart, today });

test("candidate parses, descends directly from local and has no invalid issue", async () => {
  const candidate = await build();
  const baseline = await parseRoadmapDocument(local);
  await parseRoadmapDocument(candidate, baseline);
  const review = await reviewRoadmap(baseline, local, candidate);
  assert.equal(review.ancestry, "direct-descendant");
  assert.deepEqual(
    review.issues.filter((i) => i.severity === "invalid"),
    [],
  );
  assert.deepEqual(inspectMergedDocument(candidate).tracks, ["PY", "PE", "TS"]);
});

test("protected and PY/PE progress blocks stay byte-identical", async () => {
  const candidate = inspectMergedDocument(await build());
  const original = inspectMergedDocument(local);
  for (const name of [
    "MERGE_RULES",
    "PY_CURRICULUM",
    "PE_CURRICULUM",
    "PY_PROGRESS",
    "PE_PROGRESS",
  ])
    assert.equal(candidate.blocks[name], original.blocks[name], name);
});

test("placeholders are substituted and the TS part is appended", async () => {
  const candidate = await build();
  assert.equal(candidate.includes("DEC_TS_"), false);
  assert.equal(/\bREV\b/.test(candidate), false);
  assert.equal(candidate.includes("<date>"), false);
  assert.ok(local.endsWith("<!-- END PE_CURRICULUM -->\n"));
  assert.ok(
    candidate.includes("<!-- END PE_CURRICULUM -->\n\n# Part TS — TypeScript"),
  );
  assert.ok(candidate.endsWith("<!-- END TS_CURRICULUM -->\n"));
});

test("decision numbers come from the allocation counters and are advanced by two", async () => {
  const candidate = await build();
  const baseline = await parseRoadmapDocument(local);
  const next = allocationCounters(
    baseline,
    initialLearner(baseline),
  ).nextDecision;
  const id = (n: number) => `DEC${String(n).padStart(4, "0")}`;
  assert.equal(next, 28);
  const rows = candidate.split("\n");
  const track = rows.find((l) => l.startsWith(`| ${id(next)} | 2026-12-02`));
  const ratio = rows.find((l) =>
    l.startsWith(`| ${id(next + 1)} | 2026-12-02`),
  );
  assert.ok(track?.includes("TRACK_ADDED"));
  assert.ok(ratio?.includes("TRACK_BALANCE"));
  assert.ok(
    candidate.includes(
      `Added track TS (\`${id(next)}\`, \`${id(next + 1)}\`) under M7`,
    ),
  );
  const after = await parseRoadmapDocument(candidate, baseline);
  assert.equal(
    allocationCounters(after, initialLearner(after)).nextDecision,
    next + 2,
  );
  assert.ok(candidate.includes(`next shared decision ${id(next + 2)}`));
  assert.equal(candidate.includes(`next shared decision ${id(next)}.`), false);
});

test("front matter carries revision, parent hash, date and a correct TS digest", async () => {
  const candidate = await build();
  const doc = inspectMergedDocument(candidate);
  const old = inspectMergedDocument(local);
  assert.equal(doc.revision, old.revision + 1);
  assert.equal(doc.previous, old.revision);
  assert.equal(doc.field("parent_file_sha256"), await sha256(local));
  assert.equal(doc.field("updated_on"), today);
  assert.ok(candidate.includes(`\nupdated_on: "${today}"\n`));
  assert.ok(candidate.includes("\ntracks: [PY, PE, TS]\n"));
  assert.equal(
    await sha256(doc.blocks.TS_CURRICULUM),
    doc.field("ts_curriculum_sha256"),
  );
  const lines = candidate.split("\n");
  const pe = lines.findIndex((l) => l.startsWith("pe_curriculum_sha256:"));
  assert.ok(lines[pe + 1].startsWith('ts_curriculum_sha256: "'));
});

test("shared rows use the surrounding table format", async () => {
  const candidate = await build();
  const lines = candidate.split("\n");
  const at = (prefix: string) => lines.findIndex((l) => l.startsWith(prefix));
  // The intro table is outside SHARED_PROGRESS, which the parser's envelope
  // check freezes when a TS part is added, so it is left untouched.
  const frontOf = (raw: string) =>
    raw.slice(
      raw.indexOf("\n---\n", 4),
      raw.indexOf("<!-- BEGIN SHARED_PROGRESS -->"),
    );
  assert.equal(frontOf(candidate), frontOf(local));
  assert.equal(candidate.includes("| **TS** |"), false);
  assert.ok(lines[at("| PE | Tier 1") + 1].startsWith("| TS | Sequential"));
  assert.ok(
    lines[at("| Interleave mode |")].startsWith(
      "| Interleave mode | RATIO 2 TS : 1 PE : 1 PY",
    ),
  );
  assert.ok(
    lines[at("| Tier-lead status |")].includes(
      "PY Tier 1 CLEARED. TS is exempt from the tier-lead limit",
    ),
  );
  const rev = `| ${inspectMergedDocument(local).revision + 1} | ${today} | Added track TS`;
  assert.ok(lines[at(rev)].endsWith("| None |"));
  assert.ok(lines[at(rev) - 1].startsWith("| 9 | 2026-09-19 |"));
  assert.ok(lines[at("| DEC0029 |") - 1].startsWith("| DEC0028 |"));
  assert.ok(lines[at("| DEC0028 |") - 1].endsWith("| ACTIVE |"));
});

test("refuses a roadmap that already has TS, or one that is not parseable", async () => {
  const candidate = await build();
  await assert.rejects(
    buildTsTrackCandidate({ local: candidate, tsPart, today }),
    /TS/,
  );
  await assert.rejects(
    buildTsTrackCandidate({
      local: local.replace("tracks: [PY, PE]", "tracks: [PY, PE, TS]"),
      tsPart,
      today,
    }),
    /TS/,
  );
  await assert.rejects(
    buildTsTrackCandidate({
      local: local
        .replace("<!-- BEGIN SHARED_PROGRESS -->\n", "")
        .replace("<!-- END SHARED_PROGRESS -->", ""),
      tsPart,
      today,
    }),
    /does not parse/,
  );
});
