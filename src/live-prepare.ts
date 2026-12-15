/**
 * Preparing a live class (docs/LIVE_TUTOR_PLAN.md, "The lesson plan"): one
 * `class-plan` call writes the plan, the figure pass draws its figures and
 * finds its photos, and the class is stored ready to teach. One click, no
 * review step: nothing here asks the learner to approve anything.
 *
 * The request is the scripted class's own (classroomPayload), so a live class
 * is tailored from exactly the same topic note, profile, learning style,
 * attempt record, methods tried and path topics. This file keeps the books;
 * it writes no teaching words. The progress lines it passes on are the
 * plan author's own, after a few lines of its own that say, truly, what the
 * class is being planned from and how long the wait is (`planningLines`):
 * the plan author thinks for minutes before its first line.
 *
 * The stored record is saved at each step, so a reload picks up where the
 * work was: with no plan yet the plan is asked for again (the relay stops a
 * `class-plan` call the moment its caller leaves, so there is nothing to
 * rejoin); with a plan stored, only the figure pass runs again.
 *
 * A class that is being replaced rides inside the row of its replacement
 * (`replaces`) until the new class is ready, so it survives a page that goes
 * away mid-preparation. Every write after the first is made only while the
 * stored row is still this run's own: a run that another run has taken over
 * stops as cancelled and leaves the newer run's class alone.
 *
 * A topic is taught in lectures (src/live-series.ts): each run prepares one
 * lecture, stored under its own row key (`lectureKey`), with its photos under
 * the same key. Replacing, undoing and "still ours" are scoped to that row,
 * so an earlier lecture is never touched. Everything that belongs to the
 * topic (methods tried, detours, the note, the attempt record) stays on the
 * topic's own key.
 */
import {
  dropExhibits,
  normalizeClassPlan,
} from "../scripts/lib/class-plan-schema.mjs";
import type { ClassPlan } from "../scripts/lib/class-plan-schema.mjs";
import type { ClassDetour } from "../scripts/lib/classroom-schema.mjs";
import { pictureRequest } from "./bridge-client";
import { classroomPayload } from "./classroom";
import type { ClassroomHost } from "./classroom";
import {
  makePlanFigures,
  planFigureCount,
  planFigurePayload,
  planPictureIds,
} from "./classroom-figures";
import { learnerWords } from "./classroom-intake";
import type { ClassroomStore } from "./classroom-store";
import { topicKey } from "./classroom-types";
import type { ClassroomTopic, NoteRecord, Rating } from "./classroom-types";
import { livePictureIds } from "./live-types";
import type { LiveClassRecord, LivePlan } from "./live-types";
import { lectureKey, lectureSize } from "./live-series";
import type { SeriesPayload } from "./live-series";
import { isRecord } from "./records";

/** What preparing needs of the classroom's host. A ClassroomHost fits. */
export interface LivePrepareHost {
  request: ClassroomHost["request"];
  curriculum: ClassroomHost["curriculum"];
  store: Pick<
    ClassroomStore,
    | "loadLiveClass"
    | "saveLiveClass"
    | "deleteLiveClass"
    | "deleteLivePicturesFor"
    | "savePicture"
    | "deletePicture"
    | "methodsTried"
    | "addMethodsTried"
    | "addDetours"
  >;
  /** The learner's note on the topic and what the tutor made of it. */
  intake: { note(key: string): NoteRecord | undefined };
  picture?: ClassroomHost["picture"];
  log: ClassroomHost["log"];
  attemptRecord?: ClassroomHost["attemptRecord"];
  learnerStyle?: ClassroomHost["learnerStyle"];
  pathTopics?: ClassroomHost["pathTopics"];
  onDetours?: ClassroomHost["onDetours"];
}

/** What a new class is told about the class it replaces, so it can take a
 * different angle: that class's title and its outline (a plan's point goals,
 * or a scripted class's slide titles). */
export interface PreviousLiveClass {
  title: string;
  outline: string[];
}

/** Where preparing has got to, for the preparing screen. */
export type PrepareStep =
  /** The plan is being written; progress lines follow. */
  | { stage: "planning" }
  /** The first plan needed corrections and is being written again. */
  | { stage: "fixing" }
  /** The figure pass: `total` figures and photos, `drawn` made so far. */
  | { stage: "drawing"; total: number; drawn: number }
  /** Everything is made; the class is being stored. */
  | { stage: "saving" };

