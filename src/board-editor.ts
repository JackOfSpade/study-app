/**
 * The learner's drawing editor (docs/BOARD.md). The pure helpers at the top
 * touch no DOM, so node can test them; the DOM is only reached from inside
 * createBoardEditor. Learner text is only ever set through textContent and
 * travels through the board-figure node tree, never as markup or an attribute.
 */
import {
  BOARD_CANVAS,
  BOARD_LIMITS,
  connectorEnds,
  elementBox,
  isInvisible,
  normalizeDrawing,
  textSize,
} from "../scripts/lib/board-schema.mjs";
import type {
  BoardDrawing,
  BoardElement,
} from "../scripts/lib/board-schema.mjs";
import { boardSvg } from "./board-figure";
import type { LessonNode } from "./lesson-figures";

export type BoardTool =
  | "select"
  | "pen"
  | "line"
  | "arrow"
  | "rect"
  | "ellipse"
  | "text"
  | "connector"
  | "eraser";

export interface BoardEditorOptions {
  /** The current board, drawn underneath and locked. */
  base: readonly BoardElement[];
  /** -1 for a blank canvas. */
  baseVersion: number;
  /** Learner elements to resume (a saved draft). */
  initial?: readonly BoardElement[];
  onChange?: (elements: BoardElement[]) => void;
  /** Accessible name of the canvas. */
  label?: string;
}

export interface BoardEditor {
  root: HTMLElement;
  /** Learner elements only, author "learner". */
  elements(): BoardElement[];
  /** Undefined when nothing is drawn. */
  drawing(): BoardDrawing | undefined;
  setTool(tool: BoardTool): void;
  undo(): void;
  redo(): void;
  clear(): void;
  focus(): void;
  destroy(): void;
}

