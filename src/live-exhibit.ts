/**
 * Slides made during a live class (operation `class-exhibit`): when the tutor
 * judges that a new visual would clear up the learner's question far better
 * than words, it asks for one (`<slide id="y1" ...>`), and the app makes it
 * here while the class goes on.
 *
 * One request writes the slide: its progress lines stream to the card on the
 * stage (there is no fixed time limit: it goes on as long as progress keeps
 * arriving, and gives up only after SLIDE_STALL_MS with nothing from the relay, on a real error
 * or when the learner stops it), its reply is read the lenient way the relay reads a last attempt
 * (normalizeExhibit with `final: true`), and an svg or photo slide is then
 * drawn or found by the lesson plan's own figure pass (makePlanFigures in
 * src/classroom-figures.ts) on a one-point plan that holds only this slide.
 * Nothing here writes teaching words or touches the class record: the caller
 * (src/live-class.ts) stores the finished slide and tells the tutor.
 *
 * The request is the class's own material: the point in progress, the
 * learner's own words (untrusted), what was heard, what is on screen, the
 * plan's facts, and the checks still to come with their answers, so the slide
 * never gives one away. The curriculum comes last: it is the part the relay
 * caches.
 */
import {
  MADE_EXHIBIT_ID,
  exhibitDigest,
  exhibitLeaks,
  exhibitReady,
  madeBlockFilled,
  normalizeExhibit,
} from "../scripts/lib/class-plan-schema.mjs";
import type {
  ClassPlan,
  ExhibitBlock,
  PlanPoint,
} from "../scripts/lib/class-plan-schema.mjs";
import { pictureRequest } from "./bridge-client";
import type { ClassroomHost } from "./classroom";
import { makePlanFigures, planFigurePayload } from "./classroom-figures";
import type { FigureClock } from "./classroom-figures";
import type { ClassroomStore } from "./classroom-store";
import type { ClassroomTopic } from "./classroom-types";
import { isRecord } from "./records";

/** A slide made during a class, once it is finished: what is stored with the
 * class (`LiveClassRecord.made`) and put on the stage by its id. */
export interface LiveMadeSlide {
  /** "y1".."y99" (MADE_EXHIBIT_ID). */
  id: string;
  title?: string;
  /** A plan exhibit's block; an svg is drawn and a photo found. */
  block: ExhibitBlock;
  /** 1-4 checked statements the slide relies on; the tutor may state them. */
  facts: string[];
  /** What the tutor asked it to show (the tag's body), as asked. */
  about: string;
  /** The class clock (milliseconds since the class started, the log's `t`)
   * when it was asked for, and when it was ready. */
  askedAt: number;
  readyAt: number;
}

/** Why a slide could not be made. */
export type LiveSlideCode =
  "STALLED" | "REFUSED" | "STOPPED" | "FAILED" | "CHECK" | "NO_PHOTO";

/** A slide that could not be made: `STALLED` the relay sent nothing for
 * SLIDE_STALL_MS (no progress line, no keep-alive), `REFUSED`
 * the reply could not be used, `CHECK` it gave away the answer to a check
 * still ahead (exhibitLeaks, on the last attempt the relay passed), `STOPPED` the caller's signal ended it (the
 * learner pressed Stop, the class paused, closed or ended), `NO_PHOTO` a
 * photo slide whose photo was not found or could not be used (the search or
 * the pick found none, or the photo pass failed or ran out of time), `FAILED`
 * anything else (the relay unreachable, a figure not drawn). The
 * message is for the diagnostics log, never the learner's screen. */
export class LiveSlideError extends Error {
  constructor(
    readonly code: LiveSlideCode,
    message: string = code,
  ) {
    super(message.slice(0, 300));
    this.name = "LiveSlideError";
  }
}

/** A slide has no time limit while its writer is alive. It is given up only
 * when this long passes with nothing from the relay. The relay streams every
 * change to the progress text and, while the model is still thinking or
 * writing the exhibit after its text, resends that text unchanged at most
 * every 15 s (`aliveMs` of `class-exhibit` in scripts/claude-gateway.mjs).
 * The relay's own stall guard (`idleMs`, 90 s of a silent process) stops
 * such a call and starts it once more, streaming "" at once; 120 s here
 * leaves room for that retry (the last keep-alive is at most 15 s before
 * the process falls silent, so 15 + 90 s plus the restart), so the page
 * never gives up on a slide the relay is still working on. */
