import { composeRoadmap } from "./roadmap-ts";
import { addTsTrack } from "./add-ts-track";
import tsPart from "./curriculum-parts/ts-track.md?raw";
import {
  checkBridge,
  ensureProblem,
  generatingEncounter,
  generationProgress,
  offeredHelp,
  presentMessages,
  presentProblem,
  releaseRetiredChatRequests,
  resumableGeneration,
  retryTutorRequest,
  seedGapPractice,
  send,
  status,
  watchStreamingReplies,
} from "./ai";
import { bridgeRequest, verdictRequest } from "./bridge-client";
import { createVerdictJudge } from "./live-judge-host";
import { assess } from "./learning-assessment";
import { resumableAssessments, resumableTutorRequest } from "./resume-work";
import { mountBugReport } from "./bug-report";
import {
  activateCareerFocus,
  focusOf,
  savedCareerFocus,
} from "./career-profile";
import { connectionSteps } from "./connection-steps";
import { initialStudy, syncLearningView } from "./curriculum";
import { appliedScale, displayScale } from "./display-scale";
import { voiceChoice } from "./tutor-voice";
import {
  $,
  download,
  formatElapsed,
  setHtml,
  setNodeText,
  setText,
} from "./dom";
import { executionText } from "./execution-presentation";
import { PREVIEW_MAX_CHARS, PREVIEW_URL } from "./execution";
import studyShell from "./study-shell.html?raw";
import { escapeHtml as escape } from "./html";
import { createInspector } from "./inspector-panel";
import { encounterKey, localDate } from "./learner";
import type { KnowledgeGapRecord } from "./knowledge-probe";
import { createLessons } from "./lesson";
import { createLessonSurface, type LessonSurface } from "./lesson-surface";
import { lessonStore } from "./lesson-store";
import { moveToLiveStudy } from "./live-study";
import { nextPartReady, openPart, questionHtml } from "./question-parts";
import {
  allEncounters,
  type Contract,
  type Encounter,
  type StudyRecord,
  type Roadmap,
} from "./model";
import {
  decode,
  encode,
  exportRecoveryBackup,
  load,
  recover,
  rejectedCopy,
  save,
  SAVE_SERIAL_KEY,
  SAVED_ELSEWHERE,
  savedElsewhere,
  saveFailureNotice,
  useSaveVault,
} from "./persistence";
import { httpVault } from "./save-vault";
import { backUpDatabases, restoreDatabases } from "./database-vault";
import { durableLogStorage, RunLogs } from "./run-logs";
import { watchStudyEvents } from "./study-events";
import { readDurable, writeDurable } from "./storage";
import { installStudySession } from "./study-session";
import {
  enterStudyWorkspace,
  gapPracticeQuestion,
  startPathFresh,
  workspaceAssessment,
  workspaceQuestion,
  workspaceSelectedQuestion,
} from "./study-workspace";
import "./style.css";
import "./study-workspace.css";
import "./lesson.css";
import "./classroom.css";
import { createClassroom, validateDeck } from "./classroom";
import { createClassroomStore } from "./classroom-store";
import {
  createLiveClass,
  LIVE_CLASSES_UNREAD,
  liveClassStatus,
  opensAsLive,
} from "./live-class";
import { validateStoredPlan } from "./live-prepare";
import { classroomTopics, contractTopic } from "./classroom-triage";
import { buildAttemptRecord } from "./attempt-record";
import { createCheatSheets } from "./cheat-sheet";
import { cheatSheetHtml } from "./cheat-sheet-view";
import "./cheat-sheet.css";
import {
  contractTopicKey,
  createTopicClasses,
  homeClassDue,
  latestClass,
  latestFailureAt,
  laterClassDue,
  nextLessonDecision,
  readFailureCode,
  readTopicClass,
  startNextStep,
  startNextUnread,
  type TopicClass,
} from "./learning-flow";
import {
  createClassPlanGate,
  createPathPlanner,
  pendingAttemptTopic,
} from "./path-planner";
import {
  currentPathStep,
  enableLearningPath,
  pathSteps,
  requestRecheck,
} from "./learning-path";
import { roadmapTrack, roadmapTracks, type TrackId } from "./tracks";
import { createIntake } from "./classroom-intake";
import {
  createKnowBlocks,
  intakeDialogState,
  intakeHeading,
} from "./classroom-intake-view";
import { topicQuestion } from "./topic-questions";
import { topicKey } from "./classroom-types";
import type { ClassroomTopic, Rating, RatingRecord } from "./classroom-types";
import { QUICK_LIMITS, QUICK_TRACK, isQuickTopicKey } from "./lesson-cards";
import type { LessonHome } from "./lesson-cards";
import {
  cleanQuickText,
  lessonListSummary,
  newQuickTopic,
} from "./quick-lesson";
import { lectureOfKey } from "./live-series";
import { eligible as eligibleContract } from "./curriculum";
import "./board.css";
import "./board-editor.css";
import "./board-panel.css";
import { createBoardPanel, createDrawComposer } from "./board-panel";
import { picturesInUse, prunePictures } from "./drawing-images";
import {
  createTerminalPanels,
  dialogueStatus,
  provenanceText,
  speakerLabel,
  submitComposer,
} from "./terminal-panels";
import { tsTrackChanged, type LectureDue } from "./learning-home";
import { settleRequest } from "./terminal-request";
import { emptyRecord } from "./record";
import { installTracedGlyphs } from "./hand/trace-glyphs";

// The tutor's hand writes any character its tables lack by tracing it from
// the page's font; set once, before anything is written.
installTracedGlyphs();

const app = $("#app");
/** The build the app server is serving right now, for bug reports. */
const serverBuild = () =>
  fetch("/_app-health", { signal: AbortSignal.timeout(3000) })
    .then((r) => r.json())
    .then((health) =>
      typeof health?.build === "string" && health.build
        ? health.build.slice(0, 16)
        : undefined,
    )
    .catch(() => undefined);
/** The build this page loaded with: asked once, as the page starts. */
const loadedBuild = serverBuild();
const bundledRoadmap: Roadmap = await fetch("/curriculum.json").then((r) =>
  r.json(),
);
/** The live roadmap: the pinned source plus any adopted extension (TS). */
let roadmap: Roadmap = bundledRoadmap;
let studyRecord: StudyRecord,
  saveError = "",
  saveRecoveryError = "",
  /** The encounter open in the terminal, if any. */
  active: string | undefined,
  /** The learner's latest question, open or still being prepared. */
  lastQuestion: string | undefined;
/** A copy of the record and of its databases on disk (the checkout's
 * .local/saves), so a cleared or different browser finds them again. */
const saveVault = httpVault();
useSaveVault(saveVault);
// Before anything opens them: a missing or empty database is put back.
await restoreDatabases(saveVault);
try {
  const saved = await load();
  studyRecord = recover(saved ?? newSave());
  roadmap = composeRoadmap(bundledRoadmap, studyRecord.study.learner);
} catch (err) {
  studyRecord = newSave();
  saveRecoveryError = `Saved progress could not be loaded: ${String(err)}. Existing checkpoints have been protected. Retry loading, or export recovery data before restoring a backup.`;
  saveError = saveRecoveryError;
}
/** The question open in the terminal, if it is still in the record. */
const openEncounter = () =>
  active ? studyRecord.encounters[active] : undefined;
/** The save is one record holding the learning state, its questions and the
 * settings. A first visit starts from an empty one. */
function newSave() {
  const study = initialStudy(roadmap, "live");
  applyCareerFocus(study);
  return emptyRecord(study);
}
/** Apply the saved role profile, or the default one, to a study state. */
function applyCareerFocus(study: StudyRecord["study"], live = roadmap) {
  activateCareerFocus(live, study, savedCareerFocus(study));
}
moveToLiveStudy(studyRecord, roadmap);
applyCareerFocus(studyRecord.study);
function latestStudyEncounter(g: StudyRecord): string | undefined {
  const saved = g.lastStudyEncounter && g.encounters[g.lastStudyEncounter];
  if (
    saved &&
    (saved.problem || saved.pendingGeneration || saved.generation) &&
    saved.state !== "consumed"
  )
    return saved.id;
  return Object.values(g.encounters)
    .filter(
      (e) =>
        e.problem &&
        e.state !== "consumed" &&
        e.problemPresentedSequence !== undefined,
    )
    .sort(
      (a, b) =>
        (b.problemPresentedSequence ?? -1) - (a.problemPresentedSequence ?? -1),
    )[0]?.id;
}
lastQuestion = latestStudyEncounter(studyRecord);
/** Record one diagnostic entry and store it at once: an entry held only in
 * memory is lost when the page reloads, which is when it is most wanted. */
function logEvent(type: string, data?: unknown) {
  runLogs.record(studyRecord, type, data);
  void runLogs.flush();
}
const runLogs = new RunLogs(durableLogStorage(readDurable, writeDurable));
await runLogs.load();
/** Lessons live in their own database, never in the saved record. A lesson
 * database that cannot be read costs the lessons, not the app. */
let lessonSurface!: LessonSurface;
const lessons = createLessons({
  store: lessonStore,
  request: bridgeRequest,
  capabilities: () => status().capabilities,
  onChange: () => lessonSurface?.render(),
});
// load() never rejects: a failed read is reported through loadError().
await lessons.load();
// A record that could not be loaded is protected as it is: nothing about it
// is copied over the disk copies until it loads again.
if (!saveRecoveryError) backUpDatabases(saveVault);
// Replies, completions, gradings and a failed fallback save copy are logged
// as they settle, so a later report can be checked against the saved record.
watchStudyEvents((type, data) => {
  logEvent(type, data);
  // A grading lands long after the reply that started it; save it at once so
  // a reload or a crash cannot cost the answer.
  if (type === "assessment-settled") {
    void persist();
    prunePicturesSoon();
  }
});
/** Pictures of drawings live in their own database, outside the save
 * (src/drawing-images.ts). Each is dropped once no question still needs it,
 * so the store holds only open work, never every drawing ever sent. */
