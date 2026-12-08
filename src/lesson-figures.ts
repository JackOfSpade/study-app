/**
 * Pure figure maths and node trees for lessons: code lines and step-through
 * frames. No DOM access, so node can test it. Every string the
 * model wrote leaves here as `text` on a node, never as an attribute; every
 * attribute value is a class name, a number or an id built from indices.
 */
import type { BlockOf } from "./lesson-types";

/**
 * One element the DOM layer will create. `text` becomes textContent, `html` is
 * accepted only on prose nodes and only as markdownToHtml output, and `on`
 * names an interaction the mount layer handles (never code).
 */
export interface LessonNode {
  tag: string;
  ns?: "svg";
  attrs?: Record<string, string>;
  text?: string;
  html?: string;
  children?: LessonNode[];
  on?: string;
}

type Rest = Omit<LessonNode, "tag" | "attrs" | "ns">;

/** An HTML node. */
export const n = (
  tag: string,
  attrs: Record<string, string> = {},
  rest: Rest = {},
): LessonNode => ({ tag, attrs, ...rest });

/** Plain text cut at its `code` spans: [text, code, text, ...]. */
export const codeRuns = (text: string) => text.split(/`([^`\n]+)`/);

/**
 * The content of a plain-text field (a prompt, an option, a caption, a table
 * cell). These fields are not markdown, but a model still writes `names` in
 * backticks there, so those become code nodes instead of showing the ticks.
 */
export const rich = (text: string): Rest => {
  const runs = codeRuns(text);
  if (runs.length === 1) return { text };
  return {
    children: runs.flatMap((run, i) =>
      run === "" ? [] : [n(i % 2 ? "code" : "span", {}, { text: run })],
    ),
  };
};

/** An SVG node. */
export const s = (
  tag: string,
  attrs: Record<string, string> = {},
  rest: Rest = {},
): LessonNode => ({ tag, ns: "svg", attrs, ...rest });

/** The lines of a piece of code; one trailing newline adds no empty line. */
function splitCodeLines(code: string): string[] {
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** One span.lesson-line per line, each with its own line-number span. */
function codeLineNodes(
  code: string,
  highlight: readonly number[] = [],
  current?: number,
): LessonNode[] {
  const marked = new Set(highlight);
  return splitCodeLines(code).map((line, index) => {
    const number = index + 1;
    const classes = ["lesson-line"];
    if (marked.has(number)) classes.push("is-highlight");
    if (number === current) classes.push("is-current");
    return n(
      "span",
      { class: classes.join(" ") },
      {
        children: [
          n(
            "span",
            { class: "lesson-line-no", "aria-hidden": "true" },
            { text: String(number) },
          ),
          n("span", { class: "lesson-line-text" }, { text: line }),
        ],
      },
    );
  });
}

/** The code panel shared by code blocks and step-through figures. */
export function codePanel(
  code: string,
  highlight: readonly number[] = [],
  current?: number,
): LessonNode {
  return n(
    "pre",
    { class: "lesson-pre", tabindex: "0" },
    {
      children: [
        n(
          "code",
          { class: "lesson-code" },
          { children: codeLineNodes(code, highlight, current) },
        ),
      ],
    },
  );
}

/** Wraps a label onto at most `maxLines` lines of about `maxChars` characters,
 * breaking at spaces where it can and ending the last line with an ellipsis
 * when text is left over. */
export function wrapLabel(
  text: string,
  maxChars: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (line) lines.push(line);
    line = "";
  };
  for (let word of words) {
    while (word.length > maxChars) {
      flush();
      lines.push(word.slice(0, maxChars));
      word = word.slice(maxChars);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= maxChars) line += ` ${word}`;
    else {
      flush();
      line = word;
    }
  }
  flush();
  if (lines.length <= maxLines) return lines.length ? lines : [""];
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1];
  kept[maxLines - 1] =
    (last.length >= maxChars ? last.slice(0, maxChars - 1) : last) + "…";
  return kept;
}

// ---------------------------------------------------------------------------
// Step-through figures
// ---------------------------------------------------------------------------

interface PreparedFrame {
  caption: string;
  /** 1-based line of the code, when it is in range. */
  line?: number;
  vars: { name: string; value: string }[];
  cells: string[];
  /** Pointer names under each cell, by cell index. */
  pointers: string[][];
  marked: boolean[];
}

export interface PreparedSteps {
  code?: string;
  codeLines: number;
  frames: PreparedFrame[];
  /** How many cell and variable slots the figure needs for any frame. */
  maxCells: number;
  maxVars: number;
}

/** Every frame's data, cleaned and ready before the figure is shown, so
 * stepping only has to copy it onto existing nodes. */
export function prepareSteps(block: BlockOf<"steps">): PreparedSteps {
  const codeLines = block.code ? splitCodeLines(block.code).length : 0;
  const frames = block.frames.map((frame): PreparedFrame => {
    const cells = frame.cells ?? [];
    const pointers: string[][] = cells.map(() => []);
    for (const p of frame.pointers ?? [])
      if (Number.isInteger(p.index) && p.index >= 0 && p.index < cells.length)
        pointers[p.index].push(p.name);
    const marked = cells.map(() => false);
    for (const index of frame.marked ?? [])
      if (Number.isInteger(index) && index >= 0 && index < cells.length)
        marked[index] = true;
    const line =
      typeof frame.line === "number" &&
      Number.isInteger(frame.line) &&
      frame.line >= 1 &&
      frame.line <= codeLines
        ? frame.line
        : undefined;
    return {
      caption: frame.caption,
      line,
      vars: (frame.vars ?? []).map((v) => ({ name: v.name, value: v.value })),
      cells: [...cells],
      pointers,
      marked,
    };
  });
  return {
    code: block.code || undefined,
    codeLines,
    frames,
    maxCells: Math.max(0, ...frames.map((f) => f.cells.length)),
    maxVars: Math.max(0, ...frames.map((f) => f.vars.length)),
  };
}

/** The text a frame's pointers show under a cell. */
export const pointerText = (names: readonly string[]) =>
  names.length ? `↑ ${names.join(", ")}` : "";

/** "Step 2 of 5". */
export const stepCount = (index: number, total: number) =>
  `Step ${index + 1} of ${total}`;

const button = (
  label: string,
  on: string,
  extra: Record<string, string> = {},
) =>
  n(
    "button",
    { type: "button", class: "lesson-button", ...extra },
    { text: label, on },
  );

/** The figure for a step-through block, showing its first frame. `where` is
 * `{ section, block }` as numbers: they are the only way the figure is found
 * again. Returns undefined when the block has no frames. */
export function stepsFigure(
  block: BlockOf<"steps">,
  where: { section: number; block: number },
  uid: string,
): LessonNode | undefined {
  const steps = prepareSteps(block);
  const first = steps.frames[0];
  if (!first) return undefined;
  const total = steps.frames.length;
  const labelId = `${uid}-label`;
  const kids: LessonNode[] = [
    n("span", { class: "lesson-sr", id: labelId }, { text: block.alt }),
  ];
  if (steps.code)
    kids.push(
      n(
        "div",
        { class: "lesson-steps-code" },
        { children: [codePanel(steps.code, [], first.line)] },
      ),
    );
  if (steps.maxCells > 0) {
    const slots = Array.from({ length: steps.maxCells }, (_, i) => {
      const used = i < first.cells.length;
      return n(
        "div",
        {
          class: `lesson-cell${used && first.marked[i] ? " is-marked" : ""}`,
          ...(used ? {} : { hidden: "" }),
        },
        {
          children: [
            n(
              "span",
              { class: "lesson-cell-index", "aria-hidden": "true" },
              { text: String(i) },
            ),
            n(
              "span",
              { class: "lesson-cell-value" },
              { text: used ? first.cells[i] : "" },
            ),
            n(
              "span",
              {
                class: "lesson-sr",
                ...(used && first.marked[i] ? {} : { hidden: "" }),
              },
              { text: "marked" },
            ),
            n(
              "span",
              {
                class: "lesson-cell-pointers",
                ...(used && first.pointers[i].length ? {} : { hidden: "" }),
              },
              { text: used ? pointerText(first.pointers[i]) : "" },
            ),
          ],
        },
      );
    });
    kids.push(n("div", { class: "lesson-cells" }, { children: slots }));
  }
  if (steps.maxVars > 0) {
    const slots = Array.from({ length: steps.maxVars }, (_, i) => {
      const v = first.vars[i];
      return n(
        "li",
        { class: "lesson-var", ...(v ? {} : { hidden: "" }) },
        {
          children: [
            n("span", { class: "lesson-var-name" }, { text: v ? v.name : "" }),
            n("span", { class: "lesson-var-eq" }, { text: "=" }),
            n(
              "span",
              { class: "lesson-var-value" },
              { text: v ? v.value : "" },
            ),
          ],
        },
      );
    });
    kids.push(n("ul", { class: "lesson-vars" }, { children: slots }));
  }
  kids.push(
    n(
      "p",
      { class: "lesson-steps-caption", "aria-live": "polite" },
      rich(first.caption),
    ),
    n(
      "div",
      { class: "lesson-steps-controls" },
      {
        children: [
          button("Previous", "step-prev", { "aria-disabled": "true" }),
          button(
            "Next",
            "step-next",
            total > 1 ? {} : { "aria-disabled": "true" },
          ),
          button("Restart", "step-reset"),
          n(
            "span",
            { class: "lesson-steps-count" },
            { text: stepCount(0, total) },
          ),
        ],
      },
    ),
  );
  const figureKids: LessonNode[] = [
    n("div", { class: "lesson-figure-body" }, { children: kids }),
  ];
  if (block.caption) figureKids.push(n("figcaption", {}, rich(block.caption)));
  return n(
    "figure",
    {
      class: "lesson-figure lesson-steps",
      role: "group",
      tabindex: "0",
      "aria-labelledby": labelId,
      "data-section": String(where.section),
      "data-block": String(where.block),
    },
    { children: figureKids },
  );
}