export const SLIDE_STALL_MS = 120_000;
/** The figure pass's own budget for a drawing and for a photo: the limits of
 * the calls it makes (a `classroom-figure` call may run 5 minutes at the
 * relay; the picture route searches and picks within 115 s). The figure
 * call does not stream, so the card shows its step and the clock meanwhile. */
export const SLIDE_FIGURE_BUDGET_MS = 300_000;
export const SLIDE_PHOTO_BUDGET_MS = 120_000;
/** The most characters of the learner's own words the request carries. */
export const SLIDE_QUESTION_MAX = 2000;
/** The last this many heard turns are sent, each cut to RECENT_LINE_MAX. */
const RECENT_TURNS = 10;
const RECENT_LINE_MAX = 600;
/** The most exhibits described as on screen, and checks still ahead. */
const ON_SCREEN_MAX = 12;
const CHECKS_MAX = 8;

/** One exhibit the learner can see, or has seen made in this class. */
export interface SlideOnScreen {
  id: string;
  title?: string;
  block: ExhibitBlock;
}

/** One turn of the class as it was heard (a cut tutor line only up to the
 * cut), oldest first. */
export interface SlideHeard {
  role: "tutor" | "learner";
  text: string;
}

/** What one slide's request is built from. */
export interface SlideRequestInput {
  /** The made id, "y1".."y99". */
  id: string;
  topic: Pick<ClassroomTopic, "track" | "id" | "name">;
  plan: ClassPlan;
  /** The id of the point the slide serves (the tag's `for`, else the point
   * in progress). */
  point: string;
  /** The tag's body (what to show) and its `because`. */
  ask: { brief: string; because: string };
  /** The learner's own recent lines, oldest first, verbatim. */
  question: readonly string[];
  /** The class as it was heard, oldest first; only the last ten are sent. */
  recent: readonly SlideHeard[];
  /** What is on screen now, then the slides made earlier in the class. */
  onScreen: readonly SlideOnScreen[];
  /** Ids of the checks already asked (answered or skipped): the rest are
   * still ahead and must not be given away. */
  asked: readonly string[];
  /** The learner's note (`words`), profile and style, as the class was
   * tailored with (live-prepare's learner builder). */
  learner?: { words?: string; profile?: unknown; style?: unknown };
  /** Says whether a stored photo's bytes are there, for the digests. */
  hasPicture?: (id: string) => boolean;
  curriculum: string;
}

