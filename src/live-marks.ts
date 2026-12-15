/**
 * The marks of a live class as data, and the shape each one takes on the page
 * (docs/LIVE_TUTOR_PLAN.md, "Drawing"). Pure: no page, no clock, no random
 * number that is not drawn from a seed.
 *
 * Two halves. The first keeps the list of marks that are up (a class's books
 * hold it, so a recording, a resumed class and an early note all rebuild the
 * same list from the same tags). The second turns one mark and the measured
 * rectangles of what it points at into the pen strokes of the class's hand:
 * the ideal shape comes from src/hand/geometry.ts, the hand's way of drawing
 * it from src/hand/stroke.ts. The same mark, hand and rectangles always give
 * the same strokes, so a mark redrawn after a resize or in a replay is the
 * mark that was drawn.
 */
import type {
  MarkColor,
  MarkKind,
  MarkSide,
  MarkSpec,
  MarkTarget,
} from "../scripts/lib/live-tutor.mjs";
import {
  GEOMETRY,
  arrowRoute,
  boxAround,
  bracketPath,
  curvePoints,
  enclosingEllipse,
  enclosingShape,
  freeSpots,
  highlightBands,
  paintedBounds,
  placeLabel,
  rectContains,
  rectsIntersect,
  ringAround,
  rectsUnion,
  shapeBounds,
  strikeSegments,
  underlineSegments,
  verdict,
} from "./hand/geometry";
import type {
  LabelPlacement,
  OutlineShape,
  Point,
  PrintedRect,
  Rect,
  Side,
  Size,
  Verdict,
} from "./hand/geometry";
import { HAND, between, markSeed, subRng } from "./hand/hand";
import type { Hand } from "./hand/hand";
import { strokePlan } from "./hand/stroke";
import { writeText, writingSize } from "./hand/write";
import type { WipedChar } from "./hand/write";
import type {
  HandStroke,
  Ideal,
  MarkKind as StrokeKind,
  StrokePlan,
} from "./hand/stroke";

// ---------------------------------------------------------------------------
// The marks that are up
// ---------------------------------------------------------------------------

/** One mark on the stage. */
export interface LiveMark {
  /** It was already drawn when it came on screen (a recording moved to this
   * place, a class picked up again): it is shown whole, not drawn again. */
  settled?: boolean;
  /** Its own name in this class ("k7"): the order it was made in. Also its
   * seed, so the hand draws it the same way every time. */
  key: string;
  /** The name the tutor gave it, for `<mark clear="m1"/>`. */
  id?: string;
  kind: MarkKind;
  targets: MarkTarget[];
  from?: MarkTarget;
  to?: MarkTarget;
  text?: string;
  side?: MarkSide;
  color: MarkColor;
}

/** The marks of a class, oldest first, and how many were ever made. */
export interface MarkBook {
  list: LiveMark[];
  made: number;
}

/** The most marks left up at once; a new one past this takes the oldest
 * away. A screen full of old marks points at nothing. */
export const MARKS_ON_SCREEN_MAX = 12;

export const emptyMarks = (): MarkBook => ({ list: [], made: 0 });

/** The exhibits a mark touches. */
export function markExhibits(
  mark: Pick<LiveMark, "targets" | "from" | "to">,
): string[] {
  const ids = [...mark.targets, mark.from, mark.to].flatMap((target) =>
    target ? [target.exhibit] : [],
  );
  return ids.filter((id, at) => ids.indexOf(id) === at);
}

/** Every target of a mark, in the order it names them. */
export function markTargets(
  mark: Pick<LiveMark, "targets" | "from" | "to">,
): MarkTarget[] {
  return [...mark.targets, mark.from, mark.to].flatMap((target) =>
    target ? [target] : [],
  );
}

/**
 * Puts a new mark up. A mark given the id of one that is still up takes its
 * place. Returns the new book and the mark; the given book is not changed.
 */
export function addMark(
  book: MarkBook,
  spec: MarkSpec,
): { book: MarkBook; mark: LiveMark } {
  const made = book.made + 1;
  const mark: LiveMark = {
    key: `k${made}`,
    ...(spec.id ? { id: spec.id } : {}),
    kind: spec.kind,
    targets: spec.targets.map((target) => ({ ...target })),
    ...(spec.from ? { from: { ...spec.from } } : {}),
    ...(spec.to ? { to: { ...spec.to } } : {}),
    ...(spec.text ? { text: spec.text } : {}),
    ...(spec.side ? { side: spec.side } : {}),
    color: spec.color,
  };
  const kept = book.list.filter((each) => !spec.id || each.id !== spec.id);
  const list = [...kept, mark].slice(-MARKS_ON_SCREEN_MAX);
  return { book: { list, made }, mark };
}

/** Takes down one mark by the tutor's id, or every mark for "all". */
export function clearMarks(book: MarkBook, id: string): MarkBook {
  return {
    made: book.made,
    list: id === "all" ? [] : book.list.filter((mark) => mark.id !== id),
  };
}

/** Takes down the marks that touch an exhibit: it has left the stage. */
export function dropExhibitMarks(book: MarkBook, exhibit: string): MarkBook {
  return {
    made: book.made,
    list: book.list.filter((mark) => !markExhibits(mark).includes(exhibit)),
  };
}

/** Takes down one mark by its own key (its target is gone from the page). */
export function dropMark(book: MarkBook, key: string): MarkBook {
  return {
    made: book.made,
    list: book.list.filter((mark) => mark.key !== key),
  };
}

// ---------------------------------------------------------------------------
// The shape of a mark
// ---------------------------------------------------------------------------

/** What the page measured for one target (live-parts.ts). */
export interface TargetRects {
  box: Rect;
  lines: Rect[];
}

/** The measured targets of one mark, in the order `markTargets` gives. */
export interface MeasuredMark {
  targets: TargetRects[];
  from?: TargetRects;
  to?: TargetRects;
}

export interface MarkLabel {
  text: string;
  /** The box the handwriting sits in, in the drawing layer's pixels (before
   * its lean). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** A slight lean, degrees, from the mark's seed, about the box's centre.
   * The strokes are already turned; the wiped characters are turned by it
   * when they are set. */
  rotate: number;
  side: Side;
  /** The strokes of the plan that write the words: `[from, to)`. */
  strokes: [number, number];
  /** Characters the alphabet has no letter for, wiped in where they stand
   * (layer pixels, before the lean; times on the plan's clock). */
  wipes: WipedChar[];
}

/** One mark ready to draw. */
export interface MarkDrawing {
  /** The pen strokes, timed from the moment the mark begins. */
  plan: StrokePlan;
  label?: MarkLabel;
  /** The box round everything the mark points at. */
  target: Rect;
  /** The box round the ink. */
  bounds: Rect;
  /** The ink against the shape it was meant to take (hand/geometry.ts). */
  verdict: Verdict;
  /** For a circle or a box: the shape each loop or box took (a ring, an
   * ellipse or a box), in order. Handed back as `BuildOptions.shapes` when
   * the mark is built again, so it stays the shape it was. */
  shapes: ShapeKind[];
}

/** Another mark already on the stage, as a label being placed sees it. */
export interface OtherMark {
  /** The box round everything it points at. */
  target: Rect;
  /** Its pen strokes, but for the words it wrote (a label's box, kept clear
   * of as `BuildOptions.obstacles`): its own ink and its leader. */
  strokes: readonly { points: readonly Point[]; width: number }[];
}

/** A drawn mark as the other marks see it (`BuildOptions.others`). */
export function otherMark(drawing: MarkDrawing): OtherMark {
  const [from, to] = drawing.label?.strokes ?? [0, 0];
  return {
    target: drawing.target,
    strokes: drawing.plan.strokes.filter((_, at) => at < from || at >= to),
  };
}

/**
 * Whether a mark's words sit on another mark that came after them: over what
 * it names or over its ink, or with a leader that touches its ink or runs
 * through what it names. A teacher who drew over a note would write it
 * again elsewhere, so such words are placed again.
 */
export function crowds(
  drawing: MarkDrawing,
  other: OtherMark,
  scale = 1,
): boolean {
  const label = drawing.label;
  if (!label) return false;
  const box = { x: label.x, y: label.y, w: label.w, h: label.h };
  if (rectsIntersect(box, inflate(other.target, CONTENT_CLEARANCE * scale)))
    return true;
  if (onInk(box, inkPieces(other.strokes, GEOMETRY.labelGap / 2))) return true;
  // A leader to words the other mark also names points into its ink.
  if (rectsIntersect(inflate(other.target, 1), drawing.target)) return false;
  return drawing.plan.strokes.slice(label.strokes[1]).some((leader) => {
    const pieces = inkPieces(
      other.strokes,
      leader.width / 2 + LEADER_HUG * scale,
    );
    const named = inflate(other.target, leader.width / 2);
    return leader.points.some(
      (point) => nearInk(point, pieces) || pointIn(point, named),
    );
  });
}

/** The shape a circle or box mark takes round one group of targets. */
export type ShapeKind = OutlineShape["kind"];

export interface BuildOptions {
  /** The drawing layer's own box (0, 0, width, height): a label stays in it. */
  bounds: Rect;
  /** Things a label must keep clear of (the labels of other marks). */
  obstacles?: readonly Rect[];
  /** The other marks on the stage (`otherMark`): their words are not
   * written over what those name nor over their ink, and a leader keeps a
   * pen's width off their ink and never runs through what they name (a
   * line touching another mark's underline reads as joined to it). */
  others?: readonly OtherMark[];
  /** What is printed on the stage (live-parts.ts, `measureContent`): the
   * runs of text (with their word spaces, which a leader crosses a line
   * through), images and figure ink. A label is written in empty space
   * clear of them, the way a teacher writes in the margin or beside a short
   * line: first near what it names (`LABEL_REACH`); with no room there that
   * a leader can reach without striking out words, further off, anywhere on
   * the stage (level beside its target's own line past that line's end, by
   * a short line from the end, as a note on a line of code); only with no
   * such room at all is it written beside its target over the text, where
   * it covers the fewest letters and its halo keeps it readable. */
  content?: readonly PrintedRect[];
  /** Where this mark's words were written when it was last built (layer
   * pixels), kept when the mark is rebuilt though its target did not move
   * (the page grew, something new was printed): a teacher does not rewrite
   * words already on the board. Kept only while that place is still inside
   * `bounds` and clear of other labels and of what is printed; else the
   * words are placed afresh. */
  keep?: { x: number; y: number; side: Side };
  /** How large the pen is drawn (1 at normal size). */
  scale?: number;
  /** The shapes this mark took when it was first built (`MarkDrawing.shapes`).
   * Which shape goes round a target is decided from its proportions, and a
   * resize can carry a target across that line: decided afresh, a finished
   * loop would be redrawn as a box. So the first decision is kept. */
  shapes?: readonly ShapeKind[];
  /** The clock a label's search for a place is timed by, milliseconds
   * (`performance.now` when not given; a test passes its own). */
  clock?: () => number;
}

/** The size a label is written at, pixels. */
export const LABEL_FONT_PX = 15;
/** GUESS: the furthest a label leans either way, degrees. */
const LABEL_LEAN_DEGREES = 2.5;
/** GUESS: targets closer than this are marked by one loop or box. */
const CLUSTER_GAP = 14;
/** A leader shorter than this says nothing the label's place does not. */
const LEADER_MIN = 10;
/** GUESS: words further than this from the ink they belong to (pixels at
 * normal size; one gap beside it is 8) are joined to it by a leader, as a
 * teacher draws a line to words written in the margin. */
const LEADER_FAR = 20;
/** How far a label keeps off printed text it is written beside, pixels. */
const CONTENT_CLEARANCE = 2;
/** GUESS: how far a label first looks from what it names for empty space,
 * pixels at normal size (about five lines of body text): a teacher writes
 * close by. Only when no place that near can be joined to what it names
 * without a line through printed words does it look further, out to the
 * edge of the stage; writing over the print is the last resort. */
export const LABEL_REACH = 120;
/** How far short of what it names a leader stops, pixels at normal size. */
const LEADER_SHORT = 1.5;
/** GUESS: the share of a measured line of text (the font's full height, as
 * the browser reports it) above its letters' tops and below their feet: a
 * leader ends on the letters, not on the empty top or foot of that box. */
const TEXT_INK_TOP = 0.15;
const TEXT_INK_FOOT = 0.18;
/** GUESS: how much nearer (pixels at normal size) a place needing a leader
 * must be to win over one that needs none: words that sit plainly beside
 * what they name read better than words joined to it by a line. */
const LEADER_COST = 40;
/** GUESS: what crossing one printed line costs a leader, in pixels of
 * distance at normal size: words reached by a clean line win over words
 * whose line has to cross the text unless those are much nearer. */
const LEADER_CROSSING_COST = 80;
/** GUESS: a leader that crosses printed words must rise at least this much
 * for each pixel it runs sideways (about 35 degrees): a flatter one looks
 * like a stroke through the words. */
const LEADER_STEEP = 0.7;
/** GUESS: how far (pixels at normal size, past the pen's half width) a
 * leader keeps off printed letters it passes (a bent leader's run, a
 * slanting one beside a word space), and how far a flat leader keeps above
 * or below another label. Beside a line of print a flat leader keeps
 * further off (`LEADER_CLEAR`). */
const LEADER_HUG = 4;
/** GUESS: what a leader drawn level from words beside a line of what they
 * name to the end of that line costs, in pixels of distance at normal size
 * (as two printed lines crossed): it points at the line, not at the words
 * themselves, which reads plainly beside a line of code (a note on that
 * line) but less so in a paragraph, where a note in the room above or below
 * with a line threaded to the words themselves is plainer. */
const LEADER_LINE_END_COST = 160;
/** GUESS: how far past the end of a line of what they name (pixels at
 * normal size) words beside it are first tried: room for a short leader
 * from the line's end to them. */
const LINE_END_ROOM = 24;
/** GUESS: what a bend in a leader costs, in pixels of distance at normal
 * size: a straight line reads more plainly than one that turns a corner to
 * get round the words. */
const LEADER_BEND_COST = 30;
/** GUESS: how far a leader running flat beside a line of print keeps off its
 * letters, as a share of the line's height: nearer, a line under (or over)
 * words reads as underlining them. So a flat run never goes in the few
 * pixels between two lines, nor hugging the last line of a block: only in a
 * paragraph's gap, past the whole block or out in the margin. */
const LEADER_CLEAR = 0.6;
/** GUESS: how far (pixels at normal size, about a word space) a bent
 * leader's run may go flat beside print as it leaves its corner, where it
 * comes out of the column of word spaces it dropped down. */
const LEADER_CORNER_ROOM = 8;
/** GUESS: what each pixel of a bent leader's run within a line's height of
 * print costs, besides its length (it is never let nearer than
 * `LEADER_CLEAR`): the further off the words it runs, the less it looks tied
 * to them. */
const LEADER_ALONG_COST = 1;
/** GUESS: what each pixel of a leader running down the start or end of
 * lines of print (within a line's height of their letters) costs, besides
 * its length, as a share of `LEADER_ALONG_COST`'s pixel: a long line down
 * the edge of a block reads as a bracket round its lines. */
const LEADER_FLANK_COST = 2;
/** GUESS: the most printed lines a leader to words written further off than
 * `LABEL_REACH` crosses (between their words) on a first look: a long line
 * slashing across a block of print reads worse than one round it. Only when
 * no place anywhere can be reached that way does a leader cross more, and
 * only when none can be reached at all are the words written over the
 * print. */
const LEADER_FAR_CROSSINGS = 2;
/** GUESS: the most printed lines a leader crosses (between their words)
 * before a leader down beside the lines (`LEADER_BRACKET_LINES`) is let:
 * a line threaded through dozens of lines of code is harder to follow than
 * one down the margin with a hook into the line it names. */
const LEADER_MANY_CROSSINGS = 6;
/** GUESS: the most printed lines a leader threads through between their
 * words before the words are written over the print beside what they name:
 * about a paragraph. */
const LEADER_THREAD_CROSSINGS = 12;
/** GUESS: the radius a bent leader turns its corner with, pixels at normal
 * size: a hand rounds a corner a little. */
const LEADER_CORNER = 3;
/** How far apart a leader is looked along for printed words it would cross,
 * pixels. */
const LEADER_STEP = 2;
/** GUESS: how far (pixels at normal size, about a word of code) a woven
 * leader runs level out of the side of what it names into the empty room
 * before a line's start (or after its end) before it turns: long enough to
 * point plainly at that line. In a word space it keeps to the space's
 * middle. */
const LEADER_HOOK = 24;
/** GUESS: what each step across a woven leader takes in the room between
 * two lines (from one word space to the next), in pixels of distance at
 * normal size. */
const LEADER_JOG_COST = 12;
/** How many ways on a woven leader is looked along past each line. */
const WEAVE_BEAM = 8;
/** The side of a square of the grid a routed leader (`routedFrom`) is found
 * on, pixels at normal size: under half a code font's word space, so a
 * column of the grid stands inside each space. */
const ROUTE_CELL = 3;
/** The most squares in that grid: past it the squares grow. */
const ROUTE_CELLS_MAX = 160_000;
/** How far above and below what the words name a routed leader is looked
 * for, pixels at normal size. */
const ROUTE_REACH = 480;
/** GUESS: what being off the middle of a word space costs a routed leader
 * per grid square it goes through there, at its edge (pixels of distance):
 * a hand's line wanders, and one at the edge of a space touches letters. */
const ROUTE_OFF_MIDDLE_COST = 2;
/** GUESS: how much a label's centre being off its target's centre counts
 * against a place, per pixel: only enough to break near ties. */
const LABEL_CENTRING = 0.05;
/** GUESS: how many of its handwritten word spaces a label keeps off the side
 * of another label: closer, two notes on one line read as one phrase. */
const LABEL_APART_SPACES = 3;
/** GUESS: how far (a share of the line's height) the middle of words
 * written over the print beside a line of what they name may be off that
 * line's middle: further, they sink into the room between two lines and
 * read as a note on the words above or below. */
const OVER_PRINT_LEVEL = 0.25;
/** GUESS: the most of the height of the letters of a line beside the one
 * they name that words written over the print may cover: more, and they
 * read as a note on that line. */
const OVER_PRINT_NEIGHBOUR = 0.25;
/** GUESS: what words written level with a line of print other than the one
 * they name (in the margin beside it, past its end) cost a place, in pixels
 * of distance at normal size: there they read as a note on that line. Such
 * words are joined to their own line by a leader that ends on its letters
 * and is at least a line long, never one to a line's end. */
const NEIGHBOUR_LEVEL_COST = 240;
/** GUESS: how far (pixels at normal size) words level with a line of what
 * they name, past its end or before its start, may move up or down to fit
 * between two other notes, and how much (pixels) their boxes may overlap
 * those notes' boxes above and below: notes on two lines of code one under
 * the other stand a line apart, closer than the gap kept round a label
 * elsewhere, and a written line's box holds empty room above and below its
 * letters. */
const LEVEL_SHIFT = 3;
const LEVEL_STACK_OVERLAP = 2;
/** GUESS: the most lines of print a leader may run down beside (past their
 * starts or ends, within `LEADER_BRACKET_REACH` of their height) without
 * crossing them: more, and it reads as a bracket round those lines, not a
 * pointer to one of them. */
const LEADER_BRACKET_LINES = 3;
const LEADER_BRACKET_REACH = 4;
/** The order a label is tried beside its target, for ties. */
/** The longest the search for a place for a mark's words goes on,
 * milliseconds from the start of building the mark: past it the best place
 * found so far is taken (on a tall page of prose and pictures, where few
 * places are free of the print, looking at every one took up to 450 ms).
 * With what follows (the words over the print, the leader drawn) a mark is
 * built in under 50 ms, the first on a page included. */
const PLACE_DEADLINE_MS = 30;
/** The part of that the looks with plain leaders only may take: the looks
 * after them (a leader found round everything, through the stage's empty
 * room) need the rest. */
const PLAIN_SHARE_MS = 15;
/** How many places a look begun out of time still looks at: its first
 * places level with what the words name (a note at the end of its line). */
const LATE_LOOKS = 8;
const SIDE_ORDER: readonly Side[] = ["below", "above", "right", "left"];

const SIDES: Record<MarkSide, Side> = {
  left: "left",
  right: "right",
  top: "above",
  bottom: "below",
};

/** The box a label's handwriting takes: the box it is placed by and written
 * in (src/hand/write.ts), whatever hand writes it. */
export function estimateLabelSize(text: string, scale = 1): Size {
  return writingSize(text, LABEL_FONT_PX * scale);
}

/** How far apart two rectangles are: 0 when they touch or overlap. */
const gapBetween = (a: Rect, b: Rect) =>
  Math.hypot(
    Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w)),
    Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h)),
  );

/** The part two rectangles share, or undefined when they share none. */
function intersect(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : undefined;
}

/** A rectangle grown by `by` above and below. */
const growTall = (rect: Rect, by: number): Rect => ({
  x: rect.x,
  y: rect.y - by,
  w: rect.w,
  h: rect.h + 2 * by,
});

const inflate = (rect: Rect, by: number): Rect => ({
  x: rect.x - by,
  y: rect.y - by,
  w: rect.w + 2 * by,
  h: rect.h + 2 * by,
});

