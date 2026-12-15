/**
 * The typed mark validator behind a live class's checks (research E3, E6, E11,
 * E13, E14, E15). Pure functions only: no DOM, no timers, no logging. Every
 * function returns what the caller should do and what it should log. Nothing
 * here is wired into the class yet (docs/drafts/mark-validator.md).
 */
import { classifyCheckPrompt } from "./live-check-gate";
import type { CheckPromptKind, GateMark } from "./live-check-gate";

// ---------------------------------------------------------------------------
// Part algebra: "x2", "x2.L4", "x2.L3-L6", "x2.L4.t3", "x5.r2c3", "x5.r2",
// "x5.c1", "x7.gCache"
// ---------------------------------------------------------------------------

export type Part = string;
export type PartKind =
  "exhibit" | "line" | "range" | "token" | "cell" | "row" | "col" | "region";

export interface ParsedPart {
  exhibit: string;
  kind: PartKind;
  /** First and last line (line, range, token). */
  lo?: number;
  hi?: number;
  tok?: number;
  row?: number;
  col?: number;
  region?: string;
}

export type Granularity = "token" | "line" | "block" | "exhibit" | "none";
export const GRANULARITY_RANK: Record<Granularity, number> = {
  token: 0,
  line: 1,
  block: 2,
  exhibit: 3,
  none: 4,
};

const PART_RE = /^([A-Za-z]+\d+)(?:\.(.+))?$/;

/** A part id taken apart; undefined when it is not a part id. */
export function parsePart(part: string): ParsedPart | undefined {
  const m = PART_RE.exec(String(part ?? "").trim());
  if (!m) return undefined;
  const exhibit = m[1].toLowerCase();
  const rest = m[2];
  if (rest === undefined) return { exhibit, kind: "exhibit" };
  const line = /^[Ll](\d+)(?:-[Ll]?(\d+))?(?:\.[tT](\d+))?$/.exec(rest);
  if (line) {
    const a = Number(line[1]);
    const b = line[2] === undefined ? a : Number(line[2]);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (line[3] !== undefined) {
      if (lo !== hi) return undefined;
      return { exhibit, kind: "token", lo, hi, tok: Number(line[3]) };
    }
    return { exhibit, kind: lo === hi ? "line" : "range", lo, hi };
  }
  const cell = /^[rR](\d+)[cC](\d+)$/.exec(rest);
  if (cell)
    return {
      exhibit,
      kind: "cell",
      row: Number(cell[1]),
      col: Number(cell[2]),
    };
  const row = /^[rR](\d+)$/.exec(rest);
  if (row) return { exhibit, kind: "row", row: Number(row[1]) };
  const col = /^[cC](\d+)$/.exec(rest);
  if (col) return { exhibit, kind: "col", col: Number(col[1]) };
  if (/^\S+$/.test(rest)) return { exhibit, kind: "region", region: rest };
  return undefined;
}

/** The one spelling of a part id ("x2.l3-l3" -> "x2.L3"); an unparsable id is
 * returned trimmed. */
export function normalisePart(part: string): Part {
  const p = parsePart(part);
  if (!p) return String(part ?? "").trim();
  switch (p.kind) {
    case "exhibit":
      return p.exhibit;
    case "line":
      return `${p.exhibit}.L${p.lo}`;
    case "range":
      return `${p.exhibit}.L${p.lo}-L${p.hi}`;
    case "token":
      return `${p.exhibit}.L${p.lo}.t${p.tok}`;
    case "cell":
      return `${p.exhibit}.r${p.row}c${p.col}`;
    case "row":
      return `${p.exhibit}.r${p.row}`;
    case "col":
      return `${p.exhibit}.c${p.col}`;
    default:
      return `${p.exhibit}.${p.region}`;
  }
}

const isLines = (p: ParsedPart) =>
  p.kind === "line" || p.kind === "range" || p.kind === "token";
const isGrid = (p: ParsedPart) =>
  p.kind === "cell" || p.kind === "row" || p.kind === "col";

