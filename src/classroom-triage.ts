/**
 * Pure helpers that connect the tutor intake and the classroom to the study
 * map: which topics a class can teach, which topic a scheduled question
 * belongs to, and whether a topic should be taught first.
 * Nothing here reads or writes the learner's record.
 */
import type {
  ClassroomTopic,
  DeckRecord,
  RatingRecord,
  TopicProfile,
} from "./classroom-types";
import type { Contract, Roadmap, StudyRecord } from "./model";
import { studyTrackProgress, tsTrackProgress } from "./study-progress";
import { contractTrack, roadmapTracks, type TrackId } from "./tracks";

const DESCRIPTION_LIMIT = 300;
/** How many untaught TypeScript topics a class can be taken for at once. */
const TS_TOPIC_LIMIT = 3;

const clip = (text: string) =>
  text.length > DESCRIPTION_LIMIT ? text.slice(0, DESCRIPTION_LIMIT) : text;

type Progress = ReturnType<typeof studyTrackProgress>;

function buildTopic(
  roadmap: Roadmap,
  track: TrackId,
  topic: Progress["topics"][number],
  depth: number,
): ClassroomTopic {
  const scopes = new Map(
    roadmap.tracks[track]?.objectives.map((o) => [o.id, o.scope]),
  );
  return {
    track,
    id: topic.id,
    name: topic.name,
    depth,
    objectives: topic.checkpoints.map((c) => ({
      id: c.id,
      description: clip(scopes.get(c.id) || c.id),
    })),
  };
}

/** A TS topic with the objectives that need `depth`. */
function buildTsTopic(
  roadmap: Roadmap,
  topic: ReturnType<typeof tsTrackProgress>["topics"][number],
  depth: number,
): ClassroomTopic {
  const cells = new Map(
    roadmap.tracks.TS?.objectives.map((o) => [o.id, o.cells]),
  );
  const needed = topic.objectives.filter(
    (o) => (cells.get(o.id)?.[depth - 1] ?? "—") !== "—",
  );
  return {
    track: "TS",
    id: topic.id,
    name: topic.name,
    depth,
    objectives: (needed.length ? needed : topic.objectives).map((o) => ({
      id: o.id,
      description: clip(o.scope || o.id),
    })),
  };
}

/** The current tier's topics for each track, in map order. TypeScript, taught
 * topic by topic, contributes its first three untaught topics. */
export function classroomTopics(
  roadmap: Roadmap,
  study: StudyRecord["study"],
): ClassroomTopic[] {
  const out: ClassroomTopic[] = [];
  for (const track of roadmapTracks(roadmap)) {
    if (track === "TS") {
      const untaught = tsTrackProgress(roadmap, study).topics.filter(
        (t) => !t.taught,
      );
      for (const topic of untaught.slice(0, TS_TOPIC_LIMIT))
        out.push(
          buildTsTopic(
            roadmap,
            topic,
            topic.d1.passed === topic.d1.total ? 2 : 1,
          ),
        );
      continue;
    }
    const progress = studyTrackProgress(roadmap, study, track);
    for (const topic of progress.topics)
      out.push(buildTopic(roadmap, track, topic, progress.tier));
  }
  return out;
}

/** The topic a scheduled contract's first objective belongs to. */
export function contractTopic(
  roadmap: Roadmap,
  study: StudyRecord["study"],
  contract: Contract,
): ClassroomTopic | undefined {
  const first = contract.objectiveIds[0];
  const topicId = first?.split(":")[1]?.split(".")[0];
  if (!topicId) return undefined;
  const track = contractTrack(contract);
  if (!roadmapTracks(roadmap).includes(track)) return undefined;
  if (track === "TS") {
    const topic = tsTrackProgress(roadmap, study).topics.find(
      (t) => t.id === topicId,
    );
    return topic ? buildTsTopic(roadmap, topic, contract.depth) : undefined;
  }
  const progress = studyTrackProgress(roadmap, study, track, contract.depth);
  const topic = progress.topics.find((t) => t.id === topicId);
  return topic ? buildTopic(roadmap, track, topic, contract.depth) : undefined;
}

/** Whether a topic is taught before it is tested: a TypeScript topic that is
 * not yet taught. */
export function isTeachFirst(
  roadmap: Roadmap,
  study: StudyRecord["study"],
  topic: Pick<ClassroomTopic, "track" | "id">,
): boolean {
  if (topic.track !== "TS") return false;
  const found = tsTrackProgress(roadmap, study).topics.find(
    (t) => t.id === topic.id,
  );
  return !!found && !found.taught;
}

/** A topic whose profile says level 0 or 1 (or, with no profile, whose legacy
 * rating is "New to me" or "Fuzzy") is taught before its question, unless its
 * class is finished. A teach-first topic (an untaught TypeScript topic) is
 * taught first unless the learner's profile says level 3. */
export function needsClassFirst(
  rating: RatingRecord | undefined,
  deck: DeckRecord | undefined,
  profile?: TopicProfile,
  teachFirst = false,
): boolean {
  if (deck?.finishedAt) return false;
  if (teachFirst && profile?.level !== 3) return true;
  const low = profile
    ? profile.level <= 1
    : !!rating && (rating.rating === 0 || rating.rating === 1);
  return low;
}
