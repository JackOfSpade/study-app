/** Pen strokes for any character the hand's tables lack (CJK, Hangul,
 * Arabic, Devanagari, a rare symbol, an emoji), traced in the browser from
 * the page's own font: the character is drawn once, unseen, on a canvas,
 * large, and its picture traced into strokes (src/hand/trace.ts). A solid
 * shape (■, ●, ♥) is drawn round its outline; a colour glyph (an emoji) is
 * sketched from its outline and colour edges.
 *
 * The font's capital height is set to the alphabet's (21 units) and its
 * baseline to the alphabet's (y = 9), so a traced character sits in the line
 * at the size of the letters around it. A tall one (stacked Thai or Tibetan
 * marks, ﷽) is shrunk about the baseline to stay inside the writing's box,
 * and an emoji is set where a capital stands.
 *
 * Cost: tracing takes a millisecond or two a character (a few for an emoji or
 * a long ligature), on the main thread, the first time the character is
 * written; then it is kept. So that a line of many new characters cannot
 * stall a frame, once `BUDGET_MS` have been spent in one task the rest are
 * traced from a small, quick picture and traced properly when the page is
 * idle (`pretraceGlyphs` does that ahead of time for text about to be
 * written). The tracing depends on the font the page has (it differs by
 * device); when the page's font family changes, or a face of it loads late,
 * what was traced is forgotten.
 *
 * Nothing here throws: with no canvas the lookup is never installed, and a
 * character that fails to trace is left to be wiped in. */
import type { PenGlyph } from "./pen-glyph";
import { FONT } from "./pen-glyph";
import { fitGlyph, traceGlyph } from "./trace";
import { useTracedGlyphs } from "./write";

/** The size the character is drawn at to be traced, pixels. */
const SIZE = 96;
/** The size of the quick picture traced when the budget is spent. */
const DRAFT_SIZE = 44;
/** Pixels in a picture at most: a very wide character (﷽, a long
 * ligature) is drawn smaller to stay within it. */
const MAX_AREA = 160 * 140;
/** Milliseconds of tracing in one task before the rest are drafts. */
const BUDGET_MS = 40;
/** Room round the drawing, pixels. */
const PAD = 6;
/** A glyph is a colour picture when this share of its ink is coloured, */
const COLOURED = 0.12;
/** ... unless this share of its ink is within `FLAT_COLOUR` (0..441) of its
 * mean colour: one flat colour. */
const FLAT_SHARE = 0.9;
const FLAT_COLOUR = 48;
/** Traced ink stays between these, font units (the writing's box,
 * `HAND.write.top` and `bottom`); an emoji stands where a capital does,
 * a little taller. */
const INK_TOP = -16;
const INK_BOTTOM = 16;
const EMOJI_TOP = FONT.capTop - 1.5;
const EMOJI_BOTTOM = FONT.baseline + 1.5;

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

let context: Context2D | null | undefined;
let family = "";
/** Font units per pixel at `SIZE`. */
let unitsPerPx = 0;
const cache = new Map<string, PenGlyph | undefined>();
/** Characters traced as drafts, to be traced properly when idle. */
const drafts = new Set<string>();
let spent = 0;
let resetQueued = false;
let idleQueued = false;
let installed = false;

/** A 2D context to draw on, unseen, or null when there is none. */
function canvas(): Context2D | null {
  if (context !== undefined) return context;
  context = null;
  try {
    if (typeof OffscreenCanvas !== "undefined")
      context = new OffscreenCanvas(1, 1).getContext("2d", {
        willReadFrequently: true,
      });
    if (!context && typeof document !== "undefined")
      context = document
        .createElement("canvas")
        .getContext("2d", { willReadFrequently: true });
  } catch {
    context = null;
  }
  return context;
}

/** The page's font family now. */
function pageFamily(): string {
  try {
    if (typeof document !== "undefined" && document.body)
      return getComputedStyle(document.body).fontFamily || "sans-serif";
  } catch {
    // Keep the generic family.
  }
  return "sans-serif";
}

/** Reads the page's font and its units per pixel (again after `forget`). */
function useFont(ctx: Context2D) {
  if (family && unitsPerPx > 0) return;
  family ||= pageFamily();
  ctx.font = `${SIZE}px ${family}`;
  const cap = ctx.measureText("H").actualBoundingBoxAscent;
  const capPx = Number.isFinite(cap) && cap > 1 ? cap : SIZE * 0.7;
  unitsPerPx = (FONT.baseline - FONT.capTop) / capPx;
}

/** Forgets every traced glyph and the font they were traced from (the
 * page's font changed); the font is read again at the next tracing. */
