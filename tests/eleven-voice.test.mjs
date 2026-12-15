import assert from "node:assert/strict";
import test from "node:test";
import {
  KEYCHAIN_SERVICE,
  SCRIBE_MODEL,
  TTS_MODEL,
  VoiceError,
  createElevenVoice,
  readElevenLabsKey,
} from "../scripts/lib/eleven-voice.mjs";

const KEY = "sk-secret-key-123";

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const timing = {
  characters: ["h", "i"],
  character_start_times_seconds: [0, 0.1],
  character_end_times_seconds: [0.1, 0.2],
};

function recorder(handler) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { fetch, calls };
}

const voiceWith = (fetch, extra = {}) =>
  createElevenVoice({
    fetch,
    readKey: async () => KEY,
    env: { STUDY_ELEVENLABS_VOICE_ID: "voice1" },
    ...extra,
  });

test("readElevenLabsKey runs security and trims the key", async () => {
  let seen;
  const key = await readElevenLabsKey({
    user: "ana",
    execFile: (file, args, options, done) => {
      seen = { file, args };
      done(null, `${KEY}\n`);
    },
  });
  assert.equal(key, KEY);
  assert.equal(seen.file, "/usr/bin/security");
  assert.deepEqual(seen.args, [
    "find-generic-password",
    "-a",
    "ana",
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
  ]);
});

test("readElevenLabsKey maps exit 44 to no-key and others to keychain-error without leaking", async () => {
  const failing = (code) => (file, args, options, done) => {
    const error = Object.assign(new Error(`failed with ${KEY}`), { code });
    error.stdout = KEY;
    error.stderr = KEY;
    done(error, KEY, KEY);
  };
  const missing = await readElevenLabsKey({ execFile: failing(44) }).catch(
    (e) => e,
  );
  assert.equal(missing.code, "no-key");
  const other = await readElevenLabsKey({ execFile: failing(1) }).catch(
    (e) => e,
  );
  assert.equal(other.code, "keychain-error");
  for (const error of [missing, other]) {
    assert.ok(!error.message.includes(KEY));
    assert.ok(!JSON.stringify(error).includes(KEY));
  }
});

test("status reports the env voice id", async () => {
  const { fetch, calls } = recorder(() => assert.fail("no fetch expected"));
  assert.deepEqual(await voiceWith(fetch).status(), {
    available: true,
    voiceId: "voice1",
  });
  assert.equal(calls.length, 0);
});

test("status never throws and reports key problems, caching them for 60 s", async () => {
  let reads = 0;
  let clock = 1000;
  const voice = createElevenVoice({
    fetch: async () => assert.fail("no fetch"),
    env: { STUDY_ELEVENLABS_VOICE_ID: "v" },
    now: () => clock,
    readKey: async () => {
      reads += 1;
      throw Object.assign(new Error("x"), { code: "no-key" });
    },
  });
  assert.deepEqual(await voice.status(), {
    available: false,
    reason: "no-key",
  });
  await voice.status();
  assert.equal(reads, 1);
  clock += 61_000;
  await voice.status();
  assert.equal(reads, 2);
  const broken = createElevenVoice({
    readKey: async () => {
      throw Object.assign(new Error("x"), { code: "keychain-error" });
    },
  });
  assert.deepEqual(await broken.status(), {
    available: false,
    reason: "keychain-error",
  });
});

test("voice choice prefers a narration label and caches the choice", async () => {
  const { fetch, calls } = recorder(() =>
    json({
      voices: [
        { voice_id: "a", labels: { use_case: "social media" } },
        { voice_id: "b", labels: { use_case: "Educational" } },
        { voice_id: "c", labels: { use_case: "narration" } },
      ],
    }),
  );
  const voice = createElevenVoice({ fetch, readKey: async () => KEY, env: {} });
  assert.deepEqual(await voice.status(), { available: true, voiceId: "b" });
  await voice.status();
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.elevenlabs.io/v2/voices?page_size=100",
  );
  assert.equal(calls[0].init.headers["xi-api-key"], KEY);
});

