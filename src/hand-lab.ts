/**
 * The hand lab: a page for tuning, by eye, how the live class's marks look
 * (docs/LIVE_TUTOR_PLAN.md, "Drawing"). Development only: it is reached at
 * /hand-lab.html on the dev server and is not part of the production build.
 *
 * Every row is one kind of mark on one sample target; every column is one
 * hand. Each cell holds the real thing: the target is measured on the page
 * (live-parts.ts for quoted words), the mark is built and drawn by the class's
 * own drawing layer (live-overlay.ts) with that column's hand. "Redraw" draws
 * everything again with new seeds; the slider slows the pen down or speeds it
 * up. The numbers being tuned (HAND, GEOMETRY, BOARD_INK) are shown underneath;
 * they are changed in src/hand/hand.ts, src/hand/geometry.ts and
 * src/board-ink.ts, and the page reloads.
 *
 * Below the marks, handwriting: the whole alphabet as each hand writes it,
 * characters beyond it (Greek, accented letters, symbols, other scripts and
 * emoji traced from the page's font), labels of several kinds on a
 * two-line paragraph, and a scratch board written in two changes, the second
 * adding to the first, drawn by the class's own board ink (src/board-ink.ts,
 * src/scratch-ink.ts).
 */
import type { MarkKind, MarkTarget } from "../scripts/lib/live-tutor.mjs";
import "./style.css";
import "./classroom.css";
import "./lesson.css";
import "./board.css";
import type { BoardOp } from "../scripts/lib/board-schema.mjs";
import { BOARD_INK, createBoardInk } from "./board-ink";
import { createHand } from "./hand/hand";
import { fullOutline, outlineAt } from "./hand/outline";
import { writeText, wipedCharacters } from "./hand/write";
import { installTracedGlyphs } from "./hand/trace-glyphs";
import { mountBlocks } from "./lesson-render";
import type { LessonBlock } from "./lesson-types";
import { createScratchInk, playOptions } from "./scratch-ink";
import type { ScratchInk } from "./scratch-ink";
import { GEOMETRY } from "./hand/geometry";
import type { Rect } from "./hand/geometry";
import { HAND } from "./hand/hand";
import type { LiveMark } from "./live-marks";
import { createLiveOverlay } from "./live-overlay";
import type { LiveOverlay } from "./live-overlay";
import { measureQuote } from "./live-parts";
import type { MeasuredTarget } from "./live-parts";

const KINDS: MarkKind[] = [
  "circle",
  "box",
  "underline",
  "highlight",
  "strike",
  "bracket",
  "label",
  "arrow",
];
const HANDS = 6;

/** One sample: what is drawn in the cell, and what the marks point at. `a`
 * is the target of every kind; an arrow runs from `a` to `b`. */
interface Sample {
  name: string;
  html: string;
  a: MarkTarget;
  b: MarkTarget;
}

// The samples are this page's own fixed text, never anything typed or loaded.
const SAMPLES: Sample[] = [
  {
    name: "a word",
    html: "<p>The <b>pivot</b> splits the list into a left and a right part.</p>",
    a: { exhibit: "s", quote: "pivot" },
    b: { exhibit: "s", quote: "right part" },
  },
  {
    name: "a wrapped sentence",
    html: "<p>Each pass halves the range that is left, so a million sorted items take about twenty passes, not a million.</p>",
    a: {
      exhibit: "s",
      quote: "halves the range that is left, so a million sorted items",
    },
    b: { exhibit: "s", quote: "twenty passes" },
  },
  {
    name: "a code line",
    html: '<pre><span data-part="L1">lo, hi = 0, len(xs) - 1</span>\n<span data-part="L2">while lo &lt;= hi:</span>\n<span data-part="L3">    mid = (lo + hi) // 2</span></pre>',
    a: { exhibit: "s", part: "L2" },
    b: { exhibit: "s", part: "L3" },
  },
  {
    name: "a table cell",
    html: '<table><tr><th>step</th><th>lo</th><th>hi</th></tr><tr><td>1</td><td data-part="c1">0</td><td>9</td></tr><tr><td>2</td><td>5</td><td data-part="c2">9</td></tr></table>',
    a: { exhibit: "s", part: "c1" },
    b: { exhibit: "s", part: "c2" },
  },
  {
    name: "tree nodes",
    html: '<svg viewBox="0 0 220 120" width="220" height="120"><g stroke="currentColor" fill="none"><line x1="110" y1="34" x2="60" y2="78"/><line x1="110" y1="34" x2="160" y2="78"/><g data-part="n1"><circle cx="110" cy="24" r="16"/><text x="110" y="29" text-anchor="middle" stroke="none" fill="currentColor">8</text></g><g data-part="n2"><circle cx="60" cy="92" r="16"/><text x="60" y="97" text-anchor="middle" stroke="none" fill="currentColor">3</text></g><g data-part="n3"><circle cx="160" cy="92" r="16"/><text x="160" y="97" text-anchor="middle" stroke="none" fill="currentColor">12</text></g></g></svg>',
    a: { exhibit: "s", part: "n1" },
    b: { exhibit: "s", part: "n2" },
  },
];

