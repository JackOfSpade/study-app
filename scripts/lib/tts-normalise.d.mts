/** Characters that must never reach the voice. */
export const RAW_CODE_CHARACTERS: RegExp;
/** `text` with code characters replaced by short spoken forms. */
export function normaliseForSpeech(text: string): string;
