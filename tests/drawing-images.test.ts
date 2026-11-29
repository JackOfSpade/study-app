import assert from "node:assert/strict";
import test from "node:test";
import {
  drawingAttachments,
  getDrawingImage,
  pictureRefs,
  picturesInUse,
  prunePictures,
  renderDrawingPng,
} from "../src/drawing-images";

const ref = (n: number) => ({
  sha256: String(n).repeat(64).slice(0, 64),
  mediaType: "image/png" as const,
  width: 1200,
  height: 750,
});
const human = (n?: number) => ({
  kind: "human" as const,
  ...(n === undefined ? {} : { drawingImage: ref(n) }),
});

test("pictureRefs returns the latest three pictures, newest last", () => {
  const messages = [human(1), human(2), human(3), human(4), human(5)];
  assert.deepEqual(pictureRefs(messages), [ref(3), ref(4), ref(5)]);
  assert.deepEqual(pictureRefs(messages, 1), [ref(5)]);
  assert.deepEqual(pictureRefs(messages, 10), [
    ref(1),
    ref(2),
    ref(3),
    ref(4),
    ref(5),
  ]);
});

test("pictureRefs skips messages without a picture and non-human ones", () => {
  const messages = [
    human(1),
    human(),
    { kind: "tutor" as const, drawingImage: ref(2) },
    { kind: "system" as const, drawingImage: ref(3) },
    human(4),
    human(),
  ];
  assert.deepEqual(pictureRefs(messages), [ref(1), ref(4)]);
  assert.deepEqual(pictureRefs([]), []);
  assert.deepEqual(pictureRefs(undefined), []);
});

test("pictureRefs lists a repeated picture once, at its latest message", () => {
  assert.deepEqual(pictureRefs([human(1), human(2), human(1), human(3)]), [
    ref(2),
    ref(1),
    ref(3),
  ]);
  assert.deepEqual(pictureRefs([human(1), human(1), human(1)]), [ref(1)]);
});

test("without a DOM nothing renders and nothing throws", async () => {
  assert.equal(typeof document, "undefined");
  assert.equal(await renderDrawingPng([]), undefined);
  assert.equal(await getDrawingImage("0".repeat(64)), undefined);
});

const pic = (sha: string) => ({
  sha256: sha.repeat(64).slice(0, 64),
  mediaType: "image/png" as const,
  width: 1200,
  height: 750,
});
const drawn = (sha: string, kind: "human" | "tutor" = "human") =>
  ({ kind, drawingImage: pic(sha) }) as never;
const question = (
  id: string,
  state: "in-progress" | "consumed",
  shas: string[],
  tutorRequests: { state: string }[] = [],
) => ({ id, state, tutor: shas.map((s) => drawn(s)), tutorRequests }) as never;

test("picturesInUse keeps an open question's pictures and drops a finished, assessed one's", () => {
  const keep = picturesInUse({
    encounters: {
      open: question("open", "in-progress", ["a", "b"]),
      done: question("done", "consumed", ["c"]),
    },
    study: {
      archives: [],
      assessments: [{ encounter: "done", status: "applied" }] as never,
    },
  });
  assert.deepEqual([...keep].sort(), [pic("a").sha256, pic("b").sha256]);
});

test("picturesInUse keeps a finished question's pictures until its assessment is applied", () => {
  const record = (status: string) => ({
    encounters: {},
    study: {
      archives: [question("old", "consumed", ["d"])],
      assessments: [{ encounter: "old", status }] as never,
    },
  });
  assert.deepEqual([...picturesInUse(record("pending"))], [pic("d").sha256]);
  assert.deepEqual(
    [...picturesInUse(record("review-required"))],
    [pic("d").sha256],
  );
  assert.deepEqual([...picturesInUse(record("applied"))], []);
});

test("picturesInUse keeps a finished question's pictures while a tutor request may be resent", () => {
  const keep = (state: string) => [
    ...picturesInUse({
      encounters: { q: question("q", "consumed", ["e"], [{ state }]) },
      study: { archives: [], assessments: [] },
    }),
  ];
  assert.deepEqual(keep("interrupted"), [pic("e").sha256]);
  assert.deepEqual(keep("pending"), [pic("e").sha256]);
  assert.deepEqual(keep("applied"), []);
});

test("picturesInUse ignores pictures on tutor messages", () => {
  const e = {
    id: "q",
    state: "in-progress",
    tutor: [drawn("f", "tutor")],
  } as never;
  assert.deepEqual(
    [
      ...picturesInUse({
        encounters: { q: e },
        study: { archives: [], assessments: [] },
      }),
    ],
    [],
  );
});

test("prunePictures deletes nothing and reports 0 without IndexedDB", async () => {
  assert.equal(await prunePictures(new Set()), 0);
});

test("drawingAttachments is empty without IndexedDB", async () => {
  assert.deepEqual(await drawingAttachments([drawn("a")] as never), []);
});
