/**
 * The class microphone: opens the learner's microphone, feeds the speech
 * finder in `classroom-listen.ts`, and hands each spoken question over as a
 * small WAV. Nothing is stored; muted audio is not recorded, and the mic is
 * released (every track stopped, the audio context closed) on mute, on close
 * and when the page is hidden.
 */
import {
  createListener,
  downsample,
  encodePcm16,
  encodeWav,
} from "./classroom-listen";
import type { Utterance } from "./classroom-listen";

export interface MicEvents {
  /** Speech is confirmed: the learner is saying something. */
  onSpeechStart(): void;
  /** What was said, as audio ready for the transcribe route. */
  onUtterance(audio: Blob): void;
  /** The sound was too brief to be a question. */
  onShort(): void;
  /** Speech heard while muted (only with `monitorWhileMuted`). */
  onMutedSpeech(): void;
  /**
   * Optional, for streaming recognition: the utterance's audio while it is
   * spoken, as 16 kHz mono 16-bit PCM. The first piece comes right after
   * `onSpeechStart` and holds the audio kept from before it (the 300 ms
   * pre-roll and the onset); later pieces hold about 100 ms each. Silence
   * past the utterance's tail is not handed out. The last piece comes before
   * `onUtterance`, which still delivers the whole utterance. After
   * `onShort` the pieces already given belong to no utterance: whoever
   * forwards them must cancel. A mute, a stop or a hidden page ends the
   * pieces with no further event. Not called when the browser's audio runs
   * below 16 kHz; `onUtterance` is then the only audio.
   */
  onAudioChunk?(pcm: Int16Array): void;
}

export interface Mic {
  /** Opens the microphone; rejects when there is none or it is refused. */
  start(): Promise<void>;
  /** Releases the microphone completely. */
  stop(): void;
  /** Muted: the audio is not kept or sent. By default this releases the mic. */
  setMuted(muted: boolean): Promise<void> | void;
  /** True while the class audio is playing (a higher bar for speech). */
  setPlaying(playing: boolean): void;
  active(): boolean;
  /**
   * The text recognised so far for the utterance being spoken (streaming
   * recognition). Once it has been unchanged for 400 ms a 700 ms silence
   * ends the utterance instead of 1200 ms; see `endOfSpeechWaitMs` in
   * `classroom-listen.ts`. Never calling it keeps 1200 ms.
   */
  notePartial?(text: string): void;
}

/** Makes a mic wired to these events. */
export type MicFactory = (events: MicEvents) => Mic;

export const MIC_RATE = 16_000;

interface ScriptNode {
  onaudioprocess: ((event: { inputBuffer: AudioBuffer }) => void) | null;
  connect(destination: unknown): unknown;
  disconnect(): void;
}

export interface MicDeps {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  createContext?: () => AudioContext;
  /** Keep listening locally while muted, only to show a hint. */
  monitorWhileMuted?: boolean;
}

export function createMic(events: MicEvents, deps: MicDeps = {}): Mic {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let node: ScriptNode | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let listener: ReturnType<typeof createListener> | undefined;
  let attempt = 0;
  let muted = false;
  let playing = false;

  const media = () =>
    deps.getUserMedia ??
    (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia
      ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
      : undefined);
  const makeContext =
    deps.createContext ??
    (() => {
      const Ctx =
        globalThis.AudioContext ??
        (globalThis as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctx) throw new Error("Audio is not supported in this browser.");
      return new Ctx();
    });

  function release() {
    attempt++;
    if (node) {
      node.onaudioprocess = null;
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    try {
      source?.disconnect();
    } catch {
      // Already disconnected.
    }
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (context && context.state !== "closed") void context.close();
    listener?.reset();
    node = undefined;
    source = undefined;
    stream = undefined;
    context = undefined;
    listener = undefined;
  }

  const toBlob = (u: Utterance) =>
    new Blob(
      [
        encodeWav(
          downsample(u.samples, u.sampleRate, MIC_RATE),
          Math.min(u.sampleRate, MIC_RATE),
        ) as BlobPart,
      ],
      { type: "audio/wav" },
    );

  async function open() {
    if (stream) return;
    const getUserMedia = media();
    if (!getUserMedia) throw new Error("The microphone is not available.");
    const mine = ++attempt;
    const got = await getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (mine !== attempt) {
      // Released while the browser was asking: do not keep the microphone.
      for (const track of got.getTracks()) track.stop();
      throw new Error("The microphone was released.");
    }
    try {
      const ctx = makeContext();
      const src = ctx.createMediaStreamSource(got);
      const proc = ctx.createScriptProcessor(
        4096,
        1,
        1,
      ) as unknown as ScriptNode;
      // Live pieces are resampled as they come; the samples that do not yet
      // fill a 16 kHz sample wait for the next piece.
      const rate = ctx.sampleRate;
      let rest = new Float32Array(0);
      const toPcm = (samples: Float32Array) => {
        if (rate === MIC_RATE) return encodePcm16(samples);
        const data = new Float32Array(rest.length + samples.length);
        data.set(rest);
        data.set(samples, rest.length);
        const ratio = rate / MIC_RATE;
        const used = Math.min(
          data.length,
          Math.floor(Math.floor(data.length / ratio) * ratio),
        );
        rest = data.slice(used);
        return encodePcm16(downsample(data.subarray(0, used), rate, MIC_RATE));
      };
      const live = createListener(ctx.sampleRate, {
        onStart: () => {
          rest = new Float32Array(0);
          events.onSpeechStart();
        },
        onUtterance: (u) => events.onUtterance(toBlob(u)),
        onShort: () => events.onShort(),
        onMutedSpeech: () => events.onMutedSpeech(),
        ...(events.onAudioChunk && rate >= MIC_RATE
          ? {
              onChunk: (samples: Float32Array) => {
                const pcm = toPcm(samples);
                if (pcm.length) events.onAudioChunk?.(pcm);
              },
            }
          : {}),
      });
      live.setMuted(muted);
      live.setEcho(playing);
      proc.onaudioprocess = (e) => {
        live.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      src.connect(proc as unknown as AudioNode);
      // A processor only runs while connected onward; its output is silent.
      proc.connect(ctx.destination);
      stream = got;
      context = ctx;
      source = src;
      node = proc;
      listener = live;
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
    } catch (error) {
      for (const track of got.getTracks()) track.stop();
      throw error;
    }
  }

  return {
    async start() {
      // Starting means listening: a mute from before no longer applies.
      muted = false;
      listener?.setMuted(false);
      await open();
    },
    stop: release,
    async setMuted(next) {
      muted = next;
      if (next && !deps.monitorWhileMuted) {
        release();
        return;
      }
      if (!next && !stream) await open();
      listener?.setMuted(next);
    },
    setPlaying(on) {
      playing = on;
      listener?.setEcho(on);
    },
    active: () => stream !== undefined,
    notePartial(text) {
      listener?.notePartial(text);
    },
  };
}
