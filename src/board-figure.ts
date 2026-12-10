/**
 * Pure board geometry and node trees: element boxes, connector end points,
 * callout placement and the SVG figure. No DOM access, so node can test it.
 * Every string a model or learner wrote leaves here as `text` on a node, never
 * as an attribute: attribute values are class names, numbers, indices, ids
 * built from the caller's uid, validated `#rrggbb` colours and validated path
 * data.
 */
import {
  BOARD_CANVAS,
  BOARD_COLORS,
  connectorEnds,
  connectorLabelCentre,
  edgePoint,
  elementBox as schemaElementBox,
  isInvisible,
  parsePath,
  textSize,
} from "../scripts/lib/board-schema.mjs";
import type { BoardBox, BoardElement } from "../scripts/lib/board-schema.mjs";
import { n, s, wrapLabel } from "./lesson-figures";
import type { LessonNode } from "./lesson-figures";

/** Palette name -> the class suffix used by board.css. */
export const BOARD_PALETTE: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(BOARD_COLORS.map((name) => [name, name])),
);

const HEX = /^#[0-9a-f]{6}$/;
const TYPES = [
  "rect",
  "ellipse",
  "line",
  "path",
  "polygon",
  "text",
  "connector",
  "callout",
];
const AUTHORS = ["tutor", "question", "learner"];

const FONT = 14;
const CHAR_W = 0.56 * FONT;
const LINE_H = 16;
const DISTANCES = [16, 48, 96];
/** Half the size of the cross drawn on a line, connector or path. */
const CROSS_HALF = 7;

/** A number as an attribute value: short, finite, no exponent. */
const num = (value: number) =>
  String(Math.round((Number.isFinite(value) ? value : 0) * 100) / 100);

/** The element's box, or undefined when the element is malformed (a saved
 * drawing is not re-validated, and one bad element must not stop a board). */
const elementBox: typeof schemaElementBox = (el, byId) => {
  try {
    return schemaElementBox(el, byId);
  } catch {
    return undefined;
  }
};

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface LabelLayout {
  lines: string[];
  /** Centre of the label block. */
  x: number;
  y: number;
  box: BoardBox;
}
export interface ConnectorLayout {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** A quadratic path when the connector curves. */
  d?: string;
  /** Midpoint of the drawn connector. */
  mx: number;
  my: number;
}
export interface CalloutLayout {
  /** The text's anchor point, vertical middle. The text is anchored on the
   * side facing its target, so the edge the leader meets is where the text
   * really ends (the estimated width runs wider than most drawn text). */
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  box: BoardBox;
  leader: { x1: number; y1: number; x2: number; y2: number };
}
export interface ItemLayout {
  index: number;
  element: BoardElement;
  box?: BoardBox;
  label?: LabelLayout;
  connector?: ConnectorLayout;
  callout?: CalloutLayout;
}
export interface BoardLayout {
  items: ItemLayout[];
}

const overlapArea = (a: BoardBox, b: BoardBox) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

const labelBlock = (lines: string[], x: number, y: number): LabelLayout => {
  const w = Math.max(...lines.map((l) => l.length), 1) * CHAR_W;
  const h = lines.length * LINE_H;
  return { lines, x, y, box: { x: x - w / 2, y: y - h / 2, w, h } };
};

/** Estimated text box for a callout candidate. */
function candidates(target: BoardBox, tw: number, th: number, d: number) {
  const cx = target.x + target.w / 2;
  const cy = target.y + target.h / 2;
  const right = target.x + target.w + d;
  const left = target.x - d - tw;
  const top = target.y - d - th;
  const bottom = target.y + target.h + d;
  const at = (x: number, y: number): BoardBox => ({ x, y, w: tw, h: th });
  return [
    at(right, cy - th / 2),
    at(left, cy - th / 2),
    at(cx - tw / 2, top),
    at(cx - tw / 2, bottom),
    at(right, top),
    at(left, top),
    at(right, bottom),
    at(left, bottom),
  ];
}