/** Boxes that sit next to each other are taken together: three lines of code
 * named one by one get one loop, two far-apart cells one each. */
function clusters(boxes: readonly Rect[]): Rect[] {
  const groups = boxes.map((box) => ({ ...box }));
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let a = 0; a < groups.length; a++)
      for (let b = a + 1; b < groups.length; b++)
        if (
          rectsIntersect(
            inflate(groups[a], CLUSTER_GAP / 2),
            inflate(groups[b], CLUSTER_GAP / 2),
          )
        ) {
          groups[a] = rectsUnion([groups[a], groups[b]]) as Rect;
          groups.splice(b, 1);
          merged = true;
          break outer;
        }
  }
  return groups;
}

/** A target's lines of text, or its box when it holds none. */
const linesOf = (target: TargetRects) =>
  target.lines.length ? target.lines : [target.box];

/** Where the letters of one measured line of text stand: the line without
 * the empty top and foot of the font's box. */
const textInk = (line: Rect): Rect => {
  const top = line.h * TEXT_INK_TOP;
  return {
    x: line.x,
    y: line.y + top,
    w: line.w,
    h: Math.max(1, line.h * (1 - TEXT_INK_TOP - TEXT_INK_FOOT)),
  };
};

/** A target's lines of text, each with where its letters stand, or its box
 * when it holds none. */
const inkLinesOf = (target: TargetRects) =>
  target.lines.length
    ? target.lines.map((line) => ({ line, ink: textInk(line) }))
    : [{ line: target.box, ink: target.box }];

const pointsBounds = (points: readonly Point[], width: number) =>
  paintedBounds(points, width);

/** How long (pixels) each piece of another mark's ink is looked at in. */
const INK_PIECE = 12;

/** A short piece of another mark's ink: its points, how near (centre line
 * to centre line) another stroke may come, and the box that holds every
 * point that near. */
interface InkPiece {
  points: readonly Point[];
  reach: number;
  box: Rect;
}

/** Other marks' strokes, each cut into short pieces kept `keep` (past both
 * pens' half widths) off, with the box round all of its pieces (looked at
 * first: most of a page is nowhere near any one stroke). */
interface Ink {
  box: Rect;
  pieces: InkPiece[];
}

function inkPieces(strokes: OtherMark["strokes"], keep: number): Ink[] {
  const inks: Ink[] = [];
  for (const stroke of strokes) {
    const pieces: InkPiece[] = [];
    const reach = stroke.width / 2 + keep;
    let piece: Point[] = [];
    let length = 0;
    const close = () => {
      const bounds = pointsBounds(piece, 0);
      if (!bounds) return;
      pieces.push({ points: piece, reach, box: inflate(bounds, reach) });
    };
    for (const point of stroke.points) {
      const last = piece[piece.length - 1];
      if (last) length += Math.hypot(point.x - last.x, point.y - last.y);
      piece.push(point);
      if (length >= INK_PIECE) {
        close();
        piece = [point];
        length = 0;
      }
    }
    if (piece.length > 1 || !pieces.length) close();
    const box = rectsUnion(pieces.map((one) => one.box));
    if (box) inks.push({ box, pieces });
  }
  return inks;
}

/** Whether a rectangle lies on any piece of ink. */
const onInk = (rect: Rect, inks: readonly Ink[]) =>
  inks.some(
    (ink) =>
      rectsIntersect(rect, ink.box) &&
      ink.pieces.some((piece) => rectsIntersect(rect, piece.box)),
  );

/** How far a point is from the line through `points`. */
function distanceToLine(point: Point, points: readonly Point[]): number {
  if (points.length === 1)
    return Math.hypot(point.x - points[0].x, point.y - points[0].y);
  let nearest = Infinity;
  for (let at = 1; at < points.length; at += 1) {
    const a = points[at - 1];
    const b = points[at];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const along = dx * dx + dy * dy;
    const f =
      along > 0
        ? Math.min(
            1,
            Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / along),
          )
        : 0;
    nearest = Math.min(
      nearest,
      Math.hypot(point.x - (a.x + dx * f), point.y - (a.y + dy * f)),
    );
  }
  return nearest;
}

/** Whether a point is too near any piece of ink. */
const nearInk = (point: Point, inks: readonly Ink[]) =>
  inks.some(
    (ink) =>
      pointIn(point, ink.box) &&
      ink.pieces.some(
        (piece) =>
          pointIn(point, piece.box) &&
          distanceToLine(point, piece.points) < piece.reach,
      ),
  );

interface Part {
  kind: StrokeKind;
  ideal: Ideal;
  /** The box the ideal shape takes up. */
  meant: Rect | undefined;
  side?: MarkSide;
  /** For an enclosing shape: which one. */
  shape?: ShapeKind;
}

const segmentBounds = (
  segments: readonly { x1: number; y1: number; x2: number; y2: number }[],
  width: number,
) =>
  pointsBounds(
    segments.flatMap((s) => [
      { x: s.x1, y: s.y1 },
      { x: s.x2, y: s.y2 },
    ]),
    width,
  );

/** How far past the proportions a ring is first chosen for it is kept once
 * chosen: beyond this it would cover the lines above and below. */
const RING_KEPT_ASPECT = 1.5;

/** The shape round one group of targets: the one it had before when it had
 * one, else the one its proportions call for. */
function shapeAround(
  box: Rect,
  kind: MarkKind,
  before: ShapeKind | undefined,
): OutlineShape | undefined {
  if (kind === "box" || before === "box") return boxAround(box);
  if (before === "ellipse") return enclosingEllipse(box);
  if (before === "ring") {
    const long = Math.max(box.w, box.h);
    const short = Math.min(box.w, box.h);
    // Still a loop either way; only its roundness gives.
    return short > 0 &&
      long / short <= GEOMETRY.ringMaxAspect * RING_KEPT_ASPECT
      ? ringAround(box)
      : enclosingEllipse(box);
  }
  return enclosingShape(box);
}

/**
 * What a bracket's ink is judged against: the box of its ideal shape (its
 * back and its two arms, a pen's width round), less what the hand varies on
 * purpose (src/hand/stroke.ts): each point a little off its place, and each
 * arm up to `bracketArmSpread` shorter. A bracket is a few pixels deep, so
 * judged against the whole ideal box a bracket drawn exactly as the hand
 * meant, with both arms a little short, covered too little of that box and
 * read as off its target. Its back, its length beside the target and the
 * arms as short as they are drawn are what it must cover.
 */
export function bracketMeant(
  points: readonly Point[],
  side: MarkSide,
  pen: number,
): Rect | undefined {
  const ideal = pointsBounds(points, pen);
  if (!ideal) return undefined;
  const scale = pen / HAND.pen.width;
  const scatter = HAND.corner.bracketScatter * scale;
  // The arms run from the back toward the target: across for a bracket on
  // the left or right, down or up for one on the top or bottom.
  const across = side === "left" || side === "right";
  const depth = across
    ? Math.abs(points[0].x - points[1].x)
    : Math.abs(points[0].y - points[1].y);
  const short = depth * HAND.corner.bracketArmSpread;
  // Each edge in by the scatter; the edge the arms end at by their shortest.
  const x0 = ideal.x + scatter + (side === "right" ? short : 0);
  const x1 = ideal.x + ideal.w - scatter - (side === "left" ? short : 0);
  const y0 = ideal.y + scatter + (side === "bottom" ? short : 0);
  const y1 = ideal.y + ideal.h - scatter - (side === "top" ? short : 0);
  if (!(x1 > x0) || !(y1 > y0)) return ideal;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The ideal shapes of a mark, before the hand draws them. */
function idealParts(
  mark: LiveMark,
  measured: MeasuredMark,
  pen: number,
  before: readonly ShapeKind[] = [],
): Part[] | undefined {
  const boxes = measured.targets.map((target) => target.box);
  switch (mark.kind) {
    case "circle":
    case "box":
      return clusters(boxes).flatMap((box, at): Part[] => {
        const shape = shapeAround(box, mark.kind, before[at]);
        if (!shape) return [];
        // A target too long and thin for a loop gets a box from the same
        // ladder; the hand draws what the shape is.
        return [
          {
            kind: shape.kind === "box" ? "box" : "circle",
            ideal: shape,
            meant: inflate(shapeBounds(shape), pen / 2),
            shape: shape.kind,
          },
        ];
      });
    case "underline":
    case "strike":
      return measured.targets.flatMap((target): Part[] => {
        const segments =
          mark.kind === "underline"
            ? underlineSegments(linesOf(target))
            : strikeSegments(linesOf(target));
        return segments.length
          ? [
              {
                kind: mark.kind as StrokeKind,
                ideal: segments,
                meant: segmentBounds(segments, pen),
              },
            ]
          : [];
      });
    case "highlight":
      return measured.targets.flatMap((target): Part[] => {
        const bands = highlightBands(linesOf(target));
        return bands.length
          ? [
              {
                kind: "highlight",
                ideal: bands,
                meant: rectsUnion(bands),
              },
            ]
          : [];
      });
    case "bracket": {
      const around = rectsUnion(boxes);
      const side = mark.side ?? "left";
      const anchors = around ? bracketPath(around, side) : undefined;
      return anchors
        ? [
            {
              kind: "bracket",
              ideal: anchors.points,
              meant: bracketMeant(anchors.points, side, pen),
              side,
            },
          ]
        : [];
    }
    case "arrow": {
      if (!measured.from || !measured.to) return undefined;
      const route = arrowRoute(measured.from.box, measured.to.box);
      if (!route) return undefined;
      const points = curvePoints(route);
      return [
        {
          kind: "arrow",
          ideal: points,
          meant: pointsBounds(points, pen),
        },
      ];
    }
    default:
      // A label draws no shape of its own: its leader is added with the text.
      return [];
  }
}

/** Strokes of several plans as one, each beginning after the one before and
 * a pen-up pause. */
function joined(plans: readonly StrokePlan[], gaps: () => number): StrokePlan {
  const strokes: HandStroke[] = [];
  let clock = 0;
  for (const plan of plans) {
    if (!plan.strokes.length) continue;
    if (strokes.length) clock += gaps();
    for (const stroke of plan.strokes)
      strokes.push({
        ...stroke,
        points: stroke.points.map((p) => ({ ...p, t: p.t + clock })),
      });
    clock += plan.duration;
  }
  return { strokes, duration: clock };
}

const inkBounds = (plan: StrokePlan) =>
  rectsUnion(
    plan.strokes.map((stroke) => paintedBounds(stroke.points, stroke.width)),
  );

/** A plan turned by `degrees` about `centre` (positive turns clockwise on
 * screen, as an SVG rotate does). */
const turned = (
  plan: StrokePlan,
  degrees: number,
  centre: Point,
): StrokePlan => {
  if (!degrees) return plan;
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return {
    duration: plan.duration,
    strokes: plan.strokes.map((stroke) => ({
      ...stroke,
      points: stroke.points.map((p) => {
        const dx = p.x - centre.x;
        const dy = p.y - centre.y;
        return {
          ...p,
          x: centre.x + dx * cos - dy * sin,
          y: centre.y + dx * sin + dy * cos,
        };
      }),
    })),
  };
};

/** The path of a leader turning once, at `bend`, from `start` to `end`: its
 * two straight stretches, the corner rounded a little the way a hand turns
 * one, with points close enough that the curve drawn through them keeps to
 * the stretches (src/hand/stroke.ts draws a list of points as one smooth
 * curve). */
export function bentPath(
  start: Point,
  bend: Point,
  end: Point,
  scale = 1,
): Point[] {
  const first = Math.hypot(bend.x - start.x, bend.y - start.y);
  const second = Math.hypot(end.x - bend.x, end.y - bend.y);
  if (!(first > 0) || !(second > 0)) return [start, end];
  const corner = Math.min(LEADER_CORNER * scale, first / 3, second / 3);
  const step = 6 * scale;
  const along = (from: Point, to: Point, length: number, by: number) => ({
    x: from.x + ((to.x - from.x) * by) / length,
    y: from.y + ((to.y - from.y) * by) / length,
  });
  const points: Point[] = [];
  const into = first - corner;
  const count = Math.max(1, Math.ceil(into / step));
  for (let at = 0; at <= count; at += 1)
    points.push(along(start, bend, first, (into * at) / count));
  const out = second - corner;
  const more = Math.max(1, Math.ceil(out / step));
  for (let at = 0; at <= more; at += 1)
    points.push(along(bend, end, second, corner + (out * at) / more));
  return points;
}

/** The path of a leader turning at each of `points` between its first and
 * last (a line woven between the words of several lines of print): its
 * straight stretches, each corner rounded a little as `bentPath` rounds
 * one. */
export function cornerPath(points: readonly Point[], scale = 1): Point[] {
  if (points.length < 3) return [...points];
  if (points.length === 3)
    return bentPath(points[0], points[1], points[2], scale);
  const out: Point[] = [];
  const step = 6 * scale;
  const lengths = points
    .slice(1)
    .map((point, at) =>
      Math.hypot(point.x - points[at].x, point.y - points[at].y),
    );
  for (let at = 0; at < lengths.length; at += 1) {
    const from = points[at];
    const to = points[at + 1];
    const length = lengths[at];
    if (!(length > 0)) continue;
    // Each end that is a corner is cut short by the corner's radius.
    const cutIn =
      at > 0
        ? Math.min(LEADER_CORNER * scale, length / 3, lengths[at - 1] / 3)
        : 0;
    const cutOut =
      at < lengths.length - 1
        ? Math.min(LEADER_CORNER * scale, length / 3, lengths[at + 1] / 3)
        : 0;
    const span = length - cutIn - cutOut;
    const count = Math.max(1, Math.ceil(span / step));
    for (let k = 0; k <= count; k += 1) {
      const by = cutIn + (span * k) / count;
      out.push({
        x: from.x + ((to.x - from.x) * by) / length,
        y: from.y + ((to.y - from.y) * by) / length,
      });
    }
  }
  return out;
}

/** `after` begins `wait` milliseconds after `before` ends (or at once when
 * `before` has no ink): one plan, and when `after` began on its clock. */
function followed(
  before: StrokePlan,
  after: StrokePlan,
  afterDuration: number,
  wait: number,
): { plan: StrokePlan; offset: number } {
  const offset = before.strokes.length ? before.duration + wait : 0;
  return {
    offset,
    plan: {
      strokes: [
        ...before.strokes,
        ...after.strokes.map((stroke) => ({
          ...stroke,
          points: stroke.points.map((p) => ({ ...p, t: p.t + offset })),
        })),
      ],
      duration: Math.max(before.duration, offset + afterDuration),
    },
  };
}

const shifted = (plan: StrokePlan, dx: number, dy: number): StrokePlan => ({
  duration: plan.duration,
  strokes: plan.strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
  })),
});

/** An outline moved by `dx`, `dy`. */
const shiftedShape = (
  shape: OutlineShape,
  dx: number,
  dy: number,
): OutlineShape =>
  shape.kind === "box"
    ? { ...shape, x: shape.x + dx, y: shape.y + dy }
    : { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };

/** Whether a point lies inside a rectangle (edges included). */
const pointIn = (point: Point, rect: Rect) =>
  point.x >= rect.x &&
  point.x <= rect.x + rect.w &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.h;

/** The first of the steps 0 to `steps` at which `holds` (false, then true
 * from some step on) is true, or `steps + 1` when it never is: looked for
 * from `guess` outwards, one step at a time. */
function firstHolding(
  steps: number,
  holds: (at: number) => boolean,
  guess: number,
): number {
  let at = Number.isFinite(guess)
    ? Math.min(Math.max(Math.round(guess), 0), steps + 1)
    : guess > 0
      ? steps + 1
      : 0;
  while (at > 0 && holds(at - 1)) at -= 1;
  while (at <= steps && !holds(at)) at += 1;
  return at;
}

/**
 * A straight line looked along every few pixels, as a leader is: its points
 * are `from + (d * at) / steps` along one axis, for `at` from 0 to `steps`.
 * The steps whose point lies in [lo, hi] (edges included), `[first, last]`
 * (first past last when none): found from where the line crosses lo and hi,
 * then checked on the very points the line is looked at, so the answer is
 * the one looking at each of them gives.
 */
export function stepsWithin(
  from: number,
  d: number,
  steps: number,
  lo: number,
  hi: number,
): [number, number] {
  if (!(lo <= hi)) return [1, 0];
  const at = (step: number) => from + (d * step) / steps;
  if (d === 0) return from >= lo && from <= hi ? [0, steps] : [1, 0];
  const toLo = ((lo - from) * steps) / d;
  const toHi = ((hi - from) * steps) / d;
  if (d > 0)
    return [
      firstHolding(steps, (step) => at(step) >= lo, toLo),
      firstHolding(steps, (step) => at(step) > hi, toHi) - 1,
    ];
  return [
    firstHolding(steps, (step) => at(step) <= hi, toHi),
    firstHolding(steps, (step) => at(step) < lo, toLo) - 1,
  ];
}

/** The steps of such a line from `a` (by `dx`, `dy` in all) whose point lies
 * in a rectangle, edges included (`pointIn`): `[first, last]`. */
export function stepsInRect(
  a: Point,
  dx: number,
  dy: number,
  steps: number,
  rect: Rect,
): [number, number] {
  // Nowhere near: a point past both ends would be past the rectangle.
  const left = Math.min(a.x, a.x + dx) - 1;
  const right = Math.max(a.x, a.x + dx) + 1;
  const up = Math.min(a.y, a.y + dy) - 1;
  const down = Math.max(a.y, a.y + dy) + 1;
  if (
    rect.x > right ||
    rect.x + rect.w < left ||
    rect.y > down ||
    rect.y + rect.h < up
  )
    return [1, 0];
  const [x0, x1] = stepsWithin(a.x, dx, steps, rect.x, rect.x + rect.w);
  if (x0 > x1) return [1, 0];
  const [y0, y1] = stepsWithin(a.y, dy, steps, rect.y, rect.y + rect.h);
  return [Math.max(x0, y0), Math.min(x1, y1)];
}

/** Things on the stage looked up by how far down they reach. `rows(top,
 * bottom)`: those whose box may hold a point between `top` and `bottom`
 * (edges included), in no set order; `walk`: each of those (and perhaps a
 * few more) in turn, from the top down (`way` 1) or the bottom up (-1),
 * until `visit` says to stop. A line a leader runs along passes few of
 * them, and one struck out is mostly struck out near where it begins. */