const STYLE = `
  body { margin: 0; }
  #hand-lab { padding: 16px 20px 60px; color: var(--ink); font-size: 14px; }
  .lab-bar { position: sticky; top: 0; z-index: 5; display: flex; gap: 16px; align-items: center;
    padding: 10px 0; background: var(--bg); border-bottom: 1px solid var(--line); }
  .lab-bar button { padding: 6px 12px; }
  .lab-grid { display: grid; grid-template-columns: 110px repeat(${HANDS}, minmax(200px, 1fr)); gap: 6px; margin-top: 12px; }
  .lab-head, .lab-name { color: var(--muted); font-size: 12px; padding: 4px; }
  .lab-cell { position: relative; background: var(--panel); border: 1px solid var(--line); border-radius: 6px;
    padding: 34px 28px; min-height: 90px; }
  .lab-cell p { margin: 0; line-height: 1.6; }
  .lab-cell pre { margin: 0; font-size: 13px; line-height: 1.7; }
  .lab-cell table { border-collapse: collapse; }
  .lab-cell td, .lab-cell th { border: 1px solid var(--line); padding: 4px 12px; }
  .lab-layer { position: absolute; inset: 0; pointer-events: none; }
  .lab-bad { outline: 2px solid var(--danger); }
  .lab-numbers { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; margin-top: 24px; }
  .lab-section { margin: 28px 0 4px; font-size: 15px; }
  .lab-note { color: var(--muted); font-size: 12px; margin: 0 0 8px; }
  .lab-writing { padding: 10px; }
  .lab-writing svg { display: block; overflow: visible; max-width: 100%; height: auto; }
  .lab-writing path { fill: var(--ink); stroke: none; }
  .lab-writing text { fill: var(--ink); font-weight: 600; }
  .lab-board { padding: 6px; }
  .lab-board .classroom-block { margin: 0; }
  .lab-label-cell { padding-bottom: 40px; }
  .lab-board figcaption, .lab-board .board-text-version { display: none; }
  .lab-board .board-svg { min-width: 0; }
  .lab-numbers pre { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: 12px;
    font-size: 12px; overflow: auto; max-height: 70vh; }
`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

interface Cell {
  box: HTMLElement;
  overlay: LiveOverlay;
  kind: MarkKind;
  sample: Sample;
  /** The words the mark carries, for the handwriting rows. */
  text?: string;
}

/** The alphabet, as the hand lab writes it out line by line. */
// Lines short enough to stand at their true size in the narrowest cell
// (about 180 px wide inside its padding).
const ALPHABET = [
  "ABCDEFG",
  "HIJKLM",
  "NOPQRST",
  "UVWXYZ",
  "abcdefghi",
  "jklmnopqr",
  "stuvwxyz",
  "01234 56789",
  "!\"#$%&'()*+",
  ",-./:;<=>?",
  "@[\\]^_`{|}~",
];

/** Notes a tutor writes beside code and prose, as the lab writes them at a
 * label's size under the same words typed. */
const BESIDE = ["a running sum", "call next", "lo <= hi?", "mid + 1 = 42"];

/** Characters beyond the alphabet: Greek and Cyrillic, accented letters,
 * symbols, other scripts (traced from the page's font) and emoji. */
