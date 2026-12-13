import assert from "node:assert/strict";
import test from "node:test";
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import {
  CLASSROOM_DB,
  CLASSROOM_DB_VERSION,
  createClassroomStore,
  validLiveLogEntry,
  validLiveRecord,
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
import {
  LIVE_LIMITS,
  livePictureIds,
  type LiveClassRecord,
  type LiveLogEntry,
  type LiveMadeSlide,
  type LivePlan,
} from "../src/live-types";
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
    `${CLASSROOM_DB}/sessions`,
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
    `${CLASSROOM_DB}/sessions`,
  ]);
  assert.ok(fake.log.opened.includes(`${CLASSROOM_DB}@7`));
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
    `${CLASSROOM_DB}/sessions`,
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

// ---- Live classes (database version 7) ----

const PIC_C = `pic-${"c".repeat(32)}`;

const PLAN = {
  v: 1,
  title: "Sliding windows",
  summary: "One idea.",
  minutes: 8,
  methods: ["worked-example"],
  points: [
    {
      id: "p1",
      goal: "Say what a window is",
      facts: ["A window is a contiguous run."],
      exhibits: ["x1", "x2"],
      check: "c1",
    },
  ],
  exhibits: [
    { id: "x1", block: { kind: "code", language: "python", code: "x = 1" } },
    {
      id: "x2",
      block: {
        kind: "photo",
        alt: "A window",
        picture: { id: PIC_C, mediaType: "image/png" },
      },
    },
  ],
  checks: [{ id: "c1", kind: "short", prompt: "What is a window?" }],
} as unknown as LivePlan;

const live = (over: Record<string, unknown> = {}): LiveClassRecord =>
  ({
    v: 1,
    key: "PY:windows",
    topic: record().topic,
    title: "Sliding windows",
    state: "ready",
    requestId: "class-plan-PY-windows-1",
    plan: structuredClone(PLAN),
    createdAt: "2026-12-09T10:00:00.000Z",
    covered: [],
    checks: {},
    shown: [],
    log: [],
    ...over,
  }) as LiveClassRecord;

const said = (t: number, text: string, over: Partial<LiveLogEntry> = {}) =>
  ({ t, role: "tutor", text, ...over }) as LiveLogEntry;

function liveSetup(options: Parameters<typeof createClassroomStore>[0] = {}) {
  const fake = fakeLessonIdb();
  const store = createClassroomStore({
    factory: () => fake.factory,
    ...options,
  });
  return {
    fake,
    store,
    sessions: () => fake.rows(CLASSROOM_DB, "sessions")!,
    pictures: () => fake.rows(CLASSROOM_DB, "pictures")!,
  };
}

test("a live class round trips with every field, and unknown fields are left out", async () => {
  const h = liveSetup();
  assert.equal(await h.store.loadLiveClass("PY:windows"), undefined);
  const full = live({
    state: "finished",
    startedAt: "2026-12-09T10:01:00.000Z",
    finishedAt: "2026-12-09T10:12:00.000Z",
    voiceId: "voice-1",
    voiceName: "Ada",
    hand: { direction: "cw", tilt: 0.1, nested: { tempo: 1 } },
    covered: ["p1"],
    checks: { c1: { verdict: "partly", answer: "a run", at: 61_000 } },
    shown: ["x1", "x2", "x1"],
    log: [
      said(0, "Look at this.", {
        tags: [{ name: "show", attrs: { id: "x1" }, at: 0 }],
      }),
      said(4000, "A window is a run of items.", { cut: 11 }),
      { t: 9000, role: "learner", text: "Why?", typed: true },
      { t: 9500, role: "note", text: "paused" },
      said(12_000, "", {
        tags: [{ name: "board", attrs: {}, at: 0, body: "rect a 0 0 10 10" }],
      }),
    ],
  });
  await h.store.saveLiveClass(full);
  assert.deepEqual(await h.store.loadLiveClass("PY:windows"), full);
  // What was written is a clean copy: an extra field never reaches the row.
  await h.store.saveLiveClass({ ...full, extra: 1 } as LiveClassRecord);
  assert.equal("extra" in (h.sessions().get("PY:windows") as object), false);
  assert.deepEqual(livePictureIds(full.plan), [PIC_C]);
  assert.deepEqual(livePictureIds(undefined), []);
});

test("a class being prepared or one that failed needs no plan; a ready or finished one does", () => {
  assert.ok(validLiveRecord(live({ state: "preparing", plan: undefined })));
  assert.ok(
    validLiveRecord(live({ state: "failed", plan: undefined, error: "No." })),
  );
  assert.equal(validLiveRecord(live({ plan: undefined })), undefined);
  assert.equal(
    validLiveRecord(live({ state: "finished", plan: undefined })),
    undefined,
  );
});

test("validLiveRecord keeps a re-teach mark only when it is exactly true, and never drops the row for it", () => {
  assert.equal(validLiveRecord(live({ reteach: true }))?.reteach, true);
  assert.deepEqual(validLiveRecord(live({ reteach: true })), {
    ...live(),
    reteach: true,
  });
  for (const odd of [false, "yes", 1, null, {}]) {
    const kept = validLiveRecord({ ...live(), reteach: odd });
    assert.ok(kept, String(odd));
    assert.equal("reteach" in kept, false, String(odd));
  }
  // It rides inside a preparation's replaced class too.
  const preparing = validLiveRecord(
    live({
      state: "preparing",
      plan: undefined,
      reteach: true,
      replaces: live({ state: "finished", reteach: true }),
    }),
  );
  assert.equal(preparing?.reteach, true);
  assert.equal(preparing?.replaces?.reteach, true);
});

