/**
 * The classroom deck: a narrated slide lesson that the model writes and that
 * trusted app code plays. Like a lesson it is data, never markup, and is
 * rebuilt field by field so nothing the model invents survives. The slide
 * blocks are lesson blocks, validated by the lesson schema's own rules.
 *
 * Dependency free apart from the lesson schema, so the bridge (Node) and the
 * browser can both import it. Types: scripts/lib/classroom-schema.d.mts.
 * The design is docs/CLASSROOM.md.
 */
import {
  LESSON_FORMAT,
  LESSON_ID,
  lessonBlockKey,
  lessonBlockText,
  lessonText,
  normalizeLessonBlock,
} from "./lesson-schema.mjs";
import { applyChange, changeWithout, lintBoard } from "./board-schema.mjs";

export const CLASSROOM_LIMITS = Object.freeze({
  detours: 3,
  bytes: 64_000,
  slides: Object.freeze([3, 14]),
  blocksPerSlide: 6,
  /** The most characters a prose or callout block may hold: a label, not a sentence. */
  labelChars: 80,
  script: Object.freeze([40, 1800]),
  checks: Object.freeze([2, 5]),
  turnText: 1500,
  learnerText: 2000,
  history: 6,
  /** The most turns of one open question the teacher is shown. */
  thread: 24,
});

/** The teaching methods a class may declare in `deck.methods`. */
export const CLASSROOM_METHODS = Object.freeze([
  "worked-example",
  "predict-trace",
  "faded-example",
  "parsons",
  "write-it",
  "trace-table",
  "whiteboard",
  "contrast-case",
  "analogy",
  "smaller-steps",
]);

/** The lesson block kinds a slide may show, in the order the model is told. */
export const SLIDE_BLOCK_KINDS = Object.freeze([
  "prose",
  "callout",
  "code",
  "board",
  "svg",
  "table",
  "steps",
  "photo",
]);

/** The most photo blocks one class may carry. */
export const PHOTO_MAX = 2;
/** The longest text of one other block that a photo request carries. */
export const PHOTO_BLOCK_TEXT_MAX = 2500;
/** The id of a stored photo: `pic-` and 32 lowercase hex digits. */
export const PICTURE_ID = /^pic-[a-f0-9]{32}$/;
/** The media types a stored photo may have. */
export const PICTURE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** The photo block's line of the format. The deck author only asks for a
 * photo; a separate pass finds it, so the author never writes a picture. */
const PHOTO_LINE = `{"kind":"photo","alt":string 1-240 saying what the photo shows,"search":string 1-100 of plain words to search an image library for (2 to 6 words, no names of people),"shows":string 1-400 saying what the photo must show,"caption"?:string up to 160} A real photograph of a real thing (a physical object, place, machine, hardware, historic artefact or real-world scene), found by a separate step from "search" and "shows". At most ${PHOTO_MAX} per class. Never for anything with numbers, labels, structure or steps (use a board, table, steps or svg figure), never for identifiable people, logos, screenshots or text. The class must make sense if the photo is missing: the narration never depends on it. Never write a "picture" key.`;

/** The svg figure's line of the format. The deck author names what the figure
 * should show; a separate drawing pass writes the markup later, so the author
 * never writes `svg` itself. */
const SVG_LINE = `{"kind":"svg","alt":string 1-240 saying what the picture shows,"caption"?:string up to 160,"shows":string 1-400 saying what the figure must show: its parts, labels, numbers and how they relate} A free-form figure for what the board and table cannot draw (a plot of a curve, a map, anatomy, physics). Prefer a board figure when it can show the idea; values on one scale (a timeline, bars to compare) are always a board drawn with bars. A separate step draws it from "shows" afterwards, so never write an "svg" key or any SVG markup here.`;

const FORMAT_END = "Every string is plain text";
/** LESSON_FORMAT's lines for the slide block kinds only (a board's change
 * format follows its own line, so continuation lines go with their kind). */
