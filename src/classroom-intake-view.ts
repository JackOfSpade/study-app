/**
 * The "what you know" block: a free-text note about a topic, what the reader
 * made of it, and the controls around it. It is drawn into the skill map's
 * topic panel and into the topic question dialog (src/topic-questions.ts). Both are
 * re-rendered whenever the record changes, so half-typed text, the focused
 * control and the caret live here in memory and are put back after a render.
 */
import { NO_INTAKE_CAPABILITY } from "./classroom-intake";
import { RATING_LABELS } from "./classroom-types";
import type { NoteRecord, RatingRecord } from "./classroom-types";
import { escapeHtml as esc } from "./html";

export interface KnowHost {
  notes(): Record<string, NoteRecord>;
  /** Legacy self-ratings, shown as "Earlier you rated this". */
  ratings(): Record<string, RatingRecord>;
  canRead(): boolean;
  submit(key: string, text: string): void;
  retry(key: string): void;
  /** An answer to the follow-up question; undefined skips the question. */
  answer(key: string, text: string | undefined): void;
  /** "This is all new to me", offered beside Continue in the dialog scope. */
  markNew?(key: string): void;
}

export interface KnowFocus {
  ctl: string;
  start: number | null;
  end: number | null;
}

/** Where a block is the topic question dialog, whose title and detail
 * paragraph name its note box instead of a visible label. */
const DIALOG_SCOPE = "dialog";

const PANEL_NOTE_LABEL =
  "What do you already know about this topic, and what don't you?";

const NOTE_MAX = 2000;

/**
 * What the topic question dialog does after a refresh. It closes once the
 * intake it is waiting for has finished: Start next's dialog (`continues`)
 * always waits for one, the home's "Update what you know about this topic"
 * dialog opens on its note box over a note that is already read, so it waits
 * only once the learner has sent something from it. Close is offered on the
 * update dialog, and on Start next's dialog only while the reading has
 * failed: the note is saved, and the next Start next goes on from it. The
 * caller plays a short completion view before it actually closes.
 */
export function intakeDialogState(o: {
  note: Pick<NoteRecord, "state" | "profile"> | undefined;
  canRead: boolean;
  continues: boolean;
  submitted: boolean;
}): { close: boolean; closable: boolean } {
  const settled =
    !!o.note &&
    (!o.canRead ||
      (o.note.state === "ready" &&
        !!o.note.profile &&
        !o.note.profile.followUp));
  return {
    close: settled && (o.continues || o.submitted),
    closable: !o.continues || o.note?.state === "failed",
  };
}

/**
 * The dialog's title and detail paragraph. While the note box is showing the
 * dialog's own question and detail name it. Once the tutor asks a follow-up,
 * that question is the title and the static detail is hidden (undefined);
 * while the note is pending, failed or sent the detail is hidden too.
 */
export function intakeHeading(o: {
  note: Pick<NoteRecord, "state" | "profile"> | undefined;
  editing: boolean;
  ask: string;
  detail: string;
}): { title: string; detail: string | undefined } {
  if (!o.note || o.editing) return { title: o.ask, detail: o.detail };
  const followUp =
    o.note.state === "ready" ? o.note.profile?.followUp : undefined;
  if (followUp) return { title: followUp, detail: undefined };
  return { title: o.ask, detail: undefined };
}

export type KnowBlocks = ReturnType<typeof createKnowBlocks>;