test("a live class keeps the time spent; a row without it, or with a bad one, still reads", async () => {
  assert.equal(validLiveRecord(live({ elapsedMs: 90_000 }))?.elapsedMs, 90_000);
  for (const odd of [undefined, -1, Infinity, "90", null]) {
    const kept = validLiveRecord({ ...live(), elapsedMs: odd });
    assert.ok(kept, String(odd));
    assert.equal("elapsedMs" in kept, false, String(odd));
  }
  const h = liveSetup();
  await h.store.saveLiveClass(live());
  await h.store.appendLiveLog("PY:windows", [], { elapsedMs: 5000 });
  assert.equal((await h.store.loadLiveClass("PY:windows"))?.elapsedMs, 5000);
});

test("validLiveRecord checks every field and never throws", () => {
  assert.deepEqual(validLiveRecord(live()), live());
  const bad: Record<string, unknown>[] = [
    { v: 2 },
    { key: "" },
    { topic: { ...record().topic, track: "XX" } },
    { title: 5 },
    { state: "pending" },
    { requestId: 7 },
    { error: 5 },
    { plan: { v: 2 } },
    { plan: { ...PLAN, exhibits: [{ id: "x1" }] } },
    { plan: { ...PLAN, points: "none" } },
    { createdAt: "" },
    { startedAt: 5 },
    { finishedAt: 5 },
    { voiceId: "" },
    { voiceName: 3 },
    { hand: [1] },
    { hand: { big: "x".repeat(LIVE_LIMITS.hand) } },
    { covered: "p1" },
    { covered: [1] },
    { shown: [""] },
    { checks: [] },
    { checks: { c1: "right" } },
    { checks: { c1: { verdict: "not-yet", at: 1 } } },
    { checks: { c1: { verdict: "right" } } },
    { checks: { c1: { verdict: "right", at: -1 } } },
    { checks: { c1: { verdict: "right", at: 1, answer: 5 } } },
    { log: {} },
    { log: [{ t: 0, role: "teacher", text: "x" }] },
    { log: [{ t: -1, role: "tutor", text: "x" }] },
    { log: [{ t: 0, role: "tutor", text: 5 }] },
    { log: [{ t: 0, role: "tutor", text: "abc", cut: 4 }] },
    { log: [{ t: 0, role: "tutor", text: "abc", typed: "yes" }] },
    { log: [{ t: 0, role: "tutor", text: "abc", tags: {} }] },
    {
      log: [
        {
          t: 0,
          role: "tutor",
          text: "abc",
          tags: [{ name: "script", attrs: {}, at: 0 }],
        },
      ],
    },
    {
      log: [
        {
          t: 0,
          role: "tutor",
          text: "abc",
          tags: [{ name: "show", attrs: { id: 1 }, at: 0 }],
        },
      ],
    },
    {
      log: [
        {
          t: 0,
          role: "tutor",
          text: "abc",
          tags: [{ name: "show", attrs: {}, at: 4 }],
        },
      ],
    },
    {
      log: [
        {
          t: 0,
          role: "tutor",
          text: "abc",
          tags: [{ name: "show", attrs: {}, at: 0, body: "only on board" }],
        },
      ],
    },
  ];
  for (const over of bad)
    assert.equal(validLiveRecord(live(over)), undefined, JSON.stringify(over));
  for (const junk of [undefined, null, 5, "x", [], {}])
    assert.equal(validLiveRecord(junk), undefined);
  // A covered point is listed once; what was on screen keeps its repeats.
  const twice = validLiveRecord(
    live({ covered: ["p1", "p1"], shown: ["x1", "x1"] }),
  );
  assert.deepEqual(twice?.covered, ["p1"]);
  assert.deepEqual(twice?.shown, ["x1", "x1"]);
  assert.equal(
    validLiveRecord(live(), () => {
      throw Error("boom");
    }),
    undefined,
  );
  assert.equal(
    validLiveRecord(live(), () => undefined),
    undefined,
  );
  const swapped = { ...PLAN, title: "Normalised" };
  assert.equal(
    validLiveRecord(live(), () => swapped)?.plan?.title,
    "Normalised",
  );
  assert.equal(
    validLiveLogEntry({ t: 1, role: "note", text: "" })?.role,
    "note",
  );
});

test("a stored log past its limits is cut back from the start, not lost", () => {
  const many = Array.from({ length: LIVE_LIMITS.logEntries + 5 }, (_, i) =>
    said(i, `s${i}`),
  );
  const cut = validLiveRecord(live({ log: many }));
  assert.equal(cut?.log.length, LIVE_LIMITS.logEntries);
  assert.equal(cut?.log[0].text, "s0");
  assert.equal(cut?.log.at(-1)?.text, `s${LIVE_LIMITS.logEntries - 1}`);
  const heavy = Array.from({ length: 600 }, (_, i) =>
    said(i, "x".repeat(LIVE_LIMITS.logText)),
  );
  const kept = validLiveRecord(live({ log: heavy }))!.log;
  assert.ok(kept.length > 300 && kept.length < 600);
  assert.ok(JSON.stringify(kept).length <= LIVE_LIMITS.logBytes);
});

test("an unsound live class reads as missing, is left in place and is not listed", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(live());
  await h.store.saveLiveClass(
    live({
      key: "PY:done",
      title: "Done",
      state: "finished",
      finishedAt: "2026-12-09T11:00:00.000Z",
    }),
  );
  h.sessions().set("PY:junk", { v: 1, key: "PY:junk", state: "ready" });
  h.sessions().set("PY:str", "not a record");
  assert.equal(await h.store.loadLiveClass("PY:junk"), undefined);
  assert.deepEqual(await h.store.listLiveClasses(), [
    {
      key: "PY:done",
      title: "Done",
      state: "finished",
      finishedAt: "2026-12-09T11:00:00.000Z",
    },
    { key: "PY:windows", title: "Sliding windows", state: "ready" },
  ]);
  assert.ok(h.sessions().has("PY:junk") && h.sessions().has("PY:str"));
  await assert.rejects(
    h.store.saveLiveClass(live({ state: "nope" })),
    /not valid/,
  );
  await assert.rejects(h.store.saveLiveClass(live({ plan: undefined })));
});

