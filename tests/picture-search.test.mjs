import assert from "node:assert/strict";
import test from "node:test";
import {
  COOLDOWN_MS,
  PARALLEL_MCP_URL,
  PICTURE_USER_AGENT,
  candidatesFromCommons,
  commonsCredit,
  commonsFileTitle,
  commonsLicences,
  commonsLicencesUrl,
  commonsSearchUrl,
  createParallelImageSearch,
  createPinnedFetch,
  downloadImage,
  findCandidates,
  findCommonsImages,
  findWebImages,
  imageInfo,
  imagesFromPayload,
  isLimitSignal,
  isPublicAddress,
  isPublicHttpsUrl,
  capTotalBytes,
  MAX_DIMENSION,
  MAX_IMAGE_BYTES,
  MAX_REDIRECTS,
  MAX_TOTAL_BYTES,
  isWatermarkedSource,
  isShopListing,
  isShopSource,
  isShopTitle,
  isNotShopHost,
  NOT_SHOP_HOSTS,
  SHOP_HOSTS,
  SHOP_NAMES,
  parseToolReply,
  readParallelKey,
  setDefaultLookup,
  usableShape,
} from "../scripts/lib/picture-search.mjs";
import {
  jpeg,
  png,
  webpExtended,
  webpLossless,
  webpLossy,
} from "./picture-images.mjs";

// No test touches the network: every host resolves to a public address.
setDefaultLookup(async () => [{ address: "93.184.216.34", family: 4 }]);

test("image headers give the real type and size of png, jpeg and every webp kind", () => {
  assert.deepEqual(imageInfo(png(640, 480)), {
    mediaType: "image/png",
    width: 640,
    height: 480,
  });
  assert.deepEqual(imageInfo(jpeg(1024, 768)), {
    mediaType: "image/jpeg",
    width: 1024,
    height: 768,
  });
  assert.deepEqual(imageInfo(webpLossy(500, 300)), {
    mediaType: "image/webp",
    width: 500,
    height: 300,
  });
  assert.deepEqual(imageInfo(webpLossless(701, 333)), {
    mediaType: "image/webp",
    width: 701,
    height: 333,
  });
  assert.deepEqual(imageInfo(webpExtended(4000, 3000)), {
    mediaType: "image/webp",
    width: 4000,
    height: 3000,
  });
});

test("truncated, hostile and non-image bytes have no size and never throw", () => {
  const full = png(640, 480);
  for (let n = 0; n < 24; n++)
    assert.equal(imageInfo(full.subarray(0, n)), null, `png cut at ${n}`);
  const jpg = jpeg(640, 480);
  for (let n = 0; n < 19; n++)
    assert.equal(imageInfo(jpg.subarray(0, n)), null, `jpeg cut at ${n}`);
  const webp = webpLossy(640, 480);
  for (let n = 0; n < 30; n++)
    assert.equal(imageInfo(webp.subarray(0, n)), null, `webp cut at ${n}`);
  assert.equal(imageInfo(Buffer.from("GIF89a" + "x".repeat(40))), null);
  assert.equal(imageInfo(Buffer.from("<svg></svg>")), null);
  assert.equal(imageInfo(Buffer.alloc(0)), null);
  assert.equal(imageInfo(undefined), null);
  // Zero and absurd sizes are not sizes.
  assert.equal(imageInfo(png(0, 10)), null);
  assert.equal(imageInfo(png(10, 0)), null);
  assert.equal(imageInfo(png(10_001, 10)), null);
  assert.equal(imageInfo(jpeg(0, 0)), null);
  // A JPEG segment that claims to be shorter than its own length field.
  assert.equal(
    imageInfo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 0xff, 0xc0, 0, 11])),
    null,
  );
  // A JPEG whose segments run off the end, and a scan before any frame.
  assert.equal(
    imageInfo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 1, 2, 3])),
    null,
  );
  assert.equal(
    imageInfo(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0])),
    null,
  );
  // A PNG that is not led by IHDR.
  const odd = Buffer.from(png(10, 10));
  odd.write("IDAT", 12);
  assert.equal(imageInfo(odd), null);
  // Random bytes with real signatures never throw.
  for (let i = 0; i < 200; i++) {
    const noise = Buffer.alloc(64);
    for (let j = 0; j < noise.length; j++)
      noise[j] = (i * 31 + j * 17 + (i ^ j)) & 255;
    for (const lead of [
      Buffer.from([0xff, 0xd8]),
      Buffer.from("RIFF"),
      Buffer.from([0x89, 0x50]),
    ]) {
      noise.set(lead, 0);
      assert.doesNotThrow(() => imageInfo(noise));
    }
  }
});

test("stock-library hosts and their pages count as watermarked", () => {
  assert.equal(
    isWatermarkedSource("https://media.gettyimages.com/x.jpg", ""),
    true,
  );
  assert.equal(
    isWatermarkedSource(
      "https://cdn.example.org/a.jpg",
      "https://www.alamy.com/p",
    ),
    true,
  );
  assert.equal(isWatermarkedSource("https://notalamy.com/a.jpg"), false);
  assert.equal(
    isWatermarkedSource("https://upload.wikimedia.org/a.jpg"),
    false,
  );
  assert.equal(isWatermarkedSource("not a url", undefined), false);
});

test("shop hosts, shop names under any country domain and shop paths count as shop listings", () => {
  for (const url of [
    "https://m.media-amazon.com/images/I/71abc.jpg",
    "https://images-na.ssl-images-amazon.com/images/I/a.jpg",
    "https://www.amazon.com/Expandable-Fence/dp/B0ABCDEFGH",
    "https://www.amazon.co.uk/x",
    "https://amazon.de/x",
    "https://www.amazon.com.au/x",
    "https://i.ebayimg.com/images/g/a/s-l1600.jpg",
    "https://www.ebay.co.uk/itm/1234",
    "https://i.etsystatic.com/a/il_fullxfull.jpg",
    "https://www.etsy.com/listing/123/timer",
    "https://i5.walmartimages.com/asr/a.jpeg",
    "https://www.walmart.com/ip/x/1",
    "https://ae01.alicdn.com/kf/a.jpg",
    "https://www.aliexpress.us/item/1.html",
    "https://cdn.shopify.com/s/files/1/0/products/timer.jpg",
    "https://shop.example.com/products/kitchen-timer",
    "https://example.com/product/kitchen-timer",
    "https://example.com/gp/product/B0ABCDEFGH",
  ])
    assert.equal(isShopSource(url), true, url);
  // A shop page found for an image hosted elsewhere is a shop listing too.
  assert.equal(
    isShopSource("https://cdn.example.org/a.jpg", "https://www.ikea.com/p/x"),
    true,
  );
  for (const url of [
    "https://upload.wikimedia.org/wikipedia/commons/a.jpg",
    "https://www.notamazon.com/a.jpg",
    "https://amazonia.org/rainforest.jpg",
    "https://example.com/blog/productivity-tips",
    "https://example.com/itmx/a.jpg",
    "not a url",
    "",
  ])
    assert.equal(isShopSource(url), false, url);
  assert.equal(isShopSource(undefined, null), false);
  // Each host on the list matches itself and its subdomains, not a lookalike.
  for (const host of SHOP_HOSTS) {
    assert.equal(isShopSource(`https://${host}/a.jpg`), true, host);
    assert.equal(isShopSource(`https://img.${host}/a.jpg`), true, host);
    assert.equal(isShopSource(`https://not${host}/a.jpg`), false, host);
  }
  for (const name of SHOP_NAMES)
    assert.equal(isShopSource(`https://www.${name}.com/a.jpg`), true, name);
});

