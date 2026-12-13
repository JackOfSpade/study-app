import assert from "node:assert/strict";
import test from "node:test";
import {
  BOARD_BODY_MAX,
  BODY_TAGS,
  RAW_MAX,
  SLIDE_BODY_MAX,
  TAG_MAX,
  TAG_NAMES,
  UNKNOWN_TAG_MAX,
  createReplyStream,
  isTagName,
  parseTag,
} from "../scripts/lib/reply-stream.mjs";

function run(chunks) {
  const events = [];
  const stream = createReplyStream({ onEvent: (event) => events.push(event) });
  for (const chunk of chunks) stream.push(chunk);
  stream.end();
  return events;
}

/** A small seeded generator (mulberry32), so a failing split can be reproduced from its seed. */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function randomChunks(input, seed) {
  const next = seeded(seed);
  const chunks = [];
  for (let at = 0; at < input.length;) {
    const size = 1 + Math.floor(next() * 9);
    chunks.push(input.slice(at, at + size));
    at += size;
  }
  return chunks;
}

/** The events for an input, after checking that every way of cutting it into deltas gives the same ones. */
function parse(input) {
  const whole = run([input]);
  assert.deepEqual(run([...input]), whole, "one character at a time");
  // Array.from would keep surrogate pairs together; the stream may be cut inside one.
  assert.deepEqual(run(input.split("")), whole, "one UTF-16 unit at a time");
  for (let seed = 1; seed <= 25; seed += 1)
    assert.deepEqual(
      run(randomChunks(input, seed)),
      whole,
      `random chunks, seed ${seed}`,
    );
  return whole;
}

const say = (text, tags = []) => ({ type: "say", text, tags });
const tag = (name, attrs = {}, at = 0, body) => ({
  name,
  attrs,
  at,
  ...(body === undefined ? {} : { body }),
});
const texts = (events) =>
  events.filter((event) => event.type === "say").map((event) => event.text);

test("the tag list is the plan's", () => {
  assert.deepEqual(TAG_NAMES, [
    "show",
    "hide",
    "covered",
    "practice",
    "exchange",
    "check",
    "verdict",
    "mark",
    "board",
    "wait",
    "continue",
    "end-class",
    "slide",
  ]);
  assert.equal(isTagName("end-class"), true);
  assert.equal(isTagName("slide"), true);
  assert.equal(isTagName("speaker"), false);
  assert.equal(isTagName(undefined), false);
});

test("parseTag reads names and double-quoted attributes", () => {
  assert.deepEqual(parseTag('<show id="x1"/>'), {
    name: "show",
    attrs: { id: "x1" },
    selfClosing: true,
  });
  assert.deepEqual(parseTag('<verdict check="c2"  value = "partly" />'), {
    name: "verdict",
    attrs: { check: "c2", value: "partly" },
    selfClosing: true,
  });
  assert.deepEqual(parseTag("<continue/>"), {
    name: "continue",
    attrs: {},
    selfClosing: true,
  });
  assert.deepEqual(parseTag("<board>"), {
    name: "board",
    attrs: {},
    selfClosing: false,
  });
  assert.deepEqual(parseTag('<Show ID="x1"/>')?.attrs, { id: "x1" });
  assert.deepEqual(
    parseTag(
      '<mark kind="label" text="a &lt; b &amp;&amp; &quot;c&quot; > d" id="1" id="2"/>',
    )?.attrs,
    { kind: "label", text: 'a < b && "c" > d', id: "1" },
  );
  for (const bad of [
    '<speaker id="B"/>',
    "<show id='x1'/>",
    "<show id=x1/>",
    "<wait statement/>",
    "</board>",
    "show",
    '<show id="x1"',
    "",
  ])
    assert.equal(parseTag(bad), null, bad);
});

test("sentences are split on full stops, question marks and exclamation marks", () => {
  assert.deepEqual(parse("Hello there. How are you? Fine! Next one"), [
    say("Hello there."),
    say("How are you?"),
    say("Fine!"),
    say("Next one"),
  ]);
});

