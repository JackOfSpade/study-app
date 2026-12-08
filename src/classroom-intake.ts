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
import { isRecord } from "./records";

export const INTAKE_LIMITS = {
  turns: 8,
  text: 2000,
  summary: 400,
  list: 6,
  misconceptions: 4,
  item: 300,
  focus: 600,
  followUp: 300,
  checks: 5,
  questions: 6,
  question: 500,
  title: 200,
  prompt: 400,
  words: 4000,
};

export const NO_INTAKE_CAPABILITY =
  "Restart the study bridge to let the tutor read notes.";

export interface ClassResult {
  title: string;
  checks: { prompt: string; verdict: CheckVerdict }[];
  questions: string[];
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
    gaps: [...(value.gaps as string[])],
    misconceptions: [...(value.misconceptions as string[])],
    focus: value.focus as string,
    ...(typeof value.followUp === "string" ? { followUp: value.followUp } : {}),
  };
}

/** The profile of a `topic-intake` reply. Throws, in plain words, when the
 * reply is for another request or any field is malformed. */
export function acceptProfile(reply: unknown, requestId: string): TopicProfile {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new Error("The reply was not for this note.");
  const problem = profileProblem(reply.profile);
  const profile = cleanProfile(reply.profile);
  if (problem || !profile)
    throw new Error(`The tutor's reading was not usable (${problem}).`);
  return profile;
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

/** The `topic-intake` request. The conversation is the newest eight turns,
 * oldest first, and always ends with the learner's own words. */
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
    conversation: turns.slice(-INTAKE_LIMITS.turns).map((t) => ({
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
              })),
            questions: classResult.questions
              .slice(0, INTAKE_LIMITS.questions)
              .map((q) => q.slice(0, INTAKE_LIMITS.question)),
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

  /** The profile without a follow-up the learner has already been asked. */
  function settle(note: NoteRecord, profile: TopicProfile): TopicProfile {
    if (!note.conversation.some((t) => t.role === "tutor")) return profile;
    return withoutFollowUp(profile);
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
        const profile = settle(note, acceptProfile(reply, requestId));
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
    /** Answers the tutor's follow-up (or skips it with no text). */
    async answer(topic: ClassroomTopic, words: string | undefined) {
      const key = topicKey(topic);
      const note = notes[key];
      const question = note?.profile?.followUp;
      if (!note?.profile || !question) return note;
      if (!words?.trim()) {
        const { followUp: _skipped, ...profile } = note.profile;
        put({ ...note, profile, state: "ready" });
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
        const profile = settle(current, acceptProfile(reply, requestId));
        put({ ...current, profile, profileAt: now(), state: "ready" });
      } catch (error) {
        host.log("topic-intake-after-class-failed", String(error));
      }
    },
  };
}