function rowIndex<T>(items: readonly { box: Rect; item: T }[]): {
  rows: (top: number, bottom: number) => T[];
  walk: (
    top: number,
    bottom: number,
    way: number,
    visit: (item: T) => boolean | void,
  ) => boolean;
} {
  const byTop = [...items].sort((a, b) => a.box.y - b.box.y);
  const tallest = Math.max(0, ...items.map(({ box }) => box.h));
  // The first item whose top is at or past `y`.
  const from = (y: number) => {
    let lo = 0;
    let hi = byTop.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byTop[mid].box.y < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return {
    rows(top, bottom) {
      const found: T[] = [];
      for (let at = from(top - tallest); at < byTop.length; at += 1) {
        const { box, item } = byTop[at];
        if (box.y > bottom) break;
        if (box.y + box.h >= top) found.push(item);
      }
      return found;
    },
    walk(top, bottom, way, visit) {
      const first = from(top - tallest);
      // Past the last item whose top is at or above `bottom`.
      let last = from(bottom);
      while (last < byTop.length && byTop[last].box.y <= bottom) last += 1;
      if (way >= 0) {
        for (let at = first; at < last; at += 1)
          if (visit(byTop[at].item)) return true;
      } else {
        for (let at = last - 1; at >= first; at -= 1)
          if (visit(byTop[at].item)) return true;
      }
      return false;
    },
  };
}

/** How wide a square of the grid things are looked up in by place is,
 * pixels at normal size. */
const INDEX_CELL = 24;

/** Things on the stage looked up by where they are: each is kept in every
 * square of a grid its box reaches, so what stands near a point is found
 * without looking at everything printed on the page. */
function placeIndex<T>(
  items: readonly { box: Rect; item: T }[],
  cell: number,
): (point: Point) => readonly T[] {
  const grid = new Map<number, T[]>();
  const key = (bx: number, by: number) => (by + 32768) * 65536 + (bx + 32768);
  for (const { box, item } of items)
    for (
      let by = Math.floor(box.y / cell);
      by <= Math.floor((box.y + box.h) / cell);
      by += 1
    )
      for (
        let bx = Math.floor(box.x / cell);
        bx <= Math.floor((box.x + box.w) / cell);
        bx += 1
      ) {
        const list = grid.get(key(bx, by));
        if (list) list.push(item);
        else grid.set(key(bx, by), [item]);
      }
  const none: T[] = [];
  return (point) =>
    grid.get(key(Math.floor(point.x / cell), Math.floor(point.y / cell))) ??
    none;
}

/** The rectangles of the things in an index that hold a point. */
const holding = <T extends Rect>(
  index: (point: Point) => readonly T[],
  point: Point,
) => index(point).some((rect) => pointIn(point, rect));

/** The nearest points of two rectangles that do not overlap, one on each:
 * across from each other in the middle of what they share along an axis. */
function nearestPoints(a: Rect, b: Rect): [Point, Point] {
  const axis = (a0: number, a1: number, b0: number, b1: number) => {
    const low = Math.max(a0, b0);
    const high = Math.min(a1, b1);
    if (low <= high) return [(low + high) / 2, (low + high) / 2];
    return a0 >= b1 ? [a0, b1] : [a1, b0];
  };
  const [ax, bx] = axis(a.x, a.x + a.w, b.x, b.x + b.w);
  const [ay, by] = axis(a.y, a.y + a.h, b.y, b.y + b.h);
  return [
    { x: ax, y: ay },
    { x: bx, y: by },
  ];
}

/** Which side of `of` a rectangle clear of it lies on. */
function sideOf(rect: Rect, of: Rect): Side {
  if (rect.y >= of.y + of.h) return "below";
  if (rect.y + rect.h <= of.y) return "above";
  if (rect.x >= of.x + of.w) return "right";
  return "left";
}

/**
 * Why `buildMark` has nothing to draw for a mark whose targets were all
 * found, in words for the tutor; undefined when it can be drawn.
 */
export function whyNotDrawn(
  mark: LiveMark,
  measured: MeasuredMark,
  hand: Hand,
  options: BuildOptions,
): string | undefined {
  if (buildMark(mark, measured, hand, options)) return undefined;
  if (mark.kind === "arrow")
    return "from and to are the same place, or too close for an arrow";
  if (mark.kind === "label") return "there is no room on screen for the label";
  return "what it points at has no size on screen";
}

/**
 * The strokes and label of one mark, from what the page measured. Undefined
 * when there is nothing to draw (a target with no size, an arrow between two
 * things in the same place, a label with nowhere to go).
 */
export function buildMark(
  mark: LiveMark,
  measured: MeasuredMark,
  hand: Hand,
  options: BuildOptions,
): MarkDrawing | undefined {
  const scale =
    typeof options.scale === "number" && options.scale > 0 ? options.scale : 1;
  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  /** Whether the time for finding the words a place has run out (`by`:
   * the share of it given to this part of the search). */
  const late = (by = PLACE_DEADLINE_MS) => clock() > started + by;
  const pen = HAND.pen.width * scale;
  const all = [...measured.targets, measured.from, measured.to].flatMap(
    (target) => (target ? [target.box] : []),
  );
  const target = rectsUnion(all);
  if (!target) return undefined;
  const parts = idealParts(mark, measured, pen, options.shapes);
  if (!parts) return undefined;
  if (!parts.length && mark.kind !== "label") return undefined;

  const seed = markSeed(hand, mark.key);
  const pause = subRng(seed, "pen-up");
  const gap = () => between(pause, HAND.time.penUpMs[0], HAND.time.penUpMs[1]);
  let plan = joined(
    parts.map((part, at) =>
      strokePlan(part.kind, part.ideal, hand, `${mark.key}:${at}`, {
        scale,
        ...(part.side ? { side: part.side } : {}),
      }),
    ),
    gap,
  );
  const meant = rectsUnion(parts.map((part) => part.meant));
  let ink = inkBounds(plan);
  let judged = ink && meant ? verdict(ink, meant) : undefined;
  // How far the ink was moved back onto its shape (below).
  let moved = { dx: 0, dy: 0 };
  // The hand's wander is small by construction. Ink that still ends up off
  // the shape it was meant for is moved back onto it, once.
  if (judged?.correction && ink && meant) {
    moved = judged.correction;
    plan = shifted(plan, judged.correction.dx, judged.correction.dy);
    ink = inkBounds(plan);
    judged = ink ? verdict(ink, meant) : judged;
  }

  let label: MarkLabel | undefined;
  if (mark.text) {
    // The words are written first, in their own box, so they are placed by
    // the room their own handwriting takes.
    const writing = writeText(mark.text, hand, mark.key, {
      px: LABEL_FONT_PX * scale,
    });
    const size = { w: writing.w, h: writing.h };
    // A slight lean, the same wherever the words go.
    const rotate =
      Math.round(
        between(
          subRng(seed, "label-lean"),
          -LABEL_LEAN_DEGREES,
          LABEL_LEAN_DEGREES,
        ) * 100,
      ) / 100;
    /** The words as written with their box at `spot`. */
    const wordsAt = (spot: Rect) =>
      turned(shifted(writing.plan, spot.x, spot.y), rotate, {
        x: spot.x + spot.w / 2,
        y: spot.y + spot.h / 2,
      });
    // The words' ink with their box at (0, 0), leaning as they are written:
    // a lean about the box's middle moves with the box.
    const wordsInk = wordsAt({ x: 0, y: 0, ...size }).strokes.map((stroke) => ({
      width: stroke.width,
      points: stroke.points.map((p) => ({ x: p.x, y: p.y })),
    }));
    // Beside the ink when there is some, else beside the target itself.
    const beside = ink ? (rectsUnion([ink, target]) as Rect) : target;
    // What the words are judged near: for words alone, each line of their
    // target on its own (a quote that wraps is two pieces of print, and words
    // under the gap between them are beside neither); for a mark, its ink
    // and target together.
    const fragments =
      mark.kind === "label" ? measured.targets.flatMap(linesOf) : [beside];
    const gapTo = (spot: Rect) =>
      Math.min(...fragments.map((fragment) => gapBetween(spot, fragment)));
    // Where a leader may end: on the letters of the target's lines (or the
    // box of a target that is not text), or on the mark's own ink.
    const ends = [...measured.targets, measured.from, measured.to].flatMap(
      (one) => (one ? inkLinesOf(one) : []),
    );
    const prefer = mark.side ? SIDES[mark.side] : undefined;
    const labels = options.obstacles ?? [];
    const printed = (options.content ?? []).map((rect) =>
      inflate(rect, CONTENT_CLEARANCE * scale),
    );
    // Other labels are kept a gap away, and further at their sides: two
    // notes a word space or two apart on one line read as one phrase.
    const wordSpace = Math.max(
      0,
      writingSize("a a", LABEL_FONT_PX * scale).w -
        writingSize("aa", LABEL_FONT_PX * scale).w,
    );
    const apart = Math.max(GEOMETRY.labelGap, LABEL_APART_SPACES * wordSpace);
    const labelRoom = labels.map((rect) => ({
      x: rect.x - apart,
      y: rect.y - GEOMETRY.labelGap,
      w: rect.w + 2 * apart,
      h: rect.h + 2 * GEOMETRY.labelGap,
    }));
    // The other marks: what they name and their ink, which words are never
    // written over and a leader keeps off.
    const others = options.others ?? [];
    // A leader to words also marked by another mark (a circled word) may
    // cross that mark's ink as it arrives: it points into it.
    const apartFrom = others.filter(
      (other) => !rectsIntersect(inflate(other.target, 1), target),
    );
    const otherTargets = apartFrom.map((other) => other.target);
    const otherInk = inkPieces(
      apartFrom.flatMap((other) => other.strokes),
      pen / 2 + LEADER_HUG * scale,
    );
    const marked = others.map((other) =>
      inflate(other.target, CONTENT_CLEARANCE * scale),
    );
    const markedInk = inkPieces(
      others.flatMap((other) => other.strokes),
      GEOMETRY.labelGap / 2,
    );
    /** Whether words at `spot` would be on another mark. */
    const onOther = (spot: Rect) =>
      marked.some((rect) => rectsIntersect(spot, rect)) ||
      onInk(spot, markedInk);
    // The mark's own strokes, before any words: a leader ends on them or on
    // the target, whichever the words reach first.
    const markStrokes = plan.strokes;
    // Words written at the end of the target's own line, or before its
    // start, read as belonging to it: a line through the words between
    // them would look like crossing those words out.
    const onTargetLine = (spot: Rect) =>
      (mark.kind === "label" ? fragments : [target]).some((line) => {
        const shared =
          Math.min(spot.y + spot.h, line.y + line.h) - Math.max(spot.y, line.y);
        const beside = spot.x >= line.x + line.w || spot.x + spot.w <= line.x;
        return beside && shared >= Math.min(spot.h, line.h) / 2;
      });
    // How many printed runs (or other labels) a leader would run through on
    // its way, looked at every few pixels, leaving out its last stretch on
    // the target and the ink round it, where it is meant to arrive. Infinity
    // for one that would strike out printed words: one running along a line
    // of print, and one through the letters of a run of text whose word
    // spaces are known (it must pass through a space, as a teacher draws a
    // line between the words, not across them).
    const arrivals = fragments.map((fragment) => inflate(fragment, 2 * scale));
    // The pen's own half width, kept inside a word space.
    const halfPen = pen / 2;
    const otherTargetsPen = otherTargets.map((rect) => inflate(rect, halfPen));
    // A mark's leader is routed from the words it names and stops where it
    // meets the mark's ink (`toInk`): what the loop or box encloses (as the
    // hand was meant to draw it) and the ink itself are where it arrives,
    // not the whole box round the ink, which reaches over the lines above
    // and below a circled word.
    const enclosures =
      mark.kind === "label"
        ? []
        : parts.flatMap((part) =>
            part.shape
              ? [shiftedShape(part.ideal as OutlineShape, moved.dx, moved.dy)]
              : [],
          );
    const enclosed = (point: Point) =>
      enclosures.some((shape) =>
        shape.kind === "box"
          ? pointIn(point, shapeBounds(shape))
          : shape.rx > 0 &&
            shape.ry > 0 &&
            ((point.x - shape.cx) / shape.rx) ** 2 +
              ((point.y - shape.cy) / shape.ry) ** 2 <=
              1,
      );
    // The mark's own ink, a pen's width round it (where a leader arrives),
    // and the line just short of its middle (where a leader routed from
    // the words is cut, as one drawn to the ink ends).
    const ownInk = inkPieces(plan.strokes, halfPen + scale);
    const ownInkReached = inkPieces(
      plan.strokes,
      LEADER_SHORT * scale - halfPen,
    );
    const namedArrivals = measured.targets
      .flatMap(linesOf)
      .map((line) => inflate(line, 2 * scale));
    /** Whether a point is where a leader arrives at what the words name,
     * and is not looked at for what it crosses. */
    const arriving = (point: Point) =>
      mark.kind === "label"
        ? arrivals.some((arrival) => pointIn(point, arrival))
        : namedArrivals.some((arrival) => pointIn(point, arrival)) ||
          enclosed(point) ||
          nearInk(point, ownInk);
    const crossable: readonly PrintedRect[] = [
      ...(options.content ?? []),
      ...labels,
    ];
    const inSpace = (x: number, run: PrintedRect) =>
      (run.gaps ?? []).some(
        (gap) => x - halfPen >= gap.x && x + halfPen <= gap.x + gap.w,
      );
    // The room round a line of text a leader may not run flat in: its
    // letters grown above and below by `LEADER_CLEAR` of its height (and
    // the pen's half width).
    const clearOfText = (rect: Rect) =>
      growTall(textInk(rect), LEADER_CLEAR * rect.h + halfPen);
    // What is printed (and other labels), each with the room round it a
    // leader is judged by, found by place: a page holds hundreds of lines,
    // and a leader is looked at every few pixels.
    type Near = {
      rect: PrintedRect;
      /** Its letters (`textInk`) a pen's half width round. */
      inkPen: Rect;
      /** Where a flat leader may not run by it. */
      flatRoom: Rect;
      /** What a level leader keeps off. */
      levelRoom: Rect;
    };
    const nearItems = crossable.map((rect) => {
      const ink = rect.gaps ? textInk(rect) : rect;
      const near: Near = {
        rect,
        inkPen: inflate(ink, halfPen),
        flatRoom: rect.gaps
          ? clearOfText(rect)
          : growTall(rect, LEADER_HUG * scale),
        levelRoom: inflate(ink, halfPen + scale),
      };
      return {
        box: rectsUnion([
          rect,
          near.inkPen,
          near.flatRoom,
          near.levelRoom,
        ]) as Rect,
        item: near,
      };
    });
    const nearPrint = placeIndex<Near>(nearItems, INDEX_CELL * scale);
    // The same, by how far down each reaches, for what a whole line passes.
    const nearRows = rowIndex(nearItems).rows;
    // The lines of text by their middle, each as its place among what is
    // printed.
    const textLinesAt = rowIndex(
      crossable.flatMap((rect, order) =>
        rect.gaps?.length
          ? [{ box: { ...rect, y: rect.y + rect.h / 2, h: 0 }, item: order }]
          : [],
      ),
    ).rows;
    // Of the lines of text whose middle stands strictly between `from` and
    // `to` (either way), the one whose middle is nearest `from` (the first
    // printed, of lines as near).
    const textNearest = (from: number, to: number): PrintedRect | undefined => {
      let next: number | undefined;
      let nearest = Infinity;
      for (const order of textLinesAt(Math.min(from, to), Math.max(from, to))) {
        const rect = crossable[order];
        const middle = rect.y + rect.h / 2;
        if (
          !((middle - from) * (to - from) > 0) ||
          !(Math.abs(middle - from) < Math.abs(to - from))
        )
          continue;
        const off = Math.abs(middle - from);
        if (
          off < nearest ||
          (off === nearest && next !== undefined && order < next)
        ) {
          nearest = off;
          next = order;
        }
      }
      return next === undefined ? undefined : crossable[next];
    };
    /** A leader: a line from `start` (by the words) to `end` (on what they
     * name), straight, or turning once at `bend`. */
    type Leader = { start: Point; end: Point; bend?: Point; via?: Point[] };
    /** Every point a leader passes, from the words to what they name. */
    const leaderPoints = (leader: Leader): Point[] => [
      leader.start,
      ...(leader.via ?? (leader.bend ? [leader.bend] : [])),
      leader.end,
    ];
    // `limit`: past this many lines crossed the leader is of no use, and
    // Infinity is given as soon as it is reached.
    const crossings = (leader: Leader, limit = Infinity) => {
      const a = leader.start;
      const dx = leader.end.x - a.x;
      const dy = leader.end.y - a.y;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / LEADER_STEP));
      const steep = Math.abs(dy) >= Math.abs(dx) * LEADER_STEEP;
      const pointAt = (at: number): Point => ({
        x: a.x + (dx * at) / steps,
        y: a.y + (dy * at) / steps,
      });
      // Whether the point at a step is looked at (it is not where the
      // leader arrives): asked once each.
      const looked = new Int8Array(steps + 1);
      const away = (at: number) => {
        if (!looked[at]) looked[at] = arriving(pointAt(at)) ? 2 : 1;
        return looked[at] === 1;
      };
      // Never touching another mark's ink, nor through what it names.
      for (const rect of otherTargetsPen) {
        const [first, last] = stepsInRect(a, dx, dy, steps, rect);
        for (let at = first; at <= last; at += 1) if (away(at)) return Infinity;
      }
      for (const ink of otherInk) {
        const [first, last] = stepsInRect(a, dx, dy, steps, ink.box);
        for (let at = first; at <= last; at += 1)
          if (nearInk(pointAt(at), [ink]) && away(at)) return Infinity;
      }
      // A flatter line under or over a line of print reads as underlining
      // (or striking) those words: it is kept well off their letters
      // (`LEADER_CLEAR`), and off other labels by `LEADER_HUG`. The lines
      // it runs through, each only between its words.
      let hit = 0;
      const top = Math.min(a.y, a.y + dy) - 1;
      const bottom = Math.max(a.y, a.y + dy) + 1;
      for (const { rect, flatRoom } of nearRows(top, bottom)) {
        const [first, last] = stepsInRect(
          a,
          dx,
          dy,
          steps,
          steep ? rect : flatRoom,
        );
        let through = false;
        for (let at = first; at <= last; at += 1) {
          if (!away(at)) continue;
          through = true;
          // Along a line, or through its letters: words struck out.
          if (!steep) return Infinity;
          if (!rect.gaps) break;
          if (!inSpace(pointAt(at).x, rect)) return Infinity;
        }
        if (through && ++hit > limit) return Infinity;
      }
      return hit;
    };
    // A leader from `start` on the edge of the words' box at `spot` to what
    // they name: on the letters of the target's lines (or its box when it is
    // not text) or on the mark's own ink (an underline's stroke, a loop),
    // whichever the words reach first, just short of it. It begins just off
    // the words' own ink, so the line joins the writing to what it names
    // rather than floating between them. `span`: how far the words' box is
    // from what it names (the line's box, not its letters), which decides
    // whether a leader is worth drawing.
    // `straight`: it drops plumb from `start` (down a column of word
    // spaces), ending where it meets the ink or the letters. `fromWords`
    // false: `start` is not on the words (the bend of a bent leader) and is
    // kept as it is.
    const leaderAt = (
      spot: Rect,
      start: Point,
      straight = false,
      fromWords = true,
    ) => {
      let edge: Point | undefined;
      let nearest = Infinity;
      let span = Infinity;
      const clamp = (rect: Rect): Point => ({
        x: Math.min(Math.max(start.x, rect.x), rect.x + rect.w),
        y: Math.min(Math.max(start.y, rect.y), rect.y + rect.h),
      });
      const consider = (point: Point, box: Point = point) => {
        const d = Math.hypot(point.x - start.x, point.y - start.y);
        if (d < nearest) {
          nearest = d;
          edge = point;
          span = Math.hypot(box.x - start.x, box.y - start.y);
        }
      };
      for (const { line, ink } of ends) {
        const inside = start.x >= ink.x && start.x <= ink.x + ink.w;
        if (straight && !inside) continue;
        consider(clamp(ink), clamp(line));
      }
      for (const stroke of markStrokes) {
        const points = stroke.points;
        if (!straight) {
          for (const point of points) consider(point);
          continue;
        }
        // Plumb: where the stroke's centre line crosses the column.
        for (let at = 1; at < points.length; at += 1) {
          const a = points[at - 1];
          const b = points[at];
          const lo = Math.min(a.x, b.x);
          const hi = Math.max(a.x, b.x);
          if (start.x < lo - 0.01 || start.x > hi + 0.01) continue;
          const f = hi - lo > 1e-6 ? (start.x - a.x) / (b.x - a.x) : 0;
          consider({ x: start.x, y: a.y + (b.y - a.y) * f });
        }
      }
      // Nothing straight across: the nearest edge of what it names.
      if (!edge)
        for (const { line, ink } of ends) consider(clamp(ink), clamp(line));
      const to: Point = edge ?? start;
      const run = Math.hypot(to.x - start.x, to.y - start.y);
      const short = run > 0 ? Math.min(LEADER_SHORT * scale, run) / run : 0;
      const end = {
        x: to.x + (start.x - to.x) * short,
        y: to.y + (start.y - to.y) * short,
      };
      return {
        start: fromWords ? offWords(spot, start, end) : start,
        end,
        span,
      };
    };
    // The start of a leader brought from the edge of the words' box to just
    // off their ink, along the leader: the written stroke nearest the target
    // within a pen's reach of the line, or the box edge where no stroke is.
    const offWords = (spot: Rect, start: Point, end: Point): Point => {
      const run = Math.hypot(end.x - start.x, end.y - start.y);
      if (!run) return start;
      const ux = (end.x - start.x) / run;
      const uy = (end.y - start.y) / run;
      let reach = -Infinity;
      let width = 0;
      const ox = spot.x - start.x;
      const oy = spot.y - start.y;
      for (const stroke of wordsInk)
        for (const p of stroke.points) {
          const along = (p.x + ox) * ux + (p.y + oy) * uy;
          const across = Math.abs((p.x + ox) * uy - (p.y + oy) * ux);
          if (across > pen * 1.5 || along <= reach) continue;
          reach = along;
          width = stroke.width;
        }
      if (!Number.isFinite(reach)) return start;
      const at = reach + width / 2 + LEADER_SHORT * scale;
      // Never past the end, nor further off than the box edge already was.
      const clamped = Math.min(Math.max(at, -spot.h), run - LEADER_MIN / 2);
      if (clamped >= 0) return start;
      return { x: start.x + ux * clamped, y: start.y + uy * clamped };
    };
    // The leader from words in this place to what they name, with the
    // printed lines it crosses (Infinity: it would strike out words), or
    // undefined when they need none. Words alone always point at what they
    // name, unless they sit right beside it; the words of another mark only
    // when they had to be written further off.
    // `bound`: a woven leader (`weaveFrom`) costing this much or more is of
    // no use (the place cannot win with it) and is not looked for. Found
    // once for each place, unless asked again with a looser bound.
    // One found while brackets were not let (`bracketsLet`) holds after
    // they are, unless a bracket was struck out finding it.
    const plainSeen = new Map<
      string,
      {
        bound: number;
        cap: number;
        brackets: boolean;
        struck: boolean;
        found: ReturnType<typeof plainLeaderFound>;
      }
    >();
    const plainLeaderFrom = (spot: Rect, bound = Infinity, cap = Infinity) => {
      const key = `${spot.x},${spot.y}`;
      const seen = plainSeen.get(key);
      if (
        seen &&
        seen.bound >= bound &&
        seen.cap >= cap &&
        (seen.brackets === bracketsLet || !seen.struck)
      )
        return seen.found;
      const before = bracketsStruck;
      const found = plainLeaderFound(spot, bound, cap);
      plainSeen.set(key, {
        bound,
        cap,
        brackets: bracketsLet,
        struck: bracketsStruck !== before,
        found,
      });
      return found;
    };
    type Plain = Leader & {
      crossed: number;
      length: number;
      along?: number;
      jogs?: number;
      lineEnd?: boolean;
    };
    // What a plain leader to words at a place is found from that does not
    // depend on how far it may cross or what it must beat: found once for
    // each place, for every look (`plainLeaderFound`). `found`: the leader
    // itself when it is settled before those (or undefined); else what
    // they name, the plumb line, and the slanting and bent ones (cut at the
    // mark's ink, not yet judged as brackets).
    type PlainParts =
      | { settled: true; found: Plain | undefined }
      | {
          settled: false;
          routed: Rect;
          straight: Plain;
          slant: Plain | undefined;
          bent: Plain | undefined;
        };
    const partsSeen = new Map<number, Map<number, PlainParts>>();
    const plainParts = (spot: Rect): PlainParts => {
      let byX = partsSeen.get(spot.y);
      if (!byX) partsSeen.set(spot.y, (byX = new Map()));
      let parts = byX.get(spot.x);
      if (!parts) byX.set(spot.x, (parts = plainPartsOnce(spot)));
      return parts;
    };
    const plainPartsOnce = (spot: Rect): PlainParts => {
      const settled = (found: Plain | undefined): PlainParts => ({
        settled: true,
        found,
      });
      const far = gapTo(spot) > LEADER_FAR * scale;
      if (!far && (mark.kind !== "label" || onTargetLine(spot)))
        return settled(undefined);
      // Further along the target's own line, the words of a mark are shown
      // to be its by its ink, while they are close by (`LABEL_REACH`);
      // words alone, and a mark's words further off than that, are joined
      // by a line, which never runs through the printed words between (it
      // would strike them out): it bends round them, or they are written
      // elsewhere.
      if (
        mark.kind !== "label" &&
        onTargetLine(spot) &&
        gapTo(spot) <= LABEL_REACH * scale
      )
        return settled(undefined);
      // A short line from the words to what they name: for a label the
      // thing itself, for another mark its ink. From the words' nearest
      // point, as straight down, up or across as the two boxes allow: the
      // shortest line, crossing the least.
      // For words alone, the nearest piece of their target.
      const named = fragments.reduce((a, b) =>
        gapBetween(spot, b) < gapBetween(spot, a) ? b : a,
      );
      const first = leaderAt(spot, nearestPoints(spot, named)[0]);
      if (first.span < LEADER_MIN) return settled(undefined);
      let best = { ...first, crossed: crossings(first), length: 0 };
      best.length = lengthOf(best);
      if (best.crossed === 0) return settled(best);
      // Words level with a line of what they name, past the end of its
      // printed line (or before its start), where a line to what they name
      // would run through the words between: a short level line out from
      // the end of that line, as a teacher writes a note beside a line of
      // code; none when they sit right by it.
      const besideLine = lineEndFrom(spot);
      if (besideLine) return settled(besideLine);
      // A mark's leader is routed from the words it names (a loop round a
      // word reaches over the lines above and below it, which a leader from
      // the loop's edge would have no way through), and cut where it meets
      // the mark's ink.
      const routed =
        mark.kind === "label"
          ? named
          : ends
              .map(({ ink }) => ink)
              .reduce((a, b) =>
                gapBetween(spot, b) < gapBetween(spot, a) ? b : a,
              );
      const plumbed = plumbFrom(spot, routed, first.start, best, lengthOf);
      const straight = toInk(plumbed) ?? plumbed;
      if (Number.isFinite(straight.crossed)) return settled(straight);
      // No plumb line gets through between the words: a slanting one that
      // threads the word spaces of the lines between, or one that turns
      // once, in empty room clear of the words, whichever is plainer.
      return {
        settled: false,
        routed,
        straight,
        slant: toInk(slantFrom(spot, routed, lengthOf)),
        bent: toInk(bentFrom(spot, routed)),
      };
    };
    const lengthOf = (leader: Leader) =>
      Math.hypot(leader.end.x - leader.start.x, leader.end.y - leader.start.y);
    const plainLeaderFound = (
      spot: Rect,
      bound: number,
      cap: number,
    ): Plain | undefined => {
      const parts = plainParts(spot);
      if (parts.settled) return parts.found;
      const { routed, straight } = parts;
      // Never one reading as a bracket round the lines it runs beside.
      const slant = notBracket(parts.slant);
      const bent = notBracket(parts.bent);
      const weight = (leader: { crossed: number; length: number }) =>
        leader.length + leader.crossed * LEADER_CROSSING_COST * scale;
      type Found = Leader & { crossed: number; length: number; along?: number };
      // What a leader costs over its plain length and crossings: a turn, and
      // its way round.
      const extra = (leader: Found & { jogs?: number }) =>
        leader.bend
          ? LEADER_BEND_COST * scale +
            (leader.along ?? 0) * LEADER_ALONG_COST +
            (leader.jogs ?? 0) * LEADER_JOG_COST * scale
          : 0;
      let chosen: Found | undefined = slant ?? bent;
      if (slant && bent)
        chosen = weight(slant) <= weight(bent) + extra(bent) ? slant : bent;
      // One threaded between the words of each line, stepping across in the
      // room between two lines where their spaces do not stand in a column,
      // or round a short line's end: when nothing plainer gets through.
      const woven = notBracket(
        toInk(
          weaveFrom(
            spot,
            routed,
            cap,
            Math.min(
              bound,
              chosen
                ? weight(chosen) + extra(chosen) - LEADER_BEND_COST * scale
                : Infinity,
            ),
          ),
        ),
      );
      if (
        woven &&
        (!chosen ||
          weight(woven) + extra(woven) < weight(chosen) + extra(chosen))
      )
        return woven;
      return chosen ?? straight;
    };
    // A leader routed from the words a mark names cut where it first meets
    // the mark's own ink, coming from the words: the rest of it would be
    // drawn over the loop and inside it.
    const toInk = <T extends Leader & { length: number }>(
      leader: T | undefined,
    ): T | undefined => {
      if (!leader || mark.kind === "label") return leader;
      const path = leaderPoints(leader);
      for (let at = 1; at < path.length; at += 1) {
        const a = path[at - 1];
        const b = path[at];
        const run = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(run / (LEADER_STEP / 2)));
        for (let step = at === 1 ? 1 : 0; step <= steps; step += 1) {
          const point = {
            x: a.x + ((b.x - a.x) * step) / steps,
            y: a.y + ((b.y - a.y) * step) / steps,
          };
          if (!nearInk(point, ownInkReached) && !enclosed(point)) continue;
          const kept = [...path.slice(0, at), point];
          if (kept.length === path.length && step === steps) return leader;
          const corners = kept.slice(1, -1);
          let length = 0;
          for (let k = 1; k < kept.length; k += 1)
            length += Math.hypot(
              kept[k].x - kept[k - 1].x,
              kept[k].y - kept[k - 1].y,
            );
          // Too short to say anything past the loop: not cut.
          if (length < LEADER_MIN) return leader;
          const cut: T = {
            ...leader,
            end: point,
            length,
          };
          delete cut.bend;
          delete cut.via;
          if (corners.length === 1) cut.bend = corners[0];
          else if (corners.length > 1) {
            cut.via = corners;
            cut.bend = corners[corners.length - 1];
          }
          return cut;
        }
      }
      return leader;
    };
    // Words level with a line of what they name, past the end of the
    // printed line it is on (or before its start): the short level leader
    // from the words to just past that line's end (`lineEnd`), or undefined
    // when the words are not there. One too short to be seen, or touching
    // anything, strikes the place out (`crossed` Infinity): words that far
    // from what they name, right at the end of its line, would read as a
    // note on the words they follow.
    const lineEndFrom = (spot: Rect) => {
      const middle = spot.y + spot.h / 2;
      for (const line of measured.targets.flatMap(linesOf)) {
        if (middle < line.y || middle > line.y + line.h) continue;
        const run = (options.content ?? []).find(
          (rect) =>
            rect.gaps &&
            Math.abs(rect.y + rect.h / 2 - (line.y + line.h / 2)) <
              Math.min(rect.h, line.h) / 2 &&
            rect.x <= line.x + line.w &&
            rect.x + rect.w >= line.x,
        );
        if (!run) continue;
        const after = spot.x >= run.x + run.w;
        const before = spot.x + spot.w <= run.x;
        if (!after && !before) continue;
        const ink = textInk(run);
        const y = ink.y + ink.h / 2;
        const from = after
          ? run.x + run.w + halfPen + LEADER_HUG * scale
          : run.x - halfPen - LEADER_HUG * scale;
        const edge = { x: after ? spot.x : spot.x + spot.w, y };
        const end = { x: from, y };
        const start =
          Math.abs(edge.x - from) < LEADER_MIN
            ? edge
            : offWords(spot, edge, end);
        const length = Math.abs(start.x - end.x);
        const clear = length >= LEADER_MIN && levelClear(start, end);
        return {
          start,
          end,
          crossed: clear ? 0 : Infinity,
          length,
          lineEnd: true,
        };
      }
      return undefined;
    };
    // Whether a level leader from `a` to `b` touches nothing: no printed
    // letters, picture or figure ink, other label, other mark's ink or what
    // another mark names.
    const levelClear = (a: Point, b: Point) => {
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / LEADER_STEP),
      );
      for (let at = 0; at <= steps; at += 1) {
        const point = {
          x: a.x + ((b.x - a.x) * at) / steps,
          y: a.y + ((b.y - a.y) * at) / steps,
        };
        if (!pointIn(point, options.bounds)) return false;
        if (
          nearInk(point, otherInk) ||
          otherTargetsPen.some((rect) => pointIn(point, rect))
        )
          return false;
        for (const { levelRoom } of nearPrint(point))
          if (pointIn(point, levelRoom)) return false;
      }
      return true;
    };
    // A straight leader slanting from words above or below what they name
    // through a word space of each line between (no flatter than
    // `LEADER_STEEP`), as a teacher threads a line between the words: the
    // shortest, crossing the fewest lines; undefined when there is none.
    const slantFrom = (
      spot: Rect,
      named: Rect,
      lengthOf: (leader: Leader) => number,
    ) => {
      const above = spot.y + spot.h <= named.y;
      const below = spot.y >= named.y + named.h;
      if (!above && !below) return undefined;
      const low = named.x + halfPen + 1;
      const high = named.x + named.w - halfPen - 1;
      if (low > high) return undefined;
      const letters = mark.kind === "label" ? textInk(named) : named;
      const yEnd = below ? letters.y + letters.h : letters.y;
      const yStart = below ? spot.y : spot.y + spot.h;
      const top = Math.min(yEnd, yStart);
      const bottom = Math.max(yEnd, yStart);
      // The lines in the way, nearest what they name first.
      const between = crossable
        .filter(
          (rect) =>
            rect.gaps?.length &&
            rect.y + rect.h / 2 > top &&
            rect.y + rect.h / 2 < bottom,
        )
        .sort((a, b) => Math.abs(a.y - yEnd) - Math.abs(b.y - yEnd));
      if (!between.length) return undefined;
      const middle = (rect: PrintedRect) => rect.y + rect.h / 2;
      const spaces = (rect: PrintedRect) =>
        (rect.gaps ?? []).map((gap) => gap.x + gap.w / 2);
      // Lines through a space of the nearest line from points along what
      // they name, and through a space of each of the two nearest lines.
      const lines: { ex: number; slope: number }[] = [];
      const [first, second] = between;
      const step = Math.max(2, (high - low) / 24);
      for (let ex = low; ex <= high + 0.01; ex += step)
        for (const x of spaces(first))
          lines.push({ ex, slope: (x - ex) / (middle(first) - yEnd) });
      if (second)
        for (const a of spaces(first))
          for (const b of spaces(second)) {
            const slope = (b - a) / (middle(second) - middle(first));
            lines.push({ ex: a - slope * (middle(first) - yEnd), slope });
          }
      let best: (Leader & { crossed: number; length: number }) | undefined;
      let bestCost = Infinity;
      for (const { ex, slope } of lines) {
        if (!(ex >= low && ex <= high)) continue;
        if (Math.abs(slope) > 1 / LEADER_STEEP) continue;
        const sx = ex + slope * (yStart - yEnd);
        if (sx < spot.x + halfPen || sx > spot.x + spot.w - halfPen) continue;
        const start = { x: sx, y: yStart };
        const run = Math.hypot(ex - sx, yEnd - yStart);
        if (run < LEADER_MIN) continue;
        const short = Math.min(LEADER_SHORT * scale, run) / run;
        const end = {
          x: ex + (sx - ex) * short,
          y: yEnd + (yStart - yEnd) * short,
        };
        const leader = { start: offWords(spot, start, end), end };
        const crossed = crossings(leader);
        if (!Number.isFinite(crossed)) continue;
        const length = lengthOf(leader);
        const cost = length + crossed * LEADER_CROSSING_COST * scale;
        if (cost < bestCost) {
          best = { ...leader, crossed, length };
          bestCost = cost;
        }
      }
      return best;
    };
    // The best of `best` and the lines dropping plumb from words above or
    // below what they name.
    const plumbFrom = (
      spot: Rect,
      named: Rect,
      from: Point,
      first: Leader & { crossed: number; length: number },
      lengthOf: (leader: Leader) => number,
    ) => {
      let best = first;
      // Words above or below what they name: the line may drop straight
      // down (or up) anywhere the two share across, and is moved to where
      // it passes between the words of every line it crosses (a word
      // space, the empty end of a short line).
      const low = Math.max(spot.x, named.x) + halfPen + 1;
      const high = Math.min(spot.x + spot.w, named.x + named.w) - halfPen - 1;
      const above = spot.y + spot.h <= named.y;
      const below = spot.y >= named.y + named.h;
      if (low > high || (!above && !below)) return best;
      const top = above ? spot.y + spot.h : named.y + named.h;
      const bottom = above ? named.y : spot.y;
      const columns = new Set<number>();
      for (const rect of crossable) {
        if (rect.y + rect.h < top || rect.y > bottom) continue;
        for (const gap of rect.gaps ?? []) columns.add(gap.x + gap.w / 2);
        columns.add(rect.x - halfPen - 2);
        columns.add(rect.x + rect.w + halfPen + 2);
      }
      for (const x of [...columns].sort(
        (a, b) => Math.abs(a - from.x) - Math.abs(b - from.x),
      )) {
        if (x < low || x > high) continue;
        const leader = leaderAt(
          spot,
          { x, y: above ? spot.y + spot.h : spot.y },
          true,
        );
        if (leader.span < LEADER_MIN) continue;
        const crossed = crossings(leader);
        if (crossed < best.crossed)
          best = { ...leader, crossed, length: lengthOf(leader) };
        if (crossed === 0) break;
      }
      return best;
    };
    // What a bent leader's run through empty room keeps off: the letters of
    // every printed line (not the empty top and foot of its box), pictures
    // and figure ink, and other labels.
    const keepOff: { box: Rect; text?: PrintedRect }[] = [
      ...(options.content ?? []).map((rect) =>
        rect.gaps
          ? {
              box: inflate(textInk(rect), halfPen + LEADER_HUG * scale),
              text: rect,
            }
          : { box: inflate(rect, halfPen + scale) },
      ),
      ...labels.map((box) => ({ box })),
    ];
    const rectIndex = (rects: readonly Rect[]) =>
      placeIndex(
        rects.map((box) => ({ box, item: box })),
        INDEX_CELL * scale,
      );
    const textLines = (options.content ?? []).filter((rect) => rect.gaps);
    // Where a flat run would read as underlining (or overlining) a line of
    // print: closer than `LEADER_CLEAR` of a line's height to its letters.
    const underlining = textLines.map(clearOfText);
    // Within a line's height of its letters: a run there is let be, at a
    // cost.
    const besidePrint = textLines.map((rect) =>
      growTall(textInk(rect), rect.h),
    );
    // How far a drop from `from` to `to` runs by the start or end of lines of
    // print (other than those the words name), within a line's height of
    // their letters: a long line down the edge of a block of text reads as
    // a bracket round its lines, not a leader to one of them.
    const flanking = textLines
      .filter(
        (rect) =>
          !fragments.some(
            (line) =>
              Math.abs(rect.y + rect.h / 2 - (line.y + line.h / 2)) <
              Math.min(rect.h, line.h) / 2,
          ),
      )
      .flatMap((rect) => {
        const ink = growTall(textInk(rect), rect.h);
        return [
          { ...ink, x: ink.x - rect.h, w: rect.h },
          { ...ink, x: ink.x + ink.w, w: rect.h },
        ];
      });
    const flankingAt = rectIndex(flanking);
    // All that a run (`runAlong`) is judged by, found by place at once:
    // what it keeps off (0), where a level run would underline a line (1),
    // within a line's height of print (2), by a line's start or end (3).
    type RunNear = { box: Rect; kind: number; text?: PrintedRect };
    const runNear = rowIndex<RunNear>(
      [
        ...keepOff.map((one) => ({ ...one, kind: 0 })),
        ...underlining.map((box) => ({ box, kind: 1 })),
        ...besidePrint.map((box) => ({ box, kind: 2 })),
        ...flanking.map((box) => ({ box, kind: 3 })),
      ].map((item) => ({ box: item.box, item })),
    );
    // Only once there is no other place but over the print (`overPrint`):
    // a leader down beside the lines, ending in a level hook into what the
    // words name, still reads as the teacher's; words over code hardly do.
    let bracketsLet = false;
    // How many leaders were struck out as brackets.
    let bracketsStruck = 0;
    // The printed lines that are not a line of what the words name.
    const ownLines = measured.targets.flatMap(linesOf);
    const otherLines = textLines.filter(
      (rect) =>
        !ownLines.some(
          (line) =>
            Math.abs(rect.y + rect.h / 2 - (line.y + line.h / 2)) <
            Math.min(rect.h, line.h) / 2,
        ),
    );
    // Whether a leader runs down beside more than `LEADER_BRACKET_LINES`
    // lines of print in a row (other than those the words name) without
    // crossing any: past their starts or ends, close by. A long line down
    // the edge of a block reads as a bracket round its lines; one passing
    // the empty ends of a few short lines as it goes down between the words
    // of the others does not.
    const linesDown = otherLines
      .map((rect) => ({ rect, ink: textInk(rect) }))
      .sort((a, b) => a.ink.y + a.ink.h / 2 - (b.ink.y + b.ink.h / 2));
    const bracketing = (leader: Leader) => {
      if (bracketsLet) return false;
      const path = leaderPoints(leader);
      for (let at = 1; at < path.length; at += 1) {
        const a = path[at - 1];
        const b = path[at];
        const dy = b.y - a.y;
        if (Math.abs(dy) < Math.abs(b.x - a.x) * LEADER_STEEP) continue;
        const lo = Math.min(a.y, b.y);
        const hi = Math.max(a.y, b.y);
        let beside = 0;
        for (const { rect, ink } of linesDown) {
          const middle = ink.y + ink.h / 2;
          if (middle < lo) continue;
          if (middle > hi) break;
          const x = a.x + ((b.x - a.x) * (middle - a.y)) / dy;
          const reach = LEADER_BRACKET_REACH * rect.h;
          if (x > ink.x && x < ink.x + ink.w) beside = 0;
          else if (
            (x <= ink.x && ink.x - x <= reach) ||
            (x >= ink.x + ink.w && x - (ink.x + ink.w) <= reach)
          )
            beside += 1;
          if (beside > LEADER_BRACKET_LINES) {
            bracketsStruck += 1;
            return true;
          }
        }
      }
      return false;
    };
    /** A leader that does not read as a bracket, or undefined. */
    const notBracket = <T extends Leader>(leader: T | undefined) =>
      leader && (bracketsLet || !bracketing(leader)) ? leader : undefined;
    const besideEnds = (from: Point, to: Point) => {
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      const steps = Math.max(1, Math.ceil(length / LEADER_STEP));
      let along = 0;
      for (let at = 1; at <= steps; at += 1) {
        const point = {
          x: from.x + ((to.x - from.x) * at) / steps,
          y: from.y + ((to.y - from.y) * at) / steps,
        };
        if (holding(flankingAt, point))
          along += (length / steps) * LEADER_FLANK_COST;
      }
      return along;
    };
    // How far a run from `from` (a bend) to `to` goes within a line's height
    // of print, in pixels, and the lines of print it crosses (steep, between
    // their words); undefined when it touches letters, a picture or a label
    // (outside `skip`, the words' own box), or runs flat where it would read
    // as underlining a line of print (but for a word space's room as it
    // leaves its corner).
    // `cap`: the most lines of print it may cross; one crossing more is of
    // no use.
    // Many places for the words share a run (from one bend to the same
    // point on the edge of their box): each is looked along once for the
    // points it skips.
    type Run = { along: number; crossed: Set<PrintedRect> } | undefined;
    type RunSeen = {
      cap: number;
      skip0: number;
      skip1: number;
      to: number;
      run: Run;
    };
    const runsSeen = new Map<number, Map<number, Map<number, RunSeen[]>>>();
    const runAlong = (from: Point, to: Point, skip: Rect, cap = Infinity) => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(length / LEADER_STEP));
      let [skip0, skip1] = stepsInRect(from, dx, dy, steps, skip);
      if (skip0 > skip1) [skip0, skip1] = [1, 0];
      // By where it begins, then where it ends.
      let byFrom = runsSeen.get(from.x);
      if (!byFrom) runsSeen.set(from.x, (byFrom = new Map()));
      let byTo = byFrom.get(from.y);
      if (!byTo) byFrom.set(from.y, (byTo = new Map()));
      let seen = byTo.get(to.x);
      if (!seen) byTo.set(to.x, (seen = []));
      for (const one of seen)
        if (
          one.cap === cap &&
          one.skip0 === skip0 &&
          one.skip1 === skip1 &&
          one.to === to.y
        )
          return one.run;
      const run = runAlongOnce(from, to, skip0, skip1, cap);
      seen.push({ cap, skip0, skip1, to: to.y, run });
      return run;
    };
    const runAlongOnce = (
      from: Point,
      to: Point,
      skip0: number,
      skip1: number,
      cap: number,
    ): Run => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(length / LEADER_STEP));
      const flat = Math.abs(dy) < Math.abs(dx) * LEADER_STEEP;
      const pointAt = (at: number): Point => ({
        x: from.x + (dx * at) / steps,
        y: from.y + (dy * at) / steps,
      });
      // What each point looked at is by: 1 within a line's height of print,
      // 2 by a line's start or end; 4 in the words' own box (`skip0` to
      // `skip1`), not looked at.
      const marks = new Uint8Array(steps + 1);
      for (let at = skip0; at <= skip1; at += 1) marks[at] = 4;
      for (const rect of otherTargetsPen) {
        const [first, last] = stepsInRect(from, dx, dy, steps, rect);
        for (let at = first; at <= last; at += 1)
          if (marks[at] !== 4) return undefined;
      }
      for (const ink of otherInk) {
        const [first, last] = stepsInRect(from, dx, dy, steps, ink.box);
        for (let at = first; at <= last; at += 1)
          if (marks[at] !== 4 && nearInk(pointAt(at), [ink])) return undefined;
      }
      const crossed = new Set<PrintedRect>();
      const top = Math.min(from.y, from.y + dy) - 1;
      const bottom = Math.max(from.y, from.y + dy) + 1;
      // From where it begins: what strikes it out is mostly near there.
      const struck = runNear.walk(top, bottom, dy, ({ box, kind, text }) => {
        const [first, last] = stepsInRect(from, dx, dy, steps, box);
        for (let at = first; at <= last; at += 1) {
          if (marks[at] === 4) continue;
          if (kind === 0) {
            if (flat || !text || !inSpace(pointAt(at).x, text)) return true;
            crossed.add(text);
            if (crossed.size > cap) return true;
          } else if (kind === 1) {
            // Flat where it would read as underlining a line of print, but
            // for a word space's room as it leaves its corner.
            if (flat && (length * at) / steps > LEADER_CORNER_ROOM * scale)
              return true;
          } else marks[at] |= kind === 2 ? 1 : 2;
        }
        return false;
      });
      if (struck) return undefined;
      let along = 0;
      for (let at = 1; at <= steps; at += 1) {
        const mark = marks[at];
        if (mark === 4) continue;
        if (mark & 1) along += length / steps;
        if (mark & 2) along += (length / steps) * LEADER_FLANK_COST;
      }
      return { along, crossed };
    };
    // A leader that turns once: from what the words name it drops plumb
    // (or rises), between the words of every line it passes, into empty
    // room (the room between two lines, or past the last of them), and
    // turns there to run to the words without touching any letters, as a
    // teacher draws a line out of the text to a note in the margin. The
    // shortest such line, crossing the fewest lines; undefined when there
    // is none.
    const bentFrom = (spot: Rect, named: Rect) => {
      const low = named.x + halfPen + 1;
      const high = named.x + named.w - halfPen - 1;
      if (low > high) return undefined;
      const below = spot.y >= named.y + named.h;
      const above = spot.y + spot.h <= named.y;
      const downFirst =
        spot.y + spot.h / 2 >= named.y + named.h / 2 ? [1, -1] : [-1, 1];
      const ways = below ? [1] : above ? [-1] : downFirst;
      let best:
        | (Leader & {
            bend: Point;
            crossed: number;
            length: number;
            along: number;
          })
        | undefined;
      let bestCost = Infinity;
      for (const way of ways)
        for (const drop of bendsFrom(named, way, low, high)) {
          // The least it could cost: its drop, and a run at least as long
          // as the way from the bend to the words. None that cannot beat
          // the best found is looked at.
          const least =
            drop.length +
            gapBetween(spot, { ...drop.bend, w: 0, h: 0 }) +
            drop.beside * LEADER_ALONG_COST +
            drop.crossed * LEADER_CROSSING_COST * scale;
          if (least - 1e-6 >= bestCost) continue;
          const run = runTo(spot, drop.bend, way);
          if (!run) continue;
          const leader = {
            start: run.start,
            bend: drop.bend,
            end: drop.end,
            crossed: drop.crossed + run.crossed.size,
            along: run.along + drop.beside,
            length: drop.length + run.length,
          };
          const cost =
            leader.length +
            leader.along * LEADER_ALONG_COST +
            leader.crossed * LEADER_CROSSING_COST * scale;
          if (cost < bestCost) {
            best = leader;
            bestCost = cost;
          }
        }
      return best;
    };
    // The places a bent leader (`bentFrom`) may turn going `way` (1 down, -1
    // up) from what the words name, in the order they are tried, each with
    // its drop from what the words name: those are the same whatever words
    // it goes to, so they are found once. Past the last line in its way (or
    // what it names), the bend goes far enough off its letters that the run
    // from it does not read as underlining it. From the middle of what it
    // names or either end, or in line with a space of a line in the way.
    type Drop = {
      bend: Point;
      end: Point;
      length: number;
      crossed: number;
      beside: number;
    };
    const bendsSeen = new Map<string, Drop[]>();
    const bendsFrom = (
      named: Rect,
      way: number,
      low: number,
      high: number,
    ): Drop[] => {
      const key = `${named.x},${named.y},${named.w},${named.h},${way}`;
      const seen = bendsSeen.get(key);
      if (seen) return seen;
      const drops: Drop[] = [];
      bendsSeen.set(key, drops);
      const pastLine = (line: Rect) => {
        const room = clearOfText(line);
        return way > 0 ? room.y + room.h + 1 : room.y - 1;
      };
      // What reaches past what they name that way (a line a loop only
      // half covers among it).
      const ahead = crossable.filter((rect) =>
        way > 0
          ? rect.y + rect.h > named.y + named.h + 0.5 && rect.y > named.y
          : rect.y < named.y - 0.5 && rect.y + rect.h < named.y + named.h,
      );
      const columns = new Set<number>([low, named.x + named.w / 2, high]);
      for (const rect of ahead) {
        for (const gap of rect.gaps ?? []) columns.add(gap.x + gap.w / 2);
        columns.add(rect.x - halfPen - 2);
        columns.add(rect.x + rect.w + halfPen + 2);
      }
      // Nearest first, the way it goes.
      const outward = [...ahead].sort((a, b) =>
        way > 0 ? a.y - b.y : b.y + b.h - (a.y + a.h),
      );
      for (const x of columns) {
        if (x < low || x > high) continue;
        // What stands in the column, nearest first.
        const along = outward.filter(
          (rect) => x + halfPen >= rect.x && x - halfPen <= rect.x + rect.w,
        );
        let edge = way > 0 ? named.y + named.h : named.y;
        let last: Rect = named;
        for (let at = 0; at <= along.length; at += 1) {
          const rect = along[at];
          const near = rect ? (way > 0 ? rect.y : rect.y + rect.h) : undefined;
          // Room before the next line (or past the last): turn there.
          if (near === undefined || (near - edge) * way > 0) {
            const bend = {
              x,
              y: near === undefined ? pastLine(last) : (edge + near) / 2,
            };
            const drop = dropTo(bend);
            if (drop) drops.push(drop);
          }
          if (!rect) break;
          // On through the line only between its words.
          if (!rect.gaps || !inSpace(x, rect)) break;
          if (way > 0 ? rect.y + rect.h >= edge : rect.y <= edge) last = rect;
          edge =
            way > 0 ? Math.max(edge, rect.y + rect.h) : Math.min(edge, rect.y);
        }
      }
      return drops;
    };
    // The drop of a bent leader turning at `bend`, plumb from what the words
    // name, or undefined when it cannot be drawn there.
    const dropTo = (bend: Point): Drop | undefined => {
      if (!pointIn(bend, options.bounds)) return undefined;
      // Plumb from the bend: the words' place plays no part.
      const drop = leaderAt(target, bend, true, false);
      const length = Math.hypot(drop.end.x - bend.x, drop.end.y - bend.y);
      if (length < 1) return undefined;
      const crossed = crossings({ start: bend, end: drop.end });
      if (!Number.isFinite(crossed)) return undefined;
      return {
        bend,
        end: drop.end,
        length,
        crossed,
        beside: besideEnds(bend, drop.end),
      };
    };
    // The run of a leader from its last turn, `bend` (reached going `way`:
    // 1 down, -1 up), to the words at `spot`: where it begins by them, how
    // long it is, the lines of print it crosses (steep, between their words;
    // those in `passed` are not counted again) and how far it goes within a
    // line's height of print; undefined when there is none that strikes
    // nothing out.
    // The letters of each line of text, a pen's half width and a little
    // more round them (`keepOff`), by how far down they reach.
    const textKeptOff = rowIndex(
      keepOff.flatMap((one) =>
        one.text
          ? [{ box: one.box, item: { box: one.box, text: one.text } }]
          : [],
      ),
    );
    // Whether every run from `bend` to the edge of the words' box at `spot`
    // nearest it crosses more than `cap` lines of text (but those in
    // `passed`), or strikes one out: more than that many lines lie wholly
    // between the two, each wide enough that any such run goes through it.
    const barred = (
      spot: Rect,
      bend: Point,
      passed: ReadonlySet<PrintedRect> | undefined,
      cap: number,
    ) => {
      if (!Number.isFinite(cap)) return false;
      const edgeY =
        spot.y >= bend.y
          ? spot.y
          : spot.y + spot.h <= bend.y
            ? spot.y + spot.h
            : undefined;
      if (edgeY === undefined) return false;
      const top = Math.min(bend.y, edgeY);
      const bottom = Math.max(bend.y, edgeY);
      // Where any run there goes across, and a pixel more.
      const left = Math.min(bend.x, spot.x) - 1;
      const right = Math.max(bend.x, spot.x + spot.w) + 1;
      let count = 0;
      return textKeptOff.walk(top, bottom, 0, ({ box, text }) => {
        if (
          box.y > top &&
          box.y + box.h < bottom &&
          box.h > LEADER_STEP &&
          box.x <= left &&
          box.x + box.w >= right &&
          !passed?.has(text)
        )
          count += 1;
        return count > cap;
      });
    };
    const runTo = (
      spot: Rect,
      bend: Point,
      way: number,
      passed?: ReadonlySet<PrintedRect>,
      cap = Infinity,
    ) => {
      if (barred(spot, bend, passed, cap)) return undefined;
      // Where the run from the bend meets the words' box: its nearest
      // point, or, for words above or below with lines of print between,
      // where a steep run through a word space of the nearest of those
      // lines meets their box.
      const meets: Point[] = [
        {
          x: Math.min(Math.max(bend.x, spot.x), spot.x + spot.w),
          y: Math.min(Math.max(bend.y, spot.y), spot.y + spot.h),
        },
      ];
      const edgeY =
        spot.y >= bend.y
          ? spot.y
          : spot.y + spot.h <= bend.y
            ? spot.y + spot.h
            : undefined;
      if (edgeY !== undefined) {
        const next = textNearest(bend.y, edgeY);
        if (next)
          for (const gap of next.gaps ?? []) {
            const slope =
              (gap.x + gap.w / 2 - bend.x) / (next.y + next.h / 2 - bend.y);
            if (Math.abs(slope) > 1 / LEADER_STEEP) continue;
            const x = bend.x + slope * (edgeY - bend.y);
            if (x >= spot.x + halfPen && x <= spot.x + spot.w - halfPen)
              meets.push({ x, y: edgeY });
          }
      }
      let best:
        | {
            start: Point;
            crossed: Set<PrintedRect>;
            length: number;
            along: number;
            cost: number;
          }
        | undefined;
      for (const meet of meets) {
        const run = Math.hypot(meet.x - bend.x, meet.y - bend.y);
        // Too short to be a bend; or turning back along the line it came by.
        if (run < 2 * pen) continue;
        if ((meet.y - bend.y) * way < -0.25 * run) continue;
        const along = runAlong(bend, meet, spot, cap + (passed?.size ?? 0));
        if (along === undefined) continue;
        const start = offWords(spot, meet, bend);
        const crossed = new Set(
          [...along.crossed].filter((rect) => !passed?.has(rect)),
        );
        const length = Math.hypot(bend.x - start.x, bend.y - start.y);
        const cost = length + crossed.size * LEADER_CROSSING_COST * scale;
        if (!best || cost < best.cost)
          best = { start, crossed, length, along: along.along, cost };
      }
      return best;
    };
    // Whether a stretch of a woven leader (`weaveFrom`) from `a` to `b`
    // touches nothing: no printed letters but within a word space, no
    // picture, figure ink or other label, no other mark's ink and nothing
    // another mark names. It may pass close by the letters between two
    // lines: it runs steeply there, never along them.
    // The same stretches are looked at for many places (the ways out from
    // what the words name do not depend on where the words are): each is
    // judged once.
    const weaveSeen = new Map<string, boolean>();
    const weaveClear = (a: Point, b: Point) => {
      const key = `${a.x},${a.y},${b.x},${b.y}`;
      const seen = weaveSeen.get(key);
      if (seen !== undefined) return seen;
      const clear = weaveClearOnce(a, b);
      weaveSeen.set(key, clear);
      return clear;
    };
    const weaveClearOnce = (a: Point, b: Point) => {
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / LEADER_STEP),
      );
      for (let at = 0; at <= steps; at += 1) {
        const point = {
          x: a.x + ((b.x - a.x) * at) / steps,
          y: a.y + ((b.y - a.y) * at) / steps,
        };
        if (arriving(point)) continue;
        if (!pointIn(point, options.bounds)) return false;
        if (
          nearInk(point, otherInk) ||
          otherTargetsPen.some((rect) => pointIn(point, rect))
        )
          return false;
        for (const { rect, inkPen } of nearPrint(point))
          if (pointIn(point, inkPen) && !(rect.gaps && inSpace(point.x, rect)))
            return false;
      }
      return true;
    };
    // The rows of print a woven leader passes going `way` (1 down, -1 up)
    // from `edge`, nearest first, up to `until`: the lines (and pictures,
    // other labels) side by side taken together, with how far they reach
    // up and down (their letters, a pen's half width more) and the stretches
    // across where a pen goes through (word spaces, past a line's end, the
    // room between two pictures).
    const rowsFrom = (edge: number, way: number, until: number) => {
      const solid = (rect: PrintedRect) =>
        rect.gaps ? textInk(rect) : inflate(rect, scale);
      const ahead = crossable
        .filter((rect) => {
          const box = solid(rect);
          return way > 0
            ? box.y >= edge - 0.5 && box.y < until
            : box.y + box.h <= edge + 0.5 && box.y + box.h > until;
        })
        .sort((a, b) =>
          way > 0
            ? solid(a).y - solid(b).y
            : solid(b).y + solid(b).h - (solid(a).y + solid(a).h),
        );
      const rows: {
        top: number;
        bottom: number;
        runs: PrintedRect[];
        open: [number, number][];
      }[] = [];
      for (const rect of ahead) {
        const box = solid(rect);
        const row = rows.find(
          (one) => box.y < one.bottom && box.y + box.h > one.top,
        );
        if (row) {
          row.top = Math.min(row.top, box.y);
          row.bottom = Math.max(row.bottom, box.y + box.h);
          row.runs.push(rect);
        } else
          rows.push({
            top: box.y,
            bottom: box.y + box.h,
            runs: [rect],
            open: [],
          });
      }
      const left = options.bounds.x + halfPen;
      const right = options.bounds.x + options.bounds.w - halfPen;
      for (const row of rows) {
        row.top -= halfPen + 0.5;
        row.bottom += halfPen + 0.5;
        // What a pen cannot go through, across.
        const shut: [number, number][] = [];
        for (const rect of row.runs) {
          const box = rect.gaps ? rect : inflate(rect, scale);
          let from = box.x;
          for (const gap of [...(rect.gaps ?? [])].sort((a, b) => a.x - b.x)) {
            shut.push([from - halfPen, gap.x + halfPen]);
            from = gap.x + gap.w;
          }
          shut.push([from - halfPen, box.x + box.w + halfPen]);
        }
        shut.sort((a, b) => a[0] - b[0]);
        let at = left;
        for (const [from, to] of shut) {
          if (from > at) row.open.push([at, from]);
          at = Math.max(at, to);
        }
        if (right > at) row.open.push([at, right]);
      }
      return rows;
    };
    // A leader woven from what the words name out through the lines of
    // print in the way, as a teacher threads a line between the words: down
    // (or up) through a word space of each line, or past a short line's end,
    // stepping across steeply in the room between two lines to the next
    // space when the spaces do not stand in one column; then, in empty room
    // (between two lines, past the last, beside the block), a turn to the
    // words, or straight on into them. Never a stretch through letters,
    // flat along a line of print, or near another mark's ink. The plainest
    // such line (shortest, crossing the fewest lines, with the fewest
    // steps); undefined when there is none.
    // A woven leader's way out from what the words name is the same
    // whatever words it goes to: found row by row once, for every place.
    type WeaveState = {
      // From what they name outwards.
      points: Point[];
      length: number;
      crossed: Set<PrintedRect>;
      jogs: number;
      // How far it runs down the edge of the block (`besideEnds`).
      flank: number;
    };
    type WeaveRow = ReturnType<typeof rowsFrom>[number];
    type WeaveWays = { rows: WeaveRow[]; levels: WeaveState[][]; way: number };
    const costOf = (one: {
      length: number;
      crossed: number;
      jogs: number;
      along: number;
    }) =>
      one.length +
      one.along * LEADER_ALONG_COST +
      one.crossed * LEADER_CROSSING_COST * scale +
      one.jogs * LEADER_JOG_COST * scale;
    const weaveWays = new Map<string, WeaveWays>();
    // Whether a way out already runs down beside the lines like a bracket
    // (`bracketing`): every leader on from it would.
    const bracketWays = new WeakMap<WeaveState, boolean>();
    const bracketWay = (state: WeaveState) => {
      if (bracketsLet) return false;
      const seen = bracketWays.get(state);
      if (seen !== undefined) {
        if (seen) bracketsStruck += 1;
        return seen;
      }
      const points = state.points;
      const verdict =
        points.length > 1 &&
        bracketing({
          start: points[points.length - 1],
          end: points[0],
          via: points.slice(1, -1),
        });
      bracketWays.set(state, verdict);
      return verdict;
    };
    // `cap`: the most printed lines it may cross; `bound`: one costing this
    // much or more is of no use.
    const weaveFrom = (
      spot: Rect,
      named: Rect,
      cap = Infinity,
      bound = Infinity,
    ) => {
      const low = named.x + halfPen + 1;
      const high = named.x + named.w - halfPen - 1;
      if (low > high) return undefined;
      const below = spot.y >= named.y + named.h;
      const above = spot.y + spot.h <= named.y;
      const downFirst =
        spot.y + spot.h / 2 >= named.y + named.h / 2 ? [1, -1] : [-1, 1];
      const ways = below ? [1] : above ? [-1] : downFirst;
      const letters = mark.kind === "label" ? textInk(named) : named;
      type Woven = Leader & {
        bend: Point;
        via: Point[];
        crossed: number;
        length: number;
        along: number;
        jogs: number;
      };
      let best: Woven | undefined;
      let bestCost = bound;
      for (const way of ways) {
        const y0 = way > 0 ? letters.y + letters.h : letters.y;
        const until =
          way > 0 ? options.bounds.y + options.bounds.h : options.bounds.y;
        const wayKey = `${named.x},${named.y},${named.w},${named.h},${way}`;
        const found =
          weaveWays.get(wayKey) ??
          waysOut(named, letters, low, high, way, y0, until);
        weaveWays.set(wayKey, found);
        const { rows } = found;
        type State = WeaveState;
        // The lines a stretch straight on down (or up) the column at `x`
        // from `from` to `to` goes through (between their words), with
        // those already gone through.
        const passedOn = (
          x: number,
          from: number,
          to: number,
          had: ReadonlySet<PrintedRect>,
          // The first row that may be passed: those before it are behind.
          first: number,
        ) => {
          const all = new Set(had);
          const lo = Math.min(from, to);
          const hi = Math.max(from, to);
          for (let at = Math.max(0, first); at < rows.length; at += 1) {
            const row = rows[at];
            // Rows go outwards: past the stretch, none further is on it.
            if (way > 0 ? row.top >= hi : row.bottom <= lo) break;
            if (row.bottom > lo && row.top < hi)
              for (const rect of row.runs)
                if (rect.gaps && x >= rect.x && x <= rect.x + rect.w)
                  all.add(rect);
          }
          return all;
        };
        const consider = (state: State, room: number, at: number) => {
          const last = state.points[state.points.length - 1];
          // Turns in the room before the next row (or past the last one,
          // far enough off its letters that the run does not underline
          // them), or none: straight on into the words.
          const turns: Point[] = [last];
          // The row it last went through: the one before this level's.
          const behind = rows[at - 1];
          const lastRow =
            behind &&
            (way > 0
              ? Math.abs(behind.bottom - last.y) < 0.01
              : Math.abs(behind.top - last.y) < 0.01)
              ? behind
              : undefined;
          const past = lastRow
            ? Math.max(
                ...lastRow.runs.map((rect) =>
                  rect.gaps ? LEADER_CLEAR * rect.h : LEADER_HUG * scale,
                ),
              ) + 1
            : 0;
          const space = (room - last.y) * way;
          const more = room !== until;
          if (more && space > 2 * pen)
            turns.push({ x: last.x, y: last.y + (way * space) / 2 });
          if (space > past + 2 * pen)
            turns.push({ x: last.x, y: last.y + way * past });
          // Level with the words beside, in the room past the block.
          const level = spot.y + spot.h / 2;
          if ((level - last.y) * way > past + 2 * pen)
            turns.push({ x: last.x, y: level });
          // Straight on into words ahead of it.
          const edge = way > 0 ? spot.y : spot.y + spot.h;
          // The least a way from here could cost: none that cannot beat
          // the best found is looked at.
          const least = (more: number) =>
            costOf({
              length: state.length + more,
              crossed: state.crossed.size,
              jogs: state.jogs,
              along: 0,
            });
          if (
            least(Math.abs(edge - last.y)) < bestCost &&
            (edge - last.y) * way >= 0 &&
            last.x >= spot.x + halfPen &&
            last.x <= spot.x + spot.w - halfPen &&
            state.points.length > 2
          ) {
            const meet = { x: last.x, y: edge };
            const onward = passedOn(
              last.x,
              last.y,
              edge,
              state.crossed,
              at - 1,
            );
            const run =
              onward.size <= cap && weaveClear(last, meet)
                ? runAlong(last, meet, spot, cap)
                : undefined;
            if (run) {
              // The last stretch runs on down the column it came by.
              const via = state.points.slice(1, -1);
              const start = offWords(spot, meet, via[via.length - 1]);
              const end = state.points[0];
              const toward = Math.hypot(via[0].x - end.x, via[0].y - end.y);
              const shortBy = Math.min(LEADER_SHORT * scale, toward);
              const woven: Woven = {
                start,
                bend: via[via.length - 1],
                via: [...via].reverse(),
                end: {
                  x: end.x + ((via[0].x - end.x) * shortBy) / toward,
                  y: end.y + ((via[0].y - end.y) * shortBy) / toward,
                },
                crossed: new Set([...onward, ...run.crossed]).size,
                length: state.length + Math.abs(edge - last.y),
                along: run.along + state.flank,
                jogs: state.jogs,
              };
              const cost = costOf(woven);
              if (cost < bestCost && woven.crossed <= cap) {
                best = woven;
                bestCost = cost;
              }
            }
          }
          for (const turn of turns) {
            if (
              least(
                Math.abs(turn.y - last.y) +
                  gapBetween(spot, {
                    ...turn,
                    w: 0,
                    h: 0,
                  }),
              ) >= bestCost
            )
              continue;
            if (turn !== last && !weaveClear(last, turn)) continue;
            const passed = passedOn(
              last.x,
              last.y,
              turn.y,
              state.crossed,
              at - 1,
            );
            if (passed.size > cap) continue;
            const run = runTo(spot, turn, way, passed, cap - passed.size);
            if (!run) continue;
            const via = [...state.points.slice(1)];
            if (turn !== last) via.push(turn);
            if (!via.length) continue;
            const length =
              state.length + Math.abs(turn.y - last.y) + run.length;
            const end = state.points[0];
            const first = via[0];
            const toward = Math.hypot(first.x - end.x, first.y - end.y);
            const shortBy = Math.min(LEADER_SHORT * scale, toward);
            const shortEnd =
              toward > 0
                ? {
                    x: end.x + ((first.x - end.x) * shortBy) / toward,
                    y: end.y + ((first.y - end.y) * shortBy) / toward,
                  }
                : end;
            const woven: Woven = {
              start: run.start,
              bend: via[via.length - 1],
              // From the words' end inwards.
              via: [...via].reverse(),
              end: shortEnd,
              crossed: passed.size + run.crossed.size,
              length,
              along: run.along + state.flank + besideEnds(last, turn),
              jogs: state.jogs,
            };
            const cost = costOf(woven);
            if (cost < bestCost && woven.crossed <= cap) {
              best = woven;
              bestCost = cost;
            }
          }
        };
        for (let at = 0; at <= rows.length; at += 1) {
          const states = levelOf(found, at).filter(
            (state) => state.crossed.size <= cap && !bracketWay(state),
          );
          if (!states.length) break;
          const row = rows[at];
          const room = row ? (way > 0 ? row.top : row.bottom) : until;
          for (const state of states) consider(state, room, at);
          if (!row) break;
          // Past the words: no use going further.
          if (way > 0 ? row.top >= spot.y + spot.h : row.bottom <= spot.y)
            break;
        }
      }
      return best;
    };
    // The ways out from what the words name going `way` (1 down, -1 up),
    // through the rows of print in the way: those at the first row, found
    // further as they are asked for (`levelOf`).
    const waysOut = (
      named: Rect,
      letters: Rect,
      low: number,
      high: number,
      way: number,
      y0: number,
      until: number,
    ): WeaveWays => {
      const rows = rowsFrom(y0, way, until);
      type State = WeaveState;
      const firstOpen = rows[0]?.open ?? [];
      const starts = new Set<number>([low, (low + high) / 2, high]);
      for (const [a, b] of firstOpen) {
        const from = Math.max(a, low);
        const to = Math.min(b, high);
        if (from <= to) starts.add((from + to) / 2);
      }
      const states: State[] = [...starts].map((x) => ({
        points: [{ x, y: y0 }],
        length: 0,
        crossed: new Set<PrintedRect>(),
        jogs: 0,
        flank: 0,
      }));
      // Words alone: also out of the side of what they name, level with
      // its letters, into the word space (or the empty room before the
      // line's start, after its end) beside it, and on from there: a hook
      // a hand draws to the word, where no space stands above or below it.
      if (mark.kind === "label") {
        const middle = letters.y + letters.h / 2;
        const shut: [number, number][] = [];
        for (const rect of crossable) {
          const box = rect.gaps ? textInk(rect) : inflate(rect, scale);
          if (box.y > middle || box.y + box.h < middle) continue;
          let from = box.x;
          for (const gap of [...(rect.gaps ?? [])].sort((a, b) => a.x - b.x)) {
            shut.push([from - halfPen, gap.x + halfPen]);
            from = gap.x + gap.w;
          }
          shut.push([from - halfPen, box.x + box.w + halfPen]);
        }
        shut.sort((a, b) => a[0] - b[0]);
        const open: [number, number][] = [];
        let reached = options.bounds.x + halfPen;
        for (const [from, to] of shut) {
          if (from > reached) open.push([reached, from]);
          reached = Math.max(reached, to);
        }
        const right = options.bounds.x + options.bounds.w - halfPen;
        if (right > reached) open.push([reached, right]);
        const near = halfPen + 2 * scale;
        for (const [a, b] of open) {
          const before = b <= named.x + 0.5 && b >= named.x - near;
          const after =
            a >= named.x + named.w - 0.5 && a <= named.x + named.w + near;
          if (!before && !after) continue;
          const width = b - a;
          // A word space's middle; out into wider room far enough for the
          // hook to be seen.
          const hook = Math.min(width / 2, LEADER_HOOK * scale);
          const x =
            width < 4 * pen ? (a + b) / 2 : before ? b - hook : a + hook;
          const side = { x: before ? named.x : named.x + named.w, y: middle };
          const turn = { x, y: middle };
          const out = { x, y: y0 };
          if (!weaveClear(side, turn) || !weaveClear(turn, out)) continue;
          states.push({
            points: [side, turn, out],
            length: Math.abs(x - side.x) + Math.abs(y0 - middle),
            crossed: new Set<PrintedRect>(),
            jogs: 0,
            flank: besideEnds(side, turn) + besideEnds(turn, out),
          });
        }
      }
      return { rows, levels: [states], way };
    };
    // The ways out at the `at`-th row (`waysOut`), found from those at the
    // row before when first asked for.
    const levelOf = (found: WeaveWays, at: number): WeaveState[] => {
      const had = found.levels[at];
      if (had) return had;
      const states = levelOf(found, at - 1);
      const row = found.rows[at - 1];
      const level = row && states.length ? onPast(states, row, found.way) : [];
      found.levels[at] = level;
      return level;
    };
    // The plainest ways on from `states` through `row` (going `way`).
    const onPast = (
      states: WeaveState[],
      row: WeaveRow,
      way: number,
    ): WeaveState[] => {
      type State = WeaveState;
      const next: State[] = [];
      for (const state of states) {
        const last = state.points[state.points.length - 1];
        const near = way > 0 ? row.top : row.bottom;
        const far = way > 0 ? row.bottom : row.top;
        const rise = (near - last.y) * way;
        if (rise < 0) continue;
        for (const [a, b] of row.open) {
          // Through the middle of a narrow space; as near straight on as
          // a wide one (past a line's end) lets it.
          const inset = Math.min((b - a) / 2, pen);
          const x = Math.min(Math.max(last.x, a + inset), b - inset);
          if (Math.abs(x - last.x) * LEADER_STEEP > rise + 0.01) continue;
          const enter = { x, y: near };
          const leave = { x, y: far };
          if (!weaveClear(last, enter) || !weaveClear(enter, leave)) continue;
          const jog = Math.abs(x - last.x) > 0.5;
          const points = jog
            ? [...state.points, enter, leave]
            : [...state.points.slice(0, -1), leave];
          // A straight line from the first point needs no corner there.
          if (!jog && state.points.length === 1)
            points.splice(0, points.length, state.points[0], leave);
          const crossed = new Set(state.crossed);
          for (const rect of row.runs)
            if (rect.gaps && x >= rect.x && x <= rect.x + rect.w)
              crossed.add(rect);
          next.push({
            points,
            length:
              state.length +
              Math.hypot(x - last.x, near - last.y) +
              Math.abs(far - near),
            crossed,
            jogs: state.jogs + (jog && state.points.length > 1 ? 1 : 0),
            flank:
              state.flank +
              (jog
                ? besideEnds(last, enter) + besideEnds(enter, leave)
                : besideEnds(last, leave)),
          });
        }
      }
      // The few plainest ways on, one for each place across.
      const byPlace = new Map<number, State>();
      for (const state of next) {
        const key = Math.round(state.points[state.points.length - 1].x);
        const had = byPlace.get(key);
        const cost = (one: State) =>
          costOf({ ...one, crossed: one.crossed.size, along: 0 });
        if (!had || cost(state) < cost(had)) byPlace.set(key, state);
      }
      return [...byPlace.values()]
        .sort(
          (a, b) =>
            costOf({ ...a, crossed: a.crossed.size, along: 0 }) -
            costOf({ ...b, crossed: b.crossed.size, along: 0 }),
        )
        .slice(0, WEAVE_BEAM);
    };
    // How many things without word spaces (pictures, figure ink, other
    // labels) a leader runs over, but where it arrives.
    const picturesCrossed = (leader: Leader) => {
      const path = leaderPoints(leader);
      const legs = path
        .slice(1)
        .map((point, at): [Point, Point] => [path[at], point]);
      const solid = crossable.filter((rect) => !rect.gaps);
      const hit = new Set<Rect>();
      for (const [a, b] of legs) {
        const steps = Math.max(
          1,
          Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / LEADER_STEP),
        );
        for (let at = 0; at <= steps; at += 1) {
          const point = {
            x: a.x + ((b.x - a.x) * at) / steps,
            y: a.y + ((b.y - a.y) * at) / steps,
          };
          if (arriving(point)) continue;
          for (const rect of solid) if (pointIn(point, rect)) hit.add(rect);
        }
      }
      return hit.size;
    };
    // A leader found through the empty room of the stage (`routedFrom`),
    // as a teacher draws a line out to a note in the margin round whatever
    // is in the way: looked at only once no place near or far is reached by
    // the plainer kinds without crossing more than a few lines of print.
    let routing = false;
    type Routed = Leader & {
      crossed: number;
      length: number;
      along?: number;
      jogs?: number;
      lineEnd?: boolean;
    };
    const hug = LEADER_HUG * scale;
    const labelSet = new Set<Rect>(labels);
    // Where the leader arrives at what the words name, looked at more
    // loosely: the room by the end of its line it may pass to reach it.
    const routeArrivals = measured.targets
      .flatMap(inkLinesOf)
      .map(({ ink }) =>
        inflate(ink, LEADER_SHORT * scale + halfPen + hug + ROUTE_CELL * scale),
      );
    // The lines of print the words name: crossing them is no crossing.
    const ownRuns = new Set(
      (options.content ?? []).filter(
        (rect) =>
          rect.gaps &&
          fragments.some((line) => {
            const shared =
              Math.min(rect.y + rect.h, line.y + line.h) -
              Math.max(rect.y, line.y);
            return (
              shared >= Math.min(rect.h, line.h) / 2 &&
              rect.x <= line.x + line.w &&
              rect.x + rect.w >= line.x
            );
          }),
      ),
    );
    // What is printed, by the square of the stage it is near.
    const BUCKET = 48 * scale;
    type Bucketed = {
      rect: PrintedRect;
      zone: Rect;
      ink: Rect;
      // Within a line's height of its letters.
      by: Rect;
      // Where a level run would underline it.
      clear: Rect;
      // What may not be gone through, for what holds no words.
      solid: Rect;
    };
    let buckets: Map<number, Bucketed[]> | undefined;
    let bucketedAll: Bucketed[] | undefined;
    const bucketOf = (bx: number, by: number) =>
      (by + 32768) * 65536 + (bx + 32768);
    // Each printed thing with the room round it, in the order printed.
    const bucketedList = () => {
      if (bucketedAll) return bucketedAll;
      bucketedAll = crossable.map((rect): Bucketed => {
        const zone = rect.gaps
          ? inflate(
              growTall(
                textInk(rect),
                Math.max(rect.h, LEADER_CLEAR * rect.h + halfPen),
              ),
              Math.max(halfPen + hug, rect.h),
            )
          : inflate(rect, halfPen + Math.max(hug, scale));
        const ink = textInk(rect);
        return {
          rect,
          zone,
          ink,
          by: inflate(ink, rect.h),
          clear: clearOfText(rect),
          solid: inflate(rect, halfPen + (labelSet.has(rect) ? hug : scale)),
        };
      });
      return bucketedAll;
    };
    const bucketed = () => {
      if (buckets) return buckets;
      buckets = new Map();
      for (const entry of bucketedList()) {
        const zone = entry.zone;
        for (
          let by = Math.floor(zone.y / BUCKET);
          by <= Math.floor((zone.y + zone.h) / BUCKET);
          by += 1
        )
          for (
            let bx = Math.floor(zone.x / BUCKET);
            bx <= Math.floor((zone.x + zone.w) / BUCKET);
            bx += 1
          ) {
            const key = bucketOf(bx, by);
            const list = buckets.get(key);
            if (list) list.push(entry);
            else buckets.set(key, [entry]);
          }
      }
      return buckets;
    };
    // What a point is to a routed leader: `kind` 0 in empty room; 1 by a
    // line of print, above or below its letters, where a run level with it
    // would underline it (it passes there only steeply); 2 in a word space
    // of a line (`run`), crossing it; 3 where it may not go (letters, the
    // ends of a line close by, a picture, another label or mark). `along`:
    // within a line's height of print; `off`: how far off the middle of the
    // word space it is in, 0 to 1.
    const routePoint = (point: Point) => {
      let kind = 0;
      let run: PrintedRect | undefined;
      let along = false;
      let off = 0;
      if (!pointIn(point, options.bounds)) return { kind: 3, along, off };
      if (
        nearInk(point, otherInk) ||
        otherTargetsPen.some((rect) => pointIn(point, rect))
      )
        return { kind: 3, along, off };
      const near = bucketed().get(
        bucketOf(Math.floor(point.x / BUCKET), Math.floor(point.y / BUCKET)),
      );
      const byNamed = routeArrivals.some((rect) => pointIn(point, rect));
      for (const { rect, zone, ink, by, clear, solid } of near ?? []) {
        if (!pointIn(point, zone)) continue;
        if (!rect.gaps) {
          if (pointIn(point, solid)) return { kind: 3, along, off };
          continue;
        }
        if (pointIn(point, by)) along = true;
        if (point.y >= ink.y - halfPen && point.y <= ink.y + ink.h + halfPen) {
          const left = ink.x - halfPen - hug;
          const right = ink.x + ink.w + halfPen + hug;
          if (point.x < left || point.x > right) continue;
          const gap = (rect.gaps ?? []).find(
            (one) =>
              point.x - halfPen >= one.x && point.x + halfPen <= one.x + one.w,
          );
          if (gap) {
            kind = Math.max(kind, 2);
            run = rect;
            off = Math.min(
              1,
              Math.abs(point.x - (gap.x + gap.w / 2)) /
                Math.max(gap.w / 2 - halfPen, 0.5),
            );
            continue;
          }
          // By the end of the line, close: only where it arrives (at what
          // the words name, or at the end of its line).
          const letters =
            point.x >= ink.x - halfPen && point.x <= ink.x + ink.w + halfPen;
          if (letters || !(byNamed || ownRuns.has(rect)))
            return { kind: 3, along, off };
        } else if (pointIn(point, clear)) kind = Math.max(kind, 1);
      }
      return { kind, run, along, off };
    };
    // Whether a straight stretch of a routed leader from `a` to `b` may be
    // drawn, with the lines it crosses (between their words) and how far it
    // goes within a line's height of print: never through letters, a
    // picture, another label or mark, nor level along a line of print.
    const routeLeg = (a: Point, b: Point) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.ceil(length / LEADER_STEP));
      const flat = Math.abs(dy) < Math.abs(dx) * LEADER_STEEP;
      const crossed = new Set<PrintedRect>();
      let along = 0;
      for (let at = 0; at <= steps; at += 1) {
        const point = {
          x: a.x + (dx * at) / steps,
          y: a.y + (dy * at) / steps,
        };
        if (arriving(point)) continue;
        const here = routePoint(point);
        if (here.kind === 3) return undefined;
        if (flat && here.kind === 1) return undefined;
        if (here.run && !ownRuns.has(here.run)) crossed.add(here.run);
        if (at && here.along) along += length / steps;
      }
      return { crossed, along };
    };
    type RouteField = {
      x0: number;
      y0: number;
      cell: number;
      cols: number;
      rows: number;
      cost: Float64Array;
      parent: Int32Array;
      // 0: from what the words name; k: from the end of the k-th line end.
      origin: Int16Array;
      ends: Point[];
    };
    // `routePoint` for the centre of every square of a grid at once (`kinds`,
    // `along`, `offs` as it gives them; what a square where the leader may
    // not go holds besides its kind is never read): each printed thing is
    // laid on the squares its room covers, in the order `routePoint` looks
    // at them, rather than each square looking for what is near it.
    const routeKinds = (
      area: Rect,
      cell: number,
      cols: number,
      rows: number,
      kinds: Uint8Array,
      along: Uint8Array,
      offs: Float32Array,
    ) => {
      const xs = new Float64Array(cols);
      const ys = new Float64Array(rows);
      for (let cx = 0; cx < cols; cx += 1) xs[cx] = area.x + (cx + 0.5) * cell;
      for (let cy = 0; cy < rows; cy += 1) ys[cy] = area.y + (cy + 0.5) * cell;
      const point = { x: 0, y: 0 };
      // The squares whose centres may lie in a rectangle from `from` to `to`
      // across (or down), as a range of columns (or rows): a square more
      // each way, each looked at on its own.
      const span = (from: number, to: number, count: number) => {
        const lo = Math.max(0, Math.floor(from / cell - 0.5) - 1);
        const hi = Math.min(count - 1, Math.ceil(to / cell - 0.5) + 1);
        return [lo, hi];
      };
      // Off the stage, on another mark's ink or on what another mark names.
      const { bounds } = options;
      for (let cy = 0; cy < rows; cy += 1)
        for (let cx = 0; cx < cols; cx += 1) {
          const x = xs[cx];
          const y = ys[cy];
          if (
            x < bounds.x ||
            x > bounds.x + bounds.w ||
            y < bounds.y ||
            y > bounds.y + bounds.h
          )
            kinds[cy * cols + cx] = 3;
        }
      const blocking: Rect[] = [
        ...otherTargetsPen,
        ...otherInk.map((ink) => ink.box),
      ];
      for (const box of blocking) {
        const [cx0, cx1] = span(box.x - area.x, box.x + box.w - area.x, cols);
        const [cy0, cy1] = span(box.y - area.y, box.y + box.h - area.y, rows);
        for (let cy = cy0; cy <= cy1; cy += 1)
          for (let cx = cx0; cx <= cx1; cx += 1) {
            point.x = xs[cx];
            point.y = ys[cy];
            if (
              nearInk(point, otherInk) ||
              otherTargetsPen.some((rect) => pointIn(point, rect))
            )
              kinds[cy * cols + cx] = 3;
          }
      }
      for (const { rect, zone, ink, by, clear, solid } of bucketedList()) {
        const [cx0, cx1] = span(
          zone.x - area.x,
          zone.x + zone.w - area.x,
          cols,
        );
        const [cy0, cy1] = span(
          zone.y - area.y,
          zone.y + zone.h - area.y,
          rows,
        );
        const gaps = rect.gaps;
        for (let cy = cy0; cy <= cy1; cy += 1) {
          const y = ys[cy];
          if (y < zone.y || y > zone.y + zone.h) continue;
          for (let cx = cx0; cx <= cx1; cx += 1) {
            const at = cy * cols + cx;
            if (kinds[at] === 3) continue;
            const x = xs[cx];
            if (x < zone.x || x > zone.x + zone.w) continue;
            point.x = x;
            point.y = y;
            if (!gaps) {
              if (pointIn(point, solid)) kinds[at] = 3;
              continue;
            }
            if (pointIn(point, by)) along[at] = 1;
            if (y >= ink.y - halfPen && y <= ink.y + ink.h + halfPen) {
              const left = ink.x - halfPen - hug;
              const right = ink.x + ink.w + halfPen + hug;
              if (x < left || x > right) continue;
              const gap = gaps.find(
                (one) => x - halfPen >= one.x && x + halfPen <= one.x + one.w,
              );
              if (gap) {
                if (kinds[at] < 2) kinds[at] = 2;
                offs[at] = Math.min(
                  1,
                  Math.abs(x - (gap.x + gap.w / 2)) /
                    Math.max(gap.w / 2 - halfPen, 0.5),
                );
                continue;
              }
              const letters =
                x >= ink.x - halfPen && x <= ink.x + ink.w + halfPen;
              if (
                letters ||
                !(
                  ownRuns.has(rect) ||
                  routeArrivals.some((one) => pointIn(point, one))
                )
              )
                kinds[at] = 3;
            } else if (pointIn(point, clear) && kinds[at] < 1) kinds[at] = 1;
          }
        }
      }
    };
    let field: RouteField | undefined;
    // Whether laying the way out was given up, out of time.
    let fieldGivenUp = false;
    // The cheapest way from what the words name to every square of the
    // stage near it, through empty room: steeply between the lines and
    // through their word spaces, never level along a line of print. Found
    // once, when first needed; undefined when time ran out laying it out
    // (on a large stage, before the code is warm, that takes a while), and
    // then no way round everything is found for these words.
    const routeField = (): RouteField | undefined => {
      if (field || fieldGivenUp) return field;
      const reach = ROUTE_REACH * scale;
      const area = intersect(options.bounds, {
        x: options.bounds.x,
        y: target.y - reach,
        w: options.bounds.w,
        h: target.h + 2 * reach,
      }) ?? { ...options.bounds, h: 0 };
      let cell = ROUTE_CELL * scale;
      const count = (area.w / cell) * (area.h / cell);
      if (count > ROUTE_CELLS_MAX) cell *= Math.sqrt(count / ROUTE_CELLS_MAX);
      const cols = Math.max(1, Math.ceil(area.w / cell));
      const rows = Math.max(1, Math.ceil(area.h / cell));
      const total = cols * rows;
      const kinds = new Uint8Array(total);
      const along = new Uint8Array(total);
      const offs = new Float32Array(total);
      routeKinds(area, cell, cols, rows, kinds, along, offs);
      const cost = new Float64Array(total).fill(Infinity);
      const parent = new Int32Array(total).fill(-1);
      const origin = new Int16Array(total).fill(-1);
      // A heap of squares by cost (stale entries skipped).
      let heapAt = new Int32Array(1024);
      let heapCost = new Float64Array(1024);
      let size = 0;
      const push = (at: number, value: number) => {
        if (size === heapAt.length) {
          const a = new Int32Array(size * 2);
          a.set(heapAt);
          heapAt = a;
          const c = new Float64Array(size * 2);
          c.set(heapCost);
          heapCost = c;
        }
        let i = size;
        size += 1;
        while (i > 0) {
          const up = (i - 1) >> 1;
          if (heapCost[up] <= value) break;
          heapAt[i] = heapAt[up];
          heapCost[i] = heapCost[up];
          i = up;
        }
        heapAt[i] = at;
        heapCost[i] = value;
      };
      const pop = () => {
        const top = heapAt[0];
        size -= 1;
        const lastAt = heapAt[size];
        const lastCost = heapCost[size];
        let i = 0;
        for (;;) {
          let child = 2 * i + 1;
          if (child >= size) break;
          if (child + 1 < size && heapCost[child + 1] < heapCost[child])
            child += 1;
          if (heapCost[child] >= lastCost) break;
          heapAt[i] = heapAt[child];
          heapCost[i] = heapCost[child];
          i = child;
        }
        heapAt[i] = lastAt;
        heapCost[i] = lastCost;
        return top;
      };
      const seed = (
        point: Point,
        ring: number,
        value: number,
        from: number,
      ) => {
        const cx0 = Math.floor((point.x - ring - area.x) / cell);
        const cx1 = Math.floor((point.x + ring - area.x) / cell);
        const cy0 = Math.floor((point.y - ring - area.y) / cell);
        const cy1 = Math.floor((point.y + ring - area.y) / cell);
        for (let cy = Math.max(0, cy0); cy <= Math.min(rows - 1, cy1); cy += 1)
          for (
            let cx = Math.max(0, cx0);
            cx <= Math.min(cols - 1, cx1);
            cx += 1
          ) {
            const at = cy * cols + cx;
            if (kinds[at] === 3 || cost[at] <= value) continue;
            cost[at] = value;
            origin[at] = from;
            push(at, value);
          }
      };
      // From round the letters of what the words name.
      for (const { ink } of measured.targets.flatMap(inkLinesOf)) {
        const ring = LEADER_SHORT * scale + halfPen + hug + cell;
        const cx0 = Math.floor((ink.x - ring - area.x) / cell);
        const cx1 = Math.floor((ink.x + ink.w + ring - area.x) / cell);
        const cy0 = Math.floor((ink.y - ring - area.y) / cell);
        const cy1 = Math.floor((ink.y + ink.h + ring - area.y) / cell);
        for (let cy = Math.max(0, cy0); cy <= Math.min(rows - 1, cy1); cy += 1)
          for (
            let cx = Math.max(0, cx0);
            cx <= Math.min(cols - 1, cx1);
            cx += 1
          ) {
            const at = cy * cols + cx;
            if (kinds[at] === 3 || cost[at] === 0) continue;
            cost[at] = 0;
            origin[at] = 0;
            push(at, 0);
          }
      }
      // From just past the end of each of its lines (or before its start),
      // as a note on a line of code is joined to the line's end.
      const ends: Point[] = [];
      for (const line of measured.targets.flatMap(linesOf))
        for (const run of ownRuns) {
          if (
            Math.abs(run.y + run.h / 2 - (line.y + line.h / 2)) >=
            Math.min(run.h, line.h) / 2
          )
            continue;
          const ink = textInk(run);
          const y = ink.y + ink.h / 2;
          for (const x of [
            run.x + run.w + halfPen + hug,
            run.x - halfPen - hug,
          ]) {
            ends.push({ x, y });
            seed({ x, y }, cell, LEADER_LINE_END_COST * scale, ends.length);
          }
        }
      // The eight squares round one, in the order they are tried.
      const stepX = [1, -1, 0, 0, 1, 1, -1, -1];
      const stepY = [0, 0, 1, -1, 1, -1, 1, -1];
      const crossCost = LEADER_CROSSING_COST * scale;
      const diagonal = Math.SQRT2 * cell;
      let popped = 0;
      while (size) {
        popped += 1;
        if (popped % 1024 === 0 && late()) {
          fieldGivenUp = true;
          return undefined;
        }
        const stale = heapCost[0] > cost[heapAt[0]];
        const at = pop();
        // A square already gone on from at a lower cost: nothing it reaches
        // is any cheaper now.
        if (stale) continue;
        const here = cost[at];
        const cx = at % cols;
        const cy = Math.floor(at / cols);
        const a = kinds[at];
        for (let k = 0; k < 8; k += 1) {
          const sx = stepX[k];
          const sy = stepY[k];
          const nx = cx + sx;
          const ny = cy + sy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const to = ny * cols + nx;
          const b = kinds[to];
          if (b === 3) continue;
          // Level only in empty room, or across one word space.
          if (!sy && !((a === 0 && b === 0) || (a === 2 && b === 2))) continue;
          // Never zigzagging along the room between two lines.
          if (sx && sy && a === 1 && b === 1) continue;
          const run = sx && sy ? diagonal : cell;
          const value =
            here +
            run * (1 + (along[to] ? LEADER_ALONG_COST : 0)) +
            (b === 2 && a !== 2 ? crossCost : 0) +
            (b === 2 ? offs[to] * ROUTE_OFF_MIDDLE_COST * cell : 0);
          if (value >= cost[to]) continue;
          cost[to] = value;
          parent[to] = at;
          origin[to] = origin[at];
          push(to, value);
        }
      }
      field = {
        x0: area.x,
        y0: area.y,
        cell,
        cols,
        rows,
        cost,
        parent,
        origin,
        ends,
      };
      return field;
    };
    const routedSeen = new Map<string, Routed | undefined>();
    // The leader to words at `spot` found through the stage's empty room
    // (`routeField`), its corners cut where a straight stretch can be drawn:
    // from the words, round what is in the way, between the lines only
    // steeply (through their word spaces, or past their ends) and never
    // level along one, to what they name or the end of its line. Undefined
    // when there is no such way.
    const routedFrom = (spot: Rect): Routed | undefined => {
      const key = `${spot.x},${spot.y}`;
      if (routedSeen.has(key)) return routedSeen.get(key);
      const found = routeTo(spot);
      routedSeen.set(key, found);
      return found;
    };
    const routeTo = (spot: Rect): Routed | undefined => {
      const laid = routeField();
      if (!laid) return undefined;
      const { x0, y0, cell, cols, rows, cost, parent, origin, ends } = laid;
      // The square just outside the words' box the cheapest way reaches.
      const ring = inflate(spot, halfPen + cell);
      let best = -1;
      for (
        let cy = Math.max(0, Math.floor((ring.y - y0) / cell));
        cy <= Math.min(rows - 1, Math.floor((ring.y + ring.h - y0) / cell));
        cy += 1
      )
        for (
          let cx = Math.max(0, Math.floor((ring.x - x0) / cell));
          cx <= Math.min(cols - 1, Math.floor((ring.x + ring.w - x0) / cell));
          cx += 1
        ) {
          const at = cy * cols + cx;
          const point = {
            x: x0 + (cx + 0.5) * cell,
            y: y0 + (cy + 0.5) * cell,
          };
          if (pointIn(point, spot)) continue;
          if (cost[at] < (best < 0 ? Infinity : cost[best])) best = at;
        }
      if (best < 0 || !Number.isFinite(cost[best])) return undefined;
      const centre = (at: number): Point => ({
        x: x0 + ((at % cols) + 0.5) * cell,
        y: y0 + (Math.floor(at / cols) + 0.5) * cell,
      });
      const way: Point[] = [];
      for (let at = best; at >= 0; at = parent[at]) way.push(centre(at));
      const from = way[0];
      const edge = {
        x: Math.min(Math.max(from.x, spot.x), spot.x + spot.w),
        y: Math.min(Math.max(from.y, spot.y), spot.y + spot.h),
      };
      const last = way[way.length - 1];
      const source = origin[best];
      let end: Point;
      if (source > 0) {
        end = ends[source - 1];
        // To a line's end only from words level with that line: from words
        // beside another line it is a tick that names that line.
        const middle = spot.y + spot.h / 2;
        if (
          !ownLines.some(
            (line) =>
              end.y >= line.y &&
              end.y <= line.y + line.h &&
              middle >= line.y &&
              middle <= line.y + line.h,
          )
        )
          return undefined;
      } else {
        // Just short of the nearest letters of what they name.
        let nearest: Point | undefined;
        let d = Infinity;
        for (const { ink } of measured.targets.flatMap(inkLinesOf)) {
          const q = {
            x: Math.min(Math.max(last.x, ink.x), ink.x + ink.w),
            y: Math.min(Math.max(last.y, ink.y), ink.y + ink.h),
          };
          const here = Math.hypot(q.x - last.x, q.y - last.y);
          if (here < d) {
            d = here;
            nearest = q;
          }
        }
        if (!nearest) return undefined;
        const short = d > 0 ? Math.min(LEADER_SHORT * scale, d) / d : 0;
        end = {
          x: nearest.x + (last.x - nearest.x) * short,
          y: nearest.y + (last.y - nearest.y) * short,
        };
      }
      const points = [edge, ...way, end];
      // Straight on as far as it can be drawn, then a corner.
      const kept: Point[] = [points[0]];
      const crossed = new Set<PrintedRect>();
      let along = 0;
      let length = 0;
      for (let at = 0; at < points.length - 1;) {
        let to = at + 1;
        let leg = routeLeg(points[at], points[to]);
        if (!leg) return undefined;
        // Out as far as it can be drawn straight: by strides that double,
        // then halve back to the last point it reaches.
        let stride = 1;
        while (to + stride < points.length) {
          const further = routeLeg(points[at], points[to + stride]);
          if (!further) break;
          to += stride;
          leg = further;
          stride *= 2;
        }
        for (stride = Math.floor(stride / 2); stride >= 1; stride >>= 1) {
          if (to + stride >= points.length) continue;
          const further = routeLeg(points[at], points[to + stride]);
          if (!further) continue;
          to += stride;
          leg = further;
        }
        for (const run of leg.crossed) crossed.add(run);
        along += leg.along;
        length += Math.hypot(
          points[to].x - points[at].x,
          points[to].y - points[at].y,
        );
        kept.push(points[to]);
        at = to;
      }
      // One too short to be seen does not join the words to anything.
      if (length < LEADER_MIN * scale) return undefined;
      const corners = kept.slice(1, -1);
      const start = offWords(spot, kept[0], kept[1]);
      return {
        start,
        end,
        ...(corners.length ? { bend: corners[0] } : {}),
        ...(corners.length > 1 ? { via: corners } : {}),
        crossed: crossed.size,
        length,
        along,
        jogs: Math.max(0, corners.length - 1),
        ...(source > 0 ? { lineEnd: true } : {}),
      };
    };
    // What a leader costs a place, over the words' distance: its length, the
    // lines it crosses, its turns and its way round, and a line's end.
    const leaderCost = (leader: Routed) =>
      leader.length +
      leader.crossed * LEADER_CROSSING_COST * scale +
      (leader.bend
        ? LEADER_BEND_COST * scale +
          (leader.along ?? 0) * LEADER_ALONG_COST +
          (leader.jogs ?? 0) * LEADER_JOG_COST * scale
        : 0) +
      (leader.lineEnd ? LEADER_LINE_END_COST * scale : 0);
    // The leader from words in this place to what they name (see
    // `plainLeaderFrom`); while `routing`, one found through the stage's
    // empty room where none of the plainer kinds can be drawn, or it is
    // plainer than theirs.
    const leaderFrom = (
      spot: Rect,
      bound = Infinity,
      cap = Infinity,
    ): Routed | undefined => {
      const found = plainLeaderFrom(spot, bound, cap);
      // A leader reading as a bracket strikes the place out.
      const plain =
        found && Number.isFinite(found.crossed) && bracketing(found)
          ? { ...found, crossed: Infinity }
          : found;
      // Out of time, no way is found round everything, unless the way
      // through the stage's empty room is already laid out (`routeField`
      // takes a while).
      if (!routing || mark.kind !== "label" || !plain || (late() && !field))
        return plain;
      if (plain.crossed === 0 && !plain.bend && !plain.lineEnd) return plain;
      const routed = notBracket(routedFrom(spot));
      if (!routed) return plain;
      return !Number.isFinite(plain.crossed) ||
        leaderCost(routed) < leaderCost(plain)
        ? routed
        : plain;
    };
    // Whether words at `spot` stand level with a line of print other than
    // one they name, beside it (in the margin, past its end) rather than
    // over or under the words they name: there they read as a note on that
    // line.
    const besideOtherLine = (spot: Rect) => {
      if (mark.kind !== "label") return false;
      const middle = spot.y + spot.h / 2;
      if (
        ownLines.some((line) => middle >= line.y && middle <= line.y + line.h)
      )
        return false;
      const over = ownLines.some((line) => {
        const shared =
          Math.min(spot.x + spot.w, line.x + line.w) - Math.max(spot.x, line.x);
        return shared >= Math.min(spot.w, line.w) / 2;
      });
      if (over) return false;
      return otherLines.some(
        (rect) =>
          middle >= rect.y &&
          middle <= rect.y + rect.h &&
          gapBetween(spot, rect) <= LABEL_REACH * scale,
      );
    };
    // The leader words beside another line need: ending on the letters of
    // what they name (not at a line's end) and at least a line long, so it
    // plainly leaves that line for theirs.
    const reachesOwnLine = (leader: Routed | undefined) =>
      !!leader &&
      !leader.lineEnd &&
      leader.length >= Math.min(...ownLines.map((line) => line.h));
    // Empty space is looked for first close by (the reach, corner to
    // corner), then anywhere on the stage, and the nearest free place is
    // taken, weighed: on the side asked for when there is one; words needing
    // no leader before words needing one; a straight leader before a bent
    // one; a leader crossing no printed line before one crossing a line
    // (between its words); and never a leader through printed words.
    // `crossing`: the most printed lines a leader may cross (between their
    // words) to reach this far; `pictures`: the most of those that may be
    // things without word spaces (pictures, figure ink, other labels),
    // which a leader crosses straight over. Words level with a line other
    // than the one they name pay `NEIGHBOUR_LEVEL_COST`, and need a leader
    // that reaches their own line (`reachesOwnLine`).
    // What a place's being off its target's centre costs it.
    const centring = (spot: Rect) =>
      LABEL_CENTRING *
      Math.hypot(
        spot.x + spot.w / 2 - (beside.x + beside.w / 2),
        spot.y + spot.h / 2 - (beside.y + beside.h / 2),
      );
    // Whether words at `spot` are surely joined by a leader: further off
    // than a gap from what they name (and not a mark's words further along
    // its own line, close by), so far that the leader is drawn.
    const needsLeader = (spot: Rect) => {
      const gap = gapTo(spot);
      if (gap <= LEADER_FAR * scale) return false;
      if (mark.kind !== "label")
        return !(onTargetLine(spot) && gap <= LABEL_REACH * scale);
      return ends.every(({ line }) => gapBetween(spot, line) >= LEADER_MIN);
    };
    // The free places within `reach`, ranked: found once for each reach,
    // for every look at it (the looks further off differ only in the
    // leaders they let).
    type Ranked = {
      spot: Rect;
      order: number;
      offLine: boolean;
      level: boolean;
      least: number;
      likely: number;
    };
    const placesSeen = new Map<number, Ranked[]>();
    const placesWithin = (reach: number): Ranked[] => {
      let places = placesSeen.get(reach);
      if (!places) placesSeen.set(reach, (places = placesFound(reach)));
      return places;
    };
    const placesFound = (reach: number): Ranked[] => {
      const near = Number.isFinite(reach)
        ? intersect(options.bounds, {
            x: beside.x - reach - size.w,
            y: beside.y - reach - size.h,
            w: beside.w + 2 * (reach + size.w),
            h: beside.h + 2 * (reach + size.h),
          })
        : options.bounds;
      if (!printed.length || !near) return [];
      // Printed runs are already grown by the room kept off them, so the
      // words may sit in line with a short line's empty end; other labels
      // are kept a gap away.
      const avoiding = [...labelRoom, ...marked, ...printed].filter((rect) =>
        rectsIntersect(rect, near),
      );
      // Words level with a line of what they name stack under or over notes
      // on the lines next to it (`LEVEL_STACK_OVERLAP`).
      const levelAvoiding = [
        ...labels.map((rect) => ({
          x: rect.x - apart,
          y: rect.y + LEVEL_STACK_OVERLAP * scale,
          w: rect.w + 2 * apart,
          h: Math.max(0, rect.h - 2 * LEVEL_STACK_OVERLAP * scale),
        })),
        ...marked,
        ...printed,
      ].filter((rect) => rectsIntersect(rect, near));
      const spots = freeSpots(beside, size, avoiding, near, {
        reach,
        clearance: 0,
      });
      // Level with each line of what they name, a short leader's length
      // past the end of its printed line (and before its start), where a
      // teacher writes a note on a line of code: the grid has places only
      // hard by the line's end and further out, by other things.
      for (const line of measured.targets.flatMap(linesOf))
        for (const run of (options.content ?? []).filter(
          (rect) =>
            rect.gaps &&
            Math.abs(rect.y + rect.h / 2 - (line.y + line.h / 2)) <
              Math.min(rect.h, line.h) / 2 &&
            rect.x <= line.x + line.w &&
            rect.x + rect.w >= line.x,
        )) {
          const level = textInk(run).y + textInk(run).h / 2 - size.h / 2;
          const off = LINE_END_ROOM * scale;
          // Moved in off the stage's edge, while they keep a gap off the
          // line for a leader.
          const left = options.bounds.x;
          const right = options.bounds.x + options.bounds.w - size.w;
          const xs = [
            Math.max(run.x + run.w + off, left),
            Math.min(run.x - off - size.w, right),
          ].map((x) => Math.min(Math.max(x, left), right));
          const roomy = (x: number) =>
            x >= run.x + run.w + GEOMETRY.labelGap ||
            x + size.w <= run.x - GEOMETRY.labelGap;
          for (const x of xs.filter(roomy))
            for (const shift of [0, -1, 1, -2, 2, -3, 3]) {
              const y = level + (shift * LEVEL_SHIFT * scale) / 3;
              const spot = { x, y, ...size };
              const distance = gapBetween(spot, beside);
              if (
                distance <= reach &&
                distance >= GEOMETRY.labelGap &&
                rectContains(near, spot) &&
                !rectsIntersect(spot, beside) &&
                !levelAvoiding.some((rect) => rectsIntersect(spot, rect))
              ) {
                spots.push(spot);
                break;
              }
            }
        }
      spots.sort((a, b) => gapBetween(a, beside) - gapBetween(b, beside));
      // What each place costs at the least, from what is known without its
      // leader (`least`): none that cannot beat the best found is looked
      // at. They are looked at in the order they are likely to win
      // (`likely`: as well the lines a leader to them would cross), places
      // level with what the words name first, so that on a page where few
      // are any use a good one is in hand early, should time run out.
      return (
        spots
          .map((spot, order) => {
            const offLine = besideOtherLine(spot);
            return {
              spot,
              order,
              offLine,
              level: levelWithOwn(spot),
              least:
                (prefer && sideOf(spot, beside) !== prefer ? 1e6 : 0) +
                gapTo(spot) +
                (offLine || needsLeader(spot) ? LEADER_COST * scale : 0) +
                (offLine ? NEIGHBOUR_LEVEL_COST * scale : 0) +
                centring(spot),
            };
          })
          // Never on another mark's ink.
          .filter(({ spot }) => !onInk(spot, markedInk))
          .map((place) => ({
            ...place,
            likely:
              place.least + inTheWay(place.spot) * LEADER_CROSSING_COST * scale,
          }))
          .sort(
            (a, b) =>
              Number(b.level) - Number(a.level) ||
              a.likely - b.likely ||
              a.order - b.order,
          )
      );
    };
    // How many printed things a straight line from the middle of words at
    // `spot` to the middle of the nearest piece of what they name runs
    // through: about how many a leader to them crosses.
    const middlesAt = rowIndex(
      crossable.map((rect) => ({
        box: { ...rect, y: rect.y + rect.h / 2, h: 0 },
        item: rect,
      })),
    ).rows;
    const inTheWay = (spot: Rect) => {
      const named = fragments.reduce((a, b) =>
        gapBetween(spot, b) < gapBetween(spot, a) ? b : a,
      );
      const from = { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 };
      const to = { x: named.x + named.w / 2, y: named.y + named.h / 2 };
      const top = Math.min(from.y, to.y);
      const bottom = Math.max(from.y, to.y);
      if (bottom - top < 1) return 0;
      let count = 0;
      for (const rect of middlesAt(top, bottom)) {
        const middle = rect.y + rect.h / 2;
        if (middle <= top || middle >= bottom) continue;
        const x =
          from.x + ((to.x - from.x) * (middle - from.y)) / (to.y - from.y);
        if (x >= rect.x && x <= rect.x + rect.w) count += 1;
      }
      return count;
    };
    // Whether words at `spot` stand level with a line of what they name:
    // past its end or before its start, a note on that line. Those places
    // are looked at first, so that a plain one is in hand early.
    const levelWithOwn = (spot: Rect) => {
      const middle = spot.y + spot.h / 2;
      return ownLines.some(
        (line) => middle >= line.y && middle <= line.y + line.h,
      );
    };
    // Each look takes the best place it finds before its time is up
    // (`PLAIN_SHARE_MS` for the looks with plain leaders, then
    // `PLACE_DEADLINE_MS`); one begun out of time looks only at its first
    // few places level with what the words name (`LATE_LOOKS`).
    const emptySpace = (
      reach: number,
      crossing = Infinity,
      pictures = Infinity,
    ): LabelPlacement | undefined => {
      const ranked = placesWithin(reach);
      let best:
        { spot: Rect; side: Side; order: number; cost: number } | undefined;
      let looked = 0;
      for (const { spot, order, offLine, least, level } of ranked) {
        // None costs less than its least.
        if (best && least > best.cost) continue;
        // Out of time: the best found so far, but each look still looks at
        // its first few places level with what they name (a note at the end
        // of its line), which are looked at first.
        if (late(routing ? PLACE_DEADLINE_MS : PLAIN_SHARE_MS))
          if (!(level && looked < LATE_LOOKS)) break;
        looked += 1;
        // A woven leader is looked for only while the place could still win
        // with it: it costs at least its turn and the leader's own cost.
        const leader = leaderFrom(
          spot,
          best
            ? best.cost - (LEADER_COST + LEADER_BEND_COST) * scale + 1e-6
            : Infinity,
          crossing,
        );
        const side = sideOf(spot, beside);
        const crossed = leader ? leader.crossed : 0;
        if (!Number.isFinite(crossed) || crossed > crossing) continue;
        // Beside another line: joined plainly to their own.
        if (offLine && !reachesOwnLine(leader)) continue;
        if (
          leader &&
          Number.isFinite(pictures) &&
          crossed > pictures &&
          picturesCrossed(leader) > pictures
        )
          continue;
        const cost =
          (prefer && side !== prefer ? 1e6 : 0) +
          gapTo(spot) +
          (leader ? LEADER_COST * scale : 0) +
          // A bent leader: its turn, and the way it goes round.
          (leader?.bend
            ? LEADER_BEND_COST * scale +
              Math.max(0, leader.length - gapTo(spot)) +
              (leader.along ?? 0) * LEADER_ALONG_COST +
              (leader.jogs ?? 0) * LEADER_JOG_COST * scale
            : 0) +
          crossed * LEADER_CROSSING_COST * scale +
          // A leader to the end of the line, not to the words themselves.
          (leader?.lineEnd ? LEADER_LINE_END_COST * scale : 0) +
          // Level with another line, which they read as a note on.
          (offLine ? NEIGHBOUR_LEVEL_COST * scale : 0) +
          // Among places as near, the one squarer to the target.
          centring(spot);
        // Ties: below, above, right, left (the order a label is tried in
        // beside its target), then the higher, then the more leftward.
        const better =
          !best ||
          cost < best.cost ||
          (cost === best.cost &&
            (SIDE_ORDER.indexOf(side) < SIDE_ORDER.indexOf(best.side) ||
              (side === best.side && order < best.order)));
        if (better) best = { spot, side, order, cost };
      }
      return best ? { ...best.spot, side: best.side } : undefined;
    };
    // The words written over the print, beside what they name with no
    // leader (the last resort): abutting it, never over another label, over
    // what another mark names or over its ink, on the side and at the place
    // along it that covers the fewest printed letters (the end of a short
    // line, the room between two lines), so they stay plainly its words:
    // above or below it, most of their width over (or under) the words they
    // name rather than their neighbours; beside it, level with its line.
    // `loose`: with no such place, the one covering the fewest letters
    // beside what they name, wherever along it that is (the room between
    // two lines): still better than the places beside it that take no
    // account of the print at all.
    const overPrint = (
      loose = false,
      bare = false,
    ): LabelPlacement | undefined => {
      if (!printed.length) return undefined;
      const letters = (options.content ?? []).map((rect) =>
        rect.gaps ? textInk(rect) : rect,
      );
      // Words alone keep off the letters of what they name, and may come
      // into the empty top and foot of its lines, so they sit in the room
      // between two lines as near their own line as they fit rather than
      // over the line beyond.
      const named =
        mark.kind === "label"
          ? measured.targets.flatMap(inkLinesOf).map(({ ink }) => ink)
          : [target];
      const namedInk = rectsUnion(named) ?? target;
      const hard = [...labelRoom, ...marked, ...named];
      const gap = GEOMETRY.labelGap;
      const step = 2 * scale;
      const spots: Rect[] = [];
      // Every few pixels along a side, and centred on it.
      const across = (from: number, to: number) => {
        const all = [(from + to) / 2];
        for (let at = from; at <= to + 0.01; at += step) all.push(at);
        return all;
      };
      // From a gap off what they name to just off its letters.
      const heights = (from: number, to: number) => {
        const all: number[] = [];
        const way = to >= from ? 1 : -1;
        for (let at = from; (to - at) * way >= -0.01; at += way * step)
          all.push(at);
        return all.length ? all : [from];
      };
      const ys = [
        ...heights(
          beside.y + beside.h + gap,
          Math.min(beside.y + beside.h + gap, namedInk.y + namedInk.h + 1),
        ),
        ...heights(
          beside.y - gap - size.h,
          Math.max(beside.y - gap - size.h, namedInk.y - size.h - 1),
        ),
      ];
      for (const x of across(
        beside.x - size.w + gap,
        beside.x + beside.w - gap,
      ))
        for (const y of ys) spots.push({ x, y, ...size });
      for (const y of across(
        beside.y - size.h + gap,
        beside.y + beside.h - gap,
      ))
        for (const x of [beside.x + beside.w + gap, beside.x - gap - size.w])
          spots.push({ x, y, ...size });
      // The lines of print the words name (a box for what holds none).
      const namedLines = measured.targets.flatMap(linesOf);
      // Words over or under a line of print read as a note on the words
      // they cover the width of, and words in line with one as a note on
      // that line: so above or below what they name, most of their width
      // stands over (or under) its words themselves, not shifted off over
      // their neighbours on the next line; beside it, they are level with
      // one of its lines. How much of the words' width hangs off what they
      // name, or undefined where they would not read as its words at all.
      const offNamed = (spot: Rect, covers: number) => {
        let least: number | undefined;
        for (const line of namedLines) {
          const level =
            Math.min(spot.y + spot.h, line.y + line.h) -
            Math.max(spot.y, line.y);
          let off: number | undefined;
          // In line: its middle within a share of the line's height of the
          // line's middle, not sunk into the room between two lines.
          if (
            Math.abs(spot.y + spot.h / 2 - (line.y + line.h / 2)) <=
            line.h * OVER_PRINT_LEVEL
          ) {
            // Every printed letter it covers there is a word of the same
            // sentence written over: at the empty end of a short line it
            // covers none.
            if (
              spot.x >= line.x + line.w - 0.5 ||
              spot.x + spot.w <= line.x + 0.5
            )
              off = covers;
          } else if (level <= 0.5) {
            const shared =
              Math.min(spot.x + spot.w, line.x + line.w) -
              Math.max(spot.x, line.x);
            if (shared >= Math.min(spot.w, line.w) / 2 - 0.5)
              off = Math.max(0, Math.min(spot.w, line.w) - shared);
          }
          if (off !== undefined && (least === undefined || off < least))
            least = off;
        }
        return least;
      };
      // The printed lines that are not a line of what they name.
      const neighbours = (options.content ?? []).filter(
        (rect) =>
          rect.gaps &&
          !namedLines.some(
            (line) =>
              Math.abs(rect.y + rect.h / 2 - (line.y + line.h / 2)) <
              Math.min(rect.h, line.h) / 2,
          ),
      );
      const onNeighbour = (spot: Rect) =>
        neighbours.some((rect) => {
          const ink = textInk(rect);
          const shared = intersect(spot, ink);
          return !!shared && shared.h > ink.h * OVER_PRINT_NEIGHBOUR;
        });
      let best: { spot: Rect; cost: number } | undefined;
      for (const spot of spots) {
        if (!rectContains(options.bounds, spot)) continue;
        if (hard.some((rect) => rectsIntersect(spot, rect))) continue;
        if (onInk(spot, markedInk)) continue;
        // Words alone sit by a line of their own target.
        if (gapTo(spot) > gap + 0.5) continue;
        let covered = 0;
        for (const rect of letters) {
          const shared = intersect(spot, rect);
          if (shared) covered += shared.w * shared.h;
        }
        // `bare`: only where they cover (next to) no printed letters.
        if (bare && covered > size.h) continue;
        const off = offNamed(spot, covered / size.h) ?? (loose ? 0 : undefined);
        if (off === undefined) continue;
        // Never on the letters of a line beside the one they name (more
        // than a little of their height): there they read as a note on
        // those words, and are hard to read.
        if (!loose && onNeighbour(spot)) continue;
        const side = sideOf(spot, beside);
        const cost =
          (prefer && side !== prefer ? 1e6 : 0) +
          covered / size.h +
          // Width over the neighbours of what they name (above or below
          // it), or over the words after it on its line, reads as a note on
          // those words.
          off +
          LABEL_CENTRING *
            Math.hypot(
              spot.x + spot.w / 2 - (beside.x + beside.w / 2),
              spot.y + spot.h / 2 - (beside.y + beside.h / 2),
            );
        if (!best || cost < best.cost - 1e-9) best = { spot, cost };
      }
      return best
        ? { ...best.spot, side: sideOf(best.spot, beside) }
        : undefined;
    };
    // Where the words were, while that is still free: inside the stage,
    // clear of other labels, other marks and what is printed, and joined to
    // what they name, if at all, by a leader that strikes out nothing.
    const kept = options.keep
      ? { ...size, x: options.keep.x, y: options.keep.y }
      : undefined;
    const keep =
      kept &&
      options.keep &&
      rectContains(options.bounds, kept) &&
      ![beside, ...labelRoom, ...printed].some((rect) =>
        rectsIntersect(kept, rect),
      ) &&
      !onOther(kept) &&
      Number.isFinite(leaderFrom(kept)?.crossed ?? 0) &&
      (!besideOtherLine(kept) || reachesOwnLine(leaderFrom(kept)))
        ? { ...kept, side: options.keep.side }
        : undefined;
    const placed =
      // Where it already was, while that is still free.
      keep ??
      // In empty space close by: clear of other labels and of what is printed.
      emptySpace(LABEL_REACH * scale) ??
      // None close by that a leader can reach without striking out words:
      // empty space further off, out to the edge of the stage.
      emptySpace(Infinity, LEADER_FAR_CROSSINGS) ??
      // Still none: anywhere on the stage, by a leader crossing up to a few
      // more lines of text (`LEADER_MANY_CROSSINGS`; only ever through their
      // word spaces, or bent round them), though never slashing across more
      // pictures than that, or one found round everything in the way
      // through the stage's empty room (`routedFrom`), whichever is plainer:
      // a long line to a note in the margin still reads as the teacher's,
      // words over the print hardly do.
      ((routing = true),
      emptySpace(Infinity, LEADER_MANY_CROSSINGS, LEADER_FAR_CROSSINGS)) ??
      // No empty room a leader reaches plainly: hard beside the target where
      // the words cover (next to) no printed letters (the empty end of a
      // short line, the empty top and foot of its lines).
      overPrint(false, true) ??
      // Still none: a line threaded between the words of up to a
      // paragraph's lines (`LEADER_THREAD_CROSSINGS`; never one down beside
      // them, which reads as a bracket, nor one through a whole block of
      // code, which is hard to follow).
      emptySpace(Infinity, LEADER_THREAD_CROSSINGS, LEADER_FAR_CROSSINGS) ??
      // No empty room a plain leader reaches: beside the target over the
      // page's text, level with its line or over or under the named words,
      // where it covers the least (the words' halo keeps them readable). A
      // teacher writes there rather than run a long line down the side of a
      // block, which reads as a bracket round all its lines.
      overPrint() ??
      // None: a leader down beside the lines of print, ending in a level
      // hook into what the words name, or one threaded through as many
      // lines as it must, whichever is plainer.
      ((bracketsLet = true),
      emptySpace(Infinity, Infinity, LEADER_FAR_CROSSINGS)) ??
      // None that reads plainly as its words: the one covering the fewest
      // letters, ahead of places that take no account of the print.
      overPrint(true) ??
      placeLabel(
        beside,
        size,
        [...labels, ...marked, ...markedInk.map((ink) => ink.box)],
        options.bounds,
        prefer,
      ) ??
      placeLabel(beside, size, labels, options.bounds, prefer) ??
      // Rather over another label than not at all: the tutor asked for it.
      placeLabel(beside, size, [], options.bounds, prefer);
    if (placed) {
      // The words go where the label was placed, leaning about its middle,
      // after the mark's own strokes.
      const words = wordsAt(placed);
      const first = plan.strokes.length;
      const joinedUp = followed(plan, words, writing.duration, gap());
      plan = joinedUp.plan;
      label = {
        text: mark.text,
        x: placed.x,
        y: placed.y,
        w: placed.w,
        h: placed.h,
        rotate,
        side: placed.side,
        strokes: [first, plan.strokes.length],
        wipes: writing.wipes.map((wipe) => ({
          ...wipe,
          x: wipe.x + placed.x,
          y: wipe.y + placed.y,
          from: wipe.from + joinedUp.offset,
          to: wipe.to + joinedUp.offset,
        })),
      };
      ink = inkBounds(plan);
      // Never a line through printed words, even for words that had to go
      // over the text: they sit beside what they name there.
      const leader = leaderFrom(placed);
      if (leader && Number.isFinite(leader.crossed)) {
        const stroke = strokePlan(
          "label-leader",
          leader.via
            ? cornerPath(leaderPoints(leader), scale)
            : leader.bend
              ? bentPath(leader.start, leader.bend, leader.end, scale)
              : {
                  x1: leader.start.x,
                  y1: leader.start.y,
                  x2: leader.end.x,
                  y2: leader.end.y,
                },
          hand,
          `${mark.key}:leader`,
          { scale },
        );
        plan = followed(plan, stroke, stroke.duration, gap()).plan;
        ink = inkBounds(plan);
      }
    } else if (mark.kind === "label") return undefined;
  }

  const bounds =
    rectsUnion([
      ink,
      label ? { x: label.x, y: label.y, w: label.w, h: label.h } : undefined,
    ]) ?? target;
  return {
    plan,
    ...(label ? { label } : {}),
    target,
    bounds,
    shapes: parts.flatMap((part) => (part.shape ? [part.shape] : [])),
    // Words alone have no ink to judge: placed beside their target (the
    // only place placeLabel puts them), they are where they were meant.
    verdict: judged ?? verdict(target, target),
  };
}

