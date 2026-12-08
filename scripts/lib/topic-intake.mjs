/**
 * The topic intake: the learner writes what they know and don't know about a
 * topic, the model turns it into a profile, and the class is tailored to that
 * profile. The profile is data the model writes, so it is rebuilt field by
 * field and nothing it invents survives. It is never evidence of mastery.
 *
 * Dependency free, so the bridge (Node) and the browser can both import it.
 * Types: scripts/lib/topic-intake.d.mts. The design is docs/CLASSROOM.md.
 */

export const INTAKE_LIMITS = Object.freeze({
  summary: Object.freeze([1, 400]),
  levels: Object.freeze([0, 1, 2, 3]),
  knows: Object.freeze({ items: 6, text: Object.freeze([1, 200]) }),
  gaps: Object.freeze({ items: 6, text: Object.freeze([1, 200]) }),
  misconceptions: Object.freeze({ items: 4, text: Object.freeze([1, 200]) }),
  focus: Object.freeze([1, 600]),
  followUp: Object.freeze([1, 300]),
  conversation: Object.freeze([1, 8]),
  conversationText: Object.freeze([1, 2000]),
  checks: 5,
  questions: 6,
  question: 500,
  learnerWords: 4000,
});

const KEYS = [
  "summary",
  "level",
  "knows",
  "gaps",
  "misconceptions",
  "focus",
  "followUp",
];
const ANSWER_KEYS = ["requestId", "profile"];
// Control characters other than newline and tab, and bidirectional overrides.
// eslint-disable-next-line no-control-regex
const UNSAFE =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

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

/** True when the request already holds a tutor follow-up question. */
function askedFollowUp(payload) {
  const conversation = plain(payload)
    ? own(payload, "conversation")
    : undefined;
  return (
    Array.isArray(conversation) &&
    conversation.some((entry) => plain(entry) && entry.role === "tutor")
  );
}

/** Rebuilds a topic profile field by field. `payload` is the request the
 * profile answers: a follow-up question is allowed only on a first note, that
 * is when no class result is present and the tutor has not yet asked one.
 * Throws with a reason the model can act on. */
export function normalizeTopicProfile(value, payload) {
  if (!plain(value)) throw bad("The profile must be a JSON object");
  const unknown = Object.keys(value).find((key) => !KEYS.includes(key));
  if (unknown !== undefined)
    throw bad(
      `The profile has an unknown key "${unknown.slice(0, 40)}" (allowed: ${KEYS.join(", ")})`,
    );
  const profile = {
    summary: text(own(value, "summary"), "summary", INTAKE_LIMITS.summary),
  };
  const level = own(value, "level");
  if (!INTAKE_LIMITS.levels.includes(level))
    throw bad(
      `level must be one of ${INTAKE_LIMITS.levels.join(", ")}: 0 new to it, 1 partial or shaky, 2 can explain it, 3 interview-ready`,
    );
  profile.level = level;
  profile.knows = list(own(value, "knows"), "knows", INTAKE_LIMITS.knows);
  profile.gaps = list(own(value, "gaps"), "gaps", INTAKE_LIMITS.gaps);
  profile.misconceptions = list(
    own(value, "misconceptions"),
    "misconceptions",
    INTAKE_LIMITS.misconceptions,
  );
  profile.focus = text(own(value, "focus"), "focus", INTAKE_LIMITS.focus);
  // null is how a model writes "no question"; treat it as absent.
  const followUp = own(value, "followUp") ?? undefined;
  if (followUp !== undefined) {
    const request = plain(payload) ? payload : {};
    if (request.classResult !== undefined)
      throw bad(
        "Remove followUp: once a class result is present, update the profile from it and ask nothing more",
      );
    if (askedFollowUp(request))
      throw bad(
        "Remove followUp: the tutor already asked a follow-up question about this note, so plan from what the learner has said",
      );
    profile.followUp = text(followUp, "followUp", INTAKE_LIMITS.followUp);
  }
  return profile;
}

/** Validates a whole topic-intake answer, {requestId, profile}, against its
 * request and returns the rebuilt answer. */
export function normalizeIntakeAnswer(answer, payload) {
  if (!plain(answer)) throw bad("The answer must be a JSON object");
  const extra = Object.keys(answer).find((key) => !ANSWER_KEYS.includes(key));
  if (extra !== undefined)
    throw bad(
      `Return only requestId and profile; remove "${extra.slice(0, 40)}"`,
    );
  if (!ANSWER_KEYS.every((key) => Object.hasOwn(answer, key)))
    throw bad("Return requestId and profile");
  const expected = plain(payload) ? own(payload, "requestId") : undefined;
  if (typeof expected !== "string" || answer.requestId !== expected)
    throw bad("Copy requestId exactly from the request");
  return {
    requestId: expected,
    profile: normalizeTopicProfile(answer.profile, payload),
  };
}