function blockLines() {
  const lines = LESSON_FORMAT.split("\n");
  const end = lines.findIndex((line) => line.startsWith(FORMAT_END));
  const out = [];
  let kind;
  for (const line of lines.slice(0, end === -1 ? lines.length : end)) {
    const opening = /^\{"kind":"([a-z]+)"/.exec(line);
    if (opening) kind = opening[1];
    else if (kind === undefined) continue;
    if (kind !== undefined && SLIDE_BLOCK_KINDS.includes(kind)) out.push(line);
  }
  out.push(SVG_LINE, PHOTO_LINE);
  return out;
}

/** The schema as the model is told it. Numbers come from the limits above so
 * the prompt and the validator cannot drift apart. */
export const CLASSROOM_FORMAT = [
  `The class is one JSON object: {"v":1,"title":string 3-100 characters,"summary":string up to 300,"minutes":integer 3-25,"methods":[1-6 distinct teaching methods you used, each one of ${CLASSROOM_METHODS.join(", ")}; the app adds every slide method to it],"reteach"?:[1-3 distinct methods from the same list: the methods the slides that explain the stuck points use; required exactly when payload.attemptRecord has stuck points, and never a method in payload.methodsTried],"detours"?:[at most ${CLASSROOM_LIMITS.detours} of {"topic":the key from payload.pathTopics of the earlier topic the skill belongs to,"skill":string 1-200 naming the skill,"slide":the id of the slide that teaches it}: every missing earlier skill the class teaches as a short detour, one entry per topic; never the class's own topic; omit it when there is no detour or no payload.pathTopics],"slides":[${CLASSROOM_LIMITS.slides[0]}-${CLASSROOM_LIMITS.slides[1]} slides]}. No other top-level key: never write knowledge, complete, outcome, help, mastery, findings, closes or resolved.`,
  `A slide is {"id":string,"title":string 1-80,"blocks":[0-${CLASSROOM_LIMITS.blocksPerSlide} blocks, each a code, board, svg, photo, table or steps figure, or a short label],"script":string,"method"?:the one teaching method the slide is built around, one of the methods above; required on every slide except the first and the last,"check"?:a check}. A slide id is lowercase letters, digits and hyphens, starts with a letter, at most 32 characters, unique in the class (for example "intro", "worked-example"). A slide whose idea has no code or figure has no blocks and shows only its title. The first slide opens the class however suits the topic: it may show code or a figure, or only its title; an agenda, if any, is spoken, never shown.`,
  `A slide is for code (hard to follow when only spoken) and for figures that show a concept (board, table, steps, a free-form svg, or at most ${PHOTO_MAX} real photographs). Never put a sentence of explanation, an agenda, a summary or anything the narration says on the slide: say it in the script. A prose or callout block is only a short label or key term of at most ${CLASSROOM_LIMITS.labelChars} characters (for example "O(1) average, O(n) worst"), never full sentences; a longer one is dropped from its slide, and its mark with it. Prefer giving most slides a code block or a figure.`,
  `The script is what the teacher says aloud over the slide, in plain speech: ${CLASSROOM_LIMITS.script[0]}-${CLASSROOM_LIMITS.script[1]} characters once the marks are removed. It is spoken, so write no markdown, no lists, no emoji, and never read code or symbols one by one: say what the code does. Say what is on screen rather than "as you can see". The mark [[show N]] makes block N (0-based index into the slide's blocks) appear at that point in the narration. Put a mark between words, never inside one. Every block index appears exactly once, in increasing order, so a slide with 3 blocks has [[show 0]], [[show 1]] and [[show 2]] once each, in that order. Words before the first mark are spoken over the slide title alone. Never write any other double-bracket sequence.`,
  `A check is a question the teacher asks after the slide's narration. Two shapes: {"kind":"short","prompt":string 1-400,"answer":string 1-1500} or {"kind":"choice","prompt":string 1-400,"options":[2-4 of {"id":string (same pattern as a slide id, unique),"text":string 1-200}],"correctId":an option id,"answer":string 1-1500}. The answer is what a good answer says, in your own words; the learner sees it only after they answer or skip.`,
  `Write at least ${CLASSROOM_LIMITS.checks[0]} and at most ${CLASSROOM_LIMITS.checks[1]} checks in the whole class, at most one per slide. The first slide has no check.`,
  `A block is an object with a "kind". The kinds a slide may use, with every key and limit (never write diagram, predict or recall blocks here):`,
  ...blockLines(),
  `A slide's code block may also carry "builds"?:true: "builds"?:true on a code block shows it in place of the previous code block on the slide, revealing its new lines one at a time while the words after its mark are spoken. It is kept only when an earlier code block of the same language is on the slide; any other use of it is dropped.`,
  `Every string is plain text: no control characters other than newline and tab, no bidirectional override characters, no HTML. An optional block that breaks a rule is dropped from its slide, and its mark with it; a core field, a script, a mark or a check that breaks a rule makes the whole class unusable. The whole class is at most ${CLASSROOM_LIMITS.bytes} bytes of JSON and a slide holds at most ${CLASSROOM_LIMITS.blocksPerSlide} blocks.`,
].join("\n");

const TOPLEVEL = [
  "v",
  "title",
  "summary",
  "minutes",
  "methods",
  "reteach",
  "detours",
  "slides",
];
const FORBIDDEN = [
  "knowledge",
  "complete",
  "outcome",
  "help",
  "mastery",
  "findings",
  "closes",
  "resolved",
];
const REPLY_KEYS = ["text", "resume", "verdict", "resolved", "requestId"];
const RESUMES = ["continue", "repeat-slide"];
const VERDICTS = ["right", "partly", "not-yet"];
const SHOWN_MAX = 4000;
// One mark is exactly [[show N]], with at most one space inside each bracket
// pair's edge. Anything else in double brackets is malformed.
const MARK = /\[\[([^\]]*)\]\]/g;
const SHOW = /^ ?show (\d{1,6}) ?$/;

const bad = (message) => new Error(message);
const plain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const own = (object, key) =>
  Object.hasOwn(object, key) ? object[key] : undefined;
const kindLabel = (kind) =>
  typeof kind === "string"
    ? kind.replace(/[^\w-]/g, "?").slice(0, 24)
    : "unknown";

