/** How the learner learns, as the planner last described it. */
export interface LearnerStyle {
  summary: string;
  works: string[];
  struggles: string[];
}

export interface PlanAnswer {
  requestId: string;
  order: string[];
  testFirst: string[];
  learner: LearnerStyle;
  change: string;
  rationale: string;
}

export declare const PLAN_LIMITS: {
  readonly change: readonly [number, number];
  readonly summary: readonly [number, number];
  readonly list: {
    readonly items: number;
    readonly text: readonly [number, number];
  };
  readonly rationale: readonly [number, number];
  readonly background: number;
};

export declare const PLAN_POLICY: string;

/** Checks a route against the request's topics; throws with the reason. */
export declare function checkRouteOrder(
  order: unknown,
  payload: unknown,
): string[];

/** Validates a whole plan-path answer against its request. */
export declare function normalizePlanAnswer(
  answer: unknown,
  payload: unknown,
): PlanAnswer;