test("the store's plan check decides what a stored class reads as", async () => {
  const fake = fakeLessonIdb();
  const strict = createClassroomStore({
    factory: () => fake.factory,
    validatePlan: (plan) =>
      (plan as LivePlan).title === "Sliding windows"
        ? ({ ...(plan as LivePlan), summary: "normalised" } as LivePlan)
        : undefined,
  });
  await strict.saveLiveClass(live());
  await strict.saveLiveClass(
    live({ key: "PY:other", plan: { ...PLAN, title: "Other" } }),
  );
  assert.equal(
    (await strict.loadLiveClass("PY:windows"))?.plan?.summary,
    "normalised",
  );
  assert.equal(await strict.loadLiveClass("PY:other"), undefined);
  assert.deepEqual(
    (await strict.listLiveClasses()).map((c) => c.key),
    ["PY:windows"],
  );
});

test("a checkpoint appends to the log and patches the bookkeeping in one write of the class row only", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(live());
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");
  const before = h.fake.log.puts.length;
  const first = await h.store.appendLiveLog(
    "PY:windows",
    [said(0, "Hello."), said(1500, "Look here.")],
    { startedAt: "2026-12-09T10:01:00.000Z", shown: ["x1"] },
  );
  assert.deepEqual(first, { found: true, appended: 2, full: false });
  const second = await h.store.appendLiveLog(
    "PY:windows",
    [{ t: 4000, role: "learner", text: "ok" }],
    {
      state: "finished",
      finishedAt: "2026-12-09T10:10:00.000Z",
      covered: ["p1"],
      checks: { c1: { verdict: "right", answer: "a run", at: 3900 } },
      hand: { tilt: 1 },
    },
  );
  assert.deepEqual(second, { found: true, appended: 1, full: false });
  // Two checkpoints, two writes, both of the class row: no photo is rewritten.
  assert.deepEqual(h.fake.log.puts.slice(before), [
    `${CLASSROOM_DB}/sessions/PY:windows`,
    `${CLASSROOM_DB}/sessions/PY:windows`,
  ]);
  const got = await h.store.loadLiveClass("PY:windows");
  assert.deepEqual(
    got?.log.map((e) => e.text),
    ["Hello.", "Look here.", "ok"],
  );
  assert.equal(got?.state, "finished");
  assert.equal(got?.startedAt, "2026-12-09T10:01:00.000Z");
  assert.deepEqual(got?.shown, ["x1"]);
  assert.deepEqual(got?.covered, ["p1"]);
  assert.deepEqual(got?.checks.c1, {
    verdict: "right",
    answer: "a run",
    at: 3900,
  });
  assert.deepEqual(got?.hand, { tilt: 1 });
  assert.deepEqual(got?.plan, PLAN);
  // A patch alone is a checkpoint too.
  assert.deepEqual(
    await h.store.appendLiveLog("PY:windows", [], { shown: [] }),
    {
      found: true,
      appended: 0,
      full: false,
    },
  );
  assert.deepEqual((await h.store.loadLiveClass("PY:windows"))?.shown, []);
});

test("checkpoints made at once all land, in order", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(live());
  await Promise.all(
    [0, 1, 2, 3].map((i) =>
      h.store.appendLiveLog("PY:windows", [said(i * 1000, `s${i}`)]),
    ),
  );
  assert.deepEqual(
    (await h.store.loadLiveClass("PY:windows"))?.log.map((e) => e.text),
    ["s0", "s1", "s2", "s3"],
  );
});

test("a checkpoint for a missing or unsound class writes nothing, and a malformed one is refused whole", async () => {
  const h = liveSetup();
  assert.deepEqual(await h.store.appendLiveLog("PY:none", [said(0, "x")]), {
    found: false,
    appended: 0,
    full: false,
  });
  h.sessions().set("PY:junk", { v: 1, key: "PY:junk" });
  assert.equal(
    (await h.store.appendLiveLog("PY:junk", [said(0, "x")])).found,
    false,
  );
  assert.deepEqual(h.sessions().get("PY:junk"), { v: 1, key: "PY:junk" });
  await h.store.saveLiveClass(live({ log: [said(0, "kept")] }));
  await assert.rejects(
    h.store.appendLiveLog("PY:windows", [
      said(1, "fine"),
      { t: 2, role: "teacher", text: "bad" } as unknown as LiveLogEntry,
    ]),
    /log entry is not valid/,
  );
  await assert.rejects(
    h.store.appendLiveLog("PY:windows", [said(1, "fine")], {
      state: "over",
    } as never),
    /checkpoint is not valid/,
  );
  await assert.rejects(
    h.store.appendLiveLog("PY:windows", [], { plan: PLAN } as never),
    /cannot change "plan"/,
  );
  assert.deepEqual(
    (await h.store.loadLiveClass("PY:windows"))?.log.map((e) => e.text),
    ["kept"],
  );
});

test("a full log keeps its beginning, says so, and still takes the patch", async () => {
  const h = liveSetup();
  const log = Array.from({ length: LIVE_LIMITS.logEntries - 1 }, (_, i) =>
    said(i, "s"),
  );
  await h.store.saveLiveClass(live({ log }));
  const done = await h.store.appendLiveLog(
    "PY:windows",
    [said(5000, "last"), said(5001, "over"), said(5002, "over again")],
    { state: "finished", finishedAt: "2026-12-09T10:30:00.000Z" },
  );
  assert.deepEqual(done, { found: true, appended: 1, full: true });
  assert.deepEqual(
    await h.store.appendLiveLog("PY:windows", [said(6000, "late")]),
    { found: true, appended: 0, full: true },
  );
  const got = await h.store.loadLiveClass("PY:windows");
  assert.equal(got?.log.length, LIVE_LIMITS.logEntries);
  assert.equal(got?.log.at(-1)?.text, "last");
  assert.equal(got?.state, "finished");
});

