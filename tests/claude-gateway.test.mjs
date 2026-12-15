import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import {
  buildPrompt,
  claudeArgs,
  claudeChildEnv,
  correctionPrompt,
  createClaudeGateway,
  escapeRawControls,
  restoreBareKinds,
  firstJsonObject,
  textFieldReader,
  taskProfile,
  replySkeleton,
  trimmedKeys,
  replyShape,
} from "../scripts/claude-gateway.mjs";
import { classProgress } from "../src/classroom-progress.ts";
import {
  taskInstructions,
  validateAnswer,
} from "../scripts/lib/ai-contracts.mjs";

const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
const env = { PATH: dir, ANTHROPIC_API_KEY: "must-not-pass", KEEP: "1" };

function fakeSpawn(replies, calls = []) {
  return (binary, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      child.killed = true;
      child.emit("close", null);
    };
    const reply = replies.shift();
    const call = { binary, args, options, input: "" };
    calls.push(call);
    child.stdin.on("data", (d) => (call.input += d));
    if (reply !== "hang")
      setImmediate(() => {
        const model = args[args.indexOf("--model") + 1];
        child.stdout.write(
          `${JSON.stringify({ type: "system", subtype: "init", model: reply?.model ?? `claude-${model}-5-5` })}\n`,
        );
        child.stdout.write(
          `${JSON.stringify(reply?.result ?? { type: "result", subtype: "success", is_error: false, result: reply })}\n`,
        );
        child.stdout.end();
        child.emit("close", 0);
      });
    return child;
  };
}
const gateway = (replies, calls, extra = {}) =>
  createClaudeGateway({
    env,
    cwd: dir,
    spawn: fakeSpawn(replies, calls),
    validate: () => {},
    ...extra,
  });

test("stable material goes in the system prompt, varying fields in the message", () => {
  const a = buildPrompt("generate", {
    requestId: "one",
    curriculum: { big: true },
    probeRecords: ["a"],
  });
  const b = buildPrompt("generate", {
    requestId: "two",
    curriculum: { big: true },
    probeRecords: ["b"],
  });
  assert.equal(a.system, b.system, "identical system text can hit the cache");
  assert.ok(a.system.includes('"curriculum":{"big":true}'));
  assert.ok(!a.user.includes("curriculum"));
  assert.ok(a.user.includes("probeRecords"));
  // The earlier-question summary changes per request, so it must stay out of
  // the cached system text.
  const c = buildPrompt("generate", {
    requestId: "three",
    curriculum: { big: true },
    earlierQuestions: [{ title: "x", opening: "y", asks: [] }],
  });
  assert.equal(c.system, a.system);
  assert.ok(c.user.includes("earlierQuestions"));
});

test("tutor instructions request topic assessments only on completion, without ChatGPT wording", () => {
  const { system } = buildPrompt("tutor", {
    mode: "terminal-dialogue",
    topicAssessmentContext: { topicIds: ["PY:T01"] },
  });
  assert.ok(
    system.includes(
      "In the reply that sets complete:true, include topicAssessments:[{topicId,text}]",
    ),
  );
  assert.ok(
    system.includes("replies with complete:false omit topicAssessments"),
  );
  assert.ok(!system.includes("finish_study_question"));
  assert.ok(!/chatgpt/i.test(system));
});

test("only the tutor is told to write help before text, in every tutor mode alike", () => {
  const textFirst = "When the object has a text field, write it first.";
  const dialogue = buildPrompt("tutor", {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
  }).system;
  assert.ok(!dialogue.includes(textFirst));
  assert.ok(dialogue.includes("write help first and text straight after it"));
  assert.ok(dialogue.includes("otherwise write the text field first"));
  assert.ok(dialogue.includes("return {help:{nudges,hints,gives,offers}"));
  // One sentence for the whole operation, so the opening never differs by mode.
  const review = buildPrompt("tutor", { mode: "terminal-review" }).system;
  assert.equal(review.slice(0, 400), dialogue.slice(0, 400));
  // Calls with no help declaration keep the plain rule: lesson-chat rejects a help key.
  for (const operation of ["generate", "lesson-chat", "assess"])
    assert.ok(buildPrompt(operation, {}).system.includes(textFirst), operation);
});

test("only the observations of topicAssessmentContext stay in the tutor message", () => {
  const prompt = buildPrompt("tutor", {
    mode: "terminal-dialogue",
    topicAssessmentContext: {
      topicIds: ["PY:T01"],
      marker: "fixed-marker",
      observations: { established: ["changing-marker"] },
    },
  });
  assert.ok(prompt.system.includes("fixed-marker"));
  assert.ok(!prompt.user.includes("fixed-marker"));
  assert.ok(!prompt.system.includes("changing-marker"));
  assert.deepEqual(JSON.parse(prompt.user).topicAssessmentContext, {
    observations: { established: ["changing-marker"] },
  });
});

test("a tutor request's changing parts never alter its system prompt", () => {
  const turn = (requestId, notes, facets, observed) =>
    buildPrompt("tutor", {
      requestId,
      mode: "terminal-dialogue",
      instruction: "Synthetic instruction",
      probe: { stance: "Synthetic stance", facets },
      topicAssessmentContext: {
        topicIds: ["PY:T01"],
        observations: { established: observed },
      },
      problem: { title: "Synthetic question" },
      messages: [requestId],
      curriculum: "Synthetic curriculum",
      progressContext: `Synthetic roadmap progress${notes}`,
    });
  const first = turn("one", "", [{ id: "a" }], []);
  for (const later of [
    turn(
      "two",
      "\n\nFacets already established at earlier questions (answered): a",
      [{ id: "a" }, { id: "a-part" }],
      ["a"],
    ),
    turn(
      "three",
      "\n\nLearner-declared knowledge gaps recorded at earlier questions: b",
      [{ id: "a" }],
      [],
    ),
    // A request saved by an earlier build still carries the old wording.
    turn(
      "saved-facets",
      "\n\nFacets already established at earlier terminals (answered): a",
      [{ id: "a" }],
      [],
    ),
    turn(
      "saved-gaps",
      "\n\nLearner-declared knowledge gaps recorded at earlier terminals: b",
      [{ id: "a" }],
      [],
    ),
    turn("four", "\n\nGaps since closed: c", [{ id: "a" }], []),
  ])
    assert.equal(later.system, first.system);
  for (const text of [
    "Synthetic curriculum",
    "Synthetic roadmap progress",
    "Synthetic stance",
    "Synthetic question",
  ]) {
    assert.ok(first.system.includes(text), `${text} is cached`);
    assert.ok(!first.user.includes(text), `${text} is not sent twice`);
  }
  const second = JSON.parse(
    turn(
      "two",
      "\n\nFacets already established at earlier terminals (answered): a",
      [{ id: "a" }, { id: "a-part" }],
      ["a"],
    ).user,
  );
  assert.equal(
    second.progressContext,
    "\n\nFacets already established at earlier terminals (answered): a",
  );
  assert.deepEqual(second.probe, { facets: [{ id: "a" }, { id: "a-part" }] });
  // Notes with no roadmap progress before them still leave the system text alone.
  const bare = (progressContext) =>
    buildPrompt("tutor", { requestId: "x", progressContext });
  assert.equal(
    bare("Gaps since closed: c").system,
    bare("Learner-declared knowledge gaps recorded at earlier terminals: d")
      .system,
  );
});

test("a tutor request too large for one argument falls back to the small system prompt", () => {
  const payload = {
    requestId: "one",
    instruction: "Synthetic instruction",
    probe: { stance: "Synthetic stance", facets: [] },
    curriculum: "c".repeat(5000),
    progressContext: "Synthetic roadmap progress",
  };
  assert.equal(buildPrompt("tutor", payload).compact, undefined);
  const small = buildPrompt("tutor", payload, { maxSystemBytes: 4000 });
  assert.equal(small.compact, true);
  assert.ok(small.system.includes("Synthetic instruction"));
  assert.ok(!small.system.includes("ccccc"));
  const sent = JSON.parse(small.user);
  assert.equal(sent.curriculum, payload.curriculum);
  assert.equal(sent.progressContext, payload.progressContext);
  assert.deepEqual(sent.probe, payload.probe);
});

test("a correction turn reuses the first attempt's system prompt and message", async () => {
  const calls = [];
  let checked = 0;
  await gateway(['{"text":"bad"}', '{"text":"good","complete":false}'], calls, {
    validate: () => {
      if (!checked++) throw Error("Synthetic rejection");
    },
  }).run("tutor", {
    requestId: "one",
    mode: "terminal-dialogue",
    curriculum: "Synthetic curriculum",
  });
  assert.equal(calls.length, 2);
  const system = (call) => call.args[call.args.indexOf("--system-prompt") + 1];
  const sent = (call) => JSON.parse(call.input).message.content[0].text;
  assert.equal(system(calls[1]), system(calls[0]));
  assert.ok(system(calls[0]).includes("Synthetic curriculum"));
  assert.ok(sent(calls[1]).startsWith(sent(calls[0])));
  assert.ok(sent(calls[1]).includes("Synthetic rejection"));
});

test("discussion after completion returns text and, at most, facet findings", () => {
  const job = { operation: "tutor", payload: { mode: "terminal-review" } };
  assert.doesNotThrow(() => validateAnswer(job, { text: "Still final." }));
  assert.doesNotThrow(() =>
    validateAnswer(job, {
      text: "Closed.",
      knowledge: { facets: [{ id: "f1", status: "demonstrated" }] },
    }),
  );
  assert.throws(
    () => validateAnswer(job, { text: "Closed.", knowledge: { facets: "f1" } }),
    /Terminal review/,
  );
  assert.match(
    buildPrompt("tutor", { requestId: "x", mode: "terminal-review" }).system,
    /For mode terminal-review the question is already complete/,
  );
});

test("terminal dialogue validation enforces topicAssessments on completion", () => {
  const job = {
    operation: "tutor",
    payload: {
      mode: "terminal-dialogue",
      topicAssessmentContext: { topicIds: ["PY:T01", "PE:T02"] },
    },
  };
  const base = { text: "Done.", complete: true, outcome: "solved" };
  const good = [
    { topicId: "PY:T01", text: "Solid." },
    { topicId: "PE:T02", text: "Tentative." },
  ];
  assert.doesNotThrow(() =>
    validateAnswer(job, { ...base, topicAssessments: good }),
  );
  assert.throws(() => validateAnswer(job, base), /topicAssessments/);
  assert.throws(() =>
    validateAnswer(job, {
      ...base,
      topicAssessments: [good[0], { topicId: "PY:T09", text: "Unknown." }],
    }),
  );
  assert.throws(() =>
    validateAnswer(job, { ...base, topicAssessments: [good[0]] }),
  );
  assert.doesNotThrow(() =>
    validateAnswer(job, { text: "Next question?", complete: false }),
  );
  assert.throws(() =>
    validateAnswer(job, {
      text: "Next question?",
      complete: false,
      topicAssessments: [{ topicId: "PY:T09", text: "Unknown." }],
    }),
  );
});

