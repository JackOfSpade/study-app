/**
 * How far Claude has got writing a class, read from the reply streamed so far.
 * The class is one JSON object, so this only looks for the class title and
 * the slides already begun; it never validates anything (acceptDeck does).
 */

export interface ClassProgress {
  /** The class title, once Claude has written it in full. */
  title?: string;
  /** The titles of the slides begun so far, in order. */
  slides: string[];
}

const STRING = String.raw`"((?:[^"\\]|\\.)*)"`;
const TITLE = new RegExp(String.raw`"title"\s*:\s*${STRING}`);
// A slide is {"id":…,"title":…}: an option has an id but no title after it.
const SLIDE = new RegExp(
  String.raw`\{\s*"id"\s*:\s*"[^"\\]*"\s*,\s*"title"\s*:\s*${STRING}`,
  "g",
);

function decode(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

export function classProgress(text: string): ClassProgress {
  const at = text.search(/"slides"\s*:/);
  const head = at < 0 ? text : text.slice(0, at);
  const title = TITLE.exec(head)?.[1];
  const slides =
    at < 0
      ? []
      : [...text.slice(at).matchAll(SLIDE)].map((m) => decode(m[1]).trim());
  return {
    ...(title !== undefined && decode(title).trim()
      ? { title: decode(title).trim() }
      : {}),
    slides,
  };
}

export type PrepStage =
  "planning" | "writing" | "fixing" | "drawing" | "checking";

/** The step shown when Claude is rewriting a draft that needed corrections. */
export const FIXING_STEP =
  "Fixing a few problems Claude found in its first draft";

/** How far the figure pass has got: figures to draw, and how many are drawn. */
export interface FigureProgress {
  total: number;
  drawn: number;
}

export interface PrepStep {
  label: string;
  state: "done" | "active" | "todo";
}

/** The steps shown while a class is prepared. With `figures` (a class that has
 * figures to draw) a "Drawing N figures" step sits between the slides and the
 * check; without it the steps are the three they always were. */
export function prepSteps(
  stage: PrepStage,
  progress: ClassProgress,
  figures?: FigureProgress,
): PrepStep[] {
  const drawing = figures !== undefined && figures.total > 0;
  const order: PrepStage[] = drawing
    ? ["planning", "writing", "drawing", "checking"]
    : ["planning", "writing", "checking"];
  // Fixing a first draft happens where the slides are written.
  const at = order.indexOf(stage === "fixing" ? "writing" : stage);
  // Without figures a drawing stage has nothing to show: it is the check.
  const now = at < 0 ? order.length - 1 : at;
  const state = (i: number): PrepStep["state"] =>
    i < now ? "done" : i === now ? "active" : "todo";
  const n = progress.slides.length;
  const last = progress.slides[n - 1];
  const steps: PrepStep[] = [
    { label: "Gathered what you know about this topic", state: "done" },
    {
      label: progress.title
        ? `Planned the class: “${progress.title}”`
        : "Claude is planning the class",
      state: state(0),
    },
    {
      label:
        stage === "fixing"
          ? FIXING_STEP
          : stage === "writing" && n
            ? `Writing slide ${n}${last ? `: ${last}` : ""}`
            : n && now > 1
              ? `Wrote ${n} slide${n === 1 ? "" : "s"}`
              : "Writing the slides",
      state: state(1),
    },
  ];
  if (drawing) {
    const noun = `figure${figures.total === 1 ? "" : "s"}`;
    const drawn = Math.min(figures.drawn, figures.total);
    steps.push({
      label:
        now > 2
          ? `Drew ${drawn} of ${figures.total} ${noun}`
          : now === 2
            ? `Drawing ${figures.total} ${noun}: ${drawn} of ${figures.total} drawn`
            : `Drawing ${figures.total} ${noun}`,
      state: state(2),
    });
  }
  steps.push({
    label: "Checking the class and opening it",
    state: state(order.length - 1),
  });
  return steps;
}

/** The stage a streamed reply has reached. */
export const stageOf = (progress: ClassProgress): PrepStage =>
  progress.title || progress.slides.length ? "writing" : "planning";

/** What the preparing screen knows about the streamed reply. */
export interface StreamState {
  progress: ClassProgress;
  stage: PrepStage;
  /** True once any text has arrived. */
  sawText: boolean;
}

export const startStream = (): StreamState => ({
  progress: { slides: [] },
  stage: "planning",
  sawText: false,
});

/**
 * Folds the reply streamed so far into the state. The gateway calls with ""
 * when it throws a draft away and asks again for a correction: after text had
 * arrived that is a fixing step, not a return to planning, and the title and
 * slides already seen stay on screen until the rewrite shows its own.
 */
export function followStream(state: StreamState, sofar: string): StreamState {
  if (!sofar) {
    return state.sawText &&
      state.stage !== "drawing" &&
      state.stage !== "checking"
      ? { ...state, stage: "fixing" }
      : state;
  }
  const next = classProgress(sofar);
  if (state.stage === "fixing" && !next.slides.length && !next.title)
    return { ...state, sawText: true };
  if (state.stage === "fixing" && !next.slides.length)
    // The rewrite has only begun: keep the earlier slides and show its title.
    return {
      progress: {
        ...state.progress,
        ...(next.title ? { title: next.title } : {}),
      },
      stage: "fixing",
      sawText: true,
    };
  return { progress: next, stage: stageOf(next), sawText: true };
}

/** How long Claude can be quiet before the screen says so. */
export const QUIET_AFTER_MS = 120_000;

/** 8s, 4 min, 1 h 5 min. */
export function formatQuiet(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest
    ? `${Math.floor(minutes / 60)} h ${rest} min`
    : `${minutes / 60} h`;
}

export interface HeardLine {
  text: string;
  /** Quiet for so long that the screen should say it is still waiting. */
  quiet: boolean;
  /** The reassuring note that goes with a quiet line. */
  note: string;
}

/**
 * "Last heard from Claude 8s ago", from `sinceMs` of silence, or undefined
 * when nothing has been heard (a reply that does not stream, or the figure and
 * check steps, which are quiet by nature).
 */
export function heardLine(
  sinceMs: number | undefined,
  stage: PrepStage,
): HeardLine | undefined {
  if (sinceMs === undefined || stage === "drawing" || stage === "checking")
    return undefined;
  const ago = sinceMs < 2000 ? "just now" : `${formatQuiet(sinceMs)} ago`;
  const quiet = sinceMs >= QUIET_AFTER_MS;
  return {
    text: `Last heard from Claude ${ago}`,
    quiet,
    note: quiet
      ? "Claude has gone quiet for a while. A long think is normal and it may still be working. You can keep waiting, or close this and try again."
      : "",
  };
}
