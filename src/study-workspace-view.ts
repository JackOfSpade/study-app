import { attachHandDrag, loadOrder, saveOrder } from "./lesson-hand";
import { setNodeText } from "./dom";
import { localDate } from "./learner";
import {
  learningHomeHtml,
  routeChangeTimeLeft,
  type HomeView,
  type LectureDue,
  type LessonPanel,
  type PlanStatus,
} from "./learning-home";
import type { LessonCard, LessonHome } from "./lesson-cards";
import type { StudyRecord, Roadmap } from "./model";
import {
  workspaceAssessment,
  workspaceQuestion,
  workspaceSelectedQuestion,
} from "./study-workspace";

/** How long the "Learning result received and saved." line stays. */
const SAVE_RESULT_MS = 4000;

interface WorkspaceViewState {
  studyRecord: StudyRecord;
  starting: boolean;
  saving: boolean;
  saveError: string;
  /** Whether the question terminal is showing; a closed one can be resumed. */
  terminalOpen: boolean;
}

/** What the home's buttons call back into. */
interface WorkspaceViewHost {
  /** Offers the "Add the TypeScript track" card while the roadmap has none. */
  onAddTsTrack?(): void;
  /** "Quiz me" on a done topic's key ("PY:T05"). */
  onQuizTopic?(key: string): void;
  /** "Read the cheat sheet" on a done topic's key. */
  onCheatSheet?(key: string): void;
  /** "Update what you know about this topic" on the current topic's key. */
  onKnowTopic?(key: string): void;
  /** What the route planner is doing. */
  planStatus?(): PlanStatus;
  /** The current topic's class still to take ("Next: … · class N"). */
  lectureDue?(): LectureDue | undefined;
  /** The lessons the home lists and the "Learn something new" form starts. */
  lessons?: LessonHome;
}

