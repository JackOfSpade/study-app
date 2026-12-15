/**
 * The study workspace's own controls: its status line, its save indicator and
 * the buttons that start, retry, re-review and regenerate a question. The
 * terminal that shows the question stays with the application shell, which
 * this reaches through a small host.
 */
import { assess, canRegenerate, checkBridge, regenerateQuestion } from "./ai";
import { $, setText } from "./dom";
import { encounterKey } from "./learner";
import type { Encounter, StudyRecord, Roadmap } from "./model";
import {
  nextWorkspaceQuestion,
  workspaceAssessment,
  workspaceQuestion,
  workspaceSelectedQuestion,
} from "./study-workspace";
import type { LectureDue, PlanStatus } from "./learning-home";
import type { LessonHome } from "./lesson-cards";
import { createStudyWorkspaceView } from "./study-workspace-view";

interface StudySessionHost {
  /** The current record: an import replaces it. */
  studyRecord(): StudyRecord;
  roadmap: Roadmap;
  /** Saves the record; false when the save failed. */
  persist(): Promise<boolean>;
  /** The last save failure, or "" when the last save worked. */
  saveError(): string;
  /** Whether a question is open in the terminal. */
  terminalOpen(): boolean;
  /** The question the workspace is showing or preparing. */
  displayedQuestion(): Encounter | undefined;
  /** Record this as the learner's latest question. */
  rememberQuestion(e: Encounter): void;
  /** Open this question in the workspace's terminal. */
  openTerminal(e: Encounter): void;
  /** A question was discarded for a new one: drop what was drawn for it. */
  questionDiscarded?(e: Encounter): void;
  /** Ask for this question's problem, joining a request already under way. */
  prepareQuestion(e: Encounter): Promise<void>;
  /** Retry whatever the latest question was waiting for. */
  resumeQuestions(): void;
  log(type: string, data?: unknown): void;
  /** Asked before a new question starts; true means the host took over (it
   * shows its own card) and no question should start now. */
  beforeNewQuestion?(): Promise<boolean>;
  /** Adds the TypeScript track (the home's Add card). */
  onAddTsTrack?(): void;
  /** "Quiz me" on a done topic ("PY:T05"). */
  onQuizTopic?(key: string): void;
  /** "Read the cheat sheet" on a done topic; absent until cheat sheets exist. */
  onCheatSheet?(key: string): void;
  /** "Update what you know about this topic" on the current topic. */
  onKnowTopic?(key: string): void;
  /** What the route planner is doing, for the home's status line. */
  planStatus?(): PlanStatus;
  /** The current topic's class still to take, for the home's "class N". */
  lectureDue?(): LectureDue | undefined;
  /** The home's lessons: the list, the one-off lesson form and its actions. */
  lessons?: LessonHome;
}