test("each task runs its chosen model and effort, latest aliases only", () => {
  assert.deepEqual(
    Object.fromEntries(
      [
        "tutor",
        "assess",
        "generate",
        "review-environment",
        "reconcile-roadmap",
        "lesson",
        "lesson-chat",
        "classroom",
        "classroom-turn",
        "classroom-figure",
        "classroom-picture",
        "class-plan",
        "topic-intake",
        "plan-path",
      ].map((op) => {
        const p = taskProfile(op);
        return [op, `${p.model}/${p.effort}`];
      }),
    ),
    {
      tutor: "sonnet/low",
      assess: "sonnet/low",
      generate: "opus/high",
      "review-environment": "sonnet/low",
      "reconcile-roadmap": "opus/high",
      lesson: "opus/high",
      "lesson-chat": "haiku/high",
      classroom: "opus/high",
      "classroom-turn": "opus/medium",
      "classroom-figure": "sonnet/medium",
      "classroom-picture": "haiku/xhigh",
      "class-plan": "opus/high",
      "topic-intake": "sonnet/low",
      "plan-path": "opus/high",
    },
  );
  assert.deepEqual(taskProfile("classroom-figure").stableKeys, [
    "figurePolicy",
  ]);
  assert.equal(taskProfile("classroom-figure").timeoutMs, 5 * 60_000);
  assert.deepEqual(taskProfile("classroom-picture").stableKeys, [
    "picturePolicy",
  ]);
  assert.equal(taskProfile("classroom-picture").timeoutMs, 120_000);
  assert.equal(taskProfile("classroom-picture").idleMs, 60_000);
  assert.deepEqual(taskProfile("plan-path").stableKeys, ["planPolicy"]);
  assert.equal(taskProfile("topic-intake").timeoutMs, 120_000);
  assert.deepEqual(taskProfile("topic-intake").stableKeys, ["intakePolicy"]);
  assert.deepEqual(taskProfile("classroom-turn").stableKeys, [
    "instruction",
    "responseFormat",
    "classroomPolicy",
    "deck",
    "learnerProfile",
    "learnerStyle",
  ]);
  assert.deepEqual(taskProfile("generate").review, {
    model: "sonnet",
    effort: "high",
    timeoutMs: 600_000,
  });
  assert.equal(taskProfile("tutor").review, undefined);
  assert.deepEqual(taskProfile("lesson").stableKeys, [
    "curriculum",
    "lessonPolicy",
  ]);
  assert.equal(taskProfile("lesson").timeoutMs, 30 * 60_000);
  assert.deepEqual(taskProfile("lesson-chat").stableKeys, [
    "instruction",
    "responseFormat",
    "lesson",
    "gap",
    "sectionIds",
  ]);
  assert.equal(taskProfile("lesson-chat").timeoutMs, 120_000);
  assert.throws(() => taskProfile("complete"), /Unknown AI task/);
});

test("every classroom turn runs at Opus medium, whatever its kind", async () => {
  for (const kind of ["check", "question"]) {
    const calls = [];
    await gateway(['{"text":"a"}'], calls).run("classroom-turn", {
      kind,
      learner: "x",
    });
    const arg = (flag) => calls[0].args[calls[0].args.indexOf(flag) + 1];
    assert.equal(`${arg("--model")}/${arg("--effort")}`, "opus/medium");
  }
});

test("an explicit profileFor setting overrides the task's model and effort", async () => {
  const calls = [];
  await gateway(['{"text":"a"}'], calls, {
    profileFor: (operation) => ({
      ...taskProfile(operation),
      model: "sonnet",
      effort: "high",
    }),
  }).run("classroom-turn", { kind: "check" });
  assert.equal(calls[0].args[calls[0].args.indexOf("--effort") + 1], "high");
  assert.equal(calls[0].args[calls[0].args.indexOf("--model") + 1], "sonnet");
});

test("calls are locked down and cannot bill an API key", () => {
  const args = claudeArgs({ model: "sonnet", effort: "medium", system: "s" });
  for (const flag of [
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
  ])
    assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  const child = claudeChildEnv(env, join(dir, "claude"));
  assert.equal(child.ANTHROPIC_API_KEY, undefined);
  assert.equal(child.KEEP, "1");
});

test("a reply with stray text still yields its JSON object", () => {
  assert.deepEqual(firstJsonObject('Sure! {"a":{"b":"}"}} done'), {
    a: { b: "}" },
  });
  assert.equal(firstJsonObject("no object"), undefined);
  assert.deepEqual(firstJsonObject('Set {x} then {"a":1} ok'), { a: 1 });
});

test("raw line breaks and tabs inside a string are repaired, nothing else", () => {
  // The literal holds a real line break and tab inside the "code" string.
  assert.deepEqual(firstJsonObject('{"code":"def f():\n\treturn 1","n":2}'), {
    code: "def f():\n\treturn 1",
    n: 2,
  });
  // Line breaks between tokens stay as they are.
  assert.equal(escapeRawControls('{\n "a": "x"\n}'), '{\n "a": "x"\n}');
  // After an escaped quote the string is still open.
  assert.equal(escapeRawControls('"a\\"\nb"'), '"a\\"\\nb"');
  // An unescaped quote is still a broken reply: no guessing.
  assert.equal(firstJsonObject('{"a":"say "hi"","b":1}'), undefined);
});

test("a block whose kind key was dropped is restored for a known kind only", () => {
  const reply =
    'Here: {"blocks":[{"prose","text":"a"},{"callout","tone":"misconception","text":"x"}]}';
  assert.deepEqual(firstJsonObject(reply), {
    blocks: [
      { kind: "prose", text: "a" },
      { kind: "callout", tone: "misconception", text: "x" },
    ],
  });
  // An unknown bare string is not guessed at.
  assert.equal(firstJsonObject('{"blocks":[{"banana","x":1}]}'), undefined);
  assert.equal(restoreBareKinds('{"banana","x":1}'), '{"banana","x":1}');
  // Text inside a string value is never touched.
  const inString = '{"a":"{\\"callout\\",\\"tone\\":1}"}';
  assert.equal(restoreBareKinds(inString), inString);
  assert.deepEqual(firstJsonObject(inString), { a: '{"callout","tone":1}' });
  // Whitespace is kept around the restored key.
  assert.equal(
    restoreBareKinds('{ "code" ,"text":"x"}'),
    '{ "kind":"code" ,"text":"x"}',
  );
  // Both repairs together.
  assert.deepEqual(
    firstJsonObject('{"blocks":[{"code","text":"a\nb"}],"n":1}'),
    { blocks: [{ kind: "code", text: "a\nb" }], n: 1 },
  );
});

test("a malformed answer is never mistaken for one of its own fields", async () => {
  const broken =
    '{"help":{"nudges":["f"],"hints":[],"gives":[],"offers":[]},"text":"no \\"Done\\" button"),"complete":false,"knowledge":{"facets":[{"id":"f","status":"gap"}],"signal":{"fluency":"partial"}}}';
  assert.equal(firstJsonObject(broken), undefined);
  const calls = [];
  const g = gateway(
    [
      broken,
      '{"help":{"nudges":[],"hints":[],"gives":[],"offers":[]},"text":"ok","complete":false}',
    ],
    calls,
    { validate: validateAnswer },
  );
  const answer = await g.run("tutor", {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
  });
  assert.equal(answer.complete, false);
  assert.match(calls[1].input, /not one valid JSON object/);
});

test("a field name written with stray spaces is still that field", async () => {
  assert.deepEqual(
    trimmedKeys({ " complete": false, a: [{ "id ": "x" }], b: 1, " b": 2 }),
    { complete: false, a: [{ id: "x" }], b: 1 },
  );
  const calls = [];
  const g = gateway(
    [
      '{"help":{"nudges":[],"hints":[],"gives":[],"offers":[]},"text":"Try again."," complete":false}',
    ],
    calls,
    { validate: validateAnswer },
  );
  const answer = await g.run("tutor", {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
  });
  assert.equal(answer.complete, false);
  assert.equal(calls.length, 1);
});

test("a tutor follow-up that omits complete continues the conversation", async () => {
  const help = '"help":{"nudges":["f"],"hints":[],"gives":[],"offers":[]}';
  const payload = { mode: "terminal-dialogue", helpPolicy: { unlocked: [] } };
  const calls = [];
  const g = gateway([`{${help},"text":"Look again at part 2."}`], calls, {
    validate: validateAnswer,
  });
  assert.equal((await g.run("tutor", payload)).complete, false);
  assert.equal(calls.length, 1);
  // A verdict without complete is still rejected: nothing is assumed solved.
  const claimed = `{${help},"text":"Done.","outcome":"solved"}`;
  await assert.rejects(
    gateway([claimed, claimed], [], { validate: validateAnswer }).run(
      "tutor",
      payload,
    ),
    { code: "CLAUDE_INVALID_ANSWER" },
  );
});

test("a fluent signal after a nudge in the open part is read as partial, with no correction round", async () => {
  const closing =
    '{"help":{"nudges":[],"hints":[],"gives":[],"offers":[]},"text":"Correct.","complete":true,"outcome":"solved","knowledge":{"facets":[{"id":"f","status":"demonstrated"}],"signal":{"fluency":"fluent"}}}';
  const calls = [];
  const answer = await gateway([closing], calls, {
    validate: validateAnswer,
  }).run("tutor", {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
    messages: [
      { kind: "human", seq: 1, text: "Here." },
      {
        kind: "tutor",
        seq: 2,
        text: "Count the passes.",
        help: { nudges: ["f"], hints: [], gives: [], offers: [] },
      },
      { kind: "human", seq: 3, text: "Fixed." },
    ],
  });
  assert.equal(calls.length, 1);
  assert.equal(answer.knowledge.signal.fluency, "partial");
});

test("a closing tutor reply that omits help is accepted without a correction round", async () => {
  const closing =
    '{"text":"All four parts are answered.","complete":true,"partComplete":false,"outcome":"solved"}';
  const calls = [];
  const answer = await gateway([closing], calls, {
    validate: validateAnswer,
  }).run("tutor", { mode: "terminal-dialogue", helpPolicy: { unlocked: [] } });
  assert.equal(calls.length, 1);
  assert.deepEqual(answer.help, {
    nudges: [],
    hints: [],
    gives: [],
    offers: [],
  });
  // Once a hint was unlocked the declaration may record a given step: still required.
  await assert.rejects(
    gateway([closing, closing], [], { validate: validateAnswer }).run("tutor", {
      mode: "terminal-dialogue",
      helpPolicy: { unlocked: ["f"] },
    }),
    { code: "CLAUDE_INVALID_ANSWER" },
  );
});

