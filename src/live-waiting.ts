/**
 * What the tutor says while the learner has to wait (docs/CLASSROOM.md,
 * "Waiting lines"). A live class has no loading screen: the tutor gives a
 * believable excuse in character, and nothing else happens until the class is
 * ready. These are the one set of sentences the app writes for the tutor to
 * say; nothing here costs an AI call. They name no gender, and none speaks of
 * loading, generating or AI. A waiting line is never teaching: it is not
 * logged, not in the conversation and not part of what was heard of a reply.
 */

/** Said when a class is being prepared: each says it takes a few minutes. */
export const LIVE_PREPARING_LINES: readonly string[] = [
  "Give me a few minutes, would you? I want to mark up my notes for you before we start.",
  "Bear with me for a few minutes. My board pen has run dry and I need to dig out another one.",
  "I need a few minutes to put my notes in order. Get comfortable, and I'll start as soon as I'm ready.",
  "Give me a few minutes to try the examples myself first, so I don't fumble one in front of you.",
  "Hang on for a few minutes while I set the board out properly. Grab some water if you like.",
];

/** The one extra line of a preparation that runs past `LIVE_CHECK_IN_MS`. */
export const LIVE_CHECK_IN_LINES: readonly string[] = [
  "I'm still at it. Sorry, this is taking me longer than I said, so stay with me a bit more.",
  "Sorry to keep you. I'm not quite ready yet, but I haven't forgotten you.",
  "Nearly there, I hope. This one needs more work than I thought, so thank you for waiting.",
];

/** Said when the tutor's session has to be started again during a class. */
export const LIVE_RESTART_LINE =
  "Sorry, give me a second, I lost my place in my notes.";

/** How long a preparation may run before the tutor checks in, once. */
export const LIVE_CHECK_IN_MS = 5 * 60_000;

/** One line of a pool. */
export const pickLine = (
  lines: readonly string[],
  random: () => number = Math.random,
): string => lines[Math.floor(random() * lines.length)] ?? lines[0];