export function installStudySession(host: StudySessionHost) {
  const { roadmap } = host;
  let starting = false,
    /** The learn-first hook is being asked. */
    checking = false,
    saving = false,
    saveGeneration = 0,
    /** Start next was asked while a save ran; it runs when the save ends. */
    nextRequested = false,
    /** The status line only clears a message it wrote itself. */
    statusShown = false;

  const view = createStudyWorkspaceView(
    $("#study-workspace"),
    roadmap,
    () => ({
      studyRecord: host.studyRecord(),
      starting,
      saving,
      saveError: host.saveError(),
      terminalOpen: host.terminalOpen(),
    }),
    {
      onAddTsTrack: host.onAddTsTrack ? () => host.onAddTsTrack?.() : undefined,
      onQuizTopic: (key) => host.onQuizTopic?.(key),
      onCheatSheet: (key) => {
        if (host.onCheatSheet) host.onCheatSheet(key);
        else setText("#study-message", "Cheat sheets are being added.");
      },
      onKnowTopic: (key) => host.onKnowTopic?.(key),
      ...(host.lessons ? { lessons: host.lessons } : {}),
      planStatus: () => host.planStatus?.() ?? "idle",
      lectureDue: () => host.lectureDue?.(),
    },
  );

  function renderWorkspace() {
    view.render();
    const studyRecord = host.studyRecord();
    // Offered beside the skill map, for the question that is waiting there.
    const waiting = workspaceQuestion(studyRecord);
    $("#study-regenerate").hidden = !(
      !starting &&
      waiting &&
      canRegenerate(studyRecord, waiting)
    );
  }

  /** What the study view says about the question being prepared. It only clears
   * a message it wrote itself, so other notices on the line are left alone. */
  function renderStatus() {
    if (!host.studyRecord().studyWorkspace?.enabled) {
      statusShown = false;
      return;
    }
    const e = host.displayedQuestion();
    const failed = !!e && !e.generation && (!!e.error || !!e.pendingGeneration);
    const text = !e
      ? ""
      : e.generation
        ? "Preparing your next study question…"
        : failed
          ? (e.error ?? "Preparation was interrupted. Retry the saved request.")
          : "";
    $("#study-question-retry").hidden = !failed;
    if (text) {
      setText("#study-message", text);
      statusShown = true;
    } else if (statusShown) {
      setText("#study-message", "");
      statusShown = false;
    }
  }

  function render() {
    renderWorkspace();
    renderStatus();
  }

  /** Save, showing the workspace's saving indicator until the newest save ends. */
  async function save() {
    const generation = ++saveGeneration;
    const savedRecord = host.studyRecord();
    if (savedRecord.studyWorkspace?.enabled) {
      saving = true;
      renderWorkspace();
    }
    await host.persist();
    // The newest save clears the indicator even when an import replaced the
    // record meanwhile; nothing else would.
    if (generation !== saveGeneration) return;
    saving = false;
    if (host.studyRecord().studyWorkspace?.enabled) renderWorkspace();
    if (nextRequested) {
      nextRequested = false;
      void onNext();
    }
  }

  /** A question's preparation moved on: show it and keep it. */
  function questionChanged() {
    renderStatus();
    void save();
  }

  $("#study-question-retry").onclick = () => {
    const e = host.displayedQuestion();
    if (!e) return;
    void checkBridge().then(() => {
      host.resumeQuestions();
      void host.prepareQuestion(e);
    });
  };
  $("#study-save-retry").onclick = () => void save();
  // The button lives inside the re-rendered home, so it is reached by delegation.
  const onNext = async () => {
    if (starting || checking) return;
    const studyRecord = host.studyRecord();
    // Reopen an unfinished question rather than starting another.
    const unfinished = workspaceQuestion(studyRecord);
    if (unfinished) {
      if (host.terminalOpen()) view.showQuestion();
      else {
        host.openTerminal(unfinished);
        render();
      }
      return;
    }
    if (host.beforeNewQuestion) {
      checking = true;
      let handled = false;
      try {
        handled = await host.beforeNewQuestion();
      } catch {
        handled = false;
      } finally {
        checking = false;
      }
      if (handled) return;
    }
    await startQuestion();
  };
  $("#study-progress").addEventListener("click", (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(
      "#study-next",
    );
    if (button && !button.disabled) void onNext();
  });
  /** Runs Start next now, or once the save in flight finishes (the button is
   * disabled while saving, so a click would be dropped). */
  function requestNext() {
    if (starting || checking) return;
    if (saving) {
      nextRequested = true;
      return;
    }
    void onNext();
  }
  /** Starts the next question as the start button does, without the
   * learn-first hook. Returns a reason when no question can start. */
  function begin(): string | undefined {
    if (starting || checking) return "A question is already being prepared.";
    if (workspaceQuestion(host.studyRecord()))
      return "Finish your open question first.";
    void startQuestion();
    return undefined;
  }
  async function startQuestion() {
    const studyRecord = host.studyRecord();
    starting = true;
    setText("#study-message", "");
    statusShown = false;
    try {
      const e = nextWorkspaceQuestion(studyRecord, roadmap);
      studyRecord.studyWorkspace!.encounter = encounterKey(e);
      host.rememberQuestion(e);
      host.openTerminal(e);
      await host.prepareQuestion(e);
    } catch (error) {
      setText("#study-message", String(error));
    } finally {
      starting = false;
      render();
      void host.persist();
    }
  }
  $("#study-review-retry").onclick = async () => {
    const button = $<HTMLButtonElement>("#study-review-retry");
    if (button.disabled) return;
    button.disabled = true;
    try {
      // The status read at load may be stale: a retry against it would fail
      // at once as "connection unavailable" without reaching the relay.
      await checkBridge();
      const studyRecord = host.studyRecord();
      const a = workspaceAssessment(studyRecord);
      const e = workspaceSelectedQuestion(studyRecord);
      if (!a || !e) return;
      const pending = assess(
        studyRecord,
        e,
        roadmap,
        a.evidenceCutoffSequence,
        true,
      );
      // The request is captured before its answer: a reload now resends it.
      void save();
      await pending;
    } finally {
      button.disabled = false;
      questionChanged();
    }
  };
  $("#study-regenerate").onclick = () => {
    const studyRecord = host.studyRecord();
    const e = workspaceQuestion(studyRecord);
    if (!e || starting || !canRegenerate(studyRecord, e)) return;
    if (
      e.tutor.some((m) => m.kind === "human") &&
      !confirm(
        "Write a new question on this topic? This question and your conversation are discarded. Your skill map does not change.",
      )
    )
      return;
    const title = e.problem?.title;
    if (!regenerateQuestion(studyRecord, e, roadmap)) return;
    host.log("question-regenerated", { encounter: e.id, title });
    // An open drawing editor would write the old drawing back as the draft.
    host.questionDiscarded?.(e);
    // The new question opens as it is written, as a started one does.
    host.openTerminal(e);
    render();
    void host.prepareQuestion(e).finally(() => {
      renderWorkspace();
      void host.persist();
    });
    void host.persist();
  };

  return {
    render,
    renderWorkspace,
    renderStatus,
    save,
    questionChanged,
    startQuestion: begin,
    requestNext,
  };
}
