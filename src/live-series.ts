/**
 * A topic taught as lectures (docs/CLASSROOM.md, "Lectures"): each lecture is
 * about 30 minutes of material, like a college lecture, and a topic that needs
 * more is taught in several. Only one lecture is written at a time, when the
 * learner reaches it, from what the earlier lectures taught and how the
 * learner took part in the last one.
 *
 * Each lecture is its own stored live class. Lecture 1 is kept under the
 * topic's own key, so every class stored before lectures existed is lecture 1
 * of its topic and is never moved; lecture n (n >= 2) under `topic#Ln`. A
 * plan says whether it is its topic's last lecture (`lastPart`); a plan that
 * does not say (every plan stored before lectures existed) is the last.
 */
import type { LiveClassRecord, LivePlan } from "./live-types";

/** The most lectures one topic is taught in, re-teaching included. */
export const MAX_LECTURES = 20;

const LECTURE_SUFFIX = /#L([1-9]\d?)$/;

/** The key a topic's lecture `n` is stored under. */
export function lectureKey(topicKey: string, n: number): string {
  return n <= 1 ? topicKey : `${topicKey}#L${n}`;
}

/** The topic and lecture number a stored key names. */
export function lectureOfKey(key: string): { topicKey: string; n: number } {
  const found = LECTURE_SUFFIX.exec(key);
  if (!found) return { topicKey: key, n: 1 };
  const n = Number(found[1]);
  return n >= 2 && n <= MAX_LECTURES
    ? { topicKey: key.slice(0, found.index), n }
    : { topicKey: key, n: 1 };
}

/** True when a plan is its topic's last lecture (a plan that does not say is). */
export const isLastLecture = (plan: Pick<LivePlan, "lastPart"> | undefined) =>
  plan?.lastPart !== false;

/** Where a topic's lectures stand. */
export interface SeriesState {
  /** The stored lectures, lecture 1 first (`n` is each one's number). */
  lectures: { n: number; record: LiveClassRecord }[];
  /**
   * The lecture the learner is on:
   * - `open`: a lecture being prepared, ready, or failed: open it;
   * - `next`: every lecture so far is finished and more are planned: write
   *   lecture `n`;
   * - `done`: the last lecture is finished (or nothing is stored: `n` is 1
   *   and there is no record).
   */
  current:
    | { kind: "open"; n: number; record: LiveClassRecord }
    | { kind: "next"; n: number }
    | { kind: "done"; n: number; record?: LiveClassRecord };
  /** When the newest finished lecture ended (ISO), if any did. */
  lastFinishedAt?: string;
}

/** Where a topic's lectures stand, from its stored rows (in any order; rows
 * of other topics and malformed keys are ignored). A row being prepared as a
 * replacement counts as the class it replaces until it is ready, as
 * `usableLiveClass` reads it. */
export function seriesState(
  topicKey: string,
  rows: readonly LiveClassRecord[],
): SeriesState {
  const lectures = rows
    .map((record) => ({ ...lectureOfKey(record.key), record }))
    .filter((row) => row.topicKey === topicKey)
    .sort((a, z) => a.n - z.n)
    .map(({ n, record }) => ({
      n,
      record:
        record.state === "preparing" && record.replaces
          ? record.replaces
          : record,
    }));
  const finished = lectures.filter((l) => l.record.state === "finished");
  const lastFinishedAt = finished
    .map((l) => l.record.finishedAt)
    .filter((at): at is string => typeof at === "string")
    .sort()
    .pop();
  const newest = lectures[lectures.length - 1];
  if (!newest) return { lectures, current: { kind: "done", n: 1 } };
  if (newest.record.state !== "finished")
    return {
      lectures,
      current: { kind: "open", n: newest.n, record: newest.record },
      ...(lastFinishedAt ? { lastFinishedAt } : {}),
    };
  const more = !isLastLecture(newest.record.plan) && newest.n < MAX_LECTURES;
  return {
    lectures,
    current: more
      ? { kind: "next", n: newest.n + 1 }
      : { kind: "done", n: newest.n, record: newest.record },
    ...(lastFinishedAt ? { lastFinishedAt } : {}),
  };
}

