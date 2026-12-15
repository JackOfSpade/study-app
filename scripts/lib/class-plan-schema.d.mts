/**
 * The lesson plan a live class is taught from: data, never markup, and no
 * narration. See docs/LIVE_TUTOR_PLAN.md, "The lesson plan".
 */
import type {
  ClassroomMethod,
  SlideBlock,
  SlideCheck,
} from "./classroom-schema.mjs";

export declare const CLASS_PLAN_VERSION: 1;

export declare const CLASS_PLAN_LIMITS: Readonly<{
  /** The whole plan as JSON (48,000). */
  bytes: number;
  /** [3, 35]: one lecture of about 30 minutes (older plans: 3-25). */
  minutes: readonly [number, number];
  /** 20: fewer minutes in a lecture that is not its topic's last is a soft
   * fault (lintClassPlan). */
  shortLecture: number;
  /** [1, 20]: a lecture's number among its topic's lectures. */
  part: readonly [number, number];
  /** [1, 8]: how many items `later` holds when it is written. */
  later: readonly [number, number];
  /** The most characters of one `later` item (200). */
  laterChars: number;
  points: readonly [number, number];
  goalChars: number;
  facts: readonly [number, number];
  factChars: number;
  exampleChars: number;
  misconceptions: number;
  misconceptionChars: number;
  /** The most exhibits one point may name. */
  exhibitsPerPoint: number;
  exhibits: readonly [number, number];
  exhibitTitleChars: number;
  /** The most characters of a prose or callout exhibit. */
  labelChars: number;
  photos: number;
  checks: readonly [number, number];
  detours: number;
  /** The most characters of one exhibit's content the tutor is told. */
  digestChars: number;
  /** The most characters of one part's label. */
  partLabelChars: number;
}>;

/** The plan object as the model is told it, built from CLASS_PLAN_LIMITS and
 * the deck's own block lines. It describes `plan` only; the reply wrapper
 * (`requestId`, the leading progress `text`) is the contract's to describe. */
export declare const CLASS_PLAN_FORMAT: string;

/** The `code` of every error normalizeClassPlan throws. */
export declare const CLASS_PLAN_INVALID: "CLASS_PLAN_INVALID";

/** An exhibit's block: exactly a deck slide's block, without `builds`. */
export type ExhibitBlock = SlideBlock;

export interface PlanPoint {
  /** /^p[1-9]\d?$/, unique. */
  id: string;
  /** What the learner can do or explain once the point is taught (1-300). */
  goal: string;
  /** The verified statements to teach (1-8, each 1-400). */
  facts: string[];
  /** A worked example with its real values and result (1-1500). */
  example?: string;
  /** Likely wrong beliefs, with what is true instead (1-4, each 1-300). */
  misconceptions?: string[];
  /** Ids of the exhibits this point is taught with (0-4, each in the plan). */
  exhibits: string[];
  /** The id of the check asked once this point is taught. */
  check?: string;
}

/** The research's question types. */
export type QuestionType =
  | "predict_output"
  | "trace_values"
  | "find_bug"
  | "fix_located_bug"
  | "which_line_slow"
  | "complexity_named_line"
  | "complexity_function"
  | "explain_named_line"
  | "line_purpose"
  | "compare_named_options"
  | "fill_blank"
  | "choose_data_structure"
  | "design_tradeoff"
  | "spot_edge_case"
  | "recall_definition"
  | "order_steps"
  | "read_figure_value"
  | "identify_region";
export declare const QUESTION_TYPES: readonly QuestionType[];
export type WalkthroughMark =
  "underline" | "box" | "bracket" | "circle" | "highlight" | "none";
export declare const WALKTHROUGH_MARKS: readonly WalkthroughMark[];
export declare const WALKTHROUGH_LIMITS: Readonly<
  Record<string, number | readonly number[]>
>;
/** Keys a check may carry besides today's: answerParts, searchSpace and
 * answerTokens are answer-key data, never shown to the tutor's plan text. */
export declare const CHECK_AUTHORING_KEYS: readonly string[];

/** An optional, additive walkthrough of a code or table exhibit. Part ids:
 * "x2", "x2.L4", "x2.L3-L6", "x2.L4.t3", "x2.r2c3". */
export interface Walkthrough {
  /** One sentence (5-240). */
  orient: string;
  /** Local line ids ("L2") in the order they run for the worked input; [] for
   * a table exhibit (a code order over 40 ids keeps the first 40). */
  executionOrder: string[];
  beats: {
    id: string;
    parts: string[];
    /** At most 25 words, no code symbols. */
    say: string;
    mark: WalkthroughMark;
    asks?: string;
  }[];
  subgoals?: { label: string; parts: string[] }[];
  /** Per-line paraphrases in words, keyed "L3". */
  lines?: Record<string, string>;
}

