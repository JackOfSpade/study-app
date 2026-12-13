import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyDelta,
  indexBase,
  readJournal,
  rebuild,
  textDelta,
  writeJournal,
} from "../src/save-journal";

/** A seeded generator, so a failure repeats. */
function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
}
/** Plain, escaped, non-ASCII and surrogate-pair characters. */
const ALPHABET = ["a", "b", "c", " ", '"', "\\", "\n", "é", "漢", "🙂", "𝔘"];
const text = (next: (below: number) => number, length: number) =>
  Array.from({ length }, () => ALPHABET[next(ALPHABET.length)]).join("");
const roundTrip = (base: string, changed: string) => {
  const ops = textDelta(base, indexBase(base), changed, Infinity)!;
  // Through JSON, as stored: a split surrogate pair must survive it.
  assert.equal(applyDelta(base, JSON.parse(JSON.stringify(ops))), changed);
  return ops;
};

test("a delta rebuilds the changed text through random edits", () => {
  const next = random(7);
  let base = text(next, 3000);
  for (let round = 0; round < 300; round++) {
    let changed = base;
    for (let edit = next(6); edit >= 0; edit--) {
      const at = next(changed.length + 1);
      changed =
        changed.slice(0, at) +
        text(next, next(3) ? next(80) : 0) +
        changed.slice(at + (next(3) ? next(80) : 0));
    }
    roundTrip(base, changed);
    base = changed.length > 200 ? changed : text(next, 3000);
  }
  for (const [a, b] of [
    ["", ""],
    ["", "new"],
    ["old", ""],
    ["x".repeat(5000), "x".repeat(9000)],
    [text(next, 100), text(next, 20)],
  ])
    roundTrip(a, b);
});

test("edits to a large text cost their own size, and unrelated text is given up", () => {
  const next = random(11),
    base = text(next, 200_000),
    changed = `${base.slice(0, 70_000)}typed this🙂${base.slice(70_000)}`;
  assert.ok(JSON.stringify(roundTrip(base, changed)).length < 300);
  assert.equal(
    textDelta(base, indexBase(base), text(random(99), 200_000), 10_000),
    undefined,
  );
});

test("a journal rebuilds only on a base it was written against", () => {
  const base = JSON.stringify({ words: "one two three ".repeat(100) }),
    changed = base.replace("three", "four"),
    items = new Map<string, string>();
  const storage = {
    setItem: (key: string, value: string) => void items.set(key, value),
  };
  assert.ok(
    writeJournal(storage, "j", 9, changed, [{ serial: 5, inner: base }]),
  );
  const journal = readJournal(items.get("j")!)!;
  assert.equal(journal.serial, 9);
  assert.equal(rebuild(journal, { serial: 5, inner: base }), changed);
  assert.equal(rebuild(journal, { serial: 6, inner: base }), undefined);
  // Serials can be reused: the check, not the serial, decides.
  assert.equal(
    rebuild(journal, { serial: 5, inner: base.replaceAll("one", "six") }),
    undefined,
  );
  assert.equal(readJournal(items.get("j")!.slice(0, -5)), undefined);
  assert.equal(
    readJournal(items.get("j")!.replace("four", "five")),
    undefined,
    "the envelope's checksum",
  );
});

test("a journal that cannot hold every base keeps the first, and a refused write changes nothing", () => {
  const next = random(3),
    far = text(next, 4000),
    near = text(next, 4000),
    changed = `${near} typed`,
    items = new Map([["j", "the journal before"]]);
  let quota = 100;
  const storage = {
    setItem(key: string, value: string) {
      if (value.length > quota) throw Error("Synthetic quota");
      items.set(key, value);
    },
  };
  const bases = [
    { serial: 1, inner: far },
    { serial: 2, inner: near },
  ];
  assert.equal(writeJournal(storage, "j", 3, changed, bases), false);
  assert.equal(items.get("j"), "the journal before");
  // The first base differs from the record by a stretch of its own text, so
  // its delta is the larger one; the second differs only by " typed".
  const first = {
    serial: 1,
    inner: near.slice(0, 1000) + text(next, 800) + near.slice(1800),
  };
  const second = { serial: 2, inner: near };
  quota = Infinity;
  assert.ok(writeJournal(storage, "j", 3, changed, [first]));
  const firstSize = items.get("j")!.length;
  assert.ok(writeJournal(storage, "j", 3, changed, [first, second]));
  assert.ok(items.get("j")!.length > firstSize);
  assert.ok(writeJournal(storage, "j", 3, changed, [second]));
  assert.ok(items.get("j")!.length < firstSize);
  // Room for the first base's variant alone: it, not the smaller one, stays.
  quota = firstSize;
  assert.ok(writeJournal(storage, "j", 3, changed, [first, second]));
  const journal = readJournal(items.get("j")!)!;
  assert.deepEqual(
    journal.variants.map((v) => v.base),
    [1],
  );
  assert.equal(rebuild(journal, first), changed);
  assert.equal(rebuild(journal, second), undefined);
});

test("a journal of a five-million-character record is quick enough for closing a page", (t) => {
  const next = random(5);
  // Record-like JSON: repeated field names around differing words.
  const entries: unknown[] = [];
  for (let size = 0; size < 5_000_000; size += 165)
    entries.push({
      id: `entry-${entries.length}`,
      author: "Terminal AI",
      kind: "tutor",
      text: Array.from({ length: 20 }, () => next(1e6).toString(36)).join(" "),
    });
  const base = JSON.stringify({ seq: 1, entries });
  const changed = JSON.stringify({
    seq: 2,
    entries: entries.map((e, i) =>
      i % 997 ? e : { ...(e as object), text: "typed just before closing 🙂" },
    ),
  });
  let written = "";
  const storage = {
    setItem: (_key: string, value: string) => void (written = value),
  };
  const timed = (serial: number) => {
    const from = performance.now();
    assert.ok(
      writeJournal(storage, "j", serial, changed, [{ serial: 1, inner: base }]),
    );
    return Math.round(performance.now() - from);
  };
  const cold = timed(2),
    warm = timed(3);
  t.diagnostic(
    `${base.length} characters: ${cold} ms indexing the base, ${warm} ms after; journal ${written.length}`,
  );
  assert.equal(
    rebuild(readJournal(written)!, { serial: 1, inner: base }),
    changed,
  );
  assert.ok(written.length < 20_000);
  // Generous, for a loaded machine: tens of milliseconds in practice.
  assert.ok(cold < 1500 && warm < 1000);
});
