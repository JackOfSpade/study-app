import assert from "node:assert/strict";
import test from "node:test";
import { parseSvg, safeSvg, svgText } from "../scripts/lib/svg-safe.mjs";

// A seeded invariant fuzz of the SVG gate, in the shape of Interview Helper's
// persona-e2e probe: many deterministic draws, each invariant counted in its
// own bucket with at most five examples, so a rare bad input is reproduced
// from its seed and index. The allow-lists below are copied from
// scripts/lib/svg-safe.mjs on purpose: the test must fail if the gate's list
// ever grows without a decision.

const ELEMENTS = new Set(
  [
    "svg g rect circle ellipse line polyline polygon path text tspan defs marker linearGradient stop title desc".split(
      " ",
    ),
  ].flat(),
);
const ATTRIBUTES = new Set(
  (
    "x y x1 y1 x2 y2 cx cy r rx ry width height d points transform viewBox xmlns " +
    "fill stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin " +
    "opacity fill-opacity stroke-opacity font-size font-family font-weight " +
    "text-anchor dominant-baseline id marker-start marker-end marker-mid " +
    "markerWidth markerHeight refX refY orient offset stop-color stop-opacity " +
    "gradientUnits preserveAspectRatio dx dy rotate"
  ).split(" "),
);

/** mulberry32: a small, fixed, well-spread 32-bit generator. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rand = () => number;
const pick = <T>(rand: Rand, list: readonly T[]): T =>
  list[Math.floor(rand() * list.length)];
const int = (rand: Rand, max: number) => Math.floor(rand() * max);

const VALID = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><defs><marker id="a" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L5 3L0 6z" fill="#333"/></marker></defs><line x1="0" y1="0" x2="10" y2="10" stroke="#333" marker-end="url(#a)"/><text x="5" y="20" font-size="14">Egress</text></svg>',
  '<svg viewBox="0 0 100 60"><rect x="1" y="1" width="98" height="58" rx="4" fill="none" stroke="black"/><circle cx="20" cy="30" r="8" fill="#e00"/><ellipse cx="60" cy="30" rx="12" ry="6"/><polygon points="80,10 90,30 70,30"/></svg>',
  '<svg viewBox="0 0 10 10"><title>Plot</title><desc>Two points</desc><g transform="translate(1 1)"><polyline points="0,0 5,5 9,2" fill="none" stroke="gray"/><text x="1" y="9" text-anchor="middle"><tspan>a &amp; b</tspan><tspan dy="2">&lt;c&gt;</tspan></text></g></svg>',
  '<svg viewBox="0 0 4 4"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000" stop-opacity="0.5"/></linearGradient></defs><rect width="4" height="4" fill="url(#g)"/></svg>',
];

const HOSTILE_TAGS = [
  "<script>alert(1)</script>",
  "<SCRIPT>alert(1)</SCRIPT>",
  "<style>rect{fill:red}</style>",
  "<foreignObject><div>x</div></foreignObject>",
  '<image href="https://x.example/a.png"/>',
  '<use href="#a"/>',
  '<a href="javascript:alert(1)">x</a>',
  '<iframe src="x"></iframe>',
  "<![CDATA[ <script>x</script> ]]>",
  "<!-- comment -->",
  "<!DOCTYPE svg [<!ENTITY x SYSTEM 'file:///etc/passwd'>]>",
  "<?xml-stylesheet href='x.css'?>",
  '<animate attributeName="x" to="9"/>',
  '<set attributeName="href" to="javascript:x"/>',
  '<RECT x="1" y="1" width="2" height="2"/>',
  '<Rect x="1" y="1" width="2" height="2"/>',
  '<svg:rect x="1"/>',
  '<rect x="1" y="1" width="2" height="2"/>',
  "<g>",
  "</g>",
  "</svg>",
  "<svg viewBox='0 0 1 1'>",
  "<",
  "<<rect/>",
];
const HOSTILE_ATTRS = [
  ' onload="x()"',
  " onclick='x()'",
  ' ONERROR = "x()"',
  ' href="https://x.example"',
  ' xlink:href="#a"',
  ' xlink:href="javascript:x"',
  ' style="fill:url(https://x.example/a)"',
  ' class="a"',
  ' fill="url(https://x.example/a.svg#b)"',
  ' fill="url( #a )"',
  ' fill="URL(#a)"',
  " fill=\"url('#a')\"",
  ' fill="url(data:image/svg+xml;base64,AAAA)"',
  ' fill="javascript:x"',
  ' stroke="JaVaScRiPt:x"',
  " fill=red",
  ' fill="a"b"',
  " fill='\"'",
  ' fill=""',
  ' x="1" x="2"',
  ' d="M0 0 L9 9 <script>"',
  ' font-family="a&amp;b"',
  ' fill="&#117;rl(https://x.example/a)"',
  ' fill="&#x75;rl(https://x.example/a)"',
  ' fill="&#106;avascript&#58;x"',
  ' fill="&bogus;"',
  ' fill="&"',
  ' fill="&#0;"',
  ' fill="&#x110000;"',
  ' fill="&#xD800;"',
  ' id="‮"',
  ' fill="\u0000"',
  ' data-x="1"',
  ' is="x"',
];
const TEXTS = [
  "&lt;script&gt;",
  "&amp;amp;",
  "&#60;b&#62;",
  "&#x3C;",
  "&nbsp;",
  "&",
  "&#128512;",
  "‮evil",
  "é ​﻿",
  "𝒳𝒴",
  "javascript:alert(1)",
  "url(https://x.example)",
  "]]>",
  "'\"",
  "\n\t ",
];

/** One random edit of a figure's source. */
function mutate(rand: Rand, source: string): string {
  const at = () => int(rand, source.length + 1);
  const tagEnds = [...source.matchAll(/>/g)].map((m) => m.index! + 1);
  const tagStarts = [...source.matchAll(/<[A-Za-z]/g)].map((m) => m.index!);
  switch (int(rand, 14)) {
    case 0: {
      // A hostile tag after a random tag end.
      const i = tagEnds.length ? pick(rand, tagEnds) : at();
      return source.slice(0, i) + pick(rand, HOSTILE_TAGS) + source.slice(i);
    }
    case 1: {
      // A hostile attribute inside a random opening tag.
      if (!tagStarts.length) return source;
      const start = pick(rand, tagStarts);
      const name = /^<[A-Za-z][\w:-]*/.exec(source.slice(start))![0];
      const i = start + name.length;
      return source.slice(0, i) + pick(rand, HOSTILE_ATTRS) + source.slice(i);
    }
    case 2: {
      // Hostile text in place of the content of a random tag.
      const i = tagEnds.length ? pick(rand, tagEnds) : at();
      return source.slice(0, i) + pick(rand, TEXTS) + source.slice(i);
    }
    case 3: {
      // Delete a slice.
      const a = at();
      const b = Math.min(source.length, a + 1 + int(rand, 12));
      return source.slice(0, a) + source.slice(b);
    }
    case 4: {
      // Duplicate a slice.
      const a = at();
      const b = Math.min(source.length, a + 1 + int(rand, 40));
      return source.slice(0, b) + source.slice(a, b) + source.slice(b);
    }
    case 5:
      // Flip the case of one tag name.
      return source.replace(/<\/?([A-Za-z]+)/, (m, name: string, offset) =>
        offset === 0 || rand() < 0.5 ? m : m.replace(name, name.toUpperCase()),
      );
    case 6:
      // Swap one quote character.
      return source.replace(/["']/, (q) => (q === '"' ? "'" : '"'));
    case 7: {
      // Break the nesting: remove or reinsert a close tag.
      const closes = [...source.matchAll(/<\/[A-Za-z]+>/g)];
      if (!closes.length) return source;
      const c = pick(rand, closes);
      return rand() < 0.5
        ? source.slice(0, c.index) + source.slice(c.index! + c[0].length)
        : source.slice(0, at()) + c[0] + source.slice(at());
    }
    case 8: {
      // A nested-quote value.
      const v = pick(rand, ["a'b", 'a"b', "'\"'", '"\'"', '\\"', "`"]);
      return source.replace(/="[^"]*"/, `="${v}"`);
    }
    case 9:
      // Pad with whitespace or a declaration around the document.
      return pick(rand, [
        `<?xml version="1.0"?>\n${source}`,
        `  \n${source}\t `,
        `${source}\n<!-- x -->`,
        `<!-- x -->${source}`,
        `${source}${source}`,
      ]);
    case 10: {
      // Replace a viewBox.
      return source.replace(
        /viewBox="[^"]*"/,
        pick(rand, [
          'viewBox="0 0 0 0"',
          'viewBox="0 0 -1 5"',
          'viewBox="a b c d"',
          'viewBox="0 0 1e400 1"',
          'viewBox="0,0,10,10"',
          'viewBox="0 0 10"',
          "",
        ]),
      );
    }
    case 11:
      // Insert a random character, including a lone surrogate or controls.
      return (
        source.slice(0, at()) +
        pick(rand, [
          "\u0000",
          "\ud800",
          "\u0085",
          "<",
          ">",
          "&",
          '"',
          "'",
          "\\",
        ]) +
        source.slice(at())
      );
    case 12:
      // Deep nesting.
      return source.replace(
        /<svg([^>]*)>/,
        (_m, a: string) =>
          `<svg${a}>${"<g>".repeat(5 + int(rand, 20))}${"</g>".repeat(5 + int(rand, 20))}`,
      );
    default:
      // Truncate before the final close tag.
      return source.slice(0, Math.max(1, source.length - int(rand, 30)));
  }
}

function generate(rand: Rand): string {
  let source = pick(rand, VALID);
  const edits = 1 + int(rand, 4);
  for (let i = 0; i < edits; i++) source = mutate(rand, source);
  return source;
}

type Node = NonNullable<ReturnType<typeof parseSvg>>;

function* walk(node: Node | string): Generator<Node> {
  if (typeof node === "string") return;
  yield node;
  for (const child of node.children) yield* walk(child as Node);
}

/** An attribute value naming an external resource or a script. */
const externalUrl = (value: string) =>
  [...value.matchAll(/url\(\s*([^)]*)\)/giu)].some(
    (m) => !m[1].replace(/["'\s]/gu, "").startsWith("#"),
  );

class Buckets {
  counts = new Map<string, number>();
  examples = new Map<string, string[]>();
  note(name: string, input: string) {
    this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
    const list = this.examples.get(name) ?? [];
    if (list.length < 5) list.push(JSON.stringify(input.slice(0, 400)));
    this.examples.set(name, list);
  }
  report(name: string) {
    return `${name}: ${this.counts.get(name) ?? 0} violation(s); e.g. ${(this.examples.get(name) ?? []).join(" | ")}`;
  }
}

/** Runs every invariant on one input and records violations by name. */
function check(input: string, buckets: Buckets) {
  let safe: string | null;
  try {
    safe = safeSvg(input);
  } catch (error) {
    buckets.note(`safeSvg threw ${String(error).slice(0, 60)}`, input);
    return { accepted: false };
  }
  try {
    parseSvg(input);
    svgText(input);
  } catch (error) {
    buckets.note(`parseSvg/svgText threw ${String(error).slice(0, 60)}`, input);
  }
  if (safe === null) return { accepted: false };
  if (typeof safe !== "string")
    buckets.note("safeSvg returned a non-string", input);
  let tree: Node | null = null;
  try {
    tree = parseSvg(safe);
  } catch {
    /* counted above */
  }
  if (tree === null) {
    buckets.note("accepted source does not parse", input);
    return { accepted: true };
  }
  const bucket = (name: string) => buckets.note(name, input);
  for (const node of walk(tree)) {
    if (!ELEMENTS.has(node.tag)) bucket(`tag outside the list: ${node.tag}`);
    for (const [name, value] of Object.entries(node.attrs)) {
      if (!ATTRIBUTES.has(name)) bucket(`attribute outside the list: ${name}`);
      if (/javascript:/iu.test(value))
        bucket("javascript: in an attribute value");
      if (externalUrl(value)) bucket("url( with a non-# target in a value");
      if (/[<>"]/u.test(value) && name !== "font-family")
        bucket("markup character in a value");
    }
  }
  if (safeSvg(safe) !== safe) bucket("safeSvg is not idempotent");
  return { accepted: true };
}

const SEEDS = [1, 2, 3, 20261207];
const DRAWS = 1500;
/** Violations of these two invariants are the known bug at the end of this
 * file: reported by their own todo test, not by the main one. */
const KNOWN: string[] = [];

const runs = new Map<number, { buckets: Buckets; accepted: number }>();
function run(seed: number) {
  const cached = runs.get(seed);
  if (cached) return cached;
  const rand = prng(seed);
  const buckets = new Buckets();
  let accepted = 0;
  for (let i = 0; i < DRAWS; i++)
    if (check(generate(rand), buckets).accepted) accepted++;
  const result = { buckets, accepted };
  runs.set(seed, result);
  return result;
}

for (const seed of SEEDS) {
  test(`svg fuzz: ${DRAWS} draws keep every invariant (seed ${seed})`, () => {
    const { buckets, accepted } = run(seed);
    const failures = [...buckets.counts.keys()]
      .filter((name) => !KNOWN.includes(name))
      .map((name) => buckets.report(name));
    assert.deepEqual(failures, [], `seed ${seed}`);
    // The fuzz must reach both outcomes, or it tests nothing.
    assert.ok(accepted > DRAWS * 0.02, `only ${accepted} accepted`);
    assert.ok(accepted < DRAWS * 0.98, `${accepted} accepted: too mild`);
  });

  test(`svg fuzz: no entity-smuggled url( or javascript: in a value (seed ${seed})`, () => {
    const { buckets } = run(seed);
    const failures = KNOWN.filter((name) => buckets.counts.has(name)).map(
      (name) => buckets.report(name),
    );
    assert.deepEqual(failures, []);
  });
}

test("svg fuzz: the unmutated figures are accepted and stable", () => {
  for (const source of VALID) {
    assert.equal(safeSvg(source), source);
    assert.equal(safeSvg(safeSvg(source)), source);
    assert.notEqual(parseSvg(source), null);
  }
});

test("svg fuzz: non-string input never throws and is refused", () => {
  const odd: unknown[] = [
    undefined,
    null,
    0,
    NaN,
    {},
    [],
    ["<svg/>"],
    true,
    () => "<svg/>",
    Symbol.iterator,
    { toString: () => VALID[0] },
  ];
  for (const value of odd) assert.equal(safeSvg(value), null);
});

test("svg fuzz: size and structure limits hold at the edges", () => {
  const box = 'viewBox="0 0 1 1"';
  const nest = (n: number) =>
    `<svg ${box}>${"<g>".repeat(n)}${"</g>".repeat(n)}</svg>`;
  assert.notEqual(safeSvg(nest(10)), null);
  assert.equal(safeSvg(nest(40)), null, "too deep");
  const many = (n: number) => `<svg ${box}>${"<g/>".repeat(n)}</svg>`;
  assert.notEqual(safeSvg(many(100)), null);
  assert.equal(safeSvg(many(700)), null, "too many nodes");
  const long = `<svg ${box}><text>${"a".repeat(16000)}</text></svg>`;
  assert.equal(safeSvg(long), null, "over the size cap");
});

// Found by this fuzz. checked() looks for `url(` and `javascript:` in the raw
// source, but attribute values are entity-decoded afterwards, so a numeric
// reference spells them past the check, and VALUE_CHARS allows ( ) : / in a
// value. The decoded tree then carries an external paint server reference.
const ENCODED = [
  '<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="&#117;rl(https://x.example/a.svg#b)"/></svg>',
  '<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="&#x75;rl(https://x.example/a.svg#b)"/></svg>',
];
for (const [index, source] of ENCODED.entries()) {
  test(`svg fuzz: an entity-encoded url( to another host is refused (case ${index})`, () => {
    const tree = safeSvg(source) === null ? null : parseSvg(source);
    const leaked =
      tree !== null &&
      [...walk(tree)].some((node) =>
        Object.values(node.attrs).some((value) => externalUrl(value)),
      );
    assert.equal(leaked, false);
  });
}
