/**
 * The lesson plan a live class is taught from (docs/LIVE_TUTOR_PLAN.md, "The
 * lesson plan"). Unlike a classroom deck it holds no narration: the tutor
 * writes every spoken word during the class. The plan is only what must be
 * right before anyone speaks: the ordered teaching points with their verified
 * facts, the visuals ("exhibits") the tutor may put on screen by id, and the
 * checks with their answer keys.
 *
 * Like a deck it is data, never markup, and is rebuilt field by field so
 * nothing the model invents survives. An exhibit's block is a deck slide's
 * block and is checked by the same code (classroom-schema.mjs and the lesson
 * schema), so the two cannot drift apart; svg and photo exhibits stay briefs
 * until the figure pass fills them.
 *
 * Dependency free apart from the sibling schemas, so the bridge (Node) and the
 * browser can both import it. Types: scripts/lib/class-plan-schema.d.mts.
 */
import {
  CLASSROOM_LIMITS,
  CLASSROOM_METHODS,
  PHOTO_MAX,
  SLIDE_BLOCK_KINDS,
  TOPIC_KEY,
  boardFigureNumbers,
  normalizeCheck,
  normalizeMethods,
  normalizePhotoBlock,
  numbersIn,
  renderProblems,
  slideBlockFormatLines,
  slideBlockText,
} from "./classroom-schema.mjs";
import { lessonText, normalizeLessonBlock } from "./lesson-schema.mjs";
import {
  applyChange,
  changeWithout,
  isInvisible,
  lintBoard,
} from "./board-schema.mjs";
import { parseSvg, svgText } from "./svg-safe.mjs";

export const CLASS_PLAN_VERSION = 1;

export const CLASS_PLAN_LIMITS = Object.freeze({
  /** The whole plan as JSON. */
  bytes: 48_000,
  /** One lecture: about 30 minutes of material; a topic's last lecture may
   * be shorter. A plan stored before lectures existed (3-25) still reads. */
  minutes: Object.freeze([3, 35]),
  /** Fewer minutes than this in a lecture that is not its topic's last is a
   * soft fault (lintClassPlan): one correction, never the class. */
  shortLecture: 20,
  /** A lecture's number among its topic's lectures (MAX_LECTURES of
   * src/live-series.ts). */
  part: Object.freeze([1, 20]),
  /** What a lecture that is not its topic's last leaves for later ones. */
  later: Object.freeze([1, 8]),
  laterChars: 200,
  points: Object.freeze([3, 12]),
  goalChars: 300,
  facts: Object.freeze([1, 8]),
  factChars: 400,
  exampleChars: 1500,
  misconceptions: 4,
  misconceptionChars: 300,
  /** The most exhibits one point may name. */
  exhibitsPerPoint: 4,
  exhibits: Object.freeze([1, 16]),
  exhibitTitleChars: 80,
  /** A prose or callout exhibit is a label, as on a slide. */
  labelChars: CLASSROOM_LIMITS.labelChars,
  photos: PHOTO_MAX,
  checks: CLASSROOM_LIMITS.checks,
  detours: CLASSROOM_LIMITS.detours,
  /** The most characters of one exhibit's content the tutor is told. */
  digestChars: 1200,
  /** The most characters of one part's label (exhibitParts). */
  partLabelChars: 80,
});

/** The code every error thrown by normalizeClassPlan carries. */
export const CLASS_PLAN_INVALID = "CLASS_PLAN_INVALID";

/** A slide made during a live class, on the tutor's request (operation
 * `class-exhibit`): one exhibit outside the plan, with the facts it relies
 * on. Its id is its own namespace ("y1".."y99"; an earlier build stopped at
 * "y9"), so nothing recorded against a plan exhibit's "x" id changes
 * meaning. */
export const MADE_EXHIBIT_ID = /^y[1-9][0-9]?$/;
export const MADE_EXHIBIT_LIMITS = Object.freeze({
  /** The exhibit as written (title, block and facts) as JSON; a drawn svg or
   * a found photo is added after this is checked. */
  bytes: 12_000,
  /** The statements the slide relies on. */
  facts: Object.freeze([1, 4]),
  factChars: 400,
  /** The progress lines the reply leads with, each at most `lineChars`. */
  lines: Object.freeze([1, 4]),
  lineChars: 80,
  /** The whole progress text. */
  textChars: 400,
});

const L = CLASS_PLAN_LIMITS;
const M = MADE_EXHIBIT_LIMITS;

/** The block lines are the deck's own, so a block is described to the model
 * exactly as it is validated. The one wording changed is the photo line's
 * "narration", a word that belongs to the scripted class: a plan has none. */
const blockLines = () =>
  slideBlockFormatLines().map((line) =>
    line.replace(
      "the narration never depends on it",
      "the teaching never depends on it",
    ),
  );

/** The plan as the model is told it. Numbers come from the limits above so
 * the prompt and the validator cannot drift apart. */
export const CLASS_PLAN_FORMAT = [
  `The lesson plan is one JSON object: {"v":${CLASS_PLAN_VERSION},"title":string 3-100 characters,"summary":string up to 300,"minutes":integer ${L.minutes[0]}-${L.minutes[1]},"part":integer ${L.part[0]}-${L.part[1]}, this class's number among the topic's classes (payload.series.part, or 1 when there is no payload.series),"lastPart":boolean, true when this class finishes teaching what the topic's objectives need and false when another class must follow,"later"?:[${L.later[0]}-${L.later[1]} strings of 1-${L.laterChars}: what the topic's next classes still have to teach, in teaching order; written when lastPart is false and never when it is true],"priorObjectives"?:array of exact objective ids omitted based on prior class evidence,"methods":[1-6 distinct teaching methods the plan is built around, each one of ${CLASSROOM_METHODS.join(", ")}],"detours"?:[at most ${L.detours} of {"topic":the key from payload.pathTopics of the earlier topic the skill belongs to,"skill":string 1-200 naming the skill,"point":the id of the point that teaches it}: every missing earlier skill the class teaches as a short detour, one entry per topic; never the class's own topic; omit it when there is no detour or no payload.pathTopics],"points":[${L.points[0]}-${L.points[1]} points, in teaching order],"exhibits":[${L.exhibits[0]}-${L.exhibits[1]} exhibits],"checks":[${L.checks[0]}-${L.checks[1]} checks]}. No other top-level key: never write knowledge, complete, outcome, help, mastery, findings, closes or resolved.`,
  `The plan is what a tutor teaches from, live, in their own words. Write no narration, no script and no sentences to read aloud anywhere in it: only what must be true, what to show and what to ask.`,
  `Optional priorObjectives is an array of exact ids from payload.topic.objectives for objectives omitted from the teaching points because prior class evidence directly demonstrates them. It records the evidence used to route this class; it is not a mastery claim. Omit it when no objective is left out for this reason.`,
  `A point is {"id":string,"goal":string 1-${L.goalChars} saying what the learner can do or explain once the point is taught,"facts":[${L.facts[0]}-${L.facts[1]} strings of 1-${L.factChars}: the statements to teach, each one checked and true on its own],"example"?:string 1-${L.exampleChars}, a worked example with its real values and its result,"misconceptions"?:[at most ${L.misconceptions} strings of 1-${L.misconceptionChars}: a wrong belief a learner is likely to hold, and what is true instead],"exhibits":[0-${L.exhibitsPerPoint} exhibit ids, the visuals this point is taught with, in the order they are shown],"check"?:the id of the one check asked once this point is taught}. Point ids are "p1", "p2", "p3" and so on in teaching order; exhibit ids are "x1", "x2" and so on; check ids are "c1", "c2" and so on. Every id is unique.`,
  `An exhibit is {"id":string,"title"?:string 1-${L.exhibitTitleChars},"block":one block}: one visual, made before the class and put on screen by its id. It is for code (hard to follow when only spoken) and for figures that show a concept (board, table, steps, a free-form svg, or at most ${L.photos} real photographs). A prose or callout exhibit is only a short label or key term of at most ${L.labelChars} characters, never full sentences. Every exhibit is named by at least one point, and an exhibit never shows the answer to a check before that check is asked.`,
  `A check is {"id":string} plus one of two shapes: {"kind":"short","prompt":string 1-400,"answer":string 1-1500} or {"kind":"choice","prompt":string 1-400,"options":[2-4 of {"id":string (lowercase letters, digits and hyphens, starts with a letter, unique),"text":string 1-200}],"correctId":an option id,"answer":string 1-1500}. The answer is the answer key: everything a fully right answer says, in your own words, exact enough to judge an answer against. Whatever a short check's key requires, its prompt asks for. Every check is named by exactly one point.`,
  `A block is an object with a "kind". The kinds an exhibit may use, with every key and limit (never write diagram, predict or recall blocks here):`,
  ...blockLines(),
  `In an svg exhibit's "shows", name every labelled part of the figure, so the drawing step gives each one its own id and the tutor can point at it.`,
  `Every string is plain text: no control characters other than newline and tab, no bidirectional override characters, no HTML. Any field, block or id that breaks a rule makes the whole plan unusable. The whole plan is at most ${L.bytes} bytes of JSON.`,
].join("\n");

/** One slide made during a class, as the model is told it. The block lines
 * are the plan's (and so the deck's) own, so the prompt and the validator
 * cannot drift apart. */
export const MADE_EXHIBIT_FORMAT = [
  `The slide is one JSON object: {"title"?:string 1-${L.exhibitTitleChars}, a short heading the learner sees above it,"block":one block,"facts":[${M.facts[0]}-${M.facts[1]} strings of 1-${M.factChars}: the statements the slide relies on, each one checked and true on its own, with every value the slide shows that is not already in payload.point.facts or payload.planFacts]}. No other key.`,
  `A prose or callout slide is only a short label or key term of at most ${L.labelChars} characters, never full sentences: a slide that needs sentences is the wrong kind.`,
  `A block is an object with a "kind". The kinds a slide may use, with every key and limit (never write diagram, predict or recall blocks here):`,
  ...blockLines(),
  `In an svg slide's "shows", name every labelled part of the figure, so the drawing step gives each one its own id and the tutor can point at it.`,
  `Every string is plain text: no control characters other than newline and tab, no bidirectional override characters, no HTML. The slide is at most ${M.bytes} bytes of JSON.`,
].join("\n");