export interface Point {
  x: number;
  y: number;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Rounds to one decimal; never returns -0. */
const r1 = (v: number) => Math.round(v * 10) / 10 + 0;

/** A point kept inside the canvas, rounded to one decimal. */
export function clampPoint(x: number, y: number): Point {
  const cx = Number.isFinite(x) ? x : 0;
  const cy = Number.isFinite(y) ? y : 0;
  return {
    x: r1(Math.min(BOARD_CANVAS.width, Math.max(0, cx))),
    y: r1(Math.min(BOARD_CANVAS.height, Math.max(0, cy))),
  };
}

function segmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Ramer-Douglas-Peucker: keeps the ends and every point that sticks out of
 * the straight run between its neighbours by more than `tolerance`. */
export function simplifyStroke(
  points: readonly Point[],
  tolerance: number,
): Point[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop() as [number, number];
    const a = points[from] as Point;
    const b = points[to] as Point;
    let worst = -1;
    let worstDistance = tolerance;
    for (let i = from + 1; i < to; i++) {
      const p = points[i] as Point;
      const d = segmentDistance(p.x, p.y, a.x, a.y, b.x, b.y);
      if (d > worstDistance) {
        worst = i;
        worstDistance = d;
      }
    }
    if (worst > 0) {
      keep[worst] = true;
      stack.push([from, worst], [worst, to]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => ({ x: p.x, y: p.y }));
}

/** Path data for a stroke: absolute M, L and Q only, one decimal. One point
 * is "M x y"; two are a straight "M a L b"; longer strokes pass through
 * quadratic curves whose control points are the middle points and whose ends
 * are the midpoints between them, closing with an L to the last point. */
export function strokePath(points: readonly Point[]): string {
  const pt = (p: Point) => `${r1(p.x)} ${r1(p.y)}`;
  const first = points[0];
  if (!first) return "";
  const parts = [`M${pt(first)}`];
  if (points.length === 2) parts.push(`L${pt(points[1] as Point)}`);
  if (points.length > 2) {
    for (let i = 1; i < points.length - 1; i++) {
      const c = points[i] as Point;
      const next = points[i + 1] as Point;
      const mid = { x: (c.x + next.x) / 2, y: (c.y + next.y) / 2 };
      const end = i === points.length - 2 ? next : mid;
      parts.push(`Q${pt(c)} ${pt(end)}`);
    }
  }
  return parts.join(" ");
}

const PATH_TOKEN = /[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const PATH_ARITY: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};

interface PathSegment {
  cmd: string;
  nums: string[];
}

function pathSegments(d: string): PathSegment[] {
  const segments: PathSegment[] = [];
  for (const token of d.match(PATH_TOKEN) ?? []) {
    if (/^[A-Za-z]$/.test(token)) segments.push({ cmd: token, nums: [] });
    else segments[segments.length - 1]?.nums.push(token);
  }
  return segments;
}

/** Moves path data by rewriting its absolute coordinates. Relative commands
 * move with their start point, so they stay as they are. */
function translatePath(d: string, dx: number, dy: number): string {
  return pathSegments(d)
    .map(({ cmd, nums }) => {
      const up = cmd.toUpperCase();
      if (cmd !== up) return cmd + nums.join(" ");
      const moved = nums.map((token, i) => {
        const value = Number(token);
        let shift = 0;
        if (up === "H") shift = dx;
        else if (up === "V") shift = dy;
        else if (up === "A") {
          const k = i % 7;
          shift = k === 5 ? dx : k === 6 ? dy : 0;
        } else if (up !== "Z") shift = i % 2 === 0 ? dx : dy;
        return shift === 0 ? token : String(r1(value + shift));
      });
      return cmd + moved.join(" ");
    })
    .join(" ");
}

/** The absolute end and control points of a path, for hit testing. */
function pathPoints(d: string): Point[] {
  const out: Point[] = [];
  for (const { cmd, nums } of pathSegments(d)) {
    const up = cmd.toUpperCase();
    if (cmd !== up || !(up in PATH_ARITY) || PATH_ARITY[up] === 0) continue;
    if (up === "H" || up === "V" || up === "A") continue;
    for (let i = 0; i + 1 < nums.length; i += 2)
      out.push({ x: Number(nums[i]), y: Number(nums[i + 1]) });
  }
  return out;
}

/** A copy of the element moved by (dx, dy). Connectors and callouts follow
 * what they point at, so they come back unchanged. */
export function translateElement(
  el: BoardElement,
  dx: number,
  dy: number,
): BoardElement {
  switch (el.type) {
    case "rect":
      return { ...el, x: r1(el.x + dx), y: r1(el.y + dy) };
    case "ellipse":
      return { ...el, cx: r1(el.cx + dx), cy: r1(el.cy + dy) };
    case "line":
      return {
        ...el,
        x1: r1(el.x1 + dx),
        y1: r1(el.y1 + dy),
        x2: r1(el.x2 + dx),
        y2: r1(el.y2 + dy),
      };
    case "path":
      return { ...el, d: translatePath(el.d, dx, dy) };
    case "polygon":
      return {
        ...el,
        points: el.points.map(([x, y]) => [r1(x + dx), r1(y + dy)]),
      };
    case "text":
      return { ...el, x: r1(el.x + dx), y: r1(el.y + dy) };
    default:
      return { ...el };
  }
}

/** The next free `l-<n>`: one more than the largest n among the ids given
 * (pass the board's ids as well, so it never collides). */
export function nextLearnerId(existingIds: Iterable<string>): string {
  let highest = 0;
  for (const id of existingIds) {
    const m = /^l-(\d+)$/.exec(id);
    if (m) highest = Math.max(highest, Number(m[1]));
  }
  return `l-${highest + 1}`;
}

function insidePolygon(x: number, y: number, pts: readonly [number, number][]) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i] as [number, number];
    const [xj, yj] = pts[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}

function polylineDistance(x: number, y: number, pts: readonly Point[]) {
  const first = pts[0];
  if (!first) return Infinity;
  if (pts.length === 1) return Math.hypot(x - first.x, y - first.y);
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i] as Point;
    const b = pts[i + 1] as Point;
    best = Math.min(best, segmentDistance(x, y, a.x, a.y, b.x, b.y));
  }
  return best;
}

/** The estimated box of a text element (the app draws it centred on y). */
function textBox(el: Extract<BoardElement, { type: "text" }>) {
  const size = textSize(el);
  const w = el.text.length * 0.56 * size;
  const h = size * 1.4;
  const x =
    el.anchor === "middle"
      ? el.x - w / 2
      : el.anchor === "end"
        ? el.x - w
        : el.x;
  return { x, y: el.y - h / 2, w, h };
}

