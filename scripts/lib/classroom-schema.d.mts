/**
 * A classroom deck is data, never markup: the model returns this document and
 * trusted app code draws every slide. See docs/CLASSROOM.md.
 */
import type {
  BoardBlock,
  CalloutBlock,
  CodeBlock,
  ProseBlock,
  StepsBlock,
  SvgBlock,
  TableBlock,
} from "./lesson-schema.mjs";

/** A slide's code block. With `builds: true` it is the next version of the
 * previous code block on the slide (same language): it replaces it, and only
 * its new lines are revealed, one at a time. */
export type SlideCodeBlock = CodeBlock & { builds?: true };

/** The lesson block kinds a slide may show. */
export type SlideBlock =
  | ProseBlock
  | CalloutBlock
  | SlideCodeBlock
  | BoardBlock
  | SvgBlock
  | PhotoBlock
  | TableBlock
  | StepsBlock;

/** The photo found for a photo block. Metadata only: the bytes live in the
 * browser's own store under `id`, never in the deck. */
export interface PhotoPicture {
  /** /^pic-[a-f0-9]{32}$/ */
  id: string;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  /** 1-10000 */
  width: number;
  /** 1-10000 */
  height: number;
  /** What the chosen photo shows (1-400), given to the teacher. */
  description: string;
  /** Commons credit line (1-240), when the photo has one. */
  credit?: string;
}
/** A real photograph for a slide (classroom decks only; never a lesson block).
 * The deck author writes alt, search and shows; the photo pass adds `picture`. */
export interface PhotoBlock {
  kind: "photo";
  /** What the photo shows, for screen readers and the teacher (1-240). */
  alt: string;
  caption?: string;
  /** The image search words (1-100). */
  search: string;
  /** What the photo must show (1-400): the brief for the pick. */
  shows: string;
  picture?: PhotoPicture;
}

export interface ShortCheck {
  kind: "short";
  prompt: string;
  /** What a good answer says. Shown only after the learner answers or skips. */
  answer: string;
}
export interface ChoiceCheck {
  kind: "choice";
  prompt: string;
  options: { id: string; text: string }[];
  correctId: string;
  answer: string;
}
export type SlideCheck = ShortCheck | ChoiceCheck;

export interface Slide {
  id: string;
  title: string;
  blocks: SlideBlock[];
  /** Spoken narration with `[[show N]]` marks, each block index exactly once,
   * in increasing order. */
  script: string;
  /** The one teaching method the slide is built around; absent when none is named. */
  method?: ClassroomMethod;
  check?: SlideCheck;
}

export interface ClassroomDeck {
  v: 1;
  title: string;
  summary: string;
  minutes: number;
  slides: Slide[];
  /** The teaching methods used. Always present on a new class; a class saved
   * before methods existed has none. */
  methods?: ClassroomMethod[];
  /** The methods the slides on the stuck points use; only on a follow-up
   * class with stuck points, and never one already tried. */
  reteach?: ClassroomMethod[];
  /** Earlier skills the class teaches as a short detour, by the path topic
   * they belong to (docs/LEARNING_PATH.md §3). */
  detours?: ClassDetour[];
}

export interface ClassDetour {
  /** The path topic key the skill belongs to ("PY:T02"). */
  topic: string;
  skill: string;
  /** The id of the slide that teaches it. */
  slide: string;
}

/** A path topic key: "PY:T05". */
export declare const TOPIC_KEY: RegExp;

export type ClassroomMethod =
  | "worked-example"
  | "predict-trace"
  | "faded-example"
  | "parsons"
  | "write-it"
  | "trace-table"
  | "whiteboard"
  | "contrast-case"
  | "analogy"
  | "smaller-steps";
/** The teaching methods a class may declare, in the order the model is told. */
export declare const CLASSROOM_METHODS: readonly ClassroomMethod[];

export declare const CLASSROOM_LIMITS: Readonly<{
  detours: number;
  bytes: number;
  slides: readonly [number, number];
  blocksPerSlide: number;
  /** The most characters a prose or callout block may hold on a slide. */
  labelChars: number;
  script: readonly [number, number];
  checks: readonly [number, number];
  turnText: number;
  learnerText: number;
  history: number;
  /** The most turns of one open question the teacher is shown. */
  thread: number;
}>;

/** The slide block kinds, in the order the model is told them. */
export declare const SLIDE_BLOCK_KINDS: readonly SlideBlock["kind"][];

/** The most photo blocks a class may carry (2). */
export declare const PHOTO_MAX: number;
export declare const PHOTO_BLOCK_TEXT_MAX: number;
/** A stored photo's id: `pic-` and 32 lowercase hex digits. */
export declare const PICTURE_ID: RegExp;
/** The media types a stored photo may have. */
export declare const PICTURE_TYPES: readonly PhotoPicture["mediaType"][];
/** The plain text a slide block shows: `lessonBlockText` for lesson kinds,
 * "Photo: alt. description" for a photo. */