const TOPLEVEL = [
  "v",
  "title",
  "summary",
  "minutes",
  "part",
  "lastPart",
  "later",
  "priorObjectives",
  "methods",
  "detours",
  "points",
  "exhibits",
  "checks",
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
const POINT_KEYS = [
  "id",
  "goal",
  "facts",
  "example",
  "misconceptions",
  "exhibits",
  "check",
];
const EXHIBIT_KEYS = ["id", "title", "block", "walkthrough"];
const DETOUR_KEYS = ["topic", "skill", "point"];
// One letter and a number from 1 to 99 with no leading zero: "p1", "x12".
const POINT_ID = /^p[1-9]\d?$/;
const EXHIBIT_ID = /^x[1-9]\d?$/;
const CHECK_ID = /^c[1-9]\d?$/;

const bad = (message) => new Error(message);
const plain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const own = (object, key) =>
  Object.hasOwn(object, key) ? object[key] : undefined;
const given = (value) => value !== undefined && value !== null;
const reason = (error) =>
  error instanceof Error ? error.message : String(error);
/** Names a model-written key or kind without echoing more than a short,
 * harmless piece of it. */
const clip = (value) =>
  typeof value === "string"
    ? value.replace(/[^\w-]/g, "?").slice(0, 24)
    : "unknown";

/** The error normalizeClassPlan throws: coded, with each problem on its own
 * so a caller can count or log them without parsing the message. */
function invalid(problems) {
  return Object.assign(bad(renderProblems(problems)), {
    code: CLASS_PLAN_INVALID,
    problems: problems.map((p) => p.message),
  });
}

function listOf(value, label, min, max) {
  if (!Array.isArray(value)) throw bad(`${label} must be an array`);
  if (value.length < min || value.length > max)
    throw bad(
      `${label} must hold ${min}-${max} items (it has ${value.length})`,
    );
  return value;
}

/** An entry's id: the right letter and a number, and not used before. */
function entryId(raw, pattern, letter, label, seen) {
  const id = own(raw, "id");
  if (typeof id !== "string" || !pattern.test(id))
    throw bad(
      `${label} id must be "${letter}" and a number, such as ${letter}1`,
    );
  if (seen.has(id)) throw bad(`the id ${id} is used twice`);
  seen.add(id);
  return id;
}

function noExtraKeys(raw, allowed, label) {
  const extra = Object.keys(raw).find((key) => !allowed.includes(key));
  if (extra !== undefined)
    throw bad(
      `${label} has an unknown key "${clip(extra)}" (allowed: ${allowed.join(", ")})`,
    );
}

/** One exhibit block, checked exactly as a deck slide's block is: the same
 * kinds, the same validators, and the same label limit on prose and callout.
 * `builds` is a slide-only key (one code block replacing the one before it on
 * the same slide), so it is never carried onto an exhibit. */
function exhibitBlock(raw) {
  if (!plain(raw)) throw bad("the block must be an object");
  const kind = own(raw, "kind");
  if (typeof kind !== "string" || !SLIDE_BLOCK_KINDS.includes(kind))
    throw bad(
      `the block kind must be one of ${SLIDE_BLOCK_KINDS.join(", ")} (it is ${clip(kind)})`,
    );
  const block =
    kind === "photo" ? normalizePhotoBlock(raw) : normalizeLessonBlock(raw);
  if (
    (block.kind === "prose" || block.kind === "callout") &&
    block.text.length > L.labelChars
  )
    throw bad(
      `a ${block.kind} exhibit is a label of at most ${L.labelChars} characters (it is ${block.text.length}); longer wording belongs in a point's facts`,
    );
  return block;
}

const MADE_KEYS = ["id", "title", "block", "facts"];

/**
 * One exhibit on its own, checked by exactly the rules a plan's exhibit is:
 * `{id?, title?, block, facts?}`. Used for a slide made during a class
 * (operation `class-exhibit`, src/live-exhibit.ts) and for reading one back
 * from a stored class.
 *
 *   id     optional; when given, a plan id ("x3") or a made one ("y1").
 *   facts  optional; when given, 1-4 statements of 1-400 characters.
 *
 * `options.final: true` is the last attempt: text a board figure's layout
 * lint faults is removed, as the plan's final read does (the block is never
 * dropped: it is the whole exhibit). `options.stored: true` reads one back
 * after the figure pass, so the byte cap (which bounds what the model writes,
 * not the drawn svg or found photo added to it) is not applied. Throws ONE
 * error (code CLASS_PLAN_INVALID, `problems` listing each fault).
 */
export function normalizeExhibit(raw, options = {}) {
  if (!plain(raw))
    throw invalid([
      { rule: "exhibit.shape", message: "The slide must be a JSON object" },
    ]);
  const problems = [];
  const fault = (rule, text) => problems.push({ rule, message: text });
  const guard = (rule, fn) => {
    try {
      return fn();
    } catch (error) {
      fault(rule, reason(error));
      return undefined;
    }
  };
  guard("exhibit.keys", () => noExtraKeys(raw, MADE_KEYS, "the slide"));
  const rawId = own(raw, "id");
  const id = given(rawId)
    ? guard("exhibit.id", () => {
        if (
          typeof rawId !== "string" ||
          !(EXHIBIT_ID.test(rawId) || MADE_EXHIBIT_ID.test(rawId))
        )
          throw bad('the slide id must be "x" or "y" and a number, such as y1');
        return rawId;
      })
    : undefined;
  const rawTitle = own(raw, "title");
  const title = given(rawTitle)
    ? guard("exhibit.title", () =>
        lessonText(rawTitle, "title", 1, L.exhibitTitleChars),
      )
    : undefined;
  const block = guard("exhibit.block", () => exhibitBlock(own(raw, "block")));
  const rawFacts = own(raw, "facts");
  const facts = given(rawFacts)
    ? guard("exhibit.facts", () =>
        listOf(rawFacts, "facts", M.facts[0], M.facts[1]).map((fact) =>
          lessonText(fact, "fact", 1, M.factChars, "block"),
        ),
      )
    : undefined;
  if (problems.length) throw invalid(problems);
  let exhibit = {
    ...(id === undefined ? {} : { id }),
    ...(title === undefined ? {} : { title }),
    block,
    ...(facts === undefined ? {} : { facts }),
  };
  if (options.final === true) exhibit = withoutFaultedText(exhibit);
  if (options.stored !== true) {
    const bytes = new TextEncoder().encode(JSON.stringify(exhibit)).length;
    if (bytes > M.bytes)
      throw invalid([
        {
          rule: "exhibit.bytes",
          message: `The slide is ${bytes} bytes of JSON; the most allowed is ${M.bytes}: show less on it`,
        },
      ]);
  }
  return exhibit;
}

/** True when the exhibit has something to put on screen: a figure that is
 * still only a brief, or a photo whose picture was not found or whose bytes
 * are gone (`hasPicture` says no), shows nothing. */
export function exhibitReady(exhibit, hasPicture) {
  const { block } = exhibit;
  if (block.kind === "svg") return typeof block.svg === "string";
  if (block.kind === "photo")
    return (
      block.picture !== undefined &&
      (typeof hasPicture !== "function" || hasPicture(block.picture.id))
    );
  return true;
}

/** The plan without the exhibits named in `ids`: each is taken out of the
 * list and out of every point that named it. A new plan; the other ids keep
 * their values (ids need not be consecutive), so nothing already recorded
 * against an id changes meaning. Used when a figure cannot be drawn or a
 * photo cannot be found. The result may hold no exhibit at all; read such a
 * plan back with normalizeClassPlan's `stored: true`. */
export function dropExhibits(plan, ids) {
  const gone = new Set(ids);
  return {
    ...plan,
    points: plan.points.map((point) => ({
      ...point,
      exhibits: point.exhibits.filter((id) => !gone.has(id)),
    })),
    exhibits: plan.exhibits.filter((exhibit) => !gone.has(exhibit.id)),
  };
}

/**
 * Rebuilds a plan field by field. Throws ONE error (code CLASS_PLAN_INVALID,
 * `problems` listing each fault) whose message names every hard problem,
 * grouped and capped as a deck's are, so a correction round can quote it.
 *
 * `options.topic` is the class's own path topic key ("PY:T05"): a detour may
 * not name it. `options.final: true` is the last attempt: an exhibit whose
 * block is unusable is left out (with every mention of it) and named in
 * `dropped` instead of failing the plan, and a board figure's text elements
 * that the layout lint faults are removed, as a deck does. Without it every
 * fault is hard, so the model repairs it; soft problems are lintClassPlan's.
 * `options.stored: true` reads a plan back after the figure pass, which may
 * have dropped every exhibit (dropExhibits): the list may then be empty.
 */
export function normalizeClassPlan(raw, options = {}) {
  if (!plain(raw))
    throw invalid([
      { rule: "plan.shape", message: "The lesson plan must be a JSON object" },
    ]);
  const final = options.final === true;
  const problems = [];
  const dropped = [];
  /** Why an optional walkthrough or check authoring field was left out. */
  const notes = [];
  const fault = (rule, text) => problems.push({ rule, message: text });
  const guard = (rule, fn) => {
    try {
      return fn();
    } catch (error) {
      fault(rule, reason(error));
      return undefined;
    }
  };

  const keys = Object.keys(raw);
  const forbidden = keys.find((key) => FORBIDDEN.includes(key));
  if (forbidden !== undefined)
    fault(
      "plan.forbidden-key",
      `The lesson plan must not contain "${forbidden}": a plan says what to teach and never records knowledge, completion, an outcome, help, mastery, findings or a closed gap`,
    );
  const unknown = keys.find(
    (key) => !TOPLEVEL.includes(key) && !FORBIDDEN.includes(key),
  );
  if (unknown !== undefined)
    fault(
      "plan.unknown-key",
      `The lesson plan has an unknown top-level key "${clip(unknown)}" (allowed: ${TOPLEVEL.join(", ")})`,
    );
  if (own(raw, "v") !== CLASS_PLAN_VERSION)
    fault("plan.version", `v must be ${CLASS_PLAN_VERSION}`);
  const title = guard("plan.title", () =>
    lessonText(own(raw, "title"), "title", 3, 100),
  );
  const summary = guard("plan.summary", () =>
    lessonText(own(raw, "summary"), "summary", 0, 300),
  );
  const minutes = guard("plan.minutes", () => {
    const value = own(raw, "minutes");
    if (
      !Number.isInteger(value) ||
      value < L.minutes[0] ||
      value > L.minutes[1]
    )
      throw bad(`minutes must be an integer ${L.minutes[0]}-${L.minutes[1]}`);
    return value + 0;
  });
  const methods = guard("plan.methods", () =>
    normalizeMethods(own(raw, "methods")),
  );
  // Which lecture of its topic this is. A plan that does not say (every plan
  // stored before lectures existed) is lecture 1 and its topic's last.
  const rawPart = own(raw, "part");
  const part = given(rawPart)
    ? guard("plan.part", () => {
        if (
          !Number.isInteger(rawPart) ||
          rawPart < L.part[0] ||
          rawPart > L.part[1]
        )
          throw bad(`part must be an integer ${L.part[0]}-${L.part[1]}`);
        return rawPart + 0;
      })
    : undefined;
  const rawLast = own(raw, "lastPart");
  const lastPart = given(rawLast)
    ? guard("plan.lastPart", () => {
        if (typeof rawLast !== "boolean")
          throw bad("lastPart must be true or false");
        return rawLast;
      })
    : undefined;
  const rawLater = own(raw, "later");
  const later = guard("plan.later", () => {
    // A lastPart that is not a boolean is its own fault; later is judged
    // only against a readable one.
    if (given(rawLast) && lastPart === undefined) return undefined;
    if (lastPart === false) {
      if (!given(rawLater))
        throw bad(
          "later is required when lastPart is false: list what the topic's next classes still have to teach",
        );
      return listOf(rawLater, "later", L.later[0], L.later[1]).map((text) =>
        lessonText(text, "later item", 1, L.laterChars),
      );
    }
    if (given(rawLater))
      throw bad(
        "later is written only when lastPart is false: a class that finishes the topic leaves nothing for later",
      );
    return undefined;
  });
  const rawPriorObjectives = own(raw, "priorObjectives");
  const priorObjectives = given(rawPriorObjectives)
    ? guard("plan.priorObjectives", () => {
        const ids = listOf(rawPriorObjectives, "priorObjectives", 1, 100);
        const seen = new Set();
        return ids.map((id) => {
          if (
            typeof id !== "string" ||
            id.length > 80 ||
            !/^[A-Za-z0-9][A-Za-z0-9:._-]*$/.test(id)
          )
            throw bad("each prior objective must be a topic objective id");
          if (seen.has(id)) throw bad(`prior objective ${id} is listed twice`);
          if (
            Array.isArray(options.objectiveIds) &&
            !options.objectiveIds.includes(id)
          )
            throw bad(
              `prior objective ${id} is not in payload.topic.objectives`,
            );
          seen.add(id);
          return id;
        });
      })
    : undefined;

  // Exhibits. `declared` holds every id that was written, usable or not, so a
  // point naming a broken exhibit is not also told the exhibit does not exist.
  const rawExhibits = guard("plan.exhibits", () =>
    listOf(
      own(raw, "exhibits"),
      "exhibits",
      options.stored === true ? 0 : L.exhibits[0],
      L.exhibits[1],
    ),
  );
  const declaredExhibits = new Set();
  const lost = new Set();
  const exhibits = [];
  (rawExhibits ?? []).forEach((entry, index) => {
    const at = `exhibits[${index}]`;
    if (!plain(entry)) return fault("exhibit.shape", `${at} must be an object`);
    const id = guard("exhibit.id", () =>
      entryId(entry, EXHIBIT_ID, "x", at, declaredExhibits),
    );
    const name = id === undefined ? at : `exhibit ${id}`;
    const before = problems.length;
    guard("exhibit.keys", () => noExtraKeys(entry, EXHIBIT_KEYS, name));
    const rawTitle = own(entry, "title");
    const shownTitle = given(rawTitle)
      ? guard("exhibit.title", () =>
          lessonText(rawTitle, `${name} title`, 1, L.exhibitTitleChars),
        )
      : undefined;
    let block;
    try {
      block = exhibitBlock(own(entry, "block"));
    } catch (error) {
      const rawBlock = own(entry, "block");
      const kind = plain(rawBlock) ? clip(own(rawBlock, "kind")) : "no block";
      const text = `${name} (${kind}): ${reason(error)}`;
      // On the last attempt one unusable visual must not cost the learner the
      // whole class: it is left out and the points teach without it.
      if (final && id !== undefined) {
        lost.add(id);
        dropped.push(text);
      } else fault("exhibit.block", text);
    }
    if (id === undefined || block === undefined || problems.length > before)
      return undefined;
    // The walkthrough is optional and never fails the plan: one that is not
    // whole is left out, and the lint names why (one correction round).
    let walkthrough;
    const rawWalkthrough = own(entry, "walkthrough");
    if (given(rawWalkthrough)) {
      try {
        walkthrough = normalizeWalkthrough(
          rawWalkthrough,
          { id, block },
          (note) => notes.push(`${name} walkthrough: ${note}`),
        );
      } catch (error) {
        notes.push(`${name} walkthrough left out: ${reason(error)}`);
      }
    }
    exhibits.push({
      id,
      ...(shownTitle === undefined ? {} : { title: shownTitle }),
      block,
      ...(walkthrough === undefined ? {} : { walkthrough }),
    });
  });

  // Checks.
  const rawChecks = guard("plan.checks", () =>
    listOf(own(raw, "checks"), "checks", L.checks[0], L.checks[1]),
  );
  const declaredChecks = new Set();
  const checks = [];
  (rawChecks ?? []).forEach((entry, index) => {
    const at = `checks[${index}]`;
    if (!plain(entry)) return fault("check.shape", `${at} must be an object`);
    const id = guard("check.id", () =>
      entryId(entry, CHECK_ID, "c", at, declaredChecks),
    );
    const base = Object.fromEntries(
      Object.entries(entry).filter(
        ([key]) => !CHECK_AUTHORING_KEYS.includes(key),
      ),
    );
    const made = guard("check.body", () =>
      normalizeCheck(base, id === undefined ? at : `check ${id}`),
    );
    let authoring = {};
    if (CHECK_AUTHORING_KEYS.some((key) => given(own(entry, key)))) {
      try {
        authoring = normalizeCheckAuthoring(entry, exhibits);
      } catch (error) {
        notes.push(
          `check ${id ?? at} authoring fields left out: ${reason(error)}`,
        );
      }
    }
    if (id !== undefined && made !== undefined)
      checks.push({ id, ...made, ...authoring });
    return undefined;
  });

  // Points.
  const rawPoints = guard("plan.points", () =>
    listOf(own(raw, "points"), "points", L.points[0], L.points[1]),
  );
  const seenPoints = new Set();
  const points = [];
  (rawPoints ?? []).forEach((entry, index) => {
    const at = `points[${index}]`;
    if (!plain(entry)) return fault("point.shape", `${at} must be an object`);
    const before = problems.length;
    const id = guard("point.id", () =>
      entryId(entry, POINT_ID, "p", at, seenPoints),
    );
    const name = id === undefined ? at : `point ${id}`;
    guard("point.keys", () => noExtraKeys(entry, POINT_KEYS, name));
    const out = { id };
    out.goal = guard("point.goal", () =>
      lessonText(own(entry, "goal"), `${name} goal`, 1, L.goalChars),
    );
    out.facts = guard("point.facts", () =>
      listOf(own(entry, "facts"), `${name} facts`, L.facts[0], L.facts[1]).map(
        (fact) => lessonText(fact, `${name} fact`, 1, L.factChars, "block"),
      ),
    );
    const example = own(entry, "example");
    if (given(example))
      out.example = guard("point.example", () =>
        lessonText(example, `${name} example`, 1, L.exampleChars, "block"),
      );
    const misconceptions = own(entry, "misconceptions");
    if (given(misconceptions)) {
      const made = guard("point.misconceptions", () =>
        listOf(
          misconceptions,
          `${name} misconceptions`,
          0,
          L.misconceptions,
        ).map((text) =>
          lessonText(
            text,
            `${name} misconception`,
            1,
            L.misconceptionChars,
            "block",
          ),
        ),
      );
      if (made?.length) out.misconceptions = made;
    }
    out.exhibits =
      guard("point.exhibits", () => {
        const list = own(entry, "exhibits");
        if (!given(list)) return [];
        const ids = [];
        for (const ref of listOf(
          list,
          `${name} exhibits`,
          0,
          L.exhibitsPerPoint,
        )) {
          if (typeof ref !== "string" || !declaredExhibits.has(ref))
            throw bad(
              `${name} names the exhibit ${clip(ref)}, which is not in exhibits`,
            );
          if (ids.includes(ref))
            throw bad(`${name} names the exhibit ${ref} twice`);
          ids.push(ref);
        }
        return ids;
      }) ?? [];
    const ref = own(entry, "check");
    if (given(ref))
      out.check = guard("point.check", () => {
        if (typeof ref !== "string" || !declaredChecks.has(ref))
          throw bad(
            `${name} names the check ${clip(ref)}, which is not in checks`,
          );
        return ref;
      });
    if (id !== undefined && problems.length === before) points.push(out);
    return undefined;
  });

  // The cross-references are judged only when every entry came out whole: a
  // point that failed may be the one that named a check or an exhibit.
  const whole =
    rawPoints !== undefined &&
    rawExhibits !== undefined &&
    rawChecks !== undefined &&
    points.length === rawPoints.length &&
    checks.length === rawChecks.length &&
    exhibits.length + lost.size === rawExhibits.length;
  if (whole) {
    for (const entry of checks) {
      const users = points.filter((p) => p.check === entry.id).map((p) => p.id);
      if (users.length === 0)
        fault(
          "check.unused",
          `check ${entry.id} is not named by any point: exactly one point asks each check`,
        );
      else if (users.length > 1)
        fault(
          "check.shared",
          `check ${entry.id} is named by ${users.join(" and ")}: exactly one point asks each check`,
        );
    }
    for (const entry of exhibits)
      if (!points.some((p) => p.exhibits.includes(entry.id)))
        fault(
          "exhibit.unused",
          `exhibit ${entry.id} is not named by any point: every exhibit belongs to at least one point`,
        );
  }
  const photos = exhibits.filter((e) => e.block.kind === "photo").length;
  if (photos > L.photos)
    fault(
      "plan.photos",
      `The plan has ${photos} photo exhibits; at most ${L.photos} are allowed: keep the ${L.photos} that help most`,
    );
  if (final && rawExhibits !== undefined && exhibits.length < L.exhibits[0])
    fault(
      "plan.exhibits",
      `The plan has no usable exhibit: ${dropped.join("; ")}`,
    );

  const rawDetours = own(raw, "detours");
  const detours = given(rawDetours)
    ? guard("plan.detours", () => {
        if (!Array.isArray(rawDetours) || rawDetours.length > L.detours)
          throw bad(`detours must be a list of at most ${L.detours}`);
        const out = [];
        rawDetours.forEach((entry, index) => {
          const at = `detours[${index}]`;
          if (!plain(entry)) throw bad(`${at} must be an object`);
          noExtraKeys(entry, DETOUR_KEYS, at);
          const topic = own(entry, "topic");
          if (typeof topic !== "string" || !TOPIC_KEY.test(topic))
            throw bad(`${at}.topic must be a topic key such as PY:T02`);
          if (topic === options.topic)
            throw bad(
              `detours names ${topic}, the class's own topic: a detour is to an earlier skill from another topic`,
            );
          const skill = lessonText(own(entry, "skill"), `${at}.skill`, 1, 200);
          const point = own(entry, "point");
          if (typeof point !== "string" || !seenPoints.has(point))
            throw bad(
              `${at}.point must be the id of the point that teaches it`,
            );
          if (out.some((d) => d.topic === topic))
            throw bad(
              `detours names ${topic} twice: one entry per earlier topic`,
            );
          out.push({ topic, skill, point });
        });
        return out;
      })
    : undefined;

  if (problems.length) throw invalid(problems);

  let plan = {
    v: CLASS_PLAN_VERSION,
    title,
    summary,
    minutes,
    ...(part === undefined ? {} : { part }),
    ...(lastPart === undefined ? {} : { lastPart }),
    ...(later === undefined ? {} : { later }),
    ...(priorObjectives?.length ? { priorObjectives } : {}),
    methods,
    ...(detours?.length ? { detours } : {}),
    points,
    exhibits,
    checks,
  };
  if (lost.size) plan = dropExhibits(plan, [...lost]);
  if (final)
    plan = { ...plan, exhibits: plan.exhibits.map(withoutFaultedText) };
  const bytes = new TextEncoder().encode(JSON.stringify(plan)).length;
  if (bytes > L.bytes)
    throw invalid([
      {
        rule: "plan.bytes",
        message: `The lesson plan is ${bytes} bytes of JSON; the most allowed is ${L.bytes}: shorten the longest exhibits and examples`,
      },
    ]);
  // The notes ride on the plan without being part of it (never stored or
  // copied): lintClassPlan reads them.
  if (notes.length)
    Object.defineProperty(plan, "walkthroughNotes", {
      value: notes,
      enumerable: false,
    });
  return { plan, dropped, notes };
}

/** A board exhibit without the free text elements its layout lint faults (the
 * figure and its shapes stay); any other exhibit unchanged. */
function withoutFaultedText(exhibit) {
  const { block } = exhibit;
  if (block.kind !== "board") return exhibit;
  const drop = [
    ...new Set(
      lintBoard(applyChange([], block.change, "tutor")).flatMap((p) => p.drop),
    ),
  ];
  if (!drop.length) return exhibit;
  return {
    ...exhibit,
    block: { ...block, change: changeWithout(block.change, drop) },
  };
}

/** Everything a point says in words, for the grounding lint. */
const pointWords = (point) =>
  [
    point.goal,
    ...point.facts,
    point.example ?? "",
    ...(point.misconceptions ?? []),
  ].join("\n");

/** An exhibit id spoken of in a learner's words ("in x10", "exhibit x2"); a
 * variable of that name in code is not preceded by one of these. */
const EXHIBIT_ID_NAMED = /\b(?:in|of|from|see|exhibit|slide)\s+(x\d{1,2})\b/gi;

/**
 * The soft problems of an accepted plan, each one sentence the model can act
 * on; empty when there are none. A lecture that is not its topic's last
 * and plans fewer than `shortLecture` minutes, and the same two lints a deck
 * has:
 *   layout     a board figure whose text overlaps, runs off the canvas and so
 *              on (lintBoard's rules);
 *   grounding  a number a board figure writes that none of the points using
 *              it state (in a goal, fact, example or misconception), nor
 *              their checks, nor another exhibit of theirs, so the tutor
 *              would point at a value the plan never vouches for. Whole
 *              numbers 0-9 are positions and steps and are ignored.
 * A caller treats them as hard on a first attempt and tolerates them on the
 * last (normalizeClassPlan with `final: true` has by then removed the text a
 * layout problem named).
 */
export function lintClassPlan(plan) {
  const out = [];
  // A class that is not its topic's last is about 30 minutes: a short one
  // splits the topic into more classes than it needs.
  if (plan.lastPart === false && plan.minutes < L.shortLecture)
    out.push(
      `plan.minutes is ${plan.minutes}, but a class that is not the topic's last plans about 30 minutes: move more of plan.later into this class, or set plan.lastPart to true if this class finishes the topic`,
    );
  // A check is shown to the learner as written, and they see exhibits by
  // title: an id in it ("the code in x10") means nothing to them.
  const ids = new Set(plan.exhibits.map((exhibit) => exhibit.id));
  for (const check of plan.checks) {
    const shown = [
      check.prompt,
      ...(check.options ?? []).map((option) => option.text),
    ].join("\n");
    const named = [...shown.matchAll(EXHIBIT_ID_NAMED)].find((m) =>
      ids.has(m[1]),
    );
    if (named)
      out.push(
        `check ${check.id} names the exhibit id ${named[1]}, which the learner never sees: say what it is in words, such as its title`,
      );
  }
  out.push(...(plan.walkthroughNotes ?? []), ...lintWalkthroughs(plan));
  const at = planBlocks(plan);
  for (const exhibit of plan.exhibits) {
    if (exhibit.block.kind !== "board") continue;
    const users = at.pointsOfExhibit(exhibit.id);
    const evidence = [];
    for (const point of users) {
      evidence.push(pointWords(point));
      const asked = point.check ? at.check(point.check) : undefined;
      if (asked) evidence.push(`${asked.prompt}\n${asked.answer}`);
      for (const id of point.exhibits) {
        const other = id === exhibit.id ? undefined : at.exhibit(id);
        if (other) evidence.push(slideBlockText(other.block));
      }
    }
    const found = boardLint(exhibit, evidence.join("\n"));
    for (const message of found.layout)
      out.push(`exhibit ${exhibit.id} (board): ${message}`);
    for (const n of found.ungrounded)
      out.push(
        `exhibit ${exhibit.id} (board) writes the number ${n}, which no point that uses it states: put it in a fact or example of ${users.map((p) => p.id).join(" or ") || "a point"}, or take it out of the figure`,
      );
  }
  return out;
}

/** How far over the request's `size.minutes` a class that finishes its
 * topic may plan before it counts as padded (lintLectureSize). */
export const LECTURE_SIZE_SLACK = 4;

/**
 * The soft problems of a plan against the request's `size` ({minutes,
 * finish}: the app's estimate of the most a class needs when what is left of
 * its topic is less than a lecture; src/live-series.ts, lectureSize). With
 * `finish` true (or absent, as in requests written before the field), what
 * is left is clearly less than a lecture: a class that splits off another
 * class anyway, or that finishes the topic in more than `size.minutes` plus
 * LECTURE_SIZE_SLACK, is named. With `finish` false the estimate is rough and
 * caps padding only: a class that splits the topic is accepted (the 30-minute
 * rule then sizes it), and one that finishes the topic is held to the same
 * cap. Each is one sentence the model can act on; empty when the request has
 * no size or the plan keeps to it. A caller treats them as hard on a first
 * attempt and tolerates them on the last, like lintClassPlan's.
 */
export function lintLectureSize(plan, size) {
  const budget = size?.minutes;
  if (!Number.isInteger(budget) || budget < 1) return [];
  if (plan.lastPart === false) {
    if (size.finish === false) return [];
    return [
      `plan.lastPart is false, but what is left of this topic needs only about ${budget} minutes (payload.size.minutes): finish the topic in this class, set plan.lastPart to true and write no plan.later`,
    ];
  }
  if (plan.minutes > budget + LECTURE_SIZE_SLACK)
    return [
      `plan.minutes is ${plan.minutes}, but what is left of this topic needs only about ${budget} minutes (payload.size.minutes): keep only the points the objectives need, drop any point added to fill the time, and set plan.minutes to what the remaining points take`,
    ];
  return [];
}

/** A board exhibit's two lints: the layout problems (lintBoard's messages)
 * and the numbers the figure writes that neither its title nor `evidence`
 * states (whole numbers 0-9 are positions and steps and are ignored). Any
 * other kind has neither. */
function boardLint(exhibit, evidence) {
  const { block } = exhibit;
  if (block.kind !== "board") return { layout: [], ungrounded: [] };
  const layout = lintBoard(applyChange([], block.change, "tutor")).map(
    (p) => p.message,
  );
  const known = new Set([
    ...numbersIn(exhibit.title ?? ""),
    ...numbersIn(evidence),
  ]);
  const ungrounded = [];
  for (const n of boardFigureNumbers(block))
    if (!/^\d$/.test(n) && !known.has(n) && !ungrounded.includes(n))
      ungrounded.push(n);
  return { layout, ungrounded };
}

/**
 * The soft problems of one exhibit on its own, each one sentence the model
 * can act on; empty when there are none. The plan's two board lints
 * (lintClassPlan): its layout, and every number the figure writes that
 * neither its title nor `groundingText` (the facts it is taught with) states.
 * A caller treats them as hard on a first attempt and tolerates them on the
 * last (normalizeExhibit with `final: true` has by then removed the text a
 * layout problem named).
 */
export function lintExhibit(exhibit, groundingText = "") {
  const found = boardLint(exhibit, String(groundingText));
  return [
    ...found.layout.map((message) => `the slide (board): ${message}`),
    ...found.ungrounded.map(
      (n) =>
        `the slide (board) writes the number ${n}, which none of the facts state: put it in exhibit.facts, or take it out of the figure`,
    ),
  ];
}

/** Number words of three and up: "both ends" or "two limbs" is what an
 * ordinary photo of a thing shows, three to five panels a framing to order. */
const COUNT_WORDS =
  "three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|a dozen|dozen";
const COUNT_NUMBER = `(?:[3-9]|[1-9]\\d+|${COUNT_WORDS})`;
/** A number (or a range of them) of some parts: "4 posts", "three to five
 * wooden panels". Units of measure and time are not parts. */
const PART_COUNT = new RegExp(
  `\\b${COUNT_NUMBER}(?:\\s*(?:to|-|\u2013|or)\\s*${COUNT_NUMBER})?\\s+(?:[a-z-]+\\s+)?([a-z]+s)\\b`,
  "giu",
);
const NOT_PARTS = new Set(
  (
    "years months weeks days hours minutes seconds times percent degrees " +
    "inches metres meters centimetres centimeters millimetres millimeters " +
    "kilometres kilometers miles pixels kilograms grams pounds"
  ).split(" "),
);
/** The viewer asked to count what the photo shows. */
const COUNTING = /\b(?:count|counts|counted|counting|countable|how many)\b/iu;

/**
 * The soft problem of a made slide's photo brief, one sentence, or none: a
 * found photo is an ordinary photo of the thing, so a brief whose shows, alt
 * or caption asks the photo to show an exact count of three or more parts
 * ("three to five panels", "4 posts") or asks the viewer to count ("so the
 * posts can be counted") is never met, and the idea belongs
 * in a drawing. Empty for any other block. The slide's facts may state a
 * count: the tutor says them, the photo need not show them.
 */
export function lintMadePhoto(exhibit) {
  const block = plain(exhibit) ? exhibit.block : undefined;
  if (!plain(block) || block.kind !== "photo") return [];
  for (const key of ["shows", "alt", "caption"]) {
    const text = typeof block[key] === "string" ? block[key] : "";
    const counting = COUNTING.exec(text);
    const counted = [...text.matchAll(PART_COUNT)].find(
      (match) => !NOT_PARTS.has(match[1].toLowerCase()),
    );
    const found = counted?.[0] ?? counting?.[0];
    if (found)
      return [
        `the slide (photo) ${key} asks the photo to show a count ("${found.slice(0, 40)}"): a found photo is an ordinary photo of the thing and will not show an exact number of parts or a framing made to order. Draw an idea that depends on counting or lining up parts as an svg slide, or ask the photo only for what any ordinary photo of the thing shows, and keep the count in exhibit.facts`,
      ];
  }
  return [];
}

/** Why a written slide's block cannot be taken as written, or undefined: a
 * slide's writer gives an svg or photo block only as a brief (alt, shows,
 * search), and the figure pass draws or finds it, so a block that already
 * holds `svg` markup or a `picture` is refused. `raw` is the reply's exhibit,
 * before it is read. */
export function madeBlockFilled(raw) {
  const block = plain(raw) ? own(raw, "block") : undefined;
  if (!plain(block)) return undefined;
  const filled = ["svg", "picture"].find((key) => Object.hasOwn(block, key));
  return filled === undefined
    ? undefined
    : `the block holds "${filled}": write only its alt and shows (and a photo's search); the app draws the figure or finds the photo`;
}

/** Words too common to make an answer distinctive on their own. */
const COMMON_WORDS = new Set(
  (
    "a an the it its is are was were be been to of in on at by for from with " +
    "and or not no yes as that this these those there then than so it's they " +
    "them he she we you i do does did has have had will would can could"
  ).split(" "),
);
/** An answer longer than this (normalised) is a key with its reasons, not a
 * value: only its numbers are looked for on a slide. */
const LEAK_PHRASE_MAX = 60;

/** The numbers `text` writes in digits ("42", "2,000", "3.5", "2 million"),
 * never those it spells out ("ten"): numbersIn with every other word blanked. */
const digitNumbersIn = (text) =>
  numbersIn(
    String(text).replace(/\b[a-z]+\b/gi, (w) =>
      /^(hundred|thousand|million|billion)$/i.test(w) ? w : "_",
    ),
  );

/** A number worth looking for when an answer says more than the number: 3+
 * digits ("1024") or not round ("42", "3.5"), so a "10" or "20" that slide
 * data may well hold by chance never is. */
const distinctiveNumber = (n) =>
  n.replace(/^-|\./g, "").length >= 3 || !/^-?\d*0$/.test(n);

/** Lowercased, NFKC, every run of anything but letters and digits one space. */
const leakWords = (text) =>
  String(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Every string inside a value (a block, a fact list), joined by lines. */
function allStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) allStrings(v, out);
  else if (value !== null && typeof value === "object")
    for (const v of Object.values(value)) allStrings(v, out);
  return out;
}

