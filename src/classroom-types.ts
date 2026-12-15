/**
 * Types shared by the classroom's timing, store and voice modules. See
 * docs/CLASSROOM.md. Only types are taken from the deck schema.
 */
import type { ClassroomDeck } from "../scripts/lib/classroom-schema.mjs";
import type { CheatSheet } from "../scripts/lib/cheat-sheet-schema.mjs";
import type { TrackId } from "./tracks";
import type { QUICK_TRACK } from "./lesson-cards";

/** How well the learner says they know a topic. */
export type Rating = 0 | 1 | 2 | 3;

export const RATING_LABELS: Readonly<Record<Rating, string>> = {
  0: "New to me",
  1: "Fuzzy",
  2: "Can explain it",
  3: "Interview-ready",
};

export interface ClassroomTopic {
  track: TrackId | typeof QUICK_TRACK;
  id: string;
  name: string;
  depth: number;
  objectives: { id: string; description: string }[];
}

export const topicKey = (t: { track: string; id: string }) =>
  `${t.track}:${t.id}`;

/** Per-character timing from the voice: chars[i] is spoken from starts[i] to
 * ends[i], in seconds. */
export interface Alignment {
  chars: string[];
  starts: number[];
  ends: number[];
}

/** One spoken word. `charEnd` is exclusive; times are seconds. */
export interface SpokenWord {
  text: string;
  charStart: number;
  charEnd: number;
  start: number;
  end: number;
}

export type CheckVerdict = "right" | "partly" | "not-yet" | "skipped";

export interface DeckRecord {
  key: string;
  topic: ClassroomTopic;
  rating?: Rating;
  requestId: string;
  state: "pending" | "ready" | "failed";
  error?: string;
  deck?: ClassroomDeck;
  createdAt: string;
  slide: number;
  checks: Record<string, CheckVerdict>;
  finishedAt?: string;
  /** The teaching methods the deck declared; a deck saved before methods
   * existed has none. */
  methods?: string[];
  /** The voice this class is spoken in, drawn at random when the class is
   * written. A class saved before voices were drawn has none and takes one
   * when it next opens; with none the relay's default voice speaks. */
  voiceId?: string;
  /** That voice's gender: "female", "male" or "neutral". */
  voiceGender?: string;
}

/** Every teaching method used in decks generated for one topic, oldest first
 * and without repeats (the `methodsTried` of a follow-up class). */
export interface MethodsRecord {
  key: string;
  methods: string[];
  at: string;
}

/** A stored cheat sheet (src/cheat-sheet.ts). */
export interface SheetRecord {
  key: string;
  topic: ClassroomTopic;
  sheet: CheatSheet;
  at: string;
}

export interface RatingRecord {
  key: string;
  rating: Rating;
  at: string;
}

/** What the tutor made of the learner's note (the `topic-intake` reply). */
export interface TopicProfile {
  summary: string;
  level: Rating;
  knows: string[];
  /** Points the learner has demonstrated in class; not a mastery claim. */
  demonstrated?: string[];
  gaps: string[];
  misconceptions: string[];
  focus: string;
  followUp?: string;
}

/** One turn of the intake conversation. */
export interface NoteTurn {
  role: "learner" | "tutor";
  text: string;
  at: string;
}

/** The learner's free-text note about a topic and the profile read from it. */
export interface NoteRecord {
  key: string;
  topic: ClassroomTopic;
  conversation: NoteTurn[];
  profile?: TopicProfile;
  profileAt?: string;
  state: "pending" | "ready" | "failed";
  error?: string;
}

export function isRating(v: unknown): v is Rating {
  return v === 0 || v === 1 || v === 2 || v === 3;
}