/** Splits a script at its `[[show N]]` marks. Throws on a malformed mark. */
export function parseScript(script) {
  if (typeof script !== "string") throw bad("script must be a string");
  const raw = [];
  let last = 0;
  let show;
  for (const match of script.matchAll(MARK)) {
    const body = SHOW.exec(match[1]);
    if (!body)
      throw bad(
        `"${match[0].slice(0, 30)}" is not a valid mark: write exactly [[show N]] with N the 0-based block index`,
      );
    raw.push({ text: script.slice(last, match.index), show });
    show = Number(body[1]);
    last = match.index + match[0].length;
  }
  raw.push({ text: script.slice(last), show });
  const parts = [];
  for (const piece of raw) {
    const text = piece.text.trim();
    if (text.includes("[[") || text.includes("]]"))
      throw bad("the script has a stray double bracket; only [[show N]] marks");
    if (piece.show === undefined) {
      if (text !== "") parts.push({ text });
    } else parts.push({ text, show: piece.show });
  }
  let spoken = "";
  const marks = [];
  const waiting = [];
  for (const part of parts) {
    if (part.show !== undefined) waiting.push(part.show);
    if (part.text === "") continue;
    // A mark just before punctuation ("this [[show 0]], and") must not leave
    // a space in front of it.
    if (spoken !== "" && !/^[,.;:!?)\]}…]/u.test(part.text)) spoken += " ";
    for (const block of waiting.splice(0))
      marks.push({ block, offset: spoken.length });
    spoken += part.text;
  }
  for (const block of waiting) marks.push({ block, offset: spoken.length });
  return { spoken, parts, marks };
}

function identifier(value, label) {
  if (typeof value !== "string" || !LESSON_ID.test(value))
    throw bad(`${label} must be lowercase letters, digits and hyphens`);
  return value;
}
function integer(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw bad(`${label} must be an integer ${min}-${max}`);
  return value + 0;
}
function listOf(value, label, min, max) {
  if (!Array.isArray(value)) throw bad(`${label} must be an array`);
  if (value.length < min || value.length > max)
    throw bad(`${label} must hold ${min}-${max} items`);
  return value;
}

function check(raw, where) {
  if (!plain(raw)) throw bad(`${where} check must be an object`);
  const kind = own(raw, "kind");
  const prompt = lessonText(own(raw, "prompt"), `${where} prompt`, 1, 400);
  const answer = lessonText(
    own(raw, "answer"),
    `${where} answer`,
    1,
    1500,
    "block",
  );
  if (kind === "short") return { kind, prompt, answer };
  if (kind !== "choice")
    throw bad(`${where} check kind must be short or choice`);
  const ids = new Set();
  const options = listOf(own(raw, "options"), `${where} options`, 2, 4).map(
    (entry) => {
      if (!plain(entry)) throw bad(`${where} option must be an object`);
      const id = identifier(own(entry, "id"), `${where} option id`);
      if (ids.has(id)) throw bad(`${where} option id ${id} is repeated`);
      ids.add(id);
      return {
        id,
        text: lessonText(own(entry, "text"), `${where} option text`, 1, 200),
      };
    },
  );
  const correctId = own(raw, "correctId");
  if (typeof correctId !== "string" || !ids.has(correctId))
    throw bad(`${where} correctId does not name an option`);
  return { kind, prompt, options, correctId, answer };
}

/** The marks must name every block index once, in increasing order. */
function checkMarks(marks, count, id) {
  let expected = 0;
  for (const { block } of marks) {
    if (block >= count)
      throw bad(
        `slide ${id} marks block ${block}, which does not exist (blocks 0-${count - 1})`,
      );
    if (block < expected)
      throw bad(`slide ${id} marks block ${block} more than once`);
    if (block > expected)
      throw bad(
        `slide ${id} must mark block ${expected} before block ${block}: marks go in increasing order, each block once`,
      );
    expected += 1;
  }
  if (expected < count)
    throw bad(
      `slide ${id} has no [[show ${expected}]] mark for block ${expected}`,
    );
}

/** Writes a script back out from its parts, keeping only the shown blocks
 * named in `renumber` (old index -> new index); a dropped block's words stay,
 * joined to the part before it. */
function rewriteScript(parsed, renumber) {
  const parts = [];
  for (const part of parsed.parts) {
    const show = part.show === undefined ? undefined : renumber.get(part.show);
    if (part.show !== undefined && show === undefined) {
      if (parts.length) {
        // Closing punctuation hugs the word before it, as parseScript joins it.
        const glue = /^[,.;:!?)\]}…]/u.test(part.text) ? "" : " ";
        parts[parts.length - 1].text += `${glue}${part.text}`;
      } else parts.push({ text: part.text });
    } else parts.push({ text: part.text, show });
  }
  return parts
    .flatMap((part) => [
      part.show === undefined ? "" : `[[show ${part.show}]]`,
      part.text.trim(),
    ])
    .filter(Boolean)
    .join(" ");
}

/** The photo block: what to find (`search`, `shows`) and, once the photo pass
 * has run, the stored picture's metadata. The bytes are never in the deck. */
