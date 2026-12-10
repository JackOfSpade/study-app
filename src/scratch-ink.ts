/**
 * Draws the scratch board in (docs/CLASSROOM.md, "Drawing on the slides").
 *
 * The board is drawn again whole on every change (src/board-ink.ts makes its
 * nodes, every stroke complete). This takes the fresh drawing and, for each
 * piece of ink that was not on the board before, turns it back into nothing
 * and draws it in along the pen's own timing: element by element in the order
 * the change wrote them, each element's pieces one after another (an outline,
 * its fill wiped in, its words written letter by letter). Ink that was there
 * before stays still, and a piece still being drawn when the next change
 * comes carries on where it was. A board that is only being shown (a class
 * picked up again, a recording moved to a place) and reduced motion show
 * everything whole.
 */
import type { BoardOp } from "../scripts/lib/board-schema.mjs";
import type { ElementInk, InkPiece } from "./board-ink";
import { BOARD_INK, touchedInOrder } from "./board-ink";
import { fullOutline, outlineAt } from "./hand/outline";

export interface ScratchInkDeps {
  reducedMotion(): boolean;
  // Working defaults; tests hand in stand-ins.
  now?(): number;
  frame?(fn: () => void): number;
  cancelFrame?(id: number): void;
}

export interface PlayOptions {
  /** The ids the change touched, in the order it wrote them; elements with
   * new ink that are not listed follow in the board's order. */
  order: readonly string[];
  /** Shown, not drawn: everything appears whole. */
  settled: boolean;
  /** The board was started over (cleared): nothing on it before counts. */
  restart?: boolean;
}

export interface ScratchInk {
  /** The board was drawn (again) under `root`, with this ink. */
  play(
    root: ParentNode,
    elements: readonly ElementInk[],
    options: PlayOptions,
  ): void;
  /** Some ink is still being drawn. */
  drawing(): boolean;
  destroy(): void;
}

/** A board block's ops, or none for anything else. */
function boardOps(block: unknown): BoardOp[] {
  const b = block as { kind?: unknown; change?: { ops?: unknown } } | undefined;
  return b?.kind === "board" && Array.isArray(b.change?.ops)
    ? (b.change.ops as BoardOp[])
    : [];
}

/**
 * How a hand-drawn board drawn again as `block`, after `before`, is played:
 * what the change wrote is the ops past those already on the board, in the
 * order it wrote them; a board whose ops do not go on from the ones before
 * was started over (cleared), so nothing on it before counts.
 */
export function playOptions(
  before: unknown,
  block: unknown,
  settled: boolean,
): PlayOptions {
  const ops = boardOps(block);
  const was = boardOps(before);
  const goesOn =
    was.length <= ops.length &&
    was.every((op, at) => JSON.stringify(op) === JSON.stringify(ops[at]));
  return {
    order: touchedInOrder(ops, goesOn ? was.length : 0),
    settled,
    restart: !goesOn,
  };
}

/** Shows the first `share` (0 to 1) of a node, from the left. */
export function setWipe(node: Element, share: number) {
  const hidden = Math.round((1 - Math.min(1, Math.max(0, share))) * 1000) / 10;
  const style = hidden > 0 ? `clip-path: inset(0 ${hidden}% 0 0)` : "";
  if ((node.getAttribute("style") ?? "") !== style) {
    if (style) node.setAttribute("style", style);
    else node.removeAttribute?.("style");
  }
}

interface Target {
  start: number;
  piece: InkPiece;
  paths: Element[];
  wipes: Element[];
  /** How far in each path was last painted. */
  painted: number[];
}

const middle = ([low, high]: readonly number[]) => (low + high) / 2;