export declare function slideBlockText(
  block: SlideBlock,
  hasPicture?: (id: string) => boolean,
): string;

/** The schema as the model is told it, built from CLASSROOM_LIMITS. */
export declare const CLASSROOM_FORMAT: string;

/** One narration piece: the words, and the block shown when they start. */
export interface ScriptPart {
  /** Plain words to speak; never contains a mark. */
  text: string;
  /** Block index revealed as this part starts, absent for the opening part. */
  show?: number;
}

/** The narration split at its marks. Joined, the parts' text is `spoken`. */
export interface ParsedScript {
  spoken: string;
  parts: ScriptPart[];
  /** Character offset in `spoken` at which each block index is revealed. */
  marks: { block: number; offset: number }[];
}

/** Splits a script at its `[[show N]]` marks. Throws on a malformed mark. */
export declare function parseScript(script: string): ParsedScript;

/** The slide without block `index`: its `[[show index]]` mark is removed (the
 * words stay) and later marks are renumbered. Returns a new slide. */
export declare function dropSlideBlock(slide: Slide, index: number): Slide;

/** One thing wrong with a class, as collected before it is reported. */
export interface DeckProblem {
  /** The rule it breaks, e.g. "slide.script" or "lint.text-overlap"; problems
   * of one rule are reported on one line. */
  rule: string;
  /** 1-based slide number, when the problem belongs to a slide. */
  slide?: number;
  /** 0-based block index in the model's own slide, when it names a block. */
  block?: number;
  message: string;
}

/** The problems as one message: grouped by rule, at most 12 lines, then a
 * line counting the rest. A single problem is just its own sentence. */
export declare function renderProblems(
  problems: readonly DeckProblem[],
): string;

/** Every number written in `text` as a canonical string ("2 million",
 * "two million" and "2,000,000" are all "2000000"). */
export declare function numbersIn(text: string): Set<string>;

export interface NormalizeDeckOptions {
  /** Switches on the soft lint (board layout; numbers a figure writes that the
   * slide never says). Absent: no lint, so a saved class always loads. `false`:
   * a non-final attempt, lint problems and dropped blocks are hard problems.
   * `true`: the last attempt, text elements at fault are dropped from board
   * figures and the rest is accepted. */
  final?: boolean;
}

/** Rebuilds a deck field by field. Throws ONE error naming every hard problem
 * (slide number and block index in each line, grouped and capped) when a core
 * field breaks a rule; an invalid optional block is dropped along with its mark
 * and renumbering, and named in `dropped`. `lint` lists the soft problems an
 * accepted final-attempt deck still has. */
export declare function normalizeDeck(
  value: unknown,
  options?: NormalizeDeckOptions,
): {
  deck: ClassroomDeck;
  dropped: string[];
  /** Present only when `options.final` is given. */
  lint?: string[];
};

export type TurnVerdict = "right" | "partly" | "not-yet";
export interface TeacherReply {
  text: string;
  resume: "continue" | "repeat-slide";
  verdict?: TurnVerdict;
  /** Questions only: true when the learner has confirmed the confusion is
   * cleared up (or asked to move on), false while the teacher still waits. */
  resolved?: boolean;
}

/** Validates a classroom-turn reply for a request of `kind`. Throws with a
 * reason the model can act on. */
export declare function normalizeTeacherReply(
  value: unknown,
  kind: "question" | "check",
): TeacherReply;

/** Code written as symbols in a reply that is spoken aloud (a backtick, a code
 * operator, an empty [] or {}, a call such as size(null)), each once. */
export declare function spokenCodeSlips(text: string): string[];

/** A deck's narration and shown text as plain text, for a turn request. */
export declare function slidePlainText(
  slide: Slide,
  hasPicture?: (id: string) => boolean,
): {
  spoken: string;
  shown: string;
};

/** The format lines of every block kind a slide may show (the lesson format's
 * own lines, then the svg and photo lines), one entry per line. */
export declare function slideBlockFormatLines(): string[];
/** One check (short or choice) rebuilt field by field. `where` opens every
 * error message ("slide intro", "check c2"). Throws on any broken rule. */
export declare function normalizeCheck(raw: unknown, where: string): SlideCheck;
/** The numbers a board figure writes that the words around it must also say
 * (canonical strings, see numbersIn); a bars figure's own scale is left out. */
export declare function boardFigureNumbers(block: BoardBlock): Set<string>;
/** 1 to `most` (default 6) distinct teaching methods; `name` opens the error. */
export declare function normalizeMethods(
  value: unknown,
  name?: string,
  most?: number,
): ClassroomMethod[];
/** A photo block rebuilt field by field (the brief, and the found picture's
 * metadata when present). Throws on any broken rule. */
export declare function normalizePhotoBlock(raw: unknown): PhotoBlock;
