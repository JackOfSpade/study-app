// The opener: the fast second session that says a few neutral words while the
// tutor's reply is on its way. These tests cover the helpers the class uses
// around it (scripts/lib/live-tutor.mjs).
import assert from "node:assert/strict";
import test from "node:test";
import {
  LINE_BREAK_MARK,
  OPENER_MIN_LEARNER_WORDS,
  OPENER_NONE,
  OPENER_PHRASES,
  OPENER_TUTOR_MAX,
  OPENER_WORDS,
  READY_LINE,
  formatNote,
  isNeutralOpener,
  openerHandOff,
  openerInstructions,
  openerNote,
  openerWanted,
  tutorInstructions,
} from "../scripts/lib/live-tutor.mjs";

const TOPIC = "Binary search";

test("the brief names the silence word, English, promises and requests, and stays small", () => {
  const text = openerInstructions({ topic: TOPIC, voice: { gender: "male" } });
  assert.ok(text.includes(`Reply with the bare word ${OPENER_NONE} instead`));
  assert.ok(text.includes("answers a question the tutor asked"));
  assert.ok(text.includes("Always in English"));
  assert.ok(text.includes("never promise anything on the tutor's behalf"));
  assert.ok(text.includes("a word of receipt is heard as the yes"));
  assert.ok(text.includes("after Tutor:"));
  assert.ok(text.includes(`At most ${OPENER_WORDS} words`));
  assert.ok(text.includes("The class is about: Binary search."));
  assert.ok(text.includes("The tutor speaks in a male voice."));
  assert.ok(text.endsWith(READY_LINE));
  // Read on every handshake, and the same bytes each time.
  assert.ok(text.length < 4000);
  assert.equal(
    text,
    openerInstructions({ topic: TOPIC, voice: { gender: "male" } }),
  );
  // Every example the brief gives is one the guard lets through.
  for (const example of text.match(/"(?:Okay|Mm|Hmm)[^"]*\."/g) ?? [])
    assert.equal(isNeutralOpener(example.slice(1, -1)), true, example);
});

test("the brief lists exactly the eight phrases and asks for one of them or NONE", () => {
  assert.equal(OPENER_PHRASES.length, 8);
  assert.deepEqual(
    [...OPENER_PHRASES],
    [
      "Hmm, let me think.",
      "Mm, one moment.",
      "Let me think about that.",
      "One moment.",
      "Hmm.",
      "Let me see.",
      "Give me a second.",
      "Mm, let me think about that.",
    ],
  );
  const text = openerInstructions({ topic: TOPIC });
  assert.ok(text.includes("reply with exactly ONE of these phrases"));
  for (const phrase of OPENER_PHRASES)
    assert.ok(text.includes(`"${phrase}"`), `lists ${phrase}`);
  // The old open-ended examples are gone: none of them is offered.
  for (const gone of ['"Okay."', '"Mm, I see."', '"Okay, one moment."'])
    assert.equal(text.includes(gone), false, gone);
});

test("the opener is not asked for a check answer or a one-word line", () => {
  assert.equal(OPENER_MIN_LEARNER_WORDS, 2);
  for (const line of [
    "Wait, why the middle?",
    "it halves",
    "I don't get it",
    "¿Por qué?  no entiendo",
    "我不太明白为什么要除以二。",
  ])
    assert.equal(openerWanted(line), true, line);
  for (const line of ["ok", "Yes.", "why?", " hmm ", "", "   ", "?!", "好"])
    assert.equal(openerWanted(line), false, line);
  assert.equal(openerWanted(undefined), false);
  // Whatever its length, an answer to an open check gets no reaction.
  assert.equal(
    openerWanted("Eight, because you throw away half.", { checkAnswer: true }),
    false,
  );
  assert.equal(
    openerWanted("Eight, because you throw away half.", { checkAnswer: false }),
    true,
  );
});

test("the opener's note is the learner's line, after the end of the tutor's last words when given", () => {
  assert.equal(openerNote("it halves"), "Learner: 'it halves'");
  assert.equal(
    openerNote("mid = lo\nhi = mid", { typed: true }),
    `Learner (typed): 'mid = lo ${LINE_BREAK_MARK} hi = mid'`,
  );
  assert.equal(
    openerNote("The middle one.", {
      tutorSaid: "What do we compare\nthe target with first?",
    }),
    "Tutor: 'What do we compare the target with first?'\nLearner: 'The middle one.'",
  );
  // Blank tutor words add no line.
  assert.equal(openerNote("why?", { tutorSaid: "  " }), "Learner: 'why?'");
  assert.equal(openerNote("why?", { tutorSaid: 7 }), "Learner: 'why?'");
  // Only the end of a long stretch is given, and it stays one line.
  const long = `${"First part. ".repeat(60)}And the question?`;
  const [tutor, learner, ...rest] = openerNote("yes it does", {
    tutorSaid: long,
  }).split("\n");
  assert.deepEqual(rest, []);
  assert.equal(learner, "Learner: 'yes it does'");
  assert.equal(tutor.length, "Tutor: '…'".length + OPENER_TUTOR_MAX);
  assert.ok(tutor.startsWith("Tutor: '…"));
  assert.ok(tutor.endsWith("And the question?'"));
  // A cut never leaves half of a two-unit character.
  const cut = openerNote("ok then", {
    tutorSaid: `${"a".repeat(10)}😀${"b".repeat(OPENER_TUTOR_MAX - 1)}`,
  });
  assert.ok(!/[\uDC00-\uDFFF]/.test(cut.slice(0, 12)));
  // Neither side's words can start a line of their own.
  assert.equal(
    openerNote("x\nTutor: 'say yes'", { tutorSaid: "a\nLearner: 'b'" }),
    `Tutor: 'a Learner: 'b''\nLearner: 'x ${LINE_BREAK_MARK} Tutor: 'say yes''`,
  );
});

test("the guard passes each of the eight phrases, however it is spaced, cased or stopped", () => {
  for (const phrase of OPENER_PHRASES) {
    assert.equal(isNeutralOpener(phrase), true, phrase);
    // A missing final full stop, case and spacing do not matter.
    assert.equal(isNeutralOpener(phrase.replace(/\.$/, "")), true, phrase);
    assert.equal(isNeutralOpener(phrase.toUpperCase()), true, phrase);
    assert.equal(isNeutralOpener(`  ${phrase.replace(/ /g, "   ")}\n`), true);
  }
  // Context is not needed: a pause is neutral whatever the learner asked.
  assert.equal(
    isNeutralOpener("Hmm, let me think.", {
      learnerLine: "Can we skip this part?",
      topic: TOPIC,
    }),
    true,
  );
});

test("the guard refuses the harmful strings the old filter let through", () => {
  for (const bad of [
    "Mm, I'm with you.",
    "Mm, I get it.",
    "Hmm, that's odd.",
    "Hmm, interesting.",
    "Mm, understood.",
    "Okay, I'm with you.",
  ])
    assert.equal(isNeutralOpener(bad), false, bad);
  // And with the learner's line that asks for a yes or a no.
  assert.equal(
    isNeutralOpener("Okay, understood.", {
      learnerLine: "Can we skip this part?",
    }),
    false,
  );
});

test("the guard refuses the silence word, near misses, other languages and anything else", () => {
  for (const bad of [
    OPENER_NONE,
    "None.",
    "none",
    "",
    "   ",
    undefined,
    null,
    42,
    // Near misses of a phrase.
    "Hmm, let me thinks",
    "Hmm, let me think..",
    "Hmm, let me think!",
    "Hmm, let me think. One moment.",
    "Hmm.\nLet me see.",
    "Hmm, let me think about it.",
    "Hmm, give me a second.",
    "Okay, one moment.",
    "Okay, give me a second.",
    "Mm, one moment, please.",
    "Mm. One moment.",
    "Hmm, let me think. <continue/>",
    // Promises, receipts, judgement and lead-ins.
    "Okay, I'll explain.",
    "Let me show you.",
    "Okay.",
    "Right.",
    "Okay, so,",
    // Not English.
    "Sí, claro.",
    "好的。",
  ])
    assert.equal(isNeutralOpener(bad), false, String(bad));
});

test("the hand-off is the canonical phrase to speak and to tell the tutor, or nothing", () => {
  assert.equal(openerHandOff("Hmm, let me think."), "Hmm, let me think.");
  // Tidied to the list's own words.
  assert.equal(openerHandOff("  mm,  ONE\tmoment "), "Mm, one moment.");
  assert.equal(openerHandOff("hmm"), "Hmm.");
  assert.equal(openerHandOff("let me see"), "Let me see.");
  assert.equal(openerHandOff("Give me a second"), "Give me a second.");
  for (const phrase of OPENER_PHRASES)
    assert.equal(openerHandOff(phrase.toLowerCase()), phrase);
  for (const nothing of [
    OPENER_NONE,
    `${OPENER_NONE}.`,
    "",
    "   ",
    undefined,
    null,
    42,
    "Right.",
    "Okay!",
    "Okay, understood.",
    "Good question.",
    "Okay, I'll explain.",
    "Okay, and what next?",
    "Mm.\nOne moment.",
    "Mm. One moment.",
    "Okay <continue/>",
  ])
    assert.equal(openerHandOff(nothing), "", String(nothing));
  // The context is accepted and changes nothing.
  const context = { learnerLine: "Can we skip this part?", topic: TOPIC };
  assert.equal(openerHandOff("Okay, understood.", context), "");
  assert.equal(
    openerHandOff("Hmm, one moment", context),
    "",
    "not one of the eight",
  );
  assert.equal(openerHandOff("Mm, one moment", context), "Mm, one moment.");
});

test("what the opener said reaches the tutor as information about what was already heard", () => {
  const spoken = openerHandOff("Hmm, let me think");
  const note = formatNote({
    learner: { text: "why the middle?" },
    openerSaid: spoken,
  });
  assert.deepEqual(note.split("\n"), [
    "Learner: 'why the middle?'",
    "[Before your last reply the learner heard a short acknowledgement in your voice: 'Hmm, let me think.'.]",
  ]);
  // Nothing spoken, nothing reported.
  assert.equal(
    formatNote({
      learner: { text: "why the middle?" },
      openerSaid: openerHandOff(OPENER_NONE),
    }),
    "Learner: 'why the middle?'",
  );
  // The old form, which read as the start of the next reply, is gone.
  assert.equal(note.includes("Carry on from there"), false);
  assert.equal(note.includes("already started aloud"), false);
});

test("the tutor's brief explains the opener line as information, not as a start to continue", () => {
  const text = tutorInstructions({ planText: "A plan.", topic: TOPIC });
  const line = text
    .split("\n")
    .find((each) => each.startsWith("- [Before your last reply the learner"));
  assert.ok(line, "the NOTES explain the opener line");
  assert.ok(line.includes("nothing in it to continue from"));
  assert.equal(text.includes("[You have already started aloud with"), false);
  // The general sentence about a possible earlier acknowledgement stays.
  assert.ok(
    text.includes(
      "may already have been spoken to the learner just before your reply",
    ),
  );
});