function forget() {
  cache.clear();
  drafts.clear();
  family = "";
  unitsPerPx = 0;
  // And the hand forgets what it looked up, if it was looking here.
  if (installed) useTracedGlyphs(tracedGlyph);
}

/** Counts tracing time against the budget of the current task. */
function charge(ms: number) {
  spent += ms;
  if (resetQueued) return;
  resetQueued = true;
  setTimeout(() => {
    spent = 0;
    resetQueued = false;
    // A new task: notice a change of the page's font.
    noticeFont();
  }, 0);
}

/** The families named in a CSS font-family list, unquoted, lower case. */
const familyNames = (list: string) =>
  list
    .split(",")
    .map((name) =>
      name
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase(),
    )
    .filter(Boolean);

/** Forgets what was traced when the page's font family has changed, or
 * when a font face the page's family names has just loaded (`loaded`; any
 * other font, an icon or a maths font, changes nothing). */
function noticeFont(loaded?: readonly { family: string }[]) {
  if (!family) return;
  if (pageFamily() !== family) {
    forget();
    return;
  }
  if (!loaded) return;
  const ours = familyNames(family);
  if (
    loaded.some((face) =>
      familyNames(face.family).some((n) => ours.includes(n)),
    )
  )
    forget();
}

const clock = () =>
  typeof performance !== "undefined" ? performance.now() : Date.now();

/** The pen strokes of one character traced from the page's font, or
 * undefined when it cannot be traced. */
export function tracedGlyph(cluster: string): PenGlyph | undefined {
  if (cache.has(cluster)) return cache.get(cluster);
  const draft = spent >= BUDGET_MS;
  const began = clock();
  let glyph: PenGlyph | undefined;
  try {
    glyph = trace(cluster, draft ? DRAFT_SIZE : SIZE);
  } catch {
    glyph = undefined;
  }
  charge(clock() - began);
  cache.set(cluster, glyph);
  if (draft && glyph) {
    drafts.add(cluster);
    whenIdle();
  }
  return glyph;
}

type Idle = (cb: (deadline: { timeRemaining(): number }) => void) => number;

/** Runs `work` when the page is idle, with how many milliseconds it may
 * take. */
function idle(work: (ms: () => number) => void) {
  const ric = (globalThis as { requestIdleCallback?: Idle })
    .requestIdleCallback;
  if (ric) ric((deadline) => work(() => deadline.timeRemaining()));
  else {
    const start = clock();
    setTimeout(() => work(() => BUDGET_MS - (clock() - start)), 50);
  }
}

/** Traces the drafts properly, a few at a time, while the page is idle. */
function whenIdle() {
  if (idleQueued) return;
  idleQueued = true;
  idle((left) => {
    idleQueued = false;
    let upgraded = false;
    for (const cluster of [...drafts]) {
      if (left() < 2) break;
      drafts.delete(cluster);
      let glyph: PenGlyph | undefined;
      try {
        glyph = trace(cluster, SIZE);
      } catch {
        glyph = undefined;
      }
      if (glyph) {
        cache.set(cluster, glyph);
        upgraded = true;
      }
    }
    // The hand keeps what it looked up; setting the lookup again makes it
    // look up the proper tracings.
    if (upgraded) useTracedGlyphs(tracedGlyph);
    if (drafts.size) whenIdle();
  });
}

/** Traces, while the page is idle, the characters of `text` the hand will
 * need, so writing it later costs nothing. Characters already traced (or
 * written by the tables, which ask for nothing) are skipped by the cache. */
export function pretraceGlyphs(text: string) {
  try {
    if (!canvas()) return;
    const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
    const clusters = Seg
      ? [...new Seg(undefined, { granularity: "grapheme" }).segment(text)].map(
          (s) => s.segment,
        )
      : [...text];
    // Only characters beyond ASCII can need tracing.
    const todo = [
      ...new Set(clusters.filter((c) => /[^\x00-\x7f]/.test(c))),
    ].filter((c) => !cache.has(c));
    if (!todo.length) return;
    const step = () =>
      idle((left) => {
        while (todo.length && left() >= 2) {
          const cluster = todo.shift() as string;
          if (cache.has(cluster)) continue;
          try {
            cache.set(cluster, trace(cluster, SIZE));
          } catch {
            cache.set(cluster, undefined);
          }
        }
        if (todo.length) step();
      });
    step();
  } catch {
    // Nothing traced ahead; it is traced when written.
  }
}

