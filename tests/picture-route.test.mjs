import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { CLASSROOM_PICTURE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import { createPictureRoute } from "../scripts/picture-route.mjs";
import { setDefaultLookup } from "../scripts/lib/picture-search.mjs";
import { jpeg } from "./picture-images.mjs";

// No test touches the network: every host resolves to a public address.
setDefaultLookup(async () => [{ address: "93.184.216.34", family: 4 }]);

const URL_PATH = "/api/classroom/picture";
const body = (over = {}) => ({
  requestId: "pic-1",
  search: "server rack",
  shows: "A rack of servers in a data centre.",
  alt: "A server rack",
  slide: {
    title: "Racks",
    script: "Servers live in racks.",
    blocks: [{ index: 0, text: "Photo: A server rack" }],
  },
  ...over,
});

function request(method, url, value) {
  const req = Readable.from(
    value === undefined
      ? []
      : [
          Buffer.from(
            typeof value === "string" ? value : JSON.stringify(value),
          ),
        ],
  );
  req.url = url;
  req.method = method;
  req.headers = {};
  return req;
}
function response() {
  const handlers = {};
  const res = {
    status: undefined,
    body: undefined,
    writableEnded: false,
    destroyed: false,
    on: (event, fn) => (handlers[event] = fn),
    close() {
      handlers.close?.();
    },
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
const reply = (data, { status = 200, type } = {}) => ({
  ok: status < 300,
  status,
  headers: { get: (n) => (n.toLowerCase() === "content-type" ? type : null) },
  arrayBuffer: async () => Uint8Array.from(data).buffer,
  json: async () => JSON.parse(String(data)),
  text: async () => String(data),
});
const commonsPage = (n) => ({
  title: `File:C${n}.jpg`,
  index: n,
  imageinfo: [
    {
      thumburl: `https://upload.wikimedia.org/c${n}.jpg`,
      thumbwidth: 1024,
      thumbheight: 683,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:C${n}.jpg`,
      extmetadata: {
        LicenseShortName: { value: "CC BY 4.0" },
        Artist: { value: "Ann" },
      },
    },
  ],
});

/** A world with no network: web links, Commons pages, a scripted gateway. */
function setup({ web = [], commons = [], answer, enabled = true } = {}) {
  const calls = [];
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.startsWith("https://commons.wikimedia.org/"))
      return reply(JSON.stringify({ query: { pages: commons } }), {
        type: "application/json",
      });
    return reply(jpeg(1000, 700), { type: "image/jpeg" });
  };
  const claude = {
    enabled: () => enabled,
    run: async (operation, payload, options) => {
      calls.push({ operation, payload, options });
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer(payload) : answer;
    },
  };
  const route = createPictureRoute({
    claude,
    fetch: fetchImpl,
    searchImages: async () => web,
  });
  return { route, calls, fetched };
}
async function call(route, method, url, value) {
  const res = response();
  const handled = await route.route(request(method, url, value), res);
  return { handled, res, status: res.status, body: res.body };
}
/** The pick's screen with every candidate cleared. */
const clear = (p) =>
  p.candidates.map(({ number }) => ({
    number,
    watermark: false,
    person: false,
    product: false,
  }));
const link = (n) => ({
  title: `Web ${n}`,
  imageUrl: `https://img${n}.example.com/a.jpg`,
  pageUrl: `https://site${n}.example.com/p`,
  width: 1200,
  height: 800,
});

test("other paths are not handled and other methods are refused", async () => {
  const { route } = setup();
  assert.equal(
    (await call(route, "POST", "/api/other", body())).handled,
    false,
  );
  const got = await call(route, "GET", URL_PATH);
  assert.deepEqual([got.handled, got.status], [true, 405]);
});

test("web candidates reach the gateway as labelled images and the chosen photo comes back", async () => {
  const { route, calls } = setup({
    web: [link(1), link(2), link(3)],
    answer: (p) => ({
      requestId: p.requestId,
      choice: 2,
      description: "A row of server racks.",
      screen: clear(p),
    }),
  });
  const { status, body: out } = await call(route, "POST", URL_PATH, body());
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(out), ["picture"]);
  assert.deepEqual(
    { ...out.picture, data: out.picture.data.length > 0 },
    {
      mediaType: "image/jpeg",
      data: true,
      width: 1000,
      height: 700,
      description: "A row of server racks.",
      source: "web",
    },
  );
  assert.deepEqual(Buffer.from(out.picture.data, "base64"), jpeg(1000, 700));
  assert.equal("credit" in out.picture, false);
  const [one] = calls;
  assert.equal(one.operation, "classroom-picture");
  assert.deepEqual(Object.keys(one.payload).sort(), [
    "alt",
    "candidates",
    "picturePolicy",
    "requestId",
    "shows",
    "slide",
  ]);
  assert.equal(one.payload.picturePolicy, CLASSROOM_PICTURE_POLICY);
  assert.equal(one.payload.requestId, "pic-1");
  assert.deepEqual(one.payload.slide, body().slide);
  assert.deepEqual(one.payload.candidates, [
    { number: 1, title: "Web 1", source: "web", width: 1000, height: 700 },
    { number: 2, title: "Web 2", source: "web", width: 1000, height: 700 },
    { number: 3, title: "Web 3", source: "web", width: 1000, height: 700 },
  ]);
  assert.deepEqual(
    one.options.attachments.map((a) => [a.label, a.mediaType]),
    [
      ["Candidate image 1: Web 1 (web search)", "image/jpeg"],
      ["Candidate image 2: Web 2 (web search)", "image/jpeg"],
      ["Candidate image 3: Web 3 (web search)", "image/jpeg"],
    ],
  );
  assert.equal(
    one.options.attachments[0].data,
    jpeg(1000, 700).toString("base64"),
  );
  assert.ok(one.options.signal instanceof AbortSignal);
});

test("Commons fills in when the web gives too few, and its credit is returned", async () => {
  const { route, calls, fetched } = setup({
    web: [link(1)],
    commons: [commonsPage(1), commonsPage(2)],
    answer: (p) => ({
      requestId: p.requestId,
      choice: 2,
      description: "A rack.",
      screen: clear(p),
    }),
  });
  const { status, body: out } = await call(route, "POST", URL_PATH, body());
  assert.equal(status, 200);
  assert.equal(out.picture.source, "commons");
  assert.equal(out.picture.credit, "Ann, CC BY 4.0, via Wikimedia Commons");
  assert.deepEqual(
    calls[0].payload.candidates.map((c) => c.source),
    ["web", "commons", "commons"],
  );
  assert.match(calls[0].options.attachments[1].label, /\(Wikimedia Commons\)$/);
  assert.ok(
    fetched.some((u) => u.startsWith("https://commons.wikimedia.org/")),
  );
});

test("no candidates means no photo and no gateway call", async () => {
  const { route, calls } = setup({ answer: {} });
  const got = await call(route, "POST", URL_PATH, body());
  assert.deepEqual(
    [got.status, got.body],
    [200, { picture: null, outcome: "no-candidates" }],
  );
  assert.equal(calls.length, 0);
});

test("a chosen candidate its own screen does not clear is no photo", async () => {
  const marks = [
    { watermark: true, person: false, product: false },
    { watermark: false, person: true, product: false },
    { watermark: false, person: false, product: true },
    { watermark: false, person: false },
  ];
  for (const mark of marks) {
    const { route } = setup({
      web: [link(1), link(2)],
      answer: (p) => ({
        requestId: p.requestId,
        choice: 2,
        description: "A rack.",
        screen: [clear(p)[0], { number: 2, ...mark }],
      }),
    });
    const got = await call(route, "POST", URL_PATH, body());
    assert.deepEqual(
      [got.status, got.body],
      [200, { picture: null, outcome: "none" }],
      JSON.stringify(mark),
    );
  }
  for (const screen of [undefined, [], "none"]) {
    const { route } = setup({
      web: [link(1)],
      answer: (p) => ({
        requestId: p.requestId,
        choice: 1,
        description: "A rack.",
        screen,
      }),
    });
    const got = await call(route, "POST", URL_PATH, body());
    assert.deepEqual(got.body, { picture: null, outcome: "none" });
  }
  // The entry must be the chosen candidate's own.
  const { route } = setup({
    web: [link(1), link(2)],
    answer: (p) => ({
      requestId: p.requestId,
      choice: 2,
      description: "A rack.",
      screen: [clear(p)[1], clear(p)[0]],
    }),
  });
  const got = await call(route, "POST", URL_PATH, body());
  assert.deepEqual(got.body, { picture: null, outcome: "none" });
});

test("choice 0 means no photo", async () => {
  const { route } = setup({
    web: [link(1)],
    answer: (p) => ({ requestId: p.requestId, choice: 0, description: "" }),
  });
  const got = await call(route, "POST", URL_PATH, body());
  assert.deepEqual(
    [got.status, got.body],
    [200, { picture: null, outcome: "none" }],
  );
});

test("a bad body is a 400 and never reaches the network or the gateway", async () => {
  const { route, calls, fetched } = setup({ web: [link(1)], answer: {} });
  const bad = [
    "not json",
    [],
    body({ requestId: "has space" }),
    body({ requestId: undefined }),
    body({ search: "" }),
    body({ search: "x".repeat(101) }),
    body({ search: "bad\u0000word" }),
    body({ shows: "" }),
    body({ shows: "x".repeat(401) }),
    body({ alt: "x".repeat(241) }),
    body({ alt: 4 }),
    body({ extra: 1 }),
    body({ slide: "no" }),
    body({ slide: { title: "t", script: "s", blocks: "no" } }),
    body({
      slide: { title: "t", script: "s", blocks: [{ index: -1, text: "t" }] },
    }),
    body({
      slide: {
        title: "t",
        script: "s",
        blocks: [{ index: 0, text: "t", x: 1 }],
      },
    }),
    body({ slide: { title: "t", script: "s".repeat(7000), blocks: [] } }),
    body({ slide: { title: "t", script: "s", blocks: [], extra: 1 } }),
  ];
  for (const value of bad) {
    const got = await call(route, "POST", URL_PATH, value);
    assert.equal(got.status, 400, JSON.stringify(value)?.slice(0, 80));
    assert.equal(typeof got.body.error, "string");
  }
  assert.equal(
    (await call(route, "POST", URL_PATH, "x".repeat(21_000))).status,
    413,
  );
  assert.equal(calls.length, 0);
  assert.equal(fetched.length, 0);
});

test("a gateway failure is a 502 with a fixed message, and a bad choice is too", async () => {
  const failing = setup({
    web: [link(1)],
    answer: Object.assign(new Error("secret detail"), { code: "X" }),
  });
  const original = console.error;
  console.error = () => {};
  try {
    const got = await call(failing.route, "POST", URL_PATH, body());
    assert.equal(got.status, 502);
    assert.ok(!JSON.stringify(got.body).includes("secret"));
    const wrong = setup({
      web: [link(1)],
      answer: { requestId: "pic-1", choice: 5, description: "x" },
    });
    assert.equal(
      (await call(wrong.route, "POST", URL_PATH, body())).status,
      502,
    );
  } finally {
    console.error = original;
  }
});

test("a gateway that is off is a 503", async () => {
  const { route, fetched } = setup({
    web: [link(1)],
    answer: {},
    enabled: false,
  });
  assert.equal((await call(route, "POST", URL_PATH, body())).status, 503);
  assert.equal(fetched.length, 0);
});

test("a client that leaves cancels the work and gets nothing", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  let signal;
  const claude = {
    enabled: () => true,
    run: async (_op, _payload, options) => {
      signal = options.signal;
      await gate;
      return { requestId: "pic-1", choice: 1, description: "x" };
    },
  };
  const route = createPictureRoute({
    claude,
    fetch: async () => reply(jpeg(1000, 700), { type: "image/jpeg" }),
    searchImages: async () => [link(1)],
  });
  const res = response();
  const pending = route.route(request("POST", URL_PATH, body()), res);
  while (!signal) await new Promise((r) => setImmediate(r));
  res.close();
  assert.equal(signal.aborted, true);
  release();
  assert.equal(await pending, true);
  assert.equal(res.status, undefined);
  assert.equal(res.body, undefined);
});

test("a client that leaves during the search never reaches the gateway", async () => {
  const { route, calls } = setup({ answer: {} });
  const res = response();
  const slow = createPictureRoute({
    claude: { enabled: () => true, run: async () => calls.push(1) },
    fetch: async () => reply("", { status: 404 }),
    searchImages: async ({ signal }) => {
      res.close();
      assert.equal(signal.aborted, true);
      return [];
    },
  });
  void route;
  assert.equal(await slow.route(request("POST", URL_PATH, body()), res), true);
  assert.equal(res.status, undefined);
  assert.equal(calls.length, 0);
});

test("the bridge refuses classroom-picture from the page and routes the picture path", async () => {
  const { createStudyBridgeServer } =
    await import("../scripts/study-bridge-server.mjs");
  const { once } = await import("node:events");
  const claude = { enabled: () => true, run: async () => ({}) };
  const { route } = setup({ web: [], answer: {} });
  const server = createStudyBridgeServer({ claude, pictures: route });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const refused = await fetch(`${base}/api/bridge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        operation: "classroom-picture",
        payload: { requestId: "r" },
      }),
    });
    assert.equal(refused.status, 400);
    const none = await fetch(`${base}${URL_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body()),
    });
    assert.equal(none.status, 200);
    assert.deepEqual(await none.json(), {
      picture: null,
      outcome: "no-candidates",
    });
    const foreign = await fetch(`${base}${URL_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify(body()),
    });
    assert.equal(foreign.status, 403);
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
});

test("the route's candidates are checked against the injected resolver", async () => {
  const fetched = [];
  const route = createPictureRoute({
    claude: { enabled: () => true, run: async () => ({}) },
    fetch: async (url) => {
      fetched.push(String(url));
      return reply(jpeg(1000, 700), { type: "image/jpeg" });
    },
    searchImages: async () => [link(1)],
    lookup: async () => [{ address: "10.0.0.7", family: 4 }],
  });
  const { status, body: out } = await call(route, "POST", URL_PATH, body());
  assert.equal(status, 200);
  assert.equal(out.outcome, "no-candidates");
  assert.equal(
    fetched.some((u) => u.includes("example.com/a.jpg")),
    false,
  );
});

test("what is sent to the gateway stays within the total byte cap", async () => {
  const big = Buffer.concat([jpeg(1000, 700), Buffer.alloc(1_400_000)]);
  const sent = [];
  const route = createPictureRoute({
    claude: {
      enabled: () => true,
      run: async (_op, _payload, options) => {
        sent.push(options.attachments);
        return {
          requestId: "pic-1",
          choice: 1,
          description: "A rack.",
          screen: clear(_payload),
        };
      },
    },
    fetch: async () => reply(big, { type: "image/jpeg" }),
    searchImages: async () => [link(1), link(2), link(3), link(4)],
  });
  const { status } = await call(route, "POST", URL_PATH, body());
  assert.equal(status, 200);
  const raw = sent[0].reduce(
    (n, a) => n + Buffer.from(a.data, "base64").length,
    0,
  );
  assert.ok(sent[0].length >= 1 && sent[0].length < 4);
  assert.ok(raw <= 4_000_000);
});

test("a block text of exactly 2500 characters is accepted and 2501 is not", async () => {
  const { route } = setup({
    web: [link(1)],
    answer: { choice: 0, description: "x" },
  });
  const blocks = (n) => [{ index: 0, text: "x".repeat(n) }];
  const ok = await call(
    route,
    "POST",
    URL_PATH,
    body({ slide: { title: "t", script: "s", blocks: blocks(2500) } }),
  );
  assert.equal(ok.status, 200);
  const no = await call(
    route,
    "POST",
    URL_PATH,
    body({ slide: { title: "t", script: "s", blocks: blocks(2501) } }),
  );
  assert.equal(no.status, 400);
});

test("a shop listing never reaches the pick and is never downloaded", async () => {
  const shop = {
    ...link(9),
    title: "Amazon.com : 2-Pack Expandable Wooden Fence Panels",
    imageUrl: "https://m.media-amazon.com/images/I/a.jpg",
    pageUrl: "https://www.amazon.com/dp/B0ABCDEFGH",
  };
  const titled = { ...link(8), title: "Garden fence 2Pack, free shipping" };
  const { route, calls, fetched } = setup({
    web: [shop, titled, link(1), link(2)],
    answer: (p) => ({ requestId: p.requestId, choice: 0, description: "" }),
  });
  await call(route, "POST", URL_PATH, body());
  assert.deepEqual(
    calls[0].payload.candidates.map((c) => c.title),
    ["Web 1", "Web 2"],
  );
  assert.equal(
    fetched.some((u) => u.includes("amazon") || u.includes("img8.")),
    false,
  );
});
