/**
 * Cheat sheets: asks the relay for a short reference for one topic (or a
 * milestone's topics), validates it, and keeps it in the classroom database.
 * Nothing here is evidence and nothing here touches the learner's record
 * (docs/LEARNING_PATH.md, "Cheat sheets").
 */
import {
  CHEAT_SHEET_POLICY,
  normalizeCheatSheet,
} from "../scripts/lib/cheat-sheet-schema.mjs";
import type { CheatSheet } from "../scripts/lib/cheat-sheet-schema.mjs";
import type { AttemptRecord } from "./attempt-record";
import type { bridgeRequest } from "./bridge-client";
import { topicKey } from "./classroom-types";
import type { ClassroomTopic, SheetRecord } from "./classroom-types";

export interface CheatSheetMilestone {
  topics: ClassroomTopic[];
}

export interface CheatSheetStore {
  sheet(key: string): Promise<SheetRecord | undefined>;
  putSheet(record: SheetRecord): Promise<void>;
}

export interface CheatSheetHost {
  request: typeof bridgeRequest;
  store: CheatSheetStore;
  capabilities(): string[];
  log(type: string, data?: unknown): void;
  /** The curriculum text of a track, sent as scope. */
  curriculum?(track: string): string;
  now?(): string;
}

const MAX_POINTS = 8;
const topicOf = (t: ClassroomTopic) => ({
  track: t.track,
  id: t.id,
  name: t.name,
  depth: t.depth,
  objectives: t.objectives.map((o) => ({
    id: o.id,
    description: o.description,
  })),
});

/** The storage key of a topic sheet, or of a milestone sheet. */
export function sheetKey(
  topic: ClassroomTopic,
  milestone?: CheatSheetMilestone,
): string {
  return milestone
    ? `milestone:${topicKey(topic)}:${milestone.topics.length}`
    : topicKey(topic);
}

/** The `cheat-sheet` request payload. */
export function cheatSheetPayload(
  requestId: string,
  topic: ClassroomTopic,
  curriculum: string,
  attemptRecord?: AttemptRecord,
  milestone?: CheatSheetMilestone,
) {
  return {
    requestId,
    topic: topicOf(topic),
    curriculum,
    cheatSheetPolicy: CHEAT_SHEET_POLICY,
    ...(attemptRecord
      ? {
          attemptRecord: {
            ...attemptRecord,
            solid: attemptRecord.solid.slice(0, MAX_POINTS),
            improving: attemptRecord.improving.slice(0, MAX_POINTS),
            stuck: attemptRecord.stuck.slice(0, MAX_POINTS),
          },
        }
      : {}),
    ...(milestone
      ? { milestone: { topics: milestone.topics.map(topicOf) } }
      : {}),
  };
}

export function createCheatSheets(host: CheatSheetHost) {
  const now = host.now ?? (() => new Date().toISOString());
  const inFlight = new Map<string, Promise<CheatSheet | undefined>>();
  let counter = 0;

  async function fetchSheet(
    key: string,
    topic: ClassroomTopic,
    attemptRecord?: AttemptRecord,
    milestone?: CheatSheetMilestone,
  ): Promise<CheatSheet | undefined> {
    if (!host.capabilities().includes("cheat-sheet")) return undefined;
    const requestId = `cheat-sheet-${Date.now().toString(36)}-${++counter}`;
    try {
      const payload = cheatSheetPayload(
        requestId,
        topic,
        host.curriculum?.(topic.track) ?? "",
        attemptRecord,
        milestone,
      );
      const reply = await host.request("cheat-sheet", payload);
      const { sheet } = normalizeCheatSheet(reply, payload);
      await host.store.putSheet({ key, topic, sheet, at: now() });
      return sheet;
    } catch (error) {
      host.log("cheat-sheet-failed", String(error));
      return undefined;
    }
  }

  function request(
    key: string,
    topic: ClassroomTopic,
    attemptRecord?: AttemptRecord,
    milestone?: CheatSheetMilestone,
  ) {
    const running = inFlight.get(key);
    if (running) return running;
    const promise = fetchSheet(key, topic, attemptRecord, milestone).finally(
      () => inFlight.delete(key),
    );
    inFlight.set(key, promise);
    return promise;
  }

  return {
    /** The stored sheet for a key, if there is one. */
    async get(key: string): Promise<CheatSheet | undefined> {
      return (await host.store.sheet(key))?.sheet;
    },
    /** The stored sheet, or one requested once and stored. */
    async ensure(
      topic: ClassroomTopic,
      attemptRecord?: AttemptRecord,
      milestone?: CheatSheetMilestone,
    ): Promise<CheatSheet | undefined> {
      const key = sheetKey(topic, milestone);
      const stored = await host.store.sheet(key);
      if (stored) return stored.sheet;
      return request(key, topic, attemptRecord, milestone);
    },
    /** Requests a new sheet even when one is stored; keeps the old one when
     * the request fails. */
    async refresh(
      topic: ClassroomTopic,
      attemptRecord?: AttemptRecord,
      milestone?: CheatSheetMilestone,
    ): Promise<CheatSheet | undefined> {
      const key = sheetKey(topic, milestone);
      return (
        (await request(key, topic, attemptRecord, milestone)) ??
        (await host.store.sheet(key))?.sheet
      );
    },
  };
}

export type CheatSheets = ReturnType<typeof createCheatSheets>;
