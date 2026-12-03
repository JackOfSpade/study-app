/**
 * The "What you know" block: a free-text note about a topic, what the tutor
 * made of it, and the controls around it. It is drawn into the skill map's
 * topic panel and into the "Tell the tutor what you know" dialog. Both are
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
  /** An answer to the tutor's follow-up; undefined skips the question. */
  answer(key: string, text: string | undefined): void;
}

export interface KnowFocus {
  ctl: string;
  start: number | null;
  end: number | null;
}

export const NOTE_LABEL =
  "Tell the tutor what you already know about this topic, and what you don't";
export const NOTE_PLACEHOLDER =
  "e.g. I know what a binary tree is, but not how to sort one.";

const NOTE_MAX = 2000;

export type KnowBlocks = ReturnType<typeof createKnowBlocks>;

export function createKnowBlocks(host: KnowHost, refresh: () => void) {
  const drafts = new Map<string, string>();
  const adding = new Set<string>();

  const ctl = (key: string, field: string) => `${key}|${field}`;

  function textbox(
    scope: string,
    key: string,
    field: "note" | "answer",
    label: string,
  ) {
    const id = `know-${scope}-${field}-${key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    return `<label class="know-label" for="${esc(id)}">${esc(label)}</label><textarea id="${esc(id)}" class="know-text" rows="3" maxlength="${NOTE_MAX}" data-know-ctl="${esc(ctl(key, field))}" data-know-draft="${esc(ctl(key, field))}"${field === "note" ? ` placeholder="${esc(NOTE_PLACEHOLDER)}"` : ""}></textarea>`;
  }

  const action = (key: string, field: string, label: string, cls = "") =>
    `<button type="button" class="know-button${cls ? ` ${cls}` : ""}" data-know-act="${field}" data-know-key="${esc(key)}" data-know-ctl="${esc(ctl(key, field))}">${esc(label)}</button>`;

  /** The block for one topic. `scope` keeps element ids unique per surface. */
  function html(key: string, scope: string): string {
    const note = host.notes()[key];
    const legacy = host.ratings()[key];
    const parts: string[] = [`<span class="study-label">What you know</span>`];
    const status = (text: string) =>
      `<p class="know-status" role="status" aria-live="polite" tabindex="-1" data-know-ctl="${esc(ctl(key, "status"))}">${esc(text)}</p>`;
    if (!note || adding.has(key)) {
      if (!note && legacy)
        parts.push(
          `<p class="know-legacy">Earlier you rated this: ${esc(RATING_LABELS[legacy.rating])}</p>`,
        );
      parts.push(textbox(scope, key, "note", NOTE_LABEL));
      parts.push(
        `<div class="know-row">${action(key, "save", "Save")}${note ? action(key, "cancel", "Cancel", "quiet") : ""}</div>`,
      );
      if (!host.canRead() && !note) parts.push(status(NO_INTAKE_CAPABILITY));
      else parts.push(status(""));
      return `<div class="know-block" data-know-block="${esc(key)}">${parts.join("")}</div>`;
    }
    const profile = note.profile;
    if (note.state === "pending") {
      parts.push(status("The tutor is reading your note…"));
    } else if (note.state === "failed") {
      parts.push(
        status("Your note is saved, but the tutor couldn't read it yet."),
      );
      parts.push(
        `<div class="know-row">${action(key, "retry", "Retry")}</div>`,
      );
    } else if (profile) {
      parts.push(status(""));
      parts.push(`<p class="know-summary">${esc(profile.summary)}</p>`);
      if (!host.canRead())
        parts.push(`<p class="know-note">${esc(NO_INTAKE_CAPABILITY)}</p>`);
    } else if (!host.canRead()) {
      parts.push(status(NO_INTAKE_CAPABILITY));
    } else {
      parts.push(status("The tutor hasn't read your note yet."));
      parts.push(
        `<div class="know-row">${action(key, "retry", "Retry")}</div>`,
      );
    }
    const words = note.conversation.filter((t) => t.role === "learner");
    parts.push(
      `<details class="know-words"><summary>What you told the tutor</summary>${words
        .map((t) => `<p>${esc(t.text)}</p>`)
        .join("")}</details>`,
    );
    if (note.state === "ready" && profile?.followUp) {
      parts.push(
        `<p class="know-question">${esc(profile.followUp)}</p>`,
        textbox(scope, key, "answer", "Your answer"),
        `<div class="know-row">${action(key, "answer", "Answer")}${action(key, "skip", "Skip", "quiet")}</div>`,
      );
    }
    if (note.state !== "pending")
      parts.push(
        `<div class="know-row">${action(key, "more", "Add more", "quiet")}</div>`,
      );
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
        case "more":
          adding.add(key);
          refresh();
          focusCtl(container, ctl(key, "note"));
          return;
        case "cancel":
          adding.delete(key);
          drafts.delete(ctl(key, "note"));
          refresh();
          focusCtl(container, ctl(key, "more"));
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

  return { html, recommended, capture, restore, bind };
}
