/**
 * The drawing board: typed elements and changes (see docs/BOARD.md). The model
 * and the learner produce data, never markup. normalizeChange and
 * normalizeDrawing read an untrusted value field by field and return a clean
 * copy holding only known keys; applyChange replays a clean change.
 *
 * Dependency free, so the bridge (Node) and the browser can both import it.
 * The contract for callers is scripts/lib/board-schema.d.mts.
 */

export const BOARD_CANVAS = Object.freeze({ width: 960, height: 600 });

export const BOARD_LIMITS = Object.freeze({
  opsPerChange: 60,
  boardElements: 400,
  drawingElements: 300,
  serializedChars: 80_000,
  pathChars: 4000,
  labelChars: 80,
  textChars: 200,
  summaryChars: 120,
  polygonPoints: 200,
  steps: 12,
  sequenceParties: Object.freeze([2, 6]),
  sequenceMessages: Object.freeze([1, 16]),
  boxNodes: 36,
  boxEdges: 48,
  barRows: 10,
  barSpans: 8,
  barMarks: 4,
  barTicks: 20,
});

export const BOARD_COLORS = Object.freeze([
  "gray",
  "purple",
  "teal",
  "coral",
  "pink",
  "blue",
  "green",
  "amber",
  "red",
  "ink",
]);

/** No g or y flag, so `test` is stateless. */
export const BOARD_ID = /^[a-z][a-z0-9-]{0,39}(\.[a-z0-9-]{1,40}){0,3}$/;
/** Party and node ids inside a macro: one id segment. */
const LOCAL_ID = /^[a-z][a-z0-9-]{0,31}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
/** Ids the learner's drawing tool hands out (l-1, l-2 ...): the first segment
 * of a tutor or question id may not look like one. */
const LEARNER_ID = /^l-\d+$/;
const LEARNER_PREFIX = "l-";

const OPS = ["add", "update", "remove", "clear", "sequence", "boxes", "bars"];
/** The ops a figure drawn on a fresh board by one change may use (a lesson
 * or class figure, a question's starting figure): drawing only. */
export const FIGURE_OPS = Object.freeze(["add", "sequence", "boxes", "bars"]);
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
const DRAWING_TYPES = [
  "rect",
  "ellipse",
  "line",
  "path",
  "polygon",
  "text",
  "connector",
];
const TEXT_SIZES = { s: 12, m: 14, l: 18 };
const TONE_COLOR = {
  plain: "gray",
  accent: "purple",
  good: "green",
  bad: "red",
};

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/;
/** Zero-width and bidi format characters that draw nothing. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const plain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const own = (object, key) =>
  Object.hasOwn(object, key) ? object[key] : undefined;
const fail = (message) => {
  throw new Error(message);
};
const round = (value, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f + 0;
};
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// Field validators: each returns the clean value or throws a short message.
// ---------------------------------------------------------------------------

const number =
  (min, max, digits = 1) =>
  (value) => {
    if (typeof value !== "number" || !Number.isFinite(value))
      fail(`must be a number ${min}..${max}`);
    const r = round(value, digits);
    if (r < min || r > max) fail(`must be a number ${min}..${max}`);
    return r;
  };
const integer = (min, max) => (value) => {
  if (!Number.isInteger(value) || value < min || value > max)
    fail(`must be an integer ${min}..${max}`);
  return value + 0;
};
const oneOf = (allowed) => (value) => {
  if (typeof value !== "string" || !allowed.includes(value))
    fail(`must be one of ${allowed.join(", ")}`);
  return value;
};
const boolean = (value) => {
  if (typeof value !== "boolean") fail("must be true or false");
  return value;
};
/** One line of plain text: whitespace collapsed, no control characters. */
const cleanText = (value, min, max) => {
  if (typeof value !== "string") fail("must be a string");
  if (value.length > max * 4 + 200) fail("is too long");
  if (CONTROL.test(value)) fail("has a control character");
  if (BIDI.test(value)) fail("has a bidirectional override character");
  if (LONE_SURROGATE.test(value)) fail("is not valid text");
  const cleaned = value.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  if (cleaned.length < min || cleaned.length > max)
    fail(`must be ${min}-${max} characters`);
  return cleaned;
};
const str = (min, max) => (value) => cleanText(value, min, max);
const colour = (allowNone) => (value) => {
  if (typeof value === "string") {
    if (BOARD_COLORS.includes(value)) return value;
    if (allowNone && value === "none") return value;
    if (HEX.test(value)) return value.toLowerCase();
  }
  fail(
    `must be a palette name (${BOARD_COLORS.join(", ")})${allowNone ? ', "none"' : ""} or #rrggbb`,
  );
};
const reference = (value) => {
  if (typeof value !== "string" || !BOARD_ID.test(value))
    fail("must be an element id");
  return value;
};
const pathData = (value) => {
  if (typeof value !== "string") fail("must be a string");
  if (value.length > BOARD_LIMITS.pathChars)
    fail(`must be at most ${BOARD_LIMITS.pathChars} characters`);
  const parsed = parsePath(value);
  if (!parsed.ok) fail(parsed.error);
  return value.trim();
};
const pointList = (value) => {
  if (!Array.isArray(value)) fail("must be an array of [x, y] pairs");
  if (value.length < 3 || value.length > BOARD_LIMITS.polygonPoints)
    fail(`must hold 3-${BOARD_LIMITS.polygonPoints} points`);
  return value.map((point, i) => {
    if (!Array.isArray(point) || point.length !== 2)
      fail(`point ${i} must be [x, y]`);
    return [X(point[0]), Y(point[1])];
  });
};

const X = number(-40, 1000);
const Y = number(-40, 640);
const ARROWS = ["none", "end", "start", "both"];

const COMMON_FIELDS = {
  step: integer(1, BOARD_LIMITS.steps),
  emphasis: oneOf(["highlight", "dim", "cross"]),
  fill: colour(true),
  stroke: colour(true),
  strokeWidth: number(0.5, 12),
  dash: boolean,
  opacity: number(0.1, 1, 2),
};
const label = str(1, BOARD_LIMITS.labelChars);
const TYPE_FIELDS = {
  rect: {
    x: X,
    y: Y,
    w: number(0.1, 1040),
    h: number(0.1, 680),
    rx: number(0, 60),
    label,
  },
  ellipse: {
    cx: X,
    cy: Y,
    rx: number(0.1, 1040),
    ry: number(0.1, 680),
    label,
  },
  line: {
    x1: X,
    y1: Y,
    x2: X,
    y2: Y,
    arrow: oneOf(ARROWS),
    label,
  },
  path: { d: pathData, arrow: oneOf(ARROWS) },
  polygon: { points: pointList, closed: boolean, label },
  text: {
    x: X,
    y: Y,
    text: str(1, BOARD_LIMITS.textChars),
    size: oneOf(["s", "m", "l"]),
    anchor: oneOf(["start", "middle", "end"]),
    bold: boolean,
    color: colour(false),
  },
  connector: {
    from: reference,
    to: reference,
    label,
    arrow: oneOf(ARROWS),
    curve: number(-1, 1, 2),
  },
  callout: { target: reference, text: str(1, BOARD_LIMITS.labelChars) },
};
const REQUIRED = {
  rect: ["x", "y", "w", "h"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  path: ["d"],
  polygon: ["points"],
  text: ["x", "y", "text"],
  connector: ["from", "to"],
  callout: ["target", "text"],
};
const fieldsOf = (type) => ({ ...TYPE_FIELDS[type], ...COMMON_FIELDS });
const IMMUTABLE = ["id", "type", "author"];

// ---------------------------------------------------------------------------
// SVG path data: a strict grammar, and the points it visits.
// ---------------------------------------------------------------------------

const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const TOKEN =
  /[ \t\n\r,]*(?:([A-Za-z])|([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))/y;
const clampCoord = (v) => Math.max(-100000, Math.min(100000, v));

/**
 * Reads path data. Only the commands MmLlHhVvCcSsQqTtAaZz, numbers, commas and
 * whitespace are accepted, and every command gets a whole number of argument
 * groups. Returns the visited points (end points and control points, absolute)
 * for bounding boxes, plus the first and last end point.
 */
export function parsePath(d) {
  const bad = (error) => ({ ok: false, error });
  if (typeof d !== "string") return bad("must be a string");
  const tokens = [];
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < d.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(d);
    if (!m) {
      if (/^[ \t\n\r,]*$/.test(d.slice(pos))) break;
      return bad(
        "has a character outside the path grammar (commands MmLlHhVvCcSsQqTtAaZz, numbers, commas, spaces)",
      );
    }
    pos = TOKEN.lastIndex;
    if (m[1] !== undefined) {
      if (!Object.hasOwn(ARITY, m[1].toUpperCase()))
        return bad(`has the command letter "${m[1]}", which is not allowed`);
      tokens.push({ cmd: m[1] });
    } else {
      const n = Number(m[2]);
      if (!Number.isFinite(n) || Math.abs(n) > 100000)
        return bad(
          `has the number ${m[2].slice(0, 20)}, which is not finite or is beyond 100000`,
        );
      tokens.push({ n });
    }
  }
  if (tokens.length === 0 || !("cmd" in tokens[0]))
    return bad("must start with M or m");
  if (tokens[0].cmd !== "M" && tokens[0].cmd !== "m")
    return bad("must start with M or m");
  const points = [];
  const ends = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = "";
  let args = [];
  let first = true;
  const run = (c, a) => {
    const up = c.toUpperCase();
    const rel = c !== up;
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    const add = (x, y, end) => {
      const p = { x: clampCoord(x), y: clampCoord(y) };
      points.push(p);
      if (end) ends.push(p);
    };
    if (up === "M" || up === "L" || up === "T") {
      cx = a[0] + ox;
      cy = a[1] + oy;
      if (up === "M" && first) {
        sx = cx;
        sy = cy;
      }
      add(cx, cy, true);
    } else if (up === "H") {
      cx = a[0] + ox;
      add(cx, cy, true);
    } else if (up === "V") {
      cy = a[0] + oy;
      add(cx, cy, true);
    } else if (up === "C") {
      add(a[0] + ox, a[1] + oy, false);
      add(a[2] + ox, a[3] + oy, false);
      cx = a[4] + ox;
      cy = a[5] + oy;
      add(cx, cy, true);
    } else if (up === "S" || up === "Q") {
      add(a[0] + ox, a[1] + oy, false);
      cx = a[2] + ox;
      cy = a[3] + oy;
      add(cx, cy, true);
    } else if (up === "A") {
      cx = a[5] + ox;
      cy = a[6] + oy;
      add(cx, cy, true);
    }
  };
  let closed = false;
  let sawMove = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if ("cmd" in t) {
      if (args.length !== 0) return bad("has a command with too few numbers");
      cmd = t.cmd;
      const up = cmd.toUpperCase();
      if (up === "Z") {
        closed = true;
        cx = sx;
        cy = sy;
        if (tokens[i + 1] && "n" in tokens[i + 1])
          return bad("has numbers after Z");
      } else if (up === "M") {
        sawMove = true;
        first = false;
        // A new subpath starts at the first pair of this M.
        const a = [tokens[i + 1], tokens[i + 2]];
        if (a[0] && a[1] && "n" in a[0] && "n" in a[1]) {
          const rel = cmd === "m";
          sx = a[0].n + (rel ? cx : 0);
          sy = a[1].n + (rel ? cy : 0);
        }
      }
      if (up !== "Z" && !(tokens[i + 1] && "n" in tokens[i + 1]))
        return bad(`has the command ${cmd} without numbers`);
    } else {
      args.push(t.n);
      const arity = ARITY[cmd.toUpperCase()];
      if (args.length === arity) {
        run(cmd, args);
        args = [];
        if (cmd === "M") cmd = "L";
        else if (cmd === "m") cmd = "l";
      }
    }
  }
  if (args.length !== 0) return bad("has a command with too few numbers");
  if (!sawMove || points.length === 0) return bad("has no points");
  return {
    ok: true,
    points,
    start: ends[0],
    end: ends[ends.length - 1],
    closed,
  };
}

// ---------------------------------------------------------------------------
// Geometry shared by the figure builder and the drawing description.
// ---------------------------------------------------------------------------

/** Font size in units of a text element. */
export const textSize = (el) => TEXT_SIZES[el.size] ?? TEXT_SIZES.m;

const boundsOf = (points) => {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

/** A rectangle {x, y, w, h} for every element that has its own shape; a
 * connector's box spans its two end points; a callout has none (the figure
 * places it). Returns undefined when the element cannot be measured. */
export function elementBox(el, byId) {
  switch (el.type) {
    case "rect":
      return { x: el.x, y: el.y, w: el.w, h: el.h };
    case "ellipse":
      return { x: el.cx - el.rx, y: el.cy - el.ry, w: el.rx * 2, h: el.ry * 2 };
    case "line":
      return boundsOf([
        { x: el.x1, y: el.y1 },
        { x: el.x2, y: el.y2 },
      ]);
    case "path": {
      const parsed = parsePath(el.d);
      return parsed.ok ? boundsOf(parsed.points) : undefined;
    }
    case "polygon":
      return Array.isArray(el.points) && el.points.length
        ? boundsOf(el.points.map(([x, y]) => ({ x, y })))
        : undefined;
    case "text": {
      const size = textSize(el);
      const w = 0.56 * size * el.text.length;
      const x =
        el.anchor === "middle"
          ? el.x - w / 2
          : el.anchor === "end"
            ? el.x - w
            : el.x;
      return { x, y: el.y - size * 0.6, w, h: size * 1.2 };
    }
    case "connector": {
      const ends = connectorEnds(el, byId);
      return ends
        ? boundsOf([
            { x: ends.x1, y: ends.y1 },
            { x: ends.x2, y: ends.y2 },
          ])
        : undefined;
    }
    default:
      return undefined;
  }
}

/** Where the ray from the centre of `el` towards (tx, ty) leaves its outline
 * (an ellipse is clipped to the ellipse, anything else to its box). */
export function edgePoint(el, box, tx, ty) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  let dx = tx - cx;
  let dy = ty - cy;
  if (dx === 0 && dy === 0) dx = 1;
  let t;
  if (el.type === "ellipse") {
    const a = box.w / 2 || 1;
    const b = box.h / 2 || 1;
    t = 1 / Math.sqrt((dx / a) ** 2 + (dy / b) ** 2);
  } else {
    const tx2 = dx === 0 ? Infinity : box.w / 2 / Math.abs(dx);
    const ty2 = dy === 0 ? Infinity : box.h / 2 / Math.abs(dy);
    t = Math.min(tx2, ty2);
  }
  return { x: cx + dx * t, y: cy + dy * t };
}

