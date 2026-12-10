/**
 * The trusted lesson renderer, and the security boundary for model text.
 *
 * A lesson is data. `lessonTree` turns a validated LessonDoc into a plain tree
 * of nodes (pure, testable in node), `assertSafeTree` refuses any tag,
 * attribute or markup outside a fixed allowlist, and `mountLesson` draws the
 * tree with createElement and textContent. Model text reaches the page only as
 * textContent, or as the output of markdownToHtml (which escapes first and
 * allows no links, images or raw HTML) on a prose node. Attribute values are
 * class names, numbers and ids the app builds itself.
 *
 * Nothing here touches the learner's saved record: answers go out through the
 * caller's `onResponse` and nowhere else.
 */
import type { PhotoBlock } from "../scripts/lib/classroom-schema.mjs";
import { applyChange, expandBoxes } from "../scripts/lib/board-schema.mjs";
import type { BoardChange } from "../scripts/lib/board-schema.mjs";
import { LESSON_ID, lessonBlockKey } from "../scripts/lib/lesson-schema.mjs";
import { parseSvg, svgText } from "../scripts/lib/svg-safe.mjs";
import type { SvgNode } from "../scripts/lib/svg-safe.mjs";
import { boardSvg, boardTextVersion } from "./board-figure";
import type { BoardSvgOptions } from "./board-figure";
import { setNodeText } from "./dom";
import {
  codeRuns,
  rich,
  codePanel,
  n,
  s,
  pointerText,
  prepareSteps,
  stepCount,
  stepsFigure,
  type LessonNode,
  type PreparedSteps,
} from "./lesson-figures";
import type { BlockOf, LessonBlock, LessonDoc } from "./lesson-types";
import { markdownToHtml } from "./markdown";

export type { LessonNode } from "./lesson-figures";

const LESSON_NOTICE =
  "Written by AI and may contain errors. Reading it gives no credit: this gap stays open until a question shows you have it.";

// ---------------------------------------------------------------------------
// Allowlists and the safety check
// ---------------------------------------------------------------------------

export const HTML_TAGS: ReadonlySet<string> = new Set(
  "div section article header p h2 h3 ul ol li pre code span button details summary table thead tbody tr th td textarea label figure figcaption nav img".split(
    " ",
  ),
);
export const SVG_TAGS: ReadonlySet<string> = new Set(
  "svg g rect line path text title desc defs marker circle ellipse polygon polyline tspan linearGradient stop".split(
    " ",
  ),
);
const COMMON_ATTRS = new Set(["class", "id", "role", "tabindex", "hidden"]);
const HTML_ATTRS = new Set([
  "type",
  "disabled",
  "rows",
  "for",
  "name",
  "value",
  "scope",
  "src",
  "alt",
  "decoding",
]);
export const SVG_ATTRS: ReadonlySet<string> = new Set(
  "x y x1 y1 x2 y2 width height d viewBox points transform marker-end marker-start rx ry cx cy r text-anchor dominant-baseline markerWidth markerHeight refX refY orient markerUnits fill stroke stroke-width stroke-dasharray opacity font-size font-weight stroke-linecap stroke-linejoin fill-opacity stroke-opacity font-family marker-mid offset stop-color stop-opacity gradientUnits preserveAspectRatio dx dy rotate font-style fill-rule clip-rule stroke-miterlimit stroke-dashoffset letter-spacing text-decoration gradientTransform".split(
    " ",
  ),
);
export const ON_NAMES: ReadonlySet<string> = new Set([
  "section-go",
  "step-prev",
  "step-next",
  "step-reset",
  "predict-choose",
  "predict-reveal",
  "recall-reveal",
  "recall-input",
]);
const ROLES = new Set(["img", "note", "group", "status", "region"]);
/** Only prose nodes may carry `html`. */
export const PROSE_CLASSES: readonly string[] = [
  "lesson-prose",
  "lesson-callout-body",
  "lesson-explanation",
];
/** Letters, digits, space, and the punctuation of ids, numbers, paths and url(#id). */
const VALUE_CHARS = /^[\w\s.,:#()/%-]*$/;
/** An image source is an object URL the app made for a stored picture. */
const PICTURE_URL = /^blob:https?:\/\/[\w.:-]+\/[\w-]+$/;
const ID_LIKE = /^[A-Za-z][\w-]*$/;
const PROSE_TAGS = new Set("p br strong em code pre ul ol li h4".split(" "));

/** Throws unless `html` is what markdownToHtml produces: a few formatting tags
 * with no attributes (an ordered list may carry a numeric start). */
function assertProseHtml(html: string) {
  let tags = 0;
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)) {
    const tag = match[2].toLowerCase();
    const attrs = match[3].trim();
    const okAttrs =
      attrs === "" ||
      (tag === "ol" && !match[1] && /^start="\d{1,6}"$/.test(attrs));
    if (!PROSE_TAGS.has(tag) || !okAttrs)
      throw new Error(
        `Lesson prose holds markup that is not allowed: <${tag}>`,
      );
    tags++;
  }
  // Every "<" the renderer escapes is "&lt;" and each checked tag holds exactly
  // one, so any other "<" is a defect.
  if (html.split("<").length - 1 !== tags)
    throw new Error("Lesson prose holds a stray <.");
}

