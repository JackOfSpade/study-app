import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { VoiceError } from "../scripts/lib/eleven-voice.mjs";
import { createVoiceRoute } from "../scripts/voice-route.mjs";

function request(method, url, body) {
  const req = Readable.from(
    body === undefined
      ? []
      : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))],
  );
  req.url = url;
  req.method = method;
  req.headers = {};
  return req;
}

function response() {
  const res = {
    status: undefined,
    body: undefined,
    writableEnded: false,
    writeHead(status) {
      res.status = status;
    },
    end(text) {
      res.body = JSON.parse(text);
      res.writableEnded = true;
    },
  };
  return res;
}

async function call(voice, method, url, body) {
  const res = response();
  const handled = await createVoiceRoute({ voice }).route(
    request(method, url, body),
    res,
  );
  return { handled, status: res.status, body: res.body };
}

const speakResult = {
  audio: "QUJD",
  mediaType: "audio/mpeg",
  alignment: { chars: ["a"], starts: [0], ends: [1] },
};

test("GET /api/voice/status returns the voice status", async () => {
  const voice = { status: async () => ({ available: true, voiceId: "v" }) };
  assert.deepEqual(await call(voice, "GET", "/api/voice/status"), {
    handled: true,
    status: 200,
    body: { available: true, voiceId: "v" },
  });
});

test("POST /api/voice/speak passes the text and returns the clip", async () => {
  const seen = [];
  const voice = {
    speak: async (text) => {
      seen.push(text);
      return speakResult;
    },
  };
  const out = await call(voice, "POST", "/api/voice/speak", { text: "hello" });
  assert.deepEqual(seen, ["hello"]);
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, speakResult);
  const bad = await call(voice, "POST", "/api/voice/speak", { text: 4 });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "bad-input");
  assert.equal(seen.length, 1);
});

test("POST /api/voice/speak passes a voice id and refuses one that is not text", async () => {
  const seen = [];
  const voice = {
    speak: async (text, options) => {
      seen.push([text, options.voiceId]);
      return speakResult;
    },
  };
  const speak = (body) => call(voice, "POST", "/api/voice/speak", body);
  assert.equal((await speak({ text: "hello", voiceId: "v2" })).status, 200);
  assert.equal((await speak({ text: "hello" })).status, 200);
  assert.deepEqual(seen, [
    ["hello", "v2"],
    ["hello", undefined],
  ]);
  for (const voiceId of [7, ["v"], "", "../v", "x".repeat(65)]) {
    const bad = await speak({ text: "hello", voiceId });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "bad-input");
  }
  assert.equal(seen.length, 2);
});

test("POST /api/voice/draw passes the gender and the voices to avoid", async () => {
  const seen = [];
  const voice = {
    draw: async ({ gender, avoid }) => {
      seen.push({ gender, avoid });
      return { voiceId: "lib7", gender: gender ?? "neutral" };
    },
  };
  const draw = (body) => call(voice, "POST", "/api/voice/draw", body);
  assert.deepEqual((await draw({ gender: "female", avoid: ["v1"] })).body, {
    voiceId: "lib7",
    gender: "female",
  });
  assert.equal((await draw({})).status, 200);
  assert.deepEqual(seen, [
    { gender: "female", avoid: ["v1"] },
    { gender: undefined, avoid: [] },
  ]);
  for (const body of [
    { gender: "robot" },
    { avoid: "v1" },
    { avoid: ["../v"] },
    { avoid: Array.from({ length: 21 }, (_, i) => `v${i}`) },
  ]) {
    const bad = await draw(body);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "bad-input");
  }
  assert.equal(seen.length, 2);
  assert.equal((await call(voice, "GET", "/api/voice/draw")).status, 405);
});

test("a draw that finds no voice is a 503 voice-library-unavailable", async () => {
  const voice = {
    draw: async () => {
      throw new VoiceError("voice-library-unavailable");
    },
  };
  const out = await call(voice, "POST", "/api/voice/draw", {});
  assert.equal(out.status, 503);
  assert.equal(out.body.code, "voice-library-unavailable");
});

test("POST /api/voice/speak rejects an oversized body with 413", async () => {
  const voice = { speak: async () => assert.fail("not called") };
  const out = await call(voice, "POST", "/api/voice/speak", {
    text: "x".repeat(20_000),
  });
  assert.equal(out.status, 413);
  assert.equal(out.body.code, "bad-input");
});

test("POST /api/voice/transcribe decodes base64 and returns the text", async () => {
  const seen = [];
  const voice = {
    transcribe: async (input) => {
      seen.push(input);
      return { text: "heard" };
    },
  };
  const out = await call(voice, "POST", "/api/voice/transcribe", {
    audio: Buffer.from("abc").toString("base64"),
    mediaType: "audio/webm",
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { text: "heard" });
  assert.equal(seen[0].mediaType, "audio/webm");
  assert.ok(Buffer.isBuffer(seen[0].audio));
  assert.equal(seen[0].audio.toString(), "abc");
});

test("invalid base64 or missing fields give 400", async () => {
  const voice = { transcribe: async () => assert.fail("not called") };
  for (const body of [
    { audio: "not base64!!", mediaType: "audio/webm" },
    { audio: "abc", mediaType: "audio/webm" },
    { audio: 5, mediaType: "audio/webm" },
    { audio: "QUJD" },
  ]) {
    const out = await call(voice, "POST", "/api/voice/transcribe", body);
    assert.equal(out.status, 400);
    assert.equal(out.body.code, "bad-input");
  }
  const malformed = await call(voice, "POST", "/api/voice/transcribe", "{nope");
  assert.equal(malformed.status, 400);
});

test("wrong methods give 405 and other urls are not handled", async () => {
  const voice = {};
  for (const [method, url] of [
    ["POST", "/api/voice/status"],
    ["GET", "/api/voice/speak"],
    ["GET", "/api/voice/transcribe"],
  ]) {
    const out = await call(voice, method, url);
    assert.equal(out.handled, true);
    assert.equal(out.status, 405);
    assert.equal(typeof out.body.error, "string");
  }
  for (const url of ["/api/status", "/api/voice", "/api/voice/other"]) {
    const out = await call(voice, "GET", url);
    assert.equal(out.handled, false);
    assert.equal(out.status, undefined);
  }
});

test("VoiceError maps to its status and code", async () => {
  for (const [code, status] of [
    ["voice-unavailable", 503],
    ["voice-quota", 429],
    ["bad-input", 400],
    ["voice-failed", 502],
  ]) {
    const voice = {
      speak: async () => {
        throw new VoiceError(code);
      },
    };
    const out = await call(voice, "POST", "/api/voice/speak", { text: "a" });
    assert.equal(out.status, status);
    assert.equal(out.body.code, code);
    assert.equal(typeof out.body.error, "string");
  }
});

test("an unexpected error is a fixed voice-failed reply", async () => {
  const voice = {
    status: async () => {
      throw new Error("secret detail");
    },
  };
  const log = console.error;
  console.error = () => {};
  let out;
  try {
    out = await call(voice, "GET", "/api/voice/status");
  } finally {
    console.error = log;
  }
  assert.equal(out.status, 502);
  assert.equal(out.body.code, "voice-failed");
  assert.ok(!out.body.error.includes("secret"));
});
