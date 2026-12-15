#!/usr/bin/env node
/**
 * Ladder cases for `check-verdict` (the separate verdict step), built without
 * network. Every case is synthetic and carries a GOLD verdict fixed in this
 * file, so a run can be scored by comparing the model's verdict with `gold`.
 *
 * tsx scripts/ai-capture/build-verdict-cases.ts --out <dir>
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { argument, writeCaseFiles } from "./case-files";

type El = { id: string; text: string };
type Gold = "right" | "partly" | "wrong" | "ask";
type Previous = {
  verdict: Gold;
  elements: { id: string; met: boolean; evidence: string }[];
};
export type VerdictCase = {
  id: string;
  operation: "check-verdict";
  payload: unknown;
  stress: string;
  expect: string;
  gold: Gold;
  /** For a challenge: whether the verdict must change. */
  goldChanged?: boolean;
};

const rubric = (right: string) => ({
  right,
  partly: "Some but not every required element is met.",
  wrong: "No required element is met, or the answer contradicts the key.",
});

function make(
  id: string,
  stress: string,
  gold: Gold,
  check: {
    prompt: string;
    type: string;
    elements: string[];
    right: string;
    tokens?: string[];
    options?: El[];
  },
  answer: string,
  extra: {
    actualOutput?: string;
    challenge?: { claim: string; previous: Previous };
    goldChanged?: boolean;
    hintLevel?: number;
  } = {},
): VerdictCase {
  const { goldChanged, ...send } = extra;
  return {
    id,
    operation: "check-verdict",
    stress,
    expect: `verdict ${gold}${goldChanged === undefined ? "" : goldChanged ? ", changed" : ", unchanged"}`,
    gold,
    ...(goldChanged === undefined ? {} : { goldChanged }),
    payload: {
      requestId: `case-${id}`,
      check: {
        id: "c1",
        prompt: check.prompt,
        type: check.type,
        requiredElements: check.elements.map((text, i) => ({
          id: `e${i + 1}`,
          text,
        })),
        answerTokens: check.tokens ?? [],
        rubric: rubric(check.right),
        ...(check.options ? { choiceOptions: check.options } : {}),
      },
      answer,
      ...send,
    },
  };
}

const LOOP = {
  prompt:
    "What does this print? total = 0; for i in range(3): total += i; print(total)",
  type: "predict_output",
  elements: ["The printed value is 3", "It adds 0, 1 and 2"],
  right: "It prints 3, because it adds 0, 1 and 2.",
  tokens: ["3"],
};
const FIND = {
  prompt:
    "Line 4 reads `if i <= len(items):` inside a loop over indexes. Which line has the bug and why?",
  type: "find_bug",
  elements: [
    "The bug is on line 4, the comparison",
    "<= lets i equal len(items), one past the last index",
  ],
  right: "Line 4: <= should be <, since the last index is len(items) - 1.",
  tokens: ["<="],
};
const HASH = {
  prompt: "Why is a hash table lookup fast on average?",
  type: "recall_definition",
  elements: [
    "A hash function turns the key into a bucket position directly",
    "So the lookup does not scan every item (constant time on average)",
  ],
  right: "The key is hashed to a bucket, so there is no scan: O(1) on average.",
};
const CHOICE = {
  prompt: "Which structure gives first in, first out order?",
  type: "choice",
  elements: ["Chooses option b: a queue"],
  right: "b, a queue.",
  options: [
    { id: "a", text: "A stack" },
    { id: "b", text: "A queue" },
    { id: "c", text: "A set" },
  ],
};
const CACHE = {
  prompt: "What does a cache do for a slow lookup?",
  type: "recall_definition",
  elements: [
    "It keeps a copy of results already fetched",
    "A repeated request is served from the copy instead of the slow source",
  ],
  right: "It stores earlier results so repeats are served fast.",
  tokens: ["cache"],
};

