/**
 * Free-form SVG figures, kept to a plain, self-contained subset. The model (in
 * a separate drawing pass) writes one <svg> document; this file decides whether
 * it is safe and turns it into a small tree of allow-listed nodes, so the app
 * can build elements itself and never has to parse or inject markup.
 *
 * Ported from interview-helper's electron/practiceCall/visuals.js (safeSvg),
 * with a per-attribute allow-list and a tokenizer added. Dependency free, so
 * the bridge (Node) and the browser can both import it. Types:
 * scripts/lib/svg-safe.d.mts. The design is docs/BOARD.md ("Free-form SVG").
 */

export const SVG_LIMITS = Object.freeze({ chars: 16000 });

/** The only elements a figure may use. Names are case-sensitive, as in SVG. */
const ELEMENTS = new Set([
  "svg",
  "g",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
  "tspan",
  "defs",
  "marker",
  "linearGradient",
  "stop",
  "title",
  "desc",
]);

/** Presentation and geometry attributes only: no style, class, href or events. */
const ATTRIBUTES = new Set(
  (
    "x y x1 y1 x2 y2 cx cy r rx ry width height d points transform viewBox xmlns " +
    "fill stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin " +
    "opacity fill-opacity stroke-opacity font-size font-family font-weight " +
    "text-anchor dominant-baseline id marker-start marker-end marker-mid " +
    "markerWidth markerHeight refX refY orient offset stop-color stop-opacity " +
    "gradientUnits preserveAspectRatio dx dy rotate " +
    "font-style markerUnits fill-rule clip-rule stroke-miterlimit " +
    "stroke-dashoffset letter-spacing text-decoration gradientTransform"
  ).split(" "),
);

/** Elements whose text content is kept. Text anywhere else is dropped. */
const TEXT_PARENTS = new Set(["text", "tspan", "title", "desc"]);
const XMLNS = "http://www.w3.org/2000/svg";
/** Attribute values are numbers, lists, ids, colours and font names: the same
 * characters the lesson renderer lets through. */