test("voice choice falls back to the first voice, and none is no-voice", async () => {
  const first = createElevenVoice({
    fetch: async () => json({ voices: [{ voice_id: "x" }, { voice_id: "y" }] }),
    readKey: async () => KEY,
    env: {},
  });
  assert.deepEqual(await first.status(), { available: true, voiceId: "x" });
  const none = createElevenVoice({
    fetch: async () => json({ voices: [] }),
    readKey: async () => KEY,
    env: {},
  });
  assert.deepEqual(await none.status(), {
    available: false,
    reason: "no-voice",
  });
  const down = createElevenVoice({
    fetch: async () => json({}, 500),
    readKey: async () => KEY,
    env: {},
  });
  assert.deepEqual(await down.status(), { available: false, reason: "error" });
});

/** A shared-library row that is eligible unless `over` says otherwise. */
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

/** An ElevenLabs stand-in: the library rows, the account's voices, speech. */
function library(rows, { account = [], tts } = {}) {
  return recorder((url) => {
    if (url.includes("/v1/shared-voices"))
      return json({ voices: rows, total_count: rows.length, has_more: false });
    if (url.endsWith("/v1/voices")) return json({ voices: account });
    if (url.includes("/v2/voices"))
      return json({ voices: [{ voice_id: "default" }] });
    if (url.includes("/text-to-speech/"))
      return tts ? tts(url) : json({ audio_base64: "QUJD", alignment: timing });
    return assert.fail(`unexpected request ${url}`);
  });
}
const spokenIn = (calls) =>
  calls
    .filter((c) => c.url.includes("/text-to-speech/"))
    .map((c) => c.url.split("/text-to-speech/")[1].split("/")[0]);
const drawer = (fetch, extra = {}) =>
  createElevenVoice({
    fetch,
    readKey: async () => KEY,
    env: {},
    warmUp: false,
    ...extra,
  });

test("draw takes a random library voice of the asked gender, never a built-in or avoided one", async () => {
  const rows = [
    row("f1"),
    row("f2"),
    row("m1", { gender: "male" }),
    row("m2", { gender: "male" }),
    // The built-in voice's library copy keeps its name under another id.
    row("copy", { name: "Rachel" }),
    row("premade1"),
  ];
  const { fetch, calls } = library(rows, {
    account: [
      { voice_id: "premade1", name: "Rachel", category: "premade" },
      { voice_id: "cloned", name: "Mine", category: "cloned" },
    ],
  });
  // Every row is tried in turn, again and again.
  let turn = 0;
  const voice = drawer(fetch, {
    random: () => (turn++ % rows.length) / rows.length,
  });
  const drawn = [];
  for (let i = 0; i < 12; i++) drawn.push((await voice.draw()).voiceId);
  assert.deepEqual([...new Set(drawn)].sort(), ["f1", "f2", "m1", "m2"]);
  for (let i = 0; i < 6; i++) {
    assert.equal((await voice.draw({ gender: "male" })).gender, "male");
    const woman = await voice.draw({ gender: "female", avoid: ["f1"] });
    assert.deepEqual(woman, { voiceId: "f2", gender: "female" });
  }
  const library0 = calls.filter((c) => c.url.includes("/v1/shared-voices"));
  assert.equal(library0.length, 1, "library pages are read once");
  const asked = new URL(library0[0].url).searchParams;
  assert.equal(asked.get("category"), "high_quality");
  assert.equal(asked.get("use_cases"), "conversational");
  assert.equal(asked.get("language"), "en");
  assert.equal(library0[0].init.headers["xi-api-key"], KEY);
  assert.ok(
    calls.every((c) => c.init.method === "GET"),
    "nothing is written",
  );
  assert.equal(calls.filter((c) => c.url.endsWith("/v1/voices")).length, 1);
});

