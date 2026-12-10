import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { preparePracticeRooms } from "./helpers/practice-questions";
import { checkBridge, retryTutorRequest, send } from "../src/ai";
import type { Roadmap, TutorRequest } from "../src/model";
import { decode, encode, recover } from "../src/persistence";
import { createRecord } from "./helpers/record";
const r: Roadmap = JSON.parse(readFileSync("public/curriculum.json", "utf8"));
async function fixture(
  run: (
    g: any,
    e: any,
    calls: any[],
    reply: (fn: (p: any) => Promise<Response>) => void,
  ) => Promise<void>,
) {
  const original = globalThis.fetch;
  const calls: any[] = [];
  let connected = false;
  let respond = async (_p: any) =>
    Response.json({ text: "What changes?", complete: false });
  globalThis.fetch = async (url, init) => {
    if (String(url) === "/api/status")
      return Response.json({
        mode: connected ? "claude-cli" : "development",
        label: "Synthetic",
        detail: "No real AI",
        capabilities: connected ? ["tutor"] : [],
      });
    const p = JSON.parse(String(init?.body));
    calls.push(p);
    return respond(p);
  };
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
      respond = fn;
    });
  } finally {
    connected = false;
    await checkBridge();
    globalThis.fetch = original;
  }
}
const parsed = (job: { payloadJson: string }) => JSON.parse(job.payloadJson);
const hasContext = (job: { payloadJson: string }) => {
  const p = parsed(job);
  return (
    Object.hasOwn(p, "curriculum") &&
    Object.hasOwn(p, "progressContext") &&
    typeof p.curriculum === "string" &&
    typeof p.progressContext === "string"
  );
};
const released = (job: { payloadJson: string }) => {
  const p = parsed(job);
  return (
    !Object.hasOwn(p, "curriculum") && !Object.hasOwn(p, "progressContext")
  );
};

test("an applied tutor job releases curriculum and progressContext but keeps its identity", async () =>
  fixture(async (_g, e, calls, reply) => {
    reply(async () => Response.json({ text: "Go on", complete: false }));
    await send(_g, e, "My first answer", r);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].payload.curriculum.length > 100);
    assert.ok(calls[0].payload.progressContext.length > 100);
    const job = e.tutorRequests[0];
    assert.equal(job.state, "applied");
    assert.ok(released(job));
    const p = parsed(job);
    assert.equal(p.requestId, job.id);
    assert.equal(p.sessionId, `${e.runId}/${e.id}/private`);
    assert.equal(p.mode, "terminal-dialogue");
    assert.equal(p.prompt, "My first answer");
    assert.deepEqual(p.helpPolicy, calls[0].payload.helpPolicy);
    assert.equal(p.draftRevision, calls[0].payload.draftRevision);
    // The question, probe, conversation and instruction live on the question
    // and in the code; a settled request keeps no second copy of them.
    for (const field of [
      "messages",
      "problem",
      "probe",
      "instruction",
      "responseFormat",
      "learning",
      "workspace",
      "submissions",
      "executions",
    ]) {
      assert.ok(Object.hasOwn(calls[0].payload, field), `${field} was sent`);
      assert.ok(!Object.hasOwn(p, field), `${field} was released`);
    }
    assert.ok(
      JSON.stringify(calls[0].payload).length - job.payloadJson.length >=
        100_000,
    );
  }));

test("settled tutor jobs stay small however long the conversation grows", async () =>
  fixture(async (g, e, _calls, reply) => {
    reply(async () => Response.json({ text: "Go on", complete: false }));
    const sizes: number[] = [];
    for (let i = 0; i < 8; i++) {
      await send(g, e, `Answer ${i}: ${"words ".repeat(120)}`, r);
      sizes.push(e.tutorRequests[i].payloadJson.length);
    }
    assert.ok(
      e.tutorRequests.every((job: TutorRequest) => job.state === "applied"),
    );
    // Each keeps its own message and identity, never the conversation before it.
    assert.ok(Math.max(...sizes) < 3_000, `largest settled job: ${sizes}`);
    assert.ok(sizes[7] - sizes[0] < 200, `no growth with length: ${sizes}`);
    // The conversation itself is untouched.
    assert.equal(e.tutor.filter((m: any) => m.kind === "human").length, 8);
  }));

const figure = {
  ops: [
    {
      op: "add",
      elements: [
        { type: "rect", id: "fig-a", x: 10, y: 10, w: 100, h: 50, label: "A" },
        { type: "rect", id: "fig-b", x: 200, y: 10, w: 100, h: 50, label: "B" },
      ],
    },
  ],
};

test("a settled request on a question with a figure drops its copy of the board", async () =>
  fixture(async (g, e, calls, reply) => {
    e.problem.board = figure;
    reply(async () => Response.json({ text: "Go on", complete: false }));
    await send(g, e, "My first answer", r);
    assert.equal(calls[0].payload.board.version, 0);
    assert.equal(calls[0].payload.board.elements.length, 2);
    assert.ok(Object.hasOwn(calls[0].payload, "drawingRequired"));
    const job = e.tutorRequests[0];
    assert.equal(job.state, "applied");
    const p = parsed(job);
    assert.ok(!Object.hasOwn(p, "board"), "board was released");
    assert.ok(!Object.hasOwn(p, "drawingRequired"));
    assert.ok(job.payloadJson.length < 3_000, `${job.payloadJson.length}`);
    // The question keeps the figure itself.
    assert.deepEqual(e.problem.board, figure);
  }));

