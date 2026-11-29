/**
 * Pictures of learner drawings (docs/BOARD.md, "Stored data"). A drawing is
 * rendered to a PNG, stored in the browser's own `study-drawings` database by
 * sha256 and referenced from the message by `Message.drawingImage`. The bytes
 * never enter the save, a saved request or a payload; the bridge request
 * attaches them beside the payload. Nothing here throws: a missing DOM, a
 * failed render or an unavailable database yields `undefined`.
 */
import type { BoardElement } from "../scripts/lib/board-schema.mjs";
import { boardMarkup, boardSvg } from "./board-figure";
import type { Encounter, Message, StudyRecord, StudyState } from "./model";

export type DrawingImageRef = NonNullable<Message["drawingImage"]>;

export interface RenderedDrawing {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}
export interface StoredDrawingImage extends DrawingImageRef {
  bytes: Uint8Array;
  savedAt: number;
}

/** The canvas is 960 x 600 units, drawn at 1.25. */
const WIDTH = 1200;
const HEIGHT = 750;
const LOAD_TIMEOUT_MS = 10_000;
const DB_NAME = "study-drawings";
const STORE = "images";

/** The app's dark-theme values (src/style.css :root) for the variables the
 * board's classes read; a standalone svg has no page to inherit them from. */
const THEME =
  "svg{--bg:#11151d;--panel:#1a202b;--line:#303a4a;--ink:#e1e7f0;" +
  "--muted:#a0adbf;--accent:#8bb8f2;--editor:#141b25;--danger:#ec9b82;" +
  "--board-bg:#1a202b}";
const BACKGROUND = "#1a202b";
/** The app's font stack (src/style.css :root). board.css sets the board to
 * `font-family: inherit`, which a standalone picture has nothing to inherit
 * from, so the picture names the stack itself, on a more specific selector. */
const FONT =
  "system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
/** After the board's css: a picture has a fixed size and no frame. */
const FIXED =
  `svg.board-svg{width:${WIDTH}px;height:${HEIGHT}px;border:0;` +
  `border-radius:0;font-family:${FONT}}`;

/** The latest `max` pictures referenced by human messages, newest last, each
 * picture once (at its latest message). Pure. */
export function pictureRefs(
  messages: readonly Pick<Message, "kind" | "drawingImage">[] | undefined,
  max = 3,
): DrawingImageRef[] {
  const out: DrawingImageRef[] = [];
  if (!Array.isArray(messages) || max < 1) return out;
  const seen = new Set<string>();
  for (let i = messages.length - 1; i >= 0 && out.length < max; i--) {
    const m = messages[i];
    const ref = m?.kind === "human" ? m.drawingImage : undefined;
    if (!ref || typeof ref.sha256 !== "string" || seen.has(ref.sha256))
      continue;
    seen.add(ref.sha256);
    out.push(ref);
  }
  return out.reverse();
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const hasDom = () =>
  typeof document !== "undefined" &&
  typeof Image !== "undefined" &&
  typeof URL !== "undefined" &&
  typeof Blob !== "undefined";

/** The drawing composition as one standalone, styled svg document. */
async function standaloneSvg(elements: readonly BoardElement[]) {
  const css = (await import("./board.css?inline")).default;
  const markup = boardMarkup(
    boardSvg(elements, { uid: "raster", title: "Learner drawing" }),
  );
  const open = markup.indexOf(">");
  if (!markup.startsWith("<svg") || open < 0)
    throw new Error("unexpected board markup");
  const root =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"` +
    markup.slice(4, open + 1);
  return (
    root +
    `<style>${THEME}${css}${FIXED}</style>` +
    `<rect x="0" y="0" width="960" height="600" fill="${BACKGROUND}"/>` +
    markup.slice(open + 1)
  );
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(
      () => reject(new Error("picture load timed out")),
      LOAD_TIMEOUT_MS,
    );
    image.onload = () => {
      clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      clearTimeout(timer);
      reject(new Error("picture failed to load"));
    };
    image.src = url;
  });
}

/** Renders the composition to PNG bytes, or undefined (no DOM, any failure). */
export async function renderDrawingPng(
  elements: readonly BoardElement[],
): Promise<RenderedDrawing | undefined> {
  if (!hasDom()) return undefined;
  let url: string | undefined;
  try {
    const svg = await standaloneSvg(elements);
    url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(image, 0, 0, WIDTH, HEIGHT);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!blob) return undefined;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return bytes.length ? { bytes, width: WIDTH, height: HEIGHT } : undefined;
  } catch {
    return undefined;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

function openDatabase(): Promise<IDBDatabase | undefined> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(undefined);
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE))
          open.result.createObjectStore(STORE, { keyPath: "sha256" });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(undefined);
      open.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** Stores a picture by its sha256; false when it could not be stored. */
