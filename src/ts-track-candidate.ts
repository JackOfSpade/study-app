import { sha256 } from "./digest";
import {
  formatIdentifier,
  readIdentifierCounters,
} from "./roadmap-identifiers";
import { inspectMergedDocument, sectionRange } from "./roadmap-structure";

const BEGIN_TS = "<!-- BEGIN TS_CURRICULUM -->";
const END_TS = "<!-- END TS_CURRICULUM -->";

// Rows from docs/drafts/typescript-track-roadmap.md section 2, with their
// placeholders; they are substituted together with the TS part.
// The intro table lies outside SHARED_PROGRESS, which parseRoadmapDocument's
// envelope check treats as immutable when a TS part is added (only the TS part
// and its two header fields may change). Writing the row would make every
// candidate unadoptable, so it stays off until that check allows it.
const INCLUDE_INTRO_ROW = false;
const INTRO_ROW =
  "| **TS** | TypeScript and React for a Python programmer: 14 topics, 56 objectives | New track, `DEC_TS_TRACK` | Added at merged revision REV; no study yet |";
const DASHBOARD_ROW =
  "| TS | Sequential / T01 / TEACH | 0/14 topics taught | 0/154; D1 0/56; D2 0/56 | None | Class for T01, then its D1 check |";
const INTERLEAVE_VALUE =
  "RATIO 2 TS : 1 PE : 1 PY (pattern TS, PE, TS, PY) while any TS topic is untaught (`DEC_TS_RATIO`); then RATIO 1 PY : 2 PE : 1 TS until TS D3 clears; then RATIO 1 PY : 2 PE with TS due reviews only";
const TIER_LEAD_SENTENCE =
  "TS is exempt from the tier-lead limit in both directions (`DEC_TS_TRACK`); PE objectives that need TypeScript wait for the TS topics named in the TS dependency map";
const DECISION_ROWS = [
  "| DEC_TS_TRACK | 2026-12-02 / structural | TRACK_ADDED | New track TS under M7; PE scheduling | Learner asked to learn TypeScript from scratch for frontend product work, keeping Python for algorithms and PE's TypeScript/React + Python stack (`PE:DEC0009`, DEC0025). Chosen: a separate sequential, teach-first track rather than PE extensions, because PE's breadth tiers would hold applied TypeScript until every PE D1 checkpoint cleared. Scope is fluent everyday TypeScript; type-level programming is excluded unless the learner asks. TS is exempt from the tier-lead limit in both directions; PE objectives that read or produce TypeScript are gated by the TS dependency map instead. PE evidence, including `S0007-EV01` (PE:X08.1), never counts toward TS (M4) | Revisit if the learner adds advanced TypeScript scope or pauses the track | ACTIVE |",
  "| DEC_TS_RATIO | 2026-12-02 / structural | TRACK_BALANCE | Cross-track ratio | Learner has no interview deadline and asked to optimise for learning: teach in small steps and apply each within a day or two. 2 TS : 1 PE : 1 PY while TS topics remain untaught; 1 PY : 2 PE : 1 TS until TS D3 clears; then 1 PY : 2 PE (DEC0019) | Learner may change the ratio at any time | ACTIVE |",
];
const REVISION_ROW =
  "| REV | <date> | Added track TS (`DEC_TS_TRACK`, `DEC_TS_RATIO`) under M7: new Part TS with contract (including its cross-track rules), progress block, and curriculum. Merge rules, PY and PE blocks unchanged | None |";

/** Insert `row` after the first line matching `anchor` (or the last table row
 * when `anchor` is undefined) in `text`. */
function insertRow(text: string, row: string, anchor?: RegExp) {
  const lines = text.split("\n");
  let at = -1;
  if (anchor) at = lines.findIndex((l) => anchor.test(l));
  else
    for (let i = lines.length - 1; i >= 0 && at < 0; i--)
      if (lines[i].startsWith("|")) at = i;
  if (at < 0) throw Error("TS track candidate: table row anchor not found");
  lines.splice(at + 1, 0, row);
  return lines.join("\n");
}