test("an interrupted request on a question with a figure keeps its board until it settles", async () =>
  fixture(async (g, e, calls, reply) => {
    e.problem.board = figure;
    reply(async () => Response.json({ error: "outage" }, { status: 503 }));
    await send(g, e, "Captured answer", r);
    const job = e.tutorRequests[0];
    assert.equal(job.state, "interrupted");
    assert.deepEqual(parsed(job).board, calls[0].payload.board);
    const loaded = recover(decode(encode(g)));
    const saved = loaded.encounters[e.id].tutorRequests![0];
    assert.equal(saved.state, "interrupted");
    assert.equal(saved.payloadJson, job.payloadJson);
    assert.equal(parsed(saved).board.elements.length, 2);
    assert.ok(Object.hasOwn(parsed(saved), "drawingRequired"));
  }));

test("a save from before the board was released drops it on load, but only from settled requests", () => {
  const g = createRecord(r);
  const e = Object.values(g.encounters)[0];
  const job = (id: string, state: TutorRequest["state"]): TutorRequest => ({
    id,
    provider: "claude-cli",
    payloadJson: JSON.stringify({
      requestId: id,
      board: { version: 0, elements: figure.ops[0].elements },
      drawingRequired: false,
    }),
    questionSequence: 1,
    state,
  });
  e.tutorRequests = [job("applied-job", "applied"), job("open-job", "pending")];
  const [applied, open] = recover(decode(encode(g))).encounters[e.id]
    .tutorRequests!;
  assert.deepEqual(parsed(applied), { requestId: "applied-job" });
  assert.equal(open.state, "interrupted");
  assert.equal(open.payloadJson, e.tutorRequests[1].payloadJson);
});

test("a save from before this release shrinks on load, and the retired chat's session keeps its question", () => {
  const g = createRecord(r);
  const e = Object.values(g.encounters)[0];
  const full = {
    requestId: "old-job",
    sessionId: "s",
    mode: "terminal-dialogue",
    prompt: "kept",
    instruction: "i".repeat(13_000),
    responseFormat: "f".repeat(1_000),
    probe: { facets: [] },
    problem: { title: "t" },
    messages: [{ kind: "human", text: "m".repeat(5_000) }],
    learning: { track: "PY" },
    workspace: "w".repeat(2_000),
    submissions: [{ content: "c".repeat(2_000) }],
    executions: [],
  };
  e.tutorRequests = [
    {
      id: "old-job",
      provider: "claude-cli",
      payloadJson: JSON.stringify(full),
      questionSequence: 1,
      state: "applied",
    },
  ];
  const direct = {
    id: "direct-1",
    provider: "chatgpt-handoff",
    questionFingerprint: "a".repeat(64),
    state: "applied",
    payloadJson: JSON.stringify({
      requestId: "direct-1",
      questionFingerprint: "a".repeat(64),
      mode: "terminal-direct",
      problem: { title: "kept" },
      messages: [{ kind: "human", text: "kept" }],
      curriculum: "c".repeat(1_000),
    }),
  };
  (e as unknown as { directStudy: unknown }).directStudy = direct;
  const loaded = recover(decode(encode(g))).encounters[e.id];
  assert.deepEqual(parsed(loaded.tutorRequests![0]), {
    requestId: "old-job",
    sessionId: "s",
    mode: "terminal-dialogue",
    prompt: "kept",
  });
  const kept = parsed(
    (loaded as unknown as { directStudy: { payloadJson: string } }).directStudy,
  );
  assert.deepEqual(kept.problem, { title: "kept" });
  assert.deepEqual(kept.messages, [{ kind: "human", text: "kept" }]);
  assert.equal(kept.mode, "terminal-direct");
  assert.ok(!Object.hasOwn(kept, "curriculum"));
});

test("a settled job keeps only what identifies its topic-assessment context", () => {
  const g = createRecord(r);
  const e = Object.values(g.encounters)[0];
  const context = {
    topicIds: ["PY:T05"],
    depth: 1,
    sourceHash: "hash",
    frozenBeforeCurrentConversation: true,
    learner: "l".repeat(30_000),
    importedContext: "i".repeat(40_000),
    completedConversations: ["c".repeat(15_000)],
  };
  const job = (id: string, state: TutorRequest["state"]): TutorRequest => ({
    id,
    provider: "claude-cli",
    payloadJson: JSON.stringify({
      requestId: id,
      topicAssessmentContext: context,
    }),
    questionSequence: 1,
    state,
  });
  e.tutorRequests = [job("applied-job", "applied"), job("open-job", "pending")];
  const loaded = recover(decode(encode(g)));
  const [applied, open] = loaded.encounters[e.id].tutorRequests!;
  assert.deepEqual(parsed(applied), {
    requestId: "applied-job",
    topicAssessmentContext: {
      topicIds: ["PY:T05"],
      depth: 1,
      sourceHash: "hash",
      frozenBeforeCurrentConversation: true,
    },
  });
  // A request that can still be retried is sent again exactly as captured.
  assert.equal(open.state, "interrupted");
  assert.deepEqual(parsed(open).topicAssessmentContext, context);
});