/** A connector's end points on the edges of the two elements it joins. */
export function connectorEnds(el, byId) {
  const a = byId.get(el.from);
  const b = byId.get(el.to);
  if (!a || !b || a.type === "connector" || b.type === "connector")
    return undefined;
  if (a.type === "callout" || b.type === "callout") return undefined;
  const ba = elementBox(a, byId);
  const bb = elementBox(b, byId);
  if (!ba || !bb) return undefined;
  const ac = { x: ba.x + ba.w / 2, y: ba.y + ba.h / 2 };
  const bc = { x: bb.x + bb.w / 2, y: bb.y + bb.h / 2 };
  const p = edgePoint(a, ba, bc.x, bc.y);
  const q = edgePoint(b, bb, ac.x, ac.y);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y };
}

/** The drawn route of a connector from its ends `a`, `b` and, when it curves,
 * the quadratic control point `k`: its point and its unit normal at t, the
 * normal turned to the upper side (to the left on a vertical route). */
function routeAt(route, t) {
  const { a, b, k } = route;
  const p = k
    ? {
        x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * k.x + t * t * b.x,
        y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * k.y + t * t * b.y,
      }
    : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  const dx = k ? 2 * (1 - t) * (k.x - a.x) + 2 * t * (b.x - k.x) : b.x - a.x;
  const dy = k ? 2 * (1 - t) * (k.y - a.y) + 2 * t * (b.y - k.y) : b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if (ny > 0 || (ny === 0 && nx > 0)) {
    nx = -nx;
    ny = -ny;
  }
  return { p, n: { x: nx, y: ny } };
}

const LABEL_SLIDE = [0.5, 0.4, 0.6, 0.3, 0.7];
const LABEL_OUT = [0, 12, 24, 40];

/** Where a connector's label (w by h) is centred: beside the drawn route and
 * just clear of it, near its middle. The first spot that covers no shape and
 * no text wins, trying the upper side then the lower one, then sliding along
 * the route, then a little further out; when every spot covers something, the
 * one covering least. A shape holding either end of the route (a frame around
 * a group) does not count, the two shapes it joins do: a label never hides a
 * box or the arrowhead on it. `placed` are the boxes of the labels already
 * placed (earlier connectors'), which it keeps clear of too. Every other
 * connector and line counts as well: a label sitting on another arrow would
 * blank that arrow out and read as its label. The figure and the lint share
 * this. */
export function connectorLabelCentre(el, byId, route, w, h, placed = []) {
  const holds = (box, p) =>
    p.x >= box.x - 1 &&
    p.x <= box.x + box.w + 1 &&
    p.y >= box.y - 1 &&
    p.y <= box.y + box.h + 1;
  const obstacles = [];
  for (const other of byId.values()) {
    if (other === el || isInvisible(other)) continue;
    const own = other.id === el.from || other.id === el.to;
    const shape = ["rect", "ellipse", "polygon"].includes(other.type);
    if (!shape && other.type !== "text") continue;
    let box;
    try {
      box = elementBox(other, byId);
    } catch {
      box = undefined;
    }
    if (!box) continue;
    if (!own && shape && (holds(box, route.a) || holds(box, route.b))) continue;
    obstacles.push(box);
  }
  obstacles.push(...placed);
  const pieces = routePieces(byId, el);
  const ownPieces = [];
  for (let i = 0, n = route.k ? 12 : 1; i < n; i++)
    ownPieces.push([routeAt(route, i / n).p, routeAt(route, (i + 1) / n).p]);
  let best;
  let bestCover = Infinity;
  for (const out of LABEL_OUT)
    for (const t of LABEL_SLIDE) {
      const { p, n } = routeAt(route, t);
      const half = (Math.abs(n.x) * w + Math.abs(n.y) * h) / 2;
      for (const side of [1, -1]) {
        const lift = side * (10 + half + out);
        const x = p.x + n.x * lift;
        const y = p.y + n.y * lift;
        const box = { x: x - w / 2 - 2, y: y - h / 2 - 2, w: w + 4, h: h + 4 };
        let cover = 0;
        for (const o of obstacles) {
          const ow = Math.min(box.x + box.w, o.x + o.w) - Math.max(box.x, o.x);
          const oh = Math.min(box.y + box.h, o.y + o.h) - Math.max(box.y, o.y);
          if (ow > 0 && oh > 0) cover += ow * oh;
        }
        // A line through the label costs like a strip of it as tall as the
        // label (so a crossed label loses to one beside every line).
        for (const piece of pieces)
          cover += lengthInside(piece.a, piece.b, box) * box.h;
        // Nor may another line run closer to it than its own does, or it
        // reads as that line's label.
        const mine = Math.min(...ownPieces.map(([a, b]) => distanceToBox(a, b, box))); // prettier-ignore
        for (const piece of pieces) {
          const gap = distanceToBox(piece.a, piece.b, box);
          if (gap < mine + 12) cover += (mine + 12 - gap) * box.h;
        }
        const ow = Math.min(box.x + box.w, BOARD_CANVAS.width) - Math.max(box.x, 0); // prettier-ignore
        const oh = Math.min(box.y + box.h, BOARD_CANVAS.height) - Math.max(box.y, 0); // prettier-ignore
        cover += Math.max(0, box.w * box.h - Math.max(0, ow) * Math.max(0, oh));
        if (cover < 0.5) return { x, y };
        if (cover < bestCover) {
          bestCover = cover;
          best = { x, y };
        }
      }
    }
  return best;
}

/** The drawn route of a connector or line: its ends `a`, `b` and, when it
 * curves, the quadratic control point `k` (the way src/board-figure.ts draws
 * it). Undefined for anything else. */
function drawnRoute(el, byId) {
  if (el.type === "line")
    return { a: { x: el.x1, y: el.y1 }, b: { x: el.x2, y: el.y2 } };
  if (el.type !== "connector") return undefined;
  const ends = connectorEnds(el, byId);
  if (!ends) return undefined;
  const a = { x: ends.x1, y: ends.y1 };
  const b = { x: ends.x2, y: ends.y2 };
  const curve = el.curve ?? 0;
  if (curve === 0) return { a, b };
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const k = {
    x: (a.x + b.x) / 2 + (-dy / len) * curve * len * 0.4,
    y: (a.y + b.y) / 2 + (dx / len) * curve * len * 0.4,
  };
  return { a, b, k };
}

/** The distance from the segment a-b to `box` (0 when it enters it). */
function distanceToBox(a, b, box) {
  if (lengthInside(a, b, box) > 0) return 0;
  const toBox = (q) =>
    Math.hypot(
      Math.max(box.x - q.x, 0, q.x - box.x - box.w),
      Math.max(box.y - q.y, 0, q.y - box.y - box.h),
    );
  const toSeg = (q) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2)); // prettier-ignore
    return Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y);
  };
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x, y: box.y + box.h },
    { x: box.x + box.w, y: box.y + box.h },
  ];
  return Math.min(toBox(a), toBox(b), ...corners.map(toSeg));
}

/** A guide rather than an edge: a faint line (a grid), or a dashed line with
 * no arrowhead and no label (a sequence lifeline). A label may sit across
 * one; it never reads as the guide's label. */
const isGuide = (el) =>
  el.type === "line" &&
  ((typeof el.opacity === "number" && el.opacity < 0.5) ||
    (el.dash === true &&
      (el.arrow === undefined || el.arrow === "none") &&
      el.label === undefined));

/** Every connector and line but `skip` and the guides, as short straight
 * pieces { el, a, b }. */
function routePieces(byId, skip) {
  const pieces = [];
  for (const other of byId.values()) {
    if (other === skip || isGuide(other) || isInvisible(other)) continue;
    const r = drawnRoute(other, byId);
    if (!r) continue;
    let prev = r.a;
    const n = r.k ? 12 : 1;
    for (let i = 1; i <= n; i++) {
      const p = routeAt(r, i / n).p;
      pieces.push({ el: other, a: prev, b: p });
      prev = p;
    }
  }
  return pieces;
}

/** True for an element with nothing to see: the frame a sequence macro adds. */
export const isInvisible = (el) =>
  (el.type === "rect" || el.type === "ellipse" || el.type === "polygon") &&
  el.fill === "none" &&
  el.stroke === "none" &&
  el.label === undefined;

// ---------------------------------------------------------------------------
// Reading elements
// ---------------------------------------------------------------------------

/** Reads the known fields of `fields` that `raw` carries. */
function readFields(raw, fields, where, problems, into) {
  for (const key of Object.keys(fields)) {
    const value = own(raw, key);
    if (value === undefined) continue;
    try {
      into[key] = fields[key](value);
    } catch (error) {
      problems.push(`${where}.${key} ${error.message}`);
    }
  }
}

/** One element, rebuilt field by field. Undefined (with problems) when it is
 * not valid. References are checked separately by checkRefs. */