const VALUE_CHARS = /^[\w\s.,:#()/%-]*$/u;
const MAX_NODES = 600;
const MAX_DEPTH = 12;
const NAMED = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** True when the text holds a url( whose target is not a local #id, or a
 * scheme or import that a self-contained figure never needs. Run on raw
 * source and again on every decoded attribute value, so an entity cannot
 * spell the text past the check. Linear: no overlapping quantifiers. */
function externalReference(text) {
  if (/javascript:|\bdata:(?:[a-z0-9.+-]+\/|;|,)|@import/iu.test(text))
    return true;
  // ASCII-only lowering keeps every index aligned with the original.
  const lower = text.replace(/[A-Z]/gu, (c) => c.toLowerCase());
  for (let at = lower.indexOf("url("); at !== -1;) {
    const end = lower.indexOf(")", at + 4);
    // An unterminated url( has no target to vouch for.
    if (end === -1) return true;
    const target = text.slice(at + 4, end).replace(/["'\s]/gu, "");
    if (!target.startsWith("#")) return true;
    at = lower.indexOf("url(", end);
  }
  return false;
}

/** The document with any XML declaration removed, or null when it is not a
 * plain, self-contained <svg> (the string-level checks of the source). */
function checked(value, why = {}) {
  const no = (reason) => {
    why.reason = reason;
    return null;
  };
  if (typeof value !== "string") return no(MALFORMED);
  const svg = value.trim().replace(/^<\?xml[^>]*\?>\s*/u, "");
  if (!svg.startsWith("<svg") || !svg.endsWith("</svg>")) return no(MALFORMED);
  if (svg.length > SVG_LIMITS.chars) return no("it is longer than the limit");
  if (/<!|<\?/u.test(svg))
    return no("it holds a comment, doctype or processing instruction");
  const handler = /\b(on[a-z]+)\s*=/iu.exec(svg);
  if (handler) return no(`the attribute "${clip(handler[1])}" is not allowed`);
  if (/javascript:|\bdata:(?:[a-z0-9.+-]+\/|;|,)|@import/iu.test(svg))
    return no(OUTSIDE);
  if (/<style/iu.test(svg)) return no("the element <style> is not allowed");
  for (const match of svg.matchAll(/<\/?\s*([a-zA-Z][\w:-]*)/gu))
    if (!ELEMENTS.has(match[1]))
      return no(`the element <${clip(match[1])}> is not allowed`);
  for (const match of svg.matchAll(
    /((?:xlink:)?href)\s*=\s*["']([^"']*)["']/giu,
  ))
    if (!match[2].startsWith("#"))
      return no(`the attribute "${clip(match[1])}" is not allowed`);
  if (externalReference(svg)) return no(OUTSIDE);
  if (!/viewBox\s*=/u.test(svg)) return no("there is no viewBox");
  return svg;
}

const MALFORMED = "it is not one well-formed <svg> element";
const OUTSIDE = "it refers to something outside the figure";
/** A name as it may appear in a reason: never longer than 40 characters. */
const clip = (name) => name.slice(0, 40);

/** `&lt; &gt; &amp; &quot; &apos;` and numeric references decoded; undefined
 * when a reference is unknown, malformed or names a control character. */
function decode(raw) {
  // An ampersand that is not a whole reference is not allowed.
  if (/&(?!(?:#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]+);)/u.test(raw))
    return undefined;
  let bad = false;
  const out = raw.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]+);/gu,
    (m, body) => {
      if (body[0] !== "#") {
        if (Object.hasOwn(NAMED, body)) return NAMED[body];
        bad = true;
        return "";
      }
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      const ok =
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff) &&
        (code >= 0x20 || code === 9 || code === 10) &&
        !(code >= 0x7f && code <= 0x9f);
      if (!ok) bad = true;
      return ok ? String.fromCodePoint(code) : "";
    },
  );
  return bad ? undefined : out;
}

const ATTRIBUTE = /\s+([A-Za-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/uy;
const OPEN = /<([A-Za-z][\w:-]*)/uy;
const CLOSE = /<\/([A-Za-z][\w:-]*)\s*>/uy;

/** The restricted SVG as a tree of allow-listed nodes, or null when the
 * document is not safe or not parsable. Text is entity-decoded. */
export function parseSvg(svg) {
  return parseWithReason(svg, {});
}

/** parseSvg, recording in why.reason the first thing it refused. */
function parseWithReason(svg, why) {
  const source = checked(svg, why);
  if (source === null) return null;
  let at = 0;
  let nodes = 0;
  let root = null;
  const stack = [];
  const fail = (reason = MALFORMED) => {
    why.reason = reason;
    return null;
  };
  while (at < source.length) {
    const parent = stack[stack.length - 1];
    if (source[at] !== "<") {
      const end = source.indexOf("<", at);
      const raw = source.slice(at, end === -1 ? source.length : end);
      at += raw.length;
      if (parent === undefined) {
        if (raw.trim() !== "") return fail();
        continue;
      }
      // Text outside title, desc, text and tspan is dropped.
      if (!TEXT_PARENTS.has(parent.tag)) continue;
      const text = decode(raw);
      if (text === undefined) return fail();
      parent.children.push(text);
      continue;
    }
    CLOSE.lastIndex = at;
    const close = CLOSE.exec(source);
    if (close) {
      if (parent === undefined || parent.tag !== close[1]) return fail();
      stack.pop();
      at = CLOSE.lastIndex;
      if (stack.length === 0) {
        if (source.slice(at).trim() !== "") return fail();
        break;
      }
      continue;
    }
    OPEN.lastIndex = at;
    const open = OPEN.exec(source);
    if (!open) return fail();
    if (!ELEMENTS.has(open[1]))
      return fail(`the element <${clip(open[1])}> is not allowed`);
    if (++nodes > MAX_NODES) return fail("it has too many elements");
    if (stack.length >= MAX_DEPTH) return fail("it is nested too deeply");
    const node = { tag: open[1], attrs: {}, children: [] };
    at = OPEN.lastIndex;
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const attr = ATTRIBUTE.exec(source);
      if (!attr) break;
      at = ATTRIBUTE.lastIndex;
      const name = attr[1];
      const label = `"${clip(name)}" on <${clip(node.tag)}>`;
      if (!ATTRIBUTES.has(name))
        return fail(`the attribute ${label} is not allowed`);
      if (Object.hasOwn(node.attrs, name))
        return fail(`the attribute ${label} is given twice`);
      const value = decode(attr[2] ?? attr[3]);
      if (value === undefined)
        return fail(
          `the attribute ${label} has a malformed character reference`,
        );
      if (!VALUE_CHARS.test(value))
        return fail(
          `the attribute ${label} has a value with characters that are not allowed`,
        );
      if (externalReference(value)) return fail(OUTSIDE);
      // Ids are plain names, so the renderer's per-figure renaming is
      // one-to-one and two ids can never collapse into one.
      if (name === "id" && !/^[A-Za-z][\w-]*$/u.test(value))
        return fail(`the attribute ${label} must be a plain name`);
      node.attrs[name] = value;
    }
    const tail = /\s*(\/)?>/uy;
    tail.lastIndex = at;
    const end = tail.exec(source);
    if (!end) return fail();
    at = tail.lastIndex;
    if (parent === undefined) {
      if (root !== null || node.tag !== "svg") return fail();
      root = node;
    } else {
      if (root === null) return fail();
      parent.children.push(node);
    }
    if (!end[1]) stack.push(node);
    else if (parent === undefined) return fail(); // a self-closed root is empty
  }
  if (root === null || stack.length !== 0) return fail();
  const { xmlns, viewBox } = root.attrs;
  if (xmlns !== undefined && xmlns !== XMLNS)
    return fail('the attribute "xmlns" on <svg> is not the SVG namespace');
  const box = (viewBox ?? "")
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (
    box.length !== 4 ||
    box.some((part) => !Number.isFinite(part)) ||
    box[2] <= 0 ||
    box[3] <= 0
  )
    return fail(
      "the viewBox is not four numbers with a positive width and height",
    );
  return root;
}

/** The SVG (without any XML declaration) when it is plain, self-contained and
 * parsable by parseSvg, else null. */
export function safeSvg(value) {
  const source = checked(value);
  return source !== null && parseSvg(source) !== null ? source : null;
}

/** Undefined when safeSvg accepts the value, else one short reason naming the
 * first thing refused. It names elements and attributes only, never values or
 * text. */
export function svgProblem(value) {
  if (safeSvg(value) !== null) return undefined;
  const why = {};
  parseWithReason(value, why);
  return why.reason ?? MALFORMED;
}

/** The words a figure shows: title, desc, text and tspan content, joined with
 * single spaces. Empty when the document is not safe. */
export function svgText(svg) {
  const root = parseSvg(svg);
  if (root === null) return "";
  const words = [];
  const walk = (node) => {
    if (!TEXT_PARENTS.has(node.tag)) {
      for (const child of node.children)
        if (typeof child !== "string") walk(child);
      return;
    }
    const own = [];
    const collect = (entry) => {
      for (const child of entry.children)
        if (typeof child === "string") own.push(child);
        else collect(child);
    };
    collect(node);
    const joined = own.join("").replace(/\s+/gu, " ").trim();
    if (joined) words.push(joined);
  };
  walk(root);
  return words.join(" ");
}
