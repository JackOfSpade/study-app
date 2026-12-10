import { execFile as nodeExecFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { isIP } from "node:net";
import { isRecord } from "./is-record.mjs";

/**
 * Finding photo candidates for a class slide (docs/CLASSROOM.md, "Photos found
 * for the class"). Ported from Interview Helper's practice-call visuals and
 * Parallel search: the web first (Parallel's image search), topped up from
 * Wikimedia Commons when the web gives too few, every candidate downloaded and
 * checked from its own bytes. Everything takes an injected `fetch`, so tests
 * never touch the network, and a failed search is an empty list, never a throw.
 * Only words that came from the class deck leave the machine.
 */

export const COMMONS_API_URL = "https://commons.wikimedia.org/w/api.php";
export const PARALLEL_MCP_URL = "https://mcp.parallel.ai/mcp";
/** Generic client name: Wikimedia asks automated clients to identify themselves. */
export const PICTURE_USER_AGENT = "StudyApp/1.0 (study app; image search)";
export const PARALLEL_KEYCHAIN_SERVICE = "study-parallel-api-key";
export const MAX_CANDIDATES = 6;
export const THUMB_WIDTH = 1024;
/** One candidate's raw bytes: small enough that Claude takes it as sent (about 2 MB as base64). */
export const MAX_IMAGE_BYTES = 1_500_000;
/** The raw bytes of every candidate sent to one pick together. */
export const MAX_TOTAL_BYTES = 4_000_000;
/** A candidate's longest side; Claude shrinks anything past about 1568 px anyway. */
export const MAX_DIMENSION = 4000;
/** Redirects followed for one image; each target is checked before it is requested. */
export const MAX_REDIRECTS = 3;
export const COOLDOWN_MS = 10 * 60_000;
const SEARCH_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;
export const IMAGE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
/** Free licences found on Commons; anything else (unusual or missing) is skipped. */
const FREE_LICENCE =
  /public domain|^pd\b|cc0|cc[ -]?by|creative commons|gfdl|attribution/iu;
// Limit wording. Deliberately not a bare "exceeded", which also appears in unrelated timeouts.
const LIMIT_WORDS =
  /rate[\s_-]*limit|quota|too many requests|usage limit|limit (?:reached|exceeded)/iu;

/** Characters a saved deck refuses: controls, bidirectional overrides, lone surrogates. */
const UNSAFE_TEXT =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu;
/** Text cut to `max` characters without splitting a surrogate pair. */
export const safeSlice = (text, max) => {
  const cut = String(text ?? "").slice(0, max);
  return /[\ud800-\udbff]$/u.test(cut) ? cut.slice(0, -1) : cut;
};
const stripHtml = (value) =>
  String(value ?? "")
    .replace(UNSAFE_TEXT, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/&quot;/gu, '"')
    .replace(/&#0?39;/gu, "'")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    // Last, so "&amp;lt;" reads as the text "&lt;" and is not decoded twice.
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
const clip = (text, max) => {
  const value = String(text ?? "");
  return value.length > max ? `${safeSlice(value, max - 1).trimEnd()}…` : value;
};

// ---------------------------------------------------------------- filters

/** Stock libraries whose web copies are watermarked previews: never downloaded. */
export const WATERMARKED_HOSTS = Object.freeze([
  "alamy.com",
  "shutterstock.com",
  "gettyimages.com",
  "gettyimages.co.uk",
  "istockphoto.com",
  "stock.adobe.com",
  "ftcdn.net",
  "dreamstime.com",
  "depositphotos.com",
  "123rf.com",
  "bigstockphoto.com",
  "canstockphoto.com",
  "agefotostock.com",
  "superstock.com",
  "pond5.com",
  "vectorstock.com",
  "stockfresh.com",
  "featurepics.com",
  "fotosearch.com",
  "colourbox.com",
  "masterfile.com",
  "photoshelter.com",
  "science-photo-library.com",
  "sciencephoto.com",
  "mediastorehouse.com",
  "granger.com",
  "bridgemanimages.com",
  "pixtastock.com",
  "eyeem.com",
  "wallpaperflare.com",
  // Freepik's web copies carry its stamp, and many are AI-made, not photos.
  "freepik.com",
  "img.freepik.com",
  // Vecteezy's web copies of its photos carry its stamp across the image.
  "vecteezy.com",
]);
const hostOf = (value) => {
  try {
    return new URL(String(value ?? "")).hostname.toLowerCase();
  } catch {
    return "";
  }
};
/** True when an image is hosted on, or found on a page of, a watermarking stock library. */
export const isWatermarkedSource = (...urls) =>
  urls
    .map(hostOf)
    .some(
      (host) =>
        host &&
        WATERMARKED_HOSTS.some(
          (stock) => host === stock || host.endsWith(`.${stock}`),
        ),
    );

/**
 * Shops: a picture from these is a catalogue or listing shot of an item for
 * sale, never a photo of the thing in its place, so it is never downloaded.
 * The one list of them: hosts matched with their subdomains, shop names
 * matched under any country domain (amazon.de, ebay.co.uk), paths that only
 * shop pages use, and title wording only listings use; NOT_SHOP_HOSTS are
 * the exceptions to the host, name and path rules.
 */
export const SHOP_HOSTS = Object.freeze([
  "media-amazon.com",
  "images-amazon.com",
  "ssl-images-amazon.com",
  "amazon-adsystem.com",
  "ebayimg.com",
  "etsystatic.com",
  "walmartimages.com",
  "alicdn.com",
  "made-in-china.com",
  "dhgate.com",
  "temu.com",
  "kwcdn.com",
  "shein.com",
  "ltwebstatic.com",
  "wish.com",
  "wishpics.com",
  "target.com",
  "bestbuy.com",
  "bbystatic.com",
  "homedepot.com",
  "thdstatic.com",
  "lowes.com",
  "wayfair.com",
  "wfcdn.com",
  "overstock.com",
  "costco.com",
  "newegg.com",
  "neweggimages.com",
  "argos.co.uk",
  "currys.co.uk",
  "kohls.com",
  "macys.com",
  "staples.com",
  "officedepot.com",
  "banggood.com",
  "lazada.com",
  "shopee.com",
  "mlstatic.com",
  "rakuten.com",
  "flipkart.com",
  "flixcart.com",
  "zalando.com",
  "asos.com",
  "bol.com",
  "otto.de",
  "cdiscount.com",
  "idealo.de",
  "pricerunner.com",
  "shopping.google.com",
  "redbubble.com",
  "zazzle.com",
  "teepublic.com",
  "cafepress.com",
  // Shopify's image store: every file on it is a shop's.
  "cdn.shopify.com",
]);
/** Shop names matched under any country domain: amazon.com, amazon.co.uk, ebay.de. */
export const SHOP_NAMES = Object.freeze([
  "amazon",
  "ebay",
  "etsy",
  "walmart",
  "aliexpress",
  "alibaba",
  "mercadolibre",
  "mercadolivre",
  "ikea",
]);
/** Paths that only shop pages and shop image stores use. */
export const SHOP_PATHS = Object.freeze([
  // Amazon product pages, whatever the host.
  /\/dp\/[A-Z0-9]{10}(?:[/?]|$)/u,
  /\/gp\/product\//u,
  // eBay item pages.
  /\/itm\//u,
  // Etsy and similar listing pages.
  /\/listing\/\d/u,
  // Any shop's product pages, Shopify's included (/products/<handle>).
  /\/products?\/[^/]/iu,
]);
/**
 * Title wording that only a listing uses: a shop's domain or name, a price
 * with its cents ("$12.99", "£4,50"; "US $100 bill" is not a price), a pack
 * or piece count. "Amazon" alone is a river and a rainforest, so it is not.
 */
export const SHOP_TITLE =
  /\bamazon\.(?:com|co\.uk|de|fr|ca|in|it|es|com\.au|co\.jp)\b|\b(?:ebay|etsy|aliexpress|temu)\b|\bwalmart\.com\b|\bfor sale\b|\bbuy (?:now|online)\b|\badd to (?:cart|basket)\b|\bfree (?:shipping|delivery)\b|[$£€]\s?\d[\d,]*[.,]\d{2}(?!\d)|\b\d+\s?-?\s?(?:pack|pcs)\b/iu;
/**
 * Hosts that are never shops though a shop rule would match them: the shop
 * companies' own non-shop sites (Amazon Web Services' data-centre and
 * architecture pictures suit this app), matched with their subdomains, and
 * government, university and military sites (a NASA /products/ path is a
 * data product, not a listing). Each URL is judged alone, so an image from
 * one of these found on a shop page is still a shop listing.
 */
export const NOT_SHOP_HOSTS = Object.freeze([
  "aws.amazon.com",
  "developer.amazon.com",
  "developer.ebay.com",
  "developer.walmart.com",
  "corporate.walmart.com",
]);
const NOT_SHOP_SUFFIX =
  /\.(?:gov|edu|mil)(?:\.[a-z]{2})?$|\.(?:gc\.ca|ac\.[a-z]{2})$/u;
/** True when a host is on the not-a-shop list or a government, university or military site. */
export const isNotShopHost = (host) => {
  const name = String(host ?? "").toLowerCase();
  return (
    NOT_SHOP_SUFFIX.test(name) ||
    NOT_SHOP_HOSTS.some((site) => name === site || name.endsWith(`.${site}`))
  );
};
const SHOP_NAME_HOST = new RegExp(
  `(?:^|\\.)(?:${SHOP_NAMES.join("|")})\\.(?:com?|[a-z]{2})(?:\\.[a-z]{2})?$`,
  "u",
);
/** True when an image is hosted on, or found on a page of, a shop. */
export const isShopSource = (...urls) =>
  urls.some((value) => {
    let url;
    try {
      url = new URL(String(value ?? ""));
    } catch {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (!host || isNotShopHost(host)) return false;
    if (
      SHOP_NAME_HOST.test(host) ||
      SHOP_HOSTS.some((shop) => host === shop || host.endsWith(`.${shop}`))
    )
      return true;
    return SHOP_PATHS.some((pattern) => pattern.test(url.pathname));
  });
/** True when a search result's title reads as a shop listing. */
export const isShopTitle = (title) => SHOP_TITLE.test(String(title ?? ""));
/** A shop listing by where it came from or how it is titled: never a candidate. */
export const isShopListing = ({ imageUrl, pageUrl, title } = {}) =>
  isShopSource(imageUrl, pageUrl) || isShopTitle(title);

/** A sensible picture shape; unknown sizes (0) pass until the real size is read. */
export const usableShape = (width, height) =>
  !width ||
  !height ||
  (width >= 400 && height >= 250 && width / height <= 4 && height / width <= 3);

const LOCAL_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "localdomain",
  "lan",
  "home",
  "corp",
  "intranet",
  "private",
  "test",
  "invalid",
  "arpa",
];

/** An IPv6 address as 16 bytes, or null. Understands `::`, a dotted IPv4 tail and a zone id. */
function ipv6Bytes(value) {
  let text = String(value ?? "")
    .replace(/^\[|\]$/gu, "")
    .split("%")[0];
  if (isIP(text) !== 6) return null;
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/u);
  if (dotted) {
    const q = dotted[2].split(".").map(Number);
    text = `${dotted[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const [head, tail, extra] = text.split("::");
  if (extra !== undefined) return null;
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  if (fill < 0 || (tail === undefined && left.length !== 8)) return null;
  const groups = [...left, ...Array(fill).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) out.writeUInt16BE(parseInt(groups[i], 16), i * 2);
  return out;
}

/** True when an IPv4 address (four numbers) is a public, routable one. */
function publicIpv4([a, b, c]) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/**
 * True only for a public, routable IP address. Rejects loopback, private,
 * link-local, CGNAT, unique-local, multicast, unspecified and reserved
 * ranges, including their IPv4-mapped (`::ffff:a.b.c.d`), NAT64 and 6to4
 * IPv6 forms. Anything that is not an IP address is false.
 */
export function isPublicAddress(address) {
  const text = String(address ?? "").replace(/^\[|\]$/gu, "");
  const kind = isIP(text.split("%")[0]);
  if (kind === 4) return publicIpv4(text.split(".").map(Number));
  if (kind !== 6) return false;
  const b = ipv6Bytes(text);
  if (!b) return false;
  const zeros = (from, to) => b.subarray(from, to).every((x) => x === 0);
  // ::, ::1 and the deprecated IPv4-compatible ::a.b.c.d.
  if (zeros(0, 12)) return false;
  // IPv4-mapped ::ffff:a.b.c.d, and the IPv4-translated ::ffff:0:a.b.c.d.
  if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff)
    return publicIpv4([b[12], b[13], b[14], b[15]]);
  if (
    zeros(0, 8) &&
    b[8] === 0xff &&
    b[9] === 0xff &&
    b[10] === 0 &&
    b[11] === 0
  )
    return publicIpv4([b[12], b[13], b[14], b[15]]);
  // NAT64 64:ff9b::/96 carries an IPv4 address; so does 6to4 2002::/16.
  if (
    b[0] === 0 &&
    b[1] === 0x64 &&
    b[2] === 0xff &&
    b[3] === 0x9b &&
    zeros(4, 12)
  )
    return publicIpv4([b[12], b[13], b[14], b[15]]);
  if (b[0] === 0x20 && b[1] === 0x02)
    return publicIpv4([b[2], b[3], b[4], b[5]]);
  if ((b[0] & 0xfe) === 0xfc) return false; // unique-local fc00::/7
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return false; // link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return false; // site-local
  if (b[0] === 0xff) return false; // multicast
  if (b[0] === 0x01 && b[1] === 0 && zeros(2, 8)) return false; // discard 100::/64
  // NAT64 local-use 64:ff9b:1::/48.
  if (
    b[0] === 0 &&
    b[1] === 0x64 &&
    b[2] === 0xff &&
    b[3] === 0x9b &&
    b[4] === 0 &&
    b[5] === 1
  )
    return false;
  // IETF protocol assignments 2001::/23: Teredo 2001::/32, benchmarking, ORCHID.
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] <= 0x01) return false;
  if (b[0] === 0x5f && b[1] === 0x00) return false; // SRv6 SIDs 5f00::/16
  if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0) return false; // documentation 3fff::/20
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8)
    return false; // documentation
  return true;
}

/** True for an https URL that names a public host: never a local or literal-IP address. */
export function isPublicHttpsUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  // A trailing dot names the same host ("localhost." is localhost).
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "");
  if (!host || host.includes("..")) return false;
  if (isIP(host) !== 0 || host.includes(":")) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (LOCAL_SUFFIXES.includes(labels[labels.length - 1])) return false;
  // A final all-numeric label would be read as an IPv4 number.
  return !/^\d+$/u.test(labels[labels.length - 1]);
}

let defaultLookup = (host, options) => dnsLookup(host, options);
/** Replaces the host resolver (tests); returns the previous one. */
export function setDefaultLookup(fn) {
  const previous = defaultLookup;
  defaultLookup = typeof fn === "function" ? fn : previous;
  return previous;
}

/** True when every address `host` resolves to is public. Any failure is false. */
async function resolvesPublic(host, lookup) {
  try {
    const found = await (lookup ?? defaultLookup)(host, {
      all: true,
      verbatim: true,
    });
    const list = Array.isArray(found) ? found : found ? [found] : [];
    return (
      list.length > 0 &&
      list.every((entry) => isPublicAddress(entry?.address ?? entry))
    );
  } catch {
    return false;
  }
}

// ----------------------------------------------------------- image headers

const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16le = (b, o) => b[o] | (b[o + 1] << 8);
const u24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngSize(b) {
  if (b.length < 24 || PNG_SIGNATURE.some((byte, i) => b[i] !== byte))
    return null;
  // The first chunk of a PNG is its 13-byte IHDR.
  if (u32be(b, 8) !== 13 || b.toString("latin1", 12, 16) !== "IHDR")
    return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < b.length) {
    if (b[at] !== 0xff) return null;
    while (b[at] === 0xff && at + 1 < b.length) at++;
    const marker = b[at];
    at++;
    // Standalone markers carry no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // End of image or start of scan before any frame header: no size.
    if (marker === 0xd9 || marker === 0xda || marker === 0x00) return null;
    if (at + 2 > b.length) return null;
    const length = u16be(b, at);
    if (length < 2) return null;
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (frame) {
      if (length < 8 || at + 7 > b.length) return null;
      return { height: u16be(b, at + 3), width: u16be(b, at + 5) };
    }
    at += length;
  }
  return null;
}

function webpSize(b) {
  if (
    b.length < 25 ||
    b.toString("latin1", 0, 4) !== "RIFF" ||
    b.toString("latin1", 8, 12) !== "WEBP"
  )
    return null;
  const kind = b.toString("latin1", 12, 16);
  const data = 20;
  if (kind === "VP8 ") {
    if (b.length < data + 10) return null;
    // Keyframe start code, then 14-bit width and height.
    if (b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a)
      return null;
    return {
      width: u16le(b, data + 6) & 0x3fff,
      height: u16le(b, data + 8) & 0x3fff,
    };
  }
  if (kind === "VP8L") {
    if (b[data] !== 0x2f) return null;
    return {
      width: 1 + (b[data + 1] | ((b[data + 2] & 0x3f) << 8)),
      height:
        1 +
        ((b[data + 2] >> 6) |
          (b[data + 3] << 2) |
          ((b[data + 4] & 0x0f) << 10)),
    };
  }
  if (kind === "VP8X") {
    if (b.length < data + 10) return null;
    return { width: 1 + u24le(b, data + 4), height: 1 + u24le(b, data + 7) };
  }
  return null;
}

/**
 * The real type and size of an image, read from its own bytes: `{mediaType,
 * width, height}`, or null when the bytes are not a whole-enough jpeg, png or
 * webp header or the size is zero or past MAX_DIMENSION. Never throws.
 */
export function imageInfo(bytes) {
  try {
    const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? []);
    const found =
      (pngSize(b) && { mediaType: "image/png", ...pngSize(b) }) ||
      (jpegSize(b) && { mediaType: "image/jpeg", ...jpegSize(b) }) ||
      (webpSize(b) && { mediaType: "image/webp", ...webpSize(b) });
    if (!found) return null;
    const ok = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_DIMENSION;
    return ok(found.width) && ok(found.height) ? found : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------- downloading

/** Lets go of a response body that will not be read (redirects, rejects). Never throws. */
function drain(response) {
  try {
    const done = response?.body?.cancel?.();
    if (done && typeof done.catch === "function") done.catch(() => {});
  } catch {
    /* already locked or closed */
  }
}

/**
 * A fetch-like function whose connection uses the SAME vetted resolution as
 * the address check: the host is resolved inside the socket's own lookup, any
 * non-public address refuses the connection, and only a vetted address is
 * handed to the socket (TLS servername stays the hostname). Never follows
 * redirects; the caller handles them hop by hop.
 */
export function createPinnedFetch({ lookup } = {}) {
  const vetted = (host, options, done) => {
    const wantAll = !!options?.all;
    Promise.resolve()
      .then(() =>
        (lookup ?? defaultLookup)(host, { all: true, verbatim: true }),
      )
      .then((found) => {
        const list = (Array.isArray(found) ? found : found ? [found] : []).map(
          (entry) =>
            typeof entry === "string"
              ? { address: entry, family: isIP(entry) }
              : { address: entry?.address, family: entry?.family },
        );
        if (
          !list.length ||
          !list.every((entry) => isPublicAddress(entry.address))
        )
          throw new Error("Refused: the host resolves to a non-public address");
        const fixed = list.map((entry) => ({
          address: entry.address,
          family: entry.family || isIP(entry.address),
        }));
        if (wantAll) done(null, fixed);
        else done(null, fixed[0].address, fixed[0].family);
      })
      .catch((error) => done(error));
  };
  return (target, init = {}) =>
    new Promise((resolve, reject) => {
      const url = new URL(String(target));
      if (url.protocol !== "https:") {
        reject(new Error("Only https is fetched"));
        return;
      }
      const req = httpsRequest(
        url,
        {
          method: "GET",
          headers: init.headers,
          lookup: vetted,
          servername: url.hostname,
          signal: init.signal,
        },
        (res) => {
          const headers = new Map(
            Object.entries(res.headers).map(([k, v]) => [
              k.toLowerCase(),
              Array.isArray(v) ? v.join(", ") : String(v),
            ]),
          );
          const status = res.statusCode || 0;
          const web = Readable.toWeb(res);
          resolve({
            status,
            ok: status >= 200 && status < 300,
            url: url.href,
            headers: {
              get: (name) => headers.get(String(name).toLowerCase()) ?? null,
            },
            body: web,
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
}

async function readCapped(response, max) {
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  const reader = response.body?.getReader?.();
  if (!reader) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > max ? null : bytes;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

/** Runs `run(signal)` under the caller's abort and a timeout; null on any failure. */
async function guarded({ signal, timeoutMs }, run) {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener?.("abort", abort, { once: true });
  const timer = setTimeout(abort, Math.max(1, Number(timeoutMs) || 1));
  try {
    return await run(controller.signal);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", abort);
  }
}

/**
 * Downloads one image: `{mediaType, bytes, width, height}` or null. The URL
 * must be public https; the content type AND the bytes must both say jpeg,
 * png or webp, the file is at most MAX_IMAGE_BYTES, and its size is read from
 * its own header. Never throws.
 */
export async function downloadImage(
  fetchImpl,
  url,
  { signal, timeoutMs = DOWNLOAD_TIMEOUT_MS, lookup } = {},
) {
  if (typeof fetchImpl !== "function" || !isPublicHttpsUrl(url)) return null;
  // The real network fetch is replaced by one that connects only to the
  // addresses it vets itself; injected fetches (tests) are used as given.
  const send =
    fetchImpl === globalThis.fetch ? createPinnedFetch({ lookup }) : fetchImpl;
  return guarded({ signal, timeoutMs }, async (abortSignal) => {
    let current = String(url);
    let response;
    // Redirects are followed by hand: every target is checked, by name and by
    // the addresses it resolves to, before anything is requested from it.
    for (let hop = 0; ; hop++) {
      if (!isPublicHttpsUrl(current)) return null;
      if (!(await resolvesPublic(new URL(current).hostname, lookup)))
        return null;
      response = await send(current, {
        headers: { "User-Agent": PICTURE_USER_AGENT, Accept: "image/*" },
        redirect: "manual",
        signal: abortSignal,
      });
      const status = Number(response?.status) || 0;
      if (
        response?.type === "opaqueredirect" ||
        (status >= 300 && status < 400)
      ) {
        drain(response);
        if (hop >= MAX_REDIRECTS) return null;
        const location = response?.headers?.get?.("location");
        if (!location) return null;
        try {
          current = new URL(String(location), current).href;
        } catch {
          return null;
        }
        continue;
      }
      break;
    }
    const rejected = () => {
      drain(response);
      return null;
    };
    if (!response?.ok) return rejected();
    // Whatever answered must still be a public https address.
    if (typeof response.url === "string" && response.url !== "") {
      if (!isPublicHttpsUrl(response.url)) return rejected();
    }
    const declared = String(response.headers?.get?.("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!IMAGE_TYPES.includes(declared)) return rejected();
    const bytes = await readCapped(response, MAX_IMAGE_BYTES);
    if (!bytes || bytes.length === 0) return rejected();
    const info = imageInfo(bytes);
    if (!info || info.mediaType !== declared) return null;
    return {
      mediaType: info.mediaType,
      bytes,
      width: info.width,
      height: info.height,
    };
  });
}

/** The candidates in order, kept while their raw bytes together stay within `max`. */
export function capTotalBytes(candidates, max = MAX_TOTAL_BYTES) {
  let total = 0;
  return candidates.filter((item) => {
    const size = item?.bytes?.length ?? 0;
    if (total + size > max) return false;
    total += size;
    return true;
  });
}

// ------------------------------------------------------------ Commons

/** The query URL for a Commons file search with image details. */
export function commonsSearchUrl(
  query,
  { limit = 12, width = THUMB_WIDTH } = {},
) {
  const url = new URL(COMMONS_API_URL);
  const params = {
    action: "query",
    format: "json",
    formatversion: "2",
    origin: "*",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: String(limit),
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
    iiurlwidth: String(width),
    iiextmetadatafilter: "LicenseShortName|Artist|ImageDescription|ObjectName",
  };
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  return url.toString();
}

/** Commons search results as usable candidates, best match first: a free licence, a raster thumbnail, a sensible size. */
export function candidatesFromCommons(body) {
  const raw = body?.query?.pages;
  const pages = Array.isArray(raw) ? raw : Object.values(raw ?? {});
  return pages
    .slice()
    .sort((a, b) => (Number(a?.index) || 0) - (Number(b?.index) || 0))
    .map((page) => {
      const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
      if (!info?.thumburl) return null;
      const meta = info.extmetadata || {};
      const licence = stripHtml(meta.LicenseShortName?.value);
      if (!licence || !FREE_LICENCE.test(licence)) return null;
      const width = Number(info.thumbwidth) || 0;
      const height = Number(info.thumbheight) || 0;
      if (!width || !height || !usableShape(width, height)) return null;
      const author = clip(stripHtml(meta.Artist?.value), 120);
      return {
        title: clip(String(page.title ?? "").replace(/^File:/u, ""), 200),
        url: info.thumburl,
        pageUrl: info.descriptionurl || "",
        width,
        height,
        licence: clip(licence, 80),
        author,
      };
    })
    .filter(Boolean);
}

/** The Commons credit line a licence asks for. */
export const commonsCredit = ({ author, licence }) =>
  clip(`${author ? `${author}, ` : ""}${licence}, via Wikimedia Commons`, 240);

/**
 * The Commons file a web result is, as its title ("File:Name.jpg"), or null:
 * a file page on commons.wikimedia.org, or an image on upload.wikimedia.org
 * under /wikipedia/commons/ (a thumbnail included). Files of other wikis
 * (/wikipedia/en/...) are not Commons files and stay plain web results.
 */
export function commonsFileTitle(imageUrl, pageUrl) {
  const read = (value) => {
    try {
      return new URL(String(value ?? ""));
    } catch {
      return null;
    }
  };
  const name = (raw) => {
    let text;
    try {
      text = decodeURIComponent(raw);
    } catch {
      return null;
    }
    text = text.replace(/_/gu, " ").trim();
    if (!text || /[|#<>[\]{}\n]/u.test(text)) return null;
    return `File:${text[0].toUpperCase()}${text.slice(1)}`;
  };
  const page = read(pageUrl);
  if (
    page?.protocol === "https:" &&
    page.hostname === "commons.wikimedia.org"
  ) {
    const match = /^\/wiki\/File:(.+)$/u.exec(page.pathname);
    if (match) return name(match[1]);
  }
  const image = read(imageUrl);
  if (
    image?.protocol === "https:" &&
    image.hostname === "upload.wikimedia.org"
  ) {
    const match =
      /^\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/u.exec(
        image.pathname,
      );
    if (match) return name(match[1]);
  }
  return null;
}

/** The query URL for the licence and author of named Commons files. */
export function commonsLicencesUrl(titles) {
  const url = new URL(COMMONS_API_URL);
  const params = {
    action: "query",
    format: "json",
    formatversion: "2",
    origin: "*",
    titles: titles.join("|"),
    prop: "imageinfo",
    iiprop: "extmetadata",
    iiextmetadatafilter: "LicenseShortName|Artist",
  };
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  return url.toString();
}

/**
 * The free licence and author of each named Commons file, as a Map from the
 * asked title to {licence, author}; a file with no free licence (or none
 * given) is missing from it. null when the lookup fails. Never throws.
 */
export async function commonsLicences({
  fetch: fetchImpl = globalThis.fetch,
  titles,
  signal,
} = {}) {
  const asked = [...new Set(Array.isArray(titles) ? titles : [])].slice(0, 20);
  if (!asked.length || typeof fetchImpl !== "function") return new Map();
  return guarded(
    { signal, timeoutMs: SEARCH_TIMEOUT_MS },
    async (abortSignal) => {
      const response = await fetchImpl(commonsLicencesUrl(asked), {
        headers: {
          "User-Agent": PICTURE_USER_AGENT,
          Accept: "application/json",
        },
        redirect: "error",
        signal: abortSignal,
      });
      if (!response?.ok) return null;
      const body = await response.json();
      // Commons answers under its own spelling of a title; map it back.
      const renamed = new Map();
      for (const entry of Array.isArray(body?.query?.normalized)
        ? body.query.normalized
        : [])
        if (typeof entry?.from === "string" && typeof entry?.to === "string")
          renamed.set(entry.to, entry.from);
      const raw = body?.query?.pages;
      const pages = Array.isArray(raw) ? raw : Object.values(raw ?? {});
      const found = new Map();
      for (const page of pages) {
        const title = String(page?.title ?? "");
        const key = asked.includes(title) ? title : renamed.get(title);
        if (!key || !asked.includes(key)) continue;
        const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
        const meta = info?.extmetadata || {};
        const licence = stripHtml(meta.LicenseShortName?.value);
        if (!licence || !FREE_LICENCE.test(licence)) continue;
        found.set(key, {
          licence: clip(licence, 80),
          author: clip(stripHtml(meta.Artist?.value), 120),
        });
      }
      return found;
    },
  );
}

/** Up to `count` downloaded Commons candidates for `query`; [] when the search fails. Never throws. */
export async function findCommonsImages({
  fetch: fetchImpl = globalThis.fetch,
  query,
  signal,
  count = MAX_CANDIDATES,
  lookup,
} = {}) {
  const words = String(query ?? "").trim();
  if (!words || count < 1 || typeof fetchImpl !== "function") return [];
  const found = await guarded(
    { signal, timeoutMs: SEARCH_TIMEOUT_MS },
    async (abortSignal) => {
      const response = await fetchImpl(commonsSearchUrl(words), {
        headers: {
          "User-Agent": PICTURE_USER_AGENT,
          Accept: "application/json",
        },
        redirect: "error",
        signal: abortSignal,
      });
      if (!response?.ok) return null;
      return candidatesFromCommons(await response.json()).slice(0, count);
    },
  );
  if (!found) return [];
  const loaded = await Promise.all(
    found.map(async (item) => {
      const image = await downloadImage(fetchImpl, item.url, {
        signal,
        lookup,
      });
      if (!image || !usableShape(image.width, image.height)) return null;
      return {
        title: item.title,
        source: "commons",
        pageUrl: item.pageUrl,
        credit: commonsCredit(item),
        ...image,
      };
    }),
  );
  return loaded.filter(Boolean);
}

// ------------------------------------------------------------ web (Parallel)

// A real key is one printable token; anything else is never put in a header.
const validKey = (text) => (/^[\x21-\x7e]{16,200}$/u.test(text) ? text : "");

/** The optional Parallel key from the login keychain, or '' (anonymous). Never throws. */
export function readParallelKey({ execFile = nodeExecFile } = {}) {
  return new Promise((resolve) => {
    try {
      const returned = execFile(
        "/usr/bin/security",
        ["find-generic-password", "-s", PARALLEL_KEYCHAIN_SERVICE, "-w"],
        { timeout: 10_000, encoding: "utf8" },
        (error, stdout) =>
          resolve(error ? "" : validKey(String(stdout ?? "").trim())),
      );
      if (returned && typeof returned.then === "function")
        returned.then(
          (out) => resolve(validKey(String(out?.stdout ?? out ?? "").trim())),
          () => resolve(""),
        );
    } catch {
      resolve("");
    }
  });
}

/** True when a reply says Parallel itself is limiting: HTTP 429 or 402, or limit wording. */
export const isLimitSignal = ({ status = 0, text = "" } = {}) =>
  status === 429 ||
  status === 402 ||
  LIMIT_WORDS.test(String(text ?? "").slice(0, 2000));

/**
 * The tool result's JSON ({payload}) or a tool-level failure's text ({error})
 * from a plain JSON-RPC reply or a server-sent-event stream; {} when unusable.
 */
export function parseToolReply(text) {
  let message = null;
  try {
    message = JSON.parse(text);
  } catch {
    const events = String(text ?? "")
      .split("\n")
      .filter((line) => line.startsWith("data:"));
    for (let i = events.length - 1; i >= 0 && !message; i--) {
      try {
        message = JSON.parse(events[i].slice(5).trim());
      } catch {
        /* try the previous event */
      }
    }
  }
  if (!isRecord(message)) return {};
  if (message.error)
    return { error: String(message.error?.message ?? "error") };
  const result = message.result;
  if (!isRecord(result)) return {};
  const body = (Array.isArray(result.content) ? result.content : [])
    .map((part) => String(part?.text ?? ""))
    .join("");
  if (result.isError === true) return { error: body || "error" };
  try {
    return { payload: JSON.parse(body) };
  } catch {
    return {};
  }
}

/** Image results as links: [{title, imageUrl, pageUrl, width, height}], https only. */
export function imagesFromPayload(payload) {
  const found = [];
  for (const result of Array.isArray(payload?.results) ? payload.results : []) {
    let image;
    try {
      image = new URL(String(result?.image_url ?? ""));
    } catch {
      continue;
    }
    if (image.protocol !== "https:" || image.username || image.password)
      continue;
    found.push({
      title: clip(String(result?.title ?? "").trim(), 200),
      imageUrl: image.href,
      pageUrl: String(result?.source_page_url ?? ""),
      width: Number(result?.width) || 0,
      height: Number(result?.height) || 0,
    });
  }
  return found;
}

/**
 * Parallel's image search over its free keyless MCP endpoint (one JSON-RPC
 * `tools/call`, no handshake). An optional key (keychain) goes in the
 * Authorization header, never the URL. A limit reply (429, 402 or limit
 * wording) pauses searching for ten minutes; a rejected key (401 or 403) is
 * dropped for ten minutes and the anonymous endpoint used. Returns an async
 * `({objective, queries, signal}) => images[]` that never throws.
 */
export function createParallelImageSearch({
  fetch: fetchImpl = globalThis.fetch,
  readKey = readParallelKey,
  now = Date.now,
  timeoutMs = SEARCH_TIMEOUT_MS,
} = {}) {
  let blockedUntil = 0;
  let keyRejectedUntil = 0;
  // Parallel uses this id for its free-tier limiting: one per run, never derived from the user.
  const sessionId = randomBytes(16).toString("hex");
  let id = 0;

  const post = async (key, args, signal) => {
    const response = await fetchImpl(PARALLEL_MCP_URL, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "User-Agent": PICTURE_USER_AGENT,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: {
          name: "image_search",
          arguments: { ...args, session_id: sessionId },
        },
      }),
    });
    const text = await Promise.resolve(response?.text?.()).catch(() => "");
    return { status: Number(response?.status) || 0, ok: !!response?.ok, text };
  };

  const search = async ({ objective, queries = [], signal } = {}) => {
    const search_queries = (Array.isArray(queries) ? queries : [])
      .map((item) =>
        String(item ?? "")
          .trim()
          .slice(0, 200),
      )
      .filter(Boolean)
      .slice(0, 3);
    if (!search_queries.length || typeof fetchImpl !== "function") return [];
    if (signal?.aborted || now() < blockedUntil) return [];
    const args = {
      objective: String(objective ?? "").slice(0, 1000),
      search_queries,
    };
    const result = await guarded({ signal, timeoutMs }, async (abortSignal) => {
      const key =
        now() < keyRejectedUntil
          ? ""
          : validKey(String((await readKey()) ?? ""));
      let reply = await post(key, args, abortSignal);
      if (key && (reply.status === 401 || reply.status === 403)) {
        keyRejectedUntil = Math.max(keyRejectedUntil, now() + COOLDOWN_MS);
        reply = await post("", args, abortSignal);
      }
      if (!reply.ok) {
        if (isLimitSignal(reply))
          blockedUntil = Math.max(blockedUntil, now() + COOLDOWN_MS);
        return null;
      }
      const { payload, error } = parseToolReply(reply.text);
      if (error !== undefined) {
        if (isLimitSignal({ text: error }))
          blockedUntil = Math.max(blockedUntil, now() + COOLDOWN_MS);
        return null;
      }
      return payload ?? null;
    });
    return result ? imagesFromPayload(result) : [];
  };
  search.state = (at = now()) => ({
    blocked: at < blockedUntil,
    keyRejected: at < keyRejectedUntil,
  });
  return search;
}

/** Up to `count` downloaded web candidates; sizes checked as soon as they are known. Never throws. */
export async function findWebImages({
  fetch: fetchImpl = globalThis.fetch,
  searchImages,
  query,
  shows,
  signal,
  count = MAX_CANDIDATES,
  lookup,
} = {}) {
  const words = String(query ?? "").trim();
  if (
    typeof searchImages !== "function" ||
    typeof fetchImpl !== "function" ||
    !words ||
    count < 1
  )
    return [];
  let found = [];
  try {
    found = await searchImages({
      objective: `A clear, real photograph for a slide in a narrated class for learners: ${String(shows ?? "").trim()} It must have no watermark of any kind: not a stock-photo preview, no logo stamp, no text overlay, not a collage. Not a shop or catalogue picture of a product for sale, and no person whose face can be seen.`,
      queries: [words],
      signal,
    });
  } catch {
    return [];
  }
  const usable = (Array.isArray(found) ? found : [])
    .filter(
      (item) =>
        item?.imageUrl &&
        usableShape(item.width, item.height) &&
        !isWatermarkedSource(item.imageUrl, item.pageUrl) &&
        !isShopListing(item),
    )
    .slice(0, count + 2);
  // A Commons file reached through the web search keeps its licence's
  // credit, as one from the Commons search does; one whose licence is not
  // free, or cannot be read, is dropped.
  const files = usable.map((item) =>
    commonsFileTitle(item.imageUrl, item.pageUrl),
  );
  const [licences, ...images] = await Promise.all([
    files.some(Boolean)
      ? commonsLicences({
          fetch: fetchImpl,
          titles: files.filter(Boolean),
          signal,
        })
      : new Map(),
    ...usable.map((item) =>
      downloadImage(fetchImpl, item.imageUrl, { signal, lookup }),
    ),
  ]);
  const loaded = usable.map((item, i) => {
    const image = images[i];
    const credited = files[i] ? licences?.get(files[i]) : undefined;
    if (files[i] && !credited) return null;
    if (!image || !usableShape(image.width, image.height)) return null;
    return {
      title: String(item.title ?? ""),
      source: credited ? "commons" : "web",
      pageUrl: item.pageUrl || "",
      ...(credited ? { credit: commonsCredit(credited) } : {}),
      ...image,
    };
  });
  return loaded.filter(Boolean).slice(0, count);
}

/**
 * Candidates for one photo: the web first, Commons filling up when the web
 * gives fewer than two. At most `count` in all, web ones first.
 */
export async function findCandidates({
  fetch: fetchImpl = globalThis.fetch,
  searchImages,
  query,
  shows,
  signal,
  count = MAX_CANDIDATES,
  lookup,
} = {}) {
  const web = await findWebImages({
    fetch: fetchImpl,
    searchImages,
    query,
    shows,
    signal,
    count,
    lookup,
  });
  const commons =
    web.length >= 2 || signal?.aborted
      ? []
      : await findCommonsImages({
          fetch: fetchImpl,
          query,
          signal,
          count: count - web.length,
          lookup,
        });
  return [...web, ...commons];
}