let pruneTimer: ReturnType<typeof setTimeout> | undefined;
function prunePicturesSoon() {
  if (saveRecoveryError || pruneTimer !== undefined) return;
  pruneTimer = setTimeout(() => {
    pruneTimer = undefined;
    void prunePictures(picturesInUse(studyRecord));
  }, 5000);
}
prunePicturesSoon();
await checkBridge();
app.innerHTML = studyShell;
lessonSurface = createLessonSurface({
  studyRecord: () => studyRecord,
  get roadmap() {
    return roadmap;
  },
  lessons,
  reducedMotion: () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  log: logEvent,
  testGap: startGapTest,
  canTest: canTestGap,
  questionOpen: () => !!workspaceQuestion(studyRecord),
});
// One stored copy was refused while the other loaded. The first save replaces
// it, so its bytes are offered for download while they are still in memory.
const refusedCopy = rejectedCopy();
if (refusedCopy) {
  const notice = $("#study-load-notice");
  notice.hidden = false;
  $("#study-load-notice-save").onclick = () =>
    download(
      "learning-workspace-rejected-save.json",
      JSON.stringify(
        // Nothing in the app reads this file back, so the earlier
        // "dead-air-rejected-copy-v1" name needs no reader.
        { format: "study-rejected-copy-v1", ...refusedCopy },
        null,
        2,
      ),
    );
  $("#study-load-notice-dismiss").onclick = () => {
    notice.hidden = true;
  };
}
syncDisplayScale();

// ---- Saving ----------------------------------------------------------------

let saveToken = 0;
async function persist(options?: { replace?: boolean }) {
  // A placeholder record must never overwrite a checkpoint that failed to load
  // or recover. Only a validated, explicitly imported backup releases this guard.
  if (saveRecoveryError) return false;
  const token = ++saveToken;
  try {
    await save(studyRecord, options);
    if (token === saveToken) saveError = "";
    return true;
  } catch (err) {
    if (token === saveToken) saveError = saveFailureNotice(err);
    return false;
  }
}
async function persistOrThrow(context = "Local save failed") {
  if (!(await persist())) throw Error(saveError || context);
}
/** A save encodes the whole record, so a typed draft is saved once the
 * learner pauses; leaving the field, the question or the page saves at once. */
const DRAFT_SAVE_MS = 500;
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined;
function saveDraftSoon() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => void persistNow(), DRAFT_SAVE_MS);
}
/** Save now, in place of any draft save still waiting. */
function persistNow() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = undefined;
  return persist();
}

// ---- The learner's question ------------------------------------------------

/** The question being prepared for the learner, if any. */
function pendingQuestion() {
  const last = lastQuestion && studyRecord.encounters[lastQuestion];
  return last &&
    last.state !== "consumed" &&
    (last.pendingGeneration || last.generation)
    ? last
    : undefined;
}
function displayedQuestion() {
  return studyRecord.studyWorkspace?.enabled
    ? (workspaceQuestion(studyRecord) ?? workspaceSelectedQuestion(studyRecord))
    : (pendingQuestion() ??
        (lastQuestion ? studyRecord.encounters[lastQuestion] : undefined));
}
/**
 * Send again, as the same saved requests, the work a reload or a lost relay
 * cut off: a finished question's grading, the learner's last tutor message,
 * a lesson and a lesson-chat message. Runs on load and whenever the relay
 * can be reached again; each request joins one already running.
 */
function resumeInterruptedWork() {
  if (saveRecoveryError || status().mode !== "claude-cli") return;
  const g = studyRecord;
  for (const { assessment, encounter } of resumableAssessments(g))
    void assess(g, encounter, roadmap, assessment.evidenceCutoffSequence, true)
      .catch((error: unknown) =>
        logEvent("assessment-resume-failed", {
          encounter: encounter.id,
          error: String(error).slice(0, 300),
        }),
      )
      .finally(() => void persist());
  for (const e of Object.values(g.encounters)) {
    const job = resumableTutorRequest(e);
    if (job) settleTerminalRequest(retryTutorRequest(g, e, job.id, roadmap), e);
  }
  lessons.resume(g, roadmap);
  // A question whose generation was cut off goes again as the same request.
  const cut = resumableGeneration(g, lastQuestion);
  if (cut) void prepareQuestion(cut);
  void persist();
}
/** Cut-off work found while the relay is already reachable: no reconnect
 * will come to resend it, so it goes again after a growing pause, a few times
 * at most until the next load, reconnect or return of the relay. */
const RESUME_TRIES = 6;
let resumeTimer: ReturnType<typeof setTimeout> | undefined;
let resumeTries = 0;
function hasResumableWork() {
  return (
    resumableAssessments(studyRecord).length > 0 ||
    Object.values(studyRecord.encounters).some(
      (e) => !!resumableTutorRequest(e),
    ) ||
    lessons.resumable(studyRecord) ||
    !!resumableGeneration(studyRecord, lastQuestion)
  );
}
function scheduleResume() {
  if (
    resumeTimer !== undefined ||
    resumeTries >= RESUME_TRIES ||
    saveRecoveryError ||
    status().mode !== "claude-cli" ||
    !hasResumableWork()
  )
    return;
  resumeTimer = setTimeout(
    () => {
      resumeTimer = undefined;
      resumeTries++;
      void checkBridge().then(resumeInterruptedWork);
    },
    Math.min(2000 * 2 ** resumeTries, 60_000),
  );
}
function resumeQuestions() {
  releaseRetiredChatRequests(studyRecord);
  resumeTries = 0;
  resumeInterruptedWork();
  const e = lastQuestion ? studyRecord.encounters[lastQuestion] : undefined;
  if (
    e &&
    e.state !== "consumed" &&
    // A question that never reached Claude (connection down) also retries.
    (e.problem || e.pendingGeneration || e.error) &&
    !e.generation
  )
    void prepareQuestion(e);
}
const questionPreparations = new WeakMap<Encounter, Promise<void>>();
/** Preserve the requested generation through a reload and join repeated
 * retries before opening its resulting question in the terminal. */
function prepareQuestion(e: Encounter): Promise<void> {
  const pending = questionPreparations.get(e);
  if (pending) return pending;
  const requestRecord = studyRecord;
  const operation = (async () => {
    try {
      const generated = ensureProblem(requestRecord, e, roadmap);
      studySession.questionChanged();
      await generated;
      if (studyRecord !== requestRecord || studyRecord.encounters[e.id] !== e)
        return;
      if (e.problem) showTerminal(e);
      else {
        studySession.questionChanged();
        // A request that failed may mean Claude went away; the terminal shows the steps.
        if (active === e.id) await recheckConnection();
      }
    } catch (error) {
      if (studyRecord !== requestRecord) return;
      e.error = String(error);
      studySession.questionChanged();
    }
  })();
  questionPreparations.set(e, operation);
  void operation.finally(() => questionPreparations.delete(e));
  return operation;
}

// ---- Menu, settings and the inspector --------------------------------------

// Settings and agent tools are subpages of the menu dialog.
let menuPanel: string | undefined;
function panelToggle(id: string) {
  return $(id === "settings" ? "#settings-toggle" : "#curriculum-button");
}
function showMenuHome(focus?: HTMLElement) {
  for (const id of ["settings", "inspector"]) {
    $(`#${id}`).hidden = true;
    panelToggle(id).setAttribute("aria-expanded", "false");
  }
  menuPanel = undefined;
  $("#menu-home").hidden = false;
  $("#menu-panels").hidden = true;
  $("#menu-panel-header").hidden = true;
  const menu = $<HTMLDialogElement>("#menu");
  delete menu.dataset.panel;
  menu.setAttribute("aria-labelledby", "menu-title");
  if (menu.open && focus) focus.focus();
}
function openPanel(id: string, focus: string) {
  if (!$<HTMLDialogElement>("#menu").open) studyMenu(true);
  showMenuHome();
  menuPanel = id;
  $("#menu-home").hidden = true;
  $("#menu-panels").hidden = false;
  $("#menu-panel-header").hidden = false;
  $(`#${id}`).hidden = false;
  panelToggle(id).setAttribute("aria-expanded", "true");
  const menu = $<HTMLDialogElement>("#menu");
  menu.dataset.panel = id;
  menu.setAttribute("aria-labelledby", `${id}-title`);
  $("#menu-panels").scrollTop = 0;
  $(focus).focus();
}
function closePanel(id: string) {
  if (menuPanel === id) showMenuHome(panelToggle(id));
}
$("#menu-back").onclick = () => {
  if (menuPanel) closePanel(menuPanel);
};
/** When the menu last closed: the Escape that closed it through the dialog's
 * own cancel event must not open it again as a keydown. */