/** One earlier lecture, as the next lecture's writer is told it. */
export interface EarlierLecture {
  part: number;
  title: string;
  summary?: string;
  /** The goals of the points it taught, in order. */
  taught: string[];
  /** The goals of the points it planned and never reached. */
  notReached: string[];
  minutesPlanned?: number;
  minutesTaken?: number;
}

/** How the learner took part in the last lecture: bounded, the learner's own
 * words only where they help the next lecture (questions, answers). Sent
 * only in the plan-writing request, never to diagnostics or events. */
export interface LastLectureDigest extends EarlierLecture {
  /** "left": the class was closed before it ended. */
  ended: "finished" | "left";
  /** Wrong and partly right first. */
  checks: {
    prompt: string;
    verdict: "right" | "partly" | "wrong" | "skipped";
    answer?: string;
  }[];
  /** The learner's questions, in their words. */
  questions: string[];
  /** What the learner said when they cut the tutor off, or said they were
   * lost, asked to slow down or to see it again. */
  confusions: string[];
  /** Drawings or pictures the learner asked for. */
  drawRequests: string[];
}

/** The `series` field of a class-plan request for lecture `part` (>= 2). */
export interface SeriesPayload {
  part: number;
  /** Every earlier lecture, oldest first (at most 6; lecture 1 always kept). */
  earlier: EarlierLecture[];
  /** What the previous lecture's plan left for later lectures (`later`). */
  left: string[];
  lastLecture: LastLectureDigest;
}

/** Bounds of the history the next lecture's writer is sent. */
export const SERIES_LIMITS = Object.freeze({
  earlier: 6,
  title: 200,
  summary: 300,
  /** Point goals listed per lecture, taught and not reached each. */
  goals: 12,
  goal: 300,
  left: 8,
  leftItem: 200,
  checks: 6,
  prompt: 400,
  answer: 300,
  questions: 6,
  question: 300,
  confusions: 4,
  confusion: 300,
  drawRequests: 3,
  drawRequest: 300,
  /** The whole payload, as JSON. */
  bytes: 6000,
});

/** Whitespace collapsed, cut to `max` characters. */
const clip = (text: unknown, max: number): string =>
  typeof text === "string"
    ? text.replace(/\s+/g, " ").trim().slice(0, max)
    : "";

const finiteMinutes = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;

/** How long a lecture ran, in whole minutes: the log's last clock, or the
 * time between its start and end when it has no log. */
function minutesTaken(record: LiveClassRecord): number | undefined {
  const log = Array.isArray(record.log) ? record.log : [];
  let last = -1;
  for (const entry of log) {
    const t = entry?.t;
    if (typeof t === "number" && Number.isFinite(t) && t > last) last = t;
  }
  if (last >= 0) return finiteMinutes(last / 60_000);
  if (record.startedAt && record.finishedAt) {
    const ms = Date.parse(record.finishedAt) - Date.parse(record.startedAt);
    return finiteMinutes(ms / 60_000);
  }
  return undefined;
}

/** One lecture's outline: what it taught and what it never reached. */
function outlineOf(record: LiveClassRecord, part: number): EarlierLecture {
  const plan = record.plan;
  const points = Array.isArray(plan?.points) ? plan.points : [];
  const covered = new Set(Array.isArray(record.covered) ? record.covered : []);
  const goalOf = new Map(
    points
      .filter((p) => p && typeof p.id === "string")
      .map((p) => [p.id, clip(p.goal, SERIES_LIMITS.goal)]),
  );
  const taught = (Array.isArray(record.covered) ? record.covered : [])
    .map((id) => goalOf.get(id))
    .filter((goal): goal is string => !!goal)
    .slice(0, SERIES_LIMITS.goals);
  const notReached = points
    .filter((p) => p && !covered.has(p.id))
    .map((p) => clip(p.goal, SERIES_LIMITS.goal))
    .filter(Boolean)
    .slice(0, SERIES_LIMITS.goals);
  const summary = clip(plan?.summary, SERIES_LIMITS.summary);
  const planned = finiteMinutes(plan?.minutes);
  const taken = minutesTaken(record);
  return {
    part,
    title:
      clip(plan?.title, SERIES_LIMITS.title) ||
      clip(record.title, SERIES_LIMITS.title),
    ...(summary ? { summary } : {}),
    taught,
    notReached,
    ...(planned !== undefined ? { minutesPlanned: planned } : {}),
    ...(taken !== undefined ? { minutesTaken: taken } : {}),
  };
}

