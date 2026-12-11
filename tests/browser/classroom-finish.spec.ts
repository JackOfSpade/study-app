import { expect, test, type Page } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

/** Same route into a class as classroom.spec.ts: Start next, say what you know. */
async function openClass(page: Page) {
  await page.evaluate(() => {
    (window as any).__studyApp.record.study.learner.reviews = {};
  });
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await expect(dialog).toBeVisible();
  await dialog
    .locator("textarea.know-text")
    .fill("I have heard of it but I am not sure what it is.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
}

test("the finished class shows how the checks went, what to work on first and the questions asked", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await mockClaudeStudy(page);
  // The first check is judged right by the standard mock; the second partly.
  let checks = 0;
  await page.route("**/api/bridge", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.operation !== "classroom-turn" || body.payload.kind !== "check")
      return route.fallback();
    checks++;
    if (checks === 1) return route.fallback();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        text: "Close: it is the first to arrive.",
        resume: "continue",
        verdict: "partly",
        requestId: body.payload.requestId,
      }),
    });
  });
  await page.goto("/");
  await waitForStudyApp(page);
  await openClass(page);

  await page.locator(".classroom-skip").click();
  await expect(page.locator(".classroom-slide-title")).toHaveText("The idea");
  await page.locator(".classroom-hand").click();
  await page
    .locator("#classroom-question")
    .fill("Why does the oldest go first?");
  await page.locator(".classroom-composer .classroom-send").click();
  await expect(page.locator(".classroom-history")).toContainText(
    "Good question",
  );
  const answer = page.getByLabel("Your answer");
  await expect(answer).toBeVisible({ timeout: 60_000 });
  await answer.fill("The oldest one.");
  await page.locator(".classroom-check .classroom-send").click();
  await expect(page.locator(".classroom-verdict")).toHaveText("Right");
  await page.locator(".classroom-continue").click();

  const choice = page.locator(".classroom-choice").first();
  await expect(choice).toBeEnabled({ timeout: 60_000 });
  await choice.click();
  await expect(page.locator(".classroom-verdict")).toBeVisible();
  await expect(page.locator(".classroom-choices")).toBeHidden();
  await page.locator(".classroom-continue").click();

  const finished = page.locator(".classroom-finished");
  await expect(
    finished.getByRole("heading", { name: "Class finished" }),
  ).toBeVisible();
  await expect(finished.locator(".classroom-tally")).toHaveText(
    "Checks: 1 right, 1 partly right, 0 not yet, 0 skipped, of 2.",
  );
  const work = finished.getByRole("region", { name: "Work on first" });
  await expect(work).toContainText("An example");
  await expect(work).toContainText("Who is served first?");
  await expect(work).toContainText("Partly right");
  await expect(work).not.toContainText("The idea");
  const asked = finished.getByRole("region", { name: "Your questions" });
  await expect(asked).toContainText("Why does the oldest go first?");
  await expect(
    finished.getByRole("button", { name: "Take the question now" }),
  ).toBeVisible();

  // Replaying starts the same class again from its first slide.
  await finished.getByRole("button", { name: "Replay the class" }).click();
  await expect(page.locator(".classroom-finished")).toHaveCount(0);
  await expect(page.locator(".classroom-slide-title")).toHaveText(
    "Why queues matter",
  );
});