/* Word-timed marks -------------------------------------------------------- */

/** A mark's stroke starts this long before the word that follows its tag
 * (a teacher's pen is on the page just before the word is said). */
export const MARK_LEAD_MS = { min: 150, default: 250, max: 400 } as const;
/** However it was asked for, a stroke never starts more than this early. */
export const MARK_MAX_EARLY_MS = 1_000;

export interface MarkStart {
  /** When the stroke starts, ms on the clip's clock. */
  startMs: number;
  /** What was clamped, when anything was. */
  clamped?: "lead" | "early" | "late";
}

/**
 * When a mark's stroke starts, given when the word after its tag is said
 * (`wordStartMs`, from the alignment with its chunk offsets applied). With
 * no `requestedStartMs` the stroke starts `leadMs` before the word (150 to
 * 400 ms, default 250). A requested start is kept unless it is more than 1 s
 * before the word or after it: then it is clamped to those limits. Every
 * clamp is reported to `log` (default `console.warn`) with the numbers only.
 */
export function markStartTime(
  input: { wordStartMs: number; leadMs?: number; requestedStartMs?: number },
  log: (message: string) => void = (message) => console.warn(message),
): MarkStart {
  const { wordStartMs } = input;
  if (!Number.isFinite(wordStartMs)) return { startMs: 0 };
  if (
    input.requestedStartMs !== undefined &&
    Number.isFinite(input.requestedStartMs)
  ) {
    const asked = input.requestedStartMs;
    if (asked > wordStartMs) {
      log(
        `mark start clamped: ${asked} ms was after its word at ${wordStartMs} ms`,
      );
      return { startMs: wordStartMs, clamped: "late" };
    }
    if (asked < wordStartMs - MARK_MAX_EARLY_MS) {
      const startMs = wordStartMs - MARK_MAX_EARLY_MS;
      log(
        `mark start clamped: ${asked} ms was over ${MARK_MAX_EARLY_MS} ms before its word at ${wordStartMs} ms`,
      );
      return { startMs, clamped: "early" };
    }
    return { startMs: asked };
  }
  const wanted = Number.isFinite(input.leadMs)
    ? (input.leadMs as number)
    : MARK_LEAD_MS.default;
  const lead = Math.min(MARK_LEAD_MS.max, Math.max(MARK_LEAD_MS.min, wanted));
  if (lead !== wanted) log(`mark lead clamped: ${wanted} ms became ${lead} ms`);
  return {
    startMs: wordStartMs - lead,
    ...(lead !== wanted ? { clamped: "lead" as const } : {}),
  };
}