test("a topic's deck and its live class each keep their own photos", async () => {
  const h = liveSetup({ validateDeck: (d) => d as ClassroomDeck });
  const deckWithPhoto = record({
    deck: {
      ...DECK,
      slides: [
        {
          id: "s1",
          title: "Idea",
          blocks: [{ kind: "photo", alt: "a", picture: { id: PIC_A } }],
          script: "Hello.",
        },
      ],
    },
  });
  await h.store.putDeck(deckWithPhoto);
  await h.store.savePicture(PIC_A, "PY:windows", "image/png", blobOf());
  await h.store.saveLiveClass(live());
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");
  const stored = async () =>
    [...(await h.store.loadPictures([PIC_A, PIC_B, PIC_C])).keys()].sort();

  // The scripted class's cleanup, exactly as src/classroom.ts calls it when a
  // new deck replaces the old one (keeping nothing): the live photo stays.
  await h.store.deletePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), [PIC_C]);
  await h.store.savePicture(PIC_A, "PY:windows", "image/png", blobOf());

  // The live class's cleanup with nothing kept: the deck's photo stays.
  await h.store.deleteLivePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), [PIC_A]);
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");

  // A replaced live class lets go of its own old photos and keeps the new.
  await h.store.savePicture(PIC_B, "PY:windows", "image/png", blobOf(), "live");
  await h.store.deleteLivePicturesFor("PY:windows", [PIC_C]);
  assert.deepEqual(await stored(), [PIC_A, PIC_C]);

  // Removing the deck leaves the live class and its photo.
  await h.store.removeDeck("PY:windows");
  assert.deepEqual(await stored(), [PIC_C]);
  assert.ok(await h.store.loadLiveClass("PY:windows"));

  // Removing the live class leaves a deck and its photo.
  await h.store.putDeck(deckWithPhoto);
  await h.store.savePicture(PIC_A, "PY:windows", "image/png", blobOf());
  await h.store.deleteLiveClass("PY:windows");
  assert.equal(await h.store.loadLiveClass("PY:windows"), undefined);
  assert.deepEqual(await stored(), [PIC_A]);
  assert.ok(await h.store.deck("PY:windows"));
});

test("a photo the other class still shows is kept whoever saved it", async () => {
  const h = liveSetup();
  // The live plan shows PIC_C, but the row was saved the scripted way.
  await h.store.saveLiveClass(live());
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf());
  await h.store.deletePicturesFor("PY:windows");
  assert.equal((await h.store.loadPictures([PIC_C])).size, 1);
  // Even a class row that no longer reads as sound protects its photos.
  h.sessions().set("PY:windows", {
    key: "PY:windows",
    plan: { exhibits: [{ block: { picture: { id: PIC_C } } }] },
  });
  await h.store.deletePicturesFor("PY:windows");
  assert.equal((await h.store.loadPictures([PIC_C])).size, 1);
  // Once no class shows it, it goes.
  await h.store.deleteLiveClass("PY:windows");
  await h.store.deletePicturesFor("PY:windows");
  assert.equal((await h.store.loadPictures([PIC_C])).size, 0);
  // Another topic's photos are never touched.
  await h.store.savePicture(PIC_A, "PY:other", "image/png", blobOf(), "live");
  await h.store.deleteLiveClass("PY:windows");
  await h.store.deleteLivePicturesFor("PY:windows");
  assert.equal((await h.store.loadPictures([PIC_A])).size, 1);
});

test("a photo row's owner is live or absent", async () => {
  const h = liveSetup();
  await h.store.savePicture(PIC_A, "PY:a", "image/png", blobOf(), "live");
  await h.store.savePicture(PIC_B, "PY:a", "image/png", blobOf());
  assert.equal(validPictureRow(h.pictures().get(PIC_A))?.owner, "live");
  assert.equal("owner" in (h.pictures().get(PIC_B) as object), false);
  assert.equal(
    validPictureRow({ ...(h.pictures().get(PIC_A) as object), owner: "deck" }),
    undefined,
  );
});

/** A database exactly as the version-6 build left it. */
async function seedVersion6(
  fake: ReturnType<typeof fakeLessonIdb>,
  rows: Record<string, Record<string, unknown>>,
) {
  await new Promise<void>((resolve, reject) => {
    const req = fake.factory.open(CLASSROOM_DB, 6);
    req.onupgradeneeded = () => {
      for (const name of [
        "decks",
        "ratings",
        "notes",
        "methods",
        "sheets",
        "learner",
        "detours",
        "pictures",
      ])
        req.result.createObjectStore(name, { keyPath: "key" });
    };
    req.onsuccess = () => {
      req.result.close();
      resolve();
    };
    req.onerror = () => reject(Error("seed failed"));
  });
  for (const [name, entries] of Object.entries(rows))
    for (const [key, value] of Object.entries(entries))
      fake.rows(CLASSROOM_DB, name)!.set(key, value);
}