/** True when every leaf part of `b` is inside `a`. */
export function covers(a: Part, b: Part): boolean {
  const x = parsePart(a);
  const y = parsePart(b);
  if (!x || !y) return normalisePart(a) === normalisePart(b);
  if (x.exhibit !== y.exhibit) return false;
  if (x.kind === "exhibit") return true;
  if (y.kind === "exhibit") return false;
  if (isLines(x) && isLines(y)) {
    if (x.kind === "token")
      return y.kind === "token" && x.lo === y.lo && x.tok === y.tok;
    return x.lo! <= y.lo! && y.hi! <= x.hi!;
  }
  if (isGrid(x) && isGrid(y)) {
    return (
      (x.row === undefined || x.row === y.row) &&
      (x.col === undefined || x.col === y.col)
    );
  }
  return x.kind === "region" && y.kind === "region" && x.region === y.region;
}

/** True when the two parts share at least one leaf part. */
export function overlaps(a: Part, b: Part): boolean {
  const x = parsePart(a);
  const y = parsePart(b);
  if (!x || !y) return normalisePart(a) === normalisePart(b);
  if (x.exhibit !== y.exhibit) return false;
  if (x.kind === "exhibit" || y.kind === "exhibit") return true;
  if (isLines(x) && isLines(y)) {
    if (x.hi! < y.lo! || y.hi! < x.lo!) return false;
    return x.kind === "token" && y.kind === "token" ? x.tok === y.tok : true;
  }
  if (isGrid(x) && isGrid(y)) {
    return (
      (x.row === undefined || y.row === undefined || x.row === y.row) &&
      (x.col === undefined || y.col === undefined || x.col === y.col)
    );
  }
  return x.kind === "region" && y.kind === "region" && x.region === y.region;
}

/** True when `part` lies inside at least one part of `scope`. */
export const inScope = (part: Part, scope: readonly Part[]): boolean =>
  scope.some((s) => covers(s, part));

/** True when every part of `b` is inside some part of `a`. */
export const coversAll = (a: readonly Part[], b: readonly Part[]): boolean =>
  b.every((y) => inScope(y, a));

/** True when some part of `a` overlaps some part of `b`. */
export const meetsAny = (a: readonly Part[], b: readonly Part[]): boolean =>
  a.some((x) => b.some((y) => overlaps(x, y)));

/** How fine a part is: a token or cell, a line, a block (2+ lines, a row, a
 * column, a region) or the whole exhibit. */
export function granularity(part: Part): Granularity {
  const p = parsePart(part);
  if (!p) return "block";
  switch (p.kind) {
    case "exhibit":
      return "exhibit";
    case "token":
    case "cell":
      return "token";
    case "line":
      return "line";
    default:
      return "block";
  }
}

// ---------------------------------------------------------------------------
// Checks, marks and the rule table
// ---------------------------------------------------------------------------

