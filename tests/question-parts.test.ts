import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
// @ts-expect-error Direct .mjs contract test.
import { taskInstructions, validateAnswer } from "../scripts/lib/ai-contracts.mjs"; // prettier-ignore
import {
  closesPart,
  composePrompt,
  partReplyProblem,
  compoundPartProblem,
  promptPreviewProblem,
  partRequests,
  partsProblem,
  stagedParts,
} from "../scripts/lib/question-parts.mjs";
import {
  checkBridge,
  ensureProblem,
  regenerateQuestion,
  resumableGeneration,
  send,
} from "../src/ai";
import { initialStudy } from "../src/curriculum";
import { probeFacets } from "../src/knowledge-probe";
import type { Encounter, Roadmap } from "../src/model";
import {
  advancePart,
  openPartSince,
  nextPartOffer,
  openPart,
  partMarkers,
  questionHtml,
  requestStage,
} from "../src/question-parts";
import { localHandoff } from "./helpers/local-handoff";
import { preparePracticeRooms } from "./helpers/practice-questions";
import { createRecord } from "./helpers/record";

const roadmap: Roadmap = JSON.parse(
  readFileSync("public/curriculum.json", "utf8"),
);
const noHelp = { nudges: [], hints: [], gives: [], offers: [] };
const staged = (
  partsDone?: number[],
  state: Encounter["state"] = "in-progress",
) =>
  ({
    state,
    partsDone,
    problem: {
      prompt: "ignored when staged",
      staged: { shared: "SHARED facts", parts: ["FIRST ask", "SECOND ask"] },
    },
  }) as unknown as Encounter;

test("generated parts are validated and composed into one whole prompt", () => {
  assert.equal(partsProblem(undefined), undefined);
  assert.equal(partsProblem(["One ask"]), undefined);
  for (const bad of [[], "one", [""], ["a", 2]])
    assert.match(partsProblem(bad) ?? "", /parts must be an array/);
  // The number of parts has no limit.
  assert.equal(partsProblem(Array(12).fill("ask")), undefined);
  assert.equal(composePrompt("Scenario.", ["Why?"]), "Scenario.\n\nWhy?");
  assert.equal(
    composePrompt("Scenario.", ["Why?", "What next?"]),
    "Scenario.\n\n**Part 1 of 2**\n\nWhy?\n\n**Part 2 of 2**\n\nWhat next?",
  );
  // One ask, or none recorded, is a question shown whole.
  assert.equal(
    stagedParts({ staged: { shared: "s", parts: ["only"] } }),
    undefined,
  );
  assert.equal(stagedParts({ prompt: "plain" }), undefined);
  assert.deepEqual(stagedParts({ staged: { shared: "s", parts: ["a", "b"] } }), ["a", "b"]); // prettier-ignore
});

test("the tutor contract and validators enforce one part at a time", () => {
  assert.match(taskInstructions("generate", {}), /One part at a time/);
  assert.match(taskInstructions("tutor", {}), /payload\.stage is present/);
  const first = { stage: { part: 1, of: 2, question: "FIRST ask" } };
  const last = { stage: { part: 2, of: 2, question: "SECOND ask" } };
  assert.equal(partReplyProblem({}, { complete: true }), undefined);
  assert.equal(partReplyProblem(last, { complete: true }), undefined);
  assert.match(
    partReplyProblem(first, { complete: true }) ?? "",
    /only seen part 1 of 2/,
  );
  assert.match(
    partReplyProblem(first, { complete: false, partComplete: "yes" }) ?? "",
    /partComplete must be true or false/,
  );
  assert.equal(
    closesPart(first, { complete: false, partComplete: true }),
    true,
  );
  assert.equal(closesPart(first, { complete: false }), false);
  // The last part is closed by finishing the question, never by partComplete.
  assert.equal(
    closesPart(last, { complete: false, partComplete: true }),
    false,
  );
  assert.equal(closesPart({}, { complete: false, partComplete: true }), false);
  const job = (payload: object) => ({
    operation: "tutor",
    payload: { mode: "terminal-dialogue", helpPolicy: { unlocked: [] }, ...payload }, // prettier-ignore
  });
  assert.throws(
    () => validateAnswer(job(first), { help: noHelp, text: "Done", complete: true }), // prettier-ignore
    /cannot be complete yet/,
  );
  validateAnswer(job(first), { help: noHelp, text: "Accepted.", complete: false, partComplete: true }); // prettier-ignore
  validateAnswer(job(last), { help: noHelp, text: "Done", complete: true });
});

