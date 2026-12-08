/**
 * The tutor's voice, drawn the way Interview Helper draws an interviewer's
 * (its electron/practiceCall/eleven/voiceLibrary.js and voiceCatalog.js, as
 * of 2026-12-08): one uniformly random draw over the eligible voices of the
 * ElevenLabs shared Voice Library's high-quality tier, never over the
 * account's own voices. A library voice is used unsaved, so nothing is ever
 * written to the account; the only requests are GETs.
 */
import { isRecord } from "./is-record.mjs";

const API = "https://api.elevenlabs.io";
export const SHARED_VOICES_URL = `${API}/v1/shared-voices`;
export const ACCOUNT_VOICES_URL = `${API}/v1/voices`;
/** The only tier drawn from: the voices ElevenLabs reviewed as studio quality. */
export const LIBRARY_TIER = "high_quality";
export const DRAW_ATTEMPTS = 24;
const PAGE_SIZE = 100;

const textOf = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase();

export function normalizeGender(value) {
  const text = textOf(value);
  if (!text) return "neutral";
  if (/non.?binary|neutral|androgyn|gender.?fluid/.test(text)) return "neutral";
  if (/f/.test(text)) return "female";
  if (/m/.test(text)) return "male";
  return "neutral";
}

// Words in a voice's name or description that say which gender it sounds.
// The library's gender label is the uploader's own and is sometimes wrong.
const FEMALE_CUES =
  /\b(female|feminine|woman|women|woman's|girl|girls|girly|lady|ladies|gal|madam|ma'am|she|her|hers|herself|mom|mum|mother|sister|wife|girlfriend|queen|princess|actress|diva)\b/u;