const clip = (text: string, max: number): string => {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max - 1);
  return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}…`;
};
/** The end of a text, kept whole when it fits: the learner's latest words
 * matter most. */
const tail = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const rest = text.slice(text.length - (max - 1));
  return `…${/^[\uDC00-\uDFFF]/.test(rest) ? rest.slice(1) : rest}`;
};

/** A check still ahead as the slide writer is told it, so it gives none of
 * them away: its prompt and answer key, and a choice check's right option
 * on its own (`right`), which the leak check (exhibitLeaks) looks for. */
function checkAhead(entry: ClassPlan["checks"][number]): {
  prompt: string;
  answer: string;
  right?: string;
} {
  const right =
    entry.kind === "choice"
      ? entry.options.find((o) => o.id === entry.correctId)
      : undefined;
  return {
    prompt: entry.prompt,
    answer: entry.answer,
    ...(right ? { right: right.text } : {}),
  };
}

/** The `class-exhibit` request for one slide. Throws when the point or the
 * id is not the class's own (the caller's tag checks make that impossible). */
export function classExhibitPayload(
  input: SlideRequestInput,
  requestId: string,
) {
  if (!MADE_EXHIBIT_ID.test(input.id))
    throw new LiveSlideError("FAILED", "The slide id is not a made id.");
  const point: PlanPoint | undefined = input.plan.points.find(
    (p) => p.id === input.point,
  );
  if (!point)
    throw new LiveSlideError("FAILED", "The slide's point is not in the plan.");
  const asked = new Set(input.asked);
  const { learner } = input;
  const learnerPart = {
    ...(learner?.profile !== undefined ? { profile: learner.profile } : {}),
    ...(learner?.words ? { note: learner.words } : {}),
    ...(learner?.style !== undefined ? { style: learner.style } : {}),
  };
  return {
    requestId,
    id: input.id,
    topic: {
      track: input.topic.track,
      id: input.topic.id,
      name: input.topic.name,
    },
    point: {
      id: point.id,
      goal: point.goal,
      facts: point.facts,
      ...(point.example ? { example: point.example } : {}),
      ...(point.misconceptions?.length
        ? { misconceptions: point.misconceptions }
        : {}),
    },
    ask: { brief: input.ask.brief, because: input.ask.because },
    question: tail(
      input.question
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n"),
      SLIDE_QUESTION_MAX,
    ),
    recent: input.recent
      .filter((turn) => turn.text.trim())
      .slice(-RECENT_TURNS)
      .map((turn) => ({
        role: turn.role,
        text: clip(turn.text, RECENT_LINE_MAX),
      })),
    onScreen: input.onScreen.slice(0, ON_SCREEN_MAX).map((exhibit) => ({
      id: exhibit.id,
      kind: exhibit.block.kind,
      ...(exhibit.title ? { title: exhibit.title } : {}),
      digest: exhibitDigest(exhibit, input.hasPicture),
    })),
    planFacts: input.plan.points.map((p) => ({
      id: p.id,
      goal: p.goal,
      facts: p.facts,
    })),
    checksAhead: input.plan.checks
      .filter((entry) => !asked.has(entry.id))
      .slice(0, CHECKS_MAX)
      .map(checkAhead),
    ...(Object.keys(learnerPart).length ? { learner: learnerPart } : {}),
    // Last: it is the part the relay caches.
    curriculum: input.curriculum,
  };
}

/** A slide as written: what the reply holds once it is read. */
export interface WrittenSlide {
  title?: string;
  block: ExhibitBlock;
  facts: string[];
}

/** The slide of a `class-exhibit` reply, read the lenient way the relay reads
 * a last attempt (normalizeExhibit `final`), so the two never disagree.
 * Throws a LiveSlideError REFUSED when the reply is for another request, the
 * slide is unsound, or its block already holds a drawing or a picture (the
 * figure pass supplies those); CHECK when it gives away the answer to a
 * check still ahead in `payload` (the request it answers: exhibitLeaks, a
 * correction on earlier attempts, the slide's end on the last). */
export function acceptSlide(
  reply: unknown,
  requestId: string,
  payload?: Parameters<typeof exhibitLeaks>[1],
): WrittenSlide {
  if (!isRecord(reply) || reply.requestId !== requestId)
    throw new LiveSlideError("REFUSED", "The reply was not for this slide.");
  const raw = reply.exhibit;
  if (!isRecord(raw) || "id" in raw || !Array.isArray(raw.facts))
    throw new LiveSlideError("REFUSED", "The reply holds no usable slide.");
  const filled = madeBlockFilled(raw);
  if (filled !== undefined)
    throw new LiveSlideError("REFUSED", `The slide was not usable: ${filled}`);
  let made;
  try {
    made = normalizeExhibit(raw, { final: true });
  } catch (error) {
    throw new LiveSlideError(
      "REFUSED",
      `The slide was not usable: ${error instanceof Error ? error.message : "unknown problem"}`,
    );
  }
  const facts = made.facts ?? [];
  if (payload !== undefined) {
    const leaks = exhibitLeaks({ ...made, facts }, payload);
    if (leaks.length)
      throw new LiveSlideError(
        "CHECK",
        `${leaks.length} check answer(s) given away`,
      );
  }
  return {
    ...(made.title === undefined ? {} : { title: made.title }),
    block: made.block,
    facts,
  };
}

/** The progress text so far as lines. The last may still be growing. */
const progressLines = (sofar: string): string[] =>
  sofar
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The card's own lines, after the writer's: plain words, no ids. */
export const SLIDE_CHECKING_LINE = "Checking it over";
export const SLIDE_DRAWING_LINE = "Drawing the figure";
export const SLIDE_PHOTO_LINE = "Finding a picture";

/** What making a slide needs of the classroom's host. A ClassroomHost fits. */
export interface LiveSlideHost {
  request: ClassroomHost["request"];
  picture?: ClassroomHost["picture"];
  log: ClassroomHost["log"];
  store: Pick<ClassroomStore, "savePicture" | "deletePicture">;
}

export interface MakeSlideInput extends SlideRequestInput {
  /** The class's row key (`lectureKey`): a photo is stored under it, with
   * owner "live", like the plan's own photos. */
  rowKey: string;
}

export interface MakeSlideOptions {
  /** Stop: the request and any figure pass end at once (STOPPED). */
  signal?: AbortSignal;
  /** Every time the card's lines change: the writer's lines so far (the last
   * may still be growing), then a line for the figure or photo. Starts over
   * (with SLIDE_CHECKING_LINE) when a first draft is rewritten. */
  onLine?(lines: string[]): void;
  /** The class clock for askedAt and readyAt; Date.now by default. */
  now?: () => number;
  /** How long the writer may send nothing new before the slide is given up
   * (STALLED); SLIDE_STALL_MS by default. Any streamed line counts, the
   * relay's keep-alive (the same text again) included. */
  stallMs?: number;
  newId?: () => string;
  clock?: FigureClock;
}

/**
 * Makes one slide and resolves to it, finished: written, checked, and its
 * figure drawn or photo found and stored. Rejects with a LiveSlideError; on
 * any rejection nothing is left behind (a photo already stored is deleted).
 */
export async function makeSlide(
  host: LiveSlideHost,
  input: MakeSlideInput,
  options: MakeSlideOptions = {},
): Promise<LiveMadeSlide> {
  const now = options.now ?? Date.now;
  const clock = options.clock ?? (globalThis as unknown as FigureClock);
  const askedAt = now();
  const requestId = (options.newId ?? (() => crypto.randomUUID()))();
  const controller = new AbortController();
  let stalled = false;
  const outer = options.signal;
  const onOuter = () => controller.abort();
  if (outer?.aborted) controller.abort();
  else outer?.addEventListener("abort", onOuter, { once: true });
  // The stall clock: started with the request, started over by everything
  // the writer sends, and stopped once its reply is in.
  const stallMs = options.stallMs ?? SLIDE_STALL_MS;
  let timer: unknown;
  const quiet = () => {
    if (timer === undefined) return;
    try {
      clock.clearTimeout(timer);
    } catch {
      // already fired
    }
    timer = undefined;
  };
  const alive = () => {
    quiet();
    if (controller.signal.aborted) return;
    timer = clock.setTimeout(() => {
      timer = undefined;
      stalled = true;
      controller.abort();
    }, stallMs);
  };
  /** Why the slide ended, once it has: Stop wins over a stall. */
  const ended = (): LiveSlideError | undefined =>
    outer?.aborted
      ? new LiveSlideError("STOPPED")
      : stalled
        ? new LiveSlideError("STALLED")
        : controller.signal.aborted
          ? new LiveSlideError("STOPPED")
          : undefined;
  let shown: string[] = [];
  const show = (lines: string[]) => {
    if (controller.signal.aborted) return;
    if (
      lines.length === shown.length &&
      lines.every((line, at) => line === shown[at])
    )
      return;
    shown = lines;
    try {
      options.onLine?.([...lines]);
    } catch (error) {
      host.log("live-slide-screen-failed", String(error));
    }
  };
  const stored: string[] = [];
  const discard = (id: string) =>
    host.store
      .deletePicture(id)
      .catch((error: unknown) =>
        host.log("live-slide-picture-clean-failed", String(error)),
      );

  try {
    const payload = classExhibitPayload(input, requestId);
    let restarted = false;
    let sawText = false;
    let reply: unknown;
    alive();
    try {
      reply = await host.request("class-exhibit", payload, {
        signal: controller.signal,
        onText: (sofar) => {
          // Any line from the relay shows the writer is alive: new text, a
          // fresh start, or its keep-alive (the same text again).
          alive();
          // The text starting over means the first draft was refused and is
          // being written again.
          if (sofar === "" && sawText) restarted = true;
          if (sofar) sawText = true;
          const lines = progressLines(sofar);
          show(restarted && !lines.length ? [SLIDE_CHECKING_LINE] : lines);
        },
      });
    } catch (error) {
      const why = ended();
      if (why) throw why;
      const message = error instanceof Error ? error.message : String(error);
      throw new LiveSlideError(
        /failed validation/i.test(message) ? "REFUSED" : "FAILED",
        message,
      );
    } finally {
      quiet();
    }
    const stop = ended();
    if (stop) throw stop;
    const written = acceptSlide(reply, requestId, payload);
    let block = written.block;
    if (block.kind === "svg" || block.kind === "photo") {
      const photo = block.kind === "photo";
      show([...shown, photo ? SLIDE_PHOTO_LINE : SLIDE_DRAWING_LINE]);
      const point = input.plan.points.find((p) => p.id === input.point)!;
      // The pass works on a plan: a one-point plan that holds only this
      // slide, whose facts are the point's and the slide's own, so the
      // drawing request is told exactly what the slide is shown with.
      const one = {
        ...input.plan,
        points: [
          {
            ...point,
            facts: [...point.facts, ...written.facts],
            exhibits: [input.id],
          },
        ],
        exhibits: [
          {
            id: input.id,
            ...(written.title === undefined ? {} : { title: written.title }),
            block,
          },
        ],
        checks: [],
      } as ClassPlan;
      let photoOutcome: string | undefined;
      const done = await makePlanFigures({
        plan: one,
        signal: controller.signal,
        budgetMs: photo ? SLIDE_PHOTO_BUDGET_MS : SLIDE_FIGURE_BUDGET_MS,
        max: 1,
        maxPhotos: 1,
        clock,
        request: (job, signal) =>
          host.request("classroom-figure", planFigurePayload(job), { signal }),
        requestPhoto: (job, signal) =>
          (host.picture ?? pictureRequest)(
            {
              requestId: job.requestId,
              search: job.search,
              shows: job.shows,
              alt: job.alt,
              slide: job.slide,
            },
            signal,
          ),
        storePicture: async (id, got) => {
          stored.push(id);
          await host.store.savePicture(
            id,
            input.rowKey,
            got.mediaType,
            new Blob([got.bytes as BlobPart], { type: got.mediaType }),
            "live",
          );
        },
        discardPicture: (id) => {
          const at = stored.indexOf(id);
          if (at >= 0) stored.splice(at, 1);
          return discard(id);
        },
        onEvent: (event) => {
          if (event.kind === "photo") photoOutcome = event.outcome;
          if (event.outcome !== "drawn")
            host.log("live-slide-figure", {
              kind: event.kind ?? "svg",
              outcome: event.outcome,
              ms: event.ms,
            });
        },
      });
      const after = ended();
      if (after) throw after;
      const made = done.exhibits.find((e) => e.id === input.id);
      if (!made || !exhibitReady(made))
        throw photo
          ? new LiveSlideError(
              "NO_PHOTO",
              `No picture was found (${photoOutcome ?? "none"}).`,
            )
          : new LiveSlideError("FAILED", "The figure was not drawn.");
      block = made.block;
    }
    // Read back exactly as a stored class will read it.
    let checked;
    try {
      checked = normalizeExhibit(
        {
          id: input.id,
          ...(written.title === undefined ? {} : { title: written.title }),
          block,
          facts: written.facts,
        },
        { stored: true },
      );
    } catch (error) {
      throw new LiveSlideError(
        "FAILED",
        `The finished slide did not read back: ${error instanceof Error ? error.message : "unknown problem"}`,
      );
    }
    const last = ended();
    if (last) throw last;
    return {
      id: input.id,
      ...(checked.title === undefined ? {} : { title: checked.title }),
      block: checked.block,
      facts: checked.facts ?? [],
      about: input.ask.brief,
      askedAt,
      readyAt: now(),
    };
  } catch (error) {
    // Nothing of a slide that is not kept stays behind.
    for (const id of stored.splice(0)) void discard(id);
    if (error instanceof LiveSlideError) throw error;
    throw (
      ended() ??
      new LiveSlideError(
        "FAILED",
        error instanceof Error ? error.message : String(error),
      )
    );
  } finally {
    quiet();
    outer?.removeEventListener("abort", onOuter);
  }
}