/** How far a callout keeps from the canvas edge. */
const CALLOUT_MARGIN = 8;
/** Points sampled along each arrow or line a callout must not cover, and the
 * cost of covering one. */
const ROUTE_SAMPLES = 32;
const ROUTE_COST = 60;
/** Share of a callout's estimated width its drawn text surely covers. */
const CALLOUT_SURE_W = 0.75;

/** Each candidate, followed by the same box slid inside `room` when it
 * reaches past it (a note above a box at the canvas edge moves along, not
 * off the canvas). */
function withinRoom(list: BoardBox[], room: BoardBox): BoardBox[] {
  const out: BoardBox[] = [];
  for (const b of list) {
    out.push(b);
    const x = Math.max(room.x, Math.min(b.x, room.x + room.w - b.w));
    const y = Math.max(room.y, Math.min(b.y, room.y + room.h - b.h));
    if (x !== b.x || y !== b.y) out.push({ ...b, x, y });
  }
  return out;
}

/** The point of the segment nearest to (px, py). */
function nearestOnSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  px: number,
  py: number,
) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return { x: x1 + dx * t, y: y1 + dy * t };
}

/** A connector end on a line element attaches at the nearest point of that
 * segment to the other end's centre, not at the edge of its bounding box.
 * Changes `ends` in place. */
function attachToLines(
  el: Extract<BoardElement, { type: "connector" }>,
  byId: ReadonlyMap<string, BoardElement>,
  ends: { x1: number; y1: number; x2: number; y2: number },
) {
  const a = byId.get(el.from);
  const b = byId.get(el.to);
  if (!a || !b) return;
  const ba = elementBox(a, byId);
  const bb = elementBox(b, byId);
  if (!ba || !bb) return;
  const ac = { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 };
  const bc = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
  if (a.type === "line") {
    const p = nearestOnSegment(a.x1, a.y1, a.x2, a.y2, bc.x, bc.y);
    ends.x1 = p.x;
    ends.y1 = p.y;
  }
  if (b.type === "line") {
    const q = nearestOnSegment(b.x1, b.y1, b.x2, b.y2, ac.x, ac.y);
    ends.x2 = q.x;
    ends.y2 = q.y;
  }
}

