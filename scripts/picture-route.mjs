import { HttpInputError, readJsonBody } from "./http-json.mjs";
import { PICTURE_MARKS } from "./lib/ai-contracts.mjs";
import { CLASSROOM_PICTURE_POLICY } from "./lib/classroom-policy.mjs";
import { PHOTO_BLOCK_TEXT_MAX } from "./lib/classroom-schema.mjs";
import { isRecord } from "./lib/is-record.mjs";
import {
  MAX_CANDIDATES,
  capTotalBytes,
  safeSlice,
  createParallelImageSearch,
  findCandidates,
} from "./lib/picture-search.mjs";

const PATH = "/api/classroom/picture";
const BODY_LIMIT = 20_000;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const BODY_KEYS = ["requestId", "search", "shows", "alt", "slide"];
const SLIDE_KEYS = ["title", "script", "blocks"];
const BLOCK_KEYS = ["index", "text"];
// Control characters other than newline and tab never belong in a search or a prompt.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/u;

function send(res, status, body) {
  res.writeHead(status);
  res.end(JSON.stringify(body));
}

function text(value, name, max, { min = 1 } = {}) {
  if (
    typeof value !== "string" ||
    value.trim().length < min ||
    value.length > max ||
    CONTROL.test(value)
  )
    throw new HttpInputError(
      400,
      `${name} must be ${min === 0 ? "" : "non-empty "}plain text of at most ${max} characters.`,
    );
  return value;
}

function onlyKeys(value, keys, name) {
  if (!isRecord(value) || Object.keys(value).some((k) => !keys.includes(k)))
    throw new HttpInputError(400, `${name} has an unexpected shape.`);
}

/** The request body, checked: every string bounded like the deck's photo block. */
export function pictureRequest(body) {
  onlyKeys(body, BODY_KEYS, "The request");
  if (typeof body.requestId !== "string" || !REQUEST_ID.test(body.requestId))
    throw new HttpInputError(400, "requestId is invalid.");
  const slide = body.slide;
  onlyKeys(slide, SLIDE_KEYS, "slide");
  if (!Array.isArray(slide.blocks) || slide.blocks.length > 12)
    throw new HttpInputError(400, "slide.blocks must be a short list.");
  return {
    requestId: body.requestId,
    search: text(body.search, "search", 100).trim(),
    shows: text(body.shows, "shows", 400),
    alt: text(body.alt, "alt", 240),
    slide: {
      title: text(slide.title, "slide.title", 200, { min: 0 }),
      script: text(slide.script, "slide.script", 6000, { min: 0 }),
      blocks: slide.blocks.map((block) => {
        onlyKeys(block, BLOCK_KEYS, "A slide block");
        if (
          !Number.isInteger(block.index) ||
          block.index < 0 ||
          block.index > 99
        )
          throw new HttpInputError(400, "A slide block index is invalid.");
        return {
          index: block.index,
          text: text(block.text, "A slide block's text", PHOTO_BLOCK_TEXT_MAX, {
            min: 0,
          }),
        };
      }),
    },
  };
}

const sourceLabel = { web: "web search", commons: "Wikimedia Commons" };

/**
 * `POST /api/classroom/picture`: finds photo candidates for one slide, has
 * Claude choose among them (or none), and returns the chosen photo's bytes.
 * Only the deck's own search words leave the machine; the browser never
 * supplies candidate pictures. Replies:
 *   200 {picture: null, outcome: "no-candidates" | "none"}
 *   200 {picture: {mediaType, data (base64), width, height, description, credit?, source: "web"|"commons"}}
 *   400/405/413 {error}, 502/503 {error}; nothing at all when the client left.
 */
export function createPictureRoute({
  claude,
  fetch: fetchImpl = globalThis.fetch,
  searchImages = createParallelImageSearch({ fetch: fetchImpl }),
  lookup,
} = {}) {
  return {
    async route(req, res) {
      const path = (req.url ?? "").split("?")[0];
      if (path !== PATH) return false;
      if (req.method !== "POST") {
        send(res, 405, { error: "Method not allowed" });
        return true;
      }
      const cancel = new AbortController();
      res.on?.("close", () => {
        if (!res.writableEnded) cancel.abort();
      });
      try {
        const job = pictureRequest(await readJsonBody(req, BODY_LIMIT));
        if (!claude?.enabled?.()) {
          send(res, 503, { error: "AI gateway not configured" });
          return true;
        }
        const found = await findCandidates({
          fetch: fetchImpl,
          searchImages,
          query: job.search,
          shows: job.shows,
          signal: cancel.signal,
          count: MAX_CANDIDATES,
          lookup,
        });
        if (cancel.signal.aborted) return true;
        if (found.length === 0) {
          send(res, 200, { picture: null, outcome: "no-candidates" });
          return true;
        }
        const candidates = capTotalBytes(found.slice(0, MAX_CANDIDATES));
        const answer = await claude.run(
          "classroom-picture",
          {
            requestId: job.requestId,
            picturePolicy: CLASSROOM_PICTURE_POLICY,
            slide: job.slide,
            shows: job.shows,
            alt: job.alt,
            candidates: candidates.map((item, i) => ({
              number: i + 1,
              title: item.title.slice(0, 200),
              source: item.source,
              width: item.width,
              height: item.height,
            })),
          },
          {
            signal: cancel.signal,
            attachments: candidates.map((item, i) => ({
              label: `Candidate image ${i + 1}: ${item.title.slice(0, 200) || "untitled"} (${sourceLabel[item.source]})`,
              mediaType: item.mediaType,
              data: item.bytes.toString("base64"),
            })),
          },
        );
        if (res.writableEnded || res.destroyed || cancel.signal.aborted)
          return true;
        const choice = answer?.choice;
        if (
          !Number.isInteger(choice) ||
          choice < 0 ||
          choice > candidates.length
        )
          throw new Error("The picture choice was not valid");
        // The pick's own screen of the chosen candidate must clear it: a
        // missing entry, or a watermark, person or product mark, is no photo.
        const screened = Array.isArray(answer.screen)
          ? answer.screen[choice - 1]
          : undefined;
        const cleared =
          isRecord(screened) &&
          screened.number === choice &&
          PICTURE_MARKS.every((mark) => screened[mark] === false);
        if (choice === 0 || !cleared) {
          send(res, 200, { picture: null, outcome: "none" });
          return true;
        }
        const chosen = candidates[choice - 1];
        send(res, 200, {
          picture: {
            mediaType: chosen.mediaType,
            data: chosen.bytes.toString("base64"),
            width: chosen.width,
            height: chosen.height,
            description: safeSlice(answer.description, 400),
            ...(chosen.credit ? { credit: chosen.credit } : {}),
            source: chosen.source,
          },
        });
      } catch (error) {
        if (res.writableEnded || res.destroyed || cancel.signal.aborted)
          return true;
        if (error instanceof HttpInputError)
          send(res, error.status, { error: error.message });
        else {
          console.error("Picture request failed:", error?.code ?? error?.name);
          send(res, 502, { error: "The photo could not be chosen" });
        }
      }
      return true;
    },
  };
}