test("the shop companies' own non-shop sites and public-sector sites are not shops", () => {
  for (const url of [
    "https://aws.amazon.com/datacenter/",
    "https://docs.aws.amazon.com/whitepapers/a.png",
    "https://developer.amazon.com/docs/a.jpg",
    "https://developer.ebay.com/a.png",
    "https://corporate.walmart.com/news/a.jpg",
    "https://www.nasa.gov/products/x.jpg",
    "https://www.gov.uk/products/x",
    "https://cs.stanford.edu/products/x.jpg",
    "https://www.ox.ac.uk/product/x",
    "https://www.army.mil/products/x.jpg",
  ])
    assert.equal(isShopSource(url), false, url);
  // Each exempt host covers its subdomains but not a lookalike.
  for (const host of NOT_SHOP_HOSTS) {
    assert.equal(isNotShopHost(host), true, host);
    assert.equal(isNotShopHost(`img.${host}`), true, host);
    assert.equal(isNotShopHost(`not${host}`), false, host);
  }
  for (const host of ["www.amazon.com", "notgov.com", "shop.example.com", ""])
    assert.equal(isNotShopHost(host), false, host);
  // The rest of Amazon is still a shop, and each URL is judged alone: an image
  // from an exempt host found on a shop page is still a shop listing.
  assert.equal(isShopSource("https://www.amazon.com/b/x"), true);
  assert.equal(isShopSource("https://smile.amazon.com/x"), true);
  assert.equal(
    isShopSource(
      "https://www.nasa.gov/a.jpg",
      "https://www.amazon.com/dp/B0ABCDEFGH",
    ),
    true,
  );
});

test("titles that read as listings count as shop listings", () => {
  for (const title of [
    "Amazon.com : 2-Pack Expandable Wooden Fence Panels, Retractable Garden ...",
    "Wooden Lattice Fence Panels 2Pack Expandable Wooden Lattice Wall",
    "Digital kitchen timer | eBay",
    "Kitchen Timer - Etsy",
    "Kitchen timer, 10 pcs, free shipping",
    "Kitchen timer $12.99",
    "Garden fence for sale",
    "Buy now: magnetic timer",
    "Kitchen timer on Amazon.com",
    "Laptop stand £24.99",
    "Timer €4,50",
    "Monitor $1,299.00",
  ])
    assert.equal(isShopTitle(title), true, title);
  for (const title of [
    "Wooden fence in a field - Pixabay",
    "Inchworm on a leaf",
    "Packing a moving box",
    "A bare oak tree in winter",
    // "Amazon" alone is a river and a rainforest, and a sum without cents is
    // not a price.
    "Amazon rainforest on Amazon river",
    "Kitchen timer on Amazon",
    "US $100 bill",
    "A $1,000 prize",
    "Saved £5 a week",
    "",
  ])
    assert.equal(isShopTitle(title), false, title);
  assert.equal(isShopTitle(undefined), false);
  assert.equal(
    isShopListing({
      title: "Timer",
      imageUrl: "https://img.example.com/a.jpg",
      pageUrl: "https://www.walmart.com/ip/1",
    }),
    true,
  );
  assert.equal(
    isShopListing({
      title: "Timer for sale",
      imageUrl: "https://img.example.com/a.jpg",
    }),
    true,
  );
  assert.equal(
    isShopListing({
      title: "A kitchen timer on a counter",
      imageUrl: "https://img.example.com/a.jpg",
      pageUrl: "https://blog.example.com/baking",
    }),
    false,
  );
  assert.equal(isShopListing(), false);
});

test("only sensible picture shapes pass, and an unknown size passes until it is read", () => {
  assert.equal(usableShape(800, 600), true);
  assert.equal(usableShape(0, 0), true);
  assert.equal(usableShape(300, 600), false);
  assert.equal(usableShape(1000, 200), false);
  assert.equal(usableShape(2000, 400), false);
  assert.equal(usableShape(400, 1300), false);
});

test("only public https addresses are fetched", () => {
  assert.equal(isPublicHttpsUrl("https://upload.wikimedia.org/a.png"), true);
  for (const bad of [
    "http://upload.wikimedia.org/a.png",
    "https://localhost/a.png",
    "https://foo.localhost/a.png",
    "https://127.0.0.1/a.png",
    "https://[::1]/a.png",
    "https://192.168.1.1/a.png",
    "https://user:pw@example.com/a.png",
    "https://intranet/a.png",
    "file:///etc/passwd",
    "nonsense",
    undefined,
  ])
    assert.equal(isPublicHttpsUrl(bad), false, String(bad));
});

// ---- fake responses
const reply = (body, { status = 200, type, url } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: {
    get: (name) => (name.toLowerCase() === "content-type" ? type : null),
  },
  arrayBuffer: async () =>
    Uint8Array.from(Buffer.isBuffer(body) ? body : Buffer.from(body)).buffer,
  json: async () => JSON.parse(String(body)),
  text: async () => String(body),
});