function readElement(raw, where, problems, types, dropStep = false) {
  const before = problems.length;
  if (!plain(raw)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const out = {};
  const id = own(raw, "id");
  if (typeof id !== "string" || !BOARD_ID.test(id))
    problems.push(`${where}.id must match ${BOARD_ID.source}`);
  else out.id = id;
  const type = own(raw, "type");
  if (typeof type !== "string" || !types.includes(type)) {
    problems.push(`${where}.type must be one of ${types.join(", ")}`);
    return undefined;
  }
  out.type = type;
  const fields = fieldsOf(type);
  if (dropStep) delete fields.step;
  readFields(raw, fields, where, problems, out);
  for (const key of REQUIRED[type])
    if (out[key] === undefined && own(raw, key) === undefined)
      problems.push(`${where}.${key} is required`);
  if (type === "connector" && out.from !== undefined && out.from === out.to)
    problems.push(`${where}.to must differ from from`);
  return problems.length === before ? out : undefined;
}

/** Connector ends and callout targets must exist and be drawable things. */
function checkRefs(el, where, lookup, problems) {
  const check = (key, value, ok) => {
    const target = lookup(value);
    if (!target)
      problems.push(
        `${where}.${key} "${value}" is not an element on the board`,
      );
    else if (!ok(target))
      problems.push(`${where}.${key} "${value}" cannot be a ${target.type}`);
  };
  if (el.type === "connector") {
    const ok = (t) => t.type !== "connector" && t.type !== "callout";
    check("from", el.from, ok);
    check("to", el.to, ok);
  } else if (el.type === "callout") {
    check("target", el.target, (t) => t.type !== "callout");
  }
}

// ---------------------------------------------------------------------------
// Macros
// ---------------------------------------------------------------------------

const r1 = (v) => round(v, 1);

/** The width a rect needs for the longest word of `label` on one line, the
 * way the figure (and the lint) measure a rect's label: 0.56 em a character
 * at 14 units, 6 units of padding each side. */
const wordWidth = (label) =>
  Math.max(0, ...label.split(/\s+/).map((w) => w.length)) * 0.56 * 14 + 14;

/** The macro layout an op accepted now is stamped with. A saved sequence or
 * boxes op without it was laid out before boxes and party heads were sized to
 * their labels, and keeps that geometry when replayed: a learner drawing saved
 * over it stays where it was drawn. */
const MACRO_LAYOUT = 2;

/** The ordinary elements (no author) a sequence op stands for. */
function expandSequence(op) {
  const x = op.x ?? 40;
  const y = op.y ?? 30;
  const w = op.w ?? 880;
  const h = op.h ?? 530;
  const count = op.parties.length;
  const colW = w / count;
  const headW = Math.max(20, Math.min(colW - 16, 140));
  const headH = 40;
  const centre = new Map();
  op.parties.forEach((party, i) => centre.set(party.id, x + colW * (i + 0.5)));
  const out = [
    {
      id: op.id,
      type: "rect",
      x: r1(x),
      y: r1(y),
      w: r1(w),
      h: r1(h),
      fill: "none",
      stroke: "none",
    },
  ];
  for (const party of op.parties) {
    const cx = centre.get(party.id);
    // Wide enough for the longest word of the label, within its column.
    const partyW =
      op.layout === MACRO_LAYOUT
        ? Math.max(headW, Math.min(wordWidth(party.label), colW - 8))
        : headW;
    out.push({
      id: `${op.id}.party-${party.id}`,
      type: "rect",
      x: r1(cx - partyW / 2),
      y: r1(y),
      w: r1(partyW),
      h: headH,
      rx: 6,
      label: party.label,
    });
  }
  for (const party of op.parties) {
    const cx = r1(centre.get(party.id));
    out.push({
      id: `${op.id}.life-${party.id}`,
      type: "line",
      x1: cx,
      y1: r1(y + headH),
      x2: cx,
      y2: r1(y + h),
      stroke: "gray",
      dash: true,
    });
  }
  const m = op.messages.length;
  op.messages.forEach((message, i) => {
    const row = r1(y + headH + ((h - headH) * (i + 1)) / (m + 1));
    const el = {
      id: `${op.id}.msg-${message.id ?? i + 1}`,
      type: "line",
      x1: r1(centre.get(message.from)),
      y1: row,
      x2: r1(centre.get(message.to)),
      y2: row,
      arrow: "end",
    };
    if (message.label !== undefined) el.label = message.label;
    if (message.style === "dashed") el.dash = true;
    if (message.style === "blocked") {
      el.stroke = "red";
      el.emphasis = "cross";
    }
    out.push(el);
  });
  return out;
}

/** The ordinary elements (no author) a boxes op stands for. */
export function expandBoxes(op) {
  const x = op.x ?? 40;
  const y = op.y ?? 40;
  const w = op.w ?? 880;
  const h = op.h ?? 520;
  const cellW = w / 6;
  const cellH = h / 6;
  const boxW = cellW * 0.7;
  const boxH = cellH * 0.62;
  const out = [];
  const used = new Set(op.nodes.map((node) => `${node.col},${node.row}`));
  const empty = (col, row) =>
    col >= 0 && col <= 5 && !used.has(`${col},${row}`);
  // The gap a row's labelled arrows between neighbouring boxes need: a label
  // wider than the usual gap would be pushed far above its arrow, so the
  // boxes of that row narrow (never below one line of their own label) and
  // every label of the row sits just above its arrow.
  const byNode = new Map(op.nodes.map((node) => [node.id, node]));
  const rowGap = new Map();
  for (const edge of op.edges) {
    const a = byNode.get(edge.from);
    const b = byNode.get(edge.to);
    if (!a || !b || edge.label === undefined) continue;
    if (a.row !== b.row || Math.abs(a.col - b.col) !== 1) continue;
    // The label's estimated width, as the figure measures it.
    const need = Math.min(edge.label.length, 24) * 0.56 * 14;
    rowGap.set(a.row, Math.max(rowGap.get(a.row) ?? 0, need));
  }
  for (const node of op.nodes) {
    const colour = TONE_COLOR[node.tone] ?? "gray";
    // A box is widened to hold the longest word of its label (an identifier
    // or a path is never cut mid-word): within its own cell, or into half of
    // each neighbouring cell when both are empty.
    const most =
      cellW - 6 +
      (empty(node.col - 1, node.row) && empty(node.col + 1, node.row) ? cellW : 0); // prettier-ignore
    let nodeW =
      op.layout === MACRO_LAYOUT
        ? Math.max(boxW, Math.min(wordWidth(node.label), most))
        : boxW;
    // A label fits its gap with 2 units clear on each side (the room the
    // figure keeps around it); a row that lacks it gets the label and 6
    // units of air on each side, the box never narrower than its own label
    // needs in the lines the box holds, whole words only.
    const chip = rowGap.get(node.row);
    if (
      op.layout === MACRO_LAYOUT &&
      chip !== undefined &&
      cellW - nodeW < chip + 4
    ) {
      const rows = Math.max(1, Math.floor((boxH - 8) / 16));
      let chars = Math.max(...node.label.split(/\s+/).map((w) => w.length));
      while (wrappedLines(node.label, chars) > rows) chars += 1;
      nodeW = Math.min(nodeW, Math.max(cellW - chip - 12, chars * 0.56 * 14 + 14)); // prettier-ignore
    }
    out.push({
      id: `${op.id}.${node.id}`,
      type: "rect",
      x: r1(x + node.col * cellW + (cellW - nodeW) / 2),
      y: r1(y + node.row * cellH + (cellH - boxH) / 2),
      w: r1(nodeW),
      h: r1(boxH),
      rx: 8,
      label: node.label,
      fill: colour,
      stroke: colour,
    });
  }
  op.edges.forEach((edge, i) => {
    const el = {
      id: `${op.id}.edge-${i + 1}`,
      type: "connector",
      from: `${op.id}.${edge.from}`,
      to: `${op.id}.${edge.to}`,
    };
    if (edge.label !== undefined) el.label = edge.label;
    out.push(el);
  });
  return out;
}

// The figure builder draws text at 0.56 em per character; bars text is size m.
const BAR_CHAR_W = 0.56 * 14;
const BAR_TICK_ROOM = 24;
const BAR_RIGHT_PAD = 32;
const BAR_LINE_H = 16;
/** How far a span's label keeps from a mark's dashed line. */
const BAR_MARK_CLEAR = 5;
/** A value as a tick label: at most 3 decimals, no trailing zeros. */
const barNumber = (v) => String(round(v, 3));

/** A round tick step (1, 2 or 5 times a power of ten) whose labels fit. */
function barStep(from, to, width) {
  const span = to - from;
  let mag = 10 ** Math.floor(Math.log10(span / 10));
  for (let i = 0; i < 40; i++) {
    for (const f of [1, 2, 5]) {
      const step = f * mag;
      const count = Math.floor(span / step + 1e-9) + 1;
      const chars = Math.max(
        barNumber(from).length,
        barNumber(to).length,
        barNumber(from + step).length,
      );
      if (count <= 9 && (step / span) * width >= chars * BAR_CHAR_W + 12)
        return step;
    }
    mag *= 10;
  }
  return span;
}

/** Where a bars op puts everything: the axis bounds and ticks, the plot box,
 * and the band each row takes. Values outside the axis are not checked here. */
function barLayout(op) {
  const x = op.x ?? 40;
  const y = op.y ?? 40;
  const w = op.w ?? 880;
  const h = op.h ?? 520;
  const axis = op.axis ?? {};
  const spans = op.rows.flatMap((r) => r.spans);
  const marks = (op.marks ?? []).map((m) => m.at);
  const from = axis.from ?? Math.min(0, ...spans.map((s) => s.start), ...marks);
  const to = axis.to ?? Math.max(...spans.map((s) => s.end), ...marks);
  const longest = Math.max(0, ...op.rows.map((r) => r.label.length));
  const labelW = Math.min(w * 0.3, Math.max(40, longest * BAR_CHAR_W + 20));
  const px0 = x + labelW;
  const px1 = x + w - BAR_RIGHT_PAD;
  const ok = to > from && px1 - px0 >= 60;
  const sx = (v) => (ok ? px0 + ((v - from) / (to - from)) * (px1 - px0) : px0);
  // Mark labels sit in rows above the plot: each in the first row where it
  // clears the labels already there, so two near marks never print over
  // each other.
  const markLabels = [];
  const markRows = [];
  (op.marks ?? []).forEach((mark, n) => {
    if (mark.label === undefined) return;
    const half = (mark.label.length * BAR_CHAR_W) / 2;
    const cx = Math.max(x + half, Math.min(sx(mark.at), x + w - half));
    let row = markRows.findIndex((taken) =>
      taken.every(([a, b]) => cx + half + 8 <= a || cx - half - 8 >= b),
    );
    if (row < 0) {
      row = markRows.length;
      markRows.push([]);
    }
    markRows[row].push([cx - half, cx + half]);
    markLabels[n] = { x: cx, y: y + 12 + row * BAR_LINE_H, half };
  });
  const markRoom = markRows.length ? 14 + BAR_LINE_H * markRows.length : 10;
  const axisY =
    y + h - BAR_TICK_ROOM - (axis.label !== undefined ? BAR_TICK_ROOM : 0);
  const plotTop = y + markRoom;
  const band = (axisY - plotTop) / Math.max(1, op.rows.length);
  const step = axis.step ?? (ok ? barStep(from, to, px1 - px0) : 1);
  const ticks = [];
  if (ok && step > 0) {
    const first = Math.ceil(from / step - 1e-9) * step;
    for (let k = 0; ; k++) {
      const v = round(first + k * step, 6);
      if (v > to + step * 1e-9 || k > BOARD_LIMITS.barTicks) break;
      ticks.push(v);
    }
  }
  return {
    x,
    y,
    w,
    h,
    from,
    to,
    step,
    ticks,
    px0,
    px1,
    plotTop,
    axisY,
    band,
    sx,
    markLabels,
  };
}

/** The ordinary elements (no author) a bars op stands for: the app turns
 * every value into a position, so the model never computes a coordinate. */
function expandBars(op) {
  const L = barLayout(op);
  const { sx, axisY, plotTop, band } = L;
  const out = [
    {
      id: op.id,
      type: "rect",
      x: r1(L.x),
      y: r1(L.y),
      w: r1(L.w),
      h: r1(L.h),
      fill: "none",
      stroke: "none",
    },
  ];
  L.ticks.forEach((t, k) =>
    out.push({
      id: `${op.id}.grid-${k + 1}`,
      type: "line",
      x1: r1(sx(t)),
      y1: r1(plotTop),
      x2: r1(sx(t)),
      y2: r1(axisY),
      stroke: "gray",
      strokeWidth: 1,
      opacity: 0.35,
    }),
  );
  out.push({
    id: `${op.id}.axis`,
    type: "line",
    x1: r1(L.px0),
    y1: r1(axisY),
    x2: r1(L.px1),
    y2: r1(axisY),
  });
  L.ticks.forEach((t, k) =>
    out.push({
      id: `${op.id}.tick-${k + 1}`,
      type: "text",
      x: r1(sx(t)),
      y: r1(axisY + 12),
      text: barNumber(t),
      anchor: "middle",
    }),
  );
  if (op.axis?.label !== undefined)
    out.push({
      id: `${op.id}.axis-label`,
      type: "text",
      x: r1((L.px0 + L.px1) / 2),
      y: r1(axisY + BAR_TICK_ROOM + 12),
      text: op.axis.label,
      anchor: "middle",
    });
  const barH = Math.min(40, band * 0.6);
  // Where every bar is, before any label is placed, so a label outside its
  // bar can keep clear of all of them.
  const bars = op.rows.map((row, i) => {
    const mid = plotTop + band * (i + 0.5);
    return row.spans.map((span) => {
      const bx = sx(span.start);
      return { span, mid, bx, bw: Math.max(2, sx(span.end) - bx) };
    });
  });
  const markXs = (op.marks ?? []).map((m) => sx(m.at));
  const clearOfMarks = (x0, x1) =>
    markXs.every((m) => m <= x0 - BAR_MARK_CLEAR || m >= x1 + BAR_MARK_CLEAR);
  // Boxes a span's label must not cover: every bar, the mark labels, and
  // each label placed so far.
  const taken = bars.flat().map((b) => ({
    x0: b.bx - 2,
    x1: b.bx + b.bw + 2,
    y0: b.mid - barH / 2,
    y1: b.mid + barH / 2,
  }));
  // The axis and its tick labels.
  taken.push({ x0: L.x, x1: L.x + L.w, y0: axisY - 2, y1: axisY + 22 });
  L.markLabels.forEach((m) => {
    if (m)
      taken.push({
        x0: m.x - m.half,
        x1: m.x + m.half,
        y0: m.y - BAR_LINE_H / 2,
        y1: m.y + BAR_LINE_H / 2,
      });
  });
  const free = (x0, x1, y) =>
    x0 >= L.px0 &&
    x1 <= L.px1 + BAR_RIGHT_PAD &&
    clearOfMarks(x0, x1) &&
    taken.every(
      (t) =>
        x1 <= t.x0 ||
        x0 >= t.x1 ||
        y + BAR_LINE_H / 2 <= t.y0 ||
        y - BAR_LINE_H / 2 >= t.y1,
    );
  op.rows.forEach((row, i) => {
    const mid = plotTop + band * (i + 0.5);
    out.push({
      id: `${op.id}.row-${row.id}`,
      type: "text",
      x: r1(L.px0 - 10),
      y: r1(mid),
      text: row.label,
      anchor: "end",
    });
    bars[i].forEach(({ span, bx, bw }, n) => {
      const id = `${op.id}.${span.id ?? `${row.id}-${n + 1}`}`;
      const colour = TONE_COLOR[span.tone] ?? "gray";
      const bar = {
        id,
        type: "rect",
        x: r1(bx),
        y: r1(mid - barH / 2),
        w: r1(bw),
        h: r1(barH),
        rx: 3,
        fill: colour,
        stroke: colour,
      };
      out.push(bar);
      if (span.label === undefined) return;
      const need = span.label.length * BAR_CHAR_W;
      const place = (x, y, anchor) => {
        const x0 =
          anchor === "start" ? x : anchor === "end" ? x - need : x - need / 2;
        taken.push({ x0, x1: x0 + need, y0: y - BAR_LINE_H / 2, y1: y + BAR_LINE_H / 2 }); // prettier-ignore
        out.push({ id: `${id}.label`, type: "text", text: span.label, x: r1(x), y: r1(y), anchor }); // prettier-ignore
      };
      // Inside when it fits on one line (the lint's own measure) and no mark
      // runs through it; when a mark crosses the middle of the bar, in the
      // widest stretch of the bar between marks that holds it.
      if (
        barH >= 24 &&
        Math.floor((bw - 12) / BAR_CHAR_W) >= span.label.length
      ) {
        const cx = bx + bw / 2;
        if (clearOfMarks(cx - need / 2, cx + need / 2)) {
          bar.label = span.label;
          return;
        }
        const cuts = [
          bx + 6,
          ...markXs
            .filter((m) => m > bx && m < bx + bw)
            .sort((a, b) => a - b)
            .flatMap((m) => [m - BAR_MARK_CLEAR, m + BAR_MARK_CLEAR]),
          bx + bw - 6,
        ];
        let widest;
        for (let k = 0; k + 1 < cuts.length; k += 2)
          if (!widest || cuts[k + 1] - cuts[k] > widest[1] - widest[0])
            widest = [cuts[k], cuts[k + 1]];
        if (widest && widest[1] - widest[0] >= need) {
          place((widest[0] + widest[1]) / 2, mid, "middle");
          return;
        }
      }
      // Else beside the bar, after it then before it, in clear space; else
      // above the bar, then below it, moved along to dodge a mark.
      if (free(bx + bw + 6, bx + bw + 6 + need, mid))
        return place(bx + bw + 6, mid, "start");
      if (free(bx - 6 - need, bx - 6, mid)) return place(bx - 6, mid, "end");
      const cx = bx + bw / 2;
      const centres = [
        cx,
        ...markXs.flatMap((m) => [
          m - BAR_MARK_CLEAR - need / 2,
          m + BAR_MARK_CLEAR + need / 2,
        ]),
      ]
        .filter((c) => Math.abs(c - cx) <= need / 2 + bw / 2 + 20)
        .sort((a, b) => Math.abs(a - cx) - Math.abs(b - cx));
      for (const y of [mid - barH / 2 - 10, mid + barH / 2 + 10])
        for (const c of centres)
          if (free(c - need / 2, c + need / 2, y)) return place(c, y, "middle");
      place(cx, mid - barH / 2 - 10, "middle");
    });
  });
  (op.marks ?? []).forEach((mark, n) => {
    const colour = TONE_COLOR[mark.tone ?? "accent"];
    const mx = r1(sx(mark.at));
    out.push({
      id: `${op.id}.mark-${n + 1}`,
      type: "line",
      x1: mx,
      y1: r1(plotTop - (mark.label !== undefined ? 4 : 0)),
      x2: mx,
      y2: r1(axisY),
      stroke: colour,
      strokeWidth: 2,
      dash: true,
    });
    const at = L.markLabels[n];
    if (at)
      out.push({
        id: `${op.id}.mark-${n + 1}.label`,
        type: "text",
        x: r1(at.x),
        y: r1(at.y),
        text: mark.label,
        anchor: "middle",
        bold: true,
        color: colour,
      });
  });
  return out;
}

// ---------------------------------------------------------------------------
// Applying changes
// ---------------------------------------------------------------------------

/** Drops connectors and callouts whose ends are gone, until stable. */
function dropDangling(elements) {
  let list = elements;
  for (;;) {
    const ids = new Set(list.map((e) => e.id));
    const kept = list.filter((e) =>
      e.type === "connector"
        ? ids.has(e.from) && ids.has(e.to)
        : e.type === "callout"
          ? ids.has(e.target)
          : true,
    );
    if (kept.length === list.length) return kept;
    list = kept;
  }
}

/** Replays a normalized change on a board. Pure: the input is not touched. */
export function applyChange(elements, change, author) {
  let list = elements.map((e) => clone(e));
  for (const op of change.ops) {
    if (op.op === "add") {
      for (const el of op.elements) list.push({ ...clone(el), author });
    } else if (op.op === "update") {
      list = list.map((el) => {
        if (el.id !== op.id) return el;
        const next = { ...el };
        for (const [key, value] of Object.entries(op.set)) {
          if (IMMUTABLE.includes(key)) continue;
          if (value === null) delete next[key];
          else next[key] = clone(value);
        }
        return next;
      });
    } else if (op.op === "remove") {
      list = list.filter(
        (el) =>
          !op.ids.some((id) => el.id === id || el.id.startsWith(`${id}.`)),
      );
      list = dropDangling(list);
    } else if (op.op === "clear") {
      list = [];
    } else if (op.op === "sequence") {
      for (const el of expandSequence(op)) list.push({ ...el, author });
    } else if (op.op === "boxes") {
      for (const el of expandBoxes(op)) list.push({ ...el, author });
    } else if (op.op === "bars") {
      for (const el of expandBars(op)) list.push({ ...el, author });
    }
  }
  return list;
}

// ---------------------------------------------------------------------------
// Normalizing a change
// ---------------------------------------------------------------------------

const MAX_PROBLEMS = 40;

/** An array of a known size, checked before anything iterates it. */
function listOf(value, where, min, max, problems) {
  if (!Array.isArray(value)) {
    problems.push(`${where} must be an array`);
    return undefined;
  }
  if (value.length < min || value.length > max) {
    problems.push(`${where} must hold ${min}-${max} items`);
    return undefined;
  }
  return value;
}

/** Reads one optional or required field with its validator. */
function field(raw, key, validator, where, problems, required = false) {
  const value = own(raw, key);
  if (value === undefined) {
    if (required) problems.push(`${where}.${key} is required`);
    return undefined;
  }
  try {
    return validator(value);
  } catch (error) {
    problems.push(`${where}.${key} ${error.message}`);
    return undefined;
  }
}

/** The geometry keys shared by both macros, with the box kept on the canvas. */
function readFrame(raw, where, problems) {
  const out = {};
  const x = field(raw, "x", X, where, problems);
  const y = field(raw, "y", Y, where, problems);
  const w = field(raw, "w", number(50, 1040), where, problems);
  const h = field(raw, "h", number(50, 680), where, problems);
  if (x !== undefined) out.x = x;
  if (y !== undefined) out.y = y;
  if (w !== undefined) out.w = w;
  if (h !== undefined) out.h = h;
  return out;
}

/** Checks the ids a macro would create against the board and each other. */
function checkCreated(created, where, scene, problems) {
  const taken = new Set(scene.map((e) => e.id));
  for (const el of created) {
    if (!BOARD_ID.test(el.id))
      problems.push(
        `${where}: the id "${el.id}" it would create is not a valid element id`,
      );
    else if (LEARNER_ID.test(el.id.split(".")[0]))
      problems.push(
        `${where}: the id "${el.id}" it would create starts with ${LEARNER_PREFIX}<number>, which is reserved for the learner`,
      );
    else if (taken.has(el.id))
      problems.push(
        `${where}: the id "${el.id}" it would create is already used`,
      );
    taken.add(el.id);
  }
}

function readSequence(raw, where, scene, problems, stamp) {
  const before = problems.length;
  const op = { op: "sequence" };
  op.id = field(raw, "id", reference, where, problems, true);
  const partiesRaw = listOf(
    own(raw, "parties"),
    `${where}.parties`,
    BOARD_LIMITS.sequenceParties[0],
    BOARD_LIMITS.sequenceParties[1],
    problems,
  );
  const parties = [];
  const partyIds = new Set();
  (partiesRaw ?? []).forEach((p, i) => {
    const at = `${where}.parties[${i}]`;
    if (!plain(p)) return problems.push(`${at} must be an object`);
    const id = field(p, "id", identifier, at, problems, true);
    const text = field(p, "label", label, at, problems, true);
    if (id !== undefined && partyIds.has(id))
      problems.push(`${at}.id "${id}" is repeated`);
    if (id !== undefined && text !== undefined) {
      partyIds.add(id);
      parties.push({ id, label: text });
    }
  });
  const messagesRaw = listOf(
    own(raw, "messages"),
    `${where}.messages`,
    BOARD_LIMITS.sequenceMessages[0],
    BOARD_LIMITS.sequenceMessages[1],
    problems,
  );
  const messages = [];
  const messageIds = new Set();
  (messagesRaw ?? []).forEach((m, i) => {
    const at = `${where}.messages[${i}]`;
    if (!plain(m)) return problems.push(`${at} must be an object`);
    const message = {};
    const id = field(m, "id", identifier, at, problems);
    if (id !== undefined) {
      if (messageIds.has(id)) problems.push(`${at}.id "${id}" is repeated`);
      messageIds.add(id);
      message.id = id;
    }
    const known = (value) => {
      if (typeof value !== "string" || !partyIds.has(value))
        fail("must be the id of one of the parties");
      return value;
    };
    message.from = field(m, "from", known, at, problems, true);
    message.to = field(m, "to", known, at, problems, true);
    if (message.from !== undefined && message.from === message.to)
      problems.push(`${at}.to must differ from from`);
    const text = field(m, "label", label, at, problems);
    if (text !== undefined) message.label = text;
    const style = field(
      m,
      "style",
      oneOf(["solid", "dashed", "blocked"]),
      at,
      problems,
    );
    if (style !== undefined) message.style = style;
    messages.push(message);
  });
  Object.assign(op, readFrame(raw, where, problems));
  if (op.x !== undefined && op.x + (op.w ?? 880) > 1000)
    problems.push(`${where}.x + w must stay within 1000`);
  if (op.y !== undefined && op.y + (op.h ?? 530) > 640)
    problems.push(`${where}.y + h must stay within 640`);
  if (problems.length > before) return undefined;
  op.parties = parties;
  op.messages = messages;
  if (stamp || own(raw, "layout") === MACRO_LAYOUT) op.layout = MACRO_LAYOUT;
  checkCreated(expandSequence(op), where, scene, problems);
  return problems.length === before ? op : undefined;
}

function readBoxes(raw, where, scene, problems, stamp) {
  const before = problems.length;
  const op = { op: "boxes" };
  op.id = field(raw, "id", reference, where, problems, true);
  const nodesRaw = listOf(
    own(raw, "nodes"),
    `${where}.nodes`,
    1,
    BOARD_LIMITS.boxNodes,
    problems,
  );
  const nodes = [];
  const nodeIds = new Set();
  const cells = new Set();
  (nodesRaw ?? []).forEach((nd, i) => {
    const at = `${where}.nodes[${i}]`;
    if (!plain(nd)) return problems.push(`${at} must be an object`);
    const id = field(nd, "id", identifier, at, problems, true);
    const text = field(nd, "label", label, at, problems, true);
    const col = field(nd, "col", integer(0, 5), at, problems, true);
    const row = field(nd, "row", integer(0, 5), at, problems, true);
    const tone = field(
      nd,
      "tone",
      oneOf(Object.keys(TONE_COLOR)),
      at,
      problems,
    );
    if (id !== undefined && nodeIds.has(id))
      problems.push(`${at}.id "${id}" is repeated`);
    if (col !== undefined && row !== undefined) {
      if (cells.has(`${col},${row}`))
        problems.push(`${at} shares col ${col} row ${row} with another node`);
      cells.add(`${col},${row}`);
    }
    if (id !== undefined) nodeIds.add(id);
    if (
      id !== undefined &&
      text !== undefined &&
      col !== undefined &&
      row !== undefined
    ) {
      const node = { id, label: text, col, row };
      if (tone !== undefined) node.tone = tone;
      nodes.push(node);
    }
  });
  const edgesRaw =
    own(raw, "edges") === undefined
      ? []
      : listOf(
          own(raw, "edges"),
          `${where}.edges`,
          0,
          BOARD_LIMITS.boxEdges,
          problems,
        );
  const edges = [];
  (edgesRaw ?? []).forEach((e, i) => {
    const at = `${where}.edges[${i}]`;
    if (!plain(e)) return problems.push(`${at} must be an object`);
    const known = (value) => {
      if (typeof value !== "string" || !nodeIds.has(value))
        fail("must be the id of one of the nodes");
      return value;
    };
    const from = field(e, "from", known, at, problems, true);
    const to = field(e, "to", known, at, problems, true);
    if (from !== undefined && from === to)
      problems.push(`${at}.to must differ from from`);
    const text = field(e, "label", label, at, problems);
    if (from !== undefined && to !== undefined) {
      const edge = { from, to };
      if (text !== undefined) edge.label = text;
      edges.push(edge);
    }
  });
  Object.assign(op, readFrame(raw, where, problems));
  if (op.x !== undefined && op.x + (op.w ?? 880) > 1000)
    problems.push(`${where}.x + w must stay within 1000`);
  if (op.y !== undefined && op.y + (op.h ?? 520) > 640)
    problems.push(`${where}.y + h must stay within 640`);
  if (problems.length > before) return undefined;
  op.nodes = nodes;
  op.edges = edges;
  if (stamp || own(raw, "layout") === MACRO_LAYOUT) op.layout = MACRO_LAYOUT;
  checkCreated(expandBoxes(op), where, scene, problems);
  return problems.length === before ? op : undefined;
}

const VALUE = number(-1e9, 1e9, 3);
const tone = oneOf(Object.keys(TONE_COLOR));

function readBars(raw, where, scene, problems) {
  const before = problems.length;
  const op = { op: "bars" };
  op.id = field(raw, "id", reference, where, problems, true);
  const rowsRaw =
    own(raw, "rows") === undefined
      ? []
      : listOf(
          own(raw, "rows"),
          `${where}.rows`,
          0,
          BOARD_LIMITS.barRows,
          problems,
        );
  const rows = [];
  const rowIds = new Set();
  (rowsRaw ?? []).forEach((r, i) => {
    const at = `${where}.rows[${i}]`;
    if (!plain(r)) return problems.push(`${at} must be an object`);
    const id = field(r, "id", identifier, at, problems, true);
    const text = field(r, "label", str(1, 24), at, problems, true);
    if (id !== undefined && rowIds.has(id))
      problems.push(`${at}.id "${id}" is repeated`);
    if (id !== undefined) rowIds.add(id);
    const spansRaw = listOf(
      own(r, "spans"),
      `${at}.spans`,
      1,
      BOARD_LIMITS.barSpans,
      problems,
    );
    const spans = [];
    (spansRaw ?? []).forEach((s, k) => {
      const sat = `${at}.spans[${k}]`;
      if (!plain(s)) return problems.push(`${sat} must be an object`);
      const span = {};
      const sid = field(s, "id", identifier, sat, problems);
      if (sid !== undefined) span.id = sid;
      span.start = field(s, "start", VALUE, sat, problems, true);
      span.end = field(s, "end", VALUE, sat, problems, true);
      if (
        span.start !== undefined &&
        span.end !== undefined &&
        span.end <= span.start
      )
        problems.push(`${sat}.end must be greater than start`);
      const spanLabel = field(s, "label", str(1, 32), sat, problems);
      if (spanLabel !== undefined) span.label = spanLabel;
      const spanTone = field(s, "tone", tone, sat, problems);
      if (spanTone !== undefined) span.tone = spanTone;
      spans.push(span);
    });
    if (id !== undefined && text !== undefined)
      rows.push({ id, label: text, spans });
  });
  const axisRaw = own(raw, "axis");
  if (axisRaw !== undefined) {
    if (!plain(axisRaw)) problems.push(`${where}.axis must be an object`);
    else {
      const at = `${where}.axis`;
      const axis = {};
      for (const [key, validator] of [
        ["from", VALUE],
        ["to", VALUE],
        ["step", number(0.001, 1e9, 3)],
        ["label", str(1, 60)],
      ]) {
        const value = field(axisRaw, key, validator, at, problems);
        if (value !== undefined) axis[key] = value;
      }
      op.axis = axis;
    }
  }
  const marksRaw =
    own(raw, "marks") === undefined
      ? []
      : listOf(
          own(raw, "marks"),
          `${where}.marks`,
          0,
          BOARD_LIMITS.barMarks,
          problems,
        );
  const marks = [];
  (marksRaw ?? []).forEach((m, i) => {
    const at = `${where}.marks[${i}]`;
    if (!plain(m)) return problems.push(`${at} must be an object`);
    const mark = { at: field(m, "at", VALUE, at, problems, true) };
    const text = field(m, "label", str(1, 24), at, problems);
    if (text !== undefined) mark.label = text;
    const markTone = field(m, "tone", tone, at, problems);
    if (markTone !== undefined) mark.tone = markTone;
    marks.push(mark);
  });
  Object.assign(op, readFrame(raw, where, problems));
  if (op.x !== undefined && op.x + (op.w ?? 880) > 1000)
    problems.push(`${where}.x + w must stay within 1000`);
  if (op.y !== undefined && op.y + (op.h ?? 520) > 640)
    problems.push(`${where}.y + h must stay within 640`);
  if (problems.length > before) return undefined;
  if (rows.length === 0 && marks.length === 0) {
    problems.push(`${where} needs at least one row or one mark`);
    return undefined;
  }
  op.rows = rows;
  if (marks.length) op.marks = marks;
  const L = barLayout(op);
  const range = `${barNumber(L.from)}..${barNumber(L.to)}`;
  if (!(L.to > L.from))
    problems.push(`${where}.axis.to must be greater than axis.from`);
  else {
    rows.forEach((row, i) =>
      row.spans.forEach((s, k) => {
        if (s.start < L.from || s.end > L.to)
          problems.push(
            `${where}.rows[${i}].spans[${k}] runs ${barNumber(s.start)}..${barNumber(s.end)}, outside the axis ${range}`,
          );
      }),
    );
    marks.forEach((m, i) => {
      if (m.at < L.from || m.at > L.to)
        problems.push(
          `${where}.marks[${i}].at ${barNumber(m.at)} is outside the axis ${range}`,
        );
    });
    if (L.ticks.length > BOARD_LIMITS.barTicks)
      problems.push(
        `${where}.axis.step gives more than ${BOARD_LIMITS.barTicks} ticks: use a larger step or leave it out`,
      );
  }
  if (L.px1 - L.px0 < 60)
    problems.push(`${where}.w leaves too little room for the bars`);
  if (L.band < 20)
    problems.push(
      `${where}.h is too small for ${rows.length} rows: each needs at least 20 units`,
    );
  if (problems.length > before) return undefined;
  checkCreated(expandBars(op), where, scene, problems);
  return problems.length === before ? op : undefined;
}

const identifier = (value) => {
  if (typeof value !== "string" || !LOCAL_ID.test(value))
    fail(
      "must be lowercase letters, digits and hyphens, starting with a letter, at most 32 characters",
    );
  return value;
};

const hasId = (scene, id) =>
  scene.some((e) => e.id === id || e.id.startsWith(`${id}.`));

function readOp(raw, i, scene, problems, allowed, stamp) {
  const where = `ops[${i}]`;
  if (!plain(raw)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const name = own(raw, "op");
  if (typeof name !== "string" || !OPS.includes(name)) {
    problems.push(`${where}.op must be one of ${OPS.join(", ")}`);
    return undefined;
  }
  if (!allowed.includes(name)) {
    problems.push(
      `${where}.op "${name}" is not allowed here (allowed: ${allowed.join(", ")})`,
    );
    return undefined;
  }
  const before = problems.length;
  const done = (op) => (problems.length === before ? op : undefined);
  const byId = new Map(scene.map((e) => [e.id, e]));
  if (name === "clear") {
    if (i !== 0)
      problems.push(`${where}: clear is only allowed as the first op`);
    return done({ op: "clear" });
  }
  if (name === "sequence")
    return readSequence(raw, where, scene, problems, stamp);
  if (name === "boxes") return readBoxes(raw, where, scene, problems, stamp);
  if (name === "bars") return readBars(raw, where, scene, problems);
  if (name === "add") {
    const list = listOf(
      own(raw, "elements"),
      `${where}.elements`,
      1,
      BOARD_LIMITS.boardElements,
      problems,
    );
    const added = [];
    const seen = new Set(byId.keys());
    (list ?? []).forEach((rawEl, k) => {
      const at = `${where}.elements[${k}]`;
      const el = readElement(rawEl, at, problems, TYPES);
      if (!el) return;
      if (LEARNER_ID.test(el.id.split(".")[0])) {
        problems.push(
          `${at}.id "${el.id}" starts with ${LEARNER_PREFIX}<number>, which is reserved for the learner`,
        );
        return;
      }
      if (seen.has(el.id))
        problems.push(`${at}.id "${el.id}" is already used on the board`);
      seen.add(el.id);
      added.push([el, at]);
    });
    for (const [el] of added) byId.set(el.id, el);
    for (const [el, at] of added)
      checkRefs(el, at, (id) => byId.get(id), problems);
    return done({ op: "add", elements: added.map(([el]) => el) });
  }
  if (name === "update") {
    const id = own(raw, "id");
    const target = typeof id === "string" ? byId.get(id) : undefined;
    if (!target)
      problems.push(
        `${where}.id "${String(id).slice(0, 60)}" is not an element on the board`,
      );
    const set = own(raw, "set");
    if (!plain(set)) {
      problems.push(`${where}.set must be an object`);
      return undefined;
    }
    for (const key of IMMUTABLE)
      if (Object.hasOwn(set, key))
        problems.push(`${where}.set.${key} cannot be changed`);
    if (!target) return undefined;
    const fields = fieldsOf(target.type);
    const out = {};
    for (const key of Object.keys(fields)) {
      const value = own(set, key);
      if (value === undefined) continue;
      if (value === null) {
        if (REQUIRED[target.type].includes(key))
          problems.push(`${where}.set.${key} cannot be removed`);
        else out[key] = null;
        continue;
      }
      try {
        out[key] = fields[key](value);
      } catch (error) {
        problems.push(`${where}.set.${key} ${error.message}`);
      }
    }
    if (Object.keys(out).length === 0 && problems.length === before)
      problems.push(`${where}.set has no field this ${target.type} can change`);
    if (problems.length === before) {
      const merged = { ...target };
      for (const [key, value] of Object.entries(out)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      if (merged.type === "connector" && merged.from === merged.to)
        problems.push(`${where}.set.to must differ from from`);
      checkRefs(merged, `${where}.set`, (ref) => byId.get(ref), problems);
    }
    return done({ op: "update", id, set: out });
  }
  // remove
  const ids = listOf(
    own(raw, "ids"),
    `${where}.ids`,
    1,
    BOARD_LIMITS.boardElements,
    problems,
  );
  const clean = [];
  (ids ?? []).forEach((id, k) => {
    if (typeof id !== "string" || !hasId(scene, id))
      problems.push(
        `${where}.ids[${k}] "${String(id).slice(0, 60)}" is not an element on the board`,
      );
    else if (!clean.includes(id)) clean.push(id);
  });
  return done({ op: "remove", ids: clean });
}

// ---------------------------------------------------------------------------
// Fitting a figure to the canvas
// ---------------------------------------------------------------------------

/** The frame a macro op takes when it gives none. */
const MACRO_FRAME = {
  sequence: { x: 40, y: 30, w: 880, h: 530 },
  boxes: { x: 40, y: 40, w: 880, h: 520 },
  bars: { x: 40, y: 40, w: 880, h: 520 },
};
/** The clear margin a figure keeps inside the canvas edge. */
const FIT_MARGIN = 8;
/** A figure is shrunk to fit by at most this much; one that needs more is
 * left as drawn, for the lint to refuse. */
const FIT_LEAST = 0.85;

/** Path data with every coordinate mapped by (v * s + t), radii scaled. */
function mapPath(d, s, tx, ty) {
  const out = [];
  let cmd = "";
  let k = 0;
  let firstPair = true;
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < d.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(d);
    if (!m) break;
    pos = TOKEN.lastIndex;
    if (m[1] !== undefined) {
      cmd = m[1];
      k = 0;
      out.push(cmd);
      continue;
    }
    const n = Number(m[2]);
    const up = cmd.toUpperCase();
    const arity = ARITY[up];
    const i = k % arity;
    k += 1;
    // The first pair of a path is absolute even after "m".
    const rel = cmd !== up && !(up === "M" && firstPair);
    let role;
    if (up === "H") role = "x";
    else if (up === "V") role = "y";
    else if (up === "A")
      role = i < 2 ? "r" : i < 5 ? "keep" : i === 5 ? "x" : "y";
    else role = i % 2 === 0 ? "x" : "y";
    if (up === "M" && i === 1) firstPair = false;
    let v = n;
    if (role === "r") v = n * s;
    else if (role === "x") v = n * s + (rel ? 0 : tx);
    else if (role === "y") v = n * s + (rel ? 0 : ty);
    out.push(String(round(v, 1)));
  }
  return out.join(" ");
}

/** One element of an add op, every position mapped by (v * s + t). */
function mapElement(el, s, tx, ty) {
  const X = (v) => round(v * s + tx, 1);
  const Y = (v) => round(v * s + ty, 1);
  const S = (v) => round(v * s, 1);
  const out = { ...el };
  if (el.type === "rect")
    Object.assign(out, { x: X(el.x), y: Y(el.y), w: S(el.w), h: S(el.h) });
  else if (el.type === "ellipse")
    Object.assign(out, { cx: X(el.cx), cy: Y(el.cy), rx: S(el.rx), ry: S(el.ry) }); // prettier-ignore
  else if (el.type === "line")
    Object.assign(out, { x1: X(el.x1), y1: Y(el.y1), x2: X(el.x2), y2: Y(el.y2) }); // prettier-ignore
  else if (el.type === "polygon")
    out.points = el.points.map(([x, y]) => [X(x), Y(y)]);
  else if (el.type === "text") Object.assign(out, { x: X(el.x), y: Y(el.y) });
  else if (el.type === "path") out.d = mapPath(el.d, s, tx, ty);
  return out;
}

/** The box around everything a figure draws (callouts aside, which the
 * figure places in clear space itself). */
function figureBounds(scene) {
  const byId = new Map(scene.map((el) => [el.id, el]));
  let box;
  for (const el of scene) {
    if (isInvisible(el) || el.type === "callout") continue;
    const b = elementBox(el, byId);
    if (!b) continue;
    box = box
      ? {
          x0: Math.min(box.x0, b.x),
          y0: Math.min(box.y0, b.y),
          x1: Math.max(box.x1, b.x + b.w),
          y1: Math.max(box.y1, b.y + b.h),
        }
      : { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
  }
  return box;
}

/** The shift along one axis that brings [lo, hi] inside [m, size - m]. */
const shiftInto = (lo, hi, size, m) =>
  lo < m ? m - lo : hi > size - m ? size - m - hi : 0;

/**
 * A figure drawn from nothing that reaches past the canvas edge, or into the
 * margin just inside it, is moved in when it fits, or shrunk a little (to
 * FIT_LEAST) when it is slightly too big: the model's hand placement is off
 * by a few units far more often than its picture is wrong. Returns the
 * fitted ops, or undefined when the figure already sits inside or cannot be
 * fitted (the lint then reports what is outside).
 */
function fitFigure(ops, author, allowed) {
  const { width: W, height: H } = BOARD_CANVAS;
  const m = FIT_MARGIN;
  // Inside, give or take the rounding to one decimal: fitting a fitted figure
  // changes nothing.
  const inside = (b) =>
    b.x0 >= m - 0.5 && b.y0 >= m - 0.5 && b.x1 <= W - m + 0.5 && b.y1 <= H - m + 0.5; // prettier-ignore
  let current = ops;
  let shrunk = 1;
  // Text keeps its size when the rest shrinks, so a second pass may be needed.
  for (let pass = 0; pass < 3; pass++) {
    const b = figureBounds(applyChange([], { ops: current }, author));
    if (!b) return undefined;
    if (inside(b)) return pass === 0 ? undefined : current;
    const s = Math.min(1, (W - 2 * m) / (b.x1 - b.x0), (H - 2 * m) / (b.y1 - b.y0)); // prettier-ignore
    shrunk *= s;
    if (shrunk < FIT_LEAST) return undefined;
    const tx = shiftInto(b.x0 * s, b.x1 * s, W, m);
    const ty = shiftInto(b.y0 * s, b.y1 * s, H, m);
    const mapped = current.map((op) => {
      if (op.op === "add")
        return { ...op, elements: op.elements.map((el) => mapElement(el, s, tx, ty)) }; // prettier-ignore
      const frame = MACRO_FRAME[op.op];
      if (!frame) return op;
      const f = { ...frame, ...op };
      return {
        ...op,
        x: round(f.x * s + tx, 1),
        y: round(f.y * s + ty, 1),
        w: round(f.w * s, 1),
        h: round(f.h * s, 1),
      };
    });
    const { change } = normalizeChange({ ops: mapped }, [], {
      author,
      allowedOps: allowed,
      fit: false,
    });
    if (!change) return undefined;
    current = change.ops;
  }
  const b = figureBounds(applyChange([], { ops: current }, author));
  return b && inside(b) ? current : undefined;
}

/**
 * Rebuilds an untrusted change against the board as it stands. Every problem
 * is reported, each naming its op (ops[2].elements[0].fill ...). A change with
 * problems is never returned.
 */
export function normalizeChange(raw, currentElements, options = {}) {
  const problems = [];
  const author = options.author === "question" ? "question" : "tutor";
  const allowed = Array.isArray(options.allowedOps) ? options.allowedOps : OPS;
  const stop = () => ({
    change: undefined,
    problems: problems.slice(0, MAX_PROBLEMS),
  });
  if (!plain(raw)) {
    problems.push("change must be an object with ops");
    return stop();
  }
  const opsRaw = listOf(
    own(raw, "ops"),
    "ops",
    1,
    BOARD_LIMITS.opsPerChange,
    problems,
  );
  const summary = field(
    raw,
    "summary",
    (v) => {
      const t = cleanText(v, 0, BOARD_LIMITS.summaryChars);
      return t === "" ? undefined : t;
    },
    "change",
    problems,
  );
  if (!opsRaw) return stop();
  let scene = Array.isArray(currentElements) ? currentElements : [];
  const ops = [];
  opsRaw.forEach((rawOp, i) => {
    // A change accepted now is laid out the current way; a saved one being
    // replayed keeps the layout it was saved with.
    const op = readOp(rawOp, i, scene, problems, allowed, !options.replay);
    if (op) {
      ops.push(op);
      scene = applyChange(scene, { ops: [op] }, author);
    }
  });
  if (problems.length === 0) {
    if (scene.length > BOARD_LIMITS.boardElements)
      problems.push(
        `the board would hold ${scene.length} elements (at most ${BOARD_LIMITS.boardElements})`,
      );
    else if (JSON.stringify(scene).length > BOARD_LIMITS.serializedChars)
      problems.push(
        `the board would be larger than ${BOARD_LIMITS.serializedChars} characters`,
      );
  }
  if (problems.length > 0) return stop();
  // A figure drawn from nothing (on an empty board, or after a clear) is
  // fitted inside the canvas.
  const fresh =
    !(Array.isArray(currentElements) && currentElements.length) ||
    ops[0]?.op === "clear";
  const drawn = ops.filter((op) => op.op !== "clear");
  if (
    options.fit !== false &&
    fresh &&
    drawn.length &&
    drawn.every((op) => FIGURE_OPS.includes(op.op))
  ) {
    const fitted = fitFigure(drawn, author, allowed);
    if (fitted) ops.splice(ops.length - drawn.length, drawn.length, ...fitted);
  }
  const change = { ops };
  if (summary !== undefined) change.summary = summary;
  return { change, problems: [] };
}

/** The board after replaying records up to and including `version` (default:
 * all of them). A record that does not hold up against the board so far is
 * skipped; this never throws. */
export function sceneAt(records, version) {
  let scene = [];
  if (!Array.isArray(records)) return scene;
  for (const record of records) {
    try {
      if (!plain(record)) continue;
      const v = own(record, "version");
      if (version !== undefined && !(typeof v === "number" && v <= version))
        continue;
      const author =
        own(record, "source") === "question" ? "question" : "tutor";
      const { change } = normalizeChange(
        { ops: own(record, "ops"), summary: own(record, "summary") },
        scene,
        // A saved change was fitted when it was first accepted; fitting it
        // again would move the board under a learner drawing saved over it.
        { author, fit: false, replay: true },
      );
      if (change) scene = applyChange(scene, change, author);
    } catch {
      // Defensive: saved data never breaks the page.
    }
  }
  return scene;
}

// ---------------------------------------------------------------------------
// Learner drawings
// ---------------------------------------------------------------------------

/** A learner's drawing over a board. The author is always "learner"; ids may
 * not collide with the board's. */
export function normalizeDrawing(raw, baseElements) {
  const problems = [];
  const stop = () => ({
    drawing: undefined,
    problems: problems.slice(0, MAX_PROBLEMS),
  });
  if (!plain(raw)) {
    problems.push("drawing must be an object");
    return stop();
  }
  const base = field(
    raw,
    "base",
    integer(-1, 1_000_000),
    "drawing",
    problems,
    true,
  );
  const list = listOf(
    own(raw, "elements"),
    "elements",
    1,
    BOARD_LIMITS.drawingElements,
    problems,
  );
  const baseList = Array.isArray(baseElements) ? baseElements : [];
  const byId = new Map(baseList.map((e) => [e.id, e]));
  const seen = new Set(byId.keys());
  const kept = [];
  (list ?? []).forEach((rawEl, k) => {
    const at = `elements[${k}]`;
    const el = readElement(rawEl, at, problems, DRAWING_TYPES, true);
    if (!el) return;
    if (seen.has(el.id)) problems.push(`${at}.id "${el.id}" is already used`);
    seen.add(el.id);
    kept.push([el, at]);
  });
  for (const [el] of kept) byId.set(el.id, el);
  for (const [el, at] of kept)
    checkRefs(el, at, (id) => byId.get(id), problems);
  if (problems.length > 0) return stop();
  const elements = kept.map(([el]) => ({ ...el, author: "learner" }));
  if (JSON.stringify(elements).length > BOARD_LIMITS.serializedChars) {
    problems.push(
      `the drawing is larger than ${BOARD_LIMITS.serializedChars} characters`,
    );
    return stop();
  }
  return { drawing: { base, elements }, problems: [] };
}

const SHAPE_TYPES = ["rect", "ellipse", "polygon", "text", "path"];
const RELATION_TYPES = [...SHAPE_TYPES, "line"];
const ENDPOINT_RANGE = 24;
const NEAR_RANGE = 30;

const refOf = (el) => {
  const t = el.label ?? el.text;
  return t === undefined ? el.id : `${el.id} "${t}"`;
};
const whole = (v) => Math.round(v) + 0;
const centreOf = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const within = (a, b) =>
  a.x >= b.x - 0.5 &&
  a.y >= b.y - 0.5 &&
  a.x + a.w <= b.x + b.w + 0.5 &&
  a.y + a.h <= b.y + b.h + 0.5;
const boxGap = (a, b) =>
  Math.hypot(
    Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w)),
    Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h)),
  );