const BEYOND = [
  "\u03b1\u03b2\u03b3 \u03a9\u03bb\u03c0",
  "\u0416\u0438\u0437\u043d\u044c",
  "caf\u00e9 na\u00efve",
  "\u0141\u00f3d\u017a stra\u00dfe",
  "a\u2192b x\u2264y",
  "\u2211x\u00b2 \u221e \u2713",
  "\u6f22\u5b57 \u304b\u306a",
  "\ud55c\uae00",
  "\u{1f44d} \u{1f642} \u2714\ufe0f",
];

/** Labels of several kinds; the last ones hold characters beyond the
 * alphabet (an arrow, an accent, Greek). */
const LABEL_TEXTS = [
  "base case",
  "O(n log n)",
  "lo <= hi?",
  "Don't forget: mid + 1",
  "pivot \u2192 left",
  "caf\u00e9 \u2014 \u03bb",
];

/** A scratch board written in two changes, the second adding to the first. */
const BOARD_CHANGES: BoardOp[][] = [
  [
    {
      op: "add",
      elements: [
        {
          id: "a",
          type: "rect",
          x: 80,
          y: 120,
          w: 220,
          h: 110,
          label: "Stack",
        },
        {
          id: "b",
          type: "ellipse",
          cx: 620,
          cy: 175,
          rx: 130,
          ry: 70,
          label: "Heap",
          fill: "blue",
        },
        { id: "ab", type: "connector", from: "a", to: "b", label: "points to" },
        {
          id: "t",
          type: "text",
          x: 80,
          y: 60,
          text: "Memory, roughly",
          size: "l",
          bold: true,
        },
      ],
    } as unknown as BoardOp,
  ],
  [
    {
      op: "add",
      elements: [
        { id: "n", type: "callout", target: "b", text: "lives until freed" },
        {
          id: "d",
          type: "line",
          x1: 80,
          y1: 330,
          x2: 760,
          y2: 330,
          dash: true,
          arrow: "end",
        },
        {
          id: "p",
          type: "path",
          d: "M 120 420 C 220 360 320 480 420 420 S 620 380 700 440",
        },
        {
          id: "q",
          type: "text",
          x: 480,
          y: 520,
          text: "x = 42 \u2192 y",
          anchor: "middle",
          color: "amber",
        },
      ],
    } as unknown as BoardOp,
    { op: "update", id: "a", set: { emphasis: "cross" } } as unknown as BoardOp,
  ],
];