export interface PrepareLiveClassInput {
  host: LivePrepareHost;
  topic: ClassroomTopic;
  /** The learner's own rating; sent only when there is no profile. */
  rating?: Rating;
  /** The class this one replaces, when the learner asked for a new one. */
  previous?: PreviousLiveClass;
  /** The lecture of the topic to prepare (1 when left out), and for a
   * lecture after the first what the earlier lectures taught and how the
   * learner took part in the last one (`seriesPayloadOf`). */
  lecture?: { n: number; series?: SeriesPayload; reteach?: boolean };
  /** The learner pressed "Regenerate class"; kept in the row until the class
   * is ready. */
  regenerate?: boolean;
  /** A one-off lesson's request and what the learner knows of it. */
  quick?: { request: string; known: string };
  /** Cancel: stops the plan call and the figure pass at once. */
  signal?: AbortSignal;
  /** The progress lines so far, each time they change: first what the class
   * is planned from (`planningLines`, at once), then the plan author's own
   * lines, one per planned point. The last opening line (LIVE_PLANNING_WAIT)
   * goes once the author's first line arrives. When a first draft is being
   * rewritten its lines go and LIVE_PLAN_FIXING takes their place until the
   * new ones come. */
  onProgress?(lines: string[]): void;
  onStep?(step: PrepareStep): void;
  /** Draws the class's voice while the plan is written; what it resolves to
   * is stored with the class. A failure to draw is not a failure to prepare. */
  drawVoice?(
    signal: AbortSignal | undefined,
  ): Promise<Pick<LiveClassRecord, "voiceId" | "voiceName"> | undefined>;
  /** False starts over even when a half-prepared class is stored. */
  resume?: boolean;
  now?: () => Date;
  newId?: () => string;
}

/** Preparing was cancelled (`cancelled`) or failed. The message is plain
 * words for the learner's screen and never longer than 300 characters. */
export class LivePrepareError extends Error {
  constructor(
    message: string,
    readonly cancelled = false,
  ) {
    super(message);
    this.name = "LivePrepareError";
  }
}

export const LIVE_PREPARE_CANCELLED = "The class was cancelled.";
/** The class's stored row could not be read, so nothing was written. */
export const LIVE_PREPARE_UNREAD =
  "Your class could not be read just now, so nothing was changed. Try again.";

/** The plan of a stored live class, checked in full; undefined when the
 * record has none or it is not sound. Pass it to the classroom store as
 * `validatePlan` so a stored class is read by the plan's own rules. */
export function storedPlan(plan: unknown): ClassPlan | undefined {
  try {
    return normalizeClassPlan(plan, { stored: true }).plan;
  } catch {
    return undefined;
  }
}

/** `storedPlan` typed for the store's `validatePlan` option. */
export const validateStoredPlan = (plan: unknown): LivePlan | undefined =>
  storedPlan(plan);

/** The `previous` of a live class that is being replaced. */
export const previousOfPlan = (
  plan: Pick<ClassPlan, "title" | "points">,
): PreviousLiveClass => ({
  title: plan.title,
  outline: plan.points.map((point) => point.goal),
});

/** The learner's note, profile and learning style for the request: the same
 * three things, chosen the same way, as the scripted class sends. */
