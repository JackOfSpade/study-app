/**
 * The whiteboard as the question record keeps it (docs/BOARD.md, "Stored
 * data"): the question's own figure is version 0, the tutor's changes follow
 * from version 1, and a learner drawing is a message attachment drawn over one
 * version. Pure functions over an encounter; nothing here touches the DOM.
 */
import {
  describeDrawing,
  normalizeChange,
  normalizeDrawing,
  sceneAt,
} from "../scripts/lib/board-schema.mjs";
import type {
  BoardChangeRecord,
  BoardDrawing,
  BoardElement,
} from "../scripts/lib/board-schema.mjs";
import { stagedParts } from "../scripts/lib/question-parts.mjs";
import type { Encounter } from "./model";
import { openPart, openPartSince } from "./question-parts";

type Board = Pick<Encounter, "problem" | "board">;

/** Every board change in order: the question's figure (version 0), then the
 * tutor's changes. */
export function boardRecords(e: Board): BoardChangeRecord[] {
  const figure = e.problem?.board;
  return [
    ...(figure
      ? [
          {
            version: 0,
            source: "question" as const,
            ...(figure.summary !== undefined
              ? { summary: figure.summary }
              : {}),
            ops: figure.ops,
          },
        ]
      : []),
    ...(e.board?.changes ?? []),
  ];
}

/** The latest board version, or -1 when nothing was ever drawn. */
export function boardVersion(e: Board): number {
  return boardRecords(e).reduce((v, r) => Math.max(v, r.version), -1);
}

/** The elements on the board at a version (the latest by default). */
export function currentBoard(e: Board, version?: number): BoardElement[] {
  return sceneAt(boardRecords(e), version);
}

/** What a tutor request carries: the board's version and its elements. */
export function boardPayload(e: Board) {
  return { version: boardVersion(e), elements: currentBoard(e) };
}

/** Validate a tutor's board change against the board as it stands and record
 * it as the next version. A change with problems is not recorded. */
export function applyTutorBoard(
  e: Board,
  raw: unknown,
  messageId: string,
): { applied: boolean; problems: string[] } {
  const { change, problems } = normalizeChange(raw, currentBoard(e), {
    author: "tutor",
  });
  if (!change || problems.length) return { applied: false, problems };
  const version = Math.max(boardVersion(e) + 1, 1);
  (e.board ??= { changes: [] }).changes.push({
    version,
    source: "tutor",
    messageId,
    ...(change.summary !== undefined ? { summary: change.summary } : {}),
    ops: change.ops,
  });
  return { applied: true, problems: [] };
}

/** Validate a learner's drawing against the board it was drawn over. The app,
 * not the drawing, says which version that is. */
export function prepareDrawing(
  e: Board,
  raw: unknown,
): { drawing?: BoardDrawing; text?: string; problems: string[] } {
  const board = currentBoard(e);
  const { drawing, problems } = normalizeDrawing(raw, board);
  if (!drawing || problems.length) return { problems };
  const based = { ...drawing, base: boardVersion(e) };
  return {
    drawing: based,
    text: describeDrawing(based, board),
    problems: [],
  };
}

type Answering = Pick<Encounter, "problem" | "partsDone" | "state" | "tutor">;

/** Whether the open part (1 for a question shown whole) must be answered
 * with a drawing and the question is still open. */
export function drawingRequired(e: Omit<Answering, "tutor">): boolean {
  if (e.state === "consumed") return false;
  const part = openPart(e)?.part ?? 1;
  return e.problem?.drawingParts?.includes(part) === true;
}

/** Whether a learner message written with the open part on screen carries a
 * drawing. */
export function partHasDrawing(
  e: Pick<Answering, "problem" | "partsDone" | "tutor">,
): boolean {
  const since = openPartSince(e);
  return e.tutor.some(
    (m) =>
      m.kind === "human" &&
      m.drawing !== undefined &&
      (since === undefined || m.seq > since),
  );
}

/** For each part that must be answered with a drawing, whether a learner
 * message written with that part on screen carries one, among `messages`
 * (the conversation up to an assessment's cutoff). Undefined when no part
 * asks for a drawing. Part n's messages follow partsDone[n-2] up to and
 * including partsDone[n-1]; a question shown whole is part 1. */
export function drawingAnswers(
  e: Pick<Answering, "problem" | "partsDone">,
  messages: Answering["tutor"],
): { part: number; drawn: boolean }[] | undefined {
  const parts = e.problem?.drawingParts;
  if (!parts?.length) return undefined;
  const ends = stagedParts(e.problem) ? (e.partsDone ?? []) : [];
  return parts.map((part) => {
    const after = ends[part - 2];
    const until = ends[part - 1];
    return {
      part,
      drawn: messages.some(
        (m) =>
          m.kind === "human" &&
          m.drawing !== undefined &&
          (after === undefined || m.seq > after) &&
          (until === undefined || m.seq <= until),
      ),
    };
  });
}

/** A message's text for the history: the words, then the drawing's description. */
export function historyText(text: string, drawingText?: string): string {
  if (!drawingText) return text;
  const drawn = `[Drawing]\n${drawingText}`;
  return text.trim() ? `${text}\n\n${drawn}` : drawn;
}
