import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  boardReplyProblem,
  drawingAnswerProblem,
  isEmptyBoardChange,
  undrawnAssessmentProblem,
  undrawnFacetProblem,
  withoutUndrawnAssessment,
  withoutUndrawnCredit,
} from "../scripts/lib/board-answer.mjs";
// @ts-expect-error Direct .mjs contract test.
import { taskInstructions, validateAnswer } from "../scripts/lib/ai-contracts.mjs"; // prettier-ignore
// @ts-expect-error Direct .mjs contract test.
import { applyReview, reviewPrompt } from "../scripts/lib/question-review.mjs";
import * as policy from "../scripts/lib/study-question-policy.mjs";
import { BOARD_FORMAT } from "../scripts/lib/board-schema.mjs";
import { checkBridge, retryTutorRequest, send } from "../src/ai";
import {
  TERMINAL_DIALOGUE_FORMAT,
  TERMINAL_REVIEW_FORMAT,
} from "../src/knowledge-probe";
import type { Roadmap } from "../src/model";
import { createRecord } from "./helpers/record";
import { preparePracticeRooms } from "./helpers/practice-questions";

// The policy module's typings predate the board constants.
const { BOARD_QUESTION_GUIDANCE, BOARD_TUTOR_GUIDANCE } =
  policy as any as Record<
    "BOARD_QUESTION_GUIDANCE" | "BOARD_TUTOR_GUIDANCE",
    string
  >;
const r: Roadmap = JSON.parse(readFileSync("public/curriculum.json", "utf8"));
const noHelp = { nudges: [], hints: [], gives: [], offers: [] };
const rect = (id: string, label: string, x = 10) => ({
  type: "rect",
  id,
  x,
  y: 10,
  w: 100,
  h: 50,
  label,
});
const add = (...elements: object[]) => ({ ops: [{ op: "add", elements }] });
const drawing = { base: -1, elements: [rect("mine", "Mine", 300)] };

const tutorJob = (payload: object) => ({
  operation: "tutor",
  payload: {
    mode: "terminal-dialogue",
    helpPolicy: { unlocked: [] },
    board: {
      version: 0,
      elements: [{ ...rect("fig-a", "Client"), author: "question" }],
    },
    ...payload,
  },
});
const reply = (extra: object) => ({ help: noHelp, text: "Look at it.", complete: false, ...extra }); // prettier-ignore

