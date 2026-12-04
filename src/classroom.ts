/**
 * The classroom: asks the relay for a deck, validates and stores it, and runs
 * the narrated lesson through the player and its view. Decks, check answers,
 * verdicts, the learner's notes and the conversation live only in the
 * classroom database; nothing here reads or writes the learner's record
 * (docs/CLASSROOM.md, "What it never does").
 *
 * The stylesheet, src/classroom.css, is imported from main.ts with the other
 * stylesheets, not here, so this module loads in node tests.
 */
import {
  CLASSROOM_POLICY,
  CLASSROOM_TURN_POLICY,
} from "../scripts/lib/classroom-policy.mjs";
import {
  CLASSROOM_METHODS,
  normalizeDeck,
  normalizeTeacherReply,
} from "../scripts/lib/classroom-schema.mjs";
import type { AttemptRecord } from "./attempt-record";
import type {
  ClassroomDeck,
  TeacherReply,
} from "../scripts/lib/classroom-schema.mjs";
import type { bridgeRequest } from "./bridge-client";
import { createPlayer } from "./classroom-player";
import type { Player, TurnRequest } from "./classroom-player";
import type { ClassroomStore } from "./classroom-store";
import { classResultOf, learnerWords } from "./classroom-intake";
import type { IntakeController } from "./classroom-intake";
import { topicKey } from "./classroom-types";
import type {
  CheckVerdict,
  ClassroomTopic,
  DeckRecord,
  NoteRecord,
  Rating,
  TopicProfile,
} from "./classroom-types";
import { createRecorder, createVoiceClient } from "./classroom-voice";
import type { VoiceClient } from "./classroom-voice";
import { mountClassroomView } from "./classroom-view";
import type { ClassroomView } from "./classroom-view";
import { isRecord } from "./records";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import type { ClassDetour } from "../scripts/lib/classroom-schema.mjs";

export interface ClassroomHost {
  container: HTMLElement;
  request: typeof bridgeRequest;
  capabilities(): string[];
  curriculum(track: string): string;
  store: ClassroomStore;
  /** The learner's notes and what the tutor made of them. */
  intake: IntakeController;
  voice?: VoiceClient;
  recorder?: () => ReturnType<typeof createRecorder>;
  reducedMotion(): boolean;
  log(type: string, data?: unknown): void;
  onClose(): void;
  onFinished?(topic: ClassroomTopic): void;
  takeQuestion?(topic: ClassroomTopic): string | undefined;
  /** What the learner has tried on the topic; a failure later than the stored
   * class makes the next open write a new class instead of reusing it. */
  attemptRecord?: (topic: ClassroomTopic) => AttemptRecord | undefined;
  /** How this learner learns, from the route planner (docs/LEARNING_PATH.md §9). */
  learnerStyle?: () => LearnerStyle | undefined;
  /** True when a class on a topic with no note starts without asking for one. */
  skipIntake?: () => boolean;
  /** Every topic on the learner's path, so a class can name its detours. */
  pathTopics?: () => { key: string; name: string }[];
  /** A class recorded detours into earlier topics. */
  onDetours?: (from: string, detours: ClassDetour[]) => void;
}

export const NO_CAPABILITY = "Connect Claude to take a class.";
export const PREPARING = "Preparing your class…";
export const READING_NOTE = "Reading your note…";
export const VOICE_OFF = "Voice off: captions only";
const SAVE_DELAY_MS = 400;

/** The validator the host gives the store. */
export const validateDeck = (value: unknown): ClassroomDeck | undefined => {
  try {
    // A class saved before methods existed has none: it still loads, with [].
    if (
      isRecord(value) &&
      (!Object.hasOwn(value, "methods") ||
        (Array.isArray(value.methods) && value.methods.length === 0))
    )
      return {
        ...normalizeDeck({ ...value, methods: [CLASSROOM_METHODS[0]] }).deck,
        methods: [],
      };
    return normalizeDeck(value).deck;
  } catch {
    return undefined;
  }
};

