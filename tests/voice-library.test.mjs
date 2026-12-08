import assert from "node:assert/strict";
import test from "node:test";
import {
  contradictsGender,
  drawVoice,
  isVoiceId,
  libraryVoice,
  listBuiltInVoices,
  normalizeGender,
} from "../scripts/lib/voice-library.mjs";

const KEY = "sk-secret-key-123";

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const row = (id, over = {}) => ({
  voice_id: id,
  public_owner_id: `owner-${id}`,
  name: `Voice ${id}`,
  gender: "female",
  use_case: "conversational",
  category: "high_quality",
  language: "en",
  rate: 1,
  is_added_by_user: false,
  ...over,
});

test("only a studio-quality, English, conversational, standard-price voice with a gender is eligible", () => {
  assert.deepEqual(libraryVoice(row("v1")), {
    voiceId: "v1",
    gender: "female",
    name: "Voice v1",
  });
  assert.equal(libraryVoice(row("v1", { gender: "Male" }))?.gender, "male");
  assert.equal(
    libraryVoice(row("v1", { gender: "non-binary" }))?.gender,
    "neutral",
  );
  assert.equal(
    libraryVoice(row("v1", { use_case: "narration, Conversational" }))?.voiceId,
    "v1",
  );
  // No price multiplier at all is the standard price.
  assert.ok(libraryVoice(row("v1", { rate: null })));
  assert.ok(libraryVoice(row("v1", { language: "", verified_languages: [] })));
  for (const over of [
    { voice_id: "" },
    { voice_id: "../v1" },
    { public_owner_id: "" },
    { is_added_by_user: true },
    { gender: "" },
    { use_case: "narration" },
    { category: "professional" },
    { language: "zh" },
    { language: "", verified_languages: [{ language: "de" }] },
    { rate: 1.5 },
    // The label says female; the voice's own words say otherwise.
    { name: "Deep Male Narrator" },
    { description: "A calm gentleman for his audiobooks." },
  ])
    assert.equal(libraryVoice(row("v1", over)), null, JSON.stringify(over));
  assert.equal(libraryVoice(null), null);
  assert.equal(libraryVoice("v1"), null);
});

test("gender labels are read loosely and checked against the voice's own words", () => {
  assert.equal(normalizeGender("Female"), "female");
  assert.equal(normalizeGender("m"), "male");
  assert.equal(normalizeGender("gender-fluid"), "neutral");
  assert.equal(normalizeGender(""), "neutral");
  assert.equal(contradictsGender("male", "Belle - Natural Woman"), true);
  assert.equal(contradictsGender("female", "Her brother's voice"), false);
  assert.equal(contradictsGender("female", "Warm and clear"), false);
  assert.equal(contradictsGender("neutral", "A man"), false);
});

test("a voice id is letters, digits, _ and - only", () => {
  assert.equal(isVoiceId("21m00Tcm4TlvDq8ikWAM"), true);
  assert.equal(isVoiceId("a_b-c"), true);
  for (const bad of ["", "a/b", "a b", "../x", "x".repeat(65), 7, undefined])
    assert.equal(isVoiceId(bad), false);
});

test("the draw is uniform over the index space: page floor(i / size), row i % size", async () => {
  // 5 rows in pages of 2; only the last row of the last page is eligible.
  const pages = [
    [row("a", { rate: 2 }), row("b", { rate: 2 })],
    [row("c", { rate: 2 }), row("d", { rate: 2 })],
    [row("e")],
  ];
  const asked = [];
  const fetch = async (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    asked.push(page);
    return json({ voices: pages[page], total_count: 5 });
  };
  const randoms = [0.1, 0.5, 0.95];
  const pageCache = new Map();
  const drawn = await drawVoice({
    fetch,
    key: KEY,
    pageSize: 2,
    random: () => randoms.shift(),
    pageCache,
  });
  assert.equal(drawn?.voiceId, "e");
  // Index 0 (page 0), index 2 (page 1), index 4 (page 2).
  assert.deepEqual(asked, [0, 1, 2]);
  // A later draw reuses the pages already read.
  await drawVoice({
    fetch,
    key: KEY,
    pageSize: 2,
    random: () => 0.95,
    pageCache,
  });
  assert.deepEqual(asked, [0, 1, 2]);
});

test("the draw gives up after its attempts, on an unreadable library, and on an empty one", async () => {
  let tries = 0;
  const none = await drawVoice({
    fetch: async () =>
      json({ voices: [row("m", { gender: "male" })], total_count: 1 }),
    key: KEY,
    gender: "female",
    random: () => {
      tries++;
      return 0;
    },
  });
  assert.equal(none, undefined);
  assert.equal(tries, 24);
  const down = async () => {
    throw new TypeError("offline");
  };
  assert.equal(await drawVoice({ fetch: down, key: KEY }), undefined);
  assert.equal(
    await drawVoice({ fetch: async () => json({}, 401), key: KEY }),
    undefined,
  );
  assert.equal(
    await drawVoice({
      fetch: async () => json({ voices: [], total_count: 0 }),
      key: KEY,
    }),
    undefined,
  );
});

test("excluded ids and names are skipped, names without regard to case", async () => {
  const rows = [row("a"), row("b", { name: "Rachel" }), row("c")];
  const fetch = async () => json({ voices: rows, total_count: rows.length });
  let turn = 0;
  const seen = new Set();
  for (let i = 0; i < 9; i++) {
    const drawn = await drawVoice({
      fetch,
      key: KEY,
      random: () => (turn++ % 3) / 3,
      excludeVoiceIds: ["a"],
      excludeNames: ["rachel"],
    });
    seen.add(drawn?.voiceId);
  }
  assert.deepEqual([...seen], ["c"]);
});

test("the built-in voices are the account's premade ones, and an unreadable list is empty", async () => {
  const seen = [];
  const listed = await listBuiltInVoices({
    fetch: async (url, init) => {
      seen.push([url, init.method, init.headers["xi-api-key"]]);
      return json({
        voices: [
          { voice_id: "p1", name: "Rachel", category: "premade" },
          { voice_id: "c1", name: "Mine", category: "cloned" },
        ],
      });
    },
    key: KEY,
  });
  assert.deepEqual(listed, { voiceIds: ["p1"], names: ["rachel"] });
  assert.deepEqual(seen, [["https://api.elevenlabs.io/v1/voices", "GET", KEY]]);
  assert.deepEqual(
    await listBuiltInVoices({ fetch: async () => json({}, 500), key: KEY }),
    { voiceIds: [], names: [] },
  );
});
