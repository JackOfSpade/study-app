import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Direct .mjs contract test.
import { taskInstructions, validateAnswer } from "../scripts/lib/ai-contracts.mjs"; // prettier-ignore
import {
  HELP_GATE_GUIDANCE,
  fillOmittedHelp,
  helpGateProblem,
  helpStreamGate,
  unlockedHelp,
  withAssistedFluency,
} from "../scripts/lib/help-gate.mjs";
import { offeredHelp } from "../src/ai";
import { TERMINAL_DIALOGUE_INSTRUCTION } from "../src/knowledge-probe";
import type { Encounter, Message } from "../src/model";

const gated = (unlocked: string[] = []) => ({
  mode: "terminal-dialogue",
  helpPolicy: { unlocked },
});
const help = (over: Record<string, string[]> = {}) => ({
  nudges: [],
  hints: [],
  gives: [],
  offers: [],
  ...over,
});
const reply = (declared: unknown, complete = false) => ({
  help: declared,
  text: "Synthetic tutor text",
  complete,
});

test("the tutor is told about the ladder on both instruction paths", () => {
  assert.ok(
    (taskInstructions("tutor", {}) as string).includes(HELP_GATE_GUIDANCE),
  );
  assert.ok(TERMINAL_DIALOGUE_INSTRUCTION.includes(HELP_GATE_GUIDANCE));
  assert.match(HELP_GATE_GUIDANCE, /move one rung up for that facet/);
});

test("a request from before the ladder is not checked", () => {
  assert.equal(
    helpGateProblem(
      { mode: "terminal-dialogue" },
      reply(help({ gives: ["a"] })),
      true,
    ),
    undefined,
  );
});

test("free rungs and the warning always pass", () => {
  assert.equal(
    helpGateProblem(gated(), reply(help({ nudges: ["a"] })), true),
    undefined,
  );
  assert.equal(
    helpGateProblem(gated(), reply(help({ offers: ["a"] })), true),
    undefined,
  );
});

test("a hint or a given step before the warning is rejected", () => {
  assert.match(
    helpGateProblem(gated(), reply(help({ hints: ["a"] })))!,
    /was not warned about \(a\)/,
  );
  assert.match(
    helpGateProblem(gated(["b"]), reply(help({ hints: ["b"], gives: ["a"] })))!,
    /was not warned about \(a\)/,
  );
});

test("after the warning the ladder may climb, and a closing reply may restate", () => {
  assert.equal(
    helpGateProblem(gated(["a"]), reply(help({ hints: ["a"] }))),
    undefined,
  );
  assert.equal(
    helpGateProblem(gated(["a"]), reply(help({ gives: ["a"] }))),
    undefined,
  );
  // A finished question takes no more answers, so its summary may restate.
  assert.equal(
    helpGateProblem(gated(), reply(help({ gives: ["a"] }), true)),
    undefined,
  );
});

test("the relay requires the declaration; the app tolerates an older relay", () => {
  assert.match(
    helpGateProblem(gated(), reply(undefined), true)!,
    /requires help/,
  );
  assert.equal(helpGateProblem(gated(), reply(undefined)), undefined);
  assert.match(
    helpGateProblem(gated(), reply({ hints: "a" }))!,
    /requires help/,
  );
});

test("a closing reply without a declaration reads as no help only while nothing is unlocked", () => {
  const closing = reply(undefined, true) as Record<string, unknown>;
  assert.equal(fillOmittedHelp(gated(), closing), "closing");
  assert.deepEqual(closing.help, help());
  assert.equal(helpGateProblem(gated(), closing, true), undefined);
  // A hint was unlocked: the declaration may record a given step, so it stays required.
  const unlocked = reply(undefined, true) as Record<string, unknown>;
  assert.equal(fillOmittedHelp(gated(["a"]), unlocked), undefined);
  assert.match(helpGateProblem(gated(["a"]), unlocked, true)!, /requires help/);
  // A follow-up still has to declare its rung.
  const open = reply(undefined) as Record<string, unknown>;
  assert.equal(fillOmittedHelp(gated(), open), undefined);
  assert.equal(open.help, undefined);
  // A request from before the ladder is left alone.
  const old = reply(undefined, true) as Record<string, unknown>;
  assert.equal(fillOmittedHelp({ mode: "terminal-dialogue" }, old), undefined);
  // A declaration that is present is never replaced.
  const declared = reply(help({ nudges: ["a"] }), true) as Record<
    string,
    unknown
  >;
  assert.equal(fillOmittedHelp(gated(), declared), undefined);
  assert.deepEqual(declared.help, help({ nudges: ["a"] }));
});