test("the question pane shows the shared material with the open part only", () => {
  assert.deepEqual(openPart(staged()), { part: 1, of: 2, question: "FIRST ask" }); // prettier-ignore
  assert.equal(openPart(staged([7]))?.part, 2);
  assert.equal(openPart({ problem: { prompt: "plain" } } as Encounter), undefined); // prettier-ignore
  const one = questionHtml(staged());
  assert.match(one, /SHARED facts/);
  assert.match(one, /class="question-part" data-part="1"/);
  assert.match(one, /Part 1 of 2/);
  assert.doesNotMatch(one, /SECOND ask|earlier-parts/);
  const two = questionHtml(staged([7]));
  assert.match(two, /class="question-part" data-part="2"[^]*SECOND ask/);
  assert.match(two, /<details class="earlier-parts">[^]*FIRST ask/);
  // A finished question shows every part, with nothing left to fade.
  const done = questionHtml(staged([7], "consumed"));
  assert.match(done, /FIRST ask[^]*SECOND ask/);
  assert.doesNotMatch(done, /class="question-part"|earlier-parts/);
  assert.equal(
    questionHtml({ state: "in-progress", problem: { prompt: "**Plain**" } } as Encounter), // prettier-ignore
    "<p><strong>Plain</strong></p>",
  );
  assert.match(partMarkers(staged([7])).get(7) ?? "", /Part 1 of 2 answered[^]*Part 2 follows/); // prettier-ignore
  assert.equal(partMarkers(staged()).size, 0);
});

test("a confirmed part waits for the learner, then the next one opens", () => {
  const e = staged();
  e.tutor = [{ seq: 4 }, { seq: 5 }] as Encounter["tutor"];
  // Nothing is offered until the tutor confirms the part.
  assert.equal(nextPartOffer(e), "");
  assert.equal(advancePart(e), false);
  e.partReady = 5;
  assert.match(nextPartOffer(e), /Part 1 of 2 answered[^]*data-next-part/);
  assert.doesNotMatch(nextPartOffer(e), /clears/);
  assert.deepEqual(requestStage(e), { part: 1, of: 2, question: "FIRST ask", confirmed: true }); // prettier-ignore
  assert.equal(openPartSince(e), undefined);
  // A follow-up on the confirmed part belongs to that part.
  e.tutor.push(...([{ seq: 6 }, { seq: 7 }] as Encounter["tutor"]));
  assert.equal(advancePart(e), true);
  assert.deepEqual(e.partsDone, [7]);
  assert.equal(e.partReady, undefined);
  assert.equal(openPartSince(e), 7);
  assert.equal(nextPartOffer(e), "");
  // The tutor is told which messages belong to the part now open.
  assert.deepEqual(requestStage(e), { part: 2, of: 2, question: "SECOND ask", since: 7 }); // prettier-ignore
  // The last part has nothing after it.
  e.partReady = 9;
  assert.equal(nextPartOffer(e), "");
  assert.equal(advancePart(e), false);
  assert.equal(requestStage({ problem: { prompt: "plain" } } as Encounter), undefined); // prettier-ignore
});

