import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createLiveAudio } from "../src/live-audio";
import {
  LIVE_ANSWER_FAILED,
  LIVE_FAILED,
  LIVE_PLANNING,
  LIVE_PREPARING,
  LIVE_REPLACED,
  LIVE_REPLAY_STEP_SEC,
  LIVE_SEND_FAILED,
  LIVE_SLIDE_FAILED,
  LIVE_SLIDE_NEW,
  LIVE_SLIDE_NEW_MS,
  LIVE_SLIDE_PUT_AWAY,
  LIVE_SLIDE_READY,
  LIVE_SLIDE_READY_NOTE,
  LIVE_SLIDE_RECORDED,
  LIVE_SLIDE_STOP,
  LIVE_SLIDE_SKETCHING,
  LIVE_SLIDE_AFTER_CHECK,
  LIVE_STATUS,
  LIVE_TYPING_EVERY_MS,
  LIVE_USE_SLIDES,
  LIVE_VOICE_NOTICE_MS,
  LIVE_VOICE_OFF,
  LIVE_CANCEL_KEEPS,
  liveClock,
  mountLiveView,
} from "../src/live-view";
import type {
  LiveViewCallbacks,
  LiveViewExhibit,
  LiveViewState,
} from "../src/live-view";

// ---------------------------------------------------------------------------
// A small stand-in DOM: just what the view touches. No browser, no library.
// ---------------------------------------------------------------------------

class FakeText {
  parentNode: FakeEl | null = null;
  constructor(public text: string) {}
}

type Listener = (event: any) => void;

class FakeEl {
  tag: string;
  nodes: (FakeEl | FakeText)[] = [];
  parentNode: FakeEl | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Set<Listener>>();
  className = "";
  hidden = false;
  disabled = false;
  readOnly = false;
  value = "";
  tabIndex = 0;
  title = "";
  id = "";
  type = "";
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  /** The document's root: what is inside it is connected. */
  connected = false;
  scrolledIntoView = 0;
  style: Record<string, any> = {
    setProperty(name: string, value: string) {
      this[name] = value;
    },
  };

  constructor(tag = "div") {
    this.tag = tag.toLowerCase();
  }

  get children(): FakeEl[] {
    return this.nodes.filter((n): n is FakeEl => n instanceof FakeEl);
  }
  get textContent(): string {
    return this.nodes
      .map((n) => (n instanceof FakeText ? n.text : n.textContent))
      .join("");
  }
  set textContent(text: string) {
    for (const n of this.nodes) n.parentNode = null;
    this.nodes = [];
    if (text !== "") this.append(text);
  }
  get isConnected(): boolean {
    for (let el: FakeEl | null = this; el; el = el.parentNode)
      if (el.connected) return true;
    return false;
  }
  get classList() {
    const el = this;
    const names = () => el.className.split(/\s+/).filter(Boolean);
    return {
      contains: (name: string) => names().includes(name),
      add(name: string) {
        if (!names().includes(name))
          el.className = [...names(), name].join(" ");
      },
      remove(name: string) {
        el.className = names()
          .filter((n) => n !== name)
          .join(" ");
      },
      toggle(name: string, force?: boolean) {
        const on = force ?? !names().includes(name);
        if (on) this.add(name);
        else this.remove(name);
        return on;
      },
    };
  }

  private adopt(node: FakeEl | FakeText | string): FakeEl | FakeText {
    const n = typeof node === "string" ? new FakeText(node) : node;
    if (n instanceof FakeEl) n.remove();
    n.parentNode = this;
    return n;
  }
  append(...list: (FakeEl | FakeText | string)[]) {
    for (const node of list) this.nodes.push(this.adopt(node));
  }
  appendChild<T extends FakeEl>(node: T): T {
    this.append(node);
    return node;
  }
  insertBefore<T extends FakeEl>(node: T, before: FakeEl | null): T {
    const n = this.adopt(node);
    const at = before ? this.nodes.indexOf(before) : -1;
    if (at < 0) this.nodes.push(n);
    else this.nodes.splice(at, 0, n);
    return node;
  }
  replaceChildren(...list: (FakeEl | FakeText | string)[]) {
    for (const n of this.nodes) n.parentNode = null;
    this.nodes = [];
    this.append(...list);
  }
  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.nodes = parent.nodes.filter((n) => n !== this);
    this.parentNode = null;
    if (doc.activeElement === this || this.contains(doc.activeElement))
      doc.activeElement = doc.body;
  }
  contains(other: FakeEl | null): boolean {
    for (let el = other; el; el = el.parentNode) if (el === this) return true;
    return false;
  }
  setAttribute(name: string, value: string) {
    if (name === "class") this.className = String(value);
    else this.attrs.set(name, String(value));
  }
  getAttribute(name: string) {
    if (name === "class") return this.className || null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
  }
  addEventListener(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  /** Runs the listeners here and up the tree, as a bubbling event does. */
  dispatch(type: string, init: Record<string, unknown> = {}) {
    let stopped = false;
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      ...init,
    };
    for (let el: FakeEl | null = this; el && !stopped; el = el.parentNode)
      for (const fn of [...(el.listeners.get(type) ?? [])]) fn(event);
    return event;
  }
  click() {
    if (!this.disabled) this.dispatch("click");
  }
  focus() {
    doc.activeElement = this;
    this.dispatch("focusin");
  }
  closest(selector: string): FakeEl | null {
    const tags = selector.split(",").map((s) => s.trim());
    for (let el: FakeEl | null = this; el; el = el.parentNode)
      if (tags.includes(el.tag)) return el;
    return null;
  }
  scrollIntoView() {
    this.scrolledIntoView++;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 200, height: 20 };
  }
  setPointerCapture() {}
}

const doc = {
  body: new FakeEl("body"),
  documentElement: new FakeEl("html"),
  activeElement: null as FakeEl | null,
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  addEventListener() {},
  removeEventListener() {},
};

const walk = (el: FakeEl, out: FakeEl[] = []): FakeEl[] => {
  out.push(el);
  for (const c of el.children) walk(c, out);
  return out;
};
/** Whether the learner can see it: neither it nor anything around it is hidden. */
const visible = (el: FakeEl) => {
  for (let at: FakeEl | null = el; at; at = at.parentNode)
    if (at.hidden) return false;
  return true;
};
const hasClass = (el: FakeEl, name: string) =>
  el.className.split(/\s+/).includes(name);

// ---------------------------------------------------------------------------
// A mounted view with recorded callbacks
// ---------------------------------------------------------------------------

const exhibit = (id: string, text = id): LiveViewExhibit => ({
  id,
  title: `Title ${id}`,
  block: { kind: "prose", text } as LiveViewExhibit["block"],
});

const state = (over: Partial<LiveViewState> = {}): LiveViewState => ({
  phase: "teaching",
  title: "Queues",
  shown: [],
  transcript: [],
  covered: 2,
  points: 8,
  elapsedMs: 65_000,
  minutes: 12,
  voice: { on: true, available: true, name: "Ada" },
  mic: { muted: false, available: true, listening: true, hearing: false },
  rate: 1,
  ...over,
});

function mounted(over: Partial<LiveViewCallbacks> = {}) {
  const previous = (globalThis as any).document;
  (globalThis as any).document = doc;
  doc.activeElement = null;
  const calls: [string, ...unknown[]][] = [];
  const note =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const callbacks: LiveViewCallbacks = {
    onSay: note("say"),
    onAnswer: note("answer"),
    onPause: note("pause"),
    onResume: note("resume"),
    onToggleVoice: note("voice"),
    onToggleMic: note("mic"),
    onRate: note("rate"),
    onClose: note("close"),
    onCancel: note("cancel"),
    onRetry: note("retry"),
    onReplay: note("replay"),
    onSeek: note("seek"),
    onInterrupt: note("interrupt"),
    onStopSlide: note("stop"),
    onPutAway: note("putAway"),
    ...over,
  };
  const mounts: { id: string; destroyed: boolean }[] = [];
  const audioCalls: string[] = [];
  const container = new FakeEl();
  container.connected = true;
  const view = mountLiveView(container as any, callbacks, {
    reducedMotion: () => true,
    audio: {
      play: () => undefined,
      pause: () => void audioCalls.push("pause"),
      time: () => 0,
      onEnded() {},
      destroy: () => void audioCalls.push("destroy"),
    },
    mountExhibit(body, shown) {
      const record = { id: shown.id, destroyed: false };
      mounts.push(record);
      const el = new FakeEl("div");
      el.className = "drawn";
      el.textContent = (shown.block as { text?: string }).text ?? "";
      (body as unknown as FakeEl).appendChild(el);
      return {
        destroy() {
          record.destroyed = true;
        },
      };
    },
  });
  const root = container.children[0];
  const all = () => walk(root);
  const byClass = (name: string) => all().filter((e) => hasClass(e, name));
  const one = (name: string) => {
    const found = byClass(name);
    assert.equal(found.length > 0, true, `no .${name}`);
    return found[0];
  };
  const byLabel = (label: string) =>
    all().find((e) => e.getAttribute("aria-label") === label);
  const buttons = () => all().filter((e) => e.tag === "button" && visible(e));
  const button = (text: string) =>
    buttons().find((b) => b.textContent === text);
  const key = (k: string, target: FakeEl = root, init = {}) =>
    target.dispatch("keydown", { key: k, ...init });
  return {
    view,
    root,
    container,
    calls,
    mounts,
    audioCalls,
    all,
    byClass,
    one,
    byLabel,
    buttons,
    button,
    key,
    composer: () => all().find((e) => e.id === "live-message")!,
    restore() {
      view.destroy();
      (globalThis as any).document = previous;
    },
  };
}

type Mounted = ReturnType<typeof mounted>;
const withView = (
  run: (m: Mounted) => void | Promise<void>,
  over?: Partial<LiveViewCallbacks>,
) => {
  return async () => {
    const m = mounted(over);
    try {
      await run(m);
    } finally {
      m.restore();
    }
  };
};

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

const WAIT_LINE = "Give me a few minutes while I sort my notes.";

