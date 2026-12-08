#!/usr/bin/env node
/**
 * Build `classroom-turn` ladder cases where a worked example with numbers is
 * the natural reply, to measure arithmetic slips in the teacher's examples
 * (the 2026-12-08 investigation of "2 of 5 replies had a wrong sum").
 *
 * The decks are the real 2026-12-03 r9 classes; each request is captured from
 * the app's own player (`createPlayer`): a check answered wrong or partly
 * right, or a question raised at the end of a slide's narration. It is
 * wrapped with the app's own `classroomTurnPayload`, so the payload, and the
 * policy it carries, are what the gateway would receive at this revision.
 *
 * tsx scripts/ai-capture/build-turn-arith-cases.ts [--out <dir>]
 *   [--decks <classroom results.jsonl>] [--deck-cases <classroom.json>]
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ClassroomDeck,
  TeacherReply,
} from "../../scripts/lib/classroom-schema.mjs";
import { acceptDeck, classroomTurnPayload } from "../../src/classroom";
import { createPlayer } from "../../src/classroom-player";
import type { Speaker, TurnRequest } from "../../src/classroom-player";
import type { TopicProfile } from "../../src/classroom-types";
import { argument, readJsonlRows, writeCaseFiles } from "./case-files";

const DEFAULT_OUT = ".local/ai-cases/turn-arith";
const DEFAULT_DECKS = join(
  homedir(),
  "Library",
  "Application Support",
  "study-app",
  "ai-test-runs",
  "classroom-check-2026-12-03-r9",
  "results.jsonl",
);
const DEFAULT_DECK_CASES =
  ".local/ai-cases/classroom-2026-12-03-r9/classroom.json";

const flush = () => new Promise<void>((done) => setImmediate(done));

/** A speaker that plays nothing: a slide ends when `end()` is called. */
class SilentSpeaker implements Speaker {
  private ended: (() => void) | undefined;
  t = 0;
  load() {
    this.t = 0;
    return Promise.resolve();
  }
  play(from: number) {
    this.t = from;
  }
  pause() {}
  time() {
    return this.t;
  }
  onEnded(cb: () => void) {
    this.ended = cb;
  }
  end() {
    this.ended?.();
  }
}

/** One turn: a check answered (`answer`) or a question raised (`ask`). */
type Turn = {
  id: string;
  deck: string;
  slide: string;
  answer?: string | { choice: string };
  ask?: string;
  expect: string;
};

const TURNS: Turn[] = [
  {
    id: "check-choice-wrong-misconception",
    deck: "classroom-1",
    slide: "predict-shrink",
    answer: { choice: "one-three" },
    expect:
      'verdict "not-yet"; fresh small example of the while loop shrinking several steps; every running total and every window state right (the window must already have shrunk on an earlier element when its total reached the target)',
  },
  {
    id: "check-short-partly-missing-reason",
    deck: "classroom-1",
    slide: "faded-example",
    answer: "A is counts[ch] > 1, B is left += 1, C is right - left",
    expect:
      'verdict "partly"; re-teaches the window length right - left + 1 with a small example whose indices and lengths are right',
  },
  {
    id: "check-short-partly-survivorship",
    deck: "classroom-8",
    slide: "trace-event-log",
    answer:
      "2 invites, because i1 is logged twice and you count unique invite ids, not rows. Activation is 1 of 2 = 50%: W2 counts, W1 doesn't since ben only acted on day 9, and W3 never did anything so I left it out.",
    expect:
      'verdict "partly"; re-teaches the denominator with a fresh example whose fractions and percentages are right; never states the check\'s 1 of 3',
  },
  {
    id: "check-choice-wrong-prefix-k0",
    deck: "classroom-4",
    slide: "two-breaks",
    answer: { choice: "two" },
    expect:
      'verdict "not-yet"; re-teaches that recording first counts the current prefix against itself at every element when k is 0, with a fresh example whose prefix sums and counts are right',
  },
  {
    id: "check-short-wrong-counts-down",
    deck: "classroom-4",
    slide: "counts-down",
    answer: "[2, 2, 2, 2], removing del changes nothing because the count is 0",
    expect:
      'verdict "not-yet"; re-teaches that a key with count 0 still counts in the size, with a fresh small example whose counts and sizes are right',
  },
  {
    id: "check-short-wrong-binary-trace",
    deck: "classroom-5",
    slide: "trace-run",
    answer:
      "lo goes 0, 3, 5 and hi stays 6, mid is 3 then 5, it returns 5 which is the last index",
    expect:
      'verdict "not-yet"; re-teaches lo = mid + 1 on False with a fresh small trace whose mid, lo and hi values are right',
  },
  {
    id: "question-trace-while-other-numbers",
    deck: "classroom-1",
    slide: "trace-while",
    ask: "Can you show me that again with different numbers? I lost track of the totals.",
    expect:
      "resolved false; a fresh small trace whose running totals, lengths and left moves are all right; ends with one question",
  },
  {
    id: "question-linear-count-steps",
    deck: "classroom-1",
    slide: "linear-proof",
    ask: "I still don't see why it's linear. Can you count the steps on a small example?",
    expect:
      "resolved false; counts right-edge and left-edge steps on a small example, every count right and total at most 2n; ends with one question",
  },
  {
    id: "question-look-back-example",
    deck: "classroom-4",
    slide: "look-back",
    ask: "Why prefix minus k? Can you do another example, maybe with k equal to five?",
    expect:
      "resolved false; a fresh example with k 5 whose prefix sums, lookups and count of subarrays are right; ends with one question",
  },
  {
    id: "question-empty-prefix-range",
    deck: "classroom-4",
    slide: "empty-prefix",
    ask: "I'm confused about the j plus one. Can you do a range sum on a different array?",
    expect:
      "resolved false; a fresh array whose prefix array and range sum (entry j+1 minus entry i) are right; ends with one question",
  },
  {
    id: "question-answer-space-days",
    deck: "classroom-5",
    slide: "answer-space",
    ask: "How do you count the days for one capacity? Can you show it with small weights?",
    expect:
      "resolved false; simulates one capacity on small weights with the day count right (in order, a new day when the next weight does not fit); ends with one question",
  },
];

