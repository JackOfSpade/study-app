// Text for the voice: no raw code characters (backticks, operators, brackets,
// decorators' "@", dunder underscores) may reach text-to-speech, which reads
// them as noise, silence or the wrong word. Each is replaced by a short spoken
// form. Pure; the written text on the board and in the transcript is not
// changed, only what is sent to the voice.

const OPERATORS = [
  ["**=", "power equals"],
  ["//=", "floor divide equals"],
  [">>=", "shift right equals"],
  ["<<=", "shift left equals"],
  ["===", "strictly equals"],
  ["!==", "strictly not equals"],
  ["...", "dot dot dot"],
  ["**", "to the power of"],
  ["//", "floor divided by"],
  ["==", "equals equals"],
  ["!=", "is not equal to"],
  ["<=", "is at most"],
  [">=", "is at least"],
  ["+=", "plus equals"],
  ["-=", "minus equals"],
  ["*=", "times equals"],
  ["/=", "divided by equals"],
  ["%=", "modulo equals"],
  [":=", "walrus"],
  ["->", "returns"],
  ["=>", "arrow"],
  ["&&", "and"],
  ["||", "or"],
  ["<<", "shift left"],
  [">>", "shift right"],
  ["+", "plus"],
  ["*", "times"],
  ["/", "divided by"],
  ["%", "modulo"],
  ["=", "equals"],
  ["<", "is less than"],
  [">", "is greater than"],
  ["&", "and"],
  ["|", "or"],
  ["^", "xor"],
  ["~", "bitwise not"],
];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const OPERATOR_RE = new RegExp(
  OPERATORS.map(([literal]) => escapeRe(literal)).join("|"),
  "g",
);
const OPERATOR_WORDS = new Map(OPERATORS);

const sayNumber = (part) =>
  /^-\d+$/.test(part) ? `minus ${part.slice(1)}` : part;

/** The words for the inside of `[a:b]` or `[a:b:c]`. */
function sliceWords(inner) {
  const [a = "", b = "", c] = inner.split(":").map((s) => s.trim());
  const range =
    a && b
      ? `${sayNumber(a)} to ${sayNumber(b)}`
      : a
        ? `from ${sayNumber(a)}`
        : b
          ? `up to ${sayNumber(b)}`
          : "everything";
  if (c === undefined) return `slice ${range}`;
  if (!c) return `slice ${range}`;
  return c === "-1"
    ? `slice ${range}, reversed`
    : `slice ${range}, every ${sayNumber(c)}`;
}

/** Characters that must never reach the voice. */
export const RAW_CODE_CHARACTERS = /[`{}[\]<>|\\^~@#$*=+_/]/;

/** `text` with code characters replaced by short spoken forms. */
export function normaliseForSpeech(text) {
  if (typeof text !== "string") return "";
  let s = text;
  // A fenced block is on the board, not read out.
  s = s.replace(/```[\s\S]*?```/g, " the code shown on the board ");
  // f-strings: the template is not read character by character.
  s = s.replace(/\b[fF](["'])(?:(?!\1).)*\1/g, "an f-string");
  // Decorators.
  s = s.replace(
    /(^|[\s(,])@([A-Za-z_][\w.]*)/g,
    (_, lead, name) => `${lead}the ${name.replace(/\./g, " dot ")} decorator`,
  );
  // Dunder names: __init__ -> dunder init.
  s = s.replace(
    /\b__([A-Za-z0-9]+(?:_[A-Za-z0-9]+)*)__\b/g,
    (_, name) => `dunder ${name}`,
  );
  // Slices, then indexes, then list literals.
  s = s.replace(
    /(\w|\))\[([^[\]]*:[^[\]]*)\]/g,
    (_, before, inner) => `${before} ${sliceWords(inner)}`,
  );
  s = s.replace(
    /(\w|\))\[([^[\]]*)\]/g,
    (_, before, inner) => `${before} index ${inner}`,
  );
  s = s.replace(/\[([^[\]]*)\]/g, (_, inner) =>
    inner.trim() ? `a list of ${inner}` : "an empty list",
  );
  s = s.replace(/\{\s*\}/g, "empty braces");
  // Star arguments, percentages, negative numbers.
  s = s.replace(/(^|[\s(,])\*\*(?=[A-Za-z_])/g, "$1double star ");
  s = s.replace(/(^|[\s(,])\*(?=[A-Za-z_])/g, "$1star ");
  s = s.replace(/(\d)\s*%/g, "$1 percent");
  s = s.replace(/(^|[\s(=,:])-(?=\d)/g, "$1minus ");
  s = s.replace(/(\s)-(\s)/g, "$1minus$2");
  // Calls: name(args) -> name of args; name() -> name call.
  s = s.replace(/([A-Za-z_]\w*)\(\)/g, "$1 call");
  s = s.replace(/([A-Za-z_]\w*)\(([^()]+)\)/g, (whole, name, args) =>
    /^(s|es)$/.test(args) ? whole : `${name} of ${args}`,
  );
  s = s.replace(OPERATOR_RE, (op) => ` ${OPERATOR_WORDS.get(op)} `);
  s = s.replace(/#/g, " hash ").replace(/\\n/g, " backslash n ");
  // Whatever is left of the raw characters.
  s = s.replace(/[`{}[\]<>|\\^~@$*]/g, " ").replace(/_/g, " ");
  return s
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}