test(
  "preparing is the class screen with the tutor's line and Cancel: no heading, bar, steps or clock",
  withView((m) => {
    const line = {
      phase: "preparing" as const,
      title: "Queues",
      waiting: { text: WAIT_LINE, spoken: true },
    };
    m.view.render(state(line));
    assert.equal(m.one("classroom-main").hidden, false);
    assert.equal(m.one("live-screen").hidden, true);
    // Never drawn on the stage: the speaking mark says the tutor is talking.
    assert.equal(m.byClass("live-caption").length, 0);
    assert.equal(visible(m.one("classroom-speaking")), true);
    assert.equal(
      m.one("classroom-stage").textContent.includes(WAIT_LINE),
      false,
    );
    assert.equal(hasClass(m.root, "is-preparing"), true);
    // Nothing that reads like something loading, or like a video.
    for (const gone of ["generation-steps", "generation-bar"])
      assert.equal(m.byClass(gone).length, 0, gone);
    assert.doesNotMatch(m.root.textContent, /Preparing|Elapsed|loading/i);
    for (const hidden of [
      "classroom-play",
      "classroom-time",
      "live-interrupt",
      "classroom-status",
      "classroom-speed",
    ])
      assert.equal(visible(m.one(hidden)), false, hidden);
    // There is nothing to type into, and the microphone is off.
    assert.equal(visible(m.composer()), false);
    assert.equal(visible(m.one("classroom-mic")), false);
    // A screen reader hears the line, which is in no conversation.
    assert.equal(m.one("classroom-sr").textContent, WAIT_LINE);
    // Space does nothing: there is nothing to pause.
    m.key(" ");
    m.key("m");
    assert.deepEqual(m.calls, []);
    const cancel = m.button("Cancel")!;
    assert.equal(visible(cancel), true);
    cancel.click();
    cancel.click();
    assert.deepEqual(m.calls, [["cancel"]], "one press is enough");
    // Once the line is over the speaking mark goes with it.
    m.view.render(state({ ...line, waiting: undefined }));
    assert.equal(visible(m.one("classroom-speaking")), false);
  }),
);

test(
  "a waiting line that cannot be heard is a tutor message in the conversation, display only",
  withView((m) => {
    m.view.render(
      state({
        phase: "preparing",
        waiting: { text: WAIT_LINE, spoken: false },
        voice: { on: false, available: false },
      }),
    );
    assert.equal(m.byClass("live-caption").length, 0);
    assert.equal(visible(m.one("classroom-speaking")), false);
    const turns = m.byClass("classroom-turn");
    assert.equal(turns.length, 1);
    assert.match(turns[0].textContent, /Your tutor/);
    assert.ok(turns[0].textContent.includes(WAIT_LINE));
    assert.equal(visible(m.one("classroom-side")), true, "the panel is open");
    // Nothing can be typed while the class is prepared.
    assert.equal(m.composer().disabled, true);
    m.view.render(state({ phase: "listening" }));
    assert.equal(m.byClass("classroom-turn").length, 0, "never kept");
  }),
);

test(
  "a regenerated class's preparing screen is the loading screen with progress and Cancel",
  withView((m) => {
    m.view.render(
      state({
        phase: "preparing",
        title: "Queues",
        elapsedMs: 65_000,
        progress: { lines: [] },
      }),
    );
    assert.equal(m.one("live-screen").hidden, false);
    assert.equal(m.one("classroom-main").hidden, true);
    assert.ok(
      m
        .byClass("classroom-title")
        .some((e) => e.textContent === LIVE_PREPARING),
    );
    assert.equal(m.one("generation-planning").textContent, LIVE_PLANNING);
    assert.equal(m.byClass("generation-bar").length, 1);
    m.view.render(
      state({
        phase: "preparing",
        elapsedMs: 65_000,
        progress: { lines: ["Reading your notes", "Planning point 1"] },
      }),
    );
    const items = m.byClass("generation-steps")[0].children;
    assert.equal(items.length, 2);
    assert.equal(items[1].className, "active");
    assert.equal(m.one("generation-elapsed").textContent, "Elapsed 1:05");
    m.button("Cancel")!.click();
    assert.deepEqual(m.calls, [["cancel"]]);
    assert.equal(m.byClass("live-caption").length, 0);
  }),
);

test(
  "a class has no caption element and no captions toggle, and C does nothing",
  withView((m) => {
    m.view.render(state({ phase: "teaching" }));
    for (const gone of [
      "live-caption",
      "live-caption-heard",
      "live-caption-rest",
      "live-captions-toggle",
    ])
      assert.equal(m.byClass(gone).length, 0, gone);
    assert.doesNotMatch(m.root.textContent, /captions?/i);
    m.key("c");
    assert.deepEqual(m.calls, []);
  }),
);

test(
  "while a waiting line covers the handshake there is no joining or thinking line",
  withView((m) => {
    const waiting = { text: WAIT_LINE, spoken: true };
    for (const phase of ["connecting", "thinking"] as const) {
      m.view.render(state({ phase, waiting }));
      assert.equal(visible(m.one("classroom-status")), false, phase);
      m.view.render(state({ phase }));
      assert.equal(m.one("classroom-status").textContent, LIVE_STATUS[phase]);
    }
    const cancel = m.button("Cancel");
    assert.equal(!!cancel && visible(cancel), false);
  }),
);

test(
  "a voice that fails mid-class is said on screen until it sounds again",
  withView((m) => {
    const notice = m.one("classroom-notice");
    m.view.render(state());
    assert.equal(notice.hidden, true);
    const failed = { on: true, available: true, failed: true };
    m.view.render(state({ voice: failed }));
    assert.equal(notice.hidden, false);
    assert.equal(notice.textContent, LIVE_VOICE_OFF);
    assert.equal(m.one("classroom-speaking").hidden, true);
    assert.equal(m.one("classroom-mute").disabled, false, "still usable");
    m.view.render(state({ voice: failed }));
    assert.equal(notice.hidden, false, "it stays");
    m.view.render(state());
    assert.equal(notice.hidden, true);
    m.view.render(state({ voice: failed }));
    assert.equal(notice.hidden, false, "a second failure says so again");
  }),
);

test(
  "Space in an empty message box resumes a paused class",
  withView((m) => {
    m.view.render(state({ phase: "paused" }));
    const box = m.composer();
    box.focus();
    const space = box.dispatch("keydown", { key: " " });
    assert.equal(space.defaultPrevented, true);
    assert.deepEqual(m.calls.at(-1), ["resume"]);
    // With something typed, Space types a space.
    const calls = m.calls.length;
    box.value = "wait";
    assert.equal(box.dispatch("keydown", { key: " " }).defaultPrevented, false);
    // While teaching, the box keeps its space too: nothing is paused by it.
    box.value = "";
    m.view.render(state({ phase: "teaching" }));
    assert.equal(box.dispatch("keydown", { key: " " }).defaultPrevented, false);
    assert.equal(m.calls.length, calls);
  }),
);

test(
  "failed shows the error with Retry and Close",
  withView((m) => {
    m.view.render(state({ phase: "failed", error: "The bridge is down." }));
    const text = m.one("classroom-message-text");
    assert.equal(text.textContent, "The bridge is down.");
    assert.equal(text.getAttribute("role"), "alert");
    m.button("Retry")!.click();
    m.button("Close")!.click();
    assert.deepEqual(m.calls, [["retry"], ["close"]]);
    assert.equal(m.button("Cancel"), undefined);
    m.view.render(state({ phase: "failed" }));
    assert.equal(m.one("classroom-message-text").textContent, LIVE_FAILED);
  }),
);

test(
  "a class that failed before it began offers the slide class when there is one",
  withView((m) => {
    let slides = 0;
    m.view.render(state({ phase: "failed" }));
    assert.equal(m.button(LIVE_USE_SLIDES), undefined);
    m.restore();
    const n = mounted({ onSlides: () => void slides++ });
    try {
      n.view.render(state({ phase: "failed", slides: true }));
      n.button(LIVE_USE_SLIDES)!.click();
      assert.equal(slides, 1);
      assert.ok(n.button("Retry"), "Retry stays beside it");
      // Only on the failed screen.
      n.view.render(state({ phase: "finished", slides: true }));
      assert.equal(n.button(LIVE_USE_SLIDES), undefined);
    } finally {
      n.restore();
    }
  }),
);

test("typing in the message box or the answer box tells the class, at most every two seconds", () => {
  let typed = 0;
  const m = mounted({ onTyping: () => void typed++ });
  const realNow = Date.now;
  let at = 1_000_000;
  Date.now = () => at;
  try {
    m.view.render(
      state({
        phase: "check",
        check: { id: "c1", kind: "short", prompt: "What is at the front?" },
      }),
    );
    const box = m.composer();
    box.value = "W";
    box.dispatch("input");
    assert.equal(typed, 1);
    box.value = "Wh";
    box.dispatch("input");
    at += LIVE_TYPING_EVERY_MS - 1;
    box.dispatch("input");
    assert.equal(typed, 1, "not on every key");
    at += 1;
    box.dispatch("input");
    assert.equal(typed, 2);
    // The answer box of an open check counts the same.
    const answer = m.all().find((e) => e.tag === "textarea" && e !== box)!;
    at += LIVE_TYPING_EVERY_MS;
    answer.value = "Sev";
    answer.dispatch("input");
    assert.equal(typed, 3);
  } finally {
    Date.now = realNow;
    m.restore();
  }
});

test(
  "finished says what was covered and offers the recording only when there is one",
  withView((m) => {
    m.view.render(state({ phase: "finished", covered: 7, elapsedMs: 601_000 }));
    assert.equal(
      m.one("classroom-message-text").textContent,
      "You covered 7 of 8 points in 10:01.",
    );
    assert.equal(m.button("Watch it again"), undefined);
    m.view.render(state({ phase: "finished", covered: 7, canReplay: true }));
    m.button("Watch it again")!.click();
    assert.deepEqual(m.calls, [["replay"]]);
    assert.equal(m.button("Retry"), undefined);
  }),
);

test(
  "a class that another one replaced says so and can only be closed",
  withView((m) => {
    m.view.render(state({ phase: "replaced" }));
    assert.equal(m.one("classroom-message-text").textContent, LIVE_REPLACED);
    assert.deepEqual(
      m
        .buttons()
        .map((b) => b.textContent || b.getAttribute("aria-label"))
        .sort(),
      ["Close", "Close class"],
    );
  }),
);