test("a download needs a public https url, an image content type and matching bytes", async () => {
  const bytes = jpeg(800, 600);
  const ok = async () => reply(bytes, { type: "image/jpeg" });
  const got = await downloadImage(ok, "https://x.example.com/a.jpg");
  assert.equal(got.mediaType, "image/jpeg");
  assert.equal(got.width, 800);
  assert.equal(got.height, 600);
  assert.ok(Buffer.isBuffer(got.bytes));
  const seen = [];
  await downloadImage(async (url, init) => {
    seen.push([url, init.headers["User-Agent"]]);
    return reply(bytes, { type: "image/jpeg" });
  }, "https://x.example.com/a.jpg");
  assert.deepEqual(seen, [["https://x.example.com/a.jpg", PICTURE_USER_AGENT]]);
  // Content type and bytes must agree.
  assert.equal(
    await downloadImage(
      async () => reply(bytes, { type: "image/png" }),
      "https://x.example.com/a.jpg",
    ),
    null,
  );
  assert.equal(
    await downloadImage(
      async () => reply("<svg/>", { type: "image/jpeg" }),
      "https://x.example.com/a.jpg",
    ),
    null,
  );
  assert.equal(
    await downloadImage(
      async () => reply("<svg/>", { type: "image/svg+xml" }),
      "https://x.example.com/a.svg",
    ),
    null,
  );
  assert.equal(
    await downloadImage(
      async () => reply(bytes, { type: "image/gif" }),
      "https://x.example.com/a.gif",
    ),
    null,
  );
  assert.equal(await downloadImage(ok, "http://x.example.com/a.jpg"), null);
  assert.equal(await downloadImage(ok, "https://127.0.0.1/a.jpg"), null);
  // A redirect that ended somewhere private is refused.
  assert.equal(
    await downloadImage(
      async () =>
        reply(bytes, { type: "image/jpeg", url: "https://10.0.0.1/a.jpg" }),
      "https://x.example.com/a.jpg",
    ),
    null,
  );
  assert.equal(
    await downloadImage(
      async () => reply(bytes, { type: "image/jpeg", status: 404 }),
      "https://x.example.com/a.jpg",
    ),
    null,
  );
  assert.equal(
    await downloadImage(async () => {
      throw new Error("down");
    }, "https://x.example.com/a.jpg"),
    null,
  );
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(
    await downloadImage(ok, "https://x.example.com/a.jpg", {
      signal: aborted.signal,
    }),
    null,
  );
});

test("a download over 1.5 MB is refused, by its declared size or its real size", async () => {
  const big = Buffer.concat([png(800, 600), Buffer.alloc(1_500_000)]);
  assert.equal(
    await downloadImage(
      async () => reply(big, { type: "image/png" }),
      "https://x.example.com/a.png",
    ),
    null,
  );
  const declared = reply(png(800, 600), { type: "image/png" });
  const get = declared.headers.get;
  declared.headers.get = (name) =>
    name.toLowerCase() === "content-length" ? "9999999" : get(name);
  assert.equal(
    await downloadImage(async () => declared, "https://x.example.com/a.png"),
    null,
  );
});

// ---- Commons
const page = (over = {}, info = {}) => ({
  title: "File:Rack.jpg",
  index: 1,
  imageinfo: [
    {
      thumburl: "https://upload.wikimedia.org/thumb/Rack.jpg",
      thumbwidth: 1024,
      thumbheight: 683,
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Rack.jpg",
      extmetadata: {
        LicenseShortName: { value: "CC BY-SA 4.0" },
        Artist: { value: '<a href="x">Ann &amp; Bo</a>' },
      },
      ...info,
    },
  ],
  ...over,
});

test("the Commons search url asks for bitmap files with details and a 1024 thumbnail", () => {
  const url = new URL(commonsSearchUrl("server rack"));
  assert.equal(
    url.origin + url.pathname,
    "https://commons.wikimedia.org/w/api.php",
  );
  assert.equal(
    url.searchParams.get("gsrsearch"),
    "server rack filetype:bitmap",
  );
  assert.equal(url.searchParams.get("iiurlwidth"), "1024");
  assert.equal(url.searchParams.get("gsrnamespace"), "6");
});

test("Commons results keep free licences and sensible shapes, best match first, with a credit", () => {
  const body = {
    query: {
      pages: [
        page({ title: "File:Second.jpg", index: 2 }),
        page({ title: "File:First.jpg", index: 1 }),
        page(
          { title: "File:NonFree.jpg", index: 3 },
          {
            extmetadata: { LicenseShortName: { value: "All rights reserved" } },
          },
        ),
        page({ title: "File:NoLicence.jpg", index: 4 }, { extmetadata: {} }),
        page(
          { title: "File:Tiny.jpg", index: 5 },
          { thumbwidth: 200, thumbheight: 100 },
        ),
        page(
          { title: "File:Wide.jpg", index: 6 },
          { thumbwidth: 1024, thumbheight: 200 },
        ),
        page({ title: "File:NoThumb.jpg", index: 7 }, { thumburl: "" }),
        page(
          { title: "File:PD.jpg", index: 8 },
          { extmetadata: { LicenseShortName: { value: "Public domain" } } },
        ),
        { title: "File:NoInfo.jpg", index: 9 },
      ],
    },
  };
  const found = candidatesFromCommons(body);
  assert.deepEqual(
    found.map((c) => c.title),
    ["First.jpg", "Second.jpg", "PD.jpg"],
  );
  assert.equal(found[0].author, "Ann & Bo");
  assert.equal(
    commonsCredit(found[0]),
    "Ann & Bo, CC BY-SA 4.0, via Wikimedia Commons",
  );
  assert.equal(commonsCredit({ licence: "CC0" }), "CC0, via Wikimedia Commons");
  assert.ok(
    commonsCredit({ author: "x".repeat(500), licence: "CC0" }).length <= 240,
  );
  assert.deepEqual(candidatesFromCommons(null), []);
  assert.deepEqual(candidatesFromCommons({ query: {} }), []);
  // An older object-shaped pages map is read too.
  assert.equal(
    candidatesFromCommons({ query: { pages: { 1: page() } } }).length,
    1,
  );
});

test("a Commons author's escaped entity is decoded once, not twice", () => {
  const [item] = candidatesFromCommons({
    query: {
      pages: [
        page(
          {},
          {
            extmetadata: {
              LicenseShortName: { value: "CC0" },
              Artist: { value: "R&amp;lt;D &amp;amp; Co" },
            },
          },
        ),
      ],
    },
  });
  assert.equal(item.author, "R&lt;D &amp; Co");
});

