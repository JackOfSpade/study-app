import assert from "node:assert/strict";
import test from "node:test";
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import {
  CLASSROOM_DB,
  createClassroomStore,
  validDeckRecord,
  validDetourRecord,
  validPictureRow,
  validRatingRecord,
} from "../src/classroom-store";
import {
  RATING_LABELS,
  isRating,
  topicKey,
  type DeckRecord,
} from "../src/classroom-types";
import { fakeLessonIdb } from "./helpers/fake-lesson-idb";

const DECK = {
  v: 1,
  title: "Windows",
  summary: "One idea.",
  minutes: 5,
  slides: [{ id: "s1", title: "Idea", blocks: [], script: "Hello." }],
} as unknown as ClassroomDeck;

const record = (over: Record<string, unknown> = {}): DeckRecord =>
  ({
    key: "PY:windows",
    topic: {
      track: "PY",
      id: "windows",
      name: "Sliding windows",
      depth: 2,
      objectives: [{ id: "o1", description: "Explain a window" }],
    },
    rating: 1,
    requestId: "classroom-PY-windows-1",
    state: "ready",
    deck: structuredClone(DECK),
    createdAt: "2026-11-21T10:00:00.000Z",
    slide: 1,
    checks: { s1: "right", s2: "skipped" },
    ...over,
  }) as DeckRecord;

function setup(options: Parameters<typeof createClassroomStore>[0] = {}) {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    now: () => "2026-11-21T12:00:00.000Z",
    ...options,
  });
  return {
    store,
    ratings: () => fake.rows(CLASSROOM_DB, "ratings")!,
    decks: () => fake.rows(CLASSROOM_DB, "decks")!,
    created: () => fake.log.created,
  };
}

test("types: topicKey, ratings and their labels", () => {
  assert.equal(topicKey({ track: "PY", id: "windows" }), "PY:windows");
  assert.deepEqual(Object.values(RATING_LABELS), [
    "New to me",
    "Fuzzy",
    "Can explain it",
    "Interview-ready",
  ]);
  assert.deepEqual([0, 1, 2, 3].map(isRating), [true, true, true, true]);
  for (const bad of [-1, 4, 1.5, "1", null, undefined])
    assert.equal(isRating(bad), false);
});

test("ratings round trip and clear", async () => {
  const h = setup();
  assert.equal(await h.store.rating("PY:a"), undefined);
  assert.deepEqual(await h.store.ratings(), {});
  const set = await h.store.setRating("PY:a", 2);
  assert.deepEqual(set, {
    key: "PY:a",
    rating: 2,
    at: "2026-11-21T12:00:00.000Z",
  });
  await h.store.setRating("PE:b", 0);
  assert.deepEqual(await h.store.rating("PY:a"), set);
  assert.deepEqual(Object.keys(await h.store.ratings()).sort(), [
    "PE:b",
    "PY:a",
  ]);
  assert.equal((await h.store.ratings())["PE:b"].rating, 0);
  await h.store.setRating("PY:a", 3);
  assert.equal((await h.store.rating("PY:a"))?.rating, 3);
  await h.store.clearRating("PY:a");
  assert.equal(await h.store.rating("PY:a"), undefined);
  assert.deepEqual(Object.keys(await h.store.ratings()), ["PE:b"]);
  assert.deepEqual(h.created().sort(), [
    `${CLASSROOM_DB}/decks`,
    `${CLASSROOM_DB}/detours`,
    `${CLASSROOM_DB}/learner`,
    `${CLASSROOM_DB}/methods`,
    `${CLASSROOM_DB}/notes`,
    `${CLASSROOM_DB}/pictures`,
    `${CLASSROOM_DB}/ratings`,
    `${CLASSROOM_DB}/sheets`,
  ]);
});

test("invalid rating rows read as undefined and stay stored", async () => {
  const h = setup();
  await h.store.setRating("PY:ok", 1);
  const rows = h.ratings();
  rows.set("PY:bad", { key: "PY:bad", rating: 7, at: "now" });
  rows.set("PY:str", "not a record");
  assert.equal(await h.store.rating("PY:bad"), undefined);
  assert.equal(await h.store.rating("PY:str"), undefined);
  assert.deepEqual(Object.keys(await h.store.ratings()), ["PY:ok"]);
  assert.ok(rows.has("PY:bad") && rows.has("PY:str"));
});

