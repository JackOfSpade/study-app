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
  // Reviews go straight to their question; clear them to reach a new topic.
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
}

test("updating a read note opens on the note box and closes after a completion animation", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  await startPath(page);
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  await dialog
    .locator("textarea.know-text")
    .fill("I know it well: I use it every day.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  // The note is read and the route planned; the topic's test opens.
  await expect.poll(() => study.generateCalls().length).toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !!(window as any).__studyApp.record.study.learner.learningPath?.route,
      ),
    )
    .toBe(true);
  await page.locator("#study-map-peek").click();
  await page.locator(".learning-know").click();
  await expect(dialog).toBeVisible();
  // It opens straight on the note box: no recap, no "Add more".
  const box = dialog.locator("textarea.know-text");
  await expect(box).toBeVisible();
  await expect(dialog.locator(".know-summary")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Add more" })).toHaveCount(0);
  await expect(page.locator("#rate-topics-close")).toBeVisible();

  // Sending more is what the dialog waits for: it closes once that is read.
  const read = study.intakeCalls().length;
  await box.fill("Also generics, a little.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(study.intakeCalls().length).toBeGreaterThan(read);

  // Reopened, it shows the note box again, empty.
  await page.locator(".learning-know").click();
  await expect(dialog).toBeVisible();
  await expect(box).toBeVisible();
  await expect(box).toHaveValue("");
  await page.locator("#rate-topics-close").click();
  await expect(dialog).toBeHidden();
});

test("a note whose reading fails says why and lets the learner leave the dialog", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  study.setCapabilities(PLAN_CAPABILITIES);
  // Registered after the fixture's route, so it answers first.
  await page.route("**/api/bridge", async (route) => {
    if (route.request().postDataJSON()?.operation !== "topic-intake")
      return route.fallback();
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "Claude usage limit reached" }),
    });
  });
  await startPath(page);
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  const close = page.locator("#rate-topics-close");
  await expect(dialog).toBeVisible();
  // While the note is unwritten the dialog cannot be left.
  await expect(close).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();

  await dialog.locator("textarea.know-text").fill("A little, from a course.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog.locator(".know-status")).toContainText(
    "couldn't be read yet",
  );
  await expect(dialog.locator(".know-status")).toContainText(
    "Claude usage limit reached",
  );
  await expect(dialog).toBeVisible();
  await expect(close).toBeVisible();
  await close.click();
  await expect(dialog).toBeHidden();
  // Nothing was skipped: the note is saved and no question started.
  expect(study.generateCalls()).toHaveLength(0);
  expect(
    await page.evaluate(
      () => Object.keys((window as any).__studyApp.record.encounters).length,
    ),
  ).toBe(0);
});

test("Start next re-reads a connection that was down at load before choosing the note reading and the class", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page, false, "relay-unreachable");
  study.setCapabilities(PLAN_CAPABILITIES);
  await startPath(page);
  // The relay comes back while the learner is on the home: nothing polls it.
  study.setAvailable(true);
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#rate-topics-new")).toHaveCount(0);
  await dialog
    .getByRole("textbox", {
      name: await page.locator("#rate-topics-title").innerText(),
    })
    .fill("I'm new to this topic.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  // The note is read, then the class is written; no test question is issued.
  await expect.poll(() => study.intakeCalls().length).toBeGreaterThan(0);
  await expect(dialog).toBeHidden();
  await expect.poll(() => study.classroomCalls().length).toBeGreaterThan(0);
  expect(study.generateCalls()).toHaveLength(0);
});
