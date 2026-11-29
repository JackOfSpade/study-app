/**
 * The board in the question screen (docs/BOARD.md, "Where it shows"): the
 * board panel beside the question, the dialog that enlarges it, and the
 * composer's drawing controls. The pure helpers at the top touch no DOM, so
 * node can test them; the DOM is only reached from inside the create*
 * functions. Everything the model or the learner wrote reaches the page
 * through textContent or the board-figure node tree, never as markup.
 */
import { sceneAt } from "../scripts/lib/board-schema.mjs";
import type {
  BoardChangeRecord,
  BoardElement,
} from "../scripts/lib/board-schema.mjs";
import { boardSvg, boardTextVersion } from "./board-figure";
import { build, createBoardEditor } from "./board-editor";
import type { BoardEditor } from "./board-editor";
import {
  boardRecords,
  boardVersion,
  currentBoard,
  drawingRequired,
} from "./board-state";
import type { Encounter } from "./model";

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** The longest label a reference carries. */
export const REFERENCE_LABEL_MAX = 40;

const nameOf = (el: BoardElement): string => {
  const named = "label" in el ? el.label : "text" in el ? el.text : undefined;
  return typeof named === "string" ? named : "";
};

/** The reference a click on an element writes into the message:
 * `[board:id "label"]`. Quotes inside the label become apostrophes, runs of
 * white space one space, and a label over 40 characters ends in an ellipsis
 * at the 40th. An element without a label is `[board:id]`. */