test("a sentence is emitted as soon as the start of the next thing is seen", () => {
  const events = [];
  const stream = createReplyStream({ onEvent: (event) => events.push(event) });
  stream.push("A stack is last in, first out.");
  assert.deepEqual(events, [], "the full stop could still be a decimal point");
  stream.push(" ");
  assert.deepEqual(events, [], "the next word could still be lower-case");
  stream.push("T");
  assert.deepEqual(texts(events), ["A stack is last in, first out."]);
  stream.push("hink of plates. What comes off first?");
  assert.equal(events.length, 2);
  stream.push(" ");
  assert.equal(events.length, 2, "the next word could still be lower-case");
  stream.push("Take your time. <");
  assert.equal(events.length, 3, "what follows may be a tag that closes it");
  stream.push("board");
  assert.equal(events.length, 3);
  stream.push(">");
  assert.equal(
    events.length,
    4,
    "a board's opening lets the sentence before it go, before its body",
  );
  stream.push("[");
  stream.end();
  assert.deepEqual(events.at(-1), { type: "unknown", raw: "<board>[" });
});

test("a question or exclamation mark inside a sentence does not split it", () => {
  assert.deepEqual(texts(parse("So 5! is 120. Next.")), [
    "So 5! is 120.",
    "Next.",
  ]);
  assert.deepEqual(texts(parse("n! grows fast. What? no way. OK?! Sure.")), [
    "n! grows fast.",
    "What? no way.",
    "OK?!",
    "Sure.",
  ]);
});

test("decimals, versions and code-like tokens do not split a sentence", () => {
  assert.deepEqual(texts(parse("It grew 3.5 percent. Then it fell.")), [
    "It grew 3.5 percent.",
    "Then it fell.",
  ]);
  assert.deepEqual(texts(run(["Version 3.", "5 is out. Next"])), [
    "Version 3.5 is out.",
    "Next",
  ]);
  assert.deepEqual(
    texts(
      parse(
        "Calling list.pop(0) costs O(n) each time, so the loop is O(n log n) at best. Use collections.deque instead! Is x != y here? Yes.",
      ),
    ),
    [
      "Calling list.pop(0) costs O(n) each time, so the loop is O(n log n) at best.",
      "Use collections.deque instead!",
      "Is x != y here?",
      "Yes.",
    ],
  );
  assert.deepEqual(
    texts(parse("Read a ? b : c as a choice. Open notes.txt and v2.1.0 now.")),
    ["Read a ? b : c as a choice.", "Open notes.txt and v2.1.0 now."],
  );
  assert.deepEqual(texts(parse("The count is 3. Then it grows.")), [
    "The count is 3.",
    "Then it grows.",
  ]);
});

test("abbreviations and lower-case continuations stay in the sentence", () => {
  assert.deepEqual(
    texts(
      parse(
        "Use a hash map, e.g. a Python dict, i.e. Constant time. Dr. Chen vs. Prof. Okafor disagree. Lists, sets, etc. are slower. Queues etc. Stacks differ.",
      ),
    ),
    [
      "Use a hash map, e.g. a Python dict, i.e. Constant time.",
      "Dr. Chen vs. Prof. Okafor disagree.",
      "Lists, sets, etc. are slower.",
      "Queues etc.",
      "Stacks differ.",
    ],
  );
  assert.deepEqual(texts(parse("1. Push the item. 2. Pop it.")), [
    "1. Push the item.",
    "2. Pop it.",
  ]);
});

test("ellipses end a sentence only before a capital, and stray dots are never spoken", () => {
  assert.deepEqual(texts(parse("Well... maybe not. Hmm... Let us see.")), [
    "Well... maybe not.",
    "Hmm...",
    "Let us see.",
  ]);
  assert.deepEqual(texts(parse("So… what next? Wait… Now go.")), [
    "So… what next?",
    "Wait…",
    "Now go.",
  ]);
  assert.deepEqual(parse("Done. ... "), [say("Done.")]);
  assert.deepEqual(parse(" . . . "), []);
  assert.deepEqual(parse("Really?! Yes."), [say("Really?!"), say("Yes.")]);
});