test("draw warms the drawn voice up with one discarded line", async () => {
  const { fetch, calls } = library([row("f1")]);
  const voice = drawer(fetch, { warmUp: true, random: () => 0 });
  assert.equal((await voice.draw()).voiceId, "f1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(spokenIn(calls), ["f1"]);
  const sent = calls.find((c) => c.url.includes("/text-to-speech/"));
  assert.equal(JSON.parse(sent.init.body).text, "Hi.");
});

test("draw fails as voice-library-unavailable, and a fixed voice id is drawn as it is", async () => {
  const unavailable = async (fetch) =>
    assert.rejects(
      () => drawer(fetch, { random: () => 0 }).draw(),
      (error) =>
        error instanceof VoiceError &&
        error.code === "voice-library-unavailable" &&
        error.status === 503 &&
        !error.message.includes(KEY),
    );
  await unavailable(library([]).fetch);
  await unavailable(async (url) =>
    String(url).includes("shared-voices")
      ? json({}, 500)
      : json({ voices: [] }),
  );
  // No eligible row of the gender asked for.
  await assert.rejects(
    () =>
      drawer(library([row("f1")]).fetch, { random: () => 0 }).draw({
        gender: "male",
      }),
    (error) => error.code === "voice-library-unavailable",
  );
  const fixed = createElevenVoice({
    fetch: async () => assert.fail("no request for a fixed voice"),
    readKey: async () => KEY,
    env: { STUDY_ELEVENLABS_VOICE_ID: "pinned" },
  });
  assert.deepEqual(await fixed.draw({ gender: "female" }), {
    voiceId: "pinned",
    gender: "neutral",
  });
});

test("speak uses the class's voice, keeps a clip per voice, and falls back when the voice is gone", async () => {
  const { fetch, calls } = library([], {
    tts: (url) =>
      url.includes("/text-to-speech/gone/")
        ? json({ detail: { status: "voice_not_found" } }, 404)
        : url.includes("/text-to-speech/busy/")
          ? json({}, 500)
          : json({ audio_base64: "QUJD", alignment: timing }),
  });
  const voice = drawer(fetch);
  await voice.speak("hi", { voiceId: "lib1" });
  await voice.speak("hi");
  assert.deepEqual(spokenIn(calls), ["lib1", "default"]);
  await voice.speak("hi", { voiceId: "lib1" });
  assert.equal(spokenIn(calls).length, 2, "each voice's clip is cached");
  // A voice ElevenLabs no longer has: the class is spoken in the default one.
  await voice.speak("again", { voiceId: "gone" });
  assert.deepEqual(spokenIn(calls).slice(2), ["gone", "default"]);
  // A failing service is not papered over with another voice.
  await assert.rejects(
    () => voice.speak("more", { voiceId: "busy" }),
    (error) => error.code === "voice-failed",
  );
  assert.deepEqual(spokenIn(calls).slice(4), ["busy"]);
  // A voice id is only ever letters, digits, "_" and "-".
  await assert.rejects(
    () => voice.speak("hi", { voiceId: "../v1/voices" }),
    (error) => error.code === "bad-input",
  );
  assert.equal(spokenIn(calls).length, 5);
});

test("speak builds the request, maps the alignment and caches", async () => {
  const { fetch, calls } = recorder(() =>
    json({ audio_base64: "QUJD", alignment: timing }),
  );
  const voice = voiceWith(fetch);
  const result = await voice.speak("  hi  ");
  assert.deepEqual(result, {
    audio: "QUJD",
    mediaType: "audio/mpeg",
    alignment: { chars: ["h", "i"], starts: [0, 0.1], ends: [0.1, 0.2] },
  });
  assert.equal(
    calls[0].url,
    "https://api.elevenlabs.io/v1/text-to-speech/voice1/with-timestamps?output_format=mp3_44100_128",
  );
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["xi-api-key"], KEY);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    text: "hi",
    model_id: TTS_MODEL,
    voice_settings: { stability: 0.55, similarity_boost: 0.75, speed: 0.88 },
  });
  assert.deepEqual(await voice.speak("hi"), result);
  assert.equal(calls.length, 1);
});

test("speak evicts the least recently used clip", async () => {
  const { fetch, calls } = recorder(() =>
    json({ audio_base64: "QUJD", alignment: timing }),
  );
  const voice = voiceWith(fetch, { cacheSize: 2 });
  await voice.speak("one");
  await voice.speak("two");
  await voice.speak("one");
  await voice.speak("three");
  assert.equal(calls.length, 3);
  await voice.speak("one");
  assert.equal(calls.length, 3);
  await voice.speak("two");
  assert.equal(calls.length, 4);
});

test("speak falls back to normalized_alignment", async () => {
  const { fetch } = recorder(() =>
    json({ audio_base64: "QUJD", normalized_alignment: timing }),
  );
  const result = await voiceWith(fetch).speak("hi");
  assert.deepEqual(result.alignment.chars, ["h", "i"]);
});

