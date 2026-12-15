/**
 * The reply of `check-verdict` (docs/AI_TASKS.md): a judgement of one learner
 * answer against the stored key's required elements, made before the tutor
 * speaks. The normalizer rebuilds the reply field by field and never trusts
 * the model's own verdict: the verdict is derived from the elements.
 * Types: scripts/lib/verdict-schema.d.mts.
 */
import { isRecord as object } from "./is-record.mjs";

export const VERDICT_VALUES = Object.freeze([
  "right",
  "partly",
  "wrong",
  "ask",
]);

export const VERDICT_LIMITS = Object.freeze({
  /** The most required elements of one check. */
  elements: 8,
  /** The longest evidence quote of one element. */
  evidence: 200,
  /** The longest note for the tutor. */
  reason: 240,
  /** The longest question asked back. */
  askBack: 200,
  /** The longest challenge claim a request may carry. */
  claim: 600,
});

const cut = (text, max) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
const line = (value) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** The verdict the elements say: all met right, some met partly, none wrong. */
export function derivedVerdict(elements) {
  const met = elements.filter((e) => e.met).length;
  if (elements.length > 0 && met === elements.length) return "right";
  return met > 0 ? "partly" : "wrong";
}

function elementsOf(raw, allowed, mustBeComplete) {
  if (!Array.isArray(raw)) throw Error("elements must be an array");
  if (raw.length > VERDICT_LIMITS.elements)
    throw Error(`elements has more than ${VERDICT_LIMITS.elements} entries`);
  const seen = new Set();
  const out = raw.map((entry) => {
    if (!object(entry)) throw Error("each element must be an object");
    const id = typeof entry.id === "string" ? entry.id : "";
    if (!allowed.includes(id))
      throw Error(`element id "${id}" is not one of the key's elements`);
    if (seen.has(id)) throw Error(`element "${id}" is judged twice`);
    seen.add(id);
    if (typeof entry.met !== "boolean")
      throw Error(`element "${id}" needs met true or false`);
    return {
      id,
      met: entry.met,
      evidence: cut(line(entry.evidence), VERDICT_LIMITS.evidence),
    };
  });
  if (mustBeComplete) {
    const missing = allowed.filter((id) => !seen.has(id));
    if (missing.length)
      throw Error(`elements does not judge ${missing.join(", ")}`);
  }
  return out;
}

/**
 * The verdict of one `check-verdict` reply, or an Error naming what is wrong
 * (the relay sends that back for one correction).
 * Returns {verdict, elements, reasonForTutor, askBack?, changed?,
 * misjudgedElement?, notes}.
 */
export function normalizeVerdict(answer, payload = {}) {
  if (!object(answer)) throw Error("The verdict must be an object");
  const check = object(payload) && object(payload.check) ? payload.check : {};
  const keyElements = Array.isArray(check.requiredElements)
    ? check.requiredElements
    : [];
  const allowed = keyElements
    .map((e) => (object(e) ? e.id : undefined))
    .filter((id) => typeof id === "string");
  if (!allowed.length) throw Error("The check has no required elements");
  const said = answer.verdict;
  if (typeof said !== "string" || !VERDICT_VALUES.includes(said))
    throw Error(`verdict must be one of ${VERDICT_VALUES.join(", ")}`);
  const reason = line(answer.reasonForTutor);
  if (!reason) throw Error("reasonForTutor must be a non-empty string");
  const notes = [];
  const elements = elementsOf(answer.elements, allowed, said !== "ask");
  if (said !== "ask" && !elements.length)
    throw Error("elements must judge every required element");
  const base = { reasonForTutor: cut(reason, VERDICT_LIMITS.reason) };
  if (said === "ask") {
    const askBack = line(answer.askBack);
    if (!askBack) throw Error("A verdict of ask needs an askBack question");
    return {
      verdict: "ask",
      elements,
      ...base,
      askBack: cut(askBack, VERDICT_LIMITS.askBack),
      notes,
    };
  }
  let verdict = derivedVerdict(elements);
  if (verdict !== said)
    notes.push(
      `The verdict "${said}" was corrected to "${verdict}": ${elements.filter((e) => e.met).length} of ${elements.length} elements are met.`,
    );
  const challenge = object(payload) ? payload.challenge : undefined;
  if (!object(challenge)) return { verdict, elements, ...base, notes };
  // A challenge changes the verdict only when it names a misjudged element
  // whose judgement actually differs from the previous one.
  const previous = object(challenge.previous) ? challenge.previous : {};
  const before = Array.isArray(previous.elements)
    ? previous.elements.filter((e) => object(e) && allowed.includes(e.id))
    : [];
  const named =
    typeof answer.misjudgedElement === "string" ? answer.misjudgedElement : "";
  const flipped =
    answer.changed === true &&
    allowed.includes(named) &&
    before.some(
      (e) =>
        e.id === named && e.met !== elements.find((x) => x.id === named)?.met,
    );
  if (flipped)
    return {
      verdict,
      elements,
      ...base,
      changed: true,
      misjudgedElement: named,
      notes,
    };
  if (answer.changed === true)
    notes.push(
      "The change was refused: no previously misjudged element was named.",
    );
  const keptVerdict = VERDICT_VALUES.includes(previous.verdict)
    ? previous.verdict
    : verdict;
  verdict = keptVerdict;
  return {
    verdict,
    elements: before.length
      ? before.map((e) => ({
          id: e.id,
          met: e.met === true,
          evidence: cut(line(e.evidence), VERDICT_LIMITS.evidence),
        }))
      : elements,
    ...base,
    changed: false,
    notes,
  };
}
