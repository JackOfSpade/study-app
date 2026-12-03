import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const PART_TS = readFileSync("tests/fixtures/ts-track/part-ts.md", "utf8");
const BEGIN = "<!-- BEGIN TS_CURRICULUM -->\n";
const END = "<!-- END TS_CURRICULUM -->";

/** The pinned roadmap exactly as shipped (no TS part). */
export const pinnedRoadmapText = () =>
  readFileSync("interview_prep_roadmap.md", "utf8");

/** SHA-256 of the TS curriculum block bytes, by the same rule as the others:
 * after the LF ending the BEGIN marker line, up to the END marker. */
export const tsCurriculumDigest = (text: string) =>
  createHash("sha256").update(text.split(BEGIN)[1].split(END)[0]).digest("hex");

export interface TsRoadmapOptions {
  /** The front matter `tracks:` list (default: PY, PE, TS). */
  tracks?: string;
  /** A ts_curriculum_sha256 value; null omits the field; default is correct. */
  digest?: string | null;
  /** The appended part (default: the draft's Part TS, verbatim). */
  part?: string;
}

/** The pinned roadmap with the Part TS appended, TS added to the front matter
 * `tracks:` list and a ts_curriculum_sha256 field. The merge rules block and
 * both breadth curricula are untouched, so their digests still match. */
export function tsRoadmapText(options: TsRoadmapOptions = {}) {
  const part = options.part ?? PART_TS,
    pinned = pinnedRoadmapText();
  const digest =
    options.digest === undefined ? tsCurriculumDigest(part) : options.digest;
  let text = pinned.replace(
    /^tracks: \[PY, PE\]$/m,
    `tracks: [${options.tracks ?? "PY, PE, TS"}]`,
  );
  if (digest !== null)
    text = text.replace(
      /^(pe_curriculum_sha256: .+)$/m,
      `$1\nts_curriculum_sha256: "${digest}"`,
    );
  return `${text}\n${part}`;
}
