/**
 * The classroom database: decks and self-ratings, in a store of their own
 * apart from the learner's saved record. Nothing here is evidence and nothing
 * here is ever part of the save. Rows are checked on read and fail closed: an
 * invalid row reads as missing and is left in place, never thrown on.
 */
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import {
  PICTURE_ID,
  PICTURE_TYPES,
  TOPIC_KEY,
} from "../scripts/lib/classroom-schema.mjs";
import {
  isRating,
  type CheckVerdict,
  type ClassroomTopic,
  type DeckRecord,
  type MethodsRecord,
  type NoteRecord,
  type NoteTurn,
  type Rating,
  type RatingRecord,
  type SheetRecord,
  type TopicProfile,
} from "./classroom-types";
import { normalizeSheet } from "../scripts/lib/cheat-sheet-schema.mjs";
import { PLAN_LIMITS } from "../scripts/lib/path-plan.mjs";
import type { LearnerStyle } from "../scripts/lib/path-plan.mjs";
import { cleanProfile } from "./classroom-intake";
import { isRecord } from "./records";
import { ALL_TRACKS } from "./tracks";

export const CLASSROOM_DB = "study-classroom";
const DECKS = "decks",
  RATINGS = "ratings",
  NOTES = "notes",
  METHODS = "methods",
  SHEETS = "sheets",
  LEARNER = "learner",
  DETOURS = "detours",
  PICTURES = "pictures";

type ValidateDeck = (deck: unknown) => ClassroomDeck | undefined;

const STATES: readonly DeckRecord["state"][] = ["pending", "ready", "failed"];
const VERDICTS: readonly CheckVerdict[] = [
  "right",
  "partly",
  "not-yet",
  "skipped",
];
const TRACKS: readonly string[] = ALL_TRACKS;

const str = (v: unknown, max: number, min = 0): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max;
const count = (v: unknown, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

const LIMITS = { key: 200, text: 600, objectives: 200, checks: 500 };

/** The default deck check: an object with v === 1 and a `slides` array. The
 * player passes the real normaliser. */
function defaultValidateDeck(deck: unknown): ClassroomDeck | undefined {
  if (!isRecord(deck) || deck.v !== 1 || !Array.isArray(deck.slides))
    return undefined;
  return deck as unknown as ClassroomDeck;
}

function validTopic(value: unknown): ClassroomTopic | undefined {
  if (!isRecord(value)) return undefined;
  const { track, id, name, depth, objectives } = value;
  if (
    typeof track !== "string" ||
    !TRACKS.includes(track) ||
    !str(id, LIMITS.key, 1) ||
    !str(name, LIMITS.text) ||
    !count(depth, 1000) ||
    !Array.isArray(objectives) ||
    objectives.length > LIMITS.objectives
  )
    return undefined;
  const clean: ClassroomTopic["objectives"] = [];
  for (const o of objectives) {
    if (!isRecord(o) || !str(o.id, LIMITS.key, 1) || !str(o.description, 4000))
      return undefined;
    clean.push({ id: o.id, description: o.description });
  }
  return {
    track: track as ClassroomTopic["track"],
    id,
    name,
    depth,
    objectives: clean,
  };
}

/**
 * A clean copy of a stored deck record, or undefined when it is not one. A
 * ready record must hold a deck that `validateDeck` accepts, and the copy
 * carries what `validateDeck` returned.
 */
export function validDeckRecord(
  value: unknown,
  validateDeck: ValidateDeck = defaultValidateDeck,
): DeckRecord | undefined {
  if (!isRecord(value)) return undefined;
  const {
    key,
    topic,
    rating,
    requestId,
    state,
    error,
    deck,
    createdAt,
    slide,
    checks,
    finishedAt,
    methods,
    voiceId,
    voiceGender,
  } = value;
  const cleanMethods = methods === undefined ? undefined : methodList(methods);
  if (
    !str(key, LIMITS.key, 1) ||
    typeof state !== "string" ||
    !(STATES as readonly string[]).includes(state) ||
    cleanMethods === null ||
    !str(requestId, 300) ||
    (rating !== undefined && !isRating(rating)) ||
    (error !== undefined && !str(error, 1000)) ||
    !str(createdAt, 64, 1) ||
    !count(slide, 100_000) ||
    (finishedAt !== undefined && !str(finishedAt, 64, 1)) ||
    (voiceId !== undefined && !str(voiceId, 64, 1)) ||
    (voiceGender !== undefined && !str(voiceGender, 20, 1)) ||
    !isRecord(checks)
  )
    return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  const entries = Object.entries(checks);
  if (entries.length > LIMITS.checks) return undefined;
  const cleanChecks: Record<string, CheckVerdict> = {};
  for (const [k, v] of entries) {
    if (
      !str(k, LIMITS.key, 1) ||
      typeof v !== "string" ||
      !(VERDICTS as readonly string[]).includes(v)
    )
      return undefined;
    cleanChecks[k] = v as CheckVerdict;
  }
  let cleanDeck: ClassroomDeck | undefined;
  if (deck !== undefined || state === "ready") {
    if (deck === undefined) return undefined;
    try {
      cleanDeck = validateDeck(deck);
    } catch {
      return undefined;
    }
    if (!cleanDeck) return undefined;
  }
  return {
    key,
    topic: cleanTopic,
    ...(rating !== undefined ? { rating } : {}),
    requestId,
    state: state as DeckRecord["state"],
    ...(error !== undefined ? { error } : {}),
    ...(cleanDeck ? { deck: cleanDeck } : {}),
    createdAt,
    slide,
    checks: cleanChecks,
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(cleanMethods ? { methods: cleanMethods } : {}),
    ...(voiceId !== undefined ? { voiceId } : {}),
    ...(voiceGender !== undefined ? { voiceGender } : {}),
  };
}

/** A list of short method names, or null when it is not one. */
function methodList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const out: string[] = [];
  for (const entry of value) {
    if (!str(entry, 40, 1)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/** A clean copy of a stored method history, or undefined when it is not one. */
export function validMethodsRecord(value: unknown): MethodsRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, methods, at } = value;
  const clean = methodList(methods);
  if (!str(key, LIMITS.key, 1) || !clean || !str(at, 64, 1)) return undefined;
  return { key, methods: clean, at };
}

/** A clean copy of a stored cheat sheet, or undefined when it is not one. The
 * sheet is rebuilt by the sheet schema, so a row it rejects reads as missing. */
export function validSheetRecord(value: unknown): SheetRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, topic, sheet, at } = value;
  if (!str(key, LIMITS.key, 1) || !str(at, 64, 1)) return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  try {
    return { key, topic: cleanTopic, sheet: normalizeSheet(sheet), at };
  } catch {
    return undefined;
  }
}