function assertAttr(
  tag: string,
  ns: string | undefined,
  name: string,
  value: unknown,
) {
  const svg = ns === "svg";
  const allowed =
    COMMON_ATTRS.has(name) ||
    /^aria-[a-z]+$/.test(name) ||
    /^data-[a-z][a-z0-9-]*$/.test(name) ||
    (svg ? SVG_ATTRS.has(name) : HTML_ATTRS.has(name));
  if (!allowed || /^on/i.test(name))
    throw new Error(`Lesson attribute not allowed: ${name}`);
  if (
    (name === "src" || name === "alt" || name === "decoding") &&
    (svg || tag !== "img")
  )
    throw new Error(`Lesson attribute ${name} is only for images`);
  if (typeof value !== "string")
    throw new Error(`Lesson attribute ${name} is not text`);
  if (/javascript:/i.test(value) || value.includes("<"))
    throw new Error(`Lesson attribute ${name} holds a script or markup`);
  // An image's alt is the block's own plain text: any characters but markup.
  if (tag === "img" && name === "alt") {
    if (value.length > 240) throw new Error("Lesson image alt is too long");
  } else if (!VALUE_CHARS.test(value))
    throw new Error(
      `Lesson attribute ${name} holds characters that are not allowed`,
    );
  if (name === "src" && !PICTURE_URL.test(value))
    throw new Error("Lesson image source must be a picture the app made");
  if (name === "decoding" && value !== "async")
    throw new Error("Lesson image decoding not allowed");
  if (name === "value" && tag !== "button")
    throw new Error("Lesson attribute value is only for buttons");
  if (name === "role" && !ROLES.has(value))
    throw new Error(`Lesson role not allowed: ${value}`);
  if (name === "type" && value !== "button")
    throw new Error("Lesson button type must be button");
  if ((name === "hidden" || name === "disabled") && value !== "")
    throw new Error(`Lesson attribute ${name} must be empty`);
  if (name === "tabindex" && !/^-?\d$/.test(value))
    throw new Error("Lesson tabindex is not a number");
  if (name === "rows" && !/^\d{1,2}$/.test(value))
    throw new Error("Lesson rows is not a number");
  if (name === "scope" && value !== "col" && value !== "row")
    throw new Error("Lesson scope not allowed");
  if (
    (name === "id" || name === "for" || name === "name") &&
    !ID_LIKE.test(value)
  )
    throw new Error(`Lesson attribute ${name} is not an id`);
}

/** Walks a tree and throws if any tag, attribute, interaction name or html
 * field is off the allowlist. */
export function assertSafeTree(node: LessonNode): void {
  const svg = node.ns === "svg";
  if (node.ns !== undefined && node.ns !== "svg")
    throw new Error("Lesson namespace not allowed");
  if (!(svg ? SVG_TAGS : HTML_TAGS).has(node.tag))
    throw new Error(`Lesson tag not allowed: ${node.tag}`);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    assertAttr(node.tag, node.ns, name, value);
  if (node.on !== undefined && !ON_NAMES.has(node.on))
    throw new Error(`Lesson interaction not allowed: ${node.on}`);
  if (node.html !== undefined) {
    const classes = (node.attrs?.class ?? "").split(/\s+/);
    if (svg || !PROSE_CLASSES.some((c) => classes.includes(c)))
      throw new Error("Lesson html is only for prose nodes");
    assertProseHtml(node.html);
  }
  for (const child of node.children ?? []) assertSafeTree(child);
}

// ---------------------------------------------------------------------------
// The pure tree
// ---------------------------------------------------------------------------

const MIN_RECALL = 20;
const LANGUAGES = new Set([
  "python",
  "typescript",
  "javascript",
  "sql",
  "bash",
  "text",
]);
const CALLOUTS: Record<string, { label: string; cls: string }> = {
  "key-idea": { label: "Key idea", cls: "is-key-idea" },
  misconception: { label: "Common mistake", cls: "is-misconception" },
  "watch-out": { label: "Watch out", cls: "is-watch-out" },
};

/** Recall's comparison unlocks once the learner has written enough to compare. */
const recallReady = (text: string) => text.trim().length >= MIN_RECALL;

/** What a predict block shows once an option is chosen. Words are neutral. */
export function predictOutcome(
  block: BlockOf<"predict">,
  chosenId: string | undefined,
) {
  const index =
    chosenId === undefined
      ? -1
      : block.options.findIndex((o) => o.id === chosenId);
  if (index < 0) return undefined;
  const matches = block.options[index].id === block.correctId;
  const answer = block.options.find((o) => o.id === block.correctId);
  return {
    index,
    matches,
    text: matches
      ? "That matches the lesson's answer."
      : `The lesson's answer is: ${answer ? answer.text : "shown in the explanation"}.`,
  };
}