test("a version-6 database upgrades to add live classes and keeps every store and row", async () => {
  const fake = fakeLessonIdb();
  const deck = record();
  const topic = deck.topic;
  const seeded = {
    decks: { [deck.key]: deck },
    ratings: { "PY:windows": { key: "PY:windows", rating: 1, at: "then" } },
    notes: {
      "PY:windows": {
        key: "PY:windows",
        topic,
        conversation: [{ role: "learner", text: "I know loops.", at: "then" }],
        state: "ready",
      },
    },
    methods: {
      "PY:windows": { key: "PY:windows", methods: ["analogy"], at: "then" },
    },
    sheets: {
      "PY:windows": {
        key: "PY:windows",
        topic,
        sheet: { kept: "as stored" },
        at: "then",
      },
    },
    learner: {
      background: { key: "background", text: "Engineer.", at: "then" },
    },
    detours: {
      d1: {
        key: "d1",
        from: "PY:T01",
        to: "PY:T02",
        skill: "loops",
        at: "then",
      },
    },
    pictures: {
      [PIC_A]: {
        key: PIC_A,
        deckKey: deck.key,
        mediaType: "image/png",
        blob: blobOf(),
        bytes: PNG.length,
        createdAt: "then",
      },
    },
  };
  await seedVersion6(fake, seeded);
  const snapshot = (name: string) =>
    structuredClone(Object.fromEntries(fake.rows(CLASSROOM_DB, name)!));
  const names = Object.keys(seeded);
  const before = Object.fromEntries(names.map((n) => [n, snapshot(n)]));
  const createdBefore = fake.log.created.length;

  const store = createClassroomStore({
    factory: () => fake.factory,
    validateDeck: (d) => d as ClassroomDeck,
  });
  assert.deepEqual(await store.listLiveClasses(), []);
  // Only the new store was created, and every old row is byte for byte there.
  assert.deepEqual(fake.log.created.slice(createdBefore), [
    `${CLASSROOM_DB}/sessions`,
  ]);
  for (const n of names) assert.deepEqual(snapshot(n), before[n], n);
  assert.equal(
    (await fake.factory.databases()).find((d) => d.name === CLASSROOM_DB)
      ?.version,
    7,
  );
  // And every one still reads through the store; the deck opens as before.
  assert.deepEqual(await store.deck(deck.key), deck);
  assert.equal((await store.rating("PY:windows"))?.rating, 1);
  assert.equal((await store.note("PY:windows"))?.conversation.length, 1);
  assert.deepEqual(await store.methodsTried("PY:windows"), ["analogy"]);
  assert.ok(fake.rows(CLASSROOM_DB, "sheets")!.has("PY:windows"));
  assert.equal((await store.background())?.text, "Engineer.");
  assert.equal((await store.detours()).length, 1);
  assert.equal(
    (await store.loadPictures([PIC_A])).get(PIC_A)?.size,
    PNG.length,
  );
  // A live class saved beside them changes none of them.
  await store.saveLiveClass(live());
  await store.appendLiveLog(deck.key, [said(0, "Hello.")]);
  for (const n of names) assert.deepEqual(snapshot(n), before[n], n);
});

test("a database already at version 7 is opened at 7 again and keeps its live classes", async () => {
  const fake = fakeLessonIdb();
  const first = createClassroomStore({ factory: () => fake.factory });
  await first.saveLiveClass(live());
  const createdAfterFirst = [...fake.log.created];
  // A second tab, and a later visit, of this same build.
  const second = createClassroomStore({ factory: () => fake.factory });
  assert.equal(
    (await second.loadLiveClass("PY:windows"))?.title,
    "Sliding windows",
  );
  await second.putDeck(record());
  assert.ok(await first.loadLiveClass("PY:windows"));
  assert.equal(CLASSROOM_DB_VERSION, 7);
  assert.deepEqual(
    [...new Set(fake.log.opened.filter((o) => o.startsWith(CLASSROOM_DB)))],
    [`${CLASSROOM_DB}@7`],
  );
  assert.deepEqual(fake.log.created, createdAfterFirst);
  assert.equal(
    (await fake.factory.databases()).find((d) => d.name === CLASSROOM_DB)
      ?.version,
    7,
  );
  // Asking for an older version is refused by the database, never honoured.
  await assert.rejects(
    new Promise((resolve, reject) => {
      const req = fake.factory.open(CLASSROOM_DB, 6);
      req.onsuccess = resolve;
      req.onerror = () => reject(req.error ?? Error("VersionError"));
    }),
  );
});

test("a class being replaced is kept inside its replacement's row, and readers still see it", async () => {
  const h = liveSetup();
  const old = live({
    state: "finished",
    finishedAt: "2026-12-09T10:12:00.000Z",
    checks: { c1: { verdict: "right", at: 9 } },
  });
  await h.store.saveLiveClass(old);
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf());
  const preparing = live({
    state: "preparing",
    requestId: "class-plan-PY-windows-2",
    plan: undefined,
    replaces: old,
  });
  await h.store.saveLiveClass(preparing);
  // The row as stored is the preparation, holding the old class whole.
  const raw = await h.store.loadLiveClass("PY:windows", { raw: true });
  assert.equal(raw?.state, "preparing");
  assert.deepEqual(raw?.replaces, old);
  // Everything that only reads (the path, the planner, the home screen)
  // still sees the finished class.
  assert.deepEqual(await h.store.loadLiveClass("PY:windows"), old);
  assert.deepEqual(await h.store.listLiveClasses(), [
    {
      key: "PY:windows",
      title: "Sliding windows",
      state: "finished",
      finishedAt: "2026-12-09T10:12:00.000Z",
    },
  ]);
  // A photo the kept class shows still counts as mentioned by the row, so
  // another class's cleanup of the topic does not take it.
  await h.store.deletePicturesFor("PY:windows", []);
  assert.ok(h.pictures().has(PIC_C));

  // Only a preparation carries one, and only a usable class of the topic.
  assert.equal(
    validLiveRecord({ ...old, replaces: old })?.replaces,
    undefined,
    "a finished class replaces nothing",
  );
  assert.equal(
    validLiveRecord({ ...preparing, replaces: { ...old, key: "PY:other" } })
      ?.replaces,
    undefined,
  );
  assert.equal(
    validLiveRecord({ ...preparing, replaces: { ...old, state: "failed" } })
      ?.replaces,
    undefined,
  );
  const nested = validLiveRecord({
    ...preparing,
    replaces: { ...old, state: "ready", replaces: old },
  });
  assert.equal(nested?.replaces?.replaces, undefined, "never nested");
});