function hits(
  el: BoardElement,
  x: number,
  y: number,
  tol: number,
  byId: ReadonlyMap<string, BoardElement>,
): boolean {
  const reach = tol + (el.strokeWidth ?? 1.5) / 2;
  switch (el.type) {
    case "rect":
      return (
        x >= el.x - tol &&
        x <= el.x + el.w + tol &&
        y >= el.y - tol &&
        y <= el.y + el.h + tol
      );
    case "ellipse": {
      const rx = el.rx + tol;
      const ry = el.ry + tol;
      return ((x - el.cx) / rx) ** 2 + ((y - el.cy) / ry) ** 2 <= 1;
    }
    case "line":
      return segmentDistance(x, y, el.x1, el.y1, el.x2, el.y2) <= reach;
    case "path":
      return polylineDistance(x, y, pathPoints(el.d)) <= reach;
    case "polygon": {
      const pts = el.points.map(([px, py]) => ({ x: px, y: py }));
      if (el.closed !== false && insidePolygon(x, y, el.points)) return true;
      const ring = el.closed !== false ? [...pts, ...pts.slice(0, 1)] : pts;
      return polylineDistance(x, y, ring) <= reach;
    }
    case "text": {
      const b = textBox(el);
      return (
        x >= b.x - tol &&
        x <= b.x + b.w + tol &&
        y >= b.y - tol &&
        y <= b.y + b.h + tol
      );
    }
    case "connector": {
      const ends = connectorEnds(el, byId);
      return (
        ends !== undefined &&
        segmentDistance(x, y, ends.x1, ends.y1, ends.x2, ends.y2) <= reach
      );
    }
    default:
      return false;
  }
}

function topmost(
  elements: readonly BoardElement[],
  x: number,
  y: number,
  tolerance: number,
  accept: (el: BoardElement) => boolean,
): string | undefined {
  const byId = new Map(elements.map((e) => [e.id, e]));
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i] as BoardElement;
    if (accept(el) && hits(el, x, y, tolerance, byId)) return el.id;
  }
  return undefined;
}

/** The id of the topmost learner element at (x, y), or undefined. Lines,
 * paths and connectors match by distance to their segments, shapes by area
 * and text by an estimated box; `tolerance` widens every one. Elements
 * of any other author are ignored: the base is locked. */
export function hitTest(
  elements: readonly BoardElement[],
  x: number,
  y: number,
  tolerance: number,
): string | undefined {
  return topmost(elements, x, y, tolerance, (el) => el.author === "learner");
}

/** Like hitTest but over every author, skipping what a connector cannot join
 * (connectors, callouts, and invisible frames). For the connect tool. */
