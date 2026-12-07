/**
 * Adds the TypeScript track in one step. The revision is built by the app
 * itself (src/ts-track-candidate.ts): the shipped TS part plus its header and
 * shared-progress rows, with every other byte of the learner's roadmap kept.
 * Nothing in it needs an AI reviewer or a human decision, so it goes straight
 * through the same local checks an uploaded roadmap gets (direct descent,
 * protected blocks, active work, integrity) and is adopted.
 */
import type { StudyRecord, Roadmap } from "./model";
import {
  adoptReconciledRoadmap,
  reconcileRoadmap,
  roadmapAdoptionBusy,
} from "./roadmap-adoption";
import type { RoadmapReconciliationPayload } from "./roadmap-adoption-types";
import { prepareRoadmapExport } from "./roadmap-export";
import { reviewRoadmap } from "./roadmap-review";
import { buildTsTrackCandidate } from "./ts-track-candidate";

const RATIONALE =
  "Adds the TypeScript track the app ships, built locally from the current roadmap. PY, PE, the merge rules and all recorded progress are unchanged.";

/** The local stand-in for a reviewer: the app-built revision is the result. */
const CONFLICT_RATIONALE =
  "The app built the incoming revision from this exact local file, so the incoming row already carries the local row's state plus the TypeScript addition.";

const makeLocalReply =
  (r: Roadmap) => async (p: RoadmapReconciliationPayload) => {
    const review = await reviewRoadmap(r, p.local, p.candidate);
    return {
      requestId: p.requestId,
      localHash: p.localHash,
      candidateHash: p.candidateHash,
      canonical: p.candidate,
      definitions: [],
      mappings: [],
      completeScopes: [],
      decisions: review.changes
        .filter((c) => c.conflict)
        .map((c) => ({
          key: c.key,
          choice: "incoming" as const,
          rationale: CONFLICT_RATIONALE,
        })),
      rationale: RATIONALE,
    };
  };

/** Builds, checks and adopts the TS revision on `g`. The caller saves. */
export async function addTsTrack(
  g: StudyRecord,
  r: Roadmap,
  input: { tsPart: string; today: string },
) {
  const study = g.study,
    l = study.learner;
  if (r.tracks.TS) return;
  if (study.profile !== "live" || !l)
    throw Error(
      "Your study record is still loading. Reload the page and try again.",
    );
  if (roadmapAdoptionBusy(g))
    throw Error(
      "A question or review is still being prepared. Try again in a moment.",
    );
  const localReply = makeLocalReply(r);
  const local = (await prepareRoadmapExport(r, l, study.roadmapExport)).content;
  const candidate = await buildTsTrackCandidate({ local, ...input });
  const job = () =>
    study.roadmapReconciliations
      ?.filter(
        (j) =>
          j.payload.provider === "study-mode" &&
          j.payload.candidate === candidate,
      )
      .at(-1);
  await reconcileRoadmap(g, r, candidate, localReply, undefined, "study-mode");
  // A saved request for this same revision (from an earlier try) is reused.
  const saved = job();
  if (saved && ["error", "interrupted"].includes(saved.state))
    await reconcileRoadmap(g, r, candidate, localReply, saved.id, "study-mode");
  const ready = job();
  if (ready?.state !== "ready")
    throw Error(ready?.error ?? "The TypeScript track could not be prepared.");
  await adoptReconciledRoadmap(g, r, ready.id);
}