test("a closing quote or bracket after the stop belongs to the sentence it closes", () => {
  assert.deepEqual(
    texts(
      parse(
        'She said "stop." Then it stopped. "Why?" she asked. (It is rare.) Next “word.” Done.',
      ),
    ),
    [
      'She said "stop."',
      "Then it stopped.",
      '"Why?" she asked.',
      "(It is rare.)",
      "Next “word.”",
      "Done.",
    ],
  );
});

test("whitespace is normalised and nothing empty is emitted", () => {
  assert.deepEqual(parse("  One\n\ntwo\tthree.   \n Four.  "), [
    say("One two three."),
    say("Four."),
  ]);
  assert.deepEqual(parse(""), []);
  assert.deepEqual(parse("   \n "), []);
  assert.deepEqual(run([undefined, null, "Hi."]), [say("Hi.")]);
});

test("a tag inside a sentence is removed and reported at the place it sat", () => {
  const events = parse(
    'Look at <mark kind="circle" on="x2.L3"/> this line, then<mark clear="all"/> move on.',
  );
  assert.deepEqual(events, [
    say("Look at this line, then move on.", [
      tag("mark", { kind: "circle", on: "x2.L3" }, 8),
      tag("mark", { clear: "all" }, 23),
    ]),
  ]);
  assert.equal(events[0].text.slice(8, 12), "this");
  assert.equal(events[0].text.slice(0, 23), "Look at this line, then");
});

test("a tag before a sentence rides at 0; one touching its end rides at the end", () => {
  assert.deepEqual(
    parse(
      '<show id="x1"/> Here is the code.<covered id="p1"/> It is short. <check id="c1"/>What does it print?',
    ),
    [
      say("Here is the code.", [
        tag("show", { id: "x1" }, 0),
        tag("covered", { id: "p1" }, 17),
      ]),
      say("It is short."),
      say("What does it print?", [tag("check", { id: "c1" }, 0)]),
    ],
  );
});

test("a closing tag written after a finished sentence joins that sentence's end", () => {
  assert.deepEqual(parse('What does pop return? <wait s="20"/>'), [
    say("What does pop return?", [tag("wait", { s: "20" }, 21)]),
  ]);
  assert.deepEqual(
    parse('That is the stack. <covered id="p1"/> Next we look at queues.'),
    [
      say("That is the stack.", [tag("covered", { id: "p1" }, 18)]),
      say("Next we look at queues."),
    ],
  );
  assert.deepEqual(
    parse(
      'Yes.\n<verdict check="c1" value="right"/> <covered id="p1"/>\n<continue/>',
    ),
    [
      say("Yes.", [
        tag("verdict", { check: "c1", value: "right" }, 4),
        tag("covered", { id: "p1" }, 4),
        tag("continue", {}, 4),
      ]),
    ],
  );
  assert.deepEqual(parse("Goodbye for now.<end-class/>"), [
    say("Goodbye for now.", [tag("end-class", {}, 16)]),
  ]);
  // A tag that opens what comes next ends the wait: closing tags after it belong to the next sentence.
  assert.deepEqual(
    parse('Done. <show id="x2"/> <covered id="p1"/> Look at this.'),
    [
      say("Done."),
      say("Look at this.", [
        tag("show", { id: "x2" }, 0),
        tag("covered", { id: "p1" }, 0),
      ]),
    ],
  );
  // So does anything unreadable, which is reported in its place.
  assert.deepEqual(parse('Fine. <bogus/> <covered id="p1"/> Next.'), [
    say("Fine."),
    { type: "unknown", raw: "<bogus/>" },
    say("Next.", [tag("covered", { id: "p1" }, 0)]),
  ]);
});

test("the sentence before a tag is handed on as soon as the tag is known", () => {
  const events = [];
  const stream = createReplyStream({ onEvent: (event) => events.push(event) });
  stream.push('Good. <covered id="p2"/>');
  assert.deepEqual(events, [], "another closing tag may follow");
  stream.push(' <show id="x3"');
  assert.deepEqual(events, []);
  stream.push("/>");
  assert.deepEqual(events, [say("Good.", [tag("covered", { id: "p2" }, 5)])]);
  stream.push(" Which");
  assert.equal(events.length, 1);
  stream.end();
  assert.deepEqual(events[1], say("Which", [tag("show", { id: "x3" }, 0)]));
});

