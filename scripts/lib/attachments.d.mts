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
/** The one stream-json user message line written to the Claude CLI. */
export function userMessageLine(
  user: string,
  images?: readonly ValidatedImage[],
): string;