test("a part-accepting tutor reply that omits help is accepted without a correction round", async () => {
  const accepting = (status) =>
    `{"text":"Part 2 is accepted.","complete":false,"partComplete":true,"knowledge":{"facets":[{"id":"f","status":"${status}"}]}}`;
  const payload = {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
    stage: { part: 2, of: 3 },
  };
  const calls = [];
  const answer = await gateway([accepting("demonstrated")], calls, {
    validate: validateAnswer,
  }).run("tutor", payload);
  assert.equal(calls.length, 1);
  assert.deepEqual(answer.help, {
    nudges: [],
    hints: [],
    gives: [],
    offers: [],
  });
  // A part the learner gave up may come with the answer stated: still required.
  await assert.rejects(
    gateway([accepting("gap"), accepting("gap")], [], {
      validate: validateAnswer,
    }).run("tutor", payload),
    { code: "CLAUDE_INVALID_ANSWER" },
  );
});

test("a rejected reply's logged skeleton keeps structure and drops long text", () => {
  assert.equal(
    replySkeleton(
      '{"text":"a learner sentence that is longer than the limit"),"complete":false}',
    ),
    '{"text":"<48>"),"complete":false}',
  );
});

test("a rejected reply's logged skeleton never carries prose, quoted phrases or an unterminated string", () => {
  // A reply written as prose, as on 2026-11-19: nothing readable is left.
  const prose = replySkeleton(
    'Nothing is wrong with saying "from 61% to 68%". That is the fix, see {k: v}.\nRewrite the sentence.',
  );
  assert.match(prose, /^<\d+ outside JSON>/);
  assert.doesNotMatch(
    prose.replace(/<\d+ outside JSON>/g, ""),
    /[\p{L}\p{N}]/u,
  );
  // Prose before the object, as on 2026-11-20: the object keeps its structure.
  assert.equal(
    replySkeleton(
      'Part 2 is accepted. You chose `HeapQueue`.\n{"text":"long long long long long long long","complete":false,"knowledge":{"facets":[{"id":"f1","status":"demonstrated"}]}}',
    ),
    '<43 outside JSON> {"text":"<34>","complete":false,"knowledge":{"facets":[{"id":"f1","status":"demonstrated"}]}}',
  );
  // A string that never closes takes everything after it.
  assert.equal(
    replySkeleton('{"complete":false,"text":"the learner said'),
    '{"complete":false,"text":<17 outside JSON>',
  );
  assert.equal(
    replySkeleton('```json\n{"complete":true}\n```'),
    '<8 outside JSON> {"complete":true}<3 outside JSON>',
  );
  assert.equal(replySkeleton(undefined), "");
  assert.equal(replySkeleton(`{"a":[${"1,".repeat(2000)}1]}`).length, 1503);
});

test("a rejected answer gets one correction, then fails plainly", async () => {
  const calls = [];
  let seen = 0;
  const g = gateway(['{"bad":1}', '{"ok":1}'], calls, {
    validate: (_job, answer) => {
      seen++;
      if (answer.bad) throw Error("wrong shape");
    },
  });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.equal(seen, 2);
  assert.ok(calls[1].input.includes("wrong shape"));
  const failing = gateway(['{"bad":1}', '{"bad":2}'], [], {
    validate: () => {
      throw Error("still wrong");
    },
  });
  await assert.rejects(failing.run("review-environment", {}), {
    code: "CLAUDE_INVALID_ANSWER",
  });
});

test("a last answer whose board hides its text gets one more try, about the board", async () => {
  const calls = [];
  const seen = [];
  const layout = () =>
    Object.assign(Error("The question's board hides some of its text"), {
      code: "BOARD_LAYOUT",
    });
  const g = gateway(['{"bad":1}', '{"cramped":1}', '{"ok":1}'], calls, {
    validate: (_job, answer, options) => {
      seen.push(options);
      if (answer.bad) throw Error("wrong shape");
      if (answer.cramped && options.final) throw layout();
    },
  });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.deepEqual(seen, [
    { final: false, layoutFinal: false },
    { final: true, layoutFinal: false },
    { final: true, layoutFinal: true },
  ]);
  assert.ok(calls[2].input.includes("board hides some of its text"));
  // The extra try is given once.
  const failing = gateway(['{"a":1}', '{"b":1}', '{"c":1}', '{"ok":1}'], [], {
    validate: (_job, answer) => {
      if (!answer.ok) throw layout();
    },
  });
  await assert.rejects(failing.run("review-environment", {}), {
    code: "CLAUDE_INVALID_ANSWER",
  });
});

test("a repeated request id joins the same call and never pays twice", async () => {
  const calls = [];
  const g = gateway(['{"ok":1}'], calls);
  const payload = { requestId: "same" };
  const [a, b] = await Promise.all([
    g.run("review-environment", payload),
    g.run("review-environment", payload),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(await g.run("review-environment", payload), a);
  assert.equal(calls.length, 1);
});

test("failures say what to do: usage limit, sign-in, wrong model", async () => {
  const fail = (result) => ({
    result: { type: "result", subtype: "error", is_error: true, result },
  });
  await assert.rejects(
    gateway([fail("You hit your limit")], []).run("review-environment", {}),
    {
      code: "CLAUDE_USAGE_LIMIT",
    },
  );
  await assert.rejects(
    gateway([fail("Not logged in")], []).run("review-environment", {}),
    {
      code: "CLAUDE_NOT_SIGNED_IN",
    },
  );
  await assert.rejects(
    gateway(
      [
        {
          model: "claude-haiku-5-5",
          result: { type: "result", subtype: "success", result: "{}" },
        },
      ],
      [],
    ).run("review-environment", {}),
    { code: "CLAUDE_WRONG_MODEL" },
  );
});

test("cancelling stops the running process", async () => {
  const cancel = new AbortController();
  const g = gateway(["hang"], []);
  const running = g.run("review-environment", {}, { signal: cancel.signal });
  setImmediate(() => cancel.abort());
  await assert.rejects(running, { code: "CLAUDE_CANCELLED" });
});

test("a request cancelled while queued never starts a process", async () => {
  const calls = [];
  const cancel = new AbortController();
  let first;
  const base = fakeSpawn(["hang"], calls);
  const g = createClaudeGateway({
    env,
    cwd: dir,
    maxRunning: 1,
    validate: () => {},
    spawn: (...args) => (first = base(...args)),
  });
  const blocker = g.run("review-environment", {}).catch(() => {});
  const queued = g.run("review-environment", {}, { signal: cancel.signal });
  await new Promise((r) => setImmediate(r));
  cancel.abort();
  first.kill();
  await blocker;
  await assert.rejects(queued, { code: "CLAUDE_CANCELLED" });
  assert.equal(calls.length, 1);
});

test("a joined call survives one caller leaving and stops when all have", async () => {
  const calls = [];
  let child;
  const base = fakeSpawn(["hang"], calls);
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    abandonedGraceMs: 0,
    spawn: (...args) => (child = base(...args)),
  });
  const a = new AbortController();
  const b = new AbortController();
  const payload = { requestId: "shared" };
  const first = g.run("review-environment", payload, { signal: a.signal });
  const second = g.run("review-environment", payload, { signal: b.signal });
  await new Promise((r) => setImmediate(r));
  a.abort();
  await new Promise((r) => setImmediate(r));
  assert.ok(!child.killed, "the other caller is still waiting");
  b.abort();
  await assert.rejects(first, { code: "CLAUDE_CANCELLED" });
  await assert.rejects(second, { code: "CLAUDE_CANCELLED" });
  assert.equal(calls.length, 1);
});

test("a retry of a request whose every caller left starts afresh instead of inheriting the cancellation", async () => {
  // The stopped process takes a moment to exit, as a real one does.
  const children = [];
  const spawn = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      setTimeout(() => child.emit("close", null), 20);
    };
    if (children.push(child) > 1)
      setImmediate(() => {
        const model = args[args.indexOf("--model") + 1];
        child.stdout.write(
          `${JSON.stringify({ type: "system", subtype: "init", model: `claude-${model}-5-5` })}\n`,
        );
        child.stdout.write(
          `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '{"ok":2}' })}\n`,
        );
        child.stdout.end();
        child.emit("close", 0);
      });
    return child;
  };
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 0,
  });
  const payload = { requestId: "reloaded" };
  const left = new AbortController();
  const first = g.run("review-environment", payload, { signal: left.signal });
  await new Promise((r) => setImmediate(r));
  left.abort();
  // The page reloads and asks again before the first process has exited.
  const retry = g.run("review-environment", payload);
  await assert.rejects(first, { code: "CLAUDE_CANCELLED" });
  assert.deepEqual(await retry, { ok: 2 });
  assert.equal(children.length, 2);
  // The stopped call's cleanup left the finished answer reachable by its id.
  assert.deepEqual(await g.run("review-environment", payload), { ok: 2 });
  assert.equal(children.length, 2);
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** A process the test finishes or streams into by hand. */
function manualSpawn() {
  const children = [];
  const spawn = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      if (child.killed) return;
      child.killed = true;
      child.emit("close", null);
    };
    child.write = (event) => child.stdout.write(`${JSON.stringify(event)}\n`);
    const model = args[args.indexOf("--model") + 1];
    child.init = () =>
      child.write({
        type: "system",
        subtype: "init",
        model: `claude-${model}-5-5`,
      });
    child.delta = (text) =>
      child.write({
        type: "stream_event",
        event: { delta: { type: "text_delta", text } },
      });
    child.finish = (result) => {
      child.write({
        type: "result",
        subtype: "success",
        is_error: false,
        result,
      });
      child.stdout.end();
      child.emit("close", 0);
    };
    children.push(child);
    return child;
  };
  return { spawn, children };
}

test("a call stopped by its task timeout says it timed out", async () => {
  const { spawn, children } = manualSpawn();
  const rows = [];
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    profileFor: (operation, payload) => ({
      ...taskProfile(operation, payload),
      timeoutMs: 30,
    }),
    usageLog: (row) => rows.push(row),
  });
  await assert.rejects(g.run("review-environment", { requestId: "slow" }), {
    code: "CLAUDE_TIMEOUT",
    message: /did not finish in time/,
  });
  assert.ok(children[0].killed);
  assert.equal(rows.at(-1)?.outcome, "timeout");
});

test("a caller leaving does not stop a call a reload rejoins within the grace period", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 200,
  });
  const payload = { requestId: "reload" };
  const left = new AbortController();
  g.run("review-environment", payload, { signal: left.signal }).catch(() => {});
  await tick();
  left.abort();
  await tick(20);
  assert.ok(!children[0].killed, "still running inside the grace period");
  const rejoined = g.run("review-environment", payload);
  await tick(250);
  assert.ok(!children[0].killed, "the rejoin cancelled the pending stop");
  children[0].init();
  children[0].finish('{"ok":1}');
  assert.deepEqual(await rejoined, { ok: 1 });
  assert.equal(children.length, 1);
});

