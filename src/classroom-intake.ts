/**
 * The tutor-style intake: the learner's free-text note about a topic, the
 * `topic-intake` request that turns it into a profile, and the in-memory
 * controller the skill map, the dialog and the classroom share. Notes,
 * profiles and class results live only in the classroom database and are
 * never part of the learner's record or of generate, assess or tutor
 * requests (docs/CLASSROOM.md, "What it never does").
 */
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import type { bridgeRequest } from "./bridge-client";
import type { ClassroomStore } from "./classroom-store";
import { isRating, topicKey } from "./classroom-types";
import type {
  CheckVerdict,
  ClassroomTopic,
  NoteRecord,
  NoteTurn,
  TopicProfile,
} from "./classroom-types";
import { INTAKE_POLICY } from "../scripts/lib/classroom-policy.mjs";
import { isLastLecture } from "./live-series";
import type { LiveVerdict } from "./live-types";
import { isRecord } from "./records";

export const INTAKE_LIMITS = {
  turns: 40,
  text: 2000,
  summary: 400,
  list: 6,
  misconceptions: 4,
  demonstrated: 6,
  evidenceGoal: 300,
  evidenceResponse: 500,
  dialoguePrompt: 400,
  dialogueResponse: 500,
  dialogueFeedback: 400,
  practices: 3,
  observations: 6,
  item: 300,
  focus: 600,
  followUp: 300,
  checks: 5,
  questions: 6,
  dialogue: 6,
  question: 500,
  title: 200,
  prompt: 400,
  words: 4000,
  notReached: 6,
  points: 12,
};

export const NO_INTAKE_CAPABILITY =
  "Restart the study bridge to let the tutor read notes.";

export interface ClassResult {
  title: string;
  checks: {
    prompt: string;
    verdict: CheckVerdict;
    goal?: string;
    answer?: string;
  }[];
  questions: string[];
  /** Point-level classroom evidence, kept separate from self-reported `knows`. */
  points?: {
    goal: string;
    result:
      "demonstrated" | "partly-demonstrated" | "not-demonstrated" | "taught";
    response?: string;
  }[];
  /** A few recent unscored tutor-learner exchanges from a live class. */
  dialogue?: {
    prompt: string;
    response: string;
    feedback?: string;
  }[];
  /** Targeted, point-linked practice and the learner's response. The tutor's
   * feedback is context, never a correctness verdict. */
  practices?: {
    goal: string;
    prompt: string;
    response: string;
    feedback?: string;
  }[];
  /** Point-linked, unscored learner responses tagged by the live tutor. */
  observations?: {
    goal: string;
    prompt: string;
    response: string;
    feedback?: string;
  }[];
  /** Only for a live class taught in more than one lecture
   * (src/live-series.ts): this lecture's number... */
  part?: number;
  /** ...and false when more lectures of the topic follow. */
  lastPart?: boolean;
  /** The goals of the points this class planned and did not reach (at most
   * `INTAKE_LIMITS.notReached`, each at most `INTAKE_LIMITS.item`). */
  notReached?: string[];
}

const text = (v: unknown, max: number, min = 0): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max;

function list(v: unknown, max: number): string[] | undefined {
  if (!Array.isArray(v) || v.length > max) return undefined;
  const out: string[] = [];
  for (const item of v) {
    if (!text(item, INTAKE_LIMITS.item, 1)) return undefined;
    out.push(item);
  }
  return out;
}

/** The first malformed field's name, or undefined when `value` is a profile. */
function profileProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return "profile";
  if (!text(value.summary, INTAKE_LIMITS.summary, 1)) return "summary";
  if (!isRating(value.level)) return "level";
  if (!list(value.knows, INTAKE_LIMITS.list)) return "knows";
  if (
    value.demonstrated !== undefined &&
    !list(value.demonstrated, INTAKE_LIMITS.demonstrated)
  )
    return "demonstrated";
  if (!list(value.gaps, INTAKE_LIMITS.list)) return "gaps";
  if (!list(value.misconceptions, INTAKE_LIMITS.misconceptions))
    return "misconceptions";
  if (!text(value.focus, INTAKE_LIMITS.focus)) return "focus";
  // A null followUp means no question, as in scripts/lib/topic-intake.mjs.
  if (
    value.followUp != null &&
    !text(value.followUp, INTAKE_LIMITS.followUp, 1)
  )
    return "followUp";
  return undefined;
}