test("a tutor log entry keeps its opener flag when it is exactly true", () => {
  const entry = { t: 5, role: "tutor", text: "Hmm, let me think." };
  assert.equal(validLiveLogEntry({ ...entry, opener: true })?.opener, true);
  // Every other value, and every other role, is dropped, not refused.
  for (const opener of [false, "true", 1, null]) {
    const clean = validLiveLogEntry({ ...entry, opener });
    assert.ok(clean, `${String(opener)} does not make the line invalid`);
    assert.equal("opener" in clean, false, `${String(opener)} is left out`);
  }
  assert.equal("opener" in validLiveLogEntry(entry)!, false);
  assert.equal(
    "opener" in validLiveLogEntry({ ...entry, role: "learner", opener: true })!,
    false,
  );
  assert.deepEqual(validLiveLogEntry({ ...entry, opener: true, cut: 3 }), {
    t: 5,
    role: "tutor",
    text: "Hmm, let me think.",
    cut: 3,
    opener: true,
  });
});

// ---- Lectures: a topic's classes, lecture 1 under its key, n under #Ln ----

const lecture = (n: number, over: Record<string, unknown> = {}) =>
  live({
    key: n === 1 ? "PY:windows" : `PY:windows#L${n}`,
    state: "finished",
    finishedAt: `2026-12-0${n}T10:00:00.000Z`,
    plan: { ...structuredClone(PLAN), part: n, lastPart: n >= 3 },
    ...over,
  });

test("loadLectures reads a topic's lectures in order, lecture 1 under the bare key", async () => {
  const h = liveSetup();
  assert.deepEqual(await h.store.loadLectures("PY:windows"), []);
  // Stored out of order, beside another topic and keys that name no lecture.
  await h.store.saveLiveClass(lecture(3));
  await h.store.saveLiveClass(lecture(1));
  await h.store.saveLiveClass(lecture(2));
  await h.store.saveLiveClass(live({ key: "PY:windowsill" }));
  await h.store.saveLiveClass(live({ key: "PY:other#L2" }));
  for (const odd of ["#L1", "#L0", "#L21", "#Lx"])
    await h.store.saveLiveClass(live({ key: `PY:windows${odd}` }));
  const got = await h.store.loadLectures("PY:windows");
  assert.deepEqual(
    got.map((r) => r.key),
    ["PY:windows", "PY:windows#L2", "PY:windows#L3"],
  );
  // The plan's lecture fields come through the store's check.
  assert.deepEqual(
    got.map((r) => [r.plan?.part, r.plan?.lastPart]),
    [
      [1, false],
      [2, false],
      [3, true],
    ],
  );
  assert.deepEqual(got[2], lecture(3));
  // A lecture key is not a topic: it finds nothing.
  assert.deepEqual(await h.store.loadLectures("PY:windows#L2"), []);
  // Each lecture also loads alone under its own key.
  assert.deepEqual(await h.store.loadLiveClass("PY:windows#L2"), lecture(2));
});

test("loadLectures leaves out an unsound row and keeps a preparation's replaced class", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(lecture(1));
  h.sessions().set("PY:windows#L2", { key: "PY:windows#L2", v: 1 });
  const preparing = live({
    key: "PY:windows#L3",
    state: "preparing",
    plan: undefined,
    replaces: lecture(3),
  });
  await h.store.saveLiveClass(preparing);
  const got = await h.store.loadLectures("PY:windows");
  assert.deepEqual(
    got.map((r) => r.key),
    ["PY:windows", "PY:windows#L3"],
  );
  assert.equal(got[1].state, "preparing");
  assert.equal(got[1].replaces?.state, "finished");
  assert.ok(h.sessions().has("PY:windows#L2"), "left in place");
  // The plan's later list survives the store's check too.
  const later = lecture(2, {
    plan: { ...structuredClone(PLAN), part: 2, lastPart: false, later: ["x"] },
  });
  await h.store.saveLiveClass(later);
  assert.deepEqual(
    (await h.store.loadLiveClass("PY:windows#L2"))?.plan?.later,
    ["x"],
  );
});

test("loadLectures passes every lecture's plan through the plan check", async () => {
  const seen: unknown[] = [];
  const h = liveSetup({
    validatePlan: (plan) => {
      seen.push(plan);
      return (plan as LivePlan).part === 2 ? undefined : (plan as LivePlan);
    },
  });
  await h.store.saveLiveClass(lecture(1));
  await h.store.saveLiveClass(lecture(2));
  const got = await h.store.loadLectures("PY:windows");
  assert.deepEqual(
    got.map((r) => r.key),
    ["PY:windows"],
  );
  assert.equal(seen.length, 2);
});