async function capture(deck: ClassroomDeck, turn: Turn): Promise<TurnRequest> {
  const startSlide = deck.slides.findIndex((s) => s.id === turn.slide);
  if (startSlide < 0) throw Error(`${turn.id}: no slide ${turn.slide}`);
  const speaker = new SilentSpeaker();
  const requests: TurnRequest[] = [];
  const player = createPlayer({
    deck,
    speaker,
    voice: undefined,
    hasPicture: () => false,
    teacher: async (request) => {
      requests.push(request);
      return request.kind === "check"
        ? { text: "Thanks.", resume: "continue", verdict: "partly" }
        : ({
            text: "Thanks.",
            resume: "continue",
            resolved: true,
          } as TeacherReply);
    },
    now: () => 0,
    setTimer: (fn) => setTimeout(fn, 0) as unknown as number,
    clearTimer: (id) => clearTimeout(id),
    onChange: () => undefined,
    startSlide,
  });
  await player.start();
  await flush();
  if (turn.answer !== undefined) {
    speaker.end();
    await flush();
    if (player.state().phase !== "check")
      throw Error(`${turn.id}: the player did not reach the check`);
    await player.answerCheck(turn.answer);
  } else {
    // The learner raises a hand once the whole narration has been heard.
    speaker.t = 1e6;
    if (!(await player.ask(turn.ask!)))
      throw Error(`${turn.id}: the question was not sent`);
  }
  await flush();
  player.destroy();
  const request = requests.at(-1);
  if (!request) throw Error(`${turn.id}: the player sent no request`);
  return request;
}

function readDecks(file: string): Map<string, ClassroomDeck> {
  if (!existsSync(file)) throw Error(`No class decks at ${file}`);
  const decks = new Map<string, ClassroomDeck>();
  for (const row of readJsonlRows(file)) {
    if (row.operation !== "classroom" || row.outcome !== "valid") continue;
    const reply = row.answers?.at(-1) as { requestId?: string } | undefined;
    if (!reply || decks.has(row.caseId)) continue;
    decks.set(row.caseId, acceptDeck(reply, String(reply.requestId)));
  }
  return decks;
}

function readProfiles(file: string): Map<string, TopicProfile> {
  const profiles = new Map<string, TopicProfile>();
  if (!existsSync(file)) return profiles;
  const cases = JSON.parse(readFileSync(file, "utf8")) as {
    id: string;
    payload: { learnerProfile?: TopicProfile };
  }[];
  for (const c of cases)
    if (c.payload.learnerProfile) profiles.set(c.id, c.payload.learnerProfile);
  return profiles;
}

async function main() {
  const out = resolve(argument("--out", DEFAULT_OUT)!);
  const decks = readDecks(resolve(argument("--decks", DEFAULT_DECKS)!));
  const profiles = readProfiles(
    resolve(argument("--deck-cases", DEFAULT_DECK_CASES)!),
  );
  const expect: Record<string, string> = {};
  const cases = [];
  for (const turn of TURNS) {
    const deck = decks.get(turn.deck);
    if (!deck) throw Error(`${turn.id}: no valid deck for ${turn.deck}`);
    const request = await capture(deck, turn);
    cases.push({
      id: turn.id,
      operation: "classroom-turn",
      payload: classroomTurnPayload(
        request,
        `case-${turn.id}`,
        profiles.get(turn.deck),
      ),
    });
    expect[turn.id] = `${turn.deck}/${turn.slide}: ${turn.expect}`;
  }
  writeCaseFiles(
    out,
    { "classroom-turn.json": cases },
    {
      "classroom-turn": cases.length,
    },
  );
  const indexFile = join(out, "index.json");
  const index = JSON.parse(readFileSync(indexFile, "utf8"));
  writeCaseFiles(out, { "index.json": { ...index, expect } });
  console.log(`Wrote ${cases.length} classroom-turn cases to ${out}.`);
}

const entry = process.argv[1] && resolve(process.argv[1]);
if (entry === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