test("a deck record round trips", async () => {
  const h = setup();
  const rec = record();
  assert.equal(await h.store.deck(rec.key), undefined);
  await h.store.putDeck(rec);
  assert.deepEqual(await h.store.deck(rec.key), rec);
  await h.store.putDeck(
    record({ slide: 3, finishedAt: "2026-11-21T11:00:00Z" }),
  );
  const again = await h.store.deck(rec.key);
  assert.equal(again?.slide, 3);
  assert.equal(again?.finishedAt, "2026-11-21T11:00:00Z");
});

test("a TypeScript deck record is accepted and round trips", async () => {
  const h = setup();
  const ts = record({
    key: "TS:T01",
    topic: {
      track: "TS",
      id: "T01",
      name: "Values, equality, and truthiness",
      depth: 1,
      objectives: [{ id: "TS:T01.1", description: "Compare values" }],
    },
  });
  assert.deepEqual(validDeckRecord(ts), ts);
  await h.store.putDeck(ts);
  assert.deepEqual(await h.store.deck("TS:T01"), ts);
  // Unknown tracks are still rejected.
  assert.equal(
    validDeckRecord(record({ topic: { ...ts.topic, track: "JS" } })),
    undefined,
  );
});

test("pending and failed records need no deck", async () => {
  const h = setup();
  const pending = record({
    state: "pending",
    deck: undefined,
    rating: undefined,
  });
  delete (pending as { deck?: unknown }).deck;
  delete (pending as { rating?: unknown }).rating;
  await h.store.putDeck(pending);
  assert.deepEqual(await h.store.deck(pending.key), pending);
  const failed = { ...pending, state: "failed" as const, error: "No." };
  await h.store.putDeck(failed);
  assert.deepEqual(await h.store.deck(pending.key), failed);
});

test("a validateDeck that rejects makes a ready record undefined", async () => {
  let seen: unknown;
  const h = setup({
    validateDeck: (deck) => {
      seen = deck;
      return undefined;
    },
  });
  await h.store.putDeck(record());
  assert.equal(await h.store.deck("PY:windows"), undefined);
  assert.deepEqual(seen, DECK);
  assert.ok(h.decks().has("PY:windows"));
});

test("validateDeck's result replaces the stored deck", async () => {
  const replaced = { ...DECK, title: "Normalised" };
  const h = setup({ validateDeck: () => replaced });
  await h.store.putDeck(record());
  assert.equal((await h.store.deck("PY:windows"))?.deck?.title, "Normalised");
});

test("a class keeps the voice it is spoken in, and one saved without a voice still loads", async () => {
  const h = setup();
  const voiced = record({ voiceId: "voice-7", voiceGender: "female" });
  await h.store.putDeck(voiced);
  const back = await h.store.deck(voiced.key);
  assert.equal(back?.voiceId, "voice-7");
  assert.equal(back?.voiceGender, "female");
  const plain = validDeckRecord(record());
  assert.ok(plain);
  assert.equal(Object.hasOwn(plain, "voiceId"), false);
  assert.equal(Object.hasOwn(plain, "voiceGender"), false);
  for (const voiceId of ["", 7, "x".repeat(65)])
    assert.equal(validDeckRecord(record({ voiceId })), undefined);
  for (const voiceGender of ["", 7, "x".repeat(21)])
    assert.equal(validDeckRecord(record({ voiceGender })), undefined);
});

test("the default deck check wants v 1 and a slides array", () => {
  assert.ok(validDeckRecord(record()));
  assert.equal(
    validDeckRecord(record({ deck: { v: 2, slides: [] } })),
    undefined,
  );
  assert.equal(validDeckRecord(record({ deck: { v: 1 } })), undefined);
  assert.equal(validDeckRecord(record({ deck: "deck" })), undefined);
  assert.equal(validDeckRecord(record({ deck: undefined })), undefined);
});

