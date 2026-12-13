export type ReplyTagName =
  | "show"
  | "hide"
  | "covered"
  | "practice"
  | "exchange"
  | "check"
  | "verdict"
  | "mark"
  | "board"
  | "wait"
  | "continue"
  | "end-class"
  | "slide";

export interface ReplyTag {
  name: ReplyTagName;
  attrs: Record<string, string>;
  /** UTF-16 offset into the cleaned sentence text where the tag sat; 0 for a tag reported alone. */
  at: number;
  /** Only on a body tag (`board`, `slide`): the opaque text between the
   * opening and the closing tag, trimmed. */
  body?: string;
}

export type ReplyStreamEvent =
  | { type: "say"; text: string; tags: ReplyTag[] }
  | { type: "tag"; tag: ReplyTag }
  | { type: "unknown"; raw: string };

export interface ParsedTag {
  name: ReplyTagName;
  attrs: Record<string, string>;
  selfClosing: boolean;
}

export const TAG_NAMES: readonly ReplyTagName[];
export const TAG_MAX: number;
export const UNKNOWN_TAG_MAX: number;
export const BOARD_BODY_MAX: number;
export const SLIDE_BODY_MAX: number;
/** The tags written with a body, and the longest body kept for each. */
export const BODY_TAGS: Readonly<Record<"board" | "slide", number>>;
export const RAW_MAX: number;

export function isTagName(name: unknown): name is ReplyTagName;
export function parseTag(raw: string): ParsedTag | null;
export function createReplyStream(options: {
  onEvent: (event: ReplyStreamEvent) => void;
}): { push(delta: string): void; end(): void };
