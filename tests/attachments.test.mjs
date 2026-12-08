import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  userMessageLine,
  validateAttachments,
} from "../scripts/lib/attachments.mjs";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (seed = 0, extra = 16) =>
  Buffer.from([
    ...SIGNATURE,
    ...Array.from({ length: extra }, (_, i) => (i + seed) % 256),
  ]);
const attachment = (bytes = png()) => ({
  sha256: createHash("sha256").update(bytes).digest("hex"),
  mediaType: "image/png",
  data: bytes.toString("base64"),
});
const message = (item, id = "m1", kind = "human") => ({
  id,
  kind,
  text: "here",
  drawingImage: {
    sha256: item.sha256,
    mediaType: "image/png",
    width: 10,
    height: 10,
  },
});
const payloadFor = (...items) => ({
  messages: items.map((item, i) => message(item, `m${i + 1}`)),
});

test("no attachments means no images, for any operation", () => {
  for (const operation of ["tutor", "generate"]) {
    assert.deepEqual(validateAttachments(operation, {}, undefined), {
      images: [],
    });
    assert.deepEqual(validateAttachments(operation, {}, []), { images: [] });
  }
});

test("a referenced PNG becomes an image tied to its message id", () => {
  const a = attachment();
  assert.deepEqual(validateAttachments("tutor", payloadFor(a), [a]), {
    images: [{ messageId: "m1", mediaType: "image/png", data: a.data }],
  });
});

test("three images pass and each is tied to its own message", () => {
  const items = [attachment(png(1)), attachment(png(2)), attachment(png(3))];
  const result = validateAttachments("tutor", payloadFor(...items), items);
  assert.equal(result.problem, undefined);
  assert.deepEqual(
    result.images.map((image) => [image.messageId, image.data]),
    items.map((item, i) => [`m${i + 1}`, item.data]),
  );
});

function refused(operation, payload, attachments) {
  const result = validateAttachments(operation, payload, attachments);
  assert.deepEqual(result.images, []);
  assert.equal(typeof result.problem, "string");
  assert.ok(result.problem.length > 0);
}

test("pictures are refused outside the tutor and assess operations", () => {
  const a = attachment();
  refused("generate", payloadFor(a), [a]);
  refused("lesson", payloadFor(a), [a]);
});

test("an assessment's pictures are checked against its evidence packet", () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => attachment(png(n)));
  const packet = { tutor: payloadFor(...items).messages };
  assert.deepEqual(
    validateAttachments("assess", { packet }, items).images.map(
      (i) => i.messageId,
    ),
    ["m1", "m2", "m3", "m4", "m5", "m6"],
  );
  // Referenced only by a tutor-style messages list, not by the packet.
  refused("assess", payloadFor(items[0]), [items[0]]);
  // Seven is one more than an assessment accepts.
  const seven = [...items, attachment(png(7))];
  refused(
    "assess",
    { packet: { tutor: payloadFor(...seven).messages } },
    seven,
  );
});

test("a fourth image is refused", () => {
  const items = [1, 2, 3, 4].map((n) => attachment(png(n)));
  refused("tutor", payloadFor(...items), items);
});

test("a non-array attachments value is refused", () => {
  const a = attachment();
  refused("tutor", payloadFor(a), a);
  refused("tutor", payloadFor(a), "x");
});

test("an attachment must be an object with exactly sha256, mediaType and data", () => {
  const a = attachment();
  refused("tutor", payloadFor(a), [null]);
  refused("tutor", payloadFor(a), ["x"]);
  refused("tutor", payloadFor(a), [{ ...a, extra: 1 }]);
  refused("tutor", payloadFor(a), [
    { sha256: a.sha256, mediaType: a.mediaType },
  ]);
});

test("only image/png is accepted as the media type", () => {
  const a = attachment();
  refused("tutor", payloadFor(a), [{ ...a, mediaType: "image/jpeg" }]);
});

test("the sha256 must be 64 lowercase hex digits", () => {
  const a = attachment();
  const upper = { ...a, sha256: a.sha256.toUpperCase() };
  refused("tutor", payloadFor(upper), [upper]);
  const short = { ...a, sha256: a.sha256.slice(1) };
  refused("tutor", payloadFor(short), [short]);
});

test("data must be strict base64", () => {
  const a = attachment();
  for (const data of [
    "not base64!",
    `${a.data}=`,
    a.data.slice(0, -1),
    `${a.data}\n`,
    "",
    7,
  ]) {
    const bad = { ...a, data };
    refused("tutor", payloadFor(a), [bad]);
  }
});