function start(root: HTMLElement) {
  const style = el("style");
  style.textContent = STYLE;
  document.head.appendChild(style);

  let speed = 1;
  let round = 0;
  const cells: Cell[] = [];

  const bar = el("div", "lab-bar");
  const redraw = el("button", "", "Redraw");
  redraw.type = "button";
  const speedLabel = el("label", "", "Speed ");
  const slider = el("input");
  slider.type = "range";
  slider.min = "0.1";
  slider.max = "3";
  slider.step = "0.1";
  slider.value = "1";
  const speedText = el("span", "", "1.0x");
  speedLabel.append(slider, speedText);
  const still = el("label");
  const stillBox = el("input");
  stillBox.type = "checkbox";
  still.append(stillBox, " Reduced motion");
  const tally = el("span", "lab-head");
  bar.append(redraw, speedLabel, still, tally);

  const grid = el("div", "lab-grid");
  grid.appendChild(el("div", "lab-head", "target / kind"));
  for (let hand = 1; hand <= HANDS; hand++)
    grid.appendChild(el("div", "lab-head", `hand ${hand}`));

  for (const sample of SAMPLES)
    for (const kind of KINDS) {
      grid.appendChild(el("div", "lab-name", `${sample.name}: ${kind}`));
      for (let hand = 1; hand <= HANDS; hand++) {
        const box = el("div", "lab-cell");
        const content = el("div");
        content.innerHTML = sample.html;
        const layer = el("div", "lab-layer");
        box.append(content, layer);
        grid.appendChild(box);
        const measure = (target: MarkTarget): MeasuredTarget | undefined => {
          const origin = layer.getBoundingClientRect();
          const at = { left: origin.left, top: origin.top };
          if (typeof target.quote === "string")
            return measureQuote(
              { root: content, block: { kind: "prose" }, origin: at },
              target.quote,
            );
          const found = content.querySelector(`[data-part="${target.part}"]`);
          if (!found) return undefined;
          const rect = found.getBoundingClientRect();
          const boxRect: Rect = {
            x: rect.left - at.left,
            y: rect.top - at.top,
            w: rect.width,
            h: rect.height,
          };
          // Text in an HTML part is followed line by line; an SVG part is
          // marked by its box.
          const lines =
            found instanceof HTMLElement
              ? (measureQuote(
                  { root: found, block: { kind: "prose" }, origin: at },
                  found.textContent ?? "",
                )?.lines ?? [])
              : [];
          return { box: boxRect, lines, label: target.part ?? "" };
        };
        const overlay = createLiveOverlay({
          layer,
          measure,
          reducedMotion: () => stillBox.checked,
          // The pen's clock, stretched by the slider.
          now: () => performance.now() * speed,
        });
        overlay.setHand(`lab-hand-${hand}`);
        cells.push({ box, overlay, kind, sample });
      }
    }

  function drawAll() {
    round++;
    let bad = 0;
    cells.forEach((cell, at) => {
      cell.overlay.clear("all");
      const arrow = cell.kind === "arrow";
      const mark: LiveMark = {
        // A new key each round: the key is the mark's seed.
        key: `r${round}-${at}`,
        kind: cell.kind,
        targets: arrow ? [] : [cell.sample.a],
        ...(arrow ? { from: cell.sample.a, to: cell.sample.b } : {}),
        ...(cell.kind === "label" ? { text: cell.text ?? "this one" } : {}),
        ...(cell.kind === "bracket" ? { side: "left" as const } : {}),
        color: (["accent", "good", "bad"] as const)[at % 3],
      };
      const ok = cell.overlay.draw(mark);
      const drawn = cell.overlay.marks()[0];
      const off = !ok || drawn?.drawing.verdict.verdict !== "on_target";
      cell.box.classList.toggle("lab-bad", off);
      if (off) bad++;
    });
    tally.textContent = `${cells.length} marks, round ${round}; ${bad} not on target (outlined)`;
  }

  redraw.addEventListener("click", drawAll);
  stillBox.addEventListener("change", drawAll);
  slider.addEventListener("input", () => {
    speed = Number(slider.value) || 1;
    speedText.textContent = `${speed.toFixed(1)}x`;
    drawAll();
  });

  const numbers = el("div", "lab-numbers");
  for (const [name, table] of [
    ["HAND (src/hand/hand.ts)", HAND],
    ["GEOMETRY (src/hand/geometry.ts)", GEOMETRY],
    ["BOARD_INK (src/board-ink.ts)", BOARD_INK],
  ] as const) {
    const pre = el("pre");
    pre.textContent = `${name}\n${JSON.stringify(table, null, 2)}`;
    numbers.appendChild(pre);
  }

  // Handwriting ---------------------------------------------------------
  const clock = () => performance.now() * speed;

  /** Writes lines of text with a hand into an SVG, stroke by stroke. */
  function writeInto(
    box: HTMLElement,
    hand: number,
    lines: readonly string[],
    px: number,
  ) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    box.replaceChildren(svg);
    const h = createHand(`lab-hand-${hand}`);
    let y = 0;
    let width = 0;
    let offset = 0;
    const painters: {
      path: SVGPathElement;
      draw: (t: number) => void;
      end: number;
    }[] = [];
    const wipes: { node: SVGTextElement; from: number; to: number }[] = [];
    lines.forEach((line, k) => {
      const writing = writeText(line, h, `lab-${round}-${k}`, { px });
      for (const stroke of writing.plan.strokes) {
        const path = document.createElementNS(ns, "path");
        const moved = {
          ...stroke,
          points: stroke.points.map((p) => ({
            ...p,
            y: p.y + y,
            t: p.t + offset,
          })),
        };
        svg.appendChild(path);
        const end = moved.points[moved.points.length - 1]?.t ?? 0;
        painters.push({
          path,
          end,
          draw: (t) =>
            path.setAttribute(
              "d",
              t >= end || stillBox.checked
                ? fullOutline(moved)
                : outlineAt(moved, t),
            ),
        });
      }
      for (const wipe of writing.wipes) {
        const node = document.createElementNS(ns, "text");
        node.setAttribute("x", String(wipe.x + wipe.w / 2));
        node.setAttribute("y", String(wipe.y + y + wipe.h / 2));
        node.setAttribute("text-anchor", "middle");
        node.setAttribute("dominant-baseline", "central");
        node.setAttribute("font-size", String(wipe.size));
        node.textContent = wipe.text;
        svg.appendChild(node);
        wipes.push({ node, from: wipe.from + offset, to: wipe.to + offset });
      }
      width = Math.max(width, writing.w);
      y += writing.h;
      offset += writing.duration + 300;
    });
    svg.setAttribute("viewBox", `0 0 ${Math.max(1, width)} ${Math.max(1, y)}`);
    // At its true size, so a row's font size is the size it is seen at.
    svg.setAttribute("width", String(Math.max(1, width)));
    svg.setAttribute("height", String(Math.max(1, y)));
    const began = clock();
    const tick = () => {
      const t = clock() - began;
      for (const p of painters) p.draw(t);
      for (const w of wipes) {
        const share =
          stillBox.checked || t >= w.to
            ? 1
            : t <= w.from
              ? 0
              : (t - w.from) / (w.to - w.from);
        w.node.setAttribute(
          "style",
          share < 1 ? `clip-path: inset(0 ${(1 - share) * 100}% 0 0)` : "",
        );
      }
      if (!stillBox.checked && t < offset) requestAnimationFrame(tick);
    };
    tick();
  }

  const writingRows = el("div");
  const alphabetGrid = el("div", "lab-grid");
  alphabetGrid.appendChild(el("div", "lab-name", "the alphabet, 22 px"));
  const alphabetCells: HTMLElement[] = [];
  for (let hand = 1; hand <= HANDS; hand++) {
    const cell = el("div", "lab-cell lab-writing");
    alphabetGrid.appendChild(cell);
    alphabetCells.push(cell);
  }
  // At a label's size, under the same words typed at that size: the
  // writing should read as easily as the print beside it.
  const besideGrid = el("div", "lab-grid");
  besideGrid.appendChild(
    el("div", "lab-name", "at a label's size, 15 px, under typed 15 px"),
  );
  const besideCells: HTMLElement[] = [];
  for (let hand = 1; hand <= HANDS; hand++) {
    const cell = el("div", "lab-cell lab-writing");
    const typed = el("p", "", BESIDE.join(" / "));
    typed.style.fontSize = "15px";
    const written = el("div");
    cell.append(typed, written);
    besideGrid.appendChild(cell);
    besideCells.push(written);
  }
  writingRows.append(
    el("h2", "lab-section", "Handwriting"),
    el(
      "p",
      "lab-note",
      `Hershey Simplex printed as neat English print (src/hand/print.ts), written by each hand. Wiped in, for want of strokes (in the label rows): ${
        [...new Set(LABEL_TEXTS.flatMap(wipedCharacters))].join(" ") ||
        "nothing"
      }.`,
    ),
    alphabetGrid,
    besideGrid,
  );

  const beyondGrid = el("div", "lab-grid");
  beyondGrid.appendChild(el("div", "lab-name", "beyond the alphabet, 22 px"));
  const beyondCells: HTMLElement[] = [];
  for (let hand = 1; hand <= HANDS; hand++) {
    const cell = el("div", "lab-cell lab-writing lab-beyond");
    beyondGrid.appendChild(cell);
    beyondCells.push(cell);
  }
  writingRows.append(
    el("h2", "lab-section", "Beyond the alphabet"),
    el(
      "p",
      "lab-note",
      `Greek, Cyrillic, accented letters and symbols from their tables; anything else traced from the page's font (an emoji sketched from its outline). Still wiped in: ${
        [...new Set(BEYOND.flatMap(wipedCharacters))].join(" ") || "nothing"
      }.`,
    ),
    beyondGrid,
  );
  const writeAll = () => {
    alphabetCells.forEach((cell, at) => writeInto(cell, at + 1, ALPHABET, 22));
    besideCells.forEach((cell, at) => writeInto(cell, at + 1, BESIDE, 15));
    beyondCells.forEach((cell, at) => writeInto(cell, at + 1, BEYOND, 22));
  };

  // Labels: the class's own layer, an underline that carries words.
  const labelGrid = el("div", "lab-grid");
  labelGrid.appendChild(el("div", "lab-head", "label / hand"));
  for (let hand = 1; hand <= HANDS; hand++)
    labelGrid.appendChild(el("div", "lab-head", `hand ${hand}`));
  // A paragraph of two lines: a label on the first is kept clear of its
  // target, of other labels and of the line of words under it.
  const labelSample: Sample = {
    name: "a word",
    html: "<p>Pick the <b>pivot</b> first,<br>then split the rest.</p>",
    a: { exhibit: "s", quote: "pivot" },
    b: { exhibit: "s", quote: "Pick" },
  };
  for (const text of LABEL_TEXTS) {
    labelGrid.appendChild(el("div", "lab-name", `label: "${text}"`));
    for (let hand = 1; hand <= HANDS; hand++) {
      const box = el("div", "lab-cell lab-label-cell");
      const content = el("div");
      content.innerHTML = labelSample.html;
      const layer = el("div", "lab-layer");
      box.append(content, layer);
      labelGrid.appendChild(box);
      const overlay = createLiveOverlay({
        layer,
        measure: (target) => {
          const origin = layer.getBoundingClientRect();
          return measureQuote(
            {
              root: content,
              block: { kind: "prose" },
              origin: { left: origin.left, top: origin.top },
            },
            target.quote ?? "",
          );
        },
        reducedMotion: () => stillBox.checked,
        now: clock,
      });
      overlay.setHand(`lab-hand-${hand}`);
      cells.push({ box, overlay, kind: "label", sample: labelSample, text });
    }
  }
  writingRows.append(el("h2", "lab-section", "Handwritten labels"), labelGrid);

  // A scratch board, written in two changes.
  const boardGrid = el("div", "lab-grid");
  boardGrid.style.gridTemplateColumns = `110px repeat(${HANDS / 2}, minmax(360px, 1fr))`;
  boardGrid.appendChild(el("div", "lab-head", "board / hand"));
  for (let hand = 1; hand <= HANDS / 2; hand++)
    boardGrid.appendChild(el("div", "lab-head", `hand ${hand}`));
  boardGrid.appendChild(el("div", "lab-name", "scratch board: two changes"));
  const boards: {
    box: HTMLElement;
    hand: number;
    ink: ScratchInk | undefined;
    timer: number | undefined;
  }[] = [];
  for (let hand = 1; hand <= HANDS / 2; hand++) {
    const box = el("div", "lab-cell lab-board");
    boardGrid.appendChild(box);
    boards.push({ box, hand, ink: undefined, timer: undefined });
  }
  writingRows.append(el("h2", "lab-section", "Scratch board"), boardGrid);

  function drawBoards() {
    for (const board of boards) {
      board.ink?.destroy();
      if (board.timer !== undefined) clearTimeout(board.timer);
      const ink = createScratchInk({
        reducedMotion: () => stillBox.checked,
        now: clock,
      });
      board.ink = ink;
      const hand = createHand(`lab-hand-${board.hand}`);
      let ops: BoardOp[] = [];
      let previous: LessonBlock | undefined;
      const show = (step: number) => {
        ops = [...ops, ...BOARD_CHANGES[step]];
        const block = {
          kind: "board",
          alt: "Scratch board",
          change: { ops },
        } as unknown as LessonBlock;
        const boardInk = createBoardInk(hand);
        board.box.replaceChildren();
        mountBlocks(board.box, [block], {
          reducedMotion: () => stillBox.checked,
          uid: `lab-board-${board.hand}-${round}-${step}`,
          boardInk: boardInk.ink,
        });
        ink.play(
          board.box,
          boardInk.elements(),
          playOptions(previous, block, false),
        );
        previous = block;
        if (step + 1 < BOARD_CHANGES.length) {
          // The next change comes while the first is still being drawn.
          board.timer = window.setTimeout(() => show(step + 1), 2500 / speed);
        }
      };
      show(0);
    }
  }

  root.append(bar, grid, writingRows, numbers);
  // After the first layout, so every target has a size to measure.
  requestAnimationFrame(() => {
    drawAll();
    writeAll();
    drawBoards();
  });
  redraw.addEventListener("click", () => {
    writeAll();
    drawBoards();
  });
}

installTracedGlyphs();
const mount = document.getElementById("hand-lab");
if (mount) start(mount);
