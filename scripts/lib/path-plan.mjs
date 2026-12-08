/**
 * The adaptive route (docs/LEARNING_PATH.md §9): the `plan-path` policy and
 * the validator of its answer. The planner orders the learner's unfinished
 * topics, marks the ones to test first, and describes how the learner learns.
 * The rules are checked here against the request itself, so the relay can send
 * a broken route back with the reason and the app re-checks with the same code.
 * Nothing here is evidence.
 *
 * Dependency free, so the bridge (Node) and the browser can both import it.
 * Types: scripts/lib/path-plan.d.mts.
 */

export const PLAN_LIMITS = Object.freeze({
  change: Object.freeze([0, 240]),
  summary: Object.freeze([1, 500]),
  list: Object.freeze({ items: 5, text: Object.freeze([1, 200]) }),
  rationale: Object.freeze([1, 2000]),
  background: 4000,
});

export const PLAN_POLICY = [
  "You plan the route of one learner through an interview-preparation curriculum. This app teaches exactly one person, so tailor the route to them as far as the rules allow; the order in payload.topics is only the current route.",
  "Goal: the fastest route to every topic being passed on their own, with the least wasted time. Spend time where the evidence says they are weak; let them test out of what the evidence says they already know.",
  "Self-report (payload.background, topic notes) is a first guess, never proof: people misjudge what they know in both directions. Results (tests passed and failed, stuck points, rechecks) outweigh self-report. When results contradict a note, believe the results.",
  "order: every topic in payload.topics with done:false, each exactly once, nothing else. Every key in a topic's needs that is not done must come earlier. payload.pinned, when present, must come first. payload.last, when present, must come last.",
  "Ordering guidance (not rules): keep tracks interleaved so no track goes untouched for long, which spaces practice; put a topic soon after the topics it builds on while they are fresh; bring a topic earlier when the learner keeps needing it as a missing basic (stuck points whose likely cause is a missing earlier skill); move a topic later when its prerequisites are shaky; do not reorder for its own sake, since a stable route is easier to follow.",
  "evidence.detoursInto, when present, counts the times classes on other topics (evidence.detoursInto.from) had to stop and teach a skill from this topic (evidence.detoursInto.skills) because the learner was missing it. One detour is normal; repeated detours into the same topic mean the route is wrong there for this learner: if the topic is unfinished, move it before the topics that keep needing it (rules permitting); if it is done, it has faded: name the skill in learner.struggles so every class reinforces it. Never mark a topic with repeated detours as testFirst.",
  "testFirst: topics with done:false they probably already know, so Start next goes straight to the test instead of a lesson. Each needs evidence about that topic's own skills: a result, or a specific claim to know that subject; a job title or general background alone is not enough. Passing the test is still the only way a topic is done, and failing it starts the lesson, so a wrong guess costs one test. Never mark a topic whose test the learner already failed since its latest class.",
  "learner: how this learner learns, for the teacher of every class. summary (1-500 characters): their background and how they learn best, in plain words. works and struggles (each at most 5 items of 1-200 characters): concrete teaching approaches that worked or did not, and recurring difficulties (including misconceptions in topic notes). Restate only what class checks, methods tried, test results and notes record; never add detail. With no evidence yet, describe only what the background says and keep the lists short or empty. Update payload.previousLearner instead of starting over.",
  'change: one plain sentence for the learner, at most 240 characters, saying what changed in their route and why (for example "Moved trees earlier because your recursion is solid."), or an empty string when nothing they would notice changed. Never mention topic keys, objectives, depths, evidence, tiers or scheduling words; name topics by their names.',
  "rationale: your reasoning for the route, for the app's logs, 1-2000 characters.",
  "Return {requestId,order,testFirst,learner:{summary,works,struggles},change,rationale}. Copy requestId exactly. No other key. The route is scheduling only: it never marks a topic done, grants evidence or changes the learner's record.",
].join(" ");

const ANSWER_KEYS = [
  "requestId",
  "order",
  "testFirst",
  "learner",
  "change",
  "rationale",
];
const LEARNER_KEYS = ["summary", "works", "struggles"];
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/;

const bad = (message) => new Error(message);
const plain = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
const own = (object, key) =>
  Object.hasOwn(object, key) ? object[key] : undefined;

function text(value, label, [min, max]) {
  if (typeof value !== "string") throw bad(`${label} must be a string`);
  const clean = value.trim();
  if (UNSAFE.test(clean))
    throw bad(`${label} must be plain text without control characters`);
  if (clean.length < min || clean.length > max)
    throw bad(
      `${label} must be ${min}-${max} characters (it is ${clean.length})`,
    );
  return clean;
}
function list(value, label, { items, text: range }) {
  if (!Array.isArray(value)) throw bad(`${label} must be an array`);
  if (value.length > items)
    throw bad(
      `${label} may hold at most ${items} items (it has ${value.length})`,
    );
  return value.map((entry, index) => text(entry, `${label}[${index}]`, range));
}