test("findCommonsImages searches, downloads and credits, and never throws", async () => {
  const jpg = jpeg(1024, 683);
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(String(url));
    assert.equal(init.headers["User-Agent"], PICTURE_USER_AGENT);
    if (String(url).startsWith("https://commons.wikimedia.org/"))
      return reply(JSON.stringify({ query: { pages: [page()] } }), {
        type: "application/json",
      });
    return reply(jpg, { type: "image/jpeg" });
  };
  const found = await findCommonsImages({
    fetch: fetchImpl,
    query: "server rack",
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].source, "commons");
  assert.equal(
    found[0].credit,
    "Ann & Bo, CC BY-SA 4.0, via Wikimedia Commons",
  );
  assert.equal(found[0].width, 1024);
  assert.equal(
    found[0].pageUrl,
    "https://commons.wikimedia.org/wiki/File:Rack.jpg",
  );
  assert.equal(urls.length, 2);
  assert.deepEqual(
    await findCommonsImages({ fetch: fetchImpl, query: "  " }),
    [],
  );
  assert.deepEqual(
    await findCommonsImages({
      fetch: async () => {
        throw new Error("offline");
      },
      query: "x",
    }),
    [],
  );
  assert.deepEqual(
    await findCommonsImages({
      fetch: async () => reply("nope", { status: 503 }),
      query: "x",
    }),
    [],
  );
  assert.deepEqual(
    await findCommonsImages({
      fetch: async () => reply("not json", { type: "application/json" }),
      query: "x",
    }),
    [],
  );
  // A downloaded file whose real shape is unusable is dropped.
  assert.deepEqual(
    await findCommonsImages({
      fetch: async (url) =>
        String(url).startsWith("https://commons.")
          ? reply(JSON.stringify({ query: { pages: [page()] } }), {
              type: "application/json",
            })
          : reply(jpeg(100, 100), { type: "image/jpeg" }),
      query: "x",
    }),
    [],
  );
});

// ---- Parallel
const toolReply = (payload) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
  });
const results = [
  {
    title: "Rack",
    image_url: "https://img.example.com/rack.jpg",
    source_page_url: "https://example.com/rack",
    width: 1200,
    height: 800,
  },
];

test("tool replies are read from plain JSON-RPC and from event streams", () => {
  assert.deepEqual(parseToolReply(toolReply({ results })), {
    payload: { results },
  });
  const stream = `event: message\ndata: ${toolReply({ results })}\n\n`;
  assert.deepEqual(parseToolReply(stream), { payload: { results } });
  // The last readable event wins; a broken one is skipped.
  assert.deepEqual(
    parseToolReply(`data: ${toolReply({ results })}\ndata: {oops\n`),
    { payload: { results } },
  );
  assert.deepEqual(
    parseToolReply(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "rate limit hit" },
      }),
    ),
    { error: "rate limit hit" },
  );
  assert.deepEqual(
    parseToolReply(
      JSON.stringify({
        result: { isError: true, content: [{ type: "text", text: "bad" }] },
      }),
    ),
    { error: "bad" },
  );
  assert.deepEqual(parseToolReply("garbage"), {});
  assert.deepEqual(parseToolReply(""), {});
  assert.deepEqual(parseToolReply("null"), {});
  assert.deepEqual(
    parseToolReply(
      JSON.stringify({
        result: { content: [{ type: "text", text: "not json" }] },
      }),
    ),
    {},
  );
});

test("image results keep https links only, with their sizes", () => {
  assert.deepEqual(
    imagesFromPayload({
      results: [
        ...results,
        { image_url: "http://a.example.com/x.jpg" },
        { image_url: "https://u:p@a.example.com/x.jpg" },
        { image_url: "nonsense" },
        {},
      ],
    }),
    [
      {
        title: "Rack",
        imageUrl: "https://img.example.com/rack.jpg",
        pageUrl: "https://example.com/rack",
        width: 1200,
        height: 800,
      },
    ],
  );
  assert.deepEqual(imagesFromPayload(null), []);
});

test("limit signals are 429, 402 and limit wording only", () => {
  assert.equal(isLimitSignal({ status: 429 }), true);
  assert.equal(isLimitSignal({ status: 402 }), true);
  assert.equal(
    isLimitSignal({ text: "You've hit the free-tier rate limit" }),
    true,
  );
  assert.equal(isLimitSignal({ text: "quota used" }), true);
  assert.equal(isLimitSignal({ status: 500, text: "timeout exceeded" }), false);
  assert.equal(isLimitSignal(), false);
});

function parallel({ responses, now = () => 0, readKey = async () => "" }) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const next = responses.shift();
    sent.push({ url, init, body: JSON.parse(init.body) });
    return typeof next === "function" ? next() : next;
  };
  return {
    sent,
    search: createParallelImageSearch({ fetch: fetchImpl, now, readKey }),
  };
}

test("Parallel image search sends one tools/call and reads the results", async () => {
  const { sent, search } = parallel({
    responses: [reply(toolReply({ results }), { type: "application/json" })],
  });
  const found = await search({
    objective: "a rack",
    queries: ["server rack", " "],
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].imageUrl, "https://img.example.com/rack.jpg");
  const [{ url, init, body }] = sent;
  assert.equal(url, PARALLEL_MCP_URL);
  assert.equal(init.method, "POST");
  assert.equal(init.headers.accept, "application/json, text/event-stream");
  assert.equal(init.headers.Authorization, undefined);
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.method, "tools/call");
  assert.equal(body.params.name, "image_search");
  assert.equal(body.params.arguments.objective, "a rack");
  assert.deepEqual(body.params.arguments.search_queries, ["server rack"]);
  assert.match(body.params.arguments.session_id, /^[a-f0-9]{32}$/);
  // No queries: nothing is sent.
  assert.deepEqual(await search({ queries: [] }), []);
  assert.equal(sent.length, 1);
});

test("a usable key goes in the Authorization header, never the url", async () => {
  const key = "k".repeat(24);
  const { sent, search } = parallel({
    responses: [reply(toolReply({ results }))],
    readKey: async () => key,
  });
  await search({ objective: "o", queries: ["q"] });
  assert.equal(sent[0].init.headers.Authorization, `Bearer ${key}`);
  assert.ok(!sent[0].url.includes(key));
  // Anything that is not key-shaped is ignored.
  const odd = parallel({
    responses: [reply(toolReply({ results }))],
    readKey: async () => "two words and a newline\n",
  });
  await odd.search({ objective: "o", queries: ["q"] });
  assert.equal(odd.sent[0].init.headers.Authorization, undefined);
});

test("a rejected key is dropped for ten minutes and the anonymous endpoint answers", async () => {
  let at = 0;
  const key = "k".repeat(24);
  const { sent, search } = parallel({
    now: () => at,
    readKey: async () => key,
    responses: [
      reply("denied", { status: 401 }),
      reply(toolReply({ results })),
      reply(toolReply({ results })),
      reply(toolReply({ results })),
    ],
  });
  assert.equal((await search({ queries: ["q"] })).length, 1);
  assert.equal(sent.length, 2);
  assert.ok(sent[0].init.headers.Authorization);
  assert.equal(sent[1].init.headers.Authorization, undefined);
  // Within the cool-down the key is not tried.
  at = COOLDOWN_MS - 1;
  await search({ queries: ["q"] });
  assert.equal(sent[2].init.headers.Authorization, undefined);
  // After it, the key is tried again.
  at = COOLDOWN_MS + 1;
  await search({ queries: ["q"] });
  assert.ok(sent[3].init.headers.Authorization);
});