test("validDeckRecord checks every field", () => {
  const bad: Record<string, unknown>[] = [
    { key: "" },
    { key: 5 },
    { state: "done" },
    { requestId: 1 },
    { rating: 4 },
    { error: 5 },
    { createdAt: "" },
    { slide: -1 },
    { slide: 1.5 },
    { slide: "1" },
    { checks: { s1: "great" } },
    { checks: [] },
    { checks: null },
    { finishedAt: 3 },
    { topic: null },
    { topic: { ...record().topic, track: "XX" } },
    { topic: { ...record().topic, id: 4 } },
    { topic: { ...record().topic, depth: "2" } },
    { topic: { ...record().topic, objectives: [{ id: "o" }] } },
  ];
  for (const over of bad)
    assert.equal(
      validDeckRecord(record(over)),
      undefined,
      JSON.stringify(over),
    );
  assert.equal(validDeckRecord(null), undefined);
  assert.equal(validDeckRecord([]), undefined);
  assert.deepEqual(validDeckRecord(record({ extra: "dropped" })), record());
});

test("validDeckRecord survives a validateDeck that throws", () => {
  assert.equal(
    validDeckRecord(record(), () => {
      throw Error("bad");
    }),
    undefined,
  );
});

test("validRatingRecord checks its fields", () => {
  const ok = { key: "PY:a", rating: 0, at: "t" };
  assert.deepEqual(validRatingRecord({ ...ok, extra: 1 }), ok);
  assert.equal(validRatingRecord({ ...ok, rating: 9 }), undefined);
  assert.equal(validRatingRecord({ ...ok, key: "" }), undefined);
  assert.equal(validRatingRecord({ ...ok, at: 5 }), undefined);
  assert.equal(validRatingRecord(undefined), undefined);
});

test("removeDeck deletes only that deck", async () => {
  const h = setup();
  await h.store.putDeck(record());
  await h.store.putDeck(record({ key: "PY:other" }));
  await h.store.removeDeck("PY:windows");
  assert.equal(await h.store.deck("PY:windows"), undefined);
  assert.ok(await h.store.deck("PY:other"));
  assert.deepEqual([...h.decks().keys()], ["PY:other"]);
});

test("an invalid deck row reads as undefined and is left in place", async () => {
  const h = setup();
  await h.store.putDeck(record());
  h.decks().set("PY:junk", { key: "PY:junk", state: "ready" });
  assert.equal(await h.store.deck("PY:junk"), undefined);
  assert.ok(h.decks().has("PY:junk"));
});

test("a version-1 database upgrades to add notes and keeps decks and ratings", async () => {
  const fake = fakeLessonIdb();
  const deck = record();
  fake.seed(CLASSROOM_DB, {
    decks: { [deck.key]: deck },
    ratings: { "PY:windows": { key: "PY:windows", rating: 1, at: "then" } },
  });
  const store = createClassroomStore({ factory: () => fake.factory });
  assert.deepEqual(await store.notes(), {});
  assert.deepEqual(await store.deck("PY:windows"), deck);
  assert.deepEqual(await store.rating("PY:windows"), {
    key: "PY:windows",
    rating: 1,
    at: "then",
  });
  // The current version also adds the method history, cheat sheets and the
  // learner's background.
  assert.deepEqual(fake.log.created, [
    `${CLASSROOM_DB}/notes`,
    `${CLASSROOM_DB}/methods`,
    `${CLASSROOM_DB}/sheets`,
    `${CLASSROOM_DB}/learner`,
    `${CLASSROOM_DB}/detours`,
    `${CLASSROOM_DB}/pictures`,
  ]);
  assert.ok(fake.log.opened.includes(`${CLASSROOM_DB}@6`));
});