function photoBlock(raw) {
  const out = {
    kind: "photo",
    alt: lessonText(own(raw, "alt"), "photo alt", 1, 240),
  };
  const caption = own(raw, "caption");
  if (caption !== undefined && caption !== null)
    out.caption = lessonText(caption, "photo caption", 1, 160);
  out.search = lessonText(own(raw, "search"), "photo search", 1, 100);
  out.shows = lessonText(own(raw, "shows"), "photo shows", 1, 400);
  const picture = own(raw, "picture");
  if (picture !== undefined && picture !== null) {
    if (!plain(picture)) throw bad("photo picture must be an object");
    const id = own(picture, "id");
    if (typeof id !== "string" || !PICTURE_ID.test(id))
      throw bad("photo picture id must be pic- and 32 lowercase hex digits");
    const mediaType = own(picture, "mediaType");
    if (typeof mediaType !== "string" || !PICTURE_TYPES.includes(mediaType))
      throw bad(`photo picture mediaType must be ${PICTURE_TYPES.join(", ")}`);
    const made = {
      id,
      mediaType,
      width: integer(own(picture, "width"), "photo picture width", 1, 10000),
      height: integer(own(picture, "height"), "photo picture height", 1, 10000),
      description: lessonText(
        own(picture, "description"),
        "photo picture description",
        1,
        400,
      ),
    };
    const credit = own(picture, "credit");
    if (credit !== undefined && credit !== null)
      made.credit = lessonText(credit, "photo picture credit", 1, 240);
    out.picture = made;
  }
  return out;
}

/** The plain text a block shows or says, for the teacher and the lint. A photo
 * is its alt and what the chosen picture shows; its search and brief never. */
export function slideBlockText(block, hasPicture) {
  if (block.kind === "photo") {
    // A photo whose bytes are not there shows nothing, so the teacher is not
    // told it is on the slide.
    if (
      typeof hasPicture === "function" &&
      block.picture &&
      !hasPicture(block.picture.id)
    )
      return "";
    return `Photo: ${block.alt}${block.picture ? `. ${block.picture.description}` : ""}`;
  }
  return lessonBlockText(block);
}

/** The slide without block `index`: its `[[show index]]` mark is removed (the
 * words stay) and later marks are renumbered. A new slide; an index that is not
 * a block of the slide returns an unchanged copy. */
export function dropSlideBlock(slideEntry, index) {
  const count = slideEntry.blocks.length;
  if (!Number.isInteger(index) || index < 0 || index >= count)
    return { ...slideEntry, blocks: [...slideEntry.blocks] };
  const renumber = new Map();
  for (let at = 0; at < count; at++)
    if (at !== index) renumber.set(at, at < index ? at : at - 1);
  return {
    ...slideEntry,
    blocks: slideEntry.blocks.filter((_, at) => at !== index),
    script: rewriteScript(parseScript(slideEntry.script), renumber),
  };
}

/** A code block may build on the most recent earlier code block of its slide
 * when both are in the same language. */
function acceptBuild(block, earlier) {
  const previous = earlier.findLast((entry) => entry.kind === "code");
  return previous !== undefined && previous.language === block.language;
}

const message = (error) =>
  error instanceof Error ? error.message : String(error);

// ---------------------------------------------------------------------------
// Numbers: what a figure writes must be said or shown somewhere on its slide.
// ---------------------------------------------------------------------------

const WORD_UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19,
}; // prettier-ignore
const WORD_TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90,
}; // prettier-ignore
const SCALE = {
  hundred: 100,
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
};
const canon = (n) => String(Number(n.toPrecision(12)));

/** Every number written in `text`, as canonical strings: "2,000,000",
 * "2 million", "two million" and "2000000" are all "2000000"; "0.50" is
 * "0.5"; "half" is "0.5". A digit run glued to a letter before it ("n1",
 * "v2", "t3") is a name, not a number. */
export function numbersIn(text) {
  const found = new Set();
  const lower = String(text).toLowerCase();
  for (const m of lower.matchAll(
    /(?<![a-z_\d.,])(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s*(hundred|thousand|million|billion)\b)?/g,
  )) {
    const base = Number(`${m[1].replaceAll(",", "")}${m[2] ?? ""}`);
    found.add(canon(m[3] ? base * SCALE[m[3]] : base));
  }
  const tens = Object.keys(WORD_TENS).join("|");
  const units = Object.keys(WORD_UNITS).join("|");
  const word = new RegExp(
    `\\b(?:(a|one|${units}|${tens})(?:[- ](one|two|three|four|five|six|seven|eight|nine))?(?:\\s+(hundred|thousand|million|billion))?)\\b`,
    "g",
  );
  for (const m of lower.matchAll(word)) {
    const head = m[1];
    if (head === "a" && !m[3]) continue;
    let value = head === "a" ? 1 : (WORD_UNITS[head] ?? WORD_TENS[head]);
    if (m[2]) value += WORD_UNITS[m[2]];
    if (m[3]) value *= SCALE[m[3]];
    found.add(canon(value));
  }
  if (/\bhalf\b/.test(lower)) found.add("0.5");
  if (/\bquarter\b/.test(lower)) found.add("0.25");
  return found;
}

/** The numbers a board figure writes, for the grounding lint. A bars op's
 * tick numbers are the app's own round scale, and a span's or mark's label
 * that writes the span's own start or end (or the mark's own position) is
 * reading the value off the figure, which is what bars asks for: neither is a
 * fact the narration must also say, so neither is counted. */
function figureNumbers(block) {
  const own = new Map();
  const ticks = [];
  const values = (...vs) => new Set(vs.map((v) => canon(Math.abs(v))));
  for (const op of block.change.ops) {
    if (op.op !== "bars") continue;
    ticks.push(`${op.id}.tick-`);
    for (const row of op.rows ?? [])
      row.spans.forEach((span, n) => {
        const id = `${op.id}.${span.id ?? `${row.id}-${n + 1}`}`;
        own.set(id, values(span.start, span.end));
        own.set(`${id}.label`, values(span.start, span.end));
      });
    (op.marks ?? []).forEach((mark, n) =>
      own.set(`${op.id}.mark-${n + 1}.label`, values(mark.at)),
    );
  }
  const out = new Set();
  for (const el of applyChange([], block.change, "tutor")) {
    if (ticks.some((prefix) => el.id.startsWith(prefix))) continue;
    const skip = own.get(el.id);
    for (const field of [el.text, el.label]) {
      if (typeof field !== "string") continue;
      for (const n of numbersIn(field)) if (!skip?.has(n)) out.add(n);
    }
  }
  return out;
}