test("the tutor and generate instructions carry the board guidance and format", () => {
  const tutor = taskInstructions("tutor", { mode: "terminal-dialogue" }) as string; // prettier-ignore
  assert.ok(tutor.includes(BOARD_TUTOR_GUIDANCE));
  assert.ok(BOARD_TUTOR_GUIDANCE.includes(BOARD_FORMAT));
  const generate = taskInstructions("generate", { contract: {} }) as string;
  assert.ok(generate.includes(BOARD_QUESTION_GUIDANCE));
  assert.ok(BOARD_QUESTION_GUIDANCE.includes(BOARD_FORMAT));
  assert.ok(!generate.includes(BOARD_TUTOR_GUIDANCE));
  // The figure is decided before the text rules, and board comes before
  // prompt in the reply, so it is not weighed last against cutting the reading.
  assert.ok(
    generate.indexOf(BOARD_QUESTION_GUIDANCE) <
      generate.indexOf((policy as any).QUESTION_DESIGN_GUIDANCE),
  );
  assert.match(generate, /\{title,board,prompt,parts,drawingParts,/);
  for (const format of [TERMINAL_DIALOGUE_FORMAT, TERMINAL_REVIEW_FORMAT])
    assert.match((format as any).board, /whiteboard/);
});

test("a tutor reply with a valid board passes the relay validator; an unknown update target fails naming the op", () => {
  validateAnswer(tutorJob({}), reply({ board: add(rect("t1", "Cache", 300)) }));
  assert.throws(
    () =>
      validateAnswer(
        tutorJob({}),
        reply({
          board: { ops: [{ op: "update", id: "ghost", set: { label: "x" } }] },
        }),
      ),
    /ops\[0\][^]*ghost/,
  );
  // The same change is valid in review mode only when its target exists.
  assert.throws(
    () =>
      validateAnswer(tutorJob({ mode: "terminal-review" }), {
        text: "Fine.",
        board: { ops: [{ op: "remove", ids: ["ghost"] }] },
      }),
    /ops\[0\][^]*ghost/,
  );
  validateAnswer(tutorJob({ mode: "terminal-review" }), {
    text: "Fine.",
    board: { ops: [{ op: "remove", ids: ["fig-a"] }] },
  });
});

test("boardReplyProblem reads the board the request carried", () => {
  const payload = { board: { version: 0, elements: [{ ...rect("fig-a", "Client"), author: "question" }] } }; // prettier-ignore
  assert.equal(boardReplyProblem(payload, { text: "x" }), undefined);
  assert.equal(boardReplyProblem(payload, { board: add(rect("n1", "New", 400)) }), undefined); // prettier-ignore
  assert.match(
    boardReplyProblem(payload, { board: add(rect("fig-a", "Again")) }) ?? "",
    /fig-a/,
  );
  // With no board in the request an update has nothing to target.
  assert.match(
    boardReplyProblem(
      {},
      { board: { ops: [{ op: "remove", ids: ["fig-a"] }] } },
    ) ?? "",
    /fig-a/,
  );
});

test("an empty board change is no change; every other invalid one is still a problem", () => {
  const payload = {
    board: {
      version: 0,
      elements: [{ ...rect("fig-a", "Client"), author: "question" }],
    },
  };
  for (const board of [{ ops: [] }, { ops: [], summary: "No change" }, null]) {
    assert.equal(isEmptyBoardChange(board), true, JSON.stringify(board));
    assert.equal(
      boardReplyProblem(payload, { text: "x", board }),
      undefined,
      JSON.stringify(board),
    );
    assert.equal(boardReplyProblem({}, { board }), undefined);
  }
  for (const board of [
    {},
    { ops: "x" },
    { ops: null },
    { ops: {} },
    "x",
    7,
    [],
    { ops: [{ op: "nope" }] },
    { ops: [{ op: "remove", ids: ["missing"] }] },
    { ops: [{ op: "add", elements: [] }] },
  ]) {
    assert.equal(isEmptyBoardChange(board), false, JSON.stringify(board));
    assert.match(
      boardReplyProblem(payload, { board }) ?? "",
      /^The board change cannot be used: /,
      JSON.stringify(board),
    );
  }
  // Absent is not an empty change, and no reply object means no problem.
  assert.equal(isEmptyBoardChange(undefined), false);
  assert.equal(boardReplyProblem(payload, { text: "x" }), undefined);
  // Only an own ops array counts.
  const inherited = Object.create({ ops: [] });
  assert.equal(isEmptyBoardChange(inherited), false);
});

test("drawingAnswerProblem blocks closing a drawing-required part without a drawing and allows a gap", () => {
  const human = (seq: number, withDrawing = false) => ({
    kind: "human",
    seq,
    text: "x",
    ...(withDrawing ? { drawing } : {}),
  });
  const payload = (extra: object = {}) => ({
    drawingRequired: true,
    messages: [human(1)],
    ...extra,
  });
  const solved = { text: "ok", complete: true, outcome: "solved" };
  assert.match(drawingAnswerProblem(payload(), { text: "ok", complete: false, partComplete: true }) ?? "", /drawing/); // prettier-ignore
  assert.match(drawingAnswerProblem(payload(), solved) ?? "", /drawing/);
  assert.match(drawingAnswerProblem(payload(), { text: "ok", complete: true }) ?? "", /drawing/); // prettier-ignore
  assert.equal(drawingAnswerProblem(payload(), { text: "ok", complete: true, outcome: "gap" }), undefined); // prettier-ignore
  assert.equal(drawingAnswerProblem(payload(), { text: "Draw it.", complete: false }), undefined); // prettier-ignore
  assert.equal(drawingAnswerProblem(payload({ drawingRequired: false }), solved), undefined); // prettier-ignore
  assert.equal(drawingAnswerProblem(payload({ messages: [human(1), human(2, true)] }), solved), undefined); // prettier-ignore
  // A drawing sent for an earlier part does not count for the open one.
  const later = payload({ messages: [human(1, true), human(5)], stage: { part: 2, of: 2, since: 4 } }); // prettier-ignore
  assert.match(drawingAnswerProblem(later, solved) ?? "", /drawing/);
  later.messages.push(human(6, true));
  assert.equal(drawingAnswerProblem(later, solved), undefined);
  // The relay validator applies it to dialogue replies.
  assert.throws(() => validateAnswer(tutorJob(payload()), reply({ complete: true, outcome: "solved" })), /drawing/); // prettier-ignore
});

test("a tutor reply credits no facet of a drawing-required part answered only in words", () => {
  const human = (seq: number, withDrawing = false) => ({ kind: "human", seq, text: "35 is the left child of 40", ...(withDrawing ? { drawing } : {}) }); // prettier-ignore
  const payload = (extra: object = {}) => ({ drawingRequired: true, messages: [human(1)], ...extra }); // prettier-ignore
  const facets = [
    { id: "boundary", status: "demonstrated" },
    { id: "order", status: "implied", impliedBy: "boundary" },
    { id: "placement", status: "gap" },
  ];
  const credited = { ...reply({}), knowledge: { facets } };
  assert.match(undrawnFacetProblem(payload(), credited) ?? "", /"boundary", "order"/); // prettier-ignore
  // A gap is still recorded; a drawing since the part opened, or a part that
  // needs none, lifts the check.
  assert.equal(undrawnFacetProblem(payload(), reply({ knowledge: { facets: [facets[2]] } })), undefined); // prettier-ignore
  assert.equal(undrawnFacetProblem(payload({ messages: [human(1), human(2, true)] }), credited), undefined); // prettier-ignore
  assert.equal(undrawnFacetProblem(payload({ drawingRequired: false }), credited), undefined); // prettier-ignore
  const later = payload({ messages: [human(1, true), human(5)], stage: { part: 2, of: 2, since: 4 } }); // prettier-ignore
  assert.match(undrawnFacetProblem(later, credited) ?? "", /boundary/);
  // The relay refuses it while it can retry; on the last attempt the app
  // takes the credit out and keeps the rest of the reply.
  assert.throws(() => validateAnswer(tutorJob(payload()), credited), /none of its facets/); // prettier-ignore
  assert.doesNotThrow(() => validateAnswer(tutorJob(payload()), credited, { final: true })); // prettier-ignore
  const kept = withoutUndrawnCredit(payload(), credited);
  assert.deepEqual(kept.knowledge.facets, [facets[2]]);
  assert.equal(kept.text, credited.text);
  assert.equal(withoutUndrawnCredit(payload({ drawingRequired: false }), credited), credited); // prettier-ignore
  assert.match(BOARD_TUTOR_GUIDANCE, /words alone show none of its facets/);
});

test("an assessment credits no facet of a question whose every drawing part went undrawn", () => {
  const finding = (outcome: string) => ({ objectiveId: "PY:T10.4", depth: 1, facet: "core", outcome, evidence: [1], completeCheckpointScope: false, execution: "not-run", rationale: "r" }); // prettier-ignore
  const answer = (outcome: string) => ({ findings: [finding(outcome)], visitOutcome: "usable", scopeReviews: [], helpAttributions: [] }); // prettier-ignore
  const job = (
    drawingAnswers: object[],
    problem: object = { prompt: "p" },
  ) => ({
    operation: "assess",
    payload: { requestId: "a", packet: { problem, drawingAnswers } },
  });
  const undrawn = job([{ part: 1, drawn: false }]);
  for (const outcome of ["independent", "assisted"])
    assert.match(undrawnAssessmentProblem(undrawn.payload, answer(outcome)) ?? "", /drawing/); // prettier-ignore
  for (const outcome of ["unknown", "contradicted"])
    assert.equal(undrawnAssessmentProblem(undrawn.payload, answer(outcome)), undefined); // prettier-ignore
  assert.equal(undrawnAssessmentProblem(job([{ part: 1, drawn: true }]).payload, answer("independent")), undefined); // prettier-ignore
  assert.equal(undrawnAssessmentProblem({ packet: {} }, answer("independent")), undefined); // prettier-ignore
  // With a part that needed no drawing, the facets of the undrawn part are
  // not known here: only the instruction governs it.
  const staged = { prompt: "p", staged: { shared: "s", parts: ["a", "b"] } };
  assert.equal(undrawnAssessmentProblem(job([{ part: 1, drawn: false }], staged).payload, answer("independent")), undefined); // prettier-ignore
  assert.throws(() => validateAnswer(undrawn, answer("independent")), /drawing/); // prettier-ignore
  assert.doesNotThrow(() => validateAnswer(undrawn, answer("unknown")));
  // On the last attempt the app reads those findings as unknown and keeps
  // the rest of the assessment.
  const given = { ...answer("assisted"), findings: [{ ...finding("assisted"), assistance: "given" }, { ...finding("contradicted"), facet: "edge" }] }; // prettier-ignore
  assert.doesNotThrow(() => validateAnswer(undrawn, given, { final: true }));
  const read = withoutUndrawnAssessment(undrawn.payload, given);
  assert.equal(read.findings[0].outcome, "unknown");
  assert.equal("assistance" in read.findings[0], false);
  assert.equal(read.findings[1], given.findings[1]);
  assert.equal(read.visitOutcome, "usable");
  assert.equal(withoutUndrawnAssessment(job([{ part: 1, drawn: true }]).payload, given), given); // prettier-ignore
  assert.match(taskInstructions("assess"), /drawingAnswers/);
});

test("the generate validator checks board and drawingParts", () => {
  const contract = {
    id: "synthetic-board",
    objectiveIds: ["PE:T01.1"],
    scopes: ["Trace a request."],
    depth: 2,
  };
  const job = { operation: "generate", payload: { contract } };
  const answer = (extra: object = {}) => ({
    title: "Trace",
    prompt: "Explain the flow.",
    starter: "",
    rubric: ["Names the order."],
    contract,
    scopeDefinitions: [
      {
        id: "PE:T01.1/D2",
        objectiveId: "PE:T01.1",
        depth: 2,
        sourceScope: contract.scopes[0],
        facets: [{ id: "core", description: "The core idea." }],
      },
    ],
    estimatedSolveSeconds: 60,
    partSolveSeconds: [60],
    ...extra,
  });
  assert.doesNotThrow(() => validateAnswer(job, answer({ board: add(rect("a", "Client")), drawingParts: [1] }))); // prettier-ignore
  // Only add, sequence and boxes may start a question.
  assert.throws(
    () => validateAnswer(job, answer({ board: { ops: [{ op: "clear" }] } })),
    /board/,
  );
  assert.throws(
    () => validateAnswer(job, answer({ board: { ops: [{ op: "add", elements: [{ type: "rect" }] }] } })), // prettier-ignore
    /board/,
  );
  // A box too small for its label hides a given fact: corrected, on the last
  // attempt too (code BOARD_LAYOUT, for the gateway's one extra try), and only
  // waived on that extra try.
  const cramped = {
    ops: [
      {
        op: "boxes",
        id: "split",
        w: 440,
        h: 540,
        nodes: [{ id: "bar", label: "Sidebar: filter thumbnails; state: filter", col: 1, row: 1 }], // prettier-ignore
        edges: [],
      },
    ],
  };
  assert.throws(
    () => validateAnswer(job, answer({ board: cramped }), { final: false }),
    /board hides some of its text/,
  );
  assert.throws(
    () => validateAnswer(job, answer({ board: cramped }), { final: true }),
    (error: Error & { code?: string }) =>
      error.code === "BOARD_LAYOUT" && /board hides some of its text/.test(error.message), // prettier-ignore
  );
  // The correction says to fix the named elements and keep the figure: a
  // retry told only what was wrong has dropped the board instead.
  assert.throws(
    () => validateAnswer(job, answer({ board: cramped }), { final: true }),
    /Keep the board and what it shows: fix only the layout of the elements named[\s\S]*do not remove the board/,
  );
  assert.doesNotThrow(
    () =>
    validateAnswer(job, answer({ board: cramped }), { final: true, layoutFinal: true }), // prettier-ignore
  );
  // Reported with a part's fault in one correction, never hidden behind it.
  assert.throws(
    () => validateAnswer(job, answer({ board: cramped, parts: ["Propose the contract you would use instead: list each endpoint's method, path and one-line purpose."] }), { final: false }), // prettier-ignore
    /asks for more than one thing[\s\S]*board hides some of its text/,
  );
  // A scale set out by hand hides no text: corrected on a retryable try,
  // waived on the last one rather than costing an extra generation.
  const scale = {
    ops: [
      {
        op: "add",
        elements: [
          { id: "axis", type: "line", x1: 100, y1: 350, x2: 900, y2: 350 },
          { id: "t0", type: "text", x: 100, y: 372, text: "0", anchor: "middle" }, // prettier-ignore
          { id: "t30", type: "text", x: 500, y: 372, text: "30", anchor: "middle" }, // prettier-ignore
          { id: "t60", type: "text", x: 900, y: 372, text: "60", anchor: "middle" }, // prettier-ignore
        ],
      },
    ],
  };
  assert.throws(
    () => validateAnswer(job, answer({ board: scale }), { final: false }),
    /board is hard to read[\s\S]*bars op[\s\S]*Keep the board/,
  );
  assert.doesNotThrow(() =>
    validateAnswer(job, answer({ board: scale }), { final: true }),
  );
  for (const bad of [[2], [0], [1, 1], "1", [1.5]])
    assert.throws(
      () => validateAnswer(job, answer({ drawingParts: bad })),
      /drawingParts/,
    );
});

test("a review that returns board:null removes the figure and nothing else changes", () => {
  const written = {
    title: "T",
    prompt: "P",
    parts: ["a", "b"],
    starter: "",
    rubric: ["r1", "r2"],
    estimatedSolveSeconds: 120,
    partSolveSeconds: [60, 60],
    board: add(rect("a", "Client")),
    drawingParts: [2],
  };
  const shown = JSON.parse(reviewPrompt({}, written).user).question;
  assert.deepEqual(shown.board, written.board);
  assert.deepEqual(shown.drawingParts, [2]);
  assert.match(reviewPrompt({}, written).system, /7\. Figure:/);
  const { board: _b, drawingParts: _d, ...fields } = written;
  const revised = { verdict: "revised", changes: ["Removed the figure"], ...fields, prompt: "P, with the client named in words", board: null }; // prettier-ignore
  // Removing the figure without restating its facts in the prompt is refused,
  // so the writer's question, figure and all, is kept.
  assert.throws(() => applyReview(written, { ...revised, prompt: "P" }), /prompt/); // prettier-ignore
  assert.match(reviewPrompt({}, written).system, /restate in the prompt/);
  const result = applyReview(written, revised);
  assert.equal("board" in result.answer, false);
  assert.deepEqual(result.answer.drawingParts, [2]);
  assert.deepEqual(result.changes, ["Removed the figure"]);
  // A revision that does not mention the figure keeps it; the reviewer cannot write one.
  const kept = applyReview(written, { ...revised, board: undefined });
  assert.deepEqual(kept.answer.board, written.board);
  const other = applyReview(written, {
    ...revised,
    board: add(rect("z", "Z")),
  });
  assert.deepEqual(other.answer.board, written.board);
});

async function fixture(
  run: (
    g: any,
    e: any,
    calls: any[],
    respond: (fn: (p: any) => Response) => void,
  ) => Promise<void>,
) {
  const original = globalThis.fetch;
  const calls: any[] = [];
  let connected = false;
  let answer = (_p: any) => Response.json({ text: "What do you see?", complete: false }); // prettier-ignore
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url) === "/api/status")
      return Response.json({
        mode: connected ? "claude-cli" : "development",
        label: "Synthetic",
        detail: "No real AI",
        capabilities: connected ? ["tutor"] : [],
      });
    const p = JSON.parse(String(init?.body));
    calls.push(p);
    return answer(p);
  }) as typeof fetch;
  try {
    await checkBridge();
    const g = createRecord(r);
    preparePracticeRooms(g, r);
    const e = g.encounters["question-0"];
    e.mode = "solo";
    e.owner = "human";
    connected = true;
    await checkBridge();
    await run(g, e, calls, (fn) => {
      answer = fn;
    });
  } finally {
    connected = false;
    await checkBridge();
    globalThis.fetch = original;
  }
}

