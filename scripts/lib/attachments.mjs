import { createHash } from "node:crypto";
import { isRecord } from "./is-record.mjs";

/** How many pictures each operation accepts. A tutor turn reads the latest
 * drawings; an assessment reads every drawn answer it judges, up to six. */
const MAX_IMAGES = { tutor: 3, assess: 6 };
const MAX_BYTES = 1_500_000;
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const SHA256 = /^[0-9a-f]{64}$/;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MESSAGE_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const KEYS = ["data", "mediaType", "sha256"];

const refuse = (problem) => ({ images: [], problem });

/**
 * Checks the learner-drawing pictures sent beside a request. Returns the
 * images tied to the message that references each, or one short problem.
 */
export function validateAttachments(operation, payload, attachments) {
  if (attachments === undefined) return { images: [] };
  if (Array.isArray(attachments) && attachments.length === 0)
    return { images: [] };
  if (operation !== "tutor" && operation !== "assess")
    return refuse(
      "Pictures are only accepted with a tutor or assessment request.",
    );
  if (!Array.isArray(attachments))
    return refuse("The attachments must be a list.");
  const max = MAX_IMAGES[operation];
  if (attachments.length > max)
    return refuse(`At most ${max} pictures are accepted.`);
  // A tutor request carries the conversation as payload.messages; an
  // assessment carries it inside its frozen evidence packet.
  const listed =
    operation === "assess" ? payload?.packet?.tutor : payload?.messages;
  const messages = Array.isArray(listed) ? listed : [];
  const seen = new Set();
  const images = [];
  for (const item of attachments) {
    if (!isRecord(item) || Object.keys(item).sort().join() !== KEYS.join())
      return refuse("Each picture must carry only sha256, mediaType and data.");
    const { sha256, mediaType, data } = item;
    if (mediaType !== "image/png")
      return refuse("Only PNG pictures are accepted.");
    if (typeof sha256 !== "string" || !SHA256.test(sha256))
      return refuse("A picture's sha256 must be 64 lowercase hex digits.");
    if (
      typeof data !== "string" ||
      data.length === 0 ||
      data.length > Math.ceil(MAX_BYTES / 3) * 4 ||
      !BASE64.test(data)
    )
      return refuse("A picture's data must be base64.");
    const bytes = Buffer.from(data, "base64");
    if (bytes.length < 1 || bytes.length > MAX_BYTES)
      return refuse("A picture must be between 1 byte and 1,500,000 bytes.");
    if (
      bytes.length < PNG_SIGNATURE.length ||
      !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    )
      return refuse("A picture is not a PNG image.");
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      return refuse("A picture's sha256 does not match its data.");
    if (seen.has(sha256)) return refuse("A picture is attached twice.");
    seen.add(sha256);
    const message = messages.find(
      (m) =>
        isRecord(m) &&
        m.kind === "human" &&
        isRecord(m.drawingImage) &&
        m.drawingImage.sha256 === sha256,
    );
    if (!message) return refuse("A picture is not referenced by a message.");
    if (typeof message.id !== "string" || !MESSAGE_ID.test(message.id))
      return refuse("A picture's message has an invalid id.");
    images.push({ messageId: message.id, mediaType: "image/png", data });
  }
  return { images };
}

/** The text label that precedes one picture: a learner drawing is tied to its
 * message; any other picture (a photo candidate) carries its own label. */
function imageLabel(image) {
  return typeof image.label === "string"
    ? image.label
    : `Picture of the learner drawing in message ${image.messageId}: the board as they saw it, with their own marks on top.`;
}

/** The one stream-json user message written to the Claude CLI's stdin. */
export function userMessageLine(user, images = []) {
  const content = [{ type: "text", text: user }];
  for (const image of images) {
    content.push(
      { type: "text", text: imageLabel(image) },
      {
        type: "image",
        source: {
          type: "base64",
          media_type: image.mediaType ?? "image/png",
          data: image.data,
        },
      },
    );
  }
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}
