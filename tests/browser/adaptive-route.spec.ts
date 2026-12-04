import { expect, test, type Page } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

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

test("the first Start next asks for the background once, plans the route, then teaches without a per-topic note", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await startPath(page);

  await page.locator("#study-next").click();
  const dialog = page.locator("#background-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator("#rate-topics")).toBeHidden();
  await dialog
    .locator("#background-text")
    .fill("Two years of Python at work; never used TypeScript.");
  await dialog.getByRole("button", { name: "Plan my route" }).click();
  await expect(dialog).toBeHidden();

  const plan = study.planCalls()[0].payload;
  expect(plan.trigger).toBe("background");
  expect(plan.background).toBe(
    "Two years of Python at work; never used TypeScript.",
  );
  expect(plan.last).toBe("PY:T16");
  expect(plan.topics.length).toBeGreaterThan(40);
  const route = await savedRoute(page);
  expect(route.change).toBe("Your route is planned from your background.");

  // With a route the topic goes straight to its class: no topic note dialog,
  // and the class is told how this learner learns.
  await expect.poll(() => study.classroomCalls().length).toBeGreaterThan(0);
  await expect(page.locator("#rate-topics")).toBeHidden();
  expect(study.intakeCalls()).toHaveLength(0);
  // The class can name detours into any other topic on the path.
  expect(study.classroomCalls()[0].payload.pathTopics.length).toBeGreaterThan(
    40,
  );
  expect(study.classroomCalls()[0].payload.learnerStyle.summary).toBe(
    "Knows some Python; new to TypeScript.",
  );
});

test("a topic the route marks test-first goes straight to its question", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  study.replyPlan((body) => {
    const open = body.payload.topics
      .filter((t: any) => !t.done)
      .map((t: any) => t.key);
    return {
      requestId: body.payload.requestId,
      order: open,
      testFirst: open,
      learner: { summary: "Experienced engineer.", works: [], struggles: [] },
      change: "",
      rationale: "Everything looks familiar.",
    };
  });
  await startPath(page);
  await page.locator("#study-next").click();
  const dialog = page.locator("#background-dialog");
  await dialog.getByRole("button", { name: "I'm new to all of this" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => study.generateCalls().length).toBeGreaterThan(0);
  expect(study.classroomCalls()).toHaveLength(0);
  expect(study.planCalls()[0].payload.background).toBe(
    "I'm new to all of this.",
  );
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
