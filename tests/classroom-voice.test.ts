import assert from "node:assert/strict";
import test from "node:test";
import {
  VoiceRequestError,
  createRecorder,
  createVoiceClient,
} from "../src/classroom-voice";

interface Call {
  url: string;
  init?: RequestInit;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const ALIGNMENT = { chars: ["h", "i"], starts: [0, 0.1], ends: [0.1, 0.2] };
const speakReply = (bytes = [1, 2, 3, 255]) => ({
  audio: Buffer.from(bytes).toString("base64"),
  mediaType: "audio/mpeg",
  alignment: ALIGNMENT,
});

function setup(
  handler: (call: Call) => Response | Promise<Response> = () =>
    json(speakReply()),
  cacheSize?: number,
) {
  const calls: Call[] = [];
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  const fetchFake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  const client = createVoiceClient({
    fetch: fetchFake,
    createUrl: (blob) => {
      blobs.push(blob);
      return `blob:${blobs.length}`;
    },
    revokeUrl: (url) => revoked.push(url),
    cacheSize,
  });
  return { client, calls, blobs, revoked };
}

const bodyOf = (call: Call) => JSON.parse(String(call.init?.body));

test("status is cached until forced", async () => {
  const h = setup(() => json({ available: true, voiceId: "v1" }));
  assert.deepEqual(await h.client.status(), { available: true, voiceId: "v1" });
  assert.deepEqual(await h.client.status(), { available: true, voiceId: "v1" });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, "/api/voice/status");
  await h.client.status(true);
  assert.equal(h.calls.length, 2);
});

test("status reports an unavailable voice and fetch failures", async () => {
  const off = setup(() => json({ available: false, reason: "no-key" }));
  assert.deepEqual(await off.client.status(), {
    available: false,
    reason: "no-key",
  });
  const down = setup(() => {
    throw new TypeError("offline");
  });
  assert.deepEqual(await down.client.status(), {
    available: false,
    reason: "error",
  });
  const bad = setup(() => json({ nonsense: 1 }, 500));
  assert.deepEqual(await bad.client.status(), {
    available: false,
    reason: "error",
  });
});

test("speak decodes base64 into an audio/mpeg blob and caches by text", async () => {
  const h = setup();
  const clip = await h.client.speak("hi");
  assert.equal(h.calls[0].url, "/api/voice/speak");
  assert.equal(h.calls[0].init?.method, "POST");
  assert.deepEqual(bodyOf(h.calls[0]), { text: "hi" });
  assert.equal(clip.url, "blob:1");
  assert.equal(clip.mediaType, "audio/mpeg");
  assert.deepEqual(clip.alignment, ALIGNMENT);
  assert.equal(h.blobs[0].type, "audio/mpeg");
  assert.deepEqual(
    [...new Uint8Array(await h.blobs[0].arrayBuffer())],
    [1, 2, 3, 255],
  );
  const again = await h.client.speak("hi");
  assert.equal(again, clip);
  assert.equal(h.calls.length, 1);
  await h.client.speak("other");
  assert.equal(h.calls.length, 2);
});

test("concurrent speaks of the same text share one request", async () => {
  const h = setup();
  const [a, b] = await Promise.all([
    h.client.speak("hi"),
    h.client.speak("hi"),
  ]);
  assert.equal(a, b);
  assert.equal(h.calls.length, 1);
  assert.equal(h.blobs.length, 1);
});