const pointGap = (p, b) => boxGap({ x: p.x, y: p.y, w: 0, h: 0 }, b);

function closedish(el) {
  if (el.type === "rect" || el.type === "ellipse") return true;
  if (el.type === "polygon")
    return (
      el.closed !== false || endsMeet(el.points.map(([x, y]) => ({ x, y })))
    );
  if (el.type === "path") {
    const parsed = parsePath(el.d);
    return (
      parsed.ok &&
      (parsed.closed || endsMeet(parsed.points, parsed.start, parsed.end))
    );
  }
  return false;
}
function endsMeet(points, start = points[0], end = points[points.length - 1]) {
  if (!start || !end) return false;
  const b = boundsOf(points);
  return (
    Math.hypot(b.w, b.h) > 20 &&
    Math.hypot(start.x - end.x, start.y - end.y) <=
      Math.max(24, 0.2 * Math.hypot(b.w, b.h))
  );
}

function lineEnds(el) {
  if (el.type === "line")
    return { a: { x: el.x1, y: el.y1 }, b: { x: el.x2, y: el.y2 } };
  if (el.type === "path" && el.arrow !== undefined && el.arrow !== "none") {
    const parsed = parsePath(el.d);
    if (parsed.ok) return { a: parsed.start, b: parsed.end };
  }
  return undefined;
}

