import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostLookup, ImageSearch } from "./lib/picture-search.mjs";

export interface PictureRequest {
  requestId: string;
  search: string;
  shows: string;
  alt: string;
  slide: {
    title: string;
    script: string;
    blocks: { index: number; text: string }[];
  };
}
/** Checks a request body; throws an HttpInputError (400) when it is not valid. */
export function pictureRequest(body: unknown): PictureRequest;
export function createPictureRoute(options?: {
  claude?: {
    enabled?(): boolean;
    run(
      operation: string,
      payload: unknown,
      options: { signal?: AbortSignal; attachments?: unknown[] },
    ): Promise<unknown>;
  };
  fetch?: typeof globalThis.fetch;
  searchImages?: ImageSearch;
  lookup?: HostLookup;
}): {
  route(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
};