test("tags between sentences are never reported before the sentence that carries them", () => {
  assert.deepEqual(
    parse(
      'Good. <covered id="p2"/> <show id="x3"/><check id="c2"/> Which is it?',
    ),
    [
      say("Good.", [tag("covered", { id: "p2" }, 5)]),
      say("Which is it?", [
        tag("show", { id: "x3" }, 0),
        tag("check", { id: "c2" }, 0),
      ]),
    ],
  );
  assert.deepEqual(
    parse('<show id="x1"/><hide id="x2"/> <mark clear="all"/> Here it is.'),
    [
      say("Here it is.", [
        tag("show", { id: "x1" }, 0),
        tag("hide", { id: "x2" }, 0),
        tag("mark", { clear: "all" }, 0),
      ]),
    ],
  );
});

test("a tag with no sentence to ride on is reported alone, at the end", () => {
  assert.deepEqual(parse("<continue/>"), [
    { type: "tag", tag: tag("continue") },
  ]);
  assert.deepEqual(parse('Look. <show id="x1"/> <hide id="x2"/>'), [
    say("Look."),
    { type: "tag", tag: tag("show", { id: "x1" }) },
    { type: "tag", tag: tag("hide", { id: "x2" }) },
  ]);
  // Tags on punctuation that is not speech still happen.
  assert.deepEqual(parse('... <hide id="x1"/>'), [
    { type: "tag", tag: tag("hide", { id: "x1" }) },
  ]);
});

test("punctuation after a tag closes up to the word before the tag", () => {
  assert.deepEqual(parse('Look here <show id="x1"/>. Next one.'), [
    say("Look here.", [tag("show", { id: "x1" }, 9)]),
    say("Next one."),
  ]);
  assert.deepEqual(
    parse('First <mark clear="all"/> <hide id="x1"/>, then this.'),
    [
      say("First, then this.", [
        tag("mark", { clear: "all" }, 5),
        tag("hide", { id: "x1" }, 5),
      ]),
    ],
  );
  // Punctuation set off by its own space was written that way: it stays.
  assert.deepEqual(parse('Read a <mark clear="all"/> ? b : c now.'), [
    say("Read a ? b : c now.", [tag("mark", { clear: "all" }, 7)]),
  ]);
});

test("a tag that omits the closing slash is still read", () => {
  assert.deepEqual(parse('<show id="x1"> Look.'), [
    say("Look.", [tag("show", { id: "x1" }, 0)]),
  ]);
});

test("a board body is opaque up to its closing tag", () => {
  const ops =
    '[{"op":"add","id":"n1","text":"a < b. Then <i>c</i>? Yes!"},\n {"op":"link","from":"n1","to":"n2"}]';
  assert.deepEqual(
    parse(`Watch the board. <board>\n${ops}\n</board> See the link?`),
    [say("Watch the board."), say("See the link?", [tag("board", {}, 0, ops)])],
  );
  assert.deepEqual(parse(`I add a node<board>${ops}</board> here.`), [
    say("I add a node here.", [tag("board", {}, 12, ops)]),
  ]);
  assert.deepEqual(parse(`<board>${ops}</board>`), [
    { type: "tag", tag: tag("board", {}, 0, ops) },
  ]);
});

test("unknown and malformed tags are reported and never spoken", () => {
  assert.deepEqual(
    parse('First <speaker id="B"/> part. Then <show id=x1/> more.</show> End.'),
    [
      { type: "unknown", raw: '<speaker id="B"/>' },
      say("First part."),
      { type: "unknown", raw: "<show id=x1/>" },
      { type: "unknown", raw: "</show>" },
      say("Then more."),
      say("End."),
    ],
  );
  assert.deepEqual(parse("Empty <board/> and <board> </board> boards."), [
    { type: "unknown", raw: "<board/>" },
    { type: "unknown", raw: "<board></board>" },
    say("Empty and boards."),
  ]);
});

