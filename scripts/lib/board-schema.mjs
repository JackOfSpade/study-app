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

const OPS = ["add", "update", "remove", "clear", "sequence", "boxes"];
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

/** The ordinary elements (no author) a sequence op stands for. */
export function expandSequence(op) {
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
    out.push({
      id: `${op.id}.party-${party.id}`,
      type: "rect",
      x: r1(cx - headW / 2),
      y: r1(y),
      w: r1(headW),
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
  for (const node of op.nodes) {
    const colour = TONE_COLOR[node.tone] ?? "gray";
    out.push({
      id: `${op.id}.${node.id}`,
      type: "rect",
      x: r1(x + node.col * cellW + (cellW - boxW) / 2),
      y: r1(y + node.row * cellH + (cellH - boxH) / 2),
      w: r1(boxW),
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

function readSequence(raw, where, scene, problems) {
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
  checkCreated(expandSequence(op), where, scene, problems);
  return problems.length === before ? op : undefined;
}

function readBoxes(raw, where, scene, problems) {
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
  checkCreated(expandBoxes(op), where, scene, problems);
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

function readOp(raw, i, scene, problems, allowed) {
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
  if (name === "sequence") return readSequence(raw, where, scene, problems);
  if (name === "boxes") return readBoxes(raw, where, scene, problems);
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
    const op = readOp(rawOp, i, scene, problems, allowed);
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
        { author },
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
  `rect {x,y,w,h,rx? 0-60,label?}; ellipse {cx,cy,rx,ry,label?}; line {x1,y1,x2,y2,arrow? none|end|start|both,label?}; path {d,arrow?} where d uses only MmLlHhVvCcSsQqTtAaZz and numbers, starts with M, at most ${P.pathChars} characters; polygon {points:[[x,y] x 3-${P.polygonPoints}],closed? default true,label?}; text {x,y,text 1-${P.textChars},size? s|m|l,anchor? start|middle|end,bold?,color?}; connector {from,to (ids of other shapes),label?,arrow? default end,curve? -1..1}, drawn by the app between the two elements' edges; callout {target,text 1-${P.labelChars}}, placed by the app in clear space with a leader. label is 1-${P.labelChars} characters.`,
  `Ops: {"op":"add","elements":[...]} new ids only; {"op":"update","id","set":{...}} changes fields of that element (never id, type, author; null removes an optional field); {"op":"remove","ids":[...]} removes each id with its children and any connector or callout left pointing at them; {"op":"clear"} only as the first op.`,
  `{"op":"sequence","id","parties":[{"id","label"} x ${P.sequenceParties[0]}-${P.sequenceParties[1]}],"messages":[{"id"?,"from","to","label"?,"style"? solid|dashed|blocked} x ${P.sequenceMessages[0]}-${P.sequenceMessages[1]}],"x"?,"y"?,"w"?,"h"?}: a sequence diagram laid out by the app (blocked = red and crossed, "this fails"). Party and message ids are lowercase letters, digits, hyphens. Creates <id>, <id>.party-<party>, <id>.life-<party>, <id>.msg-<message id or 1-based number>.`,
  `{"op":"boxes","id","nodes":[{"id","label","col" 0-5,"row" 0-5,"tone"? plain|accent|good|bad} x 1-${P.boxNodes}],"edges":[{"from","to","label"?}],"x"?,"y"?,"w"?,"h"?}: boxes on a grid joined by arrows. Two nodes never share a cell. Creates <id>.<node id> and <id>.edge-<n>.`,
  `Every id you update, remove, connect or call out must exist after the earlier ops. Ids that start with l- and digits (l-1, l-2.x) are reserved for the learner's own marks. Prefer small edits over redrawing. All text is plain text: no HTML, no URLs. Keep the serialized board under ${P.serializedChars} characters.`,
].join("\n");
