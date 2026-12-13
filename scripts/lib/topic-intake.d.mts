export interface TopicProfile {
  summary: string;
  level: 0 | 1 | 2 | 3;
  knows: string[];
  /** Class evidence, separate from the learner's own claims; not mastery. */
  demonstrated: string[];
  gaps: string[];
  misconceptions: string[];
  focus: string;
  followUp?: string;
}

export interface TopicIntakeAnswer {
  requestId: string;
  profile: TopicProfile;
}

export declare const INTAKE_LIMITS: {
  readonly summary: readonly [number, number];
  readonly levels: readonly number[];
  readonly knows: {
    readonly items: number;
    readonly text: readonly [number, number];
  };
  readonly gaps: {
    readonly items: number;
    readonly text: readonly [number, number];
  };
  readonly misconceptions: {
    readonly items: number;
    readonly text: readonly [number, number];
  };
  demonstrated: {
    readonly items: number;
    readonly text: readonly [number, number];
  };
  readonly focus: readonly [number, number];
  readonly followUp: readonly [number, number];
  readonly conversation: readonly [number, number];
  readonly conversationText: readonly [number, number];
  readonly checks: number;
  readonly questions: number;
  readonly question: number;
  readonly learnerWords: number;
};

/** Rebuilds a topic profile field by field against the request it answers.
 * Throws with a reason the model can act on. */
export declare function normalizeTopicProfile(
  value: unknown,
  payload: unknown,
): TopicProfile;

/** Validates a whole topic-intake answer, {requestId, profile}. */
export declare function normalizeIntakeAnswer(
  answer: unknown,
  payload: unknown,
): TopicIntakeAnswer;