test("busy counts running calls and answers a reloaded page has yet to collect", async () => {
  const { spawn, children } = manualSpawn();
  let clock = 1000;
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
    now: () => clock,
  });
  assert.equal(g.busy(), 0);
  const payload = { requestId: "owed" };
  const left = new AbortController();
  const running = g.run("review-environment", payload, {
    signal: left.signal,
  });
  await tick();
  assert.equal(g.busy(), 1, "a running call");
  left.abort();
  assert.equal(g.busy(), 1, "a call in its reload grace period");
  children[0].init();
  children[0].finish('{"ok":1}');
  await running;
  await tick();
  assert.equal(g.busy(), 1, "an answer nobody has collected yet");
  assert.deepEqual(await g.run("review-environment", payload), { ok: 1 });
  assert.equal(g.busy(), 0, "collected by the resend");

  // An answer nobody comes back for stops counting after the grace period.
  const gone = new AbortController();
  const second = g.run(
    "review-environment",
    { requestId: "never" },
    { signal: gone.signal },
  );
  await tick();
  gone.abort();
  children[1].init();
  children[1].finish('{"ok":2}');
  await second;
  await tick();
  assert.equal(g.busy(), 1);
  clock += 60_001;
  assert.equal(g.busy(), 0);
});

test("a call nobody rejoins is stopped after the grace period and logged cancelled", async () => {
  const { spawn, children } = manualSpawn();
  const rows = [];
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60,
    usageLog: (row) => rows.push(row),
  });
  const left = new AbortController();
  const running = g.run(
    "review-environment",
    { requestId: "gone" },
    { signal: left.signal },
  );
  await tick();
  left.abort();
  await tick(20);
  assert.ok(!children[0].killed);
  await assert.rejects(running, { code: "CLAUDE_CANCELLED" });
  assert.ok(children[0].killed);
  assert.ok(
    rows.some((row) => /cancel/i.test(JSON.stringify(row))),
    JSON.stringify(rows),
  );
});

test("a classroom call is stopped as soon as its caller leaves; other calls keep the grace", async () => {
  for (const operation of [
    "classroom",
    "classroom-turn",
    "classroom-figure",
    "classroom-picture",
    "class-plan",
  ]) {
    const { spawn, children } = manualSpawn();
    const rows = [];
    const g = createClaudeGateway({
      env,
      cwd: dir,
      validate: () => {},
      spawn,
      abandonedGraceMs: 60_000,
      usageLog: (row) => rows.push(row),
    });
    const left = new AbortController();
    const running = g.run(
      operation,
      { requestId: "cancelled" },
      { signal: left.signal },
    );
    await tick();
    assert.equal(children.length, 1, operation);
    left.abort();
    assert.ok(children[0].killed, `${operation} stopped at once`);
    await assert.rejects(running, { code: "CLAUDE_CANCELLED" });
    await tick();
    assert.equal(g.busy(), 0, `${operation} no longer holds the relay`);
    assert.ok(
      rows.some((row) => /cancel/i.test(JSON.stringify(row))),
      JSON.stringify(rows),
    );
  }

  // Any other operation with a request id still waits for a reload.
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
  });
  const left = new AbortController();
  g.run("tutor", { requestId: "reload" }, { signal: left.signal }).catch(
    () => {},
  );
  await tick();
  left.abort();
  await tick(20);
  assert.ok(!children[0].killed, "tutor keeps its grace");
  assert.equal(g.busy(), 1);
  children[0].init();
  children[0].finish('{"ok":1}');
  await tick();
});

test("identical classroom callers join one call, which stops when the last one leaves", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
  });
  const payload = { requestId: "shared" };
  const a = new AbortController();
  const b = new AbortController();
  g.run("classroom", payload, { signal: a.signal }).catch(() => {});
  const second = g.run("classroom", payload, { signal: b.signal });
  await tick();
  assert.equal(children.length, 1, "the second caller joined the first");
  a.abort();
  await tick(20);
  assert.ok(!children[0].killed, "one caller is still waiting");
  b.abort();
  assert.ok(children[0].killed);
  await assert.rejects(second, { code: "CLAUDE_CANCELLED" });
});

test("the operations that get no grace can be named by the caller", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
    noGraceOperations: ["tutor"],
  });
  const tutor = new AbortController();
  const classroom = new AbortController();
  g.run("tutor", { requestId: "t" }, { signal: tutor.signal }).catch(() => {});
  g.run("classroom", { requestId: "c" }, { signal: classroom.signal }).catch(
    () => {},
  );
  await tick();
  tutor.abort();
  classroom.abort();
  await tick(20);
  assert.ok(children[0].killed, "tutor was named");
  assert.ok(!children[1].killed, "classroom was not");
  children[1].init();
  children[1].finish('{"ok":1}');
  await tick();
});

test("a caller joining a streaming call gets the latest text now and the rest later", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 200,
  });
  const payload = { requestId: "stream" };
  const first = [];
  const second = [];
  const left = new AbortController();
  g.run("tutor", payload, {
    signal: left.signal,
    onText: (t) => first.push(t),
  }).catch(() => {});
  await tick();
  children[0].init();
  children[0].delta('{"text":"Hel');
  await tick();
  assert.deepEqual(first, ["Hel"]);
  left.abort();
  const joined = g.run("tutor", payload, { onText: (t) => second.push(t) });
  assert.deepEqual(second, ["Hel"], "replayed at once");
  children[0].delta('lo","complete":false}');
  await tick();
  children[0].finish('{"text":"Hello","complete":false}');
  assert.equal((await joined).text, "Hello");
  assert.deepEqual(second, ["Hel", "Hello"]);
  assert.deepEqual(first, ["Hel"], "a caller that left hears nothing more");
  assert.equal(children.length, 1);
});

test("a call without a request id is stopped at once when its caller leaves", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
  });
  const left = new AbortController();
  const running = g.run("review-environment", {}, { signal: left.signal });
  await tick();
  left.abort();
  await assert.rejects(running, { code: "CLAUDE_CANCELLED" });
  assert.ok(children[0].killed);
});

test("the reply's text can be read as it is written", () => {
  const read = textFieldReader();
  assert.equal(read('{"te'), "");
  assert.equal(read('xt":"Why'), "Why");
  assert.equal(read(' \\"so\\"\\n\\u00'), 'Why "so"\n');
  assert.equal(read('e9?","complete":false,"text":"no"}'), 'Why "so"\n\u00e9?');
  const nested = textFieldReader();
  assert.equal(
    nested('{"knowledge":{"text":"hidden"},"note":"text","text":"shown"}'),
    "shown",
  );
  const valueNamedText = textFieldReader();
  assert.equal(valueNamedText('{"a":"text","b":"nope"}'), "");
});

test("streamed text arrives before the answer, and a correction clears it", async () => {
  const seen = [];
  const deltas = ['{"text":"Hel', 'lo","complete":false}'];
  const spawn = (binary, args) => {
    assert.ok(args.includes("--include-partial-messages"));
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" })}\n`,
      );
      for (const text of deltas)
        child.stdout.write(
          `${JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text } } })}\n`,
        );
      child.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: deltas.join("") })}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
  let rejected = false;
  const g = createClaudeGateway({
    env,
    cwd: dir,
    spawn,
    validate: () => {
      if (!rejected) {
        rejected = true;
        throw Error("again");
      }
    },
  });
  const answer = await g.run("tutor", {}, { onText: (t) => seen.push(t) });
  assert.equal(answer.text, "Hello");
  assert.deepEqual(seen, ["Hel", "Hello", "", "Hel", "Hello"]);
});

