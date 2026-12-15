/**
 * The live class's sound: the `LiveAudio` the speech queue (src/live-player.ts)
 * plays its clips through. Two audio elements take turns. While one plays a
 * sentence, the other loads the sentence after it, so the hand-over between
 * two sentences is a swap, not a load, and the tutor does not stall between
 * them. The player keeps all the books (what was heard, when a tag is
 * reached); this file only makes sound and tells the time of the clip
 * playing.
 */
import type { LiveAudio } from "./live-player";

export interface LiveAudioAdapter extends LiveAudio {
  play(url: string, at?: number): Promise<void>;
  setRate(rate: number): void;
  /** 0 to 1, kept across the two elements (a barge-in ducks to 0.2). */
  setVolume(volume: number): void;
  preload(url: string): void;
  /** Lets go of a clip that will not be played again: an element still
   * holding it is emptied (never the one sounding it), and an object URL is
   * revoked. With no `url`, every clip this adapter was ever given. */
  release(url?: string): void;
  /** Stops the sound and empties both elements. Object URLs are not revoked
   * here: whoever made the clips may still keep them (`release` revokes). */
  destroy(): void;
}

/** The part of an audio element the adapter uses. */
type Clip = Pick<
  HTMLAudioElement,
  | "src"
  | "currentTime"
  | "paused"
  | "play"
  | "pause"
  | "load"
  | "addEventListener"
  | "removeEventListener"
  | "removeAttribute"
> & {
  volume?: number;
  preload: string;
  playbackRate: number;
  defaultPlaybackRate: number;
  preservesPitch?: boolean;
};

const isObjectUrl = (url: string) => url.startsWith("blob:");

/** The part of an `AudioContext` that `resumeOnGesture` uses. */
export interface ResumableContext {
  readonly state: string;
  resume(): Promise<void>;
}

/** The part of a `document` that `resumeOnGesture` listens on. */
export interface GestureTarget {
  addEventListener(type: string, fn: () => void, options?: object): void;
  removeEventListener(type: string, fn: () => void, options?: object): void;
}

const GESTURES = ["pointerdown", "keydown", "touchend", "click"] as const;

/**
 * A browser keeps an `AudioContext` suspended until the user acts on the
 * page. This resumes it on the first gesture (and again on later ones while
 * it is still suspended), then stops listening once it runs. Returns a
 * function that stops listening at once.
 */
export function resumeOnGesture(
  context: ResumableContext,
  target: GestureTarget = document,
  onResumed?: () => void,
): () => void {
  const stop = () => {
    for (const type of GESTURES) target.removeEventListener(type, handler);
  };
  const handler = () => {
    if (context.state === "running") {
      stop();
      return;
    }
    context.resume().then(
      () => {
        if (context.state === "running") {
          stop();
          onResumed?.();
        }
      },
      // Refused: the next gesture tries again.
      () => {},
    );
  };
  for (const type of GESTURES) target.addEventListener(type, handler);
  return stop;
}

export function createLiveAudio(
  /** Makes one audio element (the tests hand in stand-ins). */
  makeElement: () => HTMLAudioElement = () => document.createElement("audio"),
  revoke: (url: string) => void = (url) => URL.revokeObjectURL(url),
): LiveAudioAdapter {
  const elements: Clip[] = [makeElement(), makeElement()];
  /** The url each element was last given (an element reports `src` resolved
   * against the page, so it cannot be compared with what was passed in). */
  const holds: (string | undefined)[] = [undefined, undefined];
  /** Where each element should start once it knows its clip's length. */
  const startAt: number[] = [0, 0];
  const given = new Set<string>();
  let active = 0;
  let rate = 1;
  let volume = 1;
  let ended: (() => void) | undefined;
  let destroyed = false;

  // A new source resets the pace to defaultPlaybackRate, so both are set, and
  // set again when the clip's metadata arrives.
  const applyRate = (el: Clip) => {
    try {
      el.volume = volume;
      el.defaultPlaybackRate = rate;
      el.playbackRate = rate;
      el.preservesPitch = true;
      (el as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    } catch {
      // Not ready yet: the next load applies it.
    }
  };

  const seek = (el: Clip, at: number) => {
    try {
      if (el.currentTime !== at) el.currentTime = at;
    } catch {
      // Before the metadata is in, some engines refuse: `onMeta` does it then.
    }
  };

  const listeners = elements.map((el, i) => {
    const onEnded = () => {
      // Only the clip being played ends a sentence; the other element is
      // only ever loading.
      if (!destroyed && i === active) ended?.();
    };
    const onMeta = () => {
      applyRate(el);
      if (startAt[i] > 0) seek(el, startAt[i]);
    };
    el.preload = "auto";
    el.addEventListener("ended", onEnded);
    el.addEventListener("loadedmetadata", onMeta);
    return { onEnded, onMeta };
  });

  const load = (i: number, url: string) => {
    const el = elements[i];
    holds[i] = url;
    startAt[i] = 0;
    if (isObjectUrl(url)) given.add(url);
    el.src = url;
    applyRate(el);
    el.load();
  };

  const empty = (i: number) => {
    const el = elements[i];
    holds[i] = undefined;
    startAt[i] = 0;
    try {
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch {
      // An element that never held a clip has nothing to let go of.
    }
  };

  return {
    play(url, at = 0) {
      if (destroyed) return Promise.reject(new Error("The class has closed."));
      const idle = 1 - active;
      if (holds[active] !== url) {
        // Another sentence: the element that has been loading it takes over.
        // One that was never preloaded is loaded on the resting element too,
        // so the sentence that just ended is not cut by the load.
        elements[active].pause();
        if (holds[idle] !== url) load(idle, url);
        active = idle;
      }
      const el = elements[active];
      const from = Number.isFinite(at) && at > 0 ? at : 0;
      startAt[active] = from;
      applyRate(el);
      seek(el, from);
      // A browser that refuses to start (no gesture yet, a broken clip)
      // rejects; the player then says the sentence without sound.
      return Promise.resolve(el.play());
    },
    pause() {
      elements[active].pause();
    },
    time() {
      const t = elements[active].currentTime;
      return Number.isFinite(t) ? t : 0;
    },
    onEnded(cb) {
      ended = cb;
    },
    setRate(next) {
      if (!(next > 0)) return;
      rate = next;
      for (const el of elements) applyRate(el);
    },
    setVolume(next) {
      if (!Number.isFinite(next)) return;
      volume = Math.min(1, Math.max(0, next));
      for (const el of elements) applyRate(el);
    },
    preload(url) {
      if (destroyed) return;
      const idle = 1 - active;
      // Already playing it, or already loading it.
      if (holds[active] === url || holds[idle] === url) return;
      load(idle, url);
    },
    release(url) {
      const urls = url === undefined ? [...given] : [url];
      for (const u of urls) {
        const idle = 1 - active;
        if (holds[idle] === u) empty(idle);
        // The element sounding a clip keeps it until the clip ends; a clip
        // it has finished or was stopped on is let go of.
        if (holds[active] === u && elements[active].paused) empty(active);
        if (given.delete(u)) revoke(u);
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      ended = undefined;
      elements.forEach((el, i) => {
        el.removeEventListener("ended", listeners[i].onEnded);
        el.removeEventListener("loadedmetadata", listeners[i].onMeta);
        empty(i);
      });
    },
  };
}
