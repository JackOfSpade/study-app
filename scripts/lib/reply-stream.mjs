// Incremental reader for the live tutor's reply: whole spoken sentences with the control tags that sat in them.
//
// The tutor writes plain sentences with inline XML-like tags (docs/LIVE_TUTOR_PLAN.md, "What the tutor writes").
// Speech starts from the first sentence, so a sentence is handed on the moment it is known to be complete, and
// each tag is reported with the place it sat in the sentence so it can fire when playback reaches that place.
//
// The reader is a state machine that takes one UTF-16 unit at a time and never looks at where a delta ended.
// That is what makes the result the same however the reply was cut into deltas. It uses no Node API: the browser
// may import it as well as the bridge.

/** Every tag the tutor may write. `board` and `slide` have a body (BODY_TAGS). */
export const TAG_NAMES = Object.freeze([
  "show",
  "hide",
  "covered",
  "practice",
  "exchange",
  "check",
  "verdict",
  "mark",
  "board",
  "wait",
  "continue",
  "end-class",
  "slide",
]);

/** The longest known tag held while its ">" has not arrived (a mark quoting a line of text fits well inside). */
export const TAG_MAX = 600;
/**
 * The longest run held for something that opened like a tag but has no known name. Short, because "a <b" in
 * ordinary text opens like a tag and everything held is speech the learner would lose.
 */
export const UNKNOWN_TAG_MAX = 80;
/** The longest board body kept. A longer one is swallowed to its closing tag and reported, never spoken. */
export const BOARD_BODY_MAX = 20000;
/**
 * The longest slide body kept. Well above what a slide may ask for (SLIDE_LIMITS.bodyMax of live-tutor.mjs), so a
 * request that is merely too long reaches interpretTag and the tutor is told why; only a runaway is swallowed.
 */
export const SLIDE_BODY_MAX = 4000;
/** The tags written with a body, `<name …>body</name>`, and the longest body kept for each. */
export const BODY_TAGS = Object.freeze({
  board: BOARD_BODY_MAX,
  slide: SLIDE_BODY_MAX,
});
/** Reported raw text is cut to this length: it goes back to the tutor in a turn note. */
export const RAW_MAX = 200;

const TAG_SHAPE =
  /^<([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z][A-Za-z0-9_-]*\s*=\s*"[^"]*")*)\s*(\/?)>$/;