export function referenceToken(el: BoardElement): string {
  const clean = nameOf(el).replace(/"/g, "'").replace(/\s+/g, " ").trim();
  const label =
    clean.length > REFERENCE_LABEL_MAX
      ? `${clean.slice(0, REFERENCE_LABEL_MAX - 1).trimEnd()}…`
      : clean;
  return label ? `[board:${el.id} "${label}"]` : `[board:${el.id}]`;
}

/** The text with the token written over the selection: a space before it
 * unless it starts the text or follows white space, and one space after.
 * `cursor` is where the caret goes, after that space. */
export function insertAtCursor(
  value: string,
  start: number,
  end: number,
  token: string,
): { value: string; cursor: number } {
  const clamp = (n: number) =>
    Math.min(value.length, Math.max(0, Number.isFinite(n) ? Math.floor(n) : 0));
  const from = Math.min(clamp(start), clamp(end));
  const to = Math.max(clamp(start), clamp(end));
  const before = value.slice(0, from);
  const lead = before !== "" && !/\s$/.test(before) ? " " : "";
  const inserted = `${lead}${token} `;
  return {
    value: `${before}${inserted}${value.slice(to)}`,
    cursor: before.length + inserted.length,
  };
}

/** The elements a change added, with the highest step among them (0 when
 * none has a step). Elements from earlier changes lose their step, so a
 * step reveal on the shown change never hides what was already there. */
export function sceneForVersion(
  records: readonly BoardChangeRecord[],
  version: number,
): { elements: BoardElement[]; steps: number } {
  if (version < 0) return { elements: [], steps: 0 };
  const scene = sceneAt(records, version);
  const earlier = records
    .map((r) => r.version)
    .filter((v) => v < version)
    .reduce((a, b) => Math.max(a, b), -1);
  const before = new Set(
    (earlier < 0 ? [] : sceneAt(records, earlier)).map((el) => el.id),
  );
  let steps = 0;
  const elements = scene.map((el) => {
    if (el.step === undefined) return el;
    if (!before.has(el.id)) {
      steps = Math.max(steps, el.step);
      return el;
    }
    const copy = { ...el } as BoardElement;
    delete copy.step;
    return copy;
  });
  return { elements, steps };
}

/** What the panel shows: the newest version, the one on screen and, for a
 * change with steps, how many steps are revealed (undefined shows all). */
export interface PanelState {
  latest: number;
  version: number;
  step: number | undefined;
}

/** The version and step to show after the records change. A new latest
 * version (or a first look at the question) shows that version, at step 1
 * when its change has steps. Otherwise the learner's choice stays, kept
 * inside what exists. */
export function panelState(
  records: readonly BoardChangeRecord[],
  previous?: PanelState,
): PanelState {
  const versions = records.map((r) => r.version);
  const latest = versions.reduce((a, b) => Math.max(a, b), -1);
  if (latest < 0) return { latest: -1, version: -1, step: undefined };
  if (!previous || previous.latest !== latest) {
    const { steps } = sceneForVersion(records, latest);
    return { latest, version: latest, step: steps > 0 ? 1 : undefined };
  }
  const version = versions.includes(previous.version)
    ? previous.version
    : latest;
  const { steps } = sceneForVersion(records, version);
  const step =
    steps > 0 && previous.step !== undefined
      ? Math.min(steps, Math.max(1, previous.step))
      : undefined;
  return { latest, version, step };
}

/** The board as a learner drawing was made: the elements of the version it
 * was drawn over (none for a blank canvas), then the learner's own. */
export function drawingThumbElements(
  e: Pick<Encounter, "problem" | "board">,
  drawing: { base: number; elements: readonly BoardElement[] },
): BoardElement[] {
  const base = drawing.base >= 0 ? currentBoard(e, drawing.base) : [];
  return [...base, ...drawing.elements];
}

// ---------------------------------------------------------------------------
// The board panel and its dialog
// ---------------------------------------------------------------------------

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const makeButton = (text: string, className = "quiet") => {
  const b = make("button", className, text);
  b.type = "button";
  return b;
};

export interface BoardPanelHost {
  /** The question open in the terminal. */
  openEncounter(): Encounter | undefined;
  /** The message field a clicked element is referenced in. */
  composer(): HTMLTextAreaElement;
  /** Save the draft soon (the reference changed it). */
  saveDraft(): void;
}

export function createBoardPanel(host: BoardPanelHost) {
  const root = document.getElementById("board-panel") as HTMLElement;
  const title = make("h3", "board-title", "Board");
  title.id = "board-title";
  const enlarge = makeButton("Enlarge");
  enlarge.classList.add("board-enlarge");
  const head = make("div", "board-head");
  head.append(title, enlarge);

  const versionRow = make("div", "board-versions");
  const earlier = makeButton("Earlier");
  const later = makeButton("Later");
  const versionLabel = make("span", "board-version-label");
  versionLabel.setAttribute("role", "status");
  versionRow.append(earlier, versionLabel, later);

  const stepRow = make("div", "board-steps");
  const stepLabel = make("span", "board-step-label");
  const nextStep = makeButton("Next step");
  const allSteps = makeButton("Show all");
  stepRow.append(stepLabel, nextStep, allSteps);

  const figure = make("div", "board-figure");
  const text = make("details", "board-text");
  text.append(make("summary", undefined, "Text version"));
  const textBody = make("div", "board-text-body");
  text.append(textBody);
  root.replaceChildren(head, versionRow, stepRow, figure, text);

  // The dialog that shows the board, or a learner's drawing, at full width.
  const dialog = make("dialog", "board-dialog");
  dialog.setAttribute("aria-labelledby", "board-dialog-title");
  const dialogHead = make("div", "board-dialog-head");
  const dialogTitle = make("h3", undefined, "Board");
  dialogTitle.id = "board-dialog-title";
  const dialogClose = makeButton("Close");
  dialogHead.append(dialogTitle, dialogClose);
  const dialogFigure = make("div", "board-figure board-dialog-figure");
  dialog.append(dialogHead, dialogFigure);
  document.body.append(dialog);
  /** Whether the dialog shows the panel's board and follows it. */
  let following = false;
  dialogClose.addEventListener("click", () => dialog.close());
  // A click on the backdrop lands on the dialog element itself.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    following = false;
  });

  function paintDialog(
    name: string,
    elements: readonly BoardElement[],
    step: number | undefined,
  ) {
    dialogTitle.textContent = name;
    dialogFigure.replaceChildren(
      build(
        boardSvg(elements, {
          uid: "board-dialog",
          title: name,
          ...(step !== undefined ? { step } : {}),
        }),
      ),
    );
  }

  let state: PanelState | undefined;
  let stateFor: string | undefined;
  let shown: BoardElement[] = [];
  let shownKey = "";
  let drawingOpen = false;

  /** Write the shown version into the panel (and a dialog following it). */
  function paint(records: readonly BoardChangeRecord[], s: PanelState) {
    const { elements, steps } = sceneForVersion(records, s.version);
    shown = elements;
    const index = records.findIndex((r) => r.version === s.version);
    const record = records[index];
    versionLabel.textContent = `Version ${index + 1} of ${records.length}${
      record?.summary ? ` · ${record.summary}` : ""
    }`;
    earlier.disabled = index <= 0;
    later.disabled = index < 0 || index >= records.length - 1;
    stepRow.hidden = steps === 0;
    stepLabel.textContent =
      s.step === undefined
        ? `All ${steps} steps shown`
        : `Step ${s.step} of ${steps}`;
    nextStep.disabled = s.step === undefined || s.step >= steps;
    allSteps.disabled = s.step === undefined;
    const name = `Board, version ${index + 1} of ${records.length}`;
    figure.replaceChildren(
      build(
        boardSvg(elements, {
          uid: "board-panel",
          title: name,
          interactive: true,
          ...(s.step !== undefined ? { step: s.step } : {}),
        }),
      ),
    );
    const step = s.step;
    textBody.replaceChildren(
      build(
        boardTextVersion(
          elements.filter(
            (el) =>
              step === undefined || el.step === undefined || el.step <= step,
          ),
        ),
      ),
    );
    if (dialog.open && following) paintDialog(name, elements, s.step);
  }

  /** Bring the panel up to date with the encounter. `drawing` hides it while
   * the editor shows the board underneath. Nothing is rebuilt unless the
   * encounter, the versions, the shown version or the step changed. */
  function render(e: Encounter, drawing = drawingOpen) {
    drawingOpen = drawing;
    const records = boardRecords(e);
    if (records.length === 0) {
      state = undefined;
      stateFor = undefined;
      shownKey = "";
      root.hidden = true;
      return;
    }
    state = panelState(records, stateFor === e.id ? state : undefined);
    stateFor = e.id;
    root.hidden = drawing;
    if (drawing) return;
    const key = `${e.id}|${records
      .map((r) => `${r.version}:${r.ops.length}`)
      .join(",")}|${state.version}|${state.step ?? "all"}`;
    if (key === shownKey) return;
    shownKey = key;
    paint(records, state);
  }

  /** Show a version (the "Show" button under a tutor message, Earlier and
   * Later). */
  function show(version: number) {
    const e = host.openEncounter();
    if (!e) return;
    const records = boardRecords(e);
    if (!records.some((r) => r.version === version)) return;
    state = {
      latest: boardVersion(e),
      version,
      step: undefined,
    };
    stateFor = e.id;
    render(e);
    root.scrollIntoView?.({ block: "nearest" });
  }

  function move(by: number) {
    const e = host.openEncounter();
    if (!e || !state) return;
    const versions = boardRecords(e).map((r) => r.version);
    const next = versions[versions.indexOf(state.version) + by];
    if (next !== undefined) show(next);
  }
  earlier.addEventListener("click", () => move(-1));
  later.addEventListener("click", () => move(1));
  nextStep.addEventListener("click", () => {
    const e = host.openEncounter();
    if (!e || !state || state.step === undefined) return;
    state = { ...state, step: state.step + 1 };
    render(e);
  });
  allSteps.addEventListener("click", () => {
    const e = host.openEncounter();
    if (!e || !state) return;
    state = { ...state, step: undefined };
    render(e);
  });
  enlarge.addEventListener("click", () => {
    if (!state) return;
    following = true;
    const e = host.openEncounter();
    if (!e) return;
    const records = boardRecords(e);
    const index = records.findIndex((r) => r.version === state?.version);
    paintDialog(
      `Board, version ${index + 1} of ${records.length}`,
      shown,
      state.step,
    );
    if (!dialog.open) dialog.showModal();
  });

  /** A click on a board element writes its reference at the composer's
   * cursor and returns the learner to the message. */
  function reference(target: EventTarget | null) {
    const group =
      target instanceof Element ? target.closest("[data-board-index]") : null;
    const e = host.openEncounter();
    const el = group
      ? shown[Number(group.getAttribute("data-board-index"))]
      : undefined;
    if (!e || !el) return;
    const composer = host.composer();
    const at = insertAtCursor(
      composer.value,
      composer.selectionStart ?? composer.value.length,
      composer.selectionEnd ?? composer.value.length,
      referenceToken(el),
    );
    composer.value = at.value;
    e.chatDraft = at.value;
    host.saveDraft();
    composer.focus();
    composer.setSelectionRange(at.cursor, at.cursor);
  }
  figure.addEventListener("click", (event) => reference(event.target));
  figure.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    reference(event.target);
  });

  return {
    render,
    show,
    /** Open the dialog on a learner's drawing composition. */
    openDrawing(elements: readonly BoardElement[]) {
      following = false;
      paintDialog("Your drawing", elements, undefined);
      if (!dialog.open) dialog.showModal();
    },
  };
}