test("a lecture's photos are its own: another lecture's cleanup never takes them", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(lecture(1));
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");
  // Lecture 2 is prepared: its own photo, and the cleanup of a preparation
  // that keeps nothing.
  const two = lecture(2, { plan: { ...structuredClone(PLAN), exhibits: [] } });
  await h.store.saveLiveClass(two);
  await h.store.savePicture(
    PIC_A,
    "PY:windows#L2",
    "image/png",
    blobOf(),
    "live",
  );
  await h.store.deleteLivePicturesFor("PY:windows#L2", []);
  assert.deepEqual(
    [...(await h.store.loadPictures([PIC_A, PIC_C])).keys()],
    [PIC_C],
  );
  // Lecture 1's cleanup never takes lecture 2's photos.
  await h.store.savePicture(
    PIC_A,
    "PY:windows#L2",
    "image/png",
    blobOf(),
    "live",
  );
  await h.store.deleteLivePicturesFor("PY:windows", [PIC_C]);
  assert.equal((await h.store.loadPictures([PIC_A])).size, 1);
  // A photo another lecture still shows is kept, whoever's key it has.
  await h.store.saveLiveClass(lecture(2)); // shows PIC_C
  await h.store.deleteLivePicturesFor("PY:windows", []);
  assert.equal((await h.store.loadPictures([PIC_C])).size, 1);
  // Deleting one lecture leaves the others and their photos.
  await h.store.deleteLiveClass("PY:windows#L2");
  assert.ok(await h.store.loadLiveClass("PY:windows"));
  assert.equal(await h.store.loadLiveClass("PY:windows#L2"), undefined);
  assert.equal((await h.store.loadPictures([PIC_C])).size, 1);
  assert.equal((await h.store.loadPictures([PIC_A])).size, 0);
});

test("deleteLectures removes every lecture of a topic and their photos, nothing else", async () => {
  const h = liveSetup({ validateDeck: (d) => d as ClassroomDeck });
  await h.store.putDeck(record());
  await h.store.savePicture(PIC_B, "PY:windows", "image/png", blobOf());
  await h.store.saveLiveClass(lecture(1));
  await h.store.saveLiveClass(lecture(2));
  await h.store.saveLiveClass(live({ key: "PY:other#L2" }));
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");
  await h.store.savePicture(
    PIC_A,
    "PY:windows#L2",
    "image/png",
    blobOf(),
    "live",
  );
  await h.store.deleteLectures("PY:windows");
  assert.deepEqual(await h.store.loadLectures("PY:windows"), []);
  assert.deepEqual([...h.sessions().keys()], ["PY:other#L2"]);
  assert.deepEqual(
    [...(await h.store.loadPictures([PIC_A, PIC_B, PIC_C])).keys()],
    [PIC_B],
  );
  assert.ok(await h.store.deck("PY:windows"));
  // A lecture key names no topic: nothing is deleted.
  await h.store.deleteLectures("PY:other#L2");
  assert.ok(h.sessions().has("PY:other#L2"));
});

test("a checkpoint of a later lecture writes only that lecture's row", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(lecture(1));
  await h.store.saveLiveClass(lecture(2, { state: "ready" }));
  const result = await h.store.appendLiveLog(
    "PY:windows#L2",
    [said(1000, "Welcome back.")],
    { state: "finished" },
  );
  assert.equal(result.found, true);
  assert.deepEqual(await h.store.loadLiveClass("PY:windows"), lecture(1));
  const two = await h.store.loadLiveClass("PY:windows#L2");
  assert.equal(two?.state, "finished");
  assert.equal(two?.plan?.part, 2);
  assert.equal(two?.log.length, 1);
});

// ---- Slides made during a live class ----

const MADE_TABLE = {
  id: "y1",
  title: "Partition on [3,1,2]",
  block: {
    kind: "table",
    columns: ["step", "i", "j"],
    rows: [
      ["1", "0", "1"],
      ["2", "1", "2"],
    ],
  },
  facts: ["Partition moves smaller items to the left."],
  about: "a table tracing partition on [3,1,2]",
  askedAt: 60_000,
  readyAt: 95_000,
} as unknown as LiveMadeSlide;
const PIC_D = `pic-${"d".repeat(32)}`;
const MADE_PHOTO = {
  id: "y2",
  block: {
    kind: "photo",
    alt: "A queue at a shop",
    search: "queue at a shop",
    shows: "people waiting in a line",
    picture: {
      id: PIC_D,
      mediaType: "image/png",
      width: 640,
      height: 480,
      description: "People in a line at a counter.",
    },
  },
  facts: ["People join a queue at the back."],
  about: "a photo of a real queue",
  askedAt: 120_000,
  readyAt: 150_000,
} as unknown as LiveMadeSlide;

test("made slides round trip; one that is not sound is dropped, never the row", () => {
  const row = live({ made: [MADE_TABLE, MADE_PHOTO] });
  assert.deepEqual(validLiveRecord(row)?.made, [MADE_TABLE, MADE_PHOTO]);
  // Unknown keys inside a slide are left out.
  assert.deepEqual(
    validLiveRecord(live({ made: [{ ...MADE_TABLE, extra: 1 }] }))?.made,
    [MADE_TABLE],
  );
  const bad = [
    { ...MADE_TABLE, id: "x1" },
    { ...MADE_TABLE, id: "y100" },
    { ...MADE_TABLE, id: "y0" },
    { ...MADE_TABLE, block: { kind: "nope" } },
    { ...MADE_TABLE, facts: [] },
    { ...MADE_TABLE, facts: undefined },
    { ...MADE_TABLE, about: "a".repeat(601) },
    { ...MADE_TABLE, about: 7 },
    { ...MADE_TABLE, askedAt: -1 },
    { ...MADE_TABLE, readyAt: 10 },
    "y1",
    null,
  ];
  for (const slide of bad) {
    const read = validLiveRecord(live({ made: [slide, MADE_PHOTO] }));
    assert.ok(read, JSON.stringify(slide));
    assert.deepEqual(read.made, [MADE_PHOTO], JSON.stringify(slide));
  }
  // An id made twice keeps the first; not a list reads as none.
  assert.deepEqual(
    validLiveRecord(live({ made: [MADE_TABLE, { ...MADE_PHOTO, id: "y1" }] }))
      ?.made,
    [MADE_TABLE],
  );
  assert.equal(validLiveRecord(live({ made: "y1" }))?.made, undefined);
  assert.equal("made" in validLiveRecord(live({ made: [] }))!, false);
  // A class may make any number of slides: ids past y9 are kept (an
  // earlier build stopped at y9), up to the id space, y99.
  const tenth = validLiveRecord(
    live({ made: [MADE_TABLE, { ...MADE_PHOTO, id: "y10" }] }),
  )?.made;
  assert.deepEqual(
    tenth?.map((slide) => slide.id),
    ["y1", "y10"],
  );
  const many = Array.from({ length: 120 }, (_, i) => ({
    ...MADE_TABLE,
    id: `y${(i % 99) + 1}`,
  }));
  assert.equal(validLiveRecord(live({ made: many }))?.made?.length, 99);
});