test("a bare less-than sign is ordinary text", () => {
  assert.deepEqual(
    texts(parse("Here a < b and i <= n, so 1 <2 holds. Also x << 1.")),
    ["Here a < b and i <= n, so 1 <2 holds.", "Also x << 1."],
  );
  assert.deepEqual(texts(parse("It ends with <")), ["It ends with <"]);
});

test("an unterminated tag at the end is dropped and reported", () => {
  assert.deepEqual(parse('Goodbye. <wait s="2'), [
    say("Goodbye."),
    { type: "unknown", raw: '<wait s="2' },
  ]);
  assert.deepEqual(parse("See this <sho"), [
    { type: "unknown", raw: "<sho" },
    say("See this"),
  ]);
  assert.deepEqual(parse('Look. <board>[{"op":"add"}'), [
    say("Look."),
    { type: "unknown", raw: '<board>[{"op":"add"}' },
  ]);
});

test("something that opens like a tag and never closes costs little speech", () => {
  // A second "<" shows the first was not a tag.
  assert.deepEqual(parse('When a <b we stop <show id="x1"/> here.'), [
    { type: "unknown", raw: "<b we stop " },
    say("When a here.", [tag("show", { id: "x1" }, 7)]),
  ]);
  const long = "word ".repeat(40);
  const events = parse(`When a <b ${long}end.`);
  assert.equal(events[0].type, "unknown");
  assert.equal(events[0].raw.length, UNKNOWN_TAG_MAX + 1);
  assert.match(texts(events).join(" "), /^When a .*end\.$/);
  // A known tag may be longer, but not without limit.
  const quote = "q".repeat(300);
  assert.deepEqual(parse(`<mark kind="box" quote="${quote}" in="x2"/>Here.`), [
    say("Here.", [tag("mark", { kind: "box", quote, in: "x2" }, 0)]),
  ]);
  const runaway = parse(
    `<mark quote="${"q".repeat(TAG_MAX)} after. Then this.`,
  );
  assert.equal(runaway[0].type, "unknown");
  assert.equal(runaway[0].raw.length, RAW_MAX + 1, "reported raw text is cut");
  assert.equal(texts(runaway).at(-1), "Then this.");
});

test("an over-long board is swallowed to its closing tag", () => {
  const events = run([
    `Start. <board>${"x".repeat(BOARD_BODY_MAX + 500)}</board> After it.`,
  ]);
  assert.deepEqual(events, [
    say("Start."),
    { type: "unknown", raw: "<board>" },
    say("After it."),
  ]);
});

test("a quoted attribute may hold a greater-than sign and sentence punctuation", () => {
  assert.deepEqual(
    parse('See <mark kind="label" text="x > 3. Why? Because!" on="n1"/> this.'),
    [
      say("See this.", [
        tag(
          "mark",
          { kind: "label", text: "x > 3. Why? Because!", on: "n1" },
          4,
        ),
      ]),
    ],
  );
});

test("a whole stretch reads the same however it is cut", () => {
  const stretch = [
    '<show id="x2"/> Here is the loop from before.',
    'Each pass calls list.pop(0), <mark kind="underline" quote="list.pop(0)" in="x2"/> which shifts every item, i.e. O(n) work.',
    "So the whole loop is O(n^2)... not great!",
    '<covered id="p3"/> A deque fixes that.<board>[{"op":"add","id":"d","text":"deque"}]</board>',
    '<bogus/> <check id="c2"/> What does popleft cost, e.g. on 3.5 million items?',
    '<wait s="30"/>',
  ].join("\n");
  assert.deepEqual(parse(stretch), [
    say("Here is the loop from before.", [tag("show", { id: "x2" }, 0)]),
    say(
      "Each pass calls list.pop(0), which shifts every item, i.e. O(n) work.",
      [tag("mark", { kind: "underline", quote: "list.pop(0)", in: "x2" }, 29)],
    ),
    say("So the whole loop is O(n^2)... not great!", [
      tag("covered", { id: "p3" }, 41),
    ]),
    say("A deque fixes that.", [
      tag("board", {}, 19, '[{"op":"add","id":"d","text":"deque"}]'),
    ]),
    { type: "unknown", raw: "<bogus/>" },
    say("What does popleft cost, e.g. on 3.5 million items?", [
      tag("check", { id: "c2" }, 0),
      tag("wait", { s: "30" }, 50),
    ]),
  ]);
});