function arrowPhrase(kind, arrow, a, b) {
  if (arrow === "both") return `double arrow between ${a} and ${b}`;
  if (arrow === "end") return `${kind} from ${a} to ${b}`;
  if (arrow === "start") return `${kind} from ${b} to ${a}`;
  return `${kind} between ${a} and ${b}`;
}

/**
 * A plain-text description of a learner drawing for the model: one line per
 * learner element, with its relations to the board and to the other learner
 * elements worked out from geometry. Deterministic.
 */
export function describeDrawing(drawing, baseElements = []) {
  const learner = drawing.elements;
  const all = [...baseElements, ...learner];
  const byId = new Map(all.map((e) => [e.id, e]));
  const boxes = new Map();
  for (const el of all) {
    const box = elementBox(el, byId);
    if (box) boxes.set(el.id, box);
  }
  const visible = [...baseElements.filter((e) => !isInvisible(e)), ...learner];
  const targets = visible.filter(
    (e) => RELATION_TYPES.includes(e.type) && boxes.has(e.id),
  );
  const lines = [];
  for (const el of learner) {
    const box = boxes.get(el.id) ?? { x: 0, y: 0, w: 0, h: 0 };
    let line = `${el.type} ${el.id} box (${whole(box.x)},${whole(box.y)})-(${whole(box.x + box.w)},${whole(box.y + box.h)}) stroke ${el.stroke ?? el.color ?? "ink"}`;
    if (el.fill !== undefined && el.fill !== "none") line += ` fill ${el.fill}`;
    if (el.label !== undefined) line += ` label "${el.label}"`;
    if (el.text !== undefined) line += ` text "${el.text}"`;
    const parts = [];
    const skip = new Set([el.id]);
    if (el.type === "connector") {
      const a = byId.get(el.from);
      const b = byId.get(el.to);
      if (a && b)
        parts.push(
          arrowPhrase("connector", el.arrow ?? "end", refOf(a), refOf(b)),
        );
      lines.push([line, ...parts].join("; "));
      continue;
    }
    const ends = lineEnds(el);
    if (ends) {
      const nearest = (p) => {
        let best;
        let bestGap = Infinity;
        for (const t of targets) {
          if (t.id === el.id || !SHAPE_TYPES.includes(t.type)) continue;
          const gap = pointGap(p, boxes.get(t.id));
          if (gap <= ENDPOINT_RANGE && gap < bestGap) {
            best = t;
            bestGap = gap;
          }
        }
        return best;
      };
      const a = nearest(ends.a);
      const b = nearest(ends.b);
      const kind =
        el.type === "line"
          ? el.arrow && el.arrow !== "none"
            ? "arrow"
            : "line"
          : "arrow";
      if (a) skip.add(a.id);
      if (b) skip.add(b.id);
      if (a && b && a !== b)
        parts.push(arrowPhrase(kind, el.arrow ?? "none", refOf(a), refOf(b)));
      else if (a && b) parts.push(`${kind} starts and ends at ${refOf(a)}`);
      else if (a) parts.push(`${kind} starts at ${refOf(a)}`);
      else if (b) parts.push(`${kind} ends at ${refOf(b)}`);
    }
    const found = { inside: [], encircles: [], overlaps: [], near: [] };
    const closed = closedish(el);
    for (const t of targets) {
      if (skip.has(t.id)) continue;
      const tb = boxes.get(t.id);
      const c = centreOf(tb);
      const contains =
        c.x >= box.x &&
        c.x <= box.x + box.w &&
        c.y >= box.y &&
        c.y <= box.y + box.h;
      if (closed && contains && box.w * box.h > tb.w * tb.h)
        found.encircles.push(refOf(t));
      else if (within(box, tb)) found.inside.push(refOf(t));
      else {
        const gap = boxGap(box, tb);
        if (gap === 0) found.overlaps.push(refOf(t));
        else if (gap <= NEAR_RANGE) found.near.push(refOf(t));
      }
    }
    for (const kind of ["inside", "encircles", "overlaps", "near"])
      for (const text of found[kind]) parts.push(`${kind} ${text}`);
    lines.push([line, ...parts].join("; "));
  }
  return lines.length ? lines.join("\n") : "(empty drawing)";
}