/** True when a normalised answer is worth looking for on a slide: at least
 * two words that are not common ones, one of them a word of 3+ letters or a
 * number of 2+ digits. A single word, a lone digit or "the list" never is. */
function distinctive(phrase) {
  if (!phrase || phrase.length > LEAK_PHRASE_MAX) return false;
  const meaningful = phrase.split(" ").filter((w) => !COMMON_WORDS.has(w));
  return (
    meaningful.length >= 2 &&
    meaningful.some((w) => /^\p{L}{3,}$/u.test(w) || /^\d{2,}$/.test(w))
  );
}

/**
 * The checks still ahead whose answer a made slide gives away, one sentence
 * each (empty when none does). `payload` is the `class-exhibit` request:
 * `checksAhead` [{prompt, answer, right?}] (`right` is a choice check's right
 * option), and `point` and `planFacts`, whose words ground the class.
 *
 * Kept modest so it never refuses a fair slide. A check's distinctive
 * answers are its `right` option, and a short check's `answer` when it is a
 * short value (at most 60 characters once normalised): each counts only when
 * distinctive (see above), and is found on the slide as whole words, case,
 * accents and punctuation aside. The numbers such a short value writes in
 * digits count too, when they have 2+ digits: an answer that is the number
 * alone ("42") is found on the slide in digits or words (numbersIn:
 * "forty-two"), a number inside a longer answer only in digits; either way
 * only when it has 3+ digits or is not round ("1024", "42", never "10", which
 * a slide's own data holds too often). A long
 * key's reasons are never mined for numbers. Neither counts when the check's own prompt or
 * the plan's goals and facts already state it: the slide may say what the
 * plan says. The slide's text is every string of its block, its title and
 * its facts.
 */