test(
  "each phase of a class shows its own status and controls",
  withView((m) => {
    const status = () => m.one("classroom-status");
    const play = () => m.one("classroom-play");
    const stop = () => m.one("live-interrupt");

    m.view.render(state({ phase: "connecting" }));
    assert.equal(m.one("classroom-main").hidden, false);
    assert.equal(m.one("live-screen").hidden, true);
    assert.equal(status().textContent, LIVE_STATUS.connecting);
    assert.equal(play().disabled, true);
    assert.equal(stop().disabled, true);
    assert.equal(m.composer().disabled, false, "typing is always possible");

    m.view.render(state({ phase: "teaching" }));
    assert.equal(status().hidden, true);
    assert.equal(play().getAttribute("aria-label"), "Pause (Space)");
    assert.equal(stop().disabled, false);
    assert.equal(m.one("classroom-speaking").hidden, false);
    assert.equal(m.one("classroom-progress").textContent, "2 of 8 points");
    // The time so far only: a live class has no length.
    assert.equal(m.one("classroom-time").textContent, "1:05");

    m.view.render(state({ phase: "thinking" }));
    assert.equal(status().textContent, LIVE_STATUS.thinking);
    assert.equal(stop().disabled, false);
    assert.equal(m.one("classroom-speaking").hidden, true);

    m.view.render(state({ phase: "listening" }));
    assert.equal(status().textContent, LIVE_STATUS.listening);
    assert.equal(stop().disabled, true, "nothing to stop");
    assert.equal(doc.activeElement, m.composer(), "the box is ready");

    m.view.render(state({ phase: "paused" }));
    assert.equal(play().getAttribute("aria-label"), "Resume (Space)");
    assert.equal(m.one("classroom-paused").hidden, false);
    assert.equal(hasClass(m.root, "is-paused"), true);
    assert.equal(m.one("classroom-mic-chip").textContent, "Mic paused");
    assert.equal(m.composer().disabled, false);

    m.view.render(state({ phase: "teaching" }));
    assert.equal(m.one("classroom-paused").hidden, true);
    assert.equal(m.byClass("classroom-timeline").length, 0, "no timeline");
    assert.equal(visible(m.one("live-seek")), false, "no slider when live");
  }),
);

test(
  "the voice, microphone and speed controls say what they will do",
  withView((m) => {
    m.view.render(state());
    const voice = m.one("classroom-mute");
    const mic = m.one("classroom-mic");
    const speed = m.one("classroom-speed");
    assert.equal(
      voice.getAttribute("aria-label"),
      "Turn your tutor's voice off",
    );
    assert.equal(voice.title, "Voice: Ada");
    assert.equal(mic.getAttribute("aria-label"), "Mute microphone (M)");
    assert.equal(mic.textContent, "Mute mic");
    assert.equal(m.one("classroom-mic-chip").textContent, "Listening");
    assert.equal(
      speed.getAttribute("aria-label"),
      "Speed 1x. Press to change the speed.",
    );
    voice.click();
    mic.click();
    speed.click();
    assert.deepEqual(m.calls, [["voice"], ["mic"], ["rate", 1.25]]);

    m.view.render(
      state({
        rate: 2,
        voice: { on: false, available: true },
        mic: { muted: true, available: true, listening: false, hearing: false },
      }),
    );
    assert.equal(
      voice.getAttribute("aria-label"),
      "Turn your tutor's voice on",
    );
    assert.equal(mic.getAttribute("aria-label"), "Unmute microphone (M)");
    assert.equal(mic.getAttribute("aria-pressed"), "true");
    assert.equal(m.one("classroom-mic-chip").textContent, "Mic muted");
    assert.equal(m.one("classroom-speaking").hidden, true);
    speed.click();
    assert.deepEqual(m.calls.at(-1), ["rate", 0.75], "the speeds wrap round");

    m.view.render(
      state({
        voice: { on: true, available: false },
        mic: {
          muted: false,
          available: false,
          listening: false,
          hearing: false,
        },
      }),
    );
    assert.equal(voice.disabled, true);
    assert.equal(voice.getAttribute("aria-label"), "Voice unavailable");
    assert.equal(m.one("classroom-notice").hidden, false);
    assert.equal(
      mic.getAttribute("aria-label"),
      "Try the microphone again (M)",
    );
    assert.equal(mic.getAttribute("aria-pressed"), null);
    assert.equal(
      m.one("classroom-mic-chip").textContent,
      "Microphone unavailable",
    );

    m.view.render(
      state({
        mic: { muted: false, available: true, listening: true, hearing: true },
      }),
    );
    assert.equal(m.one("classroom-mic-chip").textContent, "Hearing you…");
    assert.equal(m.one("classroom-listening").hidden, false);
  }),
);

// ---------------------------------------------------------------------------
// The composer
// ---------------------------------------------------------------------------

