/**
 * The drawing board's shared schema (docs/BOARD.md). Drawings are data, never
 * markup: nothing here can carry HTML, a URL or a style.
 */
export type BoardAuthor = "tutor" | "question" | "learner";
/** A palette name, "none", or a literal #rrggbb. */
export type BoardColor = string;
export type BoardArrow = "none" | "end" | "start" | "both";

interface BoardBase {
  id: string;
  step?: number;
  emphasis?: "highlight" | "dim" | "cross";
  fill?: BoardColor;
  stroke?: BoardColor;
  strokeWidth?: number;
  dash?: boolean;
  opacity?: number;
}
export interface BoardRect extends BoardBase {
  type: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  rx?: number;
  label?: string;
}
export interface BoardEllipse extends BoardBase {
  type: "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  label?: string;
}
export interface BoardLine extends BoardBase {
  type: "line";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  arrow?: BoardArrow;
  label?: string;
}
export interface BoardPath extends BoardBase {
  type: "path";
  d: string;
  arrow?: BoardArrow;
}
export interface BoardPolygon extends BoardBase {
  type: "polygon";
  points: [number, number][];
  closed?: boolean;
  label?: string;
}
export interface BoardText extends BoardBase {
  type: "text";
  x: number;
  y: number;
  text: string;
  size?: "s" | "m" | "l";
  anchor?: "start" | "middle" | "end";
  bold?: boolean;
  color?: BoardColor;
}
export interface BoardConnector extends BoardBase {
  type: "connector";
  from: string;
  to: string;
  label?: string;
  arrow?: BoardArrow;
  curve?: number;
}
export interface BoardCallout extends BoardBase {
  type: "callout";
  target: string;
  text: string;
}
type Shapes =
  | BoardRect
  | BoardEllipse
  | BoardLine
  | BoardPath
  | BoardPolygon
  | BoardText
  | BoardConnector
  | BoardCallout;
/** An element on a board; `author` is set by the app. */
export type BoardElement = Shapes & { author: BoardAuthor };
/** An element as a change carries it: no author yet. */
export type BoardNewElement = Shapes;

export type BoardOp =
  | { op: "add"; elements: BoardNewElement[] }
  | { op: "update"; id: string; set: Record<string, unknown> }
  | { op: "remove"; ids: string[] }
  | { op: "clear" }
  | {
      op: "sequence";
      id: string;
      parties: { id: string; label: string }[];
      messages: {
        id?: string;
        from: string;
        to: string;
        label?: string;
        style?: "solid" | "dashed" | "blocked";
      }[];
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      /** Set by the app: labels size the boxes (absent on older saved ops). */
      layout?: 2;
    }
  | {
      op: "boxes";
      id: string;
      nodes: {
        id: string;
        label: string;
        col: number;
        row: number;
        tone?: "plain" | "accent" | "good" | "bad";
      }[];
      edges: { from: string; to: string; label?: string }[];
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      /** Set by the app: labels size the boxes (absent on older saved ops). */
      layout?: 2;
    }
  | {
      /** Values on one scale: the app turns each value into a position. */
      op: "bars";
      id: string;
      /** Empty when the op is a number line of marks alone. */
      rows: {
        id: string;
        label: string;
        spans: {
          id?: string;
          start: number;
          end: number;
          label?: string;
          tone?: "plain" | "accent" | "good" | "bad";
        }[];
      }[];
      axis?: { from?: number; to?: number; step?: number; label?: string };
      marks?: {
        at: number;
        label?: string;
        tone?: "plain" | "accent" | "good" | "bad";
      }[];
      x?: number;
      y?: number;
      w?: number;
      h?: number;
    };
export interface BoardChange {
  ops: BoardOp[];
  summary?: string;
}
export interface BoardChangeRecord {
  version: number;
  source: "question" | "tutor";
  messageId?: string;
  summary?: string;
  ops: BoardOp[];
}
export interface BoardDrawing {
  /** The board version drawn over; -1 for a blank canvas. */
  base: number;
  elements: BoardElement[];
}
export interface BoardBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const BOARD_CANVAS: Readonly<{ width: 960; height: 600 }>;
export const BOARD_LIMITS: Readonly<{
  opsPerChange: number;
  boardElements: number;
  drawingElements: number;
  serializedChars: number;
  pathChars: number;
  labelChars: number;
  textChars: number;
  summaryChars: number;
  polygonPoints: number;
  steps: number;
  sequenceParties: readonly [number, number];
  sequenceMessages: readonly [number, number];
  boxNodes: number;
  boxEdges: number;
  barRows: number;
  barSpans: number;
  barMarks: number;
  barTicks: number;
}>;
export const BOARD_COLORS: readonly string[];
export const BOARD_ID: RegExp;
export const BOARD_FORMAT: string;
/** The ops a figure drawn on a fresh board by one change may use. */
export const FIGURE_OPS: readonly ["add", "sequence", "boxes", "bars"];