/** A board figure in the lesson figure wrapper. The change is applied to an
 * empty board; alt and caption reach the tree as text only. */
function boardFigure(
  alt: string,
  caption: string | undefined,
  change: BoardChange,
  uid: string,
  ink?: BoardSvgOptions["ink"],
): LessonNode {
  const elements = applyChange([], change, "tutor");
  return n(
    "figure",
    { class: "lesson-figure lesson-board" },
    {
      children: [
        n(
          "div",
          { class: "lesson-figure-body", tabindex: "0" },
          {
            children: [
              boardSvg(elements, { uid, title: alt, ...(ink ? { ink } : {}) }),
            ],
          },
        ),
        n("figcaption", {}, rich(caption || alt)),
        boardTextVersion(elements),
      ],
    },
  );
}

/** An id as an attribute value the renderer accepts, made unique per figure so
 * two figures on one page can both define a marker called "arrow". */
const svgId = (uid: string, id: string) =>
  `${uid}-${id.replace(/[^\w-]/g, "_")}`;

/** One parsed SVG element as a lesson node. Strings inside text and tspan keep
 * their order by becoming tspans when an element also holds elements. */
function svgNodeTree(node: SvgNode, uid: string): LessonNode {
  const attrs: Record<string, string> = {};
  for (const [name, value] of Object.entries(node.attrs)) {
    if (name === "xmlns") continue;
    attrs[name] =
      name === "id"
        ? svgId(uid, value)
        : value.replace(
            /url\(\s*#([^)\s]*)\s*\)/g,
            (_m, id: string) => `url(#${svgId(uid, id)})`,
          );
  }
  const textual = node.children.every((child) => typeof child === "string");
  if (textual) {
    const text = node.children.join("");
    return text === "" ? s(node.tag, attrs) : s(node.tag, attrs, { text });
  }
  const children: LessonNode[] = [];
  for (const child of node.children)
    children.push(
      typeof child === "string"
        ? s("tspan", {}, { text: child })
        : svgNodeTree(child, uid),
    );
  return s(node.tag, attrs, { children });
}

/** A free-form svg figure in the lesson figure wrapper, built node by node
 * from the parsed subset (never as markup). A pending block, or one whose svg
 * does not parse or pass the renderer's checks, draws nothing. */
function svgFigure(block: BlockOf<"svg">, uid: string): LessonNode | undefined {
  const root = block.svg === undefined ? null : parseSvg(block.svg);
  if (root === null) return undefined;
  // Model ids start with a letter, so the double hyphen cannot collide.
  const titleId = `${uid}--title`;
  const keep: Record<string, string> = {};
  for (const name of ["viewBox", "preserveAspectRatio"])
    if (root.attrs[name] !== undefined) keep[name] = root.attrs[name];
  const inner = root.children
    .filter((child) => typeof child !== "string" && child.tag !== "title")
    .map((child) => svgNodeTree(child as SvgNode, uid));
  const drawing = s(
    "svg",
    {
      ...keep,
      class: "lesson-svg",
      role: "img",
      "aria-labelledby": titleId,
    },
    { children: [s("title", { id: titleId }, { text: block.alt }), ...inner] },
  );
  const words = svgText(block.svg as string);
  const figure = n(
    "figure",
    { class: "lesson-figure lesson-svg-figure" },
    {
      children: [
        n(
          "div",
          { class: "lesson-figure-body", tabindex: "0" },
          { children: [drawing] },
        ),
        n("figcaption", {}, rich(block.caption || block.alt)),
        ...(words
          ? [
              n(
                "p",
                { class: "lesson-svg-text" },
                { text: `${block.alt} Text in the figure: ${words}` },
              ),
            ]
          : []),
      ],
    },
  );
  try {
    assertSafeTree(figure);
  } catch {
    return undefined;
  }
  return figure;
}

const hiddenIf = (hide: boolean): Record<string, string> =>
  hide ? { hidden: "" } : {};

function predictNode(
  block: BlockOf<"predict">,
  at: Place,
  response: string | undefined,
): LessonNode {
  const outcome = predictOutcome(block, response);
  const answered = outcome !== undefined;
  const promptId = `lesson-predict-${at.section}-${at.block}-prompt`;
  const options = block.options.map((option, i) => {
    const chosen = outcome?.index === i;
    return n(
      "button",
      {
        type: "button",
        class: `lesson-option${chosen ? " is-chosen" : ""}${answered ? " is-locked" : ""}`,
        "aria-pressed": chosen ? "true" : "false",
        ...(answered ? { "aria-disabled": "true" } : {}),
        "data-option": String(i),
      },
      { ...rich(option.text), on: "predict-choose" },
    );
  });
  return n(
    "div",
    {
      class: `lesson-predict${answered ? " is-answered" : ""}`,
      "data-section": String(at.section),
      "data-block": String(at.block),
    },
    {
      children: [
        n("p", { class: "lesson-prompt", id: promptId }, rich(block.prompt)),
        n(
          "div",
          {
            class: "lesson-options",
            role: "group",
            "aria-labelledby": promptId,
          },
          { children: options },
        ),
        // Always rendered, empty until a choice: a live region that is shown
        // only as its text arrives is often not announced.
        n(
          "p",
          { class: "lesson-predict-result", "aria-live": "polite" },
          { text: outcome?.text ?? "" },
        ),
        n(
          "div",
          { class: "lesson-explanation", ...hiddenIf(!answered) },
          { html: markdownToHtml(block.explanation) },
        ),
      ],
    },
  );
}

function recallNode(
  block: BlockOf<"recall">,
  at: Place,
  saved: string,
): LessonNode {
  const uid = `lesson-recall-${at.section}-${at.block}`;
  const ready = recallReady(saved);
  return n(
    "div",
    {
      class: "lesson-recall",
      "data-section": String(at.section),
      "data-block": String(at.block),
    },
    {
      children: [
        n("p", { class: "lesson-prompt" }, rich(block.prompt)),
        n(
          "label",
          { class: "lesson-recall-label", for: `${uid}-input` },
          { text: "Your answer, from memory" },
        ),
        n(
          "textarea",
          { class: "lesson-recall-input", id: `${uid}-input`, rows: "5" },
          { text: saved, on: "recall-input" },
        ),
        n(
          "p",
          { class: "lesson-note" },
          { text: "Stays on this device. Nothing here is graded." },
        ),
        n(
          "div",
          { class: "lesson-recall-actions" },
          {
            children: [
              n(
                "button",
                {
                  type: "button",
                  class: "lesson-button lesson-recall-reveal",
                  "aria-controls": `${uid}-compare`,
                  "aria-expanded": "false",
                  ...(ready ? {} : { disabled: "" }),
                },
                { text: "Show the lesson's version", on: "recall-reveal" },
              ),
              n(
                "span",
                { class: "lesson-recall-hint", ...hiddenIf(ready) },
                { text: `Write at least ${MIN_RECALL} characters to compare.` },
              ),
            ],
          },
        ),
        n(
          "div",
          { class: "lesson-recall-compare", id: `${uid}-compare`, hidden: "" },
          {
            children: [
              n(
                "div",
                { class: "lesson-compare-col" },
                {
                  children: [
                    n(
                      "p",
                      { class: "lesson-compare-label" },
                      { text: "What you wrote" },
                    ),
                    n(
                      "p",
                      { class: "lesson-compare-written lesson-compare-text" },
                      { text: saved },
                    ),
                  ],
                },
              ),
              n(
                "div",
                { class: "lesson-compare-col" },
                {
                  children: [
                    n(
                      "p",
                      { class: "lesson-compare-label" },
                      { text: "The lesson's version" },
                    ),
                    n(
                      "p",
                      { class: "lesson-compare-text" },
                      rich(block.exemplar),
                    ),
                  ],
                },
              ),
            ],
          },
        ),
      ],
    },
  );
}

/** Where the renderer finds a stored picture's object URL by picture id. */
export type PictureUrl = (id: string) => string | undefined;

/** A photo found for the class: the picture, an optional caption and its
 * credit. A photo with no picture or no URL draws nothing. */
export function photoFigure(
  block: PhotoBlock,
  pictureUrl: PictureUrl | undefined,
): LessonNode | undefined {
  const picture = block.picture;
  const src = picture ? pictureUrl?.(picture.id) : undefined;
  if (!picture || !src) return undefined;
  const kids: LessonNode[] = [
    n(
      "div",
      { class: "lesson-figure-body", tabindex: "0" },
      {
        children: [
          n("img", {
            class: "lesson-photo-img",
            src,
            // The brief's alt is written before the photo is found and can
            // be wrong about it; the pick's description is of this image.
            alt: picture.description?.trim() || block.alt,
            decoding: "async",
          }),
        ],
      },
    ),
  ];
  if (block.caption) kids.push(n("figcaption", {}, rich(block.caption)));
  if (picture.credit)
    kids.push(
      n(
        "p",
        { class: "lesson-photo-credit" },
        { text: `Photo: ${picture.credit}` },
      ),
    );
  return n(
    "figure",
    { class: "lesson-figure lesson-photo" },
    { children: kids },
  );
}

interface Place {
  section: number;
  block: number;
}

/**
 * Gives the parts of a code panel and of a step-through figure stable names
 * in the page, so a part can be found again by name whatever its classes are
 * at the moment (the live class's drawing layer points at them):
 * `data-line` on each code line (1-based, as the learner reads the numbers),
 * `data-cell` on each cell of a step-through (1-based), and `data-frame` on
 * the step-through figure itself (the step it shows, 1-based; `StepsView`
 * keeps it current). Attributes only: nothing looks different.
 */
function nameParts(node: LessonNode): LessonNode {
  const has = (n: LessonNode, name: string) =>
    (n.attrs?.class ?? "").split(/\s+/).includes(name);
  const walk = (parent: LessonNode) => {
    let line = 0;
    let cell = 0;
    for (const child of parent.children ?? []) {
      if (has(child, "lesson-line"))
        child.attrs = { ...child.attrs, "data-line": String(++line) };
      else if (has(child, "lesson-cell"))
        child.attrs = { ...child.attrs, "data-cell": String(++cell) };
      walk(child);
    }
  };
  walk(node);
  if (has(node, "lesson-steps"))
    node.attrs = { ...node.attrs, "data-frame": "1" };
  return node;
}

function blockNode(
  block: LessonBlock | PhotoBlock,
  at: Place,
  key: string,
  responses: Record<string, string>,
  pictureUrl?: PictureUrl,
  boardInk?: BoardSvgOptions["ink"],
): LessonNode | undefined {
  const uid = `lesson-b-${at.section}-${at.block}`;
  switch (block.kind) {
    case "photo":
      return photoFigure(block, pictureUrl);
    case "prose":
      return n(
        "div",
        { class: "lesson-prose" },
        { html: markdownToHtml(block.text) },
      );
    case "callout": {
      const tone = CALLOUTS[block.tone] ?? { label: "Note", cls: "is-note" };
      return n(
        "div",
        { class: `lesson-callout ${tone.cls}`, role: "note" },
        {
          children: [
            n("p", { class: "lesson-callout-label" }, { text: tone.label }),
            n(
              "div",
              { class: "lesson-callout-body" },
              { html: markdownToHtml(block.text) },
            ),
          ],
        },
      );
    }
    case "code": {
      const kids = [
        n(
          "div",
          { class: "lesson-figure-body" },
          { children: [codePanel(block.code, block.highlight ?? [])] },
        ),
      ];
      if (block.caption) kids.push(n("figcaption", {}, rich(block.caption)));
      const lang = LANGUAGES.has(block.language) ? block.language : "text";
      return nameParts(
        n(
          "figure",
          { class: `lesson-figure lesson-code-figure language-${lang}` },
          { children: kids },
        ),
      );
    }
    case "table": {
      const head = n(
        "thead",
        {},
        {
          children: [
            n(
              "tr",
              {},
              {
                // data-col, data-row: the cell's place, 1-based, so a part of
                // the table can be found by name (the live class's marks).
                children: block.columns.map((c, at) =>
                  n(
                    "th",
                    { scope: "col", "data-col": String(at + 1) },
                    rich(c),
                  ),
                ),
              },
            ),
          ],
        },
      );
      const body = n(
        "tbody",
        {},
        {
          children: block.rows.map((row, r) =>
            n(
              "tr",
              { "data-row": String(r + 1) },
              {
                children: row.map((cell, c) =>
                  n(
                    "td",
                    { "data-row": String(r + 1), "data-col": String(c + 1) },
                    rich(cell),
                  ),
                ),
              },
            ),
          ),
        },
      );
      const kids = [
        n(
          "div",
          { class: "lesson-figure-body", tabindex: "0" },
          {
            children: [
              n("table", { class: "lesson-table" }, { children: [head, body] }),
            ],
          },
        ),
      ];
      if (block.caption) kids.push(n("figcaption", {}, rich(block.caption)));
      return n(
        "figure",
        { class: "lesson-figure lesson-table-figure" },
        { children: kids },
      );
    }
    case "board":
      return boardFigure(block.alt, block.caption, block.change, uid, boardInk);
    case "svg":
      return svgFigure(block, uid);
    case "diagram": {
      // A figure saved before board blocks: the same boxes, drawn as a board.
      const elements = expandBoxes({
        op: "boxes",
        id: "diagram",
        nodes: block.nodes,
        edges: block.edges,
      });
      return boardFigure(
        block.alt,
        block.caption,
        { ops: [{ op: "add", elements }] },
        uid,
      );
    }
    case "steps": {
      const figure = stepsFigure(block, at, uid);
      return figure ? nameParts(figure) : undefined;
    }
    case "predict":
      return predictNode(block, at, responses[key]);
    case "recall":
      return recallNode(block, at, responses[key] ?? "");
    default:
      return undefined;
  }
}

/** The whole lesson as a safe tree. `responses` holds saved answers by block
 * key; a saved predict answer comes back already chosen. Throws if a section
 * id is not in its validated form or if anything off the allowlist is built. */
export function lessonTree(
  lesson: LessonDoc,
  responses: Record<string, string>,
): LessonNode {
  const minutes = Number.isFinite(lesson.minutes)
    ? Math.max(1, Math.round(lesson.minutes))
    : 1;
  const rail = lesson.sections.map((section, i) =>
    n(
      "button",
      {
        type: "button",
        class: "lesson-rail-button",
        "data-section": String(i),
      },
      { text: section.title, on: "section-go" },
    ),
  );
  const sections = lesson.sections.map((section, si) => {
    if (!LESSON_ID.test(section.id))
      throw new Error("A lesson section id is not valid.");
    const blocks = section.blocks.flatMap((block, bi) => {
      const made = blockNode(
        block,
        { section: si, block: bi },
        lessonBlockKey(section.id, bi),
        responses,
      );
      return made ? [made] : [];
    });
    return n(
      "section",
      { class: "lesson-section", id: `lesson-section-${section.id}` },
      {
        children: [
          n(
            "h3",
            { class: "lesson-section-title", tabindex: "-1" },
            { text: section.title },
          ),
          ...blocks,
        ],
      },
    );
  });
  const tree = n(
    "div",
    { class: "lesson" },
    {
      children: [
        n(
          "header",
          { class: "lesson-header" },
          {
            children: [
              n("h2", { class: "lesson-title" }, { text: lesson.title }),
              n("p", { class: "lesson-summary" }, rich(lesson.summary)),
              n(
                "p",
                { class: "lesson-minutes" },
                { text: `About ${minutes} min` },
              ),
              n(
                "p",
                { class: "lesson-notice", role: "note" },
                { text: LESSON_NOTICE },
              ),
            ],
          },
        ),
        n(
          "nav",
          { class: "lesson-rail", "aria-label": "Sections" },
          { children: rail },
        ),
        ...sections,
      ],
    },
  );
  assertSafeTree(tree);
  return tree;
}

// ---------------------------------------------------------------------------
// The DOM layer
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

export interface MountOptions {
  /** Saved answers by block key, read once at mount. */
  responses: Record<string, string>;
  /** Called with a block key and the learner's answer. */
  onResponse(key: string, value: string): void;
  reducedMotion(): boolean;
}

export interface MountedLesson {
  destroy(): void;
  scrollToSection(id: string): boolean;
}

/** Draws one node. This is the only place in the app that sets innerHTML for a
 * lesson, and only for a prose node whose html assertSafeTree has checked. */
function build(node: LessonNode, actions: Map<Element, LessonNode>): Element {
  const el =
    node.ns === "svg"
      ? document.createElementNS(SVG_NS, node.tag)
      : document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    el.setAttribute(name, value);
  if (node.text !== undefined) el.textContent = node.text;
  if (node.html !== undefined) el.innerHTML = node.html;
  for (const child of node.children ?? [])
    el.appendChild(build(child, actions));
  if (node.on) actions.set(el, node);
  return el;
}

const setText = (el: Element | null | undefined, text: string) => {
  if (el) setNodeText(el, text);
};

/** setText for a plain-text field that may hold `code` spans: draws the same
 * nodes `rich` gives the field when the lesson is mounted. */
const setRich = (el: Element | null | undefined, text: string) => {
  if (!el || el.textContent === codeRuns(text).join("")) return;
  const { text: plain, children } = rich(text);
  if (plain !== undefined) el.textContent = plain;
  else
    el.replaceChildren(
      ...(children ?? []).map((child) => build(child, new Map())),
    );
};

/** Steps one figure through its frames by changing the nodes it already has. */
class StepsView {
  private frame = 0;
  private readonly lines: Element[];
  private readonly cells: Element[];
  private readonly vars: Element[];
  private readonly caption: Element | null;
  private readonly count: Element | null;
  private readonly prev: Element | null;
  private readonly next: Element | null;

  constructor(
    private readonly figure: Element,
    private readonly steps: PreparedSteps,
  ) {
    const all = (selector: string) => [...figure.querySelectorAll(selector)];
    this.lines = all(".lesson-steps-code .lesson-line");
    this.cells = all(".lesson-cell");
    this.vars = all(".lesson-var");
    this.caption = figure.querySelector(".lesson-steps-caption");
    this.count = figure.querySelector(".lesson-steps-count");
    const buttons = all(".lesson-steps-controls button");
    this.prev = buttons[0] ?? null;
    this.next = buttons[1] ?? null;
  }

  go(to: number) {
    const last = this.steps.frames.length - 1;
    this.frame = Math.max(0, Math.min(last, to));
    // The step on show, by name (see `nameParts`).
    this.figure.setAttribute("data-frame", String(this.frame + 1));
    const frame = this.steps.frames[this.frame];
    this.lines.forEach((line, i) => {
      const current = i + 1 === frame.line;
      line.classList.toggle("is-current", current);
      if (current) line.setAttribute("aria-current", "true");
      else line.removeAttribute("aria-current");
    });
    this.cells.forEach((cell, i) => {
      const used = i < frame.cells.length;
      (cell as HTMLElement).hidden = !used;
      cell.classList.toggle("is-marked", used && frame.marked[i]);
      const pointers = used ? pointerText(frame.pointers[i]) : "";
      const [, value, sr, pointer] = [...cell.children];
      setText(value, used ? frame.cells[i] : "");
      (sr as HTMLElement).hidden = !(used && frame.marked[i]);
      setText(pointer, pointers);
      (pointer as HTMLElement).hidden = pointers === "";
    });
    this.vars.forEach((item, i) => {
      const v = frame.vars[i];
      (item as HTMLElement).hidden = !v;
      const [name, , value] = [...item.children];
      setText(name, v ? v.name : "");
      setText(value, v ? v.value : "");
    });
    setRich(this.caption, frame.caption);
    setText(this.count, stepCount(this.frame, this.steps.frames.length));
    this.prev?.setAttribute("aria-disabled", String(this.frame === 0));
    this.next?.setAttribute("aria-disabled", String(this.frame === last));
  }

  step(by: number) {
    this.go(this.frame + by);
  }
}

/** Left and right arrows step the step-through figure the key was pressed in.
 * Says whether the key was used. */
function stepOnKey(raw: Event, steps: Map<Element, StepsView>): boolean {
  const event = raw as KeyboardEvent;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return false;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return false;
  const target = event.target instanceof Element ? event.target : null;
  // The code panel scrolls sideways with the arrow keys; leave them to it.
  if (target?.closest(".lesson-pre, textarea, input")) return false;
  const figure = target?.closest("figure.lesson-steps");
  const view = figure ? steps.get(figure) : undefined;
  if (!view) return false;
  event.preventDefault();
  view.step(event.key === "ArrowRight" ? 1 : -1);
  return true;
}

/** Mounts the lesson once. After this every interaction edits existing nodes:
 * the app repaints often, and a rebuild would lose scroll, focus and selection. */
export function mountLesson(
  container: HTMLElement,
  lesson: LessonDoc,
  options: MountOptions,
): MountedLesson {
  const tree = lessonTree(lesson, options.responses);
  const actions = new Map<Element, LessonNode>();
  const root = build(tree, actions);
  container.textContent = "";
  container.appendChild(root);

  const sections = new Map<string, HTMLElement>();
  lesson.sections.forEach((section) => {
    const el = root.querySelector<HTMLElement>(`#lesson-section-${section.id}`);
    if (el) sections.set(section.id, el);
  });
  const steps = new Map<Element, StepsView>();
  root.querySelectorAll("figure.lesson-steps").forEach((figure) => {
    const block = placeOf(figure)?.block;
    if (block?.kind === "steps")
      steps.set(figure, new StepsView(figure, prepareSteps(block)));
  });

  /** The block an element belongs to, and its saved-answer key. */
  function placeOf(el: Element) {
    const holder = el.closest("[data-block]");
    if (!holder) return undefined;
    const section =
      lesson.sections[Number(holder.getAttribute("data-section"))];
    const index = Number(holder.getAttribute("data-block"));
    const block = section?.blocks[index];
    return block && section
      ? { block, key: lessonBlockKey(section.id, index) }
      : undefined;
  }

  function scrollToSection(id: string) {
    const el = sections.get(id);
    if (!el) return false;
    el.scrollIntoView({
      behavior: options.reducedMotion() ? "auto" : "smooth",
      block: "start",
    });
    el.querySelector<HTMLElement>(".lesson-section-title")?.focus({
      preventScroll: true,
    });
    return true;
  }

  function choose(button: Element) {
    const place = placeOf(button);
    const block = place?.block;
    if (!place || block?.kind !== "predict") return;
    const figure = button.closest(".lesson-predict");
    if (!figure || figure.classList.contains("is-answered")) return;
    const option = block.options[Number(button.getAttribute("data-option"))];
    const outcome = option && predictOutcome(block, option.id);
    if (!option || !outcome) return;
    figure.classList.add("is-answered");
    figure.querySelectorAll("button.lesson-option").forEach((b, i) => {
      b.classList.add("is-locked");
      b.classList.toggle("is-chosen", i === outcome.index);
      b.setAttribute("aria-pressed", String(i === outcome.index));
      b.setAttribute("aria-disabled", "true");
    });
    setText(figure.querySelector(".lesson-predict-result"), outcome.text);
    const explanation = figure.querySelector<HTMLElement>(
      ".lesson-explanation",
    );
    if (explanation) explanation.hidden = false;
    options.onResponse(place.key, option.id);
  }

  const recallParts = (el: Element) => {
    const recall = el.closest(".lesson-recall");
    return {
      input: recall?.querySelector<HTMLTextAreaElement>("textarea"),
      reveal: recall?.querySelector<HTMLButtonElement>(".lesson-recall-reveal"),
      hint: recall?.querySelector<HTMLElement>(".lesson-recall-hint"),
      compare: recall?.querySelector<HTMLElement>(".lesson-recall-compare"),
      written: recall?.querySelector(".lesson-compare-written"),
    };
  };

  function actionAt(target: EventTarget | null) {
    for (
      let el = target instanceof Element ? target : null;
      el && el !== root;
      el = el.parentElement
    ) {
      const node = actions.get(el);
      if (node) return { el, on: node.on };
    }
    return undefined;
  }

  const onClick = (event: Event) => {
    const hit = actionAt(event.target);
    if (!hit) return;
    const figure = hit.el.closest("figure.lesson-steps");
    const view = figure ? steps.get(figure) : undefined;
    switch (hit.on) {
      case "section-go": {
        const section =
          lesson.sections[Number(hit.el.getAttribute("data-section"))];
        if (section) scrollToSection(section.id);
        break;
      }
      case "step-prev":
        view?.step(-1);
        break;
      case "step-next":
        view?.step(1);
        break;
      case "step-reset":
        view?.go(0);
        break;
      case "predict-choose":
        choose(hit.el);
        break;
      case "recall-reveal": {
        const parts = recallParts(hit.el);
        if (!parts.input || !recallReady(parts.input.value)) break;
        setText(parts.written, parts.input.value);
        if (parts.compare) parts.compare.hidden = false;
        hit.el.setAttribute("aria-expanded", "true");
        break;
      }
    }
  };
  const onInput = (event: Event) => {
    const hit = actionAt(event.target);
    if (hit?.on !== "recall-input") return;
    const parts = recallParts(hit.el);
    const value = (hit.el as HTMLTextAreaElement).value;
    const key = placeOf(hit.el)?.key;
    if (key) options.onResponse(key, value);
    const ready = recallReady(value);
    if (parts.reveal) parts.reveal.disabled = !ready;
    if (parts.hint) parts.hint.hidden = ready;
    if (parts.compare && !parts.compare.hidden) setText(parts.written, value);
  };
  const onKey = (event: Event) => void stepOnKey(event, steps);

  root.addEventListener("click", onClick);
  root.addEventListener("input", onInput);
  root.addEventListener("keydown", onKey);

  return {
    scrollToSection,
    destroy() {
      root.removeEventListener("click", onClick);
      root.removeEventListener("input", onInput);
      root.removeEventListener("keydown", onKey);
      steps.clear();
      sections.clear();
      actions.clear();
      container.textContent = "";
    },
  };
}

export interface MountedBlocks {
  elements: HTMLElement[];
  /** Moves block `blockIndex`'s step-through figure to `frame` (clamped); a
   * no-op for blocks that are not steps figures. */
  goStep?(blockIndex: number, frame: number): void;
  destroy(): void;
}

/** Draws a slide's blocks with the lesson renderer, each in its own
 * `.classroom-block` wrapper appended to `container` in order. Step-through
 * figures work as in a lesson; predict and recall are not used in slides. */
export function mountBlocks(
  container: HTMLElement,
  blocks: (LessonBlock | PhotoBlock)[],
  options: {
    reducedMotion(): boolean;
    uid: string;
    /** Finds the object URL of a stored picture by its id. */
    pictureUrl?: PictureUrl;
    /** Opt-in: draws a board block's elements through this instead of as
     * plain SVG (the live class's scratch board, written by the tutor's
     * hand: src/board-ink.ts). */
    boardInk?: BoardSvgOptions["ink"];
  },
): MountedBlocks {
  const actions = new Map<Element, LessonNode>();
  const steps = new Map<Element, StepsView>();
  const elements: HTMLElement[] = [];
  const trees = blocks.map((block, i) =>
    blockNode(
      block,
      { section: 0, block: i },
      lessonBlockKey(options.uid, i),
      {},
      options.pictureUrl,
      options.boardInk,
    ),
  );
  for (const tree of trees) if (tree) assertSafeTree(tree);
  blocks.forEach((block, i) => {
    const wrapper = document.createElement("div");
    wrapper.className = "classroom-block";
    wrapper.setAttribute("data-block", String(i));
    const tree = trees[i];
    if (tree) wrapper.appendChild(build(tree, actions));
    container.appendChild(wrapper);
    elements.push(wrapper);
    if (block.kind === "steps") {
      const figure = wrapper.querySelector("figure.lesson-steps");
      if (figure) steps.set(figure, new StepsView(figure, prepareSteps(block)));
    }
  });

  const hitAt = (target: EventTarget | null) => {
    for (
      let el = target instanceof Element ? target : null;
      el && !container.isSameNode(el);
      el = el.parentElement
    ) {
      const node = actions.get(el);
      if (node) return { el, on: node.on };
    }
    return undefined;
  };
  const onClick = (event: Event) => {
    const hit = hitAt(event.target);
    if (!hit) return;
    const figure = hit.el.closest("figure.lesson-steps");
    const view = figure ? steps.get(figure) : undefined;
    if (hit.on === "step-prev") view?.step(-1);
    else if (hit.on === "step-next") view?.step(1);
    else if (hit.on === "step-reset") view?.go(0);
  };
  const onKey = (event: Event) => {
    if (stepOnKey(event, steps)) event.stopPropagation();
  };
  container.addEventListener("click", onClick);
  container.addEventListener("keydown", onKey);

  return {
    elements,
    goStep(blockIndex, frame) {
      const figure = elements[blockIndex]?.querySelector("figure.lesson-steps");
      const view = figure ? steps.get(figure) : undefined;
      if (view && Number.isFinite(frame)) view.go(Math.trunc(frame));
    },
    destroy() {
      container.removeEventListener("click", onClick);
      container.removeEventListener("keydown", onKey);
      steps.clear();
      actions.clear();
      for (const el of elements) el.remove();
      elements.length = 0;
    },
  };
}