test("send() records a drawing without text, with its description in the history, and the payload carries the board", async () =>
  fixture(async (g, e, calls) => {
    e.problem.board = add(rect("fig-a", "Client", 500));
    e.problem.drawingParts = [1];
    await send(g, e, "", r, false, { base: 99, elements: drawing.elements });
    assert.equal(e.error, undefined);
    const human = e.tutor.find((m: any) => m.kind === "human");
    assert.equal(human.text, "");
    assert.equal(
      human.drawing.base,
      0,
      "the app, not the drawing, decides the base",
    );
    assert.equal(human.drawing.elements[0].id, "mine");
    assert.match(human.drawingText, /rect mine/);
    const artifact = e.history.find((h: any) => h.seq === human.seq);
    assert.equal(artifact.text, `[Drawing]\n${human.drawingText}`);
    const { payload } = calls[0];
    assert.equal(payload.board.version, 0);
    assert.deepEqual(
      payload.board.elements.map((x: any) => x.id),
      ["fig-a"],
    );
    assert.equal(payload.drawingRequired, true);
    assert.equal(payload.messages[0].drawing.elements[0].id, "mine");
    assert.equal(payload.messages[0].drawingText, human.drawingText);
    // Text with a drawing goes before the description.
    await send(g, e, "My layout", r, false, { base: 0, elements: [rect("more", "More", 400)] }); // prettier-ignore
    const second = e.tutor.filter((m: any) => m.kind === "human")[1];
    assert.match(e.history.find((h: any) => h.seq === second.seq).text, /^My layout\n\n\[Drawing\]\nrect more/); // prettier-ignore
  }));