// ---------------------------------------------------------------------------
// The composer's drawing controls
// ---------------------------------------------------------------------------

export interface DrawComposerHost {
  openEncounter(): Encounter | undefined;
  /** Save the draft soon. */
  saveDraft(): void;
  /** Re-render the terminal (the chip and the panel follow the draft). */
  render(): void;
}

export function createDrawComposer(host: DrawComposerHost) {
  const area = document.getElementById("board-draw") as HTMLElement;
  const toggle = document.getElementById("draw-toggle") as HTMLButtonElement;
  const chip = document.getElementById("drawing-chip") as HTMLElement;
  const cue = document.getElementById("drawing-cue") as HTMLElement;
  const edit = document.getElementById("drawing-edit") as HTMLButtonElement;
  const remove = document.getElementById("drawing-remove") as HTMLButtonElement;
  let editor: BoardEditor | undefined;
  let editorKey = "";
  /** The question whose editor is open, if any. */
  let openFor: string | undefined;
  let mounting = false;

  const hasDraft = (e: Encounter) => (e.drawingDraft?.length ?? 0) > 0;

  /** Keep the learner's marks on the encounter. A draft drawn over an older
   * board version is still restored over the latest board: the marks stay
   * where the learner put them, and the base is recorded only for reference. */
  function store(e: Encounter, elements: readonly BoardElement[]) {
    if (elements.length > 0) {
      e.drawingDraft = [...elements];
      e.drawingDraftBase = boardVersion(e);
    } else {
      delete e.drawingDraft;
      delete e.drawingDraftBase;
    }
    host.saveDraft();
  }

  function mount(e: Encounter, initial: readonly BoardElement[]) {
    editor?.destroy();
    area.replaceChildren();
    const id = e.id;
    mounting = true;
    try {
      editor = createBoardEditor(area, {
        base: currentBoard(e),
        baseVersion: boardVersion(e),
        initial,
        label: "Your drawing over the board",
        onChange: (elements) => {
          const current = host.openEncounter();
          if (mounting || !current || current.id !== id) return;
          store(current, elements);
          host.render();
        },
      });
    } finally {
      mounting = false;
    }
    editorKey = `${e.id}|${boardVersion(e)}`;
  }

  /** Bring the controls up to date; says whether the editor is open. */
  function render(e: Encounter): boolean {
    const required = drawingRequired(e);
    cue.hidden = !required;
    toggle.classList.toggle("is-required", required);
    chip.hidden = !hasDraft(e);
    if (openFor !== undefined && openFor !== e.id) openFor = undefined;
    const open = openFor === e.id;
    area.hidden = !open;
    toggle.setAttribute("aria-pressed", String(open));
    if (open) {
      const key = `${e.id}|${boardVersion(e)}`;
      // The board changed under the editor: the learner's layer stays and the
      // editor is rebuilt over the new board.
      if (!editor) mount(e, e.drawingDraft ?? []);
      else if (key !== editorKey) mount(e, editor.elements());
    } else if (editor) {
      editor.destroy();
      editor = undefined;
      area.replaceChildren();
    }
    return open;
  }

  function open(e: Encounter) {
    openFor = e.id;
    host.render();
    editor?.focus();
    area.scrollIntoView?.({ block: "nearest" });
  }

  toggle.addEventListener("click", () => {
    const e = host.openEncounter();
    if (!e) return;
    if (openFor === e.id) {
      openFor = undefined;
      host.render();
    } else open(e);
  });
  edit.addEventListener("click", () => {
    const e = host.openEncounter();
    if (e) open(e);
  });
  remove.addEventListener("click", () => {
    const e = host.openEncounter();
    if (!e || !confirm("Remove your drawing?")) return;
    discard(e);
    host.render();
  });

  /** The drawing a message would carry: what the editor holds, or the saved
   * draft. Undefined when nothing is drawn. */
  function pending(
    e: Encounter,
  ): { base: number; elements: BoardElement[] } | undefined {
    const elements =
      openFor === e.id && editor ? editor.elements() : (e.drawingDraft ?? []);
    return elements.length > 0
      ? { base: boardVersion(e), elements: [...elements] }
      : undefined;
  }

  /** Drop the drawing and close the editor (after a send, or Remove). */
  function discard(e: Encounter) {
    if (openFor === e.id) openFor = undefined;
    store(e, []);
  }

  return { render, pending, discard };
}
