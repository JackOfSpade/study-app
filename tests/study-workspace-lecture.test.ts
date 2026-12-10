// The home's Next line in the workspace view names the class due ("class N"),
// from the host's `lectureDue` hook that main.ts fills from the topic's
// stored lectures (`homeLectureDue(key, liveClassStatus(key, rows))`).
import assert from "node:assert/strict";
import test from "node:test";
import { initialStudy } from "../src/curriculum";
import { initialLearner } from "../src/learner";
import { homeLectureDue, liveSeriesStatus } from "../src/learning-flow";
import type { LectureDue } from "../src/learning-home";
import {
  enableLearningPath,
  pathOverview,
  pathSteps,
} from "../src/learning-path";
import type { Roadmap, StudyRecord } from "../src/model";
import { parseRoadmapDocument } from "../src/roadmap-document";
import { emptyRecord } from "../src/record";
import { enterStudyWorkspace } from "../src/study-workspace";
import { createStudyWorkspaceView } from "../src/study-workspace-view";
import { tsRoadmapText } from "./helpers/ts-roadmap";

const at = "2026-10-22T16:00:00Z";

/** Just enough of an element for the view: the home is written to
 * `#study-progress`'s innerHTML, which the test reads. */
function fakeElement() {
  return {
    innerHTML: "",
    textContent: "",
    hidden: false,
    dataset: {} as Record<string, string>,
    classList: { toggle() {} },
    addEventListener() {},
    toggleAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    focus() {},
    onclick: null as unknown,
  };
}

function mount() {
  const parts = new Map<string, ReturnType<typeof fakeElement>>();
  const root = {
    ...fakeElement(),
    querySelector: (selector: string) => {
      if (!parts.has(selector)) parts.set(selector, fakeElement());
      return parts.get(selector);
    },
  };
  Object.assign(globalThis, {
    document: { activeElement: null },
    window: { scrollTo() {} },
    HTMLElement: class {},
  });
  return { root, parts };
}

test("the workspace home shows the class due from the host, and the plain line without one", async () => {
  const r: Roadmap = await parseRoadmapDocument(tsRoadmapText());
  const l = initialLearner(r);
  l.reviews = {};
  enableLearningPath(r, l, at);
  const key = pathOverview(r, l, "2026-10-22").current!;
  // A route marking the topic test-first: the hint shows only with no class due.
  l.learningPath!.route = {
    order: pathSteps(r, "full")
      .filter((s) => s.kind === "topic")
      .map((s) => s.key),
    testFirst: [key],
    at,
  };
  const record: StudyRecord = emptyRecord(initialStudy(r));
  record.study.learner = l;
  enterStudyWorkspace(record);
  let due: LectureDue | undefined;
  const { root, parts } = mount();
  const view = createStudyWorkspaceView(
    root as unknown as HTMLElement,
    r,
    () => ({
      studyRecord: record,
      starting: false,
      saving: false,
      saveError: "",
      terminalOpen: false,
    }),
    { lectureDue: () => due },
  );
  const home = () => parts.get("#study-progress")!.innerHTML;
  view.render();
  assert.match(home(), /a quick test first/);
  assert.doesNotMatch(home(), /· class \d/);
  // Class 1 finished, class 2 due: what main.ts computes from the lectures.
  due = homeLectureDue(
    key,
    liveSeriesStatus({
      current: { kind: "next", n: 2 },
      lastFinishedAt: at,
    } as Parameters<typeof liveSeriesStatus>[0]),
  );
  assert.deepEqual(due, { key, n: 2 });
  view.render();
  assert.match(home(), /Next: [^<]+ · class 2 · /);
  assert.doesNotMatch(home(), /a quick test first|lecture|series/i);
  // The last class finished: nothing due, the usual line again.
  due = homeLectureDue(key, { done: true, lastFinishedAt: at });
  assert.equal(due, undefined);
  view.render();
  assert.doesNotMatch(home(), /· class \d/);
});