test("data must be a PNG", () => {
  const bytes = Buffer.from("GIF89a-not-a-png-at-all");
  const gif = attachment(bytes);
  refused("tutor", payloadFor(gif), [gif]);
  const short = attachment(Buffer.from(SIGNATURE.slice(0, 4)));
  refused("tutor", payloadFor(short), [short]);
});

test("data over 1,500,000 bytes is refused and exactly that size is allowed", () => {
  const big = attachment(png(0, 1_500_001 - SIGNATURE.length));
  refused("tutor", payloadFor(big), [big]);
  const limit = attachment(png(0, 1_500_000 - SIGNATURE.length));
  assert.equal(
    validateAttachments("tutor", payloadFor(limit), [limit]).images.length,
    1,
  );
});

test("the sha256 must match the decoded bytes", () => {
  const a = attachment(png(1));
  const other = attachment(png(2));
  const wrong = { ...a, sha256: other.sha256 };
  refused("tutor", payloadFor(wrong), [wrong]);
});

test("the same picture twice is refused", () => {
  const a = attachment();
  refused("tutor", payloadFor(a), [a, { ...a }]);
});

test("a picture no message references is refused", () => {
  const a = attachment(png(1));
  const b = attachment(png(2));
  refused("tutor", payloadFor(a), [a, b]);
  refused("tutor", { messages: [] }, [a]);
  refused("tutor", {}, [a]);
});

test("only a human message's drawingImage counts as a reference", () => {
  const a = attachment();
  refused("tutor", { messages: [message(a, "m1", "assistant")] }, [a]);
});

test("the referencing message id must be a safe string", () => {
  const a = attachment();
  for (const id of ["", "has space", "x".repeat(121), 5, undefined, "a/b"])
    refused("tutor", { messages: [{ ...message(a), id }] }, [a]);
  const ok = validateAttachments(
    "tutor",
    { messages: [message(a, "A.b_c:d-1")] },
    [a],
  );
  assert.equal(ok.images[0].messageId, "A.b_c:d-1");
  const longest = validateAttachments(
    "tutor",
    { messages: [message(a, "x".repeat(120))] },
    [a],
  );
  assert.equal(longest.images.length, 1);
});

test("userMessageLine without images is the text block alone", () => {
  const line = userMessageLine("hello");
  assert.ok(line.endsWith("\n"));
  assert.deepEqual(JSON.parse(line), {
    type: "user",
    message: { role: "user", content: [{ type: "text", text: "hello" }] },
  });
  assert.equal(line, userMessageLine("hello", []));
});

test("userMessageLine adds a label and an image block per picture", () => {
  const images = [
    { messageId: "m1", mediaType: "image/png", data: "QUJD" },
    { messageId: "m2:x", mediaType: "image/png", data: "REVG" },
  ];
  const line = userMessageLine("question", images);
  assert.equal(line.split("\n").length, 2);
  assert.deepEqual(JSON.parse(line), {
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "text", text: "question" },
        {
          type: "text",
          text: "Picture of the learner drawing in message m1: the board as they saw it, with their own marks on top.",
        },
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "QUJD" },
        },
        {
          type: "text",
          text: "Picture of the learner drawing in message m2:x: the board as they saw it, with their own marks on top.",
        },
        {
          type: "image",
          source: { type: "base64", media_type: "image/png", data: "REVG" },
        },
      ],
    },
  });
});

test("userMessageLine uses a picture's own label and media type when it has them", () => {
  const line = userMessageLine("q", [
    {
      label: "Candidate image 1: Rack (web search)",
      mediaType: "image/webp",
      data: "QUJD",
    },
    { messageId: "m1", mediaType: "image/png", data: "REVG" },
  ]);
  const content = JSON.parse(line).message.content;
  assert.equal(content[1].text, "Candidate image 1: Rack (web search)");
  assert.equal(content[2].source.media_type, "image/webp");
  // The drawing label stays exactly what tutor and assess have always sent.
  assert.equal(
    content[3].text,
    "Picture of the learner drawing in message m1: the board as they saw it, with their own marks on top.",
  );
  assert.equal(content[4].source.media_type, "image/png");
});

test("the general attachment check refuses pictures for a classroom picture request", () => {
  const { problem } = validateAttachments("classroom-picture", {}, [
    { sha256: "a".repeat(64), mediaType: "image/png", data: "QUJD" },
  ]);
  assert.match(problem, /only accepted with a tutor or assessment/);
});