export async function putDrawingImage(
  image: DrawingImageRef & { bytes: Uint8Array },
): Promise<boolean> {
  const db = await openDatabase();
  if (!db) return false;
  try {
    const record: StoredDrawingImage = {
      sha256: image.sha256,
      mediaType: image.mediaType,
      width: image.width,
      height: image.height,
      bytes: image.bytes,
      savedAt: Date.now(),
    };
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** The stored picture, or undefined when missing or storage is unavailable. */
export async function getDrawingImage(
  sha256: string,
): Promise<StoredDrawingImage | undefined> {
  const db = await openDatabase();
  if (!db) return undefined;
  try {
    return await new Promise<StoredDrawingImage | undefined>((resolve) => {
      const request = db
        .transaction(STORE, "readonly")
        .objectStore(STORE)
        .get(sha256);
      request.onsuccess = () => {
        const found = request.result as StoredDrawingImage | undefined;
        resolve(found?.bytes instanceof Uint8Array ? found : undefined);
      };
      request.onerror = () => resolve(undefined);
    });
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/** The pictures of the latest `max` drawings among `messages`, read from this
 * browser's store, ready to travel beside a request. A picture missing here
 * (another device, cleared site data, pruned) is skipped: the message's text
 * description still reaches the model. */
export async function drawingAttachments(
  messages: readonly Pick<Message, "kind" | "drawingImage">[] | undefined,
  max = 3,
): Promise<{ sha256: string; mediaType: "image/png"; data: string }[]> {
  const out: { sha256: string; mediaType: "image/png"; data: string }[] = [];
  for (const ref of pictureRefs(messages, max)) {
    const stored = await getDrawingImage(ref.sha256);
    if (stored)
      out.push({
        sha256: ref.sha256,
        mediaType: "image/png",
        data: bytesToBase64(stored.bytes),
      });
  }
  return out;
}

/** A just-stored picture is kept however it is referenced, so a prune that
 * runs while a message is still being sent cannot remove its picture. */
export const PICTURE_GRACE_MS = 10 * 60_000;

type PictureEncounter = Pick<Encounter, "id" | "state" | "tutor"> &
  Partial<Pick<Encounter, "tutorRequests">>;

/** The pictures the record still needs: those of drawings in a question that
 * is still open, whose assessment has not been applied, or that still has a
 * tutor request waiting or to resend. A finished, assessed question needs
 * none: its conversation shows drawings from their saved elements, and a
 * later model request on it reads their text descriptions. Pure. */
export function picturesInUse(
  record: Pick<StudyRecord, "encounters"> & {
    study: Pick<StudyState, "archives" | "assessments">;
  },
): Set<string> {
  const unsettled = new Set(
    record.study.assessments
      .filter((a) => a.status !== "applied")
      .map((a) => a.encounter),
  );
  const keep = new Set<string>();
  const seen = new Set<PictureEncounter>();
  for (const e of [
    ...Object.values(record.encounters),
    ...record.study.archives,
  ] as PictureEncounter[]) {
    if (seen.has(e)) continue;
    seen.add(e);
    const needed =
      e.state !== "consumed" ||
      unsettled.has(e.id) ||
      (e.tutorRequests ?? []).some(
        (j) => j.state === "pending" || j.state === "interrupted",
      );
    if (!needed) continue;
    for (const m of e.tutor)
      if (m.kind === "human" && typeof m.drawingImage?.sha256 === "string")
        keep.add(m.drawingImage.sha256);
  }
  return keep;
}

/** Deletes every stored picture the record no longer needs, except ones saved
 * within the grace period. Returns how many were deleted; never throws. */
export async function prunePictures(
  keep: ReadonlySet<string>,
  now = Date.now(),
): Promise<number> {
  const db = await openDatabase();
  if (!db) return 0;
  try {
    return await new Promise<number>((resolve) => {
      let deleted = 0;
      const tx = db.transaction(STORE, "readwrite");
      const cursor = tx.objectStore(STORE).openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        const value = at.value as Partial<StoredDrawingImage>;
        const fresh =
          typeof value.savedAt === "number" &&
          now - value.savedAt < PICTURE_GRACE_MS;
        if (!fresh && !keep.has(String(at.key))) {
          at.delete();
          deleted++;
        }
        at.continue();
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onerror = () => resolve(0);
      tx.onabort = () => resolve(0);
    });
  } catch {
    return 0;
  } finally {
    db.close();
  }
}
