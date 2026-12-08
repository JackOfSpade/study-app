#!/usr/bin/env node
/** Size, pacing and figure metrics for generated classroom decks, so the
 * class policy is measured instead of judged by eye. Pure and offline: it reads
 * saved replies (the raw `.txt` replies a ladder keeps with STUDY_LADDER_RAW_DIR,
 * `results.jsonl` ladder files, or a deck as a `.json` file) and never calls the
 * gateway. Shaped like question-metrics.mjs; the flags follow the
 * per-deck bucket idea of Interview Helper's persona-e2e probe: a violation
 * is counted per rule with a few examples, so a problem shows as a rate before
 * a judge is paid for. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isNumber, percentile } from "../lib/measure.mjs";

/** The narration speed the app assumes (docs/CLASSROOM.md): about 390 ms a word. */
export const MS_PER_WORD = 390;
/** The policy asks about 1 spoken word per 2 characters of new code. */
export const WORDS_PER_CHAR_ASKED = 0.5;
export const LABEL_CHARS = 80;
export const FIGURE_KINDS = ["board", "svg", "table", "steps", "code"];
/** Thresholds a flag uses. A deck over them is an outlier, not invalid. */
export const LIMITS = Object.freeze({
  /** Words per slide script, outside which a slide is thin or long. */
  scriptWords: [8, 260],
  /** Spoken words per new code character, outside which the typing outruns
   * the voice or the voice waits for the typing. */
  speechPerChar: [0.25, 1.2],
  /** Only a step of at least this many new characters is judged. */
  minStepChars: 12,
  slides: [3, 14],
  checks: [2, 5],
});

const MARK = /\[\[\s?show\s+(\d{1,6})\s?\]\]/g;
const words = (text) =>
  String(text ?? "")
    .split(/\s+/)
    .filter(Boolean).length;
const round = (value, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** The script's spoken stretches: the words before the first mark (`show`
 * undefined) and the words after each `[[show N]]` mark up to the next. */
export function scriptParts(script) {
  const text = String(script ?? "");
  const parts = [];
  let last = 0;
  let show;
  for (const match of text.matchAll(MARK)) {
    parts.push({ show, words: words(text.slice(last, match.index)) });
    show = Number(match[1]);
    last = match.index + match[0].length;
  }
  parts.push({ show, words: words(text.slice(last)) });
  return parts;
}

/** Characters of `code` on lines the previous block did not have: what typing
 * a build adds. A first block (no previous code) is typed whole. */
export function newCodeChars(code, previous) {
  const lines = String(code ?? "").split("\n");
  if (typeof previous !== "string") return lines.join("\n").trim().length;
  const had = new Map();
  for (const line of previous.split("\n"))
    had.set(line, (had.get(line) ?? 0) + 1);
  let chars = 0;
  for (const line of lines) {
    const left = had.get(line) ?? 0;
    if (left > 0 && line.trim() !== "") had.set(line, left - 1);
    else chars += line.trim().length + 1;
  }
  return Math.max(0, chars - 1);
}

/** One entry per code block of a slide: the new characters it types and the
 * words spoken after its mark until the next mark. A block with no mark has
 * `words: null`. */
export function codeSteps(slide) {
  const blocks = Array.isArray(slide?.blocks) ? slide.blocks : [];
  const spoken = new Map();
  for (const part of scriptParts(slide?.script))
    if (part.show !== undefined)
      spoken.set(part.show, (spoken.get(part.show) ?? 0) + part.words);
  const steps = [];
  let previous;
  blocks.forEach((block, index) => {
    if (block?.kind !== "code" || typeof block.code !== "string") return;
    const chars = newCodeChars(
      block.code,
      block.builds === true ? previous : undefined,
    );
    previous = block.code;
    const said = spoken.has(index) ? spoken.get(index) : null;
    steps.push({
      block: index,
      chars,
      words: said,
      wordsPerChar: said !== null && chars > 0 ? round(said / chars) : null,
    });
  });
  return steps;
}