const MALE_CUES =
  /\b(male|masculine|man|men|man's|guy|guys|boy|boys|gentleman|gentlemen|sir|mister|he|him|his|himself|dad|father|brother|husband|boyfriend|king|prince|actor|dude|bro)\b/u;

/** True when a voice's own words (name, descriptive label, description) speak
 * only of the other gender. Words for both, or for neither, never count. */
export function contradictsGender(gender, ...texts) {
  const words = texts
    .map((item) =>
      String(item ?? "")
        .toLowerCase()
        .replace(/[’`]/gu, "'"),
    )
    .join(" \n ");
  const female = FEMALE_CUES.test(words);
  const male = MALE_CUES.test(words);
  if (gender === "male") return female && !male;
  if (gender === "female") return male && !female;
  return false;
}

const verifiedLanguagesOf = (voice) =>
  (Array.isArray(voice?.verified_languages) ? voice.verified_languages : [])
    .map((item) => (typeof item === "string" ? item : item?.language))
    .map(textOf)
    .filter(Boolean);

/** labels.language, else fine_tuning.language, else the first verified one. */
function languageOf(voice) {
  const explicit = textOf(voice?.language ?? voice?.labels?.language);
  if (explicit) return explicit;
  const tuned = textOf(voice?.fine_tuning?.language);
  if (tuned) return tuned;
  return verifiedLanguagesOf(voice)[0] ?? "";
}

/** English unless a language label says otherwise; any verified languages
 * must include English. */
function isEnglishVoice(voice) {
  const language = languageOf(voice);
  if (language && !language.startsWith("en")) return false;
  const verified = verifiedLanguagesOf(voice);
  return (
    verified.length === 0 || verified.some((item) => item.startsWith("en"))
  );
}

/** Standard price: no price multiplier at all, or one at or below 1. */
function isStandardPrice(voice) {
  const raw = voice?.rate;
  if (raw === null || raw === undefined || raw === "") return true;
  const rate = Number(raw);
  return !Number.isFinite(rate) || rate <= 1;
}

const useCasesOf = (voice) =>
  String(voice?.use_case ?? voice?.labels?.use_case ?? "")
    .split(",")
    .map(textOf)
    .filter(Boolean);

/** A voice id is letters, digits, "_" and "-" only: it goes into a URL path. */
export const isVoiceId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

/** One shared-voices row as `{ voiceId, gender, name }`, or null when it is
 * not a usable tutor voice. */
export function libraryVoice(voice) {
  if (!isRecord(voice)) return null;
  const voiceId = String(voice.voice_id ?? "").trim();
  if (!isVoiceId(voiceId) || !String(voice.public_owner_id ?? "").trim())
    return null;
  if (voice.is_added_by_user === true) return null;
  const label = voice.gender ?? voice.labels?.gender;
  if (!String(label ?? "").trim()) return null;
  if (!useCasesOf(voice).includes("conversational")) return null;
  if (!isEnglishVoice(voice)) return null;
  if (!isStandardPrice(voice)) return null;
  if (textOf(voice.category) !== LIBRARY_TIER) return null;
  const gender = normalizeGender(label);
  const name = String(voice.name ?? "");
  // A label the voice's own name or description contradicts is not trusted.
  if (
    contradictsGender(
      gender,
      name,
      voice.descriptive ?? voice.labels?.descriptive,
      voice.description ?? voice.labels?.description,
    )
  )
    return null;
  return { voiceId, gender, name };
}

/** The pick for random value `value` among `length` rows. */
function indexAt(value, length) {
  const number = Number(value);
  const clamped = Number.isFinite(number)
    ? Math.min(Math.max(number, 0), 0.999999)
    : 0;
  return Math.floor(clamped * length);
}

async function getJson(fetchImpl, url, key, signal) {
  const response = await fetchImpl(url, {
    method: "GET",
    headers: { "xi-api-key": key },
    ...(signal ? { signal } : {}),
  });
  if (!response?.ok) throw new Error("request failed");
  return response.json();
}

/**
 * ElevenLabs' built-in default voices (category "premade"). Some are also in
 * the shared library under the same name and another id, so a draw skips
 * these ids and names. Empty when the list cannot be read: the draw still
 * goes ahead (they are about one row in a thousand).
 */
export async function listBuiltInVoices({ fetch: fetchImpl, key, signal }) {
  try {
    const body = await getJson(fetchImpl, ACCOUNT_VOICES_URL, key, signal);
    const rows = (Array.isArray(body?.voices) ? body.voices : []).filter(
      (voice) => textOf(voice?.category) === "premade",
    );
    return {
      voiceIds: rows
        .map((v) => String(v?.voice_id ?? "").trim())
        .filter(Boolean),
      names: rows.map((v) => textOf(v?.name)).filter(Boolean),
    };
  } catch {
    return { voiceIds: [], names: [] };
  }
}

/**
 * Draws one voice uniformly from the eligible rows of the library's
 * high-quality tier (asked for in the request and checked again on the row
 * drawn), by rejection sampling over the index space T: i = floor(random *
 * T), page floor(i / pageSize), row i % pageSize. `gender` ("female" or
 * "male") keeps only that gender; `excludeVoiceIds` and `excludeNames` are
 * skipped. Returns `{ voiceId, gender, name }`, or undefined when the library
 * cannot be read or no eligible row turns up in `maxAttempts` tries. Pages
 * read are kept in `pageCache` for later draws.
 */
export async function drawVoice({
  fetch: fetchImpl,
  key,
  random = Math.random,
  gender = null,
  excludeVoiceIds = [],
  excludeNames = [],
  pageSize = PAGE_SIZE,
  maxAttempts = DRAW_ATTEMPTS,
  pageCache = new Map(),
  signal,
}) {
  const exclude = new Set(excludeVoiceIds.map((id) => String(id ?? "").trim()));
  const names = new Set(excludeNames.map(textOf).filter(Boolean));
  // A failed page is remembered for this draw only, so a later one tries again.
  const failed = new Set();
  const page = async (number) => {
    if (pageCache.has(number)) return pageCache.get(number);
    if (failed.has(number)) return undefined;
    const target = new URL(SHARED_VOICES_URL);
    target.searchParams.set("language", "en");
    target.searchParams.set("use_cases", "conversational");
    target.searchParams.set("category", LIBRARY_TIER);
    target.searchParams.set("page_size", String(pageSize));
    target.searchParams.set("page", String(number));
    try {
      const body = await getJson(fetchImpl, target.toString(), key, signal);
      const total = Number(body?.total_count);
      const found = {
        rows: Array.isArray(body?.voices) ? body.voices : [],
        total: Number.isFinite(total) ? total : null,
      };
      pageCache.set(number, found);
      return found;
    } catch {
      failed.add(number);
      return undefined;
    }
  };
  const first = await page(0);
  if (!first || first.total === null || !(first.total > 0)) return undefined;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const index = indexAt(random(), first.total);
    const data = await page(Math.floor(index / pageSize));
    if (!data) continue;
    const row = libraryVoice(data.rows[index % pageSize]);
    if (!row) continue;
    if (exclude.has(row.voiceId) || names.has(textOf(row.name))) continue;
    if (gender && row.gender !== gender) continue;
    return row;
  }
  return undefined;
}