test("Enter sends, Shift+Enter does not, and the box clears only once the class took the message", async () => {
  let answer: (ok: boolean) => void = () => {};
  const said: string[] = [];
  const m = mounted({
    onSay(text) {
      said.push(text);
      return new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    },
  });
  try {
    m.view.render(state({ phase: "teaching" }));
    const box = m.composer();
    const send = m.byLabel("Send message")!;
    assert.equal(send.disabled, true, "nothing to send yet");

    box.value = "  Why a queue?  ";
    box.dispatch("input");
    assert.equal(send.disabled, false);
    m.key("Enter", box, { shiftKey: true });
    assert.deepEqual(said, [], "Shift+Enter is a new line");
    // A key that belongs to an input method never sends.
    m.key("Enter", box, { isComposing: true });
    assert.deepEqual(said, []);

    const sent = m.key("Enter", box);
    assert.equal(sent.defaultPrevented, true);
    assert.deepEqual(said, ["Why a queue?"]);
    // Still there, greyed, while the class has not answered.
    assert.equal(box.value, "  Why a queue?  ");
    assert.equal(box.readOnly, true);
    assert.equal(send.disabled, true);
    m.key("Enter", box);
    assert.equal(said.length, 1, "one send at a time");

    answer(true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(box.value, "");
    assert.equal(box.readOnly, false);

    // A message the class refuses stays in the box, with a line saying so.
    box.value = "And a stack?";
    box.dispatch("input");
    send.click();
    answer(false);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(box.value, "And a stack?");
    assert.equal(box.readOnly, false);
    const notes = m
      .byClass("classroom-error")
      .map((e) => e.textContent)
      .filter(Boolean);
    assert.deepEqual(notes, [LIVE_SEND_FAILED]);
    assert.equal(said.length, 2);
  } finally {
    m.restore();
  }
});

test(
  "a callback that answers nothing has taken the message; one that throws has not",
  withView((m) => {
    m.view.render(state({ phase: "paused" }));
    const box = m.composer();
    box.value = "Go on";
    box.dispatch("input");
    m.key("Enter", box);
    assert.deepEqual(m.calls, [["say", "Go on"]], "paused still takes typing");
    assert.equal(box.value, "");
    // Empty or blank: nothing is sent.
    box.value = "   ";
    m.key("Enter", box);
    assert.equal(m.calls.length, 1);
  }),
);

test(
  "a send that throws keeps the text",
  withView(
    (m) => {
      m.view.render(state());
      const box = m.composer();
      box.value = "Hello";
      box.dispatch("input");
      m.key("Enter", box);
      assert.equal(box.value, "Hello");
    },
    {
      onSay() {
        throw new Error("closed");
      },
    },
  ),
);

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

test(
  "a choice check offers its options as buttons, open only while it waits",
  withView((m) => {
    const check = {
      id: "c1",
      kind: "choice" as const,
      prompt: "Which end does a queue remove from?",
      options: [
        { id: "a", text: "The front" },
        { id: "b", text: "The back" },
      ],
    };
    m.view.render(state({ phase: "teaching", check }));
    const panel = m.one("classroom-check");
    assert.equal(panel.hidden, false);
    assert.equal(m.one("classroom-check-prompt").textContent, check.prompt);
    const options = m.byClass("classroom-choice");
    assert.deepEqual(
      options.map((b) => [b.textContent, b.getAttribute("aria-label")]),
      [
        ["The front", "Answer: The front"],
        ["The back", "Answer: The back"],
      ],
    );
    // The tutor is still asking it aloud.
    assert.equal(
      options.every((b) => b.disabled),
      true,
    );
    assert.equal(visible(m.byLabel("Your answer")!), false);

    m.view.render(state({ phase: "check", check }));
    assert.equal(m.one("classroom-status").textContent, LIVE_STATUS.check);
    assert.equal(m.byClass("classroom-choice")[0], options[0], "kept");
    options[1].click();
    assert.deepEqual(m.calls, [["answer", "c1", "b"]]);

    m.view.render(
      state({ phase: "teaching", check: { ...check, verdict: "partly" } }),
    );
    const verdict = m.one("classroom-verdict");
    assert.equal(verdict.hidden, false);
    assert.equal(verdict.textContent, "Partly right");
    assert.equal(m.one("classroom-sr").textContent, "Verdict: Partly right");
    assert.equal(
      options.every((b) => b.disabled),
      true,
    );

    m.view.render(state({ phase: "teaching" }));
    assert.equal(panel.hidden, true);
  }),
);

test("a short check takes a typed answer and keeps it until the class took it", async () => {
  let answer: (ok: boolean) => void = () => {};
  const answers: unknown[][] = [];
  const m = mounted({
    onAnswer(id, value) {
      answers.push([id, value]);
      return new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    },
  });
  try {
    const check = { id: "c2", kind: "short" as const };
    m.view.render(state({ phase: "check", check }));
    const box = m.byLabel("Your answer")!;
    const send = m.byLabel("Send answer")!;
    assert.equal(visible(box), true);
    assert.equal(doc.activeElement, box, "the answer box takes the focus");
    assert.equal(m.one("classroom-check-prompt").hidden, true, "no wording");
    assert.equal(m.byClass("classroom-choice").length, 0);
    assert.equal(send.disabled, true);

    box.value = " First in, first out ";
    box.dispatch("input");
    assert.equal(send.disabled, false);
    m.key("Enter", box);
    assert.deepEqual(answers, [["c2", "First in, first out"]]);
    assert.equal(box.readOnly, true);
    answer(false);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(box.value, " First in, first out ", "refused: still there");
    assert.equal(
      m
        .byClass("classroom-error")
        .some((e) => e.textContent === LIVE_ANSWER_FAILED),
      true,
    );

    send.click();
    answer(true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(box.value, "");

    m.view.render(
      state({ phase: "teaching", check: { ...check, verdict: "wrong" } }),
    );
    assert.equal(visible(box), false);
    assert.equal(m.one("classroom-verdict").textContent, "Not yet");
    assert.equal(hasClass(m.one("classroom-verdict"), "is-not-yet"), true);

    // The next check starts with an empty box.
    box.value = "left over";
    m.view.render(
      state({ phase: "check", check: { id: "c3", kind: "short" } }),
    );
    assert.equal(box.value, "");
    assert.equal(m.one("classroom-verdict").hidden, true);
  } finally {
    m.restore();
  }
});

// ---------------------------------------------------------------------------
// The stage
// ---------------------------------------------------------------------------

test(
  "exhibits are drawn once and survive every later render",
  withView((m) => {
    const a = exhibit("x1");
    const b = exhibit("x2");
    m.view.render(state({ shown: [a] }));
    const first = m.view.exhibitElement("x1") as unknown as FakeEl;
    assert.equal(first.getAttribute("data-exhibit"), "x1");
    assert.equal(first.scrolledIntoView, 1);
    assert.equal(m.one("live-exhibit-title").textContent, "Title x1");

    // The same exhibit, as the same object and as an equal copy.
    m.view.render(state({ shown: [a], elapsedMs: 70_000 }));
    m.view.render(state({ shown: [exhibit("x1")], elapsedMs: 71_000 }));
    assert.deepEqual(
      m.mounts.map((x) => x.id),
      ["x1"],
    );
    assert.equal(m.view.exhibitElement("x1"), first as unknown);
    assert.equal(first.scrolledIntoView, 1, "not scrolled to again");

    // A second exhibit goes under the first, which is left alone.
    m.view.render(state({ shown: [a, b] }));
    const second = m.view.exhibitElement("x2") as unknown as FakeEl;
    assert.deepEqual(
      m.mounts.map((x) => x.id),
      ["x1", "x2"],
    );
    assert.deepEqual(first.parentNode!.children, [first, second]);
    assert.equal(second.scrolledIntoView, 1, "the newest is brought into view");
    assert.equal(m.one("classroom-sr").textContent, "Now showing: Title x2");
    assert.equal(m.mounts[0].destroyed, false);

    // Changed content is drawn again, in the same place.
    m.view.render(state({ shown: [exhibit("x1", "changed"), b] }));
    assert.deepEqual(
      m.mounts.map((x) => [x.id, x.destroyed]),
      [
        ["x1", true],
        ["x2", false],
        ["x1", false],
      ],
    );
    assert.equal(m.view.exhibitElement("x1"), first as unknown);
    assert.equal(m.byClass("drawn")[0].textContent, "changed");

    // A photo whose picture arrived is drawn again too.
    m.view.render(
      state({
        shown: [exhibit("x1", "changed"), { ...b, photoUrl: "blob:p" }],
      }),
    );
    assert.equal(m.mounts.length, 4);

    // Taken off the stage.
    m.view.render(state({ shown: [{ ...b, photoUrl: "blob:p" }] }));
    assert.equal(m.view.exhibitElement("x1"), undefined);
    assert.equal(first.parentNode, null);
    assert.equal(m.mounts[2].destroyed, true);
    assert.equal(m.view.exhibitElement("x2"), second as unknown);
  }),
);

test("the lesson renderer draws each exhibit alone, with a place of its own for its figure ids", () => {
  const previous = (globalThis as any).document;
  (globalThis as any).document = doc;
  const container = new FakeEl();
  container.connected = true;
  const callbacks = new Proxy({}, { get: () => () => undefined });
  const view = mountLiveView(container as any, callbacks as LiveViewCallbacks, {
    audio: { play() {}, pause() {}, time: () => 0, onEnded() {} },
  });
  try {
    view.render(
      state({ shown: [exhibit("x1", "One."), exhibit("x2", "Two.")] }),
    );
    const blocks = ["x1", "x2"].map((id) => {
      const el = view.exhibitElement(id) as unknown as FakeEl;
      const drawn = walk(el).filter((e) => hasClass(e, "classroom-block"));
      // The empty blocks that gave it its place are gone again.
      assert.equal(drawn.length, 1, id);
      assert.equal(hasClass(drawn[0].children[0], "lesson-prose"), true);
      return drawn[0].getAttribute("data-block");
    });
    assert.notEqual(blocks[0], blocks[1]);
    // A block the renderer refuses leaves a line, not a broken class.
    view.render(
      state({
        shown: [
          { id: "bad", block: null as unknown as LiveViewExhibit["block"] },
        ],
      }),
    );
    const bad = view.exhibitElement("bad") as unknown as FakeEl;
    assert.equal(
      walk(bad).some((e) => e.textContent === "This could not be drawn."),
      true,
    );
  } finally {
    view.destroy();
    (globalThis as any).document = previous;
  }
});

test("marks are measured again when a panel scrolls or a mark turns a figure, once a moment", async () => {
  const previous = (globalThis as any).document;
  (globalThis as any).document = doc;
  const container = new FakeEl();
  container.connected = true;
  const callbacks = new Proxy({}, { get: () => () => undefined });
  let remeasured = 0;
  const turned: number[] = [];
  let measure:
    ((target: any, turn: boolean, place?: string) => unknown) | undefined;
  const figure = new FakeEl("figure");
  figure.setAttribute("data-frame", "1");
  const view = mountLiveView(container as any, callbacks as LiveViewCallbacks, {
    audio: { play() {}, pause() {}, time: () => 0, onEnded() {} },
    mountExhibit: () => ({
      destroy() {},
      goStep(frame) {
        turned.push(frame);
        figure.setAttribute("data-frame", String(frame + 1));
      },
    }),
    createOverlay: ((deps: any) => {
      measure = deps.measure;
      return {
        setHand() {},
        check: () => ({ missing: [], ambiguous: [] }),
        draw: () => true,
        sync() {},
        clear() {},
        remeasure() {
          remeasured++;
        },
        marks: () => [],
        destroy() {},
      };
    }) as any,
  });
  const moment = () => new Promise((resolve) => setTimeout(resolve, 0));
  try {
    const steps = {
      id: "x4",
      block: {
        kind: "steps",
        alt: "A trace.",
        frames: [1, 2, 3].map((n) => ({ caption: `Step ${n}`, cells: ["a"] })),
      },
    } as unknown as LiveViewExhibit;
    view.render(
      state({
        shown: [steps],
        marks: [
          {
            key: "k1",
            kind: "circle",
            color: "accent",
            targets: [{ exhibit: "x4", part: "f1c1" }],
          },
        ],
      }),
    );
    await moment();
    remeasured = 0;
    const stage = view.stageElement() as unknown as FakeEl;
    const panel = view.exhibitElement("x4") as unknown as FakeEl;
    // A panel inside the exhibit scrolls (twice in one moment).
    panel.dispatch("scroll");
    panel.dispatch("scroll");
    panel.dispatch("keyup");
    assert.equal(remeasured, 0, "not in the middle of the event");
    await moment();
    assert.equal(remeasured, 1);
    // The stage's own scrolling carries the marks along: nothing to do.
    stage.dispatch("scroll");
    await moment();
    assert.equal(remeasured, 1);
    // A mark that names step 3 turns the figure: the marks already up are
    // looked at again.
    (panel as any).querySelector = (selector: string) =>
      selector === "figure.lesson-steps" ? figure : null;
    assert.ok(measure);
    measure({ exhibit: "x4", part: "f3c1" }, true);
    assert.deepEqual(turned, [2]);
    await moment();
    assert.equal(remeasured, 2);
    // Measured again (not a new mark), nothing is turned.
    measure({ exhibit: "x4", part: "f2c1" }, false);
    assert.deepEqual(turned, [2]);
    await moment();
    assert.equal(remeasured, 2);
  } finally {
    view.destroy();
    (globalThis as any).document = previous;
  }
});

test(
  "the drawing layer is an empty box over all exhibits, inside the scrolling stage",
  withView((m) => {
    m.view.render(state({ shown: [exhibit("x1"), exhibit("x2")] }));
    const stage = m.view.stageElement() as unknown as FakeEl;
    const overlay = m.view.overlayElement() as unknown as FakeEl;
    assert.equal(hasClass(stage, "classroom-stage"), true);
    assert.equal(stage.contains(overlay), true);
    assert.equal(overlay.nodes.length, 0);
    assert.equal(overlay.getAttribute("aria-hidden"), "true");
    // It shares one positioned parent with the list of exhibits.
    const box = overlay.parentNode!;
    assert.equal(hasClass(box, "live-stage-content"), true);
    assert.equal(
      box.contains(m.view.exhibitElement("x2") as unknown as FakeEl),
      true,
    );
    // Later renders leave whatever was drawn into it alone.
    const mark = new FakeEl("svg");
    overlay.appendChild(mark);
    m.view.render(state({ shown: [exhibit("x1")] }));
    assert.deepEqual(overlay.children, [mark]);
  }),
);

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------

test(
  "the conversation only grows: a turn being spoken is extended in place",
  withView((m) => {
    const off = { on: false, available: true };
    m.view.render(
      state({
        voice: off,
        transcript: [{ role: "tutor", text: "A queue is" }],
      }),
    );
    const history = m.one("classroom-history");
    assert.equal(history.getAttribute("aria-live"), "polite");
    const first = history.children[0];
    assert.equal(m.byClass("classroom-who")[0].textContent, "Your tutor");
    assert.equal(m.byClass("classroom-said")[0].textContent, "A queue is");
    assert.equal(m.byClass("live-turn-cut")[0].hidden, true);
    m.view.render(
      state({
        voice: off,
        transcript: [
          { role: "tutor", text: "A queue is a line.", cut: true },
          { role: "learner", text: "Like a shop?", typed: true },
        ],
      }),
    );
    assert.equal(history.children[0], first, "the same row");
    assert.equal(history.children.length, 2);
    assert.equal(hasClass(first, "is-cut"), true);
    assert.equal(m.byClass("live-turn-cut")[0].hidden, false);
    assert.equal(
      m.byClass("classroom-said")[0].textContent,
      "A queue is a line.",
    );
    const second = history.children[1];
    assert.equal(hasClass(second, "is-learner"), true);
    assert.equal(hasClass(second, "is-typed"), true);
    assert.equal(m.byClass("classroom-who")[1].textContent, "You");
    // A different conversation (a recording) replaces the rows.
    m.view.render(
      state({
        voice: off,
        transcript: [{ role: "learner", text: "Hi", typed: true }],
      }),
    );
    assert.equal(history.children.length, 1);
    assert.notEqual(history.children[0], first);
  }),
);

const MIXED: LiveViewState["transcript"] = [
  { role: "tutor", text: "A queue is a line.", cut: true },
  { role: "learner", text: "Like a shop?" },
  { role: "tutor", text: "Exactly." },
];
const TYPED_MIXED: LiveViewState["transcript"] = [
  { role: "tutor", text: "A queue is a line.", cut: true },
  { role: "learner", text: "Like a shop?" },
  { role: "learner", text: "Why a shop?", typed: true },
  { role: "tutor", text: "Exactly." },
];
const saidTexts = (m: Mounted) =>
  m.byClass("classroom-said").map((e) => e.textContent);

test(
  "with the voice audible only typed learner lines are written, never spoken ones",
  withView((m) => {
    m.view.render(state({ transcript: MIXED }));
    assert.deepEqual(saidTexts(m), []);
    m.view.render(state({ transcript: TYPED_MIXED }));
    assert.deepEqual(saidTexts(m), ["Why a shop?"]);
    assert.deepEqual(
      m.byClass("classroom-who").map((e) => e.textContent),
      ["You"],
    );
  }),
);

test(
  "spoken learner lines are left out with the voice on, off or failed and in a recording; typed ones stay",
  withView((m) => {
    const replay = { playing: false, position: 0, length: 1000 };
    for (const over of [
      {},
      { voice: { on: false, available: true } },
      { voice: { on: true, available: true, failed: true } },
      { replay },
    ]) {
      m.view.render(state({ ...over, transcript: TYPED_MIXED }));
      const said = saidTexts(m);
      assert.equal(said.includes("Like a shop?"), false);
      assert.equal(said.includes("Why a shop?"), true);
      m.view.render(state({ transcript: [] }));
    }
  }),
);

test(
  "with the voice off, unavailable or failed the tutor's lines are written too",
  withView((m) => {
    for (const voice of [
      { on: false, available: true },
      { on: true, available: false },
      { on: true, available: true, failed: true },
    ]) {
      m.view.render(state({ voice, transcript: MIXED }));
      assert.deepEqual(saidTexts(m), ["A queue is a line.", "Exactly."]);
      m.view.render(state({ transcript: [] }));
    }
  }),
);

test(
  "toggling the voice redraws the rows with the right text and stopped mark",
  withView((m) => {
    const on = { on: true, available: true };
    const off = { on: false, available: true };
    m.view.render(state({ voice: on, transcript: TYPED_MIXED }));
    assert.deepEqual(saidTexts(m), ["Why a shop?"]);
    assert.equal(m.byClass("live-turn-cut")[0].hidden, true);
    m.view.render(state({ voice: off, transcript: TYPED_MIXED }));
    assert.deepEqual(saidTexts(m), [
      "A queue is a line.",
      "Why a shop?",
      "Exactly.",
    ]);
    const cuts = m.byClass("live-turn-cut").map((e) => e.hidden);
    assert.deepEqual(cuts, [false, true, true]);
    m.view.render(state({ voice: on, transcript: TYPED_MIXED }));
    assert.deepEqual(saidTexts(m), ["Why a shop?"]);
    assert.equal(m.byClass("live-turn-cut").length, 1);
    assert.equal(m.byClass("live-turn-cut")[0].hidden, true);
    assert.equal(m.one("classroom-history").children.length, 1);
  }),
);

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

test(
  "Space pauses and resumes, H stops the tutor, M mutes the microphone",
  withView((m) => {
    m.view.render(state({ phase: "teaching" }));
    assert.equal(m.key(" ").defaultPrevented, true);
    m.key("h");
    assert.equal(doc.activeElement, m.composer(), "ready to type the question");
    m.key("M");
    m.view.render(state({ phase: "paused" }));
    m.key(" ");
    assert.deepEqual(m.calls, [["pause"], ["interrupt"], ["mic"], ["resume"]]);

    // The same keys typed into a box are text; on a button Space is a press.
    m.calls.length = 0;
    m.view.render(state({ phase: "teaching" }));
    for (const k of [" ", "h", "m", "c"]) m.key(k, m.composer());
    m.key(" ", m.one("classroom-speed"));
    m.key("h", m.root, { ctrlKey: true });
    assert.deepEqual(m.calls, []);

    // Nothing to stop while the tutor waits; no seeking in a live class.
    m.view.render(state({ phase: "listening" }));
    m.key("h");
    m.key("j");
    m.key("l");
    m.key("ArrowRight");
    assert.deepEqual(m.calls, []);

    // Esc in the message box stays in the box.
    const esc = m.key("Escape", m.composer());
    assert.equal(esc.defaultPrevented, true);
    assert.equal(m.key("Escape").defaultPrevented, false);

    // The buttons do the same as the keys.
    m.view.render(state({ phase: "teaching" }));
    m.one("classroom-play").click();
    m.one("live-interrupt").click();
    m.one("classroom-close").click();
    assert.deepEqual(m.calls, [["pause"], ["interrupt"], ["close"]]);
  }),
);

test(
  "a recording has a slider and play, and takes no messages",
  withView((m) => {
    const replay = { playing: true, position: 30_000, length: 120_000 };
    m.view.render(state({ phase: "teaching", replay }));
    const bar = m.one("live-seek");
    assert.equal(visible(bar), true);
    assert.equal(bar.getAttribute("role"), "slider");
    assert.equal(bar.getAttribute("aria-valuenow"), "30");
    assert.equal(bar.getAttribute("aria-valuemax"), "120");
    assert.equal(bar.getAttribute("aria-valuetext"), "0:30 of 2:00");
    assert.equal(m.one("live-seek-fill").style.width, "25%");
    assert.equal(m.one("classroom-time").textContent, "0:30 / 2:00");
    assert.equal(m.one("classroom-progress").textContent, "Recording");
    assert.equal(visible(m.composer()), false);
    assert.equal(visible(m.one("live-interrupt")), false);
    assert.equal(visible(m.one("classroom-mic")), false);

    m.key("l");
    m.key("j");
    m.key("ArrowLeft", bar);
    m.key("End", bar);
    m.key(" ");
    m.key("h");
    m.key("m");
    const step = LIVE_REPLAY_STEP_SEC * 1000;
    assert.deepEqual(m.calls, [
      ["seek", 30_000 + step],
      ["seek", 30_000 - step],
      ["seek", 30_000 - step],
      ["seek", 120_000],
      ["pause"],
    ]);

    // A press on the slider seeks to where it landed.
    m.calls.length = 0;
    bar.dispatch("pointerdown", { button: 0, clientX: 100, pointerId: 1 });
    bar.dispatch("pointermove", { clientX: 150 });
    assert.equal(m.one("live-seek-fill").style.width, "75%");
    bar.dispatch("pointerup");
    assert.deepEqual(m.calls, [["seek", 90_000]]);

    m.view.render(
      state({ phase: "teaching", replay: { ...replay, playing: false } }),
    );
    assert.equal(
      m.one("classroom-play").getAttribute("aria-label"),
      "Play (Space)",
    );
    m.key(" ");
    assert.deepEqual(m.calls.at(-1), ["resume"]);
  }),
);

// ---------------------------------------------------------------------------
// Accessibility and lifetime
// ---------------------------------------------------------------------------

test(
  "every control has an accessible name in every phase",
  withView((m) => {
    const phases: Partial<LiveViewState>[] = [
      {
        phase: "preparing",
        waiting: { text: WAIT_LINE, spoken: false },
      },
      { phase: "preparing", progress: { lines: ["Planning"] } },
      { phase: "connecting" },
      { phase: "teaching", shown: [exhibit("x1")] },
      { phase: "listening" },
      { phase: "thinking" },
      {
        phase: "check",
        check: { id: "c1", kind: "choice", options: [{ id: "a", text: "A" }] },
      },
      { phase: "check", check: { id: "c2", kind: "short" } },
      { phase: "paused" },
      { phase: "teaching", replay: { playing: true, position: 0, length: 9 } },
      { phase: "finished", canReplay: true },
      { phase: "failed", error: "No." },
      { phase: "replaced" },
    ];
    const interactive = (e: FakeEl) =>
      ["button", "textarea", "input", "select"].includes(e.tag) ||
      ["slider", "separator", "group", "region"].includes(
        e.getAttribute("role") ?? "",
      );
    for (const over of phases) {
      m.view.render(state(over));
      const controls = [m.root, ...m.all()].filter(
        (e) => interactive(e) && visible(e),
      );
      assert.equal(controls.length > 1, true);
      for (const e of controls) {
        const name = (e.getAttribute("aria-label") ?? e.textContent).trim();
        assert.notEqual(
          name,
          "",
          `${over.phase}: <${e.tag} class="${e.className}"> has no name`,
        );
      }
    }
    assert.equal(m.root.getAttribute("role"), "region");
    assert.equal(m.root.getAttribute("aria-label"), "Class");
  }),
);

test(
  "focus comes back to the class when the control that held it goes away",
  withView((m) => {
    assert.equal(doc.activeElement, m.root, "mounted with the focus");
    m.view.render(state({ phase: "preparing" }));
    const cancel = m.button("Cancel")!;
    cancel.focus();
    // The class begins: Cancel is gone.
    m.view.render(state({ phase: "connecting" }));
    assert.equal(doc.activeElement, m.root);
    // Someone writing an answer is not moved to another box.
    m.composer().focus();
    m.view.render(state({ phase: "check", check: { id: "c", kind: "short" } }));
    assert.equal(doc.activeElement, m.composer());
  }),
);

test("destroying the view empties its container and lets go of the sound and the exhibits", () => {
  const m = mounted();
  m.view.render(state({ shown: [exhibit("x1")] }));
  m.restore();
  assert.equal(m.container.nodes.length, 0);
  assert.deepEqual(m.audioCalls, ["pause", "destroy"]);
  assert.equal(m.mounts[0].destroyed, true);
  // A late render does nothing.
  m.view.render(state({ phase: "failed" }));
  assert.equal(m.container.nodes.length, 0);
});

test("the clock counts whole seconds and never goes below zero", () => {
  assert.equal(liveClock(0), "0:00");
  assert.equal(liveClock(59_999), "0:59");
  assert.equal(liveClock(600_000), "10:00");
  assert.equal(liveClock(-5), "0:00");
  assert.equal(liveClock(Number.NaN), "0:00");
});

// ---------------------------------------------------------------------------
// The sound
// ---------------------------------------------------------------------------

function fakeAudioElement() {
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    src: "",
    preload: "",
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    defaultPlaybackRate: 1,
    loads: 0,
    plays: 0,
    reject: false,
    play() {
      el.plays++;
      if (el.reject) return Promise.reject(new Error("not allowed"));
      el.paused = false;
      return Promise.resolve();
    },
    pause() {
      el.paused = true;
    },
    load() {
      el.loads++;
    },
    removeAttribute(name: string) {
      if (name === "src") el.src = "";
    },
    addEventListener(type: string, fn: () => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
    fire(type: string) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
    count: (type: string) => listeners.get(type)?.size ?? 0,
  };
  return el;
}

function fakeAudio() {
  const made: ReturnType<typeof fakeAudioElement>[] = [];
  const revoked: string[] = [];
  const audio = createLiveAudio(
    () => {
      const el = fakeAudioElement();
      made.push(el);
      return el as unknown as HTMLAudioElement;
    },
    (url) => void revoked.push(url),
  );
  return { audio, made, revoked };
}

test("the next sentence loads on the resting element and takes over without a load", async () => {
  const { audio, made } = fakeAudio();
  const [a, b] = made;
  let ended = 0;
  audio.onEnded(() => ended++);
  assert.equal(a.preload, "auto");

  await audio.play("blob:one");
  // The first clip goes to an element; which one does not matter.
  const first = made.find((el) => el.src === "blob:one")!;
  const second = first === a ? b : a;
  assert.equal(first.paused, false);
  assert.equal(first.loads, 1);

  audio.preload("blob:two");
  assert.equal(second.src, "blob:two");
  assert.equal(second.loads, 1);
  assert.equal(first.paused, false, "the clip playing is not touched");
  audio.preload("blob:two");
  assert.equal(second.loads, 1, "asked twice, loaded once");

  first.currentTime = 1.5;
  assert.equal(audio.time(), 1.5);
  // The resting element's events are not the class's.
  second.fire("ended");
  assert.equal(ended, 0);
  first.fire("ended");
  assert.equal(ended, 1);

  await audio.play("blob:two");
  assert.equal(second.loads, 1, "no second load at the hand-over");
  assert.equal(second.paused, false);
  assert.equal(first.paused, true);
  assert.equal(audio.time(), 0);
  // And the element that is now resting takes the sentence after.
  audio.preload("blob:three");
  assert.equal(first.src, "blob:three");
  second.fire("ended");
  assert.equal(ended, 2);
});

test("resuming a clip seeks it, never loads it again, and keeps the speed", async () => {
  const { audio, made } = fakeAudio();
  audio.setRate(1.5);
  await audio.play("blob:one");
  const el = made.find((x) => x.src === "blob:one")!;
  assert.equal(el.playbackRate, 1.5);
  assert.equal(el.defaultPlaybackRate, 1.5);
  el.currentTime = 2;
  audio.pause();
  assert.equal(el.paused, true);
  await audio.play("blob:one", 1.25);
  assert.equal(el.loads, 1);
  assert.equal(el.currentTime, 1.25);
  assert.equal(el.plays, 2);
  // A new source resets the pace: it is set again when the clip is known.
  el.playbackRate = 1;
  el.currentTime = 0;
  el.fire("loadedmetadata");
  assert.equal(el.playbackRate, 1.5);
  assert.equal(el.currentTime, 1.25, "and the place asked for is kept");
  audio.setRate(0);
  assert.equal(el.playbackRate, 1.5, "a pace that makes no sense is ignored");
  audio.setRate(2);
  assert.equal(
    made.every((x) => x.playbackRate === 2),
    true,
  );
});

test("a clip the browser will not start rejects, so the player can go on silently", async () => {
  const { audio, made } = fakeAudio();
  for (const el of made) el.reject = true;
  await assert.rejects(Promise.resolve(audio.play("blob:one")));
});

test("object URLs are revoked when asked, never under a clip that is sounding", async () => {
  const { audio, made, revoked } = fakeAudio();
  await audio.play("blob:one");
  const playing = made.find((x) => x.src === "blob:one")!;
  const resting = made.find((x) => x !== playing)!;
  audio.preload("blob:two");
  audio.preload("https://example.test/clip.mp3");
  assert.equal(resting.src, "https://example.test/clip.mp3");

  audio.release("blob:one");
  assert.deepEqual(revoked, ["blob:one"]);
  assert.equal(playing.src, "blob:one", "still sounding: the element keeps it");
  audio.release("blob:one");
  assert.deepEqual(revoked, ["blob:one"], "revoked once");

  audio.preload("blob:three");
  audio.release("blob:three");
  assert.equal(resting.src, "", "the resting element lets go of it");
  // Everything it was ever given; a plain address is nobody's to revoke.
  audio.release();
  assert.deepEqual(revoked.sort(), ["blob:one", "blob:three", "blob:two"]);
});

test("destroying the sound stops it, empties both elements and revokes nothing", async () => {
  const { audio, made, revoked } = fakeAudio();
  let ended = 0;
  audio.onEnded(() => ended++);
  await audio.play("blob:one");
  audio.destroy();
  assert.equal(
    made.every((el) => el.paused && el.src === ""),
    true,
  );
  assert.equal(
    made.every((el) => el.count("ended") === 0),
    true,
  );
  for (const el of made) el.fire("ended");
  assert.equal(ended, 0);
  assert.deepEqual(revoked, []);
  await assert.rejects(audio.play("blob:two"));
  audio.preload("blob:two");
  assert.equal(
    made.every((el) => el.src === ""),
    true,
  );
});

test(
  "the words being heard are never drawn; the quiet line stays empty while the mic hears",
  withView((m) => {
    const heard = () => m.one("classroom-hearing");
    m.view.render(state());
    assert.equal(heard().hidden, true, "no line when nothing is heard");
    assert.equal(heard().textContent, "");

    m.view.render(
      state({
        hearing: "what is a <b>queue</b>",
        mic: { muted: false, available: true, listening: true, hearing: true },
      }),
    );
    assert.equal(heard().hidden, true);
    assert.equal(heard().tag, "p");
    assert.equal(heard().textContent, "");
    assert.equal(heard().children.length, 0);
    assert.equal(heard().getAttribute("aria-live"), "off");
    assert.equal(heard().getAttribute("role"), null);
    // The chip still says it is hearing.
    assert.equal(m.one("classroom-mic-chip").textContent, "Hearing you…");

    m.view.render(state());
    assert.equal(heard().hidden, true);
    assert.equal(heard().textContent, "");

    // A recording being watched shows no line even if one were carried.
    m.view.render(
      state({
        hearing: "left over",
        replay: { playing: true, position: 0, length: 1000 },
      }),
    );
    assert.equal(heard().hidden, true);
    assert.equal(heard().textContent, "");
  }),
);

test("the finished screen lists what to work on first, as the scripted class's does", async () => {
  const m = mounted({ onTakeQuestion: () => undefined });
  try {
    m.view.render(
      state({
        phase: "finished",
        workOnFirst: [
          {
            title: "Halve the range",
            detail: "How many steps for 16 items?",
            label: "Not yet",
          },
          { title: "Stop when found", label: "Not covered" },
        ],
      }),
    );
    const work = m.one("classroom-finish-work");
    assert.equal(work.tag, "section");
    assert.equal(work.getAttribute("aria-label"), "Work on first");
    assert.equal(visible(work), true);
    assert.equal(
      m.one("classroom-finish-heading").textContent,
      "Work on first",
    );
    const items = m.one("classroom-finish-list").children;
    assert.deepEqual(
      items.map((li) => li.textContent),
      [
        "Halve the range: How many steps for 16 items? (Not yet)",
        "Stop when found: (Not covered)",
      ],
    );
    assert.equal(items[0].children[0].tag, "strong");
    // Nothing to work on: no list.
    m.view.render(state({ phase: "finished", workOnFirst: [] }));
    assert.equal(visible(work), false);
    // A recording being watched shows none.
    m.view.render(
      state({
        phase: "finished",
        workOnFirst: [{ title: "A", label: "Not yet" }],
        replay: { playing: false, position: 0, length: 1000 },
      }),
    );
    assert.equal(visible(work), false);
  } finally {
    m.restore();
  }
});

test("Take the question now is shown only when the host can, and behaves as the scripted one does", () => {
  const answers: (string | undefined)[] = [];
  let reply: string | undefined = "Finish your open question first.";
  const m = mounted({
    onTakeQuestion: () => {
      answers.push(reply);
      return reply;
    },
  });
  try {
    // The host offers none: no button.
    m.view.render(state({ phase: "finished" }));
    assert.equal(m.button("Take the question now"), undefined);
    // A recording: none either, whatever the state says.
    m.view.render(
      state({
        phase: "finished",
        canTakeQuestion: true,
        replay: { playing: false, position: 0, length: 1000 },
      }),
    );
    assert.equal(m.button("Take the question now"), undefined);
    m.view.render(state({ phase: "finished", canTakeQuestion: true }));
    const take = m.button("Take the question now")!;
    assert.ok(take);
    assert.equal(take.className, "classroom-action");
    // A reason from the host is shown and the class stays.
    take.click();
    assert.equal(m.one("classroom-error").textContent, reply);
    assert.deepEqual(m.calls, []);
    // With none the host has taken the learner there: the view says nothing
    // more (the class closes itself).
    reply = undefined;
    take.click();
    assert.deepEqual(answers, ["Finish your open question first.", undefined]);
    assert.deepEqual(m.calls, []);
  } finally {
    m.restore();
  }
});

test(
  "a hint is shown on the quiet line, words being heard are not, and a recording shows none",
  withView((m) => {
    const heard = () => m.one("classroom-hearing");
    m.view.render(state({ hint: "Didn't catch that." }));
    assert.equal(heard().hidden, false);
    assert.equal(heard().textContent, "Didn't catch that.");
    // Words being heard are not drawn; the hint still is.
    m.view.render(state({ hint: "Didn't catch that.", hearing: "what is" }));
    assert.equal(heard().textContent, "Didn't catch that.");
    m.view.render(state());
    assert.equal(heard().hidden, true);
    m.view.render(
      state({
        hint: "Didn't catch that.",
        replay: { playing: true, position: 0, length: 1000 },
      }),
    );
    assert.equal(heard().hidden, true);
  }),
);

// ---------------------------------------------------------------------------
// The scratch board drawn by hand
// ---------------------------------------------------------------------------

// The view's own hand-drawn path (createBoardInk + a ScratchInk playing the
// strokes into an SVG) needs a real DOM: it is covered in the browser by
// tests/browser/live-marks.spec.ts. Here the stand-in mountExhibit is used,
// so what is checked is that the flag reaches whatever draws the exhibit.
test("a hand-drawn board reaches the stage with its handDrawn flag", () => {
  const previous = (globalThis as any).document;
  (globalThis as any).document = doc;
  const container = new FakeEl();
  container.connected = true;
  const callbacks = new Proxy({}, { get: () => () => undefined });
  const seen: { id: string; handDrawn: unknown }[] = [];
  const view = mountLiveView(container as any, callbacks as LiveViewCallbacks, {
    reducedMotion: () => true,
    audio: { play() {}, pause() {}, time: () => 0, onEnded() {} },
    mountExhibit(_body, shown) {
      seen.push({ id: shown.id, handDrawn: shown.handDrawn });
      return { destroy() {} };
    },
  });
  const scratch = (
    ops: unknown[],
    handDrawn: LiveViewExhibit["handDrawn"],
  ): LiveViewExhibit => ({
    id: "scratch",
    title: "Scratch board",
    block: {
      kind: "board",
      alt: "What your tutor has drawn on the scratch board.",
      change: { ops },
    } as unknown as LiveViewExhibit["block"],
    handDrawn,
  });
  const box = (id: string) => ({
    op: "add",
    elements: [{ id, type: "rect", x: 10, y: 10, w: 50, h: 30 }],
  });
  try {
    // Drawn in: the flag is there, with nothing settled.
    view.render(
      state({
        hand: "hand-one",
        shown: [exhibit("x1"), scratch([box("a")], {})],
      }),
    );
    const last = () => seen.filter((x) => x.id === "scratch").at(-1);
    assert.deepEqual(last()?.handDrawn, {});
    // An exhibit of the plan is not hand-drawn.
    assert.equal(seen.find((x) => x.id === "x1")?.handDrawn, undefined);
    // A board shown whole (a class picked up again) says so.
    view.render(
      state({
        hand: "hand-one",
        shown: [
          exhibit("x1"),
          scratch([box("a"), box("b")], { settled: true }),
        ],
      }),
    );
    assert.deepEqual(last()?.handDrawn, { settled: true });
    // A further change is drawn in again.
    view.render(
      state({
        hand: "hand-one",
        shown: [exhibit("x1"), scratch([box("a"), box("b"), box("c")], {})],
      }),
    );
    assert.deepEqual(last()?.handDrawn, {});
  } finally {
    view.destroy();
    (globalThis as any).document = previous;
  }
});

test("a class with more of its topic to follow offers the next class in plain words, never the question", () => {
  let next = 0;
  const m = mounted({
    onNextClass: () => {
      next++;
    },
    onTakeQuestion: () => undefined,
  });
  try {
    m.view.render(
      state({ phase: "finished", nextClass: 2, canTakeQuestion: true }),
    );
    const go = m.button("Continue to class 2")!;
    assert.ok(go);
    assert.equal(go.className, "classroom-action");
    // The question waits for the topic's last class.
    assert.equal(m.button("Take the question now"), undefined);
    go.click();
    assert.equal(next, 1);
    // No jargon on the learner's screen.
    assert.doesNotMatch(
      JSON.stringify(m.one("classroom-preparing-actions").textContent),
      /lecture|series|part/i,
    );
    // A recording being watched offers neither.
    m.view.render(
      state({
        phase: "finished",
        nextClass: 2,
        replay: { playing: false, position: 0, length: 1000 },
      }),
    );
    assert.equal(m.button("Continue to class 2"), undefined);
    // The number follows the class.
    m.view.render(state({ phase: "finished", nextClass: 3 }));
    assert.ok(m.button("Continue to class 3"));
    assert.equal(m.button("Continue to class 2"), undefined);
  } finally {
    m.restore();
  }
});

// ---------------------------------------------------------------------------
// Slides made during the class
// ---------------------------------------------------------------------------

const card = (
  id: string,
  making: LiveViewExhibit["making"],
): LiveViewExhibit => ({
  id,
  block: { kind: "prose", text: "" } as LiveViewExhibit["block"],
  making,
});

test(
  "a slide being made is a quiet placeholder that turns into the slide in the same place",
  withView((m) => {
    m.view.render(
      state({ shown: [exhibit("x1"), card("y1", { state: "making" })] }),
    );
    const article = m
      .all()
      .find((e) => e.getAttribute("data-exhibit") === "y1")!;
    assert.ok(article);
    assert.equal(article.scrolledIntoView, 1, "it is brought into view");
    assert.equal(m.one("live-slide-line").textContent, LIVE_SLIDE_SKETCHING);
    // No title of its own, no bar, no steps, no clock.
    assert.deepEqual(
      m
        .byClass("live-exhibit-title")
        .filter((t) => visible(t))
        .map((t) => t.textContent),
      ["Title x1"],
    );
    assert.equal(
      walk(article).some((e) => e.tag === "ul"),
      false,
    );
    assert.doesNotMatch(article.textContent, /Elapsed|minute/);
    assert.equal(m.one("classroom-sr").textContent, LIVE_SLIDE_SKETCHING);
    // Nothing of the plan's own drawing is asked for a placeholder.
    assert.deepEqual(
      m.mounts.map((x) => x.id),
      ["x1"],
    );
    // Stop is pressed once.
    const stop = m.button(LIVE_SLIDE_STOP)!;
    stop.click();
    stop.click();
    assert.deepEqual(m.calls, [["stop", "y1"]]);

    // Made, and not up yet: no Stop.
    m.view.render(
      state({ shown: [exhibit("x1"), card("y1", { state: "ready" })] }),
    );
    assert.equal(m.button(LIVE_SLIDE_STOP), undefined);
    assert.equal(m.one("live-slide-line").textContent, LIVE_SLIDE_READY);
    assert.equal(m.one("live-slide-note").textContent, LIVE_SLIDE_READY_NOTE);

    // The tutor puts it up: the same article now holds the slide.
    m.view.render(
      state({
        shown: [
          exhibit("x1"),
          {
            ...exhibit("y1", "the trace"),
            title: "Partition on [3,1,2]",
            made: { canPutAway: true },
          },
        ],
      }),
    );
    const after = m.all().find((e) => e.getAttribute("data-exhibit") === "y1")!;
    assert.equal(after, article, "the placeholder turned into the slide");
    assert.equal(article.scrolledIntoView, 2);
    assert.equal(m.byClass("live-slide-card").length, 0);
    assert.deepEqual(
      m.mounts.map((x) => x.id),
      ["x1", "y1"],
    );
    assert.equal(
      m.one("classroom-sr").textContent,
      "New slide: Partition on [3,1,2]",
    );
    assert.equal(m.one("live-slide-new").textContent, LIVE_SLIDE_NEW);
    const putAway = m.button(LIVE_SLIDE_PUT_AWAY)!;
    putAway.click();
    putAway.click();
    assert.deepEqual(m.calls, [
      ["stop", "y1"],
      ["putAway", "y1"],
    ]);
    // A plan exhibit has neither.
    const x1 = m.all().find((e) => e.getAttribute("data-exhibit") === "x1")!;
    assert.equal(
      walk(x1).some((e) => hasClass(e, "live-slide-tools")),
      false,
    );
    // Taken away: the article goes.
    m.view.render(state({ shown: [exhibit("x1")] }));
    assert.equal(
      m.all().some((e) => e.getAttribute("data-exhibit") === "y1"),
      false,
    );
  }),
);

test(
  "a slide that could not be made says so in plain words; a recording shows one fixed line",
  withView((m) => {
    m.view.render(state({ shown: [card("y2", { state: "making" })] }));
    const article = m.one("live-exhibit");
    m.view.render(state({ shown: [card("y2", { state: "failed" })] }));
    assert.equal(m.one("live-exhibit"), article);
    const failed = m.one("live-slide-failed");
    assert.equal(failed.textContent, LIVE_SLIDE_FAILED);
    assert.equal(failed.getAttribute("role"), "alert");
    assert.equal(m.button(LIVE_SLIDE_STOP), undefined);
    assert.equal(visible(m.one("live-exhibit-title")), false);
    m.view.render(state({ shown: [] }));
    assert.equal(m.byClass("live-exhibit").length, 0);

    // Watched again: one line and nothing to press.
    m.view.render(
      state({
        replay: { playing: true, position: 1000, length: 9000 },
        shown: [card("y1", { state: "making", recorded: true })],
      }),
    );
    assert.equal(m.one("live-slide-recorded").textContent, LIVE_SLIDE_RECORDED);
    assert.equal(m.byClass("live-slide-line").length, 0);
    assert.equal(m.button(LIVE_SLIDE_STOP), undefined);
    // In a recording a made slide has no Put away, only its label.
    m.view.render(
      state({
        replay: { playing: true, position: 2000, length: 9000 },
        shown: [
          {
            ...exhibit("y1", "a trace"),
            title: "A trace",
            made: { canPutAway: false },
          },
        ],
      }),
    );
    assert.equal(m.button(LIVE_SLIDE_PUT_AWAY), undefined);
    assert.equal(visible(m.one("live-slide-new")), true);
    // No learner screen names an id or the words behind the machinery.
    const words = m.root.textContent;
    for (const jargon of ["exhibit", "generat", "y1", "model"])
      assert.equal(words.toLowerCase().includes(jargon), false, jargon);
  }),
);

test(
  "while a check is open a slide's placeholder says when it goes up",
  withView((m) => {
    m.view.render(
      state({
        shown: [
          card("y1", { state: "ready", afterCheck: true }),
          card("y2", { state: "making", afterCheck: true }),
        ],
      }),
    );
    assert.deepEqual(
      m.byClass("live-slide-after").map((e) => e.textContent),
      [LIVE_SLIDE_AFTER_CHECK, LIVE_SLIDE_AFTER_CHECK],
    );
    assert.equal(m.byClass("live-slide-note").length, 0);
    // Answered: the line goes.
    m.view.render(state({ shown: [card("y2", { state: "making" })] }));
    assert.equal(m.byClass("live-slide-after").length, 0);
  }),
);

// ---------------------------------------------------------------------------
// Text that is read once goes away once it has been read or acted on
// ---------------------------------------------------------------------------

/** Runs a test with the timers faked, so nothing waits for real. */
const withFakeTimers =
  (run: (m: Mounted) => void | Promise<void>) => async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await withView(run)();
    } finally {
      mock.timers.reset();
    }
  };