test("send() with an invalid drawing, or neither text nor drawing, records nothing", async () =>
  fixture(async (g, e, calls) => {
    await send(g, e, "", r, false, { base: -1, elements: [{ type: "rect" }] });
    assert.match(e.error, /drawing/i);
    assert.equal(e.tutor.length, 0);
    assert.equal(calls.length, 0);
    await send(g, e, "  ", r);
    assert.equal(e.tutor.length, 0);
    assert.equal(calls.length, 0);
  }));

test("a tutor board change is recorded as a new version tied to the reply; an invalid one is dropped with the text kept", async () =>
  fixture(async (g, e, calls, respond) => {
    delete e.problem.drawingParts;
    respond(() => Response.json({ text: "Here it is.", complete: false, board: add(rect("t1", "Cache")) })); // prettier-ignore
    await send(g, e, "Show me", r);
    const tutor = e.tutor.filter((m: any) => m.kind === "tutor");
    assert.equal(tutor.length, 1);
    assert.deepEqual(e.board.changes.map((c: any) => [c.version, c.source, c.messageId]), [[1, "tutor", tutor[0].id]]); // prettier-ignore
    respond(() => Response.json({ text: "Again.", complete: false, board: { ops: [{ op: "remove", ids: ["nope"] }] } })); // prettier-ignore
    await send(g, e, "More", r);
    assert.equal(e.tutor.filter((m: any) => m.kind === "tutor").length, 2);
    assert.equal(e.tutor.at(-1).text, "Again.");
    assert.equal(e.board.changes.length, 1);
    assert.equal(calls[1].payload.board.version, 1);
    assert.deepEqual(
      calls[1].payload.board.elements.map((x: any) => x.id),
      ["t1"],
    );
  }));