test("real bridge: a generated question is staged, worked part by part, and finished once", async () => {
  const original = globalThis.fetch;
  const relay = await localHandoff();
  const status = (mode: string) => async () =>
    Response.json({ mode, label: "Synthetic", detail: "No real AI", capabilities: [] }); // prettier-ignore
  try {
    globalThis.fetch = status("development");
    await checkBridge();
    const g = createRecord(roadmap);
    preparePracticeRooms(g, roadmap);
    const e = g.encounters["question-0"];
    e.owner = "human";
    e.problem!.staged = { shared: "SHARED", parts: ["FIRST ask", "SECOND ask"] }; // prettier-ignore
    const facets = probeFacets(e.problem!);
    globalThis.fetch = (url, options) =>
      original(new URL(String(url), relay.base), {
        ...options,
        headers: { ...options?.headers, Origin: "http://127.0.0.1:5173" },
      });
    await checkBridge();
    const jobs: any[] = [];
    const accepted = {
      help: noHelp,
      text: "Accepted: that covers this part. You left one point open.",
      complete: false,
      partComplete: true,
      knowledge: { facets: [{ id: facets[0].id, status: "gap" }] },
    };
    relay.answerWith((job) => {
      jobs.push(job);
      return {
        valid: accepted,
        // Finishing while part 2 is still hidden is refused by the relay.
        invalid: [{ help: noHelp, text: "All done.", complete: true }],
      };
    });
    await send(g, e, "My answer to the first part; I do not know the rest", roadmap); // prettier-ignore
    assert.deepEqual(jobs[0].payload.stage, { part: 1, of: 2, question: "FIRST ask" }); // prettier-ignore
    assert.equal(relay.rejected, 1);
    assert.equal(e.state === "consumed", false);
    // The part is confirmed but stays open until the learner moves on.
    assert.equal(e.partReady, e.tutor.at(-1)!.seq);
    assert.deepEqual(e.partsDone ?? [], []);
    assert.equal(openPart(e)?.part, 1);
    assert.deepEqual(
      (g.study.knowledgeGaps ?? []).map((gap) => gap.facet.id),
      [facets[0].id],
      "a point given up when leaving a part is recorded as a gap",
    );

    // A follow-up before moving on is still about the confirmed part.
    relay.answerWith((job) => {
      jobs.push(job);
      return { valid: { help: noHelp, text: "Because of the fixed facts.", complete: false, partComplete: true } }; // prettier-ignore
    });
    await send(g, e, "Why was that accepted?", roadmap);
    assert.deepEqual(jobs[1].payload.stage, { part: 1, of: 2, question: "FIRST ask", confirmed: true }); // prettier-ignore
    const left = e.tutor.at(-1)!.seq;
    assert.equal(advancePart(e), true);
    assert.deepEqual(e.partsDone, [left]);
    assert.equal(openPart(e)?.part, 2);

    relay.answerWith((job) => {
      jobs.push(job);
      return { valid: { help: noHelp, text: "Solved.", complete: true, partComplete: true } }; // prettier-ignore
    });
    // The learner answers the new part without restating it: the request
    // names the part and where its messages start.
    await send(g, e, "It is the second one", roadmap);
    assert.deepEqual(jobs.at(-1).payload.stage, { part: 2, of: 2, question: "SECOND ask", since: left }); // prettier-ignore
    assert.equal(jobs.at(-1).payload.messages.length, e.tutor.length - 1, "the tutor still receives the earlier parts' conversation"); // prettier-ignore
    assert.equal(e.state, "consumed");
    assert.equal(e.partsDone!.length, 1);
    assert.equal(e.submissions.length, 1);
    // Chat after the question is finished carries no stage.
    relay.answerWith((job) => {
      jobs.push(job);
      return { valid: { text: "Happy to discuss." } };
    });
    await send(g, e, "One more thought", roadmap);
    assert.equal(jobs.at(-1).payload.stage, undefined);
  } finally {
    globalThis.fetch = status("development");
    await checkBridge();
    globalThis.fetch = original;
    await relay.close();
  }
});