// ---------------------------------------------------------------------------
// Layout lint for authored figures
// ---------------------------------------------------------------------------

// The figure builder (src/board-figure.ts) draws a label with these numbers;
// the lint measures the same way so it agrees with what the learner sees.
const LINT_CHAR_W = 0.56 * 14;
const LINT_LINE_H = 16;
const LINT_LABEL_WRAP = ["rect", "ellipse", "polygon"];

const shortText = (value) =>
  String(value)
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/"/g, "'")
    .slice(0, 24);

/** How many lines a label wraps to at `chars` per line, the way wrapLabel
 * breaks it (greedy by word, an over-long word is cut). */
function wrappedLines(text, chars) {
  let lines = 0;
  let width = 0;
  for (let word of text.trim().split(/\s+/).filter(Boolean)) {
    while (word.length > chars) {
      if (width > 0) lines += 1;
      lines += 1;
      width = 0;
      word = word.slice(chars);
    }
    if (width === 0) {
      width = word.length;
    } else if (width + 1 + word.length <= chars) {
      width += 1 + word.length;
    } else {
      lines += 1;
      width = word.length;
    }
  }
  return width > 0 ? lines + 1 : lines;
}

/** The lines a label is drawn in, the way wrapLabel (src/lesson-figures.ts)
 * breaks it: greedy by word, an over-long word cut, the last kept line ending
 * in an ellipsis when lines are left over. */