/** A clean copy of a stored rating, or undefined when it is not one. */
export function validRatingRecord(value: unknown): RatingRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, rating, at } = value;
  if (!str(key, LIMITS.key, 1) || !isRating(rating) || !str(at, 64, 1))
    return undefined;
  return { key, rating, at };
}

/** A clean copy of a stored note, or undefined when it is not one. */
export function validNoteRecord(value: unknown): NoteRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, topic, conversation, profile, profileAt, state, error } = value;
  if (
    !str(key, LIMITS.key, 1) ||
    typeof state !== "string" ||
    !(STATES as readonly string[]).includes(state) ||
    (error !== undefined && !str(error, 1000)) ||
    (profileAt !== undefined && !str(profileAt, 64, 1)) ||
    !Array.isArray(conversation) ||
    conversation.length > 200
  )
    return undefined;
  const cleanTopic = validTopic(topic);
  if (!cleanTopic) return undefined;
  const turns: NoteTurn[] = [];
  for (const turn of conversation) {
    if (
      !isRecord(turn) ||
      (turn.role !== "learner" && turn.role !== "tutor") ||
      !str(turn.text, 2000, 1) ||
      !str(turn.at, 64, 1)
    )
      return undefined;
    turns.push({ role: turn.role, text: turn.text, at: turn.at });
  }
  let cleanProfileValue: TopicProfile | undefined;
  if (profile !== undefined) {
    cleanProfileValue = cleanProfile(profile);
    if (!cleanProfileValue) return undefined;
  }
  return {
    key,
    topic: cleanTopic,
    conversation: turns,
    ...(cleanProfileValue ? { profile: cleanProfileValue } : {}),
    ...(profileAt !== undefined ? { profileAt } : {}),
    state: state as NoteRecord["state"],
    ...(error !== undefined ? { error } : {}),
  };
}

/** The learner's background note (docs/LEARNING_PATH.md §9). */
export interface BackgroundRecord {
  key: "background";
  text: string;
  at: string;
}
/** How the learner learns, as the route planner last described it. */
export interface StyleRecord {
  key: "style";
  style: LearnerStyle;
  at: string;
}