let studyMenuClosedAt = -Infinity;
function studyMenu(open: boolean) {
  const menu = $<HTMLDialogElement>("#menu");
  showMenuHome();
  if (!open) {
    if (menu.open) menu.close();
    studyMenuClosedAt = performance.now();
    return;
  }
  if (!menu.open) menu.showModal();
  $("#settings-toggle").focus();
}
$("#study-menu").onclick = () => studyMenu(true);
$("#menu-close").onclick = () => studyMenu(false);
$("#menu").addEventListener("cancel", (event) => {
  event.preventDefault();
  if (menuPanel) closePanel(menuPanel);
  else studyMenu(false);
});
window.addEventListener("keydown", (ev) => {
  // An open lesson closes on Escape instead of the menu opening.
  if (
    lessonSurface.isOpen() &&
    ev.code === "Escape" &&
    !ev.repeat &&
    !document.querySelector("dialog[open]")
  ) {
    ev.preventDefault();
    lessonSurface.close();
    return;
  }
  // Escape opens the menu; the dialog's cancel event closes it again. Any
  // other open dialog (the bug report) closes on its own cancel instead.
  if (
    studyRecord.studyWorkspace?.enabled &&
    ev.code === "Escape" &&
    !ev.repeat &&
    !document.querySelector("dialog[open]") &&
    performance.now() - studyMenuClosedAt > 200
  ) {
    ev.preventDefault();
    studyMenu(true);
  }
});
$("#save-button").onclick = async () => {
  await persist();
  $("#menu-save-status").textContent =
    saveError ||
    "Progress saved locally. Export a backup from Settings to move between browsers.";
};
const renderInspector = createInspector({
  studyRecord: () => studyRecord,
  get roadmap() {
    return roadmap;
  },
  async refreshRoadmap() {
    const next = composeRoadmap(bundledRoadmap, studyRecord.study.learner);
    const trackChanged = tsTrackChanged(roadmap, next);
    roadmap = next;
    // Views built at start-up hold the old track set; start over from the
    // saved record, as a restored backup does. An adoption that could not be
    // saved stays in this tab, where its export is still offered.
    if (trackChanged && (await persist())) location.reload();
  },
  persist,
  persistOrThrow,
  saveError: () => saveError,
});
$("#curriculum-button").onclick = () => {
  openPanel("inspector", "#inspector-title");
  renderInspector();
};
$("#close-inspector").onclick = () => closePanel("inspector");
function syncDisplayScale() {
  const scale = displayScale(studyRecord.settings.displayScale),
    percent = String(Math.round(scale * 100));
  const applied = appliedScale(scale, window.innerWidth, window.innerHeight),
    text =
      applied < scale
        ? `${percent}% (${Math.round(applied * 100)}% fits this window)`
        : `${percent}%`;
  document.documentElement.style.setProperty(
    "--display-scale",
    String(applied),
  );
  $<HTMLInputElement>("#display-scale").value = percent;
  $("#display-scale-value").textContent = text;
  $("#display-scale").setAttribute("aria-valuetext", text);
}
window.addEventListener("resize", syncDisplayScale);
$("#display-scale").oninput = () => {
  studyRecord.settings.displayScale = displayScale(
    Number($<HTMLInputElement>("#display-scale").value) / 100,
  );
  syncDisplayScale();
};
$("#display-scale").onchange = () => void persist();
function syncTutorVoice() {
  $<HTMLSelectElement>("#tutor-voice").value = voiceChoice(
    studyRecord.settings.tutorVoice,
  );
}
$("#tutor-voice").onchange = () => {
  const choice = voiceChoice($<HTMLSelectElement>("#tutor-voice").value);
  // "Any" is the absence of a choice, as in a save written before this one.
  if (choice === "any") delete studyRecord.settings.tutorVoice;
  else studyRecord.settings.tutorVoice = choice;
  void persist();
};
$("#settings-toggle").onclick = () => {
  syncDisplayScale();
  syncTutorVoice();
  if ($("#settings").hidden) openPanel("settings", "#display-scale");
  else closePanel("settings");
  $("#bridge-detail").textContent = status().detail;
};
$("#settings-close").onclick = () => {
  closePanel("settings");
  void persist();
  void checkBridge().then(() => {
    if (active) renderTerminal();
  });
};
$("#reconnect").onclick = () => {
  void checkBridge().then(() => {
    $("#bridge-detail").textContent = status().detail;
    resumeQuestions();
  });
};

// ---- Backups and recovery --------------------------------------------------

$("#export").onclick = () =>
  download("learning-workspace-backup.json", encode(studyRecord));
$("#save-recovery-retry").onclick = () => window.location.reload();
$("#save-recovery-export").onclick = async () => {
  try {
    download("learning-workspace-recovery.json", await exportRecoveryBackup());
  } catch (error) {
    setText(
      "#save-recovery-status",
      `${saveRecoveryError} Export failed: ${String(error)}`,
    );
  }
};
// Cleared at once, so choosing the same file again (after a failed import)
// still fires a change.
for (const id of ["#import", "#save-recovery-import"])
  $(id).onchange = async () => {
    const input = $<HTMLInputElement>(id);
    const file = input.files?.[0];
    input.value = "";
    if (file) await restoreBackup(file);
  };
/** Replace everything in this tab with a backup file's record. */
async function restoreBackup(file: File) {
  setText("#import-status", "");
  try {
    const next = recover(decode(await file.text()));
    // The backup's own adopted tracks decide the live roadmap, as at start-up;
    // a backup whose extension fails its check is rejected here.
    const nextRoadmap = composeRoadmap(bundledRoadmap, next.study.learner);
    moveToLiveStudy(next, nextRoadmap);
    applyCareerFocus(next.study, nextRoadmap);
    lessonSurface.close();
    closeTerminal();
    const trackChanged = !!nextRoadmap.tracks.TS !== !!roadmap.tracks.TS;
    studyRecord = next;
    roadmap = nextRoadmap;
    saveRecoveryError = "";
    lastQuestion = latestStudyEncounter(studyRecord);
    resumeQuestions();
    syncDisplayScale();
    syncTutorVoice();
    // The one deliberate overwrite: written even from a tab that is older
    // than another tab's save.
    if (!(await persist({ replace: true }))) {
      const message = `Import opened in this tab but could not be saved. Export a full backup before leaving, then retry the import when storage works. ${saveError}`;
      setText("#import-status", message);
      setText("#save-recovery-status", message);
    } else if (trackChanged) {
      // Views built at start-up hold the old track set; start over from the
      // saved backup so every one of them agrees with it.
      location.reload();
      return;
    }
    showStudy();
  } catch (err) {
    const message = `Import rejected: ${String(err)}`;
    setText("#import-status", message);
    if (saveRecoveryError)
      setText("#save-recovery-status", `${saveRecoveryError} ${message}`);
  }
}

// ---- The workspace ---------------------------------------------------------

const classroomStore = createClassroomStore({
  validateDeck,
  validatePlan: validateStoredPlan,
});
// ---- Cheat sheets (docs/LEARNING_PATH.md, "Cheat sheets") -------------------
const cheatSheets = createCheatSheets({
  request: bridgeRequest,
  store: classroomStore,
  capabilities: () => status().capabilities,
  log: logEvent,
  curriculum: (track) => roadmapTrack(roadmap, track as TrackId).curriculum,
});
let classRatings: Record<string, RatingRecord> = {};
try {
  classRatings = await classroomStore.ratings();
} catch {
  classRatings = {}; // A failed read means no ratings, never a blocked app.
}
/** The topic whose intake dialog is open; once its note is saved the dialog
 * closes and Start next continues. */
let pendingIntake: string | undefined;
let pendingIntakeTopic: ClassroomTopic | undefined;
const intake = createIntake({
  request: bridgeRequest,
  capabilities: () => status().capabilities,
  store: classroomStore,
  log: logEvent,
  onChange: () => {
    // Planned first, so a note that settles its dialog is the plan's trigger.
    replanAfterNote();
    refreshKnow();
  },
});
// ---- The adaptive route (docs/LEARNING_PATH.md §9) --------------------------
const planner = createPathPlanner({
  request: bridgeRequest,
  capabilities: () => status().capabilities,
  // Every lecture of a topic's live class, so the route sees a topic still
  // being taught as one in progress.
  store: Object.assign(Object.create(classroomStore) as typeof classroomStore, {
    liveLectures: (key: string) => classroomStore.loadLectures(key),
  }),
  roadmap: () => roadmap,
  learner: () => studyRecord.study.learner,
  notes: () => intake.notes(),
  pinned: pinnedTopic,
  save: () => persistOrThrow("Saving the new route failed"),
  onChange: () => studySession.render(),
  log: logEvent,
});
/** The topic in progress, which a new route keeps first: the topic of an
 * unfinished question, else the current topic when its class has started
 * (any of its lectures: a topic with lectures still to come stays first). */
async function pinnedTopic(): Promise<string | undefined> {
  const learner = studyRecord.study.learner;
  if (!learner) return undefined;
  const pending = pendingAttemptTopic(learner);
  if (pending) return pending;
  const step = currentPathStep(roadmap, learner);
  if (step?.kind !== "topic") return undefined;
  try {
    return (await classroomStore.deck(step.key)) ||
      (await classroomStore.loadLectures(step.key)).length
      ? step.key
      : undefined;
  } catch {
    return undefined;
  }
}
/** The current topic's class still to take, for the home's "class N": the
 * home renders synchronously, so it is read here after a class finishes or
 * closes, after a save, and at start. */
let homeLecture: LectureDue | undefined;
/** Each topic's class as last read (its scripted class and its lectures,
 * as the next-step decision reads them), by key, for the hand-offs that must
 * answer at once ("Take the question now") and the home's "class N". */
const topicClasses = createTopicClasses();
/** Reads a topic's class as `learnFirstCheck` does, and keeps it. */
async function readClassOf(key: string) {
  const record = topicClasses.begin(key);
  const read = await readTopicClass(
    async () => liveClassStatus(key, await classroomStore.loadLectures(key)),
    () => classroomStore.deck(key),
  );
  if (read.ok) record(read.cls);
  return read;
}
let homeLectureSeq = 0;
/** Re-reads the current topic's class for the home, and `also` (a topic
 * whose class just finished, which may no longer be the current one). */
async function refreshHomeLecture(also?: string): Promise<void> {
  const mine = ++homeLectureSeq;
  const learner = studyRecord.study.learner;
  const step = learner ? currentPathStep(roadmap, learner) : undefined;
  let next: LectureDue | undefined;
  if (also && (step?.kind !== "topic" || step.key !== also))
    void readClassOf(also);
  if (step?.kind === "topic") {
    const read = await readClassOf(step.key);
    // A failed read shows the plain line, never blocks.
    next = read.ok ? homeClassDue(step.key, read.cls) : undefined;
  }
  if (mine !== homeLectureSeq) return;
  const changed = next?.key !== homeLecture?.key || next?.n !== homeLecture?.n;
  homeLecture = next;
  if (changed) studySession.render();
}
/** What the record looked like at the last plan request: a save that changes
 * it (a test or recheck result) asks for a new plan. */
let plannedSignature = "";
function learnerSignature() {
  const l = studyRecord.study.learner;
  if (!l) return "";
  const served = l.attempts.filter((a) => a.status === "served").length;
  return `${l.version}:${l.evidence.length}:${served}:${Object.keys(l.learningPath?.completed ?? {}).length}`;
}
function replanAfterSave() {
  const signature = learnerSignature();
  if (signature === plannedSignature) return;
  const first = plannedSignature === "";
  plannedSignature = signature;
  if (!first && studyRecord.study.learner?.learningPath?.route)
    void planner.request("result");
}
/** True while the profile update after a lecture with more of its topic to
 * follow runs (the class-plan gate's `quiet`, set once the gate exists). */