test("a limit reply pauses Parallel for ten minutes, then it is tried again", async () => {
  let at = 1000;
  const { sent, search } = parallel({
    now: () => at,
    responses: [
      reply("slow down", { status: 429 }),
      reply(toolReply({ results })),
    ],
  });
  assert.deepEqual(await search({ queries: ["q"] }), []);
  assert.equal(sent.length, 1);
  assert.equal(search.state().blocked, true);
  at += COOLDOWN_MS - 1;
  assert.deepEqual(await search({ queries: ["q"] }), []);
  assert.equal(sent.length, 1, "no call while paused");
  at += 2;
  assert.equal((await search({ queries: ["q"] })).length, 1);
  assert.equal(sent.length, 2);
});

test("limit wording in a tool error also pauses it, and ordinary failures do not", async () => {
  let at = 0;
  const limited = parallel({
    now: () => at,
    responses: [
      reply(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32000, message: "free-tier rate limit" },
        }),
      ),
    ],
  });
  assert.deepEqual(await limited.search({ queries: ["q"] }), []);
  assert.equal(limited.search.state().blocked, true);
  const plain = parallel({
    responses: [
      reply("oops", { status: 500 }),
      () => {
        throw new Error("offline");
      },
      reply("garbage"),
    ],
  });
  for (let i = 0; i < 3; i++)
    assert.deepEqual(await plain.search({ queries: ["q"] }), []);
  assert.equal(plain.search.state().blocked, false);
  assert.equal(plain.sent.length, 3);
});

test("an aborted search sends nothing", async () => {
  const stop = new AbortController();
  stop.abort();
  const { sent, search } = parallel({
    responses: [reply(toolReply({ results }))],
  });
  assert.deepEqual(await search({ queries: ["q"], signal: stop.signal }), []);
  assert.equal(sent.length, 0);
});

test("the keychain key is read from the study item and checked for shape", async () => {
  const calls = [];
  const exec = (file, args, options, done) => {
    calls.push([file, args]);
    done(null, `${"a".repeat(30)}\n`);
  };
  assert.equal(await readParallelKey({ execFile: exec }), "a".repeat(30));
  assert.deepEqual(calls[0], [
    "/usr/bin/security",
    ["find-generic-password", "-s", "study-parallel-api-key", "-w"],
  ]);
  assert.equal(
    await readParallelKey({
      execFile: (f, a, o, done) =>
        done(Object.assign(new Error("x"), { code: 44 })),
    }),
    "",
  );
  assert.equal(
    await readParallelKey({
      execFile: (f, a, o, done) => done(null, "has spaces in it\n"),
    }),
    "",
  );
  assert.equal(
    await readParallelKey({
      execFile: () => {
        throw new Error("no security tool");
      },
    }),
    "",
  );
});

// ---- web + commons together
function world({
  web = [],
  commons = [],
  imageFor = () => jpeg(1000, 700),
} = {}) {
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.startsWith("https://commons.wikimedia.org/"))
      return reply(JSON.stringify({ query: { pages: commons } }), {
        type: "application/json",
      });
    return reply(imageFor(u), { type: "image/jpeg" });
  };
  const searchImages = async () => web;
  return { fetchImpl, searchImages, fetched };
}
const link = (n, over = {}) => ({
  title: `Web ${n}`,
  imageUrl: `https://img${n}.example.com/a.jpg`,
  pageUrl: `https://site${n}.example.com/p`,
  width: 1200,
  height: 800,
  ...over,
});

test("web candidates skip watermarked hosts, odd shapes and bad downloads", async () => {
  const { fetchImpl, searchImages, fetched } = world({
    web: [
      link(1),
      link(2, { imageUrl: "https://media.gettyimages.com/a.jpg" }),
      link(3, { pageUrl: "https://www.shutterstock.com/p" }),
      link(4, { width: 100, height: 100 }),
      link(5),
    ],
    imageFor: (u) =>
      u.includes("img5") ? Buffer.from("<html>") : jpeg(1000, 700),
  });
  const found = await findWebImages({
    fetch: fetchImpl,
    searchImages,
    query: "rack",
    shows: "a rack",
  });
  assert.deepEqual(
    found.map((c) => c.title),
    ["Web 1"],
  );
  assert.equal(found[0].source, "web");
  assert.equal(found[0].credit, undefined);
  assert.ok(
    !fetched.some((u) => u.includes("gettyimages") || u.includes("img4")),
  );
});

test("the web search objective is for a slide in a narrated class and asks for no watermark", async () => {
  let seen;
  await findWebImages({
    fetch: async () => reply("", { status: 404 }),
    searchImages: async (options) => ((seen = options), []),
    query: " server rack ",
    shows: "A rack in a data centre.",
  });
  assert.deepEqual(seen.queries, ["server rack"]);
  assert.match(seen.objective, /slide in a narrated class/);
  assert.match(seen.objective, /A rack in a data centre\./);
  assert.match(seen.objective, /no watermark/);
  assert.match(seen.objective, /Not a shop or catalogue picture/);
  assert.match(seen.objective, /no person whose face can be seen/);
});

test("web candidates skip shop listings by host, page, path and title, before any download", async () => {
  const { fetchImpl, searchImages, fetched } = world({
    web: [
      link(1, { imageUrl: "https://m.media-amazon.com/images/I/a.jpg" }),
      link(2, { pageUrl: "https://www.ebay.com/itm/123" }),
      link(3, { imageUrl: "https://cdn.shopify.com/s/files/1/products/a.jpg" }),
      link(4, { title: "Kitchen timer 2Pack, free shipping" }),
      link(5),
    ],
  });
  const found = await findWebImages({
    fetch: fetchImpl,
    searchImages,
    query: "kitchen timer",
    shows: "a kitchen timer",
  });
  assert.deepEqual(
    found.map((c) => c.title),
    ["Web 5"],
  );
  assert.ok(
    !fetched.some((u) => /amazon|shopify|img2\.|img4\./u.test(u)),
    fetched.join(" "),
  );
});

test("a search that throws gives no web candidates", async () => {
  assert.deepEqual(
    await findWebImages({
      fetch: async () => reply(""),
      searchImages: async () => {
        throw new Error("down");
      },
      query: "x",
    }),
    [],
  );
  assert.deepEqual(await findWebImages({ query: "x" }), []);
});