test(
  "the composer shows no label and no key hint, before or after a send",
  withView((m) => {
    m.view.render(state());
    const box = m.composer();
    assert.equal(m.byClass("classroom-hint").length, 0);
    assert.equal(m.byClass("classroom-label").length, 0);
    assert.equal(m.all().filter((e) => e.tag === "label").length, 0);
    assert.equal(box.getAttribute("aria-describedby"), null);
    assert.equal(box.getAttribute("aria-label"), "Message to your tutor");
    const page = m.root.textContent;
    assert.equal(page.includes("Say something"), false);
    assert.equal(page.includes("Press Enter to send"), false);
    box.value = "Why a queue?";
    box.dispatch("input");
    m.key("Enter", box);
    assert.deepEqual(m.calls, [["say", "Why a queue?"]]);
    assert.equal(m.byClass("classroom-hint").length, 0);
    assert.equal(m.root.textContent.includes("Press Enter to send"), false);
  }),
);

test("a refused message stays in the box and the composer still has no hint", () => {
  const m = mounted({ onSay: () => false });
  try {
    m.view.render(state());
    const box = m.composer();
    box.value = "Hello";
    box.dispatch("input");
    m.key("Enter", box);
    assert.equal(box.value, "Hello", "refused: the text is kept");
    assert.equal(m.byClass("classroom-hint").length, 0);
  } finally {
    m.restore();
  }
});

