export interface ValidatedImage {
  messageId: string;
  mediaType: "image/png";
  data: string;
}
export interface AttachmentCheck {
  images: ValidatedImage[];
  problem?: string;
}
/** Checks a request's learner-drawing pictures against the messages that reference them. */
export function validateAttachments(
  operation: unknown,
  payload: unknown,
  attachments: unknown,
): AttachmentCheck;
/** A picture the server itself supplies, with the label that precedes it. */
export interface LabelledImage {
  label: string;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  data: string;
}
/** The one stream-json user message line written to the Claude CLI. */
export function userMessageLine(
  user: string,
  images?: readonly (ValidatedImage | LabelledImage)[],
): string;
