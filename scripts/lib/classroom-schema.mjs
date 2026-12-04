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

export const CLASSROOM_LIMITS = Object.freeze({
  detours: 3,
  bytes: 64_000,
  slides: Object.freeze([3, 14]),
  blocksPerSlide: 6,
  script: Object.freeze([40, 1800]),
  checks: Object.freeze([2, 5]),
  turnText: 1500,
  learnerText: 2000,
  history: 6,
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
  "table",
  "steps",
]);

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
  return out;
}

/** The schema as the model is told it. Numbers come from the limits above so
 * the prompt and the validator cannot drift apart. */
export const CLASSROOM_FORMAT = [
  `The class is one JSON object: {"v":1,"title":string 3-100 characters,"summary":string up to 300,"minutes":integer 3-25,"methods":[1-6 distinct teaching methods you used, each one of ${CLASSROOM_METHODS.join(", ")}; the app adds every slide method to it],"reteach"?:[1-3 distinct methods from the same list: the methods the slides that explain the stuck points use; required exactly when payload.attemptRecord has stuck points, and never a method in payload.methodsTried],"detours"?:[at most ${CLASSROOM_LIMITS.detours} of {"topic":the key from payload.pathTopics of the earlier topic the skill belongs to,"skill":string 1-200 naming the skill,"slide":the id of the slide that teaches it}: every missing earlier skill the class teaches as a short detour, one entry per topic; never the class's own topic; omit it when there is no detour or no payload.pathTopics],"slides":[${CLASSROOM_LIMITS.slides[0]}-${CLASSROOM_LIMITS.slides[1]} slides]}. No other top-level key: never write knowledge, complete, outcome, help, mastery, findings, closes or resolved.`,
  `A slide is {"id":string,"title":string 1-80,"blocks":[0-${CLASSROOM_LIMITS.blocksPerSlide} blocks],"script":string,"method"?:the one teaching method the slide is built around, one of the methods above; required on every slide except the first and the last,"check"?:a check}. A slide id is lowercase letters, digits and hyphens, starts with a letter, at most 32 characters, unique in the class (for example "intro", "worked-example"). A slide may have no blocks (a title slide).`,
  `The script is what the teacher says aloud over the slide, in plain speech: ${CLASSROOM_LIMITS.script[0]}-${CLASSROOM_LIMITS.script[1]} characters once the marks are removed. It is spoken, so write no markdown, no lists, no emoji, and never read code or symbols one by one: say what the code does. Say what is on screen rather than "as you can see". The mark [[show N]] makes block N (0-based index into the slide's blocks) appear at that point in the narration. Put a mark between words, never inside one. Every block index appears exactly once, in increasing order, so a slide with 3 blocks has [[show 0]], [[show 1]] and [[show 2]] once each, in that order. Words before the first mark are spoken over the slide title alone. Never write any other double-bracket sequence.`,
  `A check is a question the teacher asks after the slide's narration. Two shapes: {"kind":"short","prompt":string 1-400,"answer":string 1-1500} or {"kind":"choice","prompt":string 1-400,"options":[2-4 of {"id":string (same pattern as a slide id, unique),"text":string 1-200}],"correctId":an option id,"answer":string 1-1500}. The answer is what a good answer says, in your own words; the learner sees it only after they answer or skip.`,
  `Write at least ${CLASSROOM_LIMITS.checks[0]} and at most ${CLASSROOM_LIMITS.checks[1]} checks in the whole class, at most one per slide. The first slide has no check.`,
  `A block is an object with a "kind". The kinds a slide may use, with every key and limit (never write diagram, predict or recall blocks here):`,
  ...blockLines(),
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
const REPLY_KEYS = ["text", "resume", "verdict", "requestId"];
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
      if (parts.length) parts[parts.length - 1].text += ` ${part.text}`;
      else parts.push({ text: part.text });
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

function slide(raw, index, dropped, seen) {
  const where = `slide ${index + 1}`;
  if (!plain(raw)) throw bad(`${where} must be an object`);
  const id = identifier(own(raw, "id"), `${where} id`);
  if (seen.has(id)) throw bad(`slide id ${id} is repeated`);
  seen.add(id);
  const title = lessonText(own(raw, "title"), `slide ${id} title`, 1, 80);
  const rawBlocks = own(raw, "blocks");
  if (!Array.isArray(rawBlocks))
    throw bad(`slide ${id} blocks must be an array`);
  if (rawBlocks.length > CLASSROOM_LIMITS.blocksPerSlide)
    throw bad(
      `slide ${id} has more than ${CLASSROOM_LIMITS.blocksPerSlide} blocks`,
    );
  const script = parseScript(
    lessonText(own(raw, "script"), `slide ${id} script`, 0, 3000),
  );
  const [low, high] = CLASSROOM_LIMITS.script;
  if (script.spoken.length < low || script.spoken.length > high)
    throw bad(
      `slide ${id} script must be ${low}-${high} characters once the marks are removed (it is ${script.spoken.length})`,
    );
  checkMarks(script.marks, rawBlocks.length, id);
  const blocks = [];
  const renumber = new Map();
  rawBlocks.forEach((rawBlock, at) => {
    const kind = plain(rawBlock) ? own(rawBlock, "kind") : undefined;
    const note = (reason) =>
      dropped.push(`${lessonBlockKey(id, at)}:${kindLabel(kind)}: ${reason}`);
    if (typeof kind !== "string" || !SLIDE_BLOCK_KINDS.includes(kind))
      return note(
        plain(rawBlock) ? "not a block kind a slide can show" : "not a block",
      );
    try {
      const block = normalizeLessonBlock(rawBlock);
      renumber.set(at, blocks.length);
      blocks.push(block);
    } catch (error) {
      note(error instanceof Error ? error.message : String(error));
    }
  });
  const out = {
    id,
    title,
    blocks,
    script: rewriteScript(script, renumber),
  };
  const method = own(raw, "method");
  if (method !== undefined && method !== null) {
    if (typeof method !== "string" || !CLASSROOM_METHODS.includes(method))
      throw bad(
        `slide ${id} method must be one of ${CLASSROOM_METHODS.join(", ")}`,
      );
    out.method = method;
  }
  const rawCheck = own(raw, "check");
  if (rawCheck !== undefined && rawCheck !== null)
    out.check = check(rawCheck, `slide ${id}`);
  return out;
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

/** Rebuilds a deck field by field. Throws when a core field breaks a rule;
 * an invalid optional block is dropped with its mark and named in `dropped`. */
export function normalizeDeck(value) {
  if (!plain(value)) throw bad("The class must be a JSON object");
  const keys = Object.keys(value);
  const forbidden = keys.find((key) => FORBIDDEN.includes(key));
  if (forbidden !== undefined)
    throw bad(
      `The class must not contain "${forbidden.slice(0, 40)}": a class teaches and never records knowledge, completion, an outcome, help, mastery, findings or a closed gap`,
    );
  const unknown = keys.find((key) => !TOPLEVEL.includes(key));
  if (unknown !== undefined)
    throw bad(
      `The class has an unknown top-level key (allowed: ${TOPLEVEL.join(", ")})`,
    );
  if (own(value, "v") !== 1) throw bad("v must be 1");
  const title = lessonText(own(value, "title"), "title", 3, 100);
  const summary = lessonText(own(value, "summary"), "summary", 0, 300);
  const minutes = integer(own(value, "minutes"), "minutes", 3, 25);
  const rawSlides = listOf(
    own(value, "slides"),
    "slides",
    CLASSROOM_LIMITS.slides[0],
    CLASSROOM_LIMITS.slides[1],
  );
  const declared = methodsOf(own(value, "methods"));
  const dropped = [];
  const seen = new Set();
  const slides = rawSlides.map((raw, index) =>
    slide(raw, index, dropped, seen),
  );
  // The app builds the list: the declared methods, then each new slide method.
  const methods = [...declared];
  for (const entry of slides)
    if (entry.method !== undefined && !methods.includes(entry.method))
      methods.push(entry.method);
  if (slides[0].check !== undefined)
    throw bad("The first slide must have no check");
  const checks = slides.filter((entry) => entry.check !== undefined).length;
  if (
    checks < CLASSROOM_LIMITS.checks[0] ||
    checks > CLASSROOM_LIMITS.checks[1]
  )
    throw bad(
      `The class needs ${CLASSROOM_LIMITS.checks[0]}-${CLASSROOM_LIMITS.checks[1]} checks (it has ${checks})`,
    );
  const rawReteach = own(value, "reteach");
  const reteach =
    rawReteach === undefined || rawReteach === null
      ? undefined
      : methodsOf(rawReteach, "reteach", 3);
  const rawDetours = own(value, "detours");
  const detours =
    rawDetours === undefined || rawDetours === null
      ? undefined
      : detoursOf(rawDetours, slides);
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
  return { deck, dropped };
}

/** Validates a classroom-turn reply for a request of `kind`. */
export function normalizeTeacherReply(value, kind) {
  if (!plain(value)) throw bad("The reply must be a JSON object");
  if (kind !== "question" && kind !== "check")
    throw bad("kind must be question or check");
  const extra = Object.keys(value).find((key) => !REPLY_KEYS.includes(key));
  if (extra !== undefined)
    throw bad(
      `a classroom reply records nothing: return only text, resume and verdict, and remove "${extra.slice(0, 40)}"`,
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
  return reply;
}

/** A slide's narration and shown text as plain text, for a turn request. */
export function slidePlainText(slideEntry) {
  const spoken = parseScript(slideEntry.script).spoken;
  const full = slideEntry.blocks
    .map(lessonBlockText)
    .filter(Boolean)
    .join("\n\n");
  if (full.length <= SHOWN_MAX) return { spoken, shown: full };
  const cut = full.slice(0, SHOWN_MAX - 1);
  const safe = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return { spoken, shown: `${safe}…` };
}