export function createKnowBlocks(host: KnowHost, refresh: () => void) {
  const drafts = new Map<string, string>();
  const adding = new Set<string>();

  const ctl = (key: string, field: string) => `${key}|${field}`;

  /** A visible label, or none when the box is named by the dialog's text. */
  function textbox(
    scope: string,
    key: string,
    field: "note" | "answer",
    label?: string,
  ) {
    const id = `know-${scope}-${field}-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const name = label
      ? `<label class="know-label" for="${esc(id)}">${esc(label)}</label>`
      : "";
    const named = label
      ? ""
      : ` aria-labelledby="rate-topics-title rate-topics-detail"`;
    return `${name}<textarea id="${esc(id)}" class="know-text" rows="3" maxlength="${NOTE_MAX}"${named} data-know-ctl="${esc(ctl(key, field))}" data-know-draft="${esc(ctl(key, field))}"></textarea>`;
  }

  const action = (key: string, field: string, label: string, cls = "") =>
    `<button type="button" class="know-button${cls ? ` ${cls}` : ""}" data-know-act="${field}" data-know-key="${esc(key)}" data-know-ctl="${esc(ctl(key, field))}">${esc(label)}</button>`;

  /** The block for one topic. `scope` keeps element ids unique per surface. */
  function html(key: string, scope: string): string {
    const note = host.notes()[key];
    const legacy = host.ratings()[key];
    const parts: string[] = [];
    const status = (text: string) =>
      `<p class="know-status" role="status" aria-live="polite" tabindex="-1" data-know-ctl="${esc(ctl(key, "status"))}">${esc(text)}</p>`;
    if (!note || adding.has(key)) {
      if (!note && legacy)
        parts.push(
          `<p class="know-legacy">Earlier you rated this: ${esc(RATING_LABELS[legacy.rating])}</p>`,
        );
      parts.push(
        textbox(
          scope,
          key,
          "note",
          scope === DIALOG_SCOPE ? undefined : PANEL_NOTE_LABEL,
        ),
      );
      const brandNew =
        !note && scope === DIALOG_SCOPE && host.markNew
          ? `<button type="button" id="rate-topics-new" class="know-button quiet" data-know-act="new" data-know-key="${esc(key)}">This is all new to me</button>`
          : "";
      parts.push(
        `<div class="know-row">${action(key, "save", "Continue")}${brandNew}</div>`,
      );
      if (!host.canRead() && !note) parts.push(status(NO_INTAKE_CAPABILITY));
      else parts.push(status(""));
      return `<div class="know-block" data-know-block="${esc(key)}">${parts.join("")}</div>`;
    }
    const profile = note.profile;
    if (note.state === "pending") {
      parts.push(status("Reading your answer…"));
    } else if (note.state === "failed") {
      parts.push(
        status(
          `Your answer is saved, but it couldn't be read yet.${note.error ? ` ${note.error.slice(0, 300)}` : ""}`,
        ),
      );
      parts.push(
        `<div class="know-row">${action(key, "retry", "Retry")}</div>`,
      );
    } else if (profile) {
      parts.push(status(""));
      if (!host.canRead())
        parts.push(`<p class="know-note">${esc(NO_INTAKE_CAPABILITY)}</p>`);
    } else if (!host.canRead()) {
      parts.push(status(NO_INTAKE_CAPABILITY));
    } else {
      parts.push(status("Your answer hasn't been read yet."));
      parts.push(
        `<div class="know-row">${action(key, "retry", "Retry")}</div>`,
      );
    }
    if (note.state === "ready" && profile?.followUp) {
      parts.push(
        textbox(scope, key, "answer", "Your answer"),
        `<div class="know-row">${action(key, "answer", "Answer")}${action(key, "skip", "Skip", "quiet")}</div>`,
      );
    }
    return `<div class="know-block" data-know-block="${esc(key)}">${parts.join("")}</div>`;
  }

  /** Whether the topic's class is worth taking first. */
  function recommended(key: string): boolean {
    const note = host.notes()[key];
    if (note?.profile) return note.profile.level <= 1;
    const rating = host.ratings()[key]?.rating;
    return !note && rating !== undefined && rating <= 1;
  }

  function find(container: ParentNode, name: string) {
    return [...container.querySelectorAll<HTMLElement>("[data-know-ctl]")].find(
      (node) => node.dataset.knowCtl === name,
    );
  }

  function focusCtl(container: ParentNode, name: string) {
    const node = find(container, name);
    node?.focus({ preventScroll: true });
    return node;
  }

  /** The focused control inside `container`, with its caret. Take it before
   * the container's HTML is rewritten. */
  function capture(container: HTMLElement): KnowFocus | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !container.contains(active))
      return undefined;
    const name = active.dataset.knowCtl;
    if (!name) return undefined;
    return active instanceof HTMLTextAreaElement
      ? { ctl: name, start: active.selectionStart, end: active.selectionEnd }
      : { ctl: name, start: null, end: null };
  }

  /** Puts the drafts back into the fresh boxes, then the focus and caret. */
  function restore(container: HTMLElement, focus?: KnowFocus) {
    for (const area of container.querySelectorAll<HTMLTextAreaElement>(
      "textarea[data-know-draft]",
    )) {
      const saved = drafts.get(area.dataset.knowDraft ?? "");
      if (saved !== undefined) area.value = saved;
    }
    if (!focus) return;
    const node = find(container, focus.ctl);
    if (!node) return;
    node.focus({ preventScroll: true });
    if (
      node instanceof HTMLTextAreaElement &&
      focus.start !== null &&
      focus.end !== null
    )
      node.setSelectionRange(focus.start, focus.end);
  }

  /** Listens once on a container that holds blocks. */
  function bind(container: HTMLElement) {
    container.addEventListener("input", (event) => {
      const area = event.target;
      if (
        area instanceof HTMLTextAreaElement &&
        area.dataset.knowDraft !== undefined
      )
        drafts.set(area.dataset.knowDraft, area.value);
    });
    container.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>("[data-know-act]");
      if (!button || !container.contains(button)) return;
      const key = button.dataset.knowKey ?? "";
      const block =
        button.closest<HTMLElement>("[data-know-block]") ?? container;
      const text = (field: string) =>
        (
          find(block, ctl(key, field)) as HTMLTextAreaElement | undefined
        )?.value.trim() ?? "";
      switch (button.dataset.knowAct) {
        case "save": {
          const words = text("note");
          if (!words) {
            focusCtl(block, ctl(key, "note"));
            return;
          }
          drafts.delete(ctl(key, "note"));
          adding.delete(key);
          host.submit(key, words);
          refresh();
          focusCtl(container, ctl(key, "status"));
          return;
        }
        case "new":
          drafts.delete(ctl(key, "note"));
          adding.delete(key);
          host.markNew?.(key);
          return;
        case "retry":
          host.retry(key);
          refresh();
          focusCtl(container, ctl(key, "status"));
          return;
        case "answer": {
          const words = text("answer");
          if (!words) {
            focusCtl(block, ctl(key, "answer"));
            return;
          }
          drafts.delete(ctl(key, "answer"));
          host.answer(key, words);
          refresh();
          focusCtl(container, ctl(key, "status"));
          return;
        }
        case "skip":
          drafts.delete(ctl(key, "answer"));
          host.answer(key, undefined);
          refresh();
          focusCtl(container, ctl(key, "status"));
          return;
      }
    });
  }

  /** Shows the note box for a topic whose note already exists (the update
   * dialog opens on it). Submitting clears it. */
  function edit(key: string) {
    adding.add(key);
  }

  /** Whether the note box is showing for a topic that already has a note. */
  function editing(key: string): boolean {
    return adding.has(key);
  }

  return { html, recommended, capture, restore, bind, edit, editing };
}