const ASKS =
  /^(what|why|how|when|where|which|who|whose|can|could|does|do|did|is|are|was|were|should|would|will|isn't|doesn't|aren't)\b/i;
const asks = (line: string) => /[?？]$/.test(line) || ASKS.test(line);
/** Saying they are lost, or asking to slow down or to hear it again. */
const LOST =
  /\b(slow(er)?( it)? down|too fast|(i'?m|i am|getting) (lost|confused)|confus(ed|ing)|(don'?t|do not|didn'?t|did not) (get|understand|follow|catch)|lost me|(say|go over|explain|show|repeat) (that|it|this)( part)? again|repeat (that|it|this)|one more time|what do you mean)\b/i;
/** Asking for a drawing or a picture. */
const DRAWS =
  /\b(draw|drawing|sketch|diagram|picture|illustrat\w*|visuali[sz]\w*|image)\b/i;

const VERDICT_ORDER: Record<string, number> = {
  wrong: 0,
  partly: 1,
  skipped: 2,
  right: 3,
};

/** The learner's lines split as the class heard them: answers to an open
 * check, and everything else (with whether it cut the tutor off). */
function learnerLines(record: LiveClassRecord) {
  const said: { text: string; afterCut: boolean }[] = [];
  let open: string | null = null;
  let previous: LiveClassRecord["log"][number] | undefined;
  for (const entry of Array.isArray(record.log) ? record.log : []) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.role === "learner") {
      const text = clip(entry.text, 4000);
      if (text && !open)
        said.push({
          text,
          afterCut: previous?.role === "tutor" && previous.cut !== undefined,
        });
      previous = entry;
      continue;
    }
    if (entry.role !== "tutor") continue;
    previous = entry;
    for (const tag of Array.isArray(entry.tags) ? entry.tags : []) {
      if (!tag || (entry.cut !== undefined && tag.at > entry.cut)) continue;
      const id = tag.attrs?.check ?? tag.attrs?.id;
      if (tag.name === "check" && tag.attrs?.id) open = tag.attrs.id;
      else if (
        (tag.name === "verdict" && open && id === open) ||
        (tag.name === "covered" && open)
      )
        open = null;
    }
  }
  return said;
}

/** The latest asking lines first in the choosing, then the longest others
 * of four words or more (as the class result chooses its questions). */
function chooseQuestions(lines: readonly string[], max: number): string[] {
  const chosen = new Set<number>();
  for (let i = lines.length - 1; i >= 0 && chosen.size < max; i--)
    if (asks(lines[i])) chosen.add(i);
  const rest = lines
    .map((line, i) => ({ i, words: line.split(/\s+/).length }))
    .filter(({ i, words }) => !chosen.has(i) && words >= 4)
    .sort((a, b) => b.words - a.words || b.i - a.i);
  for (const { i } of rest) {
    if (chosen.size >= max) break;
    chosen.add(i);
  }
  return lines.filter((_line, i) => chosen.has(i));
}

/** How the learner took part in a stored lecture, bounded. Tolerates a log
 * cut short, a missing plan and malformed numbers. */
export function lastLectureDigest(record: LiveClassRecord): LastLectureDigest {
  const outline = outlineOf(record, lectureOfKey(record.key).n);
  const plan = record.plan;
  const prompts = new Map<string, string>();
  for (const check of Array.isArray(plan?.checks) ? plan.checks : []) {
    const prompt = (check as { prompt?: unknown } | undefined)?.prompt;
    if (check && typeof check.id === "string" && typeof prompt === "string")
      prompts.set(check.id, prompt);
  }
  for (const point of Array.isArray(plan?.points) ? plan.points : [])
    if (point?.check && !prompts.has(point.check) && point.goal)
      prompts.set(point.check, point.goal);
  const checks = Object.entries(
    record.checks && typeof record.checks === "object" ? record.checks : {},
  )
    .filter(([, result]) => result && result.verdict in VERDICT_ORDER)
    .sort(
      ([, a], [, z]) =>
        VERDICT_ORDER[a.verdict] - VERDICT_ORDER[z.verdict] ||
        (Number.isFinite(a.at) ? a.at : 0) - (Number.isFinite(z.at) ? z.at : 0),
    )
    .slice(0, SERIES_LIMITS.checks)
    .map(([id, result]) => {
      const answer = clip(result.answer, SERIES_LIMITS.answer);
      return {
        prompt: clip(prompts.get(id) ?? id, SERIES_LIMITS.prompt),
        verdict: result.verdict,
        ...(answer ? { answer } : {}),
      };
    });
  const lines = learnerLines(record);
  const drawRequests = lines
    .filter((l) => DRAWS.test(l.text))
    .map((l) => clip(l.text, SERIES_LIMITS.drawRequest))
    .slice(-SERIES_LIMITS.drawRequests);
  const drawn = new Set(drawRequests);
  const confusions = lines
    .filter(
      (l) =>
        (l.afterCut || LOST.test(l.text)) &&
        !drawn.has(clip(l.text, SERIES_LIMITS.drawRequest)),
    )
    .map((l) => clip(l.text, SERIES_LIMITS.confusion))
    .slice(-SERIES_LIMITS.confusions);
  const taken = new Set([...drawn, ...confusions]);
  const questions = chooseQuestions(
    lines
      .map((l) => clip(l.text, SERIES_LIMITS.question))
      .filter((text) => !taken.has(text)),
    SERIES_LIMITS.questions,
  );
  return {
    ...outline,
    ended: record.state === "finished" ? "finished" : "left",
    checks,
    questions,
    confusions,
    drawRequests,
  };
}

const size = (value: unknown) => JSON.stringify(value).length;

/**
 * The `series` field of the class-plan request for lecture `part`, from the
 * topic's earlier lectures (oldest first; the last of them is the one the
 * learner just took). Kept within `SERIES_LIMITS.bytes` of JSON by trimming
 * the longest lists first. Throws when there is no earlier lecture.
 */
export function seriesPayloadOf(
  lectures: readonly { n: number; record: LiveClassRecord }[],
  part: number,
): SeriesPayload {
  const last = lectures[lectures.length - 1];
  if (!last) throw RangeError("A later lecture needs an earlier one.");
  const kept =
    lectures.length > SERIES_LIMITS.earlier
      ? [lectures[0], ...lectures.slice(-(SERIES_LIMITS.earlier - 1))]
      : [...lectures];
  const later = last.record.plan?.later;
  const payload: SeriesPayload = {
    part,
    earlier: kept.map(({ n, record }) => outlineOf(record, n)),
    left: (Array.isArray(later) ? later : [])
      .map((item) => clip(item, SERIES_LIMITS.leftItem))
      .filter(Boolean)
      .slice(0, SERIES_LIMITS.left),
    lastLecture: { ...lastLectureDigest(last.record), part: last.n },
  };
  const digest = payload.lastLecture;
  const cut = (list: string[], keep: number, max: number) => {
    list.splice(keep);
    list.forEach((text, i) => (list[i] = text.slice(0, max)));
  };
  // Each step makes the payload smaller; they run until it fits.
  const steps: (() => void)[] = [
    () => cut(digest.drawRequests, 1, 150),
    () => {
      for (const e of payload.earlier.slice(0, -1)) {
        cut(e.taught, 6, 150);
        cut(e.notReached, 6, 150);
      }
    },
    () => cut(digest.confusions, 2, 150),
    () => cut(digest.questions, 3, 150),
    () => {
      for (const c of digest.checks)
        if (c.answer) c.answer = c.answer.slice(0, 120);
      digest.checks.splice(4);
    },
    () => {
      if (payload.earlier.length > 3)
        payload.earlier.splice(1, payload.earlier.length - 3);
    },
    () => {
      for (const e of [...payload.earlier, digest]) {
        cut(e.taught, 4, 100);
        cut(e.notReached, 4, 100);
        if (e.summary) e.summary = e.summary.slice(0, 120);
      }
      cut(payload.left, 4, 100);
    },
    () => {
      for (const c of digest.checks) {
        c.prompt = c.prompt.slice(0, 150);
        delete c.answer;
      }
      cut(digest.questions, 2, 100);
      cut(digest.confusions, 1, 100);
      digest.drawRequests.splice(0);
    },
    () => {
      for (const e of payload.earlier) {
        delete e.summary;
        e.taught.splice(2);
        e.notReached.splice(2);
      }
    },
  ];
  for (const step of steps) {
    if (size(payload) <= SERIES_LIMITS.bytes) break;
    step();
  }
  return payload;
}

/** The request's `size` (lectureSize). */
export type LectureSize = { minutes: number; finish: boolean };

/**
 * How the app sizes a class that has little left to teach, so a small topic
 * gets a short class instead of being padded to 30 minutes (the class-plan
 * first test, 2026-12-09: a one-objective topic was planned at 30 minutes in
 * 3 of 3 runs, and so was a last lecture with one item left). The estimate
 * counts what is left: a first lecture's objectives (more minutes each at
 * depth 3), a later lecture's `series.left` items plus what the last lecture
 * shows to bring back (points not reached, wrong or partly right checks, the
 * learner's questions and confusions), and a re-teach's stuck and improving
 * points. Each count is generous, so the estimate is a ceiling. Two bands are
 * sent: at or under `short` the class must finish the topic within the
 * estimate (`finish: true`); from there up to `cap` the estimate is rough, so
 * it only caps padding: the class may not run past what the topic needs, but
 * may still split the topic when it truly needs more than one class
 * (`finish: false`, the learner's decision of 2026-12-09).
 */
export const LECTURE_SIZE = Object.freeze({
  /** Opening and consolidation. */
  overhead: 4,
  /** Minutes per objective at depth 1, 2 and 3 (deeper is the last). */
  perObjective: Object.freeze([10, 10, 12]),
  perLeft: 8,
  perRecall: 3,
  perStuck: 12,
  perImproving: 3,
  /** An estimate at or under this is clearly less than a lecture: the class
   * finishes the topic within it (`finish: true`). */
  short: 22,
  /** An estimate above `short` and at or under this caps padding only
   * (`finish: false`); anything bigger is a full lecture (or more), and the
   * 30-minute rule already sizes it. */
  cap: 29,
  /** The shortest class the estimate ever names. */
  floor: 8,
});

/** The request's `size`, or undefined: {minutes, finish}, where minutes is
 * the most this class needs by the count and finish is true when what is left
 * is clearly less than a lecture (the class finishes the topic within it) and
 * false when the count is under a lecture but rough (the class may not pad
 * past it, but may still split the topic). */
export function lectureSize(
  topic: { depth: number; objectives: readonly unknown[] },
  series?: Pick<SeriesPayload, "left" | "lastLecture">,
  attemptRecord?: {
    stuck: readonly unknown[];
    improving: readonly unknown[];
  },
): LectureSize | undefined {
  const S = LECTURE_SIZE;
  let need = S.overhead;
  if (attemptRecord?.stuck.length) {
    need +=
      S.perStuck * attemptRecord.stuck.length +
      S.perImproving * attemptRecord.improving.length +
      S.perLeft * (series?.left.length ?? 0);
  } else if (series) {
    const last = series.lastLecture;
    const recall =
      last.notReached.length +
      last.checks.filter((c) => c.verdict === "wrong" || c.verdict === "partly")
        .length +
      last.questions.length +
      last.confusions.length;
    // A later lecture with nothing left and nothing to bring back is not
    // sized: the request is not one the app writes.
    if (!series.left.length && !recall) return undefined;
    need += S.perLeft * series.left.length + S.perRecall * recall;
  } else {
    const depth = Math.min(Math.max(Math.round(topic.depth) || 1, 1), 3);
    if (!topic.objectives.length) return undefined;
    need += S.perObjective[depth - 1] * topic.objectives.length;
  }
  if (need > S.cap) return undefined;
  return { minutes: Math.max(need, S.floor), finish: need <= S.short };
}