let lectureQuiet: (key: string) => boolean = () => false;
/** Topic notes whose profile the planner has seen, by key: profileAt. */
const plannedNotes = new Map<string, string>();
function replanAfterNote() {
  let changed = false;
  for (const [key, note] of Object.entries(intake.notes())) {
    if (note.state !== "ready" || !note.profileAt) continue;
    if (plannedNotes.get(key) === note.profileAt) continue;
    // A profile rewritten after a lecture with more of its topic to follow
    // is seen, but plans nothing: the route is planned after the last one.
    if ((plannedNotes.has(key) || plannedNotesLoaded) && !lectureQuiet(key))
      changed = true;
    plannedNotes.set(key, note.profileAt);
  }
  plannedNotesLoaded = true;
  // A note plans the route, the first one included.
  if (changed && studyRecord.study.learner?.learningPath)
    void planner.request("note");
}
let plannedNotesLoaded = false;
/** A detour into a finished topic means it has faded (docs/LEARNING_PATH.md
 * §3): ask for its recheck early, then save. The review records themselves
 * are never changed; Start next serves the topic's ordinary recheck. */
async function recheckFadedTopics(
  from: string,
  detours: { topic: string; skill: string }[],
) {
  const learner = studyRecord.study.learner;
  if (!learner?.learningPath) return;
  const at = new Date().toISOString();
  let asked = false;
  for (const d of detours)
    asked =
      requestRecheck(
        learner,
        d.topic,
        `A class on ${from} had to reteach: ${d.skill}`,
        at,
      ) || asked;
  if (!asked) return;
  logEvent("path-recheck-requested", { from, detours });
  if (await persist()) studySession.render();
}
/** A second detour into the same topic means the route is wrong there
 * (docs/LEARNING_PATH.md §3): plan again now rather than after the class. */
async function replanAfterDetours(detours: { topic: string }[]) {
  if (!studyRecord.study.learner?.learningPath?.route) return;
  let all: { to: string }[] = [];
  try {
    all = await classroomStore.detours();
  } catch {
    return;
  }
  const repeated = detours.some(
    (d) => all.filter((x) => x.to === d.topic).length >= 2,
  );
  if (repeated) void planner.request("detour");
}

/** A classroom topic for a path key ("PY:T05") at `depth`, built from its
 * first objective; undefined when the roadmap has no such topic. */
function pathTopic(key: string, depth = 1): ClassroomTopic | undefined {
  const [track, topic] = key.split(":");
  if (!roadmapTracks(roadmap).includes(track as TrackId)) return undefined;
  const first = roadmapTrack(roadmap, track as TrackId).objectives.find((o) =>
    o.id.startsWith(`${key}.`),
  );
  if (!first || !topic) return undefined;
  return contractTopic(roadmap, studyRecord.study, {
    track: track as Contract["track"],
    objectiveIds: [first.id],
    depth,
  } as Contract);
}
const topicByKey = (key: string) =>
  (pendingIntakeTopic && topicKey(pendingIntakeTopic) === key
    ? pendingIntakeTopic
    : undefined) ??
  classroomTopics(roadmap, studyRecord.study).find(
    (t) => topicKey(t) === key,
  ) ??
  pathTopic(key);
function refreshKnow() {
  studySession.render();
  if (pendingIntake) {
    // Stay open while the note is read, failed, or the tutor asks a follow-up;
    // without the reading capability a saved note is enough. The update
    // dialog opens on a note already read, so it closes only after a send.
    const state = pendingIntakeState();
    if (!state.close) {
      $("#rate-topics-close").hidden = !state.closable;
      // Keep the know block current while the learner writes.
      const list = document.querySelector<HTMLElement>("#rate-topics-list");
      const topic = topicByKey(pendingIntake);
      if (list && topic) {
        const focus = know.capture(list);
        list.innerHTML = know.html(pendingIntake, "dialog");
        know.restore(list, focus);
      }
      applyIntakeHeading();
      return;
    }
    // Cleared before the dialog's asynchronous close event can fire.
    pendingIntake = undefined;
    pendingIntakeTopic = undefined;
    pendingIntakeQuestion = undefined;
    playIntakeCompletion(intakeContinues);
  }
}
/** The ask/detail of the topic the dialog is open on. */
let pendingIntakeQuestion: { ask: string } | undefined;
let completionTimer: ReturnType<typeof setTimeout> | undefined;
/** How long the completion view stays before the dialog closes itself. */
const COMPLETION_MS = 900;
/** The dialog title is the topic prompt, or the tutor's one follow-up. */
function applyIntakeHeading() {
  if (!pendingIntake || !pendingIntakeQuestion) return;
  const heading = intakeHeading({
    note: intake.note(pendingIntake),
    editing: know.editing(pendingIntake),
    ask: pendingIntakeQuestion.ask,
  });
  setText("#rate-topics-title", heading.title);
}
function clearIntakeCompletion() {
  if (completionTimer !== undefined) clearTimeout(completionTimer);
  completionTimer = undefined;
  const dialog = document.querySelector<HTMLElement>("#rate-topics");
  dialog?.removeAttribute("data-done");
  dialog?.querySelector("#rate-topics-done")?.remove();
}
/** A short check-mark view once the intake settled, then the dialog closes
 * itself and Start next goes on (only when Start next opened the dialog).
 * Escape during it may close the dialog early; the timer still continues. */
function playIntakeCompletion(continues: boolean) {
  const dialog = $<HTMLDialogElement>("#rate-topics");
  clearIntakeCompletion();
  const done = document.createElement("div");
  done.id = "rate-topics-done";
  done.innerHTML =
    `<svg class="rate-topics-check" viewBox="0 0 52 52" aria-hidden="true" focusable="false">` +
    `<circle class="rate-topics-check-circle" cx="26" cy="26" r="23"></circle>` +
    `<path class="rate-topics-check-mark" d="M15 27 l8 8 l15 -17"></path></svg>` +
    `<p role="status">Got it</p>`;
  dialog.querySelector(".rate-topics-card")?.append(done);
  dialog.setAttribute("data-done", "");
  completionTimer = setTimeout(() => {
    completionTimer = undefined;
    dialog.removeAttribute("data-done");
    done.remove();
    if (dialog.open) dialog.close();
    if (continues) studySession.requestNext();
  }, COMPLETION_MS);
}
/** Whether a settled intake dialog goes on to Start next (it was opened by
 * Start next) or only closes (opened from the home's "Update what you know
 * about this topic"). */
let intakeContinues = true;
/** Whether the learner has sent anything from the dialog since it opened. */
let intakeSubmitted = false;
const pendingIntakeState = () =>
  intakeDialogState({
    note: pendingIntake ? intake.note(pendingIntake) : undefined,
    canRead: intake.canRead(),
    continues: intakeContinues,
    submitted: intakeSubmitted,
  });
const know = createKnowBlocks(
  {
    notes: () => intake.notes(),
    ratings: () => classRatings,
    canRead: () => intake.canRead(),
    submit: (key, text) => {
      const topic = topicByKey(key);
      intakeSubmitted = true;
      if (topic) void intake.submit(topic, text);
    },
    retry: (key) => {
      intakeSubmitted = true;
      void intake.retry(key);
    },
    // Skipping the follow-up (no text) counts as an answer sent.
    answer: (key, text) => {
      const topic = topicByKey(key);
      intakeSubmitted = true;
      if (topic) void intake.answer(topic, text);
    },
  },
  refreshKnow,
);
/** The home card's "Add the TypeScript track": built, checked and adopted
 * locally, then saved. The page reloads so every view picks up the track. */
