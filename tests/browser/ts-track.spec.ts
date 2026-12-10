import { expect, test } from "@playwright/test";
import { mockClaudeStudy, waitForStudyApp } from "./study-harness";

test("the home's Add button adds the TypeScript track in one click, locally", async ({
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

  // The pinned roadmap has no TypeScript part: only the add-track card shows
  // on the home, with no learning home or TypeScript step.
  const home = page.locator("#study-progress");
  const card = home.locator(".study-add-track");
  await expect(card).toBeVisible();
  await expect(
    card.getByRole("heading", { name: "Add the TypeScript track" }),
  ).toBeVisible();
  await expect(home.locator('[data-track="TS"]')).toHaveCount(0);
  const before = study.calls.length;
  const seen = apiRequests.length;

  await card.getByRole("button", { name: "Add the TypeScript track" }).click();

  // No review, no inspector and no Adopt step: the page reloads with the
  // track added and the card gone.
  await expect(page.locator("#inspector")).toBeHidden();
  await expect(home.locator(".study-add-track")).toHaveCount(0, {
    timeout: 30_000,
  });
  await waitForStudyApp(page);
  await expect(home.locator("#study-next")).toBeVisible();
  // The learning path only exists once the roadmap has TS.
  await expect(home.locator('[data-home-view="curriculum"]')).toBeVisible();

  // Building, checking and adopting the revision is local: no bridge call.
  // Copies of the save to disk (/api/vault) are storage, not AI work.
  expect(study.calls.length).toBe(before);
  expect(
    apiRequests
      .slice(seen)
      .filter((p) => p !== "/api/status" && !p.startsWith("/api/vault/")),
  ).toEqual([]);
});