/** A figure drawn from nothing (an empty board, or after a clear) that
 * reaches a little past the canvas, or into the 8-unit margin inside it, comes
 * back moved in or shrunk slightly to fit; `fit: false` leaves it as drawn. */
export function normalizeChange(
  raw: unknown,
  currentElements: readonly BoardElement[],
  options: {
    author: "question" | "tutor";
    allowedOps?: readonly string[];
    fit?: boolean;
    /** Replaying a saved change: its sequence and boxes ops keep the macro
     * layout they were saved with instead of being stamped with the current
     * one. */
    replay?: boolean;
  },
): { change: BoardChange | undefined; problems: string[] };
export function applyChange(
  elements: readonly BoardElement[],
  change: BoardChange,
  author: BoardAuthor,
): BoardElement[];
export function sceneAt(
  records: readonly BoardChangeRecord[],
  version?: number,
): BoardElement[];
export function normalizeDrawing(
  raw: unknown,
  baseElements: readonly BoardElement[],
): { drawing: BoardDrawing | undefined; problems: string[] };
export function describeDrawing(
  drawing: BoardDrawing,
  baseElements: readonly BoardElement[],
): string;
export function describeBoard(
  elements: readonly BoardElement[],
): Record<string, unknown>[];

/** Parses path data strictly; points are absolute end and control points. */
export function parsePath(d: string):
  | { ok: false; error: string }
  | {
      ok: true;
      points: { x: number; y: number }[];
      start: { x: number; y: number };
      end: { x: number; y: number };
      closed: boolean;
    };
export function textSize(el: { size?: "s" | "m" | "l" }): number;
/** The box of an element with its own shape; connectors span their ends. */
export function elementBox(
  el: BoardElement,
  byId: ReadonlyMap<string, BoardElement>,
): BoardBox | undefined;
export function edgePoint(
  el: BoardElement,
  box: BoardBox,
  tx: number,
  ty: number,
): { x: number; y: number };
export function connectorEnds(
  el: BoardConnector,
  byId: ReadonlyMap<string, BoardElement>,
): { x1: number; y1: number; x2: number; y2: number } | undefined;
/** A connector's drawn route: its two ends and, when it curves, the
 * quadratic control point. */
export interface BoardRoute {
  a: { x: number; y: number };
  b: { x: number; y: number };
  k?: { x: number; y: number };
}
/** Where a connector's label (w by h) is centred: beside its route, clear of
 * every shape and text when there is room (the two shapes it joins too). */
export function connectorLabelCentre(
  el: BoardConnector,
  byId: ReadonlyMap<string, BoardElement>,
  route: BoardRoute,
  w: number,
  h: number,
  placed?: readonly BoardBox[],
): { x: number; y: number } | undefined;
/** True for an element with nothing to see (a sequence diagram's frame). */
export function isInvisible(el: BoardElement): boolean;
export function expandBoxes(
  op: Extract<BoardOp, { op: "boxes" }>,
): BoardNewElement[];

/** One soft layout problem in an authored figure. `drop` names the free text
 * elements whose removal fixes it (never a shape). */
export interface BoardLintProblem {
  rule:
    | "text-overlap"
    | "off-canvas"
    | "label-overflow"
    | "edge-through"
    | "label-on-shape"
    | "label-on-edge"
    | "hand-scale";
  message: string;
  ids: string[];
  drop: string[];
}
/** A soft layout check: text crossing text or a shape's label, anything
 * outside the canvas, a label longer than its shape holds. */
export function lintBoard(
  elements: readonly BoardElement[],
): BoardLintProblem[];
/** The change without the free text elements `ids`; unchanged when that would
 * empty the figure. */
export function changeWithout(
  change: BoardChange,
  ids: readonly string[],
): BoardChange;