let addingTsTrack = false;
async function addTsTrackNow() {
  if (addingTsTrack) return;
  addingTsTrack = true;
  const button = document.querySelector<HTMLButtonElement>("[data-add-track]");
  if (button) button.disabled = true;
  setText("#study-add-track-status", "Adding the TypeScript track…");
  try {
    await addTsTrack(studyRecord, roadmap, { tsPart, today: localDate() });
    await persistOrThrow("Saving the TypeScript track failed");
    location.reload();
  } catch (err) {
    addingTsTrack = false;
    const current =
      document.querySelector<HTMLButtonElement>("[data-add-track]");
    if (current) current.disabled = false;
    setText(
      "#study-add-track-status",
      `Couldn't add the track: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** The lessons the home shows (src/lesson-cards.ts). Its methods run only
 * when the learner acts, after the live class below exists. */
let lastLessonListLogged = "";
const lessonHome: LessonHome = {
  list: async () => {
    const began = Date.now();
    try {
      const cards = await classroomStore.listLessonCards();
      const summary = lessonListSummary(cards);
      const signature = JSON.stringify(summary);
      if (signature !== lastLessonListLogged) {
        lastLessonListLogged = signature;
        logEvent("lesson-list", { ...summary, ms: Date.now() - began });
      }
      return cards;
    } catch (error) {
      logEvent("lesson-list-failed", {
        code: String((error as { code?: unknown })?.code ?? "READ").slice(
          0,
          60,
        ),
      });
      throw error;
    }
  },
  async start(request, known) {
    const ask = cleanQuickText(request, QUICK_LIMITS.request);
    if (!ask) {
      logEvent("lesson-quick-refused", { reason: "empty" });
      return { ok: false, reason: "Say what you would like to learn." };
    }
    if (!liveClassOffered()) {
      logEvent("lesson-quick-refused", { reason: "not-connected" });
      return {
        ok: false,
        reason: "Claude is not connected, so a lesson cannot be written now.",
      };
    }
    if (workspaceQuestion(studyRecord)) {
      logEvent("lesson-quick-refused", { reason: "question-open" });
      return {
        ok: false,
        reason: "Finish your open question first; then take the class.",
      };
    }
    const quick = {
      request: ask,
      known: cleanQuickText(known, QUICK_LIMITS.known) || "Nothing yet",
    };
    const topic = newQuickTopic(ask);
    logEvent("lesson-quick-started", {
      key: topicKey(topic),
      requestChars: quick.request.length,
      knownChars: quick.known.length,
      request: quick.request.slice(0, 120),
      known: quick.known.slice(0, 60),
    });
    void openQuick(topic, quick);
    return { ok: true };
  },
  open(key) {
    void (async () => {
      try {
        const record = await classroomStore.loadLiveClass(key);
        if (!record) return;
        if (isQuickTopicKey(record.key)) {
          logEvent("lesson-quick-opened", {
            key: lectureOfKey(key).topicKey,
            lecture: lectureOfKey(key).n,
            resumed: record.state !== "finished",
          });
          await openQuick(record.topic, record.quick, lectureOfKey(key).n);
        } else await openClass(record.topic);
      } catch (error) {
        logEvent("lesson-open-failed", String(error).slice(0, 200));
      }
    })();
  },
  async remove(key) {
    const topic = lectureOfKey(key).topicKey;
    if (!isQuickTopicKey(topic)) return;
    await classroomStore.deleteLectures(topic);
    logEvent("lesson-quick-discarded", { key: topic });
    studySession.render();
  },
};
const studySession = installStudySession({
  lessons: lessonHome,
  studyRecord: () => studyRecord,
  get roadmap() {
    return roadmap;
  },
  persist: async () => {
    const saved = await persist();
    prefetchCheatSheets();
    if (saved) replanAfterSave();
    void refreshHomeLecture();
    return saved;
  },
  saveError: () => saveError,
  terminalOpen: () => !!active,
  displayedQuestion,
  rememberQuestion: (e) => {
    lastQuestion = e.id;
    studyRecord.lastStudyEncounter = e.id;
  },
  openTerminal: openStudyTerminal,
  questionDiscarded: (e) => drawComposer.discard(e),
  prepareQuestion,
  resumeQuestions,
  log: logEvent,
  beforeNewQuestion: learnFirstCheck,
  onQuizTopic: (key) => quizTopic(key),
  onCheatSheet: (key) => void openCheatSheet(key),
  onAddTsTrack: roadmap.tracks.TS ? undefined : () => void addTsTrackNow(),
  onKnowTopic: (key) => {
    const topic = topicByKey(key);
    if (topic) openIntakeDialog(topic, false);
  },
  planStatus: () => planner.status(),
  lectureDue: () => homeLecture,
});

// ---- Classroom and self-rating -----------------------------------------------

await intake.load();
await planner.load();
replanAfterNote();
plannedSignature = learnerSignature();
const classroomSlot = $("#study-classroom-slot");
/** A finished class plans the route once: through the "note" plan when its
 * profile update lands, else through the "class" plan. */
const classPlan = createClassPlanGate({
  afterClass: (
    _key: string,
    topic: ClassroomTopic,
    result: Parameters<typeof intake.afterClass>[1],
  ) => intake.afterClass(topic, result),
  profileAt: (key) => intake.note(key)?.profileAt,
  // A lecture with more of its topic to follow refreshes the profile and
  // plans nothing.
  lastLecture: (_key, _topic, result) => result.lastPart !== false,
  plan: () => {
    if (studyRecord.study.learner?.learningPath?.route)
      void planner.request("class");
  },
});
lectureQuiet = (key) => classPlan.quiet(key);
/** What both kinds of class are given: the scripted one (classroom.ts) and
 * the live one (live-class.ts) share the page's slot, the store, the
 * learner's note and the hand-off when a class ends. */
const classHost = {
  container: classroomSlot,
  request: bridgeRequest,
  curriculum: (track: string) =>
    track === QUICK_TRACK
      ? ""
      : roadmapTrack(roadmap, track as TrackId).curriculum,
  store: classroomStore,
  intake: {
    ...intake,
    afterClass: (
      topic: ClassroomTopic,
      result: Parameters<typeof intake.afterClass>[1],
    ) => classPlan.afterClass(topicKey(topic), topic, result),
  },
  attemptRecord: (t: ClassroomTopic) => attemptRecordFor(topicKey(t)),
  voiceChoice: () => voiceChoice(studyRecord.settings.tutorVoice),
  learnerStyle: () => planner.learnerStyle(),
  pathTopics: () => {
    const learner = studyRecord.study.learner;
    if (!learner?.learningPath) return [];
    return pathSteps(roadmap, focusOf(learner), learner.learningPath.route)
      .filter((s) => s.kind === "topic")
      .map((s) => ({
        key: s.key,
        name:
          roadmapTrack(roadmap, s.key.split(":")[0] as TrackId).topics[
            s.key.split(":")[1]
          ] ?? s.key,
      }));
  },
  onDetours: (from: string, detours: { topic: string; skill: string }[]) => {
    void recheckFadedTopics(from, detours);
    void replanAfterDetours(detours);
  },
  reducedMotion: () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  log: logEvent,
  onClose: () => {
    classroomSlot.hidden = true;
    delete $("#study-workspace").dataset.lesson;
    studySession.render();
    void refreshHomeLecture();
  },
  onFinished: (
    topic: ClassroomTopic,
    lecture?: { n: number; last: boolean },
  ) => {
    // Known at once, before the finish is saved and read back.
    topicClasses.finished(topicKey(topic), lecture);
    studySession.render();
    classPlan.finished(topicKey(topic), lecture?.last !== false);
    void refreshHomeLecture(topicKey(topic));
  },
};
/** The live class is offered when Claude is connected through the CLI and
 * the relay can write a lesson plan (a relay started before the live class
 * existed does not list it and keeps the scripted class). */
const liveClassOffered = () =>
  status().mode === "claude-cli" &&
  status().capabilities.includes("class-plan");
/** Topics whose live class could not start and whose slide class the
 * learner chose instead. For this page only: a class that cannot be
 * prepared or joined must never leave a topic with no class at all. (A real
 * class has run against the Claude CLI, on 2026-12-09 with the voice off;
 * see docs/LIVE_TUTOR_PLAN.md.) */
const slidesOnly = new Set<string>();
/** "Take the question now" on a finished scripted class: the class closes
 * and the topic's question opens; a reason comes back when it cannot. */
const takeClassQuestion = (topic: ClassroomTopic) => {
  // The topic's question comes after its last class, from either kind of
  // class: with a later class known to be due (read as Start next reads it,
  // the slide class included), Start next takes the learner there instead.
  if (laterClassDue(topicClasses.get(topicKey(topic))))
    return "Your next class on this topic comes first. Press Continue curriculum to take it.";
  classroom.close();
  return studySession.startQuestion();
};
const liveClass = createLiveClass({
  ...classHost,
  judge: createVerdictJudge((payload) => verdictRequest(payload)),
  canPrepare: liveClassOffered,
  // The tutor can have a new slide made mid-class only when the relay makes
  // them (a relay started before slides existed does not list the call).
  slides: () => status().capabilities.includes("class-exhibit"),
  // The live class offers its question only after the topic's last lecture
  // (live-class.ts, `moreToCome`), so it needs no cached gate here: one read
  // before that finish was saved would refuse it.
  takeQuestion: () => {
    classroom.close();
    return studySession.startQuestion();
  },
  slideClass: (topic, ask) => {
    // Chosen on a failed live class: the topic stays with slides. Reached
    // because no live class can be written now: nothing to remember.
    if (liveClassOffered()) slidesOnly.add(topicKey(topic));
    classroomSlot.hidden = false;
    $("#study-workspace").dataset.lesson = "open";
    void classroom.open(
      topic,
      ask.rating,
      ask.failedAt === undefined ? undefined : { failedAt: ask.failedAt },
    );
  },
});
const classroom = createClassroom({
  ...classHost,
  capabilities: () => status().capabilities,
  // Every class that is about to be written is a live class when the relay
  // offers one. A class already stored as slides still opens here: it is the
  // learner's record.
  // A topic taught in several live classes has its newest one replaced
  // (live-class.ts, `fresh`); its earlier ones stay as they are.
  newClass: (topic, ask) => {
    if (!liveClassOffered() || slidesOnly.has(topicKey(topic))) return false;
    void liveClass.open(topic, {
      ...ask,
      fresh: true,
      // "Regenerate class" on a stored slide class, then Cancel: back to
      // the slide class they were in, as it is.
      ...(ask.previous
        ? {
            onCancelled: () =>
              void classroom.open(topic, ask.rating, { asStored: true }),
          }
        : {}),
    });
    return true;
  },
  takeQuestion: takeClassQuestion,
});
const classOpen = () => classroom.isOpen() || liveClass.isOpen();
// The lesson surface and the classroom never show together, and a question
// opening (which closes the lesson surface) closes the classroom too.
const closeLesson = lessonSurface.close.bind(lessonSurface);
lessonSurface.close = () => {
  if (classroom.isOpen()) classroom.close();
  if (liveClass.isOpen()) liveClass.close();
  closeLesson();
};
/** Opens a one-off lesson: new (with what the learner asked) or stored. It
 * joins no curriculum, so none of openClass's path logic applies. */
async function openQuick(
  topic: ClassroomTopic,
  quick?: { request: string; known: string },
  lecture?: number,
) {
  if (workspaceQuestion(studyRecord)) {
    setText(
      "#study-message",
      "Finish your open question first; then take the class.",
    );
    return;
  }
  closeLesson();
  classroom.release();
  classroomSlot.hidden = false;
  $("#study-workspace").dataset.lesson = "open";
  studySession.render();
  await liveClass.open(topic, {
    ...(quick ? { quick } : {}),
    ...(lecture !== undefined ? { lecture } : {}),
  });
}
/** `failedAt` is given only when the learning path sends the learner to be
 * taught again after a failure; a class the learner opens has none. */
async function openClass(
  topic: ClassroomTopic,
  rating?: Rating,
  failedAt?: number,
) {
  if (workspaceQuestion(studyRecord)) {
    setText(
      "#study-message",
      "Finish your open question first; then take the class.",
    );
    return;
  }
  closeLesson();
  $<HTMLDialogElement>("#rate-topics").close();
  classroomSlot.hidden = false;
  $("#study-workspace").dataset.lesson = "open";
  // A topic that already has a live class opens it: its recording when it is
  // finished (no relay needed), the class itself when it can go on, and the
  // topic's next class when one of several has been taken.
  // A failed read is never taken for "no classes": the class that would be
  // written next could replace a stored one. Nothing opens; the learner is
  // asked to try again.
  const key = topicKey(topic);
  const record = topicClasses.begin(key);
  let lectures: Awaited<ReturnType<typeof classroomStore.loadLectures>>;
  try {
    lectures = await classroomStore.loadLectures(key);
  } catch (error) {
    logEvent("live-series-read-failed", {
      code: readFailureCode(error),
      at: "openClass",
    });
    classroomSlot.hidden = true;
    delete $("#study-workspace").dataset.lesson;
    setText("#study-message", LIVE_CLASSES_UNREAD);
    return;
  }
  try {
    record(
      latestClass(
        await classroomStore.deck(key),
        liveClassStatus(key, lectures),
      ),
    );
  } catch (error) {
    // The scripted class could not be read either: the same rule.
    logEvent("live-series-read-failed", {
      code: readFailureCode(error),
      at: "openClass",
    });
    classroomSlot.hidden = true;
    delete $("#study-workspace").dataset.lesson;
    setText("#study-message", LIVE_CLASSES_UNREAD);
    return;
  }
  clearUnreadMessage();
  if (
    opensAsLive(
      lectures,
      liveClassOffered() && !slidesOnly.has(topicKey(topic)),
    )
  ) {
    classroom.release();
    await liveClass.open(topic, {
      ...(rating !== undefined ? { rating } : {}),
      ...(failedAt === undefined ? {} : { failedAt }),
    });
    return;
  }
  // Otherwise the scripted class decides, as it always has: a stored class
  // opens in its player, the topic's note is asked for first, and a class
  // that has to be written goes to the live class through `newClass`.
  liveClass.release();
  await classroom.open(
    topic,
    rating,
    failedAt === undefined ? undefined : { failedAt },
  );
}
know.bind($("#rate-topics-list"));
$("#rate-topics-close").onclick = () => {
  if (pendingIntakeState().closable)
    $<HTMLDialogElement>("#rate-topics").close();
};
// A topic's note is part of starting it: the dialog Start next opened cannot
// be dismissed, and nothing else starts until the note is read. A reading
// that failed is the exception: the note is saved, so the learner may leave
// and the next Start next goes on from it.
$<HTMLDialogElement>("#rate-topics").addEventListener("cancel", (e) => {
  if (pendingIntake && !pendingIntakeState().closable) e.preventDefault();
});
$<HTMLDialogElement>("#rate-topics").addEventListener("close", () => {
  // The event is asynchronous: a newer intake may have reopened the dialog.
  if ($<HTMLDialogElement>("#rate-topics").open) return;
  pendingIntake = undefined;
  pendingIntakeTopic = undefined;
});
function openIntakeDialog(topic: ClassroomTopic, continues = true) {
  const key = topicKey(topic);
  clearIntakeCompletion();
  intakeContinues = continues;
  intakeSubmitted = false;
  pendingIntake = key;
  pendingIntakeTopic = topic;
  pendingIntakeQuestion = topicQuestion(key, topic.name);
  // An already-read note with no follow-up: the update dialog opens straight
  // on an empty note box.
  const existing = intake.note(key);
  if (
    existing?.state === "ready" &&
    existing.profile &&
    !existing.profile.followUp
  )
    know.edit(key);
  $("#rate-topics-close").hidden = !pendingIntakeState().closable;
  applyIntakeHeading();
  const list = $("#rate-topics-list");
  list.innerHTML = know.html(key, "dialog");
  const dialog = $<HTMLDialogElement>("#rate-topics");
  if (!dialog.open) dialog.showModal();
}
/** Clears the "could not be read" line once the classes were read. */
function clearUnreadMessage() {
  if ($("#study-message").textContent === LIVE_CLASSES_UNREAD)
    setText("#study-message", "");
}
/** Asked before a new question starts: with the path on, the next contract
 * is met by intake, a class, or straight by its question. */
async function learnFirstCheck(): Promise<boolean> {
  // The status read at load may be stale: on the home nothing re-reads it,
  // and a "not connected" left from then would skip the note's reading and
  // the class and start a question instead.
  if (status().mode !== "claude-cli") await checkBridge();
  let contract;
  try {
    contract = eligibleContract(roadmap, studyRecord.study);
  } catch {
    return false;
  }
  const learner = studyRecord.study.learner;
  if (!learner) return false;
  // Without a route yet (no note read, or the last plan failed), plan now;
  // the topic goes on from its own note meanwhile.
  if (
    learner.learningPath &&
    !learner.learningPath.route &&
    !contract.review &&
    planner.canPlan() &&
    planner.status() !== "planning" &&
    Object.keys(intake.notes()).length
  )
    void planner.request("retry");
  const key = contractTopicKey(contract);
  const topic =
    contractTopic(roadmap, studyRecord.study, contract) ?? topicByKey(key);
  if (!topic) return false;
  // A live class whose last lecture is finished counts exactly as a
  // finished scripted one; one with a lecture still to take keeps the
  // learner in class.
  const read = await readClassOf(key);
  const note = intake.note(key);
  const decide = (deck: TopicClass | undefined) =>
    startNextStep(
      nextLessonDecision(
        roadmap,
        learner,
        contract,
        deck,
        note?.profile,
        !!note,
      ),
      deck,
      status().capabilities.includes("classroom"),
    );
  if (!read.ok)
    logEvent("live-series-read-failed", { code: read.code, at: "startNext" });
  // A failed read is never taken for "no class": only a step that holds
  // whatever the classes are goes on (a test-out learner's question waits).
  const step = read.ok ? decide(read.cls) : startNextUnread(decide);
  if (step === "unread") {
    setText("#study-message", LIVE_CLASSES_UNREAD);
    return true;
  }
  clearUnreadMessage();
  // Before a topic's first class, without the classroom the question opens
  // as it always has (a class would only show "Connect Claude…").
  if (step === "question") return false;
  if (step === "intake") {
    openIntakeDialog(topic);
    return true;
  }
  if (step === "unavailable") {
    // A later class of the topic is due and Claude is not connected: the
    // questions wait for it. The classroom's own plain card says so.
    showClassUnavailable(topic);
    return true;
  }
  void openClass(
    topic,
    classRatings[key]?.rating,
    latestFailureAt(learner, key),
  );
  return true;
}
/** The classroom's "Connect Claude to take a class." card, with Close: what
 * the scripted class shows when it is opened without the classroom. */
function showClassUnavailable(topic: ClassroomTopic) {
  closeLesson();
  $<HTMLDialogElement>("#rate-topics").close();
  classroomSlot.hidden = false;
  $("#study-workspace").dataset.lesson = "open";
  liveClass.release();
  void classroom.open(topic);
}
/** Show the workspace for the current record, or the recovery card while a
 * checkpoint that failed to load is still protected. */
function showStudy() {
  $("#save-recovery").hidden = !saveRecoveryError;
  if (saveRecoveryError) {
    setText("#save-recovery-status", saveRecoveryError);
    return;
  }
  closeTerminal();
  enterStudyWorkspace(studyRecord);
  // The learning path starts once TypeScript is adopted; this is idempotent.
  const learner = studyRecord.study.learner;
  if (roadmap.tracks.TS && studyRecord.study.profile === "live" && learner) {
    enableLearningPath(roadmap, learner, new Date().toISOString());
    const discarded = startPathFresh(studyRecord);
    if (discarded) logEvent("path-fresh-start", { discarded });
  }
  const current = workspaceQuestion(studyRecord);
  if (current) {
    studyRecord.studyWorkspace!.encounter = encounterKey(current);
    lastQuestion = current.id;
  }
  $<HTMLDialogElement>("#menu").close();
  $("#study-workspace").hidden = false;
  if (current) openStudyTerminal(current);
  studySession.render();
  document.querySelector<HTMLElement>("#study-next")?.focus({
    preventScroll: true,
  });
  void persist();
}
mountBugReport({
  log: logEvent,
  async collect() {
    const e = openEncounter() ?? workspaceSelectedQuestion(studyRecord);
    const shown = (selector: string) => {
      const node = document.querySelector<HTMLElement>(selector);
      return node && !node.hidden ? (node.textContent ?? "").trim() : "";
    };
    // The page may have been open across a deploy: name the build it loaded
    // with, and the server's current one when that has moved on.
    const [loaded, current] = await Promise.all([loadedBuild, serverBuild()]);
    const build = loaded
      ? current && current !== loaded
        ? `${loaded} (loaded with this page; the server now has ${current})`
        : loaded
      : current
        ? `${current} (the server's current build; the build this page loaded with is unknown)`
        : undefined;
    const part = e && e.state !== "consumed" ? openPart(e) : undefined;
    return {
      url: location.origin + location.pathname,
      build,
      userAgent: navigator.userAgent,
      viewport: `${innerWidth}×${innerHeight} at ${devicePixelRatio}x`,
      // A class covers the workspace, whose own view value stays "map".
      view: classOpen()
        ? "classroom"
        : lessonSurface.isOpen()
          ? "lesson"
          : ($("#study-workspace").dataset.view ?? "question"),
      terminalOpen: !!active,
      connection: `${status().mode}${status().reason ? ` (${status().reason})` : ""}: ${status().detail}`,
      saveError: saveError || undefined,
      status: Object.fromEntries(
        (
          [
            ["session", "#study-message"],
            ["save", "#study-save-status"],
            ["dialogue", "#dialogue-status"],
            ["tutor request", "#tutor-request-status"],
          ] as const
        )
          .map(([name, selector]) => [name, shown(selector)])
          .filter(([, value]) => value),
      ),
      question: e
        ? {
            title: e.problem?.title ?? "",
            provenance: $("#terminal-provenance").textContent ?? "",
            state: e.state,
            error: e.error,
            generation: e.generation,
            part: part
              ? `${part.part} of ${part.of}${nextPartReady(e) ? " (accepted; the next part is offered)" : ""}`
              : undefined,
            prompt: e.problem?.prompt,
            messages: e.tutor.map(({ kind, author, text }) => ({
              kind,
              author: speakerLabel(author),
              text,
            })),
            requests: (e.tutorRequests ?? []).map(({ state, error }) => ({
              state,
              error,
            })),
            draft: e.chatDraft || undefined,
          }
        : undefined,
      classroom: liveClass.describe() ?? classroom.describe(),
      logs: runLogs.export(),
    };
  },
});
// Error text is code-authored (a thrown message), bounded, and stays in this
// browser's diagnostics until the learner files a bug report.
const errorText = (value: unknown) =>
  String(
    value instanceof Error ? `${value.name}: ${value.message}` : value,
  ).slice(0, 300);
window.addEventListener("error", (event) => {
  logEvent("browser-error", {
    file: event.filename.split("/").pop(),
    line: event.lineno,
    column: event.colno,
    message: errorText(event.error ?? event.message),
  });
});
window.addEventListener("unhandledrejection", (event) => {
  logEvent("unhandled-rejection", {
    message: errorText(event.reason),
  });
});

// ---- The terminal: one question and its conversation -----------------------

function closeTerminal() {
  const e = openEncounter();
  if (e) e.chatOpen = false;
  active = undefined;
  $("#terminal").hidden = true;
  terminalPanels.reset();
  void persistNow();
}
/** Opens a question in the workspace's terminal. */
function openStudyTerminal(e: Encounter) {
  // A question opening replaces a lesson.
  lessonSurface.close();
  if (active && active !== e.id) closeTerminal();
  lastQuestion = e.id;
  studyRecord.lastStudyEncounter = e.id;
  active = e.id;
  showTerminal(e);
}
/** The question that recorded a gap, if it is still saved. */
const gapSource = (gap: KnowledgeGapRecord) =>
  allEncounters(studyRecord).find((x) => encounterKey(x) === gap.encounter);
/** Why "Test me on this" cannot work now, or nothing when it can. */
function canTestGap(gap: KnowledgeGapRecord): string | undefined {
  if (status().mode !== "claude-cli")
    return "Claude is not connected, so this gap cannot be tested now.";
  const assessment = workspaceAssessment(studyRecord);
  if (assessment && assessment.status !== "applied")
    return "Finish reviewing your previous learning result first.";
  if (!gapSource(gap)?.problem?.contract)
    return "The question that recorded this gap is no longer saved.";
  return undefined;
}
/** "Test me on this": a practice question on the gap's own contract. It is
 * never the scheduled visit; answering it is what can close the gap. Returns
 * the reason it could not start, in plain words, and closes the lesson only
 * once the question exists. */
function startGapTest(gap: KnowledgeGapRecord): string | undefined {
  const refused = canTestGap(gap);
  if (refused) return refused;
  const selected = studyRecord.studyWorkspace?.encounter;
  let e: Encounter | undefined;
  try {
    e = gapPracticeQuestion(studyRecord);
    seedGapPractice(studyRecord, roadmap, e, gap);
  } catch (error) {
    // Nothing was asked for: leave no empty question behind.
    if (e) {
      delete studyRecord.encounters[e.id];
      if (studyRecord.studyWorkspace)
        studyRecord.studyWorkspace.encounter = selected;
    }
    return String(error instanceof Error ? error.message : error).replace(
      /^Error: /,
      "",
    );
  }
  const practice = e;
  lessonSurface.close();
  logEvent("gap-practice-started", { encounter: practice.id });
  openStudyTerminal(practice);
  studySession.render();
  void prepareQuestion(practice).finally(() => {
    studySession.render();
    void persist();
  });
  return undefined;
}
/** "Quiz me" on a done topic: a practice question seeded from the topic's most
 * recent saved question, the way "Test me on this" seeds one for a gap. */
function quizTopic(key: string) {
  const message = (text: string) => setText("#study-message", text);
  const sources = allEncounters(studyRecord).filter(
    (x) => x.problem?.contract && contractTopicKey(x.problem.contract) === key,
  );
  const source = sources.at(-1);
  if (!source) {
    message("Nothing to quiz on yet for this topic.");
    return;
  }
  const gap = { encounter: encounterKey(source) } as KnowledgeGapRecord;
  const refused = canTestGap(gap);
  if (refused) {
    message(refused);
    return;
  }
  message(startGapTest(gap) ?? "");
}
/** What the learner has tried on a path topic; never evidence. */
function attemptRecordFor(key: string) {
  const learner = studyRecord.study.learner;
  return learner ? buildAttemptRecord(roadmap, learner, key) : undefined;
}
/** Writes the sheet of every topic completed since the path started; a topic
 * already done when the path was switched on is written when first opened. */
const prefetchedCheatSheets = new Set<string>();
function prefetchCheatSheets() {
  const path = studyRecord.study.learner?.learningPath;
  if (!path) return;
  for (const [key, at] of Object.entries(path.completed))
    if (
      key.includes(":") &&
      !prefetchedCheatSheets.has(key) &&
      Date.parse(at) > Date.parse(path.startedAt)
    ) {
      const topic = pathTopic(key, 2);
      if (!topic) continue;
      prefetchedCheatSheets.add(key);
      void cheatSheets.ensure(topic, attemptRecordFor(key));
    }
}
/** The newest "Read the cheat sheet" request; older answers are dropped. */
let cheatSheetRequest = 0;
async function openCheatSheet(key: string) {
  const topic = pathTopic(key, 2);
  const dialog = $<HTMLDialogElement>("#cheat-sheet-dialog");
  const body = $("#cheat-sheet-body");
  if (!topic) {
    setText("#study-message", "This topic's cheat sheet is not available.");
    return;
  }
  const mine = ++cheatSheetRequest;
  body.textContent = "Writing your cheat sheet…";
  if (!dialog.open) dialog.showModal();
  const sheet = await cheatSheets.ensure(topic, attemptRecordFor(key));
  if (mine !== cheatSheetRequest || !dialog.open) return;
  if (sheet) body.innerHTML = cheatSheetHtml(sheet);
  else
    body.textContent = status().capabilities.includes("cheat-sheet")
      ? "The cheat sheet could not be written. Try again later."
      : "Connect Claude to write this cheat sheet.";
}
$("#cheat-sheet-close").onclick = () =>
  $<HTMLDialogElement>("#cheat-sheet-dialog").close();
/** Without Claude a terminal cannot be used, only explain how to enable it. */
const connectionLocked = (e: Encounter) =>
  status().mode !== "claude-cli" && e.state !== "consumed";
const terminalConnectionLocked = () => {
  const e = openEncounter();
  return !!e && connectionLocked(e);
};
const LOCKED_CONNECTION_POLL_MS = 2500;
const OPEN_CONNECTION_POLL_MS = 15000;
let connectionCheckedAt = 0;
let connectionChecking: Promise<void> | undefined;
function recheckConnection() {
  connectionChecking ??= (async () => {
    const lockedId = terminalConnectionLocked() ? active : undefined;
    await checkBridge();
    connectionCheckedAt = performance.now();
    connectionChecking = undefined;
    const e = openEncounter();
    if (!e) return;
    if (lockedId === e.id && !connectionLocked(e))
      void startConnectedQuestion(e);
    renderTerminal(true);
  })();
  return connectionChecking;
}
function watchTerminalConnection() {
  if (
    performance.now() - connectionCheckedAt >=
    (terminalConnectionLocked()
      ? LOCKED_CONNECTION_POLL_MS
      : OPEN_CONNECTION_POLL_MS)
  )
    void recheckConnection();
}
/** Ownership of a saved solo question starts once Claude can serve it. */
function startConnectedQuestion(e: Encounter) {
  delete e.error;
  if (
    e.mode === "solo" &&
    !e.studyOnly &&
    e.state !== "consumed" &&
    (!e.owner || e.owner === "human")
  )
    e.owner = "human";
  return prepareQuestion(e);
}
function renderConnectionSteps() {
  const { problem, steps } = connectionSteps(status());
  setText("#terminal-connect-problem", problem);
  setHtml(
    $("#terminal-connect-steps"),
    steps
      .map(
        (step) =>
          `<li>${escape(step.text)}${step.command ? `<code>${escape(step.command)}</code>` : ""}</li>`,
      )
      .join(""),
  );
}
function showTerminal(e: Encounter) {
  if (active !== e.id) return;
  $("#terminal").hidden = false;
  renderTerminal(true);
}
const GENERATION_STEPS = [
  "Connected to Claude",
  "Claude is writing a curriculum-scoped problem",
  "Checking the problem against your roadmap",
  "Opening it in this terminal",
];
/** When each generation was first seen, for a request saved without a start. */
const generationSeen = new Map<string, number>();
/** Live stages and elapsed time while Claude writes this terminal's question.
 * The request is a single call, so the stages are the client's own. */
function generationHtml(e: Encounter) {
  const source = generatingEncounter(e);
  if (!source?.generation) return undefined;
  const progress = generationProgress(source);
  const phase = progress?.phase ?? "writing";
  let started = generationSeen.get(source.generation);
  if (started === undefined) {
    started = progress?.startedAt ?? Date.now();
    generationSeen.set(source.generation, started);
  }
  const elapsed = Date.now() - started;
  const current = phase === "checking" ? 2 : 1;
  const steps = GENERATION_STEPS.map((label, i) => {
    const state = i < current ? "done" : i === current ? "active" : "todo";
    return `<li class="${state}">${escape(label)}</li>`;
  }).join("");
  // This markup is rewritten every second as the clock moves, so it is not a
  // live region, and the clock itself is not read out.
  return `<div class="generation-progress"><div class="generation-bar" aria-hidden="true"><span></span></div><ol class="generation-steps">${steps}</ol><p class="generation-elapsed"><span aria-hidden="true">Elapsed <strong>${formatElapsed(elapsed)}</strong></span>${elapsed >= 60_000 ? " · Still working: a validated problem can take a few minutes." : ""}</p><p class="generation-note">You can leave immediately; the request is saved.</p></div>`;
}
const terminalPanels = createTerminalPanels({
  studyRecord: () => studyRecord,
  get roadmap() {
    return roadmap;
  },
  openEncounter,
  persist,
  render: () => renderTerminal(),
  settle: settleTerminalRequest,
  showBoardVersion: (version) => boardPanel.show(version),
  openBoardDrawing: (elements) => boardPanel.openDrawing(elements),
});
const boardPanel = createBoardPanel({
  openEncounter,
  composer: () => $<HTMLTextAreaElement>("#chat-input"),
  saveDraft: saveDraftSoon,
});
const drawComposer = createDrawComposer({
  openEncounter,
  saveDraft: saveDraftSoon,
  render: () => renderTerminal(),
});
watchStreamingReplies(() => renderTerminal());
function renderTerminal(force = false) {
  if ($("#terminal").hidden) return;
  // A replaced record may no longer hold the question that was open.
  const e = openEncounter();
  if (!e) return;
  const locked = connectionLocked(e);
  $("#terminal-connect").hidden = !locked;
  $("#terminal-body").hidden = locked;
  if (locked) {
    setText("#terminal-type", "QUESTION LOCKED");
    setText("#problem-title", "Connect Claude to open this question");
    setText("#terminal-provenance", "Your work is saved.");
    renderConnectionSteps();
    return;
  }
  renderHeading(e);
  renderAnswer(e, force);
  presentMessages(studyRecord, e);
  terminalPanels.requestStatus(e);
  terminalPanels.messages(e);
  // The panel steps aside while the editor shows the board underneath.
  boardPanel.render(e, drawComposer.render(e));
  $("#help-choice").hidden = !offeredHelp(e).length;
}
/** The question, its title and what the conversation beside it is for. */
function renderHeading(e: Encounter) {
  setText("#conversation-title", "Answer");
  // The panel is titled "Answer" and needs no further instruction.
  $("#conversation-context").hidden = true;
  setText("#conversation-context", "");
  const progress = dialogueStatus(studyRecord, e);
  $("#dialogue-status").hidden = progress.hidden;
  setText("#dialogue-status", progress.text);
  presentProblem(studyRecord, e, roadmap);
  setText("#terminal-type", "QUESTION");
  setText(
    "#problem-title",
    e.problem?.title ??
      (e.state === "consumed"
        ? "Completed question"
        : e.error
          ? "Connection unavailable"
          : "Connecting…"),
  );
  // One write: appending to the line would replace its text on every tick.
  setText("#terminal-provenance", provenanceText(studyRecord, e));
  renderQuestion(e);
}
/** The part of the open question on screen, and a swap to the next under way. */
let shownPart: { id: string; part?: number } | undefined;
let partSwap: { id: string; timer: number } | undefined;
const PART_FADE_MS = 260;
/** The question text. When the tutor closes a part, the old part fades out
 * before the next one is written in its place. */
function renderQuestion(e: Encounter) {
  const box = $("#problem");
  if (partSwap) {
    if (partSwap.id === e.id) return;
    clearTimeout(partSwap.timer);
    partSwap = undefined;
  }
  const part = e.state === "consumed" ? undefined : openPart(e)?.part;
  const leaving = box.querySelector<HTMLElement>(".question-part");
  if (
    leaving &&
    part !== undefined &&
    shownPart?.id === e.id &&
    shownPart.part !== undefined &&
    part > shownPart.part &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    leaving.classList.add("is-leaving");
    partSwap = {
      id: e.id,
      timer: window.setTimeout(() => {
        partSwap = undefined;
        shownPart = { id: e.id, part };
        renderTerminal();
      }, PART_FADE_MS),
    };
    return;
  }
  shownPart = { id: e.id, part };
  setHtml(
    box,
    e.problem?.prompt !== undefined
      ? questionHtml(e)
      : (e.state !== "consumed" && !e.error && generationHtml(e)) ||
          escape(
            e.state === "consumed"
              ? "No saved question is available for this completed record."
              : (e.error ??
                  "Generating a stable curriculum-scoped problem. You can leave immediately."),
          ),
  );
}
/** The message draft and any code runs saved with the question. */
function renderAnswer(e: Encounter, force: boolean) {
  const composer = $<HTMLTextAreaElement>("#chat-input");
  if (force || document.activeElement !== composer)
    composer.value = e.chatDraft ?? "";
  $("#execution-results").hidden = !e.executions?.length;
  setText(
    "#execution-output",
    (e.executions ?? []).slice(-5).map(executionText).join("\n\n"),
  );
  renderExecutionPreview(e);
}
/** Captured React output is shown only as a bounded inline JPEG. */
function renderExecutionPreview(e: Encounter) {
  const job = (e.executions ?? [])
    .slice()
    .reverse()
    .find(
      (job) =>
        job.preview &&
        PREVIEW_URL.test(job.preview.dataUrl) &&
        job.preview.dataUrl.length <= PREVIEW_MAX_CHARS,
    );
  const figure = $("#execution-preview"),
    key = job ? `${e.id}/${job.id}/${job.preview!.sha256}` : "";
  figure.hidden = !job;
  if (figure.dataset.capture === key) return;
  figure.dataset.capture = key;
  figure.replaceChildren();
  if (!job?.preview) return;
  const image = document.createElement("img"),
    caption = document.createElement("figcaption");
  image.src = job.preview.dataUrl;
  image.width = job.preview.width;
  image.height = job.preview.height;
  image.alt = `Captured React output for workspace revision ${job.revision}`;
  setNodeText(
    caption,
    `Saved browser output · v${job.revision}. Task checks run automatically; this image does not establish correctness or independent understanding.`,
  );
  figure.append(image, caption);
}
/** Save and repaint once a request the terminal started has settled. A
 * request that throws is shown on its terminal instead of being lost. */
function settleTerminalRequest(pending: Promise<unknown>, e: Encounter) {
  void settleRequest(pending, e, () => {
    void persist();
    renderTerminal();
  });
}
/** Start a request for the open question, then save and show its pending state. */
function startTerminalRequest(start: (e: Encounter) => Promise<unknown>) {
  const e = openEncounter();
  if (!e) return;
  settleTerminalRequest(start(e), e);
  renderTerminal();
  void persistNow();
}
$("#terminal-connect-retry").onclick = () => void recheckConnection();
// Answers to the tutor's one warning. Only the accept button unlocks a hint;
// a typed reply is judged as a new attempt.
$("#help-accept").onclick = () => {
  const e = openEncounter();
  const facets = e ? offeredHelp(e).length : 0;
  if (!e || !facets) return;
  // The one action that changes how a part is credited: counted, never named.
  logEvent("help-offer-answered", { answer: "accept", facets });
  startTerminalRequest(() =>
    send(studyRecord, e, "Yes, give me a hint.", roadmap, true),
  );
};
$("#help-retry").onclick = () => $<HTMLTextAreaElement>("#chat-input").focus();
$("#help-skip").onclick = () => {
  const e = openEncounter();
  const facets = e ? offeredHelp(e).length : 0;
  if (!e || !facets) return;
  logEvent("help-offer-answered", { answer: "move-on", facets });
  startTerminalRequest(() =>
    send(studyRecord, e, "I want to move on.", roadmap),
  );
};
$("#chat-input").addEventListener("input", () => {
  const e = openEncounter();
  if (!e) return;
  e.chatDraft = $<HTMLTextAreaElement>("#chat-input").value;
  saveDraftSoon();
});
$("#chat-input").addEventListener("blur", () => {
  if (draftSaveTimer !== undefined) void persistNow();
});
$("#chat-input").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
    ev.preventDefault();
    $<HTMLFormElement>("#chat-form").requestSubmit();
  }
});
$("#chat-form").onsubmit = (ev) => {
  ev.preventDefault();
  const e = openEncounter();
  if (!e) return;
  const input = $<HTMLTextAreaElement>("#chat-input"),
    text = input.value;
  const drawing = drawComposer.pending(e);
  // send() records the message synchronously, before its first await, or
  // records nothing (no question yet, a refused drawing): then the words,
  // their saved draft, the drawing and its editor all stay.
  const sent = submitComposer({
    e,
    text,
    hasDrawing: !!drawing,
    send: () =>
      startTerminalRequest(() =>
        send(studyRecord, e, text, roadmap, false, drawing),
      ),
    log: logEvent,
  });
  if (!sent) return;
  input.value = "";
  // The drawing travelled with the message; its draft is cleared with it.
  drawComposer.discard(e);
  void persistNow();
};

