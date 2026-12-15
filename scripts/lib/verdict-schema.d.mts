export type VerdictValue = "right" | "partly" | "wrong" | "ask";

export interface VerdictElement {
  id: string;
  met: boolean;
  evidence: string;
}

export interface Verdict {
  verdict: VerdictValue;
  elements: VerdictElement[];
  /** For the tutor to teach from (at most 240 characters), never shown raw. */
  reasonForTutor: string;
  /** Only with verdict "ask". */
  askBack?: string;
  /** Only on a challenge re-grade. */
  changed?: boolean;
  misjudgedElement?: string;
  /** What the normalizer corrected. */
  notes: string[];
}

export declare const VERDICT_VALUES: readonly VerdictValue[];
export declare const VERDICT_LIMITS: Readonly<{
  elements: number;
  evidence: number;
  reason: number;
  askBack: number;
  claim: number;
}>;
export declare function derivedVerdict(
  elements: { met: boolean }[],
): "right" | "partly" | "wrong";
export declare function normalizeVerdict(
  answer: unknown,
  payload?: unknown,
): Verdict;