test("a lesson-chat reply streams its text, an invalid section is corrected, and a lesson never streams", async () => {
  const payload = {
    requestId: "chat-1",
    sectionIds: ["idea", "worked"],
    lesson: "## idea: The idea",
  };
  const replies = [
    ['{"text":"Look he', 're","section":"nowhere"}'],
    ['{"text":"Look he', 're","section":"worked"}'],
  ];
  const spawn = (binary, args) => {
    assert.ok(args.includes("--include-partial-messages"));
    const deltas = replies.shift();
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      const model = args[args.indexOf("--model") + 1];
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: `claude-${model}-5-5` })}\n`,
      );
      for (const text of deltas)
        child.stdout.write(
          `${JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text } } })}\n`,
        );
      child.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: deltas.join("") })}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
  const g = createClaudeGateway({
    env,
    cwd: dir,
    spawn,
    validate: validateAnswer,
  });
  const seen = [];
  const answer = await g.run("lesson-chat", payload, {
    onText: (t) => seen.push(t),
  });
  assert.deepEqual(answer, { text: "Look here", section: "worked" });
  // Text streams as written, with no gate; the rejected reply's text is
  // cleared and the correction streams afresh.
  assert.deepEqual(seen, ["Look he", "Look here", "", "Look he", "Look here"]);
  // A lesson's top-level object has no text field, so nothing streams.
  const lessonSeen = [];
  const lessonReply = [
    '{"requestId":"l-1","gapId":"g","lesson":{"sections":[{"blocks":[{"text":"deep"}]}]}}',
  ];
  replies.push(lessonReply, lessonReply);
  await g
    .run(
      "lesson",
      { requestId: "l-1", gapId: "g" },
      { onText: (t) => lessonSeen.push(t) },
    )
    .catch(() => {});
  assert.deepEqual(lessonSeen.filter(Boolean), []);
});

const usageRows = () => {
  const rows = [];
  return { rows, log: (row) => rows.push(row) };
};
const resultEvent = (extra = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: '{"ok":1}',
  total_cost_usd: 0.0123,
  usage: {
    input_tokens: 120,
    output_tokens: 45,
    cache_read_input_tokens: 90,
    cache_creation_input_tokens: 30,
  },
  duration_ms: 1200,
  duration_api_ms: 900,
  num_turns: 2,
  ...extra,
});
const fullReply = (extra = {}) => ({
  model: "claude-sonnet-5-5",
  result: resultEvent(extra),
});

test("a successful call logs exactly one measured row", async () => {
  const { rows, log } = usageRows();
  const g = gateway([fullReply()], [], { usageLog: log });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.v, 1);
  assert.equal(row.at, new Date(row.at).toISOString());
  assert.equal(row.operation, "review-environment");
  assert.equal(row.attempt, 0);
  assert.equal(row.alias, "sonnet");
  assert.equal(row.effort, "low");
  assert.equal(row.model, "claude-sonnet-5-5");
  assert.equal(row.costUsd, 0.0123);
  assert.equal(row.inputTokens, 120);
  assert.equal(row.outputTokens, 45);
  assert.equal(row.cacheReadTokens, 90);
  assert.equal(row.cacheWriteTokens, 30);
  assert.equal(row.numTurns, 2);
  assert.equal(row.apiDurationMs, 900);
  assert.equal(row.firstTextMs, null);
  assert.equal(row.outcome, "accepted");
  assert.ok(Number.isInteger(row.durationMs) && row.durationMs >= 0);
});

test("a rejected reply then a valid correction logs both attempts", async () => {
  const { rows, log } = usageRows();
  const g = gateway(['{"bad":1}', '{"ok":1}'], [], {
    usageLog: log,
    validate: (_job, answer) => {
      if (answer.bad) throw Error("wrong shape");
    },
  });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.deepEqual(
    rows.map((row) => [row.attempt, row.outcome]),
    [
      [0, "rejected"],
      [1, "accepted"],
    ],
  );
});

test("onRejected hears each rejected reply with the validator's reason", async () => {
  const heard = [];
  const g = gateway(['{"bad":1}', '{"ok":1}'], [], {
    onRejected: (event) => heard.push(event),
    validate: (_job, answer) => {
      if (answer.bad) throw Error("wrong shape");
    },
  });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.deepEqual(heard, [
    {
      operation: "review-environment",
      attempt: 0,
      problem: "wrong shape",
      text: '{"bad":1}',
    },
  ]);
});

test("a failed call logs its failure outcome and null measurements", async () => {
  const { rows, log } = usageRows();
  const g = gateway(
    [
      {
        result: {
          type: "result",
          subtype: "error",
          is_error: true,
          result: "You hit your limit",
        },
      },
    ],
    [],
    { usageLog: log },
  );
  await assert.rejects(g.run("review-environment", {}), {
    code: "CLAUDE_USAGE_LIMIT",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome, "usage-limit");
  assert.equal(rows[0].costUsd, null);
  assert.equal(rows[0].inputTokens, null);
  assert.equal(rows[0].apiDurationMs, null);
});

test("usage rows carry no prompt, reply or request id content", async () => {
  const { rows, log } = usageRows();
  const marker = "SECRET-PROMPT-MARKER-42";
  const g = gateway(
    [
      {
        model: "claude-sonnet-5-5",
        result: resultEvent({
          result: `{"text":"REPLY-${marker}"}`,
          stderr: `STDERR-${marker}`,
        }),
      },
    ],
    [],
    { usageLog: log },
  );
  const requestId = "REQ-SECRET-7";
  assert.deepEqual(
    await g.run("review-environment", { requestId, note: marker }),
    {
      text: `REPLY-${marker}`,
    },
  );
  assert.equal(rows.length, 1);
  const line = JSON.stringify(rows[0]);
  for (const secret of [marker, requestId]) assert.ok(!line.includes(secret));
  assert.deepEqual(Object.keys(rows[0]).sort(), [
    "alias",
    "apiDurationMs",
    "at",
    "attempt",
    "cacheReadTokens",
    "cacheWriteTokens",
    "costUsd",
    "durationMs",
    "effort",
    "firstTextMs",
    "inputTokens",
    "model",
    "numTurns",
    "operation",
    "outcome",
    "outputTokens",
    "v",
  ]);
});

test("a throwing usage sink never fails the call", async () => {
  const warn = console.warn;
  const warnings = [];
  console.warn = (message) => warnings.push(message);
  try {
    const g = gateway([fullReply()], [], {
      usageLog: () => {
        throw Error("disk full");
      },
    });
    assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /usage log failed/);
});

test("the path sink appends private JSONL and rotates above the limit", async () => {
  const logs = mkdtempSync(join(tmpdir(), "claude-usage-"));
  const file = join(logs, "claude-usage.jsonl");
  const g = gateway([fullReply(), fullReply(), fullReply()], [], {
    usageLog: file,
    usageLogMaxBytes: 1,
  });
  await g.run("review-environment", {});
  const firstLines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(firstLines.length, 1);
  assert.equal(JSON.parse(firstLines[0]).operation, "review-environment");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  await g.run("review-environment", {});
  assert.equal(readFileSync(`${file}.1`, "utf8").trim().split("\n").length, 1);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
  await g.run("review-environment", {});
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(`${file}.1`, "utf8").trim().split("\n").length, 1);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
});

test("a streamed call records the time to its first text", async () => {
  const { rows, log } = usageRows();
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-5-5" })}\n`,
      );
      child.stdout.write(
        `${JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text: '{"text":"Hi"' } } })}\n`,
      );
      child.stdout.write(
        `${JSON.stringify(resultEvent({ result: '{"text":"Hi"}' }))}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
  const g = createClaudeGateway({
    env,
    cwd: dir,
    spawn,
    validate: () => {},
    usageLog: log,
  });
  assert.deepEqual(await g.run("tutor", {}, { onText: () => {} }), {
    text: "Hi",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome, "accepted");
  assert.ok(
    Number.isInteger(rows[0].firstTextMs) && rows[0].firstTextMs >= 0,
    String(rows[0].firstTextMs),
  );
});

const sampleNames = (store, operation = "review-environment") =>
  readdirSync(join(store, operation)).sort();
const readSample = (store, operation = "review-environment") => {
  const names = sampleNames(store, operation);
  return JSON.parse(
    readFileSync(join(store, operation, names[names.length - 1]), "utf8"),
  );
};

test("a profile override changes the model and effort the CLI runs with", async () => {
  const calls = [];
  const { rows, log } = usageRows();
  const g = gateway(
    [{ model: "claude-opus-5-5", result: resultEvent() }],
    calls,
    {
      usageLog: log,
      profileFor: (operation, payload) => ({
        ...taskProfile(operation, payload),
        model: "opus",
        effort: "xhigh",
      }),
    },
  );
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.equal(calls[0].args[calls[0].args.indexOf("--model") + 1], "opus");
  assert.equal(calls[0].args[calls[0].args.indexOf("--effort") + 1], "xhigh");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].alias, "opus");
  assert.equal(rows[0].effort, "xhigh");
  assert.equal(rows[0].model, "claude-opus-5-5");
});

test("replay samples capture one private JSON per finished call", async () => {
  const store = mkdtempSync(join(tmpdir(), "claude-replay-"));
  const g = gateway([fullReply()], [], { replaySamples: store });
  const payload = { requestId: "req-1", note: "value" };
  assert.deepEqual(await g.run("review-environment", payload), { ok: 1 });
  const names = sampleNames(store);
  assert.equal(names.length, 1);
  assert.match(
    names[0],
    /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{8}\.json$/,
  );
  const file = join(store, "review-environment", names[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const sample = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(sample.v, 1);
  assert.equal(sample.at, new Date(sample.at).toISOString());
  assert.equal(sample.operation, "review-environment");
  assert.deepEqual(sample.payload, payload);
  assert.deepEqual(sample.answer, { ok: 1 });
  assert.equal(sample.outcome, "accepted");
  assert.equal(sample.alias, "sonnet");
  assert.equal(sample.effort, "low");
  assert.equal(sample.model, "claude-sonnet-5-5");
  assert.equal(sample.costUsd, 0.0123);
  assert.equal(typeof sample.durationMs, "number");
  assert.equal(sample.attempts, 1);
});

test("replay capture records a rejected answer as invalid", async () => {
  const store = mkdtempSync(join(tmpdir(), "claude-replay-"));
  const g = gateway(
    [
      {
        model: "claude-sonnet-5-5",
        result: resultEvent({ result: '{"bad":1}' }),
      },
      {
        model: "claude-sonnet-5-5",
        result: resultEvent({ result: '{"bad":2}' }),
      },
    ],
    [],
    {
      replaySamples: store,
      validate: () => {
        throw Error("still wrong");
      },
    },
  );
  await assert.rejects(g.run("review-environment", {}), {
    code: "CLAUDE_INVALID_ANSWER",
  });
  const sample = readSample(store);
  assert.equal(sample.outcome, "invalid");
  assert.equal(sample.answer, null);
  assert.equal(sample.attempts, 2);
  assert.equal(sample.costUsd, 0.0123 + 0.0123);
});

test("a broken replay store never fails a call", async () => {
  const blocker = join(dir, "not-a-directory");
  writeFileSync(blocker, "");
  const warn = console.warn;
  const warnings = [];
  console.warn = (message) => warnings.push(message);
  try {
    const g = gateway([fullReply()], [], {
      replaySamples: join(blocker, "samples"),
    });
    assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  } finally {
    console.warn = warn;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /replay sample failed/i);
});

test("a correction shows the model its own rejected reply, bounded", async () => {
  const calls = [];
  const g = gateway(['{"bad":1,"note":"REJECTED-MARKER"}', '{"ok":1}'], calls, {
    validate: (_job, answer) => {
      if (answer.bad) throw Error("wrong shape");
    },
  });
  assert.deepEqual(await g.run("review-environment", {}), { ok: 1 });
  assert.ok(!calls[0].input.includes("REJECTED-MARKER"));
  assert.ok(calls[1].input.includes("REJECTED-MARKER"));
  assert.ok(calls[1].input.includes("wrong shape"));
  assert.ok(calls[1].input.includes("Your own previous answer"));
  const out = correctionPrompt("U", "why", "y".repeat(50), 10);
  assert.ok(out.startsWith("U\n\nYour previous answer was rejected: why\n"));
  assert.ok(out.includes("y".repeat(10)) && !out.includes("y".repeat(11)));
  assert.match(out, /40 more characters not shown/);
  assert.ok(out.endsWith("Return the complete corrected JSON object."));
  assert.doesNotMatch(correctionPrompt("U", "why", ""), /Your own previous/);
});

test("a fresh request id is never answered from an earlier answer", async () => {
  const calls = [];
  const g = gateway(['{"n":1}', '{"n":2}'], calls);
  assert.deepEqual(await g.run("review-environment", { requestId: "one" }), { n: 1 }); // prettier-ignore
  assert.deepEqual(await g.run("review-environment", { requestId: "two" }), { n: 2 }); // prettier-ignore
  assert.equal(calls.length, 2);
});

test("an accepted reply's shape is logged as counts, never text", () => {
  const generate = { operation: "generate", payload: {} };
  assert.deepEqual(
    replyShape(generate, { prompt: "abc", parts: ["de", "f"] }),
    { parts: 2, questionChars: 6 },
  );
  assert.deepEqual(replyShape(generate, { prompt: "abc" }), {
    parts: null,
    questionChars: 3,
  });
  const tutor = { operation: "tutor", payload: { stage: { part: 1, of: 3 } } };
  assert.deepEqual(replyShape(tutor, { partComplete: true }), {
    part: 1,
    ofParts: 3,
    partComplete: true,
  });
  assert.deepEqual(replyShape({ operation: "tutor", payload: {} }, {}), {});
  assert.deepEqual(replyShape({ operation: "assess", payload: {} }, {}), {});
});

test("a tutor reply logs its mode, turn, outcome and help as counts", () => {
  const dialogue = {
    operation: "tutor",
    payload: {
      mode: "terminal-dialogue",
      messages: [{ text: "secret one" }, { text: "secret two" }],
      stage: { part: 3, of: 3 },
    },
  };
  const shape = replyShape(dialogue, {
    text: "secret reply",
    complete: true,
    outcome: "solved",
    help: { nudges: ["a"], hints: [], gives: ["b", "c"], offers: [] },
    knowledge: {
      facets: [
        { id: "a", status: "demonstrated", note: "secret note" },
        { id: "b", status: "gap" },
      ],
    },
  });
  assert.deepEqual(shape, {
    mode: "terminal-dialogue",
    turn: 2,
    complete: true,
    verdict: "solved",
    help: { nudges: 1, hints: 0, gives: 2, offers: 0 },
    facets: { demonstrated: 1, implied: 0, gap: 1 },
    part: 3,
    ofParts: 3,
    partComplete: false,
  });
  assert.doesNotMatch(JSON.stringify(shape), /secret|"a"|"b"/);
  const review = {
    operation: "tutor",
    payload: {
      mode: "terminal-review",
      messages: [{}],
      review: { openGaps: [] },
    },
  };
  assert.deepEqual(replyShape(review, { text: "secret" }), {
    mode: "terminal-review",
    turn: 1,
    openGaps: 0,
  });
  assert.deepEqual(
    replyShape({ operation: "tutor", payload: { mode: "other" } }, {}),
    {},
  );
});

test("the generate review stage delivers a revision, the writer's question when it finds nothing, and never blocks on its own failure", async () => {
  const writer = {
    title: "Upload retries",
    prompt: "Facts.",
    parts: ["Ask one?", "Ask two?"],
    starter: "",
    rubric: ["Line one.", "Line two."],
    contract: { track: "PE", depth: 2 },
    scopeDefinitions: [{ id: "s" }],
    estimatedSolveSeconds: 300,
    partSolveSeconds: [120, 180],
  };
  const profileFor = (operation) => ({
    ...taskProfile(operation),
    review: { model: "sonnet", effort: "medium" },
  });
  const payload = { requestId: "r", contract: { track: "PE", depth: 2 } };
  const run = async (reviewReply) => {
    const calls = [];
    const rows = [];
    const text = (reply) =>
      typeof reply === "string" || reply?.result
        ? reply
        : JSON.stringify(reply);
    const answer = await gateway([text(writer), text(reviewReply)], calls, {
      profileFor,
      usageLog: (row) => rows.push(row),
    }).run("generate", { ...payload, requestId: `r-${Math.random()}` });
    return { answer, calls, rows };
  };

  const ok = await run({ verdict: "ok" });
  assert.deepEqual(ok.answer, writer);
  assert.equal(ok.calls.length, 2);
  const reviewArgs = ok.calls[1].args;
  assert.equal(reviewArgs[reviewArgs.indexOf("--model") + 1], "sonnet");
  assert.match(
    ok.calls[1].input,
    /\\"question\\":\{\\"title\\":\\"Upload retries\\"/,
  );
  assert.deepEqual(
    ok.rows.map((row) => [
      row.stage ?? "write",
      row.alias,
      row.outcome,
      row.review,
    ]),
    [
      ["write", "opus", "accepted", undefined],
      ["review", "sonnet", "accepted", "ok"],
    ],
  );

  const revised = await run({
    verdict: "revised",
    changes: ["Cut a rubric element the ask does not name."],
    ...writer,
    rubric: ["Line one.", "Line two, narrowed."],
    // A reviewer cannot move the assessed scope.
    scopeDefinitions: [{ id: "other" }],
    contract: { track: "PY", depth: 1 },
  });
  assert.deepEqual(revised.answer.rubric, ["Line one.", "Line two, narrowed."]);
  assert.deepEqual(revised.answer.scopeDefinitions, writer.scopeDefinitions);
  assert.deepEqual(revised.answer.contract, writer.contract);
  assert.equal(revised.rows[1].review, "revised");
  assert.equal(revised.rows[1].changes, 1);

  for (const broken of [
    "not json",
    { verdict: "maybe" },
    { verdict: "revised", prompt: "Only one field." },
    { verdict: "revised", ...writer, rubric: ["Too few lines."] },
    {
      result: {
        type: "result",
        subtype: "error",
        is_error: true,
        result: "boom",
      },
    },
  ]) {
    const kept = await run(broken);
    assert.deepEqual(kept.answer, writer, JSON.stringify(broken));
    assert.notEqual(kept.rows[1].outcome, "accepted");
  }

  const single = [];
  await gateway([JSON.stringify(writer)], single, {
    profileFor: (operation) => ({
      ...taskProfile(operation),
      review: undefined,
    }),
  }).run("generate", payload);
  assert.equal(single.length, 1, "no review stage without a review profile");
});

test("a revision that fails validation keeps the writer's question", async () => {
  const writer = {
    title: "T",
    prompt: "P",
    parts: ["One?"],
    starter: "",
    rubric: ["R"],
    scopeDefinitions: [{ id: "s" }],
  };
  const answer = await gateway(
    [
      JSON.stringify(writer),
      JSON.stringify({ verdict: "revised", ...writer, prompt: "BAD" }),
    ],
    [],
    {
      profileFor: (operation) => ({
        ...taskProfile(operation),
        review: { model: "sonnet", effort: "medium" },
      }),
      validate: (_job, a) => {
        if (a.prompt === "BAD") throw Error("invalid");
      },
    },
  ).run("generate", { requestId: "v" });
  assert.equal(answer.prompt, "P");
});

test("a classroom figure reply is {requestId, svg, description}, with safe svg or none", () => {
  const job = { operation: "classroom-figure", payload: { requestId: "r1" } };
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><text x="10" y="30" font-size="16">Queue</text></svg>';
  assert.doesNotThrow(() =>
    validateAnswer(job, { requestId: "r1", svg, description: "A queue." }),
  );
  // An empty svg means no figure would help.
  assert.doesNotThrow(() =>
    validateAnswer(job, { requestId: "r1", svg: "", description: "" }),
  );
  const rejects = (answer, pattern) =>
    assert.throws(() => validateAnswer(job, answer), pattern);
  rejects({ requestId: "other", svg, description: "" }, /requestId/);
  rejects({ requestId: "r1", svg: 3, description: "" }, /svg must be a string/);
  rejects({ requestId: "r1", svg }, /description/);
  rejects(
    { requestId: "r1", svg, description: "x".repeat(401) },
    /description/,
  );
  rejects({ requestId: "r1", svg, description: "", extra: 1 }, /extra/);
  rejects(
    {
      requestId: "r1",
      svg: '<svg viewBox="0 0 8 8"><script>alert(1)</script></svg>',
      description: "",
    },
    /svg cannot be used/,
  );
  rejects(
    { requestId: "r1", svg: "<p>no figure</p>", description: "" },
    /svg cannot be used/,
  );
});

test("a classroom picture reply is {requestId, choice, description, screen}, checked against the candidates", () => {
  const job = {
    operation: "classroom-picture",
    payload: { requestId: "r1", candidates: [{ number: 1 }, { number: 2 }] },
  };
  const ok = (number, over = {}) => ({
    number,
    watermark: false,
    person: false,
    product: false,
    ...over,
  });
  const screen = [ok(1), ok(2)];
  assert.doesNotThrow(() =>
    validateAnswer(job, {
      requestId: "r1",
      choice: 2,
      description: "A rack.",
      screen,
    }),
  );
  assert.doesNotThrow(() =>
    validateAnswer(job, {
      requestId: "r1",
      choice: 0,
      description: "",
      screen,
    }),
  );
  const rejects = (answer, pattern) =>
    assert.throws(() => validateAnswer(job, { screen, ...answer }), pattern);
  rejects({ requestId: "x", choice: 1, description: "A." }, /requestId/);
  rejects({ requestId: "r1", choice: 3, description: "A." }, /choice/);
  rejects({ requestId: "r1", choice: -1, description: "" }, /choice/);
  rejects({ requestId: "r1", choice: 1.5, description: "A." }, /choice/);
  rejects({ requestId: "r1", choice: "1", description: "A." }, /choice/);
  rejects({ requestId: "r1", description: "A." }, /choice/);
  rejects({ requestId: "r1", choice: 1 }, /description/);
  rejects(
    { requestId: "r1", choice: 1, description: "x".repeat(401) },
    /description/,
  );
  rejects({ requestId: "r1", choice: 0, description: "A rack." }, /empty/);
  rejects({ requestId: "r1", choice: 1, description: "  " }, /what the chosen/);
  rejects({ requestId: "r1", choice: 1, description: "A.", extra: 1 }, /extra/);
  // screen: one entry per candidate, in order, three booleans each.
  for (const bad of [
    undefined,
    "none",
    [],
    [ok(1)],
    [ok(1), ok(2), ok(3)],
    [ok(2), ok(1)],
    [ok(1), { ...ok(2), person: "no" }],
    [ok(1), { number: 2, watermark: false, person: false }],
    [ok(1), { ...ok(2), logo: false }],
    [ok(1), null],
  ])
    rejects(
      { requestId: "r1", choice: 0, description: "", screen: bad },
      /screen must be an array of 2 entries/,
    );
  // A candidate marked for any refusal is never the choice; 0 still is.
  for (const mark of ["watermark", "person", "product"]) {
    const marked = [ok(1), ok(2, { [mark]: true })];
    rejects(
      { requestId: "r1", choice: 2, description: "A.", screen: marked },
      new RegExp(`Candidate 2 is marked ${mark} in screen`),
    );
    assert.doesNotThrow(() =>
      validateAnswer(job, {
        requestId: "r1",
        choice: 1,
        description: "A.",
        screen: marked,
      }),
    );
    assert.doesNotThrow(() =>
      validateAnswer(job, {
        requestId: "r1",
        choice: 0,
        description: "",
        screen: marked,
      }),
    );
  }
  rejects(
    {
      requestId: "r1",
      choice: 1,
      description: "A.",
      screen: [ok(1, { person: true, product: true }), ok(2)],
    },
    /marked person and product/,
  );
});

test("a classroom picture request sends each candidate as a labelled image and keeps the policy in the system prompt", async () => {
  const calls = [];
  const g = gateway(
    [
      '{"requestId":"p1","choice":1,"description":"A server rack.","screen":[{"number":1,"watermark":false,"person":false,"product":false}]}',
    ],
    calls,
    { validate: validateAnswer },
  );
  const answer = await g.run(
    "classroom-picture",
    {
      requestId: "p1",
      picturePolicy: "POLICY-TEXT",
      slide: { title: "Racks", script: "s", blocks: [] },
      shows: "a rack",
      alt: "A rack",
      candidates: [{ number: 1, title: "Rack", source: "web" }],
    },
    {
      attachments: [
        {
          label: "Candidate image 1: Rack (web search)",
          mediaType: "image/jpeg",
          data: "QUJD",
        },
      ],
    },
  );
  assert.equal(answer.choice, 1);
  const call = calls[0];
  const system = call.args[call.args.indexOf("--system-prompt") + 1] ?? "";
  assert.ok(
    system.includes("POLICY-TEXT") ||
      call.args.join(" ").includes("POLICY-TEXT"),
  );
  const message = JSON.parse(call.input.trim().split("\n")[0]);
  const content = message.message.content;
  assert.equal(content[1].text, "Candidate image 1: Rack (web search)");
  assert.deepEqual(content[2], {
    type: "image",
    source: { type: "base64", media_type: "image/jpeg", data: "QUJD" },
  });
  assert.ok(!content[0].text.includes("POLICY-TEXT"));
});

test("the classroom figure task's instructions carry the drawing rules", () => {
  const text = taskInstructions("classroom-figure", {});
  for (const phrase of [
    "match the script and the other blocks exactly",
    "dimension line with a tick at each end",
    "break mark",
    "14 px or larger",
    "return an empty svg",
    "Return {requestId, svg, description}",
  ])
    assert.ok(text.includes(phrase), phrase);
});

test("the classroom correction shows the whole rejected class and asks for a minimal fix", async () => {
  assert.equal(taskProfile("classroom").rejectedMax, 64_000);
  assert.ok(taskProfile("classroom-figure").rejectedMax > 6000);
  assert.equal(taskProfile("tutor").rejectedMax, undefined);
  const big = `{"bad":true,"pad":"${"x".repeat(40_000)}","tail":"END-MARKER"}`;
  const calls = [];
  const g = gateway([big, '{"ok":1}'], calls, {
    validate: (_job, answer) => {
      if (answer.bad) throw Error("slide s9 is wrong");
    },
  });
  assert.deepEqual(await g.run("classroom", { requestId: "deck" }), { ok: 1 });
  assert.ok(calls[1].input.includes("END-MARKER"));
  assert.match(calls[1].input, /change nothing else that was fine/);
  assert.doesNotMatch(calls[1].input, /more characters not shown/);
});

test("a streamed call that goes silent is stopped as stalled and started once more", async () => {
  const { spawn, children } = manualSpawn();
  const rows = [];
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    profileFor: (operation, payload) => ({
      ...taskProfile(operation, payload),
      idleMs: 40,
    }),
    usageLog: (row) => rows.push(row),
  });
  const texts = [];
  const run = g.run("review-environment", { requestId: "idle" }, { onText: (t) => texts.push(t) }); // prettier-ignore
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(children.length, 2, "one retry after the stall");
  assert.ok(children[0].killed);
  children[1].init();
  children[1].finish('{"n":1}');
  assert.deepEqual(await run, { n: 1 });
  assert.equal(rows[0]?.outcome, "stalled");

  // Output keeps the call alive; a second stall is not retried again.
  const second = manualSpawn();
  const g2 = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn: second.spawn,
    profileFor: (operation, payload) => ({
      ...taskProfile(operation, payload),
      idleMs: 40,
    }),
  });
  const stuck = g2.run("review-environment", { requestId: "idle2" }, { onText: () => {} }); // prettier-ignore
  const outcome = assert.rejects(stuck, { code: "CLAUDE_STALLED" });
  await new Promise((r) => setTimeout(r, 30));
  second.children[0].delta("{");
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    !second.children[0].killed,
    "a streamed chunk resets the idle timer",
  );
  await outcome;
  assert.equal(second.children.length, 2);
});

test("a call that is not streamed has no idle limit", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    profileFor: (operation, payload) => ({
      ...taskProfile(operation, payload),
      idleMs: 20,
    }),
  });
  const run = g.run("review-environment", { requestId: "quiet" });
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(!children[0].killed);
  children[0].init();
  children[0].finish('{"n":2}');
  assert.deepEqual(await run, { n: 2 });
});

test("an assessment's whole packet stays in the message, as measured", () => {
  // The cached arrangement missed planted flaws (docs/AI_MODEL_SELECTION.md,
  // 2026-12-09): nothing of the packet may move to the system prompt unproven.
  const packet = {
    encounter: "one",
    assessmentPolicy: "Synthetic assessment policy",
    problem: { title: "Synthetic problem" },
    assessmentCriteria: "SYNTHETIC-CRITERIA",
    scopePolicy: "Synthetic scope policy",
  };
  const built = buildPrompt("assess", { requestId: "a-1", packet });
  assert.ok(!built.system.includes("SYNTHETIC-CRITERIA"));
  assert.ok(!built.system.includes("Reference data"));
  assert.deepEqual(JSON.parse(built.user).packet, packet);
});

test("a retry that counts a refused reply is a new call; the same count is reused and never reaches Claude", async () => {
  const calls = [];
  const g = gateway(['{"n":1}', '{"n":2}', '{"n":3}'], calls);
  const payload = { requestId: "assessment-x-4", packet: { encounter: "x" } };
  assert.deepEqual(await g.run("assess", payload), { n: 1 });
  // A reload's resend: identical, so the kept answer.
  assert.deepEqual(await g.run("assess", payload), { n: 1 });
  assert.equal(calls.length, 1);
  // The app refused that reply: its retry must reach Claude.
  const retry = { ...payload, refusedReplies: 1 };
  assert.deepEqual(await g.run("assess", retry), { n: 2 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input, calls[0].input, "the same prompt is sent");
  assert.ok(!calls[1].input.includes("refusedReplies"));
  assert.ok(!calls[1].args.join(" ").includes("refusedReplies"));
  // Resent without a new refusal (a reload, a second click): reused.
  assert.deepEqual(await g.run("assess", { ...retry }), { n: 2 });
  assert.equal(calls.length, 2);
  assert.deepEqual(await g.run("assess", { ...payload, refusedReplies: 2 }), { n: 3 }); // prettier-ignore
  assert.equal(calls.length, 3);
});

test("a class reply streams as raw text so far, about once a second, and a correction clears it", async () => {
  const { spawn, children } = manualSpawn();
  let clock = 1_000_000;
  let rejected = false;
  const g = createClaudeGateway({
    env,
    cwd: dir,
    spawn,
    now: () => clock,
    validate: () => {
      if (!rejected) {
        rejected = true;
        throw Error("again");
      }
    },
  });
  const seen = [];
  const run = g.run(
    "classroom",
    { requestId: "class-1" },
    { onText: (t) => seen.push(t) },
  );
  await tick();
  const head = '{"requestId":"class-1","deck":{"title":"Loops"';
  const first = ',"slides":[{"id":"s1","title":"Why loop"';
  const second = '},{"id":"s2","title":"Tracing"}]}}';
  children[0].init();
  children[0].delta(head);
  await tick();
  assert.deepEqual(seen, [head], "the first words arrive at once");
  // Within the same second nothing more is sent.
  clock += 200;
  children[0].delta(first);
  await tick();
  assert.deepEqual(seen, [head]);
  clock += 1000;
  children[0].delta(second);
  await tick();
  assert.deepEqual(seen, [head, head + first + second]);
  // What the preparing screen reads out of it (src/classroom-progress.ts).
  assert.deepEqual(classProgress(seen[0]), { title: "Loops", slides: [] });
  assert.deepEqual(classProgress(seen[1]), {
    title: "Loops",
    slides: ["Why loop", "Tracing"],
  });
  children[0].finish(head + first + second);
  await tick();
  // The rejected draft is dropped and the rewrite starts from empty.
  assert.equal(seen[2], "");
  children[1].init();
  children[1].delta(head);
  await tick();
  assert.deepEqual(seen.slice(2), ["", head]);
  children[1].finish(head + first + second);
  assert.equal((await run).deck.title, "Loops");
});

test("a class turn still streams only its top-level text", async () => {
  const { spawn, children } = manualSpawn();
  const g = createClaudeGateway({ env, cwd: dir, spawn, validate: () => {} });
  const seen = [];
  const run = g.run("classroom-turn", {}, { onText: (t) => seen.push(t) });
  await tick();
  children[0].init();
  children[0].delta('{"text":"Hi"');
  await tick();
  children[0].finish('{"text":"Hi"}');
  await run;
  assert.deepEqual(seen, ["Hi"]);
});

const assessPacket = () => ({
  encounter: "question-0",
  evidenceCutoffSequence: 3,
  problem: {
    contract: { objectiveIds: ["PY:O1"], depth: 2 },
    scopeDefinitions: [{ id: "PY:O1/D2", facets: [{ id: "scope" }] }],
  },
  history: [
    { seq: 1, author: "system", kind: "validation", text: "Synthetic note" },
    { seq: 2, author: "human", kind: "reasoning", text: "Synthetic work" },
    { seq: 3, author: "human", kind: "edit", text: "Synthetic edit" },
  ],
});
const assessFinding = (over = {}) => ({
  objectiveId: "PY:O1",
  facet: "scope",
  outcome: "independent",
  rationale: "Synthetic rationale",
  evidence: [2],
  ...over,
});
const assessReply = (over = {}) => ({
  findings: [assessFinding()],
  scopeReviews: [
    { id: "PY:O1/D2", completeCoverage: true, rationale: "Synthetic" },
  ],
  helpAttributions: [],
  visitOutcome: "usable",
  ...over,
});
const assessCheck = (answer, packet = assessPacket(), options) =>
  validateAnswer(
    { operation: "assess", payload: { requestId: "a", packet } },
    answer,
    options,
  );

test("an assessment the app would accept passes the relay's structure check", () => {
  assessCheck(assessReply());
  assessCheck(assessReply({ findings: [assessFinding({ depth: 2 })] }));
  assessCheck(
    assessReply({
      findings: [
        assessFinding({ outcome: "assisted", assistance: "hinted" }),
        assessFinding({ facet: "other", outcome: "unknown", evidence: [] }),
      ],
      historicalMappings: null,
    }),
  );
  // The app, not the packet, settles these: a facet the learner's record
  // names, a help message shown after the cutoff, a seq the packet left out.
  assessCheck(
    assessReply({
      findings: [
        assessFinding({ facet: "known-to-the-record-only", evidence: [2] }),
        assessFinding({ facet: "f2", outcome: "unknown", evidence: [0] }),
      ],
      helpAttributions: [
        { messageId: "not-in-the-packet", facets: [], rationale: "Synthetic" },
      ],
    }),
  );
});

test("an assessment with a structural slip the app is certain to refuse is rejected for correction", () => {
  const cases = [
    [{ findings: [assessFinding(), assessFinding()] }, /repeats an earlier/],
    [{ findings: [assessFinding({ objectiveId: "ZZ" })] }, /objectiveId/],
    [{ findings: [assessFinding({ depth: "D2" })] }, /depth must be omitted/],
    [{ findings: [assessFinding({ outcome: "passed" })] }, /outcome must be/],
    [{ findings: [assessFinding({ rationale: " " })] }, /rationale/],
    [{ findings: [assessFinding({ assistance: "hinted" })] }, /assistance/],
    [{ findings: [assessFinding({ evidence: "2" })] }, /evidence must be/],
    [{ findings: [assessFinding({ evidence: [2, 2] })] }, /distinct/],
    [{ findings: [assessFinding({ evidence: [999] })] }, /after packet/],
    [{ findings: [assessFinding({ evidence: [] })] }, /at least one seq/],
    [{ findings: [assessFinding({ evidence: [1] })] }, /written by the human/],
    [
      { findings: Array.from({ length: 41 }, (_, i) => assessFinding({ facet: `f${i}`, outcome: "unknown", evidence: [] })) }, // prettier-ignore
      /at most 40 findings/,
    ],
    [
      { scopeReviews: [{ id: "ghost", completeCoverage: true, rationale: "x" }] }, // prettier-ignore
      /scopeDefinitions/,
    ],
    [
      { scopeReviews: [{ id: "PY:O1/D2", completeCoverage: "yes", rationale: "x" }] }, // prettier-ignore
      /boolean completeCoverage/,
    ],
    [
      { scopeReviews: [assessReply().scopeReviews[0], assessReply().scopeReviews[0]] }, // prettier-ignore
      /repeats an earlier scope review/,
    ],
    [{ helpAttributions: [null] }, /helpAttributions\[0\]/],
    [
      { historicalMappings: [{ scopeId: "s", facet: "f" }, { scopeId: "s", facet: "f" }] }, // prettier-ignore
      /historicalMappings/,
    ],
  ];
  for (const [over, message] of cases) {
    assert.throws(() => assessCheck(assessReply(over)), message);
    // The app refuses it on the last attempt too, so it is never kept.
    assert.throws(
      () => assessCheck(assessReply(over), undefined, { final: true }),
      message,
    );
  }
});

test("the structure check skips what an older saved packet does not carry", () => {
  // No contract, cutoff, history or scope definitions: only shape is checked.
  assessCheck(
    assessReply({
      findings: [assessFinding({ objectiveId: "ZZ", evidence: [999] })],
      scopeReviews: [{ id: "any", completeCoverage: false, rationale: "x" }],
    }),
    { encounter: "question-0" },
  );
  assert.throws(
    () =>
      assessCheck(assessReply({ findings: [assessFinding({ outcome: 1 })] }), {
        encounter: "question-0",
      }),
    /outcome must be/,
  );
});

test("on the last attempt an undrawn question's findings are checked as the app will read them", () => {
  const packet = {
    ...assessPacket(),
    drawingAnswers: [{ part: 1, drawn: false }],
  };
  // Credited without a drawing: the app reads it as unknown and drops its
  // assistance, so the stray assistance and missing evidence are no slip.
  const answer = assessReply({
    findings: [assessFinding({ assistance: "given", evidence: [] })],
  });
  assert.throws(() => assessCheck(answer, packet), /drawing/);
  assessCheck(answer, packet, { final: true });
});

test("the lesson plan runs like the class it replaces: Opus high, same time bounds, progress text streamed", () => {
  const plan = taskProfile("class-plan");
  const classroom = taskProfile("classroom");
  assert.equal(plan.model, "opus");
  assert.equal(plan.effort, "high");
  assert.equal(plan.timeoutMs, classroom.timeoutMs);
  assert.equal(plan.idleMs, classroom.idleMs);
  // The reply leads with a top-level text, so the raw reply is not streamed.
  assert.equal(plan.streamRaw, undefined);
  // Room for the whole 48,000-byte plan after its progress text.
  assert.ok(plan.rejectedMax >= 48_000 + 1500);
  assert.deepEqual(plan.stableKeys, ["curriculum"]);
  const { system, user } = buildPrompt("class-plan", {
    requestId: "p1",
    curriculum: "CURRICULUM-TEXT",
    learnerWords: "LEARNER-NOTE",
  });
  assert.match(system, /CURRICULUM-TEXT/);
  assert.match(system, /Return \{requestId, text, plan\}/);
  assert.doesNotMatch(system, /LEARNER-NOTE/);
  assert.match(user, /LEARNER-NOTE/);
});

test("a lesson plan streams its progress lines, and a refused plan is corrected with the problem named", async () => {
  const good = {
    v: 1,
    title: "How a queue works",
    summary: "First in, first out.",
    minutes: 8,
    lastPart: true,
    methods: ["worked-example"],
    points: ["p1", "p2", "p3"].map((id, at) => ({
      id,
      goal: `Goal ${id}.`,
      facts: [`Fact ${id}.`],
      exhibits: at === 0 ? ["x1"] : [],
      ...(at > 0 ? { check: `c${at}` } : {}),
    })),
    exhibits: [
      { id: "x1", block: { kind: "code", language: "python", code: "q = []" } },
    ],
    checks: ["c1", "c2"].map((id) => ({
      id,
      kind: "short",
      prompt: `Prompt ${id}?`,
      answer: `Answer ${id}.`,
    })),
  };
  const bad = structuredClone(good);
  bad.points[1].check = "c9";
  const reply = (plan) =>
    JSON.stringify({
      requestId: "plan-1",
      text: "First part\nSecond part",
      plan,
    });
  // Written, corrected, then read again for false claims.
  const fixed = { ...good.checks[0], answer: "The corrected answer." };
  const replies = [
    reply(bad),
    reply(good),
    JSON.stringify({ fixes: [{ problem: "wrong key", item: fixed }] }),
  ];
  const seen = [];
  const calls = [];
  const spawn = (binary, args) => {
    // Only the plan's writer is streamed; the check says nothing until done.
    assert.equal(args.includes("--include-partial-messages"), calls.length < 2);
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {};
    const call = { input: "" };
    calls.push(call);
    child.stdin.on("data", (d) => (call.input += d));
    const text = replies.shift();
    // Split inside the progress text, so it is seen growing.
    const cut = text.indexOf("First part") + 5;
    setImmediate(() => {
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5" })}\n`,
      );
      for (const part of [text.slice(0, cut), text.slice(cut)])
        child.stdout.write(
          `${JSON.stringify({ type: "stream_event", event: { delta: { type: "text_delta", text: part } } })}\n`,
        );
      child.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text })}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
  const rows = [];
  const g = createClaudeGateway({
    env,
    cwd: dir,
    spawn,
    usageLog: (row) => rows.push(row),
  });
  const answer = await g.run(
    "class-plan",
    { requestId: "plan-1", topic: { track: "PY", id: "T05" } },
    { onText: (t) => seen.push(t) },
  );
  assert.equal(answer.plan.points[1].check, "c1");
  assert.equal(answer.plan.checks[0].answer, "The corrected answer.");
  assert.deepEqual(answer.plan.checks[1], good.checks[1]);
  assert.equal(calls.length, 3);
  assert.deepEqual(seen, [
    "First",
    "First part\nSecond part",
    "",
    "First",
    "First part\nSecond part",
    // The fact check has begun.
    "First part\nSecond part\nChecking the facts",
  ]);
  assert.match(
    calls[1].input,
    /Your previous answer was rejected: The lesson plan cannot be used: /,
  );
  assert.match(calls[1].input, /c9/);
  assert.match(calls[1].input, /change nothing else that was fine/);
  assert.deepEqual(
    rows.map((row) => [row.operation, row.alias, row.effort, row.outcome]),
    [
      ["class-plan", "opus", "high", "rejected"],
      ["class-plan", "opus", "high", "accepted"],
      ["class-plan", "opus", "medium", "accepted"],
    ],
  );
  assert.deepEqual(
    [rows[2].stage, rows[2].review, rows[2].changes, rows[2].skipped],
    ["review", "revised", 1, 0],
  );
});