export interface PlanExhibit {
  /** /^x[1-9]\d?$/, unique. */
  id: string;
  title?: string;
  /** svg and photo blocks are briefs until the figure pass fills them. */
  block: ExhibitBlock;
  walkthrough?: Walkthrough;
}

/** Optional authored fields of a check. */
export interface CheckAuthoring {
  questionType?: QuestionType;
  questionParts?: string[];
  /** Answer key. */
  searchSpace?: string[];
  /** Answer key. */
  answerParts?: string[];
  optionParts?: string[];
  locateIsAnswer?: boolean;
  /** Answer key: strings that must not appear before the verdict. */
  answerTokens?: string[];
}

/** A check in today's short or choice shape, with its id (/^c[1-9]\d?$/). */
export type PlanCheck = SlideCheck & { id: string } & CheckAuthoring;

export interface PlanDetour {
  /** The path topic key the skill belongs to ("PY:T02"). */
  topic: string;
  skill: string;
  /** The id of the point that teaches it. */
  point: string;
}

export interface ClassPlan {
  v: 1;
  title: string;
  summary: string;
  /** 3-35: about 30 for a lecture that leaves material for later. */
  minutes: number;
  /** This lecture's number among its topic's lectures (1-20). Absent on
   * plans stored before lectures existed: lecture 1. */
  part?: number;
  /** False when more lectures of the topic follow. Absent (every plan stored
   * before lectures existed) reads as the topic's last lecture. */
  lastPart?: boolean;
  /** What the topic still needs after this lecture, in teaching order (1-8,
   * each 1-200). Present exactly when `lastPart` is false. */
  later?: string[];
  /** Objective ids supported by prior class evidence and omitted from this
   * class; routing record only, not a permanent mastery claim. */
  priorObjectives?: string[];
  methods: ClassroomMethod[];
  detours?: PlanDetour[];
  /** 3-12, in teaching order. */
  points: PlanPoint[];
  /** 1-16 as written; possibly fewer (even none) after the figure pass. */
  exhibits: PlanExhibit[];
  /** 2-5, each named by exactly one point. */
  checks: PlanCheck[];
}

export interface NormalizeClassPlanOptions {
  /** The class's own path topic key ("PY:T05"); a detour may not name it. */
  topic?: string;
  /** Objective ids available to the class plan, when validating a reply. */
  objectiveIds?: readonly string[];
  /** The last attempt: an exhibit whose block is unusable is left out (and
   * named in `dropped`) instead of failing the plan, and text a board figure's
   * layout lint faults is removed. Default: every fault is hard. */
  final?: boolean;
  /** Reading a plan back after the figure pass: `exhibits` may be empty. */
  stored?: boolean;
}

/** The error normalizeClassPlan throws. `message` names every problem
 * (grouped and capped as a deck's are); `problems` holds each one. */
export interface ClassPlanError extends Error {
  code: "CLASS_PLAN_INVALID";
  problems: string[];
}

/** Rebuilds a plan field by field. Throws one ClassPlanError naming every
 * hard problem. `dropped` is empty unless `options.final` left exhibits out. */
export declare function normalizeClassPlan(
  raw: unknown,
  options?: NormalizeClassPlanOptions,
): { plan: ClassPlan; dropped: string[]; notes: string[] };

/** The soft problems of an accepted plan (a lecture that is not its topic's
 * last planned shorter than `shortLecture` minutes; board layout; numbers a
 * board figure writes that no point using it states), one sentence each. */
export declare function lintClassPlan(plan: ClassPlan): string[];

export interface PlanForTutorOptions {
  /** Says whether a stored photo's bytes are there; a photo whose are not is
   * left out. Absent: every photo with a picture counts as there. */
  hasPicture?: (id: string) => boolean;
}

/** The plan as the compact text the tutor's instructions embed: points in
 * order, exhibits by id, kind, title and digest, checks with answer keys and
 * how to judge an answer. Never SVG markup or image data. Exhibits with
 * nothing to show yet (exhibitReady) are left out. */
export declare function planForTutor(
  plan: ClassPlan,
  options?: PlanForTutorOptions,
): string;

/** True when the exhibit has something to put on screen: an svg that has been
 * drawn, a photo that was found (and whose bytes `hasPicture` confirms), or
 * any other kind. */
export declare function exhibitReady(
  exhibit: PlanExhibit,
  hasPicture?: (id: string) => boolean,
): boolean;

/** The plan without the named exhibits, in the list and in every point. A new
 * plan; other ids are unchanged. */
export declare function dropExhibits(
  plan: ClassPlan,
  ids: readonly string[],
): ClassPlan;

/** One part of an exhibit that can be pointed at by name. */
export interface ExhibitPart {
  /** Local to the exhibit: "L3", "r2c1", "c1", "f2", "f2c3", a board element
   * id or an svg id. The caller prefixes the exhibit id ("x2.L3"). */
  id: string;
  /** One line saying what the part is (at most 80 characters). */
  label: string;
}