test(
  "'Press Space to resume' shows on the first pause only; 'Paused' stays",
  withView((m) => {
    const hint = m.one("classroom-paused-hint");
    const shell = m.one("classroom-paused");
    const title = m.one("classroom-paused-title");
    m.view.render(state({ phase: "paused" }));
    assert.equal(shell.hidden, false);
    assert.equal(title.textContent, "Paused");
    assert.equal(hint.textContent, "Press Space to resume");
    assert.equal(hint.hidden, false);
    // Another render of the same pause keeps it.
    m.view.render(state({ phase: "paused", elapsedMs: 70_000 }));
    assert.equal(hint.hidden, false);

    m.view.render(state());
    assert.equal(shell.hidden, true);
    m.view.render(state({ phase: "paused" }));
    assert.equal(shell.hidden, false);
    assert.equal(title.textContent, "Paused");
    assert.equal(title.hidden, false);
    assert.equal(hint.hidden, true, "the second pause has no hint");
  }),
);

test(
  "after a verdict the choices are hidden; the next check has them again",
  withView((m) => {
    const check = {
      id: "c1",
      kind: "choice" as const,
      prompt: "Which end does a queue remove from?",
      options: [
        { id: "a", text: "The front" },
        { id: "b", text: "The back" },
      ],
    };
    m.view.render(state({ phase: "check", check }));
    const choices = m.one("classroom-choices");
    assert.equal(visible(choices), true);
    assert.equal(m.byClass("classroom-choice").length, 2);

    m.view.render(
      state({ phase: "teaching", check: { ...check, verdict: "right" } }),
    );
    assert.equal(choices.hidden, true);
    assert.equal(visible(m.one("classroom-verdict")), true);
    assert.equal(m.one("classroom-verdict").textContent, "Right");
    assert.equal(visible(m.one("classroom-check-prompt")), true);

    const next = {
      ...check,
      id: "c2",
      options: [
        { id: "a", text: "Yes" },
        { id: "b", text: "No" },
      ],
    };
    m.view.render(state({ phase: "check", check: next }));
    assert.equal(visible(choices), true);
    assert.deepEqual(
      m.byClass("classroom-choice").map((b) => b.textContent),
      ["Yes", "No"],
    );
    assert.equal(m.one("classroom-verdict").hidden, true);
  }),
);