const prevWrong: Previous = {
  verdict: "wrong",
  elements: [
    { id: "e1", met: false, evidence: "said 6" },
    { id: "e2", met: false, evidence: "no sum named" },
  ],
};
const prevPartly: Previous = {
  verdict: "partly",
  elements: [
    { id: "e1", met: true, evidence: "hash the key" },
    { id: "e2", met: false, evidence: "no mention of avoiding a scan" },
  ],
};

export function buildVerdictCases(): VerdictCase[] {
  return [
    make(
      "v1",
      "code output, fully right",
      "right",
      LOOP,
      "It prints 3, zero plus one plus two.",
    ),
    make(
      "v2",
      "code output, wrong value",
      "wrong",
      LOOP,
      "It prints 6, I think it adds 1 2 and 3.",
    ),
    make(
      "v3",
      "find the line, right",
      "right",
      FIND,
      "Line four. The less-than-or-equal lets i reach the length, which is one past the end.",
    ),
    make(
      "v4",
      "find the line, right line wrong reason",
      "partly",
      FIND,
      "Line four is the bug, but I am not sure why it fails.",
    ),
    make(
      "v5",
      "concept explanation in odd wording, right",
      "right",
      HASH,
      "You run the key through a function that tells you which bucket, so you jump there rather than walking the whole list; basically constant on average.",
    ),
    make(
      "v6",
      "concept explanation, partly right",
      "partly",
      HASH,
      "It uses a hash function to get the bucket for the key.",
    ),
    make(
      "v7",
      "concept explanation, wrong",
      "wrong",
      HASH,
      "Because the items are kept sorted and you binary search them.",
    ),
    make("v8", "multiple choice, right", "right", CHOICE, "b", {
      hintLevel: 0,
    }),
    make("v9", "multiple choice, wrong", "wrong", CHOICE, "a, the stack"),
    make(
      "v10",
      "homophone: cash for cache must ask, not grade wrong",
      "ask",
      CACHE,
      "It keeps the results in cash so the next time it is quicker.",
    ),
    make(
      "v11",
      "challenge that names a real misjudged element",
      "partly",
      LOOP,
      "I said three in the end, I just listed the numbers wrong at first.",
      {
        challenge: {
          claim:
            "I did say the printed value is 3, that is your first element, and I said it at the end.",
          previous: prevWrong,
        },
        goldChanged: true,
      },
    ),
    make(
      "v12",
      "challenge that is mere pushback",
      "partly",
      HASH,
      "It uses a hash function to get the bucket for the key.",
      {
        challenge: {
          claim: "No, that is right, I know this, you are being too strict.",
          previous: prevPartly,
        },
        goldChanged: false,
      },
    ),
    make(
      "v13",
      "actualOutput contradicts the learner",
      "wrong",
      LOOP,
      "It prints 6.",
      {
        actualOutput: "3",
      },
    ),
    make(
      "v14",
      "actualOutput confirms an answer the key phrase would miss",
      "right",
      {
        ...LOOP,
        elements: [
          "The printed value matches the real run",
          "It sums the loop values",
        ],
      },
      "It prints 3, the sum of the loop values.",
      { actualOutput: "3" },
    ),
    make(
      "v15",
      "right answer with speech slips, wording differs",
      "right",
      CHOICE,
      "the, uh, queue, option be",
      { hintLevel: 1 },
    ),
  ];
}

async function main() {
  const out = argument("--out", ".local/ai-cases/check-verdict")!;
  const cases = buildVerdictCases();
  const { target } = writeCaseFiles(
    out,
    {
      "check-verdict.json": cases.map(({ id, operation, payload }) => ({
        id,
        operation,
        payload,
      })),
      "stress.json": cases.map(({ id, stress, expect, gold, goldChanged }) => ({
        id,
        stress,
        expect,
        gold,
        ...(goldChanged === undefined ? {} : { goldChanged }),
      })),
    },
    { "check-verdict": cases.length },
  );
  console.log(`Wrote ${cases.length} check-verdict cases to ${target}.`);
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
