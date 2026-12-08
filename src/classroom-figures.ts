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
 */
import { CLASSROOM_FIGURE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import {
  CLASSROOM_LIMITS,
  PHOTO_BLOCK_TEXT_MAX,
  PHOTO_MAX,
  PICTURE_TYPES,
  dropSlideBlock,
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
  /** Index of the slide in the deck. */
  slide: number;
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

export interface MakeFiguresOptions {
  deck: ClassroomDeck;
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

/** The text of every block of a slide but one, as the teacher would show it. */
function otherBlocks(entry: Slide, skip: number) {
  const others: { index: number; text: string }[] = [];
  entry.blocks.forEach((other, index) => {
    if (index === skip) return;
    // The picture route refuses a block's text past its own limit, which
    // would lose the whole photo: clip here, never splitting a surrogate pair.
    let text = slidePlainText({ ...entry, blocks: [other] }).shown;
    if (text.length > PHOTO_BLOCK_TEXT_MAX) {
      const cut = text.slice(0, PHOTO_BLOCK_TEXT_MAX - 1);
      text = `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
    }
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
export function figureSvgOf(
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

/** A figure the pass makes: a drawing or a photo. */
interface Want {
  slide: number;
  block: number;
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

/**
 * The deck with every pending figure drawn and every pending photo found. A
 * figure or photo that failed, ran past the budget, came back empty or came
 * back unsafe is removed from its slide with its mark. The deck passed in is
 * never changed. Never throws.
 */
export async function makeFigures(
  options: MakeFiguresOptions,
): Promise<ClassroomDeck> {
  const {
    deck,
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
    const svgs = pendingFigures(deck);
    const photos = pendingPhotos(deck);
    if (!svgs.length && !photos.length) return deck;
    const budgetMs =
      options.budgetMs ??
      (photos.length && requestPhoto ? PHOTO_BUDGET_MS : FIGURE_BUDGET_MS);
    const started = now();
    const keyOf = (p: { slide: number; block: number }) =>
      `${p.slide}:${p.block}`;
    const isPhotoKey = new Set(photos.map(keyOf));
    const note = (slide: number, outcome: FigureOutcome) => {
      try {
        onEvent({
          slide,
          outcome,
          ms: now() - started,
        });
      } catch {
        // Reporting is best effort.
      }
    };
    const notePhoto = (slide: number, outcome: FigureOutcome) => {
      try {
        onEvent({ slide, kind: "photo", outcome, ms: now() - started });
      } catch {
        // Reporting is best effort.
      }
    };
    const report = (p: { slide: number; block: number }, o: FigureOutcome) =>
      isPhotoKey.has(keyOf(p)) ? notePhoto(p.slide, o) : note(p.slide, o);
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
    // The saved class must still pass validateDeck, which caps the whole
    // deck's JSON: a figure that would break the cap is not added.
    const encoder = new TextEncoder();
    let room =
      CLASSROOM_LIMITS.bytes - encoder.encode(JSON.stringify(deck)).length;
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
      // True when the figure was kept in the deck.
      const finish = (outcome: FigureOutcome, value?: Made): boolean => {
        // A figure that arrives after the pass ended is not added.
        if (closed || settled.has(key)) return false;
        settled.add(key);
        if (value) {
          // Exactly what settle() adds to the block: the key, then the value.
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
          const job = photoJobFor(deck, p.slide, p.block, requestId);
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
        const job = jobFor(deck, p.slide, p.block, requestId);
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
    return settle(deck, asked, made);
  } catch {
    // Never throws: a pass that breaks draws nothing, and no figure is left
    // half made on a slide.
    try {
      const all = new Set(
        [...pendingFigures(deck), ...pendingPhotos(deck)].map(
          (p) => `${p.slide}:${p.block}`,
        ),
      );
      for (const value of made.values()) if ("id" in value) discard(value.id);
      return settle(deck, all, new Map());
    } catch {
      return deck;
    }
  }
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
        blocks[b] = (
          "svg" in value
            ? { ...(blocks[b] as object), svg: value.svg }
            : { ...(blocks[b] as object), picture: pictureValue(value) }
        ) as SlideBlock;
        next = { ...next, blocks };
      } else next = dropSlideBlock(next, b);
    }
    return next;
  });
  return { ...deck, slides };
}