test("a slide made in a class runs as a live call: Opus high, its progress text streamed, stopped at once when its caller leaves", async () => {
  const exhibit = taskProfile("class-exhibit");
  assert.equal(exhibit.model, "opus");
  assert.equal(exhibit.effort, "high");
  // No fixed limit on a slide: only the browser's own 30-minute ceiling for
  // any request, and the stall guard below (silence for 90 s ends it).
  assert.equal(exhibit.timeoutMs, 30 * 60_000);
  assert.equal(exhibit.idleMs, 90_000);
  // While the process is alive the page hears from it at least this often.
  assert.equal(exhibit.aliveMs, 15_000);
  // The reply leads with a top-level text, so the raw reply is not streamed.
  assert.equal(exhibit.streamRaw, undefined);
  // Room for the whole 12,000-byte slide after its progress text.
  assert.ok(exhibit.rejectedMax >= 12_000 + 400);
  assert.deepEqual(exhibit.stableKeys, ["curriculum"]);
  const { system, user } = buildPrompt("class-exhibit", {
    requestId: "s1",
    question: "LEARNER-QUESTION",
    curriculum: "CURRICULUM-TEXT",
  });
  assert.match(system, /CURRICULUM-TEXT/);
  assert.match(system, /Return \{requestId, text, exhibit\}/);
  assert.doesNotMatch(system, /LEARNER-QUESTION/);
  assert.match(user, /LEARNER-QUESTION/);

  // Stop, the class ending or the page leaving stops Claude at once.
  const { spawn, children } = manualSpawn();
  const rows = [];
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    abandonedGraceMs: 60_000,
    usageLog: (row) => rows.push(row),
  });
  const left = new AbortController();
  const running = g.run(
    "class-exhibit",
    { requestId: "slide-stop" },
    { signal: left.signal },
  );
  await tick();
  assert.equal(children.length, 1);
  left.abort();
  assert.ok(children[0].killed, "stopped at once");
  await assert.rejects(running, { code: "CLAUDE_CANCELLED" });
  await tick();
  assert.equal(g.busy(), 0);
});