/** True when the learner failed on the topic after the stored class was
 * finished (or, if unfinished, created): the class did not work, so a new one
 * is written instead of replaying it. */
export function failedSinceClass(
  attempts: AttemptRecord | undefined,
  stored: Pick<DeckRecord, "createdAt" | "finishedAt">,
): boolean {
  const failedAt = attempts?.lastFailureAt;
  const taughtAt = stored.finishedAt ?? stored.createdAt;
  if (failedAt === undefined) return false;
  return Date.parse(failedAt) > Date.parse(taughtAt);
}

/** The `classroom` request, as docs/CLASSROOM.md gives it. The learner's own
 * words and the tutor's profile are optional; the legacy rating is sent only
 * when there is no profile. */
export function classroomPayload(
  topic: ClassroomTopic,
  rating: Rating | undefined,
  requestId: string,
  curriculum: string,
  previousTitle?: string,
  learner: {
    words?: string;
    profile?: TopicProfile;
    style?: LearnerStyle;
  } = {},
  followUp: {
    attemptRecord?: AttemptRecord;
    methodsTried?: string[];
    pathTopics?: { key: string; name: string }[];
  } = {},
) {
  const { attemptRecord, methodsTried, pathTopics } = followUp;
  return {
    requestId,
    ...(pathTopics?.length ? { pathTopics } : {}),
    ...(attemptRecord
      ? {
          attemptRecord: {
            ...attemptRecord,
            solid: attemptRecord.solid.slice(0, 8),
            improving: attemptRecord.improving.slice(0, 8),
            stuck: attemptRecord.stuck.slice(0, 8),
          },
        }
      : {}),
    ...(methodsTried?.length ? { methodsTried } : {}),
    ...(topic.track === "TS" && /^T0[1-5]$/.test(topic.id)
      ? { contrastWith: "python" }
      : {}),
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
    ...(rating !== undefined && !learner.profile ? { rating } : {}),
    ...(learner.words ? { learnerWords: learner.words } : {}),
    ...(learner.profile ? { learnerProfile: learner.profile } : {}),
    ...(learner.style ? { learnerStyle: learner.style } : {}),
    ...(previousTitle !== undefined ? { previousTitle } : {}),
    classroomPolicy: CLASSROOM_POLICY,
    curriculum,
  };
}

/** The `classroom-turn` request: the player's turn plus its id and policy. */
export function classroomTurnPayload(
  request: TurnRequest,
  requestId: string,
  learnerProfile?: TopicProfile,
  learnerStyle?: LearnerStyle,
) {
  return {
    requestId,
    ...request,
    ...(learnerProfile ? { learnerProfile } : {}),
    ...(learnerStyle ? { learnerStyle } : {}),
    classroomPolicy: CLASSROOM_TURN_POLICY,
  };
}

/** The deck of a `classroom` reply. Throws, in plain words, when the reply is
 * for another request or the deck breaks a rule. */
export function acceptDeck(reply: unknown, requestId: string): ClassroomDeck {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new Error("The reply was not for this class.");
  try {
    return normalizeDeck(reply.deck).deck;
  } catch (error) {
    throw new Error(
      `The class that came back was not usable: ${
        error instanceof Error ? error.message : "unknown problem"
      }`.slice(0, 300),
    );
  }
}

/** The detours of a class that name a path topic other than its own; the
 * relay checks the same, and the app does not trust it. */
export function classDetours(
  deck: ClassroomDeck,
  own: string,
  pathTopics: { key: string }[] | undefined,
): ClassDetour[] {
  const keys = new Set((pathTopics ?? []).map((t) => t.key));
  return (deck.detours ?? []).filter(
    (d) => d.topic !== own && keys.has(d.topic),
  );
}

/** A `classroom-turn` reply, checked for the kind of turn asked. */
export function acceptTeacherReply(
  reply: unknown,
  kind: "question" | "check",
): TeacherReply {
  if (!isRecord(reply)) throw new Error("The teacher's reply was not usable.");
  return normalizeTeacherReply(
    {
      text: reply.text,
      resume: reply.resume,
      ...(reply.verdict !== undefined ? { verdict: reply.verdict } : {}),
    },
    kind,
  );
}