test("a web result is a Commons file by its file page or its Commons upload path", () => {
  assert.equal(
    commonsFileTitle(
      "https://img.example.com/a.jpg",
      "https://commons.wikimedia.org/wiki/File:Inchworm_(31332999280).jpg",
    ),
    "File:Inchworm (31332999280).jpg",
  );
  assert.equal(
    commonsFileTitle(
      "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/inch%20worm.jpg/1024px-inch%20worm.jpg",
      "https://example.com/p",
    ),
    "File:Inch worm.jpg",
  );
  assert.equal(
    commonsFileTitle(
      "https://upload.wikimedia.org/wikipedia/commons/a/ab/Tree.jpg",
      "",
    ),
    "File:Tree.jpg",
  );
  // Another wiki's own file, a plain site, a broken escape: not Commons.
  assert.equal(
    commonsFileTitle(
      "https://upload.wikimedia.org/wikipedia/en/a/ab/Logo.png",
      "https://en.wikipedia.org/wiki/File:Logo.png",
    ),
    null,
  );
  assert.equal(commonsFileTitle("https://x.example.com/a.jpg", ""), null);
  assert.equal(
    commonsFileTitle("", "https://commons.wikimedia.org/wiki/File:%E0%A4"),
    null,
  );
  assert.equal(
    commonsFileTitle("", "http://commons.wikimedia.org/wiki/File:A.jpg"),
    null,
  );
});

test("the Commons licence lookup asks for the named files' licence and author", () => {
  const url = new URL(commonsLicencesUrl(["File:A b.jpg", "File:C.jpg"]));
  assert.equal(
    url.origin + url.pathname,
    "https://commons.wikimedia.org/w/api.php",
  );
  assert.equal(url.searchParams.get("titles"), "File:A b.jpg|File:C.jpg");
  assert.equal(url.searchParams.get("prop"), "imageinfo");
  assert.equal(url.searchParams.get("iiprop"), "extmetadata");
  assert.equal(
    url.searchParams.get("iiextmetadatafilter"),
    "LicenseShortName|Artist",
  );
});

/** A Commons licence reply for named files: [title, licence?, artist?]. */
const licenceReply = (files, normalized = []) =>
  reply(
    JSON.stringify({
      query: {
        normalized,
        pages: files.map(([title, licence, artist]) => ({
          title,
          imageinfo: [
            {
              extmetadata: {
                ...(licence ? { LicenseShortName: { value: licence } } : {}),
                ...(artist ? { Artist: { value: artist } } : {}),
              },
            },
          ],
        })),
      },
    }),
    { type: "application/json" },
  );

test("Commons licences keep only free ones, map Commons' spelling back and fail as null", async () => {
  const seen = [];
  const found = await commonsLicences({
    fetch: async (url, init) => {
      seen.push({ url: String(url), init });
      return licenceReply(
        [
          ["File:Free one.jpg", "CC BY 2.0", '<a href="x">Ann</a>'],
          ["File:Closed.jpg", "All rights reserved"],
          ["File:Bare.jpg"],
        ],
        [{ from: "File:Free_one.jpg", to: "File:Free one.jpg" }],
      );
    },
    titles: ["File:Free_one.jpg", "File:Closed.jpg", "File:Bare.jpg"],
  });
  assert.deepEqual(
    [...found],
    [["File:Free_one.jpg", { licence: "CC BY 2.0", author: "Ann" }]],
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.headers["User-Agent"], PICTURE_USER_AGENT);
  assert.equal(seen[0].init.redirect, "error");
  assert.equal(
    await commonsLicences({
      fetch: async () => reply("", { status: 500 }),
      titles: ["File:A.jpg"],
    }),
    null,
  );
  assert.equal(
    await commonsLicences({
      fetch: async () => {
        throw new Error("down");
      },
      titles: ["File:A.jpg"],
    }),
    null,
  );
  assert.deepEqual([...(await commonsLicences({ titles: [] }))], []);
});

test("a Commons file found by the web search carries its credit, and one without a free licence is dropped", async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.startsWith("https://commons.wikimedia.org/w/api.php"))
      return licenceReply([
        ["File:Inchworm (1).jpg", "CC BY 2.0", "Katja Schulz"],
        ["File:Closed.jpg", "Copyrighted"],
      ]);
    return reply(jpeg(1000, 700), { type: "image/jpeg" });
  };
  const found = await findWebImages({
    fetch: fetchImpl,
    searchImages: async () => [
      link(1, {
        title: "File:Inchworm (1).jpg - Wikimedia Commons",
        imageUrl:
          "https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/Inchworm_(1).jpg/1280px-Inchworm_(1).jpg",
        pageUrl: "https://commons.wikimedia.org/wiki/File:Inchworm_(1).jpg",
      }),
      link(2, {
        imageUrl:
          "https://upload.wikimedia.org/wikipedia/commons/2/2b/Closed.jpg",
      }),
      link(3),
    ],
    query: "inchworm",
    shows: "an inchworm",
  });
  assert.deepEqual(
    found.map((c) => [c.title, c.source, c.credit]),
    [
      [
        "File:Inchworm (1).jpg - Wikimedia Commons",
        "commons",
        "Katja Schulz, CC BY 2.0, via Wikimedia Commons",
      ],
      ["Web 3", "web", undefined],
    ],
  );
  const lookups = fetched.filter((u) => u.includes("/w/api.php"));
  assert.equal(lookups.length, 1);
  assert.equal(
    new URL(lookups[0]).searchParams.get("titles"),
    "File:Inchworm (1).jpg|File:Closed.jpg",
  );
});

test("Commons files found by the web search are dropped when their licence cannot be read", async () => {
  const found = await findWebImages({
    fetch: async (url) =>
      String(url).includes("/w/api.php")
        ? reply("", { status: 503 })
        : reply(jpeg(1000, 700), { type: "image/jpeg" }),
    searchImages: async () => [
      link(1, {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/1/1a/A.jpg",
      }),
      link(2),
    ],
    query: "q",
  });
  assert.deepEqual(
    found.map((c) => c.title),
    ["Web 2"],
  );
});

test("Freepik is a watermarked host", () => {
  assert.ok(isWatermarkedSource("https://img.freepik.com/free-photo/a.jpg"));
  assert.ok(
    isWatermarkedSource("https://static.vecteezy.com/system/resources/a.jpg"),
  );
  assert.ok(isWatermarkedSource("", "https://www.freepik.com/free-photo/a"));
});

