/**
 * A stand-in page for the live class's part registry (src/live-parts.ts): a
 * small element tree built from the lesson renderer's own node tree, with a
 * made-up layout that is simple enough to predict. No browser, no library.
 *
 * Layout: every text node is one row, 20 px below the one before, starting
 * at x = 10. A character is 8 px wide and a row of text 16 px high. A text
 * node longer than `wrap` characters runs on over further rows. An element
 * is the box round the text inside it; an element with no text gets a row of
 * its own, 50 px wide. Anything inside a `hidden` element has no size.
 */
import type { LessonNode } from "../../src/lesson-figures";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const CHAR = 8;
const ROW = 20;
const TALL = 16;
const LEFT = 10;

export class FakeText {
  nodeType = 3;
  parentNode: FakeEl | null = null;
  childNodes: never[] = [];
  /** Which characters sit in which box: one entry per row of the text. */
  rows: { from: number; to: number; box: Box }[] = [];
  constructor(public nodeValue: string) {}
}

type Simple = { tag?: string; classes: string[]; attrs: [string, string?][] };

function parseSimple(selector: string): Simple {
  const m = /^([a-zA-Z][\w-]*)?(.*)$/.exec(selector.trim());
  const simple: Simple = { classes: [], attrs: [] };
  if (!m) return simple;
  if (m[1]) simple.tag = m[1].toLowerCase();
  for (const part of m[2].matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    if (part[1]) simple.classes.push(part[1]);
    else simple.attrs.push([part[2], part[3]]);
  }
  return simple;
}

export class FakeEl {
  nodeType = 1;
  parentNode: FakeEl | null = null;
  childNodes: (FakeEl | FakeText)[] = [];
  attrs = new Map<string, string>();
  /** The row of an element with no text in it. */
  slot: Box | undefined;
  nodeValue = null;
  constructor(public tag: string) {}

  get hidden() {
    return this.attrs.has("hidden");
  }
  set hidden(value: boolean) {
    if (value) this.attrs.set("hidden", "");
    else this.attrs.delete("hidden");
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  append(...nodes: (FakeEl | FakeText)[]) {
    for (const node of nodes) {
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  get children(): FakeEl[] {
    return this.childNodes.filter((n): n is FakeEl => n instanceof FakeEl);
  }
  get textContent(): string {
    return this.childNodes
      .map((n) => (n instanceof FakeText ? n.nodeValue : n.textContent))
      .join("");
  }
  matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const want = parseSimple(one);
      const classes = (this.attrs.get("class") ?? "").split(/\s+/);
      return (
        (!want.tag || want.tag === this.tag.toLowerCase()) &&
        want.classes.every((c) => classes.includes(c)) &&
        want.attrs.every(([name, value]) =>
          value === undefined
            ? this.attrs.has(name)
            : this.attrs.get(name) === value,
        )
      );
    });
  }
  closest(selector: string): FakeEl | null {
    for (let el: FakeEl | null = this; el; el = el.parentNode)
      if (el.matches(selector)) return el;
    return null;
  }
  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (el: FakeEl) => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  private unseen(): boolean {
    for (let el: FakeEl | null = this; el; el = el.parentNode)
      if (el.hidden) return true;
    return false;
  }
  getBoundingClientRect(): Box {
    if (this.unseen()) return { left: 0, top: 0, width: 0, height: 0 };
    const boxes: Box[] = [];
    const walk = (node: FakeEl | FakeText) => {
      if (node instanceof FakeText) boxes.push(...node.rows.map((r) => r.box));
      else if (!node.hidden) {
        if (node.slot) boxes.push(node.slot);
        node.childNodes.forEach(walk);
      }
    };
    walk(this);
    return union(boxes);
  }
}

function union(boxes: Box[]): Box {
  if (!boxes.length) return { left: 0, top: 0, width: 0, height: 0 };
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const right = Math.max(...boxes.map((b) => b.left + b.width));
  const bottom = Math.max(...boxes.map((b) => b.top + b.height));
  return { left, top, width: right - left, height: bottom - top };
}

