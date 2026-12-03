import type { Roadmap, RoadmapTrack, Track } from "./model";
import type { LearnerLedger, TrackState } from "./learning-model";

/** The breadth tracks: diagnose-all tiers, scheduled and gated together. */
export const BREADTH_TRACKS = ["PY", "PE"] as const;
/** Every track a roadmap may carry; TS only when it has the TS part. */
export const ALL_TRACKS = ["PY", "PE", "TS"] as const;
/** Sequential tracks are taught topic by topic and have no tiers. */
export type SequentialTrack = "TS";
export const SEQUENTIAL_TRACKS = ["TS"] as const;
/** Any track, including the sequential TS track (`Track` is breadth only). */
export type TrackId = Track | SequentialTrack;
export const TRACK_MODES: Record<TrackId, "breadth" | "sequential"> = {
  PY: "breadth",
  PE: "breadth",
  TS: "sequential",
};

/** The breadth tracks other than `track`. */
export type BreadthTrack = Track;
export const otherBreadthTracks = (track: TrackId): Track[] =>
  BREADTH_TRACKS.filter((t) => t !== track);

/** PY, PE, then TS only when the roadmap (or ledger) has it. */
export const roadmapTracks = (r: { tracks: { TS?: unknown } }): TrackId[] =>
  r.tracks.TS ? ["PY", "PE", "TS"] : ["PY", "PE"];

/** Whether a track is sequential (teach-first, topic by topic). */
export const isSequentialTrack = (t: TrackId) =>
  TRACK_MODES[t] === "sequential";

/** The track of a contract. `Contract.track` is typed as the breadth `Track`
 * so existing PY/PE-only code keeps compiling; a TypeScript-track task carries
 * "TS" at runtime. */
export const contractTrack = (c: { track: Track }): TrackId => c.track;

/** The parsed roadmap track; throws when the roadmap does not carry it. */
export function roadmapTrack(
  r: Pick<Roadmap, "tracks">,
  t: TrackId,
): RoadmapTrack {
  const track = r.tracks[t];
  if (!track) throw Error(`This roadmap has no ${t} track`);
  return track;
}

/** The saved state of a track; throws when the ledger does not carry it. */
export function trackState(
  l: Pick<LearnerLedger, "tracks">,
  t: TrackId,
): TrackState {
  const state = l.tracks[t];
  if (!state) throw Error(`This learner record has no ${t} track state`);
  return state;
}