/** One detour a class taught: from the class's topic to an earlier skill of
 * another path topic (docs/LEARNING_PATH.md §3). Append-only. */
export interface DetourRecord {
  key: string;
  from: string;
  to: string;
  skill: string;
  at: string;
}
/** A clean copy of a stored detour, or undefined. */
export function validDetourRecord(value: unknown): DetourRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { key, from, to, skill, at } = value;
  if (
    !str(key, LIMITS.key, 1) ||
    typeof from !== "string" ||
    !TOPIC_KEY.test(from) ||
    typeof to !== "string" ||
    !TOPIC_KEY.test(to) ||
    !str(skill, 200, 1) ||
    !str(at, 64, 1)
  )
    return undefined;
  return { key, from, to, skill, at };
}

/** A clean copy of a stored background note, or undefined. */
export function validBackgroundRecord(
  value: unknown,
): BackgroundRecord | undefined {
  if (!isRecord(value) || value.key !== "background") return undefined;
  const { text, at } = value;
  if (!str(text, PLAN_LIMITS.background, 1) || !str(at, 64, 1))
    return undefined;
  return { key: "background", text, at };
}
const textList = (v: unknown) =>
  Array.isArray(v) &&
  v.length <= PLAN_LIMITS.list.items &&
  v.every((x) => str(x, PLAN_LIMITS.list.text[1], 1))
    ? (v as string[])
    : undefined;
/** A clean copy of a stored learner description, or undefined. */
export function validStyleRecord(value: unknown): StyleRecord | undefined {
  if (!isRecord(value) || value.key !== "style" || !isRecord(value.style))
    return undefined;
  const { summary, works, struggles } = value.style;
  const w = textList(works),
    s = textList(struggles);
  if (
    !str(summary, PLAN_LIMITS.summary[1], 1) ||
    !w ||
    !s ||
    !str(value.at, 64, 1)
  )
    return undefined;
  return {
    key: "style",
    style: { summary, works: [...w], struggles: [...s] },
    at: value.at as string,
  };
}

/** The bytes of a class photo are kept at most this large. */
export const PICTURE_MAX_BYTES = 8 * 1024 * 1024;

/** One stored photo: the bytes of a picture a class asked for, kept apart
 * from the deck (the deck holds only the picture's id). */
export interface PictureRow {
  key: string;
  deckKey: string;
  mediaType: (typeof PICTURE_TYPES)[number];
  blob: Blob;
  bytes: number;
  createdAt: string;
}

/** A stored photo row, or undefined when it is not sound. */
export function validPictureRow(value: unknown): PictureRow | undefined {
  if (!isRecord(value)) return undefined;
  const { key, deckKey, mediaType, blob, bytes, createdAt } = value;
  if (
    typeof key !== "string" ||
    !PICTURE_ID.test(key) ||
    !str(deckKey, LIMITS.key, 1) ||
    typeof mediaType !== "string" ||
    !(PICTURE_TYPES as readonly string[]).includes(mediaType) ||
    typeof Blob === "undefined" ||
    !(blob instanceof Blob) ||
    !count(bytes, PICTURE_MAX_BYTES) ||
    bytes < 1 ||
    blob.size !== bytes ||
    blob.type !== mediaType ||
    !str(createdAt, 40, 1)
  )
    return undefined;
  return {
    key,
    deckKey,
    mediaType: mediaType as PictureRow["mediaType"],
    blob,
    bytes,
    createdAt,
  };
}

/** The current database: decks and ratings (version 1), notes (version 2),
 * the method history and cheat sheets (version 3), the learner's background
 * and description (version 4), the detour log (version 5), and class photos
 * (version 6). An upgrade only creates the stores that are missing, so every
 * earlier row is kept. */
function openDb(idb: Pick<IDBFactory, "open">) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open(CLASSROOM_DB, 6);
    let failed = false;
    const fail = (error: unknown) => {
      failed = true;
      reject(error);
    };
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [
        DECKS,
        RATINGS,
        NOTES,
        METHODS,
        SHEETS,
        LEARNER,
        DETOURS,
      ])
        if (!db.objectStoreNames.contains(name))
          db.createObjectStore(name, { keyPath: "key" });
      if (!db.objectStoreNames.contains(PICTURES)) {
        const store = db.createObjectStore(PICTURES, { keyPath: "key" });
        store?.createIndex?.("deckKey", "deckKey");
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A blocked open cannot be cancelled; close its eventual connection.
      if (failed) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () =>
      fail(req.error ?? Error("Could not open the classroom database"));
    req.onblocked = () =>
      fail(
        Error("Another browser tab is blocking the classroom database upgrade"),
      );
  });
}