test("Commons fills up the choice only when the web gives fewer than two", async () => {
  const commons = [
    page({ title: "File:C1.jpg", index: 1 }),
    page({ title: "File:C2.jpg", index: 2 }),
  ];
  const none = world({ web: [], commons });
  const a = await findCandidates({
    fetch: none.fetchImpl,
    searchImages: none.searchImages,
    query: "rack",
    shows: "s",
  });
  assert.deepEqual(
    a.map((c) => c.source),
    ["commons", "commons"],
  );
  const one = world({ web: [link(1)], commons });
  const b = await findCandidates({
    fetch: one.fetchImpl,
    searchImages: one.searchImages,
    query: "rack",
    shows: "s",
  });
  assert.deepEqual(
    b.map((c) => c.source),
    ["web", "commons", "commons"],
  );
  const two = world({ web: [link(1), link(2)], commons });
  const c = await findCandidates({
    fetch: two.fetchImpl,
    searchImages: two.searchImages,
    query: "rack",
    shows: "s",
  });
  assert.deepEqual(
    c.map((x) => x.source),
    ["web", "web"],
  );
  assert.ok(!two.fetched.some((u) => u.startsWith("https://commons.")));
  // Never more than the cap.
  const many = world({ web: Array.from({ length: 9 }, (_, i) => link(i + 1)) });
  const d = await findCandidates({
    fetch: many.fetchImpl,
    searchImages: many.searchImages,
    query: "rack",
    shows: "s",
  });
  assert.equal(d.length, 6);
});

test("no search function means Commons alone (a paused Parallel still leaves Commons)", async () => {
  const w = world({ commons: [page()] });
  const found = await findCandidates({
    fetch: w.fetchImpl,
    searchImages: async () => [],
    query: "rack",
    shows: "s",
  });
  assert.deepEqual(
    found.map((c) => c.source),
    ["commons"],
  );
});

// ---- SSRF: names, addresses and redirects
const redirect = (location, status = 302) => ({
  ok: false,
  status,
  headers: { get: (n) => (n.toLowerCase() === "location" ? location : null) },
});
const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("hosts that are local by name are refused, trailing dots and odd forms included", () => {
  for (const bad of [
    "https://localhost./a.png",
    "https://foo.localhost./a.png",
    "https://LOCALHOST../a.png",
    "https://printer.local./a.png",
    "https://db.internal./a.png",
    "https://host.lan/a.png",
    "https://router.home.arpa/a.png",
    "https://2130706433/a.png",
    "https://0x7f.1/a.png",
    "https://127.1/a.png",
    "https://[::ffff:127.0.0.1]/a.png",
    "https://[::ffff:7f00:1]/a.png",
    "https://[fe80::1]/a.png",
    "https://10.0.0.1./a.png",
    "https://metadata.google.internal/a.png",
  ])
    assert.equal(isPublicHttpsUrl(bad), false, bad);
  assert.equal(isPublicHttpsUrl("https://upload.wikimedia.org./a.png"), true);
});

test("only routable addresses count as public, IPv4-mapped forms included", () => {
  for (const bad of [
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "::ffff:100.64.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "not an address",
  ])
    assert.equal(isPublicAddress(bad), false, bad);
  for (const good of [
    "93.184.216.34",
    "8.8.8.8",
    "172.32.0.1",
    "100.128.0.1",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ])
    assert.equal(isPublicAddress(good), true, good);
});

test("a host that resolves to a private address is never requested", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.5",
    "169.254.169.254",
    "100.64.1.1",
    "::1",
    "fd00::1",
    "::ffff:192.168.1.1",
  ]) {
    let fetched = 0;
    const got = await downloadImage(
      async () => {
        fetched++;
        return reply(jpeg(800, 600), { type: "image/jpeg" });
      },
      "https://sneaky.example.com/a.jpg",
      {
        lookup: async () => [
          { address, family: address.includes(":") ? 6 : 4 },
        ],
      },
    );
    assert.equal(got, null, address);
    assert.equal(fetched, 0, address);
  }
  // One bad address among good ones, an empty answer and a failed lookup all refuse.
  for (const lookup of [
    async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ],
    async () => [],
    async () => {
      throw new Error("ENOTFOUND");
    },
  ])
    assert.equal(
      await downloadImage(
        async () => reply(jpeg(800, 600), { type: "image/jpeg" }),
        "https://x.example.com/a.jpg",
        { lookup },
      ),
      null,
    );
  const asked = [];
  await downloadImage(
    async () => reply(jpeg(800, 600), { type: "image/jpeg" }),
    "https://x.example.com/a.jpg",
    {
      lookup: async (host, options) => {
        asked.push([host, options.all]);
        return [{ address: "93.184.216.34", family: 4 }];
      },
    },
  );
  assert.deepEqual(asked, [["x.example.com", true]]);
});

test("redirects are followed by hand, each target checked before it is requested", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.redirect]);
    if (url === "https://a.example.com/start") return redirect("/moved"); // relative Location
    if (url === "https://a.example.com/moved")
      return redirect("https://cdn.example.org/real.jpg", 301);
    return reply(jpeg(800, 600), { type: "image/jpeg" });
  };
  const got = await downloadImage(fetchImpl, "https://a.example.com/start", {
    lookup: publicLookup,
  });
  assert.equal(got.mediaType, "image/jpeg");
  assert.deepEqual(
    seen.map(([url]) => url),
    [
      "https://a.example.com/start",
      "https://a.example.com/moved",
      "https://cdn.example.org/real.jpg",
    ],
  );
  assert.ok(seen.every(([, mode]) => mode === "manual"));
});

test("a redirect to a local or private target is never requested", async () => {
  for (const target of [
    "http://127.0.0.1:8080/api/execute",
    "http://169.254.169.254/latest/meta-data/",
    "https://127.0.0.1/a.jpg",
    "https://localhost./a.jpg",
    "https://[::ffff:127.0.0.1]/a.jpg",
    "file:///etc/passwd",
    "//10.0.0.1/a.jpg",
  ]) {
    const seen = [];
    const got = await downloadImage(
      async (url) => {
        seen.push(url);
        return url === "https://a.example.com/start"
          ? redirect(target)
          : reply(jpeg(800, 600), { type: "image/jpeg" });
      },
      "https://a.example.com/start",
      { lookup: publicLookup },
    );
    assert.equal(got, null, target);
    assert.deepEqual(seen, ["https://a.example.com/start"], target);
  }
  // A redirect to a public name that resolves privately is refused too.
  const seen = [];
  const got = await downloadImage(
    async (url) => {
      seen.push(url);
      return redirect("https://rebind.example.net/a.jpg");
    },
    "https://a.example.com/start",
    {
      lookup: async (host) => [
        {
          address: host === "a.example.com" ? "93.184.216.34" : "127.0.0.1",
          family: 4,
        },
      ],
    },
  );
  assert.equal(got, null);
  assert.deepEqual(seen, ["https://a.example.com/start"]);
});

