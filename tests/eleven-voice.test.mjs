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
    voice_settings: { stability: 0.55, similarity_boost: 0.75, speed: 0.95 },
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