test("a reply that only accepts a part reads as no help when it omits the declaration", () => {
  const staged = (stage: object, unlocked: string[] = []) => ({
    ...gated(unlocked),
    stage,
  });
  const facet = (status: string) => ({ id: "a", status });
  const accepting = (over: Record<string, unknown> = {}) =>
    ({
      text: "Part 2 is accepted.",
      complete: false,
      partComplete: true,
      knowledge: { facets: [facet("demonstrated"), facet("implied")] },
      ...over,
    }) as Record<string, unknown>;
  const open = { part: 2, of: 3 };
  // The reply the relay rejected on 2026-11-23: part 2 of 3 accepted, no help.
  const accepted = accepting();
  assert.equal(fillOmittedHelp(staged(open), accepted), "part-accepting");
  assert.deepEqual(accepted.help, help());
  validateAnswer({ operation: "tutor", payload: staged(open) }, accepted);
  // Everything else on a part still has to declare its rung.
  const refused: [string, object, Record<string, unknown>][] = [
    [
      "a gap",
      staged(open),
      accepting({ knowledge: { facets: [facet("gap")] } }),
    ],
    ["an outcome", staged(open), accepting({ outcome: "gap" })],
    [
      "a declared-gap signal",
      staged(open),
      accepting({
        knowledge: {
          facets: [facet("demonstrated")],
          signal: { fluency: "declared-gap" },
        },
      }),
    ],
    ["no knowledge", staged(open), accepting({ knowledge: undefined })],
    ["no facets", staged(open), accepting({ knowledge: { facets: [] } })],
    ["damaged facets", staged(open), accepting({ knowledge: { facets: [1] } })],
    ["a confirmed part", staged({ ...open, confirmed: true }), accepting()],
    ["an unlocked facet", staged(open, ["a"]), accepting()],
    ["the last part", staged({ part: 3, of: 3 }), accepting()],
    ["a part still open", staged(open), accepting({ partComplete: false })],
    ["no stage", gated(), accepting()],
  ];
  for (const [name, payload, answer] of refused) {
    assert.equal(fillOmittedHelp(payload, answer), undefined, name);
    assert.equal(answer.help, undefined, name);
    assert.match(
      helpGateProblem(payload, answer, true)!,
      /requires help/,
      name,
    );
  }
});

test("the relay's answer validation applies the ladder", () => {
  const job = { operation: "tutor", payload: gated() };
  assert.throws(
    () => validateAnswer(job, reply(help({ hints: ["a"] }))),
    /was not warned about/,
  );
  assert.throws(() => validateAnswer(job, reply(undefined)), /requires help/);
  validateAnswer(job, reply(help({ nudges: ["a"], offers: ["a"] })));
  validateAnswer(
    { operation: "tutor", payload: gated(["a"]) },
    reply(help({ gives: ["a"] })),
  );
});

test("a third free nudge on a facet is refused until the learner has been offered a hint", () => {
  const nudge = { kind: "tutor", help: help({ nudges: ["a"] }) };
  const asked = (times: number, unlocked: string[] = []) => ({
    ...gated(unlocked),
    messages: Array.from({ length: times }, () => [nudge, { kind: "human" }])
      .flat()
      // A learner message can never use up a rung, whatever it carries.
      .concat({ kind: "human", help: help({ nudges: ["a", "b"] }) }),
  });
  const again = reply(help({ nudges: ["a"] }));
  assert.equal(helpGateProblem(asked(1), again), undefined);
  assert.match(helpGateProblem(asked(2), again)!, /after 2 free nudges \(a\)/);
  // The offer itself, a different facet, and a closing reply all pass.
  for (const fine of [
    reply(help({ nudges: ["a"], offers: ["a"] })),
    reply(help({ offers: ["a"] })),
    reply(help({ nudges: ["b"] })),
    reply(help({ nudges: ["a"] }), true),
  ])
    assert.equal(helpGateProblem(asked(2), fine), undefined);
  // Once offered, the learner chose to keep trying: nothing more is forced.
  assert.equal(helpGateProblem(asked(3, ["a"]), again), undefined);
  assert.throws(
    () => validateAnswer({ operation: "tutor", payload: asked(2) }, again),
    /free nudges/,
  );
  // A refused reply is never streamed word by word either.
  const free = JSON.stringify(help({ nudges: ["a"] }));
  assert.equal(helpStreamGate(asked(1))!(`{"help":${free},`), true);
  assert.equal(helpStreamGate(asked(2))!(`{"help":${free},`), false);
  assert.match(HELP_GATE_GUIDANCE, /two free rungs at most/);
});