export function createScratchInk(deps: ScratchInkDeps): ScratchInk {
  const now = deps.now ?? (() => performance.now());
  const frame =
    deps.frame ??
    ((fn) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(fn)
        : (setTimeout(fn, 16) as unknown as number));
  const cancelFrame =
    deps.cancelFrame ??
    ((id) =>
      typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame(id)
        : clearTimeout(id as unknown as ReturnType<typeof setTimeout>));

  /** When each piece of ink began, on this clock; -Infinity is whole. */
  let started = new Map<string, number>();
  /** When the last piece queued so far ends. */
  let queueEnd = -Infinity;
  let targets: Target[] = [];
  let frameId: number | undefined;
  let destroyed = false;

  function paint(target: Target, t: number): boolean {
    const local = t - target.start;
    target.piece.strokes.forEach((stroke, at) => {
      const path = target.paths[at];
      if (!path) return;
      const end = stroke.points[stroke.points.length - 1]?.t ?? 0;
      if ((target.painted[at] ?? -Infinity) >= end && local >= end) return;
      const d = local >= end ? fullOutline(stroke) : outlineAt(stroke, local);
      if (path.getAttribute("d") !== d) path.setAttribute("d", d);
      target.painted[at] = local;
    });
    target.piece.wipes.forEach((wipe, at) => {
      const node = target.wipes[at];
      if (!node) return;
      setWipe(
        node,
        local >= wipe.to
          ? 1
          : local <= wipe.from
            ? 0
            : (local - wipe.from) / Math.max(1, wipe.to - wipe.from),
      );
    });
    return local >= target.piece.duration;
  }

  function tick() {
    frameId = undefined;
    if (destroyed) return;
    const t = now();
    targets = targets.filter((target) => !paint(target, t));
    if (targets.length) frameId = frame(tick);
  }

  /** The nodes of one piece of one element, in order. */
  function nodesOf(root: ParentNode, index: number, piece: number) {
    const groups = [...root.querySelectorAll(`[data-board-index="${index}"]`)];
    const all = groups.flatMap((group) => [
      ...group.querySelectorAll(`[data-ink="${piece}"]`),
    ]);
    return {
      paths: all.filter((node) => !node.hasAttribute("data-wipe")),
      wipes: all
        .filter((node) => node.hasAttribute("data-wipe"))
        .sort(
          (a, z) =>
            Number(a.getAttribute("data-wipe")) -
            Number(z.getAttribute("data-wipe")),
        ),
    };
  }

  return {
    play(root, elements, options) {
      if (destroyed) return;
      const t = now();
      const whole = options.settled || deps.reducedMotion();
      if (options.restart) {
        started = new Map();
        queueEnd = -Infinity;
      }
      const rank = new Map(options.order.map((id, at) => [id, at]));
      const ordered = [...elements].sort(
        (a, z) =>
          (rank.get(a.id) ?? Infinity) - (rank.get(z.id) ?? Infinity) ||
          a.index - z.index,
      );
      const next = new Map<string, number>();
      // The queue ends where the ink still on the board ends: ink that was
      // removed or altered while it waited gives its time back, and a board
      // shown whole leaves nothing queued.
      queueEnd = -Infinity;
      if (!whole)
        for (const element of elements)
          for (const piece of element.pieces) {
            const start = started.get(piece.key);
            if (start !== undefined && start !== -Infinity)
              queueEnd = Math.max(queueEnd, start + piece.duration);
          }
      let cursor = Math.max(t, queueEnd);
      let first = queueEnd < t;
      const fresh: Target[] = [];
      for (const element of ordered) {
        let inElement = false;
        element.pieces.forEach((piece, at) => {
          const before = started.get(piece.key);
          let start: number;
          if (whole) start = -Infinity;
          else if (before !== undefined) start = before;
          else {
            // New ink: after whatever is still being drawn, with the pen
            // lifted between pieces and longer between elements.
            if (!first)
              cursor += inElement
                ? middle(BOARD_INK.piecePenUpMs)
                : middle(BOARD_INK.elementPenUpMs);
            first = false;
            start = cursor;
            cursor += piece.duration;
            inElement = true;
          }
          next.set(piece.key, start);
          if (start === -Infinity) return;
          const nodes = nodesOf(root, element.index, at);
          fresh.push({ start, piece, ...nodes, painted: [] });
        });
      }
      started = next;
      if (!whole) queueEnd = Math.max(queueEnd, cursor);
      else queueEnd = -Infinity;
      targets = fresh.filter((target) => !paint(target, t));
      if (targets.length && frameId === undefined) frameId = frame(tick);
      if (!targets.length && frameId !== undefined) {
        cancelFrame(frameId);
        frameId = undefined;
      }
    },
    drawing: () => targets.length > 0,
    destroy() {
      destroyed = true;
      if (frameId !== undefined) cancelFrame(frameId);
      frameId = undefined;
      targets = [];
    },
  };
}