/** The nameable parts of an exhibit, in reading order: code lines (L1..,
 * blank lines left out), table columns, rows and cells (c1.., r1.., r1c1..),
 * a steps figure's code lines, frames and cells (L1.., f1.., f1c1..), board
 * element ids, and the ids in a drawn svg (none inside <defs>, none while it
 * is a brief). prose, callout and photo have none. Pure. */
export declare function exhibitParts(exhibit: PlanExhibit): ExhibitPart[];

/** Lookups by id over one plan; undefined (or an empty list) when absent. */
export interface PlanIndex {
  point(id: string): PlanPoint | undefined;
  exhibit(id: string): PlanExhibit | undefined;
  check(id: string): PlanCheck | undefined;
  /** The block of exhibit `id`. */
  block(id: string): ExhibitBlock | undefined;
  /** The one point that asks check `id`. */
  pointOfCheck(id: string): PlanPoint | undefined;
  /** Every point that names exhibit `id`, in teaching order. */
  pointsOfExhibit(id: string): PlanPoint[];
}
export declare function planBlocks(plan: ClassPlan): PlanIndex;

/** The id of a slide made during a class: "y1".."y99". */
export declare const MADE_EXHIBIT_ID: RegExp;

export declare const MADE_EXHIBIT_LIMITS: Readonly<{
  /** The exhibit as written (title, block, facts) as JSON (12,000). */
  bytes: number;
  /** [1, 4]: the statements the slide relies on. */
  facts: readonly [number, number];
  /** The most characters of one fact (400). */
  factChars: number;
  /** [1, 4]: the progress lines the reply leads with. */
  lines: readonly [number, number];
  /** The most characters of one progress line (80). */
  lineChars: number;
  /** The most characters of the whole progress text (400). */
  textChars: number;
}>;

/** One made slide as the model is told it, built from MADE_EXHIBIT_LIMITS and
 * the plan's own block lines. Describes `exhibit` only; the reply wrapper is
 * the contract's to describe. */
export declare const MADE_EXHIBIT_FORMAT: string;

/** One exhibit checked on its own by the plan's rules. */
export interface CheckedExhibit {
  /** A plan id ("x3") or a made one ("y1"), when one was given. */
  id?: string;
  title?: string;
  block: ExhibitBlock;
  /** 1-4 statements of 1-400 characters, when given. */
  facts?: string[];
}

export interface NormalizeExhibitOptions {
  /** The last attempt: text a board figure's layout lint faults is removed. */
  final?: boolean;
  /** Reading one back after the figure pass: the byte cap is not applied. */
  stored?: boolean;
}

/** One exhibit `{id?, title?, block, facts?}` rebuilt by the plan's rules.
 * Throws one ClassPlanError naming every problem. */
export declare function normalizeExhibit(
  raw: unknown,
  options?: NormalizeExhibitOptions,
): CheckedExhibit;

/** What one exhibit holds, in words, cut to `digestChars`: never SVG markup,
 * image data, a photo's search words or a drawing brief. */
export declare function exhibitDigest(
  exhibit: { block: ExhibitBlock },
  hasPicture?: (id: string) => boolean,
): string;

/** Why a written slide's block cannot be taken as written (it already holds
 * `svg` markup or a `picture`: the figure pass supplies those), or
 * undefined. `raw` is the reply's exhibit, before it is read. */
export declare function madeBlockFilled(raw: unknown): string | undefined;

/** The `class-exhibit` request fields the answer-leak check reads. */
export interface ExhibitLeakPayload {
  /** The checks still to be asked: `right` is a choice check's right option
   * text; `answer` its reason, or a short check's key. */
  checksAhead?: readonly { prompt: string; answer: string; right?: string }[];
  point?: { goal?: string; facts?: readonly string[]; example?: unknown };
  planFacts?: readonly { goal?: string; facts?: readonly string[] }[];
}

/** One sentence per check still ahead whose distinctive answer (a choice
 * check's right option, a short check's short key, or a 2+ digit number of
 * either) the slide's title, block or facts state while neither the check's
 * prompt nor the plan's goals and facts do; empty when none. */
export declare function exhibitLeaks(
  exhibit: { title?: string; block: unknown; facts?: readonly string[] },
  payload: ExhibitLeakPayload,
): string[];

/** The soft problems of one exhibit on its own (a board figure's layout, and
 * numbers it writes that neither its title nor `groundingText` states), one
 * sentence each; empty for any other kind. */
export declare function lintExhibit(
  exhibit: { title?: string; block: ExhibitBlock },
  groundingText?: string,
): string[];

/** The soft problem of a made slide's photo brief, one sentence, or none:
 * its shows, alt or caption asks the photo to show a count of three or more
 * parts ("three to five panels", "4 posts") or to be counted, which no found photo can be
 * relied on to show. Empty for any other block. */
export declare function lintMadePhoto(exhibit: {
  block: ExhibitBlock;
}): string[];