test("a slide's relay resends its text unchanged while the process writes on without changing it, so the page can tell it is alive", async () => {
  const { spawn, children } = manualSpawn();
  let clock = 0;
  const g = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn,
    now: () => clock,
  });
  const texts = [];
  const running = g.run(
    "class-exhibit",
    { requestId: "slide-alive" },
    { onText: (t) => texts.push(t) },
  );
  await tick();
  const child = children[0];
  child.init();
  const thinking = () =>
    child.write({
      type: "stream_event",
      event: { delta: { type: "thinking_delta", thinking: "hmm" } },
    });
  // Thinking before the first line: keep-alives of the empty text.
  clock = 16_000;
  thinking();
  child.delta('{"text":"Step 1');
  child.delta('","exhibit":{"kind":"steps"');
  // The exhibit JSON after the text: no text change, so nothing until 15 s
  // have passed since the last line, then the same text again.
  clock = 20_000;
  child.delta(',"title":"T"');
  clock = 36_000;
  child.delta(',"steps":[]');
  clock = 40_000;
  thinking();
  clock = 52_000;
  child.delta("}");
  await tick();
  assert.deepEqual(texts, ["", "Step 1", "Step 1", "Step 1"]);
  child.finish('{"text":"Step 1","exhibit":{}}');
  await running;

  // A call without aliveMs (the tutor's reply) never resends.
  const plain = manualSpawn();
  const g2 = createClaudeGateway({
    env,
    cwd: dir,
    validate: () => {},
    spawn: plain.spawn,
    now: () => clock,
  });
  const seen = [];
  const other = g2.run(
    "review-environment",
    { requestId: "plain" },
    { onText: (t) => seen.push(t) },
  );
  await tick();
  plain.children[0].init();
  plain.children[0].delta('{"text":"A');
  clock += 60_000;
  plain.children[0].delta('","n":1');
  plain.children[0].finish('{"text":"A","n":1}');
  await other;
  assert.deepEqual(seen, ["A"]);
});

test("check-verdict has a provisional Sonnet low profile and a prompt carrying the payload", () => {
  const profile = taskProfile("check-verdict");
  assert.equal(`${profile.model}/${profile.effort}`, "sonnet/low");
  const { system, user } = buildPrompt("check-verdict", {
    check: { id: "c1" },
    answer: "ANSWER-TEXT",
  });
  assert.match(system, /Judge one learner's spoken or written answer/);
  assert.ok(user.includes("ANSWER-TEXT"));
});