test("a version-2 database upgrades to add methods and sheets and keeps decks, ratings and notes", async () => {
  const fake = fakeLessonIdb();
  const deck = record();
  const rating = { key: "PY:windows", rating: 1, at: "then" };
  const note = {
    key: "PY:windows",
    topic: deck.topic,
    conversation: [],
    state: "pending",
  };
  fake.seed(CLASSROOM_DB, {
    decks: { [deck.key]: deck },
    ratings: { "PY:windows": rating },
    notes: { "PY:windows": note },
  });
  const store = createClassroomStore({ factory: () => fake.factory });
  assert.deepEqual(await store.deck("PY:windows"), deck);
  assert.deepEqual(await store.rating("PY:windows"), rating);
  assert.deepEqual(await store.note("PY:windows"), note);
  assert.deepEqual(fake.log.created, [
    `${CLASSROOM_DB}/methods`,
    `${CLASSROOM_DB}/sheets`,
    `${CLASSROOM_DB}/learner`,
    `${CLASSROOM_DB}/detours`,
    `${CLASSROOM_DB}/pictures`,
  ]);
  assert.deepEqual(await store.methodsTried("PY:windows"), []);
  assert.deepEqual(await store.addMethodsTried("PY:windows", ["parsons"]), [
    "parsons",
  ]);
  assert.deepEqual(
    await store.addMethodsTried("PY:windows", ["write-it", "parsons"]),
    ["parsons", "write-it"],
  );
  assert.deepEqual(await store.methodsTried("PY:windows"), [
    "parsons",
    "write-it",
  ]);
  assert.equal(await store.sheet("PY:windows"), undefined);
});

test("a deck record keeps its methods, and an old one without methods still loads", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({ factory: () => fake.factory });
  const withMethods = record({ methods: ["worked-example", "parsons"] });
  await store.putDeck(withMethods);
  assert.deepEqual((await store.deck(withMethods.key))?.methods, [
    "worked-example",
    "parsons",
  ]);
  const old = record({ key: "PY:old" });
  assert.equal("methods" in old, false);
  await store.putDeck(old);
  const loaded = await store.deck("PY:old");
  assert.ok(loaded);
  assert.equal(loaded.methods, undefined);
  assert.equal(validDeckRecord({ ...old, methods: "x" }), undefined);
});

test("notes round trip, and malformed note rows are skipped but kept", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({ factory: () => fake.factory });
  const note = {
    key: "PY:windows",
    topic: record().topic,
    conversation: [
      { role: "learner" as const, text: "I know windows", at: "now" },
    ],
    profile: {
      summary: "Knows windows.",
      level: 2 as const,
      knows: ["windows"],
      gaps: [],
      misconceptions: [],
      focus: "Edge cases",
    },
    profileAt: "later",
    state: "ready" as const,
  };
  await store.putNote(note);
  fake
    .rows(CLASSROOM_DB, "notes")!
    .set("PY:bad", { key: "PY:bad", state: "x" });
  assert.deepEqual(await store.notes(), { "PY:windows": note });
  assert.deepEqual(await store.note("PY:windows"), note);
  assert.equal(await store.note("PY:bad"), undefined);
  assert.ok(fake.rows(CLASSROOM_DB, "notes")!.has("PY:bad"));
});

test("methods tried keep recency order: re-used methods move to the end, without duplicates", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({ factory: () => fake.factory });
  const key = "PY:recency";
  await store.addMethodsTried(key, ["worked-example", "parsons"]);
  await store.addMethodsTried(key, ["write-it"]);
  assert.deepEqual(await store.methodsTried(key), [
    "worked-example",
    "parsons",
    "write-it",
  ]);
  // worked-example is used again: it is now the most recent.
  assert.deepEqual(await store.addMethodsTried(key, ["worked-example"]), [
    "parsons",
    "write-it",
    "worked-example",
  ]);
  assert.deepEqual(
    await store.addMethodsTried(key, ["write-it", "write-it", "trace-table"]),
    ["parsons", "worked-example", "write-it", "trace-table"],
  );
  const stored = await store.methodsTried(key);
  assert.equal(new Set(stored).size, stored.length);
  assert.deepEqual(stored, [
    "parsons",
    "worked-example",
    "write-it",
    "trace-table",
  ]);
});