function trace(cluster: string, size: number): PenGlyph | undefined {
  const ctx = canvas();
  if (!ctx) return undefined;
  useFont(ctx);
  let px = size;
  ctx.font = `${px}px ${family}`;
  let m = ctx.measureText(cluster);
  const box = (mm: TextMetrics, at: number) => {
    const inkLeft = Math.max(0, finite(mm.actualBoundingBoxLeft));
    const inkRight = Math.max(
      finite(mm.width),
      finite(mm.actualBoundingBoxRight),
    );
    const ascent = Math.max(at, finite(mm.actualBoundingBoxAscent));
    const descent = Math.max(at * 0.35, finite(mm.actualBoundingBoxDescent));
    return {
      inkLeft,
      width: Math.ceil(inkLeft + inkRight) + 2 * PAD,
      height: Math.ceil(ascent + descent) + 2 * PAD,
      ascent,
    };
  };
  let b = box(m, px);
  if (b.width * b.height > MAX_AREA) {
    px = Math.max(
      16,
      Math.floor(px * Math.sqrt(MAX_AREA / (b.width * b.height))),
    );
    ctx.font = `${px}px ${family}`;
    m = ctx.measureText(cluster);
    b = box(m, px);
  }
  // The advance as at full size, so a draft takes the room its proper
  // tracing will.
  let advance = m.width;
  if (px !== SIZE) {
    ctx.font = `${SIZE}px ${family}`;
    advance = (ctx.measureText(cluster).width * px) / SIZE;
  }
  if (!Number.isFinite(advance) || advance < 0) return undefined;
  const { width, height } = b;
  if (!(width > 0 && height > 0) || width * height > 4 * MAX_AREA)
    return undefined;
  const origin = PAD + Math.ceil(b.inkLeft);
  const baseline = PAD + Math.ceil(b.ascent);

  const cv = ctx.canvas;
  if (cv.width < width || cv.height < height) {
    // Resizing resets the context's state; it only grows.
    cv.width = Math.max(cv.width, width);
    cv.height = Math.max(cv.height, height);
  }
  ctx.font = `${px}px ${family}`;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText(cluster, origin, baseline);
  const pixels = ctx.getImageData(0, 0, width, height).data;

  const ink = new Uint8Array(width * height);
  let inked = 0;
  let coloured = 0;
  const sum = [0, 0, 0];
  for (let i = 0; i < ink.length; i++) {
    const a = pixels[i * 4 + 3];
    ink[i] = a;
    if (a < 128) continue;
    inked++;
    const r = pixels[i * 4];
    const g = pixels[i * 4 + 1];
    const bl = pixels[i * 4 + 2];
    sum[0] += r;
    sum[1] += g;
    sum[2] += bl;
    if (Math.max(r, g, bl) > 60) coloured++;
  }
  // A colour picture of one flat colour (✔️, ⚫) is written as its shape,
  // like black ink; one of many colours (😀) is sketched.
  let flat = 0;
  if (inked) {
    const mean = sum.map((v) => v / inked);
    for (let i = 0; i < ink.length; i++) {
      if (ink[i] < 128) continue;
      const d = Math.hypot(
        pixels[i * 4] - mean[0],
        pixels[i * 4 + 1] - mean[1],
        pixels[i * 4 + 2] - mean[2],
      );
      if (d < FLAT_COLOUR) flat++;
    }
  }
  const sketch =
    inked > 0 && coloured / inked >= COLOURED && flat / inked < FLAT_SHARE;
  const glyph = traceGlyph(
    { width, height, data: ink, rgba: sketch ? pixels : undefined },
    { unitsPerPx: (unitsPerPx * SIZE) / px, baseline, left: origin, advance },
    sketch ? "sketch" : "pen",
  );
  return sketch
    ? fitGlyph(glyph, EMOJI_TOP, EMOJI_BOTTOM, true)
    : fitGlyph(glyph, INK_TOP, INK_BOTTOM);
}

const finite = (v: number) => (Number.isFinite(v) ? v : 0);

/** Lets the hand write any character the tables lack by tracing it from the
 * page's font. Call once, at start-up; does nothing where there is no
 * canvas. */
export function installTracedGlyphs() {
  try {
    if (!canvas()) return;
    useTracedGlyphs(tracedGlyph);
    installed = true;
    const doc = (globalThis as { document?: Document }).document;
    // A web font of the page's family arriving late changes the shapes;
    // trace them again.
    doc?.fonts?.addEventListener?.("loadingdone", (event) =>
      noticeFont((event as FontFaceSetLoadEvent).fontfaces ?? []),
    );
    // The page's family changing (a setting, a theme) is noticed at once,
    // not only when the next new character is traced.
    if (typeof MutationObserver !== "undefined" && doc) {
      const watch = new MutationObserver(() => noticeFont());
      for (const el of [doc.documentElement, doc.body])
        if (el)
          watch.observe(el, {
            attributes: true,
            attributeFilter: ["class", "style", "lang", "data-theme"],
          });
    }
  } catch {
    // No tracing: such characters are wiped in.
  }
}
