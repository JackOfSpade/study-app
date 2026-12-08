export type PictureMediaType = "image/jpeg" | "image/png" | "image/webp";

export interface DownloadedImage {
  mediaType: PictureMediaType;
  bytes: Buffer;
  width: number;
  height: number;
}
export interface PictureCandidate extends DownloadedImage {
  title: string;
  source: "web" | "commons";
  pageUrl: string;
  /** Commons only: "Author, Licence, via Wikimedia Commons". */
  credit?: string;
}
export interface WebImageLink {
  title: string;
  imageUrl: string;
  pageUrl: string;
  width: number;
  height: number;
}
export type ImageSearch = ((options: {
  objective?: string;
  queries?: readonly string[];
  signal?: AbortSignal;
}) => Promise<WebImageLink[]>) & {
  state?(at?: number): { blocked: boolean; keyRejected: boolean };
};
type FetchLike = typeof globalThis.fetch;

export const COMMONS_API_URL: string;
export const PARALLEL_MCP_URL: string;
export const PICTURE_USER_AGENT: string;
export const PARALLEL_KEYCHAIN_SERVICE: string;
export const MAX_CANDIDATES: number;
export const THUMB_WIDTH: number;
export const MAX_IMAGE_BYTES: number;
export const MAX_DIMENSION: number;
export const MAX_TOTAL_BYTES: number;
export const MAX_REDIRECTS: number;
export type HostLookup = (
  host: string,
  options: { all: true; verbatim?: boolean },
) => Promise<readonly { address: string; family?: number }[]>;
export function safeSlice(text: unknown, max: number): string;
export function isPublicAddress(address: unknown): boolean;
export function setDefaultLookup(fn: HostLookup): HostLookup;
export function capTotalBytes<T extends { bytes: Uint8Array }>(
  candidates: readonly T[],
  max?: number,
): T[];
export const COOLDOWN_MS: number;
export const IMAGE_TYPES: readonly PictureMediaType[];
export const WATERMARKED_HOSTS: readonly string[];

export function isWatermarkedSource(...urls: unknown[]): boolean;
export function usableShape(width: number, height: number): boolean;
export function isPublicHttpsUrl(value: unknown): boolean;
export function imageInfo(
  bytes: Uint8Array,
): { mediaType: PictureMediaType; width: number; height: number } | null;
export function downloadImage(
  fetchImpl: FetchLike,
  url: string,
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    lookup?: HostLookup;
  },
): Promise<DownloadedImage | null>;
export function commonsSearchUrl(
  query: string,
  options?: { limit?: number; width?: number },
): string;
export function candidatesFromCommons(body: unknown): {
  title: string;
  url: string;
  pageUrl: string;
  width: number;
  height: number;
  licence: string;
  author: string;
}[];
export function commonsCredit(item: {
  author?: string;
  licence: string;
}): string;
export function findCommonsImages(options?: {
  fetch?: FetchLike;
  query?: string;
  signal?: AbortSignal;
  count?: number;
  lookup?: HostLookup;
}): Promise<PictureCandidate[]>;
export function readParallelKey(options?: {
  execFile?: unknown;
}): Promise<string>;
export function isLimitSignal(reply?: {
  status?: number;
  text?: string;
}): boolean;
export function parseToolReply(text: unknown): {
  payload?: unknown;
  error?: string;
};
export function imagesFromPayload(payload: unknown): WebImageLink[];
export function createParallelImageSearch(options?: {
  fetch?: FetchLike;
  readKey?: () => Promise<string> | string;
  now?: () => number;
  timeoutMs?: number;
}): ImageSearch;
export function findWebImages(options?: {
  fetch?: FetchLike;
  searchImages?: ImageSearch;
  query?: string;
  shows?: string;
  signal?: AbortSignal;
  count?: number;
  lookup?: HostLookup;
}): Promise<PictureCandidate[]>;
export function findCandidates(options?: {
  fetch?: FetchLike;
  searchImages?: ImageSearch;
  query?: string;
  shows?: string;
  signal?: AbortSignal;
  count?: number;
  lookup?: HostLookup;
}): Promise<PictureCandidate[]>;