/** How the checks of a finished class went. */
export function checkTally(
  deck: ClassroomDeck,
  checks: Record<string, CheckVerdict>,
) {
  const out = { total: 0, right: 0, partly: 0, "not-yet": 0, skipped: 0 };
  for (const slide of deck.slides) {
    if (!slide.check) continue;
    out.total++;
    const verdict = checks[slide.id];
    if (verdict) out[verdict]++;
  }
  return out;
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(label: string, className: string, run: () => void) {
  const b = make("button", className, label);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
}

export function createClassroom(host: ClassroomHost) {
  let topic: ClassroomTopic | undefined;
  let rating: Rating | undefined;
  let seq = 0;
  let view: ClassroomView | undefined;
  let player: Player | undefined;
  let record: DeckRecord | undefined;
  /** The learner's raised-hand questions in the class that is running. */
  let questions: string[] = [];
  let pending:
    { slide: number; checks: Record<string, CheckVerdict> } | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let ownedVoice: VoiceClient | undefined;
  let available: boolean | undefined;

  const shell = make("div", "classroom-shell");
  const tools = make("div", "classroom-tools");
  const body = make("div", "classroom-body");
  shell.append(tools, body);

  const save = (value: DeckRecord) =>
    host.store
      .putDeck(value)
      .catch((error: unknown) =>
        host.log("classroom-save-failed", String(error)),
      );

  function flushSave() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!pending || !record) {
      pending = undefined;
      return;
    }
    record = { ...record, slide: pending.slide, checks: pending.checks };
    pending = undefined;
    void save(record);
  }

  function saveProgress(slide: number, checks: Record<string, CheckVerdict>) {
    pending = { slide, checks };
    if (saveTimer === undefined)
      saveTimer = setTimeout(flushSave, SAVE_DELAY_MS);
  }

  /** Ends the running class: saves its place, stops audio and recording. */
  function stopClass() {
    flushSave();
    player?.destroy();
    player = undefined;
    view?.destroy();
    view = undefined;
  }

  function message(
    text: string,
    actions: { label: string; run: () => void }[],
    lead?: string,
  ) {
    stopClass();
    tools.hidden = true;
    const box = make("div", "classroom-message");
    if (lead) box.appendChild(make("p", "classroom-summary", lead));
    const p = make("p", "classroom-message-text", text);
    p.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    for (const a of actions)
      row.appendChild(button(a.label, "classroom-action", a.run));
    box.append(p, row);
    body.replaceChildren(box);
  }

  function close() {
    if (!topic) return;
    seq++;
    stopClass();
    ownedVoice?.dispose();
    ownedVoice = undefined;
    host.container.textContent = "";
    topic = undefined;
    record = undefined;
    host.onClose();
  }

  function showFinished(
    t: ClassroomTopic,
    deck: ClassroomDeck,
    checks: Record<string, CheckVerdict>,
  ) {
    stopClass();
    tools.hidden = true;
    const tally = checkTally(deck, checks);
    const box = make("div", "classroom-message classroom-finished");
    box.appendChild(make("h2", "classroom-title", "Class finished"));
    box.appendChild(
      make(
        "p",
        "classroom-tally",
        tally.total === 0
          ? "This class had no check questions."
          : `Checks: ${tally.right} right, ${tally.partly} partly right, ${tally["not-yet"]} not yet, ${tally.skipped} skipped, of ${tally.total}.`,
      ),
    );
    const reason = make("p", "classroom-error");
    reason.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    const take = host.takeQuestion;
    if (take)
      row.appendChild(
        button("Take the question now", "classroom-action", () => {
          const why = take(t);
          if (why) reason.textContent = why;
          else close();
        }),
      );
    row.appendChild(button("Close", "classroom-action", close));
    box.append(reason, row);
    body.replaceChildren(box);
  }

  function finishClass(
    t: ClassroomTopic,
    deck: ClassroomDeck,
    checks: Record<string, CheckVerdict>,
  ) {
    pending = { slide: deck.slides.length - 1, checks };
    flushSave();
    if (record) {
      record = { ...record, finishedAt: new Date().toISOString() };
      void save(record);
    }
    // Nothing blocks on this: a failed reading is logged and ignored.
    void host.intake
      .afterClass(t, classResultOf(deck, checks, [...questions]))
      .catch((error: unknown) =>
        host.log("topic-intake-after-class-failed", String(error)),
      );
    host.onFinished?.(t);
    showFinished(t, deck, checks);
  }

  /** What the class request carries about the learner: their own words, and
   * the profile when the tutor read them. */
  function learnerFor(t: ClassroomTopic) {
    const note = host.intake.note(topicKey(t));
    const words = learnerWords(note);
    const profile =
      note?.state === "ready" && note.profile ? note.profile : undefined;
    const style = host.learnerStyle?.();
    return {
      ...(words ? { words } : {}),
      ...(profile ? { profile } : {}),
      ...(style ? { style } : {}),
    };
  }

  async function launch(
    rec: DeckRecord,
    startSlide: number,
    checks: Record<string, CheckVerdict>,
    resumed: boolean,
    mine: number,
  ) {
    const deck = rec.deck;
    const t = topic;
    if (!deck || !t) return;
    const voice = host.voice ?? (ownedVoice ??= createVoiceClient());
    if (available === undefined) {
      try {
        available = (await voice.status()).available;
      } catch {
        available = false;
      }
    }
    if (mine !== seq) return;
    stopClass();
    record = rec;
    questions = [];
    const voiceOn = available === true;
    const makeRecorder = voiceOn
      ? (host.recorder ?? (() => createRecorder()))
      : undefined;

    tools.hidden = false;
    tools.replaceChildren();
    if (resumed)
      tools.appendChild(
        button("Start over", "classroom-action", () => {
          const fresh: DeckRecord = { ...rec, slide: 0, checks: {} };
          delete fresh.finishedAt;
          const m = ++seq;
          void save(fresh);
          void launch(fresh, 0, {}, false, m);
        }),
      );
    tools.appendChild(
      button("New class", "classroom-action", () => {
        const m = ++seq;
        void generate(t, rating, deck.title, m);
      }),
    );

    const viewHost = make("div", "classroom-view");
    body.replaceChildren(viewHost);
    let finished = false;
    const mounted = mountClassroomView({
      container: viewHost,
      deck,
      reducedMotion: host.reducedMotion,
      ...(makeRecorder
        ? {
            recorder: makeRecorder,
            transcribe: (blob: Blob) => voice.transcribe(blob),
          }
        : {}),
      onClose: close,
      ...(voiceOn ? {} : { voiceNote: VOICE_OFF }),
    });
    view = mounted;
    const made = createPlayer({
      deck,
      speaker: mounted.speaker,
      voice: voiceOn ? { speak: (text) => voice.speak(text) } : undefined,
      teacher: async (request) => {
        if (request.kind === "question" && request.learner.trim())
          questions.push(request.learner.trim());
        const note = host.intake.note(topicKey(t));
        const reply = await host.request(
          "classroom-turn",
          classroomTurnPayload(
            request,
            crypto.randomUUID(),
            note?.state === "ready" ? note.profile : undefined,
            host.learnerStyle?.(),
          ),
        );
        return acceptTeacherReply(reply, request.kind);
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
      clearTimer: (id) =>
        globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
      onChange: (state) => {
        mounted.render(state);
        if (state.phase === "finished" && !finished) {
          finished = true;
          finishClass(t, deck, state.checks);
        }
      },
      log: host.log,
      startSlide,
      checks,
      onProgress: saveProgress,
    });
    player = made;
    mounted.attach(made);
    void made.start();
  }

  async function generate(
    t: ClassroomTopic,
    rate: Rating | undefined,
    previousTitle: string | undefined,
    mine: number,
    lead?: string,
  ) {
    message(PREPARING, [], lead);
    const requestId = crypto.randomUUID();
    const learner = learnerFor(t);
    const base: DeckRecord = {
      key: topicKey(t),
      topic: t,
      ...(rate !== undefined ? { rating: rate } : {}),
      requestId,
      state: "pending",
      createdAt: new Date().toISOString(),
      slide: 0,
      checks: {},
    };
    // The ready class this request replaces: kept if the request fails.
    let replaced: DeckRecord | undefined;
    try {
      const stored = await host.store.deck(base.key);
      if (stored?.state === "ready" && stored.deck) replaced = stored;
    } catch (error) {
      host.log("classroom-read-failed", String(error));
    }
    if (mine !== seq) return;
    await save(base);
    if (mine !== seq) return;
    let methodsTried: string[] = [];
    try {
      methodsTried = (await host.store.methodsTried?.(topicKey(t))) ?? [];
    } catch (error) {
      host.log("classroom-methods-read-failed", String(error));
    }
    if (mine !== seq) return;
    let deck: ClassroomDeck;
    try {
      const reply = await host.request(
        "classroom",
        classroomPayload(
          t,
          rate,
          requestId,
          host.curriculum(t.track),
          previousTitle,
          learner,
          {
            attemptRecord: host.attemptRecord?.(t),
            methodsTried: methodsTried.slice(-4),
            pathTopics: host.pathTopics?.(),
          },
        ),
      );
      if (mine !== seq) return;
      deck = acceptDeck(reply, requestId);
    } catch (error) {
      if (mine !== seq) return;
      const text =
        error instanceof Error && error.message
          ? error.message.slice(0, 300)
          : "Something went wrong.";
      void save(replaced ?? { ...base, state: "failed", error: text });
      message(`The class could not be prepared. ${text}`, [
        {
          label: "Retry",
          run: () => {
            const m = ++seq;
            void generate(t, rate, previousTitle, m, lead);
          },
        },
        { label: "Close", run: close },
      ]);
      return;
    }
    const methods = deck.methods ?? [];
    const ready: DeckRecord = { ...base, state: "ready", deck, methods };
    const detours = classDetours(deck, topicKey(t), host.pathTopics?.());
    if (detours.length)
      try {
        await host.store.addDetours?.(topicKey(t), detours);
        host.onDetours?.(topicKey(t), detours);
      } catch (error) {
        host.log("classroom-detours-save-failed", String(error));
      }
    try {
      // A follow-up class records only the methods aimed at the stuck
      // points; a first class records every method it used.
      await host.store.addMethodsTried?.(
        topicKey(t),
        deck.reteach?.length ? deck.reteach : methods,
      );
    } catch (error) {
      host.log("classroom-methods-save-failed", String(error));
    }
    await save(ready);
    if (mine !== seq) return;
    await launch(ready, 0, {}, false, mine);
  }

  /** A labelled text box with the intake's own limit. */
  function field(id: string, label: string, placeholder?: string) {
    const wrap = make("div", "classroom-intake-field");
    const name = make("label", "classroom-intake-label", label);
    name.htmlFor = id;
    const area = make("textarea", "classroom-intake-text");
    area.id = id;
    area.rows = 4;
    area.maxLength = 2000;
    if (placeholder) area.placeholder = placeholder;
    wrap.append(name, area);
    return { wrap, area };
  }

  function showBox(parts: HTMLElement[]) {
    stopClass();
    tools.hidden = true;
    const box = make("div", "classroom-message classroom-intake");
    box.append(...parts);
    body.replaceChildren(box);
  }

  /** The first step of a class on a topic without a note. */
  function showIntakeStep(t: ClassroomTopic, mine: number) {
    const { wrap, area } = field(
      "classroom-intake-note",
      `Before we start: what do you already know about ${t.name}? What's unclear?`,
      "e.g. I know what a binary tree is, but not how to sort one.",
    );
    const status = make("p", "classroom-error");
    status.setAttribute("role", "status");
    const row = make("div", "classroom-row");
    row.append(
      button("Start the class", "classroom-action", () => {
        const words = area.value.trim();
        if (!words) {
          status.textContent =
            "Write a few words first, or skip to be taught from the basics.";
          return;
        }
        void readNote(t, mine, () => host.intake.submit(t, words));
      }),
      button("Skip: teach from the basics", "classroom-action", () => {
        void generate(t, rating, undefined, mine);
      }),
    );
    showBox([wrap, status, row]);
    area.focus({ preventScroll: true });
  }

  /** Runs the intake, then goes on to the follow-up question or the class. */
  async function readNote(
    t: ClassroomTopic,
    mine: number,
    produce: () => Promise<NoteRecord | undefined>,
  ) {
    message(READING_NOTE, []);
    const note = await produce();
    if (mine !== seq) return;
    if (note?.state === "failed") {
      message(
        `The tutor couldn't read your note yet. ${note.error ?? ""}`.trim(),
        [
          {
            label: "Try again",
            run: () => {
              const m = ++seq;
              void readNote(t, m, () => host.intake.retry(topicKey(t)));
            },
          },
          {
            label: "Start without it",
            run: () => {
              const m = ++seq;
              void generate(t, rating, undefined, m);
            },
          },
        ],
      );
      return;
    }
    const summary = note?.profile?.summary;
    const question = note?.profile?.followUp;
    if (question && summary) {
      showFollowUp(t, summary, question, mine);
      return;
    }
    await generate(t, rating, undefined, mine, summary);
  }

  function showFollowUp(
    t: ClassroomTopic,
    summary: string,
    question: string,
    mine: number,
  ) {
    const { wrap, area } = field("classroom-intake-answer", question);
    const row = make("div", "classroom-row");
    row.append(
      button("Answer", "classroom-action", () => {
        const words = area.value.trim();
        if (!words) {
          area.focus();
          return;
        }
        void readNote(t, mine, () => host.intake.answer(t, words));
      }),
      button("Skip question", "classroom-action", () => {
        void host.intake.answer(t, undefined).then(() => {
          if (mine === seq) void generate(t, rating, undefined, mine, summary);
        });
      }),
    );
    showBox([make("p", "classroom-summary", summary), wrap, row]);
    area.focus({ preventScroll: true });
  }

  async function open(t: ClassroomTopic, rate?: Rating): Promise<void> {
    const mine = ++seq;
    stopClass();
    topic = t;
    rating = rate;
    record = undefined;
    available = undefined;
    host.container.replaceChildren(shell);
    if (!host.capabilities().includes("classroom")) {
      message(NO_CAPABILITY, [{ label: "Close", run: close }]);
      return;
    }
    message(PREPARING, []);
    let existing: DeckRecord | undefined;
    try {
      existing = await host.store.deck(topicKey(t));
    } catch (error) {
      host.log("classroom-read-failed", String(error));
    }
    if (mine !== seq) return;
    // A failure newer than the stored class means it did not work: write a
    // new class (with a different title) instead of replaying it.
    if (
      existing?.state === "ready" &&
      existing.deck &&
      failedSinceClass(host.attemptRecord?.(t), existing)
    ) {
      await generate(t, rating, existing.deck.title, mine);
      return;
    }
    if (existing?.state === "ready" && existing.deck) {
      const last = existing.deck.slides.length - 1;
      const slide = existing.finishedAt
        ? 0
        : Math.max(0, Math.min(last, existing.slide));
      await launch(existing, slide, existing.checks, true, mine);
      return;
    }
    const note = host.intake.note(topicKey(t));
    // With a planned route the topic note is optional (docs/LEARNING_PATH.md
    // §9): the class is built from the route's description of the learner.
    if (!note && !host.skipIntake?.()) {
      showIntakeStep(t, mine);
      return;
    }
    if (!note) {
      await generate(t, rating, undefined, mine);
      return;
    }
    if (host.intake.canRead() && !(note.state === "ready" && note.profile)) {
      await readNote(t, mine, () => host.intake.ensure(topicKey(t)));
      return;
    }
    await generate(t, rating, undefined, mine);
  }

  return {
    open,
    close,
    isOpen: () => topic !== undefined,
    current: () => topic,
  };
}