function wrapWords(text, chars, maxLines) {
  const lines = [];
  let line = "";
  const flush = () => {
    if (line) lines.push(line);
    line = "";
  };
  for (let word of text.trim().split(/\s+/).filter(Boolean)) {
    while (word.length > chars) {
      flush();
      lines.push(word.slice(0, chars));
      word = word.slice(chars);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= chars) line += ` ${word}`;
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
    (last.length >= chars ? last.slice(0, chars - 1) : last) + "\u2026";
  return kept;
}

const overlapOf = (a, b) => ({
  w: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
  h: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
});

/**
 * A soft layout check of a board's elements, for a figure the model authored.
 * Returns problems, each `{ rule, message, ids, drop }`: `drop` names the
 * free text elements whose removal fixes the problem (never a shape).
 *   text-overlap   a free text element crosses another text or a shape's label
 *   off-canvas     an element reaches outside the 960x600 canvas
 *   label-overflow a shape's label wraps to more lines than the shape holds
 *   label-cut      an arrow's or line's label runs past the two lines drawn
 *   edge-through   an arrow is drawn through a shape it does not join
 *   label-on-shape an arrow's or line's label sits on a shape it does not join
 *   label-on-edge  an arrow's or line's label sits on another arrow or line
 *   line-through-text a line or arrow drawn across a text or a shape's label
 *   hand-scale     numbers set out along a line by hand (use the bars op)
 * Touching text (a tight list) is not an overlap: the boxes must cross by more
 * than 2 units across and by a third of the shorter text's height.
 */
export function lintBoard(elements) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const problems = [];
  const texts = []; // { id, name, box, free }
  for (const el of elements) {
    if (isInvisible(el)) continue;
    if (el.type === "text") {
      const box = elementBox(el, byId);
      if (box)
        texts.push({
          id: el.id,
          name: `text "${shortText(el.text)}"`,
          box,
          free: true,
        });
      continue;
    }
    if (typeof el.label !== "string" || !LINT_LABEL_WRAP.includes(el.type))
      continue;
    const box = elementBox(el, byId);
    if (!box) continue;
    const room = el.type === "rect" ? box.w - 12 : box.w * 0.7;
    const chars = Math.max(1, Math.floor(room / LINT_CHAR_W));
    const rows = Math.max(1, Math.floor((box.h - 8) / LINT_LINE_H));
    const lines = wrappedLines(el.label, chars);
    if (lines > rows)
      problems.push({
        rule: "label-overflow",
        message: `the label of ${el.type} ${el.id} ("${shortText(el.label)}") needs ${lines} lines but the shape holds ${rows}: shorten the label or make the shape larger`,
        ids: [el.id],
        drop: [],
      });
    else {
      const long = el.label.split(/\s+/).find((word) => word.length > chars);
      if (long !== undefined)
        problems.push({
          rule: "label-overflow",
          message: `the word "${shortText(long)}" in the label of ${el.type} ${el.id} is longer than the ${chars} characters a line of that shape holds, so it is cut in two: make the shape wider, keeping the word exactly as written`,
          ids: [el.id],
          drop: [],
        });
    }
    const shown = Math.min(lines, rows);
    const widest = Math.min(el.label.length, chars);
    const w = widest * LINT_CHAR_W;
    const h = shown * LINT_LINE_H;
    texts.push({
      id: el.id,
      name: `the label of ${el.type} ${el.id}`,
      box: {
        x: box.x + box.w / 2 - w / 2,
        y: box.y + box.h / 2 - h / 2,
        w,
        h,
      },
      free: false,
    });
  }
  // The figure builder draws a route's label in two lines of 24 characters
  // and cuts the rest off (routeLabelLines).
  for (const el of elements) {
    if (isInvisible(el) || typeof el.label !== "string") continue;
    if (el.type !== "connector" && el.type !== "line") continue;
    const lines = wrappedLines(el.label, 24);
    if (lines > 2)
      problems.push({
        rule: "label-cut",
        message: `the label of ${el.type} ${el.id} ("${shortText(el.label)}") needs ${lines} lines but an arrow's label shows 2 lines of 24 characters, so the rest is cut off: shorten it to fit, or put the longer text in a rect or text element of its own`,
        ids: [el.id],
        drop: [],
      });
  }
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i];
      const b = texts[j];
      if (!a.free && !b.free) continue;
      const { w, h } = overlapOf(a.box, b.box);
      if (w <= 2 || h <= Math.min(a.box.h, b.box.h) / 3) continue;
      // Drop the free text that came later; a label is never dropped.
      const gone = b.free ? b : a;
      problems.push({
        rule: "text-overlap",
        message: `${a.name} (${a.id}) overlaps ${b.name} (${b.id}) near (${whole(Math.max(a.box.x, b.box.x))},${whole(Math.max(a.box.y, b.box.y))}): move one so the two never cross`,
        ids: [a.id, b.id],
        drop: [gone.id],
      });
    }
  for (const el of elements) {
    if (isInvisible(el) || el.type === "callout") continue;
    const box = elementBox(el, byId);
    if (!box) continue;
    if (
      box.x < -1 ||
      box.y < -1 ||
      box.x + box.w > BOARD_CANVAS.width + 1 ||
      box.y + box.h > BOARD_CANVAS.height + 1
    )
      problems.push({
        rule: "off-canvas",
        message: `${el.type} ${el.id} reaches (${whole(box.x)},${whole(box.y)})-(${whole(box.x + box.w)},${whole(box.y + box.h)}), outside the ${BOARD_CANVAS.width}x${BOARD_CANVAS.height} canvas: keep everything inside it`,
        ids: [el.id],
        drop: el.type === "text" ? [el.id] : [],
      });
  }
  const routes = routeProblems(elements, byId);
  problems.push(...routes);
  // An arrow already reported as drawn through a shape is not reported again
  // for crossing that shape's label.
  const through = new Set(
    routes.filter((p) => p.rule === "edge-through").map((p) => p.ids.join(" ")),
  );
  problems.push(
    ...lineThroughText(elements, byId, texts).filter(
      (p) => !through.has(p.ids.join(" ")),
    ),
  );
  problems.push(...handScaleProblems(elements));
  return problems;
}

