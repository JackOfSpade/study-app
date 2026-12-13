/**
 * The close-time copy of a save too large for localStorage: only what differs
 * from a save that IndexedDB holds or is being given (src/persistence.ts). A
 * journal is a sealed envelope (hash.ts) of `SaveJournal` in its own
 * localStorage key, and it rebuilds the record's JSON exactly or not at all.
 */
import { fnv1a, openEnvelope, sealEnvelope } from "./hash";
import { isRecord } from "./records";

/** A run copied from the base, or text of its own. */
export type DeltaOp = [offset: number, length: number] | string;

/** A save a journal may be applied to: its serial and its record JSON. */
export interface JournalBase {
  serial: number;
  inner: string;
}

export interface SaveJournal {
  serial: number;
  /** Of the rebuilt record JSON, so a wrong base is never taken. */
  check: { length: number; hash: number };
  variants: { base: number; delta: DeltaOp[] }[];
}

/** The base is indexed every BLOCK characters; a copied run is at least that. */
const BLOCK = 32;
const CHUNK = 4096;
/** Past this much new text a delta is given up: the base is unrelated (an
 * import), and finding that out must not stall the page. */
export const LITERAL_BUDGET = 1_000_000;

export type BlockIndex = Map<string, number>;

export function indexBase(base: string): BlockIndex {
  const index: BlockIndex = new Map();
  // Backwards, so that a repeated block keeps its earliest, longest run.
  for (
    let at = base.length - (base.length % BLOCK) - BLOCK;
    at >= 0;
    at -= BLOCK
  )
    index.set(base.slice(at, at + BLOCK), at);
  return index;
}

/** How far `a` from `i` and `b` from `j` read the same. */
function matching(a: string, i: number, b: string, j: number) {
  const most = Math.min(a.length - i, b.length - j);
  let n = 0;
  // Whole chunks first: comparing slices is far quicker than a character loop.
  while (
    n + CHUNK <= most &&
    a.slice(i + n, i + n + CHUNK) === b.slice(j + n, j + n + CHUNK)
  )
    n += CHUNK;
  while (n < most && a.charCodeAt(i + n) === b.charCodeAt(j + n)) n++;
  return n;
}

/** What turns `base` into `next`, or undefined past `budget` of new text.
 * Offsets and lengths count UTF-16 code units. */
export function textDelta(
  base: string,
  index: BlockIndex,
  next: string,
  budget = LITERAL_BUDGET,
): DeltaOp[] | undefined {
  const ops: DeltaOp[] = [];
  let at = 0,
    /** Where the text not yet written out begins. */
    pending = 0,
    written = 0;
  while (at + BLOCK <= next.length) {
    const found = index.get(next.slice(at, at + BLOCK));
    if (found === undefined) {
      if (written + ++at - pending > budget) return undefined;
      continue;
    }
    let start = at,
      offset = found;
    while (
      start > pending &&
      offset > 0 &&
      next.charCodeAt(start - 1) === base.charCodeAt(offset - 1)
    ) {
      start--;
      offset--;
    }
    const length =
      at - start + BLOCK + matching(next, at + BLOCK, base, found + BLOCK);
    if (start > pending) {
      ops.push(next.slice(pending, start));
      written += start - pending;
    }
    ops.push([offset, length]);
    at = pending = start + length;
  }
  if (next.length > pending) {
    ops.push(next.slice(pending));
    written += next.length - pending;
  }
  return written > budget ? undefined : ops;
}

export function applyDelta(base: string, ops: DeltaOp[]) {
  return ops
    .map((op) =>
      typeof op === "string" ? op : base.slice(op[0], op[0] + op[1]),
    )
    .join("");
}

/** The bases' block indexes, kept by serial: a save in flight at one journal
 * is the committed one at the next, and is not indexed twice. */
let indexes = new Map<number, { inner: string; index: BlockIndex }>();

/**
 * Write the journal of save `serial` against each of `bases`, or against the
 * the first that produced a delta when they do not all fit (callers pass the
 * save IndexedDB holds first, as the base most sure to survive). False when nothing
 * could be written; a journal already in `key` then stays as it was.
 */
export function writeJournal(
  storage: Pick<Storage, "setItem">,
  key: string,
  serial: number,
  inner: string,
  bases: JournalBase[],
) {
  const kept: typeof indexes = new Map(),
    variants: SaveJournal["variants"] = [];
  for (const base of bases) {
    if (kept.has(base.serial)) continue;
    let entry = indexes.get(base.serial);
    if (entry?.inner !== base.inner)
      entry = { inner: base.inner, index: indexBase(base.inner) };
    kept.set(base.serial, entry);
    const delta = textDelta(base.inner, entry.index, inner);
    if (delta) variants.push({ base: base.serial, delta });
  }
  indexes = kept;
  if (!variants.length) return false;
  const check = { length: inner.length, hash: fnv1a(inner) };
  const put = (chosen: SaveJournal["variants"]) => {
    try {
      storage.setItem(
        key,
        sealEnvelope(
          JSON.stringify({
            serial,
            check,
            variants: chosen,
          } satisfies SaveJournal),
        ),
      );
      return true;
    } catch {
      return false;
    }
  };
  if (put(variants)) return true;
  if (variants.length < 2) return false;
  // The first base is the one IndexedDB holds, which outlasts a page that dies
  // with a later, smaller base's write unfinished.
  return put([variants[0]]);
}

/** A stored journal, or undefined when it is damaged. */
export function readJournal(text: string): SaveJournal | undefined {
  try {
    const payload = openEnvelope(text);
    if (payload === undefined) return undefined;
    const value: unknown = JSON.parse(payload);
    return isRecord(value) &&
      Number.isSafeInteger(value.serial) &&
      isRecord(value.check) &&
      Array.isArray(value.variants)
      ? (value as unknown as SaveJournal)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The journal's record JSON rebuilt on this base, if it is one of the bases
 * it was written against and the result passes the journal's check. */
export function rebuild(journal: SaveJournal, base: JournalBase) {
  for (const variant of journal.variants) {
    if (variant?.base !== base.serial) continue;
    try {
      const inner = applyDelta(base.inner, variant.delta);
      if (
        inner.length === journal.check.length &&
        fnv1a(inner) === journal.check.hash
      )
        return inner;
    } catch {}
  }
  return undefined;
}