/**
 * Soft grounding lint. Every number a board figure writes must also appear in
 * the slide's script, title or another block, or the drawing labels something
 * with a number the learner is never told about (and the model may have
 * invented it). A table is not checked: its cells are the content the learner
 * reads (a trace column, a spec of calls and results, a log or a results
 * grid), shown on screen so the narration need not read them out, which is
 * the slide design ("never put what the narration says on the slide" runs the
 * other way too). Making the script recite every cell would only turn the
 * table into speech. For the same reason a bars figure's own values (its
 * ticks, and span or mark labels that write their own positions) are not
 * checked (see figureNumbers). The decision on small numbers: a whole number 0-9 is ignored, because
 * a figure uses them as positions, steps, indices and exponents ("step 2",
 * "n^2"); everything else (10, 450, 0.5, 2000000) is checked. Spoken number
 * words count as evidence ("two million" grounds "2,000,000"). Only the
 * number is quoted back, never the model's own text.
 */
function groundingProblems(blocks, spoken, title) {
  const out = [];
  blocks.forEach((block, at) => {
    if (block.kind !== "board") return;
    const evidence = new Set(numbersIn(`${title}\n${spoken}`));
    blocks.forEach((other, i) => {
      if (i !== at)
        for (const n of numbersIn(slideBlockText(other))) evidence.add(n);
    });
    const seen = new Set();
    for (const n of figureNumbers(block)) {
      if (/^\d$/.test(n) || evidence.has(n) || seen.has(n)) continue;
      seen.add(n);
      out.push({
        rule: "lint.number-not-grounded",
        block: at,
        message: `${block.kind} block ${at} writes the number ${n}, which neither the script nor another block on the slide says: say it in the script or take it out of the figure`,
      });
    }
  });
  return out;
}

/** Layout lint of every board block; on the final attempt the text elements
 * at fault are dropped from the block and the rest is kept. */
function layoutProblems(blocks, final) {
  const out = [];
  blocks.forEach((block, at) => {
    if (block.kind !== "board") return;
    const found = lintBoard(applyChange([], block.change, "tutor"));
    if (!found.length) return;
    if (final) {
      const drop = [...new Set(found.flatMap((p) => p.drop))];
      if (drop.length)
        blocks[at] = { ...block, change: changeWithout(block.change, drop) };
      return;
    }
    for (const p of found)
      out.push({
        rule: `lint.${p.rule}`,
        block: at,
        message: `board block ${at}: ${p.message}`,
      });
  });
  return out;
}

/** One slide. Every fault is recorded in `ctx.problems` (with the slide's
 * number) rather than thrown, so a class with several faults reports them all;
 * the slide is returned only when it came out whole. */