test("an interrupted live job keeps its full payload through reload and retries identically", async () =>
  fixture(async (g, e, calls, reply) => {
    reply(async () => Response.json({ error: "outage" }, { status: 503 }));
    await send(g, e, "Captured answer", r);
    const job = e.tutorRequests[0];
    assert.equal(job.state, "interrupted");
    assert.ok(hasContext(job));
    const loaded = recover(decode(encode(g)));
    const resumed = loaded.encounters[e.id];
    const saved = resumed.tutorRequests![0];
    assert.equal(saved.state, "interrupted");
    assert.ok(hasContext(saved));
    assert.equal(saved.payloadJson, job.payloadJson);
    reply(async () => Response.json({ error: "outage" }, { status: 503 }));
    await retryTutorRequest(loaded, resumed, saved.id, r);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].payload, calls[0].payload);
    assert.ok(hasContext(saved));
  }));

test("a newer message supersedes an interrupted job and releases its context", async () =>
  fixture(async (g, e, _calls, reply) => {
    reply(async () => Response.json({ error: "outage" }, { status: 503 }));
    await send(g, e, "First answer", r);
    const old = e.tutorRequests[0];
    assert.equal(old.state, "interrupted");
    assert.ok(hasContext(old));
    reply(async () => Response.json({ text: "Keep going", complete: false }));
    await send(g, e, "Revised answer", r);
    assert.equal(old.state, "superseded");
    assert.ok(released(old));
    assert.equal(parsed(old).requestId, old.id);
  }));

test("recovering an archived question releases context from every tutor job, including interrupted ones", async () =>
  fixture(async (g, e, _calls, reply) => {
    reply(async () => Response.json({ error: "outage" }, { status: 503 }));
    await send(g, e, "Unanswered answer", r);
    assert.equal(e.tutorRequests[0].state, "interrupted");
    assert.ok(hasContext(e.tutorRequests[0]));
    g.study.archives.push(g.encounters[e.id]);
    delete g.encounters[e.id];
    const restored = recover(decode(encode(g)));
    assert.equal(restored.study.archives[0].id, e.id);
    const job = restored.study.archives[0].tutorRequests![0];
    assert.equal(job.state, "interrupted");
    assert.ok(released(job));
    assert.equal(parsed(job).requestId, job.id);
  }));

test("recover migrates existing saves: settled live jobs and all archived jobs shrink", () => {
  const g = createRecord(r);
  const ids = Object.keys(g.encounters);
  const e = g.encounters[ids[0]];
  const other = g.encounters[ids[1]];
  const big = (id: string) =>
    JSON.stringify({
      requestId: id,
      sessionId: `${g.id}/${e.id}/private`,
      mode: "terminal-dialogue",
      messages: [],
      curriculum: "c".repeat(50_000),
      progressContext: "p".repeat(50_000),
    });
  const applied: TutorRequest = {
    id: "applied-job",
    provider: "claude-cli",
    payloadJson: big("applied-job"),
    questionSequence: 1,
    state: "applied",
  };
  (e.tutorRequests ??= []).push(applied);
  const archivedEncounter = structuredClone(e);
  archivedEncounter.tutorRequests = [
    { ...applied, id: "archived-job", payloadJson: big("archived-job") },
  ];
  archivedEncounter.tutorRequests[0].state = "interrupted";
  g.study.archives.push(archivedEncounter);
  (other.tutorRequests ??= []).push({
    id: "pending-job",
    provider: "claude-cli",
    payloadJson: big("pending-job"),
    questionSequence: 1,
    state: "pending",
  });
  const before = encode(g).length;
  const loaded = recover(decode(encode(g)));
  const liveJob = loaded.encounters[e.id].tutorRequests![0];
  assert.equal(liveJob.state, "applied");
  assert.ok(released(liveJob));
  assert.equal(parsed(liveJob).requestId, "applied-job");
  assert.equal(parsed(liveJob).mode, "terminal-dialogue");
  const archJob = loaded.study.archives[0].tutorRequests![0];
  assert.equal(archJob.state, "interrupted");
  assert.ok(released(archJob));
  assert.equal(parsed(archJob).requestId, "archived-job");
  const pendingJob = loaded.encounters[other.id].tutorRequests!.find(
    (j) => j.id === "pending-job",
  )!;
  assert.equal(pendingJob.state, "interrupted");
  assert.ok(hasContext(pendingJob));
  assert.equal(parsed(pendingJob).curriculum.length, 50_000);
  assert.ok(before - encode(loaded).length >= 150_000);
});