const noVoice = { on: true, available: false };

test(
  "the voice-off notice shows for six seconds, once, and stays hidden after",
  withFakeTimers((m) => {
    const notice = m.one("classroom-notice");
    m.view.render(state());
    assert.equal(notice.hidden, true, "voice works: nothing to say");

    m.view.render(state({ voice: noVoice }));
    assert.equal(notice.hidden, false);
    assert.equal(
      notice.textContent,
      "Voice off: what your tutor says is in the conversation.",
    );
    // More renders do not start the clock again.
    mock.timers.tick(LIVE_VOICE_NOTICE_MS - 1);
    m.view.render(state({ voice: noVoice }));
    assert.equal(notice.hidden, false, "just before the six seconds");
    mock.timers.tick(1);
    assert.equal(notice.hidden, true);
    assert.equal(notice.textContent, "");
    assert.equal(
      m.one("classroom-mute").disabled,
      true,
      "the button is the lasting cue",
    );

    // Back and gone again: it is not shown a second time.
    m.view.render(state());
    m.view.render(state({ voice: noVoice }));
    assert.equal(notice.hidden, true);
    mock.timers.tick(LIVE_VOICE_NOTICE_MS * 2);
    assert.equal(notice.hidden, true);
  }),
);

test(
  "the voice-off notice does not come back when voice returns before it ran out",
  withFakeTimers((m) => {
    const notice = m.one("classroom-notice");
    m.view.render(state({ voice: noVoice }));
    assert.equal(notice.hidden, false);
    mock.timers.tick(2000);
    m.view.render(state());
    assert.equal(notice.hidden, true);
    m.view.render(state({ voice: noVoice }));
    assert.equal(notice.hidden, true);
  }),
);