/** The topics of a request: [{key, done, needs}] with string keys. */
function requestTopics(payload) {
  const topics = plain(payload) ? own(payload, "topics") : undefined;
  if (!Array.isArray(topics)) throw bad("The request has no topics");
  return topics.map((t) => ({
    key: String(t?.key ?? ""),
    done: t?.done === true,
    needs: Array.isArray(t?.needs) ? t.needs.map(String) : [],
  }));
}

/**
 * Checks a route against the request's topics: every unfinished topic once,
 * every unfinished prerequisite earlier, the pinned topic first and the last
 * topic last. Returns the order, or throws with a reason the model can act on.
 */
export function checkRouteOrder(order, payload) {
  const topics = requestTopics(payload);
  if (!Array.isArray(order) || order.some((k) => typeof k !== "string"))
    throw bad("order must be an array of topic keys");
  const open = topics.filter((t) => !t.done);
  const openKeys = new Set(open.map((t) => t.key));
  const doneKeys = new Set(topics.filter((t) => t.done).map((t) => t.key));
  const seen = new Set();
  for (const key of order) {
    if (doneKeys.has(key))
      throw bad(`order must leave out ${key}: it is already done`);
    if (!openKeys.has(key))
      throw bad(
        `order holds ${key.slice(0, 40)}, which is not an unfinished topic`,
      );
    if (seen.has(key)) throw bad(`order holds ${key} twice`);
    seen.add(key);
  }
  const missing = open.filter((t) => !seen.has(t.key)).map((t) => t.key);
  if (missing.length)
    throw bad(`order is missing ${missing.slice(0, 8).join(", ")}`);
  const position = new Map(order.map((k, i) => [k, i]));
  for (const t of open)
    for (const need of t.needs)
      if (openKeys.has(need) && position.get(need) > position.get(t.key))
        throw bad(`${need} must come before ${t.key}, which needs it`);
  const pinned = own(payload, "pinned");
  if (typeof pinned === "string" && openKeys.has(pinned) && order[0] !== pinned)
    throw bad(`${pinned} is in progress and must stay first`);
  const last = own(payload, "last");
  if (typeof last === "string" && openKeys.has(last) && order.at(-1) !== last)
    throw bad(`${last} must be the last topic`);
  return [...order];
}

/** Validates a whole plan-path answer against its request and returns it
 * rebuilt field by field. Throws with a reason the model can act on. */
export function normalizePlanAnswer(answer, payload) {
  if (!plain(answer)) throw bad("The answer must be a JSON object");
  const extra = Object.keys(answer).find((key) => !ANSWER_KEYS.includes(key));
  if (extra !== undefined)
    throw bad(
      `Unknown key "${extra.slice(0, 40)}" (allowed: ${ANSWER_KEYS.join(", ")})`,
    );
  const expected = plain(payload) ? own(payload, "requestId") : undefined;
  if (typeof expected !== "string" || own(answer, "requestId") !== expected)
    throw bad("Copy requestId exactly from the request");
  const order = checkRouteOrder(own(answer, "order"), payload);
  const testFirstRaw = own(answer, "testFirst");
  if (!Array.isArray(testFirstRaw))
    throw bad("testFirst must be an array of topic keys");
  const inOrder = new Set(order);
  const testFirst = [];
  for (const key of testFirstRaw) {
    if (typeof key !== "string" || !inOrder.has(key))
      throw bad(
        `testFirst may name only unfinished topics from order (${String(key).slice(0, 40)} is not one)`,
      );
    if (!testFirst.includes(key)) testFirst.push(key);
  }
  const learnerRaw = own(answer, "learner");
  if (!plain(learnerRaw)) throw bad("learner must be an object");
  const unknown = Object.keys(learnerRaw).find(
    (k) => !LEARNER_KEYS.includes(k),
  );
  if (unknown !== undefined)
    throw bad(`learner has an unknown key "${unknown.slice(0, 40)}"`);
  const learner = {
    summary: text(
      own(learnerRaw, "summary"),
      "learner.summary",
      PLAN_LIMITS.summary,
    ),
    works: list(
      own(learnerRaw, "works") ?? [],
      "learner.works",
      PLAN_LIMITS.list,
    ),
    struggles: list(
      own(learnerRaw, "struggles") ?? [],
      "learner.struggles",
      PLAN_LIMITS.list,
    ),
  };
  return {
    requestId: expected,
    order,
    testFirst,
    learner,
    change: text(own(answer, "change") ?? "", "change", PLAN_LIMITS.change),
    rationale: text(
      own(answer, "rationale"),
      "rationale",
      PLAN_LIMITS.rationale,
    ),
  };
}
