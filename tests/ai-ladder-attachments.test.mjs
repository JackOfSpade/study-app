import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { readCases, runLadder } from "../scripts/ai-ladder.mjs";
import { createClaudeGateway } from "../scripts/claude-gateway.mjs";

/** A tiny valid PNG (1x1), with a byte varied so each picture differs. */
function png(variant = 0) {
  const bytes = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
      "1f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082",
    "hex",
  );
  const data = Buffer.concat([bytes, Buffer.from([variant])]);
  return {
    sha256: createHash("sha256").update(data).digest("hex"),
    mediaType: "image/png",
    data: data.toString("base64"),
  };
}

const store = () => mkdtempSync(join(tmpdir(), "ai-ladder-attachments-"));
const drawn = (id, picture) => ({
  id,
  kind: "human",
  text: "",
  drawing: { base: -1, elements: [] },
  drawingImage: {
    sha256: picture.sha256,
    mediaType: "image/png",
    width: 1200,
    height: 750,
  },
});

function caseFile(cases) {
  const file = join(store(), "cases.json");
  writeFileSync(file, JSON.stringify(cases));
  return file;
}

test("a case's attachments are checked as the bridge checks them and kept as images", () => {
  const a = png(1);
  const b = png(2);
  const [tutor, assess, plain] = readCases(
    caseFile([
      {
        id: "t",
        operation: "tutor",
        payload: { messages: [drawn("m1", a), drawn("m2", b)] },
        attachments: [a, b],
      },
      {
        id: "a",
        operation: "assess",
        payload: { packet: { tutor: [drawn("m9", a)] } },
        attachments: [a],
      },
      { id: "p", operation: "tutor", payload: {}, attachments: [] },
    ]),
  );
  assert.deepEqual(
    tutor.attachments.map((image) => [image.messageId, image.data]),
    [
      ["m1", a.data],
      ["m2", b.data],
    ],
  );
  assert.equal(assess.attachments[0].messageId, "m9");
  // No pictures: the case has exactly the shape it always had.
  assert.deepEqual(plain, { id: "p", operation: "tutor", payload: {} });
});

test("a case the relay would refuse fails when the cases are read", () => {
  const a = png(1);
  const unreferenced = caseFile([
    {
      id: "x",
      operation: "tutor",
      payload: { messages: [] },
      attachments: [a],
    },
  ]);
  assert.throws(() => readCases(unreferenced), /Case x .*not referenced/);
  const wrongOperation = caseFile([
    {
      id: "g",
      operation: "generate",
      payload: { messages: [drawn("m1", a)] },
      attachments: [a],
    },
  ]);
  assert.throws(() => readCases(wrongOperation), /tutor or assessment/);
  const tampered = caseFile([
    {
      id: "h",
      operation: "tutor",
      payload: { messages: [drawn("m1", a)] },
      attachments: [{ ...a, sha256: png(3).sha256 }],
    },
  ]);
  assert.throws(() => readCases(tampered), /Case h/);
});

test("an arm passes a case's pictures to the gateway, and a case without any exactly as before", async () => {
  const a = png(1);
  const cases = readCases(
    caseFile([
      {
        id: "t",
        operation: "tutor",
        payload: { messages: [drawn("m1", a)] },
        attachments: [a],
      },
      { id: "p", operation: "tutor", payload: {} },
    ]),
  );
  const calls = [];
  await runLadder({
    cases,
    settings: "sonnet:low",
    out: store(),
    ephemeral: true,
    parallel: 1,
    log: () => {},
    gatewayFactory: () => ({
      run: async (...args) => {
        calls.push(args);
        return { text: "ok" };
      },
    }),
  });
  assert.equal(calls.length, 2);
  const [withPictures, without] = calls;
  assert.deepEqual(withPictures[2], {
    attachments: [{ messageId: "m1", mediaType: "image/png", data: a.data }],
  });
  assert.equal(without.length, 2);
});

test("the pictures reach the CLI's stdin as labelled image blocks", async () => {
  const a = png(1);
  const [entry] = readCases(
    caseFile([
      {
        id: "t",
        operation: "tutor",
        payload: { requestId: "r1", messages: [drawn("m1", a)] },
        attachments: [a],
      },
    ]),
  );
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  const inputs = [];
  const spawn = (_binary, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => child.emit("close", null);
    let input = "";
    child.stdin.on("data", (d) => (input += d));
    child.stdin.on("end", () => {
      inputs.push(input);
      const model = args[args.indexOf("--model") + 1];
      child.stdout.write(
        `${JSON.stringify({ type: "system", subtype: "init", model: `claude-${model}-5-5` })}\n`,
      );
      child.stdout.write(
        `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: '{"text":"ok"}' })}\n`,
      );
      child.stdout.end();
      child.emit("close", 0);
    });
    return child;
  };
  const { rows } = await runLadder({
    cases: [entry],
    settings: "sonnet:low",
    out: store(),
    ephemeral: true,
    log: () => {},
    gatewayFactory: (options) =>
      createClaudeGateway({
        ...options,
        env: { PATH: dir },
        cwd: dir,
        spawn,
        validate: () => {},
      }),
  });
  assert.equal(rows[0].outcome, "valid");
  assert.equal(inputs.length, 1);
  const content = JSON.parse(inputs[0]).message.content;
  assert.equal(content[0].type, "text");
  assert.match(content[1].text, /message m1/);
  assert.deepEqual(content[2], {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: a.data },
  });
});

test("classroom-picture cases carry the picture route's labelled candidates", () => {
  const a = png(1);
  const b = png(2);
  const candidate = (picture, n) => ({
    label: `Candidate image ${n}: a photo (web search)`,
    mediaType: "image/png",
    data: picture.data,
  });
  const payload = {
    candidates: [
      { number: 1, title: "a", source: "web", width: 1, height: 1 },
      { number: 2, title: "b", source: "web", width: 1, height: 1 },
    ],
  };
  const [read] = readCases(
    caseFile([
      {
        id: "pic",
        operation: "classroom-picture",
        payload,
        attachments: [candidate(a, 1), candidate(b, 2)],
      },
    ]),
  );
  assert.deepEqual(
    read.attachments.map((image) => [image.label, image.data]),
    [
      ["Candidate image 1: a photo (web search)", a.data],
      ["Candidate image 2: a photo (web search)", b.data],
    ],
  );
  for (const [attachments, message] of [
    [[candidate(a, 1)], /exactly one picture/],
    [[candidate(a, 1), { ...candidate(b, 2), mediaType: "image/gif" }], /JPEG/],
    [[candidate(a, 1), { ...candidate(b, 2), sha256: b.sha256 }], /only label/],
    [[candidate(a, 1), { ...candidate(b, 2), data: "not base64!" }], /base64/],
  ])
    assert.throws(
      () =>
        readCases(
          caseFile([
            { id: "bad", operation: "classroom-picture", payload, attachments },
          ]),
        ),
      message,
    );
});