/** Study-only presentation and disclosure state; learning mutations stay in the model. */
export function createStudyWorkspaceView(
  root: HTMLElement,
  roadmap: Roadmap,
  readState: () => WorkspaceViewState,
  host?: WorkspaceViewHost,
) {
  const progress = root.querySelector<HTMLElement>("#study-progress")!;
  const reviewRetry = root.querySelector<HTMLElement>("#study-review-retry")!;
  const saveRetry = root.querySelector<HTMLElement>("#study-save-retry")!;
  const saveStatus = root.querySelector<HTMLElement>("#study-save-status")!;
  let writtenHtml = "";
  /** Questions whose success line has had its time: it stays gone. */
  const saveExpired = new Set<string>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimerFor: string | undefined;
  let routeTimer: ReturnType<typeof setTimeout> | undefined;
  function clearSaveTimer() {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = undefined;
    saveTimerFor = undefined;
  }
  /** Repaints once the stored route-change message is due to go. */
  function scheduleRouteChange(studyRecord: StudyRecord) {
    if (routeTimer !== undefined) clearTimeout(routeTimer);
    routeTimer = undefined;
    const left = routeChangeTimeLeft(studyRecord);
    if (left === undefined) return;
    routeTimer = setTimeout(
      () => {
        routeTimer = undefined;
        render();
      },
      Math.max(left, 0) + 1,
    );
  }
  let homeView: HomeView = "home";
  // The lessons list and the new-lesson form live here, not in the DOM, so a
  // rewrite of the home never loses what the learner typed.
  let cards: LessonCard[] = [];
  let cardsJson = "[]";
  let loading = false;
  let reload = false;
  const draft = { request: "", known: "" };
  let quickBusy = false;
  let quickMessage = "";
  let discarding: string | undefined;
  let panel: LessonPanel = "closed";
  let hadNext = false;
  let order = loadOrder();
  const hand = attachHandDrag(progress, (next) => {
    // Cards not on screen just now keep their place at the end.
    order = [...next, ...order.filter((slot) => !next.includes(slot))];
    saveOrder(order);
    render();
  });
  function loadCards() {
    const lessons = host?.lessons;
    if (!lessons) return;
    if (loading) {
      reload = true;
      return;
    }
    loading = true;
    const done = () => {
      loading = false;
      if (reload) {
        reload = false;
        loadCards();
      }
    };
    lessons.list().then((list) => {
      const json = JSON.stringify(list);
      const changed = json !== cardsJson;
      if (changed) {
        cardsJson = json;
        cards = list;
      }
      done();
      if (changed) render();
    }, done);
  }
  /** Shows or hides the form's steps in place, so typing keeps its focus. */
  function syncQuickForm() {
    const hasRequest = !!draft.request.trim();
    const hasKnown = !!draft.known.trim();
    const set = (selector: string, hidden: boolean) => {
      const node = progress.querySelector<HTMLElement>(selector);
      if (node) node.hidden = hidden;
    };
    set("#lesson-known-step", !hasRequest);
    set("#lesson-nothing", !hasRequest || hasKnown);
    set("#lesson-start", !hasRequest || !hasKnown);
    const button = progress.querySelector<HTMLButtonElement>("#lesson-start");
    if (button) button.disabled = quickBusy;
  }
  async function startLesson() {
    const lessons = host?.lessons;
    const request = draft.request.trim();
    const known = draft.known.trim();
    if (!lessons || quickBusy || !request || !known) return;
    quickBusy = true;
    quickMessage = "";
    render();
    let result: Awaited<ReturnType<LessonHome["start"]>>;
    try {
      result = await lessons.start(request, known);
    } catch {
      result = { ok: false, reason: "The lesson could not be started." };
    }
    quickBusy = false;
    if (result.ok) {
      draft.request = "";
      draft.known = "";
      quickMessage = "";
      panel = "closed";
    } else quickMessage = result.reason;
    render();
  }
  progress.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || panel === "closed") return;
    panel = "closed";
    focusAfter = "#lesson-oneoff";
    render();
  });
  progress.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    if (target.id === "lesson-request") draft.request = target.value;
    else if (target.id === "lesson-known") draft.known = target.value;
    else return;
    syncQuickForm();
  });
  /** Where focus goes after the next rewrite, when the clicked button is gone. */
  let focusAfter: string | undefined;
  // While a terminal is open the learner may switch between it and the home;
  // the choice lasts until another question is opened or the terminal closes.
  let chosen: "map" | "question" | undefined;
  let shownFor: string | undefined;
  const mapPeek = root.querySelector<HTMLButtonElement>("#study-map-peek")!;
  mapPeek.onclick = () => {
    chosen = mapPeek.dataset.target === "map" ? "map" : "question";
    render();
  };

  // The choices have done their job once a class or a question takes over, so
  // the hub comes back with them closed. (Unit tests have no observer.)
  if (typeof MutationObserver === "function")
    new MutationObserver(() => {
      if (root.dataset.lesson === "open") panel = "closed";
      render();
    }).observe(root, { attributeFilter: ["data-lesson"] });

  /** A selector that finds the focused control again after a rewrite. */
  function focusSelector(node: Element | null): string | undefined {
    if (!(node instanceof HTMLElement) || !progress.contains(node))
      return undefined;
    if (node.id) return `#${node.id}`;
    for (const name of [
      "homeView",
      "cheatSheet",
      "quizTopic",
      "knowTopic",
      "lessonSlot",
    ] as const) {
      const value = node.dataset[name];
      if (value === undefined) continue;
      const attribute = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
      return `[data-${attribute}="${CSS.escape(value)}"]`;
    }
    return undefined;
  }

  progress.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const lessonKey = (attribute: string) => {
      const node = (event.target as Element).closest<HTMLElement>(
        `[${attribute}]`,
      );
      return node && progress.contains(node)
        ? (node.getAttribute(attribute) ?? "")
        : undefined;
    };
    const openKey = lessonKey("data-lesson-open");
    if (openKey !== undefined) {
      host?.lessons?.open(openKey);
      return;
    }
    const discardKey = lessonKey("data-lesson-discard");
    if (discardKey !== undefined) {
      discarding = discardKey;
      focusAfter = `[data-lesson-discard-confirm="${CSS.escape(discardKey)}"]`;
      render();
      return;
    }
    const cancelKey = lessonKey("data-lesson-discard-cancel");
    if (cancelKey !== undefined) {
      discarding = undefined;
      focusAfter = `[data-lesson-discard="${CSS.escape(cancelKey)}"]`;
      render();
      return;
    }
    const confirmKey = lessonKey("data-lesson-discard-confirm");
    if (confirmKey !== undefined) {
      discarding = undefined;
      const lessons = host?.lessons;
      void (async () => {
        try {
          await lessons?.remove(confirmKey);
        } catch {
          // The list below shows what is really still there.
        }
        loadCards();
        render();
      })();
      return;
    }
    if (event.target.closest("[data-lesson-oneoff]")) {
      panel = "oneoff";
      focusAfter = "#lesson-request";
      render();
      return;
    }
    if (event.target.closest("[data-lesson-back]")) {
      panel = "closed";
      focusAfter = "#lesson-oneoff";
      render();
      return;
    }
    if (event.target.closest("[data-lesson-nothing]")) {
      draft.known = "Nothing yet";
      const field =
        progress.querySelector<HTMLTextAreaElement>("#lesson-known");
      if (field) field.value = draft.known;
      syncQuickForm();
      return;
    }
    if (event.target.closest("[data-lesson-start]")) {
      void startLesson();
      return;
    }
    if (event.target.closest("[data-add-track]")) {
      host?.onAddTsTrack?.();
      return;
    }
    const cheat = event.target.closest<HTMLElement>("[data-cheat-sheet]");
    if (cheat && progress.contains(cheat)) {
      host?.onCheatSheet?.(cheat.dataset.cheatSheet ?? "");
      return;
    }
    const know = event.target.closest<HTMLElement>("[data-know-topic]");
    if (know && progress.contains(know)) {
      host?.onKnowTopic?.(know.dataset.knowTopic ?? "");
      return;
    }
    const quiz = event.target.closest<HTMLElement>("[data-quiz-topic]");
    if (quiz && progress.contains(quiz)) {
      host?.onQuizTopic?.(quiz.dataset.quizTopic ?? "");
      return;
    }
    const switcher = event.target.closest<HTMLElement>("[data-home-view]");
    if (!switcher || !progress.contains(switcher)) return;
    const target = switcher.dataset.homeView;
    if (target !== "home" && target !== "review" && target !== "curriculum")
      return;
    const previous = homeView;
    homeView = target;
    focusAfter =
      target === "home"
        ? `[data-home-view="${previous}"]`
        : "[data-home-view='home']";
    render();
  });

  function renderHome(studyRecord: StudyRecord) {
    const lectureDue = host?.lectureDue?.();
    const html = learningHomeHtml(studyRecord, roadmap, homeView, localDate(), {
      offerTsTrack: !!host?.onAddTsTrack,
      plan: host?.planStatus?.() ?? "idle",
      ...(lectureDue ? { lectureDue } : {}),
      ...(host?.lessons
        ? {
            lessons: cards,
            quick: {
              draft: { ...draft },
              busy: quickBusy,
              message: quickMessage,
            },
            ...(discarding ? { discarding } : {}),
            ...(workspaceQuestion(studyRecord)
              ? { question: "Your question" }
              : {}),
            panel,
            order,
          }
        : {}),
    });
    // A rewrite would drop the card in the air; the drop renders again.
    if (hand.dragging()) return;
    if (writtenHtml === html) {
      focusAfter = undefined;
      return;
    }
    const focused = focusSelector(document.activeElement);
    const active = document.activeElement;
    const caret =
      active?.tagName === "TEXTAREA" && progress.contains(active)
        ? [
            (active as HTMLTextAreaElement).selectionStart,
            (active as HTMLTextAreaElement).selectionEnd,
          ]
        : undefined;
    const opened = [
      ...progress.querySelectorAll<HTMLElement>("details[open]"),
    ].map(
      (node) => node.closest<HTMLElement>("[data-step-key]")?.dataset.stepKey,
    );
    progress.innerHTML = html;
    writtenHtml = html;
    for (const node of progress.querySelectorAll<HTMLElement>(
      "[data-step-key]",
    ))
      if (opened.includes(node.dataset.stepKey))
        node.querySelector("details")?.setAttribute("open", "");
    let refocus = focusAfter ?? focused;
    focusAfter = undefined;
    const nextNow = !!progress.querySelector("#study-next");
    if (
      !refocus &&
      nextNow &&
      !hadNext &&
      (!active || active === document.body)
    )
      refocus = "#study-next";
    hadNext = nextNow;
    if (refocus) {
      const target = progress.querySelector<HTMLElement>(refocus);
      target?.focus({ preventScroll: true });
      if (caret && target?.tagName === "TEXTAREA")
        (target as HTMLTextAreaElement).setSelectionRange(
          caret[0] ?? 0,
          caret[1] ?? 0,
        );
    }
  }

  function render() {
    const { studyRecord, starting, saving, saveError, terminalOpen } =
      readState();
    if (!studyRecord.studyWorkspace?.enabled) return;
    // One lookup per render: it scans every saved question.
    const current = workspaceQuestion(studyRecord);
    renderHome(studyRecord);
    if (homeView === "home") loadCards();
    scheduleRouteChange(studyRecord);
    // The path's home replaces the old gap list (docs/LEARNING_PATH.md §1).
    root.toggleAttribute(
      "data-path",
      !!studyRecord.study.learner?.learningPath,
    );

    const assessment = workspaceAssessment(studyRecord);
    const selected = workspaceSelectedQuestion(studyRecord);
    // An open question takes the place of the home, and keeps it after the
    // question is done: the conversation says so and the learner leaves when
    // ready. The toolbar button shows the other one.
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
    if (view === "question") panel = "closed";
    mapPeek.hidden = !terminalOpen;
    mapPeek.textContent =
      view === "question"
        ? "Home"
        : current
          ? "Go to question →"
          : "Review the last question";
    mapPeek.dataset.target = view === "question" ? "map" : "question";
    // An unfinished question whose terminal was closed is resumed here, so
    // the learner can never be left without a way back to it.
    // While it is open behind the home, the same button goes back to it: the
    // home never shows a start button that does nothing.
    const resumable = !!current && !terminalOpen;
    const next = progress.querySelector<HTMLButtonElement>("#study-next");
    if (next) {
      next.disabled =
        starting ||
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
              ? "Back to your question"
              : "Continue curriculum",
      );
    }
    reviewRetry.hidden = assessment?.status !== "review-required";
    saveRetry.hidden = !saveError;
    const received = selected?.state === "consumed";
    // The success line is shown for a few seconds from when it first appears
    // for a question; a review that needs attention stays until handled.
    const attention = assessment?.status === "review-required";
    // A pending assessment is still changing, so its line stays until settled.
    const pending = assessment?.status === "pending";
    const quietable =
      !!received && !saving && !saveError && !attention && !pending;
    const questionId = selected?.id;
    if (quietable && questionId && !saveExpired.has(questionId)) {
      if (saveTimerFor !== questionId) {
        clearSaveTimer();
        saveTimerFor = questionId;
        saveTimer = setTimeout(() => {
          saveTimer = undefined;
          saveTimerFor = undefined;
          saveExpired.add(questionId);
          render();
        }, SAVE_RESULT_MS);
      }
    } else clearSaveTimer();
    const quiet = quietable && !!questionId && saveExpired.has(questionId);
    const savedText = `Learning result received and saved.${
      assessment?.status === "pending"
        ? " Progress assessment is pending."
        : assessment?.status === "review-required"
          ? " Progress review needs attention; retry below."
          : assessment?.status === "applied"
            ? " Progress assessment validated and saved."
            : ""
    }`;
    setNodeText(
      saveStatus,
      saveError ||
        (saving
          ? received
            ? "Saving learning result…"
            : "Saving study session…"
          : received && !quiet
            ? savedText
            : ""),
    );
    saveStatus.classList.toggle(
      "saved",
      !!received && !saving && !saveError && !quiet,
    );
  }
  /** Shows the open question in place of the home. */
  function showQuestion() {
    chosen = "question";
    render();
  }

  return { render, showQuestion };
}
