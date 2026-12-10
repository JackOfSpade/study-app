/**
 * The figure pass of a class: after the deck is written, every svg block that
 * has only a drawing brief ("shows") is drawn by its own request, all at once,
 * within a time budget. A figure that cannot be drawn is removed from its slide
 * together with its [[show N]] mark, so the slide keeps its words and the class
 * never waits on, or shows, a half-made picture. Pure and DOM-free: the
 * request, the clock and the abort signal are injected, so it is tested
 * without a relay (docs/CLASSROOM.md, "Figures drawn for the class").
 *
 * Ported from Interview Helper's makeVisuals (electron/practiceCall/visuals.js):
 * parallel, one shared abort, a wall-clock budget, an outcome per figure, and
 * never throws.
 *
 * The same pass makes the figures and photos of a live class's lesson plan
 * (makePlanFigures, docs/LIVE_TUTOR_PLAN.md): there a figure is one exhibit,
 * and one that cannot be made is taken out of the plan with every mention.
 */
import {
  CLASS_PLAN_LIMITS,
  dropExhibits,
} from "../scripts/lib/class-plan-schema.mjs";
import type {
  ClassPlan,
  PlanExhibit,
} from "../scripts/lib/class-plan-schema.mjs";
import { CLASSROOM_FIGURE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import {
  CLASSROOM_LIMITS,
  PHOTO_BLOCK_TEXT_MAX,
  PHOTO_MAX,
  PICTURE_TYPES,
  dropSlideBlock,
  slideBlockText,
  slidePlainText,
} from "../scripts/lib/classroom-schema.mjs";
import type {
  ClassroomDeck,
  PhotoBlock,
  Slide,
  SlideBlock,
} from "../scripts/lib/classroom-schema.mjs";
import { lessonText } from "../scripts/lib/lesson-schema.mjs";
import { safeSvg } from "../scripts/lib/svg-safe.mjs";

/** At most this many figures are drawn for one class; the rest are dropped. */
export const FIGURE_MAX = 6;
/** Figures still being drawn after this long are abandoned. */
export const FIGURE_BUDGET_MS = 90_000;
/** At most this many photos are found for one class (the schema's cap). */
export { PHOTO_MAX };
/** A pass that includes photos waits this long: a search and a pick take
 * longer than a drawing. */
export const PHOTO_BUDGET_MS = 120_000;
/** A photo larger than this many bytes is not kept (the route never sends more). */
export const PHOTO_MAX_BYTES = 1_500_000;

export type FigureOutcome = "drawn" | "none" | "unsafe" | "failed" | "late";

export interface FigureEvent {
  /** Index of the slide in the deck, or of the exhibit in a lesson plan. */
  slide: number;
  /** The exhibit's id, for a lesson plan's figure. */
  exhibit?: string;
  /** Set for a photo; absent for a drawn figure. */
  kind?: "photo";
  outcome: FigureOutcome;
  /** Milliseconds from the start of the pass. */
  ms: number;
}

/** What one drawing request is told, before the app adds its id and policy. */
export interface FigureJob {
  /** The id the reply must echo. */
  requestId: string;
  /** Index of the slide in the deck, and of the figure's block in the slide. */
  slideIndex: number;
  blockIndex: number;
  slide: {
    title: string;
    /** The narration with its [[show N]] marks. */
    script: string;
    /** The other blocks of the slide, as plain text. */
    blocks: { index: number; text: string }[];
    /** The index of the block being drawn. */
    figure: number;
  };
  shows: string;
  alt: string;
}

/** What one photo request is told: the slide, and the words to search with. */
export interface PhotoJob {
  requestId: string;
  slideIndex: number;
  blockIndex: number;
  slide: {
    title: string;
    script: string;
    blocks: { index: number; text: string }[];
  };
  search: string;
  shows: string;
  alt: string;
}

/** The photo the picture route returns (`picture` of its 200 reply). */
export interface PhotoReply {
  mediaType: string;
  /** Base64 of the image bytes. */
  data: string;
  width: number;
  height: number;
  description: string;
  credit?: string;
}

/** A photo as kept: its bytes, ready for the picture store. */
export interface PhotoBytes {
  mediaType: (typeof PICTURE_TYPES)[number];
  bytes: Uint8Array;
}

/** The injected timer: `globalThis` by default. */
export interface FigureClock {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now?: () => number;
}

/** What a figure pass is given, whatever it draws for. */
export interface FigurePassOptions {
  /** Draws one figure. Resolves to the reply `{ svg, ... }`; rejects on failure. */
  request: (job: FigureJob, signal: AbortSignal) => Promise<unknown>;
  /** Stops the whole pass when aborted (the class was closed). */
  signal?: AbortSignal;
  budgetMs?: number;
  max?: number;
  /** Finds one photo: the picture route's reply, or null for none. Without
   * it, photo blocks are removed. */
  requestPhoto?: (
    job: PhotoJob,
    signal: AbortSignal,
  ) => Promise<PhotoReply | null>;
  /** Keeps a photo's bytes under its picture id; rejects on failure. */
  storePicture?: (id: string, photo: PhotoBytes) => Promise<void>;
  /** Lets go of a photo stored under `id` that the class did not keep (the
   * pass ended first, the deck had no room, or the pass broke). Best effort. */
  discardPicture?: (id: string) => Promise<void> | void;
  maxPhotos?: number;
  onEvent?: (event: FigureEvent) => void;
  clock?: FigureClock;
}

export interface MakeFiguresOptions extends FigurePassOptions {
  deck: ClassroomDeck;
}

export interface MakePlanFiguresOptions extends FigurePassOptions {
  plan: ClassPlan;
}

/** An svg block, as the figure pass sees it. */
interface SvgBlockLike {
  kind: "svg";
  alt: string;
  shows: string;
  svg?: string;
}

const isSvg = (block: SlideBlock | undefined): block is SvgBlockLike =>
  (block as { kind?: string } | undefined)?.kind === "svg";

const isPhoto = (block: SlideBlock | undefined): block is PhotoBlock =>
  (block as { kind?: string } | undefined)?.kind === "photo";

/** The photo blocks of a deck that have no picture yet, in deck order. */
export function pendingPhotos(
  deck: ClassroomDeck,
): { slide: number; block: number }[] {
  const out: { slide: number; block: number }[] = [];
  deck.slides.forEach((slide, s) =>
    slide.blocks.forEach((block, b) => {
      if (isPhoto(block) && !block.picture) out.push({ slide: s, block: b });
    }),
  );
  return out;
}

/** The svg blocks of a deck that still have only a brief, in deck order. */
export function pendingFigures(
  deck: ClassroomDeck,
): { slide: number; block: number }[] {
  const out: { slide: number; block: number }[] = [];
  deck.slides.forEach((slide, s) =>
    slide.blocks.forEach((block, b) => {
      if (isSvg(block) && !block.svg) out.push({ slide: s, block: b });
    }),
  );
  return out;
}

/** How many figures the pass will make for a deck: the pending drawings and
 * photos, each capped. */
export const figureCount = (
  deck: ClassroomDeck,
  max = FIGURE_MAX,
  maxPhotos = PHOTO_MAX,
): number =>
  Math.min(pendingFigures(deck).length, max) +
  Math.min(pendingPhotos(deck).length, maxPhotos);

/** The picture ids a deck's photo blocks hold, in deck order. */
export function pictureIdsOf(deck: ClassroomDeck): string[] {
  const ids: string[] = [];
  for (const slide of deck.slides)
    for (const block of slide.blocks)
      if (isPhoto(block) && block.picture) ids.push(block.picture.id);
  return ids;
}

/** A fresh picture id: `pic-` and 32 hex digits. */
export const newPictureId = (): string =>
  `pic-${crypto.randomUUID().replaceAll("-", "")}`;

/** `text` cut to `max` characters with an ellipsis, never splitting a
 * surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

/** The text of every block of a slide but one, as the teacher would show it. */
function otherBlocks(entry: Slide, skip: number) {
  const others: { index: number; text: string }[] = [];
  entry.blocks.forEach((other, index) => {
    if (index === skip) return;
    // The picture route refuses a block's text past its own limit, which
    // would lose the whole photo: clip here.
    const text = clip(
      slidePlainText({ ...entry, blocks: [other] }).shown,
      PHOTO_BLOCK_TEXT_MAX,
    );
    if (text) others.push({ index, text });
  });
  return others;
}

/** What one photo's request carries about its slide. */
function photoJobFor(
  deck: ClassroomDeck,
  slide: number,
  block: number,
  requestId: string,
): PhotoJob {
  const entry = deck.slides[slide];
  const photo = entry.blocks[block] as PhotoBlock;
  return {
    requestId,
    slideIndex: slide,
    blockIndex: block,
    slide: {
      title: entry.title,
      script: entry.script,
      blocks: otherBlocks(entry, block),
    },
    search: photo.search,
    shows: photo.shows,
    alt: photo.alt,
  };
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The checked photo of a route reply: its bytes and the picture metadata the
 * block will carry, or null when anything is off. */
export function photoOf(reply: unknown): {
  photo: PhotoBytes;
  picture: {
    mediaType: PhotoBytes["mediaType"];
    width: number;
    height: number;
    description: string;
    credit?: string;
  };
} | null {
  if (typeof reply !== "object" || reply === null) return null;
  const r = reply as Record<string, unknown>;
  const dim = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10_000;
  // The deck's own text rules (no control, bidirectional or lone-surrogate
  // characters), so a saved deck always passes validation on the next load.
  const clean = (value: unknown, label: string, max: number): string | null => {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string" || value.trim() === "") return "";
    try {
      return lessonText(value, label, 1, max);
    } catch {
      return null;
    }
  };
  const description = clean(r.description, "photo picture description", 400);
  const credit = clean(r.credit, "photo picture credit", 240);
  if (
    description === null ||
    credit === null ||
    typeof r.mediaType !== "string" ||
    !(PICTURE_TYPES as readonly string[]).includes(r.mediaType) ||
    typeof r.data !== "string" ||
    r.data.length === 0 ||
    r.data.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4 + 4 ||
    r.data.length % 4 !== 0 ||
    !BASE64.test(r.data) ||
    !dim(r.width) ||
    !dim(r.height) ||
    description.length < 1
  )
    return null;
  let bytes: Uint8Array;
  try {
    const raw = atob(r.data);
    bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  } catch {
    return null;
  }
  if (bytes.length < 1 || bytes.length > PHOTO_MAX_BYTES) return null;
  const mediaType = r.mediaType as PhotoBytes["mediaType"];
  return {
    photo: { mediaType, bytes },
    picture: {
      mediaType,
      width: r.width,
      height: r.height,
      description,
      ...(credit ? { credit } : {}),
    },
  };
}

/** What one figure's request carries about its slide. */
function jobFor(
  deck: ClassroomDeck,
  slide: number,
  block: number,
  requestId: string,
): FigureJob {
  const entry = deck.slides[slide];
  const figure = entry.blocks[block] as SvgBlockLike;
  return {
    requestId,
    slideIndex: slide,
    blockIndex: block,
    slide: {
      title: entry.title,
      script: entry.script,
      blocks: otherBlocks(entry, block),
      figure: block,
    },
    shows: figure.shows,
    alt: figure.alt,
  };
}

/** The `classroom-figure` request for one job. */
export function figurePayload(job: FigureJob) {
  return {
    requestId: job.requestId,
    figurePolicy: CLASSROOM_FIGURE_POLICY,
    slide: job.slide,
    shows: job.shows,
    alt: job.alt,
  };
}

/** The svg a `classroom-figure` reply holds: "" for no figure, the checked
 * markup, or null when the reply is not usable or its svg is not safe. */
function figureSvgOf(
  reply: unknown,
  requestId: string,
): { svg: string } | { problem: "failed" | "unsafe" } {
  if (
    typeof reply !== "object" ||
    reply === null ||
    (reply as { requestId?: unknown }).requestId !== requestId ||
    typeof (reply as { svg?: unknown }).svg !== "string"
  )
    return { problem: "failed" };
  const raw = (reply as { svg: string }).svg;
  if (raw.trim() === "") return { svg: "" };
  const svg = safeSvg(raw);
  return svg === null ? { problem: "unsafe" } : { svg };
}

/** Where one figure sits: a deck's slide and block, or a plan's exhibit
 * (`slide` is its index in the plan, `block` is 0). */
interface Place {
  slide: number;
  block: number;
}

/** A figure the pass makes: a drawing or a photo. */
interface Want extends Place {
  photo: boolean;
}

type Made =
  | { svg: string }
  | { picture: NonNullable<ReturnType<typeof photoOf>>["picture"]; id: string };

/** The picture object a photo block carries: its id, then the metadata. */
const pictureValue = (value: Extract<Made, { id: string }>) => ({
  id: value.id,
  ...value.picture,
});

const keyOf = (p: Place) => `${p.slide}:${p.block}`;

/** A block with the figure the pass made for it. */
const filled = (block: SlideBlock, value: Made): SlideBlock =>
  ("svg" in value
    ? { ...(block as object), svg: value.svg }
    : { ...(block as object), picture: pictureValue(value) }) as SlideBlock;

/** What the pass needs to know about the thing it draws for: a deck or a
 * lesson plan. Everything else (the budget, the caps, the abort, the
 * outcomes) is the same for both. */
interface PassSource<T> {
  /** The pending drawings and photos, in order. */
  svgs: Place[];
  photos: Place[];
  figureJob(p: Place, requestId: string): FigureJob;
  photoJob(p: Place, requestId: string): PhotoJob;
  /** The bytes of JSON still free under the cap the saved result must pass. */
  room: number;
  /** The exhibit id reported with a place's outcome (a plan only). */
  exhibit?(p: Place): string | undefined;
  /** The result: every made figure filled in, every other asked one removed. */
  settle(asked: Set<string>, made: Map<string, Made>): T;
}

/** A deck as the pass sees it. */
function deckSource(deck: ClassroomDeck): PassSource<ClassroomDeck> {
  return {
    svgs: pendingFigures(deck),
    photos: pendingPhotos(deck),
    figureJob: (p, requestId) => jobFor(deck, p.slide, p.block, requestId),
    photoJob: (p, requestId) => photoJobFor(deck, p.slide, p.block, requestId),
    // The saved class must still pass validateDeck, which caps the whole
    // deck's JSON: a figure that would break the cap is not added.
    room:
      CLASSROOM_LIMITS.bytes -
      new TextEncoder().encode(JSON.stringify(deck)).length,
    settle: (asked, made) => settle(deck, asked, made),
  };
}

/**
 * The pass itself. `whole` is returned unchanged when nothing is pending or
 * the pass cannot even start; `source` is read inside the pass so that a
 * malformed deck or plan breaks nothing. Never throws.
 */
async function runPass<T>(
  whole: T,
  source: () => PassSource<T>,
  options: FigurePassOptions,
): Promise<T> {
  const {
    request,
    requestPhoto,
    storePicture,
    discardPicture,
    signal,
    max = FIGURE_MAX,
    maxPhotos = PHOTO_MAX,
    onEvent = () => undefined,
    clock = globalThis as unknown as FigureClock,
  } = options;
  const now = clock.now ?? Date.now;
  const made = new Map<string, Made>();
  const discard = (id: string) => {
    try {
      void Promise.resolve(discardPicture?.(id)).catch(() => undefined);
    } catch {
      // Letting go is best effort.
    }
  };
  try {
    const from = source();
    const { svgs, photos } = from;
    if (!svgs.length && !photos.length) return whole;
    const budgetMs =
      options.budgetMs ??
      (photos.length && requestPhoto ? PHOTO_BUDGET_MS : FIGURE_BUDGET_MS);
    const started = now();
    const isPhotoKey = new Set(photos.map(keyOf));
    const report = (p: Place, outcome: FigureOutcome) => {
      try {
        const exhibit = from.exhibit?.(p);
        onEvent({
          slide: p.slide,
          ...(exhibit !== undefined ? { exhibit } : {}),
          ...(isPhotoKey.has(keyOf(p)) ? { kind: "photo" as const } : {}),
          outcome,
          ms: now() - started,
        });
      } catch {
        // Reporting is best effort.
      }
    };
    const wanted: Want[] = [
      ...svgs.slice(0, Math.max(0, max)).map((p) => ({ ...p, photo: false })),
      ...(requestPhoto && storePicture
        ? photos.slice(0, Math.max(0, maxPhotos)).map((p) => ({
            ...p,
            photo: true,
          }))
        : []),
    ];
    // Figures and photos beyond the caps (or with no way to find them) are
    // never made.
    const asked = new Set([...svgs, ...photos].map(keyOf));
    const encoder = new TextEncoder();
    let room = from.room;
    const settled = new Set<string>();
    const wantedKeys = new Set(wanted.map(keyOf));
    for (const p of [...svgs, ...photos]) {
      if (wantedKeys.has(keyOf(p))) continue;
      settled.add(keyOf(p));
      report(p, "none");
    }
    const controller = new AbortController();
    const stop = () => {
      try {
        controller.abort();
      } catch {
        // already stopped
      }
    };
    let closed = false;
    let end: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    // Everything still unsettled when the pass ends is reported as `why`.
    const close = (why: FigureOutcome) => {
      if (closed) return;
      closed = true;
      for (const p of wanted) {
        const key = keyOf(p);
        if (!settled.has(key)) {
          settled.add(key);
          report(p, why);
        }
      }
      stop();
      end();
    };
    const onAbort = () => close("failed");
    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.("abort", onAbort, { once: true });
    const timer: unknown = clock.setTimeout(() => close("late"), budgetMs);
    const one = async (p: Want) => {
      const key = keyOf(p);
      const requestId = crypto.randomUUID();
      // True when the figure was kept.
      const finish = (outcome: FigureOutcome, value?: Made): boolean => {
        // A figure that arrives after the pass ended is not added.
        if (closed || settled.has(key)) return false;
        settled.add(key);
        if (value) {
          // Exactly what settling adds to the block: the key, then the value.
          const cost = encoder.encode(
            "svg" in value
              ? `,"svg":${JSON.stringify(value.svg)}`
              : `,"picture":${JSON.stringify(pictureValue(value))}`,
          ).length;
          if (cost > room) {
            report(p, "none");
            return false;
          }
          room -= cost;
          made.set(key, value);
        }
        report(p, outcome);
        return true;
      };
      if (closed) return;
      try {
        if (p.photo) {
          const job = from.photoJob(p, requestId);
          const reply = await requestPhoto!(job, controller.signal);
          if (reply === null || reply === undefined) {
            finish("none");
            return;
          }
          const got = photoOf(reply);
          if (!got) {
            finish("failed");
            return;
          }
          if (closed) return;
          const id = newPictureId();
          try {
            await storePicture!(id, got.photo);
          } catch (error) {
            // A write that failed may still have left a row behind.
            discard(id);
            throw error;
          }
          // Stored after the pass ended, or with no room left: not kept.
          if (!finish("drawn", { picture: got.picture, id })) discard(id);
          return;
        }
        const job = from.figureJob(p, requestId);
        const reply = await request(job, controller.signal);
        const got = figureSvgOf(reply, requestId);
        if ("problem" in got) finish(got.problem);
        else if (got.svg === "") finish("none");
        else finish("drawn", { svg: got.svg });
      } catch {
        finish("failed");
      }
    };
    try {
      await Promise.race([Promise.all(wanted.map(one)), ended]);
    } finally {
      try {
        clock.clearTimeout(timer);
      } catch {
        // already fired
      }
      signal?.removeEventListener?.("abort", onAbort);
      close("failed");
    }
    return from.settle(asked, made);
  } catch {
    // Never throws: a pass that breaks draws nothing, and no figure is left
    // half made.
    try {
      for (const value of made.values()) if ("id" in value) discard(value.id);
      const from = source();
      return from.settle(
        new Set([...from.svgs, ...from.photos].map(keyOf)),
        new Map(),
      );
    } catch {
      return whole;
    }
  }
}

/**
 * The deck with every pending figure drawn and every pending photo found. A
 * figure or photo that failed, ran past the budget, came back empty or came
 * back unsafe is removed from its slide with its mark. The deck passed in is
 * never changed. Never throws.
 */
export function makeFigures(
  options: MakeFiguresOptions,
): Promise<ClassroomDeck> {
  const { deck } = options;
  return runPass(deck, () => deckSource(deck), options);
}

/** The deck with the made figures filled in and every other pending one
 * removed, highest block first so the earlier indexes stay true. */
function settle(
  deck: ClassroomDeck,
  asked: Set<string>,
  made: Map<string, Made>,
): ClassroomDeck {
  const slides: Slide[] = deck.slides.map((slide, s) => {
    let next: Slide = slide;
    for (let b = slide.blocks.length - 1; b >= 0; b--) {
      const key = `${s}:${b}`;
      if (!asked.has(key)) continue;
      const value = made.get(key);
      if (value !== undefined) {
        const blocks = next.blocks.slice();
        blocks[b] = filled(blocks[b], value);
        next = { ...next, blocks };
      } else next = dropSlideBlock(next, b);
    }
    return next;
  });
  return { ...deck, slides };
}

// ---------------------------------------------------------------------------
// The lesson plan of a live class (docs/LIVE_TUTOR_PLAN.md). An exhibit is one
// block, shown by its id, so a place is the exhibit's index and block 0.
// ---------------------------------------------------------------------------

/** The longest teaching text one plan figure's request carries. The picture
 * route refuses a longer one, and with it the whole photo. */
const PLAN_TEACHING_MAX = 4000;
/** At most this many other exhibits are described to a plan figure's request,
 * each cut to this many characters (the picture route caps the whole body). */
const PLAN_OTHERS_MAX = 4;
const PLAN_OTHER_TEXT_MAX = 1500;

/** The exhibits of a plan that still need the pass: svg briefs and photos
 * with no picture, as places. */
function pendingExhibits(plan: ClassPlan, photo: boolean): Place[] {
  const out: Place[] = [];
  plan.exhibits.forEach((exhibit, index) => {
    const block = exhibit.block;
    if (photo ? isPhoto(block) && !block.picture : isSvg(block) && !block.svg)
      out.push({ slide: index, block: 0 });
  });
  return out;
}

/** How many figures the pass will make for a plan: the pending drawings and
 * photos, each capped. */
export const planFigureCount = (
  plan: ClassPlan,
  max = FIGURE_MAX,
  maxPhotos = PHOTO_MAX,
): number =>
  Math.min(pendingExhibits(plan, false).length, max) +
  Math.min(pendingExhibits(plan, true).length, maxPhotos);

/** The picture ids a plan's photo exhibits hold, in plan order. */
export function planPictureIds(plan: ClassPlan): string[] {
  const ids: string[] = [];
  for (const exhibit of plan.exhibits)
    if (isPhoto(exhibit.block) && exhibit.block.picture)
      ids.push(exhibit.block.picture.id);
  return ids;
}

/**
 * What a plan figure's request is told in place of a slide. A plan has no
 * narration, so `script` is what the plan itself says will be taught while
 * the exhibit is up: the goal, facts and example of every point that names
 * it, exactly as the plan's author wrote them. `blocks` are the other
 * exhibits those points use.
 */
function planSlide(plan: ClassPlan, index: number) {
  const exhibit: PlanExhibit = plan.exhibits[index];
  const points = plan.points.filter((point) =>
    point.exhibits.includes(exhibit.id),
  );
  const script = clip(
    points
      .map((point) =>
        [point.goal, ...point.facts, ...(point.example ? [point.example] : [])]
          .map((line) => line.trim())
          .join("\n"),
      )
      .join("\n\n"),
    PLAN_TEACHING_MAX,
  );
  const beside = new Set(points.flatMap((point) => point.exhibits));
  const blocks: { index: number; text: string }[] = [];
  plan.exhibits.forEach((other, at) => {
    if (at === index || !beside.has(other.id)) return;
    if (blocks.length >= PLAN_OTHERS_MAX) return;
    const text = clip(slideBlockText(other.block), PLAN_OTHER_TEXT_MAX);
    if (text) blocks.push({ index: at, text });
  });
  return {
    title: clip(exhibit.title ?? points[0]?.goal ?? plan.title, 200),
    script,
    blocks,
  };
}

/** A lesson plan as the pass sees it. */
function planSource(plan: ClassPlan): PassSource<ClassPlan> {
  const brief = (p: Place) =>
    plan.exhibits[p.slide].block as { shows: string; alt: string };
  return {
    svgs: pendingExhibits(plan, false),
    photos: pendingExhibits(plan, true),
    figureJob: (p, requestId) => ({
      requestId,
      slideIndex: p.slide,
      blockIndex: 0,
      slide: { ...planSlide(plan, p.slide), figure: p.slide },
      shows: brief(p).shows,
      alt: brief(p).alt,
    }),
    photoJob: (p, requestId) => ({
      requestId,
      slideIndex: p.slide,
      blockIndex: 0,
      slide: planSlide(plan, p.slide),
      search: (plan.exhibits[p.slide].block as PhotoBlock).search,
      shows: brief(p).shows,
      alt: brief(p).alt,
    }),
    // The saved plan must still pass normalizeClassPlan, which caps the
    // whole plan's JSON: a figure that would break the cap is not added.
    room:
      CLASS_PLAN_LIMITS.bytes -
      new TextEncoder().encode(JSON.stringify(plan)).length,
    exhibit: (p) => plan.exhibits[p.slide]?.id,
    settle(asked, made) {
      const gone: string[] = [];
      const exhibits = plan.exhibits.map((exhibit, index) => {
        const key = keyOf({ slide: index, block: 0 });
        if (!asked.has(key)) return exhibit;
        const value = made.get(key);
        if (value === undefined) {
          gone.push(exhibit.id);
          return exhibit;
        }
        return { ...exhibit, block: filled(exhibit.block, value) };
      });
      return dropExhibits({ ...plan, exhibits }, gone);
    },
  };
}

/**
 * The plan with every pending figure drawn and every pending photo found. An
 * exhibit whose figure or photo failed, ran past the budget, came back empty
 * or came back unsafe is taken out of the plan and out of every point that
 * named it, so the tutor is never told of a picture that is not there. The
 * plan passed in is never changed. Never throws.
 */
export function makePlanFigures(
  options: MakePlanFiguresOptions,
): Promise<ClassPlan> {
  const { plan } = options;
  return runPass(plan, () => planSource(plan), options);
}

/** Added to the drawing rules for a plan's figure only: what `script` is
 * there, and the ids the tutor points with. The parts of a drawn exhibit are
 * read from these ids (exhibitParts, scripts/lib/class-plan-schema.mjs),
 * which safeSvg keeps only when they are plain names. */
export const PLAN_FIGURE_NOTE =
  'This figure is an exhibit of a live class that a tutor teaches aloud from a lesson plan. payload.slide.script is not narration and has no marks: it lists the goal, facts and example of each point the figure is shown with, and the figure stays on screen while the tutor teaches them, so draw what stays true through all of them. payload.slide.blocks lists the other exhibits of those points. Give every labelled part of the figure (each shape, marker, line or group that a label names) its own id attribute: a short plain name for that part, starting with a letter and using only letters, digits and hyphens (for example id="left-pointer"), unique in the figure. The tutor points at parts by these ids.';

/** The `classroom-figure` request for one figure of a lesson plan. */
export function planFigurePayload(job: FigureJob) {
  return {
    ...figurePayload(job),
    figurePolicy: `${CLASSROOM_FIGURE_POLICY} ${PLAN_FIGURE_NOTE}`,
  };
}
