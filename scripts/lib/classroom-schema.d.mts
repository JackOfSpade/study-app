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
  TableBlock,
} from "./lesson-schema.mjs";

/** The lesson block kinds a slide may show. */
export type SlideBlock =
  ProseBlock | CalloutBlock | CodeBlock | BoardBlock | TableBlock | StepsBlock;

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
  script: readonly [number, number];
  checks: readonly [number, number];
  turnText: number;
  learnerText: number;
  history: number;
}>;

/** The slide block kinds, in the order the model is told them. */
export declare const SLIDE_BLOCK_KINDS: readonly SlideBlock["kind"][];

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

/** Rebuilds a deck field by field. Throws (with a reason) when a slide, its
 * script or a core field breaks a rule; an invalid optional block is dropped
 * along with its mark and renumbering, and named in `dropped`. */
export declare function normalizeDeck(value: unknown): {
  deck: ClassroomDeck;
  dropped: string[];
};

export type TurnVerdict = "right" | "partly" | "not-yet";
export interface TeacherReply {
  text: string;
  resume: "continue" | "repeat-slide";
  verdict?: TurnVerdict;
}

/** Validates a classroom-turn reply for a request of `kind`. Throws with a
 * reason the model can act on. */
export declare function normalizeTeacherReply(
  value: unknown,
  kind: "question" | "check",
): TeacherReply;

/** A deck's narration and shown text as plain text, for a turn request. */
export declare function slidePlainText(slide: Slide): {
  spoken: string;
  shown: string;
};