/** Relative luminance (0-1) of a #rrggbb colour. */
function luminance(hex: string) {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Resolves every element to numbers: boxes, connector ends, label blocks and
 * callout positions. Items line up with `elements` by index. */
export function layoutBoard(elements: readonly BoardElement[]): BoardLayout {
  const byId = new Map<string, BoardElement>();
  for (const el of elements) if (!byId.has(el.id)) byId.set(el.id, el);
  const items: ItemLayout[] = elements.map((element, index) => ({
    index,
    element,
    box: elementBox(element, byId),
  }));
  const placedText: BoardBox[] = [];
  // Labels of lines and connectors so far, which a later connector's label
  // keeps clear of (the lint places them the same way).
  const routeLabels: BoardBox[] = [];
  for (const item of items) {
    const el = item.element;
    const box = item.box;
    if (el.type === "connector") {
      const ends = connectorEnds(el, byId);
      if (!ends) continue;
      attachToLines(el, byId, ends);
      const mx0 = (ends.x1 + ends.x2) / 2;
      const my0 = (ends.y1 + ends.y2) / 2;
      const dx = ends.x2 - ends.x1;
      const dy = ends.y2 - ends.y1;
      const len = Math.hypot(dx, dy) || 1;
      const curve = el.curve ?? 0;
      const layout: ConnectorLayout = { ...ends, mx: mx0, my: my0 };
      const nx = -dy / len;
      const ny = dx / len;
      let control: { x: number; y: number } | undefined;
      if (curve !== 0) {
        const kx = mx0 + nx * curve * len * 0.4;
        const ky = my0 + ny * curve * len * 0.4;
        control = { x: kx, y: ky };
        layout.d = `M ${num(ends.x1)} ${num(ends.y1)} Q ${num(kx)} ${num(ky)} ${num(ends.x2)} ${num(ends.y2)}`;
        layout.mx = 0.25 * ends.x1 + 0.5 * kx + 0.25 * ends.x2;
        layout.my = 0.25 * ends.y1 + 0.5 * ky + 0.25 * ends.y2;
      }
      item.connector = layout;
      item.box = {
        x: Math.min(ends.x1, ends.x2),
        y: Math.min(ends.y1, ends.y2),
        w: Math.abs(dx),
        h: Math.abs(dy),
      };
      if (el.label) {
        const lines = wrapLabel(el.label, 24, 2);
        const centre = connectorLabelCentre(
          el,
          byId,
          {
            a: { x: ends.x1, y: ends.y1 },
            b: { x: ends.x2, y: ends.y2 },
            k: control,
          },
          Math.max(...lines.map((l) => l.length), 1) * CHAR_W,
          lines.length * LINE_H,
          routeLabels,
        );
        item.label = labelBlock(
          lines,
          centre?.x ?? layout.mx,
          centre?.y ?? layout.my,
        );
        placedText.push(item.label.box);
        routeLabels.push(item.label.box);
      }
      continue;
    }
    if (!box) continue;
    if (el.type === "line" && el.label) {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      const len = Math.hypot(dx, dy) || 1;
      let nx = -dy / len;
      let ny = dx / len;
      if (ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const lines = wrapLabel(el.label, 24, 2);
      const lift = 10 + (lines.length * LINE_H) / 2;
      item.label = labelBlock(
        lines,
        (el.x1 + el.x2) / 2 + nx * lift,
        (el.y1 + el.y2) / 2 + ny * lift,
      );
      placedText.push(item.label.box);
      routeLabels.push(item.label.box);
    } else if (
      (el.type === "rect" || el.type === "ellipse" || el.type === "polygon") &&
      el.label
    ) {
      const room = el.type === "rect" ? box.w - 12 : box.w * 0.7;
      const chars = Math.max(1, Math.floor(room / CHAR_W));
      const rows = Math.max(1, Math.floor((box.h - 8) / LINE_H));
      item.label = labelBlock(
        wrapLabel(el.label, chars, rows),
        box.x + box.w / 2,
        box.y + box.h / 2,
      );
    } else if (el.type === "text") placedText.push(box);
  }
  // Callouts last, so they see every other box and label.
  const obstacles = items
    .filter(
      (i) =>
        i.box &&
        i.element.type !== "callout" &&
        i.element.type !== "connector" &&
        i.element.type !== "line" &&
        !isInvisible(i.element),
    )
    .map((i) => i.box as BoardBox);
  // Arrows and lines a callout must not sit on, as points along each.
  const routePoints: { x: number; y: number }[] = [];
  for (const i of items) {
    const ends =
      i.connector ??
      (i.element.type === "line" && !isInvisible(i.element)
        ? i.element
        : undefined);
    if (!ends) continue;
    for (let k = 0; k <= ROUTE_SAMPLES; k++) {
      const t = k / ROUTE_SAMPLES;
      routePoints.push({
        x: ends.x1 + (ends.x2 - ends.x1) * t,
        y: ends.y1 + (ends.y2 - ends.y1) * t,
      });
    }
  }
  // A callout keeps a margin from the canvas edge.
  const room: BoardBox = {
    x: CALLOUT_MARGIN,
    y: CALLOUT_MARGIN,
    w: BOARD_CANVAS.width - 2 * CALLOUT_MARGIN,
    h: BOARD_CANVAS.height - 2 * CALLOUT_MARGIN,
  };
  for (const item of items) {
    const el = item.element;
    if (el.type !== "callout") continue;
    const target = items.find((i) => i.element.id === el.target);
    const tbox = target?.box;
    if (!target || !tbox) continue;
    const tw =
      Math.max(typeof el.text === "string" ? el.text.length : 1, 1) * CHAR_W;
    const th = FONT * 1.25;
    let best: BoardBox | undefined;
    let bestScore = Infinity;
    search: for (const d of DISTANCES) {
      for (const cand of withinRoom(candidates(tbox, tw, th, d), room)) {
        let score = tw * th - overlapArea(cand, room);
        for (const o of obstacles) score += overlapArea(cand, o);
        for (const t of placedText) score += overlapArea(cand, t);
        for (const p of routePoints)
          if (
            p.x > cand.x - 3 &&
            p.x < cand.x + cand.w + 3 &&
            p.y > cand.y - 3 &&
            p.y < cand.y + cand.h + 3
          )
            score += ROUTE_COST;
        if (score < bestScore) {
          best = cand;
          bestScore = score;
        }
        if (score < 0.5) break search;
      }
    }
    if (!best) continue;
    placedText.push(best);
    // Text left of its target ends at the box's right edge, text right of it
    // starts at the left edge, text above or below is centred: the edge
    // facing the target is where the drawn text really is.
    const anchor =
      best.x + best.w <= tbox.x
        ? "end"
        : best.x >= tbox.x + tbox.w
          ? "start"
          : "middle";
    // The estimated width runs wider than most drawn text, so the leader
    // aims inside the part of the box the text surely covers, at the point
    // nearest the target's centre, and starts on the target's edge facing it.
    const sure = CALLOUT_SURE_W * best.w;
    const sureX =
      anchor === "end"
        ? best.x + best.w - sure
        : anchor === "middle"
          ? best.x + (best.w - sure) / 2
          : best.x;
    const tcx = tbox.x + tbox.w / 2;
    const tcy = tbox.y + tbox.h / 2;
    const endX = Math.max(sureX, Math.min(tcx, sureX + sure));
    const endY = Math.max(best.y, Math.min(tcy, best.y + best.h));
    const start = edgePoint(target.element, tbox, endX, endY);
    item.box = best;
    item.callout = {
      x:
        anchor === "end"
          ? best.x + best.w
          : anchor === "middle"
            ? best.x + best.w / 2
            : best.x,
      y: best.y + best.h / 2,
      anchor,
      box: best,
      leader: { x1: start.x, y1: start.y, x2: endX, y2: endY },
    };
  }
  return { items };
}

// ---------------------------------------------------------------------------
// The figure
// ---------------------------------------------------------------------------

export interface BoardSvgOptions {
  /** Makes the marker id unique on the page. */
  uid: string;
  /** Hides elements whose step is greater. Elements without a step show. */
  step?: number;
  interactive?: boolean;
  highlightIds?: readonly string[];
  title: string;
  desc?: string;
  /** Opt-in: an element's nodes made by the caller instead of as plain SVG
   * (the live class's scratch board, drawn by the tutor's hand:
   * src/board-ink.ts). Undefined for an element leaves it as it would be.
   * The element's group, its classes and its `data-board-index` stay as
   * they are. */
  ink?(item: ItemLayout): ElementNodes | undefined;
}

interface Paint {
  cls?: string;
  attr?: string;
}
/** A palette name becomes a class suffix, a validated hex colour an attribute
 * value, "none" the attribute "none"; anything else is no paint at all. */
function paint(value: unknown, kind: "fill" | "stroke" | "text"): Paint {
  if (typeof value !== "string") return {};
  if (Object.hasOwn(BOARD_PALETTE, value))
    return { cls: `board-${kind}-${value}` };
  if (HEX.test(value)) return { attr: value };
  if (value === "none" && kind !== "text") return { attr: "none" };
  return {};
}

const hiddenIds = (
  elements: readonly BoardElement[],
  step: number | undefined,
) => {
  const hidden = new Set<string>();
  if (step === undefined) return hidden;
  for (const el of elements)
    if (el.step !== undefined && el.step > step) hidden.add(el.id);
  // A connector or callout never shows without what it points at.
  for (let changed = true; changed;) {
    changed = false;
    for (const el of elements) {
      if (hidden.has(el.id)) continue;
      const gone =
        el.type === "connector"
          ? hidden.has(el.from) || hidden.has(el.to)
          : el.type === "callout"
            ? hidden.has(el.target)
            : false;
      if (gone) {
        hidden.add(el.id);
        changed = true;
      }
    }
  }
  return hidden;
};

/** The elements the figure shows at a step: the same ones boardSvg draws, so
 * the text version never names what the picture hides (a connector whose end
 * is still hidden, a callout on a hidden element). */
export function elementsAtStep(
  elements: readonly BoardElement[],
  step: number | undefined,
): BoardElement[] {
  const hidden = hiddenIds(elements, step);
  return elements.filter((el) => !hidden.has(el.id));
}

const arrowAttrs = (arrow: string | undefined, markerId: string) => {
  const out: Record<string, string> = {};
  if (arrow === "end" || arrow === "both")
    out["marker-end"] = `url(#${markerId})`;
  if (arrow === "start" || arrow === "both")
    out["marker-start"] = `url(#${markerId})`;
  return out;
};

/** Padding added on each side of a text's estimated box by its backing. */
const LABEL_PAD = 4;

/** A knock-out rect in the board background colour, sized from the
 * estimated text box, so lines never show between the glyphs. */
const labelBacking = (box: BoardBox): LessonNode =>
  s("rect", {
    class: "board-label-bg",
    x: num(box.x - LABEL_PAD),
    y: num(box.y - LABEL_PAD),
    width: num(box.w + 2 * LABEL_PAD),
    height: num(box.h + 2 * LABEL_PAD),
    rx: "3",
    ry: "3",
  });

function labelNodes(
  label: LabelLayout | undefined,
  onLight = false,
  backed = false,
): LessonNode[] {
  if (!label) return [];
  const backing = backed ? [labelBacking(label.box)] : [];
  return backing.concat(
    label.lines.map((line, i) =>
      s(
        "text",
        {
          class: onLight ? "board-label board-text-on-light" : "board-label",
          x: num(label.x),
          y: num(label.y + (i - (label.lines.length - 1) / 2) * LINE_H),
          "text-anchor": "middle",
          "dominant-baseline": "middle",
        },
        { text: line },
      ),
    ),
  );
}

/** Style attributes and classes of a shape from its element. */
function shapeStyle(el: BoardElement, closedShape: boolean) {
  const classes = ["board-shape"];
  const attrs: Record<string, string> = {};
  const fill = paint(el.fill, "fill");
  const stroke = paint(el.stroke, "stroke");
  if (fill.cls) classes.push(fill.cls);
  else if (fill.attr) attrs.fill = fill.attr;
  else if (!closedShape) attrs.fill = "none";
  else classes.push("board-fill-default");
  if (stroke.cls) classes.push(stroke.cls);
  else if (stroke.attr) attrs.stroke = stroke.attr;
  else classes.push("board-stroke-default");
  attrs["stroke-width"] = num(
    typeof el.strokeWidth === "number" ? el.strokeWidth : 1.5,
  );
  if (el.dash === true) attrs["stroke-dasharray"] = "6 4";
  if (typeof el.opacity === "number") attrs.opacity = num(el.opacity);
  return { class: classes.join(" "), ...attrs };
}

/** An element's nodes in the two drawing passes: `shapes` go in the first
 * layer, `texts` (labels on lines, callouts, text elements) in the second, so
 * no later line is drawn over text. */
export interface ElementNodes {
  shapes: LessonNode[];
  texts: LessonNode[];
}

function elementNodes(item: ItemLayout, markerId: string): ElementNodes {
  const el = item.element;
  const box = item.box;
  const out: LessonNode[] = [];
  const texts: LessonNode[] = [];
  switch (el.type) {
    case "rect":
      out.push(
        s("rect", {
          ...shapeStyle(el, true),
          x: num(el.x),
          y: num(el.y),
          width: num(el.w),
          height: num(el.h),
          rx: num(el.rx ?? 0),
          ry: num(el.rx ?? 0),
        }),
      );
      break;
    case "ellipse":
      out.push(
        s("ellipse", {
          ...shapeStyle(el, true),
          cx: num(el.cx),
          cy: num(el.cy),
          rx: num(el.rx),
          ry: num(el.ry),
        }),
      );
      break;
    case "line":
      out.push(
        s("line", {
          ...shapeStyle(el, false),
          x1: num(el.x1),
          y1: num(el.y1),
          x2: num(el.x2),
          y2: num(el.y2),
          ...arrowAttrs(el.arrow, markerId),
        }),
      );
      break;
    case "path": {
      if (!parsePath(el.d).ok) break;
      out.push(
        s("path", {
          ...shapeStyle(el, false),
          d: el.d,
          ...arrowAttrs(el.arrow, markerId),
        }),
      );
      break;
    }
    case "polygon": {
      const closed = el.closed !== false;
      out.push(
        s(closed ? "polygon" : "polyline", {
          ...shapeStyle(el, closed),
          points: el.points.map(([x, y]) => `${num(x)},${num(y)}`).join(" "),
        }),
      );
      break;
    }
    case "text": {
      const size = textSize(el);
      const color = paint(el.color, "text");
      const attrs: Record<string, string> = {
        class: `board-text${color.cls ? ` ${color.cls}` : ""}`,
        x: num(el.x),
        y: num(el.y),
        "text-anchor": el.anchor ?? "start",
        "dominant-baseline": "middle",
        "font-size": num(size),
      };
      if (color.attr) attrs.fill = color.attr;
      if (el.bold === true) attrs["font-weight"] = "700";
      if (typeof el.opacity === "number") attrs.opacity = num(el.opacity);
      texts.push(s("text", attrs, { text: el.text }));
      break;
    }
    case "connector": {
      const c = item.connector;
      if (!c) break;
      const style = shapeStyle(el, false);
      const arrows = arrowAttrs(el.arrow ?? "end", markerId);
      out.push(
        c.d
          ? s("path", { ...style, d: c.d, ...arrows })
          : s("line", {
              ...style,
              x1: num(c.x1),
              y1: num(c.y1),
              x2: num(c.x2),
              y2: num(c.y2),
              ...arrows,
            }),
      );
      break;
    }
    case "callout": {
      const c = item.callout;
      if (!c) break;
      texts.push(
        s("line", {
          class: "board-leader",
          x1: num(c.leader.x1),
          y1: num(c.leader.y1),
          x2: num(c.leader.x2),
          y2: num(c.leader.y2),
        }),
        labelBacking(c.box),
        s(
          "text",
          {
            class: "board-callout-text",
            x: num(c.x),
            y: num(c.y),
            "text-anchor": c.anchor,
            "dominant-baseline": "middle",
            "font-size": num(FONT),
          },
          { text: el.text },
        ),
      );
      break;
    }
  }
  const isShape =
    el.type === "rect" || el.type === "ellipse" || el.type === "polygon";
  const onLight =
    isShape &&
    typeof el.fill === "string" &&
    HEX.test(el.fill) &&
    luminance(el.fill) > 0.5;
  // A label inside a closed shape has the shape behind it: no backing, drawn
  // with the shape. A label on a line, connector or path is drawn in the text
  // layer on a knock-out backing.
  if (isShape) out.push(...labelNodes(item.label, onLight));
  else texts.push(...labelNodes(item.label, false, true));
  if (el.emphasis === "cross" && box && el.type !== "callout") {
    // A line, connector or path has a flat bounding box, so its cross is a
    // fixed-size X on its middle; shapes cross corner to corner.
    let mid: { x: number; y: number } | undefined;
    if (el.type === "line")
      mid = { x: (el.x1 + el.x2) / 2, y: (el.y1 + el.y2) / 2 };
    else if (el.type === "connector") {
      const c = item.connector;
      if (c) mid = { x: c.mx, y: c.my };
    } else if (el.type === "path") {
      const parsed = parsePath(el.d);
      if (parsed.ok && parsed.points.length > 0) {
        const p = parsed.points[Math.floor((parsed.points.length - 1) / 2)];
        mid = { x: p.x, y: p.y };
      }
    }
    const segments: [number, number, number, number][] = mid
      ? [
          [
            mid.x - CROSS_HALF,
            mid.y - CROSS_HALF,
            mid.x + CROSS_HALF,
            mid.y + CROSS_HALF,
          ],
          [
            mid.x - CROSS_HALF,
            mid.y + CROSS_HALF,
            mid.x + CROSS_HALF,
            mid.y - CROSS_HALF,
          ],
        ]
      : el.type === "line" || el.type === "connector" || el.type === "path"
        ? []
        : [
            [box.x, box.y, box.x + box.w, box.y + box.h],
            [box.x, box.y + box.h, box.x + box.w, box.y],
          ];
    for (const [a, b, c, d] of segments)
      out.push(
        s("line", {
          class: "board-cross",
          x1: num(a),
          y1: num(b),
          x2: num(c),
          y2: num(d),
        }),
      );
  }
  return { shapes: out, texts };
}

const safeUid = (uid: string) => uid.replace(/[^A-Za-z0-9_-]/g, "-");

/** The board as one svg node tree. */
export function boardSvg(
  elements: readonly BoardElement[],
  opts: BoardSvgOptions,
): LessonNode {
  const layout = layoutBoard(elements);
  const markerId = `${safeUid(opts.uid)}-arrow`;
  const hidden = hiddenIds(elements, opts.step);
  const highlight = new Set(opts.highlightIds ?? []);
  // Two passes: every element's shapes first, then every element's text, so
  // no line is ever drawn over text. Both groups of an element carry its
  // index and classes, so clicking either selects the element.
  const groups: LessonNode[] = [];
  const textGroups: LessonNode[] = [];
  for (const item of layout.items) {
    const el = item.element;
    if (hidden.has(el.id) || !TYPES.includes(el.type)) continue;
    let nodes: ElementNodes;
    try {
      nodes = opts.ink?.(item) ?? elementNodes(item, markerId);
    } catch {
      continue; // a malformed saved element is skipped, not fatal
    }
    if (nodes.shapes.length === 0 && nodes.texts.length === 0) continue;
    const classes = ["board-el", `board-type-${el.type}`];
    const colour = [
      el.fill,
      el.stroke,
      el.type === "text" ? el.color : undefined,
    ].find((c) => typeof c === "string" && Object.hasOwn(BOARD_PALETTE, c));
    if (colour) classes.push(`board-c-${colour}`);
    classes.push(
      `board-author-${AUTHORS.includes(el.author) ? el.author : "tutor"}`,
    );
    if (el.emphasis === "highlight" || highlight.has(el.id))
      classes.push("is-highlight");
    if (el.emphasis === "dim") classes.push("is-dim");
    if (el.emphasis === "cross") classes.push("is-crossed");
    const attrs: Record<string, string> = {
      class: classes.join(" "),
      "data-board-index": String(item.index),
    };
    if (opts.interactive) {
      attrs.class += " is-interactive";
      attrs.tabindex = "0";
      attrs.role = "button";
    }
    const named = "label" in el ? el.label : "text" in el ? el.text : undefined;
    const group = (body: LessonNode[]) =>
      s("g", attrs, {
        children:
          opts.interactive && typeof named === "string"
            ? [s("title", {}, { text: named }), ...body]
            : body,
      });
    if (nodes.shapes.length > 0) groups.push(group(nodes.shapes));
    if (nodes.texts.length > 0) textGroups.push(group(nodes.texts));
  }
  const children: LessonNode[] = [s("title", {}, { text: opts.title })];
  if (opts.desc) children.push(s("desc", {}, { text: opts.desc }));
  children.push(
    s(
      "defs",
      {},
      {
        children: [
          s(
            "marker",
            {
              id: markerId,
              markerWidth: "9",
              markerHeight: "9",
              refX: "8",
              refY: "4.5",
              // One marker serves both ends: at the start of a line it is
              // turned round, so a two-ended arrow reads <-----> rather
              // than >----->.
              orient: "auto-start-reverse",
              markerUnits: "userSpaceOnUse",
            },
            {
              children: [
                s("path", {
                  class: "board-arrow-head",
                  d: "M 0 0 L 9 4.5 L 0 9 z",
                }),
              ],
            },
          ),
        ],
      },
    ),
    s("g", { class: "board-els" }, { children: [...groups, ...textGroups] }),
  );
  return s(
    "svg",
    {
      class: "board-svg",
      role: "img",
      viewBox: `0 0 ${BOARD_CANVAS.width} ${BOARD_CANVAS.height}`,
    },
    { children },
  );
}

// ---------------------------------------------------------------------------
// Text version
// ---------------------------------------------------------------------------

const EMPHASIS_WORD = {
  highlight: "highlighted",
  dim: "faded",
  cross: "crossed out",
} as const;

/** The board in words, one list item per element. */
export function boardTextVersion(
  elements: readonly BoardElement[],
): LessonNode {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const name = (el: BoardElement | undefined, fallback: string) => {
    if (!el) return fallback;
    const text = "label" in el ? el.label : "text" in el ? el.text : undefined;
    return text ? `"${text}"` : el.id;
  };
  const where = (el: BoardElement) => {
    const b = elementBox(el, byId);
    return b ? ` at ${Math.round(b.x)}, ${Math.round(b.y)}` : "";
  };
  const items: LessonNode[] = [];
  for (const el of elements) {
    if (isInvisible(el)) continue;
    let line: string;
    switch (el.type) {
      case "rect":
        line = `Box ${name(el, el.id)}${where(el)}, ${Math.round(el.w)} by ${Math.round(el.h)}`;
        break;
      case "ellipse":
        line = `Ellipse ${name(el, el.id)}${where(el)}`;
        break;
      case "line":
        line = `${el.arrow && el.arrow !== "none" ? "Arrow" : "Line"}${el.label ? ` "${el.label}"` : ""}${where(el)}`;
        break;
      case "path":
        line = `Drawn path${where(el)}`;
        break;
      case "polygon":
        line = `${el.closed === false ? "Open line" : "Shape"} ${name(el, el.id)}${where(el)}`;
        break;
      case "text":
        line = `Text "${el.text}"${where(el)}`;
        break;
      case "connector":
        line = `Arrow from ${name(byId.get(el.from), el.from)} to ${name(byId.get(el.to), el.to)}${el.label ? `, labelled "${el.label}"` : ""}`;
        break;
      case "callout":
        line = `Note on ${name(byId.get(el.target), el.target)}: "${el.text}"`;
        break;
      default:
        continue;
    }
    if (el.emphasis) line += ` (${EMPHASIS_WORD[el.emphasis]})`;
    items.push(n("li", {}, { text: line }));
  }
  if (items.length === 0)
    items.push(n("li", {}, { text: "The board is empty." }));
  return n("ul", { class: "board-text-version" }, { children: items });
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

const ATTRIBUTES = new Set([
  "class",
  "viewBox",
  "role",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "opacity",
  "transform",
  "text-anchor",
  "dominant-baseline",
  "font-size",
  "font-weight",
  "marker-end",
  "marker-start",
  "id",
  "refX",
  "refY",
  "markerWidth",
  "markerHeight",
  "markerUnits",
  "orient",
  "data-board-index",
  "aria-hidden",
  "aria-label",
  "tabindex",
  "preserveAspectRatio",
  "xmlns",
]);

const escapeText = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Serializes a node tree to a string, escaping text and attribute values.
 * Throws on an attribute outside the allowlist, on an `html` field and on a
 * tag that is not plain letters and digits. */
export function boardMarkup(node: LessonNode): string {
  if (node.html !== undefined)
    throw new Error("boardMarkup does not accept html fields");
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(node.tag))
    throw new Error(`boardMarkup: tag "${node.tag}" is not allowed`);
  let attrs = "";
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (!ATTRIBUTES.has(name))
      throw new Error(`boardMarkup: attribute "${name}" is not allowed`);
    attrs += ` ${name}="${escapeText(String(value))}"`;
  }
  const inner =
    (node.text === undefined ? "" : escapeText(node.text)) +
    (node.children ?? []).map(boardMarkup).join("");
  return `<${node.tag}${attrs}>${inner}</${node.tag}>`;
}