/** Apply `edit` to the text of one `### heading` section of `shared`. */
function editSection(
  shared: string,
  heading: string,
  edit: (text: string) => string,
) {
  const range = sectionRange(shared, heading);
  if (!range)
    throw Error(`TS track candidate: section "${heading}" is missing`);
  return (
    shared.slice(0, range.start) + edit(range.text) + shared.slice(range.end)
  );
}

/** Replace a front matter value, keeping that field's quoting style. */
function setField(header: string, key: string, value: string) {
  const re = new RegExp(`^${key}: (.*)$`, "m");
  const found = re.exec(header);
  if (!found) throw Error(`TS track candidate: header ${key} is missing`);
  const quoted = found[1].startsWith('"');
  return header.replace(re, () => `${key}: ${quoted ? `"${value}"` : value}`);
}

/** Turns the learner's merged roadmap into the next revision with track TS. */
export async function buildTsTrackCandidate(input: {
  local: string;
  tsPart: string;
  today: string;
}): Promise<string> {
  const { local, tsPart, today } = input;
  if (typeof local !== "string" || typeof tsPart !== "string")
    throw Error("TS track candidate needs roadmap and TS part text");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today))
    throw Error("TS track candidate needs a YYYY-MM-DD date");
  if (local.includes("BEGIN TS_CURRICULUM"))
    throw Error("The roadmap already contains a TS curriculum");
  const end = local.indexOf("\n---\n", 4);
  if (!local.startsWith("---\n") || end < 0)
    throw Error("The roadmap does not parse as a merged roadmap");
  if (/^tracks:.*\bTS\b/m.test(local.slice(4, end)))
    throw Error("The roadmap already declares the TS track");
  let doc: ReturnType<typeof inspectMergedDocument>;
  try {
    doc = inspectMergedDocument(local);
  } catch (e) {
    throw Error(
      `The roadmap does not parse as a merged roadmap: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (doc.tracks.includes("TS") || doc.sequential.length > 0)
    throw Error("The roadmap already declares the TS track");
  const read = readIdentifierCounters(local, false, doc);
  if (read.issue) throw Error(read.issue);
  const decision = read.counters.nextDecision,
    revision = doc.revision + 1;

  const substitute = (text: string) =>
    text
      .replaceAll("DEC_TS_TRACK", formatIdentifier("DEC", decision, 4))
      .replaceAll("DEC_TS_RATIO", formatIdentifier("DEC", decision + 1, 4))
      .replace(/\bREV\b/g, String(revision))
      .replaceAll("<date>", today);

  // The TS part, and the digest of its curriculum block bytes.
  const part = substitute(tsPart).replace(/\n+$/, "\n");
  const a = part.indexOf(BEGIN_TS + "\n"),
    b = part.indexOf(END_TS);
  if (
    a < 0 ||
    b <= a ||
    part.split(BEGIN_TS).length !== 2 ||
    part.split(END_TS).length !== 2
  )
    throw Error("The TS part needs exactly one TS_CURRICULUM block");
  const tsDigest = await sha256(part.slice(a + BEGIN_TS.length + 1, b));

  // Front matter.
  const header = local.slice(4, end);
  if (!/^tracks: *\[ *PY *, *PE *\] *$/m.test(header))
    throw Error("The roadmap front matter tracks list is not [PY, PE]");
  const peLine = /^pe_curriculum_sha256: (.*)$/m.exec(header);
  if (!peLine) throw Error("TS track candidate: pe_curriculum_sha256 missing");
  let newHeader = header.replace(
    /^tracks: *\[.*\] *$/m,
    "tracks: [PY, PE, TS]",
  );
  newHeader = newHeader.replace(
    peLine[0],
    () =>
      `${peLine[0]}\nts_curriculum_sha256: ${peLine[1].startsWith('"') ? `"${tsDigest}"` : tsDigest}`,
  );
  newHeader = setField(newHeader, "revision", String(revision));
  newHeader = setField(newHeader, "previous_revision", String(doc.revision));
  newHeader = setField(newHeader, "parent_file_sha256", await sha256(local));
  newHeader = setField(newHeader, "updated_on", today);

  // Shared progress block and the intro table above it.
  const sharedStart = local.indexOf("<!-- BEGIN SHARED_PROGRESS -->\n"),
    bodyStart = sharedStart + "<!-- BEGIN SHARED_PROGRESS -->\n".length,
    bodyEnd = local.indexOf("<!-- END SHARED_PROGRESS -->");
  let before = local.slice(end + 5, sharedStart);
  if (INCLUDE_INTRO_ROW)
    before = insertRow(before, substitute(INTRO_ROW), /^\| \*\*PE\*\* \|/);
  let shared = local.slice(bodyStart, bodyEnd);
  shared = editSection(shared, "S0.1 Unified dashboard", (t) =>
    insertRow(t, DASHBOARD_ROW, /^\| PE \|/),
  );
  shared = editSection(
    shared,
    "S0.2 Shared scheduler and resume packet",
    (t) => {
      const lines = t.split("\n");
      const set = (label: string, edit: (line: string) => string) => {
        const i = lines.findIndex((l) => l.startsWith(`| ${label} |`));
        if (i < 0) throw Error(`TS track candidate: S0.2 row ${label} missing`);
        lines[i] = edit(lines[i]);
      };
      set(
        "Interleave mode",
        () => `| Interleave mode | ${substitute(INTERLEAVE_VALUE)} |`,
      );
      set("Tier-lead status", (line) => {
        if (!line.endsWith(" |"))
          throw Error("TS track candidate: malformed Tier-lead status row");
        return `${line.slice(0, -2).replace(/[.;]\s*$/, "")}. ${substitute(TIER_LEAD_SENTENCE)} |`;
      });
      // Advance the stated next shared decision (and the counter table, if any).
      const width = (n: string) => Math.max(4, n.length);
      set("Reserved next identifiers (shared counters)", (line) => {
        const re = /(next shared decision DEC)(\d+)/i;
        if (!re.test(line))
          throw Error("TS track candidate: no stated next shared decision");
        return line.replace(
          re,
          (_m, p: string, n: string) =>
            `${p}${String(decision + 2).padStart(width(n), "0")}`,
        );
      });
      return lines.join("\n");
    },
  );
  shared = shared.replace(
    /^(\| decision \| GLOBAL \| )\d+( \|)$/m,
    (_m, p: string, s: string) => `${p}${decision + 2}${s}`,
  );
  shared = editSection(shared, "S0.3 Shared decisions", (t) =>
    insertRow(t, DECISION_ROWS.map(substitute).join("\n")),
  );
  shared = editSection(shared, "S0.5 Merged revision history", (t) =>
    insertRow(t, substitute(REVISION_ROW)),
  );

  const merged =
    "---\n" +
    newHeader +
    local.slice(end, end + 5) +
    before +
    local.slice(sharedStart, bodyStart) +
    shared +
    local.slice(bodyEnd);
  const finalNewline = merged.endsWith("\n");
  const candidate =
    merged.replace(/\n+$/, "") +
    "\n\n" +
    part.replace(/\n+$/, "") +
    (finalNewline ? "\n" : "");

  // Self-check: the result must parse, declare TS, and carry the counters.
  const check = inspectMergedDocument(candidate);
  if (
    check.tracks.join(",") !== "PY,PE,TS" ||
    (await sha256(check.blocks.TS_CURRICULUM)) !==
      check.field("ts_curriculum_sha256")
  )
    throw Error("TS track candidate failed its structural self-check");
  const counters = readIdentifierCounters(candidate, false, check);
  if (counters.issue || counters.counters.nextDecision !== decision + 2)
    throw Error("TS track candidate did not advance the decision counter");
  return candidate;
}