/** A clean copy of a profile, or undefined when it is not one. */
export function cleanProfile(value: unknown): TopicProfile | undefined {
  if (profileProblem(value) || !isRecord(value)) return undefined;
  return {
    summary: value.summary as string,
    level: value.level as TopicProfile["level"],
    knows: [...(value.knows as string[])],
    ...(Array.isArray(value.demonstrated)
      ? { demonstrated: [...(value.demonstrated as string[])] }
      : {}),
    gaps: [...(value.gaps as string[])],
    misconceptions: [...(value.misconceptions as string[])],
    focus: value.focus as string,
    ...(typeof value.followUp === "string" ? { followUp: value.followUp } : {}),
  };
}

/** The profile of a `topic-intake` reply. Throws, in plain words, when the
 * reply is for another request or any field is malformed. */
export function acceptProfile(
  reply: unknown,
  requestId: string,
  conversation: readonly NoteTurn[] = [],
): TopicProfile {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new Error("The reply was not for this note.");
  const problem = profileProblem(reply.profile);
  const profile = cleanProfile(reply.profile);
  if (problem || !profile)
    throw new Error(`The tutor's reading was not usable (${problem}).`);
  return profile.followUp && conversation.some((turn) => turn.role === "tutor")
    ? withoutFollowUp(profile)
    : profile;
}

/** The learner's own entries, oldest first, joined for the class request. */
export function learnerWords(note: NoteRecord | undefined): string | undefined {
  if (!note) return undefined;
  const words = note.conversation
    .filter((t) => t.role === "learner" && t.text.trim())
    .map((t) => t.text.trim())
    .join("\n\n");
  if (!words) return undefined;
  return words.length > INTAKE_LIMITS.words
    ? words.slice(-INTAKE_LIMITS.words)
    : words;
}

/** The class's titles, check prompts with verdicts and raised-hand questions,
 * clipped to what the relay accepts. */
export function classResultOf(
  deck: ClassroomDeck,
  checks: Record<string, CheckVerdict>,
  questions: string[],
): ClassResult {
  const out: ClassResult["checks"] = [];
  for (const slide of deck.slides) {
    if (!slide.check || out.length >= INTAKE_LIMITS.checks) continue;
    out.push({
      prompt: slide.check.prompt.slice(0, INTAKE_LIMITS.prompt),
      verdict: checks[slide.id] ?? "skipped",
    });
  }
  return {
    title: deck.title.slice(0, INTAKE_LIMITS.title),
    checks: out,
    questions: questions
      .map((q) => q.trim().slice(0, INTAKE_LIMITS.question))
      .filter(Boolean)
      .slice(0, INTAKE_LIMITS.questions),
  };
}

function withoutFollowUp(profile: TopicProfile): TopicProfile {
  const { followUp: _asked, ...rest } = profile;
  return rest;
}

/** The `topic-intake` request. The conversation is the learner's first note
 * and the newest turns, at most INTAKE_LIMITS.turns, oldest first, and always
 * ends with the learner's own words. */