// ---- Page lifecycle ---------------------------------------------------------

window.addEventListener("blur", () => void persistNow());
// Another tab saved newer work: say so now, before more is done in this tab
// that could not be saved from it.
window.addEventListener("storage", (event) => {
  if (event.key !== SAVE_SERIAL_KEY || saveRecoveryError || !savedElsewhere())
    return;
  saveError = saveFailureNotice(Error(SAVED_ELSEWHERE));
  studySession.render();
});
// A closing tab gets a full save. Its synchronous localStorage copy lands
// even when the IndexedDB write cannot finish before the page goes away; past
// the browser's localStorage quota that copy is a journal of what IndexedDB
// does not hold yet (src/save-journal.ts).
window.addEventListener("pagehide", () => {
  void persistNow();
  void lessons.flush();
});
window.addEventListener("online", () => {
  if (!saveRecoveryError) void checkBridge().then(() => resumeQuestions());
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    void persistNow();
    void lessons.flush();
  }
});
/** The relay's mode at the last repaint: work waits for it to come back. */
let repaintedMode = status().mode;
/** The periodic repaint: status lines, the skill map and the open question. */
function ui() {
  if (status().mode !== repaintedMode) {
    repaintedMode = status().mode;
    if (repaintedMode === "claude-cli") resumeQuestions();
  }
  scheduleResume();
  setText(
    "#log-status",
    runLogs.error ||
      "Logs stay on this browser: newest 3 records, at most 256 KB each. Older diagnostics are deleted automatically; learning is retained.",
  );
  syncLearningView(studyRecord.study);
  studySession.renderStatus();
  studySession.renderWorkspace();
  if (active) watchTerminalConnection();
  renderTerminal();
  lessonSurface.render();
  lessonSurface.renderGapList();
  lessonSurface.renderOffers(openEncounter());
}
let lastUI = 0;
function tick(time: number) {
  if (time - lastUI > 200) {
    lastUI = time;
    ui();
  }
  requestAnimationFrame(tick);
}
// Agent diagnostics stay out of the learner's menu. Browser acceptance
// fixtures use these hooks in synthetic browser contexts.
Object.assign(window, {
  __studyApp: {
    get record() {
      return studyRecord;
    },
    get roadmap() {
      return roadmap;
    },
    /** Agent-only entry: diagnostics have no control in the interface. */
    openAgentMenu() {
      const open = $<HTMLDialogElement>("#menu").open;
      if (open) showMenuHome();
      else studyMenu(true);
      document.body.classList.add("agent-tools");
    },
    /** The newest three records' diagnostics, read by agents, never a download. */
    logs() {
      return runLogs.export();
    },
  },
});
showStudy();
void refreshHomeLecture();
resumeQuestions();
ui();
requestAnimationFrame(tick);