test("detours are appended, read back oldest first, and an invalid row reads as missing", async () => {
  let clock = 0;
  const { store } = setup({ now: () => `2026-12-04T10:00:0${clock++}Z` });
  assert.deepEqual(await store.detours(), []);
  await store.addDetours("PY:T05", [
    { topic: "PY:T02", skill: "indexing a list" },
  ]);
  await store.addDetours("PY:T06", [
    { topic: "PY:T02", skill: "slicing a list" },
    { topic: "PY:T03", skill: "counting with a dict" },
  ]);
  const rows = await store.detours();
  assert.deepEqual(
    rows.map((r) => [r.from, r.to, r.skill]),
    [
      ["PY:T05", "PY:T02", "indexing a list"],
      ["PY:T06", "PY:T02", "slicing a list"],
      ["PY:T06", "PY:T03", "counting with a dict"],
    ],
  );
  assert.equal(validDetourRecord({ ...rows[0], to: "nope" }), undefined);
  assert.equal(validDetourRecord({ ...rows[0], skill: "" }), undefined);
});

const PIC_A = `pic-${"a".repeat(32)}`;
const PIC_B = `pic-${"b".repeat(32)}`;
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const blobOf = (type = "image/png") => new Blob([PNG], { type });

test("pictures are saved, read back by id and deleted with their class", async () => {
  const h = setup();
  await h.store.savePicture(PIC_A, "PY:a", "image/png", blobOf());
  await h.store.savePicture(PIC_B, "PY:b", "image/png", blobOf());
  const got = await h.store.loadPictures([PIC_A, PIC_B, "pic-nope"]);
  assert.deepEqual([...got.keys()].sort(), [PIC_A, PIC_B]);
  assert.equal(got.get(PIC_A)?.size, PNG.length);
  assert.equal(got.get(PIC_A)?.type, "image/png");
  await h.store.deletePicturesFor("PY:a");
  assert.deepEqual(
    [...(await h.store.loadPictures([PIC_A, PIC_B])).keys()],
    [PIC_B],
  );
});

test("deletePicturesFor keeps the ids it is told to keep", async () => {
  const h = setup();
  await h.store.savePicture(PIC_A, "PY:a", "image/png", blobOf());
  await h.store.savePicture(PIC_B, "PY:a", "image/png", blobOf());
  await h.store.deletePicturesFor("PY:a", [PIC_B]);
  assert.deepEqual(
    [...(await h.store.loadPictures([PIC_A, PIC_B])).keys()],
    [PIC_B],
  );
});

test("removing a class removes its pictures", async () => {
  const h = setup();
  await h.store.putDeck(record());
  await h.store.savePicture(PIC_A, "PY:windows", "image/png", blobOf());
  await h.store.removeDeck("PY:windows");
  assert.equal((await h.store.loadPictures([PIC_A])).size, 0);
});

test("an unsound picture row reads as missing and a bad save is refused", async () => {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({ factory: () => fake.factory });
  await store.savePicture(PIC_A, "PY:a", "image/png", blobOf());
  assert.equal(
    validPictureRow({ key: PIC_A, deckKey: "PY:a", mediaType: "image/png" }),
    undefined,
  );
  assert.equal(
    validPictureRow({
      key: "pic-1",
      deckKey: "PY:a",
      mediaType: "image/png",
      blob: blobOf(),
      bytes: PNG.length,
      createdAt: "now",
    }),
    undefined,
  );
  await assert.rejects(
    store.savePicture(
      PIC_B,
      "PY:a",
      "image/png",
      new Blob([], { type: "image/png" }),
    ),
  );
  await assert.rejects(
    store.savePicture(PIC_B, "PY:a", "image/png", blobOf("image/gif")),
  );
  assert.equal((await store.loadPictures([PIC_B])).size, 0);
});

test("an older database upgrades to add pictures and keeps its classes", async () => {
  const fake = fakeLessonIdb();
  const deck = record();
  fake.seed(CLASSROOM_DB, { decks: { [deck.key]: deck } });
  const store = createClassroomStore({
    factory: () => fake.factory,
    validateDeck: (d) => d as ClassroomDeck,
  });
  assert.equal((await store.deck(deck.key))?.key, deck.key);
  await store.savePicture(PIC_A, deck.key, "image/png", blobOf());
  assert.equal((await store.loadPictures([PIC_A])).size, 1);
  assert.ok(fake.log.created.includes(`${CLASSROOM_DB}/pictures`));
});