export function intakePayload(
  topic: ClassroomTopic,
  conversation: readonly NoteTurn[],
  requestId: string,
  extra: { classResult?: ClassResult; previous?: TopicProfile } = {},
) {
  const turns = conversation.filter((t) => t.text.trim());
  while (turns.length && turns[turns.length - 1].role !== "learner")
    turns.pop();
  if (!turns.length) throw new Error("There is no note to read yet.");
  const sent =
    turns.length > INTAKE_LIMITS.turns
      ? [turns[0], ...turns.slice(-(INTAKE_LIMITS.turns - 1))]
      : turns;
  const { classResult, previous } = extra;
  return {
    requestId,
    topic: {
      track: topic.track,
      id: topic.id,
      name: topic.name,
      depth: topic.depth,
      objectives: topic.objectives.map((o) => ({
        id: o.id,
        description: o.description,
      })),
    },
    conversation: sent.map((t) => ({
      role: t.role,
      text: t.text.slice(0, INTAKE_LIMITS.text),
    })),
    ...(classResult
      ? {
          classResult: {
            title: classResult.title.slice(0, INTAKE_LIMITS.title),
            checks: classResult.checks
              .slice(0, INTAKE_LIMITS.checks)
              .map((c) => ({
                prompt: c.prompt.slice(0, INTAKE_LIMITS.prompt),
                verdict: c.verdict,
                ...(c.goal
                  ? { goal: c.goal.slice(0, INTAKE_LIMITS.evidenceGoal) }
                  : {}),
                ...(c.answer
                  ? {
                      answer: c.answer.slice(0, INTAKE_LIMITS.evidenceResponse),
                    }
                  : {}),
              })),
            ...(classResult.points?.length
              ? {
                  points: classResult.points
                    .slice(0, INTAKE_LIMITS.points)
                    .map((point) => ({
                      goal: point.goal.slice(0, INTAKE_LIMITS.evidenceGoal),
                      result: point.result,
                      ...(point.response
                        ? {
                            response: point.response.slice(
                              0,
                              INTAKE_LIMITS.evidenceResponse,
                            ),
                          }
                        : {}),
                    })),
                }
              : {}),
            ...(classResult.dialogue?.length
              ? {
                  dialogue: classResult.dialogue
                    .slice(-INTAKE_LIMITS.dialogue)
                    .map((exchange) => ({
                      prompt: exchange.prompt.slice(
                        0,
                        INTAKE_LIMITS.dialoguePrompt,
                      ),
                      response: exchange.response.slice(
                        0,
                        INTAKE_LIMITS.dialogueResponse,
                      ),
                      ...(exchange.feedback
                        ? {
                            feedback: exchange.feedback.slice(
                              0,
                              INTAKE_LIMITS.dialogueFeedback,
                            ),
                          }
                        : {}),
                    })),
                }
              : {}),
            ...(classResult.practices?.length
              ? {
                  practices: classResult.practices
                    .slice(-INTAKE_LIMITS.practices)
                    .map((practice) => ({
                      goal: practice.goal.slice(0, INTAKE_LIMITS.evidenceGoal),
                      prompt: practice.prompt.slice(
                        0,
                        INTAKE_LIMITS.dialoguePrompt,
                      ),
                      response: practice.response.slice(
                        0,
                        INTAKE_LIMITS.dialogueResponse,
                      ),
                      ...(practice.feedback
                        ? {
                            feedback: practice.feedback.slice(
                              0,
                              INTAKE_LIMITS.dialogueFeedback,
                            ),
                          }
                        : {}),
                    })),
                }
              : {}),
            ...(classResult.observations?.length
              ? {
                  observations: classResult.observations
                    .slice(-INTAKE_LIMITS.observations)
                    .map((observation) => ({
                      goal: observation.goal.slice(
                        0,
                        INTAKE_LIMITS.evidenceGoal,
                      ),
                      prompt: observation.prompt.slice(
                        0,
                        INTAKE_LIMITS.dialoguePrompt,
                      ),
                      response: observation.response.slice(
                        0,
                        INTAKE_LIMITS.dialogueResponse,
                      ),
                      ...(observation.feedback
                        ? {
                            feedback: observation.feedback.slice(
                              0,
                              INTAKE_LIMITS.dialogueFeedback,
                            ),
                          }
                        : {}),
                    })),
                }
              : {}),
            questions: classResult.questions
              .slice(0, INTAKE_LIMITS.questions)
              .map((q) => q.slice(0, INTAKE_LIMITS.question)),
            // A lecture of a class taught in several: which one, and whether
            // more follow, so a gap the later lectures will teach is read as
            // not taught yet rather than not understood.
            ...(classResult.part !== undefined &&
            Number.isInteger(classResult.part) &&
            classResult.part >= 1
              ? {
                  part: classResult.part,
                  lastPart: classResult.lastPart !== false,
                }
              : {}),
            ...(classResult.notReached?.length
              ? {
                  notReached: classResult.notReached
                    .slice(0, INTAKE_LIMITS.notReached)
                    .map((g) => g.slice(0, INTAKE_LIMITS.item)),
                }
              : {}),
          },
        }
      : {}),
    // The previous reading's follow-up is already answered (or skipped) by
    // the time it is read again, so it is not sent back as part of it.
    ...(previous ? { previous: withoutFollowUp(previous) } : {}),
    intakePolicy: INTAKE_POLICY,
  };
}