/** The length of the segment a-b inside the box (Liang-Barsky clipping). */
function lengthInside(a, b, box) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, a.x - box.x],
    [dx, box.x + box.w - a.x],
    [-dy, a.y - box.y],
    [dy, box.y + box.h - a.y],
  ]) {
    if (p === 0) {
      if (q < 0) return 0;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}

/** A line or arrow drawn across text: a free text element (drawn without a
 * backing), or the label of a shape the line is drawn over (one drawn before
 * it, or one with no fill) and does not start or end in. A line's or arrow's
 * own label is backed, and a faint line (a grid) is left alone. */
function lineThroughText(elements, byId, texts) {
  const problems = [];
  const order = new Map(elements.map((el, i) => [el.id, i]));
  for (const el of elements) {
    if (el.type !== "line" && el.type !== "connector") continue;
    if (typeof el.opacity === "number" && el.opacity < 0.5) continue;
    let a;
    let b;
    if (el.type === "line") {
      a = { x: el.x1, y: el.y1 };
      b = { x: el.x2, y: el.y2 };
    } else {
      if (el.curve) continue;
      const ends = connectorEnds(el, byId);
      if (!ends) continue;
      a = { x: ends.x1, y: ends.y1 };
      b = { x: ends.x2, y: ends.y2 };
    }
    for (const t of texts) {
      if (t.id === el.from || t.id === el.to) continue;
      if (!t.free) {
        const shape = byId.get(t.id);
        if (order.get(t.id) > order.get(el.id) && shape?.fill !== "none")
          continue;
        // A frame around the group the line joins is left alone, as the
        // route lint leaves it.
        const box = shape && elementBox(shape, byId);
        const holds = (p) =>
          box &&
          p.x >= box.x - 1 &&
          p.x <= box.x + box.w + 1 &&
          p.y >= box.y - 1 &&
          p.y <= box.y + box.h + 1;
        if (holds(a) || holds(b)) continue;
      }
      const inner = {
        x: t.box.x + 1,
        y: t.box.y + 1,
        w: t.box.w - 2,
        h: t.box.h - 2,
      };
      if (lengthInside(a, b, inner) < 6) continue;
      problems.push({
        rule: "line-through-text",
        message: `${el.type} ${el.id} is drawn across ${t.name} (${t.id}), so a line runs through its letters: move the text clear of the line, or end the line before it`,
        ids: [el.id, t.id],
        drop: [],
      });
    }
  }
  return problems;
}

// A tick label: a number, perhaps with a short unit (10, 2.5, 30s, 40 ms).
const LINT_TICK = /^-?\d+(?:\.\d+)?(?: ?[a-z%]{1,3})?$/i;

/** Numbers set out along a drawn line at positions proportional to their
 * values: an axis placed by hand, so every position on it was worked out
 * from a value. The bars macro's own ticks are left alone. */
function handScaleProblems(elements) {
  const ids = new Set(elements.map((el) => el.id));
  // Anything the bars op drew (its ticks, row labels and grid lines) is placed
  // exactly; every bars figure has an `<id>.axis` line.
  const fromBars = (el) => {
    const parts = el.id.split(".");
    for (let i = 1; i < parts.length; i++)
      if (ids.has(`${parts.slice(0, i).join(".")}.axis`)) return true;
    return false;
  };
  const shapes = elements.filter((el) => LINT_SHAPES.includes(el.type));
  const ticks = elements
    .filter(
      (el) =>
        el.type === "text" && LINT_TICK.test(el.text.trim()) && !fromBars(el),
    )
    .map((el) => ({ el, v: Number.parseFloat(el.text) }));
  const lines = elements.filter((el) => el.type === "line" && !fromBars(el));
  // Numbers each centred on its own cell (array indexes, slot numbers) label
  // the cells, not a scale.
  const labelsCells = (row, along) => {
    const size = along === "x" ? "w" : "h";
    const mid = (b) => b[along] + b[size] / 2;
    const used = new Set();
    return row.every((t) => {
      const tb = elementBox(t.el);
      const cell = shapes.find((s) => {
        const sb = elementBox(s);
        return (
          sb !== undefined &&
          tb !== undefined &&
          !used.has(s) &&
          Math.abs(mid(sb) - mid(tb)) <= Math.max(3, sb[size] / 4)
        );
      });
      if (cell) used.add(cell);
      return cell !== undefined;
    });
  };
  // Numbers each set beside a line of words (numbered steps down a spine)
  // number those words, not a scale.
  const words = elements.filter(
    (el) => el.type === "text" && !LINT_TICK.test(el.text.trim()),
  );
  const numbersText = (row, along) => {
    const size = along === "x" ? "w" : "h";
    const mid = (b) => b[along] + b[size] / 2;
    return row.every((t) => {
      const tb = elementBox(t.el);
      return (
        tb !== undefined &&
        words.some((w) => {
          const wb = elementBox(w);
          return (
            wb !== undefined &&
            Math.abs(mid(wb) - mid(tb)) <= Math.max(3, tb[size] / 2)
          );
        })
      );
    });
  };
  const problems = [];
  for (const [along, across] of [
    ["x", "y"],
    ["y", "x"],
  ]) {
    const sorted = [...ticks].sort((a, b) => a.el[across] - b.el[across]);
    const groups = [];
    for (const t of sorted) {
      const last = groups.at(-1);
      if (last && t.el[across] - last[0].el[across] <= 3) last.push(t);
      else groups.push([t]);
    }
    for (const group of groups) {
      const row = [...group].sort((a, b) => a.el[along] - b.el[along]);
      if (new Set(row.map((t) => t.v)).size < 3) continue;
      const first = row[0];
      const last = row.at(-1);
      const rising = last.v > first.v;
      if (
        !row.every(
          (t, i) =>
            i === 0 || (rising ? t.v > row[i - 1].v : t.v < row[i - 1].v),
        )
      )
        continue;
      const scale = (last.el[along] - first.el[along]) / (last.v - first.v);
      if (
        !row.every(
          (t) =>
            Math.abs(first.el[along] + (t.v - first.v) * scale - t.el[along]) <=
            3,
        )
      )
        continue;
      const lo = first.el[along];
      const hi = last.el[along];
      const at = first.el[across];
      const a1 = along === "x" ? "x1" : "y1";
      const a2 = along === "x" ? "x2" : "y2";
      const c1 = along === "x" ? "y1" : "x1";
      const c2 = along === "x" ? "y2" : "x2";
      const axis = lines.find(
        (l) =>
          Math.abs(l[c1] - l[c2]) <= 2 &&
          Math.abs(l[c1] - at) <= 30 &&
          Math.min(l[a1], l[a2]) <= Math.min(lo, hi) + 10 &&
          Math.max(l[a1], l[a2]) >= Math.max(lo, hi) - 10,
      );
      if (!axis || labelsCells(row, along) || numbersText(row, along)) continue;
      problems.push({
        rule: "hand-scale",
        message: `the numbers ${row.map((t) => shortText(t.el.text)).join(", ")} are set out by hand along line ${axis.id}, so every position on that scale was worked out from a value and can be wrong: draw anything placed by value with the bars op (rows of spans, marks), which places each value exactly`,
        ids: [axis.id, ...row.map((t) => t.el.id)],
        drop: [],
      });
    }
  }
  return problems;
}

const LINT_SHAPES = ["rect", "ellipse", "polygon"];
// A line that only grazes a shape's edge is not through it; a crossing must
// run this far inside before it counts.
const LINT_INSET = 4;
const LINT_THROUGH = 12;
const LINT_SAMPLES = 48;

/** The label lines the figure builder draws beside a line or connector. */
function routeLabelLines(text) {
  const lines = wrapWords(text, 24, 2);
  return {
    n: lines.length,
    widest: Math.max(1, ...lines.map((l) => l.length)),
  };
}

function insidePolygon(p, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/** True when p lies well inside the shape (LINT_INSET in from its edge). */
function deepInside(el, box, p) {
  if (el.type === "ellipse") {
    const a = box.w / 2 - LINT_INSET;
    const b = box.h / 2 - LINT_INSET;
    if (a <= 0 || b <= 0) return false;
    return (
      ((p.x - box.x - box.w / 2) / a) ** 2 +
        ((p.y - box.y - box.h / 2) / b) ** 2 <
      1
    );
  }
  const inBox =
    p.x > box.x + LINT_INSET &&
    p.x < box.x + box.w - LINT_INSET &&
    p.y > box.y + LINT_INSET &&
    p.y < box.y + box.h - LINT_INSET;
  return el.type === "polygon" ? inBox && insidePolygon(p, el.points) : inBox;
}

/** The drawn route of a connector or line the way src/board-figure.ts lays it
 * out: its ends, the curve's control point, and its label's box. */
function routeOf(el, byId, placed = []) {
  let a;
  let b;
  let k;
  if (el.type === "connector") {
    const ends = connectorEnds(el, byId);
    if (!ends) return undefined;
    a = { x: ends.x1, y: ends.y1 };
    b = { x: ends.x2, y: ends.y2 };
  } else if (el.type === "line") {
    a = { x: el.x1, y: el.y1 };
    b = { x: el.x2, y: el.y2 };
  } else return undefined;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  let mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const curve = el.type === "connector" ? (el.curve ?? 0) : 0;
  if (curve !== 0) {
    k = {
      x: mid.x + nx * curve * len * 0.4,
      y: mid.y + ny * curve * len * 0.4,
    };
    mid = {
      x: 0.25 * a.x + 0.5 * k.x + 0.25 * b.x,
      y: 0.25 * a.y + 0.5 * k.y + 0.25 * b.y,
    };
  }
  const at = (t) =>
    k
      ? {
          x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * k.x + t * t * b.x,
          y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * k.y + t * t * b.y,
        }
      : { x: a.x + dx * t, y: a.y + dy * t };
  let label;
  if (typeof el.label === "string") {
    const { n, widest } = routeLabelLines(el.label);
    const w = widest * LINT_CHAR_W;
    const h = n * LINT_LINE_H;
    let centre;
    if (el.type === "connector")
      centre = connectorLabelCentre(
        el,
        byId,
        { a, b, k },
        w,
        h,
        placed.map((p) => p.box),
      );
    else {
      if (ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      const lift = 10 + h / 2;
      centre = { x: mid.x + nx * lift, y: mid.y + ny * lift };
    }
    label = { x: centre.x - w / 2, y: centre.y - h / 2, w, h };
  }
  return { a, b, at, label };
}

/** Arrows drawn through, and route labels drawn on, labelled shapes they do
 * not join. A shape holding either end of the route (a frame around a group)
 * is left alone. */
function routeProblems(elements, byId) {
  const problems = [];
  const shapes = [];
  for (const el of elements) {
    if (isInvisible(el) || !LINT_SHAPES.includes(el.type)) continue;
    const box = elementBox(el, byId);
    if (box) shapes.push({ el, box });
  }
  const holds = (box, p) =>
    p.x >= box.x - 1 &&
    p.x <= box.x + box.w + 1 &&
    p.y >= box.y - 1 &&
    p.y <= box.y + box.h + 1;
  const named = (el) => {
    const t = el.label ?? el.text;
    return t === undefined
      ? `${el.type} ${el.id}`
      : `${el.type} ${el.id} ("${shortText(t)}")`;
  };
  // Route labels the figure has placed so far, in drawing order.
  const placed = [];
  for (const el of elements) {
    if (el.type !== "connector" && el.type !== "line") continue;
    const route = routeOf(el, byId, placed);
    if (!route) continue;
    if (route.label) {
      const other = placed.find((p) => {
        const { w, h } = overlapOf(route.label, p.box);
        return w > 2 && h > Math.min(route.label.h, p.box.h) / 3;
      });
      if (other)
        problems.push({
          rule: "text-overlap",
          message: `the label of ${named(el)} overlaps the label of ${named(other.el)}: move the shapes apart so each arrow's label has room of its own`,
          ids: [el.id, other.el.id],
          drop: [],
        });
      placed.push({ el, box: route.label });
      // A label on another arrow or line blanks that line out and reads as
      // its label.
      const crossed = new Map();
      for (const piece of routePieces(byId, el)) {
        const inner = {
          x: route.label.x + 1,
          y: route.label.y + 1,
          w: route.label.w - 2,
          h: route.label.h - 2,
        };
        const run = lengthInside(piece.a, piece.b, inner);
        if (run > 0) crossed.set(piece.el, (crossed.get(piece.el) ?? 0) + run);
      }
      for (const [other, run] of crossed) {
        if (run < 6) continue;
        problems.push({
          rule: "label-on-edge",
          message: `the label of ${named(el)} is drawn on ${named(other)}, so it reads as that ${other.type}'s label and hides part of it: move the shapes apart, or shorten the label so it fits beside its own arrow`,
          ids: [el.id, other.id],
          drop: [],
        });
      }
    }
    const arrowed =
      el.type === "connector" ||
      (el.arrow !== undefined && el.arrow !== "none");
    const step =
      Math.hypot(route.b.x - route.a.x, route.b.y - route.a.y) / LINT_SAMPLES;
    for (const { el: shape, box } of shapes) {
      if (shape.id === el.from || shape.id === el.to) {
        // The app keeps a connector's label off the two shapes it joins
        // whenever there is room; when there is none the label hides one
        // of them, or the arrowhead on it.
        // Its backing would hide the box's edge or the arrowhead on it, so
        // any real overlap counts.
        if (!route.label) continue;
        const { w, h } = overlapOf(route.label, box);
        if (w <= 2 || h <= 2) continue;
        problems.push({
          rule: "label-on-shape",
          message: `the label of ${named(el)} covers ${named(shape)}, one of the two shapes it joins, because there is no room for it between them: move those two shapes further apart or shorten the label`,
          ids: [el.id, shape.id],
          drop: [],
        });
        continue;
      }
      if (holds(box, route.a) || holds(box, route.b)) continue;
      let through = 0;
      if (arrowed)
        for (let i = 0; i <= LINT_SAMPLES; i++)
          if (deepInside(shape, box, route.at(i / LINT_SAMPLES)))
            through += step;
      if (through >= LINT_THROUGH) {
        problems.push({
          rule: "edge-through",
          message: `${named(el)} is drawn straight through ${named(shape)}, so it looks as if it passes through that box: place the shapes so nothing sits between the two ends (another row or column), or draw that arrow as its own connector with a curve`,
          ids: [el.id, shape.id],
          drop: [],
        });
        continue;
      }
      // An unlabelled shape under a label is often a shaded background zone.
      if (!route.label || shape.label === undefined) continue;
      const { w, h } = overlapOf(route.label, box);
      if (w <= 2 || h <= route.label.h / 3) continue;
      problems.push({
        rule: "label-on-shape",
        message: `the label of ${named(el)} is drawn on top of ${named(shape)}: move the shapes apart or shorten the label so it sits in clear space`,
        ids: [el.id, shape.id],
        drop: [],
      });
    }
  }
  return problems;
}

/** The change without the free elements `ids` (in "add" ops only; a macro's
 * parts, and any element a connector or callout points at, stay). Returns the
 * change unchanged when removal would empty the figure. */
export function changeWithout(change, ids) {
  const wanted = new Set(ids);
  const pointed = new Set();
  for (const op of change.ops)
    if (op.op === "add")
      for (const el of op.elements) {
        if (el.type === "connector") {
          pointed.add(el.from);
          pointed.add(el.to);
        } else if (el.type === "callout") pointed.add(el.target);
      }
  const ops = change.ops
    .map((op) =>
      op.op === "add"
        ? {
            ...op,
            elements: op.elements.filter(
              (el) =>
                !(
                  wanted.has(el.id) &&
                  el.type === "text" &&
                  !pointed.has(el.id)
                ),
            ),
          }
        : op,
    )
    .filter((op) => op.op !== "add" || op.elements.length > 0);
  const out = { ...change, ops };
  const empty = !applyChange([], out, "tutor").some((el) => !isInvisible(el));
  return empty ? change : out;
}

// ---------------------------------------------------------------------------
// What the tutor is sent, and what the model is told
// ---------------------------------------------------------------------------

const DEFAULTS = {
  strokeWidth: 1.5,
  stroke: "ink",
  dash: false,
  opacity: 1,
  arrow: "none",
  closed: true,
  size: "m",
  anchor: "start",
  bold: false,
  curve: 0,
};

/** The board as compact objects for the tutor payload: styling that is just
 * the default is left out. */
export function describeBoard(elements) {
  return elements.map((el) => {
    const out = {};
    for (const [key, value] of Object.entries(el)) {
      const fallback =
        el.type === "connector" && key === "arrow" ? "end" : DEFAULTS[key];
      if (value === fallback) continue;
      if (key === "rx" && el.type === "rect" && value === 0) continue;
      out[key] = clone(value);
    }
    return out;
  });
}

const P = BOARD_LIMITS;
/** The change format as the model is told it. */
export const BOARD_FORMAT = [
  `The board is a ${BOARD_CANVAS.width} x ${BOARD_CANVAS.height} canvas (x -40..1000, y -40..640, numbers rounded to 1 decimal). A change is {"ops":[1-${P.opsPerChange} ops],"summary"?:string up to ${P.summaryChars}}. The board holds at most ${P.boardElements} elements.`,
  `Element: {"id":string,"type":...} plus the type's fields. id matches ${BOARD_ID.source} (lowercase, dots make children: removing "a" removes "a.b"), unique. Common optional: "step" integer 1-${P.steps} (reveal order within this change), "emphasis" "highlight"|"dim"|"cross", "fill", "stroke" (colour or "none"), "strokeWidth" 0.5-12, "dash" boolean, "opacity" 0.1-1. Colours: ${BOARD_COLORS.join(", ")} or #rrggbb. Never write "author".`,
  `rect {x,y,w,h,rx? 0-60,label?}; ellipse {cx,cy,rx,ry,label?}; line {x1,y1,x2,y2,arrow? none|end|start|both,label?}; path {d,arrow?} where d uses only MmLlHhVvCcSsQqTtAaZz and numbers, starts with M, at most ${P.pathChars} characters; polygon {points:[[x,y] x 3-${P.polygonPoints}],closed? default true,label?}; text {x,y,text 1-${P.textChars},size? s|m|l,anchor? start|middle|end,bold?,color?}; connector {from,to (ids of other shapes),label?,arrow? default end,curve? -1..1}, drawn by the app between the two elements' edges; callout {target,text 1-${P.labelChars}}, placed by the app in clear space with a leader. label is 1-${P.labelChars} characters, but beside a line, connector or sequence message only two lines of 24 characters show.`,
  `Ops: {"op":"add","elements":[...]} new ids only; {"op":"update","id","set":{...}} changes fields of that element (never id, type, author; null removes an optional field); {"op":"remove","ids":[...]} removes each id with its children and any connector or callout left pointing at them; {"op":"clear"} only as the first op.`,
  `{"op":"sequence","id","parties":[{"id","label"} x ${P.sequenceParties[0]}-${P.sequenceParties[1]}],"messages":[{"id"?,"from","to","label"?,"style"? solid|dashed|blocked} x ${P.sequenceMessages[0]}-${P.sequenceMessages[1]}],"x"?,"y"?,"w"?,"h"?}: a sequence diagram laid out by the app (blocked = red and crossed, "this fails"). Party and message ids are lowercase letters, digits, hyphens. Creates <id>, <id>.party-<party>, <id>.life-<party>, <id>.msg-<message id or 1-based number>.`,
  `{"op":"boxes","id","nodes":[{"id","label","col" 0-5,"row" 0-5,"tone"? plain|accent|good|bad} x 1-${P.boxNodes}],"edges":[{"from","to","label"?}],"x"?,"y"?,"w"?,"h"?}: boxes on a grid joined by arrows. x,y,w,h (default 40,40,880,520) frame a fixed 6x6 grid, used or not; a box fills 0.7 of a column and 0.62 of a row (at the default about 100x54, two lines of about 11 characters; one longer word widens its box, so a code name is written exactly as in the code, never split), so keep other labels that short, w and h near the default, and longer text in rects you add. Two nodes never share a cell. Creates <id>.<node id> and <id>.edge-<n>.`,
  `{"op":"bars","id","rows"?:[{"id","label" 1-24,"spans":[{"start","end","label"? 1-32,"tone"? plain|accent|good|bad,"id"?} x 1-${P.barSpans}]} x 0-${P.barRows}],"axis"?:{"from"?,"to"?,"step"?,"label"?},"marks"?:[{"at","label"? 1-24,"tone"?} x 0-${P.barMarks}],"x"?,"y"?,"w"?,"h"?}: values on one shared scale, placed by the app. Each row is a labelled lane, each span a bar from start to end (intervals on a timeline, or amounts to compare with start 0), each mark a dashed line at a value (marks alone make a number line); the axis runs from 0 (or the least value) to the greatest unless given, with round ticks. Whenever a position or a length stands for a value, draw it with bars and write the values themselves: never work out a coordinate from a value. Creates <id>.row-<row id>, <id>.<span id, else row id-n>, <id>.mark-<n>, <id>.axis, <id>.tick-<n>.`,
  `Every id you update, remove, connect or call out must exist after the earlier ops. Ids that start with l- and digits (l-1, l-2.x) are reserved for the learner's own marks. Prefer small edits over redrawing. All text is plain text: no HTML, no URLs. Keep the serialized board under ${P.serializedChars} characters.`,
].join("\n");