function slide(raw, index, ctx) {
  const { problems, dropped, seen, lint } = ctx;
  const num = index + 1;
  const where = `slide ${num}`;
  const fault = (rule, text, block) =>
    problems.push({
      rule,
      slide: num,
      ...(block === undefined ? {} : { block }),
      message: text,
    });
  const guard = (rule, fn) => {
    try {
      return fn();
    } catch (error) {
      fault(rule, message(error));
      return undefined;
    }
  };
  if (!plain(raw)) {
    fault("slide.shape", `${where} must be an object`);
    return undefined;
  }
  const before = problems.length;
  const id = guard("slide.id", () => {
    const value = identifier(own(raw, "id"), `${where} id`);
    if (seen.has(value)) throw bad(`slide id ${value} is repeated`);
    seen.add(value);
    return value;
  });
  const name = id ?? String(num);
  const title = guard("slide.title", () =>
    lessonText(own(raw, "title"), `slide ${name} title`, 1, 80),
  );
  const rawBlocks = guard("slide.blocks", () => {
    const list = own(raw, "blocks");
    if (!Array.isArray(list))
      throw bad(`slide ${name} blocks must be an array`);
    if (list.length > CLASSROOM_LIMITS.blocksPerSlide)
      throw bad(
        `slide ${name} has more than ${CLASSROOM_LIMITS.blocksPerSlide} blocks`,
      );
    return list;
  });
  const script = guard("slide.script", () =>
    parseScript(
      lessonText(own(raw, "script"), `slide ${name} script`, 0, 3000),
    ),
  );
  if (script)
    guard("slide.script", () => {
      const [low, high] = CLASSROOM_LIMITS.script;
      if (script.spoken.length < low || script.spoken.length > high)
        throw bad(
          `slide ${name} script must be ${low}-${high} characters once the marks are removed (it is ${script.spoken.length})`,
        );
    });
  if (script && rawBlocks)
    guard("slide.marks", () =>
      checkMarks(script.marks, rawBlocks.length, name),
    );
  const blocks = [];
  const renumber = new Map();
  (rawBlocks ?? []).forEach((rawBlock, at) => {
    const kind = plain(rawBlock) ? own(rawBlock, "kind") : undefined;
    const note = (reason, kept = false) => {
      dropped.push(`${lessonBlockKey(name, at)}:${kindLabel(kind)}: ${reason}`);
      ctx.droppedInfo.push({
        slide: num,
        block: at,
        kind: kindLabel(kind),
        reason,
        kept,
      });
    };
    if (typeof kind !== "string" || !SLIDE_BLOCK_KINDS.includes(kind))
      return note(
        plain(rawBlock) ? "not a block kind a slide can show" : "not a block",
      );
    try {
      // `builds` is not a lesson-block key: take it off before validating and
      // put it back on the normalized block when it holds.
      const { builds, ...lessonBlock } = rawBlock;
      const block =
        kind === "photo"
          ? photoBlock(lessonBlock)
          : normalizeLessonBlock(lessonBlock);
      if (
        block.kind === "code" &&
        builds === true &&
        !acceptBuild(block, blocks)
      )
        note(
          "builds:true dropped: it needs an earlier code block of the same language on the slide to build on",
          true,
        );
      else if (block.kind === "code" && builds === true) block.builds = true;
      if (
        (block.kind === "prose" || block.kind === "callout") &&
        block.text.length > CLASSROOM_LIMITS.labelChars
      )
        return note(
          `a ${block.kind} block on a slide is a label of at most ${CLASSROOM_LIMITS.labelChars} characters (it is ${block.text.length}); say sentences in the script`,
        );
      renumber.set(at, blocks.length);
      blocks.push(block);
    } catch (error) {
      note(message(error));
    }
  });
  // The soft lint reads the blocks as they stand, before marks are renumbered
  // (a dropped text element never changes a block's index).
  if (lint !== undefined) {
    const soft = [
      ...layoutProblems(blocks, lint.final),
      ...(script ? groundingProblems(blocks, script.spoken, title ?? "") : []),
    ];
    for (const p of soft) {
      // Block indices are in the normalized list; name the model's own index.
      const original = [...renumber].find(([, to]) => to === p.block)?.[0];
      if (lint.final) lint.kept.push(`${where}: ${p.message}`);
      else
        fault(
          p.rule,
          p.message.replace(/block \d+/, `block ${original ?? p.block}`),
          original ?? p.block,
        );
    }
  }
  const out = {
    id,
    title,
    blocks,
    script: script ? rewriteScript(script, renumber) : "",
  };
  const method = guard("slide.method", () => {
    const value = own(raw, "method");
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string" || !CLASSROOM_METHODS.includes(value))
      throw bad(
        `slide ${name} method must be one of ${CLASSROOM_METHODS.join(", ")}`,
      );
    return value;
  });
  if (method !== undefined) out.method = method;
  const rawCheck = own(raw, "check");
  if (rawCheck !== undefined && rawCheck !== null) {
    const made = guard("slide.check", () => check(rawCheck, `slide ${name}`));
    if (made) out.check = made;
  }
  return problems.length > before ? undefined : out;
}

/** The declared teaching methods: 1-6 distinct values of CLASSROOM_METHODS. */
function methodsOf(value, name = "methods", most = 6) {
  if (!Array.isArray(value) || value.length < 1 || value.length > most)
    throw bad(`${name} must be a list of 1-${most} teaching methods`);
  const out = [];
  for (const method of value) {
    if (typeof method !== "string" || !CLASSROOM_METHODS.includes(method))
      throw bad(`${name} must each be one of ${CLASSROOM_METHODS.join(", ")}`);
    if (out.includes(method)) throw bad(`${name} repeats ${method}`);
    out.push(method);
  }
  return out;
}

/** A path topic key: "PY:T05", "TS:T12", "PE:X07". */
export const TOPIC_KEY = /^(PY|TS|PE):[TX]\d{2}$/;
/** The earlier skills a class teaches as a short detour (docs/LEARNING_PATH.md
 * §3): at most 3, each naming the path topic the skill belongs to, the skill
 * itself and the slide that teaches it. Which topics exist is checked against
 * the request by the relay and the app. */
function detoursOf(value, slides) {
  if (!Array.isArray(value) || value.length > CLASSROOM_LIMITS.detours)
    throw bad(`detours must be a list of at most ${CLASSROOM_LIMITS.detours}`);
  const ids = new Set(slides.map((entry) => entry.id));
  const out = [];
  value.forEach((raw, index) => {
    if (!plain(raw)) throw bad(`detours[${index}] must be an object`);
    const extra = Object.keys(raw).find(
      (key) => !["topic", "skill", "slide"].includes(key),
    );
    if (extra !== undefined)
      throw bad(`detours[${index}] has an unknown key "${extra.slice(0, 40)}"`);
    const topic = own(raw, "topic");
    if (typeof topic !== "string" || !TOPIC_KEY.test(topic))
      throw bad(`detours[${index}].topic must be a topic key such as PY:T02`);
    const skill = lessonText(
      own(raw, "skill"),
      `detours[${index}].skill`,
      1,
      200,
    );
    const at = own(raw, "slide");
    if (typeof at !== "string" || !ids.has(at))
      throw bad(
        `detours[${index}].slide must be the id of the slide that teaches it`,
      );
    if (out.some((d) => d.topic === topic))
      throw bad(`detours names ${topic} twice: one entry per earlier topic`);
    out.push({ topic, skill, slide: at });
  });
  return out;
}

