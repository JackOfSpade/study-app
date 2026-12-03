// API judges for generated classes, driven by a ladder results.jsonl.
//   methods:     do the slides' declared methods match what they do, do stuck-point
//                slides avoid tried methods, and is every reteach method taught?
//   correctness: does every claim in the deck match what its code really does
//                (server-side code execution)?
// node scripts/ai-capture/judge-classroom.mjs <methods|correctness> \
//   --results <results.jsonl> --cases <cases.json> [--only id1,id2]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { API_MODELS, apiCost } from "../lib/api-transport.mjs";

const MODEL = API_MODELS.opus;
const MAX_PAUSE_TURNS = 6;

/** The API key from STUDY_LADDER_API_KEY, or the refusal to start. */
export function requireKey(env = process.env) {
  const key = env.STUDY_LADDER_API_KEY;
  if (!key || !String(key).trim())
    throw new Error(
      "Refusing to start: STUDY_LADDER_API_KEY is not set. This judge spends API credits and reads its key only from that variable.",
    );
  return key;
}

const METHODS_RUBRIC = `You audit one generated class. Methods vocabulary: worked-example (a narrated walk-through of finished code or a finished solution), predict-trace and trace-table (count as one: the learner predicts or follows what code does, e.g. a steps figure), faded-example (a partly completed example for the learner to finish), parsons, write-it, whiteboard, contrast-case, analogy, smaller-steps.
Each slide may carry a "method" field: the one method the slide is built around.
Rules: (1) mislabelled: a slide whose declared "method" does not match its main teaching approach (what the slide really does, ignoring its check). Report {i, declared, actual}. Slides with no declared method are not mislabelled. (2) stuckBreaches: a slide that explains a stuck point (attemptRecord.stuck) must be built around a method not in methodsTried. It MAY still show code or a short trace in support, which is not a breach. A breach is a stuck-point slide whose main approach is a tried method. Checks are exempt. Report {i, method}. (3) reteachMismatch: deck.reteach lists methods; every one must be the real method of some stuck-point slide. List the reteach methods that no stuck-point slide is really built around. (4) Report methods used but missing from deck.methods as undeclared; they do not decide the verdict.
The verdict is FAIL when any mislabelled slide, stuck breach or reteach mismatch exists, otherwise PASS.
For each slide, name the method(s) it really uses and whether it explains a stuck point. Then fill the output schema.`;

const CORRECTNESS_SYSTEM = `You are a strict correctness auditor of one generated programming class (a JSON deck of slides). Use the code execution tool: run every Python block with python3 and every JavaScript block with node; for TypeScript claims about the compiler, install typescript with npm if available or reason carefully and say so. Verify every claimed output, error message, trace row, every frame of every steps figure (including the order of a heap's underlying array), every check answer and correctId, and any arithmetic. Report only real errors: a claim that differs from what really happens. Ignore style.
End your reply with one line of JSON and nothing after it: {"errors":[{"slide":n,"claim":"...","reality":"..."}],"checked":"one sentence on what you ran"}`;

const str = { type: "string" };
const int = { type: "integer" };
const strList = { type: "array", items: str };
const obj = (properties) => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

export const METHODS_SCHEMA = obj({
  slides: {
    type: "array",
    items: obj({
      i: int,
      methods: strList,
      explainsStuck: { type: "boolean" },
    }),
  },
  mislabelled: {
    type: "array",
    items: obj({ i: int, declared: str, actual: str }),
  },
  stuckBreaches: { type: "array", items: obj({ i: int, method: str }) },
  reteachMismatch: strList,
  undeclared: strList,
  verdict: { type: "string", enum: ["PASS", "FAIL"] },
  note: str,
});

/** The full request params for the methods judge of one deck. */
export function methodsRequest(payload, deck) {
  return {
    model: MODEL,
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    output_config: {
      effort: "high",
      format: { type: "json_schema", schema: METHODS_SCHEMA },
    },
    system: METHODS_RUBRIC,
    messages: [
      {
        role: "user",
        content: JSON.stringify({
          methodsTried: payload?.methodsTried ?? [],
          stuck: payload?.attemptRecord?.stuck ?? [],
          deck,
        }),
      },
    ],
  };
}

/** The request params for the correctness judge; `messages` continues a paused turn. */
export function correctnessRequest(payload, deck, messages) {
  return {
    model: MODEL,
    max_tokens: 32000,
    thinking: { type: "adaptive" },
    output_config: { effort: "high" },
    system: CORRECTNESS_SYSTEM,
    tools: [{ type: "code_execution_20260521", name: "code_execution" }],
    messages: messages ?? [
      {
        role: "user",
        content: JSON.stringify({ topic: payload?.topic, deck }),
      },
    ],
  };
}