test("a slide step rides only on a note, and an unsound one is dropped, not the entry", () => {
  const note = (slide: unknown) =>
    validLiveLogEntry({ t: 5, role: "note", text: "Slide y1.", slide });
  assert.deepEqual(note({ id: "y1", state: "making" }), {
    t: 5,
    role: "note",
    text: "Slide y1.",
    slide: { id: "y1", state: "making" },
  });
  for (const state of ["ready", "failed", "gone"])
    assert.equal(note({ id: "y3", state })?.slide?.state, state);
  assert.equal(note({ id: "y42", state: "making" })?.slide?.id, "y42");
  for (const wrong of [
    { id: "x1", state: "ready" },
    { id: "y1", state: "done" },
    { id: "y1" },
    "y1",
  ])
    assert.deepEqual(note(wrong), { t: 5, role: "note", text: "Slide y1." });
  assert.equal(
    "slide" in
      validLiveLogEntry({
        t: 5,
        role: "tutor",
        text: "Hi.",
        slide: { id: "y1", state: "ready" },
      })!,
    false,
  );
});

test("a slide tag keeps its ask as its body, up to the ask's limit", () => {
  const entry = (body: string) =>
    validLiveLogEntry({
      t: 0,
      role: "tutor",
      text: "Let me make a slide.",
      tags: [
        {
          name: "slide",
          attrs: { id: "y1", because: "mixes up i and j", for: "p1" },
          at: 0,
          body,
        },
      ],
    });
  assert.equal(
    entry("a table of i and j")?.tags?.[0].body,
    "a table of i and j",
  );
  assert.equal(entry("a".repeat(LIVE_LIMITS.slideBody + 1)), undefined);
  // Another tag with a body is still refused.
  assert.equal(
    validLiveLogEntry({
      t: 0,
      role: "tutor",
      text: "x",
      tags: [{ name: "show", attrs: { id: "x1" }, at: 0, body: "no" }],
    }),
    undefined,
  );
});

test("made slides are written once by a checkpoint and carried through the next ones", async () => {
  const h = liveSetup();
  await h.store.saveLiveClass(live());
  await h.store.appendLiveLog(
    "PY:windows",
    [
      {
        t: 95_000,
        role: "note",
        text: "Slide y1 is ready.",
        slide: { id: "y1", state: "ready" },
      },
    ],
    { made: [MADE_TABLE] },
  );
  await h.store.appendLiveLog("PY:windows", [said(96_000, "Here it is.")], {
    shown: ["y1"],
  });
  const read = await h.store.loadLiveClass("PY:windows");
  assert.deepEqual(read?.made, [MADE_TABLE]);
  assert.deepEqual(read?.shown, ["y1"]);
  assert.deepEqual(read?.log[0].slide, { id: "y1", state: "ready" });
  // A checkpoint that brings an unsound slide keeps only the sound ones.
  await h.store.appendLiveLog("PY:windows", [], {
    made: [MADE_TABLE, { ...MADE_PHOTO, block: { kind: "nope" } }],
  } as never);
  assert.deepEqual((await h.store.loadLiveClass("PY:windows"))?.made, [
    MADE_TABLE,
  ]);
});

test("a made slide's photo is loaded with the class and kept from every other cleanup", async () => {
  const h = liveSetup();
  const row = live({ made: [MADE_PHOTO] });
  assert.deepEqual(livePictureIds(row.plan, row.made), [PIC_C, PIC_D]);
  await h.store.saveLiveClass(row);
  await h.store.savePicture(PIC_C, "PY:windows", "image/png", blobOf(), "live");
  await h.store.savePicture(PIC_D, "PY:windows", "image/png", blobOf(), "live");
  const stored = async () =>
    [...(await h.store.loadPictures([PIC_C, PIC_D])).keys()].sort();
  // The scripted class's cleanup of the same topic never takes it.
  await h.store.deletePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), [PIC_C, PIC_D]);
  // A preparation letting go of the class's plan photos keeps the slide's:
  // they are the record of what was taught.
  await h.store.deleteLivePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), [PIC_D]);
  // A new class being prepared over it still keeps it while the old class
  // rides in its row.
  await h.store.saveLiveClass(
    live({ state: "preparing", plan: undefined, replaces: row }),
  );
  await h.store.deleteLivePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), [PIC_D]);
  // Once the new class is ready on its own, the old slide's photo goes.
  await h.store.saveLiveClass(live());
  await h.store.deleteLivePicturesFor("PY:windows", []);
  assert.deepEqual(await stored(), []);
  // Deleting the class takes its slides' photos too.
  await h.store.saveLiveClass(row);
  await h.store.savePicture(PIC_D, "PY:windows", "image/png", blobOf(), "live");
  await h.store.deleteLiveClass("PY:windows");
  assert.deepEqual(await stored(), []);
});

test("validLiveRecord keeps the asked-for-rewrite mark only on a class still being prepared", () => {
  const half = live({ state: "preparing", plan: undefined, regenerate: true });
  assert.equal(validLiveRecord(half)?.regenerate, true);
  for (const row of [
    live({ regenerate: true }),
    { ...half, regenerate: "yes" },
  ]) {
    const kept = validLiveRecord(row);
    assert.ok(kept);
    assert.equal("regenerate" in kept, false);
  }
});