export function exhibitLeaks(exhibit, payload) {
  const p = plain(payload) ? payload : {};
  const checks = Array.isArray(p.checksAhead) ? p.checksAhead : [];
  if (!checks.length) return [];
  const strings = (value) => allStrings(value).join("\n");
  const point = plain(p.point) ? p.point : {};
  const planFacts = Array.isArray(p.planFacts) ? p.planFacts : [];
  const grounding = [
    strings(point.goal),
    strings(point.facts),
    strings(point.example),
    ...planFacts.map((entry) =>
      plain(entry) ? `${strings(entry.goal)}\n${strings(entry.facts)}` : "",
    ),
  ].join("\n");
  const slide = [
    exhibit?.title ?? "",
    strings(exhibit?.block),
    strings(exhibit?.facts),
  ].join("\n");
  const slideWords = ` ${leakWords(slide)} `;
  const slideNumbers = numbersIn(slide);
  const slideDigits = digitNumbersIn(slide);
  const groundWords = ` ${leakWords(grounding)} `;
  const groundNumbers = numbersIn(grounding);
  const out = [];
  for (const check of checks) {
    if (!plain(check)) continue;
    const prompt = typeof check.prompt === "string" ? check.prompt : "";
    const promptWords = ` ${leakWords(prompt)} `;
    const promptNumbers = numbersIn(prompt);
    // A choice check's `answer` is the reason its right option is right:
    // only the option is looked for, never the reason's words or numbers.
    const value =
      typeof check.right === "string"
        ? check.right
        : typeof check.answer === "string"
          ? check.answer
          : "";
    const phrase = leakWords(value);
    // The answer is the number alone ("42", "the 42") when every other word
    // is a common one.
    const numberAlone =
      phrase.split(" ").filter((w) => !COMMON_WORDS.has(w)).length === 1;
    const leaked =
      (distinctive(phrase) &&
        !promptWords.includes(` ${phrase} `) &&
        !groundWords.includes(` ${phrase} `) &&
        slideWords.includes(` ${phrase} `)) ||
      (phrase.length <= LEAK_PHRASE_MAX &&
        [...digitNumbersIn(value)].some(
          (n) =>
            !/^-?\d$/.test(n) &&
            !promptNumbers.has(n) &&
            !groundNumbers.has(n) &&
            // A round number ("10") is too common in a slide's own data
            // to count, even as the whole answer.
            distinctiveNumber(n) &&
            (numberAlone ? slideNumbers.has(n) : slideDigits.has(n)),
        ));
    if (leaked)
      out.push(
        `the slide gives away the answer to a question the tutor will still ask ("${cut(prompt.replace(/\s+/g, " ").trim(), 80)}"): show the idea on other values, and keep that answer out of the title, the block and the facts`,
      );
  }
  return out;
}

