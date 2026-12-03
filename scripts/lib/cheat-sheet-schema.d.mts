/**
 * A cheat sheet is data, never markup: the model returns this document and
 * trusted app code draws it. See docs/LEARNING_PATH.md, "Cheat sheets".
 */
export interface CheatSheetPattern {
  name: string;
  whenToUse: string;
  sketch?: string;
}
export interface CheatSheetMistake {
  was: string;
  rule: string;
}
export interface CheatSheetCompare {
  a: string;
  b: string;
  howToTell: string;
}
export interface CheatSheet {
  title: string;
  keyIdeas: string[];
  patterns: CheatSheetPattern[];
  mistakes: CheatSheetMistake[];
  compare?: CheatSheetCompare[];
}

export declare const CHEAT_SHEET_LIMITS: Readonly<{
  title: number;
  text: number;
  sketch: number;
  keyIdeas: readonly [number, number];
  patterns: number;
  mistakes: number;
  compare: number;
}>;

/** Rebuilds a sheet field by field. Throws with a reason the model can act on. */
export declare function normalizeSheet(value: unknown): CheatSheet;

/** Validates a whole cheat-sheet answer, {requestId, sheet}, against its
 * request and returns the rebuilt answer. */
export declare function normalizeCheatSheet(
  answer: unknown,
  payload: unknown,
): { requestId: string; sheet: CheatSheet };

export declare const CHEAT_SHEET_POLICY: string;