test("text outside the basic plane survives being cut inside a character", () => {
  assert.deepEqual(parse("Nice \u{1F600} work. \u{1D465} is next."), [
    say("Nice \u{1F600} work."),
    say("\u{1D465} is next."),
  ]);
});

test("nothing is emitted after end, and end is safe to call twice", () => {
  const events = [];
  const stream = createReplyStream({ onEvent: (event) => events.push(event) });
  stream.push("One. Two");
  stream.end();
  stream.end();
  stream.push(" three. Four.");
  assert.deepEqual(events, [say("One."), say("Two")]);
});

// --- slides: the second body tag ----------------------------------------------------------------------------

test("a slide body is opaque up to its own closing tag", () => {
  const attrs = { id: "y1", because: "the trace is confusing", for: "p3" };
  const open = '<slide id="y1" because="the trace is confusing" for="p3">';
  const ask =
    "A table of lo, hi and mid per step for 7 in [1, 3, 5, 7]. Show </board> is not the end? <b>No</b>.";
  assert.deepEqual(
    parse(
      `You asked about the trace. ${open}\n${ask}\n</slide> I am making a slide for that. It takes about a minute.`,
    ),
    [
      say("You asked about the trace."),
      say("I am making a slide for that.", [tag("slide", attrs, 0, ask)]),
      say("It takes about a minute."),
    ],
  );
  assert.deepEqual(parse(`${open}${ask}</slide>`), [
    { type: "tag", tag: tag("slide", attrs, 0, ask) },
  ]);
});

test("the sentence before a slide is spoken while its body still arrives", () => {
  const events = [];
  const stream = createReplyStream({ onEvent: (event) => events.push(event) });
  stream.push('Good question. <slide id="y1" because="b">');
  assert.deepEqual(events, [say("Good question.")]);
  stream.push("a table of the steps");
  assert.equal(events.length, 1, "nothing more until the body closes");
  stream.push("</slide> One moment.");
  stream.end();
  assert.deepEqual(events.slice(1), [
    say("One moment.", [
      tag("slide", { id: "y1", because: "b" }, 0, "a table of the steps"),
    ]),
  ]);
});

test("a slide with no body, an empty body or no end is reported, never spoken", () => {
  assert.deepEqual(
    parse('A <slide id="y1"/> and <slide id="y2"> </slide> slides.'),
    [
      { type: "unknown", raw: '<slide id="y1"/>' },
      { type: "unknown", raw: "<slide></slide>" },
      say("A and slides."),
    ],
  );
  assert.deepEqual(parse('Look. <slide id="y1">a table of'), [
    say("Look."),
    { type: "unknown", raw: "<slide>a table of" },
  ]);
  // A board's closing tag does not end a slide, nor a slide's a board.
  assert.deepEqual(parse("Here. <board>[1]</slide> more"), [
    say("Here."),
    { type: "unknown", raw: "<board>[1]</slide> more" },
  ]);
});

test("an over-long slide is swallowed to its closing tag", () => {
  assert.equal(BODY_TAGS.slide, SLIDE_BODY_MAX);
  assert.equal(BODY_TAGS.board, BOARD_BODY_MAX);
  const events = run([
    `Start. <slide id="y1" because="b">${"x".repeat(SLIDE_BODY_MAX + 50)}</slide> After it.`,
  ]);
  assert.deepEqual(events, [
    say("Start."),
    { type: "unknown", raw: "<slide>" },
    say("After it."),
  ]);
  // Just under the limit it is kept, for interpretTag to judge.
  const kept = run([
    `<slide id="y1" because="b">${"x".repeat(SLIDE_BODY_MAX)}</slide> After.`,
  ]);
  assert.equal(kept[0].tags[0].body.length, SLIDE_BODY_MAX);
});
