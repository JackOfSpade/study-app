/**
 * Which voice a class is spoken in. Every newly written class gets a voice of
 * its own, drawn at random by the relay from the ElevenLabs voice library the
 * way Interview Helper draws an interviewer's (docs/CLASSROOM.md, "Voice"),
 * and keeps it for as long as it fits the choice made in Settings.
 */

/** The Settings choice: which voices the tutor may have. */
export type VoiceChoice = "any" | "female" | "male";

export const VOICE_CHOICES: readonly VoiceChoice[] = ["any", "female", "male"];

/** A voice the relay drew. */
export interface DrawnVoice {
  voiceId: string;
  gender: "female" | "male" | "neutral";
}

/** The saved choice; a save without one, or with anything else, means any. */
export function voiceChoice(value: unknown): VoiceChoice {
  return value === "female" || value === "male" ? value : "any";
}

/** True when a class may keep the voice it has: it has one, and the choice is
 * any or the voice's own gender. A class saved before voices were drawn has
 * none and takes one when it next opens. */
export function keepsVoice(
  voice: { voiceId?: string; voiceGender?: string },
  choice: VoiceChoice,
): boolean {
  return !!voice.voiceId && (choice === "any" || voice.voiceGender === choice);
}