test("speak rejects bad text", async () => {
  const voice = voiceWith(async () => assert.fail("no fetch"));
  for (const text of ["", "   ", "x".repeat(2501), 5]) {
    const error = await voice.speak(text).catch((e) => e);
    assert.ok(error instanceof VoiceError);
    assert.equal(error.code, "bad-input");
    assert.equal(error.status, 400);
  }
});

test("speak rejects mismatched or non-finite alignment as voice-failed", async () => {
  for (const alignment of [
    { ...timing, character_end_times_seconds: [0.1] },
    { ...timing, character_start_times_seconds: [0, null] },
  ]) {
    const voice = voiceWith(async () =>
      json({ audio_base64: "QUJD", alignment }),
    );
    const error = await voice.speak("hi").catch((e) => e);
    assert.equal(error.code, "voice-failed");
    assert.equal(error.status, 502);
  }
});

test("speak maps provider failures without leaking provider text", async () => {
  const leak = "PROVIDER-SECRET-TEXT";
  const cases = [
    [429, "voice-quota", 429],
    [500, "voice-failed", 502],
    [401, "voice-failed", 502],
  ];
  for (const [httpStatus, code, status] of cases) {
    const voice = voiceWith(async () => json({ detail: leak }, httpStatus));
    const error = await voice.speak("hi").catch((e) => e);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.ok(!error.message.includes(leak));
    assert.ok(!error.message.includes(KEY));
  }
  const quota = voiceWith(async () =>
    json({ detail: { message: "You have no credits left" } }, 402),
  );
  assert.equal((await quota.speak("hi").catch((e) => e)).code, "voice-quota");
  const network = voiceWith(async () => {
    throw new Error(`socket ${KEY}`);
  });
  const error = await network.speak("hi").catch((e) => e);
  assert.equal(error.code, "voice-failed");
  assert.ok(!error.message.includes(KEY));
});

test("speak without a key is voice-unavailable", async () => {
  const voice = createElevenVoice({
    fetch: async () => assert.fail("no fetch"),
    env: { STUDY_ELEVENLABS_VOICE_ID: "v" },
    readKey: async () => {
      throw Object.assign(new Error("none"), { code: "no-key" });
    },
  });
  const error = await voice.speak("hi").catch((e) => e);
  assert.equal(error.code, "voice-unavailable");
  assert.equal(error.status, 503);
  assert.equal(
    error.message,
    "The voice service is not set up on this computer.",
  );
});

test("transcribe sends multipart form data and trims the text", async () => {
  const { fetch, calls } = recorder(() => json({ text: "  what is a heap  " }));
  const result = await voiceWith(fetch).transcribe({
    audio: Buffer.from("abc"),
    mediaType: "audio/webm",
  });
  assert.deepEqual(result, { text: "what is a heap" });
  assert.equal(calls[0].url, "https://api.elevenlabs.io/v1/speech-to-text");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["xi-api-key"], KEY);
  const form = calls[0].init.body;
  assert.ok(form instanceof FormData);
  assert.equal(form.get("model_id"), SCRIBE_MODEL);
  assert.equal(form.get("tag_audio_events"), "false");
  assert.equal(form.get("no_verbatim"), "true");
  const file = form.get("file");
  assert.equal(file.type, "audio/webm");
  assert.equal(file.name, "recording.webm");
  assert.equal(Buffer.from(await file.arrayBuffer()).toString(), "abc");
});

test("transcribe rejects bad media types, empty and oversized audio", async () => {
  const voice = voiceWith(async () => assert.fail("no fetch"));
  for (const input of [
    { audio: Buffer.from("a"), mediaType: "video/mp4" },
    { audio: Buffer.alloc(0), mediaType: "audio/webm" },
    { audio: Buffer.alloc(6 * 1024 * 1024 + 1), mediaType: "audio/webm" },
  ]) {
    const error = await voice.transcribe(input).catch((e) => e);
    assert.equal(error.code, "bad-input");
    assert.equal(error.status, 400);
  }
  const edge = voiceWith(async () => json({ text: "ok" }));
  assert.deepEqual(
    await edge.transcribe({
      audio: Buffer.alloc(6 * 1024 * 1024),
      mediaType: "audio/wav",
    }),
    { text: "ok" },
  );
});

