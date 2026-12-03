import { expect, test } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

test("the skill map offers the TypeScript track and reviews it locally as revision 10", async ({
  page,
}) => {
  const study = await mockClaudeStudy(page);
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) apiRequests.push(path);
  });
  await page.goto("/");
  await waitForStudyApp(page);

  // The pinned roadmap has no TypeScript part: the card is on the map and the
  // map has the two usual columns only.
  const map = page.locator(".study-skill-map");
  const card = map.locator(".study-add-track");
  await expect(card).toBeVisible();
  await expect(
    card.getByRole("heading", { name: "Add the TypeScript track" }),
  ).toBeVisible();
  await expect(card).toContainText("Nothing changes until you review");
  await expect(map.locator(".study-map-track")).toHaveCount(2);
  await expect(map.locator('.study-map-track[data-track="TS"]')).toHaveCount(0);
  const before = study.calls.length;
  const seen = apiRequests.length;

  await card
    .getByRole("button", { name: "Review the TypeScript track" })
    .click();

  // The inspector opens on the roadmap section and shows the review output.
  const section = page.locator("#roadmap-review-section");
  await expect(section).toHaveJSProperty("open", true);
  const output = page.locator("#roadmap-review-result");
  await expect(output).toContainText("revision 10", { timeout: 30_000 });
  await expect(output).toContainText("direct-descendant");
  await expect(output).not.toContainText("Review rejected");
  await expect(page.locator("#roadmap-adoption-controls")).not.toBeEmpty();

  // Building and comparing the candidate is local: no bridge call and no
  // /api request of any kind was made.
  expect(study.calls.length).toBe(before);
  expect(apiRequests.slice(seen)).toEqual([]);
});