/** Lookups by id over one plan. Built once per plan; every method returns
 * undefined (or an empty list) for an id the plan does not hold. */
export function planBlocks(plan) {
  const points = new Map(plan.points.map((p) => [p.id, p]));
  const exhibits = new Map(plan.exhibits.map((e) => [e.id, e]));
  const checks = new Map(plan.checks.map((c) => [c.id, c]));
  return {
    point: (id) => points.get(id),
    exhibit: (id) => exhibits.get(id),
    check: (id) => checks.get(id),
    block: (id) => exhibits.get(id)?.block,
    pointOfCheck: (id) => plan.points.find((p) => p.check === id),
    pointsOfExhibit: (id) => plan.points.filter((p) => p.exhibits.includes(id)),
  };
}

const cut = (text, max) => {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  // Never end on half a surrogate pair.
  return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}…`;
};
const indent = (text, pad = "    ") =>
  text
    .split("\n")
    .map((line) => `${pad}${line}`)
    .join("\n");

/** What one exhibit holds, in words: the same plain text a slide block gives
 * the scripted teacher (never SVG markup, image data, a photo's search words
 * or a figure's drawing brief), cut to the digest limit. The same for a plan
 * exhibit and a slide made during the class. */
export function exhibitDigest(exhibit, hasPicture) {
  return cut(slideBlockText(exhibit.block, hasPicture), L.digestChars);
}

/** How an answer to one check is judged, from its answer key alone. */
function gradingLines(entry) {
  if (entry.kind === "choice") {
    const correct = entry.options.find((o) => o.id === entry.correctId);
    return [
      ...entry.options.map((o) => `    ${o.id}: ${o.text}`),
      `  Correct option: ${entry.correctId}: ${correct?.text ?? ""}`,
      `  Answer key: ${entry.answer}`,
      `  right: they choose ${entry.correctId} (by its id or in their own words).`,
      `  partly: they choose ${entry.correctId} but give a reason that contradicts the answer key.`,
      `  wrong: they choose any other option, or none.`,
    ];
  }
  return [
    `  Answer key: ${entry.answer}`,
    `  right: their answer correctly gives, in any wording, everything the question asks for, and nothing that contradicts the answer key. Extra explanation, alternatives or better algorithms in the key are for teaching afterwards, never required.`,
    `  partly: the main thing the question asks for is there, but some of what it asks for is missing or mistaken.`,
    `  wrong: the main thing the question asks for is missing or mistaken. A wrong result is wrong even when the method sounds right.`,
  ];
}

/**
 * The plan as the compact text the tutor's instructions embed: the points in
 * order with their facts, example, misconceptions, exhibits and check; each
 * exhibit by id, kind, title and a digest of what it holds; each check with
 * its answer key and what a right, partly right and wrong answer looks like.
 * An exhibit with nothing to show yet (see exhibitReady) is left out, with
 * every mention of it, so the tutor is never told about a visual it cannot
 * put on screen.
 */
export function planForTutor(plan, options = {}) {
  const { hasPicture } = options;
  const ready = new Set(
    plan.exhibits.filter((e) => exhibitReady(e, hasPicture)).map((e) => e.id),
  );
  const out = [
    `Class: ${plan.title} (about ${plan.minutes} minutes)`,
    ...(plan.summary ? [`Summary: ${plan.summary}`] : []),
    `Teaching methods: ${plan.methods.join(", ")}`,
    ...(plan.detours ?? []).map(
      (d) =>
        `Detour at ${d.point}: an earlier skill from ${d.topic}: ${d.skill}`,
    ),
    "",
    "POINTS, in teaching order",
  ];
  for (const point of plan.points) {
    const shown = point.exhibits.filter((id) => ready.has(id));
    out.push(
      `${point.id}. Goal: ${point.goal}`,
      "  Facts:",
      ...point.facts.map((fact) => indent(`- ${fact}`)),
    );
    if (point.example) out.push("  Example:", indent(point.example));
    if (point.misconceptions?.length)
      out.push(
        "  Misconceptions to listen for:",
        ...point.misconceptions.map((text) => indent(`- ${text}`)),
      );
    out.push(`  Exhibits: ${shown.length ? shown.join(", ") : "none"}`);
    out.push(`  Check: ${point.check ?? "none"}`);
  }
  out.push("", "EXHIBITS, shown by id");
  const listed = plan.exhibits.filter((e) => ready.has(e.id));
  if (!listed.length) out.push("none");
  for (const exhibit of listed) {
    const users = plan.points
      .filter((p) => p.exhibits.includes(exhibit.id))
      .map((p) => p.id);
    out.push(
      `${exhibit.id} [${exhibit.block.kind}]${exhibit.title ? ` ${exhibit.title}` : ""} (for ${users.join(", ") || "no point"})`,
      indent(exhibitDigest(exhibit, hasPicture)),
    );
    if (exhibit.walkthrough)
      out.push(...walkthroughLines(exhibit.walkthrough, indent));
  }
  out.push("", "CHECKS, with answer keys (never shown to the learner)");
  for (const entry of plan.checks) {
    const asker = plan.points.find((p) => p.check === entry.id);
    out.push(
      `${entry.id} [${entry.kind}]${asker ? ` (asked after ${asker.id})` : ""}`,
      `  Question: ${entry.prompt}`,
      ...gradingLines(entry),
    );
  }
  return out.join("\n");
}

const label = (text, fallback) => {
  const clean = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return cut(clean === "" ? fallback : clean, L.partLabelChars);
};

/** Code lines as parts L1.., numbered as the learner sees them; a blank line
 * has nothing to point at and is left out (the numbers of the rest stand). */
const lineParts = (code) =>
  code
    .split("\n")
    .flatMap((line, i) =>
      line.trim() === "" ? [] : [{ id: `L${i + 1}`, label: label(line, "") }],
    );

function boardParts(block) {
  const elements = applyChange([], block.change, "tutor");
  const name = new Map(
    elements.map((el) => [el.id, el.label ?? el.text ?? el.id]),
  );
  return elements
    .filter((el) => !isInvisible(el))
    .map((el) => {
      if (el.type === "connector")
        return {
          id: el.id,
          label: label(
            `${el.label ? `${el.label}: ` : ""}arrow from ${name.get(el.from) ?? el.from} to ${name.get(el.to) ?? el.to}`,
            el.type,
          ),
        };
      if (el.type === "callout")
        return {
          id: el.id,
          label: label(
            `${el.text} (note on ${name.get(el.target) ?? el.target})`,
            el.type,
          ),
        };
      return { id: el.id, label: label(el.label ?? el.text, el.type) };
    });
}

/** The ids a drawn figure carries. Definitions (markers, gradients, clip
 * paths) are never on screen, so ids inside <defs> are not parts. */
function svgParts(svg) {
  const root = parseSvg(svg);
  if (root === null) return [];
  const words = (node) =>
    node.children
      .map((child) => (typeof child === "string" ? child : words(child)))
      .join(" ");
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (node.tag === "defs") return;
    const id = node.attrs.id;
    if (typeof id === "string" && node !== root && !seen.has(id)) {
      seen.add(id);
      out.push({ id, label: label(words(node), node.tag) });
    }
    for (const child of node.children)
      if (typeof child !== "string") walk(child);
  };
  walk(root);
  return out;
}

/**
 * The parts of an exhibit that can be pointed at by name, in reading order.
 * Ids are local to the exhibit (the caller writes "x2.L3"):
 *   code   L1..      one per non-blank line
 *   table  c1..      a column (its heading); r1.. a row; r1c1.. a cell
 *   steps  L1..      a line of its code; f1.. a frame; f1c1.. a cell of a frame
 *   board  the element ids the change creates (invisible frames left out)
 *   svg    the ids in the drawn markup; none while it is only a brief
 * prose, callout and photo have no named parts (text is pointed at by
 * quoting it). Pure: nothing is measured or read from the page.
 */
export function exhibitParts(exhibit) {
  const { block } = exhibit;
  switch (block.kind) {
    case "code":
      return lineParts(block.code);
    case "table":
      return [
        ...block.columns.map((name, c) => ({
          id: `c${c + 1}`,
          label: label(`column ${name}`, `column ${c + 1}`),
        })),
        ...block.rows.flatMap((row, r) => [
          {
            id: `r${r + 1}`,
            label: label(`row ${row.join(" | ")}`, `row ${r + 1}`),
          },
          ...row.map((cell, c) => ({
            id: `r${r + 1}c${c + 1}`,
            label: label(`${block.columns[c]}: ${cell}`, ""),
          })),
        ]),
      ];
    case "steps":
      return [
        ...(block.code ? lineParts(block.code) : []),
        ...block.frames.flatMap((frame, f) => [
          { id: `f${f + 1}`, label: label(frame.caption, `step ${f + 1}`) },
          ...(frame.cells ?? []).map((cell, c) => ({
            id: `f${f + 1}c${c + 1}`,
            label: label(
              `step ${f + 1}, cell ${c + 1}: ${cell === "" ? "empty" : cell}`,
              "",
            ),
          })),
        ]),
      ];
    case "board":
      return boardParts(block);
    case "svg":
      return block.svg ? svgParts(block.svg) : [];
    default:
      return [];
  }
}

/* ------------------------------------------------------------------------
 * The walkthrough (docs/drafts/walkthrough-field.md): optional, additive,
 * authored with the plan for a code or table exhibit, and never fatal.
 * ---------------------------------------------------------------------- */

export const WALKTHROUGH_LIMITS = Object.freeze({
  orientChars: 240,
  order: 40,
  beats: Object.freeze([1, 8]),
  beatParts: 4,
  sayWords: 25,
  sayChars: 200,
  askChars: 160,
  subgoals: 6,
  subgoalChars: 24,
  subgoalWords: 3,
  lines: 24,
  lineChars: 160,
  checkParts: 8,
  tokens: 8,
  tokenChars: 40,
});
const W = WALKTHROUGH_LIMITS;

export const WALKTHROUGH_MARKS = Object.freeze([
  "underline",
  "box",
  "bracket",
  "circle",
  "highlight",
  "none",
]);

/** The research's question types (docs/drafts/research-b4-walkthrough.md). */
export const QUESTION_TYPES = Object.freeze([
  "predict_output",
  "trace_values",
  "find_bug",
  "fix_located_bug",
  "which_line_slow",
  "complexity_named_line",
  "complexity_function",
  "explain_named_line",
  "line_purpose",
  "compare_named_options",
  "fill_blank",
  "choose_data_structure",
  "design_tradeoff",
  "spot_edge_case",
  "recall_definition",
  "order_steps",
  "read_figure_value",
  "identify_region",
]);
const LOCATE_TYPES = [
  "find_bug",
  "which_line_slow",
  "identify_region",
  "spot_edge_case",
];
const NOT_LOCATE_TYPES = [
  "design_tradeoff",
  "recall_definition",
  "choose_data_structure",
];

/** The new optional fields of a check. answerParts, searchSpace and
 * answerTokens are answer-key data: planForTutor never prints them. */
export const CHECK_AUTHORING_KEYS = Object.freeze([
  "questionType",
  "questionParts",
  "searchSpace",
  "answerParts",
  "optionParts",
  "locateIsAnswer",
  "answerTokens",
]);

const PART_ID =
  /^(x[1-9]\d?)(?:\.(?:L([1-9]\d*)(?:-L([1-9]\d*)|\.t([1-9]\d*))?|r([1-9]\d*)c([1-9]\d*)|r([1-9]\d*)|c([1-9]\d*)))?$/;
const CODE_SYMBOLS = /[{}[\]()=<>`_*\\|&^%$#@~+/]/;