/** Each instance owns its connection; rejected or closed connections are never cached. */
export function createClassroomStore(
  options: {
    factory?: () => Pick<IDBFactory, "open">;
    validateDeck?: ValidateDeck;
    now?: () => string;
  } = {},
) {
  const factory = options.factory ?? (() => indexedDB);
  const now = options.now ?? (() => new Date().toISOString());
  let opening: Promise<IDBDatabase> | undefined;
  function database() {
    if (opening) return opening;
    // Defer open so even a synchronous SecurityError can clear the assigned promise.
    const pending = Promise.resolve()
      .then(() => openDb(factory()))
      .then((db) => {
        const forget = () => {
          if (opening === pending) opening = undefined;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        return db;
      });
    opening = pending;
    void pending.catch(() => {
      if (opening === pending) opening = undefined;
    });
    return pending;
  }
  /** Runs one transaction and resolves with what `use` collected once the
   * transaction itself completes. */
  async function transact<T>(
    name: string,
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore, collect: (value: T) => void) => void,
    empty: T,
  ) {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(name, mode);
      let result = empty;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () =>
        reject(tx.error ?? Error("The classroom database transaction failed"));
      use(tx.objectStore(name), (value) => {
        result = value;
      });
    });
  }
  const getRow = (name: string, key: string) =>
    transact<unknown>(
      name,
      "readonly",
      (store, collect) => {
        const req = store.get(key);
        req.onsuccess = () => collect(req.result as unknown);
      },
      undefined,
    );
  /** Inline keys (keyPath) take no explicit key; a store without one does. */
  const putRow = (name: string, key: string, value: unknown) =>
    transact<void>(
      name,
      "readwrite",
      (store) => {
        if (store.keyPath === null || store.keyPath === undefined)
          store.put(value, key);
        else store.put(value);
      },
      undefined,
    );
  const deleteRow = (name: string, key: string) =>
    transact<void>(
      name,
      "readwrite",
      (store) => {
        store.delete(key);
      },
      undefined,
    );
  return {
    async rating(key: string): Promise<RatingRecord | undefined> {
      return validRatingRecord(await getRow(RATINGS, key));
    },
    /** Every sound rating by key; unsound rows are skipped and left in place. */
    async ratings(): Promise<Record<string, RatingRecord>> {
      const values = await transact<unknown[]>(
        RATINGS,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      const out: Record<string, RatingRecord> = {};
      for (const value of values) {
        const record = validRatingRecord(value);
        if (record) out[record.key] = record;
      }
      return out;
    },
    async setRating(key: string, rating: Rating): Promise<RatingRecord> {
      const record: RatingRecord = { key, rating, at: now() };
      await putRow(RATINGS, key, { ...record });
      return record;
    },
    async clearRating(key: string): Promise<void> {
      await deleteRow(RATINGS, key);
    },
    async deck(key: string): Promise<DeckRecord | undefined> {
      return validDeckRecord(await getRow(DECKS, key), options.validateDeck);
    },
    async putDeck(record: DeckRecord): Promise<void> {
      // Copied before the first await, so a later change cannot reach the write.
      const value = structuredClone(record);
      await putRow(DECKS, record.key, value);
    },
    /** Every sound note by key; unsound rows are skipped and left in place. */
    async notes(): Promise<Record<string, NoteRecord>> {
      const values = await transact<unknown[]>(
        NOTES,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      const out: Record<string, NoteRecord> = {};
      for (const value of values) {
        const record = validNoteRecord(value);
        if (record) out[record.key] = record;
      }
      return out;
    },
    async note(key: string): Promise<NoteRecord | undefined> {
      return validNoteRecord(await getRow(NOTES, key));
    },
    async putNote(record: NoteRecord): Promise<void> {
      const value = structuredClone(record);
      await putRow(NOTES, record.key, value);
    },
    async removeDeck(key: string): Promise<void> {
      await deleteRow(DECKS, key);
      await this.deletePicturesFor(key);
    },
    /** Keeps the bytes of one class photo. */
    async savePicture(
      id: string,
      deckKey: string,
      mediaType: PictureRow["mediaType"],
      blob: Blob,
    ): Promise<void> {
      const row: PictureRow = {
        key: id,
        deckKey,
        mediaType,
        blob,
        bytes: blob.size,
        createdAt: now(),
      };
      if (!validPictureRow(row)) throw Error("The picture is not valid.");
      await putRow(PICTURES, id, row);
    },
    /** The photos stored under these ids. A missing or unsound row is left
     * out and left in place. */
    async loadPictures(ids: string[]): Promise<Map<string, Blob>> {
      const out = new Map<string, Blob>();
      for (const id of new Set(ids)) {
        if (!PICTURE_ID.test(id)) continue;
        const row = validPictureRow(await getRow(PICTURES, id));
        if (row) out.set(id, row.blob);
      }
      return out;
    },
    /** Deletes one photo by id; a missing one is not an error. */
    async deletePicture(id: string): Promise<void> {
      if (PICTURE_ID.test(id)) await deleteRow(PICTURES, id);
    },
    /** Deletes the photos of a class, except the ids in `keep`. */
    async deletePicturesFor(
      deckKey: string,
      keep: Iterable<string> = [],
    ): Promise<void> {
      const kept = new Set(keep);
      const rows = await transact<unknown[]>(
        PICTURES,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      for (const row of rows)
        if (
          isRecord(row) &&
          row.deckKey === deckKey &&
          typeof row.key === "string" &&
          !kept.has(row.key)
        )
          await deleteRow(PICTURES, row.key);
    },
    /** Every teaching method used in decks generated for a topic, oldest
     * first. Empty when none is recorded. */
    async methodsTried(key: string): Promise<string[]> {
      return validMethodsRecord(await getRow(METHODS, key))?.methods ?? [];
    },
    /** Adds the methods of a newly generated deck to the topic's history. */
    async addMethodsTried(key: string, methods: string[]): Promise<string[]> {
      // Recency order: methods used again move behind the ones not used this
      // time, new methods follow them, and nothing repeats.
      const previous = await this.methodsTried(key);
      const used = new Set(methods);
      const merged = [
        ...previous.filter((m) => !used.has(m)),
        ...previous.filter((m) => used.has(m)),
        ...methods.filter(
          (m, i) => !previous.includes(m) && methods.indexOf(m) === i,
        ),
      ];
      const record: MethodsRecord = { key, methods: merged, at: now() };
      await putRow(METHODS, key, { ...record });
      return merged;
    },
    async sheet(key: string): Promise<SheetRecord | undefined> {
      return validSheetRecord(await getRow(SHEETS, key));
    },
    async putSheet(record: SheetRecord): Promise<void> {
      const value = structuredClone(record);
      await putRow(SHEETS, record.key, value);
    },
    /** Appends the detours one class taught. */
    async addDetours(
      from: string,
      detours: { topic: string; skill: string }[],
    ): Promise<DetourRecord[]> {
      const at = now();
      const rows = detours.map((d, i) => ({
        key: `${from}|${d.topic}|${at}|${i}`,
        from,
        to: d.topic,
        skill: d.skill,
        at,
      }));
      for (const row of rows) await putRow(DETOURS, row.key, { ...row });
      return rows;
    },
    /** Every recorded detour, oldest first; invalid rows read as missing. */
    async detours(): Promise<DetourRecord[]> {
      const rows = await transact<unknown[]>(
        DETOURS,
        "readonly",
        (store, collect) => {
          const req = store.getAll();
          req.onsuccess = () => collect(req.result as unknown[]);
        },
        [],
      );
      return rows
        .map(validDetourRecord)
        .filter((r): r is DetourRecord => !!r)
        .sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
    },
    async background(): Promise<BackgroundRecord | undefined> {
      return validBackgroundRecord(await getRow(LEARNER, "background"));
    },
    async putBackground(text: string): Promise<BackgroundRecord> {
      const record: BackgroundRecord = {
        key: "background",
        text: text.trim().slice(0, PLAN_LIMITS.background),
        at: now(),
      };
      await putRow(LEARNER, record.key, { ...record });
      return record;
    },
    async learnerStyle(): Promise<StyleRecord | undefined> {
      return validStyleRecord(await getRow(LEARNER, "style"));
    },
    async putLearnerStyle(style: LearnerStyle): Promise<StyleRecord> {
      const record: StyleRecord = {
        key: "style",
        style: structuredClone(style),
        at: now(),
      };
      await putRow(LEARNER, record.key, structuredClone(record));
      return record;
    },
  };
}

export type ClassroomStore = ReturnType<typeof createClassroomStore>;
