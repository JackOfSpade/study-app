import { expect, test } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

test("a failed question after a finished class leads Start next to a newly written class, not a replay", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const study = await mockClaudeStudy(page);
  await page.goto("/");
  await waitForStudyApp(page);
  const clearDueReviews = () =>
    page.evaluate(() => {
      (window as any).__studyApp.record.study.learner.reviews = {};
    });
  await clearDueReviews();
  await page.locator("#study-next").click();
  const dialog = page.locator("#rate-topics");
  await dialog.locator("textarea.know-text").fill("I have only heard of it.");
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.locator(".classroom-slide-title")).toBeVisible();
  expect(study.classroomCalls()).toHaveLength(1);
  await page.getByRole("button", { name: "Close class" }).click();
  await expect(page.locator("#study-classroom-slot")).toBeHidden();

  // The class was played to its end, and the topic's question then failed
  // with nothing but unknown findings: no attempt record names a failure.
  const key = await page.evaluate(async () => {
    const root = "/src/";
    const { createClassroomStore } = await import(
      /* @vite-ignore */ root + "classroom-store.ts"
    );
    const { eligible } = await import(
      /* @vite-ignore */ root + "curriculum.ts"
    );
    const { contractTopicKey } = await import(
      /* @vite-ignore */ root + "learning-flow.ts"
    );
    const app = (window as any).__studyApp,
      g = app.record,
      contract = eligible(app.roadmap, g.study),
      key = contractTopicKey(contract),
      store = createClassroomStore(),
      deck = await store.deck(key);
    await store.putDeck({
      ...deck,
      slide: deck.deck.slides.length - 1,
      finishedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const at = new Date().toISOString();
    g.study.learner.attempts.push({
      id: "synthetic-failed-attempt",
      session: "synthetic",
      encounter: "synthetic",
      contract,
      status: "served",
      startedAt: at,
      endedAt: at,
    });
    return key as string;
  });
  expect(key).toMatch(/^[A-Z]+:T\d+/);

  await clearDueReviews();
  await page.locator("#study-next").click();
  await expect.poll(() => study.classroomCalls().length).toBe(2);
  const again = study.classroomCalls()[1].payload;
  expect(again.previousClass).toBeTruthy();
  await expect(page.locator("#study-classroom-slot")).toBeVisible();
  expect(study.generateCalls()).toHaveLength(0);
});