const ATTRIBUTE = /([A-Za-z][A-Za-z0-9_-]*)\s*=\s*"([^"]*)"/g;
const TAG_NAME_PREFIX = /^<\/?([A-Za-z][A-Za-z0-9-]*)/;
const ENTITIES = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
// The end of a sentence: closing punctuation, then any quote or bracket that closes with it.
const SENTENCE_END = /([.?!…]+)(["'”’)\]]*)$/;
// Words whose full stop does not end a sentence even before a capital ("Dr. Chen", "e.g. Python").
const ABBREVIATIONS = new Set([
  "e.g",
  "i.e",
  "a.k.a",
  "vs",
  "cf",
  "approx",
  "fig",
  "eq",
  "mr",
  "mrs",
  "ms",
  "dr",
  "prof",
]);
// Tags that close what was just said. Written after a finished sentence they belong to that sentence's end, so
// they count only once it has been spoken; every other tag opens what comes next.
const CLOSING_TAGS = new Set([
  "covered",
  "verdict",
  "wait",
  "continue",
  "end-class",
]);
// Punctuation that closes up to the word before it ("here <show/>." is "here.").
const CLOSES_UP = /[.?!…,;:]/;
const WHITESPACE = /\s/;
const LOWERCASE = /\p{Ll}/u;
const HAS_WORD = /[\p{L}\p{N}]/u;

/** @param {unknown} name */
export const isTagName = (name) =>
  typeof name === "string" && TAG_NAMES.includes(name);

const decodeEntities = (value) =>
  value.replace(/&(quot|amp|lt|gt|apos);/g, (_, name) => ENTITIES[name]);

const clip = (raw) =>
  raw.length > RAW_MAX ? `${raw.slice(0, RAW_MAX)}…` : raw;

/**
 * Reads one complete opening tag, `<name attr="value" .../>` or `<name attr="value" ...>`.
 * Names are lower-cased; values are double-quoted and may use the five XML entities; the first of a repeated
 * attribute wins. Returns null for anything else, including a name outside TAG_NAMES.
 * @param {string} raw
 * @returns {{ name: string, attrs: Record<string, string>, selfClosing: boolean } | null}
 */
export function parseTag(raw) {
  const match = TAG_SHAPE.exec(String(raw ?? "").trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  if (!isTagName(name)) return null;
  /** @type {Record<string, string>} */
  const attrs = {};
  for (const [, key, value] of match[2].matchAll(ATTRIBUTE)) {
    const attribute = key.toLowerCase();
    if (!Object.hasOwn(attrs, attribute))
      attrs[attribute] = decodeEntities(value);
  }
  return { name, attrs, selfClosing: match[3] === "/" };
}

/**
 * Whether cleaned text (no trailing space) may end a sentence. It does unless the next word starts with a
 * lower-case letter ("etc. and so on", "Wait... what?", '"Why?" she asked', "So 5! is 120"), so no punctuation
 * ends a sentence on its own: a tutor of maths and code writes "!" and "?" inside sentences too.
 * @param {string} text
 */
function maySentenceEnd(text) {
  const match = SENTENCE_END.exec(text);
  if (!match) return false;
  const before = text.slice(0, match.index);
  // Punctuation standing alone is not an ending: the "?" of "a ? b : c", or dots with nothing before them.
  if (!before || before.endsWith(" ")) return false;
  if (match[1] === ".") {
    const word = /[A-Za-z.]+$/.exec(before)?.[0].toLowerCase() ?? "";
    if (ABBREVIATIONS.has(word)) return false;
    // A list number ("1. Push the item") is not a sentence of its own.
    if (/^\d+$/.test(before)) return false;
  }
  return true;
}

/**
 * @param {{ onEvent: (event: import("./reply-stream.d.mts").ReplyStreamEvent) => void }} options
 * @returns {{ push(delta: string): void, end(): void }}
 */
export function createReplyStream({ onEvent }) {
  /** @type {"text" | "lt" | "tag" | "body" | "done"} */
  let state = "text";
  // The sentence being built: whitespace already collapsed, never a leading space.
  let text = "";
  // Tags riding on that sentence. While `text` is empty these wait, in order, for the sentence that follows:
  // none is reported before the voice gets there.
  let tags = [];
  // A finished sentence kept back because a "<" followed it: a closing tag written there joins its end.
  /** @type {{ text: string, tags: any[] } | null} */
  let held = null;
  // The last thing read was a tag (nothing, not even a space, has followed it yet).
  let afterTag = false;
  let raw = "";
  let quoted = false;
  // The body tag being read: its name, attributes and the closing tag that ends it.
  let bodyName = "";
  let bodyClose = "";
  let bodyAttrs = {};
  let body = "";
  let bodyDropped = false;

  /** The held sentence goes out: what follows it turned out not to be one of its closing tags. */
  function release() {
    if (!held) return;
    const sentence = held;
    held = null;
    onEvent({ type: "say", text: sentence.text, tags: sentence.tags });
  }

  // Reported in the order written, so a held sentence goes first.
  const unknown = (value) => {
    release();
    onEvent({ type: "unknown", raw: clip(value) });
  };

  /** Ends the sentence being built. With `hold` it is kept back instead of handed on (see `held`). */
  function flushSentence(hold = false) {
    const clean = text.trimEnd();
    const riding = tags;
    text = "";
    tags = [];
    // Stray punctuation is not speech; its tags still happen.
    if (!HAS_WORD.test(clean)) {
      for (const tag of riding)
        onEvent({ type: "tag", tag: { ...tag, at: 0 } });
      return;
    }
    held = {
      text: clean,
      tags: riding.map((tag) =>
        tag.at > clean.length ? { ...tag, at: clean.length } : tag,
      ),
    };
    if (!hold) release();
  }

  /**
   * Called before a new word (or a tag) joins text that ends in a space: the sentence before it may be over.
   * @param {string} first
   * @param {boolean} [hold]
   */
  function beforeWord(first, hold) {
    if (!text.endsWith(" ")) return;
    if (maySentenceEnd(text.slice(0, -1)) && !LOWERCASE.test(first))
      flushSentence(hold);
  }

  function textChar(char) {
    const tagBefore = afterTag;
    afterTag = false;
    if (WHITESPACE.test(char)) {
      if (text && !text.endsWith(" ")) text += " ";
      return;
    }
    release();
    if (tagBefore && text.endsWith(" ") && CLOSES_UP.test(char)) {
      // "Look here <show/>." The space was only there to set the tag off; left in, "here ." would never end
      // the sentence. The tag moves back with it, to the end of the word.
      text = text.slice(0, -1);
      for (const tag of tags) if (tag.at > text.length) tag.at = text.length;
    }
    beforeWord(char);
    text += char;
  }

  function placeTag(name, attrs, tagBody) {
    afterTag = true;
    if (held && CLOSING_TAGS.has(name)) {
      held.tags.push({ name, attrs, at: held.text.length });
      return;
    }
    // Any other tag opens what comes next: the sentence before it has nothing more to wait for.
    release();
    tags.push({
      name,
      attrs,
      at: text.length,
      ...(tagBody === undefined ? {} : { body: tagBody }),
    });
  }

  function closeTag() {
    const tag = parseTag(raw);
    const source = raw;
    raw = "";
    state = "text";
    if (!tag) return unknown(source);
    if (!Object.hasOwn(BODY_TAGS, tag.name))
      return placeTag(tag.name, tag.attrs);
    // A body tag with no body has nothing to draw or ask for.
    if (tag.selfClosing) return unknown(source);
    // A body may be long: the sentence before it is spoken while the body is still arriving.
    release();
    bodyName = tag.name;
    bodyClose = `</${tag.name}>`;
    bodyAttrs = tag.attrs;
    body = "";
    bodyDropped = false;
    state = "body";
    return undefined;
  }

  function tagChar(char) {
    if (quoted) {
      raw += char;
      if (char === '"') quoted = false;
    } else if (char === "<") {
      // A second "<" before the first closed: the first was never a tag. It is dropped and reported.
      unknown(raw);
      raw = "";
      state = "lt";
      return;
    } else {
      raw += char;
      if (char === '"') quoted = true;
      else if (char === ">") return closeTag();
    }
    if (raw.length <= UNKNOWN_TAG_MAX) return;
    const name = TAG_NAME_PREFIX.exec(raw)?.[1].toLowerCase();
    if (raw.length > (isTagName(name) ? TAG_MAX : UNKNOWN_TAG_MAX)) {
      unknown(raw);
      raw = "";
      quoted = false;
      state = "text";
    }
  }

  function bodyChar(char) {
    body += char;
    if (char === ">" && body.endsWith(bodyClose)) {
      const content = body.slice(0, -bodyClose.length).trim();
      state = "text";
      if (bodyDropped) unknown(`<${bodyName}>`);
      else if (!content) unknown(`<${bodyName}>${bodyClose}`);
      else placeTag(bodyName, bodyAttrs, content);
      body = "";
      return;
    }
    if (body.length > BODY_TAGS[bodyName] + bodyClose.length) {
      // Too long to keep. Only the tail that could still be the closing tag is held from here on.
      bodyDropped = true;
      body = body.slice(-bodyClose.length);
    }
  }

  function step(char) {
    if (state === "text") {
      if (char !== "<") return textChar(char);
      // Whether this turns out to be a tag or a bare "<", it is not a lower-case word: the sentence before it
      // is decided now. It is kept back only until the tag is known (a closing tag joins its end; anything
      // else, a board's opening included, lets it go).
      beforeWord(char, true);
      state = "lt";
      return undefined;
    }
    if (state === "lt") {
      if (/[A-Za-z/]/.test(char)) {
        raw = `<${char}`;
        quoted = false;
        state = "tag";
        return undefined;
      }
      // "a < b": an ordinary character.
      state = "text";
      textChar("<");
      return step(char);
    }
    if (state === "tag") return tagChar(char);
    if (state === "body") return bodyChar(char);
    return undefined;
  }

  return {
    push(delta) {
      const chunk = String(delta ?? "");
      for (let index = 0; index < chunk.length; index += 1) step(chunk[index]);
    },
    end() {
      if (state === "done") return;
      if (state === "lt") textChar("<");
      // An unfinished tag is never spoken: half a tag is not words.
      else if (state === "tag") unknown(raw);
      else if (state === "body")
        unknown(`<${bodyName}>${bodyDropped ? "" : body}`);
      state = "done";
      release();
      flushSentence();
    },
  };
}
