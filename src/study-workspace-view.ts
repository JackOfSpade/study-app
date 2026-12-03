import { setNodeText } from "./dom";
import type { Encounter, StudyRecord, Roadmap } from "./model";
import type { KnowBlocks } from "./classroom-intake-view";
import { studyMapHtml } from "./study-map";
import {
  workspaceAssessment,
  workspaceQuestion,
  workspaceSelectedQuestion,
} from "./study-workspace";
import {
  playProgressReveal,
  readMapSnapshot,
  type MapSnapshot,
} from "./study-progress-reveal";
import { latestTopicAssessment } from "./topic-assessment";

interface WorkspaceViewState {
  studyRecord: StudyRecord;
  starting: boolean;
  saving: boolean;
  saveError: string;
  /** Whether the question terminal is showing; a closed one can be resumed. */
  terminalOpen: boolean;
}

/** What the map's "What you know" blocks and class button call back into. */
export interface WorkspaceViewHost {
  know: KnowBlocks;
  onTakeClass(key: string): void;
  /** Offers the "Add the TypeScript track" card while the roadmap has none. */
  onAddTsTrack?(): void;
}

const topicKey = (node: HTMLElement) =>
  `${node.dataset.topicKey}/D${node.dataset.tier}`;

/** Study-only presentation and disclosure state; learning mutations stay in the model. */
export function createStudyWorkspaceView(
  root: HTMLElement,
  roadmap: Roadmap,
  readState: () => WorkspaceViewState,
  host?: WorkspaceViewHost,
) {
  const progress = root.querySelector<HTMLElement>("#study-progress")!;
  const next = root.querySelector<HTMLButtonElement>("#study-next")!;
  const reviewRetry = root.querySelector<HTMLElement>("#study-review-retry")!;
  const saveRetry = root.querySelector<HTMLElement>("#study-save-retry")!;
  const saveStatus = root.querySelector<HTMLElement>("#study-save-status")!;
  const expanded = new Set<string>();
  let writtenHtml = "";
  let topics: HTMLElement[] = [];
  let tabStop: string | undefined;
  // Pre-question map state, kept until that question's assessment is applied.
  let baseline: { id: string; snapshot: MapSnapshot } | undefined;
  let reveal: { cancel(): void } | undefined;
  // A finished question's reveal, held until the map is on screen.
  let pendingReveal: { snapshot: MapSnapshot; outcomes: string[] } | undefined;
  // While a terminal is open the learner may switch between it and the map;
  // the choice lasts until another question is opened or the terminal closes.
  let chosen: "map" | "question" | undefined;
  let shownFor: string | undefined;
  const mapPeek = root.querySelector<HTMLButtonElement>("#study-map-peek")!;
  mapPeek.onclick = () => {
    chosen = mapPeek.dataset.target === "map" ? "map" : "question";
    render();
  };
  const reducedMotion = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Header height changes only on reflow. Measuring it on each UI tick caused
  // a read/write layout cycle for every topic even when nothing had changed.
  const sizes = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const button = entry.target as HTMLElement;
      const node = button.closest<HTMLElement>(".study-map-topic");
      const height = entry.borderBoxSize[0]?.blockSize;
      if (node && height !== undefined)
        node.style.setProperty("--study-topic-junction", `${height / 2}px`);
    }
  });

  function updateTabStop() {
    if (!topics.some((node) => topicKey(node) === tabStop))
      tabStop = topicKey(
        topics.find((node) => node.classList.contains("is-current")) ??
          topics[0],
      );
    for (const node of topics) {
      const button = node.querySelector<HTMLButtonElement>(
        "[data-study-topic-toggle]",
      )!;
      button.tabIndex = topicKey(node) === tabStop ? 0 : -1;
    }
  }

  /** The open topics' saved assessments; `open` is the unfinished question. */
  function renderAssessments(
    open = workspaceQuestion(readState().studyRecord),
  ) {
    const { studyRecord } = readState();
    const current = open?.problem?.contract;
    for (const node of topics) {
      const topicId = node.dataset.topicKey ?? "";
      const tier = Number(node.dataset.tier);
      const button = node.querySelector<HTMLElement>(
        "[data-study-topic-toggle]",
      )!;
      const panel = node.querySelector<HTMLElement>(
        ".study-topic-assessment-panel",
      )!;
      const open = expanded.has(topicKey(node));
      button.setAttribute("aria-expanded", String(open));
      panel.hidden = !open;
      if (!open) continue;
      const record = latestTopicAssessment(
        studyRecord.study,
        topicId,
        roadmap.sourceHash,
      );
      const date = record ? new Date(record.updatedAt).toLocaleString() : "";
      const text = (selector: string, value: string) => {
        const node = panel.querySelector(selector);
        if (node) setNodeText(node, value);
      };
      text(
        ".study-topic-assessment-meta",
        `Tier ${tier}${record && record.depth !== tier ? ` · Latest assessment after a Tier ${record.depth} question` : ""}${date ? ` · Updated ${date}` : ""}`,
      );
      const inProgress = current?.objectiveIds.some(
        (id) => id.split(".")[0] === topicId,
      );
      text(
        ".study-topic-assessment-status",
        record?.sourceHash && record.sourceHash !== roadmap.sourceHash
          ? "The roadmap has changed since this assessment was written."
          : record && inProgress
            ? "A question on this topic is in progress. This assessment updates when it finishes."
            : "",
      );
      text(
        ".study-topic-assessment-body",
        record?.text ??
          "No AI assessment saved yet. This topic’s assessment updates after you finish a question on it.",
      );
    }
  }

  host?.know.bind(progress);
  progress.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-add-track-review]")) {
      host?.onAddTsTrack?.();
      return;
    }
    const take = event.target.closest<HTMLElement>("[data-class-topic]");
    if (take && progress.contains(take)) {
      host?.onTakeClass(take.dataset.classTopic ?? "");
      return;
    }
    const node = event.target
      .closest("[data-study-topic-toggle]")
      ?.closest<HTMLElement>(".study-map-topic");
    if (!node) return;
    const key = topicKey(node);
    if (expanded.has(key)) expanded.delete(key);
    else expanded.add(key);
    tabStop = key;
    updateTabStop();
    renderAssessments();
  });
  // One map tab stop avoids dozens of stops between the primary study controls.
  progress.addEventListener("keydown", (event) => {
    if (!(event.target instanceof Element)) return;
    const node = event.target
      .closest("[data-study-topic-toggle]")
      ?.closest<HTMLElement>(".study-map-topic");
    if (!node || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = topics.indexOf(node);
    let target: number;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        target = (index + 1) % topics.length;
        break;
      case "ArrowUp":
      case "ArrowLeft":
        target = (index + topics.length - 1) % topics.length;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = topics.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    tabStop = topicKey(topics[target]);
    updateTabStop();
    topics[target]
      .querySelector<HTMLElement>("[data-study-topic-toggle]")!
      .focus({ preventScroll: true });
    topics[target].scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  function render() {
    const { studyRecord, starting, saving, saveError, terminalOpen } =
      readState();
    if (!studyRecord.studyWorkspace?.enabled) return;
    // One lookup per render: it scans every saved question.
    const open: Encounter | undefined = workspaceQuestion(studyRecord);
    const html = studyMapHtml(
      studyRecord,
      roadmap,
      open?.problem?.contract,
      host?.know,
      !!host?.onAddTsTrack,
    );
    const needBaseline = !!open && baseline?.id !== open.id;
    // Take the baseline from the DOM before any rewrite, so it reflects the
    // state the learner saw when the question began.
    if (needBaseline) pendingReveal = undefined;
    if (needBaseline && progress.querySelector(".study-map-topic"))
      baseline = { id: open.id, snapshot: readMapSnapshot(progress) };
    if (writtenHtml !== html) {
      // The rewritten DOM already holds the final state.
      reveal?.cancel();
      reveal = undefined;
      const previousMarker =
        progress.querySelector<HTMLElement>(".study-skill-map")?.dataset
          .currentMarker;
      const positions = new Map(
        [...progress.querySelectorAll<HTMLElement>(".study-map-scroll")].map(
          (node) => [node.dataset.tier, node.scrollTop],
        ),
      );
      const focused = document.activeElement;
      const focusedTopic =
        focused instanceof HTMLElement && progress.contains(focused)
          ? focused.closest<HTMLElement>(".study-map-topic")
          : undefined;
      const knowFocus = host?.know.capture(progress);
      const focusedKey =
        focusedTopic && !knowFocus ? topicKey(focusedTopic) : undefined;
      sizes.disconnect();
      progress.innerHTML = html;
      writtenHtml = html;
      topics = [...progress.querySelectorAll<HTMLElement>(".study-map-topic")];
      if (topics.length) updateTabStop();
      renderAssessments(open);
      for (const node of topics) {
        sizes.observe(node.querySelector("[data-study-topic-toggle]")!);
        if (topicKey(node) === focusedKey)
          node.querySelector<HTMLElement>("[data-study-topic-toggle]")!.focus({
            preventScroll: true,
          });
      }
      host?.know.restore(progress, knowFocus);
      for (const scroller of progress.querySelectorAll<HTMLElement>(
        ".study-map-scroll",
      ))
        scroller.scrollTop = positions.get(scroller.dataset.tier) ?? 0;
      const marker =
        progress.querySelector<HTMLElement>(".study-skill-map")?.dataset
          .currentMarker;
      const currentTopic = progress.querySelector<HTMLElement>(
        ".study-map-topic.is-current",
      );
      const scroller = currentTopic?.closest(".study-map-scroll");
      if (
        marker?.startsWith("issued:") &&
        marker !== previousMarker &&
        currentTopic &&
        scroller
      )
        scroller.scrollTop +=
          currentTopic.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top -
          24;
    } else renderAssessments(open);
    if (needBaseline && baseline?.id !== open.id)
      baseline = { id: open.id, snapshot: readMapSnapshot(progress) };

    const current = open;
    const assessment = workspaceAssessment(studyRecord);
    const selected = workspaceSelectedQuestion(studyRecord);
    if (
      baseline &&
      selected?.id === baseline.id &&
      assessment?.status === "applied"
    ) {
      pendingReveal = {
        snapshot: baseline.snapshot,
        // An assisted part is reported by how much help it needed.
        outcomes: assessment.findings.map((finding) =>
          finding.outcome === "assisted"
            ? (finding.assistance ?? "assisted")
            : finding.outcome,
        ),
      };
      baseline = undefined;
    }
    // An open question takes the place of the skill map, and keeps it after
    // the question is done: the conversation says so and the learner leaves
    // when ready. The toolbar button shows the other one.
    const shown = terminalOpen ? (selected?.id ?? "") : undefined;
    if (shownFor !== shown) {
      shownFor = shown;
      chosen = undefined;
    }
    const view = terminalOpen ? (chosen ?? "question") : "map";
    if (root.dataset.view !== view) {
      root.dataset.view = view;
      // Both views start at the top: nothing is scrolled to any more.
      window.scrollTo({ top: 0, behavior: "auto" });
    }
    // The reveal waits for the map, which a finished question no longer
    // brings back by itself.
    if (pendingReveal && view === "map") {
      const { snapshot, outcomes } = pendingReveal;
      pendingReveal = undefined;
      reveal?.cancel();
      reveal = playProgressReveal(progress, snapshot, {
        reducedMotion: reducedMotion(),
        outcomes,
        // Deferred so the button is already re-enabled by this render. Any
        // key skips the reveal, so never pull focus out of a visible text
        // field the learner is typing in.
        onDone: () =>
          queueMicrotask(() => {
            const active = document.activeElement;
            const typing =
              active instanceof HTMLElement &&
              active.getClientRects().length > 0 &&
              (active instanceof HTMLTextAreaElement ||
                active instanceof HTMLInputElement ||
                active.isContentEditable);
            if (!typing) next.focus({ preventScroll: true });
          }),
      });
    }
    mapPeek.hidden = !terminalOpen;
    mapPeek.textContent =
      view === "question"
        ? "Skill map"
        : current
          ? "Go to question →"
          : "Review the last question";
    mapPeek.dataset.target = view === "question" ? "map" : "question";
    // An unfinished question whose terminal was closed is resumed here, so
    // the learner can never be left without a way back to it.
    const resumable = !!current && !terminalOpen;
    next.disabled =
      starting ||
      (!!current && !resumable) ||
      saving ||
      !!saveError ||
      (assessment !== undefined && assessment.status !== "applied");
    setNodeText(
      next,
      starting
        ? "Preparing question…"
        : resumable
          ? "Resume question"
          : current
            ? "Question in progress"
            : "Start next question",
    );
    reviewRetry.hidden = assessment?.status !== "review-required";
    saveRetry.hidden = !saveError;
    const received =
      workspaceSelectedQuestion(studyRecord)?.state === "consumed";
    setNodeText(
      saveStatus,
      saveError ||
        (saving
          ? received
            ? "Saving learning result…"
            : "Saving study session…"
          : received
            ? `Learning result received and saved.${
                assessment?.status === "pending"
                  ? " Progress assessment is pending."
                  : assessment?.status === "review-required"
                    ? " Progress review needs attention; retry below."
                    : assessment?.status === "applied"
                      ? " Progress assessment validated and saved."
                      : ""
              }`
            : ""),
    );
    saveStatus.classList.toggle("saved", !!received && !saving && !saveError);
  }
  return { render };
}
