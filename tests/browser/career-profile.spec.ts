import { expect, test, type Page } from "@playwright/test";
import {
  flushStudySave,
  mockClaudeStudy,
  openStudyQuestion,
  studyState,
  waitForStudyApp,
} from "./study-harness";

async function inspect(page: Page) {
  await page.evaluate(() => (window as any).__studyApp.openAgentMenu());
  await page.locator("#curriculum-button").click();
  await expect(page.locator("#inspector-title")).toBeVisible();
}

const sourceEvidence = (page: Page) =>
  page.evaluate(async () => {
    const d = (window as any).__studyApp;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(d.roadmap.raw),
    );
    return JSON.stringify({
      sourceHash: d.roadmap.sourceHash,
      rawHash: [...new Uint8Array(digest)]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join(""),
      objectives: [
        d.roadmap.tracks.PY.objectives,
        d.roadmap.tracks.PE.objectives,
      ]
        .flat()
        .map((o: any) => ({ id: o.id, target: o.target, cells: o.cells })),
      cells: d.record.study.learner.cells,
      evidence: d.record.study.learner.evidence,
    });
  });

test("the inspector has no preparation-target chooser and the issued study and original evidence survive a reload", async ({
  page,
}) => {
  // Two full menu cycles and a page reload in the first-person view.
  test.slow();
  const relay = await mockClaudeStudy(page);
  const id = await openStudyQuestion(page);
  await expect.poll(() => relay.calls.length).toBe(1);
  const pending = await studyState(page, id),
    before = await sourceEvidence(page);
  await inspect(page);
  await expect(page.locator("#career-focus")).toHaveCount(0);
  await expect(page.locator("#career-focus-summary")).toHaveCount(0);
  expect((await studyState(page, id)).problem).toBe(pending.problem);
  expect(await sourceEvidence(page)).toBe(before);
  await flushStudySave(page);
  await page.reload();
  await waitForStudyApp(page);
  await inspect(page);
  await expect(page.locator("#career-focus")).toHaveCount(0);
  expect(await sourceEvidence(page)).toBe(before);
});