export interface IntakeHost {
  request: typeof bridgeRequest;
  capabilities(): string[];
  store: Pick<ClassroomStore, "notes" | "putNote">;
  log(type: string, data?: unknown): void;
  /** Called whenever a note or a running state changes. */
  onChange(): void;
}

export type IntakeController = ReturnType<typeof createIntake>;

export function createIntake(host: IntakeHost) {
  let notes: Record<string, NoteRecord> = {};
  const running = new Set<string>();
  const tokens = new Map<string, number>();
  const inflight = new Map<string, Promise<NoteRecord | undefined>>();
  const now = () => new Date().toISOString();
  const canRead = () => host.capabilities().includes("topic-intake");

  function put(record: NoteRecord) {
    notes = { ...notes, [record.key]: record };
    void host.store.putNote(record).catch((error: unknown) => {
      host.log("note-save-failed", String(error));
    });
    host.onChange();
  }

  async function load() {
    try {
      notes = await host.store.notes();
    } catch (error) {
      host.log("notes-read-failed", String(error));
      notes = {};
    }
    host.onChange();
  }

  function bump(key: string) {
    const token = (tokens.get(key) ?? 0) + 1;
    tokens.set(key, token);
    return token;
  }

  /** Reads the note's conversation. Never throws; the note says how it went. */
  function read(key: string): Promise<NoteRecord | undefined> {
    const note = notes[key];
    if (!note) return Promise.resolve(undefined);
    if (!canRead()) {
      put({ ...note, state: "ready" });
      return Promise.resolve(notes[key]);
    }
    const token = bump(key);
    running.add(key);
    const pendingNote: NoteRecord = { ...note, state: "pending" };
    delete pendingNote.error;
    put(pendingNote);
    const run = (async () => {
      const requestId = crypto.randomUUID();
      try {
        const reply = await host.request(
          "topic-intake",
          intakePayload(note.topic, note.conversation, requestId, {
            ...(note.profile ? { previous: note.profile } : {}),
          }),
        );
        if (tokens.get(key) !== token) return notes[key];
        const profile = acceptProfile(reply, requestId, note.conversation);
        const done: NoteRecord = {
          ...note,
          profile,
          profileAt: now(),
          state: "ready",
        };
        delete done.error;
        running.delete(key);
        put(done);
      } catch (error) {
        if (tokens.get(key) !== token) return notes[key];
        running.delete(key);
        host.log("topic-intake-failed", String(error));
        put({
          ...note,
          state: "failed",
          error:
            error instanceof Error && error.message
              ? error.message.slice(0, 300)
              : "Something went wrong.",
        });
      }
      return notes[key];
    })();
    inflight.set(key, run);
    void run.finally(() => {
      if (inflight.get(key) === run) inflight.delete(key);
    });
    return run;
  }

  function append(
    topic: ClassroomTopic,
    turns: { role: NoteTurn["role"]; text: string }[],
  ): NoteRecord | undefined {
    const key = topicKey(topic);
    const clean = turns
      .map((t) => ({ role: t.role, text: t.text.trim() }))
      .filter((t) => t.text)
      .map((t) => ({
        role: t.role,
        text: t.text.slice(0, INTAKE_LIMITS.text),
        at: now(),
      }));
    if (!clean.length) return undefined;
    const existing = notes[key];
    const record: NoteRecord = {
      key,
      topic,
      conversation: [...(existing?.conversation ?? []), ...clean].slice(-200),
      ...(existing?.profile ? { profile: existing.profile } : {}),
      ...(existing?.profileAt ? { profileAt: existing.profileAt } : {}),
      state: "ready",
    };
    notes = { ...notes, [key]: record };
    return record;
  }

  return {
    load,
    notes: () => notes,
    note: (key: string) => notes[key],
    canRead,
    isRunning: (key: string) => running.has(key),
    /** Saves a new learner entry, then has the tutor read it. */
    async submit(topic: ClassroomTopic, words: string) {
      const record = append(topic, [{ role: "learner", text: words }]);
      if (!record) return undefined;
      put(record);
      return read(record.key);
    },
    /** Answers the tutor's follow-up, which re-reads the note and may bring
     * another question; with no text it records the skip and goes on. */
    async answer(topic: ClassroomTopic, words: string | undefined) {
      const key = topicKey(topic);
      const note = notes[key];
      const question = note?.profile?.followUp;
      if (!note?.profile || !question) return note;
      if (!words?.trim()) {
        // Record the skipped question so the tutor never asks it again.
        const skipped = append(topic, [
          { role: "tutor", text: question },
          { role: "learner", text: "I'd rather skip this question." },
        ]);
        put({
          ...(skipped ?? note),
          profile: withoutFollowUp(note.profile),
          state: "ready",
        });
        return notes[key];
      }
      const record = append(topic, [
        { role: "tutor", text: question },
        { role: "learner", text: words },
      ]);
      if (!record) return note;
      put(record);
      return read(key);
    },
    /** Reads the note again (after a failure, or one saved without a reading). */
    retry(key: string) {
      return read(key);
    },
    /** A ready profile, waiting for a reading under way or running one. */
    async ensure(key: string) {
      const note = notes[key];
      if (!note) return undefined;
      if (note.state === "ready" && note.profile) return note;
      const pending = inflight.get(key);
      if (pending) return pending;
      return read(key);
    },
    /** Updates the profile from how a finished class went; failure is ignored. */
    async afterClass(topic: ClassroomTopic, classResult: ClassResult) {
      const key = topicKey(topic);
      const note = notes[key];
      if (!note || !note.profile || !canRead()) return;
      const token = tokens.get(key) ?? 0;
      const requestId = crypto.randomUUID();
      try {
        const reply = await host.request(
          "topic-intake",
          intakePayload(note.topic, note.conversation, requestId, {
            classResult,
            previous: note.profile,
          }),
        );
        const current = notes[key];
        if (!current || (tokens.get(key) ?? 0) !== token) return;
        // No question is asked after a class.
        const profile = withoutFollowUp(acceptProfile(reply, requestId));
        put({ ...current, profile, profileAt: now(), state: "ready" });
      } catch (error) {
        host.log("topic-intake-after-class-failed", String(error));
      }
    },
  };
}