test("a drawing-required part cannot be closed without a learner drawing", async () =>
  fixture(async (g, e, _calls, respond) => {
    e.problem.drawingParts = [1];
    respond(() => Response.json({ text: "Solved.", complete: true, outcome: "solved" })); // prettier-ignore
    await send(g, e, "Only words", r);
    assert.notEqual(e.state, "consumed");
    assert.equal(e.tutor.filter((m: any) => m.kind === "tutor").length, 0);
    assert.match(e.tutorRequests.at(-1).error, /drawing/);
    await send(g, e, "", r, false, drawing);
    assert.equal(e.state, "consumed");
    const id = e.tutorRequests.at(-1).id;
    await retryTutorRequest(g, e, id, r);
    assert.equal(e.state, "consumed");
  }));

test("drawingAnswerProblem lets a non-final drawing part close as a recorded gap but not on demonstrated facets", () => {
  const payload = {
    drawingRequired: true,
    messages: [{ kind: "human", seq: 1, text: "I do not know" }],
  };
  const facet = (status: string) => ({
    id: "f1",
    description: "Draws the flow",
    status,
  });
  const close = (knowledge: object) => ({
    text: "ok",
    complete: false,
    partComplete: true,
    knowledge,
  });
  assert.equal(
    drawingAnswerProblem(payload, close({ facets: [facet("gap")] })),
    undefined,
  );
  assert.equal(
    drawingAnswerProblem(
      payload,
      close({ facets: [], signal: { fluency: "declared-gap" } }),
    ),
    undefined,
  );
  const refused = drawingAnswerProblem(
    payload,
    close({ facets: [facet("demonstrated")] }),
  );
  assert.match(refused ?? "", /drawing/);
  assert.match(refused ?? "", /record the gap in knowledge\.facets/);
  assert.match(refused ?? "", /outcome:'gap'/);
});