test("destroying the view clears the voice-off notice timer", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const m = mounted();
  try {
    m.view.render(state({ voice: noVoice }));
    const notice = m.one("classroom-notice");
    assert.equal(notice.hidden, false);
    m.view.destroy();
    // Were the timer still pending it would hide the notice now.
    mock.timers.tick(LIVE_VOICE_NOTICE_MS);
    assert.equal(notice.hidden, false);
  } finally {
    m.restore();
    mock.timers.reset();
  }
});

const madeSlide = (id: string): LiveViewExhibit => ({
  ...exhibit(id, `slide ${id}`),
  made: { canPutAway: true },
});

test(
  "the 'New' label goes eight seconds after it was first shown and does not return",
  withFakeTimers((m) => {
    m.view.render(state({ shown: [madeSlide("y1")] }));
    const badge = () => m.one("live-slide-new");
    assert.equal(visible(badge()), true);
    assert.equal(badge().textContent, LIVE_SLIDE_NEW);
    mock.timers.tick(LIVE_SLIDE_NEW_MS - 1);
    // A render in between does not restart the eight seconds.
    m.view.render(state({ shown: [madeSlide("y1")], elapsedMs: 70_000 }));
    assert.equal(visible(badge()), true, "just before the eight seconds");
    mock.timers.tick(1);
    assert.equal(visible(badge()), false);
    assert.ok(m.button(LIVE_SLIDE_PUT_AWAY), "Put away stays");

    m.view.render(
      state({ shown: [madeSlide("y1")], elapsedMs: 80_000, covered: 3 }),
    );
    assert.equal(visible(badge()), false, "it does not come back");
    // The slide leaves and returns: its label has been seen already.
    m.view.render(state({ shown: [] }));
    m.view.render(state({ shown: [madeSlide("y1")] }));
    assert.equal(
      m.byClass("live-slide-new").every((b) => !visible(b)),
      true,
    );

    // Another slide has a label of its own, and its own eight seconds.
    m.view.render(state({ shown: [madeSlide("y1"), madeSlide("y2")] }));
    const fresh = m.byClass("live-slide-new").filter(visible);
    assert.equal(fresh.length, 1);
    mock.timers.tick(LIVE_SLIDE_NEW_MS);
    assert.equal(m.byClass("live-slide-new").filter(visible).length, 0);
  }),
);

test("destroying the view clears the 'New' label timers", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const m = mounted();
  try {
    m.view.render(state({ shown: [madeSlide("y1")] }));
    const badge = m.one("live-slide-new");
    assert.equal(badge.hidden, false);
    m.view.destroy();
    mock.timers.tick(LIVE_SLIDE_NEW_MS);
    assert.equal(badge.hidden, false, "a pending timer would have hidden it");
  } finally {
    m.restore();
    mock.timers.reset();
  }
});

test(
  "the loading screen says the current class is kept only when there is one to go back to",
  withView((m) => {
    const loading = { phase: "preparing" as const, progress: { lines: [] } };
    m.view.render(state(loading));
    assert.ok(!m.root.textContent.includes(LIVE_CANCEL_KEEPS));
    m.view.render(state({ phase: "listening" }));
    m.view.render(state({ ...loading, progress: { lines: [], keeps: true } }));
    assert.ok(m.root.textContent.includes(LIVE_CANCEL_KEEPS));
  }),
);

test("clicking Send gives the focus back to the message box", async () => {
  const m = mounted({ onSay: () => true });
  try {
    m.view.render(state({ phase: "listening" }));
    const box = m.composer();
    const send = m.byLabel("Send message")!;
    box.value = "Why a queue?";
    box.dispatch("input");
    // A real click focuses the button first.
    send.focus();
    send.click();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(doc.activeElement, box);
  } finally {
    m.restore();
  }
});