/** Plain numbers and flags describing one class (a deck object). */
export function deckMetrics(deck) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  const figures = Object.fromEntries(FIGURE_KINDS.map((kind) => [kind, 0]));
  const scriptWords = [];
  const steps = [];
  const labelChars = [];
  const markless = [];
  let figureSlides = 0;
  let checks = 0;
  const methods = new Set(Array.isArray(deck?.methods) ? deck.methods : []);
  for (const slide of slides) {
    const blocks = Array.isArray(slide?.blocks) ? slide.blocks : [];
    scriptWords.push(
      scriptParts(slide?.script).reduce((sum, part) => sum + part.words, 0),
    );
    let figure = false;
    for (const block of blocks) {
      if (FIGURE_KINDS.includes(block?.kind)) {
        figures[block.kind] += 1;
        if (block.kind !== "code") figure = true;
      } else if (
        (block?.kind === "prose" || block?.kind === "callout") &&
        typeof block.text === "string"
      )
        labelChars.push(block.text.length);
    }
    if (figure) figureSlides += 1;
    for (const step of codeSteps(slide)) {
      steps.push({ slide: slide?.id, ...step });
      if (step.words === null) markless.push(`${slide?.id}#${step.block}`);
    }
    if (slide?.check) checks += 1;
    if (typeof slide?.method === "string") methods.add(slide.method);
  }
  const totalWords = scriptWords.reduce((sum, count) => sum + count, 0);
  return {
    title: typeof deck?.title === "string" ? deck.title : "",
    slides: slides.length,
    totalWords,
    estimatedMinutes: round((totalWords * MS_PER_WORD) / 60000, 1),
    declaredMinutes: isNumber(deck?.minutes) ? deck.minutes : null,
    scriptWords,
    scriptWordsMax: scriptWords.length ? Math.max(...scriptWords) : 0,
    figures,
    figureSlides,
    figureSlideShare: slides.length ? round(figureSlides / slides.length) : 0,
    codeSteps: steps,
    marklessCodeBlocks: markless,
    labelChars,
    labelCharsMax: labelChars.length ? Math.max(...labelChars) : 0,
    checks,
    checksPerSlide: slides.length ? round(checks / slides.length) : 0,
    methods: [...methods],
    reteach: Array.isArray(deck?.reteach) ? deck.reteach : [],
  };
}

/** The rules a deck breaks, each with a short example, for one deck's metrics. */
export function flags(metrics) {
  const out = [];
  const add = (rule, example) => out.push({ rule, example });
  if (metrics.slides < LIMITS.slides[0] || metrics.slides > LIMITS.slides[1])
    add("slide-count", `${metrics.slides} slides`);
  if (metrics.checks < LIMITS.checks[0] || metrics.checks > LIMITS.checks[1])
    add("check-count", `${metrics.checks} checks`);
  metrics.scriptWords.forEach((count, index) => {
    // The title-only opening slide is spoken at length by design; judge the rest.
    if (count < LIMITS.scriptWords[0] || count > LIMITS.scriptWords[1])
      add("script-length", `slide ${index + 1}: ${count} words`);
  });
  metrics.labelChars.forEach((count) => {
    if (count > LABEL_CHARS)
      add("label-too-long", `${count} characters (cap ${LABEL_CHARS})`);
  });
  for (const id of metrics.marklessCodeBlocks)
    add("code-without-mark", `code block ${id} is never shown by a mark`);
  for (const step of metrics.codeSteps) {
    if (step.chars < LIMITS.minStepChars || step.wordsPerChar === null)
      continue;
    if (step.wordsPerChar < LIMITS.speechPerChar[0])
      add(
        "code-outruns-voice",
        `${step.slide}#${step.block}: ${step.words} words over ${step.chars} new characters (${step.wordsPerChar} a character, asked ${WORDS_PER_CHAR_ASKED})`,
      );
    else if (step.wordsPerChar > LIMITS.speechPerChar[1])
      add(
        "voice-outruns-code",
        `${step.slide}#${step.block}: ${step.words} words over ${step.chars} new characters (${step.wordsPerChar} a character)`,
      );
  }
  if (
    isNumber(metrics.declaredMinutes) &&
    metrics.estimatedMinutes > metrics.declaredMinutes * 1.5 + 2
  )
    add(
      "longer-than-declared",
      `about ${metrics.estimatedMinutes} min spoken, declared ${metrics.declaredMinutes}`,
    );
  return out;
}

const METRICS = [
  "slides",
  "totalWords",
  "estimatedMinutes",
  "scriptWordsMax",
  "figureSlideShare",
  "labelCharsMax",
  "checks",
  "checksPerSlide",
];

/** Per-metric median, p90 and max over deck metrics, the figure counts, the
 * words-per-character spread of every code step and a count of each flag rule
 * with up to five examples. */
export function summarize(rows) {
  const out = { count: rows.length };
  for (const key of METRICS) {
    const values = rows.map((row) => row[key]).filter(isNumber);
    out[key] = {
      median: percentile(values, 50),
      p90: percentile(values, 90),
      max: values.length ? Math.max(...values) : null,
    };
  }
  out.figures = Object.fromEntries(
    FIGURE_KINDS.map((kind) => [
      kind,
      rows.reduce((sum, row) => sum + row.figures[kind], 0),
    ]),
  );
  const ratios = rows
    .flatMap((row) => row.codeSteps)
    .filter((step) => step.chars >= LIMITS.minStepChars)
    .map((step) => step.wordsPerChar)
    .filter(isNumber);
  out.wordsPerChar = {
    steps: ratios.length,
    median: percentile(ratios, 50),
    p10: percentile(ratios, 10),
    p90: percentile(ratios, 90),
  };
  const methods = {};
  for (const row of rows)
    for (const method of row.methods)
      methods[method] = (methods[method] ?? 0) + 1;
  out.methods = methods;
  const buckets = {};
  rows.forEach((row, index) => {
    for (const { rule, example } of flags(row)) {
      const bucket = (buckets[rule] ??= { decks: new Set(), examples: [] });
      bucket.decks.add(index);
      if (bucket.examples.length < 5)
        bucket.examples.push(`${row.title || `deck ${index + 1}`}: ${example}`);
    }
  });
  out.flags = Object.fromEntries(
    Object.entries(buckets).map(([rule, bucket]) => [
      rule,
      { decks: bucket.decks.size, examples: bucket.examples },
    ]),
  );
  return out;
}