test("a generated reply's parts become the stored staged question", async () => {
  const original = globalThis.fetch;
  let parts: unknown = ["FIRST ask", " SECOND ask "];
  let partSolveSeconds: unknown = [120, 240];
  try {
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input) === "/api/status")
        return Response.json({ mode: "claude-cli", label: "Fixture", capabilities: ["generate", "tutor", "assess"], detail: "Test fixture" }); // prettier-ignore
      const c = JSON.parse(String(init?.body)).payload.contract;
      return Response.json({
        title: "Fixture",
        prompt: "SHARED facts.",
        parts,
        // A reply cannot supply the staged form itself.
        staged: { shared: "forged", parts: ["x", "y"] },
        starter: "",
        rubric: ["fixture"],
        contract: c,
        estimatedSolveSeconds: 2400,
        partSolveSeconds,
        scopeDefinitions: c.objectiveIds.map((id: string, i: number) => ({
          id: `${id}/D${c.depth}`,
          objectiveId: id,
          depth: c.depth,
          sourceScope: c.scopes[i],
          facets: [{ id: "scope", description: "Synthetic scope" }],
        })),
      });
    }) as typeof fetch;
    await checkBridge();
    const g = createRecord(roadmap, initialStudy(roadmap, "live"));
    const e = g.encounters["question-0"];
    e.studyOnly = true;
    await ensureProblem(g, e, roadmap);
    assert.equal(e.error, undefined);
    assert.deepEqual(e.problem!.staged, { shared: "SHARED facts.", parts: ["FIRST ask", "SECOND ask"] }); // prettier-ignore
    assert.match(e.problem!.prompt, /^SHARED facts\.\n\n\*\*Part 1 of 2\*\*\n\nFIRST ask/); // prettier-ignore
    assert.equal("parts" in e.problem!, false);
    // A long question is kept; its per-part times are stored as measured.
    assert.equal(e.problem!.estimatedSolveSeconds, 2400);
    assert.deepEqual(e.problem!.partSolveSeconds, [120, 240]);
    // A discarded question starts its replacement at the first part.
    e.partsDone = [3];
    e.partReady = 9;
    // So does its board: the tutor's drawing and an unsent learner drawing
    // belong to the discarded question.
    e.board = { changes: [{ version: 1 }] } as unknown as Encounter["board"];
    e.drawingDraft = [{ id: "d1" }] as unknown as Encounter["drawingDraft"];
    e.drawingDraftBase = 1;
    assert.equal(regenerateQuestion(g, e, roadmap), true);
    assert.equal(e.partsDone, undefined);
    assert.equal(e.board, undefined);
    assert.equal(e.drawingDraft, undefined);
    assert.equal(e.drawingDraftBase, undefined);
    parts = ["Only ask"];
    // A miscounted list is dropped, never a reason to refuse the question.
    partSolveSeconds = [60, 60];
    await ensureProblem(g, e, roadmap);
    assert.equal(e.problem!.partSolveSeconds, undefined);
    // So is a non-positive or non-number entry; an overrun the relay let
    // through on its last attempt is kept as measured.
    for (const [times, kept] of [
      [[0], undefined],
      [["60"], undefined],
      [[900], [900]],
    ] as const) {
      regenerateQuestion(g, e, roadmap);
      partSolveSeconds = times;
      await ensureProblem(g, e, roadmap);
      assert.deepEqual(e.problem!.partSolveSeconds, kept);
    }
    assert.equal(e.problem!.staged, undefined);
    assert.equal(e.problem!.prompt, "SHARED facts.\n\nOnly ask");
    regenerateQuestion(g, e, roadmap);
    parts = ["ok", ""];
    await ensureProblem(g, e, roadmap);
    assert.equal(e.problem, undefined);
    assert.match(e.error ?? "", /parts must be an array/);
  } finally {
    globalThis.fetch = async () =>
      Response.json({ mode: "development", label: "Cleanup", detail: "", capabilities: [] }); // prettier-ignore
    await checkBridge();
    globalThis.fetch = original;
  }
});

