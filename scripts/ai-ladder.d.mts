export interface LadderSetting {
  /** Absent for `production`, which runs the app's own task profile. */
  model?: string;
  effort?: string;
  /** `production`: the app's own task profile. */
  production?: true;
  /** The second stage's model and effort (`model:effort+model:effort`). */
  review?: { model: string; effort: string };
  /** `model:effort`, or `model:effort+model:effort`. */
  setting: string;
}
export interface LadderCase {
  id: string;
  operation: string;
  payload: Record<string, unknown>;
}
export interface LadderResultRow {
  v: 1;
  at: string;
  runId: string;
  caseId: string;
  operation: string;
  setting: string;
  /** payload.kind, when the case has one. */
  kind?: string;
  rep: number;
  outcome: string;
  /** Present when the arm ran with --stream. */
  stream?: true;
  answers: unknown[];
  attempts: number;
  corrections: number;
  costUsd: number | null;
  durationMs: number | null;
  firstTextMs: number | null;
  /** Efforts the calls actually ran at. */
  effort: string[];
  model: string[];
}
export interface LadderSummaryEntry {
  operation: string;
  setting: string;
  n: number;
  validRate: number;
  firstTryRate: number;
  meanCostUsd: number | null;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  p50FirstTextMs: number | null;
  p95FirstTextMs: number | null;
}
/** `model:effort`, refusing anything production never offers (e.g. `max`). */
export function parseSetting(value: unknown): LadderSetting;
export function parseSettings(settings: unknown): LadderSetting[];
export function defaultOut(name: unknown): string;
/** Why a directory is a bad place to keep a run, or null when it is fine. */
export function unsafeOutReason(out: string): string | null;
export function assertSafeOut(
  out: unknown,
  options?: { ephemeral?: boolean },
): void;
/** Each operation's payload policy fields, as the app sends them now. */
export const CURRENT_PAYLOAD_POLICIES: Readonly<
  Record<string, Record<string, unknown>>
>;
/** The payload with every policy it carries replaced by the current one. */
export function withCurrentPolicies(
  operation: string,
  payload: Record<string, unknown>,
): Record<string, unknown>;
export function readCaseFile(file: string): LadderCase[];
/** A replay-sample directory: one case per live call, in file-name order. */
export function readReplayCases(directory: string): LadderCase[];
export function readCases(target: unknown): LadderCase[];
export function readLadderRows(out: string): Record<string, unknown>[];
/** Runs every case under every setting, one fresh gateway per arm. */
export function runLadder(options?: {
  cases?: LadderCase[];
  settings?: unknown;
  reps?: number;
  out?: string;
  parallel?: number;
  gatewayFactory?: (options: {
    profileFor: (
      operation: string,
      payload: unknown,
    ) => Record<string, unknown>;
    usageLog: (row: Record<string, unknown>) => void;
  }) => {
    run(
      operation: string,
      payload: unknown,
      options?: { attachments?: unknown[]; onText?: (text: string) => void },
    ): Promise<unknown>;
  };
  only?: unknown;
  ephemeral?: boolean;
  /** Stream each reply as the live bridge does, so firstTextMs is measured. */
  stream?: boolean;
  name?: string;
  runId?: string;
  now?: () => number;
  log?: (message: string) => void;
}): Promise<{
  runId: string;
  out: string;
  resultsFile: string;
  rows: LadderResultRow[];
}>;
export interface LadderRejectedRow {
  v: 1;
  at: string;
  runId: string;
  caseId: string;
  operation: string;
  setting: string;
  kind?: string;
  rep: number;
  attempt: number;
  reason: string;
  text: string | null;
}
/** Every rejected reply of a run (<run>/rejected.jsonl), unreadable lines skipped. */
export function readRejectedRows(out: string): LadderRejectedRow[];
/** True median (mean of the two middle values for an even count), or null. */
export function median(values: unknown[]): number | null;
/** Nearest-rank percentile over the measured values, or null when none. */
export function percentile(values: unknown[], p: number): number | null;
/** Per operation × setting: reliability, retry-inclusive cost and speed. */
export function summarizeLadder(rows: unknown): LadderSummaryEntry[];
/** The settings per operation, cheapest mean cost first (unknown cost last). */
export function cheapestFirst(
  summary: unknown,
): { operation: string; settings: string[] }[];
export function formatSummary(summary: LadderSummaryEntry[]): string;
export function parseArgs(argv: string[]): {
  _: string[];
  [flag: string]: unknown;
};