const partsCache = new WeakMap();
/** The atoms (L3 / r2c3) of a code or table exhibit, or undefined. */
function atomsOfExhibit(exhibit) {
  const kind = exhibit?.block?.kind;
  if (kind === "code") {
    const n = exhibit.block.code.split("\n").length;
    return {
      kind,
      lines: n,
      atoms: Array.from({ length: n }, (_, i) => `L${i + 1}`),
    };
  }
  if (kind === "table") {
    const rows = exhibit.block.rows.length;
    const cols = exhibit.block.columns.length;
    const atoms = [];
    for (let r = 1; r <= rows; r++)
      for (let c = 1; c <= cols; c++) atoms.push(`r${r}c${c}`);
    return { kind, rows, cols, atoms };
  }
  return undefined;
}

/** What one part id names in `exhibit`: {ex, whole, atoms} or a string
 * saying why it names nothing. */
function partInfo(exhibit, id) {
  if (typeof id !== "string") return "a part id must be a string";
  const m = PART_ID.exec(id);
  if (!m)
    return `${clip(id)} is not a part id such as x2, x2.L4, x2.L3-L6 or x2.r2c3`;
  if (m[1] !== exhibit.id)
    return `${id} names another exhibit than ${exhibit.id}`;
  let known = partsCache.get(exhibit.block);
  if (!known) {
    known = atomsOfExhibit(exhibit);
    if (known) partsCache.set(exhibit.block, known);
  }
  if (id === m[1]) return { ex: m[1], whole: true, atoms: known?.atoms ?? [] };
  if (!known) return `${id} names a part of an exhibit that has none`;
  const out = (atoms) => ({ ex: m[1], whole: false, atoms });
  if (known.kind === "code") {
    if (m[2] === undefined) return `${id} is not a line of a code exhibit`;
    const a = Number(m[2]);
    const b = m[3] === undefined ? a : Number(m[3]);
    if (m[5] !== undefined || a < 1 || b < a || b > known.lines)
      return `${id} is not within the ${known.lines} lines of ${exhibit.id}`;
    const lines = [];
    for (let i = a; i <= b; i++) lines.push(`L${i}`);
    return out(lines);
  }
  const r = m[5] ?? m[7];
  const c = m[6] ?? m[8];
  if (m[2] !== undefined)
    return `${id} is a line, but ${exhibit.id} is a table`;
  if ((r && Number(r) > known.rows) || (c && Number(c) > known.cols))
    return `${id} is outside the table ${exhibit.id}`;
  return out(
    known.atoms.filter((atom) => {
      const [, ar, ac] = /^r(\d+)c(\d+)$/.exec(atom);
      return (!r || ar === r) && (!c || ac === c);
    }),
  );
}