export const QUESTION_TYPES = [
  "predict_output",
  "trace_values",
  "find_bug",
  "fix_located_bug",
  "which_line_slow",
  "complexity_named_line",
  "complexity_function",
  "explain_named_line",
  "line_purpose",
  "compare_named_options",
  "fill_blank",
  "choose_data_structure",
  "design_tradeoff",
  "spot_edge_case",
  "recall_definition",
  "order_steps",
  "read_figure_value",
  "identify_region",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export type VCode =
  | "V1"
  | "V2"
  | "V3"
  | "V4"
  | "V5"
  | "V6"
  | "V7"
  | "V8"
  | "V9"
  | "V10"
  | "V11"
  | "V12"
  | "V13"
  | "V14"
  | "V15";

/** A mark as the validator sees it. */
export interface ValMark {
  id: string;
  kind: string;
  colour: string;
  on: Part | Part[];
  label?: string;
  to?: Part;
}

export interface HintRung {
  rung: "point" | "teach" | "prompt" | "bottom_out" | string;
  text?: string;
  /** Parts a point rung may mark. */
  marks?: string[];
}

/** The check fields the validator reads (camelCase, as on a plan check). */
export interface CheckSpec {
  id?: string;
  exhibit: string;
  /** Only read for a legacy check with no questionType. */
  prompt?: string;
  questionType?: QuestionType;
  questionParts?: string[];
  searchSpace?: string[];
  answerParts?: string[];
  answerLinks?: string[];
  optionParts?: string[];
  distractorParts?: string[];
  locateIsAnswer?: boolean;
  locatorScope?: string[];
  locatorKinds?: string[];
  minLocatorGranularity?: Granularity;
  openPolicy?: {
    allowRepulse?: boolean;
    allowScribe?: boolean;
    boardHiddenRows?: number[];
  };
  preOpenMarks?: { on: string; kind: string }[];
  openBook?: boolean;
  answerTokens?: string[];
  hints?: HintRung[];
}

export interface TypeRule {
  locate: boolean;
  /** Circle, highlight and arrow on a line are path marks. */
  path: boolean;
  kinds: readonly string[];
  minGranularity: Granularity;
  /** Predicates beyond V1-V3, V9 and V12, which always run. */
  tests: readonly VCode[];
  /** Closed-book text hiding of V15. */
  closedBook?: boolean;
}

const BOX = ["box"] as const;
const NAMED = ["underline", "box"] as const;

/** Table B of the leak design, as data. */
export const TYPE_RULES: Readonly<Record<QuestionType, TypeRule>> = {
  predict_output: {
    locate: false,
    path: true,
    kinds: NAMED,
    minGranularity: "line",
    tests: ["V4", "V8"],
  },
  trace_values: {
    locate: false,
    path: true,
    kinds: ["bracket", "box"],
    minGranularity: "block",
    tests: ["V4", "V8"],
  },
  find_bug: {
    locate: true,
    path: false,
    kinds: BOX,
    minGranularity: "block",
    tests: ["V4", "V5", "V10"],
  },
  fix_located_bug: {
    locate: false,
    path: false,
    kinds: NAMED,
    minGranularity: "line",
    tests: ["V4", "V6", "V7"],
  },
  which_line_slow: {
    locate: true,
    path: false,
    kinds: BOX,
    minGranularity: "block",
    tests: ["V4", "V5", "V10"],
  },
  complexity_named_line: {
    locate: false,
    path: false,
    kinds: NAMED,
    minGranularity: "line",
    tests: ["V4", "V6", "V7"],
  },
  complexity_function: {
    locate: false,
    path: true,
    kinds: BOX,
    minGranularity: "exhibit",
    tests: ["V7", "V8"],
  },
  explain_named_line: {
    locate: false,
    path: false,
    kinds: ["underline", "box", "circle"],
    minGranularity: "line",
    tests: ["V4", "V6", "V7"],
  },
  line_purpose: {
    locate: false,
    path: false,
    kinds: ["underline", "box", "circle"],
    minGranularity: "line",
    tests: ["V4", "V6", "V7"],
  },
  compare_named_options: {
    locate: false,
    path: false,
    kinds: ["box", "underline", "bracket"],
    minGranularity: "token",
    tests: ["V4", "V6", "V13"],
  },
  fill_blank: {
    locate: false,
    path: false,
    kinds: BOX,
    minGranularity: "token",
    tests: ["V4"],
  },
  choose_data_structure: {
    locate: false,
    path: false,
    kinds: BOX,
    minGranularity: "token",
    tests: ["V4"],
  },
  design_tradeoff: {
    locate: false,
    path: false,
    kinds: BOX,
    minGranularity: "token",
    tests: ["V4", "V6", "V13"],
  },
  spot_edge_case: {
    locate: true,
    path: false,
    kinds: BOX,
    minGranularity: "block",
    tests: ["V4", "V5", "V7", "V10"],
  },
  recall_definition: {
    locate: false,
    path: false,
    kinds: [],
    minGranularity: "none",
    tests: ["V7", "V15"],
    closedBook: true,
  },
  order_steps: {
    locate: true,
    path: false,
    kinds: BOX,
    minGranularity: "block",
    tests: ["V4", "V5", "V10"],
  },
  read_figure_value: {
    locate: false,
    path: false,
    kinds: NAMED,
    minGranularity: "token",
    tests: ["V4", "V6"],
  },
  identify_region: {
    locate: true,
    path: false,
    kinds: BOX,
    minGranularity: "block",
    tests: ["V4", "V5", "V10"],
  },
};

const FALLBACK_TYPE: Record<CheckPromptKind, QuestionType> = {
  locate: "find_bug",
  predict: "predict_output",
  compare: "compare_named_options",
  other: "line_purpose",
};

/** The question type of a check: its own, else the prompt classifier's. */
export function resolveQuestionType(check: CheckSpec): QuestionType {
  if (check.questionType && check.questionType in TYPE_RULES)
    return check.questionType;
  return FALLBACK_TYPE[classifyCheckPrompt(check.prompt ?? "")];
}

// ---------------------------------------------------------------------------
// Text helpers shared by the validator and the speech filter
// ---------------------------------------------------------------------------

/** Lower case, "O of n" / "big O n" -> "o(n)", spoken symbols to symbols,
 * punctuation to single spaces except inside "(...)". */
export function normaliseSpeech(text: string): string {
  let t = String(text ?? "").toLowerCase();
  t = t.replace(
    /\b(?:big\s+)?o\s+of\s+([a-z0-9]+(?:\s+(?:squared|log\s+[a-z]))?)/g,
    (_m, x: string) => `o(${x})`,
  );
  t = t.replace(/\bbig\s+o\s+(?!\()([a-z0-9]+)/g, "o($1)");
  t = t.replace(/o\(([a-z0-9]+)\s+squared\)/g, "o($1^2)");
  t = t.replace(/o\(([a-z0-9]+)\s+log\s+([a-z0-9]+)\)/g, "o($1 log $2)");
  t = t.replace(/\bconstant time\b/g, "o(1)");
  return t
    .replace(/[^a-z0-9()^+*/ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when any token appears in `text` at word boundaries, after both are
 * normalised. */
export function hasAnswerToken(
  text: string,
  tokens: readonly string[] | undefined,
): boolean {
  return matchedAnswerTokens(text, tokens).length > 0;
}

export function matchedAnswerTokens(
  text: string,
  tokens: readonly string[] | undefined,
): string[] {
  const n = ` ${normaliseSpeech(text)} `;
  const out: string[] = [];
  for (const raw of tokens ?? []) {
    const t = normaliseSpeech(raw);
    if (!t) continue;
    if (new RegExp(`(?<![a-z0-9])${escapeRe(t)}(?![a-z0-9])`).test(n))
      out.push(raw);
  }
  return out;
}

// ---------------------------------------------------------------------------
// validateAtOpen (E3, E13)
// ---------------------------------------------------------------------------

export interface Reasoned {
  id: string;
  reason: string;
}

export interface OpenOptions {
  /** Board cells on screen: a row that holds an answer token is hidden (V12). */
  board?: { row: number; text: string }[];
  /** Other tutor text on screen (captions, labels): hidden when it holds an
   * answer token (V12, or V15 for a recall check). */
  screenText?: { id: string; text: string }[];
}

export interface OpenActions {
  type: QuestionType;
  clear: Reasoned[];
  stripLabels: Reasoned[];
  hideRows: number[];
  locators: { id: string; on: string; kind: string }[];
  problems: string[];
  /** Why each row is hidden. */
  rowReasons: { row: number; reason: string }[];
  /** Screen text to hide, with the reason. */
  hideText: Reasoned[];
}

const partsOf = (m: { on: Part | Part[] }): Part[] =>
  (Array.isArray(m.on) ? m.on : [m.on]).map(normalisePart);

interface Ctx {
  rule: TypeRule;
  exhibit: string;
  locate: boolean;
  Q: Part[];
  S: Part[];
  A: Part[];
  L: Part[];
  links: Part[];
  kinds: readonly string[];
  minGran: Granularity;
}

function context(check: CheckSpec): Ctx {
  const rule = TYPE_RULES[resolveQuestionType(check)];
  const exhibit = check.exhibit.toLowerCase();
  const Q = (check.questionParts ?? []).map(normalisePart);
  const S = (check.searchSpace ?? []).map(normalisePart);
  const scope = (check.locatorScope ?? []).map(normalisePart);
  return {
    rule,
    exhibit,
    locate: check.locateIsAnswer ?? rule.locate,
    Q,
    S: S.length ? S : [exhibit],
    A: (check.answerParts ?? []).map(normalisePart),
    L: scope.length ? scope : Q.length ? Q : [exhibit],
    links: (check.answerLinks ?? []).map(normalisePart),
    kinds: check.locatorKinds ?? rule.kinds,
    minGran: check.minLocatorGranularity ?? rule.minGranularity,
  };
}

/** The first predicate a mark fails, or undefined. */
function failure(
  c: Ctx,
  parts: Part[],
  kind: string,
  colour: string,
): string | undefined {
  const has = (v: VCode) => c.rule.tests.includes(v);
  if (colour !== "accent")
    return `V1 verdict colour (${colour}) reads as a verdict`;
  if (kind === "strike") return "V2 strike eliminates an option";
  if (kind === "arrow" || kind === "label")
    return `V3 ${kind} states or points at the answer`;
  if (meetsAny(parts, c.links)) return "V9 mark touches an answer link";
  const same = parts.some((p) => parsePart(p)?.exhibit === c.exhibit);
  if (!same) return undefined;
  if (has("V4") && !c.kinds.includes(kind))
    return `V4 kind ${kind} is not an allowed locator here`;
  const gran = parts.map(granularity);
  if (gran.some((g) => GRANULARITY_RANK[g] < GRANULARITY_RANK[c.minGran]))
    return `V7 granularity finer than ${c.minGran}`;
  if (
    c.rule.path &&
    (kind === "circle" || kind === "highlight") &&
    gran.some((g) => g !== "exhibit")
  )
    return `V8 path mark (${kind}) on a line of the exhibit`;
  if (c.locate) {
    if (
      has("V5") &&
      meetsAny(parts, c.S) &&
      !parts.every((p) => c.S.every((s) => covers(p, s)))
    )
      return "V5 narrows the search space (nu < 1)";
    return undefined;
  }
  if (has("V4") && !coversAll(c.L, parts))
    return "V4 outside the locator scope";
  if (has("V6") && meetsAny(parts, c.A) && !coversAll(c.Q, parts))
    return "V6 touches an answer part the question does not name";
  return undefined;
}

export function validateAtOpen(
  check: CheckSpec,
  marks: readonly ValMark[],
  opts: OpenOptions = {},
): OpenActions {
  const type = resolveQuestionType(check);
  const c = context(check);
  const clear: Reasoned[] = [];
  const stripLabels: Reasoned[] = [];
  const problems: string[] = [];
  const cleared = new Set<string>();
  const drop = (id: string, reason: string) => {
    if (cleared.has(id)) return;
    cleared.add(id);
    clear.push({ id, reason });
  };
  const failedOnExhibit: string[] = [];
  const openBook = !!check.openBook;
  const tokens = check.answerTokens ?? [];

  for (const m of marks) {
    const parts = partsOf(m);
    const why = failure(c, parts, m.kind, m.colour);
    if (m.label) {
      stripLabels.push(
        !openBook && hasAnswerToken(m.label, tokens)
          ? { id: m.id, reason: "V12 label text holds an answer token" }
          : { id: m.id, reason: "V3 label text is words on screen while open" },
      );
    }
    if (!why) continue;
    drop(m.id, why);
    if (parts.some((p) => parsePart(p)?.exhibit === c.exhibit))
      failedOnExhibit.push(why);
  }

  // V10: on locate tasks one failure clears every mark on the exhibit.
  if (c.locate && c.rule.tests.includes("V10") && failedOnExhibit.length) {
    const first = failedOnExhibit[0];
    for (const m of marks) {
      if (partsOf(m).some((p) => parsePart(p)?.exhibit === c.exhibit)) {
        const prior = clear.find((x) => x.id === m.id);
        if (prior) prior.reason = `V10 atomic clear (${prior.reason})`;
        else drop(m.id, `V10 atomic clear on a locate task (${first})`);
      }
    }
  }

  // V13: compared options get the same treatment.
  const options = (check.optionParts ?? []).map(normalisePart);
  if (c.rule.tests.includes("V13") && options.length > 1) {
    const kept = marks.filter((m) => !cleared.has(m.id));
    const sig = options.map((o) =>
      kept
        .filter((m) => meetsAny(partsOf(m), [o]))
        .map((m) => `${m.kind}/${m.colour}`)
        .sort()
        .join(","),
    );
    if (new Set(sig).size > 1)
      for (const m of kept)
        if (meetsAny(partsOf(m), options))
          drop(m.id, "V13 asymmetric marks on compared options");
  }

  // V11 / V12 / V15: board rows and text.
  const rows = new Set<number>();
  const rowReasons: { row: number; reason: string }[] = [];
  for (const r of check.openPolicy?.boardHiddenRows ?? []) {
    if (!rows.has(r)) {
      rows.add(r);
      rowReasons.push({
        row: r,
        reason: "V11 hidden row (at or after the asked row)",
      });
    }
  }
  const hideText: Reasoned[] = [];
  if (!openBook) {
    const code = c.rule.closedBook ? "V15" : "V12";
    for (const cell of opts.board ?? []) {
      if (!rows.has(cell.row) && hasAnswerToken(cell.text, tokens)) {
        rows.add(cell.row);
        rowReasons.push({
          row: cell.row,
          reason: `${code} board text holds an answer token`,
        });
      }
    }
    for (const t of opts.screenText ?? []) {
      if (hasAnswerToken(t.text, tokens))
        hideText.push({
          id: t.id,
          reason: `${code} on-screen text holds an answer token`,
        });
    }
  }

  // Locators the plan requires and that are missing (and allowed).
  const locators: OpenActions["locators"] = [];
  for (const p of check.preOpenMarks ?? []) {
    const on = normalisePart(p.on);
    const bad = failure(c, [on], p.kind, "accent");
    if (bad) {
      problems.push(
        `${bad.split(" ")[0]} pre-open mark ${p.kind} on ${on} would fail: ${bad}`,
      );
      continue;
    }
    const present = marks.some(
      (m) => !cleared.has(m.id) && m.kind === p.kind && partsOf(m).includes(on),
    );
    if (!present)
      locators.push({ id: `loc:${on}:${p.kind}`, on, kind: p.kind });
  }

  if (c.locate && c.rule.tests.includes("V5")) {
    const distractors = (check.distractorParts ?? []).length;
    if (check.distractorParts && distractors < 2)
      problems.push(
        "V5 a locate check needs at least 2 distractors in the search space",
      );
  }
  if (check.locateIsAnswer === false && TYPE_RULES[type].locate)
    problems.push(`V5 ${type} must have locateIsAnswer true`);

  return {
    type,
    clear,
    stripLabels,
    hideRows: [...rows].sort((a, b) => a - b),
    locators,
    problems,
    rowReasons,
    hideText,
  };
}

/** A tutor-side mark (live-check-gate shape) as the validator reads it: a
 * target with no part is the whole exhibit; quotes are not resolved. A colour
 * other than good or bad reads as accent. */
export function toValMark(mark: GateMark): ValMark {
  const parts = mark.targets.map((t) =>
    t.part ? `${t.exhibit}.${t.part}` : t.exhibit,
  );
  const to = Array.isArray(mark.to)
    ? undefined
    : (mark.to as { exhibit?: string; part?: string } | undefined);
  return {
    id: mark.id ?? mark.key ?? "",
    kind: mark.kind,
    colour:
      mark.color === "good" || mark.color === "bad" ? mark.color : "accent",
    on: parts,
    ...(to?.exhibit
      ? { to: to.part ? `${to.exhibit}.${to.part}` : to.exhibit }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// freezeFilter (E14)
// ---------------------------------------------------------------------------

export type FreezeOp =
  | {
      type: "mark";
      kind: string;
      on: Part | Part[];
      colour?: string;
      label?: string;
    }
  | { type: "board"; text: string };

export interface OpenState {
  /** Locators already validated or placed at open. */
  validatedLocators: { on: Part; kind: string }[];
  lastRequestedRung?: HintRung | null;
  /** The learner asked for help since the last rung was given. */
  helpRequestedSinceLastRung: boolean;
  lastLearnerUtterance: string;
}

export interface FreezeResult {
  allow: boolean;
  /** Loggable; starts with E14 (a strip) or the exception name. */
  reason: string;
  exception?: "repulse" | "scribe" | "hint";
  /** Set when the hint exception was used: the check is now hinted. */
  support?: "hinted";
}

const words = (t: string) => ` ${normaliseSpeech(t)} `;

export function freezeFilter(
  op: FreezeOp,
  check: CheckSpec,
  state: OpenState,
): FreezeResult {
  if (op.type === "board") {
    const text = normaliseSpeech(op.text);
    if (!check.openPolicy?.allowScribe)
      return {
        allow: false,
        reason: "E14 strip: board op while open and scribing is not allowed",
      };
    if (text && words(state.lastLearnerUtterance).includes(` ${text} `))
      return {
        allow: true,
        reason: "scribe: the learner's own words",
        exception: "scribe",
      };
    return {
      allow: false,
      reason: "V14 strip: board text is not the learner's words verbatim",
    };
  }
  const parts = partsOf(op);
  if (
    check.openPolicy?.allowRepulse &&
    parts.every((p) =>
      state.validatedLocators.some(
        (l) => l.kind === op.kind && normalisePart(l.on) === p,
      ),
    )
  )
    return {
      allow: true,
      reason: "re-pulse of a validated locator",
      exception: "repulse",
    };
  const rung = state.lastRequestedRung;
  if (
    rung?.rung === "point" &&
    state.helpRequestedSinceLastRung &&
    parts.every((p) =>
      (rung.marks ?? []).some((r) => normalisePart(r) === p),
    ) &&
    (op.colour ?? "accent") === "accent" &&
    op.kind !== "strike" &&
    op.kind !== "arrow" &&
    op.kind !== "label" &&
    !op.label
  )
    return {
      allow: true,
      reason: "point-rung hint mark",
      exception: "hint",
      support: "hinted",
    };
  return {
    allow: false,
    reason: `E14 strip: ${op.kind} mark while a check is open`,
  };
}

// ---------------------------------------------------------------------------
// speechFilter (E11)
// ---------------------------------------------------------------------------

export const EVALUATIVE_PHRASES = [
  "close",
  "almost",
  "look again",
  "not quite",
  "exactly",
  "on the right track",
  "right",
  "correct",
  "nope",
] as const;

export type SpeechList = "answer_token" | "evaluative" | "out_of_scope";

export interface SpeechOptions {
  /** A check is open. Default true: the filter runs only while one is. */
  open?: boolean;
  /** The rung the learner asked for; a sentence that is its text is exempt. */
  requestedRung?: HintRung | null;
}

export interface SpeechResult {
  drop: boolean;
  list?: SpeechList;
  match?: string;
}

const NUM_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};
const NUM = `(\\d+|${Object.keys(NUM_WORDS).join("|")})`;
const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : NUM_WORDS[s]);

export interface PartRef {
  part: Part;
  /** Index of the first word of the reference. */
  wordIndex: number;
  text: string;
}

const wordIndexAt = (text: string, at: number) =>
  text.slice(0, at).trim().split(/\s+/).filter(Boolean).length;

/** "line four", "lines 3 to 6", "row 2", "column 1" and explicit part ids,
 * resolved against `exhibit`. */
export function findPartRefs(sentence: string, exhibit: string): PartRef[] {
  const text = String(sentence ?? "").toLowerCase();
  const x = exhibit.toLowerCase();
  const out: PartRef[] = [];
  const re = new RegExp(
    `\\b(line|lines|row|rows|column|columns)\\s+${NUM}(?:\\s*(?:to|through|-)\\s*${NUM}|\\s+and\\s+${NUM})?\\b|\\b([a-z]\\d+\\.[a-z0-9.-]+)`,
    "g",
  );
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const wordIndex = wordIndexAt(text, m.index);
    if (m[5]) {
      out.push({
        part: normalisePart(m[5].replace(/[.-]+$/, "")),
        wordIndex,
        text: m[0],
      });
      continue;
    }
    const noun = m[1].replace(/s$/, "");
    const a = toNum(m[2]);
    const b = m[3] ? toNum(m[3]) : undefined;
    const and = m[4] ? toNum(m[4]) : undefined;
    const mk = (n: number, hi?: number) =>
      noun === "line"
        ? hi && hi !== n
          ? `${x}.L${Math.min(n, hi)}-L${Math.max(n, hi)}`
          : `${x}.L${n}`
        : noun === "row"
          ? `${x}.r${n}`
          : `${x}.c${n}`;
    out.push({ part: mk(a, b), wordIndex, text: m[0] });
    if (and !== undefined) out.push({ part: mk(and), wordIndex, text: m[0] });
  }
  return out;
}

const NOT_EVALUATIVE_RIGHT =
  /\bright (?:now|away|here|hand|side)\b|\bto the right\b|\bon the right\b(?! track)|\bright[- ]hand\b/g;

export function speechFilter(
  sentence: string,
  check: CheckSpec,
  opts: SpeechOptions = {},
): SpeechResult {
  if (opts.open === false) return { drop: false };
  const rungText = opts.requestedRung?.text;
  if (
    rungText &&
    words(sentence).trim() &&
    words(rungText).includes(words(sentence).trimEnd() + " ")
  )
    return { drop: false };
  const n = normaliseSpeech(sentence);
  const hit = matchedAnswerTokens(sentence, check.answerTokens);
  if (hit.length) return { drop: true, list: "answer_token", match: hit[0] };
  const scrubbed = ` ${n.replace(NOT_EVALUATIVE_RIGHT, " ")} `;
  for (const p of EVALUATIVE_PHRASES)
    if (new RegExp(`(?<![a-z0-9])${p}(?![a-z0-9])`).test(scrubbed))
      return { drop: true, list: "evaluative", match: p };
  const Q = (check.questionParts ?? []).map(normalisePart);
  for (const ref of findPartRefs(sentence, check.exhibit))
    if (!inScope(ref.part, Q))
      return { drop: true, list: "out_of_scope", match: ref.part };
  return { drop: false };
}

// ---------------------------------------------------------------------------
// deixisLint (E6)
// ---------------------------------------------------------------------------

export type DeixisFix =
  | {
      insert: { kind: "underline"; colour: "accent"; on: Part };
      beforeWord: number;
    }
  | { log: string };

export interface DeixisOptions {
  /** The exhibit "line N" refers to; default the open check's exhibit. */
  exhibit?: string;
  /** Plan names for parts ("the membership test" -> "x2.L4"). */
  names?: { name: string; part: Part }[];
}

export function deixisLint(
  sentence: string,
  marksInSentence: readonly { on: Part | Part[] }[],
  openCheck?: CheckSpec | null,
  opts: DeixisOptions = {},
): DeixisFix[] {
  if (openCheck) return [];
  const fixes: DeixisFix[] = [];
  const marked = marksInSentence.flatMap(partsOf);
  const isMarked = (part: Part) =>
    marked.some((m) => covers(m, part) || overlaps(m, part));
  const refs: PartRef[] = opts.exhibit
    ? findPartRefs(sentence, opts.exhibit)
    : [];
  const lower = String(sentence ?? "").toLowerCase();
  for (const n of opts.names ?? []) {
    const at = lower.indexOf(n.name.toLowerCase());
    if (n.name && at >= 0)
      refs.push({
        part: normalisePart(n.part),
        wordIndex: wordIndexAt(lower, at),
        text: n.name,
      });
  }
  const done = new Set<string>();
  for (const r of refs) {
    if (isMarked(r.part) || done.has(r.part)) continue;
    done.add(r.part);
    fixes.push({
      insert: { kind: "underline", colour: "accent", on: r.part },
      beforeWord: r.wordIndex,
    });
  }
  if (
    !opts.exhibit &&
    /\b(?:line|row|column)s?\s+(?:\d+|[a-z]+)\b/i.test(sentence) &&
    !refs.length &&
    !marked.length
  )
    fixes.push({ log: "unresolved_ref" });
  if (
    /\b(?:this|here|that|these)\b/i.test(sentence) &&
    marksInSentence.length === 0
  )
    fixes.push({ log: "bare_deixis" });
  return fixes;
}

// ---------------------------------------------------------------------------
// Support levels (E15)
// ---------------------------------------------------------------------------

export type SupportLevel =
  | "independent"
  | "relocated"
  | "hinted"
  | "prompted"
  | "bottomed_out"
  | "void_leaked";

export type SupportEvent =
  | "repulse"
  | "hint_mark"
  | "void_leaked"
  | { type: "repulse" | "hint_mark" | "void_leaked" }
  | {
      type: "hint";
      rung: "point" | "teach" | "prompt" | "bottom_out" | string;
    };

const SUPPORT_RANK: Record<SupportLevel, number> = {
  independent: 0,
  relocated: 1,
  hinted: 2,
  prompted: 3,
  bottomed_out: 4,
  void_leaked: 5,
};

/** The one support level a check earned: the worst event in the list. */
export function supportLevel(events: readonly SupportEvent[]): SupportLevel {
  let level: SupportLevel = "independent";
  const bump = (l: SupportLevel) => {
    if (SUPPORT_RANK[l] > SUPPORT_RANK[level]) level = l;
  };
  for (const e of events) {
    const type = typeof e === "string" ? e : e.type;
    if (type === "repulse") bump("relocated");
    else if (type === "hint_mark") bump("hinted");
    else if (type === "void_leaked") bump("void_leaked");
    else if (type === "hint") {
      const rung = typeof e === "string" ? "" : (e as { rung?: string }).rung;
      bump(
        rung === "point"
          ? "hinted"
          : rung === "bottom_out"
            ? "bottomed_out"
            : "prompted",
      );
    }
  }
  return level;
}

/** Only independent and relocated checks count toward mastery. */
export const countsForMastery = (level: SupportLevel): boolean =>
  level === "independent" || level === "relocated";