const MOST_LINES = 12;
const MOST_PER_LINE = 3;

/**
 * The collected problems as one message the model can fix in one correction:
 * grouped by rule (one line per rule, in the order the rules first failed),
 * each line naming the slide (and block) of each problem, capped at 12 lines
 * with a closing "and N more" line. One lone problem is its own sentence.
 */
export function renderProblems(problems) {
  const where = (p) =>
    p.slide === undefined
      ? ""
      : `slide ${p.slide}${p.block === undefined ? "" : ` block ${p.block}`}: `;
  const groups = new Map();
  for (const p of problems) {
    if (!groups.has(p.rule)) groups.set(p.rule, []);
    groups.get(p.rule).push(p);
  }
  if (problems.length === 1)
    return `${where(problems[0])}${problems[0].message}`;
  const lines = [...groups.values()].map((group) => {
    const shown = group
      .slice(0, MOST_PER_LINE)
      .map((p) => `${where(p)}${p.message}`);
    const more = group.length - shown.length;
    return more > 0
      ? `${shown.join("; ")}; and ${more} more of this kind`
      : shown.join("; ");
  });
  const listed = lines.slice(0, MOST_LINES);
  const hidden = lines.length - listed.length;
  const head = `The class has ${problems.length} problems; fix every one of them: `;
  const tail =
    hidden > 0
      ? ` | and ${hidden} more kinds of problem beyond those listed; fix every problem of the kinds listed`
      : "";
  return (
    head + listed.map((line, i) => `(${i + 1}) ${line}`).join(" | ") + tail
  );
}

/** Rebuilds a deck field by field. Throws one error naming every hard
 * problem (grouped, capped; see renderProblems) when a core field breaks a
 * rule; an invalid optional block is dropped with its mark and named in
 * `dropped`.
 *
 * `options.final` switches on the soft lint (layout of board figures, numbers
 * a figure writes that the slide never says). It is off when `final` is
 * absent, so a saved class always loads. With `final: false` (a first
 * attempt) lint problems and dropped blocks are hard problems, so the model
 * repairs them. With `final: true` the deck is accepted: the text elements at
 * fault are dropped from a board figure (never the figure or the deck), an
 * ungrounded number stays, and what was tolerated is listed in `lint`. */
export function normalizeDeck(value, options = {}) {
  if (!plain(value)) throw bad("The class must be a JSON object");
  const lint =
    typeof options.final === "boolean"
      ? { final: options.final, kept: [] }
      : undefined;
  const problems = [];
  const guard = (rule, fn) => {
    try {
      return fn();
    } catch (error) {
      problems.push({ rule, message: message(error) });
      return undefined;
    }
  };
  const keys = Object.keys(value);
  const forbidden = keys.find((key) => FORBIDDEN.includes(key));
  if (forbidden !== undefined)
    problems.push({
      rule: "deck.forbidden-key",
      message: `The class must not contain "${forbidden.slice(0, 40)}": a class teaches and never records knowledge, completion, an outcome, help, mastery, findings or a closed gap`,
    });
  const unknown = keys.find(
    (key) => !TOPLEVEL.includes(key) && !FORBIDDEN.includes(key),
  );
  if (unknown !== undefined)
    problems.push({
      rule: "deck.unknown-key",
      message: `The class has an unknown top-level key (allowed: ${TOPLEVEL.join(", ")})`,
    });
  if (own(value, "v") !== 1)
    problems.push({ rule: "deck.version", message: "v must be 1" });
  const title = guard("deck.title", () =>
    lessonText(own(value, "title"), "title", 3, 100),
  );
  const summary = guard("deck.summary", () =>
    lessonText(own(value, "summary"), "summary", 0, 300),
  );
  const minutes = guard("deck.minutes", () =>
    integer(own(value, "minutes"), "minutes", 3, 25),
  );
  const rawSlides = guard("deck.slides", () =>
    listOf(
      own(value, "slides"),
      "slides",
      CLASSROOM_LIMITS.slides[0],
      CLASSROOM_LIMITS.slides[1],
    ),
  );
  const declared = guard("deck.methods", () =>
    methodsOf(own(value, "methods")),
  );
  const dropped = [];
  const droppedInfo = [];
  const seen = new Set();
  const ctx = { problems, dropped, droppedInfo, seen, lint };
  const made = (rawSlides ?? []).map((raw, index) => slide(raw, index, ctx));
  const slides = made.filter((entry) => entry !== undefined);
  if (lint?.final === false)
    for (const d of droppedInfo)
      problems.push(
        d.kept
          ? {
              rule: "block.builds-ignored",
              slide: d.slide,
              block: d.block,
              message: `the ${d.kind} block was kept, but ${d.reason}`,
            }
          : {
              rule: "block.dropped",
              slide: d.slide,
              block: d.block,
              message: `a ${d.kind} block was dropped (its mark with it): ${d.reason}`,
            },
      );
  const photos = slides.reduce(
    (n, entry) => n + entry.blocks.filter((b) => b.kind === "photo").length,
    0,
  );
  if (photos > PHOTO_MAX)
    problems.push({
      rule: "deck.photos",
      message: `The class has ${photos} photo blocks; at most ${PHOTO_MAX} are allowed: keep the ${PHOTO_MAX} that help most and remove the rest (with their marks)`,
    });
  if (made[0]?.check !== undefined)
    problems.push({
      rule: "deck.first-check",
      message: "The first slide must have no check",
    });
  if (rawSlides) {
    const checks = made.filter((entry) => entry?.check !== undefined).length;
    // A slide that failed may have held a check: count only when all are whole.
    if (
      slides.length === made.length &&
      (checks < CLASSROOM_LIMITS.checks[0] ||
        checks > CLASSROOM_LIMITS.checks[1])
    )
      problems.push({
        rule: "deck.checks",
        message: `The class needs ${CLASSROOM_LIMITS.checks[0]}-${CLASSROOM_LIMITS.checks[1]} checks (it has ${checks})`,
      });
  }
  const rawReteach = own(value, "reteach");
  const reteach =
    rawReteach === undefined || rawReteach === null
      ? undefined
      : guard("deck.reteach", () => methodsOf(rawReteach, "reteach", 3));
  const rawDetours = own(value, "detours");
  const detours =
    rawDetours === undefined || rawDetours === null
      ? undefined
      : guard("deck.detours", () => detoursOf(rawDetours, slides));
  if (problems.length) throw bad(renderProblems(problems));
  // The app builds the list: the declared methods, then each new slide method.
  const methods = [...declared];
  for (const entry of slides)
    if (entry.method !== undefined && !methods.includes(entry.method))
      methods.push(entry.method);
  const deck = {
    v: 1,
    title,
    summary,
    minutes,
    slides,
    methods,
    ...(reteach ? { reteach } : {}),
    ...(detours?.length ? { detours } : {}),
  };
  if (
    new TextEncoder().encode(JSON.stringify(deck)).length >
    CLASSROOM_LIMITS.bytes
  )
    throw bad(`The class is larger than ${CLASSROOM_LIMITS.bytes} bytes`);
  return lint ? { deck, dropped, lint: lint.kept } : { deck, dropped };
}