function learnerFor(host: LivePrepareHost, key: string) {
  const note = host.intake.note(key);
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

/** The `class-plan` request: the scripted class's request without its
 * narration policy (the plan's own policy is in the call's contract), with
 * the replaced class as a title and an outline, and, for a lecture after the
 * first, the earlier lectures (`series`). */
export function classPlanPayload(
  topic: ClassroomTopic,
  rating: Rating | undefined,
  requestId: string,
  curriculum: string,
  previous: PreviousLiveClass | undefined,
  learner: Parameters<typeof classroomPayload>[5] = {},
  followUp: Parameters<typeof classroomPayload>[6] = {},
  series?: SeriesPayload,
  quick?: { request: string; known: string },
) {
  const { classroomPolicy: _narrated, ...rest } = classroomPayload(
    topic,
    rating,
    requestId,
    curriculum,
    undefined,
    learner,
    followUp,
  );
  const { curriculum: scope, ...head } = rest;
  // A class with little left to teach is told how short it should be, so it
  // is never padded to a full lecture (LECTURE_SIZE in src/live-series.ts).
  const size = lectureSize(topic, series, followUp.attemptRecord);
  return {
    ...head,
    ...(previous
      ? {
          previousClass: {
            title: previous.title,
            outline: previous.outline.slice(0, 40),
          },
        }
      : {}),
    ...(series ? { series } : {}),
    ...(quick ? { quick: { request: quick.request, known: quick.known } } : {}),
    ...(size ? { size } : {}),
    // Last, as in the scripted request: it is the part the relay caches.
    curriculum: scope,
  };
}

/** The plan of a `class-plan` reply. The relay has already held the reply to
 * the strict rules and asked for one correction; here it is read the lenient
 * way the relay reads a last attempt, so the two never disagree. Throws, in
 * plain words, when the reply is for another request or the plan is unsound. */
export function acceptPlan(
  reply: unknown,
  requestId: string,
  key: string,
  objectiveIds: readonly string[] = [],
): ClassPlan {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new Error("The reply was not for this class.");
  try {
    return normalizeClassPlan(reply.plan, {
      topic: key,
      objectiveIds,
      final: true,
    }).plan;
  } catch (error) {
    throw new Error(
      `The class that came back was not usable: ${
        error instanceof Error ? error.message : "unknown problem"
      }`.slice(0, 300),
    );
  }
}

/** The plan's detours that name a path topic other than the class's own; the
 * relay checks the same, and the app does not trust it. A plan names the
 * point that teaches the skill where a scripted class names a slide, and the
 * route planner reads only the topic and the skill. */
export function planDetours(
  plan: ClassPlan,
  own: string,
  pathTopics: { key: string }[] | undefined,
): ClassDetour[] {
  const keys = new Set((pathTopics ?? []).map((t) => t.key));
  return (plan.detours ?? [])
    .filter((d) => d.topic !== own && keys.has(d.topic))
    .map((d) => ({ topic: d.topic, skill: d.skill, slide: d.point }));
}

/** The last of the lines shown before the plan's own outline: the plan call
 * thinks for 1.5 to 3 minutes before it writes its first line (the
 * 2026-12-09 class-plan first test: 86 to 198 s at Opus high), so the
 * learner is told how long the wait is. */
export const LIVE_PLANNING_WAIT =
  "Planning each part of the class: the outline shows here in 1 to 3 minutes";
/** Shown after the lines when the first plan is being written again. */
export const LIVE_PLAN_FIXING =
  "Putting right a detail of the plan: a few more minutes";

/** What the class is being planned from, as plain lines for the preparing
 * screen, shown at once and before the plan's own outline (which takes
 * minutes to start). Every line says something true of the request that was
 * just sent: nothing here is made up to look busy. The last line says how
 * long the wait is. */
export function planningLines(request: {
  topic: Pick<ClassroomTopic, "objectives">;
  series?: Pick<SeriesPayload, "part" | "lastLecture">;
  learner?: { words?: string; profile?: unknown };
  attemptRecord?: { stuck: readonly unknown[] };
  previous?: PreviousLiveClass;
}): string[] {
  const { topic, series, learner, attemptRecord, previous } = request;
  const lines: string[] = [];
  if (series) {
    lines.push(`Picking up where class ${series.part - 1} left off`);
    const last = series.lastLecture;
    if (
      last.checks.some((c) => c.verdict === "wrong" || c.verdict === "partly")
    )
      lines.push("Going back over your answers from last class");
    if (last.questions.length || last.confusions.length)
      lines.push("Taking in what you asked about last class");
  } else {
    const n = topic.objectives.length;
    lines.push(
      n === 1
        ? "Going over the one goal of this topic"
        : `Going over the ${n} goals of this topic`,
    );
  }
  if (learner?.words || learner?.profile)
    lines.push("Building on what you said you already know");
  if (attemptRecord?.stuck.length)
    lines.push("Finding a new way into the parts that are still shaky");
  if (previous) lines.push("Choosing a different way in from your last class");
  lines.push(LIVE_PLANNING_WAIT);
  return lines;
}

/** The progress text so far as lines. The last may still be growing. */
export const progressLines = (sofar: string): string[] =>
  sofar
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** A short code for a failed store read, for the diagnostics log: the
 * error's name (a DOMException's is a code), never its message. */