test("a hint unlocks only when the learner accepts the tutor's offer", () => {
  const offer = { kind: "tutor", help: help({ offers: ["a", "b"] }) };
  // A warning alone unlocks nothing, and neither does a typed reply to it.
  assert.deepEqual(unlockedHelp([offer]), []);
  assert.deepEqual(unlockedHelp([offer, { kind: "human" }]), []);
  // The hint button records which offered facets the learner accepted.
  assert.deepEqual(unlockedHelp([offer, { kind: "human", accepts: ["a"] }]), [
    "a",
  ]);
  // Acceptance counts only for a facet an earlier reply offered.
  assert.deepEqual(
    unlockedHelp([
      { kind: "human", accepts: ["a"] },
      offer,
      { kind: "human", accepts: ["c"] },
    ]),
    [],
  );
  // A learner message can never unlock anything by declaring help itself.
  assert.deepEqual(
    unlockedHelp([offer, { kind: "human", help: help({ offers: ["a"] }) }]),
    [],
  );
  // Once accepted, the facet stays unlocked for the rest of the ladder.
  assert.deepEqual(
    unlockedHelp([
      offer,
      { kind: "human", accepts: ["a"] },
      { kind: "tutor", help: help({ hints: ["a"] }) },
      { kind: "human" },
      { kind: "tutor" },
    ]),
    ["a"],
  );
  // A conversation saved before acceptance was recorded keeps the facets it
  // already hinted on.
  assert.deepEqual(
    unlockedHelp([
      offer,
      { kind: "human" },
      { kind: "tutor", help: help({ gives: ["b"] }) },
    ]),
    ["b"],
  );
  assert.deepEqual(unlockedHelp(undefined), []);
  assert.match(HELP_GATE_GUIDANCE, /An offer alone unlocks nothing/);
});

test("after a declined offer the tutor may nudge again only by offering again", () => {
  const payload = {
    ...gated(),
    messages: [
      { kind: "tutor", help: help({ nudges: ["a"] }) },
      { kind: "tutor", help: help({ nudges: ["a"], offers: ["a"] }) },
      { kind: "human" },
    ],
  };
  assert.match(
    helpGateProblem(payload, reply(help({ hints: ["a"] })))!,
    /not warned about/,
  );
  assert.match(
    helpGateProblem(payload, reply(help({ nudges: ["a"] })))!,
    /asks the same point again/,
  );
  assert.equal(
    helpGateProblem(payload, reply(help({ nudges: ["a"], offers: ["a"] }))),
    undefined,
  );
});

test("a streamed reply stays hidden until its declaration passes", () => {
  assert.equal(helpStreamGate({ mode: "terminal-dialogue" }), undefined);
  const free = JSON.stringify(help({ nudges: ["a"] }));
  const hint = JSON.stringify(help({ hints: ["a"] }));
  const clean = helpStreamGate(gated())!;
  assert.equal(clean('{"help":{"nudges":["a"],'), false);
  assert.equal(clean(`{"help":${free},"text":"Hi`), true);
  const early = helpStreamGate(gated())!;
  assert.equal(early(`{"help":${hint},"text":"Look at`), false);
  assert.equal(early(`{"help":${hint},"text":"x"}`), false);
  // Text written before the declaration is never streamed.
  assert.equal(helpStreamGate(gated())!('{"text":"The answer is'), false);
  assert.equal(helpStreamGate(gated(["a"]))!(`{"help":${hint},`), true);
});