/** Validates a classroom-turn reply for a request of `kind`. */
export function normalizeTeacherReply(value, kind) {
  if (!plain(value)) throw bad("The reply must be a JSON object");
  if (kind !== "question" && kind !== "check")
    throw bad("kind must be question or check");
  const extra = Object.keys(value).find((key) => !REPLY_KEYS.includes(key));
  if (extra !== undefined)
    throw bad(
      `a classroom reply records nothing: return only text, resume, resolved (questions) and verdict (checks), and remove "${extra.slice(0, 40)}"`,
    );
  const reply = {
    text: lessonText(
      own(value, "text"),
      "text",
      1,
      CLASSROOM_LIMITS.turnText,
      "block",
    ),
  };
  const resume = own(value, "resume");
  if (typeof resume !== "string" || !RESUMES.includes(resume))
    throw bad(`resume must be one of ${RESUMES.join(", ")}`);
  reply.resume = resume;
  const verdict = own(value, "verdict");
  if (kind === "check") {
    if (typeof verdict !== "string" || !VERDICTS.includes(verdict))
      throw bad(`a check reply needs a verdict: one of ${VERDICTS.join(", ")}`);
    reply.verdict = verdict;
  } else if (verdict !== undefined)
    throw bad("a question reply has no verdict: only a check is judged");
  const resolved = own(value, "resolved");
  if (kind === "question") {
    if (typeof resolved !== "boolean")
      throw bad(
        "a question reply needs resolved: true or false (false when the learner has not yet confirmed the confusion is cleared up)",
      );
    reply.resolved = resolved;
  } else if (resolved !== undefined)
    throw bad("a check reply has no resolved: only a question is resolved");
  return reply;
}

/** Code written as symbols in a teacher reply, which is spoken aloud: a
 * backtick, a code operator, an empty [] or {}, or a call such as size(null).
 * Big-O such as O(n) and a plural such as item(s) are speech, not code. */
const SPOKEN_CODE = [
  /`[^`]*`?/g,
  /(?:[!=]==?|\?\?|=>|&&|\|\|)/g,
  /\[\s*\]|\{\s*\}/g,
  /\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([^()\n]{0,40}\)/g,
];
export function spokenCodeSlips(text) {
  const found = [];
  for (const rule of SPOKEN_CODE)
    for (const m of String(text).matchAll(rule)) {
      const slip = m[0];
      if (/^O\(|\((?:e?s)\)$/.test(slip)) continue;
      if (!found.includes(slip)) found.push(slip);
    }
  return found;
}

/** A slide's narration and shown text as plain text, for a turn request. */
export function slidePlainText(slideEntry, hasPicture) {
  const spoken = parseScript(slideEntry.script).spoken;
  const full = slideEntry.blocks
    .map((block) => slideBlockText(block, hasPicture))
    .filter(Boolean)
    .join("\n\n");
  if (full.length <= SHOWN_MAX) return { spoken, shown: full };
  const cut = full.slice(0, SHOWN_MAX - 1);
  const safe = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return { spoken, shown: `${safe}…` };
}

// The lesson plan a live class is taught from (class-plan-schema.mjs) checks
// its exhibits, checks and methods with these same rules, so they are shared
// under names that say what they are rather than written twice.
export {
  blockLines as slideBlockFormatLines,
  check as normalizeCheck,
  figureNumbers as boardFigureNumbers,
  methodsOf as normalizeMethods,
  photoBlock as normalizePhotoBlock,
};