function partList(raw, label, min, max, exhibitOf) {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max)
    throw bad(`G1 ${label} must be a list of ${min}-${max} part ids`);
  const seen = new Set();
  return raw.map((id) => {
    if (typeof id !== "string" || !PART_ID.test(id))
      throw bad(`G2 ${label} holds ${clip(id)}, which is not a part id`);
    const exhibit = exhibitOf(id);
    if (!exhibit)
      throw bad(`G2 ${label} names ${id}, whose exhibit is not in the plan`);
    const info = partInfo(exhibit, id);
    if (typeof info === "string") throw bad(`G2 ${label}: ${info}`);
    if (seen.has(id)) throw bad(`G1 ${label} lists ${id} twice`);
    seen.add(id);
    return id;
  });
}

const words = (text) => text.split(/\s+/).filter(Boolean).length;

/** A walkthrough read for one exhibit; throws (message starts with the rule,
 * G1 shape or G2 part ids) when any part of it is unusable. */
function normalizeWalkthrough(raw, exhibit, note = () => {}) {
  if (!plain(raw)) throw bad("G1 the walkthrough must be an object");
  if (!atomsOfExhibit(exhibit))
    throw bad("G1 only a code or table exhibit carries a walkthrough");
  const extra = Object.keys(raw).find(
    (k) =>
      !["orient", "executionOrder", "beats", "subgoals", "lines"].includes(k),
  );
  if (extra !== undefined)
    throw bad(`G1 the walkthrough has an unknown key "${clip(extra)}"`);
  const mine = (id) =>
    typeof id === "string" && id.split(".")[0] === exhibit.id
      ? exhibit
      : undefined;
  const lineId = (id, label) => {
    const info =
      typeof id === "string" && /^L[1-9]\d*$/.test(id)
        ? partInfo(exhibit, `${exhibit.id}.${id}`)
        : "not a line id such as L3";
    if (typeof info === "string") throw bad(`G2 ${label} ${clip(id)}: ${info}`);
    return id;
  };
  const text = (value, label, min, max) => {
    try {
      return lessonText(value, label, min, max);
    } catch (error) {
      throw bad(`G1 ${reason(error)}`);
    }
  };
  const orient = text(own(raw, "orient"), "orient", 5, W.orientChars);
  const order = own(raw, "executionOrder");
  const isCode = exhibit.block.kind === "code";
  let executionOrder = [];
  if (isCode || (given(order) && !(Array.isArray(order) && !order.length))) {
    if (!Array.isArray(order) || order.length < 1)
      throw bad(`G1 executionOrder must list 1-${W.order} line ids`);
    let kept = order;
    if (isCode && order.length > W.order) {
      kept = order.slice(0, W.order);
      note(
        `executionOrder listed ${order.length} line ids; kept the first ${W.order}`,
      );
    } else if (order.length > W.order)
      throw bad(`G1 executionOrder must list 1-${W.order} line ids`);
    executionOrder = kept.map((id) => lineId(id, "executionOrder"));
  }
  const rawBeats = own(raw, "beats");
  if (
    !Array.isArray(rawBeats) ||
    rawBeats.length < W.beats[0] ||
    rawBeats.length > W.beats[1]
  )
    throw bad(`G1 beats must hold ${W.beats[0]}-${W.beats[1]} beats`);
  const seen = new Set();
  const beats = rawBeats.map((beat, i) => {
    const at = `beat ${i + 1}`;
    if (!plain(beat)) throw bad(`G1 ${at} must be an object`);
    const bad1 = Object.keys(beat).find(
      (k) => !["id", "parts", "say", "mark", "asks"].includes(k),
    );
    if (bad1 !== undefined)
      throw bad(`G1 ${at} has an unknown key "${clip(bad1)}"`);
    const id = own(beat, "id");
    if (typeof id !== "string" || !/^b[1-9]\d?$/.test(id) || seen.has(id))
      throw bad(`G1 ${at} needs a unique id such as b1`);
    seen.add(id);
    const parts = partList(
      own(beat, "parts"),
      `${id} parts`,
      1,
      W.beatParts,
      mine,
    );
    const say = text(own(beat, "say"), `${id} say`, 5, W.sayChars);
    if (words(say) > W.sayWords)
      throw bad(`G1 ${id} say is ${words(say)} words; at most ${W.sayWords}`);
    if (CODE_SYMBOLS.test(say))
      throw bad(`G1 ${id} say holds a code symbol: say it in words`);
    const mark = own(beat, "mark");
    if (!WALKTHROUGH_MARKS.includes(mark))
      throw bad(`G1 ${id} mark must be one of ${WALKTHROUGH_MARKS.join(", ")}`);
    const asks = own(beat, "asks");
    return {
      id,
      parts,
      say,
      mark,
      ...(given(asks) ? { asks: text(asks, `${id} asks`, 3, W.askChars) } : {}),
    };
  });
  const out = { orient, executionOrder, beats };
  const rawSub = own(raw, "subgoals");
  if (given(rawSub)) {
    if (!Array.isArray(rawSub) || rawSub.length > W.subgoals)
      throw bad(`G1 subgoals must be a list of at most ${W.subgoals}`);
    out.subgoals = rawSub.map((s, i) => {
      if (!plain(s)) throw bad(`G1 subgoal ${i + 1} must be an object`);
      const label = text(own(s, "label"), "subgoal label", 1, W.subgoalChars);
      if (words(label) > W.subgoalWords)
        throw bad(
          `G1 subgoal label "${label}" is more than ${W.subgoalWords} words`,
        );
      return {
        label,
        parts: partList(own(s, "parts"), "subgoal parts", 1, W.beatParts, mine),
      };
    });
  }
  const rawLines = own(raw, "lines");
  if (given(rawLines)) {
    if (!plain(rawLines) || Object.keys(rawLines).length > W.lines)
      throw bad(`G1 lines must be an object of at most ${W.lines} entries`);
    out.lines = {};
    for (const [key, value] of Object.entries(rawLines)) {
      lineId(key, "lines key");
      const say = text(value, `line ${key}`, 3, W.lineChars);
      if (CODE_SYMBOLS.test(say))
        throw bad(`G1 line ${key} holds a code symbol: say it in words`);
      out.lines[key] = say;
    }
  }
  return out;
}