test("a failed shared request is not cached", async () => {
  let fail = true;
  const h = setup(() =>
    fail ? json({ error: "No." }, 502) : json(speakReply()),
  );
  const results = await Promise.allSettled([
    h.client.speak("hi"),
    h.client.speak("hi"),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["rejected", "rejected"],
  );
  assert.equal(h.calls.length, 1);
  fail = false;
  await h.client.speak("hi");
  assert.equal(h.calls.length, 2);
});

test("the least recently used clip is evicted and revoked", async () => {
  const h = setup(undefined, 2);
  const a = await h.client.speak("a");
  await h.client.speak("b");
  await h.client.speak("a"); // a is now the most recent
  assert.deepEqual(h.revoked, []);
  await h.client.speak("c"); // evicts b
  assert.deepEqual(h.revoked, ["blob:2"]);
  assert.equal(await h.client.speak("a"), a);
  assert.equal(h.calls.length, 3);
  await h.client.speak("b");
  assert.equal(h.calls.length, 4);
  assert.deepEqual(h.revoked, ["blob:2", "blob:3"]);
});

test("dispose revokes every cached url", async () => {
  const h = setup();
  await h.client.speak("a");
  await h.client.speak("b");
  h.client.dispose();
  assert.deepEqual(h.revoked.sort(), ["blob:1", "blob:2"]);
  await h.client.speak("a");
  assert.equal(h.calls.length, 3);
});

test("a non-2xx reply becomes a VoiceRequestError from its error and code", async () => {
  const h = setup(() =>
    json({ error: "Out of quota.", code: "voice-quota" }, 429),
  );
  await assert.rejects(h.client.speak("hi"), (e: unknown) => {
    assert.ok(e instanceof VoiceRequestError);
    assert.equal(e.message, "Out of quota.");
    assert.equal(e.code, "voice-quota");
    assert.equal(e.status, 429);
    return true;
  });
  const bare = setup(
    () => new Response("<html>secret provider text</html>", { status: 502 }),
  );
  await assert.rejects(bare.client.speak("hi"), (e: unknown) => {
    assert.ok(e instanceof VoiceRequestError);
    assert.equal(e.message, "The voice service failed.");
    assert.equal(e.code, "voice-failed");
    assert.equal(e.status, 502);
    return true;
  });
});

test("speak honours an abort signal", async () => {
  const h = setup(
    (call) =>
      new Promise<Response>((_, reject) => {
        call.init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      }),
  );
  const controller = new AbortController();
  const pending = h.client.speak("hi", controller.signal);
  controller.abort();
  await assert.rejects(
    pending,
    (e: unknown) => (e as Error).name === "AbortError",
  );
  await assert.rejects(
    h.client.speak("hi", controller.signal),
    (e: unknown) => (e as Error).name === "AbortError",
  );
});

test("transcribe posts the base64 recording with its bare media type", async () => {
  const h = setup(() => json({ text: "what is a window" }));
  const blob = new Blob([new Uint8Array([9, 8, 7])], {
    type: "audio/webm;codecs=opus",
  });
  assert.equal(await h.client.transcribe(blob), "what is a window");
  assert.equal(h.calls[0].url, "/api/voice/transcribe");
  assert.equal(h.calls[0].init?.method, "POST");
  assert.deepEqual(bodyOf(h.calls[0]), {
    audio: Buffer.from([9, 8, 7]).toString("base64"),
    mediaType: "audio/webm",
  });
});

test("transcribe maps errors", async () => {
  const h = setup(() => json({ error: "Bad audio.", code: "bad-input" }, 400));
  await assert.rejects(
    h.client.transcribe(new Blob(["x"], { type: "audio/webm" })),
    (e: unknown) =>
      e instanceof VoiceRequestError &&
      e.message === "Bad audio." &&
      e.code === "bad-input" &&
      e.status === 400,
  );
});

// --- recorder ---------------------------------------------------------------

function fakeMedia(supportedTypes: string[]) {
  const stopped: string[] = [];
  const tried: string[] = [];
  const made: FakeRecorder[] = [];
  const stream = {
    getTracks: () => [
      { stop: () => stopped.push("a") },
      { stop: () => stopped.push("b") },
    ],
  } as unknown as MediaStream;
  class FakeRecorder {
    static isTypeSupported(type: string) {
      tried.push(type);
      return supportedTypes.includes(type);
    }
    state = "inactive";
    mimeType: string;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(
      public stream: MediaStream,
      public options?: { mimeType?: string },
    ) {
      this.mimeType = options?.mimeType ?? "";
      made.push(this);
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({
        data: new Blob(["abc"], { type: this.mimeType }),
      });
      this.onstop?.();
    }
  }
  return {
    stopped,
    tried,
    made,
    deps: {
      getUserMedia: async () => stream,
      MediaRecorder: FakeRecorder as unknown as typeof MediaRecorder,
    },
  };
}

test("a recording starts, stops into a blob and releases the microphone", async () => {
  const m = fakeMedia(["audio/webm", "audio/mp4"]);
  const rec = createRecorder(m.deps);
  assert.equal(rec.supported(), true);
  assert.equal(rec.recording(), false);
  await rec.start();
  assert.equal(rec.recording(), true);
  // The first supported type wins, in the listed order.
  assert.deepEqual(m.tried, ["audio/webm;codecs=opus", "audio/webm"]);
  assert.equal(m.made[0].options?.mimeType, "audio/webm");
  const blob = await rec.stop();
  assert.equal(blob.type, "audio/webm");
  assert.equal(await blob.text(), "abc");
  assert.deepEqual(m.stopped, ["a", "b"]);
  assert.equal(rec.recording(), false);
});

test("the opus webm type is preferred when supported", async () => {
  const m = fakeMedia(["audio/webm;codecs=opus", "audio/webm"]);
  const rec = createRecorder(m.deps);
  await rec.start();
  assert.equal(m.made[0].options?.mimeType, "audio/webm;codecs=opus");
  assert.equal((await rec.stop()).type, "audio/webm");
});

test("cancel stops the tracks and discards the recording", async () => {
  const m = fakeMedia(["audio/webm"]);
  const rec = createRecorder(m.deps);
  await rec.start();
  rec.cancel();
  assert.deepEqual(m.stopped, ["a", "b"]);
  assert.equal(rec.recording(), false);
  await assert.rejects(rec.stop());
  rec.cancel();
});

test("a recording stops itself after maxMs and still yields its blob", async () => {
  const m = fakeMedia(["audio/webm"]);
  const rec = createRecorder({ ...m.deps, maxMs: 5 });
  await rec.start();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(rec.recording(), false);
  assert.deepEqual(m.stopped, ["a", "b"]);
  assert.equal(await (await rec.stop()).text(), "abc");
});

test("the recorder is unsupported without MediaRecorder", async () => {
  const rec = createRecorder({
    getUserMedia: async () => ({}) as MediaStream,
  });
  assert.equal(rec.supported(), false);
  await assert.rejects(rec.start());
});