export function hitTestJoinable(
  elements: readonly BoardElement[],
  x: number,
  y: number,
  tolerance: number,
): string | undefined {
  return topmost(
    elements,
    x,
    y,
    tolerance,
    (el) =>
      el.type !== "connector" && el.type !== "callout" && !isInvisible(el),
  );
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";
const COLOURS = ["ink", "red", "blue", "green", "amber", "purple", "teal"];
const SIZES = [
  { name: "thin", width: 1.5 },
  { name: "medium", width: 3 },
  { name: "thick", width: 6 },
];
const TOOLS: { tool: BoardTool; text: string; label: string; key: string }[] = [
  { tool: "select", text: "Select", label: "Select and move", key: "V" },
  { tool: "pen", text: "Pen", label: "Pen", key: "P" },
  { tool: "line", text: "Line", label: "Line", key: "L" },
  { tool: "arrow", text: "Arrow", label: "Arrow", key: "A" },
  { tool: "rect", text: "Box", label: "Rectangle", key: "R" },
  { tool: "ellipse", text: "Oval", label: "Ellipse", key: "E" },
  { tool: "text", text: "Text", label: "Text", key: "T" },
  {
    tool: "connector",
    text: "Connect",
    label: "Connect two elements",
    key: "C",
  },
  { tool: "eraser", text: "Erase", label: "Eraser", key: "X" },
];
const MIN_DRAG = 4;
const PEN_TOLERANCE = 1.5;
let editorCount = 0;

type Draft =
  | { kind: "pen"; points: Point[] }
  | {
      kind: "shape";
      tool: "line" | "arrow" | "rect" | "ellipse";
      a: Point;
      b: Point;
    }
  | { kind: "click"; at: Point }
  | {
      kind: "move";
      id: string;
      start: Point;
      dx: number;
      dy: number;
      moved: boolean;
    };

/** Draws one node tree. Text goes through textContent, attributes through
 * setAttribute, so nothing a learner typed can become markup. */
export function build(node: LessonNode): Element {
  const el =
    node.ns === "svg"
      ? document.createElementNS(SVG_NS, node.tag)
      : document.createElement(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    el.setAttribute(name, value);
  if (node.text !== undefined) el.textContent = node.text;
  for (const child of node.children ?? []) el.appendChild(build(child));
  return el;
}

const svgNode = (
  tag: string,
  attrs: Record<string, string>,
  children?: LessonNode[],
): LessonNode => ({ tag, ns: "svg", attrs, children });

const kindName = (el: BoardElement) => {
  switch (el.type) {
    case "rect":
      return "rectangle";
    case "ellipse":
      return "ellipse";
    case "line":
      return el.arrow && el.arrow !== "none" ? "arrow" : "line";
    case "path":
      return "pen stroke";
    case "polygon":
      return "shape";
    case "connector":
      return "connector";
    default:
      return el.type;
  }
};

export function createBoardEditor(
  host: HTMLElement,
  options: BoardEditorOptions,
): BoardEditor {
  const uid = `board-editor-${++editorCount}`;
  const base: readonly BoardElement[] = options.base.slice();
  const baseVersion = options.baseVersion;
  let els: BoardElement[] = [];
  let undoStack: BoardElement[][] = [];
  let redoStack: BoardElement[][] = [];
  let tool: BoardTool = "pen";
  let colour = "ink";
  let width = 3;
  let selectedId: string | undefined;
  let pendingId: string | undefined;
  let draft: Draft | undefined;
  let activePointer: number | undefined;
  let inputState:
    { input: HTMLInputElement; done: (text: string) => void } | undefined;
  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  let liveFlip = false;

  const ids = () => [...base.map((e) => e.id), ...els.map((e) => e.id)];

  // -- committing ----------------------------------------------------------

  const commit = (next: BoardElement[], say: string): boolean => {
    if (next.length > BOARD_LIMITS.drawingElements) {
      showMessage(
        `The drawing is full (${BOARD_LIMITS.drawingElements} elements). Erase something first.`,
      );
      return false;
    }
    let accepted = next;
    if (next.length > 0) {
      const result = normalizeDrawing(
        { base: baseVersion, elements: next },
        base,
      );
      if (!result.drawing) {
        showMessage("That change cannot be added to the drawing.");
        return false;
      }
      accepted = result.drawing.elements;
    }
    undoStack.push(els);
    redoStack = [];
    els = accepted;
    changed(say);
    return true;
  };

  const changed = (say: string) => {
    if (selectedId && !els.some((e) => e.id === selectedId))
      selectedId = undefined;
    if (pendingId && !ids().includes(pendingId)) pendingId = undefined;
    render();
    announce(say);
    syncButtons();
    options.onChange?.(els.slice());
  };

  const withoutRefs = (removed: Set<string>) => {
    let grew = true;
    while (grew) {
      grew = false;
      for (const el of els)
        if (
          !removed.has(el.id) &&
          (removed.has(el.id.split(".")[0] ?? "") ||
            (el.type === "connector" &&
              (removed.has(el.from) || removed.has(el.to))))
        ) {
          removed.add(el.id);
          grew = true;
        }
    }
    return els.filter((e) => !removed.has(e.id));
  };

  const removeElement = (id: string) => {
    const el = els.find((e) => e.id === id);
    if (!el) return;
    commit(withoutRefs(new Set([id])), `Removed ${kindName(el)}`);
  };

  const add = (el: BoardElement) => {
    const ok = commit([...els, el], `Added ${kindName(el)}`);
    if (ok && tool === "select") selectedId = el.id;
    if (ok) render();
  };

  // -- elements from gestures ----------------------------------------------

  const newId = () => nextLearnerId(ids());

  const shapeElement = (
    t: "line" | "arrow" | "rect" | "ellipse",
    a: Point,
    b: Point,
  ): BoardElement | undefined => {
    const w = Math.abs(b.x - a.x);
    const h = Math.abs(b.y - a.y);
    if (Math.max(w, h) < MIN_DRAG) return undefined;
    const id = newId();
    if (t === "line" || t === "arrow") {
      const line: BoardElement = {
        id,
        type: "line",
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        stroke: colour,
        strokeWidth: width,
        author: "learner",
      };
      if (t === "arrow") line.arrow = "end";
      return line;
    }
    if (t === "rect")
      return {
        id,
        type: "rect",
        x: r1(Math.min(a.x, b.x)),
        y: r1(Math.min(a.y, b.y)),
        w: r1(Math.max(w, 1)),
        h: r1(Math.max(h, 1)),
        stroke: colour,
        fill: colour,
        strokeWidth: width,
        author: "learner",
      };
    return {
      id,
      type: "ellipse",
      cx: r1((a.x + b.x) / 2),
      cy: r1((a.y + b.y) / 2),
      rx: r1(Math.max(w / 2, 0.5)),
      ry: r1(Math.max(h / 2, 0.5)),
      stroke: colour,
      fill: colour,
      strokeWidth: width,
      author: "learner",
    };
  };

  const penElement = (points: readonly Point[]): BoardElement | undefined => {
    const first = points[0];
    if (!first || points.length < 2) return undefined;
    if (!points.some((p) => Math.hypot(p.x - first.x, p.y - first.y) >= 2))
      return undefined;
    let tolerance = PEN_TOLERANCE;
    let d = strokePath(simplifyStroke(points, tolerance));
    while (d.length > BOARD_LIMITS.pathChars && tolerance < 400) {
      tolerance *= 2;
      d = strokePath(simplifyStroke(points, tolerance));
    }
    return {
      id: newId(),
      type: "path",
      d,
      stroke: colour,
      strokeWidth: width,
      author: "learner",
    };
  };

  const clampShift = (el: BoardElement, dx: number, dy: number) => {
    if (el.type === "connector" || el.type === "callout")
      return { dx: 0, dy: 0 };
    const box = elementBox(el, new Map());
    if (!box) return { dx: 0, dy: 0 };
    return {
      dx: r1(Math.max(-40 - box.x, Math.min(1000 - box.x - box.w, dx))),
      dy: r1(Math.max(-40 - box.y, Math.min(640 - box.y - box.h, dy))),
    };
  };

  // -- DOM -----------------------------------------------------------------

  const root = document.createElement("div");
  root.className = "board-editor";
  const toolbar = document.createElement("div");
  toolbar.className = "board-editor-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Drawing tools");
  const stage = document.createElement("div");
  stage.className = "board-editor-stage";
  const canvas = document.createElementNS(SVG_NS, "svg");
  canvas.setAttribute("class", "board-editor-canvas");
  canvas.setAttribute(
    "viewBox",
    `0 0 ${BOARD_CANVAS.width} ${BOARD_CANVAS.height}`,
  );
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", options.label ?? "Drawing canvas");
  canvas.setAttribute("tabindex", "0");
  canvas.style.touchAction = "none";
  const baseLayer = document.createElementNS(SVG_NS, "g");
  baseLayer.setAttribute("class", "board-editor-base");
  baseLayer.setAttribute("pointer-events", "none");
  const learnerLayer = document.createElementNS(SVG_NS, "g");
  learnerLayer.setAttribute("class", "board-editor-learner");
  learnerLayer.setAttribute("pointer-events", "none");
  const overlay = document.createElementNS(SVG_NS, "g");
  overlay.setAttribute("class", "board-editor-overlay");
  overlay.setAttribute("pointer-events", "none");
  canvas.append(baseLayer, learnerLayer, overlay);
  stage.appendChild(canvas);
  const messageEl = document.createElement("div");
  messageEl.className = "board-editor-message";
  messageEl.hidden = true;
  const live = document.createElement("div");
  live.className = "board-editor-live";
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  root.append(toolbar, stage, messageEl, live);

  const announce = (text: string) => {
    liveFlip = !liveFlip;
    live.textContent = liveFlip ? text : `${text}\u00a0`;
  };
  function showMessage(text: string) {
    messageEl.textContent = text;
    messageEl.hidden = false;
    announce(text);
    if (messageTimer) clearTimeout(messageTimer);
    messageTimer = setTimeout(() => {
      messageEl.hidden = true;
    }, 4000);
  }

  const baseTree = boardSvg(base, { uid: `${uid}-base`, title: "Board" });
  for (const child of baseTree.children ?? [])
    if (child.tag === "defs" || child.tag === "g")
      baseLayer.appendChild(build(child));

  // -- rendering -----------------------------------------------------------

  const viewElements = (): BoardElement[] => {
    const view = els.slice();
    if (!draft) return view;
    if (draft.kind === "move") {
      const { id, dx, dy } = draft;
      return view.map((e) => (e.id === id ? translateElement(e, dx, dy) : e));
    }
    const extra =
      draft.kind === "pen"
        ? penElement(draft.points)
        : draft.kind === "shape"
          ? shapeElement(draft.tool, draft.a, draft.b)
          : undefined;
    if (extra) view.push(extra);
    return view;
  };

  function render() {
    const view = viewElements();
    const tree = boardSvg([...base, ...view], {
      uid: `${uid}-learner`,
      title: "Learner drawing",
    });
    const kids = tree.children ?? [];
    const group = kids.find((c) => c.tag === "g");
    const mine = (group?.children ?? []).filter(
      (c) => Number(c.attrs?.["data-board-index"]) >= base.length,
    );
    const defs = kids.find((c) => c.tag === "defs");
    learnerLayer.replaceChildren(
      ...(defs ? [build(defs)] : []),
      build(svgNode("g", { class: "board-els" }, mine)),
    );
    const byId = new Map([...base, ...view].map((e) => [e.id, e]));
    const outlines: LessonNode[] = [];
    for (const [id, cls] of [
      [selectedId, "board-editor-selection"],
      [pendingId, "board-editor-pending"],
    ] as const) {
      const el = id ? byId.get(id) : undefined;
      const box = el ? elementBox(el, byId) : undefined;
      if (!box) continue;
      outlines.push(
        svgNode("rect", {
          class: cls,
          x: String(r1(box.x - 5)),
          y: String(r1(box.y - 5)),
          width: String(r1(box.w + 10)),
          height: String(r1(box.h + 10)),
          rx: "4",
        }),
      );
    }
    overlay.replaceChildren(...outlines.map(build));
  }

  // -- text input ----------------------------------------------------------

  function finishInput(commitIt: boolean) {
    const state = inputState;
    if (!state) return;
    inputState = undefined;
    const value = state.input.value.trim();
    state.input.remove();
    if (commitIt) state.done(value);
  }

  function openInput(
    at: Point,
    initial: string,
    maxLength: number,
    name: string,
    done: (text: string) => void,
  ) {
    finishInput(true);
    const input = document.createElement("input");
    input.type = "text";
    input.className = "board-editor-input";
    input.maxLength = maxLength;
    input.setAttribute("aria-label", name);
    input.value = initial;
    input.style.left = `${(at.x / BOARD_CANVAS.width) * 100}%`;
    input.style.top = `${(at.y / BOARD_CANVAS.height) * 100}%`;
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finishInput(true);
        canvas.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        finishInput(false);
        canvas.focus();
      }
    });
    input.addEventListener("blur", () => finishInput(true));
    stage.appendChild(input);
    inputState = { input, done };
    input.focus();
  }

  const labelable = (el: BoardElement | undefined) =>
    el !== undefined &&
    (el.type === "rect" || el.type === "ellipse" || el.type === "line");

  const editLabel = (id: string) => {
    const el = els.find((e) => e.id === id);
    if (!el || !labelable(el)) return;
    const box = elementBox(el, new Map());
    const at = box
      ? { x: box.x + box.w / 2, y: box.y + box.h / 2 }
      : { x: 0, y: 0 };
    const current = "label" in el && el.label ? el.label : "";
    openInput(
      clampPoint(at.x, at.y),
      current,
      BOARD_LIMITS.labelChars,
      "Label",
      (text) => {
        if (text === current) return;
        const next = els.map((e) => {
          if (e.id !== id) return e;
          const copy = { ...e } as BoardElement & { label?: string };
          if (text) copy.label = text;
          else delete copy.label;
          return copy as BoardElement;
        });
        commit(next, text ? `Labelled ${kindName(el)}` : `Removed label`);
      },
    );
  };

  const placeText = (at: Point) =>
    openInput(at, "", BOARD_LIMITS.textChars, "Text", (text) => {
      if (!text) return;
      add({
        id: newId(),
        type: "text",
        x: at.x,
        y: at.y,
        text,
        size: "m",
        color: colour,
        author: "learner",
      });
    });

  // -- pointer -------------------------------------------------------------

  const toPoint = (e: MouseEvent): Point => {
    const ctm = canvas.getScreenCTM();
    if (ctm) {
      const pt = canvas.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const mapped = pt.matrixTransform(ctm.inverse());
      return clampPoint(mapped.x, mapped.y);
    }
    const rect = canvas.getBoundingClientRect();
    return clampPoint(
      ((e.clientX - rect.left) / (rect.width || 1)) * BOARD_CANVAS.width,
      ((e.clientY - rect.top) / (rect.height || 1)) * BOARD_CANVAS.height,
    );
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (activePointer !== undefined) return;
    finishInput(true);
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    const p = toPoint(e);
    const tol = e.pointerType === "touch" ? 14 : 7;
    const startGesture = (next: Draft) => {
      draft = next;
      activePointer = e.pointerId;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic pointer cannot be captured */
      }
    };
    switch (tool) {
      case "pen":
        startGesture({ kind: "pen", points: [p] });
        break;
      case "line":
      case "arrow":
      case "rect":
      case "ellipse":
        startGesture({ kind: "shape", tool, a: p, b: p });
        break;
      case "text":
        startGesture({ kind: "click", at: p });
        break;
      case "select": {
        selectedId = hitTest(els, p.x, p.y, tol);
        if (selectedId)
          startGesture({
            kind: "move",
            id: selectedId,
            start: p,
            dx: 0,
            dy: 0,
            moved: false,
          });
        render();
        break;
      }
      case "eraser": {
        const id = hitTest(els, p.x, p.y, tol);
        if (id) removeElement(id);
        break;
      }
      case "connector": {
        const id = hitTestJoinable([...base, ...els], p.x, p.y, tol);
        if (!id) {
          pendingId = undefined;
        } else if (!pendingId) {
          pendingId = id;
          announce("Now choose the element to connect to");
        } else if (id !== pendingId) {
          const from = pendingId;
          pendingId = undefined;
          add({
            id: newId(),
            type: "connector",
            from,
            to: id,
            arrow: "end",
            stroke: colour,
            strokeWidth: width,
            author: "learner",
          });
        }
        render();
        break;
      }
    }
  };

  const onMove = (e: PointerEvent) => {
    if (!draft || e.pointerId !== activePointer) return;
    const p = toPoint(e);
    if (draft.kind === "pen") {
      const last = draft.points[draft.points.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 0.5)
        draft.points.push(p);
    } else if (draft.kind === "shape") draft.b = p;
    else if (draft.kind === "move") {
      const movingId = draft.id;
      const el = els.find((x) => x.id === movingId);
      if (!el) return;
      const raw = { dx: p.x - draft.start.x, dy: p.y - draft.start.y };
      if (!draft.moved && Math.hypot(raw.dx, raw.dy) < 3) return;
      const shift = clampShift(el, raw.dx, raw.dy);
      draft.moved = shift.dx !== 0 || shift.dy !== 0;
      draft.dx = shift.dx;
      draft.dy = shift.dy;
    } else return;
    render();
  };

  const endGesture = (e: PointerEvent, cancelled: boolean) => {
    if (!draft || e.pointerId !== activePointer) return;
    const done = draft;
    draft = undefined;
    activePointer = undefined;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    if (!cancelled) {
      if (done.kind === "pen") {
        const el = penElement(done.points);
        if (el) add(el);
      } else if (done.kind === "shape") {
        const el = shapeElement(done.tool, done.a, done.b);
        if (el) add(el);
      } else if (done.kind === "click") placeText(done.at);
      else if (done.kind === "move" && done.moved) {
        const { id, dx, dy } = done;
        const el = els.find((x) => x.id === id);
        if (el)
          commit(
            els.map((x) => (x.id === id ? translateElement(x, dx, dy) : x)),
            `Moved ${kindName(el)}`,
          );
      }
    }
    render();
  };

  // -- history -------------------------------------------------------------

  const undo = () => {
    const previous = undoStack.pop();
    if (!previous) return;
    redoStack.push(els);
    els = previous;
    changed("Undid the last change");
  };
  const redo = () => {
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push(els);
    els = next;
    changed("Redid the change");
  };
  const clear = () => {
    if (els.length === 0) return;
    commit([], "Cleared the drawing");
  };

  // -- toolbar -------------------------------------------------------------

  const group = (name: string) => {
    const g = document.createElement("div");
    g.className = "board-editor-group";
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", name);
    toolbar.appendChild(g);
    return g;
  };
  const button = (
    parent: HTMLElement,
    cls: string,
    text: string,
    label: string,
    title: string,
    onClick: () => void,
  ) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `board-editor-button ${cls}`;
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.title = title;
    b.addEventListener("click", () => {
      onClick();
    });
    parent.appendChild(b);
    return b;
  };

  const toolButtons = new Map<BoardTool, HTMLButtonElement>();
  const toolsGroup = group("Tools");
  for (const t of TOOLS)
    toolButtons.set(
      t.tool,
      button(
        toolsGroup,
        "board-editor-tool",
        t.text,
        t.label,
        `${t.label} (${t.key})`,
        () => setTool(t.tool),
      ),
    );
  const colourButtons = new Map<string, HTMLButtonElement>();
  const colourGroup = group("Colour");
  for (const c of COLOURS) {
    const name = c[0]?.toUpperCase() + c.slice(1);
    colourButtons.set(
      c,
      button(
        colourGroup,
        `board-editor-swatch board-editor-swatch-${c}`,
        "",
        `Colour ${c}`,
        name,
        () => {
          colour = c;
          syncButtons();
        },
      ),
    );
  }
  const sizeButtons = new Map<number, HTMLButtonElement>();
  const sizeGroup = group("Stroke size");
  for (const s of SIZES)
    sizeButtons.set(
      s.width,
      button(
        sizeGroup,
        `board-editor-size board-editor-size-${s.name}`,
        "",
        `Stroke ${s.name}`,
        `${s.name[0]?.toUpperCase()}${s.name.slice(1)} stroke`,
        () => {
          width = s.width;
          syncButtons();
        },
      ),
    );
  const historyGroup = group("History");
  const undoButton = button(
    historyGroup,
    "board-editor-undo",
    "Undo",
    "Undo",
    "Undo (Cmd/Ctrl+Z)",
    undo,
  );
  const redoButton = button(
    historyGroup,
    "board-editor-redo",
    "Redo",
    "Redo",
    "Redo (Shift+Cmd/Ctrl+Z)",
    redo,
  );
  const clearButton = button(
    historyGroup,
    "board-editor-clear",
    "Clear",
    "Clear the drawing",
    "Clear the drawing (undoable)",
    clear,
  );

  function syncButtons() {
    for (const [t, b] of toolButtons)
      b.setAttribute("aria-pressed", String(t === tool));
    for (const [c, b] of colourButtons)
      b.setAttribute("aria-pressed", String(c === colour));
    for (const [w, b] of sizeButtons)
      b.setAttribute("aria-pressed", String(w === width));
    undoButton.setAttribute("aria-disabled", String(undoStack.length === 0));
    redoButton.setAttribute("aria-disabled", String(redoStack.length === 0));
    clearButton.setAttribute("aria-disabled", String(els.length === 0));
    canvas.setAttribute(
      "class",
      `board-editor-canvas board-editor-tool-${tool}`,
    );
  }

  function setTool(next: BoardTool) {
    finishInput(true);
    draft = undefined;
    activePointer = undefined;
    pendingId = undefined;
    if (next !== "select") selectedId = undefined;
    tool = next;
    syncButtons();
    render();
  }

  // -- keyboard ------------------------------------------------------------

  const KEYS = new Map<string, BoardTool>(
    TOOLS.map((t) => [t.key.toLowerCase(), t.tool]),
  );

  const onKey = (e: KeyboardEvent) => {
    const target = e.target as Element | null;
    if (inputState || target?.tagName === "INPUT") return;
    const key = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey) {
      if (e.altKey) return;
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (key === "y") {
        e.preventDefault();
        redo();
      }
      return;
    }
    if (e.altKey) return;
    if (key === "delete" || key === "backspace") {
      if (selectedId) {
        e.preventDefault();
        removeElement(selectedId);
      }
      return;
    }
    if (key === "escape") {
      draft = undefined;
      activePointer = undefined;
      pendingId = undefined;
      selectedId = undefined;
      render();
      return;
    }
    if (key.startsWith("arrow") && selectedId) {
      const step = e.shiftKey ? 10 : 1;
      const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
      const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
      const el = els.find((x) => x.id === selectedId);
      if (!el) return;
      e.preventDefault();
      const shift = clampShift(el, dx, dy);
      if (shift.dx === 0 && shift.dy === 0) return;
      commit(
        els.map((x) =>
          x.id === el.id ? translateElement(x, shift.dx, shift.dy) : x,
        ),
        `Moved ${kindName(el)}`,
      );
      return;
    }
    if (key === "enter" && selectedId && target?.tagName !== "BUTTON") {
      e.preventDefault();
      editLabel(selectedId);
      return;
    }
    const mapped = KEYS.get(key);
    if (mapped) {
      e.preventDefault();
      setTool(mapped);
    }
  };

  const onDouble = (e: MouseEvent) => {
    const p = toPoint(e);
    const id = hitTest(els, p.x, p.y, 7);
    const el = els.find((x) => x.id === id);
    if (!id || !labelable(el)) return;
    e.preventDefault();
    selectedId = id;
    render();
    editLabel(id);
  };

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", (e) => endGesture(e, false));
  canvas.addEventListener("pointercancel", (e) => endGesture(e, true));
  canvas.addEventListener("dblclick", onDouble);
  root.addEventListener("keydown", onKey);

  // -- start ---------------------------------------------------------------

  const seed: BoardElement[] = [];
  for (const el of options.initial ?? []) {
    if (seed.length >= BOARD_LIMITS.drawingElements) break;
    const candidate = [...seed, { ...el, author: "learner" } as BoardElement];
    const result = normalizeDrawing(
      { base: baseVersion, elements: candidate },
      base,
    );
    if (result.drawing) seed.splice(0, seed.length, ...result.drawing.elements);
  }
  els = seed;
  host.appendChild(root);
  syncButtons();
  render();

  return {
    root,
    elements: () => els.slice(),
    drawing: () => {
      if (els.length === 0) return undefined;
      return normalizeDrawing({ base: baseVersion, elements: els }, base)
        .drawing;
    },
    setTool,
    undo,
    redo,
    clear,
    focus: () => canvas.focus(),
    destroy: () => {
      finishInput(false);
      if (messageTimer) clearTimeout(messageTimer);
      root.remove();
    },
  };
}
