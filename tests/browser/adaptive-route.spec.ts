import { expect, test, type Page } from "@playwright/test";
import {
  flushStudySave,
  mockClaudeStudy,
  openStudyQuestion,
  waitForStudyApp,
} from "./study-harness";

const PLAN_CAPABILITIES = [
  "generate",
  "tutor",
  "assess",
  "lesson",
  "lesson-chat",
  "classroom",
  "classroom-turn",
  "topic-intake",
  "plan-path",
];

/** The fixture's ledger has a due review, and reviews go straight to their
 * question; clear them so Start next reaches a new topic. */
async function clearDueReviews(page: Page) {
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
}
/** The fixture's roadmap has no TypeScript part, so there is no path yet:
 * add the track from the home card, which reloads with the path on. */
async function startPath(page: Page) {
  await page.goto("/");
  await waitForStudyApp(page);
  await page
    .locator(".study-add-track")
    .getByRole("button", { name: "Add the TypeScript track" })
    .click();
  await expect(page.locator(".study-add-track")).toHaveCount(0, {
    timeout: 30_000,
  });
  await waitForStudyApp(page);
  await expect(page.locator('[data-home-view="curriculum"]')).toBeVisible();
  await clearDueReviews(page);
}
const savedRoute = (page: Page) =>
  page.evaluate(
    () => (window as any).__studyApp.record.study.learner.learningPath?.route,
  );

/** Start next on a new topic opens its note, which cannot be skipped. */
async function topicNote(page: Page) {
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  const title = page.locator("#rate-topics-title");
  await expect(title).toHaveText(/\?$/);
  await expect(title).not.toContainText("tutor", { ignoreCase: true });
  await expect(page.locator("#rate-topics-detail")).toHaveCount(0);
  await expect(page.locator("#rate-topics-close")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("each topic starts with its own note, which plans the route, then the class", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await startPath(page);
  // Nothing is asked until a topic starts.
  await page.waitForTimeout(500);
  await expect(page.locator("#rate-topics")).toBeHidden();

  const dialog = await topicNote(page);
  await dialog
    .locator("textarea.know-text")
    .fill("Two years of Python at work; never used TypeScript.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect.poll(() => study.intakeCalls().length).toBeGreaterThan(0);
  await expect.poll(() => study.planCalls().length).toBeGreaterThan(0);
  const plan = study.planCalls()[0].payload;
  expect(plan.trigger).toBe("note");
  expect(plan.background).toBeUndefined();
  expect(plan.last).toBe("PY:T16");
  await expect.poll(() => savedRoute(page)).toBeTruthy();

  // The note leads into the class, which can name detours into any topic.
  await expect.poll(() => study.classroomCalls().length).toBeGreaterThan(0);
  expect(study.classroomCalls()[0].payload.pathTopics.length).toBeGreaterThan(
    40,
  );
});

test("a topic whose note says the learner knows it well goes straight to its test", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await startPath(page);
  const dialog = await topicNote(page);
  await dialog
    .locator("textarea.know-text")
    .fill("I know it well: I use it every day.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => study.generateCalls().length).toBeGreaterThan(0);
  expect(study.classroomCalls()).toHaveLength(0);
});

test("on the path without the planner the topic note opens as before", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  await startPath(page);
  await page.locator("#study-next").click();
  await expect(page.locator("#rate-topics")).toBeVisible();
  await expect(page.locator("#background-dialog")).toBeHidden();
  expect(study.planCalls()).toHaveLength(0);
});

test("the path starts fresh: a question left open from before it is discarded and the topic note comes first", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  const old = await openStudyQuestion(page);
  await flushStudySave(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await page.reload();
  await waitForStudyApp(page);
  // The open question shows first; the TypeScript track is added at home.
  await expect(page.locator("#terminal")).toBeVisible();
  await page.locator("#study-map-peek").click();
  await page
    .locator(".study-add-track")
    .getByRole("button", { name: "Add the TypeScript track" })
    .click();
  await expect(page.locator(".study-add-track")).toHaveCount(0, {
    timeout: 30_000,
  });
  await waitForStudyApp(page);
  await expect(page.locator('[data-home-view="curriculum"]')).toBeVisible();
  await clearDueReviews(page);

  const state = await page.evaluate((id) => {
    const g = (window as any).__studyApp.record;
    return {
      kept: !!g.encounters[id],
      selected: g.studyWorkspace?.encounter,
      freshStartAt: g.study.learner.learningPath.freshStartAt,
      attempt: g.study.learner.attempts.find((a: any) =>
        a.encounter.endsWith(id),
      )?.status,
    };
  }, old);
  expect(state.kept).toBe(false);
  expect(state.selected).toBeUndefined();
  expect(state.freshStartAt).toBeTruthy();
  expect(state.attempt).not.toBe("in-progress");
  await expect(page.locator("#terminal")).toBeHidden();
  await expect(page.locator("#study-regenerate")).toBeHidden();
  await expect(page.locator("#study-gaps")).toBeHidden();

  // Nothing pops up on its own; Start next asks for the topic's note.
  await expect(page.locator("#rate-topics")).toBeHidden();
  const dialog = await topicNote(page);
  await expect(dialog.locator("#rate-topics-new")).toHaveCount(0);
  await dialog
    .getByRole("textbox", {
      name: await page.locator("#rate-topics-title").innerText(),
    })
    .fill("I'm new to this topic.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  // The first step is a class, not the discarded question.
  await expect.poll(() => study.classroomCalls().length).toBeGreaterThan(0);

  // It happens once: a reload keeps whatever the path has started since.
  const before = await page.evaluate(
    () => Object.keys((window as any).__studyApp.record.encounters).length,
  );
  await flushStudySave(page);
  await page.reload();
  await waitForStudyApp(page);
  expect(
    await page.evaluate(
      () => Object.keys((window as any).__studyApp.record.encounters).length,
    ),
  ).toBe(before);
});

test("a recheck left from before the path waits for its topic: Start next asks for the topic note", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await page.goto("/");
  await waitForStudyApp(page);
  await page
    .locator(".study-add-track")
    .getByRole("button", { name: "Add the TypeScript track" })
    .click();
  await expect(page.locator(".study-add-track")).toHaveCount(0, {
    timeout: 30_000,
  });
  await waitForStudyApp(page);
  // The fixture's due reviews are kept, but none is on a finished topic.
  const due = await page.evaluate(
    () =>
      Object.keys((window as any).__studyApp.record.study.learner.reviews)
        .length,
  );
  expect(due).toBeGreaterThan(0);
  await topicNote(page);
  expect(study.generateCalls()).toHaveLength(0);
});