/** Prose arrives as markup the renderer has already checked: a few plain
 * tags with text between them. */
function fromHtml(parent: FakeEl, html: string) {
  let at = parent;
  const unescape = (text: string) =>
    text
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&");
  for (const piece of html.split(/(<[^>]+>)/)) {
    if (!piece) continue;
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(piece);
    if (!tag) at.append(new FakeText(unescape(piece)));
    else if (tag[1]) at = at.parentNode ?? parent;
    else {
      const el = new FakeEl(tag[2]);
      at.append(el);
      if (!/^(br|hr)$/i.test(tag[2])) at = el;
    }
  }
}

/** The renderer's node tree as a stand-in element tree. */
export function fromTree(node: LessonNode): FakeEl {
  const el = new FakeEl(node.tag);
  for (const [name, value] of Object.entries(node.attrs ?? {}))
    el.attrs.set(name, value);
  if (node.text !== undefined && node.text !== "")
    el.append(new FakeText(node.text));
  if (node.html !== undefined) fromHtml(el, node.html);
  for (const child of node.children ?? []) el.append(fromTree(child));
  return el;
}

/** Lays the page out again (after something was hidden or shown). */
export function layout(root: FakeEl, options: { wrap?: number } = {}) {
  const wrap = options.wrap ?? Infinity;
  let row = 0;
  const walk = (node: FakeEl | FakeText, unseen: boolean) => {
    if (node instanceof FakeText) {
      node.rows = [];
      if (unseen || node.nodeValue.trim() === "") return;
      for (let from = 0; from < node.nodeValue.length; from += wrap) {
        const to = Math.min(node.nodeValue.length, from + wrap);
        node.rows.push({
          from,
          to,
          box: {
            left: LEFT,
            top: row++ * ROW,
            width: (to - from) * CHAR,
            height: TALL,
          },
        });
        if (!Number.isFinite(wrap)) break;
      }
      return;
    }
    const hidden = unseen || node.hidden;
    node.slot = undefined;
    if (!hidden && node.textContent.trim() === "" && !node.children.length)
      node.slot = { left: LEFT, top: row++ * ROW, width: 50, height: TALL };
    for (const child of node.childNodes) walk(child, hidden);
  };
  walk(root, false);
}

/** `document.createRange` for the stand-in page. */
export function fakeRange(root: FakeEl) {
  const texts: FakeText[] = [];
  const collect = (node: FakeEl | FakeText) => {
    if (node instanceof FakeText) texts.push(node);
    else node.childNodes.forEach(collect);
  };
  collect(root);
  let start: { node: FakeText; offset: number } | undefined;
  let end: { node: FakeText; offset: number } | undefined;
  return {
    setStart(node: FakeText, offset: number) {
      start = { node, offset };
    },
    setEnd(node: FakeText, offset: number) {
      end = { node, offset };
    },
    selectNodeContents(el: FakeEl) {
      const inside: FakeText[] = [];
      const walk = (node: FakeEl | FakeText) => {
        if (node instanceof FakeText) inside.push(node);
        else node.childNodes.forEach(walk);
      };
      walk(el);
      start = inside.length ? { node: inside[0], offset: 0 } : undefined;
      const last = inside[inside.length - 1];
      end = last ? { node: last, offset: last.nodeValue.length } : undefined;
    },
    getClientRects(): Box[] {
      if (!start || !end) return [];
      const a = texts.indexOf(start.node);
      const b = texts.indexOf(end.node);
      const boxes: Box[] = [];
      for (let i = a; i >= 0 && i <= b; i++) {
        const text = texts[i];
        const from = i === a ? start.offset : 0;
        const to = i === b ? end.offset : text.nodeValue.length;
        for (const row of text.rows) {
          const lo = Math.max(from, row.from);
          const hi = Math.min(to, row.to);
          if (hi <= lo) continue;
          boxes.push({
            left: row.box.left + (lo - row.from) * CHAR,
            top: row.box.top,
            width: (hi - lo) * CHAR,
            height: row.box.height,
          });
        }
      }
      return boxes;
    },
  };
}