const looksLikeDeck = (value) =>
  value && typeof value === "object" && Array.isArray(value.slides);

/** The deck in one parsed value: the deck itself, `{deck}` (a raw reply), or
 * the last answer of a ladder row whose operation is classroom. Null otherwise. */
export function deckOf(value) {
  if (!value || typeof value !== "object") return null;
  if (looksLikeDeck(value)) return value;
  if (looksLikeDeck(value.deck)) return value.deck;
  if (value.operation !== undefined && value.operation !== "classroom")
    return null;
  const answer = Array.isArray(value.answers)
    ? value.answers.at(-1)
    : undefined;
  if (looksLikeDeck(answer?.deck)) return answer.deck;
  if (looksLikeDeck(answer)) return answer;
  return null;
}

function parseLoose(text) {
  try {
    return JSON.parse(text);
  } catch {
    // A reply wrapped in a code fence or a sentence: take the outer braces.
    const open = text.indexOf("{");
    const close = text.lastIndexOf("}");
    if (open === -1 || close <= open) return undefined;
    try {
      return JSON.parse(text.slice(open, close + 1));
    } catch {
      return undefined;
    }
  }
}

/** Metrics for every deck in a file's text: one deck per line of a `.jsonl`
 * file, otherwise the whole text as one reply. */
export function rowsFromText(text, name = "") {
  const parsed = name.endsWith(".jsonl")
    ? text.split("\n").flatMap((line) => {
        const value = line.trim() ? parseLoose(line) : undefined;
        return value === undefined ? [] : [value];
      })
    : [parseLoose(text)];
  return parsed.flatMap((value) => {
    const deck = deckOf(value);
    return deck ? [deckMetrics(deck)] : [];
  });
}

const fmt = (value) =>
  value === null
    ? "-"
    : Number.isInteger(value)
      ? String(value)
      : value.toFixed(2);

/** A small aligned table, the figure counts, the speech pace and the flags. */
export function formatSummary(summary) {
  const head = ["metric", "median", "p90", "max"];
  const lines = METRICS.map((key) => [
    key,
    ...["median", "p90", "max"].map((stat) => fmt(summary[key][stat])),
  ]);
  const widths = head.map((_, i) =>
    Math.max(head[i].length, ...lines.map((line) => line[i].length)),
  );
  const row = (cells) =>
    cells
      .map((cell, i) => cell.padStart(i ? widths[i] : 0).padEnd(widths[i]))
      .join("  ");
  const out = [row(head), ...lines.map(row)];
  out.push(
    `figures: ${FIGURE_KINDS.map((kind) => `${kind} ${summary.figures[kind]}`).join(", ")}`,
  );
  const pace = summary.wordsPerChar;
  out.push(
    `words per new code character (asked ${WORDS_PER_CHAR_ASKED}): median ${fmt(pace.median)}, p10 ${fmt(pace.p10)}, p90 ${fmt(pace.p90)} over ${pace.steps} steps`,
  );
  out.push(
    `methods: ${
      Object.entries(summary.methods)
        .map(([method, count]) => `${method} ${count}`)
        .join(", ") || "-"
    }`,
  );
  const rules = Object.entries(summary.flags);
  out.push(rules.length ? "flags:" : "flags: none");
  for (const [rule, bucket] of rules) {
    out.push(`  ${rule}: ${bucket.decks} of ${summary.count} deck(s)`);
    for (const example of bucket.examples) out.push(`    ${example}`);
  }
  return out.join("\n");
}

/** The files named, with each directory expanded to the .txt, .json and .jsonl
 * files inside it (one level, sorted). */
export function expandPaths(paths) {
  return paths.flatMap((path) =>
    statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((file) => /\.(txt|json|jsonl)$/.test(file))
          .sort()
          .map((file) => join(path, file))
      : [path],
  );
}

function main(paths) {
  if (!paths.length) {
    console.error(
      "Usage: node scripts/ai-capture/deck-metrics.mjs <file or directory> [more]\n" +
        "  files: raw replies (.txt), a deck (.json) or ladder results (.jsonl); a directory such as .local/ai-raw/classroom-r9 is read file by file.",
    );
    process.exitCode = 1;
    return;
  }
  const rows = [];
  for (const file of expandPaths(paths)) {
    const found = rowsFromText(readFileSync(file, "utf8"), file);
    rows.push(...found);
    console.log(`${basename(file)}: ${found.length} deck(s)`);
  }
  console.log(`\n${rows.length} deck(s) in all`);
  if (rows.length) console.log(formatSummary(summarize(rows)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