test("voice settings come from the environment, are clamped, and are cached with the clip", async () => {
  const { fetch, calls } = recorder(() =>
    json({ audio_base64: "QUJD", alignment: timing }),
  );
  const steady = voiceWith(fetch, {
    env: {
      STUDY_ELEVENLABS_VOICE_ID: "voice1",
      STUDY_ELEVENLABS_STABILITY: "0.9",
      STUDY_ELEVENLABS_SPEED: "9",
    },
  });
  await steady.speak("hi");
  // Out-of-range values are clamped, not forwarded.
  assert.deepEqual(JSON.parse(calls[0].init.body).voice_settings, {
    stability: 0.9,
    similarity_boost: 0.75,
    speed: 1.2,
  });
  await steady.speak("hi");
  assert.equal(calls.length, 1);
  // Unparseable values fall back to the calm defaults.
  const loose = voiceWith(fetch, {
    env: {
      STUDY_ELEVENLABS_VOICE_ID: "voice1",
      STUDY_ELEVENLABS_STABILITY: "x",
    },
  });
  await loose.speak("hi");
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].init.body).voice_settings.stability, 0.55);
});

// ---- streamed alignment, keep-alive, normalised input -------------------

import {
  TTS_INACTIVITY_TIMEOUT_S,
  TTS_KEEPALIVE_MESSAGE,
  charsSpokenBy,
  createAlignmentAccumulator,
  readAlignmentChunk,
  ttsSocketQuery,
} from "../scripts/lib/eleven-voice.mjs";

const CHUNK_ONE = {
  chars: ["H", "i", " "],
  charStartTimesMs: [0, 100, 200],
  charDurationsMs: [100, 100, 100],
  isFinal: false,
};
const CHUNK_TWO = {
  alignment: {
    chars: ["y", "o", "u"],
    char_start_times_ms: [0, 120, 240],
    char_durations_ms: [120, 120, 100],
  },
  is_final: true,
};

test("alignment chunks accumulate a running offset; both spellings parse", () => {
  assert.equal(readAlignmentChunk(CHUNK_ONE).isFinal, false);
  assert.equal(readAlignmentChunk(CHUNK_TWO).isFinal, true);
  assert.deepEqual(readAlignmentChunk(CHUNK_TWO).startsMs, [0, 120, 240]);
  const acc = createAlignmentAccumulator();
  assert.equal(acc.add(CHUNK_ONE), true);
  assert.equal(acc.offsetMs, 300);
  assert.equal(acc.done, false);
  assert.equal(acc.add(CHUNK_TWO), true);
  assert.equal(acc.done, true);
  const a = acc.alignment();
  assert.deepEqual(a.chars, ["H", "i", " ", "y", "o", "u"]);
  // The second chunk restarts at 0 but lands after the first (300 ms).
  assert.deepEqual(
    a.starts.map((s) => Math.round(s * 1000)),
    [0, 100, 200, 300, 420, 540],
  );
  assert.deepEqual(
    a.ends.slice(3).map((s) => Math.round(s * 1000)),
    [420, 540, 640],
  );
  assert.equal(acc.add({ nothing: true }), false);
  // Truncation at a barge-in uses the offset times: 0.45 s is "Hi y".
  assert.equal(charsSpokenBy(a, 0.45), 4);
  assert.equal(charsSpokenBy(a, 0.1), 1);
});

test("the TTS socket keep-alive is a single space and a 180 s timeout", () => {
  assert.equal(TTS_INACTIVITY_TIMEOUT_S, 180);
  assert.equal(ttsSocketQuery(), "inactivity_timeout=180");
  assert.equal(JSON.parse(TTS_KEEPALIVE_MESSAGE).text, " ");
});

test("speak sends no raw code characters to the voice", async () => {
  const bodies = [];
  const fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return json({
      audio_base64: "QUJD",
      alignment: {
        characters: ["a"],
        character_start_times_seconds: [0],
        character_end_times_seconds: [1],
      },
    });
  };
  const voice = createElevenVoice({
    fetch,
    readKey: async () => KEY,
    env: { STUDY_ELEVENLABS_VOICE_ID: "voice1" },
  });
  await voice.speak("Use `a == b` and `s[::-1]`.");
  assert.equal(
    bodies[0].text,
    "Use a equals equals b and s slice everything, reversed.",
  );
});