test("the hint choice shows only for the tutor's open warning", () => {
  const tutor = (declared?: Message["help"]) =>
    ({ kind: "tutor", ...(declared ? { help: declared } : {}) }) as Message;
  const encounter = (over: Partial<Encounter>) =>
    ({ mode: "solo", state: "open", tutor: [], ...over }) as Encounter;
  const offer = tutor(help({ offers: ["a"] }) as Message["help"]);
  assert.deepEqual(offeredHelp(encounter({ tutor: [offer] })), ["a"]);
  assert.deepEqual(offeredHelp(encounter({ tutor: [tutor()] })), []);
  assert.deepEqual(
    offeredHelp(encounter({ tutor: [offer, { kind: "human" } as Message] })),
    [],
  );
  assert.deepEqual(
    offeredHelp(encounter({ tutor: [offer], state: "consumed" })),
    [],
  );
  assert.deepEqual(
    offeredHelp(
      encounter({
        tutor: [offer],
        tutorRequests: [{ state: "pending" }] as Encounter["tutorRequests"],
      }),
    ),
    [],
  );
});

test("a fluent signal after earlier help in the open part is read as partial", () => {
  const tutor = (seq: number, declared: Record<string, string[]>) => ({
    kind: "tutor",
    seq,
    text: "Count the passes in your drawing.",
    help: help(declared),
  });
  const human = (seq: number) => ({ kind: "human", seq, text: "Here." });
  const solved = (fluency: string) => ({
    help: help(),
    text: "Correct.",
    complete: true,
    outcome: "solved",
    knowledge: {
      facets: [{ id: "a", status: "demonstrated" }],
      signal: { fluency, note: "redrew it after the nudge" },
    },
  });
  const payload = (messages: unknown[], since?: number) => ({
    ...gated(),
    messages,
    ...(since === undefined ? {} : { stage: { part: 2, since } }),
  });
  const nudged = payload([human(1), tutor(2, { nudges: ["a"] }), human(3)]);
  const answer = solved("fluent");
  const read = withAssistedFluency(nudged, answer);
  assert.deepEqual(read.knowledge.signal, {
    fluency: "partial",
    note: "redrew it after the nudge",
  });
  assert.deepEqual(read.knowledge.facets, answer.knowledge.facets);
  assert.equal(answer.knowledge.signal.fluency, "fluent", "input untouched");
  // A hint or a given step counts the same as a nudge.
  for (const declared of [{ hints: ["a"] }, { gives: ["b"] }] as Record<
    string,
    string[]
  >[])
    assert.equal(
      withAssistedFluency(
        payload([human(1), tutor(2, declared), human(3)]),
        answer,
      ).knowledge.signal.fluency,
      "partial",
    );
  // Unchanged: no help yet, only an offer or a clarification, help in an
  // earlier part, a rating other than fluent, no signal at all.
  const unchanged: [string, unknown][] = [
    ["first answer", payload([human(1)])],
    ["offer only", payload([human(1), tutor(2, { offers: ["a"] }), human(3)])],
    ["clarification", payload([human(1), tutor(2, {}), human(3)])],
    [
      "earlier part",
      payload(
        [
          human(1),
          tutor(2, { nudges: ["a"] }),
          human(3),
          tutor(4, {}),
          human(5),
        ],
        4,
      ),
    ],
    ["no messages", gated()],
  ];
  for (const [name, p] of unchanged)
    assert.equal(withAssistedFluency(p, answer), answer, name);
  for (const fluency of ["partial", "guessing", "declared-gap"]) {
    const other = solved(fluency);
    assert.equal(withAssistedFluency(nudged, other), other, fluency);
  }
  const silent = { help: help(), text: "Correct.", complete: true };
  assert.equal(withAssistedFluency(nudged, silent), silent);
  // Help in the open part, after the earlier part's last message, still counts.
  assert.equal(
    withAssistedFluency(
      payload(
        [
          human(1),
          tutor(2, {}),
          human(3),
          tutor(4, { nudges: ["a"] }),
          human(5),
        ],
        3,
      ),
      answer,
    ).knowledge.signal.fluency,
    "partial",
  );
});