test("a generation cut off before its answer is resumable; a refused one waits for its button", async () => {
  const original = globalThis.fetch;
  const online = () =>
    Response.json({ mode: "claude-cli", label: "Fixture", capabilities: ["generate", "tutor", "assess"], detail: "Test fixture" }); // prettier-ignore
  try {
    // The relay stays reachable, but the request itself is cut.
    globalThis.fetch = (async (input: unknown) => {
      if (String(input) === "/api/status") return online();
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    await checkBridge();
    const g = createRecord(roadmap, initialStudy(roadmap, "live"));
    const e = g.encounters["question-0"];
    e.studyOnly = true;
    assert.equal(resumableGeneration(g, e.id), undefined);
    await ensureProblem(g, e, roadmap);
    assert.match(e.error ?? "", /sent again automatically/);
    assert.equal(resumableGeneration(g, e.id), e);
    assert.equal(resumableGeneration(g, undefined), undefined);
    assert.equal(resumableGeneration(g, "no-such-question"), undefined);
    const requestId = e.pendingGeneration!.requestId;
    // A reply the app refuses is not resent: its identity is renewed and the
    // learner decides with Retry.
    globalThis.fetch = (async (input: unknown) => {
      if (String(input) === "/api/status") return online();
      return Response.json({ title: "Broken" });
    }) as typeof fetch;
    await ensureProblem(g, e, roadmap);
    assert.equal(e.problem, undefined);
    assert.ok(e.error);
    assert.notEqual(e.pendingGeneration!.requestId, requestId);
    assert.equal(resumableGeneration(g, e.id), undefined);
  } finally {
    globalThis.fetch = async () =>
      Response.json({ mode: "development", label: "Cleanup", detail: "", capabilities: [] }); // prettier-ignore
    await checkBridge();
    globalThis.fetch = original;
  }
});

test("a part that asks for more than one thing is sent back, a single ask is not", () => {
  const single = [
    "For `TimerQueueA`, give the worst-case cost of one `schedule` in terms of the current size `k`.",
    "State is kept in Redis. Which key expires first, and why?",
    "Which would you use? Why?",
    "Implement `largest_group(latencies, k)` in Python.",
    "A teammate proposes removing the check. Is this a good design, and why?",
  ];
  for (const part of single) assert.equal(partRequests(part).length, 1, part);
  assert.equal(compoundPartProblem(single), undefined);
  assert.equal(compoundPartProblem(undefined), undefined);
  const compound = [
    "Which approach would you use, and why? Give its total time cost.",
    "For A, give the cost of one `schedule`. Do the same for B.",
    "Propose one guardrail metric. Say what harm it would catch.",
    // From the 2026-11-28 generate quality loop: one request over a list.
    "Give the full `FormState` after each of events 1-5, and why.",
    "Classify these three values. For each, say who owns it, and why.",
    // The 2026-11-27 loop, round 2: a request per item in other words.
    "List, in order, the checks the server runs, giving for each the HTTP status the client receives.",
    "Map it onto these seven types. For each type, state the change it needs.",
    "Which problem in `f` would you fix first, and why each?",
  ];
  for (const part of compound)
    assert.match(
      compoundPartProblem(["Which is faster, and why?", part]) ?? "",
      /^parts\[1\] asks for more than one thing/,
      part,
    );
  // An open request for several findings leaves the number unstated.
  assert.match(
    compoundPartProblem([
      "Which problems in `delete_photo` would you require fixed before accepting it?",
    ]) ?? "",
    /'Which problems' asks for an unstated number of findings/,
  );
  // One finding, a fact about bugs, and a lead-in clause are not.
  assert.equal(
    compoundPartProblem([
      "What problem would you raise about the `<img>`, and why?",
      "The team tracks which bugs are open. Which one blocks the release, and why?",
      "Knowing what you know now, what would you do differently, and why?",
      "For each request, the server logs the user. What does it log first?",
    ]),
    undefined,
  );
  // A loop in a specification, or in code, is not a request per item.
  assert.equal(
    compoundPartProblem([
      "Implement `totals(orders)` returning, for each user, their total.",
      "What does `for each, x` print?",
    ]),
    undefined,
  );
  assert.match(
    compoundPartProblem(["Label each line as safe or unsafe."]) ?? "",
    /'Label each' asks for one answer per item/,
  );
  // From the 2026-11-28 generate quality loop, round 2: a count of items of
  // one kind in one part.
  assert.match(
    compoundPartProblem([
      "Name the two assumptions in your framing that would most change what you build.",
    ]) ?? "",
    /'Name the two assumptions' asks for several items of one kind/,
  );
  assert.match(
    compoundPartProblem(["Give three risks of this rollout."]) ?? "",
    /'Give three risks' asks for several items of one kind/,
  );
  // Round 5: several asks listed in one sentence, after a colon or with 'and'.
  assert.match(
    compoundPartProblem([
      "Describe the first slice: what the user does in it, which layers it touches, and why it can be verified on its own.",
    ]) ?? "",
    /'what the user does in it, which layers it touches' lists several asks in one sentence/,
  );
  assert.match(
    compoundPartProblem([
      "For each value, say who is authoritative for it and how long it lives.",
    ]) ?? "",
    /^parts\[0\] asks for more than one thing/,
  );
  assert.match(
    compoundPartProblem([
      "Describe what the user sees and what they can do.",
    ]) ?? "",
    /lists several asks in one sentence/,
  );
  // One answer with its reason or its evidence, a time clause, and a
  // relative clause in a fact are not listed asks.
  assert.equal(
    compoundPartProblem([
      "What does the console print, in order, and why?",
      "Which category is the main cause of the wait, and what in the trace shows it?",
      "What happens when the user types and when they click Send?",
      "Her team, which is on Studio and which she pays for, owns it. Which check rejects the request first, and why?",
      // 2026-12-08 fig-gen runs: a leading time clause sets the scene.
      "When the user types one character into the caption box, what rendering work happens that does not need to, and why?",
      "When a screen-reader user's focus reaches the delete button, what will they hear about it, and why?",
      "Does the quoted line state a user outcome? Say why.",
      // bl3 runs: a yes/no judgment with its reason is one answer.
      "Is the teammate's Outcome line a user outcome? Why or why not?",
      "Should the team ship this flag to everyone today? Why?",
      // lf4 run: a qualifier on the reason frames that one reason.
      "Which one would you cover, and why, in terms of what would go wrong for users and how often?",
    ]),
    undefined,
  );
  // A second real question after the yes/no one is still two requests.
  for (const part of [
    "Is the teammate's Outcome line a user outcome? What would you write instead?",
    "Is this index needed? Why or why not? Which query would it slow down?",
    "Which one would you cover, and why, and how long would it take?",
  ])
    assert.match(
      compoundPartProblem([part]) ?? "",
      /^parts\[0\] asks for more than one thing/,
      part,
    );
  // A question opening with 'when' is still an ask of its own.
  assert.match(
    compoundPartProblem(["When does the effect run, and what does it log?"]) ??
      "",
    /lists several asks in one sentence/,
  );
  // One value that happens to hold a number is not a count of items.
  assert.equal(
    compoundPartProblem([
      "Name the two-pointer technique this loop uses.",
      "State how long the job takes if it runs two times a day.",
      "Compare the two approaches, and why?",
      "What does `give(2, x)` return?",
    ]),
    undefined,
  );
  // Code is material, never a request.
  assert.equal(
    partRequests("```py\n# Give x? List y.\n```\nWhat does it print?").length,
    1,
  );
});

test("a shared prompt that previews what the parts ask is sent back, scenario facts are not", () => {
  // From the 2026-11-28 generate quality loop, round 4: a label block in the
  // prompt that restated and defined the four parts' asks.
  assert.match(
    promptPreviewProblem(
      "A PM asks for a Remove background button.\n\nYou'll restate this request with four labels:\n- user outcome: what the user achieves.",
      ["Write the user outcome.", "Name one constraint."],
    ) ?? "",
    /^prompt tells the learner what the parts will ask \('You'll restate'\)/,
  );
  assert.match(
    promptPreviewProblem("Your task is to classify three values.", ["A?"]) ??
      "",
    /'Your task is to'/,
  );
  for (const prompt of [
    "You will be given an integer array `nums`.",
    "After saving, you'll see a toast.",
    "```js\n// you'll answer this later\n```",
  ])
    assert.equal(promptPreviewProblem(prompt, ["What happens?"]), undefined);
  // A question shown whole keeps its ask in prompt.
  assert.equal(
    promptPreviewProblem("You'll explain the bug below.", undefined),
    undefined,
  );
});

test("generate refuses scope definitions the app would refuse, inside the same call", () => {
  const contract = { track: "PE", depth: 1, objectiveIds: ["PE:T01.1"] };
  const reply = (id: string) => ({
    title: "t",
    prompt: "p",
    starter: "",
    rubric: ["r"],
    parts: ["One?"],
    contract,
    scopeDefinitions: [
      {
        id: "PE:T01.1/D1",
        objectiveId: "PE:T01.1",
        depth: 1,
        facets: [{ id, description: "d" }],
      },
    ],
  });
  const job = { operation: "generate", payload: { contract } };
  // Real Opus replies on 2026-11-28 used the scope id as a prefix.
  for (const bad of ["PE:T05.1/D1:responsibility-boundary", "a/b", ""])
    assert.throws(
      () => validateAnswer(job, reply(bad), { final: true }),
      /Facet id .* is not allowed/,
    );
  assert.doesNotThrow(() =>
    validateAnswer(job, reply("responsibility-boundary"), { final: true }),
  );
  // Real Opus replies (2026-11-28, 2026-12-08) used the contract id or other
  // punctuation as the scope id. The id follows from objectiveId and depth,
  // so it is rewritten instead of costing a correction.
  for (const written of ["live-0-PE:T01.1/D1", "PE.T01.1.D1"]) {
    const wrongScope = reply("core");
    wrongScope.scopeDefinitions[0].id = written;
    assert.doesNotThrow(() => validateAnswer(job, wrongScope, { final: true }));
    assert.equal(wrongScope.scopeDefinitions[0].id, "PE:T01.1/D1");
  }
  const noId: Record<string, unknown> = reply("core").scopeDefinitions[0];
  delete noId.id;
  assert.throws(
    () =>
      validateAnswer(
        job,
        { ...reply("core"), scopeDefinitions: [noId] },
        { final: true },
      ),
    /scopeDefinitions id must be exactly "PE:T01.1\/D1"/,
  );
  const otherObjective = reply("core");
  otherObjective.scopeDefinitions[0].objectiveId = "PE:T02.1";
  assert.throws(
    () => validateAnswer(job, otherObjective, { final: true }),
    /not one of the contract's objectiveIds/,
  );
  assert.match(
    taskInstructions("generate", { contract }) as string,
    /a facet id is a short slug of letters, digits, hyphens, underscores or dots/,
  );
});