function readCode(error: unknown): string {
  return error instanceof Error && /^[A-Za-z]{1,60}$/.test(error.name)
    ? error.name
    : "unknown";
}

/**
 * Prepares the live class for a topic and resolves to its stored record, in
 * state "ready". Rejects with a LivePrepareError: `cancelled` when `signal`
 * stopped it (the class it was replacing, if any, is put back and nothing
 * else is left behind), otherwise a failure the learner can retry (the
 * replaced class is put back, or a "failed" record is stored).
 */
export async function prepareLiveClass(
  input: PrepareLiveClassInput,
): Promise<LiveClassRecord> {
  const { host, topic, signal } = input;
  const { store } = host;
  /** The topic's own key: its note, methods, detours and attempt record. */
  const key = topicKey(topic);
  /** This lecture's row: the class, its photos and what replaces it. */
  const rowKey = lectureKey(key, input.lecture?.n ?? 1);
  const now = input.now ?? (() => new Date());
  const step = (value: PrepareStep) => {
    try {
      input.onStep?.(value);
    } catch (error) {
      host.log("live-prepare-screen-failed", String(error));
    }
  };
  const stopped = () => new LivePrepareError(LIVE_PREPARE_CANCELLED, true);
  const live = () => {
    if (signal?.aborted) throw stopped();
  };

  let stored: LiveClassRecord | undefined;
  try {
    stored = await store.loadLiveClass(rowKey, { raw: true });
  } catch (error) {
    host.log("live-prepare-read-failed", {
      code: readCode(error),
      at: "start",
    });
    // Never taken for "no class yet": the class stored there (and the one
    // it may be replacing) would be written over. Nothing is written.
    live();
    throw new LivePrepareError(LIVE_PREPARE_UNREAD);
  }
  live();
  // A class whose plan was accepted before the page went away: only its
  // figure pass is left to do.
  const kept =
    input.resume !== false && stored?.state === "preparing"
      ? storedPlan(stored.plan)
      : undefined;
  // The finished or ready class this run replaces: put back if the run is
  // cancelled or fails, so asking for a new class never loses the old one.
  // An earlier preparation that never finished (the page went away) still
  // carries the class it was replacing, and hands it on to this run.
  const replaced =
    stored && (stored.state === "ready" || stored.state === "finished")
      ? stored
      : stored?.state === "preparing"
        ? stored.replaces
        : undefined;
  const newRequestId =
    kept && stored
      ? stored.requestId
      : (input.newId ?? (() => crypto.randomUUID()))();
  const base: LiveClassRecord =
    kept && stored
      ? { ...stored, state: "preparing" }
      : {
          v: 1,
          key: rowKey,
          topic,
          title: topic.name.slice(0, 200),
          state: "preparing",
          requestId: newRequestId,
          classId: newRequestId,
          createdAt: now().toISOString(),
          covered: [],
          checks: {},
          shown: [],
          log: [],
          // Inside the row, not only in this run's memory: a reload finds it.
          ...(replaced ? { replaces: replaced } : {}),
          // Written after a failed test: a reload still teaches it as a
          // re-teach (src/live-class.ts, openSession).
          ...(input.lecture?.reteach === true ? { reteach: true } : {}),
          ...(input.quick ? { quick: input.quick } : {}),
          ...(input.regenerate ? { regenerate: true } : {}),
        };
  const { requestId } = base;

  /** True while this lecture's stored row is still this run's own. */
  const ours = async (state: LiveClassRecord["state"] = "preparing") => {
    try {
      const row = await store.loadLiveClass(rowKey, { raw: true });
      return row?.requestId === requestId && row.state === state;
    } catch (error) {
      host.log("live-prepare-read-failed", {
        code: readCode(error),
        at: "own",
      });
      return false;
    }
  };
  /** Stops this run, as cancelled, once another run owns this lecture's row:
   * nothing more of this run's may be written over the newer class. */
  const stillOurs = async () => {
    if (await ours()) return;
    host.log("live-prepare-superseded");
    throw stopped();
  };
  /** Lets go of the photos saved for a class that will not be kept. */
  const releasePhotos = (keep: Iterable<string>) =>
    store
      .deleteLivePicturesFor(rowKey, keep)
      .catch((error: unknown) =>
        host.log("live-prepare-pictures-clean-failed", String(error)),
      );
  /** Puts the lecture's row back as it was before this run. A newer run's row is
   * never touched. */
  const undo = async (failure?: string) => {
    if (!(await ours())) return;
    try {
      if (replaced) await store.saveLiveClass(replaced);
      else if (failure !== undefined)
        await store.saveLiveClass({
          ...base,
          state: "failed",
          error: failure,
          plan: undefined,
        });
      else await store.deleteLiveClass(rowKey);
    } catch (error) {
      host.log("live-prepare-save-failed", String(error));
    }
    await releasePhotos(livePictureIds(replaced?.plan));
  };
  /** The photos of the class being replaced stay while it may be put back. */
  const keeping = (plan: ClassPlan) => [
    ...planPictureIds(plan),
    ...livePictureIds(replaced?.plan),
  ];

  // Drawn now, while the plan is written: a new voice's first line is slow,
  // and the relay's warm-up of it is long over by the time the class opens.
  const voice = Promise.resolve()
    .then(() => input.drawVoice?.(signal))
    .catch((error: unknown) => {
      if (!signal?.aborted)
        host.log("live-prepare-voice-failed", String(error));
      return undefined;
    });

  try {
    let plan: ClassPlan;
    let methodsTried: string[] = [];
    try {
      methodsTried = (await store.methodsTried(key)) ?? [];
    } catch (error) {
      host.log("live-prepare-methods-read-failed", String(error));
    }
    live();
    if (kept) {
      plan = kept;
      // Photos an interrupted figure pass stored are in no plan: let them go.
      await releasePhotos(keeping(plan));
    } else {
      step({ stage: "planning" });
      const learner = learnerFor(host, key);
      const attemptRecord = host.attemptRecord?.(topic);
      // Shown at once: the plan's own outline takes minutes to start.
      const opening = planningLines({
        topic,
        ...(input.lecture?.series ? { series: input.lecture.series } : {}),
        learner,
        ...(attemptRecord ? { attemptRecord } : {}),
        ...(input.previous ? { previous: input.previous } : {}),
      });
      let lines: string[] = [];
      let sawText = false;
      let fixing = false;
      const show = (next: string[]) => {
        if (
          next.length === lines.length &&
          next.every((line, at) => line === lines[at])
        )
          return;
        lines = next;
        try {
          input.onProgress?.([...lines]);
        } catch (error) {
          host.log("live-prepare-screen-failed", String(error));
        }
      };
      show(opening);
      const planInput = classPlanPayload(
        topic,
        input.rating,
        requestId,
        host.curriculum(topic.track),
        input.previous,
        learner,
        {
          attemptRecord,
          methodsTried: methodsTried.slice(-4),
          pathTopics: input.quick ? undefined : host.pathTopics?.(),
        },
        input.lecture?.series,
        input.quick ?? stored?.quick,
      );
      // Keep the exact planner input before spending so a failed generation
      // can still be reviewed from the local class record.
      base.planInput = planInput;
      await store.saveLiveClass(base);
      live();
      const reply = await host.request("class-plan", planInput, {
        signal,
        onText: (sofar) => {
          if (signal?.aborted) return;
          // The text starting over means the first plan was refused and
          // is being written again.
          if (sofar === "" && sawText) {
            fixing = true;
            step({ stage: "fixing" });
          }
          if (sofar) sawText = true;
          // The wait line ("the outline shows here in 1 to 3 minutes") is
          // only true until the outline starts; after that, and during a
          // rewrite, it goes.
          show([
            ...(sawText ? opening.slice(0, -1) : opening),
            ...(fixing ? [LIVE_PLAN_FIXING] : []),
            ...progressLines(sofar),
          ]);
        },
      });
      live();
      plan = acceptPlan(
        reply,
        requestId,
        key,
        topic.objectives.map((objective) => objective.id),
      );
      await stillOurs();
      // Stored with its briefs, so a reload goes straight to the figures.
      base.title = plan.title;
      base.plan = plan;
      await store.saveLiveClass(base);
      live();
    }

    const total = planFigureCount(plan);
    if (total) {
      let drawn = 0;
      step({ stage: "drawing", total, drawn });
      const briefs = plan;
      let next = await makePlanFigures({
        plan,
        signal,
        request: (job, stop) => {
          base.figureRequestIds = [
            ...new Set([...(base.figureRequestIds ?? []), job.requestId]),
          ];
          return host.request("classroom-figure", planFigurePayload(job), {
            signal: stop,
          });
        },
        requestPhoto: (job, stop) => {
          base.figureRequestIds = [
            ...new Set([...(base.figureRequestIds ?? []), job.requestId]),
          ];
          return (host.picture ?? pictureRequest)(
            {
              requestId: job.requestId,
              search: job.search,
              shows: job.shows,
              alt: job.alt,
              slide: job.slide,
            },
            stop,
          );
        },
        storePicture: (id, photo) =>
          store.savePicture(
            id,
            rowKey,
            photo.mediaType,
            new Blob([photo.bytes as BlobPart], { type: photo.mediaType }),
            "live",
          ),
        discardPicture: (id) => store.deletePicture(id),
        onEvent: (event) => {
          if (event.outcome === "drawn") {
            drawn++;
            if (!signal?.aborted) step({ stage: "drawing", total, drawn });
          } else
            host.log(
              event.kind === "photo" ? "live-photo" : "live-figure",
              `${event.outcome} (exhibit ${event.exhibit ?? event.slide + 1}, ${event.ms} ms)`,
            );
        },
      });
      // A cancelled pass comes back with every figure taken out: that plan
      // is never stored.
      live();
      // What is stored must read back: a plan the pass left unsound loses
      // its figures, never the class.
      if (!storedPlan(next)) {
        host.log("live-prepare-figures-dropped");
        const pending = briefs.exhibits
          .filter(
            ({ block }) =>
              (block.kind === "svg" && !block.svg) ||
              (block.kind === "photo" && !block.picture),
          )
          .map((exhibit) => exhibit.id);
        next = dropExhibits(briefs, pending);
      }
      plan = next;
    }
    step({ stage: "saving" });

    const voiced = await voice;
    live();
    // Detours and methods are recorded at the same moment as for a scripted
    // class: once the class exists, just before it is stored ready.
    const detours = planDetours(plan, key, host.pathTopics?.());
    if (detours.length)
      try {
        await store.addDetours(key, detours);
        live();
        host.onDetours?.(key, detours);
      } catch (error) {
        if (error instanceof LivePrepareError) throw error;
        host.log("live-prepare-detours-save-failed", String(error));
      }
    live();
    try {
      // A follow-up class records the methods it brings that the topic
      // had not tried (the ones aimed at the stuck points); a first class
      // records every method it is built around. A plan has no separate
      // list of the stuck points' methods, as a scripted class has.
      const followUp = !!host.attemptRecord?.(topic)?.stuck.length;
      const fresh = plan.methods.filter((m) => !methodsTried.includes(m));
      await store.addMethodsTried(
        key,
        followUp && fresh.length ? fresh : plan.methods,
      );
    } catch (error) {
      host.log("live-prepare-methods-save-failed", String(error));
    }
    live();
    const { error: _was, replaces: _old, regenerate: _asked, ...clean } = base;
    await stillOurs();
    const ready: LiveClassRecord = {
      ...clean,
      state: "ready",
      title: plan.title,
      plan,
      ...(voiced?.voiceId ? { voiceId: voiced.voiceId } : {}),
      ...(voiced?.voiceName ? { voiceName: voiced.voiceName } : {}),
    };
    await store.saveLiveClass(ready);
    // The photos of the class this one replaced are let go, unless a newer
    // run has already put its own class (and photos) in this one's place.
    if (await ours("ready")) void releasePhotos(planPictureIds(plan));
    return ready;
  } catch (error) {
    if (
      signal?.aborted ||
      (error instanceof LivePrepareError && error.cancelled)
    ) {
      host.log("live-prepare-cancelled");
      await undo();
      throw error instanceof LivePrepareError ? error : stopped();
    }
    const text =
      error instanceof Error && error.message
        ? error.message.slice(0, 300)
        : "Something went wrong.";
    host.log("live-prepare-failed", text);
    await undo(text);
    throw new LivePrepareError(text);
  }
}