test("redirects are capped, and a redirect with no Location fails", async () => {
  assert.equal(MAX_REDIRECTS, 3);
  let n = 0;
  const loop = async () => {
    n++;
    return redirect(`https://a.example.com/${n}`);
  };
  assert.equal(
    await downloadImage(loop, "https://a.example.com/0", {
      lookup: publicLookup,
    }),
    null,
  );
  assert.equal(n, MAX_REDIRECTS + 1);
  // Exactly MAX_REDIRECTS hops is still fine.
  let hops = 0;
  const three = async () =>
    hops++ < MAX_REDIRECTS
      ? redirect(`https://a.example.com/${hops}`)
      : reply(jpeg(800, 600), { type: "image/jpeg" });
  assert.ok(
    await downloadImage(three, "https://a.example.com/0", {
      lookup: publicLookup,
    }),
  );
  assert.equal(
    await downloadImage(async () => redirect(null), "https://a.example.com/0", {
      lookup: publicLookup,
    }),
    null,
  );
});

// ---- sizes sent to Claude
test("candidates are small: 1.5 MB each, 4000 px, and 4 MB in all", async () => {
  assert.equal(MAX_IMAGE_BYTES, 1_500_000);
  assert.equal(MAX_DIMENSION, 4000);
  assert.ok(MAX_TOTAL_BYTES <= 4_000_000);
  assert.equal(imageInfo(jpeg(4001, 3000)), null);
  assert.ok(imageInfo(jpeg(4000, 3000)));
  const just = Buffer.concat([
    png(800, 600),
    Buffer.alloc(MAX_IMAGE_BYTES - 100),
  ]);
  assert.ok(
    await downloadImage(
      async () => reply(just, { type: "image/png" }),
      "https://x.example.com/a.png",
    ),
  );
  const over = Buffer.concat([png(800, 600), Buffer.alloc(MAX_IMAGE_BYTES)]);
  assert.equal(
    await downloadImage(
      async () => reply(over, { type: "image/png" }),
      "https://x.example.com/a.png",
    ),
    null,
  );
  const item = (n) => ({ bytes: Buffer.alloc(n) });
  const kept = capTotalBytes([
    item(1_500_000),
    item(1_500_000),
    item(1_500_000),
    item(100),
    item(1_000_000),
  ]);
  assert.deepEqual(
    kept.map((i) => i.bytes.length),
    [1_500_000, 1_500_000, 100],
  );
});

test("Commons asks for 1024 px thumbnails", () => {
  assert.equal(
    new URL(commonsSearchUrl("x")).searchParams.get("iiurlwidth"),
    "1024",
  );
});

test("a credit cut at its limit never ends in half an emoji", () => {
  const author = `${"a".repeat(118)}😀 tail`;
  const [item] = candidatesFromCommons({
    query: {
      pages: [
        page(
          {},
          {
            extmetadata: {
              Artist: { value: author },
              LicenseShortName: { value: "CC BY 4.0" },
            },
          },
        ),
      ],
    },
  });
  assert.ok(item);
  assert.doesNotMatch(item.author, /[\ud800-\udbff](?![\udc00-\udfff])/u);
  assert.doesNotMatch(
    commonsCredit(item),
    /[\ud800-\udbff](?![\udc00-\udfff])/u,
  );
});

test("isPublicAddress rejects every IANA special-purpose range, including embeddings", () => {
  const blocked = [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.5",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:10.0.0.1",
    "::ffff:127.0.0.1",
    "::ffff:0:10.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b::a00:1",
    "64:ff9b:1::1",
    "64:ff9b:1:ffff::1",
    "100::1",
    "2001::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2001:1::1",
    "2001:db8::1",
    "2002:7f00:1::1",
    "2002:a00:1::1",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "febf::1",
    "ff02::1",
    "5f00::1",
    "3fff::1",
  ];
  for (const address of blocked)
    assert.equal(isPublicAddress(address), false, address);
  for (const address of [
    "93.184.216.34",
    "8.8.8.8",
    "192.88.98.1",
    "2606:4700:4700::1111",
    "64:ff9b::808:808",
    "2002:808:808::1",
    "2001:4860:4860::8888",
  ])
    assert.equal(isPublicAddress(address), true, address);
});

test("the default download connects only through a lookup that vets the address itself", async () => {
  let calls = 0;
  // The pre-check sees a public address; the connect-time lookup (a rebind) sees a private one.
  const lookup = async () => {
    calls++;
    return [{ address: calls === 1 ? "93.184.216.34" : "10.0.0.5", family: 4 }];
  };
  const image = await downloadImage(
    globalThis.fetch,
    "https://rebind.example.com/a.png",
    { lookup, timeoutMs: 5000 },
  );
  assert.equal(image, null);
  assert.ok(
    calls >= 2,
    "the connection resolved the host again and refused it",
  );
  // The pinned fetch itself refuses without ever opening a socket.
  const pinned = createPinnedFetch({
    lookup: async () => [{ address: "169.254.169.254", family: 4 }],
  });
  await assert.rejects(pinned("https://metadata.example.com/x"), /non-public/u);
});

test("every redirect and rejected response has its body cancelled", async () => {
  const cancelled = [];
  const body = (name) => ({ cancel: async () => void cancelled.push(name) });
  const responses = [
    {
      status: 302,
      headers: new Headers({ location: "/b.png" }),
      body: body("redirect"),
    },
    {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "text/html" }),
      body: body("html"),
    },
  ];
  const fetchImpl = async () => responses.shift();
  assert.equal(
    await downloadImage(fetchImpl, "https://a.example.com/a.png"),
    null,
  );
  assert.deepEqual(cancelled, ["redirect", "html"]);
  const missing = [
    { status: 404, ok: false, headers: new Headers(), body: body("404") },
  ];
  assert.equal(
    await downloadImage(
      async () => missing.shift(),
      "https://a.example.com/a.png",
    ),
    null,
  );
  assert.ok(cancelled.includes("404"));
});

test("Commons and Parallel requests never follow a redirect", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), redirect: init?.redirect });
    return { ok: false, status: 500, text: async () => "" };
  };
  await findCommonsImages({ fetch: fetchImpl, query: "queue" });
  await createParallelImageSearch({
    fetch: fetchImpl,
    readKey: async () => "",
  })({
    objective: "queue",
    queries: ["queue"],
  });
  assert.ok(seen.length >= 2);
  for (const call of seen) assert.equal(call.redirect, "error", call.url);
});