/** The same result for a live class (docs/LIVE_TUTOR_PLAN.md): the plan's
 * title, each check in plan order with how it went (a check never asked is
 * "skipped"; the live class's "wrong" is the profile's "not-yet"), and what
 * the learner asked. A class taught in lectures (src/live-series.ts) also
 * says which lecture this was and whether more follow (only when there is
 * more than one: lecture n >= 2, or a plan whose `lastPart` is false), and,
 * when `lecture.covered` is given, the goals of the plan's points it did not
 * reach, so the profile update after each lecture reads that lecture. */
export function liveClassResultOf(
  plan: {
    title: string;
    checks: readonly { id: string; prompt: string }[];
    part?: number;
    lastPart?: boolean;
    points?: readonly { id: string; goal: string; check?: string }[];
  },
  checks: Readonly<
    Record<string, { verdict: LiveVerdict; answer?: string } | undefined>
  >,
  questions: readonly string[],
  lecture: {
    /** The lecture's number (its key's, from `lectureOfKey`); the plan's
     * `part`, or 1, when left out. */
    n?: number;
    /** Ids of the points the class taught (the record's `covered`). */
    covered?: readonly string[];
    /** The saved class transcript, used to retain the learner's own words
     * when they demonstrate a point before its planned check. */
    log?: readonly {
      role: "tutor" | "learner" | "note";
      text: string;
      tags?: readonly {
        name: string;
        attrs: Record<string, string>;
        at: number;
      }[];
      cut?: number;
      opener?: boolean;
    }[];
  } = {},
): ClassResult {
  const n = lecture.n ?? plan.part ?? 1;
  const last = isLastLecture(plan);
  const covered = lecture.covered ? new Set(lecture.covered) : undefined;
  const demonstrated = new Map<string, string>();
  let latestLearnerResponse = "";
  for (const entry of lecture.log ?? []) {
    if (entry.role === "learner") latestLearnerResponse = entry.text;
    if (entry.role !== "tutor") continue;
    for (const tag of entry.tags ?? []) {
      if (
        tag.name === "covered" &&
        tag.attrs.reason === "demonstrated" &&
        tag.attrs.id
      )
        demonstrated.set(
          tag.attrs.id,
          latestLearnerResponse.replace(/\s+/g, " ").trim(),
        );
    }
  }
  const checksById = new Map<
    string,
    { prompt: string; verdict: CheckVerdict; answer?: string }
  >(
    plan.checks.map((check) => {
      const saved = checks[check.id];
      return [
        check.id,
        {
          prompt: check.prompt.slice(0, INTAKE_LIMITS.prompt),
          verdict: !saved
            ? "skipped"
            : saved.verdict === "wrong"
              ? "not-yet"
              : saved.verdict,
          ...(saved?.answer
            ? {
                answer: saved.answer.slice(0, INTAKE_LIMITS.evidenceResponse),
              }
            : {}),
        },
      ];
    }),
  );
  const dialogue: NonNullable<ClassResult["dialogue"]> = [];
  const practices: NonNullable<ClassResult["practices"]> = [];
  const observations: NonNullable<ClassResult["observations"]> = [];
  let pendingPractice: { id: string; prompt: string } | undefined;
  let pendingPracticeFeedback = -1;
  let observationPrompt = "";
  let observationResponse = "";
  let observationWasCheck = false;
  let latestTutorText = "";
  let latestTutorComplete = false;
  let pendingFeedback = -1;
  let openCheck: string | undefined;
  for (const entry of lecture.log ?? []) {
    if (entry.role === "tutor") {
      if (entry.opener) continue;
      // A practice marker must be followed by the learner's response. If the
      // tutor speaks again first, do not attach a later answer to that prompt.
      if (pendingPractice) pendingPractice = undefined;
      const heard = entry.text
        .slice(
          0,
          Math.min(
            entry.text.length,
            Math.max(0, entry.cut ?? entry.text.length),
          ),
        )
        .replace(/\s+/g, " ")
        .trim();
      const complete =
        entry.cut === undefined || entry.cut >= entry.text.length;
      if (heard && complete && pendingFeedback >= 0) {
        dialogue[pendingFeedback].feedback = heard.slice(
          0,
          INTAKE_LIMITS.dialogueFeedback,
        );
        pendingFeedback = -1;
      }
      if (heard && complete && pendingPracticeFeedback >= 0) {
        practices[pendingPracticeFeedback].feedback = heard.slice(
          0,
          INTAKE_LIMITS.dialogueFeedback,
        );
        pendingPracticeFeedback = -1;
      }
      latestTutorText = heard;
      latestTutorComplete = complete;
      for (const tag of entry.tags ?? []) {
        if (tag.name === "check" && tag.attrs.id) openCheck = tag.attrs.id;
        if (tag.name === "practice" && tag.attrs.id) {
          const point = plan.points?.find((one) => one.id === tag.attrs.id);
          const end = Math.min(
            entry.text.length,
            Math.max(0, entry.cut ?? entry.text.length),
            Math.max(0, tag.at),
          );
          const prompt = entry.text.slice(0, end).replace(/\s+/g, " ").trim();
          pendingPractice =
            point && prompt ? { id: point.id, prompt } : undefined;
        }
        if (
          tag.name === "exchange" &&
          tag.attrs.id &&
          observationResponse &&
          observationPrompt &&
          !observationWasCheck
        ) {
          const point = plan.points?.find((one) => one.id === tag.attrs.id);
          if (point)
            observations.push({
              goal: point.goal.slice(0, INTAKE_LIMITS.evidenceGoal),
              prompt: observationPrompt.slice(-INTAKE_LIMITS.dialoguePrompt),
              response: observationResponse.slice(
                0,
                INTAKE_LIMITS.dialogueResponse,
              ),
              ...(heard
                ? { feedback: heard.slice(0, INTAKE_LIMITS.dialogueFeedback) }
                : {}),
            });
          observationResponse = "";
        }
        if (
          tag.name === "verdict" &&
          tag.attrs.check &&
          tag.attrs.check === openCheck
        )
          openCheck = undefined;
      }
      continue;
    }
    if (entry.role !== "learner") continue;
    const response = entry.text.replace(/\s+/g, " ").trim();
    observationPrompt = latestTutorText;
    observationResponse = response;
    observationWasCheck = !!openCheck;
    if (pendingPractice && response) {
      const point = plan.points?.find((one) => one.id === pendingPractice?.id);
      if (point) {
        practices.push({
          goal: point.goal.slice(0, INTAKE_LIMITS.evidenceGoal),
          prompt: pendingPractice.prompt.slice(-INTAKE_LIMITS.dialoguePrompt),
          response: response.slice(0, INTAKE_LIMITS.dialogueResponse),
        });
        pendingPracticeFeedback = practices.length - 1;
      }
      pendingPractice = undefined;
    }
    if (latestTutorText && latestTutorComplete && response && !openCheck) {
      dialogue.push({
        prompt: latestTutorText.slice(-INTAKE_LIMITS.dialoguePrompt),
        response: response.slice(0, INTAKE_LIMITS.dialogueResponse),
      });
      pendingFeedback = dialogue.length - 1;
    } else {
      pendingFeedback = -1;
    }
    latestTutorText = "";
    latestTutorComplete = false;
  }
  const notReached = covered
    ? (plan.points ?? [])
        .filter((p) => !covered.has(p.id) && p.goal.trim())
        .slice(0, INTAKE_LIMITS.notReached)
        .map((p) => p.goal.trim().slice(0, INTAKE_LIMITS.item))
    : [];
  return {
    title: plan.title.slice(0, INTAKE_LIMITS.title),
    checks: plan.checks.slice(0, INTAKE_LIMITS.checks).map((check) => {
      const result = checksById.get(check.id)!;
      const point = plan.points?.find((one) => one.check === check.id);
      return {
        prompt: result.prompt,
        verdict: result.verdict,
        ...(point ? { goal: point.goal.slice(0, INTAKE_LIMITS.item) } : {}),
        ...(result.answer ? { answer: result.answer } : {}),
      };
    }),
    ...(covered
      ? {
          points: (plan.points ?? [])
            .filter((point) => covered.has(point.id))
            .slice(0, INTAKE_LIMITS.points)
            .map((point) => {
              const priorResponse = demonstrated.get(point.id);
              const check = point.check
                ? checksById.get(point.check)
                : undefined;
              const result = priorResponse
                ? "demonstrated"
                : check?.verdict === "right"
                  ? "demonstrated"
                  : check?.verdict === "partly"
                    ? "partly-demonstrated"
                    : check?.verdict === "not-yet"
                      ? "not-demonstrated"
                      : "taught";
              const response = priorResponse || check?.answer || undefined;
              return {
                goal: point.goal.slice(0, INTAKE_LIMITS.item),
                result,
                ...(response
                  ? {
                      response: response.slice(
                        0,
                        INTAKE_LIMITS.evidenceResponse,
                      ),
                    }
                  : {}),
              };
            }),
        }
      : {}),
    ...(dialogue.length
      ? { dialogue: dialogue.slice(-INTAKE_LIMITS.dialogue) }
      : {}),
    ...(practices.length
      ? { practices: practices.slice(-INTAKE_LIMITS.practices) }
      : {}),
    ...(observations.length
      ? { observations: observations.slice(-INTAKE_LIMITS.observations) }
      : {}),
    questions: questions
      .map((q) => q.trim().slice(0, INTAKE_LIMITS.question))
      .filter(Boolean)
      .slice(0, INTAKE_LIMITS.questions),
    ...(n >= 2 || !last ? { part: n, lastPart: last } : {}),
    ...(notReached.length ? { notReached } : {}),
  };
}