/** The authoring fields of a check, read against the plan's exhibits. */
function normalizeCheckAuthoring(entry, exhibits) {
  const byId = new Map(exhibits.map((e) => [e.id, e]));
  const exhibitOf = (id) => byId.get(String(id).split(".")[0]);
  const out = {};
  const type = own(entry, "questionType");
  if (given(type)) {
    if (!QUESTION_TYPES.includes(type))
      throw bad(`G1 questionType must be one of ${QUESTION_TYPES.join(", ")}`);
    out.questionType = type;
  }
  for (const key of [
    "questionParts",
    "searchSpace",
    "answerParts",
    "optionParts",
  ]) {
    const value = own(entry, key);
    if (key === "optionParts" && type !== "compare_named_options") {
      // Only a compare check needs options; a short list is dropped quietly.
      if (!Array.isArray(value) || value.length < 2) continue;
    } else if (Array.isArray(value) && value.length === 0) continue;
    if (given(value))
      out[key] = partList(
        value,
        key,
        key === "optionParts" ? 2 : 1,
        W.checkParts,
        exhibitOf,
      );
  }
  const locate = own(entry, "locateIsAnswer");
  if (given(locate)) {
    if (typeof locate !== "boolean")
      throw bad("G1 locateIsAnswer must be true or false");
    out.locateIsAnswer = locate;
  }
  const tokens = own(entry, "answerTokens");
  if (given(tokens)) {
    if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > W.tokens)
      throw bad(`G1 answerTokens must list 1-${W.tokens} strings`);
    out.answerTokens = tokens.map((t) =>
      lessonText(t, "answer token", 1, W.tokenChars),
    );
  }
  return out;
}

/** The walkthrough as the tutor is told it: the order to walk, the beats, the
 * words for each line. Never a check's keys (answerParts, searchSpace,
 * answerTokens), which are not part of an exhibit. */
function walkthroughLines(w, pad) {
  const out = [
    "Walkthrough (walk the exhibit in this order, in your own words; never read code symbols aloud):",
    `  Orient: ${w.orient}`,
  ];
  if (w.executionOrder.length)
    out.push(
      `  Run order for the worked input: ${w.executionOrder.join(", ")}`,
    );
  if (w.subgoals?.length)
    out.push(
      `  Subgoals: ${w.subgoals.map((s) => `${s.label} (${s.parts.join(", ")})`).join("; ")}`,
    );
  out.push("  Beats:");
  for (const b of w.beats)
    out.push(
      `    ${b.id} [mark: ${b.mark}] on ${b.parts.join(", ")}: ${b.say}${b.asks ? ` Then ask: ${b.asks}` : ""}`,
    );
  if (w.lines && Object.keys(w.lines).length) {
    out.push("  Lines in words:");
    for (const [id, say] of Object.entries(w.lines))
      out.push(`    ${id}: ${say}`);
  }
  return out.map((line) => pad(line));
}

const atomKeys = (info) => new Set(info.atoms.map((a) => `${info.ex}.${a}`));

/** G1-G6 over the walkthroughs and the checks' authoring fields: soft faults,
 * one sentence each; empty for a plan with neither. */
function lintWalkthroughs(plan) {
  const out = [];
  const byId = new Map(plan.exhibits.map((e) => [e.id, e]));
  const info = (id) => {
    const exhibit = byId.get(String(id).split(".")[0]);
    return exhibit ? partInfo(exhibit, id) : "its exhibit is not in the plan";
  };
  const resolved = (list) =>
    (list ?? []).map(info).filter((i) => typeof i !== "string");
  // G2: every part id resolves.
  for (const exhibit of plan.exhibits) {
    const w = exhibit.walkthrough;
    if (!w) continue;
    const ids = [
      ...w.beats.flatMap((b) => b.parts),
      ...(w.subgoals ?? []).flatMap((s) => s.parts),
      ...w.executionOrder.map((l) => `${exhibit.id}.${l}`),
      ...Object.keys(w.lines ?? {}).map((l) => `${exhibit.id}.${l}`),
    ];
    for (const id of ids) {
      const found = info(id);
      if (typeof found === "string")
        out.push(`G2 exhibit ${exhibit.id} walkthrough: ${found}`);
    }
  }
  const askedAt = (checkId) =>
    plan.points.findIndex((p) => p.check === checkId);
  for (const check of plan.checks) {
    if (!CHECK_AUTHORING_KEYS.some((k) => check[k] !== undefined)) continue;
    const name = `check ${check.id}`;
    for (const key of [
      "questionParts",
      "searchSpace",
      "answerParts",
      "optionParts",
    ])
      for (const id of check[key] ?? []) {
        const found = info(id);
        if (typeof found === "string") out.push(`G2 ${name} ${key}: ${found}`);
      }
    const q = resolved(check.questionParts);
    const search = resolved(check.searchSpace);
    const answer = resolved(check.answerParts);
    const searchSet = new Set(search.flatMap((i) => [...atomKeys(i)]));
    // G3: every part the question names was the focus of a beat.
    for (const part of q) {
      const exhibit = byId.get(part.ex);
      const w = exhibit?.walkthrough;
      if (!w) continue;
      const focus = resolved(w.beats.flatMap((b) => b.parts));
      const covered = new Set(focus.flatMap((i) => [...atomKeys(i)]));
      const missing = part.whole
        ? focus.length === 0
        : [...atomKeys(part)].some((a) => !covered.has(a));
      if (missing)
        out.push(
          `G3 ${name} asks about ${part.ex}, but no beat of its walkthrough puts the part the question names in focus first: add a beat for it`,
        );
    }
    const type = check.questionType;
    if (type && LOCATE_TYPES.includes(type) && check.locateIsAnswer !== true)
      out.push(
        `G4 ${name} is a ${type} question, so locateIsAnswer must be true`,
      );
    if (
      type &&
      NOT_LOCATE_TYPES.includes(type) &&
      check.locateIsAnswer === true
    )
      out.push(
        `G4 ${name} is a ${type} question, so locateIsAnswer must be false`,
      );
    if (check.locateIsAnswer === true) {
      // G4: a locate check searches a real space that holds the answer.
      if (searchSet.size < 2)
        out.push(
          `G4 ${name} asks to find a part but its searchSpace holds fewer than two places: name the whole region to search`,
        );
      if (!answer.length)
        out.push(`G4 ${name} asks to find a part but has no answerParts`);
      const outside = answer.some((i) =>
        [...atomKeys(i)].some((a) => !searchSet.has(a)),
      );
      if (answer.length && outside)
        out.push(`G4 ${name}: answerParts lies outside its searchSpace`);
    } else if (check.locateIsAnswer === false) {
      // G5: the search stays inside what the question names; options are
      // marked alike.
      const named = new Set(q.flatMap((i) => [...atomKeys(i)]));
      if (
        q.length &&
        search.some((i) => [...atomKeys(i)].some((a) => !named.has(a)))
      )
        out.push(
          `G5 ${name}: searchSpace reaches beyond questionParts, so it would point at more than the question names`,
        );
    }
    const options = resolved(check.optionParts);
    if (options.length) {
      let kind;
      for (const exhibit of plan.exhibits) {
        for (const b of exhibit.walkthrough?.beats ?? []) {
          if (b.mark === "none") continue;
          const touch = new Set(
            resolved(b.parts).flatMap((i) => [...atomKeys(i)]),
          );
          const hit = options.filter((o) =>
            [...atomKeys(o)].some((a) => touch.has(a)),
          );
          if (!hit.length) continue;
          if (hit.length < options.length)
            out.push(
              `G5 ${name}: beat ${b.id} marks some of the options being compared but not all of them`,
            );
          if (kind !== undefined && kind !== b.mark)
            out.push(
              `G5 ${name}: the options are marked differently (${kind} and ${b.mark}) in the walkthrough`,
            );
          kind = kind ?? b.mark;
        }
      }
    }
    // G6: no answer token in the text shown before the verdict.
    const tokens = (check.answerTokens ?? [])
      .map((t) => [t, ` ${leakWords(t)} `])
      .filter(([, t]) => t.trim());
    if (!tokens.length) continue;
    const shown = [];
    for (const exhibit of plan.exhibits) {
      const w = exhibit.walkthrough;
      if (!w) continue;
      shown.push(
        ["orient", w.orient],
        ...(w.subgoals ?? []).map((s) => ["subgoal label", s.label]),
        ...Object.entries(w.lines ?? {}).map(([k, v]) => [`line ${k}`, v]),
        ...w.beats.flatMap((b) => [
          [`beat ${b.id}`, b.say],
          ...(b.asks ? [[`beat ${b.id} question`, b.asks]] : []),
        ]),
      );
    }
    shown.push([
      `${name} question`,
      [check.prompt, ...(check.options ?? []).map((o) => o.text)].join("\n"),
    ]);
    plan.checks.forEach((other) => {
      if (
        other.id !== check.id &&
        askedAt(other.id) >= 0 &&
        askedAt(other.id) < askedAt(check.id)
      )
        shown.push([`check ${other.id} question`, other.prompt]);
    });
    for (const [where, text] of shown) {
      const padded = ` ${leakWords(text)} `;
      const hit = tokens.find(([, t]) => padded.includes(t));
      if (hit)
        out.push(
          `G6 the ${where} says "${hit[0]}", which is part of the answer to ${name}: reword it so the answer is not given away before it is asked`,
        );
    }
  }
  return out;
}