const textOf = (message) =>
  (message.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");

/** `{errors, checked}` from the last line's JSON, or one "unparsed" error. */
export function parseCorrectness(text) {
  const last =
    String(text ?? "")
      .trim()
      .split("\n")
      .at(-1) ?? "";
  try {
    const parsed = JSON.parse(last.slice(last.indexOf("{")));
    if (!parsed || !Array.isArray(parsed.errors)) throw new Error("shape");
    return { errors: parsed.errors, checked: parsed.checked };
  } catch {
    return {
      errors: [
        {
          slide: -1,
          claim: "unparsed",
          reality: String(text ?? "").slice(-400),
        },
      ],
    };
  }
}

const deckOf = (row) => row.answers.at(-1).deck;
const caseFor = (cases, row) => {
  const found = cases[row.caseId];
  if (found === undefined)
    throw new Error(`No case "${row.caseId}" in the cases file.`);
  return found;
};

/** Judge every row's methods in parallel; cost sums apiCost over replies. */
export async function judgeMethods(client, rows, cases) {
  let costUsd = 0;
  const results = await Promise.all(
    rows.map(async (row) => {
      const payload = caseFor(cases, row);
      const deck = deckOf(row);
      const message = await client.messages.create(
        methodsRequest(payload, deck),
      );
      costUsd += apiCost(message.model ?? MODEL, message.usage) ?? 0;
      return {
        caseId: row.caseId,
        rep: row.rep,
        declared: deck.methods ?? [],
        reteach: deck.reteach ?? [],
        tried: payload.methodsTried ?? [],
        ...JSON.parse(textOf(message)),
      };
    }),
  );
  return { results, costUsd };
}

/** Judge every row's correctness in parallel, resuming pause_turn replies. */
export async function judgeCorrectness(client, rows, cases) {
  let costUsd = 0;
  const results = await Promise.all(
    rows.map(async (row) => {
      const payload = caseFor(cases, row);
      const deck = deckOf(row);
      const messages = correctnessRequest(payload, deck).messages;
      let response;
      for (let turn = 0; turn < MAX_PAUSE_TURNS; turn++) {
        response = await client.messages
          .stream(correctnessRequest(payload, deck, messages))
          .finalMessage();
        costUsd += apiCost(response.model ?? MODEL, response.usage) ?? 0;
        if (response.stop_reason !== "pause_turn") break;
        messages.splice(1, messages.length - 1, {
          role: "assistant",
          content: response.content,
        });
      }
      return {
        caseId: row.caseId,
        rep: row.rep,
        ...parseCorrectness(textOf(response)),
      };
    }),
  );
  return { results, costUsd };
}

/** The valid rows of a results.jsonl; a malformed line fails with its number. */
export function readRows(file, only) {
  const rows = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      if (!line.trim()) return;
      try {
        rows.push(JSON.parse(line));
      } catch (error) {
        throw new Error(
          `${file}: line ${index + 1} is not valid JSON (${error.message}).`,
        );
      }
    });
  return rows.filter(
    (row) => row.outcome === "valid" && (!only || only.has(row.caseId)),
  );
}

/** Parse `<mode> --results f --cases f [--only a,b]`. */
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const args = { mode };
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    if (
      !["--results", "--cases", "--only"].includes(flag) ||
      rest[i + 1] === undefined
    )
      throw new Error(`Unexpected argument: ${flag}`);
    args[flag.slice(2)] = rest[i + 1];
  }
  if (
    !["methods", "correctness"].includes(mode) ||
    !args.results ||
    !args.cases
  )
    throw new Error(
      "Usage: judge-classroom.mjs <methods|correctness> --results <results.jsonl> --cases <cases.json> [--only id1,id2]",
    );
  return args;
}

const list = (items) => (items ?? []).join(",");

function printMethods(results) {
  for (const o of results) {
    console.log(
      `${o.caseId} rep${o.rep} ${o.verdict} | tried ${list(o.tried)} | reteach ${list(o.reteach)} | declared ${list(o.declared)}`,
    );
    console.log(`  mislabelled ${JSON.stringify(o.mislabelled)}`);
    console.log(`  stuckBreaches ${JSON.stringify(o.stuckBreaches)}`);
    console.log(`  reteachMismatch ${JSON.stringify(o.reteachMismatch)}`);
    console.log(`  undeclared ${JSON.stringify(o.undeclared)} | ${o.note}`);
  }
}

function printCorrectness(results) {
  for (const o of results) {
    console.log(
      `\n${o.caseId} rep${o.rep}: ${o.errors.length} error(s) | ${o.checked ?? ""}`,
    );
    for (const e of o.errors)
      console.log(`  slide ${e.slide}: ${e.claim} -> ${e.reality}`);
  }
}

async function main(argv) {
  const args = parseArgs(argv);
  const apiKey = requireKey(process.env);
  const cases = Object.fromEntries(
    JSON.parse(readFileSync(args.cases, "utf8")).map((c) => [c.id, c.payload]),
  );
  const only = args.only ? new Set(args.only.split(",")) : undefined;
  const rows = readRows(args.results, only);
  const client = new Anthropic({ apiKey });
  const run = args.mode === "methods" ? judgeMethods : judgeCorrectness;
  const { results, costUsd } = await run(client, rows, cases);
  (args.mode === "methods" ? printMethods : printCorrectness)(results);
  console.log(`\njudge cost ~$${costUsd.toFixed(2)}`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
